"""Read the same JSON endpoints as the tracker interface."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from hashlib import sha256
import math
from typing import Any
from urllib.parse import urlsplit

from aiohttp import ClientError, ClientResponse, ClientSession, ClientTimeout


class TrackerError(Exception):
    """The tracker did not return usable data."""


class TrackerAuthError(TrackerError):
    """The tracker requires a valid web password."""


def normalize_address(address: str) -> str:
    """Accept an address or an HTTP URL pointing to the tracker root."""
    address = address.strip()
    if not address or any(char.isspace() for char in address):
        raise ValueError("Invalid address")
    if "://" not in address:
        address = f"http://{address}"
    parsed = urlsplit(address)
    if (
        parsed.scheme not in ("http", "https")
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.path not in ("", "/")
        or parsed.query
        or parsed.fragment
    ):
        raise ValueError("Invalid address")
    hostname = parsed.hostname
    if ":" in hostname:
        hostname = f"[{hostname}]"
    return f"{parsed.scheme}://{hostname}" + (f":{parsed.port}" if parsed.port else "")


def _number(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (ValueError, TypeError, OverflowError):
        return None
    return number if math.isfinite(number) else None


def _angle(value: Any, *, azimuth: bool = False) -> float | None:
    number = _number(value)
    if number is None:
        return None
    if azimuth:
        return number % 360
    return number if -90 <= number <= 90 else None


def _flag(value: Any) -> bool:
    return value in (1, "1", True, "ON")


def normalize_snapshot(
    motors: dict[str, Any], sensors: dict[str, Any], live: dict[str, Any]
) -> dict[str, Any]:
    """Normalize strings, values and optional features published by the tracker."""
    tracking_type = {1: "separate", 2: "vertical", 3: "horizontal", 4: "combined"}.get(
        _number(motors.get("TypeDeSuivi")), "unknown"
    )
    track_az = _angle(live.get("trackAz"), azimuth=True)
    track_el = _number(live.get("trackEl")) if tracking_type == "combined" else _angle(live.get("trackEl"))
    if tracking_type == "combined" and track_el is not None and not 0 <= track_el <= 180:
        track_el = None
    if track_az is None or track_el is None:
        raise TrackerError("Position du traqueur absente ou invalide")

    raw_limits = live.get("FinDeCourse")
    limits = raw_limits.split("|") if isinstance(raw_limits, str) else []
    kinds = ("chrono", "wired", "wired", "hall")
    stop_modes = {}
    for axis, key in (("horizontal", "FdcTypeH"), ("vertical", "FdcTypeV")):
        kind = _number(motors.get(key))
        stop_modes[axis] = kinds[int(kind)] if kind in range(len(kinds)) else "unknown"
    endstops = {}
    for index, direction in enumerate(("east", "west", "north", "south")):
        axis = "horizontal" if index < 2 else "vertical"
        active = limits[index] == "1" if len(limits) == 4 and limits[index] in ("0", "1") else None
        endstops[direction] = {
            "mode": stop_modes[axis],
            "active": active,
        }

    wind = _number(live.get("VitesseVent"))
    wind_config = _number(sensors.get("ConfigurationVent"))
    message = live.get("MessageText")
    solar_valid = not _number(live.get("CalculsCoordSoleil_OK"))
    brightness = _number(live.get("Luminosite"))
    wifi = _number(live.get("ForceWifi"))
    motor_state = _number(live.get("EtatMoteur"))
    motor_bits = int(motor_state) if motor_state in (1, 2, 3) else 0
    return {
        "tracker_azimuth": track_az,
        "tracker_elevation": track_el,
        "sun_azimuth": _angle(live.get("sunAz"), azimuth=True) if solar_valid else None,
        "sun_elevation": _angle(live.get("sunEl")) if solar_valid else None,
        "tracking_type": tracking_type,
        "endstops": endstops,
        "wind": wind,
        "wind_source": "local" if wind_config == 1 else "master" if wind_config == 3 else None,
        "temperature": _number(live.get("TemperatureC")),
        "humidity": _number(live.get("Humidite")),
        "pressure": _number(live.get("PressAtmosHPA")),
        "enclosure_temperature": _number(live.get("TempModuleRTC")),
        "brightness": round(brightness * 100 / 4095, 1) if brightness is not None else None,
        "brightness_unit": "%",
        "uptime": _number(live.get("ESP_On")),
        "wifi_signal": wifi if wifi is not None and -127 <= wifi < 0 else None,
        "voltage": _number(live.get("U_Batt_Corrige")),
        "automatic": _flag(live.get("ModeAuto", motors.get("ModeAuto"))),
        "safety": bool(_number(live.get("Secu"))),
        "alarm": bool(_number(live.get("Alerte"))),
        "moving": bool(motor_state),
        "horizontal_active": bool(motor_bits & 2),
        "vertical_active": bool(motor_bits & 1),
        "message": message if isinstance(message, str) else "",
        "message_color": _number(live.get("ColorText")),
        "info_level": _number(live.get("Info")),
    }


class TrackerClient:
    """Local tracker client, with the login used by the built-in web interface."""

    def __init__(self, session: ClientSession, address: str, password: str = "") -> None:
        self.session = session
        self.address = normalize_address(address)
        self.password = password

    async def _login(self) -> None:
        if not self.password:
            raise TrackerAuthError("Mot de passe web requis")
        digest = sha256(self.password.encode("utf-8")).hexdigest()
        async with self.session.post(
            f"{self.address}/login",
            data={"hash": digest},
            allow_redirects=False,
            timeout=ClientTimeout(total=4),
        ) as response:
            if response.status != 302 or "auth" not in response.cookies:
                raise TrackerAuthError("Mot de passe web refusé")

    async def _read[T](self, path: str, decode: Callable[[ClientResponse], Awaitable[T]]) -> T:
        """Read a route, renewing the HTTP session once if it has expired."""
        try:
            for attempt in range(2):
                async with self.session.get(
                    f"{self.address}/{path}",
                    allow_redirects=False,
                    timeout=ClientTimeout(total=4),
                ) as response:
                    if response.status == 200:
                        return await decode(response)
                    location = urlsplit(response.headers.get("Location", ""))
                    login_required = response.status in (401, 403) or (
                        response.status == 302 and location.path == "/login"
                    )
                    if not login_required:
                        raise TrackerError(f"{path} : HTTP {response.status}")
                if attempt == 0:
                    await self._login()
        except (ClientError, TimeoutError, ValueError) as err:
            raise TrackerError(f"Lecture de {path} impossible") from err
        raise TrackerAuthError("Session web refusée")

    async def get_json(self, path: str) -> dict[str, Any]:
        async def decode(response: ClientResponse) -> dict[str, Any]:
            data = await response.json(content_type=None)
            if not isinstance(data, dict):
                raise TrackerError(f"{path} ne contient pas un objet JSON")
            return data

        return await self._read(path, decode)

    async def read_mqtt_name(self) -> str:
        """Nom MQTT du traqueur (« MQTT – Préfixe », page Réseau), codé « 116-114-…- » par le firmware."""
        data = await self.get_json("data.json")
        return "".join(chr(int(code)) for code in str(data.get("mqtt_prefix", "")).split("-") if code.isdigit())

    async def read_configuration(self) -> tuple[dict[str, Any], dict[str, Any]]:
        return await self.get_json("data_moteurs.json"), await self.get_json("data_capteurs.json")

    async def read_live(self) -> dict[str, Any]:
        return await self.get_json("data_sun_live.json")

    async def read_solar_times(self) -> dict[str, Any]:
        return await self.get_json("data_sun_static.json")

    async def read_information(self) -> str:
        return await self._read("AJax_MsgAlerte?Info=1", ClientResponse.text)

    async def read_saved_messages(self) -> str:
        """Return the replay journal retained by recent tracker firmware."""
        return await self._read("AJax_MsgAlerte?Garde=1", ClientResponse.text)

    async def read_diagnostic(self) -> dict[str, Any]:
        return await self.get_json("data_diagnostic.json")

    async def read_wind_peak(self) -> float | None:
        data = await self.get_json("data_stats_static.json")
        daily = data.get("VentMaxJour")
        return _number(daily[0]) if isinstance(daily, list) and daily else None

    async def read_identity(self) -> str:
        data = await self.get_json("data_stats_static.json")
        device_id = data.get("ESP_ID")
        if not isinstance(device_id, str) or not device_id.strip():
            return self.address
        return device_id.lower().strip()
