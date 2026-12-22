
// import './game.js';

import './style.css';
import { AudioEngine } from './audio.js';
import { Engine, assetUrl } from './engine.js';
import { GamepadManager } from './gamepad.js';
import { PhotoMode } from './photo.js';
import {
    CAMERA_NAMES,
    FINISH_DESPAWN_D,
    FINISH_DURATION,
    FIXED_DT,
    INTRO_DURATION,
    PLAYER_COLORS,
    Race,
    formatTime,
    gearForSpeed,
    progressForCar,
    renderFinishScene,
    renderRaceScene,
    smoothDampFactor,
} from './race.js';
import {
    SECTORS,
    TRACK_LENGTH,
    clamp,
    sampleTrack,
    sectorIndex,
    trackSvgPath,
    tunnelFactor,
} from './track.js';

const $ = (id) => document.getElementById(id);
const setText = (el, text) => {
    if (el.textContent !== String(text)) el.textContent = text;
};
const setElText = (id, text) => setText($(id), text);

const params = new URLSearchParams(location.search);
const isMovieMode = params.has('movie');
const isTestMode = isMovieMode || params.has('test');
const prefersReducedMotion = matchMedia('(prefers-reduced-motion:reduce)');
const isTouchOrSmall = () => matchMedia('(hover:none),(max-width:740px)').matches;

const HERO_SCENES = ['Golden Gate', 'Financial District', 'Presidio Tunnel'];
const pressedKeys = new Set();
const touchKeys = new Map();

const audio = new AudioEngine(() => assetUrl('slipstream.mp3'));
const canvas = $('track');
const engine = new Engine();
const body = document.body;

const loadPref = (key, fallback) => {
    try {
        return localStorage.getItem(`apex.${key}`) || fallback;
    } catch {
        return fallback;
    }
};
const savePref = (key, value) => {
    try {
        localStorage.setItem(`apex.${key}`, value);
    } catch { }
};

const state = {
    mode: 'home',
    ready: false,
    paused: false,
    pending: false,
    shot: 0,
    heroTime: 0,
    pointerX: 0,
    pointerY: 0,
    px: 0,
    py: 0,
    intro: 0,
    outro: 0,
    race: null,
    rate: 1,
    view: 0,
    scrubbing: false,
    replayTime: 0,
    acc: 0,
    quality: loadPref('graphics', 'auto'),
    orbit: { active: false, yaw: 0, pitch: 0.26, radius: 6.4 },
    toast: 0,
    sceneTime: 0,
    curtain: false,
};

const orbit = state.orbit;
const menuDialog = $('menu');
const filmDialog = $('film');
const photoMode = new PhotoMode(engine, canvas, onPhotoExit, notify);
const gamepad = new GamepadManager(state, photoMode, notify, (showHud) => {
    dirty = true;
    if (showHud) showReplayControls();
});

let wasMenuOpenBeforePhoto = false;
let dragPointer = null;
let dirty = true;
let lastFrameTime = performance.now();
let lastHeroRender = 0;
let lastCountLabel = '';
let lastAdaptTime = 0;
let renderScale = 1;
let frameTimes = [];
let resizeRaf = 0;
let toastTimer = 0;
let replayHideAt = 0;

function setCleanHud(hidden) {
    if (body.classList.contains('clean') !== hidden) {
        body.classList.toggle('clean', hidden);
    }
}

function showReplayControls() {
    replayHideAt = performance.now() + 3300;
    setCleanHud(false);
}

function onReplayPointerMove() {
    if (state.mode === 'replay' && !photoMode.active) showReplayControls();
}

addEventListener('pointermove', onReplayPointerMove, { passive: true });
addEventListener('pointerdown', showReplayControls, { capture: true, passive: true });
addEventListener('focusin', showReplayControls);

const SVG_NS = 'http://www.w3.org/2000/svg';
const svgRoutePath = trackSvgPath();
for (const id of ['route', 'completed', 'routeShadow']) {
    $(id).setAttribute('d', svgRoutePath);
}
const routeLength = $('completed').getTotalLength();
$('completed').style.strokeDasharray = routeLength;

const mapDots = PLAYER_COLORS.map((color, i) => {
    const dot = document.createElementNS(SVG_NS, 'circle');
    dot.setAttribute('fill', i ? color : '#fff');
    dot.setAttribute('r', i ? '43' : '72');
    $('dots').prepend(dot);
    return dot;
});

for (const [idx, name] of CAMERA_NAMES.entries()) {
    $('viewSelect').add(new Option(name, idx));
}
$('quality').value = state.quality;

const savedMix = loadPref('mix', 'cinematic');
if (['score', 'cinematic', 'engines'].includes(savedMix)) {
    audio.setMix(savedMix);
}

function setMode(mode) {
    body.dataset.mode = mode;
    state.mode = mode;
    body.classList.remove('finishing');
    showReplayControls();
    body.classList.toggle('watching', mode === 'replay');
    setElText('lap', mode === 'replay' ? 'Replay' : 'Lap 1 / 1');
    setText(document.querySelector('.leaderboard .micro'), mode === 'replay' ? 'APX-07' : 'Position');
    $('pause').setAttribute('aria-label', mode === 'replay' ? 'Replay menu' : 'Pause race');
    $('pause').title = mode === 'replay' ? 'Replay menu (P)' : 'Pause (P)';
    $('pause').querySelector('use').setAttribute('href', mode === 'replay' ? '#close' : '#ico-pause');
    frameTimes = [];
    clearInputs();
}

function clearInputs() {
    pressedKeys.clear();
    touchKeys.clear();
    orbit.active = false;
    dragPointer = null;
    dirty = true;
    document.querySelectorAll('[data-key]').forEach((el) => el.classList.remove('down'));
}

function notify(msg, duration = 1700) {
    clearTimeout(toastTimer);
    setElText('status', msg);
    $('status').classList.add('visible');
    toastTimer = setTimeout(() => $('status').classList.remove('visible'), duration);
}

function targetPixelScale() {
    const isHome = state.mode === 'home';
    const eco = state.quality === 'eco';
    const high = state.quality === 'high';
    const budget = eco ? 112e4 : high ? (isTouchOrSmall() ? 24e5 : 468e4) : isTouchOrSmall() ? 157e4 : isHome ? 321e4 : 272e4;
    const maxDpr = eco ? 1 : Math.max(devicePixelRatio || 1, high ? 1.65 : isHome ? 1.53 : 1.23);
    return Math.min(maxDpr, 2.1, Math.sqrt(budget / Math.max(1, innerWidth * innerHeight)));
}

function updateViewport() {
    if (!state.ready) return;
    dirty = true;
    const eco = state.quality === 'eco';
    renderScale = isTestMode ? 1 : targetPixelScale();
    engine.size(innerWidth, innerHeight, renderScale, isMovieMode ? 4 : eco ? 0 : isTouchOrSmall() ? 2 : 4);
    engine.uniforms.uReflect.value = eco ? 0 : 1;

    if (photoMode.active) {
        photoMode.draw();
    } else if (state.mode === 'home') {
        engine.hero(state.heroTime, state.shot, state.px, state.py);
    } else if (state.paused && state.race) {
        if (menuDialog.open && menuDialog.classList.contains('complete')) {
            renderFinishScene(engine, state.race, FINISH_DURATION);
        } else {
            const frameRace = state.mode === 'replay' ? state.race.tape.read(state.replayTime) : state.race;
            renderRaceScene(engine, frameRace, state.view, orbit, state.intro);
        }
    }
}

function adaptQuality(dt, now) {
    if (isTestMode || state.quality !== 'auto' || state.paused || state.mode === 'home' || document.hidden || dt > 0.18 || dt < 0.003) {
        return;
    }
    if (frameTimes.length < 82) {
        frameTimes.push(dt);
        return;
    }
    const sorted = frameTimes.sort((a, b) => a - b);
    const median = sorted[41];
    const p90 = sorted[73];
    frameTimes = [];
    if (now - lastAdaptTime < 2350) return;

    const ceiling = targetPixelScale();
    const factor = median > 0.026 || p90 > 0.039 ? 0.83 : median < 0.0187 && p90 < 0.023 ? 1.09 : 1;
    const nextScale = clamp(renderScale * factor, Math.min(0.655, ceiling), ceiling);
    if (Math.abs(nextScale - renderScale) > 0.036) {
        renderScale = nextScale;
        engine.size(innerWidth, innerHeight, renderScale);
        lastAdaptTime = now;
    }
    if (renderScale <= 0.71 && median > 0.031) engine.uniforms.uReflect.value = 0;
    if (renderScale > 0.94 && median < 0.021) engine.uniforms.uReflect.value = 1;
}

function curtainTransition(fn) {
    if (state.curtain) return;
    const curtain = $('curtain');
    state.curtain = true;
    curtain.style.opacity = 1;
    setTimeout(
        () => {
            fn();
            requestAnimationFrame(() =>
                requestAnimationFrame(() => {
                    curtain.style.opacity = 0;
                    state.curtain = false;
                    lastFrameTime = performance.now();
                })
            );
        },
        prefersReducedMotion.matches ? 0 : 284
    );
}

function cycleHomeShot(delta) {
    if (state.mode !== 'home' || filmDialog.open || state.curtain) return;
    curtainTransition(() => {
        state.shot = (state.shot + delta + HERO_SCENES.length) % HERO_SCENES.length;
        state.heroTime = 0;
        setElText('sceneName', HERO_SCENES[state.shot]);
        setElText('sceneNumber', `0${state.shot + 1}`);
        if (state.ready) engine.hero(0, state.shot, state.px, state.py);
    });
}

function goHome() {
    if (filmDialog.open) closeTrailer();
    if (state.mode === 'home') return;
    if (menuDialog.open) menuDialog.close();
    curtainTransition(() => {
        state.paused = false;
        state.race = null;
        state.heroTime = 0;
        state.pending = false;
        setMode('home');
        updateViewport();
        audio.volume(true);
        audio.update({ home: true });
        $('start').focus({ preventScroll: true });
        $('start').blur();
    });
}

function startRace() {
    if (!state.ready) {
        if (body.classList.contains('unavailable')) openTrailer();
        else {
            state.pending = true;
            showLoadingLabel();
        }
        return;
    }
    if (filmDialog.open || state.curtain) return;
    if (menuDialog.open) menuDialog.close();

    curtainTransition(() => {
        state.race = new Race();
        state.paused = false;
        state.acc = 0;
        state.intro = INTRO_DURATION;
        state.outro = 0;
        state.view = 0;
        state.replayTime = 0;
        lastCountLabel = '';
        state.pending = false;
        setMode('race');
        updateViewport();

        $('viewSelect').value = '0';
        $('status').classList.remove('visible');
        if (gamepad.using) {
            notify(`Left stick to steer  ·  ${gamepad.label[5]} to boost`, 2750);
        } else if (isTouchOrSmall()) {
            notify('Auto throttle on  ·  Tap ⚡ to boost', 3250);
        }

        audio.volume(true);
        renderRaceScene(engine, state.race, state.view, orbit, state.intro);
        updateHud(state.race);
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
}

function openPhotoMode() {
    if (
        !state.race ||
        photoMode.active ||
        state.curtain ||
        !state.ready ||
        filmDialog.open ||
        (state.mode === 'race' && state.race.finished) ||
        (menuDialog.open && menuDialog.classList.contains('complete'))
    ) {
        return;
    }
    showReplayControls();
    wasMenuOpenBeforePhoto = menuDialog.open;
    if (wasMenuOpenBeforePhoto) menuDialog.close();
    state.paused = true;
    clearInputs();
    audio.volume(false);
    $('status').classList.remove('visible');

    const isReplay = state.mode === 'replay';
    const raceFrame = isReplay ? state.race.tape.read(state.replayTime) : state.race;
    photoMode.open(raceFrame, isReplay ? 0 : state.intro, isReplay ? 0 : state.outro);
}

function onPhotoExit() {
    lastFrameTime = performance.now();
    clearInputs();
    updateViewport();
    state.paused = false;
    if (wasMenuOpenBeforePhoto || document.hidden) {
        if (state.mode === 'replay') setReplayPlaying(false);
        else openMenu(false);
    } else {
        audio.volume(state.mode !== 'replay' || !state.frozen);
    }
}

function openMenu(finished = false) {
    if (state.mode === 'home' || menuDialog.open || filmDialog.open) return;
    showReplayControls();
    state.paused = true;
    clearInputs();
    audio.volume(false);

    const race = state.race;
    menuDialog.classList.toggle('complete', finished);
    setElText('menuEyebrow', finished ? 'San Francisco  /  Race result' : 'San Francisco 2086');
    setElText('menuTitle', finished ? (race.position === 1 ? 'Victory' : `P${race.position} finish`) : 'Race paused');

    if (finished) {
        body.classList.add('finishing');
        $('status').classList.remove('visible');
        if (state.ready) renderFinishScene(engine, race, FINISH_DURATION);
        const best = Math.min(+loadPref('best', Infinity) || Infinity, race.time);
        savePref('best', best);
        setElText('resultTime', formatTime(race.time));
        setElText('record', formatTime(best));
        setElText('passes', race.overtakes);
    }

    setText($('resume').querySelector('span'), finished ? 'Watch replay' : 'Resume');
    $('resume').querySelector('use').setAttribute('href', finished ? '#play' : '#arrow');
    $('viewSelect').value = String(state.view);
    menuDialog.showModal();
    if (gamepad.using) $('resume').focus({ preventScroll: true });
    if (finished && race.position === 1 && state.mode === 'race') audio.victory();
}

function resumeFromMenu() {
    if (!menuDialog.open || !state.ready) return;
    const startReplay = menuDialog.classList.contains('complete');
    menuDialog.close();
    if (menuDialog.contains(document.activeElement)) document.activeElement.blur();
    state.paused = false;
    audio.volume(true);
    lastFrameTime = performance.now();

    if (startReplay) {
        setMode('replay');
        state.rate = 1;
        state.outro = 0;
        state.view = 4;
        state.replayTime = 0;
        state.scrubbing = false;
        $('timeline').max = Math.ceil(state.race.time * 100) / 100;
        setElText('duration', formatTime(state.race.time, 0));
        setElText('rate', '1×');
        setReplayPlaying(true);
        notify(gamepad.using ? 'Director  ·  Right stick to orbit' : 'Director  ·  Drag to orbit');
    }
}

function togglePause() {
    if (state.mode !== 'home') openMenu(state.race.finished);
}

function setReplayPlaying(playing) {
    state.frozen = !playing;
    dirty = true;
    showReplayControls();
    $('replayToggle').querySelector('use').setAttribute('href', playing ? '#ico-pause' : '#play');
    $('replayToggle').setAttribute('aria-label', `${playing ? 'Pause' : 'Play'} replay`);
    audio.volume(playing && !state.scrubbing && !state.paused);
}

function setCameraView(index) {
    state.view = Number(index);
    $('viewSelect').value = String(state.view);
    orbit.active = false;
    dirty = true;
    if (state.paused) updateViewport();
    notify(CAMERA_NAMES[state.view]);
}

function updateHud(race) {
    const player = race.cars[0];
    const sec = sectorIndex(Math.max(0, player.d));
    setElText('elapsed', formatTime(race.time));
    setElText('pos', race.position);
    setElText('speed', Math.round(player.v * 3.6));
    setElText('gear', gearForSpeed(player.v));
    setElText('sectorName', SECTORS[sec].name);

    const boosting = player.boost > 0.26 && race.cooldown <= 0;
    body.classList.toggle('boosting', boosting);
    setElText('power', `${Math.ceil(race.energy - 1e-6)}%`);
    setElText('boostStatus', boosting ? 'Boost active' : race.cooldown > 0 ? 'Charging' : race.draft ? 'Slipstream' : 'Boost');

    document.querySelector('.charge i').style.transform = `scaleX(${race.energy / 100})`;
    document.querySelector('#progress i').style.transform = `scaleX(${progressForCar(player)})`;
    $('completed').style.strokeDashoffset = routeLength * (1 - clamp(player.d / TRACK_LENGTH, 0, 1));

    for (let i = 0; i < 6; i++) {
        mapDots[i].style.display = race.cars[i].d >= FINISH_DESPAWN_D ? 'none' : '';
        const { p } = engine.cars[i].f;
        mapDots[i].setAttribute('cx', p.x);
        mapDots[i].setAttribute('cy', p.z);
    }
    document.querySelector('.tips').style.opacity = race.time < 6 ? 1 : 0;
}

function updateCountdown() {
    const label =
        state.intro > 3 ? '' : state.intro > 0 ? String(Math.ceil(state.intro)) : state.race.time < 0.98 ? 'GO' : '';
    if (label !== lastCountLabel) {
        lastCountLabel = label;
        $('count').classList.remove('animate');
        setElText('count', label);
        $('count').offsetWidth;
        if (label) {
            $('count').classList.add('animate');
            audio.tone(label === 'GO' ? 1046 : 523, label === 'GO' ? 0.349 : 0.147);
        }
    }
}

function readPlayerInput() {
    const active = (code) => pressedKeys.has(code) || Array.from(touchKeys.values()).includes(code);
    const pad = gamepad.drive;
    return {
        steer: Number(active('KeyD') || active('ArrowRight')) - Number(active('KeyA') || active('ArrowLeft')) || pad?.steer || 0,
        brake: active('KeyS') || active('ArrowDown') || Boolean(pad?.brake),
        boost: active('KeyW') || active('ArrowUp') || active('Space') || Boolean(pad?.boost),
    };
}

function updateAudio(race, braking = false, rate = state.mode === 'replay' ? state.rate : 1) {
    if (!audio.on || state.paused) return;
    const player = race.cars[0];
    audio.update({
        speed: player.v,
        boost: player.boost,
        playing: true,
        tunnel: tunnelFactor(player.d),
        impact: race.impact,
        cars: race.cars,
        roots: engine.cars,
        cameraRight: engine.camera.matrixWorld.elements,
        braking,
        view: orbit.active ? 0 : state.view,
        rate,
    });
}

function stepFrame(dt) {
    let race = state.race;
    let braking = false;

    if (state.mode === 'race') {
        if (state.intro > 0) {
            state.intro = Math.max(0, state.intro - dt);
        } else if (race.finished) {
            if (!state.outro) {
                body.classList.add('finishing');
                $('status').classList.remove('visible');
                clearInputs();
            }
            state.outro += dt;
            if (state.outro >= FINISH_DURATION || prefersReducedMotion.matches) {
                openMenu(true);
                return;
            }
            const { replay, rate } = renderFinishScene(engine, race, state.outro);
            updateAudio(replay, false, Math.max(0.145, rate));
            return;
        } else {
            state.acc += dt;
            const input = readPlayerInput();
            braking = input.brake;
            while (state.acc >= FIXED_DT && !race.finished) {
                race.tick(input);
                state.acc -= FIXED_DT;
            }
        }
        updateCountdown();
        renderRaceScene(engine, race, state.view, orbit, state.intro);
        updateHud(race);
    } else {
        if (!state.frozen && !state.scrubbing) state.replayTime += dt * state.rate;
        if (state.replayTime > race.time) {
            state.replayTime = race.time;
            setReplayPlaying(false);
        }
        dirty = false;
        const snap = race.tape.read(state.replayTime);
        renderRaceScene(engine, snap, state.view, orbit);
        $('timeline').value = String(state.replayTime);
        setElText('replayTime', formatTime(state.replayTime, 0));
        race = snap;
    }

    if (state.mode !== 'replay' || (!state.frozen && !state.scrubbing)) {
        updateAudio(race, braking);
    }
}

function loop(now) {
    requestAnimationFrame(loop);
    const dt = Math.min((now - lastFrameTime) / 1000, 0.125);
    lastFrameTime = now;
    gamepad.poll(now, Math.max(0, dt));

    if (document.hidden || state.paused || filmDialog.open || state.curtain || !state.ready) return;

    if (state.mode === 'home') {
        if (prefersReducedMotion.matches || now - lastHeroRender < 1000 / 32) return;
        const step = Math.min(0.075, (now - lastHeroRender) / 1000);
        state.heroTime += step;
        state.px += smoothDampFactor(step) * (state.pointerX - state.px);
        state.py += smoothDampFactor(step) * (state.pointerY - state.py);
        engine.hero(state.heroTime, state.shot, state.px, state.py);
        audio.update({ home: true });
    } else {
        if (
            state.mode === 'replay' &&
            now > replayHideAt &&
            !state.frozen &&
            !state.scrubbing &&
            !dragPointer &&
            !document.activeElement?.matches('button:focus-visible, input:focus-visible, a:focus-visible')
        ) {
            setCleanHud(true);
        }
        if (state.mode === 'replay' && (state.frozen || state.scrubbing)) {
            if (!dirty) return;
        } else {
            adaptQuality(dt, now);
        }
        stepFrame(Math.max(0, dt));
    }
    lastHeroRender = now;
}

function toggleSound() {
    audio
        .toggle()
        .then((on) => {
            $('sound').setAttribute('aria-pressed', String(on));
            $('mix').value = on ? audio.mix : 'off';
            setText(document.querySelector('.soundLabel'), `Sound ${on ? 'on' : 'off'}`);
            if (on) {
                if (state.paused || filmDialog.open || document.hidden || (state.mode === 'replay' && (state.frozen || state.scrubbing))) {
                    audio.volume(false);
                } else if (state.mode === 'home') {
                    audio.update({ home: true });
                } else {
                    updateAudio(state.mode === 'replay' ? state.race.tape.read(state.replayTime) : state.race);
                }
            }
        })
        .catch(() => notify('Audio unavailable'));
}

async function toggleFullscreen() {
    if ($('fullscreen').hidden) return;
    try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else if (document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen();
        else if (document.webkitFullscreenElement) document.webkitExitFullscreen();
        else document.documentElement.webkitRequestFullscreen();
    } catch {
        $('fullscreen').hidden = true;
        notify('Full screen is unavailable in this window');
    }
}

function openTrailer() {
    if (filmDialog.open) return;
    state.pending = false;
    audio.volume(false);
    const video = $('movie');
    if (!video.getAttribute('src')) video.src = assetUrl('APEX.mp4');
    filmDialog.showModal();
    video.currentTime = 0;
    video.play().catch(() => { });
}

function closeTrailer() {
    $('movie').pause();
    filmDialog.close();
    audio.volume(true);
    lastFrameTime = performance.now();
}

const onClick = (id, fn) => {
    $(id).addEventListener('click', (e) => {
        if (e.detail > 0) e.currentTarget.blur();
        fn(e);
    });
};

onClick('start', startRace);
onClick('trailer', openTrailer);
onClick('filmClose', closeTrailer);
onClick('previous', () => cycleHomeShot(-1));
onClick('next', () => cycleHomeShot(1));
onClick('sound', toggleSound);
onClick('fullscreen', toggleFullscreen);
onClick('camera', () => setCameraView((state.view + 1) % CAMERA_NAMES.length));
onClick('pause', togglePause);
onClick('exit', goHome);
onClick('again', startRace);
onClick('resume', resumeFromMenu);
onClick('takePhoto', openPhotoMode);
onClick('replayPhoto', openPhotoMode);
onClick('replayToggle', () => {
    if (state.replayTime >= state.race.time - 0.005) state.replayTime = 0;
    setReplayPlaying(state.frozen);
});
onClick('rate', () => {
    state.rate = state.rate === 1 ? 0.5 : state.rate === 0.5 ? 0.25 : 1;
    setElText('rate', `${state.rate}×`);
});

$('timeline').oninput = (e) => {
    state.replayTime = Math.min(state.race.time, Number(e.target.value));
    dirty = true;
    if (!state.scrubbing) {
        state.scrubbing = true;
        audio.volume(false);
    }
};

function endScrub() {
    if (!state.scrubbing) return;
    showReplayControls();
    state.scrubbing = false;
    dirty = true;
    audio.volume(!state.frozen && !state.paused && !document.hidden);
}

$('timeline').onchange = endScrub;
$('timeline').onpointercancel = endScrub;
$('timeline').onblur = endScrub;
$('viewSelect').onchange = (e) => setCameraView(e.target.value);
$('quality').onchange = (e) => {
    state.quality = e.target.value;
    savePref('graphics', state.quality);
    updateViewport();
};
$('mix').onchange = (e) => {
    const mix = e.target.value;
    if (mix !== 'off') {
        audio.setMix(mix);
        savePref('mix', mix);
    }
    if (audio.on !== (mix !== 'off')) toggleSound();
};

document.querySelector('.brand').onclick = (e) => {
    e.preventDefault();
    if (state.mode !== 'home') goHome();
    else if (state.shot) cycleHomeShot(-state.shot);
};
filmDialog.oncancel = (e) => {
    e.preventDefault();
    closeTrailer();
};
menuDialog.oncancel = (e) => {
    e.preventDefault();
    menuDialog.classList.contains('complete') ? goHome() : resumeFromMenu();
};

function syncFullscreenIcon() {
    const isFull = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
    $('fullscreen').setAttribute('aria-label', isFull ? 'Exit full screen' : 'Enter full screen');
    $('fullscreen').title = isFull ? 'Exit full screen (F)' : 'Enter full screen (F)';
    $('fullscreen').querySelector('use').setAttribute('href', isFull ? '#reduce' : '#full');
}

document.addEventListener('fullscreenchange', syncFullscreenIcon);
document.addEventListener('webkitfullscreenchange', syncFullscreenIcon);
if (!document.documentElement.requestFullscreen && !document.documentElement.webkitRequestFullscreen) {
    $('fullscreen').hidden = true;
}

addEventListener('keydown', (e) => {
    if (e.metaKey || e.altKey || e.ctrlKey || filmDialog.open) return;
    if (photoMode.active) {
        photoMode.key(e);
        return;
    }

    const code = e.code;
    if (!menuDialog.open && state.mode !== 'home' && code === 'KeyH') {
        e.preventDefault();
        if (e.repeat) return;
        if (body.classList.contains('clean')) showReplayControls();
        else {
            setCleanHud(true);
            if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        }
        return;
    }

    code === 'Tab' ? showReplayControls() : onReplayPointerMove();
    if (code === 'KeyV' && !e.repeat && state.mode !== 'home') {
        e.preventDefault();
        openPhotoMode();
        return;
    }
    if (menuDialog.open) {
        if (!e.repeat && code === 'KeyP' && !state.race.finished) resumeFromMenu();
        return;
    }
    if (state.mode === 'race' && state.race.finished && !['KeyP', 'Escape', 'KeyM', 'KeyF'].includes(code)) return;
    if (state.mode === 'replay' && e.target === $('timeline') && code.startsWith('Arrow')) return;
    if (
        e.target instanceof HTMLButtonElement &&
        ['Space', 'Enter'].includes(code) &&
        e.target.matches(':focus-visible') &&
        e.target.getClientRects().length
    ) {
        return;
    }

    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(code)) e.preventDefault();
    if (e.repeat) return;

    pressedKeys.add(code);
    if (code === 'KeyM') toggleSound();
    if (code === 'KeyF') toggleFullscreen();
    if (state.mode === 'home') {
        if (code === 'ArrowLeft' || code === 'ArrowRight') cycleHomeShot(code === 'ArrowRight' ? 1 : -1);
        if (code === 'Enter' || code === 'Space') startRace();
    } else {
        if (code === 'KeyC') setCameraView((state.view + 1) % CAMERA_NAMES.length);
        if (code === 'KeyP' || code === 'Escape') {
            e.preventDefault();
            togglePause();
        }
        if (code === 'Space' && state.mode === 'replay') $('replayToggle').click();
    }
});

addEventListener('keyup', (e) => pressedKeys.delete(e.code));

for (const btn of document.querySelectorAll('[data-key]')) {
    btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        btn.setPointerCapture(e.pointerId);
        touchKeys.set(e.pointerId, btn.dataset.key);
        btn.classList.add('down');
    });
    btn.addEventListener('lostpointercapture', (e) => {
        touchKeys.delete(e.pointerId);
        btn.classList.remove('down');
    });
    btn.oncontextmenu = (e) => e.preventDefault();
}

canvas.addEventListener('pointerdown', (e) => {
    if (photoMode.active || e.button !== 0 || state.mode === 'home') return;
    canvas.setPointerCapture(e.pointerId);
    dragPointer = { id: e.pointerId, x: e.clientX, y: e.clientY };
    orbit.yaw = 0;
    orbit.pitch = 0.26;
});
canvas.addEventListener('lostpointercapture', () => {
    orbit.active = false;
    dragPointer = null;
    dirty = true;
});

addEventListener('pointermove', (e) => {
    state.pointerX = (e.clientX * 2) / innerWidth - 1;
    state.pointerY = (e.clientY * 2) / innerHeight - 1;
    if (photoMode.active || !dragPointer || e.pointerId !== dragPointer.id) return;
    const dx = (e.clientX - dragPointer.x) / innerWidth;
    const dy = (e.clientY - dragPointer.y) / innerHeight;
    if (Math.abs(dx) + Math.abs(dy) > 0.012) orbit.active = true;
    dirty = true;
    orbit.yaw = -dx * 6.28;
    orbit.pitch = clamp(0.26 + dy * 1.32, 0.017, 1.12);
});

canvas.addEventListener('wheel', (e) => {
    if (orbit.active) {
        orbit.radius = clamp(orbit.radius + e.deltaY * 0.011, 4.31, 8.1);
        dirty = true;
    }
});

addEventListener('resize', () => {
    cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(updateViewport);
});
addEventListener('blur', clearInputs);

document.addEventListener('visibilitychange', () => {
    lastFrameTime = performance.now();
    if (document.hidden) {
        audio.volume(false);
        if (filmDialog.open) $('movie').pause();
        if (state.mode === 'race' && !state.paused && !state.race.finished) togglePause();
        if (state.mode === 'replay') setReplayPlaying(false);
    } else if (!state.paused && !filmDialog.open) {
        audio.volume(state.mode !== 'replay' || !state.frozen);
    }
});

function showLoadingLabel() {
    if (state.pending) $('start').firstChild.textContent = 'Loading… ';
}

function onContextLost(e) {
    e.preventDefault();
    state.ready = false;
    for (const target of [engine.hdr, engine.reflection, engine.bloomX, engine.bloomY]) target.dispose();
    if (photoMode.active) photoMode.leave();
    if (state.mode === 'race' && state.race) openMenu(state.race.finished);
    if (state.mode === 'replay') setReplayPlaying(false);
    audio.volume(false);
    body.classList.add('boot');
    for (const id of ['resume', 'again', 'takePhoto']) $(id).disabled = true;
}

function onContextRestored() {
    state.ready = true;
    for (const id of ['resume', 'again', 'takePhoto']) $(id).disabled = false;
    body.classList.remove('boot');
    $('start').firstChild.textContent = 'Start race';
    updateViewport();
    lastFrameTime = performance.now();
    if (state.pending) startRace();
    else if (state.mode === 'home' && !filmDialog.open && !document.hidden) audio.volume(true);
}

body.classList.add('boot');
try {
    await engine.init(canvas, isMovieMode);
    canvas.addEventListener('webglcontextlost', onContextLost);
    canvas.addEventListener('webglcontextrestored', onContextRestored);
    state.ready = true;
    updateViewport();

    if (isTestMode) {
        window.apex = engine;
        window.lab = {
            state,
            engine,
            photo: photoMode,
            openPhoto: openPhotoMode,
            Race,
            drawRace: renderRaceScene,
            drawFinish: renderFinishScene,
            finishDuration: FINISH_DURATION,
            raceFrame: stepFrame,
            display: updateHud,
            loop,
            start: startRace,
            home: goHome,
            menu: openMenu,
            setMode,
            camera: setCameraView,
            frame: sampleTrack,
            sound: audio,
        };
    }

    body.classList.remove('boot');
    $('start').firstChild.textContent = 'Start race';
    if (state.pending) startRace();
    lastFrameTime = performance.now();
    if (!isTestMode) requestAnimationFrame(loop);
} catch (err) {
    console.error(err);
    state.ready = false;
    body.classList.remove('boot');
    body.classList.add('unavailable');
    $('fallback').hidden = false;
    $('start').style.display = 'none';
    document.querySelector('.shots').style.display = 'none';
    $('trailer').classList.add('primary');
}