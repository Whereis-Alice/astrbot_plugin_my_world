"""Compact scenes keep separate signed choices and release ordinary world time."""
from __future__ import annotations

from dataclasses import replace
import asyncio
import copy
import json
import unittest

from core.background_budget import record_background_admission
from core.visits.protocol import clean_decision
from core.visits.snapshots import validate_snapshot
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
        conversation = {**host, "theater_direction": {"opening": "你小时候见到过什么样的兔子？"}}
        self.assertEqual(theater_context(conversation, self.b.clock.now())["phase"], "playing")
        undirected_conversation = {**host, "director_version": 1, "director_opened": True}
        self.assertEqual(theater_context(undirected_conversation, self.b.clock.now())["phase"], "playing")
        agreed = {**conversation, "outing": {**host["outing"], "return_agreed": True}}
        self.assertLessEqual(theater_context(agreed, self.b.clock.now())["remaining_seconds"], 360)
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

    async def test_pre_arrival_legacy_scene_offer_fits_the_short_scene_clock(self):
        self.a.llm.replies = ['{"accept":true,"say":"可以来看看你的盒子吗？"}']
        self.b.llm.replies = ['{"accept":true,"say":"来吧。","scene":{"place":"书房","activity":"试开谜题盒"}}']
        pending = await self.a.service.invite(self.scope, self.peer_id, manual=True)
        visit_id = pending["id"]
        await self.b.service._advance(visit_id)
        host = self.b.service._state["visits"][visit_id]
        self.assertEqual(host["status"], "active")
        self.assertEqual(host["outing_offer"]["minutes"], 5)
        self.assertNotIn("outing", host)

    async def test_old_neighbor_falls_back_to_old_visit_without_new_runtime(self):
        self.b.service.config = replace(self.b.service.config, theater_enabled=False)
        self.a.llm.replies = ['{"accept":true,"say":"来坐坐。"}']
        self.b.llm.replies = ['{"accept":true,"say":"好。"}']
        pending = await self.a.service.invite(self.scope, self.peer_id, manual=True)
        for world in (self.a, self.b):
            record = world.service._state["visits"][pending["id"]]
            self.assertNotIn("theater_version", record)

    async def test_two_independent_topics_make_a_scene_without_timed_actions(self):
        directions = []
        observed = "票根折进去的一角写着明晚放映。"

        async def director(_scope, stage, snapshot):
            self.assertNotEqual(stage, "opening")
            if stage == "turn":
                directions.append(snapshot["_director_reason"])
                ticket = next(row for row in reversed(snapshot["log"]) if "票根" in row["text"])
                return {"event": observed, "basis_seq": ticket["seq"],
                        "direction": "聊聊总把机会留到明天的人会错过什么。",
                        "say": "这不是角色说的话。"}
            return {}

        self.a.port.direct_scene = self.b.port.direct_scene = director
        self.a.llm.replies = ['{"accept":true,"say":"我把结局改了，来给你看看。"}']
        self.b.llm.replies = ['{"accept":true,"say":"好，今天我也丢了一张电影票。"}']
        pending = await self.a.service.invite(self.scope, self.peer_id, manual=True)
        visit_id = pending["id"]
        await self.b.service._advance(visit_id)
        await self.a.service._advance(visit_id)
        self.advance(self.cfg.poll_seconds + 1)
        await self.b.service._advance(visit_id)
        host, guest = [world.service._state["visits"][visit_id] for world in (self.b, self.a)]
        self.assertTrue(host["director_opened"])
        self.assertTrue(guest["director_opened"])
        self.assertEqual(directions, [])
        lines = ["她回头了，然后拿爆米花砸了他。原稿里她可是回来道歉的。",
                 "我还挺喜欢原稿。爆米花多贵啊。我那张票根就在这个口袋里。",
                 "那她可以把票举起来，叫他还钱。",
                 "你先帮我看一眼，字印得跟蚂蚁似的。",
                 "这张票怎么还折了个角？",
                 "倒是能去。是明晚！我昨天在门口白排了半小时。",
                 "一张票？那你先进去替我看看爆米花卖多少钱。"]
        for index, line in enumerate(lines):
            world = self.a if index % 2 == 0 else self.b
            world.llm.default_reply = json.dumps({"say": line}, ensure_ascii=False)
            self.advance(self.cfg.poll_seconds + 1)
            await world.service._advance(visit_id)
        self.assertEqual(directions, ["conversation"])
        self.assertNotIn("theater_direction", guest)
        self.assertEqual(host["log"], guest["log"])
        self.assertEqual([r["text"] for r in host["log"] if r["kind"] == "say"][1:], lines)
        event = next(row for row in host["log"] if row.get("basis_seq"))
        self.assertEqual(event["text"], observed)
        self.assertEqual(host["log"][event["basis_seq"] - 1]["text"], lines[1])
        self.assertEqual(host["log"][event["seq"]]["text"], lines[5])
        self.assertFalse(any("这不是角色说的话" in row["text"] for row in host["log"]))
        self.assertNotIn("outing", host)
        self.assertNotIn("shared_activity", host)
        forged = self.b.service._wire(host)
        forged["log"][event["seq"] - 1]["basis_seq"] = event["seq"]
        with self.assertRaises(ValueError):
            validate_snapshot(guest, forged, now=self.b.clock.now())
        self.b.llm.default_reply = '{"say":"给她留单座，要靠过道的。","leave":true}'
        self.advance(self.cfg.poll_seconds + 1)
        await self.b.service._advance(visit_id)
        self.assertEqual(host["status"], "completed")
        self.assertEqual(host["log"][-1]["text"], "给她留单座，要靠过道的。")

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
                    "event": "两张纸并排靠好，铅笔夹在中间。",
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
        self.b.service._state["visits"][visit_id]["director_opened"] = False  # Legacy host.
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
        self.assertFalse(host["shared_activity"]["done"])
        self.assertEqual(theater_context(host, self.b.clock.now())["phase"], "playing")
        self.assertEqual(host["log"], guest["log"])
        self.assertFalse(any("铅笔夹在中间" in row["text"] for row in guest["log"]))
        self.assertEqual(set(host["shared_activity"]["milestones"][-1]["actions"]),
                         {host["host_id"], host["guest_id"]})
        self.a.llm.default_reply = '{"say":"那颗牙给你留着，我要回去了。","leave":true}'
        await self.a.service._advance(visit_id)
        self.assertEqual(host["status"], "completed")
        await self.b.service._notify_end(visit_id)
        task = self.b.service._edition_tasks.get(visit_id)
        if task:
            await task
        await self.b.service._notify_end(visit_id)
        self.assertEqual(calls, ["opening", "turn", "edition"])
        self.assertEqual(guest["theater_edition"], host["theater_edition"])
        self.assertEqual(host["theater_edition"]["title"], "纸狼的牙")

    async def test_theater_turns_in_one_room_publish_signed_actions_and_a_reply_to_guest_leave(self):
        stages = []

        async def director(_scope, stage, snapshot):
            if stage == "opening":
                return {"event": "插排歪在椅脚旁，细线绕在杯柄上。"}
            if stage == "edition":
                return {}
            self.assertTrue(snapshot["_director_in_place"])
            self.assertFalse(snapshot["_director_may_finish"])
            stages.append(snapshot["_director_ready"])
            if len(stages) == 1:
                return {"summary": "抬起插排后细线松开，露出还没拆的布丁。", "done": True,
                        "action_ids": [actions["id"] for actions in snapshot["_director_ready"]]}
            return {"summary": "布丁到了桌子中央，撕开的盖子朝向两边的杯子。",
                    "action_ids": [action["id"] for action in snapshot["_director_ready"]]}

        self.a.port.direct_scene = self.b.port.direct_scene = director
        self.a.llm.replies = ['{"accept":true,"say":"我带布丁过来。"}']
        self.b.llm.replies = ['{"accept":true,"say":"好，杯子还摆在桌边。"}']
        pending = await self.a.service.invite(self.scope, self.peer_id, manual=True)
        visit_id = pending["id"]
        self.b.service._state["visits"][visit_id]["director_opened"] = False  # Legacy host.
        await self.b.service._advance(visit_id)
        await self.a.service._advance(visit_id)
        self.advance(self.cfg.poll_seconds + 1)
        await self.b.service._advance(visit_id)
        host, guest = [world.service._state["visits"][visit_id] for world in (self.b, self.a)]
        self.a.llm.default_reply = '{"action":"从地上抬起插排","say":"先别碰杯子。"}'
        await self.a.service._advance(visit_id)
        self.advance(self.cfg.poll_seconds + 1)
        await self.b.service._advance(visit_id)
        self.assertEqual(guest["log"], host["log"])
        self.assertEqual(host["log"][-1]["kind"], "result")
        choice = host["log"][-1]["action_seqs"][0]
        self.assertEqual(host["log"][choice - 1]["text"], "从地上抬起插排")
        self.assertEqual(host["log"][choice - 1]["actor_id"], host["guest_id"])
        self.assertNotIn("theater_done", host["log"][-1])
        self.assertEqual(host["next_actor"], host["host_id"])
        forged = self.b.service._wire(host)
        forged["log"][-1]["action_seqs"] = [1]
        with self.assertRaises(ValueError):
            validate_snapshot(guest, forged, now=self.b.clock.now())
        self.b.llm.default_reply = '{"say":"茶先不管，猫爪给你。"}'
        await self.b.service._advance(visit_id)
        self.assertEqual(guest["log"], host["log"])
        self.assertEqual(host["log"][-1]["text"], "茶先不管，猫爪给你。")
        self.a.llm.default_reply = '{"action":"把布丁往桌子中间挪，撕开盖子","say":"谁说我不分。"}'
        self.advance(self.cfg.poll_seconds + 1)
        await self.a.service._advance(visit_id)
        self.advance(self.cfg.poll_seconds + 1)
        await self.b.service._advance(visit_id)
        self.assertEqual(len(stages), 2)
        self.assertEqual(host["log"][-1]["text"], "布丁到了桌子中央，撕开的盖子朝向两边的杯子。")
        self.assertEqual(guest["log"], host["log"])
        self.b.llm.default_reply = '{"say":"你分吧。先说好，我要有猫爪尖的那半。"}'
        await self.b.service._advance(visit_id)
        self.a.llm.default_reply = '{"say":"剩下这只猫爪归你，我走啦。","leave":true}'
        self.advance(self.cfg.poll_seconds + 1)
        await self.a.service._advance(visit_id)
        self.assertEqual(host["status"], "completed")
        self.assertEqual(host["departure"]["state"], "pending")
        self.b.llm.default_reply = '{"say":"下次插排给你留在桌上。"}'
        await self.b.service._notify_end(visit_id)
        task = self.b.service._departure_tasks.get(visit_id)
        if task:
            await task
            await self.b.service._notify_end(visit_id)
        self.assertEqual(guest["log"], host["log"])
        self.assertEqual(host["log"][-1]["text"], "下次插排给你留在桌上。")
        self.assertEqual(host["log"][-1]["actor_id"], host["host_id"])
        quoted = "剩下这只猫爪归你，我走啦。"
        self.assertEqual(sum(row["text"] == quoted for row in host["log"]), 1)
        self.assertEqual(json.loads(self.b.llm.calls[-1]["prompt"])["departure_context"]["friend_farewell"], quoted)

    async def test_giving_the_edition_its_own_delivery_does_not_wait_for_the_editor(self):
        visit_id, host, guest = await self.start_play()
        service = self.b.service
        editor_started, finish_edit = asyncio.Event(), asyncio.Event()
        first_sent, finish_send = asyncio.Event(), asyncio.Event()
        original = service.transport.request

        async def editor(_scope, stage, snapshot):
            self.assertEqual(stage, "edition")
            editor_started.set()
            await finish_edit.wait()
            return {"title": "纸狼的牙", "rows": [1, 2, 3]}

        outgoing = []

        async def request(url, packet):
            outgoing.append(copy.deepcopy(packet))
            if len(outgoing) == 1:
                first_sent.set()
                await finish_send.wait()
            return await original(url, packet)

        service.transport.request = request
        self.b.port.direct_scene = editor
        for visit in (host, guest):
            visit.update(director_version=1, director_opened=True)
        async with service._lock:
            await service._finish(host, "completed")
        closing = asyncio.create_task(service._notify_end(visit_id))
        try:
            await asyncio.wait_for(first_sent.wait(), 2)
            await asyncio.wait_for(editor_started.wait(), 2)
            self.assertIsNone(service.active(self.scope))
            self.assertNotIn("theater_edition", outgoing[0]["payload"]["visit"])
            finish_edit.set()
            await service._edition_tasks[visit_id]
            self.assertEqual(host["outbox"], outgoing[0])
            finish_send.set()
            await asyncio.wait_for(closing, 2)
        finally:
            closing.cancel()
            await asyncio.gather(closing, return_exceptions=True)
        self.assertEqual(guest["status"], "completed")
        self.assertEqual(host["theater_edition"], guest["theater_edition"])
        self.assertNotIn("theater_edition_delivery", host)
        self.assertNotIn("edition_outbox", host)
        self.assertEqual(len(outgoing), 2)
        self.assertTrue(outgoing[1]["payload"]["edition_only"])
        self.assertNotEqual(outgoing[0]["message_id"], outgoing[1]["message_id"])

    async def test_old_attempt_flag_is_respected_and_shutdown_joins_the_editor(self):
        visit_id, host, _ = await self.start_play()
        service = self.b.service
        started, stopped = asyncio.Event(), asyncio.Event()

        async def editor(*_):
            started.set()
            try:
                await asyncio.Future()
            finally:
                stopped.set()

        self.b.port.direct_scene = editor
        host.update(director_version=1, director_opened=True, theater_edition_attempted=True)
        async with service._lock:
            await service._finish(host, "completed", notify=False)
        await service._start_theater_edition(visit_id)
        self.assertFalse(service._edition_tasks)
        host.pop("theater_edition_attempted")
        await service._start_theater_edition(visit_id)
        await asyncio.wait_for(started.wait(), 2)
        await service.close()
        self.assertTrue(stopped.is_set())
        self.assertFalse(service._edition_tasks)
        self.assertTrue(host["theater_edition_attempted"])
        self.assertNotIn("theater_edition", host)

    async def test_edition_can_retry_one_unsent_budget_deferral(self):
        visit_id, host, _ = await self.start_play()
        service = self.b.service
        calls = []

        async def editor(*_):
            calls.append(self.b.clock.now())
            record_background_admission(deferred=True)
            return {}

        self.b.port.direct_scene = editor
        host.update(director_version=1, director_opened=True)
        async with service._lock:
            await service._finish(host, "completed", notify=False)
        await service._start_theater_edition(visit_id)
        await service._edition_tasks[visit_id]
        self.assertFalse(host.get("theater_edition_attempted"))
        await service._start_theater_edition(visit_id)
        self.assertEqual(len(calls), 1)
        self.advance(16)
        await service._start_theater_edition(visit_id)
        await service._edition_tasks[visit_id]
        self.advance(16)
        await service._start_theater_edition(visit_id)
        self.assertEqual(len(calls), 2)
        self.assertTrue(host["theater_edition_attempted"])

    async def test_director_can_address_a_stall_after_earlier_progress(self):
        visit_id, host, _ = await self.start_play()
        service = self.b.service
        host.pop("shared_activity", None)
        host.update(director_version=1, director_opened=True, next_actor=host["host_id"])
        h, g = host["host_id"], host["guest_id"]
        service._append(host, h, "milestone", "纸兔子已经折成了。")
        host["turns"] = {h: 2, g: 3}
        self.assertEqual(service._director_turn_reason(host, self.b.clock.now()), "")
        for actor, words in ((g, "就这样吧。"), (h, "就这样。"), (g, "先放这儿。")):
            self.advance(1)
            service._append(host, actor, "say", words)
        reasons = []

        async def director(_scope, stage, snapshot):
            self.assertEqual(stage, "turn")
            reasons.append(snapshot["_director_reason"])
            basis = snapshot["log"][-1]["seq"] if len(reasons) == 1 else next(
                row["seq"] for row in snapshot["log"] if row["text"] == "纸兔子已经折成了。")
            return {"basis_seq": basis,
                    "event": "纸兔子，已经折成了！" if len(reasons) == 1 else "纸兔子的耳朵把眼睛弹开了。"}

        self.b.port.direct_scene = director
        self.assertFalse(await service._direct_visit(visit_id))
        self.assertEqual(host["next_actor"], h)
        self.assertFalse(await service._direct_visit(visit_id))
        self.assertEqual(reasons, ["conversation"])
        host["turns"] = {h: 3, g: 4}
        self.assertFalse(await service._direct_visit(visit_id))  # Silent turns add no public beat.
        for actor, words in ((h, "还有别的么？"), (g, "你先说吧。")):
            self.advance(1)
            service._append(host, actor, "say", words)
        self.assertTrue(await service._direct_visit(visit_id))
        self.assertEqual(reasons, ["conversation", "stalled"])
        self.assertEqual(host["next_actor"], h)
        self.assertEqual(host["log"][-1]["text"], "纸兔子的耳朵把眼睛弹开了。")
        host["next_actor"] = h
        self.assertEqual(service._director_turn_reason(host, self.b.clock.now()), "")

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
        self.assertEqual(host["status"], "interrupted")
        self.assertEqual(host["end_reason"], "到点时还没接上话，只保留这段开场")
        self.assertFalse(any("迟到的纸鸟" in row["text"] for row in host["log"]))
