# LiftBuddy: Technical architecture

This is a proposal for GPT's architectural review. Nothing here is built yet.
It reconciles PRODUCT_DECISIONS.md (L# locked, O# open) with PHASE0_DISCOVERY.md (D# findings).

The guiding constraint is a personal app with one user, one phone (maybe two devices), and a few hundred kilobytes of data per year. Anything that needs a server we run, a build toolchain we maintain, or a sync engine written from scratch has to justify itself.

---

## 1. Summary of recommendations

| Area | Recommendation |
|---|---|
| UI stack | **Modular vanilla JS** using native ES modules. No framework and no bundler. |
| Local storage | **IndexedDB**, in a **new database** (`liftbuddy-v2`). The old `liftbuddy-db` is kept read-only for rollback. |
| Data model | Stable UUIDs. The exercise library is separate from routines. Sessions store snapshots, so history survives template edits. |
| Scheduling | Plan is **computed**, not stored: sequence anchors + per-date overrides → planned workout for any date. Pure function, unit-tested. |
| Session state | **Derived** from the session's exercise entries, plus one optional `finishedAt`. No stored status field that can drift. |
| Cloud | **Supabase** (Postgres + Auth). One generic `records` table. Small local-first push/pull sync with last-write-wins per record. Added *after* the local model is stable. |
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

---

## 3. Data model

Every record has `{ id, updatedAt, deleted }`. `id` is a UUID that never changes. `updatedAt` is a client timestamp in milliseconds. `deleted` is a soft-delete flag. Records are never hard-deleted. This shape is what makes Phase 4 sync an add-on rather than a rewrite.

```
Exercise   { id, name, formCheckUrl?, archived, ...base }
Routine    { id, name, colorId, slots: Slot[], archived, ...base }
Slot       { id, num, label, note, required, exerciseIds: string[], targetSets?, targetReps? }
Sequence   { id, name, steps: (routineId | 'rest')[], ...base }
Anchor     { id, fromDate, sequenceId, stepIndex, ...base }      // sequence segment starts
Override   { id, date, value: routineId | 'rest' | 'none', pinned: true, ...base }
Session    { id, date, routineId, routineSnapshot: {name, colorId, slots:[{id,num,label,required}]},
             finishedAt?, ...base }
Entry      { id, sessionId, slotId, exerciseId, exerciseName,  // name snapshot
             weight?: number, sets?: [{weight?, reps?}], completedAt?, ...base }
Meta       { schemaVersion, migratedFrom?, lastBackupAt?, syncCursor? }
```

Decisions this encodes:
- **History survives template edits (L16):** sessions snapshot the routine's name and slots, and entries snapshot the exercise name. Renaming or deleting a routine or exercise doesn't touch history. Archived (not deleted) library items still resolve.
- **History follows the exercise (L15):** entries reference `exerciseId`, not `routineId:name` as today.
- **Weights are numbers.** Today they are strings, and they get parsed at migration.
- **Entries are their own records, not an array inside the session.** That gives an immediate per-exercise save (L20), small writes, and per-entry conflict resolution in sync.

IndexedDB layout: one object store per record type. Indexes: `entries.by_exercise`, `entries.by_session`, `sessions.by_date`, `overrides.by_date`. All of the data fits in memory, so the app loads everything at boot and the indexes are only used for targeted reads.

---

## 4. Scheduling semantics

### 4.1 Planned workout for a date (pure function)

```
planned(date) =
  override for date?          → its value (routine / rest / none)
  else latest anchor ≤ date   → sequence.steps[(anchor.stepIndex + daysBetween(anchor.fromDate, date)) mod steps.length]
  else                        → none
```

The future isn't stored, so there's nothing to "generate", keep in sync or extend over time.

- **Move/swap (L7):** writes overrides on the source and target dates only. Nothing else changes.
- **Shift plan from here (L8, O2/O3):** inserts an anchor at `date + 1` with the step that `date` had, and writes a `none`/missed marker for `date`. Sequence days from then on shift by one day. Pinned overrides stay on their dates.
- **Sequence edits:** a new anchor from today. Past days keep their earlier mapping.
- **Missed (L9):** a missed day is derived, never stored. It's a date before today with a planned workout and no session. The sequence never advances on its own: it's driven by calendar days from anchors, and a miss only changes the projection if the owner chooses Shift.

This assumes O1 is answered "one step per calendar day". If the owner picks "workouts only on training days", only `daysBetween` changes (count training days instead), and the rest of the model stays the same.

### 4.2 Old data mapping
- Current cycle (Days 1–7) → a 7-step `Sequence` (null slots become `rest` or `none`, owner preview), plus an `Anchor` on the current week's Monday at step 0. The week view looks exactly as it does today.
- Current `liftbuddy:week:*` manual assignments → `Override`s on those dates.
- Cycle Mode off → no anchor. Overrides only, which also matches today's view.

---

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
- **Changing the workout on a date that already has a session:** the session keeps its snapshot. The new plan shows beside it and the session isn't destroyed. That edge case gets an E2E test.

## 6. Weight carryover

```
lastWeight(exerciseId) = weight of the most recent completed Entry for that exercise
                         ordered by session.date, then completedAt; excluding deleted
```

- It's computed on read, not stored as a "last session" value. So **correcting** a past session updates carryover automatically when that session is the latest, and has no effect when it isn't. Backfilling an older date never overrides a newer value.
- **Per-set entries:** use the top set (O5) for carryover. The day view shows the full previous line, for example "Last: 135 · 145 · 145".
- **Imported old values (O9)** are entries in a synthetic "Imported" session dated at migration time, so they act as the floor until real history exists.
- A blank weight (bodyweight, O11) still counts as completed but never overwrites a numeric carryover.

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

### 7.1 Sync design (Phase 4)

- **Server:** one table, `records(id uuid pk, user_id, kind text, data jsonb, client_updated_at bigint, deleted bool, server_updated_at timestamptz default now())`. Row Level Security: `user_id = auth.uid()`. A trigger bumps `server_updated_at` on every write. There are no per-type server schemas to migrate.
- **Push:** records changed since the last push (tracked in an `outbox` store) are upserted in batches.
- **Pull:** select `server_updated_at > cursor`. Each record is applied if `remote.client_updated_at > local.updatedAt`.
- **Conflicts:** last write wins *per record*. Entries are separate records, so two devices editing different exercises never collide. Clock skew between your own devices is accepted and documented.
- **When it runs:** app start, after each save (debounced about 2 s), on `visibilitychange→hidden`, and on `online`. There is no background sync (iOS doesn't support it).
- **Recovery:** on a new phone or after a reinstall, sign in and do a full pull. "Restore from cloud" covers local corruption. **Download backup / Import backup** (JSON) always stays available as the vendor-independent path.
- **Preview deploys** have to point at a separate Supabase project or a test account, never the real data (see O16 and the roadmap).

---

## 8. Durability rules (fixes D2, D3, D5, D6)

1. `db.get` returns `undefined` for a missing key and **throws** only for real errors. "Not found" and "failed" are never treated the same.
2. **Seeding only happens** when `meta` is absent **and** the old v1 database is absent or empty. Any read error puts the app in **safe mode**: a read-only banner, no writes, and a "Download raw backup" action.
3. Every record is validated on load (`validate.js`). An invalid record is quarantined (copied to a `quarantine` store and skipped) and never overwritten.
4. Saves are immediate per entry (L20). Any remaining debounced write is flushed on `visibilitychange→hidden` and `pagehide`.
5. `navigator.storage.persist()` is requested on first run.
6. User-cleared values (form-check URLs) are stored as explicit empty values, never re-seeded (D5).
7. Global `error` / `unhandledrejection` handlers show a visible error card instead of a blank page.

## 9. Migrating existing data, validation and rollback

1. On first boot of v2: if `liftbuddy-v2` has no `meta` and `liftbuddy-db` has data, **read the old database (read-only)**.
2. **Snapshot:** write the raw v1 key-value dump into `liftbuddy-v2.backups` and offer a download.
3. **Transform** (a pure function, unit-tested against the O16 fixture plus synthetic edge cases): build the exercise library (merged by name plus the O8 alias list), routines with slots (groups → slots, ungrouped exercises → their own slot, O4 required flags), cycles → sequences and anchors, weeks → overrides, weights and last-session values → imported entries, form checks → `exercise.formCheckUrl`.
4. **Validate before committing:** count checks (routines, exercises per routine, every old weight value accounted for, every assigned date accounted for). Any mismatch aborts without writing and shows the report.
5. **Commit** everything in a single IndexedDB transaction, then set `meta.schemaVersion = 2`.
6. **Rollback:** the old `liftbuddy-db` is never modified, and **we deliberately don't bump its version.** A version bump would make the old build's `indexedDB.open('liftbuddy-db', 1)` fail with a VersionError. Redeploying the old `index.html` therefore brings the old app back with its data as of cutover. Anything logged in v2 after cutover isn't visible there. That's acceptable, and the backup file covers it.
7. Later schema changes: `meta.schemaVersion` plus an ordered list of small migration functions, each with a unit test.

## 10. Service worker and updates

- `sw.js` precaches the app shell (HTML, CSS, JS modules, icons, manifest). `scripts/stamp-sw.js` runs as Netlify's build command and writes `VERSION = <commit SHA>` and the file list into it. There's no manual version bumping and no forgotten files.
- Strategy: the app shell is cache-first; Google Fonts use a runtime cache (stale-while-revalidate). Supabase calls bypass the service worker.
- Updates: the new service worker installs in the background, and the app shows "Update ready: reload". It **never** calls `skipWaiting()` on its own, so code never changes in the middle of a session. Tapping the prompt sends `SKIP_WAITING` and reloads.
- `_headers`: `Cache-Control: no-store` on `/sw.js`. Netlify's default `max-age=0, must-revalidate` is fine for everything else.
- Registration: `register('/sw.js')`. No `?v=` query is needed once the version is stamped into the file itself.
- Manifest: split the 512 icon into separate `any` and `maskable` entries. Add `viewport-fit=cover` and safe-area padding (D8).

## 11. Mobile navigation and screens (L1, L4, L5, O14)

Bottom nav: **Week · Plan · Library · History**. The gear on the Week header opens Settings (account, sync status, backup/import, about/version).

| Screen | Purpose |
|---|---|
| **Week** (landing) | 7 rows showing planned / in-progress / complete / missed states. Swipe or arrows change the week. "Today" is highlighted. Tap a day to open Day. |
| **Day** | Answers both core questions. Slots in order. Each slot shows the selected alternative (tap to switch), last weight prefilled, a ±5 stepper, tap the number to type, and ✓ to complete (saves immediately). Expand for per-set logging. "Finish workout". Move/swap/shift actions live in a day menu. |
| **Plan** | Edit sequences and the active anchor. Shift plan. Lists upcoming overrides. |
| **Library** | Routines (slots, alternatives, required flags, target sets×reps) and Exercises (name, form-check URL, archive). |
| **History** | Sessions by date (no charts). Tap to open and correct. Exercise detail lists that exercise's dated entries. |
| **Settings** | Account and sync, backup/import, safe-mode tools, app version. |

Styling: reuse the current colors and fonts with mobile-first layout rules. The visual redesign (deferred) only changes the skin.

## 12. Testing and release verification

- **Unit (`node --test`, no install):** `schedule`, `session` (status derivation), `carryover`, `validate`, `migrate/v1-to-v2` (real-data fixture plus edge cases: renamed exercises, deleted routines referenced by cycles, corrupt values, empty database), and `html` escaping.
- **E2E (Playwright, 390×844, Chromium + WebKit):** first run; migration from a seeded v1 database; log a workout → reload → persists; auto-complete; reopen and correct; move/shift; offline reload; service worker update prompt; a read failure leads to safe mode with no write.
- **Data-integrity gate on every PR touching `db/`, `model/` or `migrate/`:** the migration fixture test must pass, and a round-trip test runs export → import → export and checks the files are identical.
- **CI:** one GitHub Actions workflow on every pull request runs unit tests plus Playwright. This uses the free Actions minutes and adds no services.
- **Release checklist (phone, on the deploy preview):** install to home screen; offline launch; log one exercise; reload; update prompt; check backup download. About 5 minutes per release.

Playwright is the only dev dependency (`devDependencies`, never shipped). It needs approval at Phase 2 because installing dependencies wasn't authorized for this planning phase.
