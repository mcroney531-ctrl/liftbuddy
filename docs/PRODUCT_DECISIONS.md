# LiftBuddy: Product decisions

This is the decision log. The owner decides; Claude Code and GPT recommend. Each entry has an ID so it can be referenced from code reviews and the backlog. When a decision changes, edit the entry in place and add a dated note under it. Don't delete old reasoning.

LiftBuddy is a personal workout planner and lifting memory aid. It answers two questions:

1. **What am I working out today?**
2. **What weight did I use last time?**

Low friction, reliability and flexibility take priority over analytics, automation and feature breadth.

---

## Locked (Phase 1, 2026-12-18)

### Platform
- **L1.** Mobile only. Desktop layout is not a requirement.
- **L2.** Delivery stays a PWA.
- **L3.** The functional renovation comes before the visual redesign.
- **L4.** The weekly calendar remains the landing screen. Tapping a day opens a dedicated day view.
- **L5.** Bottom navigation is to be evaluated (see O14).

### Scheduling
- **L6.** Workouts follow a rolling sequence, not fixed weekday assignments. The sequence generates the planned schedule.
- **L7.** Any single scheduled workout can be moved or swapped. Moving one never shifts others.
- **L8.** Shifting the sequence is an explicit action.
- **L9.** A missed workout never silently advances the sequence.
- **L10.** Planned workouts and completed sessions are separate things.
- **L11.** No recovery engine, overlap warnings or training recommendations.

### Routines and exercises
- **L12.** Existing routines, alternatives, slot groupings and form-check links are kept as editable starting templates.
- **L13.** Flexible slots (pick one alternative per slot) remain a first-class concept.
- **L14.** There is an independent exercise library with stable exercise IDs.
- **L15.** Exercise history follows the exercise across routines.
- **L16.** Editing or deleting routines never destroys history.

### Logging
- **L17.** The most recent completed weight is prefilled automatically.
- **L18.** Changing the weight takes minimal interaction.
- **L19.** Logging is per exercise by default. Per-set logging is optional, for when the weight changes between sets.
- **L20.** Each completed exercise is saved immediately.
- **L21.** A workout auto-completes when every required slot has a completed exercise. There is also an optional "Finish workout" action for short sessions.
- **L22.** Partial sessions persist without having to be closed. Sessions can be reopened and corrected.
- **L23.** There is a dated history, without an analytics dashboard.

### Storage
- **L24.** Storage is cloud-backed and works offline. Save, sync and backup need minimal owner effort.
- **L25.** Existing IndexedDB data is preserved.
- **L26.** The app never replaces existing data with defaults after a read failure.

### Deferred
- **L27.** Deferred: expanded demonstrations, technique cues and notes, analytics, and the visual and brand redesign.

---

## Decided after Phase 1

- **O13 (2026-12-18): approved.** Ship the Phase 1.5 stabilization hotfix to v1: no overwrite after read/parse failures, the Cycles crash fix, Download backup, persistent storage, and the minimal mobile header fix. Existing functionality and data formats are kept.
- **O16 (2026-12-18): no real personal data in the repo.** Fixtures are synthetic or sanitized. Verifying migration against real data happens locally only (TECHNICAL_ARCHITECTURE §9.1).
- **GPT architecture review at `c964c03`:** conditionally approved, with corrections R1–R7 (TECHNICAL_ARCHITECTURE §13). R6 changes the scope: routine editing must ship before cutover.

## Open: owner decision needed

Each item has a recommendation. Nothing below is settled until the owner answers.

| ID | Question | Recommendation | Blocks |
|---|---|---|---|
| **O1a** | After the same workout is missed several days in a row, record a miss on every day or only the first? | Only the first; later days show as unplanned (TECHNICAL_ARCHITECTURE §4.5). | Phase 3 |
| **O1b** | Does a partial session use up the sequence step? | Yes. | Phase 3 |
| **O1** | Is the sequence **one step per calendar day**, with Rest as a step? Or **workouts only**, placed on a training-day pattern such as Mon–Fri? | One step per day, Rest included. Existing 7-day cycles migrate one-to-one, and the model is easiest to predict. | Phase 3 |
| **O2** | When a planned workout is missed, what does the app offer? | It stays on its date marked **missed**. Tapping it offers three actions: **Do it today** (move), **Shift plan from here** (L8) and **Skip**. No automatic action. | Phase 3 |
| **O3** | Does "Shift plan from here" also move manually placed workouts? | No. Manual moves stay pinned to their dates. Only sequence-generated days shift. | Phase 3 |
| **O4** | Which slots are required for auto-complete? | All slots are required except the "Bonus" (`+`) and "Occasional only" (`★`) slots, which are optional. Each slot gets a required toggle in the editor. | Phase 2 (migration) |
| **O5** | With per-set logging, which weight carries over? | The **top (heaviest) set**. History shows every set. | Phase 3 |
| **O6** | When the day view opens, which alternative in a slot is preselected? | The one **last used in that slot** for this routine, falling back to the first listed. | Phase 3 |
| **O7** | Can you add an exercise that isn't in the routine during a session? | Not in the first build. Add it to the backlog. | Phase 3 |
| **O8** | Exercise merges at migration. "Neutral Bar Overhead Extension" and "Neutral Bar Overhead Ext." look like the same lift. Same-named lifts across routines (Chest and Chest/Tri) merge automatically. | The owner reviews a generated merge list once, before cutover. | Phase 2 |
| **O9** | Old weights have no dates, and Chest and Chest/Tri can hold different values for the same lift. What seeds "last weight"? | Import every old value as an "imported" history entry. Seed carryover from the most recently written value if that can be determined, otherwise the higher one. Show the owner a migration preview. | Phase 2 |
| **O10** | Which cloud backend: Supabase or Firebase? (See TECHNICAL_ARCHITECTURE §7.) | **Supabase**, accepting that the free tier pauses after 7 days of low activity, or $25/mo for Pro. The alternative is Firebase, which doesn't pause but ties the local storage layer to the vendor. | Phase 4 |
| **O11** | Weight step size and units. Also bodyweight lifts such as Pull-Ups. | lbs, ±5 buttons, tap to type any value. The weight field is optional, so a blank or "BW" entry still counts as completed. | Phase 3 |
| **O12** | Does per-exercise logging record reps too? | Weight only by default (the "what did I use" question). Reps appear only in per-set mode. | Phase 3 |
| **O14** | Which destinations go in the bottom nav? | **Week · Plan · Library · History**, with Settings behind a gear on the Week screen. | Phase 3 |
| **O15** | Deploy workflow: keep uploading by hand, or move to git pushes with Netlify deploy previews? | Git-based, with a pull request per phase. Each PR gets a preview URL to test on the phone before merging. | Phase 2 |
| **O17** | Keep target sets×reps on routine templates (shown or hidden)? | Keep them stored. Show them in the day view as a small hint. | Phase 3 |
