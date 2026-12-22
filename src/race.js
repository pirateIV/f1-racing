
import { Box3, Matrix4, Ray, Vector3 } from 'three';
import {
  TRACK_LENGTH,
  clamp,
  curvatureAt,
  lerp,
  sampleTrack,
  smoothstep,
  tunnelFactor,
} from './track.js';

export const PLAYER_COLORS = ['#ff4d25', '#28d3ff', '#ffc542', '#f0f3ff', '#30ebc9', '#788cff'];
export const GRID_START_Z = -52;
export const BASE_SPEED = 34;
export const FINISH_DESPAWN_D = TRACK_LENGTH + 440;
export const FIXED_DT = 1 / 120;
export const INTRO_DURATION = 3.5;
export const FINISH_DURATION = 2.18;

export const CAMERA_NAMES = ['Chase', 'Onboard', 'Front wing', 'Aerial', 'Director'];
export const GEAR_THRESHOLDS = Object.freeze([0, 23, 33, 44, 55, 66, 76, 83, 100]);

export const smoothDampFactor = (dt) => 1 - Math.exp(-3.8 * dt);
export const progressForCar = (car) => clamp((car.d - GRID_START_Z) / (TRACK_LENGTH - GRID_START_Z), 0, 1);

export function formatTime(seconds, decimals = 3) {
  if (!Number.isFinite(seconds)) return '—';
  const scale = 10 ** decimals;
  const total = Math.floor(Math.max(0, seconds) * scale + 1e-4);
  return (
    Math.floor(total / (60 * scale)) +
    ':' +
    String(Math.floor(total / scale) % 60).padStart(2, '0') +
    (decimals ? '.' + String(total % scale).padStart(decimals, '0') : '')
  );
}

export function gearForSpeed(speed) {
  for (let g = 1; g < 8; g++) {
    if (speed < GEAR_THRESHOLDS[g]) return g;
  }
  return 8;
}

function trackLimitAt(heading, tilt, curvature) {
  return 8.008 - 2.71 * Math.abs(Math.sin(heading)) - 0.82 * Math.abs(tilt) - 4.23 * Math.abs(curvature);
}

const makeAiProfile = (gripMul, ceilingMul, power, zones) => ({
  grip: 32.9 * gripMul,
  ceiling: 81.95 * ceilingMul,
  power,
  zones,
});

const AI_PROFILES = [
  null,
  makeAiProfile(0.992, 0.992, 0.65, [1250, 1330, 3510, 3610, 4710, 4840]),
  makeAiProfile(0.992, 0.998, 0.467, [110, 204, 1080, 1160, 2340, 2430, 3540, 3610, 4220, 4320, 5130, 5190]),
  makeAiProfile(1.002, 1.002, 0.443, [92, 214, 353, 462, 961, 1060, 1790, 1900, 2320, 2405, 3210, 3340, 4060, 4255, 4840, 4930]),
  makeAiProfile(1.005, 1.009, 0.746, [109, 268, 624, 772, 1051, 1138, 1460, 1640, 2082, 2180, 2540, 2697, 3459, 3642, 4310, 4420, 4840, 4960]),
  makeAiProfile(1.008, 1.004, 0.672, [36, 124, 746, 835, 1400, 1470, 1794, 1908, 2320, 2490, 2835, 2970, 3380, 3460, 3895, 4010, 4478, 4560, 4904, 4955, 5360, 5410]),
];

function updateBoost(state, wantBoost, braking = false) {
  state.cooldown = Math.max(0, state.cooldown - FIXED_DT);
  const active = Boolean(wantBoost) && !braking && state.cooldown === 0 && state.energy > 0;
  state.energy = clamp(state.energy + FIXED_DT * (active ? -19.3 : braking ? 15.2 : 4.14), 0, 100);
  if (!state.energy) state.cooldown = 1.76;
  return active;
}

function updateAiBoost(car, zones) {
  if (car.zone < zones.length && car.d >= zones[car.zone + 1]) car.zone += 2;
  return updateBoost(car, car.zone < zones.length && car.d >= zones[car.zone]);
}

const createCarState = (index, d, x) => ({
  number: index,
  d,
  x,
  v: BASE_SPEED,
  dx: 0,
  heading: 0,
  slip: 0,
  tilt: 0,
  steer: 0,
  spin: d,
  boost: 0,
  finish: 0,
  bump: 0,
  limit: 8.008,
  zone: 0,
  energy: 100,
  cooldown: 0,
});

const TAPE_FIELDS = ['d', 'x', 'v', 'heading', 'tilt', 'steer', 'spin', 'boost', 'bump'];
const TAPE_STRIDE = 2 + 6 * TAPE_FIELDS.length;
const expStep = (rate) => 1 - Math.exp(-0.008333333333333333 * rate);
const idealLaneAt = (d) => clamp((curvatureAt(d + 6) * 1.003 - curvatureAt(d + 90) * 0.76) * 550, -3.73, 3.73);

function targetSpeedAhead(d, grip, ceiling) {
  let maxSpeedSq = ceiling * ceiling;
  for (let ahead = 0; ahead <= 171; ahead += 9) {
    const k = Math.abs(curvatureAt(d + ahead));
    if (k > 7e-4) {
      maxSpeedSq = Math.min(maxSpeedSq, grip / k + Math.max(0, ahead - 9) * 33);
    }
  }
  return Math.sqrt(maxSpeedSq);
}

export class ReplayTape {
  constructor() {
    this.frames = new Float32Array(7200 * TAPE_STRIDE);
    this.size = 0;
  }

  push(race) {
    if (this.size >= this.frames.length / TAPE_STRIDE) {
      const next = new Float32Array(this.frames.length * 2);
      next.set(this.frames);
      this.frames = next;
    }
    if (race.finished) this.end = race.time;
    let offset = this.size++ * TAPE_STRIDE;
    this.frames[offset++] = race.time;
    this.frames[offset++] = race.energy;
    for (const car of race.cars) {
      for (const field of TAPE_FIELDS) {
        this.frames[offset++] = car[field];
      }
    }
  }

  laneAt(time) {
    const idx = clamp(Math.floor(time * 60), 0, this.size - 1);
    return this.frames[idx * TAPE_STRIDE + 3];
  }

  read(time) {
    if (!this.size) return undefined;
    let t = clamp(60 * time, 0, this.size - 1);
    const tail = (this.size - 2) / 60;
    if (this.end > tail && time > tail) {
      t = this.size - 2 + clamp((time - tail) / (this.end - tail), 0, 1);
    }
    const baseA = Math.floor(t) * TAPE_STRIDE;
    const baseB = Math.min(baseA + TAPE_STRIDE, (this.size - 1) * TAPE_STRIDE);
    const frac = t % 1;
    const sample = (offset) => lerp(this.frames[baseA + offset], this.frames[baseB + offset], frac);

    const cars = [];
    for (let i = 0; i < 6; i++) {
      const car = { number: i };
      TAPE_FIELDS.forEach((field, fIdx) => {
        car[field] = sample(2 + i * TAPE_FIELDS.length + fIdx);
      });
      cars.push(car);
    }
    return { time, energy: sample(1), cars, tape: this };
  }
}

export class Race {
  constructor() {
    this.cars = [-2.5, 2.5, -2.5, 2.5, -2.5, 2.5].map((x, i) =>
      createCarState(i, GRID_START_Z + 9 * i, x)
    );
    this.time = 0;
    this.energy = 100;
    this.cooldown = 0;
    this.frames = 0;
    this.position = 6;
    this.best = 6;
    this.wallHits = 0;
    this.overtakes = 0;
    this.tape = new ReplayTape();
    this.tape.push(this);
    this.finished = false;
    this.impact = 0;
    this.draft = false;
  }

  tick(input = {}) {
    if (this.finished) return;
    this.time += FIXED_DT;
    this.frames++;

    const [player, ...rivals] = this.cars;
    const steerInput = input.steer || 0;
    const playerBoost = updateBoost(this, input.boost, input.brake);

    this.draft = rivals.some((r) => r.d - player.d > 5 && r.d - player.d < 30 && Math.abs(r.x - player.x) < 1.7);
    this.impact = Math.max(0, this.impact - FIXED_DT * 3.21);

    for (let i = 0; i < 6; i++) {
      const car = this.cars[i];
      if (car.d >= FINISH_DESPAWN_D) continue;

      const k = curvatureAt(car.d);
      const kSign = Math.sign(k);
      const isPlayer = i === 0;
      const dragPenalty = clamp(1 - Math.abs(car.x) * 0.005, 0, 1);
      const profile = AI_PROFILES[i];
      const boosting = isPlayer ? playerBoost : updateAiBoost(car, profile.zones);
      const power = isPlayer ? 1 : profile.power;
      const grip = isPlayer ? 33.4 : profile.grip;
      const ceiling = isPlayer ? 82.45 + 12.46 * boosting + 2.24 * this.draft : profile.ceiling + 12.46 * power * boosting;

      let targetSpeed = targetSpeedAhead(car.d, grip, ceiling);
      if (boosting) targetSpeed = Math.min(ceiling, targetSpeed + 10.6 * power);

      if (isPlayer) {
        if (input.brake) targetSpeed = 15;
        const steer = clamp(steerInput, -1, 1);
        const lateralG = Math.max(0, k * kSign * car.v * car.v - 26);
        const drift = -kSign * clamp(lateralG * 0.163, 0, 5);
        const assist = clamp(-car.x * 0.13 + clamp(idealLaneAt(car.d) - car.x, -4, 4) * 0.14, -1.13, 1.13);
        let desiredDx = steer * (8.7 + car.v * 0.046) + drift + assist * (1 - Math.abs(steer));
        if (input.lane != null) {
          desiredDx = clamp((input.lane - car.x) * 4.8, -12.6, 12.6) + drift * 0.56;
        }
        car.dx += expStep(7.4) * (desiredDx - car.dx);
      } else {
        const laneBias = [0, 3.02, -3.75, 1.19, -1.68, 1.02][i];
        const baseLane = idealLaneAt(car.d) * 0.57 + laneBias;
        let desiredLane = clamp(
          baseLane + 1.28 * Math.sin(0.0051 * car.d + i * 2.12) + 0.86 * Math.sin(0.0069 * car.d + i * 1.39),
          -6.52,
          6.52
        );
        for (const other of this.cars) {
          if (car === other || other.d >= FINISH_DESPAWN_D) continue;
          const gapD = other.d - car.d;
          const gapX = car.x - other.x;
          if (gapD > 34 || gapD < -5 || Math.abs(gapX) > 3.51) continue;
          const avoidSign = Math.abs(gapX) < 0.27 ? (car.x > 0 ? -1 : 1) : Math.sign(gapX);
          if (gapD < 19 && Math.abs(gapX) < 2.88) desiredLane = other.x + avoidSign * 3.35;
          if (gapD > 0 && gapD < 10 && Math.abs(gapX) < 2.24) targetSpeed = Math.min(targetSpeed, other.v - 1.1);
        }
        const desiredDx = clamp((clamp(desiredLane, -6.93, 6.93) - car.x) * 1.485, -6.93, 6.93);
        car.dx += expStep(4.82) * (desiredDx - car.dx);
        targetSpeed *= 1 + 0.0044 * Math.sin(car.d * 0.013 + i);
      }

      const aeroDrag = car.v * 0.066;
      const accelMax = 13.33 - aeroDrag + (boosting ? 8.47 : 0);
      const accel = clamp((targetSpeed - car.v) * 2.19, -(isPlayer && input.brake ? 24 : 18.9), accelMax * dragPenalty);
      car.v = clamp(car.v + FIXED_DT * (accel - Math.abs(car.dx) * 0.108), 12.4, 96.3);
      car.boost += (Number(boosting) - car.boost) * expStep(7.33);
      car.x += car.dx * FIXED_DT;

      const limit = (car.limit = trackLimitAt(car.heading, car.tilt, k));
      if (Math.abs(car.x) > limit) {
        const wallSide = Math.sign(car.x);
        car.x = wallSide * (limit - 0.016);
        if (car.dx * wallSide > 0) {
          const hit = Math.min(Math.abs(car.dx) * 0.086, 1);
          car.v *= 1 - 0.113 * hit;
          car.dx *= -0.39;
          car.bump = Math.max(car.bump, hit);
          if (isPlayer && hit > 0.213) {
            this.impact = hit;
            this.wallHits++;
          }
        }
        if (isPlayer) car.v = Math.max(12, car.v - 5 * FIXED_DT);
      }

      car.bump = Math.max(0, car.bump - FIXED_DT * 3.5);
      car.heading += (Math.atan2(car.dx, Math.max(31, car.v)) - car.heading) * expStep(12);
      car.tilt += (k * car.v * car.v * 74e-5 + car.dx * 0.00185 - car.tilt) * expStep(8.9);
      car.steer += (k * 3.49 + car.heading * 0.34 - car.steer) * expStep(13);
      car.spin += car.v * FIXED_DT;

      const forwardStep = car.v * FIXED_DT * clamp(1 + car.x * k * 0.54, 0.89, 1.092) * Math.cos(car.heading);
      car.d += forwardStep;
      if (!car.finish && car.d >= TRACK_LENGTH) {
        car.finish = this.time - ((car.d - TRACK_LENGTH) * FIXED_DT) / forwardStep;
      }
    }

    for (let a = 0; a < 5; a++) {
      for (let b = a + 1; b < 6; b++) {
        this.resolve(this.cars[a], this.cars[b]);
      }
    }

    const pos =
      1 +
      rivals.filter((r) => (player.finish ? r.finish > 0 && r.finish < player.finish : r.finish > 0 || r.d > player.d))
        .length;
    this.overtakes += Math.max(0, this.position - pos);
    this.position = pos;
    this.best = Math.min(this.best, pos);

    if (player.finish) {
      this.finished = true;
      this.time = player.finish;
      player.spin -= Math.max(0, player.d - TRACK_LENGTH);
      player.d = TRACK_LENGTH;
    }

    if (this.frames % 2 === 0 || this.finished) {
      this.tape.push(this);
    }
  }

  resolve(a, b) {
    if (a.d >= FINISH_DESPAWN_D || b.d >= FINISH_DESPAWN_D) return;
    if (a.d > b.d) [a, b] = [b, a];

    const gapD = b.d - a.d;
    const dx = a.x - b.x;
    const absDx = Math.abs(dx);
    if (gapD >= 5.54 || absDx > 2.94) return;

    const minWidth =
      2.085 +
      Math.min(0.795, 2.45 * Math.abs(Math.sin(a.heading - b.heading)) + 0.21 * Math.abs(a.tilt - b.tilt));
    if (absDx >= minWidth) return;

    if (gapD > 4.1 && absDx < 2.015) {
      const closing = a.v - b.v;
      if (closing > 0.56) {
        if (!a.number || !b.number) {
          this.impact = Math.max(this.impact, clamp(closing * 0.048, 0.11, 0.8));
        }
        a.v -= closing * 0.83 + 0.51;
        b.v += closing * 0.14;
      }
      a.d = b.d - 5.546;
    } else {
      const pushDir = dx >= 0 ? 1 : -1;
      const overlap = minWidth + 0.012 - absDx;
      const roomA = a.limit - a.x * pushDir;
      const roomB = b.limit + b.x * pushDir;
      const shiftA = clamp(overlap * 0.5, Math.max(0, overlap - roomB), roomA);
      a.x = clamp(a.x + pushDir * shiftA, -a.limit, a.limit);
      b.x = clamp(b.x - pushDir * (overlap - shiftA), -b.limit, b.limit);

      const relDx = (b.dx - a.dx) * pushDir;
      if (relDx > 0.06) {
        a.dx += pushDir * relDx * 0.74;
        b.dx -= pushDir * relDx * 0.74;
        a.v = Math.max(12, a.v - relDx * 0.11);
        b.v = Math.max(12, b.v - relDx * 0.11);
        if (!a.number || !b.number) {
          this.impact = Math.max(this.impact, clamp(relDx * 0.052, 0.04, 0.74));
        }
      }
    }
  }
}

const makeCarBox = (hw, h, zMin, zMax) => new Box3(new Vector3(-hw, 0, zMin), new Vector3(hw, h, zMax));
const CAR_COLLIDER_BOXES = [
  makeCarBox(1.08, 0.79, -2.68, 2.08),
  makeCarBox(0.46, 1.19, -1.69, 0.41),
  makeCarBox(1.015, 1.02, -2.71, -1.99),
  makeCarBox(1.061, 0.27, 1.93, 2.76),
];

const CAR_PROBE_POINTS = [
  [-0.84, 0.22, 2.54], [0.84, 0.22, 2.54], [0, 0.34, 2.28],
  [-0.91, 0.48, 1.53], [0.91, 0.48, 1.53], [0, 0.58, 0.92],
  [0, 0.879, 0.04], [0, 1.05, -0.37], [-0.76, 0.38, -0.59],
  [0.76, 0.38, -0.59], [-0.89, 0.42, -1.77], [0.89, 0.42, -1.77], [0, 0.93, -2.47],
];

function carWorldMatrix(car, frame) {
  const c = Math.cos(car.heading);
  const s = Math.sin(car.heading);
  const right = frame.r.clone().multiplyScalar(c).addScaledVector(frame.f, -s);
  const fwd = frame.f.clone().multiplyScalar(c).addScaledVector(frame.r, s);
  return new Matrix4().makeBasis(right, frame.h, fwd).setPosition(frame.at(car.x, 0.009));
}

function createOcclusionTester(race, intro, outro) {
  const player = race.cars[0];
  const distAt = (c) => c.d - intro * BASE_SPEED + outro * c.v;
  const baseFrame = sampleTrack(distAt(player));
  const playerMat = carWorldMatrix(player, baseFrame);

  const nearby = race.cars
    .slice(1)
    .filter((c) => Math.abs(distAt(c) - distAt(player)) < 14)
    .map((c) => {
      const inv = carWorldMatrix(c, sampleTrack(distAt(c))).invert();
      const points = CAR_PROBE_POINTS.map((p) => new Vector3(...p).applyMatrix4(playerMat).applyMatrix4(inv));
      return { inv, points };
    });

  const ray = new Ray();
  const hit = new Vector3();

  return (x, y, z) => {
    let blocked = 0;
    const worldPt = baseFrame.at(x, y, z);
    for (const { inv, points } of nearby) {
      ray.origin.copy(worldPt).applyMatrix4(inv);
      if (CAR_COLLIDER_BOXES.some((box) => box.containsPoint(ray.origin))) {
        return CAR_PROBE_POINTS.length * 2;
      }
      for (const target of points) {
        const distSq = ray.origin.distanceToSquared(target);
        ray.direction.subVectors(target, ray.origin).normalize();
        if (CAR_COLLIDER_BOXES.some((box) => ray.intersectBox(box, hit) && hit.distanceToSquared(ray.origin) < distSq - 0.01)) {
          blocked++;
        }
      }
    }
    return blocked;
  };
}

export function findBestPhotoCamera(race, intro = 0, outro = 0) {
  const lane = race.cars[0].x;
  const preferredSide = lane > 0 ? -1 : 1;
  const radius = 7.55;
  const testOcclusion = createOcclusionTester(race, intro, outro);

  let best = null;
  let bestScore = Infinity;

  for (const pitch of [0.105, 0.232, 0.362, 0.514]) {
    const horiz = radius * Math.cos(pitch);
    for (const angle of [0.51, 0.29, 0.741, 0.15, 0.976, 1.35, 2.58]) {
      for (const side of [preferredSide, -preferredSide]) {
        const yaw = side * (Math.PI - angle);
        const x = lane + horiz * Math.sin(yaw);
        if (Math.abs(x) > 8.33) continue;
        const z = -horiz * Math.cos(yaw) + 0.23;
        const y = 0.48 + radius * Math.sin(pitch);
        const basePenalty = Math.abs(angle - 0.51) * 0.32 + (pitch - 0.105) * 0.84 + (side === preferredSide ? 0 : 0.04);
        if (basePenalty >= bestScore) continue;
        const score = basePenalty + testOcclusion(x, y, z);
        if (score < bestScore) {
          best = { photo: true, yaw, pitch, radius };
          bestScore = score;
          if (bestScore === 0) return best;
        }
      }
    }
  }
  return best;
}

export function defaultFocalForAspect(aspect) {
  return aspect < 1.12 ? 30 : clamp(Math.round(98 / aspect), 18, 45);
}

const finishCamCache = new WeakMap();

function findFinishCamera(race) {
  const endTime = race.time;
  const cached = finishCamCache.get(race);
  if (cached?.end === endTime) return cached;

  const probes = [0, 0.15, 0.48, 0.88].map((offset) => {
    const snap = race.tape.read(Math.max(0, endTime - offset));
    return { x: snap.cars[0].x, test: createOcclusionTester(snap, 0, 0) };
  });

  let best;
  let bestScore = Infinity;

  for (const height of [1.12, 1.85, 2.67, 3.6]) {
    for (const yawMag of [0.405, 0.294, 0.548, 0.151, 0.66]) {
      for (const side of [1, -1]) {
        const angle = side * yawMag;
        const offX = 7.41 * Math.sin(angle);
        const offZ = 7.41 * Math.cos(angle);
        let score = (height - 1.12) * 0.32 + Math.abs(yawMag - 0.405) + (side === 1 ? 0 : 0.083);

        for (let i = 0; i < probes.length; i++) {
          const { x, test } = probes[i];
          const clampedX = clamp(x + offX, -8.27, 8.27);
          score += Math.abs(clampedX - x - offX) * 0.38;
          score += test(clampedX, height, offZ) * (i === 0 ? 1 : 0.18);
        }
        if (score < bestScore) {
          best = { angle, height, end: endTime };
          bestScore = score;
        }
      }
    }
  }

  finishCamCache.set(race, best);
  return best;
}

function finishTimeWarp(totalTime, elapsed) {
  const u = clamp(elapsed / FINISH_DURATION, 0, 1);
  const span = Math.min(totalTime, 0.93);
  return {
    u,
    time: totalTime - span * (1 - u) ** 2.34,
    rate: ((2.34 * span) / FINISH_DURATION) * (1 - u) ** 1.34,
  };
}

export function renderFinishScene(engine, race, elapsed) {
  const warp = finishTimeWarp(race.time, elapsed);
  const snapshot = race.tape.read(warp.time);
  renderRaceScene(engine, snapshot, 0, null, 0, { ...findFinishCamera(race), ...warp });
  return { replay: snapshot, rate: warp.rate };
}

export function renderRaceScene(engine, race, view = 0, orbit = null, intro = 0, outro = null) {
  const { cars, time } = race;
  const player = cars[0];
  const t = time - intro;
  const dist = player.d - intro * BASE_SPEED;
  const lane = player.x;
  const frame = sampleTrack(dist);
  const k = frame.k;
  const tunnel = tunnelFactor(dist);

  const curbPattern =
    0.68 * smoothstep(0.49, 0.997, Math.cos(dist * 0.1413)) +
    0.32 * smoothstep(0.8, 0.98, Math.cos(dist * 0.3965));
  engine.scrape = Math.min(1, (0.28 + 0.71 * player.boost) * curbPattern * (0.3 + smoothstep(53, 83, player.v)) + 0.81 * (player.bump || 0));
  engine.uniforms.uSignal.value = intro > 0 ? clamp(1 + Math.floor((3 - intro) / 0.55), 0, 5) : 0;
  engine.clock = t + 12;
  engine.night = 0.055 + 0.403 * smoothstep(1220, 2250, dist) - 0.44 * smoothstep(3860, 4920, dist);
  engine.speed = player.v;
  engine.shutter = 0.0109 + 0.0035 * player.boost;
  engine.uniforms.uMotion.value = 0;

  engine.cars.forEach((carMesh, i) => {
    const c = cars[i];
    const cDist = c.d - intro * BASE_SPEED;
    const cFrame = i ? sampleTrack(cDist) : frame;
    carMesh.place(cFrame, c.x, c.v, c.steer, c.tilt, c.heading, c.spin - intro * BASE_SPEED);
    if (c.d >= FINISH_DESPAWN_D) carMesh.root.position.set(-1e4, -1e4, -1e4);
    carMesh.root.position.y += 0.0025 * Math.sin(t * 53 + i) + 0.0019 * Math.cos(t * 81 + i);
    carMesh.root.rotateX(-0.0027 * Math.min(c.boost, 1));
  });

  const narrow = engine.camera.aspect < 1.12;
  const boost = player.boost;
  const impact = race.impact || 0;
  const shake = Math.sin(t * 57) * (0.0017 + impact * 0.026) + Math.sin(t * 74) * 0.001;
  const roll = -k * 5.6 + shake * 0.28;
  const camLane = clamp(0.91 * lane, -7.6, 7.6);

  const aheadAt = (dz, y, x = lane) => sampleTrack(dist + dz).at(x, y);
  const adjustFov = (fov) => (narrow ? Math.min(102, fov + 23) : fov);
  const setCam = (pos, target, fov, r = roll, ox = 0, oy = 0) => engine.lens(pos, target, adjustFov(fov), ox, oy, r);

  const cutIdx = Math.floor((t + 0.01) / 4.4);
  const dirSide = view === 4 && race.tape?.laneAt(cutIdx * 4.4) > 0 ? -1 : 1;

  const safeTrackCam = (x, y, z) => {
    x = clamp(x, -8.47, 8.47);
    for (let i = 1; i < cars.length; i++) {
      const other = cars[i];
      const blend = smoothstep(2.27, 1.27, Math.abs(other.x - x)) * smoothstep(4.56, 3.17, Math.abs(other.d - player.d - z));
      y = lerp(y, Math.max(1.9, y), blend);
    }
    const sphereFloor = Math.sqrt(Math.max(0, 10.2 - (x - lane) ** 2 - z * z));
    return frame.at(x, clamp(Math.max(y, sphereFloor + 0.38), 0.417, tunnel > 0.015 ? 5.6 : 11.74), z);
  };

  let activeCam = view;
  if (view === 4) {
    const slot = cutIdx % 9;
    activeCam = [0, 5, 1, 3, 6, 2, 7, 0, 8][slot];
    if (tunnel > 0.05 && [3, 6, 7].includes(activeCam)) activeCam = 0;
  }

  if (orbit?.photo) {
    const { yaw, pitch, radius, focal, fStop, exposure, shutter } = orbit;
    const horiz = radius * Math.cos(pitch);
    const x = clamp(lane + horiz * Math.sin(yaw), -8.55, 8.55);
    const z = -horiz * Math.cos(yaw) + 0.23;
    let y = 0.48 + radius * Math.sin(pitch);
    const r2 = (x - lane) ** 2 + (z - 0.23) ** 2;
    y = Math.max(y, 0.48 + Math.sqrt(Math.max(0, 15.7 - r2)));
    for (let i = 1; i < cars.length; i++) {
      const other = cars[i];
      const prox = Math.hypot((other.x - x) * 1.32, (other.d - player.d - z) * 0.59);
      y = Math.max(y, 1.83 * (1 - smoothstep(0.76, 1.88, prox)));
    }
    y = Math.min(tunnel > 0.015 ? 5.75 : 7.74, y);
    const camPos = frame.at(x, y, z);
    const target = frame.at(lane, 0.49, 0.19);
    const photoFov = (2 * Math.atan((narrow ? 24 : 36) / (focal * 2 * engine.camera.aspect)) * 180) / Math.PI;
    engine.lens(camPos, target, photoFov, 0, 0, narrow ? -0.041 : 0.016);
    const pu = engine.post.uniforms;
    pu.exposure.value = 0.71 * 2 ** exposure;
    pu.lens.value.set(camPos.distanceTo(target) + 0.58, Math.min(0.018, (0.016 / fStop) * (focal / 44) ** 1.27));
    pu.grain.value = 0.013;
    engine.shutter = 1 / shutter;
  } else if (intro > 0) {
    const lift = smoothstep(1.48, INTRO_DURATION, intro);
    setCam(frame.at(lane, 1.76 + lift * 1.54, -5.89 - lift * 3.07), aheadAt(5, 0.784 + lift * 0.184), 56 + lift * 5, roll);
  } else if (outro) {
    const { u, angle, height } = outro;
    const ease = 1 - (1 - u) ** 2;
    const aspect = engine.camera.aspect;
    const portrait = aspect <= 1.05;
    const wide = clamp((aspect - 2.14) / 1.25, 0, 1);
    const yaw = angle * (0.564 + 0.436 * ease);
    const radius = 7.41 + 0.51 * (1 - ease);
    const yLift = portrait ? 0 : 0.445 * smoothstep(1.71, 1.05, aspect);
    const pos = safeTrackCam(lane + Math.sin(yaw) * radius, height + yLift + 0.327 * (1 - ease), Math.cos(yaw) * radius);
    const target = frame.at(lane, 0.469, 0.43);
    const halfTan = portrait ? 0.379 + clamp((aspect - 0.52) * 0.117, 0, 0.063) : 0.574 + 0.137 * wide;
    const fov = (2 * Math.atan(Math.tan(halfTan + 0.024 * (1 - ease)) / aspect) * 180) / Math.PI;
    const offX = portrait ? -0.13 * Math.sin(yaw) : 0.037 + (0.157 + Math.max(0, -angle) * 0.061) * ease;
    const offY = portrait ? -ease * (0.151 + 0.046 * smoothstep(0.47, 0.692, aspect)) : 0.026 - 0.092 * yLift - 0.031 * wide;
    engine.lens(pos, target, fov, offX, offY, -0.029 + 0.044 * ease);
    engine.shutter = 0.0136 - 0.0055 * ease;
  } else if (orbit?.active) {
    const pos = safeTrackCam(
      lane + Math.sin(orbit.yaw) * orbit.radius,
      0.38 + orbit.pitch * orbit.radius,
      -Math.cos(orbit.yaw) * orbit.radius
    );
    setCam(pos, frame.at(lane, 0.48), narrow ? 62 : 48, 0);
    engine.shutter = 0.0084;
  } else if (activeCam === 0) {
    const pos = frame.at(camLane - 1.08 * player.heading, 1.816 + boost * 0.065 + shake, -5.92 - 0.19 * boost);
    const target = aheadAt(6.68, 0.78, clamp(lane + player.heading * 1.53, -7.8, 7.8));
    setCam(pos, target, 53.95 + boost * 5.91 + player.v * 0.042, roll - 0.081 * player.heading);
  } else if (activeCam === 1) {
    setCam(frame.at(lane, 1.184 + shake * 0.5, -0.356), aheadAt(9.49, 0.706, lane + player.heading * 4.4), 64 + boost * 8, roll - 0.066 * player.heading);
    engine.shutter = 0.0084;
  } else if (activeCam === 2) {
    setCam(frame.at(lane + 0.225, 0.345 + shake * 0.21, 2.71), aheadAt(16, 0.424, lane + 0.225 + player.heading * 4.51), 67 + boost * 6, roll);
  } else if (activeCam === 3) {
    const openSky = 1 - Math.max(tunnelFactor(dist), tunnelFactor(dist + 34), tunnelFactor(dist - 34));
    const gantryClear = [-6, 778, 1870, 3187, 4037, 5310, 5963].reduce(
      (min, g) => Math.min(min, smoothstep(20, 75, Math.abs(dist - g))),
      1
    );
    const elev = openSky * gantryClear;
    const sway = Math.sin(time * 0.39) * 1.91;
    setCam(frame.at(clamp(lane * 0.65 + sway, -6.1, 6.1), 4.919 + elev * 6.02, -8.43 - elev * 3.18), aheadAt(6.97, 0.182, lane * 0.79), 53 + 1.5 * boost, roll * 0.6);
  } else if (activeCam === 5) {
    const ang = dirSide * (0.41 + 0.15 * Math.sin(t * 0.99));
    setCam(safeTrackCam(lane + Math.sin(ang) * 7.32, 1.184 + 0.213 * Math.sin(t * 1.21), Math.cos(ang) * 7.32), frame.at(lane, 0.49, 0.49), narrow ? 54 : 40, -0.024);
  } else if (activeCam === 6) {
    setCam(safeTrackCam(lane + dirSide * 3.84, 0.91, -4.32 - 0.62 * Math.cos(t * 1.31)), frame.at(lane, 0.441, -0.41), narrow ? 61 : 43, -0.02);
  } else if (activeCam === 7) {
    const xOff = clamp(8.41 - dirSide * lane, 0.21, 6.92);
    const zOff = Math.sqrt(Math.max(0, 6.92 ** 2 - xOff ** 2));
    setCam(safeTrackCam(lane + dirSide * xOff, 1.42, zOff + 0.61 + Math.sin(t * 0.76) * 1.11), frame.at(lane, 0.518, 0), narrow ? 68 : 35, -0.019);
  } else {
    setCam(safeTrackCam(lane + dirSide * 1.461, 0.704, -3.31), frame.at(lane + 0.63 * dirSide, 0.63, 1.482), 57, roll);
  }

  return engine.render();
}
