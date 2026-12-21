# LiftBuddy v2 — Visual & Interaction Guide

**Checkpoint:** December 19, 2026  
**Audience:** Claude Code / GPT / owner  
**Status:** Owner-approved direction for Week and Day; implementation not yet authorized by this handoff.

> **Repository note (2026-12-19):** Committed as received from the owner/GPT design checkpoint. Only two changes were made: the reference images were converted from PNG to WebP to keep the public repo small, and this note was added. How the guide maps onto the plan is recorded in PRODUCT_DECISIONS (L28–L35, O6, O14, O18–O21), TECHNICAL_ARCHITECTURE §14, IMPLEMENTATION_ROADMAP Phase 3 and BACKLOG. The "Phase 1.5 status" in §9 is a snapshot from before the merge: Phase 1.5 closed on 2026-12-19 (see IMPLEMENTATION_ROADMAP).
>
> **Superseded by design checkpoint 2 (2026-12-21):** the owner removed reps and target sets × reps from every screen (O12, O17). Where this guide shows sets × reps as a context hint on Day cards (§5 and the images), leave it out. Everything else here still governs Week and Day.

## 1. Read this first

LiftBuddy is a mobile-exclusive personal workout planner and lifting memory aid. Its job is to answer two questions: **What am I training today? What did I lift the last time?** A third requirement now made explicit is remembering the last exercise performed in each movement slot.

This guide records the design work completed while Claude Code was stabilizing v1. It supplements the existing product decisions, technical architecture, roadmap and backlog; it does not replace them. The owner and GPT have explored multiple visual directions and converged on the choices below.

**Priority remains functional renovation first.** Finish Phase 1.5 and the pending independent review corrections before starting v2. Do not add these changes to the hotfix PR. Carry the interaction requirements into the foundation and MVP so the data model supports them; visual polish can follow without reworking the workflows.

The images are design references, not literal pixel-perfect requirements, approved workouts, real workout history, or specification of exact colors. All sample weights and progress states are illustrative. Where images conflict with this document, the written interaction rules take precedence.

## 2. Approved direction at a glance

| Topic | Direction |
|---|---|
| Platform | Mobile-exclusive PWA; usable one-handed, offline-capable |
| Home | Weekly schedule, not a Today dashboard |
| Navigation | Tap a day to open a dedicated workout view; bottom nav direction: Week · Plan · Library · History, Settings gear on Week |
| Brand | Premium Performance Studio, cobalt/navy primary, jewel-tone workout accents |
| Week cards | Each workout category has a distinct visual identity; compact 7-day list |
| Daily cards | One compact card per movement/grouping, not one card per alternative |
| Exercise selection | Last completed exercise preselected per routine slot; expand to choose alternatives |
| Weight | Last completed weight per exercise carries across routines; inline minus/number/plus |
| Completion | One-tap check; completed cards become navy with green check; same position/geometry |
| Finish | Automatic when all required slots are completed; optional early finish; bonus remains available |
| History | Dated, exercise-specific records; save immediately; correction possible |
| Deferred | Plan/Library/History/Settings detailed designs; branding assets, technique content, analytics |

## 3. Visual language

### 3.1 Brand and color hierarchy

The owner preferred Performance Studio over the more aggressive Athletic Editorial and heavy-outlined Modern Strength explorations. They selected cobalt over the alternative primary palettes and Jewel as the supporting palette.

- Primary brand: deep navy-to-cobalt gradient, used for headers and primary navigation/action accents.
- Supporting colors: jewel tones identify **workout categories**, not individual exercises.
- Neutral exercise surfaces: white/cool off-white with subtle elevation. Reserve solid navy cards for completed states.
- Consistent blue weight controls, green completion indicators, and a subtle category-color marker/progress treatment in the workout header.
- Clear today indication in cobalt; muted gray for rest. Do not use color alone to communicate status.
- Typography: bold, upright modern sans-serif. Avoid aggressive italic sports lettering and serif styling. Comfortable numeric readability.
- Depth: quiet shadows and soft corners, not heavy black outlines, excessive pills or gradients on every surface.
- Keep necessary labels and remove duplicate progress text, redundant date strips, filler captions and decorative badges.

**Proposed starting tokens — not exact locked values.** Normalize for contrast and consistency when implementation begins.

| Role | Suggested hex |
|---|---|
| Navy, completed surface | `#142C50` |
| Header deep | `#102963` |
| Cobalt primary | `#2348BA` |
| Page surface | `#F2F5FA` |
| Card | `#FFFFFF` |
| Main text | `#142033` |
| Muted text | `#526174` |
| Weight control surface | `#E5ECFF` |
| Green completion (light surface) | `#16834A` |
| Mint completion (navy surface) | `#70E2AE` |
| Chest | `#A62962` raspberry |
| Back | `#098D91` teal |
| Arms | `#D99417` saffron (use a darker text tone on light surfaces) |
| Shoulders | `#7850B6` purple |
| Chest / Tri | `#5078C7` periwinkle |
| Rest | `#939DAA` gray |

Color palette should support custom routines using the existing editable color concept. These are proposed assignments, not data-migration rules. Keep text and interactive controls high-contrast; check contrast against actual rendered colors.

### 3.2 Reference: overall visual system

![Jewel Week and Day visual direction](references/01-week-and-day-jewel.webp)

Use the Week screen and category hierarchy from this board. Its Day screens predate always-visible steppers and navy completed cards. Do not copy those obsolete aspects.

### 3.3 Layout principles

- Week and Day are distinct screens; no long exercise accordion nested inside the week list.
- Show as much of the workout as comfortably possible. Aim for all five required movement slots plus bonus on a typical phone where names and system chrome allow. Do not shrink text or touch targets to force every possible routine into one viewport.
- Use a stable grid for workout cards. Long names wrap gracefully in the name area, not into the controls.
- Keep one-handed reach, adequate spacing and approximately 44–48 CSS px touch areas; visual glyphs may be smaller within generous hit areas.
- No horizontal scrolling, clipped pills or off-screen controls at 320–430 CSS px. Vertical scrolling is fine.
- Safe-area insets, installed PWA mode, keyboard and browser chrome must be accommodated. Avoid putting primary controls under bottom bars or keyboard.
- Status changes and selective expansion should not rearrange cards or jump the user to another screen.

## 4. Week — landing and scheduling

**Purpose:** see the entire week at a glance and adjust it when real life changes.

Header: LiftBuddy brand, Settings gear, date range, previous/next week navigation. Keep the header compact. The body is seven vertically arranged day cards with weekday/date, workout name, category accent/icon, and status. Today is visually distinct. Rest and open days are distinguishable from scheduled workouts.

- Tap a date/card: open dedicated Day view (workout if assigned; appropriate planning/assignment state for rest/open).
- Offer scheduling actions without having to go into a routine editor: assign/change, move, swap, clear; keep deliberate sequence-shift separate.
- Moves and swaps are individual actions; do not silently cascade changes to other dates.
- Missed workouts cannot silently advance the training sequence. The exact projection/advancement semantics remain a technical planning decision to reconcile with L6–L10. Keep missed, partial, complete and planned status distinct.
- Do not let edits to the plan rewrite completed sessions.
- Weekly view should show meaningful state from actual saved workout records, not checkboxes that reset on reload.

Bottom navigation direction: Week, Plan, Library, History. Settings behind a gear. Exact tab bar behavior on the dedicated Day view remains implementation/UX detail (the reference boards differ); prioritize workout space, reliable back navigation, and preserving session state.

## 5. Day — compact live workout sheet

**Purpose:** scan the entire workout, know what movements remain, remember exercises/weights and mark work complete with minimal effort.

### 5.1 Default structure

Use one card for each movement slot, in the routine's existing order. Display a compact slot number/name, the currently selected exercise name as the key readable item, the target sets × reps as a small context hint when space permits, and a stable weight/completion column.

Proposed row structure (illustrative, not literal fixed widths):

```text
01 · Heavy compound press
Barbell Bench Press ▾         [−] 135 lb [+]   ○
                              Last 135 lb
```

The slot label must remain visible even when an alternative is selected. It is the unit of coverage, not merely a decorative category. The owner checks one exercise per movement grouping.

- Show only the selected exercise by default, not all alternatives.
- Every incomplete slot has a clear completion checkbox/circle on the far right.
- Default controls are directly accessible: minus, editable weight, plus.
- The previous weight is visible and distinct from the current draft weight.
- Use the same column positions for all rows and states. If a name is long, allow wrapping rather than shifting weight or check positions.
- Bonus/occasional slots are visibly optional; do not count them in required-slot completion when marked optional.
- Retain roomier compact geometry from the alignment reference over an overly compressed render.

![Stable columns and compact cards](references/02-aligned-day-layout.webp)

This board is a layout reference only. The expanded weight editor is superseded by directly accessible steppers. Do not require expansion just to adjust weight.

### 5.2 Movement memory (owner-approved requirement; resolves O6)

Each stable routine slot remembers the most recently **completed** exercise in that slot. On a new session, preselect that exercise if it is still an available alternative; otherwise fall back to the first available alternative (never fabricate a past performance).

The selected alternative for an in-progress session must be resumed as that session's draft, rather than recalculated on every open.

Selecting, browsing, or changing an alternative is not a completed exercise. It must not update future movement memory until completion is successfully saved.

### 5.3 Exercise alternatives — expandable selector

Tap the exercise name/chevron to expand the movement card and reveal the available alternatives for that same slot. Prefer this over left/right cycling, which hides alternatives and makes comparison slower.

- Display the full list for that grouping, with selected state and each alternative's last completed weight if known.
- Choose another exercise in one tap; automatically collapse the selector.
- Only the open card expands; its top-row alignment stays stable. Other cards remain in order. Scroll vertically if needed.
- Switching updates current/previous weight to the selected exercise's own history, not the weight from the previously selected alternative.
- A one-option slot has no misleading alternative selector.
- Distinguish choosing a new alternative from correcting a completed entry. Do not silently erase or relabel previously logged performance when the user browses or switches. Exact post-completion replacement/additional-entry policy needs to be settled before implementing that edge case.

![Movement selector and inline weight controls](references/03-movement-selector.webp)

Reference example uses the owner's existing Chest structure: five required movement slots and optional bonus. The large Finish workout button in this image is not approved; use a secondary action. The example selector opens on a completed slot for illustration only; enforce explicit correction semantics for completed records.

### 5.4 Weight memory and fast logging

Each stable exercise ID has a history across routines. Its latest completed applicable weight is automatically prefilled. A session's draft edits are separate from completed history.

Example (illustrative):

| Session | Compound press choice | Weight |
|---|---|---|
| A | Barbell Bench Press | 135 lb |
| B | Chest Press Machine | 100 lb |
| C opens | Chest Press Machine (remembered) | 100 lb (prefilled) |
| C switches | Barbell Bench Press | 135 lb (its own previous weight) |

Always-visible inline stepper: **− 70 lb +**. Tap the number to enter an exact amount using a numeric keyboard. Proposed default increment: 5 lb (consistent with prior examples; exact increment/bodyweight/unit edge cases O11 still to confirm). No expansion required for either stepping or direct entry.

- No accidental negative weights; allow valid decimal input and a clear bodyweight/no-numeric-weight representation when the corresponding decision is finalized.
- Most-recent completed weight is a reference, not an obligation to increase.
- If no prior value exists, show a truthful empty/new state, not fabricated history or a misleading zero.
- Completing an exercise saves its actual logged data immediately. Merely editing a draft does not advance historical carryover.
- Retain drafts during the active session/reopen as appropriate; never substitute a fresh carryover for data already saved in that session.
- Per-set detail is optional for sessions where weights change between sets. Preserve all actual logged sets. The exact default carryover for variable sets is still open (O5); do not silently choose the heaviest.
- Form check and individual sets are secondary details, accessible on demand without making basic rows bulky. Provide an obvious details affordance distinct from changing weight; its final visual placement is not locked.
- Keep existing form-check links; expanded demonstrations/technique notes remain deferred.

## 6. Completed states

The owner requested a fuller completed visual state to make remaining movements easy to identify.

**Incomplete:** neutral white card, dark text, stepper and last weight, empty completion circle.

**Completed:** full solid navy card, white exercise text, muted pale text for the movement label, green/mint check, logged weight visible. Hide or visually de-emphasize the minus/plus controls in the completed state, with an explicit edit/reopen affordance for corrections; this was accepted as part of the completion concept. Preserve the card geometry, order, and right-side completion position. No reordering completed cards.

Completion is recorded per performed exercise and satisfies its movement slot. The derived required-slot count determines the workout status.

![In-progress and fully completed state reference](references/04-completion-states.webp)

This image illustrates the contrasting surfaces. **Do not follow its left-side checkboxes or repetitive Slot 1 of 5 (required) labels.** Keep completion controls on the right throughout. The artwork also contains sample value/progress inconsistencies; the data model and written rules, not the image, determine actual state.

### 6.1 Session lifecycle

- Enter Day: open planned workout or resume existing session state.
- Check an exercise: save the completed entry immediately; mark that movement covered only after successful local persistence. Progress increments for newly covered required slots.
- All required slots covered: automatically mark workout complete, without requiring a Finish tap.
- Optional bonus remains available and loggable after required slots reach 100%; completing it must not inflate required-slot progress beyond 100%.
- Optional Finish workout action: intentionally end early; small secondary action, not a mandatory full-width CTA. Preserve partial entries.
- Leave mid-workout: partial progress and saved data survive reload or leaving/reopening; no closing ritual.
- Reopen/correct: maintain historic identity and recalculate progress/carryover accurately after correction. Undo/correction must be intentional, not an accidental tap on the card.
- Returning to Week after auto-complete should not inadvertently log a second session or erase bonus availability.
- Save or sync errors must be visible. A green check means the relevant local write committed, not merely that the user tapped a button. Offline local success can still be valid when cloud synchronization is pending.

## 7. Architectural implications to reconcile before v2 implementation

These are requirements for the existing roadmap, not a request to create a parallel architecture.

- Stable routine slot identity: needed for movement memory; retain IDs through edits and migration.
- Stable exercise identity: needed for cross-routine weight memory; keep approved alternative mappings and avoid false merges.
- Dated completed exercise entries and session snapshots: required for honest progress, corrected history and keeping past workouts intact after routine changes.
- Distinguish session draft selection/weight from completed entries. Persist/resume drafts without creating invented completion records.
- Movement recall derived from last actually completed entry in that routine slot; weight recall derived from applicable exercise history. Define deterministic ordering/ties, exclusion of deleted or undone entries, and fallback for archived alternatives, corrected records and undated legacy weights.
- Do not treat undated migrated values as fabricated dated workouts; preserve provenance and use an explicit fallback where no newer genuine history exists.
- Completion and visual state must be driven by persisted data and required-slot flags. Use atomic writes where related records are updated.
- Sync durability/conflict handling, rollback and calendar semantics still require the previously identified architecture corrections. Do not interpret this design approval as resolving all technical planning questions.
- Preserve baseline templates, slot groups, form-check links, existing data, and routine editing at cutover. Do not upload real workout data or owner backups to the public repository.

## 8. Acceptance scenarios

Use synthetic fixtures with the same movement structure; avoid real user data in tests.

| ID | Scenario | Expected |
|---|---|---|
| UX-01 | Open Week at 390px | All seven days scan easily; today and state indicators clear; actions accessible without horizontal overflow |
| UX-02 | Open Chest Day | Each of five required slots + optional bonus is represented by one compact card, in order |
| UX-03 | Repeat workout | Prior completed alternative preselected for each available slot; correct exercise weight prefilled |
| UX-04 | Tap alternative selector | Only that card expands; list shows choices and last weights; other cards preserve order |
| UX-05 | Switch alternative | Selector collapses; own last weight appears; merely selecting does not affect future movement memory |
| UX-06 | Tap minus/plus or type weight | Immediate draft adjustment in the row without expanding; previous weight remains separate |
| UX-07 | Check unchanged weight | One action saves entry; card becomes navy with right-side green check; next slot doesn't jump |
| UX-08 | Reload midway/offline | Completed entries and partial progress recover; drafts resume as defined; local logging works |
| UX-09 | Complete every required slot | Workout auto-completes; optional bonus still available; no Finish tap required |
| UX-10 | Log bonus after auto-complete | Entry retained; required-slot progress stays 100% |
| UX-11 | Correct completed weight/exercise | Intentional correction updates persisted records and derived progress/carryover without silently corrupting history |
| UX-12 | Failed local save | No false completed state or silent loss; visible recovery/error feedback |
| UX-13 | Very long exercise/slot name, narrow screens | Text wraps; weights and checks remain aligned and accessible; no horizontal clipping |
| UX-14 | Edit/rename routine or archive exercise | Historical records stay readable; stable identities and recall rules behave as specified |
| UX-15 | Form check or variable sets | Secondary detail accessible without expanding all rows or interrupting basic logging |

Visual review: verify on the owner's Android phone alongside Chromium/WebKit tests. These are design targets, not claimed measurements from the generated mockups. Specific accessibility/touch dimensions and contrast should be tested against the actual implementation.

## 9. Remaining work and current stop point

Design checkpoint covers Week, Day, movement selection, weight controls, completion and the visual color direction. The detailed Plan (sequence editing and date adjustments), Library (routines/slots and exercises), History, and Settings interfaces have not been designed yet.

Owner decisions still to confirm include exact required/optional migration mapping (O4; bonus/occasional intent is established), per-set carryover (O5), exercise merge list and legacy weight provenance (O8/O9), backend selection (O10), weight increment/units/bodyweight specifics (O11), reps details (O12/O17), and final schedule edge cases (O1–O3). Do not reopen the approved movement memory decision without a concrete reason. Exact design tokens, icon assets and detailed design of the remaining surfaces are not finalized.

### Phase 1.5 status (separate from this guide)

Owner Android Chrome testing on Deploy Preview #2 passed the header, assignment/weight persistence, backup download and Cycles-tab crash scenarios. GPT inspected the exported file; four valid records and no reported read errors. The clipped D7 cycle pill is a mobile backlog item. Those observations apply to the tested preview, not necessarily the latest correction commit.

Claude Code is working on the independent-review fixes (initialization/week load write guards, coherent backup snapshot and incomplete-export reporting, visible save failures, commit-aware IndexedDB transaction handling). Finish and independently re-review those changes before merge/deploy. This visual checkpoint does not authorize implementation or release and is not evidence of retesting the revised hotfix.
