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
export const HINGE_HEIGHT = 1.91;
const ECO_MAST_PIVOT = [0, 0, 1.76];
const ECO_HINGE_GAP = 0.17;

export function ecoTrackerFrame(azimuth, elevation) {
  const a = degrees(azimuth), e = degrees(elevation);
  const normal = [Math.sin(a) * Math.cos(e), Math.cos(a) * Math.cos(e), Math.sin(e)];
  const yz = Math.hypot(normal[1], normal[2]);
  const beam = yz > 1e-8 ? [0, normal[2] / yz, -normal[1] / yz] : yAxis;
  const beamUp = cross(xAxis, beam);
  const rail = cross(beam, normal);
  const upperHinge = plus(ECO_MAST_PIVOT, times(beamUp, ECO_HINGE_GAP));
  return { normal, beam, beamUp, rail, upperHinge };
}

export function ecoPanelTransform(azimuth, elevation) {
  const { normal, beam, rail, upperHinge } = ecoTrackerFrame(azimuth, elevation);
  return [[...rail, ...beam, ...normal], minus(upperHinge, times(normal, ECO_MAST_PIVOT[2] + ECO_HINGE_GAP))];
}

export function createTrackerGeometry(pose, { linkagesOnly = false, driveType = "separate" } = {}) {
  const azimuth = degrees(pose.tracker_azimuth);
  const elevation = degrees(pose.tracker_elevation);
  const front = [Math.sin(azimuth), Math.cos(azimuth), 0];
  const across = [-Math.cos(azimuth), Math.sin(azimuth), 0];
  const normal = plus(times(front, Math.cos(elevation)), times(zAxis, Math.sin(elevation)));
  const upPanel = plus(times(front, -Math.sin(elevation)), times(zAxis, Math.cos(elevation)));
  const panelAxes = [across, upPanel, normal];
  const swivelAxes = [times(across, -1), front, zAxis];
  const hinge = [0, 0, HINGE_HEIGHT];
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
  const base = [], swivel = [], panels = [], linkages = [];
  let vertices = base;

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

  if (driveType === "combined") {
    // The lower beam pivots on the square mast. The upper frame rolls about
    // the two hinges along that beam, as in the Eco-Worthy assembly guide.
    const { beam, beamUp, rail, upperHinge, normal: ecoNormal } =
      ecoTrackerFrame(pose.tracker_azimuth, pose.tracker_elevation);
    const lowerAxes = [xAxis, beam, beamUp];
    const upperAxes = [rail, beam, ecoNormal];
    const lower = (x, y, z) => plus(ECO_MAST_PIVOT, plus(plus(times(xAxis, x), times(beam, y)), times(beamUp, z)));
    const upper = (x, y, z) => plus(upperHinge, plus(plus(times(rail, x), times(beam, y)), times(ecoNormal, z)));
    const zinc = [.67, .70, .69];
    const railZinc = [.59, .66, .69];

    if (!linkagesOnly) {
      box([0, 0, .047], [.41, .41, .047], worldAxes, materials.concrete, materials.concreteTop);
      box([0, 0, .113], [.255, .255, .020], worldAxes, zinc);
      box([0, 0, .933], [.097, .097, .82], worldAxes, zinc);
      for (const [dx, dy] of [[0, 1], [1, 0], [0, -1], [-1, 0]]) {
        const tabX = [-dy, dx, 0];
        const thickness = times(tabX, .012);
        const a = [dx * .095, dy * .095, .43], b = [dx * .095, dy * .095, .135];
        const c = [dx * .238, dy * .238, .135];
        triangle(plus(a, thickness), plus(b, thickness), plus(c, thickness), zinc);
        triangle(minus(a, thickness), minus(c, thickness), minus(b, thickness), materials.steel);
      }
      for (const x of [-.20, .20]) for (const y of [-.20, 0, .20]) {
        tube([x, y, .115], [x, y, .165], .020, materials.chrome, 6);
      }
      for (const x of [-.083, .083]) {
        box([x, 0, 1.76], [.016, .099, .12], worldAxes, zinc);
      }
      tube([-.12, 0, 1.76], [.12, 0, 1.76], .031, materials.chrome, 12);
      box([.123, .027, 1.18], [.034, .097, .15], worldAxes, materials.support, materials.steel);
    }

    vertices = linkages;
    box(lower(0, 0, 0), [.058, .68, .055], lowerAxes, zinc);
    box(lower(0, .62, -.32), [.049, .045, .36], lowerAxes, zinc);
    for (const y of [-.45, .45]) {
      box(lower(0, y, .105), [.051, .059, .040], lowerAxes, materials.steel);
      tube(lower(0, y - .073, .17), lower(0, y + .073, .17), .026, materials.chrome, 10);
    }

    if (!linkagesOnly) {
      // The panel mesh is built in the flat reference pose and rotated by WebGL.
      vertices = panels;
      box(upper(0, 0, .018), [.061, .73, .055], upperAxes, zinc);
      for (const y of [-.45, .45]) {
        box(upper(0, y, .105), [1.50, .045, .035], upperAxes, zinc);
      }
      for (const x of [-1.12, -.37, .37, 1.12]) {
        box(upper(x, 0, .155), [.025, .86, .025], upperAxes, railZinc);
      }

      for (const x of [-.765, .765]) {
        for (const y of [-.448, .448]) {
          box(upper(x, y, .199), [.738, .429, .018], upperAxes, materials.backsheet, materials.cellBed);
          for (const side of [-1, 1]) {
            box(upper(x + side * .736, y, .209), [.014, .44, .029], upperAxes, zinc);
            box(upper(x, y + side * .424, .209), [.721, .014, .029], upperAxes, zinc);
          }
          for (let col = 0; col < 9; col++) for (let row = 0; row < 5; row++) {
            const left = x - .69 + col * .154, low = y - .375 + row * .151;
            face([upper(left, low, .222), upper(left + .145, low, .222),
              upper(left + .145, low + .141, .222), upper(left, low + .141, .222)],
              materials.glass, .90 + ((row * 7 + col * 13) % 8) * .023);
          }
        }
      }
    }

    vertices = linkages;

    function actuator(foot, head, bodyLength, motorSide) {
      const along = unit(minus(head, foot));
      const collar = plus(foot, times(along, Math.min(bodyLength, Math.hypot(...minus(head, foot)) * .8)));
      tube(foot, collar, .035, materials.chrome, 14);
      tube(midpoint(foot, collar, .93), collar, .040, materials.rubber, 14);
      tube(collar, head, .015, materials.chrome, 12);
      const motorBase = plus(plus(foot, times(motorSide, .054)), times(along, .025));
      tube(motorBase, plus(motorBase, times(along, .17)), .039, materials.steel, 12);
      for (const point of [foot, head]) {
        tube(plus(point, times(motorSide, -.048)), plus(point, times(motorSide, .048)), .023, materials.chrome, 10);
      }
    }

    const southFoot = [0, -.125, 1.17], southHead = lower(0, -.55, -.075);
    const westFoot = lower(-.029, .62, -.65), westHead = upper(-.76, .46, .072);
    actuator(southFoot, southHead, .32, xAxis);
    actuator(westFoot, westHead, .53, beam);
    return {
      base: new Float32Array(base),
      swivel: new Float32Array(swivel),
      panels: new Float32Array(panels),
      linkages: new Float32Array(linkages),
      endstopPoints: {
        east: upper(1.37, .46, .109), west: upper(-1.37, .46, .109),
        north: southHead, south: southFoot,
      },
    };
  }

  function blade(left, right) {
    const middle = (left + right) / 2;
    const halfWidth = (right - left) / 2;
    const halfHeight = 0.91;
    box(point(middle, 0, -0.016), [halfWidth - 0.008, halfHeight - 0.008, 0.029], panelAxes, materials.backsheet, materials.cellBed);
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
          face([point(bx - 0.0013, v-y+0.004, 0.019), point(bx + 0.0013, v-y+0.004, 0.019), point(bx + 0.0013, v+y-0.004, 0.019), point(bx - 0.0013, v+y-0.004, 0.019)], materials.busbar, 0.49);
        }
      }
    }
    box(point(middle, 0.21, -0.071), [0.13, 0.073, 0.043], panelAxes, materials.connector);
  }

  if (!linkagesOnly) {
    box([0, 0, 0.047], [0.43, 0.43, 0.047], worldAxes, materials.concrete, materials.concreteTop);
    box([0, 0, 0.111], [0.26, 0.24, 0.025], worldAxes, materials.steel, materials.galvanized);
    for (const x of [-0.20, 0.20]) {
      for (const y of [-0.18, 0.18]) {
        tube([x,y,0.12], [x,y,0.153], 0.026, materials.chrome, 6);
      }
    }
    tube([0,0,0.13], [0,0,1.77], 0.095, materials.galvanized);
    tube([0,0,1.53], [0,0,1.78], 0.125, materials.support);
    tube([0,0,1.78], hinge, 0.077, materials.chrome);

    vertices = swivel;
    tube(mastPoint(-0.02, 0, 1.87), mastPoint(-0.27, 0, 1.87), 0.060, materials.galvanized);
    box(mastPoint(-0.33, 0, 1.88), [0.095,0.125,0.112], swivelAxes, materials.support, materials.steel);
    tube(mastPoint(-0.43, 0, 1.87), mastPoint(-0.53, 0, 1.87), 0.076, materials.steel);
    tube([0,0,0.67], [0,0,0.78], 0.106, materials.steel);
    for (const side of [-1, 1]) {
      box(mastPoint(side * 0.042, -0.105, 0.73), [0.013, 0.042, 0.041], swivelAxes, materials.steel);
    }

    vertices = panels;
    for (const v of [-0.44, 0.46]) {
      box(point(0, v, -0.105), [1.32, 0.035, 0.045], panelAxes, materials.support, materials.galvanized);
    }
    for (const u of [-0.72, 0.72]) {
      box(point(u, 0, -0.153), [0.030, 0.60, 0.031], panelAxes, materials.steel);
    }
    box(point(0, 0.46, -0.224), [0.040, 0.032, 0.119], panelAxes, materials.steel);
    blade(-1.35, -0.018);
    blade(0.018, 1.35);
  }

  vertices = linkages;
  tube(mastPoint(0.02, 0, HINGE_HEIGHT), point(0, 0, -0.12), 0.068, materials.chrome, 12);
  for (const u of [-0.72, 0.72]) {
    tube(mastPoint(0, 0.03, 1.80), point(u, -0.44, -0.18), 0.032, materials.support, 8);
  }

  const jackLow = mastPoint(0, -0.12, 0.73);
  const jackHigh = point(0, 0.46, -0.34);
  const length = Math.hypot(...minus(jackHigh, jackLow));
  const barrelEnd = midpoint(jackLow, jackHigh, Math.min(0.78, 0.89 / length));
  tube(jackLow, barrelEnd, 0.043, materials.chrome, 14);
  tube(jackLow, midpoint(jackLow, barrelEnd, 0.23), 0.053, materials.support, 12);
  tube(barrelEnd, jackHigh, 0.019, materials.chrome, 12);
  tube(midpoint(jackLow, barrelEnd, 0.91), barrelEnd, 0.048, materials.steel, 12);
  for (const joint of [jackLow, jackHigh]) {
    tube(plus(joint, times(across, -0.061)), plus(joint, times(across, 0.061)), 0.022, materials.chrome, 10);
  }
  const sensor = plus(midpoint(jackLow, barrelEnd, 0.20), times(across, -0.048));
  box(sensor, [0.016,0.033,0.021], swivelAxes, materials.rubber);
  const cable = [sensor, mastPoint(-0.07,-0.19,0.70), mastPoint(-0.08,-0.16,0.53), mastPoint(-0.07,-0.07,0.57), mastPoint(-0.07,-0.07,1.45)];
  for (let i = 1; i < cable.length; i += 1) {
    tube(cable[i - 1], cable[i], 0.009, materials.rubber, 8);
  }
  return {
    base: new Float32Array(base),
    swivel: new Float32Array(swivel),
    panels: new Float32Array(panels),
    linkages: new Float32Array(linkages),
    endstopPoints: {
      east: point(1.07, -0.43, -0.19),
      west: point(-1.07, -0.43, -0.19),
      north: midpoint(jackLow, jackHigh, 0.84),
      south: sensor,
    },
  };
}
