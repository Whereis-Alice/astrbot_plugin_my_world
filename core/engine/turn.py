"""注入模式：回合收尾与复盘。"""

from __future__ import annotations

from ..model_calls import model_operation

from typing import Any
import json
from ..config_scope import session_scoped
from ..emotional_memory import emotion_cue_from_sources
from ..json_actions import (
    extract_json_object,
    parse_action_payload,
)
from ..models import pronoun_for as pronounce_for
from ..mood import keyword_signal
from ..speech_policy import private_recipient
from .models import MessageContext
from .util import _clip_text


class TurnMixin:
    async def _reflect_compact_turn(self, session_id: str, *, user_id: str, user_name: str,
                                   user_text: str, reply_text: str, persona_id: str,
                                   interaction_entries: list[dict[str, Any]] | None,
                                   observed_at: float, persona_basis: str = "") -> dict[str, Any] | None:
        """Record dialogue thoughts and evidenced relationships without simulating a world."""
        from hashlib import sha256
        from ..interaction import INTERACTION_GUIDANCE
        world, state_key = self.world, self.state_key(session_id)
        configured_persona = await self._persona_text(session_id)
        persona = persona_basis or configured_persona
        persona_key = sha256(persona.encode("utf-8")).hexdigest()[:24]
        sources = self.interaction_sources(session_id, user_id, user_text, interaction_entries)
        shape: dict[str, Any] = {"actions": []}
        if self.feature_enabled("inner_thoughts"):
            shape["reasoning"] = {"inner": "第一人称心里想的一两句话，30字以内", "who": user_name, "intent": ""}
        if self.feature_enabled("relationships"):
            shape.update(interaction=None, addressing="me")
        system = ("你是角色的对话复盘器，只根据真实对话记录已开启的字段，保持角色的人设。"
                  "只输出JSON；不要生成地点、生活、虚拟动作或后续计划。\n"
                  + json.dumps(shape, ensure_ascii=False))
        if self.feature_enabled("relationships"):
            system += "\n" + INTERACTION_GUIDANCE
        prompt = "# 角色人设\n" + persona + "\n# 对方\n" + user_name + "：" + user_text + "\n# 实际回复\n" + reply_text
        if self.feature_enabled("relationships"):
            prompt += self.interaction_evidence_prompt(session_id, user_id, sources)
        payload = extract_json_object(await self._ask_judge(session_id, system, prompt) or "")
        if payload is None:
            return None
        payload["actions"] = []
        parsed = parse_action_payload(json.dumps(payload, ensure_ascii=False), available_actions=set(),
                                      max_actions=0, max_messages=0)
        if self.world is not world or not self.is_enabled(session_id) or self.state_key(session_id) != state_key:
            return None
        async with self.session_state(session_id) as state:
            if await self._persona_text(session_id) != configured_persona or self.world is not world:
                return None
            reasoning = dict(parsed.reasoning or {}) if self.feature_enabled("inner_thoughts") else {}
            if reasoning:
                await self._remember_inner_thought(state, reasoning.get("inner", ""), source="聊完一轮",
                    target=user_name or user_id, quote=user_text, reply=reply_text,
                    intent=reasoning.get("intent", ""), dialogue_session=session_id, persona_key=persona_key)
            interaction = self.judge_turn_interaction(session_id, user_id, sources, parsed.interaction,
                addressing=parsed.addressing or ("me" if private_recipient(session_id) else ""))
            reflection = {"at": self._now(), "sent_at": observed_at, "user": user_name or user_id,
                          "user_text": _clip_text(user_text, 160), "reply": _clip_text(reply_text, 300),
                          "reasoning": reasoning, "affinity_delta": interaction.affinity_delta,
                          "tone": "normal", "notes": [], "compact": True}
            if float((state.last_reflection or {}).get("sent_at") or 0) <= observed_at:
                state.last_reflection = reflection
            state.reflection_log = [*state.reflection_log, reflection][-30:]
            await self._log_event(state, "reflection", reflection, persona_id=persona_id, place=session_id)
            return reflection

    # ---------------- 注入模式：回合收尾与复盘 ----------------

    async def record_self_reply(
        self, session_id: str, text: str, *, persona_id: str = "", speech_turn: str = ""
    ) -> None:
        """宿主替她说完之后，把她这句话写回世界：短期聊天窗口 + 反重复。

        注入模式下主回复由宿主发送，引擎这边不再经手内容；但她的世界必须知道
        她刚说过什么，否则下一轮提示词里的「你最近说过的话」会是空的。
        """

        clean = " ".join(str(text or "").split()).strip()
        if not clean:
            return
        from uuid import uuid4
        speech_turn = speech_turn or uuid4().hex
        async with self.session_state(session_id) as state:
            recorded = state.note_chat(
                user_id="__self__",
                name=state.bot_current_nickname or state.bot_base_nickname or "你",
                text=clean,
                now=self._now(),
                keep=self.chat_history_limit(),
                is_self=True,
                origin=session_id,
            )
            state.note_reply(clean, session_id=session_id)
            if recorded is not None:
                recorded["speech_turn"] = speech_turn
            self._tag_chat_origin(state, session_id, recorded, original_text=clean)
            self._count_passive_reply(state)
            self.note_visible_speech(session_id, speech_turn=speech_turn, state_key=state.session_id)

    @session_scoped
    @model_operation("reflection", "本轮结束，复盘对话与状态")
    async def reflect_turn(
        self,
        session_id: str,
        *,
        user_id: str = "",
        user_name: str = "",
        user_text: str = "",
        reply_text: str = "",
        reasoning_text: str = "",
        tool_trace: list[dict[str, Any]] | None = None,
        persona_id: str = "",
        interaction_entries: list[dict[str, Any]] | None = None,
        scene_snapshot: dict[str, str] | None = None,
        sent_at: float | None = None,
    ) -> dict[str, Any] | None:
        """回合复盘：她说完之后，把这一轮的心情 / 好感 / 话题 / 心事补记上。

        主回复已经由宿主说完，这次调用**只写账**：不改她说过的话、不碰工具、
        失败也只影响这一轮记账。成功后整条复盘会留在 ``state.last_reflection``，
        调试页与日志页可以直接看她的"状态和心思"。
        """

        if (not self.is_enabled(session_id)
                or not any(self.feature_enabled(name) for name in ("inner_thoughts", "relationships", "social_learning"))):
            return None
        observed_at = self._now() if sent_at is None else sent_at
        if not self.feature_enabled("world"):
            return await self._reflect_compact_turn(session_id, user_id=user_id, user_name=user_name,
                user_text=user_text, reply_text=reply_text, persona_id=persona_id,
                interaction_entries=interaction_entries, observed_at=observed_at,
                persona_basis=str((scene_snapshot or {}).get("persona_text") or ""))
        world = self.world
        state_key = self.state_key(session_id)
        sources = self.interaction_sources(session_id, str(user_id or ""), user_text, interaction_entries)
        persona_text = await self._persona_text(session_id)
        from hashlib import sha256
        persona_key = sha256(persona_text.encode("utf-8")).hexdigest()[:24]
        if scene_snapshot and (scene_snapshot.get("persona_key") != persona_key
                               or scene_snapshot.get("state_key") != state_key):
            return None
        situation = str((scene_snapshot or {}).get("text") or "")
        if not situation:
            from ..visit_presence import active_visit, presence_text
            visit = active_visit(self, session_id)
            if (visit and visit.get("arrived_at") and visit.get("scope") == state_key
                    and visit.get("local", {}).get("persona_key") == persona_key):
                situation = presence_text(visit, now=self._now())
        ctx = MessageContext(
            session_id=session_id,
            user_id=str(user_id or ""),
            user_name=str(user_name or ""),
            text=str(user_text or ""),
            raw_text=str(user_text or ""),
            persona_id=str(persona_id or ""),
        )
        async with self.session_state(session_id) as state:
            if self.world is not world or state.session_id != state_key or not self.is_enabled(session_id):
                return None
            node = self.node(state.node_id) or self.node(self.default_node_id())
            recent_chat = [
                dict(item)
                for item in (state.recent_chat or [])
                if isinstance(item, dict) and self._chat_origin(item, state) == session_id
                and float(item.get("at") or 0) <= observed_at
            ][-6:]
            system, prompt = self.prompts.build_reflection_prompt(
                state=state,
                node=node,
                user_name=user_name,
                user_text=user_text,
                reply_text=reply_text,
                recent_chat=recent_chat,
                profile_text="",
                memories=[],
                other_context="",
                pronoun=pronounce_for(getattr(self.world, "gender", "female")),
                situation=situation,
            )
            prompt += "\n\n# 基础人设（判断行为的依据，不得改写）\n" + persona_text
            prompt += self.interaction_evidence_prompt(session_id, ctx.user_id, sources)
            prompt += "\n\n" + self._own_topic_block(state, ctx,
                persona_key=persona_key)
            emotion_context = self.context_request(state, session_id,
                text=emotion_cue_from_sources(sources), rows=[], focus=ctx.user_id)
            emotion_context.life_persona = persona_key
            emotion_record = self.context_emotion(state, emotion_context)
            feeling = self.context_emotions(state, emotion_context)
            if feeling:
                prompt += "\n\n" + feeling
                prompt += self.forgiveness_record_note(emotion_record)
        if tool_trace:
            prompt += ("\n\n# 本轮原生工具的实际记录\n只有成功的实际结果覆盖具体目标才可确认该事项完成。"
                       "检索到旧记录、获取资料、准备成功不等于外部操作已完成；失败或结果不明确就留空。\n"
                       + json.dumps(tool_trace[:20], ensure_ascii=False)[:8000])
        raw = await self._ask_judge(session_id, system, prompt)
        payload = extract_json_object(raw or "")
        if payload is None:
            return None
        # Reflection only writes metadata. Some providers omit the empty actions
        # array; normalize it here without weakening the action parser elsewhere.
        payload["actions"] = []
        parsed = parse_action_payload(
            json.dumps(payload, ensure_ascii=False),
            available_actions=set(),
            max_actions=0,
            max_messages=0,
            json_fields=self.extensions.json_fields(),
        )
        if not self.feature_enabled("inner_thoughts"):
            parsed.reasoning = {}
        if not self.feature_enabled("relationships"):
            parsed.interaction = None
            parsed.grudge = None
            parsed.forgive = None
        notes: list[str] = []
        if self.world is not world or self.state_key(session_id) != state_key or not self.is_enabled(session_id):
            return None
        async with self.session_state(session_id) as state:
            # The provider and the state lock can both outlive a persona/config change.
            current_persona = await self._persona_text(session_id)
            if (current_persona != persona_text or self.world is not world
                    or state.session_id != state_key or not self.is_enabled(session_id)):
                return None
            latest = state.last_reflection or {}
            is_latest = float(latest.get("sent_at") or 0) <= observed_at
            if parsed.reasoning and is_latest and self.feature_enabled("inner_thoughts"):
                state.note_reasoning(parsed.reasoning, source="reflect", session_id=session_id,
                                     persona_key=self._matter_persona_key(state) or "")
            # 复盘里那句「心里冒出来的一两句」也存下来：这样每聊一轮，
            # 「内心活动」都会跟着动，而不是等她自己想起来写 think 动作。
            await self._remember_inner_thought(
                state,
                str((parsed.reasoning or {}).get("inner") or ""),
                source="聊完一轮",
                dialogue_session=session_id,
                # 这一轮是回谁的、对方说了什么、她回了什么：内心活动那一页要看得见
                target=str(user_name or user_id or ""),
                quote=str(user_text or ""),
                reply=str(reply_text or ""),
                intent=str((parsed.reasoning or {}).get("intent") or ""),
            )
            addressing = parsed.addressing or ("me" if private_recipient(session_id) else "")
            interaction = self.judge_turn_interaction(session_id, ctx.user_id, sources, parsed.interaction, addressing=addressing)
            applied_affinity = interaction.affinity_delta
            if applied_affinity:
                notes.append(f"好感 {applied_affinity:+.2f}")
            valence_delta = interaction.valence_delta(parsed.valence_delta, parsed.tone, parsed.interaction)
            if valence_delta:
                self._apply_valence_delta(state, valence_delta)
                notes.append(f"心情 {valence_delta:+.2f}")
            if parsed.chat_note:
                self.note_chat_note(state, parsed.chat_note, session_id, at=observed_at)
            if parsed.open_topic:
                self.note_open_topic(state, ctx, parsed.open_topic)
            forgiven = self.resolve_turn_grudge(state, ctx, parsed.forgive, sources,
                addressing=addressing, expected=emotion_record, observed_at=observed_at)
            self.note_turn_emotions(state, ctx, parsed, sources, allow_grudge=interaction.grudge_allowed and not forgiven)
            if parsed.own_topic:
                await self.note_own_topic(
                    state,
                    parsed.own_topic,
                    user_id=str(getattr(ctx, "user_id", "") or ""),
                    user_name=str(getattr(ctx, "user_name", "") or ""),
                    session_id=str(getattr(ctx, "session_id", "") or ""),
                )
            if parsed.own_topic_done:
                self.confirm_matter_from_turn(state, ctx, parsed.own_topic_done,
                                              parsed.own_topic_evidence, tool_trace or [])
            self.mark_open_topics_asked(state, ctx)
            tone = interaction.tone(parsed.tone or keyword_signal(ctx.text))
            await self._apply_tone_pulse(
                state,
                tone,
                user_id=str(getattr(ctx, "user_id", "") or ""),
            )
            if is_latest:
                state.last_user_tone = tone
            self._mark_reply_addressing(state, ctx, parsed.addressing)
            reflection = {
                "at": self._now(),
                "sent_at": observed_at,
                "world_time": int(state.world_time),
                "user": str(user_name or user_id or ""),
                "user_text": _clip_text(user_text, 160),
                "reply": _clip_text(reply_text, 300),
                "provider_reasoning": _clip_text(reasoning_text, 600) if self.feature_enabled("inner_thoughts") else "",
                "reasoning": dict(parsed.reasoning or {}),
                "chat_note": str(parsed.chat_note or ""),
                "tone": tone,
                "addressing": str(parsed.addressing or ""),
                "valence_delta": round(valence_delta, 3),
                "affinity_delta": round(float(applied_affinity or 0.0), 3),
                "open_topic": str(parsed.open_topic or ""),
                "heart_knot": str(parsed.heart_knot or ""),
                "grudge": str(parsed.grudge or ""),
                "own_topic": str(parsed.own_topic or ""),
                "notes": list(notes),
                "tools": [
                    dict(item)
                    for item in (tool_trace or [])
                    if isinstance(item, dict)
                ][:20],
            }
            if is_latest:
                state.last_reflection = reflection
            if self.feature_enabled("social_learning"):
                self.learn_vocabulary(session_id, payload.get("vocabulary") if isinstance(payload.get("vocabulary"), list) else [], sources)
            log = [
                dict(item)
                for item in (getattr(state, "reflection_log", []) or [])
                if isinstance(item, dict)
            ]
            log.append(reflection)
            state.reflection_log = log[-30:]
            await self._log_event(
                state,
                "reflection",
                reflection,
                persona_id=persona_id,
                place=session_id,
            )
        return reflection
