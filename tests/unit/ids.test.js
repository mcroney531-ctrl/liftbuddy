import test from 'node:test';
import assert from 'node:assert/strict';
import { uuidv5, uuidv4, isUuid, sessionId, NS } from '../../v2/js/model/ids.js';

test('uuidv5 matches the RFC 4122 reference vector (DNS namespace, "www.example.com")', async () => {
  assert.equal(await uuidv5('6ba7b810-9dad-11d1-80b4-00c04fd430c8', 'www.example.com'), '2ed6657d-e927-568b-95e1-2665a8aea6a2');
});

test('session ids are deterministic UUIDs per date + routine', async () => {
  const a = await sessionId('2026-12-16', 'r1'), b = await sessionId('2026-12-16', 'r1'), c = await sessionId('2026-12-17', 'r1');
  assert.equal(a, b); assert.notEqual(a, c); assert.ok(isUuid(a));
});

test('uuidv4 values are UUIDs and unique', () => {
  const s = new Set(Array.from({ length: 1000 }, uuidv4));
  assert.equal(s.size, 1000); assert.ok([...s].every(isUuid));
});

test('namespaces are valid and distinct', () => {
  assert.ok(isUuid(NS.session) && isUuid(NS.migrate) && NS.session !== NS.migrate);
});
