// Backup file parsing. Pure; used by the app (import, restore, and again at the
// database boundary) and by scripts/verify-migration.mjs.
import { RECORD_STORES, validateDataset, validateMeta, safely } from '../model/dataset.js';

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

// Stores this build can't create yet. Their full validation arrives with them (Phase 3); until then a
// backup carrying any is from a newer or unknown build and is refused rather than guessed at.
const NOT_YET = ['sessions', 'entries', 'drafts'];

// v2 "Download v2 backup" file. formatVersion 1 is the only version: every store must be present
// (the exporter always writes all of them), and a migrated dataset must carry its raw v1 snapshot.
// Returns problems (empty = valid); malformed input is reported, never thrown.
export function validateV2Backup(b) { return safely('backup', () => checkV2Backup(b)); }
function checkV2Backup(b) {
  if (!obj(b) || b.format !== 'liftbuddy-v2-backup') return ['not a LiftBuddy v2 backup'];
  if (b.formatVersion !== 1) return [`backup format version ${b.formatVersion} isn't supported by this build`];
  if (!obj(b.stores)) return ['stores missing'];
  const st = b.stores, out = [];
  for (const s of Object.keys(st)) if (!V2_BACKUP_STORES.includes(s)) out.push(`${s}: unknown store`);
  for (const s of V2_BACKUP_STORES) if (!(s in st)) out.push(`${s}: missing`);
  out.push(...validateMeta(st.meta));
  out.push(...validateDataset(Object.fromEntries(RECORD_STORES.map(s => [s, st[s]])), { requireAllStores: true }));
  for (const s of NOT_YET) {
    if (!Array.isArray(st[s])) { if (s === 'drafts') out.push('drafts: not a list'); continue; }
    if (st[s].length) out.push(`${s}: this build can't restore ${s} yet; the backup is from a newer or unknown build`);
  }
  if (!Array.isArray(st.backups)) out.push('backups: not a list');
  else {
    const ids = new Set();
    for (const s of st.backups) {
      out.push(...validateV1Snapshot(s));
      if (s && ids.has(s.id)) out.push(`backups ${s.id}: duplicate id`);
      if (s && s.id !== V1_SNAPSHOT_ID) out.push(`backups ${s && s.id}: unknown backup record`);
      s && ids.add(s.id);
    }
    // meta says this data was migrated, so the raw v1 snapshot taken at migration must be here, complete
    const snap = st.backups.find(s => s && s.id === V1_SNAPSHOT_ID);
    const claimed = st.meta && st.meta.migratedFrom && st.meta.migratedFrom.sourceRecords;
    if (!snap) out.push('backups: the v1 snapshot taken at migration is missing');
    else if (Array.isArray(snap.records) && Number.isInteger(claimed) && snap.records.length !== claimed)
      out.push(`backups: the v1 snapshot has ${snap.records.length} records but the migration recorded ${claimed}`);
  }
  return out;
}

export function parseV2Backup(text) {
  let b;
  try { b = JSON.parse(text); } catch { throw new Error('That file is not valid JSON.'); }
  const problems = validateV2Backup(b);
  if (problems.length) throw new Error('That backup can\'t be restored, so nothing was written:\n' + problems.slice(0, 10).join('\n') + (problems.length > 10 ? `\n…and ${problems.length - 10} more` : ''));
  return b;
}
