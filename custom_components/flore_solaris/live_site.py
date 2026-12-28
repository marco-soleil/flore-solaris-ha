"""Démo « En live chez Marcos » : renvoie au site chaque message MQTT du traqueur (option, désactivée par défaut).

Format convenu avec le site : POST HTTPS en JSON, clé dans « Authorization: Bearer », 2xx = reçu, 400 = refusé (jeté).
- {"type": "etat", "esp", "recu", "message"} : message MQTT d'état tel que reçu (texte brut).
- {"type": "config", "esp", "recu", "J", "D", "F", "reglages"} : au démarrage (option activée, fichier réimporté)
  et à chaque nouveau jour UTC ; J = minuit UTC, D / F = début / fin de la courbe en s après J.
Site injoignable : on garde, dans l'ordre, la config et les messages qui portent un point (c), un bilan (k) ou une
ligne du journal (j) ; le direct seul est abandonné. Nouvel essai au plus tôt RETRY_SECONDS après l'échec.
"""

from __future__ import annotations

from collections import deque
import logging
import re
from time import monotonic, time
from typing import Any

from aiohttp import ClientError, ClientTimeout

from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .coordinator import TrackerConfigEntry
from .esp_config import light_window

LOGGER = logging.getLogger(__name__)
EVENT = re.compile(r'"[ckj]":"')  # clés c, k, j du message d'état
KEPT_MESSAGES = 5000  # une journée de points, bilans et journal, avec de la marge
RETRY_SECONDS = 60
TIMEOUT = ClientTimeout(total=10)


class LiveSite:
    """File d'envoi vers le site, vidée dans l'ordre par une seule tâche."""

    def __init__(self, hass: HomeAssistant, entry: TrackerConfigEntry, url: str, key: str) -> None:
        self._hass = hass
        self._entry = entry
        self._session = async_get_clientsession(hass)
        self._url = url
        self._headers = {"Authorization": f"Bearer {key}"}
        imported = entry.data["esp_config"]
        self._esp = imported["esp"]
        self._settings = imported["settings"]
        self._queue: deque[dict[str, Any]] = deque(maxlen=KEPT_MESSAGES)
        self._day: int | None = None
        self._retry_at = 0.0
        self._sending = False

    @callback
    def message(self, payload: str) -> None:
        """Appelée pour chaque message d'état MQTT du traqueur."""
        now = int(time())
        day = now - now % 86400
        if day != self._day:
            self._day = day
            start, end = light_window(day, self._settings)
            self._queue.append({"type": "config", "esp": self._esp, "recu": now,
                                "J": day, "D": start, "F": end, "reglages": self._settings})
        waiting = monotonic() < self._retry_at
        if not waiting or EVENT.search(payload):
            self._queue.append({"type": "etat", "esp": self._esp, "recu": now, "message": payload})
        if not waiting and not self._sending:
            self._sending = True
            self._entry.async_create_background_task(self._hass, self._send(), "flore_solaris live site")

    async def _send(self) -> None:
        try:
            while self._queue:
                try:
                    async with self._session.post(self._url, json=self._queue[0], headers=self._headers,
                                                  timeout=TIMEOUT) as response:
                        # 400 = message refusé par le site, inutile de le renvoyer : jeté, l'envoi continue
                        received = 200 <= response.status < 300 or response.status == 400
                        status = response.status
                except (ClientError, TimeoutError) as err:
                    received, status = False, type(err).__name__
                if not received:
                    LOGGER.info("Site « En live » injoignable (%s) : nouvel essai dans %s s", status, RETRY_SECONDS)
                    self._retry_at = monotonic() + RETRY_SECONDS
                    self._queue = deque(
                        (item for item in self._queue if item["type"] == "config" or EVENT.search(item["message"])),
                        maxlen=KEPT_MESSAGES,
                    )
                    return
                self._queue.popleft()
        finally:
            self._sending = False
