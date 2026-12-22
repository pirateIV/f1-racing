import { CatmullRomCurve3, MathUtils, Matrix4, Quaternion, Vector3 } from 'three';

export const { clamp, lerp } = MathUtils;
export const UP = new Vector3(0, 1, 0);
export const vec3 = (...args) => new Vector3(...args);

export const wrap = (value, max) => value - Math.floor(value / max) * max;

export const smoothstep = (edge0, edge1, x) => {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};

export function createRng(seed = 1127) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

export const ROAD_HALF_WIDTH = 9.4;

export const WAYPOINTS = [
  [0, 29, 0], [0, 29, -242], [0, 29, -440], [0, 28, -620], [21, 24, -760],
  [113, 18, -848], [244, 16, -883], [360, 14, -939], [496, 10, -1090], [627, 8, -1134],
  [810, 8, -1134], [897, 8, -1098], [924, 9, -1015], [884, 11, -932], [767, 14, -889],
  [678, 20, -841], [654, 26, -747], [702, 33, -650], [830, 36, -566], [909, 32, -482],
  [915, 25, -364], [886, 17, -209], [927, 13, -112], [1071, 12, 5], [1108, 12, 111],
  [1063, 12, 199], [876, 16, 284], [827, 20, 358], [816, 22, 512], [758, 22, 606],
  [664, 22, 631], [571, 21, 596], [536, 19, 507], [490, 14, 428], [382, 12, 425],
  [311, 12, 499], [289, 15, 692], [232, 21, 802], [118, 26, 842], [32, 29, 786],
  [0, 29, 655], [0, 29, 410], [0, 29, 209],
];

class TrackCurve extends CatmullRomCurve3 {
  getPoint(t, optionalTarget) {
    const point = super.getPoint(t, optionalTarget);
    if (point.x < 50) {
      point.x *= smoothstep(575, 731, Math.abs(point.z));
    }
    return point;
  }
}

export const trackCurve = new TrackCurve(
  WAYPOINTS.map((p) => vec3(...p)),
  true,
  'centripetal'
);
trackCurve.arcLengthDivisions = WAYPOINTS.length * 512;

export const TRACK_LENGTH = trackCurve.getLength();
export const SAMPLE_COUNT = Math.ceil(TRACK_LENGTH / 1.6);
export const trackPoints = trackCurve.getSpacedPoints(SAMPLE_COUNT);

const pointAt = (i) => trackPoints[wrap(i, SAMPLE_COUNT)];

export const trackTangents = trackPoints.map((_, i) =>
  pointAt(i + 1).clone().sub(pointAt(i - 1)).normalize()
);

export const trackCurvatures = trackPoints.map((_, i) => {
  const prev = trackTangents[wrap(i - 3, SAMPLE_COUNT)];
  const next = trackTangents[wrap(i + 3, SAMPLE_COUNT)];
  return (prev.x * next.z - prev.z * next.x) / ((6 * TRACK_LENGTH) / SAMPLE_COUNT);
});

export const smoothedCurvatures = trackCurvatures.map((_, i) => {
  let sum = 0;
  let weightSum = 0;
  for (let offset = -10; offset <= 10; offset++) {
    const w = Math.exp((-offset * offset) / 42);
    sum += trackCurvatures[wrap(i + offset, SAMPLE_COUNT)] * w;
    weightSum += w;
  }
  return sum / weightSum;
});

const waypointDistances = WAYPOINTS.map((coords) => {
  let minDistSq = Infinity;
  let bestIndex = 0;
  const target = vec3(...coords);
  for (let i = 0; i < SAMPLE_COUNT; i++) {
    const distSq = target.distanceToSquared(trackPoints[i]);
    if (distSq < minDistSq) {
      minDistSq = distSq;
      bestIndex = i;
    }
  }
  return (bestIndex * TRACK_LENGTH) / SAMPLE_COUNT;
});

export const SECTORS = [
  { name: 'Golden Gate', from: 0, view: 0 },
  { name: 'Embarcadero', from: waypointDistances[4], view: waypointDistances[8] + 38 },
  { name: 'Financial District', from: waypointDistances[12], view: waypointDistances[18] + 38 },
  { name: 'Presidio Tunnel', from: waypointDistances[23] - 38, view: waypointDistances[26] - 45 },
  { name: 'Marin Headlands', from: waypointDistances[29], view: waypointDistances[37] },
  { name: 'Golden Gate', from: waypointDistances[40], view: 0 },
];

export function sectorIndex(d) {
  const wrapped = wrap(d, TRACK_LENGTH);
  return SECTORS.findLastIndex((sector) => sector.from <= wrapped);
}

export function tunnelFactor(d) {
  const wrapped = wrap(d, TRACK_LENGTH);
  return (
    smoothstep(SECTORS[3].from - 10, SECTORS[3].from + 22, wrapped) *
    smoothstep(SECTORS[4].from + 6, SECTORS[4].from - 24, wrapped)
  );
}

export function sampleTrack(d) {
  let t = (wrap(d, TRACK_LENGTH) * SAMPLE_COUNT) / TRACK_LENGTH;
  let index = Math.floor(t);
  let frac = t - index;
  if (index === SAMPLE_COUNT) {
    index = 0;
    frac = 0;
  }

  const p = trackPoints[index].clone().lerp(trackPoints[index + 1], frac);
  const f = trackTangents[index].clone().lerp(trackTangents[index + 1], frac).normalize();
  const k = lerp(smoothedCurvatures[index], smoothedCurvatures[index + 1], frac);
  const r = f
    .clone()
    .cross(UP)
    .normalize()
    .applyAxisAngle(f, clamp(k * 7.2, -0.126, 0.126));
  const h = r.clone().cross(f).normalize();
  const q = new Quaternion().setFromRotationMatrix(
    new Matrix4().makeBasis(r, h, f.clone().negate())
  );

  return {
    p,
    f,
    r,
    h,
    q,
    k,
    d,
    at: (x = 0, y = 0, z = 0) =>
      p.clone().addScaledVector(r, x).addScaledVector(h, y).addScaledVector(f, z),
  };
}

export function curvatureAt(d) {
  return trackCurvatures[Math.round((wrap(d, TRACK_LENGTH) * SAMPLE_COUNT) / TRACK_LENGTH)];
}

export function trackSvgPath() {
  return (
    trackPoints
      .filter((_, i) => i % 8 === 0)
      .map((p, i) => (i ? 'L' : 'M') + p.x.toFixed(1) + ' ' + p.z.toFixed(1))
      .join('') + 'Z'
  );
}

export function distanceToTrack(x, z) {
  let minDistSq = Infinity;
  for (let i = 0; i < trackPoints.length; i += 5) {
    const p = trackPoints[i];
    minDistSq = Math.min(minDistSq, (p.x - x) ** 2 + (p.z - z) ** 2);
  }
  return Math.sqrt(minDistSq);
}