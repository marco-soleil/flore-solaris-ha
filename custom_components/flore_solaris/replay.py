"""Read the tracker's three saved days or Home Assistant's ten-day history."""

from __future__ import annotations

import asyncio
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

from homeassistant.components.http import HomeAssistantView
from homeassistant.components.recorder.history import get_significant_states
from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.recorder import get_instance
from sqlalchemy.exc import SQLAlchemyError

from .api import TrackerError
from .coordinator import TrackerCoordinator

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
        if selected > today or selected < today - timedelta(days=9):
            return self.json_message("Choisir un jour parmi les dix derniers", status_code=400)

        rows = await self._history_rows(entity_id, selected, tz)

        # The ESP keeps the exact position and light samples for today and two
        # earlier UTC days. Prefer them when their stored date matches the day.
        entry_id = state.attributes.get("terrain_entry_id")
        entry = self.hass.config_entries.async_get_entry(entry_id) if entry_id else None
        coordinator = entry.runtime_data if entry else None
        if isinstance(coordinator, TrackerCoordinator) and not entry.data.get("esp_config"):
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
                        motors, sensors = coordinator.configuration or ({}, {})
                        return self.json({
                            "source": "tracker", "day": day, "samples": samples,
                            "static": static if isinstance(static, dict) else {},
                            "motors": {key: motors.get(key) for key in ("TypeDeSuivi", "FdcTypeH", "FdcTypeV", "ChoixPos_PourGarage")},
                            "sensors": {key: sensors.get(key) for key in (
                                "latitude", "longitude", "JSY_Libelles", "OptimProdDesactivee",
                                "DureeDepuisPositionNuage", "OptimConfig", "TypeCapteurSolaire",
                            )},
                            "messages": messages if isinstance(messages, str) else "",
                            "history_rows": rows or [],
                        })
                except (TrackerError, ValueError, OverflowError):
                    pass

        if rows is None:
            return self.json_message("Historique HA indisponible", status_code=503)
        sensors = coordinator.configuration[1] if isinstance(coordinator, TrackerCoordinator) and coordinator.configuration else {}
        return self.json({"source": "ha", "day": day, "rows": rows,
                          "position": {"latitude": sensors.get("latitude"), "longitude": sensors.get("longitude")}})

    async def _history_rows(self, entity_id: str, selected: date, tz: ZoneInfo) -> list | None:
        recorder = get_instance(self.hass)
        if not recorder.async_db_ready.done() or not recorder.async_db_ready.result():
            return None
        start = datetime.combine(selected, time.min, tz)
        end = start + timedelta(days=1)
        registry = er.async_get(self.hass)
        monitor = registry.async_get(entity_id)
        replay_id = None
        if monitor and monitor.unique_id.endswith("_monitor"):
            replay_id = registry.async_get_entity_id(
                "sensor", "flore_solaris", f"{monitor.unique_id[:-8]}_replay"
            )
        ids = [replay_id or entity_id]
        try:
            history = await recorder.async_add_executor_job(
                get_significant_states, self.hass, start, end, ids,
                significant_changes_only=False,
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
