import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Group,
  InterleavedBuffer,
  InterleavedBufferAttribute,
  Mesh,
  MeshBasicMaterial,
  ShaderMaterial,
} from 'three';
import { MeshoptDecoder } from 'meshoptimizer';
import { CAR_FRAG, CAR_VERT } from './shaders.js';
import { vec3 } from './track.js';

const CAR_MATERIALS = {
  Rosso: [16724236, 0.19, 0.29, 0, 0.94, 1],
  Flare: [16736809, 0.24, 0.29, 0, 0.8, 0.74],
  Oxblood: [9969931, 0.25, 0.38, 0, 0.68, 0.69],
  Carbon: [2237740, 0.42, 0.46, 0, 0.23],
  Graphite: [1514016, 0.29, 0.57, 0, 0.37],
  Occlusion: [460810, 0.62, 0.05],
  Titanium: [9738400, 0.32, 0.86],
  Machined: [14673135, 0.18, 0.84],
  Magnesium: [11240531, 0.28, 0.84],
  Slick: [2368810, 0.61, 0.035],
  Sidewall: [1645088, 0.5, 0.055],
  Graining: [1579292, 0.64, 0.04],
  Ice: [16776697, 0.31, 0.17, 0.029, 0.46],
  Ink: [14539215, 0.58, 0.02, 0.025],
  Soft: [16724753, 0.42, 0.11, 0.036],
  'Rain LEDs': [16720388, 0.24, 0.23, 1],
  Beacon: [16772107, 0.23, 0.13, 0.041, 0.49],
  Iridium: [16421152, 0.113, 0.78, 0, 1],
  Midnight: [1123138, 0.21, 0.55, 0, 0.9],
};

export async function loadCarModel(binUrl, fieldJsonUrl) {
  const [binBuffer, numbers] = await Promise.all([
    fetch(binUrl).then((res) => res.arrayBuffer()),
    fetch(fieldJsonUrl).then((res) => res.json()),
    MeshoptDecoder.ready,
  ]);

  const bytes = new Uint8Array(binBuffer);
  let offset = bytes.indexOf(10) + 1;
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(0, offset - 1)));

  const palette = header.materials.map((name) => {
    const [hex, roughness, metalness, emissive = 0, coat = 0, paintMask = 0] =
      CAR_MATERIALS[name] || CAR_MATERIALS.Carbon;
    return [...new Color(hex).toArray(), roughness, metalness, emissive, coat, paintMask];
  });

  const lods = [[], [], []];

  for (const part of header.parts) {
    const { count, ni, origin, lod, name, vlen, ilen } = part;

    const vertexBytes = new Uint8Array(count * 12);
    const view = new DataView(vertexBytes.buffer);
    MeshoptDecoder.decodeVertexBuffer(vertexBytes, count, 12, bytes.subarray(offset, offset + vlen));
    offset += vlen;

    const indices = new Uint32Array(ni);
    MeshoptDecoder.decodeIndexBuffer(
      new Uint8Array(indices.buffer),
      ni,
      4,
      bytes.subarray(offset, offset + ilen)
    );
    offset += ilen;

    const geometry = new BufferGeometry();
    const positions = new Float32Array(count * 3);
    const normals = new Int8Array(count * 3);
    const materialData = new Float32Array(count * 9);
    const decalMask = new Uint8Array(count);

    for (let i = 0; i < count; i++) {
      const byteOffset = i * 12;
      for (let axis = 0; axis < 3; axis++) {
        positions[3 * i + axis] = view.getInt16(byteOffset + 2 * axis, true) * 1e-4;
        normals[3 * i + axis] = view.getInt8(byteOffset + 6 + axis);
      }
      materialData.set(palette[vertexBytes[byteOffset + 9]], i * 9);
      materialData[i * 9 + 8] = vertexBytes[byteOffset + 10] / 255;
      decalMask[i] = vertexBytes[byteOffset + 11];
    }

    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new BufferAttribute(normals, 3, true));

    const interleaved = new InterleavedBuffer(materialData, 9);
    geometry.setAttribute('occlusion', new InterleavedBufferAttribute(interleaved, 1, 8));
    geometry.setAttribute('lacquer', new InterleavedBufferAttribute(interleaved, 4, 0));
    geometry.setAttribute('properties', new InterleavedBufferAttribute(interleaved, 4, 4));
    geometry.setIndex(new BufferAttribute(count < 65536 ? new Uint16Array(indices) : indices, 1));
    geometry.computeBoundingSphere();

    let plain = geometry;
    if (name === 'Body') {
      const plainIndices = [];
      for (let i = 0; i < indices.length; i += 3) {
        if (!decalMask[indices[i]] && !decalMask[indices[i + 1]] && !decalMask[indices[i + 2]]) {
          plainIndices.push(indices[i], indices[i + 1], indices[i + 2]);
        }
      }
      plain = new BufferGeometry();
      for (const attr of Object.keys(geometry.attributes)) {
        plain.setAttribute(attr, geometry.getAttribute(attr));
      }
      plain.setIndex(plainIndices);
      plain.boundingSphere = geometry.boundingSphere;
    }

    lods[lod].push({ geom: geometry, plain, origin, name });
  }

  lods.numbers = numbers;
  return lods;
}

const CAR_NUMBERS = ['07', '12', '23', '36', '44', '81'];

export class CarMesh {
  constructor(modelLods, scene, sharedUniforms, paintColor, carIndex) {
    this.root = new Group();
    this.uniforms = {
      ...sharedUniforms,
      uPaint: { value: new Color(paintColor) },
      uSpeed: { value: 0 },
      uRoll: { value: 0 },
      uSteer: { value: 0 },
    };

    this.lods = modelLods.map((parts) => {
      const group = new Group();
      for (const { geom, plain, origin, name } of parts) {
        const wheelType = name === 'Body' ? 0 : origin[2] < 0 ? 1 : 2;
        const material = new ShaderMaterial({
          vertexShader: CAR_VERT,
          fragmentShader: CAR_FRAG,
          side: 2,
          uniforms: {
            ...this.uniforms,
            uWheel: { value: wheelType },
          },
        });
        const mesh = new Mesh(carIndex ? plain : geom, material);
        mesh.position.fromArray(origin);
        mesh.name = name;
        group.add(mesh);
      }
      this.root.add(group);
      return group;
    });

    if (carIndex) {
      const numberKey = CAR_NUMBERS[carIndex];
      const [rawVerts, rawIndices] = modelLods.numbers[numberKey];
      const decalGeom = new BufferGeometry();
      decalGeom.setAttribute('position', new Float32BufferAttribute(rawVerts.map((v) => v * 1e-4), 3));
      decalGeom.setIndex(rawIndices);
      this.decals = new Mesh(decalGeom, new MeshBasicMaterial({ color: 16644330, side: 2 }));
      this.decals.name = `Car number ${numberKey}`;
      this.root.add(this.decals);
    }

    scene.add(this.root);
  }

  place(frame, laneOffset, speed, steer = 0, tilt = 0, heading = 0, spin = frame.d) {
    this.root.position.copy(frame.at(laneOffset, 0.009));
    this.root.quaternion.copy(frame.q);
    this.root.rotateY(-heading);
    this.root.rotateZ(tilt);

    this.uniforms.uRoll.value = (-spin / 0.362) % (Math.PI * 2);
    this.uniforms.uSteer.value = steer;
    this.uniforms.uSpeed.value = speed;

    this.dir = vec3(0, 0, -1).applyQuaternion(this.root.quaternion);
    this.f = frame;
    this.x = laneOffset;
    this.spin = spin;
  }

  choose(camera, forceHigh = false, reflectionPass = false) {
    const distance = this.root.position.distanceTo(camera.position);
    this.root.visible = distance < 300;
    if (this.decals) {
      this.decals.visible = !reflectionPass && distance < 65;
    }

    const lodIndex = reflectionPass
      ? distance < 17 ? 1 : 2
      : distance < (forceHigh ? 45 : 12)
        ? 0
        : distance < (forceHigh ? 97 : 36)
          ? 1
          : 2;

    this.lods.forEach((group, i) => {
      group.visible = i === lodIndex;
    });
  }
}