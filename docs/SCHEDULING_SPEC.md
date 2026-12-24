# LiftBuddy: Scheduling specification (Phase 3 gate, TECHNICAL_ARCHITECTURE §4.6)

Status: **approved by the owner 2026-12-22** (PR #6 at `3e4327d`, revision 3). It answers findings S1–S4 of the PR #6 review and the Undo follow-up (§13). Slices are authorized one at a time, each with its own review; slice 3.1 is merged and 3.2 (this engine) is in review. §14 lists what the implementation had to settle.

It implements the owner's decisions of 2026-12-21 (O1, O1a, O1b, O2, O3, plan activation, active-plan editing) with L6–L10, L29, L38, R1 and R4, and follows the Q-A to Q-G answers in §11. It replaces architecture §4.1–4.5 and refines §4.6.

All examples use synthetic data.

---

## 1. Terms

| Term | Meaning |
|---|---|
| **Plan** | A `Sequence`: an ordered list of steps. A step is a routine id, `rest`, or `none`. Any length ≥ 1. At most one plan is active, and there may be none. |
| **Open step** | A `none` step. v1 cycles could leave a day unassigned, and Phase 2 migration keeps those as `none` (`v1-to-v2.js`, `mapRoutineRef`). |
| **Row** | One position in a plan. Two rows can name the same routine. |
| **Revision** (`rev`) | A number identifying one numbering of one plan's occurrences. A new one is issued at every activation and every edit that changes the steps. Never reused. |
| **Occurrence** | One use of a row, written `{ rev, n }`: row `n mod len`. An occurrence number means nothing without its revision. |
| **Pointer** | The lowest occurrence of the current revision that rollover hasn't passed. |
| **Pending occurrence** | The first occurrence ≥ pointer that isn't consumed. Plan shows it as "Next step". |
| **Pin** | A live `Override`: a date set by hand to a routine, `rest` or `none`. |
| **Consumed occurrence** | An occurrence that a pin took the place of (§3.2). Never projected. |
| **Schedule day** | `max(today, lastRolloverDate + 1)`: the first date that is projected. Normally it's today; they differ only after the clock moves back (§5.1). |

Dates are local calendar keys (`YYYY-MM-DD`).

## 2. Stored state (schema 3)

New fields are marked **new**. §10 covers the upgrade.

```
Sequence  { id, name, steps: (routineId | 'rest' | 'none')[], order, deleted, ... }   // unchanged
SeqState  { id,                                     // exactly one record, even with no active plan
            sequenceId: uuid | null,                // null = no active plan (new: nullable)
            rev, nextRev,                           // new: current revision; next one to issue
            pointer, consumedAhead: number[], lastRolloverDate,
            missRecordedFor: number | null,         // new: the pending occurrence, if its miss is recorded (derived)
            carriedMisses?: [{ n, date }],          // new: misses recorded under an earlier revision, renumbered (§7.2)
            pendingActivation: { sequenceId, rev, pointer, effectiveDate } | null,   // new
            scheduleVersion,                        // new: +1 on every write that can change the schedule
            ... }
Override  { id, date, value,
            consumes: { rev, n } | null,            // new: live consumption, remapped by plan edits
            pinnedOver: { rev, n } | null,          // new: audit only, written once, never remapped
            kind: 'assign' | 'move' | 'swap' | 'clear' | 'skip' | 'shift' | 'migrated',   // new
            actionId: uuid | null,                  // new: shared by the pins of one action; null = can't be undone
            actionSize: 1 | 2,                      // new: how many pins that action made
            prior: { value, kind } | null,          // new: what this pin replaced, for one level of Undo
            deleted, ... }
DayRecord { id, date, planned, source: 'sequence' | 'manual' | 'none',   // 'none' is new: no active plan
            outcome,
            sequenceId?, rev?, occurrence?, reason?: 'repeat-miss' | 'open-step',   // new: audit only
            ... }
```

- A date has at most one live pin (`Override.id = uuidv5('override:' + date)`). Re-pinning updates that record. Pinning a date whose record is deleted starts afresh: nothing carries over from the deleted pin.
- **Live consumption is derived.** For a revision *r* with pointer *p*, it's `{ consumes.n | pin is live, consumes.rev = r, consumes.n ≥ p }`. **A pin from another revision consumes nothing**, so a spent occurrence can't come back when a later edit restarts numbering.
- **History and scheduling are separate.** `pinnedOver` and the DayRecord audit fields say what happened under which revision. No rule reads them, with one exception: **which occurrences already have a recorded miss** comes from the `missed` DayRecords of the current revision, plus `carriedMisses` (I6).
- `SeqState.consumedAhead` stays for compatibility. It's rewritten with the derived set for the current revision in every schedule write. If they differ at boot, the pins win.

## 3. Projection

### 3.1 The function

```
project(today, state, plans, pins, from, to):
  base  = max(today, state.lastRolloverDate + 1)                 // the schedule day
  S     = { plan: state.sequenceId, rev: state.rev, n: state.pointer }
  for each date d from base through to:                          // always starts at base
    a = state.pendingActivation
    if a and d ≥ a.effectiveDate and S isn't already a:
      S = { plan: a.sequenceId, rev: a.rev, n: a.pointer }       // the boundary, before d is evaluated
    if pin on d        → { d, pin.value, source 'manual' }
    else if no S.plan  → { d, 'none', source 'none' }
    else: while S.n is consumed in S.rev: S.n++
          → { d, steps[S.n mod len], source 'sequence', rev: S.rev, occurrence: S.n };  S.n++
  return only the dates ≥ from
```

- **A later start date.** Next week's screen passes `from` = that Monday. The walk still begins at the schedule day, because the pointer belongs there. Starting the walk at `from` would show the pending workout on every week opened.
- **Dates before the schedule day** come from DayRecords, never from projection.
- **Future activation.** Dates before `effectiveDate` use the current plan. Dates on or after it use the new plan. This is the same rule rollover uses, so a preview and the later result can't disagree.

### 3.2 What a pin consumes

When an unpinned date becomes pinned, the pin consumes the occurrence projected there, **with the revision it was projected under**. Exceptions:
- a Shift pin consumes nothing (§6.6);
- a date with no active plan has nothing to consume.

Re-pinning a pinned date keeps its `consumes`. So a pin consumes at most one occurrence, always from its own date, and that gives "no cascade" (L7, L29).

## 4. Invariants, and where each one applies

| # | Invariant |
|---|---|
| **I1** | The projection is a pure function of today, `SeqState`, plans and pins. |
| **I2** | **No cascade.** Dates the operation doesn't name keep the same value, source and occurrence. |
| **I3** | **Shift.** With D′ the first unpinned date ≥ D: dates before D′ and all pins are unchanged; the unpinned dates after D′ take, in order, what D′ and the unpinned dates after it had. Across a pending activation, this holds within each plan's own dates. |
| **I4** | No occurrence `{ rev, n }` is projected twice. A consumed one is never projected. No two live pins consume the same one. |
| **I5** | The pointer doesn't change. |
| **I6** | A missed rotation workout leaves the pointer in place, with exactly one `missed` DayRecord per missed occurrence. |
| **I7** | Existing DayRecords, sessions and entries are unchanged. |
| **I8** | No `Session`, `Entry` or `SessionDraft` is created, changed or deleted. |
| **I9** | Rollover is atomic and idempotent. N days at once equals N daily rollovers. |
| **I10** | Within a revision, the pointer never moves back. |
| **I11** | Pins on dates the operation doesn't name keep their date and value. |

They don't all apply to every operation. Tests assert exactly the marked ones:

| Operation | I1 | I2 | I3 | I4 | I5 | I6 | I7 | I8 | I9 | I10 | I11 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Assign, Replace, Move, Swap, Clear, Skip | ✓ | ✓ | | ✓ | ✓ | | ✓ | ✓ | | ✓ | ✓ |
| Shift | ✓ | | ✓ | ✓ | ✓ | | ✓ | ✓ | | ✓ | ✓ |
| Undo right after the action | ✓ | exact restore | | ✓ | ✓ | | ✓ | ✓ | | ✓ | ✓ |
| Later Undo, Revert to plan | ✓ | only as previewed | | ✓ | ✓ | | ✓ | ✓ | | ✓ | ✓ |
| Activate, cancel activation, edit a plan | ✓ | only as previewed | | ✓ | new `rev` | | ✓ | ✓ | | ✓ | ✓ |
| Rollover | ✓ | | | ✓ | §5.2 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Log, correct, finish, backfill | ✓ | ✓ all dates | | ✓ | ✓ | | DayRecords | | | ✓ | ✓ |
| Archive/restore routine, delete/restore inactive plan | ✓ | ✓ all dates | | ✓ | ✓ | | ✓ | ✓ | | ✓ | ✓ |

## 5. Rollover

### 5.1 When and how

It runs at boot, when the app becomes visible, and at local midnight while open. In **one** `readwrite` transaction it:

1. re-reads `SeqState`;
2. for each date *d* from `lastRolloverDate + 1` through yesterday: **applies a pending activation if `d ≥ effectiveDate`**, then evaluates *d* (§5.2), writes its DayRecord and moves `lastRolloverDate`;
3. **settles today:** applies a pending activation if `today ≥ effectiveDate`. This runs even when there were no days to process.

**Applying an activation** copies `sequenceId`, `rev` and `pointer` into `SeqState`, starts with no recorded misses and clears `pendingActivation`. No pin is rewritten: pins from the old revision consume nothing under the new one.

- **Step 3 fixes the late activation.** With E = Wednesday, a Wednesday boot processes Tuesday under the old plan, then activates. Even if step 3 hasn't run yet, §3.1 already projects Wednesday from the new plan, so what's shown and logged is right either way.
- **Two tabs or a repeated trigger:** the second transaction finds nothing left to do. A failed transaction changes nothing and is retried. `DayRecord.id = uuidv5('day:' + date)`.
- **No active plan:** rollover still runs, so pins become DayRecords.
- **The clock or time zone moves back:** dates up to `lastRolloverDate` stay frozen and nothing is rewritten. Projection starts at the schedule day.
- **Long inactivity and restarts** need nothing extra. Rollover depends on dates, not timers.
- **The pending activation's plan is missing or deleted** (damaged data, since §7.4 prevents it): it isn't applied. The current plan stays, and Plan shows the problem.

### 5.2 Evaluating a date

**S(R)** is the session on *d* for routine R with at least one completed, non-deleted entry.

| Projection of *d* | What happened | DayRecord `planned` / `outcome` | Progression |
|---|---|---|---|
| rotation, **Rest** at *n* | anything | rest / `rest` | pointer = *n* + 1 |
| rotation, **open step** at *n* | anything | none / `none`, reason `open-step` | pointer = *n* + 1 |
| rotation, routine R at *n* | S(R), all required slots covered | R / `done` | pointer = *n* + 1; miss cleared |
| rotation, routine R at *n* | S(R), not all covered | R / `partial` | pointer = *n* + 1; miss cleared (**O1b**) |
| rotation, routine R at *n* | no S(R), no miss recorded for *n* | R / `missed` | pointer stays (**O1**) |
| rotation, routine R at *n* | no S(R), a miss already recorded for *n*, on any earlier day | none / `none`, reason `repeat-miss` | pointer stays (**O1a**) |
| pinned routine R | S(R) | R / `done` or `partial` | none |
| pinned routine R | no S(R) | R / `missed` | none (**Q-C**) |
| pinned `rest` | anything | rest / `rest` | none |
| pinned `none` | anything | none / `skipped` for kind `skip`, otherwise `none` | none |
| no active plan, unpinned | anything | none / `none`, source `none` | none |

- **Open steps pass with the day, like Rest.** There's nothing to log, so holding would stall the rotation forever. That matches v1.
- **The logged workouts are checked first.** A session or entry with a bad shape or id, an unresolved reference (an entry in a slot its session doesn't have, for example), or a second session for the same routine and date stops the rollover, and nothing is written.
- **Outcome is a snapshot.** Week and History show a session's current status from its entries, so a later correction shows there. The pointer isn't revisited.
- A session for a different routine than planned stays in History and doesn't count for R.

## 6. Actions

### 6.0 Committing safely

Every action is one `readwrite` transaction.

- **Stale previews can't commit.** Opening a confirmation or preview records `{ scheduleVersion, today }`. The commit transaction re-reads both. If either changed (another tab, a rollover, midnight), it aborts, writes nothing, and the preview is rebuilt with "Your schedule changed. Check it again." It never applies the old result to the new state.
- Actions are computed inside the transaction from the records read there, never from the screen's copy.
- Only dates ≥ the schedule day can be changed.
- **"Changes" means the full identity:** value, source, revision and occurrence. Two days of Push aren't the same Push. `changedDates` covers the days through the first one after every pin and plan boundary. That's enough to know whether anything changes, but it isn't a list of every later date that does.
- **A start date the owner didn't choose is bound to the preview.** The default (§7.1) depends on today's log, which doesn't move `scheduleVersion`. If it differs at save, the save is stale.
- An action that changes any unnamed date shows a preview of the next 14 days first (Shift, some Undos and Reverts, plan changes).

### 6.1 Assign / Replace (Q-A)
Pin D = value, kind `assign`. If D held a rotation step, **that step is used up for this round**. The confirmation says so before saving: *"Push won't come back until the next round. To keep it, move it instead."*

### 6.2 Move A → B
- **B holds a rotation step:** it's a Swap (§6.3).
- **B is pinned, or there's no active plan:** pin B = A's value and A = `none`, kind `move`, one `actionId`. B's previous pinned value is replaced and kept in `prior`.
- Moving an already pinned workout follows the same rules.

### 6.3 Swap A ↔ B
Pin each date with the other's value, kind `swap`, one `actionId`.

### 6.4 Clear D
Pin D = `none`, kind `clear`.

### 6.5 Skip (O2, Q-B)
Skip applies to the pending occurrence when it's a **workout** and there's an active plan. Pin the date it projects on = `none`, kind `skip`. The day stays empty and later dates don't move.

### 6.6 Shift plan from here (L8, O3)
Pin D′, the first unpinned date ≥ D, = `rest`, kind `shift`, consuming nothing. Later rotation dates move back one unpinned day. Pins stay. It needs an active plan.

### 6.7 Undo and Revert to plan
These are different, and the screen names them differently.

- **Undo** reverses one whole action, on all its dates, and goes **one level** back. A pin with `prior` gets that value and kind back, with `actionId` and `prior` null. A pin without one is deleted, which releases its occurrence.
  - It's offered only while the action is complete: the number of live pins with that `actionId` equals `actionSize`, and all of them are on dates ≥ the schedule day.
  - Re-pinning a date gives it a new `actionId`, and reverting deletes the pin. Either one breaks the group for good, so Undo isn't offered for the half that's left.
  - **A restored pin can't be undone further.** It doesn't get its old `actionId` back, so undoing a later change can never revive an earlier action. "Revert to plan" still works on it.
- **Revert to plan** deletes the pin on one date, which rejoins the rotation. It's always available on a pinned date ≥ the schedule day. If the pin came from a Move or Swap, the preview says the other date is not changed.
- Both are computed first. If any other date would change, for example because a miss moved the rotation in the meantime, the 14-day preview is shown before saving.

### 6.8 Missed workouts (O2, Q-F)
Nothing automatic happens. The missed workout stays pending and projects on the next unpinned date. It carries a small passive label, "(missed Mon)". Move, Shift and Skip are available.

### 6.9 Logging on a past date (Q-E)
Allowed. It never changes the schedule, a DayRecord or the pointer. If the pending workout really was done that day, the owner can Skip it.

## 7. Plans

### 7.1 Activation
Choose a plan, a starting row *s*, and an effective date E, today or tomorrow. The default is today if no session dated today has a completed entry, otherwise tomorrow.

- Activation writes `pendingActivation = { sequenceId, rev: nextRev++, pointer: s, effectiveDate: E }`. If E is today, the same transaction settles it at once (§5.1 step 3).
- **Existing pins** keep their date and value. They belong to the old revision, so the new rotation **flows around them** (Q-D).
- **Pins made before the boundary** on dates ≥ E consume occurrences of the pending revision, because that's what those dates show (§3.2).
- **Replacing or cancelling** a pending activation is previewed. Revisions are never reused, so pins made against the dropped one consume nothing.
- Until E, Plan shows the current plan and "Starts tomorrow: X".
- Sessions, entries and DayRecords aren't touched.

### 7.2 Editing the active or pending plan
The draft keeps each row's original index, so rows keep their identity through reorders and replacements. Repeated routines stay distinct.

On Save, for the plan state being edited (pointer *p*, revision *r*, pending occurrence *P*):

1. **Anchor.** *A* = *P* if its row survives (moved or replaced). Otherwise *A* is the next occurrence after *P*, in the old order, that isn't consumed and whose row survives.
2. **If no old row survives,** Save asks for a starting step. It never falls back to Step 1.
3. **New numbering.** Issue a new `rev`. The new pointer is the new index of *A*'s row.
4. **Remap live consumption only.** For each live pin consuming an occurrence of *r* at or after *p*:
   - before *A*, or its row was removed → `consumes` = null;
   - otherwise it's the *k*-th use of its row counted from *A*, and it maps to the *k*-th use of that row counted from the new pointer.

   Pins with an older revision, or an occurrence before *p*, are **not touched**. They're spent.
5. **Recorded misses** follow their workout. Each missed occurrence at or after *p* is renumbered as in step 4 and kept in `carriedMisses`, unless its row was removed or now holds a different step: that's a new occurrence, which can be missed. DayRecords aren't touched. Validation refuses a carried miss unless its date has a `missed` rotation DayRecord, on a settled day, for the same workout, from an earlier revision of the active plan. A day can't be carried twice, or for an occurrence the current revision already records as missed.
6. The plan, `SeqState` and the remapped pins are written in one transaction.

**Which states are remapped.** Editing the active plan remaps the current state. Editing the plan of a pending activation remaps that state's start row and pins, and `effectiveDate` stays. If it's the same plan in both, both are remapped, each with its own new revision. Editing any other plan only saves its steps. Renaming never issues a revision.

**Preview before Save:** "Next: X · Step k of N", and the next 14 days before and after. Open steps can be kept, moved, replaced or removed. The editor doesn't add new ones.

### 7.3 Archived routines (Q-G)
Archiving changes no plan, pin or date. Existing assignments stay, flagged "Archived", and can still be logged. Restoring clears the flag. Archived routines aren't offered for new steps or pins.

### 7.4 Deleting a plan (O22)
Refused for the active plan **and for the plan of a pending activation**; cancel the activation first. Otherwise it's a soft delete that can be undone, with no effect on the schedule. Undo restores the plan as saved, not active.

### 7.5 No active plan
This is v1 with Cycle Mode off, and it's a valid state. Unpinned dates are open. Assign, Move, Swap and Clear work and consume nothing. Skip and Shift aren't offered. Activating a plan starts a rotation as in §7.1.

## 8. Today, midnight and corrections
- Completing today's workout doesn't move the schedule. The pointer moves at rollover.
- A session belongs to the date it was started for. Entries saved after midnight stay with it. If the day froze as `partial`, the session can still become complete, and History shows that.
- Correcting a past session changes only its entries.

## 9. Worked examples

Plan **PPRL** = [Push, Pull, Rest, Legs], active on Mon 2027-01-04, pointer 0, revision 1. `*` marks a pin.

| | Mon 4 | Tue 5 | Wed 6 | Thu 7 | Fri 8 | Sat 9 | Sun 10 |
|---|---|---|---|---|---|---|---|
| **Baseline** | Push·0 | Pull·1 | Rest·2 | Legs·3 | Push·4 | Pull·5 | Rest·6 |
| **E3** Move Thu → Sat (a swap) | Push·0 | Pull·1 | Rest·2 | Pull* | Push·4 | Legs* | Rest·6 |
| **E4** Clear Fri, then Move Thu → Fri | Push·0 | Pull·1 | Rest·2 | none* | Legs* | Pull·5 | Rest·6 |
| **E4, undo the Move** | Push·0 | Pull·1 | Rest·2 | Legs·3 | none* | Pull·5 | Rest·6 |
| **E5** Shift from Tue | Push·0 | Rest* | Pull·1 | Rest·2 | Legs·3 | Push·4 | Pull·5 |
| **E6** E3, then Push done Mon and Pull missed Tue | done | missed | Pull·1 | Pull* | Rest·2 | Legs* | Push·4 |

E4's undo brings back the cleared Friday. It doesn't also undo the Clear, and no further Undo is offered for Friday.

**E1. Misses (O1, O1a).** Push is done Monday, then nothing until Friday. Tue `missed`, Wed and Thu `none`. Friday shows Pull·1.

**E2. Partial (O1b).** One of five required slots is done Tuesday. Tuesday is `partial`, and Wednesday shows Rest·2.

**E7. Skip.** Skipping Monday leaves it empty and Tuesday stays Pull·1. Undo restores Push·0.

**E8. Activation at the boundary (S1).** Today is Tue 5 and Pull has a completed entry. Activate UL = [Upper, Lower] at Lower. E defaults to Wed 6.

| Viewed or opened on | Result |
|---|---|
| **Tuesday (preview)** | Tue Pull·1, Wed Lower·1, Thu Upper·2 |
| **Wednesday (boot)** | Tue frozen `done` under PPRL. UL is active **now**; today is Lower·1 |
| **Wednesday, Lower logged** | Counts for Lower·1. On Thursday: Wed `done`, today Upper·2 |
| **First opened again on Saturday, nothing logged after Tuesday** | Tue `done` (PPRL), Wed Lower `missed`, Thu and Fri `none`, today Lower·1 |

**E9. Editing after several rounds (S2).** Tue 5 was cleared, consuming `{1, 1}`. The rotation then ran to Thu 14 (pointer 10, Rest next), and Sun 17 is cleared, consuming `{1, 13}`. Reorder to [Legs, Pull, Push, Rest]:
- Rest is still next. New revision 2, pointer 3.
- The upcoming clear is remapped: `{1, 13}` is the first Pull after the anchor, so it becomes `{2, 5}`.
- Tuesday's old `{1, 1}` is untouched and consumes nothing.
- Result from Thu 14: Rest·3, Legs·4, Push·6, none*, Rest·7, Legs·8, Pull·9.

**E10. A half-changed swap (S3).** After E3, Sat is reassigned to Push. Undo is no longer offered for the swap. "Revert to plan" on Thu gives Legs·3 and leaves Sat as Push.

**E11. A v1 cycle with an open day (S3).** [Push, none] from Monday, Push done: Tue is `none` (open step), and Wed shows Push·2.

## 10. Upgrade from schema 2 to 3

**How it runs**
1. **Preflight, read-only.** Read every store, compute the schema-3 dataset in memory, and validate all of it. Any problem stops here with nothing written, and the app opens in safe mode with the report and recovery downloads.
2. **Commit.** Open `liftbuddy-v2` at IndexedDB version 2. Inside the single `versionchange` transaction, re-read the records, repeat the same synchronous transform and validation, and write. Any mismatch aborts, which leaves version 1 and all its data as they were.
   - Values that need async hashing are computed in preflight.
   - The version change is also a fence between v2 builds: an older v2 tab's connection is closed by `versionchange`, and it can't reopen the database at version 1.

**What changes**

| Phase 2 data | Schema 3 |
|---|---|
| `SeqState` present | `rev` 1, `nextRev` 2, `missRecordedFor` null, `pendingActivation` null, `scheduleVersion` 1 |
| **No `SeqState`** (Cycle Mode off, or its default cycle was missing) | One is created with `sequenceId: null`, `pointer` 0, `consumedAhead` []. `lastRolloverDate` is the day before the migration's local date, adjusted if needed so that every DayRecord is on or before it and every pin is after it |
| Pins, with a `SeqState` | kind `migrated`; `consumes` and `pinnedOver` = `{ rev: 1, n: pointer + days from (lastRolloverDate + 1) to the date }` |
| **Pins, without one** | kind `migrated`; `consumes` and `pinnedOver` = null |
| Plans with `none` steps | Unchanged |

- **Check for pins with a `SeqState`:** the derived set must equal the stored `consumedAhead`. Phase 2 wrote both from the same formula and never edits either, so a difference means damaged data. It stops the upgrade.
- The weight-related part of the upgrade, unmatched weights included, is in ROLLBACK_SPEC §6.
- **Fresh migrations** from v1 write schema 3 directly, through the same function.
- **Backups:** `validateV2Backup` accepts schema 2 (upgraded in memory, then validated) and 3. It refuses anything newer.
- **New validation:** exactly one `SeqState`, with the fixed id `uuidv5(NS.migrate, 'seqstate:active')`; no live consumption used twice; `rev` and any pending `rev` below `nextRev`; a pending activation refers to an existing, non-deleted plan; a plan is required only when `sequenceId` isn't null.

After cutover, the first missed workout breaks v1's weekday alignment. That follows from L6 and L9.

## 11. Answers the spec follows

GPT recommended these in the PR #6 review, and the owner relayed them on 2026-12-22. They become final when the owner approves this spec.

| ID | Answer | Where |
|---|---|---|
| Q-A | Replacing a planned workout uses up its step, and the confirmation says so | §6.1 |
| Q-B | Skip leaves the day empty; later dates don't move | §6.5 |
| Q-C | Missing a hand-placed workout doesn't hold the rotation | §5.2 |
| Q-D | A new rotation flows around pinned dates | §7.1 |
| Q-E | Logging on a past date never changes the schedule | §6.9 |
| Q-F | A passive "(missed Mon)" label | §6.8 |
| Q-G | Archived routines keep their assignments, flagged | §7.3 |

**Consequences worth knowing** (needed to make the rules work, not separate features): open steps pass with the day (§5.2); an edit that removes every old row asks for a starting step (§7.2); a plan waiting to start can't be deleted (§7.4).

## 12. Acceptance tests

`node --test`, synthetic fixtures, a mocked clock. **The named regressions must pass before the generator is relied on.** Each test asserts the invariants marked for its operation in §4, and no others.

**Named regressions for the PR #6 findings**

| Test | Case |
|---|---|
| **RS1a** | Tuesday preview of a Wednesday activation: Tue old plan, Wed on new plan (E8) |
| **RS1b** | Wednesday boot: activated the same day, Tuesday frozen under the old plan |
| **RS1c** | Wednesday logging, both with step 3 already run and with the app left open past midnight |
| **RS1d** | Catch-up across the boundary by 1, 3 and 30 days, equal to daily rollovers |
| **RS1e** | A pin made on Tuesday for Thursday consumes the new plan's occurrence; the activation is then cancelled or replaced |
| **RS2a** | Edit after three full rounds with one spent and one upcoming consumed occurrence: exact E9 result |
| **RS2b** | A past pin whose occurrence is still ahead (a miss held the pointer), then an edit: remapped, not lost |
| **RS2c** | Edit, run, edit again, activate, and return to the first plan: no old consumption reappears; every `pinnedOver` is unchanged |
| **RS3a** | `none` steps: projection, rollover, as the pending step, editing (E11) |
| **RS3b** | No active plan: every action, rollover, then activation |
| **RS3c** | Projection for a week 1, 4 and 52 weeks ahead equals the same dates in one long projection |
| **RS3d** | Pending activation whose plan is edited, renamed or deleted (refused), and where it's the active plan restarted at another step |
| **RS3e** | Move or Swap, then one side is reassigned, cleared, reverted or passes: Undo not offered; Revert affects one date (E10) |
| **RS3f** | Undo of a Move onto a cleared date restores the Clear (E4) |
| **RS3h** | One level of Undo: Clear → Move → Undo → another Undo is refused and changes nothing; Revert to plan still works. Move, reassign one side, undo that: the Move's own Undo stays unavailable |
| **RS3g** | A stale preview: a second tab's action, a rollover, or midnight between preview and commit. Nothing is written and the preview is rebuilt |
| **RS4a** | Upgrade with no `SeqState`, with and without pins |
| **RS4b** | Upgrade with pins and a `SeqState`: consumption equals Phase 2's; the 28-day view is unchanged |
| **RS4c** | Damaged `consumedAhead`, or an abort injected mid-commit: version 1 data byte-identical |

**Coverage by area**
- **S1–S9, projection and rollover:** plan lengths 1, 4, 7 and 9 with repeated routines; Rest vs unplanned days off; misses and repeats; partial then corrected; gaps of 1 to 400 days; double and two-tab rollover; clock and time-zone changes; sessions across midnight; a session for another routine.
- **S10–S14, actions:** each action on rotation dates, pinned dates and today with a session; Skip after pins and of a missed workout; Shift before and after pins; immediate and later Undo; Revert.
- **S15–S18, plans:** activation today and tomorrow and the default rule; reorder, replace, insert and remove, including the pending row; preview equals result; archive/restore; delete/restore.
- **S19–S20, compatibility:** the 2 → 3 upgrade on every Phase 2 fixture; a schema-2 backup restored into schema 3; schema-3 round trip.

**Generator.** 1,000 seeded scenarios of 5–40 operations, including edits of active and pending plans, plans with `none` steps, and rollovers of 1–10 days. Each step asserts only the invariants its operation is marked for. A failing seed becomes a named case. **Mutation check:** removing the revision check, today's settle step, open-step progression, `prior` restoration, the `actionSize` check or the edit anchor must each make a test fail.

**E2E** (Chromium and WebKit): miss, then Week; Move and reload; Shift preview and confirm; edit preview equals the saved result; a Wednesday activation across a mocked midnight; a stale preview from a second tab.

## 13. Review findings

| Finding | Resolution |
|---|---|
| **S1** Activation a day late | The boundary is applied in projection, before each rolled-over day, and at today (§3.1, §5.1); RS1a–e |
| **S2** Historical pins consuming after renumbering | Revision namespace; only live consumption is remapped; audit identity kept apart (§2, §7.2); RS2a–c |
| **S3** Underspecified states | `none` steps (§5.2), no active plan (§7.5), later dates (§3.1), pending plan edited or deleted (§7.2, §7.4), one-level Undo with a completeness check (§6.7), stale previews (§6.0); RS3a–h |
| **S4** Upgrade refusing valid data | No `SeqState` handled; preflight, then one atomic commit (§10); unmatched weights in ROLLBACK_SPEC §6; RS4a–c |
| Invariants asserted universally | Per-operation matrix (§4) |

## 14. Settled while building the engine (slice 3.2)

Where the text above left room. GPT accepted these in the PR #8 review.

| Point | What the engine does |
|---|---|
| **Changes outside the 14-day preview** (§6.0, §6.7) | Changes after the preview's last day also ask for a preview, so a screen can say when the first one falls later. |
| **Actions before the day is settled** | If a rollover or an activation is due, every action is refused as stale. The app settles first, then rebuilds the screen. |
| **`scheduleVersion`** | It moves on every write by the engine, including to a plan that isn't in use. Otherwise an activation prepared from that plan's old steps could still be saved. |
| **Removing every step of a plan that's both active and waiting to start** (§7.2) | One answer to "which step comes next?" is used for both. |
| **`pinnedOver` on a Shift** | Records the occurrence that was projected there, although the pin consumes nothing. |
| **Damaged schedule records** | Reads and writes are refused and nothing is written over them. The result of every action is checked by the same rules before it's saved. |

**PR #8 review findings**

| Finding | Resolution |
|---|---|
| **S1** An occurrence could be recorded as missed twice | One record per occurrence across all of history and through edits (§2, §5.2, §7.2); the dataset check refuses a second one; `missedOn` names that occurrence's own day |
| **S2** A default start changed between preview and save | Bound to the preview (§6.0) |
| **S3** A changed occurrence behind the same workout name | Changes compare the full identity (§6.0) |
| **S4** Damaged logging data moved the rotation | Checked before any day is settled (§5.2) |
| A carried miss without a real missed day behind it | Refused by validation (§7.2, step 5) |
