"""Configure a tracker over local HTTP or from Home Assistant entities."""

from collections.abc import Mapping
from ipaddress import ip_address
from urllib.parse import urlsplit

import probatio
import voluptuous as vol

from homeassistant import config_entries
from homeassistant.const import CONF_NAME, CONF_PASSWORD, STATE_UNAVAILABLE, STATE_UNKNOWN
from homeassistant.data_entry_flow import section
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.selector import BooleanSelector, ColorRGBSelector, EntitySelector, NumberSelector, SelectSelector, TextSelector

from . import archive
from .api import TrackerAuthError, TrackerError, normalize_address, normalize_snapshot
from .const import (
    CONF_ADDRESS,
    CONF_ELEVATION_REFERENCE,
    CONF_ENERGY_SOURCE,
    CONF_ENTITIES,
    CONF_PEAK_POWER,
    CONF_PEAK_POWER_2,
    CONF_POWER_ENTITIES,
    CONF_POWER_ENTITIES_2,
    CONF_ENERGY_ENTITIES,
    CONF_ENERGY_ENTITIES_2,
    CONF_ENERGY_NAME,
    CONF_ENERGY_NAME_2,
    CONF_PRODUCTION_LAYOUT,
    CONF_TOTAL_NAME,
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
SWITCH_ENTITY = EntitySelector({"filter": {"domain": "switch"}})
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


def _known_addresses(hass) -> dict[str, str]:
    """Offer local IP addresses already associated with HA devices."""
    devices = dr.async_get(hass).devices
    addresses = {}
    for device in devices.values() if isinstance(devices, Mapping) else devices:
        if not device.configuration_url or device.disabled_by:
            continue
        try:
            url = urlsplit(device.configuration_url)
            ip = ip_address(url.hostname or "")
            if not ip.is_private or ip.is_loopback or ip.is_unspecified:
                continue
            address = normalize_address(f"{url.scheme}://{url.netloc}")
        except ValueError:
            continue
        addresses.setdefault(address, device.name_by_user or device.name or str(ip))
    return addresses


class FloreSolarisConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    """Discover a tracker or map a set of Home Assistant entities."""

    VERSION = 1
    _pending_address: str
    _detected: frozenset[str] = frozenset()

    @staticmethod
    def async_get_options_flow(config_entry):
        return FloreSolarisOptionsFlow()

    async def async_step_user(self, user_input=None):
        if user_input is None:
            configured = self.hass.config_entries.async_entries(DOMAIN)
            addresses = {entry.data[CONF_ADDRESS] for entry in configured if CONF_ADDRESS in entry.data}
            device_ids = {entry.unique_id for entry in configured if entry.unique_id}
            discovered = await async_discover_trackers(self.hass)
            self._detected = frozenset(discovered)
            trackers = {
                address: f"{urlsplit(address).netloc} · Flore Solaris"
                for address, device_id in discovered.items()
                if address not in addresses and device_id not in device_ids
            }
            other_addresses = {
                address: f"{urlsplit(address).netloc} · {name}"
                for address, name in sorted(_known_addresses(self.hass).items())
                if address not in addresses and address not in discovered
            }
            trackers.update(other_addresses)
            if trackers:
                options = [
                    {"value": address, "label": label}
                    for address, label in trackers.items()
                ]
                options.append({"value": "manual", "label": "IP / URL"})
                options.append({"value": "other", "label": "Configuration avancée"})
                field = (
                    vol.Required(CONF_ADDRESS, default=next(iter(trackers)))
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

    async def async_step_generic_address(self, user_input=None):
        return self.async_show_menu(
            step_id="generic_address",
            menu_options=["generic", "manual"],
            description_placeholders={"address": urlsplit(self._pending_address).netloc},
        )

    async def async_step_protected_address(self, user_input=None):
        return self.async_show_menu(
            step_id="protected_address",
            menu_options=["password", "generic", "manual"],
            description_placeholders={"address": urlsplit(self._pending_address).netloc},
        )

    async def async_step_generic(self, user_input=None):
        address = self._pending_address
        await self.async_set_unique_id(f"address:{address}")
        self._abort_if_unique_id_configured()
        return self.async_create_entry(
            title=f"Traqueur · {urlsplit(address).netloc}",
            data={
                CONF_ADDRESS: address,
                CONF_ENTITIES: {},
                CONF_TRACKING_TYPE: "separate",
                CONF_ELEVATION_REFERENCE: ELEVATION_FROM_VERTICAL,
            },
        )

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
                    address = entry.data.get(CONF_ADDRESS) if entry else None
                    unique_id = entry.unique_id if entry and address else f"entities:{azimuth}:{elevation}"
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
                        if address:
                            data[CONF_ADDRESS] = address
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
                if entry is None and any(
                    configured.data.get(CONF_ADDRESS) == data[CONF_ADDRESS]
                    for configured in self.hass.config_entries.async_entries(DOMAIN)
                ):
                    return self.async_abort(reason="already_configured")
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
                    if data[CONF_ADDRESS] not in self._detected:
                        return await self.async_step_protected_address()
                    return await self.async_step_password()
                if (
                    step == "user" and errors.get("base") == "cannot_connect"
                    and not data[CONF_PASSWORD] and data[CONF_ADDRESS] not in self._detected
                ):
                    self._pending_address = data[CONF_ADDRESS]
                    return await self.async_step_generic_address()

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

    _en_attente: dict | None = None  # options choisies, en attente de la confirmation de la durée du Replay

    async def async_step_init(self, user_input=None):
        registry = er.async_get(self.hass)
        options = self._en_attente or self.config_entry.options  # « Retour » de la confirmation : garde les choix faits
        errors: dict[str, str] = {}
        if user_input is not None:
            user_input = {**user_input, **user_input.get("second_circuit", {}), **user_input.get("display", {}), **user_input.get("landscape", {}), **user_input.get("appearance", {}), **user_input.get("environment", {}),
                          **user_input.get("forecast", {}), **user_input.get("wind", {}),
                          **user_input.get("weather_readings", {}), **user_input.get("commands", {}),
                          **user_input.get("live_site", {}), **user_input.get("replay", {})}
            environment_fields = (
                "forecast_source", "wind_source", "wind_peak_source",
                "weather_display", "wind_position", "wind_bearing_position", "wind_peak_position",
                "weather_position", "auto_switch", "safety_switch",
                "landscape_mode", "terrain_vegetation", "terrain_distance",
                "panel_count", "panel_layout", "structure_color_rgb",
                "site_send", "site_url", "site_key", "replay_months",
            )
            selected = {
                CONF_ENERGY_SOURCE: user_input[CONF_ENERGY_SOURCE],
                **{field: options[field] for field in environment_fields if field in options},
            }
            for field in environment_fields:
                if field in user_input:
                    selected[field] = user_input[field]
            if "commands" in user_input:
                for field in ("auto_switch", "safety_switch"):
                    if field not in user_input["commands"]:
                        selected.pop(field, None)
            for field in (CONF_PEAK_POWER, CONF_PEAK_POWER_2):
                if field in user_input:
                    selected[field] = user_input[field]
            for field in (CONF_ENERGY_NAME, CONF_ENERGY_NAME_2, CONF_TOTAL_NAME):
                if value := user_input.get(field, "").strip():
                    selected[field] = value
            selected[CONF_PRODUCTION_LAYOUT] = user_input.get(CONF_PRODUCTION_LAYOUT, "separate")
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
                        errors["base"] = "unknown_input"
                selected[field] = list(dict.fromkeys(references))
            for first, second in (
                (CONF_POWER_ENTITIES, CONF_POWER_ENTITIES_2), (CONF_ENERGY_ENTITIES, CONF_ENERGY_ENTITIES_2)
            ):
                if set(selected[first]) & set(selected[second]):
                    errors["base"] = "duplicate_meter"
            if selected.get("site_send") and (
                not str(selected.get("site_url", "")).startswith("https://") or not selected.get("site_key")
            ):
                errors["base"] = "live_site"
            if not errors:
                if selected.get("replay_months", archive.MOIS_DEFAUT) != self.config_entry.options.get("replay_months", archive.MOIS_DEFAUT):
                    self._en_attente = selected
                    return await self.async_step_replay_confirm()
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
            suggested.update({field: options[field] for field in (
                CONF_PEAK_POWER, CONF_PEAK_POWER_2, CONF_ENERGY_NAME, CONF_ENERGY_NAME_2,
                CONF_PRODUCTION_LAYOUT, CONF_TOTAL_NAME,
                "forecast_source", "wind_source", "wind_peak_source",
                "weather_display", "wind_position", "wind_bearing_position", "wind_peak_position",
                "weather_position", "auto_switch", "safety_switch",
                "landscape_mode", "terrain_vegetation", "terrain_distance",
                "panel_count", "panel_layout", "structure_color_rgb",
                "site_send", "site_url", "site_key", "replay_months",
            ) if field in options})

        mode = ["auto", "jsy_2", "jsy_both", "entities", "none"]
        if CONF_ENTITIES in self.config_entry.data:
            mode = ["auto", "entities", "none"]
        peak_power = NumberSelector({"min": 1, "step": 1, "mode": "box", "unit_of_measurement": "Wc"})
        second = probatio.Schema({
            probatio.Optional(CONF_PEAK_POWER_2): peak_power,
            probatio.Optional(CONF_ENERGY_NAME_2): TextSelector(),
            probatio.Optional(CONF_POWER_ENTITIES_2): METER_ENTITIES,
            probatio.Optional(CONF_ENERGY_ENTITIES_2): METER_ENTITIES,
        })
        display = probatio.Schema({
            probatio.Required(CONF_PRODUCTION_LAYOUT, default="separate"): SelectSelector({
                "options": ["separate", "total"], "translation_key": "production_layout",
            }),
            probatio.Optional(CONF_TOTAL_NAME): TextSelector(),
        })
        landscape = probatio.Schema({
            probatio.Required("landscape_mode", default="simulated"): SelectSelector({
                "options": ["simulated", "ign"], "translation_key": "landscape_mode", "mode": "dropdown",
            }),
            probatio.Required("terrain_vegetation", default="stylized"): SelectSelector({
                "options": ["stylized", "raw"], "translation_key": "terrain_vegetation", "mode": "dropdown",
            }),
            probatio.Required("terrain_distance", default="0.6"): SelectSelector({
                "options": ["0.6", "0.75", "1"], "translation_key": "terrain_distance", "mode": "dropdown",
            }),
        })
        appearance = probatio.Schema({
            probatio.Required("panel_count", default="auto"): SelectSelector({
                "options": ["auto", *(str(count) for count in range(1, 10))],
                "translation_key": "panel_count", "mode": "dropdown",
            }),
            probatio.Required("panel_layout", default="auto"): SelectSelector({
                "options": ["auto", "horizontal", "vertical"],
                "translation_key": "panel_layout", "mode": "dropdown",
            }),
            probatio.Required("structure_color_rgb", default=[115, 127, 128]): ColorRGBSelector(),
        })
        weather_entities = sorted(
            state for state in self.hass.states.async_entity_ids() if state.startswith("weather.")
        )
        selected_forecast = suggested.get("forecast_source")
        if selected_forecast and selected_forecast.startswith("weather.") and selected_forecast not in weather_entities:
            weather_entities.append(selected_forecast)
        forecast_options = [
            {"value": "auto", "label": "Automatique"},
            {"value": "open-meteo", "label": "Open-Meteo"},
            *({"value": entity_id, "label": self.hass.states.get(entity_id).name if self.hass.states.get(entity_id) else entity_id}
              for entity_id in weather_entities),
        ]
        source_options = ["tracker", "weather"]
        detail_positions = ["with_wind", "footer", "hide"]
        forecast = probatio.Schema({
            probatio.Required("forecast_source", default="auto"): SelectSelector({
                "options": forecast_options, "mode": "dropdown",
            }),
        })
        wind = probatio.Schema({
            probatio.Required("wind_source", default="tracker"): SelectSelector({
                "options": source_options, "translation_key": "wind_source", "mode": "dropdown",
            }),
            probatio.Required("wind_position", default="footer"): SelectSelector({
                "options": ["scene", "footer"], "translation_key": "wind_position", "mode": "dropdown",
            }),
            probatio.Required("wind_bearing_position", default="with_wind"): SelectSelector({
                "options": detail_positions, "translation_key": "wind_bearing_position", "mode": "dropdown",
            }),
            probatio.Required("wind_peak_source", default="tracker"): SelectSelector({
                "options": source_options, "translation_key": "wind_peak_source", "mode": "dropdown",
            }),
            probatio.Required("wind_peak_position", default="with_wind"): SelectSelector({
                "options": detail_positions, "translation_key": "wind_peak_position", "mode": "dropdown",
            }),
        })
        weather_readings = probatio.Schema({
            probatio.Required("weather_display", default="tracker"): SelectSelector({
                "options": ["weather", "tracker"], "translation_key": "weather_display", "mode": "dropdown",
            }),
            probatio.Required("weather_position", default="summary"): SelectSelector({
                "options": ["wind", "summary"], "translation_key": "weather_position", "mode": "dropdown",
            }),
        })
        commands = probatio.Schema({
            probatio.Optional("auto_switch"): SWITCH_ENTITY,
            probatio.Optional("safety_switch"): SWITCH_ENTITY,
        })
        live_site = probatio.Schema({
            probatio.Required("site_send", default=False): BooleanSelector(),
            probatio.Optional("site_url"): TextSelector({"type": "url"}),
            probatio.Optional("site_key"): TextSelector({"type": "password"}),
        })
        replay = probatio.Schema({
            probatio.Required("replay_months", default=archive.MOIS_DEFAUT): NumberSelector({
                "min": 1, "max": 120, "step": 1, "mode": "slider", "unit_of_measurement": "mois",
            }),
        })
        esp = bool(self.config_entry.data.get("esp_config"))
        place = await self.hass.async_add_executor_job(archive.place, self.hass, self.config_entry.entry_id) if esp else None
        schema = probatio.Schema({
            probatio.Required(CONF_ENERGY_SOURCE, default="auto"): SelectSelector({
                "options": mode, "translation_key": "energy_source",
            }),
            probatio.Optional(CONF_PEAK_POWER): peak_power,
            probatio.Optional(CONF_ENERGY_NAME): TextSelector(),
            probatio.Optional(CONF_POWER_ENTITIES): METER_ENTITIES,
            probatio.Optional(CONF_ENERGY_ENTITIES): METER_ENTITIES,
            probatio.Optional("second_circuit"): section(
                self.add_suggested_values_to_schema(second, suggested), {"collapsed": True}
            ),
            probatio.Optional("forecast"): section(
                self.add_suggested_values_to_schema(forecast, suggested), {"collapsed": True}
            ),
            probatio.Optional("wind"): section(
                self.add_suggested_values_to_schema(wind, suggested), {"collapsed": True}
            ),
            probatio.Optional("weather_readings"): section(
                self.add_suggested_values_to_schema(weather_readings, suggested), {"collapsed": True}
            ),
            probatio.Optional("commands"): section(
                self.add_suggested_values_to_schema(commands, suggested), {"collapsed": True}
            ),
            probatio.Optional("display"): section(
                self.add_suggested_values_to_schema(display, suggested), {"collapsed": True}
            ),
            probatio.Optional("appearance"): section(
                self.add_suggested_values_to_schema(appearance, suggested), {"collapsed": True}
            ),
            **({probatio.Optional("landscape"): section(
                self.add_suggested_values_to_schema(landscape, suggested), {"collapsed": True}
            )} if CONF_ENTITIES not in self.config_entry.data else {}),
            **({probatio.Optional("live_site"): section(
                self.add_suggested_values_to_schema(live_site, suggested), {"collapsed": True}
            )} if esp else {}),
            **({probatio.Optional("replay"): section(
                self.add_suggested_values_to_schema(replay, suggested), {"collapsed": True}
            )} if esp else {}),
        })
        return self.async_show_form(
            step_id="init",
            data_schema=self.add_suggested_values_to_schema(schema, suggested),
            errors=errors,
            description_placeholders={
                "libre": archive.octets(place["libre"]), "taille": archive.octets(place["taille"]),
                "archives": archive.octets(place["archives"]), "jours": str(place["jours"]),
            } if place else None,
        )

    async def async_step_replay_confirm(self, user_input=None):
        """Poids de la durée choisie et sa part de la place libre, avant d'enregistrer."""
        place = await self.hass.async_add_executor_job(archive.place, self.hass, self.config_entry.entry_id)
        mois = int(self._en_attente["replay_months"])
        poids = archive.jours_gardes(mois) * place["par_jour"]
        if place["libre"] < 1e9:  # moins de 1 Go libre : Home Assistant lui-même est en danger
            conseil = max(1, min(120, int(place["libre"] * 0.01 / (place["par_jour"] * archive.JOURS_PAR_MOIS))))
            avis = (f"⚠ Le disque de Home Assistant n'a plus que {archive.octets(place['libre'])} libres. "
                    "Home Assistant risque de s'arrêter quand il sera plein, avec ou sans le Replay. "
                    f"Durée conseillée : {_duree(conseil)} ({archive.octets(archive.jours_gardes(conseil) * place['par_jour'])}).")
        else:
            avis = f"✓ Place négligeable : le disque garde {archive.octets(place['libre'] - poids)} libres."
        return self.async_show_menu(
            step_id="replay_confirm",
            menu_options=["replay_save", "init"],
            description_placeholders={
                "duree": _duree(mois), "poids": archive.octets(poids),
                "part": f"{poids / place['libre'] * 100:.3g} %".replace(".", ","), "avis": avis,
            },
        )

    async def async_step_replay_save(self, user_input=None):
        return self.async_create_entry(title="", data=self._en_attente)


def _duree(mois: int) -> str:
    """1 mois, 11 mois, 1 an, 2 ans 6 mois."""
    ans, reste = divmod(mois, 12)
    texte = f"{ans} an{'s' if ans > 1 else ''}" if ans else ""
    return f"{texte} {reste} mois".strip() if reste else texte
