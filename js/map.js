import { $, registerScreen, showScreen, shortDate } from './ui.js';
import { getAllEntries } from './db.js';
import { applyCropPosition, applyZoom } from './crop.js';

let map = null;
let tileLayer = null;
let layerGroup = null;
let bearMarker = null;
let bearSprite = null;

let animToken = 0;
let photoUrls = [];
let currentStops = [];
let currentCards = [];
let resizeTimer = null;

const WUHAN = [30.54, 114.36];
const WUHAN_GCJ = wgs84ToGcj02(WUHAN[0], WUHAN[1]);

export function initMapScreen() {
  registerScreen('map', {
    onShow: () => refreshMap(),
    onHide: () => { animToken++; },
  });

  $('#map-back').addEventListener('click', () => {
    animToken++;
    showScreen('book');
  });

  $('#map-replay').addEventListener('click', () => {
    if (currentStops.length) startAnimation();
  });

  window.addEventListener('resize', () => {
    if (document.body.dataset.screen !== 'map') return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(refreshMap, 260);
  });
}

function ensureMap() {
  if (map) return true;
  if (!window.L) return false;

  map = L.map('map-leaflet', {
    zoomControl: false,
    minZoom: 3,
    maxZoom: 18,
    worldCopyJump: true,
    attributionControl: true,
  });

  if (map.attributionControl) map.attributionControl.setPrefix(false);

  L.control.zoom({ position: 'bottomright' }).addTo(map);

  tileLayer = L.tileLayer('https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}', {
    subdomains: '1234',
    maxZoom: 18,
    attribution: '&copy; <a href="https://www.amap.com/" target="_blank" rel="noopener">高德地图</a> · 地点数据 &copy; <a href="https://www.amap.com/" target="_blank" rel="noopener">高德</a> / <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
  }).addTo(map);

  layerGroup = L.layerGroup().addTo(map);
  map.setView(WUHAN_GCJ, 12);
  return true;
}

function haversine(a, b) {
  const R = 6371;
  const rad = (d) => d * Math.PI / 180;
  const dLat = rad(b[0] - a[0]);
  const dLon = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function fmtKm(km) {
  if (!Number.isFinite(km)) return '';
  if (km < 1) {
    const m = Math.round((km * 1000) / 10) * 10;
    return m < 10 ? '0 m' : `${m} m`;
  }
  return `${km.toFixed(km < 10 ? 1 : 0)} km`;
}

async function refreshMap() {
  animToken++;
  const token = animToken;
  const loading = $('#map-loading');

  loading.hidden = false;
  loading.textContent = '正在铺开地图…';
  $('#map-empty').hidden = true;
  const initialSheet = $('#map-sheet');
  if (initialSheet) initialSheet.hidden = true;
  $('#map-replay').hidden = true;
  $('#map-stats').textContent = '';

  if (!ensureMap()) {
    loading.textContent = '地图组件没有加载成功';
    return;
  }

  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  if (token !== animToken) return;
  map.invalidateSize();
  clearRoute();

  let entries = [];
  try {
    entries = (await getAllEntries()).filter((e) =>
      e && e.food && e.place &&
      Number.isFinite(Number(e.place.lat)) &&
      Number.isFinite(Number(e.place.lon))
    );
  } catch (err) {
    console.error(err);
    loading.hidden = true;
    $('#map-empty').hidden = false;
    $('#map-stats').textContent = '读取日记出错了';
    return;
  }
  if (token !== animToken) return;

  entries.sort((a, b) =>
    String(a.date).localeCompare(String(b.date)) || ((a.createdAt || 0) - (b.createdAt || 0))
  );

  const stopMap = new Map();
  for (const entry of entries) {
    const p = entry.place;
    const key = `${String(p.name).trim()}|${Number(p.lat).toFixed(3)}|${Number(p.lon).toFixed(3)}`;
    if (!stopMap.has(key)) {
      stopMap.set(key, {
        place: p,
        count: 0,
        firstAt: new Date(`${entry.date}T12:00:00`).getTime(),
        latest: entry,
      });
    }
    const stop = stopMap.get(key);
    stop.count++;
    if ((entry.createdAt || 0) >= (stop.latest.createdAt || 0)) stop.latest = entry;
  }

  const stops = Array.from(stopMap.values());
  let total = 0;
  stops.forEach((stop, i) => {
    stop.ll = wgs84ToGcj02(Number(stop.place.lat), Number(stop.place.lon));
    if (i === 0) { stop.kmPrev = 0; return; }
    const prev = stops[i - 1];
    const d = haversine(
      [Number(prev.place.lat), Number(prev.place.lon)],
      [Number(stop.place.lat), Number(stop.place.lon)]
    );
    stop.kmPrev = d;
    total += d;
  });
  currentStops = stops;

  if (!stops.length) {
    loading.hidden = true;
    $('#map-empty').hidden = false;
    $('#map-stats').textContent = '还没有地点';
    map.setView(WUHAN_GCJ, 12);
    return;
  }

  $('#map-empty').hidden = true;
  const totalText = total > 0 ? ` · 全程 ${fmtKm(total)}` : '';
  $('#map-stats').textContent = `已打卡 ${stops.length} 站 · 共 ${entries.length} 顿饭${totalText}`;

  const latlngs = stops.map((s) => s.ll);
  if (latlngs.length > 1) {
    L.polyline(latlngs, {
      color: '#fff4ea', weight: 9, opacity: .92, lineCap: 'round', lineJoin: 'round',
    }).addTo(layerGroup);
    L.polyline(latlngs, {
      color: '#d98f94', weight: 3.5, opacity: .95, dashArray: '2 9', lineCap: 'round',
    }).addTo(layerGroup);
  }

  stops.forEach((s) => {
    L.circleMarker(s.ll, {
      radius: 6, color: '#d98f94', weight: 3, fillColor: '#fff4ea', fillOpacity: 1, opacity: 1,
    }).addTo(layerGroup);
  });

  const cm = cardMetrics();
  const sheet = $('#map-sheet');
  if (sheet) sheet.hidden = true;

  if (cm.narrow) {
    currentCards = stops.map((stop) => {
      const url = URL.createObjectURL(stop.latest.food);
      photoUrls.push(url);
      return { mobile: true, stop, url };
    });
  } else {
    const anchors = planCardPlacements(stops, cm);
    currentCards = stops.map((stop, index) => {
    const url = URL.createObjectURL(stop.latest.food);
    photoUrls.push(url);

    const el = document.createElement('div');
    el.className = 'food-card hide';

    const tape = document.createElement('div');
    tape.className = 'tape';

    const crop = stop.latest.foodCrop;
    const photoFrame = document.createElement('div');
    photoFrame.className = 'food-photo-frame';
    const photoZoom = document.createElement('div');
    photoZoom.className = 'food-photo-zoom';

    const img = document.createElement('img');
    img.className = 'photo';
    img.alt = '';
    img.src = url;
    applyCropPosition(img, crop);
    applyZoom(photoZoom, crop);
    img.addEventListener('error', () => { photoFrame.style.display = 'none'; });
    photoZoom.appendChild(img);
    photoFrame.appendChild(photoZoom);

    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = stop.place.name || '未命名地点';

    const date = document.createElement('div');
    date.className = 'date';
    const distance = index > 0 ? (cm.narrow ? ` · ${fmtKm(stop.kmPrev)}` : ` · 距上一站 ${fmtKm(stop.kmPrev)}`) : '';
    date.textContent = cm.narrow
      ? `${shortDate(stop.firstAt)} · ${stop.count}顿${distance}`
      : `${shortDate(stop.firstAt)} · ${stop.count} 顿${distance}`;

    const stamp = document.createElement('div');
    stamp.className = 'visited';
    stamp.textContent = 'VISITED';

    el.append(tape, photoFrame, name, date, stamp);

    const marker = L.marker(stop.ll, {
      icon: L.divIcon({
        className: 'food-card-marker',
        html: el,
        iconSize: [cm.w, cm.h],
        iconAnchor: anchors[index],
      }),
      interactive: false,
      keyboard: false,
      zIndexOffset: 500,
    }).addTo(layerGroup);

    return { el, marker };
    });
  }

  buildBear(stops[0]);

  if (stops.length === 1) {
    map.setView(latlngs[0], 15);
  } else {
    map.fitBounds(L.latLngBounds(latlngs).pad(0.28), { maxZoom: 15, animate: false });
  }

  await waitForTiles(token);
  if (token !== animToken) return;

  loading.hidden = true;
  startAnimation();
}

function waitForTiles(token) {
  return new Promise((resolve) => {
    if (!tileLayer || !map) return resolve();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    const onLoad = () => finish();
    tileLayer.on('load', onLoad);
    setTimeout(() => {
      tileLayer.off('load', onLoad);
      finish();
    }, 1800);
  });
}

function cardMetrics() {
  const narrow = window.innerWidth <= 760;
  return narrow ? { w: 110, h: 150, narrow } : { w: 158, h: 210, narrow };
}

function overlapArea(a, b) {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return w > 0 && h > 0 ? w * h : 0;
}

function planCardPlacements(stops, cm) {
  if (!map) return [];
  const size = map.getSize();
  const margin = 8;
  const safeTop = 94;
  const placed = [];
  const replayZone = { x0: 0, y0: size.y - 76, x1: 150, y1: size.y };
  const zoomZone = { x0: size.x - 64, y0: size.y - 190, x1: size.x, y1: size.y };
  const headerZone = { x0: size.x / 2 - 280, y0: 0, x1: size.x / 2 + 280, y1: safeTop };
  const gap = 40;

  return stops.map((stop) => {
    const p = map.latLngToContainerPoint(stop.ll);
    const bear = { x0: p.x - 48, x1: p.x + 48, y0: p.y - 118, y1: p.y };
    const candidates = [
      { x0: p.x - cm.w - gap, y0: p.y - cm.h - gap },
      { x0: p.x + gap, y0: p.y - cm.h - gap },
      { x0: p.x - cm.w - gap, y0: p.y + gap },
      { x0: p.x + gap, y0: p.y + gap },
      { x0: p.x - cm.w / 2, y0: p.y - cm.h - 76 },
      { x0: p.x - cm.w / 2, y0: p.y + gap },
    ].map((c) => ({ x0: c.x0, y0: c.y0, x1: c.x0 + cm.w, y1: c.y0 + cm.h }));

    const fullyVisible = candidates.filter((r) =>
      r.x0 >= margin && r.y0 >= safeTop && r.x1 <= size.x - margin && r.y1 <= size.y - margin
    );
    const pool = fullyVisible.length ? fullyVisible : candidates;

    let best = null;
    for (const rect of pool) {
      let score = 0;
      if (rect.x0 < margin) score += (margin - rect.x0) * 300;
      if (rect.x1 > size.x - margin) score += (rect.x1 - (size.x - margin)) * 300;
      if (rect.y0 < safeTop) score += (safeTop - rect.y0) * 300;
      if (rect.y1 > size.y - margin) score += (rect.y1 - (size.y - margin)) * 300;
      for (const r of placed) score += overlapArea(rect, r) * 4;
      score += overlapArea(rect, bear) * 2.5;
      score += overlapArea(rect, replayZone) * 3;
      score += overlapArea(rect, zoomZone) * 2;
      score += overlapArea(rect, headerZone) * 3;
      const d = Math.hypot((rect.x0 + rect.x1) / 2 - p.x, (rect.y0 + rect.y1) / 2 - p.y);
      score += d * 0.015;
      if (!best || score < best.score) best = { score, rect };
    }

    placed.push(best.rect);
    return [p.x - best.rect.x0, p.y - best.rect.y0];
  });
}

function buildBear(stop) {
  const wrap = document.createElement('div');
  wrap.className = 'bear-sprite-wrap';

  const shadow = document.createElement('div');
  shadow.className = 'bear-shadow';

  const sprite = document.createElement('div');
  sprite.className = 'sprite sprite-front';

  wrap.append(shadow, sprite);

  const icon = L.divIcon({
    className: 'bear-marker-icon',
    html: wrap,
    iconSize: [88, 112],
    iconAnchor: [44, 106],
  });

  bearMarker = L.marker(stop.ll, {
    icon,
    interactive: false,
    keyboard: false,
    zIndexOffset: 1000,
  }).addTo(layerGroup);

  bearSprite = sprite;
}

function clearRoute() {
  if (layerGroup) layerGroup.clearLayers();
  bearMarker = null;
  bearSprite = null;
  currentCards = [];
  currentStops = [];
  for (const url of photoUrls) URL.revokeObjectURL(url);
  photoUrls = [];
}

function setDirection(dir) {
  if (!bearSprite) return;
  const cls = 'sprite-' + dir;
  if (bearSprite.classList.contains(cls)) return;
  bearSprite.classList.remove('sprite-front', 'sprite-right', 'sprite-back', 'sprite-left');
  bearSprite.classList.add(cls);
}

function directionFor(a, b) {
  if (!map) return 'front';
  const p1 = map.project(L.latLng(a), map.getZoom());
  const p2 = map.project(L.latLng(b), map.getZoom());
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  if (Math.abs(dx) > Math.abs(dy) * 1.15) return dx > 0 ? 'right' : 'left';
  if (Math.abs(dy) < 2) return 'front';
  return dy > 0 ? 'front' : 'back';
}

function legDuration(a, b) {
  if (!map) return 1200;
  const p1 = map.latLngToContainerPoint(L.latLng(a));
  const p2 = map.latLngToContainerPoint(L.latLng(b));
  const px = p1.distanceTo(p2);
  return Math.max(950, Math.min(2800, (px / 85) * 1000));
}

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function walkLeg(a, b, token) {
  return new Promise((resolve) => {
    if (!bearMarker || !map) return resolve();
    const duration = legDuration(a, b);
    const started = performance.now();
    setDirection(directionFor(a, b));

    const frame = (now) => {
      if (token !== animToken) return resolve();
      const t = Math.min(1, (now - started) / duration);
      bearMarker.setLatLng([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      if (t < 1) requestAnimationFrame(frame);
      else resolve();
    };
    requestAnimationFrame(frame);
  });
}

function showCard(index) {
  const card = currentCards[index];
  if (!card) return;
  if (card.mobile) {
    showMobileSheet(card, index);
    return;
  }
  card.el.classList.remove('hide');
}

function showMobileSheet(card, index) {
  const sheet = $('#map-sheet');
  if (!sheet) return;
  const stop = card.stop;
  sheet.innerHTML = '';

  const crop = stop.latest.foodCrop;
  const photoFrame = document.createElement('div');
  photoFrame.className = 'sheet-photo-frame';
  const photoZoom = document.createElement('div');
  photoZoom.className = 'sheet-photo-zoom';

  const img = document.createElement('img');
  img.src = card.url;
  img.alt = '';
  applyCropPosition(img, crop);
  applyZoom(photoZoom, crop);
  img.addEventListener('error', () => { photoFrame.style.display = 'none'; });
  photoZoom.appendChild(img);
  photoFrame.appendChild(photoZoom);

  const body = document.createElement('div');
  body.className = 'sheet-body';

  const name = document.createElement('div');
  name.className = 'sheet-name';
  name.textContent = stop.place.name || '未命名地点';

  const date = document.createElement('div');
  date.className = 'sheet-date';
  const distance = index > 0 ? ` · 距上一站 ${fmtKm(stop.kmPrev)}` : '';
  date.textContent = `${shortDate(stop.firstAt)} · ${stop.count} 顿${distance}`;

  const stamp = document.createElement('span');
  stamp.className = 'sheet-stamp';
  stamp.textContent = 'VISITED';

  body.append(name, date, stamp);
  sheet.append(photoFrame, body);
  sheet.hidden = false;
}

async function startAnimation() {
  const replay = $('#map-replay');
  replay.hidden = true;
  const token = ++animToken;

  if (!currentStops.length || !bearMarker) return;

  for (const card of currentCards) {
    if (card.el) card.el.classList.add('hide');
  }
  const sheet = $('#map-sheet');
  if (sheet) sheet.hidden = true;

  if (bearSprite) bearSprite.classList.remove('idle');
  bearMarker.setLatLng(currentStops[0].ll);
  setDirection('front');
  if (currentStops.length === 1 && bearSprite) bearSprite.classList.add('idle');

  await wait(420);
  if (token !== animToken) return;
  showCard(0);

  for (let i = 0; i < currentStops.length - 1; i++) {
    await walkLeg(currentStops[i].ll, currentStops[i + 1].ll, token);
    if (token !== animToken) return;
    showCard(i + 1);
    await wait(680);
    if (token !== animToken) return;
  }

  // 走完最后一段后转回正面，面向屏幕前的你，并停下站定
  setDirection('front');
  if (bearSprite) bearSprite.classList.add('idle');
  await wait(520);
  if (token === animToken) replay.hidden = false;
}

/* WGS-84 -> GCJ-02: align OpenStreetMap search results with the Amap basemap. */
function outOfChina(lat, lon) {
  return lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271;
}

function transformLat(x, y) {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0 / 3.0;
  ret += (20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin(y / 3.0 * Math.PI)) * 2.0 / 3.0;
  ret += (160.0 * Math.sin(y / 12.0 * Math.PI) + 320 * Math.sin(y * Math.PI / 30.0)) * 2.0 / 3.0;
  return ret;
}

function transformLon(x, y) {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0 / 3.0;
  ret += (20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin(x / 3.0 * Math.PI)) * 2.0 / 3.0;
  ret += (150.0 * Math.sin(x / 12.0 * Math.PI) + 300.0 * Math.sin(x / 30.0 * Math.PI)) * 2.0 / 3.0;
  return ret;
}

export function gcj02ToWgs84(lat, lon) {
  if (outOfChina(lat, lon)) return [lat, lon];
  // 迭代反解，误差在米级；高德 POI 是 GCJ-02，存库统一用 WGS-84。
  let wLat = lat;
  let wLon = lon;
  for (let i = 0; i < 4; i++) {
    const [gLat, gLon] = wgs84ToGcj02(wLat, wLon);
    wLat -= gLat - lat;
    wLon -= gLon - lon;
  }
  return [wLat, wLon];
}

function wgs84ToGcj02(lat, lon) {
  if (outOfChina(lat, lon)) return [lat, lon];
  let dLat = transformLat(lon - 105.0, lat - 35.0);
  let dLon = transformLon(lon - 105.0, lat - 35.0);
  const radLat = (lat / 180.0) * Math.PI;
  let magic = Math.sin(radLat);
  magic = 1 - 0.00669342162296594323 * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / (((6378245.0 * (1 - 0.00669342162296594323)) / (magic * sqrtMagic)) * Math.PI);
  dLon = (dLon * 180.0) / ((6378245.0 / sqrtMagic) * Math.cos(radLat) * Math.PI);
  return [lat + dLat, lon + dLon];
}
