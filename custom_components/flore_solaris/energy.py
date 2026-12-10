"""Read the on-board meter or calculate production since sunrise from HA."""

from asyncio import Task
from collections.abc import Callable, Mapping
from datetime import datetime
import logging
from math import fsum
from time import monotonic
from typing import Any

from homeassistant.components.recorder.history import get_significant_states
from homeassistant.const import ATTR_UNIT_OF_MEASUREMENT, UnitOfEnergy, UnitOfPower
from homeassistant.core import HomeAssistant, State
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.recorder import get_instance
from homeassistant.helpers.sun import get_astral_event_date
from homeassistant.util import dt as dt_util
from homeassistant.util.unit_conversion import EnergyConverter, PowerConverter
from sqlalchemy.exc import SQLAlchemyError

from .api import _number
from .const import CONF_ENERGY_ENTITIES, CONF_ENERGY_SOURCE, CONF_PEAK_POWER, CONF_POWER_ENTITIES

ENERGY_FIELDS = (CONF_POWER_ENTITIES, CONF_ENERGY_ENTITIES)
LOGGER = logging.getLogger(__name__)
HISTORY_RETRY_SECONDS = 60


def resolve_energy_entities(registry: er.EntityRegistry, options: Mapping[str, Any]) -> dict[str, list[str | None]]:
    """Keep missing references so a partial sum is never shown as the total."""
    return {
        field: [er.async_resolve_entity_id(registry, ref) for ref in options.get(field, ())]
        for field in ENERGY_FIELDS
    }


def _reading(state: State | None, converter, target: str) -> float | None:
    if state is None:
        return None
    value = _number(state.state)
    unit = state.attributes.get(ATTR_UNIT_OF_MEASUREMENT)
    if value is None or unit not in converter.VALID_UNITS:
        return None
    return _number(converter.convert(value, unit, target))


def _sum(values: list[float]) -> float | None:
    try:
        return fsum(values)
    except OverflowError:
        return None


class EnergyReader:
    """Keep the day's historical indexes in memory while live states change."""

    def __init__(self, hass: HomeAssistant, options: Mapping[str, Any], on_ready: Callable[[], None] | None = None) -> None:
        self._hass = hass
        self._source = options.get(CONF_ENERGY_SOURCE, "auto")
        maximum = _number(options.get(CONF_PEAK_POWER))
        self._maximum = maximum if maximum is not None and maximum > 0 else None
        self._on_ready = on_ready
        self._solar_key = None
        self._sunrise: datetime | None = None
        self._history_key: tuple[datetime, tuple[str, ...]] | None = None
        self._indexes: list[float] | None = None
        self._retry_at = 0.0
        self._history_task: Task | None = None

    def async_stop(self) -> None:
        if self._history_task is not None:
            self._history_task.cancel()
            self._history_task = None

    def read(
        self, entity_ids: dict[str, list[str | None]], live: Mapping[str, Any] | None = None
    ) -> dict[str, Any] | None:
        if self._source == "none":
            return None

        if live is not None and self._source != "entities":
            channel = 2 if self._source == "jsy_2" else 1
            power = _number(live.get(f"PW{channel}"))
            energy_wh = _number(live.get(f"EJ{channel}"))
            if power is not None or energy_wh is not None:
                return self._result(power, energy_wh / 1000 if energy_wh is not None else None, channel)

        power_values = self._current(entity_ids[CONF_POWER_ENTITIES], PowerConverter, UnitOfPower.WATT)
        power = _sum(power_values) if power_values is not None else None
        energy = self._since_sunrise(entity_ids[CONF_ENERGY_ENTITIES])
        return self._result(power, energy, None) if power is not None or energy is not None else None

    def _result(self, power: float | None, energy: float | None, channel: int | None) -> dict[str, Any]:
        result = {"power": power, "energy": energy, "daily": True, "channel": channel}
        if self._maximum is not None:
            result[CONF_PEAK_POWER] = self._maximum
        return result

    def _current(self, entity_ids: list[str | None], converter, unit: str) -> list[float] | None:
        values = []
        for entity_id in entity_ids:
            state = self._hass.states.get(entity_id) if entity_id is not None else None
            if (value := _reading(state, converter, unit)) is None:
                return None
            values.append(value)
        return values or None

    def _since_sunrise(self, entity_ids: list[str | None]) -> float | None:
        current = self._current(entity_ids, EnergyConverter, UnitOfEnergy.KILO_WATT_HOUR)
        if current is None:
            return None
        now = dt_util.now()
        config = self._hass.config
        solar_key = (now.date(), config.latitude, config.longitude, config.elevation, config.time_zone)
        if solar_key != self._solar_key:
            self._solar_key = solar_key
            self._sunrise = get_astral_event_date(self._hass, "sunrise", now.date())
        sunrise = self._sunrise
        if sunrise is None:
            return None
        if now < sunrise:
            return 0.0

        ids = tuple(entity_id for entity_id in entity_ids if entity_id is not None)
        key = (sunrise, ids)
        if key != self._history_key:
            self.async_stop()
            self._history_key = key
            self._indexes = None
            self._retry_at = 0
        if self._indexes is None:
            idle = self._history_task is None or self._history_task.done()
            if idle and monotonic() >= self._retry_at and "recorder" in config.components:
                self._retry_at = monotonic() + HISTORY_RETRY_SECONDS
                self._history_task = self._hass.async_create_background_task(
                    self._async_read_indexes(sunrise, ids), "flore_solaris sunrise energy"
                )
            return None
        deltas = [end - start for end, start in zip(current, self._indexes, strict=True)]
        return _sum(deltas) if all(delta >= 0 for delta in deltas) else None

    async def _async_read_indexes(self, sunrise: datetime, ids: tuple[str, ...]) -> None:
        try:
            recorder = get_instance(self._hass)
            if not recorder.async_db_ready.done() or not recorder.async_db_ready.result():
                return
            history = await recorder.async_add_executor_job(
                get_significant_states, self._hass, sunrise, sunrise, list(ids)
            )
            indexes = []
            for entity_id in ids:
                states = history.get(entity_id, ())
                state = states[0] if states else None
                if (value := _reading(state, EnergyConverter, UnitOfEnergy.KILO_WATT_HOUR)) is None:
                    return
                indexes.append(value)
            self._indexes = indexes
            if self._on_ready is not None:
                self._on_ready()
        except SQLAlchemyError:
            LOGGER.debug("Unable to read the energy meters at sunrise", exc_info=True)
