// Seeded random schedules (SCHEDULING_SPEC §12): 1,000 scenarios of 5–40 operations. After each one, exactly the
// invariants §4 marks for that operation are checked, against the oracle below: a second, separately written
// reading of §3.1 that shares no code with the engine. Replay one with LB_SEED=<n>.
import test from 'node:test';
import assert from 'node:assert/strict';
import { act, project, rollover, rolloverDue, canUndo, ticket, scheduleDay } from '../../v2/js/model/schedule.js';
import { addDays } from '../../v2/js/model/dates.js';
import { make, plan, PLAN, R, MON, st, sound, roll, log, ctx } from './lib/sched.js';

const DAYS = 45, PLANS = [PLAN(1), PLAN(2), PLAN(3)], TODAY_OK = ['assign', 'move', 'swap', 'clear', 'skip'];
const rng = seed => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

// Lists each numbering's free occurrences first, then deals them out to its unpinned dates.
function oracle(d, today) {
  const s = st(d), pend = s.pendingActivation, first = s.lastRolloverDate >= today ? addDays(s.lastRolloverDate, 1) : today;
  const pinned = Object.fromEntries(d.overrides.filter(o => !o.deleted).map(o => [o.date, o]));
  const queue = (planId, rev, from) => {
    const p = planId && d.sequences.find(x => x.id === planId), taken = Object.values(pinned).filter(o => o.consumes && o.consumes.rev === rev).map(o => o.consumes.n);
    return p ? Array.from({ length: DAYS + taken.length }, (_, i) => from + i).filter(n => !taken.includes(n)).map(n => ({ value: p.steps[n % p.steps.length], source: 'sequence', rev, occurrence: n })) : null;
  };
  const now = queue(s.sequenceId, s.rev, s.pointer), next = pend && queue(pend.sequenceId, pend.rev, pend.pointer);
  return Array.from({ length: DAYS }, (_, i) => {
    const date = addDays(first, i), q = pend && date >= pend.effectiveDate ? next : now;
    return pinned[date] ? { date, value: pinned[date].value, source: 'manual', kind: pinned[date].kind } : { date, ...(q ? q.shift() : { value: 'none', source: 'none' }) };
  });
}
const bare = d => ({ s: { ...st(d), scheduleVersion: 0, updatedAt: 0 }, r: d.dayrecords.map(r => ({ ...r, updatedAt: 0 })), o: d.overrides });
const slot = p => ({ value: p.value, source: p.source, rev: p.rev, occurrence: p.occurrence });

function always(before, after, today, what) { // I1, I4, I7, I10, I11 parts that hold for every operation
  sound(after);
  const got = project(after, today, scheduleDay(after, today), addDays(scheduleDay(after, today), DAYS - 1));
  assert.deepEqual(got, oracle(after, today), what + ': I1 projection');
  const seen = [...got.filter(p => p.source === 'sequence').map(p => `${p.rev}:${p.occurrence}`), ...after.overrides.filter(o => !o.deleted && o.consumes).map(o => `${o.consumes.rev}:${o.consumes.n}`)];
  assert.equal(new Set(seen).size, seen.length, what + ': I4');
  for (const r of before.dayrecords) assert.equal(after.dayrecords.find(x => x.id === r.id), r, what + ': I7');
  if (st(before).rev === st(after).rev) assert.ok(st(after).pointer >= st(before).pointer, what + ': I10');
  const live = st(after), derived = after.overrides.filter(o => !o.deleted && o.consumes && o.consumes.rev === live.rev && o.consumes.n >= live.pointer).map(o => o.consumes.n).sort((a, b) => a - b);
  assert.deepEqual(live.consumedAhead, derived, what + ': consumedAhead');
  assert.equal(live.scheduleVersion, st(before).scheduleVersion + 1, what + ': version');
  for (const o of before.overrides) { const x = after.overrides.find(y => y.id === o.id); if (!o.deleted && !x.deleted && x.kind === o.kind && x.actionId === o.actionId) assert.deepEqual(x.pinnedOver, o.pinnedOver, what + ': audit'); }
}

function scenario(seed, stats) {
  const rand = rng(seed), int = n => Math.floor(rand() * n), pick = a => a[int(a.length)], routines = [R.Push, R.Pull, R.Legs, R.Upper, R.Lower];
  const step = () => (rand() < 0.2 ? 'rest' : rand() < 0.12 ? 'none' : pick(routines));
  let today = MON, d = make({ plans: PLANS.map(p => plan(p, ...Array.from({ length: 1 + int(9) }, step))), active: rand() < 0.15 ? null : PLANS[0], pointer: int(12) });
  const when = () => addDays(today, int(16)), counts = o => o.overrides.filter(x => !x.deleted);
  let lastAction = null;
  for (let i = 0, n = 5 + int(36); i < n; i++) {
    const name = pick(['roll', 'roll', 'roll', 'log', 'assign', 'move', 'move', 'swap', 'clear', 'skip', 'shift', 'undo', 'undo', 'undoLast', 'revert', 'revert', 'activate', 'cancelActivation', 'editPlan', 'editPlan', 'deletePlan', 'restorePlan']);
    const what = `seed ${seed} step ${i} ${name}`, before = d;
    if (name === 'log') { // I2, I5: logging, now or for a past day, never moves the plan
      const date = addDays(today, -int(4)), routine = pick(['Push', 'Pull', 'Legs', 'Upper']);
      if (!d.sessions.some(s => s.date === date && s.routineId === R[routine])) d = log(d, date, routine, 1 + int(3));
      assert.deepEqual(oracle(d, today), oracle(before, today), what); assert.equal(st(d), st(before)); continue;
    }
    if (name === 'roll') {
      const n = 1 + int(10), to = addDays(today, n);
      for (let k = 1; k < n; k++) if (rand() < 0.5) { const p = oracle(d, today)[k]; if (p.value !== 'rest' && p.value !== 'none' && !d.sessions.some(s => s.date === p.date && s.routineId === p.value)) d = log(d, p.date, Object.keys(R).find(x => R[x] === p.value), 1 + int(3)); }
      const base = d; let daily = d; for (let k = 1; k <= n; k++) daily = roll(daily, addDays(today, k));
      d = roll(base, to); assert.deepEqual(bare(d), bare(daily), what + ': I9 all at once = daily'); assert.equal(rollover(d, ctx(to)), null, what + ': I9 again');
      always(base, d, to, what);
      const fresh = d.dayrecords.slice(base.dayrecords.length); assert.equal(fresh.length, n, what + ': one record a day');
      for (const r of fresh) if (r.outcome === 'missed' && r.source === 'sequence') { // I6, as §5.2 tracks it: never twice in a row
        const prev = d.dayrecords.filter(x => x.source === 'sequence' && x.outcome === 'missed' && x.date < r.date).at(-1);
        assert.ok(!prev || prev.rev !== r.rev || prev.occurrence !== r.occurrence, what + ': I6');
        assert.ok(!d.sessions.some(s => s.date === r.date && s.routineId === r.planned), what + ': I6 it was logged');
        assert.ok(st(d).rev !== r.rev || st(d).pointer > r.occurrence || oracle(d, to).some(p => p.rev === r.rev && p.occurrence === r.occurrence) || counts(d).some(o => o.consumes && o.consumes.rev === r.rev && o.consumes.n === r.occurrence), what + ': I6 still pending');
      }
      assert.equal(d.sessions, base.sessions); assert.equal(d.overrides.length, base.overrides.length); today = to; lastAction = null; stats.roll = (stats.roll || 0) + 1; continue;
    }
    const pins = counts(d).filter(o => o.date >= today), seqId = pick(PLANS), old = d.sequences.find(p => p.id === seqId);
    let args = {}, op = name;
    if (name === 'assign') args = { date: when(), value: rand() < 0.2 ? 'rest' : pick(routines) };
    if (name === 'move') args = { from: when(), to: when() };
    if (name === 'swap') args = { a: when(), b: when() };
    if (name === 'clear' || name === 'shift') args = { date: when() };
    if (name === 'revert') args = { date: pins.length ? pick(pins).date : when() };
    if (name === 'undo') args = { actionId: pins.length ? pick(pins).actionId : null };
    if (name === 'undoLast') { if (!lastAction) continue; op = 'undo'; args = { actionId: lastAction.id }; }
    if (name === 'activate') args = { sequenceId: seqId, row: int(old.steps.length), effectiveDate: rand() < 0.5 ? today : addDays(today, 1) };
    if (name === 'deletePlan' || name === 'restorePlan') args = { sequenceId: seqId };
    if (name === 'editPlan') {
      let rows = old.steps.map((s, from) => ({ from, step: s }));
      for (let k = 1 + int(3); k--;) { const at = int(rows.length + 1), kind = int(4); const good = () => (rand() < 0.2 ? 'rest' : pick(routines));
        if (kind === 0) rows.splice(at, 0, { from: null, step: good() }); else if (kind === 1 && rows.length > 1) rows.splice(int(rows.length), 1);
        else if (kind === 2) { const [x] = rows.splice(int(rows.length), 1); rows.splice(at, 0, x); } else { const j = int(rows.length); rows[j] = { ...rows[j], step: good() }; } }
      args = { sequenceId: seqId, rows, startRow: int(rows.length) };
    }
    let r;
    try { const c = ctx(today, { expect: ticket(d, today) }); r = act(d, op, args, c); r.actionId = c.actionId; }
    catch (e) { if (e.name !== 'ScheduleError') { e.message = what + ': ' + e.message; throw e; } assert.equal(d, before); assert.notEqual(e.code, 'stale', what); stats.refused = (stats.refused || 0) + 1; continue; }
    d = r.data; stats[name] = (stats[name] || 0) + 1;
    always(before, d, today, what);
    assert.deepEqual([d.sessions, d.entries, d.dayrecords], [before.sessions, before.entries, before.dayrecords], what + ': I7 I8');
    const a = oracle(before, today), b = oracle(d, today);
    if (TODAY_OK.includes(op)) { // I2, I5, I11
      const named = op === 'move' ? [args.from, args.to] : op === 'swap' ? [args.a, args.b] : op === 'skip' ? counts(d).filter(o => o.actionId === r.actionId).map(o => o.date) : [args.date];
      a.forEach((p, k) => { if (!named.includes(p.date)) assert.deepEqual(b[k], p, `${what}: I2 ${p.date}`); });
      assert.deepEqual(r.changedDates, [], what); assert.equal(st(d).pointer, st(before).pointer, what + ': I5');
      if (op === 'move' || op === 'swap') { const v = (l, x) => l.find(p => p.date === x).value; assert.equal(v(b, named[1]), v(a, named[0]), what + ': arrives'); }
      lastAction = { id: r.actionId, view: a };
    } else if (op === 'shift') { // I3
      const at = a.findIndex(p => p.date >= args.date && p.source !== 'manual'), E = st(d).pendingActivation;
      b.slice(0, at).forEach((p, k) => assert.deepEqual(p, a[k], what + ': I3 before')); assert.deepEqual([b[at].value, b[at].kind], ['rest', 'shift'], what);
      const inside = p => p.source === 'sequence' && (!E || (p.date >= E.effectiveDate) === (a[at].date >= E.effectiveDate));
      const was = a.slice(at).filter(inside).map(slot), now = b.slice(at + 1).filter(inside).map(slot); assert.deepEqual(now, was.slice(0, now.length), what + ': I3');
      assert.equal(st(d).pointer, st(before).pointer, what + ': I5'); lastAction = { id: r.actionId, view: a };
    } else if (op === 'undo') {
      if (name === 'undoLast') assert.deepEqual(b.map(slot), lastAction.view.map(slot), what + ': exact restore');
      for (const o of before.overrides) if (o.actionId === args.actionId && !o.deleted) { const x = d.overrides.find(y => y.id === o.id); assert.ok(o.prior ? x.value === o.prior.value && !canUndo(d, today, x) : x.deleted, what); }
      assert.equal(st(d).pointer, st(before).pointer, what + ': I5'); lastAction = null;
    } else lastAction = null;
    if (['revert', 'undo'].includes(op)) { const gone = before.overrides.filter(o => op === 'undo' ? o.actionId === args.actionId : o.date === args.date).map(o => o.date);
      const moved = a.filter((p, k) => !gone.includes(p.date) && (p.value !== b[k].value || p.source !== b[k].source)).map(p => p.date);
      assert.equal(r.needsPreview, moved.length > 0, what + ': only as previewed'); assert.equal(st(d).pointer, st(before).pointer, what + ': I5'); }
    if (['deletePlan', 'restorePlan'].includes(op)) assert.deepEqual(b, a, what + ': I2');
    if (!['undo', 'revert'].includes(op)) for (const o of counts(before)) { const x = d.overrides.find(y => y.id === o.id); if (x.actionId === o.actionId) assert.deepEqual([x.date, x.value, x.deleted], [o.date, o.value, false], what + ': I11'); }
    if (op === 'editPlan') editRules(before, d, args, old, a, b, today, what);
    assert.deepEqual(r.after, project(d, today, scheduleDay(d, today), addDays(scheduleDay(d, today), 13)), what + ': preview = result');
  }
}
// §7.2: the next step keeps its row, and so does every step a pin already used, in the same order of use.
function editRules(before, after, { rows, startRow }, old, a, b, today, what) {
  const len = old.steps.length, unchanged = rows.length === len && rows.every((r, i) => r.from === i && r.step === old.steps[i]);
  for (const [was, now] of [[st(before), st(after)], [st(before).pendingActivation, st(after).pendingActivation]]) {
    if (!was || was.sequenceId !== old.id) { if (was) assert.equal(was.rev, now.rev, what); continue; }
    if (unchanged) { assert.equal(was.rev, now.rev, what); continue; }
    assert.ok(now.rev >= st(before).nextRev, what + ': a revision nobody used');
    const pins = before.overrides.filter(o => !o.deleted && o.consumes && o.consumes.rev === was.rev), taken = pins.map(o => o.consumes.n);
    let n = was.pointer; const free = []; while (free.length < len * 3) { if (!taken.includes(n)) free.push(n); n++; }
    const survives = m => rows.findIndex(r => r.from === m % len), anchor = free.find(m => survives(m) >= 0) ?? (() => { let m = was.pointer; for (let k = 0; k < 400; k++, m++) if (!taken.includes(m) && survives(m) >= 0) return m; return null; })();
    assert.equal(now.pointer, anchor === null ? startRow : survives(anchor), what + ': the next step');
    for (const o of pins) {
      const x = after.overrides.find(y => y.id === o.id);
      if (o.consumes.n < was.pointer) { assert.equal(x, o, what + ': a spent pin was touched'); continue; }
      const row = survives(o.consumes.n);
      if (anchor === null || row < 0 || o.consumes.n < anchor) { assert.equal(x.consumes, null, what); continue; }
      const uses = (from, to, hit) => { let k = 0; for (let m = from; m <= to; m++) if (hit(m)) k++; return k; };
      assert.equal(x.consumes.n % rows.length, row, what + ': same row');
      assert.equal(uses(now.pointer, x.consumes.n, m => m % rows.length === row), uses(anchor, o.consumes.n, m => m % len === o.consumes.n % len), what + ': same use of it');
    }
  }
  if (![st(before).sequenceId, (st(before).pendingActivation || {}).sequenceId].includes(old.id)) assert.deepEqual(b, a, what + ': a plan not in use');
}

test('1,000 seeded schedules keep every invariant §4 marks', () => {
  const stats = {}, only = process.env.LB_SEED;
  for (let seed = only ? +only : 1, end = only ? +only : 1000; seed <= end; seed++) scenario(seed, stats);
  if (only) return;
  for (const n of ['roll', 'assign', 'move', 'swap', 'clear', 'skip', 'shift', 'undo', 'undoLast', 'revert', 'activate', 'cancelActivation', 'editPlan', 'deletePlan', 'restorePlan']) assert.ok(stats[n] >= 50, `${n} ran only ${stats[n] || 0} times`);
  if (process.env.LB_STATS) console.log(JSON.stringify(stats));
});
