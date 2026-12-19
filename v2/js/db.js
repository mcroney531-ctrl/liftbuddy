// IndexedDB layer for v2 (TECHNICAL_ARCHITECTURE §3, §8, §9).
// - liftbuddy-v2 is the only database v2 ever writes.
// - liftbuddy-db (v1) is read-only: never written, never created, never version-bumped.
// - "missing" (undefined) and "failed" (DbError thrown) are never the same thing.
import { validateRecord } from './model/validate.js';
import { RECORD_STORES, validateDataset, validateMeta, expectedCounts } from './model/dataset.js';
import { validateV2Backup, validateV1Snapshot } from './migrate/backup-file.js';
export { parseV1Backup, parseV2Backup } from './migrate/backup-file.js';
export { RECORD_STORES };

export const V2_DB = 'liftbuddy-v2';
export const V1_DB = 'liftbuddy-db';
const V2_VERSION = 1;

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

let v2 = null;
export function openV2() {
  if (v2) return Promise.resolve(v2);
  return new Promise((res, rej) => {
    let r;
    try { r = indexedDB.open(V2_DB, V2_VERSION); } catch (e) { rej(new DbError('open', String(e.message || e), e)); return; }
    r.onupgradeneeded = () => {
      const db = r.result;
      for (const s of RECORD_STORES) {
        const st = db.createObjectStore(s, { keyPath: 'id' });
        if (s === 'entries') { st.createIndex('by_exercise', 'exerciseId'); st.createIndex('by_session', 'sessionId'); }
        if (s === 'sessions') st.createIndex('by_date', 'date');
        if (s === 'overrides' || s === 'dayrecords') st.createIndex('by_date', 'date', { unique: true });
      }
      for (const s of OTHER_STORES) db.createObjectStore(s, { keyPath: 'id' });
      db.createObjectStore('meta'); // out-of-line key 'meta'
    };
    r.onblocked = () => rej(new DbError('blocked', 'Another LiftBuddy tab is holding an older version of the database open. Close it and reload.'));
    r.onsuccess = () => { v2 = r.result; v2.onversionchange = () => { v2.close(); v2 = null; }; res(v2); };
    r.onerror = () => rej(new DbError('open', String(r.error && r.error.message || r.error), r.error));
  });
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
  const tx = db.transaction([...RECORD_STORES, 'meta'], 'readonly');
  const data = {}, invalid = [];
  const reads = RECORD_STORES.map(s => req2p(tx.objectStore(s).getAll(), 'read').then(list => {
    data[s] = [];
    for (const rec of list) { const why = validateRecord(s, rec); if (why) invalid.push({ store: s, id: rec && rec.id, why, record: rec }); else data[s].push(rec); }
  }));
  const meta = req2p(tx.objectStore('meta').get('meta'), 'read');
  await Promise.all([...reads, txDone(tx)]);
  if (invalid.length) {
    const qtx = db.transaction('quarantine', 'readwrite');
    for (const q of invalid) qtx.objectStore('quarantine').put({ id: `${q.store}:${q.id}`, store: q.store, why: q.why, record: q.record, at: Date.now() });
    await txDone(qtx);
  }
  return { meta: await meta, data, invalid };
}

// What's on this device, for boot. Missing meta is NOT proof of an empty database:
// 'empty'        nothing in any data store (an unfinished v1 import may sit in import_v1)
// 'migrated'     meta present
// 'inconsistent' records (or v1 snapshot/drafts) present but no meta: never migrate or restore over it
export async function inspectV2() {
  const db = await openV2();
  const names = [...RECORD_STORES, 'drafts', 'backups', 'meta', 'import_v1'];
  const tx = db.transaction(names, 'readonly'), counts = {};
  await Promise.all([...names.map(n => req2p(tx.objectStore(n).count(), 'read').then(c => { counts[n] = c; })), txDone(tx)]);
  const data = [...RECORD_STORES, 'drafts', 'backups'].reduce((a, n) => a + counts[n], 0);
  const state = counts.meta ? 'migrated' : data ? 'inconsistent' : 'empty';
  return { state, counts, scratch: counts.import_v1 > 0 };
}

/* ---------------- v1: read-only ---------------- */

// Returns { kv } with every v1 record as stored (raw strings), or null if this
// origin has no v1 database. Opening without a version never bumps it; if the
// database doesn't exist, the upgrade is aborted so nothing is created.
export async function readV1() {
  if (indexedDB.databases) {
    const list = await indexedDB.databases();
    if (!list.some(d => d.name === V1_DB)) return null;
  }
  const db = await new Promise((res, rej) => {
    const r = indexedDB.open(V1_DB);
    let created = false;
    r.onupgradeneeded = () => { created = true; r.transaction.abort(); };
    r.onsuccess = () => res(r.result);
    r.onerror = e => { if (created) { e.preventDefault(); res(null); } else rej(new DbError('open', 'Could not open the v1 database: ' + (r.error && r.error.message), r.error)); };
  });
  if (!db) return null;
  try {
    if (!db.objectStoreNames.contains('kv')) return { kv: {}, note: 'v1 database has no kv store' };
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
  const tx = db.transaction('import_v1', 'readwrite'), st = tx.objectStore('import_v1');
  st.clear();
  st.put({ id: 'import', kv, info, at: Date.now() });
  await txDone(tx);
}
export async function readScratch() { const r = await get('import_v1', 'import'); return r || null; }

/* ---------------- guarded write: ONE transaction ---------------- */

// Writes `records` (+ backups + meta) into an EMPTY v2 database in one read-write transaction.
// Inside that same transaction it first counts every data store and meta (so a missing meta
// can't hide existing records), then writes, then counts again and aborts unless each store
// holds exactly the expected number of distinct records. Any refusal aborts: nothing is written.
async function writeIntoEmpty({ records, backups, meta, what }) {
  const db = await openV2();
  const guarded = [...RECORD_STORES, 'drafts', 'backups', 'meta'];
  const tx = db.transaction(guarded, 'readwrite');
  const done = txDone(tx);
  const expect = { ...expectedCounts(records), backups: new Set(backups.map(b => b.id)).size, meta: 1, drafts: 0 };
  let refused = null;
  const countAll = () => Promise.all(guarded.map(n => new Promise((res, rej) => {
    const r = tx.objectStore(n).count(); r.onsuccess = () => res([n, r.result]); r.onerror = () => rej(r.error);
  })));
  // Requests are chained from callbacks so the transaction never goes idle (and never auto-commits) in between.
  countAll().then(before => {
    const nonEmpty = before.filter(([, c]) => c > 0).map(([n, c]) => `${c} ${n}`);
    if (nonEmpty.length) { refused = `This device already has v2 data (${nonEmpty.join(', ')}). Nothing was ${what}.`; tx.abort(); return; }
    for (const s of RECORD_STORES) for (const rec of records[s] || []) tx.objectStore(s).put(rec);
    for (const b of backups) tx.objectStore('backups').put(b);
    tx.objectStore('meta').put(meta, 'meta');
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
  if (snapshot) problems.push(...validateV1Snapshot(snapshot));
  if (problems.length) throw new DbError('refused', 'The migration result is invalid, so nothing was written:\n' + problems.slice(0, 10).join('\n'));
  await writeIntoEmpty({ records: result.records, backups: [snapshot], meta: { ...result.meta, source }, what: 'written' });
}

/* ---------------- v2 backup (all stores, one read transaction) ---------------- */

export async function exportV2() {
  const db = await openV2();
  const names = [...RECORD_STORES, 'drafts', 'backups', 'meta'];
  const tx = db.transaction(names, 'readonly'), out = {};
  await Promise.all([...names.filter(n => n !== 'meta').map(n => req2p(tx.objectStore(n).getAll(), 'read').then(v => { out[n] = v; })),
    req2p(tx.objectStore('meta').get('meta'), 'read').then(m => { out.meta = m || null; }), txDone(tx)]);
  return { format: 'liftbuddy-v2-backup', formatVersion: 1, exportedAt: new Date().toISOString(), stores: out };
}

// Restores a parsed v2 backup into an EMPTY v2 database, in one transaction. Validated again
// here (the boundary), whatever the caller did: any problem refuses the whole file.
export async function importV2(b) {
  const problems = validateV2Backup(b);
  if (problems.length) throw new DbError('refused', 'That backup can\'t be restored, so nothing was written:\n' + problems.slice(0, 10).join('\n'));
  const records = Object.fromEntries(RECORD_STORES.map(s => [s, b.stores[s]]));
  await writeIntoEmpty({ records, backups: b.stores.backups, meta: b.stores.meta, what: 'restored' });
}

// Deletes v2 data on this origin ONLY if it still matches `backup` exactly (the file the owner just
// chose), checked and cleared in ONE read-write transaction: no other tab can write in between, so
// nothing the backup doesn't contain can be deleted. Never touches liftbuddy-db.
export async function clearIfMatches(backup) {
  const problems = validateV2Backup(backup);
  if (problems.length) throw new DbError('refused', 'That file isn\'t a valid v2 backup, so nothing was deleted:\n' + problems.slice(0, 5).join('\n'));
  const db = await openV2();
  const compared = [...RECORD_STORES, 'drafts', 'backups'];
  const all = [...RECORD_STORES, ...OTHER_STORES, 'meta'];
  const tx = db.transaction(all, 'readwrite');
  const done = txDone(tx);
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
