// IndexedDB layer for v2 (TECHNICAL_ARCHITECTURE §3, §8, §9).
// - liftbuddy-v2 is the only database v2 ever writes.
// - liftbuddy-db (v1) is read-only: never written, never created, never version-bumped.
// - every write goes through the writer fence (fence.js): a tab that isn't a writer is refused, visibly.
// - "missing" (undefined) and "failed" (DbError thrown) are never the same thing.
import { validateRecord } from './model/validate.js';
import { RECORD_STORES, SCHEMA, validateDataset, validateMeta, expectedCounts, sessionIdProblems } from './model/dataset.js';
import { upgradeToV3 } from './model/upgrade.js';
import { uuidv4, isUuid, SEQSTATE_ID } from './model/ids.js';
import { act, rollover, rolloverDue, scheduleProblems, loggingProblems, ticket } from './model/schedule.js';
import * as logging from './model/session.js';
import { resolveUncertain } from './model/carryover.js';
import { weekView, weekFrom } from './model/week.js';
import { addDays, toKey } from './model/dates.js';
import { prepareV2Backup, validateV1Snapshot, validateBackupsStore, checkJournal, V1_SNAPSHOT_ID } from './migrate/backup-file.js';
export { parseV1Backup, parseV2Backup } from './migrate/backup-file.js';
export { RECORD_STORES };

export const V2_DB = 'liftbuddy-v2';
export const V1_DB = 'liftbuddy-db';
const V2_VERSION = 2; // 1 = schema 2 (Phase 2), 2 = schema 3

// drafts: device-local, never synced (O19). quarantine: invalid records, copied aside.
// backups: raw v1 snapshot taken at migration. import_v1: scratch copy of an imported v1 backup (R5).
const OTHER_STORES = ['drafts', 'quarantine', 'backups', 'import_v1'];

export class DbError extends Error {
  constructor(kind, message, cause) { super(message); this.name = 'DbError'; this.kind = kind; this.cause = cause; }
}
const req2p = (r, kind) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(new DbError(kind, String(r.error && r.error.message || r.error), r.error)); });
const txDone = tx => new Promise((res, rej) => {
  tx.oncomplete = () => res();
  tx.onerror = () => rej(new DbError('write', String(tx.error && tx.error.message || tx.error), tx.error));
  tx.onabort = () => rej(new DbError('write', 'transaction aborted' + (tx.error ? ': ' + tx.error.message : ''), tx.error));
});

/* ---------------- the writer fence ---------------- */

let fence = null;
export function setFence(f) { fence = f; }
const canWrite = () => !!fence && fence.isWriter();
const notWriter = () => new DbError('not-writer', 'This tab can\'t save right now, so nothing was written. LiftBuddy may have been updated or be open in another tab: reload this page.');
// The only way to open a read-write transaction. The flag is checked in the same step that opens it, and the
// fence keeps this tab's lock until the transaction has finished.
function writeTx(db, names) {
  if (!canWrite()) throw notWriter();
  const tx = db.transaction(names, 'readwrite'), done = txDone(tx);
  fence.track(done);
  return { tx, done };
}

// One transaction, driven by callbacks so it never goes idle (and never auto-commits) between reading and writing.
// `start(tx, all)`: all(requests, next) calls next(results). Anything thrown aborts it: nothing is written.
async function atomic(write, names, start) {
  const db = await openV2();
  const { tx, done } = write ? writeTx(db, names) : (t => ({ tx: t, done: txDone(t) }))(db.transaction(names));
  let why = null;
  const step = f => (...a) => { try { f(...a); } catch (e) { why ||= e; try { tx.abort(); } catch {} } };
  const all = (reqs, next) => { const got = []; let left = reqs.length; if (!left) return next(got); reqs.forEach((r, i) => { r.onsuccess = step(() => { got[i] = r.result; if (--left === 0) next(got); }); }); };
  step(start)(tx, all);
  try { await done; } catch (e) { throw why || e; }
}

/* ---------------- opening, creating and upgrading ---------------- */

const DATA_STORES = [...RECORD_STORES, 'drafts', 'backups'];

// Opens a database only if it exists, at whatever version it has; null if it doesn't. Never creates one.
async function openExisting(name, what) {
  if (indexedDB.databases) {
    const list = await indexedDB.databases();
    if (!list.some(d => d.name === name)) return null;
  }
  return new Promise((res, rej) => {
    const r = indexedDB.open(name);
    let created = false;
    r.onupgradeneeded = () => { created = true; r.transaction.abort(); };
    r.onsuccess = () => res(r.result);
    r.onerror = e => { if (created) { e.preventDefault(); res(null); } else rej(new DbError('open', `Could not open the ${what} database: ` + (r.error && r.error.message), r.error)); };
  });
}

function createStores(db) {
  for (const s of RECORD_STORES) {
    const st = db.createObjectStore(s, { keyPath: 'id' });
    if (s === 'entries') { st.createIndex('by_exercise', 'exerciseId'); st.createIndex('by_session', 'sessionId'); }
    if (s === 'sessions') st.createIndex('by_date', 'date');
    if (s === 'overrides' || s === 'dayrecords') st.createIndex('by_date', 'date', { unique: true });
  }
  for (const s of OTHER_STORES) db.createObjectStore(s, { keyPath: 'id' });
  db.createObjectStore('meta'); // out-of-line keys: 'meta' (the dataset) and 'device' (this device only, never in backups)
}

// The schema 2 → 3 plan for what these stores hold: null = no data, so only the version changes.
function planUpgrade(stores) {
  const held = DATA_STORES.filter(n => stores[n].length);
  if (stores.meta === undefined) {
    if (held.length) throw new DbError('upgrade', `The database holds records (${held.join(', ')}) but no migration record, so it can't be updated`);
    return null;
  }
  const evidence = validateBackupsStore(stores.backups, stores.meta);
  const up = evidence.length ? { problems: evidence } : upgradeToV3(stores);
  if (up.problems.length) throw new DbError('upgrade', 'This device\'s data didn\'t pass its checks:\n' + up.problems.slice(0, 10).join('\n') + '\n');
  return up;
}
// Reads every store in `tx` with plain callbacks, so a versionchange transaction never goes idle in between.
function readStores(tx, done, failed) {
  const out = {}; let left = DATA_STORES.length + 1;
  const got = (n, r) => { r.onsuccess = () => { out[n] = r.result; if (--left === 0) done(out); }; r.onerror = () => failed(r.error); };
  for (const n of DATA_STORES) got(n, tx.objectStore(n).getAll());
  got('meta', tx.objectStore('meta').get('meta'));
}

let onBlocked = () => {};
/** Called while another tab holds an older version of the database open. The open continues when it closes. */
export function setOnBlocked(f) { onBlocked = f; }
/** What the last upgrade in this tab found: { unmatchedWeights, unmappedKeys }, or null. */
export let lastUpgrade = null;

let v2 = null, opening = null;
export function openV2() {
  if (v2) return Promise.resolve(v2);
  return opening ||= openOrUpgrade().finally(() => { opening = null; });
}
async function openOrUpgrade() {
  for (let tries = 0; ; tries++) {
    const existing = await openExisting(V2_DB, 'v2');
    const version = existing ? existing.version : 0;
    if (version > V2_VERSION) { existing.close(); throw new DbError('unsupported', 'This device\'s data was saved by a newer version of LiftBuddy. Reload to update'); }
    if (version === V2_VERSION) return keep(existing);
    if (!canWrite()) { if (existing) existing.close(); throw notWriter(); }
    // Preflight (SCHEDULING_SPEC §10): read-only. Any problem stops here, with nothing written.
    let plan = null, device = null;
    if (existing) {
      try {
        const stores = await new Promise((res, rej) => readStores(existing.transaction([...DATA_STORES, 'meta']), res, rej));
        plan = planUpgrade(stores);
      } finally { existing.close(); }
      if (plan) device = newDevice(await baselineKv(plan.stores));
    }
    try { return keep(await commitVersion(version, plan, device)); }
    catch (e) { if (e.kind !== 'changed' || tries >= 2) throw e; } // another tab wrote in between: look again
  }
}
function keep(db) {
  v2 = db;
  db.onversionchange = () => { db.close(); if (v2 === db) v2 = null; };
  db.onclose = () => { if (v2 === db) v2 = null; };
  return db;
}
// Creates the database, or commits the upgrade in the single versionchange transaction: it re-reads the
// records, repeats the same transform and checks, and writes. Anything unexpected aborts, which leaves
// the old version and all its data as they were.
function commitVersion(from, plan, device) {
  const work = new Promise((res, rej) => {
    let why = null, r;
    try { r = indexedDB.open(V2_DB, V2_VERSION); } catch (e) { rej(new DbError('open', String(e.message || e), e)); return; }
    r.onblocked = () => onBlocked();
    r.onupgradeneeded = ev => {
      const tx = r.transaction;
      const abort = e => { why ||= e; try { tx.abort(); } catch {} };
      if (!canWrite()) return abort(notWriter()); // it may have waited a long time for this
      if (ev.oldVersion !== from) return abort(new DbError('changed', 'Another tab changed the database at the same time. Reload and try again'));
      if (ev.oldVersion === 0) return createStores(r.result);
      readStores(tx, stores => {
        try {
          const again = planUpgrade(stores);
          if (JSON.stringify(again && again.stores) !== JSON.stringify(plan && plan.stores)) return abort(new DbError('changed', 'Another tab changed the data at the same time. Reload and try again'));
          if (!again) return;
          for (const s of ['exercises', 'seqstate', 'overrides']) for (const rec of again.stores[s]) tx.objectStore(s).put(rec); // the stores the upgrade changes
          tx.objectStore('meta').put(again.stores.meta, 'meta');
          tx.objectStore('meta').put(device, 'device');
          lastUpgrade = again.report;
        } catch (e) { abort(e instanceof DbError ? e : new DbError('upgrade', `Writing the update failed (${e && e.message || e})`, e)); }
      }, e => abort(new DbError('upgrade', `Reading the data failed (${e && e.message || e})`, e)));
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => { lastUpgrade = null; rej(why || new DbError('open', String(r.error && r.error.message || r.error), r.error)); };
  });
  fence.track(work);
  return work;
}

/* ---------------- the device record (ROLLBACK_SPEC §3, §5.2) ---------------- */

const V1_JOURNAL = 'liftbuddy:v16-journal';
// `kv` = the v1 state this v2 data already accounts for (null = no v1 database here). Raw strings, exactly as stored.
function newDevice(kv) {
  const raw = k => (kv && typeof kv[k] === 'string' ? kv[k] : null);
  // A journal already in v1 counts as accounted for: its completions travel in the migration snapshot (slice 3.10).
  let journalId = null, seq = -1;
  if (raw(V1_JOURNAL) !== null) {
    let bad; try { bad = checkJournal(raw(V1_JOURNAL)); } catch (e) { bad = e.message; }
    if (bad) throw new DbError('refused', `The old app's journal can't be read (${bad}), so nothing was written.`);
    const j = JSON.parse(raw(V1_JOURNAL)); journalId = j.journalId; seq = j.events.length ? j.events.at(-1).seq : -1;
  }
  return { eraId: uuidv4(), v1Baseline: { id: uuidv4(), rev: 1, at: Date.now(), journalId, seq, weights: raw('liftbuddy:weights'), lastsession: raw('liftbuddy:lastsession') } };
}
function deviceOk(d) {
  const b = d && d.v1Baseline, text = v => v === null || typeof v === 'string';
  return !!d && isUuid(d.eraId) && !!b && isUuid(b.id) && Number.isInteger(b.rev) && b.rev >= 1 && Number.isFinite(b.at)
    && (b.journalId === null || isUuid(b.journalId)) && Number.isInteger(b.seq) && text(b.weights) && text(b.lastsession);
}
// Data migrated from this device started from its v1 snapshot, so anything v1 did after that still shows up as a
// difference. Data that came from a file says nothing about this device's v1: start from what v1 holds now.
async function baselineKv(stores) {
  const snap = stores.meta.source === 'this device' && stores.backups.find(b => b.id === V1_SNAPSHOT_ID);
  if (snap) return Object.fromEntries(snap.records.map(r => [r.key, r.value]));
  const v1 = await readV1();
  return v1 && v1.kv;
}

export async function get(store, key) {
  const db = await openV2();
  return req2p(db.transaction(store).objectStore(store).get(key), 'read'); // undefined = missing
}
export async function getMeta() { return get('meta', 'meta'); }

// Reads every record store in ONE read-only transaction, validates each record,
// and copies invalid ones to `quarantine` (never deleting or rewriting the original).
export async function loadAll() {
  const db = await openV2();
  const stores = [...RECORD_STORES, 'drafts'];
  const tx = db.transaction([...stores, 'meta'], 'readonly');
  const data = {}, invalid = [];
  const reads = stores.map(s => req2p(tx.objectStore(s).getAll(), 'read').then(list => {
    data[s] = [];
    for (const rec of list) { const why = validateRecord(s, rec); if (why) invalid.push({ store: s, id: rec && rec.id, why, record: rec }); else data[s].push(rec); }
  }));
  const meta = req2p(tx.objectStore('meta').get('meta'), 'read');
  await Promise.all([...reads, txDone(tx)]);
  if (invalid.length && canWrite()) { // a read-only tab still reports them; the writer makes the copy
    const { tx: qtx, done } = writeTx(db, 'quarantine');
    for (const q of invalid) qtx.objectStore('quarantine').put({ id: `${q.store}:${q.id}`, store: q.store, why: q.why, record: q.record, at: Date.now() });
    await done;
  }
  return { meta: await meta, data, invalid };
}

// What's on this device, for boot. Missing meta is NOT proof of an empty database:
// 'empty'        nothing in any data store (an unfinished v1 import may sit in import_v1)
// 'migrated'     a valid migration record
// 'unsupported'  the migration record is from a newer version
// 'inconsistent' records without a migration record, or one that's damaged (`problems` says how):
//                never migrate or restore over it
export async function inspectV2() {
  const db = await openV2();
  const names = [...DATA_STORES, 'import_v1'];
  const tx = db.transaction([...names, 'meta'], 'readonly'), counts = {};
  const metaReq = req2p(tx.objectStore('meta').get('meta'), 'read');
  await Promise.all([metaReq, ...names.map(n => req2p(tx.objectStore(n).count(), 'read').then(c => { counts[n] = c; })), txDone(tx)]);
  const meta = await metaReq; // by key: this store also holds the device record
  counts.meta = meta === undefined ? 0 : 1;
  const problems = meta === undefined ? [] : validateMeta(meta);
  const state = meta === undefined ? (DATA_STORES.some(n => counts[n]) ? 'inconsistent' : 'empty')
    : !problems.length ? 'migrated' : meta && meta.schemaVersion > SCHEMA ? 'unsupported' : 'inconsistent';
  return { state, counts, problems, scratch: counts.import_v1 > 0 };
}

/** Makes sure this device has an era and a baseline. A damaged record is copied aside, never silently dropped. */
export async function ensureDevice() {
  const db = await openV2();
  const device = await get('meta', 'device');
  if (deviceOk(device)) return device;
  const v1 = await readV1(), fresh = newDevice(v1 && v1.kv);
  const { tx, done } = writeTx(db, ['meta', 'quarantine']);
  if (device !== undefined) tx.objectStore('quarantine').put({ id: 'meta:device', store: 'meta', why: 'damaged device record', record: device, at: Date.now() });
  tx.objectStore('meta').put(fresh, 'device');
  await done;
  return fresh;
}

/* ---------------- the schedule (SCHEDULING_SPEC §5, §6.0) ---------------- */

const SCHEDULE_STORES = ['routines', 'sequences', 'seqstate', 'overrides', 'dayrecords'];

// Reads the schedule and the workouts logged since the last settled day, runs `work` on them, and writes what it
// returns: all in one transaction, from what's stored now and today's date now. Chained from callbacks, so the
// transaction never goes idle. Any refusal or error aborts it, and nothing is written.
async function scheduleTx(write, work) {
  let out;
  const damaged = problems => { if (problems.length) throw new DbError('damaged', 'The saved schedule has a problem, so nothing was changed:\n' + problems.slice(0, 10).join('\n')); };
  await atomic(write, [...SCHEDULE_STORES, 'exercises', 'sessions', 'entries'], (tx, all) => all(SCHEDULE_STORES.map(s => tx.objectStore(s).getAll()), lists => {
    const data = Object.fromEntries(SCHEDULE_STORES.map((s, i) => [s, lists[i]])), at = new Date(), today = toKey(at), now = at.getTime();
    damaged(scheduleProblems(data));
    const first = addDays(data.seqstate[0].lastRolloverDate, 1);
    all([tx.objectStore('sessions').index('by_date').getAll(IDBKeyRange.bound(first < today ? first : today, today)), tx.objectStore('exercises').getAll()], ([sessions, exercises]) => {
      all(sessions.map(s => tx.objectStore('entries').index('by_session').getAll(s.id)), entries => {
        Object.assign(data, { exercises, sessions, entries: entries.flat() });
        damaged(loggingProblems(data)); // decides what a day becomes and when a plan starts, so it's checked first
        const { changes, ...rest } = work(data, { today, now }) || {};
        out = rest;
        if (!write || !changes) return;
        damaged(scheduleProblems(rest.data)); // the engine's own result, before any of it is written
        for (const [s, list] of Object.entries(changes)) for (const r of list) tx.objectStore(s).put(r);
      });
    });
  }));
  return out;
}
const shown = ({ data, ...r }) => r;

/** What's planned now: { data, today, ticket, due }. `due` = rolloverNow() has something to settle first. */
export const loadSchedule = () => scheduleTx(false, (data, { today }) => ({ data, today, ticket: ticket(data, today), due: rolloverDue(data, today) }));
/** Settles past days and an activation that starts today. Safe to call at any time, from any tab. @returns true if it wrote. */
export const rolloverNow = async () => !!(await scheduleTx(true, (data, c) => rollover(data, c))).data;
/** The week that holds `date` (none = this week), as week.js describes it. Reads only, in one transaction. */
export async function loadWeek(date) {
  let view;
  await atomic(false, [...SCHEDULE_STORES, 'exercises', 'sessions', 'entries'], (tx, all) => all([...SCHEDULE_STORES, 'exercises'].map(s => tx.objectStore(s).getAll()), lists => {
    const data = Object.fromEntries([...SCHEDULE_STORES, 'exercises'].map((s, i) => [s, lists[i]])), at = new Date(), today = toKey(at), from = weekFrom(date, today), to = addDays(from, 6);
    const wrong = scheduleProblems(data); if (wrong.length) throw new DbError('damaged', wrong.slice(0, 10).join('\n'));
    const first = addDays(data.seqstate[0].lastRolloverDate, 1), range = IDBKeyRange.bound(first < from ? first : from, today > to ? today : to);
    all([tx.objectStore('sessions').index('by_date').getAll(range)], ([sessions]) => {
      const days = Array.from({ length: 7 }, (_, i) => addDays(from, i)); // entries whose session is gone are found under the workout's own id
      const ids = new Set([...sessions.map(s => s.id), ...days.flatMap(d => data.routines.map(r => logging.workoutId(d, r.id)))]);
      all([...ids].map(id => tx.objectStore('entries').index('by_session').getAll(id)), entries => { view = weekView({ ...data, sessions, entries: entries.flat() }, { today, now: at.getTime(), from }); });
    });
  }));
  return view;
}
/** What an action would do. Writes nothing. The `ticket` goes back to saveSchedule with the same arguments. */
export const previewSchedule = async (name, args) => shown(await scheduleTx(false, (data, c) => { const { changes, ...r } = act(data, name, args, c); return { ...r, ticket: ticket(data, c.today) }; }));
/** Saves an action, but only if the schedule and the date are still the ones `seen` came from; otherwise ScheduleError 'stale'. */
export async function saveSchedule(name, args, seen) {
  if (!seen) throw new TypeError('saveSchedule needs the ticket of the schedule that was shown');
  const actionId = uuidv4();
  return { ...shown(await scheduleTx(true, (data, c) => act(data, name, args, { ...c, actionId, expect: seen }))), actionId };
}

/* ---------------- logging a workout (TECHNICAL_ARCHITECTURE §5.1) ---------------- */

const LOG_STORES = ['routines', 'exercises', 'sessions', 'entries', 'drafts', 'importedWeights', 'seqstate'];

// Whether the schedule's own record says `date` is settled. A damaged record settles nothing: the rollover then reports it.
const settledThrough = (state, date) => state.length === 1 && state[0].id === SEQSTATE_ID && !validateRecord('seqstate', state[0]) && !state[0].deleted && date <= state[0].lastRolloverDate;

// Runs one of session.js's functions on what's stored now, and writes its result: all in one transaction. A write reads
// only that day's workouts (and entries left under this one's id without a session), unless `history` is asked for. New sessions and entries are added, never put: even an id
// that's somehow taken can't replace another record.
async function logTx(write, { date, routineId }, history, work) {
  let out;
  await atomic(write, write ? [...LOG_STORES, 'quarantine'] : LOG_STORES, (tx, all) => {
    const st = n => tx.objectStore(n), whole = n => st(n).getAll();
    const go = ([routines, exercises, state, sessions, draft, importedWeights = []], entries) => {
      // The decision boundary (§19): every read is done, and everything from here to the last write request is one synchronous
      // step. The clock is read here and only here, however long the transaction waited or its reads took.
      const at = new Date(), c = { today: toKey(at), now: at.getTime() };
      const { changes, ...rest } = work({ routines, exercises, sessions, entries, drafts: draft ? [draft] : [], importedWeights }, c);
      out = rest;
      if (!write || !changes) return;
      // Gate G1 (§18): what's logged on a past day decides what that day becomes, so the schedule has to have settled it first.
      // The settlement marker comes from this same transaction, so no other tab can change it in between.
      if ((changes.sessions || changes.entries) && date < c.today && !settledThrough(state, date)) throw new DbError('unsettled', 'The schedule hasn\'t settled that day yet, so nothing was saved. Try again.');
      for (const [n, had] of [['sessions', sessions], ['entries', entries]]) for (const r of changes[n] || []) had.some(x => x.id === r.id) ? st(n).put(r) : st(n).add(r);
      for (const q of changes.quarantine || []) st('quarantine').put({ id: `drafts:${q.record.id}`, store: 'drafts', why: q.why, record: q.record, at: c.now });
      for (const d of changes.drafts || []) st('drafts').put(d);
      for (const id of changes.removeDrafts || []) st('drafts').delete(id);
    };
    const base = [whole('routines'), whole('exercises'), whole('seqstate')], draft = st('drafts').get(`${date}:${routineId}`);
    if (history) all([...base, whole('sessions'), draft, whole('importedWeights'), whole('entries')], got => go(got.slice(0, 6), got[6]));
    else all([...base, st('sessions').index('by_date').getAll(date), draft], got => all([...new Set([logging.workoutId(date, routineId), ...got[3].map(s => s.id)])].map(id => st('entries').index('by_session').getAll(id)), e => go(got, e.flat())));
  });
  return out;
}

/** What the Day screen shows, from session.js's dayView, plus `today`. Opening a day creates no session and no entry. */
export async function loadDay(date, routineId) {
  const read = () => logTx(false, { date, routineId }, true, (data, { today }) => ({ view: { ...logging.dayView(data, { date, routineId, today }), today } }));
  const { view } = await read();
  // Draft slots the workout no longer has are dropped for good. They're already not shown, so failing here changes nothing.
  if (view.staleDraft && canWrite()) await logTx(true, { date, routineId }, false, (data, c) => logging.dropDraft(data, { date, routineId }, c)).catch(() => {});
  return view;
}
// Settles past days first where the write needs it, then runs the same write again on what's stored then (G1). If they can't be
// settled, that error is the result and nothing is logged.
async function logged(work, args, extra) {
  for (let tries = 0; ; tries++) {
    try { return await logTx(true, args, logging.needsHistory(args), (data, c) => work(data, args, { ...c, ...extra })); }
    catch (e) { if (e.kind !== 'unsettled' || tries >= 2) throw e; }
    await rolloverNow();
  }
}

/** { date, routineId, slotId, exerciseId, weight | sets, add }: `add` = the action from startAdd, on a slot that's already logged. */
export const saveDraft = args => logged(logging.saveDraft, args);
export const dropDraft = args => logged(logging.dropDraft, args);
/** "Add another". Resolves to { add }: pass it on with everything that belongs to this addition, retries included. */
export const startAdd = args => logged(logging.startAdd, args, { newId: uuidv4() });

const running = new Map(); // ✓ taps being saved: a repeat of one joins it
/**
 * ✓ with the values on the screen, `seen` (the slot's draft it showed: from loadDay, or the last saveDraft or startAdd),
 * and `add` for an addition. Resolves to { entry } only once it's saved, so the
 * check can show. If it fails, nothing of the entry exists and the draft still holds it: calling again with the same values retries it;
 * for other values, load the day again first.
 */
export function completeSlot(args) {
  const { date, routineId, slotId, exerciseId, weight, sets, add } = args, key = JSON.stringify([date, routineId, slotId, exerciseId, weight ?? null, sets ?? null, add ?? null]);
  if (!running.has(key)) running.set(key, (async () => {
    const { entryId } = await logged(logging.prepareEntry, args, { newId: uuidv4() });
    return logged(logging.commitEntry, { ...args, entryId });
  })().finally(() => running.delete(key)));
  return running.get(key);
}
/** Correct: `seen` is the entry as it was shown. Another exercise replaces it; the same one changes in place. */
export const correctEntry = args => logged(logging.correctEntry, args, { newId: uuidv4() });
/** Un-complete: `seen` is the entry as it was shown. */
export const undoEntry = args => logged(logging.undoEntry, args);
/** { date, routineId, finished } */
export const finishSession = args => logged(logging.finishSession, args);

/** The owner's choice for a "date unknown" weight (ROLLBACK_SPEC §5.3), as it was shown. */
export async function resolveWeight(seen, choice) {
  await atomic(true, ['importedWeights'], (tx, all) => all([tx.objectStore('importedWeights').get(seen.id)], ([w]) => {
    if (JSON.stringify(w) !== JSON.stringify(seen)) throw new logging.LogError('stale', 'This weight has changed. Look at it again.');
    const at = new Date(); tx.objectStore('importedWeights').put(resolveUncertain(w, choice, { today: toKey(at), now: at.getTime() }));
  }));
}
/** Removes abandoned drafts; oldDrafts says which (gate G2, TECHNICAL_ARCHITECTURE §18). */
const PRUNE_STORES = ['drafts', 'sessions', 'entries', 'routines', 'exercises'];
export const pruneDrafts = () => atomic(true, PRUNE_STORES, (tx, all) => all(PRUNE_STORES.map(s => tx.objectStore(s).getAll()), lists => {
  const at = new Date(), data = Object.fromEntries(PRUNE_STORES.map((s, i) => [s, lists[i]])); for (const id of logging.oldDrafts(data, { today: toKey(at), now: at.getTime() })) tx.objectStore('drafts').delete(id);
}));

/* ---------------- v1: read-only ---------------- */

// Returns { kv } with every v1 record as stored (raw strings), or null if this
// origin has no v1 database. Opening without a version never bumps it; if the
// database doesn't exist, the upgrade is aborted so nothing is created.
export async function readV1() {
  const db = await openExisting(V1_DB, 'v1');
  if (!db) return null;
  try {
    if (!db.objectStoreNames.contains('kv')) throw new DbError('inconsistent', 'The v1 database exists but has no data store. That isn\'t the same as having no data');
    const tx = db.transaction('kv', 'readonly'), st = tx.objectStore('kv'), kv = {};
    await new Promise((res, rej) => {
      const c = st.openCursor();
      c.onsuccess = () => { const cur = c.result; if (cur) { kv[String(cur.key)] = typeof cur.value === 'string' ? cur.value : JSON.stringify(cur.value); cur.continue(); } };
      tx.oncomplete = res; tx.onerror = () => rej(new DbError('read', 'Reading v1 failed: ' + tx.error, tx.error)); tx.onabort = tx.onerror;
    });
    return { kv };
  } finally { db.close(); }
}

/* ---------------- v1 backup import into scratch (R5) ---------------- */

export async function writeScratch(kv, info) {
  const db = await openV2();
  const { tx, done } = writeTx(db, 'import_v1'), st = tx.objectStore('import_v1');
  st.clear();
  st.put({ id: 'import', kv, info, at: Date.now() });
  await done;
}
export async function readScratch() { const r = await get('import_v1', 'import'); return r || null; }

/* ---------------- guarded write: ONE transaction ---------------- */

// Writes `records` (+ backups + meta) into an EMPTY v2 database in one read-write transaction.
// Inside that same transaction it first counts every data store and meta (so a missing meta
// can't hide existing records), then writes, then counts again and aborts unless each store
// holds exactly the expected number of distinct records. Any refusal aborts: nothing is written.
async function writeIntoEmpty({ records, drafts = [], backups, meta, device, what }) {
  const db = await openV2();
  const guarded = [...DATA_STORES, 'meta'];
  const { tx, done } = writeTx(db, guarded);
  const expect = { ...expectedCounts(records), backups: new Set(backups.map(b => b.id)).size, meta: 1, drafts: new Set(drafts.map(d => d.id)).size };
  let refused = null;
  const countAll = () => Promise.all(guarded.map(n => new Promise((res, rej) => {
    const r = n === 'meta' ? tx.objectStore(n).count('meta') : tx.objectStore(n).count(); r.onsuccess = () => res([n, r.result]); r.onerror = () => rej(r.error);
  })));
  // Requests are chained from callbacks so the transaction never goes idle (and never auto-commits) in between.
  countAll().then(before => {
    const nonEmpty = before.filter(([, c]) => c > 0).map(([n, c]) => `${c} ${n}`);
    if (nonEmpty.length) { refused = `This device already has v2 data (${nonEmpty.join(', ')}). Nothing was ${what}.`; tx.abort(); return; }
    for (const s of RECORD_STORES) for (const rec of records[s] || []) tx.objectStore(s).put(rec);
    for (const d of drafts) tx.objectStore('drafts').put(d);
    for (const b of backups) tx.objectStore('backups').put(b);
    tx.objectStore('meta').put(meta, 'meta');
    tx.objectStore('meta').put(device, 'device'); // a new era, in the same transaction (ROLLBACK_SPEC §3)
    return countAll().then(after => {
      const off = after.filter(([n, c]) => c !== expect[n]).map(([n, c]) => `${n} ${c}/${expect[n]}`);
      if (off.length) { refused = `Record counts didn't match after writing (${off.join(', ')}). Nothing was ${what}.`; tx.abort(); }
    });
  }).catch(e => { refused = `Checking the database failed (${e && e.message || e}). Nothing was ${what}.`; try { tx.abort(); } catch {} });
  try { await done; } catch (e) { throw refused ? new DbError('refused', refused) : e; }
  if (refused) throw new DbError('refused', refused);
}

export async function commitMigration(result, { sourceKv, source }) {
  if (!result || !result.ready) throw new DbError('refused', 'Migration is not ready to commit; nothing was written.');
  // Re-check at the boundary: the UI is not trusted to have validated.
  const problems = [...validateDataset(result.records), ...validateMeta(result.meta)];
  const snapshot = problems.length ? null : { id: 'v1-at-migration', format: 'liftbuddy-backup', formatVersion: 1, source,
    at: result.meta.migratedFrom.at, records: Object.entries(sourceKv || {}).map(([key, value]) => ({ key, value })) };
  if (snapshot) problems.push(...validateV1Snapshot(snapshot), ...validateBackupsStore([snapshot], result.meta));
  if (problems.length) throw new DbError('refused', 'The migration result is invalid, so nothing was written:\n' + problems.slice(0, 10).join('\n'));
  const meta = { ...result.meta, source };
  const device = newDevice(await baselineKv({ meta, backups: [snapshot] }));
  await writeIntoEmpty({ records: result.records, backups: [snapshot], meta, device, what: 'written' });
}

/* ---------------- v2 backup (all stores, one read transaction) ---------------- */

// The device record is left out: it describes this device, not the data.
export async function exportV2() { return exportFrom(await openV2()); }
// For recovery: opens whatever version is there, without creating, upgrading or checking anything.
export async function exportV2Raw() {
  const db = await openExisting(V2_DB, 'v2');
  if (!db) throw new DbError('missing', 'No v2 data on this device.');
  try { return await exportFrom(db); } finally { db.close(); }
}
async function exportFrom(db) {
  const names = [...DATA_STORES, 'meta'];
  const tx = db.transaction(names, 'readonly'), out = {};
  await Promise.all([...names.filter(n => n !== 'meta').map(n => req2p(tx.objectStore(n).getAll(), 'read').then(v => { out[n] = v; })),
    req2p(tx.objectStore('meta').get('meta'), 'read').then(m => { out.meta = m || null; }), txDone(tx)]);
  return { format: 'liftbuddy-v2-backup', formatVersion: 1, exportedAt: new Date().toISOString(), stores: out };
}

// Restores a parsed v2 backup into an EMPTY v2 database, in one transaction. Validated again
// here (the boundary), whatever the caller did: any problem refuses the whole file.
export async function importV2(b) {
  const { problems, backup } = prepareV2Backup(b);
  if (!problems.length) problems.push(...await sessionIdProblems(backup.stores.sessions));
  if (problems.length) throw new DbError('refused', 'That backup can\'t be restored, so nothing was written:\n' + problems.slice(0, 10).join('\n'));
  const st = backup.stores, v1 = await readV1();
  await writeIntoEmpty({ records: Object.fromEntries(RECORD_STORES.map(s => [s, st[s]])), drafts: st.drafts, backups: st.backups, meta: st.meta,
    device: newDevice(v1 && v1.kv), what: 'restored' });
}

// Deletes v2 data on this origin ONLY if it still matches `backup` exactly (the file the owner just
// chose), checked and cleared in ONE read-write transaction: no other tab can write in between, so
// nothing the backup doesn't contain can be deleted. Never touches liftbuddy-db.
export async function clearIfMatches(file) {
  const { problems, backup } = prepareV2Backup(file);
  if (problems.length) throw new DbError('refused', 'That file isn\'t a valid v2 backup, so nothing was deleted:\n' + problems.slice(0, 5).join('\n'));
  const db = await openV2();
  const compared = DATA_STORES;
  const all = [...RECORD_STORES, ...OTHER_STORES, 'meta'];
  const { tx, done } = writeTx(db, all);
  let refused = null;
  const read = (n, f) => new Promise((res, rej) => { const r = f(tx.objectStore(n)); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  Promise.all([...compared.map(n => read(n, st => st.getAll())), read('meta', st => st.get('meta'))]).then(results => {
    const current = Object.fromEntries(compared.map((n, i) => [n, results[i]]));
    current.meta = results.at(-1) || null;
    const differs = [...compared, 'meta'].filter(n => JSON.stringify(current[n]) !== JSON.stringify(backup.stores[n]));
    if (differs.length) { refused = `That file doesn't match the data on this device (${differs.join(', ')} differ; it may be an older backup, or another tab changed the data). Nothing was deleted.`; tx.abort(); return; }
    all.forEach(n => tx.objectStore(n).clear());
  }).catch(e => { refused = `Checking the data failed (${e && e.message || e}). Nothing was deleted.`; try { tx.abort(); } catch {} });
  try { await done; } catch (e) { throw refused ? new DbError('refused', refused) : e; }
  if (refused) throw new DbError('refused', refused);
}
