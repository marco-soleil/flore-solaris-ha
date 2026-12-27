"""Interpret the extra measurements already used by the ESP home page."""

from datetime import datetime
from html import unescape
import re
from typing import Any
from unicodedata import normalize

from .api import _number

SOLAR_FIELDS = ("sunrise", "noon", "sunset")
DIRECTIONS = {"est": "east", "ouest": "west", "nord": "north", "sud": "south"}
AXES = {"horizontal": ["east", "west"], "vertical": ["north", "south"]}
NAMES = {"east": "Est", "west": "Ouest", "north": "Nord", "south": "Sud"}
LOW_PRODUCTION = re.compile(r"^production\s*(?:faible\s*)?:\s*-?\d+(?:[.,]\d+)?\s*%")


def actuator_position(raw: Any) -> dict[str, Any] | None:
    """Read the elapsed stroke time sent as, for example, Hori.: 12.5sec."""
    if not isinstance(raw, str):
        return None
    match = re.search(r"(-?\d+(?:[.,]\d+)?)\s*sec", raw, re.IGNORECASE)
    if match and (value := _number(match[1].replace(",", "."))) is not None:
        return {"value": value, "unit": "s"}
    return None


def solar_details(data: dict[str, Any]) -> dict[str, Any]:
    """Use the times and azimuths published for the native home page."""
    if _number(data.get("CalculsCoordSoleil_OK")):
        return {}
    text = data.get("horairessoleil")
    times = re.findall(r"(?<!\d)([01]\d|2[0-3]):([0-5]\d)(?!\d)", text if isinstance(text, str) else "")
    result: dict[str, Any] = {}
    if len(times) == 3:
        result["solar_times"] = {
            key: f"{hour}:{minute}" for key, (hour, minute) in zip(SOLAR_FIELDS, times, strict=True)
        }
    sunrise = _number(data.get("az_sunrise"))
    sunset = _number(data.get("az_sunset"))
    if sunrise is not None and sunset is not None:
        result["solar_amplitude"] = (sunset - sunrise) % 360
    return result


def optimized_cloud_active(message: str) -> bool:
    """Use the status explicitly sent by the tracker for optimized cloud mode."""
    return _plain(message).strip() == "a plat, suivi de l'azimut"


def cloud_readings(diagnostic: dict[str, Any], live: dict[str, Any]) -> dict[str, Any] | None:
    """Use the source and units of the tracker's own cloud comparison."""
    source = _number(diagnostic.get("cs"))
    threshold = _number(diagnostic.get("cn"))
    if threshold is None or threshold <= 0:
        return None
    if source == 1 and (power := _number(live.get("PW1"))) is not None:
        return {"measured": max(0, power), "threshold": threshold, "unit": "W"}
    if source == 2 and (_number(diagnostic.get("lt")) or 0) > 0:
        lux = _number(diagnostic.get("lx"))
        # The firmware keeps the lux threshold divided by four internally.
        lux_threshold = _number(threshold * 4)
        if lux is not None and lux >= 0 and lux_threshold is not None:
            return {"measured": lux, "threshold": lux_threshold, "unit": "lux"}
    return None


def parse_information(payload: str) -> list[dict[str, Any]]:
    """Decode the ESP's pipe-separated information panel as plain text."""
    rows = []
    for entry in payload.split("|"):
        fields = entry.split("~", 3)
        if len(fields) < 3 or fields[0] not in ("1", "2", "3"):
            continue
        code = None
        if len(fields) > 3:
            suffix = fields[3].rsplit("~", 1)[-1]
            if re.fullmatch(r"\d{1,2}", suffix) and 0 <= int(suffix) <= 31:
                code = int(suffix)
        stamp, separator, body = fields[2].partition(" - ")
        try:
            timestamp = datetime.strptime(stamp.strip(), "%d/%m/%Y %H:%M:%S") if separator else None
        except ValueError:
            timestamp = None
        text = unescape((body if separator else fields[2]).replace("^", " ")).strip()
        if text:
            row = {"level": int(fields[0]), "text": text}
            if code is not None:
                row["code"] = code
            if timestamp is not None:
                row["date_time"] = timestamp.strftime("%d/%m %H:%M")
            if LOW_PRODUCTION.match(_plain(text)):
                row["kind"] = "low_production"
            rows.append((timestamp or datetime.min, row))
    rows.sort(key=lambda row: row[0], reverse=True)
    return [row for _, row in rows]


def _plain(text: str) -> str:
    return normalize("NFKD", text.replace("’", "'")).encode("ascii", "ignore").decode("ascii").casefold()


def cabinet_severity(alerts: list[str], information: list[dict[str, Any]]) -> str:
    """Use red for weak Wi-Fi or a severe information row for the active measurement."""
    if "wifi_signal" in alerts:
        return "red"
    prefixes = {
        "enclosure_temperature": "boitier electrique",
        "voltage": "tension",
    }
    active_text = [prefix for alert, prefix in prefixes.items() if alert in alerts]
    return "red" if any(
        row["level"] == 3 and any(prefix in _plain(row["text"]) for prefix in active_text)
        for row in information
    ) else "amber"


def diagnostic_targets(snapshot: dict[str, Any], information: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Locate only faults that actually identify an axis or a limit switch."""
    diagnostics = []
    represented = set()
    message = _plain(snapshot["message"])
    if snapshot["alarm"]:
        hall = next((axis for axis in AXES if f"hall {axis}" in message), None)
        tokens = set(re.findall(r"\b(?:est|ouest|nord|sud)\b", message))
        if hall:
            targets = AXES[hall]
            label = f"Hall {hall}"
        elif "butee" in message or "fdc" in message:
            targets = [target for direction, target in DIRECTIONS.items() if direction in tokens]
            label = "Butée " + NAMES[targets[0]] if len(targets) == 1 else "Fins de course"
        else:
            targets = []
            label = ""
        if targets:
            diagnostics.append({"targets": targets, "label": label, "severity": "alarm"})
            represented.update(targets)

    pending = set(AXES)
    for row in information:
        text = _plain(row["text"])
        for axis, targets in AXES.items():
            if axis not in pending or (f"hall {axis}" not in text and f"precision de l'alignement {axis}" not in text):
                continue
            pending.remove(axis)
            if "revenu" not in text and not represented.intersection(targets):
                diagnostics.append({"targets": targets, "label": f"Hall {axis}", "severity": row["level"]})
    return diagnostics
