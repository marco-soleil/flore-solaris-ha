import { createTrackerGeometry, degrees, dot, ecoPanelTransform, HINGE_HEIGHT, minus, plus, times, zAxis } from "./geometry.js";
import { moonDirection, skyDirection, SKY_FRAGMENT, SKY_VERTEX } from "./landscape.js";

const VIEWS = { front: { yaw: 24, pitch: 7 }, rear: { yaw: 204, pitch: -8 } };
const wrap = angle => ((angle % 360) + 360) % 360;
const turn = (from, to) => wrap(to - from + 180) - 180;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const smooth = value => value * value * (3 - 2 * value);
const FOCUS = [0, 0, 1.34];
const CAMERA_DISTANCE = 5.85;

const TRACKER_VERTEX = `
  attribute vec3 position, material;
  uniform vec3 horizontal, vertical, camera, eye, offset;
  uniform vec2 projection, shadowSlope;
  uniform mat3 rotation;
  uniform bool shadowPass;
  varying mediump vec3 color;
  varying mediump float distanceToCamera;
  void main() {
    vec3 world = rotation * position + offset;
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
  uniform float shadowOpacity;
  uniform bool shadowPass;
  varying mediump vec3 color;
  varying mediump float distanceToCamera;
  void main() {
    float shadow = shadowOpacity * (1.0 - smoothstep(13.0, 90.0, distanceToCamera));
    gl_FragColor = shadowPass ? vec4(0.062, 0.10, 0.11, shadow) : vec4(color * lighting, 1.0);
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

export function createSolarScene(canvas, { markers, compass, views, driveType = "separate" }) {
  const gl = canvas.getContext("webgl", { alpha: false, antialias: true, stencil: true });
  if (!gl) return null;
  const cameraUniforms = ["horizontal", "vertical", "camera", "eye", "projection"];
  const sky = makeProgram(gl, SKY_VERTEX, SKY_FRAGMENT, [
    ...cameraUniforms, "sun", "moon", "meteor", "solarElevation", "clock", "weather", "weatherWind",
  ]);
  const tracker = makeProgram(gl, TRACKER_VERTEX, TRACKER_FRAGMENT, [
    ...cameraUniforms, "offset", "rotation", "shadowPass", "shadowSlope", "shadowOpacity", "lighting",
  ]);
  const material = gl.getAttribLocation(tracker.program, "material");
  const skyBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, skyBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);

  const combined = driveType === "combined";
  const mesh = createTrackerGeometry({
    tracker_azimuth: 0, tracker_elevation: combined ? 90 : 0,
  }, { driveType });
  const parts = ["base", "swivel", "panels", "linkages"].map(name => {
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, mesh[name], name === "linkages" ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
    return { buffer, count: mesh[name].length / 6 };
  });
  const links = parts.at(-1);
  const subscriptions = new AbortController();
  const options = { signal: subscriptions.signal };
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const hasStencil = gl.getContextAttributes().stencil;
  const compassLabels = [...compass.querySelectorAll("[data-bearing]")];
  const trackerNeedle = compass.querySelector(".compass-tracker");
  const sunNeedle = compass.querySelector(".compass-sun");
  const headingLabel = compass.querySelector(".compass-heading");
  let pose, segment, sampleTime, angles, endstopPoints, transforms;
  let weather = null;
  let selectedView = views.find(button => button.getAttribute("aria-pressed") === "true")?.dataset.view;
  let yaw = 0, pitch = VIEWS.front.pitch, cameraTransition, cameraNeedsPreset = true;
  let latitude, longitude, nextMoonUpdate = 0, moon = [0, 0, -1];
  let frame = 0, lastFrame = -Infinity, visible = true, disposed = false;
  let pointer, nextMeteor = 0, meteor;
  let lastCompass = "";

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
    }, { linkagesOnly: true, driveType });
    endstopPoints = geometry.endstopPoints;
    gl.bindBuffer(gl.ARRAY_BUFFER, links.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, geometry.linkages);
    transforms = orientMeshes(azimuth, elevation);
    if (combined) transforms[2] = ecoPanelTransform(azimuth, elevation);
  }

  function setCamera(time, azimuth) {
    if (!selectedView) return;
    const preset = combined && selectedView === "rear" ? { yaw: 119, pitch: -10 } : VIEWS[selectedView];
    const targetYaw = azimuth + preset.yaw;
    if (!cameraNeedsPreset && !cameraTransition) {
      if (Math.abs(turn(yaw, targetYaw)) > 35) clearPreset();
      return;
    }
    if (cameraTransition) {
      const fraction = clamp((time - cameraTransition.start) / 520, 0, 1);
      const amount = smooth(fraction);
      yaw = wrap(cameraTransition.yaw + turn(cameraTransition.yaw, targetYaw) * amount);
      pitch = cameraTransition.pitch + (preset.pitch - cameraTransition.pitch) * amount;
      if (fraction < 1) return;
      cameraTransition = null;
    }
    yaw = wrap(targetYaw);
    pitch = preset.pitch;
    cameraNeedsPreset = false;
  }

  function cameraAxes(aspect) {
    const bearing = skyDirection(yaw, 0);
    const angle = degrees(pitch);
    const horizontal = [-bearing[1], bearing[0], 0];
    const vertical = plus(times(bearing, -Math.sin(angle)), times(zAxis, Math.cos(angle)));
    const camera = plus(times(bearing, Math.cos(angle)), times(zAxis, Math.sin(angle)));
    const compact = aspect < 1.35;
    const eye = plus(plus(FOCUS, times(camera, CAMERA_DISTANCE)), times(horizontal, compact ? 0.38 : 0));
    const scale = CAMERA_DISTANCE / Math.max(compact ? 2.1 : 1.90, 2.04 / aspect);
    return { horizontal, vertical, camera, eye, projection: [scale / aspect, scale] };
  }

  function setAxes(uniform, axes) {
    for (const name of ["horizontal", "vertical", "camera", "eye"]) gl.uniform3fv(uniform[name], axes[name]);
    gl.uniform2fv(uniform.projection, axes.projection);
  }

  function drawParts() {
    parts.forEach(({ buffer, count }, index) => {
      if (!count) return;
      const [rotation, offset] = transforms[index];
      gl.uniformMatrix3fv(tracker.uniform.rotation, false, rotation);
      gl.uniform3fv(tracker.uniform.offset, offset);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.vertexAttribPointer(tracker.position, 3, gl.FLOAT, false, 24, 0);
      gl.vertexAttribPointer(material, 3, gl.FLOAT, false, 24, 12);
      gl.drawArrays(gl.TRIANGLES, 0, count);
    });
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
        const field = Math.atan((canvas.clientWidth / canvas.clientHeight) * 1.69 / CAMERA_DISTANCE);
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
    gl.uniform1f(sky.uniform.clock, reducedMotion.matches ? 0 : (time % 1000000) / 1000);
    const { clouds = 0.22, fog = 0, rain = 0, snow = 0, windBearing, windKmh = 0 } = weather ?? {};
    const wind = Number.isFinite(windBearing)
      ? Math.sin(degrees(windBearing - yaw)) * clamp(windKmh / 55, 0, 1) : 0;
    gl.uniform4f(sky.uniform.weather, clouds, fog, rain, snow);
    gl.uniform1f(sky.uniform.weatherWind, wind);
    gl.uniform3fv(sky.uniform.meteor, meteorPosition(time, elevation < -9 && clouds < 0.9 && fog < 0.7));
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
      const shade = (1 - 0.85 * (weather?.clouds ?? 0)) * (1 - 0.65 * (weather?.fog ?? 0));
      gl.uniform1f(tracker.uniform.shadowOpacity, 0.32 * clamp(elevation / 10, 0, 1) * shade);
      drawParts();
      gl.disable(gl.BLEND);
      gl.disable(gl.STENCIL_TEST);
    }
    gl.enable(gl.DEPTH_TEST);
    gl.uniform1i(tracker.uniform.shadowPass, false);
    const ambient = smooth(clamp((elevation + 16) / 34, 0, 1));
    const dusk = (1 - ambient) * smooth(clamp((elevation + 10) / 13, 0, 1));
    const softLight = 1 - 0.16 * (weather?.clouds ?? 0) * ambient;
    gl.uniform3f(tracker.uniform.lighting, (0.59 + 0.41 * ambient + 0.15 * dusk) * softLight,
      (0.67 + 0.33 * ambient) * softLight, (0.84 + 0.16 * ambient - 0.12 * dusk) * softLight);
    drawParts();
  }

  function updateMarkers(axes, width, height) {
    for (const [direction, element] of Object.entries(markers)) {
      element.hidden = true;
      if (!pose.endstops?.[direction]?.active) continue;
      const relative = minus(endstopPoints[direction], axes.eye);
      const z = -dot(relative, axes.camera);
      const x = width * (0.5 + dot(relative, axes.horizontal) * axes.projection[0] / (2 * z));
      const y = height * (0.5 - dot(relative, axes.vertical) * axes.projection[1] / (2 * z));
      if (z <= 0 || x < 8 || x > width - 8 || y < 8 || y > height - 8) continue;
      element.hidden = false;
      element.style.left = `${x}px`;
      element.style.top = `${y}px`;
    }
  }

  function updateCompass(azimuth, elevation) {
    const heading = Math.round(wrap(yaw + 180)) % 360;
    const sunBearing = Number.isFinite(pose.sun_azimuth) && elevation >= 0 ? Math.round(pose.sun_azimuth) : null;
    const trackerBearing = Math.round(azimuth);
    const signature = `${heading}/${trackerBearing}/${sunBearing}`;
    if (signature === lastCompass) return;
    lastCompass = signature;
    const place = (element, bearing, radius) => {
      const relative = degrees(bearing - heading);
      element.style.left = `${50 + radius * Math.sin(relative)}%`;
      element.style.top = `${50 - radius * Math.cos(relative)}%`;
    };
    compassLabels.forEach(label => place(label, Number(label.dataset.bearing), 39));
    trackerNeedle.style.transform = `rotate(${trackerBearing - heading}deg)`;
    sunNeedle.hidden = sunBearing === null;
    if (sunBearing !== null) place(sunNeedle, sunBearing, 27);
    headingLabel.textContent = `Cap ${String(heading).padStart(3, "0")}°`;
  }

  function render(time) {
    frame = 0;
    if (!pose || !visible || document.hidden) return;
    const interactive = time < segment.start + segment.duration || cameraTransition || pointer;
    if (time - lastFrame < (interactive ? 15 : 31)) {
      scheduleRender();
      return;
    }
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (!width || !height) return;
    lastFrame = time;
    const [azimuth, angle] = at(time);
    updateGeometry(azimuth, angle);
    setCamera(time, azimuth);
    const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1.3), 2, Math.sqrt(1550000 / (width * height)));
    const pixelsX = Math.max(1, Math.round(width * dpr)), pixelsY = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== pixelsX || canvas.height !== pixelsY) {
      canvas.width = pixelsX;
      canvas.height = pixelsY;
    }
    const axes = cameraAxes(width / height);
    const hasSun = Number.isFinite(pose.sun_elevation) && Number.isFinite(pose.sun_azimuth);
    const elevation = hasSun ? pose.sun_elevation : 20;
    const sun = hasSun ? skyDirection(pose.sun_azimuth, elevation) : [0, 0, -1];
    gl.viewport(0, 0, pixelsX, pixelsY);
    gl.clear(gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    drawSky(axes, sun, elevation, time);
    drawTracker(axes, sun, elevation);
    updateMarkers(axes, width, height);
    updateCompass(azimuth, hasSun ? elevation : -90);
    const animatedWeather = weather?.rain || weather?.snow;
    const hasStars = elevation < -5 && (weather?.clouds ?? 0) < 0.95;
    if (interactive || (!reducedMotion.matches && (hasStars || animatedWeather))) scheduleRender();
  }

  function scheduleRender() {
    if (!frame && !disposed && visible) frame = requestAnimationFrame(render);
  }

  function selectView(button) {
    selectedView = button.dataset.view;
    cameraNeedsPreset = true;
    cameraTransition = reducedMotion.matches ? null : { start: performance.now(), yaw, pitch };
    views.forEach(item => item.setAttribute("aria-pressed", String(item === button)));
    scheduleRender();
  }

  function clearPreset() {
    selectedView = null;
    cameraTransition = null;
    views.forEach(button => button.setAttribute("aria-pressed", "false"));
  }

  function orbit(step) {
    yaw = wrap(yaw - step);
    clearPreset();
    scheduleRender();
  }

  views.forEach(button => button.addEventListener("click", () => selectView(button), options));
  canvas.addEventListener("pointerdown", event => {
    if (event.button !== 0 || pointer) return;
    pointer = { id: event.pointerId, x: event.clientX };
    canvas.setPointerCapture(event.pointerId);
  }, options);
  canvas.addEventListener("pointermove", event => {
    if (pointer?.id !== event.pointerId || pointer.x === event.clientX) return;
    orbit((event.clientX - pointer.x) * 0.55);
    pointer.x = event.clientX;
  }, options);
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) {
    canvas.addEventListener(name, event => { if (pointer?.id === event.pointerId) pointer = null; }, options);
  }
  canvas.addEventListener("keydown", event => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    orbit(event.key === "ArrowLeft" ? -12 : 12);
  }, options);
  document.addEventListener("visibilitychange", scheduleRender, options);
  reducedMotion.addEventListener("change", scheduleRender, options);
  const resize = new ResizeObserver(scheduleRender);
  resize.observe(canvas);
  const intersection = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible) scheduleRender();
  });
  intersection.observe(canvas);

  return {
    setWeather(value) {
      weather = value;
      scheduleRender();
    },
    setPose(value, context = {}) {
      const time = performance.now();
      if (context.latitude !== latitude || context.longitude !== longitude) {
        ({ latitude, longitude } = context);
        nextMoonUpdate = 0;
      }
      const azimuth = value.tracker_azimuth, elevation = value.tracker_elevation;
      if (!pose || context.reset || reducedMotion.matches) {
        segment = { azimuth, elevation, azimuthStep: 0, elevationStep: 0, start: time, duration: 1 };
        cameraTransition = null;
        if (!pose || context.reset) {
          cameraNeedsPreset = true;
          nextMoonUpdate = 0;
        }
      } else if (azimuth !== pose.tracker_azimuth || elevation !== pose.tracker_elevation) {
        const [fromAzimuth, fromElevation] = at(time);
        segment = {
          azimuth: fromAzimuth, elevation: fromElevation,
          azimuthStep: turn(fromAzimuth, azimuth), elevationStep: elevation - fromElevation,
          start: time, duration: clamp(time - sampleTime, 520, 2200),
        };
      }
      sampleTime = time;
      pose = value;
      scheduleRender();
    },
    dispose() {
      disposed = true;
      subscriptions.abort();
      resize.disconnect();
      intersection.disconnect();
      if (frame) cancelAnimationFrame(frame);
      gl.deleteBuffer(skyBuffer);
      parts.forEach(({ buffer }) => gl.deleteBuffer(buffer));
      gl.deleteProgram(sky.program);
      gl.deleteProgram(tracker.program);
    },
  };
}
