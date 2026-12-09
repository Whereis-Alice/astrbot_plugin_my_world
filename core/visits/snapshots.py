"""Validate public journey snapshots before committing any reply fields."""
from __future__ import annotations

import math
import copy
from .protocol import RESERVED, TERMINAL, clean_action_control, clean_outing_offer, text, validate_outing_request_maps
from .outings import (CHECKPOINT_LEASE_SECONDS, confirmed_progress_lease_limit, outing_enabled,
                     valid_activity, valid_quiet_action_ids, validate_contact_lease_version,
                     validate_quiet_clock_version, QUIET_CLOCK_VERSION)
from .history_pages import extended_history, expand_snapshot
from .activities import apply_action_control, validate_shared_activity
from .departure import validate_departure_snapshot
from .theater import THEATER_VERSION, theater_enabled
from .director import DIRECTOR_VERSION, clean_story_direction, director_enabled, scene_event_bases


def validate_snapshot(visit: dict, remote: dict, *, now: float | None = None) -> dict:
    if not isinstance(remote, dict) or remote.get("id") != visit["id"]:
        raise ValueError("无效旅程快照")
    remote = expand_snapshot(_route_expansion_base(visit, remote), remote)
    if "contact_lease_version" in remote:
        validate_contact_lease_version(remote["contact_lease_version"])
    if "quiet_clock_version" in remote:
        validate_quiet_clock_version(remote["quiet_clock_version"])
    actors = {visit["host_id"], visit["guest_id"]}
    if any(remote.get(key) != visit[key] for key in ("host_id", "guest_id")):
        raise ValueError("旅程参与者不一致")
    status = remote.get("status")
    if not isinstance(status, str) or status not in RESERVED | TERMINAL:
        raise ValueError("无效旅程状态")
    if "manual" in remote and (type(remote["manual"]) is not bool or remote["manual"] != bool(visit.get("manual"))):
        raise ValueError("人工安排标记不一致")
    if outing_enabled(visit) and (type(remote.get("outing_version")) is not int or remote["outing_version"] != 1):
        raise ValueError("共同活动版本不一致")
    if "theater_version" in remote:
        if (type(remote["theater_version"]) is not int or remote["theater_version"] != THEATER_VERSION
                or not theater_enabled(visit)):
            raise ValueError("短剧场景版本无效")
    elif theater_enabled(visit) and visit["status"] != "inviting":
        raise ValueError("已经确认的短剧场景版本不能更改")
    if "director_version" in remote:
        if (not theater_enabled(visit) or not director_enabled(visit)
                or type(remote["director_version"]) is not int or remote["director_version"] != DIRECTOR_VERSION
                or type(remote.get("director_opened")) is not bool):
            raise ValueError("场面导演快照无效")
        if visit["role"] == "guest" and visit.get("director_opened") and not remote["director_opened"]:
            raise ValueError("已经确认的开场不能回退")
    elif ("director_opened" in remote or director_enabled(visit) and visit["status"] != "inviting"):
        raise ValueError("已经确认的场面导演版本不能更改")
    if "theater_direction" in remote:
        direction = remote["theater_direction"]
        if (not director_enabled(visit) or not remote.get("director_opened") or not isinstance(direction, dict)
                or set(direction) not in ({"opening"}, {"opening", "pivot"})
                or any(not clean_story_direction(value) or clean_story_direction(value) != value
                       for value in direction.values())):
            raise ValueError("小剧场主题无效")
    if visit["role"] == "guest" and any((remote.get("theater_direction") or {}).get(key) != value
            for key, value in (visit.get("theater_direction") or {}).items()):
        raise ValueError("已经收到的小剧场主题不能改写")
    for name, lower in (("max_calls", 2), ("turn_limit", 1)):
        if name in remote and (type(remote[name]) is not int or not lower <= remote[name] <= visit[name]):
            raise ValueError("旅程预算无效")
    for name in ("intro", "end_reason"):
        if name in remote and (not isinstance(remote[name], str) or len(remote[name]) > 500):
            raise ValueError("旅程说明无效")
    for name in ("created_at", "arrived_at", "expires_at", "next_at", "ended_at"):
        if name in remote:
            value = remote[name]
            if type(value) not in {int, float} or not math.isfinite(value) or value < 0:
                raise ValueError("旅程时间无效")
    if (remote.get("arrived_at") and not visit.get("arrived_at")
            and (visit["status"] in TERMINAL or now is not None and visit["expires_at"] <= now)):
        raise ValueError("已经结束或到期的邀请不能再确认到访")
    if status in {"active", "finishing"} and not remote.get("arrived_at"):
        raise ValueError("旅程尚未确认到访")
    if "next_actor" in remote and (not isinstance(remote["next_actor"], str)
                                   or remote["next_actor"] not in actors):
        raise ValueError("旅程回合来源无效")
    if "event_stage" in remote and (not isinstance(remote["event_stage"], str)
            or remote["event_stage"] not in {"none", "offered", "skipped", "resolved"}):
        raise ValueError("旅程事件阶段无效")
    if "scene" in remote:
        scene = remote["scene"]
        if not isinstance(scene, dict) or any(not isinstance(scene.get(name, ""), str)
                or len(scene.get(name, "")) > limit
                for name, limit in (("place", 80), ("activity", 120), ("event", 240))):
            raise ValueError("旅程场景无效")
    if "turns" in remote:
        turns = remote["turns"]
        if (not isinstance(turns, dict) or set(turns) != actors
                or any(type(count) is not int or count < 0 or
                       not visit.get("manual") and not outing_enabled(visit) and count > visit["turn_limit"]
                       for count in turns.values())):
            raise ValueError("旅程回合数量无效")
        if visit["role"] == "guest" and any(turns[actor] < visit["turns"][actor] for actor in actors):
            raise ValueError("已确认的回合不能回退")
    if "calls" in remote:
        calls = remote["calls"]
        if not isinstance(calls, dict) or any(actor not in actors or type(count) is not int
                or count < 0 or not visit.get("manual") and not outing_enabled(visit)
                    and count > visit["max_calls"] // 2 + (visit["max_calls"] % 2 if actor == visit["host_id"] else 0)
                for actor, count in calls.items()):
            raise ValueError("旅程调用额度无效")
    if "log" in remote:
        logs = remote["log"]
        if not isinstance(logs, list) or not extended_history(visit) and len(logs) > 40:
            raise ValueError("旅程经过过长")
        for index, row in enumerate(logs):
            if (not isinstance(row, dict) or type(row.get("seq")) is not int or row["seq"] != index + 1
                    or not isinstance(row.get("actor_id"), str) or row["actor_id"] not in actors
                    or not isinstance(row.get("kind"), str) or not isinstance(row.get("text"), str)
                    or len(row["kind"]) > 40 or len(row["text"]) > 500):
                raise ValueError("旅程经过来源无效")
            if "at" in row and (type(row["at"]) not in {int, float}
                                or not math.isfinite(row["at"]) or row["at"] < 0):
                raise ValueError("旅程经过时间无效")
            if "theater_in_place" in row and (not director_enabled(visit) or row["kind"] != "action_plan"
                                               or row["theater_in_place"] is not True):
                raise ValueError("原地动作记录无效")
            if "basis_seq" in row:
                seq = row["basis_seq"]
                if (not director_enabled(visit) or row["kind"] != "event" or row["actor_id"] != visit["host_id"]
                        or type(seq) is not int or not 1 <= seq <= index
                        or seq not in scene_event_bases([logs[seq - 1]])):
                    raise ValueError("现场变化缺少已确认的依据")
            if "action_seqs" in row or "theater_done" in row:
                references = row.get("action_seqs")
                if (not director_enabled(visit) or row["kind"] != "result" or row["actor_id"] != visit["host_id"]
                        or not isinstance(references, list) or not 1 <= len(references) <= 2
                        or any(type(seq) is not int or not 1 <= seq <= index
                               or logs[seq - 1].get("theater_in_place") is not True for seq in references)
                        or references != sorted(set(references))
                        or "theater_done" in row and (row["theater_done"] is not True
                            or "at" not in row or row["at"] < remote.get("arrived_at", 0)
                            or now is not None and row["at"] > now + 300)):
                    raise ValueError("原地场景结果缺少已确认的动作依据")
    if "outing" in remote:
        if not outing_enabled(visit) or not valid_activity(remote["outing"], expires_at=remote.get("expires_at", visit["expires_at"]), now=now,
                quiet_clock_supported=(visit.get("quiet_clock_supported") is True
                                       and remote.get("quiet_clock_version") == QUIET_CLOCK_VERSION)):
            raise ValueError("共同活动时间或路线无效")
        prior_route = (visit.get("outing") or {}).get("route", [])
        route = remote["outing"]["route"]
        _validate_route_progress(visit, route, prior_route, now=now)
        outing = remote["outing"]
        if outing.get("return_agreed") and set(outing.get("farewells", {})) != actors:
            raise ValueError("共同归家必须保留双方独立原话")
        prior = visit.get("outing") or {}
        if (visit["role"] == "guest" and prior.get("stage") == outing.get("stage")
                and "pause_choices" in prior and "pause_choices" not in outing):
            raise ValueError("不能删除已确认的休息意愿")
        if "pause_choices" in outing:
            pauses = outing["pause_choices"]
            first, cadence = outing.get("pause_at"), outing.get("cadence_seconds")
            continued = outing.get("quiet_clock_version") == QUIET_CLOCK_VERSION
            limit = outing["quiet_contact_until"] if continued else outing["until"]
            pause_start = outing["until"] if continued else outing["started_at"]
            if (not isinstance(pauses, dict) or set(pauses) != actors
                    or any(type(value) not in {int, float} or not math.isfinite(value) or not 0 <= value <= 240
                           for value in pauses.values())
                    or type(first) not in {int, float} or not math.isfinite(first)
                    or not pause_start <= first < limit
                    or now is not None and first > now + outing.get("travel_seconds", 0) + 300
                    or type(cadence) not in {int, float} or not 1 <= cadence <= 180
                    or outing.get("quiet_until") != min(limit, first + max(cadence, *(value * 60 for value in pauses.values())))):
                raise ValueError("共同休息节奏无效")
            if visit["role"] == "guest":
                same_checkpoint = (len(route) == len(prior_route) and "pause_choices" in prior
                                   and prior.get("pause_at") == first)
                if same_checkpoint and any(prior.get(key) != outing.get(key) for key in
                                           ("pause_choices", "cadence_seconds", "quiet_until", "quiet_clock_version", "quiet_contact_until")):
                    raise ValueError("已经共同确认的休息意愿不能被改写")
                if continued and not same_checkpoint and limit != remote.get("expires_at", visit["expires_at"]):
                    raise ValueError("共同静处缺少本次有效联络期限证明")
                acknowledged = outing.get("quiet_action_ids", [])
                if not valid_quiet_action_ids(acknowledged):
                    raise ValueError("共同安静的已观察动作计时确认无效")
                if len(route) > len(prior_route) and acknowledged:
                    raise ValueError("新活动不能预先确认尚未发生的动作计时")
                if same_checkpoint:
                    if prior.get("quiet_action_ids", []) != acknowledged:
                        raise ValueError("已共同确认的动作计时注意不能被改写")
                elif not set(acknowledged) <= set(visit.get("decision_ready_action_ids", [])):
                    raise ValueError("共同安静缺少访客本次已观察的动作计时证明")
                if (not same_checkpoint and len(route) == len(prior_route)
                        and not _submitted_pause_choice(visit, remote)):
                    raise ValueError("共同休息缺少本次访客独立回应证明")
                expected = (prior["pause_choices"][visit["guest_id"]] if same_checkpoint
                            else (visit.get("decision") or {}).get("pause_minutes", 5))
                if pauses[visit["guest_id"]] != expected:
                    raise ValueError("不能替访客编造休息意愿")
        if visit["role"] == "guest" and len(route) > len(prior_route):
            offer = visit.get("outing_offer") or {}
            choice = visit.get("decision") or {}
            stop = route[-1]
            if (len(route) != len(prior_route) + 1 or choice.get("outing_accept") is not True
                    or choice.get("leave") is True or not offer
                    or any(stop.get(key) != offer.get(key) for key in ("place", "activity"))
                    or stop["until"] != stop["started_at"] + offer["minutes"] * 60):
                raise ValueError("共同活动缺少访客独立接受证明")
            if stop.get("travel_seconds", 0) != offer.get("travel_seconds", 0):
                raise ValueError("共同路程缺少访客独立接受证明")
            agreed = offer.get("return_after") is True and choice.get("return_after") is True
            if outing.get("return_agreed", False) != agreed or (agreed
                    and outing.get("farewells", {}).get(visit["guest_id"]) != choice.get("farewell", "")):
                raise ValueError("共同归家缺少访客本人原话")
        if prior and prior.get("stage") == outing.get("stage") and any(
                prior.get(key) != outing.get(key) for key in ("return_agreed", "farewells")):
            raise ValueError("已确认的归家安排不能被改写")
    if "outing_offer" in remote:
        offer = remote["outing_offer"]
        if (not outing_enabled(visit) or not isinstance(offer, dict)
                or clean_outing_offer(offer) != {**offer, "return_after": offer.get("return_after", False),
                                                "pause_minutes": offer.get("pause_minutes", 5)}):
            raise ValueError("共同活动提议无效")
    if "shared_activity" in remote:
        if not outing_enabled(visit) or not remote.get("outing"):
            raise ValueError("共同事项缺少已接受的活动")
        shared = validate_shared_activity(remote["shared_activity"], actors, outing=remote["outing"], now=now)
        _validate_shared_progress(visit, remote, shared)
        remote["shared_activity"] = shared
    elif visit.get("shared_activity") and visit["role"] == "guest":
        raise ValueError("已经确认的共同事项不能删除")
    remote = _merge_outing_requests(visit, remote, actors, now=now)
    holds = remote.get("budget_holds", {})
    if not isinstance(holds, dict) or not set(holds) <= actors:
        raise ValueError("自动相处等待来源无效")
    for hold in holds.values():
        if (not isinstance(hold, dict) or not isinstance(hold.get("reason", ""), str)
                or len(hold.get("reason", "")) > 240 or type(hold.get("reset_at")) not in {int, float}
                or not math.isfinite(hold["reset_at"]) or hold["reset_at"] < 0
                or now is not None and hold["reset_at"] > now + 172800):
            raise ValueError("自动相处等待时间无效")
    if visit["role"] == "guest" and holds.get(visit["guest_id"]) != visit.get("budget_holds", {}).get(visit["guest_id"]):
        raise ValueError("东道主不能替访客编造额度等待")
    expires = remote.get("expires_at", visit["expires_at"])
    if outing_enabled(visit) and visit.get("arrived_at") and expires > visit["expires_at"]:
        limit = confirmed_progress_lease_limit(visit, remote, now=now)
        previous_outing, next_outing = visit.get("outing") or {}, remote.get("outing") or {}
        if (len(next_outing.get("route", [])) > len(previous_outing.get("route", []))
                or next_outing.get("until", 0) > previous_outing.get("until", 0)):
            limit = max(limit, next_outing["until"] + CHECKPOINT_LEASE_SECONDS)
        prior_holds = visit.get("budget_holds", {})
        for actor, hold in holds.items():
            if hold["reset_at"] > prior_holds.get(actor, {}).get("reset_at", 0):
                limit = max(limit, hold["reset_at"] + CHECKPOINT_LEASE_SECONDS)
        if expires > limit:
            raise ValueError("联络期限延长缺少新确认的相处进展、共同活动或预算等待依据")
    if (visit["role"] == "guest" and status not in {"inviting", "offered"}
            or not visit.get("arrived_at") and status in TERMINAL):
        logs = remote.get("log", [])
        prior = visit["log"]
        if len(logs) < len(prior) or logs[:len(prior)] != prior:
            raise ValueError("已确认的经过不能被改写")
    _validate_control_logs(visit, remote, now=now)
    validate_departure_snapshot(visit, remote, now=now)
    return remote


def _validate_control_logs(visit: dict, remote: dict, *, now: float | None) -> None:
    """Only a submitted visitor turn can add the visitor's durable control facts."""
    if visit["role"] != "guest":
        return
    guest = visit["guest_id"]
    prior_count = len(visit["log"])
    suffix = remote.get("log", [])[prior_count:]
    controls = [(index, row) for index, row in enumerate(suffix)
                if row.get("actor_id") == guest and row.get("kind") == "action_control"]
    if not controls:
        return  # Confirmed prefixes survive clearing the submitted decision or reloading.
    cursor = visit.get("decision_cursor") or {}
    outing = visit.get("outing") or {}
    decision = visit.get("decision")
    if (len(controls) != 1 or visit.get("unsent_turn") is not True or not isinstance(decision, dict)
            or cursor.get("phase") != "turn" or cursor.get("status") != visit["status"]
            or visit["status"] != "active" or cursor.get("log_seq") != prior_count
            or cursor.get("turns") != visit["turns"]
            or cursor.get("next_actor") != visit["next_actor"] or visit["next_actor"] != guest
            or cursor.get("event_stage") != visit.get("event_stage", "none")
            or cursor.get("scene_stage") != visit.get("scene_stage", "")
            or cursor.get("manual") != bool(visit.get("manual"))
            or cursor.get("manual_continuation") != bool(visit.get("manual_continuation"))
            or cursor.get("outing_stage") != outing.get("stage", -1)
            or cursor.get("quiet_until") != outing.get("quiet_until", 0)
            or cursor.get("outing_offer") != visit.get("outing_offer")
            or remote.get("turns", {}).get(guest) != visit["turns"][guest] + 1):
        raise ValueError("访客公开终止记录缺少本次已提交的回合证明")
    control = clean_action_control(decision.get("action_control"))
    index, row = controls[0]
    proof = {key: row[key] for key in ("action_id", "operation", "reason") if key in row}
    expected = {key: value for key, value in control.items() if key != "reason" or value}
    if not control or clean_action_control(proof) != proof or proof != expected:
        raise ValueError("访客公开终止记录与本人选择不一致")
    preceding = [(kind, value) for kind, value in (
        ("say", decision.get("say", "")),
        ("action_plan", decision.get("action") or (decision.get("action_step") or {}).get("description", ""))) if value]
    if (index != len(preceding) or any(item.get("actor_id") != guest or item.get("kind") != kind
            or item.get("text") != value for item, (kind, value) in zip(suffix, preceding))):
        raise ValueError("访客公开终止记录不属于本次本人原话与行动回合")
    target = next((item for rows in (visit.get("shared_activity") or {}).get("action_steps", {}).values()
                   for item in rows if item["id"] == control["action_id"]), {})
    at = row.get("at")
    if (not target or type(at) not in {int, float} or not math.isfinite(at)
            or now is not None and at > now + 300
            or not apply_action_control(copy.deepcopy(visit), guest, control, at)):
        raise ValueError("访客公开终止记录缺少本人可终止的原动作")
    wording = "取消了自己的动作：" if control["operation"] == "cancel" else "婉拒了对方的协作提议："
    wording += target["description"]
    if control.get("reason"):
        wording += "；理由：" + control["reason"]
    if row["text"] != text(wording, 500):
        raise ValueError("访客公开终止原话不能被东道主改写")
    current = next((item for rows in (remote.get("shared_activity") or {}).get("action_steps", {}).values()
                    for item in rows if item["id"] == control["action_id"]), None)
    # A replacement action or accepted new stop may already have pruned the target.
    # If it remains, the host cannot report a control while leaving it in progress.
    if current is not None and (current.get("status") != {"cancel": "cancelled", "decline": "declined"}[control["operation"]]
            or current.get("controlled_by") != guest or current.get("control_action_id") != control["action_id"]
            or current.get("control_operation") != control["operation"]
            or current.get("control_reason", "") != control.get("reason", "")
            or current.get("ended_at", at + 1) > at):
        raise ValueError("访客公开终止记录与已执行的动作状态不一致")


def _route_expansion_base(visit: dict, remote: dict) -> dict:
    """Let the page reader reconstruct a last stop closure for later proof checks."""
    outing = remote.get("outing")
    prior = (visit.get("outing") or {}).get("route", [])
    if not isinstance(outing, dict) or not prior or not isinstance(outing.get("route"), list):
        return visit
    rows = outing["route"]
    offset = outing.get("route_offset", 0)
    count = outing.get("route_count", len(rows))
    if type(offset) is not int or type(count) is not int or offset < 0:
        return visit
    updated = copy.deepcopy(prior)
    changed = False
    for index, row in enumerate(rows, offset):
        if index >= len(prior) or not isinstance(row, dict):
            continue
        old = prior[index]
        if {key: value for key, value in row.items() if key != "ended_at"} != {
                key: value for key, value in old.items() if key != "ended_at"}:
            continue
        if (visit["role"] == "guest" and index == len(prior) - 1 and count == len(prior) + 1
                and "ended_at" not in old and "ended_at" in row):
            updated[index]["ended_at"] = row["ended_at"]
            changed = True
        elif visit["role"] == "host" and "ended_at" in old and "ended_at" not in row:
            updated[index].pop("ended_at")
            changed = True
    if not changed:
        return visit
    return {**visit, "outing": {**visit["outing"], "route": updated}}


def _validate_route_progress(visit: dict, route: list, prior: list, *, now: float | None) -> None:
    for index, stop in enumerate(route):
        if "ended_at" not in stop:
            continue
        ended = stop["ended_at"]
        if (type(ended) not in {int, float} or not math.isfinite(ended) or ended < 0
                or ended < stop.get("departed_at", stop["started_at"])
                or now is not None and ended > now + 300
                or index == len(route) - 1
                or ended != route[index + 1].get("departed_at", route[index + 1]["started_at"])):
            raise ValueError("共同活动实际离开时间无效")
    if visit["role"] == "host":
        if len(route) > len(prior):
            raise ValueError("访客不能替东道主推进共同路线")
        for current, old in zip(route, prior):
            expected = {key: value for key, value in old.items() if key != "ended_at" or "ended_at" in current}
            if current != expected:
                raise ValueError("访客不能替东道主推进共同路线")
        return
    if len(route) < len(prior):
        raise ValueError("已确认路线不能被改写")
    for index, old in enumerate(prior):
        current = route[index]
        if current == old:
            continue
        if (index != len(prior) - 1 or len(route) != len(prior) + 1 or "ended_at" in old
                or {key: value for key, value in current.items() if key != "ended_at"} != old):
            raise ValueError("已确认路线不能被改写")


def _validate_shared_progress(visit: dict, remote: dict, shared: dict) -> None:
    """Bind new guest choices and preserve every retained confirmed milestone."""
    prior = visit.get("shared_activity") or {}
    if visit["role"] == "host":
        # The visitor echoes a snapshot; only its separately signed step can
        # introduce an action. Never adopt scene state from this echo.
        return
    if prior and (shared["revision"] < prior["revision"] or shared["next_action"] < prior["next_action"]):
        raise ValueError("共同事项进度不能回退")
    old_milestones = {row["id"]: row for row in prior.get("milestones", [])}
    retained_ids = {row["id"] for row in shared["milestones"]}
    first_id = shared["milestones"][0]["id"] if shared["milestones"] else 0
    if any(number >= first_id and number not in retained_ids for number in old_milestones):
        raise ValueError("不能删除仍在保留窗口内的共同经历")
    for row in shared["milestones"]:
        if row["id"] in old_milestones and row != old_milestones[row["id"]]:
            raise ValueError("已确认的共同经历不能改写")
    if prior.get("stage") != shared["stage"]:
        # New stops already require the independent outing acceptance proof.
        old_actions = {}
    else:
        old_actions = {row["id"]: row for row in prior.get("action_steps", {}).get(visit["guest_id"], [])}
    new_actions = shared.get("action_steps", {}).get(visit["guest_id"], [])
    if sum(row["id"] not in old_actions for row in new_actions) > 1:
        raise ValueError("一次访客选择不能生成多个新动作")
    choice = (visit.get("decision") or {}).get("action_step") or {}
    control = (visit.get("decision") or {}).get("action_control") or {}
    allowed = (visit.get("unsent_turn") is True
               and (visit.get("decision_cursor") or {}).get("phase") == "turn"
               and remote.get("turns", {}).get(visit["guest_id"], 0) == visit["turns"][visit["guest_id"]] + 1)
    old_host = {row["id"]: row for row in prior.get("action_steps", {}).get(visit["host_id"], [])}
    for owner, rows in shared.get("action_steps", {}).items():
        for row in rows:
            old = (old_actions if owner == visit["guest_id"] else old_host).get(row["id"], {})
            if old.get("controlled_by") == visit["guest_id"] and any(row.get(key) != old.get(key) for key in
                    ("status", "ended_at", "controlled_by", "control_operation", "control_action_id", "control_reason")):
                raise ValueError("已确认的访客终止选择不能改写")
            if row.get("status") not in {"cancelled", "declined", "interrupted"} or old.get("status") == row["status"]:
                continue
            if row.get("controlled_by") == visit["guest_id"]:
                if (not allowed or control.get("operation") != row.get("control_operation")
                        or control.get("action_id") != row.get("control_action_id")
                        or control.get("reason") != row.get("control_reason")):
                    raise ValueError("共同动作终止缺少访客本人的选择证明")
                if owner == visit["host_id"]:
                    if row["status"] == "declined" and (not old or old.get("status") != "awaiting_peer"
                            or control.get("operation") != "decline" or control.get("action_id") != row["id"]):
                        raise ValueError("访客拒绝必须引用尚未开始的协作请求")
                    if row["status"] == "interrupted":
                        target = old_actions.get(control.get("action_id"), {})
                        if (control.get("operation") != "cancel" or not old.get("joint_id")
                                or old["joint_id"] != row.get("joint_id") or target.get("joint_id") != old["joint_id"]):
                            raise ValueError("协作中断缺少访客本人取消的对应动作")
            elif owner == visit["guest_id"] and row["status"] == "interrupted":
                target = old_host.get(row.get("control_action_id"), {})
                joint = old.get("joint_id") or (":".join(sorted((row["id"], target.get("id", ""))))
                    if row.get("peer_action_id") == target.get("id") else "")
                if (row.get("control_operation") != "cancel" or not target or not joint
                        or joint != row.get("joint_id")):
                    raise ValueError("协作中断缺少东道主本人取消的对应动作")
    for row in new_actions:
        old = old_actions.get(row["id"])
        if old:
            if any(row.get(key) != old.get(key) for key in
                   ("stage", "description", "seconds", "waiting", "requires_peer", "peer_action_id", "accepted_at")):
                raise ValueError("不能改写访客已经提交的动作")
            for key in ("started_at", "until", "joint_id", "elapsed_at", "settled_revision", "ended_at",
                        "controlled_by", "control_operation", "control_action_id", "control_reason"):
                if key in old and row.get(key) != old[key]:
                    raise ValueError("已确认的访客动作计时不能改写")
        elif not allowed or any(row.get(key) != choice.get(key) for key in
                                ("description", "seconds", "waiting", "requires_peer", "peer_action_id")):
            raise ValueError("共同事项缺少访客本人的行动选择")
        if row.get("status") == "cancelled" and (not old or old.get("status") != "cancelled"):
            if (not allowed or control.get("operation") != "cancel" or control.get("action_id") != row["id"]
                    or row.get("control_reason") != control.get("reason")):
                raise ValueError("取消动作缺少访客本人的选择证明")
        if old and old.get("status") in {"cancelled", "declined", "interrupted"} and row.get("status") != old["status"]:
            raise ValueError("已结束的访客动作不能重新启动")
    known_ids = set(old_actions) | {row["id"] for row in new_actions}
    current_ids = {row["id"] for row in new_actions}
    consumed_ids = {action for milestone in shared["milestones"]
                    for action in milestone["actions"].get(visit["guest_id"], [])}
    for number, old in old_actions.items():
        cancelled = (allowed and control.get("operation") == "cancel" and control.get("action_id") == number)
        if (number not in current_ids and not old.get("settled_revision") and number not in consumed_ids
                and old.get("status") not in {"cancelled", "declined", "interrupted"} and not cancelled):
            raise ValueError("未结算的访客动作不能无依据删除")
    for milestone in shared["milestones"]:
        if milestone["id"] not in old_milestones and any(
                action not in known_ids for action in milestone["actions"].get(visit["guest_id"], [])):
            raise ValueError("共同结果缺少访客已经提交的行动依据")


def _submitted_pause_choice(visit: dict, remote: dict) -> bool:
    """Bind a new pause to the visitor's durable, submitted turn, not an old choice."""
    cursor = visit.get("decision_cursor") or {}
    prior = visit.get("outing") or {}
    guest = visit["guest_id"]
    # A human suggestion may arrive after this turn was signed. Its request map
    # belongs to the next discussion and does not invalidate the submitted reply.
    return (visit.get("unsent_turn") is True and isinstance(visit.get("decision"), dict)
            and visit["decision"].get("leave") is not True
            and cursor.get("phase") == "turn" and cursor.get("status") == visit["status"] == "active"
            and cursor.get("log_seq") == len(visit["log"]) and cursor.get("turns") == visit["turns"]
            and cursor.get("next_actor") == visit["next_actor"] == guest
            and cursor.get("outing_stage") == prior.get("stage")
            and cursor.get("quiet_until") == prior.get("quiet_until", 0)
            and remote.get("turns", {}).get(guest) == visit["turns"][guest] + 1)


def _merge_outing_requests(visit: dict, remote: dict, actors: set[str], *, now: float | None) -> dict:
    requests, handled, turn = validate_outing_request_maps(remote, actors, now=now)
    prior_requests, prior_handled, _ = validate_outing_request_maps(visit, actors)
    if (requests or handled or turn) and (not outing_enabled(visit) or not remote.get("manual")
                                         or not remote.get("arrived_at")):
        raise ValueError("真人游玩请求缺少已到访的人工相处证明")
    local_id = visit["host_id"] if visit["role"] == "host" else visit["guest_id"]
    merged = copy.deepcopy(prior_requests)
    for actor, request in requests.items():
        prior = prior_requests.get(actor)
        if actor == local_id:
            if (not prior or request["seq"] > prior["seq"]
                    or request["seq"] == prior["seq"] and request != prior):
                raise ValueError("不能替本人改写真人游玩请求")
        elif prior and request["seq"] == prior["seq"] and request != prior:
            raise ValueError("已经确认的真人游玩请求不能被改写")
        elif not prior or request["seq"] > prior["seq"]:
            merged[actor] = request
    if visit["role"] == "host":
        return remote  # The host receives only the sender's separately signed request.
    merged_handled = dict(prior_handled)
    cursor_turn = (visit.get("decision_cursor") or {}).get("outing_request_turn") or {}
    for actor, request_id in handled.items():
        if request_id == prior_handled.get(actor):
            continue
        current = merged.get(actor)
        if not current or current["id"] != request_id:
            continue  # An older acknowledgement cannot consume a newer request.
        if not visit.get("unsent_turn") or cursor_turn.get(actor) != request_id:
            raise ValueError("真人游玩请求缺少本人独立回应证明")
        merged_handled[actor] = request_id
    result = copy.deepcopy(remote)
    if merged or handled or turn or prior_handled:
        result.update(outing_requests=merged, outing_requests_handled=merged_handled,
                      outing_request_turn=turn)
    return result
