import { $ } from './ui.js';

const STORAGE_KEY = 'mio-volume';
const DEFAULT_VOLUME = 30;

let audio = null;
let btn = null;
let icon = null;
let panel = null;
let scrim = null;
let range = null;
let valueEl = null;
let volume = DEFAULT_VOLUME;

// iOS Safari 不允许直接改 <audio>.volume，所以统一用 Web Audio 的 GainNode
// 控制音量；音量条才能真正生效。
let audioCtx = null;
let gainNode = null;
let sourceNode = null;

function readVolume() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw == null) return DEFAULT_VOLUME;
    const n = Number(raw);
    if (!Number.isFinite(n)) return DEFAULT_VOLUME;
    return Math.max(0, Math.min(100, Math.round(n)));
  } catch (err) {
    return DEFAULT_VOLUME;
  }
}

function saveVolume() {
  try { localStorage.setItem(STORAGE_KEY, String(volume)); } catch (err) { /* ignore */ }
}

function applyGain() {
  if (gainNode && audioCtx) {
    const target = volume / 100;
    const now = audioCtx.currentTime;
    try {
      gainNode.gain.cancelScheduledValues(now);
      gainNode.gain.setTargetAtTime(target, now, 0.04);
    } catch (err) {
      gainNode.gain.value = target;
    }
  } else if (audio) {
    audio.volume = volume / 100;
  }
}

function render() {
  applyGain();
  if (range) range.value = String(volume);
  if (valueEl) valueEl.textContent = String(volume);
  if (icon) icon.src = volume > 0 ? 'assets/icons/sound-on.png' : 'assets/icons/sound-off.png';
  if (btn) {
    btn.setAttribute('aria-label', volume > 0 ? `音乐音量 ${volume}` : '音乐已静音');
    btn.title = volume > 0 ? `音乐音量 ${volume} / 100` : '打开音乐';
  }
}

function ensureAudioGraph() {
  if (audioCtx || !audio) return;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  try {
    audioCtx = new AC();
    sourceNode = audioCtx.createMediaElementSource(audio);
    gainNode = audioCtx.createGain();
    gainNode.gain.value = volume / 100;
    sourceNode.connect(gainNode).connect(audioCtx.destination);
    audio.volume = 1;
  } catch (err) {
    console.warn('音量控制初始化失败，使用系统音量', err);
    audioCtx = null;
    gainNode = null;
    sourceNode = null;
  }
}

async function resumeContext() {
  ensureAudioGraph();
  if (audioCtx && audioCtx.state !== 'running') {
    try { await audioCtx.resume(); } catch (err) { /* needs a gesture */ }
  }
}

function tryPlay() {
  if (!audio || volume <= 0) return;
  resumeContext().then(() => {
    const p = audio.play();
    if (p && p.catch) p.catch(() => {});
  });
}

function setVolume(next, { play = true } = {}) {
  volume = Math.max(0, Math.min(100, Math.round(next)));
  saveVolume();
  render();
  if (volume <= 0) {
    if (audio) audio.pause();
  } else if (play) {
    tryPlay();
  }
}

function openPanel(open) {
  if (!panel || !btn) return;
  panel.hidden = !open;
  if (scrim) scrim.hidden = !open;
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
}

export function initAudio() {
  audio = $('#bgm');
  if (!audio) return;

  btn = $('#sound-btn');
  icon = $('#sound-icon');
  panel = $('#sound-panel');
  scrim = $('#sound-scrim');
  range = $('#volume-range');
  valueEl = $('#volume-value');

  volume = readVolume();
  render();

  // 先尝试自动播放；iOS/Safari 会拦截，第一次触摸时再启动。
  tryPlay();

  const unlock = async () => {
    document.removeEventListener('pointerdown', unlock, true);
    await resumeContext();
    tryPlay();
  };
  document.addEventListener('pointerdown', unlock, true);

  if (btn) {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = panel.hidden;
      openPanel(willOpen);
      if (willOpen) {
        resumeContext();
        tryPlay();
      }
    });
  }

  if (scrim) {
    scrim.addEventListener('click', (e) => {
      e.stopPropagation();
      openPanel(false);
    });
  }

  if (panel) {
    panel.addEventListener('click', (e) => e.stopPropagation());
  }

  if (range) {
    const onInput = () => setVolume(Number(range.value), { play: false });
    range.addEventListener('input', onInput);
    range.addEventListener('change', () => {
      if (volume > 0) tryPlay();
    });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') tryPlay();
  });
}
