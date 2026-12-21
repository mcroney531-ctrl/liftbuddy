# LiftBuddy v2 — Design checkpoint 2: Plan, Library, History

Date: 2026-12-19. Owner + GPT design approval. This supplements the existing Week/Day Visual & Interaction Guide and satisfies the screen-design portion of O21. It does not authorize implementation, merge, deployment, a change in the user's training program, or closure of outstanding architecture gates. Phase 2 foundation proceeds independently; Phase 3 scope and later library-management work remain subject to the roadmap.

> **Repository note (2026-12-21):** Committed as received from the owner/GPT design checkpoint. Two changes only: the seven reference images were converted from PNG to WebP (10.8 MB → 0.56 MB) and moved to `references/checkpoint-2/`, with the links above updated to match; and this note was added. How the checkpoint maps onto the plan is recorded in PRODUCT_DECISIONS (L36–L41, O12, O17, O21, O22), TECHNICAL_ARCHITECTURE §3, §11 and §16, IMPLEMENTATION_ROADMAP Phases 3 and 5, and BACKLOG. Two small differences between the images, both illustrative: 05 shows the bench press last logged on Dec 16 while 07 shows Dec 14, and 05's header layout differs from 03's. Neither is a requirement (§1: the text governs).

## 1. Cross-app decisions

- Mobile-exclusive, light-mode PWA. Retain the established Performance Studio identity: cobalt/navy header and action system, cool pale background, compact white cards, bold upright modern sans, soft borders/shadows. Jewel tones identify workout categories only. Use established editable routine colors consistently (including memberships and next-step borders). No new colors for individual exercises.
- Week, Plan, Library, History are four distinct bottom navigation destinations. Settings remains behind Week gear. Dedicated editors and drill-downs can use back navigation in place of tabs.
- Week = actual dated schedule; Day = live logging; Plan = reusable rolling rotation; Library = template and exercise management; History = actual saved records.
- **New owner decision: remove reps and target sets × reps UI everywhere.** No rep inputs, rep counts, target sets fields or set/rep labels in Day, editor, history or library. Most workouts use the same working pattern; there is no need to prescribe or track it. Retain existing metadata non-destructively in the model/migration and backups, but do not expose it. O12/O17 should be updated accordingly. Optional per-set **weight-only** logging remains available when weights vary; ordinary logging stays one weight + one check. O5 (last completed working weight) is unchanged.
- Template editors stage changes and commit with explicit Save; workout logging continues to save immediately per completed action. Visible failure feedback; never display a committed state before successful persistence.
- Keep touch targets accessible, rows compact, text wrapping and weight columns stable, no horizontal clipping at 320–430 CSS px. Account for keyboard, safe areas and scrolling. No need for pixel-perfect replicas of generated images.
- All example rotations, weights, dates, memberships and saved plan names in the images are illustrative. Actual app data comes from migrated or user-created records. Text here and the original written guide govern if a mockup differs.

## 2. Plan

References: [Plan and Edit Rotation](references/checkpoint-2/01-plan-and-edit.webp), [Workout picker and activation](references/checkpoint-2/02-plan-picker-and-activation.webp).

### Landing
Active plan summary: name, rotation length, workout/rest counts, **Next step** name and position within the sequence (e.g. Step 1 of 7). Next step comes from actual progression state, not a decorative indicator or assumed weekday. It may be Rest. Manual pins on Week may mean the next calendar assignment differs from the rotation pointer; don't conflate them.

Numbered list in rotation order, not weekday order. Neutral rows with category-colored bars. Highlight the next step using its own jewel-color outline, pale tint and labeled Up next badge; for Rest use muted gray and the text indicator. Cobalt remains brand/action color. Overview rows are informational, not fake interactive rows. Edit opens the rotation editor. Saved plans list and + New affordance; only one active plan. Do not limit rotation length to seven; allow different lengths and included rest steps according to the final scheduling policy.

### Rotation editor
Editable plan name, numbered sequence, compact rows with separate drag grip, tap-to-replace area and remove control. Press/hold the six-dot handle to reorder with rows moving out of the way; renumber automatically. Provide accessible move-up/down fallback. Tap workout name or chevron for targeted replacement; X removes only the step from local edit draft. + Workout opens picker; + Rest day appends rest step. Save commits all edits; Cancel/back with unsaved changes should avoid accidental loss. No schedule changes before Save.

Picker is a scrollable bottom sheet with available routines and category colors, optional Rest day for replacement, current selection clearly indicated. Selecting one adds/replaces that draft step and closes the sheet; no redundant Save in the picker. Large libraries may need search. Existing routines are referenced, not duplicated or recreated.

### Plan activation
Selecting a saved plan opens a bottom sheet identifying plan and its ordered steps. Choose starting position (radio list), confirm Activate plan explicitly. Cancel leaves current plan unchanged. Plan history and workout history are preserved; manually pinned dates remain intact. Future sequence-generated dates may change deliberately.

**Phase 3 gate remains open:** activation effective date, current-step mapping after sequence edit, resets/versioning, pointer/consumed occurrences, misses, rest behavior, move/swap/clear/assign/shift and pin handling must be specified per architecture and owner scheduling decisions before implementation. No hidden cascade for individual date moves; intentional sequence edits/activation/shift are distinct actions. The chosen visual design does not settle these algorithmic questions. Week owns individual scheduling adjustments.

## 3. Library

References: [Library and routine editor](references/checkpoint-2/03-library-and-routine-editor.webp), [Movement slot editor and picker](references/checkpoint-2/04-movement-editor-and-picker.webp), [Exercise Library and details](references/checkpoint-2/05-exercise-library-and-details.webp).

### Routines
Routines/Exercises segmented selector. Routine cards show jewel accent, name, meaningful counts of required/optional slots (from actual data), and chevron. Tap to edit; + New creates a routine template. Use more compact geometry than the board where possible. Do not use invented muscle illustration assets as requirements.

Routine editor: name, editable category color, ordered movement slots with name, alternative count and optional indication only where relevant. Drag grips reorder slots; provide accessible up/down fallback. + Slot creates a slot. Tap a slot to edit. Save commits staged routine changes. Renaming/reordering preserves IDs; editing never rewrites historical session snapshots.

### Movement slot
Name, required-for-completion toggle, compact neutral exercise alternative list, + Add. **Remove entire target sets × reps panel from reference.** Required toggle drives derived progress; bonus/occasional optional slots do not count in required coverage. Drag grips reorder alternatives (first available is fallback when no prior completed choice); X removes membership only. Remove movement slot is a deliberate destructive template action, not history deletion. Done returns changes to routine draft; routine Save commits the edited template. Do not permit an unusable required slot without an available exercise; validation/error state should guide user.

### Exercise picker
Searchable bottom sheet, multi-select existing global exercises, count of selected additions, Add N exercises, and Create exercise path for missing items. Already-in-slot exercises are visibly marked and cannot be duplicated in the slot. Adding an existing exercise references its stable global ID, sharing weight memory/history across routines. Closing with no confirmation does not add selection. Keep create/edit flow coherent with routine draft; avoid orphan records or silent template changes. Exact new-exercise staging mechanics are implementation detail to verify.

### Exercise tab and details
Searchable alphabetical global exercise list; name and actual routine membership information, neutral cards, + New and archive visibility. Exercise details: read-only last logged weight and its provenance/date if available; View history; editable exercise name and form-check URL (including explicit clear); Used in list with routine jewel colors; archive action and Save changes. If no link, show no-link state; if link exists, expose usable form check and edit/clear. No invented link, weight or date. Renames retain stable ID. Never adjust historical weight directly from this metadata screen.

Archive preserves history, prevents future selection, and flags affected active routines before action. Do not silently leave required slots without alternatives; resolve affected memberships deliberately. Historical and in-progress snapshots still resolve archived exercises. Archived exercises remain accessible for history and intentional restore. Advanced management may remain Phase 5; no regression of current routine editing/form-check capability at cutover (R6).

## 4. History

References: [Workout history and session](references/checkpoint-2/06-workout-history-and-session.webp), [Exercise history and weight log](references/checkpoint-2/07-exercise-history-and-weight-log.webp).

### Workouts view
Default History landing is Workouts; segmented Workouts/Exercises. Chronological saved sessions newest first, grouped by month, with date, routine category accent/name, real completion status and optional partial coverage count. Tap to open session. No invented past sessions from schedule or undated legacy weights. Missed/rest days are Week states, not completed history. Partial and manually finished sessions remain visible with truthful status. Multiple sessions on same date for different routines remain distinguishable.

### Session detail
Read-only default. Render saved session snapshot and actual entries, not today's routine template or current exercise selection. Header: original routine, date and derived state/coverage. Compact ordered movement cards, slot label, actual exercise name, right aligned weight and noninteractive green completion indicator. Neutral surfaces (navy reserved for live Day). Multiple logged entries in one slot displayed without losing data; counts still once. A bonus not logged doesn't prevent full required completion. Clear unlogged/optional states, no fake weight or completion. No reps.
Edit entries is an explicit action. Correction/reopen reuses Day mechanics; distinguish Correct from Add another exercise, undo deliberately; preserve IDs, entry lineage, original session date/recency, and atomic persistence. Current weight memory only changes under approved carryover order. A failed correction must not discard prior committed data or claim success.

### Exercise history
Search/select an exercise from Exercises history tab (includes accessible archived history). List shows actual last numeric weight and date/provenance (or honest empty state). Detail: name, latest carryover/display weight with source and date when known; chronological weight observations across routines with associated category accents, dated records grouped by month, tap to open original session. Optional per-set weight-only details can show all recorded weights without rep counts; default uses last completed working weight. Imported v1 values explicitly undated in a separate provenance section, never fabricated workout sessions. Rollback observations labeled as imported observations, not fictional sessions; apply locked recency rules once rollback gate is settled. No graph, volume, streak, analytics dashboard or direct weight editing. All example weights and dates in board are illustrative.

## 5. Reference discrepancies and scope

- 01 is final Plan visual; next step outline matches routine jewel category.
- 02 is illustrative activation; the starting position and effective date mechanics are still subject to Phase 3 scheduling specification.
- 03 bottom nav mistakenly merges Week and Plan. Use four separate tabs everywhere. Bonus optional label should not repeat.
- 04 target sets/reps panel is superseded by owner decision to remove reps/target UI; omit it entirely.
- 05 correct membership colors to actual routine colors; label form-check link clearly; example membership, weights and dates aren't data.
- 06–07 historical cards are read-only except explicit correction path; use honest statuses and historical snapshots.
- Existing visual guide remains authoritative for Week/Day except the explicit no-reps/targets revision. Use its tokens as starting values and verify contrast.
- Design checkpoint is not a blanket authorization to advance later-phase functional scope; if a designed exercise-management action belongs in Phase 5, preserve necessary MVP/R6 functionality and record the later action rather than ship an inert control.

## 6. Proposed acceptance scenarios (extend UX-01–UX-15; synthetic data only)

| ID | Scenario | Expected |
|---|---|---|
| UX-16 | Open Plan | Actual active rotation, next step, jewel highlight, counts, distinct from dated Week |
| UX-17 | Drag/reorder, replace, add, remove steps | Local draft changes, accurate numbers, accessible fallback; cancel leaves saved plan untouched |
| UX-18 | Save active revision or activate another plan | Explicit commit, selected position, visible failure handling; no history rewrite, scheduling gates verified |
| UX-19 | Edit routine/slot | Stable IDs, staged Save, required toggle, reordered slots; no current/historical workout corruption |
| UX-20 | Multi-select exercises | Existing IDs reused, duplicates excluded, removal only disconnects membership |
| UX-21 | Rename exercise / update or clear form check | Across-routine identity persists; clear stays empty; history intact |
| UX-22 | Archive exercise in active routine | Affected routines flagged; no unusable required slot; records retained |
| UX-23 | Browse chronological workouts | Actual saved sessions only, truthful partial/finished/complete statuses |
| UX-24 | Open historical session after editing template | Original snapshot and entries shown; all logged weights reachable; bonus stays optional |
| UX-25 | Correct vs Add another, undo, fail save | Explicit actions, no overwrite of other performance, recency/progress reflect committed data |
| UX-26 | Exercise history across routines | Unified ordering, source visits, no fake dates for imported weights |
| UX-27 | Remove reps UI | No reps or target sets UI across screens; legacy metadata survives migration and backup; optional per-set weight-only works |
| UX-28 | All screens on narrow phones | Four tabs, usable touch targets, no clipping, keyboard/safe-area handling, scrollable picker/editor, accessible states |

## 7. Claude handoff

Record the checkpoint in design docs, update PRODUCT_DECISIONS (O21 checkpoint; resolve O12/O17 as no reps/target UI), architecture, roadmap and backlog. Retain earlier implementation gates and Phase 2 isolation. Clarify any migration compatibility or scope consequences. No code or release implied by this handoff; independently review before opening the relevant implementation gate. The written guide and owner-approved decisions outrank mock imagery.
