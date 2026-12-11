"""Build a tracker snapshot from selected Home Assistant entities."""

from datetime import datetime, timedelta
import logging
from math import degrees
from typing import Any
from urllib.parse import urlsplit

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import (
    ATTR_UNIT_OF_MEASUREMENT,
    STATE_OFF,
    STATE_ON,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
    UnitOfPressure,
    UnitOfTime,
    UnitOfElectricPotential,
    UnitOfSpeed,
    UnitOfTemperature,
)
from homeassistant.core import CALLBACK_TYPE, Event, EventStateChangedData, EventStateReportedData, HomeAssistant, State, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.event import (
    async_track_entity_registry_updated_event,
    async_track_state_change_event,
    async_track_state_report_event,
    async_track_time_interval,
)
from homeassistant.helpers.sun import get_astral_event_date
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator
from homeassistant.util import dt as dt_util
from homeassistant.util.unit_conversion import (
    DurationConverter,
    ElectricPotentialConverter,
    PressureConverter,
    SpeedConverter,
    TemperatureConverter,
)

from .api import _angle, _number
from .const import (
    CONF_ADDRESS,
    CONF_ELEVATION_REFERENCE,
    CONF_ENERGY_ENTITIES,
    CONF_ENERGY_ENTITIES_2,
    CONF_ENERGY_SOURCE,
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
from .energy import EnergyReader, resolve_energy_entities

LOGGER = logging.getLogger(__name__)
ANGLE_UNITS = ("", "°", "deg", "degree", "degrees", "rad", "radian", "radians")
CONVERTERS = {
    "temperature": (TemperatureConverter, UnitOfTemperature.CELSIUS),
    "enclosure_temperature": (TemperatureConverter, UnitOfTemperature.CELSIUS),
    "pressure": (PressureConverter, UnitOfPressure.HPA),
    "uptime": (DurationConverter, UnitOfTime.SECONDS),
    "voltage": (ElectricPotentialConverter, UnitOfElectricPotential.VOLT),
    "wind": (SpeedConverter, UnitOfSpeed.KILOMETERS_PER_HOUR),
    "wind_peak": (SpeedConverter, UnitOfSpeed.KILOMETERS_PER_HOUR),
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


def _read_measurement(field: str, state: State | None) -> float | dict[str, Any] | None:
    if state is None or (value := _number(state.state)) is None:
        return None
    unit = state.attributes.get(ATTR_UNIT_OF_MEASUREMENT)
    if field == "humidity":
        return value if 0 <= value <= 100 else None
    if field == "brightness":
        return value if value >= 0 and unit in (None, "", "%", "lx") else None
    if field == "wifi_signal":
        return value if -127 <= value < 0 and unit in (None, "", "dBm") else None
    if field in ("horizontal_actuator", "vertical_actuator"):
        if unit == "%":
            return {"value": value, "unit": "%"} if 0 <= value <= 100 else None
        if value >= 0 and (unit or "s") in DurationConverter.VALID_UNITS:
            return {"value": DurationConverter.convert(value, unit or "s", "s"), "unit": "s"}
        return None
    converter, target = CONVERTERS[field]
    unit = unit or target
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
        self._options = entry.options
        self._registry = er.async_get(hass)
        self._energy = EnergyReader(hass, self._options, self._async_publish)
        self._entity_ids: dict[str, str] = {}
        self._energy_ids: dict[str, list[str | None]] = {}
        self._subscriptions: list[CALLBACK_TYPE] = []
        self._solar_cache_key = None
        self._solar_details: dict[str, Any] = {}

    @callback
    def async_start(self) -> None:
        """Resolve selected registry entries and start tracking their states."""
        self.async_stop()
        self._entity_ids = {
            key: entity_id
            for key, reference in self._data[CONF_ENTITIES].items()
            if (entity_id := er.async_resolve_entity_id(self._registry, reference)) is not None
        }
        self._energy_ids = resolve_energy_entities(self._registry, self._options)
        ids = {*self._entity_ids.values(), SUN_ENTITY}
        ids.update(entity_id for ids in self._energy_ids.values() for entity_id in ids if entity_id)
        positions = [self._entity_ids[field] for field in (CONF_TRACKER_AZIMUTH, CONF_TRACKER_ELEVATION) if field in self._entity_ids]
        self._subscriptions = [
            async_track_state_change_event(self.hass, ids, self._async_state_changed),
            async_track_entity_registry_updated_event(self.hass, ids, self._async_registry_changed),
        ]
        if positions:
            self._subscriptions.append(async_track_state_report_event(self.hass, positions, self._async_state_changed))
        if (self._energy_ids[CONF_ENERGY_ENTITIES] or self._energy_ids[CONF_ENERGY_ENTITIES_2]) and self._options.get(CONF_ENERGY_SOURCE) != "none":
            self._subscriptions.append(async_track_time_interval(self.hass, self._async_energy_tick, timedelta(minutes=1)))
        self._async_publish()

    @callback
    def async_stop(self) -> None:
        """Remove listeners on unload or before rebinding renamed entities."""
        for remove in self._subscriptions:
            remove()
        self._subscriptions.clear()
        self._energy.async_stop()

    @callback
    def _async_energy_tick(self, _now: datetime) -> None:
        self._async_publish()

    @callback
    def _async_registry_changed(self, event: Event[er.EventEntityRegistryUpdatedData]) -> None:
        if "old_entity_id" in event.data or event.data["action"] == "remove":
            self.async_start()

    @callback
    def _async_state_changed(self, event: Event[EventStateChangedData | EventStateReportedData]) -> None:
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

    def _local_solar_details(self) -> dict[str, Any]:
        sun = self.hass.states.get(SUN_ENTITY)
        if not sun or sun.state in (STATE_UNKNOWN, STATE_UNAVAILABLE):
            return {}
        config = self.hass.config
        day = dt_util.now().date()
        key = (day, config.latitude, config.longitude, config.elevation, config.time_zone)
        if key == self._solar_cache_key:
            return self._solar_details
        from astral import Observer
        from astral.sun import azimuth

        events = {event: get_astral_event_date(self.hass, event, day) for event in ("sunrise", "noon", "sunset")}
        times = {key: dt_util.as_local(event).strftime("%H:%M") for key, event in events.items() if event is not None}
        details: dict[str, Any] = {"solar_times": times}
        if (sunrise := events["sunrise"]) is not None and (sunset := events["sunset"]) is not None:
            observer = Observer(config.latitude, config.longitude, config.elevation)
            details["solar_amplitude"] = (azimuth(observer, sunset) - azimuth(observer, sunrise)) % 360
            times["daylight_minutes"] = int((sunset - sunrise).total_seconds() / 60)
        self._solar_cache_key = key
        self._solar_details = details
        return details

    def _snapshot(self) -> dict[str, Any]:
        sun_azimuth, sun_elevation = self._sun()
        azimuth_state = self._state(CONF_TRACKER_AZIMUTH)
        elevation_state = self._state(CONF_TRACKER_ELEVATION)
        azimuth = read_angle(azimuth_state, azimuth=True)
        elevation = read_angle(elevation_state, from_flat=self._data[CONF_ELEVATION_REFERENCE] == ELEVATION_FROM_FLAT)
        valid = azimuth is not None and elevation is not None
        previous = self.data or {}
        if valid and azimuth_state and elevation_state:
            received_at = int(max(azimuth_state.last_reported, elevation_state.last_reported).timestamp())
        else:
            received_at = previous.get("received_at")
            azimuth = previous.get(CONF_TRACKER_AZIMUTH)
            elevation = previous.get(CONF_TRACKER_ELEVATION)

        brightness = self._state("brightness")
        return {
            **self._local_solar_details(),
            CONF_TRACKER_AZIMUTH: azimuth,
            CONF_TRACKER_ELEVATION: elevation,
            "position_valid": valid,
            "address": urlsplit(self._data.get(CONF_ADDRESS, "")).netloc or None,
            "received_at": received_at,
            CONF_TRACKING_TYPE: self._data[CONF_TRACKING_TYPE],
            "sun_azimuth": sun_azimuth,
            "sun_elevation": sun_elevation,
            "endstops": {
                direction: {"mode": "unknown", "active": _read_switch(self._state(f"endstop_{direction}"))}
                for direction in ENDSTOP_DIRECTIONS
            },
            **{field: _read_measurement(field, self._state(field)) for field in MEASUREMENT_FIELDS},
            "brightness_unit": brightness.attributes.get(ATTR_UNIT_OF_MEASUREMENT) if brightness else None,
            "wind_source": "local" if "wind" in self._data[CONF_ENTITIES] else None,
            "automatic": _read_switch(self._state("automatic")),
            "moving": _read_switch(self._state("moving")),
            "safety": _read_switch(self._state("safety")),
            "alarm": _read_switch(self._state("alarm")),
            "energy": self._energy.read(self._energy_ids),
        }

    async def _async_update_data(self) -> dict[str, Any]:
        return self._snapshot()

    @callback
    def _async_publish(self) -> None:
        snapshot = self._snapshot()
        if self.data != snapshot:
            self.async_set_updated_data(snapshot)
