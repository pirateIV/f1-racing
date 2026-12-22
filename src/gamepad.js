import { clamp } from './track.js';

const $ = (id) => document.getElementById(id);

function shapeAxis(value, deadzone = 0.135) {
  if (!Number.isFinite(value) || Math.abs(value) <= deadzone) return 0;
  const t = clamp((Math.abs(value) - deadzone) / (1 - deadzone), 0, 1);
  return Math.sign(value) * t * (0.52 + 0.48 * t);
}

function readGamepad(pad, prevMask = 0) {
  let mask = 0;
  pad.buttons.slice(0, 17).forEach((btn, i) => {
    if (btn.pressed || btn.value > 0.33) mask |= 1 << i;
  });

  const held = (i) => Boolean(mask & (1 << i));
  const pressed = (i) => Boolean(mask & ~prevMask & (1 << i));
  const stickX = shapeAxis(pad.axes[0]);
  const steer = Number(held(15)) - Number(held(14)) || stickX;
  const look = shapeAxis(pad.axes[2], 0.19);
  const lift = shapeAxis(pad.axes[3], 0.19);

  return {
    mask,
    pressed,
    look,
    lift,
    steer,
    brake: held(6) || held(1),
    boost: held(7) || held(0),
    active: Boolean(mask) || Boolean(steer || look || lift),
  };
}

function navigateUi(container, padState) {
  const controls = [...container.querySelectorAll('select,input[type=range],button')].filter(
    (el) => !el.disabled && el.getClientRects().length
  );
  if (!controls.length) return;

  const focused = document.activeElement;
  const idx = controls.indexOf(focused);
  const vert = Number(padState.pressed(13)) - Number(padState.pressed(12));
  const horiz = Number(padState.pressed(15)) - Number(padState.pressed(14));

  if (!vert && horiz && idx >= 0) {
    if (focused.tagName === 'SELECT') {
      focused.selectedIndex = (focused.selectedIndex + focused.options.length + horiz) % focused.options.length;
      focused.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    if (focused.tagName === 'INPUT') {
      horiz > 0 ? focused.stepUp() : focused.stepDown();
      focused.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
  }

  const step = vert || horiz;
  if (step || idx < 0) {
    const fallback = container.id === 'photo' ? $('focal') : $('resume');
    const target = idx < 0 ? fallback : controls[(idx + step + controls.length) % controls.length];
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'nearest' });
  } else if (padState.pressed(0) && focused.tagName === 'BUTTON') {
    focused.click();
  }
}

export class GamepadManager {
  constructor(state, photo, toast, redraw) {
    this.state = state;
    this.photo = photo;
    this.toast = toast;
    this.redraw = redraw;
    this.drive = null;
    this.index = null;
    this.mask = 0;
    this.nextScan = 0;
    this.orbiting = false;
    this.enabled = true;

    window.addEventListener('gamepadconnected', () => (this.nextScan = 0));
    window.addEventListener('gamepaddisconnected', (e) => {
      if (this.index === e.gamepad.index) this.release(true);
    });
    window.addEventListener('blur', () => this.release(false));

    const onKeyboardOrPointer = () => {
      if (this.using) this.release(false);
    };
    window.addEventListener('keydown', onKeyboardOrPointer, { capture: true });
    window.addEventListener('pointerdown', onKeyboardOrPointer, { capture: true });
  }

  release(disconnected) {
    const wasUsing = this.using;
    this.using = false;
    this.drive = null;
    this.index = null;
    this.nextScan = 0;
    if (disconnected) this.mask = 0;
    if (this.orbiting) {
      this.state.orbit.active = false;
      this.redraw();
    }
    this.orbiting = false;
    document.body.classList.remove('controller');

    if (
      disconnected &&
      wasUsing &&
      this.state.mode === 'race' &&
      !this.state.paused &&
      !this.state.curtain &&
      !this.state.race?.finished
    ) {
      $('pause').click();
    }
  }

  activate(pad) {
    this.using = true;
    const labels = /playstation|dualshock|dualsense|054c/i.test(pad.id || '')
      ? ['×', '○', '□', '△', 'L2', 'R2']
      : ['A', 'B', 'X', 'Y', 'LT', 'RT'];
    this.label = labels;
    document.body.classList.add('controller');

    const guidePrompts = ['Left stick', labels[5], labels[4], 'Right stick'];
    document.querySelectorAll('.guideRow').forEach((row, i) => (row.dataset.pad = guidePrompts[i]));
    document.querySelectorAll('[data-pad-key]').forEach((el) => (el.textContent = labels[Number(el.dataset.padKey)]));

    if (this.state.mode === 'home' && !$('film').open) {
      this.toast(`${labels[0]}   Start race   ·   ${labels[2]}   Trailer   ·   D-pad   Scenes`, 3100);
    }
  }

  poll(now, dt) {
    if (!this.enabled || now < this.nextScan || !navigator.getGamepads || document.hidden || !document.hasFocus()) {
      return;
    }

    let pads;
    try {
      pads = navigator.getGamepads();
    } catch {
      this.enabled = false;
      this.release(false);
      return;
    }

    const isStandard = (p) => p && p.connected !== false && p.mapping === 'standard';
    let pad = this.index != null ? pads[this.index] : null;
    if (!isStandard(pad)) {
      if (this.index != null) this.release(true);
      pad = Array.from(pads).find(isStandard);
      if (!pad) {
        this.nextScan = now + 600;
        return;
      }
    }

    this.index = pad.index;
    const input = readGamepad(pad, this.mask);
    this.mask = input.mask;

    const state = this.state;
    if (state.curtain) {
      this.drive = null;
      this.orbiting = false;
      return;
    }
    if (!input.active && !this.using) return;
    if (!this.using) this.activate(pad);

    this.drive = input;
    if (state.paused || state.mode === 'home') this.orbiting = false;

    const pressed = input.pressed;
    const stepDir = Number(pressed(15) || pressed(5)) - Number(pressed(14) || pressed(4));

    if ($('film').open) {
      const video = $('movie');
      if (pressed(1) || pressed(9)) $('filmClose').click();
      else if (pressed(0)) video.paused ? video.play().catch(() => {}) : video.pause();
      else if (stepDir && video.duration) video.currentTime = clamp(video.currentTime + stepDir * 5, 0, video.duration);
      return;
    }

    if (this.photo.active) {
      const photo = this.photo;
      if (pressed(1) || pressed(3) || pressed(9)) {
        photo.leave();
        return;
      }
      if (pressed(2)) {
        photo.reset();
        return;
      }
      if (input.look || input.lift) {
        photo.lens.yaw -= input.look * dt * 2.08;
        photo.lens.pitch = clamp(photo.lens.pitch - input.lift * dt * 1.19, -0.041, 1.43);
        photo.invalidate();
      }
      navigateUi($('photo'), input);
      return;
    }

    if ($('menu').open) {
      const complete = $('menu').classList.contains('complete');
      if (pressed(1)) $(complete ? 'exit' : 'resume').click();
      else if (pressed(9)) $('resume').click();
      else if (!complete && pressed(3)) $('takePhoto').click();
      else navigateUi($('menu'), input);
      return;
    }

    if (!state.ready) return;

    if (state.mode === 'home') {
      if (pressed(0) || pressed(9)) $('start').click();
      else if (pressed(2)) $('trailer').click();
      else if (stepDir) $(stepDir > 0 ? 'next' : 'previous').click();
      return;
    }

    if (pressed(9) || (state.mode === 'replay' && pressed(1))) {
      $('pause').click();
      return;
    }
    if (pressed(3)) {
      $(state.mode === 'race' ? 'takePhoto' : 'replayPhoto').click();
      return;
    }
    if (pressed(2)) $('camera').click();

    if (state.mode === 'replay') {
      if (input.active) this.redraw(true);
      if (pressed(0)) $('replayToggle').click();
      if (pressed(5)) $('rate').click();
      if (pressed(14) || pressed(15)) {
        const tl = $('timeline');
        tl.value = state.replayTime + (pressed(15) ? 5 : -5);
        tl.dispatchEvent(new Event('input'));
        tl.dispatchEvent(new Event('change'));
      }
    }

    if (input.look || input.lift) {
      if (!this.orbiting) {
        state.orbit.yaw = 0;
        state.orbit.pitch = 0.26;
      }
      this.orbiting = true;
      state.orbit.active = true;
      const alpha = 1 - Math.exp(-12 * dt);
      state.orbit.yaw += (-input.look * Math.PI - state.orbit.yaw) * alpha;
      state.orbit.pitch += (clamp(0.26 - input.lift * 0.84, 0.017, 1.1) - state.orbit.pitch) * alpha;
      this.redraw();
    } else if (this.orbiting) {
      const alpha = 1 - Math.exp(-16 * dt);
      state.orbit.yaw *= 1 - alpha;
      state.orbit.pitch += (0.26 - state.orbit.pitch) * alpha;
      if (Math.abs(state.orbit.yaw) + Math.abs(0.26 - state.orbit.pitch) < 0.024) {
        state.orbit.active = false;
        this.orbiting = false;
      }
      this.redraw();
    }
  }
}