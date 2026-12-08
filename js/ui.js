export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const hooks = {};
let currentModal = null;
let fitQueued = false;

export function registerScreen(name, hook) {
  hooks[name] = hook || {};
}

export function showScreen(name) {
  const prev = document.body.dataset.screen;
  if (prev && hooks[prev]?.onHide) {
    try { hooks[prev].onHide(); } catch (e) { console.error(e); }
  }
  $$('.screen').forEach((el) => el.classList.toggle('active', el.id === 'screen-' + name));
  document.body.dataset.screen = name;
  const tip = $('.rotate-tip');
  if (tip) tip.textContent = name === 'rating' ? '↻ 评分页竖过来看更清楚' : '↻ 手机横过来，画面更完整';
  fitStages();
  requestAnimationFrame(() => {
    try { hooks[name]?.onShow?.(); } catch (e) { console.error(e); }
  });
}

export function fitStages() {
  if (fitQueued) return;
  fitQueued = true;
  requestAnimationFrame(() => {
    fitQueued = false;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    $$('.stage').forEach((stage) => {
      const w = Number(stage.dataset.w) || stage.offsetWidth;
      const h = Number(stage.dataset.h) || stage.offsetHeight;
      if (!w || !h) return;

      const narrowPortrait = vw <= 820 && vh > vw;
      if (stage.classList.contains('opening-stage') && narrowPortrait) {
        // 竖屏手机上让 Mio 铺满高度，左右裁掉棋盘格背景（背景是连续的，看不出来）。
        const scale = Math.min(vh / h, 1.6);
        stage.style.left = '50%';
        stage.style.top = '50%';
        stage.style.transform = `translate(-50%, -50%) scale(${scale})`;
      } else if (stage.classList.contains('rating-stage') && narrowPortrait) {
        // On phones, crop the rating page's decorative side margins and scale
        // the actual UI content (roughly x 320..1300) to fill the screen width.
        const CONTENT_W = 980;
        const CONTENT_CENTER = 810;
        const scale = Math.min(vw / CONTENT_W, vh / h, 1.35);
        const dx = (w / 2 - CONTENT_CENTER) * scale;
        stage.style.left = (vw / 2 + dx) + 'px';
        stage.style.top = '50%';
        stage.style.transform = `translate(-50%, -50%) scale(${scale})`;
      } else {
        const scale = Math.min(vw / w, vh / h, 1.35);
        stage.style.left = '50%';
        stage.style.top = '50%';
        stage.style.transform = `translate(-50%, -50%) scale(${scale})`;
      }
    });
  });
}

window.addEventListener('resize', fitStages);
window.addEventListener('orientationchange', () => setTimeout(fitStages, 250));

/* ---------- toasts ---------- */

const toastTimers = new WeakMap();

export function toast(el, text, ms = 2200) {
  if (!el) return;
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimers.get(el));
  toastTimers.set(el, setTimeout(() => el.classList.remove('show'), ms));
}

/* ---------- file picking ---------- */

export function pickImage({ capture = false } = {}) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    if (capture) input.capture = 'environment';
    input.style.display = 'none';

    let settled = false;
    const finish = (file) => {
      if (settled) return;
      settled = true;
      input.remove();
      window.removeEventListener('focus', onFocus);
      resolve(file || null);
    };

    input.addEventListener('change', () => finish(input.files && input.files[0]));
    document.body.appendChild(input);
    input.click();

    const onFocus = () => {
      setTimeout(() => {
        if (document.body.contains(input)) finish(null);
      }, 1500);
    };
    window.addEventListener('focus', onFocus);
  });
}

/* ---------- modal ---------- */

export function openModal({ title, body, onClose, focusSelector } = {}) {
  closeModal(true);
  const root = $('#modal-root');
  root.innerHTML = '';
  root.classList.add('open');

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';

  const panel = document.createElement('div');
  panel.className = 'modal-panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');

  const head = document.createElement('div');
  head.className = 'modal-head';
  const h = document.createElement('h2');
  h.className = 'modal-title';
  h.textContent = title || '';
  const closeBtn = document.createElement('button');
  closeBtn.className = 'modal-close';
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', '关闭');
  closeBtn.innerHTML = '<img src="assets/icons/close.png" alt="">';
  head.append(h, closeBtn);

  const bodyEl = document.createElement('div');
  bodyEl.className = 'modal-body';
  if (body instanceof Node) bodyEl.appendChild(body);

  panel.append(head, bodyEl);
  overlay.appendChild(panel);
  root.appendChild(overlay);

  const modal = { overlay, panel, resolvedClose: false };
  const close = () => closeModal();
  currentModal = modal;

  const esc = (e) => {
    if (e.key === 'Escape') close();
  };
  document.addEventListener('keydown', esc);

  closeBtn.addEventListener('click', close);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });

  modal.cleanup = () => {
    document.removeEventListener('keydown', esc);
    root.classList.remove('open');
    root.innerHTML = '';
    if (onClose) onClose();
    currentModal = null;
  };

  requestAnimationFrame(() => {
    const target = focusSelector ? panel.querySelector(focusSelector) : null;
    (target || bodyEl.querySelector('input, button, textarea') || closeBtn).focus?.();
  });

  return { panel, body: bodyEl, close };
}

export function closeModal(silent = false) {
  if (!currentModal) return;
  const modal = currentModal;
  currentModal = null;
  if (modal.cleanup) modal.cleanup();
  if (silent) {
    // cleanup already called onClose; nothing else
  }
}

export function confirmModal(message, { okLabel = '确定', cancelLabel = '取消' } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      resolve(v);
      closeModal();
    };

    const body = document.createElement('div');
    const p = document.createElement('p');
    p.textContent = message;
    p.style.margin = '0 0 4px';
    const row = document.createElement('div');
    row.className = 'btn-row';
    const cancel = document.createElement('button');
    cancel.className = 'btn';
    cancel.type = 'button';
    cancel.textContent = cancelLabel;
    const ok = document.createElement('button');
    ok.className = 'btn pink';
    ok.type = 'button';
    ok.textContent = okLabel;
    row.append(cancel, ok);
    body.append(p, row);

    const { close } = openModal({
      title: '确认一下',
      body,
      onClose: () => {
        if (!settled) {
          settled = true;
          resolve(false);
        }
      },
    });

    cancel.addEventListener('click', () => done(false));
    ok.addEventListener('click', () => done(true));
    // clicking X/backdrop/Esc resolves false through onClose
    void close;
  });
}

/* ---------- downloads ---------- */

export function downloadJSON(obj, filename) {
  const blob = new Blob([JSON.stringify(obj)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

export function dateKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function formatCnDate(d = new Date()) {
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function shortDate(ts) {
  const d = new Date(Number(ts) || Date.now());
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}
