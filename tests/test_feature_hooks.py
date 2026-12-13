"""Disabled modules cannot intercept native chat or mutate data through stale tools."""
import tempfile
import types
import unittest
import json
from dataclasses import replace
from unittest.mock import AsyncMock, Mock, patch

from tests.test_dialogue_inject import MODULE, Event, Request


SID = "aiocqhttp:GroupMessage:feature-hooks"


class FeatureHooksTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.env = patch.dict("os.environ", {"MY_WORLD_DATA_DIR": self.directory.name})
        self.env.start()
        self.addCleanup(self.env.stop)
        self.plugin = MODULE.MyWorldPlugin(MODULE.Context(), MODULE.AstrBotConfig({
            "enabled": True, "features": {"preset": "core_only"},
        }))
        self.plugin.store.add_session(SID, session_type="group", platform="aiocqhttp")
        self.plugin.engine.reload_config()
        self.addAsyncCleanup(self.plugin.terminate)

    async def test_core_only_starts_no_background_clock_or_visit_listener(self):
        self.plugin.visits.start = AsyncMock()
        await self.plugin.initialize()
        self.assertIsNotNone(self.plugin._tick_task)
        self.plugin.visits.start.assert_not_awaited()

    async def test_core_only_keeps_host_persona_tools_and_skips_world_reply(self):
        self.plugin.engine.handle_reply = AsyncMock(side_effect=AssertionError("world reply executed"))
        self.plugin.engine.sleep_gate = AsyncMock(side_effect=AssertionError("sleep gate executed"))
        event = Event("你好", session=SID)
        req = Request("你好", "HOST_PERSONA_AND_OTHER_RULES")
        tools = req.func_tool
        await self.plugin.on_any_message(event)
        await self.plugin.on_sleep_guard(event)
        await self.plugin.on_llm_request(event, req)
        self.assertEqual(req.system_prompt, "HOST_PERSONA_AND_OTHER_RULES")
        self.assertIs(req.func_tool, tools)
        self.assertFalse(event.is_stopped())
        self.assertTrue(event.get_extra(MODULE.MW_TURN_EXTRA)["scene_snapshot"]["compact"])
        self.plugin.engine.handle_reply.assert_not_awaited()
        self.plugin.engine.sleep_gate.assert_not_awaited()
        person = self.plugin.engine.profiles.profile(SID, "42")
        self.assertEqual(person["message_count"], 1)

    async def test_disabled_plugin_or_unregistered_session_does_not_extract(self):
        queue = self.plugin.profile_weaver_service.extraction_queue
        queue.schedule = Mock()
        response = types.SimpleNamespace(role="assistant", completion_text="你好")
        with patch.object(MODULE, "observe_native_response", AsyncMock()) as observe:
            self.plugin.enabled = False
            await self.plugin.on_llm_response(Event("你好", session=SID), response)
            self.plugin.enabled = True
            await self.plugin.on_llm_response(Event("你好", session=SID + "-other"), response)
            observe.assert_not_awaited()
        queue.schedule.assert_not_called()

    async def test_disabled_schedule_tool_cannot_write_even_if_still_callable(self):
        self.plugin.engine.schedule_add = AsyncMock()
        result = await self.plugin.tool_schedule_add(Event("添加日程", session=SID), "07:30", "say")
        self.assertIn("关闭", result)
        self.plugin.engine.schedule_add.assert_not_awaited()

    async def test_editor_world_preserves_configured_actions_when_runtime_disabled(self):
        from core.models import parse_world
        original = self.plugin.store.raw_world()
        parsed, _ = parse_world(original)
        payload = self.plugin._world_payload()
        self.assertEqual({item["id"]: item.get("enabled", True) for item in payload["actions"]},
                         {item.id: item.enabled for item in parsed.actions})
        self.assertEqual(self.plugin.store.raw_world(), original)
        self.assertTrue(any(action.enabled for action in self.plugin.engine._scoped_runtime()["configured_world"].actions))
        self.assertFalse(any(action.enabled for action in self.plugin.engine.world.actions))

    async def test_core_only_native_request_keeps_real_evidence_for_relationship_reflection(self):
        text = "我帮你修好了你珍惜的旧茶杯"
        event = Event(text, session=SID)
        await self.plugin.on_any_message(event)
        await self.plugin.on_llm_request(event, Request(text, "host persona"))
        turn = event.get_extra(MODULE.MW_TURN_EXTRA)
        entry = event.get_extra("my_world_compact_entry")
        self.assertIsNotNone(entry)
        self.assertEqual(entry["user_id"], "42")
        self.assertEqual(entry["origin"], SID)
        sources = self.plugin.engine.interaction_sources(SID, "42", text, turn["interaction_entries"])
        self.assertTrue(sources)
        source = sources[0]
        self.assertEqual(source["text"], text)
        self.plugin.engine._ask_judge = AsyncMock(return_value=json.dumps({
            "reasoning": {"inner": "他替我修好茶杯，我觉得很温暖。"},
            "interaction": {"kind": "support", "source_id": source["id"],
                            "quote": text, "reason": "实际帮她修好了珍惜的茶杯"},
            "addressing": "me",
        }, ensure_ascii=False))
        before = self.plugin.engine.profiles.profile(SID, "42")["affinity"]
        result = await self.plugin.engine.reflect_turn(SID, user_id="42", user_name=turn["user_name"],
            user_text=text, reply_text="谢谢你", interaction_entries=turn["interaction_entries"],
            scene_snapshot=turn["scene_snapshot"])
        self.assertTrue(result["compact"])
        self.assertGreater(result["affinity_delta"], 0)
        self.assertGreater(self.plugin.engine.profiles.profile(SID, "42")["affinity"], before)

    async def test_compact_native_request_cannot_update_disabled_relationships(self):
        self.plugin.features = replace(self.plugin.features, relationships=False)
        self.plugin.engine.features = self.plugin.features
        self.plugin.engine.reload_config()
        text = "我替你修好了旧茶杯"
        event = Event(text, session=SID)
        await self.plugin.on_any_message(event)
        await self.plugin.on_llm_request(event, Request(text, "host persona"))
        turn = event.get_extra(MODULE.MW_TURN_EXTRA)
        sources = self.plugin.engine.interaction_sources(SID, "42", text, turn["interaction_entries"])
        self.assertTrue(sources)
        self.plugin.engine._ask_judge = AsyncMock(return_value=json.dumps({
            "reasoning": {"inner": "我很感谢他。"},
            "interaction": {"kind": "support", "source_id": sources[0]["id"],
                            "quote": text, "reason": "实际帮忙"}, "addressing": "me",
        }, ensure_ascii=False))
        before = self.plugin.engine.profiles.profile(SID, "42")["affinity"]
        result = await self.plugin.engine.reflect_turn(SID, user_id="42", user_name=turn["user_name"],
            user_text=text, reply_text="谢谢你", interaction_entries=turn["interaction_entries"])
        self.assertEqual(result["affinity_delta"], 0)
        self.assertEqual(self.plugin.engine.profiles.profile(SID, "42")["affinity"], before)
