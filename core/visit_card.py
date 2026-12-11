"""Presentation-only keepsakes for confirmed visits; no model calls or private context.

The caller supplies the complete, locally confirmed log.  Data stays separate
from the Jinja template so record text can never become executable template code.
"""
from __future__ import annotations

from datetime import datetime, timezone as datetime_timezone, tzinfo
from functools import lru_cache
import math
from pathlib import Path
from typing import Any
import time
import unicodedata
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .visit_theater import OPENING_TIMEOUT_REASON, theater_moments

CARD_WIDTH = 900
CARD_SCALE = 1.5
_TERMINAL = {"completed", "declined", "expired", "interrupted", "closed", "ended", "cancelled", "failed"}
_TEXT_TYPES = {"say": "speech", "invitation": "speech", "contact_reply": "speech",
               "contact_status": "status", "action": "intent", "action_plan": "intent",
               "travel_plan": "intent", "experience": "experience", "result": "result", "outcome": "result",
               "milestone": "result", "action_control": "chronicle"}
_LABELS = {"speech": "", "intent": "当时的打算", "experience": "当时的感受",
           "result": "发生的结果", "status": "通话前状态", "chronicle": "共同经历"}
_STATUS = {"completed": "相处已结束", "interrupted": "这次暂时中断", "expired": "这次相处已结束",
           "declined": "这次没有成行", "cancelled": "邀请已取消", "failed": "这次没有成行"}


@lru_cache(maxsize=1)
def visit_card_template() -> str:
    """Return the packaged, self-contained template for AstrBot html_render."""
    return (Path(__file__).resolve().parents[1] / "templates" / "visit_card.html").read_text("utf-8")


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _farewell_sources(visit: dict, actors: set[str]) -> tuple[dict[str, dict], dict[str, dict]]:
    """Each farewell points back to a line already present in the public log."""
    rows = [row for row in visit.get("log", []) if isinstance(row, dict)]
    receipts = visit.get("departure_farewells") or {}
    recorded = {}
    if isinstance(receipts, dict):
        for actor in actors:
            receipt = receipts.get(actor)
            if (not isinstance(receipt, dict) or receipt.get("actor_id") != actor
                    or type(receipt.get("log_seq")) is not int or receipt["log_seq"] <= 0
                    or type(receipt.get("at")) not in {int, float} or not math.isfinite(receipt["at"])
                    or not _text(receipt.get("text"))):
                continue
            row = next((row for row in rows if row.get("actor_id") == actor and row.get("kind") == "say"
                        and row.get("seq") == receipt["log_seq"] and row.get("at") == receipt["at"]
                        and row.get("text") == receipt["text"]), None)
            if row:
                recorded[actor] = row
    outing = visit.get("outing") or {}
    planned = outing.get("farewells") or {}
    kept_plans = {}
    if isinstance(planned, dict) and outing.get("return_agreed") is True:
        for actor in actors:
            words = planned.get(actor)
            if not _text(words):
                continue
            row = next((row for row in reversed(rows) if row.get("actor_id") == actor and row.get("kind") == "say"
                        and row.get("at") == outing.get("until") and row.get("text") == words), None)
            if row:
                kept_plans[actor] = row
    return recorded, kept_plans


def confirmed_farewell_rows(visit: dict) -> set[int]:
    actors = (visit.get("host_id"), visit.get("guest_id"))
    if not all(isinstance(actor, str) and actor for actor in actors) or actors[0] == actors[1]:
        return set()
    recorded, kept_plans = _farewell_sources(visit, set(actors))
    return {row["seq"] for row in (kept_plans | recorded).values() if type(row.get("seq")) is int}


def _theater_farewell_rows(visit: dict) -> set[int]:
    saved = visit.get("farewell_rows")
    if isinstance(saved, list):
        return {seq for seq in saved if type(seq) is int}
    return confirmed_farewell_rows(visit)


def confirmed_visit_farewell(visit: dict) -> bool:
    """Use receipt/log or explicit saved leave proof, never wording inference."""
    actors = (visit.get("host_id"), visit.get("guest_id"))
    if not all(isinstance(actor, str) and actor for actor in actors) or actors[0] == actors[1]:
        return False
    recorded, kept_plans = _farewell_sources(visit, set(actors))
    if len(recorded) == 2 or len(kept_plans) == 2:
        return True
    if visit.get("departure_version") or visit.get("departure") or visit.get("departure_progress"):
        return False
    decision = visit.get("decision") or {}
    own = visit.get("guest_id") if visit.get("role") == "guest" else visit.get("host_id")
    return bool(isinstance(decision, dict) and decision.get("leave") is True and _text(decision.get("say"))
                and any(isinstance(row, dict) and row.get("actor_id") == own and row.get("kind") == "say"
                        and row.get("text") == decision["say"] for row in visit.get("log", [])))


def visit_card_status(visit: dict, *, now: float | None = None) -> str:
    status = _text(visit.get("status"))
    if status != "completed":
        return _STATUS.get(status, "这次相处已结束")
    if visit.get("farewell_confirmed") is True or confirmed_visit_farewell(visit):
        return "已告别归家"
    progress = visit.get("departure_progress") or visit.get("departure") or {}
    current = time.time() if now is None else now
    deadline = progress.get("deadline") if isinstance(progress, dict) else None
    if (isinstance(progress, dict) and progress.get("state") not in {"done", "failed"}
            and type(deadline) in {int, float} and math.isfinite(deadline) and deadline > current):
        return "相处已结束，等待告别"
    return "相处已结束"


def unfinished_theater_status(visit: dict) -> str:
    """Describe closure with verified timing and dialogue, without adding cast lines."""
    arrived = visit.get("arrived_at")
    if (visit.get("theater_version") != 1 or type(arrived) not in {int, float}
            or not math.isfinite(arrived) or arrived <= 0):
        return ""
    status = visit.get("status")
    reason = visit.get("end_reason")
    if status == "interrupted":
        if reason == OPENING_TIMEOUT_REASON:
            return "相见到时 · 话还没接上"
        return "相见中断 · 这一幕未完"
    if status == "expired":
        return "相见到时 · 这一幕未完"
    if status != "completed" or reason != "这回先到这里":
        return ""
    ended = visit.get("ended_at")
    # The legacy theater used a 30-minute window and this generic closing reason.
    if type(ended) not in {int, float} or not math.isfinite(ended) or ended < arrived + 30 * 60:
        return ""
    actors = (visit.get("host_id"), visit.get("guest_id"))
    if not all(isinstance(actor, str) and actor for actor in actors) or actors[0] == actors[1]:
        return ""
    turns = visit.get("turns")
    if isinstance(turns, dict) and all(type(turns.get(actor)) is int for actor in actors):
        return "相见到时 · 话还没接上" if any(turns[actor] == 0 for actor in actors) else ""
    farewells = _theater_farewell_rows(visit)
    speakers = {row["actor_id"] for row in visit.get("log") or ()
                if isinstance(row, dict) and row.get("kind") == "say" and row.get("actor_id") in actors
                and not (type(row.get("seq")) is int and row["seq"] in farewells)
                and type(row.get("at")) in {int, float} and arrived < row["at"] < ended
                and _text(row.get("text"))}
    return "相见到时 · 话还没接上" if len(speakers) < 2 else ""


def _zone(value: str | tzinfo | None) -> tzinfo:
    if isinstance(value, tzinfo):
        return value
    try:
        return ZoneInfo(value or "Asia/Shanghai")
    except (ZoneInfoNotFoundError, ValueError, TypeError):
        return datetime_timezone.utc


def _date(value: Any, zone: tzinfo) -> datetime | None:
    if isinstance(value, bool):
        return None
    try:
        number = float(value)
        if not math.isfinite(number) or number <= 0:
            return None
        return datetime.fromtimestamp(number / 1000 if number >= 1e12 else number, zone)
    except (ValueError, TypeError, OverflowError, OSError):
        return None


def _parts(row: dict) -> list[dict[str, str]]:
    """Mirror the reader's evidence categories, including typed legacy composites."""
    kind = _text(row.get("kind"))
    category = _TEXT_TYPES.get(kind, "chronicle")
    spoken = category == "speech" or not kind
    neutral = bool(kind) and category in {"chronicle", "status"}
    parts: list[dict[str, str]] = []

    def add(part_type: str, value: Any) -> None:
        text = _text(value)
        if text and not any(part["type"] == part_type and part["text"] == text for part in parts):
            parts.append({"type": part_type, "text": text, "label": _LABELS[part_type]})

    if spoken:
        add("speech", row.get("say"))
    add(category, row.get("text"))
    if not spoken:
        add(category, row.get("say"))
    add(category if neutral else "intent", row.get("action"))
    add(category if neutral else "result", row.get("result"))
    return parts


def _identity(visit: dict, row: dict) -> tuple[str, str]:
    actor_id = _text(row.get("actor_id"))
    actors = [(side, actor) for side in ("local", "remote")
              if isinstance(actor := visit.get(side), dict)]
    def public_id(side: str, actor: dict) -> str:
        explicit = _text(actor.get("id"))
        if explicit:
            return explicit
        # Durable local actors have a short actor_id; log rows use the public
        # identity. The confirmed role supplies that identity without guessing
        # from a character's display name or an arbitrary suffix.
        role = _text(visit.get("role"))
        if side == "local" and role in {"host", "guest"}:
            return _text(visit.get("host_id" if role == "host" else "guest_id"))
        return ""

    exact = [(side, actor) for side, actor in actors if actor_id and public_id(side, actor) == actor_id]
    matches = exact or [(side, actor) for side, actor in actors if actor_id and actor.get("actor_id") == actor_id]
    if len(matches) != 1:
        legacy = _text(row.get("speaker")) or _text(row.get("name")) if not actor_id else ""
        return "unknown", "来源未确认" + (f" · {legacy}" if legacy else "")
    side, actor = matches[0]
    name = _text(actor.get("name")) or ("本方" if side == "local" else "对方")
    names = [_text(actor.get("name")) for _, actor in actors]
    if len(names) == 2 and names[0] and names[0] == names[1]:
        name = ("本方" if side == "local" else "对方") + f" · {name}"
    return side, name


def _units(text: str) -> int:
    return sum(2 if unicodedata.east_asian_width(char) in {"W", "F"} else 1 for char in text)


def _lines(text: str, width: int = 49) -> int:
    return sum(max(1, math.ceil(_units(line) / width)) for line in text.split("\n"))


def _entry_height(entry: dict) -> int:
    if entry["category"] == "route":
        return 76 + sum(48 + _lines(stop["place"] + " · " + stop["activity"], 62) * 27
                        for stop in entry["stops"])
    return 92 + sum(_lines(part["text"]) * (44 if part["type"] == "speech" else 39)
                    + (30 if part["label"] else 8) for part in entry["parts"])


def _continues(previous: dict, row: dict) -> bool:
    if row.get("node_id") and previous.get("node_id") and row["node_id"] != previous["node_id"]:
        return False
    seq, before = row.get("seq"), previous.get("seq")
    sequenced = type(seq) is int and seq > 0 and type(before) is int and before > 0
    if sequenced and seq != before + 1:
        return False
    times = [value if type(value) in {int, float} and math.isfinite(value) and value > 0 else 0
             for value in (row.get("at"), previous.get("at"))]
    if all(times) and abs(times[0] - times[1]) >= 3:
        return False
    return sequenced or all(times)


def _experienced_stop(stop: dict, visit_end: datetime | None, zone: tzinfo) -> bool:
    """A timed destination needs actual time there; untimed legacy records stay intact."""
    start = _date(stop.get("started_at"), zone)
    if start is None:
        return True
    ends = [value for value in (_date(stop.get("ended_at"), zone), visit_end) if value is not None]
    return not ends or start < min(ends)


def _current_stop(outing: dict, zone: tzinfo) -> dict:
    """Recover the current stop's actual departure without taking a future planned stop."""
    started = _date(outing.get("started_at"), zone)
    if started is None:
        return outing
    route = outing.get("route") if isinstance(outing.get("route"), list) else []
    for row in reversed(route):
        if (isinstance(row, dict) and _date(row.get("started_at"), zone) == started
                and (_text(row.get("place")) or _text(row.get("location"))) == _text(outing.get("place"))):
            return {**outing, **row}
    return outing


def _entries(visit: dict, zone: tzinfo, *, merge_steps: bool = True) -> list[dict]:
    entries: list[dict] = []
    outing = visit.get("outing") if isinstance(visit.get("outing"), dict) else {}
    route = outing.get("route") if isinstance(outing.get("route"), list) else []
    stops = [{"place": _text(row.get("place")) or _text(row.get("location")),
              "activity": _text(row.get("activity")) or _text(row.get("title")), "index": index + 1}
             for index, row in enumerate(route) if isinstance(row, dict)
             and _experienced_stop(row, _date(visit.get("ended_at"), zone), zone)
             and (_text(row.get("place")) or _text(row.get("location"))
                  or _text(row.get("activity")) or _text(row.get("title")))]
    if stops:
        entries.append({"category": "route", "side": "shared", "stops": stops,
                        "continued": False, "parts": [], "seq": None})
    logs = visit.get("log") if isinstance(visit.get("log"), list) else []
    moments: list[dict] = []
    can_continue = False
    for row in logs:
        if not isinstance(row, dict):
            can_continue = False
            continue
        kind = _text(row.get("kind"))
        if kind == "contact_status" or kind == "activity" and _text(row.get("text")).startswith(("开始相处：", "开始相处:")):
            can_continue = False
            continue
        parts = _parts(row)
        if not parts:
            can_continue = False
            continue
        category = "speech" if any(part["type"] == "speech" for part in parts) else parts[0]["type"]
        side, speaker = _identity(visit, row)
        date = _date(row.get("at"), zone)
        entry = {"category": category, "kind": kind,
                 "kind_class": kind if kind in {"arrival", "say", "invitation", "contact_reply", "action", "action_plan", "experience", "result", "activity", "event"} else "record",
                 "side": side,
                 "speaker": speaker, "initial": speaker.split(" · ")[-1][:1],
                 "time": date.strftime("%H:%M") if date else "", "day": date.strftime("%m.%d") if date else "",
                 "seq": row.get("seq"), "parts": parts, "continued": False,
                 "tag": {"arrival": "相见", "invitation": "约见电话", "contact_reply": "电话答复",
                         "activity": "一起做的事", "event": "途中小事", "result": "发生的结果",
                         "outcome": "发生的结果", "milestone": "发生的结果",
                         "action_control": "行动调整"}.get(kind, "共同经历")}
        if kind == "result" and isinstance(row.get("action_seqs"), list):
            entry["action_seqs"] = row["action_seqs"]
        if kind == "event" and type(row.get("basis_seq")) is int:
            entry["basis_seq"] = row["basis_seq"]
        if kind == "arrival":
            # The system's stock arrival sentence is represented by the neutral
            # milestone, just as in the journal reader. Keep any actual detail.
            entry["parts"] = [part for part in parts if part["text"].rstrip("。！!")
                              != "双方接受邀请，开始在东道主世界相处"]
        previous = moments[-1] if moments else None
        if (merge_steps and can_continue and kind in {"action", "action_plan", "experience"} and side != "unknown" and previous
                and previous["category"] == "speech" and previous["side"] == side
                and kind not in previous["source_kinds"] and previous["source_row"].get("actor_id") == row.get("actor_id")
                and _continues(previous["source_row"], row)):
            previous["parts"].extend(parts)
            previous["source_kinds"].append(kind)
            previous["source_row"] = row
        else:
            entry.update(source_row=row, source_kinds=[kind])
            moments.append(entry)
        can_continue = True

    for moment in moments:
        moment.pop("source_row")
        moment.pop("source_kinds")
        # One complete keepsake: paragraphs and source moments need no page
        # boundaries. Let the renderer capture their natural full height.
        if moment["parts"] or moment["kind"] == "arrival":
            entries.append(moment)
    return entries


def build_visit_card_pages(visit: dict, *, timezone: str | tzinfo | None = None,
                           max_page_height: int = 5200, now: float | None = None,
                           compact: bool = False) -> list[dict]:
    """Build one card from an ended visit's confirmed transcript.

    The list-shaped API and ``max_page_height`` remain compatible with callers;
    height is never a pagination or cropping boundary. Render the entire card.
    No invitations, private thoughts or unconfirmed plans outside ``log`` are read.
    """
    if not isinstance(visit, dict) or _text(visit.get("status")) not in _TERMINAL:
        return []
    zone = _zone(timezone)
    start = _date(visit.get("arrived_at") or visit.get("started_at") or visit.get("created_at"), zone)
    end = _date(visit.get("ended_at"), zone)
    local = visit.get("local") if isinstance(visit.get("local"), dict) else {}
    remote = visit.get("remote") if isinstance(visit.get("remote"), dict) else {}
    outing = visit.get("outing") if isinstance(visit.get("outing"), dict) else {}
    scene = visit.get("scene") if isinstance(visit.get("scene"), dict) else {}
    if visit.get("outing_version") == 1 and not outing.get("place"):
        scene = {}  # This extension's scene is still a proposal until its outing is confirmed.
    met = _date(visit.get("arrived_at"), zone) is not None or visit.get("contact_success") is True
    place = (_text(outing.get("place")) or _text(scene.get("place"))) if met else ""
    activity = (_text(outing.get("activity")) or _text(scene.get("activity"))) if met else ""
    current = _current_stop(outing, zone)
    if met and outing and not _experienced_stop(current, end, zone):
        departure = _date(current.get("departed_at"), zone)
        traveling = bool(current.get("travel_seconds")) and (not departure or not end or departure <= end)
        origin = _text(current.get("origin_place"))
        place = f"{origin or '途中'} → {place or '约好的地方'}" if traveling else origin
        activity = "当时还在途中，约好的共同活动尚未开始。" if traveling else "约好的共同活动尚未开始。"
    interval = start.strftime("%H:%M") if start else "时刻未记"
    if end and start and end >= start:
        interval += " — " + (end.strftime("%H:%M") if end.date() == start.date() else end.strftime("%m.%d %H:%M"))
    duration = ""
    if end and start and end >= start:
        minutes = int((end - start).total_seconds() // 60)
        duration = f"{minutes // 60} 小时 {minutes % 60} 分钟" if minutes >= 60 else f"{minutes} 分钟"
    base = {"title": place or ("一次相见，留在这里" if met else "一次约见的记录"),
            "activity": activity, "local_name": _text(local.get("name")) or "本方",
            "remote_name": _text(remote.get("name")) or _text(visit.get("peer_name")) or "友邻",
            "date": start.strftime("%Y.%m.%d") if start else "日期未记", "interval": interval,
            "duration": duration, "status": visit_card_status(visit, now=now),
            "end_time": end.strftime("%H:%M") if end else "", "end_reason": _text(visit.get("end_reason")),
            "width": CARD_WIDTH, "met": met}
    theater = compact and met
    edition = visit.get("theater_edition") if theater else None
    title = _text(edition.get("title"))[:22] if isinstance(edition, dict) else ""
    edition_rows = edition.get("rows") if title else None
    edition_rows = (edition_rows if isinstance(edition_rows, list) and 3 <= len(edition_rows) <= 12
                    and all(type(seq) is int for seq in edition_rows) else None)
    if not edition_rows:
        title = ""
    staged = theater and (visit.get("theater_version") == 1 or bool(edition_rows))
    rows = _entries(visit, zone, merge_steps=not staged)
    if theater:
        if unfinished := unfinished_theater_status(visit):
            base["status"] = unfinished
            if base["end_reason"] in {"这回先到这里", OPENING_TIMEOUT_REASON}:
                base["end_reason"] = ""
        if title:
            base.update(title=title, activity=place)
        elif len(activity) > 68:
            base["activity"] = activity[:67].rstrip("，、；： ") + "…"
        rows = theater_moments(rows, activity if not title else "", staged=staged,
                               edition_rows=edition_rows, farewells=_theater_farewell_rows(visit))
        if any(part["text"] == base["end_reason"] for row in rows for part in row["parts"]):
            base["end_reason"] = ""
    if not rows:
        rows = [{"category": "chronicle", "kind": "empty", "kind_class": "empty", "side": "shared", "tag": "相见记录",
                 "seq": None, "time": "", "day": "", "continued": False,
                 "parts": [{"type": "chronicle", "label": "", "text":
                            "这次相见没有留下可选的公开片段。" if theater else
                            "这次相见没有留下逐句经过。" if met else "这次约见没有留下逐句经过。"}]}]
    return [{**base, "entries": rows, "theater": theater,
             "estimated_height": 920 + sum(_entry_height(row) for row in rows),
             "page": 1, "pages": 1, "first": True, "last": True}]


def render_visit_card_html(page: dict) -> str:
    """Render a page for local browser screenshots; AstrBot already bundles Jinja2."""
    from jinja2 import Environment, StrictUndefined
    return Environment(autoescape=True, undefined=StrictUndefined).from_string(visit_card_template()).render(**page)


def visit_theater_excerpt(visit: dict) -> list[dict]:
    """Editor-only projection with the same selected words as the PNG."""
    pages = build_visit_card_pages(visit, compact=True)
    if not pages or not pages[0]["theater"]:
        return []
    return [{"type": row["category"], "side": row["side"], "name": row.get("speaker", ""),
             "kind": row["kind"], "text": row["parts"][0]["text"], "movement": row.get("movement", 1)}
            for row in pages[0]["entries"] if row["kind"] != "empty"]
