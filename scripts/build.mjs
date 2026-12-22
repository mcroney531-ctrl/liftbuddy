#!/usr/bin/env node
// Netlify build: copies only what the site serves into dist/ (the publish directory).
// - Production (CONTEXT=production): v1 files only. v2 is never served on the
//   production origin, so it can't touch real data there (IMPLEMENTATION_ROADMAP Phase 2).
// - Deploy previews and local builds: v1 plus /v2/.
// node_modules, tests, docs and scripts are never published.
import { cpSync, mkdirSync, rmSync, existsSync, readdirSync, statSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const CONTEXT = process.env.CONTEXT || 'local';
const OUT = 'dist';
const V1_FILES = ['index.html', 'manifest.json', 'icon.png', 'icon-192.png', 'icon-512.png'];

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT);
for (const f of V1_FILES) {
  if (!existsSync(f)) { console.error(`missing ${f}`); process.exit(1); }
  cpSync(f, `${OUT}/${f}`);
}
if (CONTEXT !== 'production') {
  cpSync('v2', `${OUT}/v2`, { recursive: true, filter: src => !src.endsWith('package.json') });
  stampV2();
}

// Stamps the deploy version into v2's service worker and page (§10): no manual version
// bumps and no forgotten files. Netlify provides COMMIT_REF; local builds get a timestamp.
function stampV2() {
  const version = (process.env.COMMIT_REF || '').slice(0, 12) || `local-${Date.now()}`;
  const walk = d => readdirSync(d).flatMap(n => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
  const files = ['./', ...walk(`${OUT}/v2`).map(p => './' + relative(`${OUT}/v2`, p).split('\\').join('/'))
    .filter(f => f !== './sw.js' && f !== './index.html').sort(), '../icon-192.png', '../icon-512.png'];
  const sw = `${OUT}/v2/sw.js`;
  const src = readFileSync(sw, 'utf8');
  if (!src.includes("'__LB_VERSION__'") || !src.includes("['__LB_FILES__']")) { console.error('sw.js placeholders missing'); process.exit(1); }
  writeFileSync(sw, src.replace("'__LB_VERSION__'", JSON.stringify(version)).replace("['__LB_FILES__']", JSON.stringify(files)));
  const page = `${OUT}/v2/index.html`;
  writeFileSync(page, readFileSync(page, 'utf8').replace('<meta name="lb-build" content="dev">', `<meta name="lb-build" content="${version}">`));
  // The service worker file itself must never be cached by the browser or CDN.
  writeFileSync(`${OUT}/_headers`, '/v2/sw.js\n  Cache-Control: no-store\n/lb-release.json\n  Cache-Control: no-store\n');
  // Which build this deploy serves: the only thing that can make it the active one (ROLLBACK_SPEC §2.1).
  writeFileSync(`${OUT}/lb-release.json`, JSON.stringify({ buildId: version, family: 'v2' }) + '\n');
  console.log(`stamped v2 ${version}: ${files.length} files precached`);
}
console.log(`built ${OUT}/ for context=${CONTEXT}: v1${CONTEXT !== 'production' ? ' + v2' : ' only'}`);
