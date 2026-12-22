import { FINISH_DESPAWN_D, GEAR_THRESHOLDS, gearForSpeed } from './race.js';
import { clamp, smoothstep } from './track.js';

const HARMONIC_RATIOS = [0.5, 1.5, 3, 1.006];
const rpmForSpeed = (speed, gear) => clamp(speed / GEAR_THRESHOLDS[gear], 0.43, 1) * 13800;

export function computeRivalDoppler(playerCar, rivalCar, cameraRight = null, carMeshes = null) {
  const dx = rivalCar.x - playerCar.x;
  const dz = rivalCar.d - playerCar.d;
  const dist = Math.hypot(dx, dz, 1.1);
  if (dist > 86 || rivalCar.d >= FINISH_DESPAWN_D) return null;

  const relVx =
    rivalCar.v * Math.sin(rivalCar.heading || 0) - playerCar.v * Math.sin(playerCar.heading || 0);
  const relVz =
    rivalCar.v * Math.cos(rivalCar.heading || 0) - playerCar.v * Math.cos(playerCar.heading || 0);
  const closingSpeed = clamp((relVx * dx + relVz * dz) / dist, -51, 51);

  let panOffset = dx;
  if (cameraRight && carMeshes) {
    const playerPos = carMeshes[0].root.position;
    const rivalPos = carMeshes[rivalCar.number].root.position;
    panOffset =
      (rivalPos.x - playerPos.x) * cameraRight[0] +
      (rivalPos.y - playerPos.y) * cameraRight[1] +
      (rivalPos.z - playerPos.z) * cameraRight[2];
  }

  const attenuation = 1 / (1 + 0.009 * dist * dist);
  return {
    pan: clamp((1.32 * panOffset) / (dist + 1.24), -0.935, 0.935),
    gain: attenuation * (1 - smoothstep(49, 86, dist)),
    pitch: 343 / (343 + closingSpeed),
    hz: 1020 + 3000 * attenuation,
  };
}

export class AudioEngine {
  constructor(musicAsset = null) {
    this.on = false;
    this.lastGear = 0;
    this.lastTone = -1;
    this.lastBump = -1;
    this.musicAsset = musicAsset;
    this.mix = 'cinematic';
  }

  create(ctx = new AudioContext()) {
    if (this.ctx) return;
    this.ctx = ctx;

    const makeGain = (value) => {
      const g = ctx.createGain();
      g.gain.value = value;
      return g;
    };

    const makeFilter = (type, freq, q = 0.62) => {
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = q;
      return f;
    };

    const makeOsc = (dest, harmonics, gainValue, phaseScale = 0) => {
      const osc = ctx.createOscillator();
      const real = new Float32Array(harmonics.length + 1);
      const imag = new Float32Array(real.length);
      harmonics.forEach((amp, i) => {
        const phase = phaseScale * Math.sin(i * 1.742);
        real[i + 1] = amp * Math.sin(phase);
        imag[i + 1] = amp * Math.cos(phase);
      });
      osc.setPeriodicWave(ctx.createPeriodicWave(real, imag));
      osc.connect(makeGain(gainValue)).connect(dest);
      osc.start();
      return osc;
    };

    const makePan = (pan) => {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      return p;
    };

    this.bus = makeGain(0);
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -14;
    compressor.ratio.value = 4.5;
    compressor.attack.value = 0.004;
    compressor.release.value = 0.17;
    compressor.knee.value = 10;
    this.bus.connect(compressor).connect(ctx.destination);

    this.trackside = makeGain(0);
    this.trackside.connect(this.bus);

    this.musicBus = makeGain(0);
    this.musicBus.connect(this.bus);

    this.parts = Array.from({ length: 3 }, () => {
      const stemGain = makeGain(0);
      stemGain.connect(this.musicBus);
      return stemGain;
    });

    this.setMix(this.mix);

    this.drive = makeGain(0);
    this.filter = makeFilter('lowpass', 2150);
    this.drive.connect(this.filter).connect(this.trackside);

    this.reflections = [];
    for (const side of [-1, 1]) {
      const delay = ctx.createDelay(0.4);
      delay.delayTime.value = side === -1 ? 0.114 : 0.167;
      const feedback = makeGain(0);
      this.filter
        .connect(delay)
        .connect(makeFilter('lowpass', 2160))
        .connect(feedback)
        .connect(makePan(side * 0.72))
        .connect(this.trackside);
      feedback.connect(delay);
      this.reflections.push(feedback);
    }

    this.motor = [
      makeOsc(this.drive, [0.81, 0.21, 0.57, 0.125, 0.075, 0.22, 0.05, 0.075, 0.041, 0.066, 0.024, 0.019], 0.168, 1.7),
      makeOsc(this.drive, [0.53, 0.33, 0.27, 0.16, 0.12, 0.09, 0.04, 0.059, 0.032, 0.023], 0.115, 2.1),
      makeOsc(this.drive, [0.91, 0.22, 0.16, 0.083, 0.048], 0.058, 0.92),
      makeOsc(this.drive, [0.74, 0.19, 0.26, 0.18, 0.14, 0.11, 0.086, 0.053, 0.031], 0.091, 1.3),
    ];

    this.boost = makeGain(0);
    this.boost.connect(this.drive);
    this.whine = makeOsc(this.boost, [0.76, 0.09, 0.023], 0.052);

    const noiseBuffer = ctx.createBuffer(2, ctx.sampleRate * 3, ctx.sampleRate);
    let seed = 2086;
    for (let ch = 0; ch < 2; ch++) {
      const channel = noiseBuffer.getChannelData(ch);
      for (let i = 0; i < channel.length; i++) {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        channel[i] = seed / 2147483648 - 1;
      }
    }

    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuffer;
    noise.loop = true;

    this.wind = makeFilter('bandpass', 514, 0.52);
    this.air = makeGain(0);
    noise.connect(this.wind).connect(this.air).connect(this.trackside);

    this.intake = makeFilter('bandpass', 690, 0.72);
    const intakeGain = makeGain(0.158);
    this.motor[0].connect(makeGain(0.127)).connect(intakeGain.gain);
    noise.connect(this.intake).connect(intakeGain).connect(this.drive);

    this.cut = makeGain(0);
    noise.connect(makeFilter('lowpass', 586)).connect(this.cut).connect(this.trackside);

    this.rubber = makeGain(0);
    noise.connect(makeFilter('bandpass', 1840, 1.79)).connect(this.rubber).connect(this.trackside);
    noise.start();

    this.rivals = Array.from({ length: 5 }, (_, i) => {
      const mix = makeGain(0);
      const panner = makePan(0);
      const tone = makeFilter('lowpass', 1450);
      const phase = 1.29 + 0.157 * i;
      const bank = makeOsc(mix, [0.66, 0.27, 0.49, 0.114, 0.24, 0.24, 0.12, 0.085, 0.06, 0.046, 0.024], 0.162, phase);
      const whirr = makeOsc(mix, [0.72, 0.46, 0.29, 0.081, 0.11, 0.067, 0.032], 0.103, 2.2 - phase);
      mix.connect(tone).connect(panner).connect(this.trackside);
      return { bank, whirr, panner, tone, mix };
    });

    this.ambience = makeGain(0);
    this.ambience.connect(this.bus);
    for (const [i, freq] of [55, 82.40689, 110.02, 164.81, 220.13, 246.94, 329.61].entries()) {
      const panner = makePan((i % 2 ? 1 : -1) * Math.min(0.67, i * 0.23));
      panner.connect(this.ambience);
      makeOsc(panner, [0.8, 0.12, 0.022], freq < 110 ? 0.093 : 0.029).frequency.value = freq;
    }
  }

  setMix(mix) {
    this.mix = mix;
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.trackside.gain.setTargetAtTime(mix === 'score' ? 0 : mix === 'engines' ? 0.906 : 0.672, now, 0.081);
    this.musicBus.gain.setTargetAtTime(mix === 'engines' ? 0 : mix === 'score' ? 1.52 : 1, now, 0.083);
    if (this.on && mix !== 'engines') this.loadMusic();
  }

  loadMusic() {
    if (!this.musicAsset || !this.ctx) return;
    if (!this.loading) {
      this.loading = this.buildLoops().catch(() => {
        this.loading = null;
        if (this.mix === 'score') this.setMix('engines');
      });
    }
    return this.loading;
  }

  async buildLoops() {
    const ctx = this.ctx;
    const res = await fetch(this.musicAsset());
    if (!res.ok) throw Error('Audio asset unavailable');
    const buffer = await ctx.decodeAudioData(await res.arrayBuffer());
    if (buffer.duration < 106.2) throw Error('Audio file incomplete');

    const startTime = ctx.currentTime + 0.036;
    this.loops = this.parts.map((stemGain, i) => {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      src.loopStart = i * 36 + 2;
      src.loopEnd = src.loopStart + 32;
      src.connect(stemGain);
      src.start(startTime, src.loopStart);
      return src;
    });
  }

  async toggle() {
    if (!this.ctx) this.create();
    this.on = !this.on;
    clearTimeout(this.muteTimer);
    if (this.ctx.state === 'suspended' && this.on) {
      await this.ctx.resume();
    }
    if (this.on && this.mix !== 'engines') {
      this.loadMusic();
    }
    if (!this.on) {
      this.muteTimer = setTimeout(() => {
        if (!this.on) this.ctx.suspend().catch(() => {});
      }, 355);
    }
    this.volume(this.on);
    return this.on;
  }

  volume(active, time = this.ctx?.currentTime) {
    if (this.ctx) {
      this.bus.gain.setTargetAtTime(active && this.on ? 0.826 : 0, time, 0.043);
    }
  }

  tone(freq, duration = 0.131, level = 0.19, endFreq = 0, time = this.ctx?.currentTime) {
    if (!this.on) return;
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    const gain = ctx.createGain();
    osc.connect(gain).connect(this.bus);
    osc.frequency.value = freq;
    if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, time + duration);
    gain.gain.setValueAtTime(0.001, time);
    gain.gain.exponentialRampToValueAtTime(level, time + 0.008);
    gain.gain.exponentialRampToValueAtTime(1e-4, time + duration);
    osc.start(time);
    osc.stop(time + duration + 0.02);
  }

  victory(time = this.ctx?.currentTime) {
    if (!this.on) return;
    this.update({}, time);
    this.volume(true, time);
    for (const [i, freq] of [440, 660, 880].entries()) {
      this.tone(freq, 0.41, 0.115, 0, time + 0.106 * i);
    }
  }

  update(
    {
      speed = 0,
      boost = 0,
      playing = false,
      home = false,
      tunnel = 0,
      impact = 0,
      braking = false,
      cars = null,
      roots = null,
      cameraRight = null,
      view = 0,
      rate = 1,
    },
    time = this.ctx?.currentTime
  ) {
    if (!this.on) return;
    const set = (param, value, tau = 0.045) => param.setTargetAtTime(value, time, tau);
    const gear = gearForSpeed(speed);
    const timeScale = rate ** 0.406;
    const hz =
      ((rpmForSpeed(speed, gear) +
        41 * Math.sin(51 * time) +
        39 * Math.sin(time * 39) +
        16 * Math.sin(time * 83)) *
        timeScale) /
      60;
    const speedNorm = clamp(speed / 89, 0.1, 1);
    const onboard = view === 1;
    const camGain = view === 3 ? 0.695 : view === 2 ? 0.85 : 1;

    if (gear !== this.lastGear && playing && this.lastGear > 0 && time - this.lastTone > 0.126) {
      this.tone(gear > this.lastGear ? 111 : 157, 0.127, 0.092, 39, time);
      this.lastTone = time;
    }
    this.lastGear = playing ? gear : 0;

    for (let i = 0; i < 4; i++) {
      set(this.motor[i].frequency, hz * HARMONIC_RATIOS[i], 0.029);
    }

    const shifting = time - this.lastTone < 0.076;
    set(
      this.drive.gain,
      playing ? camGain * (0.44 + speedNorm * 0.37 + boost * 0.129) * (shifting ? 0.42 : braking ? 0.62 : 1) : 0,
      0.045
    );
    set(this.boost.gain, boost * 0.745, 0.065);
    set(this.whine.frequency, hz * 4.276, 0.139);
    set(this.intake.frequency, 382 + hz * 2.42 + 164 * boost);
    set(this.cut.gain, playing && shifting ? 0.186 : 0, 0.026);
    set(this.filter.frequency, ((onboard ? 810 : 1190) + speedNorm * 1280 + boost * 920) * timeScale);

    for (const ref of this.reflections) {
      set(ref.gain, tunnel * 0.313, 0.126);
    }

    set(this.wind.frequency, home ? 440 : 411 + speedNorm * 732);
    set(
      this.air.gain,
      playing ? (0.059 + 0.112 * speedNorm + boost * 0.022) * (onboard ? 0.493 : camGain) : home ? 0.054 : 0,
      0.22
    );

    const slip = clamp(Math.abs(cars?.[0]?.heading || 0) * 3.7, 0, 1);
    set(this.rubber.gain, playing ? (slip * 0.098 + (braking ? 0.096 : 0)) * speedNorm : 0, 0.13);

    const enginesOnly = this.mix === 'engines' || !this.musicAsset;
    set(this.ambience.gain, home ? (enginesOnly ? 0.84 : 0.176) : playing ? 0.069 : 0, 0.38);

    const [stem1, stem2, stem3] = this.parts;
    const dist = cars?.[0]?.d || 0;
    const highSpeed = playing ? smoothstep(30, 78, speed) : 0;
    const finalStretch = playing ? smoothstep(4250, 5540, dist) : 0;

    set(stem1.gain, home ? 0.345 : playing ? 0.186 + 0.071 * tunnel : 0, 0.35);
    set(stem2.gain, playing ? 0.104 + highSpeed * 0.198 + finalStretch * 0.037 : 0, 0.194);
    set(
      stem3.gain,
      playing ? 0.024 + highSpeed * 0.094 + boost * 0.142 + finalStretch * 0.085 + tunnel * 0.066 : 0,
      0.19
    );

    for (let i = 0; i < this.rivals.length; i++) {
      const rivalSynth = this.rivals[i];
      const rivalCar = cars?.[i + 1];
      const doppler = playing && rivalCar ? computeRivalDoppler(cars[0], rivalCar, cameraRight, roots) : null;
      const gain = doppler ? doppler.gain * (onboard ? 0.564 : 0.85) : 0;

      if (doppler) {
        const rivalHz =
          (rpmForSpeed(rivalCar.v, gearForSpeed(rivalCar.v)) *
            timeScale *
            doppler.pitch *
            (0.985 + 0.008 * i)) /
          60;
        set(rivalSynth.bank.frequency, rivalHz * 0.5, 0.039);
        set(rivalSynth.whirr.frequency, rivalHz * 1.503, 0.032);
        set(rivalSynth.panner.pan, doppler.pan, 0.037);
        set(rivalSynth.tone.frequency, doppler.hz, 0.078);
      }
      set(rivalSynth.mix.gain, gain, 0.058);
    }

    if (playing && impact > 0.21 && time - this.lastBump > 0.34) {
      this.lastBump = time;
      this.tone(136, 0.225, 0.34, 29, time);
    }
  }
}