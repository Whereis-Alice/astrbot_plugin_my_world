"""自主行为：发呆、主动搭话与决策。"""

from __future__ import annotations

from copy import deepcopy
import math

from ..model_calls import model_operation
from ..background_budget import capture_background_admission

from typing import Any
from ..config_scope import session_scoped
from ..json_actions import parse_plan_payload
from ..models import NodeDef
from ..recovery import recovery_note
from ..planner import (
    active_plan,
    create_plan,
)
from ..state import STATE_DROWSY, WorldState
from .models import TickOutcome
from .util import _clip_text
from .life_inference import LifeWorkDiscarded, life_work
from ..visit_presence import active_visit


class AutonomyMixin:
    # ================= 自主行为 =================

    @session_scoped
    @life_work()
    async def maybe_decide(
        self, session_id: str, *, force: bool = False
    ) -> TickOutcome | None:
        """决策器评估：规则优先，必要时（低频抽样）才问 LLM。

        ``force=True``（编辑器里手动点"触发决策"）会跳过间隔节流，
        但仍然尊重"她正在忙 / 在睡觉"这些硬条件——只是不再静默吞掉。
        """

        if (not self.feature_enabled("world") or not self.feature_enabled("autonomous_life")
                or not self.is_enabled(session_id)):
            return None
        if active_visit(self, session_id):
            return None
        await self.advance_life_matters(session_id)
        now = self._now()
        # 节流按"这一整个她"算，不按会话：同一个组的几个会话共用一个她
        pace_key = self.state_key(session_id)
        last = self._last_decider_at.get(pace_key, 0.0)
        if not force and now - last < self.decider_interval:
            return None
        self._last_decider_at[pace_key] = now

        outcome = TickOutcome(session_id=session_id)
        outcome.place = session_id
        pushed = False
        async with self.session_state(session_id) as state:
            if active_visit(self, session_id):
                return None
            echo_marker = await self._event_marker(state)
            node = self.node(state.node_id) or self.node(self.default_node_id())
            self.resume_life(state)
            if state.current_action is not None or active_plan(state) is not None:
                return None
            if state.is_sleeping or state.state == STATE_DROWSY:
                return None
            sleep_pending = self.world.sleep.mode == "autonomous" and state.sleep_rhythm.get("decision") == "sleep"
            choice = None if sleep_pending else self.life_choice(state)
            if choice is not None:
                state.life_decision = choice
            if sleep_pending:
                await self._run_rhythm_sleep(state, outcome)
            elif choice is not None and choice["kind"] in {"event", "schedule", "continue"}:
                outcome.notes.append(choice["reason"])
            elif self.world.sleep.mode == "activity" and choice is not None and choice["kind"] == "rest":
                await self.tick_activity_recovery(state, outcome)
            elif state.energy < (self.world.sleep.recovery_threshold if self.world.sleep.mode == "activity" else .25) or self.decider.sleep_pressure_high(state):
                # A needed recovery must not be replaced by a random social/model plan.
                await self._quiet_rule_plan(state, node, outcome)
            elif self.maybe_start_chat_browse(state):
                outcome.notes.append("空闲时安静翻阅近期消息")
            elif not self.proactive_chat_allowed(session_id):
                outcome.notes.append("自主搭话已关闭，继续安静生活")
                await self._quiet_rule_plan(state, node, outcome)
            elif (self.contact_status(session_id)["reason"]
                  and self.life_share_status(session_id)["reason"]
                  and not self.live_chat(state, session_id)):
                outcome.notes.append(self.contact_status(session_id)["reason"] + "，继续安静生活")
                await self._quiet_rule_plan(state, node, outcome)
            elif not self._within_hourly_limit(state):
                outcome.notes.append("达到每小时自主行为上限，继续安静生活")
                await self._quiet_rule_plan(state, node, outcome)
            else:
                # 长期低落会关掉「想被注意到」这条动机（带最小关闭时长）
                self._refresh_interject_closed(state)
                # 先看"是不是想他想得不行了"：软推她自己去找他一次（在哪说由她决定）
                pushed = await self._maybe_miss_push(state, node, outcome, session_id)
                if not pushed and not outcome.plan_stayed_quiet:
                    # 想被碰一碰：同样是"交给她自己决定"，但要排在"想他"后面
                    pushed = await self._maybe_desire_push(
                        state, node, outcome, session_id
                    )
                if not pushed and not outcome.plan_stayed_quiet:
                    await self._decide_normally(state, node, outcome, session_id)
            await self._echo_events_since(state, outcome, echo_marker)
        # 发消息这件事必须在**出锁之后**做：_deliver 自己还要拿这把会话锁
        if (outcome.messages or outcome.routed or outcome.images or outcome.routed_images
                or outcome.live_messages or outcome.debug_messages or outcome.speech_decisions):
            await self._deliver(outcome)
        return outcome

    async def _quiet_rule_plan(
        self, state: WorldState, node: NodeDef | None, outcome: TickOutcome
    ) -> None:
        """Speech throttles must not stop sleep, recovery or ordinary movement.

        Quiet provenance follows queued steps and their completion, so an action
        finishing after the cooldown cannot unexpectedly publish its narration.
        """

        plan = self.decider.rule_plan(state, group_chatting=False, interject_allowed=False)
        # Speech cooldowns are not thought cooldowns. Use the existing planning
        # channel/budget, at most once an hour while quiet; no separate worker.
        if (state.energy >= .4 and not self.decider.sleep_pressure_high(state)
                and self._now() - state.last_quiet_plan_at >= 3600
                and self._llm_plan_allowed(state) and self.decider.should_ask_llm(state)):
            reserved_at = self._now()
            state.last_quiet_plan_at = reserved_at
            discarded = False
            with capture_background_admission() as admission:
                try:
                    with self._unissued_preparation():
                        proposed = await self._ask_llm_for_plan(state, node, outcome, quiet=True)
                except LifeWorkDiscarded:
                    discarded = True
                    raise
                except Exception:
                    # A preparation failure did not use this hour's thought.
                    # Real dispatches keep their cooldown and normal fallback.
                    if admission.started or not admission.deferred:
                        raise
                    proposed = None
                finally:
                    # Shutdown may cancel local preparation before it returns.
                    # A stale lease or newer reservation still owns its own state.
                    if (not discarded and admission.deferred and not admission.started
                            and state.last_quiet_plan_at == reserved_at):
                        now = self._now()
                        next_at = admission.next_at if math.isfinite(admission.next_at) else now
                        retry = min(900, max(60, next_at - now))
                        state.last_quiet_plan_at = now + retry - 3600
            if admission.deferred and not admission.started:
                outcome.notes.append("安静规划暂未请求模型，稍后重试；规则生活继续")
            if outcome.plan_stayed_quiet:
                return
            plan = proposed or plan
        if plan is None:
            return
        steps = []
        for step in plan.get("steps") or []:
            definition = self.world.action_map().get(str(step.get("action") or ""))
            if definition is None or definition.id in {"say", "share", "poke"}:
                continue
            if (definition.llm_level in {"tool", "command"} or step.get("interject")
                    or definition.target_type not in {"none", "node"}
                    or definition.tool_list() or definition.trigger_command
                    or definition.on_complete.trigger not in {"none", "llm_followup"}):
                continue
            steps.append({**step, "kind": "quiet"})
        if not steps:
            return
        await self._apply_plan(state, node, outcome, {**plan, "steps": steps})
        await self._tick_plan(state, node, outcome, depth=0)

    async def _decide_normally(
        self,
        state: WorldState,
        node: NodeDef | None,
        outcome: TickOutcome,
        session_id: str,
    ) -> None:
        """没被软推打断时的常规自主决策（规则优先，低频抽样才问 LLM）。"""

        # 「她想插话但被拦住」按闸门分类计数：单看频率数字没法知道是谁在限流
        gate = self.interject_gate(state)
        wants_interject = self.group_is_chatting(state) and float(
            state.loneliness
        ) >= float(self.world.decider.interject_threshold)
        if wants_interject:
            self._count_interject_gate(state, gate)
        plan = self.decider.rule_plan(
            state,
            group_chatting=self.group_is_chatting(state),
            interject_allowed=gate == "",
        )
        # 要不要交给大模型，由「决策意愿」算出的概率决定；
        # 规则决策不受影响，命中就直接执行。
        if self.decider.should_ask_llm(state):
            llm_plan = await self._ask_llm_for_plan(state, node, outcome)
            if outcome.plan_stayed_quiet:
                return
            plan = llm_plan or plan
        if plan is not None:
            # 她想说给谁：她自己在计划里挑了一个会话就发那儿；没挑就按动机定——
            # 「因为别人在说话所以她想接一句」要落在**那个说话的会话**，
            # 其余情况落在这一次是在哪儿决定的。
            outcome.session_id = self._freeze_plan_target(
                state,
                outcome,
                plan,
                fallback=self._plan_home_for(state, plan, session_id),
            )
            await self._apply_plan(state, node, outcome, plan)
            self._count_autonomous(state)
            await self._tick_plan(state, node, outcome, depth=0)

    async def _apply_plan(
        self,
        state: WorldState,
        node: NodeDef | None,
        outcome: TickOutcome,
        plan: dict[str, Any],
    ) -> None:
        """把一份计划挂到状态上并记日志（自主决策与「抵达新地点」共用）。"""

        if not plan.get("persona_key"):
            plan["persona_key"] = self._matter_persona_key(state) or ""
        if not self._running_life_belongs(state, plan):
            return
        prepared_for = str(plan.get("native_context_target") or "")
        for step in plan.get("steps", []):
            if isinstance(step, dict) and not step.get("kind"):
                step["kind"] = outcome.speech_kind or ("outreach" if plan.get("contact_people") else "life_share")
            if isinstance(step, dict):
                from ..speech_policy import activity_speech_kind
                step["kind"] = activity_speech_kind(step.get("kind"), self.world.action_map().get(step.get("action")))
                target = str(step.get("session") or plan.get("send_to") or outcome.home())
                if (prepared_for and target != prepared_for and step.get("action") in {"say", "share"}
                        and step.get("messages")):
                    # Choosing another room is allowed, but its public wording
                    # must be regenerated with that room's own native context.
                    step["messages"] = []
                    step["intent"] = str(step.get("intent") or plan.get("reason") or "")
        state.current_plan = plan
        # 留一份「最近一次生成的计划」：做完之后提示词里还要能提到它
        state.last_plan = {
            "persona_key": plan.get("persona_key", ""),
            "steps": [
                {
                    "action": str(step.get("action") or ""),
                    "target_node": str(step.get("target_node") or ""),
                }
                for step in plan.get("steps", [])
                if isinstance(step, dict)
            ],
            "reason": str(plan.get("reason") or ""),
            "source": str(plan.get("source") or ""),
            "at": int(state.world_time),
            "send_to": str(plan.get("send_to") or ""),
        }
        if plan.get("reason"):
            state.note_reasoning({"intent": str(plan.get("reason"))}, source="plan", persona_key=plan.get("persona_key", ""))
        # 自主决策时她心里那一句也留下：以前只有 think 动作才写，
        # 模型不主动想，「内心活动」那一栏就长期只有一行旧内容。
        reason = str(plan.get("reason") or "").strip()
        inner = str(plan.get("inner") or "").strip()
        # Rule and sleep plans cost no model call. Their reason is already a
        # grounded first-person selection, so retain it when no model-authored
        # wording exists without inventing an event or a stronger emotion.
        fallback_allowed = bool(
            reason and self._now() - float(state.last_rule_inner_at or 0) >= 3600
        )
        if not inner and fallback_allowed:
            state.last_rule_inner_at = self._now()
        await self._remember_inner_thought(
            state,
            inner or (reason if fallback_allowed else ""),
            source="自主决定" if inner else "此刻选择",
            intent=reason,
            decision_id=str(plan.get("id") or ""),
        )
        if plan.get("id") and any(t.get("decision_id") == plan["id"] for t in state.thoughts):
            plan["thought_id"] = plan["id"]
        choice = plan.get("speech_choice") or {}
        if choice.get("blocked"):
            from .expression_attention import remember_blocked_plan_chat
            await remember_blocked_plan_chat(self, state, outcome, plan,
                str(choice.get("target") or outcome.home()), reason=choice["blocked"],
                drafts=choice.get("drafts") or [], reply_to=choice.get("reply_to", ""))
        self._note_event(state,
            "plan", {"reason": plan.get("reason"), "source": plan.get("source")}
        )
        # 这份计划要说的话落在哪个会话：日志里跟着一起写出来，
        # 免得"决定在私聊"和"话说在群里"看起来对不上
        target = str(plan.get("send_to") or "").strip()
        target_label = self.session_label(target, state) if target else ""
        await self._log_event(
            state,
            "plan",
            {
                "reason": plan.get("reason"),
                "source": plan.get("source"),
                "steps": plan.get("steps"),
                "send_to": target_label,
                "raw": _clip_text(plan.get("raw"), 200),
            },
            outcome=outcome,
        )

    async def decide_after_arrival(
        self, state: WorldState, node: NodeDef | None, outcome: TickOutcome
    ) -> None:
        """刚走到一个新地方：立刻看看这儿能做什么。

        「特地走过去」本身就是一次明确的意图，所以这一步直接问大模型，
        不看那条概率抽样、也不占「每小时最多自主行动次数」的额度；
        但仍然守冷却和一个专门的每小时上限，避免来回走 + 反复决策把 token 烧光。
        """

        if state.is_sleeping or state.state == STATE_DROWSY:
            return
        if state.current_plan is not None or state.current_action is not None:
            return
        if self.world.sleep.mode == "autonomous" and state.sleep_rhythm.get("decision") == "sleep":
            await self._run_rhythm_sleep(state, outcome)
            return
        if self.world.sleep.mode == "activity" and self.life_choice(state)["kind"] == "rest":
            await self.tick_activity_recovery(state, outcome)
            return
        if not self.proactive_chat_allowed(outcome.session_id):
            outcome.notes.append("抵达新地点，冷却期内继续安静生活")
            await self._quiet_rule_plan(state, node, outcome)
            return
        if not self._arrival_decision_allowed(state):
            outcome.notes.append("抵达新地点的决策次数已达每小时上限")
            return
        self._count_arrival_decision(state)
        plan = self.decider.rule_plan(
            state,
            group_chatting=self.group_is_chatting(state),
            interject_allowed=self.interject_allowed(state),
        )
        where = (node.name if node else "") or state.node_id
        here = "、".join(
            f"{item.id}（{item.name or item.id}）" for item in self.world.actions_in(state.node_id)
        )
        hint = f"你刚刚特地走到了「{where}」。"
        if outcome.arrival_intent:
            hint += f"走来时的打算是「{outcome.arrival_intent}」。"
        hint += (
            f"这里能做：{here or '没什么特别的'}。"
            "如果来时的打算还适合现在，就接着做；也可以留一会儿、休息或挑一件这里能做的事。"
        )
        llm_plan = await self._ask_llm_for_plan(
            state, node, outcome, force=True, hint=hint
        )
        if outcome.plan_stayed_quiet:
            return
        plan = llm_plan or plan
        if plan is None:
            return
        outcome.notes.append("抵达新地点，就地决定接下来做什么")
        outcome.session_id = self._freeze_plan_target(
            state,
            outcome,
            plan,
            fallback=self._plan_home_for(state, plan, outcome.session_id),
        )
        await self._apply_plan(state, node, outcome, plan)
        await self._tick_plan(state, node, outcome, depth=0)

    @model_operation("plan", "自主决策需要选择接下来做什么")
    async def _ask_llm_for_plan(
        self,
        state: WorldState,
        node: NodeDef | None,
        outcome: TickOutcome,
        *,
        force: bool = False,
        hint: str = "",
        with_extension: bool = True,
        quiet: bool = False,
        focus_user: str = "",
        contact_user: str = "",
    ) -> dict[str, Any] | None:
        outcome.plan_stayed_quiet = False
        if self.llm is None:
            return None
        if not force and not self._llm_plan_allowed(state):
            outcome.notes.append("LLM 计划预算已用完，本轮只用规则决策")
            return None
        persona_text = await self._persona_text(state.session_id)
        _cell, say_limit, style_text = self.style_for(state, state.session_id)
        # 配额用尽的动作：计划里既不列出来，也不接受模型写它
        blocked_actions = self._hidden_actions(state)
        if quiet:
            blocked_actions.update(a.id for a in self.world.actions
                if a.id in {"say", "share", "poke"} or a.llm_level in {"tool", "command"}
                or a.target_type not in {"none", "node"} or a.tool_list() or a.trigger_command
                or a.on_complete.trigger not in {"none", "llm_followup"})
        if self.world.sleep.mode == "autonomous":
            from ..recovery import sleep_action_kind
            blocked_actions.update(a.id for a in self.world.actions if sleep_action_kind(a) == "sleep")
        context_target = self.profile_session(state, focus_user) if focus_user else state.session_id
        request = self.context_request(state, context_target, task="plan", text=hint,
            rows=[] if quiet else None, focus=focus_user)
        await self.prepare_context_memory(request, state=state)
        # Building a prompt is not yet a decision: admission may defer it, the
        # provider may fail, or life may change while it thinks. Keep this outing
        # reminder pending until a usable plan returns (staying home counts too).
        previous_outdoor_hint_at = state.outdoor_hint_at
        try:
            reminders = self.extra_reminders(state, autonomy=True, include_life=False)
        finally:
            offered_outdoor_hint_at = state.outdoor_hint_at
            state.outdoor_hint_at = previous_outdoor_hint_at
        system_prompt = self.prompts.build_autonomous_system_prompt(
            persona_text=persona_text,
            state=state,
            node=node,
            available_tools=[] if quiet else self.available_tools(),
            memories=self.context_memories(state, request),
            context_request=request,
            engagement_hint=self.engagement.hint(state),
            max_messages=say_limit,
            # 计划轮**没有**明确目标会话（她还没决定说给谁）：故意不传 session_id，
            # 按代表会话取一份窗口、别处的当背景——这就是"全组视图"的语义。
            # 别照抄这条到定向入口上（那些地方必须传目标会话，见 chat_window 的说明）。
            recent_chat=[] if quiet else self.context_chat(state, request),
            mode="plan",
            reasoning=bool(self.world.reasoning_enabled),
            style_block=style_text,
            hidden_actions=blocked_actions,
            session_directory=self.session_directory(state),
            current_session=request.session,
            session_labels=self.session_labels(state),
            profile_text="" if quiet else self.context_profiles(state, request),
            # 这是"她自己决定下一步做什么"的那一轮：好奇心可以推动她去问人
            extra_notes=[reminders] if reminders else [],
            **await self.runtime_notes(request.session),
        )
        # 装了扩展（注册了提示词层的那种）就把它的那一层也带上：
        # 她自己决定这一轮做什么的时候，得看得见扩展那几个数值。
        if with_extension:
            layer = self._extension_prompt(state, state.session_id)
            if layer:
                system_prompt = f"{system_prompt}\n\n{layer}"
        note = self.autonomous_prompt_note(state, respect_pause=outcome.speech_kind not in {"reply", "schedule", "event"})
        hint += ("\n只安排安静的个人活动；不发消息、不调用工具，不因想法而越过发言限制。" if quiet else "")
        needs = "精力、近期经历与未完事项" if self.world.sleep.mode == "activity" else "精力、困意、近期经历与未完事项"
        hint += (f"\n先依照原有人设，再结合{needs}选择。reason说明此刻为何这样安排；"
                 "有相关经历才引用，不把活动投入当成新喜好，不凭空补经历。也可以安静休息。")
        rest_guidance = recovery_note(self.world) if self.world.sleep.mode == "activity" else (
            "结合上面的日期时间、你的状态和作息挑一件最合适的事："
            "自主模式的整觉由作息评估接管，不要在普通活动计划里重新安排；固定模式遵循已有作息。"
            "白天只是犯困就先小睡一会儿（10~60 分钟，睡多久你自己定），缓过来接着过，"
            "别在白天一睡八小时——那样醒来正好是半夜。"
        )
        prompt = (
            (f"{hint}\n\n" if hint else "")
            + ("\n\n" + note + "\n\n" if note else "")
            + "按你自己的节奏决定接下来做什么，输出计划 JSON：\n"
            '{"plan":[{"action":"walk_to","target_node":"window"},'
            '{"action":"stare","duration":600},{"action":"think","content":"..."}],'
            '"valid_until":1800,"inner":"此刻心里的一句话","reason":"为什么这样安排"}\n'
            "计划的长度由你决定；duration 是这一步持续多少秒，valid_until 是这份计划大概管多少秒。\n"
            "有适合接着做的事，就挑眼下能推进的步骤。想暂时就这样待着，可以写 plan:[]、intent:listen，并留下一句心里话。\n"
            + rest_guidance + "\n"
            + self.prompts.AUTONOMOUS_MANNERS
            + "只输出 JSON。"
        )
        plan_options = None
        contact_options = None
        plan_candidates = []
        if contact_user and not quiet:
            allowed, rows, targets = self.expression_options(state, request.session, "outreach",
                token=outcome.speech_receipt_batch)
            contact_options = (list(allowed), deepcopy(rows), dict(targets))
            prompt += self.expression_contract(state, request.session, "outreach",
                token=outcome.speech_receipt_batch, options=contact_options)
            prompt += ("\n这次想念的候选对象 user_id=" + contact_user
                       + "。必须明确选 intent：outreach 是找该人本人；continue_chat 是接上述编号的消息，"
                         "正文里的‘你’指该消息的真实发言者，必须填写 reply_to；listen 是继续自己的生活。"
                         "想念候选不是群聊接话的对象。选择接话时不要另行指定群/私聊，也不要附带对候选人的动作。")
        elif not quiet and outcome.speech_kind not in {"reply", "schedule", "event"}:
            # A social feeling does not grant a broadcast or an old reply. Freeze
            # the actual live references before inference and choose speech intent
            # independently of the trigger that requested this life plan.
            kind = "life_share"
            allowed, rows, targets = self.expression_options(state, request.session, kind,
                token=outcome.speech_receipt_batch)
            plan_candidates = self._cuddle_people(state, request.session)
            extra = ("outreach",) if plan_candidates and self.speech_allowed(request.session, "outreach") else ()
            allowed.extend(extra)
            plan_options = (allowed, deepcopy(rows), dict(targets))
            prompt += self.expression_contract(state, request.session, kind,
                token=outcome.speech_receipt_batch, options=plan_options)
            import json
            prompt += ("\n主动计划的开口必须明确选择上述 intent；个人活动仍可照常安排。"
                "outreach 必须在顶层 contact_people 写真实 user_id，或在面向用户的动作中填写 target。"
                "面向某人的 say/share 也填写 target；同计划给不同人说话，每一步各写自己的 target，"
                "不要把其他步骤的对象带入这句话。"
                "不能因想陪伴就向空对象广播，也不能继续回答已经回应或过时的催促。"
                "群聊续话只用上面可引用的现场；其他聊天留档和过去自己的话仅作背景。"
                "本次计划按步骤顺序发生；行动前的 say 只能表达打算，不能把后续动作写成已经发生。"
                "分享结果需先安排实际行动，生活事实不能来自旧聊天、内心或尚未执行的计划。"
                "没有新生活事实或新的联系缘由就 listen，个人活动不必对外汇报。\n可联系的人："
                + json.dumps([{key: item[key] for key in ("user_id", "name")} for item in plan_candidates],
                    ensure_ascii=False))
        with capture_background_admission() as admission:
            if quiet:
                reply = await self._ask_llm(state.session_id, system_prompt, prompt)
            else:
                reply = await self.ask_speech(state, request.session, system_prompt, prompt,
                    rows=self.context_chat(state, request), allow_tools=False)
        self.record_context_selection(request)
        if not (admission.deferred and not admission.started):
            outcome.llm_calls += 1
            self._count_llm_plan(state)
        if reply is None:
            return None
        if getattr(reply, "native_event", None) is not None:
            outcome.native_events[request.session] = reply.native_event
        plan, _warnings = parse_plan_payload(
            reply,
            available_actions=self._parseable_action_ids(
                state.node_id, blocked=blocked_actions
            ),
            valid_nodes=set(self.world.node_map()),
        )
        if contact_user and not quiet:
            plan = await self.contact_plan_choice(state, outcome, plan, reply,
                target=request.session, user_id=contact_user, options=contact_options)
        elif plan_options is not None:
            plan = await self.autonomous_plan_choice(state, outcome, plan, reply,
                target=request.session, options=plan_options, candidates=plan_candidates)
        elif quiet and plan is None:
            await self.autonomous_plan_choice(state, outcome, None, reply,
                target=request.session, options=(["listen"], [], {}), candidates=[])
        if plan:
            if quiet:
                plan["send_to"] = ""
                for step in plan.get("steps", []):
                    step["kind"] = "quiet"
            configured_valid_for = max(60, int(self.world.limits.plan_valid_duration))
            try:
                requested_valid_for = int(plan.get("valid_for", configured_valid_for))
            except (TypeError, ValueError, OverflowError):
                requested_valid_for = configured_valid_for
            created = create_plan(
                steps=plan.get("steps", []),
                world_time=state.world_time, now=self._now(), tick_seconds=self.tick_seconds,
                # The configured duration is a ceiling for model-authored plans.
                # A malformed far-future value must not prevent the next decision.
                valid_for=min(configured_valid_for, requested_valid_for),
                reason=str(plan.get("reason", "")),
                source="llm",
                persona_key=self._matter_persona_key(state) or "",
                send_to=str(plan.get("send_to") or ""),
            )
            if created is not None:
                if (offered_outdoor_hint_at != previous_outdoor_hint_at
                        and state.outdoor_hint_at == previous_outdoor_hint_at):
                    state.outdoor_hint_at = offered_outdoor_hint_at
                if getattr(reply, "native_event", None) is not None:
                    created["native_context_target"] = request.session
                created["inner"] = str(plan.get("inner") or "")
                # 留下模型原话，日志页里能看到"她为什么这么安排"
                created["raw"] = _clip_text(reply, 240)
                for key in ("contact_people", "speech_choice", "speech_scene"):
                    if key in plan:
                        created[key] = plan[key]
            return created
        return None
