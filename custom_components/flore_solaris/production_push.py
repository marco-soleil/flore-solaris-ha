"""Envoie au traqueur sans JSY les W des capteurs de puissance choisis dans les options.

Sujet MQTT : <nom MQTT du traqueur>/PuissanceW, message gardé (retain), W entiers.
Le firmware n'écoute ce sujet que sans JSY ; il s'en sert pour le film (lumière / production).
"""

from __future__ import annotations

from asyncio import Lock
from collections.abc import Callable
import logging

from homeassistant.components import mqtt
from homeassistant.const import UnitOfPower
from homeassistant.core import Event, HomeAssistant, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.event import async_track_state_change_event
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util.hass_dict import HassKey
from homeassistant.util.unit_conversion import PowerConverter

from .api import TrackerClient, TrackerError
from .const import CONF_ENERGY_SOURCE, CONF_POWER_ENTITIES, DOMAIN
from .coordinator import TrackerConfigEntry
from .energy import _reading

LOGGER = logging.getLogger(__name__)
HA_STATUS_TOPIC = "homeassistant/status"
ACTIVE_PUSHES: HassKey[dict[str, ProductionPush]] = HassKey(f"{DOMAIN}_production_pushes")


def start_production_push(hass: HomeAssistant, entry: TrackerConfigEntry, client: TrackerClient,
                          topic: str | None = None) -> None:
    """Envoie les W des capteurs du canal 1 si la source HA peut servir sans JSY."""
    if entry.options.get(CONF_ENERGY_SOURCE, "auto") not in ("auto", "entities") or not entry.options.get(CONF_POWER_ENTITIES):
        return
    entry.async_create_background_task(hass, _async_run(hass, entry, client, topic), "flore_solaris_production_push")


async def _async_run(hass: HomeAssistant, entry: TrackerConfigEntry, client: TrackerClient,
                     topic: str | None) -> None:
    if not await mqtt.async_wait_for_mqtt_client(hass):
        LOGGER.info("MQTT non disponible : les W de production ne sont pas envoyés au traqueur")
        return
    if topic is None:
        try:
            mqtt_name = (await client.read_mqtt_name()).strip()
        except TrackerError as err:
            LOGGER.warning("Nom MQTT du traqueur illisible, W de production non envoyés : %s", err)
            return
        if not mqtt_name:
            LOGGER.warning("Le traqueur n'a pas de nom MQTT, W de production non envoyés")
            return
        topic = f"{mqtt_name}/PuissanceW"
    registry = er.async_get(hass)
    references = entry.options.get(CONF_POWER_ENTITIES, ())
    push = ProductionPush(hass, topic, [er.async_resolve_entity_id(registry, ref) for ref in references])
    entry.async_on_unload(push.async_stop)
    hass.data.setdefault(ACTIVE_PUSHES, {})[entry.entry_id] = push
    await push.async_start()


async def stop_production_push(hass: HomeAssistant, entry: TrackerConfigEntry) -> None:
    """Remet à zéro la valeur MQTT gardée quand l'intégration s'arrête."""
    push = hass.data.get(ACTIVE_PUSHES, {}).pop(entry.entry_id, None)
    if push is not None:
        await push.async_clear()


class ProductionPush:
    """Publie la somme des W, en entier ; capteur absent, illisible ou total négatif = 0 (règle du firmware)."""

    def __init__(self, hass: HomeAssistant, topic: str, entity_ids: list[str | None]) -> None:
        self._hass = hass
        self._topic = topic
        self._entity_ids = entity_ids
        self._last: int | None = None
        self._unsubs: list[Callable[[], None]] = []
        self._lock = Lock()
        self._stopped = False

    async def async_start(self) -> None:
        tracked = [entity_id for entity_id in self._entity_ids if entity_id is not None]
        if tracked:
            self._unsubs.append(async_track_state_change_event(self._hass, tracked, self._changed))
        # Au retour de HA (« online »), le traqueur est à 0 W depuis le « offline » : on renvoie la valeur.
        unsubscribe = await mqtt.async_subscribe(self._hass, HA_STATUS_TOPIC, self._ha_status)
        if self._stopped:
            unsubscribe()
            return
        self._unsubs.append(unsubscribe)
        await self._async_publish(force=True)

    @callback
    def async_stop(self) -> None:
        self._stopped = True
        while self._unsubs:
            self._unsubs.pop()()

    async def async_clear(self) -> None:
        self.async_stop()
        async with self._lock:
            try:
                await mqtt.async_publish(self._hass, self._topic, "0", retain=True)
            except HomeAssistantError as err:
                LOGGER.warning("Impossible de remettre %s à 0 W : %s", self._topic, err)

    def _watts(self) -> int:
        values = [
            _reading(self._hass.states.get(entity_id), PowerConverter, UnitOfPower.WATT) if entity_id else None
            for entity_id in self._entity_ids
        ]
        if not values or None in values:
            return 0
        return max(int(sum(values)), 0)

    async def _async_publish(self, force: bool = False) -> None:
        async with self._lock:
            if self._stopped:
                return
            watts = self._watts()
            if watts == self._last and not force:
                return
            try:
                await mqtt.async_publish(self._hass, self._topic, str(watts), retain=True)
            except HomeAssistantError as err:
                LOGGER.warning("Impossible d'envoyer les W sur %s : %s", self._topic, err)
            else:
                self._last = watts

    @callback
    def _changed(self, event: Event) -> None:
        self._hass.async_create_task(self._async_publish())

    @callback
    def _ha_status(self, message: mqtt.ReceiveMessage) -> None:
        if message.payload == "online":
            self._hass.async_create_task(self._async_publish(force=True))
