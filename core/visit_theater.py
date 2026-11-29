"""Choose a short scene from confirmed public moments, using their original words."""

from __future__ import annotations

import re

MAX_MOMENTS = 8
MAX_TEXT = 620
MAX_LINE = 220
_RESULTS = {"result", "outcome", "milestone"}
_UNSETTLED = re.compile(r"尚未|仍未|还没|未完成|未开始|没(有)?结清|准备|待确认|仍在原位|保持原样|没有被碰动")


def _words(value: str) -> str:
    return "".join(char for char in value.casefold() if char.isalnum())


def _similar(left: str, right: str) -> bool:
    left, right = _words(left), _words(right)
    if left == right:
        return True
    if min(len(left), len(right)) < 12:
        return False
    a = {left[index:index + 2] for index in range(len(left) - 1)}
    b = {right[index:index + 2] for index in range(len(right) - 1)}
    return len(a & b) / max(len(a), len(b)) >= .7


def _line(moment: dict) -> str:
    return moment["parts"][0]["text"]


def theater_moments(entries: list[dict], activity: str) -> list[dict]:
    """Keep setup, each voice, an incident and a result where the record has them."""
    moments = []
    for entry in entries:
        kind = entry.get("kind")
        if kind in {"say", "contact_reply", "invitation", "", None}:
            if entry["side"] not in {"local", "remote"}:
                continue
            part_type = "speech"
        elif kind in _RESULTS:
            part_type = "result"
        elif kind in {"activity", "event", "scene", "arrival"}:
            part_type = "chronicle"
        else:
            continue
        parts = [part for part in entry["parts"] if part["type"] == part_type and len(part["text"]) <= MAX_LINE]
        if not parts or kind in {"activity", "scene"} and _similar(parts[0]["text"], activity):
            continue
        moments.append({**entry, "parts": parts[:1]})

    spoken = [index for index, row in enumerate(moments) if row["kind"] in {"say", "", None}]
    if not spoken:
        spoken = [index for index, row in enumerate(moments) if row["category"] == "speech"]
    results = [index for index, row in enumerate(moments) if row["kind"] in _RESULTS
               and not _UNSETTLED.search(_line(row))]
    events = [index for index, row in enumerate(moments) if row["kind"] == "event"]
    picked: set[int] = set()
    size = 0

    def keep(index: int) -> None:
        nonlocal size
        line = _line(moments[index])
        if (index in picked or len(picked) >= MAX_MOMENTS or size + len(line) > MAX_TEXT
                or any(_similar(line, _line(moments[other])) for other in picked)):
            return
        picked.add(index)
        size += len(line)

    if results:
        keep(results[-1])
    if events:
        keep(events[0])
    if spoken:
        keep(spoken[0])
        for index in spoken[1:]:
            if moments[index]["side"] != moments[spoken[0]]["side"]:
                keep(index)
                if index in picked:
                    break
        # Choose a closing line from the exchange; the renderer suppresses a
        # second copy of it in the ending status.
        keep(spoken[-1])
    if len(results) >= 2:
        keep(results[-2])
    if not spoken and not events:
        for index, row in enumerate(moments):
            if row["kind"] in {"activity", "scene", "arrival"}:
                keep(index)
                break

    anchors = events[:1] + results[-2:]

    def relevance(index: int) -> tuple[int, int, int]:
        line = _line(moments[index])
        distance = min((abs(index - anchor) for anchor in anchors), default=2)
        voice = any(mark in line for mark in "？?！!——…")
        return (max(0, 4 - distance) + 2 * voice, -abs(len(line) - 32), -index)

    for index in sorted(spoken, key=relevance, reverse=True):
        keep(index)
    return [moments[index] for index in sorted(picked)]
