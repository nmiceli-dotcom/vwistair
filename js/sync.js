// Optional cloud backup/sync. The app never depends on it: if the device is
// offline, the function isn't deployed, or the site password has expired,
// work simply stays on the device and syncs next time a connection is good.
import { db } from './db.js';
import { makePhotoBlobs } from './model.js';

const API = '/api/sync';
let running = null;
let listeners = [];
let state = { status: 'idle', message: '', lastSync: null, pending: 0 };

export function onSyncState(fn) { listeners.push(fn); fn(state); }
function set(patch) { state = { ...state, ...patch }; listeners.forEach(fn => fn(state)); }

export async function pendingCount() {
  const [props, stairs, photos] = await Promise.all([db.all('properties'), db.all('staircases'), db.all('photos')]);
  return props.filter(p => p.dirty).length + stairs.filter(s => s.dirty).length + photos.filter(p => !p.synced).length;
}

export async function refreshPending() {
  set({ pending: await pendingCount(), lastSync: await db.getMeta('lastSync') });
}

async function api(path, opts = {}) {
  const res = await fetch(API + path, { cache: 'no-store', credentials: 'same-origin', ...opts });
  if (res.status === 401 || res.status === 403) throw Object.assign(new Error('auth'), { code: 'auth' });
  if (res.status === 404 && path === '/manifest') throw Object.assign(new Error('nofunction'), { code: 'nofunction' });
  const type = res.headers.get('content-type') || '';
  if (!res.ok) throw new Error(`Sync error ${res.status}`);
  if (path === '/manifest' && !type.includes('json')) throw Object.assign(new Error('auth'), { code: 'auth' }); // password page came back
  return res;
}

export function syncNow({ quiet = false } = {}) {
  if (running) return running;
  running = doSync(quiet).finally(() => { running = null; });
  return running;
}

async function doSync(quiet) {
  const settings = await db.getMeta('settings', {});
  if (settings.syncEnabled === false) { set({ status: 'off', message: 'Cloud backup off' }); return; }
  if (!navigator.onLine) { set({ status: 'offline', message: 'Offline — saved on this device' }); await refreshPending(); return; }
  set({ status: 'syncing', message: 'Syncing…' });
  try {
    const manifest = await (await api('/manifest')).json();
    const remoteStairs = manifest.staircases || {};
    const remotePhotos = new Set(manifest.photos || []);

    // ---- push properties ----
    const props = await db.all('properties');
    const remoteProps = Object.fromEntries((manifest.properties || []).map(p => [p.id, p]));
    for (const p of props) {
      const r = remoteProps[p.id];
      if (p.dirty && (!r || (p.updatedAt || '') >= (r.updatedAt || ''))) {
        const { dirty, ...clean } = p;
        await api('/property/' + encodeURIComponent(p.id), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(clean) });
      }
      if (p.dirty) await clearDirty('properties', p);
    }
    // ---- pull properties ----
    for (const r of Object.values(remoteProps)) {
      const cur = await db.get('properties', r.id);
      if (!cur || (r.updatedAt || '') > (cur.updatedAt || '')) await db.put('properties', { ...r, dirty: false });
    }

    // ---- push photos first so staircase records never point at missing images ----
    const photos = await db.all('photos');
    let n = 0;
    for (const p of photos) {
      if (remotePhotos.has(p.id)) { if (!p.synced) await db.put('photos', { ...p, synced: true }); continue; }
      set({ message: `Uploading photos ${++n}…` });
      await api('/photo/' + encodeURIComponent(p.id), {
        method: 'PUT',
        headers: { 'content-type': 'image/jpeg', 'x-photo-meta': JSON.stringify({ staircaseId: p.staircaseId, tread: p.tread, takenAt: p.takenAt, w: p.w, h: p.h }) },
        body: p.blob,
      });
      await db.put('photos', { ...p, synced: true });
    }

    // ---- push staircases ----
    const stairs = await db.all('staircases');
    for (const s of stairs) {
      const remoteAt = remoteStairs[s.id];
      if (s.dirty && (!remoteAt || (s.updatedAt || '') >= remoteAt)) {
        const { dirty, ...clean } = s;
        await api('/staircase/' + encodeURIComponent(s.id), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(clean) });
      }
      if (s.dirty) await clearDirty('staircases', s);
    }

    // ---- pull newer staircases + any photos they reference ----
    let pulled = 0;
    for (const [id, remoteAt] of Object.entries(remoteStairs)) {
      const cur = await db.get('staircases', id);
      if (cur && (cur.updatedAt || '') >= remoteAt) continue;
      const s = await (await api('/staircase/' + encodeURIComponent(id))).json();
      for (const t of s.treads || []) {
        for (const pid of t.photoIds || []) {
          if (await db.get('photos', pid)) continue;
          set({ message: 'Downloading photos…' });
          const res = await api('/photo/' + encodeURIComponent(pid));
          const blob = await res.blob();
          const meta = JSON.parse(res.headers.get('x-photo-meta') || '{}');
          const { thumb } = await makePhotoBlobs(blob);
          await db.put('photos', { id: pid, staircaseId: id, tread: t.n, blob, w: meta.w, h: meta.h, thumb: thumb.blob, tw: thumb.w, th: thumb.h, takenAt: meta.takenAt, synced: true });
        }
      }
      const latest = await db.get('staircases', id);
      if (latest && cur && latest.updatedAt !== cur.updatedAt) continue; // edited mid-sync; keep local, push next round
      await db.put('staircases', { ...s, dirty: false });
      pulled++;
    }

    const at = new Date().toISOString();
    await db.setMeta('lastSync', at);
    set({ status: 'synced', message: 'Backed up', lastSync: at, pulled });
  } catch (e) {
    if (e.code === 'auth') set({ status: 'auth', message: 'Saved on device — sign in online to back up' });
    else if (e.code === 'nofunction') set({ status: 'local', message: 'Saved on this device' });
    else set({ status: 'error', message: 'Saved on device — backup will retry' });
    if (!quiet) console.warn('sync failed', e);
  }
  await refreshPending();
}

// Only clear the dirty flag if nobody edited the record while we were uploading it.
async function clearDirty(store, sent) {
  const latest = await db.get(store, sent.id);
  if (latest && latest.updatedAt === sent.updatedAt) await db.put(store, { ...latest, dirty: false });
}

let timer = null;
export function scheduleSync(delay = 4000) {
  clearTimeout(timer);
  timer = setTimeout(() => syncNow({ quiet: true }), delay);
}

export function startAutoSync() {
  window.addEventListener('online', () => scheduleSync(1500));
  window.addEventListener('offline', () => set({ status: 'offline', message: 'Offline — saved on this device' }));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') scheduleSync(1500); });
  setInterval(() => syncNow({ quiet: true }), 120000);
  scheduleSync(800);
}
