"""Use the on-board meter or total the power and energy entities selected in HA."""

from collections.abc import Mapping
from math import fsum
from typing import Any

from homeassistant.const import ATTR_UNIT_OF_MEASUREMENT, UnitOfEnergy, UnitOfPower
from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er
from homeassistant.util.unit_conversion import EnergyConverter, PowerConverter

from .api import _number
from .const import CONF_ENERGY_ENTITIES, CONF_ENERGY_SOURCE, CONF_POWER_ENTITIES

ENERGY_FIELDS = (CONF_POWER_ENTITIES, CONF_ENERGY_ENTITIES)


def resolve_energy_entities(registry: er.EntityRegistry, options: Mapping[str, Any]) -> dict[str, list[str | None]]:
    """Keep missing references so a partial sum is never shown as the total."""
    return {
        field: [er.async_resolve_entity_id(registry, ref) for ref in options.get(field, ())]
        for field in ENERGY_FIELDS
    }


def _total(hass: HomeAssistant, entity_ids: list[str | None], converter, target: str) -> float | None:
    if not entity_ids:
        return None

    values = []
    for entity_id in entity_ids:
        if entity_id is None or (state := hass.states.get(entity_id)) is None:
            return None
        value = _number(state.state)
        unit = state.attributes.get(ATTR_UNIT_OF_MEASUREMENT)
        if value is None or unit not in converter.VALID_UNITS:
            return None
        converted = _number(converter.convert(value, unit, target))
        if converted is None:
            return None
        values.append(converted)
    try:
        return fsum(values)
    except OverflowError:
        return None


def resolve_energy(
    hass: HomeAssistant,
    options: Mapping[str, Any],
    entity_ids: dict[str, list[str | None]],
    live: Mapping[str, Any] | None = None,
) -> dict[str, Any] | None:
    source = options.get(CONF_ENERGY_SOURCE, "auto")
    if source == "none":
        return None

    if live is not None and source != "entities":
        channel = 2 if source == "jsy_2" else 1
        power = _number(live.get(f"PW{channel}"))
        energy_wh = _number(live.get(f"EJ{channel}"))
        if power is not None or energy_wh is not None:
            return {
                "power": power,
                "energy": energy_wh / 1000 if energy_wh is not None else None,
                "daily": True,
                "channel": channel,
            }

    power = _total(hass, entity_ids[CONF_POWER_ENTITIES], PowerConverter, UnitOfPower.WATT)
    energy = _total(hass, entity_ids[CONF_ENERGY_ENTITIES], EnergyConverter, UnitOfEnergy.KILO_WATT_HOUR)
    if power is None and energy is None:
        return None
    return {"power": power, "energy": energy, "daily": False, "channel": None}
