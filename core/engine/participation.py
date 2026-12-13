"""Message-driven, bounded opportunities to join a conversation without taking over chat."""
from __future__ import annotations

import asyncio
import time

from ..config_scope import session_scoped
from ..context_selection import ContextRequest
from ..model_calls import model_operation
from ..participation import build_participation_prompt, participation_intents
from ..participation_opportunity import attention_text
from ..state import STATE_DROWSY, WorldState, chat_item_is_fresh
from .life_inference import life_work
from .models import TickOutcome


class ParticipationMixin:
    def _peer_chat_policy(self, target, *, state_key="", world=None):
        with self.config_scope(target):
            world = world or self.world
            config = world.decider
            platform = target.split(":", 1)[0]
            peers = {value.strip().removeprefix(platform + ":") for value in config.peer_bot_ids
                     if value.strip() and (":" not in value or value.startswith(platform + ":"))}
            key = "peer_chat:" + (state_key or self.state_key(target))
            if not peers:
                return key, {}, peers, config
            ledger = self.db.raw.kv_get(key, {}) or {}
            policy = [world.world_id, sorted(peers)]
            if ledger.get("policy") != policy:
                ledger = {"policy": policy, "sessions": {}}
            return key, ledger, peers, config

    def note_peer_chat_input(self, target, row):
        from ..chat_cadence import note_input
        key, ledger, peers, _ = self._peer_chat_policy(target)
        if not peers:
            return
        sessions = dict(ledger.get("sessions", {}))
        sessions[target] = note_input(sessions.get(target, {}), row, peers)
        self.db.raw.kv_set(key, {**ledger, "sessions": sessions})

    def note_peer_chat_receipt(self, outcome, target, kind):
        from .proactive_contact import CHAT_KINDS
        if kind not in CHAT_KINDS:
            return
        from ..chat_cadence import note_receipt
        owner = getattr(outcome, "receipt_owner", None)
        key, ledger, peers, config = self._peer_chat_policy(target,
            state_key=owner.state_key if owner is not None else "", world=owner.world if owner is not None else None)
        if not peers:
            return
        sessions = dict(ledger.get("sessions", {}))
        sessions[target] = note_receipt(sessions.get(target, {}), outcome.speech_receipt_batch,
            self._now(), config.continuation_window_seconds,
            retention=max(config.continuation_window_seconds, config.peer_chat_pause_seconds))
        self.db.raw.kv_set(key, {**ledger, "sessions": sessions})

    def peer_chat_pause(self, target, *, token=""):
        from ..chat_cadence import pause_until
        _, ledger, peers, config = self._peer_chat_policy(target)
        return (pause_until(ledger.get("sessions", {}).get(target, {}), now=self._now(),
            cap=config.peer_chat_max_turns, pause=config.peer_chat_pause_seconds,
            window=config.continuation_window_seconds, token=token) if peers else 0.)

    # Arrival registration predicts host dispatch, but cannot prove a reply is
    # running. Keep a five-minute bound only for unowned arrival registrations.
    REPLY_EXPECTATION_SECONDS = 300

    def pending_reply_busy(self, session_id: str) -> bool:
        scope = self.merge_scope(session_id)
        if any(not task.done() for task in getattr(self, '_active_reply_tasks', {}).get(scope, ())):
            return True
        now = time.monotonic()
        owners = getattr(self, '_pending_reply_owners', {}).get(scope, {})
        return any(not item.get('absorbed') and not item.get('picked')
                   and self._reply_event_open(scope, item)
                   and (id(item) in owners or
                        0 <= now - float(item.get('at') or 0) < self.REPLY_EXPECTATION_SECONDS)
                   for item in self._pending_replies.get(scope, []))

    def reply_busy(self, session_id: str) -> bool:
        """One conversation priority check from arrival through native sending."""
        return self.pending_reply_busy(session_id) or self.native_turn_busy(session_id)

    def _participation_window(self, source: str = "message") -> int | None:
        # Reading grants access to its exact original messages. Their age is
        # context for the model, not an expiry on the opportunity to read them.
        if source == "browse":
            return None
        return 900 if source == "completion" else self.world.decider.live_window_seconds

    def claim_chat_scene(self, outcome, target: str, rows: list[dict], *, window: int | None = None,
                         state=None, media_rows=None) -> None:
        outcome.chat_claims[target] = [str(row["seq"]) for row in rows]
        outcome.chat_expires_at[target] = max(float(row.get("at") or 0) for row in rows) + (
            self.world.decider.live_window_seconds if window is None else window)
        from copy import deepcopy
        history = [r for r in state.recent_chat if self._chat_origin(r, state) == target] if state else rows
        outcome.chat_media_scenes[target] = deepcopy({"rows": history,
            "new": rows if media_rows is None else media_rows})
        outcome.chat_state_keys[target] = state.session_id if state else self.state_key(target)
        from ..visit_presence import presence_epoch
        outcome.chat_presence_epochs[target] = presence_epoch(self, target)
        if state is not None:
            outcome.chat_replied_seq[target] = self._watermark(state, target)[1]
        from weakref import WeakValueDictionary
        if not hasattr(self, "_queued_chat_outcomes"):
            self._queued_chat_outcomes = WeakValueDictionary()
        self._queued_chat_outcomes[outcome.speech_receipt_batch] = outcome

    def note_chat_scene_progress(self, state, target: str) -> None:
        """Completed real replies invalidate only pending scenes from this life."""
        for outcome in list(getattr(self, "_queued_chat_outcomes", {}).values()):
            if outcome.chat_state_keys.get(target) == state.session_id:
                outcome.chat_replied_seq[target] = max(outcome.chat_replied_seq.get(target, 0),
                                                       self._watermark(state, target)[1])

    def note_chat_speech_accepted(self, target: str, *, batch: str = "", state_key: str = "") -> None:
        """Retire only this life's unstarted old drafts after real room speech."""
        life = state_key or self.state_key(target)
        for outcome in list(getattr(self, "_queued_chat_outcomes", {}).values()):
            if (outcome.chat_state_keys.get(target) == life
                    and outcome.speech_receipt_batch != batch
                    and target not in outcome.accepted_speech_at):
                outcome.chat_speech_cancelled[target] = "准备期间已经在这里说过话，放下旧的接话内容"

    def queued_chat_pending(self, outcome, target: str) -> bool:
        return not self.queued_chat_blocked_reason(outcome, target)

    def queued_chat_blocked_reason(self, outcome, target: str) -> str:
        """One live check for initial filtering, typing waits and precise receipts."""
        claims = outcome.chat_claims.get(target, [])
        if not claims:
            return ""
        from ..visit_presence import active_visit, presence_epoch
        life = outcome.chat_state_keys.get(target)
        epoch = outcome.chat_presence_epochs.get(target)
        if life and self.state_key(target) != life:
            return "本轮接话对应的生活归属已变化，取消旧的排队内容"
        if epoch is not None and presence_epoch(self, target) != epoch:
            return "本轮接话期间的串门经历已变化，取消旧的排队内容"
        if active_visit(self, target):
            return "正在串门，取消旧的排队接话内容"
        if target in outcome.chat_speech_cancelled:
            return outcome.chat_speech_cancelled[target]
        answered = "本轮接话对应的消息已被回应，取消旧的排队内容"
        replied = outcome.chat_replied_seq.get(target, 0)
        quoted = outcome.reply_targets.get(target)
        if quoted:
            scene = outcome.chat_media_scenes.get(target, {})
            referenced = next((r for r in scene.get("rows", []) if str(r.get("message_id") or "") == quoted), None)
            if referenced is not None and int(referenced.get("seq") or 0) <= replied:
                return answered
        return "" if any(int(seq) > replied for seq in claims) else answered

    def queued_chat_media_allowed(self, outcome, target: str) -> bool:
        started = outcome.accepted_speech_at.get(target)
        if started is not None and 0 <= self._now() - started <= 120:
            return True
        scene = outcome.chat_media_scenes.get(target)
        if scene is None:
            return True  # Legacy/custom outcomes have no captured media evidence.
        from ..participation_opportunity import media_scene_allowed
        with self.config_scope(target):
            return media_scene_allowed(**scene, now=self._now(), mode=self.world.decider.media_only_participation)

    def chat_media_allowed(self, state, target: str, rows: list[dict]) -> bool:
        """Use the actual destination's current policy before and after inference."""
        from ..participation_opportunity import media_scene_allowed
        with self.config_scope(target):
            return media_scene_allowed(rows=[r for r in state.recent_chat
                if self._chat_origin(r, state) == target], new=rows, now=self._now(),
                mode=self.world.decider.media_only_participation)

    def conversation_scene_hint(self, state, target: str) -> str:
        rows = [row for row in state.recent_chat if self._chat_origin(row, state) == target
                and self._now() - float(row.get("at") or 0) <= self.world.decider.live_window_seconds][-8:]
        lines, _ = self.prompts.render_chat_rows(rows, 180, now=self.local_now(), current_session=target)
        return ("\n# 准备说话的地方此刻在聊什么\n" + self.session_label(target, state) + "\n"
                + ("\n".join(lines) or "最近没有新的对话；不要假定有人正等你汇报。")
                + "\n这些只是聊天背景，不是新的任务或对你的要求。"
                "先看回应对象与当前话题，别把生活经历写成广播；没人正在关心这件事时可以不说。\n")

    def _native_turn_open(self, turn: dict) -> bool:
        owner = getattr(self, '_participation_native_owners', {}).get(id(turn))
        if owner is not None:
            return not owner.done()
        return 0 <= self._now() - turn.get('started_at', 0) < self.REPLY_EXPECTATION_SECONDS

    def begin_native_turn(self, turn: dict, *, owner: asyncio.Task | None = None) -> None:
        """Track the real host pipeline; time alone cannot expire a running reply."""
        turns = getattr(self, "_participation_native_turns", {})
        turns = {key: item for key, item in turns.items() if self._native_turn_open(item)}
        owners = {key: task for key, task in getattr(self, '_participation_native_owners', {}).items()
                  if key in turns}
        key = id(turn)
        turns[key] = turn
        self._participation_native_turns = turns
        self._participation_native_owners = owners
        if owner is not None:
            owners[key] = owner

            def finished(completed: asyncio.Task) -> None:
                if self._participation_native_owners.get(key) is completed:
                    self._participation_native_owners.pop(key, None)
                    self._participation_native_turns.pop(key, None)

            owner.add_done_callback(finished)

    def end_native_turn(self, turn: dict) -> None:
        getattr(self, "_participation_native_turns", {}).pop(id(turn), None)
        getattr(self, '_participation_native_owners', {}).pop(id(turn), None)

    def native_turn_busy(self, session_id: str) -> bool:
        return any(not turn.get("response_error")
                   and self._native_turn_open(turn)
                   and self.state_key(str(turn.get("session_id") or "")) == self.state_key(session_id)
                   for turn in getattr(self, "_participation_native_turns", {}).values())

    def live_chat(self, state, session_id: str = "", *, fresh: bool = True, window: int | None = None) -> list[dict]:
        target = str(session_id or state.session_id)
        cutoff = self._now() - (self.world.decider.live_window_seconds if window is None else window)
        rows = self.chat_context(state, target) if fresh else state.recent_chat
        return [row for row in rows
                if self._chat_origin(row, state) == target and not row.get("is_self")
                and float(row.get("at") or 0) >= cutoff
                and not self.is_plugin_command(str(row.get("text") or ""))]

    def participation_gate(self, state, target: str, *, source: str = "message") -> str:
        if not self.is_enabled(target) or not self.proactive_chat_allowed(target):
            return "paused"
        if source == "browse" and not self.speech_allowed(target, "browse_reply"):
            return "disabled"
        if source != "browse" and not self.world.decider.enabled:
            return "disabled"
        if source != "browse" and not self.world.decider.message_driven:
            return "message_driven_disabled"
        if state.is_sleeping or state.state == STATE_DROWSY or state.energy < .25:
            return "resting"
        if state.current_action:
            definition = self.world.action_map().get(str(state.current_action.get("type") or ""))
            if (not definition or not definition.interruptible or definition.llm_level != "template"
                    or self._action_speaks(definition) or definition.target_type not in {"none", "node"}):
                return "busy"
        if state.current_plan and (not state.current_action
                or state.current_plan.get("source") in {"reply", "schedule"}):
            return "busy"
        if self.reply_busy(target):
            return "reply_pending"
        if self.peer_chat_pause(target):
            return "peer_cooldown"
        return ""

    def participation_context_request(self, state: WorldState, target: str, rows: list[dict], *,
                                      reply_seqs: frozenset[int] | None = None) -> ContextRequest:
        """Anchor recall to the actual source while short continuations keep context."""
        from ..evidence import direct_text
        sources = [row for row in rows if self._chat_origin(row, state) == target
                   and not row.get("is_self") and not row.get("internal")
                   and (reply_seqs is None or int(row.get("seq") or 0) in reply_seqs)]
        latest = sources[-1] if sources else {}
        text = direct_text(attention_text(latest))
        return self.context_request(state, target, task="participation", rows=rows, text=text)

    def participation_prompt(self, state, target, persona, *, rows=None, request=None, source="message", browse_id="", reply_seqs=None,
                             answered_seqs=None, require_reply=False):
        """Same builder for production and evaluation; never include another session."""
        if rows is None:
            window = self._participation_window(source)
            rows = [row for row in state.recent_chat if self._chat_origin(row, state) == target
                    and (window is None or self._now() - float(row.get("at") or 0) <= max(600, window))
                    and not self.is_plugin_command(str(row.get("text") or ""))]
        if source == "browse" and reply_seqs is None:
            from ..browse_reply import BrowseReply, available_rows
            ticket = BrowseReply.capture(self, state, target, browse_id)
            reply_seqs = frozenset(int(row.get("seq") or 0) for row in ticket.eligible(available_rows(self, state, target)))
        elif reply_seqs is None:
            until, seq = self._watermark(state, target)
            reply_seqs = frozenset(int(row.get("seq") or 0) for row in rows
                if not row.get("is_self") and chat_item_is_fresh(row, replied_until=until, replied_seq=seq))
        from ..context_selection import CONTEXT_GUIDANCE, relevance, select_context
        from ..context_sources import browse_feeling_item, life_items, memory_context_items
        request = request or self.participation_context_request(state, target, rows, reply_seqs=reply_seqs)
        from hashlib import sha256
        request.life_persona = sha256(persona.encode("utf-8")).hexdigest()[:24]
        if source == "browse" and reply_seqs:
            # Anchor the feeling's cited sources alongside the latest scene,
            # using the existing bounded selector and its quote ancestry rules.
            thought = next((item for item in reversed(state.thoughts) if item.get("browse_id") == browse_id
                            and item.get("browse_session") == target), {})
            cited = {int(row.get("seq") or 0) for row in thought.get("browse_sources") or []} & reply_seqs
            rows = [row for row in rows if int(row.get("seq") or 0) not in cited] + [
                row for row in rows if int(row.get("seq") or 0) in cited]
        rows = self.context_chat(state, request, rows)
        if answered_seqs is None:
            until, seq = self._watermark(state, target)
            # Legacy rows may lack seq; preserve the timestamp fallback per row.
            rows = [{**row, "answered": bool(not row.get("is_self") and not row.get("internal")
                and not chat_item_is_fresh(row, replied_until=until, replied_seq=seq))} for row in rows]
            answered_seqs = frozenset(int(row.get("seq") or 0) for row in rows
                if row["answered"] and int(row.get("seq") or 0) > 0)
        if source == "browse":
            rows.sort(key=lambda row: int(row.get("seq") or 0))
        _, _, style = self.style_for(state, target, remember=False)
        life = {"local_time": self.local_now().isoformat(timespec="minutes")}
        if self.feature_enabled("state_values"):
            life["mood"] = state.mood
        materials = []
        # Speech uses life evidence only when this conversation actually touches it.
        # Keep intelligent selection for questions/continuations without offering an
        # unrelated unfinished project as a new topic every time she joins a chat.
        if self.world.state_dynamics.own_topic_enabled:
            materials = [item for item in life_items(state, request)
                         if relevance(request.retrieval_query, item.topic_text)]
            import re
            if re.search(r"你.{0,6}(?:在(?:哪|做|干)|忙什么|刚才|最近怎么样|今天怎么样|做完)", request.retrieval_query):
                from copy import copy
                from ..life import activity_view
                from ..visit_presence import active_visit, presence_text, visit_activity_text
                node = self.node(state.node_id)
                action = state.current_action or {}
                foreign_action = bool(action.get("persona_key") and action["persona_key"] != request.life_persona)
                view = copy(state)
                idle = state.idle_activity or {}
                if idle.get("persona_key") and idle["persona_key"] != request.life_persona:
                    view.idle_activity = {}
                life.update(place=node.name if node else "",
                            activity="自由活动" if foreign_action else activity_view(view, self.world)["label"])
                visit = active_visit(self, target)
                if (visit and visit.get("arrived_at") and visit.get("scope") == self.state_key(target)
                        and (visit.get("local") or {}).get("persona_key") == request.life_persona):
                    life.update(place=presence_text(visit, now=request.now),
                                activity=visit_activity_text(visit, now=request.now))
        memories = self.context_memories(state, request, rows)
        current_feeling = browse_feeling_item(state, request, browse_id) if source == "browse" else None
        if current_feeling:
            from ..context_sources import life_memory_metadata
            memories = [item for item in memories
                        if not (item.source == "chat_browse"
                                and life_memory_metadata(item.source, item.context).get("browse_id") == browse_id)]
        materials += memory_context_items(state, request, memories,
            stamp=lambda at: self.prompts._memory_stamp(at, self.local_now()),
            life_enabled=self.world.state_dynamics.own_topic_enabled)
        if current_feeling:
            # Highest ordinary priority; still inside the shared context budget.
            # Its key replaces the generic thought instead of repeating it.
            materials.append(current_feeling)
        background = select_context(request, materials).render()
        profile = self.context_profiles(state, request)
        background = "\n\n".join(part for part in (CONTEXT_GUIDANCE, profile, background) if part)
        if source == "browse":
            background += ("\n\n# 刚翻过消息\n你刚安静看过这段对话。看清每条消息距今多久，以及后续是否换了话题、"
                           "问题是否已解决。消息时间只作参考，不按15分钟固定截断，也不因为刚读过就必须回复。"
                           "较早的分享、兴趣或仍有意义的话题也可以自然接一句；"
                           "不要把过去的活动、求助或安排当成刚发生、仍在等答复。"
                           "接较早的话时选择引用，话题已结束或问题已解决时不追答。"
                           "群聊里的开放分享和公共话题不要求先点名你或向你提问；"
                           "对具体细节有兴趣、自然的感受或与对方有相关经历时，可以顺着接一句。"
                           "单凭‘没人问我’不能判断没有参与点；没有自己想接的内容时仍可旁听。"
                           "别人明确在等另一位参与者、任务专属另一台机器人或话题已收尾时，继续保留原有分寸。")
        configured_silence = bool(self.world.decider.natural_silence)
        # An autonomous opportunity invites a thought, never orders speech.
        # The host's direct-reply path is unaffected.
        natural_silence = True
        from ..participation_opportunity import visible_turns
        _, speech_receipts = self.chat_speech_cadence(state, target)
        turn_count = len(visible_turns([row for row in state.recent_chat
            if self._chat_origin(row, state) == target], self._now(),
            window=self.world.decider.continuation_window_seconds, receipts=speech_receipts))
        background += (f"\n# 这段对话的节奏\n统计窗口内你已发言 {turn_count} 个完整回合。"
                       "被引用或收到另一句回应不等于必须再说一句；先看是否有新的问题、信息、情绪变化或想交流的细节。"
                       "重复争辩同一个点、只剩附和或互相逗一句时，可以自然收尾，安静回到自己的生活。"
                       "有值得回应的新内容时仍可继续，不输出宣布沉默、等待或结束的占位台词。")
        result = build_participation_prompt(persona=persona, life=life, rows=rows,
            now=self._now(), live_window=self._participation_window(source), style=style,
            background=background, natural_silence=natural_silence, reply_seqs=reply_seqs,
            answered_seqs=answered_seqs, require_reply=require_reply,
            quote_chars=self.world.context.quote_chars)
        request.trace["scene"] = {"rows": len(rows), "characters": len(result[1])}
        request.trace["natural_silence"] = natural_silence
        request.trace["silence_policy"] = {
            "source": source, "configured": configured_silence, "effective": natural_silence,
        }
        return result

    def participation_sample(self, state, target, new, persona: str = "") -> bool:
        """Compatibility name: deterministic attention, not a random speech gate."""
        from ..participation_opportunity import assess_opportunity
        observation = state.participation.setdefault(target, {})
        attempts = [at for item in state.participation.values() for at in item.get("attempts", [])]
        affinities = {}
        if self.profiles.enabled():
            for uid in dict.fromkeys(str(row.get("user_id") or "") for row in new):
                if uid:
                    person = self.profiles.profile(target, uid)
                    if person:
                        high = max(1., float(self.world.profile.affinity_max))
                        affinities[uid] = float(person.get("affinity") or 0) / high
        rows = [row for row in state.recent_chat if self._chat_origin(row, state) == target]
        last_speech_at, speech_receipts = self.chat_speech_cadence(state, target)
        choice = assess_opportunity(now=self._now(), rows=rows, new=new, observation=observation,
            attempts=attempts, persona=persona, affinities=affinities,
            level=self.world.decider.participation_level,
            hourly_max=self.world.decider.participation_hourly_max,
            relation_weight=self.world.decider.participation_relation_weight,
            continuation_interval=self.world.decider.continuation_interval_seconds,
            continuation_turns=self.world.decider.continuation_priority_turns,
            continuation_window=self.world.decider.continuation_window_seconds,
            media_mode=self.world.decider.media_only_participation,
            speech_receipts=speech_receipts, last_speech_at=last_speech_at)
        observation["opportunity"] = choice.payload()
        return choice.ready

    @staticmethod
    def finish_participation_observation(state, target: str, request_id: str, status: str, reason: str) -> None:
        """A late cancellation or receipt must never finish a newer observation."""
        observation = state.participation.get(target) or {}
        if observation.get("request_id") == request_id and observation.get("decision") == "considering":
            observation.update(decision=status, reason=reason)

    @staticmethod
    def note_participation_waiting(state, target: str, gate: str) -> None:
        reason = {
            "reply_pending": "正在回应对话，结束后只看最新现场",
            "busy": "先完成手头活动，再看仍在进行的现场",
            "resting": "正在休息，暂未判断是否接话",
            "peer_cooldown": "刚与其他机器人连续聊过，先留白；有人带来新发言时再看",
        }.get(gate)
        if reason:
            state.participation.setdefault(target, {}).update(decision="waiting", reason=reason)

    async def participation_text(self, state, target, *, source="message", browse_id="", outcome=None, browse_ticket=None) -> tuple[str, str]:
        if self.llm is None:
            return "", ""
        window = self._participation_window(source)
        rows = [row for row in state.recent_chat if self._chat_origin(row, state) == target
                and (window is None or self._now() - float(row.get("at") or 0) <= max(600, window))
                and not self.is_plugin_command(str(row.get("text") or ""))]
        reply_seqs = None
        if source == "browse":
            from ..browse_reply import BrowseReply, available_rows
            ticket = browse_ticket or BrowseReply.capture(self, state, target, browse_id)
            original = ticket.eligible(available_rows(self, state, target))
            claimed = outcome.chat_claims.get(target, []) if outcome is not None else []
            reply_seqs = frozenset(int(seq) for seq in claimed) if claimed else frozenset(int(row["seq"]) for row in original)
        else:
            until, seq = self._watermark(state, target)
            reply_seqs = frozenset(int(row.get("seq") or 0) for row in rows
                if not row.get("is_self") and chat_item_is_fresh(row, replied_until=until, replied_seq=seq))
        request = self.participation_context_request(state, target, rows, reply_seqs=reply_seqs)
        await self.prepare_context_memory(request, state=state)
        self.style_for(state, target)
        persona = await self._persona_text(target)
        if source == "browse":
            from hashlib import sha256
            from ..context_sources import browse_feeling_item
            request.life_persona = sha256(persona.encode("utf-8")).hexdigest()[:24]
            if browse_feeling_item(state, request, browse_id) is None:
                return "", ""
        require_reply = bool(browse_ticket and browse_ticket.deferred)
        system, prompt, targets = self.participation_prompt(state, target, persona,
            request=request, rows=rows, source=source, browse_id=browse_id, reply_seqs=reply_seqs,
            require_reply=require_reply)
        if source == "browse" and reply_seqs is not None:
            system += ("\n本轮回应这次实际读过的消息：后来的消息只供理解当前话题。"
                       "引用只能选择 can_reply=true 的原消息；接较早的话时引用并自然说明刚看到，"
                       "话题已收尾时选择 listen。")
            if require_reply:
                system += "短暂等待后接话必须引用原消息，不能转而接后来的新话题。"
        self.record_context_selection(request)
        feeling = next((item for item in reversed(state.thoughts)
                        if source == "browse" and browse_id and item.get("browse_id") == browse_id), None)
        recorded_inner = feeling["content"][:240] if feeling else ""
        allowed = participation_intents(targets, require_reply=require_reply)
        source_rows = [row for row in rows if int(row.get("seq") or 0) in reply_seqs] if reply_seqs is not None else rows
        raw, decision = await self.ask_speech_decision(state, target, system, prompt, rows=source_rows,
            live_window=window, reply_seqs=reply_seqs, targets=targets, allowed=allowed,
            recorded_inner=recorded_inner, strict_reply=True)
        original_draft = raw
        if decision.error and str(raw or "").strip():
            # One bounded repair under the same background budget. Never invent
            # thoughts from the draft and never replay a failed provider call.
            raw, decision = await self.ask_speech_decision(state, target, system, prompt + "\n上轮结果未通过校验："
                + decision.error + "。请重新给出完整 JSON；如果没有合适的正文或可用引用，可以选择 listen。"
                + "\n上轮草稿（修正选择和格式，不添加新事实）：" + str(raw)[:5000], rows=source_rows, allow_tools=False,
                live_window=window, reply_seqs=reply_seqs,
                targets=targets, allowed=allowed, recorded_inner=recorded_inner, strict_reply=True)
        if decision.error:
            from ..background_budget import current_background_admission
            admission = current_background_admission()
            if admission and admission.deferred and not admission.started:
                return "", ""  # The caller restores its unstarted observation.
            self.decision_trace(target, "participation", "failed", decision.error)
            if outcome is None:
                state.participation.setdefault(target, {}).update(decision="failed", reason=decision.error)
            else:
                self.finish_participation_observation(state, target, outcome.speech_receipt_batch,
                    "failed", decision.error)
            await self._log_event(state, "speech_decision_failed", {"trigger": source, "reason": decision.error}, outcome=outcome, silent=True)
            return "", ""
        await self.remember_speech_decision(state, target, decision, trigger=source,
                                          outcome=outcome, browse_id=browse_id, raw=original_draft)
        return decision.say, decision.reply_to

    def queue_participation(self, session_id: str) -> None:
        from .participation_queue import queue_message
        queue_message(self, session_id)

    def defer_participation_budget(self, state, target: str, *, reason: str,
                                   next_at: float, source: str, browse_ticket=None) -> None:
        """Unstarted model work remains an observation opportunity, never a choice."""
        from .participation_queue import budget_policy, queue_browse
        observation = state.participation.setdefault(target, {})
        observation.update(decision="deferred", reason=reason, budget_next_at=next_at,
                           budget_policy=budget_policy(self), budget_source=source,
                           budget_browse_id=browse_ticket.browse_id if browse_ticket else "")
        self.decision_trace(target, "participation", "deferred", reason, next_at=next_at)
        if source == "browse" and browse_ticket is not None:
            # A reading keeps its original short deadline; waiting for tomorrow's
            # allowance cannot turn it into a reply to an old conversation.
            waiting = (next_at > self._now() and next_at < browse_ticket.deadline
                       and browse_ticket.remaining(self._now()) > 0
                       and (browse_ticket.deferred or queue_browse(self, browse_ticket)))
            self.note_browse_reply_gate(state, target, browse_ticket.browse_id,
                                       "waiting" if waiting else "budget", reason)
            if waiting:
                thought = next((row for row in reversed(state.thoughts)
                                if row.get("browse_id") == browse_ticket.browse_id
                                and row.get("browse_session") == target), None)
                if thought is not None:
                    thought["detail"]["browse_reply"]["until"] = browse_ticket.deadline

    @staticmethod
    def restore_unstarted_participation(state: WorldState, target: str, request_id: str, previous: dict,
                                       *, source: str, browse_id: str, started_at: float) -> bool:
        """Withdraw only this observation; a newer request keeps its own cursor."""
        if source == "browse":
            # A new message observation owns a different cursor, while this
            # reading still owns its own unstarted marker after lock rejoin.
            thought = next((row for row in reversed(state.thoughts)
                            if row.get("browse_id") == browse_id and row.get("browse_session") == target), None)
            if thought is not None and thought.get("browse_reply_started_at") == started_at:
                thought.pop("browse_reply_started_at", None)
        current = state.participation.get(target) or {}
        if current.get("request_id") != request_id:
            return False
        for name in ("checked_at", "evaluated_at", "checked_seq", "attempts"):
            if name in previous:
                current[name] = previous[name]
            else:
                current.pop(name, None)
        return True

    @session_scoped
    @life_work()
    @model_operation("participation", "听完近期群聊，决定是否自然接一句")
    async def maybe_participate(self, session_id: str, *, sample: bool = False, source: str = "message", browse_id: str = "", browse_ticket=None) -> TickOutcome | None:
        if not self.is_enabled(session_id) or (source != "browse" and not self.chat_is_group(session_id)):
            return None
        outcome = TickOutcome(session_id=session_id, speech_kind="browse_reply" if source == "browse" else "participation", place=session_id)
        async with self.session_state(session_id) as state:
            window = self._participation_window(source)
            if source == "browse":
                from ..browse_reply import BrowseReply, available_rows
                browse_ticket = browse_ticket or BrowseReply.capture(self, state, session_id, browse_id)
                rows = browse_ticket.eligible(available_rows(self, state, session_id))
            else:
                rows = self.live_chat(state, session_id, window=window)
            observation = dict(state.participation.get(session_id) or {})
            already_considered = bool(rows) and all(int(row.get("seq") or 0) <= observation.get("checked_seq", 0)
                                                   for row in rows)
            if browse_ticket is not None:
                status, reason = browse_ticket.error(self, state)
                if status:
                    # A duplicate callback must not overwrite the original
                    # failure/result or invalidate its still-running inference.
                    if status != "already_considered":
                        self.note_browse_reply_gate(state, session_id, browse_id, status, reason)
                    return None
                rows = browse_ticket.eligible(rows)
            # A completed reading is its own opportunity. The message observer
            # may already have listened to these messages without replying;
            # that observation does not consume the newly grounded reading.
            new = rows if source == "browse" else [
                r for r in rows if int(r.get("seq") or 0) > observation.get("checked_seq", 0)]
            if browse_ticket is not None:
                rows = new
            if source == "browse":
                from hashlib import sha256
                from ..context_sources import browse_feeling_item
                request = self.context_request(state, session_id, task="participation", rows=rows)
                persona = await self._persona_text(session_id)
                request.life_persona = sha256(persona.encode("utf-8")).hexdigest()[:24]
                if browse_feeling_item(state, request, browse_id) is None:
                    if browse_ticket:
                        self.note_browse_reply_gate(state, session_id, browse_id, "cancelled",
                            "人设或阅读感想已变化，本次不再接话")
                    return None
            gate = self.participation_gate(state, session_id, source=source)
            if gate or not new:
                if source == "browse":
                    reasons = {"paused": "当前会话暂停了主动接话", "disabled": "当前会话未启用翻消息后接话",
                               "resting": "正在休息或精力不足，暂未进入接话判断", "busy": "手头活动需要先收尾，暂未进入接话判断",
                               "reply_pending": "本次未进入接话判断：当时有对话等待回复或正在处理",
                               "peer_cooldown": "刚与其他机器人连续聊过，先留白；有人带来新发言时再看"}
                    status = gate or ("already_considered" if rows or already_considered else "no_scene")
                    reason = reasons.get(gate) or ("这段现场已判断过，等待新的消息" if rows or already_considered
                                                  else "本次读过的消息已回应或不再可用，本轮没有可接的话")
                    self.note_browse_reply_gate(state, session_id, browse_id, status, reason)
                elif new:
                    # A reply/activity can start while this task waits for a
                    # background worker, after the settler's initial gate check.
                    self.note_participation_waiting(state, session_id, gate)
                return None
            if browse_ticket is not None and browse_ticket.deferred and not any(
                    str(row.get("message_id") or "").strip() for row in new):
                self.note_browse_reply_gate(state, session_id, browse_id, "no_context",
                    "原消息没有可确认的引用对象，本次不补发")
                return None
            if not self.chat_media_allowed(state, session_id, new):
                reason = "只有图片或表情，尚无与她相接的当前对话；先看不接话（未进入模型判断）"
                observation.update(decision="observing", reason=reason)
                state.participation[session_id] = observation
                if source == "browse":
                    self.note_browse_reply_gate(state, session_id, browse_id, "no_context", reason)
                return None
            # Scheduling is not a model decision. Only advance checked_seq once
            # admitted; deferred scenes remain available until their live expiry.
            state.participation[session_id] = observation
            if (sample or source == "browse") and not self.participation_sample(state, session_id, new, await self._persona_text(session_id)):
                observation.update(decision="deferred", reason=(observation.get("opportunity") or {}).get("reason", "等待新的现场"))
                if source == "browse":
                    from .participation_queue import queue_browse
                    due = float((observation.get("opportunity") or {}).get("due_at") or 0)
                    waiting = bool(browse_ticket and self._now() < due < browse_ticket.deadline
                        and browse_ticket.remaining(self._now()) > 0
                        and (browse_ticket.deferred or queue_browse(self, browse_ticket)))
                    self.note_browse_reply_gate(state, session_id, browse_id,
                        "waiting" if waiting else "cadence", observation["reason"])
                    thought = next((t for t in reversed(state.thoughts)
                        if t.get("browse_id") == browse_id and t.get("browse_session") == session_id), None)
                    if thought is not None:
                        thought["detail"]["browse_reply"]["next_at"] = due
                        if waiting:
                            thought["detail"]["browse_reply"]["until"] = browse_ticket.deadline
                return outcome
            if self.llm is None:
                observation.update(decision="unavailable", reason="没有可用的主模型，暂未判断是否接话")
                if source == "browse":
                    self.note_browse_reply_gate(state, session_id, browse_id, "unavailable", "没有可用的主模型，未能判断是否接话")
                return outcome
            budget = await self._background_budget_status(purpose="participation")
            if not budget["allowed"]:
                self.defer_participation_budget(state, session_id, reason=budget["reason"],
                    next_at=float(budget.get("next_at") or 0), source=source, browse_ticket=browse_ticket)
                return outcome
            for name in ("budget_next_at", "budget_policy", "budget_source", "budget_browse_id"):
                observation.pop(name, None)
            now = self._now()
            previous = {name: observation[name] for name in
                        ("checked_at", "evaluated_at", "checked_seq", "attempts") if name in observation}
            observation.update(checked_at=now, evaluated_at=now, decision="considering", reason="正在考虑是否接话",
                               request_id=outcome.speech_receipt_batch)
            if source == "browse":
                # Persist admission on this reading before releasing the lock
                # for inference. Failure/cancellation cannot replay it, while
                # a later reading remains independent of message checked_seq.
                thought = next(item for item in reversed(state.thoughts)
                               if item.get("browse_id") == browse_id and item.get("browse_session") == session_id)
                thought["browse_reply_started_at"] = now
            else:
                observation["checked_seq"] = max(int(r.get("seq") or 0) for r in rows)
            observation["attempts"] = [at for at in observation.get("attempts", []) if 0 <= now - at < 3600][-119:]
            # Reading keeps its own source capability and one-shot marker, but
            # all autonomous chat judgments share the same attention budget.
            observation["attempts"].append(now)
            self.decision_trace(session_id, "participation", "considering", "近期群聊已聚合，判断是否有话想接",
                                messages=len(rows))
            self.claim_chat_scene(outcome, session_id, rows, window=window, state=state, media_rows=new)
            if source == "browse":
                # Expire the newly prepared draft, not the older source message.
                # Deferred work additionally keeps its existing contention deadline.
                outcome.chat_expires_at[session_id] = now + self.world.decider.live_window_seconds
            if browse_ticket is not None and browse_ticket.deferred:
                outcome.chat_expires_at[session_id] = min(outcome.chat_expires_at[session_id], browse_ticket.deadline)
            try:
                from ..background_budget import capture_background_admission
                with capture_background_admission() as admission:
                    message, reply_to = await self.participation_text(state, session_id,
                        source=source, browse_id=browse_id, outcome=outcome, browse_ticket=browse_ticket)
            except asyncio.CancelledError:
                if not admission.started:
                    self.restore_unstarted_participation(state, session_id, outcome.speech_receipt_batch,
                        previous, source=source, browse_id=browse_id, started_at=now)
                self.finish_participation_observation(state, session_id, outcome.speech_receipt_batch,
                    "cancelled", "接话推理已取消，等待最新现场")
                raise
            except Exception as exc:
                if not admission.started:
                    self.restore_unstarted_participation(state, session_id, outcome.speech_receipt_batch,
                        previous, source=source, browse_id=browse_id, started_at=now)
                self.finish_participation_observation(state, session_id, outcome.speech_receipt_batch,
                    "failed", f"接话判断未完成（{type(exc).__name__}）")
                raise
            if admission.deferred and not admission.started:
                # Another life may consume the shared allowance after preflight.
                # Roll back only our own admission, never a newer observation.
                if self.restore_unstarted_participation(state, session_id, outcome.speech_receipt_batch,
                        previous, source=source, browse_id=browse_id, started_at=now):
                    self.defer_participation_budget(state, session_id, reason=admission.reason,
                        next_at=admission.next_at, source=source, browse_ticket=browse_ticket)
                return outcome
            if source == "browse" and not outcome.speech_decisions:
                reason = str((state.participation.get(session_id) or {}).get("reason") or "未取得有效的接话决定")
                self.note_browse_reply_gate(state, session_id, browse_id, "failed", reason)
            if (not message or self.participation_gate(state, session_id, source=source)
                    or not self.chat_media_allowed(state, session_id, new)
                    or (browse_ticket is not None and browse_ticket.deferred and browse_ticket.remaining(self._now()) <= 0)
                    or self._now() >= outcome.chat_expires_at[session_id]):
                reason = "这轮继续旁听" if not message else "现场与权限已变化，本轮取消发送"
                if outcome.speech_decisions:
                    status = "listening" if not message else "cancelled"
                    self.decision_trace(session_id, "participation", status, reason)
                    self.finish_participation_observation(
                        state, session_id, outcome.speech_receipt_batch, status, reason)
                outcome.notes.append(reason)
            else:
                outcome.add_speech(message)
                if reply_to:
                    outcome.reply_targets[session_id] = reply_to
        await self._deliver(outcome)
        return outcome

    @staticmethod
    def _contact_person_key(target: str, user_id: str) -> str:
        return target.split(":", 1)[0] + ":" + str(user_id)

    def _outreach_ledger(self, session_id, *, state_key=""):
        ledger = self.db.raw.kv_get("outreach:" + (state_key or self.state_key(session_id)), {}) or {}
        people = {}
        for uid, record in (ledger.get("people") or {}).items():
            # v4.29.0 used raw user IDs; their recorded origin supplies the platform.
            uid = str(record.get("user_id", uid))
            record = {**record, "user_id": uid}
            key = self._contact_person_key(str(record.get("origin") or session_id), uid)
            if key not in people or record.get("at", 0) > people[key].get("at", 0):
                people[key] = record
        ledger["people"] = people
        return ledger

    def chat_speech_cadence(self, state, target: str) -> tuple[float, list[dict]]:
        """Actual room speech survives trimming; each life keeps its own receipt ledger."""
        ledger = self._outreach_ledger(target, state_key=state.session_id)
        turns = [dict(turn) for turn in (ledger.get("speech_turns") or {}).get(target) or []]
        session = (ledger.get("sessions") or {}).get(target) or {}
        last = float(session.get("at") or 0)
        token = session.get("speech_turn")
        if token:
            latest = next((turn for turn in turns if turn.get("token") == token), None)
            if latest is not None:
                latest["at"] = max(float(latest["at"]), last)
        return max([last] + [float(turn.get("at") or 0) for turn in turns]), turns

    def note_chat_speech_receipt(self, target: str, speech_turn: str, *,
                                 at: float | None = None, state_key: str = "") -> None:
        """Persist only accepted identities; segments and images consume one turn."""
        if not speech_turn:
            return
        from ..speech_cadence import note_speech_turn
        key = "outreach:" + (state_key or self.state_key(target))
        ledger = self._outreach_ledger(target, state_key=state_key)
        sessions = dict(ledger.get("speech_turns") or {})
        sessions[target] = note_speech_turn(sessions.get(target) or [], speech_turn,
                                           self._now() if at is None else at)
        ledger["speech_turns"] = dict(sorted(sessions.items(), key=lambda pair:
            max([float(turn.get("at") or 0) for turn in pair[1]] or [0]))[-128:])
        self.db.raw.kv_set(key, ledger)

    def outreach_gate(self, target: str, *, token: str = "", user_id: str = "") -> str:
        """All autonomous entrances share actual-send cadence and unanswered-person backoff."""
        with self.config_scope(target):
            if self.reply_busy(target):
                return "正在回应别人，先听一会儿"
            ledger = self._outreach_ledger(target)
            last = (ledger.get("sessions") or {}).get(target) or {}
            same_turn = bool(token and last.get("token") == token
                             and self._now() - last.get("first_at", last.get("at", 0)) <= 120)
            if last and not same_turn and self._now() - last.get("at", 0) < self.world.decider.min_speech_gap_seconds:
                return "刚说过话，先听一会儿"
            waiting = ledger["people"].get(self._contact_person_key(target, user_id)) or {}
            same_person_turn = same_turn and waiting.get("token") == token
            if user_id and waiting and not same_person_turn and self._now() - waiting.get("at", 0) < self.world.decider.person_retry_hours * 3600:
                return "上次找他还没有回应，先给他一点时间"
        return ""

    def note_visible_speech(self, target: str, *, token: str = "", people=(), state_key="",
                            speech_turn: str = "") -> None:
        self.note_chat_speech_accepted(target, batch=speech_turn, state_key=state_key)
        self.note_chat_speech_receipt(target, speech_turn, state_key=state_key)
        key = "outreach:" + (state_key or self.state_key(target))
        ledger = self._outreach_ledger(target, state_key=state_key)
        now = self._now()
        sessions = ledger.setdefault("sessions", {})
        previous = sessions.get(target) or {}
        first = previous.get("first_at", previous.get("at", now)) if token and previous.get("token") == token else now
        sessions[target] = {"at": now, "first_at": first, "token": token, "speech_turn": speech_turn}
        waiting = ledger.setdefault("people", {})
        for uid in people:
            waiting[self._contact_person_key(target, uid)] = {
                "at": now, "token": token, "origin": target, "user_id": str(uid)}
        # Bounded even in installations with many contacts and changing sessions.
        for field, maximum in (("sessions", 128), ("people", 256)):
            ledger[field] = dict(sorted(ledger[field].items(), key=lambda pair: pair[1].get("at", 0))[-maximum:])
        self.db.raw.kv_set(key, ledger)

    def note_contact_response(self, state, ctx) -> None:
        if self.reply_addressing(state, ctx) == "interject":
            return
        key = "outreach:" + self.state_key(ctx.session_id)
        ledger = self._outreach_ledger(ctx.session_id)
        if ledger["people"].pop(self._contact_person_key(ctx.session_id, ctx.user_id), None) is not None:
            self.db.raw.kv_set(key, ledger)
        # An unrelated chat in another session cannot acknowledge this outreach.
        origins = set(getattr(state, "engagement_origins", []) or [])
        if not origins or ctx.session_id in origins:
            self.engagement.on_user_replied(state)
            state.engagement_origins = []
