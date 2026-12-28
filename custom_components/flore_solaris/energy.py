"""Read the on-board meter or calculate production since sunrise from HA."""

from asyncio import Task
from collections.abc import Callable, Mapping
from dataclasses import dataclass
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
from .const import (
    CONF_ENERGY_ENTITIES, CONF_ENERGY_ENTITIES_2, CONF_ENERGY_NAME, CONF_ENERGY_NAME_2,
    CONF_ENERGY_SOURCE, CONF_PEAK_POWER, CONF_PEAK_POWER_2, CONF_POWER_ENTITIES,
    CONF_POWER_ENTITIES_2, CONF_PRODUCTION_LAYOUT, CONF_TOTAL_NAME,
)

ENERGY_GROUPS = (
    (CONF_POWER_ENTITIES, CONF_ENERGY_ENTITIES, CONF_PEAK_POWER, CONF_ENERGY_NAME),
    (CONF_POWER_ENTITIES_2, CONF_ENERGY_ENTITIES_2, CONF_PEAK_POWER_2, CONF_ENERGY_NAME_2),
)
ENERGY_FIELDS = tuple(field for power, energy, _, _ in ENERGY_GROUPS for field in (power, energy))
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


@dataclass
class SunriseHistory:
    indexes: list[float] | None = None
    retry_at: float = 0.0
    task: Task | None = None


class EnergyReader:
    """Keep the day's historical indexes in memory while live states change."""

    def __init__(self, hass: HomeAssistant, options: Mapping[str, Any], on_ready: Callable[[], None] | None = None) -> None:
        self._hass = hass
        self._options = options
        self._source = options.get(CONF_ENERGY_SOURCE, "auto")
        self._on_ready = on_ready
        self._solar_key = None
        self._sunrise: datetime | None = None
        self._midnight_day = None
        self._history: dict[tuple[str, ...], SunriseHistory] = {}

    def async_stop(self) -> None:
        for history in self._history.values():
            if history.task is not None:
                history.task.cancel()
        self._history.clear()

    def read(
        self, entity_ids: dict[str, list[str | None]], live: Mapping[str, Any] | None = None,
        sensors: Mapping[str, Any] | None = None,
        mqtt_energy_ids: tuple[str | None, ...] | None = None,
    ) -> dict[str, Any] | None:
        if self._source == "none":
            return None

        if live is not None and self._source != "entities":
            labels = str((sensors or {}).get("JSY_Libelles") or "").split("|", 1)
            channels = (1, 2) if self._source == "jsy_both" else (2,) if self._source == "jsy_2" else (1,)
            jsy = []
            for channel in channels:
                power = _number(live.get(f"PW{channel}"))
                wh = _number(live.get(f"EJ{channel}"))
                if wh is None and mqtt_energy_ids is not None:
                    daily = self._since_midnight(mqtt_energy_ids[channel - 1], _number(live.get(f"k{channel}")))
                    wh = daily * 1000 if daily is not None else None
                label = labels[channel - 1].strip() if len(labels) >= channel else ""
                maximum = CONF_PEAK_POWER_2 if channel == 2 and len(channels) == 2 else CONF_PEAK_POWER
                jsy.append(self._result(power, wh / 1000 if wh is not None else None, channel, label, maximum))
            if result := self._production(jsy, jsy=True):
                return result

        measured = []
        for index, (power_field, energy_field, peak_field, name_field) in enumerate(ENERGY_GROUPS):
            power_ids = entity_ids.get(power_field, [])
            energy_ids = entity_ids.get(energy_field, [])
            if not power_ids and not energy_ids:
                continue
            # A meter shared by the two channels would count the same reading twice.
            if index and self._duplicate_meter(entity_ids):
                continue
            power_values = self._current(power_ids, PowerConverter, UnitOfPower.WATT)
            power = _sum(power_values) if power_values is not None else None
            energy = self._since_sunrise(energy_ids)
            label = str(self._options.get(name_field) or "").strip()
            measured.append(self._result(power, energy, None, label or f"Canal {index + 1}", peak_field))
        return self._production(measured, jsy=False)

    @staticmethod
    def _duplicate_meter(entity_ids: Mapping[str, list[str | None]]) -> bool:
        return any(
            (set(entity_ids.get(first, ())) & set(entity_ids.get(second, ()))) - {None}
            for first, second in (
                (CONF_POWER_ENTITIES, CONF_POWER_ENTITIES_2), (CONF_ENERGY_ENTITIES, CONF_ENERGY_ENTITIES_2)
            )
        )

    def _production(self, channels: list[dict[str, Any]], *, jsy: bool) -> dict[str, Any] | None:
        if not any(channel["power"] is not None or channel["energy"] is not None for channel in channels):
            return None
        if len(channels) == 1:
            return channels[0]
        # Keep the first channel's fields for dashboards that read the existing attribute.
        return {
            **channels[0],
            "channels": channels,
            "layout": self._options.get(CONF_PRODUCTION_LAYOUT, "separate"),
            "total_name": "Total JSY" if jsy else str(self._options.get(CONF_TOTAL_NAME) or "").strip() or "Total c1+c2",
        }

    def _result(
        self, power: float | None, energy: float | None, channel: int | None, label: str, peak_field: str
    ) -> dict[str, Any]:
        result = {"power": power, "energy": energy, "daily": True, "channel": channel,
                  "label": label or f"Canal {channel}"}
        maximum = _number(self._options.get(peak_field))
        if maximum is not None and maximum > 0:
            result[CONF_PEAK_POWER] = maximum
        return result

    def _current(self, entity_ids: list[str | None], converter, unit: str) -> list[float] | None:
        values = []
        for entity_id in entity_ids:
            state = self._hass.states.get(entity_id) if entity_id is not None else None
            if (value := _reading(state, converter, unit)) is None:
                return None
            values.append(value)
        return values or None

    def _since_midnight(self, entity_id: str | None, current: float | None) -> float | None:
        if entity_id is None or current is None:
            return None
        now = dt_util.now()
        if now.date() != self._midnight_day:
            self.async_stop()
            self._midnight_day = now.date()
        history = self._history.setdefault(("midnight", entity_id), SunriseHistory())
        if history.indexes is None:
            idle = history.task is None or history.task.done()
            if idle and monotonic() >= history.retry_at and "recorder" in self._hass.config.components:
                history.retry_at = monotonic() + HISTORY_RETRY_SECONDS
                midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
                history.task = self._hass.async_create_background_task(
                    self._async_read_indexes(midnight, (entity_id,), history), "flore_solaris midnight energy"
                )
            return None
        daily = current - history.indexes[0]
        return daily if daily >= 0 else None

    def _since_sunrise(self, entity_ids: list[str | None]) -> float | None:
        current = self._current(entity_ids, EnergyConverter, UnitOfEnergy.KILO_WATT_HOUR)
        if current is None:
            return None
        now = dt_util.now()
        config = self._hass.config
        solar_key = (now.date(), config.latitude, config.longitude, config.elevation, config.time_zone)
        if solar_key != self._solar_key:
            self.async_stop()
            self._solar_key = solar_key
            self._sunrise = get_astral_event_date(self._hass, "sunrise", now.date())
        sunrise = self._sunrise
        if sunrise is None:
            return None
        if now < sunrise:
            return 0.0

        ids = tuple(entity_id for entity_id in entity_ids if entity_id is not None)
        history = self._history.setdefault(ids, SunriseHistory())
        if history.indexes is None:
            idle = history.task is None or history.task.done()
            if idle and monotonic() >= history.retry_at and "recorder" in config.components:
                history.retry_at = monotonic() + HISTORY_RETRY_SECONDS
                history.task = self._hass.async_create_background_task(
                    self._async_read_indexes(sunrise, ids, history), "flore_solaris sunrise energy"
                )
            return None
        deltas = [end - start for end, start in zip(current, history.indexes, strict=True)]
        return _sum(deltas) if all(delta >= 0 for delta in deltas) else None

    async def _async_read_indexes(self, start: datetime, ids: tuple[str, ...], cache: SunriseHistory) -> None:
        try:
            recorder = get_instance(self._hass)
            if not recorder.async_db_ready.done() or not recorder.async_db_ready.result():
                return
            history = await recorder.async_add_executor_job(
                get_significant_states, self._hass, start, start, list(ids)
            )
            indexes = []
            for entity_id in ids:
                states = history.get(entity_id, ())
                state = states[0] if states else None
                if (value := _reading(state, EnergyConverter, UnitOfEnergy.KILO_WATT_HOUR)) is None:
                    return
                indexes.append(value)
            cache.indexes = indexes
            if self._on_ready is not None:
                self._on_ready()
        except SQLAlchemyError:
            LOGGER.debug("Unable to read the energy meters at the day boundary", exc_info=True)
