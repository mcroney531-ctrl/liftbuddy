# LiftBuddy: Product decisions

This is the decision log. The owner decides; Claude Code and GPT recommend. Each entry has an ID so it can be referenced from code reviews and the backlog. When a decision changes, edit the entry in place and add a dated note under it. Don't delete old reasoning.

LiftBuddy is a personal workout planner and lifting memory aid. It answers two questions:

1. **What am I working out today?**
2. **What weight did I use last time?**

Low friction, reliability and flexibility take priority over analytics, automation and feature breadth.

---

## Locked (Phase 1, 2026-12-18)

### Platform
- **L1.** Mobile only. Desktop layout is not a requirement.
- **L2.** Delivery stays a PWA.
- **L3.** The functional renovation comes before the visual redesign.
  - *2026-12-19:* Narrowed by L28. The Week/Day **interaction model** is now an MVP requirement, not later polish. What stays deferred is the detailed design of the other screens (L27).
- **L4.** The weekly calendar remains the landing screen. Tapping a day opens a dedicated day view.
- **L5.** Bottom navigation is to be evaluated (see O14).
  - *2026-12-19:* Settled by O14: Week · Plan · Library · History, with Settings behind a gear.

### Scheduling
- **L6.** Workouts follow a rolling sequence, not fixed weekday assignments. The sequence generates the planned schedule.
- **L7.** Any single scheduled workout can be moved or swapped. Moving one never shifts others.
- **L8.** Shifting the sequence is an explicit action.
- **L9.** A missed workout never silently advances the sequence.
- **L10.** Planned workouts and completed sessions are separate things.
- **L11.** No recovery engine, overlap warnings or training recommendations.

### Routines and exercises
- **L12.** Existing routines, alternatives, slot groupings and form-check links are kept as editable starting templates.
- **L13.** Flexible slots (pick one alternative per slot) remain a first-class concept.
- **L14.** There is an independent exercise library with stable exercise IDs.
- **L15.** Exercise history follows the exercise across routines.
- **L16.** Editing or deleting routines never destroys history.

### Logging
- **L17.** The most recent completed weight is prefilled automatically.
- **L18.** Changing the weight takes minimal interaction.
- **L19.** Logging is per exercise by default. Per-set logging is optional, for when the weight changes between sets.
- **L20.** Each completed exercise is saved immediately.
- **L21.** A workout auto-completes when every required slot has a completed exercise. There is also an optional "Finish workout" action for short sessions.
- **L22.** Partial sessions persist without having to be closed. Sessions can be reopened and corrected.
- **L23.** There is a dated history, without an analytics dashboard.

### Storage
- **L24.** Storage is cloud-backed and works offline. Save, sync and backup need minimal owner effort.
- **L25.** Existing IndexedDB data is preserved.
- **L26.** The app never replaces existing data with defaults after a read failure.

### Deferred
- **L27.** Deferred: expanded demonstrations, technique cues and notes, analytics, and the visual and brand redesign.
  - *2026-12-19:* The visual direction for Week and Day is no longer deferred (L28–L35). **Plan, the routine editor (Library) and History get their own design checkpoint before they're built (O21)**, so their design is a precondition for building them, not deferred past the MVP. Still deferred: the detailed design of the rest of Library (Phase 5) and of Settings, final design tokens and icon assets, technique content, and analytics.

### Week and Day design checkpoint (owner + GPT, 2026-12-19)
Source: `docs/design/VISUAL_INTERACTION_GUIDE.md`. The written guide takes precedence over its reference images.
- **L28.** The Week/Day interaction model is a **Phase 3 MVP and cutover requirement**. The data model in Phase 2 must support it (TECHNICAL_ARCHITECTURE §14).
- **L29.** **Week** is the landing screen: 7 compact day cards showing date, workout, category accent and status. Today stands out, and rest/open days are distinct. Its status comes from saved records. Scheduling actions (assign, move, swap, clear) are available without opening a routine editor, and none of them cascade to other dates.
- **L30.** **Day** is a dedicated screen with one compact card per movement slot, in routine order. The slot label stays visible. Only the selected exercise is shown. Weight and completion sit in stable columns, long names wrap instead of pushing the controls, and cards never reorder.
- **L31.** **Alternatives:** tapping the exercise name expands *that* card into a list of the slot's alternatives, each with its own last weight. One tap selects and collapses the list. A slot with one option has no selector. No left/right cycling.
- **L32.** **Weight:** an always-visible inline − / value / + stepper, and tapping the value allows direct numeric entry. The previous weight is shown separately from the draft. With no history, the field shows an honest empty state, never a fabricated value or 0.
- **L33.** **Completion:** one tap on the right-side circle saves the entry. The card turns solid navy with a green check and keeps its geometry and position. Its stepper is de-emphasized, and there's an explicit edit/reopen action for corrections. **A check appears only after the local write has committed**, and save or sync failures are always visible.
- **L34.** **Session flow:** the workout auto-completes when every required slot is covered (L21). Bonus/optional slots stay loggable after that and never push progress past 100%. "Finish workout" is a small secondary action, not a full-width CTA. Leaving mid-workout keeps everything, with no closing ritual. Returning to Week after auto-complete must not create a second session.
- **L35.** **Visual direction:** a "Performance Studio" look. Cobalt/navy primary, jewel tones identifying *workout categories*, neutral white movement cards, a bold upright sans-serif, quiet shadows, and navy reserved for completed cards. The guide's hex values are **proposed starting tokens, not locked**; contrast is checked on the real build. Routines keep the editable color concept. Layout: 320–430 CSS px with no horizontal overflow or clipping, roughly 44–48 px touch targets, and safe areas, the keyboard and installed-PWA mode accommodated.

### Plan, Library and History design checkpoint (owner + GPT, 2026-12-19; recorded 2026-12-21)
Source: `docs/design/DESIGN_CHECKPOINT_2.md`. It completes the screen-design part of O21. The written checkpoint takes precedence over its images, and it decides no scheduling algorithm: those stay a Phase 3 gate (TECHNICAL_ARCHITECTURE §4.6).
- **L36.** **Four destinations:** Week (the dated schedule), Plan (the reusable rotation), Library (templates and exercises), History (saved records). Day is live logging, and Settings stays behind the Week gear. Editors and drill-downs use back navigation in place of the tabs.
- **L37.** **Template editors stage their changes and commit only on an explicit Save;** Cancel or Back with unsaved changes guards against accidental loss. Workout logging still saves per completed action (L20). Neither ever shows a committed state before the write succeeds.
- **L38.** **Plan:** the landing shows the active plan (name, length, workout and rest counts) and the **next step from the real progression state**, which may be Rest, plus the numbered rotation in rotation order, not weekday order. A Week pin can make the next calendar day differ from the next rotation step; the two aren't conflated. There's one active plan and any number of saved plans. **Rotations aren't limited to 7 steps** and can include rest steps. The rotation editor reorders (drag plus an accessible move up/down), replaces, adds and removes steps in a local draft; its picker references existing routines rather than copying them. **Activating** a plan means choosing a starting position and confirming explicitly; history and pinned dates are preserved, and future sequence-generated days may change on purpose.
- **L39.** **Library, routines:** cards show the real required/optional slot counts. The routine editor covers name, category color, slot order, and per slot its name, required toggle and ordered alternatives. The first available alternative is the fallback when a slot has no completed choice (O6). Removing an alternative removes only its membership; removing a slot is a deliberate template action, never a history deletion. A required slot can't be left without an available exercise. Renaming and reordering keep IDs, and edits never rewrite historical snapshots (L16).
- **L40.** **Library, exercises:** a searchable picker multi-selects existing global exercises (reusing their IDs, so weight memory is shared), marks those already in the slot, and offers Create exercise. Exercise details show the read-only last logged weight with its date and provenance, the editable name and form-check URL (an explicit clear stays cleared), and where it's used. The weight is never edited from there. **Archive** preserves history, blocks future selection, flags affected routines before acting, and is reversible.
- **L41.** **History:** Workouts lists saved sessions only (never sessions invented from the schedule or from undated imported weights), newest first by month, with honest statuses (complete, partial with coverage, finished). A session opens read-only from its **snapshot** and actual entries; **Edit entries** is explicit and reuses the Day correction mechanics (O18). Exercise history lists dated weight observations across routines, with imported undated values in a separate provenance section. No graphs, volume, streaks or direct weight editing.

---

## Decided after Phase 1

- **O13 (2026-12-18): approved.** Ship the Phase 1.5 stabilization hotfix to v1: no overwrite after read/parse failures, the Cycles crash fix, Download backup, persistent storage, and the minimal mobile header fix. Existing functionality and data formats are kept.
- **O16 (2026-12-18): no real personal data in the repo.** Fixtures are synthetic or sanitized. Verifying migration against real data happens locally only (TECHNICAL_ARCHITECTURE §9.1).
- **GPT architecture review at `c964c03`:** conditionally approved, with corrections R1–R7 (TECHNICAL_ARCHITECTURE §13). R6 changes the scope: routine editing must ship before cutover.
- **O6 (2026-12-19): decided (design checkpoint).** Each stable routine slot preselects the exercise **most recently *completed*** in that slot, if it is still an available alternative. Otherwise it falls back to the first available alternative, and never fabricates past performance. Selecting or browsing an alternative is not completion and does not update this memory. An in-progress session resumes its own draft selection instead of recalculating (TECHNICAL_ARCHITECTURE §6.1).
- **O14 (2026-12-19): decided (design checkpoint).** Bottom navigation is **Week · Plan · Library · History**, with Settings behind a gear on Week. Whether the tab bar shows on the Day screen is an implementation detail; workout space, reliable back navigation and session state take priority.
- **Phase 1.5 (2026-12-19): shipped.** PR #2 merged and production verified. See IMPLEMENTATION_ROADMAP.
- **O5 (2026-12-19): decided by the owner.** With per-set logging, carryover uses the **last completed working set**, not automatically the heaviest. History shows every set. Until a warm-up flag exists, the "last working set" is the last set in entered order that has a numeric weight (TECHNICAL_ARCHITECTURE §6).
- **O18 (2026-12-19): decided by the owner.** Changing a completed slot takes one of two explicit actions, never inferred:
  - **Correct** (I logged the wrong thing) replaces that entry.
  - **Add another exercise** (I really did both) creates a second entry, and the slot still counts once toward required progress.
  - The edit/reopen UI is designed as part of the O21 checkpoint or the Day build. Mechanics: TECHNICAL_ARCHITECTURE §5.1.
- **O19 (2026-12-19): decided by the owner.** In-progress drafts (the selected alternative, unsaved weights) **stay on the device** and never sync. Completed entries and their session records sync. **This affects the Phase 2 schema**: there is a separate device-local `SessionDraft` store, excluded from sync and the outbox. It isn't only a Phase 4 concern.
- **O20 (2026-12-19): decided by the owner.** The approved Week/Day visual direction **ships with the v2 MVP**. Functionality is built and validated incrementally, but no deliberately unfinished visual version is released.
- **O4 (2026-12-19): decided by the owner.** Every slot is required for auto-complete except the "Bonus" (`+`) and "Occasional only" (`★`) slots, which are optional. Each slot has its own required toggle in the routine editor. Migration sets the flags this way, and they're confirmed in the migration preview.
- **O8 (2026-12-19): decided by the owner.** Migration generates a **proposed merge list**, and the owner approves it in the migration preview. Exact same-named lifts across routines (Chest and Chest/Tri) are proposed as merges. **Ambiguous names are never merged automatically**, for example "Neutral Bar Overhead Extension" vs "Neutral Bar Overhead Ext.". They're listed for an explicit yes/no.
- **O9 (2026-12-19): decided by the owner.** **Every** old weight is kept as an undated `ImportedWeight` record with its provenance: source key, routine, kind. These are never history entries or sessions (R3). Where one exercise has conflicting values, the **owner chooses** the starting weight in the migration preview. There's no automatic highest-weight rule.
- Merge selections (O8) and conflicting-weight selections (O9) are **confirmed in the migration preview**. The owner doesn't sort through workout data by hand before Phase 2.
- **O21 (2026-12-19): decided by the owner.** **Plan, the routine editor (Library) and History are designed before they're built**, through an owner + GPT checkpoint in the same format as the Week/Day guide. It runs in parallel with Phase 2, and must finish before Phase 3 builds those screens. Settings follows the Week/Day visual language without a separate checkpoint.
  - *2026-12-21:* The checkpoint is delivered: `docs/design/DESIGN_CHECKPOINT_2.md`, recorded as L36–L41. Its screens still can't be built until the Phase 3 gates are closed (IMPLEMENTATION_ROADMAP Phase 3).
- **O12 and O17 (2026-12-19): decided by the owner (design checkpoint 2). No reps and no target sets × reps anywhere in the UI:** no rep inputs, rep counts, target-sets fields or set/rep labels in Day, the editors, History or Library. Ordinary logging stays one weight and one check. Optional per-set logging records **weights only** (L19), and carryover still uses the last completed working weight (O5). Existing v1 sets×reps are **kept, not shown**: migration stores them on the slot (`targetSets`, `targetReps`, and each alternative's own values in `legacyTargets`), and they survive in v2 backups.
  - This narrows R6 on purpose: v1's sets/reps fields in the routine editor have no v2 equivalent. It's the owner's decision, not a parity gap.
  - *2026-12-21, owner:* new session snapshots don't copy the legacy sets×reps. Existing data and backups keep them.
- **O22 (2026-12-21): decided by the owner.** Design checkpoint 2 shows no way to remove a routine or a saved plan, but v1 can delete both, so cutover needs one (R6):
  - **Archive routine**, at the foot of the routine editor (styled like "Remove movement slot"), first flagging any plan that uses it. **Archived routines can be restored.**
  - **Delete plan**, for a saved plan that isn't active. It's a soft delete and **can be undone**. The active plan can't be deleted.
  - Neither one changes workout history: sessions, entries and past days keep resolving the routine (L16, §4.4).
- **Exercise weight history ships with the cutover (2026-12-21, owner).** Remembering and tracking weights is a core purpose of LiftBuddy, so History's **Exercises tab and weight log** (L41) and the **View history** link in exercise details move from Phase 5 into Phase 3. **Exercise archive stays in Phase 5.**

### Scheduling and weight controls (owner + GPT walkthrough, 2026-12-21)
Rules: `docs/SCHEDULING_SPEC.md` (the §4.6 gate). These answers replace the O1, O1a, O1b, O2, O3 and O11 recommendations that were in the open table.
- **O1, Rest (decided).** Rest is an **explicit, optional step** in a rotation. A planned Rest day advances automatically when its date passes. An unplanned day off isn't the same as a scheduled Rest.
- **O1, progression (decided).** Missing a workout **doesn't advance** the rotation. The pending workout stays up next until it's done or explicitly skipped.
- **O1a (decided).** **One missed day per pending rotation occurrence.** Later unattended days show as unplanned. They don't pile up duplicate missed workouts.
- **O1b (decided).** A session with **at least one completed, saved exercise** uses up its rotation step. History keeps its real partial status.
- **O2 (decided).** Missed workouts are **left alone by default**. No mandatory prompts, automatic rescheduling or skipping. The owner adjusts the schedule by hand when they want to. Move, Shift and Skip stay available.
- **O3 (decided).** Shifting the plan moves **rotation-generated dates only**. Manual assignments stay pinned.
- **O11 (decided).** **Pounds, ±5 lb steps, direct numeric entry including decimals.** Weight is optional for bodyweight movements. **A blank weight never replaces the last numeric working weight.**
- **Plan activation (decided).** Choose a **starting step** and an **effective date (today or tomorrow)**. The default is today if no workout has been started today, otherwise tomorrow. Existing sessions, history and manual date assignments are kept.
- **Editing the active plan (decided).** The **next pending step keeps its identity** through reordering. If that step is removed or replaced, its successor or replacement is next, and the outcome is **previewed before Save**. It never silently resets to Step 1.

### Scheduling, weight and rollback details (recommended in GPT's PR #6 review, relayed by the owner 2026-12-22)
The specs follow these answers. **They become final when the owner approves the specs.**
- **Q-A.** Replacing a planned workout **uses up its rotation step**, and the confirmation says so clearly. Move is how to keep it.
- **Q-B.** Skip leaves the date **empty**. Later dates don't shift.
- **Q-C.** A manually moved workout that's missed is marked missed and **doesn't hold the rotation**. It can be moved again.
- **Q-D.** Activating a plan keeps pinned dates, and the new rotation **flows around them**.
- **Q-E.** Logging a missed workout afterwards **doesn't change the schedule**.
- **Q-F.** The pending workout shows a passive, unobtrusive missed-day label.
- **Q-G.** Archived routines **keep their existing assignments**, flagged as archived.
- **Q-H.** New weight input is limited to **0–2,000 lb with up to two decimals**. − / + on a blank field starts from the previous weight, or 0 if there is none. **Imported values outside those limits are kept as they are**, shown, and still count. The limits apply only when the owner enters a new value.
- **Q-R1.** During a rollback, v1.6 shows only v1-era routines and exercises.
- **Q-R2.** During a rollback, **only completed exercise weights** become dated carryover observations. Typed, unchecked values are kept raw for recovery and never count (L17).
- **O7.** No adding an exercise that isn't in the routine during a workout in the first release. Choosing between a slot's existing alternatives stays supported.

## Open: owner decision needed

Each item has a recommendation. Nothing below is settled until the owner answers. Owner-approved decisions live only in the sections above, never in this table.

| ID | Question | Recommendation | Blocks |
|---|---|---|---|
| **Q-R3** | After a rollback, a weight whose date can't be known conflicts with a dated one. Which counts? | The dated one stays. The other is shown as "date unknown", and the owner can choose it. Expected only if an old v1.5 tab was left open or v1.5 was deployed by mistake. | Phase 3 (ROLLBACK_SPEC §5.3) |
| **O10** | Which cloud backend: Supabase or Firebase? (See TECHNICAL_ARCHITECTURE §7.) | **Supabase**, accepting that the free tier pauses after 7 days of low activity, or $25/mo for Pro. The alternative is Firebase, which doesn't pause but ties the local storage layer to the vendor. | Phase 4 |
| **O15** | Deploy workflow: keep uploading by hand, or move to git pushes with Netlify deploy previews? | Git-based, with a pull request per phase. Each PR gets a preview URL to test on the phone before merging. | Phase 2 |
