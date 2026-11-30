"""Compact scenes keep separate signed choices and release ordinary world time."""
from __future__ import annotations

from dataclasses import replace
import asyncio
import json
import unittest

from core.visits.protocol import clean_decision
from core.visits.theater import SCENE_SECONDS, theater_context
from tests import test_visit_shared_flow_20261113 as fixture


class VisitTheaterRuntimeTests(unittest.IsolatedAsyncioTestCase):
    make_world = fixture.SharedVisitFlowTests.make_world
    exhaust = fixture.SharedVisitFlowTests.exhaust
    advance = fixture.SharedVisitFlowTests.advance

    async def asyncSetUp(self):
        await fixture.SharedVisitFlowTests.asyncSetUp(self)
        for world in (self.a, self.b):
            world.service.config = replace(world.service.config, theater_enabled=True)
            world.port.direct_scene = None

    async def start_play(self):
        self.a.llm.replies = ['{"accept":true,"say":"我带了几张纸。"}']
        self.b.llm.replies = [json.dumps({"accept": True, "say": "先别看我折什么。", "outing": {
            "place": "书房", "activity": "各自折一只动物给人猜", "minutes": 6, "event": "手边只剩一支铅笔。"},
            "action_step": fixture.action("折一个很大的三角形，再给它画胡须", 1)}, ensure_ascii=False)]
        self.a.llm.default_reply = json.dumps({"say": "那我先用折痕当眼睛。", "outing_accept": True,
            "action_step": fixture.action("沿纸角压出两道细小折痕", 2)}, ensure_ascii=False)
        pending = await self.a.service.invite(self.scope, self.peer_id, manual=True)
        visit_id = pending["id"]
        await self.b.service._advance(visit_id)
        await self.a.service._advance(visit_id)
        self.advance(self.cfg.poll_seconds + 1)
        await self.a.service._advance(visit_id)
        host = self.b.service._state["visits"][visit_id]
        guest = self.a.service._state["visits"][visit_id]
        self.assertEqual(host["theater_version"], 1)
        self.assertEqual(guest["theater_version"], 1)
        return visit_id, host, guest

    async def test_two_roles_finish_play_in_less_than_the_outer_limit(self):
        visit_id, host, guest = await self.start_play()
        self.assertEqual(host["outing"]["pause_choices"], {host["host_id"]: 0, host["guest_id"]: 0})
        self.assertEqual(host["outing"]["quiet_until"], self.b.clock.now() + self.cfg.poll_seconds)
        step_ids = [rows[0]["id"] for rows in host["shared_activity"]["action_steps"].values()]
        self.b.llm.default_reply = json.dumps({"say": "我猜是个总在皱眉的兔子。", "scene_update": {
            "summary": "一张折成了带胡须的三角，另一张有两道眼睛一样的折痕。",
            "action_ids": step_ids, "done": True}}, ensure_ascii=False)
        self.advance(2.1)
        await self.b.service.tick()
        self.assertEqual(theater_context(host, self.b.clock.now())["phase"], "closing")
        self.a.llm.default_reply = '{"say":"它容易不高兴，因为你把它放倒了。","continue_activity":true,"pause_minutes":20}'
        self.advance(self.cfg.poll_seconds + 1)
        await self.a.service._advance(visit_id)
        self.assertEqual(host["log"][-1]["text"], "它容易不高兴，因为你把它放倒了。")
        self.assertEqual(host["log"], guest["log"])
        settlement = host["shared_activity"]["milestones"][-1]["at"]

        self.a.llm.default_reply = '{"say":"纸兔子放你这吧。我下次再来。"}'
        self.b.llm.default_reply = '{"say":"下次记得带它的朋友来。"}'
        self.advance(301)
        await self.b.service.tick()
        self.assertEqual(host["status"], "completed")
        self.assertEqual(host["ended_at"], settlement + 300)
        self.assertLess(host["ended_at"] - host["arrived_at"], SCENE_SECONDS)
        self.assertTrue(any(row["kind"] == "milestone" for row in host["log"]))
        self.assertIsNone(self.b.service.active(self.scope))

    async def test_sliding_lease_does_not_keep_the_scene_open(self):
        _, host, _ = await self.start_play()
        deadline = host["arrived_at"] + SCENE_SECONDS
        self.assertGreater(host["expires_at"], deadline)
        self.advance(deadline - self.b.clock.now() + 1)
        await self.b.service.tick()
        self.assertEqual(host["status"], "completed")
        self.assertEqual(host["ended_at"], deadline)

    async def test_scene_cannot_create_a_return_agreement_beyond_its_outer_limit(self):
        _, host, _ = await self.start_play()
        proposed = clean_decision({"outing": {"place": "湖边", "activity": "听一会儿水声", "minutes": 30,
                                               "return_after": True, "travel_seconds": 120}})
        self.assertEqual(self.b.service._shared_choice_issue(host, proposed, self.b.clock.now()), "theater_time")
        deadline = host["arrived_at"] + SCENE_SECONDS
        proposed["outing"]["minutes"] = 5
        self.assertLess(self.b.clock.now() + 420, deadline)
        self.assertEqual(self.b.service._shared_choice_issue(host, proposed, self.b.clock.now()), "")

    async def test_old_neighbor_falls_back_to_old_visit_without_new_runtime(self):
        self.b.service.config = replace(self.b.service.config, theater_enabled=False)
        self.a.llm.replies = ['{"accept":true,"say":"来坐坐。"}']
        self.b.llm.replies = ['{"accept":true,"say":"好。"}']
        pending = await self.a.service.invite(self.scope, self.peer_id, manual=True)
        for world in (self.a, self.b):
            record = world.service._state["visits"][pending["id"]]
            self.assertNotIn("theater_version", record)

    async def test_director_opens_public_scene_before_actor_and_settles_signed_actions(self):
        calls = []

        async def director(scope, stage, snapshot):
            calls.append(stage)
            if stage == "opening":
                return {"event": "柜子里的纸狼张开嘴，一颗纸牙掉在桌上。",
                        "say": "这句不属于任何演员。", "action_step": fixture.action("替两个人合上书", 1)}
            if stage == "edition":
                ids = [row["seq"] for row in snapshot["log"] if row["kind"] in {"say", "event", "milestone"}]
                return {"title": "纸狼的牙", "rows": ids}
            return {"summary": "两张折好的纸靠在一起，中间还有一支铅笔。",
                    "action_ids": [row["id"] for row in snapshot["_director_ready"]], "done": True}

        self.a.port.direct_scene = director
        self.b.port.direct_scene = director
        self.a.llm.replies = ['{"accept":true,"say":"我带了几张纸。"}']
        self.b.llm.replies = [json.dumps({"accept": True, "say": "先别看我折什么。",
            "outing": {"place": "书房", "activity": "各自折一只动物给人猜", "minutes": 6},
            "action_step": fixture.action("折一个很大的三角形，再给它画胡须", 1)}, ensure_ascii=False)]
        self.a.llm.default_reply = json.dumps({"say": "那我先用折痕当眼睛。", "outing_accept": True,
            "action_step": fixture.action("沿纸角压出两道细小折痕", 2)}, ensure_ascii=False)
        pending = await self.a.service.invite(self.scope, self.peer_id, manual=True)
        visit_id = pending["id"]
        await self.b.service._advance(visit_id)
        await self.a.service._advance(visit_id)
        before = len(self.a.llm.calls)
        self.advance(self.cfg.poll_seconds + 1)
        await self.a.service._advance(visit_id)
        self.assertEqual(len(self.a.llm.calls), before)
        host = self.b.service._state["visits"][visit_id]
        guest = self.a.service._state["visits"][visit_id]
        self.assertFalse(host["director_opened"])
        await self.b.service._advance(visit_id)
        self.assertTrue(host["director_opened"])
        self.assertTrue(guest["director_opened"])
        self.assertEqual(host["log"], guest["log"])
        self.assertEqual(calls, ["opening"])
        self.assertTrue(any(row["kind"] == "event" and "纸狼" in row["text"] for row in guest["log"]))
        self.assertFalse(any("不属于" in row["text"] or "替两个人" in row["text"] for row in guest["log"]))
        await self.a.service._advance(visit_id)
        self.advance(2.1)
        await self.b.service.tick()
        self.assertEqual(calls, ["opening", "turn"])
        self.assertEqual(host["next_actor"], host["guest_id"])
        self.assertTrue(host["shared_activity"]["done"])
        self.assertEqual(host["log"], guest["log"])
        self.assertEqual(set(host["shared_activity"]["milestones"][-1]["actions"]),
                         {host["host_id"], host["guest_id"]})
        self.a.llm.default_reply = '{"say":"那颗牙给你留着，我要回去了。","leave":true}'
        await self.a.service._advance(visit_id)
        self.assertEqual(host["status"], "completed")
        await self.b.service._notify_end(visit_id)
        self.assertEqual(calls, ["opening", "turn", "edition"])
        self.assertEqual(guest["theater_edition"], host["theater_edition"])
        self.assertEqual(host["theater_edition"]["title"], "纸狼的牙")

    async def test_lightweight_deadline_closes_while_visit_worker_is_locked(self):
        _, host, _ = await self.start_play()
        cutoff = host["arrived_at"] + SCENE_SECONDS
        self.advance(cutoff - self.b.clock.now() + 600)
        self.assertIsNone(self.b.service.active(self.scope))
        view = await self.b.service.overview(self.scope)
        self.assertIsNone(view["active"])
        self.assertEqual(view["visits"][0]["progress"]["kind"], "closing_wait")
        async with self.b.service._tick_lock:
            await asyncio.wait_for(self.b.service.close_due_scenes(), timeout=3)
        self.assertEqual(host["status"], "completed")
        self.assertEqual(host["ended_at"], cutoff)
        self.assertIn("end_pending", host)

    async def test_director_response_after_close_does_not_add_scene_fact(self):
        visit_id, host, _ = await self.start_play()
        host.update(director_version=1, director_opened=False)
        entered, release = asyncio.Event(), asyncio.Event()

        async def director(_scope, _stage, _snapshot):
            entered.set()
            await release.wait()
            return {"event": "一只迟到的纸鸟飞进来。"}

        self.b.port.direct_scene = director
        directing = asyncio.create_task(self.b.service._direct_visit(visit_id))
        try:
            await asyncio.wait_for(entered.wait(), timeout=3)
            cutoff = host["arrived_at"] + SCENE_SECONDS
            self.advance(cutoff - self.b.clock.now() + 1)
            await self.b.service.close_due_scenes()
        finally:
            release.set()
            self.assertFalse(await directing)
        self.assertEqual(host["status"], "completed")
        self.assertFalse(any("迟到的纸鸟" in row["text"] for row in host["log"]))
