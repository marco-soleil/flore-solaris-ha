/* Replay the ESP's recorded positions, then HA Recorder history for older days. */

const MAX_GAP = 180;
const SPEEDS = [[60, "×1"], [600, "×2"], [3600, "×3"]];
const FIELDS = ["tracker_azimuth", "tracker_elevation", "sun_azimuth", "sun_elevation"];
const COLORS = { garage: "#e4cb4d", night: "#62758c", flat: "#4e9ce8", aligned: "#65bd87", offset: "#8d9fab", gap: "#888" };
const LABELS = { garage: "Garage", night: "Nuit", flat: "À plat", aligned: "Face au soleil", offset: "Attente alignement", gap: "Pas de relevé" };
const MESSAGE_COLORS = ["#ff9800", "#2196f3", "#ff9800", "#f44336", "#f44336"];
const RESTART_CODES = new Set([0, 17, 28]);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const rad = x => x * Math.PI / 180;
const degrees = x => x * 180 / Math.PI;
const escapeText = x => String(x ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const reading = value => value == null || value === "" ? null : Number.isFinite(Number(value)) ? Number(value) : null;

function savedMessage(message) {
  const suffix = /~(\d+)~([0-4])$/.exec(message);
  const code = suffix ? Number(suffix[1]) : null, level = suffix ? Number(suffix[2]) : 0;
  const [main, summary] = (suffix ? message.slice(0, suffix.index) : message).split("~", 2);
  const caret = main.indexOf("^");
  const extra = summary ? ` (${summary})` : "";
  const label = caret < 0 ? main + extra : `${main.slice(0, caret)}${extra}. ${main.slice(caret + 1)}`;
  return { label, code, level, color: MESSAGE_COLORS[level], restart: RESTART_CODES.has(code) };
}

function solarPosition(lat, lon, timestamp) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return [null, null];
  const jd = timestamp / 86400 + 2440587.5, T = (jd - 2451545) / 36525;
  const L0 = (280.46646 + T * 36000.76983) % 360, M = rad(357.52911 + T * 35999.05029);
  const e = 0.016708634 - 0.000042037 * T;
  const C = Math.sin(M) * (1.914602 - 0.004817 * T) + Math.sin(2 * M) * 0.019993 + Math.sin(3 * M) * 0.000289;
  const lam = rad(L0 + C - 0.00569 - 0.00478 * Math.sin(rad(125.04 - 1934.136 * T)));
  const eps = rad(23.439291 - 0.0130042 * T), dec = Math.asin(Math.sin(eps) * Math.sin(lam));
  const y = Math.tan(eps / 2) ** 2, l = rad(L0);
  const eqt = 4 * degrees(y * Math.sin(2 * l) - 2 * e * Math.sin(M) + 4 * e * y * Math.sin(M) * Math.cos(2 * l)
    - 0.5 * y * y * Math.sin(4 * l) - 1.25 * e * e * Math.sin(2 * M));
  const sec = ((timestamp % 86400) + 86400) % 86400;
  const ha = rad(((sec / 60 + eqt + 4 * lon) % 1440) / 4 - 180), la = rad(lat);
  const el = Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha));
  return [degrees(Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(la) - Math.tan(dec) * Math.cos(la))) + 180, degrees(el)];
}

function parseTracker(payload, fallback, day, zone) {
  const { samples: raw, static: stat, sensors, motors } = payload;
  const positions = raw.Z || "", light = String(raw.C || "").split(",").map(Number);
  const recordedCount = Number(raw.I);
  const stride = recordedCount > 0 && positions.length === recordedCount * 8 ? 8 : 4;
  const count = Math.floor(positions.length / stride);
  const hasLight = light.some(value => value > 0);
  const base = Number(raw.J) || Math.floor(Number(stat.DATE_UTC || Date.now() / 1000) / 86400) * 86400;
  const start = Number(raw.D ?? (Number(stat.debutReel) * 3600 - 1800));
  const end = Number(raw.F ?? (Number(stat.finReel) * 3600 + 1800));
  const step = Math.max(10, Math.floor((end - start) / 1079)); // comme le firmware : 10 s au moins
  const lat = Number(sensors.latitude), lon = Number(sensors.longitude);
  const optimized = Number(sensors.OptimProdDesactivee) !== 1
    && Number(sensors.DureeDepuisPositionNuage) > 0 && Number(sensors.OptimConfig) > 0;
  const cloudAzimuth = Number(motors.TypeDeSuivi) !== 3 && Number(motors.TypeDeSuivi) !== 4
    && Number(sensors.DureeDepuisPositionNuage) > 0 && hasLight;
  const mode = optimized ? "Suivi optimisé" : Number(sensors.TypeCapteurSolaire) < 2 ? "Suivi par LDR" : "Suivi astro";
  const rows = [], stored = payload.history_rows || [];
  let actual = 0, fixed = 0;
  for (let k = 0; k < count; k++) {
    const bytes = positions.slice(k * stride, k * stride + stride);
    if (bytes.length < 4 || bytes.startsWith("FF")) continue;
    const timestamp = base + start + k * step, az = parseInt(bytes.slice(0, 2), 16) * 1.5, el = parseInt(bytes.slice(2, 4), 16) / 2;
    const watts = stride === 8 ? parseInt(bytes.slice(4, 8), 16) : null;
    const [sunAz, sunEl] = solarPosition(lat, lon, timestamp);
    const shadowByte = parseInt(String(raw.K || "").slice(Math.floor((k * step) / 300) * 4, Math.floor((k * step) / 300) * 4 + 2), 16);
    const factors = String(raw.K || "").slice(Math.floor((k * step) / 300) * 4, Math.floor((k * step) / 300) * 4 + 4);
    if (hasLight && factors.length === 4 && Number.isFinite(light[k])) {
      fixed += light[k] * (parseInt(factors.slice(0, 2), 16) & 127);
      actual += light[k] * (parseInt(factors.slice(2), 16) & 127);
    }
    const recorded = stored.length ? stored[findRow(stored, timestamp)] : null;
    const history = recorded && Math.abs(recorded[0] - timestamp) < 120 ? recorded[1] : null;
    rows.push([timestamp, { ...fallback, tracker_azimuth: az, tracker_elevation: el, sun_azimuth: sunAz,
      sun_elevation: sunEl, brightness: hasLight && Number.isFinite(light[k]) ? light[k] * 4 : null,
      brightness_unit: "lux", shadow_known: Number.isFinite(shadowByte) && shadowByte >= 128,
      energy: history?.energy ?? (watts !== null ? { power: watts } : null), historic_weather: history?.historic_weather ?? null,
      replay_light: history?.replay_light ?? null,
      wind: history?.wind ?? null, wind_peak: history?.wind_peak ?? null,
      wind_bearing: history?.wind_bearing ?? null, temperature: history?.temperature ?? null,
      humidity: history?.humidity ?? null, pressure: history?.pressure ?? null,
      tracking_type: Number(motors.TypeDeSuivi) === 4 ? "combined" : fallback.tracking_type,
    }]);
  }
  const alerts = String(payload.messages || "").split("|").filter(Boolean).map(text => {
    const match = /^(\d\d)\/(\d\d)\/(\d{4})\s+(\d\d):(\d\d):(\d\d)\s+-\s+(.*)/.exec(text);
    if (!match) return null;
    const [, dd, mm, yyyy, hh, mi, ss, message] = match;
    // The tracker journal uses local time. Find the matching UTC instant.
    const naive = Date.UTC(+yyyy, +mm - 1, +dd, +hh, +mi, +ss) / 1000;
    const ts = naive - localOffset(naive, zone);
    return { ts, ...savedMessage(message) };
  }).filter(Boolean);
  return { source: "tracker", day, rows, alerts, step, stat, start: base + start,
    end: raw.J ? base + end : Math.min(base + end, Date.now() / 1000),
    position: { latitude: lat, longitude: lon }, motors, mode, cloudAzimuth,
    gain: fixed > 0 ? Math.round(100 * (actual / fixed - 1)) : null };
}

function localOffset(timestamp, zone) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date(timestamp * 1000));
  const v = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return Date.UTC(+v.year, +v.month - 1, +v.day, +v.hour, +v.minute, +v.second) / 1000 - timestamp;
}

function prepare(payload, fallback, day, zone) {
  if (payload.source === "tracker") return parseTracker(payload, fallback, day, zone);
  const rows = (payload.rows || []).filter(([ts, attrs]) => Number.isFinite(attrs?.tracker_azimuth) && Number.isFinite(attrs?.tracker_elevation))
    .map(([ts, attrs]) => [ts, { ...fallback, ...attrs }]);
  const alerts = [];
  let prior = "", priorJournal = "";
  for (const [ts, attrs] of rows) {
    const message = String(attrs.message || "").trim();
    if (message && message !== prior) alerts.push({ ts, label: message, color: Number(attrs.message_color) === 1 ? "#ef6158" : "#e5a152" });
    prior = message;
    const journal = String(attrs.mqtt_event_j || "");
    if (journal && journal !== priorJournal) {
      const text = journal.replace(/^\d\d\/\d\d\/\d{4}\s+\d\d:\d\d:\d\d\s+-\s+/, "");
      alerts.push({ ts, ...savedMessage(text) });
    }
    priorJournal = journal;
  }
  return { source: "ha", day, rows, alerts, start: rows[0]?.[0], end: rows.at(-1)?.[0],
    position: payload.position };
}

function findRow(rows, timestamp) {
  let low = 0, high = rows.length;
  while (low < high) { const mid = (low + high) >> 1; if (rows[mid][0] <= timestamp) low = mid + 1; else high = mid; }
  return Math.max(0, low - 1);
}

async function loadQuarterWeather(position) {
  if (position?.latitude == null || position?.longitude == null) return null;
  const lat = Number(position.latitude), lon = Number(position.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const rounded = value => (Math.round(value * 20) / 20).toFixed(2);
  const params = new URLSearchParams({ latitude: rounded(lat), longitude: rounded(lon),
    minutely_15: "cloud_cover,precipitation,wind_speed_10m,relative_humidity_2m,wind_direction_10m,temperature_2m,pressure_msl,weather_code,is_day",
    past_days: "10", forecast_days: "1", timezone: "GMT", timeformat: "unixtime" });
  const response = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`);
  if (!response.ok) throw new Error(`Open-Meteo ${response.status}`);
  const data = (await response.json()).minutely_15;
  if (!Array.isArray(data?.time)) return null;
  return new Map(data.time.map((timestamp, index) => [timestamp, {
    clouds: data.cloud_cover?.[index], precipitation: data.precipitation?.[index],
    wind: data.wind_speed_10m?.[index], direction: data.wind_direction_10m?.[index],
    humidity: data.relative_humidity_2m?.[index], temperature: data.temperature_2m?.[index],
    pressure: data.pressure_msl?.[index], code: data.weather_code?.[index], isDay: data.is_day?.[index],
  }]));
}

function angleGap(a) {
  const x = rad(a.tracker_elevation), y = rad(a.sun_elevation);
  return degrees(Math.acos(clamp(Math.sin(x) * Math.sin(y) + Math.cos(x) * Math.cos(y) * Math.cos(rad(a.tracker_azimuth - a.sun_azimuth)), -1, 1)));
}

function stateName(attrs, flatLimit, garage, lowLimit) {
  if (!Number.isFinite(attrs?.tracker_azimuth) || !Number.isFinite(attrs?.tracker_elevation)) return "gap";
  if (!Number.isFinite(attrs.sun_elevation)) return "gap";
  if (attrs.sun_elevation <= 0 && garage
    && Math.abs(attrs.tracker_azimuth - garage.tracker_azimuth) <= 3
    && Math.abs(attrs.tracker_elevation - garage.tracker_elevation) <= 1) return "garage";
  if (Number.isFinite(flatLimit) && attrs.tracker_elevation >= flatLimit - 1) return "flat";
  if (!Number.isFinite(attrs.sun_azimuth) || !Number.isFinite(attrs.sun_elevation)) return "gap";
  const comparison = Number.isFinite(lowLimit) && attrs.sun_elevation < lowLimit
    ? { ...attrs, sun_elevation: lowLimit } : attrs;
  return attrs.sun_elevation > 0 && angleGap(comparison) > 5 ? "offset" : "aligned";
}

function stateDetail(state, attrs, data) {
  if (state === "garage") {
    const position = Number(data.motors?.ChoixPos_PourGarage);
    return position >= 1 && position <= 4 ? `🅿 En position de garage P${position - 1}` : "🅿 Garage";
  }
  if (state === "flat") {
    const east = Number(data.stat?.LimiteEst);
    if (Number.isFinite(east) && attrs.tracker_azimuth <= east + 1.5 && attrs.sun_azimuth < 180)
      return "▬ En attente de production solaire";
    if (data.source === "tracker") return data.cloudAzimuth
      ? "▬ Position nuage, suivi de l'azimut" : "▬ En position face aux nuages";
    return "▬ À plat";
  }
  return { aligned: "☀ Suivi face au Soleil", offset: "⏳ En attente d'alignement", gap: "⏸ Pas de relevé" }[state] || LABELS[state];
}

function clock(timestamp, zone) {
  return new Intl.DateTimeFormat("fr-FR", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(timestamp * 1000));
}

function dayText(day, zone) {
  const date = new Date(`${day}T12:00:00Z`);
  return new Intl.DateTimeFormat("fr-FR", { timeZone: zone, day: "numeric", month: "short" }).format(date);
}

const style = `
  :host{position:fixed;inset:0;z-index:9999;display:grid;place-items:center;background:#050b0dbd;color:#eef6f2;font:14px Arial,sans-serif}
  *{box-sizing:border-box}[hidden]{display:none!important}
  .shell{width:min(980px,100vw);max-height:100dvh;overflow:auto;background:#111b1b;border:1px solid #53675f;border-radius:12px;padding:12px;box-shadow:0 20px 70px #000b}
  header{display:flex;align-items:center;gap:8px;margin-bottom:8px}h2{font-size:19px;margin:0}header small{color:#a7bab1}header button{margin-left:auto}
  button{font:inherit;color:#e8f4ec;background:#263732;border:1px solid #53675f;border-radius:6px;min-height:33px;padding:4px 9px;cursor:pointer}
  button:hover{background:#365044}button[aria-pressed=true]{background:#bde6d7;color:#172720;font-weight:700}
  .scene{position:relative;max-height:52vh;overflow:hidden}.scene flore-solaris-card{display:block}
  .days{display:flex;gap:4px;overflow-x:auto;margin:8px 0;scrollbar-width:thin}.days button{flex:none;font-size:12px}
  .status{position:absolute;top:8px;left:8px;z-index:3;display:flex;flex-direction:column;gap:2px;max-width:45%;padding:5px 8px;border:1px solid #718c826e;border-radius:6px;background:#102224bf;pointer-events:none;text-shadow:0 1px 3px #000}.status b{font-size:18px;font-variant-numeric:tabular-nums}.status span{color:#d0dfd7;font-size:11px}
  .historic-weather{padding:5px 2px;color:#bed3c9;font-size:12px;border-bottom:1px solid #354942}
  .controls{display:grid;grid-template-columns:42px minmax(0,1fr) 46px 62px;gap:5px;align-items:center}.controls button{height:42px}
  .track{height:46px;position:relative;min-width:0;background:#0b1417;border:1px solid #415650;border-radius:4px;overflow:hidden}
  .track svg{width:100%;height:100%;display:block}.track input{position:absolute;inset:0;width:100%;height:100%;margin:0;appearance:none;background:transparent;cursor:pointer}
  .track input::-webkit-slider-thumb{appearance:none;width:4px;height:46px;background:#ffe5a4;box-shadow:0 0 0 1px #111}
  .track input::-webkit-slider-runnable-track{background:transparent;height:46px}
  .power-curve{display:block;width:calc(100% - 115px);height:24px;margin:3px 63px 0 46px;background:#0b1417;border:1px solid #415650;border-radius:4px}
  .ticks{display:flex;justify-content:space-between;color:#91aaa0;font-size:11px;margin:3px 65px 6px 45px}
  .summary{margin-top:8px}.summary .bar{display:flex;height:24px;border-radius:4px;overflow:hidden;background:#1a2727}.summary .bar span{min-width:1px;text-align:center;white-space:nowrap;overflow:hidden;color:#101a18;font-size:11px;line-height:24px;font-weight:bold}
  .summary p{margin:5px 0;color:#c0d0c8;font-size:12px}.journal-filter{display:flex;gap:5px;margin-top:8px}.journal-filter button{min-height:30px;font-size:12px}
  .journal{max-height:130px;overflow:auto;margin:7px 0 0;padding:0;list-style:none;border-top:1px solid #415650}
  .journal li{padding:5px 7px;border-bottom:1px solid #2d4039;cursor:pointer;font-size:12px}.journal li.active{background:#345249}.journal b{margin-right:8px}
  .journal-icon{display:inline-block;width:17px;margin-right:5px;text-align:center;vertical-align:middle}.restart-icon{width:16px;height:16px;vertical-align:middle}
  .message{color:#e6bc7e;font-size:12px;min-height:1em}.source{font-size:11px;color:#93aaa1}
  @media(max-width:500px){.shell{padding:7px;border-radius:0}.scene{max-height:46vh}h2{font-size:16px}.controls{grid-template-columns:36px minmax(0,1fr) 40px 52px}.controls button{padding:3px;font-size:12px}}
`;

class FloreSolarisReplay extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" }).innerHTML = `<style>${style}</style><main class="shell" role="dialog" aria-modal="true" aria-label="Revoir le suivi">
      <header><h2>↺ Revoir le suivi</h2><small class="mode"></small><button class="close" type="button" aria-label="Fermer">✕</button></header>
      <div class="scene"><div class="status"><b class="time">--:--</b><span class="state"></span></div></div><div class="historic-weather" hidden></div><div class="days"></div>
      <div class="controls"><button class="play" type="button" title="Lecture ou pause">▶</button>
        <div class="track"><svg class="curve" viewBox="0 0 1000 46" preserveAspectRatio="none" aria-hidden="true"></svg><input class="seek" type="range" min="0" max="100" value="0" aria-label="Heure dans la journée"></div>
        <button class="speed" type="button" title="Vitesse de lecture">×2</button><button class="direct" type="button" title="Retour au direct">Direct</button></div>
      <svg class="power-curve" viewBox="0 0 1000 24" preserveAspectRatio="none" aria-label="Production enregistrée" hidden></svg>
      <div class="ticks"><span>06h</span><span>09h</span><span>12h</span><span>15h</span><span>18h</span></div>
      <section class="summary"><div class="bar"></div><p></p></section>
      <div class="journal-filter" role="group" aria-label="Filtrer le journal"><button type="button" data-filter="all" aria-pressed="true">Tout</button><button type="button" data-filter="messages" aria-pressed="false">Infos et alertes (0)</button></div>
      <ul class="journal"></ul><p class="message"></p>
      <small class="source">Lecture seule : le rejeu ne commande pas le traqueur.</small>
    </main>`;
    this.$ = selector => this.shadowRoot.querySelector(selector);
    this.$(".close").onclick = () => this.remove();
    this.$(".direct").onclick = () => this.remove();
    this.$(".play").onclick = () => this.togglePlay();
    this.$(".speed").onclick = () => { this.speedIndex = (this.speedIndex + 1) % SPEEDS.length; this.$(".speed").textContent = SPEEDS[this.speedIndex][1]; };
    this.$(".seek").oninput = event => { this.current = Number(event.target.value); this.draw(); };
    this.$(".journal").onclick = event => { const li = event.target.closest("li[data-ts]"); if (li) { this.current = Number(li.dataset.ts); this.playing = false; this.$(".play").textContent = "▶"; this.draw(); } };
    this.$(".journal-filter").onclick = event => {
      const button = event.target.closest("button[data-filter]");
      if (!button || button.disabled) return;
      this.journalFilter = button.dataset.filter;
      this.updateJournalFilter();
    };
    this._key = event => { if (event.key === "Escape") this.remove(); };
    this.speedIndex = 1;
    this.cache = new Map();
    this.playing = false;
    this.journalFilter = "all";
  }

  connectedCallback() { document.addEventListener("keydown", this._key); }
  disconnectedCallback() { document.removeEventListener("keydown", this._key); cancelAnimationFrame(this.frame); }

  async setup(hass, config) {
    this.hass = hass; this.config = config; this.entity = config.entity;
    this.original = hass.states[this.entity];
    if (!this.original) { this.$(".message").textContent = "Traqueur introuvable."; return; }
    this.zone = hass.config?.time_zone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const card = document.createElement("flore-solaris-card");
    card.setConfig({ ...config, replay_mode: true, weather_picker: false });
    card.shadowRoot.append(Object.assign(document.createElement("style"), { textContent: "ha-card>header,ha-card>footer,.tracker-controls,.replay-open,.tracker-details,.local-weather,.weather-tracker{display:none!important}" }));
    card._refreshForecast = () => {};
    this.$(".scene").append(card); this.card = card;
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: this.zone,
      year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
    const localDate = Object.fromEntries(parts.map(part => [part.type, part.value]));
    const noon = Date.UTC(+localDate.year, +localDate.month - 1, +localDate.day, 12);
    const dayInZone = offset => new Date(noon - offset * 86400000).toISOString().slice(0, 10);
    this.days = Array.from({ length: 10 }, (_, i) => dayInZone(i));
    this.$(".days").innerHTML = this.days.map((day, i) => `<button type="button" data-day="${day}" aria-pressed="${i === 0}">${i === 0 ? "Aujourd'hui" : i === 1 ? "Hier" : i === 2 ? "Avant-hier" : dayText(day, this.zone)}</button>`).join("");
    this.$(".days").onclick = event => { const button = event.target.closest("button[data-day]"); if (button) this.selectDay(button.dataset.day); };
    await this.selectDay(this.days[0]);
  }

  async selectDay(day) {
    this.playing = false; this.$(".play").textContent = "▶";
    this.day = day; this.$(".message").textContent = "Lecture des relevés…";
    this.$(".days").querySelectorAll("button").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.day === day)));
    try {
      let payload = this.cache.get(day);
      if (!payload) {
        payload = await this.hass.callApi("GET", `flore_solaris/replay/${encodeURIComponent(this.entity)}/${day}`);
        this.cache.set(day, payload);
      }
      if (this.day !== day) return;
      const source = this.original.attributes;
      const base = { flore_solaris: true, tracking_type: source.tracking_type,
        display_options: { ...source.display_options, wind_source: "tracker", wind_bearing_source: "tracker",
          wind_peak_source: "tracker", weather_display: "tracker", wind_position: "scene", weather_position: "wind" },
        terrain_entry_id: source.terrain_entry_id,
        address: source.address, position_valid: true };
      this.data = prepare(payload, base, day, this.zone);
      this.data.garage = this.data.rows.find(([, row]) => Number.isFinite(row.sun_elevation) && row.sun_elevation <= 0)?.[1];
      this.weatherSignature = "";
      if (!this.data.rows.length) { this.$(".message").textContent = "Aucun relevé de position pour ce jour."; this.$(".summary .bar").replaceChildren(); this.$(".journal").replaceChildren(); this.updateJournalFilter(); return; }
      this.current = this.data.start;
      this.$(".seek").min = String(this.data.start); this.$(".seek").max = String(this.data.end);
      this.$(".mode").textContent = [this.data.mode, this.data.source === "tracker" ? "Mémoire du traqueur" : "Historique Home Assistant"].filter(Boolean).join(" · ");
      this.$(".message").textContent = "";
      this.buildTimeline(); this.draw();
      if (!this.weatherRequest && this.data.position?.latitude != null && this.data.position?.longitude != null
          && Number.isFinite(Number(this.data.position.latitude))
          && Number.isFinite(Number(this.data.position?.longitude))) {
        this.weatherRequest = loadQuarterWeather(this.data.position).then(weather => {
          this.quarterWeather = weather;
          this.lastMinute = null;
          if (this.isConnected) this.draw();
        }).catch(() => { this.quarterWeather = null; });
      }
    } catch (error) { this.$(".message").textContent = `Relevés indisponibles : ${error.message || error}`; }
  }

  buildTimeline() {
    const { rows, start, end, alerts } = this.data, span = Math.max(1, end - start);
    const limit = Number(this.data.stat?.LimiteHaute), lowLimit = Number(this.data.stat?.LimiteBasse);
    let segments = "", points = "", journal = [], totals = {}, lastDetail = "";
    if (rows[0][0] > start) {
      const gap = rows[0][0] - start;
      segments += `<rect x="0" width="${(gap / span * 1000).toFixed(1)}" height="46" fill="url(#gap)"/>`;
      totals.gap = gap;
      journal.push({ ts: start, label: stateDetail("gap", null, this.data), color: COLORS.gap });
      lastDetail = stateDetail("gap", null, this.data);
    }
    const stops = { Est: false, Ouest: false, Sud: false, Nord: false };
    const hWired = Number(this.data.motors?.FdcTypeH) > 0;
    const vWired = Number(this.data.motors?.FdcTypeV) > 0;
    const luxAvailable = rows.some(([, a]) => Number.isFinite(a.replay_light));
    const lightOf = a => luxAvailable ? a.replay_light : a.brightness;
    const maxLight = Math.max(1, ...rows.map(([, a]) => Number(lightOf(a)) || 0));
    rows.forEach(([ts, attrs], index) => {
      const state = stateName(attrs, limit, this.data.garage, lowLimit), next = rows[index + 1]?.[0] ?? end;
      const knownEnd = Math.min(next, ts + MAX_GAP);
      const x = clamp((ts - start) / span * 1000, 0, 1000), width = clamp((knownEnd - ts) / span * 1000, 0, 1000);
      const detail = stateDetail(state, attrs, this.data);
      if (detail !== lastDetail) journal.push({ ts, label: detail, color: COLORS[state] });
      lastDetail = detail;
      const limits = {
        Est: Number.isFinite(Number(this.data.stat?.LimiteEst)) && attrs.tracker_azimuth <= Number(this.data.stat.LimiteEst) + 1.5,
        Ouest: Number.isFinite(Number(this.data.stat?.LimiteOuest)) && attrs.tracker_azimuth >= Number(this.data.stat.LimiteOuest) - 1.5,
        Sud: Number.isFinite(Number(this.data.stat?.LimiteBasse)) && attrs.tracker_elevation <= Number(this.data.stat.LimiteBasse) + .5,
        Nord: Number.isFinite(Number(this.data.stat?.LimiteHaute)) && attrs.tracker_elevation >= Number(this.data.stat.LimiteHaute) - 1,
      };
      for (const [direction, active] of Object.entries(limits)) {
        if (active && !stops[direction]) journal.push({ ts,
          label: `${(direction === "Est" || direction === "Ouest" ? hWired : vWired) ? "Fin de course" : "En butée"} ${direction}`,
          color: "#9e9e9e" });
        stops[direction] = active;
      }
      segments += `<rect x="${x.toFixed(1)}" width="${width.toFixed(1)}" height="46" fill="${COLORS[state]}" fill-opacity=".25"/>`;
      totals[state] = (totals[state] || 0) + Math.max(0, knownEnd - ts);
      if (next > knownEnd) {
        const gapWidth = (next - knownEnd) / span * 1000;
        segments += `<rect x="${(x + width).toFixed(1)}" width="${gapWidth.toFixed(1)}" height="46" fill="url(#gap)"/>`;
        totals.gap = (totals.gap || 0) + next - knownEnd;
        journal.push({ ts: knownEnd, label: stateDetail("gap", attrs, this.data), color: COLORS.gap });
        lastDetail = stateDetail("gap", attrs, this.data);
      }
      if (attrs.shadow_known) segments += `<rect x="${x.toFixed(1)}" width="${width.toFixed(1)}" height="46" fill="#718491" fill-opacity=".28"/>`;
      if (Number.isFinite(lightOf(attrs))) points += `${x.toFixed(1)},${(43 - 39 * lightOf(attrs) / maxLight).toFixed(1)} `;
    });
    for (const alert of alerts) if (alert.ts >= start && alert.ts <= end) journal.push({ ...alert, kind: "message" });
    journal.sort((a, b) => b.ts - a.ts);
    const markers = alerts.filter(alert => alert.ts >= start && alert.ts <= end)
      .map(alert => `<line x1="${((alert.ts - start) / span * 1000).toFixed(1)}" x2="${((alert.ts - start) / span * 1000).toFixed(1)}" y1="0" y2="46" stroke="${alert.color}" stroke-width="2" vector-effect="non-scaling-stroke"/>`).join("");
    this.$(".curve").innerHTML = `<defs><pattern id="gap" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="2" height="6" fill="#949f9c"/></pattern></defs>${segments}${points ? `<polyline points="${points}" fill="none" stroke="#fff" stroke-width="1.5" vector-effect="non-scaling-stroke"/>` : ""}${markers}`;
    const readings = rows.map(([ts, a]) => [ts, a.energy?.channels || (a.energy ? [a.energy] : [])]);
    const channels = Math.max(0, ...readings.map(([, c]) => c.length));
    const maxPower = Math.max(1, ...readings.flatMap(([, c]) => c.map(item => Number(item.power) || 0)));
    const powerSvg = this.$(".power-curve");
    powerSvg.hidden = !channels || !readings.some(([, c]) => c.some(item => Number.isFinite(item.power)));
    if (!powerSvg.hidden) powerSvg.innerHTML = Array.from({ length: channels }, (_, index) => {
      const runs = []; let points = [], last = null;
      for (const [ts, channels] of readings) {
        if (!Number.isFinite(channels[index]?.power) || last !== null && ts - last > MAX_GAP) {
          if (points.length > 1) runs.push(points.join(" "));
          points = [];
        }
        if (Number.isFinite(channels[index]?.power)) {
          points.push(`${(((ts - start) / span) * 1000).toFixed(1)},${(22 - 20 * channels[index].power / maxPower).toFixed(1)}`);
          last = ts;
        } else last = null;
      }
      if (points.length > 1) runs.push(points.join(" "));
      return runs.map(run => `<polyline points="${run}" fill="none" stroke="${index ? "#36a8d7" : "#67c885"}" stroke-width="1.5" vector-effect="non-scaling-stroke"/>`).join("");
    }).join("");
    const total = Object.values(totals).reduce((a, b) => a + b, 0) || 1;
    this.$(".summary .bar").innerHTML = Object.entries(totals).map(([state, duration]) => `<span style="width:${100 * duration / total}%;background:${COLORS[state]}" title="${LABELS[state]} · ${Math.round(duration / 60)} min">${duration / total > .17 ? `${Math.round(duration / 60)} min` : ""}</span>`).join("");
    const items = Object.entries(totals).map(([state, duration]) => `${LABELS[state]} ${Math.round(duration / 60)} min`);
    if (Number.isFinite(this.data.gain)) items.push(`Optimisation ${this.data.gain >= 0 ? "+" : ""}${this.data.gain} %`);
    const finalEnergy = rows.at(-1)?.[1]?.energy;
    if (Array.isArray(finalEnergy?.channels)) {
      for (const channel of finalEnergy.channels) if (Number.isFinite(channel.energy)) items.push(`${channel.label || "Canal"} ${channel.energy.toFixed(1).replace(".", ",")} kWh`);
    } else if (Number.isFinite(finalEnergy?.energy)) items.push(`Production ${finalEnergy.energy.toFixed(1).replace(".", ",")} kWh`);
    this.$(".summary p").textContent = items.join(" · ");
    const powerIcon = '<svg class="restart-icon" viewBox="0 -2 24 24" aria-label="Redémarrage"><line x1="12" y1="4" x2="12" y2="12" stroke="#99e600" stroke-width="2" stroke-linecap="round"/><path d="M7 7.5 A7 7 0 1 0 17 7.5" fill="none" stroke="#99e600" stroke-width="2" stroke-linecap="round"/></svg>';
    this.$(".journal").innerHTML = journal.map(item => {
      const icon = item.restart ? powerIcon : item.level != null
        ? `<span class="journal-icon" style="color:${item.color}">${item.level === 4 ? "⚠" : "●"}</span>` : "";
      return `<li data-ts="${item.ts}"${item.kind === "message" ? ' data-kind="message"' : ""} style="box-shadow:inset 4px 0 ${item.color}"><b>${clock(item.ts, this.zone)}</b>${icon}${escapeText(item.label)}</li>`;
    }).join("");
    this.updateJournalFilter();
  }

  updateJournalFilter() {
    const messages = this.$('.journal').querySelectorAll('li[data-kind="message"]').length;
    if (!messages) this.journalFilter = "all";
    for (const button of this.$('.journal-filter').querySelectorAll('button')) {
      button.disabled = button.dataset.filter === "messages" && !messages;
      button.setAttribute("aria-pressed", String(button.dataset.filter === this.journalFilter));
      if (button.dataset.filter === "messages") button.textContent = `Infos et alertes (${messages})`;
    }
    for (const item of this.$('.journal').children) item.hidden = this.journalFilter === "messages" && item.dataset.kind !== "message";
  }

  sample(timestamp) {
    const rows = this.data.rows, index = findRow(rows, timestamp), [when, attrs] = rows[index];
    if (timestamp < when || timestamp - when > MAX_GAP) return null;
    const next = rows[index + 1];
    if (!next || next[0] - when > MAX_GAP) return attrs;
    const target = next[1], changed = Math.abs(target.tracker_azimuth - attrs.tracker_azimuth) > .3 || Math.abs(target.tracker_elevation - attrs.tracker_elevation) > .3;
    // A movement is rendered at the motor's configured speed, then stays put.
    const stat = this.data.stat || {}, hSpeed = (Number(stat.LimiteOuest) - Number(stat.LimiteEst)) / Number(stat.DureeHoriz);
    const vSpeed = (Number(stat.LimiteHaute) - Number(stat.LimiteBasse)) / Number(stat.DureeVerti);
    const hDuration = changed && hSpeed > 0 ? Math.abs(target.tracker_azimuth - attrs.tracker_azimuth) / hSpeed : 0;
    const vDuration = changed && vSpeed > 0 ? Math.abs(target.tracker_elevation - attrs.tracker_elevation) / vSpeed : 0;
    const transition = this.data.source === "tracker" ? Math.min(hDuration + vDuration, next[0] - when) : Math.min(3, next[0] - when);
    if (!changed || transition <= 0) return attrs;
    const progress = clamp((timestamp - when) / transition, 0, 1);
    const split = this.data.source === "tracker" && hDuration + vDuration > 0 ? hDuration / (hDuration + vDuration) : 0;
    const h = split > 0 ? clamp(progress / split, 0, 1) : progress;
    const v = split < 1 ? clamp((progress - split) / (1 - split), 0, 1) : progress;
    return { ...attrs,
      tracker_azimuth: attrs.tracker_azimuth + (target.tracker_azimuth - attrs.tracker_azimuth) * h,
      tracker_elevation: attrs.tracker_elevation + (target.tracker_elevation - attrs.tracker_elevation) * v,
      horizontal_active: progress < split, vertical_active: progress >= split && progress < 1,
      sun_azimuth: Number.isFinite(attrs.sun_azimuth) && Number.isFinite(target.sun_azimuth) ? attrs.sun_azimuth + (target.sun_azimuth - attrs.sun_azimuth) * clamp((timestamp - when) / (next[0] - when), 0, 1) : attrs.sun_azimuth,
      sun_elevation: Number.isFinite(attrs.sun_elevation) && Number.isFinite(target.sun_elevation) ? attrs.sun_elevation + (target.sun_elevation - attrs.sun_elevation) * clamp((timestamp - when) / (next[0] - when), 0, 1) : attrs.sun_elevation,
    };
  }

  draw() {
    if (!this.data?.rows.length) return;
    this.current = clamp(this.current, this.data.start, this.data.end);
    this.$(".seek").value = String(this.current);
    const sample = this.sample(this.current), gap = !sample;
    this.$(".time").textContent = clock(this.current, this.zone);
    this.$(".state").textContent = gap ? stateDetail("gap", null, this.data)
      : stateDetail(stateName(sample, Number(this.data.stat?.LimiteHaute), this.data.garage,
        Number(this.data.stat?.LimiteBasse)), sample, this.data);
    const attr = sample || this.data.rows[findRow(this.data.rows, this.current)][1];
    const quarter = this.quarterWeather?.get(Math.floor(this.current / 900) * 900);
    const weather = attr.historic_weather;
    const speedFactor = { "km/h": 1, "m/s": 3.6, mph: 1.609344, kt: 1.852, kn: 1.852 }[weather?.wind_speed_unit] ?? 1;
    const weatherWind = reading(weather?.wind_speed);
    const weatherTemp = reading(weather?.temperature);
    const weatherPressure = reading(weather?.pressure);
    const displayed = { ...attr,
      wind: attr.wind ?? (weatherWind == null ? null : weatherWind * speedFactor) ?? reading(quarter?.wind),
      wind_bearing: attr.wind_bearing ?? reading(weather?.wind_bearing) ?? reading(quarter?.direction),
      temperature: attr.temperature ?? (weatherTemp == null ? null
        : weather?.temperature_unit === "°F" ? (weatherTemp - 32) / 1.8 : weatherTemp) ?? reading(quarter?.temperature),
      humidity: attr.humidity ?? reading(weather?.humidity) ?? reading(quarter?.humidity),
      pressure: attr.pressure ?? (weatherPressure == null ? null
        : weather?.pressure_unit === "Pa" ? weatherPressure / 100
          : weather?.pressure_unit === "kPa" ? weatherPressure * 10 : weatherPressure) ?? reading(quarter?.pressure),
    };
    const state = { ...this.original, state: gap ? "unavailable" : "Suivi", attributes: { ...displayed, flore_solaris: true, received_at: Date.now() / 1000, energy: attr.energy || null } };
    const proxy = { ...this.hass, states: { [this.entity]: state }, callService: async () => { throw new Error("Lecture seule"); } };
    const minute = Math.floor(this.current / 60);
    if (minute !== this.lastMinute) { this.card.hass = proxy; this.lastMinute = minute; }
    else if (!gap && this.card._scene) this.card._scene.setPose(displayed, this.card._sceneConfig || {});
    const weatherLine = this.$(".historic-weather");
    weatherLine.hidden = !weather?.condition && !quarter;
    if (weather?.condition) {
      const condition = weather.condition, night = Number.isFinite(attr.sun_elevation) && attr.sun_elevation <= 0;
      const sunny = condition === "sunny" || condition === "clear-night";
      const icon = sunny ? night ? "☾" : "☀" : condition === "partlycloudy" ? night ? "☁" : "🌤" : condition === "cloudy" ? "☁" : "🌧";
      const label = sunny ? night ? "Nuit claire" : "Ensoleillé" : condition === "partlycloudy" ? "Partiellement nuageux" : condition === "cloudy" ? "Couvert" : condition === "fog" ? "Brouillard" : "Pluvieux";
      weatherLine.textContent = `${icon} ${label}`;
      const clouds = sunny ? .06 : condition === "partlycloudy" ? .4 : condition === "cloudy" ? .85 : 1;
      const conditions = { clouds, rain: ["rainy", "pouring", "lightning-rainy"].includes(condition) ? .55 : 0,
        windKmh: displayed.wind ?? 0 };
      const signature = JSON.stringify(conditions);
      if (signature !== this.weatherSignature) { this.card._scene?.setWeather(conditions); this.weatherSignature = signature; }
    } else if (quarter) {
      const code = Number(quarter.code), night = quarter.isDay === 0;
      const clear = code === 0, partly = code === 1 || code === 2, cloudy = code === 3;
      const label = clear ? night ? "Nuit claire" : "Ensoleillé" : partly ? "Partiellement nuageux"
        : cloudy ? "Couvert" : code >= 45 && code <= 48 ? "Brouillard" : "Pluvieux";
      const icon = clear ? night ? "☾" : "☀" : partly ? night ? "☁" : "🌤" : cloudy ? "☁" : "🌧";
      weatherLine.textContent = `${icon} ${label}`;
      const clouds = Number(quarter.clouds), rain = Number(quarter.precipitation), humidity = Number(quarter.humidity);
      const conditions = { clouds: Number.isFinite(clouds) ? Math.max(.05, clouds / 100) : .05,
        rain: rain > 0 && humidity >= 95 ? Math.min(1, .3 + rain) : 0,
        windKmh: displayed.wind ?? 0 };
      const signature = JSON.stringify(conditions);
      if (signature !== this.weatherSignature) { this.card._scene?.setWeather(conditions); this.weatherSignature = signature; }
    } else if (this.weatherSignature) { this.card._scene?.setWeather(null); this.weatherSignature = ""; }
    this.$(".journal").querySelectorAll("li").forEach(li => li.classList.toggle("active", Number(li.dataset.ts) <= this.current && Number(li.dataset.ts) > this.current - 60));
  }

  togglePlay() {
    if (!this.data?.rows.length) return;
    this.playing = !this.playing;
    this.$(".play").textContent = this.playing ? "Ⅱ" : "▶";
    this.previous = performance.now();
    cancelAnimationFrame(this.frame);
    if (this.playing) this.frame = requestAnimationFrame(t => this.tick(t));
  }
  tick(now) {
    if (this.playing && this.data?.rows.length) {
      this.current += (now - (this.previous || now)) / 1000 * SPEEDS[this.speedIndex][0];
      if (this.current >= this.data.end) {
        if (this.day === this.days?.[0]) { this.remove(); return; }
        this.current = this.data.end; this.playing = false; this.$(".play").textContent = "▶";
      }
      this.draw();
    }
    this.previous = now;
    if (this.playing) this.frame = requestAnimationFrame(t => this.tick(t));
  }
}

if (!customElements.get("flore-solaris-replay")) customElements.define("flore-solaris-replay", FloreSolarisReplay);

export function openReplay(hass, config) {
  document.querySelector("flore-solaris-replay")?.remove();
  const replay = document.createElement("flore-solaris-replay");
  document.body.append(replay);
  replay.setup(hass, config);
}
