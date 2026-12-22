import {
  DataTexture,
  DepthTexture,
  Matrix4,
  Mesh,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  TextureLoader,
  Vector2,
  Vector4,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import { CarMesh, loadCarModel } from './car.js';
import { City, SkyTraffic, Sparks } from './city.js';
import { BLOOM_FRAG, POST_FRAG, QUAD_VERT, SKY_FRAG, SKY_VERT } from './shaders.js';
import { clamp, createRng, sampleTrack, SECTORS, tunnelFactor, UP, vec3 } from './track.js';

export const CAR_COLORS = [16722183, 1886200, 16759067, 14871283, 3726517, 5400063];

const assetCache = new Map();

export function assetUrl(filename) {
  if (assetCache.has(filename)) return assetCache.get(filename);
  const embedded = document.getElementById(`apex:${filename}`);
  if (!embedded) {
    return new URL(`${import.meta.env.BASE_URL}assets/${filename}`, location.href).href;
  }
  const binary = atob(embedded.textContent);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const url = URL.createObjectURL(new Blob([bytes], { type: embedded.type }));
  assetCache.set(filename, url);
  embedded.remove();
  return url;
}

const uniform = (value) => ({ value });

function createNoiseTexture() {
  const data = new Uint8Array(1048576);
  const rand = createRng(245);
  for (let i = 0; i < data.length; i++) {
    data[i] = rand() * 255;
  }
  const texture = new DataTexture(data, 512, 512);
  texture.wrapS = texture.wrapT = 1000;
  texture.minFilter = 1008;
  texture.magFilter = 1006;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

export class Engine {
  async init(canvas, master = false) {
    this.master = master;
    this.renderer = new WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: master,
    });

    const renderer = this.renderer;
    renderer.info.autoReset = false;

    const loader = new TextureLoader();
    const [carModel, skyTex, ridgeTex] = await Promise.all([
      loadCarModel(assetUrl('apx07.bin'), assetUrl('field.json')),
      loader.loadAsync(assetUrl('pacific.png')),
      loader.loadAsync(assetUrl('marin.png')),
    ]);

    this.camera = new PerspectiveCamera(38, 1, 0.077, 4050);
    this.mirror = new PerspectiveCamera();

    const scene = (this.scene = new Scene());
    this.uniforms = {
      uSky: uniform(skyTex),
      uRidge: uniform(ridgeTex),
      uNoise: uniform(createNoiseTexture()),
      uSun: uniform(vec3(-0.198, 0.066, 0.978).normalize()),
      uShutter: uniform(1 / 80),
      uSignal: uniform(0),
      uNight: uniform(0),
      uTime: uniform(0),
      uTunnel: uniform(0),
      uMeters: uniform(0),
      uMotion: uniform(0),
      uCars: uniform(CAR_COLORS.map(() => vec3())),
      uDirs: uniform(CAR_COLORS.map(() => vec3())),
      uMirror: uniform(new Matrix4()),
      uReflection: uniform(null),
      uReflect: uniform(1),
    };

    const skyDome = new Mesh(
      new SphereGeometry(16, 36, 20),
      new ShaderMaterial({
        side: 1,
        depthWrite: false,
        uniforms: this.uniforms,
        vertexShader: SKY_VERT,
        fragmentShader: SKY_FRAG,
      })
    );
    skyDome.frustumCulled = false;
    skyDome.renderOrder = 10;
    scene.add(skyDome);

    if (document.fonts) {
      await document.fonts.load('900 48px Inter');
    }

    this.city = new City(scene, this.uniforms);
    this.sparks = new Sparks(scene);
    this.transit = new SkyTraffic(scene);
    this.scrape = 0;
    this.cars = CAR_COLORS.map((color, index) => new CarMesh(carModel, scene, this.uniforms, color, index));

    const hasFloatBuffer = renderer.extensions.has('EXT_color_buffer_float');
    const makeTarget = (depthBuffer = false) =>
      new WebGLRenderTarget(1, 1, {
        type: hasFloatBuffer ? 1016 : 1009,
        depthBuffer,
      });

    this.hdr = makeTarget(true);
    this.hdr.depthTexture = new DepthTexture(1, 1, 1014);
    this.reflection = makeTarget(true);
    this.bloomX = makeTarget();
    this.bloomY = makeTarget();
    this.hdr.samples = Math.min(master ? 4 : 2, renderer.capabilities.maxSamples);
    this.uniforms.uReflection.value = this.reflection.texture;

    this.screen = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quad = new Mesh(new PlaneGeometry(2, 2));
    this.quad.frustumCulled = false;

    this.bloom = new ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: BLOOM_FRAG,
      uniforms: {
        tex: uniform(null),
        axis: uniform(new Vector2()),
        pre: uniform(1),
      },
    });

    this.post = new ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: POST_FRAG,
      defines: master ? { BLUR_TAPS: 23, CINEMA: 1 } : { BLUR_TAPS: 9 },
      uniforms: {
        tex: uniform(this.hdr.texture),
        glow: uniform(this.bloomY.texture),
        depthMap: uniform(this.hdr.depthTexture),
        near: uniform(this.camera.near),
        far: uniform(this.camera.far),
        amount: uniform(1),
        flow: uniform(new Vector4()),
        lens: uniform(new Vector2(50, 0)),
        transform: uniform(new Matrix4()),
        reproject: uniform(0),
        px: uniform(new Vector2()),
        grain: uniform(0.023),
        exposure: uniform(0.71),
      },
    });

    this.still = false;
    this.stillPost = new ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: POST_FRAG,
      uniforms: this.post.uniforms,
      defines: { BLUR_TAPS: 27, CINEMA: 1 },
    });

    this.size(innerWidth, innerHeight, 1);
    this.speed = 80;
    this.shutter = 0.016;
    this.night = 0;
    this.clock = 0;
    return this;
  }

  size(width, height, scale = 1, samples = this.hdr.samples) {
    width = Math.max(width, 1);
    height = Math.max(height, 1);

    const clampedSamples = Math.min(samples, this.renderer.capabilities.maxSamples);
    if (clampedSamples !== this.hdr.samples) {
      this.hdr.dispose();
      this.hdr.samples = clampedSamples;
    }

    this.w = width;
    this.h = height;
    this.scale = scale;

    const rw = Math.max(2, Math.round(width * scale));
    const rh = Math.max(2, Math.round(height * scale));
    this.renderer.setSize(rw, rh, false);
    this.camera.aspect = width / height;
    this.hdr.setSize(rw, rh);

    const reflScale = this.master || this.still ? 0.62 : 0.42;
    this.reflection.setSize(Math.ceil(rw * reflScale), Math.ceil(rh * reflScale));

    const bloomDivisor = this.master ? 5 : 4;
    this.bloomX.setSize(Math.ceil(rw / bloomDivisor), Math.ceil(rh / bloomDivisor));
    this.bloomY.setSize(this.bloomX.width, this.bloomX.height);
    this.post.uniforms.px.value.set(1 / rw, 1 / rh);
  }

  lens(pos, target, fov, offsetX = 0, offsetY = 0, roll = 0) {
    const cam = this.camera;
    cam.position.copy(pos);
    cam.fov = fov;
    cam.up.copy(UP);
    cam.lookAt(target);
    cam.rotateZ(roll);
    cam.setViewOffset(this.w, this.h, -offsetX * this.w, -offsetY * this.h, this.w, this.h);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
  }

  formation(distance, leadLane, speed, time, spinBase) {
    this.speed = speed;
    const offsets = [0, -18, -27, -45, -59, -79];
    const lanes = [leadLane, -3.8, 3.7, -0.64, 3.35, -2.36];

    this.cars.forEach((car, i) => {
      const surge =
        (3.4 + i * 0.56) * Math.sin(time * (0.513 - i * 0.049)) +
        1.22 * Math.sin(time * (0.62 + i * 0.039));
      const dOffset = i >= 3 ? surge * 0.47 : i ? surge : 0;
      const weave = i
        ? (0.49 + Math.abs(Math.cos(i * 1.2))) * Math.sin(time * (0.34 + i * 0.063))
        : 0.106 * Math.sin(time * 0.429);
      const frame = sampleTrack(distance + offsets[i] + dOffset);
      const wobble = (i ? 0.017 : 0.004) * Math.sin(time * (0.648 + i * 0.119));

      car.place(frame, lanes[i] + weave, speed, wobble * 0.39, wobble * 0.13, wobble, spinBase + dOffset);
      car.root.position.y +=
        0.0034 * Math.sin(time * (7 + i * 0.67)) +
        0.00161 * Math.sin(time * 14.539);
    });
  }

  hero(time = 0, shot = 0, pointerX = 0, pointerY = 0) {
    const aspect = this.w / this.h;
    const portrait = aspect <= 1.05;
    const s = clamp((aspect - 0.52) / 0.48, 0, 1);
    const wide = clamp((aspect - 2.14) / 1.34, 0, 1);
    const short = clamp((561 - this.h) / 125, 0, 1);
    const drift = Math.sin(time * 0.115) * 12;
    const baseDist = [180, SECTORS[2].view, SECTORS[3].view][shot] + drift;

    this.clock = time;
    this.uniforms.uSignal.value = 0;
    this.uniforms.uMotion.value = time * 18.1;
    this.scrape = 0;
    this.night = [0, 0.32, 0.66][shot];

    const lane = shot === 0 ? 1.97 : 0;
    this.formation(baseDist, lane, shot === 0 ? 76 : 61, time, this.uniforms.uMotion.value + drift);

    const frame = this.cars[0].f;
    const angle =
      [portrait ? -0.196 : -0.351, -0.67, -0.439][shot] +
      0.017 * Math.sin(0.22 * time) +
      pointerX * 0.031;
    const dist = [6.98, 8.2, 7.7][shot] + 0.094 * Math.sin(0.31 * time);
    let height = [1.107, 1.04, 1.39][shot] + 0.038 * Math.sin(time * 0.29) + pointerY * 0.06;
    let fov = (2 * Math.atan(Math.tan(0.554 + wide * 0.123) / this.camera.aspect) * 180) / Math.PI;
    let targetY = 0.422;

    if (portrait) {
      fov =
        (2 *
          Math.atan(Math.tan((shot === 1 ? 0.415 : 0.362) + s * 0.032 + short * 0.038) / this.camera.aspect) *
          180) /
        Math.PI;
      height += 0.13;
      targetY = 0.49;
    }

    this.lens(
      frame.at(lane - Math.sin(angle) * dist, height, Math.cos(angle) * dist),
      frame.at(lane, targetY, 0.56),
      fov,
      portrait ? -0.042 + s * 0.039 : shot === 1 ? 0.184 : 0.154,
      portrait ? -0.118 - s * 0.061 - short * 0.053 : 0.103 - wide * 0.046,
      -0.018
    );

    this.shutter = 0.016;
    return this.render();
  }

  reflectionPass(leadFrame) {
    const { camera, mirror, scene, renderer, city, uniforms } = this;
    const normal = leadFrame.h;
    const reflectPoint = (p) => p.clone().addScaledVector(normal, -2 * normal.dot(p.clone().sub(leadFrame.p)));
    const lookTarget = camera.getWorldDirection(vec3()).add(camera.position);

    mirror.copy(camera);
    mirror.position.copy(reflectPoint(camera.position));
    mirror.up.set(0, 1, 0).applyQuaternion(camera.quaternion).reflect(normal).negate();
    mirror.lookAt(reflectPoint(lookTarget));
    mirror.projectionMatrix.elements[9] *= -1;
    mirror.updateMatrixWorld();

    uniforms.uMirror.value.multiplyMatrices(mirror.projectionMatrix, mirror.matrixWorldInverse);

    const simplify = !this.master && !this.still;
    if (simplify) {
      for (const car of this.cars) car.choose(mirror, false, true);
      for (const stand of city.grandstands) {
        stand.userData.direct = stand.geometry;
        stand.geometry = stand.userData.low;
      }
    }

    city.road.visible = false;
    city.water.visible = false;
    renderer.setRenderTarget(this.reflection);
    renderer.render(scene, mirror);
    city.road.visible = true;
    city.water.visible = !city.enclosed;

    if (simplify) {
      for (const car of this.cars) car.choose(camera);
      for (const stand of city.grandstands) {
        stand.geometry = stand.userData.direct;
      }
    }
  }

  render() {
    const { uniforms, bloom, city, cars, camera, scene, renderer } = this;
    const postMat = this.still ? this.stillPost : this.post;
    renderer.info.reset();

    const leadFrame = cars[0].f;
    city.update(camera.position, leadFrame.d, this.master || this.still);
    this.sparks.update(cars[0], this.clock, this.speed, this.scrape);
    this.transit.update(this.clock, camera.position, city.enclosed);

    uniforms.uTunnel.value = tunnelFactor(leadFrame.d);
    uniforms.uNight.value = this.night;
    uniforms.uTime.value = this.clock;
    uniforms.uMeters.value = leadFrame.d + uniforms.uMotion.value;
    uniforms.uShutter.value = this.shutter;

    cars.forEach((car, i) => {
      car.choose(camera, this.master || this.still);
      uniforms.uCars.value[i].copy(car.root.position);
      uniforms.uDirs.value[i].copy(car.dir);
    });

    if (uniforms.uReflect.value > 0.5) {
      this.reflectionPass(leadFrame);
    }

    renderer.setRenderTarget(this.hdr);
    renderer.render(scene, camera);

    const postUniforms = postMat.uniforms;
    postUniforms.reproject.value = Number(Boolean(this.previous));
    if (this.previous) {
      postUniforms.transform.value
        .copy(this.previous)
        .multiply(camera.matrixWorld)
        .multiply(camera.projectionMatrixInverse);
    }

    const velocity = cars[0].dir.clone().multiplyScalar(this.speed * this.shutter);
    postUniforms.flow.value
      .set(velocity.x, velocity.y, velocity.z, 0)
      .applyMatrix4(camera.matrixWorldInverse)
      .applyMatrix4(camera.projectionMatrix);

    const bloomUniforms = bloom.uniforms;
    this.quad.material = bloom;
    bloomUniforms.tex.value = this.hdr.texture;
    bloomUniforms.pre.value = 1;
    bloomUniforms.axis.value.set(1.28 / this.bloomX.width, 0);
    renderer.setRenderTarget(this.bloomX);
    renderer.render(this.quad, this.screen);

    bloomUniforms.tex.value = this.bloomX.texture;
    bloomUniforms.pre.value = 0;
    bloomUniforms.axis.value.set(0, 1.28 / this.bloomX.height);
    renderer.setRenderTarget(this.bloomY);
    renderer.render(this.quad, this.screen);

    this.quad.material = postMat;
    renderer.setRenderTarget(null);
    renderer.render(this.quad, this.screen);

    const info = renderer.info.render;
    return [info.triangles, info.calls];
  }
}