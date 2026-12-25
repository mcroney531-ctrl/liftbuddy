// Phase 3 slice 3.3 E2E: the logging transactions in a real browser, through the app's own db.js and writer fence.
// There's no logging UI yet, so the page calls db.js directly. Synthetic data only (O16), mocked clock.
// Needs dist/ (node scripts/build.mjs); serves it itself.
// Run: node tests/e2e/phase3-logging.cjs     (LB_BROWSER, LB_DEVICE, LB_DIST, LB_ONLY as text filter)
const { BACKUP, NAV, ready, inApp, stores, same, runAll } = require('./lib/app.cjs');
const T = '2026-12-16', R = BACKUP.stores.routines.find(r => r.slots.some(s => s.exerciseIds.length > 1) && r.slots.length > 1), OTHER = BACKUP.stores.routines.find(r => r.id !== R.id);
const A = R.slots.find(s => s.exerciseIds.length > 1), B = R.slots.find(s => s !== A), [x1, x2] = A.exerciseIds, at = { date: T, routineId: R.id };
const tap = (weight, o) => ({ ...at, slotId: A.id, exerciseId: x1, weight, ...o });
// ✓ goes out with the draft this page shows now, unless the test gives an older one as `seen`
const call = (page, name, args) => inApp(page, `async (db, [name, args]) => { try { if (name === 'completeSlot' && args.seen === undefined) args.seen = (await db.loadDay(args.date, args.routineId)).slots.find(s => s.id === args.slotId).seen; return { ok: true, ...(await db[name](args)) }; } catch (e) { return { code: e.code || e.kind || String(e) }; } }`, [name, args]);
const day = (page, date = T, routineId = R.id) => inApp(page, `(db, [d, r]) => db.loadDay(d, r)`, [date, routineId]);
const tick = (page, seconds) => page.clock.setFixedTime(new Date(new Date(`${T}T12:00:00`).getTime() + seconds * 1000)); // the clock is frozen otherwise
const slotA = v => v.slots.find(s => s.id === A.id), logged = s => s.entries.filter(e => !e.deleted);
// Makes the n-th write to `store` in this page fail, once
const failWrite = (page, store, n = 1) => page.evaluate(([store, n]) => { for (const m of ['put', 'add', 'delete']) { const f = IDBObjectStore.prototype[m]; IDBObjectStore.prototype[m] = function (...a) { if (this.name === store && n > 0 && --n === 0) throw new Error('injected'); return f.apply(this, a); }; } }, [store, n]);
const addAnother = async (page, weight, o) => { const { add } = await call(page, 'startAdd', tap(undefined, o)); return { add, ...(await call(page, 'completeSlot', tap(weight, { ...o, add }))) }; };
// Lets `other` get in between the two steps of ✓ in `page`: the first one is held open until the other tab's write is queued behind it.
async function between(page, args, other, name, otherArgs) {
  await page.evaluate(() => { const put = IDBObjectStore.prototype.put; window.held = false; window.go = false;
    IDBObjectStore.prototype.put = function (...a) { const r = put.apply(this, a); if (this.name === 'drafts' && !window.held) { window.held = true; const wait = () => { if (!window.go) this.get('x').onsuccess = wait; }; wait(); } return r; }; });
  await other.evaluate(() => { const t = IDBDatabase.prototype.transaction; window.queued = false; IDBDatabase.prototype.transaction = function (...a) { const r = t.apply(this, a); if (a[1] === 'readwrite') window.queued = true; return r; }; });
  const first = call(page, 'completeSlot', args); await page.waitForFunction(() => window.held); const second = call(other, name, otherArgs); await other.waitForFunction(() => window.queued);
  await page.evaluate(() => { window.go = true; }); return Promise.all([first, second]);
}
// Changes stored records directly, as no part of the app would
const tamper = (page, store, f) => inApp(page, `async (db, store) => { const tx = (await db.openV2()).transaction(store, 'readwrite'), s = tx.objectStore(store); s.getAll().onsuccess = e => { for (const r of e.target.result) s.put((${f})(r)); }; await new Promise(r => { tx.oncomplete = r; }); }`, store);

const tests = {
  async 'opening days writes nothing; ✓ saves the session, the entry and the draft together; it survives a reload'({ page }) {
    const before = await stores(page), v = await day(page); await day(page, '2026-12-10'); await day(page, T, OTHER.id); const quiet = same(before, await stores(page));
    const r = await call(page, 'completeSlot', tap(140)); await page.reload(NAV); await ready(page);
    const s = await stores(page), after = await day(page), a = slotA(after);
    return [quiet && v.status === 'planned' && r.ok && s.sessions.length === 1 && logged(s).length === 1 && s.drafts.length === 0 && a.covered && a.entries[0].id === r.entry.id && a.entries[0].weight === 140 && after.status !== 'planned'
      && !('targetSets' in s.sessions[0].routineSnapshot.slots[0]) && a.alternatives[0].last.weight === 140 && after.progress.done === (A.required ? 1 : 0), { status: after.status, progress: after.progress }];
  },
  async 'rapid taps, from one tab and from two, save one entry and one session'({ page, open }) {
    const b = await open(T), many = await inApp(page, `(db, a) => Promise.all([1, 2, 3, 4].map(() => db.completeSlot(a).then(r => r.entry.id, e => e.code)))`, tap(140, { seen: null }));
    const two = await Promise.all([page, b].map(p => call(p, 'completeSlot', { ...at, slotId: B.id, exerciseId: B.exerciseIds[0], weight: 50 }))), s = await stores(page), e = logged(s);
    const honest = two.every(r => r.code === 'covered' || (r.ok && e.some(x => x.id === r.entry.id)));
    return [new Set(many).size === 1 && e.length === 2 && s.entries.length === 2 && s.sessions.length === 1 && s.drafts.length === 0 && honest && two.some(r => r.ok), { many: new Set(many).size, two: two.map(r => r.code || 'saved') }];
  },
  async 'a failed save leaves nothing half-written, keeps the draft, and the retry after a reload is the same entry'({ page }) {
    const out = [];
    for (const [i, store] of ['sessions', 'entries', 'drafts'].entries()) { // the draft write fails in the second step, where it would be removed
      await page.reload(NAV); await ready(page); await inApp(page, `(db, a) => db.saveDraft(a)`, tap(150 + i)); await failWrite(page, store, store === 'drafts' ? 2 : 1);
      const r = await call(page, 'completeSlot', tap(150 + i)), s = await stores(page), d = s.drafts[0] && s.drafts[0].slots[A.id];
      out.push([r.code, s.sessions.length, s.entries.length, d && d.weight, !!(d && d.pendingEntryId)]);
    }
    await page.reload(NAV); await ready(page); const id = (await stores(page)).drafts[0].slots[A.id].pendingEntryId, shown = slotA(await day(page)).current;
    const r = await call(page, 'completeSlot', tap(shown.weight)), s = await stores(page);
    return [out.every(([c, ss, en, w, p], i) => /injected/.test(c) && ss === 0 && en === 0 && w === 150 + i && p) && shown.unsaved && r.ok && r.entry.id === id && s.entries.length === 1 && s.drafts.length === 0, { out }];
  },
  async 'if the first step fails, the owner\'s draft is as it was; a tab that can\'t write says so'({ page }) {
    await inApp(page, `(db, a) => db.saveDraft(a)`, tap(95)); const before = await stores(page); await failWrite(page, 'drafts');
    const r = await call(page, 'completeSlot', tap(100)), kept = same(before, await stores(page)); await inApp(page, `db => db.setFence({ isWriter: () => false })`);
    const w = [await call(page, 'completeSlot', tap(100)), await call(page, 'saveDraft', tap(100))].map(x => x.code), v = await day(page);
    return [/injected/.test(r.code) && kept && same(w, ['not-writer', 'not-writer']) && slotA(v).current.weight === 95 && same(before, await stores(page)), { r, w }];
  },
  async 'a tab that\'s behind can\'t complete, correct, undo or type over what another tab saved'({ page, open }) {
    const b = await open(T), { entry } = await call(page, 'completeSlot', tap(140)), got = [await call(b, 'completeSlot', tap(135)), await call(b, 'saveDraft', tap(130))];
    const fixed = await call(page, 'correctEntry', { ...at, seen: entry, weight: 145 }), before = await stores(page);
    got.push(await call(b, 'correctEntry', { ...at, seen: entry, weight: 100 }), await call(b, 'undoEntry', { ...at, seen: entry }));
    return [same(got.map(g => g.code), ['covered', 'covered', 'stale', 'stale']) && fixed.entry.weight === 145 && same(before, await stores(page)), { got: got.map(g => g.code) }];
  },
  async 'Correct to another exercise and Add another are atomic; undo puts the values back in the draft'({ page }) {
    const { entry } = await call(page, 'completeSlot', tap(140)); await tick(page, 60); await addAnother(page, 60, { exerciseId: x2 }); await tick(page, 120); const before = await stores(page);
    await failWrite(page, 'entries', 2); const failed = await call(page, 'correctEntry', { ...at, seen: entry, exerciseId: x2, weight: 70 }), kept = same(before, await stores(page));
    const c = await call(page, 'correctEntry', { ...at, seen: entry, exerciseId: x2, weight: 70 }), v = slotA(await day(page)), s = await stores(page);
    await call(page, 'undoEntry', { ...at, seen: v.entries[0] }); const still = slotA(await day(page)); await call(page, 'undoEntry', { ...at, seen: still.entries[0] }); const open = slotA(await day(page));
    return [/injected/.test(failed.code) && kept && c.entry.correctedFrom === entry.id && c.entry.completedAt === entry.completedAt && same(v.entries.map(e => e.weight), [70, 60]) && s.entries.length === 3 && v.alternatives[1].last.weight === 60
      && still.entries.length === 1 && still.current === null && !open.covered && open.current.weight === 60 && open.current.exerciseId === x2, { v: v.entries.map(e => e.weight) }];
  },
  async 'PR9-L1: another tab types a newer weight, or cancels, before ✓ is saved: nothing is logged and the newer draft stays'({ page, open }) {
    const b = await open(T), out = [];
    const typed = await between(page, tap(100, { seen: null }), b, 'saveDraft', tap(120)); let s = await stores(page); out.push([typed[0].code, typed[1].ok, s.entries.length, s.sessions.length, s.drafts[0].slots[A.id].weight]);
    const gone = await between(page, tap(100, { seen: s.drafts[0].slots[A.id] }), b, 'dropDraft', { ...at, slotId: A.id }); s = await stores(page); out.push([gone[0].code, gone[1].ok, s.entries.length, s.sessions.length, s.drafts.length]);
    const both = await between(page, tap(100, { seen: null }), b, 'completeSlot', tap(120, { seen: null })); s = await stores(page); out.push([both[0].ok, both[1].code, s.entries.length, s.entries[0].weight, s.drafts.length]);
    return [same(out, [['stale', true, 0, 0, 120], ['stale', true, 0, 0, 0], [true, 'stale', 1, 100, 0]]), { out }];
  },
  async 'PR9 round 2: ✓ on a screen that\'s behind doesn\'t replace the weight another tab typed'({ page, open }) {
    const b = await open(T), shown = slotA(await day(page)).seen, typed = await call(b, 'saveDraft', tap(120)), before = await stores(page), r = await call(page, 'completeSlot', tap(100, { seen: shown })), quiet = same(before, await stores(page));
    const now = slotA(await day(page)), ok = await call(page, 'completeSlot', tap(now.current.weight, { seen: now.seen })), s = await stores(page);
    return [shown === null && r.code === 'stale' && quiet && same(now.seen, typed.seen) && ok.ok && s.entries.length === 1 && s.entries[0].weight === 120, { r }];
  },
  async 'PR9 round 2: entries whose session is gone are kept, never adopted; other workouts go on'({ page }) {
    await call(page, 'completeSlot', tap(200)); await inApp(page, `async db => { const tx = (await db.openV2()).transaction('sessions', 'readwrite'); tx.objectStore('sessions').clear(); await new Promise(r => { tx.oncomplete = r; }); }`); const before = await stores(page);
    const next = { ...at, slotId: B.id, exerciseId: B.exerciseIds[0], weight: 5, seen: null }, r = [await call(page, 'completeSlot', next), await call(page, 'completeSlot', { ...next, weight: 72.125 }), await call(page, 'saveDraft', next), await inApp(page, `(db, [d, r], { attempt }) => attempt(() => db.loadDay(d, r))`, [T, R.id])].map(x => x.code || x), quiet = same(before, await stores(page));
    const other = await call(page, 'completeSlot', { ...tap(100), date: '2026-12-15' }), s = await stores(page); return [r.every(c => c === 'damaged') && quiet && before.entries.length === 1 && other.ok && s.sessions.length === 1 && s.entries.length === 2, { r }];
  },
  async 'PR9-L2: a second tab repeating an addition after it was saved adds nothing; an intentional identical one is saved'({ page, open }) {
    await call(page, 'completeSlot', tap(140)); const { add } = await call(page, 'startAdd', tap()), b = await open(T), seen = slotA(await day(b)).current, args = tap(140, { add });
    const a = await call(page, 'completeSlot', args), late = await call(b, 'completeSlot', { ...args, add: seen.action }), n = (await stores(page)).entries.length; await b.reload(NAV); await ready(b);
    const later = await call(b, 'completeSlot', args), key = await call(b, 'saveDraft', tap(145, { add })), quiet = (await stores(page)).drafts.length, again = await addAnother(page, 140), stale = await call(b, 'completeSlot', args), s = await stores(page);
    return [seen.action === add && a.entry.id === add && late.ok && late.entry.id === add && n === 2 && later.entry.id === add && key.code === 'stale' && quiet === 0 && again.ok && again.add !== add && stale.entry.id === add && s.entries.length === 3 && s.entries.every(e => e.weight === 140), { n, total: s.entries.length }];
  },
  async 'PR9-L2: an addition that failed to save is the same one after a reload; cancelled, it can\'t come back'({ page }) {
    await call(page, 'completeSlot', tap(140)); const { add } = await call(page, 'startAdd', tap()); await failWrite(page, 'entries'); const failed = await call(page, 'completeSlot', tap(60, { add }));
    await page.reload(NAV); await ready(page); const c = slotA(await day(page)).current, ok = await call(page, 'completeSlot', tap(c.weight, { add: c.action })), next = await call(page, 'startAdd', tap()); await call(page, 'dropDraft', { ...at, slotId: A.id, add: next.add });
    const dead = await call(page, 'completeSlot', tap(60, { add: next.add })), s = await stores(page); return [/injected/.test(failed.code) && c.action === add && c.weight === 60 && ok.entry.id === add && dead.code === 'stale' && s.entries.length === 2 && s.drafts.length === 0, { dead: dead.code }];
  },
  async 'PR9-L3: damaged history is left out and reported, never changed, and today can still be logged'({ page }) {
    const old = d => ({ ...tap(), date: d }); await call(page, 'completeSlot', { ...old('2026-12-08'), weight: 100 }); await call(page, 'completeSlot', { ...old('2026-12-10'), exerciseId: x2, weight: 300 });
    await tamper(page, 'entries', `e => (e.weight === 300 ? { ...e, exerciseId: '${B.exerciseIds.find(x => !A.exerciseIds.includes(x))}' } : e)`); const before = await stores(page), v = await day(page), quiet = same(before, await stores(page));
    const b = v.slots.find(s => s.id === B.id), r = await call(page, 'completeSlot', tap(105)), file = await inApp(page, `db => db.exportV2()`), problems = (await import('../../v2/js/migrate/backup-file.js')).validateV2Backup(file);
    return [slotA(v).current.exerciseId === x1 && slotA(v).current.weight === 100 && b.alternatives.every(a => !a.last || a.last.weight !== 300) && v.skipped.length === 1 && v.skipped[0].store === 'entries' && quiet && r.ok && problems.some(p => /wasn't a choice/.test(p)), { skipped: v.skipped.map(x => x.why) }];
  },
  async 'drafts survive a reload, never count as history, and go when they no longer fit or get old'({ page, at: clock }) {
    await call(page, 'saveDraft', tap(77.5, { exerciseId: x2 })); await call(page, 'saveDraft', { ...at, routineId: OTHER.id, slotId: OTHER.slots[0].id, exerciseId: OTHER.slots[0].exerciseIds[0], weight: 5 });
    await page.reload(NAV); await ready(page); const a = slotA(await day(page)), s = await stores(page), next = slotA(await day(page, '2026-12-15'));
    await tamper(page, 'routines', `r => ({ ...r, slots: r.slots.map(s => s.id === '${A.id}' ? { ...s, exerciseIds: ['${x1}'] } : s) })`); const v = slotA(await day(page)), left = (await stores(page)).drafts.map(d => d.routineId);
    await clock(page, '2026-12-30'); await inApp(page, `db => db.pruneDrafts()`); const kept = (await stores(page)).drafts.length; await clock(page, '2026-12-31'); await inApp(page, `db => db.pruneDrafts()`);
    return [a.current.weight === 77.5 && a.current.exerciseId === x2 && s.sessions.length === 0 && next.current.exerciseId === x1 && v.current.exerciseId === x1 && same(left, [OTHER.id]) && kept === 1 && (await stores(page)).drafts.length === 0, { left: left.length, kept }];
  },
  async 'damaged records of a workout refuse it and stay as they are; an unreadable draft is copied aside'({ page }) {
    await call(page, 'completeSlot', tap(140)); await tamper(page, 'entries', `e => ({ ...e, slotId: crypto.randomUUID() })`); const before = await stores(page);
    const other = { ...at, slotId: B.id, exerciseId: B.exerciseIds[0], weight: 5 }, r = [await call(page, 'completeSlot', other), await call(page, 'finishSession', { ...at, finished: true })].map(x => x.code), kept = same(before, await stores(page));
    const o = { date: T, routineId: OTHER.id }, first = OTHER.slots[0]; await inApp(page, `async (db, d) => { const tx = (await db.openV2()).transaction('drafts', 'readwrite'); tx.objectStore('drafts').put(d); await new Promise(r => { tx.oncomplete = r; }); }`, { id: `${T}:${OTHER.id}`, ...o, slots: 'x', updatedAt: 1 });
    const ok = await call(page, 'completeSlot', { ...o, slotId: first.id, exerciseId: first.exerciseIds[0], weight: 20, seen: null }), aside = await inApp(page, `(db, id) => db.get('quarantine', id)`, `drafts:${T}:${OTHER.id}`);
    return [same(r, ['damaged', 'damaged']) && kept && ok.ok && aside.record.slots === 'x' && (await stores(page)).drafts.length === 0, { r }];
  },
  async 'a logged workout counts for the schedule; a backup with it restores on another device, memory included'({ page, open, at: clock }) {
    const plan = await inApp(page, `async (db, _, { sched }) => { const { data, today } = await db.loadSchedule(); return sched.project(data, today, '2026-12-16', '2026-12-31').find(d => d.source === 'sequence' && d.value.length > 9 && data.routines.find(r => r.id === d.value).slots.length > 1); }`);
    const r = BACKUP.stores.routines.find(x => x.id === plan.value), o = { date: plan.date, routineId: r.id }; await clock(page, plan.date);
    await call(page, 'completeSlot', { ...o, slotId: r.slots[0].id, exerciseId: r.slots[0].exerciseIds[0], sets: [{ weight: 40 }, { weight: 45 }] }); await call(page, 'saveDraft', { ...o, slotId: r.slots[1].id, exerciseId: r.slots[1].exerciseIds[0], weight: 12.5 }); await call(page, 'finishSession', { ...o, finished: true });
    const next = '2027-01-02', file = await inApp(page, `db => db.exportV2()`), b = await open(plan.date, 'empty'); await inApp(b, `(db, f) => db.importV2(f)`, file);
    const equal = same(await stores(page), await stores(b)), v = await day(b, plan.date, r.id); await clock(b, next); await inApp(b, `db => db.rolloverNow()`); const rec = (await stores(b)).dayrecords.find(d => d.date === plan.date), later = await day(b, next, r.id);
    return [equal && v.status === 'finished' && v.slots[1].current.weight === 12.5 && rec.outcome === 'partial' && later.slots[0].current.weight === 45 && later.slots[0].alternatives[0].last.sets.length === 2, { rec: rec.outcome, status: v.status }];
  },
  async 'the choice for a "date unknown" weight is saved, can change, and is refused if it changed elsewhere'({ page }) {
    const w = { id: '7f3b8f0e-0000-4000-8000-000000000001', exerciseId: x1, weight: 222, raw: '222', sourceKey: 'k', sourceKind: 'lastsession', origin: 'rollback', certainty: 'uncertain', observedAt: null, observedDate: null, window: { after: 1, before: 2 }, selectedForCarryover: false, importedAt: 1, updatedAt: 1, deleted: false };
    await call(page, 'completeSlot', tap(140)); const put = `async (db, w) => { const tx = (await db.openV2()).transaction('importedWeights', 'readwrite'); tx.objectStore('importedWeights').put(w); await new Promise(r => { tx.oncomplete = r; }); }`; await inApp(page, put, w);
    const read = async () => slotA(await day(page)).alternatives[0].last, pick = c => inApp(page, `async (db, [id, c, old], { attempt }) => { const now = await db.get('importedWeights', id); return attempt(() => db.resolveWeight(old || now, c)); }`, c);
    await tick(page, 60); const a = await read(); await pick([w.id, 'use']); const b = await read(), stale = await pick([w.id, 'keep', w]); await pick([w.id, 'keep']); const c = await read();
    return [a.weight === 140 && b.weight === 222 && b.date === null && b.chosenOn === T && stale === 'stale' && c.weight === 140, { b, stale }];
  },
};

runAll(tests);
