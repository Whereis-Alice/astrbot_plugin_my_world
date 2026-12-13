"""Feature switches stop work while preserving saved worlds and independent social data."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock

from core.config_store import ConfigStore
from core.db import AsyncDatabase
from core.engine import MyWorldEngine, MessageContext
from core.features import FeatureFlags
from tests.stub_ports import StubClock, StubLLM, StubMessenger, StubPersona


SID = "test:GroupMessage:100"


class FeatureFlagsTests(unittest.TestCase):
    def test_core_preset_overrides_stale_individual_switches(self):
        flags = FeatureFlags.from_mapping({"preset": "core_only", "world": True, "contacts": False})
        self.assertTrue(flags.inner_thoughts and flags.contacts and flags.relationships)
        self.assertTrue(flags.memory and flags.calendar_diary and flags.social_learning)
        self.assertFalse(flags.world or flags.actions or flags.state_values)

    def test_missing_switches_preserve_old_behavior_and_strings_are_parsed(self):
        flags = FeatureFlags.from_mapping({"world": "false", "contacts": "true"})
        self.assertFalse(flags.world)
        self.assertTrue(flags.contacts and flags.relationships)
        self.assertFalse(flags.state_values)

    def test_calendar_diary_can_run_without_world_life_or_numeric_state(self):
        values = {name: False for name in FeatureFlags.__dataclass_fields__}
        values["calendar_diary"] = True
        flags = FeatureFlags(**values)
        self.assertTrue(flags.background_enabled)
        self.assertTrue(flags.calendar_diary)
        self.assertFalse(flags.world or flags.autonomous_life or flags.state_values)


class RuntimeFeatureTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.store = ConfigStore(Path(self.directory.name))
        self.store.ensure_files()
        self.store.add_session(SID)
        self.db = AsyncDatabase(self.store.db_path)
        self.addAsyncCleanup(self.db.close)
        self.engine = MyWorldEngine(store=self.store, db=self.db, messenger=StubMessenger(),
            clock=StubClock(), llm=StubLLM(), persona=StubPersona("独立人设"), tick_seconds=60)
        self.addAsyncCleanup(self.engine.close_background)

    def set_flags(self, **values):
        self.engine.features = FeatureFlags.from_mapping(values)
        self.engine.reload_config()

    async def test_runtime_masks_cannot_be_reopened_by_session_overrides(self):
        original_world = self.store.world_path.read_bytes()
        original_schedules = self.store.schedules_path.read_bytes()
        world = self.store.raw_world()
        world["weather"]["enabled"] = True
        world.setdefault("events", {})["enabled"] = True
        self.store.save_scope(SID, world, {"schedules": []}, ["settings"])
        self.set_flags(weather=False, events=False, actions=False)
        with self.engine.config_scope(SID):
            self.assertFalse(self.engine.world.weather.enabled)
            self.assertFalse(self.engine.world.events.enabled)
            self.assertTrue(all(not action.enabled for action in self.engine.world.actions))
            self.assertTrue(self.engine._scoped_runtime()["configured_world"].weather.enabled)
            self.assertTrue(self.engine.editable_world()["weather"]["enabled"])
        self.assertEqual(self.store.world_path.read_bytes(), original_world)
        self.assertEqual(self.store.schedules_path.read_bytes(), original_schedules)

    async def test_calendar_diary_runtime_is_independent_of_world_and_autonomy(self):
        self.set_flags(world=False, autonomous_life=False, calendar_diary=True)
        with self.engine.config_scope(SID):
            self.assertTrue(self.engine.world.calendar.enabled)
            self.assertTrue(self.engine.world.diary.enabled)
            self.assertTrue(self.engine.world.life_context.enabled)
            self.assertFalse(self.engine.world.idle_life.enabled)

    async def test_disabled_calendar_diary_blocks_manual_and_background_generation(self):
        self.set_flags(calendar_diary=False)
        self.engine._journal_persona = AsyncMock(side_effect=AssertionError("Calendar is disabled"))
        self.engine.tick_session_ids = lambda: (_ for _ in ()).throw(AssertionError("Background work ran"))
        self.assertIsNone(await self.engine.ensure_calendar(SID, 2026, force=True))
        self.assertIsNone(await self.engine.ensure_diary(SID, "2026-01-01", force=True))
        self.assertIsNone(await self.engine.maintain_calendar_diaries())
        self.assertEqual(await self.engine.life_context_text(SID), "")
        self.engine._journal_persona.assert_not_awaited()

    async def test_disabled_numeric_state_keeps_saved_values_but_blocks_runtime_updates(self):
        self.set_flags(preset="core_only")
        async with self.engine.session_state(SID) as state:
            state.energy = 0.12
            state.loneliness = 0.83
            state.affect = 0.78
            state.mood = "低落"
            before = (state.energy, state.loneliness, state.affect, state.valence, state.mood)
            self.assertEqual(self.engine.prompts.state_context_block(state), "")
            _system, runtime = self.engine.prompts.build_dialogue_prompt(
                persona_text="测试人设", state=state, node=self.engine.node(state.node_id)
            )
            for label in ("精力", "孤独感", "好奇心", "心潮", "效价", "无聊", "欲求", "困意"):
                self.assertNotIn(label, runtime)
            self.assertFalse(self.engine.dynamics.tick(
                state, node=None, elapsed_seconds=3600, world=self.engine.world,
                now=self.engine._now() + 3600,
            ))
            self.engine.dynamics.apply_event(state, "positive_words", now=self.engine._now())
            self.engine.dynamics.apply_effects(state, {"energy": "+0.5", "valence": "=1"})
            self.assertNotIn("精力", self.engine._state_persona_line(state, None))
            self.assertNotIn("心情", self.engine._compose_state_text(state))
            self.assertEqual(
                (state.energy, state.loneliness, state.affect, state.valence, state.mood), before
            )

        snapshot = await self.engine.snapshot(SID)
        self.assertFalse(snapshot["state_values_enabled"])
        self.assertEqual(snapshot["values"], {})
        self.assertEqual(snapshot["mood"], "")
        self.assertEqual((await self.engine.state_history(SID))["points"], [])
        self.assertEqual(await self.engine.set_values(SID, {"energy": 1}), {})

    async def test_core_preset_does_not_advance_life_or_queue_disabled_work(self):
        self.set_flags(preset="core_only")
        queued = []
        self.engine.queue_background = lambda name, work: queued.append(name)
        self.engine._tick_session = AsyncMock()
        self.engine.run_schedules = AsyncMock(return_value=[])
        self.assertEqual(await self.engine.tick(), [])
        self.engine._tick_session.assert_not_awaited()
        self.engine.run_schedules.assert_not_awaited()
        self.assertEqual(queued, ["profile_sync", "social:test:GroupMessage:100", "calendar_diary"])

    async def test_contacts_continue_without_affinity_or_default_relationships(self):
        self.set_flags(relationships=False)
        store = self.engine.profiles
        store.touch(SID, "42", "小岚", now=self.engine._now())
        self.assertFalse(store.adjust_affinity(SID, "42", 20)["ok"])
        self.assertEqual(store.apply_reply_affinity(SID, "42", 2), 0)
        self.assertEqual(store.visible_bonds(SID, "42"), [])
        self.assertEqual(store.profile(SID, "42")["payload"]["qq_name"], "小岚")

    async def test_relationships_continue_without_contact_fact_writes(self):
        self.set_flags(contacts=False)
        store = self.engine.profiles
        store.touch(SID, "42", "小岚", now=self.engine._now())
        self.assertTrue(store.adjust_affinity(SID, "42", 1)["ok"])
        self.assertFalse(store.note_fact(SID, "42", kind="preference", text="喜欢茶")["ok"])
        self.assertEqual(store.facts(SID, "42"), [])

    async def test_compact_reflection_keeps_thoughts_without_world_actions(self):
        self.set_flags(preset="core_only")
        self.engine.profiles.touch(SID, "42", "小岚", now=self.engine._now())
        before = await self.engine.load_state(SID, cold_start=False)
        self.engine._ask_judge = AsyncMock(return_value=json.dumps({
            "reasoning": {"inner": "听到这句话，我觉得很安心。"},
            "actions": [{"type": "walk_to", "target_node": "outside"}],
        }, ensure_ascii=False))
        result = await self.engine.reflect_turn(SID, user_id="42", user_name="小岚",
            user_text="今天也辛苦了", reply_text="谢谢你", scene_snapshot={"text": "旧的生活场景"})
        self.assertTrue(result["compact"])
        after = await self.engine.load_state(SID, cold_start=False)
        self.assertEqual(after.node_id, before.node_id)
        self.assertEqual(after.world_time, before.world_time)
        self.assertIsNone(after.current_action)
        self.assertTrue(any("安心" in row["content"] for row in after.thoughts))
        self.assertNotIn("旧的生活场景", self.engine._ask_judge.await_args.args[2])

    async def test_disabled_memory_lookup_skips_semantic_provider(self):
        self.set_flags(memory=False)
        self.engine.memory.semantic.prepare = AsyncMock()
        rows, reason = await self.engine.lookup_life_memories(SID, "", "经历")
        self.assertEqual(rows, [])
        self.assertIn("关闭", reason)
        self.engine.memory.semantic.prepare.assert_not_awaited()

    async def test_disabled_thoughts_neither_reinject_old_thoughts_nor_store_new_reasoning(self):
        self.set_flags(inner_thoughts=False)
        async with self.engine.session_state(SID) as state:
            state.add_thought("旧的内心活动", source="聊完一轮", dialogue_session=SID, persona_key="key")
            request = self.engine.context_request(state, SID, text="聊聊", focus="42")
            request.life_persona = "key"
            self.assertFalse(any(item.key == "inner:current" for item in self.engine.semantic_context_items(state, request)))
        self.engine._ask_judge = AsyncMock(return_value=json.dumps({"reasoning": {"inner": "新的内心活动"}}))
        result = await self.engine.reflect_turn(SID, user_id="42", user_name="小岚", user_text="聊聊",
            reply_text="好", reasoning_text="模型的私有推理")
        self.assertEqual(result["reasoning"], {})
        self.assertEqual(result["provider_reasoning"], "")
        state = await self.engine.load_state(SID, cold_start=False)
        self.assertFalse(any(row["content"] == "新的内心活动" for row in state.thoughts))
        self.assertTrue(any(row["content"] == "旧的内心活动" for row in state.thoughts))

    async def test_disabled_autonomous_life_does_not_apply_saved_sleep_gate(self):
        self.set_flags(autonomous_life=False)
        self.engine.session_state = AsyncMock(side_effect=AssertionError("Sleep gate must not load or change state"))
        self.assertIsNone(await self.engine.sleep_gate(MessageContext(session_id=SID, text="你好")))

    async def test_forced_schedule_run_cannot_bypass_module_switches(self):
        for name in ("world", "actions", "schedules"):
            with self.subTest(feature=name):
                self.set_flags(**{name: False})
                result = await self.engine.run_schedule_now(SID, "any-stale-schedule", force=True)
                self.assertFalse(result["ok"])
                self.assertIn("关闭", result["reason"])

    async def test_compact_reflection_uses_native_host_persona_instead_of_saved_plugin_persona(self):
        from hashlib import sha256
        self.set_flags(preset="core_only")
        self.engine._persona_text = AsyncMock(return_value="插件人格B：冷漠的旅人")
        host_basis = "宿主人格A：温柔的茶馆主人"
        self.engine._ask_judge = AsyncMock(return_value=json.dumps({
            "reasoning": {"inner": "能陪他聊一会儿，我很开心。"},
        }, ensure_ascii=False))
        result = await self.engine.reflect_turn(SID, user_id="42", user_name="小岚",
            user_text="一起喝茶吧", reply_text="好啊", scene_snapshot={"compact": True, "persona_text": host_basis})
        self.assertTrue(result["compact"])
        prompt = self.engine._ask_judge.await_args.args[2]
        self.assertIn(host_basis, prompt)
        self.assertNotIn("插件人格B", prompt)
        state = await self.engine.load_state(SID, cold_start=False)
        thought = next(row for row in state.thoughts if "开心" in row["content"])
        self.assertEqual(thought["persona_key"], sha256(host_basis.encode()).hexdigest()[:24])
