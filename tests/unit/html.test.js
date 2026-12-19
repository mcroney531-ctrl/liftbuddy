import test from 'node:test';
import assert from 'node:assert/strict';
import { html, raw, escape } from '../../v2/js/ui/html.js';

test('interpolated values are escaped by default', () => {
  const name = '<img src=x onerror=alert(1)> & "q" \'s\'';
  assert.equal(String(html`<b>${name}</b>`), '<b>&lt;img src=x onerror=alert(1)&gt; &amp; &quot;q&quot; &#39;s&#39;</b>');
});
test('raw() and nested html are not double-escaped; arrays join; null/false render empty', () => {
  const items = ['a<', 'b'].map(x => html`<li>${x}</li>`);
  assert.equal(String(html`<ul>${items}</ul>${raw('<hr>')}${null}${false}`), '<ul><li>a&lt;</li><li>b</li></ul><hr>');
});
test('escape handles numbers and undefined', () => {
  assert.equal(escape(5), '5'); assert.equal(escape(undefined), '');
});
