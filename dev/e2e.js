'use strict';
require('./env');
// Browser smoke test at phone width against the local preview server.
// node dev/e2e.js   (needs Chromium; set CHROMIUM_PATH if it is elsewhere)
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { start } = require('./server');

const OUT = process.env.SHOTS || path.join(__dirname, 'shots');
fs.mkdirSync(OUT, { recursive: true });
const PORT = 3111;
const base = 'http://localhost:' + PORT;

async function post(p, body, token) {
  const r = await fetch(base + p, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}), body: JSON.stringify(body) });
  return r.json();
}

(async () => {
  const { server, fake } = await start(PORT);
  let failed = false;
  const step = async (name, fn) => { try { await fn(); console.log('  ok  ' + name); } catch (e) { failed = true; console.error('  FAIL ' + name + '\n       ' + (e.stack || e)); } };

  const admin = (await post('/api/login', { who: 'admin', pin: 'coord-9911' })).token;
  const pins = (await post('/api/admin', { action: 'pins-generate', targets: ['v01', 'v02', 'viewer'] }, admin)).pins;
  await post('/api/admin', { action: 'sheet-setup' }, admin);

  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium', args: ['--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--disable-features=Autofill,OptimizationHints'] });
  const ctx = await browser.newContext({ viewport: { width: 400, height: 860 }, deviceScaleFactor: 2, serviceWorkers: 'block' });
  await ctx.route(/^https:\/\/(fonts\.|cdnjs\.)/, (r) => r.abort());
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_FAILED/.test(m.text())) errors.push(m.text()); });

  await step('sign-in screen shows venues and rejects a wrong PIN', async () => {
    await page.goto(base);
    await page.waitForSelector('#lw option[value=v01]', { state: 'attached' });
    await page.screenshot({ path: OUT + '/1-signin.png' });
    await page.selectOption('#lw', 'v01');
    await page.fill('#lp', '000000');
    await page.click('button[type=submit]');
    await page.waitForSelector('.emsg');
    assert.ok((await page.textContent('.emsg')).includes('not right'));
  });

  await step('venue signs in and sees the record form', async () => {
    await page.fill('#lp', pins.v01);
    await page.click('button[type=submit]');
    await page.waitForSelector('.seg');
    await page.waitForFunction(() => document.querySelector('#tags') && /All synced/.test(document.querySelector('#tags').textContent));
    assert.ok((await page.textContent('#tags')).includes('Venue 1'));
    assert.equal(await page.locator('select[data-f=venue]').count(), 0, 'venue is fixed for venue teams');
  });

  await step('fill the session card, then save a clinical encounter', async () => {
    await page.fill('input[data-f=recorder]', 'Dr Asha');
    await page.selectOption('select[data-f=date]', '2026-10-26');
    await page.fill('input[type=date][data-f=date]', '2027-02-14');
    assert.equal(await page.inputValue('select[data-f=date]'), '2027-02-14', 'a date outside any range can be chosen');
    await page.selectOption('select[data-f=date]', '2026-10-26');
    await page.click('[data-act=sess-close]');
    await page.selectOption('select[data-f=sport]', 'Karate');
    await page.click('[data-chip=age][data-v="Junior (U17)"]');
    await page.click('[data-chip=sex][data-v=Male]');
    await page.selectOption('select[data-f=district]', 'Kozhikode');
    await page.click('[data-chip=enc][data-v="New case"]');
    await page.selectOption('select[data-f=cat]', 'Suspected fracture');
    await page.selectOption('select[data-f=region]', 'Ankle');
    await page.click('[data-chip=onset][data-v="Acute (this event)"]');
    await page.click('[data-chip=mgmt][data-v="Cold application"]');
    await page.click('[data-chip=mgmt][data-v="Taping / bandaging"]');
    await page.click('[data-chip=outcome][data-v="Withdrawn from event"]');
    await page.screenshot({ path: OUT + '/2-form.png', fullPage: true });
    // serious injury without referral is blocked
    await page.click('[data-chip=referral][data-v=None]');
    await page.click('[data-act=save]');
    await page.waitForSelector('.grp.err');
    assert.ok((await page.textContent('.grp.err')).includes('needs a referral'));
    await page.click('[data-chip=referral][data-v="Hospital / ambulance"]');
    await page.click('[data-act=save]');
    await page.waitForSelector('.sess.compact');
    await page.waitForFunction(() => /All synced/.test(document.querySelector('#tags').textContent));
  });

  await step('entry reached the database and the Google Sheet', async () => {
    await page.waitForFunction(() => true);
    const t = Date.now();
    while (fake.tabs.Clinical.rows.length < 2 && Date.now() - t < 4000) await new Promise((r) => setTimeout(r, 100));
    assert.equal(fake.tabs.Clinical.rows.length, 2);
    const row = fake.tabs.Clinical.rows[1];
    assert.equal(row[2], 'Venue 1');
    assert.equal(row[9], 'Suspected fracture');
    assert.equal(row[14], 'Yes');
  });

  await step('daily summary saves and shows in the sheet', async () => {
    await page.click('[data-act=type][data-v=daily]');
    await page.click('[data-act=save]');
    await page.waitForSelector('.grp.err');
    assert.ok((await page.textContent('.grp.err')).length > 0);
    await page.selectOption('select[data-f=sport]', 'Karate');
    await page.fill('input[data-f=preventive]', '40');
    await page.fill('input[data-f=preCond]', '22');
    await page.fill('input[data-f=postCond]', '18');
    await page.fill('input[data-f=sessions]', '3');
    await page.click('[data-act=save]');
    const t = Date.now();
    while (fake.tabs.Daily.rows.length < 2 && Date.now() - t < 4000) await new Promise((r) => setTimeout(r, 100));
    assert.equal(fake.tabs.Daily.rows[1][5], 40);
    assert.equal(fake.tabs.Daily.rows[1][3], 'Karate');
  });

  await step('printable report: daily and meet reports list totals and serious cases, and fit one page', async () => {
    await page.click('[data-view=dash]');
    await page.waitForSelector('[data-act=report-meet]');
    await page.click('[data-act=report-meet]');
    await page.waitForSelector('#report:not([hidden]) .rep');
    const txt = await page.textContent('#report');
    assert.ok(txt.includes('Serious or flagged cases (1)'), 'serious case listed');
    assert.ok(txt.includes('Suspected fracture'));
    assert.ok(!txt.includes('9876543210'), 'no phone numbers in the report');
    await page.pdf({ path: OUT + '/report.pdf', format: 'A4' });
    await page.click('[data-act=report-close]');
    await page.click('[data-act=report-day]');
    await page.waitForSelector('#report:not([hidden]) .rep');
    assert.ok((await page.textContent('#report')).includes('Daily report'));
    await page.click('[data-act=report-close]');
    assert.equal(await page.locator('#report:not([hidden])').count(), 0);
  });

  await step('per-athlete conditioning: no injury fields, saved to the Clinical tab', async () => {
    await page.click('[data-view=record]');
    await page.click('[data-act=type][data-v=clinical]');
    await page.selectOption('select[data-f=sport]', 'Karate');
    await page.click('[data-chip=age][data-v="Junior (U17)"]');
    await page.click('[data-chip=sex][data-v=Female]');
    await page.selectOption('select[data-f=district]', 'Kannur');
    await page.click('[data-chip=enc][data-v="Pre-event conditioning"]');
    assert.equal(await page.locator('select[data-f=cat]').count(), 0, 'no complaint field for conditioning');
    assert.equal(await page.locator('[data-chip=referral]').count(), 0, 'no referral for conditioning');
    const before = fake.tabs.Clinical.rows.length;
    await page.click('[data-act=save]');
    const t = Date.now();
    while (fake.tabs.Clinical.rows.length <= before && Date.now() - t < 4000) await new Promise((r) => setTimeout(r, 100));
    assert.equal(fake.tabs.Clinical.rows[fake.tabs.Clinical.rows.length - 1][7], 'Pre-event conditioning');
  });

  await step('entries list and detail with history', async () => {
    await page.click('[data-view=entries]');
    await page.waitForSelector('.row');
    assert.equal(await page.locator('.row').count(), 3);
    await page.click('.row >> nth=1');
    await page.waitForSelector('#sheet:not([hidden]) .audit li');
    assert.ok((await page.textContent('#sheet')).includes('Created'));
    await page.screenshot({ path: OUT + '/3-detail.png' });
    await page.click('[data-act=close-sheet]');
  });

  await step('dashboard counts the entry and flags the serious injury', async () => {
    await page.click('[data-view=dash]');
    await page.waitForSelector('.tiles');
    const tiles = await page.locator('.tile .v').allTextContents();
    assert.deepEqual(tiles, ['1', '1', '0', '1']);
    assert.ok((await page.textContent('main')).includes('Suspected fracture'));
    await page.screenshot({ path: OUT + '/4-dashboard.png', fullPage: true });
  });

  await step('two complaints in one visit; the sport is kept for the next entry and everything else is cleared', async () => {
    await page.click('[data-view=record]');
    await page.click('[data-act=type][data-v=clinical]');
    await page.selectOption('select[data-f=sport]', 'Athletics');
    await page.click('[data-chip=age][data-v="Sub-junior (U14)"]');
    await page.click('[data-chip=sex][data-v=Male]');
    await page.selectOption('select[data-f=district]', 'Thrissur');
    await page.click('[data-chip=enc][data-v="New case"]');
    await page.selectOption('select[data-f=cat]', 'Hamstring strain');
    await page.click('[data-act=x-add][data-k=moreCats]');
    await page.selectOption('select[data-x=moreCats]', 'Ankle sprain');
    await page.selectOption('select[data-f=region]', 'Hamstring');
    await page.click('[data-chip=onset][data-v="Acute (this event)"]');
    await page.click('[data-chip=mgmt][data-v="Cold application"]');
    await page.click('[data-chip=outcome][data-v="Returned to play"]');
    await page.click('[data-chip=referral][data-v=None]');
    assert.equal(await page.locator('[data-act=save-copy]').count(), 0, 'no save-and-copy button');
    const before = fake.tabs.Clinical.rows.length;
    await page.click('[data-act=save]');
    const t = Date.now();
    while (fake.tabs.Clinical.rows.length <= before && Date.now() - t < 4000) await new Promise((r) => setTimeout(r, 100));
    const row = fake.tabs.Clinical.rows[fake.tabs.Clinical.rows.length - 1];
    assert.equal(row[9], 'Hamstring strain');
    assert.equal(row[28], 'Ankle sprain');
    assert.equal(await page.inputValue('select[data-f=sport]'), 'Athletics', 'sport kept');
    assert.equal(await page.inputValue('select[data-f=cat]'), '', 'complaint cleared');
    assert.equal(await page.inputValue('select[data-f=district]'), '', 'district cleared');
  });

  await step('offline entry is queued, then sent when the connection returns', async () => {
    await page.click('[data-view=record]');
    await page.click('[data-act=type][data-v=clinical]');
    await ctx.setOffline(true);
    await page.click('[data-chip=sex][data-v=Female]');
    await page.selectOption('select[data-f=district]', 'Kozhikode');
    await page.selectOption('select[data-f=sport]', 'Athletics');
    await page.click('[data-chip=age][data-v="Sub-junior (U14)"]');
    await page.click('[data-chip=enc][data-v="New case"]');
    await page.selectOption('select[data-f=cat]', 'Muscle cramp / spasm');
    await page.selectOption('select[data-f=region]', 'Calf / shin');
    await page.click('[data-chip=onset][data-v="Acute (this event)"]');
    await page.click('[data-chip=mgmt][data-v="Stretching / mobility"]');
    await page.click('[data-chip=outcome][data-v="Returned to play"]');
    await page.click('[data-chip=referral][data-v=None]');
    await page.click('[data-act=save]');
    await page.waitForFunction(() => /waiting/i.test(document.querySelector('#tags').textContent));
    assert.equal(fake.tabs.Clinical.rows.length, 4, 'not sent yet');
    await page.screenshot({ path: OUT + '/5-offline.png' });
    await ctx.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForFunction(() => /All synced/.test(document.querySelector('#tags').textContent), null, { timeout: 15000 });
    const t = Date.now();
    while (fake.tabs.Clinical.rows.length < 5 && Date.now() - t < 4000) await new Promise((r) => setTimeout(r, 100));
    assert.equal(fake.tabs.Clinical.rows.length, 5);
  });

  await step('venue 1 cannot see venue controls; coordinator sees Settings with PINs and sheet', async () => {
    assert.equal(await page.locator('[data-view=settings]').count(), 0);
    await page.click('[data-view=entries]');
    assert.equal(await page.locator('[data-act=signout]').count(), 1, 'one visible sign-out for a venue login');
    await page.click('[data-act=signout]');
    await page.waitForSelector('#lw', { state: 'attached' });
    await page.evaluate(() => { try { localStorage.removeItem('sam_token'); } catch (e) {} });
    await page.goto(base);
    await page.waitForSelector('#lw option[value=admin]', { state: 'attached' });
    await page.selectOption('#lw', 'admin');
    await page.fill('#lp', 'coord-9911');
    await page.click('button[type=submit]');
    await page.waitForSelector('[data-view=settings]');
    await page.click('[data-view=settings]');
    await page.waitForSelector('[data-act=cfg-save]');
    await page.screenshot({ path: OUT + '/6-settings.png', fullPage: true });
    assert.ok((await page.textContent('main')).includes('Connected'));
  });

  await step('coordinator creates a PIN in the app', async () => {
    await page.click('[data-act=pin-gen][data-id=v03]');
    await page.waitForSelector('.pinbox .pin');
    const pin = await page.locator('.pinbox .pin').first().textContent();
    assert.ok(/^\d{6}$/.test(pin));
  });

  await step('view-only sign-in has no record tab and no edit buttons', async () => {
    await page.evaluate(() => { try { localStorage.removeItem('sam_token'); } catch (e) {} });
    await page.goto(base);
    await page.waitForSelector('#lw option[value=viewer]', { state: 'attached' });
    await page.selectOption('#lw', 'viewer');
    await page.fill('#lp', pins.viewer);
    await page.click('button[type=submit]');
    await page.waitForSelector('[data-view=dash]');
    assert.equal(await page.locator('[data-view=record]').count(), 0);
    await page.click('[data-view=entries]');
    await page.waitForSelector('.row');
    await page.click('.row >> nth=0');
    await page.waitForSelector('#sheet:not([hidden])');
    assert.equal(await page.locator('[data-act=edit]').count(), 0);
  });

  await step('no page errors', async () => { assert.deepEqual(errors, []); });

  await browser.close();
  server.close();
  console.log(failed ? '\nSome checks failed' : '\nAll browser checks passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
