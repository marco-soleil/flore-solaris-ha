"""Poll each tracker once, regardless of the number of open dashboards."""

from asyncio import Task
from datetime import timedelta
import logging
from time import monotonic, time
from typing import Any
from urllib.parse import urlsplit

from aiohttp import CookieJar

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er
from homeassistant.exceptions import ConfigEntryAuthFailed
from homeassistant.helpers.aiohttp_client import async_create_clientsession
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .api import TrackerAuthError, TrackerClient, TrackerError, _number, normalize_snapshot
from .const import CONFIG_REFRESH_SECONDS, DOMAIN, POLL_SECONDS
from .energy import EnergyReader, resolve_energy_entities
from .entity_tracker import EntityTrackerCoordinator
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
            update_interval=timedelta(seconds=POLL_SECONDS),
            always_update=False,
        )
        self.client = client
        self._options = entry.options
        self._registry = er.async_get(hass)
        self._energy = EnergyReader(hass, self._options)
        entry.async_on_unload(self._energy.async_stop)
        self._wind_peak = None
        self.configuration: tuple[dict[str, Any], dict[str, Any]] | None = None
        self._mdns: str | None = None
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
            refresh = self.configuration is None or monotonic() >= self.next_config_refresh
            if refresh:
                try:
                    self.configuration = await self.client.read_configuration()
                    self.next_config_refresh = monotonic() + CONFIG_REFRESH_SECONDS
                    try:
                        self._mdns = await self.client.read_mdns()
                    except TrackerError:
                        self._mdns = None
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
                "mdns": self._mdns,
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
