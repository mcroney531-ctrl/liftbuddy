// Phase 3 slice 3.2 E2E: the scheduling transactions in a real browser, through the app's own db.js and writer
// fence. There's no scheduling UI yet, so the page calls db.js directly. Synthetic data only (O16), mocked clock.
// Needs dist/ (node scripts/build.mjs); serves it itself.
// Run: node tests/e2e/phase3-schedule.cjs     (LB_BROWSER, LB_DEVICE, LB_DIST, LB_ONLY as text filter)
const http = require('http'), fs = require('fs'), path = require('path');
const target = require('./lib/target.cjs');
const DIST = path.resolve(process.env.LB_DIST || 'dist');
const BACKUP = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'schema2-backups.json'), 'utf8')).cycle; // last settled day 2026-12-15
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };
const NAV = { waitUntil: 'domcontentloaded' };

async function site() {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
    const f = path.join(DIST, p); if (!f.startsWith(DIST) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); res.end(fs.readFileSync(f));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}/v2/`, stop: () => { server.closeAllConnections(); return new Promise(r => server.close(r)); } };
}
const ready = async page => { await page.waitForFunction(() => document.getElementById('saving')?.dataset.state === 'writer', null, { timeout: 15000 }); await page.locator('text=/v2 data on this device|No LiftBuddy data/').first().waitFor({ timeout: 8000 }); };
// f(db, arg, { sched, attempt }) runs in the page
const inApp = (page, f, arg) => page.evaluate(`(async arg => { const at = p => import(new URL(p, location.href).href), db = await at('js/db.js'), sched = await at('js/model/schedule.js');
  const attempt = async f => { try { await f(); return 'saved'; } catch (e) { return e.code || e.kind || String(e); } }; return (${f})(db, arg, { sched, attempt }); })(${JSON.stringify(arg ?? null)})`);
const stores = page => inApp(page, `async db => (await db.exportV2()).stores`);
const week = (page, from, to) => inApp(page, `async (db, [from, to], { sched }) => { const { data, today } = await db.loadSchedule(); return sched.project(data, today, from, to); }`, [from, to]);
const save = (page, name, args) => inApp(page, `async (db, [name, args]) => { const p = await db.previewSchedule(name, args); const s = await db.saveSchedule(name, args, p.ticket); return { p, s }; }`, [name, args]);
// Stores a workout as the logging slice will, one completed entry; `damage` makes it inconsistent. Written directly: there's no logging code yet.
const logWorkout = (page, date, damage) => inApp(page, `async (db, [date, damage]) => {
  const { sessionId } = await import(new URL('js/model/ids.js', location.href).href), { data } = await db.loadSchedule(), r = data.routines.find(x => x.v1Id === 'chest'), base = { updatedAt: 1, deleted: false };
  const sid = damage === 'wrong id' ? crypto.randomUUID() : await sessionId(date, r.id), tx = (await db.openV2()).transaction(['sessions', 'entries'], 'readwrite');
  tx.objectStore('sessions').put({ id: sid, date, routineId: r.id, routineSnapshot: { name: r.name, colorId: r.colorId, slots: r.slots }, ...base });
  tx.objectStore('entries').put({ id: crypto.randomUUID(), sessionId: sid, slotId: damage === 'slot' ? crypto.randomUUID() : r.slots[0].id, exerciseId: r.slots[0].exerciseIds[0], exerciseName: 'x', completedAt: 1, ...base });
  await new Promise(r => { tx.oncomplete = r; }); }`, [date, damage]);
const noon = d => new Date(`${d}T12:00:00`);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const tests = {
  async 'a missed workout: one record, then it waits; a repeated rollover from two tabs writes nothing more'({ page, open, at }) {
    await at(page, '2026-12-23'); // Mon 21 and Tue 22: nothing logged
    const [due, first, again] = await inApp(page, `async db => [(await db.loadSchedule()).due, await db.rolloverNow(), await db.rolloverNow()]`);
    const b = await open('2026-12-23'), before = await stores(page);
    const both = await Promise.all([inApp(page, `db => db.rolloverNow()`), inApp(b, `db => db.rolloverNow()`)]);
    const s = await stores(page), days = s.dayrecords.filter(d => d.date > '2026-12-15').sort((x, y) => (x.date < y.date ? -1 : 1));
    return [due && first && !again && !both[0] && !both[1] && same(before, s) && days.length === 7 && same(days.filter(d => d.source === 'sequence').slice(-2).map(d => d.outcome + (d.reason || '')), ['missed', 'nonerepeat-miss']) && days.filter(d => d.source === 'sequence' && d.outcome === 'missed').length === 1 && s.seqstate[0].lastRolloverDate === '2026-12-22', { days: days.map(d => [d.date.slice(5), d.outcome, d.reason].join(' ').trim()) }];
  },
  async 'two tabs roll over at the same moment: one writes, one finds nothing to do'({ page, open, at }) {
    const b = await open('2026-12-16'); await at(page, '2026-12-30'); await at(b, '2026-12-30');
    const wrote = await Promise.all([page, b].map(p => inApp(p, `db => db.rolloverNow()`))), s = await stores(page);
    return [wrote.filter(Boolean).length === 1 && s.seqstate[0].scheduleVersion === 2 && s.dayrecords.filter(d => d.date > '2026-12-15').length === 14, { wrote }];
  },
  async 'Move saves both days, survives a reload, and nothing else moves; Undo puts it back'({ page }) {
    const range = ['2026-12-16', '2027-01-12'], a = await week(page, ...range);
    const { p, s } = await save(page, 'move', { from: '2026-12-21', to: '2026-12-24' });
    await page.reload(NAV); await ready(page); const b = await week(page, ...range);
    const moved = b.filter((d, i) => !same(d, a[i])).map(d => d.date), swapped = b[8].value === a[5].value && b[5].value === a[8].value;
    await save(page, 'undo', { actionId: s.actionId }); const c = await week(page, ...range);
    return [same(moved, ['2026-12-21', '2026-12-24']) && swapped && same(p.after, b.slice(0, 14)) && !p.needsPreview && same(a, c), { moved }];
  },
  async 'Shift: the preview writes nothing and equals the saved result'({ page }) {
    const before = await stores(page), p = await inApp(page, `db => db.previewSchedule('shift', { date: '2026-12-17' })`), quiet = same(before, await stores(page));
    const { s } = await save(page, 'shift', { date: '2026-12-17' }), b = await week(page, '2026-12-16', '2026-12-29');
    return [quiet && p.needsPreview && same(p.after, b) && same(p.after, s.after) && !same(p.after, p.before), { changed: p.changedDates.length }];
  },
  async 'an edited rotation: preview equals the saved result, after a reload'({ page }) {
    const plan = (await stores(page)).sequences[0], rows = plan.steps.map((step, from) => ({ from, step })).reverse();
    const { p } = await save(page, 'editPlan', { sequenceId: plan.id, rows }); await page.reload(NAV); await ready(page);
    const s = await stores(page); return [same(await week(page, '2026-12-16', '2026-12-29'), p.after) && s.seqstate[0].rev === 2 && same(s.sequences[0].steps, rows.map(r => r.step)), { rev: s.seqstate[0].rev }];
  },
  async 'a plan set to start tomorrow starts at midnight, in an app left open'({ page, at }) {
    const id = (await stores(page)).sequences[0].id;
    await save(page, 'activate', { sequenceId: id, row: 0, effectiveDate: '2026-12-17' });
    const seen = await week(page, '2026-12-17', '2026-12-23'); await at(page, '2026-12-17');
    const open = await week(page, '2026-12-17', '2026-12-23'); await inApp(page, `db => db.rolloverNow()`);
    const s = (await stores(page)).seqstate[0]; return [same(seen, open) && same(open, await week(page, '2026-12-17', '2026-12-23')) && s.pendingActivation === null && s.rev === 2, { s }];
  },
  async 'RS3g: a preview from before another tab\'s change, or before midnight, can\'t be saved'({ page, open, at }) {
    const b = await open('2026-12-16'), args = { date: '2026-12-22' };
    const tk = await inApp(page, `async (db, args) => (await db.previewSchedule('clear', args)).ticket`, args);
    await save(b, 'clear', { date: '2026-12-25' }); const before = await stores(page);
    const attempt = t => inApp(page, `(db, [args, t], { attempt }) => attempt(() => db.saveSchedule('clear', args, t))`, [args, t]);
    const other = await attempt(tk), fresh = await inApp(page, `async (db, args) => (await db.previewSchedule('clear', args)).ticket`, args);
    await at(page, '2026-12-17'); const midnight = await attempt(fresh), quiet = same(before, await stores(page));
    await inApp(page, `db => db.rolloverNow()`); const rolled = await attempt({ ...fresh, today: '2026-12-17' });
    return [other === 'stale' && midnight === 'stale' && rolled === 'stale' && quiet, { other, midnight, rolled }];
  },
  async 'PR8: a carried miss survives two edits and a restore on another device; a made-up one is refused'({ page, open, at }) {
    await at(page, '2026-12-22'); await inApp(page, `db => db.rolloverNow()`);
    for (let i = 0; i < 2; i++) { const p = (await stores(page)).sequences[0]; await save(page, 'editPlan', { sequenceId: p.id, rows: p.steps.map((step, from) => ({ from, step })).reverse() }); }
    const file = await inApp(page, `db => db.exportV2()`), other = await open('2026-12-22', 'empty');
    const fake = structuredClone(file); fake.stores.seqstate[0].carriedMisses = [{ n: 0, date: '2026-12-30' }];
    const refused = await inApp(other, `(db, b, { attempt }) => attempt(() => db.importV2(b))`, fake); await inApp(other, `(db, b) => db.importV2(b)`, file);
    const kept = same(file.stores, await stores(other)); await at(other, '2026-12-23'); await inApp(other, `db => db.rolloverNow()`);
    const s = await stores(other), last = s.dayrecords.find(d => d.date === '2026-12-22');
    return [refused === 'refused' && kept && same(file.stores.seqstate[0].carriedMisses.map(m => m.date), ['2026-12-21']) && last.reason === 'repeat-miss', { refused, carried: s.seqstate[0].carriedMisses, last: last.outcome }];
  },
  async 'PR8-S2: a workout logged in another tab after an activation preview makes the save stale'({ page, open }) {
    const id = (await stores(page)).sequences[0].id, args = { sequenceId: id, row: 0 };
    const p = await inApp(page, `(db, args) => db.previewSchedule('activate', args)`, args);
    const b = await open('2026-12-16'); await logWorkout(b, '2026-12-16'); const before = await stores(page);
    const r = await inApp(page, `(db, [args, t], { attempt }) => attempt(() => db.saveSchedule('activate', args, t))`, [args, p.ticket]), quiet = same(before, await stores(page));
    const next = await save(page, 'activate', args), s = (await stores(page)).seqstate[0]; // the rebuilt preview says tomorrow, and that's what is saved
    return [p.ticket.defaultStart === '2026-12-16' && r === 'stale' && quiet && next.p.ticket.defaultStart === '2026-12-17' && s.pendingActivation.effectiveDate === '2026-12-17', { r, before: p.ticket, after: next.p.ticket }];
  },
  async 'PR8-S4: an entry in a slot its session doesn\'t have, or a session under the wrong id, stops the rollover; nothing changes'({ page, open, at }) {
    const out = {};
    for (const kind of ['slot', 'wrong id', 'none']) {
      const p = kind === 'slot' ? page : await open('2026-12-16', true); await at(p, '2026-12-18');
      await logWorkout(p, '2026-12-18', kind); await at(p, '2026-12-19'); const before = await stores(p);
      const r = await inApp(p, `(db, _, { attempt }) => attempt(() => db.rolloverNow())`), after = await stores(p);
      out[kind] = [r, same(before, after), after.seqstate[0].pointer - before.seqstate[0].pointer, after.dayrecords.length - before.dayrecords.length, same([before.sessions, before.entries, before.drafts], [after.sessions, after.entries, after.drafts])];
    }
    return [same(out.slot, ['damaged', true, 0, 0, true]) && same(out['wrong id'], ['damaged', true, 0, 0, true]) && out.none[0] === 'saved' && out.none[3] === 3 && out.none[4], out];
  },
  async 'a double tap saves once'({ page }) {
    const r = await inApp(page, `async (db, _, { attempt }) => { const args = { date: '2026-12-22' }, t = (await db.previewSchedule('clear', args)).ticket; return Promise.all([1, 2].map(() => attempt(() => db.saveSchedule('clear', args, t)))); }`);
    return [same(r, ['saved', 'stale']), { r }];
  },
  async 'a failure in the middle of a save leaves everything as it was; so does a tab that may not write'({ page, at }) {
    const before = await stores(page), r = await inApp(page, `async (db, _, { attempt }) => {
      const t = (await db.previewSchedule('move', { from: '2026-12-21', to: '2026-12-24' })).ticket, put = IDBObjectStore.prototype.put; let n = 0;
      IDBObjectStore.prototype.put = function (...a) { if (++n === 3) throw new Error('injected'); return put.apply(this, a); };
      const failed = await attempt(() => db.saveSchedule('move', { from: '2026-12-21', to: '2026-12-24' }, t)); IDBObjectStore.prototype.put = put;
      db.setFence({ isWriter: () => false }); const blocked = await attempt(() => db.saveSchedule('clear', { date: '2026-12-24' }, t)); return { failed, blocked, puts: n }; }`);
    await at(page, '2026-12-18'); const roll = await inApp(page, `(db, _, { attempt }) => attempt(() => db.rolloverNow())`);
    return [r.failed !== 'saved' && r.puts === 3 && r.blocked === 'not-writer' && roll === 'not-writer' && same(before, await stores(page)), { ...r, roll }];
  },
  async 'a damaged schedule is refused, never written over'({ page, at }) {
    await inApp(page, `async db => { const d = await db.openV2(), tx = d.transaction('seqstate', 'readwrite'), s = tx.objectStore('seqstate'); await new Promise(r => { s.getAll().onsuccess = e => { s.put({ ...e.target.result[0], sequenceId: '00000000-0000-4000-8000-000000000009' }); }; tx.oncomplete = r; }); }`);
    await at(page, '2026-12-20'); const before = await stores(page), r = await inApp(page, `(db, _, { attempt }) => Promise.all([attempt(() => db.rolloverNow()), attempt(() => db.previewSchedule('skip'))])`);
    return [same(r, ['damaged', 'damaged']) && same(before, await stores(page)), { r }];
  },
  async 'a logged workout is counted from the stored entries; the saved result restores as a backup'({ page, at }) {
    await inApp(page, `async (db, _, { sched }) => { const { data, today } = await db.loadSchedule(), ids = await import(new URL('js/model/ids.js', location.href).href);
      const day = sched.project(data, today, '2026-12-16', '2026-12-31').find(d => d.source === 'sequence' && d.value.length > 9), r = data.routines.find(x => x.id === day.value), base = { updatedAt: 1, deleted: false }, sid = await ids.sessionId(day.date, r.id);
      const tx = (await db.openV2()).transaction(['sessions', 'entries'], 'readwrite');
      tx.objectStore('sessions').put({ id: sid, date: day.date, routineId: r.id, routineSnapshot: { name: r.name, colorId: r.colorId, slots: r.slots }, ...base });
      tx.objectStore('entries').put({ id: crypto.randomUUID(), sessionId: sid, slotId: r.slots[0].id, exerciseId: r.slots[0].exerciseIds[0], exerciseName: 'x', completedAt: 1, ...base });
      await new Promise(r => { tx.oncomplete = r; }); }`);
    await at(page, '2027-01-02'); await inApp(page, `db => db.rolloverNow()`); const s = await stores(page), done = s.dayrecords.filter(d => d.outcome === 'partial');
    const { validateV2Backup } = await import('../../v2/js/migrate/backup-file.js'), problems = validateV2Backup({ format: 'liftbuddy-v2-backup', formatVersion: 1, exportedAt: new Date().toISOString(), stores: s });
    return [done.length === 1 && s.sessions.length === 1 && s.entries.length === 1 && !problems.length, { done: done.map(d => d.date), problems }];
  },
};

(async () => {
  console.log(`Browser: ${target.label}`);
  const browser = await target.launch(), results = [];
  const run = async ([name, f]) => {
    const s = await site(), ctxs = [], errors = [];
    const context = async () => { const c = await browser.newContext(target.contextOptions({ serviceWorkers: 'block' })); ctxs.push(c); c.on('page', p => p.on('pageerror', e => errors.push(e.message))); return c; };
    const ctx = await context();
    const at = (page, date) => page.clock.setFixedTime(noon(date));
    const enter = async (c, date) => { const page = await c.newPage(); await at(page, date); await page.goto(s.url, NAV); await ready(page); return page; };
    const restored = async (c, date) => { const page = await enter(c, date); await inApp(page, `(db, b) => db.importV2(b)`, BACKUP); await page.reload(NAV); await ready(page); return page; };
    const open = async (date, fresh) => (!fresh ? enter(ctx, date) : fresh === 'empty' ? enter(await context(), date) : restored(await context(), date)); // fresh = its own storage
    let pass = false, detail;
    try {
      const page = await restored(ctx, '2026-12-16');
      [pass, detail] = await f({ page, open, at }); if (errors.length) { pass = false; detail = { ...detail, errors }; }
    } catch (e) { detail = String(e.message || e).slice(0, 600); }
    results.push(!!pass); console.log((pass ? 'PASS ' : 'FAIL ') + name + ' :: ' + JSON.stringify(detail));
    for (const c of ctxs) await c.close().catch(() => {}); await s.stop();
  };
  const queue = Object.entries(tests).filter(([n]) => !process.env.LB_ONLY || n.includes(process.env.LB_ONLY));
  await Promise.all(Array.from({ length: 3 }, async () => { while (queue.length) await run(queue.shift()); })); // independent: own server, own storage
  const failed = results.filter(p => !p).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  await browser.close(); process.exit(failed || !results.length ? 1 : 0);
})().catch(e => { console.error('HARNESS ERROR', e); process.exit(2); });
