'use strict';
require('./env');
process.env.SESSION_SECRET = 'test-secret-0123456789abcdef';
process.env.ADMIN_PIN = 'coord-9911';
const assert = require('assert');
const H = require('./harness');

const login = require('../api/login');
const config = require('../api/config');
const recordsApi = require('../api/records');
const admin = require('../api/admin');
const cron = require('../api/cron');
const sheets = require('../lib/sheets');

let passed = 0;
async function t(name, fn) {
  try { await fn(); passed++; console.log('  ok  ' + name); }
  catch (e) { console.error('  FAIL ' + name + '\n       ' + (e.stack || e)); process.exitCode = 1; }
}

function clinical(over) {
  return Object.assign({
    id: 'c_' + Math.random().toString(36).slice(2, 10), type: 'clinical', date: '2026-10-26', venue: 'v01', recorder: 'Dr Asha',
    sport: 'Karate', age: 'Junior (U17)', sex: 'Male', district: 'Kozhikode', enc: 'New case', onset: 'Acute (this event)', cat: 'Muscle strain',
    region: 'Hamstring', mgmt: ['Abhyanga (oil massage)', 'Cold application'], outcome: 'Returned to play', referral: 'None',
    serious: false, code: 'v1-014', notes: ''
  }, over || {});
}

(async () => {
  await H.useMemoryDb();
  const fake = process.env.SHEETS_MODE === 'script' ? require('./script-fake').useScriptSheets() : H.useFakeSheets();
  console.log('Google Sheet transport: ' + (process.env.SHEETS_MODE === 'script' ? 'Apps Script bridge (mock)' : 'Sheets API (fake)'));
  const db = require('../lib/db');
  await db.ready();

  let adminTok, v1Tok, v2Tok, viewTok, pins;

  await t('sign-in screen lists the 10 roster venues without a token', async () => {
    const r = await H.call(login, 'GET');
    assert.equal(r.code, 200);
    assert.equal(r.body.venues.length, 10);
    assert.equal(r.body.venues[0].name, 'Venue 1');
  });

  await t('coordinator signs in; wrong PIN is refused', async () => {
    let r = await H.call(login, 'POST', { who: 'admin', pin: 'nope' });
    assert.equal(r.code, 401);
    r = await H.call(login, 'POST', { who: 'admin', pin: 'coord-9911' });
    assert.equal(r.code, 200);
    adminTok = r.body.token;
    assert.equal(r.body.role, 'admin');
  });

  await t('venue PIN cannot sign in before PINs exist', async () => {
    const r = await H.call(login, 'POST', { who: 'v01', pin: '123456' });
    assert.equal(r.code, 401);
  });

  await t('only the coordinator can generate PINs', async () => {
    const r = await H.call(admin, 'POST', { action: 'pins-generate', targets: ['v01'] }, { token: 'garbage' });
    assert.equal(r.code, 401);
  });

  await t('coordinator generates PINs for all venues and viewer', async () => {
    const ids = Array.from({ length: 10 }, (_, i) => 'v' + String(i + 1).padStart(2, '0')).concat(['viewer']);
    const r = await H.call(admin, 'POST', { action: 'pins-generate', targets: ids }, { token: adminTok });
    assert.equal(r.code, 200);
    pins = r.body.pins;
    assert.equal(Object.keys(pins).length, 11);
    assert.equal(new Set(Object.values(pins)).size, 11, 'PINs are unique');
    // stored hashed, never plain
    const row = await db.getConfig('pins');
    assert.ok(!JSON.stringify(row).includes(pins.v01));
  });

  await t('venue, other venue and viewer sign in', async () => {
    let r = await H.call(login, 'POST', { who: 'v01', pin: pins.v01 }); assert.equal(r.code, 200); v1Tok = r.body.token; assert.equal(r.body.venue, 'v01');
    r = await H.call(login, 'POST', { who: 'v02', pin: pins.v02 }); assert.equal(r.code, 200); v2Tok = r.body.token;
    r = await H.call(login, 'POST', { who: 'viewer', pin: pins.viewer }); assert.equal(r.code, 200); viewTok = r.body.token;
    r = await H.call(login, 'POST', { who: 'v03', pin: pins.v01 }); assert.equal(r.code, 401, "venue 1's PIN does not open venue 3");
  });

  await t('sign-in is rate limited per address', async () => {
    let last;
    for (let i = 0; i < 14; i++) last = await H.call(login, 'POST', { who: 'v05', pin: '000000' }, { ip: '9.9.9.9' });
    assert.equal(last.code, 429);
    const ok = await H.call(login, 'POST', { who: 'v05', pin: pins.v05 }, { ip: '8.8.8.8' });
    assert.equal(ok.code, 200);
  });

  await t('config returns lists to everyone and admin extras only to admin', async () => {
    let r = await H.call(config, 'GET', null, { token: v1Tok });
    assert.equal(r.code, 200); assert.ok(r.body.lists.cat.length > 10); assert.equal(r.body.pinsSet, undefined);
    r = await H.call(config, 'GET', null, { token: adminTok });
    assert.equal(r.body.pinsSet.v01, true);
    assert.equal(r.body.sheet.configured, true);
  });

  await t('sheet is not set up yet: save still succeeds and the sheet reports failure', async () => {
    const rec = clinical({ id: 'c_first0001' });
    const r = await H.call(recordsApi, 'POST', { action: 'save', rec }, { token: v1Tok });
    assert.equal(r.code, 200);
    assert.equal(r.body.rec.audit[0].act, 'create');
    assert.equal(r.body.sheet, 'failed');
  });

  await t('coordinator sets up the sheet: tabs, headers, summary formulas, existing entry copied', async () => {
    const r = await H.call(admin, 'POST', { action: 'sheet-setup' }, { token: adminTok });
    assert.equal(r.code, 200, JSON.stringify(r.body));
    assert.deepEqual(Object.keys(fake.tabs).sort(), ['Clinical', 'Daily', 'Summary']);
    assert.equal(fake.tabs.Clinical.rows[0][0], 'Record ID');
    assert.equal(fake.tabs.Clinical.rows.length, 2);
    assert.equal(fake.tabs.Clinical.rows[1][0], 'c_first0001');
    assert.equal(fake.tabs.Clinical.rows[1][1], sheets.serial('2026-10-26'));
    const sum = fake.tabs.Summary.rows;
    const flat = sum.map((x) => x.join('|')).join('\n');
    assert.ok(flat.includes('Clinical encounters'));
    assert.ok(/Total service contacts\|=B5\+B15\+B16\+B17\|/.test(flat), 'service contacts formula points at the right rows');
    assert.equal(sum[14][0], 'Athletes receiving preventive care'); // row 15
    assert.equal(sum[15][0], 'Athletes receiving pre-event conditioning'); // row 16
    assert.equal(sum[16][0], 'Athletes receiving post-event conditioning / recovery'); // row 17
  });

  await t('new entry appears in the sheet immediately (append)', async () => {
    const rec = clinical({ id: 'c_second002', sport: 'Athletics', cat: 'Suspected fracture', region: 'Ankle', referral: 'Hospital / ambulance' });
    const r = await H.call(recordsApi, 'POST', { action: 'save', rec }, { token: v1Tok });
    assert.equal(r.code, 200);
    assert.equal(r.body.sheet, 'ok');
    assert.equal(r.body.rec.serious, true, 'suspected fracture is flagged automatically');
    assert.equal(fake.tabs.Clinical.rows.length, 3);
    assert.equal(fake.tabs.Clinical.rows[2][14], 'Yes');
  });

  await t('a retried upload does not duplicate the entry or the sheet row', async () => {
    const rec = clinical({ id: 'c_retry0003' });
    await H.call(recordsApi, 'POST', { action: 'save', rec }, { token: v1Tok });
    const before = fake.tabs.Clinical.rows.length;
    const r = await H.call(recordsApi, 'POST', { action: 'save', rec }, { token: v1Tok });
    assert.equal(r.code, 200); assert.equal(r.body.changed, false);
    assert.equal(r.body.rec.audit.length, 1);
    assert.equal(fake.tabs.Clinical.rows.length, before);
  });

  await t('editing updates the same row and records what changed', async () => {
    const rec = clinical({ id: 'c_edit00004', region: 'Knee' });
    await H.call(recordsApi, 'POST', { action: 'save', rec }, { token: v1Tok });
    const rows = fake.tabs.Clinical.rows.length;
    const r = await H.call(recordsApi, 'POST', { action: 'save', rec: Object.assign({}, rec, { region: 'Ankle', recorder: 'Dr Ravi' }) }, { token: v1Tok });
    assert.equal(r.code, 200);
    const last = r.body.rec.audit[r.body.rec.audit.length - 1];
    assert.equal(last.act, 'edit');
    assert.deepEqual(last.ch.region, ['Knee', 'Ankle']);
    assert.equal(last.who, 'Dr Ravi');
    assert.equal(fake.tabs.Clinical.rows.length, rows, 'no extra row');
    const row = fake.tabs.Clinical.rows.find((x) => x[0] === 'c_edit00004');
    assert.equal(row[10], 'Ankle');
    assert.equal(row[21], 1, 'edit count');
  });

  await t('void and restore keep the entry and the history', async () => {
    let r = await H.call(recordsApi, 'POST', { action: 'void', id: 'c_edit00004', reason: 'Duplicate entry', who: 'Dr Asha' }, { token: v1Tok });
    assert.equal(r.code, 200); assert.equal(r.body.rec.status, 'voided');
    assert.equal(fake.tabs.Clinical.rows.find((x) => x[0] === 'c_edit00004')[17], 'voided');
    r = await H.call(recordsApi, 'POST', { action: 'void', id: 'c_edit00004', reason: 'Not a reason', who: 'x' }, { token: v1Tok });
    assert.equal(r.code, 400);
    r = await H.call(recordsApi, 'POST', { action: 'restore', id: 'c_edit00004', who: 'Dr Asha' }, { token: v1Tok });
    assert.equal(r.body.rec.status, 'active');
    assert.deepEqual(r.body.rec.audit.map((a) => a.act), ['create', 'edit', 'void', 'restore']);
  });

  await t('a venue cannot write or change another venue; viewer cannot write', async () => {
    let r = await H.call(recordsApi, 'POST', { action: 'save', rec: clinical({ venue: 'v02' }) }, { token: v1Tok });
    assert.equal(r.code, 403);
    r = await H.call(recordsApi, 'POST', { action: 'void', id: 'c_second002', reason: 'Entered in error', who: 'x' }, { token: v2Tok });
    assert.equal(r.code, 403);
    r = await H.call(recordsApi, 'POST', { action: 'save', rec: Object.assign(clinical({ id: 'c_second002' }), { venue: 'v02' }) }, { token: v2Tok });
    assert.equal(r.code, 403, 'cannot overwrite another venue by reusing its id');
    r = await H.call(recordsApi, 'POST', { action: 'save', rec: clinical() }, { token: viewTok });
    assert.equal(r.code, 403);
    r = await H.call(recordsApi, 'GET', null, { token: viewTok });
    assert.equal(r.code, 200);
  });

  await t('coordinator can correct any venue', async () => {
    const r = await H.call(recordsApi, 'POST', { action: 'void', id: 'c_second002', reason: 'Wrong venue or date', who: 'Coordinator' }, { token: adminTok });
    assert.equal(r.code, 200);
    await H.call(recordsApi, 'POST', { action: 'restore', id: 'c_second002', who: 'Coordinator' }, { token: adminTok });
  });

  await t('server rejects invalid data', async () => {
    const bad = [
      [{ cat: 'Not a thing' }, 'bad complaint'],
      [{ date: '2026-02-30' }, 'not a real date'],
      [{ mgmt: [] }, 'no management'],
      [{ recorder: 'A' }, 'short recorder'],
      [{ cat: 'Suspected dislocation', referral: 'None' }, 'serious without referral'],
      [{ code: 'Ravi Kumar' }, 'name-like athlete code'],
      [{ id: 'bad id!' }, 'bad id'],
      [{ sex: 'Unknown' }, 'bad sex'],
      [{ phone: '12345' }, 'bad phone'],
      [{ ageYears: 200 }, 'bad age'],
      [{ district: 'Atlantis' }, 'bad district']
    ];
    for (const [over, label] of bad) {
      const r = await H.call(recordsApi, 'POST', { action: 'save', rec: clinical(over) }, { token: v1Tok });
      assert.equal(r.code, 400, label + ' -> ' + r.code + ' ' + JSON.stringify(r.body));
    }
  });

  await t('daily summary: one per venue per day, update in place, numbers validated', async () => {
    const rec = { id: 'daily_2026-10-26_v01_karate', type: 'daily', date: '2026-10-26', venue: 'v01', sport: 'Karate', recorder: 'Dr Asha', preventive: 40, preCond: 22, postCond: 18, sessions: 3, mgmt: ['Abhyanga (oil massage)'], issues: ['None'], notes: '' };
    let r = await H.call(recordsApi, 'POST', { action: 'save', rec }, { token: v1Tok });
    assert.equal(r.code, 200);
    assert.equal(fake.tabs.Daily.rows.length, 2);
    r = await H.call(recordsApi, 'POST', { action: 'save', rec: Object.assign({}, rec, { preventive: 55 }) }, { token: v1Tok });
    assert.equal(r.code, 200);
    assert.equal(fake.tabs.Daily.rows.length, 2, 'updated, not appended');
    assert.equal(fake.tabs.Daily.rows[1][5], 55);
    assert.equal(fake.tabs.Daily.rows[1][6], 22, 'pre-event conditioning');
    assert.equal(fake.tabs.Daily.rows[1][7], 18, 'post-event conditioning');
    assert.equal(fake.tabs.Daily.rows[1][8], 3, 'sessions');
    assert.equal(fake.tabs.Daily.rows[1][3], 'Karate');
    r = await H.call(recordsApi, 'POST', { action: 'save', rec: Object.assign({}, rec, { id: 'daily_2026-10-27_v01_karate' }) }, { token: v1Tok });
    assert.equal(r.code, 400, 'id must match date, venue and sport');
    // a second sport at the same venue and day is its own summary, not an overwrite
    const wushu = Object.assign({}, rec, { id: 'daily_2026-10-26_v01_wushu', sport: 'Wushu', preventive: 12 });
    r = await H.call(recordsApi, 'POST', { action: 'save', rec: wushu }, { token: v1Tok });
    assert.equal(r.code, 200, JSON.stringify(r.body));
    assert.equal(fake.tabs.Daily.rows.length, 3, 'second sport appended');
    assert.equal(fake.tabs.Daily.rows[1][5], 55, 'first sport untouched');
    r = await H.call(recordsApi, 'POST', { action: 'save', rec: Object.assign({}, wushu, { sport: 'Not a sport' }) }, { token: v1Tok });
    assert.equal(r.code, 400);
    r = await H.call(recordsApi, 'POST', { action: 'save', rec: Object.assign({}, rec, { sport: undefined }) }, { token: v1Tok });
    assert.equal(r.code, 400, 'sport is required on a daily summary');
    r = await H.call(recordsApi, 'POST', { action: 'save', rec: Object.assign({}, rec, { sessions: -2 }) }, { token: v1Tok });
    assert.equal(r.code, 400);
    r = await H.call(recordsApi, 'POST', { action: 'save', rec: Object.assign({}, rec, { sessions: '' }) }, { token: v1Tok });
    assert.equal(r.code, 400);
  });

  await t('extra details: district, age, phone, referral reason are saved, optional, and the phone is hidden from view-only', async () => {
    const full = clinical({ id: 'c_extra0001', cat: 'Wound / laceration', mgmt: ['Murivenna application', 'Wound cleaning / dressing'], district: 'Kozhikode', name: ' Asha Nair ', ageYears: 15, phone: '+91 98765 43210', who: 'Athlete', referral: 'On-site medical team', refWhy: 'Needs sutures' });
    let r = await H.call(recordsApi, 'POST', { action: 'save', rec: full }, { token: v1Tok });
    assert.equal(r.code, 200, JSON.stringify(r.body));
    assert.equal(r.body.rec.phone, '9876543210');
    assert.equal(r.body.rec.name, 'Asha Nair');
    assert.equal(r.body.rec.ageYears, 15);
    const bare = await H.call(recordsApi, 'POST', { action: 'save', rec: clinical({ id: 'c_extra0002' }) }, { token: v1Tok });
    assert.equal(bare.code, 200);
    assert.equal(bare.body.rec.phone, '');
    assert.equal(bare.body.rec.ageYears, null);
    const adm = await H.call(recordsApi, 'GET', null, { token: v1Tok, query: { since: '0' } });
    assert.equal(adm.body.recs.find((x) => x.id === 'c_extra0001').phone, '9876543210');
    const vw = await H.call(recordsApi, 'GET', null, { token: viewTok, query: { since: '0' } });
    const seen = vw.body.recs.find((x) => x.id === 'c_extra0001');
    assert.ok(seen && seen.phone === undefined && seen.name === undefined, 'viewer does not receive phone numbers or names');
    assert.equal(seen.district, 'Kozhikode');
    const row = fake.tabs.Clinical.rows.find((x) => x[0] === 'c_extra0001');
    assert.ok(row, 'row reached the sheet');
    assert.deepEqual(row.slice(22, 27), ['Kozhikode', 15, 'Athlete', '9876543210', 'Needs sutures']);
    const sum = fake.tabs.Summary.rows.map((x) => x[0]);
    for (const t of ['Encounters by sport and day', 'Preventive + conditioning contacts by sport and day', 'Injury / complaint by day', 'Body region by day']) assert.ok(sum.includes(t), t);
  });

  await t('text that looks like a formula is stored as plain text', async () => {
    const rec = clinical({ id: 'c_formula05', notes: '=HYPERLINK("http://evil","x")' });
    await H.call(recordsApi, 'POST', { action: 'save', rec }, { token: v1Tok });
    const row = fake.tabs.Clinical.rows.find((x) => x[0] === 'c_formula05');
    assert.equal(row[16], '=HYPERLINK("http://evil","x")');
    assert.ok(fake.calls.filter((c) => c.includes('valueInputOption')).length > 0);
  });

  await t('district is mandatory; per-athlete conditioning needs no injury fields and stays out of injury counts', async () => {
    const nod = clinical({ id: 'c_nodist001' }); delete nod.district;
    let r = await H.call(recordsApi, 'POST', { action: 'save', rec: nod }, { token: v1Tok });
    assert.equal(r.code, 400, 'missing district rejected');
    const cond = { id: 'c_cond00001', type: 'clinical', date: '2026-10-26', venue: 'v01', recorder: 'Dr Asha', sport: 'Karate', age: 'Junior (U17)', sex: 'Female', district: 'Kannur', enc: 'Pre-event conditioning', mgmt: ['Stretching / mobility'], name: 'Meera' };
    r = await H.call(recordsApi, 'POST', { action: 'save', rec: cond }, { token: v1Tok });
    assert.equal(r.code, 200, JSON.stringify(r.body));
    assert.equal(r.body.rec.cat, ''); assert.equal(r.body.rec.serious, false); assert.equal(r.body.rec.referral, 'None');
    const bad = await H.call(recordsApi, 'POST', { action: 'save', rec: Object.assign({}, cond, { id: 'c_cond00002', enc: 'Mid-event conditioning' }) }, { token: v1Tok });
    assert.equal(bad.code, 400);
    const sum = fake.tabs.Summary ? fake.tabs.Summary.rows : [];
    const flat = sum.map((x) => x.join('|')).join('\n');
    assert.ok(/Pre-event conditioning"/.test(flat), 'summary counts per-athlete conditioning');
    assert.ok(flat.includes('Injury / complaint by sport'), 'injury by sport grid');
    assert.ok(flat.includes('<>Pre-event conditioning'), 'injury counts exclude conditioning rows');
  });

  await t('several complaints and body regions per visit: validated, flagged, and written to the sheet', async () => {
    const multi = clinical({ id: 'c_multi0001', cat: 'Muscle strain', region: 'Hamstring', moreCats: ['Ankle sprain', 'Muscle strain', 'Suspected fracture'], moreRegions: ['Ankle'], referral: 'On-site medical team' });
    let r = await H.call(recordsApi, 'POST', { action: 'save', rec: multi }, { token: v1Tok });
    assert.equal(r.code, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.rec.moreCats, ['Ankle sprain', 'Suspected fracture'], 'main complaint is not repeated');
    assert.equal(r.body.rec.serious, true, 'a flagged extra complaint makes the visit serious');
    const row = fake.tabs.Clinical.rows.find((x) => x[0] === 'c_multi0001');
    assert.equal(row[28], 'Ankle sprain; Suspected fracture');
    assert.equal(row[29], 'Ankle');
    r = await H.call(recordsApi, 'POST', { action: 'save', rec: clinical({ id: 'c_multi0002', moreCats: ['Fever', 'Headache', 'Back pain', 'Nosebleed'] }) }, { token: v1Tok });
    assert.equal(r.code, 400, 'more than three extras refused');
  });

  await t('44 events plus Other: the injury-by-sport grid uses correct column letters past Z', async () => {
    assert.equal(require('../lib/lists.json').sports.length, 45);
    const rowsS = fake.tabs.Summary.rows;
    const h = rowsS.findIndex((x) => x[0] === 'Injury / complaint by sport');
    assert.ok(h > 0, 'grid exists');
    assert.equal(rowsS[h].length, 47, 'label + 45 sports + total');
    assert.equal(rowsS[h][45], 'Other');
    const first = rowsS[h + 1];
    assert.ok(first[27].includes('AB$' + (h + 1)), 'sport 27 refers to column AB: ' + first[27]);
    assert.ok(first[1].includes('B$' + (h + 1)));
    assert.equal(first[46], '=SUM(B' + (h + 2) + ':AT' + (h + 2) + ')');
  });

  await t('entries can be dated on any real day, and the Summary tab gets a column for it', async () => {
    const far = clinical({ id: 'c_far000001', date: '2027-03-05' });
    let r = await H.call(recordsApi, 'POST', { action: 'save', rec: far }, { token: v1Tok });
    assert.equal(r.code, 200, JSON.stringify(r.body));
    const old = clinical({ id: 'c_far000002', date: '2026-09-01' });
    r = await H.call(recordsApi, 'POST', { action: 'save', rec: old }, { token: v1Tok });
    assert.equal(r.code, 200);
    await sheets.writeSummary(await require('../lib/cfg').loadCfg());
    const serials = fake.tabs.Summary.rows.map((x) => x[0]);
    assert.ok(serials.includes(sheets.serial('2027-03-05')), 'later day has a row in By day');
    assert.ok(serials.includes(sheets.serial('2026-09-01')), 'earlier day has a row in By day');
  });

  await t('incremental sync returns only newer records', async () => {
    const all = await H.call(recordsApi, 'GET', null, { token: v2Tok, query: { since: '0' } });
    const max = Math.max.apply(null, all.body.recs.map((r) => r.rev));
    const none = await H.call(recordsApi, 'GET', null, { token: v2Tok, query: { since: String(max) } });
    assert.equal(none.body.recs.length, 0);
    await H.call(recordsApi, 'POST', { action: 'save', rec: clinical({ id: 'c_newest006', venue: 'v02' }) }, { token: v2Tok });
    const one = await H.call(recordsApi, 'GET', null, { token: v1Tok, query: { since: String(max) } });
    assert.equal(one.body.recs.length, 1);
    assert.equal(one.body.recs[0].id, 'c_newest006');
  });

  await t('resync rewrites the sheet from the database and removes duplicates', async () => {
    fake.tabs.Clinical.rows.push(fake.tabs.Clinical.rows[1].slice()); // simulate a stray duplicate row
    const dbCount = (await H.call(recordsApi, 'GET', null, { token: adminTok, query: { since: '0' } })).body.recs.filter((r) => r.type === 'clinical').length;
    const r = await H.call(admin, 'POST', { action: 'sheet-resync' }, { token: adminTok });
    assert.equal(r.code, 200);
    assert.equal(fake.tabs.Clinical.rows.length, dbCount + 1);
    const ids = fake.tabs.Clinical.rows.slice(1).map((x) => x[0]);
    assert.equal(new Set(ids).size, ids.length);
  });

  await t('changing venue names or dates rewrites the sheet', async () => {
    const cur = (await H.call(config, 'GET', null, { token: adminTok })).body.cfg;
    const next = JSON.parse(JSON.stringify(cur));
    next.venues[0].name = '=Main Stadium';
    next.venues[1].name = 'Aquatic Centre';
    next.participation = { Karate: 120 };
    const r = await H.call(admin, 'POST', { action: 'config-save', cfg: next }, { token: adminTok });
    assert.equal(r.code, 200);
    assert.equal(r.body.cfg.venues[0].name, 'Main Stadium', 'leading = is stripped');
    assert.equal(r.body.sheet, 'ok');
    assert.equal(fake.tabs.Clinical.rows.find((x) => x[0] === 'c_first0001')[2], 'Main Stadium');
    assert.ok(fake.tabs.Summary.rows.some((x) => x[0] === 'Aquatic Centre'));
    const lazy = JSON.parse(JSON.stringify(next)); lazy.venues[1].name = 'Aquatic Centre 2';
    const rl = await H.call(admin, 'POST', { action: 'config-save', cfg: lazy, deferSheet: true }, { token: adminTok });
    assert.equal(rl.body.sheet, 'pending', 'save returns at once, sheet is rewritten by a separate call');
    assert.ok(!fake.tabs.Summary.rows.some((x) => x[0] === 'Aquatic Centre 2'));
    const rs = await H.call(admin, 'POST', { action: 'sheet-resync' }, { token: adminTok });
    assert.equal(rs.code, 200);
    assert.ok(fake.tabs.Summary.rows.some((x) => x[0] === 'Aquatic Centre 2'));
    next.venues[1].name = 'Aquatic Centre 2';
    const dup = JSON.parse(JSON.stringify(next)); dup.venues[2].name = 'Aquatic Centre 2';
    const r2 = await H.call(admin, 'POST', { action: 'config-save', cfg: dup }, { token: adminTok });
    assert.equal(r2.code, 400);
    const r3 = await H.call(admin, 'POST', { action: 'config-save', cfg: next }, { token: v1Tok });
    assert.equal(r3.code, 403);
  });

  await t('venues can be added; one with entries cannot be removed; an unused one can', async () => {
    const cur = (await H.call(config, 'GET', null, { token: adminTok })).body.cfg;
    const withNew = JSON.parse(JSON.stringify(cur));
    withNew.venues.push({ id: null, name: 'Indoor Stadium' });
    let r = await H.call(admin, 'POST', { action: 'config-save', cfg: withNew }, { token: adminTok });
    assert.equal(r.code, 200, JSON.stringify(r.body));
    assert.equal(r.body.cfg.venues.length, 11);
    const added = r.body.cfg.venues[10];
    assert.equal(added.id, 'v11');
    // venue 1 has entries: cannot be removed
    const noV1 = JSON.parse(JSON.stringify(r.body.cfg)); noV1.venues = noV1.venues.filter((v) => v.id !== 'v01');
    r = await H.call(admin, 'POST', { action: 'config-save', cfg: noV1 }, { token: adminTok });
    assert.equal(r.code, 400); assert.ok(/already has entries/.test(r.body.error));
    // the new, unused venue can be removed and its PIN goes with it
    await H.call(admin, 'POST', { action: 'pins-generate', targets: ['v11'] }, { token: adminTok });
    const noNew = JSON.parse(JSON.stringify(withNew)); noNew.venues = noNew.venues.filter((v) => v.name !== 'Indoor Stadium');
    noNew.venues.forEach((v, i) => { v.id = cur.venues[i].id; });
    r = await H.call(admin, 'POST', { action: 'config-save', cfg: noNew }, { token: adminTok });
    assert.equal(r.code, 200); assert.equal(r.body.cfg.venues.length, 10);
    assert.equal((await db.getConfig('pins')).v11, undefined);
  });

  await t('regenerating a PIN signs that venue out', async () => {
    const r = await H.call(admin, 'POST', { action: 'pins-generate', targets: ['v02'] }, { token: adminTok });
    const check = await H.call(recordsApi, 'GET', null, { token: v2Tok });
    assert.equal(check.code, 401);
    const again = await H.call(login, 'POST', { who: 'v02', pin: r.body.pins.v02 });
    assert.equal(again.code, 200);
    const stillOk = await H.call(recordsApi, 'GET', null, { token: v1Tok });
    assert.equal(stillOk.code, 200, 'other venues are unaffected');
  });

  await t('nightly sync needs the secret', async () => {
    let r = await H.call(cron, 'GET', null, {});
    assert.equal(r.code, 401);
    process.env.CRON_SECRET = 'cron-secret-xyz';
    r = await H.call(cron, 'GET', null, { token: 'cron-secret-xyz' });
    assert.equal(r.code, 200, JSON.stringify(r.body));
    assert.equal(r.body.ok, true);
  });

  console.log('\n' + passed + ' checks passed' + (process.exitCode ? ', some failed' : ''));
  process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });
