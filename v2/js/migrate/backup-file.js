// Parses a v1.5 "Download backup" file (format liftbuddy-backup, formatVersion 1). Pure; used by
// the app's import (R5) and by scripts/verify-migration.mjs. Raw values are kept as-is.
export function parseV1Backup(text) {
  let b;
  try { b = JSON.parse(text); } catch { throw new Error('That file is not valid JSON.'); }
  if (!b || b.format !== 'liftbuddy-backup' || b.formatVersion !== 1 || !Array.isArray(b.records))
    throw new Error('That file is not a LiftBuddy v1 backup (Settings → Download backup in v1.5).');
  const kv = {};
  for (const r of b.records) {
    if (!r || typeof r.key !== 'string' || !('value' in r)) throw new Error('The backup has a record without a key or value.');
    kv[r.key] = typeof r.value === 'string' ? r.value : JSON.stringify(r.value);
  }
  if (typeof b.recordCount === 'number' && b.recordCount !== b.records.length) throw new Error(`The backup says ${b.recordCount} records but contains ${b.records.length}.`);
  return { kv, exportedAt: b.exportedAt, appVersion: b.appVersion };
}
