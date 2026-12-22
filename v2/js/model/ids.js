// Record identity (TECHNICAL_ARCHITECTURE §3, §5.1). Every id is a UUID string.
// - uuidv4(): random, for ordinary records and one-per-action Entry ids.
// - uuidv5(ns, name): deterministic (RFC 4122 §4.3, SHA-1). Used for Session ids
//   (date + routine) and for migrated records, so re-running a migration on the
//   same v1 data yields the same ids.

// Fixed namespaces. Never change these: ids derived from them are stored.
export const NS = Object.freeze({
  session: '6f1d6c1e-6a52-5b4f-9d0e-3b7c2a1f0a01',
  migrate: '6f1d6c1e-6a52-5b4f-9d0e-3b7c2a1f0a02',
});

// uuidv5(NS.migrate, 'seqstate:active'): the one SeqState record. A constant so the upgrade stays synchronous.
export const SEQSTATE_ID = '3da8128e-5152-5b20-b402-ccc7ad4506ef';

export function uuidv4() {
  return crypto.randomUUID();
}

const hex = b => [...b].map(x => x.toString(16).padStart(2, '0')).join('');

function uuidToBytes(u) {
  const h = u.replace(/-/g, '');
  if (!/^[0-9a-f]{32}$/i.test(h)) throw new TypeError('not a uuid: ' + u);
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export async function uuidv5(namespace, name) {
  const ns = uuidToBytes(namespace);
  const nm = new TextEncoder().encode(String(name));
  const buf = new Uint8Array(ns.length + nm.length);
  buf.set(ns); buf.set(nm, ns.length);
  const h = new Uint8Array(await crypto.subtle.digest('SHA-1', buf)).slice(0, 16);
  h[6] = (h[6] & 0x0f) | 0x50; // version 5
  h[8] = (h[8] & 0x3f) | 0x80; // RFC 4122 variant
  const s = hex(h);
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

export const sessionId = (date, routineId) => uuidv5(NS.session, `${date}:${routineId}`);

export const isUuid = s => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s);
