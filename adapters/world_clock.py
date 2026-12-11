"""Background world and visit clock, isolated from host message hooks."""
from __future__ import annotations

import asyncio


class WorldClockMixin:
    async def _tick_visits(self) -> None:
        from ..core.visit_chat_bridge import reconcile_visit_chat
        await reconcile_visit_chat(self.engine)
        await self.visits.tick()

    async def _tick_loop(self) -> None:
        # 固定节拍：按「上一次唤醒 + 间隔」推算下一次唤醒，而不是跑完再睡 60 秒。
        # 后者会被每轮 tick 自身的耗时（调模型可能要好几秒）一直往后推，
        # 攒着攒着就整分钟跳过去，那一分钟到点的日程永远等不到。
        loop = asyncio.get_running_loop()
        next_at = loop.time() + self.tick_interval
        while True:
            try:
                await asyncio.sleep(max(0.5, next_at - loop.time()))
                next_at += self.tick_interval
                now = loop.time()
                if next_at < now:
                    # 落后太多（宿主机卡顿 / 长时间睡眠）就重新对齐，别追赶
                    next_at = now + self.tick_interval
                if self.visits.config.enabled:
                    await self.visits.close_due_scenes()
                await self.engine.tick()
                if self.visits.config.enabled:
                    self.engine.queue_background("world_visits", self._tick_visits)
                # tick 的逐拍明细不再写后台日志（翻起来全是「t=1902 node=…」），
                # 只留在引擎的内存环里，编辑器「运行记录」页读它。
                # 一个会话组只催一次决策：按"会话"逐个催的话，同一个她会被催好几遍，
                # 而且第二次很可能挂在别的会话名下决定（落点就跟着跑了）
                for session_id in self.engine.tick_session_ids() if self.feature_enabled("proactive_chat") else []:
                    self.engine.queue_background("decision:" + self.engine.state_key(session_id),
                                                 lambda sid=session_id: self.engine.maybe_decide(sid))
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self.logger.warning(f"[my_world] 世界时钟出错：{exc}")
