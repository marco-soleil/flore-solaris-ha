import { SPEED_TO_KMH, weatherCondition } from "./weather.js?v=0.1.15";

export const FORECAST_MODES = {
  hourly: "6 prochaines heures",
  twice_daily: "6 prochaines demi-journées",
  daily: "6 prochains jours",
};

const WEATHER_CODES = {
  0: "sunny", 1: "sunny", 2: "partlycloudy", 3: "cloudy", 45: "fog", 48: "fog",
  51: "rainy", 53: "rainy", 55: "rainy", 56: "snowy-rainy", 57: "snowy-rainy",
  61: "rainy", 63: "rainy", 65: "pouring", 66: "snowy-rainy", 67: "snowy-rainy",
  71: "snowy", 73: "snowy", 75: "snowy", 77: "snowy", 80: "rainy", 81: "rainy", 82: "pouring",
  85: "snowy", 86: "snowy", 95: "lightning-rainy", 96: "hail", 97: "lightning-rainy", 99: "hail",
};
const ICONS = {
  "clear-night": "🌙", sunny: "☀️", partlycloudy: "🌤️", cloudy: "☁️", fog: "🌫️",
  rainy: "🌦️", pouring: "🌧️", snowy: "🌨️", "snowy-rainy": "🌨️", hail: "🌨️",
  lightning: "⛈️", "lightning-rainy": "⛈️", windy: "💨", "windy-variant": "🌥️", exceptional: "⚠",
};
const FEATURES = { hourly: 2, twice_daily: 4, daily: 1 };
const REFRESH = 30 * 60_000;
const RETRY = 5 * 60_000;
const providerCache = new Map();
const openMeteoCache = new Map();
const condition = code => WEATHER_CODES[code];

function forecastDaylight(hass, time) {
  const sun = hass.states?.["sun.sun"];
  const rising = Date.parse(sun?.attributes.next_rising);
  const setting = Date.parse(sun?.attributes.next_setting);
  if (Number.isFinite(rising) && Number.isFinite(setting)) {
    const first = Math.min(rising, setting), last = Math.max(rising, setting);
    return (time >= first && time < last) === (rising < setting);
  }
  if (sun?.state === "above_horizon") return true;
  if (sun?.state === "below_horizon") return false;
  return undefined;
}

function forecastIcon(conditionName, isDay) {
  if (isDay === false) {
    if (conditionName === "sunny") return "🌙";
    if (conditionName === "partlycloudy") return "🌙☁️";
    if (conditionName === "windy-variant") return "☁️";
    if (conditionName === "rainy") return "🌧️";
  }
  return ICONS[conditionName] ?? "·";
}

function cached(cache, key, read) {
  const entry = cache.get(key);
  if (entry && entry.until > Date.now()) return entry.request;
  const next = { until: Infinity };
  next.request = Promise.resolve().then(read).catch(() => null).then(result => {
    next.until = Date.now() + (result ? REFRESH : RETRY);
    return result;
  });
  cache.set(key, next);
  return next.request;
}

function fromHomeAssistant(hass, source, mode) {
  const { entity_id: id, attributes } = source;
  const features = attributes.supported_features;
  if (Number.isFinite(features) && !(features & FEATURES[mode])) return Promise.resolve(null);
  return cached(providerCache, `${id}:${mode}`, async () => {
    const result = await hass.callWS({
      type: "call_service", domain: "weather", service: "get_forecasts",
      service_data: { type: mode }, target: { entity_id: id }, return_response: true,
    });
    const forecast = result?.response?.[id]?.forecast;
    if (!Array.isArray(forecast) || !forecast.length) return null;
    return {
      entries: forecast.map(item => ({
        time: Date.parse(item.datetime), condition: item.condition,
        high: item.temperature, low: item.templow, isDay: item.is_daytime,
        windGust: item.wind_gust_speed,
      })),
      fahrenheit: attributes.temperature_unit === "°F",
    };
  });
}

function openMeteoData(config) {
  const { latitude, longitude } = config ?? {};
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return Promise.resolve(null);
  const coords = [latitude.toFixed(2), longitude.toFixed(2)];
  return cached(openMeteoCache, coords.join(","), async () => {
    const params = new URLSearchParams({
      latitude: coords[0], longitude: coords[1], timeformat: "unixtime", timezone: "auto", forecast_days: "8",
      current: "temperature_2m,relative_humidity_2m,weather_code,cloud_cover,surface_pressure,wind_speed_10m,wind_direction_10m,is_day",
      hourly: "temperature_2m,weather_code,is_day", daily: "weather_code,temperature_2m_max,temperature_2m_min,wind_gusts_10m_max",
    });
    const response = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return null;
    const data = await response.json();
    return data.hourly?.time?.length && data.daily?.time?.length && data.current ? data : null;
  });
}

function localClock(timeZone) {
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short" });
  const hourFormat = new Intl.DateTimeFormat("fr-FR", { timeZone, hour: "2-digit", hourCycle: "h23" });
  const hour = time => hourFormat.formatToParts(time).find(part => part.type === "hour").value;
  const weekday = new Intl.DateTimeFormat("fr-FR", { timeZone, weekday: "short" });
  return { date, hour, weekday };
}

function openMeteoForecast(data, mode, clock) {
  if (mode === "daily") {
    const daily = data.daily;
    return daily.time.map((time, index) => ({
      time: time * 1000, condition: condition(daily.weather_code[index]),
      high: daily.temperature_2m_max[index], low: daily.temperature_2m_min[index],
    }));
  }
  const hourly = data.hourly;
  const hours = hourly.time.map((time, index) => ({
    time: time * 1000, condition: condition(hourly.weather_code[index]),
    isDay: Number.isFinite(hourly.is_day?.[index]) ? Boolean(hourly.is_day[index]) : undefined,
    high: hourly.temperature_2m[index], code: hourly.weather_code[index],
  }));
  if (mode === "hourly") return hours;

  const halves = [];
  let current;
  for (const hour of hours) {
    const localHour = Number(clock.hour(hour.time));
    if (!current || localHour === 6 || localHour === 18) {
      current = { time: hour.time, isDay: localHour >= 6 && localHour < 18, codes: [], temperatures: [] };
      halves.push(current);
    }
    if (Number.isFinite(hour.code)) current.codes.push(hour.code);
    if (Number.isFinite(hour.high)) current.temperatures.push(hour.high);
  }
  return halves.filter(half => half.temperatures.length).map(half => ({
    time: half.time, isDay: half.isDay, condition: condition(Math.max(...half.codes)),
    high: Math.max(...half.temperatures), low: Math.min(...half.temperatures),
  }));
}

function displayForecast(entries, mode, clock, now, fahrenheit, hass) {
  const today = clock.date.format(now);
  const temperature = value => Number.isFinite(value)
    ? `${Math.round(fahrenheit ? (value - 32) * 5 / 9 : value)}°` : "";
  return entries.filter(entry => Number.isFinite(entry.time) && (
    mode === "daily" ? clock.date.format(entry.time) > today : entry.time > now
  )).slice(0, 6).map(entry => {
    const day = clock.weekday.format(entry.time);
    const time = mode === "hourly" ? `${clock.hour(entry.time)} h`
      : day.charAt(0).toUpperCase() + day.slice(1).replace(/\.$/, "");
    const isDay = mode === "daily" ? true : entry.isDay ?? (
      entry.condition === "clear-night" ? false : forecastDaylight(hass, entry.time)
    );
    const part = mode === "twice_daily" && typeof isDay === "boolean" ? isDay ? "Jour" : "Nuit" : "";
    const conditionName = isDay === false && entry.condition === "sunny" ? "clear-night" : entry.condition;
    return {
      time, part, icon: forecastIcon(conditionName, isDay), condition: weatherCondition(conditionName)?.label ?? "",
      temperature: temperature(entry.high), low: temperature(entry.low),
    };
  });
}

function openMeteoCurrent(current) {
  return {
    state: current.is_day === 0 && condition(current.weather_code) === "sunny"
      ? "clear-night" : condition(current.weather_code),
    attributes: {
      temperature: current.temperature_2m, temperature_unit: "°C", humidity: current.relative_humidity_2m,
      pressure: current.surface_pressure, pressure_unit: "hPa", cloud_coverage: current.cloud_cover,
      wind_speed: current.wind_speed_10m, wind_speed_unit: "km/h", wind_bearing: current.wind_direction_10m,
    },
  };
}

export async function readWeather(hass, source, mode, now = Date.now(), strict = false) {
  const timeZone = hass.config?.time_zone;
  const clock = localClock(timeZone);
  const native = source && await fromHomeAssistant(hass, source, mode);
  const nativeEntries = native ? displayForecast(native.entries, mode, clock, now, native.fahrenheit, hass) : [];
  const daily = source && (mode === "daily" ? native : await fromHomeAssistant(hass, source, "daily"));
  const today = clock.date.format(now);
  const todaysGust = daily?.entries.find(entry => clock.date.format(entry.time) === today)?.windGust;
  const speedUnit = source?.attributes.wind_speed_unit;
  const nativePeak = Number.isFinite(todaysGust) && SPEED_TO_KMH[speedUnit]
    ? todaysGust * SPEED_TO_KMH[speedUnit] : null;
  if (strict) return { entries: nativeEntries, gustPeakKmh: nativePeak };
  if (nativeEntries.length === 6) return { entries: nativeEntries, gustPeakKmh: nativePeak };

  const model = await openMeteoData(hass.config);
  if (!model) return { entries: nativeEntries, gustPeakKmh: nativePeak };
  const modelClock = timeZone ? clock : localClock(model.timezone);
  const entries = displayForecast(openMeteoForecast(model, mode, modelClock), mode, modelClock, now, false, hass);
  const index = model.daily.time.findIndex(time => modelClock.date.format(time * 1000) === modelClock.date.format(now));
  const modelPeak = index >= 0 ? model.daily.wind_gusts_10m_max?.[index] : null;
  const useModel = entries.length >= nativeEntries.length;
  return {
    entries: useModel ? entries : nativeEntries,
    gustPeakKmh: useModel && Number.isFinite(modelPeak) ? modelPeak : nativePeak,
    fallback: openMeteoCurrent(model.current),
    openMeteo: true,
  };
}
