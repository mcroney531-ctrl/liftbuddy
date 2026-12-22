// Who may write (ROLLBACK_SPEC §2.1–2.2). Two separate questions:
//   authority  which build is meant to be active: one record { epoch, buildId, family, at }, changed only
//              when the origin serves the asking build. Being the last tab open proves nothing.
//   exclusion  proof that no other build can still write: every writing tab holds the Web Lock
//              `lb-writers:<epoch>` (shared), which the browser frees when the tab closes or crashes.
// No DOM or IndexedDB here: everything is passed in, so the tests run this exact code against
// every-order schedules. fence-env.js supplies the real browser parts.
const GATE = 'lb-gate', WRITERS = 'lb-writers:';

/** What a tab may do, from what it read. Pure. */
export function decide({ build, family, authority, release }) {
  const active = !!authority && authority.buildId === build;
  if (release && release.buildId === build && release.family === family && !active) return 'transition';
  if (active && (!release || release.family === family)) return 'enter';
  return !authority && !release ? 'needs-online' : 'obsolete';
}

export function validAuthority(a) {
  return a !== null && typeof a === 'object' && Number.isInteger(a.epoch) && a.epoch >= 1 && typeof a.buildId === 'string' && a.buildId !== ''
    && ['v1', 'v2'].includes(a.family) && Number.isFinite(a.at);
}

/**
 * States reported through onState(state, detail):
 *   checking      asking; nothing may be saved yet
 *   writer        this tab may save
 *   waiting       another build's tab can still write; continues by itself when that tab lets go
 *   needs-online  first use of this build on this device needs one answer from the origin
 *   obsolete      another build is active: read-only
 *   finishing     asked to stop: input is off, pending work is being saved
 *   save-failed   pending work couldn't be saved, so this tab keeps its lock and may still save (detail = error)
 *   updated       stopped, because a newer build took over
 *   paused        stopped, because the page went into the back/forward cache
 *   unavailable   Web Locks or the control database doesn't work here: read-only (detail = error)
 *
 * @param control  { read(): authority|null, swap(expectedEpoch, next): boolean }  (epoch 0 = no record yet)
 * @param release  () => { buildId, family } from the origin, or null when offline
 * @param locks    navigator.locks
 * @param post     ask other tabs to finish
 */
export function createFence({ build, family, control, release, locks, post = () => {}, now = Date.now, onState = () => {} }) {
  let state = 'idle', epoch = 0, writer = false, letGo = null, run = 0, stopping = null, waiting = null;
  const open = new Set(), flushers = new Set();
  const set = (s, detail) => { state = s; onState(s, detail); };
  const cancel = () => { if (waiting) waiting.abort(); waiting = null; return ++run; };

  // One pass of "Becoming a writer". Returns 'writer', 'restart', { wait: [lock names] } or a read-only state.
  async function attempt(my) {
    const seen = await control.read();          // first authority, then the origin
    const served = await release();
    const what = decide({ build, family, authority: seen, release: served });
    if (what !== 'transition' && what !== 'enter') return what;
    return locks.request(GATE, { mode: 'exclusive' }, async () => {
      if (my !== run) return 'restart';
      let current = await control.read();
      if ((current ? current.epoch : 0) !== (seen ? seen.epoch : 0)) return 'restart'; // someone else changed it meanwhile
      if (my !== run) return 'restart';
      if (what === 'transition') {
        const next = { epoch: (seen ? seen.epoch : 0) + 1, buildId: build, family, at: now() };
        if (!await control.swap(next.epoch - 1, next)) return 'restart';
        current = next;                         // written before waiting, so no older tab can get back in
      }
      const mine = WRITERS + current.epoch;
      const others = [...new Set((await locks.query()).held.map(l => l.name).filter(n => n.startsWith(WRITERS) && n !== mine))];
      if (others.length) return { wait: others };
      return new Promise((done, failed) => {
        locks.request(mine, { mode: 'shared' }, () => {
          if (my !== run) { done('restart'); return undefined; } // cancelled while asking: don't keep it
          epoch = current.epoch; writer = true; done('writer');
          return new Promise(r => { letGo = r; });
        }).catch(failed);
      });
    });
  }

  async function start() {
    if (stopping) await stopping;               // coming back before letting go had finished
    if (writer) return state;
    const my = cancel();
    set('checking');
    try {
      if (!locks || !locks.request || !locks.query) throw new Error('This browser has no Web Locks.');
      while (my === run) {
        const r = await attempt(my);
        if (my !== run) break;
        if (r === 'restart') continue;
        if (typeof r === 'string') { set(r); break; }
        set('waiting');
        post({ type: 'finish' });
        waiting = new AbortController();
        const { signal } = waiting;
        // Granted only once every holder is gone. The lock is the proof, not a reply to the message.
        await Promise.all(r.wait.map(n => locks.request(n, { mode: 'exclusive', signal }, () => {}))).catch(e => { if (!signal.aborted) throw e; });
      }
    } catch (e) { if (my === run) { writer = false; set('unavailable', e); } }
    return state;
  }

  // Finishing pending work (§2.2). The lock goes only after the pending save and every open write are done.
  function stop(why) {
    if (stopping) return stopping;
    if (!writer) return Promise.resolve(true);
    stopping = (async () => {
      set('finishing');
      try { await Promise.all([...flushers].map(f => f())); }
      catch (e) { set('save-failed', e); return false; }
      writer = false;
      await Promise.allSettled([...open]);
      const r = letGo; letGo = null; epoch = 0;
      if (r) r();
      set(why);
      return true;
    })().finally(() => { stopping = null; });
    return stopping;
  }

  return {
    get state() { return state; },
    get epoch() { return epoch; },
    isWriter: () => writer,
    start,
    // A request to finish, a new worker, or becoming visible. None of them is trusted by itself:
    // only a newer authority than the one this tab entered with makes it stop.
    async check() {
      if (!writer) return;
      const a = await control.read();
      if (writer && a && a.epoch > epoch) await stop('updated');
    },
    // Into the back/forward cache: always let go. Coming back means start() and reloading the data.
    pause() { cancel(); if (writer) return stop('paused'); set('paused'); return Promise.resolve(true); },
    /** Registers pending work to save before this tab stops being a writer. */
    onFlush(f) { flushers.add(f); return () => flushers.delete(f); },
    /** Keeps the lock until this write has finished. */
    track(p) { const q = Promise.resolve(p).catch(() => {}); open.add(q); q.then(() => open.delete(q)); return p; },
  };
}
