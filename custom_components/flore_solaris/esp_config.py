"""Read an ESP tracker configuration export without retaining credentials."""

from __future__ import annotations

import re
from zlib import crc32

MAX_EXPORT_BYTES = 16_384
MAC_PATTERN = re.compile(r"[0-9a-fA-F]{2}(?::[0-9a-fA-F]{2}){5}\Z")
CRC_LINE = re.compile(rb"(?:^|\n)crc=([0-9a-fA-F]{8})\r?\n?\Z")
SENSITIVE_FIELDS = frozenset({
    "MQTTUser", "MQTTPwd", "wifi_network_ssid", "wifi_network_password",
    "soft_ap_password", "HashMotDePasseWeb",
})
CONFIG_FIELDS = frozenset({
    "TypeDeSuivi", "AxesCombines", "fdcTypeH", "fdcTypeV",
    "latitude", "longitude", "Altitude_site_m", "TypeCapteurSolaire",
    "DureeVerti", "DureeHoriz", "DureeVerti_2", "DureeHoriz_2",
    "DureeVertiFinal", "DureeHorizFinal", "DureeVertiFinal_2", "DureeHorizFinal_2",
    "LimiteBasse", "LimiteHaute", "LimiteGauche", "LimiteDroite",
    "CoinAzimut", "CoinElevation", "ChoixPos_PourGarage",
    "DureeDepuisPositionNuage", "OptimProdDesactivee", "CalibrageAnemo",
    "AlerteTemperatureCoffret", "SeuilAlerteBatt_V", "JSY_Actif",
    "JSY_LibelleCanal1", "JSY_LibelleCanal2", "SeuilLumNuage",
})


class ESPConfigError(ValueError):
    """The selected file is not a usable ESP configuration export."""


def parse_esp_config(content: str) -> dict:
    """Validate the export and return only settings needed by the HA card."""
    if not isinstance(content, str):
        raise ESPConfigError("Fichier texte requis")
    data = content.encode("utf-8")
    if len(data) > MAX_EXPORT_BYTES:
        raise ESPConfigError("Fichier trop volumineux")
    match = CRC_LINE.search(data)
    crc_start = match.start(1) - 4 if match else -1
    if match is None or crc32(data[:crc_start]) != int(match.group(1), 16):
        raise ESPConfigError("CRC du fichier invalide")
    body = data[:match.start()].decode("utf-8").splitlines()
    values: dict[str, str] = {}
    for line in body:
        if "=" not in line:
            raise ESPConfigError("Ligne de configuration invalide")
        key, value = line.split("=", 1)
        if key in values:
            raise ESPConfigError(f"Clé répétée : {key}")
        values[key] = value
    if values.get("fichier") != "TraqueurSolaire":
        raise ESPConfigError("Ce fichier ne provient pas d'un traqueur solaire")
    if any(field in values for field in SENSITIVE_FIELDS):
        raise ESPConfigError("Réexporter sans mots de passe ni identifiants réseau")
    esp = values.get("esp", "")
    if not MAC_PATTERN.fullmatch(esp):
        raise ESPConfigError("Identifiant ESP absent ou invalide")
    for field in ("TypeDeSuivi", "latitude", "longitude", "fdcTypeH", "fdcTypeV"):
        if field not in values:
            raise ESPConfigError(f"Réglage manquant : {field}")
    try:
        tracking = int(values["TypeDeSuivi"])
        latitude, longitude = float(values["latitude"]), float(values["longitude"])
        interval = int(values["MQTTRepet"]) if "MQTTRepet" in values else None
    except ValueError as err:
        raise ESPConfigError("Valeur numérique invalide dans le fichier") from err
    if tracking not in (1, 2, 3, 4) or not -90 <= latitude <= 90 or not -180 <= longitude <= 180:
        raise ESPConfigError("Type de suivi ou coordonnées invalides")
    if interval is not None and not 0 < interval < 30:
        raise ESPConfigError("Régler MQTTRepet à moins de 30 s sur l'ESP")
    return {
        "esp": esp.lower(), "version": values.get("version", ""),
        "settings": {key: values[key] for key in CONFIG_FIELDS if key in values},
    }


def configuration_from_export(config: dict) -> tuple[dict, dict]:
    """Adapt the saved export to the existing 3D configuration structure."""
    settings = config["settings"]
    motors = {key: settings[key] for key in (
        "LimiteBasse", "LimiteHaute", "LimiteGauche", "LimiteDroite",
        "DureeVerti", "DureeHoriz", "ChoixPos_PourGarage",
    ) if key in settings}
    motors["TypeDeSuivi"] = "4" if settings.get("AxesCombines") == "1" else settings["TypeDeSuivi"]
    for source, target in (("fdcTypeH", "FdcTypeH"), ("fdcTypeV", "FdcTypeV")):
        motors[target] = settings[source]
    sensors = {key: settings[key] for key in (
        "latitude", "longitude", "Altitude_site_m", "TypeCapteurSolaire",
        "DureeDepuisPositionNuage", "OptimProdDesactivee",
        "AlerteTemperatureCoffret", "SeuilAlerteBatt_V", "SeuilLumNuage",
    ) if key in settings}
    sensors["JSY_Libelles"] = "|".join(settings.get(key, f"Canal {index}") for index, key in (
        (1, "JSY_LibelleCanal1"), (2, "JSY_LibelleCanal2"),
    ))
    sensors["ConfigurationVent"] = 1 if float(settings.get("CalibrageAnemo", 0)) > 0 else 0
    sensors["OptimConfig"] = 1 if (
        settings.get("OptimProdDesactivee") != "1"
        and float(settings.get("DureeDepuisPositionNuage", 0)) > 0
        and motors["TypeDeSuivi"] != "3"
    ) else 0
    return motors, sensors
