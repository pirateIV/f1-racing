import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  Quaternion,
  ShaderMaterial,
} from 'three';
import { CITY_FRAG, CITY_VERT, COMMON_GLSL, ROAD_FRAG, ROAD_VERT } from './shaders.js';
import {
  ROAD_HALF_WIDTH,
  SECTORS,
  TRACK_LENGTH,
  UP,
  createRng,
  distanceToTrack,
  sampleTrack,
  smoothstep,
  tunnelFactor,
  vec3,
} from './track.js';

export class Sparks {
  constructor(scene) {
    const rand = createRng(816252);
    this.n = 211;
    const geom = new InstancedBufferGeometry();
    const quad = new PlaneGeometry(1, 1);
    geom.index = quad.index;
    geom.setAttribute('position', quad.attributes.position);

    const seeds = [];
    for (let i = 0; i < this.n; i++) {
      seeds.push(rand(), rand(), rand(), rand());
    }
    geom.setAttribute('seeds', new InstancedBufferAttribute(new Float32Array(seeds), 4));
    geom.instanceCount = this.n;

    this.uniforms = {
      clock: { value: 0 },
      density: { value: 0 },
      velocity: { value: 0 },
    };

    const material = new ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      blending: 2,
      side: 2,
      depthWrite: false,
      vertexShader: `attribute vec4 seeds;
        uniform float clock,density,velocity;
        varying vec2 co; varying float intensity,heat;
        void main(){
          float t=fract(seeds.x+clock*(1.45+seeds.z*1.21));
          float life=.25+.32*seeds.w;
          float s=t*life;
          float vy=1.28+seeds.y*5.24;
          float h=.042+vy*s-9.81*s*s;
          if(h<.0)h=abs(h)*.24;
          float z=1.71+s*(velocity*(.18+.35*seeds.z)+2.);
          float side=seeds.w>.52?1.:-1.;
          float x=(.095+seeds.z*.29+s*(.31+seeds.x*3.49))*side;
          vec3 p=vec3(x,h,z);
          vec3 trail=vec3(side*(.16+seeds.x*.8),vy-19.62*s,velocity*.43);
          vec4 point=modelViewMatrix*vec4(p,1.);
          vec4 next=modelViewMatrix*vec4(p+trail*(.0036+.0108*seeds.y),1.);
          vec2 tangent=normalize(next.xy*point.z-point.xy*next.z+vec2(.00001));
          co=position.xy*2.;
          float width=.0027+.0037*seeds.z;
          vec4 q=mix(point,next,.5+position.x);
          q.xy+=vec2(-tangent.y,tangent.x)*width*co.y;
          gl_Position=projectionMatrix*q;
          intensity=step(seeds.x*.32+seeds.w*.68,density)*(1.-t)*.81;
          heat=1.-t*t;
        }`,
      fragmentShader: `varying vec2 co;varying float intensity,heat;
        void main(){
          float a=intensity*(1.-abs(co.y))*(1.-co.x*.72);
          gl_FragColor=vec4(vec3(5.1,1.48*heat,.22*heat),a);
        }`,
    });

    this.mesh = new Mesh(geom, material);
    this.mesh.name = 'Titanium sparks';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 21;
    scene.add(this.mesh);
  }

  update(carMesh, clock, velocity, density) {
    this.mesh.visible = density > 0.014 && velocity > 10;
    if (this.mesh.visible) {
      this.mesh.position.copy(carMesh.root.position);
      this.mesh.quaternion.copy(carMesh.root.quaternion);
      this.uniforms.clock.value = clock;
      this.uniforms.density.value = density;
      this.uniforms.velocity.value = velocity;
    }
  }
}

export class SkyTraffic {
  constructor(scene) {
    const rand = createRng(372);
    this.units = [];

    const bodyCol = new Color(2304825);
    const cabinCol = new Color(5926008);
    const warmLight = new Color(2.5, 1.53, 0.7);
    const coolLight = new Color(0.28, 1.06, 2.4);
    const tailLight = new Color(3, 0.124, 0.05);

    const box = new BoxGeometry();
    const mat = new MeshBasicMaterial();

    const makeCraft = (name, parts) => {
      const mesh = new InstancedMesh(box, mat, parts.length);
      const m4 = new Matrix4();
      parts.forEach(([x, y, z, sx, sy, sz, color, rotY = 0], idx) => {
        m4.makeRotationY(rotY).scale(vec3(sx, sy, sz)).setPosition(x, y, z);
        mesh.setMatrixAt(idx, m4);
        mesh.setColorAt(idx, color);
      });
      mesh.name = name;
      mesh.computeBoundingSphere();
      scene.add(mesh);
      return mesh;
    };

    const flyerParts = [
      [0, 0, 0, 4.96, 0.62, 1.71, bodyCol],
      [1.24, 0.087, 0, 3.17, 0.48, 1.49, bodyCol],
      [0.14, 0.434, 0, 2.68, 0.31, 1.33, cabinCol],
      [0.36, -0.31, 0, 3.7, 0.15, 1.43, warmLight],
      [-1.4, 0.21, 0, 1.14, 0.48, 1.26, bodyCol],
    ];

    for (const side of [-1, 1]) {
      flyerParts.push(
        [-0.24, 0.02, side * 1.65, 1.32, 0.115, 2.34, bodyCol, -side * 0.24],
        [-0.51, 0.051, side * 2.754, 0.88, 0.192, 0.29, warmLight],
        [-1.98, 0.252, side * 0.826, 0.64, 0.74, 0.08, bodyCol],
        [-2.09, 0.072, side * 0.826, 0.35, 0.21, 0.33, tailLight],
        [-4.517, 0.072, side * 0.826, 4.41, 0.036, 0.04, tailLight]
      );
    }

    for (let i = 0; i < 9; i++) {
      const g = makeCraft(`Sky traffic ${i}`, flyerParts);
      this.units.push({ g, seed: rand(), d: rand(), i });
    }

    const shuttleParts = [];
    for (let car = -1; car <= 1; car++) {
      const z = car * 9.49;
      shuttleParts.push(
        [0, 0, z, 3.44, 2.34, 9.28, bodyCol],
        [0, 0.19, z, 3.49, 0.4, 8.795, coolLight],
        [0, -0.86, z, 3.52, 0.115, 9, warmLight],
        [0, 1.18, z, 3.24, 0.112, 8.94, cabinCol]
      );
      for (let win = -3; win <= 3; win++) {
        shuttleParts.push([0, 0.19, z + win * 1.14, 3.5, 0.42, 0.107, bodyCol]);
      }
    }
    shuttleParts.push(
      [0, 0, 14.16, 3.23, 0.944, 0.1, tailLight],
      [0, 0, -14.16, 3.23, 0.944, 0.1, warmLight]
    );
    this.shuttle = makeCraft('Pacific transit', shuttleParts);
  }

  update(time, cameraPos, enclosed = false) {
    const zBases = [545, 482, -683, -712, 681, -359, 70, 343, 568];
    for (const { g, seed, d, i } of this.units) {
      if (enclosed) {
        g.visible = false;
        continue;
      }
      const x = 295 + Math.sin(seed * 9 + time * 0.039) * 406;
      const y = 71 + d * 65 + Math.sin(seed * 13 + time * 0.34) * 3;
      const z = zBases[i] + Math.cos(seed * 12 + time * 0.08) * 42;
      g.position.set(x, y, z);
      g.rotation.y = Math.cos(seed * 9 + time * 0.039) < 0 ? Math.PI : 0;
      g.visible = g.position.distanceToSquared(cameraPos) < 850 ** 2;
    }

    const shuttleDist = 1627 + Math.sin(time * 0.41) * 167;
    const frame = sampleTrack(shuttleDist);
    this.shuttle.position.copy(
      frame.at(16, 18.93 + 3.3 * Math.cos((Math.PI * 2 * (shuttleDist - 1430)) / 520))
    );
    this.shuttle.quaternion.copy(frame.q);
    this.shuttle.visible = !enclosed && cameraPos.distanceToSquared(this.shuttle.position) < 440 ** 2;
  }
}

const SIGN_WHITE = 12905471;
const SIGN_CYAN = 5166591;
const SIGN_AMBER = 16753742;
const SIGN_RED = 16725013;
const SIGN_DARK = 1845560;
const BEACON_ORANGE = 16756071;
const LIGHT_CYAN = 12115967;
const BEACON_RED = 16725011;

const orientAlong = (dir, up = UP) =>
  new Quaternion().setFromRotationMatrix(
    new Matrix4().makeBasis(up.clone().cross(dir).normalize(), up, dir)
  );

function createSignageTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 2048;
  canvas.height = 2048;
  const ctx = canvas.getContext('2d');

  const drawText = (text, x, y, font, fill = '#fff', align = 'center', maxWidth = 980) => {
    ctx.font = font;
    ctx.fillStyle = fill;
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y, maxWidth);
  };

  const drawSlashes = (x, y, size, count, color) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.transform(1, 0, -0.42, 1, 0, 0);
    for (let i = 0; i < count; i++) {
      ctx.fillStyle = color;
      ctx.fillRect(i * size * 0.56, 0, size * 0.37, size);
    }
    ctx.restore();
  };

  const drawChecker = (x, y, gridSize, cellSize) => {
    ctx.fillStyle = 'white';
    for (let r = 0; r < gridSize; r++) {
      for (let c = 0; c < gridSize; c++) {
        if ((r + c) % 2 === 0) ctx.fillRect(x + r * cellSize, y + c * cellSize, cellSize, cellSize);
      }
    }
  };

  const labels = [
    'SAN FRANCISCO', 'EMBARCADERO', 'FINANCIAL DISTRICT', 'PRESIDIO TUNNEL',
    'MARIN HEADLANDS', 'GOLDEN GATE', 'APEX', '2086', '100', '50',
    'APEX', 'SAN FRANCISCO', 'APEX', 'PACIFIC', '07', 'SF',
  ];
  const backgrounds = [
    '#0b111e', '#1c2737', '#081326', '#ff3e13', '#122634', '#0c1021', '#fa3d17', '#121525',
    '#e6ebed', '#e6ebed', '#111522', '#101520', '#101520', '#142139', '#fc4114', '#173755',
  ];

  for (let i = 0; i < 16; i++) {
    ctx.save();
    ctx.translate((i % 2) * 1024, Math.floor(i / 2) * 256);
    ctx.beginPath();
    ctx.rect(0, 0, 1024, 256);
    ctx.clip();
    ctx.fillStyle = backgrounds[i];
    ctx.fillRect(0, 0, 1024, 256);

    if (i < 6) {
      if (i === 0) {
        drawChecker(30, 49, 6, 26);
        drawChecker(838, 49, 6, 26);
      } else {
        drawSlashes(75, 74, 102, 3, i === 3 ? '#fff' : '#ff4916');
        drawSlashes(853, 74, 102, 3, i === 3 ? '#fff' : '#ff4916');
      }
      drawText(labels[i], 512, 111, 'italic 900 109px Inter', '#fcfdff', 'center', 580);
      drawText(
        i === 0 ? 'G R A N D    P R I X     /     2 0 8 6' : `A P E X    /    S E C T O R    0 ${i}`,
        512,
        194,
        '600 33px Inter',
        '#e6f2ff'
      );
      ctx.fillStyle = '#fff3';
      ctx.fillRect(0, 8, 1024, 3);
      ctx.fillRect(0, 244, 1024, 3);
    } else if (i === 8 || i === 9) {
      drawText(labels[i], 512, 128, '900 254px Inter', '#0b1526', 'center', 870);
    } else if (i === 11 || i === 12) {
      drawText(
        i === 11 ? 'S A N   F R A N C I S C O' : 'P O R T    O F',
        512,
        132,
        '800 200px Inter',
        '#ffeeb5',
        'center',
        960
      );
    } else if (i === 13) {
      drawText('PACIFIC', 512, 112, 'italic 920 187px Inter', '#d7f7ff');
      drawText('T R A N S I T   /   S E C T O R   S F'.replace('S E C T O R   S F', 'S A N   F R A N C I S C O'), 512, 212, '700 34px Inter', '#66e0ff');
    } else if (i === 14 || i === 15) {
      drawText(labels[i], 512, 130, 'italic 900 268px Inter', '#ffffff', 'center', 932);
    } else {
      drawSlashes(88, 57, 138, 3, i === 10 ? '#ff4916' : '#ffffff');
      drawText(labels[i], 613, 130, 'italic 900 226px Inter', '#fff', 'center', 646);
    }
    ctx.restore();
  }

  const texture = new CanvasTexture(canvas);
  texture.anisotropy = 8;
  return texture;
}

class CircuitSignage {
  constructor(city) {
    this.city = city;
    this.map = createSignageTexture();
    this.signs = [];
  }

  add(tileId, pos, quat, width, height, gain = 1) {
    const matrix = new Matrix4().compose(pos, quat, vec3(width, height, 1));
    this.signs.push({ m: matrix, id: tileId, g: gain });
  }

  finish() {
    const mesh = new InstancedMesh(
      new PlaneGeometry(1, 1),
      new ShaderMaterial({
        uniforms: { ...this.city.material.uniforms, sheet: { value: this.map } },
        side: 2,
        vertexShader: `attribute vec2 style;varying vec2 st;varying float gain;varying vec3 P;
          void main(){P=(modelMatrix*instanceMatrix*vec4(position,1.)).xyz;
          vec2 tile=vec2(mod(style.x,2.),7.-floor(style.x/2.));
          st=(tile+mix(vec2(.006),vec2(.994),uv))/vec2(2.,8.);
          gain=style.y;gl_Position=projectionMatrix*viewMatrix*vec4(P,1.);}`,
        fragmentShader: `${COMMON_GLSL}varying vec2 st;varying vec3 P;varying float gain;uniform sampler2D sheet;
          void main(){vec3 albedo=pow(texture2D(sheet,st).rgb,vec3(2.2));
            vec3 c=albedo*(gain+.06*sin(st.y*5600.));
            gl_FragColor=vec4(air(c,P),1.);}`,
      }),
      this.signs.length
    );

    const styles = [];
    this.signs.forEach(({ m, id, g }, i) => {
      mesh.setMatrixAt(i, m);
      styles.push(id, g);
    });
    mesh.geometry.setAttribute('style', new InstancedBufferAttribute(new Float32Array(styles), 2));
    mesh.name = 'Circuit signage';
    this.city.scene.add(mesh);
    this.mesh = mesh;
  }
}

function buildGantriesAndDisplays(city, signage) {
  const flipY = new Quaternion().setFromAxisAngle(UP, Math.PI);

  function addGantry(distance, sectorId) {
    const frame = sampleTrack(distance);
    const put = (x, y, z, w, h, d, color, type = 0, gain = 1) =>
      city.add(frame.at(x, y, z), w, h, d, color, type, frame.q, gain);
    const height = sectorId === 0 ? 8.3 : 7.5;

    put(0, height, 0, 22.6, 2.98, 1.44, SIGN_DARK);
    put(0, height + 1.51, 0, 23, 0.148, 1.71, 5400953);
    put(0, height - 1.43, 0, 23, 0.114, 1.81, SIGN_DARK);
    put(0, height - 1.6, 0, 20, 0.071, 0.633, sectorId === 3 ? SIGN_RED : SIGN_WHITE, 1, 3.2);

    signage.add(sectorId, frame.at(0, height, -0.757), frame.q, 16.62, 2.7, 1.42);
    signage.add(10, frame.at(0, height, 0.757), frame.q.clone().multiply(flipY), 10.1, 2.57, 1.54);

    for (const side of [-1, 1]) {
      put(side * 10.49, height * 0.5, 0, 0.85, height, 1.22, 4016215);
      put(side * 10.49, height * 0.5, -0.67, 0.17, height, 0.1, sectorId === 0 ? SIGN_RED : SIGN_CYAN, 1, 4);
      for (let i = 0; i < 3; i++) {
        const x = side * (8.83 + i * 0.72);
        city.bar(frame.at(x - 0.29, height - 0.85, -0.84), frame.at(x + 0.29, height + 0.85, -0.84), 0.21, SIGN_RED, 1, 2.21, true);
      }
      city.bar(frame.at(side * 10.21, 4.17, 0), frame.at(side * 8.2, height - 1, 0), 0.354, 5399155, 0, 1, true);
      if (sectorId === 0) {
        for (let i = 0; i < 5; i++) {
          put(side * 10.38, 1.84 + 0.69 * i, -0.76, 0.46, 0.368, 0.16, SIGN_RED, 1, 2.9);
        }
      }
    }

    if (sectorId === 0) {
      put(0, height - 2.051, 0, 4.8, 1.176, 1.02, 725019);
      for (let i = -2; i <= 2; i++) {
        put(i * 0.89, height - 2.09, -0.532, 0.645, 0.628, 0.104, 5441801, 1, 0.74);
        put(i * 0.89, height - 2.09, -0.648, 0.36, 0.391, 0.174, SIGN_RED, 9 + i, 1.73);
      }
    }
  }

  city.part('08 • Race gantries', 620);
  for (const [dist, id] of [
    [TRACK_LENGTH - 6, 0], [778, 1], [1870, 2], [3187, 3], [4037, 4], [5310, 5],
  ]) {
    addGantry(dist, id);
  }

  for (const cornerDist of [742, 1736, 2112, 2662, 3355, 4158, 4802, 5068]) {
    for (const [markerOffset, tileId] of [[100, 8], [50, 9]]) {
      const frame = sampleTrack(cornerDist - markerOffset);
      const side = Math.sign(frame.k) || 1;
      city.add(frame.at(-side * 10.08, 2.17), 0.094, 2.42, 0.096, SIGN_DARK, 0, frame.q);
      city.add(frame.at(-side * 10.08, 3.3), 1.62, 1.23, 0.135, SIGN_DARK, 0, frame.q);
      signage.add(tileId, frame.at(-side * 10.08, 3.3, -0.083), frame.q, 1.54, 1.14, 0.923);
    }
  }

  city.part('09 • Circuit displays', 369);
  const displayZones = [
    [792, 910], [1208, 1421], [1605, 1713], [1981, 2105], [2300, 2475], [2540, 2645],
    [2776, 3064], [4108, 4211], [4455, 4611], [4785, 4908], [5076, 5216],
  ];
  for (const [start, end] of displayZones) {
    for (let d = start; d < end; d += 10) {
      const frame = sampleTrack(d);
      const side = d < 1000 ? 1 : Math.sign(sampleTrack(start).k) || 1;
      const quat = frame.q.clone().multiply(new Quaternion().setFromAxisAngle(UP, -side * Math.PI * 0.5));
      const tile = [10, 6, 7, 10, 13, 10, 6][Math.floor(d / 27) % 7];

      city.add(frame.at(side * 10.2, 1.864), 0.27, 2.05, 10.47, SIGN_DARK, 0, frame.q);
      signage.add(tile, frame.at(side * 10, 1.85), quat, 9.95, 1.787, 1.12);

      if ((d - start) % 30 === 0) {
        city.add(frame.at(side * 10.36, 4.51), 0.121, 4.3, 0.12, 7505048, 0, frame.q);
        signage.add(tile === 10 ? 14 : 15, frame.at(side * 10.45, 5.07, -0.08), frame.q, 1.25, 2.731, 1.43);
      }
    }
  }
}

function buildFerryBuilding(city, signage) {
  city.part('10 • Ferry Building', 1000);
  const rot = new Quaternion().setFromAxisAngle(UP, 0.39);
  const clockRot = rot.clone().multiply(new Quaternion().setFromAxisAngle(vec3(1, 0, 0), Math.PI * 0.5));
  const origin = vec3(320, 0, -1001);
  const local = (x, y, z) => vec3(x, y, z).applyQuaternion(rot).add(origin);

  const put = (x, y, z, w, h, d, color = 13546136, type = 3, gain = 1, shape = 'box') =>
    city.add(local(x, y, z), w, h, d, color, type, rot, gain, shape);

  put(0, 0, -2, 185, 8, 68, 6838099);
  put(0, 9, -2, 165, 13, 29);
  put(0, 15.46, -2, 169, 0.912, 31, 4679526);
  put(0, 19, 0, 159, 6.6, 23);
  put(0, 22.81, 0, 166, 1.29, 25, 4679526);
  put(0, 25.03, -1, 162, 3, 18, 4679526);
  put(0, 16.34, 12.72, 164, 0.42, 1.6, 11900276);
  put(0, 22.05, 12.08, 162, 0.45, 1.23, 15783853);
  put(0, 22.41, 12.12, 164, 0.23, 1.78, 9593925);
  put(0, 15.67, 14.17, 167, 0.091, 0.39, SIGN_AMBER, 1, 1.37);

  for (let bay = -12; bay <= 12; bay++) {
    const x = bay * 6.34;
    put(x, 8, 12.62, 4.03, 9, 0.527, 3617590);
    put(x, 8, 13, 2.93, 6, 0.37, 16762509, 1, 0.61);

    const arch = (size, z, color, type = 0, gain = 1) =>
      city.add(local(x, 19.39, z), size, 0.151, size, color, type, clockRot, gain, 'round');
    arch(4.54, 11.89, 11768696, 3);
    arch(3.99, 12.05, 4733752);
    arch(3.21, 12.16, 15768923, 1, 0.544);

    put(x, 18.063, 11.97, 4.01, 2.71, 0.4, 4733752);
    put(x, 18.158, 12.211, 3.21, 2.51, 0.15, 16759673, 1, 0.47);
    put(x, 18.86, 12.36, 0.149, 4.44, 0.181, 5257263);
    put(x, 19.411, 12.36, 3.48, 0.19, 0.187, 6375476);
    put(x, 16.835, 12.054, 4.52, 0.24, 1.01, 14858897);
    put(x + 3.16, 18.924, 11.671, 0.56, 5.59, 1.08, 14796198);
    put(x + 3.16, 21.456, 11.956, 1.07, 0.46, 0.853, 15324081);
    put(x + 2.71, 11.03, 13, 0.62, 12, 1.22);
    put(x, 23.72, 11, 0.63, 2.27, 0.46, 14994092);
    if (bay % 4 === 0) put(x, 15.1, 13.5, 1.46, 0.22, 0.54, SIGN_AMBER, 1, 2);
  }

  for (const side of [-1, 1]) {
    put(side * 43, 26, 8, 51, 4.5, 0.31, SIGN_DARK);
    signage.add(side < 0 ? 12 : 11, local(side * 43, 26, 8.27), rot, 51, 4.4, 2.5);
  }

  put(0, 28, 0, 16, 32, 16);
  put(0, 43, 0, 18, 2.08, 18);
  put(0, 53, 0, 14, 19, 14);
  put(0, 62.4, 0, 16, 1.19, 16);

  for (let i = -1; i <= 1; i++) {
    for (const side of [-1, 1]) {
      put(i * 3.8, 35, side * 8.06, 2.18, 11, 0.55, 5785149);
      put(side * 8.06, 35, i * 3.8, 0.55, 11, 2.18, 5785149);
      put(i * 3.8, 59.7, side * 7.07, 1.46, 2.91, 0.35, 7164736);
    }
  }

  for (let face = 0; face < 4; face++) {
    const faceQuat = rot.clone().multiply(new Quaternion().setFromAxisAngle(UP, (face * Math.PI) / 2));
    const forward = vec3(0, 0, 1).applyQuaternion(faceQuat);
    const right = vec3(1, 0, 0).applyQuaternion(faceQuat);
    const center = local(0, 51.76, 0).addScaledVector(forward, 7.491);

    city.bar(center.clone().addScaledVector(forward, -0.44), center, 10.7, SIGN_DARK);
    city.add(
      center.clone().addScaledVector(forward, 0.12),
      9.47,
      0.32,
      9.47,
      16768705,
      1,
      faceQuat.clone().multiply(new Quaternion().setFromAxisAngle(vec3(1, 0, 0), Math.PI * 0.5)),
      1.7,
      'round'
    );

    const dialPt = (angle, radius) =>
      center.clone().addScaledVector(forward, 0.37).addScaledVector(UP, radius * Math.cos(angle)).addScaledVector(right, radius * Math.sin(angle));

    for (let tick = 0; tick < 12; tick++) {
      city.bar(dialPt((tick * Math.PI) / 6, 3.68), dialPt((tick * Math.PI) / 6, 4.33), 0.22, SIGN_DARK);
    }
    for (const handAngle of [-1, 0.47]) {
      city.bar(dialPt(handAngle, 0), dialPt(handAngle, handAngle < 0 ? 2.36 : 3.34), 0.321, SIGN_DARK);
    }
  }

  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      put(sx * 7.685, 34.53, sz * 7.685, 0.92, 17.1, 0.92, 15126700);
      put(sx * 6.82, 53, sz * 6.82, 0.79, 18.92, 0.79, 14731948);
      put(sx * 6.82, 60.73, sz * 6.82, 0.067, 5.43, 0.872, SIGN_AMBER, 1, 2.2);
    }
  }

  for (const y of [27.4, 41.68, 44.52, 57.71, 61.53]) {
    const w = y < 43 ? 17.6 : 15.21;
    put(0, y, 0, w, 0.42, w, 11243115);
    put(0, y + 0.34, 0, w + 0.275, 0.152, w + 0.275, 15916723);
  }

  put(0, 64, 0, 10.74, 4, 10.74);
  put(0, 71.47, 0, 16.16, 13.12, 16.16, 4679526, 0, 1, 'spire');
  put(0, 80.1, 0, 0.267, 8.43, 0.267, SIGN_DARK);
  put(0, 84.14, 0, 0.91, 0.91, 0.91, SIGN_RED, 1, 6);
}

function buildGrandstands(city) {
  const rand = createRng(816);
  city.part('11 • Grandstands', 294);
  const fanColors = [4281711, 10565676, 1120294, 13357276, 14965046, 2701641, 4229795, 6704714, 4403812];

  for (const [start, end, side] of [[905, 1065, 1], [1405, 1681, -1], [2776, 3035, 1], [4655, 4816, -1]]) {
    for (let d = start; d < end; d += 12) {
      const frame = sampleTrack(d);
      const put = (x, y, z, w, h, dep, color, type = 0, gain = 1) =>
        city.add(frame.at(x * side, y, z), w, h, dep, color, type, frame.q, gain);

      put(16.94, -1, 0, 13, 2.14, 12.9, 1647665);
      put(21.3, 4.2, 0, 0.51, 17.31, 0.49, 4346982);
      put(17.1, 11.04, 0, 12.75, 0.47, 12.9, 3556695);
      city.bar(frame.at(side * 21.31, 8.83), frame.at(side * 11.04, 10.975), 0.16, 10659757);
      put(11, 10.7, 0, 0.22, 0.161, 11.71, SIGN_WHITE, 1, 3.3);
      put(10.72, 0.96, 0, 0.18, 2.77, 12.34, 2634566);
      put(10.54, 2.22, 0, 0.17, 0.127, 12.1, 7701912);
      put(10.6, 0.678, 0, 0.107, 0.074, 11.75, 16755834, 1, 2.09);
      put(10.83, 2.826, 0, 0.05, 0.066, 12.54, 8887213);

      for (const z of [-5.96, -3, 0, 3]) {
        put(10.85, 2.52, z, 0.068, 0.79, 0.078, 8491678);
        city.bar(frame.at(side * 11, 10.94, z), frame.at(side * 21.4, 9.56, z), 0.055, 9674670);
      }

      for (let row = 0; row < 8; row++) {
        const rx = 12 + row * 1.135;
        const ry = 1 + row * 0.686;
        put(rx, ry - 1.08, 0, 1.2, 2.25, 12.91, 3883603);
        put(rx - 0.66, ry, 0, 0.075, 0.076, 12.61, 5726323);
        put(rx + 0.23, ry + 0.424, 0, 0.083, 0.891, 11.335, 2437185);
        put(rx + 0.075, ry + 0.128, 0, 0.421, 0.094, 11.31, 4281197);
        put(rx - 0.46, ry + 0.058, 5.71, 0.704, 0.079, 0.215, 14084095, 1, 1.43);

        for (let seat = 0; seat < 13; seat++) {
          const shirt = fanColors[Math.floor(rand() * 9)];
          if (rand() < 0.091) continue;
          const z = -5.28 + seat * 0.874 + rand() * 0.16;
          const height = 0.821 + rand() * 0.329;
          const armDir = rand() < 0.5 ? -1 : 1;
          const px = rx - 0.08;

          city.add(frame.at(px * side, ry + 0.186 + height * 0.5, z), 0.52, height, 0.552, shirt, 12 + Math.floor(rand() * 5), frame.q, 1.12, 'fan');
          if (rand() < 0.24) {
            const raised = rand() < 0.5;
            const elbow = frame.at((px - 0.13) * side, ry + 0.81, z + armDir * 0.37);
            const hand = frame.at((px - 0.31) * side, ry + height + (raised ? 0.417 : 0.036), z + armDir * (raised ? 0.53 : 0.21));
            city.bar(frame.at(px * side, ry + 0.767, z + armDir * 0.17), elbow, 0.127, shirt);
            city.bar(elbow, hand, 0.111, shirt);
            city.add(hand, 0.116, 0.145, 0.122, 12881000);
            if (rand() < 0.34) {
              put(px - 0.36, ry + height + (raised ? 0.541 : 0.151), z + armDir * (raised ? 0.53 : 0.21), 0.063, 0.189, 0.109, SIGN_DARK);
              put(px - 0.41, ry + height + (raised ? 0.573 : 0.193), z + armDir * (raised ? 0.53 : 0.21), 0.026, 0.065, 0.043, SIGN_WHITE, 5, 5.8);
            }
          }
        }
      }
      if ((d - start) % 36 === 0) put(15, 10.49, 0.02, 2.73, 0.32, 0.271, SIGN_WHITE, 1, 3.96);
    }
  }
}

function buildHeadlands(city) {
  const rand = createRng(839);
  const geom = new PlaneGeometry(3250, 4300, 144, 186);
  geom.rotateX(-Math.PI / 2);
  const pos = geom.attributes.position;

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const hill = (dx, dz, rad, amp) => amp * Math.exp(-(dx * dx + dz * dz) / (rad * rad));
    let y = hill(x + 737, z + 944, 336, 98) + hill(x - 1366, z - 1048, 303, 110) + hill(x - 721, z + 1690, 311, 108);
    const wave = Math.sin(x * 0.012 + z * 0.005) + 0.55 * Math.sin(x * 0.037 - z * 0.011) + 0.56 * Math.sin(z * 0.05);
    const ridge = hill(x + 546, z + 801, 219, 61) + hill(x + 1014, z + 774, 286, 117) + hill(x + 336, z + 1588, 238, 77);
    const detail = 1 + 0.067 * Math.sin(x * 0.069) * Math.cos(z * 0.047) + 0.043 * Math.cos(x * 0.158 + z * 0.232);
    y = (y + ridge) * detail * (1 + 0.13 * wave) - 30 + rand() * 4.1;
    if (x > -165 && z < 955 && x < 1136 && z > -1294) y = Math.min(-7, y);
    pos.setY(i, y);
  }
  geom.computeVertexNormals();

  const indices = [];
  const raw = geom.index.array;
  for (let i = 0; i < raw.length; i += 3) {
    const a = raw[i], b = raw[i + 1], c = raw[i + 2];
    if (Math.max(pos.getY(a), pos.getY(b), pos.getY(c)) >= -3.2) {
      indices.push(a, b, c);
    }
  }
  geom.setIndex(indices);

  const mat = new ShaderMaterial({
    uniforms: city.material.uniforms,
    vertexShader: 'varying vec3 P,N;void main(){P=position;N=normal;gl_Position=projectionMatrix*viewMatrix*vec4(P,1.);}',
    fragmentShader: `${COMMON_GLSL}varying vec3 P,N;uniform sampler2D uNoise;
    void main(){
      vec3 n=normalize(N);
      vec2 s=P.xz+P.y*vec2(.8,.37);
      vec3 b=texture2D(uNoise,s*.000194).rgb;
      vec3 g=texture2D(uNoise,s*.00071).rgb;
      float relief=dot(n,normalize(vec3(-.36,.11,.923)))+.42*(b.r+g.g-1.);
      vec3 cliff=mix(vec3(.012,.019,.036),vec3(.098,.052,.049),smoothstep(-.1,.81,relief));
      float trees=smoothstep(.16,.68,g.x+b.y*.28);
      cliff*=.66+.63*trees;
      float haze=smoothstep(280.,1540.,length(cameraPosition-P));
      vec3 distant=vec3(.072,.072,.106)+vec3(.12,.049,.03)*(1.-smoothstep(0.,171.,P.y));
      cliff=mix(cliff,distant,.66*haze);
      cliff*=1.-.65*uNight;
      vec2 cell=P.xz*vec2(.144,.113);
      float homes=smoothstep(.955,1.,hash(floor(cell)))*smoothstep(3.,31.,P.y)*(1.-smoothstep(.52,.966,P.y*.007))*smoothstep(.1,.91,n.y);
      homes*=1.-smoothstep(.03,.26,length(fract(cell)-.5));
      cliff+=homes*vec3(1.,.46,.18)*1.7;
      gl_FragColor=vec4(cliff,1.);
    }`,
  });

  city.headlands = new Mesh(geom, mat);
  city.headlands.name = 'Marin hills';
  city.scene.add(city.headlands);
}

function buildTransitAndFacades(city, signage) {
  city.part('12 • Sky rail', 599);
  const spans = [
    [1430, 1950, 1, 1], [2113, 2482, 1, -1], [2503, 2799, -1, 1], [2786, 3190, 1, -1], [4266, 4580, 1, -1],
  ];
  for (const [start, end, s0, s1] of spans) {
    const railPoint = (d) => {
      const frame = sampleTrack(d);
      const t = (d - start) / (end - start);
      const x = 16 * (s0 + (s1 - s0) * (0.5 - 0.5 * Math.cos(Math.PI * t)));
      return frame.at(x, 17 + 3.3 * Math.cos(2 * Math.PI * t));
    };
    for (let d = start; d < end; d += 8) {
      const a = railPoint(d);
      const b = railPoint(d + 8);
      const dir = b.clone().sub(a).normalize();
      const quat = orientAlong(dir);
      const mid = a.clone().lerp(b, 0.5);
      const len = a.distanceTo(b);
      city.add(mid, 4.74, 1.42, len + 0.46, 2174522, 0, quat);
      for (const side of [-1, 1]) {
        const off = vec3(2.39 * side, 0.071, 0).applyQuaternion(quat);
        city.add(mid.clone().add(off), 0.068, 0.175, len + 0.56, SIGN_CYAN, 1, quat, 3.11);
      }
      if ((d - start) % 48 === 0 && distanceToTrack(a.x, a.z) > 13.75) {
        city.add(a.clone().add(vec3(0, -28, 0)), 1.44, 56, 2.43, 5527909);
        city.add(a.clone().add(vec3(0, -1.11, 0)), 5.6, 1.36, 3.5, 8885411);
      }
    }
  }

  city.part('13 • Digital facades', 509);
  const facades = [
    [1540, 1, 21, 24, 15, 19], [1771, -1, 13, 36, 14, 25], [1953, -1, 27, 9, 13, 21],
    [2192, 1, 37, 9, 6, 27], [2382, -1, 21, 39, 15, 25], [2710, -1, 15, 29, 14, 23],
    [2920, -1, 25, 15, 10, 19], [3102, 1, 24, 12, 13, 20], [4340, 1, 36, 12, 6, 22],
  ];
  for (const [d, side, w, h, tile, elev] of facades) {
    const frame = sampleTrack(d);
    const pos = frame.at(side * 21, elev);
    const quat = frame.q.clone().multiply(new Quaternion().setFromAxisAngle(UP, -side * 1.13));
    const fwd = vec3(0, 0, 0.49).applyQuaternion(quat);
    city.add(pos, w + 0.56, h + 0.56, 0.88, SIGN_DARK, 0, quat);
    city.add(pos.clone().add(vec3(0, -h * 0.32, 0)), w * 0.59, h * 0.56, 2, SIGN_DARK, 0, quat);
    signage.add(tile, pos.clone().add(fwd).add(fwd).add(fwd), quat, w, h, 1.64);
    for (const pillarSide of [-0.46, 0.46]) {
      const off = vec3(pillarSide * w, -31, -1.34).applyQuaternion(quat);
      city.add(pos.clone().add(off), 0.66, 63, 0.66, 5267574, 0, quat);
    }
  }
}

function buildLandmarks(city) {
  const signage = (city.screens = new CircuitSignage(city));
  buildGantriesAndDisplays(city, signage);
  buildFerryBuilding(city, signage);
  buildGrandstands(city);
  buildHeadlands(city);
  buildTransitAndFacades(city, signage);
  signage.finish();
}

function createFanGeometry(low = false) {
  const geom = new BufferGeometry();
  const verts = [];
  const indices = [];
  const segs = low ? 4 : 7;
  const profile = low
    ? [[-0.5, 0.51, 0.514], [0.116, 0.469, 0.535], [0.197, 0.232, 0.243], [0.36, 0.286, 0.297], [0.497, 0.179, 0.177]]
    : [
        [-0.5, 0.41, 0.423], [-0.165, 0.44, 0.49], [0.105, 0.39, 0.46], [0.184, 0.217, 0.258],
        [0.203, 0.127, 0.142], [0.228, 0.204, 0.212], [0.346, 0.251, 0.237], [0.426, 0.231, 0.241],
        [0.489, 0.157, 0.16], [0.506, 0.04, 0.041],
      ];

  for (let r = 0; r < profile.length; r++) {
    const [y, rx, rz] = profile[r];
    for (let s = 0; s < segs; s++) {
      const a = ((s + 0.5) * 2 * Math.PI) / segs;
      verts.push(rx * Math.cos(a), y, rz * Math.sin(a));
      const cur = r * segs + s;
      const next = r * segs + ((s + 1) % segs);
      if (r) indices.push(cur - segs, cur, next - segs, next, next - segs, cur);
    }
  }
  geom.setAttribute('position', new Float32BufferAttribute(verts, 3));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

const SHAPES = {
  box: new BoxGeometry(),
  round: new CylinderGeometry(0.5, 0.5, 1, 12),
  thin: new CylinderGeometry(0.5, 0.5, 1, 6),
  spire: new CylinderGeometry(0.024, 0.5, 1, 4, 1, false, Math.PI * 0.25),
  fan: createFanGeometry(),
};
const FAN_LOW_GEOM = createFanGeometry(true);
const IDENTITY_QUAT = new Quaternion();
const tinted = (hex, gain = 1) => new Color(hex).multiplyScalar(gain);

export class City {
  constructor(scene, uniforms) {
    this.scene = scene;
    this.batches = new Map();
    this.parts = [];
    this.grandstands = [];
    this.material = new ShaderMaterial({ uniforms, vertexShader: CITY_VERT, fragmentShader: CITY_FRAG });
    this.random = createRng(728);

    this.makeRoad(uniforms);
    this.bridge();
    this.railings();
    this.downtown();
    this.subway();
    buildLandmarks(this);
    this.bake();
  }

  part(label, cull) {
    this.label = label;
    this.cull = cull;
  }

  add(pos, sx, sy, sz, color, type = 0, quat = IDENTITY_QUAT, gain = 1, shape = 'box') {
    if (!quat.isQuaternion || !Number.isFinite(sx + sy + sz + pos.x + pos.y + pos.z + quat.w + gain)) {
      throw new RangeError(`Invalid transform in ${this.label}`);
    }
    if (Math.min(sx, sy, sz) < 1e-4) return;
    const cellSize = shape === 'fan' ? 48 : 158;
    const cell = this.cull > 0 ? `${Math.floor(pos.x / cellSize)}:${Math.floor(pos.z / cellSize)}` : 'global';
    const key = `${this.label} ${cell} ${shape}`;
    if (!this.batches.has(key)) {
      this.batches.set(key, { shape, items: [], range: this.cull, label: this.label });
    }
    const c = tinted(color, gain);
    this.batches.get(key).items.push({
      matrix: new Matrix4().compose(pos, quat, vec3(sx, sy, sz)),
      color: [c.r, c.g, c.b, type],
    });
  }

  bar(a, b, width, color, type = 0, gain = 1, box = false, depth = width) {
    const delta = b.clone().sub(a);
    const mid = a.clone().lerp(b, 0.5);
    this.add(mid, width, delta.length(), depth, color, type, new Quaternion().setFromUnitVectors(UP, delta.normalize()), gain, box ? 'box' : 'thin');
  }

  bake() {
    for (const [key, { shape, items, range, label }] of this.batches) {
      const geom = SHAPES[shape].clone();
      const surfData = new Float32Array(items.length * 4);
      const mesh = new InstancedMesh(geom, this.material, items.length);
      for (let i = 0; i < items.length; i++) {
        mesh.setMatrixAt(i, items[i].matrix);
        surfData.set(items[i].color, i * 4);
      }
      geom.setAttribute('surface', new InstancedBufferAttribute(surfData, 4));
      mesh.computeBoundingSphere();
      mesh.name = key;
      mesh.userData = { label, shape, range, underground: /^(02 |03 |07 |08 |09 )/.test(label) };

      if (shape === 'fan') {
        const low = FAN_LOW_GEOM.clone();
        low.setAttribute('surface', geom.attributes.surface);
        mesh.userData.full = geom;
        mesh.userData.low = low;
        this.grandstands.push(mesh);
      }
      this.parts.push(mesh);
      this.scene.add(mesh);
    }
    this.batches.clear();
  }

  update(cameraPos, dist, forceHigh = false) {
    const enclosed = dist > SECTORS[3].from + 193 && dist < SECTORS[4].from - 184;
    this.enclosed = enclosed;
    this.water.visible = this.headlands.visible = !enclosed;

    for (const part of this.parts) {
      const { range, underground } = part.userData;
      part.visible =
        (!enclosed || underground) &&
        (!range || part.boundingSphere.center.distanceToSquared(cameraPos) < (range + part.boundingSphere.radius) ** 2);
    }
    for (const stand of this.grandstands) {
      const { full, low } = stand.userData;
      const sphere = stand.boundingSphere;
      stand.geometry = forceHigh || sphere.center.distanceToSquared(cameraPos) < (81 + sphere.radius) ** 2 ? full : low;
    }
  }

  makeRoad(uniforms) {
    const segs = Math.ceil(TRACK_LENGTH / 3.1);
    const positions = [], normals = [], uvs = [], indices = [];
    for (let i = 0; i <= segs; i++) {
      const d = (TRACK_LENGTH * i) / segs;
      const frame = sampleTrack(d);
      for (const side of [-1, 1]) {
        positions.push(...frame.at(side * (ROAD_HALF_WIDTH + 0.14)).toArray());
        normals.push(...frame.h.toArray());
        uvs.push(side * (ROAD_HALF_WIDTH + 0.14), d);
      }
      if (i) {
        const base = i * 2;
        indices.push(base - 2, base - 1, base, base - 1, base + 1, base);
      }
    }
    const roadGeom = new BufferGeometry();
    roadGeom.setIndex(indices);
    roadGeom.setAttribute('position', new Float32BufferAttribute(positions, 3));
    roadGeom.setAttribute('normal', new Float32BufferAttribute(normals, 3));
    roadGeom.setAttribute('uv', new Float32BufferAttribute(uvs, 2));

    this.road = new Mesh(roadGeom, new ShaderMaterial({ uniforms, vertexShader: ROAD_VERT, fragmentShader: ROAD_FRAG, side: 2 }));
    this.road.name = 'Pacific circuit';
    this.scene.add(this.road);

    this.water = new Mesh(
      new PlaneGeometry(10500, 10500),
      new ShaderMaterial({
        uniforms,
        vertexShader: 'varying vec3 P; void main(){P=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*viewMatrix*vec4(P,1.);}',
        fragmentShader: `varying vec3 P; uniform sampler2D uNoise;\n${COMMON_GLSL}\nvoid main(){
          vec3 D=normalize(P-cameraPosition);
          vec2 st=P.xz*vec2(.00084,.00397);
          vec3 g=texture2D(uNoise,st+uTime*.00012).rgb*.56+texture2D(uNoise,st*2.41-uTime*.00024).rgb*.31+texture2D(uNoise,st*6.+uTime*.001).rgb*.13;
          vec3 d=reflect(D,normalize(vec3(.119*(g.x-.5),1.,.27*(g.y-.5))));
          vec3 c=sky(d)*(.064+.41*pow(1.-abs(D.y),4.))*vec3(.41,.574,.83)+vec3(.006,.029,.048);
          c*=.79+.45*g.z;
          c+=vec3(.96,.47,.173)*pow(max(0.,dot(d,uSun)),271.)*(.35+g.r)*.553;
          float farHaze=smoothstep(1400.,3660.,length(P-cameraPosition));
          gl_FragColor=vec4(mix(mix(air(c,P),c,.27),sky(D),farHaze),1.);
        }`,
      })
    );
    this.water.rotation.x = -Math.PI * 0.5;
    this.water.position.y = -3;
    this.scene.add(this.water);
  }

  bridge() {
    this.part('01 • Golden Gate', 0);
    for (const towerZ of [-321, 321]) {
      const put = (x, y, w, h, d, color = 13646624, type = 0, zOff = 0, gain = 1) =>
        this.add(vec3(x, 29 + y, towerZ + zOff), w, h, d, color, type, IDENTITY_QUAT, gain);

      put(0, -30, 39, 13, 20, 5064261, 3);
      put(0, -23, 36, 3, 15, 7674899);

      for (const side of [-1, 1]) {
        const x = side * 14.55;
        for (let tier = 0; tier < 5; tier++) {
          const y = -22 + tier * 26;
          const w = 5.37 - tier * 0.37;
          const d = 8.4 - 0.72 * tier;
          put(x, y + 13.1, w, 26.23, d, 13646624);
          for (const f of [-1, 1]) {
            put(x + side * (w * 0.5), y + 13, 0.42, 26.16, d + 0.23, 7674899);
            for (let k = -1; k <= 1; k++) {
              put(x + k * (w * 0.37), y + 13, 0.36, 26.28, 0.31, 16013864, 0, f * (d * 0.5 + 0.07));
            }
            put(x, y + 25.84, w + 0.56, 0.44, d + 0.51, 7674899);
            put(x + side * (w * 0.5 - 0.28), y + 13, 0.073, 25.72, 0.086, 16743489, 1, f * (d * 0.5 + 0.24), 2.64);
          }
        }
        put(x, 108.71, 4.96, 1.87, 6.53, 13646624);
        put(x, 110.09, 3.22, 1.03, 4.71, 16013864);
        put(x, 111.4, 0.14, 1.76, 0.14, 7674899);
        put(x, 112.3, 0.64, 0.73, 0.64, BEACON_RED, 1, 0, 12);
        for (let c = 0; c < 14; c++) put(x, 105.41 + c * 0.26, 4.23, 0.09, 5.91, 7674899);
      }

      for (const [y, h] of [[-6, 6], [21, 4.4], [48, 4.8], [74, 5.2], [99, 6.8]]) {
        put(0, y, 29, h, 4.86, 13646624);
        for (const f of [-1, 1]) {
          put(0, y + f * (h * 0.5 - 0.07), 28, 0.31, 5.51, 16013864);
          put(0, y + 0.14, 25, 0.19, 0.21, 7674899, 0, f * 2.44);
          for (let k = -6; k <= 6; k++) put(k * 1.907, y, 0.18, h, 0.21, 16013864, 0, f * 2.44);
          put(0, y - h * 0.5 - 0.17, 24, 0.072, 0.138, BEACON_ORANGE, 1, f * 2.67, 2);
        }
      }

      for (const side of [-1, 1]) {
        this.bar(vec3(side * 12.5, 9, towerZ), vec3(-side * 12.5, 23, towerZ), 2.2, 13646624, 0, 1, true);
        this.bar(vec3(side * 12.5, 23, towerZ), vec3(-side * 12.5, 28, towerZ), 1.8, 13646624, 0, 1, true);
      }
    }

    for (const side of [-1, 1]) {
      const cablePos = (z) =>
        vec3(
          side * 13.69,
          29 + (Math.abs(z) <= 321 ? 8.6 + 101.2 * (z / 321) ** 2 : 6 + 103.8 * ((647 - Math.abs(z)) / 326) ** 2),
          z
        );
      for (let z = -645; z < 645; z += 6) {
        const a = cablePos(z), b = cablePos(z + 6);
        this.bar(a, b, 0.767, 13646624);
        this.bar(a.clone().add(vec3(-side * 0.25, 0.24, 0)), b.clone().add(vec3(-side * 0.25, 0.24, 0)), 0.159, 16013864);
        if ((z + 645) % 12 === 0) {
          this.bar(a, vec3(a.x, 28.2, z), 0.136, 13646624);
          this.add(a, 1.04, 1.03, 0.42, 7674899);
          this.add(a.clone().add(vec3(-side * 0.59, 0.12, 0)), 0.225, 0.225, 0.226, BEACON_ORANGE, 1, IDENTITY_QUAT, 5.82);
        }
      }
      for (let z = -642; z < 642; z += 12) {
        const x = side * 12.52;
        this.add(vec3(x, 27.33, z + 6), 3.07, 2.01, 12.03, 7674899);
        this.add(vec3(x, 28.76, z + 6), 3.62, 0.8, 12.05, 13646624);
        this.add(vec3(x, 29.186, z + 6), 3.21, 0.061, 11.92, 4864571, 3);
        this.add(vec3(x + side * 1.55, 29.96, z + 6), 0.087, 0.09, 12.13, 13646624);
        this.add(vec3(x + side * 1.55, 29.62, z + 6), 0.07, 0.067, 12.13, 13646624);
        for (let k = 0; k < 4; k++) this.add(vec3(x + side * 1.55, 29.53, z + 3 * k), 0.103, 0.97, 0.12, 7674899);
        this.add(vec3(x, 29.234, z + 6), 0.052, 0.027, 11.85, BEACON_ORANGE, 1, IDENTITY_QUAT, 1.26);
        this.add(vec3(x, 23.51, z + 6), 1.1, 0.8, 12.07, 13646624);
        this.bar(vec3(x, 23.66, z), vec3(x, 27.44, z + 6), 0.58, 13646624, 0, 1, true);
        this.bar(vec3(x, 27.44, z + 6), vec3(x, 23.66, z + 12), 0.58, 13646624, 0, 1, true);
      }
    }
  }

  railings() {
    const hw = ROAD_HALF_WIDTH;
    const segs = Math.ceil(TRACK_LENGTH / 6.1);
    const step = TRACK_LENGTH / segs;

    for (let i = 0; i < segs; i++) {
      const d = (i + 0.5) * step;
      const frame = sampleTrack(d);
      const onBridge = d < 640 || d > TRACK_LENGTH - 640;
      const inTunnel = tunnelFactor(d) > 0.42;
      const put = (x, y, w, h, dep, color, type = 0, gain = 1, z = 0) =>
        this.add(frame.at(x, y, z), w, h, dep, color, type, frame.q, gain);

      this.part('02 • Guideway', 880);
      put(0, -1.31, hw * 2 + 2.4, 1.84, step + 1.41, 2436924, 3);
      if (i % 6 === 0 && !onBridge) {
        this.add(frame.at(0, -16), 3.2, 31, 4.46, 4343125, 3);
        put(0, -2.9, 16.8, 1.77, 4.68, 5923440, 3);
      }

      for (const side of [-1, 1]) {
        this.part('02 • Guideway', 880);
        const edge = hw * side;
        const railCol = inTunnel ? 644351 : onBridge ? 16732959 : 6344703;
        const lampCol = i % 7 === 0 ? LIGHT_CYAN : railCol;

        put(edge + side * 0.46, 0.387, 1, 1.077, step + 1.31, 4608867, 3);
        put(edge + side * 0.35, 0.903, 0.831, 0.11, step + 1.1, 1383463);
        put(edge + side * 0.12, 1.052, 0.235, 0.202, step + 1.2, 1976115);
        put(edge + side * 0.467, -0.117, 1.068, 0.187, step + 1.37, 2173236);

        this.part('03 • Light rails', 438);
        put(edge - side * 0.091, 0.714, 0.078, 0.072, step + 0.1, lampCol, 1, 2.1);
        if (i % 4 !== 0) put(edge - side * 0.098, 0.197, 0.089, 0.045, step * 0.923, lampCol, 1, 3.1);
        put(edge + side * 0.019, 1.164, 0.049, 0.026, step + 1.23, 9412006);
        if (i % 2 === 0) {
          put(edge + side * 0.194, 0.627, 0.35, 1.21, 0.198, 1251360);
          put(edge - side * 0.122, 0.665, 0.104, 0.257, 0.145, BEACON_ORANGE, 1, 2.1);
        }

        if (Math.abs(frame.k) > 0.006 && Math.sign(frame.k) === -side && i % 2 === 0) {
          put(edge + side * 0.28, 1.69, 0.184, 1.74, 2.44, 725019);
          for (const chevron of [-1, 1]) {
            this.bar(
              frame.at(edge + side * 0.12, 1.68, -0.5),
              frame.at(edge + side * 0.12, 1.68 + chevron * 0.66, 0.22),
              0.24,
              16735252,
              1,
              4,
              true
            );
          }
        }

        if (i % 5 === 0 && !inTunnel) {
          const p1 = frame.at(edge + side * 1.11, 0.92);
          const p2 = frame.at(edge + side * 1.41, 7.5);
          const p3 = frame.at(edge - side * 0.56, 8.28);
          this.bar(p1, p2, 0.181, 2369073);
          this.bar(p2, p3, 0.12, 2369073);
          this.bar(p3, frame.at(edge - side * 1.71, 8.29), 0.209, 2830658, 0, 1, true);
          this.bar(p3, frame.at(edge - side * 1.7, 8.27), 0.129, onBridge ? BEACON_ORANGE : LIGHT_CYAN, 1, 9);
          put(edge + side * 1.12, 6.3, 0.068, 1.66, 0.087, lampCol, 1, 4);
        }
      }
    }
  }

  tower(x, z, w, d, h, color, style = 0) {
    const rand = this.random;
    const baseY = -2.8;
    const put = (y, sx, sy, sz, type = 2, col = color, gain = 1, ox = 0, oz = 0, shape = 'box') =>
      this.add(vec3(x + ox, y + baseY, z + oz), sx, sy, sz, col, type, IDENTITY_QUAT, gain, shape);
    const accent = rand() < 0.3 ? 16747340 : rand() < 0.45 ? 6416381 : 10467309;
    const shape = style === 2 ? 'round' : 'box';
    const podiumScale = style === 3 ? 1.04 : 1;

    put(1.38, w * podiumScale + 5.4, 4.31, d * podiumScale + 5.4, 3, 3226440);
    put(3.69, w * podiumScale + 5.66, 0.34, d * podiumScale + 5.66, 0, 6714499);
    put(4.52, w * podiumScale + 2.75, 1.35, d * podiumScale + 2.75, 0, 2106418);
    put(5.14, w * podiumScale + 2.92, 0.094, d * podiumScale + 2.92, 1, 16756328, 0.87);
    put(5.37, w * podiumScale + 3.06, 0.33, d * podiumScale + 3.06, 0, 4409686);

    if (style === 3) {
      put(h * 0.5, w * 1.346, h, d * 1.346, 2, 11384249, 1, 0, 0, 'spire');
      put(h * 0.47, w * 0.656, h * 0.093, d * 0.22, 2, 8752794);
      put(h * 0.93, 1.91, h * 0.18, 1.91, 0, 14280175);
      put(h, 1, 1.8, 1, 1, BEACON_RED, 7);
      return;
    }

    put(h * 0.5, w, h, d, 2, color, 1, 0, 0, shape);
    put(h - 1, w + 0.22, 2, d + 0.22, 0, 2107189, 1, 0, 0, shape);
    put(h + 1.27, w * 0.76, 2.56, d * 0.72, 2, color, 1, 0, 0, shape);

    if (style === 2) {
      for (let tier = 0; tier < 9; tier++) {
        const taper = 1 - (tier / 9) ** 2 * 0.76;
        put(h + (tier + 0.5) * h * 0.015, w * taper, h * 0.0154, d * taper, 2, color, 1, 0, 0, shape);
        put(h + (tier + 0.97) * h * 0.015, w * taper + 0.13, 0.27, d * taper + 0.13, 1, tier > 5 ? LIGHT_CYAN : accent, 1.42, 0, 0, shape);
      }
    } else {
      if (style === 1) {
        put(h * 0.498, w * 0.78, h * 1.09, d * 0.78, 2, color);
        put(h * 1.039, w * 0.78 + 0.15, 0.58, d * 0.78 + 0.15, 1, accent, 2.25);
      }
      for (const side of [-1, 1]) {
        put(h * 0.67, 0.46, h * 0.651, 0.46, 0, 10462637, 1, w * 0.5 * side, d * 0.5);
        if (rand() < 0.47) put(h * 0.72, 0.332, h * 0.54, 0.344, 1, accent, 1.9, w * 0.502 * side, -d * 0.503);
      }
      if (rand() < 0.59) put(h - 0.66, w + 0.36, 0.474, d + 0.36, 1, accent, 1.37);
      if (rand() < 0.48) {
        put(h + 6, 0.44, 15, 0.44, 0, 5924465);
        put(h + 13.6, 0.52, 0.86, 0.52, 1, BEACON_RED, 5.42);
      }
    }

    if (h > 44 && rand() < 0.4) {
      for (let tier = 1; tier <= 4; tier++) {
        put(h * (0.24 + tier * 0.14), w + 0.4, 0.91, d + 0.4, 0, 3752528, 1, 0, 0, shape);
      }
    }
  }

  downtown() {
    const rand = this.random;
    this.part('04a • Downtown quays', 1160);
    const quays = [
      [-1360, -1134, 882, 1518], [-1134, -941, 441, 1518], [-941, -668, 184, 1518],
      [-668, 289, 289, 1518], [289, 342, 294, 1185], [342, 796, 337, 1185],
    ];
    for (const [z0, z1, x0, x1] of quays) {
      const put = (x, y, z, w, h, d, color, type = 3, gain = 1) =>
        this.add(vec3(x, y, z), w, h, d, color, type, IDENTITY_QUAT, gain);
      put((x0 + x1) / 2, -1.81, (z0 + z1) / 2, x1 - x0, 4.25, z1 - z0, 3226182);
      put(x0 - 0.153, -0.17, (z0 + z1) / 2, 0.71, 1.86, z1 - z0, 5726314);
      put(x0 - 0.47, 0.609, (z0 + z1) / 2, 0.35, 0.119, z1 - z0, 16752482, 1, 1.6);
      for (let z = z0 + 15; z < z1 - 11; z += 26) {
        put(x0 + 2.25, 2.27, z, 0.157, 4.37, 0.157, 3094083);
        put(x0 + 2.25, 4.45, z, 0.32, 0.73, 0.32, 16761742, 1, 5.4);
      }
    }

    this.part('04b • Street grid', 395);
    for (let x = 222; x < 1495; x += 52) {
      for (let z = -1309; z < 766; z += 52) {
        if (
          (x < 340 && z > 300) || (x < 296 && z > -648) || (x > 1150 && z > 270) ||
          (x < 455 && z < -945) || (x < 890 && z < -1130) || distanceToTrack(x, z) > 164
        ) continue;

        this.add(vec3(x + 4, 0.346, z + 4), 7.82, 0.062, 52.12, 2302762);
        this.add(vec3(x + 4, 0.346, z + 4), 52.12, 0.066, 7.82, 2302762);
        for (const side of [-1, 1]) {
          this.add(vec3(x + 4 + 3.97 * side, 0.473, z + 4), 0.152, 0.18, 43.7, 10988200);
          this.add(vec3(x + 4, 0.455, z + 4 + 3.97 * side), 43.7, 0.18, 0.15, 6648195);
        }
        const warm = (x + z) % 17 < 7;
        this.add(vec3(x + 4, 0.385, z + 7.9), 7.55, 0.014, 0.183, warm ? 16755531 : 7379657, 1, IDENTITY_QUAT, 0.65);
      }
    }

    this.part('04 • Transamerica and Salesforce', 0);
    this.tower(498, -553, 51, 51, 284, 6518663, 3);
    this.tower(588, -485, 65, 65, 292, 3756136, 2);
    this.tower(1024, -715, 52, 53, 226, 3361121, 2);

    this.part('05 • Financial District', 1190);
    const towerPalette = [4612731, 5069667, 3622996, 3425879, 6253171, 7369338];
    const landmarks = [[498, -553], [588, -485], [1024, -715]];

    for (let x = 196; x <= 1480; x += 52) {
      for (let z = -1335; z <= 785; z += 52) {
        if ((x < 368 && z > 331) || (x < 305 && z > -670) || (x < 238 && z < -790) || (x > 1140 && z > 290)) continue;
        const px = x + rand() * 9;
        const pz = z + rand() * 9;
        const dist = distanceToTrack(px, pz);
        if (
          dist < 49 || dist > 492 || (px < 462 && pz < -960) || (px < 905 && pz < -1156) ||
          landmarks.some(([lx, lz]) => Math.hypot(px - lx, pz - lz) < 66)
        ) continue;

        const coreDensity =
          smoothstep(490, 26, Math.hypot(px - 631, pz + 513)) +
          0.39 * smoothstep(603, 120, Math.hypot(px - 914, pz + 430));
        let height = 18 + rand() ** 1.76 * (57 + 132 * coreDensity);
        const style = rand() < 0.066 ? 2 : rand() < 0.287 ? 1 : 0;
        if (pz > 350) height *= 0.47;
        if (px < 300 && pz < -911) height *= 0.58;

        this.tower(px, pz, 21 + rand() * 19, 21 + rand() * 21, height, towerPalette[Math.floor(rand() * 6)], style);
      }
    }

    this.part('06 • Waterfront', 740);
    for (let z = -930; z <= 333; z += 32) {
      const x = z < -660 ? 188 : 299;
      if (distanceToTrack(x, z) > 54) {
        this.add(vec3(x + 75, -2, z), 172, 6, 34, 3752526, 3);
        this.add(vec3(x - 37, -1, z), 68, 2.4, 16, 6442564, 3);
        for (let p = 0; p < 3; p++) this.add(vec3(x - 9 - p * 24, -2, z), 3, 8, 16, 3225668, 3);
      }
    }
  }

  subway() {
    this.part('07 • Presidio', 385);
    const start = SECTORS[3].from;
    const end = SECTORS[4].from;
    for (let d = start; d < end; d += 4.2) {
      const frame = sampleTrack(d);
      const idx = Math.floor((d - start) / 4.2 + 0.01);
      const lightColor = idx % 26 < 4 ? 16726036 : 8578559;
      const put = (x, y, w, h, dep, color, type = 4, gain = 1) =>
        this.add(frame.at(x, y), w, h, dep, color, type, frame.q, gain);

      put(0, 8.48, 23, 1.03, 5.68, 4410978);
      for (const side of [-1, 1]) {
        put(side * 10.4, 3.82, 1, 8.93, 5.25, 4213601);
        put(side * 8.97, 7.21, 2.48, 2.12, 5.61, 4213601);
        put(side * 6.4, 7.92, 0.44, 0.13, 3.81, lightColor, 1, 3.12);
        put(side * 9.867, 4.78, 0.31, 0.086, 4.36, 8644351, 1, 2.1);
        put(side * 9.831, 1.56, 0.24, 0.22, 4.82, 16726797, 1, 3.1);
        if (idx % 3 === 0) {
          put(side * 9.69, 3.52, 0.53, 6.75, 0.62, 7436168, 0);
          put(side * 9.41, 3.66, 0.06, 4.89, 0.129, lightColor, 1, 2.72);
          this.bar(frame.at(side * 9.43, 5.6), frame.at(side * 6.87, 7.76), 0.153, lightColor, 1, 3.1);
        }
      }
      if (idx % 3 === 0) put(0, 7.78, 14, 0.188, 0.282, lightColor, 1, 3.6);
    }
  }
}