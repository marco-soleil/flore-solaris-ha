"""Expose the tracker snapshot to the bundled dashboard card."""

from typing import Any
from time import time

from homeassistant.components.sensor import SensorEntity
from homeassistant.core import HomeAssistant
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import CONF_ADDRESS, CONF_ENTITIES, DOMAIN
from .coordinator import TrackerConfigEntry, TrackerCoordinator
from .entity_tracker import EntityTrackerCoordinator


async def async_setup_entry(
    hass: HomeAssistant, entry: TrackerConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    """Create the dashboard entity for this tracker."""
    async_add_entities([FloreSolarisSensor(entry), FloreSolarisReplaySensor(entry)])


class FloreSolarisSensor(CoordinatorEntity[TrackerCoordinator | EntityTrackerCoordinator], SensorEntity):
    """Read-only tracker state and dashboard attributes."""

    _attr_has_entity_name = True
    _attr_name = None
    _attr_icon = "mdi:solar-panel"
    _unrecorded_attributes = frozenset({
        "tracker_azimuth", "tracker_elevation", "sun_azimuth", "sun_elevation",
        "endstops", "wind", "wind_peak", "temperature", "humidity", "voltage",
        "message", "energy", "received_at",
        "pressure", "enclosure_temperature", "brightness", "uptime", "wifi_signal",
        "horizontal_actuator", "vertical_actuator", "information", "diagnostics", "cabinet_alerts",
        "horizontal_active", "vertical_active", "cloud_light",
        "terrain_entry_id",
    })

    def __init__(self, entry: TrackerConfigEntry) -> None:
        super().__init__(entry.runtime_data)
        self._entry_id = entry.entry_id
        is_entity_tracker = CONF_ENTITIES in entry.data
        self._position_from_card = is_entity_tracker and CONF_ADDRESS in entry.data
        identifier = entry.entry_id if is_entity_tracker else entry.unique_id or entry.entry_id
        self._attr_unique_id = f"{identifier}_monitor"
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, identifier)},
            name=entry.title,
            model="Traqueur solaire" if is_entity_tracker else "Flore Solaris",
            manufacturer=None if is_entity_tracker else "MarcoSoleil",
            configuration_url=entry.data.get(CONF_ADDRESS),
        )

    @property
    def available(self) -> bool:
        # HA drops the state attributes of unavailable entities. Retain the last
        # position and receipt time so the dashboard can show how old they are.
        return self.coordinator.data is not None

    @property
    def native_value(self) -> str | None:
        status = self.coordinator.data
        if status is None or not self.coordinator.last_update_success or not status["position_valid"]:
            return None
        if status["alarm"]:
            return "Alerte"
        if status["safety"]:
            return "Sécurité"
        if status["automatic"] is None:
            return "Suivi"
        return "Automatique" if status["automatic"] else "Manuel"

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        options = self.coordinator.config_entry.options
        display = {key: options.get(key) for key in (
            "forecast_source", "wind_source", "wind_bearing_source", "wind_peak_source",
            "weather_display", "wind_position", "wind_bearing_position", "wind_peak_position",
            "weather_position", "landscape_mode", "terrain_vegetation", "terrain_distance",
            "panel_count", "panel_layout", "structure_color_rgb",
        )}
        registry = er.async_get(self.coordinator.hass)
        for key in ("auto_switch", "safety_switch"):
            if reference := options.get(key):
                display[key] = er.async_resolve_entity_id(registry, reference) or reference
        attributes = {"flore_solaris": True, **(self.coordinator.data or {}), "display_options": display}
        if isinstance(self.coordinator, TrackerCoordinator):
            attributes["terrain_entry_id"] = self._entry_id
        if self._position_from_card:
            attributes["position_from_card"] = True
        return attributes


REPLAY_FIELDS = (
    "tracker_azimuth", "tracker_elevation", "sun_azimuth", "sun_elevation",
    "brightness", "brightness_unit", "energy", "message_color", "message",
    "automatic", "safety", "alarm", "horizontal_active", "vertical_active",
    "tracking_type", "endstops", "wind", "wind_peak", "wind_bearing",
    "temperature", "humidity", "pressure", "shadow_known",
    "mqtt_event_c", "mqtt_event_k", "mqtt_event_j",
)


class FloreSolarisReplaySensor(CoordinatorEntity[TrackerCoordinator | EntityTrackerCoordinator], SensorEntity):
    """One compact snapshot per minute for the ten-day HA replay."""

    _attr_has_entity_name = True
    _attr_name = "Historique du suivi"
    _attr_icon = "mdi:history"
    _attr_entity_registry_visible_default = False

    def __init__(self, entry: TrackerConfigEntry) -> None:
        super().__init__(entry.runtime_data)
        self._entry = entry
        identifier = entry.entry_id if CONF_ENTITIES in entry.data else entry.unique_id or entry.entry_id
        self._attr_unique_id = f"{identifier}_replay"
        self._attr_device_info = DeviceInfo(identifiers={(DOMAIN, identifier)})
        self._minute = int(time() // 60)
        self._last_mqtt_events = None

    @property
    def available(self) -> bool:
        return self.coordinator.data is not None

    @property
    def native_value(self) -> int:
        return self._minute

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        data = self.coordinator.data or {}
        result = {key: data.get(key) for key in REPLAY_FIELDS}
        light = data.get("cloud_light")
        if isinstance(light, dict) and light.get("unit") == "lux":
            result["replay_light"] = light.get("measured")
        reference = self._entry.options.get("forecast_source")
        if isinstance(reference, str) and reference not in ("", "auto", "none", "open-meteo"):
            registry = er.async_get(self.coordinator.hass)
            entity_id = er.async_resolve_entity_id(registry, reference) or reference
            weather = self.coordinator.hass.states.get(entity_id)
            if weather and entity_id.startswith("weather.") and weather.state not in ("unknown", "unavailable"):
                result["historic_weather"] = {
                    key: weather.attributes.get(key) for key in (
                        "temperature", "temperature_unit", "humidity", "pressure", "pressure_unit",
                        "wind_speed", "wind_speed_unit", "wind_bearing",
                    )
                } | {"condition": weather.state}
        return result

    def _handle_coordinator_update(self) -> None:
        minute = int(time() // 60)
        data = self.coordinator.data or {}
        events = tuple(data.get(key) for key in ("mqtt_event_c", "mqtt_event_k", "mqtt_event_j"))
        if minute != self._minute or events != self._last_mqtt_events:
            self._minute = minute
            self._last_mqtt_events = events
            self.async_write_ha_state()
