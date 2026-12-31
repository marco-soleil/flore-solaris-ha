import { createSolarScene } from "./scene.js?v=0.1.30";
import { normalizeStructureColor } from "./geometry.js?v=0.1.27";
import { entityName, normalizeWeather, resolveWeather, weatherEntities } from "./weather.js?v=0.1.27";
import { FORECAST_MODES, readWeather } from "./forecast.js?v=0.1.27";
import { bearingLabel, createWindsock, WIND_UNITS } from "./windsock.js?v=0.1.27";
import {
  CardMeasurements, measurementName, measurementStyles, POSITION_LABELS, positionGridStyles,
} from "./card-measurements.js?v=0.1.34";
import { FloreSolarisMeasurementEditor } from "./measurement-editor.js?v=0.1.27";
import { placeOverlay } from "./overlay-layout.js?v=0.1.27";

const format = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 });
const energyFormat = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const replayEnergyFormat = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); // Replay : 2 décimales, comme le film de l'ESP
const integerFormat = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 });
const displayAngle = value => Number.isFinite(value) ? `${format.format(value)}°` : "—";
const isTracker = state => state?.attributes?.flore_solaris === true;
const trackerStates = hass => Object.values(hass?.states ?? {}).filter(isTracker);
const configuredEntity = hass => Object.values(hass?.states ?? {}).find(isTracker)?.entity_id;
const CARD_VERSION = "0.1.41";
function terrainNearBuffer(close) {
  const { size, step_m: step, altitudes_m: heights } = close;
  const at = (x, y) => {
    const column = Math.max(0, Math.min(size - 1.001, (size - 1) / 2 + x / step));
    const row = Math.max(0, Math.min(size - 1.001, (size - 1) / 2 - y / step));
    const left = Math.floor(column), top = Math.floor(row), fx = column - left, fy = row - top;
    return heights[top * size + left] * (1 - fx) * (1 - fy)
      + heights[top * size + left + 1] * fx * (1 - fy)
      + heights[(top + 1) * size + left] * (1 - fx) * fy
      + heights[(top + 1) * size + left + 1] * fx * fy;
  };
  const buffer = new Float32Array(256 * 256);
  for (let row = 0; row < 256; row++) for (let col = 0; col < 256; col++) {
    buffer[row * 256 + col] = at((col - 128) * .44, (128 - row) * .477);
  }
  return buffer.buffer;
}
const ANGLE_UNITS = new Set(["", "°", "deg", "degree", "degrees", "rad", "radian", "radians"]);
const ATMOSPHERE_UNITS = { temperature: "°C", humidity: "%", pressure: "hPa" };
const DETAIL_UNITS = { voltage: "V", brightness: "", enclosure_temperature: "°C" };
const CABINET_FIELDS = ["enclosure_temperature", "voltage", "wifi_signal"];
const SOLAR_TIMES = ["sunrise", "noon", "sunset"];
const TYPES = {
  separate: "Deux axes séparés",
  combined: "Deux axes combinés",
  vertical: "Axe vertical",
  horizontal: "Axe horizontal",
};
const WIND_PREFERENCE = "flore-solaris:wind-unit";
const FORECAST_PREFERENCE = "flore-solaris:forecast-period";
const PANEL_TRACKER_PREFERENCE = "flore-solaris:panel-tracker";
const measurement = (value, unit) => Number.isFinite(value)
  ? [format.format(value), unit].filter(Boolean).join(" ") : "—";
const selectOptions = new WeakMap();

function updateOptions(select, options, value) {
  const signature = JSON.stringify(options);
  if (signature !== selectOptions.get(select)) {
    select.replaceChildren(...options.map(([id, name]) => new Option(name, id)));
    selectOptions.set(select, signature);
  }
  select.value = value;
}

function weatherOptions(entities, selected) {
  const options = [["", "Automatique"], ["open-meteo", "Open-Meteo"], ["none", "Désactivée"],
    ...entities.map(entity => [entity.entity_id, entityName(entity)])];
  if (selected && !options.some(([id]) => id === selected)) options.push([selected, selected]);
  return options;
}

function angleUnit(state) {
  return String(state?.attributes.unit_of_measurement ?? "").trim().toLowerCase();
}

function panelAngle(state) {
  if (!state?.state?.trim()) return null;
  const unit = angleUnit(state);
  if (!ANGLE_UNITS.has(unit)) return null;
  const value = Number(state.state);
  if (!Number.isFinite(value)) return null;
  return unit.startsWith("rad") ? value * 180 / Math.PI : value;
}

const template = document.createElement("template");
template.innerHTML = `
<style>
  :host {
    display: block;
    color: var(--primary-text-color, #192825);
    --quiet: var(--secondary-text-color, #4a625d);
    --line: var(--divider-color, #cddbd6);
    --surface: var(--ha-card-background, var(--card-background-color, #fbfcfa));
    --footer-surface: light-dark(#f3f5f4, #141919);
    --stage: light-dark(#dce7e3, #26352f);
    --selected: light-dark(#214b40, #c0e0d1);
    --selected-ink: light-dark(#fff, #1a3128);
    --alarm: light-dark(#88401b, #ffbd82);
    --alarm-bg: light-dark(#ffead9, #513629);
  }
  [hidden] { display: none !important; }
  .replay-open { display: block; margin: 9px 0 0; padding: 6px 9px; border: 1px solid var(--line);
    border-radius: 6px; background: transparent; color: var(--primary-text-color); font: inherit; cursor: pointer; }
  ha-card { display: block; position: relative; isolation: isolate; overflow: hidden; background: var(--surface); }
  ha-card[data-night]::after {
    content: ""; position: absolute; inset: 0; z-index: 4; background: #0004; pointer-events: none;
  }
  ha-card[data-night] .tracker-details { position: relative; z-index: 5; background: var(--footer-surface); }
  .freshness { color: var(--alarm); background: var(--alarm-bg); padding: 3px 7px; border-radius: 5px;
    font-weight: 650; font-size: 12px; }
  .stage { position: relative; overflow: hidden; container-type: inline-size; border-block: 1px solid var(--line);
    background: radial-gradient(ellipse at 48% 23%, var(--surface), var(--stage) 85%); }
  .tracker-view { display: block; width: 100%; aspect-ratio: 1.76; min-height: 225px; max-height: 510px;
    height: auto; touch-action: pan-y; cursor: grab; }
  .tracker-view:active { cursor: grabbing; }
  .stage[data-offline] .tracker-view { opacity: .48; }
  .stage[data-no-position] .tracker-view { visibility: hidden; }
  .stage[data-no-position] .views, .stage[data-no-position] .compass, .stage[data-no-position] .markers { display: none; }
  .position-hint { position: absolute; inset: 30% 23% auto; margin: 0; padding: 8px; text-align: center;
    color: var(--quiet); font-size: 13px; pointer-events: none; }
  .stage[data-offline] .markers, .stage[data-offline] .compass { visibility: hidden; }
  .markers { position: absolute; inset: 0; pointer-events: none; }
  .marker { position: absolute; }
  .marker span { padding: 2px 5px; border-radius: 5px; background: var(--alarm-bg); color: var(--alarm); font-size: 12px; font-weight: 600; }
  .views { position: absolute; bottom: 10px; right: 10px; display: flex; gap: 3px; padding: 3px;
    border: 1px solid #d5edf152; border-radius: 10px; background: #122126eb; color: #e7f2ee; }
  button { min-height: 40px; padding: 4px 10px; border: 0; border-radius: 7px; background: transparent; color: inherit; font: inherit; cursor: pointer; }
  button[aria-pressed="true"] { background: var(--selected); color: var(--selected-ink); }
  .instruments { position: absolute; top: 10px; right: 10px; width: 116px; display: grid; gap: 7px; pointer-events: none; }
  .compass, .wind-screen, .energy-screen { border: 1px solid #d5edf152; border-radius: 12px;
    background: var(--cartouche-background, #122126eb); color: #e7f2ee;
    text-shadow: var(--cartouche-text-shadow, none); }
  .compass { display: grid; justify-items: center; gap: 5px; padding: 6px 8px; }
  .compass-dial { position: relative; width: 77px; aspect-ratio: 1; border: 1px solid #a9c5cc70;
    border-radius: 50%; background: var(--cartouche-dial-background, radial-gradient(circle, transparent 57%, #a9c5cc27 58%, transparent 60%)); }
  .compass-dial::before { content: ""; position: absolute; top: -4px; left: calc(50% - 3px);
    border: 3px solid transparent; border-top-color: #edf5f2; }
  .compass [data-bearing], .compass-sun { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); }
  .compass [data-bearing] { font-size: 10px; font-weight: 650; color: #b7c8c9; }
  .compass [data-bearing="0"] { color: #fff; }
  .compass-sun { width: 8px; height: 8px; border-radius: 50%; background: #ffba68; box-shadow: 0 0 0 2px #ffba6844; }
  .compass-tracker { position: absolute; left: calc(50% - 4px); bottom: 50%; width: 8px; height: 20px;
    background: #8de2bb; clip-path: polygon(50% 0, 100% 100%, 50% 82%, 0 100%); transform-origin: 50% 100%; }
  .compass-heading { white-space: nowrap; font-size: 10px; font-weight: 650; font-variant-numeric: tabular-nums; }
  .compass-legend { display: flex; gap: 7px; color: #d3e2dd; font-size: 10px; }
  .compass-legend .pv { color: #8de2bb; }
  .compass-legend .sun { color: #ffba68; }
  .wind-screen, .energy-screen { padding: 5px 7px 7px; pointer-events: auto; }
  .wind-display { display: flex; justify-content: center; }
  .wind-unit { display: inline-flex; gap: 3px; align-items: baseline; padding: 2px 3px; min-height: 24px;
    border: 1px solid transparent; white-space: nowrap; border-radius: 5px; font-variant-numeric: tabular-nums; font-weight: 650; }
  .wind-unit:hover, .wind-unit:focus-visible { background: #6a948d36; border-color: #a9c5cc70; }
  .windsock { display: block; width: 100%; height: auto; aspect-ratio: 216 / 132; }
  .wind-direction { display: flex; align-items: center; gap: 5px; font-size: 10px; white-space: nowrap; color: #d3ded9; }
  .wind-arrow { display: inline-block; font-size: 13px; line-height: 15px; color: #a9dec9; }
  .wind-peak { margin-top: 2px; color: #a0b3ad; font-size: 9px; font-variant-numeric: tabular-nums; }
  .stage[data-wind] .tracker-view { min-height: 320px; }
  .stage[data-energy] .tracker-view { min-height: 425px; }
  @container (max-width: 760px) {
    .views { right: auto; left: 7px; }
  }
  @container (max-width: 550px) {
    .instruments { right: 6px; top: 6px; width: 92px; gap: 5px; }
    .compass { gap: 3px; padding: 4px 5px; }
    .compass-dial { width: 59px; }
    .compass-tracker { height: 15px; }
    .wind-screen, .energy-screen { padding: 4px; }
    .stage[data-energy] .tracker-view { min-height: 390px; }
    .views { bottom: 7px; font-size: 12px; }
  }
  footer { padding: 12px 18px; }
  .local-weather { border-top: 1px solid var(--line); margin-top: 12px; padding-top: 10px; }
  .weather-heading p { margin: 0; color: var(--quiet); font-size: 13px; }
  .weather-heading strong { color: var(--primary-text-color); }
  .weather-picker, .tracker-weather-position select { min-height: 36px; max-width: 100%; padding: 4px 8px; border: 1px solid var(--line);
    border-radius: 6px; background: var(--surface); color: inherit; font: inherit; font-size: 12px; }
  .fallback { margin: 14px; color: var(--quiet); }
  ${measurementStyles}
  ${positionGridStyles}
  :host { container-type: inline-size; }
  ha-card { border: 1px solid var(--line); border-radius: 12px; }
  .tracker-context {
    display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; padding: 6px 10px;
    font-size: 13px; overflow-wrap: anywhere;
  }
  .tracker-context slot[name="tracker"] { margin-left: auto; }
  .tracker-context:not(:has(> :not([hidden]))), .message-band:not(:has(> :not([hidden]))) { display: none; }
  .production-screens {
    display: flex; width: max-content; max-width: 100%; align-items: end; gap: 4px;
  }
  .stage > .production-screens { position: absolute; }
  .stage > .production-screens:not([data-placed]) { visibility: hidden; }
  .production-overflow { display: flex; flex-wrap: wrap; gap: 6px; min-width: 0; }
  .production-overflow:not(:has(.production-screens:not([hidden]))) { display: none; }
  .production-screens .energy-screen {
    --gauge-width: clamp(70px, 16cqi, 112px);
    width: var(--gauge-width); box-sizing: border-box; padding: 3px 4px; border-radius: 6px;
    text-align: center; font-variant-numeric: tabular-nums;
  }
  .production-screens .energy-screen[data-total] { width: max-content; min-width: var(--gauge-width); max-width: max(106px, min(160px, 33cqi)); }
  .energy-screen[data-total] .power-reading { width: calc(var(--gauge-width) - 10px); margin-inline: auto; }
  .compact-production {
    display: none; grid-template-columns: minmax(0, auto) max-content max-content; column-gap: 5px;
    box-sizing: border-box; max-width: min(185px, calc(100cqi - 12px));
    padding: 2px 4px; white-space: nowrap;
    border: 1px solid #d5edf152; border-radius: 6px; background: var(--cartouche-background, #122126eb); color: #e7f2ee;
    text-shadow: var(--cartouche-text-shadow, none);
    font-variant-numeric: tabular-nums;
  }
  .compact-production > div {
    display: grid; grid-column: 1 / -1; grid-template-columns: subgrid;
    align-items: baseline; padding-block: 4px; line-height: 1.2;
  }
  .compact-production > div + div { border-top: 1px solid #a9c5cc42; }
  .compact-production b { color: #b7c8c9; font-size: 9px; font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .compact-production strong { font-size: 11px; text-align: right; }
  .compact-production span { font-size: 10px; text-align: right; }
  .energy-channel { margin: 0 0 2px; color: #b7c8c9; font-size: clamp(9px, 2.45cqi, 11px); line-height: 1.15;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .power-gauge { position: relative; }
  .power-gauge[data-unscaled] .power-value { position: static; display: block; }
  .power-gauge svg { width: 100%; height: auto; display: block; }
  .gauge-needle { transform-origin: 60px 58px; transition: transform 320ms ease-out; }
  @media (prefers-reduced-motion: reduce) { .gauge-needle { transition: none; } }
  .power-gauge .power-value {
    position: absolute; inset: auto 0 0; font-size: clamp(10px, 2.45cqi, 14px);
    line-height: 1.15; font-weight: 650; color: #eff7f0; white-space: nowrap;
  }
  .power-gauge .power-value[data-long] { font-size: clamp(9px, 2.15cqi, 13px); }
  .energy-screen .energy-reading { margin: 2px 0 0; padding: 2px 0 0; border-top: 1px solid #a9c5cc42; }
  .power-reading[hidden] + .energy-reading { margin: 0; padding: 0; border-top: 0; }
  .energy-reading .energy-value { font-size: clamp(10px, 2.8cqi, 15px); line-height: 1.2; color: #eff7f0; }
  .windsock, .power-gauge svg, .compass-tracker, .compass-sun, .atmosphere svg {
    filter: var(--cartouche-object-shadow, none);
  }
  .stage[data-hide-compass] .compass, .stage[data-hide-weather] .wind-screen,
  ha-card[data-hide-production] .production-screens,
  ha-card[data-hide-production] .production-overflow,
  .stage[data-hide-solar-times] .solar-times { display: none; }
  @container (max-width: 460px) {
    .production-screens { flex-direction: column; }
  }
  @container (max-width: 360px) {
    .production-screens[data-separate] .energy-screen { display: none; }
    .production-screens[data-separate] .compact-production { display: grid; }
    .production-screens[data-separate][data-secondary] { display: none; }
  }

  .stage .tracker-view, .stage[data-wind] .tracker-view, .stage[data-energy] .tracker-view {
    aspect-ratio: 1.54; min-height: 253px; max-height: 480px;
  }
  .stage .marker { display: block; opacity: 0; transform: none; transition: opacity 115ms ease-in-out; }
  .stage .marker[data-visible] { opacity: 1; }
  .stage .marker span {
    display: block; width: max-content; position: absolute; bottom: 6px; left: 0; font-size: 11px;
    transform: translateX(calc(-50% + var(--label-shift, 0px)));
    transition: transform 110ms ease-out;
  }
  [data-severity="1"] { --diagnostic-color: #85caff; }
  [data-severity="2"] { --diagnostic-color: #ffc078; }
  [data-severity="3"], [data-severity="alarm"] { --diagnostic-color: #ff918c; }
  .diagnostic-layer { position: absolute; inset: 0; z-index: 1; pointer-events: none; }
  .stage[data-no-position] .diagnostic-layer, .stage[data-offline] .diagnostic-layer { display: none; }
  .diagnostic-pin { position: absolute; }
  .diagnostic-symbol {
    display: grid; place-items: center; position: absolute; width: 21px; height: 21px;
    transform: translate(-50%, -50%); border: 2px solid var(--diagnostic-color);
    border-radius: 50%; background: var(--diagnostic-color); color: #17201f;
    box-shadow: 0 0 0 3px #1a2426b8; font: 800 13px/1 system-ui;
  }
  .diagnostic-pin[data-behind] .diagnostic-symbol {
    border-style: dashed; background: #192325ee; color: var(--diagnostic-color);
  }
  .diagnostic-caption {
    position: absolute; width: max-content; max-width: 116px;
    padding: 2px 6px; border-radius: 5px; background: #172125f5; color: var(--diagnostic-color);
    font-weight: 650; font-size: 11px; text-align: center;
    transform: translate(-50%, -100%);
  }
  .diagnostic-caption[data-below] { transform: translateX(-50%); }
  .production-alert {
    position: absolute; z-index: 1; left: 0; top: 0; display: flex; align-items: center;
    gap: 5px; max-width: 100%; pointer-events: none;
  }
  .production-screens:has(.production-alert:not([hidden])) { position: relative; min-width: 112px; padding-top: 29px; }
  .stage > .production-screens:has(.production-alert:not([hidden])) { position: absolute; }
  .production-alert::after {
    content: ""; position: absolute; left: 12px; top: 100%; width: 1px; height: 6px;
    background: var(--diagnostic-color);
  }
  .production-alert .diagnostic-symbol, .production-alert .diagnostic-caption { position: static; transform: none; }
  .scene-reception {
    position: absolute; width: 5px; height: 5px; transform: translate(-50%, -50%);
    border-radius: 50%; pointer-events: none; background: #98f4ae; color: #a4ffc1;
    box-shadow: 0 0 0 1px #21362c, 0 0 7px currentColor;
  }
  .scene-reception[data-state="offline"] { background: #f37670; color: #d76762; box-shadow: 0 0 0 1px #362c29; }
  .scene-reception span { position: absolute; inset: -2px; border: 1px solid currentColor; border-radius: 50%; opacity: 0; }
  .cabinet-alarm {
    position: absolute; width: 6px; height: 6px; transform: translate(-50%, -50%);
    pointer-events: none; border-radius: 50%; background: currentColor; color: #ff7270;
    box-shadow: 0 0 6px currentColor; animation: cabinet-blink 1.4s ease-in-out infinite;
  }
  .cabinet-alarm[data-severity="amber"] { color: #ffbd62; }
  @keyframes cabinet-blink { 0%, 100% { opacity: 1; } 55% { opacity: .20; } }
  @media (prefers-reduced-motion: reduce) { .cabinet-alarm { animation: none; } }
  @media (prefers-reduced-motion: reduce) { .stage .marker, .stage .marker span { transition: none; } }
  .instruments { top: 7px; right: 7px; width: 90px; gap: 5px; }
  .compass, .wind-screen, .energy-screen { border-radius: 8px; }
  .compass { color: #e7f2ee; font: inherit; padding: 4px; gap: 2px; }
  .compass-dial { display: block; width: 44px; }
  .compass [data-bearing] { font-size: 8px; }
  .compass-tracker { height: 12px; }
  .compass-sun { width: 6px; height: 6px; }
  .compass-heading { font-size: 9px; }
  .compass-legend { gap: 3px; font-size: 8px; white-space: nowrap; }
  .wind-screen { padding: 3px 4px 5px; }
  .wind-unit { font-size: 12px; min-height: 21px; }
  .windsock { width: min(45px, 100%); margin: auto; }
  .wind-direction, .wind-peak { justify-content: center; text-align: center; font-size: 9px; white-space: normal; }
  .wind-peak { white-space: nowrap; }
  .wind-screen .atmosphere { margin: 3px 0 0; padding-top: 3px; border-top: 1px solid #a9c5cc36; }
  .atmosphere div { display: flex; align-items: center; gap: 3px; }
  .atmosphere svg { flex: 0 0 11px; height: 12px; color: #a9dec9; }
  .atmosphere span { color: #e7f2ee; line-height: 1.4; font-size: 10px; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .stage-tools {
    position: absolute; bottom: 0; right: 7px; display: flex; flex-direction: row-reverse; align-items: flex-end;
    gap: 2px; pointer-events: none;
  }
  .solar-times {
    display: flex; align-items: center; gap: 4px; width: max-content; margin-bottom: 6px;
    border-radius: 5px; background: #122126df; color: #f2f7f4; padding: 4px 5px;
    font-size: 11px; font-variant-numeric: tabular-nums; pointer-events: auto; cursor: pointer;
  }
  .solar-times small { color: #c5d5d1; font-size: 8px; margin-left: 2px; }
  .production-screens { touch-action: none; cursor: grab; }
  .production-screens[data-dragging] { cursor: grabbing; z-index: 4; }
  .solar-times span + span { border-left: 1px solid #a9c5cc5c; padding-left: 4px; }
  .solar-times b { color: #ffcd82; font-weight: 600; }
  .camera-toggle {
    width: 36px; height: 44px; box-sizing: border-box; display: grid; place-items: end center;
    padding: 0 0 6px; border: 0; background: none; cursor: pointer; pointer-events: auto;
  }
  .camera-icon {
    position: relative; display: grid; place-items: center; width: 28px; height: 25px; border-radius: 6px;
    background: #122126b8; color: #e7f2ee;
  }
  .camera-icon::before { content: ""; width: 14px; height: 10px; border: 1px solid currentColor; border-radius: 2px; }
  .camera-icon::after { content: ""; position: absolute; top: 10px; width: 4px; height: 4px; border: 1px solid currentColor; border-radius: 50%; }
  .camera-toggle[aria-expanded=true] .camera-icon { background: #274643; }
  .views { z-index: 1; bottom: 43px; left: auto; right: 7px; padding: 2px; gap: 1px; border-radius: 8px; }
  .views button { min-width: 39px; min-height: 41px; padding: 4px 7px; }
  .views .tilt { font-size: 15px; }
  .views button:disabled { opacity: .35; cursor: default; }
  .views .spot-toggle { display: grid; place-items: center; min-width: 39px; min-height: 41px;
    padding: 4px 7px; border-left: 1px solid #68817b88; cursor: pointer; }
  .spot-toggle svg { width: 21px; height: 21px; color: #d3ded9; }
  .views .spot-toggle[aria-pressed="true"] { background: #594323; }
  .spot-toggle[aria-pressed="true"] svg { color: #ffe2a2; filter: drop-shadow(0 0 5px #ffe2a2); }
  .stage[data-no-position] .camera-toggle { display: none; }
  footer { display: grid; gap: 5px; padding: 8px 10px; background: var(--footer-surface); }
  footer:not(:has(> :not([hidden]))) { display: none; }
  .message-band {
    position: relative; display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 3px 8px;
    padding: 7px 10px; text-align: center; font-size: 12px;
    font-weight: 650; background: light-dark(#e4ece8, #27322f); overflow-wrap: anywhere;
  }
  ha-card[data-night] .message-band::after {
    content: ""; position: absolute; inset: 0; background: rgb(0 0 0 / 14%); pointer-events: none;
  }
  .message-band:has(.wifi-status:not([hidden])) { min-height: 16px; padding-inline: 31px; }
  .message-band:has(.info-indicator:not([hidden])) { padding-left: 34px; }
  .info-indicator {
    position: absolute; z-index: 1; top: 6px; left: 8px; width: 18px; height: 18px;
    display: grid; place-items: center; box-sizing: border-box; border: 1px solid #fff;
    border-radius: 50%; color: #fff; font: bold 12px/1 Georgia, serif;
  }
  .info-indicator[data-severity="1"] { background: #3f51b5; }
  .info-indicator[data-severity="2"] { background: #ff9800; }
  .info-indicator[data-severity="3"] { background: #f44336; }
  .message { margin: 0; min-width: 0; }
  .message-band[data-color="1"] { background: #c62828; color: #fff; }
  .message-band[data-color="2"] { background: #ffeb3b; color: #17160c; }
  .message-band[data-color="3"] { background: #1565c0; color: #fff; }
  .manual-mode {
    border-radius: 4px; padding: 1px 5px; background: var(--alarm-bg); color: var(--alarm); font-size: 11px;
  }
  .wifi-status {
    position: absolute; inset: 50% 9px auto auto; translate: 0 -50%;
    display: grid; width: 16px; height: 16px; color: inherit;
  }
  .wifi-status svg { width: 100%; height: 100%; }
  .wifi-status [data-wifi-bar] { opacity: .31; }
  .wifi-status [data-active], .wifi-status .wifi-slash { opacity: 1; }
  .wifi-status:not([data-offline]) .wifi-slash { display: none; }
  .info { display: grid; gap: 3px; font-size: 12px; color: var(--quiet); }
  .light-readings { display: flex; flex-wrap: wrap; gap: 2px 14px; margin: 0; }
  .light-readings div { display: inline-flex; gap: 4px; white-space: nowrap; }
  .light-readings dd { margin: 0; color: var(--primary-text-color); font-weight: 650; font-variant-numeric: tabular-nums; }
  @container (max-width: 550px) {
    .light-readings .threshold-context { display: none; }
  }
  .info p, .local-weather { margin: 0; padding: 0; border: 0; }
  .tracker-information { display: grid; gap: 4px; max-height: 114px; overflow-y: auto; }
  .info .tracker-info {
    display: flex; align-items: baseline; gap: 5px; padding: 4px 6px; border-radius: 5px;
    border: 1px solid color-mix(in srgb, var(--diagnostic-color, var(--line)) 55%, transparent);
  }
  .tracker-info .info-level { flex: none; white-space: nowrap; color: light-dark(#1a2724, var(--diagnostic-color)); }
  .tracker-info .info-level:empty { display: none; }
  .tracker-info .restart-icon { width: 16px; height: 16px; flex: none; align-self: center; }
  .tracker-info .info-date { flex: none; white-space: nowrap; color: var(--quiet); font-size: 11px; font-variant-numeric: tabular-nums; }
  .weather-heading { display: grid; grid-template-columns: minmax(0, auto) auto; justify-content: start; gap: 4px 5px; }
  .weather-heading:has(.weather-forecast:not([hidden])) { grid-template-columns: fit-content(45%) auto; }
  .weather-current { display: flex; align-items: center; gap: 5px; min-width: 0; }
  .weather-heading p { min-width: 0; overflow-wrap: anywhere; font-size: inherit; }
  .weather-reference { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 10px; }
  .weather-reference .atmosphere, .weather-tracker .atmosphere {
    display: flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; padding: 0; margin: 0; border: 0;
  }
  .weather-tracker:not(:has(:is(.wind-screen, .atmosphere):not([hidden]))) { display: none; }
  .local-weather:not([hidden]) + .weather-tracker:not(:empty) { border-top: 1px solid var(--line); padding-top: 3px; }
  .instruments .wind-screen, .instruments .compass { box-sizing: border-box; width: 100%; }
  .weather-tracker { flex-wrap: wrap; align-items: center; gap: 2px 9px; }
  .wind-readings-footer { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; }
  .wind-readings-footer .wind-direction, .wind-readings-footer .wind-peak {
    color: var(--primary-text-color); font-size: 11px; margin: 0;
  }
  .weather-tracker:has(:is(.wind-screen, .atmosphere):not([hidden])) { display: flex; }
  .weather-tracker .wind-screen {
    display: flex; flex-wrap: wrap; align-items: center; gap: 1px 6px; padding: 0;
    background: none; border: 0; color: var(--primary-text-color);
  }
  .weather-tracker .windsock { width: 30px; margin: 0; }
  .weather-tracker .wind-peak { color: var(--quiet); margin: 0; }
  .weather-reference .atmosphere span, .weather-tracker .atmosphere span { color: var(--primary-text-color); font-size: 11px; }
  .weather-reference .atmosphere svg, .weather-tracker .atmosphere svg, .weather-reference .wind-arrow {
    color: light-dark(#347258, #a9dec9);
  }
  .weather-reference .wind-direction { color: var(--quiet); }
  .reference-wind { padding: 0 2px; min-height: 23px; font-size: inherit; }
  .weather-heading .weather-picker { grid-column: 1 / -1; }
  .weather-forecast {
    display: grid; grid-template-columns: repeat(6, clamp(27px, 9cqi, 46px)); gap: 1px; min-height: 44px;
    padding: 0; border: 0; border-radius: 3px; background: none; color: var(--primary-text-color);
    font: inherit; cursor: pointer;
  }
  .forecast-item { display: grid; align-content: start; justify-items: center; line-height: 1.15; white-space: nowrap; }
  .forecast-time { color: var(--quiet); font-size: clamp(9px, 2.8cqi, 11px); }
  .weather-forecast[data-period="halfDay"] .forecast-time { font-size: clamp(8px, 2.5cqi, 11px); }
  .forecast-icon { font-size: clamp(15px, 4.7cqi, 20px); }
  .forecast-icon[data-night-cloud] { position: relative; display: inline-block; width: 1.2em; }
  .forecast-icon[data-night-cloud] > span { position: absolute; right: 0; bottom: -.06em; font-size: .64em; }
  .forecast-temp { font-size: clamp(9px, 2.8cqi, 11px); font-variant-numeric: tabular-nums; }
  .forecast-low { color: var(--quiet); font-size: clamp(8px, 2.5cqi, 10px); }
  .forecast-empty { grid-column: 1 / -1; align-self: center; color: var(--quiet); font-size: 10px; }
  @container (max-width: 550px) {
    .weather-heading p { font-size: clamp(9px, 3cqi, 12px); }
    .weather-reference .atmosphere, .weather-tracker .atmosphere { gap: 2px 6px; }
    .weather-reference .atmosphere span, .weather-tracker .atmosphere span { font-size: 10px; }
  }
  .tracker-controls { display: inline-flex; gap: 7px; margin-left: auto; }
  .tracker-details > summary { display: flex; align-items: center; gap: 5px; }
  .tracker-control { border: 0; background: none; color: var(--quiet); font: inherit; cursor: pointer; padding: 4px; }
  .tracker-control[data-on="auto"] { color: #86dbaa; }
  .tracker-control[data-on="manual"] { color: #f0ad65; }
  .tracker-control[data-on="safety"] { color: #ed7474; }
  .tracker-control:disabled { opacity: .48; cursor: default; }
  .tracker-details { border-top: 1px solid var(--line); }
  .tracker-details > summary {
    display: flex; align-items: center; justify-content: flex-start; gap: 5px; min-height: 34px;
    font-size: 12px; font-weight: 650; cursor: pointer; list-style: none;
  }
  .tracker-details > summary::-webkit-details-marker { display: none; }
  .tracker-details > summary > .tracker-details-chevron {
    flex: none; width: 6px; height: 6px; margin-left: 2px; border-right: 1.5px solid currentColor;
    border-bottom: 1.5px solid currentColor; transform: translateY(-2px) rotate(45deg);
  }
  .tracker-details[open] > summary > .tracker-details-chevron { transform: translateY(2px) rotate(225deg); }
  .overlay-settings { display: flex; flex-wrap: wrap; gap: 0 12px; margin: 8px 0 0; padding: 0; border: 0; }
  .overlay-settings legend { padding: 0; font-size: 12px; font-weight: 650; }
  .overlay-settings label { display: inline-flex; align-items: center; gap: 4px; min-height: 32px; font-size: 12px; }
  .overlay-settings input { margin: 0; accent-color: #bce3d3; }
  .tracker-weather-position { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; font-size: 12px; }
  .detail-values {
    display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 5px 12px;
    margin: 0 0 6px; font-size: 12px;
  }
  .detail-values > div { display: flex; align-items: center; gap: 5px; }
  .detail-values svg { flex: 0 0 17px; height: 17px; }
  .detail-values span { font-weight: 600; font-variant-numeric: tabular-nums; }
  .detail-angles thead { color: var(--quiet); }
  .solar-amplitude { margin: 0; padding-top: 5px; border-top: 1px solid var(--line); font-size: 12px; }
  .detail-angles { width: 100%; margin-bottom: 5px; border-collapse: collapse; font-size: 12px; font-variant-numeric: tabular-nums; }
  .detail-angles th, .detail-angles td { text-align: left; padding: 3px 5px 3px 0; }
  .detail-angles thead th { font-weight: 500; }
  .detail-angles tbody { border-top: 1px solid var(--line); }
  .detail-angles [data-optional="sun_angles"] th { color: light-dark(#8c5119, #ffd28b); }
  .detail-angles [data-optional="tracker_angles"] th { color: light-dark(#23693e, #a3e6ba); }
  .detail-angles .actuators th { color: var(--quiet); font-weight: 600; }
  .details-offline { margin: 0 0 5px; color: var(--quiet); font-size: 12px; }
  .tracker-identification {
    display: flex; flex-wrap: wrap; align-items: baseline; gap: 3px 12px; margin: 6px 0 0;
    padding-top: 5px; border-top: 1px solid var(--line); font-size: 11px; color: var(--quiet);
  }
  .tracker-identification > span { display: inline-flex; gap: 4px; }
  .tracker-identification strong { color: var(--primary-text-color); font-weight: 650; }
  .tracker-identification a { color: var(--primary-color, #63c8ec); text-decoration: none; }
  .tracker-identification a:hover { text-decoration: underline; }
  @container (max-width: 550px) {
    .detail-values { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .instruments { width: 69px; right: 5px; top: 5px; gap: 4px; }
    .compass-heading { font-size: 10px; letter-spacing: -.3px; }
    .compass-prefix { display: none; }
    .stage-tools { right: 5px; }
    .solar-times { font-size: 10px; }
    .compass-dial { width: 35px; }
    .windsock { width: 38px; }
    .views { right: min(60px, 18%); }
    .stage .tracker-view, .stage[data-wind] .tracker-view, .stage[data-energy] .tracker-view { aspect-ratio: 1.27; }
  }
  @container (max-width: 360px) {
    .solar-times { gap: 1px; padding-inline: 2px; }
    .solar-times span + span { padding-left: 2px; }
    .views { right: 5px; }
    .views button, .views .spot-toggle { min-width: 30px; padding-inline: 3px; }
  }
</style>
<ha-card>
  <header>
    <div class="tracker-context">
      <slot name="menu" hidden></slot><strong class="tracker-name" hidden></strong><slot name="tracker" hidden></slot>
    </div>
    <div class="message-band">
      <span class="info-indicator" role="img" aria-label="Information du traqueur" hidden>i</span>
      <p class="message" aria-live="polite" hidden></p>
      <span class="freshness" hidden></span>
      <span class="manual-mode" hidden>Manuel</span>
      <span class="wifi-status" role="img" hidden>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
          <path data-wifi-bar="4" d="M2 7a15.5 15.5 0 0 1 20 0"/>
          <path data-wifi-bar="3" d="M5 10.5a11 11 0 0 1 14 0"/>
          <path data-wifi-bar="2" d="M8 14a6.4 6.4 0 0 1 8 0"/>
          <path data-wifi-bar="1" d="M11 17.5a1.8 1.8 0 0 1 2 0"/>
          <circle cx="12" cy="21" r="1" fill="currentColor" stroke="none"/>
          <path class="wifi-slash" d="M3 3l18 18" stroke-width="2.3"/>
        </svg>
      </span>
    </div>
  </header>
  <div class="stage">
    <canvas class="tracker-view" role="img" tabindex="0" aria-label="Traqueur solaire en 3D. Glisse pour tourner la vue ou utilise les flèches."></canvas>
    <p class="fallback" hidden>Affichage 3D indisponible sur ce navigateur.</p>
    <p class="position-hint" hidden>Choisis l’azimut et l’inclinaison du panneau dans l’éditeur de la carte.</p>
    <div class="markers" aria-hidden="true">
      <div class="marker" data-marker="east" hidden><span>Est</span></div>
      <div class="marker" data-marker="west" hidden><span>Ouest</span></div>
      <div class="marker" data-marker="north" hidden><span>Nord</span></div>
      <div class="marker" data-marker="south" hidden><span>Sud</span></div>
    </div>
    <div class="diagnostic-layer" aria-hidden="true"></div>
    <span class="scene-reception" role="img" hidden><span aria-hidden="true"></span></span>
    <span class="cabinet-alarm" role="img" aria-label="Alerte du coffret" hidden></span>

    <aside class="instruments" aria-label="Instruments">
      <div class="compass" aria-label="Boussole">
        <span class="compass-dial" aria-hidden="true">
          <span data-bearing="0">N</span><span data-bearing="90">E</span>
          <span data-bearing="180">S</span><span data-bearing="270">O</span>
          <span class="compass-tracker"></span><span class="compass-sun" hidden></span>
        </span>
        <span class="compass-heading"><span class="compass-prefix">Cap </span><span class="compass-angles"></span></span>
        <span class="compass-legend" aria-hidden="true"><span><b class="pv">▲</b> PV</span><span><b class="sun">●</b> Soleil</span></span>
      </div>
      <section class="wind-screen" aria-label="Météo du traqueur" hidden>
        <div class="wind-display">
          <button type="button" class="wind-unit" title="Changer d’unité de vitesse"></button>
        </div>
        <canvas class="windsock" width="216" height="132" role="img" aria-label="Manche à air · plein déploiement à 15 nœuds"></canvas>
        <div class="wind-direction" title="Direction d’où vient le vent · nord en haut">
          <span class="wind-arrow" aria-hidden="true">↑</span><span class="wind-bearing"></span>
        </div>
        <div class="wind-peak" hidden></div>
        <div class="atmosphere" role="group" aria-label="Mesures météo" hidden>
          <div data-optional="temperature" hidden>
            <svg viewBox="0 0 16 16" role="img" aria-label="Température" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
              <path d="M6 9.5V3a2 2 0 0 1 4 0v6.5a3 3 0 1 1-4 0Z M8 6v6"/>
            </svg><span data-field="temperature"></span>
          </div>
          <div data-optional="humidity" hidden>
            <svg viewBox="0 0 16 16" role="img" aria-label="Humidité" fill="none" stroke="currentColor" stroke-width="1.5">
              <path d="M8 1.7C6.5 4 3.8 7 3.8 9.8a4.2 4.2 0 0 0 8.4 0C12.2 7 9.5 4 8 1.7Z"/>
            </svg><span data-field="humidity"></span>
          </div>
          <div data-optional="pressure" hidden>
            <svg viewBox="0 0 16 16" role="img" aria-label="Pression atmosphérique" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
              <circle cx="8" cy="8" r="5.6"/><path d="m8 8 2.8-2.8 M5.5 11h5"/>
            </svg><span data-field="pressure"></span>
          </div>
        </div>
      </section>
    </aside>
    <div class="production-screens" role="group" aria-label="Production solaire du traqueur" hidden>
      <section class="energy-screen" aria-label="Production solaire du traqueur">
        <p class="energy-channel"></p>
      <div class="power-reading">
        <div class="power-gauge" role="meter" aria-label="Puissance instantanée" aria-valuemin="0">
          <svg viewBox="0 0 120 62" fill="none" aria-hidden="true">
            <path d="M10 58 A50 50 0 0 1 110 58" stroke="#419b53" stroke-width="12" pathLength="100"/>
            <path d="M10 58 A50 50 0 0 1 110 58" stroke="#ffb331" stroke-width="12" pathLength="100" stroke-dasharray="15 100"/>
            <path d="M10 58 A50 50 0 0 1 110 58" stroke="#229fd5" stroke-width="12" pathLength="100" stroke-dasharray="5 100"/>
            <g class="gauge-needle">
              <path d="M60 4 Q61 4 63 17 Q63 21 60 21 Q57 21 57 17Z" fill="#ecf1ee" stroke="#172125" stroke-width="1.5"/>
            </g>
          </svg>
          <strong class="power-value"></strong>
        </div>
      </div>
      <div class="energy-reading" role="group" aria-label="Énergie depuis le lever du soleil">
        <strong class="energy-value"></strong>
      </div>
      </section>
      <div class="compact-production">
        <div role="group"><b aria-hidden="true"></b><strong></strong><span></span></div>
        <div role="group"><b aria-hidden="true"></b><strong></strong><span></span></div>
      </div>
      <span class="production-alert" data-severity="2" hidden>
        <span class="diagnostic-symbol" aria-hidden="true">!</span>
        <span class="diagnostic-caption">Production faible</span>
      </span>
    </div>
    <div class="custom-landscape" aria-label="Vignettes dans le paysage" hidden></div>
    <div class="stage-tools">
      <button class="camera-toggle" type="button" aria-label="Commandes de la caméra"
        title="Commandes de la caméra" aria-expanded="false" aria-controls="camera-views">
        <span class="camera-icon" aria-hidden="true"></span>
      </button>
      <div class="solar-times" role="button" tabindex="0" aria-label="Horaires solaires : basculer UTC ou locale" hidden>
        <span data-optional="sunrise" hidden><b aria-hidden="true">↗︎</b> <time data-field="sunrise" aria-label="Lever du soleil"></time></span>
        <span data-optional="noon" hidden><b aria-hidden="true">☀</b> <time data-field="noon" aria-label="Midi solaire"></time></span>
        <span data-optional="sunset" hidden><b aria-hidden="true">↘︎</b> <time data-field="sunset" aria-label="Coucher du soleil"></time></span>
        <small class="solar-time-zone">UTC</small>
      </div>
    </div>
    <div id="camera-views" class="views" role="group" aria-label="Angle de vue du traqueur" hidden>
      <button type="button" data-view="front" aria-pressed="false">Face</button>
      <button type="button" data-view="home" aria-pressed="true" aria-label="Recentrer la vue" title="Recentrer la vue de dos">0</button>
      <button type="button" data-view="rear" aria-pressed="false">Dos</button>
      <button class="tilt" type="button" data-tilt="-4" aria-label="Descendre la vue" title="Descendre la vue">↓</button>
      <button class="tilt" type="button" data-tilt="4" aria-label="Monter la vue" title="Monter la vue">↑</button>
      <button class="spot-toggle" type="button" aria-pressed="false" aria-label="Allumer le spot" title="Allumer le spot"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 12.5a5 5 0 1 1 7 0c-.8.8-1 1.5-1.1 2.2H7.6c-.1-.7-.3-1.4-1.1-2.2Z"/><path d="M8 17h4M8.8 19h2.4"/></svg></button>
    </div>
  </div>
  <footer>
    <div class="production-overflow"></div>
    <div class="info" hidden>
      <dl class="light-readings" aria-label="Mesure et seuil du mode nuage" hidden>
        <div><dt>Mesuré</dt><dd data-field="cloud-measured"></dd></div>
        <div><dt>Seuil<span class="threshold-context"> du mode nuage</span></dt><dd data-field="cloud-threshold"></dd></div>
      </dl>
      <section class="local-weather" aria-label="Météo locale" hidden>
        <div class="weather-heading">
          <div class="weather-current">
            <p><strong class="weather-place">Météo locale :</strong> <span class="weather-summary"></span></p>
          </div>
          <button type="button" class="weather-forecast" hidden></button>
          <select class="weather-picker" aria-label="Source météo" hidden></select>
        </div>
        <div class="weather-reference" hidden>
          <div class="wind-direction" title="Vent de la source météo" hidden>
            <span class="wind-arrow" aria-hidden="true">↑</span><button type="button" class="reference-wind"></button>
          </div>
        </div>
      </section>
      <div class="weather-tracker"></div>
      <div class="wind-readings-footer" hidden></div>
      <div class="tracker-information" aria-label="Informations du traqueur" hidden></div>
    </div>
    <div class="custom-band" data-band="top" aria-label="Haut du bandeau" hidden></div>
    <div class="custom-band" data-band="middle" aria-label="Milieu du bandeau" hidden></div>
    <details class="tracker-details">
      <summary><span>Détails du traqueur</span><span class="tracker-details-chevron" aria-hidden="true"></span>
      <div class="tracker-controls" role="group" aria-label="Commandes du traqueur" hidden>
        <button type="button" class="tracker-control" data-control="auto" aria-label="Mode automatique">✺ <span>Auto</span></button>
        <button type="button" class="tracker-control" data-control="safety" aria-label="Position de sécurité">⬡ <span>Sécurité</span></button>
      </div></summary>
      <p class="details-offline" hidden>Aucune donnée du traqueur disponible.</p>
      <table class="detail-angles" aria-label="Positions du soleil, des panneaux et des vérins" hidden>
        <thead><tr><th></th><th scope="col">Azimut</th><th scope="col">Élévation</th></tr></thead>
        <tbody>
          <tr data-optional="sun_angles" hidden><th scope="row">Soleil</th><td data-field="sun-azimuth"></td><td data-field="sun-elevation"></td></tr>
          <tr data-optional="tracker_angles" hidden><th scope="row">PV</th><td data-field="azimuth"></td><td data-field="elevation"></td></tr>
          <tr class="actuators" data-optional="actuators" hidden>
            <th scope="row">Vérins</th>
            <td><span data-optional="horizontal_actuator" data-field="horizontal_actuator" hidden></span></td>
            <td><span data-optional="vertical_actuator" data-field="vertical_actuator" hidden></span></td>
          </tr>
        </tbody>
      </table>
      <div class="detail-values" hidden>
        <div data-optional="voltage" hidden>
          <svg viewBox="0 0 24 24" role="img" aria-label="Tension" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round">
            <path d="M10 3V1.6h4V3"/><rect x="7" y="3" width="10" height="19" rx="1.2"/>
            <path d="M9.5 9h5m-2.5-2.5v5m-2.5 6h5" stroke="light-dark(#397612, #99e600)" stroke-linecap="round"/>
          </svg><span data-field="voltage"></span>
        </div>
        <div data-optional="brightness" hidden>
          <svg viewBox="0 0 24 24" role="img" aria-label="Luminosité">
            <circle cx="12" cy="12" r="5.2" fill="#ffda59"/>
            <path d="M12 1v3m0 16v3M1 12h3m16 0h3M4.2 4.2l2.5 2.5m10.6 10.6 2.5 2.5m0-15.6-2.5 2.5M6.7 17.3l-2.5 2.5" stroke="#ffc107" stroke-width="2" stroke-linecap="round"/>
          </svg><span data-field="brightness"></span>
        </div>
        <div data-optional="enclosure_temperature" hidden>
          <svg viewBox="0 0 24 24" role="img" aria-label="Température du boîtier">
            <rect x="4" y="5" width="16" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="1.25"/>
            <rect x="8" y="7" width="2" height="7" rx="1" fill="#f44336"/>
            <circle cx="9" cy="15.2" r="1.8" fill="#f44336"/>
            <path d="M13 8h4m-4 3h4m-4 3h4" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"/>
          </svg><span data-field="enclosure_temperature"></span>
        </div>
        <div data-optional="uptime" hidden>
          <svg viewBox="0 0 24 24" role="img" aria-label="Durée de fonctionnement" fill="none" stroke="light-dark(#397612, #99e600)" stroke-width="2" stroke-linecap="round">
            <path d="M12 3v8M7 6.5a7 7 0 1 0 10 0"/>
          </svg><span data-field="uptime"></span>
        </div>
      </div>
      <p class="solar-amplitude" data-optional="solar_amplitude" hidden><strong data-field="solar_amplitude"></strong></p>
      <fieldset class="overlay-settings">
        <legend>Afficher les cartouches</legend>
        <label><input type="checkbox" data-overlay="compass" checked> Boussole</label>
        <label><input type="checkbox" data-overlay="weather" checked> Météo</label>
        <label><input type="checkbox" data-overlay="production" checked> Production</label>
        <label><input type="checkbox" data-overlay="solar-times" checked> Horaires solaires</label>
      </fieldset>
      <label class="tracker-weather-position">Cartouche Vent
        <select class="wind-position">
          <option value="scene">Dans le paysage</option>
          <option value="footer">Dans le bandeau</option>
        </select>
      </label>
      <label class="tracker-weather-position">Mesures météo du traqueur
        <select>
          <option value="summary">À part dans le bandeau</option>
          <option value="wind">Avec le vent</option>
        </select>
      </label>
      <div class="tracker-identification">
        <span><strong>Flore Solaris</strong> · Carte HA ${CARD_VERSION} · <a href="https://tracker.marcosoleil.fr" target="_blank" rel="noopener noreferrer">Site officiel ↗</a></span>
        <span data-optional="address" hidden>IP <strong data-field="address"></strong></span>
      </div>
      <button class="replay-open" type="button">↺ Revoir le suivi</button>
    </details>
    <div class="custom-band" data-band="bottom" aria-label="Bas du bandeau" hidden></div>
  </footer>
</ha-card>`;

class FloreSolarisCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" }).append(template.content.cloneNode(true));
    this.shadowRoot.querySelector(".replay-open").addEventListener("click", async () => {
      if (!this._hass || !this._config?.entity) return;
      const { openReplay } = await import("./replay-card.js?v=0.1.41");
      openReplay(this._hass, this._config);
    });
    this._measurements = new CardMeasurements(this.shadowRoot);
    this._productionScreens = this.shadowRoot.querySelector(".production-screens");
    const firstGauge = this._productionScreens.querySelector(".energy-screen");
    const secondGauge = firstGauge.cloneNode(true);
    this._productionScreens.insertBefore(secondGauge, firstGauge.nextElementSibling);
    this._energyGauges = [firstGauge, secondGauge];
    this._compactRows = [...this._productionScreens.querySelectorAll(".compact-production > div")];
    this._secondaryProduction = this._productionScreens.cloneNode(false);
    this._secondaryProduction.dataset.secondary = "";
    this._productionScreens.after(this._secondaryProduction);
    this._productionGroups = [this._productionScreens, this._secondaryProduction];
    this._productionOverflow = this.shadowRoot.querySelector(".production-overflow");
    this._productionPositions = ["bottom-left", "bottom-left"];
    for (const slot of this.shadowRoot.querySelectorAll(".tracker-context slot")) {
      slot.addEventListener("slotchange", () => { slot.hidden = slot.assignedElements().length === 0; });
    }
    this._stage = this.shadowRoot.querySelector(".stage");
    this._card = this.shadowRoot.querySelector("ha-card");
    this._backgroundPosition = 0;
    const cycleBackground = event => {
      if (Date.now() < (this._suppressCartoucheClick || 0) || event.target.closest("button, a, .wind-unit")) return;
      this._setCartoucheBackground((this._backgroundPosition + 10) % 110);
      try { localStorage.setItem(`flore-solaris:cartouche-background:${this._overlayEntity}`, String(this._backgroundPosition)); }
      catch { /* The selected background still works during the current session. */ }
    };
    for (const screen of this.shadowRoot.querySelectorAll(".compass, .wind-screen, .energy-screen, .compact-production")) {
      screen.addEventListener("click", cycleBackground);
    }
    this.shadowRoot.querySelector(".custom-landscape").addEventListener("click", event => {
      if (event.target.closest(".custom-vignette")) cycleBackground(event);
    });
    for (const group of this._productionGroups) this._installProductionDrag(group);
    const solarTimes = this.shadowRoot.querySelector(".solar-times");
    const toggleSolarTimes = () => {
      this._solarTimeMode = this._solarTimeMode === "local" ? "utc" : "local";
      try { localStorage.setItem(`flore-solaris:solar-time-mode:${this._overlayEntity}`, this._solarTimeMode); }
      catch { /* The selected time mode still works during the current session. */ }
      this._render(true);
    };
    solarTimes.addEventListener("click", toggleSolarTimes);
    solarTimes.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggleSolarTimes(); }
    });
    this._overlayInputs = [...this.shadowRoot.querySelectorAll("[data-overlay]")];
    for (const checkbox of this._overlayInputs) {
      checkbox.addEventListener("change", () => {
        const overlay = checkbox.dataset.overlay;
        this._stage.toggleAttribute(`data-hide-${overlay}`, !checkbox.checked);
        if (overlay === "production") this._card.toggleAttribute("data-hide-production", !checkbox.checked);
        this._queueProductionLayout();
        try {
          localStorage.setItem(`flore-solaris:overlay:${this._overlayEntity}:${overlay}`, checkbox.checked ? "visible" : "hidden");
        } catch { /* The active selection still works without browser storage. */ }
      });
    }
    this._canvas = this.shadowRoot.querySelector(".tracker-view");
    this._windsockCanvas = this.shadowRoot.querySelector(".windsock");
    this._windButtons = [...this.shadowRoot.querySelectorAll(".wind-unit")];
    this._windUnit = 0;
    try {
      const storedUnit = localStorage.getItem(WIND_PREFERENCE);
      this._windUnit = Math.max(0, WIND_UNITS.findIndex(unit => unit.label === storedUnit));
    } catch { /* The unit still works during the current session. */ }
    this._referenceWind = this.shadowRoot.querySelector(".reference-wind");
    [...this._windButtons, this._referenceWind].forEach(button => button.addEventListener("click", () => {
      this._windUnit = (this._windUnit + 1) % WIND_UNITS.length;
      try {
        localStorage.setItem(WIND_PREFERENCE, WIND_UNITS[this._windUnit].label);
      } catch { /* The unit still works during the current session. */ }
      this._renderWindValues();
    }));
    this._views = [...this.shadowRoot.querySelectorAll("[data-view]")];
    this._markers = Object.fromEntries([...this.shadowRoot.querySelectorAll("[data-marker]")]
      .map(marker => [marker.dataset.marker, marker]));
    this._weatherPicker = this.shadowRoot.querySelector(".weather-picker");
    this._weatherPicker.addEventListener("change", () => {
      this._weatherPreference = this._weatherPicker.value;
      try {
        localStorage.setItem(`flore-solaris:weather:${this._preferenceEntity ?? ""}`, this._weatherPreference);
      } catch { /* The active selection still works without browser storage. */ }
      this._render(true);
    });
    this._atmosphere = this.shadowRoot.querySelector(".atmosphere");
    this._windScreen = this.shadowRoot.querySelector(".wind-screen");
    this._windDirection = this._windScreen.querySelector(".wind-direction");
    this._windPeak = this._windScreen.querySelector(".wind-peak");
    this._sceneInstruments = this.shadowRoot.querySelector(".instruments");
    this._weatherTracker = this.shadowRoot.querySelector(".weather-tracker");
    this._windReadingsFooter = this.shadowRoot.querySelector(".wind-readings-footer");
    this._weatherReference = this.shadowRoot.querySelector(".weather-reference");
    this._referenceAtmosphere = this._atmosphere.cloneNode(true);
    for (const value of this._referenceAtmosphere.querySelectorAll("[data-field]")) {
      value.dataset.referenceField = value.dataset.field;
      delete value.dataset.field;
    }
    this._weatherReference.append(this._referenceAtmosphere);
    this._weatherPosition = this.shadowRoot.querySelector(".tracker-weather-position select:not(.wind-position)");
    this._windPosition = this.shadowRoot.querySelector(".wind-position");
    this._controlButtons = [...this.shadowRoot.querySelectorAll(".tracker-control")];
    for (const button of this._controlButtons) {
      button.addEventListener("click", async event => {
        event.preventDefault();
        event.stopPropagation();
        const key = button.dataset.control === "auto" ? "auto_switch" : "safety_switch";
        const entityId = this._displayOptions?.[key];
        const current = this._hass?.states?.[entityId];
        if (!entityId || !current || !["on", "off"].includes(current.state)) return;
        button.disabled = true;
        try {
          await this._hass.callService("switch", current.state === "on" ? "turn_off" : "turn_on", { entity_id: entityId });
        } catch { button.disabled = false; }
      });
    }
    this._windPosition.addEventListener("change", () => {
      try { localStorage.setItem(`flore-solaris:wind-position:${this._overlayEntity}`, this._windPosition.value); }
      catch { /* The active selection still works without browser storage. */ }
      this._render(true);
    });
    this._weatherPosition.addEventListener("change", () => {
      try { localStorage.setItem(`flore-solaris:weather-position:${this._overlayEntity}`, this._weatherPosition.value); }
      catch { /* The active selection still works without browser storage. */ }
      this._render(true);
    });
    this._forecastStrip = this.shadowRoot.querySelector(".weather-forecast");
    this._forecastMode = "hourly";
    try {
      const saved = localStorage.getItem(FORECAST_PREFERENCE);
      if (Object.hasOwn(FORECAST_MODES, saved)) this._forecastMode = saved;
    } catch { /* Forecasts remain available without browser storage. */ }
    this._forecastStrip.addEventListener("click", () => {
      const modes = Object.keys(FORECAST_MODES);
      this._forecastMode = modes[(modes.indexOf(this._forecastMode) + 1) % modes.length];
      try { localStorage.setItem(FORECAST_PREFERENCE, this._forecastMode); }
      catch { /* The active selection still works without browser storage. */ }
      this._refreshForecast();
    });
    const camera = this.shadowRoot.querySelector(".camera-toggle");
    const controls = this.shadowRoot.querySelector(".views");
    const showCameraControls = open => {
      camera.setAttribute("aria-expanded", String(open));
      controls.hidden = !open;
      this._queueProductionLayout();
    };
    camera.addEventListener("click", () => showCameraControls(controls.hidden));
    this._spotToggle = this.shadowRoot.querySelector(".spot-toggle");
    this._spotToggle.addEventListener("click", () => {
      const on = this._spotToggle.getAttribute("aria-pressed") !== "true";
      this._spotToggle.setAttribute("aria-pressed", String(on));
      this._spotToggle.setAttribute("aria-label", on ? "Éteindre le spot" : "Allumer le spot");
      this._spotToggle.title = on ? "Éteindre le spot" : "Allumer le spot";
      this._scene?.setSpot(on);
    });
    this._closeCameraControls = () => showCameraControls(false);
    this._canvas.addEventListener("pointerdown", this._closeCameraControls);
    this._stage.addEventListener("keydown", event => {
      if (event.key !== "Escape" || controls.hidden) return;
      this._closeCameraControls();
      camera.focus();
      event.stopPropagation();
    });
    this._previousState = undefined;
    this._hasRendered = false;
  }

  static getConfigElement() {
    return document.createElement("flore-solaris-card-editor");
  }

  static getStubConfig(hass) {
    return { entity: configuredEntity(hass) ?? "" };
  }

  getCardSize() { return 6; }

  getGridOptions() { return { columns: 12, min_columns: 6 }; }

  setConfig(config) {
    this._config = config;
    this.shadowRoot.querySelector(".replay-open").hidden = !!config.replay_mode;
    this._measurements.setConfig(config);
    this._observeVignettes();
    this._previousState = undefined;
    this._render(true);
  }

  set hass(hass) {
    if (this._film && !this._filmPush) { // page en direct = film : HA met à jour le film ; la 3D suit HA seulement en direct
      this._film.hass = hass;
      if (this._film.data && !this._film.direct) return;
    }
    this._hass = hass;
    this._render();
    if (!this._filmLance && !this._config?.replay_mode && this._config?.entity && hass.states[this._config.entity]) {
      this._filmLance = true; // une seule fois
      import("./replay-card.js?v=0.1.41").then(({ filmEnDirect }) => { this._film = filmEnDirect(hass, this._config, this); });
    }
  }

  connectedCallback() {
    this._productionObserver = new ResizeObserver(() => this._queueProductionLayout());
    for (const element of [
      this._stage, ...this._productionGroups,
      ...this.shadowRoot.querySelectorAll(".instruments, .stage-tools, .views"),
    ]) this._productionObserver.observe(element);
    this._observeVignettes();
    this._windsock = createWindsock(this._windsockCanvas);
    this._freshnessTimer = setInterval(() => this._renderFreshness(), 1000);
    this._forecastTimer = setInterval(() => this._refreshForecast(), 60_000);
    this._render(true);
    if (!this._forecastRequest) this._refreshForecast();
  }

  disconnectedCallback() {
    clearInterval(this._freshnessTimer);
    clearInterval(this._forecastTimer);
    this._forecastContext = null;
    this._forecastRequest = null;
    this._windsock?.dispose();
    this._windsock = null;
    this._scene?.dispose();
    this._scene = null;
    this._sceneType = null;
    this._productionObserver?.disconnect();
    this._productionObserver = null;
    cancelAnimationFrame(this._productionFrame);
    this._productionFrame = 0;
  }

  _startScene(driveType, panelCount, panelLayout, structureColor) {
    this._canvas.dataset.panelCount = String(panelCount);
    this._canvas.dataset.panelLayout = panelLayout;
    this._canvas.dataset.structureColor = structureColor;
    const cameraState = driveType === this._sceneType ? this._scene?.getCamera() : undefined;
    this._scene?.dispose();
    this._scene = null;
    this._terrainApplied = "";
    this._sceneType = driveType;
    try {
      this._scene = createSolarScene(this._canvas, {
        markers: this._markers, diagnosticLayer: this.shadowRoot.querySelector(".diagnostic-layer"),
        reception: this.shadowRoot.querySelector(".scene-reception"),
        cabinetAlarm: this.shadowRoot.querySelector(".cabinet-alarm"),
        compass: this.shadowRoot.querySelector(".compass"), views: this._views,
        elevationControls: this.shadowRoot.querySelectorAll("[data-tilt]"),
        driveType, panelCount, panelLayout, cameraState, structureColor,
      });
    } catch (error) {
      console.error("Flore Solaris", error);
    }
    this._canvas.hidden = !this._scene;
    this._scene?.setSpot(this._spotToggle.getAttribute("aria-pressed") === "true");
    this.shadowRoot.querySelector(".camera-toggle").hidden = !this._scene;
    if (!this._scene) this._closeCameraControls();
    this.shadowRoot.querySelector(".fallback").hidden = Boolean(this._scene);
  }

  _syncTerrain(entryId) {
    this._terrainRequestedEntry = entryId;
    if (!this._scene) return;
    const mode = this._config?.landscape_mode === "ign" && entryId ? "ign" : "simulated";
    const key = mode === "ign"
      ? `${entryId}|${this._config.terrain_vegetation !== false}|${this._config.terrain_distance ?? .6}`
      : "simulated";
    if (this._terrainApplied === key) return;
    if (mode === "simulated") {
      this._scene.setIgnTerrain(null);
      this._terrainApplied = key;
      return;
    }
    if (this._terrainData?.entryId === entryId) {
      try {
        const { close, middle, outer } = this._terrainData.payload;
        this._scene.setIgnTerrain(middle, terrainNearBuffer(close), outer, close, {
          vegetated: this._config.terrain_vegetation !== false,
          distanceScale: Number(this._config.terrain_distance ?? .6),
        });
        this._terrainApplied = key;
      } catch (error) {
        console.error("Flore Solaris : relief IGN", error);
      }
      return;
    }
    if (this._terrainLoadingKey === entryId) return;
    if (this._terrainErrorEntry === entryId && Date.now() < this._terrainRetryAt) return;
    this._terrainLoadingKey = entryId;
    this._hass.callApi("GET", `flore_solaris/terrain/${encodeURIComponent(entryId)}`)
      .then(payload => {
        this._terrainData = { entryId, payload };
        this._terrainLoadingKey = null;
        this._terrainErrorEntry = null;
        if (this.isConnected && this._config?.landscape_mode === "ign"
            && this._terrainRequestedEntry === entryId) this._syncTerrain(entryId);
      })
      .catch(error => {
        this._terrainLoadingKey = null;
        this._terrainErrorEntry = entryId;
        this._terrainRetryAt = Date.now() + 300_000;
        console.warn("Flore Solaris : relief IGN indisponible", error);
      });
  }

  _field(name, value) {
    const field = this.shadowRoot.querySelector(`[data-field="${name}"]`);
    if (field.textContent !== value) field.textContent = value;
  }

  _optionalField(name, value) {
    const row = this.shadowRoot.querySelector(`[data-optional="${name}"]`);
    row.hidden = !value;
    this._field(name, value || "");
  }

  _weatherChoice(entity) {
    if (this._displayOptions?.forecast_source) {
      return this._displayOptions.forecast_source === "auto" ? "" : this._displayOptions.forecast_source;
    }
    if (!this._config.weather_picker) return this._config.weather_entity || "";
    if (this._preferenceEntity !== entity || this._weatherPreference === undefined) {
      this._preferenceEntity = entity;
      try {
        this._weatherPreference = localStorage.getItem(`flore-solaris:weather:${entity ?? ""}`) || "";
      } catch {
        this._weatherPreference = "";
      }
    }
    return this._weatherPreference;
  }

  _renderWeather(source, weather, showPicker) {
    const root = this.shadowRoot;
    root.querySelector(".local-weather").hidden = !weather && !showPicker && !this._forecast?.entries.length;
    const registryEntry = this._hass?.entities?.[source?.entity_id];
    const station = registryEntry?.platform === "meteo_france" ? source?.attributes.friendly_name : "";
    const site = this._hass.config?.location_name;
    const place = [source?.attributes.location_name, source?.attributes.city, station,
      typeof site === "string" && !/^(?:home|maison|domicile|home assistant)$/iu.test(site.trim()) ? site : "",
    ]
      .find(value => typeof value === "string" && value.trim());
    const locality = `${place?.trim() || "Météo locale"} :`;
    root.querySelector(".weather-place").textContent = locality;
    const condition = root.querySelector(".weather-summary");
    condition.textContent = weather?.label ?? (this._weatherPicker.value === "none" ? "Désactivée" : "Indisponible");
    const summary = root.querySelector(".weather-heading p");
    summary.title = summary.textContent.trim();
    this._renderForecast();
  }

  _syncForecast(choice, source, connected) {
    const weather = source && !["unknown", "unavailable"].includes(source.state) ? source : undefined;
    const { latitude, longitude, time_zone: timeZone } = this._hass.config ?? {};
    const key = JSON.stringify([choice, weather?.entity_id, weather?.attributes.supported_features, latitude, longitude, timeZone, connected]);
    if (this._forecastContext?.key === key) return;
    this._forecastContext = { key, source: weather, choice, enabled: choice !== "none" && connected };
    this._forecastRequest = null;
    this._forecast = null;
    this._refreshForecast();
  }

  async _refreshForecast() {
    if (!this.isConnected || !this._forecastContext?.enabled) return;
    const mode = this._forecastMode;
    const context = this._forecastContext;
    const request = readWeather(this._hass, context.source, mode, Date.now(), context.choice.startsWith("weather."));
    this._forecastRequest = request;
    let data;
    try { data = await request; }
    catch { data = { entries: [] }; }
    if (!this.isConnected || this._forecastRequest !== request) return;
    this._forecast = { ...data, mode };
    this._render();
  }

  _renderForecast() {
    const strip = this._forecastStrip;
    const mode = this._forecast?.mode ?? this._forecastMode;
    const entries = this._forecast?.entries ?? [];
    strip.hidden = !this._forecast;
    const signature = JSON.stringify([mode, entries]);
    if (signature === this._forecastSignature) return;
    this._forecastSignature = signature;
    strip.dataset.period = mode === "twice_daily" ? "halfDay" : mode;
    strip.title = `${FORECAST_MODES[mode]} · Cliquer pour changer de période`;
    strip.setAttribute("aria-label", strip.title);
    if (!entries.length) {
      const empty = document.createElement("span");
      empty.className = "forecast-empty";
      empty.textContent = "Prévisions indisponibles";
      strip.replaceChildren(empty);
      return;
    }
    strip.replaceChildren(...entries.map(entry => {
      const tile = document.createElement("span");
      tile.className = "forecast-item";
      const time = entry.part ? `${entry.time} ${entry.part === "Jour" ? "☀︎" : "☾"}` : entry.time;
      const fields = [
        ["forecast-time", time, entry.part && `${entry.time} ${entry.part.toLowerCase()}`],
        ["forecast-icon", entry.icon, entry.condition],
        ["forecast-temp", entry.temperature], ["forecast-low", entry.low],
      ];
      for (const [className, value, title] of fields) {
        if (!value) continue;
        const cell = document.createElement("span");
        cell.className = className;
        if (className === "forecast-icon" && value === "🌙☁️") {
          cell.dataset.nightCloud = "";
          cell.textContent = "🌙";
          const cloud = document.createElement("span");
          cloud.textContent = "☁️";
          cell.append(cloud);
        } else cell.textContent = value;
        if (title) cell.title = title;
        tile.append(cell);
      }
      return tile;
    }));
  }

  _renderFreshness() {
    const notice = this.shadowRoot.querySelector(".freshness");
    notice.hidden = !Number.isFinite(this._lastLostReceipt);
    if (notice.hidden) return;
    const minutes = Math.max(0, Math.floor((Date.now() / 1000 - this._lastLostReceipt) / 60));
    const duration = minutes >= 60
      ? `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`
      : minutes > 0 ? `${minutes} min` : "moins d’une minute";
    const message = `Plus de données depuis ${duration}`;
    if (notice.textContent !== message) notice.textContent = message;
  }

  _renderWifi(signal, available) {
    const indicator = this.shadowRoot.querySelector(".wifi-status");
    const reported = Number.isFinite(signal);
    indicator.hidden = !reported;
    indicator.toggleAttribute("data-offline", reported && !available);
    if (!reported) {
      return;
    }
    const level = signal > -30 ? 4 : signal >= -60 ? 3 : signal >= -80 ? 2 : signal >= -90 ? 1 : 0;
    for (const bar of indicator.querySelectorAll("[data-wifi-bar]")) {
      bar.toggleAttribute("data-active", available && Number(bar.dataset.wifiBar) <= level);
    }
    const reading = available ? measurement(signal, "dBm").replace("-", "−") : "indisponible";
    indicator.title = `Wi-Fi ${reading}`;
    indicator.setAttribute("aria-label", indicator.title);
  }

  _renderWindValues() {
    const { label, factor } = WIND_UNITS[this._windUnit];
    const wind = this._wind ?? {};
    const formatSpeed = value => `${integerFormat.format(value * factor)} ${label}`;
    for (const button of this._windButtons) {
      const speed = wind.speed;
      const value = Number.isFinite(speed) ? formatSpeed(speed) : "—";
      button.textContent = value;
      button.disabled = !Number.isFinite(speed);
      button.title = "Changer d’unité de vitesse";
      button.setAttribute("aria-label", `${wind.fromWeather ? "Vent météo" : "Vent du traqueur"} ${value}. Changer d’unité`);
    }
    const peak = this.shadowRoot.querySelector(".wind-peak");
    peak.hidden = !Number.isFinite(wind.peak) || this._displayOptions?.wind_peak_position === "hide";
    if (!peak.hidden) peak.textContent = `${wind.peakLabel} ${formatSpeed(wind.peak)}`;
    const external = this._externalWind ?? {};
    const externalSpeed = Number.isFinite(external.speed) ? formatSpeed(external.speed) : "";
    const externalBearing = Number.isFinite(external.bearing) ? bearingLabel(external.bearing) : "";
    this._referenceWind.textContent = [externalSpeed, externalBearing].filter(Boolean).join(" · ");
    this._referenceWind.disabled = !externalSpeed;
    this._referenceWind.title = externalSpeed ? "Changer d’unité de vitesse" : "Direction du vent de la météo extérieure";
  }

  _renderAtmosphere(atmosphere, source) {
    let hasReadings = false;
    for (const [field, unit] of Object.entries(ATMOSPHERE_UNITS)) {
      const value = source?.[field];
      const row = atmosphere.querySelector(`[data-optional="${field}"]`);
      row.hidden = !Number.isFinite(value);
      hasReadings ||= !row.hidden;
      const reading = field === "pressure" ? Math.round(value) : value;
      const text = row.hidden ? "" : measurement(reading, unit);
      const label = row.querySelector("span");
      if (label.textContent !== text) label.textContent = text;
    }
    atmosphere.hidden = !hasReadings;
    return hasReadings;
  }

  _renderInstruments(attributes, weather) {
    const root = this.shadowRoot;
    const options = this._displayOptions ?? {};
    const speedFromWeather = options.wind_source === "weather";
    const peakFromWeather = (options.wind_peak_source || options.wind_source) === "weather";
    const windSpeed = speedFromWeather ? weather?.windKmh : attributes?.wind;
    const speed = Number.isFinite(windSpeed) && windSpeed >= 0 ? windSpeed : 0;
    const bearing = attributes?.wind_bearing ?? weather?.windBearing; // l'ESP ne donne jamais la direction : météo locale ; le Replay fournit celle de l'heure rejouée
    const peak = peakFromWeather ? this._forecast?.gustPeakKmh : attributes?.wind_peak;
    this._wind = {
      speed, peak, peakLabel: peakFromWeather ? "Rafale prévue" : "Max",
      fromWeather: speedFromWeather,
    };
    const direction = this._windDirection;
    const peakNode = this._windPeak;
    for (const [node, position] of [
      [direction, options.wind_bearing_position], [peakNode, options.wind_peak_position],
    ]) {
      const parent = position === "footer" ? this._windReadingsFooter : this._windScreen;
      if (node.parentElement !== parent) parent.append(node);
    }
    this._windReadingsFooter.hidden = true;
    const inLandscape = (this._displayOptions?.wind_position || this._windPosition.value) === "scene";
    const weatherWithWind = (this._displayOptions?.weather_position || this._weatherPosition.value) === "wind";
    const atmosphereParent = weatherWithWind ? this._windScreen : this._weatherTracker;
    if (this._atmosphere.parentElement !== atmosphereParent) atmosphereParent.append(this._atmosphere);
    const windParent = inLandscape ? this._sceneInstruments : this._weatherTracker;
    if (this._windScreen.parentElement !== windParent) {
      if (inLandscape) windParent.append(this._windScreen);
      else windParent.prepend(this._windScreen);
    }
    const atmosphere = options.weather_display === "weather" ? weather : attributes;
    const hasLocalAtmosphere = this._renderAtmosphere(this._atmosphere, atmosphere);
    if (!hasLocalAtmosphere) this._atmosphere.hidden = true;
    this._windScreen.hidden = !(Number.isFinite(speed) || Number.isFinite(bearing)
      || Number.isFinite(this._wind.peak) || (weatherWithWind && hasLocalAtmosphere));
    this._stage.toggleAttribute("data-wind", inLandscape && !this._windScreen.hidden);
    root.querySelector(".wind-display").hidden = !Number.isFinite(speed);
    this._windsockCanvas.hidden = !Number.isFinite(speed);
    this._windsock?.setSpeed(Number.isFinite(speed) ? speed : null);
    direction.hidden = !Number.isFinite(bearing) || options.wind_bearing_position === "hide";
    if (Number.isFinite(bearing)) {
      direction.querySelector(".wind-bearing").textContent = bearingLabel(bearing);
      direction.querySelector(".wind-arrow").style.transform = `rotate(${bearing}deg)`;
    }
    this._externalWind = {};
    const referenceWind = this._weatherReference.querySelector(".wind-direction");
    const referenceArrow = referenceWind.querySelector(".wind-arrow");
    referenceWind.hidden = true;
    referenceArrow.hidden = !Number.isFinite(this._externalWind.bearing);
    if (!referenceArrow.hidden) referenceArrow.style.transform = `rotate(${this._externalWind.bearing}deg)`;
    const hasReferenceAtmosphere = false;
    this._referenceAtmosphere.hidden = true;
    this._weatherReference.hidden = referenceWind.hidden && !hasReferenceAtmosphere;
    this._renderWindValues();
    this._windReadingsFooter.hidden = ![...this._windReadingsFooter.children].some(node => !node.hidden);

    this._renderProduction(attributes?.energy);
  }

  _renderProduction(energy) {
    const signature = JSON.stringify([energy ?? null, this._productionPositions]);
    if (signature === this._productionSignature) return;
    this._productionSignature = signature;
    const channels = energy?.channels ?? (energy ? [energy] : []);
    const total = channels.length === 2 && energy.layout === "total";
    const add = field => channels.every(channel => Number.isFinite(channel[field]))
      ? channels[0][field] + channels[1][field] : null;
    const readings = total ? [{
      label: energy.total_name, power: add("power"), energy: add("energy"), peak_power: add("peak_power"),
      daily: channels.every(channel => channel.daily),
    }] : channels;
    const separate = readings.length === 2;
    const split = separate && this._productionPositions[0] !== this._productionPositions[1];
    const secondParent = split ? this._secondaryProduction : this._productionScreens;
    if (this._energyGauges[1].parentElement !== secondParent) secondParent.append(this._energyGauges[1]);
    this._productionScreens.hidden = !readings.length;
    this._secondaryProduction.hidden = !split;
    for (const group of this._productionGroups) group.toggleAttribute("data-separate", separate);
    this._stage.toggleAttribute("data-dual-energy", separate);
    this._stage.toggleAttribute("data-energy", Boolean(readings.length));
    for (const [index, screen] of this._energyGauges.entries()) {
      const energy = readings[index];
      screen.hidden = !energy;
      if (!energy) continue;
      screen.toggleAttribute("data-total", total);
      const label = energy.label || `Canal ${energy.channel ?? index + 1}`;
      const caption = screen.querySelector(".energy-channel");
      caption.textContent = label;
      caption.title = label;
      screen.setAttribute("aria-label", label);
      const meter = screen.querySelector(".power-gauge");
      screen.querySelector(".power-reading").hidden = !Number.isFinite(energy.power) && !total && readings.length === 1;
      const power = Number.isFinite(energy.power) ? `${integerFormat.format(energy.power)} W` : "—";
      const powerValue = meter.querySelector(".power-value");
      powerValue.textContent = power;
      powerValue.toggleAttribute("data-long", power.length > 8);
      const maximum = energy.peak_power;
      const scaled = Number.isFinite(energy.power) && Number.isFinite(maximum) && maximum > 0;
      meter.toggleAttribute("data-unscaled", !scaled);
      meter.querySelector("svg").toggleAttribute("hidden", !scaled);
      if (scaled) {
        const value = Math.max(0, Math.min(energy.power, maximum));
        meter.setAttribute("role", "meter");
        meter.setAttribute("aria-valuemax", maximum);
        meter.setAttribute("aria-valuenow", value);
        meter.setAttribute("aria-valuetext", power);
        meter.querySelector(".gauge-needle").style.transform = `rotate(${-90 + value / maximum * 180}deg)`;
      } else {
        for (const attribute of ["role", "aria-valuemax", "aria-valuenow", "aria-valuetext"]) meter.removeAttribute(attribute);
      }
      const dailyEnergy = energy.daily && Number.isFinite(energy.energy)
        ? `${(this._config?.replay_mode ? replayEnergyFormat : energyFormat).format(energy.energy)} kWh` : "—";
      screen.querySelector(".energy-value").textContent = dailyEnergy;
      const row = this._compactRows[index];
      const rowLabel = row.querySelector("b");
      row.setAttribute("aria-label", label);
      rowLabel.textContent = label;
      rowLabel.title = label;
      row.querySelector("strong").textContent = power;
      row.querySelector("span").textContent = dailyEnergy;
    }
    this._queueProductionLayout();
  }

  _observeVignettes() {
    for (const element of this._vignettes ?? []) this._productionObserver?.unobserve(element);
    this._vignettes = [...this.shadowRoot.querySelectorAll(".custom-landscape .custom-slot")];
    for (const element of this._vignettes) this._productionObserver?.observe(element);
    this._queueProductionLayout();
  }

  _queueProductionLayout() {
    if (!this.isConnected || this._productionFrame) return;
    this._productionFrame = requestAnimationFrame(() => {
      this._productionFrame = 0;
      this._layoutProduction();
    });
  }

  _setCartoucheBackground(value) {
    const position = Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value / 10) * 10)) : 0;
    this._backgroundPosition = position;
    const darkAlpha = position <= 50 ? Math.round(235 * (1 - position / 50)) : 0;
    const whiteAlpha = position > 50 ? Math.round(64 * ((position - 50) / 50)) : 0;
    const background = position === 0 ? "#122126eb" : position === 50 ? "transparent"
      : position < 50 ? `rgba(18, 33, 38, ${(darkAlpha / 255).toFixed(3)})`
        : `rgba(255, 255, 255, ${(whiteAlpha / 255).toFixed(3)})`;
    this._card.style.setProperty("--cartouche-background", background);
    this._card.style.setProperty("--cartouche-dial-background", position === 0
      ? "radial-gradient(circle, transparent 57%, #a9c5cc27 58%, transparent 60%)" : "transparent");
    this._card.style.setProperty("--cartouche-text-shadow", position === 0 ? "none" : "0 1px 3px #000e, 0 0 5px #000b");
    this._card.style.setProperty("--cartouche-object-shadow", position === 0 ? "none" : "drop-shadow(0 1px 2px #000d)");
  }

  _installProductionDrag(group) {
    let drag = null;
    group.addEventListener("pointerdown", event => {
      if (event.button !== 0 || group.hidden) return;
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
      group.setPointerCapture(event.pointerId);
    });
    group.addEventListener("pointermove", event => {
      if (!drag || event.pointerId !== drag.id) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 8) return;
      drag.moved = true;
      group.dataset.dragging = "";
      group.style.transform = `translate(${dx}px, ${dy}px)`;
    });
    const finish = event => {
      if (!drag || event.pointerId !== drag.id) return;
      const moved = drag.moved;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      drag = null;
      group.style.transform = "";
      delete group.dataset.dragging;
      if (!moved || event.type === "pointercancel") return;
      this._suppressCartoucheClick = Date.now() + 600;
      const bounds = this._stage.getBoundingClientRect();
      const box = group.getBoundingClientRect();
      const x = box.left + box.width / 2 + dx;
      const y = box.top + box.height / 2 + dy;
      const column = Math.max(0, Math.min(2, Math.floor(3 * (x - bounds.left) / bounds.width)));
      const row = Math.max(0, Math.min(2, Math.floor(3 * (y - bounds.top) / bounds.height)));
      const slot = `${["top", "middle", "bottom"][row]}-${["left", "center", "right"][column]}`;
      const index = this._productionGroups.indexOf(group);
      this._productionPositions[index] = slot;
      try { localStorage.setItem(`flore-solaris:production-positions:${this._overlayEntity}`, JSON.stringify(this._productionPositions)); }
      catch { /* The dragged position still works during the current session. */ }
      this._render(true);
    };
    group.addEventListener("pointerup", finish);
    group.addEventListener("pointercancel", finish);
  }

  _layoutProduction() {
    if (this._productionScreens.hidden || this._stage.hasAttribute("data-hide-production")) return;
    if (this._productionGroups.some(group => group.hasAttribute("data-dragging"))) return;
    const { left, top } = this._stage.getBoundingClientRect();
    const originX = left + this._stage.clientLeft, originY = top + this._stage.clientTop;
    const controls = this.shadowRoot.querySelectorAll(".instruments, .stage-tools > :not([hidden]), .views:not([hidden])");
    const occupied = [...controls, ...this._vignettes].flatMap(element => {
      const box = element.getBoundingClientRect();
      return box.width && box.height ? [{
        left: box.left - originX, right: box.right - originX,
        top: box.top - originY, bottom: box.bottom - originY,
      }] : [];
    });
    for (const [index, group] of this._productionGroups.entries()) {
      const { width, height } = group.getBoundingClientRect();
      if (!width || !height) continue;
      const placement = placeOverlay(this._stage.clientWidth, this._stage.clientHeight, { width, height },
        this._productionPositions[index], occupied);
      if (placement) occupied.push(placement);
      const parent = placement ? this._stage : this._productionOverflow;
      if (group.parentElement !== parent) parent.append(group);
      if (!placement) {
        group.style.left = "";
        group.style.top = "";
        continue;
      }
      const x = `${placement.left}px`, y = `${placement.top}px`;
      if (group.style.left !== x) group.style.left = x;
      if (group.style.top !== y) group.style.top = y;
      group.toggleAttribute("data-placed", true);
    }
  }

  _renderDetails(attributes, hasPosition) {
    const root = this.shadowRoot;
    const information = root.querySelector(".tracker-information");
    const rows = attributes?.information ?? (attributes?.info ? [{ level: attributes.info_level, text: attributes.info }] : []);
    const signature = JSON.stringify(rows);
    if (signature !== this._informationSignature) {
      this._informationSignature = signature;
      information.replaceChildren(...rows.map(({ level, text, date_time, code }) => {
        const row = document.createElement("p");
        row.className = "tracker-info";
        row.dataset.severity = level;
        if ([0, 17, 28].includes(code)) {
          const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
          icon.classList.add("restart-icon");
          icon.setAttribute("viewBox", "0 -2 24 24");
          icon.setAttribute("aria-hidden", "true");
          icon.innerHTML = '<line x1="12" y1="4" x2="12" y2="12" stroke="#99e600" stroke-width="2" stroke-linecap="round"/><path d="M7 7.5 A7 7 0 1 0 17 7.5" fill="none" stroke="#99e600" stroke-width="2" stroke-linecap="round"/>';
          row.append(icon);
        }
        const heading = document.createElement("strong");
        heading.className = "info-level";
        heading.textContent = ["", "Pour info", "À surveiller", "À traiter"][level] ?? "";
        const date = document.createElement("span");
        date.className = "info-date";
        date.textContent = date_time || "";
        date.hidden = !date_time;
        const detail = document.createElement("span");
        detail.className = "info-text";
        detail.textContent = text;
        row.append(heading, date, detail);
        return row;
      }));
    }
    information.hidden = !rows.length;
    const levels = [attributes?.info_level, ...rows.map(row => row.level)]
      .map(Number).filter(level => Number.isInteger(level) && level >= 1 && level <= 3);
    const severity = levels.length ? Math.max(...levels) : 0;
    const indicator = root.querySelector(".info-indicator");
    indicator.hidden = severity === 0;
    indicator.dataset.severity = severity;
    indicator.setAttribute("aria-label", ["Information du traqueur", "Pour info", "À surveiller", "À traiter"][severity]);
    const production = rows.find(row => row.kind === "low_production");
    const productionMarker = root.querySelector(".production-alert");
    productionMarker.hidden = !production;
    if (production) productionMarker.dataset.severity = production.level;

    const light = attributes?.cloud_light;
    const lightReadings = root.querySelector(".light-readings");
    lightReadings.hidden = !Number.isFinite(light?.measured) || !Number.isFinite(light?.threshold);
    if (!lightReadings.hidden) {
      this._field("cloud-measured", measurement(light.measured, light.unit));
      this._field("cloud-threshold", measurement(light.threshold, light.unit));
    }
    root.querySelector(".info").hidden = lightReadings.hidden && information.hidden && root.querySelector(".local-weather").hidden;

    const solar = attributes?.solar_times;
    const validTime = value => typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
    const timeZone = this._hass?.config?.time_zone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const today = new Date();
    let year = today.getFullYear(), month = today.getMonth(), day = today.getDate();
    try {
      const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
        timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      }).formatToParts(today).map(part => [part.type, Number(part.value)]));
      year = parts.year; month = parts.month - 1; day = parts.day;
    } catch { /* The browser date remains available if the HA time zone is invalid. */ }
    const localTime = value => {
      const [hour, minute] = value.split(":").map(Number);
      const instant = new Date(Date.UTC(year, month, day, hour, minute));
      try { return new Intl.DateTimeFormat("fr-FR", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(instant); }
      catch { return value; }
    };
    for (const period of SOLAR_TIMES) {
      const value = solar?.[period];
      this._optionalField(period, validTime(value) && (this._solarTimeMode === "local" ? localTime(value) : value));
    }
    const solarTimes = root.querySelector(".solar-times");
    solarTimes.hidden = !solarTimes.querySelector("[data-optional]:not([hidden])");
    solarTimes.querySelector(".solar-time-zone").textContent = this._solarTimeMode === "local" ? "LOCALE" : "UTC";

    for (const [field, unit] of Object.entries(DETAIL_UNITS)) {
      const value = attributes?.[field];
      this._optionalField(field, Number.isFinite(value)
        && measurement(value, field === "brightness" ? attributes.brightness_unit : unit));
    }
    const duration = minutes => `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}`;
    const uptime = attributes?.uptime;
    const minutesOn = Math.floor(uptime / 60);
    this._optionalField("uptime", Number.isFinite(uptime) && uptime >= 0
      && (minutesOn < 60 ? `${minutesOn} min` : minutesOn < 1440 ? duration(minutesOn)
        : `${Math.floor(minutesOn / 1440)} j ${duration(minutesOn % 1440)}`));
    for (const axis of ["horizontal_actuator", "vertical_actuator"]) {
      const actuator = attributes?.[axis];
      this._optionalField(axis, Number.isFinite(actuator?.value) && ["s", "%"].includes(actuator.unit)
        && measurement(actuator.value, actuator.unit));
    }
    const actuators = root.querySelector(".actuators");
    actuators.hidden = !actuators.querySelector("[data-optional]:not([hidden])");
    const amplitude = attributes?.solar_amplitude;
    const minutes = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
    const daylight = Number.isFinite(solar?.daylight_minutes)
      ? solar.daylight_minutes
      : validTime(solar?.sunrise) && validTime(solar?.sunset)
        ? (minutes(solar.sunset) - minutes(solar.sunrise) + 1440) % 1440
        : null;
    this._optionalField("solar_amplitude", Number.isFinite(amplitude)
      && `${Math.round(amplitude)}°${daylight ? ` pour ${duration(daylight)} de jour` : ""}`);

    const sun = [attributes?.sun_azimuth, attributes?.sun_elevation];
    const tracker = hasPosition ? [attributes?.tracker_azimuth, attributes?.tracker_elevation] : [];
    root.querySelector('[data-optional="sun_angles"]').hidden = !sun.some(Number.isFinite);
    root.querySelector('[data-optional="tracker_angles"]').hidden = !tracker.some(Number.isFinite);
    this._field("sun-azimuth", Number.isFinite(sun[0]) ? displayAngle(sun[0]) : "");
    this._field("sun-elevation", Number.isFinite(sun[1]) ? displayAngle(sun[1]) : "");
    this._field("azimuth", Number.isFinite(tracker[0]) ? displayAngle(tracker[0]) : "");
    this._field("elevation", Number.isFinite(tracker[1]) ? displayAngle(tracker[1]) : "");
    const values = root.querySelector(".detail-values");
    const angles = root.querySelector(".detail-angles");
    values.hidden = !values.querySelector("[data-optional]:not([hidden])");
    angles.hidden = !angles.querySelector("[data-optional]:not([hidden])");
  }

  _render(force = false) {
    if (!this._config || !this._hass) return;
    this._measurements.update(this._hass);
    const entity = this._config.entity || configuredEntity(this._hass);
    if ((entity || "") !== this._overlayEntity) {
      this._overlayEntity = entity || "";
      let background = 0;
      try { background = Number(localStorage.getItem(`flore-solaris:cartouche-background:${this._overlayEntity}`) ?? 0); }
      catch { /* Opaque remains the default without browser storage. */ }
      this._setCartoucheBackground(background);
      this._solarTimeMode = "utc";
      try { if (localStorage.getItem(`flore-solaris:solar-time-mode:${this._overlayEntity}`) === "local") this._solarTimeMode = "local"; }
      catch { /* UTC remains the default without browser storage. */ }
      this._productionPositions = ["bottom-left", "bottom-left"];
      try {
        const saved = JSON.parse(localStorage.getItem(`flore-solaris:production-positions:${this._overlayEntity}`) || "[]");
        this._productionPositions = this._productionPositions.map((fallback, index) =>
          Object.hasOwn(POSITION_LABELS, saved?.[index]) ? saved[index] : fallback);
      } catch { /* Both cartouches start in the lower left. */ }
      this._weatherPosition.value = "summary";
      this._windPosition.value = "footer";
      try {
        if (localStorage.getItem(`flore-solaris:weather-position:${this._overlayEntity}`) === "wind") this._weatherPosition.value = "wind";
        const savedWind = localStorage.getItem(`flore-solaris:wind-position:${this._overlayEntity}`);
        this._windPosition.value = savedWind === "scene" || savedWind === "footer" ? savedWind
          : this._weatherPosition.value === "wind" ? "scene" : "footer";
      } catch { /* The default remains available without browser storage. */ }
      for (const checkbox of this._overlayInputs) {
        const overlay = checkbox.dataset.overlay;
        checkbox.checked = true;
        try { checkbox.checked = localStorage.getItem(`flore-solaris:overlay:${this._overlayEntity}:${overlay}`) !== "hidden"; }
        catch { /* Cartouches start visible without browser storage. */ }
        this._stage.toggleAttribute(`data-hide-${overlay}`, !checkbox.checked);
        if (overlay === "production") this._card.toggleAttribute("data-hide-production", !checkbox.checked);
      }
    }
    const state = entity ? this._hass.states[entity] : undefined;
    this._displayOptions = state?.attributes?.display_options ?? {};
    for (const label of this.shadowRoot.querySelectorAll(".tracker-weather-position")) {
      label.hidden = Boolean(this._displayOptions[label.querySelector(".wind-position") ? "wind_position" : "weather_position"]);
    }
    const basis = state?.attributes;
    const positionConfig = basis?.position_from_card ? this._config.panel_position : undefined;
    const azimuthState = this._hass.states[positionConfig?.azimuth];
    const elevationState = this._hass.states[positionConfig?.elevation];
    const connected = this._hass.connected !== false;
    const { latitude, longitude } = this._hass.config ?? {};
    const sources = weatherEntities(this._hass);
    const choice = this._weatherChoice(entity);
    const source = resolveWeather(this._hass, choice, sources);
    this._syncForecast(choice, source, connected);
    const showPicker = !this._displayOptions.forecast_source && this._config.weather_picker && (sources.length > 1 || (sources.length > 0 && Boolean(choice)));
    this._weatherPicker.hidden = !showPicker;
    if (showPicker) updateOptions(this._weatherPicker, weatherOptions(sources, choice), choice);
    const poseChanged = force || !this._hasRendered || state !== this._previousState
      || azimuthState !== this._azimuthState || elevationState !== this._elevationState
      || connected !== this._connected || latitude !== this._latitude || longitude !== this._longitude;
    const weatherChanged = force || source !== this._previousWeather || showPicker !== this._showWeatherPicker
      || this._forecast !== this._previousForecast;
    if (!poseChanged && !weatherChanged) return;
    this._hasRendered = true;
    this._previousState = state;
    this._azimuthState = azimuthState;
    this._elevationState = elevationState;
    this._connected = connected;
    this._previousWeather = source;
    this._previousForecast = this._forecast;
    this._showWeatherPicker = showPicker;
    this._latitude = latitude;
    this._longitude = longitude;
    const root = this.shadowRoot;
    let attributes = basis;
    let manualPositionValid = false;
    const manualSelection = positionConfig && (positionConfig.azimuth || positionConfig.elevation);
    if (!manualSelection) this._lastCardPose = null;
    if (positionConfig) {
      attributes = { ...basis, tracking_type: positionConfig.tracking_type || basis.tracking_type };
      if (manualSelection) {
        const key = [entity, positionConfig.azimuth, positionConfig.elevation, positionConfig.elevation_reference].join("|");
        if (this._lastCardPose?.key !== key) this._lastCardPose = null;
        const azimuth = panelAngle(azimuthState);
        const angle = panelAngle(elevationState);
        const elevation = angle === null || positionConfig.elevation_reference !== "from_flat" ? angle : 90 - angle;
        const combinedPosition = (positionConfig.tracking_type || basis.tracking_type) === "combined";
        manualPositionValid = azimuth !== null && elevation !== null
          && (combinedPosition ? elevation >= 0 && elevation <= 180 : Math.abs(elevation) <= 90);
        if (manualPositionValid && connected) {
          const timestamps = [azimuthState, elevationState].map(input => Date.parse(input.last_reported ?? input.last_updated));
          const timestamp = Math.max(...timestamps.filter(Number.isFinite), 0) / 1000;
          this._lastCardPose = {
            key,
            azimuth: ((azimuth % 360) + 360) % 360,
            elevation,
            timestamp: timestamp || this._lastCardPose?.timestamp || Date.now() / 1000,
          };
        }
        attributes.tracker_azimuth = this._lastCardPose?.azimuth;
        attributes.tracker_elevation = this._lastCardPose?.elevation;
        attributes.received_at = this._lastCardPose?.timestamp;
      }
    }
    const hasPosition = isTracker(state)
      && Number.isFinite(attributes.tracker_azimuth) && Number.isFinite(attributes.tracker_elevation);
    const available = hasPosition && connected
      && (manualSelection ? manualPositionValid : !["unknown", "unavailable"].includes(state.state));
    this._lastLostReceipt = available ? null : attributes?.received_at;
    this._renderFreshness();
    this._renderWifi(attributes?.wifi_signal, available);
    const name = typeof this._config.name === "string" ? this._config.name.trim() : "";
    const nameElement = root.querySelector(".tracker-name");
    nameElement.textContent = name;
    nameElement.hidden = !name;
    const address = attributes?.address ?? attributes?.friendly_name?.match(/^Flore Solaris · (.+)$/)?.[1];
    this._optionalField("address", address);
    let mode = "";
    if (available) {
      if (attributes.automatic === true) mode = "Automatique";
      else if (attributes.automatic === false) mode = "Manuel";
      else if (manualPositionValid) mode = "Suivi";
    }
    const driveType = attributes?.tracking_type === "combined" ? "combined" : "separate";
    const count = Number(this._config.panel_count);
    const panelCount = Number.isInteger(count) && count >= 1 && count <= 9
      ? count : driveType === "combined" ? 4 : 2;
    const layout = this._config.panel_layout;
    const panelLayout = ["horizontal", "vertical"].includes(layout)
      ? layout : driveType === "combined" ? "horizontal" : "vertical";
    const structureColor = normalizeStructureColor(this._config.structure_color);
    const geometryChanged = this.isConnected && (
      this._sceneType !== driveType
      || Number(this._canvas.dataset.panelCount) !== panelCount
      || this._canvas.dataset.panelLayout !== panelLayout
      || this._canvas.dataset.structureColor !== structureColor
    );
    if (geometryChanged) this._startScene(driveType, panelCount, panelLayout, structureColor);
    this._syncTerrain(attributes.terrain_entry_id);
    const reset = geometryChanged || this._stage.hasAttribute("data-offline") || this._shownEntity !== entity;
    this._stage.toggleAttribute("data-offline", !available);
    this._stage.toggleAttribute("data-no-position", !hasPosition);
    if (!available) this._closeCameraControls();
    root.querySelector(".position-hint").hidden = !basis?.position_from_card || hasPosition;
    const message = available
      ? attributes.message || (attributes.alarm ? "Alerte" : attributes.safety ? "Sécurité" : "")
      : Number.isFinite(this._lastLostReceipt) || basis?.position_from_card ? ""
        : entity ? "Le traqueur est indisponible." : "Ajoute un traqueur dans l’intégration Flore Solaris.";
    const messageElement = root.querySelector(".message");
    const messageColor = Number(attributes?.message_color);
    root.querySelector(".message-band").dataset.color = available && [1, 2, 3].includes(messageColor) ? messageColor : 0;
    messageElement.hidden = !message;
    if (messageElement.textContent !== message) messageElement.textContent = message;
    root.querySelector(".manual-mode").hidden = mode !== "Manuel" || /\bmanuel\b/i.test(message);
    const azimuth = hasPosition ? attributes.sun_azimuth : null;
    const elevation = hasPosition ? attributes.sun_elevation : null;
    const hasSun = Number.isFinite(azimuth) && Number.isFinite(elevation);
    root.querySelector("ha-card").toggleAttribute("data-night", hasSun && elevation <= 0);
    const nativeWeather = normalizeWeather(source);
    const modelWeather = nativeWeather ? null : normalizeWeather(this._forecast?.fallback);
    const weather = nativeWeather ?? (modelWeather && { ...modelWeather, openMeteo: true });
    const live = available || (connected && basis?.position_from_card) ? attributes : null;
    root.querySelector(".details-offline").hidden = !entity || Boolean(live);
    this._renderInstruments(live, weather);
    this._renderWeather(source, weather, showPicker);
    this._renderDetails(live, hasPosition);
    const commandArea = root.querySelector(".tracker-controls");
    commandArea.hidden = !available || !this._displayOptions.auto_switch && !this._displayOptions.safety_switch;
    for (const button of this._controlButtons) {
      const automatic = button.dataset.control === "auto";
      const entityId = this._displayOptions[automatic ? "auto_switch" : "safety_switch"];
      const current = this._hass.states[entityId];
      button.hidden = !entityId;
      button.disabled = !current || !["on", "off"].includes(current.state);
      button.dataset.on = automatic ? current?.state === "on" ? "auto" : "manual" : current?.state === "on" ? "safety" : "";
      button.querySelector("span").textContent = automatic && current?.state === "off" ? "Manuel" : automatic ? "Auto" : "Sécurité";
    }
    if (weatherChanged || geometryChanged) {
      const weatherSignature = JSON.stringify(weather);
      if (geometryChanged || weatherSignature !== this._sceneWeatherSignature) this._scene?.setWeather(weather);
      this._sceneWeatherSignature = weatherSignature;
    }
    if (hasPosition && (poseChanged || geometryChanged)) {
      const cabinetAlerts = available
        ? CABINET_FIELDS.filter(field => attributes.cabinet_alerts?.includes(field)) : [];
      const cabinetSeverity = attributes.cabinet_severity
        ?? (messageColor === 1 || Number(attributes.info_level) >= 3 ? "red" : "amber");
      const scenePose = { ...attributes, cabinet_alerts: cabinetAlerts, cabinetSeverity };
      if (!available) Object.assign(scenePose, { endstops: {}, diagnostics: [], horizontal_active: false, vertical_active: false });
      this._scene?.setPose(scenePose, { reset, latitude, longitude, offline: !available });
      this._shownEntity = entity;
    }
  }
}

class FloreSolarisCardEditor extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" }).innerHTML = `
      <style>
        :host { display: grid; gap: 12px; }
        [hidden] { display: none !important; }
        .sources { display: grid; gap: 8px; }
        label { display: grid; gap: 4px; font-size: 13px; font-weight: 650; }
        input, select { box-sizing: border-box; width: 100%; min-width: 0; min-height: 40px; padding: 6px 8px;
          border: 1px solid var(--divider-color); border-radius: 6px; background: var(--card-background-color);
          color: var(--primary-text-color); font: inherit; }
        summary { cursor: pointer; color: var(--primary-color); padding-block: 4px; }
        .angles { display: grid; gap: 8px; margin-block: 6px; }
        .add-tracker { color: var(--primary-color); font-size: 13px; justify-self: start; }
        .config-upload { display: grid; gap: 6px; border: 1px solid var(--divider-color);
          border-radius: 6px; padding: 10px; }
        .config-upload strong { font-size: 13px; }
        .config-upload small { font-size: 12px; font-weight: 400; }
        .config-upload output { font-size: 12px; }
        flore-solaris-measurement-editor { border-top: 1px solid var(--divider-color); padding-top: 12px; }
      </style>
      <div class="sources">
        <label>Traqueur<select class="tracker"></select></label>
        <a class="add-tracker" href="/config/integrations/integration/flore_solaris">Ajouter un traqueur par IP</a>
        <div class="config-upload">
          <strong>Importer la configuration ESP</strong>
          <small>Le traqueur est identifié par son ID ESP dans le fichier. Sur l’ESP, règle MQTTRepet à moins de 30 s.</small>
          <label>Fichier de configuration <input class="esp-config-file" type="file" accept=".txt,text/plain"></label>
          <output class="esp-config-status" role="status" aria-live="polite"></output>
        </div>
        <label>Nom du traqueur <input class="name" type="text" maxlength="36" placeholder="Facultatif"></label>
        <div class="angles">
          <label>Panneaux<select class="panel-count"></select></label>
          <label>Orientation<select class="panel-layout">
            <option value="">Automatique</option>
            <option value="horizontal">Horizontale</option>
            <option value="vertical">Verticale</option>
          </select></label>
        </div>
        <details class="panel-position" hidden>
          <summary>Position du panneau</summary>
          <div class="angles">
            <label>Azimut<select data-position="azimuth"></select></label>
            <label>Inclinaison<select data-position="elevation"></select></label>
            <label>Convention de l’inclinaison<select data-position="elevation_reference"></select></label>
            <label>Type de traqueur<select data-position="tracking_type"></select></label>
          </div>
        </details>
        <label>Météo locale<select class="weather"></select></label>
        <label>Couleur de la structure <input class="structure-color" type="color"></label>
        <label>Paysage<select class="landscape-mode">
          <option value="simulated">Paysage simulé</option>
          <option value="ign">Relief IGN</option>
        </select></label>
        <div class="ign-settings">
          <label>Contour du relief IGN<select class="terrain-vegetation">
            <option value="stylized">Végétation stylisée</option>
            <option value="raw">IGN brut</option>
          </select></label>
          <label>Distance visuelle du relief<select class="terrain-distance">
            <option value="1">Réelle · 100 %</option>
            <option value="0.75">Rapprochée · 75 %</option>
            <option value="0.6">Rapprochée · 60 %</option>
          </select></label>
        </div>
      </div>
      <flore-solaris-measurement-editor></flore-solaris-measurement-editor>`;
    const root = this.shadowRoot;
    this._select = root.querySelector(".tracker");
    this._weatherSelect = root.querySelector(".weather");
    this._structureColor = root.querySelector(".structure-color");
    this._landscapeMode = root.querySelector(".landscape-mode");
    this._ignSettings = root.querySelector(".ign-settings");
    this._terrainVegetation = root.querySelector(".terrain-vegetation");
    this._terrainDistance = root.querySelector(".terrain-distance");
    this._name = root.querySelector(".name");
    this._espConfigFile = root.querySelector(".esp-config-file");
    this._espConfigStatus = root.querySelector(".esp-config-status");
    this._panelCount = root.querySelector(".panel-count");
    this._panelLayout = root.querySelector(".panel-layout");
    this._panelCount.append(new Option("Automatique", ""), ...Array.from({ length: 9 }, (_, i) => new Option(i + 1, i + 1)));
    this._position = root.querySelector(".panel-position");
    this._positionFields = [...root.querySelectorAll("[data-position]")];
    this._measurements = root.querySelector("flore-solaris-measurement-editor");
    this._select.addEventListener("change", () => this._change({ entity: this._select.value }));
    this._espConfigFile.addEventListener("change", () => this._importESPConfig());
    this._weatherSelect.addEventListener("change", () => this._change({ weather_entity: this._weatherSelect.value }));
    this._structureColor.addEventListener("change", () => this._change({ structure_color: this._structureColor.value }));
    this._landscapeMode.addEventListener("change", () => this._change({ landscape_mode: this._landscapeMode.value }));
    this._terrainVegetation.addEventListener("change", () => this._change({ terrain_vegetation: this._terrainVegetation.value === "stylized" }));
    this._terrainDistance.addEventListener("change", () => this._change({ terrain_distance: Number(this._terrainDistance.value) }));
    this._name.addEventListener("change", () => this._change({ name: this._name.value.trim() }));
    this._panelCount.addEventListener("change", () => this._change({
      panel_count: this._panelCount.value ? Number(this._panelCount.value) : null,
    }));
    this._panelLayout.addEventListener("change", () => this._change({ panel_layout: this._panelLayout.value }));
    this._measurements.addEventListener("measurements-changed", event => this._change(event.detail));
    this._position.addEventListener("toggle", () => {
      if (this._position.open && !this._position.hidden) this._renderPositionOptions();
    });
    for (const select of this._positionFields) {
      select.addEventListener("change", () => {
        this._change({ panel_position: { ...this._config.panel_position, [select.dataset.position]: select.value } });
      });
    }
  }

  setConfig(config) {
    this._config = config;
    this._measurements.setConfig(config);
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    this._measurements.hass = hass;
    this._render();
  }

  _change(updates) {
    this._config = { ...this._config, ...updates };
    this._render();
    this.dispatchEvent(new CustomEvent("config-changed", {
      detail: { config: this._config }, bubbles: true, composed: true,
    }));
  }

  async _importESPConfig() {
    const file = this._espConfigFile.files?.[0];
    if (!file) return;
    const state = this._hass?.states[this._select.value || configuredEntity(this._hass)];
    const entryId = state?.attributes?.terrain_entry_id;
    if (!entryId) {
      this._espConfigStatus.textContent = "Choisis d’abord un traqueur Flore Solaris.";
      this._espConfigFile.value = "";
      return;
    }
    if (file.size > 16384) {
      this._espConfigStatus.textContent = "Fichier trop volumineux (16 Ko maximum).";
      this._espConfigFile.value = "";
      return;
    }
    this._espConfigStatus.textContent = "Vérification du fichier…";
    try {
      const content = await file.text();
      if (/^(MQTTUser|MQTTPwd|wifi_network_ssid|wifi_network_password|soft_ap_password|HashMotDePasseWeb)=/m.test(content)) {
        throw new Error("Réexporte le fichier sans identifiants réseau ni mots de passe.");
      }
      const result = await this._hass.callApi("POST", `flore_solaris/config/${encodeURIComponent(entryId)}`, {
        content,
      });
      this._espConfigStatus.textContent = `Configuration ${result.version} importée pour l’ESP ${result.esp}.`;
    } catch (error) {
      this._espConfigStatus.textContent = error?.body?.message || error?.message || "Import impossible.";
    } finally {
      this._espConfigFile.value = "";
    }
  }

  _render() {
    const trackers = trackerStates(this._hass);
    const current = this._config?.entity || "";
    const options = [["", "Traqueur automatique"]];
    for (const tracker of trackers) {
      options.push([tracker.entity_id, tracker.attributes.friendly_name ?? tracker.entity_id]);
    }
    if (current && !trackers.some(tracker => tracker.entity_id === current)) {
      options.push([current, current]);
    }
    updateOptions(this._select, options, current);
    if (this.shadowRoot.activeElement !== this._name) this._name.value = this._config?.name ?? "";
    this._panelCount.value = this._config?.panel_count ?? "";
    this._panelLayout.value = this._config?.panel_layout ?? "";
    this._structureColor.value = normalizeStructureColor(this._config?.structure_color);
    this._landscapeMode.value = this._config?.landscape_mode === "ign" ? "ign" : "simulated";
    this._ignSettings.hidden = this._landscapeMode.value !== "ign";
    this._terrainVegetation.value = this._config?.terrain_vegetation === false ? "raw" : "stylized";
    this._terrainDistance.value = String(this._config?.terrain_distance ?? .6);
    const choice = this._config?.weather_entity || "";
    updateOptions(this._weatherSelect, weatherOptions(weatherEntities(this._hass), choice), choice);
    const selected = this._hass?.states[current || configuredEntity(this._hass)];
    this._position.hidden = !selected?.attributes.position_from_card;
    if (!this._position.hidden && this._position.open) this._renderPositionOptions();
  }

  _renderPositionOptions() {
    const position = this._config?.panel_position ?? {};
    const states = Object.values(this._hass.states);
    const sources = states.filter(state => (
      /^(sensor|number|input_number)\./.test(state.entity_id) && !isTracker(state) && ANGLE_UNITS.has(angleUnit(state))
    )).map(state => [state.entity_id, measurementName(this._hass, state.entity_id)]);
    sources.sort(([, a], [, b]) => a.localeCompare(b, "fr", { sensitivity: "base" }));
    for (const select of this._positionFields) {
      const field = select.dataset.position;
      if (field === "elevation_reference") {
        updateOptions(select, [
          ["from_vertical", "0° panneau vertical, 90° à plat"],
          ["from_flat", "0° à plat, 90° panneau vertical"],
        ], position[field] ?? "from_vertical");
      } else if (field === "tracking_type") {
        updateOptions(select, [["", "Automatique"], ...Object.entries(TYPES)], position[field] || "");
      } else {
        const current = position[field] || "";
        const options = [["", "Choisir un capteur"], ...sources];
        if (current && !options.some(([id]) => id === current)) options.push([current, current]);
        updateOptions(select, options, current);
      }
    }
  }
}

class FloreSolarisPanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" }).innerHTML = `
      <style>
        :host { display: block; }
        main { box-sizing: border-box; max-width: 1200px; margin: auto; padding: clamp(8px, 2vw, 24px); }
        select { min-height: 40px; max-width: 100%; padding: 4px 8px; border: 1px solid var(--divider-color);
          border-radius: 6px; background: var(--card-background-color); color: var(--primary-text-color); font: inherit; }
        .config-import { display: inline-block; margin: 0 8px 8px 0; color: var(--primary-color); cursor: pointer; font-size: 13px; }
        .config-import input { display: none; }
        .config-import-status { font-size: 12px; }
      </style>
      <main>
        <label class="config-import">Importer la configuration ESP <input type="file" accept=".txt,text/plain"></label>
        <output class="config-import-status" role="status" aria-live="polite"></output>
        <flore-solaris-card>
          <ha-menu-button slot="menu"></ha-menu-button>
          <select slot="tracker" aria-label="Traqueur" hidden></select>
        </flore-solaris-card>
      </main>`;
    this._card = this.shadowRoot.querySelector("flore-solaris-card");
    this._select = this.shadowRoot.querySelector("select");
    this._import = this.shadowRoot.querySelector(".config-import input");
    this._importStatus = this.shadowRoot.querySelector(".config-import-status");
    this._entity = "";
    this._preferredEntity = "";
    try { this._preferredEntity = localStorage.getItem(PANEL_TRACKER_PREFERENCE) || ""; }
    catch { /* The tracker can still be selected without browser storage. */ }
    this._card.setConfig({ weather_picker: true });
    this._import.addEventListener("change", async () => {
      const file = this._import.files?.[0];
      if (!file) return;
      try {
        const entryId = this._hass?.states[this._entity]?.attributes?.terrain_entry_id;
        if (!entryId) throw new Error("Choisis un traqueur Flore Solaris.");
        if (file.size > 16384) throw new Error("Fichier trop volumineux.");
        const content = await file.text();
        if (/^(MQTTUser|MQTTPwd|wifi_network_ssid|wifi_network_password|soft_ap_password|HashMotDePasseWeb)=/m.test(content)) {
          throw new Error("Réexporte sans identifiants réseau ni mots de passe.");
        }
        const result = await this._hass.callApi("POST", `flore_solaris/config/${encodeURIComponent(entryId)}`, { content });
        this._importStatus.textContent = `Configuration importée pour l’ESP ${result.esp}.`;
      } catch (error) {
        this._importStatus.textContent = error?.body?.message || error?.message || "Import impossible.";
      } finally { this._import.value = ""; }
    });
    this._select.addEventListener("change", () => {
      this._preferredEntity = this._select.value;
      this._setTracker(this._preferredEntity);
      try { localStorage.setItem(PANEL_TRACKER_PREFERENCE, this._preferredEntity); }
      catch { /* The selection is already applied to the page. */ }
    });
  }

  set hass(hass) {
    this._hass = hass;
    this.shadowRoot.querySelector(".config-import").hidden = !hass.user?.is_admin;
    const trackers = trackerStates(hass);
    const options = trackers.map((tracker, index) => [
      tracker.entity_id,
      (tracker.attributes.friendly_name || "").replace(/^Flore Solaris · .+$/, "")
        || `Traqueur ${index + 1}`,
    ]);
    const signature = JSON.stringify(options);
    if (signature !== this._signature) {
      this._signature = signature;
      this._select.replaceChildren(...options.map(([value, name]) => new Option(name, value)));
      this._select.hidden = options.length <= 1;
      const selected = trackers.find(tracker => tracker.entity_id === this._preferredEntity)
        ?? trackers.find(tracker => tracker.entity_id === this._entity)
        ?? trackers[0];
      const entity = selected?.entity_id ?? "";
      if (entity !== this._entity) this._setTracker(entity);
      this._select.value = this._entity;
    }
    const active = hass.states[this._entity];
    const landscape = active?.attributes?.display_options;
    const landscapeSignature = JSON.stringify([
      this._entity, landscape?.landscape_mode, landscape?.terrain_vegetation, landscape?.terrain_distance,
      landscape?.panel_count, landscape?.panel_layout, landscape?.structure_color_rgb,
    ]);
    if (landscapeSignature !== this._landscapeSignature) {
      this._landscapeSignature = landscapeSignature;
      this._setTracker(this._entity);
    }
    this._card.hass = hass;
  }

  _setTracker(entity) {
    this._entity = entity;
    const display = this._hass?.states[entity]?.attributes?.display_options;
    const color = display?.structure_color_rgb;
    const structureColor = Array.isArray(color) && color.length === 3
      && color.every(channel => Number.isInteger(channel) && channel >= 0 && channel <= 255)
      ? `#${color.map(channel => channel.toString(16).padStart(2, "0")).join("")}` : undefined;
    const count = Number(display?.panel_count);
    this._card.setConfig({
      entity, weather_picker: true,
      landscape_mode: display?.landscape_mode === "ign" ? "ign" : "simulated",
      terrain_vegetation: display?.terrain_vegetation !== "raw",
      terrain_distance: Number(display?.terrain_distance ?? .6),
      panel_count: Number.isInteger(count) && count >= 1 && count <= 9 ? count : null,
      panel_layout: ["horizontal", "vertical"].includes(display?.panel_layout) ? display.panel_layout : "",
      structure_color: structureColor,
    });
  }
}

if (!customElements.get("flore-solaris-card")) {
  customElements.define("flore-solaris-card", FloreSolarisCard);
  customElements.define("flore-solaris-measurement-editor", FloreSolarisMeasurementEditor);
  customElements.define("flore-solaris-card-editor", FloreSolarisCardEditor);
  customElements.define("flore-solaris-panel", FloreSolarisPanel);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: "flore-solaris-card",
    name: "Flore Solaris 3D",
    description: "Affiche le traqueur solaire, le soleil et les fins de course.",
    preview: false,
    getEntitySuggestion: (hass, entity) => {
      if (!isTracker(hass.states[entity])) return null;
      return { config: { type: "custom:flore-solaris-card", entity } };
    },
  });
}
