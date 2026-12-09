"""Configure a tracker over local HTTP or from Home Assistant entities."""

from urllib.parse import urlsplit

import probatio
import voluptuous as vol

from homeassistant import config_entries
from homeassistant.const import CONF_NAME, CONF_PASSWORD, STATE_UNAVAILABLE, STATE_UNKNOWN
from homeassistant.data_entry_flow import section
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.selector import EntitySelector, SelectSelector, TextSelector

from .api import TrackerAuthError, TrackerError, normalize_address, normalize_snapshot
from .const import (
    CONF_ADDRESS,
    CONF_ELEVATION_REFERENCE,
    CONF_ENERGY_SOURCE,
    CONF_ENTITIES,
    CONF_TRACKER_AZIMUTH,
    CONF_TRACKER_ELEVATION,
    CONF_TRACKING_TYPE,
    DOMAIN,
    ELEVATION_FROM_FLAT,
    ELEVATION_FROM_VERTICAL,
    ENDSTOP_DIRECTIONS,
    MEASUREMENT_FIELDS,
)
from .coordinator import TrackerConfigEntry, create_client
from .discovery import async_discover_trackers
from .energy import ENERGY_FIELDS, resolve_energy_entities
from .entity_tracker import read_angle

DEFAULT_TRACKER_NAME = "Traqueur solaire"
POSITION_FIELDS = (CONF_TRACKER_AZIMUTH, CONF_TRACKER_ELEVATION)
NUMERIC_ENTITIES = EntitySelector({"filter": {"domain": ["sensor", "number", "input_number"]}})
BINARY_ENTITIES = EntitySelector({"filter": {"domain": "binary_sensor"}})
METER_ENTITIES = EntitySelector({"filter": {"domain": "sensor"}, "multiple": True})
EXTRA_FIELDS = {
    **{field: NUMERIC_ENTITIES for field in ("sun_azimuth", "sun_elevation", *MEASUREMENT_FIELDS)},
    **{f"endstop_{direction}": BINARY_ENTITIES for direction in ENDSTOP_DIRECTIONS},
    **{field: BINARY_ENTITIES for field in ("moving", "automatic", "safety", "alarm")},
}
OTHER_TRACKER_SCHEMA = probatio.Schema({
    probatio.Optional(CONF_NAME, default=DEFAULT_TRACKER_NAME): TextSelector(),
    probatio.Required(CONF_TRACKER_AZIMUTH): NUMERIC_ENTITIES,
    probatio.Required(CONF_TRACKER_ELEVATION): NUMERIC_ENTITIES,
    probatio.Required(CONF_ELEVATION_REFERENCE, default=ELEVATION_FROM_VERTICAL): SelectSelector({
        "options": [ELEVATION_FROM_VERTICAL, ELEVATION_FROM_FLAT], "translation_key": "elevation_reference",
    }),
    probatio.Required(CONF_TRACKING_TYPE, default="separate"): SelectSelector({
        "options": ["separate", "combined", "horizontal", "vertical"], "translation_key": "tracking_type",
    }),
    probatio.Optional("optional"): section(
        probatio.Schema({probatio.Optional(key): selector for key, selector in EXTRA_FIELDS.items()}),
        {"collapsed": True},
    ),
})


class FloreSolarisConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    """Discover a tracker or map a set of Home Assistant entities."""

    VERSION = 1
    _pending_address: str

    @staticmethod
    def async_get_options_flow(config_entry):
        return FloreSolarisOptionsFlow()

    async def async_step_user(self, user_input=None):
        if user_input is None:
            configured = self.hass.config_entries.async_entries(DOMAIN)
            addresses = {entry.data[CONF_ADDRESS] for entry in configured if CONF_ADDRESS in entry.data}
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
                options.append({"value": "other", "label": "Autre traqueur"})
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
            return await self.async_step_choose_type()
        return await self._form("user", user_input)

    async def async_step_choose_type(self, user_input=None):
        return self.async_show_menu(step_id="choose_type", menu_options=["manual", "other"])

    async def async_step_select_tracker(self, user_input):
        if user_input[CONF_ADDRESS] == "manual":
            return await self.async_step_manual()
        if user_input[CONF_ADDRESS] == "other":
            return await self.async_step_other()
        return await self._form("user", user_input)

    async def async_step_manual(self, user_input=None):
        return await self._form("user", user_input)

    async def async_step_other(self, user_input=None):
        entry = self._get_reconfigure_entry() if self.source == config_entries.SOURCE_RECONFIGURE else None
        return await self._entity_form(user_input, entry)

    async def async_step_password(self, user_input=None):
        return await self._form("password", user_input, address=self._pending_address)

    async def async_step_reconfigure(self, user_input=None):
        entry = self._get_reconfigure_entry()
        if CONF_ENTITIES in entry.data:
            return await self.async_step_other(user_input)
        return await self._form("reconfigure", user_input, entry)

    async def async_step_reauth(self, entry_data):
        return await self.async_step_reauth_confirm()

    async def async_step_reauth_confirm(self, user_input=None):
        return await self._form("reauth_confirm", user_input, self._get_reauth_entry())

    async def _entity_form(self, user_input: dict | None, entry: TrackerConfigEntry | None = None):
        registry = er.async_get(self.hass)
        errors: dict[str, str] = {}
        suggested = user_input or {}
        if user_input is not None:
            entities = {}
            inputs = {field: user_input[field] for field in POSITION_FIELDS}
            inputs.update(user_input.get("optional", {}))
            for key, reference in inputs.items():
                entity_id = er.async_resolve_entity_id(registry, reference)
                registered = registry.async_get(entity_id) if entity_id is not None else None
                state = self.hass.states.get(entity_id) if entity_id is not None else None
                if entity_id is None or (registered is None and state is None):
                    errors[key] = "unknown_input"
                    continue
                if key in POSITION_FIELDS and state and state.state not in (STATE_UNAVAILABLE, STATE_UNKNOWN):
                    azimuth = key == CONF_TRACKER_AZIMUTH
                    from_flat = not azimuth and user_input[CONF_ELEVATION_REFERENCE] == ELEVATION_FROM_FLAT
                    if read_angle(state, azimuth=azimuth, from_flat=from_flat) is None:
                        errors[key] = "invalid_angle"
                entities[key] = registered.id if registered is not None else entity_id
            if not errors:
                azimuth, elevation = (entities[field] for field in POSITION_FIELDS)
                if azimuth == elevation:
                    errors[CONF_TRACKER_ELEVATION] = "same_input"
                else:
                    unique_id = f"entities:{azimuth}:{elevation}"
                    await self.async_set_unique_id(unique_id)
                    existing = self.hass.config_entries.async_entry_for_domain_unique_id(DOMAIN, unique_id)
                    if existing and (entry is None or existing.entry_id != entry.entry_id):
                        return self.async_abort(reason="already_configured")
                    title = user_input.get(CONF_NAME, "").strip() or DEFAULT_TRACKER_NAME
                    data = {
                        CONF_ENTITIES: entities,
                        CONF_TRACKING_TYPE: user_input[CONF_TRACKING_TYPE],
                        CONF_ELEVATION_REFERENCE: user_input[CONF_ELEVATION_REFERENCE],
                    }
                    if entry:
                        return self.async_update_reload_and_abort(entry, title=title, unique_id=unique_id, data=data)
                    return self.async_create_entry(title=title, data=data)
        elif entry:
            sources = {
                key: entity_id
                for key, reference in entry.data[CONF_ENTITIES].items()
                if (entity_id := er.async_resolve_entity_id(registry, reference)) is not None
            }
            suggested = {
                CONF_NAME: entry.title,
                CONF_TRACKING_TYPE: entry.data[CONF_TRACKING_TYPE],
                CONF_ELEVATION_REFERENCE: entry.data[CONF_ELEVATION_REFERENCE],
                "optional": {key: value for key, value in sources.items() if key not in POSITION_FIELDS},
                **{key: value for key, value in sources.items() if key in POSITION_FIELDS},
            }
        return self.async_show_form(
            step_id="other",
            data_schema=self.add_suggested_values_to_schema(OTHER_TRACKER_SCHEMA, suggested),
            errors=errors,
        )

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


class FloreSolarisOptionsFlow(config_entries.OptionsFlowWithReload):
    """Choose the readings shown in the power and energy instrument."""

    async def async_step_init(self, user_input=None):
        registry = er.async_get(self.hass)
        options = self.config_entry.options
        errors: dict[str, str] = {}
        if user_input is not None:
            selected = {CONF_ENERGY_SOURCE: user_input[CONF_ENERGY_SOURCE]}
            for field in ENERGY_FIELDS:
                references = []
                for reference in user_input.get(field, ()):
                    entity_id = er.async_resolve_entity_id(registry, reference)
                    registered = registry.async_get(entity_id) if entity_id else None
                    if registered:
                        references.append(registered.id)
                    elif entity_id and self.hass.states.get(entity_id):
                        references.append(entity_id)
                    else:
                        errors[field] = "unknown_input"
                selected[field] = list(dict.fromkeys(references))
            if not errors:
                return self.async_create_entry(title="", data=selected)
            suggested = user_input
        else:
            suggested = {
                CONF_ENERGY_SOURCE: options.get(CONF_ENERGY_SOURCE, "auto"),
                **{
                    field: [entity_id for entity_id in entities if entity_id is not None]
                    for field, entities in resolve_energy_entities(registry, options).items()
                },
            }

        mode = ["auto", "jsy_2", "entities", "none"]
        if CONF_ENTITIES in self.config_entry.data:
            mode = ["auto", "entities", "none"]
        schema = vol.Schema({
            vol.Required(CONF_ENERGY_SOURCE, default="auto"): SelectSelector({
                "options": mode, "translation_key": "energy_source",
            }),
            **{vol.Optional(field): METER_ENTITIES for field in ENERGY_FIELDS},
        })
        return self.async_show_form(
            step_id="init",
            data_schema=self.add_suggested_values_to_schema(schema, suggested),
            errors=errors,
        )
