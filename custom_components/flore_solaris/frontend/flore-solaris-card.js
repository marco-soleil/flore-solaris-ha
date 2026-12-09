import { createSolarScene } from "./scene.js";
import { entityName, normalizeWeather, resolveWeather, weatherEntities } from "./weather.js";
import { bearingLabel, createWindsock, WIND_UNITS } from "./windsock.js";
import { CardMeasurements, measurementName, measurementStyles } from "./card-measurements.js";
import { FloreSolarisMeasurementEditor } from "./measurement-editor.js";

const DIRECTIONS = { east: "Est", west: "Ouest", north: "Nord", south: "Sud" };
const TYPES = {
  separate: "Deux axes séparés",
  combined: "Deux axes combinés",
  vertical: "Axe vertical",
  horizontal: "Axe horizontal",
};
const format = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 });
const windFormat = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 });
const displayAngle = value => Number.isFinite(value) ? `${format.format(value)}°` : "—";
const isTracker = state => state?.attributes?.flore_solaris === true;
const trackerStates = hass => Object.values(hass?.states ?? {}).filter(isTracker);
const configuredEntity = hass => Object.values(hass?.states ?? {}).find(isTracker)?.entity_id;
const shortHost = name => name.replace(/^Flore Solaris · /, "Traqueur · ");
const ANGLE_UNITS = new Set(["", "°", "deg", "degree", "degrees", "rad", "radian", "radians"]);
const UNITS = { temperature: "°C", humidity: "%", voltage: "V" };
const WIND_PREFERENCE = "flore-solaris:wind-unit";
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
  const options = [["", "Automatique"], ["none", "Désactivée"], ...entities.map(entity => [entity.entity_id, entityName(entity)])];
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
    --stage: light-dark(#dce7e3, #26352f);
    --selected: light-dark(#214b40, #c0e0d1);
    --selected-ink: light-dark(#fff, #1a3128);
    --alarm: light-dark(#88401b, #ffbd82);
    --alarm-bg: light-dark(#ffead9, #513629);
  }
  [hidden] { display: none !important; }
  ha-card { display: block; overflow: hidden; background: var(--surface); }
  header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 14px 18px; }
  .heading, .controls { display: flex; align-items: center; gap: 8px; }
  .controls { flex-wrap: wrap; }
  h2 { margin: 0; font-size: 22px; font-weight: 650; letter-spacing: -.025em; }
  .subtitle, .status { color: var(--quiet); font-size: 13px; }
  .subtitle { margin: 2px 0 0; }
  .status[data-level="alarm"] { color: var(--error-color, #b63229); }
  .status[data-level="safety"], .status[data-level="manual"] { color: var(--alarm); }
  .status[data-level="auto"] { color: light-dark(#23693e, #a3e6ba); }
  .status[data-level]:not([data-level=""]) { font-weight: 650; }
  .freshness { color: var(--alarm); background: var(--alarm-bg); padding: 3px 7px; border-radius: 5px;
    font-weight: 650; font-size: 12px; }
  .stage { position: relative; overflow: hidden; container-type: inline-size; border-block: 1px solid var(--line);
    background: radial-gradient(ellipse at 48% 23%, var(--surface), var(--stage) 85%); }
  .stage[data-night] { background: radial-gradient(ellipse at 48% 25%, #374857, #1c2834 85%); }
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
  .marker { position: absolute; display: flex; align-items: center; gap: 5px; transform: translate(-6px, -50%); }
  .marker::before { content: ""; width: 9px; height: 9px; border: 2px solid #fff3d4; border-radius: 50%; background: #e87735; box-shadow: 0 0 0 3px #f4a05256, 0 0 14px 4px #fa923b65; }
  .marker span { padding: 2px 5px; border-radius: 5px; background: var(--alarm-bg); color: var(--alarm); font-size: 12px; font-weight: 600; }
  .views { position: absolute; bottom: 10px; right: 10px; display: flex; gap: 3px; padding: 3px;
    border: 1px solid #d5edf152; border-radius: 10px; background: #122126eb; color: #e7f2ee; }
  button { min-height: 40px; padding: 4px 10px; border: 0; border-radius: 7px; background: transparent; color: inherit; font: inherit; cursor: pointer; }
  button[aria-pressed="true"] { background: var(--selected); color: var(--selected-ink); }
  .instruments { position: absolute; top: 10px; right: 10px; width: 116px; display: grid; gap: 7px; pointer-events: none; }
  .compass, .wind-screen, .energy-screen { border: 1px solid #d5edf152; border-radius: 12px;
    background: #122126eb; color: #e7f2ee; }
  .compass { display: grid; justify-items: center; gap: 5px; padding: 6px 8px; }
  .compass-dial { position: relative; width: 77px; aspect-ratio: 1; border: 1px solid #a9c5cc70;
    border-radius: 50%; background: radial-gradient(circle, transparent 57%, #a9c5cc27 58%, transparent 60%); }
  .compass-dial::before { content: ""; position: absolute; top: -4px; left: calc(50% - 3px);
    border: 3px solid transparent; border-top-color: #edf5f2; }
  .compass [data-bearing], .compass-sun { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); }
  .compass [data-bearing] { font-size: 10px; font-weight: 650; color: #b7c8c9; }
  .compass [data-bearing="0"] { color: #fff; }
  .compass-sun { width: 8px; height: 8px; border-radius: 50%; background: #ffba68; box-shadow: 0 0 0 2px #ffba6844; }
  .compass-tracker { position: absolute; left: calc(50% - 4px); bottom: 50%; width: 8px; height: 20px;
    background: #8de2bb; clip-path: polygon(50% 0, 100% 100%, 50% 82%, 0 100%); transform-origin: 50% 100%; }
  .compass-heading { font-size: 11px; font-weight: 650; font-variant-numeric: tabular-nums; }
  .compass-legend { display: flex; gap: 7px; color: #d3e2dd; font-size: 10px; }
  .compass-legend .pv { color: #8de2bb; }
  .compass-legend .sun { color: #ffba68; }
  .wind-screen, .energy-screen { padding: 5px 7px 7px; pointer-events: auto; }
  .wind-display { display: flex; align-items: center; justify-content: space-between; gap: 3px; }
  .wind-display h3 { margin: 0; font-size: 11px; color: #c9d4d0; font-weight: 600; }
  .wind-unit { display: inline-flex; gap: 3px; align-items: baseline; padding: 2px 3px; min-height: 24px;
    border: 1px solid transparent; white-space: nowrap; border-radius: 5px; font-variant-numeric: tabular-nums; font-weight: 650; }
  .wind-unit:hover, .wind-unit:focus-visible { background: #6a948d36; border-color: #a9c5cc70; }
  .windsock { display: block; width: 100%; height: auto; aspect-ratio: 216 / 132; }
  .wind-direction { display: flex; align-items: center; gap: 5px; font-size: 10px; white-space: nowrap; color: #d3ded9; }
  .wind-arrow { display: inline-block; font-size: 13px; line-height: 15px; color: #a9dec9; }
  .wind-peak { margin-top: 2px; color: #a0b3ad; font-size: 9px; font-variant-numeric: tabular-nums; }
  .energy-screen div + div { margin-top: 4px; padding-top: 4px; border-top: 1px solid #a9c5cc36; }
  .energy-screen span, .energy-screen p { display: block; color: #c9d4d0; font-size: 10px; }
  .energy-screen strong { display: block; font-size: 14px; font-variant-numeric: tabular-nums; }
  .energy-screen p { margin: 3px 0 0; color: #9fb3ab; font-size: 9px; }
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
    .energy-screen strong { font-size: 12px; }
    .stage[data-energy] .tracker-view { min-height: 390px; }
    .views { bottom: 7px; font-size: 12px; }
  }
  footer { padding: 12px 18px; }
  .measures { display: flex; flex-wrap: wrap; gap: 8px 12px; }
  .measure { flex: 0 1 78px; min-width: 0; color: var(--quiet); font-size: 12px; line-height: 1.35; }
  .measure-sun { flex-basis: 116px; }
  .measure strong {
    display: block; margin-top: 2px; color: var(--primary-text-color, #192825);
    min-height: 24px; font-variant-numeric: tabular-nums; font-weight: 600; overflow-wrap: anywhere;
  }
  .measure .wind-unit { margin: -4px 0 0 -4px; }
  .message { margin: 6px 0 0; font-size: 13px; overflow-wrap: anywhere; }
  .limits { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 6px; }
  .limits span { padding: 3px 7px; border-radius: 5px; color: var(--alarm); background: var(--alarm-bg); font-size: 12px; }
  .local-weather { border-top: 1px solid var(--line); margin-top: 12px; padding-top: 10px; }
  .weather-heading { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 12px; }
  .weather-heading p { margin: 0; color: var(--quiet); font-size: 13px; }
  .weather-heading strong { color: var(--primary-text-color); }
  .weather-picker { min-height: 36px; max-width: 100%; padding: 4px 8px; border: 1px solid var(--line);
    border-radius: 6px; background: var(--surface); color: inherit; font: inherit; font-size: 12px; }
  .fallback { margin: 14px; color: var(--quiet); }
  ${measurementStyles}
</style>
<ha-card>
  <header>
    <div class="heading"><slot name="menu"></slot><div><h2>Flore Solaris</h2><p class="subtitle"></p></div></div>
    <div class="controls"><slot name="tracker"></slot><span class="freshness" hidden></span><span class="status"></span></div>
  </header>
  <div class="stage">
    <canvas class="tracker-view" role="img" tabindex="0" aria-label="Traqueur solaire en 3D. Glisse ou utilise les flèches pour tourner la vue."></canvas>
    <p class="fallback" hidden>Affichage 3D indisponible sur ce navigateur.</p>
    <p class="position-hint" hidden>Choisis l’azimut et l’inclinaison du panneau dans l’éditeur de la carte.</p>
    <div class="markers" aria-hidden="true">
      <div class="marker" data-marker="east" hidden><span>Est</span></div>
      <div class="marker" data-marker="west" hidden><span>Ouest</span></div>
      <div class="marker" data-marker="north" hidden><span>Nord</span></div>
      <div class="marker" data-marker="south" hidden><span>Sud</span></div>
    </div>
    <aside class="instruments" aria-label="Instruments">
      <div class="compass" role="img" aria-label="Boussole relative à la vue. La flèche verte indique les panneaux et le point orange le soleil.">
        <div class="compass-dial" aria-hidden="true">
          <span data-bearing="0">N</span><span data-bearing="90">E</span>
          <span data-bearing="180">S</span><span data-bearing="270">O</span>
          <span class="compass-tracker"></span><span class="compass-sun" hidden></span>
        </div>
        <div class="compass-heading" aria-hidden="true"></div>
        <div class="compass-legend" aria-hidden="true"><span><b class="pv">▲</b> PV</span><span><b class="sun">●</b> Soleil</span></div>
      </div>
      <section class="wind-screen" aria-label="Manche à air" hidden>
        <div class="wind-display">
          <h3>Vent</h3>
          <button type="button" class="wind-unit" title="Changer d’unité de vitesse"></button>
        </div>
        <canvas class="windsock" width="216" height="132" role="img" aria-label="Manche à air · plein déploiement à 15 nœuds"></canvas>
        <div class="wind-direction" title="Direction du vent fournie par la météo Home Assistant">
          <span class="wind-arrow" aria-hidden="true">↑</span><span class="wind-bearing"></span>
        </div>
        <div class="wind-peak" hidden></div>
      </section>
      <section class="energy-screen" aria-label="Puissance et énergie" hidden>
        <div class="power-reading"><span>Puissance</span><strong class="power-value"></strong></div>
        <div class="energy-reading"><span class="energy-label">Énergie</span><strong class="energy-value"></strong></div>
        <p class="energy-source"></p>
      </section>
    </aside>
    <div class="custom-landscape" aria-label="Vignettes dans le paysage" hidden></div>
    <div class="views" role="group" aria-label="Angle de vue du traqueur">
      <button type="button" data-view="front" aria-pressed="true">Face panneaux</button>
      <button type="button" data-view="rear" aria-pressed="false">Dos panneaux</button>
    </div>
  </div>
  <footer>
    <div class="custom-band" data-band="top" aria-label="Haut du bandeau" hidden></div>
    <div class="measures">
      <span class="measure">Azimut <strong data-field="azimuth">—</strong></span>
      <span class="measure">Élévation <strong data-field="elevation">—</strong></span>
      <span class="measure measure-sun">Soleil <strong data-field="sun">—</strong></span>
      <span class="measure" data-optional="wind" hidden>Vent <strong><button type="button" class="wind-unit" title="Changer d’unité de vitesse" data-field="wind"></button></strong></span>
      <span class="measure" data-optional="temperature" hidden>Temp. <strong data-field="temperature"></strong></span>
      <span class="measure" data-optional="humidity" hidden>Humidité <strong data-field="humidity"></strong></span>
      <span class="measure" data-optional="voltage" hidden>Tension <strong data-field="voltage"></strong></span>
    </div>
    <div class="custom-band" data-band="middle" aria-label="Milieu du bandeau" hidden></div>
    <p class="message" aria-live="polite"></p>
    <div class="limits" aria-label="Butées actives" hidden></div>
    <section class="local-weather" aria-label="Météo locale" hidden>
      <div class="weather-heading">
        <p><strong>Météo locale :</strong> <span class="weather-summary"></span></p>
        <select class="weather-picker" aria-label="Source météo" hidden></select>
      </div>
    </section>
    <div class="custom-band" data-band="bottom" aria-label="Bas du bandeau" hidden></div>
  </footer>
</ha-card>`;

class FloreSolarisCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" }).append(template.content.cloneNode(true));
    this._measurements = new CardMeasurements(this.shadowRoot);
    this._stage = this.shadowRoot.querySelector(".stage");
    this._canvas = this.shadowRoot.querySelector(".tracker-view");
    this._windsockCanvas = this.shadowRoot.querySelector(".windsock");
    this._windButtons = [...this.shadowRoot.querySelectorAll(".wind-unit")];
    this._windUnit = 0;
    try {
      const storedUnit = localStorage.getItem(WIND_PREFERENCE);
      this._windUnit = Math.max(0, WIND_UNITS.findIndex(unit => unit.label === storedUnit));
    } catch { /* The unit still works during the current session. */ }
    this._windButtons.forEach(button => button.addEventListener("click", () => {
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
    this._measurements.setConfig(config);
    this._previousState = undefined;
    this._render(true);
  }

  set hass(hass) {
    this._hass = hass;
    this._render();
  }

  connectedCallback() {
    this._windsock = createWindsock(this._windsockCanvas);
    this._freshnessTimer = setInterval(() => this._renderFreshness(), 1000);
    this._render(true);
  }

  disconnectedCallback() {
    clearInterval(this._freshnessTimer);
    this._windsock?.dispose();
    this._windsock = null;
    this._scene?.dispose();
    this._scene = null;
    this._sceneType = null;
  }

  _startScene(driveType) {
    this._scene?.dispose();
    this._scene = null;
    this._sceneType = driveType;
    try {
      this._scene = createSolarScene(this._canvas, {
        markers: this._markers, compass: this.shadowRoot.querySelector(".compass"), views: this._views, driveType,
      });
    } catch (error) {
      console.error("Flore Solaris", error);
    }
    this._canvas.hidden = !this._scene;
    this.shadowRoot.querySelector(".views").hidden = !this._scene;
    this.shadowRoot.querySelector(".fallback").hidden = Boolean(this._scene);
  }

  _field(name, value) {
    this.shadowRoot.querySelector(`[data-field="${name}"]`).textContent = value;
  }

  _weatherChoice(entity) {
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
    root.querySelector(".local-weather").hidden = !source && !showPicker;
    root.querySelector(".weather-summary").textContent = source
      ? `${weather?.label ?? "Indisponible"} · ${entityName(source)}`
      : this._weatherPicker.value === "none" ? "Désactivée" : "Choisis la source météo du site.";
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

  _renderWindValues() {
    const { label, factor } = WIND_UNITS[this._windUnit];
    const wind = this._wind ?? {};
    const formatSpeed = value => `${windFormat.format(value * factor)} ${label}`;
    for (const button of this._windButtons) {
      const speed = button.dataset.field ? wind.local : wind.speed;
      const value = Number.isFinite(speed) ? formatSpeed(speed) : "—";
      button.textContent = value;
      button.disabled = !Number.isFinite(speed);
      button.setAttribute("aria-label", `Vent ${value}. Changer d’unité`);
    }
    const peak = this.shadowRoot.querySelector(".wind-peak");
    peak.hidden = !Number.isFinite(wind.peak);
    if (!peak.hidden) peak.textContent = `Max. jour ${formatSpeed(wind.peak)}`;
  }

  _renderInstruments(attributes, weather) {
    const root = this.shadowRoot;
    const local = Number.isFinite(attributes?.wind) && attributes.wind >= 0 ? attributes.wind : null;
    const speed = Number.isFinite(local) ? local : weather?.windKmh;
    const bearing = weather?.windBearing;
    const hasWind = Number.isFinite(speed) || Number.isFinite(bearing);
    this._wind = { local, speed, peak: attributes?.wind_peak };
    root.querySelector(".wind-screen").hidden = !hasWind;
    this._stage.toggleAttribute("data-wind", hasWind);
    root.querySelector(".wind-display h3").textContent = !Number.isFinite(local) && Number.isFinite(speed) ? "Vent HA" : "Vent";
    root.querySelector('[data-optional="wind"]').hidden = !Number.isFinite(local) && !attributes?.wind_source;
    this._windsockCanvas.hidden = !Number.isFinite(speed);
    this._windsock?.setSpeed(Number.isFinite(speed) ? speed : null);
    root.querySelector(".wind-direction").hidden = !Number.isFinite(bearing);
    if (Number.isFinite(bearing)) {
      root.querySelector(".wind-bearing").textContent = bearingLabel(bearing);
      root.querySelector(".wind-arrow").style.transform = `rotate(${bearing + 180}deg)`;
    }
    this._renderWindValues();

    const energy = attributes?.energy;
    root.querySelector(".energy-screen").hidden = !energy;
    this._stage.toggleAttribute("data-energy", Boolean(energy));
    if (energy) {
      root.querySelector(".power-reading").hidden = !Number.isFinite(energy.power);
      root.querySelector(".energy-reading").hidden = !Number.isFinite(energy.energy);
      root.querySelector(".power-value").textContent = measurement(energy.power, "W");
      root.querySelector(".energy-value").textContent = measurement(energy.energy, "kWh");
      root.querySelector(".energy-label").textContent = energy.daily ? "Énergie du jour" : "Énergie";
      root.querySelector(".energy-source").textContent = energy.channel ? `JSY · canal ${energy.channel}` : "Capteurs HA";
    }
  }

  _render(force = false) {
    if (!this._config || !this._hass) return;
    this._measurements.update(this._hass);
    const entity = this._config.entity || configuredEntity(this._hass);
    const state = entity ? this._hass.states[entity] : undefined;
    const basis = state?.attributes;
    const positionConfig = basis?.position_from_card ? this._config.panel_position : undefined;
    const azimuthState = this._hass.states[positionConfig?.azimuth];
    const elevationState = this._hass.states[positionConfig?.elevation];
    const connected = this._hass.connected !== false;
    const { latitude, longitude } = this._hass.config ?? {};
    const sources = weatherEntities(this._hass);
    const choice = this._weatherChoice(entity);
    const source = resolveWeather(this._hass, choice, sources);
    const showPicker = this._config.weather_picker && (sources.length > 1 || (sources.length > 0 && Boolean(choice)));
    this._weatherPicker.hidden = !showPicker;
    if (showPicker) updateOptions(this._weatherPicker, weatherOptions(sources, choice), choice);
    const poseChanged = force || !this._hasRendered || state !== this._previousState
      || azimuthState !== this._azimuthState || elevationState !== this._elevationState
      || connected !== this._connected || latitude !== this._latitude || longitude !== this._longitude;
    const weatherChanged = force || source !== this._previousWeather || showPicker !== this._showWeatherPicker;
    if (!poseChanged && !weatherChanged) return;
    this._hasRendered = true;
    this._previousState = state;
    this._azimuthState = azimuthState;
    this._elevationState = elevationState;
    this._connected = connected;
    this._previousWeather = source;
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
        manualPositionValid = azimuth !== null && elevation !== null && Math.abs(elevation) <= 90;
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
    const title = attributes?.friendly_name ? shortHost(attributes.friendly_name) : "Traqueur solaire";
    const type = TYPES[attributes?.tracking_type];
    root.querySelector(".subtitle").textContent = type ? `${title} · ${type}` : title;
    const driveType = attributes?.tracking_type === "combined" ? "combined" : "separate";
    const geometryChanged = this.isConnected && this._sceneType !== driveType;
    if (geometryChanged) this._startScene(driveType);
    const status = root.querySelector(".status");
    let level = "";
    if (available) {
      if (attributes.alarm) level = "alarm";
      else if (attributes.safety) level = "safety";
      else if (attributes.automatic === true) level = "auto";
      else if (attributes.automatic === false) level = "manual";
    }
    status.dataset.level = level;
    status.textContent = available
      ? [manualPositionValid && state.state === "unknown" ? "Suivi" : state.state,
        attributes.moving && level !== "alarm" && level !== "safety" ? "En mouvement" : ""].filter(Boolean).join(" · ")
      : Number.isFinite(this._lastLostReceipt) || basis?.position_from_card ? "" : "Indisponible";
    const reset = geometryChanged || this._stage.hasAttribute("data-offline") || this._shownEntity !== entity;
    this._stage.toggleAttribute("data-offline", !available);
    this._stage.toggleAttribute("data-no-position", !hasPosition);
    root.querySelector(".position-hint").hidden = !basis?.position_from_card || hasPosition;
    const message = available
      ? attributes.message || ""
      : Number.isFinite(this._lastLostReceipt) || basis?.position_from_card ? ""
        : entity ? "Le traqueur est indisponible." : "Ajoute un traqueur dans l’intégration Flore Solaris.";
    const messageElement = root.querySelector(".message");
    if (messageElement.textContent !== message) messageElement.textContent = message;
    this._field("azimuth", displayAngle(hasPosition ? attributes.tracker_azimuth : null));
    this._field("elevation", displayAngle(hasPosition ? attributes.tracker_elevation : null));

    const azimuth = hasPosition ? attributes.sun_azimuth : null;
    const elevation = hasPosition ? attributes.sun_elevation : null;
    const hasSun = Number.isFinite(azimuth) && Number.isFinite(elevation);
    this._stage.toggleAttribute("data-night", hasSun && elevation <= 0);
    this._field("sun", hasSun ? `${displayAngle(azimuth)} / ${displayAngle(elevation)}` : "—");

    for (const [field, unit] of Object.entries(UNITS)) {
      const value = available ? attributes[field] : null;
      root.querySelector(`[data-optional="${field}"]`).hidden = !Number.isFinite(value);
      this._field(field, measurement(value, unit));
    }
    const stopList = root.querySelector(".limits");
    const active = available ? Object.entries(attributes.endstops ?? {}).filter(
      ([direction, stop]) => DIRECTIONS[direction] && stop.active === true,
    ) : [];
    stopList.hidden = active.length === 0;
    stopList.replaceChildren(...active.map(([direction, stop]) => {
      const label = document.createElement("span");
      label.textContent = `Butée ${DIRECTIONS[direction]}${stop.mode === "hall" ? " · Hall actif" : ""}`;
      return label;
    }));
    const weather = normalizeWeather(source);
    this._renderWeather(source, weather, showPicker);
    this._renderInstruments(available || (connected && basis?.position_from_card) ? attributes : null, weather);
    if (weatherChanged || geometryChanged) this._scene?.setWeather(weather);
    if (hasPosition && (poseChanged || geometryChanged)) {
      this._scene?.setPose(available ? attributes : { ...attributes, endstops: {} }, { reset, latitude, longitude });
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
        select { width: 100%; min-width: 0; min-height: 40px; padding: 6px 8px;
          border: 1px solid var(--divider-color); border-radius: 6px; background: var(--card-background-color);
          color: var(--primary-text-color); font: inherit; }
        summary { cursor: pointer; color: var(--primary-color); padding-block: 4px; }
        .angles { display: grid; gap: 8px; margin-block: 6px; }
        .add-tracker { color: var(--primary-color); font-size: 13px; justify-self: start; }
        flore-solaris-measurement-editor { border-top: 1px solid var(--divider-color); padding-top: 12px; }
      </style>
      <div class="sources">
        <label>Traqueur<select class="tracker"></select></label>
        <a class="add-tracker" href="/config/integrations/integration/flore_solaris">Ajouter un traqueur par IP</a>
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
      </div>
      <flore-solaris-measurement-editor></flore-solaris-measurement-editor>`;
    const root = this.shadowRoot;
    this._select = root.querySelector(".tracker");
    this._weatherSelect = root.querySelector(".weather");
    this._position = root.querySelector(".panel-position");
    this._positionFields = [...root.querySelectorAll("[data-position]")];
    this._measurements = root.querySelector("flore-solaris-measurement-editor");
    this._select.addEventListener("change", () => this._change({ entity: this._select.value }));
    this._weatherSelect.addEventListener("change", () => this._change({ weather_entity: this._weatherSelect.value }));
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
      </style>
      <main>
        <flore-solaris-card>
          <ha-menu-button slot="menu"></ha-menu-button>
          <select slot="tracker" aria-label="Traqueur" hidden></select>
        </flore-solaris-card>
      </main>`;
    this._card = this.shadowRoot.querySelector("flore-solaris-card");
    this._select = this.shadowRoot.querySelector("select");
    this._entity = "";
    this._card.setConfig({ weather_picker: true });
    this._select.addEventListener("change", () => this._setTracker(this._select.value));
  }

  set hass(hass) {
    const trackers = trackerStates(hass);
    const options = trackers.map(tracker => [
      tracker.entity_id,
      tracker.attributes.friendly_name ?? tracker.entity_id,
    ]);
    const signature = JSON.stringify(options);
    if (signature !== this._signature) {
      this._signature = signature;
      this._select.replaceChildren(...options.map(([value, name]) => new Option(name, value)));
      this._select.hidden = options.length <= 1;
      if (!trackers.some(tracker => tracker.entity_id === this._entity)) {
        this._setTracker(trackers[0]?.entity_id ?? "");
      }
      this._select.value = this._entity;
    }
    this._card.hass = hass;
  }

  _setTracker(entity) {
    this._entity = entity;
    this._card.setConfig({ entity, weather_picker: true });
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
