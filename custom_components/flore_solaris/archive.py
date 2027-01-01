"""Archives du Replay : une journée par fichier compressé, hors de la base de données de Home Assistant.

Fonctions de disque seulement : à lancer hors de la boucle de Home Assistant (async_add_executor_job).
"""

from __future__ import annotations

import gzip
import json
import shutil
from datetime import date
from pathlib import Path

from homeassistant.core import HomeAssistant

DOSSIER = "flore_solaris_replay"
JOUR_ESTIME = 5_000  # octets : film 3,8 Ko + météo 1,2 Ko mesurés compressés ; moyenne réelle dès le 1er fichier
MOIS_DEFAUT = 1
JOURS_PAR_MOIS = 30.44


def jours_gardes(mois: int) -> int:
    return round(mois * JOURS_PAR_MOIS)


def _dossier(hass: HomeAssistant, entry_id: str) -> Path:
    return Path(hass.config.path(DOSSIER, entry_id))


def _fichier(hass: HomeAssistant, entry_id: str, day: date) -> Path:
    return _dossier(hass, entry_id) / f"{day.isoformat()}.json.gz"


def lire(hass: HomeAssistant, entry_id: str, day: date) -> dict | None:
    try:
        return json.loads(gzip.decompress(_fichier(hass, entry_id, day).read_bytes()))
    except (OSError, ValueError):
        return None


def ecrire(hass: HomeAssistant, entry_id: str, day: date, film: dict) -> None:
    path = _fichier(hass, entry_id, day)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".tmp")  # écrit à côté puis renommé : une coupure ne laisse jamais de journée abîmée
    temp.write_bytes(gzip.compress(json.dumps(film, separators=(",", ":")).encode()))
    temp.replace(path)


def jours(hass: HomeAssistant, entry_id: str) -> list[str]:
    """Journées archivées, de la plus récente à la plus ancienne."""
    return sorted((f.name[:10] for f in _dossier(hass, entry_id).glob("*.json.gz")), reverse=True)


def purger(hass: HomeAssistant, entry_id: str, premier: date) -> None:
    """Efface les journées antérieures à premier."""
    for fichier in _dossier(hass, entry_id).glob("*.json.gz"):
        if fichier.name[:10] < premier.isoformat():
            fichier.unlink(missing_ok=True)


def place(hass: HomeAssistant, entry_id: str) -> dict:
    """Disque de Home Assistant et archives, pour les options."""
    disque = shutil.disk_usage(hass.config.config_dir)
    fichiers = list(_dossier(hass, entry_id).glob("*.json.gz"))
    total = sum(f.stat().st_size for f in fichiers)
    return {"libre": disque.free, "taille": disque.total, "archives": total, "jours": len(fichiers),
            "par_jour": total // len(fichiers) if fichiers else JOUR_ESTIME}


def octets(valeur: float) -> str:
    """Taille lisible en français : 90 Ko, 1,8 Mo, 21 Go."""
    for unite, pas in (("Go", 1e9), ("Mo", 1e6)):
        if valeur >= pas:
            texte = f"{valeur / pas:.1f}".replace(".", ",")
            return f"{texte.removesuffix(',0')} {unite}"
    return f"{max(1, round(valeur / 1e3))} Ko"
