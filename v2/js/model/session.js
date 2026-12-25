// Logging a workout (TECHNICAL_ARCHITECTURE §5, §5.1). Pure and synchronous, so it runs inside one database transaction.
//
// `data`: { routines, exercises, sessions, entries, drafts, importedWeights } in the stores' own shape. Every write
// returns { changes, ... } with only the records to put (`changes: null` = nothing to do) and never touches its input.
// Refusals are thrown as LogError with a `code`:
//   weight       not a weight that can be entered          covered  the slot already has an entry
//   alternative  not one of this slot's exercises          stale    what the screen showed has changed since, or the
//                                                                  action was cancelled or replaced by a newer one
//   slot, missing, empty, future                           damaged  this workout's saved records have a problem
import { isDateKey, addDays } from './dates.js';
import { isUuid, uuidv5Sync, NS } from './ids.js';
import { validateRecord } from './validate.js';
import { validateDataset } from './dataset.js';
import { loggingProblems } from './schedule.js';
import { recall } from './carryover.js';

export class LogError extends Error {
  constructor(code, message) { super(message); this.name = 'LogError'; this.code = code; }
}
const no = (code, message) => { throw new LogError(code, message); };
const live = r => !!r && !r.deleted;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/* ---------------- weight input (O11, Q-H) ---------------- */

export const MAX_WEIGHT = 2000, STEP = 5;
const cents = n => Math.round(n * 100) / 100;
const inLimits = w => w >= 0 && w <= MAX_WEIGHT && cents(w) === w;

/** What the owner typed → a number, or null for a blank field. */
export function parseWeight(text) {
  const t = String(text ?? '').trim();
  if (t === '') return null;
  if (!/^(\d+\.?\d{0,2}|\.\d{1,2})$/.test(t) || Number(t) > MAX_WEIGHT) no('weight', `Enter a weight from 0 to ${MAX_WEIGHT.toLocaleString('en-US')} lb, with up to two decimals.`);
  return Number(t);
}
/** − / + (dir −1 or 1). A blank field starts from the previous weight, or 0. A weight already past the limit never moves further out. */
export function stepWeight(current, previous, dir) {
  const from = current ?? previous ?? 0;
  if (dir > 0 && from >= MAX_WEIGHT) return from;
  return Math.min(MAX_WEIGHT, Math.max(0, cents(from + dir * STEP)));
}
const numbersIn = v => [v && v.weight, ...((v && v.sets) || []).map(s => s && s.weight)].filter(w => w !== undefined && w !== null);
/** True if these values hold a weight that's only acceptable when it's already on record, so the history is needed to tell. */
export const needsHistory = v => numbersIn(v).some(w => !inLimits(w));

// { weight } or { sets: [{ weight }] }, never both; null = blank. The limits are for new input only: a stored weight
// outside them (Q-H) is accepted unchanged. `known` gives the stored weights that apply.
function values({ weight, sets }, known) {
  const list = Array.isArray(sets) && sets.length ? sets.map(s => ({ weight: (s && s.weight) ?? null })) : null;
  const v = list ? { sets: list } : { weight: weight ?? null };
  if (needsHistory(v)) {
    const stored = known();
    for (const w of numbersIn(v)) if (typeof w !== 'number' || !(inLimits(w) || stored.includes(w))) no('weight', `Enter a weight from 0 to ${MAX_WEIGHT.toLocaleString('en-US')} lb, with up to two decimals.`);
  }
  return v;
}
const valuesOf = r => (r.sets && r.sets.length ? { sets: r.sets.map(s => ({ weight: s.weight ?? null })) } : { weight: r.weight ?? null });

/* ---------------- one workout: a routine on a date ---------------- */

/** The id of its session, whether or not there is one yet. */
export const workoutId = (date, routineId) => uuidv5Sync(NS.session, `${date}:${routineId}`);

// Everything that's saved for it, checked. The template is the session's own snapshot once there is one.
function workout(data, { date, routineId }) {
  if (!isDateKey(date) || !isUuid(routineId)) throw new TypeError('a workout is a date and a routine');
  // Entries are looked up under the workout's own id too: if their session is gone, a new one would silently adopt them.
  const sessions = (data.sessions || []).filter(s => s && s.date === date && s.routineId === routineId), ids = new Set([workoutId(date, routineId), ...sessions.map(s => s.id)]);
  const entries = (data.entries || []).filter(e => e && ids.has(e.sessionId));
  check(data, sessions, entries);
  const session = sessions[0] || null, routine = (data.routines || []).find(r => r.id === routineId && live(r));
  if (session && session.deleted) no('damaged', 'This workout was deleted.');
  if (!session && !routine) no('missing', 'That routine doesn\'t exist.');
  const from = session ? session.routineSnapshot : routine, id = `${date}:${routineId}`;
  const known = new Set((data.exercises || []).map(e => e && e.id));
  if (!from.slots.every(x => x.exerciseIds.every(id => known.has(id)))) no('damaged', 'This routine lists an exercise that doesn\'t exist.');
  const raw = (data.drafts || []).find(d => d && d.id === id), bad = raw ? validateRecord('drafts', raw) : null;
  return { data, date, routineId, session, entries, name: from.name, colorId: from.colorId, slots: from.slots,
    draftId: id, draft: raw && !bad ? raw : null, badDraft: bad ? { record: raw, why: bad } : null };
}
function check({ routines, exercises }, sessions, entries) {
  const wrong = loggingProblems({ routines, exercises, sessions, entries });
  if (wrong.length) no('damaged', 'This workout\'s saved records have a problem, so nothing was changed:\n' + wrong.slice(0, 10).join('\n'));
}
const inSlot = (w, slotId) => w.entries.filter(e => live(e) && e.slotId === slotId).sort((a, b) => a.completedAt - b.completedAt || (a.id < b.id ? -1 : 1));
// Draft slots that still fit the template. The others are dropped, with their weight: it belongs to its exercise (§5.1).
const fits = (w, slotId, d) => w.slots.some(s => s.id === slotId && s.exerciseIds.includes(d.exerciseId));
const draftSlots = w => Object.fromEntries(Object.entries(w.draft ? w.draft.slots : {}).filter(([id, d]) => fits(w, id, d)));

/** Required slots only; a slot counts once, however many entries it has. */
export function progress(slots, entries) {
  const covered = new Set(entries.filter(live).map(e => e.slotId)), required = slots.filter(s => s.required);
  return { done: required.filter(s => covered.has(s.id)).length, total: required.length };
}
/** 'planned' | 'missed' | 'partial' | 'complete' | 'finished' (ended early). Derived, never stored (§5). */
export function sessionStatus(session, entries, { date, today }) {
  const mine = live(session) ? entries.filter(e => live(e) && e.sessionId === session.id) : [];
  if (!mine.length) return date < today ? 'missed' : 'planned';
  const { done, total } = progress(session.routineSnapshot.slots, mine);
  return done === total ? 'complete' : session.finishedAt ? 'finished' : 'partial';
}

/**
 * What the Day screen shows (§5.1). Per slot: `entries` when it's covered, and `current`, the selected exercise and
 * its weight. On a covered slot `current` is an "Add another" being filled in, with its `action`; otherwise null.
 * `seen` is the slot's stored draft (null = none): ✓ passes it back, to show which one was on the screen.
 */
export function dayView(data, { date, routineId, today }) {
  const w = workout(data, { date, routineId }), memory = recall(data), drafts = draftSlots(w);
  const known = new Map(data.exercises.map(e => [e.id, e])), usable = id => { const e = known.get(id); return live(e) && !e.archived; };
  const slots = w.slots.map(s => {
    const entries = inSlot(w, s.id), d = drafts[s.id];
    const alternatives = s.exerciseIds.map(id => ({ exerciseId: id, name: known.get(id).name, archived: known.get(id).archived, last: memory.lastWeight(id) }));
    const open = s.exerciseIds.filter(usable), last = memory.lastExercise(routineId, s.id);
    const pick = entries.length ? (d && d.pendingEntryId ? d.exerciseId : null) : d ? d.exerciseId : open.includes(last) ? last : open[0] ?? null;
    const typed = !!d && (d.weight !== undefined || !!(d.sets && d.sets.length)), prev = pick && memory.lastWeight(pick);
    return { id: s.id, num: s.num, label: s.label, required: s.required, covered: entries.length > 0, entries, alternatives, seen: d ?? null,
      current: pick && { exerciseId: pick, ...(typed ? valuesOf(d) : { weight: prev ? prev.weight : null }), typed, ...(entries.length ? { action: d && d.pendingEntryId } : { unsaved: !!(d && d.pendingEntryId) }) } };
  });
  return { date, routineId, name: w.name, colorId: w.colorId, session: w.session, status: sessionStatus(w.session, w.entries, { date, today }),
    progress: progress(w.slots, w.entries), slots, skipped: memory.skipped,
    staleDraft: !!w.badDraft || Object.keys(drafts).length !== Object.keys(w.draft ? w.draft.slots : {}).length };
}

/* ---------------- writes ---------------- */

const slotFor = (w, slotId, exerciseId) => {
  const s = w.slots.find(x => x.id === slotId);
  if (!s) no('slot', 'This workout doesn\'t have that slot.');
  if (!s.exerciseIds.includes(exerciseId)) no('alternative', 'That exercise isn\'t one of this slot\'s choices.');
  return s;
};
// `add` is the id of an "Add another" action (startAdd), or nothing for the slot's first ✓. Naming the action is what
// tells a late retry of one addition from a new one: values and timing can't.
const slotState = (w, slotId, add) => {
  const covered = inSlot(w, slotId).length > 0, d = draftSlots(w)[slotId];
  if (covered && !add) no('covered', 'This exercise is already logged. Check the workout again.');
  if (add && !(covered && d && d.pendingEntryId === add)) no('stale', 'This addition was saved, cancelled or changed. Check the workout again.');
};
const lastOf = (data, exerciseId) => { const l = recall(data).lastWeight(exerciseId); return l ? numbersIn(l) : []; };
const draftOf = (w, slotId, exerciseId) => { const d = draftSlots(w)[slotId]; return d && d.exerciseId === exerciseId ? d : null; };

// The day's draft with these slots. An empty one is removed; an unreadable one is copied aside before it's replaced.
function draftChange(w, slots, now) {
  const aside = w.badDraft ? { quarantine: [w.badDraft] } : {};
  if (Object.keys(slots).length) return { ...aside, drafts: [{ id: w.draftId, date: w.date, routineId: w.routineId, slots, updatedAt: now }] };
  return w.draft || w.badDraft ? { ...aside, removeDrafts: [w.draftId] } : aside;
}
const without = (o, k) => Object.fromEntries(Object.entries(o).filter(([x]) => x !== k));

/** Selecting an alternative or changing a weight. Without a weight, the exercise shows its own last one (L31). Returns the draft as `seen`. */
export function saveDraft(data, { date, routineId, slotId, exerciseId, weight, sets, add }, { now }) {
  const w = workout(data, { date, routineId }); slotFor(w, slotId, exerciseId); slotState(w, slotId, add);
  const old = draftOf(w, slotId, exerciseId), auto = weight === undefined && !(sets && sets.length);
  const next = { exerciseId, ...(auto ? {} : values({ weight, sets }, () => [...numbersIn(old), ...lastOf(data, exerciseId)])) };
  if (add) next.pendingEntryId = add; // an addition is one action, whatever is typed into it
  else if (old && old.pendingEntryId && same({ ...next, pendingEntryId: old.pendingEntryId }, old)) next.pendingEntryId = old.pendingEntryId; // still the same action
  return { seen: next, changes: draftChange(w, { ...draftSlots(w), [slotId]: next }, now) };
}
/** Drops a slot's draft, or with no slot only what no longer fits the workout. Cancelling an addition names it: only that one goes. */
export function dropDraft(data, { date, routineId, slotId, add }, { now }) {
  const w = workout(data, { date, routineId }), slots = draftSlots(w), d = slots[slotId];
  if (slotId && (!d || (inSlot(w, slotId).length && d.pendingEntryId !== add))) return { changes: null };
  return { changes: draftChange(w, without(slots, slotId), now) };
}
/** "Add another" (O18): a new action, with its own id from the start. One already being filled in is continued. */
export function startAdd(data, { date, routineId, slotId, exerciseId }, { now, newId }) {
  const w = workout(data, { date, routineId }), d = draftSlots(w)[slotId]; slotFor(w, slotId, exerciseId);
  if (!inSlot(w, slotId).length) no('stale', 'The logged exercise here was undone. Check the workout again.');
  if (d && d.pendingEntryId) return { add: d.pendingEntryId, seen: d, changes: null };
  const next = { exerciseId, pendingEntryId: newId }; return { add: newId, seen: next, changes: draftChange(w, { ...draftSlots(w), [slotId]: next }, now) };
}

/**
 * ✓, step 1: puts the action's entry id and its exact values in the draft, before the entry itself. The same first ✓
 * tried again, after a failure or a reload, gets the same id back; different values are a new action. An addition
 * keeps its own id throughout. `seen` is the slot's draft as it was on the screen: if another tab has changed it since,
 * the tap is refused and the newer draft stays.
 */
export function prepareEntry(data, { date, routineId, slotId, exerciseId, weight, sets, add, seen }, { today, now, newId }) {
  if (seen === undefined) throw new TypeError('✓ needs the draft that was shown (null for none)');
  const w = workout(data, { date, routineId }), old = draftOf(w, slotId, exerciseId), v = values({ weight, sets }, () => [...numbersIn(old), ...lastOf(data, exerciseId)]);
  const had = add && w.entries.find(e => e.id === add);
  if (had) { replayed(had, { slotId, exerciseId, v }); return { entryId: add, changes: null }; }
  slotFor(w, slotId, exerciseId); slotState(w, slotId, add); started(w, today);
  const again = isPending(old, { exerciseId, v }, old && old.pendingEntryId), entryId = add || (again ? old.pendingEntryId : newId);
  if (!again && !same(draftSlots(w)[slotId] ?? null, seen)) no('stale', 'This was changed in another tab. Check the workout again.');
  return { entryId, changes: again ? null : draftChange(w, { ...draftSlots(w), [slotId]: { exerciseId, ...v, pendingEntryId: entryId } }, now) };
}
const isPending = (d, { exerciseId, v }, entryId) => !!d && !!entryId && same(d, { exerciseId, ...v, pendingEntryId: entryId });
const started = (w, today) => { if (!w.session && w.date > today) no('future', 'That day hasn\'t come yet, so it can\'t be logged.'); };

/**
 * ✓, step 2: the session (with its snapshot, if it's the first entry), the entry and the draft, together. Only while the
 * draft still holds exactly this action: if it was cancelled, or anything newer was typed, that stays and this is refused.
 */
export function commitEntry(data, { date, routineId, slotId, exerciseId, weight, sets, add, entryId }, { today, now }) {
  const w = workout(data, { date, routineId }), had = w.entries.find(e => e.id === entryId);
  const v = values({ weight, sets }, () => [...numbersIn(draftOf(w, slotId, exerciseId)), ...lastOf(data, exerciseId)]);
  if (had) return replayed(had, { slotId, exerciseId, v });
  slotFor(w, slotId, exerciseId); slotState(w, slotId, add); started(w, today);
  if (!isPending(draftOf(w, slotId, exerciseId), { exerciseId, v }, entryId)) no('stale', 'This was cancelled or changed before it was saved. Check the workout again.');
  const session = w.session ? { ...w.session, updatedAt: now } : { id: workoutId(date, routineId), date, routineId,
    routineSnapshot: { name: w.name, colorId: w.colorId, slots: w.slots.map(({ id, num, label, required, exerciseIds }) => ({ id, num, label, required, exerciseIds })) }, updatedAt: now, deleted: false };
  const entry = newEntry(data, { id: entryId, sessionId: session.id, slotId, exerciseId, v, completedAt: now, now });
  return result(w, session, [entry], draftChange(w, without(draftSlots(w), slotId), now), { entry });
}
// The action already went through: say so. If the entry has changed since, it isn't this action's any more.
const replayed = (e, { slotId, exerciseId, v }) => (live(e) && e.slotId === slotId && e.exerciseId === exerciseId && same(valuesOf(e), v) ? { changes: null, entry: e }
  : no('stale', 'This exercise was already logged and then changed. Check the workout again.'));
function newEntry(data, { v, now, ...e }) {
  const x = data.exercises.find(y => y.id === e.exerciseId);
  if (!live(x)) no('missing', 'That exercise doesn\'t exist.');
  return { ...e, exerciseName: x.name, ...v, updatedAt: now, deleted: false };
}
// Checks what the workout will look like before any of it is written.
function result(w, session, entries, changes, info) {
  const after = new Map(w.entries.map(e => [e.id, e])); for (const e of entries) after.set(e.id, e);
  check(w.data, [session], [...after.values()]);
  return { changes: { ...(session === w.session ? {} : { sessions: [session] }), entries, ...changes }, ...info };
}
// The stored entry, if it's still exactly the one the owner was looking at.
const asSeen = (w, seen) => { const e = w.entries.find(x => x.id === seen.id); if (!live(e) || !same(e, seen)) no('stale', 'This entry has changed. Check the workout again.'); return e; };

/** "I logged the wrong thing" (O18). The entry keeps its place in time: same day, same completedAt. */
export function correctEntry(data, { date, routineId, seen, exerciseId = seen.exerciseId, weight, sets }, { now, newId }) {
  const w = workout(data, { date, routineId }), v = values({ weight, sets }, () => [...numbersIn(seen), ...lastOf(data, exerciseId)]);
  const made = w.entries.find(e => e.id === newId);
  if (made && made.correctedFrom === seen.id) return replayed(made, { slotId: seen.slotId, exerciseId, v });
  const e = asSeen(w, seen);
  if (exerciseId === e.exerciseId) {
    if (same(valuesOf(e), v)) return { changes: null, entry: e };
    const { weight: _w, sets: _s, ...rest } = e, entry = { ...rest, ...v, correctedAt: now, updatedAt: now };
    return result(w, w.session, [entry], {}, { entry });
  }
  slotFor(w, e.slotId, exerciseId);
  const entry = newEntry(data, { id: newId, sessionId: e.sessionId, slotId: e.slotId, exerciseId, v, completedAt: e.completedAt, correctedFrom: e.id, now });
  return result(w, w.session, [{ ...e, deleted: true, updatedAt: now }, entry], {}, { entry });
}

/** Takes the check off. The entry is kept as deleted; if the slot is open again, its values are back in the draft. */
export function undoEntry(data, { date, routineId, seen }, { now }) {
  const w = workout(data, { date, routineId }), e = asSeen(w, seen);
  const others = w.entries.filter(x => live(x) && x.id !== e.id), open = !others.some(x => x.slotId === e.slotId);
  let session = w.session;
  if (!others.length && session.finishedAt) { const { finishedAt: _f, ...rest } = session; session = { ...rest, updatedAt: now }; } // nothing left to have finished
  return result(w, session, [{ ...e, deleted: true, updatedAt: now }], open ? draftChange(w, { ...draftSlots(w), [e.slotId]: { exerciseId: e.exerciseId, ...valuesOf(e) } }, now) : {}, {});
}

/** "Finish workout" (ending early) and its undo. A complete workout needs neither. */
export function finishSession(data, { date, routineId, finished }, { today, now }) {
  const w = workout(data, { date, routineId }), status = sessionStatus(w.session, w.entries, { date, today });
  if (finished && (status === 'planned' || status === 'missed')) no('empty', 'Nothing is logged in this workout yet.');
  if (!w.session || (finished ? status !== 'partial' : !w.session.finishedAt)) return { changes: null };
  const { finishedAt: _f, ...rest } = w.session;
  return result(w, { ...rest, ...(finished ? { finishedAt: now } : {}), updatedAt: now }, [], {}, {});
}

/**
 * Ids of the drafts that can go (gate G2, §18). Age alone doesn't say a draft is abandoned: its day and its last change
 * must both be more than two weeks back, and nothing in it can still be wanted. It stays if a ✓ or an addition in it never
 * finished saving, or if its workout was started and isn't complete or finished. It also stays unless that workout passes
 * the same checks as any write to it (ids, shapes, every reference): damaged records can't say that a draft isn't wanted.
 * The same goes for its routine and exercises, started or not. The app only ever archives them or marks them deleted, so one
 * that's missing or malformed is damage. A slot or a choice the routine no longer has is an ordinary edit, and keeps nothing.
 */
export function oldDrafts({ drafts, sessions, entries, routines, exercises }, { today, now }) {
  const known = new Set(sessions.map(s => s && s.id)), loose = entries.filter(e => !e || !known.has(e.sessionId)); // of no session at all
  const broken = new Set(), has = (store, list, id) => list.some(r => r && r.id === id) && !broken.has(`${store}:${id}`);
  validateDataset({ routines, exercises }, { onProblem: (store, id) => broken.add(`${store}:${id}`) });
  const intact = d => has('routines', routines, d.routineId) && Object.values(d.slots).every(s => has('exercises', exercises, s.exerciseId));
  const over = d => {
    if (!intact(d)) return false;
    const id = workoutId(d.date, d.routineId), mine = sessions.filter(s => s && (s.id === id || (s.date === d.date && s.routineId === d.routineId)));
    const own = entries.filter(e => e && e.sessionId === id), routine = routines.find(r => r && r.id === d.routineId);
    const slots = new Set([...Object.keys(d.slots), ...routine.slots.map(s => s.id)]);
    if (loose.some(e => !e || slots.has(e.slotId)) || loggingProblems({ routines, exercises, sessions: mine, entries: own }).length) return false; // a loose one may be this workout's
    return !mine.length || ['complete', 'finished'].includes(sessionStatus(mine[0], own, { date: d.date, today }));
  };
  return drafts.filter(d => !validateRecord('drafts', d) && d.date < addDays(today, -14) && d.updatedAt < now - 14 * 864e5
    && !Object.values(d.slots).some(s => s.pendingEntryId) && over(d)).map(d => d.id);
}
