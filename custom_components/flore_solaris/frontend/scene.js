import { createTrackerGeometry, degrees, dot, ecoPanelTransform, HINGE_HEIGHT, minus, plus, times, zAxis } from "./geometry.js?v=0.1.12";
import { moonDirection, skyDirection, SKY_FRAGMENT, SKY_VERTEX } from "./landscape.js?v=0.1.27";
import { createIgnTerrain } from "./ign-terrain.js?v=0.1.28";

const VIEWS = { front: { yaw: 24, pitch: 7 }, rear: { yaw: 204, pitch: -8 } };
const wrap = angle => ((angle % 360) + 360) % 360;
const turn = (from, to) => wrap(to - from + 180) - 180;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const smooth = value => value * value * (3 - 2 * value);
const FOCUS = [0, 0, 1.34];
const CAMERA_DISTANCE = 5.85;
const MIN_EYE_HEIGHT = 0.46;
const MIN_PITCH = Math.asin((MIN_EYE_HEIGHT - FOCUS[2]) / CAMERA_DISTANCE) * 180 / Math.PI;
const MAX_PITCH = 22;
const LED_RADIUS = .052;
const TAU = 2 * Math.PI;
const WEATHER_TRANSITION_MS = 1200;

function skyWeather(value) {
  const speed = Number.isFinite(value?.windKmh) ? clamp(value.windKmh / 55, 0, 1) : 0;
  const bearing = Number.isFinite(value?.windBearing) ? degrees(value.windBearing) : null;
  return {
    clouds: value?.clouds ?? .22, fog: value?.fog ?? 0, rain: value?.rain ?? 0, snow: value?.snow ?? 0,
    shadeClouds: value?.clouds ?? 0, speed,
    eastWind: bearing === null ? 0 : speed * Math.sin(bearing),
    northWind: bearing === null ? 0 : speed * Math.cos(bearing),
  };
}

function ledMesh() {
  const vertices = [];
  const rows = 6, columns = 12;
  const point = (row, column) => {
    const latitude = Math.PI * row / rows - Math.PI / 2;
    const longitude = 2 * Math.PI * column / columns;
    const normal = [Math.cos(latitude) * Math.cos(longitude), Math.cos(latitude) * Math.sin(longitude), Math.sin(latitude)];
    const highlight = Math.max(0, dot(normal, [-.35, -.35, .86]));
    return [...times(normal, LED_RADIUS), .88 + .12 * highlight, .48 + .34 * highlight, .20 + .31 * highlight];
  };
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const a = point(row, column), b = point(row, column + 1);
      const c = point(row + 1, column + 1), d = point(row + 1, column);
      vertices.push(...a, ...b, ...c, ...a, ...c, ...d);
    }
  }
  return new Float32Array(vertices);
}
function meshBounds(vertices) {
  const minimum = [Infinity, Infinity, Infinity];
  const maximum = [-Infinity, -Infinity, -Infinity];
  for (let offset = 0; offset < vertices.length; offset += 6) {
    for (let axis = 0; axis < 3; axis += 1) {
      minimum[axis] = Math.min(minimum[axis], vertices[offset + axis]);
      maximum[axis] = Math.max(maximum[axis], vertices[offset + axis]);
    }
  }
  return { vertices, minimum, maximum };
}

function rayIntersects(part, transform, origin, ray, limit) {
  if (!part.vertices.length) return false;
  const [rotation, translation] = transform;
  const camera = minus(origin, translation);
  const local = [];
  const direction = [];
  let entry = 0;
  let exit = limit;
  for (let axis = 0; axis < 3; axis += 1) {
    const column = rotation.slice(axis * 3, axis * 3 + 3);
    const start = local[axis] = dot(camera, column);
    const delta = direction[axis] = dot(ray, column);
    if (Math.abs(delta) < 1e-8) {
      if (start < part.minimum[axis] || start > part.maximum[axis]) return false;
      continue;
    }
    const a = (part.minimum[axis] - start) / delta;
    const b = (part.maximum[axis] - start) / delta;
    entry = Math.max(entry, Math.min(a, b));
    exit = Math.min(exit, Math.max(a, b));
    if (entry > exit) return false;
  }

  const [dx, dy, dz] = direction;
  const data = part.vertices;
  // Match the triangles already rendered in WebGL, without reading GPU pixels.
  for (let i = 0; i < data.length; i += 18) {
    const ax = data[i + 6] - data[i], ay = data[i + 7] - data[i + 1], az = data[i + 8] - data[i + 2];
    const bx = data[i + 12] - data[i], by = data[i + 13] - data[i + 1], bz = data[i + 14] - data[i + 2];
    const px = dy * bz - dz * by, py = dz * bx - dx * bz, pz = dx * by - dy * bx;
    const determinant = ax * px + ay * py + az * pz;
    if (Math.abs(determinant) < 1e-8) continue;
    const inverse = 1 / determinant;
    const tx = local[0] - data[i], ty = local[1] - data[i + 1], tz = local[2] - data[i + 2];
    const u = (tx * px + ty * py + tz * pz) * inverse;
    if (u < 0 || u > 1) continue;
    const qx = ty * az - tz * ay, qy = tz * ax - tx * az, qz = tx * ay - ty * ax;
    const v = (dx * qx + dy * qy + dz * qz) * inverse;
    if (v < 0 || u + v > 1) continue;
    const distance = (bx * qx + by * qy + bz * qz) * inverse;
    if (distance > 0 && distance < limit) return true;
  }
  return false;
}


const TRACKER_VERTEX = `
  attribute vec3 position, material;
  uniform vec3 horizontal, vertical, camera, eye, offset;
  uniform vec2 projection, shadowSlope;
  uniform mat3 rotation;
  uniform bool shadowPass;
  varying mediump vec3 color;
  varying mediump float distanceToCamera;
  varying mediump vec3 worldPoint;
  void main() {
    vec3 world = rotation * position + offset;
    worldPoint = world;
    if (shadowPass) world = vec3(world.xy - world.z * shadowSlope, 0.002);
    vec3 point = world - eye;
    float z = -dot(point, camera);
    gl_Position = vec4(dot(point, horizontal) * projection.x, dot(point, vertical) * projection.y,
      z * 1.000401 - 0.240049, z);
    color = material;
    distanceToCamera = z;
  }
`;

const TRACKER_FRAGMENT = `
  precision mediump float;
  uniform vec3 lighting;
  uniform highp vec3 eye, camera;
  uniform highp vec3 spotOrigin;
  uniform bool spotEnabled;
  uniform float spotPower;
  uniform float shadowOpacity;
  uniform bool shadowPass, panelMesh;
  uniform vec3 panelCenter, panelAcross, panelUp, panelNormal;
  uniform vec2 shadowOffset;
  varying mediump vec3 color;
  varying mediump float distanceToCamera;
  varying mediump vec3 worldPoint;
  float segmentDistance(vec2 p, vec2 a, vec2 b) {
    vec2 d = b - a;
    return length(p - (a + d * clamp(dot(p - a, d) / dot(d, d), 0.0, 1.0)));
  }
  void main() {
    float shadow = shadowOpacity * (1.0 - smoothstep(13.0, 90.0, distanceToCamera));
    vec3 lit = color * lighting;
    if (spotEnabled && !shadowPass) {
      vec3 ray = worldPoint - spotOrigin;
      vec3 axis = normalize(vec3(0.0, 0.0, 2.15) - spotOrigin);
      float aim = dot(normalize(ray), axis);
      float cone = 0.18 * smoothstep(0.80, 0.96, aim)
        + 0.82 * smoothstep(0.965, 0.997, aim);
      float falloff = 1.0 / (1.0 + 0.025 * dot(ray, ray));
      lit += color * vec3(3.1, 2.55, 1.75) * cone * falloff * spotPower;
    }
    if (spotEnabled && panelMesh && dot(worldPoint - panelCenter, panelNormal) < 0.0) {
      vec2 p = vec2(dot(worldPoint - panelCenter, panelAcross), dot(worldPoint - panelCenter, panelUp)) - shadowOffset;
      float post = 1.0 - smoothstep(0.038, 0.070, segmentDistance(p, vec2(0.09, -0.65), vec2(0.09, 0.68)));
      float jack = 1.0 - smoothstep(0.030, 0.065, segmentDistance(p, vec2(-0.49, -0.10), vec2(0.13, 0.35)));
      float brace = 1.0 - smoothstep(0.025, 0.055, segmentDistance(p, vec2(0.18, -0.17), vec2(0.64, 0.27)));
      float shade = max(post * 0.33, max(jack * 0.29, brace * 0.24));
      lit *= 1.0 - shade * spotPower;
    }
    gl_FragColor = shadowPass ? vec4(0.062, 0.10, 0.11, shadow) : vec4(lit, 1.0);
  }
`;

function makeProgram(gl, vertex, fragment, uniforms) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const error = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      gl.deleteProgram(program);
      throw new Error(error);
    }
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const error = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(error);
  }
  return {
    program,
    position: gl.getAttribLocation(program, "position"),
    uniform: Object.fromEntries(uniforms.map(name => [name, gl.getUniformLocation(program, name)])),
  };
}

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const ZERO = [0, 0, 0];

function orientMeshes(azimuth, elevation) {
  const a = degrees(azimuth), e = degrees(elevation);
  const c = Math.cos(a), s = Math.sin(a), t = Math.cos(e), u = Math.sin(e);
  const swivel = [c, -s, 0, s, c, 0, 0, 0, 1];
  const panels = [c, -s, 0, s * t, c * t, u, -s * u, -c * u, t];
  const offset = [s * u * HINGE_HEIGHT, c * u * HINGE_HEIGHT, (1 - t) * HINGE_HEIGHT];
  return [[IDENTITY, ZERO], [swivel, ZERO], [panels, offset], [IDENTITY, ZERO]];
}

function motorBandMesh() {
  const vertices = [];
  for (let side = 0; side < 14; side += 1) {
    const a = side * Math.PI / 7, b = (side + 1) * Math.PI / 7;
    const x = Math.cos(a), y = Math.sin(a), nextX = Math.cos(b), nextY = Math.sin(b);
    const shade = .86 + .1 * Math.cos(a);
    const color = times([.42, 1, .95], shade);
    for (const point of [[x, y, 0], [nextX, nextY, 0], [nextX, nextY, 1],
      [x, y, 0], [nextX, nextY, 1], [x, y, 1]]) {
      vertices.push(...point, ...color);
    }
  }
  return new Float32Array(vertices);
}

export function createSolarScene(canvas, {
  markers, diagnosticLayer, reception, cabinetAlarm, compass, views, elevationControls,
  driveType = "separate", panelCount, panelLayout, cameraState, structureColor,
}) {
  const gl = canvas.getContext("webgl", { alpha: false, antialias: true, stencil: true });
  if (!gl) return null;
  const cameraUniforms = ["horizontal", "vertical", "camera", "eye", "projection"];
  const sky = makeProgram(gl, SKY_VERTEX, SKY_FRAGMENT, [
    ...cameraUniforms, "sun", "moon", "meteor", "solarElevation", "weather", "weatherWind", "weatherTime", "cloudDrift",
  ]);
  const tracker = makeProgram(gl, TRACKER_VERTEX, TRACKER_FRAGMENT, [
    ...cameraUniforms, "offset", "rotation", "shadowPass", "panelMesh", "panelCenter", "panelAcross", "panelUp", "panelNormal", "shadowOffset", "shadowSlope", "shadowOpacity", "lighting", "spotEnabled", "spotPower", "spotOrigin",
  ]);
  const material = gl.getAttribLocation(tracker.program, "material");
  const skyBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, skyBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);

  const combined = driveType === "combined";
  const mesh = createTrackerGeometry({
    tracker_azimuth: 0, tracker_elevation: combined ? 90 : 0,
  }, { driveType, panelCount, panelLayout, structureColor });
  const parts = ["base", "swivel", "panels", "linkages"].map(name => {
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, mesh[name], name === "linkages" ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
    return { buffer, count: mesh[name].length / 6, occluder: meshBounds(mesh[name]) };
  });
  const links = parts.at(-1);
  const motorBand = motorBandMesh();
  const motorLight = { buffer: gl.createBuffer(), count: motorBand.length / 6 };
  gl.bindBuffer(gl.ARRAY_BUFFER, motorLight.buffer);
  gl.bufferData(gl.ARRAY_BUFFER, motorBand, gl.STATIC_DRAW);
  const diodes = ledMesh();
  const ledBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, ledBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, diodes, gl.STATIC_DRAW);
  const subscriptions = new AbortController();
  const options = { signal: subscriptions.signal };
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const hasStencil = gl.getContextAttributes().stencil;
  const compassLabels = [...compass.querySelectorAll("[data-bearing]")];
  const trackerNeedle = compass.querySelector(".compass-tracker");
  const sunNeedle = compass.querySelector(".compass-sun");
  const headingLabel = compass.querySelector(".compass-angles");
  let pose, segment, sampleTime, angles, endstopPoints, cabinet, transforms, motorTransforms;
  let weather = skyWeather(null), weatherTarget = weather, weatherTransition;
  let selectedView = views.find(button => button.getAttribute("aria-pressed") === "true")?.dataset.view;
  let yaw = cameraState?.yaw ?? 0;
  let pitch = cameraState?.pitch ?? VIEWS.front.pitch;
  let cameraNeedsPreset = cameraState?.needsPreset ?? true;
  let cameraTransition, tiltTransition;
  let latitude, longitude, nextMoonUpdate = 0, moon = [0, 0, -1];
  let frame = 0, visible = true, disposed = false, spotEnabled = false;
  let width = 0, height = 0, skyTime = 0, cloudOffset = 0, lastSkyFrame = null;
  let lastReceipt, receptionPulse;
  let pointer, nextMeteor = 0, meteor;
  let lastCompass = "", lastMarkerView = "", pendingMarkerChange = false;
  const markerVisibility = new WeakMap();
  const diagnosticPins = new Map();
  const diagnosticCaptions = [];
  const directions = { east: "E", west: "O", north: "N", south: "S" };
  let lastDiagnostics = "";
  let activeCabinetAlerts = [];
  let ignTerrain = null;
  let terrainGroundAt = null;

  function at(time) {
    const fraction = clamp((time - segment.start) / segment.duration, 0, 1);
    const azimuth = wrap(segment.azimuth + segment.azimuthStep * fraction);
    return [azimuth, segment.elevation + segment.elevationStep * fraction];
  }

  function updateGeometry(azimuth, elevation) {
    if (azimuth === angles?.[0] && elevation === angles?.[1]) return;
    angles = [azimuth, elevation];
    const geometry = createTrackerGeometry({
      tracker_azimuth: azimuth, tracker_elevation: elevation,
    }, { linkagesOnly: true, driveType, panelCount, panelLayout, structureColor });
    endstopPoints = geometry.endstopPoints;
    cabinet = geometry.cabinet;
    motorTransforms = geometry.motorLights;
    gl.bindBuffer(gl.ARRAY_BUFFER, links.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, geometry.linkages);
    links.occluder = meshBounds(geometry.linkages);
    transforms = orientMeshes(azimuth, elevation);
    if (combined) transforms[2] = ecoPanelTransform(azimuth, elevation);
  }

  function setCamera(time, azimuth) {
    if (!selectedView) return;
    const back = { yaw: combined ? 119 : 204, pitch: -8 };
    const preset = selectedView === "front" ? VIEWS.front : back;
    const showCabinet = selectedView === "cabinet";
    const cabinetYaw = Math.atan2(cabinet.outward[0], cabinet.outward[1]) * 180 / Math.PI;
    const targetPitch = showCabinet ? -6 : preset.pitch;
    const rear = azimuth + 180;
    const sunlightYaw = pose.sun_azimuth + 180 + 18;
    const sunFits = selectedView === "home" && Number.isFinite(pose.sun_azimuth)
      && pose.sun_elevation >= 0 && pose.sun_elevation <= 30
      && Math.abs(turn(rear, sunlightYaw)) <= 48 && Math.abs(turn(cabinetYaw, sunlightYaw)) <= 72;
    const presetYaw = azimuth + preset.yaw;
    const cabinetWouldBeHidden = selectedView === "home" && Math.abs(turn(cabinetYaw, presetYaw)) > 72;
    const targetYaw = showCabinet || cabinetWouldBeHidden ? cabinetYaw : sunFits ? sunlightYaw : presetYaw;
    if (!cameraNeedsPreset && !cameraTransition) {
      if (Math.abs(turn(yaw, targetYaw)) > 35) clearPreset();
      return;
    }
    if (cameraTransition) {
      const fraction = clamp((time - cameraTransition.start) / 520, 0, 1);
      const amount = smooth(fraction);
      yaw = wrap(cameraTransition.yaw + turn(cameraTransition.yaw, targetYaw) * amount);
      pitch = cameraTransition.pitch + (targetPitch - cameraTransition.pitch) * amount;
      if (fraction < 1) return;
      cameraTransition = null;
    }
    yaw = wrap(targetYaw);
    pitch = targetPitch;
    cameraNeedsPreset = false;
  }

  function cameraAxes(aspect) {
    pitch = Math.max(pitch, groundMinimumPitch(aspect));
    const bearing = skyDirection(yaw, 0);
    const angle = degrees(pitch);
    const horizontal = [-bearing[1], bearing[0], 0];
    const vertical = plus(times(bearing, -Math.sin(angle)), times(zAxis, Math.cos(angle)));
    const camera = plus(times(bearing, Math.cos(angle)), times(zAxis, Math.sin(angle)));
    const compact = aspect < 1.35;
    const eye = plus(plus(FOCUS, times(camera, CAMERA_DISTANCE)), times(horizontal, compact ? .32 : 0));
    const fit = panelCount > 6 ? 1.28 : panelCount > 2 ? 1.13 : 1.06;
    const scale = CAMERA_DISTANCE / (fit * Math.max(compact ? 2.1 : 1.90, 2.04 / aspect));
    return { horizontal, vertical, camera, eye, projection: [scale / aspect, scale] };
  }

  function groundMinimumPitch(aspect) {
    if (!terrainGroundAt) return MIN_PITCH;
    const bearing = skyDirection(yaw, 0);
    const horizontal = [-bearing[1], bearing[0], 0];
    const side = aspect < 1.35 ? .32 : 0;
    const clear = candidate => {
      const radians = degrees(candidate);
      const reach = Math.cos(radians) * CAMERA_DISTANCE;
      const x = FOCUS[0] + bearing[0] * reach + horizontal[0] * side;
      const y = FOCUS[1] + bearing[1] * reach + horizontal[1] * side;
      const z = FOCUS[2] + Math.sin(radians) * CAMERA_DISTANCE;
      if (z < terrainGroundAt(x, y) + .45) return false;
      for (const fraction of [.2, .4, .6, .8]) {
        const px = x * (1 - fraction) + FOCUS[0] * fraction;
        const py = y * (1 - fraction) + FOCUS[1] * fraction;
        const pz = z * (1 - fraction) + FOCUS[2] * fraction;
        if (pz < terrainGroundAt(px, py) + .18) return false;
      }
      return true;
    };
    if (clear(MIN_PITCH)) return MIN_PITCH;
    let low = MIN_PITCH, high = MAX_PITCH;
    for (let index = 0; index < 16; index++) {
      const middle = (low + high) / 2;
      if (clear(middle)) high = middle;
      else low = middle;
    }
    return high;
  }

  function setAxes(uniform, axes) {
    for (const name of ["horizontal", "vertical", "camera", "eye"]) gl.uniform3fv(uniform[name], axes[name]);
    gl.uniform2fv(uniform.projection, axes.projection);
  }

  function drawMesh({ buffer, count }, [rotation, offset]) {
    if (!count) return;
    gl.uniformMatrix3fv(tracker.uniform.rotation, false, rotation);
    gl.uniform3fv(tracker.uniform.offset, offset);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.vertexAttribPointer(tracker.position, 3, gl.FLOAT, false, 24, 0);
    gl.vertexAttribPointer(material, 3, gl.FLOAT, false, 24, 12);
    gl.drawArrays(gl.TRIANGLES, 0, count);
  }

  function drawParts() {
    parts.forEach((part, index) => drawMesh(part, transforms[index]));
  }

  function drawMotorLights() {
    if (!pose.horizontal_active && !pose.vertical_active) return;
    gl.uniform3f(tracker.uniform.lighting, 1, 1, 1);
    if (pose.horizontal_active) drawMesh(motorLight, motorTransforms.horizontal);
    if (pose.vertical_active) drawMesh(motorLight, motorTransforms.vertical);
  }

  function meteorPosition(time, night) {
    if (!night || reducedMotion.matches) {
      nextMeteor = 0;
      meteor = null;
    } else if (meteor && time - meteor.start > 950) {
      meteor = null;
    } else if (!nextMeteor || time >= nextMeteor) {
      if (nextMeteor) {
        const side = Math.random() < 0.5 ? -1 : 1;
        const field = Math.atan((width / height) * 1.69 / CAMERA_DISTANCE);
        meteor = {
          start: time,
          azimuth: degrees(yaw + 180) + side * field * 0.64 - 0.08,
          altitude: degrees(Math.max(7, 12 - pitch * 0.42)),
        };
      }
      nextMeteor = time + 42000 + Math.random() * 50000;
    }
    return meteor ? [meteor.azimuth, meteor.altitude, (time - meteor.start) / 950] : [0, 0, -1];
  }

  function weatherAt(time) {
    if (!weatherTransition) return weatherTarget;
    const progress = clamp((time - weatherTransition.start) / WEATHER_TRANSITION_MS, 0, 1);
    if (progress === 1 || reducedMotion.matches) {
      weatherTransition = null;
      return weatherTarget;
    }
    const fraction = smooth(progress);
    return Object.fromEntries(Object.entries(weatherTarget).map(([field, target]) => {
      const prior = weatherTransition.from[field];
      return [field, prior + (target - prior) * fraction];
    }));
  }

  function drawSky(axes, sun, elevation, time) {
    if (time >= nextMoonUpdate) {
      moon = moonDirection(latitude, longitude, Date.now());
      nextMoonUpdate = time + 60000;
    }
    gl.useProgram(sky.program);
    setAxes(sky.uniform, axes);
    gl.uniform3fv(sky.uniform.sun, sun);
    gl.uniform3fv(sky.uniform.moon, moon);
    gl.uniform1f(sky.uniform.solarElevation, elevation);
    const { clouds, fog, rain, snow, eastWind, northWind } = weather;
    // The cloud position is in world coordinates. Rotating the camera only
    // changes how the layer is viewed, and won't move the layer itself.
    gl.uniform2f(sky.uniform.cloudDrift, cloudOffset, 0);
    gl.uniform4f(sky.uniform.weatherTime, (skyTime % 32) * TAU / 32,
      (skyTime * 22) % 128, (skyTime * 2.45) % 128, (skyTime * .65) % TAU);
    const wind = eastWind * Math.cos(degrees(yaw)) - northWind * Math.sin(degrees(yaw));
    gl.uniform4f(sky.uniform.weather, clouds, fog, rain, snow);
    gl.uniform1f(sky.uniform.weatherWind, wind);
    gl.uniform3fv(sky.uniform.meteor, meteorPosition(skyTime * 1000, elevation < -9 && clouds < 0.9 && fog < 0.7));
    gl.disable(gl.DEPTH_TEST);
    gl.bindBuffer(gl.ARRAY_BUFFER, skyBuffer);
    gl.enableVertexAttribArray(sky.position);
    gl.vertexAttribPointer(sky.position, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function drawTracker(axes, sun, elevation) {
    gl.useProgram(tracker.program);
    setAxes(tracker.uniform, axes);
    gl.enableVertexAttribArray(tracker.position);
    gl.enableVertexAttribArray(material);
    if (sun[2] > 0 && hasStencil) {
      gl.enable(gl.STENCIL_TEST);
      gl.stencilFunc(gl.EQUAL, 0, 0xff);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform1i(tracker.uniform.shadowPass, true);
      gl.uniform2f(tracker.uniform.shadowSlope, sun[0] / sun[2], sun[1] / sun[2]);
      const shade = (1 - 0.85 * weather.shadeClouds) * (1 - 0.65 * weather.fog);
      gl.uniform1f(tracker.uniform.shadowOpacity, 0.32 * clamp(elevation / 10, 0, 1) * shade);
      drawParts();
      gl.disable(gl.BLEND);
      gl.disable(gl.STENCIL_TEST);
    }
    gl.enable(gl.DEPTH_TEST);
    gl.uniform1i(tracker.uniform.shadowPass, false);
    gl.uniform1i(tracker.uniform.panelMesh, false);
    gl.uniform1i(tracker.uniform.spotEnabled, spotEnabled ? 1 : 0);
    gl.uniform1f(tracker.uniform.spotPower, clamp((5 - elevation) / 20, 0.15, 1));
    const lamp = [axes.eye[0] * .52, axes.eye[1] * .52,
      clamp(axes.eye[2] * .55, .28, 1.35)];
    gl.uniform3fv(tracker.uniform.spotOrigin, lamp);
    const ambient = smooth(clamp((elevation + 16) / 34, 0, 1));
    const dusk = (1 - ambient) * smooth(clamp((elevation + 10) / 13, 0, 1));
    const softLight = 1 - 0.16 * weather.shadeClouds * ambient;
    gl.uniform3f(tracker.uniform.lighting, (0.59 + 0.41 * ambient + 0.15 * dusk) * softLight,
      (0.67 + 0.33 * ambient) * softLight, (0.84 + 0.16 * ambient - 0.12 * dusk) * softLight);
    if (spotEnabled && !combined) {
      const azimuth = degrees(angles[0]), elevation = degrees(angles[1]);
      const normal = [Math.sin(azimuth) * Math.cos(elevation),
        Math.cos(azimuth) * Math.cos(elevation), Math.sin(elevation)];
      const across = [-Math.cos(azimuth), Math.sin(azimuth), 0];
      const up = [-Math.sin(azimuth) * Math.sin(elevation),
        -Math.cos(azimuth) * Math.sin(elevation), Math.cos(elevation)];
      const center = [normal[0] * .22, normal[1] * .22, HINGE_HEIGHT + normal[2] * .22];
      const fromLamp = minus(center, lamp);
      const depth = Math.max(.45, Math.abs(dot(fromLamp, normal)));
      gl.uniform2f(tracker.uniform.shadowOffset,
        clamp(dot(fromLamp, across) * .28 / depth, -.5, .5),
        clamp(dot(fromLamp, up) * .85 / depth, -.65, .65));
      gl.uniform3fv(tracker.uniform.panelCenter, center);
      gl.uniform3fv(tracker.uniform.panelAcross, across);
      gl.uniform3fv(tracker.uniform.panelUp, up);
      gl.uniform3fv(tracker.uniform.panelNormal, normal);
      drawMesh(parts[0], transforms[0]);
      drawMesh(parts[1], transforms[1]);
      gl.uniform1i(tracker.uniform.panelMesh, true);
      drawMesh(parts[2], transforms[2]);
      gl.uniform1i(tracker.uniform.panelMesh, false);
      drawMesh(links, transforms[3]);
    } else drawParts();
  }

  function drawEndstopLights() {
    if (!Object.values(pose.endstops ?? {}).some(stop => stop.active)) return;
    gl.uniformMatrix3fv(tracker.uniform.rotation, false, IDENTITY);
    gl.uniform3f(tracker.uniform.lighting, 1, 1, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, ledBuffer);
    gl.vertexAttribPointer(tracker.position, 3, gl.FLOAT, false, 24, 0);
    gl.vertexAttribPointer(material, 3, gl.FLOAT, false, 24, 12);
    for (const [direction, point] of Object.entries(endstopPoints)) {
      if (!pose.endstops?.[direction]?.active || diagnosticPins.has(direction)) continue;
      gl.uniform3fv(tracker.uniform.offset, point);
      gl.drawArrays(gl.TRIANGLES, 0, diodes.length / 6);
    }
  }

  function partHidesLight(axes, ray) {
    const distance = Math.hypot(...ray);
    const front = times(ray, -LED_RADIUS / distance);
    const limit = 1 - .003 / distance;
    const probes = [
      plus(ray, front),
      ...[axes.horizontal, axes.vertical].flatMap(axis => [-1, 1].map(side => (
        plus(plus(ray, times(front, .60)), times(axis, side * .76 * LED_RADIUS))
      ))),
    ];
    return probes.every(probe => parts.some((part, index) => (
      rayIntersects(part.occluder, transforms[index], axes.eye, probe, limit)
    )));
  }

  function revealMarker(element, visible, time) {
    const previous = markerVisibility.get(element);
    if (!previous) {
      markerVisibility.set(element, { aim: visible, visible, since: time });
      element.toggleAttribute("data-visible", visible);
      return;
    }
    if (previous.aim !== visible) {
      previous.aim = visible;
      previous.since = time;
    }
    if (previous.visible === visible) return;
    if (time - previous.since < (visible ? 100 : 55)) {
      pendingMarkerChange = true;
      return;
    }
    previous.visible = visible;
    element.toggleAttribute("data-visible", visible);
  }

  function projectPoint(axes, width, height, point) {
    const ray = minus(point, axes.eye);
    const depth = -dot(ray, axes.camera);
    if (depth <= 0) return null;
    const x = width * (0.5 + dot(ray, axes.horizontal) * axes.projection[0] / (2 * depth));
    const y = height * (0.5 - dot(ray, axes.vertical) * axes.projection[1] / (2 * depth));
    return { x, y, ray };
  }

  function projectCabinet(axes, width, height, point) {
    if (dot(minus(axes.eye, point), cabinet.outward) <= .1) return null;
    const position = projectPoint(axes, width, height, point);
    if (!position || position.x < 6 || position.x > width - 6 || position.y < 6 || position.y > height - 6) return null;
    const limit = 1 - .002 / Math.hypot(...position.ray);
    const hidden = parts.some((part, index) => rayIntersects(part.occluder, transforms[index], axes.eye, position.ray, limit));
    return hidden ? null : position;
  }

  function showCabinetAlert(alerts, severity) {
    const refocus = alerts.some(alert => !activeCabinetAlerts.includes(alert))
      || (alerts.length && severity === "red" && cabinetAlarm.dataset.severity === "amber");
    activeCabinetAlerts = alerts;
    const level = alerts.length ? severity : "";
    const changed = cabinetAlarm.dataset.severity !== level;
    cabinetAlarm.dataset.severity = level;
    if (refocus) selectView("cabinet");
    return changed;
  }

  function showReception(receivedAt, available) {
    const state = !Number.isFinite(receivedAt) ? "" : available ? "live" : "offline";
    if (reception.dataset.state !== state) {
      reception.dataset.state = state;
      reception.title = state === "live" ? "Données du traqueur reçues" : "Liaison traqueur interrompue";
      reception.setAttribute("aria-label", reception.title);
      scheduleRender();
    }
    if (state !== "live") {
      receptionPulse?.cancel();
      lastReceipt = undefined;
      return;
    }
    if (Number.isFinite(lastReceipt) && receivedAt <= lastReceipt) return;
    lastReceipt = receivedAt;
    if (reducedMotion.matches || document.hidden || !visible) return;
    receptionPulse?.cancel();
    receptionPulse = reception.firstElementChild.animate(
      [{ transform: "scale(.75)", opacity: .8 }, { transform: "scale(1.8)", opacity: 0 }],
      { duration: 780, easing: "ease-out" },
    );
  }

  function setDiagnostics(items = []) {
    const located = items.map(item => ({
      ...item, targets: item.targets.filter(target => Object.hasOwn(markers, target)),
    })).filter(item => item.targets.length);
    const signature = JSON.stringify(located);
    if (signature === lastDiagnostics) return false;
    lastDiagnostics = signature;
    diagnosticPins.clear();
    diagnosticCaptions.length = 0;
    for (const { targets, label: text, severity } of located) {
      for (const target of targets) {
        const element = document.createElement("div");
        element.className = "diagnostic-pin";
        element.dataset.target = target;
        element.dataset.severity = severity;
        element.hidden = true;
        const symbol = document.createElement("span");
        symbol.className = "diagnostic-symbol";
        symbol.textContent = targets.length > 1 ? directions[target] : severity === "alarm" ? "!" : "i";
        element.append(symbol);
        diagnosticPins.set(target, element);
      }
      const label = document.createElement("span");
      label.className = "diagnostic-caption";
      label.dataset.severity = severity;
      label.textContent = text;
      label.hidden = true;
      diagnosticCaptions.push({ label, targets });
    }
    diagnosticLayer.replaceChildren(...diagnosticPins.values(), ...diagnosticCaptions.map(group => group.label));
    return true;
  }

  function updateMarkers(axes, width, height, time) {
    const active = Object.values(markers).map(element => pose.endstops?.[element.dataset.marker]?.active ? 1 : 0);
    const signature = [yaw, pitch, ...angles, width, height, ...active, lastDiagnostics, cabinetAlarm.dataset.severity, reception.dataset.state].join("/");
    if (signature === lastMarkerView && !pendingMarkerChange) return;
    lastMarkerView = signature;
    pendingMarkerChange = false;

    for (const [direction, element] of Object.entries(markers)) {
      if (!pose.endstops?.[direction]?.active || diagnosticPins.has(direction)) {
        element.hidden = true;
        element.removeAttribute("data-visible");
        markerVisibility.delete(element);
        continue;
      }
      element.hidden = false;
      const point = endstopPoints[direction];
      const projected = projectPoint(axes, width, height, point);
      if (!projected || projected.x < 6 || projected.x > width - 6 || projected.y < 6 || projected.y > height - 6) {
        revealMarker(element, false, time);
        continue;
      }
      const { x, y, ray } = projected;
      const occluded = partHidesLight(axes, ray);
      const axis = minus([0, 0, point[2]], axes.eye);
      const mastX = width * (0.5 + dot(axis, axes.horizontal) * axes.projection[0] / (-2 * dot(axis, axes.camera)));
      const shift = clamp((x - mastX) * .50, -15, 15);
      element.style.setProperty("--label-shift", `${clamp(shift, 26 - x, width - x - 26)}px`);
      element.style.left = `${x}px`;
      element.style.top = `${y}px`;
      revealMarker(element, !occluded, time);
    }

    const positions = new Map();
    for (const [target, element] of diagnosticPins) {
      const projected = projectPoint(axes, width, height, endstopPoints[target]);
      if (!projected) {
        element.hidden = true;
        continue;
      }
      const { x, y, ray } = projected;
      element.hidden = x < 0 || x > width || y < 0 || y > height;
      if (element.hidden) continue;
      element.style.left = `${x}px`;
      element.style.top = `${y}px`;
      element.toggleAttribute("data-behind", partHidesLight(axes, ray));
      positions.set(target, projected);
    }
    for (const { label, targets } of diagnosticCaptions) {
      const points = targets.flatMap(target => positions.has(target) ? [positions.get(target)] : []);
      label.hidden = !points.length;
      if (label.hidden) continue;
      const x = points.reduce((sum, point) => sum + point.x, 0) / points.length;
      const top = Math.min(...points.map(point => point.y));
      const below = top < 36;
      const y = below ? Math.min(height - 22, Math.max(...points.map(point => point.y)) + 16) : top - 16;
      label.style.left = `${clamp(x, 58, width - 58)}px`;
      label.style.top = `${y}px`;
      label.toggleAttribute("data-below", below);
    }
    const signal = reception.dataset.state && projectCabinet(axes, width, height, cabinet.reception);
    const alert = cabinetAlarm.dataset.severity && projectCabinet(axes, width, height, cabinet.alert);
    for (const [element, position] of [[reception, signal], [cabinetAlarm, alert]]) {
      element.hidden = !position;
      if (position) {
        element.style.left = `${position.x}px`;
        element.style.top = `${position.y}px`;
      }
    }
  }

  function updateCompass(azimuth, trackerElevation, sunElevation) {
    const heading = wrap(yaw + 180);
    const sunBearing = Number.isFinite(pose.sun_azimuth) && sunElevation >= 0 ? pose.sun_azimuth : null;
    const signature = `${heading}/${azimuth}/${trackerElevation}/${sunBearing}`;
    if (signature === lastCompass) return;
    lastCompass = signature;
    const place = (element, bearing, radius) => {
      const relative = degrees(bearing - heading);
      element.style.left = `${50 + radius * Math.sin(relative)}%`;
      element.style.top = `${50 - radius * Math.cos(relative)}%`;
    };
    compassLabels.forEach(label => place(label, Number(label.dataset.bearing), 39));
    trackerNeedle.style.transform = `rotate(${azimuth - heading}deg)`;
    sunNeedle.hidden = sunBearing === null;
    if (sunBearing !== null) place(sunNeedle, sunBearing, 27);
    const label = `${Math.round(azimuth) % 360}° | ${Math.round(trackerElevation)}°`;
    if (headingLabel.textContent !== label) headingLabel.textContent = label;
  }

  function render(time) {
    frame = 0;
    if (!pose || !width || !height || !visible || document.hidden) return;
    const [azimuth, angle] = at(time);
    updateGeometry(azimuth, angle);
    setCamera(time, azimuth);
    if (tiltTransition) {
      const progress = clamp((time - tiltTransition.start) / 210, 0, 1);
      pitch = tiltTransition.from + (tiltTransition.target - tiltTransition.from) * smooth(progress);
      if (progress === 1) tiltTransition = null;
    }
    pitch = Math.max(pitch, groundMinimumPitch(width / height));
    for (const control of elevationControls) {
      const disabled = Number(control.dataset.tilt) > 0 ? pitch >= MAX_PITCH : pitch <= groundMinimumPitch(width / height);
      if (control.disabled !== disabled) control.disabled = disabled;
    }
    const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1.3), 2, Math.sqrt(1550000 / (width * height)));
    const pixelsX = Math.max(1, Math.round(width * dpr)), pixelsY = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== pixelsX || canvas.height !== pixelsY) {
      canvas.width = pixelsX;
      canvas.height = pixelsY;
    }
    const axes = cameraAxes(width / height);
    const cameraHeight = axes.eye[2].toFixed(3);
    if (canvas.dataset.cameraHeight !== cameraHeight) canvas.dataset.cameraHeight = cameraHeight;
    const hasSun = Number.isFinite(pose.sun_elevation) && Number.isFinite(pose.sun_azimuth);
    const elevation = hasSun ? pose.sun_elevation : 20;
    const sun = hasSun ? skyDirection(pose.sun_azimuth, elevation) : [0, 0, -1];
    weather = weatherAt(time);
    const weatherAnimating = !reducedMotion.matches && (
      Boolean(weather.rain || weather.snow)
      || (elevation < -5 && weather.clouds < .95)
      || weather.clouds > .06
    );
    if (weatherAnimating && lastSkyFrame !== null) {
      const elapsed = (time - lastSkyFrame) / 1000;
      skyTime += elapsed;
      // Both cloud noise layers repeat every 32 world units.
      cloudOffset = (cloudOffset + elapsed * (.020 + weather.speed * .010)) % 32;
    }
    lastSkyFrame = weatherAnimating ? time : null;
    gl.viewport(0, 0, pixelsX, pixelsY);
    gl.clear(gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    drawSky(axes, sun, elevation, time);
    ignTerrain?.draw(axes, elevation);
    drawTracker(axes, sun, elevation);
    drawEndstopLights();
    drawMotorLights();
    updateMarkers(axes, width, height, time);
    updateCompass(azimuth, angle, hasSun ? elevation : -90);
    if (time < segment.start + segment.duration || cameraTransition || tiltTransition
        || pendingMarkerChange || weatherTransition || weatherAnimating) {
      scheduleRender();
    }
  }

  function scheduleRender() {
    if (!frame && !disposed && visible && !document.hidden) frame = requestAnimationFrame(render);
  }

  function selectView(view) {
    tiltTransition = null;
    selectedView = view;
    cameraNeedsPreset = true;
    cameraTransition = reducedMotion.matches ? null : { start: performance.now(), yaw, pitch };
    views.forEach(item => item.setAttribute("aria-pressed", String(item.dataset.view === view)));
    scheduleRender();
  }

  function clearPreset() {
    selectedView = null;
    cameraTransition = null;
    views.forEach(button => button.setAttribute("aria-pressed", "false"));
  }

  function orbit(step, vertical = 0) {
    tiltTransition = null;
    yaw = wrap(yaw - step);
    pitch = clamp(pitch + vertical, groundMinimumPitch(width / height), MAX_PITCH);
    clearPreset();
    scheduleRender();
  }

  function tilt(step) {
    const target = clamp((tiltTransition?.target ?? pitch) + step,
      groundMinimumPitch(width / height), MAX_PITCH);
    clearPreset();
    if (reducedMotion.matches) pitch = target;
    else tiltTransition = { start: performance.now(), from: pitch, target };
    scheduleRender();
  }

  views.forEach(button => button.addEventListener("click", () => selectView(button.dataset.view), options));
  for (const control of elevationControls) {
    control.addEventListener("click", () => tilt(Number(control.dataset.tilt)), options);
  }
  canvas.addEventListener("pointerdown", event => {
    if (event.button !== 0 || pointer) return;
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
  }, options);
  canvas.addEventListener("pointermove", event => {
    if (pointer?.id !== event.pointerId) return;
    const x = event.clientX - pointer.x;
    const y = event.pointerType === "touch" ? 0 : (event.clientY - pointer.y) * 0.24;
    if (x || y) orbit(x * 0.55, y);
    pointer.x = event.clientX;
    pointer.y = event.clientY;
  }, options);
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) {
    canvas.addEventListener(name, event => { if (pointer?.id === event.pointerId) pointer = null; }, options);
  }
  canvas.addEventListener("keydown", event => {
    const steps = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, 4], ArrowDown: [0, -4] };
    const step = steps[event.key];
    if (!step) return;
    event.preventDefault();
    if (step[0]) orbit(step[0]);
    else tilt(step[1]);
  }, options);
  document.addEventListener("visibilitychange", () => {
    lastSkyFrame = null;
    scheduleRender();
  }, options);
  reducedMotion.addEventListener("change", scheduleRender, options);
  const resize = new ResizeObserver(([entry]) => {
    width = Math.round(entry.contentRect.width);
    height = Math.round(entry.contentRect.height);
    scheduleRender();
  });
  resize.observe(canvas);
  const intersection = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible) scheduleRender();
    else lastSkyFrame = null;
  });
  intersection.observe(canvas);

  return {
    setIgnTerrain(grid, nearBuffer, outerGrid, closeGrid, options = {}) {
      ignTerrain?.dispose();
      ignTerrain = grid && nearBuffer
        ? createIgnTerrain(gl, grid, nearBuffer, outerGrid, closeGrid, options) : null;
      ignTerrain?.setDistanceScale(options.distanceScale ?? .6);
      if (ignTerrain) {
        const samples = new Float32Array(nearBuffer);
        const origin = samples[128 * 256 + 128];
        terrainGroundAt = (x, y) => {
          const pixelX = clamp(128 + x / .44, 0, 254.999);
          const pixelY = clamp(128 - y / .477, 0, 254.999);
          const column = Math.floor(pixelX), row = Math.floor(pixelY);
          const fx = pixelX - column, fy = pixelY - row;
          const a = samples[row * 256 + column], b = samples[row * 256 + column + 1];
          const c = samples[(row + 1) * 256 + column], d = samples[(row + 1) * 256 + column + 1];
          return a * (1 - fx) * (1 - fy) + b * fx * (1 - fy)
            + c * (1 - fx) * fy + d * fx * fy - origin - .004;
        };
      } else terrainGroundAt = null;
      scheduleRender();
    },
    setSpot(enabled) {
      spotEnabled = Boolean(enabled);
      scheduleRender();
    },
    getCamera() {
      return { yaw, pitch, needsPreset: cameraNeedsPreset || Boolean(cameraTransition) };
    },
    setWeather(value) {
      const next = skyWeather(value);
      if (Object.keys(next).every(key => next[key] === weatherTarget[key])) return;
      const time = performance.now();
      weatherTransition = pose && !reducedMotion.matches ? { start: time, from: weatherAt(time) } : null;
      weatherTarget = next;
      scheduleRender();
    },
    showReception,
    setPose(value, context = {}) {
      const time = performance.now();
      const locationChanged = context.latitude !== latitude || context.longitude !== longitude;
      if (locationChanged) {
        ({ latitude, longitude } = context);
        nextMoonUpdate = 0;
      }
      const azimuth = value.tracker_azimuth, elevation = value.tracker_elevation;
      const anglesChanged = azimuth !== pose?.tracker_azimuth || elevation !== pose?.tracker_elevation;
      if (!pose || context.reset || (anglesChanged && reducedMotion.matches)) {
        segment = { azimuth, elevation, azimuthStep: 0, elevationStep: 0, start: time, duration: 1 };
        cameraTransition = null;
        if (!pose || context.reset) {
          if (pose || !cameraState) cameraNeedsPreset = true;
          nextMoonUpdate = 0;
        }
      } else if (anglesChanged) {
        const [fromAzimuth, fromElevation] = at(time);
        segment = {
          azimuth: fromAzimuth, elevation: fromElevation,
          azimuthStep: turn(fromAzimuth, azimuth), elevationStep: elevation - fromElevation,
          start: time, duration: clamp(time - sampleTime, 520, 2200),
        };
      }
      const sunlightChanged = value.sun_azimuth !== pose?.sun_azimuth || value.sun_elevation !== pose?.sun_elevation;
      const motorChanged = value.horizontal_active !== pose?.horizontal_active || value.vertical_active !== pose?.vertical_active;
      const endstopsChanged = Object.keys(markers).some(direction =>
        value.endstops?.[direction]?.active !== pose?.endstops?.[direction]?.active);
      if (!pose || context.reset || anglesChanged || value.received_at !== pose.received_at) sampleTime = time;
      pose = value;
      const diagnosticsChanged = setDiagnostics(value.diagnostics);
      const cabinetChanged = showCabinetAlert(value.cabinet_alerts ?? [], value.cabinetSeverity);
      showReception(value.received_at, !context.offline);
      if (context.reset || locationChanged || anglesChanged || sunlightChanged || endstopsChanged
          || motorChanged || diagnosticsChanged || cabinetChanged) {
        scheduleRender();
      }
    },
    dispose() {
      disposed = true;
      ignTerrain?.dispose();
      diagnosticLayer.replaceChildren();
      receptionPulse?.cancel();
      reception.hidden = true;
      cabinetAlarm.hidden = true;
      subscriptions.abort();
      resize.disconnect();
      intersection.disconnect();
      if (frame) cancelAnimationFrame(frame);
      gl.disableVertexAttribArray(sky.position);
      gl.disableVertexAttribArray(tracker.position);
      gl.disableVertexAttribArray(material);
      gl.deleteBuffer(skyBuffer);
      gl.deleteBuffer(ledBuffer);
      gl.deleteBuffer(motorLight.buffer);
      parts.forEach(({ buffer }) => gl.deleteBuffer(buffer));
      gl.deleteProgram(sky.program);
      gl.deleteProgram(tracker.program);
    },
  };
}
