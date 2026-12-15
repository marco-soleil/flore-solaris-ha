"""Expose the tracker snapshot to the bundled dashboard card."""

from typing import Any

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
    async_add_entities([FloreSolarisSensor(entry)])


class FloreSolarisSensor(CoordinatorEntity[TrackerCoordinator | EntityTrackerCoordinator], SensorEntity):
    """Read-only tracker state and dashboard attributes."""

    _attr_has_entity_name = True
    _attr_name = None
    _attr_icon = "mdi:solar-panel"
    _unrecorded_attributes = frozenset({
        "tracker_azimuth", "tracker_elevation", "sun_azimuth", "sun_elevation",
        "endstops", "wind", "wind_peak", "temperature", "humidity", "voltage", "message",
        "energy", "received_at",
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
        if not self.coordinator.last_update_success or not status["position_valid"]:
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
        attributes = {"flore_solaris": True, **self.coordinator.data, "display_options": display}
        if isinstance(self.coordinator, TrackerCoordinator):
            attributes["terrain_entry_id"] = self._entry_id
        if self._position_from_card:
            attributes["position_from_card"] = True
        return attributes
