import { db, requestPersistence, storageEstimate } from './db.js';
import {
  STATUSES, STATUS, ISSUES, statusOf, tally, listProperties, addProperty, listStaircases, createStaircase,
  saveStaircase, setTreadCount, deleteStaircase, addPhoto, removePhoto, getPhoto, getSettings, saveSettings, migrateLegacy,
} from './model.js';
import { buildWorkbook, buildPhotoZip, filterStaircases, download, buildBackup, restoreBackup } from './export.js';
import { syncNow, scheduleSync, startAutoSync, onSyncState, refreshPending } from './sync.js';

const $ = sel => document.querySelector(sel);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = {
  properties: [], propertyId: null, staircases: [], current: null,
  filter: '', search: '', settings: null, editing: null,
};
const urlCache = new Map();

// ------------------------------------------------------------ utilities
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), ms);
}

async function thumbUrl(id) {
  if (urlCache.has(id)) return urlCache.get(id);
  const p = await getPhoto(id);
  if (!p) return null;
  const url = URL.createObjectURL(p.thumb || p.blob);
  urlCache.set(id, url);
  return url;
}

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function fillDatalist(id, values) {
  $(id).innerHTML = [...new Set(values.filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true }))
    .map(v => `<option value="${esc(v)}"></option>`).join('');
}

function openDialog(d) { if (!d.open) d.showModal(); }
document.addEventListener('click', e => {
  const close = e.target.closest('[data-close]');
  if (close) close.closest('dialog').close();
});

// ------------------------------------------------------------ properties
async function loadProperties() {
  state.properties = await listProperties();
  if (!state.properties.length) state.properties = [await addProperty('Spanish Palms')];
  const saved = await db.getMeta('currentProperty');
  state.propertyId = state.properties.some(p => p.id === saved) ? saved : state.properties[0].id;
  await db.setMeta('currentProperty', state.propertyId);
  renderPropertySelect();
}

function renderPropertySelect() {
  $('#property').innerHTML = state.properties.map(p => `<option value="${esc(p.id)}" ${p.id === state.propertyId ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
}

$('#property').addEventListener('change', async e => {
  state.propertyId = e.target.value;
  state.filter = '';
  await db.setMeta('currentProperty', state.propertyId);
  await renderHome();
});

$('#add-property').addEventListener('click', async () => {
  const name = prompt('New property name (e.g. HOA or community name):');
  if (!name || !name.trim()) return;
  const p = await addProperty(name);
  state.properties = await listProperties();
  state.propertyId = p.id;
  await db.setMeta('currentProperty', p.id);
  renderPropertySelect();
  await renderHome();
  scheduleSync();
});

// ------------------------------------------------------------ home view
async function renderHome() {
  state.staircases = await listStaircases(state.propertyId);
  const all = state.staircases;
  fillDatalist('#dl-buildings', all.map(s => s.building));
  fillDatalist('#dl-units', all.map(s => s.unit));
  fillDatalist('#dl-periods', all.map(s => s.periodLabel));
  fillDatalist('#dl-inspectors', [...all.map(s => s.inspector), state.settings.inspector]);

  // totals chips (act as filters)
  const tot = { total: 0, inspected: 0 };
  STATUSES.forEach(s => { tot[s.code] = 0; });
  const tallies = new Map(all.map(s => [s.id, tally(s)]));
  tallies.forEach(t => { tot.total += t.total; tot.inspected += t.inspected; STATUSES.forEach(s => { tot[s.code] += t[s.code]; }); });
  const chip = (code, label, n, color) => `<button type="button" class="chip ${state.filter === code ? 'on' : ''}" data-filter="${code}" style="--c:${color}" aria-pressed="${state.filter === code}"><b>${n}</b><span>${label}</span></button>`;
  $('#totals').innerHTML =
    STATUSES.map(s => chip(s.code, s.label, tot[s.code], s.color)).join('') +
    chip('TODO', 'Not done', tot.total - tot.inspected, '#9ca3af');

  // list
  const q = state.search.trim().toLowerCase();
  let list = all.filter(s => !q || `${s.building} ${s.unit} ${s.periodLabel}`.toLowerCase().includes(q));
  if (state.filter === 'TODO') list = list.filter(s => tallies.get(s.id).inspected < s.treads.length);
  else if (state.filter) list = list.filter(s => tallies.get(s.id)[state.filter] > 0);

  if (!all.length) {
    $('#stair-list').innerHTML = `<div class="empty"><p><strong>No staircases yet for this property.</strong></p><p>Tap <b>+ New staircase</b> to start. Works with no signal.</p></div>`;
    return;
  }
  if (!list.length) { $('#stair-list').innerHTML = `<div class="empty"><p>Nothing matches that filter.</p></div>`; return; }

  const groups = {};
  list.forEach(s => (groups[s.building] ||= []).push(s));
  $('#stair-list').innerHTML = Object.entries(groups).map(([b, rows]) => `
    <section class="bldg">
      <h2>Building ${esc(b)}</h2>
      ${rows.map(s => {
        const t = tallies.get(s.id);
        const pills = STATUSES.filter(x => x.rank <= 3 && t[x.code]).map(x => `<span class="mini" style="--c:${x.color}">${t[x.code]} ${x.short}</span>`).join('');
        const done = t.inspected === t.total;
        return `<button type="button" class="stair-card ${t.IMM ? 'has-risk' : ''}" data-id="${esc(s.id)}">
          <span class="sc-main"><strong>${esc(s.unit)}</strong><span class="muted small">${esc(s.inspectedOn)}${s.periodLabel ? ' · ' + esc(s.periodLabel) : ''} · 📷 ${t.photos}</span></span>
          <span class="sc-pills">${pills}</span>
          <span class="sc-prog ${done ? 'done' : ''}">${t.inspected}/${t.total}</span>
        </button>`;
      }).join('')}
    </section>`).join('');
}

$('#totals').addEventListener('click', e => {
  const b = e.target.closest('[data-filter]');
  if (!b) return;
  state.filter = state.filter === b.dataset.filter ? '' : b.dataset.filter;
  renderHome();
});
$('#search').addEventListener('input', e => { state.search = e.target.value; renderHome(); });
$('#stair-list').addEventListener('click', e => {
  const card = e.target.closest('.stair-card');
  if (card) openStair(card.dataset.id);
});

// ------------------------------------------------------------ new / edit staircase
function openStairDialog(existing = null, prefill = {}) {
  state.editing = existing;
  const f = $('#stair-form');
  f.reset();
  const src = existing || prefill;
  f.building.value = src.building || '';
  f.unit.value = existing ? existing.unit : '';
  f.treadCount.value = existing ? existing.treads.length : (prefill.treadCount || 17);
  f.inspectedOn.value = existing ? existing.inspectedOn : todayStr();
  f.periodLabel.value = src.periodLabel || '';
  f.inspector.value = src.inspector || state.settings.inspector || '';
  f.notes.value = existing ? existing.notes : '';
  $('#stair-dialog-title').textContent = existing ? 'Edit staircase' : 'New staircase';
  $('#stair-save-btn').textContent = existing ? 'Save' : 'Start inspection';
  $('#delete-stair-btn').hidden = !existing;
  openDialog($('#stair-dialog'));
  setTimeout(() => (f.building.value ? f.unit : f.building).focus(), 50);
}

$('#new-stair-btn').addEventListener('click', () => {
  const last = state.staircases.slice().sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))[0];
  openStairDialog(null, last ? { building: last.building, periodLabel: last.periodLabel, inspector: last.inspector, treadCount: last.treads.length } : {});
});

$('#stair-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target;
  const fields = {
    building: f.building.value, unit: f.unit.value, treadCount: f.treadCount.value, inspectedOn: f.inspectedOn.value,
    periodLabel: f.periodLabel.value, inspector: f.inspector.value, notes: f.notes.value,
  };
  if (!fields.building.trim() || !fields.unit.trim()) return;
  if (state.editing) {
    const s = state.editing;
    const newCount = parseInt(fields.treadCount, 10);
    if (newCount < s.treads.length && s.treads.slice(newCount).some(t => t.status || t.photoIds.length)
      && !confirm(`Reducing to ${newCount} treads will drop data on treads ${newCount + 1}–${s.treads.length}. Continue?`)) return;
    Object.assign(s, { building: fields.building.trim(), unit: fields.unit.trim(), inspectedOn: fields.inspectedOn, periodLabel: fields.periodLabel.trim(), inspector: fields.inspector.trim(), notes: fields.notes.trim() });
    setTreadCount(s, newCount);
    await saveStaircase(s);
    $('#stair-dialog').close();
    await openStair(s.id);
  } else {
    const dup = state.staircases.find(s => s.building === fields.building.trim() && s.unit === fields.unit.trim() && s.inspectedOn === fields.inspectedOn);
    if (dup && !confirm(`Building ${dup.building} / ${dup.unit} already has an inspection dated ${dup.inspectedOn}. Create another anyway?`)) return;
    const s = await createStaircase({ ...fields, propertyId: state.propertyId });
    $('#stair-dialog').close();
    await openStair(s.id);
  }
  scheduleSync();
});

$('#delete-stair-btn').addEventListener('click', async () => {
  const s = state.editing;
  if (!s || !confirm(`Delete Building ${s.building} / ${s.unit} (${s.inspectedOn})? This removes it from reports on every synced device.`)) return;
  await deleteStaircase(s);
  $('#stair-dialog').close();
  showHome();
  scheduleSync();
  toast('Staircase deleted');
});

// ------------------------------------------------------------ staircase view
async function openStair(id) {
  const s = await db.get('staircases', id);
  if (!s || s.deleted) return showHome();
  state.current = s;
  $('#view-home').hidden = true;
  $('#view-stair').hidden = false;
  history.replaceState(null, '', '#stair=' + encodeURIComponent(id));
  renderStairHeader();
  await renderTreads();
  window.scrollTo(0, 0);
}

function renderStairHeader() {
  const s = state.current;
  $('#stair-title').textContent = `Bldg ${s.building} · ${s.unit}`;
  $('#stair-sub').textContent = [s.inspectedOn, s.periodLabel, s.inspector].filter(Boolean).join(' · ');
  const t = tally(s);
  $('#stair-progress .bar').style.width = `${(t.inspected / t.total) * 100}%`;
  $('#stair-progress .label').textContent = `${t.inspected} of ${t.total} treads rated` + (t.IMM ? ` · ${t.IMM} RISK` : '') + (t.REP ? ` · ${t.REP} REPLACE` : '');
}

function treadHtml(t, idx) {
  const st = statusOf(t.status);
  const needsPhoto = st.photo && !t.photoIds.length;
  const showIssues = ['IMM', 'REP', 'MON'].includes(t.status);
  return `<li class="tread" data-idx="${idx}" data-status="${t.status}" style="--c:${st.color}">
    <div class="tread-top">
      <span class="tread-n">Tread ${t.n}</span>
      <span class="tread-label">${t.status ? esc(st.label) : 'Not rated'}</span>
    </div>
    <div class="status-grid" role="group" aria-label="Tread ${t.n} condition">
      ${STATUSES.map(s => `<button type="button" class="st-btn" data-code="${s.code}" style="--c:${s.color}" aria-pressed="${t.status === s.code}" title="${esc(s.hint)}">${esc(s.label)}</button>`).join('')}
    </div>
    <div class="issues" ${showIssues ? '' : 'hidden'}>
      ${ISSUES.map(i => `<button type="button" class="issue ${t.issues.includes(i) ? 'on' : ''}" data-issue="${esc(i)}" aria-pressed="${t.issues.includes(i)}">${esc(i)}</button>`).join('')}
    </div>
    <div class="tread-media">
      <label class="btn photo-btn ${needsPhoto ? 'needs' : ''}">
        <span aria-hidden="true">📷</span> ${needsPhoto ? 'Photo needed' : 'Add photo'}
        <input type="file" accept="image/*" capture="environment" class="photo-input" aria-label="Take photo of tread ${t.n}" />
      </label>
      <div class="thumbs">${t.photoIds.map(id => `<button type="button" class="thumb" data-photo="${esc(id)}" aria-label="View photo"><img data-thumb="${esc(id)}" alt="Tread ${t.n} photo" /></button>`).join('')}</div>
    </div>
    <input type="text" class="note" value="${esc(t.note)}" placeholder="Note (optional)" aria-label="Tread ${t.n} note" />
  </li>`;
}

async function hydrateThumbs(root) {
  for (const img of root.querySelectorAll('img[data-thumb]')) {
    const url = await thumbUrl(img.dataset.thumb);
    if (url) img.src = url;
  }
}

async function renderTreads() {
  const list = $('#tread-list');
  list.innerHTML = state.current.treads.map(treadHtml).join('');
  await hydrateThumbs(list);
}

async function rerenderTread(idx) {
  const li = $(`#tread-list .tread[data-idx="${idx}"]`);
  const wrap = document.createElement('div');
  wrap.innerHTML = treadHtml(state.current.treads[idx], idx);
  const fresh = wrap.firstElementChild;
  li.replaceWith(fresh);
  await hydrateThumbs(fresh);
  renderStairHeader();
  return fresh;
}

async function persist() {
  await saveStaircase(state.current);
  refreshPending();
  scheduleSync();
}

$('#tread-list').addEventListener('click', async e => {
  const li = e.target.closest('.tread');
  if (!li) return;
  const idx = +li.dataset.idx;
  const t = state.current.treads[idx];

  const stBtn = e.target.closest('.st-btn');
  if (stBtn) {
    const code = stBtn.dataset.code;
    t.status = t.status === code ? '' : code;
    if (!['IMM', 'REP', 'MON'].includes(t.status)) t.issues = [];
    t.updatedAt = new Date().toISOString();
    if (navigator.vibrate) navigator.vibrate(12);
    await persist();
    const fresh = await rerenderTread(idx);
    fresh.querySelector(`.st-btn[data-code="${code}"]`)?.focus();
    return;
  }
  const issueBtn = e.target.closest('.issue');
  if (issueBtn) {
    const i = issueBtn.dataset.issue;
    t.issues = t.issues.includes(i) ? t.issues.filter(x => x !== i) : [...t.issues, i];
    t.updatedAt = new Date().toISOString();
    issueBtn.classList.toggle('on');
    issueBtn.setAttribute('aria-pressed', t.issues.includes(i));
    await persist();
    return;
  }
  const thumb = e.target.closest('.thumb');
  if (thumb) {
    const p = await getPhoto(thumb.dataset.photo);
    if (!p) return;
    const img = $('#photo-full');
    if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src);
    img.src = URL.createObjectURL(p.blob);
    img.alt = `Tread ${t.n} photo`;
    $('#photo-dialog').dataset.idx = idx;
    $('#photo-dialog').dataset.photo = p.id;
    openDialog($('#photo-dialog'));
  }
});

$('#tread-list').addEventListener('change', async e => {
  const li = e.target.closest('.tread');
  if (!li) return;
  const idx = +li.dataset.idx;
  if (e.target.classList.contains('photo-input')) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    toast('Saving photo…', 1200);
    try {
      await addPhoto(state.current, idx, file);
      if (!state.current.treads[idx].status) state.current.treads[idx].status = 'REV';
      await persist();
      await rerenderTread(idx);
      toast('Photo saved on device');
    } catch (err) {
      toast('Could not save photo: ' + err.message, 5000);
    }
  } else if (e.target.classList.contains('note')) {
    state.current.treads[idx].note = e.target.value.trim();
    state.current.treads[idx].updatedAt = new Date().toISOString();
    await persist();
  }
});

$('#photo-delete').addEventListener('click', async () => {
  const d = $('#photo-dialog');
  if (!confirm('Remove this photo from the tread?')) return;
  await removePhoto(state.current, +d.dataset.idx, d.dataset.photo);
  d.close();
  await rerenderTread(+d.dataset.idx);
  scheduleSync();
});

$('#mark-rest-btn').addEventListener('click', async () => {
  const s = state.current;
  const rest = s.treads.filter(t => !t.status);
  if (!rest.length) return toast('Every tread is already rated');
  if (!confirm(`Mark the ${rest.length} unrated tread(s) as Good?`)) return;
  const at = new Date().toISOString();
  rest.forEach(t => { t.status = 'GOOD'; t.updatedAt = at; });
  await persist();
  await renderTreads();
  renderStairHeader();
});

$('#next-stair-btn').addEventListener('click', async () => {
  const s = state.current;
  const t = tally(s);
  if (t.inspected < t.total && !confirm(`${t.total - t.inspected} tread(s) are not rated yet. Leave this staircase anyway?`)) return;
  const missing = s.treads.filter(x => statusOf(x.status).photo && !x.photoIds.length);
  if (missing.length && !confirm(`Tread(s) ${missing.map(x => x.n).join(', ')} are Risk/Replace with no photo. Continue without photos?`)) return;
  const prefill = { building: s.building, periodLabel: s.periodLabel, inspector: s.inspector, treadCount: s.treads.length };
  await showHome();
  openStairDialog(null, prefill);
});

$('#edit-stair-btn').addEventListener('click', () => openStairDialog(state.current));
$('#back-btn').addEventListener('click', () => showHome());

async function showHome() {
  state.current = null;
  $('#view-stair').hidden = true;
  $('#view-home').hidden = false;
  history.replaceState(null, '', '#');
  urlCache.forEach(u => URL.revokeObjectURL(u));
  urlCache.clear();
  await renderHome();
}

// ------------------------------------------------------------ export
$('#export-btn').addEventListener('click', () => {
  const periods = [...new Set(state.staircases.map(s => s.periodLabel).filter(Boolean))].sort();
  $('#export-period').innerHTML = '<option value="">All periods</option>' + periods.map(p => `<option>${esc(p)}</option>`).join('');
  const prop = state.properties.find(p => p.id === state.propertyId);
  $('#export-scope').textContent = `${prop.name} — ${state.staircases.length} staircase(s) on this device.`;
  $('#export-status').textContent = '';
  $('#export-go').disabled = false;
  openDialog($('#export-dialog'));
});

$('#export-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target;
  const filters = { period: f.period.value, from: f.from.value, to: f.to.value };
  const list = filterStaircases(state.staircases, filters);
  if (!list.length) { $('#export-status').textContent = 'No staircases match those filters.'; return; }
  const status = msg => { $('#export-status').textContent = msg; };
  $('#export-go').disabled = true;
  try {
    const prop = state.properties.find(p => p.id === state.propertyId);
    const { blob, photoNames, actionCount } = await buildWorkbook({ property: prop, staircases: list, settings: state.settings, filters, onProgress: status });
    const base = `${prop.name.replace(/[^a-z0-9]+/gi, '_')}_Stair_Inspection_${filters.period ? filters.period.replace(/[^a-z0-9]+/gi, '_') + '_' : ''}${todayStr()}`;
    download(blob, base + '.xlsx');
    if (f.zip.checked && Object.keys(photoNames).length) {
      const zip = await buildPhotoZip(list, photoNames, status);
      download(zip, base + '_Photos.zip');
    }
    status(`Done — ${list.length} staircases, ${actionCount} treads on the Action List.`);
  } catch (err) {
    console.error(err);
    status('Export failed: ' + err.message);
  }
  $('#export-go').disabled = false;
});

// ------------------------------------------------------------ menu
const menu = $('#menu');
$('#menu-btn').addEventListener('click', e => {
  e.stopPropagation();
  menu.hidden = !menu.hidden;
  $('#menu-btn').setAttribute('aria-expanded', !menu.hidden);
});
document.addEventListener('click', e => { if (!menu.hidden && !e.target.closest('#menu')) { menu.hidden = true; $('#menu-btn').setAttribute('aria-expanded', 'false'); } });

menu.addEventListener('click', async e => {
  const a = e.target.closest('[data-action]')?.dataset.action;
  if (!a) return;
  menu.hidden = true;
  if (a === 'settings') openSettings();
  if (a === 'help') openDialog($('#help-dialog'));
  if (a === 'sync') { await syncNow(); }
  if (a === 'restore') $('#restore-input').click();
  if (a === 'backup') {
    toast('Building backup…');
    const blob = await buildBackup(db);
    download(blob, `stair-inspect-backup-${todayStr()}.json`);
  }
});

$('#restore-input').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const r = await restoreBackup(db, file);
    state.properties = await listProperties();
    renderPropertySelect();
    await renderHome();
    toast(`Restored: ${r.added} new, ${r.updated} updated staircases`, 4000);
    scheduleSync();
  } catch (err) { toast(err.message, 5000); }
});

async function openSettings() {
  const f = $('#settings-form');
  const s = state.settings;
  f.inspector.value = s.inspector; f.company.value = s.company; f.license.value = s.license; f.contact.value = s.contact;
  f.syncEnabled.checked = s.syncEnabled !== false;
  const est = await storageEstimate();
  const persisted = navigator.storage?.persisted ? await navigator.storage.persisted() : false;
  $('#storage-info').textContent = est
    ? `Using ${(est.usage / 1048576).toFixed(1)} MB of ${(est.quota / 1048576 / 1024).toFixed(1)} GB available on this device. ${persisted ? 'Protected from automatic cleanup.' : 'Install to home screen to protect from automatic cleanup.'}`
    : '';
  openDialog($('#settings-dialog'));
}

$('#settings-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target;
  state.settings = { ...state.settings, inspector: f.inspector.value.trim(), company: f.company.value.trim(), license: f.license.value.trim(), contact: f.contact.value.trim(), syncEnabled: f.syncEnabled.checked };
  await saveSettings(state.settings);
  $('#settings-dialog').close();
  toast('Settings saved');
  scheduleSync(500);
});

// ------------------------------------------------------------ sync pill + online state
onSyncState(st => {
  const pill = $('#sync-pill');
  pill.dataset.status = st.status;
  let text = st.message || 'Saved on this device';
  if (st.pending && st.status !== 'syncing') text = `${st.pending} change${st.pending === 1 ? '' : 's'} on device` + (st.status === 'offline' ? ' · offline' : '');
  else if (st.status === 'synced' && st.lastSync) text = 'Backed up ' + new Date(st.lastSync).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  $('#sync-text').textContent = text;
  if (st.status === 'synced' && state.settings) {
    listProperties().then(props => {
      if (props.length !== state.properties.length) { state.properties = props; renderPropertySelect(); }
      if (st.pulled && state.current == null) renderHome();
    });
  }
});
$('#sync-pill').addEventListener('click', () => {
  if ($('#sync-pill').dataset.status === 'auth' && navigator.onLine) {
    if (confirm('The site password needs to be re-entered to resume cloud backup. Your work is safe on this device. Open the sign-in page now?')) location.href = '/?signin=1';
    return;
  }
  syncNow();
});

function updateOnline() { $('#offline-bar').hidden = navigator.onLine; }
window.addEventListener('online', updateOnline);
window.addEventListener('offline', updateOnline);

// ------------------------------------------------------------ service worker (offline app shell)
async function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.register('/sw.js');
    let userAskedUpdate = false;
    const showUpdate = w => {
      $('#update-bar').hidden = false;
      $('#update-btn').onclick = () => { userAskedUpdate = true; w.postMessage('skipWaiting'); };
    };
    if (reg.waiting && navigator.serviceWorker.controller) showUpdate(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) showUpdate(w); });
    });
    let reloading = false;
    // Only reload when the person tapped "Update now" — never on first install or mid-inspection.
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (userAskedUpdate && !reloading) { reloading = true; location.reload(); } });
  } catch (e) { console.warn('SW registration failed', e); }
}

// ------------------------------------------------------------ boot
async function boot() {
  state.settings = await getSettings();
  const moved = await migrateLegacy();
  await loadProperties();
  await renderHome();
  updateOnline();
  const m = location.hash.match(/stair=([^&]+)/);
  if (m) await openStair(decodeURIComponent(m[1]));
  if (moved) toast(`Imported ${moved} staircase(s) from the old app`, 5000);
  registerSW();
  requestPersistence();
  startAutoSync();
}

boot().catch(err => {
  console.error(err);
  document.body.insertAdjacentHTML('afterbegin', `<div class="fatal">App failed to start: ${esc(err.message)}. Your saved data is not affected — reload to try again.</div>`);
});
