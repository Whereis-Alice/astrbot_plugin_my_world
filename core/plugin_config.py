"""Folded AstrBot settings with a compatible view of the former flat keys."""

from __future__ import annotations

import copy
import json
from collections.abc import Iterator, Mapping, MutableMapping
from pathlib import Path
from typing import Any

LAYOUT_VERSION = 2
LAYOUT_KEY = "_config_layout_version"
FEATURE_DEFAULTS = dict.fromkeys(
    (
        "inner_thoughts", "contacts", "relationships", "world", "actions",
        "schedules", "events", "autonomous_life", "proactive_chat", "chat_browse",
        "memory", "calendar_diary", "social_learning", "state_values", "weather",
        "nickname_sync", "world_generation", "world_visits", "profile_extraction",
    ),
    True,
)
FEATURE_DEFAULTS["state_values"] = False
CORE_FEATURES = frozenset({
    "inner_thoughts", "contacts", "relationships", "memory", "calendar_diary", "social_learning",
})


def config_group(key: str) -> str:
    """Keep all existing leaf names stable while presenting meaningful sections."""
    if key.startswith("visits_"):
        return "visits_cards" if key in {
            "visits_record_card_enabled", "visits_record_card_sessions",
            "visits_card_enabled", "visits_card_model_enabled", "visits_card_provider_id",
            "visits_card_max_length",
        } else "visits"
    if key.startswith("sampling_"):
        return "sampling"
    if key.endswith("_provider_id") or key == "generator_timeout_minutes":
        return "models"
    if key in {"web_enabled", "web_password"}:
        return "editor"
    if key.startswith("weaver_"):
        if key.startswith("weaver_proactive_extraction_"):
            return "profile_extraction"
        if key in {
            "weaver_llm_write_denylist", "weaver_allow_llm_custom_fields",
            "weaver_allow_user_custom_fields", "weaver_strict_identity_guard",
            "weaver_evidence_match_mode", "weaver_allow_profile_in_group",
            "weaver_group_profile_denied_msg", "weaver_webui_allow_edit",
            "weaver_export_mask_user_ids", "weaver_field_lock_scope",
        }:
            return "profile_security"
        if key in {
            "weaver_max_notes_count", "weaver_custom_field_name_max_length",
            "weaver_field_value_max_length", "weaver_audit_log_max_mb",
            "weaver_audit_log_keep_rotated", "weaver_backup_retention_days",
            "weaver_backup_max_count", "weaver_debug_log_level",
        }:
            return "profile_storage"
        return "contacts"
    return "runtime"


def _group_items() -> dict[str, dict[str, Any]]:
    # Schema is shipped with the plugin and read once when its entrypoint loads.
    schema = json.loads((Path(__file__).resolve().parents[1] / "_conf_schema.json").read_text("utf-8"))
    return {
        group: item["items"] for group, item in schema.items()
        if item.get("type") == "object" and group != "features"
    }


GROUP_ITEMS = _group_items()
FIELD_GROUPS = {key: group for group, items in GROUP_ITEMS.items() for key in items if key != "enabled"}


def migrate_plugin_config(config: MutableMapping[str, Any], *, save: bool = True) -> bool:
    """Move old settings once, before a hidden legacy key can override a new edit.

    The schema retains the flat keys because AstrBot removes unknown keys before
    constructing the plugin. Explicit False, zero, empty lists, and empty
    provider selections are copied unchanged. Completed migrations reset the
    hidden keys to their schema defaults, preventing repeated integrity writes.
    """
    version = config.get(LAYOUT_KEY, 0)
    if version == LAYOUT_VERSION:
        return False
    # v1 stored the real master switch in runtime.enabled and reset the hidden
    # flat enabled key. Keep both schema paths until this value has been moved.
    if version == 1 and config.get("enabled") is not False:
        runtime = config.get("runtime")
        if isinstance(runtime, Mapping) and runtime.get("enabled") is not None:
            config["enabled"] = copy.deepcopy(runtime["enabled"])
    config.setdefault("enabled", True)
    for group, items in GROUP_ITEMS.items():
        current = config.get(group)
        values = dict(current) if isinstance(current, Mapping) else {}
        for key, metadata in items.items():
            default = copy.deepcopy(metadata.get("default"))
            if key == "enabled":
                values[key] = default
                continue
            legacy = config.get(key)
            # On upgrade AstrBot has already populated every new group with its
            # defaults. Preserve an explicitly different new value if present.
            if version != 1 and legacy is not None and (key not in values or values[key] == default):
                values[key] = copy.deepcopy(legacy)
            else:
                values.setdefault(key, default)
            config[key] = copy.deepcopy(default)
        config[group] = values
    config[LAYOUT_KEY] = LAYOUT_VERSION
    if save:
        saver = getattr(config, "save_config", None)
        if callable(saver):
            saver()
    return True


class PluginConfigView(MutableMapping[str, Any]):
    """Route existing get/update/save calls to the folded AstrBot configuration."""

    def __init__(self, config: MutableMapping[str, Any]) -> None:
        self.raw = config

    def __getattr__(self, name: str) -> Any:
        """Preserve AstrBot's schema/path metadata without copying its storage."""
        return getattr(self.raw, name)

    def __getitem__(self, key: str) -> Any:
        group = FIELD_GROUPS.get(key)
        values = self.raw.get(group) if group else None
        if isinstance(values, Mapping) and key in values:
            return values[key]
        if key in self.raw and self.raw[key] is not None:
            return self.raw[key]
        raise KeyError(key)

    def __setitem__(self, key: str, value: Any) -> None:
        group = FIELD_GROUPS.get(key)
        if group:
            values = self.raw.get(group)
            if not isinstance(values, MutableMapping):
                values = {}
                self.raw[group] = values
            values[key] = value
        else:
            self.raw[key] = value

    def __delitem__(self, key: str) -> None:
        group = FIELD_GROUPS.get(key)
        values = self.raw.get(group) if group else None
        if isinstance(values, MutableMapping) and key in values:
            del values[key]
        elif key in self.raw:
            del self.raw[key]
        else:
            raise KeyError(key)

    def __iter__(self) -> Iterator[str]:
        keys = dict.fromkeys(self.raw)
        for group in GROUP_ITEMS:
            values = self.raw.get(group)
            if isinstance(values, Mapping):
                keys.update(dict.fromkeys(values))
        return iter(key for key in keys if key in self)

    def __len__(self) -> int:
        return sum(1 for _ in self)

    def save_config(self) -> None:
        saver = getattr(self.raw, "save_config", None)
        if callable(saver):
            saver()


def _enabled(value: Any, default: bool = True) -> bool:
    if value is None:
        return default
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "on"}
    return bool(value)


def feature_options(config: Mapping[str, Any]) -> dict[str, bool]:
    """Return effective switches; the small-world preset has explicit precedence."""
    raw = config.get("features")
    values = raw if isinstance(raw, Mapping) else {}
    if values.get("preset") == "core_only":
        return {name: name in CORE_FEATURES for name in FEATURE_DEFAULTS}
    return {name: _enabled(values.get(name), default) for name, default in FEATURE_DEFAULTS.items()}


def feature_enabled(config: Mapping[str, Any], name: str) -> bool:
    return feature_options(config).get(name, False)
