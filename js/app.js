import {
  openDB, putEntry, getEntriesByDate, processImageFile,
  exportBackup, importBackup, uid, deleteEntry,
} from './db.js';
import {
  $, $$, registerScreen, showScreen, fitStages, toast, pickImage,
  openModal, closeModal, confirmModal, downloadJSON, dateKey, formatCnDate,
} from './ui.js';
import { initMapScreen } from './map.js';
import { initCalendar } from './calendar.js';
import { SWAY_META } from './sway-assets.js';
import { initAuth, isLoggedIn, logVisit, syncAll, queueSyncEntry, getSyncState, deleteEntryCloud, cancelSyncEntry } from './cloud.js';
import { initAccount, maybeMigrateGuestData } from './account.js';
import { initAudio } from './audio.js';
import { applyCrop, applyCropPosition, applyZoom } from './crop.js';
import { hasAMapKey, searchAMap } from './amap.js';

let viewDate = new Date();
let bookEntries = new Map();
let bookUrls = [];
let bookBusy = false;
let deletingPhoto = false;
let brokenPhotoNoticeShown = false;

let currentEntry = null;
let ratingUrls = [];
let ratingBusy = false;
let saveTimer = null;
let openingTimer = null;
let menuTipUsed = false;
let openingCanSkip = false;

/* =========================================================
   boot
   ========================================================= */

async function boot() {
  window.__appBooted = true;

  initAudio();

  // 先确定登录状态和对应账号的本地数据库，再挂界面、读数据。
  await initAuth();

  wireOpening();
  wireOrder();
  wireBook();
  wireRating();
  wireBackup();
  buildBookSway();
  initFlowers();
  initCalendar({
    getActiveDate: () => viewDate,
    openDate: (d) => {
      viewDate = new Date(d.getFullYear(), d.getMonth(), d.getDate());
      showScreen('book');
    },
  });
  initMapScreen();
  initAccount();

  registerScreen('opening', { onShow: startOpening });
  registerScreen('book', {
    onShow: () => {
      loadBook();
      maybeSyncOnBook();
    },
  });

  preload();
  fitStages();
  showScreen('opening');

  try {
    await openDB();
  } catch (err) {
    console.error(err);
    showDbError(err);
  }

  logVisit('opening');

  if (isLoggedIn()) {
    maybeMigrateGuestData()
      .then((migrated) => {
        if (migrated && migrated.imported) {
          toast($('#book-toast'), `把 ${migrated.imported} 条本机日记带进账号了`, 3600);
          loadBook();
        }
        return syncAll();
      })
      .then(handleSyncResult)
      .catch((err) => console.warn('启动同步失败', err));
  }

  window.addEventListener('mio-sync-done', (event) => {
    const res = event.detail;
    if (res && res.ok) loadBook();
  });
}

let lastBookSyncAt = 0;

function handleSyncResult(res) {
  if (!res) return;
  if (res.ok) {
    const parts = [];
    if (res.pushed) parts.push(`上传 ${res.pushed} 条`);
    if (res.pulled) parts.push(`下载 ${res.pulled} 条`);
    if (parts.length) {
      toast($('#book-toast'), `云端同步完成：${parts.join('，')}`, 3600);
      loadBook();
    }
  } else if (res.failed) {
    toast($('#book-toast'), '云端同步有部分失败，之后会自动重试', 4200);
  }
}

function maybeSyncOnBook() {
  if (!isLoggedIn()) return;
  const state = getSyncState();
  if (state.syncing) return;
  if (Date.now() - lastBookSyncAt < 30000) return;
  lastBookSyncAt = Date.now();
  syncAll().then(handleSyncResult).catch((err) => console.warn('书页同步失败', err));
}

function initFlowers() {
  const layer = $('#flower-layer');
  if (!layer) return;
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
  document.addEventListener('click', (e) => {
    if (reduce && reduce.matches) return;
    if (e.button != null && e.button !== 0) return;

    const count = 5 + Math.floor(Math.random() * 2);
    for (let i = 0; i < count; i++) {
      const flower = document.createElement('span');
      flower.className = 'flower';
      const size = 14 + Math.random() * 12;
      const rise = 70 + Math.random() * 60;
      const dx = (Math.random() * 2 - 1) * 18;
      const x = e.clientX + (Math.random() * 2 - 1) * 18;
      const y = e.clientY + (Math.random() * 2 - 1) * 14;
      flower.style.left = `${x}px`;
      flower.style.top = `${y}px`;
      flower.style.width = `${size}px`;
      flower.style.height = `${size}px`;
      flower.style.animationDelay = `${Math.random() * 70}ms`;
      flower.style.setProperty('--rise', `${rise}px`);
      flower.style.setProperty('--dx', `${dx}px`);
      flower.style.setProperty('--r0', `${-14 + Math.random() * 20}deg`);
      flower.style.setProperty('--r1', `${-8 + Math.random() * 34}deg`);
      layer.appendChild(flower);
      setTimeout(() => flower.remove(), 1100);
    }
  }, { passive: true });
}

function preload() {
  const urls = [
    'assets/sprites/mio-standing.png',
    'assets/img/02-order-bean.jpg',
    'assets/img/02-order-blink.png',
    'assets/img/05-book-sway.png',
    'assets/img/06-rating-interactive.png',
    'assets/sprites/walk-front.png',
    'assets/sprites/walk-right.png',
    'assets/sprites/walk-back.png',
    'assets/sprites/walk-left.png',
    ...SWAY_META.frames.flatMap((f) => [f.sprite, f.mask]),
    ...SWAY_META.decos.map((d) => d.sprite),
  ];
  for (const u of urls) {
    const img = new Image();
    img.src = u;
  }
}

/* =========================================================
   opening
   ========================================================= */

function wireOpening() {
  const screen = $('#screen-opening');

  const enter = () => {
    if (screen.classList.contains('arrived')) showScreen('order');
  };

  screen.addEventListener('click', enter);
  screen.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && screen.classList.contains('arrived')) {
      e.preventDefault();
      enter();
    }
  });
}

function startOpening() {
  const screen = $('#screen-opening');
  screen.classList.remove('arrived');
  clearTimeout(openingTimer);

  const walk = $('.opening-walk', screen);
  walk.style.animation = 'none';
  void walk.offsetWidth;
  walk.style.animation = '';

  if (openingCanSkip) {
    openingCanSkip = false;
    screen.classList.add('arrived');
    return;
  }

  openingTimer = setTimeout(() => screen.classList.add('arrived'), 2600);
}

/* =========================================================
   order
   ========================================================= */

function wireOrder() {
  const tip = $('#menu-tip');
  $('#menu-hit').addEventListener('click', () => {
    menuTipUsed = true;
    tip.classList.add('used');
    showScreen('book');
  });
  $('#order-back').addEventListener('click', () => {
    openingCanSkip = true;
    showScreen('opening');
  });
  registerScreen('order', {
    onShow: () => tip.classList.toggle('used', menuTipUsed),
  });
}

/* =========================================================
   book
   ========================================================= */

function wireBook() {
  $('#book-camera').addEventListener('click', () => addPhotoToBook({ capture: true }));
  $('#book-plus').addEventListener('click', () => addPhotoToBook({ capture: false }));
  $('#book-globe').addEventListener('click', () => showScreen('map'));
  $('#book-calendar').addEventListener('click', () => showScreen('calendar'));
  $('#book-back').addEventListener('click', () => showScreen('order'));

  $('#date-prev').addEventListener('click', () => shiftBookDate(-1));
  $('#date-next').addEventListener('click', () => shiftBookDate(1));
}

function buildBookSway() {
  const layer = $('#book-sway-layer');
  if (!layer) return;
  layer.innerHTML = '';

  for (const f of SWAY_META.frames) {
    const hang = document.createElement('div');
    hang.className = 'hang';
    hang.style.left = f.x + 'px';
    hang.style.top = f.y + 'px';

    const inner = document.createElement('div');
    inner.className = 'hang-inner';
    inner.style.width = f.w + 'px';
    inner.style.height = f.h + 'px';
    inner.style.transformOrigin = `${f.pivotX}px ${f.pivotY}px`;
    inner.style.animationDuration = f.dur + 's';
    inner.style.animationDelay = f.delay + 's';
    inner.style.setProperty('--amp', '1.2deg');

    const photo = document.createElement('div');
    photo.className = 'hang-photo';
    photo.dataset.slot = f.slot;
    photo.style.left = f.innerX + 'px';
    photo.style.top = f.innerY + 'px';
    photo.style.width = f.innerW + 'px';
    photo.style.height = f.innerH + 'px';
    photo.style.webkitMaskImage = `url("${f.mask}")`;
    photo.style.maskImage = `url("${f.mask}")`;

    const art = document.createElement('img');
    art.className = 'hang-art';
    art.src = f.sprite;
    art.alt = '';
    art.draggable = false;

    const hit = document.createElement('button');
    hit.type = 'button';
    hit.className = 'hang-hit';
    hit.dataset.slot = f.slot;
    hit.setAttribute('aria-label', `第 ${f.slot + 1} 个相框`);
    hit.style.left = f.innerX + 'px';
    hit.style.top = f.innerY + 'px';
    hit.style.width = f.innerW + 'px';
    hit.style.height = f.innerH + 'px';
    hit.addEventListener('click', () => {
      const entry = bookEntries.get(f.slot);
      if (entry) openRating(entry);
      else addPhotoToBook({ preferredSlot: f.slot });
    });

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'photo-del';
    del.dataset.slot = String(f.slot);
    del.setAttribute('aria-label', `删除第 ${f.slot + 1} 个相框里的照片`);
    del.innerHTML = '<img src="assets/icons/close.png" alt="">';
    del.style.left = `${f.innerX + f.innerW}px`;
    del.style.top = `${f.innerY}px`;
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      removeBookPhoto(f.slot);
    });

    inner.append(photo, art, del, hit);
    hang.append(inner);
    layer.append(hang);
  }

  for (const d of SWAY_META.decos) {
    const hang = document.createElement('div');
    hang.className = 'hang';
    hang.style.left = d.x + 'px';
    hang.style.top = d.y + 'px';

    const inner = document.createElement('div');
    inner.className = 'hang-inner';
    inner.style.width = d.w + 'px';
    inner.style.height = d.h + 'px';
    inner.style.transformOrigin = `${d.pivotX}px ${d.pivotY}px`;
    inner.style.animationDuration = d.dur + 's';
    inner.style.animationDelay = d.delay + 's';
    inner.style.setProperty('--amp', '1.8deg');

    const art = document.createElement('img');
    art.className = 'hang-art';
    art.src = d.sprite;
    art.alt = '';
    art.draggable = false;

    inner.append(art);
    hang.append(inner);
    layer.append(hang);
  }
}

function shiftBookDate(delta) {
  const next = new Date(viewDate.getFullYear(), viewDate.getMonth(), viewDate.getDate() + delta);
  if (dateKey(next) > dateKey(new Date())) return;
  viewDate = next;
  loadBook();
}

async function loadBook() {
  const key = dateKey(viewDate);
  $('#book-date').textContent = formatCnDate(viewDate);
  $('#date-next').disabled = key >= dateKey(new Date());
  try {
    const entries = await getEntriesByDate(key);
    entries.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    bookEntries = new Map();
    let broken = 0;
    for (const e of entries) {
      if (e.__brokenPhotos) broken += e.__brokenPhotos;
      if (Number.isInteger(e.slot) && e.slot >= 0 && e.slot < 3 && e.food) {
        bookEntries.set(e.slot, e);
      }
    }
    if (broken && !brokenPhotoNoticeShown) {
      brokenPhotoNoticeShown = true;
      toast($('#book-toast'), '有旧照片读不出来了，可以重新添加', 4000);
    }
    renderBook();
  } catch (err) {
    console.error(err);
    toast($('#book-toast'), '读取日记失败了');
  }
}

function renderBook() {
  const oldUrls = bookUrls;
  bookUrls = [];

  for (let slot = 0; slot < 3; slot++) {
    const wrap = $(`.hang-photo[data-slot="${slot}"]`);
    if (!wrap) continue;
    const entry = bookEntries.get(slot);
    const del = $(`.photo-del[data-slot="${slot}"]`);
    if (del) del.classList.toggle('show', !!(entry && entry.food));
    let zoom = wrap.querySelector('.photo-zoom');
    let img = zoom ? zoom.querySelector('img') : null;

    if (entry && entry.food) {
      if (!zoom) {
        zoom = document.createElement('div');
        zoom.className = 'photo-zoom';
        wrap.appendChild(zoom);
      }
      if (!img) {
        img = document.createElement('img');
        img.alt = '';
        img.addEventListener('load', () => wrap.classList.add('filled'));
        img.addEventListener('error', () => {
          wrap.classList.remove('filled');
          img.removeAttribute('src');
          if (!brokenPhotoNoticeShown) {
            brokenPhotoNoticeShown = true;
            toast($('#book-toast'), '有一张照片读不出来了，可以重新添加', 4000);
          }
        });
        zoom.appendChild(img);
      }
      wrap.classList.remove('filled');
      applyCropPosition(img, entry.foodCrop);
      applyZoom(zoom, entry.foodCrop);
      const url = URL.createObjectURL(entry.food);
      bookUrls.push(url);
      img.src = url;
    } else {
      if (zoom) zoom.remove();
      wrap.classList.remove('filled');
    }
  }

  // Deliberately keep old object URLs alive for this session. WebKit can log
  // "NotReadableError" if a blob URL is revoked while an <img> still decodes it.
  void oldUrls;
}

async function addPhotoToBook({ capture = false, preferredSlot = null } = {}) {
  if (bookBusy) return;
  if (bookEntries.size >= 3) {
    toast($('#book-toast'), '今天的三个相框都放满啦');
    return;
  }

  let file = await pickImage({ capture });
  if (!file) return;

  bookBusy = true;
  toast($('#book-toast'), '正在准备照片…', 4000);

  try {
    let blob = null;
    let crop = null;
    while (true) {
      blob = await processImageFile(file);
      crop = await openCropModal(blob);
      if (crop === 'replace') {
        const nextFile = await pickImage({ capture });
        if (!nextFile) {
          toast($('#book-toast'), '这次先不放了', 1600);
          return;
        }
        file = nextFile;
        toast($('#book-toast'), '正在准备照片…', 4000);
        continue;
      }
      if (!crop) {
        toast($('#book-toast'), '这次先不放了', 1600);
        return;
      }
      break;
    }
    let slot = preferredSlot;
    if (slot == null || bookEntries.has(slot)) {
      slot = [0, 1, 2].find((s) => !bookEntries.has(s));
    }
    if (slot == null) {
      toast($('#book-toast'), '今天的三个相框都放满啦');
      return;
    }

    const entry = {
      id: uid(),
      date: dateKey(viewDate),
      slot,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      food: blob,
      foodCrop: crop,
      rating: 0,
      review: '',
      memory: [],
      watching: null,
      place: null,
      photoDirty: true,
      foodPath: null,
      memoryPaths: [],
      watchingPath: null,
    };

    await putEntry(entry);
    queueSyncEntry(entry);
    bookEntries.set(slot, entry);
    renderBook();
    toast($('#book-toast'), '放好啦，点一下照片就能打分');
  } catch (err) {
    console.error(err);
    toast($('#book-toast'), err.message || '照片保存失败，换一张试试');
  } finally {
    bookBusy = false;
  }
}

async function deleteEntryEverywhere(entry) {
  cancelSyncEntry(entry.id);
  if (isLoggedIn()) await deleteEntryCloud(entry);
  await deleteEntry(entry.id);
}

async function removeBookPhoto(slot) {
  if (bookBusy || deletingPhoto) return;
  const entry = bookEntries.get(slot);
  if (!entry) return;

  const ok = await confirmModal(
    '删除这张照片和它的评分吗？删掉后可以重新选一张。',
    { okLabel: '删除', cancelLabel: '取消' }
  );
  if (!ok) return;

  deletingPhoto = true;
  try {
    try {
      await deleteEntryEverywhere(entry);
    } catch (err) {
      console.error(err);
      toast($('#book-toast'), '网络不好，暂时删不掉云端照片，等会儿再试', 3600);
      return;
    }

    bookEntries.delete(slot);
    renderBook();
    // 不在这里自动调文件选择器：iOS 在 await 之后可能不再允许弹出。
    // 留空相框，用户点一下就能重新选（那一下是直接手势，最稳）。
    toast($('#book-toast'), '删掉啦，点空相框重新选一张', 2600);
  } catch (err) {
    console.error(err);
    toast($('#book-toast'), '删除失败，稍后再试', 3000);
  } finally {
    deletingPhoto = false;
  }
}

async function deleteCurrentMeal() {
  if (!currentEntry || bookBusy || deletingPhoto) return;
  const entry = currentEntry;
  const slot = entry.slot;

  const ok = await confirmModal(
    '删除这顿饭和它的照片、评分吗？删掉后可以重新选一张。',
    { okLabel: '删除', cancelLabel: '取消' }
  );
  if (!ok) return;

  deletingPhoto = true;
  try {
    try {
      await deleteEntryEverywhere(entry);
    } catch (err) {
      console.error(err);
      toast($('#rating-toast'), '网络不好，暂时删不掉云端照片，等会儿再试', 3600);
      return;
    }

    bookEntries.delete(slot);
    currentEntry = null;
    renderBook();
    showScreen('book');
    toast($('#book-toast'), '删掉啦，点空相框重新选一张', 2600);
  } catch (err) {
    console.error(err);
    toast($('#rating-toast'), '删除失败，稍后再试', 3000);
  } finally {
    deletingPhoto = false;
  }
}

/* =========================================================
   rating
   ========================================================= */

function wireRating() {
  $$('.star-hit').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!currentEntry) return;
      const rating = Number(btn.dataset.star);
      currentEntry.rating = rating;
      updateStars(rating);
      scheduleSave();
    });
  });

  const input = $('#review-input');
  input.addEventListener('input', () => {
    if (!currentEntry) return;
    currentEntry.review = input.value.slice(0, 40);
    fitReviewFont(input);
    scheduleSave();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      input.blur();
      scheduleSave();
    }
  });

  $('#rating-done').addEventListener('click', async () => {
    await saveNow();
    showScreen('book');
  });

  $('#delete-meal').addEventListener('click', deleteCurrentMeal);

  $('#memory-add').addEventListener('click', addMemory);
  $('#watch-add').addEventListener('click', addWatching);
  $('#memory-view').addEventListener('click', () => openGallery('memory'));
  $('#watch-view').addEventListener('click', () => openGallery('watching'));
  $('#memory-note').addEventListener('click', () => openNoteModal('memory'));
  $('#watch-note').addEventListener('click', () => openNoteModal('watching'));
  $('#place-chip').addEventListener('click', openLocationModal);
}

function openRating(entry) {
  currentEntry = entry;
  clearTimeout(saveTimer);
  saveTimer = null;
  populateRating();
  showScreen('rating');
}

function populateRating() {
  const e = currentEntry;
  if (!e) return;

  updateStars(e.rating || 0);
  const reviewInput = $('#review-input');
  reviewInput.value = e.review || '';
  renderRatingMedia();
  requestAnimationFrame(() => fitReviewFont(reviewInput));
  updatePlaceChip();
  const t = $('#rating-toast');
  t.classList.remove('show');
}

function updateStars(rating) {
  $$('.star-hit').forEach((btn) => {
    const v = Number(btn.dataset.star);
    btn.classList.toggle('lit', v <= rating);
    btn.setAttribute('aria-pressed', v <= rating ? 'true' : 'false');
  });
}

function renderRatingMedia() {
  const oldUrls = ratingUrls;
  ratingUrls = [];

  if (currentEntry) {
    const photo = $('#rating-photo');
    photo.onload = () => { photo.style.display = ''; };
    photo.onerror = () => {
      photo.style.display = 'none';
      photo.removeAttribute('src');
    };

    if (currentEntry.food) {
      photo.style.display = '';
      applyCrop(photo, currentEntry.foodCrop);
      const url = URL.createObjectURL(currentEntry.food);
      ratingUrls.push(url);
      photo.src = url;
    } else {
      photo.removeAttribute('src');
      photo.style.display = 'none';
    }

    renderMediaChips();
  }

  // Kept alive on purpose; see renderBook().
  void oldUrls;
}

function clampPct(value) {
  return Math.max(0, Math.min(100, value));
}

function openCropModal(blob) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    let settled = false;

    const body = document.createElement('div');
    const frame = document.createElement('div');
    frame.className = 'crop-frame';

    const img = document.createElement('img');
    img.src = url;
    img.alt = '';
    img.draggable = false;

    let crop = { x: 50, y: 50, scale: 1 };
    applyCrop(img, crop);
    frame.appendChild(img);

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'crop-remove';
    removeBtn.setAttribute('aria-label', '删除这张照片，重新选');
    removeBtn.innerHTML = '<img src="assets/icons/close.png" alt="">';
    frame.appendChild(removeBtn);

    const hint = document.createElement('p');
    hint.className = 'crop-hint';
    hint.textContent = '拖动照片调整位置；双指捏合缩放，双指一起拖动可以平移（电脑用滚轮缩放）';

    const row = document.createElement('div');
    row.className = 'btn-row';
    const reset = document.createElement('button');
    reset.className = 'btn';
    reset.type = 'button';
    reset.textContent = '重置';
    const replace = document.createElement('button');
    replace.className = 'btn';
    replace.type = 'button';
    replace.textContent = '删除重选';
    const ok = document.createElement('button');
    ok.className = 'btn pink';
    ok.type = 'button';
    ok.textContent = '完成';
    row.append(reset, replace, ok);
    body.append(frame, hint, row);

    const modal = openModal({
      title: '调整照片位置',
      body,
      onClose: () => {
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        if (!settled) {
          settled = true;
          resolve(null);
        }
      },
    });

    const pointers = new Map();
    let gesture = null;
    let pinch = null;

    const update = () => applyCrop(img, crop);

    const startGesture = () => {
      if (pointers.size >= 2) {
        const pts = Array.from(pointers.values()).slice(0, 2);
        const dx = pts[0].x - pts[1].x;
        const dy = pts[0].y - pts[1].y;
        pinch = {
          dist: Math.max(1, Math.hypot(dx, dy)),
          midX: (pts[0].x + pts[1].x) / 2,
          midY: (pts[0].y + pts[1].y) / 2,
          scale: crop.scale,
          x: crop.x,
          y: crop.y,
        };
        gesture = null;
      } else {
        const p = Array.from(pointers.values())[0];
        gesture = p ? { x: p.x, y: p.y, cx: crop.x, cy: crop.y } : null;
        pinch = null;
      }
    };

    frame.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.crop-remove')) return;
      if (e.button != null && e.button !== 0) return;
      e.preventDefault();
      frame.setPointerCapture?.(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      startGesture();
    });

    frame.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      e.preventDefault();
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pointers.size >= 2 && pinch) {
        const pts = Array.from(pointers.values()).slice(0, 2);
        const dx = pts[0].x - pts[1].x;
        const dy = pts[0].y - pts[1].y;
        const dist = Math.max(1, Math.hypot(dx, dy));
        const midX = (pts[0].x + pts[1].x) / 2;
        const midY = (pts[0].y + pts[1].y) / 2;
        const scale = Math.max(1, Math.min(3.5, pinch.scale * (dist / pinch.dist)));
        // 双指一起横向/纵向移动时也能平移照片，不只是缩放。
        const k = 0.5;
        crop = {
          x: clampPct(pinch.x - (midX - pinch.midX) * k),
          y: clampPct(pinch.y - (midY - pinch.midY) * k),
          scale,
        };
        update();
      } else if (gesture) {
        const k = 0.34;
        crop = {
          x: clampPct(gesture.cx - (e.clientX - gesture.x) * k),
          y: clampPct(gesture.cy - (e.clientY - gesture.y) * k),
          scale: crop.scale,
        };
        update();
      }
    });

    const endPointer = (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.delete(e.pointerId);
      startGesture();
    };
    frame.addEventListener('pointerup', endPointer);
    frame.addEventListener('pointercancel', endPointer);

    // Safari 的两指手势事件会触发页面缩放，拦掉之后交给上面的 pointer 逻辑。
    const stopGesture = (e) => e.preventDefault();
    frame.addEventListener('gesturestart', stopGesture, { passive: false });
    frame.addEventListener('gesturechange', stopGesture, { passive: false });

    frame.addEventListener('wheel', (e) => {
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * 0.0015);
      crop.scale = Math.max(1, Math.min(3.5, crop.scale * factor));
      update();
    }, { passive: false });

    reset.addEventListener('click', () => {
      crop = { x: 50, y: 50, scale: 1 };
      update();
    });

    const replacePhoto = () => {
      settled = true;
      resolve('replace');
      modal.close();
    };
    removeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      replacePhoto();
    });
    replace.addEventListener('click', replacePhoto);

    ok.addEventListener('click', () => {
      settled = true;
      resolve({ x: crop.x, y: crop.y, scale: crop.scale });
      modal.close();
    });
  });
}

function renderMediaChips() {
  const memory = currentEntry && Array.isArray(currentEntry.memory) ? currentEntry.memory : [];
  const memoryCount = $('#memory-count');
  const memoryView = $('#memory-view');
  const watchView = $('#watch-view');
  if (memoryCount) memoryCount.textContent = String(memory.length);
  if (memoryView) memoryView.hidden = memory.length === 0;
  if (watchView) watchView.hidden = !(currentEntry && currentEntry.watching);

  const memNote = (currentEntry && currentEntry.memoryNote) || '';
  const watchNote = (currentEntry && currentEntry.watchingNote) || '';
  const memNoteText = $('#memory-note-text');
  const watchNoteText = $('#watch-note-text');
  const memNoteBtn = $('#memory-note');
  const watchNoteBtn = $('#watch-note');
  if (memNoteText) memNoteText.textContent = memNote || '写文字';
  if (watchNoteText) watchNoteText.textContent = watchNote || '写文字';
  if (memNoteBtn) {
    memNoteBtn.classList.toggle('has-text', !!memNote);
    memNoteBtn.title = memNote || '点一下写 Memory 文字';
  }
  if (watchNoteBtn) {
    watchNoteBtn.classList.toggle('has-text', !!watchNote);
    watchNoteBtn.title = watchNote || '点一下写电子榨菜文字';
  }
}

function fitReviewFont(el) {
  if (!el) return;
  el.style.fontSize = '42px';
  let size = 42;
  while (size > 26 && el.scrollHeight > el.clientHeight + 2) {
    size -= 2;
    el.style.fontSize = `${size}px`;
  }
}

function openNoteModal(kind) {
  if (!currentEntry) return;
  const isMemory = kind === 'memory';
  const key = isMemory ? 'memoryNote' : 'watchingNote';

  const body = document.createElement('div');

  const intro = document.createElement('p');
  intro.className = 'loc-note';
  intro.textContent = isMemory
    ? '不用加图片，也可以给这顿饭写一句 Memory。'
    : '不用加图片，也可以写一句这顿饭的电子榨菜。';

  const ta = document.createElement('textarea');
  ta.className = 'modal-input note-textarea';
  ta.maxLength = 80;
  ta.placeholder = isMemory ? '写一句关于这段回忆的话…' : '写一句关于这顿饭的电子榨菜…';
  ta.value = currentEntry[key] || '';
  ta.setAttribute('aria-label', isMemory ? 'Memory 文字' : "Today's Watching 文字");

  const status = document.createElement('p');
  status.className = 'loc-status';
  status.textContent = '会自动保存';

  const row = document.createElement('div');
  row.className = 'btn-row';
  const done = document.createElement('button');
  done.className = 'btn pink';
  done.type = 'button';
  done.textContent = '完成';
  row.appendChild(done);

  body.append(intro, ta, status, row);

  let timer = null;
  const commit = () => {
    if (!currentEntry) return;
    currentEntry[key] = ta.value.slice(0, 80);
    renderMediaChips();
    clearTimeout(timer);
    timer = setTimeout(() => { saveNow(); }, 350);
    status.textContent = '已保存';
  };

  ta.addEventListener('input', commit);

  const modal = openModal({
    title: isMemory ? 'Memory 文字' : "Today's Watching 文字",
    body,
    onClose: () => {
      clearTimeout(timer);
      if (currentEntry) currentEntry[key] = ta.value.slice(0, 80);
      saveNow();
      renderMediaChips();
    },
  });

  done.addEventListener('click', () => modal.close());
  setTimeout(() => ta.focus(), 60);
}

function openGallery(kind) {
  if (!currentEntry) return;
  const isMemory = kind === 'memory';
  const items = isMemory
    ? (Array.isArray(currentEntry.memory) ? currentEntry.memory.slice() : [])
    : (currentEntry.watching ? [currentEntry.watching] : []);
  if (!items.length) return;

  const urls = items.map((blob) => URL.createObjectURL(blob));
  let selected = 0;

  const body = document.createElement('div');
  const main = document.createElement('div');
  main.className = 'gallery-main';
  const mainImg = document.createElement('img');
  mainImg.alt = '';
  mainImg.addEventListener('error', () => { mainImg.style.display = 'none'; });
  main.appendChild(mainImg);

  const thumbs = document.createElement('div');
  thumbs.className = 'gallery-thumbs';

  const noteInput = document.createElement('textarea');
  noteInput.className = 'gallery-note-input';
  noteInput.maxLength = 80;
  noteInput.placeholder = isMemory ? '写一句关于这段回忆的话…' : '写一句关于这顿饭的电子榨菜…';
  noteInput.value = (isMemory ? currentEntry.memoryNote : currentEntry.watchingNote) || '';
  noteInput.setAttribute('aria-label', isMemory ? 'Memory 评论' : "Today's Watching 评论");

  const actions = document.createElement('div');
  actions.className = 'btn-row';

  const note = document.createElement('p');
  note.className = 'gallery-note';
  note.textContent = isMemory
    ? '这些是这顿饭的回忆图片，点小图可以切换查看。'
    : '这顿饭的电子榨菜。';

  body.append(main, thumbs, noteInput, actions, note);

  let modal = null;
  let noteTimer = null;
  noteInput.addEventListener('input', () => {
    if (!currentEntry) return;
    if (isMemory) currentEntry.memoryNote = noteInput.value.slice(0, 80);
    else currentEntry.watchingNote = noteInput.value.slice(0, 80);
    renderMediaChips();
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => { saveNow(); }, 350);
  });

  const render = () => {
    if (!items.length) return;
    selected = Math.max(0, Math.min(selected, items.length - 1));
    mainImg.style.display = '';
    mainImg.src = urls[selected];
    thumbs.innerHTML = '';
    items.forEach((blob, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'gallery-thumb' + (i === selected ? ' active' : '');
      btn.setAttribute('aria-label', `查看第 ${i + 1} 张图片`);
      const im = document.createElement('img');
      im.src = urls[i];
      im.alt = '';
      im.addEventListener('error', () => { im.style.display = 'none'; });
      btn.appendChild(im);
      btn.addEventListener('click', () => { selected = i; render(); });
      thumbs.appendChild(btn);
    });
  };

  const rebuildActions = () => {
    actions.innerHTML = '';
    if (isMemory) {
      const removeBtn = document.createElement('button');
      removeBtn.className = 'btn';
      removeBtn.type = 'button';
      removeBtn.textContent = '移除这张';
      removeBtn.addEventListener('click', async () => {
        const removedUrl = urls.splice(selected, 1)[0];
        items.splice(selected, 1);
        currentEntry.memory.splice(selected, 1);
        currentEntry.photoDirty = true;
        setTimeout(() => URL.revokeObjectURL(removedUrl), 1500);
        await saveNow();
        renderRatingMedia();
        if (!items.length) {
          if (modal) modal.close();
          toast($('#rating-toast'), 'Memory 清空啦');
          return;
        }
        render();
        rebuildActions();
      });
      actions.appendChild(removeBtn);
    } else {
      const replaceBtn = document.createElement('button');
      replaceBtn.className = 'btn pink';
      replaceBtn.type = 'button';
      replaceBtn.textContent = '更换图片';
      replaceBtn.addEventListener('click', () => {
        if (modal) modal.close();
        addWatching();
      });
      const removeBtn = document.createElement('button');
      removeBtn.className = 'btn';
      removeBtn.type = 'button';
      removeBtn.textContent = '移除';
      removeBtn.addEventListener('click', async () => {
        currentEntry.watching = null;
        currentEntry.photoDirty = true;
        await saveNow();
        renderRatingMedia();
        if (modal) modal.close();
        toast($('#rating-toast'), '电子榨菜移除啦');
      });
      actions.append(replaceBtn, removeBtn);
    }
  };

  render();
  rebuildActions();

  modal = openModal({
    title: isMemory ? 'Memory 图片' : "Today's Watching",
    body,
    onClose: () => {
      clearTimeout(noteTimer);
      saveNow();
      setTimeout(() => {
        for (const url of urls) URL.revokeObjectURL(url);
      }, 1500);
    },
  });
}

function updatePlaceChip() {
  const span = $('#place-text');
  if (currentEntry && currentEntry.place && currentEntry.place.name) {
    span.textContent = currentEntry.place.name;
  } else {
    span.textContent = '标记地点';
  }
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 350);
}

async function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  if (!currentEntry) return;
  try {
    currentEntry.updatedAt = Date.now();
    await putEntry(currentEntry);
    queueSyncEntry(currentEntry);
  } catch (err) {
    console.error(err);
    toast($('#rating-toast'), '保存失败，请检查浏览器存储空间');
  }
}

async function addMemory() {
  if (!currentEntry || ratingBusy) return;
  const memory = currentEntry.memory || [];
  if (memory.length >= 6) {
    toast($('#rating-toast'), 'Memory 已经放满 6 张啦');
    return;
  }

  const file = await pickImage();
  if (!file) return;

  ratingBusy = true;
  toast($('#rating-toast'), '正在保存回忆…', 4000);
  try {
    const blob = await processImageFile(file);
    currentEntry.memory = memory;
    currentEntry.memory.push(blob);
    currentEntry.photoDirty = true;
    await saveNow();
    renderRatingMedia();
    toast($('#rating-toast'), '回忆收好啦');
  } catch (err) {
    console.error(err);
    toast($('#rating-toast'), err.message || '图片保存失败');
  } finally {
    ratingBusy = false;
  }
}

async function addWatching() {
  if (!currentEntry || ratingBusy) return;

  const file = await pickImage();
  if (!file) return;

  ratingBusy = true;
  toast($('#rating-toast'), '正在保存电子榨菜…', 4000);
  try {
    const blob = await processImageFile(file);
    currentEntry.watching = blob;
    currentEntry.photoDirty = true;
    await saveNow();
    renderRatingMedia();
    toast($('#rating-toast'), '电子榨菜收好啦');
  } catch (err) {
    console.error(err);
    toast($('#rating-toast'), err.message || '图片保存失败');
  } finally {
    ratingBusy = false;
  }
}

/* ---------- location modal ---------- */

function openLocationModal() {
  if (!currentEntry) return;

  const body = document.createElement('div');

  const currentBox = document.createElement('div');
  const searchRow = document.createElement('div');
  searchRow.className = 'loc-search';
  const input = document.createElement('input');
  input.className = 'modal-input';
  input.type = 'text';
  input.enterKeyHint = 'search';
  input.placeholder = '搜店名或地名，比如：学校食堂';
  input.autocomplete = 'off';
  const searchBtn = document.createElement('button');
  searchBtn.className = 'btn';
  searchBtn.type = 'button';
  searchBtn.textContent = '搜索';
  searchRow.append(input, searchBtn);

  const status = document.createElement('p');
  status.className = 'loc-status';

  const results = document.createElement('div');
  results.className = 'loc-results';

  const note = document.createElement('p');
  note.className = 'loc-note';
  note.textContent = hasAMapKey()
    ? '地点搜索由高德提供（优先武汉），需要联网；搜店名、商场或地标都可以。'
    : '地点搜索由 OpenStreetMap 提供，需要联网；国内小店收录可能不全，搜商场、地标或连锁店名更容易找到。';

  body.append(currentBox, searchRow, status, results, note);

  const refreshCurrent = () => {
    currentBox.innerHTML = '';
    if (currentEntry.place && currentEntry.place.name) {
      const text = document.createElement('span');
      text.textContent = '已标记：' + currentEntry.place.name + '　';
      const clear = document.createElement('button');
      clear.className = 'btn';
      clear.type = 'button';
      clear.style.minHeight = '34px';
      clear.style.padding = '3px 10px';
      clear.style.fontSize = '14px';
      clear.style.marginLeft = '6px';
      clear.textContent = '清除地点';
      clear.addEventListener('click', async () => {
        currentEntry.place = null;
        await saveNow();
        updatePlaceChip();
        refreshCurrent();
        toast($('#rating-toast'), '地点已清除');
      });
      currentBox.append(text, clear);
    } else {
      currentBox.textContent = '还没有标记地点';
    }
  };
  refreshCurrent();

  const { close } = openModal({
    title: '在哪里吃的？',
    body,
    focusSelector: 'input[type="search"]',
  });

  let controller = null;
  let debounceTimer = null;

  const doSearch = async (q) => {
    const query = String(q || '').trim();
    if (query.length < 2) {
      status.textContent = '至少输入两个字再搜索';
      return;
    }
    if (controller) controller.abort();
    const myController = new AbortController();
    controller = myController;
    status.textContent = '正在找…';
    results.innerHTML = '';

    try {
      const chineseUI = (document.documentElement.lang || '').toLowerCase().startsWith('zh');

      const makeUrl = (tight) => {
        const params = new URLSearchParams({
          format: 'jsonv2',
          limit: '8',
          'accept-language': 'zh-CN',
          addressdetails: '1',
          q: query,
        });
        if (chineseUI) {
          // 中文界面默认限制中国；第一轮只搜武汉附近，避免「K11」搜到日本。
          params.set('countrycodes', 'cn');
          if (tight) {
            params.set('viewbox', '113.6,31.0,114.7,30.2');
            params.set('bounded', '1');
          }
        }
        return 'https://nominatim.openstreetmap.org/search?' + params.toString();
      };

      const fetchResults = async (tight) => {
        const res = await fetch(makeUrl(tight), {
          signal: myController.signal,
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) throw new Error('search failed');
        return res.json();
      };

      let data = [];
      if (hasAMapKey()) {
        try {
          const amap = await searchAMap(query);
          if (myController.signal.aborted) return;
          if (amap && amap.length) data = amap;
        } catch (err) {
          console.warn('高德搜索失败，改用 OpenStreetMap', err);
        }
      }

      if (!data.length) {
        data = await fetchResults(true);
        if (!data.length && chineseUI) {
          // 武汉附近没找到时再查全国；等 1.1 秒，遵守 Nominatim 1 次/秒。
          await new Promise((resolve) => setTimeout(resolve, 1100));
          if (myController.signal.aborted) return;
          data = await fetchResults(false);
        }
      }
      if (!data.length) {
        status.textContent = hasAMapKey()
          ? '没有找到。试试只搜「K11」或「星巴克」，或者搜附近的商场/地标。'
          : '没有找到。试试只搜「K11」或「星巴克」，或者搜附近的商场/地标；OpenStreetMap 对国内小店收录不全。';
        return;
      }
      status.textContent = '';
      for (const item of data) {
        const btn = document.createElement('button');
        btn.className = 'loc-result';
        btn.type = 'button';

        const nameEl = document.createElement('span');
        nameEl.className = 'name';
        nameEl.textContent = item.name || String(item.display_name || '').split(',')[0] || '未命名地点';

        const addrText = typeof item.address === 'string' ? item.address : '';
        const addrEl = document.createElement('span');
        addrEl.className = 'addr';
        addrEl.textContent = addrText || item.display_name || '';

        btn.append(nameEl, addrEl);
        btn.addEventListener('click', async () => {
          const lat = parseFloat(item.lat);
          const lon = parseFloat(item.lon);
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
          currentEntry.place = {
            name: nameEl.textContent.slice(0, 80),
            address: (addrText || item.display_name || '').slice(0, 200),
            lat,
            lon,
          };
          await saveNow();
          updatePlaceChip();
          toast($('#rating-toast'), '地点记好啦');
          close();
        });

        results.appendChild(btn);
      }
    } catch (err) {
      if (err.name === 'AbortError') return;
      console.error(err);
      status.textContent = '搜索暂时不可用，请稍后再试';
    }
  };

  const triggerSearch = () => {
    clearTimeout(debounceTimer);
    doSearch(input.value);
  };
  searchBtn.addEventListener('click', triggerSearch);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      triggerSearch();
    }
  });
  input.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    const q = input.value.trim();
    if (q.length >= 2) debounceTimer = setTimeout(() => doSearch(q), 650);
  });
}

/* =========================================================
   backup
   ========================================================= */

function wireBackup() {
  $('#backup-btn').addEventListener('click', openBackupModal);
}

function openBackupModal() {
  const body = document.createElement('div');

  const intro = document.createElement('p');
  intro.className = 'backup-note';
  intro.textContent = '照片和日记保存在这个浏览器里。清缓存、换浏览器或换电脑时，数据不会自动跟过去。建议偶尔导出一份备份。';

  const row = document.createElement('div');
  row.className = 'btn-row';

  const exportBtn = document.createElement('button');
  exportBtn.className = 'btn pink';
  exportBtn.type = 'button';
  exportBtn.textContent = '导出备份';

  const importBtn = document.createElement('button');
  importBtn.className = 'btn';
  importBtn.type = 'button';
  importBtn.textContent = '导入备份';

  row.append(exportBtn, importBtn);

  const status = document.createElement('p');
  status.className = 'backup-status';

  body.append(intro, row, status);

  openModal({ title: '数据备份', body });

  exportBtn.addEventListener('click', async () => {
    exportBtn.disabled = true;
    status.textContent = '正在打包照片，请稍等…';
    try {
      const data = await exportBackup();
      downloadJSON(data, `粉熊美食日记-备份-${dateKey()}.json`);
      status.textContent = `已导出 ${data.entries.length} 条记录，请把下载的文件收好。`;
    } catch (err) {
      console.error(err);
      status.textContent = '导出失败：' + (err.message || '请稍后再试');
    } finally {
      exportBtn.disabled = false;
    }
  });

  importBtn.addEventListener('click', () => {
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'application/json,.json';
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      status.textContent = '正在读取备份…';
      try {
        const data = JSON.parse(await file.text());
        if (!data || data.app !== 'pink-bear-food-diary' || !Array.isArray(data.entries)) {
          throw new Error('这不是粉熊美食日记的备份文件');
        }
        const ok = await confirmModal(
          `备份里有 ${data.entries.length} 条记录。导入后会合并到现有日记里，同一条记录会被覆盖。继续吗？`
        );
        if (!ok) return;
        toast($('#book-toast'), '正在导入照片，请稍等…', 5000);
        const count = await importBackup(data);
        await loadBook();
        if (isLoggedIn()) syncAll();
        toast($('#book-toast'), `导入完成，共 ${count} 条记录`);
      } catch (err) {
        console.error(err);
        toast($('#book-toast'), '导入失败：' + (err.message || '文件读不出来'), 4000);
      }
    });
    fileInput.click();
  });
}

/* =========================================================
   storage errors / last-minute saves
   ========================================================= */

function showDbError(err) {
  const body = document.createElement('div');
  const p1 = document.createElement('p');
  p1.textContent = '浏览器没有允许保存本地数据。现在可以浏览，但照片和日记可能存不下来。';
  const p2 = document.createElement('p');
  p2.textContent = '请双击项目文件夹里的「启动.command」，用本地服务打开网站；如果还是不行，换 Chrome 再试试。';
  body.append(p1, p2);
  openModal({ title: '存储不可用', body });
  console.error(err);
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') saveNow();
});
window.addEventListener('pagehide', () => saveNow());

boot();
