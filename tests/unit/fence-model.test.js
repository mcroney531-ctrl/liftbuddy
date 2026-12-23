// RR1k: every order of the entry steps (ROLLBACK_SPEC §2.1) for three builds in four tabs, one of them an
// obsolete copy of the first build, across cutover, rollback and roll-forward. The model uses the app's own
// decide(). Each broken variant must be caught, which shows the model can see the failures it's there for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decide } from '../../v2/js/fence.js';

const FAMILY = { A: 'v2', B: 'v2', C: 'v1' }, TABS = ['A', 'B', 'C', 'A'], DEPLOYS = ['A', 'C', 'B'];
const idle = () => ({ s: 'idle', epoch: 0, active: null, served: null, change: 0, held: 0 });

function explore(broken = '') {
  const start = { deploy: 0, epoch: 0, active: null, tabs: TABS.map(idle) };
  const seen = new Set([JSON.stringify(start)]), queue = [start], entered = new Set();
  let bad = null;
  while (queue.length && !bad) {
    const S = queue.pop();
    const go = f => { const N = structuredClone(S); f(N); const k = JSON.stringify(N); if (!seen.has(k)) { seen.add(k); queue.push(N); } };
    if (S.deploy < DEPLOYS.length - 1) go(N => { N.deploy++; });
    S.tabs.forEach((t, i) => {
      const build = TABS[i], family = FAMILY[build];
      if (t.s === 'idle') go(N => { Object.assign(N.tabs[i], { s: 'read', epoch: S.epoch, active: S.active }); });
      if (t.s === 'read') for (const served of [DEPLOYS[S.deploy], null]) go(N => { Object.assign(N.tabs[i], { s: 'asked', served }); });
      if (t.s === 'asked') go(N => {
        const what = decide({ build, family, authority: t.active && { epoch: t.epoch, buildId: t.active, family: FAMILY[t.active], at: 0 }, release: t.served && { buildId: t.served, family: FAMILY[t.served] } });
        if (what === 'transition' || what === 'enter' || broken === 'no authority') Object.assign(N.tabs[i], { s: 'gate', change: what === 'transition' ? 1 : 0 });
        else N.tabs[i] = idle();
      });
      if (t.s === 'gate') go(N => { // one step: lb-gate is exclusive
        N.tabs[i] = idle();
        if (broken !== 'no epoch check' && S.epoch !== t.epoch) return;
        if (t.change) { N.epoch++; N.active = build; }
        const mine = broken === 'no authority' ? 1 : N.epoch;
        const other = S.tabs.some((o, j) => o.s === 'writer' && (broken === 'locks by family' ? FAMILY[TABS[j]] !== family : o.held !== mine));
        if (other) return; // waits, then starts again
        if (N.active !== build) bad = `${build} writes without authority`;
        if (N.tabs.some((o, j) => o.s === 'writer' && TABS[j] !== build)) bad = `${build} writes next to another build`;
        Object.assign(N.tabs[i], { s: 'writer', held: mine }); entered.add(build);
      });
      if (t.s === 'writer') go(N => { N.tabs[i] = idle(); }); // finished, closed or cached. A frozen tab just never does this.
    });
    if (S.epoch > 8) bad = 'authority changes without end';
  }
  return { bad, entered: [...entered].sort().join(''), states: seen.size };
}

test('RR1k: one writing build at a time, always the active one, in every order', () => {
  const r = explore();
  assert.equal(r.bad, null); assert.equal(r.entered, 'ABC'); assert.ok(r.states > 100000, `${r.states} states`);
});
for (const broken of ['no authority', 'no epoch check', 'locks by family'])
  test(`RR1k: the model catches a fence with ${broken}`, () => assert.notEqual(explore(broken).bad, null));
