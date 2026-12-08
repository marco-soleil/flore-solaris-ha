const CONDITIONS = {
  "clear-night": { label: "Nuit claire", clouds: 0.08 },
  cloudy: { label: "Couvert", clouds: 0.86 },
  exceptional: { label: "Conditions exceptionnelles", clouds: 0.82 },
  fog: { label: "Brouillard", clouds: 0.65, fog: 0.86 },
  hail: { label: "Grêle", clouds: 0.93, rain: 0.55, snow: 0.35 },
  lightning: { label: "Orage", clouds: 0.94 },
  "lightning-rainy": { label: "Orage et pluie", clouds: 0.96, rain: 0.85 },
  partlycloudy: { label: "Partiellement nuageux", clouds: 0.48 },
  pouring: { label: "Forte pluie", clouds: 0.99, rain: 1 },
  rainy: { label: "Pluie", clouds: 0.83, rain: 0.58 },
  snowy: { label: "Neige", clouds: 0.78, snow: 0.8 },
  "snowy-rainy": { label: "Pluie et neige", clouds: 0.91, rain: 0.44, snow: 0.57 },
  sunny: { label: "Ensoleillé", clouds: 0.06 },
  windy: { label: "Venteux", clouds: 0.29 },
  "windy-variant": { label: "Venteux et nuageux", clouds: 0.74 },
};

const SPEED_TO_KMH = { "km/h": 1, "m/s": 3.6, mph: 1.609344, "mi/h": 1.609344, kn: 1.852, "ft/s": 1.09728 };

export const entityName = entity => entity.attributes.friendly_name || entity.entity_id;

export function weatherEntities(hass) {
  return Object.values(hass?.states ?? {}).filter(state => state.entity_id.startsWith("weather."));
}

export function resolveWeather(hass, configured, entities) {
  const states = hass?.states ?? {};
  if (configured === "none") return undefined;
  if (typeof configured === "string" && configured.startsWith("weather.")) return states[configured];
  return states["weather.forecast_home"] ?? states["weather.home"]
    ?? (entities.length === 1 ? entities[0] : undefined);
}

export function normalizeWeather(entity) {
  if (!entity || entity.state === "unavailable" || entity.state === "unknown") return null;

  const attributes = entity.attributes;
  const condition = Object.hasOwn(CONDITIONS, entity.state)
    ? CONDITIONS[entity.state] : { label: entity.state, clouds: 0.25 };
  const cloudCoverage = Number.isFinite(attributes.cloud_coverage)
    ? Math.max(0, Math.min(100, attributes.cloud_coverage)) : null;
  const temperature = Number.isFinite(attributes.temperature) ? {
    value: attributes.temperature, unit: attributes.temperature_unit || "",
  } : null;
  if (temperature?.unit === "°F") {
    temperature.value = (temperature.value - 32) * 5 / 9;
    temperature.unit = "°C";
  }
  const wind = Number.isFinite(attributes.wind_speed) ? {
    value: attributes.wind_speed, unit: attributes.wind_speed_unit || "",
  } : null;
  const speedFactor = Object.hasOwn(SPEED_TO_KMH, wind?.unit) ? SPEED_TO_KMH[wind.unit] : null;
  if (speedFactor) {
    wind.value *= speedFactor;
    wind.unit = "km/h";
  }
  const humidity = Number.isFinite(attributes.humidity) ? { value: attributes.humidity, unit: "%" } : null;
  return {
    label: condition.label,
    cloudCoverage,
    clouds: cloudCoverage === null ? condition.clouds : cloudCoverage / 100,
    fog: condition.fog ?? 0,
    rain: condition.rain ?? 0,
    snow: condition.snow ?? 0,
    windBearing: Number.isFinite(attributes.wind_bearing) ? attributes.wind_bearing : null,
    windKmh: wind?.unit === "km/h" ? wind.value : 0,
    measurements: { wind, temperature, humidity },
  };
}
