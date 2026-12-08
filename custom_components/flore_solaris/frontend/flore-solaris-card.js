import { createSolarScene } from "./scene.js";
import { entityName, normalizeWeather, resolveWeather, weatherEntities } from "./weather.js";

const DIRECTIONS = { east: "Est", west: "Ouest", north: "Nord", south: "Sud" };
const TYPES = {
  separate: "Deux axes séparés",
  combined: "Deux axes combinés",
  vertical: "Axe vertical",
  horizontal: "Axe horizontal",
};
const format = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 });
const displayAngle = value => Number.isFinite(value) ? `${format.format(value)}°` : "—";
const isTracker = state => state?.attributes?.flore_solaris === true;
const trackerStates = hass => Object.values(hass?.states ?? {}).filter(isTracker);
const configuredEntity = hass => Object.values(hass?.states ?? {}).find(isTracker)?.entity_id;
const shortHost = name => name.replace(/^Flore Solaris · /, "Traqueur · ");
const UNITS = { wind: "km/h", temperature: "°C", humidity: "%", voltage: "V" };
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
  .status[data-level="safety"] { color: var(--alarm); }
  .stage { position: relative; overflow: hidden; border-block: 1px solid var(--line); background: radial-gradient(ellipse at 48% 23%, var(--surface), var(--stage) 85%); }
  .stage[data-night] { background: radial-gradient(ellipse at 48% 25%, #374857, #1c2834 85%); }
  canvas { display: block; width: 100%; aspect-ratio: 1.76; min-height: 225px; max-height: 510px; height: auto; touch-action: pan-y; cursor: grab; }
  canvas:active { cursor: grabbing; }
  .stage[data-offline] canvas { opacity: .48; }
  .stage[data-offline] .markers, .stage[data-offline] .compass { visibility: hidden; }
  .markers { position: absolute; inset: 0; pointer-events: none; }
  .marker { position: absolute; display: flex; align-items: center; gap: 5px; transform: translate(-6px, -50%); }
  .marker::before { content: ""; width: 9px; height: 9px; border: 2px solid #fff3d4; border-radius: 50%; background: #e87735; box-shadow: 0 0 0 3px #f4a05256, 0 0 14px 4px #fa923b65; }
  .marker span { padding: 2px 5px; border-radius: 5px; background: var(--alarm-bg); color: var(--alarm); font-size: 12px; font-weight: 600; }
  .views { position: absolute; bottom: 10px; right: 10px; display: flex; gap: 3px; padding: 3px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); }
  button { min-height: 40px; padding: 4px 10px; border: 0; border-radius: 7px; background: transparent; color: inherit; font: inherit; cursor: pointer; }
  button[aria-pressed="true"] { background: var(--selected); color: var(--selected-ink); }
  .compass { position: absolute; top: 10px; right: 10px; display: grid; justify-items: center;
    gap: 5px; padding: 6px 8px; border: 1px solid #d5edf152; border-radius: 12px;
    background: #122126eb; color: #e7f2ee; pointer-events: none; }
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
  @media (max-width: 550px) {
    .compass { top: 7px; right: 7px; gap: 3px; padding: 4px 5px; }
    .compass-dial { width: 59px; }
    .compass-tracker { height: 15px; }
    .views { bottom: 7px; right: 7px; }
  }
  footer { padding: 12px 18px; container-type: inline-size; }
  .measures {
    --metric-column: minmax(0, 1fr);
    --solar-column: minmax(0, 1.45fr);
    display: grid; grid-template-columns: repeat(2, var(--metric-column)); gap: 8px 12px;
  }
  @container (width < 196px) {
    .measures { grid-template-columns: var(--metric-column); }
  }
  @container (width < 345px) {
    .measure:has([data-field="sun"]) { grid-column: 1 / -1; }
  }
  @container (min-width: 345px) {
    .measures { grid-template-columns: repeat(2, var(--metric-column)) var(--solar-column); }
  }
  @container (min-width: 520px) {
    .measures { grid-template-columns: repeat(2, var(--metric-column)) var(--solar-column) var(--metric-column); }
  }
  @container (min-width: 790px) {
    .measures { grid-template-columns: repeat(2, var(--metric-column)) var(--solar-column) repeat(4, var(--metric-column)); }
  }
  .measure { min-width: 0; color: var(--quiet); font-size: 12px; line-height: 1.35; }
  .measure[hidden]:has(~ .measure:not([hidden])) { display: block !important; visibility: hidden; }
  .measure strong {
    display: block; margin-top: 2px; color: var(--primary-text-color, #192825);
    font-variant-numeric: tabular-nums; font-weight: 600; overflow-wrap: anywhere;
  }
  .message { margin: 6px 0 0; font-size: 13px; overflow-wrap: anywhere; }
  .limits { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 6px; }
  .limits span { padding: 3px 7px; border-radius: 5px; color: var(--alarm); background: var(--alarm-bg); font-size: 12px; }
  .local-weather { border-top: 1px solid var(--line); margin-top: 12px; padding-top: 10px; }
  .weather-heading { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 12px; }
  .weather-heading h3 { margin: 0; font-size: 14px; font-weight: 650; }
  .weather-heading p { margin: 2px 0 0; color: var(--quiet); font-size: 12px; }
  .weather-picker { min-height: 36px; max-width: 100%; padding: 4px 8px; border: 1px solid var(--line);
    border-radius: 6px; background: var(--surface); color: inherit; font: inherit; font-size: 12px; }
  .weather-values { width: 100%; table-layout: fixed; border-collapse: collapse; margin-top: 7px; font-size: 12px; }
  .weather-values th, .weather-values td { padding: 3px 8px 3px 0; text-align: left; overflow-wrap: anywhere; }
  .weather-values th { color: var(--quiet); font-weight: 500; }
  .weather-values td { font-variant-numeric: tabular-nums; font-weight: 600; }
  .weather-values thead th { border-bottom: 1px solid var(--line); }
  .fallback { margin: 14px; color: var(--quiet); }
</style>
<ha-card>
  <header>
    <div class="heading"><slot name="menu"></slot><div><h2>Flore Solaris</h2><p class="subtitle"></p></div></div>
    <div class="controls"><slot name="tracker"></slot><span class="status"></span></div>
  </header>
  <div class="stage">
    <canvas role="img" tabindex="0" aria-label="Traqueur solaire en 3D. Glisse ou utilise les flèches pour tourner la vue."></canvas>
    <p class="fallback" hidden>Affichage 3D indisponible sur ce navigateur.</p>
    <div class="markers" aria-hidden="true">
      <div class="marker" data-marker="east" hidden><span>Est</span></div>
      <div class="marker" data-marker="west" hidden><span>Ouest</span></div>
      <div class="marker" data-marker="north" hidden><span>Nord</span></div>
      <div class="marker" data-marker="south" hidden><span>Sud</span></div>
    </div>
    <div class="compass" role="img" aria-label="Boussole relative à la vue. La flèche verte indique les panneaux et le point orange le soleil.">
      <div class="compass-dial" aria-hidden="true">
        <span data-bearing="0">N</span><span data-bearing="90">E</span>
        <span data-bearing="180">S</span><span data-bearing="270">O</span>
        <span class="compass-tracker"></span><span class="compass-sun" hidden></span>
      </div>
      <div class="compass-heading" aria-hidden="true"></div>
      <div class="compass-legend" aria-hidden="true"><span><b class="pv">▲</b> PV</span><span><b class="sun">●</b> Soleil</span></div>
    </div>
    <div class="views" role="group" aria-label="Angle de vue du traqueur">
      <button type="button" data-view="front" aria-pressed="true">Face panneaux</button>
      <button type="button" data-view="rear" aria-pressed="false">Dos panneaux</button>
    </div>
  </div>
  <footer>
    <div class="measures">
      <span class="measure">Azimut <strong data-field="azimuth">—</strong></span>
      <span class="measure">Élévation <strong data-field="elevation">—</strong></span>
      <span class="measure">Soleil <strong data-field="sun">—</strong></span>
      <span class="measure" data-optional="wind" hidden>Vent <strong data-field="wind"></strong></span>
      <span class="measure" data-optional="temperature" hidden>Temp. <strong data-field="temperature"></strong></span>
      <span class="measure" data-optional="humidity" hidden>Humidité <strong data-field="humidity"></strong></span>
      <span class="measure" data-optional="voltage" hidden>Tension <strong data-field="voltage"></strong></span>
    </div>
    <p class="message" aria-live="polite"></p>
    <div class="limits" aria-label="Butées actives" hidden></div>
    <section class="local-weather" aria-label="Météo locale" hidden>
      <div class="weather-heading">
        <div><h3>Météo locale</h3><p class="weather-summary"></p></div>
        <select class="weather-picker" aria-label="Source météo" hidden></select>
      </div>
      <table class="weather-values" aria-label="Comparaison des mesures" hidden>
        <thead><tr><th scope="col">Mesure</th><th scope="col">Traqueur</th><th scope="col">Météo HA</th></tr></thead>
        <tbody>
          <tr data-weather-field="wind"><th scope="row">Vent</th><td></td><td></td></tr>
          <tr data-weather-field="temperature"><th scope="row">Température</th><td></td><td></td></tr>
          <tr data-weather-field="humidity"><th scope="row">Humidité</th><td></td><td></td></tr>
        </tbody>
      </table>
    </section>
  </footer>
</ha-card>`;

class FloreSolarisCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" }).append(template.content.cloneNode(true));
    this._stage = this.shadowRoot.querySelector(".stage");
    this._canvas = this.shadowRoot.querySelector("canvas");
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
    this._previousState = undefined;
    this._render(true);
  }

  set hass(hass) {
    this._hass = hass;
    this._render();
  }

  connectedCallback() {
    if (!this._scene) {
      try {
        this._scene = createSolarScene(this._canvas, {
          markers: this._markers, compass: this.shadowRoot.querySelector(".compass"), views: this._views,
        });
      } catch (error) {
        console.error("Flore Solaris", error);
      }
      this._canvas.hidden = !this._scene;
      this.shadowRoot.querySelector(".views").hidden = !this._scene;
      this.shadowRoot.querySelector(".fallback").hidden = Boolean(this._scene);
    }
    this._render(true);
  }

  disconnectedCallback() {
    this._scene?.dispose();
    this._scene = null;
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

  _renderWeather(source, weather, local, showPicker) {
    const root = this.shadowRoot;
    root.querySelector(".local-weather").hidden = !source && !showPicker;
    const summary = [];
    if (weather) {
      summary.push(weather.label);
      if (weather.cloudCoverage !== null) summary.push(`${format.format(weather.cloudCoverage)} % de nuages`);
    } else if (source) {
      summary.push("Indisponible");
    }
    if (source) summary.push(entityName(source));
    if (summary.length === 0 && showPicker && this._weatherPicker.value !== "none") {
      summary.push("Choisis la source météo du site.");
    }
    root.querySelector(".weather-summary").textContent = summary.join(" · ");

    const table = root.querySelector(".weather-values");
    let hasRows = false;
    for (const row of table.tBodies[0].rows) {
      const field = row.dataset.weatherField;
      const reference = weather?.measurements[field];
      row.hidden = !reference;
      if (!reference) continue;
      hasRows = true;
      row.cells[1].textContent = measurement(local?.[field], UNITS[field]);
      row.cells[2].textContent = measurement(reference.value, reference.unit);
    }
    table.hidden = !hasRows;
  }

  _render(force = false) {
    if (!this._config || !this._hass) return;
    const entity = this._config.entity || configuredEntity(this._hass);
    const state = entity ? this._hass.states[entity] : undefined;
    const { latitude, longitude } = this._hass.config ?? {};
    const sources = weatherEntities(this._hass);
    const choice = this._weatherChoice(entity);
    const source = resolveWeather(this._hass, choice, sources);
    const showPicker = this._config.weather_picker && (sources.length > 1 || (sources.length > 0 && Boolean(choice)));
    this._weatherPicker.hidden = !showPicker;
    if (showPicker) updateOptions(this._weatherPicker, weatherOptions(sources, choice), choice);
    const poseChanged = force || !this._hasRendered || state !== this._previousState
      || latitude !== this._latitude || longitude !== this._longitude;
    const weatherChanged = force || source !== this._previousWeather || showPicker !== this._showWeatherPicker;
    if (!poseChanged && !weatherChanged) return;
    this._hasRendered = true;
    this._previousState = state;
    this._previousWeather = source;
    this._showWeatherPicker = showPicker;
    this._latitude = latitude;
    this._longitude = longitude;
    const root = this.shadowRoot;
    const attributes = state?.attributes;
    const available = isTracker(state)
      && !["unknown", "unavailable"].includes(state.state)
      && Number.isFinite(attributes.tracker_azimuth) && Number.isFinite(attributes.tracker_elevation);
    const title = attributes?.friendly_name ? shortHost(attributes.friendly_name) : "Traqueur solaire";
    const type = TYPES[attributes?.tracking_type];
    root.querySelector(".subtitle").textContent = type ? `${title} · ${type}` : title;
    const status = root.querySelector(".status");
    status.dataset.level = available && attributes.alarm ? "alarm" : available && attributes.safety ? "safety" : "";
    status.textContent = available
      ? attributes.moving && !attributes.alarm && !attributes.safety ? "En mouvement" : state.state
      : "Indisponible";
    const reset = this._stage.hasAttribute("data-offline") || this._shownEntity !== entity;
    this._stage.toggleAttribute("data-offline", !available);
    const message = available
      ? attributes.message || ""
      : entity ? "Le traqueur est indisponible." : "Ajoute un traqueur dans l’intégration Flore Solaris.";
    const messageElement = root.querySelector(".message");
    if (messageElement.textContent !== message) messageElement.textContent = message;
    this._field("azimuth", displayAngle(available ? attributes.tracker_azimuth : null));
    this._field("elevation", displayAngle(available ? attributes.tracker_elevation : null));

    const azimuth = available ? attributes.sun_azimuth : null;
    const elevation = available ? attributes.sun_elevation : null;
    const hasSun = Number.isFinite(azimuth) && Number.isFinite(elevation);
    this._stage.toggleAttribute("data-night", hasSun && elevation <= 0);
    this._field("sun", hasSun ? `${displayAngle(azimuth)} / ${displayAngle(elevation)}` : "—");

    for (const [field, unit] of Object.entries(UNITS)) {
      const value = available ? attributes[field] : null;
      const windConfigured = available && field === "wind" && Boolean(attributes.wind_source);
      root.querySelector(`[data-optional="${field}"]`).hidden = !Number.isFinite(value) && !windConfigured;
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
    this._renderWeather(source, weather, available ? attributes : null, showPicker);
    if (weatherChanged) this._scene?.setWeather(weather);
    if (available && poseChanged) {
      this._scene?.setPose(attributes, { reset, latitude, longitude });
      this._shownEntity = entity;
    }
  }
}

class FloreSolarisCardEditor extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    const label = document.createElement("label");
    label.textContent = "Traqueur ";
    this._select = document.createElement("select");
    this._select.style.cssText = "min-height:44px;max-width:100%;margin:8px 0";
    label.append(this._select);
    const weatherLabel = document.createElement("label");
    weatherLabel.textContent = "Météo locale ";
    this._weatherSelect = document.createElement("select");
    this._weatherSelect.style.cssText = this._select.style.cssText;
    weatherLabel.append(this._weatherSelect);
    this.shadowRoot.innerHTML = "<style>label { display: block; }</style>";
    this.shadowRoot.append(label, weatherLabel);
    this._select.addEventListener("change", () => this._change({ entity: this._select.value }));
    this._weatherSelect.addEventListener("change", () => this._change({ weather_entity: this._weatherSelect.value }));
  }

  setConfig(config) { this._config = config; this._render(); }
  set hass(hass) { this._hass = hass; this._render(); }

  _change(updates) {
    this._config = { ...this._config, ...updates };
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
  customElements.define("flore-solaris-card-editor", FloreSolarisCardEditor);
  customElements.define("flore-solaris-panel", FloreSolarisPanel);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: "flore-solaris-card",
    name: "Flore Solaris",
    description: "Traqueur solaire en 3D, soleil, ombre et fins de course.",
    preview: false,
  });
}
