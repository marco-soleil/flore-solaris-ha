import { createTrackerGeometry, degrees, dot, minus, plus, times, zAxis } from "./geometry.js";

const VIEW_ANGLES = { front: 202, rear: 105 };

export function projectShadow(vertices, sunAzimuth, sunElevation) {
  if (!Number.isFinite(sunAzimuth) || !Number.isFinite(sunElevation) || sunElevation <= 0) {
    return new Float32Array();
  }
  const azimuth = degrees(sunAzimuth);
  const slope = 1 / Math.tan(degrees(sunElevation));
  const east = Math.sin(azimuth) * slope;
  const north = Math.cos(azimuth) * slope;
  const shadow = new Float32Array(vertices.length);
  for (let i = 0; i < vertices.length; i += 6) {
    shadow[i] = vertices[i] - vertices[i + 2] * east;
    shadow[i + 1] = vertices[i + 1] - vertices[i + 2] * north;
    shadow[i + 2] = 0.002;
  }
  return shadow;
}

const VERTEX_SHADER = `
  attribute vec3 position;
  attribute vec3 material;
  uniform vec3 horizontal, vertical, camera, focus;
  uniform vec2 extent;
  varying vec3 color;
  void main() {
    vec3 point = position - focus;
    gl_Position = vec4(dot(point, horizontal) / extent.x, dot(point, vertical) / extent.y,
                      -dot(point, camera) / 8.0, 1.0);
    color = material;
  }
`;

const FRAGMENT_SHADER = `
  precision mediump float;
  uniform float lighting;
  uniform bool shadowPass;
  varying vec3 color;
  void main() {
    gl_FragColor = shadowPass ? vec4(0.13, 0.22, 0.25, 0.27) : vec4(color * lighting, 1.0);
  }
`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
  return shader;
}

export function createSolarScene(canvas, markers, northMarker, sunMarker, views) {
  const gl = canvas.getContext("webgl", {
    alpha: true, antialias: true, premultipliedAlpha: false,
  });
  if (!gl) return null;
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  gl.clearColor(0, 0, 0, 0);

  const buffers = {
    equipment: gl.createBuffer(), foundation: gl.createBuffer(), shadow: gl.createBuffer(),
  };
  const positions = gl.getAttribLocation(program, "position");
  const materials = gl.getAttribLocation(program, "material");
  gl.enableVertexAttribArray(positions);
  gl.enableVertexAttribArray(materials);
  const uniform = Object.fromEntries([
    "horizontal", "vertical", "camera", "focus", "extent", "lighting", "shadowPass",
  ].map(name => [name, gl.getUniformLocation(program, name)]));
  const counts = { equipment: 0, foundation: 0, shadow: 0 };
  const subscriptions = new AbortController();
  const options = { signal: subscriptions.signal };
  let pose = null;
  let geometry = null;
  let shadowSource = null;
  let frame = 0;
  const selectedView = views.find(button => button.getAttribute("aria-pressed") === "true");
  let yaw = VIEW_ANGLES[selectedView?.dataset.view] ?? VIEW_ANGLES.front;
  let dragX = null;
  let disposed = false;

  function upload(name, data) {
    counts[name] = data.length / 6;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers[name]);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
  }

  function draw(name) {
    if (!counts[name]) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers[name]);
    gl.vertexAttribPointer(positions, 3, gl.FLOAT, false, 24, 0);
    gl.vertexAttribPointer(materials, 3, gl.FLOAT, false, 24, 12);
    gl.drawArrays(gl.TRIANGLES, 0, counts[name]);
  }

  function placeMarker(element, [x, y], width, height) {
    element.hidden = x < 8 || x > width - 8 || y < 8 || y > height - 8;
    if (!element.hidden) {
      element.style.left = `${x}px`;
      element.style.top = `${y}px`;
    }
  }

  function render() {
    frame = 0;
    if (!pose || !geometry) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pixelsX = Math.round(width * dpr);
    const pixelsY = Math.round(height * dpr);
    if (canvas.width !== pixelsX || canvas.height !== pixelsY) {
      canvas.width = pixelsX;
      canvas.height = pixelsY;
    }
    const view = degrees(yaw);
    const pitch = degrees(16);
    const bearing = [Math.sin(view), Math.cos(view), 0];
    const horizontal = [Math.cos(view), -Math.sin(view), 0];
    const vertical = plus(times(bearing, -Math.sin(pitch)), times(zAxis, Math.cos(pitch)));
    const camera = plus(times(bearing, Math.cos(pitch)), times(zAxis, Math.sin(pitch)));
    const focus = [0, 0, 1.39];
    const extentY = Math.max(1.78, 1.80 * height / width);
    const extentX = extentY * width / height;
    const project = point => {
      const relative = minus(point, focus);
      return [
        width * (0.5 + dot(relative, horizontal) / (2 * extentX)),
        height * (0.5 - dot(relative, vertical) / (2 * extentY)),
      ];
    };

    gl.viewport(0, 0, pixelsX, pixelsY);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniform3fv(uniform.horizontal, horizontal);
    gl.uniform3fv(uniform.vertical, vertical);
    gl.uniform3fv(uniform.camera, camera);
    gl.uniform3fv(uniform.focus, focus);
    gl.uniform2f(uniform.extent, extentX, extentY);

    // Project the whole assembly onto the ground. Opaque samples in the shadow
    // pass replace one another; the resulting silhouette has a single opacity.
    gl.disable(gl.DEPTH_TEST);
    gl.uniform1i(uniform.shadowPass, true);
    draw("shadow");
    gl.enable(gl.DEPTH_TEST);
    gl.uniform1i(uniform.shadowPass, false);
    gl.uniform1f(uniform.lighting, pose.sun_elevation <= 0 && pose.sun_elevation !== null ? 0.68 : 1);
    draw("foundation");
    draw("equipment");

    for (const [direction, element] of Object.entries(markers)) {
      const stop = pose.endstops?.[direction];
      if (!stop?.active || !geometry.endstopPoints[direction]) {
        element.hidden = true;
      } else {
        placeMarker(element, project(geometry.endstopPoints[direction]), width, height);
      }
    }
    const north = project([0, 0.85, 0]);
    const base = project([0, 0, 0]);
    const heading = Math.atan2(north[0] - base[0], base[1] - north[1]);
    northMarker.style.transform = `rotate(${heading}rad)`;

    sunMarker.hidden = true;
    if (Number.isFinite(pose.sun_azimuth) && pose.sun_elevation > 0) {
      const azimuth = degrees(pose.sun_azimuth);
      const elevation = degrees(pose.sun_elevation);
      const direction = [
        Math.sin(azimuth) * Math.cos(elevation),
        Math.cos(azimuth) * Math.cos(elevation),
        Math.sin(elevation),
      ];
      // The compass still shows the sun when the scene's camera faces away.
      if (dot(camera, direction) <= 0) {
        placeMarker(sunMarker, project(plus(focus, times(direction, 2.15))), width, height);
      }
    }
  }

  function scheduleRender() {
    if (!frame && !disposed) frame = requestAnimationFrame(render);
  }

  function selectView(button) {
    yaw = VIEW_ANGLES[button.dataset.view];
    views.forEach(item => item.setAttribute("aria-pressed", String(item === button)));
    scheduleRender();
  }
  views.forEach(button => button.addEventListener("click", () => selectView(button), options));
  canvas.addEventListener("pointerdown", event => { dragX = event.clientX; }, options);
  canvas.addEventListener("pointermove", event => {
    if (dragX === null) return;
    yaw += (event.clientX - dragX) * 0.55;
    dragX = event.clientX;
    views.forEach(item => item.setAttribute("aria-pressed", "false"));
    scheduleRender();
  }, options);
  for (const event of ["pointerup", "pointerleave", "pointercancel"]) {
    canvas.addEventListener(event, () => { dragX = null; }, options);
  }
  const observer = new ResizeObserver(scheduleRender);
  observer.observe(canvas);

  return {
    setPose(value) {
      const moved = !pose || pose.tracker_azimuth !== value.tracker_azimuth
        || pose.tracker_elevation !== value.tracker_elevation;
      const sunMoved = !pose || pose.sun_azimuth !== value.sun_azimuth
        || pose.sun_elevation !== value.sun_elevation;
      pose = value;
      if (moved) {
        geometry = createTrackerGeometry(pose);
        upload("equipment", geometry.equipment);
        upload("foundation", geometry.foundation);
        shadowSource = new Float32Array(geometry.foundation.length + geometry.equipment.length);
        shadowSource.set(geometry.foundation);
        shadowSource.set(geometry.equipment, geometry.foundation.length);
      }
      if (moved || sunMoved) {
        upload("shadow", projectShadow(shadowSource, pose.sun_azimuth, pose.sun_elevation));
      }
      scheduleRender();
    },
    dispose() {
      disposed = true;
      subscriptions.abort();
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
      Object.values(buffers).forEach(buffer => gl.deleteBuffer(buffer));
      gl.deleteProgram(program);
    },
  };
}
