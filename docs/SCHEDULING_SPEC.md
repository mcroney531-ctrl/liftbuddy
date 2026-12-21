# LiftBuddy: Scheduling specification (Phase 3 gate, TECHNICAL_ARCHITECTURE §4.6)

Status: **proposed, for independent review.** This closes the §4.6 gate once the owner approves it. Implementation is not authorized yet.

It implements the owner's scheduling decisions of 2026-12-21 (PRODUCT_DECISIONS: O1 Rest, O1 progression, O1a, O1b, O2, O3, plan activation, active-plan editing) together with L6–L10, L29, L38, R1 and R4. It replaces §4.1–4.5 and refines §4.6. Where this spec needs a product answer it doesn't have, it says so in §11 and proposes one; nothing in §11 is decided.

All examples use synthetic data.

---

## 1. Terms

| Term | Meaning |
|---|---|
| **Plan** | A `Sequence`: an ordered list of steps, each a routine id or `rest`. Any length ≥ 1. Several plans may exist; at most one is active. |
| **Row** | One position in a plan's step list. Two rows can name the same routine (Push · Pull · Push · Legs). |
| **Occurrence** | One use of a row, numbered absolutely: occurrence *n* is row `n mod len`. Occurrence numbers only increase while a plan stays active and unedited. |
| **Pointer** | `SeqState.pointer`: the lowest occurrence that hasn't been used up. |
| **Pending occurrence** | The first occurrence ≥ pointer that isn't consumed. It's what Plan shows as "Next step". |
| **Pin** | An `Override`: a date whose plan entry was set by hand (a routine, `rest`, or `none`). Pinned dates never move. |
| **Consumed occurrence** | A future occurrence that a pin took the place of (§3). It is never projected. |
| **Projection** | Today and later dates, computed on read. Never stored. |
| **Rollover** | Freezing each finished day into a `DayRecord` and applying progression (§5). |
| **Today** | The device's local calendar date (`YYYY-MM-DD` in the current time zone). |

## 2. Stored state (Phase 3 schema, `meta.schemaVersion` 3)

Additions to the Phase 2 records are marked **new**. They are all optional fields, so Phase 2 records stay valid; §10 gives the 2 → 3 migration.

```
Sequence  { id, name, steps: (routineId | 'rest')[], order, deleted, ... }          // unchanged
SeqState  { id, sequenceId, pointer, consumedAhead: number[], lastRolloverDate,
            missRecordedFor: number | null,                                  // new (§5, O1a)
            pendingActivation: { sequenceId, pointer, effectiveDate } | null, // new (§7.1)
            ... }
Override  { id, date, value: routineId | 'rest' | 'none',
            consumes: number | null,                                         // new (§3)
            kind: 'assign' | 'move' | 'swap' | 'clear' | 'skip' | 'shift' | 'migrated', // new
            actionId: uuid | null,                                           // new: pins made by one Move/Swap
            deleted, ... }
DayRecord { id, date, planned, source: 'sequence' | 'manual',
            outcome: 'done' | 'partial' | 'missed' | 'rest' | 'skipped' | 'none',
            sequenceId?: uuid, occurrence?: number,                          // new (audit only, §5)
            ... }
```

- `Override.id` stays `uuidv5('override:' + date)`, so a date has at most one live pin. Re-pinning a date updates its record.
- **`consumedAhead` becomes a derived value.** It always equals `{ o.consumes | o live, o.consumes ≠ null, o.consumes ≥ pointer }`. The stored field is kept (Phase 2 schema, backups) and rewritten in the same transaction as any pin change. At boot, a mismatch is repaired from the pins, and the pins win. This makes "remove a pin" return its occurrence without any bookkeeping of its own.
- Pins on past dates aren't deleted at rollover. They're inert for projection and kept as the record of what was pinned. Their `consumes` still counts while it's ≥ pointer (§5.3).

## 3. Projection

```
project(fromDate, days, state, plan, pins):
  consumed = derived consumedAhead
  n = state.pointer
  for each date d in [fromDate, fromDate + days):
    if pin on d → { date: d, planned: pin.value, source: 'manual' }
    else:
      while n ∈ consumed: n++
      { date: d, planned: plan.steps[n mod len], source: 'sequence', occurrence: n }; n++
```

This is Phase 2's `project()` unchanged (`v2/js/model/schedule.js`). With no active plan, every unpinned date is `none`.

**Which occurrence a pin consumes.** When a date that is **not** pinned becomes pinned, the new pin consumes the occurrence projected on that date at that moment, except for a Shift pin (§6.6), which consumes nothing. When an already pinned date is re-pinned, it keeps its existing `consumes`. A pin consumes at most one occurrence, always one that sat on its own date. That single rule gives L7/L29's "no cascade" for every action below.

## 4. Invariants

These hold after every write and are what the tests check (§9).

| # | Invariant |
|---|---|
| **I1** | **Determinism.** The projection is a pure function of (today, `SeqState`, the active plan, pins). Two devices with the same records show the same schedule. |
| **I2** | **No cascade (L7, L29).** Assign, Replace, Move, Swap and Clear change the projection only on the dates they name. Every other date in the next 28 days keeps the same routine, source and occurrence. |
| **I3** | **Shift is the one deliberate cascade (L8, O3).** Shift from D inserts a pinned Rest on D′, the first unpinned date ≥ D. Dates before D′ and every pinned date are unchanged. The unpinned dates after D′, in order, get the occurrences that D′ and the unpinned dates after it had, in order: everything moves back one unpinned day. |
| **I4** | **No double projection.** No occurrence appears on two dates, and a consumed occurrence never appears. |
| **I5** | **Progression happens only at rollover.** Logging, correcting or finishing today's workout never changes today's or any date's projection. |
| **I6** | **Misses hold the rotation (L9, O1).** A missed sequence workout leaves the pointer where it was. Exactly one `missed` DayRecord exists per missed occurrence (O1a). |
| **I7** | **History is frozen (R4).** No action, plan edit, activation, archive or restore rewrites a DayRecord, a session or an entry. |
| **I8** | **Scheduling never touches workout data.** No scheduling action creates, deletes or edits a `Session`, `Entry` or `SessionDraft`. |
| **I9** | **Rollover is atomic and idempotent.** Replaying a gap of N days in one go gives the same records as N daily rollovers. Running it twice, or from two tabs, writes nothing the second time. |
| **I10** | **The pointer never moves backwards** except at an activation or an active-plan edit, which renumber occurrences on purpose (§7). |
| **I11** | **Pins are pins.** No action except the explicit one on that date (re-pin, revert) changes a pinned date's value. That includes Shift, misses, rollover, edits, activation and archive. |

## 5. Rollover

### 5.1 When and how

- It runs on boot, when the app becomes visible again, and from a timer at local midnight while the app is open.
- It processes every date from `lastRolloverDate + 1` through **yesterday**, oldest first. Each date is evaluated against the state as it stood *before* that date, so a three-week gap with the app closed replays exactly as three weeks of daily rollovers would (I9).
- All of it, every DayRecord and the final `SeqState`, is written in **one** `readwrite` transaction. The transaction first re-reads `SeqState` and stops if `lastRolloverDate` has already moved, so two tabs or a double trigger can't apply a day twice. If the transaction fails, nothing changed and the next trigger retries it. `DayRecord.id` is `uuidv5('day:' + date)`, so even a retried write can't duplicate.
- **Clock and time zone.** Dates are local calendar keys. If the device clock or zone moves *backwards* so that today ≤ `lastRolloverDate`, rollover does nothing: it never deletes or rewrites records. A date that already has a DayRecord renders as a past day even if the clock now calls it today, and logging on it still works (§8). Moving forwards is ordinary catch-up.
- Device restarts and long inactivity need nothing extra: rollover is driven by dates, not by elapsed timers.
- A `pendingActivation` whose `effectiveDate` falls inside the processed range is applied before that date is evaluated (§7.1).

### 5.2 Evaluating one date *d*

Let *p* = the projection of *d* from the state before *d*. Let **S(R)** = the session on *d* for routine R with at least one completed, non-deleted entry (§5 of the architecture: a session only exists once an entry has been saved).

| *p* | What happened on *d* | DayRecord (`planned` / `outcome`) | Progression |
|---|---|---|---|
| sequence, **Rest** (occurrence *o*) | (anything) | Rest / `rest` | pointer = *o* + 1. **Planned Rest advances by the day passing (O1 Rest).** |
| sequence, routine R (occurrence *o*) | S(R) exists, every required slot covered | R / `done` | pointer = *o* + 1; `missRecordedFor` = null |
| sequence, routine R | S(R) exists, not every required slot covered | R / `partial` | pointer = *o* + 1; `missRecordedFor` = null. **A partial workout uses up its step (O1b).** |
| sequence, routine R | no S(R), and `missRecordedFor` ≠ *o* | R / `missed` | pointer unchanged; `missRecordedFor` = *o* (**L9, O1**) |
| sequence, routine R | no S(R), and `missRecordedFor` = *o* | `none` / `none` | pointer unchanged. **A repeat of a miss is unplanned, not a second miss (O1a).** |
| pinned routine R | S(R) exists | R / `done` or `partial` | none: pinned days never move progression |
| pinned routine R | no S(R) | R / `missed` | none (see §11, Q-C) |
| pinned `rest` | | Rest / `rest` | none |
| pinned `none`, kind `skip` | | `none` / `skipped` | none |
| pinned `none`, other kinds | | `none` / `none` | none |

- **"Done" vs "partial" is a snapshot.** The DayRecord keeps the status the session had at rollover. History and Week show a session's status live from its entries, so a later correction is reflected there (L22, "History retains its actual partial status"). Neither one moves the pointer again (I5).
- **Sessions for another routine.** A session for routine X on a date planned for R (because the date was re-planned after the workout started, §5 of the architecture) stays in History. It doesn't count for R.
- `DayRecord.sequenceId` and `occurrence` are written for sequence days, for audit and tests only. No rule reads them, because occurrence numbers restart at an activation or edit.

### 5.3 Pointer after a day

"pointer = *o* + 1" means the pointer jumps past everything up to *o*. Consumed occurrences below the new pointer are spent for good and drop out of the derived `consumedAhead`. A pin's `consumes` stays on its record for audit.

## 6. Actions

Every action is one `readwrite` transaction over `overrides` and `seqState`. It's previewed when it changes more than its own dates (Shift, Revert in some cases, plan edits, activation). "D is a sequence date" means D ≥ today, D is unpinned, and the projection gives it occurrence *o*<sub>D</sub>.

### 6.1 Assign / Replace (Week, L29)
Set D to routine R, `rest` or `none`.
- D is a sequence date: pin D = value, `consumes` = *o*<sub>D</sub>, kind `assign`. **The occurrence on D is used up for this pass through the rotation** (I2). That is the behavior L29 requires, and it's flagged for confirmation in §11, Q-A.
- D is already pinned: update the value and keep `consumes`.
- A date with a session keeps its session (I8). The new plan shows beside it.

### 6.2 Move A → B
Moving the workout on A to B, where A ≥ today and B ≥ today, A ≠ B.
- **B is a sequence date:** this is a **Swap** (6.3).
- **B is pinned, or there's no active plan:** pin B = A's value (B keeps its `consumes`), pin A = `none` (A consumes *o*<sub>A</sub> if A was a sequence date, or keeps its `consumes`). Both pins get kind `move` and the same `actionId`.
- **Moving a workout that is already pinned** (§4.6 gate) follows the same rules: A's pin keeps its `consumes` and becomes `none`.

### 6.3 Swap A ↔ B
Pin A = B's value and B = A's value. Each side that was a sequence date consumes its own occurrence; each side that was pinned keeps its `consumes`. Kind `swap`, one `actionId`.

### 6.4 Clear D
Pin D = `none` and consume *o*<sub>D</sub> (or keep `consumes`). Kind `clear`. Nothing else moves.

### 6.5 Skip (O2)
Skip applies to the **pending occurrence** *p*, wherever it currently projects (today, or the first unpinned date after a run of pins).
- Pin that date = `none`, `consumes` = *p*, kind `skip`. At rollover it records `skipped`.
- Later dates don't move (I2). The next step shows on the next unpinned date. Whether Skip should instead pull later workouts forward is §11, Q-B.
- Skipping a missed workout works the same way: the pending occurrence is the missed one.

### 6.6 Shift plan from here (L8, O3)
From date D ≥ today: let D′ be the first unpinned date ≥ D. Pin D′ = `rest`, `consumes` = null, kind `shift`. Because it consumes nothing, every later unpinned date gets the occurrence of the unpinned date before it (I3). Pinned dates stay (**O3**). The preview shows the next 14 days before and after.

### 6.7 Revert a pin to the plan
Revert deletes the pin (soft), which returns its `consumes`. For pins sharing an `actionId` (a Move or Swap), Revert offers to revert the whole action. That's the normal case: undoing a move.
- **If nothing has rolled over, been missed, shifted or edited since the pin was made,** the date gets its original occurrence back and no other date changes. The tests check that this "undo" is exact.
- **Otherwise** the returned occurrence rejoins the rotation in order, which can move later unpinned dates. Revert then shows a preview before confirming.
- Pins on past dates can't be reverted. They're history.

### 6.8 Missed workouts (O2)
Nothing happens automatically: no prompt, no rescheduling, no skip. A missed sequence workout stays pending, so it projects onto the next unpinned date (I6). That's usually today, so "Do it today" needs no separate action. Week marks the past date `missed`. The owner adjusts with Move, Shift or Skip if they want to. A passive "(missed Mon)" label on the pending workout is §11, Q-F.

### 6.9 Logging on a past date
Week can open a past date, and Day can log on it (backfill). Logging never changes progression or DayRecords after the fact (I5, I7). If the pending workout was really done on a past date, the owner can Skip it. Whether a backfill should consume the pending occurrence automatically is §11, Q-E.

## 7. Plans

### 7.1 Activation
The owner picks a plan, a **starting step** (row *s*) and an **effective date** E, which is today or tomorrow.
- **Default E:** today if no workout has been started today (no session with a completed entry dated today), otherwise tomorrow.
- **E = today:** in one transaction, `SeqState` = { sequenceId, pointer = *s*, `missRecordedFor` = null }, and every live pin's `consumes` = null.
- **E = tomorrow:** store `pendingActivation` = { sequenceId, pointer = *s*, effectiveDate = E }. Today keeps the current plan. Rollover applies it before evaluating E, with the same writes as above. Until then, Plan shows "Starts tomorrow: X". Activating again replaces the pending activation.
- **Preserved:** sessions, entries, DayRecords and every pin's date and value (I7, I11). Only future unpinned dates change, which is what L38 says.
- **Pins consume nothing in the new plan.** Their old `consumes` referred to the old plan's numbering. The new rotation starts at step *s* on the first unpinned date ≥ E and flows around existing pins. This is a proposal: §11, Q-D.
- The previous plan's pending workout isn't carried over. That's the point of choosing a starting step.

### 7.2 Editing the active plan (staged, L37)
The editor's draft keeps each row's **original index** alongside its value, so it knows each row's identity through reorders, replacements and inserts. Repeated routines stay distinct, and no schema change is needed.

On Save, with the pending occurrence on original row *r*:
1. **Next step.** If row *r* survives (moved or replaced), it stays next: replaced means its replacement is next. If *r* was removed, the next surviving row after it in the **original** order is next, wrapping around. If every row was removed, Save is blocked (a plan needs ≥ 1 step). **Never silently Step 1.**
2. **Pointer.** pointer = the new index of that row.
3. **Consumed occurrences.** Each live pin consuming an occurrence ≥ the old pointer is mapped by identity: the *k*-th upcoming use of row *x* in the old order maps to the *k*-th upcoming use of row *x* in the new order, counted from the new pointer. If row *x* was removed, the pin consumes nothing.
4. **`missRecordedFor`** is kept (mapped to the new pointer) only if row *r* survived unreplaced. Otherwise it's null.
5. One transaction writes the `Sequence`, `SeqState` and the remapped pins.

**Preview before Save** (required): "Next step: X · Step k of N", and the next 14 dates now vs after Save, with changed dates marked. Cancel discards the draft. Editing an inactive plan just saves the steps.

### 7.3 Archived routines (O22)
- Archiving a routine doesn't change any plan, pin or projection (I11). Plan and Week flag the affected steps and dates, and the routine stays loggable because it still resolves (L16). §11, Q-G.
- Restoring removes the flag. Nothing else changes.
- The routine picker hides archived routines for new steps and pins.

### 7.4 Deleted plans (O22)
- Only an inactive plan can be deleted (soft, `deleted: true`). Undo clears the flag. No `SeqState`, pin or DayRecord changes.
- DayRecords keep `sequenceId` and still render, because they store the planned routine itself.

## 8. Today and the calendar

- **Today is live.** It is projected until it rolls over. Completing today's workout shows on today's card from the session, while the pointer moves only at rollover (I5).
- **A workout past midnight.** A session belongs to the date it was started on (the Day screen's date). Entries saved after midnight still go to that session. If rollover runs mid-workout, the day freezes as `partial` with the pointer advanced; the session completes normally and History shows it complete.
- **Reopening and correcting** a past session (O18) edits only that session's entries. It never creates a session on another date or changes a DayRecord, the pointer or any pin (I5, I7, I8).

## 9. Worked examples

Plan **PPRL** = [Push, Pull, Rest, Legs] (rows 0–3). It's activated on Mon 2027-01-04 with pointer 0. Occurrence *n* is written as routine·*n*.

**Baseline**

| Mon 4 | Tue 5 | Wed 6 | Thu 7 | Fri 8 | Sat 9 | Sun 10 |
|---|---|---|---|---|---|---|
| Push·0 | Pull·1 | Rest·2 | Legs·3 | Push·4 | Pull·5 | Rest·6 |

**E1. A miss, then a repeat (O1, O1a).** Push done Monday. Pull is not done Tuesday or Wednesday.
- Mon → `done`, pointer 1. Tue → Pull `missed`, `missRecordedFor` 1, pointer stays 1.
- Wed projects Pull·1 again. Planned Rest moved back a day too, because unplanned days off aren't Rest.
- Wed passes with nothing logged → `none`/`none` (one miss only). Thu projects Pull·1; done → pointer 2. Fri Rest·2 → pointer 3. Sat Legs·3.

**E2. A partial workout (O1b).** Tuesday's Pull has 1 of 5 required slots. Tue → `partial`, pointer 2. Wed Rest·2. History shows the session as partial.

**E3. Move onto a sequence date = Swap.** Today Mon, pointer 0. Move Thu (Legs·3) to Sat (Pull·5).
- Thu pin = Pull, consumes 3. Sat pin = Legs, consumes 5.
- Mon–Wed, Fri (Push·4) and Sun (Rest·6) are unchanged (I2).

**E4. Move onto an open date.** Today Mon. Clear Fri (pin `none`, consumes 4), then Move Thu Legs to Fri. Fri pin = Legs (keeps consumes 4); Thu pin = `none`, consumes 3. Sat Pull·5 is unchanged.

**E5. Shift from Tue.** Today Mon. Tue pin = Rest (kind `shift`, consumes nothing). Then Mon Push·0, Tue Rest (pin), Wed Pull·1, Thu Rest·2, Fri Legs·3, Sat Push·4. Any earlier pin keeps its date.

**E6. Combined: swap, then a miss.** E3's swap, then Mon done and Tue Pull missed. Consumed = {3, 5}, pointer 1.
- Wed Pull·1 (pending), Thu Pull (pin), Fri Rest·2, Sat Legs (pin), Sun Push·4.
- Pins kept their dates. 3 and 5 never project (I4). Pull appears Wed and Thu: a visible consequence of a swap followed by a miss, not a bug. The test asserts exactly this table.

**E7. Combined: skip, then revert.** Today Mon. Skip → Mon pin `none` (skip), consumes 0. Tue Pull·1, unchanged. Revert the skip the same day → Mon Push·0 again, nothing else changed (exact undo, §6.7).

**E8. Activation effective tomorrow.** Today Tue 5, and Pull·1 already has a completed entry. Activate plan UL = [Upper, Lower] at row 1.
- E defaults to Wed 6, because a workout was started today. Today stays Pull under PPRL and rolls over as `done`.
- From Wed: Lower·1, Upper·2, Lower·3, and so on, flowing around existing pins. History through Tue is unchanged.

**E9. Editing the active plan.** PPRL, pending Pull (row 1).
- Reorder to [Legs, Pull, Push, Rest] → next is still Pull, now "Step 2 of 4".
- Remove Pull instead → next is Rest (the next surviving row after Pull in the original order).
- Replace Pull with Rows → next is Rows. The preview shows each case before Save.

## 10. Migration and compatibility (schema 2 → 3)

- **Upgrade.** `meta.schemaVersion` 3. It runs once at boot, in one transaction, before any Phase 3 write:
  - **Pins from the Phase 2 migration** get `kind: 'migrated'`, `actionId: null`, and `consumes` = the occurrence their date had in the migrated weekday cycle: `pointer + daysBetween(lastRolloverDate + 1, date)`.
  - This reproduces exactly the `consumedAhead` the Phase 2 migration wrote (`v1-to-v2.js`), because Phase 2 never rolls over or edits pins. The upgrade **checks** that equality and aborts into the safe-mode report if it doesn't hold. It never guesses.
  - `SeqState` gets `missRecordedFor: null`, `pendingActivation: null`.
- **Fresh migrations from v1** (at cutover) write schema 3 directly, the same way.
- **Weekday drift is expected.** v1's cycle is tied to weekdays. After cutover, a miss holds the rotation (L9), so the rotation stops lining up with weekdays at the first miss. That's L6, but worth telling the owner at cutover.
- **Backups.** A v2 backup from schema 2 imports and is upgraded the same way. A schema-3 backup carries the new fields. `validateV2Backup` accepts 2 and 3, and refuses anything newer.
- **Validation.** `validate.js` and `validateDataset` add:
  - field checks;
  - "`consumes` is unique among live pins";
  - "stored `consumedAhead` equals the derived value", which is repaired from pins, not quarantined;
  - "`pendingActivation.sequenceId` resolves to a non-deleted plan".

## 11. Open questions for the owner (not decided)

Each has a recommendation. The spec above uses the recommendation, so a different answer changes the named section.

| ID | Question | Recommendation | Changes |
|---|---|---|---|
| **Q-A** | Assigning or replacing a workout on a date that had a rotation step: is that step used up, or pushed to the next day? | **Used up.** L29 says assign never cascades. The confirm copy says "Push is replaced this round. To keep it, use Move." | §6.1 |
| **Q-B** | Skip: does the skipped day stay empty with later dates kept, or does everything after it move up a day? | **Stays empty, later dates kept.** That matches Clear and L7. Pulling later dates forward would be a second deliberate cascade that no decision asks for. | §6.5 |
| **Q-C** | A workout moved or pinned by hand is missed on its date. Does it hold the rotation? | **No.** It was placed by hand and is outside the rotation. It shows `missed` on its date, and the owner can move it again. | §5.2 |
| **Q-D** | After activating a plan, do existing pinned dates take the place of a new-plan step, or does the new rotation flow around them? | **Flow around.** No new-plan step is lost. | §7.1 |
| **Q-E** | Backfilling the pending workout on a past date: should it count as done and advance the rotation? | **No automatic change.** The owner uses Skip. Keeps rollover the only progression path (I5). | §6.9 |
| **Q-F** | Show a passive "(missed Mon)" label on the pending workout? It's not a prompt. | **Yes**, label only. | §6.8 |
| **Q-G** | An archived routine is still in the active plan or pinned: keep it scheduled and flagged, or drop it from the schedule? | **Keep and flag**, still loggable. Archiving never changes the schedule silently. | §7.3 |

## 12. Acceptance tests

Unit tests use `node --test` and synthetic fixtures. They're table-driven, and every test asserts the invariants of §4 as well as its own expectations.

**Projection and rollover**
- S1 Baseline projection over 28 days for 1-, 4-, 7- and 9-step plans, including repeated routines.
- S2 Rest rolls over and advances. An unplanned day off doesn't (E1).
- S3 One miss, then repeats: one `missed`, then `none`/`none`, pointer held (E1).
- S4 Partial consumes; a later correction to complete changes History's status but not the DayRecord or pointer (E2).
- S5 A gap of 1, 7, 30 and 400 days replayed in one rollover equals daily rollovers (I9).
- S6 Rollover run twice, or from two simulated tabs, writes once.
- S7 Clock moved back a day or across time zones: no record changes. Forward: catch-up.
- S8 A session started before midnight and completed after it.
- S9 A session for a different routine on a planned date doesn't count.

**Actions** (each also asserts I2 or I3 over 28 days)
- S10 Assign/Replace on a sequence date, a pinned date and today with a session (E3–E4, Q-A).
- S11 Move onto a sequence date (swap), onto a pinned date, onto `none`, and moving an already pinned workout.
- S12 Swap with one or both sides pinned.
- S13 Clear, Skip (today, after pins, of a missed workout), Shift (from a sequence date, from a pinned date, with later pins).
- S14 Revert: exact undo when nothing happened since; preview and order-preserving reinsert after a miss or rollover; whole-action revert for Move/Swap; past pins refuse.

**Plans**
- S15 Activation today and tomorrow, the default rule, pending activation replaced, applied inside a multi-day rollover, pins kept and flowed around (E8).
- S16 Active-plan edit: reorder, replace, remove next row, remove all but one, repeated routines, consumed pins remapped, preview equals result (E9).
- S17 Archive and restore a routine used in the active plan and in pins: projection unchanged.
- S18 Delete and restore an inactive plan; deleting the active plan refused.

**Combined sequences.** A seeded, deterministic generator builds 1,000 scenarios of 5–40 steps mixing every action, sessions (done, partial, none, other routine), corrections, misses, rollovers of 0–10 days, activations, edits, archive/restore and pin reverts. After every step it checks I1–I11 against the previous step. It also checks the named sequences E6 and E7 and their results exactly. A failing seed is printed and added as a fixed regression case.

**Migration**
- S19 The 2 → 3 upgrade on Phase 2 fixtures reproduces `consumedAhead`. A tampered dataset fails closed.
- S20 A schema-2 backup imports into schema 3.

**E2E** (Chromium and WebKit, synthetic data): miss → Week shows missed and today shows the same workout; Move then reload; Shift preview then confirm; plan edit preview equals the saved result; activation tomorrow survives a reload and applies the next day (with a mocked clock).
