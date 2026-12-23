# LiftBuddy: Backlog

This is the living list: one line per item, grouped by phase. "Ref" points back to its source: P# is from the original handoff, D# from PHASE0_DISCOVERY, L#/O# from PRODUCT_DECISIONS, § from TECHNICAL_ARCHITECTURE. Mark an item done in the pull request that ships it, and add new items as they come up.

## Phase 1.5: Stabilize current app (shipped 2026-12-19, PR #2, v1.5.0)
| Item | Ref | Status |
|---|---|---|
| Don't write defaults over data after a read/parse failure; show a banner | D2 | done |
| Cycles tab crashes when a cycle references a deleted routine | D4 | done |
| Download backup button (every stored record, raw, including malformed) | D3, O13 | done |
| Request `navigator.storage.persist()` | D3 | done |
| Header fits at phone widths (320–430px) | D1 | done |
| Owner acceptance on Android Chrome (Deploy Preview #2): header, persistence, backup, cycles | — | passed 4/4 (2026-12-18) |
| Visible feedback when a save fails or is refused (GPT round 3) | L33 | done |
| Owner final phone verification on the final preview (adds the cycle editor's "Deleted" label) | — | passed 5/5 (2026-12-19) |
| Merge and production verification | — | done: `4b1aa0c`; production byte-identical to `main`; 53/53 against production |
| Workouts grid still 3 columns on phones; cycle editor 7-column grid cramped | D1 | open, moved to Phase 3 mobile screens |
| Cycle card day pills (Day 7 seen) partly clipped at mobile width | D1 | open, moved to Phase 3 mobile screens; found in owner testing |

## Phase 2: Foundation (shipped 2026-12-21, PR #4)
| Item | Ref |
|---|---|
| Module layout, `html` escaping tag, store and router | §2, P7 |
| `db.js`: separate errors for not-found and failure; new `liftbuddy-v2` database | §8, §9 |
| Data model with stable UUIDs and `updatedAt`/`deleted` | §3 |
| Stable `Slot.id` assigned at migration and kept through edits | §3, §14, O6 |
| Device-local `SessionDraft` store (not synced) | §3, O19 |
| Session + Entry + draft-slot removal in one transaction; the UI reports completion only after commit | §5.1, L33 |
| UUID IDs: UUIDv5 sessions (date + routine), UUIDv4-per-action entries via `pendingEntryId`; no overwrite on correction; session snapshot includes each slot's alternatives | §3, §5.1 |
| `ImportedWeight` with provenance, `origin`, `observedAt`, `selectedForCarryover`; owner picks in the preview | §3, §6, O9 |
| Validators, quarantine and safe mode | §8 |
| Migration v1→v2: snapshot, transform, count validation, single transaction, v1 left untouched | §9 |
| Undated v1 weights → `ImportedWeight` fallback records (not sessions) | R3 |
| "Import v1 backup" into a scratch store (preview testing) + local `scripts/verify-migration.js` | R5, O16 |
| Synthetic/sanitized migration fixtures (no real data in git) | O16 |
| Migration preview: merged exercises (O8), imported weights (O9), required flags (O4) | O4, O8, O9 |
| Flush pending saves on hide/pagehide | D6 |
| Global error boundary (no blank page) | D9 |
| Backup export/import + round-trip test | §8, §12 |
| `sw.js` with stamped version, update prompt, `_headers` | P2, §10 |
| Manifest: separate `any`/`maskable` icons; `viewport-fit=cover` + safe-area padding (v2 manifest has `any` only; **a maskable icon needs a new asset with a safe zone**) | D8, D9 |
| `node --test` + Playwright + GitHub Actions CI | §12 |
| Netlify: build command, deploy previews | O15 |
| Remove dead code (day-detail modal, calendar-grid CSS, drag handle) as screens are replaced | P6 |

## Phase 3: MVP and cutover
| Item | Ref |
|---|---|
| **Phase 3 gates specified and approved (2026-12-22):** `docs/SCHEDULING_SPEC.md` and `docs/ROLLBACK_SPEC.md`; implementation order in IMPLEMENTATION_ROADMAP (slices 3.1–3.11). Slice 3.1 authorized; later slices and cutover each need their own authorization | §4.6, §9.2, §17 |
| ~~Owner approval of both specs (makes Q-A–Q-H, Q-R1–Q-R3 and O7 final)~~ done 2026-12-22 | PRODUCT_DECISIONS |
| **In review (slice 3.1):** Schema 3 and its preflighted, atomic upgrade, accepting no `SeqState`, `none` steps and unmatched weights (slice 3.1; PR #6 review S3, S4) | SCHEDULING_SPEC §2, §10; ROLLBACK_SPEC §6 |
| Write fence between builds: active build confirmed by the origin, Web Locks, pending saves flushed, v1.5 census at cutover (slices 3.1, 3.10; PR #6 review R1) | ROLLBACK_SPEC §2 |
| Cutover checklist: the owner closes every LiftBuddy window first; the v1.5 limitation is stated (slice 3.11) | ROLLBACK_SPEC §2.3 |
| Named regressions RS1–RS4 and RR1–RR4, before the randomized generator (PR #6 review) | SCHEDULING_SPEC §12, ROLLBACK_SPEC §12 |
| Stale schedule previews can't commit; the Replace confirmation says the step is used up (PR #6 review S3, Q-A) | SCHEDULING_SPEC §6.0, §6.1 |
| Review of "date unknown" weights in exercise details (Q-R3) | ROLLBACK_SPEC §5.3 |
| **In review (slice 3.1):** `inspectV2` validates the actual meta record (not just that one exists), and a v1 database with no `kv` store is classified as inconsistent, not absent (PR #4 review round 2, non-blocking) | §8 |
| **In review (slice 3.1):** Full validation of sessions and entries (snapshot slots, entry slot references, set lists), replacing the Phase 2 rule that refuses any in a v2 backup | §3, §8 |
| ~~**Design checkpoint: Plan, routine editor, History**~~ delivered 2026-12-21 (`docs/design/DESIGN_CHECKPOINT_2.md`) | O21, L36–L41 |
| `tokens.css` from the guide's proposed tokens, normalized for contrast | L35, O20 |
| Bottom navigation: Week · Plan · Library · History, gear → Settings | O14 |
| Week screen: compact day cards, category accents, states from saved records, assign/move/swap/clear without a routine editor | L4, L29, §11 |
| Mobile layout for every screen: no clipped pills or labels (cycle-card Day 7 pill clipping, from Phase 1.5 owner testing), no cramped multi-column grids | D1 |
| Day view: one card per slot, stable columns, slot label always visible | L30 |
| Movement memory: preselect the last *completed* exercise per slot; drafts resume | O6, §6.1 |
| Expandable alternative selector, each alternative with its own last weight; none for one-option slots | L31 |
| Always-visible − / value / + stepper, direct entry, previous weight shown separately, honest empty state | L32, O11 |
| ✓ immediate save; navy completed card with right-side green check, in place; explicit edit/reopen | L20, L33 |
| Bonus/optional slots loggable after auto-complete; never over 100% | L34, O4 |
| Correct vs Add another exercise on a completed slot | O18 |
| Form check and per-set detail as on-demand secondary details | L30, L19 |
| UX-01–UX-15 acceptance suite (synthetic fixtures) | design guide §8 |
| Optional per-set logging, **weights only**; no reps or target sets in any screen (legacy values kept in data and backups) | L19, O5, O12, O17 |
| Auto-complete + small secondary Finish workout + reopen; no second session after auto-complete | L21, L22, L34, §5 |
| Progression (pointer + `consumedAhead`) + projection + day rollover with frozen DayRecords | §4, §4.6, R1, R4 |
| Schedule tests: Move/Swap/Clear never change other dates' projections (28-day window) | §4.6, L7 |
| Plan screen per checkpoint 2: active plan + real next step, numbered rotation, saved plans, rotation editor (drag + up/down fallback, replace, add, rest, remove, staged Save), routine picker, activation with starting position | L38, O1–O3, §16 |
| Move/swap, Shift plan from here | L6–L9, O1–O3 |
| Missed-day handling: nothing automatic; Move, Shift and Skip available; the pending workout projects onto the next free day ("Do it today" needs no separate action) | O2, SCHEDULING_SPEC §6.8 |
| History, Workouts per checkpoint 2: sessions by month, honest statuses, session detail from snapshot, Edit entries (Correct / Add another) | L23, L41, O18 |
| Library per checkpoint 2: routine list, routine editor (name, color, slots, required, ordered alternatives, staged Save), movement slot editor, exercise picker with Create exercise; exercise list + details (rename, form-check URL with clear, where used, last weight, View history): v1 parity before cutover | R6, L39, L40 |
| Block Save while a required slot has no available alternative; no duplicate exercise in a slot | L39, §16 |
| Archive routine (restorable) and delete inactive plan (soft delete, undoable); history untouched | R6, O22 |
| History → Exercises tab and weight log: dated observations across routines, opens the session, imported undated values in their own section; View history link from exercise details (UX-26; pulled into Phase 3 by the owner) | L15, L23, L41 |
| Routines created in v2 validate without a legacy `v1Id` (the Phase 2 validator requires it; migrated routines keep theirs) (PR #5 review, non-blocking) | §3, R6 |
| Acceptance tests for archive → restore routine and delete → restore inactive plan, each confirming history and sessions are unchanged (PR #5 review, non-blocking) | O22 |
| Exercise history shows dated weights from a v1.6 rollback roll-forward (`observedAt`) as dated observations, distinct from undated migration weights (PR #5 review, non-blocking) | L15, L41, §9.2 |
| UX-16–UX-21, UX-23–UX-28 acceptance (synthetic fixtures) | checkpoint 2 §6 |
| v1.6 rollback build (transfers v2's latest dated weights into v1 keys; records `liftbuddy:v16-journal`) + roll-forward import | R7, §9.2, ROLLBACK_SPEC |
| Cutover release and rollback rehearsal | §9.2 |

## Phase 4: Cloud sync
| Item | Ref |
|---|---|
| Supabase project, `records` table, Row Level Security, trigger | §7.1 |
| Email + password / email-code sign-in in the installed app | §7 |
| Guarded `push_records` (server rejects stale revs), `(rev, device_id)` ordering | R2, §7.1 |
| Outbox written in the same IndexedDB transaction as the data; ack per rev | R2 |
| Tombstone deletes; per-user gap-free `server_seq` pull cursor | R2 |
| Sync status, Restore from cloud | §7.1 |
| Preview builds isolated from production data | §7.1 |

## Phase 5: Library and history
| Item | Ref |
|---|---|
| Exercise library CRUD with archive per checkpoint 2: flag affected routines, no unusable required slot, restore, Show archived (UX-22) | L14, L16, L40 |
| Full library-driven routine management (archive, reuse across routines); basic editor ships in Phase 3 (R6) | P3, L12, L13 |
| Map the 32 missing form-check links and 3 unused links | P5 |

## Phase 6: Visual redesign
| Item | Ref |
|---|---|
| Polish for whatever Phase 3 shipped in a provisional style; brand assets (logo, icons); motion | L27, L35 |
| Detailed Settings design (Plan, Library and History are designed: checkpoint 2) | L27 |

## Parking lot (not scheduled)
| Item | Ref |
|---|---|
| Add an exercise that isn't in the routine during a session | O7 |
| Technique cues and personal exercise notes | L27 |
| Expanded exercise demonstrations | L27 |
| Analytics and progress charts | L27 |
| Self-host fonts (offline type without the runtime cache) | §10 |
| Switch to Preact+htm if the manual render approach struggles in the Day view | §2.1 |
| Keep-alive for the Supabase free tier, if O10 picks free and pauses become a nuisance | §7 |
