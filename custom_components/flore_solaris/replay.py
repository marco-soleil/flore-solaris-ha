"""Données du film : archives de l'appli, jours gardés par l'ESP, points reçus par MQTT, ou historique HA (dix jours)."""

from __future__ import annotations

import asyncio
from datetime import date, datetime, time, timedelta, timezone
from functools import partial
from zoneinfo import ZoneInfo

import aiohttp
from homeassistant.components.http import HomeAssistantView
from homeassistant.components.recorder.history import get_significant_states
from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.event import async_track_utc_time_change
from homeassistant.helpers.recorder import get_instance
from sqlalchemy.exc import SQLAlchemyError

from . import archive
from .api import TrackerError
from .const import DOMAIN
from .coordinator import TrackerCoordinator
from .esp_config import light_window

FIELDS = (
    "tracker_azimuth", "tracker_elevation", "sun_azimuth", "sun_elevation",
    "brightness", "brightness_unit", "replay_light", "energy", "message_color", "message",
    "automatic", "safety", "alarm", "horizontal_active", "vertical_active",
    "tracking_type", "endstops", "wind", "wind_peak", "wind_bearing",
    "temperature", "humidity", "pressure", "historic_weather",
    "shadow_known", "mqtt_event_c", "mqtt_event_k", "mqtt_event_j",
)


class ReplayView(HomeAssistantView):
    """Authenticated replay data for a configured monitor entity."""

    url = "/api/flore_solaris/replay/{entity_id}/{day}"
    name = "api:flore_solaris:replay"
    requires_auth = True

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass

    async def get(self, request, entity_id: str, day: str):
        state = self.hass.states.get(entity_id)
        if not state or state.attributes.get("flore_solaris") is not True:
            return self.json_message("Traqueur introuvable", status_code=404)
        try:
            selected = date.fromisoformat(day)
            tz = ZoneInfo(self.hass.config.time_zone)
        except (ValueError, KeyError):
            return self.json_message("Date invalide", status_code=400)
        today = datetime.now(tz).date()
        entry_id = state.attributes.get("terrain_entry_id")
        entry = self.hass.config_entries.async_get_entry(entry_id) if entry_id else None
        archived = None
        if entry and entry.data.get("esp_config") and selected < today:
            archived = await self.hass.async_add_executor_job(archive.lire, self.hass, entry.entry_id, selected)
        if selected > today or (archived is None and selected < today - timedelta(days=9)):
            return self.json_message("Jour non gardé", status_code=400)

        rows = await history_rows(self.hass, entity_id, selected, tz)
        coordinator = entry.runtime_data if entry else None
        extra = {}  # réglages joints aussi à l'historique HA : états et butées comme le film de l'ESP
        if isinstance(coordinator, TrackerCoordinator):
            motors, sensors = coordinator.configuration or ({}, {})
            config = {
                "motors": {key: motors.get(key) for key in ("TypeDeSuivi", "FdcTypeH", "FdcTypeV", "ChoixPos_PourGarage")},
                "sensors": {key: sensors.get(key) for key in (
                    "latitude", "longitude", "JSY_Libelles", "OptimProdDesactivee",
                    "DureeDepuisPositionNuage", "OptimConfig", "TypeCapteurSolaire", "Altitude_site_m",
                )},
            }
            extra = dict(config)
            if archived:
                return self.json({"source": "tracker", "day": day, **archived, **config, "history_rows": rows or []})
            if imported := entry.data.get("esp_config"):
                # Fichier de config importé : le film est rebâti avec les points reçus par MQTT, comme sur l'ESP.
                extra["static"] = _film_static(imported["settings"], int(datetime.combine(selected, time.min, timezone.utc).timestamp()))
                film = _mqtt_film(rows or [], imported["settings"], selected)
                if film:
                    return self.json({"source": "tracker", "day": day, **film, **config, "history_rows": rows})
            else:
                # L'ESP garde les points exacts du jour, de la veille et de l'avant-veille (jours UTC).
                delta = (datetime.now(timezone.utc).date() - selected).days
                if 0 <= delta <= 2:
                    try:
                        path = "data_stats_lum.json?z=1" if delta == 0 else f"data_stats_lum.json?j={delta}"
                        samples = await coordinator.client.get_json(path)
                        stamp = samples.get("J")
                        stored_day = datetime.fromtimestamp(stamp, timezone.utc).date() if isinstance(stamp, (int, float)) and stamp > 0 else None
                        if isinstance(samples.get("Z"), str) and samples["Z"] and (delta == 0 or stored_day == selected):
                            static, messages = await asyncio.gather(
                                coordinator.client.read_solar_times(), coordinator.client.read_saved_messages(),
                                return_exceptions=True,
                            )
                            return self.json({
                                "source": "tracker", "day": day, "samples": samples,
                                "static": static if isinstance(static, dict) else {}, **config,
                                "messages": messages if isinstance(messages, str) else "",
                                "history_rows": rows or [],
                            })
                    except (TrackerError, ValueError, OverflowError):
                        pass

        if rows is None:
            return self.json_message("Historique HA indisponible", status_code=503)
        sensors = coordinator.configuration[1] if isinstance(coordinator, TrackerCoordinator) and coordinator.configuration else {}
        return self.json({"source": "ha", "day": day, "rows": rows, **extra,
                          "position": {"latitude": sensors.get("latitude"), "longitude": sensors.get("longitude")}})


class ReplayDaysView(HomeAssistantView):
    """Journées archivées d'un traqueur, pour le calendrier du Replay."""

    url = "/api/flore_solaris/replay/{entity_id}"
    name = "api:flore_solaris:replay_days"
    requires_auth = True

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass

    async def get(self, request, entity_id: str):
        state = self.hass.states.get(entity_id)
        if not state or state.attributes.get("flore_solaris") is not True:
            return self.json_message("Traqueur introuvable", status_code=404)
        entry_id = state.attributes.get("terrain_entry_id")
        days = await self.hass.async_add_executor_job(archive.jours, self.hass, entry_id) if entry_id else []
        return self.json({"days": days})


async def history_rows(hass: HomeAssistant, entity_id: str, selected: date, tz: ZoneInfo) -> list | None:
    recorder = get_instance(hass)
    if not recorder.async_db_ready.done() or not recorder.async_db_ready.result():
        return None
    start = datetime.combine(selected, time.min, tz)
    end = start + timedelta(days=1)
    registry = er.async_get(hass)
    monitor = registry.async_get(entity_id)
    replay_id = None
    if monitor and monitor.unique_id.endswith("_monitor"):
        replay_id = registry.async_get_entity_id(
            "sensor", "flore_solaris", f"{monitor.unique_id[:-8]}_replay"
        )
    ids = [replay_id or entity_id]
    try:
        history = await recorder.async_add_executor_job(
            partial(get_significant_states, hass, start, end, ids, significant_changes_only=False)
        )
    except SQLAlchemyError:
        return None
    rows = []
    previous_minute = None
    for item in history.get(ids[0], ()):
        instant = item.last_updated
        if not start <= instant.astimezone(tz) < end:
            continue
        minute = int(instant.timestamp() // 60)
        attrs = {key: item.attributes.get(key) for key in FIELDS}
        has_event = any(attrs.get(key) for key in ("mqtt_event_c", "mqtt_event_k", "mqtt_event_j"))
        previous_has_event = rows and any(rows[-1][1].get(key) for key in ("mqtt_event_c", "mqtt_event_k", "mqtt_event_j"))
        if minute == previous_minute and not has_event and not previous_has_event:
            rows[-1] = [int(instant.timestamp()), attrs]
        else:
            rows.append([int(instant.timestamp()), attrs])
            previous_minute = minute
    return rows


def _mqtt_film(rows: list, settings: dict, selected: date) -> dict | None:
    """Rebâtit /data_stats_lum.json avec les événements MQTT c, k, j (rangés par n°, sans doublon)."""
    midnight = int(datetime.combine(selected, time.min, timezone.utc).timestamp())
    points: dict[int, tuple[str, str]] = {}
    slices: dict[int, str] = {}
    journal: dict[str, None] = {}
    for stamp, attrs in rows:
        if stamp < midnight:  # reçu avant minuit UTC : point de la veille
            continue
        n, _, value = str(attrs.get("mqtt_event_c") or "").partition(",")
        light, _, position = value.partition(",")
        if n.isdigit() and light.isdigit() and len(position) in (4, 8):
            points[int(n)] = (light, position)
        n, _, factors = str(attrs.get("mqtt_event_k") or "").partition(",")
        if n.isdigit() and len(factors) == 4:
            slices[int(n)] = factors
        if line := attrs.get("mqtt_event_j"):
            journal[line] = None
    if not points:
        return None
    start, end = light_window(midnight, settings)
    count = max(points) + 1
    watts = any(len(position) == 8 for _, position in points.values())
    empty = ("0", "FF00" + "0000" * watts)  # point non reçu : comme un point sans mesure sur l'ESP
    samples = [points.get(n, empty) for n in range(count)]
    film = {
        "C": ",".join(light for light, _ in samples),
        "Z": "".join(position.ljust(8 if watts else 4, "0") for _, position in samples),
        "I": count, "D": start, "F": end,
        "K": "".join(slices.get(t, "0000") for t in range(-(-(end - start) // 300))),
    }
    if selected != datetime.now(timezone.utc).date():
        film["J"] = midnight  # jour terminé ; sans J, la carte arrête le film à l'heure actuelle
    return {"samples": film, "static": _film_static(settings, midnight), "messages": "|".join(journal)}


def _film_static(settings: dict, midnight: int) -> dict:
    """Limites, durées des vérins et seuil de lumière du fichier de config, comme data_sun_static.json."""
    if settings.get("AxesCombines") == "1":
        azimuths = [float(v) for v in settings.get("CoinAzimut", "0").split(",")]
        elevations = [float(v) for v in settings.get("CoinElevation", "0").split(",")]
        limits = (min(elevations), max(elevations), min(azimuths), max(azimuths))
    else:
        limits = tuple(float(settings.get(key, 0)) for key in ("LimiteBasse", "LimiteHaute", "LimiteGauche", "LimiteDroite"))
    static = dict(zip(("LimiteBasse", "LimiteHaute", "LimiteEst", "LimiteOuest"), map(round, limits)))
    static |= {"DATE_UTC": midnight, "DureeHoriz": settings.get("DureeHoriz"), "DureeVerti": settings.get("DureeVerti"),
               "SeuilLum": settings.get("SeuilLumNuage")}  # firmware : SeuilLum = SeuilLumNuage (data_sun_static.json)
    return static


METEO = "cloud_cover,precipitation,wind_speed_10m,relative_humidity_2m,wind_direction_10m,temperature_2m,pressure_msl,weather_code,is_day"


def start_archives(hass: HomeAssistant, entry) -> None:
    """Chaque nuit à 01 h 05 UTC, et une fois au démarrage : archive les jours terminés encore dans l'historique HA.

    L'effacement des jours trop anciens n'a lieu que la nuit : une durée baissée par erreur se corrige avant.
    """
    async def passage(purge: bool) -> None:
        tz = ZoneInfo(hass.config.time_zone)
        today = datetime.now(tz).date()
        faits = set(await hass.async_add_executor_job(archive.jours, hass, entry.entry_id))
        for age in range(9, 0, -1):  # l'historique HA garde 10 jours
            day = today - timedelta(days=age)
            if day.isoformat() not in faits:
                await _archiver(hass, entry, day, tz)
        if purge:
            keep = archive.jours_gardes(entry.options.get("replay_months", archive.MOIS_DEFAUT))
            await hass.async_add_executor_job(archive.purger, hass, entry.entry_id, today - timedelta(days=keep))

    async def nuit(_now) -> None:
        await passage(True)

    entry.async_on_unload(async_track_utc_time_change(hass, nuit, hour=1, minute=5, second=0))
    entry.async_create_background_task(hass, passage(False), f"{DOMAIN} archives")


async def _archiver(hass: HomeAssistant, entry, day: date, tz: ZoneInfo) -> None:
    """Même film que le Replay du jour (points MQTT), plus la météo au quart d'heure d'Open-Meteo."""
    monitor = er.async_get(hass).async_get_entity_id("sensor", DOMAIN, f"{entry.unique_id or entry.entry_id}_monitor")
    settings = entry.data["esp_config"]["settings"]
    film = _mqtt_film(await history_rows(hass, monitor, day, tz) or [], settings, day) if monitor else None
    if not film:
        return  # aucun point reçu ce jour-là (Home Assistant arrêté) : rien à garder
    film["weather"] = await _meteo(hass, settings, day)
    await hass.async_add_executor_job(archive.ecrire, hass, entry.entry_id, day, film)


async def _meteo(hass: HomeAssistant, settings: dict, day: date) -> dict | None:
    """96 quarts d'heure du jour, mêmes champs et même arrondi de position que la carte ; None si pas de réponse."""
    rounded = lambda value: f"{round(float(value) * 20) / 20:.2f}"
    params = {"latitude": rounded(settings["latitude"]), "longitude": rounded(settings["longitude"]), "minutely_15": METEO,
              "start_date": day.isoformat(), "end_date": day.isoformat(), "timezone": "GMT", "timeformat": "unixtime"}
    try:
        async with async_get_clientsession(hass).get(
            "https://api.open-meteo.com/v1/forecast", params=params, timeout=aiohttp.ClientTimeout(total=20)
        ) as response:
            return (await response.json()).get("minutely_15") if response.status == 200 else None
    except (aiohttp.ClientError, TimeoutError, ValueError):
        return None
