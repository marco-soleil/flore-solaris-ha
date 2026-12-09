import {
  appendElement, DISPLAY_LABELS, measurementName, measurementValue, POSITION_LABELS, readMeasurementLayout,
} from "./card-measurements.js";

const PAGE_SIZE = 60;
const collator = new Intl.Collator("fr", { sensitivity: "base", numeric: true });
const searchTerm = text => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
const shortDisplay = { landscape: "Vignette", row: "Bandeau en ligne", column: "Bandeau en colonne" };

const template = document.createElement("template");
template.innerHTML = `
<style>
  :host {
    display: block; color: var(--primary-text-color);
    --surface: light-dark(#f8faf9, #1b2425);
    --inset: light-dark(#f0f5f3, #172424);
    --group: light-dark(#e4eeea, #263638);
    --accent: light-dark(#285e50, #bce3d3);
    --line: light-dark(#a6bcb5, #45605b);
    --source: light-dark(#375d86, #b5c9e6);
    --quiet: var(--secondary-text-color);
  }
  [hidden] { display: none !important; }
  button, select, input { box-sizing: border-box; font: inherit; color: inherit; }
  button {
    border: 1px solid var(--line); background: var(--surface); padding: 6px 10px;
    min-height: 36px; border-radius: 7px; cursor: pointer;
  }
  input, select {
    border: 1px solid var(--line); border-radius: 6px; min-height: 40px;
    padding: 6px 8px; background: var(--surface); width: 100%; min-width: 0;
  }
  button:focus-visible, input:focus-visible, select:focus-visible, summary:focus-visible {
    outline: 2px solid var(--accent); outline-offset: -2px;
  }
  header { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; justify-content: space-between; margin: 0 0 10px; }
  h3 { margin: 0; font-size: 16px; }
  .add { background: var(--accent); color: light-dark(#fff, #17352b); border-color: var(--accent); font-weight: 650; }
  .selection, .results { display: grid; gap: 8px; }
  .library label, .settings label { display: grid; font-size: 13px; font-weight: 650; gap: 5px; }
  .results { max-height: 360px; overflow: auto; margin: 10px 0; scrollbar-width: thin; }
  .group, .measure { min-width: 0; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; background: var(--surface); }
  .group h4 { margin: 0; padding: 7px 9px; background: var(--group); font-size: 13px; }
  .group h4 .source { margin-left: 7px; }
  .source { color: var(--source); font-weight: 500; font-size: 12px; }
  .candidate, .measure > summary {
    display: grid; grid-template-columns: minmax(0, 1fr) auto 12px; align-items: center; gap: 7px;
    width: 100%; padding: 7px 9px; text-align: left;
  }
  .candidate { border: 0; border-radius: 0; min-height: 40px; font-weight: 600; }
  .candidate + .candidate { border-top: 1px solid var(--line); }
  .candidate:disabled { cursor: default; }
  .candidate:hover:not(:disabled), .measure > summary:hover, .measure[open] > summary { background: var(--group); }
  .candidate span, .measure strong { overflow-wrap: anywhere; }
  .candidate-mark { color: var(--accent); font-size: 16px; text-align: center; }
  .reading {
    padding: 2px 6px; border-radius: 5px; max-width: 13ch; align-self: start;
    color: light-dark(#1d5e49, #bcebd7); background: light-dark(#e0efe8, #223b35);
    font-size: 12px; font-weight: 650; font-variant-numeric: tabular-nums; overflow-wrap: anywhere;
  }
  .reading[data-kind="text"] { color: light-dark(#304f64, #d3dee6); background: light-dark(#e6edf2, #303c42); }
  .measure > summary { box-sizing: border-box; list-style: none; cursor: pointer; }
  .measure > summary::-webkit-details-marker { display: none; }
  .measure > summary::after {
    content: ""; grid-column: 3; grid-row: 1; width: 6px; height: 6px;
    border-right: 1.5px solid var(--accent); border-bottom: 1.5px solid var(--accent); transform: rotate(45deg);
  }
  .measure[open] > summary::after { transform: rotate(225deg); }
  .measure strong { display: block; font-size: 14px; }
  .location { grid-column: 1 / -1; grid-row: 2; font-size: 12px; color: var(--quiet); }
  .settings { display: grid; gap: 9px; padding: 9px; background: var(--inset); border-top: 1px solid var(--line); }
  .remove {
    justify-self: start; font-size: 12px; padding: 4px 8px;
    color: light-dark(#982e22, #f3b9ab);
  }
  .position summary { font-size: 13px; cursor: pointer; color: var(--accent); }
  .grid {
    display: grid; width: min(153px, 100%); grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px;
    border: 1px solid var(--line); border-radius: 8px; padding: 4px; margin-top: 6px;
  }
  .grid button { display: grid; place-items: center; min-height: 32px; border-radius: 4px; }
  .grid button::before { content: ""; border: 1px solid currentColor; border-radius: 50%; width: 6px; height: 6px; }
  .grid button[aria-pressed="true"] { background: var(--accent); color: light-dark(#fff, #17352b); }
  .grid button[aria-pressed="true"]::before { background: currentColor; }
  .empty { color: var(--quiet); margin: 4px 0; }
</style>
<header>
  <h3>Mesures affichées</h3>
  <button type="button" class="add">+ Ajouter une mesure</button>
  <button type="button" class="back" hidden>Retour</button>
</header>
<div class="library" hidden>
  <label>Rechercher un nom ou un appareil
    <input type="search" placeholder="Batterie, Shelly, production…">
  </label>
  <div class="results"></div>
  <button class="more" type="button" hidden>Afficher plus</button>
</div>
<div class="selection"></div>
`;

export class FloreSolarisMeasurementEditor extends HTMLElement {
  constructor() {
    super();
    const root = this.attachShadow({ mode: "open" });
    root.append(template.content.cloneNode(true));
    this._heading = root.querySelector("h3");
    this._add = root.querySelector(".add");
    this._back = root.querySelector(".back");
    this._library = root.querySelector(".library");
    this._search = root.querySelector("input");
    this._results = root.querySelector(".results");
    this._more = root.querySelector(".more");
    this._selection = root.querySelector(".selection");
    this._add.addEventListener("click", () => this._showLibrary(true));
    this._back.addEventListener("click", () => this._showLibrary(false));
    this._search.addEventListener("input", () => {
      this._limit = PAGE_SIZE;
      this._renderLibrary();
    });
    this._more.addEventListener("click", () => {
      this._limit += PAGE_SIZE;
      this._renderLibrary();
    });
  }

  setConfig(config) {
    const layout = readMeasurementLayout(config);
    const signature = JSON.stringify(layout);
    if (signature === this._signature) return;
    this._layout = layout;
    this._signature = signature;
    this._renderSelection();
    if (!this._library.hidden) this._renderLibrary();
  }

  set hass(hass) {
    const previous = this._hass;
    this._hass = hass;
    const registryChanged = !previous || previous.entities !== hass.entities || previous.devices !== hass.devices;
    if (registryChanged && this._layout) {
      this._renderSelection(this._openMeasure());
      if (!this._library.hidden) this._renderLibrary();
    }
    this._updateReadings();
  }

  _source(entity) {
    const entry = this._hass?.entities?.[entity];
    const device = this._hass?.devices?.[entry?.device_id];
    const name = device?.name_by_user || device?.name;
    const platform = entry?.platform === "mqtt" ? "MQTT" : entry?.platform;
    return {
      id: name ? entry.device_id : platform || "",
      name: name || (platform ? "Entités sans appareil" : "Home Assistant"),
      platform,
    };
  }

  _updateReadings() {
    for (const node of this.shadowRoot.querySelectorAll(".reading")) {
      const entity = node.dataset.entity;
      const state = this._hass?.states[entity];
      if (node._initialized && node._state === state && node._locale === this._hass?.locale) continue;
      node._initialized = true;
      node._state = state;
      node._locale = this._hass?.locale;
      const label = measurementValue(this._hass, entity);
      node.textContent = label;
      node.dataset.kind = typeof state?.attributes.unit_of_measurement === "string" || /^[+-]?\d/.test(state?.state ?? "")
        ? "number" : "text";
    }
  }

  _addReading(parent, entity) {
    appendElement(parent, "span", { className: "reading" }).dataset.entity = entity;
  }

  _showLibrary(open, { focus = true } = {}) {
    this._heading.textContent = open ? "Ajouter une mesure" : "Mesures affichées";
    this._add.hidden = this._selection.hidden = open;
    this._back.hidden = this._library.hidden = !open;
    if (open) {
      this._search.value = "";
      this._limit = PAGE_SIZE;
      this._renderLibrary();
      if (focus) this._search.focus();
    } else if (focus) {
      this._add.focus();
    }
  }

  _renderLibrary() {
    this._results.replaceChildren();
    const states = this._hass?.states ?? {};
    const term = searchTerm(this._search.value.trim());
    const candidates = Object.keys(states).map(entity => ({
      entity,
      name: measurementName(this._hass, entity),
      source: this._source(entity),
    })).filter(({ entity, name, source }) => (
      !term || searchTerm(`${name} ${source.name} ${source.platform ?? ""} ${entity}`).includes(term)
    ));
    candidates.sort((a, b) => collator.compare(a.source.name, b.source.name)
      || collator.compare(a.name, b.name) || collator.compare(a.entity, b.entity));
    const selected = new Set(this._layout.items.map(item => item.entity));
    const groups = new Map();
    for (const { entity, name, source } of candidates.slice(0, this._limit)) {
      if (!groups.has(source.id)) {
        const group = appendElement(this._results, "section", { className: "group" });
        const heading = appendElement(group, "h4", { text: source.name });
        if (source.platform) appendElement(heading, "span", { className: "source", text: source.platform });
        groups.set(source.id, group);
      }
      const option = appendElement(groups.get(source.id), "button", { className: "candidate" });
      option.type = "button";
      option.dataset.entity = entity;
      option.disabled = selected.has(entity);
      if (option.disabled) option.setAttribute("aria-label", `${name} · déjà affichée`);
      appendElement(option, "span", { text: name });
      this._addReading(option, entity);
      const mark = appendElement(option, "span", { className: "candidate-mark", text: option.disabled ? "✓" : "+" });
      mark.setAttribute("aria-hidden", "true");
      option.addEventListener("click", () => {
        this._layout.items.push({ entity, display: "row", position: "middle-left" });
        this._showLibrary(false, { focus: false });
        this._renderSelection(entity);
        this._selection.querySelector("details[open] select").focus();
        this._emit();
      });
    }
    if (!candidates.length) appendElement(this._results, "p", { className: "empty", text: "Aucune mesure trouvée." });
    this._more.hidden = candidates.length <= this._limit;
    this._updateReadings();
  }

  _openMeasure() {
    return this._selection.querySelector("details.measure[open]")?.dataset.entity;
  }

  _renderSelection(open = this._openMeasure()) {
    this._selection.replaceChildren();
    this._positionUpdates = [];
    if (!this._layout.items.length) {
      appendElement(this._selection, "p", { className: "empty", text: "Aucune mesure ajoutée à cette carte." });
    }
    for (const item of this._layout.items) this._renderMeasure(item, item.entity === open);
    this._updateReadings();
  }

  _renderMeasure(item, open) {
    const name = measurementName(this._hass, item.entity);
    const source = this._source(item.entity);
    const details = appendElement(this._selection, "details", { className: "measure" });
    details.name = "flore-solaris-measure";
    details.dataset.entity = item.entity;
    details.open = open;
    const summary = appendElement(details, "summary");
    const title = appendElement(summary, "span");
    appendElement(title, "strong", { text: name });
    appendElement(title, "small", { className: "source", text: [source.name, source.platform].filter(Boolean).join(" · ") });
    this._addReading(summary, item.entity);
    const location = appendElement(summary, "small", { className: "location" });

    const settings = appendElement(details, "div", { className: "settings" });
    const display = this._addSelect(settings, "Affichage", Object.entries(DISPLAY_LABELS), item.display);
    display.addEventListener("change", () => {
      const previousPosition = coordinate.position;
      item.display = display.value;
      if (item.display === "landscape") {
        this._assignTile(item, this._layout.tiles[0]?.id, previousPosition);
      } else {
        item.position = previousPosition ?? "middle-left";
        delete item.vignette;
        this._pruneTiles();
      }
      this._renderSelection(item.entity);
      this._selection.querySelector("details[open] .settings select").focus();
      this._emit();
    });

    const tile = this._layout.tiles.find(tile => tile.id === item.vignette);
    const coordinate = tile ?? item;
    if (tile) this._renderTilePicker(settings, item);
    this._renderPositionPicker(settings, coordinate, location, shortDisplay[item.display], Boolean(tile));

    const remove = appendElement(settings, "button", { className: "remove", text: "Retirer de la carte" });
    remove.type = "button";
    remove.setAttribute("aria-label", `Retirer ${name}`);
    remove.addEventListener("click", () => {
      this._layout.items = this._layout.items.filter(other => other !== item);
      this._pruneTiles();
      this._renderSelection(null);
      this._add.focus();
      this._emit();
    });
  }

  _addSelect(settings, label, options, value) {
    const field = appendElement(settings, "label", { text: label });
    const select = appendElement(field, "select");
    for (const [id, name] of options) select.add(new Option(name, id));
    select.value = value;
    return select;
  }

  _renderTilePicker(settings, item) {
    const options = this._layout.tiles.map(tile => {
      const members = this._layout.items.filter(member => member.vignette === tile.id);
      const first = measurementName(this._hass, members[0].entity);
      const extra = members.length - 1;
      const suffix = extra ? ` + ${extra} ${extra === 1 ? "mesure" : "mesures"}` : "";
      return [tile.id, `Existante · ${first}${suffix}`];
    });
    options.push(["", "Nouvelle vignette"]);
    const select = this._addSelect(settings, "Vignette", options, item.vignette);
    select.dataset.vignette = "";
    select.addEventListener("change", () => {
      this._assignTile(item, select.value);
      this._renderSelection(item.entity);
      this._selection.querySelector("details[open] select[data-vignette]").focus();
      this._emit();
    });
  }

  _assignTile(item, id, desired = "top-left") {
    if (!id) {
      let number = this._layout.tiles.length + 1;
      while (this._layout.tiles.some(tile => tile.id === `vignette-${number}`)) number += 1;
      id = `vignette-${number}`;
      const occupied = new Set(this._layout.tiles.map(tile => tile.position));
      const position = occupied.has(desired)
        ? Object.keys(POSITION_LABELS).find(slot => !occupied.has(slot)) ?? desired
        : desired;
      this._layout.tiles.push({ id, position });
    }
    item.vignette = id;
    delete item.position;
    this._pruneTiles();
  }

  _pruneTiles() {
    const used = new Set(this._layout.items.map(item => item.vignette));
    this._layout.tiles = this._layout.tiles.filter(tile => used.has(tile.id));
  }

  _renderPositionPicker(settings, coordinate, location, display, isTile) {
    const picker = appendElement(settings, "details", { className: "position" });
    const summary = appendElement(picker, "summary");
    const grid = appendElement(picker, "div", { className: "grid" });
    grid.setAttribute("role", "group");
    grid.setAttribute("aria-label", isTile ? "Position de la vignette" : "Position de la mesure");
    for (const [slot, label] of Object.entries(POSITION_LABELS)) {
      const key = appendElement(grid, "button");
      key.type = "button";
      key.title = label;
      key.setAttribute("aria-label", label);
      key.dataset.slot = slot;
      key.addEventListener("click", () => {
        coordinate.position = slot;
        this._positionUpdates.forEach(update => update());
        this._emit();
      });
    }
    const update = () => {
      const label = POSITION_LABELS[coordinate.position];
      location.textContent = `${display} · ${label}`;
      summary.textContent = `${isTile ? "Position de la vignette" : "Position"} · ${label}`;
      for (const button of grid.children) button.setAttribute("aria-pressed", String(button.dataset.slot === coordinate.position));
    };
    this._positionUpdates.push(update);
    update();
  }

  _emit() {
    this._signature = JSON.stringify(this._layout);
    this.dispatchEvent(new CustomEvent("measurements-changed", {
      detail: {
        measurements: structuredClone(this._layout.items),
        vignettes: structuredClone(this._layout.tiles),
      },
    }));
  }
}
