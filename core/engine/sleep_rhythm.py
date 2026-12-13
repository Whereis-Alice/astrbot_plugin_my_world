"""低频的自主作息决策；不通过发言概率触发，不调用外部工具。"""

from __future__ import annotations

from ..recovery import sleep_action_kind

from ..model_calls import model_operation
from ..background_budget import capture_background_admission

import asyncio
import json
import math
from hashlib import sha256
from typing import Any

from ..json_actions import extract_json_object
from .. import life_matters as matters
from ..planner import active_plan, create_plan
from ..pathfinding import find_path
from ..state import STATE_DROWSY, STATE_IDLE, WorldState
from .models import TickOutcome
from .life_inference import LifeWorkDiscarded


def _number(value: Any, default: float = 0.0) -> float:
    try:
        result = float(value)
        return result if math.isfinite(result) else default
    except (TypeError, ValueError, OverflowError):
        return default


class SleepRhythmMixin:
    def _cancel_pending_sleep(self, state: WorldState, *, reason: str, source: str = "cancel",
            postpone: bool = True) -> bool:
        """取消尚未开始的睡眠；保留真实睡眠、清醒负担和历史。"""

        if state.is_sleeping or sleep_action_kind(self.world.action_map().get(str((state.current_action or {}).get("type") or ""))):
            return False
        rhythm = state.sleep_rhythm
        if rhythm.get("decision") != "sleep" and not state.drowsy_sleep_step and state.state != STATE_DROWSY:
            return False
        state.drowsy_sleep_step = {}
        state.drowsy_started_world_time = 0
        state.drowsy_started_at = 0.0
        if state.state == STATE_DROWSY:
            state.state = STATE_IDLE
        for key in ("retry_at", "event_notice_at", "duration_seconds"):
            rhythm.pop(key, None)
        minutes = self.world.sleep.evaluation_minutes
        rhythm.update(decision="continue", source=source, reason=reason,
            next_evaluation_at=self._now() + minutes * 60, planned_wake_at=0)
        # 普通活动规划也不能立刻把刚取消的睡眠排回来；过劳保护仍有效。
        if postpone:
            grace = max(1, int(math.ceil(minutes * 60 / self.tick_seconds)))
            state.no_sleep_until = max(state.no_sleep_until, state.world_time + grace)
        return True

    def _sync_sleep_rhythm_mode(self, state: WorldState) -> None:
        """读取生活状态时协调新模式，避免旧的待睡步骤在下一拍继续。"""

        if self.world.sleep.mode == "activity":
            self.sync_activity_recovery(state)
            return
        rhythm = state.sleep_rhythm
        mode = self.world.sleep.mode
        previous = rhythm.get("mode")
        plan = state.current_plan or {}
        pending_source = state.drowsy_sleep_step.get("plan_source") or (
            "manual" if plan.get("manual") else plan.get("source"))
        autonomous_pending = rhythm.get("decision") == "sleep" or pending_source == "sleep_rhythm"
        # 升级前没有 mode 标记：自主待睡决定可识别，其余只补上当前模式。
        if previous is None:
            previous = "autonomous" if autonomous_pending else mode
        rhythm["mode"] = mode
        if previous == mode:
            return
        sleeping = state.is_sleeping or sleep_action_kind(self.world.action_map().get(str((state.current_action or {}).get("type") or "")))
        if sleeping:
            return  # 本段已经开始的睡眠按原时长完成，不虚构一次醒来。
        automatic = pending_source in {"sleep_rhythm", "forced", "schedule", "rule", "llm", "extreme"}
        has_sleep = any(sleep_action_kind(self.world.action_map().get(str(step.get("action") or ""))) == "sleep" and step.get("status") != "done"
            for step in plan.get("steps", []) if isinstance(step, dict))
        pending_automatic = automatic and (has_sleep or bool(state.drowsy_sleep_step))
        if pending_automatic:
            state.current_plan = None
            if state.current_action:
                state.current_action["from_plan"] = False
        if autonomous_pending or pending_automatic:
            self._cancel_pending_sleep(state, reason="作息模式已切换，取消原来的待睡安排",
                source="mode_change", postpone=False)
        # 新模式可以重新判断；切回自主不会复用过时的模型结论。
        rhythm.pop("retry_at", None)
        rhythm["next_evaluation_at"] = 0

    def _rhythm_duration_bounds(self) -> tuple[float, float]:
        config = self.world.sleep
        low, high = sorted((float(config.min_hours), float(config.max_hours)))
        return low * 3600, high * 3600

    def _rhythm_awake_hours(self, state: WorldState) -> float:
        now = self._now()
        start = _number(state.sleep_rhythm.get("awake_since"))
        if start <= 0 or start > now:
            # 旧存档没有清醒起点，从现有困意估计，不编造最近睡眠记录。
            pressure = state.sleep_pressure if self.world.sleep.pressure_enabled else 0.0
            start = now - min(18.0, max(0.0, pressure) * 20) * 3600
            state.sleep_rhythm["awake_since"] = start
        return max(0.0, (now - start) / 3600)

    @model_operation("sleep", "生活时钟检查到睡眠决策时机")
    async def _tick_sleep_rhythm(self, state: WorldState, outcome: TickOutcome) -> None:
        if self.world.sleep.mode == "activity":
            await self.tick_activity_recovery(state, outcome)
            return
        if self.world.sleep.mode != "autonomous" or state.is_sleeping:
            return
        config = self.world.sleep
        awake = self._rhythm_awake_hours(state)
        pressure = state.sleep_pressure if config.pressure_enabled else 0.0
        rhythm = state.sleep_rhythm
        now = self._now()
        exhausted = awake >= config.max_awake_hours or (state.energy <= 0.08 and awake >= 8)
        if state.state == STATE_DROWSY:
            if exhausted:
                state.sleep_delay_until = 0
                await self._go_to_sleep(state, self.node(state.node_id), outcome, reason="过劳保护，临睡期不再继续拖延")
            return
        # 用户刚叫醒/要求再待一会儿依旧有效；连续清醒上限不被无限续期拖过。
        if not exhausted and (state.world_time < state.no_sleep_until or state.sleep_delayed):
            return
        if exhausted:
            if now < _number(rhythm.get("retry_at")) and state.energy > 0.08:
                return
            if rhythm.get("decision") != "sleep" or rhythm.get("source") != "safety":
                await self._save_rhythm_decision(state, outcome, "sleep", 9, 15,
                    "连续清醒太久或严重疲劳，停止继续熬夜", "safety")
            state.sleep_delay_until = 0
            state.no_sleep_until = 0
            await self._run_rhythm_sleep(state, outcome, force=True)
            return
        if rhythm.get("decision") == "sleep":
            await self._run_rhythm_sleep(state, outcome)
            return
        if now < _number(rhythm.get("next_evaluation_at")):
            return
        if awake < 8 and pressure < 0.6:
            return  # 刚睡饱后的短时疲劳优先交给普通休息/小睡，不再睡一整晚。
        hour = self.local_now().hour
        start = self.world.night.start_hour % 24
        end = self.world.night.end_hour % 24
        near_night = start != end and (self.world.is_night_time(hour) or 0 < (start - hour) % 24 <= 3)
        # 白天精神好不逐小时问模型；到评估窗口后仍可自由选择继续活动。
        if awake < 12 and state.energy > 0.35 and pressure < 0.6:
            return
        if not near_night and awake < 16 and state.energy > 0.25 and pressure < 0.8:
            return
        interval = int(config.evaluation_minutes)
        rhythm["next_evaluation_at"] = now + interval * 60
        low, high = self._rhythm_duration_bounds()
        hours = min(high / 3600, max(low / 3600, 8.0 + max(0, awake - 16) * 0.25))
        need_rest = awake >= 17 or state.energy <= 0.2 or self.decider.sleep_pressure_high(state)
        decision = "sleep" if need_rest else "continue"
        reason = "结合清醒时长与疲劳决定休息" if decision == "sleep" else "还可以继续活动，稍后再评估"
        source = "fallback"
        if self.llm is not None:
            reserved_until = rhythm["next_evaluation_at"]
            discarded = False
            with capture_background_admission() as admission:
                try:
                    with self._unissued_preparation():
                        schedules = []
                        for item in getattr(self.schedules, "schedules", []):
                            if item.enabled and self.schedule_in_scope(item, state.session_id) and not any(sleep_action_kind(self.world.action_map().get(step.type)) == "sleep" for step in item.action_chain):
                                schedules.append({"id": item.id, "time": str(item.time),
                                    "actions": [step.type for step in item.action_chain]})
                        current = state.current_action or {}
                        context = {
                            "当地时间": self.local_now().isoformat(timespec="minutes"),
                            "清醒小时": round(awake, 2),
                            "正在做": str(current.get("desc") or current.get("type") or "自由活动"),
                            "最近睡眠": state.sleep_history[-4:],
                            "日程": schedules[:12], "上次决定": str(rhythm.get("reason") or ""),
                        }
                        if self.feature_enabled("state_values"):
                            context.update(
                                精力=round(state.energy, 3),
                                困意=round(pressure, 3) if config.pressure_enabled else "未启用",
                                心情=state.mood,
                            )
                        background = await self.task_background(state, task="sleep", query="作息 疲劳 未完事项 次日安排 休息")
                        persona = await self._persona_text(state.session_id)
                        persona_key = sha256(persona.encode("utf-8")).hexdigest()[:24]
                        bases = (matters.bookmark_basis(state, persona_key=persona_key)
                                 if self.world.limits.life_matter_enabled and self.world.state_dynamics.own_topic_enabled else [])
                        if bases:
                            context["已经投入的中途书签"] = bases
                        prompt = (
                            f"人设：\n{persona}\n作息偏好：{config.rhythm_prompt[:1200]}\n"
                            + json.dumps(context, ensure_ascii=False, default=str) + "\n" + background
                            + f"\n决定现在入睡还是继续活动。不是必须到固定钟点才睡；"
                            f"根据真实疲劳、睡眠不足、当日事情与人设作决定，不为了每天不同随便掷时间。"
                            f"小睡不足不能当完整的一晚；普通群聊热闹不代表必须一直陪聊。"
                            f"睡眠时长在 {low/3600:g}~{high/3600:g} 小时，清醒上限 {config.max_awake_hours:g} 小时。"
                            f"继续活动最多 {interval} 分钟后再看。只输出 JSON："
                            '{"decision":"sleep 或 continue","hours":8,"review_minutes":60,"reason":"具体理由",'
                            '"life_bookmark":null}。'
                            "没有实质新思路时life_bookmark保持null，已有具体笔记会原样保留。"
                            "有新思路才填对象：matter_id和step_id沿用所附书签的ID，note写具体观察、取舍或疑问；"
                            "不要把字段说明、目标或计划复述当成新笔记。可用next_focus与open_question更新接续点和未解问题；"
                            "不变的字段省略，明确解决疑问时才将open_question置空。"
                            "note最多600字，next_focus和open_question各最多240字；保留未确认限定，过长的更新会整体舍弃。"
                            "仅可整理书签中已有实际投入的个人步骤，衔接上次笔记。"
                            "focus是待做方向，不能把它说成已完成。没有新想法就省略，不重复抄写。"
                            "这些只属于角色世界内的草稿，不完成步骤、不证明现实操作成功，不写成聊天消息。"
                        )
                        # Keep inference in the task owning STATE_LEASE. wait_for(coro)
                        # spawns another task, preventing released_life_lock from releasing
                        # this character's writer lock or rejecting concurrent changes.
                        async with asyncio.timeout(45):
                            reply = await self._ask_llm(state.session_id,
                                "你正在为自己的生活决定作息。只判断与解释，不发消息、不调用工具。", prompt)
                except LifeWorkDiscarded:
                    discarded = True
                    raise
                except asyncio.TimeoutError:
                    reply = None
                except Exception:
                    if admission.started or not admission.deferred:
                        raise
                    reply = None
                finally:
                    if (not discarded and admission.deferred and not admission.started
                            and rhythm.get("next_evaluation_at") == reserved_until):
                        now = self._now()
                        next_at = admission.next_at if math.isfinite(admission.next_at) else now
                        retry = min(interval * 60, 900, max(60, next_at - now))
                        rhythm["next_evaluation_at"] = now + retry
            if admission.deferred and not admission.started:
                outcome.notes.append("作息模型暂未请求，稍后重新判断；必要休息仍按规则进行")
                if decision == "continue":
                    return
                interval = max(1, math.ceil((rhythm["next_evaluation_at"] - self._now()) / 60))
            else:
                outcome.llm_calls += 1
            try:
                data = extract_json_object(reply or "")
                if isinstance(data, dict) and data.get("decision") in {"sleep", "continue"}:
                    decision = data["decision"]
                    hours = _number(data.get("hours"), hours)
                    interval = int(min(interval, max(15, _number(data.get("review_minutes"), interval))))
                    reason = str(data.get("reason") or reason).strip()[:240]
                    source = "llm"
                    payload = data.get("life_bookmark")
                    if isinstance(payload, dict):
                        basis = next((row for row in bases if row["matter_id"] == payload.get("matter_id")), None)
                        item = matters.find(state, str(payload.get("matter_id") or ""))
                        if basis and item:
                            matters.record_bookmark_note(item, payload, basis, now=self._now())
            except (ValueError, TypeError):
                pass
        await self._save_rhythm_decision(state, outcome, decision, hours, interval, reason, source)
        if decision == "sleep":
            await self._run_rhythm_sleep(state, outcome)

    async def _save_rhythm_decision(self, state: WorldState, outcome: TickOutcome,
            decision: str, hours: float, interval: int, reason: str, source: str) -> None:
        low, high = self._rhythm_duration_bounds()
        duration = int(min(high, max(low, _number(hours, 8) * 3600)))
        state.sleep_rhythm.update(decision=decision, duration_seconds=duration,
            evaluated_at=self._now(), next_evaluation_at=self._now() + interval * 60,
            reason=reason, source=source)
        await self._log_event(state, "sleep_rhythm", {
            "note": f"{'准备入睡' if decision == 'sleep' else '继续活动'}：{reason}",
            "decision": decision, "hours": round(duration / 3600, 2), "source": source,
        }, outcome=outcome)

    async def _run_rhythm_sleep(self, state: WorldState, outcome: TickOutcome, *, force: bool = False) -> None:
        if state.is_sleeping or state.state == STATE_DROWSY:
            return
        if not force and (state.world_time < state.no_sleep_until or state.sleep_delayed):
            return
        if await self._defer_rhythm_for_event(state, outcome):
            return
        definition = self.world.sleep_action()
        target = self.world.sleep_node_id() if definition is None or definition.id == "sleep" else self._nearest_node_with_action(state.node_id, definition)
        if definition is None or not definition.enabled:
            # 配置未提供睡觉动作/地点，不能虚构动作或每 tick 刷错误。
            state.sleep_rhythm["decision"] = "continue"
            state.sleep_rhythm["next_evaluation_at"] = self._now() + 3600
            state.sleep_rhythm["retry_at"] = self._now() + 3600
            await self._log_event(state, "skip", {"action": "sleep", "note": "自主作息需要启用睡觉动作并配置可用的睡眠地点"})
            return
        can_rest_here = definition.available_in(state.node_id)
        if (self._now() < _number(state.sleep_rhythm.get("retry_at"))
                and (state.energy > 0.08 or not can_rest_here)):
            return
        sleep_here = False
        if not target and can_rest_here:
            # A world may have no designated bedroom, or the map may be broken.
            # Rest where the enabled sleep action allows instead of staying awake.
            target = state.node_id
            sleep_here = True
        if state.node_id != target:
            movement = self.world.action_map().get("walk_to")
            if (movement is None or not movement.enabled or not movement.available_in(state.node_id)
                    or find_path(self.world.adjacent(), state.node_id, target) is None):
                failures = min(8, int(state.sleep_rhythm.get("route_failures") or 0) + 1)
                state.sleep_rhythm["route_failures"] = failures
                # Avoid an endless awake loop at zero energy. After a short grace
                # period (or immediately under exhaustion), use a valid sleep
                # action at the current node and leave the map warning visible.
                if can_rest_here and (
                    state.energy <= 0.08 or failures >= 2
                ):
                    target = state.node_id
                    sleep_here = True
                    await self._log_event(
                        state,
                        "sleep_fallback",
                        {
                            "action": "sleep",
                            "note": "无法走到卧室，这次先在当前地点休息；地图路线仍建议检查",
                            "node": state.node_id,
                        },
                        outcome=outcome,
                    )
                else:
                    retry = min(3600, 300 * 2 ** (failures - 1))
                    state.sleep_rhythm["retry_at"] = self._now() + retry
                    await self._log_event(
                        state,
                        "skip",
                        {
                            "action": "sleep",
                            "note": f"无法走到睡眠地点，{retry // 60} 分钟后重试；连续失败会改为原地休息",
                        },
                    )
                    return
            else:
                state.sleep_rhythm["route_failures"] = 0
        if sleep_here:
            state.sleep_rhythm["route_failures"] = 0
        current = state.current_action or {}
        if current or active_plan(state):
            # 普通睡意先收尾；过劳时可以终止持续动作，但先走完正在行走的这一段。
            plan = active_plan(state) or {}
            if plan.get("source") in {"sleep_rhythm", "forced"} and any(
                sleep_action_kind(self.world.action_map().get(str(step.get("action") or ""))) == "sleep" and step.get("status") != "done"
                for step in plan.get("steps", [])
            ):
                return
            if not force or current.get("type") == "walk_to":
                return
            choice = self.admit_life(state, "rest", force=force)
            if not choice["allow"]:
                return
            await self._log_event(state, "interrupt", {"action": current.get("type"), "note": "过劳保护，结束当前事情去休息"})
        steps = []
        if state.node_id != target:
            steps.append({"action": "walk_to", "target_node": target})
        steps.append({"action": definition.id, "duration": int(state.sleep_rhythm["duration_seconds"])})
        plan = create_plan(steps=steps, world_time=state.world_time, now=self._now(), tick_seconds=self.tick_seconds,
            valid_for=12 * 3600,
            reason=str(state.sleep_rhythm.get("reason") or "休息"), source="forced" if force else "sleep_rhythm")
        if plan is not None and sleep_here:
            plan["sleep_fallback"] = True
        await self._apply_plan(state, self.node(state.node_id), outcome, plan)
        await self._tick_plan(state, self.node(state.node_id), outcome, depth=0)

    async def _defer_rhythm_for_event(self, state: WorldState, outcome: TickOutcome) -> bool:
        """入睡前再次检查关键事件；结束后立即让作息继续，日志最多每 15 分钟一条。"""

        if self.world.sleep.mode != "autonomous":
            return False
        thread = self._active_thread(state)
        if not thread or not self._thread_critical(thread):
            state.sleep_rhythm.pop("event_notice_at", None)
            return False
        if self._now() >= _number(state.sleep_rhythm.get("event_notice_at")):
            state.sleep_rhythm["event_notice_at"] = self._now() + 900
            await self._log_event(state, "skip", {
                "action": "sleep", "note": "危险事件还在关键阶段，先处理眼前事情再休息",
            }, outcome=outcome)
        return True

    def _start_sleep_rhythm(self, state: WorldState, kind: str, duration_ticks: int) -> None:
        state.sleep_rhythm.update(sleep_started_at=self._now(), sleeping_kind=kind,
            planned_wake_at=self._now() + duration_ticks * self.tick_seconds,
            awake_before_sleep=self._rhythm_awake_hours(state), decision="sleeping")

    def _finish_sleep_rhythm(self, state: WorldState, action: dict, *, interrupted: bool) -> None:
        if action.get("sleep_recorded"):
            return
        action["sleep_recorded"] = True
        seconds = max(0, int(action.get("elapsed_ticks") or 0)) * self.tick_seconds
        definition = self.world.action_map().get(str(action.get("type") or "sleep"))
        kind = sleep_action_kind(definition) or "sleep"
        rhythm = state.sleep_rhythm
        ended = _number(action.get("offline_wake_at")) or self._now()
        started = _number(rhythm.get("sleep_started_at")) or ended - seconds
        low, _ = self._rhythm_duration_bounds()
        if definition and definition.id != "sleep":
            low = max(1, definition.duration if definition.duration_mode == "fixed" else definition.duration_min)
        state.sleep_history.append({"kind": kind, "started_at": started, "ended_at": ended,
            "hours": round(seconds / 3600, 2), "interrupted": interrupted,
            "disturbances": int(state.startled_count or 0), "rested": kind == "sleep" and seconds >= low,
            "reason": str(rhythm.get("reason") or "")[:240]})
        state.sleep_history = state.sleep_history[-7:]
        # 小睡只抵消部分清醒负担；短暂叫醒也不能洗掉整晚的睡眠不足。
        before = _number(rhythm.get("awake_before_sleep"), 12)
        rhythm.pop("retry_at", None)
        effective_awake = 0 if kind == "sleep" and seconds >= low else max(0, before - seconds / 3600 * 2)
        rhythm.update(awake_since=ended - effective_awake * 3600, decision="awake",
            next_evaluation_at=ended + self.world.sleep.evaluation_minutes * 60,
            last_wake_at=ended, planned_wake_at=0, sleep_started_at=0)
        state.sleep_started_at = 0
