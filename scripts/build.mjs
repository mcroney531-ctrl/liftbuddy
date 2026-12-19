#!/usr/bin/env node
// Netlify build: copies only what the site serves into dist/ (the publish directory).
// - Production (CONTEXT=production): v1 files only. v2 is never served on the
//   production origin, so it can't touch real data there (IMPLEMENTATION_ROADMAP Phase 2).
// - Deploy previews and local builds: v1 plus /v2/.
// node_modules, tests, docs and scripts are never published.
import { cpSync, mkdirSync, rmSync, existsSync } from 'node:fs';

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
}
console.log(`built ${OUT}/ for context=${CONTEXT}: v1${CONTEXT !== 'production' ? ' + v2' : ' only'}`);
