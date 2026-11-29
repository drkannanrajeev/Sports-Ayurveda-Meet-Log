'use strict';
require('./env');
// Focused checks of apps-script/Code.gs against the strict Apps Script mock.
const assert = require('assert');
const sheets = require('../lib/sheets');
const { useScriptSheets } = require('./script-fake');
const { defaults } = require('../lib/cfg');

let passed = 0;
async function t(name, fn) {
  try { await fn(); passed++; console.log('  ok  ' + name); }
  catch (e) { console.error('  FAIL ' + name + '\n       ' + (e.stack || e)); process.exitCode = 1; }
}

const cfg = defaults();
function clin(over) {
  return Object.assign({
    id: 'c_unit0001', type: 'clinical', date: '2026-10-26', venue: 'v01', recorder: 'Dr Asha', sport: 'Karate', age: 'Junior (U17)', sex: 'Male', district: 'Kozhikode',
    enc: 'New case', onset: 'Acute (this event)', cat: 'Muscle strain', region: 'Hamstring', mgmt: ['Cold application'], outcome: 'Returned to play',
    referral: 'None', serious: false, code: '', notes: '', status: 'active', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    audit: [{ act: 'create' }]
  }, over || {});
}
const kindAt = (fake, tab, r, c) => fake.tabs[tab].kind[r + ',' + c];

(async () => {
  await t('refuses to run until TOKEN is changed, and refuses a wrong token', async () => {
    const raw = useScriptSheets({ rawCode: true, noWire: true });
    await assert.rejects(() => raw.send('GET', '?fields=sheets.properties', null, 'anything'), /Set TOKEN/);
    const f = useScriptSheets({ noWire: true });
    await assert.rejects(() => f.send('GET', '?fields=sheets.properties', null, 'wrong'), /Wrong token/);
    await assert.rejects(() => f.send('GET', '/bogus', null), /Unsupported/);
  });

  const fake = useScriptSheets({ withSheet1: true });

  await t('setup creates the three tabs next to the default Sheet1, with headers, frozen row and date format', async () => {
    await sheets.setup(cfg);
    assert.deepEqual(Object.keys(fake.tabs).sort(), ['Clinical', 'Daily', 'Sheet1', 'Summary']);
    assert.equal(fake.tabs.Clinical.rows[0][0], 'Record ID');
    assert.equal(fake.tabs.Daily.rows[0][3], 'Sport');
    assert.equal(fake.tabs.Clinical.frozen, 1);
    assert.ok(fake.styles.some((s) => s[1] === 'numberFormat' && s[2] === 'yyyy-mm-dd'));
    assert.ok(fake.styles.some((s) => s[1] === 'weight' && s[2] === 'bold'));
    assert.equal(kindAt(fake, 'Summary', 5, 2), 'formula', 'summary formulas are real formulas');
  });

  await t('setup can be run again without error', async () => {
    await sheets.setup(cfg);
    assert.deepEqual(Object.keys(fake.tabs).sort(), ['Clinical', 'Daily', 'Sheet1', 'Summary']);
  });

  await t('a new entry is appended and the same entry is updated in place', async () => {
    assert.equal(await sheets.syncOne(clin(), cfg), 'ok');
    assert.equal(fake.tabs.Clinical.rows.length, 2);
    for (let i = 0; i < 5; i++) await sheets.syncOne(clin({ region: i % 2 ? 'Knee' : 'Ankle' }), cfg);
    assert.equal(fake.tabs.Clinical.rows.length, 2, 'no duplicate rows');
    assert.equal(fake.tabs.Clinical.rows[1][10], 'Ankle');
    await sheets.syncOne(clin({ id: 'c_unit0002' }), cfg);
    assert.equal(fake.tabs.Clinical.rows.length, 3);
    assert.ok(fake.locks.n > 0, 'writes take the script lock');
  });

  await t('RAW text is stored exactly: formulas stay text, "007" stays text, numbers stay numbers', async () => {
    await sheets.syncOne(clin({ id: 'c_unit0003', code: '007', notes: '=HYPERLINK("http://x","y")' }), cfg);
    const r = fake.tabs.Clinical.rows.findIndex((x) => x[0] === 'c_unit0003') + 1;
    assert.equal(fake.tabs.Clinical.rows[r - 1][15], '007');
    assert.equal(kindAt(fake, 'Clinical', r, 16), 'text');
    assert.equal(fake.tabs.Clinical.rows[r - 1][16], '=HYPERLINK("http://x","y")');
    assert.equal(kindAt(fake, 'Clinical', r, 17), 'text');
    assert.equal(typeof fake.tabs.Clinical.rows[r - 1][1], 'number', 'date is a serial number');
    assert.equal(kindAt(fake, 'Clinical', r, 22), 'number', 'edit count is a number');
  });

  await t('daily summary rows keep numbers as numbers', async () => {
    const d = { id: 'daily_2026-10-26_v01_karate', type: 'daily', date: '2026-10-26', venue: 'v01', sport: 'Karate', recorder: 'Dr Asha', preventive: 40, preCond: 22, postCond: 18, sessions: 3, mgmt: [], issues: ['None'], notes: '', status: 'active', updatedAt: new Date().toISOString() };
    await sheets.syncOne(d, cfg);
    await sheets.syncOne(Object.assign({}, d, { preventive: 55 }), cfg);
    assert.equal(fake.tabs.Daily.rows.length, 2);
    assert.strictEqual(fake.tabs.Daily.rows[1][5], 55);
    assert.equal(fake.tabs.Daily.rows[1][3], 'Karate');
  });

  await t('resync of 3000 entries grows the sheet, clears old rows and leaves no duplicates', async () => {
    const docs = [];
    for (let i = 0; i < 3000; i++) docs.push(clin({ id: 'c_bulk' + String(i).padStart(5, '0'), date: '2026-10-2' + (5 + (i % 7)) }));
    const out = await sheets.resyncAll(docs, cfg);
    assert.equal(out.clinical, 3000);
    assert.equal(fake.tabs.Clinical.rows.length, 3001);
    assert.equal(new Set(fake.tabs.Clinical.rows.slice(1).map((x) => x[0])).size, 3000);
    assert.ok(fake.tabs.Clinical.maxRows >= 3001);
    assert.equal(fake.tabs.Daily.rows.length, 1, 'daily tab cleared back to the header');
    // and a smaller resync afterwards removes the leftovers
    await sheets.resyncAll(docs.slice(0, 5), cfg);
    assert.equal(fake.tabs.Clinical.rows.length, 6);
  });

  await t('summary rewrite clears and rebuilds the tab', async () => {
    const more = JSON.parse(JSON.stringify(cfg));
    more.venues[0].name = 'Renamed Venue';
    await sheets.writeSummary(more);
    assert.ok(fake.tabs.Summary.rows.some((x) => x[0] === 'Renamed Venue'));
    assert.ok(!fake.tabs.Summary.rows.some((x) => x[0] === 'Venue 1'));
  });

  console.log('\n' + passed + ' bridge checks passed' + (process.exitCode ? ', some failed' : ''));
  process.exit(process.exitCode || 0);
})().catch((e) => { console.error(e); process.exit(1); });
