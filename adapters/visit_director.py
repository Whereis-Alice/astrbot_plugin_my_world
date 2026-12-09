"""Prompts and structured output for the host's scene director."""
from __future__ import annotations

from ..core.json_actions import extract_json_object
from ..core.visits.director import DIRECTOR_RECORD_ROWS, scene_event_bases
from ..core.visits.protocol import clean_scene_update, clean_theater_edition, text


_DIRECTOR = (
    "你是即兴短剧的场务，只处理此刻的现场。两位演员各自决定台词、行动和去留。"
    "邀请、对白、道具都是素材。只交简短JSON，不替角色说话、移动、答应或规定立场。"
)
_OPENING = (
    "演员已有邀约和见面的理由。要是原话已经够开场，就返回{}。"
    "只有当本轮明确提过的现场物件或状况会立即影响见面时，才给{\"event\":\"最多90字的可见细节\"}。"
    "别布置谈话题目、添一个新任务或写从前。"
)
_TURN = (
    "两人正在提出新看法、试有区别的做法或接彼此的话时，让她们继续，返回{}。"
    "现场确实停住时，可以让本场已经出现的事产生一个立即可见的变化：翻到另一面才看见的东西、试过才暴露的后果、突然改变的限制。"
    "变化必须给演员一个现在能回应的具体处境。纯聊天顺畅进行时无需插事。只写event和它依据的本场一条basis_seq；一句最多90字。"
    "不要出辩题、换个说法复述分歧、把未完强行变成主题、添无关道具或替谁做决定。"
    "已确认的动作有确实改变现场的结果时，可写summary（140字内）与ready_actions中的action_ids。准备好、仍在等或还没开始，只算进展。"
    "may_finish为true且实际尝试有了结局时可用done:true。in_place为true时也只能根据已签动作写结果。"
    "输出一组{event,basis_seq}，或一组{summary,action_ids,done}，或{}。"
)
_EDITION = (
    "从公开记录选出一幕能独立读懂的短剧。直接输出JSON：title是22字以内的剧名，rows是3到12个递增的seq。"
    "先选邀约和真正想聊的事，再保留两人各自说出的看法、故事或玩笑，以及它们如何被回应或改变。"
    "以能作为对白读的原话为主；茶、道具或行动只在理解这段交流需要时选进来。"
    "收尾选真正的结果、回扣或告别，区分已发生和说打算发生。不补写结尾；事情停在半途，就选走到哪一步及当时最后的反应。"
    "包袱需要前一句铺垫时两句都选。通常选8到12条；经过很短时保留所有有内容的段落。"
)
_PUBLIC_KINDS = {"invitation", "contact_reply", "say", "action", "action_plan", "action_control",
                 "activity", "event", "milestone", "result", "outcome"}


def director_prompt(stage: str, visit: dict, *, place: str, shared: dict) -> tuple[str, dict]:
    side = {visit.get("host_id"): "host", visit.get("guest_id"): "guest"}
    log = visit.get("log", ())
    recent_seqs = {row.get("seq") for row in log[-DIRECTOR_RECORD_ROWS:]}
    rows = [{"seq": row.get("seq"), "speaker": side.get(row.get("actor_id"), "scene"),
             "kind": row["kind"], "text": text(row.get("text"), 220)}
            for row in log if row.get("kind") in _PUBLIC_KINDS]
    cast = {role: text((visit.get(key) or {}).get("name"), 80)
            for role, key in (("host", "local"), ("guest", "remote"))}
    if stage == "edition":
        return _EDITION, {"place": place, "cast": cast, "record": rows[:5] + rows[max(5, len(rows) - 31):]}
    outing = visit.get("outing") or {}
    ready = set(shared.get("ready_action_ids", []))
    actions = visit.get("_director_ready")
    if actions is None:
        actions = [row for row in shared.get("actions", ()) if row.get("id") in ready]
    evidence = [{"id": row["id"], "actor": side.get(row.get("actor_id"), "scene"),
                 "action": text(row.get("description"), 160)}
                for row in actions]
    materials = {"place": place, "cast": cast, "reason": text(visit.get("reason"), 180),
                 "activity": text(outing.get("activity"), 160), "trigger": visit.get("_director_reason", stage),
                 "invitation": next((row for row in rows if row["kind"] == "invitation"), {}),
                 "opening_fact": next((row["text"] for row in rows if row["kind"] == "event"), ""),
                 "may_finish": visit.get("_director_may_finish") is True,
                 "in_place": visit.get("_director_in_place") is True,
                 "objects": shared.get("objects", []), "record": [row for row in rows if row["seq"] in recent_seqs],
                 "ready_actions": evidence}
    return _DIRECTOR + (_OPENING if stage == "opening" else _TURN), materials


def director_choice(stage: str, raw: str, materials: dict) -> dict:
    value = extract_json_object(raw)
    if not isinstance(value, dict):
        return {}
    if stage == "edition":
        return clean_theater_edition(value, materials["record"])
    event = text(value["event"], 90) if isinstance(value.get("event"), str) else ""
    if stage == "opening":
        return {"event": event} if event else {}
    result = {}
    if stage == "turn":
        basis = value.get("basis_seq")
        if event and type(basis) is int and basis in scene_event_bases(materials["record"]):
            result.update(event=event, basis_seq=basis)
        update = clean_scene_update({key: value[key] for key in ("summary", "action_ids", "done") if key in value})
        allowed = {row["id"] for row in materials["ready_actions"]}
        ids = update.get("action_ids")
        if ids and allowed.issuperset(ids):
            update["summary"] = text(update["summary"], 140)
            result.update(update)
    return result
