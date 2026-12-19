# LiftBuddy: Phase 0 discovery report

2026-12-18. Discovery only: no application code was changed, nothing was deployed, no dependencies were added.

Evidence tags:
- **[B] behaviorally tested.** Exercised in headless Chromium at 390×844 against the repo's files served locally. The probe script is kept outside the repo (see section 9).
- **[S] source-verified.** Read or grepped in the repo source, not exercised.
- **[U] untested assumption.** Inference only. Needs a device or production check.

---

## 1. Baseline

| Item | Value |
|---|---|
| Repo | `mcroney531-ctrl/liftbuddy` |
| `main` HEAD | `e5fc4a4` (2026-07-19, merge of PR #1 "Update PWA icons") |
| Working branch | `claude/modest-cori-hnkr86`, identical to `main`, clean tree |
| Files | `index.html` (97,530 B, 1,422 lines), `manifest.json`, `icon.png` (180²), `icon-192.png`, `icon-512.png` |
| Netlify config in repo | None: no `netlify.toml`, `_headers` or `_redirects` |
| Tests / CI / tooling | None: no `package.json`, no tests, no workflows |
| Production (`liftbuddyapp.netlify.app`) | **Byte-identical to `e5fc4a4`.** `index.html`, `manifest.json` and all 3 icons were fetched and compared. `/sw.js` and `/_headers` return 404. Served with `cache-control: public,max-age=0,must-revalidate`. [B] Which branch Netlify builds from is still [U], but production = `main` HEAD. |

### History (all uploads went through the GitHub web UI)

1. `4f8ae42` (2026-05-02): first upload, 2,003 lines. Used Claude's sandbox `window.storage` (no persistence off-Claude).
2. `c906155` (2026-06-01): whole-file replacement. The commit message ("Update print statement from 'Hello' to 'Goodbye'") is a GitHub UI default and says nothing about the change. **This is where the IndexedDB storage wrapper arrived.** The CSS was compacted (2,003 → 1,432 lines). The JS function set is identical to the first upload, plus `openDB`. [S]
3. `6b85697` (2026-06-01): removed the runtime-generated SVG/Blob manifest and icon, and linked `manifest.json` and `icon.png`. [S]
4. June 14 to July 19: icon and manifest churn, ending with the polar-bear logo icons (PR #1). [S]

### The handoff doc describes a different file

The handoff (2,057 lines, 105,735 B) matches none of the repo's commits. Its copy has no IndexedDB and has a data-URI manifest, which makes it the pre-`c906155` lineage. It also mentions `viewport-fit=cover` and safe-area CSS. **Neither exists in any repo commit.** [S]

**Owner question:** was safe-area or mobile layout work done in a Claude chat but never uploaded? If so, that copy holds work the repo lacks.

---

## 2. Handoff findings revalidated

| # | Handoff claim | Status now | Evidence |
|---|---|---|---|
| P1 | No persistence on Netlify | **Obsolete.** The IndexedDB wrapper (line 500) persists routines, weeks, weights, last-session values, cycles, settings and form checks across reloads. | [B] |
| P1 fix | Add a localStorage shim | **Do not do this.** It would replace a better store and strand existing IndexedDB data. | [S] |
| P2 | PWA broken | **Partly fixed.** Real `manifest.json`, PNG icons and a 180px touch icon are in place and all return 200. The service worker is still Blob-based and fails (`The URL protocol of the script ('blob:…') is not supported`). Zero registrations, and an offline reload fails. | [B] |
| P3 | Routine editor drops `group` | **Confirmed.** A save with no changes strips 18 → 0 groups in storage, and a reload re-patches them. Renaming a seeded exercise loses its group permanently and orphans its weight under the old name. | [B] |
| P4 | Completion not persisted, no history | **Confirmed.** Weight 135 and Last 135 persist; the checkbox does not. | [B] |
| P5 | 32 of 66 exercises have no form-check link | **Confirmed exactly.** 34 keys, 30 unique URLs. | [S] |
| P6 | Dead code (day-detail modal, `.calendar-grid` CSS, `⠿` handle) | **Confirmed.** `openDayDetail` is never called; the drag handle is unwired. | [S] |
| P7 | No HTML escaping (25 `innerHTML` uses) | **Confirmed.** A routine named `<i>Legs</i>` renders italic. | [B] |
| P8a | Safe-area `.header` rule ordering | **N/A.** No safe-area CSS exists in the repo (see section 1). | [S] |
| P8b | 4 tabs may crowd on narrow phones | **Much worse than predicted.** See D1. | [B] |

---

## 3. New findings, ranked

### D1. The layout is desktop-only and breaks on a phone. [B]
There are zero `@media` queries. At 390px the header is **695px wide**, so the page scrolls sideways on every tab. Cycles, Settings and the week ‹ › arrows sit off-screen. The Workouts grid is a fixed 3 columns, so names truncate to "Bay…" and "SHOUL". The cycle editor uses a fixed 7-column grid. The form-check name column is a fixed 180px. Screenshots: `shots/390-*.png`.

**Owner question:** is this what you see on your phone? Have you been using it on mobile?

### D2. A failed read overwrites real data. [B]
Every load turns *any* failure into "first run": a missing key, a corrupt value, or an IndexedDB error all look the same, because `get` rejects for a missing key.
- **Routines and form checks:** the fallback immediately **writes defaults over the stored record**. Tested: a corrupted routines record was silently replaced with the 5 defaults, and the custom routine was gone.
- **Weights, last session, cycles:** the fallback holds an empty object, and the **next edit overwrites the whole history**. Tested: corrupted weights, then entering one weight, left storage holding exactly 1 entry.
- There are no warnings and no logs.

This is the main durability risk in the current build.

### D3. No backup or export. [S]
All data lives in one browser's IndexedDB on one device. Clearing site data, uninstalling the home-screen app or switching phones loses everything. The code comment at line 496 says it "persists through … reinstalls", which is not true for a PWA uninstall or a site-data clear. [U] It's unclear whether iOS evicts storage after 7 days of non-use for a site opened in Safari (installed home-screen apps are believed exempt). `navigator.storage.persist()` is never requested.

### D4. Deleting a routine that a cycle uses crashes the Cycles tab. [B]
`renderCycles` reads `clr.color` on a null routine, throws `Cannot read properties of null (reading 'color')`, and renders **0 cycle cards**. Week assignments that point at the deleted routine silently show as "Add workout".

### D5. Clearing a default form-check URL doesn't stick. [B]
`loadFormChecks` re-merges `DEFAULT_FORM_CHECKS` for any missing key, so a cleared default comes back on the next load. A user can change a default URL but can't remove it.

### D6. Weights typed in the last 600 ms are lost. [B]
Weight and form-check saves are debounced 600 ms, and nothing flushes them on `visibilitychange` or `pagehide`. Typing a weight and reloading within 150 ms lost it. On a phone, typing then locking the screen or switching apps is the realistic trigger. [U]

### D7. "Clear Day" can't clear a cycle-fed day. [B]
Clear deletes the manual assignment, so the cycle value shows through again. The only override is choosing Rest.

### D8. iOS standalone status bar overlaps content. [U]
The app sets `black-translucent` but has no `viewport-fit=cover` and no `env(safe-area-inset-*)` padding. When launched from the home screen on a notched iPhone, the header likely sits under the status bar.

### D9. Smaller items. [S]
- The weight key is `routineId:exerciseName`. The same lift in Chest and Chest/Tri keeps two separate histories, and renaming orphans history (see P3).
- Unchecking a row leaves the "Last" value it wrote.
- The empty `catch {}` pattern appears ~14 times; failures are invisible.
- There's no top-level error handling in init. One throw during the first render leaves a blank page.
- Google Fonts load from the network, so offline (once the service worker exists) falls back to system fonts.
- The manifest uses a combined `"any maskable"` purpose on the 512 icon. Separate entries are the current recommendation. Cosmetic.
- `uid()` is a 7-character random base36 string. Fine at this scale.

---

## 4. Architecture map [S]

One `index.html`: about 300 lines of CSS (compacted), 170 lines of markup, 930 lines of JS in one `<script>`.

- **State:** 15 module-level `let`s. There's no store and no derived-state layer.
- **Rendering:** `innerHTML` templates plus manual `render*()` calls per tab (`renderCalendar`, `renderRoutines`, `renderCycles`, `renderSettings`, `renderCycleEditorGrid`). Week panels render their body lazily on first expand.
- **Persistence:** `window.storage` is redefined as an IndexedDB key-value wrapper. It uses database `liftbuddy-db` v1 with one object store, `kv`. Values are JSON strings. There's no schema version, no migration framework, no `onblocked` handler, and no multi-tab handling.
- **Init (sequential):** `loadRoutines → seedExercisesIfEmpty → migrateGroupData → loadWeights → loadLastSession → loadFormChecks → loadCycles → loadSettings → loadWeek → renderCalendar`.
- **Modals:** a shared workout picker (`pickerMode`: `calendar` | `cycle-editor`), the routine editor, the cycle editor, the view-all modal, and the dead day-detail modal.

### Storage keys (unchanged from the handoff, verified)

| Key | Shape |
|---|---|
| `liftbuddy:routines` | `[{id, name, colorId, exercises:[{id, name, sets, reps, group:{num,label,note}}]}]` |
| `liftbuddy:cycles` | `[{id, name, days:{'1'..'7': routineId \| 'rest' \| null}}]` |
| `liftbuddy:settings` | `{cycleMode, defaultCycleId}` |
| `liftbuddy:week:<Monday YYYY-MM-DD>` | `{'YYYY-MM-DD': routineId \| 'rest'}` |
| `liftbuddy:weights` / `liftbuddy:lastsession` | `{'routineId:exerciseName': string}` |
| `liftbuddy:formchecks` | `{exerciseName: url}` |

**Real data on your phone lives under these keys in IndexedDB `liftbuddy-db`.** Any Phase 2 storage change needs a migration from this exact layout. [S]

### The product model the code implies [S]
Each routine is a **menu of alternatives grouped into slots** ("Pick one per slot"): Chest has 18 exercises across 6 slots. The checkbox is how you mark which alternative you did and lock its weight. Cycles are a fixed Mon–Sun template, not a rotating N-day program. Sets and reps are stored but shown only on the Workouts cards, not on the session view.

---

## 5. Behavior to protect with regression tests

These were tested with the probe and should become the first automated tests:
1. A first run seeds 5 routines with grouped exercises.
2. Assigning a workout or Rest to a date persists per week, and week navigation loads the right week.
3. Weight entry persists. Checking a box with a weight sets Last, and Last persists.
4. Cycle Mode feeds unassigned days from the default cycle, and a manual pick overrides it.
5. Routine and cycle CRUD (create, edit, delete).
6. A form-check override persists.
7. Existing user data is never overwritten by seeding or migration.

---

## 6. Decisions that need owner input

1. Production is `main`/`e5fc4a4`. **Do you have newer local or Claude-chat copies** that never got uploaded (see section 1)?
2. **Are you using it today, and on what?** D1 suggests it's barely usable on a phone as deployed.
3. **Scheduler or tracker?** Should a check-off create a dated record (sets, reps, weight, date)? That decides the data model before anything else gets built (P4).
4. **The "slot menu" model:** keep it (pick one alternative per slot), or move to fixed workouts?
5. **Cycles:** weekly template (current) or a rotating N-day program?
6. **Device scope:** is one phone enough (IndexedDB plus export/import backup), or do you need sync (backend)?
7. **Shared lift history across routines:** should Chest and Chest/Tri share bench-press history?
8. **Single-file constraint:** keep it, or split into a few vanilla JS modules (GPT's recommendation)? Your upload-by-hand deploy is the cost to weigh, unless you move to git-based pushes.
9. **Form checks:** still wanted? If yes, should the 32 unmapped exercises and the 3 unused links be filled in?

---

## 7. Corrections to the handoff, for the record

- It describes an older file lineage than the repo (see section 1).
- P1 is already fixed, with IndexedDB rather than localStorage.
- The manifest and icons are real files; only the service worker is still broken.
- Safe-area and `viewport-fit` code it lists does not exist in the repo.

---

## 8. Not done / blocked

- **Real-device testing:** iOS Safari, home-screen install, the Android install prompt and safe-area behavior.
- **WebKit engine:** only Chromium was tested.
- **Netlify site settings** (deploy branch, headers): not visible from the repo.

---

## 9. Reproducing the behavioral results

The probe is `discover.js` (Playwright, Chromium, 390×844). It serves the repo with `python3 -m http.server 8765` and drives the UI, then reads IndexedDB directly. It currently lives outside the repo, in the session scratchpad. Whether it becomes the seed of the regression suite is a Phase 2 decision.
