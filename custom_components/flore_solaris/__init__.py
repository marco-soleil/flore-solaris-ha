"""Home Assistant connector and dashboard resource for Flore Solaris."""

from __future__ import annotations

from pathlib import Path

from homeassistant.components.frontend import add_extra_js_url
from homeassistant.components.http import StaticPathConfig
from homeassistant.const import CONF_PASSWORD, Platform
from homeassistant.core import HomeAssistant
from homeassistant.helpers.typing import ConfigType

from .const import CONF_ADDRESS, FRONTEND_PATH
from .coordinator import TrackerConfigEntry, TrackerCoordinator, create_client

PLATFORMS = [Platform.SENSOR]


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Register the bundled dashboard card once for all trackers."""
    folder = str(Path(__file__).parent / "frontend")
    await hass.http.async_register_static_paths([StaticPathConfig(FRONTEND_PATH, folder, False)])
    add_extra_js_url(hass, f"{FRONTEND_PATH}/flore-solaris-card.js?v=0.1.0")
    return True


async def async_setup_entry(hass: HomeAssistant, entry: TrackerConfigEntry) -> bool:
    """Set up a tracker from the configuration UI."""
    client = create_client(hass, entry.data[CONF_ADDRESS], entry.data.get(CONF_PASSWORD, ""))
    coordinator = TrackerCoordinator(hass, entry, client)
    await coordinator.async_config_entry_first_refresh()
    entry.runtime_data = coordinator
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: TrackerConfigEntry) -> bool:
    """Unload the tracker and stop polling."""
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
