"""Authenticated import of an ESP configuration export for an existing tracker."""

from __future__ import annotations

from aiohttp import web
from homeassistant.components.http import HomeAssistantView
from homeassistant.core import HomeAssistant

from .const import CONF_ENTITIES, DOMAIN
from .esp_config import ESPConfigError, parse_esp_config


class ESPConfigUploadView(HomeAssistantView):
    """Store validated, non-sensitive ESP settings on the selected HA entry."""

    url = "/api/flore_solaris/config/{entry_id}"
    name = "api:flore_solaris:config_upload"
    requires_auth = True

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass

    async def post(self, request: web.Request, entry_id: str) -> web.Response:
        if not request["hass_user"].is_admin:
            return self.json_message("Accès administrateur requis", status_code=403)
        entry = self.hass.config_entries.async_get_entry(entry_id)
        if entry is None or entry.domain != DOMAIN or CONF_ENTITIES in entry.data:
            return self.json_message("Traqueur Flore Solaris introuvable", status_code=404)
        if request.content_length is not None and request.content_length > 20_000:
            return self.json_message("Fichier trop volumineux", status_code=413)
        try:
            data = await request.json()
            if not isinstance(data, dict):
                raise ESPConfigError("Données d'import invalides")
            parsed = parse_esp_config(data.get("content"))
        except (ValueError, TypeError, web.HTTPException) as err:
            return self.json_message(f"Fichier refusé : {err}", status_code=400)
        if entry.unique_id and entry.unique_id.lower() != parsed["esp"]:
            return self.json_message("Ce fichier appartient à un autre ESP", status_code=400)
        self.hass.config_entries.async_update_entry(entry, data={**entry.data, "esp_config": parsed})
        if not await self.hass.config_entries.async_reload(entry_id):
            return self.json_message("Configuration enregistrée, rechargement HA impossible", status_code=503)
        return self.json({"esp": parsed["esp"], "version": parsed["version"]})
