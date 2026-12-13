"""Configuration upgrades keep explicit settings and let folded edits win."""

from __future__ import annotations

import copy
import importlib.util
import json
import types
import unittest
from pathlib import Path

from core.plugin_config import (
    CORE_FEATURES,
    FEATURE_DEFAULTS,
    FIELD_GROUPS,
    GROUP_ITEMS,
    LAYOUT_KEY,
    LAYOUT_VERSION,
    PluginConfigView,
    feature_enabled,
    feature_options,
    migrate_plugin_config,
)


class SavedConfig(dict):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.saves = 0

    def save_config(self):
        self.saves += 1


class PluginConfigTests(unittest.TestCase):
    def defaults(self):
        return {
            group: {key: copy.deepcopy(item.get("default")) for key, item in items.items()}
            for group, items in GROUP_ITEMS.items()
        }

    def test_upgrade_preserves_false_zero_empty_and_provider_selections(self):
        config = SavedConfig(self.defaults())
        previous = {
            "enabled": False, "weaver_enabled": False, "tick_interval": 0,
            "visits_weekly_limit": 0, "visits_record_card_sessions": [],
            "visits_public_url": "https://world.example.test", "speech_provider_id": "chosen",
            "web_password": "local-password", "weaver_llm_write_denylist": [],
        }
        config.update(previous)
        self.assertTrue(migrate_plugin_config(config))
        view = PluginConfigView(config)
        for key, expected in previous.items():
            self.assertEqual(view[key], expected, key)
            if key in FIELD_GROUPS:
                self.assertEqual(config[key], GROUP_ITEMS[FIELD_GROUPS[key]][key].get("default"), key)
            else:
                self.assertEqual(config[key], expected, key)
        self.assertEqual(config.saves, 1)
        self.assertFalse(migrate_plugin_config(config))
        self.assertEqual(config.saves, 1)

    def test_nested_edits_win_on_first_upgrade_and_after_dashboard_save(self):
        config = SavedConfig(self.defaults())
        config["speech_provider_id"] = "old-model"
        config["models"]["speech_provider_id"] = "new-model"
        migrate_plugin_config(config)
        view = PluginConfigView(config)
        self.assertEqual(view["speech_provider_id"], "new-model")
        config["models"]["speech_provider_id"] = ""
        # AstrBot's dashboard validation can normalize invisible null fields to
        # their type defaults. The completed upgrade must never replay them.
        config["speech_provider_id"] = "old-model"
        self.assertFalse(migrate_plugin_config(config))
        self.assertEqual(view["speech_provider_id"], "")

    def test_view_supports_existing_flat_callers_and_writes_nested_settings(self):
        config = SavedConfig({"visits_enabled": True, "speech_provider_id": "legacy"})
        view = PluginConfigView(config)
        self.assertTrue(view["visits_enabled"])
        self.assertEqual(view["speech_provider_id"], "legacy")
        view.update({"visits_enabled": False, "speech_provider_id": "new"})
        self.assertFalse(config["visits"]["visits_enabled"])
        self.assertEqual(config["models"]["speech_provider_id"], "new")
        view.save_config()
        self.assertEqual(config.saves, 1)
        self.assertEqual(dict(view)["speech_provider_id"], "new")

    def test_native_embedding_options_update_the_visible_folded_field(self):
        path = Path(__file__).resolve().parents[1] / "adapters" / "embedding.py"
        spec = importlib.util.spec_from_file_location("embedding_config_test", path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)

        config = SavedConfig({"models": {"embedding_provider_id": "saved-embedding"}})
        config.schema = {
            "embedding_provider_id": {"type": "string"},
            "models": {"type": "object", "items": {"embedding_provider_id": {"type": "string"}}},
        }
        config.config_path = "plugin-config.json"
        view = PluginConfigView(config)
        self.assertIs(view.schema, config.schema)
        self.assertEqual(view.config_path, config.config_path)
        provider = types.SimpleNamespace(meta=lambda: types.SimpleNamespace(id="embed-a", model="bge"))
        plugin = types.SimpleNamespace(config=view, context=types.SimpleNamespace(get_all_embedding_providers=lambda: [provider]))
        module.AstrBotEmbedding(plugin)
        for items in (config.schema, config.schema["models"]["items"]):
            self.assertEqual(items["embedding_provider_id"]["options"], ["", "embed-a", "saved-embedding"])

    def test_schema_retains_all_migrating_keys_and_folds_groups(self):
        schema = json.loads((Path(__file__).resolve().parents[1] / "_conf_schema.json").read_text("utf-8"))
        for key in FIELD_GROUPS:
            self.assertTrue(schema[key]["invisible"], key)
            self.assertEqual(schema[key]["default"], GROUP_ITEMS[FIELD_GROUPS[key]][key].get("default"), key)
        for group in GROUP_ITEMS:
            self.assertTrue(schema[group]["collapsed"], group)
        self.assertEqual(set(schema["features"]["items"]) - {"preset"}, set(FEATURE_DEFAULTS))
        self.assertEqual(schema[LAYOUT_KEY]["default"], 0)

    def test_master_switch_is_first_visible_and_legacy_group_is_hidden(self):
        schema = json.loads((Path(__file__).resolve().parents[1] / "_conf_schema.json").read_text("utf-8"))
        self.assertEqual(next(iter(schema)), "enabled")
        self.assertEqual(schema["enabled"]["description"], "小世界总开关")
        self.assertFalse(schema["enabled"].get("invisible", False))
        self.assertTrue(schema["runtime"]["items"]["enabled"]["invisible"])
        self.assertNotIn("enabled", FIELD_GROUPS)

    def test_v1_disabled_master_moves_to_top_and_later_edits_are_not_replayed(self):
        config = SavedConfig(self.defaults())
        config.update({LAYOUT_KEY: 1, "enabled": True})
        config["runtime"]["enabled"] = False
        config["models"]["speech_provider_id"] = ""
        config["speech_provider_id"] = "stale-hidden-provider"
        self.assertTrue(migrate_plugin_config(config))
        self.assertFalse(config["enabled"])
        self.assertTrue(config["runtime"]["enabled"])
        self.assertEqual(config[LAYOUT_KEY], LAYOUT_VERSION)
        view = PluginConfigView(config)
        self.assertFalse(view["enabled"])
        self.assertEqual(view["speech_provider_id"], "")
        view["enabled"] = True
        config["runtime"]["enabled"] = False
        self.assertFalse(migrate_plugin_config(config))
        self.assertTrue(view["enabled"])

    def test_explicit_top_level_disable_is_preserved_on_first_v1_upgrade(self):
        config = SavedConfig(self.defaults())
        config.update({LAYOUT_KEY: 1, "enabled": False})
        config["runtime"]["enabled"] = True
        self.assertTrue(migrate_plugin_config(config))
        self.assertFalse(PluginConfigView(config)["enabled"])

    def test_core_only_mode_has_explicit_precedence_and_custom_restores_choices(self):
        config = {"features": {"preset": "core_only", "inner_thoughts": False, "world": True}}
        self.assertEqual({name for name, value in feature_options(config).items() if value}, set(CORE_FEATURES))
        config["features"]["preset"] = "custom"
        self.assertFalse(feature_enabled(config, "inner_thoughts"))
        self.assertTrue(feature_enabled(config, "world"))
        self.assertFalse(feature_enabled(config, "unknown"))

    def test_missing_feature_values_keep_existing_behavior(self):
        defaults = feature_options({})
        self.assertFalse(defaults["state_values"])
        self.assertTrue(all(value for name, value in defaults.items() if name != "state_values"))
        config = {"features": {"world": "false", "contacts": "true", "memory": False}}
        self.assertFalse(feature_enabled(config, "world"))
        self.assertTrue(feature_enabled(config, "contacts"))
        self.assertFalse(feature_enabled(config, "memory"))


if __name__ == "__main__":
    unittest.main()
