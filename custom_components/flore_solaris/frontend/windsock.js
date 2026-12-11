const CLAMP = n => Math.max(0, Math.min(1, n));
const BEARINGS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSO", "SO", "OSO", "O", "ONO", "NO", "NNO"];

export const WIND_UNITS = [
  { label: "km/h", factor: 1 },
  { label: "kt", factor: 1 / 1.852 },
  { label: "m/s", factor: 1 / 3.6 },
];

export function bearingLabel(bearing) {
  const cardinal = BEARINGS[Math.round(bearing / 22.5) % BEARINGS.length];
  return `${cardinal} ${Math.round(bearing) % 360}°`;
}

function bandStations(knots, time, fluttering) {
  const stations = [{ x: 54, y: 22, radius: 13 }];
  for (let i = 0; i < 5; i++) {
    // Each seam stays the same distance from the next seam as the sock bends.
    const fill = CLAMP(knots / 3 - i);
    const bend = 79 * (1 - fill * fill * (3 - 2 * fill));
    const flutter = fluttering
      ? Math.sin(time / 182 - i * .85) * 11 * (.35 + i * .16) * (1 - fill * .82) * CLAMP(knots / 3)
      : 0;
    const angle = (bend + flutter) * Math.PI / 180;
    const previous = stations[i];
    stations.push({
      x: previous.x + 20 * Math.cos(angle),
      y: previous.y + 20 * Math.sin(angle),
      radius: (13 - (i + 1) * 1.65) * (.62 + .38 * fill),
    });
  }
  return stations;
}

function bandEdge(stations, index, side) {
  const station = stations[index];
  const previous = stations[Math.max(index - 1, 0)];
  const next = stations[Math.min(index + 1, 5)];
  const tangent = index === 0 ? 0 : Math.atan2(next.y - previous.y, next.x - previous.x);
  return [station.x - side * Math.sin(tangent) * station.radius,
    station.y + side * Math.cos(tangent) * station.radius];
}

export function createWindsock(canvas) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  let speed = null, displayed = 0, frame = 0, lastTime = null, phase = 0, visible = true;

  function draw(time) {
    frame = 0;
    if (speed === null || !visible || document.hidden) return;
    const elapsed = lastTime === null ? 0 : time - lastTime;
    lastTime = time;
    displayed = reducedMotion.matches ? speed : displayed + (speed - displayed) * (1 - Math.exp(-elapsed / 210));
    if (Math.abs(displayed - speed) < .02) displayed = speed;
    if (!reducedMotion.matches) phase = (phase + elapsed) % (182 * 2 * Math.PI);
    const stations = bandStations(displayed / 1.852, phase, !reducedMotion.matches);

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = "#98aaa7";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(41, 118);
    ctx.lineTo(41, 22);
    ctx.lineTo(53, 22);
    ctx.stroke();
    ctx.fillStyle = "#b3c5bf";
    ctx.fillRect(31, 119, 21, 3);

    for (let i = 0; i < 5; i++) {
      const top = bandEdge(stations, i + 1, -1), bottom = bandEdge(stations, i + 1, 1);
      const shade = ctx.createLinearGradient(...top, ...bottom);
      const colors = i % 2 ? ["#fffaf0", "#b6c0b9"] : ["#f56851", "#a52d25"];
      shade.addColorStop(.24, colors[0]);
      shade.addColorStop(1, colors[1]);
      ctx.fillStyle = shade;
      ctx.beginPath();
      ctx.moveTo(...bandEdge(stations, i, -1));
      ctx.lineTo(...top);
      ctx.quadraticCurveTo(stations[i + 1].x + 2, stations[i + 1].y, ...bottom);
      ctx.lineTo(...bandEdge(stations, i, 1));
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = "#0e151845";
      ctx.lineWidth = .65;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.ellipse(54, 22, 3, 13, 0, 0, 2 * Math.PI);
    ctx.strokeStyle = "#fad9bf";
    ctx.lineWidth = 1.6;
    ctx.stroke();
    if (!reducedMotion.matches && (speed > 0 || displayed > 0)) schedule();
    else lastTime = null;
  }

  function schedule() {
    if (!frame && speed !== null && visible && !document.hidden) frame = requestAnimationFrame(draw);
  }

  function onVisibilityChange() {
    lastTime = null;
    schedule();
  }

  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    onVisibilityChange();
  });
  observer.observe(canvas);
  document.addEventListener("visibilitychange", onVisibilityChange);
  reducedMotion.addEventListener("change", schedule);
  return {
    setSpeed(value) {
      if (value === speed) return;
      if (speed === null) displayed = value ?? 0;
      speed = value;
      if (value === null) lastTime = null;
      schedule();
    },
    dispose() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      reducedMotion.removeEventListener("change", schedule);
    },
  };
}
