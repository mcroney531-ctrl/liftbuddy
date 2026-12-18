// Phase 0 behavioral probes for LiftBuddy. Read-only against the repo; runs against a local static server.
// Preserved as written in Phase 0 (2026-12-18). Changes since: URL/OUT configurable; the two
// corrupt-record checks tolerate an unparseable stored value (which v1.5 now leaves untouched).
// Each check asserts the Phase 0 *defect*, so FAIL on a fixed defect is the expected outcome.
// Run: python3 -m http.server 8765 --bind 127.0.0.1  (repo root), then: node tests/probe/phase0-discovery.js
const { chromium } = require('playwright');
const URL = process.env.LB_URL || 'http://127.0.0.1:8765/';
const OUT = process.env.LB_OUT || require('path').join(__dirname, 'out');
require('fs').mkdirSync(OUT, { recursive: true });
const results = [];
const log = (name, pass, detail) => { results.push({ name, pass, detail }); console.log((pass ? 'PASS ' : 'FAIL ') + name + ' :: ' + JSON.stringify(detail)); };

async function idbGet(page, key) {
  return page.evaluate(k => new Promise(res => {
    const r = indexedDB.open('liftbuddy-db', 1);
    r.onsuccess = e => { const q = e.target.result.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result === undefined ? null : q.result); };
  }), key);
}
async function idbPut(page, key, val) {
  return page.evaluate(([k, v]) => new Promise(res => {
    const r = indexedDB.open('liftbuddy-db', 1);
    r.onupgradeneeded = e => e.target.result.createObjectStore('kv');
    r.onsuccess = e => { const tx = e.target.result.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); tx.oncomplete = () => { e.target.result.close(); res(); }; };
  }), [key, val]);
}
const settle = p => p.waitForTimeout(400);

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errors = [], consoleMsgs = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') consoleMsgs.push(m.text()); });

  await page.goto(URL); await settle(page);
  log('initial load renders 7 week rows', (await page.locator('#calendarGrid .week-row').count()) === 7, { rows: await page.locator('#calendarGrid .week-row').count() });
  const routinesRaw = await idbGet(page, 'liftbuddy:routines');
  const r0 = JSON.parse(routinesRaw);
  log('first run seeds 5 routines into IndexedDB', r0.length === 5, { ids: r0.map(r => r.id), exerciseCounts: r0.map(r => r.exercises.length) });

  // Layout at 390px
  for (const tab of ['schedule', 'workouts', 'cycles', 'settings']) {
    await page.evaluate(t => document.querySelector(`.header-tab[data-tab="${t}"]`).click(), tab); await settle(page);
    const m = await page.evaluate(() => ({ scrollW: document.documentElement.scrollWidth, innerW: innerWidth, headerW: document.querySelector('.header').scrollWidth }));
    await page.screenshot({ path: `${OUT}/390-${tab}.png` });
    log(`390px ${tab}: no horizontal overflow`, m.scrollW <= m.innerW, m);
  }
  await page.evaluate(() => document.querySelector('.header-tab[data-tab="schedule"]').click()); await settle(page);

  // P1: assign + reload
  await page.locator('#calendarGrid .week-row').nth(0).locator('.week-panel-header').click(); await settle(page);
  await page.locator('#calOptions .cal-option').filter({ hasText: 'Chest' }).first().click(); await settle(page);
  await page.reload(); await settle(page);
  const mon = await page.locator('#calendarGrid .week-row').nth(0).locator('.week-panel-name').textContent().catch(() => null);
  log('P1 assignment persists across reload (IndexedDB)', mon && mon.trim().toUpperCase() === 'CHEST', { mondayShows: mon });

  // Weight + check-off + reload
  await page.locator('#calendarGrid .week-row').nth(0).locator('.week-panel-header').click(); await settle(page);
  const firstRow = page.locator('#calendarGrid .week-row').nth(0).locator('.slot-ex-row').first();
  await firstRow.locator('.weight-input').fill('135'); await page.waitForTimeout(800);
  await firstRow.locator('.ex-checkbox').check(); await settle(page);
  const lastBefore = await firstRow.locator('.last-session-val').textContent();
  await page.reload(); await settle(page);
  await page.locator('#calendarGrid .week-row').nth(0).locator('.week-panel-header').click(); await settle(page);
  const fr2 = page.locator('#calendarGrid .week-row').nth(0).locator('.slot-ex-row').first();
  const after = { weight: await fr2.locator('.weight-input').inputValue(), last: await fr2.locator('.last-session-val').textContent(), checked: await fr2.locator('.ex-checkbox').isChecked(), lastBefore };
  log('weight + last persist after reload', after.weight === '135' && after.last === '135', after);
  log('P4 checkbox completion does NOT persist (expected per handoff)', after.checked === false, after);

  // Debounce window: type then reload fast
  const row2 = page.locator('#calendarGrid .week-row').nth(0).locator('.slot-ex-row').nth(1);
  await row2.locator('.weight-input').fill('95');
  await page.waitForTimeout(150);
  await page.reload(); await settle(page);
  await page.locator('#calendarGrid .week-row').nth(0).locator('.week-panel-header').click(); await settle(page);
  const w2 = await page.locator('#calendarGrid .week-row').nth(0).locator('.slot-ex-row').nth(1).locator('.weight-input').inputValue();
  log('weight entered <600ms before page close is lost (debounce, no flush)', w2 === '', { valueAfterReload: w2 });

  // P3: editor save drops group
  const groupCount = async () => JSON.parse(await idbGet(page, 'liftbuddy:routines')).find(r => r.id === 'chest').exercises.filter(e => e.group).length;
  const before = await groupCount();
  await page.evaluate(() => document.querySelector('.header-tab[data-tab="workouts"]').click()); await settle(page);
  await page.locator('.routine-card').filter({ hasText: 'Chest' }).first().locator('.btn-edit').click(); await settle(page);
  await page.click('#saveRoutineBtn'); await settle(page);
  const afterSave = await groupCount();
  await page.reload(); await settle(page);
  const afterReload = await groupCount();
  log('P3 editor save strips group (stored), reload re-patches seeded names', afterSave === 0 && afterReload === before, { before, afterSave, afterReload });

  // P3b: rename a seeded exercise -> group lost permanently + weight orphaned
  await page.evaluate(() => document.querySelector('.header-tab[data-tab="workouts"]').click()); await settle(page);
  await page.locator('.routine-card').filter({ hasText: 'Chest' }).first().locator('.btn-edit').click(); await settle(page);
  await page.locator('#exercisesList .exercise-row').first().locator('.ex-input-name').fill('Barbell Bench Press (Flat)');
  await page.click('#saveRoutineBtn'); await settle(page);
  await page.reload(); await settle(page);
  const chest = JSON.parse(await idbGet(page, 'liftbuddy:routines')).find(r => r.id === 'chest');
  const renamed = chest.exercises.find(e => e.name === 'Barbell Bench Press (Flat)');
  const weightsObj = JSON.parse(await idbGet(page, 'liftbuddy:weights') || '{}');
  log('P3 renamed seeded exercise loses group permanently; weight orphaned under old name', !renamed.group && weightsObj['chest:Barbell Bench Press'] === '135' && !weightsObj['chest:Barbell Bench Press (Flat)'], { renamedGroup: renamed.group || null, weightKeys: Object.keys(weightsObj) });

  // Form-check clear of a default URL comes back on reload
  await page.evaluate(() => document.querySelector('.header-tab[data-tab="settings"]').click()); await settle(page);
  await page.locator('.fc-url-clear[data-exname="Incline Fly"]').first().click(); await page.waitForTimeout(800);
  await page.reload(); await settle(page);
  const fc = JSON.parse(await idbGet(page, 'liftbuddy:formchecks'));
  log('clearing a default form-check URL does not stick (re-seeded on load)', !!fc['Incline Fly'], { inclineFly: fc['Incline Fly'] || null });

  // Cycle: create, enable, verify, then delete a routine used by the cycle
  await page.evaluate(() => document.querySelector('.header-tab[data-tab="cycles"]').click()); await settle(page);
  await page.click('#addCycleBtn'); await settle(page);
  await page.fill('#cycleNameInput', 'Test Cycle');
  await page.locator('#cycleEditorGrid .editor-day-card').nth(1).click(); await settle(page);
  await page.locator('#calOptions .cal-option').filter({ hasText: 'Shoulders' }).click(); await settle(page);
  await page.click('#saveCycleBtn'); await settle(page);
  await page.evaluate(() => document.querySelector('.header-tab[data-tab="schedule"]').click()); await settle(page);
  await page.evaluate(() => { const t = document.getElementById('schedCycleModeToggle'); t.checked = true; t.dispatchEvent(new Event('change')); }); await settle(page);
  const tue = await page.locator('#calendarGrid .week-row').nth(1).textContent();
  log('cycle mode feeds Tuesday from Day 2', /shoulders/i.test(tue) && /cycle/i.test(tue), { tuesday: tue.replace(/\s+/g, ' ').trim() });
  // Clear Day on a cycle-fed day
  await page.locator('#calendarGrid .week-row').nth(1).locator('.week-panel-gear').click(); await settle(page);
  await page.click('#clearDayBtn'); await settle(page);
  const tue2 = await page.locator('#calendarGrid .week-row').nth(1).textContent();
  log('Clear Day on a cycle-fed day cannot empty it (cycle reappears)', /shoulders/i.test(tue2), { tuesdayAfterClear: tue2.replace(/\s+/g, ' ').trim() });

  const errBefore = errors.length;
  await page.evaluate(() => document.querySelector('.header-tab[data-tab="workouts"]').click()); await settle(page);
  page.once('dialog', d => d.accept());
  await page.locator('.routine-card').filter({ hasText: 'Shoulders' }).first().locator('.btn-edit').click(); await settle(page);
  await page.click('#deleteRoutineBtn'); await settle(page);
  await page.evaluate(() => document.querySelector('.header-tab[data-tab="cycles"]').click()); await settle(page);
  const cyclesCards = await page.locator('.cycle-card').count();
  await page.screenshot({ path: `${OUT}/390-cycles-after-delete.png` });
  log('deleting a routine used in a cycle breaks the Cycles tab', errors.length > errBefore, { newErrors: errors.slice(errBefore), cycleCardsRendered: cyclesCards });

  // Escaping: routine name with HTML
  await page.reload(); await settle(page);
  await page.evaluate(() => document.querySelector('.header-tab[data-tab="workouts"]').click()); await settle(page);
  await page.locator('.add-routine-card').click(); await settle(page);
  await page.fill('#editNameInput', '<i>Legs</i> "A"');
  await page.click('#saveRoutineBtn'); await settle(page);
  const shown = await page.locator('.routine-card .routine-name').last().evaluate(el => ({ text: el.textContent, html: el.innerHTML }));
  log('P7 user-entered names are rendered as HTML (no escaping)', shown.html.includes('<i>'), shown);

  // Corrupt-record path: any read failure -> defaults written over real data
  await idbPut(page, 'liftbuddy:routines', '{not json');
  await page.reload(); await settle(page);
  const rawRoutines = await idbGet(page, 'liftbuddy:routines');
  let afterCorrupt; try { afterCorrupt = JSON.parse(rawRoutines); } catch { afterCorrupt = null; } // v1.5: corrupt value may now be left untouched
  log('unreadable routines record is silently replaced by defaults (no warning)', !!afterCorrupt && afterCorrupt.length === 5 && !afterCorrupt.some(r => /Legs/.test(r.name)), afterCorrupt ? { names: afterCorrupt.map(r => r.name) } : { storedRaw: rawRoutines });

  await idbPut(page, 'liftbuddy:weights', '{not json');
  await page.reload(); await settle(page);
  await page.evaluate(() => document.querySelector('.header-tab[data-tab="schedule"]').click()); await settle(page);
  await page.locator('#calendarGrid .week-row').nth(0).locator('.week-panel-header').click(); await settle(page);
  await page.locator('#calendarGrid .week-row').nth(0).locator('.slot-ex-row').nth(2).locator('.weight-input').fill('50'); await page.waitForTimeout(800);
  const rawWeights = await idbGet(page, 'liftbuddy:weights');
  let wAfter; try { wAfter = JSON.parse(rawWeights); } catch { wAfter = null; } // v1.5: corrupt value may now be left untouched
  log('unreadable weights record: next edit overwrites whole history with one entry', !!wAfter && Object.keys(wAfter).length === 1, wAfter ? { weightsNow: wAfter } : { storedRaw: rawWeights });

  // PWA
  const sw = await page.evaluate(async () => {
    const regs = await navigator.serviceWorker.getRegistrations();
    let err = null;
    try { await navigator.serviceWorker.register(URL.createObjectURL(new Blob(['//'], { type: 'application/javascript' }))); } catch (e) { err = e.message; }
    return { registrations: regs.length, blobRegisterError: err, controller: !!navigator.serviceWorker.controller };
  });
  log('service worker: none registered (blob URL rejected)', sw.registrations === 0 && !!sw.blobRegisterError, sw);
  const assets = {};
  for (const f of ['manifest.json', 'icon.png', 'icon-192.png', 'icon-512.png']) { const r = await page.request.get(URL + f); assets[f] = r.status(); }
  const man = await (await page.request.get(URL + 'manifest.json')).json().catch(e => 'PARSE ERROR ' + e.message);
  log('manifest.json parses and all icons resolve', typeof man === 'object' && Object.values(assets).every(s => s === 200), { assets, manifestIcons: man.icons });

  // Offline
  await ctx.setOffline(true);
  const off = await page.reload().then(() => 'loaded').catch(e => 'failed: ' + e.message.split('\n')[0]);
  await ctx.setOffline(false);
  log('offline reload fails (no service worker cache)', off.startsWith('failed'), { offline: off });

  log('page errors over whole run', true, { errors, consoleMsgs: consoleMsgs.slice(0, 10) });
  require('fs').writeFileSync(OUT + '/results.json', JSON.stringify(results, null, 2));
  await browser.close();
})().catch(e => { console.error('HARNESS ERROR', e); process.exit(1); });
