/**
 * Sports Ayurveda Meet Log: Google Sheet bridge.
 *
 * This script lives inside your Google Sheet (Extensions > Apps Script) and runs
 * as YOU, so no service account key is needed. The Vercel app sends each saved
 * entry here and the script writes it into the sheet.
 *
 * Setup: paste this whole file, change TOKEN below, then Deploy > New deployment >
 * Web app, Execute as "Me", Who has access "Anyone". See the README for the steps.
 */

// Change this to a long random text (20+ characters). Put the SAME text in Vercel
// as GOOGLE_SCRIPT_TOKEN. Anyone who has this text and the web app address can write to the sheet.
const TOKEN = 'PASTE-YOUR-LONG-RANDOM-TEXT-HERE';

function doGet() {
  return ContentService.createTextOutput('Sports Ayurveda sheet bridge is running.');
}

function doPost(e) {
  let out;
  try {
    if (!TOKEN || TOKEN.indexOf('PASTE-') === 0 || TOKEN.length < 16) {
      throw new Error('Set TOKEN at the top of the script first, then deploy a new version.');
    }
    const req = JSON.parse(e.postData.contents);
    if (!req || req.token !== TOKEN) throw new Error('Wrong token');
    const lock = LockService.getScriptLock();
    lock.waitLock(25000);
    try {
      out = { ok: true, data: handle_(req) };
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    out = { error: String(err && err.message ? err.message : err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

// ---------- routing ----------

function handle_(req) {
  const method = String(req.method || 'GET').toUpperCase();
  const full = String(req.path || '');
  const q = full.indexOf('?');
  const path = q >= 0 ? full.slice(0, q) : full;
  const query = q >= 0 ? full.slice(q + 1) : '';
  const body = req.body || {};

  if (path === '' && method === 'GET') return tabs_();
  if (path === ':batchUpdate') return batch_(body.requests || []);
  if (path === '/upsert') return upsert_(body);
  if (path.indexOf('/values/') === 0) {
    let range = decodeURIComponent(path.slice(8));
    let action = '';
    const m = /:(append|clear)$/.exec(range);
    if (m) { action = m[1]; range = range.slice(0, range.length - m[0].length); }
    const mode = /valueInputOption=RAW/.test(query) ? 'RAW' : 'USER_ENTERED';
    return values_(method, action, parseRange_(range), body, mode);
  }
  throw new Error('Unsupported request: ' + method + ' ' + full);
}

function ss_() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

function sheet_(name) {
  const sh = ss_().getSheetByName(name);
  if (!sh) throw new Error('Unable to find tab ' + name + '. Press Set up sheet in the app first.');
  return sh;
}

function colNum_(letters) {
  let n = 0;
  for (let i = 0; i < letters.length; i++) n = n * 26 + letters.charCodeAt(i) - 64;
  return n;
}

function parseRange_(s) {
  const i = s.indexOf('!');
  if (i < 0) throw new Error('Unsupported range ' + s);
  const tab = s.slice(0, i).replace(/^'|'$/g, '');
  const m = /^([A-Z]+)(\d*)(?::([A-Z]+)(\d*))?$/.exec(s.slice(i + 1));
  if (!m) throw new Error('Unsupported range ' + s);
  return { tab: tab, c1: colNum_(m[1]), r1: m[2] ? Number(m[2]) : 1, c2: m[3] ? colNum_(m[3]) : null, r2: m[4] ? Number(m[4]) : null };
}

function tabs_() {
  return {
    sheets: ss_().getSheets().map(function (s) {
      return { properties: { title: s.getSheetName(), sheetId: s.getSheetId() } };
    })
  };
}

// ---------- values ----------

function trimRow_(row) {
  const out = row.map(function (v) { return v instanceof Date ? v.toISOString() : v; });
  while (out.length && out[out.length - 1] === '') out.pop();
  return out;
}

function grow_(sh, rows, cols) {
  if (rows > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), rows - sh.getMaxRows());
  if (cols > sh.getMaxColumns()) sh.insertColumnsAfter(sh.getMaxColumns(), cols - sh.getMaxColumns());
}

// RAW means "store exactly what I send": text stays text (no formulas, no dates, no numbers).
function writeValues_(sh, r1, c1, values, mode) {
  const nr = values.length;
  if (!nr) return;
  let nc = 0;
  values.forEach(function (r) { if (r.length > nc) nc = r.length; });
  if (!nc) return;
  grow_(sh, r1 + nr - 1, c1 + nc - 1);
  const rows = values.map(function (r) {
    const x = r.slice();
    while (x.length < nc) x.push('');
    return x;
  });
  const range = sh.getRange(r1, c1, nr, nc);
  if (mode === 'RAW') {
    const fm = range.getNumberFormats();
    let touched = false;
    for (let i = 0; i < nr; i++) {
      for (let j = 0; j < nc; j++) {
        if (typeof rows[i][j] === 'string' && rows[i][j] !== '' && fm[i][j] !== '@') {
          fm[i][j] = '@';
          touched = true;
        }
      }
    }
    if (touched) range.setNumberFormats(fm);
  }
  range.setValues(rows);
}

function values_(method, action, r, body, mode) {
  const sh = sheet_(r.tab);
  if (method === 'GET') {
    const last = sh.getLastRow();
    const endRow = r.r2 || last;
    const nr = Math.min(endRow, last) - r.r1 + 1;
    if (nr < 1) return { values: [] };
    const nc = (r.c2 || r.c1) - r.c1 + 1;
    return { values: sh.getRange(r.r1, r.c1, nr, nc).getValues().map(trimRow_) };
  }
  if (action === 'clear') {
    const endRow = r.r2 || sh.getMaxRows();
    const nr = endRow - r.r1 + 1;
    const nc = (r.c2 || r.c1) - r.c1 + 1;
    if (nr < 1 || r.r1 > sh.getMaxRows()) return {};
    const range = sh.getRange(r.r1, r.c1, Math.min(nr, sh.getMaxRows() - r.r1 + 1), Math.min(nc, sh.getMaxColumns() - r.c1 + 1));
    if (r.tab === 'Summary') range.clear(); else range.clearContent();
    return {};
  }
  if (action === 'append') {
    writeValues_(sh, sh.getLastRow() + 1, 1, body.values || [], mode);
    return {};
  }
  if (method === 'PUT') {
    writeValues_(sh, r.r1, r.c1, body.values || [], mode);
    return {};
  }
  throw new Error('Unsupported values call');
}

// One call, under the script lock: update the row with this Record ID, or add it.
function upsert_(p) {
  const sh = sheet_(p.tab);
  const last = sh.getLastRow();
  let n = -1;
  if (last >= 2) {
    const ids = sh.getRange(2, 1, last - 1, 1).getValues();
    for (let i = 0; i < ids.length; i++) {
      if (ids[i][0] === p.id) { n = i + 2; break; }
    }
  }
  const updated = n > 0;
  if (!updated) n = Math.max(last + 1, 2);
  writeValues_(sh, n, 1, [p.row], 'RAW');
  return { updated: updated };
}

// ---------- formatting and tabs ----------

function byId_(id) {
  const all = ss_().getSheets();
  for (let i = 0; i < all.length; i++) if (all[i].getSheetId() === id) return all[i];
  throw new Error('Unknown tab id ' + id);
}

function hex_(c) {
  const h = function (v) { return ('0' + Math.round((v || 0) * 255).toString(16)).slice(-2); };
  return '#' + h(c.red) + h(c.green) + h(c.blue);
}

function batch_(requests) {
  requests.forEach(function (rq) {
    if (rq.addSheet) {
      const title = rq.addSheet.properties.title;
      if (ss_().getSheetByName(title)) throw new Error('Tab already exists: ' + title);
      ss_().insertSheet(title);
    } else if (rq.updateSheetProperties) {
      const p = rq.updateSheetProperties.properties;
      if (p.gridProperties && p.gridProperties.frozenRowCount != null) {
        byId_(p.sheetId).setFrozenRows(p.gridProperties.frozenRowCount);
      }
    } else if (rq.repeatCell) {
      const g = rq.repeatCell.range;
      const sh = byId_(g.sheetId);
      const r1 = (g.startRowIndex || 0) + 1;
      const r2 = g.endRowIndex != null ? g.endRowIndex : sh.getMaxRows();
      const c1 = (g.startColumnIndex || 0) + 1;
      const c2 = g.endColumnIndex != null ? g.endColumnIndex : sh.getMaxColumns();
      grow_(sh, r2, c2);
      const range = sh.getRange(r1, c1, Math.max(1, r2 - r1 + 1), Math.max(1, c2 - c1 + 1));
      const f = (rq.repeatCell.cell || {}).userEnteredFormat || {};
      if (f.textFormat && f.textFormat.bold != null) range.setFontWeight(f.textFormat.bold ? 'bold' : 'normal');
      if (f.backgroundColor) range.setBackground(hex_(f.backgroundColor));
      if (f.numberFormat && f.numberFormat.pattern) range.setNumberFormat(f.numberFormat.pattern);
      if (f.horizontalAlignment) range.setHorizontalAlignment(String(f.horizontalAlignment).toLowerCase());
    } else if (rq.autoResizeDimensions) {
      const d = rq.autoResizeDimensions.dimensions;
      if (d.dimension === 'COLUMNS') byId_(d.sheetId).autoResizeColumns(d.startIndex + 1, d.endIndex - d.startIndex);
    } else if (rq.updateDimensionProperties) {
      const g = rq.updateDimensionProperties.range;
      const px = rq.updateDimensionProperties.properties.pixelSize;
      if (g.dimension === 'COLUMNS' && px) byId_(g.sheetId).setColumnWidths(g.startIndex + 1, g.endIndex - g.startIndex, px);
    } else {
      throw new Error('Unsupported formatting request');
    }
  });
  return {};
}
