"""Configure an existing Flore Solaris tracker from Home Assistant."""

from urllib.parse import urlsplit

import voluptuous as vol

from homeassistant import config_entries
from homeassistant.const import CONF_PASSWORD
from homeassistant.helpers.selector import TextSelector

from .api import TrackerAuthError, TrackerError, normalize_address, normalize_snapshot
from .const import CONF_ADDRESS, DOMAIN
from .coordinator import TrackerConfigEntry, create_client


class FloreSolarisConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    """Ask for the tracker address and check its existing web interface."""

    VERSION = 1

    async def async_step_user(self, user_input=None):
        return await self._form("user", user_input)

    async def async_step_reconfigure(self, user_input=None):
        return await self._form("reconfigure", user_input, self._get_reconfigure_entry())

    async def async_step_reauth(self, entry_data):
        return await self.async_step_reauth_confirm()

    async def async_step_reauth_confirm(self, user_input=None):
        return await self._form("reauth_confirm", user_input, self._get_reauth_entry())

    async def _form(self, step: str, user_input: dict | None, entry: TrackerConfigEntry | None = None):
        errors: dict[str, str] = {}
        previous = entry.data if entry else {}
        fields = user_input or previous
        if user_input is not None:
            data = {
                CONF_ADDRESS: fields.get(CONF_ADDRESS, previous.get(CONF_ADDRESS, "")),
                CONF_PASSWORD: fields.get(CONF_PASSWORD, ""),
            }
            try:
                data[CONF_ADDRESS] = normalize_address(data[CONF_ADDRESS])
            except ValueError:
                errors[CONF_ADDRESS] = "invalid_address"
            else:
                client = create_client(
                    self.hass, data[CONF_ADDRESS], data[CONF_PASSWORD], auto_cleanup=False
                )
                try:
                    motors, sensors = await client.read_configuration()
                    normalize_snapshot(motors, sensors, await client.read_live())
                    device_id = await client.read_identity()
                except TrackerAuthError:
                    errors["base"] = "invalid_auth"
                except TrackerError:
                    errors["base"] = "cannot_connect"
                finally:
                    client.session.detach()
                if not errors:
                    await self.async_set_unique_id(device_id)
                    if entry:
                        reason = "reauth_successful" if step == "reauth_confirm" else "reconfigure_successful"
                        self._abort_if_unique_id_mismatch(reason="wrong_tracker")
                        return self.async_update_reload_and_abort(entry, data_updates=data, reason=reason)
                    self._abort_if_unique_id_configured()
                    host = urlsplit(data[CONF_ADDRESS]).hostname
                    return self.async_create_entry(title=f"Flore Solaris · {host}", data=data)

        schema = {}
        if step != "reauth_confirm":
            address = fields.get(CONF_ADDRESS)
            field = vol.Required(CONF_ADDRESS, default=address) if address else vol.Required(CONF_ADDRESS)
            schema[field] = str
        schema[vol.Optional(CONF_PASSWORD, default="")] = TextSelector({"type": "password"})
        return self.async_show_form(step_id=step, data_schema=vol.Schema(schema), errors=errors)
