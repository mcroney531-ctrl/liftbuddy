// Backup file parsing. Pure; used by the app (import, restore, and again at the
// database boundary) and by scripts/verify-migration.mjs.
import { RECORD_STORES, validateDataset, validateMeta, safely } from '../model/dataset.js';
import { upgradeToV3 } from '../model/upgrade.js';
import { isUuid } from '../model/ids.js';
import { isDateKey } from '../model/dates.js';

const obj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

// v1.5 "Download backup" file (format liftbuddy-backup, formatVersion 1). Raw values are kept as-is.
export function parseV1Backup(text) {
  let b;
  try { b = JSON.parse(text); } catch { throw new Error('That file is not valid JSON.'); }
  if (!b || b.format !== 'liftbuddy-backup' || b.formatVersion !== 1 || !Array.isArray(b.records))
    throw new Error('That file is not a LiftBuddy v1 backup (Settings → Download backup in v1.5).');
  const kv = {};
  for (const r of b.records) {
    if (!obj(r) || typeof r.key !== 'string' || !('value' in r)) throw new Error('The backup has a record without a key or value.');
    if (Object.prototype.hasOwnProperty.call(kv, r.key)) throw new Error(`The backup lists ${r.key} twice, so it's unclear which value is real. Nothing was imported.`);
    kv[r.key] = typeof r.value === 'string' ? r.value : JSON.stringify(r.value);
  }
  if (typeof b.recordCount === 'number' && b.recordCount !== b.records.length) throw new Error(`The backup says ${b.recordCount} records but contains ${b.records.length}.`);
  return { kv, exportedAt: b.exportedAt, appVersion: b.appVersion };
}

// Raw v1 snapshot kept in the v2 `backups` store ('v1-at-migration').
export const V1_SNAPSHOT_ID = 'v1-at-migration';
export function validateV1Snapshot(s) { return safely('backups', () => checkV1Snapshot(s)); }
function checkV1Snapshot(s) {
  const out = [];
  if (!obj(s) || typeof s.id !== 'string') return ['backups: record without an id'];
  if (s.format !== 'liftbuddy-backup' || s.formatVersion !== 1) out.push(`backups ${s.id}: not a v1 snapshot`);
  if (!Array.isArray(s.records)) return [...out, `backups ${s.id}: records missing`];
  const keys = new Set();
  for (const r of s.records) {
    if (!obj(r) || typeof r.key !== 'string' || typeof r.value !== 'string') { out.push(`backups ${s.id}: malformed record`); continue; }
    if (keys.has(r.key)) out.push(`backups ${s.id}: ${r.key} listed twice`);
    keys.add(r.key);
  }
  return out;
}

export const V2_BACKUP_STORES = [...RECORD_STORES, 'drafts', 'backups', 'meta'];

// Rollback evidence (ROLLBACK_SPEC §5, §6). The import that writes these is slice 3.10; their shapes are
// fixed here so a backup carrying them is checked and round-trips.
//   { id: 'v16-journal:<journalId>', at, raw }     raw = v1.6's journal record exactly as stored
//   { id: 'v1-changes', changes: [{ id, key, kind, before, after, window: { after, before } }] }
export const JOURNAL_PREFIX = 'v16-journal:', V1_CHANGES_ID = 'v1-changes';
const int = v => Number.isInteger(v) && v >= 0, numOrNull = v => v === null || Number.isFinite(v), textOrNull = v => v === null || typeof v === 'string';
// Checks the shared event fields only. Slice 3.10 gate (RR4e): each type's own fields, before anything reads them.
export function checkJournal(raw) {
  const j = JSON.parse(raw);
  if (!obj(j) || j.format !== 1 || !isUuid(j.journalId) || !int(j.nextSeq) || !Array.isArray(j.events)) return 'bad journal';
  let last = -1; const ids = new Set();
  for (const e of j.events) {
    if (!obj(e) || !int(e.seq) || e.seq <= last || e.seq >= j.nextSeq || !isUuid(e.id) || ids.has(e.id) || !Number.isFinite(e.at) || !isDateKey(e.localDate)
      || !['transfer', 'typed', 'cleared', 'completed'].includes(e.type) || (e.type !== 'transfer' && typeof e.key !== 'string')) return `bad journal event ${e && e.seq}`;
    last = e.seq; ids.add(e.id);
  }
  return null;
}
function checkEvidence(s) {
  if (s.id === V1_CHANGES_ID) {
    const ok = Array.isArray(s.changes) && s.changes.every(c => obj(c) && isUuid(c.id) && typeof c.key === 'string' && ['weights', 'lastsession'].includes(c.kind)
      && textOrNull(c.before) && textOrNull(c.after) && obj(c.window) && numOrNull(c.window.after) && numOrNull(c.window.before));
    return ok && new Set(s.changes.map(c => c.id)).size === s.changes.length ? [] : ['backups v1-changes: malformed'];
  }
  if (typeof s.raw !== 'string' || !Number.isFinite(s.at)) return [`backups ${s.id}: malformed`];
  const why = safely(`backups ${s.id}`, () => { const w = checkJournal(s.raw); return w ? [`backups ${s.id}: ${w}`] : []; });
  if (!why.length && JSON.parse(s.raw).journalId !== s.id.slice(JOURNAL_PREFIX.length)) why.push(`backups ${s.id}: holds a different journal`);
  return why;
}
const isEvidence = s => obj(s) && typeof s.id === 'string' && (s.id === V1_CHANGES_ID || s.id.startsWith(JOURNAL_PREFIX));

// Shared by the backup check, the upgrade preflight and the database boundary.
export function validateBackupsStore(list, meta) { return safely('backups', () => {
  if (!Array.isArray(list)) return ['backups: not a list'];
  const out = [], ids = new Set();
  for (const s of list) {
    out.push(...(isEvidence(s) ? checkEvidence(s) : validateV1Snapshot(s)));
    if (s && ids.has(s.id)) out.push(`backups ${s.id}: duplicate id`);
    if (s && s.id !== V1_SNAPSHOT_ID && !isEvidence(s)) out.push(`backups ${s && s.id}: unknown backup record`);
    s && ids.add(s.id);
  }
  // meta says this data was migrated, so the raw v1 snapshot taken at migration must be here, complete
  const snap = list.find(s => s && s.id === V1_SNAPSHOT_ID);
  const claimed = meta && meta.migratedFrom && meta.migratedFrom.sourceRecords;
  if (!snap) out.push('backups: the v1 snapshot taken at migration is missing');
  else if (Array.isArray(snap.records) && Number.isInteger(claimed) && snap.records.length !== claimed)
    out.push(`backups: the v1 snapshot has ${snap.records.length} records but the migration recorded ${claimed}`);
  return out;
}); }

// v2 "Download v2 backup" file. formatVersion 1 is the only file version; the data inside is schema 3, or
// schema 2, which is upgraded in memory and must pass the same checks. Every store must be present
// (the exporter always writes all of them), and a migrated dataset must carry its raw v1 snapshot.
// Returns problems (empty = valid); malformed input is reported, never thrown.
export function validateV2Backup(b) { return prepareV2Backup(b).problems; }
/** @returns { problems, backup }: `backup` is at the current schema, and only usable when problems is empty. */
export function prepareV2Backup(b) {
  let backup = b;
  const problems = safely('backup', () => {
    const shape = checkShape(b);
    if (shape.length) return shape;
    if (b.stores.meta && b.stores.meta.schemaVersion === 2) {
      const evidence = validateBackupsStore(b.stores.backups, b.stores.meta); // the upgrade reads the snapshot
      if (evidence.length) return evidence;
      const up = upgradeToV3(b.stores);
      if (up.problems.length) return up.problems;
      backup = { ...b, stores: up.stores };
    }
    return checkContents(backup.stores);
  });
  return { problems, backup };
}
function checkShape(b) {
  if (!obj(b) || b.format !== 'liftbuddy-v2-backup') return ['not a LiftBuddy v2 backup'];
  if (b.formatVersion !== 1) return [`backup format version ${b.formatVersion} isn't supported by this build`];
  if (!obj(b.stores)) return ['stores missing'];
  const out = [];
  for (const s of Object.keys(b.stores)) if (!V2_BACKUP_STORES.includes(s)) out.push(`${s}: unknown store`);
  for (const s of V2_BACKUP_STORES) if (!(s in b.stores)) out.push(`${s}: missing`);
  for (const s of V2_BACKUP_STORES) if (s !== 'meta' && s in b.stores && !Array.isArray(b.stores[s])) out.push(`${s}: not a list`);
  return out;
}
const checkContents = st => [
  ...validateMeta(st.meta),
  ...validateDataset(Object.fromEntries(RECORD_STORES.map(s => [s, st[s]])), { requireAllStores: true, drafts: st.drafts }),
  ...validateBackupsStore(st.backups, st.meta),
];

export function parseV2Backup(text) {
  let b;
  try { b = JSON.parse(text); } catch { throw new Error('That file is not valid JSON.'); }
  const { problems, backup } = prepareV2Backup(b);
  if (problems.length) throw new Error('That backup can\'t be restored, so nothing was written:\n' + problems.slice(0, 10).join('\n') + (problems.length > 10 ? `\n…and ${problems.length - 10} more` : ''));
  return backup;
}
