import { db, uid } from './db.js';

// Condition scale, ordered by urgency. `null` status = not inspected yet.
export const STATUSES = [
  { code: 'IMM',  label: 'Immediate Risk', short: 'RISK',    color: '#b91c1c', fill: 'FFFCA5A5', text: '#fff', rank: 1, photo: true,  hint: 'Unsafe now — restrict use / tape off' },
  { code: 'REP',  label: 'Replace',        short: 'REPLACE', color: '#ea580c', fill: 'FFFED7AA', text: '#fff', rank: 2, photo: true,  hint: 'Cracked or distressed — schedule replacement' },
  { code: 'MON',  label: 'Monitor',        short: 'MONITOR', color: '#ca8a04', fill: 'FFFEF08A', text: '#111', rank: 3, photo: false, hint: 'Minor wear — recheck next cycle' },
  { code: 'REV',  label: 'Needs Review',   short: 'REVIEW',  color: '#6b7280', fill: 'FFE5E7EB', text: '#fff', rank: 4, photo: false, hint: 'Could not assess / second opinion' },
  { code: 'GOOD', label: 'Good',           short: 'GOOD',    color: '#15803d', fill: 'FFBBF7D0', text: '#fff', rank: 5, photo: false, hint: 'Sound, no action' },
  { code: 'NEW',  label: 'New / Replaced', short: 'NEW',     color: '#1d4ed8', fill: 'FFBFDBFE', text: '#fff', rank: 6, photo: false, hint: 'Recently replaced tread' },
];
export const STATUS = Object.fromEntries(STATUSES.map(s => [s.code, s]));
export const NOT_INSPECTED = { code: '', label: 'Not inspected', short: '—', color: '#d1d5db', fill: 'FFFFFFFF', rank: 9 };
export const statusOf = code => STATUS[code] || NOT_INSPECTED;

export const ISSUES = [
  'Cracked', 'Spalled / chipped', 'Broken nosing', 'Loose / rocking',
  'Exposed rebar', 'Rusted pan / stringer', 'Trip hazard', 'Water damage', 'Other',
];

const now = () => new Date().toISOString();
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export function blankTread(n) {
  return { n, status: '', issues: [], note: '', photoIds: [], updatedAt: null };
}

export function tally(staircase) {
  const t = { total: staircase.treads.length, inspected: 0, photos: 0 };
  STATUSES.forEach(s => { t[s.code] = 0; });
  staircase.treads.forEach(tr => {
    if (tr.status) { t.inspected++; t[tr.status]++; }
    t.photos += tr.photoIds.length;
  });
  return t;
}

// ---------- properties ----------
export async function listProperties() {
  const props = await db.all('properties');
  return props.filter(p => !p.deleted).sort((a, b) => a.name.localeCompare(b.name));
}

export async function addProperty(name) {
  const clean = name.trim();
  const existing = (await listProperties()).find(p => p.name.toLowerCase() === clean.toLowerCase());
  if (existing) return existing;
  // Same name -> same id on every device, so two phones never create competing copies of one property.
  const slug = clean.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  const id = slug ? 'p_' + slug : uid('p_');
  const prior = await db.get('properties', id);
  if (prior) { prior.deleted = false; prior.updatedAt = now(); prior.dirty = true; await db.put('properties', prior); return prior; }
  const p = { id, name: clean, createdAt: now(), updatedAt: now(), dirty: true };
  await db.put('properties', p);
  return p;
}

// ---------- staircases ----------
export async function listStaircases(propertyId) {
  const rows = await db.byIndex('staircases', 'propertyId', propertyId);
  return rows.filter(r => !r.deleted).sort(compareStair);
}

export function compareStair(a, b) {
  const nat = (x, y) => String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' });
  return nat(a.building, b.building) || nat(a.unit, b.unit) || nat(a.inspectedOn, b.inspectedOn);
}

export async function createStaircase(fields) {
  const count = Math.max(1, Math.min(200, parseInt(fields.treadCount, 10) || 1));
  const s = {
    id: uid('s_'),
    propertyId: fields.propertyId,
    building: fields.building.trim(),
    unit: fields.unit.trim(),
    periodLabel: (fields.periodLabel || '').trim(),
    inspectedOn: fields.inspectedOn || today(),
    inspector: (fields.inspector || '').trim(),
    notes: (fields.notes || '').trim(),
    treads: Array.from({ length: count }, (_, i) => blankTread(i + 1)),
    createdAt: now(),
    updatedAt: now(),
    dirty: true,
  };
  await db.put('staircases', s);
  return s;
}

export async function saveStaircase(s) {
  s.updatedAt = now();
  s.dirty = true;
  await db.put('staircases', s);
  return s;
}

export function setTreadCount(s, count) {
  count = Math.max(1, Math.min(200, count));
  while (s.treads.length < count) s.treads.push(blankTread(s.treads.length + 1));
  if (s.treads.length > count) s.treads.length = count;
}

export async function deleteStaircase(s) {
  s.deleted = true;
  await saveStaircase(s);
}

// ---------- photos ----------
const FULL_MAX = 1600;
const THUMB_MAX = 480;

async function decode(file) {
  if ('createImageBitmap' in window) {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { /* fall through */ }
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not read that image'));
    img.src = URL.createObjectURL(file);
  });
}

function draw(src, max, quality) {
  const w0 = src.width || src.naturalWidth, h0 = src.height || src.naturalHeight;
  const scale = Math.min(1, max / Math.max(w0, h0));
  const w = Math.round(w0 * scale), h = Math.round(h0 * scale);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d').drawImage(src, 0, 0, w, h);
  return new Promise(res => c.toBlob(b => res({ blob: b, w, h }), 'image/jpeg', quality));
}

export async function makePhotoBlobs(fileOrBlob) {
  const src = await decode(fileOrBlob);
  const full = await draw(src, FULL_MAX, 0.78);
  const thumb = await draw(src, THUMB_MAX, 0.72);
  if (src.close) src.close();
  return { full, thumb };
}

export async function addPhoto(staircase, treadIdx, file) {
  const { full, thumb } = await makePhotoBlobs(file);
  const photo = {
    id: uid('ph_'),
    staircaseId: staircase.id,
    tread: staircase.treads[treadIdx].n,
    blob: full.blob, w: full.w, h: full.h,
    thumb: thumb.blob, tw: thumb.w, th: thumb.h,
    takenAt: now(),
    synced: false,
  };
  await db.put('photos', photo);
  staircase.treads[treadIdx].photoIds.push(photo.id);
  staircase.treads[treadIdx].updatedAt = now();
  await saveStaircase(staircase);
  return photo;
}

export async function removePhoto(staircase, treadIdx, photoId) {
  const t = staircase.treads[treadIdx];
  t.photoIds = t.photoIds.filter(id => id !== photoId);
  t.updatedAt = now();
  await saveStaircase(staircase);
  // Keep the blob so a sync from another device can't resurrect a broken reference;
  // it is simply no longer referenced by the tread.
}

export const getPhoto = id => db.get('photos', id);

// ---------- settings ----------
export const DEFAULT_SETTINGS = {
  company: 'Vegas Weld-It! LLC',
  license: 'NV Contractor Lic. #0093995 · C-14c Ornamental Metal · Bid limit $150,000',
  contact: 'info@vegasweldit.com · 702-759-9083 · www.vegasweldit.com',
  inspector: '',
  syncEnabled: true,
};
export async function getSettings() {
  return { ...DEFAULT_SETTINGS, ...(await db.getMeta('settings', {})) };
}
export const saveSettings = s => db.setMeta('settings', s);

// ---------- one-time migration from the old localStorage app ----------
const OLD_MAP = { PASS: 'GOOD', C: 'REP', N: 'NEW', MON: 'MON', HSW: 'IMM' };

export async function migrateLegacy() {
  if (await db.getMeta('legacyMigrated')) return 0;
  let oldProps, oldRecs;
  try {
    oldProps = JSON.parse(localStorage.getItem('vw_stair_properties') || '[]');
    oldRecs = JSON.parse(localStorage.getItem('vw_stair_records') || '[]');
  } catch (e) { oldProps = []; oldRecs = []; }

  let moved = 0;
  const propIdMap = {};
  for (const op of oldProps) {
    const p = await addProperty(op.name || op.id);
    propIdMap[op.id] = p.id;
  }
  for (const r of oldRecs) {
    if (!propIdMap[r.propertyId]) propIdMap[r.propertyId] = (await addProperty(r.propertyId)).id;
    const s = await createStaircase({
      propertyId: propIdMap[r.propertyId],
      building: String(r.building || ''), unit: String(r.unit || ''),
      periodLabel: r.periodLabel, inspectedOn: r.inspectedOn, inspector: r.inspector,
      notes: r.notes, treadCount: (r.treads || []).length || r.stepCount || 1,
    });
    s.notes = (s.notes ? s.notes + ' ' : '') + '(Imported from old app — PASS was the old default, so "Good" treads should be re-verified.)';
    for (let i = 0; i < (r.treads || []).length; i++) {
      const ot = r.treads[i];
      s.treads[i].status = OLD_MAP[ot.condition] || '';
      s.treads[i].note = ot.notes || '';
      for (const dataUrl of (ot.photos || [])) {
        try {
          const blob = await (await fetch(dataUrl)).blob();
          await addPhoto(s, i, blob);
        } catch (e) { /* skip unreadable photo */ }
      }
    }
    await saveStaircase(s);
    moved++;
  }
  // Old keys are left in place on purpose as a safety copy.
  await db.setMeta('legacyMigrated', { at: now(), staircases: moved });
  return moved;
}
