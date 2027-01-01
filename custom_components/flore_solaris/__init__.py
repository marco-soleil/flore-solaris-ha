"""Home Assistant connector and dashboard resource for Flore Solaris."""

from __future__ import annotations

from pathlib import Path

from homeassistant.components import frontend, panel_custom
from homeassistant.components.http import StaticPathConfig
from homeassistant.const import CONF_PASSWORD, Platform
from homeassistant.core import HomeAssistant
from homeassistant.helpers.typing import ConfigType
from homeassistant.util.hass_dict import HassKey

from .const import CONF_ADDRESS, CONF_ENTITIES, DOMAIN, FRONTEND_PATH
from .config_upload import ESPConfigUploadView
from .coordinator import TrackerConfigEntry, TrackerCoordinator, create_client
from .entity_tracker import EntityTrackerCoordinator
from .live_site import LiveSite
from .production_push import start_production_push, stop_production_push
from .terrain import TerrainView
from .replay import ReplayDaysView, ReplayView, start_archives

PLATFORMS = [Platform.SENSOR]
FRONTEND_MODULE = f"{FRONTEND_PATH}/flore-solaris-card.js?v=0.1.42"
LOADED_ENTRIES: HassKey[set[str]] = HassKey(f"{DOMAIN}_loaded_entries")


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Register the bundled dashboard card once for all trackers."""
    folder = str(Path(__file__).parent / "frontend")
    await hass.http.async_register_static_paths([StaticPathConfig(FRONTEND_PATH, folder, False)])
    hass.http.register_view(TerrainView(hass))
    hass.http.register_view(ReplayView(hass))
    hass.http.register_view(ReplayDaysView(hass))
    hass.http.register_view(ESPConfigUploadView(hass))
    frontend.add_extra_js_url(hass, FRONTEND_MODULE)
    hass.data[LOADED_ENTRIES] = set()
    return True


async def async_setup_entry(hass: HomeAssistant, entry: TrackerConfigEntry) -> bool:
    """Set up a tracker from the configuration UI."""
    coordinator: TrackerCoordinator | EntityTrackerCoordinator
    if CONF_ENTITIES in entry.data:
        coordinator = EntityTrackerCoordinator(hass, entry)
        entry.async_on_unload(coordinator.async_stop)
        coordinator.async_start()
    else:
        client = create_client(hass, entry.data[CONF_ADDRESS], entry.data.get(CONF_PASSWORD, ""))
        coordinator = TrackerCoordinator(hass, entry, client)
        if entry.data.get("esp_config"):
            if entry.options.get("site_send") and entry.options.get("site_url"):
                coordinator.live_site = LiveSite(hass, entry, entry.options["site_url"], entry.options.get("site_key", ""))
            await coordinator.async_start_mqtt()
            start_archives(hass, entry)
        else:
            await coordinator.async_config_entry_first_refresh()
            start_production_push(hass, entry, client)  # ancien parcours HTTP
    entry.runtime_data = coordinator
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)

    loaded_entries = hass.data[LOADED_ENTRIES]
    if not loaded_entries:
        await panel_custom.async_register_panel(
            hass,
            frontend_url_path=DOMAIN,
            webcomponent_name="flore-solaris-panel",
            sidebar_title="Flore Solaris",
            sidebar_icon="mdi:solar-power",
            module_url=FRONTEND_MODULE,
        )
    loaded_entries.add(entry.entry_id)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: TrackerConfigEntry) -> bool:
    """Unload the tracker and stop polling."""
    if not await hass.config_entries.async_unload_platforms(entry, PLATFORMS):
        return False
    await stop_production_push(hass, entry)
    loaded_entries = hass.data[LOADED_ENTRIES]
    loaded_entries.discard(entry.entry_id)
    if not loaded_entries:
        frontend.async_remove_panel(hass, DOMAIN)
    return True
