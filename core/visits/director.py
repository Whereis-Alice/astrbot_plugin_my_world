"""Host-side scene direction, separated from both actors' choices."""
from __future__ import annotations

import asyncio
import copy
import re

from .activities import activity_context, advance_activity, apply_scene_update
from .outings import renew_contact_lease
from .ports import describe_local
from .protocol import clean_scene_update, text
from .theater import theater_context

DIRECTOR_VERSION = 1
MAX_DIRECTOR_TURN_CALLS = 2
# The director can resolve a small move early. Give the actors time to play
# through the premise before the director can start the final return clock.
DIRECTOR_CLOSING_TURNS = 6
MAX_DIRECTION_CHARS = 160
_SCENE_FACTS = {"activity", "event", "milestone", "result", "outcome"}
_ACTOR_BEATS = {"say", "action", "action_plan", "action_control"}


def _scene_text(value: str) -> str:
    return re.sub(r"[\W_]+", "", value.casefold())


def director_enabled(visit: dict) -> bool:
    value = visit.get("director_version")
    return type(value) is int and value == DIRECTOR_VERSION


def director_open_pending(visit: dict) -> bool:
    return director_enabled(visit) and visit.get("director_opened") is not True


def clean_story_direction(value: object) -> str:
    return text(value, MAX_DIRECTION_CHARS) if isinstance(value, str) else ""


def _in_place_actions(visit):
    if visit.get("outing") or visit.get("outing_offer"):
        return []
    actions = {}
    for row in reversed(visit["log"]):
        if row["kind"] == "result" or row["seq"] <= visit.get("director_last_seq", 0):
            break
        if row.get("theater_in_place") is True:
            actions.setdefault(row["actor_id"], {"id": f"scene-{row['seq']}", "seq": row["seq"],
                               "actor_id": row["actor_id"], "description": row["text"]})
    return list(actions.values())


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

    def _director_shared_history(self, visit):
        pair = {visit["host_id"], visit["guest_id"]}
        previous = (row for row in self._state["visits"].values()
                    if row["id"] != visit["id"] and row["scope"] == visit["scope"]
                    and row.get("status") == "completed" and row.get("arrived_at")
                    and {row.get("host_id"), row.get("guest_id")} == pair
                    and row.get("local", {}).get("persona_key") == visit["local"].get("persona_key"))
        history = []
        for old in sorted(previous, key=lambda row: row.get("ended_at", 0), reverse=True)[:2]:
            lines = [row for row in old["log"] if row["kind"] == "say" and row["actor_id"] in pair]
            history.append([{"side": "host" if row["actor_id"] == visit["host_id"] else "guest",
                             "text": text(row["text"], 120)} for row in lines[-3:]])
        return history

    def _director_turn_reason(self, visit, now):
        if visit["next_actor"] != visit["host_id"]:
            return ""
        attempts = visit.get("director_turn_attempts",
                             MAX_DIRECTOR_TURN_CALLS if visit.get("director_turn_started") else 0)
        if attempts >= MAX_DIRECTOR_TURN_CALLS:
            return ""
        stage = theater_context(visit, now)
        direction = visit.get("theater_direction") or {}
        turns = stage.get("turns", 0)
        if (direction.get("opening") and not direction.get("pivot") and turns >= 4
                and stage.get("phase") != "closing"):
            speakers = [row["actor_id"] for row in visit["log"]
                        if row["kind"] == "say" and row["seq"] > visit.get("director_last_seq", 0)]
            if len(speakers) >= 3 and {visit["host_id"], visit["guest_id"]} <= set(speakers[-4:]):
                return "conversation"
        if stage.get("activity_complete"):
            return ""
        if attempts and turns < visit.get("director_last_turn", turns) + 2:
            return ""  # Give each performer a chance to use the last direction first.
        if _in_place_actions(visit):
            return "in_place_actions"
        if stage.get("phase") == "closing":
            return ""
        recent_beats = {}
        for row in reversed(visit["log"]):
            if row.get("kind") in _SCENE_FACTS:
                break
            if row.get("kind") in _ACTOR_BEATS:
                recent_beats.setdefault((row["actor_id"], row["at"]), row["seq"])
        last_attempt = visit.get("director_last_seq", 0)
        new_beats = sum(seq > last_attempt for seq in recent_beats.values())
        if turns >= 4 and len(recent_beats) >= 3 and new_beats >= 2:
            return "stalled"
        # Keep the later intervention for a scene that's gone several beats
        # without a new public fact. Actors can settle ordinary follow-ups.
        if not direction and not attempts and activity_context(visit, now).get("ready_action_ids"):
            return "ready_actions"
        return ""

    async def _direct_visit(self, visit_id):
        """Reserve bounded direction calls and publish only supported public facts."""
        async with self._lock:
            visit = self._state["visits"].get(visit_id)
            if not visit or visit["status"] != "active" or self._closed or not self.config.enabled:
                return False
            if (not director_enabled(visit) or visit["role"] != "host"
                    or visit_id in self._director_inflight):
                return False
            opening = director_open_pending(visit)
            reason = "opening" if opening else self._director_turn_reason(visit, self._now())
            if not reason:
                return False
            stage = "opening" if opening else "turn"
            if await self._complete_outing_if_due(visit):
                return False
            inflight = self._director_inflight
            if opening and visit.get("director_opening_started"):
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
            actions = _in_place_actions(snapshot) if reason == "in_place_actions" else []
            in_place = {row["id"]: row["seq"] for row in actions}
            snapshot["_director_ready"] = [row for row in context.get("actions", []) if row["id"] in ready] or actions
            snapshot["_director_recent"] = self._director_recent(snapshot)
            if opening:
                snapshot["_director_shared_history"] = self._director_shared_history(snapshot)
            snapshot["_director_reason"] = reason
            snapshot["_director_may_finish"] = (not snapshot.get("theater_direction")
                                                 and sum(snapshot["turns"].values()) >= DIRECTOR_CLOSING_TURNS)
            snapshot["_director_in_place"] = bool(in_place)
            if opening:
                visit["director_opening_started"] = True
            else:
                visit["director_turn_started"] = True
                visit["director_turn_attempts"] = visit.get("director_turn_attempts", 0) + 1
                visit["director_last_turn"] = sum(visit["turns"].values())
                visit["director_last_seq"] = len(visit["log"])
            await self._save()
            inflight.add(visit_id)
        try:
            result = await self._request_direction(snapshot, stage)
            async with self._lock:
                return await self._commit_direction(visit_id, snapshot, cursor, stage, ready, in_place, result)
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

    async def _commit_direction(self, visit_id, snapshot, cursor, stage, ready, in_place, result):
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
        direction = clean_story_direction(result.get("direction")) if isinstance(result, dict) else ""
        directed = False
        if direction:
            brief = visit.setdefault("theater_direction", {})
            if stage == "opening":
                brief["opening"] = direction
                directed = True
            elif brief.get("opening") and not brief.get("pivot") and _scene_text(direction) != _scene_text(brief["opening"]):
                brief["pivot"] = direction
                directed = True
        settled = False
        if stage == "turn" and isinstance(result, dict):
            update = clean_scene_update({key: result[key] for key in ("summary", "action_ids", "done") if key in result})
            if not snapshot["_director_may_finish"]:
                update.pop("done", None)
            references = update.get("action_ids", [])
            if references and set(references) <= ready and apply_scene_update(visit, visit["host_id"], update, now):
                self._append(visit, visit["host_id"], "milestone", update["summary"])
                renew_contact_lease(visit, now)
                settled = True
            elif references and set(references) <= in_place.keys():
                self._append(visit, visit["host_id"], "result", update["summary"])
                visit["log"][-1]["action_seqs"] = sorted(in_place[ref] for ref in references)
                if update.get("done") is True:
                    visit["log"][-1]["theater_done"] = True
                renew_contact_lease(visit, now)
                settled = True
        # A confirmed outcome already gives the guest something new to answer.
        event_key = _scene_text(event) if not settled else ""
        new_event = bool(event_key and not any(row.get("kind") in _SCENE_FACTS and _scene_text(row["text"]) == event_key
                                               for row in visit["log"]))
        if new_event:
            visit.setdefault("scene", {})["event"] = event
            visit["event_stage"] = "offered"
            self._append(visit, visit["host_id"], "event", event)
        if stage == "opening" and directed:
            visit["director_last_seq"] = len(visit["log"])
        if stage == "opening" or ((new_event or settled) and not visit.get("theater_direction")
                                  and (not settled or not in_place or update.get("done"))):
            # The guest gets a chance to react to a change before closure.
            # For an in-place response to her own move, the host already
            # has the next turn, and should be able to answer it first.
            visit["next_actor"] = visit["guest_id"]
        if stage == "opening" or new_event or settled or directed:
            visit["next_at"] = now
        await self._save()
        return stage == "opening" or new_event or settled or directed
