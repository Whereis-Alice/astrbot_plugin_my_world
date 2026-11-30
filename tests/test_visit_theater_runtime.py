"""Compact scenes keep separate signed choices and release ordinary world time."""
from __future__ import annotations

from dataclasses import replace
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
