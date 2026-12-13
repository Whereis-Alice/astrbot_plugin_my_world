"""Independent plugin switches applied to runtime copies, never saved world data."""

from __future__ import annotations

from dataclasses import dataclass, fields
from collections.abc import Mapping
from typing import Any


def _switch(value: Any, default: bool = True) -> bool:
    if value is None:
        return default
    if isinstance(value, str):
        return value.strip().lower() not in {"false", "off", "0", "no", ""}
    return bool(value)


@dataclass(frozen=True)
class FeatureFlags:
    inner_thoughts: bool = True
    contacts: bool = True
    relationships: bool = True
    world: bool = True
    actions: bool = True
    schedules: bool = True
    events: bool = True
    autonomous_life: bool = True
    proactive_chat: bool = True
    chat_browse: bool = True
    memory: bool = True
    calendar_diary: bool = True
    social_learning: bool = True
    # Direct engine construction keeps the historical behaviour; the plugin
    # schema explicitly defaults this switch to off through from_mapping().
    state_values: bool = True
    weather: bool = True
    nickname_sync: bool = True
    world_generation: bool = True
    world_visits: bool = True
    profile_extraction: bool = True

    @classmethod
    def from_mapping(cls, values: Any) -> FeatureFlags:
        data = values if isinstance(values, Mapping) else {}
        if data.get("preset") == "core_only":
            from .plugin_config import CORE_FEATURES

            return cls(**{item.name: item.name in CORE_FEATURES
                          for item in fields(cls)})
        from .plugin_config import FEATURE_DEFAULTS

        return cls(**{
            item.name: _switch(data.get(item.name), FEATURE_DEFAULTS.get(item.name, bool(item.default)))
            for item in fields(cls)
        })

    def enabled(self, name: str) -> bool:
        return bool(getattr(self, name, False))

    def any_enabled(self, *names: str) -> bool:
        return any(self.enabled(name) for name in names)

    @property
    def background_enabled(self) -> bool:
        return ((self.world and self.autonomous_life)
                or self.any_enabled("schedules", "chat_browse", "weather", "social_learning",
                                    "world_visits", "calendar_diary"))


def apply_runtime_features(world: Any, schedules: Any, flags: FeatureFlags):
    """Session overrides cannot reopen a disabled global feature."""
    if all(flags.enabled(item.name) for item in fields(flags)):
        return world, schedules
    world = world.model_copy(deep=True)
    schedules = schedules.model_copy(deep=True)
    if not flags.contacts and not flags.relationships:
        world.profile.enabled = False
    if not flags.contacts:
        world.profile.weaver_link = False
        world.profile.vocabulary_learning = False
    if not flags.relationships:
        world.profile.interaction_learning = False
        world.profile.relationship_auto_enabled = False
        world.profile.presence_affinity = 0
        world.profile.affinity_decay_per_day = 0
        world.profile.miss_push_enabled = False
    if not flags.inner_thoughts:
        world.reasoning_enabled = False
    if not flags.social_learning:
        world.profile.vocabulary_learning = False
    if not flags.memory:
        world.memory.sleep_review = False
        world.memory.semantic_enabled = False
        world.memory.automatic_recall = "manual"
        world.memory.recall_max_chars = 0
        world.limits.max_think_memory = 0
    if not flags.actions or not flags.world:
        for action in world.actions:
            action.enabled = False
    if not flags.world or not flags.autonomous_life:
        world.idle_life.enabled = False
        world.state_dynamics.life_matter_enabled = False
    if not flags.calendar_diary:
        world.calendar.enabled = False
        world.diary.enabled = False
        world.life_context.enabled = False
    if not flags.schedules:
        schedules.auto.enabled = False
        for schedule in schedules.schedules:
            schedule.enabled = False
        world.schedule_speech_enabled = False
    if not flags.events:
        world.events.enabled = False
        world.events.auto.enabled = False
        world.event_speech_enabled = False
    if not flags.proactive_chat:
        world.proactive_chat_paused = True
        world.proactive_chat_enabled = False
        world.decider.enabled = False
        world.profile.miss_push_enabled = False
    if not flags.chat_browse:
        world.chat_browse.enabled = False
        world.chat_browse.reply_enabled = False
    if not flags.weather:
        world.weather.enabled = False
    if not flags.nickname_sync:
        world.nickname_sync.enabled = False
    return world, schedules
