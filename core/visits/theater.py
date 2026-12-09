"""A scene's pacing is independent of the visit transport's lease."""
from __future__ import annotations

import math

THEATER_VERSION = 1
SCENE_SECONDS = 30 * 60
CLOSING_SECONDS = 5 * 60
CLOSING_TURNS = 8
MAX_SCENE_TURNS = 12

MATERIAL_PROGRESS_KINDS = frozenset({"milestone", "result"})


def theater_enabled(visit: dict) -> bool:
    version = visit.get("theater_version")
    return type(version) is int and version == THEATER_VERSION


def theater_deadline(visit: dict) -> float | None:
    arrived = visit.get("arrived_at")
    if not theater_enabled(visit) or type(arrived) not in {int, float} or not math.isfinite(arrived) or arrived <= 0:
        return None
    return arrived + SCENE_SECONDS


def theater_turns(visit: dict) -> int:
    return sum(visit.get("turns", {}).values())


def theater_material_progress(row: dict) -> bool:
    """Dialogue may be creative, but only an actual result earns more lease."""
    return row.get("kind") in MATERIAL_PROGRESS_KINDS


def _can_chat_after_activity(visit: dict) -> bool:
    return visit.get("director_opened") is True or bool(visit.get("theater_direction"))


def _closing_deadline(visit: dict, deadline: float) -> float:
    if _can_chat_after_activity(visit):
        return min(deadline, visit.get("expires_at", deadline))
    scene_end = _in_place_ending(visit)
    if scene_end is not None:
        deadline = min(deadline, scene_end["at"] + CLOSING_SECONDS)
    shared = visit.get("shared_activity") or {}
    if shared.get("done"):
        completed = next((row for row in shared.get("milestones", [])
                          if row.get("stage") == shared.get("stage") and row.get("done") is True), None)
        if completed is not None:
            deadline = min(deadline, completed["at"] + CLOSING_SECONDS)
    return min(deadline, visit.get("expires_at", deadline))


def _in_place_ending(visit: dict):
    return next((row for row in reversed(visit.get("log", ())) if row.get("kind") == "result"
                 and row.get("actor_id") == visit.get("host_id") and row.get("theater_done") is True
                 and type(row.get("at")) in {int, float} and math.isfinite(row["at"])), None)


def theater_end(visit: dict, now: float) -> float | None:
    deadline = theater_deadline(visit)
    if deadline is None:
        return None
    outing = visit.get("outing") or {}
    if outing.get("return_agreed"):
        # A signed joint return retains its exact original clock.
        return None
    deadline = _closing_deadline(visit, deadline)
    if deadline <= now:
        return deadline
    if theater_turns(visit) >= MAX_SCENE_TURNS and visit["next_actor"] == visit["host_id"]:
        return now
    return None


def theater_cutoff(visit: dict) -> float | None:
    """Projected local return, usable by a read even if a worker is unavailable."""
    deadline = theater_deadline(visit)
    if deadline is None:
        return None
    outing = visit.get("outing") or {}
    return outing["until"] if outing.get("return_agreed") else _closing_deadline(visit, deadline)


def theater_pause_default(visit: dict, decision: dict) -> int:
    """Follow fresh dialogue at the ordinary cadence; silence can still rest."""
    speaking = decision.get("say") or decision.get("scene_update")
    return 0 if theater_enabled(visit) and speaking else 5


def theater_context(visit: dict, now: float) -> dict:
    """The model has a window to end naturally, with real timed choices intact."""
    deadline = theater_deadline(visit)
    if deadline is None:
        return {}
    outing = visit.get("outing") or {}
    if outing.get("return_agreed"):
        deadline = min(deadline, outing["until"])
    else:
        deadline = _closing_deadline(visit, deadline)
    remaining = max(0, math.ceil(deadline - now))
    turns = theater_turns(visit)
    finished_activity = ((visit.get("shared_activity") or {}).get("done") is True
                         or _in_place_ending(visit) is not None)
    closing = (finished_activity and not _can_chat_after_activity(visit)
               or turns >= CLOSING_TURNS or remaining <= CLOSING_SECONDS)
    playing = bool(outing or visit.get("director_opened") and turns)
    return {"phase": "closing" if closing else "playing" if playing else "opening",
            "remaining_seconds": remaining, "turns": turns,
            "activity_complete": finished_activity}
