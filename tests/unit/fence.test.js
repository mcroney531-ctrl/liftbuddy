// The real fence.js, with stand-ins for the browser parts. Every storage read, origin answer, lock grant and
// message is a step the test releases in a chosen order, so races are deterministic (ROLLBACK_SPEC §2, RR1c–k).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFence, decide, validAuthority } from '../../v2/js/fence.js';

const tick = () => new Promise(r => setImmediate(r));
class Origin {
  constructor(served) { this.served = served; this.authority = null; this.steps = []; this.held = []; this.queue = []; this.tabs = []; this.offline = false; this.bad = null; }
  step(tab, what, f) { return new Promise((res, rej) => this.steps.push({ tab, what, run: () => { try { res(f()); } catch (e) { rej(e); } } })); }
  grant() { // FIFO per name, like Web Locks
    const blocked = new Set();
    for (const r of [...this.queue]) {
      const holders = this.held.filter(h => h.name === r.name);
      if (blocked.has(r.name) || (r.mode === 'exclusive' ? holders.length : holders.some(h => h.mode === 'exclusive'))) { blocked.add(r.name); continue; }
      this.queue.splice(this.queue.indexOf(r), 1);
      const lock = { name: r.name, mode: r.mode, tab: r.tab }; this.held.push(lock);
      Promise.resolve(r.cb(lock)).then(v => { this.free(lock); r.res(v); }, e => { this.free(lock); r.rej(e); });
    }
  }
  free(lock) { const i = this.held.indexOf(lock); if (i >= 0) this.held.splice(i, 1); this.grant(); }
  open(build, family = 'v2', { offline = false } = {}) {
    const o = this, tab = { build, family, offline, closed: false, frozen: false, states: [], detail: null };
    const locks = {
      request: (name, opt, cb) => new Promise((res, rej) => {
        const r = { name, mode: opt.mode || 'exclusive', cb, res, rej, tab }; o.queue.push(r);
        if (opt.signal) opt.signal.addEventListener('abort', () => { const i = o.queue.indexOf(r); if (i >= 0) { o.queue.splice(i, 1); rej(new Error('AbortError')); o.grant(); } });
        o.grant();
      }),
      query: () => o.step(tab, 'query', () => ({ held: o.held.map(l => ({ name: l.name, mode: l.mode })), pending: [] })),
    };
    tab.fence = createFence({ build, family, locks,
      control: {
        read: () => o.step(tab, 'read', () => { if (o.broken) throw new Error('control unreadable'); return o.authority && { ...o.authority }; }),
        swap: (expected, next) => o.step(tab, 'swap', () => { if ((o.authority ? o.authority.epoch : 0) !== expected) return false; o.authority = next; return true; }),
      },
      release: () => o.step(tab, 'origin', () => (tab.offline || !o.served ? null : { ...o.served })),
      post: () => { for (const t of o.tabs) if (t !== tab) o.step(t, 'message', () => { t.fence.check().catch(() => {}); }); },
      now: () => 1, onState: (s, d) => { tab.states.push(s); tab.detail = d; } });
    this.tabs.push(tab);
    return tab;
  }
  close(tab) { tab.closed = true; this.queue = this.queue.filter(r => r.tab !== tab); this.held = this.held.filter(l => l.tab !== tab); this.steps = this.steps.filter(s => s.tab !== tab); this.grant(); }
  check() {
    const w = this.tabs.filter(t => !t.closed && t.fence.isWriter());
    if (new Set(w.map(t => t.build)).size > 1) this.bad ||= `two builds writing: ${w.map(t => t.build)}`;
    for (const t of w) if (!this.held.some(l => l.tab === t && l.name === `lb-writers:${t.fence.epoch}`)) this.bad ||= `${t.build} writes without its lock`;
  }
  // Releases steps until none is left (or `until` holds). `pick` chooses the next one.
  async run({ pick = () => 0, until = () => false, limit = 2000 } = {}) {
    for (let i = 0; i < limit; i++) {
      await tick(); this.check();
      if (until()) return;
      const ready = this.steps.filter(s => !s.tab.frozen && !s.tab.closed);
      if (!ready.length) return;
      const s = ready[pick(ready.length)];
      if (s.tab.closed || s.tab.frozen) continue; // pick() may just have closed or frozen it: such a tab runs nothing
      this.steps.splice(this.steps.indexOf(s), 1); s.run();
    }
    throw new Error('did not settle');
  }
}
const N1 = { buildId: 'n1', family: 'v2' }, N2 = { buildId: 'n2', family: 'v2' }, V16 = { buildId: 'r1', family: 'v1' };
const started = async (o, ...a) => { const t = o.open(...a); t.fence.start(); await o.run(); return t; };

test('decide(): who may write, from what the tab read', () => {
  const au = (buildId, family = 'v2') => ({ epoch: 1, buildId, family, at: 1 }), d = (authority, release, build = 'n1', family = 'v2') => decide({ build, family, authority, release });
  assert.equal(d(null, N1), 'transition'); assert.equal(d(null, null), 'needs-online'); assert.equal(d(null, N2), 'obsolete');
  assert.equal(d(au('n1'), N1), 'enter'); assert.equal(d(au('n1'), null), 'enter');
  assert.equal(d(au('n1'), N2), 'enter'); // an update is waiting: the owner isn't locked out
  assert.equal(d(au('n1'), V16), 'obsolete'); assert.equal(d(au('r1', 'v1'), N1), 'transition');
  assert.equal(d(au('r1', 'v1'), null), 'obsolete'); assert.equal(d(au('n2'), null), 'obsolete'); assert.equal(d(au('n2'), N2), 'obsolete');
  for (const bad of [{}, { epoch: 0, buildId: 'x', family: 'v2', at: 1 }, { epoch: 1, buildId: '', family: 'v2', at: 1 }, { epoch: 1, buildId: 'x', family: 'v3', at: 1 }, null]) assert.equal(validAuthority(bad), false);
});

test('two tabs of the active build write together; first use offline waits for the origin', async () => {
  const o = new Origin(N1);
  const early = await started(o, 'n1', 'v2', { offline: true });
  assert.equal(early.fence.state, 'needs-online'); assert.equal(o.authority, null);
  const a = await started(o, 'n1'), b = await started(o, 'n1');
  assert.ok(a.fence.isWriter() && b.fence.isWriter()); assert.equal(o.authority.epoch, 1); assert.equal(o.bad, null);
});

test('RR1a: the new build waits until the old tab has saved its pending work and its open writes', async () => {
  const o = new Origin(N1), old = await started(o, 'n1'), order = [];
  let endFlush, endWrite;
  old.fence.onFlush(() => { order.push(`flush while writer: ${old.fence.isWriter()}`); return new Promise(r => { endFlush = r; }); });
  o.served = V16;
  const v16 = await started(o, 'r1', 'v1');
  assert.equal(v16.fence.state, 'waiting'); assert.equal(old.fence.state, 'finishing'); assert.equal(o.authority.buildId, 'r1');
  old.fence.track(new Promise(r => { endWrite = r; })); endFlush(); await o.run();
  assert.equal(v16.fence.isWriter(), false, 'a write is still open'); assert.equal(old.fence.isWriter(), false);
  endWrite(); await o.run();
  assert.ok(v16.fence.isWriter()); assert.equal(old.fence.state, 'updated'); assert.deepEqual(order, ['flush while writer: true']); assert.equal(o.bad, null);
});

test('a pending save that fails: the old tab keeps its lock and may still save; closing it lets the new build in', async () => {
  const o = new Origin(N1), old = await started(o, 'n1');
  old.fence.onFlush(async () => { throw new Error('disk full'); });
  o.served = N2; const next = await started(o, 'n2');
  assert.equal(old.fence.state, 'save-failed'); assert.match(old.detail.message, /disk full/);
  assert.ok(old.fence.isWriter()); assert.equal(next.fence.state, 'waiting');
  o.close(old); await o.run(); assert.ok(next.fence.isWriter()); assert.equal(o.bad, null);
});

test('RR1c: a frozen tab blocks the new build until it closes', async () => {
  const o = new Origin(N1), old = await started(o, 'n1');
  old.frozen = true; o.served = V16;
  const v16 = await started(o, 'r1', 'v1');
  assert.equal(v16.fence.state, 'waiting'); assert.ok(old.fence.isWriter());
  o.close(old); await o.run(); assert.ok(v16.fence.isWriter());
});

test('RR1d: two builds start together: only the one the origin serves writes', async () => {
  const o = new Origin(V16), a = o.open('n1'), b = o.open('r1', 'v1');
  a.fence.start(); b.fence.start(); await o.run();
  assert.equal(a.fence.isWriter(), false); assert.ok(b.fence.isWriter());
});

test('RR1e: a cached page lets go, and must enter again', async () => {
  const o = new Origin(N1), a = await started(o, 'n1');
  a.fence.pause(); await o.run();
  assert.equal(a.fence.isWriter(), false); assert.equal(o.held.length, 0);
  a.fence.start(); await o.run(); assert.ok(a.fence.isWriter());
  a.fence.pause(); await o.run(); o.served = V16; const v = await started(o, 'r1', 'v1');
  a.fence.start(); await o.run(); assert.equal(a.fence.state, 'obsolete'); assert.ok(v.fence.isWriter()); // restored after a transition
  // cached in the middle of entering, at every step of it
  for (let n = 0; n < 8; n++) {
    const p = new Origin(N1), t = p.open('n1'); let k = 0;
    t.fence.start(); await p.run({ until: () => k++ >= n }); t.fence.pause(); await p.run();
    assert.equal(t.fence.isWriter(), false, `step ${n}`); assert.equal(p.held.length, 0, `step ${n}`);
    // cached and restored at once
    const q = new Origin(N1), u = q.open('n1'); let j = 0;
    u.fence.start(); await q.run({ until: () => j++ >= n }); u.fence.pause(); u.fence.start(); await q.run();
    assert.ok(u.fence.isWriter(), `restored at step ${n}: ${u.states}`); assert.equal(q.bad, null);
  }
});

test('RR1g: no Web Locks, or an unreadable control record: read-only', async () => {
  const f = createFence({ build: 'n1', family: 'v2', locks: undefined, control: { read: async () => null }, release: async () => N1 });
  assert.equal(await f.start(), 'unavailable'); assert.equal(f.isWriter(), false);
  const o = new Origin(N1); o.broken = true; const t = await started(o, 'n1');
  assert.equal(t.fence.state, 'unavailable'); assert.match(t.detail.message, /unreadable/);
});

test('RR1h: obsolete builds stay read-only, even as the only tab open', async () => {
  const o = new Origin(N1), old = await started(o, 'n1'); o.served = V16;
  const v16 = await started(o, 'r1', 'v1'); o.close(v16);
  old.fence.start(); await o.run(); assert.equal(old.fence.state, 'obsolete', 'asks again after v1.6 closed');
  assert.equal((await started(o, 'n1', 'v2', { offline: true })).fence.state, 'obsolete', 'cached and offline');
  const p = new Origin(N1); p.close(await started(p, 'n1')); p.served = V16;
  assert.ok((await started(p, 'n1', 'v2', { offline: true })).fence.isWriter(), 'offline before this device saw the rollback');
  const q = new Origin(N1); q.close(await started(q, 'n1')); q.served = N2; q.close(await started(q, 'n2'));
  assert.equal((await started(q, 'n1')).fence.state, 'obsolete', 'an older build of the same family');
});

test('RR1i: a request from an obsolete tab doesn\'t stop the writer or change authority', async () => {
  const o = new Origin(N2), w = await started(o, 'n2'), before = { ...o.authority };
  const p = w.fence.check(); await o.run(); await p;
  const old = await started(o, 'n1'); await o.run();
  assert.equal(old.fence.state, 'obsolete'); assert.ok(w.fence.isWriter()); assert.deepEqual(o.authority, before); assert.deepEqual(w.states, ['checking', 'writer']);
});

test('RR1j: authority changed between the origin check and the gate: start again', async () => {
  const o = new Origin(N1), a = o.open('n1');
  a.fence.start(); await o.run({ until: () => o.steps.some(s => s.what === 'origin') });
  const v16 = o.open('r1', 'v1');
  a.frozen = true; o.served = V16;
  v16.fence.start(); await o.run({ until: () => o.held.some(l => l.name === 'lb-gate' && l.tab === v16) }); // … the rollback is deployed, and v1.6 is in the gate
  o.served = N1; const late = o.steps.findIndex(s => s.tab === a); o.steps.splice(late, 1)[0].run(); o.served = V16; // a gets the old answer and queues behind it
  a.frozen = false; await o.run();
  assert.equal(o.authority.epoch, 1, 'the stale answer changed nothing'); assert.equal(o.authority.buildId, 'r1');
  assert.ok(v16.fence.isWriter()); assert.equal(a.fence.state, 'obsolete'); assert.equal(o.bad, null);
});

test('RR1k: the real code under 3,000 shuffled schedules: never two builds writing, and the deployed build gets in', async () => {
  const rnd = seed => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  let transitions = 0, writers = 0;
  for (let seed = 1; seed <= 3000; seed++) {
    const r = rnd(seed), int = n => Math.floor(r() * n), o = new Origin(N1), builds = [N1, N2, V16];
    let moves = 40;
    const move = () => {
      const alive = o.tabs.filter(t => !t.closed), t = alive[int(alive.length)];
      switch (int(8)) {
        case 0: o.served = builds[int(3)]; break;
        case 1: case 2: { const b = builds[int(3)], n = o.open(b.buildId, b.family, { offline: r() < 0.25 }); n.fence.onFlush(() => o.step(n, 'flush', () => { if (r() < 0.2) throw new Error('flush'); })); n.fence.start(); break; }
        case 3: if (t) o.close(t); break;
        case 4: if (t) t.fence.pause(); break;
        case 5: if (t) t.fence.start(); break;
        case 6: if (t) t.frozen = !t.frozen; break;
        case 7: if (t) t.fence.check().catch(() => {}); break;
      }
    };
    await o.run({ limit: 5000, pick: n => { if (moves > 0 && r() < 0.35) { moves--; move(); } return int(n); }, until: () => { while (moves > 0 && !o.steps.some(s => !s.tab.frozen && !s.tab.closed)) { moves--; move(); } return false; } });
    assert.equal(o.bad, null, `seed ${seed}`);
    if (o.authority) transitions += o.authority.epoch; writers += o.tabs.filter(t => t.states.includes('writer')).length;
    // Close every older tab: the deployed build must always get in.
    for (const t of o.tabs) if (!t.closed) o.close(t);
    const last = await started(o, o.served.buildId, o.served.family);
    assert.ok(last.fence.isWriter(), `seed ${seed}: ${last.states}`);
  }
  assert.ok(transitions > 3000 && writers > 3000, `too little happened: ${transitions} transitions, ${writers} writers`);
});
