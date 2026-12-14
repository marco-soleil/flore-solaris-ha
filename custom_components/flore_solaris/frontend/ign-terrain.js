// Terrain nu issu du MNT IGN, sans bâtiments ni orthophoto.
export function createIgnTerrain(gl, grid, nearBuffer, outerGrid, closeGrid, options = {}) {
  const near = new Float32Array(nearBuffer);
  const origin = near[128 * 256 + 128];
  const size = grid.size, step = grid.step_m;
  const heights = grid.altitudes_m;
  if (heights.length !== size * size) throw Error("Grille IGN incomplète");
  if (closeGrid && closeGrid.altitudes_m.length !== closeGrid.size * closeGrid.size)
    throw Error("Grille IGN proche incomplète");
  const shader = (type, source) => {
    const item = gl.createShader(type);
    gl.shaderSource(item, source);
    gl.compileShader(item);
    if (!gl.getShaderParameter(item, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(item));
    return item;
  };
  const program = gl.createProgram();
  const vertex = shader(gl.VERTEX_SHADER, `
    attribute vec3 position, normal;
    uniform vec3 horizontal, vertical, camera, eye;
    uniform vec2 projection;
    uniform float distanceScale;
    varying vec3 vNormal;
    varying float vHeight;
    varying vec2 vGround;
    varying float vDistance;
    void main() {
      float factor = mix(1.0,distanceScale,smoothstep(35.0,180.0,length(position.xy)));
      vec3 point = vec3(position.xy * factor,position.z) - eye;
      float z = -dot(point, camera);
      gl_Position = vec4(dot(point, horizontal) * projection.x,
        dot(point, vertical) * projection.y, z * 1.00002 - .240005, z);
      vNormal = normal;
      vHeight = position.z;
      vGround = position.xy;
      vDistance = length(point);
    }
  `);
  const fragment = shader(gl.FRAGMENT_SHADER, `
    precision mediump float;
    uniform float daylight;
    varying vec3 vNormal;
    varying float vHeight;
    varying vec2 vGround;
    varying float vDistance;
    float hash(vec2 p) {
      vec3 n = fract(vec3(p.xyx) * .1031);
      n += dot(n, n.yzx + 33.33);
      return fract((n.x + n.y) * n.z);
    }
    float noise(vec2 p) {
      vec2 i = floor(p), f = fract(p);
      f = f * f * (3. - 2. * f);
      return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),
        mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),f.x),f.y);
    }
    void main() {
      if (vNormal.z < 0.) {
        vec3 canopy = mix(vec3(.12,.27,.19),vec3(.29,.43,.31),
          smoothstep(300.,1100.,vDistance));
        canopy *= mix(vec3(.20,.29,.48),vec3(1.),daylight);
        gl_FragColor = vec4(canopy,1.);
        return;
      }
      float meadowPatch = noise(vGround * .31) * .66 + noise(vGround * 1.21) * .34;
      float fine = 0.;
      if (vDistance < 44.) fine = (noise(vGround * vec2(27.,58.))-.5) * .20
        * (1. - smoothstep(13.,44.,vDistance));
      vec3 meadow = mix(vec3(.25,.36,.16),vec3(.43,.55,.25),meadowPatch+fine);
      float broad = noise(vGround * .012);
      float clumps = noise(vGround * .055 + vec2(8.,19.));
      float crowns = noise(vGround * .24 + vec2(3.,11.));
      float crownMask = smoothstep(.49,.70,clumps) * smoothstep(.39,.61,crowns);
      float highGround = smoothstep(-8.,85.,vHeight);
      vec3 hillside = mix(vec3(.21,.35,.19),vec3(.43,.56,.29),highGround*.76+broad*.24);
      hillside = mix(hillside,vec3(.14,.28,.18),crownMask * .72);
      float rock = smoothstep(.63,.82,noise(vGround * .018 + vec2(37.,5.)));
      hillside = mix(hillside,vec3(.48,.49,.43),rock * .32);
      vec3 color = mix(meadow,hillside,smoothstep(28.,160.,vDistance));
      float sunlight = clamp(dot(normalize(vNormal),normalize(vec3(-.25,.4,.88))),0.,1.);
      color *= .83 + .17*sunlight;
      float farRidge = smoothstep(240.,850.,vDistance);
      vec3 distantGrey = mix(vec3(.54,.65,.64),vec3(.67,.74,.72),broad);
      color = mix(color,distantGrey,farRidge * .73);
      float contact = 1. - smoothstep(.44, .95, length(vGround));
      color *= 1. - .22 * contact;
      color *= mix(vec3(.20,.29,.48),vec3(1.),daylight);
      color = mix(color,vec3(.47,.61,.64)*mix(.25,1.,daylight),
        smoothstep(350.,3500.,vDistance)*.13);
      gl_FragColor = vec4(color, 1.);
    }
  `);
  gl.attachShader(program, vertex); gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex); gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
  const meshes = [];
  const sample=(data,count,row,col) => {
    const r=Math.min(count-1.001,Math.max(0,row));
    const c=Math.min(count-1.001,Math.max(0,col));
    const y=Math.floor(r),x=Math.floor(c),fy=r-y,fx=c-x;
    return data[y*count+x]*(1-fx)*(1-fy)
      +data[y*count+x+1]*fx*(1-fy)
      +data[(y+1)*count+x]*(1-fx)*fy
      +data[(y+1)*count+x+1]*fx*fy;
  };
  const crown=(x,y,amount) => {
    const n=Math.sin(x*.31+y*.63)*43758.5453;
    const t=n-Math.floor(n);
    return (t>.45?(t-.45)*amount:0);
  };
  const mesh = (count, sample, xy, spacing, cutout = 0) => {
    const vertices = [], indices = [];
    for (let row = 0; row < count; row++) for (let col = 0; col < count; col++) {
      const z = sample(row, col), left = sample(row, Math.max(0, col - 1));
      const right = sample(row, Math.min(count - 1, col + 1));
      const north = sample(Math.max(0, row - 1), col);
      const south = sample(Math.min(count - 1, row + 1), col);
      const [x,y] = xy(row,col);
      const delta = spacing;
      const nx = (left - right) / (2 * delta), ny = (south - north) / (2 * delta);
      const length = Math.hypot(nx,ny,1);
      vertices.push(x,y,z,nx/length,ny/length,1/length);
      if (row < count - 1 && col < count - 1) {
        const [cx,cy] = xy(row+.5,col+.5);
        if (cutout && Math.abs(cx) < cutout && Math.abs(cy) < cutout) continue;
        const a = row * count + col, b = a + 1, c = a + count;
        indices.push(a,c,b,b,c,c+1);
      }
    }
    const buffer = gl.createBuffer(), index = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);
    meshes.push({ buffer, index, length: indices.length });
  };
  if (outerGrid) {
    if (outerGrid.altitudes_m.length !== outerGrid.size * outerGrid.size)
      throw Error("Grille IGN étendue incomplète");
    const factor=options.vegetated?8:1,count=(outerGrid.size-1)*factor+1;
    const unit=outerGrid.step_m/factor;
    mesh(count,(row,col) => {
      const x=(col-(count-1)/2)*unit,y=((count-1)/2-row)*unit;
      const fade=Math.min(1,Math.max(0,(Math.max(Math.abs(x),Math.abs(y))-1000)/100));
      return sample(outerGrid.altitudes_m,outerGrid.size,row/factor,col/factor)-origin
        +(options.vegetated?crown(x,y,16)*fade:0);
    },
      (row,col) => [(col-(count-1)/2)*unit,
        ((count-1)/2-row)*unit],unit,(size-1)/2*step);
  }
  const factor=options.vegetated?10:1,count=(size-1)*factor+1,unit=step/factor;
  mesh(count,(row,col) => {
    const x=(col-(count-1)/2)*unit,y=((count-1)/2-row)*unit;
    const edge=Math.max(Math.abs(x),Math.abs(y));
    const fade=Math.min(1,Math.max(0,(edge-125)/50),Math.max(0,(1000-edge)/50));
    return sample(heights,size,row/factor,col/factor)-origin
      +(options.vegetated?crown(x,y,8)*fade:0);
  },
    (row,col) => [(col-(count-1)/2)*unit,((count-1)/2-row)*unit],unit,step);
  const bilinear = (data, count, x, y) => {
    x = Math.max(0, Math.min(count - 1.001, x));
    y = Math.max(0, Math.min(count - 1.001, y));
    const col = Math.floor(x), row = Math.floor(y);
    const fx = x - col, fy = y - row;
    const a = data[row*count+col], b = data[row*count+col+1];
    const c = data[(row+1)*count+col], d = data[(row+1)*count+col+1];
    return a*(1-fx)*(1-fy)+b*fx*(1-fy)+c*(1-fx)*fy+d*fx*fy;
  };
  const localSize = 129, localStep = 2*step/(localSize-1);
  const localXY = (row,col) => [(col-(localSize-1)/2)*localStep,
    ((localSize-1)/2-row)*localStep];
  const localHeight = (row,col) => {
    const [x,y] = localXY(row,col);
    const detailed = bilinear(near,256,128+x/.44,128-y/.477)-origin-.004;
    const close = closeGrid || grid;
    const coarse = bilinear(close.altitudes_m,close.size,
      (close.size-1)/2+x/close.step_m,(close.size-1)/2-y/close.step_m)-origin;
    const edge = Math.max(Math.abs(x),Math.abs(y));
    const ratio = Math.max(0,Math.min(1,(edge-45)/20));
    const blend = ratio*ratio*(3-2*ratio);
    return detailed*(1-blend)+coarse*blend;
  };
  mesh(localSize,localHeight,localXY,localStep);
  // Silhouette feuillue sur la ligne de crête visible depuis le traqueur.
  const forestVertices = [], forestIndices = [];
  const forestHeight = (x,y) => bilinear(heights,size,
    (size-1)/2+x/step,(size-1)/2-y/step)-origin;
  const random = (x,y) => {
    const n = Math.sin(x*127.1+y*311.7)*43758.5453;
    return n-Math.floor(n);
  };
  for (let bearing=0;bearing<360;bearing+=.55) {
    const angle=(bearing+(random(bearing,17)-.5)*.18)*Math.PI/180;
    let bestDistance=0,bestAngle=-Infinity;
    for (let distance=115;distance<=950;distance+=15) {
      const x=Math.sin(angle)*distance,y=Math.cos(angle)*distance;
      const elevation=(forestHeight(x,y)-1.4)/distance;
      if (elevation>bestAngle) {bestAngle=elevation;bestDistance=distance;}
    }
    const x=Math.sin(angle)*bestDistance,y=Math.cos(angle)*bestDistance;
    const z=forestHeight(x,y)-.25;
    const height=1.5+random(bearing,31)*2.2;
    const radius=Math.max(2.8,bestDistance*.008);
    const points=[[-1,0],[1,0],[.94,.52],[.68,.78],[.32,.95],
      [-.12,1.04],[-.50,.88],[-.82,.64],[-1,0]];
    for (const [dx,dy] of [[1,0],[0,1]]) {
      const base=forestVertices.length/6;
      forestVertices.push(x,y,z,0,0,-1);
      for (const [u,v] of points) forestVertices.push(
        x+dx*u*radius,y+dy*u*radius,z+v*height,0,0,-1);
      for (let i=0;i<points.length-1;i++) forestIndices.push(base,base+i+1,base+i+2);
    }
  }
  if (forestIndices.length) {
    const buffer=gl.createBuffer(),index=gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(forestVertices),gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,index);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,new Uint16Array(forestIndices),gl.STATIC_DRAW);
    meshes.push({buffer,index,length:forestIndices.length});
  }
  const uniforms = Object.fromEntries(["horizontal","vertical","camera","eye","projection","daylight","distanceScale"]
    .map(name => [name,gl.getUniformLocation(program,name)]));
  const position = gl.getAttribLocation(program,"position"), normal = gl.getAttribLocation(program,"normal");
  let distanceScale = 1;
  return {
    setDistanceScale(value) { distanceScale = Math.max(.5,Math.min(1,value)); },
    draw(axes, solarElevation) {
      gl.enable(gl.DEPTH_TEST);
      gl.useProgram(program);
      for (const name of ["horizontal","vertical","camera","eye"]) gl.uniform3fv(uniforms[name],axes[name]);
      gl.uniform2fv(uniforms.projection,axes.projection);
      gl.uniform1f(uniforms.daylight,Math.max(.1,Math.min(1,(solarElevation+10)/25)));
      gl.uniform1f(uniforms.distanceScale,distanceScale);
      for (const item of meshes) {
        gl.bindBuffer(gl.ARRAY_BUFFER,item.buffer);
        gl.enableVertexAttribArray(position); gl.enableVertexAttribArray(normal);
        gl.vertexAttribPointer(position,3,gl.FLOAT,false,24,0);
        gl.vertexAttribPointer(normal,3,gl.FLOAT,false,24,12);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,item.index);
        gl.drawElements(gl.TRIANGLES,item.length,gl.UNSIGNED_SHORT,0);
      }
      gl.disableVertexAttribArray(position); gl.disableVertexAttribArray(normal);
      gl.disable(gl.DEPTH_TEST);
    },
    dispose() {
      for (const item of meshes) {gl.deleteBuffer(item.buffer);gl.deleteBuffer(item.index);}
      gl.deleteProgram(program);
    },
  };
}
