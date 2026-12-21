// Synthetic v1 data (O16: no real personal data). Shapes match v1.5 storage:
// every value is the JSON string stored under that key in liftbuddy-db/kv.
// Covers: grouped + ungrouped exercises, Bonus/Occasional slots, the same lift
// in two routines, a near-duplicate name, conflicting and malformed weights,
// a custom routine, a cycle referring to a deleted routine, past and future
// assignments, a cleared form check and an unused form-check link.
export function v1Fixture({ today = '2026-12-16' } = {}) { // a Wednesday
  const g = (num, label, note = '') => ({ num, label, note });
  const routines = [
    { id: 'chest', name: 'Chest', colorId: 'red', exercises: [
      { name: 'Barbell Bench Press', sets: 3, reps: 12, group: g('01', 'Heavy Compound Press') },
      { name: 'Chest Press Machine', sets: 3, reps: 12, group: g('01', 'Heavy Compound Press') },
      { name: 'Incline DB Press', sets: 3, reps: 12, group: g('02', 'Incline Press') },
      { name: 'Flat DB / Plate Pullover', sets: 3, reps: 12, group: g('+', 'Bonus — If Gas in the Tank') },
    ] },
    { id: 'chest-tri', name: 'Chest / Tri', colorId: 'amber', exercises: [
      { name: 'Barbell Bench Press', sets: 3, reps: 10, group: g('01', 'Press') },
      { name: 'Neutral Bar Overhead Extension', sets: 3, reps: 12, group: g('02', 'Triceps') },
    ] },
    { id: 'arms', name: 'Arms', colorId: 'purple', exercises: [
      { name: 'Neutral Bar Overhead Ext.', sets: 3, reps: 12, group: g('01', 'Long Head') },
      { name: 'Hammer Curl', sets: 3, reps: 12, group: null },
      { name: 'Plate Front Raise', sets: 3, reps: 12, group: g('★', 'Occasional Only') },
    ] },
    { id: 'mx9k2', name: 'Legs', colorId: 'blue', exercises: [] }, // custom, emptied
  ];
  const cycles = [{ id: 'cyc1', name: 'Normal', days: { 1: 'chest', 2: 'arms', 3: 'rest', 4: 'deleted-routine', 5: 'chest-tri', 6: null, 7: 'rest' } }];
  const weights = {
    'chest:Barbell Bench Press': '135', 'chest-tri:Barbell Bench Press': '145', // conflict after merge
    'chest:Chest Press Machine': '100 lb', 'arms:Hammer Curl': '30',
    'arms:Neutral Bar Overhead Ext.': 'BW+10', // not a number: kept as raw text
    'Orphan Lift': '50', // bare key with no matching exercise
  };
  const lastsession = { 'chest:Barbell Bench Press': '135', 'chest:Incline DB Press': '45' };
  const formchecks = { 'Incline DB Press': 'https://example.com/a', 'Hammer Curl': '', 'Removed Exercise': 'https://example.com/z' };
  const settings = { cycleMode: true, defaultCycleId: 'cyc1' };
  const kv = {
    'liftbuddy:routines': JSON.stringify(routines),
    'liftbuddy:cycles': JSON.stringify(cycles),
    'liftbuddy:settings': JSON.stringify(settings),
    'liftbuddy:weights': JSON.stringify(weights),
    'liftbuddy:lastsession': JSON.stringify(lastsession),
    'liftbuddy:formchecks': JSON.stringify(formchecks),
    'liftbuddy:week:2026-12-07': JSON.stringify({ '2026-12-08': 'back-deleted', '2026-12-09': 'chest' }), // past
    'liftbuddy:week:2026-12-14': JSON.stringify({ '2026-12-15': 'arms', '2026-12-18': 'chest' }),         // past + future override
    'liftbuddy:week:2026-12-21': JSON.stringify({ '2026-12-23': 'rest' }),                                // future
    'unrelated-key': 'x',
  };
  return { kv, today, routines, cycles, weights, lastsession, formchecks };
}
