export const DISPLAY_LABELS = {
  landscape: "Vignette dans le paysage",
  row: "En ligne dans le bandeau",
  column: "En colonne dans le bandeau",
};

export const POSITION_LABELS = {
  "top-left": "En haut à gauche",
  "top-center": "En haut au centre",
  "top-right": "En haut à droite",
  "middle-left": "Au milieu à gauche",
  "middle-center": "Au centre",
  "middle-right": "Au milieu à droite",
  "bottom-left": "En bas à gauche",
  "bottom-center": "En bas au centre",
  "bottom-right": "En bas à droite",
};

export function appendElement(parent, tag, { className, text } = {}) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  parent.append(element);
  return element;
}

export const positionGridStyles = `
  .position-grid {
    display: grid; width: min(153px, 100%); grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px;
    border: 1px solid var(--line); border-radius: 8px; padding: 4px; margin-top: 6px;
  }
  .position-grid button { display: grid; place-items: center; min-height: 32px; border-radius: 4px; }
  .position-grid button::before { content: ""; border: 1px solid currentColor; border-radius: 50%; width: 6px; height: 6px; }
  .position-grid button[aria-pressed="true"] { background: var(--position-active, #285e50); color: var(--position-ink, #fff); }
  .position-grid button[aria-pressed="true"]::before { background: currentColor; }
`;

export function addPositionGrid(parent, label, onSelect) {
  const grid = appendElement(parent, "div", { className: "grid position-grid" });
  grid.setAttribute("role", "group");
  grid.setAttribute("aria-label", label);
  for (const [slot, name] of Object.entries(POSITION_LABELS)) {
    const button = appendElement(grid, "button");
    button.type = "button";
    button.title = name;
    button.setAttribute("aria-label", name);
    button.dataset.slot = slot;
    button.addEventListener("click", () => onSelect(slot));
  }
  return position => {
    for (const button of grid.children) button.setAttribute("aria-pressed", String(button.dataset.slot === position));
  };
}

export function readMeasurementLayout(config) {
  const vignettes = new Map();
  for (const tile of Array.isArray(config.vignettes) ? config.vignettes : []) {
    if (typeof tile?.id === "string" && tile.id && !vignettes.has(tile.id)) {
      vignettes.set(tile.id, { id: tile.id, position: measurementPosition(tile, "top-left") });
    }
  }

  const measurements = new Map();
  for (const item of Array.isArray(config.measurements) ? config.measurements : []) {
    const entity = item?.entity;
    if (typeof entity !== "string" || !entity || measurements.has(entity)) continue;
    if (item.display === "landscape" && vignettes.has(item.vignette)) {
      measurements.set(entity, { entity, display: "landscape", vignette: item.vignette });
    } else {
      const display = item.display === "column" ? "column" : "row";
      measurements.set(entity, { entity, display, position: measurementPosition(item) });
    }
  }
  const used = new Set([...measurements.values()].map(item => item.vignette));
  return {
    items: [...measurements.values()],
    tiles: [...vignettes.values()].filter(tile => used.has(tile.id)),
  };
}

function measurementPosition(item, fallback = "middle-left") {
  return Object.hasOwn(POSITION_LABELS, item.position) ? item.position : fallback;
}

export function measurementName(hass, entity) {
  const entry = hass?.entities?.[entity];
  const name = entry?.name || hass?.states[entity]?.attributes.friendly_name || entity;
  const device = hass?.devices?.[entry?.device_id];
  const prefix = [device?.name_by_user, device?.name].find(label => label && name.startsWith(`${label} `));
  return prefix ? name.slice(prefix.length + 1) : name;
}

export function measurementValue(hass, entity) {
  const state = hass?.states[entity];
  if (!state) return "Indisponible";
  if (typeof hass.formatEntityState === "function") return hass.formatEntityState(state);
  if (state.state === "unavailable") return "Indisponible";
  if (state.state === "unknown") return "Inconnu";
  return [state.state, state.attributes.unit_of_measurement].filter(Boolean).join(" ");
}

export const measurementStyles = `
  .stage:has(.custom-landscape:not([hidden])) { min-height: 275px; }
  .stage:has(.custom-landscape:not([hidden])):not([data-wind]):not([data-energy]) .tracker-view { min-height: 275px; }
  .custom-landscape {
    position: absolute; inset: 10px 136px 62px 10px; display: grid; gap: 6px; pointer-events: none;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    grid-template-rows: fit-content(45%) minmax(0, 1fr) fit-content(45%);
  }
  .stage[data-no-position]:not([data-wind]):not([data-energy]) .custom-landscape { inset-inline-end: 10px; }
  .custom-slot { min-width: 0; }
  .custom-landscape .custom-slot {
    display: grid; gap: 5px; max-width: min(100%, 164px); max-height: 100%; overflow: auto;
    scrollbar-width: thin; pointer-events: auto;
  }
  .custom-landscape .custom-slot[data-slot^="top-"] { align-self: start; }
  .custom-landscape .custom-slot[data-slot^="middle-"] { align-self: center; }
  .custom-landscape .custom-slot[data-slot^="bottom-"] { align-self: end; }
  .custom-landscape .custom-slot[data-slot$="-left"] { justify-self: start; }
  .custom-landscape .custom-slot[data-slot$="-center"] { justify-self: center; }
  .custom-landscape .custom-slot[data-slot$="-right"] { justify-self: end; }
  .custom-vignette {
    background: var(--cartouche-background, #122126eb); color: #edf5f2; border: 1px solid #d5edf152;
    text-shadow: var(--cartouche-text-shadow, none);
    border-radius: 10px; padding: 6px 9px;
  }
  .custom-vignette .custom-reading { display: grid; line-height: 1.26; }
  .custom-vignette .custom-reading + .custom-reading { margin-top: 4px; padding-top: 4px; border-top: 1px solid #a9c5cc36; }
  .custom-reading { font-size: 13px; overflow-wrap: anywhere; min-width: 0; }
  .custom-reading span { font-size: 12px; color: var(--quiet); }
  .custom-reading strong, .custom-reading dd { font-weight: 650; font-variant-numeric: tabular-nums; }
  .custom-vignette .custom-reading span { color: #c3d0cc; }
  .custom-band {
    display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px;
    border-top: 1px solid var(--line); padding-block: 8px;
  }
  .custom-band[data-band="top"] { border-top: 0; border-bottom: 1px solid var(--line); margin-bottom: 8px; }
  .custom-band[data-band="bottom"] { margin-top: 8px; }
  .custom-line { display: flex; flex-wrap: wrap; align-items: baseline; gap: 5px 12px; }
  .custom-band [data-slot$="-center"] .custom-line { justify-content: center; }
  .custom-band [data-slot$="-right"] .custom-line { justify-content: flex-end; }
  .custom-line .custom-reading { display: flex; align-items: baseline; flex-wrap: wrap; column-gap: 5px; }
  .custom-stack { display: grid; gap: 4px; margin: 0; }
  .custom-line + .custom-stack { margin-top: 6px; }
  .custom-stack .custom-reading { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 1px 8px; }
  .custom-stack dt { color: var(--quiet); }
  .custom-stack dd { margin: 0; text-align: end; }
  @container (max-width: 550px) {
    .custom-landscape { inset-inline-end: 110px; gap: 4px; }
    .custom-vignette { padding: 4px 5px; }
    .custom-vignette .custom-reading { font-size: 12px; }
  }
  @container (max-width: 350px) {
    .custom-band { gap: 5px; }
    .custom-reading { font-size: 12px; }
  }
`;

export class CardMeasurements {
  constructor(root) {
    this._landscape = root.querySelector(".custom-landscape");
    this._band = Object.fromEntries([...root.querySelectorAll(".custom-band")].map(node => [node.dataset.band, node]));
    this._surfaces = [this._landscape, ...Object.values(this._band)];
    this._nodes = new Map();
  }

  setConfig(config) {
    const { items, tiles } = readMeasurementLayout(config);
    this._nodes.clear();
    this._surfaces.forEach(surface => surface.replaceChildren());
    for (const [index, slot] of Object.keys(POSITION_LABELS).entries()) {
      const column = index % 3 + 1;
      const placed = tiles.filter(tile => tile.position === slot);
      if (placed.length) {
        const cell = this._addSlot(this._landscape, slot, column);
        cell.style.gridRow = Math.floor(index / 3) + 1;
        for (const tile of placed) {
          const vignette = appendElement(cell, "div", { className: "custom-vignette" });
          for (const item of items.filter(item => item.vignette === tile.id)) this._addReading(vignette, item);
        }
      }

      const rows = items.filter(item => item.position === slot);
      if (!rows.length) continue;
      const [level] = slot.split("-");
      const cell = this._addSlot(this._band[level], slot, column);
      for (const [display, tag, className] of [["row", "div", "custom-line"], ["column", "dl", "custom-stack"]]) {
        const measures = rows.filter(item => item.display === display);
        if (!measures.length) continue;
        const group = appendElement(cell, tag, { className });
        for (const item of measures) this._addReading(group, item);
      }
    }
    for (const surface of this._surfaces) surface.hidden = !surface.childElementCount;
  }

  _addSlot(target, slot, column) {
    const node = appendElement(target, "div", { className: "custom-slot" });
    node.dataset.slot = slot;
    node.style.gridColumn = column;
    return node;
  }

  _addReading(target, { entity, display }) {
    const node = appendElement(target, "div", { className: "custom-reading" });
    node.dataset.entity = entity;
    const label = appendElement(node, display === "column" ? "dt" : "span");
    const value = appendElement(node, display === "column" ? "dd" : "strong");
    this._nodes.set(entity, { label, value });
  }

  update(hass) {
    for (const [entity, reading] of this._nodes) {
      const state = hass.states[entity];
      const registry = hass.entities?.[entity];
      if (reading.initialized && reading.state === state && reading.registry === registry && reading.locale === hass.locale) continue;
      reading.initialized = true;
      reading.state = state;
      reading.registry = registry;
      reading.locale = hass.locale;
      reading.label.textContent = measurementName(hass, entity);
      reading.label.title = state?.attributes.friendly_name || entity;
      reading.value.textContent = measurementValue(hass, entity);
    }
  }
}
