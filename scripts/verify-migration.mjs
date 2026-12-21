#!/usr/bin/env node
// Local real-data check (O16, TECHNICAL_ARCHITECTURE §9.1). Runs on the owner's own
// machine; reads a v1.5 backup file, runs the same migration the app runs, and prints
// the validation report. Nothing is uploaded and nothing is written.
//
//   node scripts/verify-migration.mjs path/to/liftbuddy-backup.json
import { readFileSync } from 'node:fs';
import { migrateV1 } from '../v2/js/migrate/v1-to-v2.js';
import { parseV1Backup } from '../v2/js/migrate/backup-file.js';

const file = process.argv[2];
if (!file) { console.error('usage: node scripts/verify-migration.mjs <v1 backup .json>'); process.exit(2); }
const { kv, exportedAt, appVersion } = parseV1Backup(readFileSync(file, 'utf8'));
const d = new Date(), today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const m = await migrateV1(kv, { today, now: Date.now() });

console.log(`Backup exported ${exportedAt || '?'} by v${appVersion || '?'}: ${Object.keys(kv).length} records\n`);
if (m.blockers.length) { console.log('BLOCKERS'); m.blockers.forEach(b => console.log('  ✗ ' + b)); console.log(); }
console.log('CHECKS');
m.report.checks.forEach(c => console.log(`  ${c.ok ? '✓' : '✗'} ${c.name}: ${c.actual}/${c.expected}`));
console.log('\nWOULD CREATE  ' + Object.entries(m.report.counts).map(([k, v]) => `${v} ${k}`).join(', '));
const merges = m.proposals.merges;
if (merges.length) {
  console.log(`\nMERGE PROPOSALS (O8) — decided in the app's migration preview`);
  merges.forEach(p => console.log(`  [${p.accepted ? 'x' : ' '}] ${p.names.join(' ⇄ ')}  (${p.reason})`));
}
if (m.proposals.conflicts.length) {
  console.log(`\nSTARTING WEIGHTS TO CHOOSE (O9): ${m.proposals.conflicts.length}`);
  m.proposals.conflicts.forEach(c => console.log(`  ${c.exerciseName}: ${c.options.map(o => `${o.raw} (${o.sourceKind})`).join(' | ')}`));
}
if (m.notes.length) { console.log(`\nNOTES`); m.notes.forEach(n => console.log('  • ' + n)); }
console.log(`\nRESULT: ${m.ok ? 'OK — migrates cleanly' + (m.report.unresolvedConflicts ? `, after ${m.report.unresolvedConflicts} weight choice(s)` : '') : 'BLOCKED'}`);
process.exit(m.ok ? 0 : 1);
