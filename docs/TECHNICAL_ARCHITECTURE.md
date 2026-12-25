# LiftBuddy: Technical architecture

This is a proposal for GPT's architectural review. Nothing here is built yet.

**Review status:** GPT reviewed this at `c964c03` and conditionally approved it. The 7 required corrections (R1–R7) are written into the sections below and listed in §13. The architecture is still not authorized for implementation.
It reconciles PRODUCT_DECISIONS.md (L# locked, O# open) with PHASE0_DISCOVERY.md (D# findings).

**Design checkpoint (2026-12-19):** the owner-approved Week/Day guide (`docs/design/VISUAL_INTERACTION_GUIDE.md`, PRODUCT_DECISIONS L28–L35) is folded into §3, §5, §6.1, §7.1, §8 and §11. Its implications are listed in §14. It doesn't replace R1–R7, and it doesn't resolve any open sync, rollback or calendar question.

The guiding constraint is a personal app with one user, one phone (maybe two devices), and a few hundred kilobytes of data per year. Anything that needs a server we run, a build toolchain we maintain, or a sync engine written from scratch has to justify itself.

---

## 1. Summary of recommendations

| Area | Recommendation |
|---|---|
| UI stack | **Modular vanilla JS** using native ES modules. No framework and no bundler. |
| Local storage | **IndexedDB**, in a **new database** (`liftbuddy-v2`). The old `liftbuddy-db` is kept read-only for rollback. |
| Data model | Stable UUIDs. The exercise library is separate from routines. Sessions store snapshots, so history survives template edits. |
| Scheduling | **Sequence progression is separate from calendar projection (R1).** A pointer advances only on recorded outcomes. Upcoming days are projected from the pointer. Past days are frozen as day records, so edits never rewrite history (R4). |
| Session state | **Derived** from the session's exercise entries, plus one optional `finishedAt`. No stored status field that can drift. |
| Cloud | **Supabase** (Postgres + Auth). One generic `records` table. Small local-first push/pull sync. Conflicts are resolved on **both** push (server-side guard) and pull. The outbox is updated in the same transaction as the data. Deletions sync as tombstones. The pull cursor is gap-free (R2). Added *after* the local model is stable. |
| Service worker | Real `sw.js`, precache with a version stamped at deploy time, prompt-to-update. Never swaps code during a workout. |
| Build | **None**, except one zero-dependency Node script that Netlify runs to stamp the service worker's version and file list. |
| Tests | `node --test` for the logic (no dependencies). Playwright for end-to-end runs at phone size on Chromium and WebKit. GitHub Actions on every pull request. |
| Deploy | Git push → pull request → Netlify deploy preview tested on the phone → merge to `main` → production. |

---

## 2. Architecture and modules

### 2.1 Why vanilla, and the alternative considered

**The requirements:** about 6 screens of lists, forms and steppers; one user; offline use; files maintained by AI tools.

The real defects in the current code come from **forgetting a re-render** and **no HTML escaping** (D-findings, P7). Neither needs a framework. Both are fixed by structure:

- One store with `subscribe()`. Every screen is a `render(state)` function, and the router re-renders the active screen whenever state changes.
- An `html` tagged template that escapes every interpolated value by default. Raw HTML is only allowed by an explicit `raw()` call. This replaces all 25 bare `innerHTML` interpolations.
- Inputs being typed into (weight fields) update the DOM in place instead of re-rendering the whole screen, so focus isn't lost.

| Option | Pros | Cons | Verdict |
|---|---|---|---|
| **Vanilla ES modules** (recommended) | No dependencies or build. Netlify serves the files as-is. Easy for any tool to read. | We hand-write a small store, router and escape helper, about 150 lines. Focus handling is manual. | Fits. |
| Preact + htm (~4 KB, vendored, no build) | Declarative re-rendering, escaping by default, focus kept automatically. | One dependency to vendor and update. A second mental model in the codebase. | **Fallback.** Reconsider if the Day view (Phase 3) shows the manual-render approach fighting us. |
| React/Svelte/Vue + Vite | Ecosystem, components. | Adds a build toolchain and dependency churn. Overkill for 6 screens. | Rejected. |

### 2.2 File layout (target)

```
index.html            app shell only
css/app.css
js/
  main.js             boot: open DB → migrate if needed → validate → render
  store.js            state + subscribe/dispatch
  db.js               IndexedDB wrapper (typed errors, transactions)
  model/
    ids.js            crypto.randomUUID wrapper
    schedule.js       planned workout for a date (pure)
    session.js        derived session status (pure)
    carryover.js      last-weight lookup (pure)
    validate.js       record shape checks
  migrate/
    v1-to-v2.js       old kv data → new stores (pure transform + writer)
  sync/
    supabase.js       Phase 4
  ui/
    html.js           escaping template tag
    router.js         screen switch + bottom nav
    screens/week.js, day.js, plan.js, library.js, history.js, settings.js
sw.js
manifest.json, icons
scripts/stamp-sw.js   Netlify build step (Node, no deps)
tests/unit/*.test.js  node --test
tests/e2e/*.spec.js   Playwright
_headers              no-store on sw.js
```

Uploading by hand stops being workable at this file count. That is the main reason for O15 (git-based deploy).

**Until cutover (Phase 2–3):** this layout lives under `v2/`, and v1 stays at `/`. The Netlify build (`scripts/build.mjs`) leaves `v2/` out of production builds, so only deploy previews serve it. At cutover the `v2/` contents move to the root.

---

## 3. Data model

Every record has `{ id, updatedAt, deleted }`. `id` never changes and is **always a UUID**, matching the server's `uuid` primary key (§7.1). Most records use a random UUIDv4. `Session.id` is a **name-based UUIDv5**, so it is deterministic (§5.1). `Entry.id` is a UUIDv4 minted once per user action (§5.1). `updatedAt` is a client timestamp in milliseconds. `deleted` is a soft-delete flag. Records are never hard-deleted. This shape is what makes Phase 4 sync an add-on rather than a rewrite.

```
Exercise   { id, name, formCheckUrl?, archived, ...base }
Routine    { id, name, colorId, slots: Slot[], archived, ...base }
Slot       { id, num, label, note, required, exerciseIds: string[],
             targetSets?, targetReps?, legacyTargets? }                     // legacy v1 values: kept, never shown (O17)
Sequence   { id, name, steps: (routineId | 'rest')[], ...base }
SeqState   { id: fixed uuid, sequenceId, pointer, consumedAhead: number[],   // progression (R1, §4.6)
             lastRolloverDate, ...base }                                    // pointer = absolute occurrence no.
Override   { id, date, value: routineId | 'rest' | 'none', ...base }        // manual pins, future dates
DayRecord  { id, date, planned: routineId | 'rest' | 'none', source: 'sequence' | 'manual',
             stepIndex?, outcome: 'done' | 'partial' | 'missed' | 'rest' | 'skipped' | 'none', ...base } // frozen past (R4)
ImportedWeight { id, exerciseId, weight, sourceKey, sourceKind: 'weights' | 'lastsession',
             origin: 'migration' | 'rollback', observedAt?,                  // observedAt only for 'rollback' (§9.2)
             selectedForCarryover: boolean, importedAt, ...base }            // undated v1 values (R3, O9)
Session    { id: uuidv5(NS, date+':'+routineId), date, routineId,
             routineSnapshot: {name, colorId, slots:[{id, num, label, required, exerciseIds}]},
             finishedAt?, ...base }                                           // snapshot = the workout as started
Entry      { id: uuidv4 per action (§5.1), sessionId, slotId, exerciseId,
             exerciseName,                                    // name snapshot
             weight?: number, sets?: [{weight?}],                 // per-set = weights only (O12)
             completedAt,                                     // original completion time; corrections keep it
             correctedFrom?, correctedAt?, ...base }
SessionDraft { id: date+':'+routineId, date, routineId,               // device-local, never synced (O19)
             slots: { [slotId]: { exerciseId, weight?, sets?, pendingEntryId? } }, updatedAt }
Meta       { schemaVersion, migratedFrom?, lastBackupAt?, syncCursor? }
```

**Phase 3 additions (schema 3, see §17):** plan revisions and pending activation on `SeqState`, which always exists and may have no plan; `Override` consumption with its revision, plus audit and undo fields; `none` as a valid `Sequence` step (Phase 2 already writes it); `Exercise.v1Keys`; certainty and time fields on `ImportedWeight`; optional `Routine.v1Id`; a device-local `device` record in `meta`. Fields: `docs/SCHEDULING_SPEC.md` §2, `docs/ROLLBACK_SPEC.md` §6. Upgrade: SCHEDULING_SPEC §10.

Decisions this encodes:
- **History survives template edits (L16):** sessions snapshot the routine's name and slots, and entries snapshot the exercise name. Renaming or deleting a routine or exercise doesn't touch history. Archived (not deleted) library items still resolve.
- **History follows the exercise (L15):** entries reference `exerciseId`, not `routineId:name` as today.
- **Weights are numbers.** Today they are strings, and they get parsed at migration.
- **Entries are their own records, not an array inside the session.** That gives an immediate per-exercise save (L20), small writes, and per-entry conflict resolution in sync.
- **Stable slot identity (L30, O6):** `Slot.id` is a UUID that survives renames, reordering and edits to the alternatives. Movement memory keys on `(routineId, slotId)`. Migration assigns one ID per v1 slot group and never regenerates it.
- **Several entries per slot are allowed (O18):** a slot is *covered* when it has at least one completed, non-deleted entry. It counts once toward required progress however many entries it has.
- **Drafts are not history (L32, L33, O19):** what's selected and typed but not yet completed lives in `SessionDraft`, a device-local store excluded from sync and the outbox. It is resumed when the Day screen reopens, it never creates a `Session` or `Entry`, and it never feeds carryover or movement memory. The commit rules and the rules for surviving template changes are in §5.1.
- **No reps (O12, O17, decided 2026-12-19):** nothing records or shows reps or target sets. v1's sets×reps survive migration on the slot (`targetSets`/`targetReps` from the slot's first exercise, and each alternative's own values in `legacyTargets`) and in v2 backups, but no screen reads them. Session snapshots don't copy them.
- **`SessionDraft` is in the Phase 2 schema (O19).** It's a store in `liftbuddy-v2`, so it can join the same transaction as `entries` and `sessions`.

IndexedDB layout: one object store per record type. Indexes: `entries.by_exercise`, `entries.by_session`, `sessions.by_date`, `overrides.by_date`. All of the data fits in memory, so the app loads everything at boot and the indexes are only used for targeted reads.

---

## 4. Scheduling semantics (revised for R1 and R4)

> **2026-12-21:** The full rules are now in `docs/SCHEDULING_SPEC.md` (proposed, under review). It supersedes §4.1–4.5 and refines §4.6. This section is kept for the reasoning that led there.

The first draft computed every date's workout from calendar distance to an anchor. **GPT (R1) correctly flagged that this contradicts L9.** Under that formula the sequence advances one step per calendar day whether or not you trained, so a missed workout is silently passed over. The revision splits the model into three parts:

| Part | What it is | Stored? |
|---|---|---|
| **Progression** | `SeqState.pointer`: the next sequence step that hasn't been used up | Yes |
| **Projection** | Today and future days, computed from the pointer plus manual overrides | No (pure function) |
| **History** | One `DayRecord` per past day: what was planned and what happened | Yes, written once at rollover, never recomputed |

### 4.1 Projection (today and future, pure function)

*Superseded in part by §4.6, which adds `consumedAhead` so that moves and swaps can't shift other days. The version below is kept for the record.*

```
project(fromDate = today, seqState, sequence, overrides):
  k = 0
  for each date d ≥ fromDate:
    if override on d      → planned(d) = override.value   (source 'manual'; consumes no step)
    else                  → planned(d) = sequence.steps[(pointer + k) mod len]; k++   (source 'sequence')
```

### 4.2 Progression (only these events move the pointer)

| Event | Pointer effect |
|---|---|
| A sequence-sourced **workout** day rolls over with a session (≥1 completed entry: done or partial) | +1 |
| A sequence-sourced **workout** day rolls over with **no** session (**missed**) | **none (L9)**. The same workout projects onto the next free day. |
| A sequence-sourced **rest** day rolls over | +1 (rest "happens" by the day passing; assumes O1 = rest is a step) |
| **Skip** (explicit, L8) | +1, and the day records `skipped` |
| **Move** a sequence day to another date (L7) | **Superseded by §4.6:** no pointer change at the move. The moved occurrence goes into `consumedAhead`, and both dates are pinned. |
| Manual (override) day rolls over | none. Manual days never touch progression. |
| Sequence edited or replaced | The pointer is mapped or reset by an explicit choice in the editor. Past days are unaffected (R4). |

**Rollover** runs on app start and at midnight while open. For each day from `lastRolloverDate + 1` through yesterday, it computes that day's projection *from the state before that day*, writes the frozen `DayRecord`, then applies the progression rule. Days are processed one at a time, so a two-week gap with the app closed is replayed exactly.

**Today** is projected live and only frozen at rollover. That way the pointer never moves mid-day, and completing today's workout doesn't change what today shows.

### 4.3 Explicit actions (L7, L8, O2, O3)
- **Move/swap:** **superseded by §4.6.** As first written ("pointer +1 at the move"), moving a future day shifted unrelated days. §4.6 pins only the dates involved and consumes exactly their occurrences.
- **Skip:** advances past the pointer's workout without doing it.
- **Push back a day ("Shift plan from here"):** writes a `rest` override on the chosen date. Projection automatically moves every *sequence* day after it by one, and pinned manual days stay put (O3).
- **Missed workout:** nothing automatic. The Day view on today shows "Chest (missed Mon)" and offers Do it today (default), Skip, or Move.

### 4.4 History never changes (R4)
- Past days render only from `DayRecord`s, never from the current sequence. Editing, reordering or deleting a sequence or routine can't change what a past day says was planned.
- The `planned` value on a `DayRecord` is a routine id. Routines are archived, never hard-deleted (L16), so it always resolves. If not, the day shows a "Deleted workout" label.

### 4.5 Open sub-decisions (add to O1–O3)

*Decided 2026-12-21: O1a = one miss per pending occurrence, later days unplanned; O1b = a partial session uses up its step (PRODUCT_DECISIONS, SCHEDULING_SPEC §5.2).*

- **O1a.** Repeated misses: after Chest is missed Mon–Wed, should Tue and Wed each record "missed Chest", or only Mon, with Tue and Wed shown as unplanned? Recommendation: record only the first miss per pointer position, so history isn't flooded with repeats.
- **O1b.** Does a **partial** session count as using up the step? Recommendation: yes. You did that workout, just shorter.

### 4.6 Moves and swaps must not shift other days (L7). Revised after GPT's PR #3 review, a gate before scheduling is built

**The problem with §4.1–4.3 as written.** An override "consumes no step", and a Move does "pointer +1 at the move". Both break L7:
- **Moving the 4th upcoming workout** (Thu) to Sat leaves Thu un-pinned, so Thu takes the next step and every later sequence day shifts. Meanwhile "+1 at the move" removes *today's* step, not Thursday's.
- **Pinning a workout onto a date that already had a sequence step** pushes that step and every later one back a day.

**Correction (proposal, needs GPT review before Phase 3 scheduling).**
- `pointer` is an **absolute occurrence number**: occurrence *n* is `steps[n mod len]`.
- `SeqState.consumedAhead` lists future occurrences that have already been used up by explicit actions.

```
project(fromDate = today, seqState, sequence, overrides):
  n = pointer
  for each date d ≥ fromDate:
    if override on d → planned(d) = override.value          (consumes no occurrence)
    else:
      while n ∈ consumedAhead: n++
      planned(d) = occurrence n; n++                        (source 'sequence', stepOccurrence = n-1)
```

**Explicit actions.** Each one pins only the dates involved, and records exactly the occurrences it removes. No other date's projection can change:
- **Move from date A to date B.** Let `occA` be the occurrence currently projected on A.
  - **B is open or pinned:** pin B = A's workout, pin A = `none`, and add `occA` to `consumedAhead`.
  - **B has its own sequence occurrence `occB`:** this is a **swap**. Pin A = B's workout and B = A's workout, and add both `occA` and `occB` to `consumedAhead`.
  - Either way, every other date keeps the occurrence it had.
- **Swap A and B:** as in the second case above. If one side is already pinned, only the side that came from the sequence adds its occurrence.
- **Clear a sequence day:** pin it `none` and add its occurrence to `consumedAhead`. Nothing shifts. (Clearing to *shift* is "Push back a day", which is deliberate.)
- **Push back a day (L8):** a `rest` override that consumes no occurrence, so every later *sequence* day moves by one. Pinned days stay (O3). This is the one action that shifts, and only on purpose.
- **Skip:** add the pointer's next unconsumed occurrence to `consumedAhead`, which normally just advances `pointer`.

**Rollover.**
- For each past day, the projection *from the state before that day* is frozen into a `DayRecord`, as before.
- A sequence-sourced day that was **done, partial or rest** advances `pointer` past its occurrence, then past any entries in `consumedAhead`, which are pruned once behind the pointer.
- **Missed (L9):** the pointer stays. Only *unpinned* later days re-project. Pinned, moved and swapped days keep their dates. Occurrences consumed by earlier moves stay consumed, so a moved workout is never projected twice.

**Unchanged:** R1 (missed workouts don't advance the sequence), R4 (frozen history) and O3 (pins don't shift).

**Tests:** table-driven `schedule` unit tests assert that, for every Move, Swap and Clear, the projection of every non-involved date over the next 28 days is identical before and after.

**Phase 3 gate (GPT, 2nd PR #3 review). Must be specified and tested before scheduling is implemented:**
- assigning or replacing a workout on a date that already has a sequence occurrence;
- moving a workout that is already pinned;
- removing an override (what the date reverts to, and whether a consumed occurrence comes back);
- how `consumedAhead` survives sequence edits and pointer resets.

These are tested together with misses and rollover. The Move/Swap/Clear invariant must hold across **sequences of combined actions**, not only isolated ones.

**Gate status (2026-12-22):** specified in `docs/SCHEDULING_SPEC.md`, revision 3. Assign/replace: §6.1. Moving a pinned workout: §6.2. Removing an override: §6.7. `consumedAhead` across edits and resets: §2, §7.2. Combined sequences: §12. **Closed: approved by the owner 2026-12-22.**

### 4.7 Mapping existing data
- Current cycle (Days 1–7) → a 7-step `Sequence`. `SeqState.pointer` is set so that **today** projects the same workout the current app shows today. `lastRolloverDate` = yesterday.
- Current week assignments for **past** dates → `DayRecord`s with `source:'manual'` and outcome `none` (v1 has no completion data). Assignments for **today and later** → `Override`s.
- Cycle Mode off → no `SeqState`. Overrides only, which matches today's view.

## 5. Workout lifecycle

The status is **derived**, never stored:

```
no session                                  → planned (or missed if date < today)
session, no completed entries               → planned (session shell; harmless)
some required slots done                    → in progress / partial
every required slot has a completed entry   → complete           (auto, L21)
finishedAt set                              → finished            (manual, L21)
```

- **Start:** the first completed entry creates the session. Opening the day view doesn't create one.
- **Reopen and correct (L22):** edit or un-complete any entry and the status is re-derived. Clearing `finishedAt` reopens a manually finished session.
- **Partial sessions** stay partial indefinitely. There is no closing ritual.
- **Required vs optional (L34, O4):** only slots with `required: true` count. Optional and bonus entries are saved and shown, but they never change the required count, so progress can't exceed 100%. Bonus stays loggable after auto-complete, and returning to Week after auto-complete must not create a second session.
- **The check is truthful (L33):** the Day card shows as completed only after the transaction for its entry has committed. A failed write leaves the card incomplete, keeps the draft, and shows a visible error. A pending cloud sync doesn't block the check (the local commit is the truth).
- **Changing the workout on a date that already has a session:** the session keeps its snapshot. The new plan shows beside it and the session isn't destroyed. That edge case gets an E2E test.

### 5.1 Session, entry and draft identity (GPT PR #3 review)

**One atomic commit.** Checking a slot runs a single IndexedDB `readwrite` transaction over `sessions`, `entries` and `drafts` (plus `outbox` from Phase 4). In that one transaction it:
1. Creates the `Session` with its snapshot if it doesn't exist, or bumps it.
2. Puts the `Entry`.
3. Removes that slot from the `SessionDraft`.

The check shows only after `oncomplete`. If the transaction aborts, none of the three happened: the card stays incomplete, the draft is intact, and the error is visible (§8 rule 8).

**No duplicates. Retry deduplication is kept separate from intentional additions (revised after GPT's 2nd PR #3 review).**
- **IDs are UUIDs throughout**, which fits the server's `uuid` primary key (§7.1).
- **Session:** `id = uuidv5(LIFTBUDDY_NS, date + ':' + routineId)`. LIFTBUDDY_NS is a fixed namespace UUID in the code. Two devices, or a retry, starting the same routine on the same date compute the same session ID. Inside the transaction an existing session is read first, so its snapshot is never replaced.
- **Entry:**
  - **One completion action = one entry ID.** Tapping ✓ (or Add another, or Correct) mints a UUIDv4 for that action. The ID is stored as `pendingEntryId` on the draft slot *before* the commit, in a draft write of its own.
  - **A retry of the same action** reuses that ID, whether it's an automatic retry or the same pending action surviving a reload. The `put` is idempotent, so it can't duplicate.
  - **A new action** gets a new ID. So an intentional second performance is always a separate entry, and **no action can overwrite another action's entry**.
- **Rapid taps:** each slot's ✓ control is locked from the first tap until its transaction finishes, and a completed slot no longer offers ✓. The `pendingEntryId` makes even a slipped-through retry idempotent.
- **Navigation and reloads:** opening, leaving or reopening Day writes nothing except draft updates. Only a completion creates a session, so repeated navigation can't create one.
- **One workout per routine per date** is the supported model. Doing the same routine twice on one day isn't supported in the MVP. The second set of work is logged with **Add another exercise** or corrections in the same session.

**Corrections (O18).**
- **Correct weight or sets on the same exercise** updates the entry in place.
- **Correct weight or sets** changes the entry's values and sets `correctedAt`. Its `completedAt` doesn't change, so a correction never makes a workout look newer (§6).
- **Correct to a different exercise (A → B)** runs in one transaction:
  - it tombstones A's entry (`deleted: true`);
  - it creates a **new** entry for B, with a new UUID, `correctedFrom = <A's id>`, and A's `completedAt`.
  - **If B is already logged in that slot, that entry is untouched**, so both genuine performances survive. There's no collision because IDs are per action, not per (slot, exercise).
  - History keeps the trail, and movement and weight memory re-derive (§6, §6.1).
- **Add another exercise** always creates a new entry, even for an exercise already logged in the slot. The slot is covered once. A completed slot renders **all** its non-deleted entries.
- **Un-complete** tombstones the entry. It is excluded everywhere, and the slot's draft is restored from the entry's values.

**What Day renders, per slot.**
1. **A completed slot** renders its **saved entries**: their exercise, weight and sets. It never shows a freshly calculated selection.
2. **An incomplete slot with a draft** renders the draft's exercise and weight.
3. **Otherwise** it shows the preselection (§6.1) and that exercise's `lastWeight` (§6).

**Which template applies.**
- **A session already exists:** Day renders from `Session.routineSnapshot`: the slots, order, required flags and **alternatives as they were when the workout started**. Edits to the routine afterwards don't change an in-progress or past session. Its exercises resolve even if they were later archived (L16).
- **No session yet:** Day renders from the current routine.

**Drafts across template changes.**
- **The slot no longer exists** (no session yet): that slot's draft is dropped.
- **The draft's exercise is no longer an alternative in the template being rendered:** that slot's draft is dropped and the slot falls back to preselection. The typed weight goes too, because a weight belongs to its exercise (§6).
- **The routine is reassigned away from the date:** the draft stays dormant under its `date:routineId` key. It is reused if the routine returns to that date, and pruned at boot when its date is more than 14 days old. The 14 days is a proposed default.
- **A partially completed session is reopened:** completed slots come from their entries (rule 1 above). Incomplete slots resume from their draft, which is pruned using the session's snapshot, not the current routine.

## 6. Weight carryover

**One ordering rule for all "most recent" questions: carryover, movement memory and rollback (revised after GPT's 2nd PR #3 review).**

```
recency(item) = (performedDate, completedAt, id)        compared in that order
  (ROLLBACK_SPEC §5.4 defines the id used here: an imported completion compares by its journal event's id.)
  Entry:                      performedDate = session.date      completedAt = entry.completedAt
  ImportedWeight 'rollback', exact:      performedDate = observedDate   completedAt = observedAt
  ImportedWeight 'rollback', uncertain:  no performedDate; never outranks a dated item by itself (ROLLBACK_SPEC §5.3)
  ImportedWeight 'migration': no performedDate: below every dated item (fallback only)

lastWeight(exerciseId) = the numeric weight of the max-recency item for that exercise
                         among non-deleted Entries that have a numeric weight and
                         'rollback' ImportedWeights; else the migration ImportedWeight
                         marked selectedForCarryover; else blank
```
- **The workout date comes first.** Backfilling an older date can never override a more recent workout, even though its `completedAt` (the moment it was typed) is newer. `completedAt` only orders items **within the same date**, and `id` breaks exact ties so every device computes the same answer.
- **Corrections keep their place:** a corrected entry keeps its session date and its original `completedAt`, and a replacement entry (A → B) inherits A's `completedAt`. Correcting an old workout updates carryover only if that workout is still the most recent one.
- **Rollback observations** are dated by when they were logged in v1.6 (§9.2), so they compete on the same scale as v2 workouts.
- **Excluded:** deleted, undone and superseded (corrected-away) entries, and drafts.
- **Blank weights never erase:** an entry with no numeric weight (bodyweight, O11) counts as completed, but it's skipped here, so the previous numeric value stays the carryover.
- **Per-set (O5):** an entry's carryover weight is its **last set in entered order that has a numeric weight**. If no set has one, the entry is skipped as above.
- **Imported values:** see "Imported old values" below, and §9.2 for values logged during a rollback.

- It's computed on read, not stored as a "last session" value.
- **Per-set display:** the day view shows the full previous line, for example "Last: 135 · 145 · 145". Carryover uses the last working set (O5, above).
- **Imported old values (R3, O9)** are **not** turned into sessions. They are kept as undated `ImportedWeight` fallback records:
  - Carryover uses the single `recency` rule above. Migration values are only a fallback, and only the one the owner selected counts.
  - They never appear as a dated workout in History. Exercise detail lists them under "From the old app (undated)".
  - When the same exercise has several imported values (Chest vs Chest/Tri, `weights` vs `lastsession`), every value is kept with its source key. The **owner picks** the one marked `selectedForCarryover` in the migration preview (O9). There is no automatic highest-weight rule.
- A blank weight (bodyweight, O11) still counts as completed but never overwrites a numeric carryover.
- **Switching alternatives (L31):** each alternative shows *its own* `lastWeight`. A draft weight typed for one alternative is never carried to another.

### 6.1 Movement memory (O6, decided 2026-12-19)

```
lastExercise(routineId, slotId) =
  exerciseId of the max-recency (§6) non-deleted Entry with entry.slotId = slotId
  and session.routineId = routineId; drafts never count
```
- **Preselection when a Day opens:** if the session has a draft, use the draft's selection. Otherwise use `lastExercise`, if that exercise is still among the slot's current, non-archived alternatives. Otherwise use the slot's first available alternative.
- Only a successfully saved **completion** changes it. Browsing or selecting an alternative doesn't.
- Corrections (O18) and un-completing an entry re-derive it automatically, because it's computed on read like `lastWeight`.
- **Migration:** v1 has no per-slot completion history, so nothing is seeded and each slot starts on its first listed alternative. If the owner's v1 data turns out to record a meaningful per-slot choice, it would be shown in the migration preview as a provenance-marked fallback (like `ImportedWeight`), never as a dated completion.

---

## 7. Cloud backend

Requirement L24: cloud-backed, offline-capable, minimal owner effort. Local IndexedDB stays the **source of truth on the device**. The cloud is the sync channel and the off-device copy.

| | **Supabase** (recommended) | Firebase Firestore | Netlify Functions + Blobs | No backend (export file only) |
|---|---|---|---|---|
| Offline and sync | We write about 150 lines of push/pull | Built into the SDK (its own IndexedDB cache) | We write sync **and** auth | n/a |
| Auth | Email + password or 6-digit email code | Email + password | Has to be built | n/a |
| Cost | $0. Free tier **pauses after 7 days of low activity**; Pro **$25/mo** removes that | $0 at this scale (1 GiB, 50k reads/day free) | $0 | $0 |
| Lock-in / inspectability | Plain Postgres, SQL-readable, easy to export | Proprietary data model; the SDK owns local storage | Low | None |
| Fit with "keep IndexedDB" (L25) | Yes | **No**: Firestore's cache would replace our local layer | Yes | Yes |
| Maintenance | Low; one table + Row Level Security policy | Low | Highest (our own server code) | Owner has to remember to back up |

**Why Supabase over Firestore:** we keep our own local layer, which is testable, inspectable and vendor-neutral, and the data stays in plain SQL. The cost of that is writing a small sync module. Firestore removes the sync code, but couples the whole local persistence layer to Google's SDK and makes testing harder (emulator).

**The pause caveat:** a paused project only stops *syncing*. The app keeps working locally, shows "Sync paused", and resumes after a one-click restore in the dashboard. If that friction is unacceptable, the options are $25/mo or Firestore. → **O10.**

**Auth in an installed iOS app:** the home-screen app has storage separate from Safari, so a magic *link* opens in the wrong place. Use **email + password** or a **6-digit email code** entered inside the installed app. You sign in once per device.

### 7.1 Sync design (Phase 4, revised for R2)

**Server.**
```
records(id uuid pk, user_id uuid, kind text, data jsonb,
        rev bigint,                -- per-record logical version (see "Ordering")
        device_id text, deleted bool,
        server_seq bigint)         -- per-user, gap-free, assigned by trigger
user_seq(user_id pk, last_seq bigint)
```
Row Level Security: `user_id = auth.uid()`. Clients write only through one Postgres function, `push_records(batch)`. Direct table writes are revoked.

**Ordering (no clock trust).** Each local edit sets `rev = max(localRev, highest rev seen for that record) + 1`, with `device_id` as the tiebreaker. The comparison is `(rev, device_id)`, never wall-clock time.

**Push. Conflicts are enforced on the server too.** `push_records` upserts a record **only if** the incoming `(rev, device_id)` is greater than the stored one. Otherwise it rejects that record and returns the server's copy. That one rule stops **stale writes**: a device offline for weeks can't overwrite newer data, because the database refuses it.

**Pull. Conflicts are enforced on the client too.** A pulled record is applied only if it beats the local copy, compared by `(rev, device_id)`. A local record with unsynced edits that beats the pulled one is kept and stays queued.

**Outbox durability.** Every local write puts the data record **and** its outbox entry in the **same IndexedDB transaction**. So a saved change is either both stored and queued, or neither. An outbox entry is removed only after the server acknowledges *that exact rev*. If the record changed again meanwhile, the entry stays.

**Deletions.** Deletions are **tombstones**: `deleted: true` with a bumped rev, synced like any edit. Nothing is ever hard-deleted, locally or on the server, so a deletion can't be "resurrected" by a stale device. With LWW, a delete followed by a newer edit means the edit wins, and the reverse means the delete wins.

**Cursor correctness.** Timestamps can commit out of order, so a pull cursor based on them can skip records. Instead, the trigger takes a row lock on `user_seq` and assigns `server_seq = last_seq + 1`. Commits for one user are therefore strictly ordered, and the client pulls `server_seq > cursor ORDER BY server_seq`. The cursor advances only after the pulled batch is committed locally. Re-applying a record is harmless because the comparison is idempotent.

**When it runs:** app start, after each save (debounced about 2 s), on `visibilitychange→hidden`, and on `online`. There is no background sync (iOS doesn't support it).

**Not synced:** `SessionDraft` stays on the device (O19, decided). Movement memory and carryover need no sync of their own, because they're derived from synced entries.

**Recovery.** On a new phone or after a reinstall, sign in and do a full pull (`cursor = 0`). "Restore from cloud" uses the same path. **Download / Import backup** (JSON) always stays available and doesn't depend on any vendor.

**Preview deploys** point at a separate Supabase project. Previews are a different origin, so they can't see the production phone storage anyway.

**Tests:** unit tests cover push rejection, out-of-order pulls, tombstones beating stale edits and vice versa, an outbox entry surviving a crash between write and push, and cursor replay.

## 8. Durability rules (fixes D2, D3, D5, D6)

1. `db.get` returns `undefined` for a missing key and **throws** only for real errors. "Not found" and "failed" are never treated the same.
2. **Seeding only happens** when `meta` is absent **and** the old v1 database is absent or empty. Any read error puts the app in **safe mode**: a read-only banner, no writes, and a "Download raw backup" action.
3. Every record is validated on load (`validate.js`). An invalid record is quarantined (copied to a `quarantine` store and skipped) and never overwritten.
4. Saves are immediate per entry (L20). Any remaining debounced write is flushed on `visibilitychange→hidden` and `pagehide`.
5. `navigator.storage.persist()` is requested on first run.
6. User-cleared values (form-check URLs) are stored as explicit empty values, never re-seeded (D5).
7. Global `error` / `unhandledrejection` handlers show a visible error card instead of a blank page.
8. **Save failures are visible (L33).** A write that fails or is refused is reported on screen at the moment it happens, and the UI never shows it as saved. This carries forward the v1.5 save banner. A draft write failing is reported too, because losing a draft silently would also mislead.

## 9. Migrating existing data, validation and rollback

1. On first boot of v2: if `liftbuddy-v2` has no `meta` and `liftbuddy-db` has data, **read the old database (read-only)**.
2. **Snapshot:** write the raw v1 key-value dump into `liftbuddy-v2.backups`, in the same format as the v1.5 backup file, and offer a download.
3. **Transform** (a pure function, unit-tested against **synthetic, sanitized fixtures** per O16):
   - build the exercise library (merged by name plus the O8 alias list)
   - routines with slots (groups → slots, ungrouped exercises → their own slot, O4 required flags)
   - cycle → sequence + `SeqState` (§4.7), and weeks → `DayRecord`s / `Override`s
   - v1 weights and last-session values → `ImportedWeight` (R3)
   - form checks → `exercise.formCheckUrl`
4. **Validate before committing:** count checks (routines, exercises per routine, every old weight value accounted for, every assigned date accounted for). Any mismatch aborts without writing and shows the report.
5. **Commit** everything in a single IndexedDB transaction, then set `meta.schemaVersion = 2`.
6. **Old database untouched:** `liftbuddy-db` is never written, and **its version is never bumped**. A bump would make the old build's `indexedDB.open('liftbuddy-db', 1)` fail with a VersionError.
7. Later schema changes: `meta.schemaVersion` plus an ordered list of small migration functions, each with a unit test.

### 9.1 Importing a backup for testing across origins (R5)

Preview deploys and production have different origins, so their IndexedDB storage is separate. Testing migration on a preview needs an explicit import:

- **v2 Settings → "Import v1 backup"**, available on every build. The prod copy only appears behind a confirm step.
  1. It accepts only `format: 'liftbuddy-backup'`, `formatVersion: 1`, the file the v1.5 button produces. It checks each record's shape, but raw values may be malformed and are kept as-is.
  2. It refuses to run if this origin already holds v2 data, unless the owner types a confirmation. In that case it first downloads a backup of the current v2 data.
  3. It writes the raw records into a **scratch** store (`liftbuddy-v2.import_v1`), not into `liftbuddy-db`, then runs the same migration (steps 2–5) from that store. Production's real v1 database is never written by an import.
  4. It shows the same migration preview and validation report as a real first boot.
- **Local real-data verification (O16).** The owner downloads a real backup and runs `node scripts/verify-migration.js <file>` on their own machine. The transform plus validation report run in Node, and nothing is uploaded or committed. Previews can also import the real file in the owner's own phone browser. That stays on-device.
- **Round trip:** a v2 "Download backup" file imported into a fresh origin must reproduce identical v2 data (Phase 2 test).

### 9.2 Rollback after cutover (R7)

> **2026-12-22:** `docs/ROLLBACK_SPEC.md` (proposed) replaces the mechanics in rules 2, 4 and 5 below, which are kept for the reasoning. In short: one `liftbuddy:v16-journal` instead of `v16-weightlog`, only completed weights become observations, and a change with no known time is marked uncertain instead of being dated at roll-forward.

A rollback means redeploying the v1 build. The risk is workouts logged in v2 between cutover and rollback, which v1 can't see.

**Rules that make rollback safe:**
1. Nothing in v2 deletes or rewrites `liftbuddy-db`, and nothing in the rollback build deletes `liftbuddy-v2`. Both stores survive in both directions.
2. **A rollback build is prepared and tested before cutover, not improvised.** It is "v1.6": the v1.5 code plus one boot step. If `liftbuddy-v2` exists, it reads (never writes) the latest weight per exercise from v2 entries and imported weights. It then writes them into v1's `weights` / `lastsession` keys for the matching `routineId:exerciseName`, so the old app shows current "last weights". A backup of the v1 keys is made first. It touches nothing else.
3. Session history logged in v2 stays in `liftbuddy-v2`, invisible to v1 but intact. The v2 backup file also contains it.
4. **Rolling forward again:** v2 boots and finds its data intact. It then runs a **delta import**: any v1 `weights` / `lastsession` values that changed after the cutover snapshot (compared against `liftbuddy-v2.backups`) are added as `ImportedWeight` records with `origin: 'rollback'`. Nothing is overwritten.
   - **They must count for carryover (GPT PR #3 review).** Under a "dated entry first" rule, a rollback weight would be hidden behind older v2 entries. So each rollback import carries `observedAt`, and carryover takes the newest of the latest dated entry and the rollback imports (§6).
   - **`observedAt` source:** v1.6 appends `{key, value, at}` to a `liftbuddy:v16-weightlog` key on each weight save, and the delta import uses that `at`. If the log is missing, it uses the time of the roll-forward. That time is still later than every v2 entry, because v2 isn't in use during a rollback.
   - The rehearsal (rule 5) asserts that a weight logged in v1.6 is the carryover after rolling forward.
**Phase 3 gate (GPT, 2nd PR #3 review). Must be specified and tested before the v1.6 build:**
- the v2 → v1 weight transfer runs **once per rollback**, recorded against a per-rollback baseline, and never again on later v1.6 boots, where it could overwrite weights entered during the rollback;
- rollback changes are imported from an **idempotent log**, with an ID per log entry, after that baseline;
- tests cover several v1.6 launches and repeated roll-forward imports.

**Gate status (2026-12-22):** specified in `docs/ROLLBACK_SPEC.md`, revision 3. Write fence: §2. Once-per-rollback transfer with its own identity and in-transaction guards: §3–4. Idempotent journal import and uncertain changes: §5. Failures, rehearsal and tests: §8, §10, §12. **Closed: approved by the owner 2026-12-22.**

5. Phase 3 acceptance includes a rehearsal on a preview: cut over → log a workout → deploy v1.6 → confirm the weight shows → log a new weight in v1.6 → roll forward → confirm nothing is lost **and the v1.6 weight is the carryover**.

## 10. Service worker and updates

- `sw.js` precaches the app shell (HTML, CSS, JS modules, icons, manifest). `scripts/stamp-sw.js` runs as Netlify's build command and writes `VERSION = <commit SHA>` and the file list into it. There's no manual version bumping and no forgotten files.
- Strategy: the app shell is cache-first; Google Fonts use a runtime cache (stale-while-revalidate). Supabase calls bypass the service worker.
- Updates: the new service worker installs in the background, and the app shows "Update ready: reload". It **never** calls `skipWaiting()` on its own, so code never changes in the middle of a session. Tapping the prompt sends `SKIP_WAITING` and reloads.
- `_headers`: `Cache-Control: no-store` on `/sw.js`. Netlify's default `max-age=0, must-revalidate` is fine for everything else.
- Registration: `register('/sw.js')`. No `?v=` query is needed once the version is stamped into the file itself.
- **Until cutover:** v2's worker is `/v2/sw.js`, registered with scope `./`. A worker's scope can't be wider than its own folder, so it can't intercept v1 at `/`. At cutover it moves to `/sw.js`, and v1's broken blob worker (D7) goes with v1.
- Manifest: split the 512 icon into separate `any` and `maskable` entries. Add `viewport-fit=cover` and safe-area padding (D8).

## 11. Mobile navigation and screens (L1, L4, L5, O14)

Bottom nav: **Week · Plan · Library · History**. The gear on the Week header opens Settings (account, sync status, backup/import, about/version).

| Screen | Purpose |
|---|---|
| **Week** (landing) | 7 compact day cards (L29) showing planned / in-progress / complete / missed states from saved records, with category accents. Swipe or arrows change the week. "Today" is highlighted in cobalt; rest is muted. Tap a day to open Day. Assign/move/swap/clear without opening a routine editor. |
| **Day** | Answers both core questions (L30–L34). One card per slot, in order, with stable columns: slot label, selected exercise (tap to expand that card's alternatives, each with its own last weight), an always-visible − / value / + stepper with direct entry, the previous weight shown separately, and a right-side circle that saves on tap. A completed card turns navy with a green check, in place. Per-set detail and form check are on-demand secondary details. "Finish workout" is a small secondary action. Move/swap/shift actions live in a day menu. |
| **Plan** | The active plan and its next step (from `SeqState`), the numbered rotation, saved plans, the rotation editor and plan activation (L38, §16). Skip and push back a day. Lists upcoming overrides. |
| **Library** | Routines (slots, ordered alternatives, required flags, category color) and Exercises (name, form-check URL, where used, read-only last weight; archive in Phase 5). No reps or targets (O17). (L39, L40, §16) |
| **History** | Workouts: saved sessions by month, read-only from their snapshot, with explicit Edit entries (O18). Exercises: dated weight observations plus imported undated values. No charts. (L41, §16) |
| **Settings** | Account and sync, backup/import, safe-mode tools, app version. |

Styling: Week and Day follow the approved design guide (L35) and ship with the MVP (O20). The guide's hex values are starting tokens in one `tokens.css`; they are normalized for contrast when built. Plan, Library and History follow design checkpoint 2 (`docs/design/DESIGN_CHECKPOINT_2.md`, L36–L41). Settings uses the same visual language.

## 12. Testing and release verification

- **Unit (`node --test`, no install):** `schedule` (projection, progression and rollover replay), `session` (status derivation), `carryover` (including ImportedWeight fallback), `validate`, `migrate/v1-to-v2` (synthetic, sanitized fixtures plus edge cases: renamed exercises, deleted routines referenced by cycles, corrupt values, empty database), and `html` escaping.
- **E2E (Playwright, 390×844, Chromium + WebKit):** first run; migration from a seeded v1 database; log a workout → reload → persists; auto-complete; reopen and correct; move/shift; offline reload; service worker update prompt; a read failure leads to safe mode with no write.
- **Data-integrity gate on every PR touching `db/`, `model/`, `migrate/` or `sync/`:** the migration fixture test must pass, and a round-trip test runs export → import → export and checks the files are identical. Real personal data is never committed (O16). It is verified locally with `scripts/verify-migration.js`.
- **CI:** one GitHub Actions workflow on every pull request runs unit tests plus Playwright. This uses the free Actions minutes and adds no services.
- **Release checklist (phone, on the deploy preview):** install to home screen; offline launch; log one exercise; reload; update prompt; check backup download. About 5 minutes per release.

Playwright is the only dev dependency (`devDependencies`, never shipped). It needs approval at Phase 2 because installing dependencies wasn't authorized for this planning phase.

## 13. GPT architecture review: required corrections (at `c964c03`)

| # | Finding | Resolution | Where |
|---|---|---|---|
| R1 | The date-based projection advanced the sequence on missed days, contradicting L9 | Progression (a pointer moved by outcomes) is separate from projection; history is frozen per day | §4.1–4.3 |
| R2 | Sync conflicts only resolved on pull; stale writes, outbox durability, deletions and cursor gaps not handled | Server-side guarded push function; `(rev, device_id)` ordering; outbox written in the same transaction; tombstones; gap-free per-user `server_seq` cursor | §7.1 |
| R3 | Imported undated weights were turned into fake dated workouts | `ImportedWeight` records, used only when no dated entry exists | §3, §6 |
| R4 | Sequence edits could change how past days display | Past days render only from frozen `DayRecord`s | §4.4 |
| R5 | No defined way to test migration across separate preview and production origins | Explicit "Import v1 backup" into a scratch store, plus a local Node verifier for real data | §9.1 |
| R6 | Routine editing was scheduled after cutover, which would remove a feature v1 has | A routine editor (and form-check editing) moves into the Phase 3 cutover scope | IMPLEMENTATION_ROADMAP Phase 3 |
| R7 | No recovery for workouts logged in v2 if a rollback happens | Prepared "v1.6" rollback build that reads v2's latest weights; both databases preserved; delta import on roll-forward; rehearsed before cutover | §9.2 |

## 14. Week/Day design checkpoint: implications (2026-12-19)

The design guide's §7 requirements, mapped to where this architecture handles them. These are requirements on the existing plan, not a parallel architecture.

| Requirement (guide §7) | Handled by | Status |
|---|---|---|
| Stable routine slot identity for movement memory | `Slot.id` UUID kept across edits and migration (§3) | Designed |
| Stable exercise identity for cross-routine weight memory, no false merges | `Exercise.id` (L14, L15), owner-reviewed merge list (O8) | Designed; O8 decided (merge list approved in the migration preview) |
| Dated entries and session snapshots; past workouts survive routine changes | `Session.routineSnapshot`, `Entry.exerciseName`, frozen `DayRecord` (§3, §4.4, R4) | Designed |
| Drafts separate from completed entries, resumed without inventing completions | `SessionDraft`, device-local; atomic commit; template-change rules (§3, §5.1, O19) | Designed; O19 decided |
| Movement recall from the last *completed* entry per slot; weight recall per exercise; deterministic order, deletions excluded, fallbacks | §6, §6.1 | Designed |
| Undated migrated values aren't fabricated workouts | `ImportedWeight` (§6, R3, O9) | Designed; O9 decided |
| Status and visuals driven by persisted data and required flags; atomic related writes | Derived status (§5); session + entry + draft in one transaction (§5.1) | Designed; O4 decided |
| No duplicate sessions or entries (rapid taps, reloads, navigation); completed slots show saved entries; resume the original workout after template changes | UUIDv5 session IDs, per-action UUIDv4 entry IDs (`pendingEntryId`), per-slot pending lock, render rules, session snapshot with alternatives (§5.1) | Designed |
| Visible save/sync errors; a check means a committed local write | §5, §8 rule 8, §7.1 sync status | Designed |
| Corrections keep historical identity | Correct vs Add another (O18, §5.1); re-derived carryover and memory (§6, §6.1) | O18 decided; edit/reopen UI needs design |
| Bonus doesn't inflate progress; no duplicate session after auto-complete | §5 | Designed |
| Sync, rollback and calendar semantics | R1, R2, R4 unchanged; L7 move/swap correction proposed (§4.6); rollback carryover corrected (§9.2, §6); O1–O3, O10 still open | §4.6 needs review before Phase 3 scheduling |
| Preserve templates, slot groups, form-check links, existing data, routine editing | L12, L25, R6, §9 | Designed |
| No real data or owner backups in the public repo | O16 | In force |


## 15. GPT review of PR #3 (at `e35f81c`): documentation corrections

| # | Finding | Resolution | Where |
|---|---|---|---|
| D1 | O9 still described imported weights as history entries, with a "higher weight" default, which contradicts R3 | Undated `ImportedWeight` with provenance; the owner picks the carryover value in the migration preview; no automatic highest | PRODUCT_DECISIONS O9, §3, §6 |
| D2 | Draft durability undefined | Session + Entry + draft removal in one transaction; drafts across routine edits, removed alternatives and reopened partial sessions | §5.1 |
| D3 | Session identity undefined | Deterministic `Session`/`Entry` IDs, a per-slot pending lock, render rules (completed = saved entries), and a snapshot with alternatives for resuming | §3, §5.1 |
| D4 | Carryover tie-breaking, exclusions, blank weights | The same total order as movement memory; deleted, undone and superseded entries excluded; blank weights skipped; per-set = last numeric set (O5) | §6 |
| D5 | Decision consistency (L27 vs O21; O19 is a Phase 2 concern; recommendations vs decisions) | L27 note rewritten; O19 placed in the Phase 2 schema; O5 and O18–O21 locked by the owner and moved out of the open table | PRODUCT_DECISIONS, ROADMAP Phase 2 |
| G1 | Moves and swaps could shift unrelated workouts (L7) | `consumedAhead` occurrence model; only Push back shifts, deliberately. **Needs review before scheduling is built.** | §4.6 |
| G2 | Rollback weights could be hidden by older dated entries | `origin: 'rollback'` + `observedAt`; carryover takes the newest; the rehearsal asserts it | §6, §9.2 |
| G3 | Migration decisions still open | O4, O8 and O9 are an explicit Phase 2 authorization gate | ROADMAP Phase 2 |

### 15.1 Second review (at `d72573e`)

| # | Finding | Resolution | Where |
|---|---|---|---|
| D6 | Composite string IDs vs the server's `uuid` primary key; correcting A → B could overwrite an existing B entry | All IDs are UUIDs: Session = UUIDv5 of date + routine; Entry = UUIDv4 per user action, carried as `pendingEntryId` so retries stay idempotent. Corrections and additions always create new entries, so nothing is overwritten. | §3, §5.1 |
| D7 | Carryover alternated between date ordering and completion-time ordering | One `recency` rule: performed date, then `completedAt`, then `id`. It covers entries, rollback observations and corrections (which keep their original `completedAt`). Backfills can't override newer workouts. | §6, §6.1 |
| G4 | Scheduling: the model is sound for isolated actions | Recorded as a **Phase 3 gate**, not solved now | §4.6, ROADMAP Phase 3 |
| G5 | Rollback: the initial transfer could re-run on every v1.6 boot; the import needs a baseline and idempotency | Recorded as a **Phase 3 gate**, not solved now | §9.2, ROADMAP Phase 3 |

## 16. Design checkpoint 2 (Plan, Library, History): implications (2026-12-21)

Source: `docs/design/DESIGN_CHECKPOINT_2.md`, recorded as L36–L41, O12/O17 and O22, with the owner's 2026-12-21 follow-ups (exercise history in Phase 3, O22 decided). These are requirements on the existing model, not a parallel architecture. **No schema change is needed**, and Phase 2's migration and backups are compatible as shipped.

| Requirement | Handled by | Status |
|---|---|---|
| Rotations of any length, with rest steps | `Sequence.steps` has no fixed length; the validator only requires at least one step. Migration creates 7 steps from v1's weekday cycle. | Supported |
| Several saved plans, one active | `Sequence[]` plus a single `SeqState` naming the active `sequenceId` | Supported |
| "Next step: X · Step k of N" from real progression | The first occurrence at or after `pointer` not in `consumedAhead`; *k* = that occurrence mod N, plus 1. A Week pin can make the next calendar day differ, so Plan doesn't read the calendar. | Supported; the exact rule after edits and activation is part of the scheduling gate |
| Activation with a chosen starting position; history and pins kept | Writes a new `SeqState` (sequenceId, pointer). `DayRecord`s and `Override`s are untouched. | **Phase 3 gate:** effective date, what happens to `consumedAhead`, and how today is treated |
| Rotation edits staged, then Save | The edit is an in-memory draft; Save writes the `Sequence` (and, if needed, the `SeqState` mapping) in one transaction | Supported; **current-step mapping after an edit is a Phase 3 gate** |
| Routine editor: name, color, slot order, required toggle, ordered alternatives | `Routine.name`, `colorId`, `slots` order, `Slot.required`, `Slot.exerciseIds` order. The first available alternative is the fallback (§6.1). IDs never change. | Supported |
| Staged routine Save, including exercises created in the picker | One transaction writes the routine and any new `Exercise` records, so Cancel leaves no orphan exercise | Design: verify when built |
| No unusable required slot | Save is blocked while a required slot has no non-archived alternative | Validation rule to add (Phase 3) |
| Edits never rewrite history | `Session.routineSnapshot` and `Entry.exerciseName` (§3, L16) | Supported |
| Exercise picker reuses global IDs; no duplicates in a slot | `Exercise.id` (L14, L15); a slot's `exerciseIds` are unique | Supported; uniqueness checked on Save |
| Exercise details: last weight with date and provenance | The carryover rule (§6) already ranks dated entries, rollback observations and `ImportedWeight`; details show the winner and where it came from | Supported |
| Archive: blocks selection, flags affected routines, reversible | `Exercise.archived`; affected routines = those whose slots list the exercise. Snapshots and history still resolve archived exercises. | Supported; **Phase 5** (see roadmap) |
| History lists saved sessions only, honest status | Derived status (§5) from `Session` + `Entry`; no sessions from `DayRecord` or `ImportedWeight` | Supported |
| Session detail from its snapshot; several entries per slot | `routineSnapshot`, entries by `sessionId`; a slot counts once (O18) | Supported |
| Edit entries = Day correction mechanics | §5.1 (Correct vs Add another, original `completedAt`, atomic commit) | Supported |
| Exercise history across routines, imported values separate | Entries by `exerciseId` (index `by_exercise`), ordered by the recency rule (§6); `ImportedWeight` shown in its own undated section | Supported; **Phase 3** (owner, 2026-12-21) |
| No reps or targets anywhere; per-set weights only | `Entry.sets` is `[{weight?}]`; legacy slot fields kept but unread (§3) | Decided (O12, O17) |
| Archive routine (restorable), delete inactive plan (undoable) (v1 parity, R6) | `Routine.archived`; `Sequence.deleted` (soft). Sessions, entries and `DayRecord`s keep resolving them (L16, §4.4). The active plan can't be deleted. | Decided (O22) |

**Not decided by this checkpoint:** every scheduling algorithm it touches (activation effective date, step mapping after an edit, resets, `consumedAhead`, misses, rest, move/swap/clear/assign/shift and pins) remains the §4.6 Phase 3 gate. The images show outcomes, not rules.

## 17. Phase 3 gates: scheduling and rollback specifications (2026-12-21, revised 2026-12-22)

Following the owner + GPT walkthrough (PRODUCT_DECISIONS), the two Phase 3 gates have their own specs. Revision 2 answers GPT's PR #6 review at `e1a1891`, and revision 3 its focused review at `04ddb78`.

- **`docs/SCHEDULING_SPEC.md`** (§4.6 gate). Main ideas: a pin consumes the occurrence on its own date; occurrences belong to a plan **revision**, so old pins can't affect a renumbered plan; projection and rollover apply a pending activation at the same date boundary; stale previews can't commit; each operation has its own list of invariants.
- **`docs/ROLLBACK_SPEC.md`** (§9.2 gate). Main ideas: a **write fence** (the origin says which build is active, Web Locks prove no other build is writing); separate identities for a v2 era, a rollback event and a data snapshot; an ordered journal; serialized imports; one comparison order for all weights; only completed weights become dated observations; a weight with an unknown date never silently beats a dated one.

**Schema 3.** The upgrade validates everything first, then commits in one IndexedDB `versionchange` transaction (`liftbuddy-v2` goes to version 2; `liftbuddy-db` stays at 1). Data Phase 2 legitimately produces is accepted: no `SeqState`, `none` steps, and unmatched weights with `exerciseId: null`. Only a contradiction stops it, with nothing written. Phase 2's durability protections are unchanged.

**New platform requirement:** Web Locks (Chrome 69+, Safari 15.4+). Without it, the app is read-only. Two additions at cutover: a small `liftbuddy-control` database and a `/lb-release.json` file in each deploy (ROLLBACK_SPEC §2.1).

**Nothing here is implemented or authorized.**

## 18. Settled while building the logging core (slice 3.3)

`model/carryover.js` holds §6 and §6.1, `model/session.js` holds §5 and §5.1, and `db.js` holds the transactions. Nothing in the approved rules changed. Where they left room:

| Point | What the code does |
|---|---|
| **✓ on a slot that's already logged** | Refused, in the same transaction that would write it. Only **Add another** creates a second entry, so a stale tab or a late tap can't. |
| **`pendingEntryId`** | The first of ✓'s two writes stores the id **and the exact values** in the draft. The same values tried again are the same action and keep the id. Different values are a new action. The second write goes through **only while the draft still holds exactly that action**: if it was cancelled, or anything newer was typed, the newer state stays and the save is refused (PR #9, L1). |
| **Correct and undo** | They need no pending id. Each one names the entry as it was shown, and is refused if that entry has changed or is gone, so neither can apply twice or over another tab's change. |
| **Add another** | `startAdd()` gives the addition its own id **when it's opened**, and that id becomes the entry's. Everything about it names that id. A repeat after it was saved, however late and from any tab, reports the same entry; if that entry has changed or been undone since, it's refused. A new addition is always a new id, even with identical values (PR #9, L2). While it's open it's the draft of a covered slot, shown beside the saved entries. |
| **✓ on an outdated screen** | ✓ passes back the slot's draft as the screen showed it (`seen`). If another tab has changed or cleared it since, the tap is refused and the newer draft stays; the screen should reload and say why. Trying the same action again is always allowed. Typing isn't checked this way: the last thing typed is the draft. |
| **Entries whose session is gone** | They're looked up under the workout's own id, so a new session can't silently adopt them. That workout is refused as damaged, with every record kept; other workouts aren't affected (PR #9, L3). |
| **Undo while the slot has another entry** | The slot is still covered, so its draft isn't restored. That would open an Add another the owner didn't ask for. |
| **Undoing the last entry of a finished workout** | Also clears `finishedAt`: there's nothing left to have finished. |
| **Finish** | Only for a partial workout. It does nothing on a complete one and is refused with nothing logged. |
| **Days to come** | A workout can't be started on a future date. One already started can always continue, for example after flying west. |
| **Weights outside the input limits** (Q-H) | Accepted only if that number is already stored: the exercise's last weight, the draft or the entry being corrected. − on 2,500 goes to 2,000; + leaves it. |
| **Per-set entries** | Store `sets` and no `weight`, so there's one source for the carryover weight. |
| **Damaged records** | Problems in **this** workout's records refuse the write. Damaged history elsewhere doesn't block logging. Memory uses only records that pass the same checks as a whole dataset, references included; the rest, with whatever depends on them, are left out and returned in `skipped` for the screen to report (PR #9, L3). Two imports of one event, or two starting weights for one exercise, are both left out. |
| **New dataset checks** (PR #9, L3) | An entry's exercise must be one of its slot's choices in the session's snapshot, and a correction must be of an entry in the same session and slot. Restore refuses a file that breaks either. |
| **The same observation** (PR #9, L4) | Equal ids compare equal, and nothing else is compared (ROLLBACK_SPEC §5.4). |
| **An unreadable draft** | Copied to `quarantine` before it's replaced. |
| **Old drafts** | `pruneDrafts()` runs when the app opens, and removes only what gate G2 below allows. |

**Mandatory integration gates (GPT, PR #9 review).** G1 and G2 must be enforced and tested before the Day screen ships. **Enforced since slice 3.4, §19.** G3 was added in the PR #10 review.

| Gate | Requirement |
|---|---|
| **G1** | The schedule rollover settles **before** a past-dated workout is logged or corrected, also when the action crosses midnight. A backfilled entry must never advance a rotation that hadn't been settled yet. |
| **G2** | Draft pruning tells dormant drafts from recoverable pending completions and partial workouts still in progress. Recoverable work is never deleted only because its workout date is more than 14 days old. |
| **G3** (PR #10 review; **open**, slice 3.6) | Schedule actions read the clock after their last database read, at the same kind of decision boundary as logging (§19). Today `scheduleTx` reads it before its last reads, so an action could be decided with yesterday's date. Must be fixed and tested **before any scheduling control can be used**. |

## 19. App shell and Week (slice 3.4)

`model/week.js` works out what a week shows, `ui/screens.js` turns it into HTML, and `main.js` loads, draws and wires. The tokens are in `css/tokens.css`; a unit test checks the contrast of every pair used.

**How the gates are enforced**

| Gate | What the code does |
|---|---|
| **G1** | The transaction that would write a session or an entry reads the schedule too, and decides at one point (below). If the workout's day has passed and isn't settled, it writes nothing. `db.js` then runs the rollover and tries the same action again. This covers ✓, Add another, Correct, Undo and Finish, and there's no way to log around it. If the rollover can't run, the action is refused with that reason. |
| **G1, the decision boundary** (PR #10, B1) | The clock is read **after every asynchronous read has finished**, in the same synchronous step that computes the change, checks the gate and issues the writes. A transaction can be created before midnight, wait for another tab or its own reads, and decide after it: the later date is the one that counts. If midnight passes after that step, the action was decided before midnight and belongs to that day. No rollover can run in between, because the transaction holds the schedule until it ends. |
| **G1, the settlement marker** (PR #10, B1) | `lastRolloverDate` is trusted only from one valid, undeleted `SeqState` with the fixed id. Otherwise the day counts as unsettled, and the rollover refuses with what's wrong. |
| **G1, at midnight** | What was decided before midnight counts for that day. A ✓ whose entry is decided after midnight is a later entry: if nothing else was logged, the day is `missed`, the entry is kept on its date, and the rotation holds. |
| **G1, damaged days** | Today can still be logged when an earlier day can't be settled: today's entries don't decide what an earlier day becomes. |
| **G2** | A draft goes only if its day **and** its last change are more than 14 days back, no ✓ or addition in it is unfinished, and its workout was never started, or is complete or finished. **The workout must also pass the same checks as any write to it** (session id, shapes, every reference to its slots, exercises and corrections), read in the same transaction. If it doesn't, or an entry of no session at all could be its, the draft stays (PR #10, B2). **So does a draft, started or not, whose routine or exercise is missing or malformed.** The app only archives those or marks them deleted, so a missing one is damage; a slot or choice the routine no longer has is an ordinary edit and keeps nothing. Drafts of other workouts aren't affected. |

**Points settled while building**

| Point | What the code does |
|---|---|
| **When days are settled** | On opening, after a migration or restore, when the app is visible again, and at midnight. A tab that can't save works out the same result in memory and writes nothing. |
| **What a day shows** | Settled days: the DayRecord's plan. Today and later: the projection. Either way the state comes from the entries, so a later correction shows. Names and colors of logged workouts come from their snapshot. Workouts nobody planned are listed under the planned one. |
| **Honest unknowns** | "No record" for days before the schedule began, "Not tracked in the old app" for v1's past plans, "Not settled yet" if the rollover can't run. None of them is shown as missed. |
| **Damaged records** | A damaged workout is marked on its day and the rest of Week still shows. A damaged schedule shows its problem and a way to the backup. |
| **Navigation** | The address holds the screen (`#week`, `#day/<date>/<routine>`), so the phone's Back works. Changing weeks replaces the address instead of adding to it. |
| **Workout colors** | Each of v1's seven colors has a jewel tone, and a workout keeps the color it was given. The guide's colors per workout are proposals, "not data-migration rules" (§3.1), so nothing is recolored. |
| **Opening a day** | A read-only view of the movements, the remembered exercise and its last weight. Slice 3.5 replaces it. |
| **Plan, Library, History** | Plan and Library list what's saved, read-only; History says it isn't built yet. Slices 3.7 to 3.9 build them. |
