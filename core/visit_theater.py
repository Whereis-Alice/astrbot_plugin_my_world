"""Project the public ledger into a short play, keeping the actions and words attributable."""

from __future__ import annotations

import re

_RESULTS = {"result", "outcome", "milestone"}
_DIALOGUE = {"say", "", None}
_SETUP = {"arrival", "activity", "scene"}
_UNSETTLED = re.compile(r"尚未|仍未|还没|未完成|未开始|没(?:有)?结清|待确认|仍在原位|保持原样|没有被碰动")
_QUOTE = re.compile(r'“[^”]{3,}”|「[^」]{3,}」|"[^"\n]{3,}"')


def _line(moment: dict) -> str:
    return moment["parts"][0]["text"]


def _key(value: str) -> str:
    return "".join(char for char in value.casefold() if char.isalnum())


def _phrases(value: str) -> set[str]:
    value = _key(value)
    return {value[index:index + 3] for index in range(len(value) - 2)}


def theater_moments(entries: list[dict], activity: str, *, staged: bool = False) -> list[dict]:
    moments = []
    for entry in entries:
        kind = entry.get("kind")
        if kind in _DIALOGUE or kind in {"invitation", "contact_reply"}:
            if entry["side"] not in {"local", "remote"}:
                continue
            part_type = "speech"
        elif kind in _RESULTS:
            part_type = "result"
        elif kind in _SETUP or kind == "event":
            part_type = "chronicle"
        elif staged and kind == "action_control" and entry["side"] in {"local", "remote"}:
            part_type = "chronicle"
        else:
            continue
        parts = [part for part in entry["parts"] if part["type"] == part_type and len(part["text"]) <= 260]
        if not parts:
            continue
        line = parts[0]["text"]
        if (kind in _SETUP and _key(line) == _key(activity)) or (not staged and kind in _RESULTS and _UNSETTLED.search(line)):
            continue
        moments.append({**entry, "parts": parts[:1]})

    spoken = [i for i, row in enumerate(moments) if row.get("kind") in _DIALOGUE]
    if not spoken:
        spoken = [i for i, row in enumerate(moments) if row["category"] == "speech"]
    changes = [i for i, row in enumerate(moments) if row["kind"] in _RESULTS or row["kind"] == "event"]
    events = [i for i in changes if moments[i]["kind"] == "event"]
    results = [i for i in changes if moments[i]["kind"] in _RESULTS]
    chosen: set[int] = set()
    keys: set[str] = set()
    remaining = 880 if staged else 680
    limit = 11 if staged else 8

    def keep(index: int) -> None:
        nonlocal remaining
        line = _line(moments[index])
        key = _key(line) or line
        if index in chosen or key in keys or len(chosen) >= limit or len(line) > remaining:
            return
        chosen.add(index)
        keys.add(key)
        remaining -= len(line)

    if changes:
        keep(results[-1] if results else changes[-1])
    if events:
        keep(events[0])
    if spoken:
        keep(spoken[0])
        counterpart = next((i for i in spoken[1:] if moments[i]["side"] != moments[spoken[0]]["side"]), None)
        if counterpart is not None:
            keep(counterpart)
        keep(spoken[-1])
        quoted = [i for i in spoken[1:-1] if _QUOTE.search(_line(moments[i]))]
        if quoted and results:
            offer = max(quoted, key=lambda i: max(len(_key(match.group())) for match in _QUOTE.finditer(_line(moments[i]))))
            response = next((i for i in spoken if offer < i < spoken[-1]
                             and moments[i]["side"] != moments[offer]["side"]), None)
            keep(offer)
            if response is not None:
                keep(response)

    # A choice that names what changed, or gives the exact words of an object
    # made together, carries more of the scene than a nearby recap.
    evidence = [(i, _phrases(_line(moments[i]))) for i in changes]
    selected_spoken = set(spoken)

    def importance(index: int) -> tuple[int, int, int]:
        row = moments[index]
        line = _line(row)
        if index in selected_spoken:
            phrases = _phrases(line)
            before_change = max((min(5, len(words & phrases)) for i, words in evidence if 0 <= i - index <= 4), default=0)
            return (5 if _QUOTE.search(line) else 3, before_change, -index)
        if row["kind"] in _RESULTS:
            return 3, 0, index
        if row["kind"] == "action_control":
            return 2, 0, -index
        return 1, 0, -index

    eligible = selected_spoken | set(changes)
    if staged:
        eligible.update(i for i, row in enumerate(moments) if row["kind"] == "action_control")
    if not eligible:
        eligible.update(i for i, row in enumerate(moments) if row["kind"] in _SETUP)
    for index in sorted(eligible, key=importance, reverse=True):
        keep(index)

    ordered = sorted(chosen)
    turn = next((i for i in events + results if len(ordered) > 3 and i in ordered[1:-1]), None)
    curtain = results[-1] if results and turn is not None and results[-1] > turn else None
    return [{**moments[i], "movement": 3 if curtain is not None and i >= curtain
             else 2 if turn is not None and i >= turn else 1} for i in ordered]
