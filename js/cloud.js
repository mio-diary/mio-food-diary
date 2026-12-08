import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { getAllEntries, getEntry, putEntry, setDbUser } from './db.js';

/* =========================================================
   Supabase client / session
   ========================================================= */

const createClient = window.supabase && window.supabase.createClient;
export const sb = createClient
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storageKey: 'mio-auth',
      },
    })
  : null;

const BUCKET = 'food-photos';
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

let session = null;
let profile = null;
let booting = true;
let syncing = false;
let lastSyncAt = 0;
let lastError = null;
let syncPromise = null;
let queueTimer = null;
const pending = new Map();
const listeners = new Set();

export function onAuthChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit() {
  for (const fn of listeners) {
    try { fn(); } catch (err) { console.error(err); }
  }
}

export function getSession() {
  return session;
}
export function isLoggedIn() {
  return !!session;
}
export function getUserId() {
  return session?.user?.id || null;
}
export function getUserEmail() {
  return session?.user?.email || '';
}
export function getProfile() {
  return profile;
}
export function getDisplayName() {
  if (profile && profile.display_name) return profile.display_name;
  if (session?.user?.email) return session.user.email.split('@')[0];
  return '我';
}
export function getSyncState() {
  return { syncing, lastSyncAt, lastError };
}

function setError(err) {
  lastError = err ? String(err.message || err) : null;
}

function friendlyAuthError(err) {
  const msg = String((err && err.message) || err || '');
  const table = [
    ['Invalid login credentials', '邮箱或密码不对，再试一次'],
    ['Email not confirmed', '邮箱还没确认，先去收件箱点确认链接'],
    ['User already registered', '这个邮箱已经注册过了，直接登录就行'],
    ['Password should be at least 6 characters', '密码至少要 6 位'],
    ['Email rate limit exceeded', '邮件发得太频繁了，等一会儿再试'],
    ['For security purposes, you can only request this after', '操作太频繁了，等几十秒再试'],
    ['Failed to fetch', '网络连不上 Supabase，检查一下网络'],
    ['Invalid email', '邮箱格式看起来不对'],
  ];
  for (const [needle, text] of table) {
    if (msg.includes(needle)) return text;
  }
  return msg || '操作失败了，稍后再试';
}

async function loadProfile() {
  if (!sb || !session) {
    profile = null;
    return null;
  }
  try {
    const { data, error } = await sb
      .from('profiles')
      .select('display_name, language')
      .eq('id', session.user.id)
      .maybeSingle();
    if (error) throw error;
    profile = data || null;
  } catch (err) {
    console.warn('读取昵称失败', err);
    profile = null;
  }
  return profile;
}

export async function initAuth() {
  if (!sb) {
    booting = false;
    return null;
  }

  try {
    const { data } = await sb.auth.getSession();
    session = data.session || null;
  } catch (err) {
    console.warn('读取登录状态失败', err);
    session = null;
  }
  setDbUser(session?.user?.id || null);
  if (session) await loadProfile();

  sb.auth.onAuthStateChange((event, next) => {
    session = next || null;

    if (event === 'PASSWORD_RECOVERY') {
      try { localStorage.setItem('mio-recovery', '1'); } catch (err) { /* ignore */ }
      setTimeout(() => location.reload(), 120);
      return;
    }

    if (event === 'SIGNED_OUT') {
      setDbUser(null);
      profile = null;
      setTimeout(() => location.reload(), 120);
      return;
    }

    if (event === 'SIGNED_IN') {
      if (booting) return;
      setDbUser(session?.user?.id || null);
      setTimeout(() => location.reload(), 120);
      return;
    }

    if (session) {
      setDbUser(session.user.id);
      setTimeout(() => { loadProfile().then(emit); }, 0);
    }
    emit();
  });

  booting = false;
  emit();
  return session;
}

/* =========================================================
   auth actions
   ========================================================= */

function redirectTo() {
  return location.origin + location.pathname;
}

export async function signUp(email, password, displayName) {
  if (!sb) throw new Error('云端还没有配置好');
  const cleanEmail = String(email || '').trim();
  const name = String(displayName || '').trim().slice(0, 20);
  const { data, error } = await sb.auth.signUp({
    email: cleanEmail,
    password,
    options: {
      data: name ? { display_name: name } : {},
      emailRedirectTo: redirectTo(),
    },
  });
  if (error) throw error;
  return data;
}

export async function signIn(email, password) {
  if (!sb) throw new Error('云端还没有配置好');
  const { data, error } = await sb.auth.signInWithPassword({
    email: String(email || '').trim(),
    password,
  });
  if (error) throw error;
  session = data.session || null;
  if (session) await loadProfile();
  emit();
  return data;
}

export async function signOut() {
  if (!sb) return;
  try {
    await sb.auth.signOut();
  } finally {
    session = null;
    profile = null;
    setDbUser(null);
    emit();
  }
}

export async function requestPasswordReset(email) {
  if (!sb) throw new Error('云端还没有配置好');
  const { error } = await sb.auth.resetPasswordForEmail(String(email || '').trim(), {
    redirectTo: redirectTo(),
  });
  if (error) throw error;
}

export async function updatePassword(newPassword) {
  if (!sb) throw new Error('云端还没有配置好');
  const { error } = await sb.auth.updateUser({ password: newPassword });
  if (error) throw error;
}

export async function updateDisplayName(name) {
  if (!sb || !session) throw new Error('还没有登录');
  const clean = String(name || '').trim().slice(0, 20);
  if (!clean) throw new Error('昵称不能为空');

  const { error } = await sb
    .from('profiles')
    .upsert({ id: session.user.id, display_name: clean }, { onConflict: 'id' });
  if (error) throw error;

  try {
    await sb.auth.updateUser({ data: { display_name: clean } });
  } catch (err) {
    console.warn('同步昵称到登录信息失败', err);
  }

  if (!profile) profile = {};
  profile.display_name = clean;
  emit();
  return clean;
}

/* =========================================================
   photos: Storage
   ========================================================= */

function photoType(blob) {
  return PHOTO_TYPES.includes(blob && blob.type) ? blob.type : 'image/jpeg';
}

function extFor(blob) {
  const type = photoType(blob);
  if (type === 'image/png') return 'png';
  if (type === 'image/webp') return 'webp';
  return 'jpg';
}

async function uploadPhoto(path, blob) {
  const { error } = await sb.storage.from(BUCKET).upload(path, blob, {
    upsert: true,
    contentType: photoType(blob),
    cacheControl: '3600',
  });
  if (error) throw error;
  return path;
}

async function downloadPhoto(path) {
  const { data, error } = await sb.storage.from(BUCKET).download(path);
  if (error) throw error;
  return data;
}

async function removePhotos(paths) {
  if (!paths || !paths.length) return;
  const { error } = await sb.storage.from(BUCKET).remove(paths);
  if (error) console.warn('清理旧照片失败', error);
}

/* =========================================================
   sync: local IndexedDB <-> Supabase
   ========================================================= */

async function markSynced(id, patch, pushedUpdatedAt) {
  const latest = await getEntry(id);
  if (!latest) return;
  const latestUpdated = latest.updatedAt || latest.createdAt || 0;
  const next = { ...latest };
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) next[key] = value;
  }
  // 上传过程中用户又改了：保留新的照片改动，下一次同步再传。
  if (latestUpdated > pushedUpdatedAt && latest.photoDirty) next.photoDirty = true;
  await putEntry(next);
}

async function pushEntry(entry, uid) {
  if (!entry || !entry.food) return;

  const localUpdated = entry.updatedAt || entry.createdAt || 0;
  let foodPath = entry.foodPath || null;
  let watchingPath = entry.watchingPath || null;
  let memoryPaths = Array.isArray(entry.memoryPaths) ? entry.memoryPaths.slice() : [];
  const memory = Array.isArray(entry.memory) ? entry.memory : [];

  const needPhotos =
    entry.photoDirty === true ||
    !foodPath ||
    memoryPaths.length !== memory.length ||
    (!!entry.watching !== !!watchingPath);

  if (needPhotos) {
    const nextFood = `${uid}/${entry.id}/food.${extFor(entry.food)}`;
    await uploadPhoto(nextFood, entry.food);
    if (foodPath && foodPath !== nextFood) await removePhotos([foodPath]);
    foodPath = nextFood;

    const nextMemory = [];
    for (let i = 0; i < memory.length; i++) {
      const path = `${uid}/${entry.id}/memory-${i + 1}.${extFor(memory[i])}`;
      await uploadPhoto(path, memory[i]);
      nextMemory.push(path);
    }
    const stale = memoryPaths.filter((path) => !nextMemory.includes(path));
    if (stale.length) await removePhotos(stale);
    memoryPaths = nextMemory;

    if (entry.watching) {
      const nextWatch = `${uid}/${entry.id}/watching.${extFor(entry.watching)}`;
      await uploadPhoto(nextWatch, entry.watching);
      if (watchingPath && watchingPath !== nextWatch) await removePhotos([watchingPath]);
      watchingPath = nextWatch;
    } else if (watchingPath) {
      await removePhotos([watchingPath]);
      watchingPath = null;
    }
  }

  const row = {
    id: entry.id,
    user_id: uid,
    date: entry.date,
    slot: entry.slot,
    created_at: new Date(entry.createdAt || Date.now()).toISOString(),
    rating: Number(entry.rating) || 0,
    review: entry.review || '',
    food_crop: entry.foodCrop || null,
    memory_note: entry.memoryNote || '',
    watching_note: entry.watchingNote || '',
    place: entry.place || null,
    food_path: foodPath,
    memory_paths: memoryPaths,
    watching_path: watchingPath,
  };

  const { data, error } = await sb
    .from('entries')
    .upsert(row, { onConflict: 'id' })
    .select('updated_at')
    .single();
  if (error) throw error;

  const patch = {
    foodPath,
    memoryPaths,
    watchingPath,
    syncedAt: Date.now(),
    cloudUpdatedAt: data.updated_at,
  };
  if (needPhotos) patch.photoDirty = false;
  await markSynced(entry.id, patch, localUpdated);
}

async function pullEntry(row, local) {
  const memoryPaths = Array.isArray(row.memory_paths) ? row.memory_paths : [];
  const now = Date.now();
  const entry = {
    id: row.id,
    date: row.date,
    slot: row.slot,
    createdAt: Date.parse(row.created_at) || now,
    // updatedAt / syncedAt 都用本机时钟，只用来判断“本地有没有新改动”；
    // 云端版本用 cloudUpdatedAt 单独记录，避免两边的时钟差造成反复上传。
    updatedAt: now,
    syncedAt: now,
    rating: Number(row.rating) || 0,
    review: row.review || '',
    foodCrop: row.food_crop || null,
    memoryNote: row.memory_note || '',
    watchingNote: row.watching_note || '',
    place: row.place || null,
    foodPath: row.food_path || null,
    memoryPaths,
    watchingPath: row.watching_path || null,
    cloudUpdatedAt: row.updated_at,
    photoDirty: false,
    food: null,
    memory: [],
    watching: null,
  };

  let failed = false;

  if (local && local.food && local.foodPath === entry.foodPath) {
    entry.food = local.food;
  } else if (entry.foodPath) {
    try {
      entry.food = await downloadPhoto(entry.foodPath);
    } catch (err) {
      console.warn('下载照片失败', err);
      failed = true;
    }
  }

  const sameMemory = local && (local.memoryPaths || []).join('|') === memoryPaths.join('|');
  if (sameMemory) {
    entry.memory = (local.memory || []).slice();
  } else if (memoryPaths.length) {
    for (const path of memoryPaths) {
      try {
        const blob = await downloadPhoto(path);
        if (blob) entry.memory.push(blob);
      } catch (err) {
        console.warn('下载 Memory 图片失败', err);
        failed = true;
      }
    }
  }

  if (local && local.watching && local.watchingPath === entry.watchingPath) {
    entry.watching = local.watching;
  } else if (entry.watchingPath) {
    try {
      entry.watching = await downloadPhoto(entry.watchingPath);
    } catch (err) {
      console.warn('下载电子榨菜失败', err);
      failed = true;
    }
  }

  // 有照片没下载成功时留一个标记，下次同步会重试。
  if (failed) entry.cloudUpdatedAt = null;
  await putEntry(entry);
}

export async function syncAll() {
  if (!sb || !session) return { ok: false, reason: 'no-session' };
  if (syncPromise) return syncPromise;

  syncing = true;
  setError(null);
  emit();

  syncPromise = (async () => {
    const uid = session.user.id;
    let pushed = 0;
    let pulled = 0;
    let failed = 0;

    try {
      // 1) 本地有改动（或第一次登录）的记录先上传
      const locals = await getAllEntries();
      for (const entry of locals) {
        if (!entry.food) continue;
        const localUpdated = entry.updatedAt || entry.createdAt || 0;
        const dirty =
          entry.photoDirty === true ||
          !entry.foodPath ||
          !entry.syncedAt ||
          localUpdated > entry.syncedAt;
        if (!dirty) continue;
        try {
          await pushEntry(entry, uid);
          pushed++;
        } catch (err) {
          failed++;
          setError(err);
          console.warn('上传日记失败', err);
        }
      }

      // 2) 云端有、本地没有 / 云端更新的，拉下来
      const { data: rows, error } = await sb
        .from('entries')
        .select('*')
        .order('updated_at', { ascending: true });
      if (error) throw error;

      const localMap = new Map((await getAllEntries()).map((e) => [e.id, e]));
      for (const row of rows) {
        const local = localMap.get(row.id);
        const remoteTs = Date.parse(row.updated_at) || 0;
        const localCloudTs = local && local.cloudUpdatedAt ? Date.parse(local.cloudUpdatedAt) : 0;
        const localDirty =
          !!local &&
          (local.photoDirty === true ||
            !local.syncedAt ||
            (local.updatedAt || 0) > local.syncedAt);

        if (!local) {
          try {
            await pullEntry(row);
            pulled++;
          } catch (err) {
            failed++;
            setError(err);
            console.warn('下载日记失败', err);
          }
        } else if (remoteTs > localCloudTs && !localDirty) {
          try {
            await pullEntry(row, local);
            pulled++;
          } catch (err) {
            failed++;
            setError(err);
            console.warn('更新日记失败', err);
          }
        }
      }

      lastSyncAt = Date.now();
      if (!failed) setError(null);
      return { ok: failed === 0, pushed, pulled, failed };
    } catch (err) {
      setError(err);
      console.warn('同步失败', err);
      return { ok: false, pushed, pulled, failed: failed + 1, error: err };
    } finally {
      syncing = false;
      syncPromise = null;
      emit();
    }
  })();

  return syncPromise;
}

export async function deleteEntryCloud(entry) {
  if (!sb || !session || !entry) return;
  const { error } = await sb.from('entries').delete().eq('id', entry.id);
  if (error) throw error;

  const paths = [
    entry.foodPath,
    entry.watchingPath,
    ...(Array.isArray(entry.memoryPaths) ? entry.memoryPaths : []),
  ].filter(Boolean);
  if (paths.length) await removePhotos(paths);
}

export function queueSyncEntry(entry) {
  if (!sb || !session || !entry) return;
  pending.set(entry.id, entry);
  clearTimeout(queueTimer);
  queueTimer = setTimeout(flushQueue, 900);
}

export function cancelSyncEntry(id) {
  pending.delete(id);
  if (!pending.size) clearTimeout(queueTimer);
}

async function flushQueue() {
  if (!sb || !session) return;
  if (syncPromise) {
    try { await syncPromise; } catch (err) { /* ignore */ }
  }
  const uid = session?.user?.id;
  if (!uid) return;
  const items = Array.from(pending.values());
  pending.clear();
  if (!items.length) return;

  for (const entry of items) {
    try {
      await pushEntry(entry, uid);
    } catch (err) {
      setError(err);
      console.warn('自动同步失败', err);
    }
  }
  emit();
}

/* =========================================================
   visits
   ========================================================= */

function visitorId() {
  try {
    let id = localStorage.getItem('mio-visitor-id');
    if (!id) {
      id = (crypto && crypto.randomUUID) ? crypto.randomUUID() : `v-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem('mio-visitor-id', id);
    }
    return id;
  } catch (err) {
    return null;
  }
}

export async function logVisit(screen = 'opening') {
  if (!sb) return;
  try {
    await sb.from('visits').insert({
      user_id: session?.user?.id || null,
      visitor_id: visitorId(),
      screen: String(screen).slice(0, 40),
      path: location.pathname.slice(0, 300),
      referrer: document.referrer ? document.referrer.slice(0, 500) : null,
      user_agent: navigator.userAgent.slice(0, 500),
      language: navigator.language || null,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
    });
  } catch (err) {
    // 访问记录失败不能影响日记本身
    console.warn('访问记录写入失败', err);
  }
}

/* =========================================================
   misc
   ========================================================= */

export { friendlyAuthError };
