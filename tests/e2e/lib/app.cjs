// Shared by the suites that drive the app's db.js in a real browser: serves dist/, restores the synthetic backup in its
// own storage per test, and mocks the clock. LB_BROWSER, LB_DEVICE, LB_DIST, LB_ONLY (text filter).
const http = require('http'), fs = require('fs'), path = require('path');
const target = require('./target.cjs');
const DIST = path.resolve(process.env.LB_DIST || 'dist');
const BACKUP = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'fixtures', 'schema2-backups.json'), 'utf8')).cycle; // last settled day 2026-12-15
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };
const NAV = { waitUntil: 'domcontentloaded' };

async function site() {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
    const f = path.join(DIST, p); if (!f.startsWith(DIST) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); res.end(fs.readFileSync(f));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}/v2/`, stop: () => { server.closeAllConnections(); return new Promise(r => server.close(r)); } };
}
const ready = async page => { await page.waitForFunction(() => document.getElementById('saving')?.dataset.state === 'writer', null, { timeout: 15000 }); await page.locator('body:not([data-view=setup]), #importFile').first().waitFor({ state: 'attached', timeout: 8000 }); };
// f(db, arg, { sched, attempt }) runs in the page
const inApp = (page, f, arg) => page.evaluate(`(async arg => { const at = p => import(new URL(p, location.href).href), db = await at('js/db.js'), sched = await at('js/model/schedule.js');
  const attempt = async f => { try { await f(); return 'saved'; } catch (e) { return e.code || e.kind || String(e); } }; return (${f})(db, arg, { sched, attempt }); })(${JSON.stringify(arg ?? null)})`);
const stores = page => inApp(page, `async db => (await db.exportV2()).stores`);
const noon = d => new Date(`${d}T12:00:00`);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
Object.assign(exports, { BACKUP, NAV, ready, inApp, stores, same });

exports.runAll = tests => (async () => {
  console.log(`Browser: ${target.label}`);
  const browser = await target.launch(), results = [];
  const run = async ([name, f]) => {
    const s = await site(), ctxs = [], errors = [];
    const context = async () => { const c = await browser.newContext(target.contextOptions({ serviceWorkers: 'block' })); ctxs.push(c); c.on('page', p => p.on('pageerror', e => errors.push(e.message))); return c; };
    const ctx = await context();
    const at = (page, date) => page.clock.setFixedTime(noon(date));
    const enter = async (c, date) => { const page = await c.newPage(); await at(page, date); await page.goto(s.url, NAV); await ready(page); return page; };
    const restored = async (c, date) => { const page = await enter(c, date); await inApp(page, `(db, b) => db.importV2(b)`, BACKUP); await page.reload(NAV); await ready(page); return page; };
    const open = async (date, fresh) => (!fresh ? enter(ctx, date) : fresh === 'empty' ? enter(await context(), date) : restored(await context(), date)); // fresh = its own storage
    let pass = false, detail;
    try {
      const page = await restored(ctx, '2026-12-16');
      [pass, detail] = await f({ page, open, at }); if (errors.length) { pass = false; detail = { ...detail, errors }; }
    } catch (e) { detail = String(e.message || e).slice(0, 600); }
    results.push(!!pass); console.log((pass ? 'PASS ' : 'FAIL ') + name + ' :: ' + JSON.stringify(detail));
    for (const c of ctxs) await c.close().catch(() => {}); await s.stop();
  };
  const queue = Object.entries(tests).filter(([n]) => !process.env.LB_ONLY || n.includes(process.env.LB_ONLY));
  await Promise.all(Array.from({ length: 3 }, async () => { while (queue.length) await run(queue.shift()); })); // independent: own server, own storage
  const failed = results.filter(p => !p).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  await browser.close(); process.exit(failed || !results.length ? 1 : 0);
})().catch(e => { console.error('HARNESS ERROR', e); process.exit(2); });
