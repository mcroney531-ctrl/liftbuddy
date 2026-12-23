// The browser parts of the writer fence: the control database, the origin's answer, tab messages.
// `liftbuddy-control` holds one record and never any workout data (ROLLBACK_SPEC B6).
import { createFence, validAuthority } from './fence.js';

export const CONTROL_DB = 'liftbuddy-control';
export const RELEASE_URL = '/lb-release.json';
const ORIGIN_LIMIT_MS = 3000;

async function withControl(mode, f) {
  const db = await new Promise((res, rej) => {
    const r = indexedDB.open(CONTROL_DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('control');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  try {
    return await new Promise((res, rej) => {
      const tx = db.transaction('control', mode), out = {};
      f(tx.objectStore('control'), out);
      tx.oncomplete = () => res(out.value);
      tx.onerror = tx.onabort = () => rej(tx.error || new Error('The control database transaction was aborted.'));
    });
  } finally { db.close(); }
}
const checked = a => {
  if (a === undefined) return null;
  if (!validAuthority(a)) throw new Error('The control record can\'t be read.');
  return a;
};
export const control = {
  read: () => withControl('readonly', (st, out) => { st.get('authority').onsuccess = e => { out.value = e.target.result; }; }).then(checked),
  swap: (expected, next) => withControl('readwrite', (st, out) => {
    st.get('authority').onsuccess = e => {
      out.value = (e.target.result ? e.target.result.epoch : 0) === expected;
      if (out.value) st.put(next, 'authority');
    };
  }),
};

// null = offline: no answer in time, or a deploy without a release file.
export async function release() {
  const stop = new AbortController(), t = setTimeout(() => stop.abort(), ORIGIN_LIMIT_MS);
  try {
    const r = await fetch(RELEASE_URL, { cache: 'no-store', signal: stop.signal });
    const b = r.ok ? await r.json() : null;
    return b && typeof b.buildId === 'string' && ['v1', 'v2'].includes(b.family) ? { buildId: b.buildId, family: b.family } : null;
  } catch { return null; } finally { clearTimeout(t); }
}

export function browserFence({ build, family = 'v2', onState }) {
  const channel = 'BroadcastChannel' in window ? new BroadcastChannel('lb-handoff') : null;
  const fence = createFence({ build, family, control, release, locks: navigator.locks, onState, post: m => channel && channel.postMessage(m) });
  const check = () => { fence.check().catch(() => {}); }; // unreadable control data: keep the lock, so nobody else can write either
  if (channel) channel.onmessage = check;
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('controllerchange', check);
  const retry = () => { if (fence.state === 'needs-online') fence.start(); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { check(); retry(); } });
  window.addEventListener('online', retry);
  window.addEventListener('pagehide', e => { if (e.persisted) fence.pause(); });
  window.addEventListener('pageshow', e => { if (e.persisted) fence.start(); });
  return fence;
}
