# LiftBuddy: Implementation roadmap

This proposal changes GPT's ordering. The reasons are in "Changes to the proposed ordering" below.
Every phase ships as a pull request with a Netlify deploy preview, gets independent review from GPT, and is only merged after the owner tests it on the phone (O15).

## Changes to the proposed ordering

1. **A Phase 1.5 stabilization hotfix goes first (O13).** The rebuild runs for weeks while real data sits in the D2 overwrite bug, with no backup. A small patch to the current single file protects it now and produces the real-data export the migration is tested against.
2. **Phases 3A and 3B merge into one cutover milestone.** v2 can't replace v1 until it answers *both* "what today" and "what weight last time". Shipping scheduling without logging means running two apps side by side.
3. **Cloud sync moves after cutover, not into Phase 2.** Sync depends on the record shapes, which the scheduling and logging work will still adjust. Phase 2 bakes in sync-ready fields (`id`, `updatedAt`, `deleted`), so sync is additive later. Until then, local durability fixes plus Download backup cover the risk.
4. **Mobile layout is not deferred to the redesign.** The current UI doesn't fit a phone (D1). The new screens are built mobile-first in Phase 3, and Phase 6 only changes the skin.
   - *2026-12-19:* After the Week/Day design checkpoint, the approved Week/Day interaction model **and** visual direction are Phase 3 requirements (L28–L35, O20). Phase 6 shrinks to polish for the remaining screens, plus brand assets.
5. **Phase 3C (library and history management) comes after sync.** By then history is safe off-device before features that edit and archive it land.

## Phase overview

| Phase | Name | Ships to prod? | Depends on |
|---|---|---|---|
| 1.5 | Stabilize current app | **Shipped 2026-12-19** (v1.5.0) | — |
| 2 | Foundation and data durability | No (previews only) | 1.5 (fixture) |
| 3 | MVP: plan, day view, logging → **cutover** | **Yes** (v2 replaces v1) | 2 |
| 4 | Cloud sync and backup | Yes | 3, O10 |
| 5 | Library, history and routine management | Yes | 4 |
| 6 | Visual polish: remaining screens, brand assets | Yes | 5 |

Release verification runs in every phase (see "Every phase" at the end). There's no separate release phase at the end.

---

## Phase 1.5: Stabilize current app
**Scope.** All changes are to the current `index.html`:
- Stop the overwrite on a read failure (D2): only seed when the key is actually missing; on a real error, show a banner and don't write.
- Fix the Cycles crash after a routine is deleted (D4).
- Add a **Download backup** button that dumps every stored record as JSON, raw and including malformed values.
- Request `navigator.storage.persist()`.

- A minimal mobile header overflow fix (D1). The owner approved it.

**Not in scope:** the service worker, the data model, or any refactoring.

**Acceptance.**
- A corrupted record is no longer overwritten. The Phase 0 probe case is inverted and passes.
- The Cycles tab renders after a routine is deleted.
- The backup file contains every key.

**Verification.** Rerun the Phase 0 probe. Test on the phone via the deploy preview. The owner downloads a real backup and keeps it locally. It is **not** committed (O16).

**Status: shipped and closed (2026-12-19).**
- PR #2 was merged at head `c666e1b` (merge commit `4b1aa0c`) with the owner's authorization. The owner's authorization message named `a5eddc1`. The only commit after it is `c666e1b`: one sentence of banner text from GPT's final-review nit, which was on the Deploy Preview the owner verified.
- **Production verified:** the `index.html` and `manifest.json` served by liftbuddyapp.netlify.app are byte-identical to `main` at `4b1aa0c`, with `APP_VERSION` 1.5.0. `phase15-verify.js` run against production: **53/53** (fresh headless browser, synthetic data only).
- **Final gates:** 53/53 automated, GPT "Approve with nits", owner phone verification 5/5 on the final preview.

History of the phase:

**Implemented 2026-12-18** in PR #2 (`3c5464c`).
- **Automated:** `tests/probe/phase15-verify.js` passes 31/31 locally and against Deploy Preview #2. The Phase 0 probe rerun shows only the 7 targeted defects changed.
- **Owner acceptance on Android Chrome, Deploy Preview #2: 4/4 passed.**
  - **Header:** all 4 tabs, the logo, the week label and both arrows fit on screen.
  - **Persistence:** an assigned workout and an entered weight survived a reload.
  - **Backup:** the JSON export worked. GPT inspected it and found 4 valid records: 5 routines, 34 form-check links, 1 scheduled workout and 1 saved weight, with no read errors. The backup file is not committed (O16).
  - **Cycles:** after a routine the cycle used was deleted, the cycle still rendered, showing "Deleted", with no crash.
- **Observation (not a blocker):** the Day 7 workout pill on the cycle card is partly clipped at mobile width. Logged in BACKLOG for the mobile renovation.
- **GPT code review of `3c5464c`: changes required, 5 findings, all fixed.**
  - Week saves are now bound to the displayed week's key, and only the latest navigation is applied.
  - A key can't be written until its read has completed, and the UI is locked until startup finishes.
  - Existing routines are never re-seeded.
  - Backup comes from a single read-only snapshot, and a failure produces no file.
  - Exercise entries are validated before migration runs.
  - Also: writes resolve only when the transaction commits, and the cycle editor labels deleted routines.
  - `phase15-verify.js` now has 44 checks. All pass on the fix. 10 of the new checks fail on `3c5464c`, which shows they reproduce the reported bugs.
- **GPT re-review of `3a7ba7d`: changes required.** Four of the five original findings were resolved. The fifth (week saves) had one leftover path, and the review raised three new items. All are fixed:
  - **Week saves:** a calendar picker is bound to the week it was opened from, and it closes without saving if the displayed week changes.
  - **First run:** routines are written once, after their exercises are populated.
  - **Startup lock:** the locked controls are set `inert`, so the keyboard is blocked as well as the mouse.
  - `phase15-verify.js` now runs 49/49. The 5 new checks fail on `3a7ba7d`.
- **GPT round 3 of `03717be`: one item outstanding, now fixed.** All round-2 items were confirmed resolved. One round-1 finding hadn't been addressed: a failed or refused write only logged to the console, so the UI looked saved when it wasn't.
  - Every refused or failed write now shows a red banner pinned to the bottom of the screen. It names the record and gives Reload, Download backup and Dismiss buttons.
  - A later successful save of the same record clears the banner, because each save writes the whole record.
  - `phase15-verify.js` now runs 53/53. Three of the 4 new checks fail on `03717be`. The 4th, the banner clearing after a good save, passes trivially there because no banner exists.
- **GPT final review of `a5eddc1`: Approve with nits.** GPT reran its isolated failure scenario: the warning appears on a failed save, clears after a good save, and appears when a write to a protected record is refused. It inspected the new tests but did not rerun the full browser suite. Its one nit was to make clear that a backup exports saved data, not unsaved on-screen changes. Fixed by one added sentence in the save-failure banner; still 53/53.
- **Owner final phone verification (2026-12-19): 5/5.** The header fits; an assignment and a weight survive reload; the backup downloads; Cycles survives deleting a referenced routine; the cycle editor shows "Deleted".

## Phase 2: Foundation and data durability
**Scope.**
- Repo layout per architecture §2.2.
- `db.js` with typed errors.
- The data model (§3) with validators, including stable `Slot.id`s assigned at migration and the device-local `SessionDraft` store (§14).
- Migration v1→v2 with snapshot, validation, single-transaction commit and an untouched v1 database (§9).
- Safe mode, error boundary, flush-on-hide (§8).
- Backup export/import for v2.
- Real `sw.js` with stamped version and update prompt (§10), plus `_headers`, the manifest icon split and safe-area meta.
- Test harness: `node --test` and Playwright (needs approval to add the dev dependency), and CI.
- Netlify: build command `node scripts/stamp-sw.js`, deploy previews on.

A minimal shell is enough: a debug screen listing the migrated data, so migration can be checked on the phone.

**Dependencies (Phase 2 planning gate).**
- Phase 1.5 shipped: the backup format exists.
- **O4, O8 and O9 are decided (2026-12-19).** The exercise merge list and any conflicting starting weights are confirmed by the owner in the migration preview.
- **Phase 2 still needs explicit owner authorization**, given after PR #3's final review.
- O16 is answered: synthetic fixtures go in git; real data is verified locally only.
- O19 is decided, so the schema includes the device-local `SessionDraft` store.
- The deterministic `Session`/`Entry` IDs and the atomic commit (architecture §5.1) are part of the Phase 2 data model.

**Parallel track:** the owner + GPT design checkpoint for Plan, the routine editor and History (O21) runs alongside Phase 2 and doesn't block it.

**Status: shipped and closed (2026-12-21).** PR #4 merged at `8add14f` (merge commit `59d74e7`) after three GPT review rounds and the owner's phone acceptance test, offline included, with a real v1.5 backup imported into the preview.
- **Production verified after merge:** the deploy at `59d74e7` serves the 5 v1 files byte-identical to main. `/v2/` and every tooling path (`package.json`, `node_modules`, `tests`, `scripts`, `docs`, `_headers`) return 404. The v1 regression suite passes 53/53 against production.
- **At close:** unit 34/34; browser 28/28 on mobile Chromium and mobile WebKit in CI; v1 regression 53/53.
- **Next:** integrate Design Checkpoint 2 and resolve the remaining Phase 3 architecture gates (§4.6 scheduling, §9.2 rollback) before Phase 3 implementation.
- **Where v2 lives until cutover:** `/v2/`. The Netlify build (`scripts/build.mjs`, run from `netlify.toml`) leaves `v2/` out of production builds, so production keeps serving v1 only and v2 can't touch real data on that origin. Deploy previews keep `/v2/`. They're a separate origin, so they're tested with "Import v1 backup".
- **Slice 1, done:**
  - `db.js`, with typed errors and read-only, never-create access to v1;
  - IDs (UUIDv4, and RFC 4122 UUIDv5);
  - validators, with quarantine;
  - the pure v1→v2 migration, with the O4/O8/O9 owner decisions, a 28-day "matches v1" check and a single-transaction commit;
  - the v1 backup import into a scratch area (R5);
  - the escaping `html` tag;
  - error cards and safe mode;
  - v2 backup download;
  - `scripts/verify-migration.mjs` for local real-data checks (O16).
- **Tests:** unit tests `node --test tests/unit/*.test.js` (21, no dependencies). Browser test `tests/e2e/phase2-foundation.cjs` (12). The v1 suite is unchanged at 53/53.
- **Slice 2, done (owner approved Playwright and CI, 2026-12-19):**
  - `playwright` 1.63.0 pinned as a dev dependency, with the lockfile committed.
  - `.github/workflows/ci.yml` runs on every PR and on `main`:
    - unit tests;
    - the v2 browser tests on **mobile Chromium (Pixel 7)** and **mobile WebKit (iPhone 14)**;
    - the v1 regression suite on Chromium.
    - Tests run against `dist/`, the same files a deploy preview serves.
  - `scripts/build.mjs` is the Netlify build. It publishes `dist/`: production gets the 5 v1 files only, and previews add `/v2/`. Test tooling is never published, and Netlify never downloads browsers.
- **Slice 3, done:**
  - **Service worker** `v2/sw.js`. It is served from `/v2/`, so its scope is `/v2/` and **it can never control v1 at `/`** (tested).
    - The build stamps it with the commit SHA and the file list. It precaches the app shell.
    - It never calls `skipWaiting()` on its own: the app shows **"Update ready"** and switches only when tapped (tested).
    - Offline launch works after the first visit (tested).
    - `_headers` sets `Cache-Control: no-store` on `/v2/sw.js`.
    - Production builds contain no service worker and no `_headers`.
  - **v2 manifest**, scoped to `/v2/`, with icons listed as `any` only. A real maskable icon needs a safe-zone asset (BACKLOG).
  - **v2 backup restore:** into an empty v2 database only, in one transaction. Every record is validated first, and any invalid record refuses the whole file. The round trip export → delete → restore → export gives identical data (tested).
- **Review round 1 (GPT, `ea15887`): changes required, now fixed.**
  - **Whole-dataset validation** (`v2/js/model/dataset.js`) runs before migration reports ready, before both commit paths write, and on every v2 restore. It checks every record, unique ids and dates, every reference, and one starting weight per exercise. Duplicate v1 routine/cycle ids, blank exercise names and duplicate backup keys are blockers.
  - **Writes go only into an empty database:** the same read-write transaction counts every data store (not just `meta`), writes, then recounts and aborts on any mismatch. Records without `meta` open in safe mode with recovery copies, and a failed v1 read gets its own screen.
  - **Preview has one decision state** with a generation guard. Commit is disabled while recomputing and recomputes from that state.
  - **Merges the owner unticks can't happen through other merges**; the preview shows the resulting merge groups and routines.
  - **Replace** deletes only after the owner picks the downloaded backup and it matches the device. **Only the tab that tapped Update reloads.**
- **Moved to Phase 3:** flush-on-hide. Phase 2 has no debounced writes. The first ones are Day-screen drafts, and the rule applies there (§8 rule 4).

**Acceptance.**
- Synthetic fixtures (including malformed and edge-case values) migrate with every count check passing. The owner's real backup passes `scripts/verify-migration.js` locally.
- "Import v1 backup" on a preview runs the full migration from a scratch store and never writes `liftbuddy-db` (R5).
- Undated v1 weights become `ImportedWeight` records, not sessions (R3).
- A migration preview shows the owner the merged exercise list and the imported weights.
- The v1 database is byte-identical before and after.
- Corrupt or missing records go to safe mode or quarantine, never a silent overwrite.
- The app shell loads offline after the first visit.
- A new deploy shows the update prompt and doesn't reload on its own.
- CI is green.

**Verification.**
- Unit tests for the migration, validators and `db` error typing.
- E2E: v1-seeded browser → v2 boots → reload persists → offline reload.
- Phone: install the deploy preview, then check offline launch and the update prompt.

## Phase 3: MVP and cutover
**Scope.**
- Bottom nav (O14).
- Week screen with planned/missed/partial/complete states.
- **Week and Day per the approved design guide** (`docs/design/VISUAL_INTERACTION_GUIDE.md`, L28–L35). This is an MVP requirement, not later polish:
  - **Week:** compact cards, status from saved records, and scheduling actions without a routine editor.
  - **Day:**
    - one card per slot, with stable columns and movement memory (O6, §6.1);
    - an expandable alternative selector, an always-visible stepper plus direct entry, and the previous weight shown separately (§6);
    - ✓ saves immediately and shows as completed only after the commit; the completed state is navy;
    - resumable drafts, bonus slots after auto-complete, and a small Finish action;
    - optional per-set logging, weights only (O5, O12); no reps or targets anywhere (O17);
    - reopen and correct (O18).
  - Styling ships with it (O20), from a single `tokens.css`.
- **Plan, Library and History per design checkpoint 2** (`docs/design/DESIGN_CHECKPOINT_2.md`, L36–L41, architecture §16), limited to what cutover needs:
  - **Plan:** the active plan with its real next step, the numbered rotation, saved plans and + New, the rotation editor (reorder with an accessible fallback, replace, add workout or rest, remove, staged Save) with its picker, and plan activation with a starting position. Plus Skip / Push back a day, move/swap (O1–O3) and day rollover (§4, R1, R4).
  - **Library, routines:** routine list, + New, and the routine editor (name, color, slots, required toggle, ordered alternatives, staged Save), the movement slot editor, and the exercise picker with Create exercise. v1 can do all of this, so cutover can't remove it (R6). The one exception is sets×reps, removed by the owner (O17).
  - **Library, exercises:** the searchable list and exercise details: rename, form-check URL with an explicit clear, where used, the read-only last weight, and View history. Form-check editing is v1 parity (R6).
  - **Archive routine (restorable) and delete plan (reversible, not the active plan)** (O22, v1 parity R6). History is untouched.
  - **History, Workouts:** sessions by month, session detail from its snapshot, and Edit entries using the Day correction mechanics (O18).
  - **History, Exercises:** the searchable exercise list with last weight and date, and the weight log: dated observations across routines, newest first by month, each opening its session, plus imported undated values in their own section. Pulled into Phase 3 by the owner (2026-12-21): tracking weights is a core purpose.
  - **Not in Phase 3** (Phase 5, and **not shipped as inert controls**): exercise archive and "Show archived".
- **Rollback readiness (R7):** the v1.6 rollback build, the roll-forward delta import, and a rehearsal.
- History list (read-only plus reopen).
- Settings: backup.

Then the **cutover release**: v2 at `/`, migrating automatically on first launch, once the rollback rehearsal has passed.

**Dependencies.**
- Phase 2.
- ~~Answers to O1, O2, O3 and O11.~~ **Decided 2026-12-21** (owner + GPT walkthrough), with plan activation and active-plan editing. (O5, O6, O12, O14, O17, O18, O20 and O22 were already decided.)
- ~~Owner approval of both specs, with the Q-A to Q-H, Q-R1 to Q-R3 and O7 answers.~~ **Approved 2026-12-22** (PR #6, merge `35480d9`).
- ~~The O21 design checkpoint for Plan, the routine editor and History.~~ **Delivered 2026-12-21** (design checkpoint 2, L36–L41).
  - The `slot.legacyTargets` question it carried is settled by O17: kept in the data and backups, never displayed.
- **Phase 3 implementation gates** (architecture §4.6 and §9.2). Specify and test these before building the parts they cover:
  - **Scheduling:** assignment and replacement, moving pinned workouts, removing overrides, and `consumedAhead` across sequence edits and resets. The invariant holds across combined action sequences, including misses and rollover.
  - **Rollback:** a one-time transfer per rollback against a baseline, an idempotent log import, and tests for repeated v1.6 launches and roll-forwards.
  - **Status 2026-12-21:** both are specified (`docs/SCHEDULING_SPEC.md`, `docs/ROLLBACK_SPEC.md`; revision 3 on 2026-12-22 after GPT's PR #6 reviews), approved by the owner 2026-12-22. **Slices 3.1 to 3.3 are merged; 3.4 is authorized (2026-12-25).** Each later slice, and cutover, needs its own authorization.

**Acceptance.**
- Opening the app shows today's planned workout within one tap.
- Every exercise shows its last weight.
- Completing an exercise takes one tap when the weight is unchanged, two to three taps when it changes by 5 lb.
- Auto-complete when all required slots are done.
- A missed workout stays visible and **the sequence pointer doesn't advance**; the same workout projects onto the next free day (R1).
- Editing the sequence doesn't change any past day (R4).
- Moving one day changes no other day.
- Push back a day only moves sequence days; pinned days stay put.
- Every v1 editing capability exists in v2: routines, cycles→sequences, form checks (R6).
- Rollback rehearsal: cut over → log → v1.6 shows the latest weight → log in v1.6 → roll forward → nothing lost, and the v1.6 weight is the carryover (R7, §9.2).
- No duplicate sessions or entries from rapid taps, reloads or repeated navigation. Completed slots show their saved entries. An in-progress session survives routine edits using its snapshot (§5.1).
- Every Move, Swap and Clear leaves all non-involved dates' projections unchanged (§4.6).
- Editing a past session updates carryover correctly.
- The design guide's acceptance scenarios **UX-01 to UX-15** pass, at 390 px and at 320–430 px for layout. They use synthetic fixtures with the same movement structure.
- Design checkpoint 2's scenarios in Phase 3 scope pass: **UX-16 to UX-21 and UX-23 to UX-28.** (UX-22, exercise archive, moves to Phase 5 with that feature.)
- A failed local save never shows a check (UX-12). Bonus after auto-complete keeps required progress at 100% (UX-10).

**Verification.**
- Unit tests for `schedule`, `session` and `carryover`: table-driven tests covering misses, moves, shifts, sequence edits, backfills and corrections.
- E2E for the full logging loop on Chromium and WebKit, including UX-01 to UX-15.
- Unit tests for `lastExercise` (§6.1): ties, deleted and undone entries, archived alternatives, drafts excluded.
- Phone: one real gym session on the preview build, using a *copy* of real data (preview origin = separate storage), before the cutover merge.
- Rollback rehearsal per architecture §9.2 on a preview, using an imported synthetic backup (R5).

### Phase 3 implementation slices (proposed 2026-12-21)

Each slice is its own PR with CI (unit + Chromium + WebKit) and an independent review, and the next one starts only after it merges. Production stays v1 until slice 3.11: the build ships `/v2/` only to deploy previews, so every slice before cutover is an **incremental preview release** the owner can try on the phone, with no effect on production. Every slice keeps Phase 2's durability gates (§8, round-trip backups, no real data in fixtures).

| Slice | Contents | Depends on | Acceptance and verification |
|---|---|---|---|
| **3.1 Schema 3 and validation** (merged 2026-12-23, PR #7) | Schema 3 fields (SCHEDULING_SPEC §2, ROLLBACK_SPEC §6); the preflighted, atomic 2 → 3 upgrade; `Routine.v1Id` optional; `Exercise.v1Keys`; the device record; full session/entry/draft validation (lifts Phase 2's refusal); `inspectV2` validates meta; a v1 database without `kv` counts as inconsistent; **the writer fence (authority and locks) and writer checks in `db.js`** (ROLLBACK_SPEC §2.1–2.2), so every later slice writes through them. No UI beyond the blocked and unsupported messages. | Spec approval | RS4a–d; RR1c–e, RR1g–k (with stand-in builds) and the v2 side of RR1a; S19–S20; schema 2 and 3 backups round-trip; Web Locks confirmed on the owner's phone; existing 34 unit and 28 browser checks still pass. |
| **3.2 Scheduling engine** (merged, PR #8) | Pure `schedule` module: projection, rollover, every action, Undo and Revert, activation, plan-edit remap, revisions, stale-preview checks. Transactions in `db.js`. No UI. | 3.1 | **RS1a–RS3h first**, then S1–S18, E1–E11 and the seeded generator with per-operation invariants; the listed mutation checks. |
| **3.3 Logging core** (merged, PR #9) | Session/entry/draft transactions (§5.1), derived status (§5), carryover with exact and uncertain rollback weights (§6, ROLLBACK_SPEC §5.3–5.4), movement memory (§6.1), weight input per O11 and Q-H. No UI. | 3.1 | Unit tests for status, `lastWeight`, `lastExercise` (ties, deletions, corrections, backfills, rollback ranking, blank weights); RR3b, RR3e and the one weight order (ROLLBACK_SPEC §5.4); imported weights outside the input limits kept and usable; duplicate-safety tests (retries, reloads, rapid taps). |
| **3.4 App shell and Week** (built, in review) | `tokens.css`, bottom nav (O14), Week from projection + DayRecords + sessions, rollover on boot/visible/midnight, Settings → backup and import. Read-only scheduling. | 3.2, 3.3 | UX-01, UX-13 (Week part), UX-28 (Week); E2E: miss shows missed and today repeats the workout; rollover after a mocked multi-day gap. **Mandatory gates G1 (settle the schedule before past-dated logging) and G2 (never prune recoverable drafts), TECHNICAL_ARCHITECTURE §18 (PR #9 review).** |
| **3.5 Day logging** | Day screen: slot cards, alternatives, stepper, ✓ commit, drafts, auto-complete, bonus, Finish, per-set weights only, form check, Correct / Add another. | 3.4, **with gates G1 and G2 enforced** | UX-02 – UX-12, UX-15, UX-27; offline reload; failed-save injection; a phone session on the preview with synthetic data. |
| **3.6 Week scheduling actions** | Assign/replace, Move, Swap, Clear, Skip, Shift with preview, Revert / undo move. | 3.2, 3.4 | E2E for each action plus reload; the 28-day no-cascade check in the browser against the engine's own output; the Q-A confirmation text; a stale preview from a second tab. **Mandatory gate G3 first (TECHNICAL_ARCHITECTURE §18): schedule actions read the clock after their last read, tested with midnight passing during those reads.** |
| **3.7 Plan** | Plan landing (active plan, next step, rotation), saved plans, + New, rotation editor (drag + up/down, replace, add workout/rest, remove, staged Save with preview), activation (starting step, today/tomorrow), delete/restore inactive plan. | 3.2, 3.4 | UX-16 – UX-18; activation-tomorrow previews correctly, survives a reload and applies **on** its date (E8); edit preview equals saved result; O22 plan delete → restore leaves history and sessions unchanged (PR #5 review item). |
| **3.8 Library: routines** | Routine list, routine editor (name, color, slot order, required, ordered alternatives, staged Save), slot editor, exercise picker with Create exercise, required-slot and no-duplicate checks, archive/restore routine with plan flags. | 3.1, 3.4 | UX-19, UX-20, UX-14 (rename part); a v2-created routine validates without `v1Id` (PR #5 review item); archive → restore routine leaves history, sessions and schedule unchanged (PR #5 review item, Q-G). |
| **3.9 Library: exercises, and History** | Exercise list and details (rename, form-check URL with clear, where used, last weight with date and provenance, View history); History Workouts (by month, snapshot detail, Edit entries); History Exercises and weight log, with rollback observations shown dated and marked, separate from undated migration values; review of "date unknown" weights (Q-R3). | 3.3, 3.5 | UX-21, UX-23 – UX-26; a weight logged during rollback shows as a dated, marked observation (PR #5 review item). |
| **3.10 Rollback build and roll-forward** | v1.6 on a `rollback/v1.6` branch (fence, journal, transfer, handoff worker, update banner, pending saves on hide); v2 import of the journal and unexplained changes; the v1.5 census for cutover. | 3.1, 3.3 | RR1a–RR4e, **including the mandatory journal gate RR4e (PR #7 review): no journal is written, imported or trusted until `checkJournal` checks every type's own fields**; the ROLLBACK_SPEC §8 failures by fault injection; the scripted rehearsal H1–H16 on Chromium and WebKit; v1 regression suite (53) against v1.6. |
| **3.11 Cutover release** | v2 at `/`, `/sw.js` at root with `no-store`, first-launch migration, v1 files removed from the production build. | All above; owner authorization | Phase 3 acceptance list; rehearsal H1–H13 on the phone against a branch deploy (needs the owner to enable one); one real gym session on a preview with a *copy* of real data (on device only); production verification as in Phase 2. **Needs explicit owner authorization naming the commit.** |

Slices 3.2 and 3.3 can be reviewed in parallel. 3.6–3.9 can go in any order after their dependencies. 3.10 can start once 3.1 and 3.3 merge, so the rollback build is ready well before cutover.

## Phase 4: Cloud sync and backup
**Scope.**
- Supabase project, the `records` table, Row Level Security and the trigger (needs approval to provision).
- Email + password or email-code sign-in.
- Outbox, push/pull, last-write-wins (§7.1).
- Sync status in Settings.
- Restore from cloud.
- A separate project or test account for previews.

**Dependencies.** Phase 3 and O10.

**Acceptance.**
- With airplane mode on, logging works and syncs when back online.
- A fresh install plus sign-in restores everything.
- Edits on two devices to different entries both survive.
- A paused or unreachable backend never blocks local use and shows a visible status.
- No preview build can write to the production project.

**Verification.**
- Unit tests for last-write-wins merge and the outbox.
- E2E against a local or test Supabase.
- Phone: restore onto a second browser/device.

## Phase 5: Library, history and routine management
**Scope.**
- Exercise library CRUD with archive (never delete when history exists), per design checkpoint 2: archive flags affected routines first, never leaves a required slot without an alternative, and can be restored; "Show archived". (UX-22)
- Routine editor using slots, required flags and alternatives from the library. Fixes P3 by construction. *(The editor itself ships in Phase 3, R6.)*
- ~~Exercise detail with dated history~~: moved into Phase 3 by the owner (2026-12-21).
- Form-check URLs: fill in the 32 missing links and the 3 unused ones (P5), if the owner wants them.

**Acceptance.**
- Renaming or archiving an exercise keeps its history and carryover.
- Deleting a routine leaves past sessions intact and readable.

**Verification.** Unit and E2E tests for rename, archive and delete against existing history.

## Phase 6: Visual redesign
**Scope.** Visual polish for whatever Phase 3 shipped in a provisional style, brand assets (icons, logo), and motion. Week and Day styling moved to Phase 3 (L28, L35). No changes to data or logic.

**Acceptance.** The full E2E suite passes unchanged.

---

## Every phase
- The pull request includes: a short description of what changed and why, test results, and anything not verified.
- GPT reviews the diff and this doc's acceptance list before merge.
- Owner tests on the phone using the deploy preview.
- For any change touching `db/`, `model/`, `migrate/` or `sync/`, the migration fixture test and the backup round-trip test must pass.
- Product decisions made during a phase are recorded in PRODUCT_DECISIONS.md.
