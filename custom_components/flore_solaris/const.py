"""Flore Solaris integration constants."""

DOMAIN = "flore_solaris"
FRONTEND_PATH = "/flore_solaris_local"
CONF_ADDRESS = "address"
CONF_ENTITIES = "entities"
CONF_TRACKER_AZIMUTH = "tracker_azimuth"
CONF_TRACKER_ELEVATION = "tracker_elevation"
CONF_TRACKING_TYPE = "tracking_type"
CONF_ELEVATION_REFERENCE = "elevation_reference"
CONF_ENERGY_SOURCE = "energy_source"
CONF_POWER_ENTITIES = "power_entities"
CONF_ENERGY_ENTITIES = "energy_entities"
CONF_PEAK_POWER = "peak_power"
CONF_POWER_ENTITIES_2 = "power_entities_2"
CONF_ENERGY_ENTITIES_2 = "energy_entities_2"
CONF_PEAK_POWER_2 = "peak_power_2"
CONF_ENERGY_NAME = "energy_name"
CONF_ENERGY_NAME_2 = "energy_name_2"
CONF_PRODUCTION_LAYOUT = "production_layout"
CONF_TOTAL_NAME = "production_total_name"
ELEVATION_FROM_FLAT = "from_flat"
ELEVATION_FROM_VERTICAL = "from_vertical"
SUN_ENTITY = "sun.sun"
ENDSTOP_DIRECTIONS = ("east", "west", "north", "south")
MEASUREMENT_FIELDS = (
    "wind", "wind_peak", "temperature", "humidity", "pressure", "voltage",
    "enclosure_temperature", "brightness", "uptime", "wifi_signal",
    "horizontal_actuator", "vertical_actuator",
)
POLL_SECONDS = 2
CONFIG_REFRESH_SECONDS = 120
