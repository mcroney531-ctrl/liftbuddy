// Phase 3 slice 3.4 E2E: the app shell and Week, and the two gates before Day logging ships (TECHNICAL_ARCHITECTURE §18):
// G1, past days are settled before anything is logged on them; G2, abandoned drafts only. Synthetic data only (O16),
// mocked clock. Needs dist/ (node scripts/build.mjs); serves it itself.
// Run: node tests/e2e/phase3-week.cjs     (LB_BROWSER, LB_DEVICE, LB_DIST, LB_ONLY as text filter)
const { BACKUP, NAV, ready, inApp, stores, same, runAll } = require('./lib/app.cjs');
const byV1 = id => BACKUP.stores.routines.find(r => r.v1Id === id), CHEST = byV1('chest'), ARMS = byV1('arms');
const MON = '2026-12-21', TUE = '2026-12-22'; // from the rotation: Chest, then Arms
const cards = page => page.locator('.day').evaluateAll(l => l.map(d => [d.dataset.date.slice(8), ...[...d.querySelectorAll('.item')].map(i => i.querySelector('b').innerText + ':' + i.dataset.status), ...(d.classList.contains('today') ? ['today'] : [])].join(' ')));
const show = async (page, date) => { if (date) await page.clock.setFixedTime(new Date(`${date}T12:00:00`)); await page.reload(NAV); await ready(page); await page.locator('.day').first().waitFor(); return cards(page); };
const seenAgain = page => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
const tapOf = (r, date, i = 0, o) => ({ date, routineId: r.id, slotId: r.slots[i].id, exerciseId: r.slots[i].exerciseIds[0], weight: 50, ...o });
const call = (page, name, args) => inApp(page, `async (db, [name, args]) => { try { if (name === 'completeSlot') args.seen = (await db.loadDay(args.date, args.routineId)).slots.find(s => s.id === args.slotId).seen; return { ok: true, ...(await db[name](args)) }; } catch (e) { return { code: e.code || e.kind || String(e) }; } }`, [name, args]);
const logAll = async (page, r, date) => { for (let i = 0; i < r.slots.length; i++) if (r.slots[i].required) await call(page, 'completeSlot', tapOf(r, date, i)); };
const dayOf = (s, date) => { const d = s.dayrecords.find(x => x.date === date); return d && d.outcome; };
const put = (page, store, rec) => inApp(page, `async (db, [store, rec]) => { const tx = (await db.openV2()).transaction(store, 'readwrite'); tx.objectStore(store).put(rec); await new Promise(r => { tx.oncomplete = r; }); }`, [store, rec]);
// Holds the first write to drafts (✓'s first step) open until window.go
const hold = page => page.evaluate(() => { const f = IDBObjectStore.prototype.put; window.held = window.go = false;
  IDBObjectStore.prototype.put = function (...a) { const r = f.apply(this, a); if (this.name === 'drafts' && !window.held) { window.held = true; const wait = () => { if (!window.go) this.get('x').onsuccess = wait; }; wait(); } return r; }; });

const tests = {
  async 'UX-01: Week is the landing screen: seven days, today marked, states from what was logged; a day opens and Back returns'({ page }) {
    const first = await show(page, MON); await logAll(page, CHEST, MON); await call(page, 'completeSlot', tapOf(ARMS, MON)); const after = await show(page);
    await page.click(`.day[data-date="${MON}"] .item >> nth=0`); await page.locator('#back').waitFor(); const title = await page.locator('.top h1').innerText(), done = await page.locator('.move.done').count(), buttons = await page.locator('main button:visible').count();
    await page.goBack(); await page.locator('.week').waitFor(); const back = await cards(page), text = await page.locator('.day.today').innerText();
    return [first.length === 7 && first[0] === '21 Chest:planned today' && first[2] === '23 Rest:rest' && /^21 Chest:complete Arms:(partial|complete) today$/.test(after[0]) && same(back, after) && /Today/.test(text) && /Complete/.test(text)
      && /Today, Monday, Dec 21/.test(title) && done === CHEST.slots.filter(s => s.required).length && !buttons, { first, day: after[0], title }];
  },
  async 'a missed workout shows as missed, and today repeats it; a longer gap still has one miss'({ page }) {
    await show(page, MON); const tue = await show(page, TUE); await page.click('#prev'); await page.locator('#thisWeek').waitFor(); await page.click('#thisWeek'); await page.waitForFunction(() => !document.getElementById('thisWeek'));
    const jan = await show(page, '2027-01-06'), s = await stores(page), from = s.dayrecords.filter(d => d.date >= MON && d.source === 'sequence');
    return [tue[0] === '21 Chest:missed' && tue[1] === '22 Chest:planned today' && jan[2] === '06 Chest:planned today' && jan[1] === '05 Open:none' && from.filter(d => d.outcome === 'missed').length === 1 && s.seqstate[0].lastRolloverDate === '2027-01-05', { tue: tue.slice(0, 2), jan }];
  },
  async 'arrows move by a week without filling Back; the address keeps the week through a reload'({ page }) {
    await show(page, MON); const n = await page.evaluate(() => history.length); await page.click('#next'); await page.locator('#thisWeek').waitFor(); await page.click('#next'); await page.waitForFunction(() => document.body.dataset.at === '#week/2027-01-04');
    const focus = await page.evaluate(() => document.activeElement.id), a = await cards(page), b = await show(page), label = await page.locator('.range').innerText();
    return [a[0].startsWith('04 ') && same(a, b) && !a.some(x => /today/.test(x)) && /Jan 4 – 10, 2027/.test(label) && focus === 'next' && await page.evaluate(() => history.length) === n, { a, label, focus }];
  },
  async 'midnight in an open app, and coming back to it: the day is settled and Week moves on'({ page }) {
    await show(page, MON); const p = await page.context().newPage(); await p.clock.install({ time: new Date(`${MON}T23:59:40`) }); await p.goto(page.url(), NAV); await ready(p); await p.locator('.week').waitFor();
    const before = await cards(p); await p.clock.fastForward(25000); await p.locator(`.day.today[data-date="${TUE}"]`).waitFor({ timeout: 5000 }); const s = await stores(p); await p.close();
    await page.clock.setFixedTime(new Date('2026-12-29T08:00:00')); await seenAgain(page); await page.locator('.day.today[data-date="2026-12-29"]').waitFor({ timeout: 5000 }); const later = await stores(page);
    return [before[0].endsWith('today') && dayOf(s, MON) === 'missed' && s.seqstate[0].lastRolloverDate === MON && later.seqstate[0].lastRolloverDate === '2026-12-28', { before: before[0] }];
  },
  async 'UX-13, UX-28: four tabs; no sideways scrolling, small targets or hidden rows from 320 to 430 px, with long names'({ page }) {
    await show(page, MON); await logAll(page, ARMS, MON); const bad = [];
    for (const r of [CHEST, ARMS]) await put(page, 'routines', { ...r, name: 'Heavy chest and Donaudampfschifffahrtsgesellschaft accessories' });
    for (const width of [320, 360, 390, 430]) for (const at of ['week', `day/${MON}/${CHEST.id}`, 'plan', 'library', 'history', 'settings']) {
      await page.setViewportSize({ width, height: 700 }); await page.evaluate(h => { location.hash = h; }, at); await page.waitForFunction(h => document.body.dataset.at === '#' + h, at);
      bad.push(...await page.evaluate(([w, at]) => {
        const out = [], root = document.documentElement; if (root.scrollWidth > w) out.push(`scrolls to ${root.scrollWidth}`);
        for (const e of document.querySelectorAll('a, button, label.btn')) { const r = e.getBoundingClientRect(); if (r.width && (r.width < 44 || r.height < 43.5 || r.left < 0 || r.right > w + 0.5)) out.push(`${e.id || e.innerText}: ${Math.round(r.width)}×${Math.round(r.height)}`); }
        for (const e of document.querySelectorAll('.what, .top h1, .move div, .ex span')) if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline') out.push('clipped: ' + e.innerText.slice(0, 20));
        window.scrollTo(0, 1e6); const last = document.querySelector('main').lastElementChild.lastElementChild.getBoundingClientRect(); if (last.bottom > document.querySelector('#nav').getBoundingClientRect().top) out.push('last row under the tabs');
        if (document.querySelectorAll('#nav a').length !== 4 || document.querySelectorAll('#nav a[aria-current]').length !== 1) out.push('tabs'); return out.map(x => `${at.slice(0, 8)}@${w} ${x}`); }, [width, at]));
    }
    for (const r of [CHEST, ARMS]) await put(page, 'routines', r); await page.setViewportSize({ width: 390, height: 844 }); await page.evaluate(() => { location.hash = '#week'; }); await page.waitForFunction(() => document.body.dataset.at === '#week');
    const fits = await page.evaluate(() => { document.getElementById('errors').innerHTML = ''; window.scrollTo(0, 0); return document.querySelector('.week').getBoundingClientRect().bottom <= document.querySelector('#nav').getBoundingClientRect().top; }); // (service workers are off in this suite, which shows an error)
    return [!bad.length, { bad: bad.slice(0, 8), 'a normal week fits 390×844': fits }];
  },
  async 'Settings: a backup downloads and restores to the same data on another device; coming back to the app doesn\'t reset the screen'({ page, open }) {
    await show(page, MON); await logAll(page, CHEST, MON); await page.reload(NAV); await ready(page); await page.click('#gear'); await page.locator('#dlV2').waitFor();
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#dlV2')]), file = await dl.path(), s = await stores(page);
    await page.evaluate(() => { document.getElementById('replaceStep').textContent = 'choosing a file'; }); await seenAgain(page); await page.waitForTimeout(300); const kept = await page.locator('#replaceStep').innerText();
    const other = await open(MON, 'empty'); await other.setInputFiles('#restoreFile', { name: 'b.json', mimeType: 'application/json', buffer: require('fs').readFileSync(file) }); await other.locator('.week').waitFor(); const c = await cards(other);
    return [same(s, await stores(other)) && c[0] === '21 Chest:complete today' && kept === 'choosing a file', { c: c[0], kept }];
  },
  async 'damaged data: one workout is marked, Week and a backup still work; days that can\'t be settled are explained, not guessed'({ page }) {
    await show(page, MON); await logAll(page, CHEST, MON); const e = (await stores(page)).entries[0]; await put(page, 'entries', { ...e, slotId: ARMS.slots[0].id });
    const now = await show(page), before = await stores(page), tue = await show(page, TUE), text = await page.locator('main').innerText(), quiet = same(before, await stores(page));
    await page.click(`.day[data-date="${MON}"] .item`); await page.locator('text=This workout can\'t be shown').waitFor(); await page.click('#back'); await page.locator('.week').waitFor();
    const seq = before.seqstate[0]; await put(page, 'seqstate', { ...seq, sequenceId: CHEST.id }); await page.reload(NAV); await ready(page); await page.locator('text=The saved schedule has a problem').waitFor(); await page.click('text=Settings and backup'); await page.locator('#dlV2').waitFor();
    return [now[0] === '21 Chest:damaged today' && now.length === 7 && tue[0] === '21 Chest:damaged' && /couldn't be brought up to date/.test(text) && quiet, { now: now[0], tue: tue.slice(0, 2) }];
  },
  async 'a tab that can\'t save shows the settled week and writes nothing'({ page }) {
    await show(page, MON); await page.clock.setFixedTime(new Date(`${TUE}T12:00:00`)); const before = await stores(page);
    const v = await inApp(page, `async db => { db.setFence({ isWriter: () => false }); return db.loadWeek(); }`); return [v.days[0].workouts[0].status === 'missed' && v.days[1].workouts[0].routineId === CHEST.id && same(before, await stores(page)), {}];
  },
  async 'G1: a workout logged afterwards never moves the rotation: the day is settled as missed first'({ page }) {
    await show(page, MON); await page.clock.setFixedTime(new Date('2026-12-23T12:00:00')); const before = (await stores(page)).seqstate[0]; // open since Monday: nothing is settled
    const draft = await call(page, 'saveDraft', tapOf(CHEST, MON)), untouched = (await stores(page)).seqstate[0].lastRolloverDate; const r = await call(page, 'completeSlot', tapOf(CHEST, MON)), s = await stores(page), c = await show(page);
    return [before.lastRolloverDate === '2026-12-20' && draft.ok && untouched === '2026-12-20' && r.ok && s.entries.length === 1 && s.sessions[0].date === MON && dayOf(s, MON) === 'missed' && s.seqstate[0].pointer === before.pointer && s.seqstate[0].lastRolloverDate === TUE && /^21 Chest:partial/.test(c[0]) && c[4] === '25 Arms:planned', { c }];
  },
  async 'G1: undo, correct and Finish on a day that isn\'t settled yet count what was there at midnight'({ page, open }) {
    const out = {};
    for (const [name, f] of [['undoEntry', s => ({ seen: s.entries[0] })], ['correctEntry', s => ({ seen: s.entries[0], weight: 60 })], ['finishSession', () => ({ finished: true })]]) {
      const p = name === 'undoEntry' ? page : await open('2026-12-16', true); await show(p, MON); await call(p, 'completeSlot', tapOf(CHEST, MON)); const a = await stores(p); await p.clock.setFixedTime(new Date(`${TUE}T00:00:01`));
      const r = await call(p, name, { date: MON, routineId: CHEST.id, ...f(a) }), b = await stores(p); out[name] = [r.code || 'saved', dayOf(b, MON), b.seqstate[0].pointer - a.seqstate[0].pointer, b.seqstate[0].lastRolloverDate === MON];
    }
    return [Object.values(out).every(x => same(x, ['saved', 'partial', 1, true])), out];
  },
  async 'G1: ✓ crossing midnight between its two steps: Monday is settled first, the entry is kept, the rotation holds'({ page }) {
    await show(page, MON); const p0 = (await stores(page)).seqstate[0].pointer; await hold(page);
    const saving = call(page, 'completeSlot', tapOf(CHEST, MON)); await page.waitForFunction(() => window.held); await page.clock.setFixedTime(new Date(`${TUE}T00:00:01`)); await page.evaluate(() => { window.go = true; });
    const r = await saving, s = await stores(page), c = await show(page, TUE);
    return [r.ok && s.entries.length === 1 && s.drafts.length === 0 && dayOf(s, MON) === 'missed' && s.seqstate[0].pointer === p0 && c[1] === '22 Chest:planned today', { r: r.code || 'saved', c: c.slice(0, 2) }];
  },
  async 'PR10-B1: midnight passes during the reads of the transaction that saves the entry, or of an undo'({ page, open }) {
    // The date changes in the page as the n-th writing transaction starts this read: after it was created, before it decides.
    const flip = (p, index, n) => p.evaluate(([index, n, t]) => { const get = IDBIndex.prototype.getAll, seen = new Set(); window.flipped = 0;
      IDBIndex.prototype.getAll = function (...a) { const tx = this.objectStore.transaction; if (tx.mode === 'readwrite') { seen.add(tx); if (this.name === index && seen.size === n && !window.flipped) { const D = Date; window.flipped = 1; window.Date = class extends D { constructor(...x) { x.length ? super(...x) : super(t); } static now() { return t; } }; } } return get.apply(this, a); }; }, [index, n, new Date(`${TUE}T00:00:01`).getTime()]);
    const out = {};
    for (const [name, index, n] of [['✓', 'by_session', 2], ['✓', 'by_date', 2], ['undo', 'by_session', 1]]) {
      const p = Object.keys(out).length ? await open('2026-12-16', true) : page; await show(p, MON); if (name === 'undo') await call(p, 'completeSlot', tapOf(CHEST, MON)); const a = await stores(p); await flip(p, index, n);
      const r = name === 'undo' ? await call(p, 'undoEntry', { date: MON, routineId: CHEST.id, seen: a.entries[0] }) : await call(p, 'completeSlot', tapOf(CHEST, MON)), b = await stores(p);
      out[`${name} ${index}`] = [r.code || 'saved', await p.evaluate(() => window.flipped), dayOf(b, MON), b.seqstate[0].pointer - a.seqstate[0].pointer, b.entries.length, b.seqstate[0].lastRolloverDate === MON];
    }
    return [same(Object.values(out), [['saved', 1, 'missed', 0, 1, true], ['saved', 1, 'missed', 0, 1, true], ['saved', 1, 'partial', 1, 1, true]]), out];
  },
  async 'PR10-B1: a damaged settlement marker isn\'t trusted: nothing is logged on a past day'({ page }) {
    await show(page, MON); await page.clock.setFixedTime(new Date(`${TUE}T12:00:00`)); const seq = (await stores(page)).seqstate[0], out = [];
    for (const bad of [{ lastRolloverDate: '2026-99-99' }, { lastRolloverDate: 'x' }, { lastRolloverDate: '2026-12-31', deleted: true }, { lastRolloverDate: '2026-12-31', rev: 0 }]) { await put(page, 'seqstate', { ...seq, ...bad }); const r = await call(page, 'completeSlot', tapOf(CHEST, MON)), s = await stores(page); out.push([r.code, s.entries.length, s.sessions.length]); }
    await put(page, 'seqstate', seq); const ok = await call(page, 'completeSlot', tapOf(CHEST, MON)); return [out.every(x => same(x, ['damaged', 0, 0])) && ok.ok, { out }];
  },
  async 'PR10-B2: opening the app keeps the draft of a damaged workout and removes an unrelated abandoned one'({ page, open }) {
    const out = {};
    for (const kind of ['sound', 'weight', 'session id']) {
      const p = kind === 'sound' ? page : await open('2026-12-16', true), bonus = CHEST.slots.findIndex(s => !s.required); await show(p, MON); await logAll(p, CHEST, MON);
      await call(p, 'saveDraft', tapOf(CHEST, MON, bonus)); await call(p, 'saveDraft', tapOf(ARMS, '2026-12-20')); await show(p, TUE); const s = await stores(p);
      if (kind === 'weight') await put(p, 'entries', { ...s.entries[0], weight: '50' });
      if (kind === 'session id') await inApp(p, `async (db, [old, entries]) => { const id = crypto.randomUUID(), tx = (await db.openV2()).transaction(['sessions', 'entries'], 'readwrite'); tx.objectStore('sessions').delete(old.id); tx.objectStore('sessions').put({ ...old, id }); for (const e of entries) tx.objectStore('entries').put({ ...e, sessionId: id }); await new Promise(r => { tx.oncomplete = r; }); }`, [s.sessions[0], s.entries]);
      await show(p, '2027-02-20'); await p.waitForFunction(async () => { const db = await import(new URL('js/db.js', location.href).href); return (await db.exportV2()).stores.drafts.length < 2; }); out[kind] = (await stores(p)).drafts.map(d => d.id);
    }
    return [same(out, { sound: [], weight: [`${MON}:${CHEST.id}`], 'session id': [`${MON}:${CHEST.id}`] }), out];
  },
  async 'PR10-B2: an unstarted draft whose routine or exercise is missing stays; after an ordinary edit it goes, like an unrelated one'({ page, open }) {
    const out = {}, own = CHEST.slots.findIndex(s => s.exerciseIds.some(e => !ARMS.slots.some(a => a.exerciseIds.includes(e)))), exerciseId = CHEST.slots[own].exerciseIds.find(e => !ARMS.slots.some(a => a.exerciseIds.includes(e)));
    const remove = (p, store, id) => inApp(p, `async (db, [store, id]) => { const tx = (await db.openV2()).transaction(store, 'readwrite'); tx.objectStore(store).delete(id); await new Promise(r => { tx.oncomplete = r; }); }`, [store, id]);
    for (const kind of ['routine', 'exercise', 'edit']) {
      const p = kind === 'routine' ? page : await open('2026-12-16', true); await show(p, MON); await call(p, 'saveDraft', tapOf(CHEST, MON, own, { exerciseId })); await call(p, 'saveDraft', tapOf(ARMS, MON));
      if (kind === 'edit') await put(p, 'routines', { ...CHEST, slots: CHEST.slots.filter((_, i) => i !== own) }); else await remove(p, kind + 's', kind === 'routine' ? CHEST.id : exerciseId);
      await p.clock.setFixedTime(new Date('2027-02-20T12:00:00')); await p.reload(NAV); await ready(p); await p.waitForFunction(async () => { const db = await import(new URL('js/db.js', location.href).href); return (await db.exportV2()).stores.drafts.length < 2; }); out[kind] = (await stores(p)).drafts.map(d => d.id);
    }
    return [same(out, { routine: [`${MON}:${CHEST.id}`], exercise: [`${MON}:${CHEST.id}`], edit: [] }), out];
  },
  async 'G1: if past days can\'t be settled, nothing is logged on them; today still can be'({ page }) {
    await show(page, MON); await call(page, 'completeSlot', tapOf(CHEST, MON)); const e = (await stores(page)).entries[0]; await put(page, 'entries', { ...e, slotId: ARMS.slots[0].id }); await page.clock.setFixedTime(new Date('2026-12-23T12:00:00'));
    const before = await stores(page), r = await call(page, 'completeSlot', tapOf(ARMS, TUE)), a = await stores(page), today = await call(page, 'completeSlot', tapOf(ARMS, '2026-12-23')), b = await stores(page);
    return [r.code === 'damaged' && same(a.entries, before.entries) && same(a.sessions, before.sessions) && same(a.seqstate, before.seqstate) && a.drafts.length === 1 && today.ok && b.entries.length === 2, { r: r.code }];
  },
  async 'G2: opening the app removes abandoned drafts and keeps anything recoverable, however old'({ page }) {
    await show(page, MON); await page.evaluate(() => { const f = IDBObjectStore.prototype.add; IDBObjectStore.prototype.add = function (...a) { if (this.name === 'entries' && !window.failed) { window.failed = true; throw new Error('injected'); } return f.apply(this, a); }; });
    const lost = await call(page, 'completeSlot', tapOf(ARMS, MON)); await call(page, 'completeSlot', tapOf(CHEST, MON)); await call(page, 'saveDraft', tapOf(CHEST, MON, 1)); await call(page, 'saveDraft', tapOf(CHEST, '2026-12-20'));
    const n = (await stores(page)).drafts.length; await show(page, '2027-02-20'); await page.waitForFunction(async () => { const db = await import(new URL('js/db.js', location.href).href); return (await db.exportV2()).stores.drafts.length < 3; }); const left = (await stores(page)).drafts.map(d => d.id).sort();
    const retry = await call(page, 'completeSlot', tapOf(ARMS, MON)), s = await stores(page);
    return [/injected/.test(lost.code) && n === 3 && same(left, [`${MON}:${CHEST.id}`, `${MON}:${ARMS.id}`].sort()) && retry.ok && s.entries.length === 2 && s.entries.every(e => s.sessions.find(x => x.id === e.sessionId).date === MON), { n, left: left.length }];
  },
};

runAll(tests);
