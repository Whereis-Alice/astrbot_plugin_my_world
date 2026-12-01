"""Small authenticated JSON envelopes, independent of AstrBot admin access."""
from __future__ import annotations

import hashlib
import hmac
import json
import math
import re
import secrets
from typing import Any
from .intent import clean_activity_intent

VERSION = 1
MAX_BYTES = 32768
MAX_OUTING_BYTES = 524288
ID = re.compile(r"^[A-Za-z0-9_.:-]{1,160}$")
TERMINAL = frozenset({"completed", "declined", "expired", "interrupted"})
RESERVED = frozenset({"inviting", "offered", "active", "finishing"})


def new_id() -> str:
    return secrets.token_hex(16)


def validate_outing_request(value: Any, *, now: float | None = None) -> dict[str, Any]:
    """A bounded, ordered human request; the signed sender supplies its actor ID."""
    if (not isinstance(value, dict) or set(value) != {"id", "text", "at", "seq"}
            or not isinstance(value["id"], str) or not ID.fullmatch(value["id"])
            or not isinstance(value["text"], str) or not value["text"].strip() or len(value["text"]) > 300
            or type(value["seq"]) is not int or value["seq"] < 1
            or type(value["at"]) not in {int, float} or not math.isfinite(value["at"])
            or value["at"] < 0 or now is not None and value["at"] > now + 300):
        raise ValueError("真人游玩请求无效")
    return dict(value)


def validate_outing_request_maps(value: dict, actors: set[str], *, now: float | None = None) -> tuple[dict, dict, dict]:
    """Retain at most each participant's latest request and compact acknowledgements."""
    maps = tuple(value.get(name, {}) for name in
                 ("outing_requests", "outing_requests_handled", "outing_request_turn"))
    if any(not isinstance(items, dict) or not set(items) <= actors for items in maps):
        raise ValueError("真人游玩请求来源无效")
    requests, handled, turn = maps
    requests = {actor: validate_outing_request(request, now=now) for actor, request in requests.items()}
    if any(not isinstance(request_id, str) or not ID.fullmatch(request_id)
           for items in (handled, turn) for request_id in items.values()):
        raise ValueError("真人游玩请求确认无效")
    return requests, dict(handled), dict(turn)


def canonical(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
                      allow_nan=False).encode("utf-8")


def message_limit(body: Any) -> int:
    payload = body.get("payload", {}) if isinstance(body, dict) else {}
    snapshot = payload.get("visit", {}) if isinstance(payload, dict) else {}
    extended = (isinstance(payload, dict) and (type(payload.get("outing_version")) is int and payload["outing_version"] == 1
                                              or payload.get("manual") is True)
                or isinstance(snapshot, dict) and (type(snapshot.get("outing_version")) is int and snapshot["outing_version"] == 1
                                                    or snapshot.get("manual") is True))
    return MAX_OUTING_BYTES if extended else MAX_BYTES


def digest(value: Any) -> str:
    return hashlib.sha256(canonical(value)).hexdigest()


def code_id(code: str) -> str:
    return hashlib.sha256(code.encode("utf-8")).hexdigest()[:24]


def derive_key(code: str, first: str, second: str) -> str:
    return hmac.new(code.encode(), ("mw-visits-v1|" + "|".join(sorted((first, second)))).encode(),
                    hashlib.sha256).hexdigest()


def envelope(key: str, sender: str, target: str, payload: dict[str, Any], now: float,
             *, message_id: str | None = None) -> dict[str, Any]:
    body = {"version": VERSION, "sender": sender, "target": target,
            "message_id": message_id or new_id(), "created_at": now, "payload": payload}
    body["signature"] = hmac.new(key.encode(), canonical(body), hashlib.sha256).hexdigest()
    return body


def original_envelope(body: dict[str, Any]) -> dict[str, Any]:
    """A delivery renewal does not change the original message or its receipt."""
    return {name: value for name, value in body.items() if name != "delivery_retry"}


def renew_delivery(body: dict[str, Any], key: str, now: float) -> dict[str, Any]:
    """Prove that the same authenticated sender is still delivering this exact packet."""
    original = original_envelope(body)
    verify(original, key, now, fresh=False)
    proof = {"at": now, "message_digest": digest(original)}
    proof["signature"] = hmac.new(key.encode(), canonical(proof), hashlib.sha256).hexdigest()
    return {**original, "delivery_retry": proof}


def verify(body: Any, key: str, now: float, *, fresh: bool = True) -> dict[str, Any]:
    fields = {"version", "sender", "target", "message_id", "created_at", "payload", "signature"}
    if not isinstance(body, dict) or set(body) not in (fields, fields | {"delivery_retry"}):
        raise ValueError("无效协议消息")
    if body["version"] != VERSION or not isinstance(body["payload"], dict):
        raise ValueError("串门协议版本不兼容")
    for name in ("sender", "message_id"):
        if not isinstance(body[name], str) or not ID.fullmatch(body[name]):
            raise ValueError("无效消息身份")
    if not isinstance(body["target"], str) or (body["target"] and not ID.fullmatch(body["target"])):
        raise ValueError("无效目标身份")
    try:
        stamp = float(body["created_at"])
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError("无效时间戳") from exc
    if not math.isfinite(stamp):
        raise ValueError("无效时间戳")
    original = original_envelope(body)
    retry = body.get("delivery_retry")
    if "delivery_retry" in body:
        if (not isinstance(retry, dict) or set(retry) != {"at", "message_digest", "signature"}
                or type(retry["at"]) not in {int, float} or not math.isfinite(retry["at"])
                or retry["at"] < stamp or retry["message_digest"] != digest(original)):
            raise ValueError("串门重试证明无效")
        retry_signature = hmac.new(key.encode(), canonical({name: value for name, value in retry.items()
                                                           if name != "signature"}), hashlib.sha256).hexdigest()
        if not isinstance(retry["signature"], str) or not hmac.compare_digest(retry_signature, retry["signature"]):
            raise ValueError("串门重试身份验证失败")
        stamp = retry["at"]
    if fresh and abs(now - stamp) > 300:
        raise ValueError("消息已过期，请重试")
    signed = {name: value for name, value in original.items() if name != "signature"}
    signature = hmac.new(key.encode(), canonical(signed), hashlib.sha256).hexdigest()
    if not isinstance(body["signature"], str) or not hmac.compare_digest(signature, body["signature"]):
        raise ValueError("串门身份验证失败")
    if len(canonical(body)) > message_limit(body):
        raise ValueError("串门消息过长")
    return body["payload"]


def text(value: Any, limit: int = 400) -> str:
    return " ".join(str(value or "").split())[:limit]


def public_actor(actor: dict[str, Any], instance_id: str) -> dict[str, str]:
    actor_id = str(actor.get("actor_id") or "")
    if not ID.fullmatch(actor_id):
        raise ValueError("生活角色身份无效")
    return {"id": instance_id + ":" + actor_id, "actor_id": actor_id,
            "instance_id": instance_id, "name": text(actor.get("name"), 60) or "她",
            "world": text(actor.get("world"), 80) or "小世界"}


def validate_actor(value: Any) -> dict[str, str]:
    if not isinstance(value, dict) or set(value) != {"id", "actor_id", "instance_id", "name", "world"}:
        raise ValueError("无效角色名片")
    if any(not isinstance(value[key], str) for key in value):
        raise ValueError("无效角色名片")
    if not ID.fullmatch(value["actor_id"]) or not ID.fullmatch(value["instance_id"]):
        raise ValueError("无效角色身份")
    if value["id"] != value["instance_id"] + ":" + value["actor_id"]:
        raise ValueError("角色身份不一致")
    if len(value["id"]) > 160 or len(value["name"]) > 60 or len(value["world"]) > 80:
        raise ValueError("角色名片过长")
    return dict(value)


def clean_scene(value: Any) -> dict[str, str]:
    if not isinstance(value, dict):
        value = {}
    return {"place": text(value.get("place"), 80), "activity": text(value.get("activity"), 120),
            "event": text(value.get("event"), 240)}


def clean_outing_offer(value: Any, *, default_pause: int = 5, default_minutes: float = 45) -> dict[str, Any]:
    """A concrete proposal, with no assertion that the other character accepted it."""
    if not isinstance(value, dict):
        return {}
    place, activity = text(value.get("place"), 80), text(value.get("activity"), 120)
    minutes = value.get("minutes", default_minutes)
    if (not place or not activity or type(minutes) not in {int, float}
            or not math.isfinite(minutes) or minutes <= 0):
        return {}
    travel = value.get("travel_seconds", 0)
    if type(travel) not in {int, float} or not math.isfinite(travel) or not 0 <= travel <= 86400:
        return {}
    return {"place": place, "activity": activity, "minutes": max(0.05 / 60, min(240, float(minutes))),
            "event": text(value.get("event"), 240), "return_after": value.get("return_after") is True,
            "pause_minutes": clean_pause(value, default=default_pause), "travel_seconds": float(travel)}


def clean_action_step(value: Any) -> dict[str, Any]:
    """An open-ended personal action; its clock never asserts a successful result."""
    if not isinstance(value, dict):
        return {}
    description, seconds = value.get("description"), value.get("seconds")
    if (not isinstance(description, str) or not description.strip() or len(description) > 400
            or type(seconds) not in {int, float} or not math.isfinite(seconds)
            or not 0.05 <= seconds <= 14400
            or any(type(value.get(key, False)) is not bool for key in ("waiting", "requires_peer"))):
        return {}
    result = {"description": text(description, 400), "seconds": float(seconds),
              "waiting": value.get("waiting", False), "requires_peer": value.get("requires_peer", False)}
    if "peer_action_id" in value:
        reference = value["peer_action_id"]
        if (not result["requires_peer"] or not isinstance(reference, str)
                or len(reference) > 80 or not ID.fullmatch(reference)):
            return {}
        result["peer_action_id"] = reference
    return result


def clean_action_control(value: Any) -> dict[str, Any]:
    """Cancel one's own action or explicitly decline a particular cooperation request."""
    if not isinstance(value, dict):
        return {}
    reference, operation = value.get("action_id"), value.get("operation")
    if (not isinstance(reference, str) or len(reference) > 80 or not ID.fullmatch(reference)
            or not isinstance(operation, str) or operation not in {"cancel", "decline"}
            or "reason" in value and (not isinstance(value["reason"], str) or len(value["reason"]) > 160)):
        return {}
    result = {"action_id": reference, "operation": operation}
    if "reason" in value:
        result["reason"] = text(value["reason"], 160)
    return result


def clean_scene_update(value: Any) -> dict[str, Any]:
    """A bounded public result, separate from either character's private thoughts."""
    if not isinstance(value, dict):
        return {}
    summary = value.get("summary")
    if (not isinstance(summary, str) or not summary.strip() or len(summary) > 500
            or "done" in value and type(value["done"]) is not bool):
        return {}
    result = {"summary": text(summary, 500)}
    if "action_ids" in value:
        references = value["action_ids"]
        if (not isinstance(references, list) or not references or len(references) > 12
                or any(not isinstance(item, str) or len(item) > 80 or not ID.fullmatch(item) for item in references)
                or len(set(references)) != len(references)):
            return {}
        result["action_ids"] = list(references)
    for name in ("objects", "pending"):
        if name not in value:
            continue
        items = value[name]
        if (not isinstance(items, list) or len(items) > 8
                or any(not isinstance(item, str) or not item.strip() or len(item) > 160 for item in items)):
            return {}
        result[name] = list(dict.fromkeys(text(item, 160) for item in items))
    if "done" in value:
        result["done"] = value["done"]
    return result


def clean_pause(value: dict, *, default: int = 5) -> float:
    pause = value.get("pause_minutes", value.get("next_contact_minutes", default))
    return max(0, min(240, float(pause))) if type(pause) in {int, float} and math.isfinite(pause) else float(default)


def clean_theater_edition(value: Any, log: list[dict]) -> dict[str, Any]:
    """A finished script references its signed ledger and carries no replacement dialogue."""
    if not isinstance(value, dict) or not isinstance(value.get("title"), str):
        return {}
    title = text(value.get("title"), 22)
    rows = value.get("rows")
    public = {row["seq"] for row in log if isinstance(row, dict) and type(row.get("seq")) is int and row.get("kind") in {
        "invitation", "contact_reply", "say", "action", "action_plan", "action_control",
        "activity", "event", "milestone", "result", "outcome",
    }}
    if (not title or not isinstance(rows, list) or not 3 <= len(rows) <= 12
            or any(type(seq) is not int or seq not in public for seq in rows) or sorted(set(rows)) != rows):
        return {}
    return {"title": title, "rows": list(rows)}


def clean_decision(value: Any, *, default_pause: int = 5) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValueError("模型未提供有效串门选择")
    return {"accept": value.get("accept") is True, "say": text(value.get("say"), 400),
            "activity_intent": clean_activity_intent(value.get("activity_intent")),
            "action": text(value.get("action"), 200), "thought": text(value.get("thought"), 240),
            "leave": value.get("leave") is True, "scene": clean_scene(value.get("scene")),
            "reflection": text(value.get("reflection"), 500),
            "promise": text(value.get("promise"), 180), "outcome": text(value.get("outcome"), 500),
            "outing": clean_outing_offer(value.get("outing"), default_pause=default_pause), "outing_accept": value.get("outing_accept") is True,
            "return_after": value.get("return_after") is True, "farewell": text(value.get("farewell"), 100),
            "pause_minutes": clean_pause(value, default=default_pause), "continue_activity": value.get("continue_activity") is True,
            "action_step": clean_action_step(value.get("action_step")),
            "scene_update": clean_scene_update(value.get("scene_update")),
            "action_control": clean_action_control(value.get("action_control"))}
