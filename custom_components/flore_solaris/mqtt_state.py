"""Translate the ESP's compact MQTT state into the 3D card's live fields."""

from __future__ import annotations

import json
import re
from typing import Any

from .api import TrackerError, _number, normalize_snapshot
from .telemetry import cabinet_severity, diagnostic_targets

TIMES = re.compile(r"(?:[01]\d|2[0-3]):[0-5]\d\Z")


def mqtt_snapshot(payload: str, motors: dict, sensors: dict, latest: int) -> tuple[dict[str, Any], dict[str, Any]]:
    """Accept only the new short-key frame; return the card snapshot and JSY readings.

    latest : n° du point de courbe en cours ; la lumière en direct ne vient que d'un point récent,
    pas d'un point renvoyé pendant un rattrapage.
    """
    try:
        raw = json.loads(payload)
    except (ValueError, TypeError) as err:
        raise TrackerError("Trame MQTT JSON invalide") from err
    if not isinstance(raw, dict):
        raise TrackerError("Trame MQTT sans objet")
    x = str(raw.get("x", ""))
    if not re.fullmatch(r"[0-3][01]{4}[0-9]", x):
        raise TrackerError("Trame MQTT sans état des moteurs et butées")
    on = str(raw.get("on", "")).split(",", 1)[0]
    light = None
    if isinstance(raw.get("c"), str):
        parts = raw["c"].split(",", 2)
        if len(parts) == 3 and parts[0].isdigit() and int(parts[0]) >= latest - 1:
            light = _number(parts[1])
            light = min(4095, max(0, light * 0.1638)) if light is not None else None
    live = {
        "trackAz": raw.get("at"), "trackEl": raw.get("et"),
        "sunAz": raw.get("az"), "sunEl": raw.get("el"),
        "FinDeCourse": "|".join(x[1:5]), "EtatMoteur": x[0],
        "ColorText": x[5], "MessageText": raw.get("m"), "Info": raw.get("i"),
        "ForceWifi": raw.get("r"), "ModeAuto": raw.get("ma"),
        "Secu": 1 if raw.get("s") == "ON" else 0,
        "Alerte": raw.get("a"), "VitesseVent": raw.get("v"),
        "TemperatureC": raw.get("te"), "Humidite": raw.get("h"),
        "PressAtmosHPA": raw.get("p"), "TempModuleRTC": raw.get("tb"),
        "U_Batt_Corrige": raw.get("u"), "ESP_On": on,
        "PW1": raw.get("w1"), "PW2": raw.get("w2"),
        "k1": raw.get("k1"), "k2": raw.get("k2"),
        "Luminosite": light,
    }
    snapshot = normalize_snapshot(motors, sensors, live)
    information = [
        {"level": level, "text": str(raw[key])}
        for level, key in ((3, "d3"), (2, "d2"), (1, "d1"))
        if raw.get(key) and raw[key] != "Aucun"
    ]
    times = {key: raw[source] for key, source in (("sunrise", "lv"), ("noon", "cu"), ("sunset", "co"))
             if isinstance(raw.get(source), str) and TIMES.fullmatch(raw[source])}
    snapshot.update({
        "solar_times": times or None,
        "horizontal_actuator": {"value": _number(raw.get("ph")), "unit": "s"} if _number(raw.get("ph")) is not None else None,
        "vertical_actuator": {"value": _number(raw.get("pv")), "unit": "s"} if _number(raw.get("pv")) is not None else None,
        "information": information,
        "diagnostics": diagnostic_targets(snapshot, information),
        "wind_peak": _number(raw.get("vm")),
        "cabinet_alerts": [],
        "cabinet_severity": cabinet_severity([], information),
        "cloud_light": None,
        "mqtt_event_c": raw.get("c"), "mqtt_event_k": raw.get("k"), "mqtt_event_j": raw.get("j"),
    })
    if isinstance(raw.get("k"), str):
        parts = raw["k"].split(",", 1)
        if len(parts) == 2:
            try:
                snapshot["shadow_known"] = bool(int(parts[1][:2], 16) & 128)
            except ValueError:
                pass
    return snapshot, live
