// Phase 3 slice 3.1 E2E: the schema 2 → 3 upgrade and the writer fence in a real browser.
// Synthetic data only (O16). Needs dist/ (node scripts/build.mjs); it serves dist/ itself, one server per
// test, so each test can "deploy" another build by changing what /lb-release.json and the page say.
// Run: node tests/e2e/phase3-schema-fence.cjs     (LB_BROWSER, LB_DEVICE, LB_OUT, LB_DIST, LB_ONLY as text filter)
const http = require('http'), fs = require('fs'), path = require('path');
const target = require('./lib/target.cjs');
const DIST = path.resolve(process.env.LB_DIST || 'dist');
const OUT = process.env.LB_OUT || path.join(__dirname, '..', 'probe', 'out', 'phase3');
fs.mkdirSync(OUT, { recursive: true });
const P2 = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'schema2-backups.json'), 'utf8'));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };
const NAV = { waitUntil: 'domcontentloaded' };
const V16 = { buildId: 'rollback-1', family: 'v1' };

async function site(build = 'n1') {
  const s = { page: build, release: { buildId: build, family: 'v2' } };
  s.deploy = b => { s.page = b; s.release = { buildId: b, family: 'v2' }; };
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/lb-release.json') { if (!s.release) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify(s.release)); }
    if (p.endsWith('/')) p += 'index.html';
    const f = path.join(DIST, p);
    if (!f.startsWith(DIST) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    let body = fs.readFileSync(f);
    if (p === '/v2/index.html') body = String(body).replace(/(name="lb-build" content=")[^"]*/, `$1${s.page}`);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  s.url = `http://127.0.0.1:${server.address().port}`; s.v2 = s.url + '/v2/#settings'; s.blank = s.url + '/manifest.json';
  s.stop = async () => { server.closeAllConnections(); await new Promise(r => server.close(r)).catch(() => {}); };
  return s;
}
const fenceIs = (page, ...states) => page.waitForFunction(w => w.includes(document.getElementById('saving')?.dataset.state), states, { timeout: 15000 })
  .catch(async () => { throw new Error(`expected ${states}, got ${await page.evaluate(() => document.getElementById('saving')?.dataset.state)} :: ${(await page.locator('main').innerText().catch(() => '?')).slice(0, 300)}`); });
const see = (page, sel) => page.locator(sel).first().waitFor({ timeout: 15000 });
const has = (page, sel) => page.locator(sel).count().then(n => n > 0);
const DATA = 'text=v2 data on this device', EMPTY = 'text=No LiftBuddy data on this device';

// Raw IndexedDB helpers, run in a page on the same origin. They never use the app's code.
const RAW = `window.rawdb = {
  open: (name, version, up) => new Promise((res, rej) => { const r = version ? indexedDB.open(name, version) : indexedDB.open(name); r.onupgradeneeded = () => up && up(r.result, r.transaction); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }),
  // the database exactly as Phase 2 created it (version 1)
  async phase2(stores, extra = {}) {
    const recs = ['exercises','routines','sequences','seqstate','overrides','dayrecords','importedWeights','sessions','entries'];
    const db = await rawdb.open('liftbuddy-v2', 1, d => {
      for (const s of recs) { const st = d.createObjectStore(s, { keyPath: 'id' });
        if (s === 'entries') { st.createIndex('by_exercise', 'exerciseId'); st.createIndex('by_session', 'sessionId'); }
        if (s === 'sessions') st.createIndex('by_date', 'date');
        if (s === 'overrides' || s === 'dayrecords') st.createIndex('by_date', 'date', { unique: true }); }
      for (const s of ['drafts','quarantine','backups','import_v1']) d.createObjectStore(s, { keyPath: 'id' });
      d.createObjectStore('meta'); });
    const all = { ...stores, ...extra }, tx = db.transaction([...db.objectStoreNames], 'readwrite');
    for (const [s, v] of Object.entries(all)) if (s === 'meta') { if (v) tx.objectStore('meta').put(v, 'meta'); } else for (const r of v) tx.objectStore(s).put(r);
    await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); db.close();
  },
  async dump(name = 'liftbuddy-v2') {
    if (!(await indexedDB.databases()).some(d => d.name === name)) return null;
    const db = await rawdb.open(name), out = { version: db.version, stores: {} }, names = [...db.objectStoreNames], tx = db.transaction(names);
    await Promise.all(names.map(n => new Promise(res => { const o = {}; tx.objectStore(n).openCursor().onsuccess = e => { const c = e.target.result; if (c) { o[c.key] = c.value; c.continue(); } else { out.stores[n] = o; res(); } }; })));
    db.close(); return out;
  },
  async put(name, store, value, key) { const db = await rawdb.open(name), tx = db.transaction(store, 'readwrite'); key === undefined ? tx.objectStore(store).put(value) : tx.objectStore(store).put(value, key);
    await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); db.close(); },
  async v1(kv) { const db = await rawdb.open('liftbuddy-db', 1, d => d.createObjectStore('kv')); const tx = db.transaction('kv', 'readwrite'); for (const [k, v] of Object.entries(kv)) tx.objectStore('kv').put(v, k); await new Promise(r => { tx.oncomplete = r; }); db.close(); },
};`;
const dump = page => page.evaluate(() => rawdb.dump());
const inApp = (page, f, arg) => page.evaluate(`(async arg => { const db = await import(new URL('js/db.js', location.href).href); const attempt = async f => { try { await f(); return 'written'; } catch (e) { return e.kind + ': ' + e.message; } }; return (${f})(db, arg, attempt); })(${JSON.stringify(arg ?? null)})`);
const SCRATCH = `async (db, _, attempt) => attempt(() => db.writeScratch({ a: '1' }, {}))`;
// A stand-in for another build's tab (v1.6 doesn't exist yet): the same fence module, another identity.
const standIn = (page, build, family) => page.evaluate(async ([build, family]) => {
  const m = await import(location.origin + '/v2/js/fence-env.js');
  return new Promise(res => { window.other = m.browserFence({ build, family, onState: s => { window.otherStates = [...(window.otherStates || []), s]; if (['writer', 'obsolete', 'unavailable'].includes(s)) res(s); } }); window.other.start(); setTimeout(() => res('timeout: ' + window.otherStates), 15000); });
}, [build, family]);

const tests = {
  async 'RS4a, RS4b, S19: every Phase 2 dataset upgrades in place; nothing it stored is lost'({ open, s }) {
    const { prepareV2Backup } = await import('../../v2/js/migrate/backup-file.js');
    const out = {};
    for (const [name, b] of Object.entries(P2)) {
      const t = await open(); const page = t.page; await page.clock.setFixedTime(new Date('2026-12-16T12:00:00')); // no past days to settle
      await page.goto(s.blank); await page.evaluate(([st]) => rawdb.phase2(st), [b.stores]);
      await page.goto(s.v2, NAV); await see(page, DATA);
      const d = await dump(page), exported = await inApp(page, 'db => db.exportV2()');
      const dev = d.stores.meta.device;
      out[name] = { version: d.version, schema: d.stores.meta.meta.schemaVersion, era: !!(dev && dev.eraId && dev.v1Baseline.rev === 1),
        same: JSON.stringify(exported.stores) === JSON.stringify(prepareV2Backup(b).backup.stores), noDeviceInBackup: !JSON.stringify(exported).includes(dev.eraId) };
      await page.reload(NAV); await see(page, DATA);
      out[name].stable = JSON.stringify(await dump(page)) === JSON.stringify(d);
      await t.ctx.close();
    }
    return [Object.values(out).every(o => o.version === 2 && o.schema === 3 && o.era && o.same && o.noDeviceInBackup && o.stable), out];
  },
  async 'RS4c: damaged consumedAhead → safe mode; version 1 data unchanged; recovery copy still downloads'({ page, s }) {
    const st = structuredClone(P2.cycle.stores); st.seqstate[0].consumedAhead.push(99);
    await page.goto(s.blank); await page.evaluate(st => rawdb.phase2(st), st); const before = await dump(page);
    await page.goto(s.v2, NAV); await see(page, '#safeMode');
    const text = await page.locator('#safeMode').innerText();
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#rawV2')]);
    const file = path.join(OUT, `raw-${Date.now()}.json`); await dl.saveAs(file); const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const after = await dump(page);
    return [before.version === 1 && JSON.stringify(before) === JSON.stringify(after) && /consumedAhead/.test(text) && raw.stores.meta.schemaVersion === 2 && raw.stores.seqstate[0].consumedAhead.includes(99), { text: text.slice(0, 160) }];
  },
  async 'RS4c: a failure in the middle of the commit leaves version 1 unchanged; the next launch upgrades'({ page, s }) {
    await page.goto(s.blank); await page.evaluate(st => rawdb.phase2(st), P2.cycle.stores); const before = await dump(page);
    await page.addInitScript(() => { const put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function (v, k) { if (this.transaction.mode === 'versionchange' && this.name === 'meta' && !sessionStorage.ok) throw new Error('injected'); return put.apply(this, arguments); }; });
    await page.goto(s.v2, NAV); await see(page, '#safeMode'); const text = await page.locator('#safeMode').innerText();
    const after = await dump(page);
    await page.evaluate(() => { sessionStorage.ok = 1; }); await page.reload(NAV); await see(page, DATA);
    const later = await dump(page);
    return [before.version === 1 && JSON.stringify(before) === JSON.stringify(after) && /injected/.test(text) && later.version === 2 && later.stores.meta.meta.schemaVersion === 3, { text: text.slice(0, 160) }];
  },
  async 'upgrade: records without a migration record stay untouched; an empty database keeps its unfinished import'({ open, s }) {
    const a = await open(); await a.page.goto(s.blank);
    await a.page.evaluate(ex => rawdb.phase2({ exercises: [ex] }), P2.cycle.stores.exercises[0]); const before = await dump(a.page);
    await a.page.goto(s.v2, NAV); await see(a.page, '#safeMode'); const same = JSON.stringify(await dump(a.page)) === JSON.stringify(before);
    const b = await open(); await b.page.goto(s.blank);
    const kv = Object.fromEntries(P2.cycle.stores.backups[0].records.map(r => [r.key, r.value]));
    await b.page.evaluate(kv => rawdb.phase2({}, { import_v1: [{ id: 'import', kv, info: { exportedAt: 'x' }, at: 1 }] }), kv);
    await b.page.goto(s.v2, NAV); await see(b.page, 'text=Source: imported backup');
    const d = await dump(b.page);
    return [same && before.version === 1 && d.version === 2 && !d.stores.meta.meta, { same, version: d.version }];
  },
  async 'upgrade waits for a tab that still has the old version open, and says so'({ page, ctx, s }) {
    const old = await ctx.newPage(); await old.goto(s.blank); await old.evaluate(RAW);
    await old.evaluate(async st => { await rawdb.phase2(st); window.held = await rawdb.open('liftbuddy-v2', 1); }, P2.cycle.stores); // ignores versionchange
    await page.goto(s.v2, NAV); await see(page, '#blocked');
    const during = await old.evaluate(() => window.held.version);
    await old.close(); await see(page, DATA);
    return [during === 1 && (await dump(page)).version === 2, { during }];
  },
  async 'data from a newer version, or a damaged migration record: safe mode, nothing written'({ open, s }) {
    const out = {};
    for (const [name, prep, want] of [
      ['newer database', () => rawdb.open('liftbuddy-v2', 3, d => d.createObjectStore('meta')).then(d => d.close()), /newer version/],
      ['newer schema', async st => { await rawdb.phase2(st); const d = await rawdb.open('liftbuddy-v2', 2); d.close(); await rawdb.put('liftbuddy-v2', 'meta', { ...st.meta, schemaVersion: 4 }, 'meta'); }, /newer version/],
      ['damaged record', async st => { await rawdb.phase2(st); const d = await rawdb.open('liftbuddy-v2', 2); d.close(); await rawdb.put('liftbuddy-v2', 'meta', { schemaVersion: 3 }, 'meta'); }, /damaged/],
    ]) {
      const t = await open(); await t.page.goto(s.blank); await t.page.evaluate(`(${prep})(${JSON.stringify(P2.cycle.stores)})`); const before = await dump(t.page);
      await t.page.goto(s.v2, NAV); await see(t.page, '#safeMode');
      out[name] = want.test(await t.page.locator('#safeMode').innerText()) && JSON.stringify(await dump(t.page)) === JSON.stringify(before) && !await has(t.page, '#importFile') && !await has(t.page, '#restoreFile');
    }
    return [Object.values(out).every(Boolean), out];
  },
  async 'a v1 database without its store is an error, not "no data"'({ page, s }) {
    await page.goto(s.blank); await page.evaluate(() => rawdb.open('liftbuddy-db', 1).then(d => d.close()));
    await page.goto(s.v2, NAV); await see(page, '#v1ReadFailed');
    return [!await has(page, '#importFile') && !await has(page, '#restoreFile'), {}];
  },
  async 'migration and restore write a new era and baseline; schema 2 files restore; a wrong session id is refused'({ page, s }) {
    const kv = Object.fromEntries(P2.cycle.stores.backups[0].records.map(r => [r.key, r.value]));
    await page.goto(s.blank); await page.evaluate(kv => rawdb.v1(kv), kv);
    await page.goto(s.v2, NAV); await see(page, '#commit');
    for (const n of await page.$$eval('input[type=radio][data-ex]', els => [...new Set(els.map(e => e.name))])) await page.locator(`input[name="${n}"]`).first().check();
    await page.click('#commit'); await see(page, DATA);
    const one = (await dump(page)).stores.meta.device;
    await inApp(page, 'async db => db.clearIfMatches(JSON.parse(JSON.stringify(await db.exportV2())))');
    const cleared = await dump(page);
    const wrong = await inApp(page, `async (db, b, attempt) => { const { backup } = (await import(new URL('js/migrate/backup-file.js', location.href).href)).prepareV2Backup(b); const r = backup.stores.routines[0];
      backup.stores.sessions.push({ id: '11111111-1111-4111-8111-111111111111', date: '2026-12-16', routineId: r.id, routineSnapshot: { name: 'x', slots: [] }, updatedAt: 1, deleted: false }); return attempt(() => db.importV2(backup)); }`, P2.cycle);
    const nothing = !(await dump(page)).stores.meta.meta;
    const restored = await inApp(page, 'async (db, b, attempt) => attempt(() => db.importV2(b))', P2.cycle);
    const two = (await dump(page)).stores.meta.device;
    return [one.v1Baseline.weights === kv['liftbuddy:weights'] && !cleared.stores.meta.device && /doesn't match its date/.test(wrong) && nothing && restored === 'written' && two.eraId !== one.eraId && two.v1Baseline.lastsession === kv['liftbuddy:lastsession'],
      { wrong: wrong.slice(0, 120), restored, newEra: two.eraId !== one.eraId }];
  },
  async 'a new version in one tab takes over; the old tab lets go, and its writes are refused'({ page: a, ctx, s }) {
    await a.goto(s.v2, NAV); await fenceIs(a, 'writer'); await see(a, EMPTY);
    const b0 = await ctx.newPage(); await b0.goto(s.v2, NAV); await fenceIs(b0, 'writer'); // two tabs of one build: both write
    const both = await inApp(a, SCRATCH) === 'written' && await inApp(b0, SCRATCH) === 'written'; await b0.close();
    s.deploy('n2');
    const b = await ctx.newPage(); await b.goto(s.v2, NAV); await fenceIs(b, 'writer'); await fenceIs(a, 'updated');
    const refused = await inApp(a, SCRATCH), ok = await inApp(b, SCRATCH);
    await see(a, 'text=LiftBuddy was updated. Reload.');
    return [both && /^not-writer/.test(refused) && ok === 'written' && !await has(a, '#importFile'), { both, refused: refused.slice(0, 60), ok }];
  },
  async 'RR1c: while another build still holds its lock, the new one waits and writes nothing; then continues by itself'({ page, ctx, s }) {
    const stuck = await ctx.newPage(); await stuck.goto(s.blank);
    await stuck.evaluate(() => new Promise(res => navigator.locks.request('lb-writers:41', { mode: 'shared' }, () => { res(); return new Promise(r => { window.letGo = r; }); })));
    await page.goto(s.v2, NAV); await fenceIs(page, 'waiting'); await see(page, 'text=still open in another tab');
    const refused = await inApp(page, SCRATCH), created = await page.evaluate(() => indexedDB.databases().then(l => l.some(d => d.name === 'liftbuddy-v2')));
    await stuck.evaluate(() => window.letGo()); await fenceIs(page, 'writer'); await see(page, EMPTY);
    return [/^not-writer/.test(refused) && !created, { refused: refused.slice(0, 60), created }];
  },
  async 'RR1a, RR1h: rollback stand-in takes over; the old v2 build stays read-only after it closes, data still visible'({ page: a, ctx, s }) {
    await a.goto(s.blank); await a.evaluate(st => rawdb.phase2(st), P2.cycle.stores);
    await a.goto(s.v2, NAV); await fenceIs(a, 'writer'); await see(a, DATA);
    s.release = V16;
    const r = await ctx.newPage(); await r.goto(s.blank); const got = await standIn(r, V16.buildId, 'v1');
    await fenceIs(a, 'updated'); await r.close();
    await a.reload(NAV); await fenceIs(a, 'obsolete'); await see(a, DATA);
    const refused = await inApp(a, SCRATCH), shown = await has(a, '#readOnly') && !await has(a, '#reset') && await has(a, '#dlV2');
    s.deploy('n3'); await a.reload(NAV); await fenceIs(a, 'writer'); // roll-forward
    return [got === 'writer' && /^not-writer/.test(refused) && shown, { got, shown }];
  },
  async 'RR1h: a cached v2 build opened offline after a rollback stays read-only'({ open, s }) {
    const t = await open({ sw: true }), page = t.page;
    await page.goto(s.v2, NAV); await fenceIs(page, 'writer'); await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload(NAV); await fenceIs(page, 'writer');
    const cached = await page.evaluate(() => caches.keys().then(async ks => (await Promise.all(ks.map(k => caches.open(k).then(c => c.match('/lb-release.json'))))).some(Boolean)));
    s.release = V16; const r = await t.ctx.newPage(); await r.goto(s.blank); const got = await standIn(r, V16.buildId, 'v1'); await r.close();
    await s.stop(); await page.reload(NAV); await fenceIs(page, 'obsolete');
    return [got === 'writer' && !cached, { got, cached }];
  },
  async 'RR1e: page cached and restored: lock given up, then entered again'({ page, s }) {
    await page.goto(s.v2, NAV); await fenceIs(page, 'writer');
    const held = () => page.evaluate(() => navigator.locks.query().then(q => q.held.filter(l => l.name.startsWith('lb-writers:')).length));
    const before = await held(), wasShown = await see(page, EMPTY).then(() => true);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))); await fenceIs(page, 'paused');
    const during = await held(), refused = await inApp(page, SCRATCH);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))); await fenceIs(page, 'writer'); await see(page, EMPTY);
    // and with the browser's own Back button, cached or not
    await page.goto(s.blank); await page.goBack(NAV); await fenceIs(page, 'writer');
    return [wasShown && before === 1 && during === 0 && /^not-writer/.test(refused) && await held() === 1, { before, during }];
  },
  async 'RR1g: no Web Locks, or an unreadable control record: read-only with a message and recovery copies'({ open, s }) {
    const a = await open(); await a.page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'locks', { get: () => undefined }));
    await a.page.goto(s.v2, NAV); await fenceIs(a.page, 'unavailable');
    const one = await has(a.page, '#rawV1') && /^not-writer/.test(await inApp(a.page, SCRATCH));
    const b = await open(); await b.page.goto(s.v2, NAV); await fenceIs(b.page, 'writer');
    await b.page.evaluate(() => rawdb.put('liftbuddy-control', 'control', { epoch: 'x' }, 'authority')); await b.page.reload(NAV); await fenceIs(b.page, 'unavailable');
    return [one && await has(b.page, '#rawV2'), { one }];
  },
  async 'a write already under way finishes before the new version may save'({ page: a, ctx, s }) {
    await a.goto(s.v2, NAV); await fenceIs(a, 'writer'); await see(a, EMPTY);
    // Another transaction keeps the store busy, so the app's write is stuck in the queue.
    await a.evaluate(async () => { const db = await rawdb.open('liftbuddy-v2'), st = db.transaction('import_v1', 'readwrite').objectStore('import_v1'); window.busy = true;
      const spin = () => { if (window.busy) st.get('x').onsuccess = spin; else db.close(); }; spin(); });
    await a.evaluate(() => { import(new URL('js/db.js', location.href).href).then(db => db.writeScratch({ a: 'late' }, {})).then(() => { window.saved = 'written'; }, e => { window.saved = e.message; }); });
    await a.waitForTimeout(200); s.deploy('n2');
    const b = await ctx.newPage(); await b.goto(s.v2, NAV); await fenceIs(b, 'waiting'); await b.waitForTimeout(400);
    const during = { b: await b.evaluate(() => document.getElementById('saving').dataset.state), a: await a.evaluate(() => document.getElementById('saving').dataset.state), saved: await a.evaluate(() => window.saved || null) };
    await a.evaluate(() => { window.busy = false; }); await fenceIs(b, 'writer'); await fenceIs(a, 'updated');
    const kept = (await dump(b)).stores.import_v1.import.kv.a, saved = await a.evaluate(() => window.saved);
    return [during.b === 'waiting' && during.a === 'finishing' && during.saved === null && saved === 'written' && kept === 'late', { during, saved, kept }];
  },
  async 'RR1j: an old answer from the origin, arriving after another version took over, changes nothing'({ page: a, ctx, s }) {
    let answer; const gate = new Promise(r => { answer = r; });
    await a.route('**/lb-release.json', async route => { await gate; await route.fulfill({ json: { buildId: 'n1', family: 'v2' } }).catch(() => {}); }, { times: 1 }); // only the first answer is old
    await a.goto(s.v2, NAV); await fenceIs(a, 'checking'); s.deploy('n2');
    const b = await ctx.newPage(); await b.goto(s.v2, NAV); await fenceIs(b, 'writer');
    answer(); await fenceIs(a, 'obsolete');
    const au = await b.evaluate(() => rawdb.dump('liftbuddy-control').then(d => d.stores.control.authority));
    return [au.epoch === 1 && au.buildId === 'n2' && await b.evaluate(() => document.getElementById('saving').dataset.state) === 'writer', { au }];
  },
  async 'an origin that never answers counts as offline after 3 seconds; saved data shows meanwhile'({ page, s }) {
    await page.goto(s.blank); await page.evaluate(st => rawdb.phase2(st), P2.cycle.stores);
    await page.goto(s.v2, NAV); await fenceIs(page, 'writer'); await see(page, DATA);
    await page.route('**/lb-release.json', () => {}); const t = Date.now();
    await page.reload(NAV); await see(page, '#readOnly[data-state=checking]'); const meanwhile = await has(page, DATA);
    await fenceIs(page, 'writer'); const ms = Date.now() - t; await page.locator('#readOnly').waitFor({ state: 'detached', timeout: 5000 });
    return [meanwhile && ms >= 2500 && ms < 8000 && await has(page, '#reset'), { meanwhile, ms }];
  },
  async 'first use needs one answer from the origin, then continues by itself'({ page, s }) {
    const r = s.release; s.release = null;
    await page.goto(s.v2, NAV); await fenceIs(page, 'needs-online');
    const none = await page.evaluate(() => indexedDB.databases().then(l => !l.some(d => d.name === 'liftbuddy-v2')));
    s.release = r; await page.evaluate(() => window.dispatchEvent(new Event('online'))); await fenceIs(page, 'writer'); await see(page, EMPTY);
    return [none, { none }];
  },
};

(async () => {
  console.log(`Browser: ${target.label}`);
  const browser = await target.launch(), results = [];
  const run = async ([name, f]) => {
    const s = await site(), ctxs = [], errors = [];
    const open = async ({ sw = false } = {}) => {
      const ctx = await browser.newContext(target.contextOptions({ acceptDownloads: true, serviceWorkers: sw ? 'allow' : 'block' })); ctxs.push(ctx);
      await ctx.addInitScript(RAW); ctx.on('page', p => p.on('pageerror', e => errors.push(e.message)));
      return { ctx, page: await ctx.newPage() };
    };
    let pass = false, detail;
    try { const t = await open(); [pass, detail] = await f({ ...t, open, s }); if (errors.length) { pass = false; detail = { ...detail, errors }; } }
    catch (e) { detail = String(e.message || e).slice(0, 600); }
    results.push({ name, pass: !!pass, detail }); console.log((pass ? 'PASS ' : 'FAIL ') + name + ' :: ' + JSON.stringify(detail));
    for (const c of ctxs) await c.close().catch(() => {}); await s.stop();
  };
  const queue = Object.entries(tests).filter(([n]) => !process.env.LB_ONLY || n.includes(process.env.LB_ONLY));
  await Promise.all(Array.from({ length: 3 }, async () => { while (queue.length) await run(queue.shift()); })); // independent: own server, own storage
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
  const failed = results.filter(r => !r.pass).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  await browser.close(); process.exit(failed ? 1 : 0);
})().catch(e => { console.error('HARNESS ERROR', e); process.exit(2); });
