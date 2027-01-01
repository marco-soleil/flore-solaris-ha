/* Film de la journée dans Home Assistant : même lecteur que le film de l'ESP (maquette_rejeu/maq/film.js).
   Données : points reçus par MQTT ou gardés par l'ESP (source "tracker"), sinon historique HA (source "ha"). */
import { weatherCondition } from "./weather.js?v=0.1.27";

const MAX_GAP = 180; // historique HA : plus de 3 min sans relevé = pas de relevé
const rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;
const borne = (v, a, b) => Math.min(b, Math.max(a, v));
const escapeText = x => String(x ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const reading = value => value == null || value === "" ? null : Number.isFinite(Number(value)) ? Number(value) : null;

// textes et couleurs du film de l'ESP
const ETATS_ESP = {
  nuit: "🅿 Garage", plat: "▬ À plat", reveil: "▬ En attente de production solaire", aligne: "☀ Suivi face au Soleil",
  trou: "⏸ Pas de relevé", decale: "⏳ En attente d'alignement",
};
const BILAN = [["aligne", "Suivi face au Soleil", "#4CAF50"], ["decale", "En attente d'alignement", "#607d8b"], ["plat", "À plat", "#2196F3"], ["nuit", "Garage", "#ffeb3b"], ["trou", "Pas de relevé", "#9e9e9e"]];
const COULEUR = Object.fromEntries(BILAN.map(([e, , c]) => [e, c]));
const COUL_NIV = ["#ff9800", "#2196F3", "#ff9800", "#f44336", "#f44336"]; // 1 info, 2 à surveiller, 3 à traiter, 4 alerte ; 0 = traqueur d'avant 10.7.57
const REDEM = new Set([0, 17, 28]); // messages de redémarrage
const ICO_MARCHE = '<svg class="film-ico" viewBox="0 -2 24 24"><line x1="12" y1="4" x2="12" y2="12" stroke="#99e600" stroke-width="2" stroke-linecap="round"/><path d="M7 7.5 A7 7 0 1 0 17 7.5" fill="none" stroke="#99e600" stroke-width="2" stroke-linecap="round"/></svg>';
const VITESSES = [[1, "›"], [10, "››"], [60, "›››"]]; // 1 min/s, 10 min/s, 1 h/s
const COUL_CANAL = ["yellow", "#229fd5"];
const UNITE_LUM = 6.105; // lumière gardée en lux / 4
const CODES_HA = { 0: "sunny", 1: "sunny", 2: "partlycloudy", 3: "cloudy", 45: "fog", 48: "fog", 51: "rainy", 53: "rainy", 55: "rainy", 56: "snowy-rainy", 57: "snowy-rainy",
  61: "rainy", 63: "rainy", 65: "pouring", 66: "snowy-rainy", 67: "snowy-rainy", 71: "snowy", 73: "snowy", 75: "snowy", 77: "snowy", 80: "rainy", 81: "rainy", 82: "pouring",
  85: "snowy", 86: "snowy", 95: "lightning-rainy", 96: "hail", 97: "lightning-rainy", 99: "hail" };
const ICONES_HA = { "clear-night": "🌙", sunny: "☀️", partlycloudy: "🌤️", cloudy: "☁️", fog: "🌫️", rainy: "🌦️", pouring: "🌧️", snowy: "🌨️", "snowy-rainy": "🌨️", hail: "🌨️",
  lightning: "⛈️", "lightning-rainy": "⛈️", windy: "💨", "windy-variant": "🌥️", exceptional: "⚠" };
const NUIT_HA = { sunny: "🌙", partlycloudy: "🌙☁️", "windy-variant": "☁️", rainy: "🌧️" };
const tempsHA = w => { const c = CODES_HA[w.code] || "cloudy", nuit = w.jour === 0; return { icone: (nuit && NUIT_HA[c]) || ICONES_HA[c] || "·", mot: weatherCondition(nuit && c === "sunny" ? "clear-night" : c)?.label || "" }; };
const iconeCiel = c => ICONES_HA[c >= 0.8 ? "cloudy" : c >= 0.4 ? "partlycloudy" : "sunny"]; // météo estimée par la lumière mesurée
const meinel = el => 0.7 ** (Math.max(Math.sin(rad(el)), 0.05) ** -0.678) * 1.4285714;
const duree = n => n >= 60 ? `${Math.floor(n / 60)} h ${String(n % 60).padStart(2, "0")}` : `${n} min`;
const kwh = x => (x / 1000).toFixed(2).replace(".", ",");
const ICONES_ATM = { temp: '<path d="M6 9.5V3a2 2 0 0 1 4 0v6.5a3 3 0 1 1-4 0Z M8 6v6"/>', hum: '<path d="M8 1.7C6.5 4 3.8 7 3.8 9.8a4.2 4.2 0 0 0 8.4 0C12.2 7 9.5 4 8 1.7Z"/>', pres: '<circle cx="8" cy="8" r="5.6"/><path d="m8 8 2.8-2.8 M5.5 11h5"/>' };
const atmosphere = v => [["temp", v.temp, x => String(Math.round(x * 10) / 10).replace(".", ",") + " °C"], ["hum", v.hum, x => Math.round(x) + " %"], ["pres", v.pres, x => Math.round(x) + " hPa"]]
  .filter(([, x]) => Number.isFinite(x)).map(([k, x, t]) => `<span class="film-atm film-atm-${k}"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">${ICONES_ATM[k]}</svg>${t(x)}</span>`).join("");

function savedMessage(message) { // « texte^suite~résumé~code~niveau » -> texte lisible, comme l'accueil
  const suffix = /~(\d+)~([0-4])$/.exec(message);
  const code = suffix ? Number(suffix[1]) : null, level = suffix ? Number(suffix[2]) : 0;
  const [main, summary] = (suffix ? message.slice(0, suffix.index) : message).split("~", 2);
  const caret = main.indexOf("^");
  const extra = summary ? ` (${summary})` : "";
  const label = caret < 0 ? main + extra : `${main.slice(0, caret)}${extra}. ${main.slice(caret + 1)}`;
  return { label, n: level || 2, color: COUL_NIV[level], restart: REDEM.has(code) };
}

function solarPosition(lat, lon, timestamp, correction = 0) { // NOAA, comme le film de l'ESP
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return [NaN, NaN];
  const jd = timestamp / 86400 + 2440587.5, T = (jd - 2451545) / 36525;
  const L0 = (280.46646 + T * 36000.76983) % 360, M = rad(357.52911 + T * 35999.05029);
  const e = 0.016708634 - 0.000042037 * T;
  const C = Math.sin(M) * (1.914602 - 0.004817 * T) + Math.sin(2 * M) * 0.019993 + Math.sin(3 * M) * 0.000289;
  const lam = rad(L0 + C - 0.00569 - 0.00478 * Math.sin(rad(125.04 - 1934.136 * T)));
  const eps = rad(23.439291 - 0.0130042 * T), dec = Math.asin(Math.sin(eps) * Math.sin(lam));
  const y = Math.tan(eps / 2) ** 2, l = rad(L0);
  const eqt = 4 * deg(y * Math.sin(2 * l) - 2 * e * Math.sin(M) + 4 * e * y * Math.sin(M) * Math.cos(2 * l)
    - 0.5 * y * y * Math.sin(4 * l) - 1.25 * e * e * Math.sin(2 * M));
  const sec = ((timestamp % 86400) + 86400) % 86400;
  const ha = rad(((sec / 60 + eqt + 4 * lon) % 1440) / 4 - 180), la = rad(lat);
  const el = Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha));
  return [deg(Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(la) - Math.tan(dec) * Math.cos(la))) + 180, deg(el) + correction];
}

function localOffset(timestamp, zone) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date(timestamp * 1000));
  const v = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return Date.UTC(+v.year, +v.month - 1, +v.day, +v.hour, +v.minute, +v.second) / 1000 - timestamp;
}

function findRow(rows, timestamp) {
  let low = 0, high = rows.length;
  while (low < high) { const mid = (low + high) >> 1; if (rows[mid][0] <= timestamp) low = mid + 1; else high = mid; }
  return Math.max(0, low - 1);
}

function etatsDe(motors, sensors, sansLum) { // textes de l'accueil : position de garage P0 à P3, nuage avec ou sans suivi de l'azimut
  const etats = { ...ETATS_ESP }, pg = Number(motors.ChoixPos_PourGarage);
  if (pg >= 1 && pg <= 4) etats.nuit = `🅿 En position de garage P${pg - 1}`;
  if (sensors.DureeDepuisPositionNuage != null) etats.plat = Number(motors.TypeDeSuivi) !== 4 && Number(motors.TypeDeSuivi) !== 3 && Number(sensors.DureeDepuisPositionNuage) > 0 && !sansLum ? "▬ Position nuage, suivi de l'azimut" : "▬ En position face aux nuages"; // réglages inconnus : « À plat »
  return etats;
}

const powers = energy => (energy?.channels || (energy ? [energy] : [])).map(c => Math.max(0, Number(c.power) || 0));

// relevés gardés par l'ESP ou rebâtis avec les points MQTT (format de /data_stats_lum.json)
function parseTracker(payload, zone, today) {
  const { samples: raw, static: stat = {}, sensors = {}, motors = {} } = payload;
  const Z = raw.Z || "", C = String(raw.C || "").split(",").map(Number), K = String(raw.K || "");
  const stride = Number(raw.I) > 0 && Z.length === Number(raw.I) * 8 ? 8 : 4, avecW = stride === 8;
  const nz = Math.floor(Z.length / stride), sansLum = !C.some(v => v > 0);
  const base = Number(raw.J) || Math.floor(Number(stat.DATE_UTC || Date.now() / 1000) / 86400) * 86400;
  const D = Number(raw.D ?? (Number(stat.debutReel) * 3600 - 1800)), F = Number(raw.F ?? (Number(stat.finReel) * 3600 + 1800));
  const start = base + D, end = base + F, pas = Math.max(10, Math.floor((F - D) / 1079)); // comme le firmware : 10 s au moins
  const history = payload.history_rows || [];
  const extra = ts => { if (!history.length) return {}; const r = history[findRow(history, ts)]; return r && Math.abs(r[0] - ts) < 120 ? r[1] : {}; }; // vent, météo, compteurs : historique HA du moment
  const pts = Array.from({ length: nz }, (_, k) => {
    const o = Z.substr(k * stride, stride);
    if (o.length < 4 || o.startsWith("FF")) return null; // FF = rien de gardé
    const t = start + k * pas, attrs = extra(t);
    return { t, az: parseInt(o.slice(0, 2), 16) * 1.5, el: parseInt(o.slice(2, 4), 16) / 2, w: avecW ? [parseInt(o.slice(4, 8), 16)] : powers(attrs.energy), v: sansLum ? null : C[k], attrs };
  });
  const tranche = s => parseInt(K.substr(Math.floor((s - start) / 300) * 4, 2), 16) || 0; // bilan de 5 min : 128 = ombre connue
  const optim = Number(sensors.OptimProdDesactivee) !== 1 && Number(sensors.DureeDepuisPositionNuage) > 0 && Number(sensors.OptimConfig) > 0;
  const combine = Number(motors.TypeDeSuivi) === 4;
  const etats = etatsDe(motors, sensors, sansLum);
  const alerts = String(payload.messages || "").split("|").filter(Boolean).map(text => {
    const match = /^(\d\d)\/(\d\d)\/(\d{4})\s+(\d\d):(\d\d):(\d\d)\s+-\s+(.*)/.exec(text);
    if (!match) return null;
    const [, dd, mm, yyyy, hh, mi, ss, message] = match;
    const naive = Date.UTC(+yyyy, +mm - 1, +dd, +hh, +mi, +ss) / 1000; // heure locale du traqueur -> UTC
    return { ts: naive - localOffset(naive, zone), ...savedMessage(message) };
  }).filter(Boolean);
  const names = String(sensors.JSY_Libelles || "Canal 1|Canal 2").split("|");
  return { source: "tracker", start, end, msgEnd: base + 86400, passe: Number(raw.J) > 0 && payload.day !== today,
    pts, unit: s => s < start ? -1 : Math.min(Math.floor((s - start) / pas), nz - 1), ombre: s => tranche(s) >= 128,
    stat, motors, etats, avecW, names, alerts, combine,
    mode: "Suivi " + (optim ? "optimisé" : Number(sensors.TypeCapteurSolaire) < 2 ? "par LDR" : "par calcul astro"),
    position: { latitude: Number(sensors.latitude), longitude: Number(sensors.longitude) },
    correction: 1.76 / 60 * Math.sqrt(Math.max(0, Number(sensors.Altitude_site_m) || 0)) };
}

// sans point du traqueur ce jour-là : historique HA
function parseHistory(payload, today) {
  const { static: stat = {}, sensors = {}, motors = {} } = payload; // réglages du fichier de config importé, sinon rien
  const rows = (payload.rows || []).filter(([, a]) => Number.isFinite(a?.tracker_azimuth) && Number.isFinite(a?.tracker_elevation));
  const lux = a => Number.isFinite(a.replay_light) ? a.replay_light : a.brightness_unit === "lux" && Number.isFinite(a.brightness) ? a.brightness : null;
  const pts = rows.map(([t, a]) => ({ t, az: a.tracker_azimuth, el: a.tracker_elevation, w: powers(a.energy), v: lux(a) === null ? null : lux(a) / 4, ombre: Boolean(a.shadow_known), attrs: a }));
  const alerts = [];
  let prior = "", priorJournal = "";
  for (const [ts, a] of rows) {
    const message = String(a.message || "").trim();
    if (message && message !== prior) alerts.push({ ts, label: message, n: Number(a.message_color) === 1 ? 4 : 2, color: Number(a.message_color) === 1 ? "#f44336" : "#ff9800" });
    prior = message;
    const journal = String(a.mqtt_event_j || "");
    if (journal && journal !== priorJournal) alerts.push({ ts, ...savedMessage(journal.replace(/^\d\d\/\d\d\/\d{4}\s+\d\d:\d\d:\d\d\s+-\s+/, "")) });
    priorJournal = journal;
  }
  const last = rows.findLast(([, a]) => a.energy)?.[1].energy;
  const names = (last?.channels || (last ? [last] : [])).map((c, i) => c.label || `Canal ${i + 1}`);
  return { source: "ha", start: rows[0]?.[0], end: rows.at(-1)?.[0], msgEnd: (rows.at(-1)?.[0] ?? 0) + 60, passe: payload.day !== today,
    pts, unit: s => rows.length && s >= rows[0][0] ? findRow(rows, s) : -1, gap: (k, s) => s - pts[k].t > MAX_GAP, ombre: (s, p) => Boolean(p?.ombre),
    stat, motors, etats: etatsDe(motors, sensors, !pts.some(p => p.v > 0)), avecW: false, names, alerts, combine: Number(motors.TypeDeSuivi) === 4, mode: "Historique Home Assistant",
    position: payload.position ? { latitude: Number(payload.position.latitude), longitude: Number(payload.position.longitude) } : null,
    correction: 1.76 / 60 * Math.sqrt(Math.max(0, Number(sensors.Altitude_site_m) || 0)) };
}

async function loadQuarterWeather(position) { // météo en ligne au quart d'heure, comme le film de l'ESP
  const lat = Number(position?.latitude), lon = Number(position?.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const rounded = value => (Math.round(value * 20) / 20).toFixed(2);
  const params = new URLSearchParams({ latitude: rounded(lat), longitude: rounded(lon),
    minutely_15: "cloud_cover,precipitation,wind_speed_10m,relative_humidity_2m,wind_direction_10m,temperature_2m,pressure_msl,weather_code,is_day",
    past_days: "10", forecast_days: "1", timezone: "GMT", timeformat: "unixtime" });
  const response = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`);
  if (!response.ok) throw new Error(`Open-Meteo ${response.status}`);
  return quarts((await response.json()).minutely_15);
}

function quarts(z) { // minutely_15 d'Open-Meteo, en ligne ou gardé dans l'archive du jour
  if (!Array.isArray(z?.time)) return null;
  return new Map(z.time.map((t, i) => [t, { nuages: z.cloud_cover?.[i], pluie: z.precipitation?.[i], vent: z.wind_speed_10m?.[i], hum: z.relative_humidity_2m?.[i],
    dir: z.wind_direction_10m?.[i], temp: z.temperature_2m?.[i], pres: z.pressure_msl?.[i], code: z.weather_code?.[i], jour: z.is_day?.[i] }]));
}

function dateCourte(day) { return new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`)); }

function clock(timestamp, zone) {
  return new Intl.DateTimeFormat("fr-FR", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(timestamp * 1000));
}

const style = `
  :host{position:fixed;inset:0;z-index:9999;display:grid;place-items:center;background:#1a2538;color:#eef6f2;font:14px Arial,sans-serif} /* fond de toutes les pages du traqueur */
  *{box-sizing:border-box}[hidden]{display:none!important}
  .shell{width:min(980px,100vw);max-height:100dvh;overflow:auto;background:#131d28;border:1px solid #ffffff2a;border-radius:12px;padding:8px 16px;box-shadow:0 20px 70px #000b}
  button{font:inherit;color:#cfd9de;background:transparent;border:0;cursor:pointer}
  .film-titre{display:flex;align-items:center;gap:8px;margin:0 0 4px;height:30px;font-size:18px;font-weight:400;white-space:nowrap}
  .film-titre svg{width:24px;height:24px}.film-mode{margin-left:auto;color:#ffcd82;font-weight:400;font-size:13px}
  .film-fermer{font-size:20px;line-height:1;padding:2px 6px;color:#fff}
  .film-bande{margin-bottom:3px;padding:1px 6px;border-radius:4px;text-align:center;font-size:12px;line-height:16px;min-height:16px}
  .film-bande.vide{visibility:hidden}.film-bande[data-k="1"]{background:#f44336;color:#fff}.film-bande[data-k="2"]{background:#ffeb3b;color:#000}.film-bande[data-k="3"]{background:#2196F3;color:#fff}
  .scene{position:relative;border-radius:4px;overflow:hidden}.scene flore-solaris-card{display:block}
  .film-heure{position:absolute;top:6px;left:6px;z-index:3;padding:4px 8px 5px;background:#122126eb;border:1px solid #d5edf152;border-radius:8px;color:#e7f2ee;pointer-events:none}
  .film-heure strong{display:block;font-size:26px;line-height:1;font-variant-numeric:tabular-nums}
  .film-bandeau{position:relative;display:flex;flex-wrap:nowrap;white-space:nowrap;align-items:center;gap:6px 8px;padding:8px 0;min-height:44.5px;border-bottom:1px solid #ffffff14}
  .film-vitesses{display:flex;flex:0 1 auto;min-width:0;overflow-x:auto;scrollbar-width:none;font-size:13px;border:1px solid #ffffff2a;border-radius:4px}
  .film-vitesses button{flex:none;padding:3px 8px;color:#cfd9de}.film-vitesses button:hover{background:#26323e;color:#fff}
  .film-vitesses .film-v-actif{background:#26323e;color:#fff;box-shadow:inset 0 -2px #4CAF50}
  .film-ciel{margin-left:auto;min-width:0;overflow:clip;white-space:nowrap;text-overflow:ellipsis;font-size:13px;color:#dfe9ee}.film-ciel:empty{display:none}
  .film-estime{font-style:italic;opacity:.75}.film-atm{display:inline-flex;align-items:center;gap:2px;margin-left:8px;white-space:nowrap}.film-atm svg{width:12px;height:12px;color:#a9dec9}
  .film-lecteur{display:flex;align-items:center;gap:8px;padding:24px 0 4px}
  .film-commandes{display:flex;flex-direction:column;align-items:stretch;gap:4px;flex:0 0 46px}.film-commandes-bas{display:flex;gap:2px}
  .film-lire{width:46px;height:46px;padding:0;font-size:20px;background:#1d2a37;color:#e3eaee;border:1px solid #ffffff33;border-radius:4px}
  .film-vitesse,.film-direct{flex:1;padding:2px 0;min-width:0;min-height:22px;font-size:12px;background:#1d2a37;border:1px solid #ffffff2a;border-radius:4px}
  .film-vitesse{font-size:18px;font-weight:900;line-height:1;letter-spacing:-1px;color:#fff}
  .film-rec{display:inline-block;width:10px;height:10px;border-radius:50%;background:#ff5a4f;opacity:.55;vertical-align:-1px}
  .film-direct-actif .film-rec{opacity:1;animation:film-pulse 1.2s ease-in-out infinite}
  @keyframes film-pulse{0%,100%{box-shadow:0 0 0 0 #ff5a4f99}50%{box-shadow:0 0 0 5px #ff5a4f00;opacity:.6}}
  .film-piste{--piste:100px;position:relative;flex:1 1 200px;min-width:0;height:var(--piste);margin-bottom:16px}
  .film-piste svg{position:absolute;inset:0;width:100%;height:100%;border-radius:4px}
  .film-piste input{position:absolute;inset:0;width:100%;height:100%;margin:0;background:transparent;-webkit-appearance:none;appearance:none;cursor:pointer}
  .film-piste input::-webkit-slider-runnable-track{height:var(--piste);background:transparent}
  .film-piste input::-webkit-slider-thumb{-webkit-appearance:none;width:4px;height:var(--piste);background:#ff5a4f;box-shadow:0 0 0 1px #0b1118}
  .film-piste input::-moz-range-track{height:var(--piste);background:transparent}
  .film-piste input::-moz-range-thumb{width:4px;height:var(--piste);border:0;border-radius:0;background:#ff5a4f}
  .film-heures,.film-meteo{position:absolute;left:0;right:0;height:16px;font-size:11px;color:#9fb0ba}
  .film-heures{top:calc(var(--piste) + 2px)}.film-meteo{top:-19px;font-size:13px}
  .film-heures span,.film-meteo span{position:absolute;transform:translateX(-50%)}
  .film-meteo span{opacity:.45}.film-meteo .film-meteo-ici{opacity:1;transform:translateX(-50%) scale(1.35)}
  .film-bilan{padding:4px 0 6px}
  .film-barre{display:flex;height:14px;border-radius:3px;overflow:hidden;background:#0b1118;font-size:10px;line-height:14px;color:#dfe9ee}
  .film-barre span{height:100%;overflow:hidden;white-space:nowrap;text-align:center;text-shadow:0 1px 2px #0008}
  .film-bilan-texte:empty{display:none}
  .film-prod-ligne{font-size:12px;color:#cfd9de;margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .film-prod-ligne b{color:#fff;font-weight:600}.film-prod-ligne i{font-style:normal}
  .film-pic{cursor:pointer;text-decoration:underline dotted #ffffff80;text-underline-offset:2px}
  .film-filtre{display:flex;align-items:center;gap:8px;padding:6px 0;border-top:1px solid #ffffff17}
  .film-filtre button{padding:3px 7px}.film-filtre button[disabled]{opacity:.35;cursor:default}.film-filtre i{font-style:normal}
  .film-rond{display:inline-block;width:10px;height:10px;border-radius:50%;vertical-align:-1px}.film-tri{width:13px;height:13px;vertical-align:-2px}
  .film-filtre .film-v-actif .film-fmot{display:inline!important}
  .film-journal{position:relative;max-height:220px;overflow-y:auto;scrollbar-color:#5b6d74 transparent;scrollbar-width:thin;margin:0;padding:0;list-style:none;font-size:14px}
  .film-journal:empty{display:none}
  .film-journal li{cursor:pointer;padding:6px 10px 6px calc(10px + 3.4em);text-indent:-3.4em;border-bottom:1px solid #ffffff17}
  .film-journal li:hover{background:#1d2a37}.film-journal li.film-actif{background:#26323e;color:#fff}
  .film-journal b{display:inline-block;width:3.4em;text-indent:0;font-variant-numeric:tabular-nums}
  .film-journal[data-f="suivi"] li:not([data-s]),.film-journal[data-f="1"] li:not([data-n="1"]),.film-journal[data-f="2"] li:not([data-n="2"]),.film-journal[data-f="3"] li:not([data-n="3"]),.film-journal[data-f="4"] li:not([data-n="4"]){display:none}
  .film-pastille{display:inline-block;width:1.25em;height:1.25em;line-height:calc(1.25em - 3px);border-radius:50%;border:1.5px solid #9e9e9e;text-align:center;font-size:11px;font-weight:700;color:#cfd9de;text-indent:0;vertical-align:1px}
  .film-pastille.film-plein{background:#9e9e9e;color:#141c24}
  .film-ico{width:1em;height:1em;vertical-align:-0.15em;margin-right:2px}
  .film-hach{display:inline-block;width:.85em;height:.85em;vertical-align:-.08em;border:1px solid #2196F3;border-radius:2px;background:repeating-linear-gradient(45deg,#2196F3 0 1.5px,transparent 1.5px 3.5px)}
  .film-message{color:#e6bc7e;font-size:12px;min-height:1em;margin:4px 0}
  .live3d-tools{display:flex;align-items:end;gap:2px} /* sous la 3D, à côté du jour, comme le film de l'ESP */
  .live3d-camera{position:relative}
  .live3d-camera summary,.live3d-views{border-radius:5px;background:#122126df;color:#f2f7f4;padding:4px 5px}
  .live3d-camera summary{display:grid;place-items:center;cursor:pointer;list-style:none}.live3d-camera summary::-webkit-details-marker{display:none}
  .live3d-views{position:absolute;top:calc(100% + 6px);left:50%;transform:translateX(-50%);z-index:5;display:flex;gap:2px;background:#122126!important;border:1px solid #d5edf152;box-shadow:0 6px 16px #000c}
  .live3d-views button{min-width:39px;min-height:41px;border:0;border-radius:4px;background:transparent;color:inherit;white-space:nowrap}
  .live3d-views button[aria-pressed="true"]{background:#274643}
  .film-deplier{width:100%;padding:0;font-size:13px;line-height:22px;color:#cfd9de;border-top:1px solid #ffffff17}
  .film-journal.ouverte{max-height:none;overflow:visible}
  @media(max-width:600px){.film-journal:not(.ouverte){max-height:100px}} /* téléphone : liste pliée à 3 lignes, la ligne en cours reste visible ; « Tout voir » l'ouvre */
  .film-place{display:none;margin-left:auto;padding:2px 6px;color:#cfd9de}.film-place svg{width:18px;height:18px;vertical-align:middle}
  :host(.film-large) .shell{width:100vw;height:100dvh;max-height:none;border-radius:0} /* Large : toute la largeur, comme le film de l'ESP */
  @media(min-width:900px){ /* Large sur ordinateur : la liste à droite sur toute la hauteur, ou dessous au choix */
    :host(.film-large:not(.liste-dessous)) .shell{display:grid;grid-template-columns:minmax(0,1fr) 300px;grid-template-rows:auto auto minmax(0,1fr) auto auto auto;column-gap:12px;align-content:start}
    :host(.film-large:not(.liste-dessous)) .shell>*{grid-column:1}
    :host(.film-large:not(.liste-dessous)) .shell>.film-titre{grid-column:1/3}
    :host(.film-large:not(.liste-dessous)) .shell>.film-liste{grid-column:2;grid-row:2/-1;min-height:0;display:flex;flex-direction:column}
    :host(.film-large:not(.liste-dessous)) .film-liste .film-journal{flex:1 1 auto;max-height:none}
    :host(.film-large:not(.liste-dessous)) .film-fmot,:host(.film-large:not(.liste-dessous)) .film-deplier{display:none}
    :host(.film-large) .film-place{display:inline-block}
  }
  .film-jours-liste{display:none;-webkit-appearance:none;appearance:none;border:0;border-radius:0;font-size:13px;padding:3px 17px 3px 4px;color:#fff;box-shadow:inset 0 -2px #4CAF50;cursor:pointer;background:#26323e url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 6'%3E%3Cpath d='M0 0h10L5 6z' fill='%23fff'/%3E%3C/svg%3E") no-repeat right 5px center/8px 5px}
  @media(max-width:600px){.film-jours{display:none}.film-jours-liste{display:inline-block}} /* téléphone : jour choisi dans une liste, comme le film de l'ESP */
  .film-vitesses .film-jours-plus{border-left:1px solid #ffffff2a}
  .film-cal{position:absolute;top:100%;left:0;z-index:5;width:300px;padding:10px;background:#131d28;border:1px solid #ffffff2a;border-radius:10px;box-shadow:0 10px 30px #000a;font-size:13px;white-space:normal}
  .film-cal-tete{display:flex;justify-content:space-between;align-items:center;margin:0 0 8px}.film-cal-tete button{padding:0 10px;font-size:16px;color:#cfd9de}.film-cal-tete button:disabled{visibility:hidden}
  .film-cal-grille{display:grid;grid-template-columns:repeat(7,1fr);gap:3px;text-align:center;font-size:12px}.film-cal-grille b{color:#7d8b96;font-weight:400}
  .film-cal-grille button,.film-cal-grille i{padding:5px 0;border-radius:4px;font-style:normal;font-size:12px}.film-cal-grille button{background:#26323e;color:#fff}.film-cal-grille button:hover{box-shadow:inset 0 0 0 1px #4CAF50}
  .film-cal-grille i{color:#4a5560}.film-cal-grille .film-v-actif{background:#4CAF50}
  :host(.jours-liste) .film-jours{display:none}:host(.jours-liste) .film-jours-liste{display:inline-block} /* les 10 jours ne tiennent pas sur la ligne : la même liste */
  @media(max-width:600px){.shell{padding:6px 8px;border-radius:0}.film-fmot,.film-ico{display:none}.film-bande{font-size:11px;line-height:15px;min-height:15px}}
  /* page en direct : le film sous la 3D de la carte, sans titre ni 3D à lui ; détails du traqueur entre le bilan et le journal */
  :host(.integre){position:static;inset:auto;z-index:auto;display:block;place-items:normal;background:none} /* place-items du Replay : centrerait et rétrécirait le film */
  :host(.integre) .shell{width:auto;max-height:none;overflow:visible;background:none;border:0;border-radius:0;box-shadow:none;padding:0 10px}
  :host(.integre) .film-titre,:host(.integre) .film-bande,:host(.integre) .scene,:host(.integre) [data-plein="large"]{display:none!important}
  :host(.integre) .film-reglages-menu{flex-direction:column;align-items:stretch;min-width:190px}
  .film-canaux{display:contents}.film-spot{display:none}:host(.integre) .film-spot{display:inline-block}
  @media(max-width:400px){.film-titre{font-size:19px;gap:6px}.film-ciel{font-size:12px}.film-mot,.film-atm-pres{display:none}.film-atm{margin-left:5px}.film-heure{padding:2px 5px 3px}.film-heure strong{font-size:19px}.film-journal{font-size:13px}}
`;

const FILTRE = `<button type="button" class="film-v-actif" data-f="tout">Tout</button><button type="button" data-f="suivi" title="Suivi"><span class="film-rond" style="background:#4CAF50"></span><span class="film-fmot"> Suivi</span> <i></i></button><button type="button" data-f="4" title="Alertes"><svg class="film-tri" viewBox="0 0 24 24"><polygon points="12,2 23,21 1,21" fill="#f44336"/><text x="12" y="18" text-anchor="middle" font-size="13" font-weight="bold" fill="#fff">!</text></svg><span class="film-fmot"> Alertes</span> <i></i></button><button type="button" data-f="3" title="À traiter"><span class="film-rond" style="background:#f44336"></span><span class="film-fmot"> À traiter</span> <i></i></button><button type="button" data-f="2" title="À surveiller"><span class="film-rond" style="background:#ff9800"></span><span class="film-fmot"> À surveiller</span> <i></i></button><button type="button" data-f="1" title="Pour info"><span class="film-rond" style="background:#2196F3"></span><span class="film-fmot"> Pour info</span> <i></i></button>`;
const CLE_FILTRE = "flore_solaris_film_filtre", CLE_LARGE = "flore_solaris_film_large", CLE_LISTE = "flore_solaris_film_liste", CLE_CANAUX = "flore_solaris_film_canaux";

class FloreSolarisReplay extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" }).innerHTML = `<style>${style}</style><main class="shell" role="dialog" aria-modal="true" aria-label="Replay">
      <h3 class="film-titre"><svg viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="#8de2bb" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 2.6-6.4"/><path d="M3 3v5h5"/></g><path d="M10 8.5v7l6-3.5z" fill="#8de2bb"/></svg>
        Replay<span class="film-mode"></span><button class="film-fermer" type="button" aria-label="Fermer">✕</button></h3>
      <div class="film-bande vide"></div>
      <div class="scene"><div class="film-heure"><strong class="time">--:--</strong></div></div>
      <div class="film-bandeau"><span class="film-vitesses film-jours"></span><select class="film-jours-liste" aria-label="Jour"></select><div class="film-cal" hidden></div><div class="live3d-tools">
        <details class="live3d-camera film-reglages" hidden>
          <summary title="Production affichée"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg></summary>
          <div class="live3d-views film-reglages-menu"><span class="film-canaux"></span><slot name="cartouches"></slot></div>
        </details>
        <details class="live3d-camera">
          <summary title="Caméra"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="12" cy="12" r="3.5"/></svg></summary>
          <div class="live3d-views film-vues"><button type="button" data-view="front" aria-pressed="false">Face</button><button type="button" data-view="home" aria-pressed="true">0</button><button type="button" data-view="rear" aria-pressed="false">Dos</button><button type="button" data-tilt="-4">↓</button><button type="button" data-tilt="4">↑</button><button type="button" class="film-spot" title="Spot">💡</button></div>
        </details>
        <details class="live3d-camera film-plein-menu">
          <summary title="Grand écran"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg></summary>
          <div class="live3d-views film-plein"><button type="button" data-plein="large" aria-pressed="false">Large</button><button type="button" data-plein="ecran" aria-pressed="false">Plein écran</button></div>
        </details>
      </div><span class="film-ciel"></span></div>
      <div class="film-lecteur">
        <div class="film-commandes"><button type="button" class="film-lire" title="Lecture">▶</button>
          <div class="film-commandes-bas"><button type="button" class="film-vitesse" title="Avance rapide">››</button><button type="button" class="film-direct" title="Direct"><span class="film-rec"></span></button></div></div>
        <div class="film-piste"><div class="film-meteo"></div><svg class="film-courbe" preserveAspectRatio="none" aria-hidden="true"></svg>
          <input type="range" class="film-curseur" min="0" max="1" step="1" value="0" aria-label="Minute"><div class="film-heures"></div></div>
      </div>
      <section class="film-bilan"><div class="film-barre"></div><div class="film-bilan-texte"></div></section><slot name="details"></slot>
      <div class="film-liste"><div class="film-filtre"><span class="film-vitesses">${FILTRE}</span><button type="button" class="film-place" title="Liste à droite ou sous la 3D"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="16" rx="2"/><path class="film-place-v" d="M15 4v16"/><path class="film-place-h" d="M3 14h18" style="display:none"/></svg></button></div>
      <ul class="film-journal"></ul><button type="button" class="film-deplier">▾ Tout voir</button></div><p class="film-message"></p>
    </main>`;
    this.$ = selector => this.shadowRoot.querySelector(selector);
    this.$(".film-fermer").onclick = () => this.remove();
    this.$(".film-lire").onclick = () => this.lire();
    this.$(".film-direct").onclick = () => this.passeEnDirect(true);
    this.$(".film-vitesse").onclick = () => this.choisit((this.nv + 1) % VITESSES.length);
    this.$(".film-curseur").oninput = () => {
      if (!this.minutes) return;
      const s = (this.data.m0 + Number(this.$(".film-curseur").value)) * 60;
      if (s >= this.maintenant() - 60 && !this.data.passe) return this.passeEnDirect(true);
      if (this.direct) this.passeEnDirect(false);
      this.t = s; this.avant = performance.now(); this.affiche();
    };
    this.$(".film-journal").onclick = e => { const li = e.target.closest("li[data-i]"); if (li) { this.choisie = li; if (this.direct) this.passeEnDirect(false); this.t = (this.data.m0 + Number(li.dataset.i)) * 60; this.affiche(); } };
    this.$(".film-bilan-texte").onclick = e => { const pic = e.target.closest(".film-pic"); if (pic) { this.choisie = null; if (this.direct) this.passeEnDirect(false); this.t = Number(pic.dataset.s); this.affiche(); } };
    this.$(".film-filtre").onclick = e => { const b = e.target.closest("button[data-f]"); if (b && !b.disabled) { localStorage.setItem(CLE_FILTRE, b.dataset.f); this.majFiltre(); } };
    // boutons sous la 3D, comme le film de l'ESP : caméra (boutons de la carte 3D), grand écran, production affichée
    this.$(".film-vues").onclick = e => {
      const b = e.target.closest("button"), carte = this.card?.shadowRoot; if (!b || !carte) return;
      if (b.classList.contains("film-spot")) { carte.querySelector(".spot-toggle")?.click(); b.setAttribute("aria-pressed", carte.querySelector(".spot-toggle")?.getAttribute("aria-pressed") || "false"); return; } // page en direct : spot de la carte
      carte.querySelector(b.dataset.view ? `[data-view="${b.dataset.view}"]` : `[data-tilt="${b.dataset.tilt}"]`)?.click();
      this.$(".film-vues").querySelectorAll("[data-view]").forEach(x => x.setAttribute("aria-pressed", carte.querySelector(`[data-view="${x.dataset.view}"]`)?.getAttribute("aria-pressed") || "false"));
    };
    const large = on => { this.classList.toggle("film-large", on); this.$('[data-plein="large"]').setAttribute("aria-pressed", String(on)); if (on) localStorage.setItem(CLE_LARGE, "1"); else localStorage.removeItem(CLE_LARGE); };
    this.$('[data-plein="ecran"]').hidden = !this.requestFullscreen; // iPhone : Safari ne permet pas le plein écran
    this.$(".film-plein").onclick = e => { // Large : toute la largeur, retenu ; Plein écran : la même chose sans les barres du navigateur
      const b = e.target.closest("button"); if (!b) return; this.$(".film-plein-menu").open = false;
      if (b.dataset.plein === "large") { if (document.fullscreenElement) { document.exitFullscreen().catch(() => {}); large(true); } else large(!this.classList.contains("film-large")); }
      else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else if (this.integre) this.card.requestFullscreen?.().catch(() => {}); // page en direct : la carte entière, 3D comprise
      else { large(true); this.requestFullscreen().catch(() => {}); }
    };
    this._plein = () => this.$('[data-plein="ecran"]').setAttribute("aria-pressed", String(!!document.fullscreenElement && document.fullscreenElement === (this.integre ? this.card : this)));
    large(localStorage.getItem(CLE_LARGE) === "1");
    const place = d => { this.classList.toggle("liste-dessous", d); this.$(".film-place-v").style.display = d ? "none" : ""; this.$(".film-place-h").style.display = d ? "" : "none"; }; // ordinateur, Large : liste à droite ou dessous, retenu
    place(localStorage.getItem(CLE_LISTE) === "dessous");
    this.$(".film-place").onclick = () => { const d = !this.classList.contains("liste-dessous"); localStorage.setItem(CLE_LISTE, d ? "dessous" : "droite"); place(d); };
    this.$(".film-deplier").onclick = () => { const o = this.$(".film-journal").classList.toggle("ouverte"); this.$(".film-deplier").textContent = o ? "▴ Réduire" : "▾ Tout voir"; };
    this.canaux = JSON.parse(localStorage.getItem(CLE_CANAUX) || "[true,true]"); // canaux affichés : les deux, un seul ou aucun
    this.$(".film-canaux").onclick = e => { const b = e.target.closest("button[data-c]"); if (!b) return; const c = Number(b.dataset.c); this.canaux[c] = !this.canaux[c]; localStorage.setItem(CLE_CANAUX, JSON.stringify(this.canaux)); b.setAttribute("aria-pressed", String(this.canaux[c])); this.lastMinute = null; this.affiche(); };
    this._key = event => { if (event.key !== "Escape") return; const cal = this.$(".film-cal"); if (!cal.hidden) cal.hidden = true; else if (!this.integre) this.remove(); }; // Échap ferme d'abord le calendrier
    this.cache = new Map();
    this.lecture = false; this.direct = false;
    this.choisit(1);
  }

  connectedCallback() { document.addEventListener("keydown", this._key); document.addEventListener("fullscreenchange", this._plein); if (this.direct) this.passeEnDirect(true); } // retour sur la page : le direct reprend
  disconnectedCallback() { document.removeEventListener("keydown", this._key); document.removeEventListener("fullscreenchange", this._plein); cancelAnimationFrame(this.frame); clearInterval(this.minuterie); }

  choisit(k) { this.nv = k; this.vitesse = VITESSES[k][0]; this.$(".film-vitesse").textContent = VITESSES[k][1]; }

  async setup(hass, config, carte = null) { // carte : celle de la page en direct (film intégré dessous)
    this.hass = hass; this.config = config; this.entity = config.entity; this.integre = !!carte;
    this.classList.toggle("integre", this.integre);
    this.original = hass.states[this.entity];
    if (!this.original) { this.$(".film-message").textContent = "Traqueur introuvable."; return; }
    this.zone = hass.config?.time_zone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const card = carte || document.createElement("flore-solaris-card");
    if (!carte) card.setConfig({ ...config, replay_mode: true, weather_picker: false });
    card.shadowRoot.append(Object.assign(document.createElement("style"), { textContent: (carte
      ? ".replay-open,.local-weather,.weather-tracker{display:none!important}:host(:fullscreen){overflow:auto;background:#1a2538}"
        + ".film-heure{position:absolute;top:6px;left:6px;z-index:3;padding:4px 8px 5px;background:#122126eb;border:1px solid #d5edf152;border-radius:8px;color:#e7f2ee;pointer-events:none}.film-heure strong{display:block;font-size:26px;line-height:1;font-variant-numeric:tabular-nums}" // heure du film sur la 3D, comme le traqueur // page en direct : météo du moment sur la ligne du film, plus de bouton Replay
      : "ha-card>header,ha-card>footer>:not(.production-overflow),.tracker-controls,.replay-open,.tracker-details,.local-weather,.weather-tracker{display:none!important}"
      + "ha-card>footer:not(:has(.production-overflow .production-screens:not([hidden]))){display:none!important}") // production sans place dans la scène : sous le paysage, comme le film de l'ESP
      + ".stage .marker span{width:15px;height:15px;line-height:12px;padding:0;box-sizing:border-box;border-radius:50%;border:1.5px solid #ffbd82;text-align:center;color:#ffbd82;background:#000a;font-size:9px;font-weight:700}.stage .marker span.film-plein{background:#ffbd82;color:#3a2418}" // butées : lettre ronde du film de l'ESP, pleine = fin de course câblée ou Hall
      + ":host([data-trou]) .tracker-view{opacity:.25}" // pas de relevé : image grisée, comme w3-opacity-max du film de l'ESP
      + ".camera-toggle,.views{display:none!important}" // caméra : boutons sous la 3D, comme le film de l'ESP
      + ".compass-prefix,.compass-legend{display:none!important}.compass .compass-dial{width:54px}.compass .compass-heading{font-size:11px;font-weight:700}" // boussole du film : « 186° | 24° », sans légende
      + ".instruments{width:88px!important}.wind-screen .windsock{width:100%!important}" // cartouches de 88 px, manche à air sur toute la largeur
      + ".energy-screen[data-canal] .energy-channel::before{content:'● '}.energy-screen[data-canal='0'] .energy-channel::before{color:yellow}.energy-screen[data-canal='1'] .energy-channel::before{color:#229fd5}" })); // point de couleur du canal
    card._energyGauges?.forEach((g, c) => { g.dataset.canal = c; });
    if (carte) { // page en direct : détails du traqueur entre le bilan et le journal, cases des cartouches dans le menu éclair
      const details = carte.shadowRoot.querySelector(".tracker-details"), cases = carte.shadowRoot.querySelector(".overlay-settings");
      details.slot = "details"; cases.slot = "cartouches"; this.append(details, cases);
      const heure = this.$(".film-heure"); carte.shadowRoot.querySelector(".stage").append(heure); this.heure = heure.querySelector(".time"); // heure en haut à gauche de la 3D
      this.card = card; return this.jours();
    }
    card._refreshForecast = () => {};
    this.$(".scene").append(card); this.card = card;
    return this.jours();
  }

  async jours() { // les 10 jours de l'historique HA, puis les jours archivés par l'appli (calendrier)
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: this.zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
    const localDate = Object.fromEntries(parts.map(part => [part.type, part.value]));
    const noon = Date.UTC(+localDate.year, +localDate.month - 1, +localDate.day, 12);
    this.days = Array.from({ length: 10 }, (_, i) => new Date(noon - i * 86400000).toISOString().slice(0, 10));
    const nom = (day, i) => i === 0 ? "Aujourd'hui" : i === 1 ? "Hier" : i === 2 ? "Avant-hier" : `Il y a ${i} jours`; // même langage que le traqueur
    const archives = (await this.hass.callApi("GET", `flore_solaris/replay/${encodeURIComponent(this.entity)}`).catch(() => null))?.days || [];
    this.dispo = new Set([...this.days, ...archives]);
    const vus = this.vus = this.integre ? 3 : this.days.length; // page en direct : 3 boutons puis « Plus… », comme la maquette validée
    const autres = this.dispo.size > vus;
    this.$(".film-jours").innerHTML = this.days.slice(0, vus).map((day, i) => `<button type="button" data-day="${day}">${nom(day, i)}</button>`).join("")
      + (autres ? `<button type="button" class="film-jours-plus">Plus…</button>` : "");
    this.$(".film-jours-liste").innerHTML = this.days.slice(0, vus).map((day, i) => `<option value="${day}">${nom(day, i)}</option>`).join("")
      + (autres ? `<option value="autre">Autre jour…</option>` : "");
    this.$(".film-jours").onclick = event => { const button = event.target.closest("button"); if (button) button.dataset.day ? this.selectDay(button.dataset.day) : this.$(".film-cal").hidden ? this.calendrier() : this.$(".film-cal").hidden = true; }; // « Plus… » ouvre ou ferme
    this.$(".film-jours-liste").onchange = event => event.target.value === "autre" ? this.calendrier() : this.selectDay(event.target.value);
    const tient = this.tient = () => { this.classList.remove("jours-liste"); const j = this.$(".film-jours"), c = this.$(".film-ciel"); this.classList.toggle("jours-liste", j.scrollWidth > j.clientWidth || c.scrollWidth > c.clientWidth); };
    if (!this.suit) (this.suit = new ResizeObserver(tient)).observe(this.$(".shell")); // une seule fois, même au changement de jour
    await this.selectDay(this.days[0], !this.integre); // page en direct : aujourd'hui en direct tout de suite
  }

  async selectDay(day, ouverture = false, garde = false) { // garde : relecture d'aujourd'hui sans quitter le direct
    if (this.direct && !garde) this.passeEnDirect(false);
    this.lecture = false; this.$(".film-lire").textContent = "▶";
    this.day = day; if (!garde) this.$(".film-message").textContent = "Lecture des relevés…";
    this.$(".film-jours").querySelectorAll("button").forEach(b => b.classList.toggle("film-v-actif", b.dataset.day === day));
    const rang = this.days.indexOf(day), ailleurs = rang < 0 || rang >= this.vus, date = ailleurs ? dateCourte(day) : ""; // jour pris au calendrier : sa date sur « Plus… »
    const plus = this.$(".film-jours-plus"); if (plus) { plus.textContent = date || "Plus…"; plus.classList.toggle("film-v-actif", ailleurs); }
    const autre = this.$(".film-jours-liste option[value=autre]"); if (autre) autre.textContent = date || "Autre jour…";
    this.$(".film-jours-liste").value = ailleurs ? "autre" : day;
    this.$(".film-cal").hidden = true;
    try {
      let payload = this.cache.get(day);
      if (!payload) {
        payload = await this.hass.callApi("GET", `flore_solaris/replay/${encodeURIComponent(this.entity)}/${day}`);
        this.cache.set(day, payload); if (day === this.days[0]) this.charge = Date.now();
      }
      if (this.day !== day) return;
      const data = payload.source === "tracker" ? parseTracker({ ...payload, day }, this.zone, this.days[0]) : parseHistory({ ...payload, day }, this.days[0]);
      if (!data.pts.some(Boolean) || !(data.end > data.start)) {
        this.data = null; this.minutes = null;
        this.$(".film-message").textContent = "Aucun relevé de position pour ce jour.";
        for (const s of [".film-barre", ".film-bilan-texte", ".film-journal", ".film-courbe", ".film-heures", ".film-meteo"]) this.$(s).replaceChildren();
        return;
      }
      this.data = data; data.quarts = quarts(payload.weather);
      data.m0 = Math.ceil(data.start / 60); data.nb = Math.floor(data.end / 60) - data.m0 + 1;
      this.$(".film-mode").textContent = data.mode;
      this.$(".film-message").textContent = "";
      this.$(".film-curseur").max = String(data.nb - 1);
      this.$(".film-direct").hidden = data.passe;
      this.card.shadowRoot.querySelectorAll(".marker[data-marker]").forEach(e => { const k = e.dataset.marker, s = e.querySelector("span"); s.textContent = { east: "E", west: "O", north: "N", south: "S" }[k]; s.classList.toggle("film-plein", this.cabl(k === "north" || k === "south" ? 1 : 0)); });
      this.ciel = ""; this.cielHtml = null; this.lastMinute = null; this.choisie = null;
      this.construit();
      const noms = this.minutes[0].w.map((_, c) => escapeText(data.names[c] || "Canal " + (c + 1))); // éclair : un bouton par canal, caché sans production
      this.$(".film-reglages").hidden = !this.integre && !this.minutes.some(m => m.w.some(x => x > 0)); // page en direct : toujours, pour les cases des cartouches
      this.$(".film-canaux").innerHTML = noms.map((n, c) => `<button type="button" data-c="${c}" aria-pressed="${this.canaux[c] !== false}">${n}</button>`).join("");
      const lever = this.minutes.find(m => m.sel > 0);
      this.t = Math.max(data.m0 * 60, lever ? lever.s - 600 : data.m0 * 60); // 10 min avant le lever
      if (!data.passe && (!ouverture || !lever)) this.passeEnDirect(true); else this.affiche(); // aujourd'hui choisi ensuite : direct, comme l'ESP
      if (!this.weatherRequest && data.position) {
        this.weatherRequest = loadQuarterWeather(data.position).then(weather => {
          this.quarts = weather;
          if (this.isConnected && this.minutes) { this.dessinePiste(); this.ciel = ""; this.lastMinute = null; this.affiche(); } // vent et ciel de la météo : carte redessinée tout de suite
        }).catch(() => { this.quarts = null; });
      }
    } catch (error) { this.$(".film-message").textContent = `Relevés indisponibles : ${error.message || error}`; }
  }

  calendrier(mois = this.day.slice(0, 7)) { // mois « AAAA-MM » : jours gardés cliquables, les autres grisés
    const cal = this.$(".film-cal"), jours = [...this.dispo].sort(), [a, m] = mois.split("-").map(Number);
    const premier = new Date(Date.UTC(a, m - 1, 1)), total = new Date(Date.UTC(a, m, 0)).getUTCDate(), decale = (premier.getUTCDay() + 6) % 7;
    const voisin = n => new Date(Date.UTC(a, m - 1 + n, 1)).toISOString().slice(0, 7);
    cal.innerHTML = `<div class="film-cal-tete"><button type="button" data-mois="${voisin(-1)}" ${voisin(-1) < jours[0].slice(0, 7) ? "disabled" : ""}>‹</button>`
      + `<b>${new Intl.DateTimeFormat("fr-FR", { month: "long", year: "numeric", timeZone: "UTC" }).format(premier)}</b>`
      + `<button type="button" data-mois="${voisin(1)}" ${voisin(1) > jours.at(-1).slice(0, 7) ? "disabled" : ""}>›</button></div>`
      + `<div class="film-cal-grille">${["L", "M", "M", "J", "V", "S", "D"].map(j => `<b>${j}</b>`).join("")}${"<i></i>".repeat(decale)}`
      + Array.from({ length: total }, (_, i) => { const d = `${mois}-${String(i + 1).padStart(2, "0")}`;
        return this.dispo.has(d) ? `<button type="button" data-day="${d}" class="${d === this.day ? "film-v-actif" : ""}">${i + 1}</button>` : `<i>${i + 1}</i>`; }).join("") + "</div>";
    cal.onclick = event => { const b = event.target.closest("button"); if (b?.dataset.mois) this.calendrier(b.dataset.mois); else if (b?.dataset.day) this.selectDay(b.dataset.day); };
    cal.hidden = false;
    this.$(".film-jours-liste").value = this.days.indexOf(this.day) >= 0 && this.days.indexOf(this.day) < this.vus ? this.day : "autre";
  }

  maintenant() { return this.data.passe ? this.data.end : Date.now() / 1000; }
  soleil(t) { return solarPosition(this.data.position?.latitude, this.data.position?.longitude, t, this.data.correction); }
  meteoA(s) { const q = Math.floor(s / 900) * 900; return this.data?.quarts?.get(q) || this.quarts?.get(q) || null; } // archive du jour d'abord

  // minute par minute, comme le film de l'ESP : état, lumière, W, ombre connue
  construit() {
    const d = this.data, st = d.stat;
    const LH = Number(st.LimiteHaute), LB = Number(st.LimiteBasse), LE = Number(st.LimiteEst), LO = Number(st.LimiteOuest);
    const vitH = (LO - LE) / Number(st.DureeHoriz), vitV = (LH - LB) / Number(st.DureeVerti);
    const point = k => k < 0 ? null : d.pts[k] || null;
    const liste = d.pts.filter(Boolean), change = (a, b) => a.az !== b.az || a.el !== b.el;
    this.mouvements = [];
    liste.forEach((p, i) => { // d'un relevé au suivant, à la vitesse réelle des moteurs ; un déplacement sur plusieurs relevés est animé d'un seul tenant
      if (!i) return this.mouvements.push({ t: p.t, de: p, vers: p, dh: 0, dv: 0 });
      const q = liste[i - 1], T = p.t - q.t, avant = i > 1 && change(liste[i - 2], q), apres = i + 1 < liste.length && change(p, liste[i + 1]);
      let dh = vitH > 0 ? Math.abs(p.az - q.az) / vitH : Math.min(1.5, T / 2), dv = vitV > 0 ? Math.abs(p.el - q.el) / vitV : Math.min(1.5, T / 2), t0 = q.t; // historique HA sans réglage moteur : 3 s
      if (change(q, p)) { const f = T / (dh + dv); if (f < 1 || (avant && apres)) { dh *= f; dv *= f; } else if (apres) t0 += T - dh - dv; }
      this.mouvements.push({ t: t0, de: q, vers: p, dh, dv });
    });
    this.garage = liste.find(p => this.soleil(p.t)[1] <= 0) || null; // 1er relevé avant le lever
    const auGarage = (az, el) => this.garage && Math.abs(az - this.garage.az) <= 3 && Math.abs(el - this.garage.el) <= 1;
    const ecartDe = (az, el, saz, sel) => deg(Math.acos(borne(Math.sin(rad(el)) * Math.sin(rad(sel)) + Math.cos(rad(el)) * Math.cos(rad(sel)) * Math.cos(rad(az - saz)), -1, 1)));
    const etatDe = (az, el, saz, sel) => sel <= 0 && auGarage(az, el) ? "nuit" : el >= LH - 1 ? "plat" : sel > 0 && ecartDe(az, el, saz, Number.isFinite(LB) ? Math.max(sel, LB) : sel) > 5 ? "decale" : "aligne";
    const bouge = (p, q) => p && q && (Math.abs(p.el - q.el) > 2 || Math.abs(p.az - q.az) > 3);
    const canaux = d.avecW ? 1 : d.names.length, iMax = borne(Math.floor(this.maintenant() / 60) - d.m0, 0, d.nb - 1);
    let etatPrec = "", textePrec = "";
    const wh = Array(canaux).fill(0);
    this.minutes = [];
    for (let i = 0; i <= iMax; i++) {
      const s = (d.m0 + i) * 60, k = d.unit(s);
      let p = point(k); if (p && d.gap?.(k, s)) p = null;
      const [saz, sel] = this.soleil(s);
      let etat = p ? etatDe(p.az, p.el, saz, sel) : "trou", texte = etat === "plat" && p.az <= LE + 1.5 && saz < 180 ? "reveil" : etat; // à plat en butée Est le matin : réveil
      if (p && etatPrec && etatPrec !== "trou" && bouge(p, point(k + 1)) && (etat === "decale" || bouge(p, point(k - 1)))) { etat = etatPrec; texte = textePrec; } // relevé pris en plein trajet : l'état change à l'arrivée
      const w = Array.from({ length: canaux }, (_, c) => p ? p.w[c] || 0 : 0);
      w.forEach((x, c) => wh[c] += x / 60);
      this.minutes.push({ s, saz, sel, v: p ? p.v : null, etat, texte, w, wh: [...wh], pr: p, ombre: d.ombre(s, p), change: texte !== textePrec });
      etatPrec = etat; textePrec = texte;
    }
    this.echelle = this.minutes[0].w.map((_, c) => Math.max(100, Math.ceil(Math.max(...this.minutes.map(m => m.w[c])) / 100) * 100)); // jauge : pic du jour arrondi à la centaine
    this.dessinePiste(); this.remplitJournal(); this.bilan();
  }

  pose(t) {
    let m = null;
    for (const x of this.mouvements) { if (x.t <= t) m = x; else break; }
    if (!m) return { az: 180, el: 76, h: false, v: false };
    const d = t - m.t;
    if (d < m.dh) return { az: m.de.az + (m.vers.az - m.de.az) * d / m.dh, el: m.de.el, h: true, v: false };
    if (d < m.dh + m.dv) return { az: m.vers.az, el: m.de.el + (m.vers.el - m.de.el) * (d - m.dh) / m.dv, h: false, v: true };
    return { az: m.vers.az, el: m.vers.el, h: false, v: false };
  }

  cabl(ax) { return Number(ax ? this.data.motors.FdcTypeV : this.data.motors.FdcTypeH) > 0; } // fin de course câblée ou capteur Hall ; 0 = chrono
  butees() {
    const st = this.data.stat;
    return [["east", "Est", 0, p => p.az <= st.LimiteEst + 1.5], ["west", "Ouest", 0, p => p.az >= st.LimiteOuest - 1.5], ["south", "Sud", 1, p => p.el <= st.LimiteBasse + 0.5], ["north", "Nord", 1, p => p.el >= st.LimiteHaute - 1]];
  }

  messages() {
    const d = this.data;
    return d.alerts.filter(x => x.ts >= d.m0 * 60 && x.ts < d.msgEnd)
      .map(x => ({ s: x.ts, n: x.n, c: x.color, html: `${x.restart ? ICO_MARCHE : `<span style="color:${x.color}">${x.n === 4 ? "⚠" : "●"}</span>`} ${escapeText(x.label)}` }));
  }

  // piste : hachures = à plat, gris = ombre connue, courbe de lumière réelle, W ; l'avenir reste vide
  dessinePiste() {
    const d = this.data, minutes = this.minutes, W = 1000, H = 60, x = i => i * W / d.nb;
    const avecLum = minutes.some(m => m.v !== null), seuilLum = Number(d.stat?.SeuilLum) || 0, seuil = m => m.sel > 0 && avecLum ? seuilLum * UNITE_LUM * meinel(m.sel) : 0; // seuil nuage selon la hauteur du soleil, comme le film du traqueur
    const svg = this.$(".film-courbe"), vmax = Math.max(1, ...minutes.map(m => Math.max(m.v || 0, seuil(m)))); // jour gris : le seuil reste dans la piste
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    let fond = `<rect x="0" y="0" width="${W}" height="${H}" fill="#0b1118"/>`, debutBande = 0;
    for (let i = 1; i <= minutes.length; i++) {
      const m = minutes[debutBande];
      if (i === minutes.length || minutes[i].etat !== m.etat || minutes[i].ombre !== m.ombre) {
        const r = `x="${x(debutBande)}" width="${x(i) - x(debutBande) + 0.5}"`;
        fond += `<rect ${r} y="0" height="${H}" fill="${m.etat === "nuit" ? "#ffeb3b" : m.etat === "plat" ? "#2196F3" : m.etat === "decale" ? "#607d8b" : "#0b1118"}" fill-opacity="${m.etat === "nuit" || m.etat === "plat" ? .22 : m.etat === "decale" ? .35 : 1}"/>`;
        if (m.etat === "plat") fond += `<rect ${r} y="${H - 6}" height="6" fill="url(#Hach)"/>`; // à plat : voile bleu + hachures en bas, comme le traqueur
        if (m.etat === "trou") fond += `<rect ${r} y="0" height="${H}" fill="url(#HachTrou)"/>`;
        if (m.ombre) fond += `<rect ${r} y="0" height="${H}" fill="#546e7a" fill-opacity=".5"/>`;
        debutBande = i;
      }
    }
    let courbe = "", pts = [];
    minutes.forEach((m, i) => { // une courbe par suite de relevés : rien dans les trous
      if (m.v !== null) pts.push([x(i).toFixed(1), (H - 2 - (H - 6) * m.v / vmax).toFixed(1)]);
      if (pts.length && (m.v === null || i === minutes.length - 1)) { courbe += `<polygon points="${pts[0][0]},${H} ${pts.join(" ")} ${pts.at(-1)[0]},${H}" fill="#ffffff40" stroke="#fff" stroke-width="1.4" vector-effect="non-scaling-stroke"/>`; pts = []; }
    });
    const courbeW = minutes[0].w.map((_, c) => { const max = Math.max(1, ...minutes.map(m => m.w[c])); return max <= 1 ? "" : `<polyline points="${minutes.map((m, i) => `${x(i).toFixed(1)},${(H - 2 - (H - 6) * m.w[c] / max).toFixed(1)}`).join(" ")}" fill="none" stroke="${COUL_CANAL[c] || COUL_CANAL[0]}" stroke-width="1" vector-effect="non-scaling-stroke"/>`; }).join("");
    const marques = this.messages().map(({ s, c }) => { const xi = x(s / 60 - d.m0).toFixed(1); return `<line x1="${xi}" x2="${xi}" y1="0" y2="${H}" stroke="${c}" stroke-width="1.5" vector-effect="non-scaling-stroke"/><line x1="${xi}" x2="${xi}" y1="0" y2="8" stroke="${c}" stroke-width="5" vector-effect="non-scaling-stroke"/>`; }).join("");
    const p = minutes.map((m, i) => seuil(m) ? `${x(i).toFixed(1)},${(H - 2 - (H - 6) * seuil(m) / vmax).toFixed(1)}` : "").filter(Boolean);
    const ligneSeuil = p.length > 1 ? `<polyline points="${p.join(" ")}" fill="none" stroke="#ff7961" stroke-width="1.8" stroke-dasharray="5 3" vector-effect="non-scaling-stroke"/>` : ""; // ligne du seuil, pointillé rouge
    svg.innerHTML = `<defs><pattern id="Hach" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="1.6" height="5" fill="#2196F3"/></pattern>`
      + `<pattern id="HachTrou" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><rect width="1.6" height="5" fill="#9e9e9e"/></pattern></defs>` + fond + courbe + ligneSeuil + courbeW + marques;
    let heures = "", icones = ""; const dh = this.$(".film-meteo").clientWidth * 60 / d.nb < 24 ? 2 : 1; // moins de 24 px par heure : une icône toutes les 2 h
    for (let i = 0; i < d.nb; i++) {
      const s = (d.m0 + i) * 60, h = clock(s, this.zone);
      if (!h.endsWith(":00")) continue;
      const n = Number(h.slice(0, 2));
      if (n % 2 === 0) heures += `<span style="left:${100 * i / d.nb}%">${n}h</span>`;
      const w = n % dh ? null : this.meteoA(s + dh * 1800);
      if (w && 100 * (i + dh * 30) / d.nb < 97) icones += `<span data-s="${s}" data-f="${s + dh * 3600}" style="left:${100 * (i + dh * 30) / d.nb}%" title="${escapeText(tempsHA(w).mot)} · ${w.pluie} mm">${tempsHA(w).icone}</span>`;
    }
    this.$(".film-heures").innerHTML = heures;
    this.$(".film-meteo").innerHTML = icones;
  }

  // bilan de la journée : soleil levé seulement
  bilan() {
    const jour = this.minutes.filter(m => m.sel > 0), n = {};
    jour.forEach(m => n[m.etat] = (n[m.etat] || 0) + 1);
    const tot = jour.length || 1;
    this.$(".film-barre").innerHTML = BILAN.filter(([e]) => n[e]).map(([e, t, c]) => { const pc = 100 * n[e] / tot; return `<span style="width:${pc}%;background:${e === "plat" ? "repeating-linear-gradient(45deg,#2196F380 0 1.5px,#2196F31a 1.5px 5px)" : c + "5c"}" title="${t} · ${duree(n[e])} · ${Math.round(pc)} %">${pc >= 18 ? `${e === "aligne" ? "☀ " : ""}${duree(n[e])} · ${Math.round(pc)} %` : ""}</span>`; }).join("");
    const fin = jour.at(-1);
    this.$(".film-bilan-texte").innerHTML = !fin ? "" : fin.w.map((_, c) => {
      const pic = jour.reduce((a, m) => m.w[c] > a.w[c] ? m : a, jour[0]);
      if (!pic.w[c]) return "";
      return `<div class="film-prod-ligne"><i style="color:${COUL_CANAL[c] || COUL_CANAL[0]}">●</i> ${escapeText(this.data.names[c] || "Canal " + (c + 1))} <b>${kwh(fin.wh[c])} kWh</b> · <span class="film-pic" data-s="${pic.s}">pic <b>${pic.w[c]} W</b> à ${clock(pic.s, this.zone)}</span></div>`;
    }).join("");
  }

  // journal : changements d'état, ombre connue, butées, messages gardés par le traqueur
  remplitJournal() {
    const d = this.data, minutes = this.minutes, iMax = minutes.length - 1;
    const lignes = minutes.map((m, i) => ({ i, s: m.s, c: COULEUR[m.etat], html: d.etats[m.texte].replace("▬", '<i class="film-hach"></i>'), s1: 1 })).filter((l, i) => minutes[i].change);
    minutes.forEach((m, i) => { if (m.ombre && (i === 0 || !minutes[i - 1].ombre)) lignes.push({ i, s: m.s, c: "#546e7a", html: "▒ Ombre connue", s1: 1 }); });
    this.butees().forEach(([, nom, ax, dedans]) => { let av = false; minutes.forEach((m, i) => { const x = !!m.pr && dedans(m.pr); if (x && !av) lignes.push({ i, s: m.s, c: "#9e9e9e", html: `<span class="film-pastille${this.cabl(ax) ? " film-plein" : ""}">${nom[0]}</span>${this.cabl(ax) ? " Fin de course" : " En butée"}`, s1: 1 }); av = x; }); });
    this.messages().forEach(x => lignes.push({ ...x, i: borne(Math.floor(x.s / 60) - d.m0, 0, iMax) }));
    lignes.sort((p, q) => q.s - p.s); // le plus récent en haut
    this.$(".film-journal").innerHTML = lignes.map(l => `<li data-i="${l.i}"${l.s1 ? " data-s" : ` data-n="${l.n || (l.c === "#f44336" ? 4 : l.c === "#2196F3" ? 1 : 2)}"`} style="box-shadow:inset 4px 0 ${l.c}"><b>${clock(l.s, this.zone)}</b> ${l.html}</li>`).join("");
    this.ligneActive = null;
    this.majFiltre();
  }

  majFiltre() { // Tout, Suivi, puis messages par couleur ; grisé si rien
    const J = this.$(".film-journal"), n = f => J.querySelectorAll(f === "suivi" ? "li[data-s]" : `li[data-n="${f}"]`).length;
    let f = localStorage.getItem(CLE_FILTRE) || "tout"; if (f !== "tout" && !n(f)) f = "tout";
    J.dataset.f = f;
    this.$(".film-filtre").querySelectorAll("button[data-f]").forEach(b => { const k = b.dataset.f, c = k === "tout" || k === "suivi" ? 0 : n(k); b.classList.toggle("film-v-actif", k === f); if (k !== "tout") b.disabled = !n(k); const z = b.querySelector("i"); if (z) z.textContent = c ? c : ""; });
  }

  finsDeCourse(p) { // déduit de la position, comme le film de l'ESP en lecture
    const r = {};
    this.butees().forEach(([k, , ax, dedans]) => { if (dedans(p)) r[k] = { mode: this.cabl(ax) ? "wired" : "timer", active: true }; });
    return r;
  }

  affiche() {
    const d = this.data;
    if (!d || !this.minutes) return;
    if (this.direct) this.t = Date.now() / 1000;
    const t = this.t, i = borne(Math.floor(t / 60) - d.m0, 0, this.minutes.length - 1), m = this.minutes[i], w = this.meteoA(t);
    const live = this.direct ? document.querySelector("home-assistant")?.hass || this.hass : null; // direct : état réel du traqueur, reçu par MQTT
    this.$(".film-curseur").value = String(this.direct ? borne(Math.floor(t / 60) - d.m0, 0, d.nb - 1) : i);
    (this.heure ??= this.$(".time")).textContent = clock(t, this.zone);
    this.$(".film-direct").classList.toggle("film-direct-actif", this.direct);
    { // bande du haut : couleur et texte de l'accueil (garage jaune, nuage bleu, alerte rouge) ; rien pendant le suivi
      const la = live?.states[this.entity]?.attributes, kl = Number(la?.message_color);
      const k = live ? [1, 2, 3].includes(kl) ? kl : 0 : m.texte === "nuit" ? 2 : m.texte === "plat" ? 3 : 0, bande = this.$(".film-bande");
      bande.classList.toggle("vide", !k); bande.dataset.k = k; bande.textContent = !k ? "" : live ? la.message || "" : d.etats[m.texte].replace(/^\S+\s/, "");
      bande.style.filter = `brightness(${(0.5 + 0.5 * borne((this.soleil(t)[1] + 4) / 20, 0, 1)).toFixed(2)})`; // suit la lumière du paysage : moitié de nuit, pleine au-dessus de 16° de soleil
    }
    const attrs = m.pr?.attrs || {}, hw = attrs.historic_weather;
    const facteur = { "km/h": 1, "m/s": 3.6, mph: 1.609344, kt: 1.852, kn: 1.852 }[hw?.wind_speed_unit] ?? 1;
    const tempHw = reading(hw?.temperature), presHw = reading(hw?.pressure), ventHw = reading(hw?.wind_speed);
    const vv = { // chaque valeur : celle du traqueur s'il la mesure, sinon la météo
      wind: reading(attrs.wind) ?? (ventHw == null ? null : ventHw * facteur) ?? reading(w?.vent),
      wind_bearing: reading(attrs.wind_bearing) ?? reading(hw?.wind_bearing) ?? reading(w?.dir),
      temperature: reading(attrs.temperature) ?? (tempHw == null ? null : hw?.temperature_unit === "°F" ? (tempHw - 32) / 1.8 : tempHw) ?? reading(w?.temp),
      humidity: reading(attrs.humidity) ?? reading(hw?.humidity) ?? reading(w?.hum),
      pressure: reading(attrs.pressure) ?? (presHw == null ? null : hw?.pressure_unit === "Pa" ? presHw / 100 : hw?.pressure_unit === "kPa" ? presHw * 10 : presHw) ?? reading(w?.pres),
    };
    // ciel : de jour avec un capteur, nuages = lumière mesurée seule (pas pendant une ombre connue) ; sinon météo en ligne ; pluie = pluie annoncée et air saturé
    const seuil = Number(d.stat.SeuilLum), jour = m.sel > 0 && m.v !== null && !m.ombre && seuil > 0;
    const part = jour ? Math.min(1, m.v / (seuil * UNITE_LUM * meinel(m.sel)) / 3) : 1;
    const parLum = Math.round(20 * borne(1.1 - part, 0.1, 1)) / 20;
    const pluie = w && w.pluie > 0 && w.hum >= 95;
    const temps = w ? { clouds: jour ? parLum : Math.max(0.05, w.nuages / 100), rain: pluie ? Math.min(1, 0.3 + w.pluie) : 0, windKmh: w.vent } : jour ? { clouds: parLum } : null;
    const lx = m.v !== null && m.sel > 0 ? m.v * 4 : null;
    const html = (lx !== null ? `<span class="film-lux">${lx >= 10000 ? Math.round(lx / 1000) + " klx" : Math.round(lx) + " lx"}</span>`
      : w ? `<span>${tempsHA(w).icone}</span> <span class="film-mot">${escapeText(tempsHA(w).mot)}${w.pluie > 0 ? " ·" : ""}</span>${w.pluie > 0 ? " " + String(w.pluie).replace(".", ",") + " mm" : ""}`
      : temps ? `<span>${iconeCiel(temps.clouds)}</span> <span class="film-mot">météo</span> estimée` : "")
      + atmosphere({ temp: vv.temperature ?? NaN, hum: vv.humidity ?? NaN, pres: vv.pressure ?? NaN });
    if (html !== this.cielHtml) { this.cielHtml = html; this.$(".film-ciel").innerHTML = html; this.tient(); } // réécrit seulement quand ça change ; jours en liste si la ligne ne tient plus
    this.$(".film-ciel").classList.toggle("film-estime", !w);
    this.$(".film-meteo").querySelectorAll("span").forEach(e => e.classList.toggle("film-meteo-ici", t >= +e.dataset.s && t < +e.dataset.f)); // icône de l'heure affichée
    if (live) { this.pousse(live); this.lastMinute = null; this.card.removeAttribute("data-trou"); }
    else {
      const p = this.pose(t), [sAz, sEl] = this.soleil(t); // soleil calculé à chaque image : mouvement fluide
      const brut = d.avecW ? { label: d.names[0], power: m.w[0], energy: m.wh[0] / 1000, daily: true, peak_power: this.echelle[0] } : attrs.energy || null; // W et kWh depuis le début de la courbe
      const vus = brut?.channels?.filter((_, c) => this.canaux[c] !== false); // éclair : canaux affichés
      const energy = !brut ? null : vus ? (vus.length ? { ...brut, channels: vus } : null) : this.canaux[0] !== false ? brut : null;
      const rangs = (brut?.channels || [0]).map((_, c) => c).filter(c => this.canaux[c] !== false);
      this.card._energyGauges?.forEach((g, k) => { g.dataset.canal = rangs[k] ?? k; }); // point de couleur : celui du canal montré
      const source = this.original.attributes;
      const shown = { flore_solaris: true, tracking_type: d.combine ? "combined" : source.tracking_type,
        display_options: { ...source.display_options, wind_source: "tracker",
          wind_peak_source: "tracker", weather_display: "tracker", wind_position: "scene", weather_position: "wind" },
        terrain_entry_id: source.terrain_entry_id, address: source.address, position_valid: true,
        tracker_azimuth: p.az, tracker_elevation: p.el, sun_azimuth: sAz, sun_elevation: sEl,
        horizontal_active: p.h, vertical_active: p.v, endstops: this.finsDeCourse(p),
        wind: vv.wind, wind_peak: reading(attrs.wind_peak), wind_bearing: vv.wind_bearing, // température, humidité, pression : sur la ligne météo seulement, comme l'ESP
        energy, received_at: Date.now() / 1000 };
      const minute = Math.floor(t / 60);
      if (minute !== this.lastMinute) { // une fois par minute : toute la carte
        this.pousse({ ...this.hass, states: { [this.entity]: { ...this.original, state: "Suivi", attributes: shown } }, callService: async () => { throw new Error("Lecture seule"); } });
        this.lastMinute = minute;
      } else if (this.card._scene) this.card._scene.setPose(shown, this.card._sceneConfig || {}); // entre deux : la position seule
      this.card.toggleAttribute("data-trou", m.etat === "trou"); // pas de relevé : image grisée, le reste visible
      const cle = JSON.stringify(temps);
      if (temps && cle !== this.ciel) { this.ciel = cle; this.card._scene?.setWeather(temps); }
    }
    let li = null;
    for (const z of this.$(".film-journal").querySelectorAll("li[data-i]")) if (Number(z.dataset.i) <= i) { li = z; break; } // liste du plus récent au plus ancien
    if (this.choisie && this.choisie.isConnected && Number(this.choisie.dataset.i) === Number(li?.dataset.i)) li = this.choisie; // ligne cliquée : c'est elle qui se surligne
    if (li !== this.ligneActive) {
      this.ligneActive?.classList.remove("film-actif"); li?.classList.add("film-actif"); this.ligneActive = li;
      const J = this.$(".film-journal"); if (li) J.scrollTop = li.offsetTop - J.clientHeight / 2 + li.offsetHeight / 2; // la ligne en cours reste visible
    }
  }

  passeEnDirect(oui) { // direct : l'état réel du traqueur toutes les 2 s, comme l'accueil
    if (!this.data || this.data.passe && oui) return;
    this.direct = oui;
    clearInterval(this.minuterie);
    if (oui) { this.lecture = false; this.$(".film-lire").textContent = "▶"; this.minuterie = setInterval(() => this.integre && Date.now() - this.charge > 300000 ? this.recharge() : this.affiche(), 2000); } // page en direct : piste d'aujourd'hui relue toutes les 5 min
    else { this.lastMinute = null; this.ciel = ""; }
    this.affiche();
  }

  recharge() { // page en direct : relevés d'aujourd'hui relus ; nouveau jour : liste des jours refaite
    this.charge = Date.now(); this.cache.delete(this.days[0]);
    const auj = new Intl.DateTimeFormat("en-CA", { timeZone: this.zone }).format(new Date());
    if (auj !== this.days[0]) { this.cache.clear(); this.jours(); } else this.selectDay(this.days[0], false, true);
  }

  pousse(hass) { this.card._filmPush = true; this.card.hass = hass; this.card._filmPush = false; } // la carte prend l'état du film, pas celui de HA

  lire() {
    if (!this.minutes) return;
    if (this.lecture) { this.lecture = false; this.$(".film-lire").textContent = "▶"; return; }
    if (this.direct) { this.passeEnDirect(false); this.t = this.data.m0 * 60; }
    this.lecture = true; this.$(".film-lire").textContent = "❚❚"; this.avant = performance.now();
    cancelAnimationFrame(this.frame); this.frame = requestAnimationFrame(now => this.tourne(now));
  }

  tourne(now) {
    if (!this.lecture || !this.minutes) return;
    this.t += (now - this.avant) / 1000 * this.vitesse * 60;
    this.avant = now;
    if (this.t >= this.maintenant()) { // le film rattrape l'heure réelle (jour passé : fin du film)
      if (this.data.passe) { this.t = this.maintenant(); this.lecture = false; this.$(".film-lire").textContent = "▶"; this.affiche(); return; }
      return this.passeEnDirect(true);
    }
    this.affiche();
    this.frame = requestAnimationFrame(n => this.tourne(n));
  }
}

if (!customElements.get("flore-solaris-replay")) customElements.define("flore-solaris-replay", FloreSolarisReplay);

export function filmEnDirect(hass, config, carte) { // page en direct : le film sous la 3D de la carte
  const film = document.createElement("flore-solaris-replay");
  carte.shadowRoot.querySelector(".stage").after(film);
  film.setup(hass, config, carte);
  return film;
}

export function openReplay(hass, config) {
  document.querySelector("flore-solaris-replay")?.remove();
  const replay = document.createElement("flore-solaris-replay");
  document.body.append(replay);
  replay.setup(hass, config);
}
