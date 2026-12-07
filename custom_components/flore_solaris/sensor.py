"""Expose the tracker snapshot to the bundled dashboard card."""

from typing import Any

from homeassistant.components.sensor import SensorEntity
from homeassistant.core import HomeAssistant
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import CONF_ADDRESS, DOMAIN
from .coordinator import TrackerConfigEntry, TrackerCoordinator


async def async_setup_entry(
    hass: HomeAssistant, entry: TrackerConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    """Create the dashboard entity for this tracker."""
    async_add_entities([FloreSolarisSensor(entry)])


class FloreSolarisSensor(CoordinatorEntity[TrackerCoordinator], SensorEntity):
    """Read-only tracker state and dashboard attributes."""

    _attr_has_entity_name = True
    _attr_name = None
    _attr_icon = "mdi:solar-panel"
    _unrecorded_attributes = frozenset({
        "tracker_azimuth", "tracker_elevation", "sun_azimuth", "sun_elevation",
        "endstops", "wind", "temperature", "humidity", "voltage", "message",
    })

    def __init__(self, entry: TrackerConfigEntry) -> None:
        super().__init__(entry.runtime_data)
        identifier = entry.unique_id or entry.entry_id
        self._attr_unique_id = f"{identifier}_monitor"
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, identifier)},
            name=entry.title,
            manufacturer="MarcoSoleil",
            model="Flore Solaris",
            configuration_url=entry.data[CONF_ADDRESS],
        )

    @property
    def native_value(self) -> str:
        status = self.coordinator.data
        if status["alarm"]:
            return "Alerte"
        if status["safety"]:
            return "Sécurité"
        return "Automatique" if status["automatic"] else "Manuel"

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        return {"flore_solaris": True, **self.coordinator.data}
