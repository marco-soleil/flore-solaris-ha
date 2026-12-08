"""Build a tracker snapshot from selected Home Assistant entities."""

import logging
from math import degrees
from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import (
    ATTR_UNIT_OF_MEASUREMENT,
    STATE_OFF,
    STATE_ON,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
    UnitOfElectricPotential,
    UnitOfSpeed,
    UnitOfTemperature,
)
from homeassistant.core import CALLBACK_TYPE, Event, EventStateChangedData, HomeAssistant, State, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.event import async_track_entity_registry_updated_event, async_track_state_change_event
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator
from homeassistant.util.unit_conversion import ElectricPotentialConverter, SpeedConverter, TemperatureConverter

from .api import _angle, _number
from .const import (
    CONF_ELEVATION_REFERENCE,
    CONF_ENTITIES,
    CONF_TRACKER_AZIMUTH,
    CONF_TRACKER_ELEVATION,
    CONF_TRACKING_TYPE,
    DOMAIN,
    ELEVATION_FROM_FLAT,
    ENDSTOP_DIRECTIONS,
    MEASUREMENT_FIELDS,
    SUN_ENTITY,
)

LOGGER = logging.getLogger(__name__)
ANGLE_UNITS = ("", "°", "deg", "degree", "degrees", "rad", "radian", "radians")
CONVERTERS = {
    "temperature": (TemperatureConverter, UnitOfTemperature.CELSIUS),
    "voltage": (ElectricPotentialConverter, UnitOfElectricPotential.VOLT),
    "wind": (SpeedConverter, UnitOfSpeed.KILOMETERS_PER_HOUR),
}


def read_angle(state: State | None, *, azimuth: bool = False, from_flat: bool = False) -> float | None:
    """Normalize a position sensor's units and elevation convention."""
    if state is None or (value := _number(state.state)) is None:
        return None
    unit = str(state.attributes.get(ATTR_UNIT_OF_MEASUREMENT) or "").strip().casefold()
    if unit not in ANGLE_UNITS:
        return None
    if unit in ("rad", "radian", "radians"):
        value = degrees(value)
    return _angle(90 - value if from_flat else value, azimuth=azimuth)


def _read_measurement(field: str, state: State | None) -> float | None:
    if state is None or (value := _number(state.state)) is None:
        return None
    if field == "humidity":
        return value if 0 <= value <= 100 else None
    converter, target = CONVERTERS[field]
    unit = state.attributes.get(ATTR_UNIT_OF_MEASUREMENT) or target
    if unit not in converter.VALID_UNITS:
        return None
    return _number(converter.convert(value, unit, target))


def _read_switch(state: State | None) -> bool | None:
    return state.state == STATE_ON if state and state.state in (STATE_ON, STATE_OFF) else None


class EntityTrackerCoordinator(DataUpdateCoordinator[dict[str, Any]]):
    """Listen for updates from the tracker inputs and the site's sun entity."""

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        super().__init__(hass, LOGGER, name=DOMAIN, config_entry=entry)
        self._data = entry.data
        self._registry = er.async_get(hass)
        self._entity_ids: dict[str, str] = {}
        self._subscriptions: list[CALLBACK_TYPE] = []

    @callback
    def async_start(self) -> None:
        """Resolve selected registry entries and start tracking their states."""
        self.async_stop()
        self._entity_ids = {
            key: entity_id
            for key, reference in self._data[CONF_ENTITIES].items()
            if (entity_id := er.async_resolve_entity_id(self._registry, reference)) is not None
        }
        ids = {*self._entity_ids.values(), SUN_ENTITY}
        self._subscriptions = [
            async_track_state_change_event(self.hass, ids, self._async_state_changed),
            async_track_entity_registry_updated_event(self.hass, ids, self._async_registry_changed),
        ]
        self._async_publish()

    @callback
    def async_stop(self) -> None:
        """Remove listeners on unload or before rebinding renamed entities."""
        for remove in self._subscriptions:
            remove()
        self._subscriptions.clear()

    @callback
    def _async_registry_changed(self, event: Event[er.EventEntityRegistryUpdatedData]) -> None:
        if "old_entity_id" in event.data or event.data["action"] == "remove":
            self.async_start()

    @callback
    def _async_state_changed(self, event: Event[EventStateChangedData]) -> None:
        self._async_publish()

    def _state(self, key: str) -> State | None:
        entity_id = self._entity_ids.get(key)
        return self.hass.states.get(entity_id) if entity_id is not None else None

    def _sun(self) -> tuple[float | None, float | None]:
        sun = self.hass.states.get(SUN_ENTITY)
        defaults = sun.attributes if sun and sun.state not in (STATE_UNKNOWN, STATE_UNAVAILABLE) else {}
        angles = []
        for key in ("azimuth", "elevation"):
            source = f"sun_{key}"
            azimuth = key == "azimuth"
            if source in self._data[CONF_ENTITIES]:
                angles.append(read_angle(self._state(source), azimuth=azimuth))
            else:
                angles.append(_angle(defaults.get(key), azimuth=azimuth))
        return angles[0], angles[1]

    def _snapshot(self) -> dict[str, Any]:
        sun_azimuth, sun_elevation = self._sun()
        return {
            CONF_TRACKER_AZIMUTH: read_angle(self._state(CONF_TRACKER_AZIMUTH), azimuth=True),
            CONF_TRACKER_ELEVATION: read_angle(
                self._state(CONF_TRACKER_ELEVATION),
                from_flat=self._data[CONF_ELEVATION_REFERENCE] == ELEVATION_FROM_FLAT,
            ),
            CONF_TRACKING_TYPE: self._data[CONF_TRACKING_TYPE],
            "sun_azimuth": sun_azimuth,
            "sun_elevation": sun_elevation,
            "endstops": {
                direction: {"mode": "unknown", "active": _read_switch(self._state(f"endstop_{direction}"))}
                for direction in ENDSTOP_DIRECTIONS
            },
            **{field: _read_measurement(field, self._state(field)) for field in MEASUREMENT_FIELDS},
            "wind_source": "local" if "wind" in self._data[CONF_ENTITIES] else None,
            "automatic": _read_switch(self._state("automatic")),
            "moving": _read_switch(self._state("moving")),
            "safety": _read_switch(self._state("safety")),
            "alarm": _read_switch(self._state("alarm")),
        }

    async def _async_update_data(self) -> dict[str, Any]:
        return self._snapshot()

    @callback
    def _async_publish(self) -> None:
        snapshot = self._snapshot()
        if self.data != snapshot:
            self.async_set_updated_data(snapshot)
