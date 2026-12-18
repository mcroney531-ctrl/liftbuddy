// Phase 1.5 verification for LiftBuddy v1 hotfix.
// Run: python3 -m http.server 8765 --bind 127.0.0.1  (repo root), then: node tests/probe/phase15-verify.js
// Uses only synthetic data. No real user data is read or written.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const URL = process.env.LB_URL || 'http://127.0.0.1:8765/';
const OUT = process.env.LB_OUT || path.join(__dirname, 'out', 'phase15');
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const log = (name, pass, detail) => { results.push({ name, pass, detail }); console.log((pass ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail) : '')); };
const settle = p => p.waitForTimeout(450);

// ---------- IndexedDB helpers (read via cursor so a patched get() can't interfere) ----------
const dumpDB = page => page.evaluate(() => new Promise((res, rej) => {
  const r = indexedDB.open('liftbuddy-db', 1);
  r.onupgradeneeded = e => e.target.result.createObjectStore('kv');
  r.onerror = () => rej(r.error);
  r.onsuccess = e => {
    const db = e.target.result, out = {};
    const c = db.transaction('kv').objectStore('kv').openCursor();
    c.onsuccess = ev => { const cur = ev.target.result; if (cur) { out[cur.key] = cur.value; cur.continue(); } else { db.close(); res(out); } };
  };
}));
const seedDB = (page, kv) => page.evaluate(kv => new Promise(res => {
  const r = indexedDB.open('liftbuddy-db', 1);
  r.onupgradeneeded = e => e.target.result.createObjectStore('kv');
  r.onsuccess = e => {
    const db = e.target.result, tx = db.transaction('kv', 'readwrite'), st = tx.objectStore('kv');
    Object.entries(kv).forEach(([k, v]) => st.put(v, k));
    tx.oncomplete = () => { db.close(); res(); };
  };
}), kv);

function mondayKey(d = new Date()) {
  const day = d.getDay(), m = new Date(d.getFullYear(), d.getMonth(), d.getDate() - day + (day === 0 ? -6 : 1));
  return `${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, '0')}-${String(m.getDate()).padStart(2, '0')}`;
}
const MON = mondayKey();

async function freshPage(browser, opts = {}) {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 390, height: 844 }, acceptDownloads: true, ...(opts.ctx || {}) });
  if (opts.initScript) await ctx.addInitScript(opts.initScript);
  const page = await ctx.newPage();
  page._errors = [];
  page.on('pageerror', e => page._errors.push(e.message));
  return { ctx, page };
}
// Load the app once on a blank origin so we can seed before the app's own init runs.
async function seededPage(browser, kv, opts = {}) {
  const { ctx, page } = await freshPage(browser, opts);
  await page.goto(URL + 'manifest.json'); // same origin, app JS not executed
  await seedDB(page, kv);
  await page.goto(URL); await settle(page);
  return { ctx, page };
}
const tab = (page, t) => page.evaluate(t => document.querySelector(`.header-tab[data-tab="${t}"]`).click(), t).then(() => settle(page));

// A synthetic "existing user" dataset in the current v1 format.
async function syntheticDataset(browser) {
  // Start from the app's own seed so routine shapes are realistic, then add user data on top.
  const { ctx, page } = await freshPage(browser);
  await page.goto(URL); await settle(page);
  const db = await dumpDB(page);
  await ctx.close();
  const routines = JSON.parse(db['liftbuddy:routines']);
  routines.push({ id: 'legs01', name: 'Legs', colorId: 'teal', exercises: [{ id: 'l1', name: 'Hack Squat', sets: 4, reps: 10 }] });
  return {
    'liftbuddy:routines': JSON.stringify(routines),
    'liftbuddy:formchecks': db['liftbuddy:formchecks'],
    'liftbuddy:cycles': JSON.stringify([{ id: 'cyc1', name: 'PPL', days: { 1: 'chest', 2: 'back', 3: 'rest', 4: 'legs01', 5: 'arms', 6: null, 7: 'rest' } }]),
    'liftbuddy:settings': JSON.stringify({ cycleMode: true, defaultCycleId: 'cyc1' }),
    'liftbuddy:weights': JSON.stringify({ 'chest:Barbell Bench Press': '185', 'legs01:Hack Squat': '270' }),
    'liftbuddy:lastsession': JSON.stringify({ 'chest:Barbell Bench Press': '185' }),
    [`liftbuddy:week:${MON}`]: JSON.stringify({ [MON]: 'shoulders' }),
  };
}

(async () => {
  const browser = await chromium.launch();

  // 1. First run: seeds, no faults, persistence requested
  {
    const { ctx, page } = await freshPage(browser);
    await page.goto(URL); await settle(page);
    const db = await dumpDB(page);
    const banner = await page.locator('#faultBanner').isVisible();
    await tab(page, 'settings');
    const persist = await page.locator('#persistStatus').textContent();
    log('first run seeds routines + form checks, no fault banner', !!db['liftbuddy:routines'] && !!db['liftbuddy:formchecks'] && !banner, { keys: Object.keys(db), banner });
    log('persistent storage requested on load (status resolved)', persist !== 'checking…', { persistStatus: persist });
    log('first run: no page errors', page._errors.length === 0, page._errors);
    await ctx.close();
  }

  // 2. Existing valid data stays intact and displays
  const DATA = await syntheticDataset(browser);
  {
    const { ctx, page } = await seededPage(browser, DATA);
    const after = await dumpDB(page);
    const changed = Object.keys(DATA).filter(k => after[k] !== DATA[k]);
    log('valid existing data: no key rewritten on load', changed.length === 0, { changed });
    const mon = (await page.locator('#calendarGrid .week-row').nth(0).locator('.week-panel-name').textContent()).trim();
    const thu = (await page.locator('#calendarGrid .week-row').nth(3).locator('.week-panel-name').textContent()).trim();
    log('valid existing data: manual pick + cycle-fed custom routine render', /shoulders/i.test(mon) && /legs/i.test(thu), { mon, thu });
    await page.locator('#calendarGrid .week-row').nth(1).locator('.week-panel-header').click(); await settle(page); // Tue = back (cycle)
    await page.locator('#calendarGrid .week-row').nth(1).locator('.week-panel-header').click(); await settle(page);
    // Chest is Day1 but Monday is overridden to Shoulders; check bench via Workouts > view-all
    await tab(page, 'workouts');
    await page.locator('.routine-card').filter({ hasText: 'Chest' }).first().locator('[data-view-id]').click(); await settle(page);
    const bench = page.locator('#viewAllList .slot-ex-row').filter({ hasText: 'Barbell Bench Press' }).first();
    const benchVals = { weight: await bench.locator('.weight-input').inputValue(), last: await bench.locator('.last-session-val').textContent() };
    log('valid existing data: weights + last session display', benchVals.weight === '185' && benchVals.last === '185', benchVals);
    log('valid existing data: no fault banner, no page errors', !(await page.locator('#faultBanner').isVisible()) && page._errors.length === 0, page._errors);
    await ctx.close();
  }

  // 3. Normal workflows still save
  {
    const { ctx, page } = await freshPage(browser);
    await page.goto(URL); await settle(page);
    await page.locator('#calendarGrid .week-row').nth(2).locator('.week-panel-header').click(); await settle(page);
    await page.locator('#calOptions .cal-option').filter({ hasText: 'Back' }).click(); await settle(page);
    await page.locator('#calendarGrid .week-row').nth(2).locator('.week-panel-header').click(); await settle(page);
    const row = page.locator('#calendarGrid .week-row').nth(2).locator('.slot-ex-row').first();
    await row.locator('.weight-input').fill('140'); await page.waitForTimeout(800);
    await row.locator('.ex-checkbox').check(); await settle(page);
    await tab(page, 'cycles'); await page.click('#addCycleBtn'); await settle(page);
    await page.fill('#cycleNameInput', 'Normal'); await page.click('#saveCycleBtn'); await settle(page);
    await tab(page, 'settings');
    await page.locator('.fc-url-input[data-exname="Lat Pulldown"]').fill('https://youtube.com/shorts/TESTTEST'); await page.waitForTimeout(800);
    await tab(page, 'workouts');
    await page.locator('.routine-card').filter({ hasText: 'Arms' }).first().locator('.btn-edit').click(); await settle(page);
    await page.fill('#editNameInput', 'Arms Day'); await page.click('#saveRoutineBtn'); await settle(page);
    await page.reload(); await settle(page);
    const db = await dumpDB(page);
    const w = JSON.parse(db[`liftbuddy:week:${MON}`] || '{}');
    const checks = {
      weekAssigned: Object.values(w).includes('back'),
      weight: JSON.parse(db['liftbuddy:weights'])['back:Lat Pulldown'],
      last: JSON.parse(db['liftbuddy:lastsession'])['back:Lat Pulldown'],
      cycle: JSON.parse(db['liftbuddy:cycles']).map(c => c.name),
      formcheck: JSON.parse(db['liftbuddy:formchecks'])['Lat Pulldown'],
      routineRenamed: JSON.parse(db['liftbuddy:routines']).some(r => r.name === 'Arms Day'),
    };
    log('normal workflows persist (assign, weight, check-off, cycle, form check, routine edit)',
      checks.weekAssigned && checks.weight === '140' && checks.last === '140' && checks.cycle.includes('Normal') && checks.formcheck.endsWith('TESTTEST') && checks.routineRenamed, checks);
    log('normal workflows: no fault banner, no page errors', !(await page.locator('#faultBanner').isVisible()) && page._errors.length === 0, page._errors);
    await ctx.close();
  }

  // 4. Parse failures: every key corrupted, then every save path exercised; stored bytes must not change
  const CORRUPT = {
    ...DATA,
    'liftbuddy:routines': '{"truncated":',
    'liftbuddy:cycles': 'not json at all',
    'liftbuddy:settings': '[1,2',
    'liftbuddy:weights': '{bad',
    'liftbuddy:lastsession': '\u0000\u0001garbage',
    'liftbuddy:formchecks': '{"Incline Fly": ',
    [`liftbuddy:week:${MON}`]: '{"2026-',
  };
  {
    const { ctx, page } = await seededPage(browser, CORRUPT);
    const bannerText = (await page.locator('#faultBanner').textContent()) || '';
    const listed = Object.keys(CORRUPT).filter(k => bannerText.includes(k));
    log('parse failure: banner lists every unreadable key', listed.length === Object.keys(CORRUPT).length, { listed: listed.length, of: Object.keys(CORRUPT).length });
    // Exercise every write path
    await page.locator('#calendarGrid .week-row').nth(0).locator('.week-panel-header').click(); await settle(page);
    await page.locator('#calOptions .cal-option').first().click(); await settle(page);                          // saveWeek
    await page.locator('#calendarGrid .week-row').nth(0).locator('.week-panel-header').click(); await settle(page);
    const r0 = page.locator('#calendarGrid .week-row').nth(0).locator('.slot-ex-row').first();
    await r0.locator('.weight-input').fill('999'); await page.waitForTimeout(800);                              // saveWeights
    await r0.locator('.ex-checkbox').check(); await settle(page);                                               // saveLastSession
    await page.evaluate(() => { const t = document.getElementById('schedCycleModeToggle'); t.checked = !t.checked; t.dispatchEvent(new Event('change')); }); await settle(page); // saveSettings
    await tab(page, 'cycles'); await page.click('#addCycleBtn'); await settle(page);
    await page.fill('#cycleNameInput', 'X'); await page.click('#saveCycleBtn'); await settle(page);          // saveCycles + saveSettings
    await tab(page, 'settings');
    await page.locator('.fc-url-input').first().fill('https://x.invalid'); await page.waitForTimeout(800);     // saveFormChecks
    await tab(page, 'workouts');
    await page.locator('.add-routine-card').click(); await settle(page);
    await page.fill('#editNameInput', 'Overwrite?'); await page.click('#saveRoutineBtn'); await settle(page);  // saveRoutines
    await page.reload(); await settle(page);                                                                    // init seed/migrate paths again
    const after = await dumpDB(page);
    const changed = Object.keys(CORRUPT).filter(k => after[k] !== CORRUPT[k]);
    log('parse failure: no corrupted record overwritten after exercising every save path + reload', changed.length === 0, { changed });
    log('parse failure: app still renders, no page errors', (await page.locator('#calendarGrid .week-row').count()) === 7 && page._errors.length === 0, page._errors);
    await page.screenshot({ path: `${OUT}/fault-banner-390.png` });
    await ctx.close();
  }

  // 5. Valid JSON, wrong shape
  {
    const WRONG = { ...DATA, 'liftbuddy:routines': '{"chest":true}', 'liftbuddy:cycles': '"PPL"', 'liftbuddy:weights': '[135,145]' };
    const { ctx, page } = await seededPage(browser, WRONG);
    await tab(page, 'workouts');
    await page.locator('.add-routine-card').click(); await settle(page);
    await page.fill('#editNameInput', 'Y'); await page.click('#saveRoutineBtn'); await settle(page);
    await page.reload(); await settle(page);
    const after = await dumpDB(page);
    const changed = ['liftbuddy:routines', 'liftbuddy:cycles', 'liftbuddy:weights'].filter(k => after[k] !== WRONG[k]);
    log('wrong-shape JSON treated as fault, not overwritten', changed.length === 0 && await page.locator('#faultBanner').isVisible(), { changed });
    await ctx.close();
  }

  // 6. IndexedDB read errors (get() throws for specific keys)
  {
    const failKeys = ['liftbuddy:weights', 'liftbuddy:routines'];
    const { ctx, page } = await freshPage(browser, {
      initScript: `(() => { const orig = IDBObjectStore.prototype.get; const fail = ${JSON.stringify(failKeys)};
        IDBObjectStore.prototype.get = function (k) { if (fail.includes(k)) throw new DOMException('simulated read failure', 'UnknownError'); return orig.call(this, k); }; })();`,
    });
    await page.goto(URL + 'manifest.json'); await seedDB(page, DATA);
    await page.goto(URL); await settle(page);
    await page.locator('#calendarGrid .week-row').nth(1).locator('.week-panel-header').click(); await settle(page);
    const r = page.locator('#calendarGrid .week-row').nth(1).locator('.slot-ex-row').first();
    if (await r.count()) { await r.locator('.weight-input').fill('777'); await page.waitForTimeout(800); }
    await tab(page, 'workouts');
    await page.locator('.add-routine-card').click(); await settle(page);
    await page.fill('#editNameInput', 'Z'); await page.click('#saveRoutineBtn'); await settle(page);
    const after = await dumpDB(page);
    const changed = failKeys.filter(k => after[k] !== DATA[k]);
    const banner = (await page.locator('#faultBanner').textContent()) || '';
    log('read error: failing keys flagged and never overwritten', changed.length === 0 && failKeys.every(k => banner.includes(k)), { changed, bannerMentions: failKeys.filter(k => banner.includes(k)) });
    log('read error: other keys still writable', JSON.parse(after['liftbuddy:settings']).defaultCycleId === 'cyc1', {});
    await ctx.close();
  }

  // 7. Backup completeness, including malformed values and non-liftbuddy keys
  {
    const KV = { ...CORRUPT, 'liftbuddy:weights': DATA['liftbuddy:weights'], 'liftbuddy:week:2025-01-06': '{"2025-01-06":"back"}', 'some-other-key': 'x' };
    for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
      const { ctx, page } = await seededPage(browser, KV, { viewport });
      const stored = await dumpDB(page);
      await tab(page, 'settings');
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }), page.click('#downloadBackupBtn')]);
      const file = path.join(OUT, `backup-${viewport.width}.json`);
      await dl.saveAs(file);
      const b = JSON.parse(fs.readFileSync(file, 'utf8'));
      const got = Object.fromEntries(b.records.map(r => [r.key, r.value]));
      const missing = Object.keys(stored).filter(k => !(k in got));
      const mismatched = Object.keys(stored).filter(k => k in got && got[k] !== stored[k]);
      log(`backup @${viewport.width}px: every stored record present, byte-identical (incl. malformed)`,
        missing.length === 0 && mismatched.length === 0 && b.recordCount === Object.keys(stored).length && b.format === 'liftbuddy-backup',
        { records: b.recordCount, stored: Object.keys(stored).length, missing, mismatched, filename: dl.suggestedFilename() });
      const after = await dumpDB(page);
      log(`backup @${viewport.width}px: taking a backup writes nothing`, JSON.stringify(after) === JSON.stringify(stored), {});
      // Banner button also downloads
      const [dl2] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }), page.locator('#faultBanner .fault-btn').click()]);
      log(`backup @${viewport.width}px: fault-banner button downloads too`, /liftbuddy-backup-.*\.json/.test(dl2.suggestedFilename()), { file: dl2.suggestedFilename() });
      await ctx.close();
    }
  }

  // 8. Cycles crash (D4)
  {
    const { ctx, page } = await seededPage(browser, DATA);
    page.once('dialog', d => d.accept());
    await tab(page, 'workouts');
    await page.locator('.routine-card').filter({ hasText: 'Legs' }).first().locator('.btn-edit').click(); await settle(page);
    await page.click('#deleteRoutineBtn'); await settle(page);
    await tab(page, 'cycles');
    const cards = await page.locator('.cycle-card').count();
    const pills = await page.locator('.cycle-day-pill').allTextContents();
    await page.screenshot({ path: `${OUT}/cycles-after-delete-390.png` });
    log('Cycles tab renders after deleting a routine the cycle uses', cards === 1 && pills.includes('Deleted') && page._errors.length === 0, { cards, pills, errors: page._errors });
    await tab(page, 'schedule');
    const thu = await page.locator('#calendarGrid .week-row').nth(3).textContent();
    const summary = await page.locator('#weekSummary').textContent();
    log('schedule: deleted routine day shows as open, not counted as a workout', /add workout/i.test(thu) && /1 open|2 open/.test(summary), { thursday: thu.replace(/\s+/g, ' ').trim(), summary });
    await page.locator('#calendarGrid .week-row').nth(3).locator('.week-panel-header').click(); await settle(page);
    log('schedule: picker opens on that day without error', await page.locator('#calBackdrop').evaluate(e => e.classList.contains('visible')) && page._errors.length === 0, page._errors);
    await ctx.close();
  }

  // 9. Header fits at phone widths, desktop unchanged
  for (const width of [320, 360, 375, 390, 414, 430]) {
    const { ctx, page } = await freshPage(browser, { viewport: { width, height: 800 } });
    await page.goto(URL); await settle(page);
    const out = {};
    let ok = true;
    for (const t of ['schedule', 'workouts', 'cycles', 'settings']) {
      await tab(page, t);
      const m = await page.evaluate(() => {
        const vw = innerWidth, h = document.querySelector('.header');
        const els = [...document.querySelectorAll('.header-tab'), ...document.querySelectorAll('#weekNav .nav-btn'), document.querySelector('.logo-text')];
        const offscreen = els.filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > vw + 0.5 || r.left < -0.5); }).map(e => e.id || e.textContent.trim());
        const clipped = [...document.querySelectorAll('.header-tab')].filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent.trim());
        return { headerScrollW: h.scrollWidth, docScrollW: document.documentElement.scrollWidth, vw, headerH: Math.round(h.getBoundingClientRect().height), offscreen, clipped };
      });
      out[t] = m;
      if (m.headerScrollW > m.vw || m.offscreen.length || m.clipped.length) ok = false;
    }
    await tab(page, 'schedule');
    await page.screenshot({ path: `${OUT}/header-${width}.png`, clip: { x: 0, y: 0, width, height: 260 } });
    log(`header fits @${width}px (all tabs + week arrows on screen, no clipped labels)`, ok, Object.fromEntries(Object.entries(out).map(([k, v]) => [k, { headerW: v.headerScrollW, pageW: v.docScrollW, headerH: v.headerH, offscreen: v.offscreen, clipped: v.clipped }])));
    await ctx.close();
  }
  {
    const { ctx, page } = await freshPage(browser, { viewport: { width: 1280, height: 800 } });
    await page.goto(URL); await settle(page);
    const h = await page.evaluate(() => Math.round(document.querySelector('.header').getBoundingClientRect().height));
    await page.screenshot({ path: `${OUT}/header-1280.png`, clip: { x: 0, y: 0, width: 1280, height: 200 } });
    log('desktop header unchanged (single 66px row)', h === 66, { height: h });
    await ctx.close();
  }

  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
  const failed = results.filter(r => !r.pass).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  await browser.close();
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('HARNESS ERROR', e); process.exit(2); });
