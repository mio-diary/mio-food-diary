const BASE_DB_NAME = 'pink-bear-food-diary';
const DB_VERSION = 1;
const STORE = 'entries';
const BLOB_FLAG = '__pbBlob';

// 游客用一个数据库；每个登录账号用各自的数据库，避免同一台电脑上
// 切换账号时看到别人的日记。登录/退出后页面会 reload，boot 时先调 setDbUser。
let dbName = BASE_DB_NAME;
let dbPromise = null;
let dbConn = null;

export function setDbUser(userId) {
  const next = userId ? `${BASE_DB_NAME}-u-${userId}` : BASE_DB_NAME;
  if (next === dbName) return;
  dbName = next;
  if (dbConn) {
    try { dbConn.close(); } catch (err) { /* already closed */ }
  }
  dbConn = null;
  dbPromise = null;
}

export function getDbName() {
  return dbName;
}

function openNamedDB(name) {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('这个浏览器不支持本地存储'));
      return;
    }
    const req = indexedDB.open(name, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'id' });
        store.createIndex('date', 'date', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('打不开本地数据库'));
  });
}

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = openNamedDB(dbName).then((db) => {
    dbConn = db;
    return db;
  });
  return dbPromise;
}

function txStore(db, mode = 'readonly') {
  return db.transaction(STORE, mode).objectStore(STORE);
}

export function uid() {
  if (crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

/* ---------- blob packing ---------------------------------------------
   Safari/WebKit cannot store Blob objects in IndexedDB (put fails with
   "Error preparing Blob/File data"). Store the raw ArrayBuffer instead and
   rebuild a Blob when reading. This also works in Chrome/Firefox.
   -------------------------------------------------------------------- */

function blobToArrayBuffer(blob) {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('读取照片失败'));
    reader.readAsArrayBuffer(blob);
  });
}

async function packPhoto(value) {
  if (!value) return null;
  if (value instanceof Blob) {
    const data = await blobToArrayBuffer(value);
    if (!data || data.byteLength === 0) return null;
    return { [BLOB_FLAG]: 1, type: value.type || 'image/jpeg', data };
  }
  if (value[BLOB_FLAG] && value.data instanceof ArrayBuffer) return value;
  return null;
}

async function packEntry(entry) {
  const out = {};
  for (const [key, value] of Object.entries(entry)) {
    if (key.startsWith('__')) continue;
    if (key === 'food' || key === 'watching') {
      out[key] = await packPhoto(value);
    } else if (key === 'memory') {
      out.memory = [];
      for (const item of (Array.isArray(value) ? value : [])) {
        const packed = await packPhoto(item);
        if (packed) out.memory.push(packed);
      }
    } else {
      out[key] = value;
    }
  }
  return out;
}

async function revivePhoto(value) {
  if (!value) return { blob: null, legacy: false, broken: false };

  // Current format: packed ArrayBuffer.
  if (value[BLOB_FLAG] && value.data instanceof ArrayBuffer) {
    return {
      blob: new Blob([value.data], { type: value.type || 'image/jpeg' }),
      legacy: false,
      broken: false,
    };
  }

  // Legacy format: a Blob stored directly (the old version of the app).
  if (value instanceof Blob) {
    try {
      const data = await blobToArrayBuffer(value);
      if (data && data.byteLength > 0) {
        return {
          blob: new Blob([data], { type: value.type || 'image/jpeg' }),
          legacy: true,
          broken: false,
        };
      }
    } catch (err) {
      // WebKit may not be able to read back a Blob stored by an older version.
    }
    return { blob: null, legacy: true, broken: true };
  }

  return { blob: null, legacy: false, broken: true };
}

async function unpackEntry(raw) {
  const entry = { ...raw };
  let legacy = false;
  let broken = 0;

  const food = await revivePhoto(raw.food);
  legacy = legacy || food.legacy;
  if (food.broken) broken++;
  entry.food = food.blob;

  entry.memory = [];
  for (const item of (Array.isArray(raw.memory) ? raw.memory : [])) {
    const m = await revivePhoto(item);
    legacy = legacy || m.legacy;
    if (m.broken) broken++;
    if (m.blob) entry.memory.push(m.blob);
  }

  const watching = await revivePhoto(raw.watching);
  legacy = legacy || watching.legacy;
  if (watching.broken) broken++;
  entry.watching = watching.blob;

  if (legacy) entry.__legacy = true;
  if (broken) entry.__brokenPhotos = broken;
  return entry;
}

async function unpackMany(raws) {
  const out = [];
  for (const raw of raws) {
    try {
      const entry = await unpackEntry(raw);
      out.push(entry);
      // Migrate old Blob records to the portable ArrayBuffer format.
      if (entry.__legacy && !entry.__brokenPhotos) {
        putEntry(entry).catch((err) => console.warn('照片迁移失败', err));
      }
    } catch (err) {
      console.error('读取一条记录失败', err);
    }
  }
  return out;
}

/* ---------- CRUD ---------- */

export async function putEntry(entry) {
  const db = await openDB();
  const packed = await packEntry(entry);
  return new Promise((resolve, reject) => {
    const req = txStore(db, 'readwrite').put(packed);
    req.onsuccess = () => resolve(entry);
    req.onerror = () => reject(req.error);
  });
}

export async function getEntry(id) {
  const db = await openDB();
  const raw = await new Promise((resolve, reject) => {
    const req = txStore(db).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
  if (!raw) return null;
  return unpackEntry(raw);
}

export async function deleteEntry(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readwrite').objectStore(STORE).delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function getEntriesByDate(date) {
  const db = await openDB();
  const raws = await new Promise((resolve, reject) => {
    const req = txStore(db).index('date').getAll(date);
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
  return unpackMany(raws);
}

export async function getAllEntries() {
  const db = await openDB();
  const raws = await new Promise((resolve, reject) => {
    const req = txStore(db).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
  return unpackMany(raws);
}

export async function countEntries() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).count();
    req.onsuccess = () => resolve(req.result || 0);
    req.onerror = () => reject(req.error);
  });
}

// 读取游客数据库（不切换当前库、不触发旧数据迁移），用于登录后把本机游客日记带进账号。
export async function getGuestEntries() {
  if (dbName === BASE_DB_NAME) return getAllEntries();
  const db = await openNamedDB(BASE_DB_NAME);
  try {
    const raws = await new Promise((resolve, reject) => {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    const out = [];
    for (const raw of raws) {
      try {
        out.push(await unpackEntry(raw));
      } catch (err) {
        console.error('读取游客记录失败', err);
      }
    }
    return out;
  } finally {
    db.close();
  }
}

/* ---------- image processing ---------- */

async function loadBitmap(file) {
  // An <img> decodes more consistently across Safari/Chrome than
  // createImageBitmap, and it applies EXIF orientation in modern browsers.
  const url = URL.createObjectURL(file);
  try {
    return await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('这张照片打不开'));
      img.src = url;
    });
  } finally {
    // Give WebKit plenty of time to finish decoding before releasing the URL.
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}

export async function processImageFile(file) {
  if (!file || !file.type || !file.type.startsWith('image/')) {
    throw new Error('请选择一张图片');
  }
  const src = await loadBitmap(file);
  const sw = src.width || src.naturalWidth;
  const sh = src.height || src.naturalHeight;
  if (!sw || !sh) throw new Error('这张照片打不开');

  const MAX = 1800;
  const scale = Math.min(1, MAX / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * scale));
  const h = Math.max(1, Math.round(sh * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(src, 0, 0, w, h);
  if (src.close) src.close();

  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('照片保存失败'))), 'image/jpeg', 0.86);
  });
  return blob;
}

/* ---------- backup ---------- */

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error('读取照片失败'));
    reader.readAsDataURL(blob);
  });
}

function base64ToBlob(base64, type) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: type || 'image/jpeg' });
}

export async function exportBackup() {
  const entries = await getAllEntries();
  entries.sort((a, b) => String(a.date).localeCompare(String(b.date)) || (a.createdAt - b.createdAt));
  const out = [];
  for (const e of entries) {
    const item = { ...e };
    item.food = e.food ? { type: e.food.type || 'image/jpeg', data: await blobToBase64(e.food) } : null;
    item.memory = [];
    for (const m of (e.memory || [])) {
      item.memory.push({ type: m.type || 'image/jpeg', data: await blobToBase64(m) });
    }
    item.watching = e.watching
      ? { type: e.watching.type || 'image/jpeg', data: await blobToBase64(e.watching) }
      : null;
    out.push(item);
  }
  return {
    app: 'pink-bear-food-diary',
    version: 1,
    exportedAt: new Date().toISOString(),
    entries: out,
  };
}

export async function importBackup(data) {
  if (!data || data.app !== 'pink-bear-food-diary' || !Array.isArray(data.entries)) {
    throw new Error('这不是粉熊美食日记的备份文件');
  }
  let count = 0;
  for (const raw of data.entries) {
    if (!raw || !raw.food || !raw.food.data) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(raw.date))) continue;
    const cropScale = raw.foodCrop ? Number(raw.foodCrop.scale) : NaN;
    const entry = {
      id: raw.id || uid(),
      date: raw.date,
      slot: Number.isInteger(raw.slot) ? Math.max(0, Math.min(2, raw.slot)) : 0,
      createdAt: Number(raw.createdAt) || Date.now(),
      food: base64ToBlob(raw.food.data, raw.food.type),
      foodCrop: raw.foodCrop && Number.isFinite(Number(raw.foodCrop.x)) && Number.isFinite(Number(raw.foodCrop.y))
        ? {
            x: Math.max(0, Math.min(100, Number(raw.foodCrop.x))),
            y: Math.max(0, Math.min(100, Number(raw.foodCrop.y))),
            scale: Number.isFinite(cropScale) ? Math.max(1, Math.min(3.5, cropScale)) : 1,
          }
        : null,
      rating: Math.max(0, Math.min(5, Number(raw.rating) || 0)),
      review: String(raw.review || '').slice(0, 120),
      memoryNote: String(raw.memoryNote || '').slice(0, 120),
      watchingNote: String(raw.watchingNote || '').slice(0, 120),
      memory: [],
      watching: raw.watching && raw.watching.data
        ? base64ToBlob(raw.watching.data, raw.watching.type)
        : null,
      place: raw.place && Number.isFinite(Number(raw.place.lat)) && Number.isFinite(Number(raw.place.lon))
        ? {
            name: String(raw.place.name || '未命名地点').slice(0, 80),
            address: String(raw.place.address || '').slice(0, 200),
            lat: Number(raw.place.lat),
            lon: Number(raw.place.lon),
          }
        : null,
    };
    for (const m of (Array.isArray(raw.memory) ? raw.memory : [])) {
      if (m && m.data) entry.memory.push(base64ToBlob(m.data, m.type));
    }
    await putEntry(entry);
    count++;
  }
  return count;
}
