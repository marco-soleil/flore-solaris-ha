"""Load IGN elevation grids only when the user selects IGN terrain."""

from __future__ import annotations

import asyncio
import math
from typing import Any

from aiohttp import ClientError
from homeassistant.components.http import HomeAssistantView
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .coordinator import TrackerCoordinator

IGN_URL = "https://data.geopf.fr/altimetrie/1.0/calcul/alti/rest/elevation.json"


def coordinates(config: dict[str, Any]) -> tuple[float, float] | None:
    """Return the GPS position supplied by the native tracker configuration."""
    try:
        latitude, longitude = float(config["latitude"]), float(config["longitude"])
    except (KeyError, ValueError, TypeError):
        return None
    if not (-90 <= latitude <= 90 and -180 <= longitude <= 180):
        return None
    if latitude == 0 and longitude == 0:
        return None
    return latitude, longitude


async def grid(hass: HomeAssistant, latitude: float, longitude: float,
               size: int, step: int) -> dict[str, Any]:
    """Ask IGN for a north-up square elevation grid."""
    half = (size - 1) / 2
    latitudes, longitudes = [], []
    for row in range(size):
        for column in range(size):
            latitudes.append(f"{latitude + (half - row) * step / 111320:.7f}")
            longitudes.append(f"{longitude + (column - half) * step / (111320 * math.cos(math.radians(latitude))):.7f}")
    values = []
    session = async_get_clientsession(hass)
    for start in range(0, len(latitudes), 250):
        payload = {
            "lon": "|".join(longitudes[start:start + 250]),
            "lat": "|".join(latitudes[start:start + 250]),
            "resource": "ign_rge_alti_wld", "delimiter": "|",
            "indent": "false", "measures": "false", "zonly": "true",
        }
        async with asyncio.timeout(25):
            async with session.post(IGN_URL, json=payload) as response:
                response.raise_for_status()
                data = await response.json()
        await asyncio.sleep(.22)
        chunk = data.get("elevations", data) if isinstance(data, dict) else data
        if not isinstance(chunk, list) or len(chunk) != len(latitudes[start:start + 250]):
            raise ValueError("Réponse altimétrique IGN incomplète")
        values.extend(float(item["z"] if isinstance(item, dict) else item) for item in chunk)
    if any(not math.isfinite(value) or value <= -99999 for value in values):
        raise ValueError("Altitude IGN indisponible")
    return {"size": size, "step_m": step, "altitudes_m": values}


class TerrainView(HomeAssistantView):
    """Return cached terrain for a configured native Flore Solaris tracker."""

    url = "/api/flore_solaris/terrain/{entry_id}"
    name = "api:flore_solaris:terrain"
    requires_auth = True

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass
        self.cache: dict[tuple[float, float], dict[str, Any]] = {}
        self.locks: dict[tuple[float, float], asyncio.Lock] = {}

    async def get(self, request, entry_id: str):
        entry = self.hass.config_entries.async_get_entry(entry_id)
        if not entry or not isinstance(entry.runtime_data, TrackerCoordinator):
            return self.json_message("Traqueur Flore Solaris introuvable", status_code=404)
        config = entry.runtime_data.configuration
        position = coordinates(config[1]) if config else None
        if not position:
            return self.json_message("Coordonnées du traqueur indisponibles", status_code=404)
        async with self.locks.setdefault(position, asyncio.Lock()):
            if position not in self.cache:
                try:
                    latitude, longitude = position
                    close = await grid(self.hass, latitude, longitude, 11, 25)
                    middle = await grid(self.hass, latitude, longitude, 17, 125)
                    outer = await grid(self.hass, latitude, longitude, 29, 250)
                    self.cache[position] = {"close": close, "middle": middle, "outer": outer}
                except (ClientError, TimeoutError, ValueError, KeyError) as error:
                    return self.json_message(f"Relief IGN indisponible : {error}", status_code=503)
        return self.json(self.cache[position])
