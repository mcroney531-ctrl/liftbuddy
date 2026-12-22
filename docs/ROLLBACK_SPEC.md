# LiftBuddy: Cutover, rollback and roll-forward specification (Phase 3 gate, TECHNICAL_ARCHITECTURE §9.2)

Status: **proposed, revision 2 (2026-12-22), for focused review.** It answers findings R1–R4 and the weight part of S4 of the PR #6 review (§13). The gate closes when the owner approves the spec. Implementation is not authorized.

It covers the period between cutover (v2 at `/`) and Phase 4 sync, on one device. All test data is synthetic (O16).

---

## 1. Builds, databases and storage rules

| Build | Where | Writes | Reads only |
|---|---|---|---|
| **v1.5** | production today | `liftbuddy-db` | |
| **v2** | `/` after cutover | `liftbuddy-v2` | `liftbuddy-db` |
| **v1.6** | `/` during a rollback | `liftbuddy-db` | `liftbuddy-v2` |

- **B1.** v2 never writes, creates, deletes or version-bumps `liftbuddy-db`.
- **B2.** v1.6 never writes, creates, deletes or version-bumps `liftbuddy-v2`. It opens it without a version, aborts in `onupgradeneeded` if it doesn't exist, and closes it after reading.
- **B3.** No build deletes the other's database.
- **B4.** Phase 2's protections stay: safe mode on read failures, recovery copies, validation before commit, single-transaction commits, `clearIfMatches`.
- **B5.** **Only one build family writes at a time** (§2). A deploy doesn't guarantee that, so the builds enforce it.

## 2. The write fence

Deploying a new build doesn't stop tabs that already run the old one. A reload notice doesn't either. And because of B1 and B2, neither build can leave a "stop" marker in the other's database. So the fence uses **Web Locks**, which every tab on the origin shares and which the browser releases when a tab closes or crashes.

### 2.1 Families and locks
- Two families: `v1` (v1.6) and `v2`. Each tab that may write holds its family's lock, `lb-writers-v1` or `lb-writers-v2`, in **shared** mode for as long as it can write. Several tabs of one family can coexist.
- **Becoming a writer:**
  1. Take `lb-gate` exclusively, so two families can't enter at once.
  2. Request the **other** family's lock exclusively with `ifAvailable`. Getting it proves no tab of that family can write.
  3. While holding it, take the own family's lock (shared). Then release the other lock and the gate.
- **If step 2 fails,** the tab isn't a writer. It writes nothing, not even a transfer, an import or a rollover. It shows "LiftBuddy is still open in another tab or window. Close it to continue", asks the other tabs to finish (§2.2), and continues by itself once the lock is free.
- **Every write function checks the writer flag** when it opens its transaction. Not a writer means refused, visibly.
- **Web Locks missing or failing:** the tab doesn't become a writer. It says so and offers the backup download. It never writes unfenced.

### 2.2 Finishing pending work (quiescing)
A tab quiesces when it's asked over the `lb-handoff` BroadcastChannel, when a worker of the other family takes control, or when it goes into the back/forward cache:
1. Stop accepting input.
2. Save pending work. **v1.6** cancels its 600 ms weight timer and saves at once. **v2** saves its `SessionDraft`.
3. Clear the writer flag, wait for open transactions to finish, then release the lock.
4. Show "LiftBuddy was updated. Reload."

- **The lock is the proof, not the message.** A frozen tab, or one that ignores the message, keeps its lock, and the other family waits.
- If step 2 fails, the tab keeps its lock and shows the save error. Closing the tab releases the lock and loses only that unsaved value.
- A tab restored from the back/forward cache isn't a writer. It enters again (§2.1) and reloads its data first.
- v1.6 also saves pending weights on `pagehide` and `visibilitychange`. v1.5 doesn't.

### 2.3 Old v1.5 tabs at cutover
v1.5 has no lock and can't be changed after it's open. v2 therefore takes a **census** before migrating:
- v2's worker lists every window on the origin (`clients.matchAll({ includeUncontrolled: true, type: 'window' })`) and sends each one a message. v2 pages answer. A window that doesn't answer within 3 seconds counts as an old tab.
- **While an old tab is found, migration can't be committed.** The screen asks the owner to close it and checks again.
- The census runs before the preview and again at Commit. Commit also re-reads v1 and compares it with what was previewed. Any difference rebuilds the preview.
- If the worker can't start, the owner must confirm that no other LiftBuddy tab is open. The meta record notes that the census was skipped.
- **Leftover risk:** a v1.5 page restored from the back/forward cache after the census can still write. v2 can't prevent that, so it **detects** it (§5.2). Nothing is lost, and such a value never silently wins.

## 3. Identities

Three separate things, each with its own identity:

| Identity | What it is | Where |
|---|---|---|
| **`eraId`** | One continuous period of v2 use. A random UUID. | v2 `meta` store, key `device` |
| **`rollbackId`** | One rollback event. A random UUID, bound to the `eraId` it left. | v1 journal, `transfer` event |
| **`snapshotDigest`** | The exact content the transfer was computed from. SHA-256 of canonical JSON of **every field carryover reads**: entries (id, session, exercise, weight, sets, completedAt, deleted), sessions (id, date, deleted), imported weights (all weight, provenance and time fields), exercises (id, `v1Keys`). | `transfer` event |

- **The digest never decides whether to transfer.** It's evidence. If v1.6 finds the same era with a different digest, something wrote to v2 during the rollback. It shows a notice and doesn't transfer again. The v2 data is safe and counts normally after roll-forward.
- **v2 starts a new era** in the same transaction as the import (§5) when any of these is true:
  - it's just been migrated or restored;
  - the journal has a transfer from the current era;
  - the journal has events v2 hasn't seen;
  - v1 couldn't be read.

  An extra era is harmless, because the guards in §4.2 still apply. A missing one isn't.
- If the era can't be written, v2 doesn't become a writer.
- The `device` record is local. It isn't part of backups. A restore creates a new one: new era, and a baseline of this device's current v1 data.

## 4. v1.6

### 4.1 The journal
One new v1 key holds everything v1.6 records, in order:

```
liftbuddy:v16-journal { format: 1, journalId: uuid, nextSeq, events: Event[] }
  Event { seq, id: uuidv4, type, at, localDate, rollbackId | null, ... }
    'transfer'   id is the rollbackId; fromEra, snapshotDigest,
                 before:  the complete raw `weights` and `lastsession` values
                 written: [{ kind, key, value }]     skipped: [{ kind, key, why }]
    'typed'      key, value       the weight field was saved with a new value
    'cleared'    key              the weight field was emptied
    'completed'  key, value       ✓ was tapped with a weight
```

- `seq` gives the order, whatever the clock does.
- **Every weight save is one transaction** that re-reads the journal and the affected map, changes only its own key, appends its events, and writes both. If any part fails, nothing is saved and the existing error banner shows. Changing only its own key also stops two v1.6 tabs from overwriting each other's weights, which v1.5 can do.
- **✓ cancels the pending timer** and saves the typed value (if it changed) and the completion together.
- **Each ✓ is its own event**, even at the same weight as the last one. `typed` is logged only when the value changed.
- ✓ with an empty weight logs nothing, and unticking changes nothing. Both are v1's behavior today.
- If the journal can't be parsed, v1.6 doesn't overwrite it and refuses weight saves visibly.

### 4.2 The transfer
It runs once v1.6 is a writer, before v1's screens load.

1. Read v2 in one read-only transaction. If v2 has no data, continue as plain v1. If reading fails, show a banner, transfer nothing, and retry next launch.
2. Compute the digest and, for each exercise, the **winner**: the latest **dated** weight by the §6 architecture rule. Undated values are never transferred. v1 already has its own.
3. Open **one `readwrite` transaction** on `kv`. Everything below happens inside it, from values read inside it:
   1. Re-read the journal, `weights` and `lastsession`. A parse failure aborts.
   2. **If a transfer from this `eraId` exists, stop.** That covers relaunches and a second tab.
   3. For each v1 key of each winner's exercise (`v1Keys`), check **never older**, per value:
      - `lastsession` is written only if the winner is not older than any `completed` event of that exercise;
      - `weights` is written only if the winner is not older than those **or** any `typed` or `cleared` event of that key.

      Equal is allowed: after a roll-forward the winner can be the imported completion itself, and merged keys should still match it.
   4. Append the transfer event with the complete `before` values, and write the maps.
4. Anything that fails aborts the transaction and changes nothing. A banner shows, and the next launch retries. Weights logged in between are protected by step 3.3.

Merged exercises (O8) share one weight, so all of their v1 keys get it. Exercises without `v1Keys` are skipped.

## 5. Roll-forward

v2 runs this at every boot, once it's a writer and before rollover. Reading v1 comes first. Then **one** transaction writes the observations, the raw copies, the new baseline and, if needed, the new era.

### 5.1 Journal import (exact)
- Each `completed` event with a numeric value becomes one `ImportedWeight`:
  - `id = uuidv5('v16-event:' + event.id)`, `origin: 'rollback'`, `certainty: 'exact'`;
  - `observedAt`, `observedDate` from the event;
  - `raw`, `sourceKey`, and `exerciseId` through `v1Keys`, or null if there's no match.
- It's written only if that id doesn't exist, deleted records included. So running the import again adds nothing, and two completions at the same weight stay two observations.
- **`typed`, `cleared` and `transfer` events never become observations** (Q-R2).
- A non-numeric completion is kept with `weight: null` and never counts for carryover.
- **Raw recovery:** the whole journal is copied to `backups` as `v16-journal:<journalId>`, so typed values survive in v2 and its backups.

### 5.2 Changes without a journal entry (uncertain)
These can come from an old v1.5 tab, or from deploying plain v1.5 by mistake.

**An advancing baseline.** The `device` record keeps the last v1 state v2 has accounted for:

```
v1Baseline { id: uuid, rev, at, journalId, seq, weights, lastsession }
```

1. Start from the baseline and replay the journal events after `seq`. This gives the expected v1 state. At each transfer, compare its `before` with the expected state, so a change that the transfer then overwrote is still found. At the end, compare with the current v1 state.
2. Every difference is an **unexplained change**. All of them are kept raw in `backups/v1-changes` with key, kind, old and new value, and the time window. Unexplained `lastsession` changes also become an `ImportedWeight` with `certainty: 'uncertain'`.
3. `id = uuidv5('v1-change:' + baseline.id + ':' + baseline.rev + ':' + <transfer id or 'end'> + ':' + kind + ':' + key)`.
4. The baseline moves to the current state with `rev + 1`, in the same transaction.

So a failed import retries with the same ids, and a weight that later **returns to an earlier value** is a new change with a new id. The import time is never used as the time of the workout.

If the journal is missing or replaced, there's nothing to replay, and all differences are unexplained.

### 5.3 What an uncertain weight may do
An uncertain weight has `observedAt: null`, `observedDate: null` and `window: { after, before }`, meaning "changed at some point between these times".

| Situation | Carryover |
|---|---|
| The exercise has **any dated weight** | The dated weight stays. The uncertain one is shown for review and **never overrides it by itself** |
| No dated weight, and the uncertain values agree | The uncertain value is used, shown as "date unknown". It's known to be later than the migrated value |
| No dated weight, and the uncertain values disagree | The migrated value stays, and they're shown for review |

**Review** is optional and never blocks. Exercise details show "140 (Dec 20) · 145, date unknown, from the old app" with **Use 145** and **Keep 140**. Settings shows how many are waiting. *Use* records the time of the choice (`resolvedAt`, `resolvedDate`), and the weight counts from then until a newer completed workout. History still says "date unknown". *Keep* dismisses it. Both keep the record. This policy is Q-R3 (§11).

### 5.4 Carryover order
Entries and exact observations compete by `(performedDate, completedAt, id)`, as in architecture §6. Then come uncertain values as in §5.3, then the migrated value the owner selected. A late import can't outrank a newer v2 workout, because it carries its real time.

### 5.5 If the import fails
Nothing is written. v2 shows "Weights from the old app aren't imported yet" and retries next boot. It can be used in the meantime only if the new era was saved on its own. A late import is still correct, for the reason in §5.4.

## 6. Schema 3: weights

| Field | Meaning |
|---|---|
| `Exercise.v1Keys: string[]` | The v1 keys (`routineId:exerciseName`, exactly as v1 spelled them) of this exercise. Never edited; survives renames |
| `ImportedWeight.certainty` | `'exact'` or `'uncertain'`, for `origin: 'rollback'` |
| `ImportedWeight.observedDate`, `window`, `resolution`, `resolvedAt`, `resolvedDate` | As above |
| `Routine.v1Id` | Optional |
| `meta` store, key `device` | `eraId`, `v1Baseline`. `inspectV2`, `writeIntoEmpty` and `clearIfMatches` must look for the key `meta` rather than count the store's records |
| `backups` ids | `v16-journal:<journalId>` and `v1-changes`, next to `v1-at-migration`. Validated and round-tripped |

**Filling `v1Keys` for Phase 2 data** (part of the preflight and atomic upgrade in SCHEDULING_SPEC §10):
1. **Linked weights** give the mapping directly: `sourceKey` → `exerciseId`.
2. **Exercises without a saved weight:** for each v1 routine and exercise in the stored v1 snapshot, look in the slots of the routine with that `v1Id` for exactly one exercise with that name or alias.
3. **Unmatched weights stay unmatched.** Phase 2 deliberately keeps weights that match no exercise with `exerciseId: null`. **They're valid.** They keep every field, get no mapping, and are counted in the upgrade report. None or several candidates in step 2 is treated the same way. An association is never invented.
4. Only a **contradiction** stops the upgrade: a key linked to two different exercises, or to one that doesn't exist.

At import, a journal key with no mapping becomes an observation with `exerciseId: null`, reported as unmapped.

## 7. Service workers and deploys

| Transition | Behavior |
|---|---|
| **Cutover** v1.5 → v2 | v2 registers `/sw.js` (`no-store`). Census, then migration (§2.3) |
| **Rollback** v2 → v1.6 | v1.6 ships its own `/sw.js`, which activates at once. v2 tabs quiesce. v1.6 waits at the fence, transfers, then deletes the `liftbuddy-v2-shell-*` caches. It serves its five files network-first, with a cache for offline |
| **Roll-forward** v1.6 → v2 | v2's worker waits, as always. v1.6 shows "Update ready"; tapping it quiesces, sends `SKIP_WAITING` and reloads. A v2 page that loaded under v1.6's worker activates its own worker once it's a writer, so going offline doesn't bring v1.6 back |

- An offline device keeps its installed build until it's online. The fence and eras apply whenever the switch happens.
- v1.6 is built and rehearsed on `rollback/v1.6` **before** cutover. A rollback publishes that prebuilt deploy.
- **Rolling back to plain v1.5 isn't supported**, because it has no fence or journal. If it happens anyway, §5.2 recovers its weights as uncertain.
- Production still contains only its build's files. The existing build test covers it.

## 8. Failure handling

| Failure | Result |
|---|---|
| Old-family tab still open, frozen or slow | The new build waits and writes nothing |
| Tab crashes while writing | IndexedDB commits or aborts that transaction. The lock is released |
| v1.6 can't read v2, or the transfer fails | Nothing changed. Banner; retried next launch |
| v1.6 relaunched, or opened in two tabs | One transfer per era |
| A save fails in v1.6 | Weight and journal both unchanged; banner |
| Roll-forward fails partway | Nothing changed, baseline included; the retry uses the same ids |
| Journal missing, reset or unreadable | v2 treats changes as uncertain. v1.6 never overwrites an unreadable journal |
| Device clock wrong during the rollback | Order inside v1.6 is by `seq`. Times are stored as the device gave them, as for v2 entries |
| Restored on another device | New era and a baseline of that device. No false differences |

## 9. Backups
- **v1.6's backup** has v1.5's format and includes the journal. Importing it into v2 migrates as usual, keeps the raw journal in the snapshot, and imports its `completed` events (§5.1).
- **v2's backup** includes observations, `v16-journal:*` and `v1-changes`, but not the `device` record. Export → import → export stays identical.
- Schema-2 backups are upgraded in memory and validated before anything is written.

## 10. Rollback rehearsal

Both builds must share one origin. Locally, a scripted run serves them in turn on one port. On the phone it needs one Netlify **branch deploy** with a stable address, a setting the owner turns on.

Synthetic data: 3 routines, 12 exercises (Bench merged from 2 keys), weights on 10 keys plus 1 key matching no exercise, and one plan with an open day.

| # | Step | Passes when |
|---|---|---|
| **H1** | Open v1.5 in two tabs; deploy v2 and open it | Migration can't be committed until the v1.5 tabs are closed |
| **H2** | Migrate | `liftbuddy-db` identical; the unmatched weight kept and reported |
| **H3** | In v2, complete Bench at 140 and Squat at 200; leave a draft open | Both are carryover |
| **H4** | Deploy v1.6 with the v2 tab still open | v2 saves its draft and releases; v1.6 transfers only after that; one `transfer` event; both Bench keys 140, Squat 200 |
| **H5** | In v1.6, type 145 for Bench and tap ✓ | Exactly 1 `typed` and 1 `completed` event |
| **H6** | Tap ✓ for Bench at 145 again later | One more `completed`, no new `typed` |
| **H7** | Type 210 for Squat without ✓ | 1 `typed` event |
| **H8** | Relaunch v1.6 three times, once in two tabs | Still one transfer; Bench 145, Squat 210 |
| **H9** | Roll forward with the v1.6 tab open and an edit pending | The pending value is saved first; v2 writes nothing until the tab releases |
| **H10** | v2 boots | **2** exact observations (Bench 145, twice); Bench carryover 145; **Squat still 200**; 210 is in the raw journal; draft and v2 sessions intact |
| **H11** | Reload v2 twice | Nothing new |
| **H12** | Complete Bench at 150 in v2; roll back again | New era, new `rollbackId`; Bench 150 |
| **H13** | Complete Bench at 155 in v1.6; roll forward | Carryover 155; the log lists 145, 145 and 155 as dated rollback weights |
| **H14** | Repeat H4 and H10, killing the tab in the middle of the write | All or nothing; the retry completes once |
| **H15** | Change a completed v1 weight without a journal entry | Shown as "date unknown"; the dated weight stays |
| **H16** | Download both backups | Both restore into a fresh v2; the v2 backup round-trips |

**Pass:** H1–H16 on Chromium and WebKit in the scripted run, and H1–H13 on the phone. After every step, the other build's database is byte-identical and `liftbuddy-db` is still version 1.

## 11. Owner decisions

| ID | Answer | Status |
|---|---|---|
| Q-R1 | v1.6 shows only v1-era routines and exercises | GPT recommendation, relayed by the owner 2026-12-22; final on approval |
| Q-R2 | **Only completed weights become dated observations.** Typed values are kept raw | Same |
| **Q-R3** | When a weight's date can't be known: a dated weight always stays, and the owner can choose the other one (§5.3) | **Open.** Recommended |

## 12. Acceptance tests

Named regressions, run on Chromium and WebKit where they need tabs or locks:

| Test | Case |
|---|---|
| **RR1a** | v2 tab open at rollback, with an unsaved draft: no v1.6 write until released; draft kept |
| **RR1b** | v1.6 tab open at roll-forward with a pending 600 ms save: the value is saved, then v2 starts |
| **RR1c** | A tab that ignores the message or is frozen: the other family stays blocked until it closes |
| **RR1d** | Both families start at the same moment: exactly one becomes a writer |
| **RR1e** | A write attempted after release is refused; a tab restored from the back/forward cache must re-enter |
| **RR1f** | v1.5 tab at cutover blocks the commit; a late v1.5 write after migration becomes uncertain |
| **RR1g** | Web Locks unavailable: read-only with a message |
| **RR2a** | Two rollbacks with identical v2 content still get their own `rollbackId` |
| **RR2b** | A carryover field changes while ids and `updatedAt` don't: the digest changes, no second transfer, notice shown |
| **RR2c** | A `completed` event written between computing the winners and the transaction is not overwritten |
| **RR2d** | Never older, per value: older, newer and same-day winners; typed newer than the winner; merged keys |
| **RR3a** | 140 → 145 → 140 without a journal, across three boots: two separate changes |
| **RR3b** | An import delayed until after a newer v2 workout: the v2 workout stays carryover |
| **RR3c** | Import fails, then retries: the same ids; baseline moves once |
| **RR3d** | An unexplained change that a transfer overwrote is still found |
| **RR3e** | Each row of §5.3, *Use* and *Keep*, and a newer workout after *Use* |
| **RR3f** | Restore on another device: no false differences |
| **RR4a** | Two completions at the same weight: two observations |
| **RR4b** | Typed without ✓: no observation, carryover unchanged, raw value recoverable from v2's backup |
| **RR4c** | ✓ while the timer is pending: one transaction, no late second save |
| **RR4d** | Two v1.6 tabs saving different exercises: neither is lost |
| **RS4d** | Upgrade with unmatched weights: kept, reported, not linked; ambiguous names likewise; a contradiction stops it |

The §8 table is covered by fault injection. v1's 53-check regression suite runs against v1.6. The carryover function in v1.6 and v2 runs on the same fixtures.

## 13. Review findings

| Finding | Resolution |
|---|---|
| **R1** Exclusive writers | Web Locks fence, quiescing with pending saves, v1.5 census plus detection (§2); RR1a–g, H1, H4, H9 |
| **R2** Digest as identity; guard outside the transaction | `eraId` / `rollbackId` / `snapshotDigest` separated (§3); every check inside the transfer transaction (§4.2); RR2a–d |
| **R3** False recency and lost observations | Per-event ids, advancing baseline, explicit uncertainty and review policy (§5); RR3a–f, H15 |
| **R4** Logging vs rehearsal | Typed and completed are separate events, and only completed counts (§4.1, §5.1); H5–H7, H10; RR4a–d |
| **S4** (weights) | Unmatched weights are valid and preserved (§6); RS4d, H2 |
