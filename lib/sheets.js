'use strict';
// Live Google Sheet. Every saved entry is written to the Clinical or Daily tab
// (one row per entry, found by Record ID). The Summary tab holds formulas, so
// totals update by themselves. A full rewrite from the database repairs any gap.
const db = require('./db');
const L = require('./lists.json');

const CLIN_HEAD = ['Record ID', 'Date', 'Venue', 'Recorder', 'Sport', 'Age category', 'Sex', 'Encounter', 'Onset',
  'Complaint', 'Body region', 'Interventions', 'Outcome', 'Referral', 'Serious', 'Athlete code', 'Notes', 'Status',
  'Void reason', 'Created (IST)', 'Last edited (IST)', 'Edits', 'District', 'Age (years)', 'Beneficiary', 'Phone', 'Referral reason', 'Patient name', 'Additional complaints', 'Additional body regions'];
const DAILY_HEAD = ['Record ID', 'Date', 'Venue', 'Sport', 'Recorder', 'Preventive care', 'Pre-event conditioning',
  'Post-event conditioning / recovery', 'Group sessions', 'Interventions', 'Operational issues', 'Notes', 'Status', 'Last edited (IST)'];
const TABS = { clinical: { name: 'Clinical', head: CLIN_HEAD, last: 'AD' }, daily: { name: 'Daily', head: DAILY_HEAD, last: 'N' } };

let requester = null;
let scriptMode = false;
let jwt = null;

// Tests inject a fake transport. {script: true} makes it behave like the Apps Script bridge.
function setRequester(fn, opts) {
  requester = fn;
  scriptMode = !!(opts && opts.script);
}

// Two ways to reach the sheet: a Google service account (GOOGLE_SERVICE_ACCOUNT_JSON),
// or an Apps Script web app inside the sheet (GOOGLE_SCRIPT_URL + GOOGLE_SCRIPT_TOKEN).
function scriptUrl() { return (process.env.GOOGLE_SCRIPT_URL || '').trim(); }
function scriptToken() { return (process.env.GOOGLE_SCRIPT_TOKEN || '').trim(); }
function viaScript() { return scriptMode || !!(scriptUrl() && scriptToken()); }
function mode() { return viaScript() ? 'script' : 'api'; }

function credentials() {
  let raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '';
  if (!raw) return null;
  raw = raw.trim();
  if (raw[0] !== '{') {
    try { raw = Buffer.from(raw, 'base64').toString('utf8'); } catch (_) { return null; }
  }
  try {
    const c = JSON.parse(raw);
    if (!c.client_email || !c.private_key) return null;
    c.private_key = String(c.private_key).replace(/\\n/g, '\n');
    return c;
  } catch (_) {
    return null;
  }
}

function sheetId() {
  const v = (process.env.GOOGLE_SHEET_ID || '').trim();
  // accept a pasted sheet URL as well as the bare id
  const m = /\/d\/([a-zA-Z0-9_-]+)/.exec(v);
  return m ? m[1] : v;
}

function configured() {
  return !!(requester || viaScript() || (sheetId() && credentials()));
}

function sheetUrl() {
  const id = sheetId();
  return id ? 'https://docs.google.com/spreadsheets/d/' + id : '';
}

function serviceEmail() {
  const c = credentials();
  return c ? c.client_email : '';
}

async function accessToken() {
  if (!jwt) {
    const { JWT } = require('google-auth-library');
    const c = credentials();
    jwt = new JWT({ email: c.client_email, key: c.private_key, scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
  }
  const t = await jwt.getAccessToken();
  return typeof t === 'string' ? t : t.token;
}

async function callScript(method, path, body) {
  const r = await fetch(scriptUrl(), {
    method: 'POST',
    redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ token: scriptToken(), method, path, body: body || null }),
    signal: AbortSignal.timeout(25000)
  });
  const raw = await r.text();
  let data;
  try {
    data = JSON.parse(raw);
  } catch (_) {
    throw new Error('The Apps Script did not answer correctly. Check that it is deployed as a web app with access set to Anyone, and that GOOGLE_SCRIPT_URL is the address ending in /exec.');
  }
  if (data.error) throw new Error(data.error);
  return data.data || {};
}

async function call(method, path, body) {
  if (requester) return requester(method, path, body);
  if (viaScript()) return callScript(method, path, body);
  const token = await accessToken();
  const r = await fetch('https://sheets.googleapis.com/v4/spreadsheets/' + sheetId() + path, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(12000)
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = (data.error && data.error.message) || 'Google Sheets error ' + r.status;
    const e = new Error(r.status === 403 || r.status === 404
      ? msg + ' (check that the sheet is shared with ' + serviceEmail() + ' as Editor)'
      : msg);
    e.status = r.status;
    throw e;
  }
  return data;
}

const enc = encodeURIComponent;

function serial(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
}

function ist(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  } catch (_) {
    return String(iso);
  }
}

function venueName(cfg, id) {
  const v = cfg.venues.find((x) => x.id === id);
  return v ? v.name : id;
}

function rowFor(doc, cfg) {
  if (doc.type === 'clinical') {
    return [doc.id, serial(doc.date), venueName(cfg, doc.venue), doc.recorder || '', doc.sport || '', doc.age || '', doc.sex || '',
      doc.enc || '', doc.onset || '', doc.cat || '', doc.region || '', (doc.mgmt || []).join('; '), doc.outcome || '',
      doc.referral || '', doc.serious ? 'Yes' : 'No', doc.code || '', doc.notes || '', doc.status, doc.voidReason || '',
      ist(doc.createdAt), ist(doc.updatedAt), (doc.audit || []).filter((a) => a.act === 'edit').length,
      doc.district || '', doc.ageYears == null ? '' : doc.ageYears, doc.who || 'Athlete', doc.phone || '', doc.refWhy || '', doc.name || '', (doc.moreCats || []).join('; '), (doc.moreRegions || []).join('; ')];
  }
  return [doc.id, serial(doc.date), venueName(cfg, doc.venue), doc.sport || '', doc.recorder || '', Number(doc.preventive) || 0,
    Number(doc.preCond) || 0, Number(doc.postCond) || 0, Number(doc.sessions) || 0, (doc.mgmt || []).join('; '), (doc.issues || []).join('; '),
    doc.notes || '', doc.status, ist(doc.updatedAt)];
}

async function upsert(doc, cfg) {
  const tab = TABS[doc.type];
  const row = rowFor(doc, cfg);
  if (viaScript()) {
    // one call; the script finds the row and writes it under a lock, so two phones saving at once cannot add duplicates
    await call('POST', '/upsert', { tab: tab.name, id: doc.id, row });
    return;
  }
  const col = await call('GET', '/values/' + enc(tab.name + '!A:A'));
  const rows = col.values || [];
  let n = -1;
  for (let i = 1; i < rows.length; i++) {
    if (rows[i] && rows[i][0] === doc.id) { n = i + 1; break; }
  }
  if (n > 0) {
    await call('PUT', '/values/' + enc(tab.name + '!A' + n + ':' + tab.last + n) + '?valueInputOption=RAW', { values: [row] });
  } else {
    await call('POST', '/values/' + enc(tab.name + '!A1') + ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS', { values: [row] });
  }
}

async function setStatus(ok, err) {
  try {
    await db.setConfig('sheet', { at: new Date().toISOString(), ok, err: err || '' });
  } catch (_) { /* status is best effort */ }
}

// Called after every save. Never throws: the entry is already safe in the database.
async function syncOne(doc, cfg) {
  if (!configured()) return 'off';
  try {
    await upsert(doc, cfg);
    await setStatus(true);
    return 'ok';
  } catch (e) {
    await setStatus(false, e.message);
    return 'failed';
  }
}

// ---------- Summary tab (formulas) ----------

// The meet days plus any other day that has entries, oldest first (entries may be dated outside the set meet days).
function dayList(cfg, extra) {
  const set = new Set();
  for (let t = Date.parse(cfg.start + 'T00:00:00Z'); t <= Date.parse(cfg.end + 'T00:00:00Z'); t += 86400000) set.add(new Date(t).toISOString().slice(0, 10));
  (extra || []).forEach((d) => { if (/^\d{4}-\d{2}-\d{2}$/.test(d)) set.add(d); });
  return Array.from(set).sort().slice(0, 90);
}

function summaryRows(cfg, extraDates) {
  const rows = [];
  const marks = {};
  const COND = ',Clinical!$H:$H,"<>Pre-event conditioning",Clinical!$H:$H,"<>Post-event conditioning"';
  const CS = 'Clinical!$R:$R,"active"' + COND;
  // Per-athlete conditioning entries are Clinical rows with the encounter type Pre-event / Post-event conditioning.
  // A complaint or body region counts once per visit that lists it, in the main column or the additional column.
  const CNT = (col, more, key, rest) => 'COUNTIFS(Clinical!$' + col + ':$' + col + ',' + key + (rest || '') + ',' + CS + ')+COUNTIFS(Clinical!$' + more + ':$' + more + ',"*"&' + key + '&"*"' + (rest || '') + ',' + CS + ')';
  const CC = (kind, extra) => 'COUNTIFS(Clinical!$R:$R,"active",Clinical!$H:$H,"' + kind + '-event conditioning"' + (extra || '') + ')';
  const DS = 'Daily!$M:$M,"active"';
  const push = (r) => { rows.push(r); return rows.length; };

  push([(cfg.name || 'Sports Meet') + ': Sports Ayurveda activity summary']);
  push(['Updates by itself from the Clinical and Daily tabs. Voided entries are not counted. Do not type in this tab.']);
  push([]);
  push(['Meet totals', 'Count', 'Note']);
  const encRow = push(['Clinical encounters', '=COUNTIFS(' + CS + ')', 'All visits, follow-ups included']);
  push(['New cases', '=COUNTIFS(' + CS + ',Clinical!$H:$H,"New case")']);
  push(['Follow-up encounters', '=COUNTIFS(' + CS + ',Clinical!$H:$H,"Follow-up")']);
  push(['Unique athletes (with athlete code)', '=IFERROR(COUNTA(UNIQUE(FILTER(Clinical!$P$2:$P,Clinical!$R$2:$R="active",Clinical!$P$2:$P<>""))),0)', 'Each code counted once however many visits']);
  push(['Encounters without an athlete code', '=COUNTIFS(' + CS + ',Clinical!$P:$P,"")', 'These cannot be linked, so unique athletes is a lower bound']);
  push(['Serious or flagged injuries', '=COUNTIFS(' + CS + ',Clinical!$O:$O,"Yes")']);
  push(['Referred to on-site medical team', '=COUNTIFS(' + CS + ',Clinical!$N:$N,"On-site medical team")']);
  push(['Referred to hospital / ambulance', '=COUNTIFS(' + CS + ',Clinical!$N:$N,"Hospital / ambulance")']);
  push(['Returned to play', '=COUNTIFS(' + CS + ',Clinical!$M:$M,"Returned to play")']);
  push(['Withdrawn from event', '=COUNTIFS(' + CS + ',Clinical!$M:$M,"Withdrawn from event")']);
  const prevRow = push(['Athletes receiving preventive care', '=SUMIFS(Daily!$F:$F,' + DS + ')', 'Summed from daily summaries']);
  const preRow = push(['Athletes receiving pre-event conditioning', '=SUMIFS(Daily!$G:$G,' + DS + ')+' + CC('Pre'), 'Per-athlete entries plus daily summary counts']);
  const postRow = push(['Athletes receiving post-event conditioning / recovery', '=SUMIFS(Daily!$H:$H,' + DS + ')+' + CC('Post'), 'Per-athlete entries plus daily summary counts']);
  push(['Group sessions', '=SUMIFS(Daily!$I:$I,' + DS + ')']);
  push(['Daily summaries received', '=COUNTIFS(' + DS + ')']);
  push(['Total service contacts', '=B' + encRow + '+B' + prevRow + '+B' + preRow + '+B' + postRow, 'Encounters + preventive + pre-event + post-event conditioning. One athlete can be counted more than once.']);
  push([]);

  push(['By venue', 'Encounters', 'New cases', 'Follow-ups', 'Serious', 'Referred', 'Preventive', 'Pre-event conditioning', 'Post-event conditioning / recovery', 'Group sessions', 'Daily summaries']);
  marks.venueStart = rows.length + 1;
  cfg.venues.forEach((v) => {
    const r = rows.length + 1;
    push([v.name,
      '=COUNTIFS(Clinical!$C:$C,$A' + r + ',' + CS + ')',
      '=COUNTIFS(Clinical!$C:$C,$A' + r + ',' + CS + ',Clinical!$H:$H,"New case")',
      '=COUNTIFS(Clinical!$C:$C,$A' + r + ',' + CS + ',Clinical!$H:$H,"Follow-up")',
      '=COUNTIFS(Clinical!$C:$C,$A' + r + ',' + CS + ',Clinical!$O:$O,"Yes")',
      '=COUNTIFS(Clinical!$C:$C,$A' + r + ',' + CS + ',Clinical!$N:$N,"<>None")',
      '=SUMIFS(Daily!$F:$F,Daily!$C:$C,$A' + r + ',' + DS + ')',
      '=SUMIFS(Daily!$G:$G,Daily!$C:$C,$A' + r + ',' + DS + ')+' + CC('Pre', ',Clinical!$C:$C,$A' + r),
      '=SUMIFS(Daily!$H:$H,Daily!$C:$C,$A' + r + ',' + DS + ')+' + CC('Post', ',Clinical!$C:$C,$A' + r),
      '=SUMIFS(Daily!$I:$I,Daily!$C:$C,$A' + r + ',' + DS + ')',
      '=COUNTIFS(Daily!$C:$C,$A' + r + ',' + DS + ')']);
  });
  push([]);

  push(['By day', 'Encounters', 'New cases', 'Follow-ups', 'Serious', 'Preventive', 'Pre-event conditioning', 'Post-event conditioning / recovery', 'Group sessions', 'Daily summaries']);
  marks.dayStart = rows.length + 1;
  const allDays = dayList(cfg, extraDates);
  for (const d of allDays) {
    const r = rows.length + 1;
    push([serial(d),
      '=COUNTIFS(Clinical!$B:$B,$A' + r + ',' + CS + ')',
      '=COUNTIFS(Clinical!$B:$B,$A' + r + ',' + CS + ',Clinical!$H:$H,"New case")',
      '=COUNTIFS(Clinical!$B:$B,$A' + r + ',' + CS + ',Clinical!$H:$H,"Follow-up")',
      '=COUNTIFS(Clinical!$B:$B,$A' + r + ',' + CS + ',Clinical!$O:$O,"Yes")',
      '=SUMIFS(Daily!$F:$F,Daily!$B:$B,$A' + r + ',' + DS + ')',
      '=SUMIFS(Daily!$G:$G,Daily!$B:$B,$A' + r + ',' + DS + ')+' + CC('Pre', ',Clinical!$B:$B,$A' + r),
      '=SUMIFS(Daily!$H:$H,Daily!$B:$B,$A' + r + ',' + DS + ')+' + CC('Post', ',Clinical!$B:$B,$A' + r),
      '=SUMIFS(Daily!$I:$I,Daily!$B:$B,$A' + r + ',' + DS + ')',
      '=COUNTIFS(Daily!$B:$B,$A' + r + ',' + DS + ')']);
  }
  marks.dayEnd = rows.length;
  push([]);

  const block = (title, list, col, more) => {
    push([title, more ? 'Visits listing it' : 'Encounters']);
    list.forEach((x) => {
      const r = rows.length + 1;
      push([x, more ? '=' + CNT(col, more, '$A' + r) : '=COUNTIFS(Clinical!$' + col + ':$' + col + ',$A' + r + ',' + CS + ')']);
    });
    push([]);
  };
  block('By complaint', L.cat, 'J', 'AC');
  block('By body region', L.region, 'K', 'AD');
  block('By sport', L.sports, 'E');

  push(['Preventive and recovery by sport', 'Preventive care', 'Pre-event conditioning', 'Post-event conditioning / recovery', 'Group sessions', 'Daily summaries']);
  L.sports.forEach((sp) => {
    const r = rows.length + 1;
    push([sp,
      '=SUMIFS(Daily!$F:$F,Daily!$D:$D,$A' + r + ',' + DS + ')',
      '=SUMIFS(Daily!$G:$G,Daily!$D:$D,$A' + r + ',' + DS + ')+' + CC('Pre', ',Clinical!$E:$E,$A' + r),
      '=SUMIFS(Daily!$H:$H,Daily!$D:$D,$A' + r + ',' + DS + ')+' + CC('Post', ',Clinical!$E:$E,$A' + r),
      '=SUMIFS(Daily!$I:$I,Daily!$D:$D,$A' + r + ',' + DS + ')',
      '=COUNTIFS(Daily!$D:$D,$A' + r + ',' + DS + ')']);
  });
  push([]);

  // Day-by-day matrices: one column per meet day, then a total.
  marks.hdr = [];
  const days = allDays;
  marks.dayCount = days.length;
  const colL = (i) => (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : '') + String.fromCharCode(65 + (i % 26));
  const matrix = (title, list, cell) => {
    marks.hdr.push(rows.length);
    const h = rows.length + 1;
    push([title].concat(days.map(serial), ['Total']));
    list.forEach((x) => {
      const r = rows.length + 1;
      push([x].concat(days.map((d, i) => cell(r, colL(i + 1) + '$' + h)), ['=SUM(B' + r + ':' + colL(days.length) + r + ')']));
    });
    push([]);
  };
  matrix('Encounters by sport and day', L.sports, (r, dc) => '=COUNTIFS(Clinical!$E:$E,$A' + r + ',Clinical!$B:$B,' + dc + ',' + CS + ')');
  matrix('Preventive + conditioning contacts by sport and day', L.sports, (r, dc) =>
    ['F', 'G', 'H'].map((c) => 'SUMIFS(Daily!$' + c + ':$' + c + ',Daily!$D:$D,$A' + r + ',Daily!$B:$B,' + dc + ',' + DS + ')')
      .concat(['Pre', 'Post'].map((k) => CC(k, ',Clinical!$E:$E,$A' + r + ',Clinical!$B:$B,' + dc))).join('+').replace(/^/, '='));
  matrix('Injury / complaint by day', L.cat, (r, dc) => '=' + CNT('J', 'AC', '$A' + r, ',Clinical!$B:$B,' + dc));
  matrix('Body region by day', L.region, (r, dc) => '=' + CNT('K', 'AD', '$A' + r, ',Clinical!$B:$B,' + dc));
  matrix('Serious or flagged injuries by sport and day', L.sports, (r, dc) => '=COUNTIFS(Clinical!$E:$E,$A' + r + ',Clinical!$B:$B,' + dc + ',Clinical!$O:$O,"Yes",' + CS + ')');

  // Injury by sport: one row per complaint / diagnosis, one column per sport.
  marks.sportHdr = rows.length;
  const sh = rows.length + 1;
  push(['Injury / complaint by sport'].concat(L.sports, ['Total']));
  L.cat.forEach((c) => {
    const r = rows.length + 1;
    push([c].concat(L.sports.map((sp, i) => '=' + CNT('J', 'AC', '$A' + r, ',Clinical!$E:$E,' + colL(i + 1) + '$' + sh)),
      ['=SUM(B' + r + ':' + colL(L.sports.length) + r + ')']));
  });
  push([]);

  push(['Interventions', 'In encounters', 'In daily summaries (venue-days)']);
  L.mgmt.forEach((m) => {
    const r = rows.length + 1;
    push([m,
      '=COUNTIFS(Clinical!$L:$L,"*"&$A' + r + '&"*",' + CS + ')',
      '=COUNTIFS(Daily!$J:$J,"*"&$A' + r + '&"*",' + DS + ')']);
  });
  marks.end = rows.length;
  return { rows, marks };
}

async function metaTabs() {
  const m = await call('GET', '?fields=sheets.properties');
  const out = {};
  (m.sheets || []).forEach((s) => { out[s.properties.title] = s.properties.sheetId; });
  return out;
}

async function writeSummary(cfg) {
  const tabs = await metaTabs();
  let extra = [];
  try { extra = (await db.query('SELECT DISTINCT date FROM records')).rows.map((x) => x.date); } catch (e) { extra = []; }
  const { rows, marks } = summaryRows(cfg, extra);
  await call('POST', '/values/' + enc('Summary!A:BZ') + ':clear', {});
  await call('PUT', '/values/' + enc('Summary!A1') + '?valueInputOption=USER_ENTERED', { values: rows });
  const sid = tabs.Summary;
  if (sid != null) {
    const bold = (r0, r1) => ({ repeatCell: { range: { sheetId: sid, startRowIndex: r0, endRowIndex: r1, startColumnIndex: 0, endColumnIndex: 10 }, cell: { userEnteredFormat: { textFormat: { bold: true } } }, fields: 'userEnteredFormat.textFormat.bold' } });
    const reqs = [
      ...marks.hdr.map((r) => bold(r, r + 1)),
      { repeatCell: { range: { sheetId: sid, startRowIndex: marks.sportHdr, endRowIndex: marks.sportHdr + 1, startColumnIndex: 0, endColumnIndex: L.sports.length + 2 }, cell: { userEnteredFormat: { textFormat: { bold: true }, backgroundColor: { red: 0.88, green: 0.93, blue: 0.91 } } }, fields: 'userEnteredFormat(textFormat,backgroundColor)' } },
      ...marks.hdr.map((r) => ({ repeatCell: { range: { sheetId: sid, startRowIndex: r, endRowIndex: r + 1, startColumnIndex: 1, endColumnIndex: marks.dayCount + 1 }, cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'd mmm' }, horizontalAlignment: 'RIGHT' } }, fields: 'userEnteredFormat(numberFormat,horizontalAlignment)' } })),
      bold(0, 1), bold(3, 4), bold(marks.venueStart - 2, marks.venueStart - 1), bold(marks.dayStart - 2, marks.dayStart - 1),
      { repeatCell: { range: { sheetId: sid, startRowIndex: marks.dayStart - 1, endRowIndex: marks.dayEnd, startColumnIndex: 0, endColumnIndex: 1 }, cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'ddd d mmm' }, horizontalAlignment: 'LEFT' } }, fields: 'userEnteredFormat(numberFormat,horizontalAlignment)' } },
      { updateDimensionProperties: { range: { sheetId: sid, dimension: 'COLUMNS', startIndex: 0, endIndex: 1 }, properties: { pixelSize: 300 }, fields: 'pixelSize' } }
    ];
    await call('POST', ':batchUpdate', { requests: reqs });
  }
}

// Creates missing tabs, headers and formats, then writes the Summary formulas.
async function setup(cfg) {
  let tabs = await metaTabs();
  const add = ['Clinical', 'Daily', 'Summary'].filter((n) => tabs[n] == null);
  if (add.length) {
    await call('POST', ':batchUpdate', { requests: add.map((title) => ({ addSheet: { properties: { title, gridProperties: { rowCount: 1000, columnCount: 60 } } } })) });
    tabs = await metaTabs();
  }
  for (const key of ['clinical', 'daily']) {
    const t = TABS[key];
    await call('PUT', '/values/' + enc(t.name + '!A1:' + t.last + '1') + '?valueInputOption=RAW', { values: [t.head] });
    const sid = tabs[t.name];
    await call('POST', ':batchUpdate', {
      requests: [
        { updateSheetProperties: { properties: { sheetId: sid, gridProperties: { frozenRowCount: 1 } }, fields: 'gridProperties.frozenRowCount' } },
        { repeatCell: { range: { sheetId: sid, startRowIndex: 0, endRowIndex: 1 }, cell: { userEnteredFormat: { textFormat: { bold: true }, backgroundColor: { red: 0.82, green: 0.93, blue: 0.91 } } }, fields: 'userEnteredFormat(textFormat,backgroundColor)' } },
        { repeatCell: { range: { sheetId: sid, startRowIndex: 1, startColumnIndex: 1, endColumnIndex: 2 }, cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'yyyy-mm-dd' } } }, fields: 'userEnteredFormat.numberFormat' } },
        { autoResizeDimensions: { dimensions: { sheetId: sid, dimension: 'COLUMNS', startIndex: 1, endIndex: t.head.length } } }
      ]
    });
  }
  await writeSummary(cfg);
}

// Rewrites both data tabs from the database (repairs gaps and duplicates).
async function resyncAll(docs, cfg) {
  const out = { clinical: 0, daily: 0 };
  for (const key of ['clinical', 'daily']) {
    const t = TABS[key];
    await call('POST', '/values/' + enc(t.name + '!A2:' + t.last) + ':clear', {});
    const mine = docs.filter((d) => d.type === key)
      .sort((a, b) => (a.date + String(a.createdAt)).localeCompare(b.date + String(b.createdAt)));
    out[key] = mine.length;
    for (let i = 0; i < mine.length; i += 2000) {
      const chunk = mine.slice(i, i + 2000).map((d) => rowFor(d, cfg));
      await call('PUT', '/values/' + enc(t.name + '!A' + (2 + i)) + '?valueInputOption=RAW', { values: chunk });
    }
  }
  await setStatus(true);
  return out;
}

module.exports = {
  mode, configured, sheetUrl, serviceEmail, syncOne, setup, resyncAll, writeSummary, setRequester, setStatus,
  rowFor, serial, CLIN_HEAD, DAILY_HEAD
};
