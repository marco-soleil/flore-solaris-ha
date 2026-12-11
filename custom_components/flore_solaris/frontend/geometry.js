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
export const DEFAULT_STRUCTURE_COLOR = "#737f80";
export const normalizeStructureColor = value => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)
  ? value.toLowerCase() : DEFAULT_STRUCTURE_COLOR;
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

export function createTrackerGeometry(pose, {
  linkagesOnly = false, driveType = "separate",
  panelCount = driveType === "combined" ? 4 : 2, panelLayout = "horizontal", structureColor = DEFAULT_STRUCTURE_COLOR,
} = {}) {
  const vertical = panelLayout === "vertical";
  const combined = driveType === "combined";
  const portraitColumns = panelCount === 4 ? 2 : Math.min(panelCount, 3);
  const landscapeColumns = panelCount <= 2 ? 1 : panelCount <= 6 ? 2 : 3;
  const portraitRows = Math.ceil(panelCount / portraitColumns);
  const landscapeRows = Math.ceil(panelCount / landscapeColumns);
  const columns = vertical ? portraitColumns : landscapeColumns;
  const rows = vertical ? portraitRows : landscapeRows;
  const moduleWidth = combined ? (portraitColumns < 3 ? 1.525 : 1.15)
    : (portraitRows > 1 ? 1.05 : portraitColumns === 3 ? 1.15 : 1.35);
  const moduleHeight = combined ? .896 : portraitRows > 1 ? 1.31 : 1.82;
  const longSide = Math.max(moduleWidth, moduleHeight);
  const shortSide = Math.min(moduleWidth, moduleHeight);
  const width = vertical ? shortSide : longSide;
  const height = vertical ? longSide : shortSide;
  const maxWidth = Math.max(portraitColumns * shortSide, landscapeColumns * longSide);
  const maxHeight = Math.max(portraitRows * longSide, landscapeRows * shortSide);
  const scale = Math.min(1, 3.8 / maxWidth, 3.2 / maxHeight);
  const panelWidth = scale * width;
  const panelHeight = scale * height;
  const halfWidth = columns * panelWidth / 2;
  const halfHeight = rows * panelHeight / 2;
  const modulePositions = Array.from({ length: panelCount }, (_, index) => {
    const row = Math.floor(index / columns);
    const modules = Math.min(columns, panelCount - row * columns);
    const across = index % columns - (modules - 1) / 2;
    const up = row - (rows - 1) / 2;
    return [across * panelWidth, up * panelHeight];
  });
  const cellsAcross = panelWidth > panelHeight ? 10 : 6;
  const cellsUp = panelWidth > panelHeight ? 6 : 10;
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
  const metal = normalizeStructureColor(structureColor).slice(1).match(/.{2}/g)
    .map(channel => parseInt(channel, 16) / 255);
  const materials = {
    concrete: [0.61, 0.65, 0.62], concreteTop: [0.76, 0.80, 0.76],
    galvanized: metal, frame: [.57, .61, .64],
    support: [0.25, 0.30, 0.30], rubber: [0.09, 0.13, 0.13],
    steel: [0.40, 0.45, 0.45], chrome: [0.73, 0.79, 0.82],
    backsheet: [0.26, 0.34, 0.35], cellBed: [0.095, 0.16, 0.20],
    glass: [0.10, 0.24, 0.33], busbar: [0.47, 0.61, 0.66],
    brass: [0.64, 0.49, 0.25], connector: [0.16, 0.23, 0.25]
  };
  const base = [], swivel = [], panels = [], linkages = [];
  const motorLights = {};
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

  function motorLight(axis, start, end, radius) {
    const length = minus(end, start);
    const along = unit(length);
    const across = unit(cross(along, Math.abs(dot(along, zAxis)) > .95 ? xAxis : zAxis));
    const up = cross(along, across);
    motorLights[axis] = [[...times(across, radius), ...times(up, radius), ...length], start];
  }

  function drawCabinet(height, outward, sensor) {
    const side = cross(outward, zAxis);
    const axes = [side, outward, zAxis];
    const at = (u, depth, z) => plus([0, 0, height + z], plus(times(side, u), times(outward, depth)));
    const body = [.29, .35, .35], cover = [.36, .41, .40];
    box(at(0, .090, 0), [.105, .027, .10], axes, materials.steel);
    box(at(0, .144, 0), [.142, .069, .124], axes, body);
    box(at(0, .215, 0), [.147, .010, .130], axes, cover);
    for (const x of [-.072, .072]) {
      tube(at(x, .225, .063), at(x, .230, .063), .018, materials.rubber, 8);
    }
    for (const x of [-.072, .064]) {
      box(at(x, .145, -.143), [.023, .023, .018], axes, materials.rubber);
    }
    const cable = [sensor, at(-.167, .145, .160), at(-.169, .145, -.105),
      at(-.135, .145, -.178), at(-.086, .145, -.190), at(-.072, .145, -.156)];
    for (let i = 1; i < cable.length; i += 1) tube(cable[i - 1], cable[i], .007, materials.rubber, 8);
    return { reception: at(-.072, .234, .063), alert: at(.072, .234, .063), outward };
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
    const zinc = metal;
    const railZinc = times(metal, .9);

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
        box(upper(0, y, .105), [halfWidth - .025, .045, .035], upperAxes, zinc);
      }
      for (const x of [-.74, -.24, .24, .74].map(factor => factor * halfWidth)) {
        box(upper(x, 0, .155), [.025, halfHeight - .032, .025], upperAxes, railZinc);
      }

      const frameWidth = panelWidth / 2 - .025;
      const frameHeight = panelHeight / 2 - .018;
      for (const [x, y] of modulePositions) {
        box(upper(x, y, .199), [frameWidth, frameHeight, .018], upperAxes, materials.backsheet, materials.cellBed);
        for (const side of [-1, 1]) {
          box(upper(x + side * frameWidth, y, .209), [.014, frameHeight + .012, .029], upperAxes, materials.frame);
          box(upper(x, y + side * frameHeight, .209), [frameWidth - .014, .014, .029], upperAxes, materials.frame);
        }
        const cellWidth = (2 * frameWidth - .08) / cellsAcross;
        const cellHeight = (2 * frameHeight - .08) / cellsUp;
        for (let col = 0; col < cellsAcross; col += 1) for (let row = 0; row < cellsUp; row += 1) {
          const left = x - frameWidth + .04 + col * cellWidth;
          const low = y - frameHeight + .04 + row * cellHeight;
          const right = left + cellWidth - .008, high = low + cellHeight - .008;
          face([upper(left, low, .222), upper(right, low, .222),
            upper(right, high, .222), upper(left, high, .222)],
            materials.glass, .90 + ((row * 7 + col * 13) % 8) * .023);
        }
      }
    }

    vertices = linkages;

    function actuator(foot, head, bodyLength, motorSide, axis) {
      const along = unit(minus(head, foot));
      const barrelLength = Math.min(bodyLength, Math.hypot(...minus(head, foot)) * .8);
      const collar = plus(foot, times(along, barrelLength));
      tube(foot, collar, .035, materials.chrome, 14);
      const lightEnd = barrelLength * .81;
      const lightStart = Math.max(lightEnd - .037, barrelLength * .35);
      motorLight(axis, plus(foot, times(along, lightStart)), plus(foot, times(along, lightEnd)), .038);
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
    actuator(southFoot, southHead, .32, xAxis, "vertical");
    actuator(westFoot, westHead, .53, beam, "horizontal");
    const cabinet = drawCabinet(.98, times(yAxis, -1), southFoot);
    return {
      base: new Float32Array(base),
      swivel: new Float32Array(swivel),
      panels: new Float32Array(panels),
      linkages: new Float32Array(linkages),
      motorLights,
      cabinet,
      endstopPoints: {
        east: upper(halfWidth - .15, .46, .045), west: upper(-halfWidth + .15, .46, .045),
        north: southHead, south: southFoot,
      },
    };
  }

  function blade(middle, center) {
    const halfModule = panelWidth / 2 - .008;
    const halfModuleHeight = panelHeight / 2;
    box(point(middle, center, -.016), [halfModule - .008, halfModuleHeight - .014, .029], panelAxes, materials.backsheet, materials.cellBed);
    for (const side of [-1, 1]) {
      box(point(middle + side * (halfModule - .021), center, .003), [.021, halfModuleHeight - .006, .039], panelAxes, materials.frame);
      box(point(middle, center + side * (halfModuleHeight - .021), .003), [halfModule - .042, .021, .039], panelAxes, materials.frame);
    }
    const dx = (2 * halfModule - .12) / cellsAcross, dy = (2 * halfModuleHeight - .13) / cellsUp;
    for (let row = 0; row < cellsUp; row += 1) for (let col = 0; col < cellsAcross; col += 1) {
      const u = middle - halfModule + .06 + dx * (col + .5);
      const v = center - halfModuleHeight + .065 + dy * (row + .5);
      const x = dx / 2 - .006, y = dy / 2 - .006, trim = .011;
      const corners = [[-x + trim,-y],[x - trim,-y],[x,-y + trim],[x,y - trim],[x - trim,y],[-x + trim,y],[-x,y - trim],[-x,-y + trim]];
      face(corners.map(([px, py]) => point(u + px, v + py, .018)), materials.glass, .89 + ((row * 17 + col * 11) % 21) / 100);
      for (const bus of [-.23, 0, .23]) {
        const bx = u + dx * bus;
        face([point(bx - .0013, v-y+.004, .019), point(bx + .0013, v-y+.004, .019),
          point(bx + .0013, v+y-.004, .019), point(bx - .0013, v+y-.004, .019)], materials.busbar, .49);
      }
    }
    box(point(middle, center + .21, -.071), [.13, .073, .043], panelAxes, materials.connector);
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
      box(point(0, v, -0.105), [halfWidth - .03, .035, .045], panelAxes, materials.support, materials.galvanized);
    }
    for (const u of [-.54, .54].map(factor => halfWidth * factor)) {
      box(point(u, 0, -0.153), [.030, halfHeight * .66, .031], panelAxes, materials.steel);
    }
    box(point(0, 0.46, -0.224), [0.040, 0.032, 0.119], panelAxes, materials.steel);
    for (const [x, y] of modulePositions) blade(x, y);
  }

  vertices = linkages;
  motorLight("horizontal", mastPoint(-.493, 0, 1.87), mastPoint(-.521, 0, 1.87), .078);
  tube(mastPoint(0.02, 0, HINGE_HEIGHT), point(0, 0, -0.12), 0.068, materials.chrome, 12);
  for (const u of [-.54, .54].map(factor => halfWidth * factor)) {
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
  motorLight("vertical", midpoint(jackLow, barrelEnd, .28), midpoint(jackLow, barrelEnd, .32), .046);
  for (const joint of [jackLow, jackHigh]) {
    tube(plus(joint, times(across, -0.061)), plus(joint, times(across, 0.061)), 0.022, materials.chrome, 10);
  }
  const sensor = plus(midpoint(jackLow, barrelEnd, 0.20), times(across, -0.048));
  box(sensor, [0.016,0.033,0.021], swivelAxes, materials.rubber);
  const cabinet = drawCabinet(.56, times(front, -1), sensor);
  return {
    base: new Float32Array(base),
    swivel: new Float32Array(swivel),
    panels: new Float32Array(panels),
    linkages: new Float32Array(linkages),
    motorLights,
    cabinet,
    endstopPoints: {
      east: point(halfWidth * .79, -.43, -.19),
      west: point(-halfWidth * .79, -.43, -.19),
      north: plus(midpoint(jackLow, jackHigh, .84), times(across, -.025)),
      south: plus(sensor, times(across, -.026)),
    },
  };
}
