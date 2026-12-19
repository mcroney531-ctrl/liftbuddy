// LiftBuddy v2 — Phase 2 foundation shell.
// Not the v2 app yet: a debug/migration screen that proves the data layer on the
// phone (IMPLEMENTATION_ROADMAP Phase 2). Week/Day are built in Phase 3.
import { openV2, getMeta, loadAll, readV1, parseV1Backup, writeScratch, readScratch, commitMigration, exportV2, clearV2, parseV2Backup, importV2, DbError } from './db.js';
import { migrateV1 } from './migrate/v1-to-v2.js';
import { toKey } from './model/dates.js';
import { html, raw } from './ui/html.js';

const app = document.getElementById('app');
const BUILD = document.querySelector('meta[name="lb-build"]')?.content || 'dev';
const show = h => { app.innerHTML = String(h); };
const fmtW = w => (w === null || w === undefined ? '—' : `${w} lb`);

/* ---------- durability: visible errors, never a blank page (§8 rules 7, 8) ---------- */
function errorCard(title, detail) {
  const el = document.getElementById('errors');
  el.insertAdjacentHTML('beforeend', String(html`<div class="card error" role="alert"><b>${title}</b><div class="sub">${detail}</div></div>`));
}
window.addEventListener('error', e => errorCard('Something went wrong', e.message || String(e.error)));
window.addEventListener('unhandledrejection', e => errorCard('Something went wrong', e.reason && e.reason.message || String(e.reason)));

function download(name, obj) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' }));
  a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

/* ---------- boot ---------- */
async function boot() {
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  let meta;
  try { await openV2(); meta = await getMeta(); }
  catch (e) { return safeMode(e); }
  if (meta) return renderData();
  const scratch = await readScratch();
  if (scratch) return renderPreview(scratch.kv, { kind: 'imported backup', exportedAt: scratch.info && scratch.info.exportedAt });
  let v1 = null;
  try { v1 = await readV1(); } catch (e) { errorCard('Could not read this device\'s v1 data', e.message); }
  if (v1 && Object.keys(v1.kv).length) return renderPreview(v1.kv, { kind: 'this device' });
  renderEmpty();
}

function safeMode(e) {
  show(html`<div class="card error" role="alert"><b>Safe mode: v2 storage couldn't be opened</b>
    <div class="sub">${e instanceof DbError ? e.message : String(e)}. Nothing will be written. Your v1 data is untouched.</div>
    <button class="btn" id="rawV1">⬇ Download v1 data from this device</button></div>`);
  document.getElementById('rawV1').onclick = async () => {
    try { const v1 = await readV1(); if (!v1) return alert('No v1 data on this device.'); download(`liftbuddy-v1-raw-${stamp()}.json`, { format: 'liftbuddy-backup', formatVersion: 1, records: Object.entries(v1.kv).map(([key, value]) => ({ key, value })) }); }
    catch (err) { alert('Could not read v1 data: ' + err.message); }
  };
}

/* ---------- empty origin: import a v1 backup (R5) ---------- */
function importControl(label = 'Import v1 backup file') {
  return html`<label class="btn file">${label}<input type="file" id="importFile" accept="application/json,.json" hidden></label>`;
}
function wireImport() {
  const input = document.getElementById('importFile');
  if (!input) return;
  input.onchange = async () => {
    const f = input.files[0]; if (!f) return;
    try {
      const { kv, exportedAt, appVersion } = parseV1Backup(await f.text());
      await writeScratch(kv, { exportedAt, appVersion, fileName: f.name });
      renderPreview(kv, { kind: 'imported backup', exportedAt });
    } catch (e) { alert(e.message); }
  };
}
function renderEmpty() {
  show(html`<div class="card"><b>No LiftBuddy data on this device</b>
    <div class="sub">This build runs on its own web address, so it can't see the data in your installed app.
    In v1.5, use Settings → Download backup, then import that file here. It's copied into a scratch area
    and migrated into the new database. Your v1 data isn't changed.</div>${importControl()}</div>
    <div class="card"><b>Restore a v2 backup</b><div class="sub">A file from "Download v2 backup".</div>
    <label class="btn file">Restore v2 backup<input type="file" id="restoreFile" accept="application/json,.json" hidden></label></div>`);
  wireImport();
  const r = document.getElementById('restoreFile');
  r.onchange = async () => {
    const f = r.files[0]; if (!f) return;
    try { await importV2(parseV2Backup(await f.text())); await renderData(); }
    catch (e) { errorCard('Nothing was restored', e.message); }
  };
}

/* ---------- migration preview + owner decisions (O4, O8, O9) ---------- */
async function renderPreview(kv, source, decisions = { merges: {}, carryover: {} }) {
  const m = await migrateV1(kv, { today: toKey(new Date()), now: Date.now(), decisions });
  const merges = m.proposals.merges, conflicts = m.proposals.conflicts;
  show(html`
    <div class="card"><b>Migration preview</b>
      <div class="sub">Source: ${source.kind}${source.exportedAt ? html` (exported ${source.exportedAt})` : ''}. Nothing is written until you tap Commit.</div></div>
    ${m.blockers.length ? html`<div class="card error"><b>Can't migrate yet</b><ul>${m.blockers.map(b => html`<li>${b}</li>`)}</ul></div>` : ''}
    <div class="card"><b>Checks</b><table class="checks">${m.report.checks.map(c => html`<tr class="${c.ok ? 'ok' : 'bad'}"><td>${c.ok ? '✓' : '✗'}</td><td>${c.name}</td><td>${c.actual}/${c.expected}</td></tr>`)}</table></div>
    ${merges.length ? html`<div class="card"><b>Exercise merges (O8)</b>
      <div class="sub">Merged exercises share one history. Same-name lifts are ticked by default; look-alikes never are.</div>
      ${merges.map(p => html`<label class="row"><input type="checkbox" data-merge="${p.id}" ${p.accepted ? raw('checked') : ''}>
        <span>${p.names.join(' ⇄ ')}<span class="sub"> · ${p.reason}${p.routines ? ` (${p.routines.join(', ')})` : ''}</span></span></label>`)}</div>` : ''}
    ${conflicts.length ? html`<div class="card"><b>Starting weights to choose (O9)</b>
      <div class="sub">These exercises have different saved values. Pick the one to start from; all values are kept as undated history.</div>
      ${conflicts.map(c => html`<fieldset><legend>${c.exerciseName}</legend>${c.options.map(o => html`<label class="row">
        <input type="radio" name="c-${c.exerciseId}" data-ex="${c.exerciseId}" value="${o.id}" ${c.chosen === o.id ? raw('checked') : ''}>
        <span>${fmtW(o.weight)}<span class="sub"> · ${o.sourceKind === 'weights' ? 'saved weight' : 'last session'} · ${o.sourceKey}</span></span></label>`)}</fieldset>`)}</div>` : ''}
    <div class="card"><b>Will create</b><div class="sub">${Object.entries(m.report.counts).map(([k, v]) => `${v} ${k}`).join(' · ')}</div>
      ${m.notes.length ? html`<details><summary>${m.notes.length} notes</summary><ul>${m.notes.map(n => html`<li>${n}</li>`)}</ul></details>` : ''}</div>
    <div class="card actions">
      <button class="btn primary" id="commit" ${m.ready ? '' : raw('disabled')}>Commit migration</button>
      ${!m.ready && m.ok ? html`<div class="sub">Choose a starting weight for ${m.report.unresolvedConflicts} exercise(s) first.</div>` : ''}
      ${source.kind === 'imported backup' ? importControl('Use a different backup file') : ''}
    </div>`);
  app.querySelectorAll('[data-merge]').forEach(cb => cb.onchange = () => renderPreview(kv, source, { ...decisions, merges: { ...decisions.merges, [cb.dataset.merge]: cb.checked } }));
  app.querySelectorAll('[data-ex]').forEach(rb => rb.onchange = () => renderPreview(kv, source, { ...decisions, carryover: { ...decisions.carryover, [rb.dataset.ex]: rb.value } }));
  wireImport();
  const btn = document.getElementById('commit');
  btn.onclick = async () => {
    btn.disabled = true; btn.textContent = 'Saving…';
    try { await commitMigration(m, { sourceKv: kv, source: source.kind }); await renderData(); }
    catch (e) { errorCard('Migration was not saved', e.message); btn.disabled = false; btn.textContent = 'Commit migration'; }
  };
}

/* ---------- migrated data view ---------- */
async function renderData() {
  const { meta, data, invalid } = await loadAll();
  data.routines.sort((a, b) => a.order - b.order); data.sequences.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const ex = new Map(data.exercises.map(e => [e.id, e]));
  const carry = new Map(data.importedWeights.filter(w => w.selectedForCarryover).map(w => [w.exerciseId, w]));
  const routineName = new Map(data.routines.map(r => [r.id, r.name]));
  const stepName = s => s === 'rest' ? 'Rest' : s === 'none' ? 'Open' : routineName.get(s) || 'Deleted';
  show(html`
    <div class="card"><b>v2 data on this device</b>
      <div class="sub">Migrated from ${meta.source || 'v1'} on ${new Date(meta.migratedFrom.at).toLocaleString()} · schema v${meta.schemaVersion}</div>
      <div class="sub">${Object.entries(data).map(([k, v]) => `${v.length} ${k}`).join(' · ')}</div></div>
    ${invalid.length ? html`<div class="card error"><b>${invalid.length} invalid record(s) set aside</b><ul>${invalid.map(q => html`<li>${q.store}: ${q.why}</li>`)}</ul></div>` : ''}
    ${data.routines.map(r => html`<div class="card"><b>${r.name}</b>${r.slots.map(s => html`<div class="slot ${s.required ? '' : 'opt'}">
      <div class="slot-label">${s.num ? `${s.num} · ` : ''}${s.label}${s.required ? '' : ' (optional)'}</div>
      ${s.exerciseIds.map(id => { const e = ex.get(id); const w = carry.get(id); return html`<div class="ex"><span>${e ? e.name : 'Missing exercise'}</span><span class="w">${w ? fmtW(w.weight) : '—'}</span></div>`; })}</div>`)}</div>`)}
    ${data.sequences.map(s => html`<div class="card"><b>Sequence: ${s.name}</b><div class="sub">${s.steps.map(stepName).join(' → ')}</div></div>`)}
    <div class="card actions"><button class="btn" id="dlV2">⬇ Download v2 backup</button>
      <button class="btn danger" id="reset">Replace with another v1 backup…</button></div>`);
  document.getElementById('dlV2').onclick = async () => {
    try { download(`liftbuddy-v2-backup-${stamp()}.json`, await exportV2()); } catch (e) { errorCard('Backup failed, nothing was downloaded', e.message); }
  };
  document.getElementById('reset').onclick = async () => {
    const typed = prompt('This deletes the v2 data on this device (v1 is never touched). A v2 backup downloads first. Type REPLACE to continue.');
    if (typed !== 'REPLACE') return;
    try { download(`liftbuddy-v2-backup-${stamp()}.json`, await exportV2()); await clearV2(); renderEmpty(); }
    catch (e) { errorCard('Nothing was deleted', e.message); }
  };
}

/* ---------- service worker: offline shell + explicit update (§10) ---------- */
async function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  let reloading = false;
  const reg = await navigator.serviceWorker.register('sw.js', { scope: './' }); // scope stays /v2/
  const offer = w => {
    const box = document.getElementById('update');
    box.hidden = false;
    document.getElementById('updateBtn').onclick = () => w.postMessage({ type: 'SKIP_WAITING' });
  };
  if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting);
  reg.addEventListener('updatefound', () => {
    const w = reg.installing;
    w && w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) offer(w); });
  });
  // Reload only after the user chose to update (the new worker took control because of SKIP_WAITING).
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloading && !document.getElementById('update').hidden) { reloading = true; location.reload(); } });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
}

document.getElementById('build').textContent = BUILD;
registerSW().catch(e => errorCard('Offline support could not start', e.message));
boot().catch(e => errorCard('Startup failed', e.message));
