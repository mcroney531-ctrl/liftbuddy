# LiftBuddy: Cutover, rollback and roll-forward specification (Phase 3 gate, TECHNICAL_ARCHITECTURE §9.2)

Status: **proposed, for independent review.** It closes the §9.2 gate once the owner approves it. Implementation is not authorized yet.

It applies to the period between the cutover (v2 at `/`) and Phase 4 sync. Every rule here assumes **one device**: before sync, each device's data is separate.

All test data is synthetic. No real backup is used in CI or committed (O16).

---

## 1. Builds and databases

| Build | Where | Database it owns | Reads |
|---|---|---|---|
| **v1.5** | production today | `liftbuddy-db` v1, store `kv` | its own |
| **v2** | `/` after cutover | `liftbuddy-v2` | `liftbuddy-db`, read-only (migration, roll-forward) |
| **v1.6** | `/` during a rollback | `liftbuddy-db` (same keys as v1.5, plus two new keys) | `liftbuddy-v2`, read-only |

**Storage invariants.** These hold in every direction and every build. Each one is tested.
- **B1.** v2 never writes, deletes or version-bumps `liftbuddy-db`. Phase 2 already enforces this (`db.js`).
- **B2.** v1.6 never writes, deletes or version-bumps `liftbuddy-v2`.
  - It opens it **without** a version and aborts in `onupgradeneeded`, so on a device with no v2 database it doesn't create an empty one.
  - It closes the connection as soon as the read finishes, so it never blocks a later v2 upgrade.
- **B3.** No build deletes the other's database, and no build calls `indexedDB.deleteDatabase`.
- **B4.** Phase 2's protections stay as they are: safe mode on any read failure, recovery copies, validation before commit, single-transaction commits, and `clearIfMatches`.

## 2. New v1 keys written by v1.6

```
liftbuddy:v16-transfers   { format: 1, transfers: Transfer[] }
  Transfer { rollbackId, v2Digest, at, localDate,
             baseline: { [v1Key]: { weights?: string|null, lastsession?: string|null } },  // values before the transfer
             written:  { [v1Key]: { weights?: string,      lastsession?: string } } }      // values it wrote

liftbuddy:v16-weightlog   { format: 1, entries: LogEntry[] }
  LogEntry { id: uuidv4, rollbackId, key: '<v1RoutineId>:<exerciseName>',
             kind: 'weights' | 'lastsession', value: string, at: ms, localDate: 'YYYY-MM-DD' }
```

Both keys live in the same `kv` store as v1's data, so every v1.6 write that touches weights updates them **in the same transaction**. v1's own key formats don't change.

## 3. v1.6 boot: the one-time transfer

It runs before v1's UI loads its state.

1. **Read v2, read-only (B2).** If `liftbuddy-v2` doesn't exist or has no valid `meta`, there's nothing to transfer: continue as v1.5. If reading fails, show v1's own error banner and **skip the transfer**. Never guess.
2. **Compute `v2Digest`.** This is SHA-256 over the sorted `(store, id, updatedAt, deleted)` of every v2 record that affects carryover: `entries`, `sessions`, `importedWeights` and `exercises`. It changes exactly when v2 data that affects carryover changes, whatever the clock says.
3. **Already done?** If `v16-transfers` has a transfer with this `v2Digest`, **stop**. A later v1.6 launch in the same rollback never transfers again (§9.2 gate: once per rollback). v2 can't change while v1.6 is deployed, so the digest stays the same for the whole rollback.
4. **Compute the winners.** For each v2 exercise, `lastWeight` uses the §6 rule: dated entries and rollback observations by recency, else the selected migration value. It's the same pure function as v2's `carryover.js`, inlined into v1.6 and tested against the same fixtures.
5. **Map to v1 keys** through `Exercise.v1Keys` (§6). An exercise with no `v1Keys`, created in v2, can't appear in v1 and is skipped. A v1 key mapped to an exercise with no numeric `lastWeight` is left alone.
6. **Never older (the main guard).** For each v1 key, compare v2's winning item with the newest `v16-weightlog` entry for that key from any earlier rollback. Write only if v2's item is newer by the §6 recency order. **A transfer never replaces a weight entered in v1.6 with an older one**, even if a digest were wrong.
7. **One transaction.** Re-read `v16-transfers` and stop if this digest is now there (another tab did it). Otherwise write:
   - `liftbuddy:weights` and `liftbuddy:lastsession` with the new string values (`String(number)`; decimals kept);
   - a raw copy of the previous `weights` and `lastsession` values into the transfer's `baseline`;
   - the new `Transfer` with a fresh `rollbackId` (UUIDv4).

   If anything fails, the transaction aborts and **nothing changed**. v1.6 then starts with its existing values and shows a visible "Couldn't bring over the latest weights" banner (rule 8 of §8). The next launch retries.
8. Then v1 loads as usual.

**Merged exercises.** Two v1 keys that migration merged into one exercise (Chest and Chest/Tri Bench) both get that exercise's latest weight. That's the shared memory the owner approved (O8), and it's listed in the rollback notes.

## 4. v1.6 logging

- Every save of `weights` (the debounced input save) and of `lastsession` (on ✓) appends a `LogEntry` **in the same transaction** as the value. v1's `writeKey` gains a two-key variant for this.
- **No duplicate noise.** A debounced `weights` save logs only if the value differs from the last logged value for that key and kind.
- **Blank values** (the field cleared) are logged with `value: ''`, and the import ignores them (O11: blank never replaces a numeric weight).
- `rollbackId` is the latest transfer's id. If there was no transfer (v2 absent), it's `null`.
- `at` = `Date.now()`; `localDate` = the device's local date at that moment. The date is stored, never recomputed, so the import doesn't depend on the time zone later.
- A failed log write fails the save. v1.5's visible save-error banner shows, as it does today for any failed write.

## 5. Roll-forward: importing rollback weights into v2

v2 runs this at boot after `inspectV2` reports `migrated` and **before** rollover. It reads `liftbuddy-db` read-only (B1).

1. **Log path (normal).** For each `LogEntry` with a non-blank value:
   - `ImportedWeight.id` = `uuidv5('rollback-log:' + entry.id)`;
   - `origin: 'rollback'`, `sourceKey: entry.key`, `sourceKind: entry.kind`, `raw: entry.value`, `weight` = the parsed number or `null`;
   - `observedAt: entry.at`, `observedDate: entry.localDate`, `logId: entry.id`;
   - `exerciseId` via `v1Keys`, else `null` (kept for provenance, never used for carryover);
   - `selectedForCarryover: false`.

   Records are written with an existence check in **one** transaction. Ids are deterministic, so running the import twice, or after a partial failure, adds nothing (**idempotent**).
2. **Diff path (fallback).** This is for when v1.5 rather than v1.6 was deployed, or a key changed without a log entry. Compare each current v1 value with the newest of: the last transfer's `written` value, the last logged value, or the cutover snapshot (`backups/v1-at-migration`). Changes with no log entry are imported with:
   - `id = uuidv5('rollback-diff:' + rollbackId + ':' + key + ':' + kind + ':' + value)`;
   - `observedAt` = the import time, `observedDate` = today.

   v2 isn't used during a rollback, so that's still later than every v2 entry (architecture §9.2). The report marks these "date approximate".
3. **Carryover.** Rollback observations rank by `(observedDate, observedAt, id)` with dated v2 entries (§6). A weight logged in v1.6 is the carryover after roll-forward unless v2 later gets a newer workout for that exercise. Exercise history (L41) lists them as dated observations marked "Logged during rollback", separate from undated migration values. That's the PR #5 review item.
4. **Report.** `meta.rollForwards[]` gets `{ at, logImported, diffImported, unmapped }`, and Settings shows the latest one. It's informational and never blocks.

**Mid-workout.** A v2 session left in progress at the rollback stays as it was (sessions are in `liftbuddy-v2`). Its draft is device-local and is resumed on roll-forward if it's younger than the draft-pruning window (§5.1).

## 6. Schema additions this needs (schema 3, with the scheduling spec)

- **`Exercise.v1Keys: string[]`.** The v1 `routineId:exerciseName` keys that migration merged into this exercise. It's provenance, set at migration and never edited, and it survives renames.
  - **Backfill for schema-2 data:** for each v1 routine in the stored v1 snapshot, and each exercise name in it, find the v2 routine with that `v1Id`. Among its slots' exercises, find the one whose `name` or `aliases` include that name.
  - The backfill runs before any Phase 3 edit is possible. It must map every v1 key that had a weight, or it aborts into the safe-mode report.
- **`ImportedWeight.observedDate`, `logId`.** For `origin: 'rollback'` only.
- **`Routine.v1Id` becomes optional** (PR #5 review item). Routines created in v2 have none, and v1.6 can't show them.
- **`meta.rollForwards`**, an array, as above.

## 7. Service workers and deploys

| Transition | What runs | Required behavior |
|---|---|---|
| **Cutover:** v1.5 → v2 at `/` | v1.5's blob worker (D7) mostly fails to register. v2 registers `/sw.js` with scope `/`. | First v2 load migrates (Phase 2 path). `_headers` sets `no-store` on `/sw.js`. A v1.5 tab left open keeps running v1.5 and writing `liftbuddy-db`. v2 runs the §5 diff path at every boot, so weights saved there after the migration snapshot are imported, dated approximately. |
| **Rollback:** v2 → v1.6 | v1.6 ships its own `/sw.js` (a **handoff worker**). | The handoff worker calls `skipWaiting()` in `install` (v2's "never skip waiting" rule is v2's own; a rollback is an emergency), deletes caches starting with `liftbuddy-v2-shell-`, claims clients, then serves v1.6's 5 files network-first with a cache fallback, so it works offline. Open v2 tabs see the controller change and show "activated in another tab: reload" (Phase 2 behavior). Data in v2 is safe because every entry is saved when ✓ is tapped. |
| **Roll-forward:** v1.6 → v2 | v2's `/sw.js` installs and waits (v2 rule). | v1.6's page listens for a waiting worker and shows "Update ready: reload". Tapping it posts `SKIP_WAITING`. Without this, v1.6 tabs would stay on v1.6 until every tab closed. |
| **Repeated cycles** | Same as above | Cache names are versioned by commit, so no shell from an earlier cycle is served. |

**Deploys.**
- Every build's output is checked by the existing build test: production contains only that build's files; no tests, `node_modules`, docs or `package*.json`.
- v1.6 lives on a `rollback/v1.6` branch, built and rehearsed on a deploy preview **before** cutover, and kept deployable.
- A rollback is a Netlify redeploy of that build ("publish deploy"), so it needs no new build at the moment of the emergency.

## 8. Failure handling

| Failure | Result |
|---|---|
| v1.6 can't read v2 | No transfer, visible banner, v1 runs on its own values. Retried next launch. |
| The transfer transaction fails or the tab closes mid-transfer | Aborted atomically. Nothing written; retried next launch. |
| Two v1.6 tabs boot at once | IndexedDB serializes the transactions. The second re-reads `v16-transfers`, sees the digest and does nothing. |
| v1.6 relaunched many times | Same digest, so no transfer (§3.3). Weights entered in v1.6 are never overwritten. |
| A log write fails | The save fails visibly (§4). The value isn't half-saved. |
| Roll-forward import fails | Aborted atomically. v2 boots normally with a visible "Rollback weights not imported yet" banner, and the import is retried next boot. It never enters safe mode for this. |
| Roll-forward run twice | Deterministic ids; nothing new. |
| Rollback → forward → rollback → forward | Each rollback has its own digest and `rollbackId`. The never-older rule protects v1.6 values across cycles. Log entries are imported by id whatever cycle they came from. |
| v1.6's own data invalid | v1.5's Phase 1.5 protections apply: no overwrite after a read or parse failure, and Download backup. |

## 9. Backups

- **v1.6 Download backup** is v1.5's format (`liftbuddy-backup`, formatVersion 1). It includes the two new keys.
  - v2's "Import v1 backup" ignores keys it doesn't use, `v16-*` included, and keeps them in the snapshot.
  - A test checks that a v1.6 backup imports cleanly into v2 and that the snapshot still holds the extra keys.
- **v2 backups** include rollback `ImportedWeight` records with their new fields. Round trip (export → import → export) stays byte-identical (Phase 2 gate).
- A schema-2 v2 backup imports into schema 3 (scheduling spec §10).

## 10. Rollback rehearsal (Phase 3 acceptance)

It needs one origin for both builds, because IndexedDB is per origin. Locally, a scripted Playwright run serves the v2 and v1.6 builds in turn from the same port. On the phone, it needs a single Netlify **branch deploy** (one stable URL) that receives the v2 build and then the v1.6 build. Enabling a branch deploy is an owner setting and isn't done by this spec. Data is a synthetic v1 backup with 3 routines, 12 exercises (2 merged) and weights on 10 keys.

| # | Step | Pass when |
|---|---|---|
| R1 | Seed v1.5 with the synthetic backup | v1.5 shows all 3 routines and 10 weights |
| R2 | Deploy v2, launch | Migration preview passes; commit; `liftbuddy-db` byte-identical to before |
| R3 | Log 2 workouts in v2, raising Bench (merged) to 140 and Squat to 200 | v2 carryover shows 140 and 200 |
| R4 | Deploy v1.6, launch | The handoff worker takes control; both v1 keys of Bench show 140; Squat shows 200; one transfer recorded |
| R5 | Log Bench 145 in v1.6 | `v16-weightlog` has one entry for that key |
| R6 | Relaunch v1.6 three times | No new transfer; Bench still 145 |
| R7 | Deploy v2 (roll forward), tap Update | v2 boots; one rollback `ImportedWeight`; Bench carryover 145 dated today; Squat 200; v2 sessions intact |
| R8 | Reload v2 twice | No new `ImportedWeight` |
| R9 | Log Bench 150 in v2; deploy v1.6 again | A second transfer (new digest); Bench shows 150 |
| R10 | Log Bench 155 in v1.6; roll forward | Bench carryover 155; History → Exercises shows 145 and 155 marked "Logged during rollback" |
| R11 | Kill the tab during R4's transfer (fault injection in the scripted run) | Next launch transfers exactly once; no partial values |
| R12 | Download backups from v1.6 and v2 at the end | Both validate; the v2 backup round-trips; the v1.6 backup imports into a fresh v2 |
| R13 | Throughout | `liftbuddy-db`'s version stays 1; `liftbuddy-v2` is never written by v1.6 (store-level digests before and after each v1.6 launch) |

**Pass means all 13 rows pass on Chromium and WebKit in the scripted run, and R1–R10 pass on the phone against the previews.**

## 11. Open questions for the owner (not decided)

| ID | Question | Recommendation |
|---|---|---|
| **Q-R1** | During a rollback, v1.6 shows only the routines and exercises that existed in v1. Anything created or renamed in v2 isn't visible there (renamed exercises still get their weight through `v1Keys`). Accept that? | **Accept.** A rollback is an emergency fallback, and making v1 understand v2's library is a rewrite. |
| **Q-R2** | In v1.6, should a typed weight (`weights`, before ✓) count as a weight observation after roll-forward, or only a completed one (`lastsession`)? | **Both.** In v1 the typed value *is* the remembered weight, which is what the old app showed next time. |
