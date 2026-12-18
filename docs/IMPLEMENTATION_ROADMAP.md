# LiftBuddy: Implementation roadmap

This proposal changes GPT's ordering. The reasons are in "Changes to the proposed ordering" below.
Every phase ships as a pull request with a Netlify deploy preview, gets independent review from GPT, and is only merged after the owner tests it on the phone (O15).

## Changes to the proposed ordering

1. **A Phase 1.5 stabilization hotfix goes first (O13).** The rebuild runs for weeks while real data sits in the D2 overwrite bug, with no backup. A small patch to the current single file protects it now and produces the real-data export the migration is tested against.
2. **Phases 3A and 3B merge into one cutover milestone.** v2 can't replace v1 until it answers *both* "what today" and "what weight last time". Shipping scheduling without logging means running two apps side by side.
3. **Cloud sync moves after cutover, not into Phase 2.** Sync depends on the record shapes, which the scheduling and logging work will still adjust. Phase 2 bakes in sync-ready fields (`id`, `updatedAt`, `deleted`), so sync is additive later. Until then, local durability fixes plus Download backup cover the risk.
4. **Mobile layout is not deferred to the redesign.** The current UI doesn't fit a phone (D1). The new screens are built mobile-first in Phase 3, and Phase 6 only changes the skin.
5. **Phase 3C (library and history management) comes after sync.** By then history is safe off-device before features that edit and archive it land.

## Phase overview

| Phase | Name | Ships to prod? | Depends on |
|---|---|---|---|
| 1.5 | Stabilize current app | Yes (v1 patch) | — |
| 2 | Foundation and data durability | No (previews only) | 1.5 (fixture) |
| 3 | MVP: plan, day view, logging → **cutover** | **Yes** (v2 replaces v1) | 2 |
| 4 | Cloud sync and backup | Yes | 3, O10 |
| 5 | Library, history and routine management | Yes | 4 |
| 6 | Visual redesign | Yes | 5 |

Release verification runs in every phase (see "Every phase" at the end). There's no separate release phase at the end.

---

## Phase 1.5: Stabilize current app
**Scope.** All changes are to the current `index.html`:
- Stop the overwrite on a read failure (D2): only seed when the key is actually missing; on a real error, show a banner and don't write.
- Fix the Cycles crash after a routine is deleted (D4).
- Add a **Download backup** button that dumps every `liftbuddy:*` key as JSON.
- Request `navigator.storage.persist()`.

Optional, if the owner wants it usable on the phone in the meantime: a minimal header fix at 390px (D1).

**Not in scope:** the service worker, the data model, or any refactoring.

**Acceptance.**
- A corrupted record is no longer overwritten. The Phase 0 probe case is inverted and passes.
- The Cycles tab renders after a routine is deleted.
- The backup file contains every key.

**Verification.** Rerun the Phase 0 probe. Test on the phone via the deploy preview. The owner downloads a real backup, which becomes the O16 fixture.

## Phase 2: Foundation and data durability
**Scope.**
- Repo layout per architecture §2.2.
- `db.js` with typed errors.
- The data model (§3) with validators.
- Migration v1→v2 with snapshot, validation, single-transaction commit and an untouched v1 database (§9).
- Safe mode, error boundary, flush-on-hide (§8).
- Backup export/import for v2.
- Real `sw.js` with stamped version and update prompt (§10), plus `_headers`, the manifest icon split and safe-area meta.
- Test harness: `node --test` and Playwright (needs approval to add the dev dependency), and CI.
- Netlify: build command `node scripts/stamp-sw.js`, deploy previews on.

A minimal shell is enough: a debug screen listing the migrated data, so migration can be checked on the phone.

**Dependencies.** The 1.5 fixture, plus answers to O4, O8, O9 and O16.

**Acceptance.**
- The real-data fixture migrates with every count check passing.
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
- Day view: slot alternative switching (O6), prefilled last weight (§6), ±stepper, ✓ saves immediately, optional per-set logging (O5, O12), Finish workout, reopen.
- Plan screen: sequence editor, anchor, Shift plan from here, move/swap (O1–O3).
- History list (read-only plus reopen).
- Settings: backup.

Then the **cutover release**: v2 at `/`, migrating automatically on first launch.

**Dependencies.** Phase 2, plus answers to O1, O2, O3, O5, O6, O11, O12, O14 and O17.

**Acceptance.**
- Opening the app shows today's planned workout within one tap.
- Every exercise shows its last weight.
- Completing an exercise takes one tap when the weight is unchanged, two to three taps when it changes by 5 lb.
- Auto-complete when all required slots are done.
- A missed workout stays visible and the plan doesn't advance.
- Moving one day changes no other day.
- Shift only moves sequence-generated days.
- Editing a past session updates carryover correctly.

**Verification.**
- Unit tests for `schedule`, `session` and `carryover`: table-driven tests covering misses, moves, shifts, sequence edits, backfills and corrections.
- E2E for the full logging loop on Chromium and WebKit.
- Phone: one real gym session on the preview build, using a *copy* of real data (preview origin = separate storage), before the cutover merge.
- The rollback path is tested once: redeploy v1 on a preview and confirm it opens the old data.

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
- Exercise library CRUD with archive (never delete when history exists).
- Routine editor using slots, required flags and alternatives from the library. Fixes P3 by construction.
- Exercise detail with dated history.
- Form-check URLs: fill in the 32 missing links and the 3 unused ones (P5), if the owner wants them.

**Acceptance.**
- Renaming or archiving an exercise keeps its history and carryover.
- Deleting a routine leaves past sessions intact and readable.

**Verification.** Unit and E2E tests for rename, archive and delete against existing history.

## Phase 6: Visual redesign
**Scope.** Branding, type, color, motion and icons. No changes to data or logic.

**Acceptance.** The full E2E suite passes unchanged.

---

## Every phase
- The pull request includes: a short description of what changed and why, test results, and anything not verified.
- GPT reviews the diff and this doc's acceptance list before merge.
- Owner tests on the phone using the deploy preview.
- For any change touching `db/`, `model/`, `migrate/` or `sync/`, the migration fixture test and the backup round-trip test must pass.
- Product decisions made during a phase are recorded in PRODUCT_DECISIONS.md.
