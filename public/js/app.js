import { PRESETS, PRESET_ORDER } from './presets.js';
import { FireplaceAudio } from './audio.js';
import { FireplaceRenderer } from './renderer.js';
import { AirPlayController } from './airplay.js';

const canvas = document.getElementById('fireplace-canvas');
const hudHeader = document.getElementById('hud-header');
const hudBottom = document.getElementById('hud-bottom');
const controlsDock = document.getElementById('controls-dock');
const presetSubtitle = document.getElementById('preset-subtitle');
const sparkHint = document.getElementById('spark-hint');
const presetButtons = Array.from(document.querySelectorAll('.preset-btn'));
const audioBtn = document.getElementById('btn-audio');
const audioLabel = document.getElementById('audio-label');
const volumeSlider = document.getElementById('volume-slider');
const airplayBtn = document.getElementById('btn-airplay');
const airplayVideo = document.getElementById('airplay-video');
const airplayPopover = document.getElementById('airplay-popover');
const airplayStatus = document.getElementById('airplay-status');
const airplayCloseBtn = document.getElementById('btn-airplay-close');
const tvFullscreenBtn = document.getElementById('btn-tv-fullscreen');
const fullscreenBtn = document.getElementById('btn-fullscreen');

const renderer = new FireplaceRenderer(canvas);
const audio = new FireplaceAudio();

let activePreset = 'cozy';
let hasTossedSparks = false;
let isDockHovered = false;
let isPopoverOpen = false;
let isStreamingToTV = false;
let hideTimer = null;
let lastFrameTime = performance.now();
let isDraggingFire = false;
let lastDragSparkAt = 0;

function updateSubtitle() {
  const preset = PRESETS[activePreset];
  if (!preset) return;
  const tvSuffix = isStreamingToTV ? ' · Playing on your TV' : '';
  presetSubtitle.textContent = `${preset.label} · ${preset.subtitle}${tvSuffix}`;
}

function setAirPlayPopoverOpen(open) {
  isPopoverOpen = open;
  airplayPopover.hidden = !open;
  airplayBtn.setAttribute('aria-expanded', String(open));
  if (open) {
    if (hideTimer) clearTimeout(hideTimer);
    hudHeader.classList.remove('hud-hidden');
    hudBottom.classList.remove('hud-hidden');
  } else {
    showHud();
  }
}

const airplay = new AirPlayController({
  video: airplayVideo,
  audio,
  mood: activePreset,
  onStateChange: ({ isStreamingToTV: streaming, failed, stuck, soundOn }) => {
    const changed = streaming !== isStreamingToTV;
    isStreamingToTV = streaming;
    airplayBtn.classList.toggle('is-active', streaming);
    airplayBtn.setAttribute('aria-pressed', String(streaming));
    airplayBtn.setAttribute('aria-label', streaming ? 'Streaming to TV via AirPlay' : 'AirPlay to TV');
    if (airplayStatus) {
      airplayStatus.textContent = failed
        ? 'The TV video could not be loaded. Check the connection and try again.'
        : stuck
          ? 'Your TV is connected but has not started the video. Pick it again, or use Screen Mirroring in Control Center.'
          : '';
      airplayStatus.hidden = !failed && !stuck;
    }
    updateSubtitle();
    updateAudioButton(soundOn);
    if (failed || stuck) {
      setAirPlayPopoverOpen(true);
    } else if (streaming && changed) {
      setAirPlayPopoverOpen(false);
    }
  },
});

window.__alpineHearthDebug = {
  getAudioMetrics: () => audio.getAudioMetrics(),
  getAirPlayDiagnostics: () => airplay.getDiagnostics(),
};

function showHud() {
  hudHeader.classList.remove('hud-hidden');
  hudBottom.classList.remove('hud-hidden');
  if (hideTimer) clearTimeout(hideTimer);
  if (!isDockHovered && !isPopoverOpen) {
    hideTimer = setTimeout(() => {
      if (!isDockHovered && !isPopoverOpen) {
        hudHeader.classList.add('hud-hidden');
        hudBottom.classList.add('hud-hidden');
      }
    }, 3500);
  }
}

function dismissSparkHint() {
  if (hasTossedSparks) return;
  hasTossedSparks = true;
  sparkHint.classList.add('is-dismissed');
}

function applyPreset(presetId) {
  const preset = PRESETS[presetId];
  if (!preset) return;
  activePreset = presetId;
  renderer.setPreset(presetId);
  airplay.setMood(presetId);

  updateSubtitle();
  for (const btn of presetButtons) {
    const isMatch = btn.dataset.preset === presetId;
    btn.classList.toggle('is-active', isMatch);
    btn.setAttribute('aria-pressed', String(isMatch));
  }
  showHud();
}

function updateAudioButton(isOn) {
  audioBtn.classList.toggle('is-active', isOn);
  audioBtn.setAttribute('aria-pressed', String(isOn));
  audioBtn.setAttribute('aria-label', isOn ? 'Mute hearth audio' : 'Enable hearth audio');
  audioLabel.textContent = isOn ? 'Mute' : 'Sound';
}

function updateFullscreenButton() {
  const isFull = Boolean(document.fullscreenElement);
  fullscreenBtn.classList.toggle('is-active', isFull);
  fullscreenBtn.setAttribute('aria-pressed', String(isFull));
  fullscreenBtn.setAttribute('aria-label', isFull ? 'Exit fullscreen' : 'Enter fullscreen');
}

async function handleToggleAudio() {
  if (airplay.hasSound) {
    updateAudioButton(airplay.toggleMuted());
    showHud();
    return;
  }
  const nowOn = await audio.toggle();
  updateAudioButton(nowOn);
  if (nowOn) {
    audio.setPresetParams(renderer.getPresetAudioParams());
  }
  showHud();
}

async function handleAirPlay() {
  if (isPopoverOpen) {
    setAirPlayPopoverOpen(false);
    return;
  }

  const result = await airplay.openPicker();
  if (result.mode === 'fallback') {
    setAirPlayPopoverOpen(true);
  } else {
    showHud();
  }
}

async function handleToggleFullscreen() {
  try {
    if (!document.fullscreenElement) {
      await document.documentElement.requestFullscreen();
    } else {
      await document.exitFullscreen();
    }
  } catch {
    // Fullscreen can be restricted in embedded preview contexts
  }
  updateFullscreenButton();
  showHud();
}

// Preset buttons
for (const btn of presetButtons) {
  btn.addEventListener('click', () => {
    applyPreset(btn.dataset.preset);
  });
}

// Audio & volume controls
audioBtn.addEventListener('click', handleToggleAudio);
volumeSlider.addEventListener('input', (e) => {
  audio.setVolume(e.target.value);
  airplay.setVolume(audio.volume);
  if (!airplay.hasSound && !audio.enabled && Number(e.target.value) > 0) {
    audio.enable().then((ok) => updateAudioButton(ok));
  }
  showHud();
});

// AirPlay & TV controls
airplayBtn.addEventListener('click', handleAirPlay);
airplayCloseBtn.addEventListener('click', () => setAirPlayPopoverOpen(false));
tvFullscreenBtn.addEventListener('click', async () => {
  setAirPlayPopoverOpen(false);
  await handleToggleFullscreen();
});

// Fullscreen control
fullscreenBtn.addEventListener('click', handleToggleFullscreen);
document.addEventListener('fullscreenchange', updateFullscreenButton);

// Dock hover pauses auto-hide
controlsDock.addEventListener('pointerenter', () => {
  isDockHovered = true;
  if (hideTimer) clearTimeout(hideTimer);
  hudHeader.classList.remove('hud-hidden');
  hudBottom.classList.remove('hud-hidden');
});
controlsDock.addEventListener('pointerleave', () => {
  isDockHovered = false;
  showHud();
});
controlsDock.addEventListener('focusin', () => {
  isDockHovered = true;
  if (hideTimer) clearTimeout(hideTimer);
});
controlsDock.addEventListener('focusout', () => {
  isDockHovered = false;
  showHud();
});

// Interactive spark tossing in the Malm firebox & gentle bounce on floating book/chair/balloon
canvas.addEventListener('pointerdown', (e) => {
  if (isPopoverOpen) {
    setAirPlayPopoverOpen(false);
  }
  showHud();
  if (renderer.tossSparks(e.clientX, e.clientY)) {
    isDraggingFire = true;
    lastDragSparkAt = performance.now();
    audio.triggerSparkBurst(1.0);
    dismissSparkHint();
  } else if (renderer.pokeFloatingProp(e.clientX, e.clientY)) {
    audio.triggerSparkBurst(0.35);
  }
});

window.addEventListener('pointermove', (e) => {
  showHud();
  const overInteractive =
    renderer.isPointInFirebox(e.clientX, e.clientY) ||
    Boolean(renderer.isPointOnFloatingProp(e.clientX, e.clientY));
  canvas.classList.toggle('firebox-hover', overInteractive);

  if (isDraggingFire && renderer.isPointInFirebox(e.clientX, e.clientY)) {
    const now = performance.now();
    if (now - lastDragSparkAt > 95) {
      lastDragSparkAt = now;
      renderer.tossSparks(e.clientX, e.clientY);
      audio.triggerSparkBurst(0.65);
    }
  }
});

window.addEventListener('pointerup', () => {
  isDraggingFire = false;
});

window.addEventListener('touchstart', showHud, { passive: true });
window.addEventListener('resize', () => renderer.resize());

// Keyboard shortcuts: 1-4 presets, M mute, A AirPlay, F fullscreen, Space toss sparks, Esc close TV guide
window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  showHud();

  if (e.key === 'Escape' && isPopoverOpen) {
    setAirPlayPopoverOpen(false);
    return;
  }

  if (e.key >= '1' && e.key <= '4') {
    const target = PRESET_ORDER[Number(e.key) - 1];
    if (target) applyPreset(target);
  } else if (e.key === 'm' || e.key === 'M') {
    handleToggleAudio();
  } else if (e.key === 'a' || e.key === 'A') {
    handleAirPlay();
  } else if (e.key === 'f' || e.key === 'F') {
    handleToggleFullscreen();
  } else if (e.code === 'Space') {
    e.preventDefault();
    renderer.stokeCenter();
    audio.triggerSparkBurst(1.1);
    dismissSparkHint();
  }
});

function animate(now) {
  const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) / 1000));
  lastFrameTime = now;

  renderer.step(dt);
  renderer.render();

  audio.setPresetParams(renderer.getPresetAudioParams());
  audio.update(dt, renderer.getStokeLevel());

  requestAnimationFrame(animate);
}

// Boot straight into the live fireplace scene
renderer
  .loadAssets()
  .catch((err) => console.error('Asset loading error:', err))
  .finally(() => {
    showHud();
    airplay.prepare();
    requestAnimationFrame((now) => {
      lastFrameTime = now;
      animate(now);
    });
  });

// Keep initial preset label synced
applyPreset(activePreset);
