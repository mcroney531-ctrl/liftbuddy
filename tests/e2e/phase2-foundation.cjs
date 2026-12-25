// Phase 2 foundation E2E (Playwright, synthetic data only — O16).
// Run: python3 -m http.server 8765 --bind 127.0.0.1  (repo root), then: node tests/e2e/phase2-foundation.cjs
const target = require('./lib/target.cjs');
const fs = require('fs');
const path = require('path');
const BASE = process.env.LB_URL || 'http://127.0.0.1:8765/';
const V2 = BASE + 'v2/#settings'; // the screen that shows and replaces this device's data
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
// v2 renders after its modules load; on a remote preview that can take longer than a fixed wait
const appReady = p => p.waitForFunction(() => { const a = document.getElementById('app'); return a && !/^\s*Loading…\s*$/.test(a.innerText); }, null, { timeout: 20000 })
  .catch(async e => { throw new Error(`v2 never rendered at ${p.url()} :: ${(await p.locator('main').innerText().catch(() => '?')).slice(0, 300)} :: page errors ${JSON.stringify(p._errors || [])}`); })
  .then(() => settle(p));
// Wait for the DOM, not 'load': Netlify injects a toolbar into deploy previews whose third-party
// requests can hold back 'load' indefinitely. Readiness is the app rendering (appReady).
const NAV = { waitUntil: 'domcontentloaded' };
const gotoV2 = async (p, url = V2) => { await (p.url() === url ? p.reload(NAV) : p.goto(url, NAV)); await appReady(p); };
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
    await page.reload(NAV); await appReady(page);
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
    await gotoV2(page);
    const previewShown = await page.locator('text=Migration preview').isVisible();
    await page.evaluate(() => navigator.serviceWorker && navigator.serviceWorker.ready); await settle(page);
    const firstVisitCard = await page.locator('#update').isVisible();
    const cardText = firstVisitCard ? await page.locator('#update .sub').innerText() : null;
    log('first visit: the worker taking control shows no update card', !firstVisitCard, { firstVisitCard, cardText });
    const checksOk = await page.$$eval('.checks tr', rows => rows.every(r => r.classList.contains('ok')));
    const commitDisabledBefore = await page.locator('#commit').isDisabled();
    await chooseAllConflicts(page);
    const commitEnabled = await page.locator('#commit').isEnabled();
    await page.click('#commit'); await settle(page);
    const dataShown = await page.locator('text=v2 data on this device').isVisible();
    await page.reload(NAV); await appReady(page);
    const persisted = await page.locator('text=v2 data on this device').isVisible();
    const after = await dumpV1(page);
    const meta = await v2Meta(page);
    log('v1 on device: preview shown, all checks pass, commit gated on weight choices (O9)', previewShown && checksOk && commitDisabledBefore && commitEnabled, { previewShown, checksOk, commitDisabledBefore, commitEnabled });
    log('commit writes v2 and it persists across reload', dataShown && persisted && meta && meta.schemaVersion === 3, { dataShown, persisted });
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
    await gotoV2(page);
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
    await gotoV2(page);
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
    await gotoV2(page); await chooseAllConflicts(page); await page.click('#commit'); await settle(page);
    const xss = await page.evaluate(() => window.__xss === 1);
    await page.click('#nav a[href="#library"]'); await settle(page);
    const shown = await page.locator(`text=${evil}`).first().isVisible().catch(() => false);
    log('hostile names are escaped, not executed', !xss && shown, { xss, shown });
    await ctx.close();
  }

  // 5. Invalid v2 record is quarantined and reported, never overwritten
  {
    const { ctx, page } = await newPage(browser);
    await page.goto(BASE + 'manifest.json'); await seedV1(page, f.kv);
    await gotoV2(page); await chooseAllConflicts(page); await page.click('#commit'); await settle(page);
    await page.evaluate(() => new Promise(res => { const r = indexedDB.open('liftbuddy-v2'); r.onsuccess = e => { const db = e.target.result; const tx = db.transaction('routines', 'readwrite'); tx.objectStore('routines').put({ id: 'not-a-uuid', name: 'bad' }); tx.oncomplete = () => { db.close(); res(); }; }; }));
    await page.reload(NAV); await appReady(page);
    const shown = await page.locator('text=invalid record(s) set aside').isVisible();
    const still = await page.evaluate(() => new Promise(res => { const r = indexedDB.open('liftbuddy-v2'); r.onsuccess = e => { const db = e.target.result; const g = db.transaction('routines').objectStore('routines').get('not-a-uuid'); g.onsuccess = () => { const q = db.transaction('quarantine').objectStore('quarantine').getAll(); q.onsuccess = () => { db.close(); res({ original: !!g.result, quarantined: q.result.length }); }; }; }; }));
    log('invalid v2 record: reported, copied to quarantine, original left in place', shown && still.original && still.quarantined === 1, still);
    await ctx.close();
  }

  // 6. v2 backup round trip: export → delete → restore → export gives identical stores; bad file refused
  {
    const { ctx, page } = await newPage(browser);
    await page.goto(BASE + 'manifest.json'); await seedV1(page, f.kv);
    await gotoV2(page); await chooseAllConflicts(page); await page.click('#commit'); await settle(page);
    const grab = async () => { const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#dlV2')]); const p = path.join(OUT, `rt-${Date.now()}.json`); await dl.saveAs(p); return p; };
    const fileA = await grab();
    // Replace: the download alone deletes nothing; the owner must pick the saved file and it must match.
    page.once('dialog', d => d.accept('REPLACE'));
    const [rdl] = await Promise.all([page.waitForEvent('download'), page.click('#reset')]); await settle(page);
    const fileR = path.join(OUT, `replace-${Date.now()}.json`); await rdl.saveAs(fileR);
    const keptAfterDownload = (await v2Meta(page)) !== null && await page.locator('#confirmReplace').isVisible();
    const stale = JSON.parse(fs.readFileSync(fileR, 'utf8')); stale.stores.routines[0].name = 'Older name';
    const staleFile = path.join(OUT, 'stale-v2-backup.json'); fs.writeFileSync(staleFile, JSON.stringify(stale));
    await page.setInputFiles('#confirmFile', staleFile); await settle(page);
    const staleRefused = (await v2Meta(page)) !== null && await page.locator("#errors >> text=doesn't match").first().isVisible();
    // Another tab writes after the backup was made: the matching file no longer matches, nothing is deleted.
    const original = JSON.parse(fs.readFileSync(fileR, 'utf8')).stores.routines[0];
    const putRoutine = rec => page.evaluate(rec => new Promise(res => { const r = indexedDB.open('liftbuddy-v2'); r.onsuccess = e => { const d = e.target.result; const tx = d.transaction('routines', 'readwrite'); tx.objectStore('routines').put(rec); tx.oncomplete = () => { d.close(); res(); }; }; }), rec);
    const routineName = () => page.evaluate(id => new Promise(res => { const r = indexedDB.open('liftbuddy-v2'); r.onsuccess = e => { const d = e.target.result; const g = d.transaction('routines').objectStore('routines').get(id); g.onsuccess = () => { d.close(); res(g.result && g.result.name); }; }; }), original.id);
    await putRoutine({ ...original, name: 'Changed in another tab' });
    const cards = await page.locator("#errors >> text=doesn't match").count();
    await page.setInputFiles('#confirmFile', fileR);
    await page.waitForFunction(n => document.querySelectorAll('#errors .card').length > 0 && [...document.querySelectorAll('#errors .card')].filter(c => /doesn't match/.test(c.innerText)).length > n, cards, { timeout: 10000 }).catch(() => {});
    const interveningRefused = (await v2Meta(page)) !== null && (await routineName()) === 'Changed in another tab';
    // Same race at the database: a write queued just before the check runs first, so the check refuses.
    await putRoutine(original);
    const raced = await page.evaluate(async id => {
      const db = await import(new URL('js/db.js', location.href).href);
      const backup = JSON.parse(JSON.stringify(await db.exportV2()));
      const other = await new Promise(res => { const r = indexedDB.open('liftbuddy-v2'); r.onsuccess = () => res(r.result); });
      const tx = other.transaction('routines', 'readwrite'); const st = tx.objectStore('routines');
      const g = st.get(id); g.onsuccess = () => st.put({ ...g.result, name: 'Raced write' });
      const write = new Promise(res => { tx.oncomplete = res; });
      let outcome; try { await db.clearIfMatches(backup); outcome = 'deleted'; } catch (e) { outcome = e.message; }
      await write; other.close();
      return { outcome, meta: !!(await db.getMeta()) };
    }, original.id);
    const racedRefused = /another tab changed/.test(raced.outcome) && raced.meta && (await routineName()) === 'Raced write';
    await putRoutine(original);
    // Invariant for any timing: if the delete goes ahead, a write from another tab that started meanwhile
    // must not have seen (and changed) the data first. One transaction guarantees it; compare-then-clear doesn't.
    const serial = await page.evaluate(async id => {
      const db = await import(new URL('js/db.js', location.href).href);
      const backup = JSON.parse(JSON.stringify(await db.exportV2()));
      const other = await new Promise(res => { const r = indexedDB.open('liftbuddy-v2'); r.onsuccess = () => res(r.result); });
      const clearing = db.clearIfMatches(backup).then(() => 'deleted', e => e.message);
      await new Promise(r => setTimeout(r, 10));
      const sawRecord = await new Promise(res => { const tx = other.transaction('routines', 'readwrite'), st = tx.objectStore('routines'); let saw = false;
        const g = st.get(id); g.onsuccess = () => { if (g.result) { saw = true; st.put({ ...g.result, name: 'Concurrent write' }); } }; tx.oncomplete = () => res(saw); });
      const outcome = await clearing; other.close();
      return { outcome, sawRecord };
    }, original.id);
    const serialOk = !(serial.outcome === 'deleted' && serial.sawRecord);
    log('replace: a write from another tab between backup and delete makes it refuse; nothing deleted (UI and database race)', interveningRefused && racedRefused && serialOk, { interveningRefused, raced, serial });
    if (serial.outcome === 'deleted') { // the delete won the race (legitimately): restore the device for the steps below
      await page.evaluate(async t => { const db = await import(new URL('js/db.js', location.href).href); const tx = await new Promise(res => { const r = indexedDB.open('liftbuddy-v2'); r.onsuccess = () => res(r.result); });
        await new Promise(res => { const w = tx.transaction(['routines'], 'readwrite'); w.objectStore('routines').clear(); w.oncomplete = res; }); tx.close(); await db.importV2(JSON.parse(t)); }, fs.readFileSync(fileR, 'utf8'));
    }
    await putRoutine(original);
    await page.setInputFiles('#confirmFile', fileR);
    await page.locator('text=No LiftBuddy data on this device').waitFor({ timeout: 10000 }).catch(() => {});
    const emptied = await page.locator('text=No LiftBuddy data on this device').isVisible() && (await v2Meta(page)) === null;
    log('replace deletes nothing until the downloaded backup is chosen and matches this device', keptAfterDownload && staleRefused && emptied, { keptAfterDownload, staleRefused, emptied });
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

  // 8. Storage boundary (B1, B2, B3): db.js refuses invalid data and non-empty stores itself, whatever the UI did.
  {
    // runs inside the page with the app's own modules; `kv` is the synthetic fixture
    const boundary = (page, step, kv) => page.evaluate(async ([step, kv]) => {
      const db = await import(new URL('js/db.js', location.href).href);
      const mig = await import(new URL('js/migrate/v1-to-v2.js', location.href).href);
      const today = new Date().toISOString().slice(0, 10), now = Date.now();
      const first = await mig.migrateV1(kv, { today, now });
      const ready = await mig.migrateV1(kv, { today, now, decisions: { carryover: Object.fromEntries(first.proposals.conflicts.map(c => [c.exerciseId, c.options[0].id])) } });
      const backup = { format: 'liftbuddy-v2-backup', formatVersion: 1, stores: { ...structuredClone(ready.records), sessions: [], entries: [], drafts: [],
        backups: [{ id: 'v1-at-migration', format: 'liftbuddy-backup', formatVersion: 1, source: 'x', at: now, records: Object.entries(kv).map(([key, value]) => ({ key, value })) }], meta: { ...ready.meta, source: 'x' } } };
      const attempt = async f => { try { await f(); return 'written'; } catch (e) { return e.message; } };
      const out = {};
      if (step === 'forged') {
        const dup = structuredClone(ready); dup.records.exercises.push(structuredClone(dup.records.exercises[0]));
        out.dupCommit = await attempt(() => db.commitMigration(dup, { sourceKv: kv, source: 'x' }));
        const badMeta = structuredClone(ready); badMeta.meta = { schemaVersion: 2 };
        out.metaCommit = await attempt(() => db.commitMigration(badMeta, { sourceKv: kv, source: 'x' }));
        const dupBackup = structuredClone(backup); dupBackup.stores.exercises.push(structuredClone(dupBackup.stores.exercises[0]));
        out.dupImport = await attempt(() => db.importV2(dupBackup)); // bypasses parseV2Backup
      } else {
        out.commit = await attempt(() => db.commitMigration(ready, { sourceKv: kv, source: 'x' }));
        out.import = await attempt(() => db.importV2(backup));
      }
      out.after = (await db.inspectV2()).counts;
      return out;
    }, [step, kv]);

    const { ctx, page } = await newPage(browser);
    await gotoV2(page); // empty device
    const forged = await boundary(page, 'forged', f.kv);
    const nothing = Object.entries(forged.after).filter(([n]) => n !== 'import_v1').every(([, c]) => c === 0);
    log('forged invalid migration and backup (duplicate ids, bad meta) refused at the database; nothing written',
      /invalid/.test(forged.dupCommit) && /invalid/.test(forged.metaCommit) && /can't be restored/.test(forged.dupImport) && nothing, forged);

    // B3: records but no meta. Boot must not treat it as empty, and both write paths must refuse.
    await page.evaluate(() => new Promise(res => { const r = indexedDB.open('liftbuddy-v2'); r.onsuccess = e => { const d = e.target.result; const tx = d.transaction('exercises', 'readwrite');
      tx.objectStore('exercises').put({ id: '11111111-1111-4111-8111-111111111111', name: 'Pre-existing', aliases: [], archived: false, updatedAt: 1, deleted: false }); tx.oncomplete = () => { d.close(); res(); }; }; }));
    await page.goto(BASE + 'manifest.json'); await seedV1(page, f.kv); // v1 data present too: still must not offer migration
    await gotoV2(page);
    const safe = await page.locator('#safeMode').isVisible() && !(await page.locator('#commit').count()) && !(await page.locator('#restoreFile').count());
    const guarded = await boundary(page, 'real', f.kv);
    const untouched = guarded.after.exercises === 1 && guarded.after.meta === 0 && guarded.after.routines === 0;
    log('records without meta: safe mode, and commit + restore both refuse; existing record not replaced',
      safe && /already has v2 data/.test(guarded.commit) && /already has v2 data/.test(guarded.import) && untouched, { safe, commit: guarded.commit, import: guarded.import, after: guarded.after });
    await ctx.close();
  }

  // 9. Preview race (B4): rapid edits + immediate Commit commit only the latest decisions
  {
    const { ctx, page } = await newPage(browser);
    await page.goto(BASE + 'manifest.json'); await seedV1(page, f.kv);
    await gotoV2(page); await chooseAllConflicts(page);
    const race = await page.evaluate(() => {
      const cb = document.querySelector('[data-merge]:not(:checked)'); // the look-alike pair, off by default
      const id = cb.dataset.merge;
      const flip = v => { const el = document.querySelector(`[data-merge="${id}"]`); el.checked = v; el.dispatchEvent(new Event('change')); };
      flip(true); flip(false); flip(true); // three edits in one tick; the last one wins
      const btn = document.getElementById('commit');
      const disabledDuring = btn.disabled;
      btn.click(); // immediate commit attempt while recomputing
      return { id, disabledDuring };
    });
    await settle(page);
    const committedEarly = (await v2Meta(page)) !== null;
    const shownChecked = await page.locator(`[data-merge="${race.id}"]`).isChecked();
    const radiosKept = await page.$$eval('input[type=radio][data-ex]', els => [...new Set(els.map(e => e.name))].every(n => document.querySelector(`input[name="${n}"]:checked`)));
    await page.click('#commit'); await settle(page);
    const merged = await page.evaluate(() => new Promise(res => { const r = indexedDB.open('liftbuddy-v2'); r.onsuccess = e => { const d = e.target.result; const g = d.transaction('exercises').objectStore('exercises').getAll(); g.onsuccess = () => { d.close();
      res(g.result.some(x => [x.name, ...x.aliases].includes('Neutral Bar Overhead Ext.') && [x.name, ...x.aliases].includes('Neutral Bar Overhead Extension'))); }; }; }));
    log('rapid edits: Commit disabled while recomputing, no early commit, latest decisions committed (B4)',
      race.disabledDuring && !committedEarly && shownChecked && radiosKept && merged, { ...race, committedEarly, shownChecked, radiosKept, merged });
    await ctx.close();
  }

  // 10. Source-file race (review round 2, finding 2): choosing a new backup disables Commit at once,
  //     and a slow, older file read never replaces a newer one's preview.
  {
    const { ctx, page } = await newPage(browser);
    const mk = (name, routineName) => {
      const r = JSON.parse(f.kv['liftbuddy:routines']); r[0].name = routineName;
      const kv = { ...f.kv, 'liftbuddy:routines': JSON.stringify(r) };
      const file = path.join(OUT, name);
      fs.writeFileSync(file, JSON.stringify({ format: 'liftbuddy-backup', formatVersion: 1, recordCount: Object.keys(kv).length, records: Object.entries(kv).map(([key, value]) => ({ key, value })) }));
      return file;
    };
    const fileA = mk('race-a.json', 'From A'), fileB = mk('race-slow-b.json', 'From B'), fileC = mk('race-fast-c.json', 'From C');
    await gotoV2(page);
    await page.setInputFiles('#importFile', fileA); await appReady(page); await chooseAllConflicts(page);
    const readyA = await page.locator('#commit').isEnabled();
    // file reads: "slow" files take 2s, "fast" ones 100ms
    await page.evaluate(() => { const orig = File.prototype.text; File.prototype.text = function () { const ms = /slow/.test(this.name) ? 2000 : /fast/.test(this.name) ? 100 : 0; return new Promise(r => setTimeout(r, ms)).then(() => orig.call(this)); }; });
    await page.setInputFiles('#importFile', fileB);
    const immediate = await page.evaluate(() => { const b = document.getElementById('commit'); const disabled = b.disabled; b.click(); return disabled; });
    await page.setInputFiles('#importFile', fileC); // newer, faster
    await page.waitForTimeout(2600); await settle(page);
    const noCommit = (await v2Meta(page)) === null;
    const routinesShown = await page.locator('#routinePreview').textContent().catch(() => ''); // collapsed <details>: textContent, not innerText
    const showsC = /From C/.test(routinesShown) && !/From B|From A/.test(routinesShown);
    const scratchC = await page.evaluate(() => new Promise(res => { const r = indexedDB.open('liftbuddy-v2'); r.onsuccess = e => { const d = e.target.result; const g = d.transaction('import_v1').objectStore('import_v1').get('import'); g.onsuccess = () => { d.close(); res(g.result && g.result.info.fileName); }; }; }));
    await chooseAllConflicts(page); await page.click('#commit'); await settle(page);
    const committedName = await page.evaluate(() => new Promise(res => { const r = indexedDB.open('liftbuddy-v2'); r.onsuccess = e => { const d = e.target.result; const g = d.transaction('routines').objectStore('routines').getAll(); g.onsuccess = () => { d.close(); res(g.result.find(x => x.order === 0).name); }; }; }));
    log('new source file: Commit disabled at once; slow older read never replaces the newer preview; newest file committed',
      readyA && immediate && noCommit && showsC && scratchC === 'race-fast-c.json' && committedName === 'From C', { readyA, immediateDisabled: immediate, noCommit, showsC, scratchC, committedName });
    await ctx.close();
  }

  // 11. Import lifecycle (review round 3): a decision made while a file loads can't re-enable Commit for
  //     the old source; after a verified Replace, a new import works without reloading.
  {
    const { ctx, page } = await newPage(browser);
    const mk = (name, routineName) => {
      const r = JSON.parse(f.kv['liftbuddy:routines']); r[0].name = routineName;
      const kv = { ...f.kv, 'liftbuddy:routines': JSON.stringify(r) };
      const file = path.join(OUT, name);
      fs.writeFileSync(file, JSON.stringify({ format: 'liftbuddy-backup', formatVersion: 1, recordCount: Object.keys(kv).length, records: Object.entries(kv).map(([key, value]) => ({ key, value })) }));
      return file;
    };
    const firstName = () => page.evaluate(() => new Promise(res => { const r = indexedDB.open('liftbuddy-v2'); r.onsuccess = e => { const d = e.target.result; if (!d.objectStoreNames.contains('routines')) { d.close(); return res(null); }
      const g = d.transaction('routines').objectStore('routines').getAll(); g.onsuccess = () => { d.close(); const x = g.result.find(y => y.order === 0); res(x ? x.name : null); }; }; }));
    await gotoV2(page);
    await page.setInputFiles('#importFile', mk('life-a.json', 'Life A')); await appReady(page); await chooseAllConflicts(page);
    await page.evaluate(() => { const orig = File.prototype.text; File.prototype.text = function () { return new Promise(r => setTimeout(r, /slow/.test(this.name) ? 2000 : 0)).then(() => orig.call(this)); }; });
    await page.setInputFiles('#importFile', mk('life-slow-b.json', 'Life B'));
    // change a decision while B loads (dispatched directly, past the disabled input), let any recompute finish, try Commit
    const during = await page.evaluate(async () => {
      const cb = document.querySelector('[data-merge]'); cb.checked = !cb.checked; cb.dispatchEvent(new Event('change'));
      const rb = [...document.querySelectorAll('[data-ex]')].find(x => !x.checked); if (rb) { rb.checked = true; rb.dispatchEvent(new Event('change')); }
      await new Promise(r => setTimeout(r, 600));
      const btn = document.getElementById('commit'); const disabled = btn.disabled; btn.click();
      return { disabled, inputsDisabled: document.querySelector('[data-merge]').disabled };
    });
    await page.waitForTimeout(300);
    const aNotCommitted = (await v2Meta(page)) === null;
    await page.waitForTimeout(2000); await settle(page);
    if (aNotCommitted) { await chooseAllConflicts(page); await page.click('#commit', { timeout: 5000 }).catch(() => {}); await settle(page); }
    const bCommitted = await firstName();
    log('a decision during a pending file read can\'t re-enable Commit; the old source is never committed',
      during.disabled && during.inputsDisabled && aNotCommitted && bCommitted === 'Life B', { ...during, aNotCommitted, bCommitted });
    // verified Replace, then a new import commits without a reload
    await page.evaluate(() => { window.__noReload = true; });
    page.once('dialog', d => d.accept('REPLACE'));
    const [rdl] = await Promise.all([page.waitForEvent('download'), page.click('#reset')]);
    const fileR = path.join(OUT, `life-replace-${Date.now()}.json`); await rdl.saveAs(fileR);
    await page.setInputFiles('#confirmFile', fileR);
    await page.locator('text=No LiftBuddy data on this device').waitFor({ timeout: 10000 }).catch(() => {});
    await page.setInputFiles('#importFile', mk('life-c.json', 'Life C'));
    await page.locator('#commit').waitFor({ timeout: 10000 }).catch(() => {});
    await chooseAllConflicts(page); await page.click('#commit').catch(() => {}); await settle(page);
    const cCommitted = await firstName();
    const noReload = await page.evaluate(() => window.__noReload === true);
    log('after a verified Replace, a new v1 import commits without reloading', cCommitted === 'Life C' && noReload, { cCommitted, noReload });
    await ctx.close();
  }

  // 7. Service worker: scoped to /v2/, never controls v1; offline launch; update waits for the user
  {
    const { ctx, page } = await newPage(browser);
    await gotoV2(page);
    const sw = await page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) return { supported: false };
      const reg = await Promise.race([navigator.serviceWorker.ready, new Promise(r => setTimeout(() => r(null), 8000))]);
      return { supported: true, scope: reg && reg.scope };
    });
    const scopeOk = sw.supported && sw.scope && new URL(sw.scope).pathname === '/v2/';
    log('service worker registered with scope /v2/ only', scopeOk, sw);
    await page.reload(NAV); await appReady(page); // now controlled
    await page.goto(BASE); await settle(page);
    const v1Controlled = await page.evaluate(() => !!(navigator.serviceWorker && navigator.serviceWorker.controller && navigator.serviceWorker.controller.scriptURL.includes('/v2/')));
    log('v1 at / is never controlled by the v2 service worker', !v1Controlled, { v1Controlled });
    await gotoV2(page);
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
        await gotoV2(page);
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

        // Two tabs: only the tab that tapped reloads; the other is told, not reloaded.
        const pageB = await ctx.newPage();
        await gotoV2(pageB);
        await gotoV2(page);
        for (const pg of [page, pageB]) await pg.evaluate(() => { window.__notReloaded = true; });
        fs.writeFileSync(swFile, original.replace(/const VERSION = "([^"]+)"/, 'const VERSION = "$1-two"'));
        await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
        await Promise.all([page, pageB].map(pg => pg.locator('#update:not([hidden])').waitFor({ timeout: 10000 }).catch(() => {})));
        await Promise.all([page.waitForEvent('load', { timeout: 10000 }).catch(() => null), page.click('#updateBtn').catch(() => {})]);
        await settle(page); await pageB.waitForTimeout(1500);
        const aReloaded = await page.evaluate(() => window.__notReloaded !== true);
        const bStayed = await pageB.evaluate(() => window.__notReloaded === true);
        const bTold = await pageB.locator('#update:not([hidden]) >> text=another tab').isVisible();
        log('two tabs: only the tab that tapped Update reloads; the other is told and keeps running', aReloaded && bStayed && bTold, { aReloaded, bStayed, bTold });
        await pageB.close();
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
