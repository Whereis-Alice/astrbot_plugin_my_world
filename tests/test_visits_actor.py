"""Real life engine, SQLite receipts and providers at the visit adapter seam."""
from __future__ import annotations

import asyncio
import copy
import importlib
import json
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import AsyncMock, patch

from core.model_calls import model_context
from core.ports import LLMReply
from core.visit_presence import active_visit
from core.visits.decisions import VisitDecisionError
from tests import test_engine as fixture


# Import this adapter without importing the AstrBot entrypoint. Share the actual
# core modules so task-local budget attribution is the production attribution.
package = types.ModuleType("visit_adapter_fixture")
package.__path__ = [str(Path(__file__).resolve().parents[1])]
sys.modules[package.__name__] = package
sys.modules[package.__name__ + ".core"] = importlib.import_module("core")
for module_name in ("background_budget", "json_actions", "memory", "model_calls", "state", "visit_presence", "visits.decisions"):
    sys.modules[package.__name__ + ".core." + module_name] = importlib.import_module("core." + module_name)
VisitActorPort = importlib.import_module(package.__name__ + ".adapters.visits").VisitActorPort


class VisitActorTests(unittest.IsolatedAsyncioTestCase):
    node_id = "study"

    async def asyncSetUp(self):
        await fixture.EngineTestCase.asyncSetUp(self)
        self.plugin = types.SimpleNamespace(engine=self.engine, enabled=True, retired=False)
        self.active = None
        self.engine.visits = types.SimpleNamespace(config=types.SimpleNamespace(max_output_tokens=240),
                                                 active=lambda scope: self.active)
        self.port = VisitActorPort(self.plugin)
        async with self.engine.session_state(fixture.SESSION) as state:
            state.state = "idle"
            state.energy = .8
            state.current_action = None
            state.current_plan = None
            state.recent_chat = []
            state.life_updated_at = self.clock.now()
        self.llm.replies = []
        self.llm.default_reply = '{"accept":true,"say":"带点心去看看她。","thought":"有些期待"}'
        self.local = await self.port.describe(fixture.SESSION)
        self.visit = {"id": "visit-one", "scope": fixture.SESSION, "role": "guest", "status": "active",
                      "local": self.local, "remote": {"id": "instance-b:actor-b", "name": "另一个她", "world": "港湾"},
                      "scene": {"place": "窗边", "activity": "一起下棋", "event": ""},
                      "reason": "想一起解昨天的谜题", "arrived_at": self.clock.now(),
                      "log": [{"seq": 1, "actor_id": "actor-b", "kind": "say", "text": "棋盘已经摆好了"}]}

    async def test_public_card_has_stable_identity_without_private_materials(self):
        first = await self.port.describe(fixture.SESSION)
        second = await VisitActorPort(self.plugin).describe(fixture.SESSION)
        self.assertEqual(first["actor_id"], second["actor_id"])
        self.assertNotIn(self.persona.text, json.dumps(first, ensure_ascii=False))
        self.persona.text = "换了另一个人格"
        third = await self.port.describe(fixture.SESSION)
        self.assertEqual(first["actor_id"], third["actor_id"])
        self.assertNotEqual(first["persona_key"], third["persona_key"])

    async def test_theater_keeps_current_facts_without_looking_up_prior_dialogue(self):
        self.port._past_visits = AsyncMock(side_effect=AssertionError("old visits should not seed theater"))
        staged = {**self.visit, "theater_version": 1, "outing_version": 1}
        for phase in ("propose", "receive", "turn"):
            await self.port.decide(fixture.SESSION, phase, staged)
            materials = json.loads(self.llm.calls[-1]["prompt"])
            self.assertNotIn("previous_visits", materials)
            self.assertNotIn("shared_recollection", materials)
        self.port._past_visits.assert_not_awaited()
        self.assertNotIn("reason", materials)
        self.assertEqual(materials["confirmed_log"][0]["text"], "棋盘已经摆好了")
        self.assertEqual(materials["scene_rhythm"]["phase"], "opening")

    async def test_each_actor_can_bring_own_life_into_dialogue_without_writing_an_action(self):
        key = self.local["persona_key"]
        now = self.clock.now()
        own, friend = "local:" + self.local["actor_id"], self.visit["remote"]["id"]
        async with self.engine.session_state(fixture.SESSION) as state:
            event = {"persona_key": key, "title": "石缝里的玻璃鸟", "mode": "real", "updated_at": now - 60,
                     "root": {"source": "llm", "kind": "solo", "hook": "捡到一只只有一边翅膀的玻璃鸟。"},
                     "steps": [{"result": "举到窗前才发现翅膀的影子是一片树叶。"}]}
            project = {"text": "试改海边的故事", "persona_key": key, "kind": "project", "status": "working",
                       "stage_notes": [{"scope": "simulation", "at": now - 40, "content": "写了两个结尾，喜欢那个最后没告别的。",
                                       "next_focus": "试试换成猫讲述。"}]}
            state.event_threads = [event, {**event, "persona_key": "different", "title": "别人的经历"},
                                   {**event, "title": "私人投递的背景", "root": {**event["root"], "source": "user"}}]
            state.life_matters = [project, {**project, "text": "私下对真人的承诺", "who": "private_user",
                                            "stage_notes": [{"scope": "simulation", "at": now - 30, "content": "约好的私事"}]}]
        past = {**self.visit, "id": "earlier-visit", "status": "completed", "guest_id": own, "host_id": friend,
                "private": {"reflection": "唯我知道的感受"},
                "log": [{"seq": 1, "kind": "say", "actor_id": own, "text": "下次给你看没写完的结尾。"}]}
        await self.port.remember(fixture.SESSION, past)
        self.llm.default_reply = '{"say":"你也有过给故事留一个没说出来的结尾吗？"}'
        staged = {**self.visit, "theater_version": 1, "outing_version": 1, "manual": True,
                  "guest_id": own, "host_id": friend,
                  "theater_direction": {"opening": "假如结尾只有一个角色记得，会怎样？", "private": "导演隐藏的字"},
                  "log": [{"seq": 1, "kind": "say", "actor_id": friend, "text": "我觉得那一段不该让她转身。"}]}
        staged["log"] += [{"seq": i + 2, "kind": "action_plan", "actor_id": friend, "text": f"走动{i}"} for i in range(14)]
        with patch.object(sys.modules[VisitActorPort.__module__], "local_chat_experiences", new=AsyncMock(
                return_value={"notes": [{"kind": "read", "text": "群友私下说的原话"}]})):
            result = await self.port.decide(fixture.SESSION, "turn", staged)
        self.assertTrue(result["say"])
        self.assertFalse(result["action"] or result["action_step"] or result["outing"])
        args = self.llm.calls[-1]
        materials = json.loads(args["prompt"])
        self.assertIn("话题", args["system_prompt"])
        self.assertIn("单独写say就是完整选择", args["system_prompt"])
        self.assertEqual(materials["own_life"]["experiences"][0]["title"], event["title"])
        self.assertEqual(materials["own_life"]["projects"][0]["then_next_idea"], "试试换成猫讲述。")
        self.assertEqual(materials["local_chat_experiences"], {"recent_local_contact": True})
        self.assertNotIn("story_direction", materials)
        self.assertNotIn("shared_recollection", materials)
        self.assertIn("我觉得那一段不该让她转身。", [row["text"] for row in materials["confirmed_log"]])
        for text in ("别人的经历", "私人投递的背景", "私下对真人的承诺", "约好的私事", "唯我知道的感受", "导演隐藏的字",
                     "群友私下说的原话", "下次给你看没写完的结尾。", "假如结尾只有一个角色记得，会怎样？"):
            self.assertNotIn(text, args["prompt"])

        # Once both have started talking, keep the onstage exchange in view.
        later = {**staged, "turns": {own: 2, friend: 2},
                 "theater_direction": {"opening": "最开始的提示", "pivot": "门外响起三下敲门声"}}
        await self.port.decide(fixture.SESSION, "turn", later)
        materials = json.loads(self.llm.calls[-1]["prompt"])
        self.assertNotIn("own_life", materials)
        self.assertNotIn("story_direction", materials)
        self.assertIn("我觉得那一段不该让她转身。", [row["text"] for row in materials["confirmed_log"]])

    async def test_director_uses_creator_and_does_not_get_either_personas_private_material(self):
        creator = types.SimpleNamespace(generate=AsyncMock(return_value=LLMReply(
            ok=True, text='{"event":"棋盘上少了一颗黑棋。","say":"替她开口"}')))
        self.engine.creator_llm = creator
        host = {**self.visit, "role": "host", "manual": True, "private": {"thought": "绝密心事"}}
        self.assertEqual(await self.port.direct_scene(fixture.SESSION, "opening", self.visit), {})
        self.assertEqual(await self.port.direct_scene(fixture.SESSION, "opening", host), {"event": "棋盘上少了一颗黑棋。"})
        creator.generate.assert_awaited_once()
        args = creator.generate.await_args.kwargs
        self.assertNotIn(self.persona.text, args["system_prompt"])
        self.assertNotIn("绝密心事", args["prompt"])
        self.assertIn("棋盘已经摆好了", args["prompt"])
        self.assertFalse(self.llm.calls)

    async def test_theater_closing_retains_the_invitation_and_first_event_after_the_log_window_moves(self):
        self.llm.default_reply = '{"say":"先别把扭蛋收起来。"}'
        staged = {**self.visit, "theater_version": 1, "outing_version": 1, "manual": True,
                  "arrived_at": self.clock.now() - 26 * 60,
                  "host_id": "instance-b:actor-b", "guest_id": "local:" + self.local["actor_id"]}
        friend, own = staged["host_id"], staged["guest_id"]
        script = [(own, "invitation", "我找到一枚旧游戏币。"),
                  (friend, "event", "扭蛋机只剩最后一颗。"),
                  (friend, "milestone", "扭蛋滚出来，里面是一片百里香。"),
                  (friend, "event", "空壳在桌边晃了一下。")]
        script.extend((own if turn % 2 else friend, "say", f"第{turn}句原话") for turn in range(14))
        staged["log"] = [{"actor_id": actor, "kind": kind, "text": words}
                         for actor, kind, words in script]
        await self.port.decide(fixture.SESSION, "turn", staged)
        args = self.llm.calls[-1]
        materials = json.loads(args["prompt"])
        self.assertEqual(materials["scene_rhythm"]["phase"], "closing")
        self.assertEqual(materials["opening"], {"invitation": script[0][2], "speaker": "self",
                                                "first_event": script[1][2]})
        self.assertEqual(materials["last_result"], script[2][2])
        confirmed = [row["text"] for row in materials["confirmed_log"]]
        self.assertIn(script[3][2], confirmed)
        self.assertNotIn(script[0][2], confirmed)

    async def test_theater_host_departure_takes_the_hosts_point_of_view(self):
        self.llm.default_reply = '{"say":"路上慢点。你落下的票根我先夹在书里。"}'
        staged = {**self.visit, "role": "host", "theater_version": 1, "manual": True,
                  "status": "completed", "ended_at": self.clock.now(),
                  "departure_context": {"friend_farewell": "我先回去啦。"}}
        result = await self.port.decide(fixture.SESSION, "departure", staged)
        args = self.llm.calls[-1]
        self.assertEqual(result["say"], "路上慢点。你落下的票根我先夹在书里。")
        self.assertEqual(json.loads(args["prompt"])["role"], "host")
        self.assertIn("role为host时你负责道别送客", args["system_prompt"])
        self.assertNotIn("你本人回家的告别", args["system_prompt"])

    async def test_theater_phone_offer_uses_a_short_default_and_shows_real_time_headroom(self):
        self.llm.default_reply = ('{"accept":true,"say":"来试试最后一枚游戏币。",'
                                  '"outing":{"place":"窗边","activity":"用旧游戏币试一次"}}')
        staged = {**self.visit, "role": "host", "theater_version": 1, "outing_version": 1,
                  "status": "offered", "arrived_at": 0, "expires_at": self.clock.now() + 900}
        result = await self.port.decide(fixture.SESSION, "receive", staged)
        self.assertEqual(result["outing"]["minutes"], 5)
        materials = json.loads(self.llm.calls[-1]["prompt"])
        self.assertEqual(materials["decision_capabilities"]["scene_available_seconds"], 900)
        self.assertEqual(self.port._parse_decision("receive", self.llm.default_reply)["outing"]["minutes"], 45)

    async def test_manual_proposal_can_follow_its_own_human_invitation(self):
        turn = {"session_id": fixture.SESSION, "started_at": self.clock.now()}
        self.engine.begin_native_turn(turn)
        self.addCleanup(self.engine.end_native_turn, turn)
        async with self.engine.session_state(fixture.SESSION) as state:
            state.recent_chat = [{"text": "去找她玩一会儿", "at": self.clock.now(), "is_self": False, "addressing": "me"}]
        public = await self.port.describe(fixture.SESSION)
        self.assertTrue(public["ready"])
        self.assertTrue(public["chat_busy"])
        value = await self.port.decide(fixture.SESSION, "propose", self.visit)
        self.assertTrue(value["accept"])
        self.assertEqual(len(self.llm.calls), 1)

    async def test_receiver_busy_with_a_person_postpones_without_model(self):
        async with self.engine.session_state(fixture.SESSION) as state:
            state.recent_chat = [{"text": "有人正在找她", "at": self.clock.now(), "is_self": False, "addressing": "me"}]
        with self.assertRaises(VisitDecisionError) as caught:
            await self.port.decide(fixture.SESSION, "receive", self.visit)
        self.assertEqual(caught.exception.category, "life_busy")
        self.assertFalse(caught.exception.request_started)
        self.assertFalse(self.llm.calls)

    async def test_nested_critical_event_prevents_travel(self):
        async with self.engine.session_state(fixture.SESSION) as state:
            state.event_threads = [{"status": "open", "root": {"critical": True}}]
        public = await self.port.describe(fixture.SESSION)
        self.assertFalse(public["ready"])
        value = await self.port.decide(fixture.SESSION, "receive", self.visit)
        self.assertFalse(value["accept"])
        self.assertFalse(self.llm.calls)

    async def test_other_peoples_group_chat_does_not_block_receiving_a_friend(self):
        async with self.engine.session_state(fixture.SESSION) as state:
            state.recent_chat = [{"text": "群友互相聊天", "at": self.clock.now(), "is_self": False, "addressing": "others"}]
        self.assertFalse((await self.port.describe(fixture.SESSION))["chat_busy"])
        self.assertTrue((await self.port.decide(fixture.SESSION, "receive", self.visit))["accept"])

    async def test_visit_uses_main_provider_and_visit_budget_inside_a_human_tool(self):
        self.engine.visits.config.daily_calls = 1
        with model_context("reply", "用户邀请", fixture.SESSION):
            value = await self.port.decide(fixture.SESSION, "propose", self.visit)
            self.assertTrue(value["accept"])
            with self.assertRaises(ValueError):
                await self.port.decide(fixture.SESSION, "turn", self.visit)
        self.assertEqual(len(self.llm.calls), 1)
        status = await self.engine._background_budget_status(purpose="world_visit", session_id=fixture.SESSION)
        self.assertEqual(status["calls"], 1)
        ordinary = await self.db.call("background_status", self.engine._today_key(self.clock.now()))
        self.assertEqual(ordinary["calls"], 0)
        self.assertEqual(self.llm.calls[0]["session_id"], fixture.SESSION)

    async def test_boolean_strings_do_not_accept_or_leave(self):
        self.llm.default_reply = '{"accept":"false","leave":"false","say":"等等"}'
        with self.assertRaises(VisitDecisionError) as error:
            await self.port.decide(fixture.SESSION, "propose", self.visit)
        self.assertEqual(error.exception.category, "format")
        with self.assertRaises(VisitDecisionError) as error:
            await self.port.decide(fixture.SESSION, "turn", self.visit)
        self.assertEqual(error.exception.category, "format")

    async def test_prompt_excludes_private_chat_and_unrelated_memories(self):
        async with self.engine.session_state(fixture.SESSION) as state:
            state.recent_chat = [{"text": "用户的秘密暗号", "is_self": False, "at": self.clock.now() - 300}]
        self.engine.memory.remember(session_id=fixture.SESSION, persona_id=self.local["persona_key"],
            node_id="study", content="私人事项的未公开密码", source="runtime")
        await self.port.decide(fixture.SESSION, "turn", self.visit)
        prompt = self.llm.calls[0]["prompt"]
        self.assertIn("棋盘已经摆好了", prompt)
        self.assertNotIn("秘密暗号", prompt)
        self.assertNotIn("未公开密码", prompt)
        self.assertFalse(self.tools.calls)

    async def test_late_result_after_persona_change_is_discarded(self):
        async def change(**kwargs):
            self.persona.text = "现在换了角色"
            return LLMReply(text='{"accept":true}', ok=True)
        self.llm.generate = change
        with self.assertRaises(VisitDecisionError) as error:
            await self.port.decide(fixture.SESSION, "propose", self.visit)
        self.assertEqual(error.exception.category, "identity")

    async def test_accepted_trip_keeps_needs_moving_and_freezes_home_action(self):
        self.engine.world.actions.append(fixture.ActionDef(id="visit_home_work", name="家里的阅读",
                                                        enabled=True, category="continuous", idle=False))
        self.active = self.visit
        async with self.engine.session_state(fixture.SESSION) as state:
            state.current_action = {"type": "visit_home_work", "duration_ticks": 20, "elapsed_ticks": 2}
            state.current_plan = {"id": "home-plan", "source": "test", "steps": [], "expires_at": self.clock.now() + 3000}
            before = state.world_time, state.energy, state.node_id
        self.clock.advance(60)
        outcome = await self.engine._tick_session(fixture.SESSION)
        after = await self.engine.load_state(fixture.SESSION)
        self.assertTrue(outcome.summary["visiting"])
        self.assertGreater(after.world_time, before[0])
        self.assertLess(after.energy, before[1])
        self.assertEqual(after.node_id, before[2])
        self.assertEqual(after.current_action["elapsed_ticks"], 2)
        self.assertEqual(after.current_plan["id"], "home-plan")
        self.assertFalse(self.llm.calls)
        self.assertIsNone(await self.engine.maybe_decide(fixture.SESSION, force=True))

    async def test_invitation_does_not_replace_home_presence(self):
        self.active = {**self.visit, "status": "offered"}
        self.assertIsNone(active_visit(self.engine, fixture.SESSION))
        notes = await self.engine.runtime_notes(fixture.SESSION)
        self.assertNotIn("world_visit", notes)
        self.active = self.visit
        notes = await self.engine.runtime_notes(fixture.SESSION)
        self.assertIn("港湾", notes["world_visit"])

    async def test_late_home_inference_cannot_commit_a_plan_after_arrival(self):
        from core.engine.life_inference import life_work
        entered, release = asyncio.Event(), asyncio.Event()

        async def delayed(**kwargs):
            entered.set()
            await release.wait()
            return LLMReply(text='{"accept":true}', ok=True)
        self.llm.generate = delayed

        @life_work()
        async def home_decision(engine):
            async with engine.session_state(fixture.SESSION) as state:
                await engine._budgeted_generate(self.llm, session_id=fixture.SESSION,
                                               system_prompt="home", prompt="plan")
                state.current_plan = {"id": "must-not-commit"}

        task = asyncio.create_task(home_decision(self.engine))
        await asyncio.wait_for(entered.wait(), 2)
        self.active = self.visit
        release.set()
        await asyncio.wait_for(task, 2)
        after = await self.engine.load_state(fixture.SESSION)
        self.assertIsNone(after.current_plan)

    async def test_memories_are_idempotent_namespaced_and_persona_filtered(self):
        completed = {**self.visit, "status": "completed", "private": {"reflection": "这次有些开心"}}
        await self.port.remember(fixture.SESSION, completed)
        await self.port.remember(fixture.SESSION, completed)
        rows = await self.db.call("query_memories", session_id=fixture.SESSION,
                                  life_persona_key=self.local["persona_key"])
        visits = [row for row in rows if row["source"] == "life_event"]
        self.assertEqual(len(visits), 1)
        self.assertEqual(visits[0]["type"], "event")
        self.assertEqual(visits[0]["related_users"], [])
        self.assertEqual(visits[0]["participants"], ["world_actor:instance-b:actor-b"])
        self.assertIn("主观", visits[0]["content"])
        other = await self.db.call("query_memories", session_id=fixture.SESSION, life_persona_key="other-persona")
        self.assertFalse([row for row in other if row["source"] == "life_event"])

    async def test_failed_invitation_is_not_a_visit_memory(self):
        for status in ("declined", "expired", "interrupted"):
            visit = {**self.visit, "status": status, "arrived_at": 0, "reason": "只是计划"}
            await self.port.remember(fixture.SESSION, visit)
        rows = await self.db.call("query_memories", session_id=fixture.SESSION)
        self.assertFalse([row for row in rows if row["source"] == "life_event"])

    def regroup_visit_owner(self, *, disable_main=False):
        self.store.add_session(fixture.OTHER_SESSION, session_type="group", platform="aiocqhttp")
        sessions = self.store.raw_sessions()
        sessions["groups"] = [{"id": "shared-life", "name": "同一份生活",
                               "sessions": [fixture.SESSION, fixture.OTHER_SESSION],
                               "main_session": fixture.SESSION if disable_main else fixture.OTHER_SESSION}]
        if disable_main:
            next(row for row in sessions["sessions"] if row["session_id"] == fixture.SESSION)["enabled"] = False
        self.store.save_sessions(sessions)
        self.engine.reload_config()
        self.assertEqual(self.engine.state_key(fixture.SESSION), fixture.OTHER_SESSION)

    async def test_participation_directory_shares_group_life_without_loading_or_inference(self):
        from unittest.mock import patch
        self.regroup_visit_owner()
        before = len(self.llm.calls)
        with patch.object(self.engine, "load_state", side_effect=AssertionError("Directory must remain read-only")):
            self.assertEqual(self.port.canonical_scope("shared-life"), fixture.OTHER_SESSION)
            self.assertEqual(self.port.canonical_scope(fixture.SESSION), fixture.OTHER_SESSION)
            self.assertEqual(self.port.canonical_scope("missing:GroupMessage:999"), "")
            self.assertEqual(self.port.lives(), [{"scope": fixture.OTHER_SESSION, "label": "同一份生活"}])
        self.assertEqual(len(self.llm.calls), before)

    async def test_disabled_group_main_can_select_its_enabled_shared_life(self):
        self.regroup_visit_owner(disable_main=True)
        self.assertEqual(self.port.canonical_scope("shared-life"), fixture.OTHER_SESSION)
        self.assertEqual(self.port.canonical_scope(fixture.SESSION), fixture.OTHER_SESSION)
        self.assertEqual(self.port.lives(), [{"scope": fixture.OTHER_SESSION, "label": "同一份生活"}])

    def confirmed_ending(self, visit):
        final = copy.deepcopy(visit)
        final["status"] = "completed"
        final["log"].append({"seq": 2, "actor_id": "actor-b", "kind": "say", "text": "最后确认的告别"})
        return final

    async def trip_memories(self, session_id):
        rows = await self.db.call("query_memories", session_id=session_id)
        return [row for row in rows if row["source"] == "life_event"
                and json.loads(row["context"])["kind"] == "world_visit"]

    async def test_late_confirmation_after_regrouping_updates_original_trip_receipt(self):
        initial = {**self.visit, "status": "interrupted", "end_reason": "等待告别确认"}
        await self.port.remember(fixture.SESSION, initial)
        self.regroup_visit_owner()
        await self.port.remember(fixture.SESSION, self.confirmed_ending(initial))
        old = await self.trip_memories(fixture.SESSION)
        new = await self.trip_memories(fixture.OTHER_SESSION)
        self.assertEqual(len(old), 1)
        self.assertEqual(json.loads(old[0]["context"])["status"], "completed")
        self.assertIn("最后确认的告别", old[0]["content"])
        self.assertFalse(new)

    async def test_delayed_first_settlement_keeps_trip_owner_when_main_is_disabled(self):
        self.regroup_visit_owner(disable_main=True)
        await self.port.remember(fixture.OTHER_SESSION, self.confirmed_ending(self.visit))
        old = await self.trip_memories(fixture.SESSION)
        new = await self.trip_memories(fixture.OTHER_SESSION)
        self.assertEqual(len(old), 1)
        self.assertEqual(old[0]["persona_id"], self.local["persona_key"])
        self.assertEqual(old[0]["node_id"], self.local["home_node"])
        self.assertFalse(new)

    async def test_regrouped_confirmation_does_not_recreate_deleted_trip_memory(self):
        initial = {**self.visit, "status": "interrupted"}
        await self.port.remember(fixture.SESSION, initial)
        rows = await self.trip_memories(fixture.SESSION)
        await self.db.call("delete_memories_by_ids", [rows[0]["id"]])
        self.regroup_visit_owner()
        await self.port.remember(fixture.SESSION, self.confirmed_ending(initial))
        for session_id in (fixture.SESSION, fixture.OTHER_SESSION):
            self.assertFalse(await self.trip_memories(session_id))

    async def test_legacy_trip_without_scope_uses_current_shared_life(self):
        self.regroup_visit_owner()
        visit = self.confirmed_ending(self.visit)
        visit.pop("scope")
        await self.port.remember(fixture.SESSION, visit)
        self.assertFalse(await self.trip_memories(fixture.SESSION))
        rows = await self.trip_memories(fixture.OTHER_SESSION)
        self.assertEqual(len(rows), 1)

    async def test_original_trip_remains_recallable_from_its_shared_life(self):
        await self.port.remember(fixture.SESSION, self.confirmed_ending(self.visit))
        self.regroup_visit_owner()
        recalled = await self.port._past_visits(fixture.OTHER_SESSION, self.local["persona_key"], self.visit["remote"])
        self.assertEqual(len(recalled), 1)
        self.assertIn("最后确认的告别", recalled[0])

    async def test_same_experience_on_two_visits_does_not_revise_the_first_trip(self):
        first = {**self.visit, "status": "completed"}
        second = {**first, "id": "visit-two"}
        await self.port.remember(fixture.SESSION, first)
        await self.port.remember(fixture.SESSION, second)
        rows = await self.db.call("query_memories", session_id=fixture.SESSION)
        visits = [row for row in rows if row["source"] == "life_event"]
        self.assertEqual(len(visits), 2)
        self.assertEqual({json.loads(row["context"])["visit_id"] for row in visits}, {"visit-one", "visit-two"})

    async def test_old_friend_memory_is_not_hidden_by_new_unrelated_life_events(self):
        await self.port.remember(fixture.SESSION, {**self.visit, "status": "completed"})
        for index in range(90):
            self.db.raw.add_memory(session_id=fixture.SESSION, persona_id=self.local["persona_key"],
                scope="group_persona", node_id="study", content=f"后来的一件无关事件{index}",
                memory_type="event", source="life_event", context=json.dumps({"persona_key": self.local["persona_key"]}))
        await self.port.decide(fixture.SESSION, "turn", self.visit)
        materials = json.loads(self.llm.calls[-1]["prompt"])
        self.assertTrue(materials["previous_visits"])
        self.assertIn("棋盘已经摆好了", materials["previous_visits"][0])

    async def test_event_resolution_uses_both_confirmed_action_plans(self):
        visit = {**self.visit, "role": "host", "scene_stage": "event_resolve",
                 "action_plans": [{"actor_id": "actor-b", "action": "找一把小勺"},
                                  {"actor_id": self.local["actor_id"], "action": "把蛋糕扶稳"}]}
        await self.port.decide(fixture.SESSION, "scene", visit)
        materials = json.loads(self.llm.calls[-1]["prompt"])
        self.assertEqual(materials["scene_stage"], "event_resolve")
        self.assertEqual(materials["action_plans"], visit["action_plans"])
        self.assertIn("不能替任何一方作新选择", self.llm.calls[-1]["system_prompt"])
