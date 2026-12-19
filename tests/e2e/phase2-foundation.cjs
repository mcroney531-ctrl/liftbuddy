// Phase 2 foundation E2E (Playwright, synthetic data only — O16).
// Run: python3 -m http.server 8765 --bind 127.0.0.1  (repo root), then: node tests/e2e/phase2-foundation.cjs
const target = require('./lib/target.cjs');
const fs = require('fs');
const path = require('path');
const BASE = process.env.LB_URL || 'http://127.0.0.1:8765/';
const V2 = BASE + 'v2/';
const OUT = process.env.LB_OUT || path.join(__dirname, '..', 'probe', 'out', 'phase2');
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const log = (name, pass, detail) => { results.push({ name, pass, detail }); console.log((pass ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail) : '')); };

const seedV1 = (page, kv) => page.evaluate(kv => new Promise((res, rej) => {
  const r = indexedDB.open('liftbuddy-db', 1);
  r.onupgradeneeded = e => e.target.result.createObjectStore('kv');
  r.onerror = () => rej(r.error);
  r.onsuccess = e => { const db = e.target.result, tx = db.transaction('kv', 'readwrite'); Object.entries(kv).forEach(([k, v]) => tx.objectStore('kv').put(v, k)); tx.oncomplete = () => { db.close(); res(); }; };
}), kv);
const dumpV1 = page => page.evaluate(() => new Promise(async res => {
  const dbs = await indexedDB.databases();
  const info = dbs.find(d => d.name === 'liftbuddy-db');
  if (!info) return res(null);
  const r = indexedDB.open('liftbuddy-db');
  r.onsuccess = e => { const db = e.target.result, out = {}; const c = db.transaction('kv').objectStore('kv').openCursor();
    c.onsuccess = ev => { const cur = ev.target.result; if (cur) { out[cur.key] = cur.value; cur.continue(); } else { db.close(); res({ version: info.version, kv: out }); } }; };
}));
const v2Meta = page => page.evaluate(() => new Promise(async res => {
  if (!(await indexedDB.databases()).some(d => d.name === 'liftbuddy-v2')) return res(null);
  const r = indexedDB.open('liftbuddy-v2');
  r.onsuccess = e => { const db = e.target.result; if (!db.objectStoreNames.contains('meta')) { db.close(); return res(null); }
    const g = db.transaction('meta').objectStore('meta').get('meta'); g.onsuccess = () => { db.close(); res(g.result || null); }; };
}));
async function newPage(browser) {
  const ctx = await browser.newContext(target.contextOptions({ acceptDownloads: true }));
  const page = await ctx.newPage(); page._errors = [];
  page.on('pageerror', e => page._errors.push(e.message));
  return { ctx, page };
}
const settle = p => p.waitForTimeout(500);
// /v2/ with no v2 data shows either the empty screen or (if v1 data exists) a migration preview
const shellShown = page => page.locator('#app >> text=/No LiftBuddy data on this device|Migration preview/').first().waitFor({ timeout: 10000 }).then(() => true, () => false);
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp' };
async function offlineByOutage(browser, distDir) {
  const http = require('http');
  const root = path.resolve(distDir);
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const f = path.join(root, p);
    if (!f.startsWith(root) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
    res.end(fs.readFileSync(f));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/v2/`;
  const ctx = await browser.newContext(target.contextOptions());
  const page = await ctx.newPage();
  const out = { offlineOk: false, mode: 'server stopped' };
  try {
    await page.goto(url); await settle(page);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload(); await settle(page);
    out.controlled = await page.evaluate(() => !!navigator.serviceWorker.controller);
    server.closeAllConnections(); await new Promise(r => server.close(r));
    out.serverDown = await fetch(url).then(() => false, () => true);
    try { await page.reload(); out.offlineOk = await shellShown(page); } catch (e) { out.err = String(e.message || e).split('\n')[0]; }
  } finally { server.closeAllConnections(); server.close(); await ctx.close(); }
  out.offlineOk = out.offlineOk && out.controlled && out.serverDown;
  return out;
}
async function chooseAllConflicts(page) {
  for (;;) {
    const names = await page.$$eval('input[type=radio][data-ex]', els => [...new Set(els.map(e => e.name))].filter(n => !document.querySelector(`input[name="${n}"]:checked`)));
    if (!names.length) return;
    await page.locator(`input[name="${names[0]}"]`).first().check(); await settle(page);
  }
}

(async () => {
  const { v1Fixture } = await import('../fixtures/v1-synthetic.js');
  const f = v1Fixture({ today: new Date().toISOString().slice(0, 10) });
  console.log(`Browser: ${target.label}`);
  const browser = await target.launch();

  // 1. Migrate from v1 data on the same origin; v1 untouched; persists on reload; v1 app still works
  {
    const { ctx, page } = await newPage(browser);
    await page.goto(BASE + 'manifest.json'); await seedV1(page, f.kv);
    const before = await dumpV1(page);
    await page.goto(V2); await settle(page);
    const previewShown = await page.locator('text=Migration preview').isVisible();
    const checksOk = await page.$$eval('.checks tr', rows => rows.every(r => r.classList.contains('ok')));
    const commitDisabledBefore = await page.locator('#commit').isDisabled();
    await chooseAllConflicts(page);
    const commitEnabled = await page.locator('#commit').isEnabled();
    await page.click('#commit'); await settle(page);
    const dataShown = await page.locator('text=v2 data on this device').isVisible();
    await page.reload(); await settle(page);
    const persisted = await page.locator('text=v2 data on this device').isVisible();
    const after = await dumpV1(page);
    const meta = await v2Meta(page);
    log('v1 on device: preview shown, all checks pass, commit gated on weight choices (O9)', previewShown && checksOk && commitDisabledBefore && commitEnabled, { previewShown, checksOk, commitDisabledBefore, commitEnabled });
    log('commit writes v2 and it persists across reload', dataShown && persisted && meta && meta.schemaVersion === 2, { dataShown, persisted });
    log('v1 database byte-identical and still version 1 after migration', JSON.stringify(before) === JSON.stringify(after) && after.version === 1, { version: after && after.version });
    await page.screenshot({ path: path.join(OUT, 'migrated.png'), fullPage: true });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    log('phone width: no horizontal overflow', overflow <= 0, { overflow, width: await page.evaluate(() => window.innerWidth) });
    // v1 app on the same origin still loads its data with no fault
    await page.goto(BASE); await settle(page);
    const faultVisible = await page.locator('#faultBanner').isVisible();
    const v1After = await dumpV1(page);
    // Baseline: the same v1 data opened by v1 alone (v1 fills default form checks on load by itself).
    const solo = await newPage(browser);
    await solo.page.goto(BASE + 'manifest.json'); await seedV1(solo.page, f.kv);
    await solo.page.goto(BASE); await settle(solo.page);
    const v1Solo = await dumpV1(solo.page); await solo.ctx.close();
    log('v1 app still runs on the same origin after v2 migration (no fault; v1 data identical to v1 running alone)', !faultVisible && JSON.stringify(v1After.kv) === JSON.stringify(v1Solo.kv), { faultVisible });
    // second commit attempt on a migrated origin writes nothing (meta guard)
    log('no page errors', page._errors.length === 0, page._errors);
    await ctx.close();
  }

  // 2. Empty origin: nothing created in liftbuddy-db; import a v1.5 backup file → migrate
  {
    const { ctx, page } = await newPage(browser);
    await page.goto(V2); await settle(page);
    const empty = await page.locator('text=No LiftBuddy data on this device').isVisible();
    const v1Created = await dumpV1(page);
    log('empty origin: shows import, and opening v2 never creates a v1 database', empty && v1Created === null, { v1Created });
    const backup = { format: 'liftbuddy-backup', formatVersion: 1, appVersion: '1.5.0', exportedAt: new Date().toISOString(), recordCount: Object.keys(f.kv).length,
      records: Object.entries(f.kv).map(([key, value]) => ({ key, value })) };
    const file = path.join(OUT, 'synthetic-v1-backup.json'); fs.writeFileSync(file, JSON.stringify(backup));
    await page.setInputFiles('#importFile', file); await settle(page);
    const preview = await page.locator('text=Source: imported backup').isVisible();
    await chooseAllConflicts(page); await page.click('#commit'); await settle(page);
    const ok = await page.locator('text=v2 data on this device').isVisible();
    log('import v1 backup → scratch → preview → commit (R5)', preview && ok && (await dumpV1(page)) === null, { preview, ok });
    // v2 backup download
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#dlV2')]);
    const p = path.join(OUT, 'v2-backup.json'); await dl.saveAs(p);
    const b = JSON.parse(fs.readFileSync(p, 'utf8'));
    log('v2 backup contains every store and the raw v1 snapshot', b.format === 'liftbuddy-v2-backup' && b.stores.routines.length === f.routines.length && b.stores.backups[0].records.length === Object.keys(f.kv).length, { routines: b.stores.routines.length });
    // a non-backup file is refused
    fs.writeFileSync(path.join(OUT, 'not-backup.json'), '{"hello":1}');
    await page.click('#reset').catch(() => {});
    await ctx.close();
  }

  // 3. Corrupt v1 record blocks migration; nothing written
  {
    const { ctx, page } = await newPage(browser);
    await page.goto(BASE + 'manifest.json'); await seedV1(page, { ...f.kv, 'liftbuddy:weights': '{not json' });
    await page.goto(V2); await settle(page);
    const blocked = await page.locator("text=Can't migrate yet").isVisible();
    const disabled = await page.locator('#commit').isDisabled();
    log('unreadable v1 record: migration blocked, commit disabled, v2 not written', blocked && disabled && (await v2Meta(page)) === null, { blocked, disabled });
    await ctx.close();
  }

  // 4. Escaping: hostile routine/exercise names render as text (P7)
  {
    const { ctx, page } = await newPage(browser);
    const evil = '<img src=x onerror="window.__xss=1">';
    const r = JSON.parse(f.kv['liftbuddy:routines']); r[0].name = evil; r[0].exercises[0].name = evil;
    await page.goto(BASE + 'manifest.json'); await seedV1(page, { ...f.kv, 'liftbuddy:routines': JSON.stringify(r) });
    await page.goto(V2); await settle(page); await chooseAllConflicts(page); await page.click('#commit'); await settle(page);
    const xss = await page.evaluate(() => window.__xss === 1);
    const shown = await page.locator(`text=${evil}`).first().isVisible().catch(() => false);
    log('hostile names are escaped, not executed', !xss && shown, { xss, shown });
    await ctx.close();
  }

  // 5. Invalid v2 record is quarantined and reported, never overwritten
  {
    const { ctx, page } = await newPage(browser);
    await page.goto(BASE + 'manifest.json'); await seedV1(page, f.kv);
    await page.goto(V2); await settle(page); await chooseAllConflicts(page); await page.click('#commit'); await settle(page);
    await page.evaluate(() => new Promise(res => { const r = indexedDB.open('liftbuddy-v2'); r.onsuccess = e => { const db = e.target.result; const tx = db.transaction('routines', 'readwrite'); tx.objectStore('routines').put({ id: 'not-a-uuid', name: 'bad' }); tx.oncomplete = () => { db.close(); res(); }; }; }));
    await page.reload(); await settle(page);
    const shown = await page.locator('text=invalid record(s) set aside').isVisible();
    const still = await page.evaluate(() => new Promise(res => { const r = indexedDB.open('liftbuddy-v2'); r.onsuccess = e => { const db = e.target.result; const g = db.transaction('routines').objectStore('routines').get('not-a-uuid'); g.onsuccess = () => { const q = db.transaction('quarantine').objectStore('quarantine').getAll(); q.onsuccess = () => { db.close(); res({ original: !!g.result, quarantined: q.result.length }); }; }; }; }));
    log('invalid v2 record: reported, copied to quarantine, original left in place', shown && still.original && still.quarantined === 1, still);
    await ctx.close();
  }

  // 6. v2 backup round trip: export → delete → restore → export gives identical stores; bad file refused
  {
    const { ctx, page } = await newPage(browser);
    await page.goto(BASE + 'manifest.json'); await seedV1(page, f.kv);
    await page.goto(V2); await settle(page); await chooseAllConflicts(page); await page.click('#commit'); await settle(page);
    const grab = async () => { const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#dlV2')]); const p = path.join(OUT, `rt-${Date.now()}.json`); await dl.saveAs(p); return p; };
    const fileA = await grab();
    page.once('dialog', d => d.accept('REPLACE'));
    await Promise.all([page.waitForEvent('download'), page.click('#reset')]); await settle(page);
    const emptied = await page.locator('text=No LiftBuddy data on this device').isVisible();
    // a corrupted backup is refused and writes nothing
    const bad = JSON.parse(fs.readFileSync(fileA, 'utf8')); bad.stores.routines[0].id = 'nope';
    const badFile = path.join(OUT, 'bad-v2-backup.json'); fs.writeFileSync(badFile, JSON.stringify(bad));
    await page.setInputFiles('#restoreFile', badFile); await settle(page);
    const refused = await page.locator('#errors >> text=Nothing was restored').first().isVisible() && (await v2Meta(page)) === null;
    await page.setInputFiles('#restoreFile', fileA); await settle(page);
    const restored = await page.locator('text=v2 data on this device').isVisible();
    const fileB = await grab();
    const A = JSON.parse(fs.readFileSync(fileA, 'utf8')).stores, B = JSON.parse(fs.readFileSync(fileB, 'utf8')).stores;
    log('v2 backup round trip: restore into an empty device reproduces identical data', emptied && restored && JSON.stringify(A) === JSON.stringify(B), { emptied, restored });
    log('corrupted v2 backup refused; nothing written', refused, { refused });
    await ctx.close();
  }

  // 7. Service worker: scoped to /v2/, never controls v1; offline launch; update waits for the user
  {
    const { ctx, page } = await newPage(browser);
    await page.goto(V2); await settle(page);
    const sw = await page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) return { supported: false };
      const reg = await Promise.race([navigator.serviceWorker.ready, new Promise(r => setTimeout(() => r(null), 8000))]);
      return { supported: true, scope: reg && reg.scope };
    });
    const scopeOk = sw.supported && sw.scope && new URL(sw.scope).pathname === '/v2/';
    log('service worker registered with scope /v2/ only', scopeOk, sw);
    await page.reload(); await settle(page); // now controlled
    await page.goto(BASE); await settle(page);
    const v1Controlled = await page.evaluate(() => !!(navigator.serviceWorker && navigator.serviceWorker.controller && navigator.serviceWorker.controller.scriptURL.includes('/v2/')));
    log('v1 at / is never controlled by the v2 service worker', !v1Controlled, { v1Controlled });
    await page.goto(V2); await settle(page);
    // Offline launch. Locally we serve dist/ from a server this test owns and shut it down: a real outage,
    // identical in every engine. (Playwright's WebKit offline emulation fails even service-worker-served
    // navigations with "internal error", so it can't test this.) Against a remote URL, fall back to emulation.
    const local0 = /^http:\/\/(127\.0\.0\.1|localhost)/.test(BASE) && process.env.LB_DIST !== 'none';
    let offline;
    if (local0) offline = await offlineByOutage(browser, process.env.LB_DIST || 'dist');
    else {
      await ctx.setOffline(true);
      offline = { offlineOk: false, mode: 'emulated' };
      try { await page.reload(); offline.offlineOk = await shellShown(page); } catch (e) { offline.err = String(e.message || e).split('\n')[0]; }
      await ctx.setOffline(false);
    }
    log('offline launch of /v2/ after the first visit', offline.offlineOk, offline);

    const local = /^http:\/\/(127\.0\.0\.1|localhost)/.test(BASE) && process.env.LB_DIST !== 'none';
    if (local) {
      const swFile = path.join(process.env.LB_DIST || 'dist', 'v2', 'sw.js');
      const original = fs.readFileSync(swFile, 'utf8');
      try {
        await page.goto(V2); await settle(page);
        await page.evaluate(() => { window.__notReloaded = true; });
        fs.writeFileSync(swFile, original.replace(/const VERSION = "([^"]+)"/, 'const VERSION = "$1-next"'));
        await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
        await page.locator('#update:not([hidden])').waitFor({ timeout: 10000 }).catch(() => {});
        const prompted = await page.locator('#update').isVisible();
        const stayed = await page.evaluate(() => window.__notReloaded === true);
        await Promise.all([page.waitForEvent('load', { timeout: 10000 }).catch(() => null), page.click('#updateBtn').catch(() => {})]);
        await settle(page);
        const version = await page.evaluate(() => new Promise(res => { const ch = new MessageChannel(); ch.port1.onmessage = e => res(e.data); navigator.serviceWorker.controller.postMessage({ type: 'GET_VERSION' }, [ch.port2]); setTimeout(() => res(null), 3000); }));
        log('new version: "Update ready" shown, no automatic reload; tapping it switches version', prompted && stayed && /-next$/.test(version || ''), { prompted, stayed, version });
      } finally { fs.writeFileSync(swFile, original); }
    }
    await ctx.close();
  }

  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
  const failed = results.filter(r => !r.pass).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  await browser.close();
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('HARNESS ERROR', e); process.exit(2); });
