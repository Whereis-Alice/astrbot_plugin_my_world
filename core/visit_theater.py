"""Project the public ledger into a short play, keeping the actions and words attributable."""

from __future__ import annotations

import re

OPENING_TIMEOUT_REASON = "到点时还没接上话，只保留这段开场"

_RESULTS = {"result", "outcome", "milestone"}
_DIALOGUE = {"say", "", None}
_SETUP = {"arrival", "activity", "scene"}
_UNSETTLED = re.compile(r"尚未|仍未|还没|未完成|未开始|没(?:有)?结清|待确认|仍在原位|保持原样|没有被碰动")
_QUOTE = re.compile(r'“[^”]{3,}”|「[^」]{3,}」|"[^"\n]{3,}"')
_DECISION = re.compile(r"改成|改作|我不(?:猜|玩|看|等|试|抢|拆|翻)了|到这[里儿]就|就这么定")
_CONTACT = {"invitation", "contact_reply"}
_ACTIONS = {"action", "action_plan", "action_control"}
_PLAY_ROWS = 20
_PLAY_CHARS = 1600


def _line(moment: dict) -> str:
    return moment["parts"][0]["text"]


def _key(value: str) -> str:
    return "".join(char for char in value.casefold() if char.isalnum())


def _phrases(value: str) -> set[str]:
    value = _key(value)
    return {value[index:index + 3] for index in range(len(value) - 2)}


def _referenced_event(moments: list[dict], events: list[int]) -> tuple[int, ...]:
    """Keep a later change when nearby dialogue explicitly refers to it."""
    best = (0, 0)
    pair = ()
    for event in events:
        detail = _phrases(_line(moments[event]))
        for i in range(max(0, event - 3), min(len(moments), event + 4)):
            row = moments[i]
            if row["category"] != "speech" or row["kind"] in _CONTACT:
                continue
            overlap = len(detail & _phrases(_line(row)))
            score = (overlap, -abs(event - i))
            if overlap >= 2 and score > best:
                best, pair = score, (event, i)
    return pair


def _play_moments(moments: list[dict], edition_rows: list[int] | None,
                  farewells: set[int]) -> list[dict]:
    """Keep conversations intact, with a few original records to set the stage."""
    spoken = [i for i, row in enumerate(moments) if row["category"] == "speech"]
    events = [i for i, row in enumerate(moments) if row["kind"] == "event"]
    scenes = [i for i, row in enumerate(moments) if row["kind"] in _SETUP]
    results = [i for i, row in enumerate(moments) if row["kind"] in _RESULTS]
    preferred = set(edition_rows or ())
    opening = next(iter(events or scenes), None)
    result = next((i for i in reversed(results) if moments[i].get("seq") in preferred),
                  results[-1] if results else None)
    chosen: set[int] = set()
    seen: set[tuple[str, str]] = set()
    remaining = _PLAY_CHARS

    def keep(*indices: int | None, together: bool = False) -> None:
        nonlocal remaining
        added = {}
        for i in indices:
            if i is None or i in chosen or len(chosen) >= _PLAY_ROWS:
                continue
            row = moments[i]
            line = _line(row)
            key = (row["side"] if row["category"] in {"speech", "intent"} else row["category"],
                   _key(line) or line)
            if key in seen or key in added:
                continue
            added[key] = i
        size = sum(len(_line(moments[i])) for i in added.values())
        if together and (len(chosen) + len(added) > _PLAY_ROWS or size > remaining):
            return
        for key, i in added.items():
            length = len(_line(moments[i]))
            if len(chosen) < _PLAY_ROWS and length <= remaining:
                chosen.add(i)
                seen.add(key)
                remaining -= length

    if spoken:
        first, last = spoken[0], spoken[-1]
        invite = next((i for i in spoken if moments[i]["kind"] == "invitation"), first)
        counterpart = next((i for i in spoken if i > invite and moments[i]["side"] != moments[invite]["side"]), None)
        keep(invite, counterpart)
        keep(*(i for i in spoken if moments[i].get("seq") in farewells))
        keep(last)
        if not farewells:
            keep(next((i for i in reversed(spoken[:-1]) if moments[i]["side"] != moments[last]["side"]), None))
        if opening is not None:
            keep(next((i for i in spoken if i > opening), None), opening)
        if result is not None:
            premise = next((i for i in reversed(spoken) if i < result), None)
            reaction = next((i for i in spoken if i > result), None)
            keep(premise, reaction, result)

        exchanges = tuple(zip(spoken, spoken[1:]))
        for setup, reply in reversed(exchanges):
            if (moments[setup]["side"] != moments[reply]["side"] and _DECISION.search(_line(moments[setup]))
                    and _phrases(_line(moments[setup])) & _phrases(_line(moments[reply]))):
                keep(setup, reply, together=True)
                break
        # If the edit picks one line, preserve the other voice in its nearest
        # exchange before filling space with other lines or stage directions.
        for setup, reply in exchanges:
            if (moments[setup]["side"] != moments[reply]["side"]
                    and any(moments[i].get("seq") in preferred for i in (setup, reply))):
                keep(setup, reply, together=True)
        keep(*(i for i in spoken if moments[i].get("seq") in preferred))
    else:
        keep(opening, result)

    by_seq = {row["seq"]: i for i, row in enumerate(moments) if type(row.get("seq")) is int}
    legacy_events = []
    for i in events:
        cause = by_seq.get(moments[i].get("basis_seq"))
        if cause is not None and cause < i:
            keep(cause, i, together=True)
        elif i != opening:
            legacy_events.append(i)
    if spoken and not preferred:
        keep(*_referenced_event(moments, legacy_events), together=True)
    keep(*spoken)

    additional = [i for i in events + results if i not in {opening, result} and moments[i].get("seq") in preferred]
    keep(*sorted(additional)[:2])
    supporting_actions = {seq for i in chosen if moments[i]["kind"] in _RESULTS
                          for seq in moments[i].get("action_seqs", ()) if type(seq) is int}
    keep(*[i for i, row in enumerate(moments) if row["kind"] in _ACTIONS and row.get("seq") in supporting_actions][:2])
    if not supporting_actions:
        # One independent choice can explain what followed, but a sequence
        # of unexecuted plans belongs in the complete visit record.
        keep(next((i for i, row in enumerate(moments) if row["kind"] in _ACTIONS
                   and (row.get("seq") in preferred or not spoken)), None))
    ordered = sorted(chosen)
    last_exchange = next((i for i in reversed(spoken) if i in chosen
                          and (i != spoken[-1] or len(spoken) == 1)), None)
    closing = next((i for i in ordered if moments[i].get("seq") in farewells), last_exchange)
    scene_start = opening if ordered and opening != ordered[0] else None
    return [{**moments[i], "movement": 3 if closing is not None and closing != ordered[0] and i >= closing
             else 2 if scene_start is not None and i >= scene_start
             else 1} for i in ordered]


def theater_moments(entries: list[dict], activity: str, *, staged: bool = False,
                    edition_rows: list[int] | None = None, farewells: set[int] | None = None) -> list[dict]:
    moments = []
    for entry in entries:
        kind = entry.get("kind")
        if kind in _DIALOGUE or kind in _CONTACT:
            if entry["side"] not in {"local", "remote"}:
                continue
            part_type = "speech"
        elif kind in _RESULTS:
            part_type = "result"
        elif kind in _SETUP or kind == "event":
            part_type = "chronicle"
        elif staged and kind == "action_control" and entry["side"] in {"local", "remote"}:
            part_type = "chronicle"
        elif staged and kind in {"action", "action_plan"}:
            if entry["side"] not in {"local", "remote"}:
                continue
            part_type = "intent"
        else:
            continue
        limit = 500 if staged else 260
        parts = [part for part in entry["parts"] if part["type"] == part_type and len(part["text"]) <= limit]
        if not parts:
            continue
        line = parts[0]["text"]
        if (kind in _SETUP and _key(line) == _key(activity)) or (not staged and kind in _RESULTS and _UNSETTLED.search(line)):
            continue
        moments.append({**entry, "parts": parts[:1]})

    if staged:
        return _play_moments(moments, edition_rows, farewells or set())

    spoken = [i for i, row in enumerate(moments) if row.get("kind") in _DIALOGUE]
    if not spoken:
        spoken = [i for i, row in enumerate(moments) if row["category"] == "speech"]
    changes = [i for i, row in enumerate(moments) if row["kind"] in _RESULTS or row["kind"] == "event"]
    events = [i for i in changes if moments[i]["kind"] == "event"]
    results = [i for i in changes if moments[i]["kind"] in _RESULTS]
    chosen: set[int] = set()
    keys: set[str] = set()
    remaining = 680
    limit = 8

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

    if spoken:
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
    if not eligible:
        eligible.update(i for i, row in enumerate(moments) if row["kind"] in _SETUP)
    for index in sorted(eligible, key=importance, reverse=True):
        keep(index)

    ordered = sorted(chosen)
    turn = next((i for i in events + results if len(ordered) > 3 and i in ordered[1:-1]), None)
    curtain = results[-1] if results and turn is not None and results[-1] > turn else None
    return [{**moments[i], "movement": 3 if curtain is not None and i >= curtain
             else 2 if turn is not None and i >= turn else 1} for i in ordered]
