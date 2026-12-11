"""Native chat support when the world simulation is switched off."""
from __future__ import annotations

import asyncio
import hashlib
import time
from typing import Any

from ..core.constants import MW_TURN_EXTRA
from ..core.group_card_presence import group_card_baseline, group_card_override
from ..core.engine.models import MessageContext
from ..core.messages import _incoming_identity, _at_targets, _reply_target, _addressing_kind
from ..core.model_calls import call_context
from ..core.request_context import _append_extra_text, _selected_provider_extra


class FeatureHooksMixin:
    async def get_group_card_override(self, session_id: str) -> dict[str, str] | None:
        """Expose confirmed temporary presence to cooperating card plugins."""
        return await group_card_override(self, session_id)

    async def get_group_card_baseline(self, session_id: str, card: str) -> str | None:
        """Recover a proven old suffix during another card plugin's takeover."""
        return await group_card_baseline(self, session_id, card)

    @staticmethod
    def _command_feature(action: str) -> str:
        groups = {
            "contacts": {"profile", "画像", "通讯录"},
            "memory": {"recall", "回忆", "memory", "记忆"},
            "schedules": {"schedule", "日程"},
            "world": {"map", "地图"},
            "nickname_sync": {"nickname", "名片"},
            "world_visits": {"visit", "串门"},
            "events": {"event", "事件"},
            "autonomous_life": {"ability", "能力", "能力值", "thread", "线索", "未了"},
            "actions": {"action", "actions", "动作", "动作库"},
        }
        return next((name for name, aliases in groups.items() if action in aliases), "")

    def feature_enabled(self, name: str) -> bool:
        flags = getattr(self, "features", None)
        return flags is None or flags.enabled(name)

    def _feature_tool_error(self, event: Any, name: str) -> str:
        if not self.enabled or self.retired:
            return "小世界当前未启用。"
        if not self.feature_enabled(name):
            return "此功能已在小世界功能开关中关闭。"
        if not self.engine.is_enabled(event.unified_msg_origin):
            return "这个会话还没有启用小世界。"
        return ""

    async def _note_compact_presence(self, event: Any) -> None:
        if event.get_extra("my_world_compact_observed", False):
            return
        uid = str(event.get_sender_id() or "")
        if not uid or uid == str(event.get_self_id() or ""):
            return
        session = event.unified_msg_origin
        raw = str(event.get_message_str() or "")
        identity = _incoming_identity(event, raw)
        targets, reply_to = _at_targets(event), _reply_target(event)
        async with self.engine.session_state(session) as state:
            recorded = state.note_chat(
                user_id=uid, name=event.get_sender_name(), text=raw,
                raw_text=raw, now=self.engine._now(), origin=session,
                keep=self.engine.chat_history_limit(),
                message_id=str(identity.get("message_id") or ""),
                event_id=str(identity.get("event_id") or ""),
                at=targets, reply_to=reply_to,
                addressing=_addressing_kind(targets, reply_to, str(event.get_self_id() or "")),
            )
            if recorded is not None:
                recorded["at_targets"] = targets
                event.set_extra("my_world_compact_entry", dict(recorded))
            if recorded is not None and (self.feature_enabled("contacts") or self.feature_enabled("relationships")):
                self.engine.profiles.touch(session, uid, event.get_sender_name(), now=self.engine._now())
        event.set_extra("my_world_compact_observed", True)
        self._remember_event(event)

    async def _prepare_compact_reply(self, event: Any, req: Any) -> None:
        """Keep the host's persona, tools and native reply; inject selected records."""
        uid = str(event.get_sender_id() or "")
        if uid and uid == str(event.get_self_id() or ""):
            return
        session = event.unified_msg_origin
        await self._note_compact_presence(event)
        persona = await self._host_persona_prompt(event, req, session)
        persona = persona or await self.engine._persona_text(session)
        persona_key = hashlib.sha256(persona.encode("utf-8")).hexdigest()[:24]
        ctx = MessageContext(session_id=session, user_id=uid,
                             user_name=event.get_sender_name(), text=event.get_message_str() or "")
        blocks: list[str] = []
        async with self.engine.session_state(session) as state:
            if self.feature_enabled("contacts") or self.feature_enabled("relationships"):
                blocks.append(self.engine.profile_block(state, ctx))
            if self.feature_enabled("inner_thoughts"):
                inner = self.engine.prompts._inner_voice(state, session, dialogue_only=True,
                                                        persona_key=persona_key, subjective_only=True)
                if inner:
                    blocks.append("# 内心活动（主观想法，仅你可见，不直接复述）\n" + inner)
        content = "\n\n".join(block for block in blocks if block)
        if content:
            _append_extra_text(req, content)
        if not any(self.feature_enabled(name) for name in ("inner_thoughts", "relationships")):
            return
        turn = {
            "session_id": session, "user_id": uid, "user_name": ctx.user_name,
            "user_text": ctx.text, "interaction_entries": [dict(event.get_extra("my_world_compact_entry"))]
                if isinstance(event.get_extra("my_world_compact_entry", None), dict) else None,
            "scene_snapshot": {"persona_key": persona_key, "state_key": self.engine.state_key(session),
                               "text": "", "compact": True, "persona_text": persona},
            "recalled_ids": [], "persona_id": "", "started_at": time.time(),
            "provider_id": _selected_provider_extra(event), "model_attribution": call_context(), "tools": [],
        }
        event.set_extra(MW_TURN_EXTRA, turn)
        self.engine.begin_native_turn(turn, owner=asyncio.current_task())
