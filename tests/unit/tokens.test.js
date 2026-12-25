// Contrast of the design tokens (VISUAL_INTERACTION_GUIDE §3.1): 4.5:1 for text, 3:1 for icons and markers (WCAG AA).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const css = readFileSync(new URL('../../v2/css/tokens.css', import.meta.url), 'utf8'), t = Object.fromEntries([...css.matchAll(/--([\w-]+): (#[0-9A-F]{6});/gi)].map(m => [m[1], m[2]]));
const lum = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i], 0);
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
test('every pair of tokens used for text or icons has enough contrast', () => {
  const tones = Object.keys(t).filter(k => k.endsWith('-tone')).map(k => k.slice(0, -5)); assert.equal(tones.length, 8);
  const need = (a, b, min) => assert.ok(ratio(t[a], t[b]) >= min, `${a} on ${b}: ${ratio(t[a], t[b]).toFixed(2)}, needs ${min}`);
  for (const n of tones) { for (const c of ['text', 'muted', 'cobalt', 'green', 'red']) need(c, `${n}-tint`, 4.5); need('card', `${n}-tone`, 3); need(`${n}-tone`, `${n}-tint`, 3); }
  for (const s of ['page', 'card']) for (const c of ['text', 'muted', 'cobalt', 'green', 'red']) need(c, s, 4.5);
  for (const s of ['header', 'cobalt', 'navy']) for (const c of ['on-dark', 'on-dark-muted']) need(c, s, 4.5); need('mint', 'navy', 4.5);
});
