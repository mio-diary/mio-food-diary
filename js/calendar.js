import { $, registerScreen, showScreen, dateKey } from './ui.js';
import { getAllEntries } from './db.js';
import { applyCropPosition, applyZoom } from './crop.js';

const MONTHS = ['一月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月'];

let monthDate = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
let urls = [];
let renderToken = 0;
let callbacks = {
  getActiveDate: () => new Date(),
  openDate: () => {},
};

export function initCalendar(opts = {}) {
  callbacks = { ...callbacks, ...opts };

  $('#calendar-back').addEventListener('click', () => showScreen('book'));
  $('#cal-prev').addEventListener('click', () => shiftMonth(-1));
  $('#cal-next').addEventListener('click', () => shiftMonth(1));
  $('#cal-prev-year').addEventListener('click', () => shiftYear(-1));
  $('#cal-next-year').addEventListener('click', () => shiftYear(1));

  registerScreen('calendar', {
    onShow: showCalendar,
    onHide: hideCalendar,
  });
}

function shiftMonth(delta) {
  const next = new Date(monthDate.getFullYear(), monthDate.getMonth() + delta, 1);
  const now = new Date();
  const currentFirst = new Date(now.getFullYear(), now.getMonth(), 1);
  if (next > currentFirst) return;
  monthDate = next;
  renderCalendar();
}

function shiftYear(delta) {
  const next = new Date(monthDate.getFullYear() + delta, monthDate.getMonth(), 1);
  const now = new Date();
  const currentFirst = new Date(now.getFullYear(), now.getMonth(), 1);
  if (next > currentFirst) return;
  monthDate = next;
  renderCalendar();
}

function showCalendar() {
  const active = callbacks.getActiveDate ? callbacks.getActiveDate() : new Date();
  monthDate = new Date(active.getFullYear(), active.getMonth(), 1);
  renderCalendar();
}

function hideCalendar() {
  renderToken++;
  for (const url of urls) URL.revokeObjectURL(url);
  urls = [];
}

async function renderCalendar() {
  const token = ++renderToken;
  const year = monthDate.getFullYear();
  const month = monthDate.getMonth();
  const today = new Date();
  const todayKey = dateKey(today);
  const currentFirst = new Date(today.getFullYear(), today.getMonth(), 1);

  $('#cal-month').textContent = MONTHS[month];
  $('#cal-year').textContent = String(year);
  $('#cal-next').disabled = monthDate >= currentFirst;
  $('#cal-next-year').disabled = new Date(year + 1, month, 1) > currentFirst;

  for (const url of urls) URL.revokeObjectURL(url);
  urls = [];

  let entries = [];
  try {
    entries = await getAllEntries();
  } catch (err) {
    console.error(err);
  }
  if (token !== renderToken) return;

  const monthKey = `${year}-${String(month + 1).padStart(2, '0')}`;
  const monthEntries = entries.filter((e) => e.food && String(e.date).startsWith(monthKey));
  const byDate = new Map();
  for (const entry of monthEntries) {
    if (!byDate.has(entry.date)) byDate.set(entry.date, []);
    byDate.get(entry.date).push(entry);
  }
  for (const list of byDate.values()) {
    list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  }

  const grid = $('#cal-grid');
  grid.innerHTML = '';

  const startDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  for (let i = 0; i < startDay; i++) {
    const blank = document.createElement('span');
    blank.className = 'cal-cell empty';
    grid.appendChild(blank);
  }

  const summaryPhotos = [];

  for (let day = 1; day <= daysInMonth; day++) {
    const key = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const list = byDate.get(key) || [];
    const isFuture = key > todayKey;
    const isToday = key === todayKey;

    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = 'cal-cell';
    cell.dataset.date = key;
    if (isFuture) cell.classList.add('future');
    if (isToday) cell.classList.add('today');

    if (list.length) {
      cell.classList.add('has-photo');
      const latest = list[list.length - 1];
      const url = URL.createObjectURL(latest.food);
      urls.push(url);

      const frame = document.createElement('div');
      frame.className = 'cal-photo-frame';
      const zoom = document.createElement('div');
      zoom.className = 'cal-photo-zoom';
      const img = document.createElement('img');
      img.className = 'cal-photo';
      img.src = url;
      img.alt = '';
      applyCropPosition(img, latest.foodCrop);
      applyZoom(zoom, latest.foodCrop);
      img.addEventListener('error', () => { frame.style.display = 'none'; });
      zoom.appendChild(img);
      frame.appendChild(zoom);

      const dayBadge = document.createElement('span');
      dayBadge.className = 'cal-day-badge';
      dayBadge.textContent = String(day);

      cell.append(frame, dayBadge);

      if (list.length > 1) {
        const count = document.createElement('span');
        count.className = 'cal-count';
        count.textContent = `×${list.length}`;
        cell.appendChild(count);
      }

      if (summaryPhotos.length < 8) summaryPhotos.push({ url, crop: latest.foodCrop });
      cell.setAttribute('aria-label', `${month + 1}月${day}日，${list.length} 顿`);
    } else {
      const num = document.createElement('span');
      num.textContent = String(day);
      cell.appendChild(num);
      cell.setAttribute('aria-label', `${month + 1}月${day}日`);
    }

    if (isFuture) {
      cell.disabled = true;
    } else {
      cell.addEventListener('click', () => {
        callbacks.openDate?.(new Date(year, month, day));
      });
    }

    grid.appendChild(cell);
  }

  const pad = (7 - ((startDay + daysInMonth) % 7)) % 7;
  for (let i = 0; i < pad; i++) {
    const blank = document.createElement('span');
    blank.className = 'cal-cell empty';
    grid.appendChild(blank);
  }

  $('#cal-count').textContent = String(monthEntries.length);
  const shops = new Set(
    monthEntries.map((e) => (e.place && e.place.name ? e.place.name : '')).filter(Boolean)
  ).size;
  $('#cal-shops').textContent = `${shops} 家店`;

  const collage = $('#cal-collage');
  collage.innerHTML = '';
  if (summaryPhotos.length) {
    for (const item of summaryPhotos) {
      const frame = document.createElement('div');
      frame.className = 'cal-collage-item';
      const zoom = document.createElement('div');
      zoom.className = 'cal-collage-zoom';
      const img = document.createElement('img');
      img.src = item.url;
      img.alt = '';
      applyCropPosition(img, item.crop);
      applyZoom(zoom, item.crop);
      img.addEventListener('error', () => { frame.style.display = 'none'; });
      zoom.appendChild(img);
      frame.appendChild(zoom);
      collage.appendChild(frame);
    }
  } else {
    const empty = document.createElement('span');
    empty.className = 'cal-empty-note';
    empty.textContent = '这个月还没有记录';
    collage.appendChild(empty);
  }
}
