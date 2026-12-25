// LiftBuddy v2: boot, the writer fence, first-run migration, and drawing the app's screens (ui/screens.js).
import { openV2, inspectV2, loadAll, loadWeek, loadDay, rolloverNow, pruneDrafts, readV1, parseV1Backup, writeScratch, readScratch, commitMigration, exportV2, exportV2Raw, clearIfMatches, parseV2Backup, importV2, ensureDevice, setFence, setOnBlocked, DbError } from './db.js';
import { browserFence } from './fence-env.js';
import { migrateV1 } from './migrate/v1-to-v2.js';
import { toKey, isDateKey } from './model/dates.js';
import { weekFrom } from './model/week.js';
import { recall } from './model/carryover.js';
import { html, raw } from './ui/html.js';
import * as ui from './ui/screens.js';

const app = document.getElementById('app');
const BUILD = document.querySelector('meta[name="lb-build"]')?.content || 'dev';
const setupTop = document.getElementById('top').innerHTML;
// Setup, safe mode and other states without a screen of their own. A screen that's still loading must not draw over them.
const show = h => { screen = null; drawing++; frame('setup', setupTop, ''); app.innerHTML = String(h); };
function frame(view, top, nav) { document.body.dataset.view = view; $('top').innerHTML = String(top); $('nav').innerHTML = String(nav); }
const fmtW = w => (w === null || w === undefined ? '—' : `${w} lb`);
const $ = id => document.getElementById(id);
let screen = null, drawing = 0; // the options of the app screen that's showing (null = none), and a count of draws

/* ---------- durability: visible errors, never a blank page (§8 rules 7, 8) ---------- */
function errorCard(title, detail) {
  $('errors').insertAdjacentHTML('beforeend', String(html`<div class="card error" role="alert"><b>${title}</b><div class="sub pre">${detail}</div></div>`));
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

// Recovery exports are raw copies for rescue, named so they're never mistaken for a normal backup.
async function recoveryV1() {
  const v1 = await readV1();
  if (!v1) throw new Error('No v1 data on this device.');
  download(`liftbuddy-RECOVERY-v1-raw-${stamp()}.json`, { format: 'liftbuddy-backup', formatVersion: 1, recovery: true,
    records: Object.entries(v1.kv).map(([key, value]) => ({ key, value })) });
}
async function recoveryV2() {
  download(`liftbuddy-RECOVERY-v2-raw-${stamp()}.json`, { ...(await exportV2Raw()), recovery: true });
}

/* ---------- the writer fence (ROLLBACK_SPEC §2.1): boot only continues in a tab that may save ---------- */
const READ_ONLY = {
  checking: ['Checking for updates…', 'You can save as soon as this finishes.'],
  waiting: ['LiftBuddy is still open in another tab or window', 'Close it to continue. Nothing can be saved here until then.'],
  'needs-online': ['Connect to the internet once', 'This version needs to check in before it can save on this device. It continues by itself when you\'re online.'],
  obsolete: ['LiftBuddy was updated. Reload.', 'This tab has an older version, so it can\'t save anymore.'],
  updated: ['LiftBuddy was updated. Reload.', 'A newer version is running in another tab, so this one can\'t save anymore.'],
  finishing: ['Finishing up…', 'Saving what was in progress.'],
  paused: ['Paused', 'Reload to continue.'],
  unavailable: ['LiftBuddy can\'t save in this browser', 'It can\'t make sure only one version is saving. Your data hasn\'t been changed.'],
};
let slowCheck = 0;
function fenceState(state, detail) {
  clearTimeout(slowCheck);
  $('saving').textContent = fence.isWriter() ? 'saving on' : 'saving off';
  $('saving').dataset.state = state;
  if (state === 'writer') return boot().catch(e => errorCard('Startup failed', e.message));
  if (state === 'save-failed') { boot().catch(() => {}); return errorCard('Unsaved work couldn\'t be saved', `${detail && detail.message || detail}. This tab stays open until it can be.`); }
  if (state === 'checking') { slowCheck = setTimeout(() => readOnly(state), 600); return; } // normally instant: don't flash it
  readOnly(state, detail);
}
// What's already saved stays visible; nothing that writes is offered.
async function readOnly(state, detail) {
  const [title, text] = READ_ONLY[state];
  if (preview) { sourceGen++; preview = null; importing = 0; } // a pending preview can't be committed from here
  const notice = html`<div class="card error" role="alert" id="readOnly" data-state="${state}"><b>${title}</b><div class="sub">${text}</div>
    ${detail ? html`<div class="sub">${detail.message || String(detail)}</div>` : ''}
    ${['obsolete', 'updated', 'paused'].includes(state) ? html`<button class="btn primary" id="reloadBtn">Reload</button>` : ''}
    ${state === 'unavailable' ? html`<button class="btn" id="rawV2">⬇ Recovery copy of v2 data (raw)</button><button class="btn" id="rawV1">⬇ Recovery copy of v1 data (raw)</button>` : ''}</div>`;
  const still = () => fence.state === state;
  let drawn = false;
  try { drawn = (await inspectV2()).state === 'migrated' && still() && await renderData({ notice, still }); } catch {} // no readable data here: the notice alone
  if (!still()) return;
  if (!drawn) show(notice);
  wireNotice();
}
function wireNotice() {
  if ($('reloadBtn')) $('reloadBtn').onclick = () => location.reload();
  if ($('rawV2')) $('rawV2').onclick = () => recoveryV2().catch(err => errorCard('Could not read v2 data', err.message));
  if ($('rawV1')) $('rawV1').onclick = () => recoveryV1().catch(err => errorCard('Could not read v1 data', err.message));
}

/* ---------- boot: route on what storage actually holds ---------- */
async function boot() {
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  let st;
  try { await openV2(); st = await inspectV2(); if (st.state === 'migrated') await ensureDevice(); }
  catch (e) {
    if (e.kind === 'not-writer') return; // this tab was asked to stop meanwhile; its notice is already showing
    return safeMode(e.kind === 'upgrade' ? 'your data couldn\'t be updated for this version' : e.kind === 'unsupported' ? 'this data needs a newer version' : 'v2 storage couldn\'t be opened', e);
  }
  if (st.state === 'migrated') { await settleDays(); pruneDrafts().catch(() => {}); return renderData(); } // an abandoned draft can go next time
  if (st.state === 'unsupported') return safeMode('this data needs a newer version', new Error('This device\'s data was saved by a newer version of LiftBuddy. Reload to update'));
  if (st.state === 'inconsistent' && st.counts.meta) return safeMode('the v2 migration record is damaged', new Error(st.problems.join('; ')));
  if (st.state === 'inconsistent') return safeMode('v2 storage holds records but no migration record',
    new Error(`Found ${Object.entries(st.counts).filter(([n, c]) => c && n !== 'import_v1').map(([n, c]) => `${c} ${n}`).join(', ')}. The app won't migrate or restore over them`));
  if (st.scratch) { // an import that was started but not committed
    const scratch = await readScratch();
    return startPreview(scratch.kv, { kind: 'imported backup', exportedAt: scratch.info && scratch.info.exportedAt });
  }
  let v1;
  try { v1 = await readV1(); }
  catch (e) { return v1ReadFailed(e); }
  if (v1 && Object.keys(v1.kv).length) return startPreview(v1.kv, { kind: 'this device' });
  renderEmpty();
}

function safeMode(title, e) {
  show(html`<div class="card error" role="alert" id="safeMode"><b>Safe mode: ${title}</b>
    <div class="sub">${e instanceof DbError ? e.message : String(e && e.message || e)}. Nothing will be written. Your v1 data is untouched.</div>
    <div class="sub">Recovery copies are raw rescue files, not normal backups.</div>
    <button class="btn" id="rawV2">⬇ Recovery copy of v2 data (raw)</button>
    <button class="btn" id="rawV1">⬇ Recovery copy of v1 data (raw)</button></div>`);
  $('rawV2').onclick = () => recoveryV2().catch(err => errorCard('Could not read v2 data', err.message));
  $('rawV1').onclick = () => recoveryV1().catch(err => errorCard('Could not read v1 data', err.message));
}

function v1ReadFailed(e) {
  show(html`<div class="card error" role="alert" id="v1ReadFailed"><b>Couldn't read this device's v1 data</b>
    <div class="sub">${e.message}</div>
    <div class="sub">This isn't the same as having no data, so nothing is offered to migrate or restore. Nothing was written. Close other LiftBuddy tabs and try again.</div>
    <button class="btn primary" id="retryV1">Try again</button></div>`);
  $('retryV1').onclick = () => boot().catch(err => errorCard('Startup failed', err.message));
}

/* ---------- empty origin: import a v1 backup (R5) or restore a v2 backup ---------- */
function importControl(label = 'Import v1 backup file') {
  return html`<label class="btn file">${label}<input type="file" id="importFile" accept="application/json,.json" hidden></label>`;
}
// Choosing a source file invalidates the current preview at once (Commit disabled before any await).
// Each import carries a generation: a slower, older read never installs a preview or writes scratch
// after a newer import, or after a migration has been committed. While an import is active
// (`importing` = its generation) no decision, recompute or Commit can act on the previous source.
let sourceGen = 0, committed = false, importing = 0;
const stale = my => my !== sourceGen || committed;
function resetImports() { sourceGen++; importing = 0; committed = false; preview = null; } // after a verified Replace
function wireImport() {
  const input = $('importFile');
  if (!input) return;
  input.onchange = async () => {
    const f = input.files[0]; input.value = ''; if (!f) return; // cleared so the same file can be chosen again
    if (preview && preview.committing) return;
    const my = ++sourceGen;
    importing = my;
    if (preview) {
      preview.gen++; preview.pending = true; preview.result = null; // any in-flight recompute is now stale
      const btn = $('commit'); if (btn) { btn.disabled = true; btn.textContent = 'Reading file…'; }
      app.querySelectorAll('[data-merge], [data-ex]').forEach(i => { i.disabled = true; });
    }
    try {
      const { kv, exportedAt, appVersion } = parseV1Backup(await f.text());
      if (stale(my)) return;
      await writeScratch(kv, { exportedAt, appVersion, fileName: f.name });
      if (stale(my)) return;
      importing = 0;
      await startPreview(kv, { kind: 'imported backup', exportedAt });
    } catch (e) {
      if (stale(my)) return;
      importing = 0;
      errorCard('Nothing was imported', e.message);
      if (preview) recompute(); // back to the previous source's preview
    }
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
  const r = $('restoreFile');
  r.onchange = async () => {
    const f = r.files[0]; r.value = ''; if (!f) return;
    try { await importV2(parseV2Backup(await f.text())); }
    catch (e) { return errorCard('Nothing was restored', e.message); }
    try { await settleDays(); await renderData(); }
    catch (e) { errorCard('The backup was restored, but this screen failed to draw', e.message + '. Reload to see your data.'); }
  };
}

/* ---------- migration preview + owner decisions (O4, O8, O9) ----------
   One authoritative state per preview. Every change bumps `gen`; a computation only
   renders if it is still the latest, Commit is disabled while one is pending, and
   Commit recomputes from the authoritative state instead of trusting what's on screen. */
let preview = null;
function startPreview(kv, source) {
  preview = { kv, source, today: toKey(new Date()), now: Date.now(), decisions: { merges: {}, carryover: {} }, gen: 0, result: null, pending: false, committing: false };
  return recompute();
}
const compute = p => migrateV1(p.kv, { today: p.today, now: p.now, decisions: structuredClone(p.decisions) });
async function recompute() {
  const p = preview, gen = ++p.gen;
  p.pending = true; p.result = null;
  const btn = $('commit'); if (btn) { btn.disabled = true; btn.textContent = 'Updating…'; }
  const m = await compute(p);
  if (p !== preview || gen !== p.gen || importing) return; // superseded by a newer change or a file being read
  p.pending = false; p.result = m;
  renderPreview(m);
}
function decide(kind, key, value) {
  if (!preview || preview.committing || importing) return;
  preview.decisions[kind][key] = value;
  recompute();
}

function renderPreview(m) {
  const { source } = preview;
  const merges = m.proposals.merges, conflicts = m.proposals.conflicts;
  show(html`
    <div class="card"><b>Migration preview</b>
      <div class="sub">Source: ${source.kind}${source.exportedAt ? html` (exported ${source.exportedAt})` : ''}. Nothing is written until you tap Commit.</div></div>
    ${m.blockers.length ? html`<div class="card error"><b>Can't migrate yet</b><ul>${m.blockers.map(b => html`<li>${b}</li>`)}</ul></div>` : ''}
    <div class="card"><b>Checks</b><table class="checks">${m.report.checks.map(c => html`<tr class="${c.ok ? 'ok' : 'bad'}"><td>${c.ok ? '✓' : '✗'}</td><td>${c.name}</td><td>${c.actual}/${c.expected}</td></tr>`)}</table></div>
    ${merges.length ? html`<div class="card"><b>Exercise merges (O8)</b>
      <div class="sub">Merged exercises share one history. Same-name lifts are ticked by default; look-alikes never are.</div>
      ${merges.map(p => html`<label class="row ${p.contradicted ? 'bad' : ''}"><input type="checkbox" data-merge="${p.id}" ${p.accepted ? raw('checked') : ''}>
        <span>${p.names.join(' ⇄ ')}<span class="sub"> · ${p.reason}${p.routines ? ` (${p.routines.join(', ')})` : ''}</span>
        ${p.contradicted ? html`<span class="sub warn"> · Unticked, but other ticked merges join these anyway. Tick this, or untick a merge that links them.</span>` : ''}</span></label>`)}</div>` : ''}
    ${m.report.exerciseGroups.length ? html`<div class="card" id="mergeResult"><b>Resulting merged exercises</b>
      ${m.report.exerciseGroups.map(g => html`<div class="slot"><div class="slot-label">${g.name}</div>
        <div class="sub">${g.members.map(x => `${x.name} (${x.routine})`).join(' · ')}</div></div>`)}</div>` : ''}
    ${conflicts.length ? html`<div class="card"><b>Starting weights to choose (O9)</b>
      <div class="sub">These exercises have different saved values. Pick the one to start from; every value is kept as an undated imported weight.</div>
      ${conflicts.map(c => html`<fieldset><legend>${c.exerciseName}</legend>${c.options.map(o => html`<label class="row">
        <input type="radio" name="c-${c.exerciseId}" data-ex="${c.exerciseId}" value="${o.id}" ${c.chosen === o.id ? raw('checked') : ''}>
        <span>${fmtW(o.weight)}<span class="sub"> · ${o.sourceKind === 'weights' ? 'saved weight' : 'last session'} · ${o.sourceKey}</span></span></label>`)}</fieldset>`)}</div>` : ''}
    <details class="card" id="routinePreview"><summary><b>Routines as they'll be created</b></summary>
      ${routinesView(m.records.routines, new Map(m.records.exercises.map(e => [e.id, e])), () => '—')}</details>
    <div class="card"><b>Will create</b><div class="sub">${Object.entries(m.report.counts).filter(([, v]) => v).map(([k, v]) => `${v} ${k}`).join(' · ')}</div>
      ${m.notes.length ? html`<details><summary>${m.notes.length} notes</summary><ul>${m.notes.map(n => html`<li>${n}</li>`)}</ul></details>` : ''}</div>
    <div class="card actions">
      <button class="btn primary" id="commit" ${m.ready ? '' : raw('disabled')}>Commit migration</button>
      ${!m.ready && m.ok && m.report.unresolvedConflicts ? html`<div class="sub">Choose a starting weight for ${m.report.unresolvedConflicts} exercise(s) first.</div>` : ''}
      ${!m.ready && m.ok && m.report.contradictions ? html`<div class="sub">Resolve the highlighted merge first.</div>` : ''}
      ${source.kind === 'imported backup' ? importControl('Use a different backup file') : ''}
    </div>`);
  app.querySelectorAll('[data-merge]').forEach(cb => cb.onchange = () => decide('merges', cb.dataset.merge, cb.checked));
  app.querySelectorAll('[data-ex]').forEach(rb => rb.onchange = () => decide('carryover', rb.dataset.ex, rb.value));
  wireImport();
  $('commit').onclick = commitClicked;
}

async function commitClicked() {
  const p = preview, btn = $('commit');
  if (!p || importing || p.pending || p.committing || !p.result || !p.result.ready) return;
  p.committing = true; btn.disabled = true; btn.textContent = 'Saving…';
  app.querySelectorAll('input').forEach(i => { i.disabled = true; });
  try {
    // Commit exactly what the latest decisions produce (deterministic: same kv, today, now).
    const m = await compute(p);
    if (!m.ready) throw new Error('The migration is no longer ready; nothing was written.');
    await commitMigration(m, { sourceKv: p.kv, source: p.source.kind });
  } catch (e) {
    errorCard('Migration was not saved', e.message);
    p.committing = false; renderPreview(p.result);
    return;
  }
  preview = null; committed = true;
  try { await settleDays(); await renderData(); }
  catch (e) { errorCard('The migration was saved, but this screen failed to draw', e.message + '. Reload to see your data.'); }
}

/* ---------- the app's screens ---------- */
const { routinesView } = ui;
// Settles past days (SCHEDULING_SPEC §5.1). If they can't be, Week and the logging gate (G1) both say so.
async function settleDays() {
  try { await rolloverNow(); } catch (e) { if (e.kind !== 'not-writer' && e.kind !== 'damaged' && e.code !== 'damaged') errorCard('The schedule couldn\'t be updated', e.message); }
}
async function build(route, readOnly) {
  if (route.name === 'week') {
    try { return ui.weekScreen(await loadWeek(isDateKey(route.date) ? route.date : undefined)); }
    catch (e) { if (e.kind !== 'damaged') throw e; return { title: 'Week', tab: 'week', top: setupTop, body: html`${ui.trouble('The saved schedule has a problem', e.message + '\nNothing was changed.')}<a class="btn" href="#settings">Settings and backup</a>` }; }
  }
  if (route.name === 'day') {
    try { return ui.dayScreen(await loadDay(route.date, route.routineId)); } catch (e) { if (!e.code && !(e instanceof TypeError)) throw e; return ui.dayTrouble(isDateKey(route.date) ? route.date : '', e); }
  }
  if (route.name === 'history') return ui.historyScreen();
  const all = await loadAll(), { data } = all;
  data.routines.sort((a, b) => a.order - b.order); data.sequences.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  return route.name === 'plan' ? ui.planScreen(data) : route.name === 'library' ? ui.libraryScreen(data, recall(data)) : ui.settingsScreen(all, readOnly);
}
// `notice` = read-only: nothing that writes is offered. @returns false if `still()` says it's no longer wanted.
async function renderData(opts = {}) {
  const { notice = '', still = () => true } = opts, my = ++drawing, route = ui.parseRoute(location.hash), was = document.body.dataset.at, focus = document.activeElement && document.activeElement.id;
  screen = opts;
  let v; try { v = await build(route, !!notice); } catch (e) { if (my === drawing) screen = null; throw e; }
  if (!still()) return false;
  if (my !== drawing) return true; // a newer draw has it
  frame(route.name, v.top, ui.nav(v.tab)); app.innerHTML = String(html`${notice}${v.body}`);
  document.title = `${v.title} · LiftBuddy`; document.body.dataset.at = location.hash;
  if (was !== location.hash) window.scrollTo(0, 0); else if (focus && $(focus)) $(focus).focus({ preventScroll: true });
  wireNotice();
  document.querySelectorAll('[data-week]').forEach(b => { b.onclick = () => goWeek(b.dataset.week, b.id); });
  if ($('dlV2')) $('dlV2').onclick = async () => {
    try { download(`liftbuddy-v2-backup-${stamp()}.json`, await exportV2()); } catch (e) { errorCard('Backup failed, nothing was downloaded', e.message); }
  };
  if ($('reset')) $('reset').onclick = startReplace;
  return true;
}
const redraw = () => (screen ? renderData(screen).catch(e => errorCard('This screen failed to draw', e.message)) : null);
// Other weeks replace the address instead of adding to it, so Back leaves Week in one step. This week has no date in it,
// so it's still this week after midnight.
async function goWeek(date, id) {
  const today = toKey(new Date()); history.replaceState(null, '', !date || weekFrom(date, today) === weekFrom(null, today) ? '#week' : `#week/${date}`);
  await redraw(); if ($(id)) $(id).focus({ preventScroll: true });
}
window.addEventListener('hashchange', redraw);

// The day can change while the app is open or in the background: settle and redraw at midnight and whenever it's back in view.
let midnight = 0;
async function refresh() {
  clearTimeout(midnight);
  const n = new Date(); midnight = setTimeout(refresh, new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1, 0, 0, 1) - n);
  if (!screen) return;
  if (fence.isWriter()) await settleDays();
  if (['week', 'day'].includes(ui.parseRoute(location.hash).name)) await redraw(); // the others don't show dates, and Settings may be waiting for a file
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });

// Replacing deletes v2 data, so a started download isn't enough: the owner picks the backup file
// they just saved, and it must parse and match this device's data exactly before anything is deleted.
async function startReplace() {
  if (prompt('This deletes the v2 data on this device (v1 is never touched). Type REPLACE to continue.') !== 'REPLACE') return;
  let current;
  try { current = await exportV2(); download(`liftbuddy-v2-backup-${stamp()}.json`, current); }
  catch (e) { return errorCard('Nothing was deleted', 'The backup could not be made: ' + e.message); }
  $('replaceStep').innerHTML = String(html`<div class="card" id="confirmReplace"><b>Confirm your backup first</b>
    <div class="sub">A v2 backup was downloaded. Choose that file here. It's checked against this device's data, and only if it matches is the data deleted.</div>
    <label class="btn danger file">Choose the backup file<input type="file" id="confirmFile" accept="application/json,.json" hidden></label>
    <button class="btn" id="cancelReplace">Cancel</button></div>`);
  $('cancelReplace').onclick = () => { $('replaceStep').innerHTML = ''; };
  $('confirmFile').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try {
      await clearIfMatches(parseV2Backup(await f.text())); // compare + delete in one transaction
    } catch (err) { return errorCard('Nothing was deleted', err.message); }
    resetImports();
    renderEmpty();
  };
}

/* ---------- service worker: offline shell + explicit update (§10) ---------- */
async function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  let updateRequested = false, reloading = false;
  // First visit: the new worker claims this page (clients.claim), which also fires controllerchange.
  // That isn't an update, so it's ignored.
  let hadController = !!navigator.serviceWorker.controller;
  const reg = await navigator.serviceWorker.register('sw.js', { scope: './' }); // scope stays /v2/
  const offer = w => {
    $('update').hidden = false;
    $('updateBtn').onclick = () => { updateRequested = true; w.postMessage({ type: 'SKIP_WAITING' }); };
  };
  if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting);
  reg.addEventListener('updatefound', () => {
    const w = reg.installing;
    // An update only if a worker already controlled the page when this install began. Checking at
    // 'installed' instead races with the first worker's clients.claim() (seen in WebKit).
    const isUpdate = !!navigator.serviceWorker.controller;
    w && isUpdate && w.addEventListener('statechange', () => { if (w.state === 'installed') offer(w); });
  });
  // Reload only in the tab that asked for the update. Another tab that sees the new worker take over
  // keeps running and is told to reload when ready (draft-safe updates are a Phase 3 gate).
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) { hadController = true; return; }
    if (updateRequested) { if (!reloading) { reloading = true; location.reload(); } return; }
    $('update').hidden = false;
    $('update').querySelector('.sub').textContent = 'A new version was activated in another tab. Reload when you\'re ready.';
    $('updateBtn').onclick = () => location.reload();
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
}

$('build').textContent = BUILD;
registerSW().catch(e => errorCard('Offline support could not start', e.message));
setOnBlocked(() => show(html`<div class="card error" role="alert" id="blocked"><b>Close other LiftBuddy tabs</b>
  <div class="sub">Another tab has an older version of the database open. This continues by itself when it's closed.</div></div>`));
const fence = browserFence({ build: BUILD, onState: fenceState });
setFence(fence);
fence.start();
refresh();
