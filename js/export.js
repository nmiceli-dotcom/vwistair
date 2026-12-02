import { STATUSES, statusOf, tally, compareStair, getPhoto } from './model.js';

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve();
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('Could not load ' + src));
    document.head.appendChild(s);
  });
}

const safe = v => String(v ?? '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');

// Assign every photo a readable, unique file name used in both the sheet and the ZIP.
function nameStairPhotos(staircases) {
  const used = new Set();
  const names = {};
  for (const s of staircases) {
    for (const t of s.treads) {
      t.photoIds.forEach((id, k) => {
        let base = `B${safe(s.building)}_${safe(s.unit)}_T${String(t.n).padStart(2, '0')}_${k + 1}`;
        let name = base + '.jpg', i = 2;
        while (used.has(name)) { name = `${base}_v${i}.jpg`; i++; }
        used.add(name);
        names[id] = name;
      });
    }
  }
  return names;
}

export function filterStaircases(staircases, { period = '', from = '', to = '' } = {}) {
  return staircases
    .filter(s => (!period || s.periodLabel === period) && (!from || s.inspectedOn >= from) && (!to || s.inspectedOn <= to))
    .sort(compareStair);
}

const thin = { style: 'thin', color: { argb: 'FFBFBFBF' } };
const border = { top: thin, left: thin, bottom: thin, right: thin };
const HEAD_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F2937' } };
const fillOf = code => ({ type: 'pattern', pattern: 'solid', fgColor: { argb: statusOf(code).fill } });

function headerRow(ws, values) {
  const row = ws.addRow(values);
  row.eachCell(c => {
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = HEAD_FILL;
    c.border = border;
    c.alignment = { vertical: 'middle', wrapText: true };
  });
  row.height = 22;
  return row;
}

export async function buildWorkbook({ property, staircases, settings, filters, onProgress = () => {} }) {
  await loadScript('/vendor/exceljs.min.js');
  const ExcelJS = window.ExcelJS;
  const wb = new ExcelJS.Workbook();
  wb.creator = settings.company;
  wb.created = new Date();

  const photoNames = nameStairPhotos(staircases);
  const imageIds = {}; // photoId -> workbook image id (added once, reused across sheets)
  const photoIds = staircases.flatMap(s => s.treads.flatMap(t => t.photoIds));
  let done = 0;
  for (const id of photoIds) {
    const p = await getPhoto(id);
    if (p && p.thumb) {
      const buf = await p.thumb.arrayBuffer();
      imageIds[id] = { id: wb.addImage({ buffer: buf, extension: 'jpeg' }), w: p.tw, h: p.th };
    }
    onProgress(`Adding photos ${++done}/${photoIds.length}`);
  }

  const totals = { total: 0, inspected: 0, photos: 0 };
  STATUSES.forEach(s => { totals[s.code] = 0; });
  const byBuilding = {};
  staircases.forEach(s => {
    const t = tally(s);
    Object.keys(totals).forEach(k => { totals[k] += t[k] || 0; });
    const b = (byBuilding[s.building] ||= { total: 0, inspected: 0, stairs: 0, ...Object.fromEntries(STATUSES.map(x => [x.code, 0])) });
    b.stairs++; b.total += t.total; b.inspected += t.inspected;
    STATUSES.forEach(x => { b[x.code] += t[x.code]; });
  });
  const inspectors = [...new Set(staircases.map(s => s.inspector).filter(Boolean))].join(', ');
  const dates = staircases.map(s => s.inspectedOn).filter(Boolean).sort();
  const periodText = filters.period || [...new Set(staircases.map(s => s.periodLabel).filter(Boolean))].join(', ') || '—';

  // ---------------- Summary ----------------
  const sum = wb.addWorksheet('Summary', { views: [{ showGridLines: false }] });
  sum.columns = [{ width: 26 }, ...STATUSES.map(() => ({ width: 14 })), { width: 14 }, { width: 12 }, { width: 10 }];
  const lastCol = STATUSES.length + 4;
  const titleRow = (text, size, bold = true, color = 'FF111111') => {
    const r = sum.addRow([text]);
    sum.mergeCells(r.number, 1, r.number, lastCol);
    r.getCell(1).font = { size, bold, color: { argb: color } };
    return r;
  };
  titleRow(settings.company, 18);
  titleRow(settings.license, 10, false, 'FF444444');
  titleRow(settings.contact, 10, false, 'FF444444');
  sum.addRow([]);
  titleRow('Concrete Stair Tread Condition Report', 15);
  const info = [
    ['Property', property.name],
    ['Inspection period', periodText],
    ['Inspection dates', dates.length ? (dates[0] === dates.at(-1) ? dates[0] : `${dates[0]} to ${dates.at(-1)}`) : '—'],
    ['Inspector(s)', inspectors || '—'],
    ['Report generated', new Date().toLocaleString()],
    ['Staircases / treads', `${staircases.length} staircases · ${totals.total} treads · ${totals.inspected} inspected`],
  ];
  info.forEach(([k, v]) => {
    const r = sum.addRow([k, v]);
    sum.mergeCells(r.number, 2, r.number, lastCol);
    r.getCell(1).font = { bold: true };
  });
  sum.addRow([]);

  titleRow('Condition totals', 13);
  headerRow(sum, ['Condition', 'Treads', '% of inspected', 'Action']);
  STATUSES.forEach(s => {
    const n = totals[s.code];
    const r = sum.addRow([s.label, n, totals.inspected ? n / totals.inspected : 0, s.hint]);
    r.getCell(1).fill = fillOf(s.code);
    r.getCell(1).font = { bold: true };
    r.getCell(3).numFmt = '0.0%';
    sum.mergeCells(r.number, 4, r.number, lastCol);
    r.eachCell(c => { c.border = border; });
  });
  const ni = totals.total - totals.inspected;
  if (ni) {
    const r = sum.addRow(['Not inspected', ni, '', 'Tread not yet rated']);
    sum.mergeCells(r.number, 4, r.number, lastCol);
    r.eachCell(c => { c.border = border; });
  }
  sum.addRow([]);

  titleRow('By building', 13);
  headerRow(sum, ['Building', ...STATUSES.map(s => s.label), 'Not inspected', 'Treads', 'Stairs']);
  Object.keys(byBuilding).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).forEach(b => {
    const x = byBuilding[b];
    const r = sum.addRow([b, ...STATUSES.map(s => x[s.code] || null), (x.total - x.inspected) || null, x.total, x.stairs]);
    r.eachCell(c => { c.border = border; });
    STATUSES.forEach((s, i) => { if (x[s.code]) r.getCell(i + 2).fill = fillOf(s.code); });
    if (x.IMM) r.getCell(1).font = { bold: true, color: { argb: 'FFB91C1C' } };
  });
  sum.addRow([]);
  const note = sum.addRow(['Tread 1 is the bottom tread of each staircase. "Action List" tab lists every Immediate Risk and Replace tread with photos; "All Treads" lists every tread inspected.']);
  sum.mergeCells(note.number, 1, note.number, lastCol);
  note.getCell(1).alignment = { wrapText: true };
  note.getCell(1).font = { italic: true, color: { argb: 'FF555555' } };
  note.height = 32;
  sum.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };

  // ---------------- tread rows shared by Action List + All Treads ----------------
  const rows = [];
  staircases.forEach(s => s.treads.forEach(t => rows.push({ s, t, st: statusOf(t.status) })));

  const PHOTO_W = 170, PHOTO_H = 128;
  function treadSheet(name, list, { tabColor }) {
    const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }], properties: { tabColor: { argb: tabColor } } });
    ws.columns = [
      { header: 'Priority', width: 9 }, { header: 'Condition', width: 16 }, { header: 'Building', width: 11 },
      { header: 'Stair / Unit', width: 14 }, { header: 'Tread #', width: 8 }, { header: 'Issues', width: 24 },
      { header: 'Notes', width: 34 }, { header: 'Inspected', width: 12 }, { header: 'Inspector', width: 14 },
      { header: 'Photo', width: 25 }, { header: 'Photo 2', width: 25 }, { header: 'Photo file names', width: 30 },
    ];
    ws.getRow(1).eachCell(c => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = HEAD_FILL; c.border = border; c.alignment = { vertical: 'middle' }; });
    ws.getRow(1).height = 22;
    list.forEach(({ s, t, st }) => {
      const r = ws.addRow([
        st.rank <= 4 ? st.rank : '', st.label, s.building, s.unit, t.n, t.issues.join(', '), t.note,
        s.inspectedOn, s.inspector, '', '', t.photoIds.map(id => photoNames[id]).join('\n'),
      ]);
      r.alignment = { vertical: 'top', wrapText: true };
      r.eachCell({ includeEmpty: true }, c => { c.border = border; });
      r.getCell(2).fill = fillOf(t.status);
      r.getCell(2).font = { bold: true };
      if (t.status === 'IMM') r.getCell(1).font = { bold: true, color: { argb: 'FFB91C1C' } };
      const imgs = t.photoIds.map(id => imageIds[id]).filter(Boolean).slice(0, 2);
      if (imgs.length) {
        r.height = PHOTO_H * 0.75 + 6;
        imgs.forEach((im, k) => {
          const scale = Math.min(PHOTO_W / im.w, PHOTO_H / im.h);
          ws.addImage(im.id, { tl: { col: 9 + k + 0.05, row: r.number - 1 + 0.05 }, ext: { width: Math.round(im.w * scale), height: Math.round(im.h * scale) } });
        });
      }
    });
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: 12 } };
    ws.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '1:1' };
    return ws;
  }

  const action = rows.filter(r => r.t.status === 'IMM' || r.t.status === 'REP')
    .sort((a, b) => a.st.rank - b.st.rank || compareStair(a.s, b.s) || a.t.n - b.t.n);
  onProgress('Building Action List');
  const aws = treadSheet('Action List', action, { tabColor: 'FFB91C1C' });
  if (!action.length) aws.addRow(['', 'No Immediate Risk or Replace treads found.']);

  onProgress('Building All Treads');
  treadSheet('All Treads', rows.sort((a, b) => compareStair(a.s, b.s) || a.t.n - b.t.n), { tabColor: 'FF1F2937' });

  // ---------------- Staircases ----------------
  const sws = wb.addWorksheet('Staircases', { views: [{ state: 'frozen', ySplit: 1 }] });
  sws.columns = [
    { header: 'Building', width: 11 }, { header: 'Stair / Unit', width: 14 }, { header: 'Period', width: 18 },
    { header: 'Inspected', width: 12 }, { header: 'Inspector', width: 14 }, { header: 'Treads', width: 8 },
    { header: 'Inspected #', width: 11 }, ...STATUSES.map(s => ({ header: s.label, width: 13 })),
    { header: 'Photos', width: 8 }, { header: 'Stair notes', width: 40 },
  ];
  sws.getRow(1).eachCell(c => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = HEAD_FILL; c.border = border; c.alignment = { wrapText: true, vertical: 'middle' }; });
  staircases.forEach(s => {
    const t = tally(s);
    const r = sws.addRow([s.building, s.unit, s.periodLabel, s.inspectedOn, s.inspector, t.total, t.inspected, ...STATUSES.map(x => t[x.code] || null), t.photos, s.notes]);
    r.eachCell({ includeEmpty: true }, c => { c.border = border; });
    STATUSES.forEach((x, i) => { if (t[x.code]) r.getCell(8 + i).fill = fillOf(x.code); });
  });
  sws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: sws.columns.length } };

  onProgress('Writing file');
  const buffer = await wb.xlsx.writeBuffer();
  return { blob: new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), photoNames, counts: totals, actionCount: action.length };
}

export async function buildPhotoZip(staircases, photoNames, onProgress = () => {}) {
  await loadScript('/vendor/jszip.min.js');
  const zip = new window.JSZip();
  const ids = Object.keys(photoNames);
  let i = 0;
  for (const id of ids) {
    const p = await getPhoto(id);
    if (p && p.blob) zip.file(photoNames[id], p.blob);
    onProgress(`Packing photos ${++i}/${ids.length}`);
  }
  return zip.generateAsync({ type: 'blob' });
}

export function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

// ---------------- full backup / restore (moves data between devices without internet) ----------------
const b64 = blob => new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(blob); });

export async function buildBackup(dbApi) {
  const [properties, staircases, photos] = await Promise.all([dbApi.all('properties'), dbApi.all('staircases'), dbApi.all('photos')]);
  const ph = [];
  for (const p of photos) ph.push({ ...p, blob: await b64(p.blob), thumb: p.thumb ? await b64(p.thumb) : null });
  return new Blob([JSON.stringify({ app: 'vwi-stair-inspect', version: 1, exportedAt: new Date().toISOString(), properties, staircases, photos: ph })], { type: 'application/json' });
}

export async function restoreBackup(dbApi, file) {
  const data = JSON.parse(await file.text());
  if (data.app !== 'vwi-stair-inspect') throw new Error('That file is not a stair inspection backup.');
  let added = 0, updated = 0;
  for (const p of data.properties || []) {
    const cur = await dbApi.get('properties', p.id);
    if (!cur || (p.updatedAt || '') > (cur.updatedAt || '')) await dbApi.put('properties', { ...p, dirty: true });
  }
  for (const s of data.staircases || []) {
    const cur = await dbApi.get('staircases', s.id);
    if (!cur) { await dbApi.put('staircases', { ...s, dirty: true }); added++; }
    else if ((s.updatedAt || '') > (cur.updatedAt || '')) { await dbApi.put('staircases', { ...s, dirty: true }); updated++; }
  }
  for (const p of data.photos || []) {
    if (await dbApi.get('photos', p.id)) continue;
    const blob = await (await fetch(p.blob)).blob();
    const thumb = p.thumb ? await (await fetch(p.thumb)).blob() : blob;
    await dbApi.put('photos', { ...p, blob, thumb, synced: false });
  }
  return { added, updated };
}
