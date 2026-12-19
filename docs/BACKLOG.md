# LiftBuddy: Backlog

This is the living list: one line per item, grouped by phase. "Ref" points back to its source: P# is from the original handoff, D# from PHASE0_DISCOVERY, L#/O# from PRODUCT_DECISIONS, § from TECHNICAL_ARCHITECTURE. Mark an item done in the pull request that ships it, and add new items as they come up.

## Phase 1.5: Stabilize current app (implemented on `claude/modest-cori-hnkr86`, awaiting review)
| Item | Ref | Status |
|---|---|---|
| Don't write defaults over data after a read/parse failure; show a banner | D2 | done |
| Cycles tab crashes when a cycle references a deleted routine | D4 | done |
| Download backup button (every stored record, raw, including malformed) | D3, O13 | done |
| Request `navigator.storage.persist()` | D3 | done |
| Header fits at phone widths (320–430px) | D1 | done |
| Owner acceptance on Android Chrome (Deploy Preview #2): header, persistence, backup, cycles | — | passed 4/4 (2026-12-18) |
| Workouts grid still 3 columns on phones; cycle editor 7-column grid cramped | D1 | open, moved to Phase 3 mobile screens |
| Cycle card day pills (Day 7 seen) partly clipped at mobile width | D1 | open, moved to Phase 3 mobile screens; found in owner testing |

## Phase 2: Foundation
| Item | Ref |
|---|---|
| Module layout, `html` escaping tag, store and router | §2, P7 |
| `db.js`: separate errors for not-found and failure; new `liftbuddy-v2` database | §8, §9 |
| Data model with stable UUIDs and `updatedAt`/`deleted` | §3 |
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
| Manifest: separate `any`/`maskable` icons; `viewport-fit=cover` + safe-area padding | D8, D9 |
| `node --test` + Playwright + GitHub Actions CI | §12 |
| Netlify: build command, deploy previews | O15 |
| Remove dead code (day-detail modal, calendar-grid CSS, drag handle) as screens are replaced | P6 |

## Phase 3: MVP and cutover
| Item | Ref |
|---|---|
| Bottom navigation | O14 |
| Week screen with planned/missed/partial/complete states | L4, §11 |
| Mobile layout for every screen: no clipped pills or labels (cycle-card Day 7 pill clipping, from Phase 1.5 owner testing), no cramped multi-column grids | D1 |
| Day view: slots, alternative switch, prefilled weight, ±stepper, ✓ immediate save | L17–L20, O6, O11 |
| Optional per-set logging | L19, O5, O12 |
| Auto-complete + Finish workout + reopen | L21, L22, §5 |
| Progression (pointer) + projection + day rollover with frozen DayRecords | §4, R1, R4 |
| Plan screen: sequence editor, move/swap, Shift plan from here | L6–L9, O1–O3 |
| Missed-day actions (Do today / Shift / Skip) | O2 |
| History list (read and reopen) | L23 |
| Routine editor on the new model (slots, alternatives, required) + form-check URL editing: v1 parity before cutover | R6 |
| v1.6 rollback build (reads v2 latest weights into v1 keys) + roll-forward delta import | R7, §9.2 |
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
| Exercise library CRUD with archive | L14, L16 |
| Full library-driven routine management (archive, reuse across routines); basic editor ships in Phase 3 (R6) | P3, L12, L13 |
| Exercise detail with dated history | L15, L23 |
| Map the 32 missing form-check links and 3 unused links | P5 |

## Phase 6: Visual redesign
| Item | Ref |
|---|---|
| Branding, type, color, motion | L27 |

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
