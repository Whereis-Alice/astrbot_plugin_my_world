"""Host-side scene direction, separated from both actors' choices."""
from __future__ import annotations

import asyncio
import copy

from .activities import activity_context, advance_activity, apply_scene_update
from .outings import renew_contact_lease
from .ports import describe_local
from .protocol import clean_scene_update, text
from .theater import theater_context

DIRECTOR_VERSION = 1


def director_enabled(visit: dict) -> bool:
    value = visit.get("director_version")
    return type(value) is int and value == DIRECTOR_VERSION


def director_open_pending(visit: dict) -> bool:
    return director_enabled(visit) and visit.get("director_opened") is not True


class VisitDirector:
    def _director_recent(self, visit):
        rows = (item for item in self._state["visits"].values()
                if item["id"] != visit["id"] and item["scope"] == visit["scope"] and item.get("arrived_at"))
        titles = []
        for item in sorted(rows, key=lambda row: row["arrived_at"], reverse=True):
            heading = text((item.get("scene") or {}).get("activity"), 120)
            if heading and heading not in titles:
                titles.append(heading)
            if len(titles) == 5:
                break
        return titles

    def _director_stage(self, visit):
        if not director_enabled(visit) or visit["role"] != "host":
            return ""
        if director_open_pending(visit):
            return "opening"
        if visit.get("director_turn_started") or visit["next_actor"] != visit["host_id"]:
            return ""
        stage = theater_context(visit, self._now())
        if stage.get("phase") == "closing":
            return ""
        turns = stage.get("turns", 0)
        ready = activity_context(visit, self._now()).get("ready_action_ids")
        signalled_progress = any(row.get("kind") == "milestone" for row in visit["log"])
        if ready or turns >= 4 and not signalled_progress:
            return "turn"
        return ""

    async def _direct_visit(self, visit_id):
        """Reserve at most one call per stage and publish only supported public facts."""
        async with self._lock:
            visit = self._state["visits"].get(visit_id)
            if not visit or visit["status"] != "active" or self._closed or not self.config.enabled:
                return False
            stage = self._director_stage(visit)
            if not stage:
                return False
            if await self._complete_outing_if_due(visit):
                return False
            marker = "director_" + stage + "_started"
            started = visit.get(marker)
            inflight = self._director_inflight
            if stage == "opening" and started:
                if visit_id in inflight:
                    return False
                # Recovered proposal in flight. Its previous model result cannot
                # be reconstructed and the actors can carry on without it.
                visit["director_opened"] = True
                visit["next_at"] = self._now()
                await self._save()
                return True
            if advance_activity(visit, self._now()):
                await self._save()
            snapshot = copy.deepcopy(visit)
            cursor = self._decision_cursor(snapshot, "turn")
            context = activity_context(snapshot, self._now())
            ready = set(context.get("ready_action_ids", []))
            snapshot["_director_ready"] = [row for row in context.get("actions", []) if row["id"] in ready]
            snapshot["_director_recent"] = self._director_recent(snapshot)
            visit[marker] = True
            await self._save()
            inflight.add(visit_id)
        try:
            result = await self._request_direction(snapshot, stage)
            async with self._lock:
                return await self._commit_direction(visit_id, snapshot, cursor, stage, ready, result)
        finally:
            inflight.discard(visit_id)

    async def _request_direction(self, snapshot, stage):
        direct = getattr(self.actor_port, "direct_scene", None)
        if not callable(direct):
            return {}
        try:
            async with asyncio.timeout(self.config.timeout_seconds):
                result = await direct(snapshot["scope"], stage, snapshot)
                if not result:
                    return {}
                current = await describe_local(self.actor_port, snapshot["scope"],
                                               timeout_seconds=self.config.timeout_seconds)
        except asyncio.CancelledError:
            raise
        except Exception:
            return {}
        if any(current.get(key) != snapshot["local"].get(key) for key in ("actor_id", "persona_key")):
            return {}
        return result

    async def _commit_direction(self, visit_id, snapshot, cursor, stage, ready, result):
        visit = self._state["visits"].get(visit_id)
        if (not visit or visit["status"] != "active" or self._closed or not self.config.enabled
                or not self._life_enabled(snapshot["scope"]) or visit["local"] != snapshot["local"]):
            return False
        if await self._complete_outing_if_due(visit):
            return False
        if stage == "opening":
            visit["director_opened"] = True
        if self._decision_cursor(visit, "turn") != cursor:
            await self._save()
            return stage == "opening"
        now = self._now()
        event = result.get("event") if isinstance(result, dict) else None
        event = text(event, 240) if isinstance(event, str) else ""
        settled = False
        if stage == "turn" and isinstance(result, dict):
            update = clean_scene_update({key: result[key] for key in ("summary", "action_ids", "done") if key in result})
            references = update.get("action_ids", [])
            if references and set(references) <= ready and apply_scene_update(visit, visit["host_id"], update, now):
                self._append(visit, visit["host_id"], "milestone", update["summary"])
                renew_contact_lease(visit, now)
                settled = True
        new_event = bool(event and not any(row.get("kind") == "event" and row.get("text") == event
                                           for row in visit["log"]))
        if new_event:
            visit.setdefault("scene", {})["event"] = event
            visit["event_stage"] = "offered"
            self._append(visit, visit["host_id"], "event", event)
        if stage == "opening" or new_event or settled:
            # The guest needs one chance to react to a change before closure.
            visit["next_actor"] = visit["guest_id"]
            visit["next_at"] = now
        await self._save()
        return stage == "opening" or new_event or settled
