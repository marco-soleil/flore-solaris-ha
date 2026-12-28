"""Poll each tracker once, regardless of the number of open dashboards."""

from asyncio import Task, TimerHandle, get_running_loop
from datetime import timedelta
import json
import logging
from time import monotonic, time
from typing import Any
from urllib.parse import urlsplit

from aiohttp import CookieJar

from homeassistant.config_entries import ConfigEntry
from homeassistant.components import mqtt
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.exceptions import ConfigEntryAuthFailed, ConfigEntryNotReady
from homeassistant.helpers.aiohttp_client import async_create_clientsession
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .api import TrackerAuthError, TrackerClient, TrackerError, _number, normalize_snapshot
from .const import CONFIG_REFRESH_SECONDS, DOMAIN, POLL_SECONDS
from .energy import EnergyReader, resolve_energy_entities
from .entity_tracker import EntityTrackerCoordinator
from .esp_config import configuration_from_export, light_window
from .mqtt_state import mqtt_snapshot
from .telemetry import (
    actuator_position, cabinet_severity, cloud_readings, diagnostic_targets,
    optimized_cloud_active, parse_information, solar_details,
)

type TrackerConfigEntry = ConfigEntry[TrackerCoordinator | EntityTrackerCoordinator]
LOGGER = logging.getLogger(__name__)
SOLAR_REFRESH_SECONDS = 1800
INFO_REFRESH_SECONDS = 15
CLOUD_DIAGNOSTIC_REFRESH_SECONDS = 30
BATTERY_LOW_SECONDS = 5


def create_client(
    hass: HomeAssistant, address: str, password: str, *, auto_cleanup: bool = True
) -> TrackerClient:
    """Give each device a separate cookie jar, including for IP addresses."""
    session = async_create_clientsession(hass, auto_cleanup=auto_cleanup, cookie_jar=CookieJar(unsafe=True))
    return TrackerClient(session, address, password)


class TrackerCoordinator(DataUpdateCoordinator[dict[str, Any]]):
    """Refresh live telemetry frequently and hardware settings occasionally."""

    def __init__(self, hass: HomeAssistant, entry: TrackerConfigEntry, client: TrackerClient) -> None:
        super().__init__(
            hass,
            LOGGER,
            name=DOMAIN,
            config_entry=entry,
            update_interval=None if entry.data.get("esp_config") else timedelta(seconds=POLL_SECONDS),
            always_update=False,
        )
        self.client = client
        self._options = entry.options
        self._registry = er.async_get(hass)
        self._energy = EnergyReader(hass, self._options)
        entry.async_on_unload(self._energy.async_stop)
        self._wind_peak = None
        self.configuration: tuple[dict[str, Any], dict[str, Any]] | None = None
        self.next_config_refresh = 0.0
        self._solar: dict[str, Any] = {}
        self._next_solar_refresh = 0.0
        self._information: list[dict[str, Any]] = []
        self._info_level = 0
        self._next_info_refresh = 0.0
        self._cloud_diagnostic: dict[str, Any] = {}
        self._next_cloud_diagnostic_refresh = 0.0
        self._cloud_diagnostic_task: Task[None] | None = None
        entry.async_on_unload(self._cancel_cloud_diagnostic)
        self._battery_low_since: float | None = None
        self._mqtt_binding_task: Task | None = None
        self._mqtt_unsubs = []
        self._mqtt_state_topic: str | None = None
        self._mqtt_power_started = False
        self._mqtt_stale_handle: TimerHandle | None = None
        self._light_day = (-1, 0, 10)  # minuit UTC, début de la courbe (s), écart entre points (s)
        self.live_site = None  # envoi vers le site (live_site.py), seulement si l'option est activée
        if imported := entry.data.get("esp_config"):
            self.configuration = configuration_from_export(imported)
            entry.async_on_unload(self._stop_mqtt)

    async def async_start_mqtt(self) -> None:
        """Find this ESP by its ID in MQTT discovery, then subscribe to its state."""
        if not await mqtt.async_wait_for_mqtt_client(self.hass):
            raise ConfigEntryNotReady("MQTT indisponible")
        self._mqtt_unsubs.append(await mqtt.async_subscribe(
            self.hass, "homeassistant/+/+/config", self._mqtt_discovery,
        ))
        # L'ESP renvoie ses fiches discovery quand HA annonce « online ».
        await mqtt.async_publish(self.hass, "homeassistant/status", "online", retain=False)

    @callback
    def _mqtt_discovery(self, message: mqtt.ReceiveMessage) -> None:
        try:
            config = json.loads(message.payload)
        except (ValueError, TypeError):
            return
        if not isinstance(config, dict):
            return
        device = config.get("device")
        ids = device.get("ids", ()) if isinstance(device, dict) else ()
        if not isinstance(ids, list) or not any(
            isinstance(value, str) and value.lower() == self.config_entry.data["esp_config"]["esp"]
            for value in ids
        ):
            return
        topic = config.get("stat_t")
        if not isinstance(topic, str) or not topic.startswith("homeassistant/") or not topic.endswith("_state"):
            return
        if topic == self._mqtt_state_topic or self._mqtt_binding_task is not None:
            return
        self._mqtt_binding_task = self.hass.async_create_task(
            self._bind_mqtt_state(topic, config.get("availability_topic")),
        )

    async def _bind_mqtt_state(self, topic: str, availability: str | None) -> None:
        try:
            self._mqtt_unsubs.append(await mqtt.async_subscribe(self.hass, topic, self._mqtt_message))
            if isinstance(availability, str) and availability:
                self._mqtt_unsubs.append(await mqtt.async_subscribe(self.hass, availability, self._mqtt_availability))
            self._mqtt_state_topic = topic
            if not self._mqtt_power_started:
                name = topic[len("homeassistant/"):-len("_state")]
                if name:
                    from .production_push import start_production_push
                    start_production_push(self.hass, self.config_entry, self.client, f"{name}/PuissanceW")
                    self._mqtt_power_started = True
        finally:
            self._mqtt_binding_task = None

    @callback
    def _mqtt_message(self, message: mqtt.ReceiveMessage) -> None:
        if self.live_site is not None:
            self.live_site.message(message.payload)
        try:
            assert self.configuration is not None
            snapshot, live = mqtt_snapshot(message.payload, *self.configuration, self._latest_point())
        except (TrackerError, ValueError) as err:
            LOGGER.warning("Trame MQTT ignorée pour %s : %s", self.config_entry.title, err)
            return
        now = monotonic()
        sensors = self.configuration[1]
        if self.data is not None:
            for key in ("brightness", "shadow_known"):
                if snapshot.get(key) is None:
                    snapshot[key] = self.data.get(key)
        cabinet_alerts = self._cabinet_alerts(snapshot, sensors, now)
        snapshot["cabinet_alerts"] = cabinet_alerts
        snapshot["cabinet_severity"] = cabinet_severity(cabinet_alerts, snapshot["information"])
        entity_ids = resolve_energy_entities(self._registry, self._options)
        name = message.topic[len("homeassistant/"):-len("_state")]
        mqtt_energy_ids = tuple(
            self._registry.async_get_entity_id("sensor", "mqtt", f"{name}_Canal_{channel}_kWh")
            for channel in (1, 2)
        )
        self.async_set_updated_data({
            **snapshot,
            "address": urlsplit(self.client.address).netloc,
            "received_at": int(time()), "position_valid": True,
            "energy": self._energy.read(entity_ids, live, sensors, mqtt_energy_ids),
        })
        if self._mqtt_stale_handle is not None:
            self._mqtt_stale_handle.cancel()
        self._mqtt_stale_handle = get_running_loop().call_later(65, self._mqtt_stale)

    def _latest_point(self) -> int:
        """N° du point de courbe en cours, comme MajCourbeLuminosite_1s du firmware (fenêtre calculée une fois par jour)."""
        now = int(time())
        midnight = now - now % 86400
        if midnight != self._light_day[0]:
            start, end = light_window(midnight, self.configuration[1])
            self._light_day = (midnight, start, max(10, (end - start) // 1079))
        _, start, step = self._light_day
        return (now - midnight - start) // step

    @callback
    def _mqtt_stale(self) -> None:
        if self.data is not None and self.data.get("position_valid"):
            self.async_set_updated_data({**self.data, "position_valid": False})

    @callback
    def _mqtt_availability(self, message: mqtt.ReceiveMessage) -> None:
        if message.payload == "offline" and self.data is not None:
            self.async_set_updated_data({**self.data, "position_valid": False})

    @callback
    def _stop_mqtt(self) -> None:
        if self._mqtt_binding_task is not None:
            self._mqtt_binding_task.cancel()
        if self._mqtt_stale_handle is not None:
            self._mqtt_stale_handle.cancel()
        while self._mqtt_unsubs:
            self._mqtt_unsubs.pop()()

    async def _read_solar(self, live: dict[str, Any], now: float) -> None:
        if _number(live.get("CalculsCoordSoleil_OK")):
            self._solar = {}
            self._next_solar_refresh = 0
        elif now >= self._next_solar_refresh:
            try:
                self._solar = solar_details(await self.client.read_solar_times())
            except TrackerError:
                self._next_solar_refresh = now + CONFIG_REFRESH_SECONDS
            else:
                self._next_solar_refresh = now + SOLAR_REFRESH_SECONDS

    async def _read_information(self, level: float, now: float) -> None:
        if not level:
            self._information = []
        elif level != self._info_level or now >= self._next_info_refresh:
            try:
                self._information = parse_information(await self.client.read_information())
            except TrackerError:
                if level != self._info_level:
                    self._information = []
            self._next_info_refresh = now + INFO_REFRESH_SECONDS
        self._info_level = level

    def _cancel_cloud_diagnostic(self) -> None:
        if self._cloud_diagnostic_task is not None:
            self._cloud_diagnostic_task.cancel()
            self._cloud_diagnostic_task = None

    def _schedule_cloud_diagnostic(self, message: str, now: float) -> None:
        if not optimized_cloud_active(message):
            self._cancel_cloud_diagnostic()
            self._cloud_diagnostic = {}
            self._next_cloud_diagnostic_refresh = 0.0
        elif now >= self._next_cloud_diagnostic_refresh and (
            self._cloud_diagnostic_task is None or self._cloud_diagnostic_task.done()
        ):
            self._cloud_diagnostic_task = self.hass.async_create_background_task(
                self._async_read_cloud_diagnostic(), "flore_solaris cloud diagnostic"
            )

    async def _async_read_cloud_diagnostic(self) -> None:
        try:
            self._cloud_diagnostic = await self.client.read_diagnostic()
        except TrackerError:
            self._cloud_diagnostic = {}
            self._next_cloud_diagnostic_refresh = monotonic() + CONFIG_REFRESH_SECONDS
        else:
            self._next_cloud_diagnostic_refresh = monotonic() + CLOUD_DIAGNOSTIC_REFRESH_SECONDS

    def _cabinet_alerts(self, snapshot: dict[str, Any], sensors: dict[str, Any], now: float) -> list[str]:
        alerts = []
        temperature = snapshot["enclosure_temperature"]
        temperature_limit = _number(sensors.get("AlerteTemperatureCoffret"))
        if temperature is not None and temperature_limit is not None and temperature > temperature_limit:
            alerts.append("enclosure_temperature")
        voltage = snapshot["voltage"]
        voltage_limit = _number(sensors.get("SeuilAlerteBatt_V"))
        if voltage is not None and voltage_limit is not None and 0 < voltage < voltage_limit:
            if self._battery_low_since is None:
                self._battery_low_since = now
            elif now - self._battery_low_since >= BATTERY_LOW_SECONDS:
                alerts.append("voltage")
        else:
            self._battery_low_since = None
        wifi = snapshot["wifi_signal"]
        if wifi is not None and wifi <= -90:
            alerts.append("wifi_signal")
        return alerts

    async def _async_update_data(self) -> dict[str, Any]:
        try:
            if self.config_entry.data.get("esp_config"):
                raise UpdateFailed("Les données de ce traqueur arrivent uniquement par MQTT")
            imported = self.config_entry.data.get("esp_config")
            refresh = self.configuration is None or (not imported and monotonic() >= self.next_config_refresh)
            if refresh:
                try:
                    self.configuration = (
                        configuration_from_export(imported) if imported else await self.client.read_configuration()
                    )
                    self.next_config_refresh = monotonic() + CONFIG_REFRESH_SECONDS
                except TrackerAuthError:
                    raise
                except TrackerError:
                    if self.configuration is None:
                        raise
                    self.next_config_refresh = monotonic() + POLL_SECONDS * 5
            live = await self.client.read_live()
            receipt = int(time())
            snapshot = normalize_snapshot(*self.configuration, live)
            now = monotonic()
            await self._read_solar(live, now)
            await self._read_information(snapshot["info_level"] or 0, now)
            self._schedule_cloud_diagnostic(snapshot["message"], now)
            cabinet_alerts = self._cabinet_alerts(snapshot, self.configuration[1], now)
            if not snapshot["wind_source"]:
                self._wind_peak = None
            elif refresh:
                try:
                    self._wind_peak = await self.client.read_wind_peak()
                except TrackerError:
                    self._wind_peak = None
            entity_ids = resolve_energy_entities(self._registry, self._options)
            return {
                **snapshot,
                **self._solar,
                "address": urlsplit(self.client.address).netloc,
                "received_at": receipt,
                "position_valid": True,
                "horizontal_actuator": actuator_position(live.get("DecomptePositionHoriz")),
                "vertical_actuator": actuator_position(live.get("DecomptePositionVert")),
                "information": self._information,
                "diagnostics": diagnostic_targets(snapshot, self._information),
                "cloud_light": cloud_readings(self._cloud_diagnostic, live),
                "cabinet_alerts": cabinet_alerts,
                "cabinet_severity": cabinet_severity(cabinet_alerts, self._information),
                "wind_peak": self._wind_peak,
                "energy": self._energy.read(entity_ids, live, self.configuration[1]),
            }
        except TrackerAuthError as err:
            raise ConfigEntryAuthFailed(str(err)) from err
        except TrackerError as err:
            raise UpdateFailed(str(err)) from err
