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
  return fromHash(new Uint8Array(await crypto.subtle.digest('SHA-1', buf)));
}
function fromHash(hash) {
  const h = hash.slice(0, 16);
  h[6] = (h[6] & 0x0f) | 0x50; // version 5
  h[8] = (h[8] & 0x3f) | 0x80; // RFC 4122 variant
  const s = hex(h);
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

// The same ids without await, for use inside a database transaction (which would close while waiting).
export function uuidv5Sync(namespace, name) {
  const ns = uuidToBytes(namespace), nm = new TextEncoder().encode(String(name)), len = ns.length + nm.length;
  const m = new Uint8Array((((len + 8) >> 6) + 1) << 6), view = new DataView(m.buffer);
  m.set(ns); m.set(nm, ns.length); m[len] = 0x80; view.setUint32(m.length - 4, len * 8);
  const rot = (x, n) => (x << n) | (x >>> (32 - n)), h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0], w = new Int32Array(80);
  for (let at = 0; at < m.length; at += 64) {
    for (let i = 0; i < 80; i++) w[i] = i < 16 ? view.getInt32(at + i * 4) : rot(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    let [a, b, c, d, e] = h;
    for (let i = 0; i < 80; i++) {
      const [f, k] = i < 20 ? [(b & c) | (~b & d), 0x5a827999] : i < 40 ? [b ^ c ^ d, 0x6ed9eba1] : i < 60 ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc] : [b ^ c ^ d, 0xca62c1d6];
      const t = (rot(a, 5) + f + e + k + w[i]) | 0;
      e = d; d = c; c = rot(b, 30); b = a; a = t;
    }
    [a, b, c, d, e].forEach((x, i) => { h[i] = (h[i] + x) | 0; });
  }
  const out = new Uint8Array(20), dv = new DataView(out.buffer);
  h.forEach((x, i) => dv.setInt32(i * 4, x));
  return fromHash(out);
}

export const sessionId = (date, routineId) => uuidv5(NS.session, `${date}:${routineId}`);

export const isUuid = s => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s);
