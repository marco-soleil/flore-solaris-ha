"""Poll each tracker once, regardless of the number of open dashboards."""

from datetime import timedelta
import logging
from time import monotonic
from typing import Any

from aiohttp import CookieJar

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryAuthFailed
from homeassistant.helpers.aiohttp_client import async_create_clientsession
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .api import TrackerAuthError, TrackerClient, TrackerError, normalize_snapshot
from .const import CONFIG_REFRESH_SECONDS, DOMAIN, POLL_SECONDS
from .entity_tracker import EntityTrackerCoordinator

type TrackerConfigEntry = ConfigEntry[TrackerCoordinator | EntityTrackerCoordinator]
LOGGER = logging.getLogger(__name__)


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
        self.configuration: tuple[dict[str, Any], dict[str, Any]] | None = None
        self.next_config_refresh = 0.0

    async def _async_update_data(self) -> dict[str, Any]:
        try:
            if self.configuration is None or monotonic() >= self.next_config_refresh:
                try:
                    self.configuration = await self.client.read_configuration()
                    self.next_config_refresh = monotonic() + CONFIG_REFRESH_SECONDS
                except TrackerAuthError:
                    raise
                except TrackerError:
                    if self.configuration is None:
                        raise
                    self.next_config_refresh = monotonic() + POLL_SECONDS * 5
            return normalize_snapshot(*self.configuration, await self.client.read_live())
        except TrackerAuthError as err:
            raise ConfigEntryAuthFailed(str(err)) from err
        except TrackerError as err:
            raise UpdateFailed(str(err)) from err
