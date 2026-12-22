import { SECTORS, clamp, sectorIndex } from './track.js';
import {
  defaultFocalForAspect,
  findBestPhotoCamera,
  formatTime,
  renderRaceScene,
} from './race.js';

const $ = (id) => document.getElementById(id);
const F_STOPS = [1.4, 2, 2.8, 4, 5.6, 8, 11, 16];
const SHUTTER_SPEEDS = [30, 48, 80, 125, 250, 500, 1000, 2000];

export class PhotoMode {
  constructor(engine, canvas, onExit, notify) {
    this.engine = engine;
    this.canvas = canvas;
    this.exit = onExit;
    this.notify = notify;
    this.active = false;
    this.pointers = new Map();
    this.rafId = 0;

    $('closePhoto').onclick = () => this.leave();
    $('resetPhoto').onclick = () => this.reset();
    $('savePhoto').onclick = () => this.save();

    for (const input of document.querySelectorAll('.photoKnobs input')) {
      input.oninput = () => this.settings();
    }

    const onMove = (e) => {
      if (!this.active || !this.pointers.has(e.pointerId)) return;
      const prev = this.pointers.get(e.pointerId);
      if (this.pointers.size === 1) {
        this.lens.yaw -= ((e.clientX - prev.x) / innerWidth) * Math.PI * 2;
        this.lens.pitch = clamp(this.lens.pitch + ((e.clientY - prev.y) / innerHeight) * 1.62, -0.041, 1.43);
      }
      prev.x = e.clientX;
      prev.y = e.clientY;
      if (this.pointers.size === 2) {
        $('focal').value = (this.pinchFocal * this.gap()) / this.pinchGap;
        this.settings();
      } else {
        this.invalidate();
      }
    };

    canvas.addEventListener('pointerdown', (e) => {
      if (!this.active || e.button !== 0) return;
      canvas.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pointers.size === 2) {
        this.pinchGap = Math.max(1, this.gap());
        this.pinchFocal = this.lens.focal;
      }
    });
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('lostpointercapture', (e) => this.pointers.delete(e.pointerId));
    canvas.addEventListener(
      'wheel',
      (e) => {
        if (!this.active) return;
        e.preventDefault();
        $('focal').value = this.lens.focal - Math.sign(e.deltaY) * Math.max(1, Math.abs(e.deltaY) * 0.027);
        this.settings();
      },
      { passive: false }
    );
  }

  gap() {
    const [a, b] = this.pointers.values();
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  open(race, intro = 0, outro = 0) {
    this.active = true;
    this.engine.still = true;
    this.race = race;
    this.intro = intro;
    this.outro = outro;
    this.pointers.clear();

    document.body.classList.add('photographing');
    $('photo').hidden = false;
    const sector = SECTORS[sectorIndex(Math.max(0, race.cars[0].d))].name;
    $('photoStamp').textContent = `${sector}  /  ${formatTime(race.time)}`;

    this.reset();
    this.draw();
    $('closePhoto').focus({ preventScroll: true });
    $('closePhoto').blur();
  }

  reset() {
    this.lens = findBestPhotoCamera(this.race, this.intro, this.outro);
    $('focal').value = defaultFocalForAspect(innerWidth / Math.max(innerHeight, 1));
    $('fStop').value = 2;
    $('shutter').value = 2;
    $('ev').value = 0;
    this.settings();
  }

  settings() {
    const val = (id) => $(id).valueAsNumber;
    const syncKnob = (id, outputId, text) => {
      const el = $(id);
      el.style.setProperty('--level', ((el.valueAsNumber - el.min) / (el.max - el.min)) * 100 + '%');
      el.setAttribute('aria-valuetext', text);
      $(outputId).value = text;
    };

    const lens = this.lens;
    lens.focal = val('focal');
    lens.fStop = F_STOPS[val('fStop')];
    lens.shutter = SHUTTER_SPEEDS[val('shutter')];
    lens.exposure = val('ev');

    syncKnob('focal', 'lensText', `${lens.focal} mm`);
    syncKnob('fStop', 'fStopText', `ƒ/${lens.fStop}`);
    syncKnob('shutter', 'shutterText', `1/${lens.shutter}`);
    syncKnob('ev', 'evText', (lens.exposure > 0 ? '+' : '') + lens.exposure.toFixed(1));
    this.invalidate();
  }

  invalidate() {
    if (!this.rafId) {
      this.rafId = requestAnimationFrame(() => {
        this.rafId = 0;
        if (this.active) this.draw();
      });
    }
  }

  key(e) {
    const code = e.code;
    if (code === 'Escape' || code === 'KeyV') {
      e.preventDefault();
      if (!e.repeat) this.leave();
      return;
    }
    if (code === 'KeyR') {
      this.reset();
      return;
    }
    if (!(e.target instanceof HTMLInputElement)) {
      if (code === 'ArrowLeft' || code === 'ArrowRight') {
        this.lens.yaw += (code === 'ArrowLeft' ? 1 : -1) * 0.074;
      } else if (code === 'ArrowUp' || code === 'ArrowDown') {
        this.lens.pitch = clamp(this.lens.pitch + (code === 'ArrowUp' ? 1 : -1) * 0.041, -0.041, 1.43);
      } else {
        return;
      }
      e.preventDefault();
      this.invalidate();
    }
  }

  draw() {
    renderRaceScene(this.engine, this.race, 0, this.lens, this.intro, this.outro);
  }

  save() {
    const engine = this.engine;
    const canvas = this.canvas;
    const { w, h, scale } = engine;
    const prevSamples = engine.hdr.samples;
    const vw = innerWidth;
    const vh = innerHeight;
    const isTouch = matchMedia('(hover:none)').matches;
    const maxDim = Math.min(isTouch ? 2160 : 3840, engine.renderer.capabilities.maxTextureSize);
    const hiScale = Math.min(maxDim / Math.max(vw, vh), Math.sqrt((isTouch ? 321e4 : 83e5) / (vw * vh)));
    const filename = `APEX-${formatTime(this.race.time).replace(/[:.]/g, '-')}.png`;
    const btn = $('savePhoto');
    btn.disabled = true;

    const downloadBlob = (blob) => {
      btn.disabled = false;
      if (!blob) {
        this.notify('Image unavailable. Try again at a smaller size.');
        return;
      }
      const link = document.createElement('a');
      const url = URL.createObjectURL(blob);
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 45000);
    };

    try {
      engine.size(vw, vh, hiScale, isTouch ? 0 : 2);
      this.draw();
      canvas.toBlob(downloadBlob, 'image/png');
      const flash = $('flash');
      flash.classList.remove('expose');
      flash.offsetWidth;
      flash.classList.add('expose');
    } catch {
      downloadBlob(null);
    } finally {
      engine.size(w, h, scale, prevSamples);
      this.draw();
    }
  }

  leave() {
    if (!this.active) return;
    this.active = false;
    this.pointers.clear();
    if ($('photo').contains(document.activeElement)) document.activeElement.blur();
    this.engine.still = false;

    const pu = this.engine.post.uniforms;
    pu.exposure.value = 0.71;
    pu.lens.value.set(50, 0);
    pu.grain.value = 0.023;

    document.body.classList.remove('photographing');
    $('photo').hidden = true;
    this.race = null;
    this.exit();
  }
}