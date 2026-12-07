/* Geometry reused from the approved Flore Solaris mock-up. Coordinates: east, north, up. */
export const degrees = value => value * Math.PI / 180;
export const plus = (a, b) => a.map((value, i) => value + b[i]);
export const times = (a, factor) => a.map(value => value * factor);
export const minus = (a, b) => plus(a, times(b, -1));
export const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
const cross = ([x, y, z], [a, b, c]) => [y * c - z * b, z * a - x * c, x * b - y * a];
const unit = vector => times(vector, 1 / Math.hypot(...vector));
const midpoint = (a, b, fraction) => plus(a, times(minus(b, a), fraction));
export const zAxis = [0, 0, 1];
const xAxis = [1, 0, 0];
const yAxis = [0, 1, 0];
const worldAxes = [xAxis, yAxis, zAxis];

export function createTrackerGeometry(pose) {
  const azimuth = degrees(pose.tracker_azimuth);
  const elevation = degrees(pose.tracker_elevation);
  const front = [Math.sin(azimuth), Math.cos(azimuth), 0];
  const across = [-Math.cos(azimuth), Math.sin(azimuth), 0];
  const normal = plus(times(front, Math.cos(elevation)), times(zAxis, Math.sin(elevation)));
  const upPanel = plus(times(front, -Math.sin(elevation)), times(zAxis, Math.cos(elevation)));
  const panelAxes = [across, upPanel, normal];
  const swivelAxes = [times(across, -1), front, zAxis];
  const hinge = [0, 0, 1.91];
  const panelCenter = plus(hinge, times(normal, 0.22));
  const point = (u, v, d) => plus(plus(plus(panelCenter, times(across, u)), times(upPanel, v)), times(normal, d));
  const mastPoint = (u, v, z) => plus([0, 0, z], plus(times(across, u), times(front, v)));
  const light = unit([-0.58, -0.65, 1.25]);
  const secondaryLight = unit([0.72, 0.46, 1.03]);
  const materials = {
    concrete: [0.61, 0.65, 0.62], concreteTop: [0.76, 0.80, 0.76],
    galvanized: [0.55, 0.61, 0.60], frame: [0.75, 0.80, 0.80],
    support: [0.25, 0.30, 0.30], rubber: [0.09, 0.13, 0.13],
    steel: [0.40, 0.45, 0.45], chrome: [0.73, 0.79, 0.82],
    backsheet: [0.26, 0.34, 0.35], cellBed: [0.095, 0.16, 0.20],
    glass: [0.10, 0.24, 0.33], busbar: [0.47, 0.61, 0.66],
    brass: [0.64, 0.49, 0.25], connector: [0.16, 0.23, 0.25]
  };
  const vertices = [];
  const furniture = [];

  function triangle(a, b, c, material, brightness = 1, target = vertices) {
    const n = unit(cross(minus(b, a), minus(c, a)));
    const shade = 0.52 + Math.max(0, dot(n, light)) * 0.39 + Math.max(0, dot(n, secondaryLight)) * 0.14;
    const color = material.map(value => Math.min(1, value * shade * brightness));
    for (const corner of [a, b, c]) target.push(...corner, ...color);
  }

  function face(points, material, brightness = 1, target = vertices) {
    for (let i = 1; i < points.length - 1; i += 1) {
      triangle(points[0], points[i], points[i + 1], material, brightness, target);
    }
  }

  function box(center, half, axes, material, top = material, target = vertices) {
    const corner = (x, y, z) => plus(center, plus(plus(times(axes[0], x * half[0]), times(axes[1], y * half[1])), times(axes[2], z * half[2])));
    const corners = [
      corner(-1, -1, -1), corner(1, -1, -1), corner(1, 1, -1), corner(-1, 1, -1),
      corner(-1, -1, 1), corner(1, -1, 1), corner(1, 1, 1), corner(-1, 1, 1)
    ];
    const sides = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
    sides.forEach((side, i) => face(side.map(index => corners[index]), i === 1 ? top : material, 1, target));
  }

  function tube(a, b, radius, material, sides = 24) {
    const along = unit(minus(b, a));
    const u = unit(cross(along, Math.abs(dot(along, zAxis)) > 0.95 ? xAxis : zAxis));
    const v = cross(along, u);
    const ring = position => Array.from({ length: sides }, (_, i) => {
      const angle = 2 * Math.PI * i / sides;
      return plus(position, plus(times(u, radius * Math.cos(angle)), times(v, radius * Math.sin(angle))));
    });
    const base = ring(a), cap = ring(b);
    face([...base].reverse(), material);
    face(cap, material);
    for (let i = 0; i < sides; i += 1) {
      const j = (i + 1) % sides;
      face([base[i], base[j], cap[j], cap[i]], material);
    }
  }

  function blade(left, right) {
    const middle = (left + right) / 2;
    const halfWidth = (right - left) / 2;
    const halfHeight = 0.91;
    box(point(middle, 0, -0.016), [halfWidth, halfHeight, 0.029], panelAxes, materials.backsheet, materials.cellBed);
    for (const side of [-1, 1]) {
      box(point(middle + side * (halfWidth - 0.021), 0, 0.003), [0.021, halfHeight, 0.039], panelAxes, materials.frame);
      box(point(middle, side * (halfHeight - 0.021), 0.003), [halfWidth - 0.042, 0.021, 0.039], panelAxes, materials.frame);
    }
    const cellLeft = left + 0.060, cellRight = right - 0.060;
    const cellBottom = -halfHeight + 0.065, cellTop = halfHeight - 0.065;
    const columns = 6, rows = 10;
    const dx = (cellRight - cellLeft) / columns, dy = (cellTop - cellBottom) / rows;
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < columns; col += 1) {
        const u = cellLeft + dx * (col + 0.5), v = cellBottom + dy * (row + 0.5);
        const x = dx / 2 - 0.006, y = dy / 2 - 0.006, trim = 0.011;
        const stops = [[-x + trim,-y],[x - trim,-y],[x,-y + trim],[x,y - trim],[x - trim,y],[-x + trim,y],[-x,y - trim],[-x,-y + trim]];
        face(stops.map(([px, py]) => point(u + px, v + py, 0.018)), materials.glass, 0.89 + ((row * 17 + col * 11) % 21) / 100);
        for (const bus of [-0.043, 0, 0.043]) {
          const bx = u + bus;
          face([point(bx - 0.0013, v-y+0.004, 0.019), point(bx + 0.0013, v-y+0.004, 0.019), point(bx + 0.0013, v+y-0.004, 0.019), point(bx - 0.0013, v+y-0.004, 0.019)], materials.busbar, 0.64);
        }
      }
    }
    box(point(middle, 0.21, -0.071), [0.13, 0.073, 0.043], panelAxes, materials.connector);
  }

  box([0, 0, 0.047], [0.43, 0.43, 0.047], worldAxes, materials.concrete, materials.concreteTop, furniture);
  box([0, 0, 0.111], [0.26, 0.24, 0.025], worldAxes, materials.steel, materials.galvanized);
  for (const x of [-0.20, 0.20]) {
    for (const y of [-0.18, 0.18]) {
      tube([x,y,0.12], [x,y,0.153], 0.026, materials.chrome, 6);
    }
  }
  tube([0,0,0.13], [0,0,1.77], 0.095, materials.galvanized);
  tube([0,0,1.53], [0,0,1.78], 0.125, materials.support);
  tube([0,0,1.78], [0,0,1.91], 0.077, materials.chrome);
  tube(mastPoint(-0.02, 0, 1.87), mastPoint(-0.27, 0, 1.87), 0.060, materials.galvanized);
  box(mastPoint(-0.33, 0, 1.88), [0.095,0.125,0.112], swivelAxes, materials.support, materials.steel);
  tube(mastPoint(-0.43, 0, 1.87), mastPoint(-0.53, 0, 1.87), 0.076, materials.steel);
  tube(mastPoint(0.02, 0, 1.91), point(0, 0, -0.12), 0.068, materials.chrome);
  for (const v of [-0.44, 0.46]) {
    box(point(0, v, -0.105), [1.32, 0.035, 0.045], panelAxes, materials.support, materials.galvanized);
  }
  for (const u of [-0.72, 0.72]) {
    box(point(u, 0, -0.153), [0.030, 0.60, 0.031], panelAxes, materials.steel);
    tube(mastPoint(0, 0.03, 1.80), point(u, -0.44, -0.18), 0.032, materials.support, 8);
  }
  blade(-1.35, -0.018);
  blade(0.018, 1.35);

  const jackLow = mastPoint(-0.12, -0.11, 0.72);
  const jackHigh = point(-0.70, -0.56, -0.20);
  const barrelEnd = midpoint(jackLow, jackHigh, 0.65);
  tube(jackLow, barrelEnd, 0.069, materials.chrome);
  tube(jackLow, midpoint(jackLow, jackHigh, 0.18), 0.084, materials.support);
  tube(barrelEnd, jackHigh, 0.032, materials.chrome);
  tube(midpoint(jackLow, jackHigh, 0.59), barrelEnd, 0.077, materials.steel);
  for (const joint of [jackLow, jackHigh]) {
    tube(plus(joint, times(across, -0.075)), plus(joint, times(across, 0.075)), 0.033, materials.chrome);
  }
  const sensor = plus(midpoint(jackLow, jackHigh, 0.14), times(across, -0.080));
  box(sensor, [0.024,0.047,0.030], swivelAxes, materials.rubber);
  const cable = [sensor, mastPoint(-0.29,-0.15,0.72), mastPoint(-0.23,-0.21,0.49), mastPoint(-0.12,-0.12,0.47), mastPoint(-0.10,-0.11,0.90), mastPoint(-0.10,-0.10,1.46)];
  for (let i = 1; i < cable.length; i += 1) {
    tube(cable[i - 1], cable[i], 0.013, materials.rubber, 8);
  }
  return {
    equipment: new Float32Array(vertices),
    foundation: new Float32Array(furniture),
    endstopPoints: {
      east: mastPoint(-0.49, 0.07, 1.87),
      west: mastPoint(-0.11, 0.09, 1.74),
      north: midpoint(jackLow, jackHigh, 0.84),
      south: sensor,
    },
  };
}
