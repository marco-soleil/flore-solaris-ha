"""Configure an existing Flore Solaris tracker from Home Assistant."""

from urllib.parse import urlsplit

import voluptuous as vol

from homeassistant import config_entries
from homeassistant.const import CONF_PASSWORD
from homeassistant.helpers.selector import SelectSelector, TextSelector

from .api import TrackerAuthError, TrackerError, normalize_address, normalize_snapshot
from .const import CONF_ADDRESS, DOMAIN
from .coordinator import TrackerConfigEntry, create_client
from .discovery import async_discover_trackers


class FloreSolarisConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    """Discover a tracker and check its existing web interface."""

    VERSION = 1
    _pending_address: str

    async def async_step_user(self, user_input=None):
        if user_input is None:
            configured = self.hass.config_entries.async_entries(DOMAIN)
            addresses = {entry.data[CONF_ADDRESS] for entry in configured}
            device_ids = {entry.unique_id for entry in configured if entry.unique_id}
            discovered = await async_discover_trackers(self.hass)
            trackers = [
                address
                for address, device_id in discovered.items()
                if address not in addresses and device_id not in device_ids
            ]
            if trackers:
                options = [
                    {"value": address, "label": address.removeprefix("http://")}
                    for address in trackers
                ]
                options.append({"value": "manual", "label": "IP / URL"})
                field = (
                    vol.Required(CONF_ADDRESS, default=trackers[0])
                    if len(trackers) == 1
                    else vol.Required(CONF_ADDRESS)
                )
                selector = SelectSelector({
                    "options": options,
                    "mode": "list",
                    "translation_key": "discovered_address",
                })
                return self.async_show_form(
                    step_id="select_tracker",
                    data_schema=vol.Schema({field: selector}),
                )
        return await self._form("user", user_input)

    async def async_step_select_tracker(self, user_input):
        if user_input[CONF_ADDRESS] == "manual":
            return await self._form("user", None)
        return await self._form("user", user_input)

    async def async_step_password(self, user_input=None):
        return await self._form("password", user_input, address=self._pending_address)

    async def async_step_reconfigure(self, user_input=None):
        return await self._form("reconfigure", user_input, self._get_reconfigure_entry())

    async def async_step_reauth(self, entry_data):
        return await self.async_step_reauth_confirm()

    async def async_step_reauth_confirm(self, user_input=None):
        return await self._form("reauth_confirm", user_input, self._get_reauth_entry())

    async def _form(
        self,
        step: str,
        user_input: dict | None,
        entry: TrackerConfigEntry | None = None,
        *,
        address: str = "",
    ):
        errors: dict[str, str] = {}
        previous = entry.data if entry else {}
        fields = user_input or previous
        if user_input is not None:
            data = {
                CONF_ADDRESS: fields.get(CONF_ADDRESS, previous.get(CONF_ADDRESS, address)),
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
                if (
                    step == "user"
                    and errors.get("base") == "invalid_auth"
                    and not data[CONF_PASSWORD]
                ):
                    self._pending_address = data[CONF_ADDRESS]
                    return await self.async_step_password()

        schema = {}
        if step not in ("reauth_confirm", "password"):
            form_address = fields.get(CONF_ADDRESS)
            field = vol.Required(CONF_ADDRESS, default=form_address) if form_address else vol.Required(CONF_ADDRESS)
            schema[field] = str
        schema[vol.Optional(CONF_PASSWORD, default="")] = TextSelector({"type": "password"})
        return self.async_show_form(
            step_id=step,
            data_schema=vol.Schema(schema),
            errors=errors,
            description_placeholders={"address": urlsplit(address).netloc} if address else None,
        )
