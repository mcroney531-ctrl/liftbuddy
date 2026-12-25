// The app's own screens, as { title, top, body, tab }. Building one reads nothing and writes nothing: main.js loads the data,
// draws the result and wires the buttons.
import { html, raw } from './html.js';
import { addDays, fromKey, dayDiff } from '../model/dates.js';
import { mondayOf } from '../model/week.js';

const ICONS = {
  week: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4M8 14h3"/>',
  plan: '<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>',
  library: '<path d="m12 3 9 5-9 5-9-5zM3 12.5l9 5 9-5M3 17l9 5 9-5"/>',
  history: '<path d="M4 12a8 8 0 1 0 2.6-5.9M4 4v4h4M12 8v4.5l3 2"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M10.3 3h3.4l.5 2.5 1.8 1 2.4-.8 1.7 2.9-1.9 1.7v2.1l1.9 1.7-1.7 2.9-2.4-.8-1.8 1-.5 2.8h-3.4l-.5-2.8-1.8-1-2.4.8-1.7-2.9 1.9-1.7v-2.1L3.9 8.6l1.7-2.9 2.4.8 1.8-1z"/>',
  left: '<path d="M15 5l-7 7 7 7"/>', right: '<path d="M9 5l7 7-7 7"/>', check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  lift: '<path d="M7 7v10M17 7v10M3.5 9.5v5M20.5 9.5v5M7 12h10"/>',
  rest: '<path d="M3 6v13M3 15h18v4M21 15v-2.5a3 3 0 0 0-3-3h-7V15"/><circle cx="7" cy="11" r="1.6"/>',
  open: '<path d="M8 12h8"/>',
};
const icon = n => raw(`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[n]}</svg>`);
const TONES = ['red', 'green', 'purple', 'amber', 'blue', 'pink', 'teal'];
export const tone = id => `tone-${TONES.includes(id) ? id : 'blue'}`;
const lb = w => (w === null || w === undefined ? '—' : `${w} lb`);
const entryWeight = e => (e.sets && e.sets.length ? e.sets.map(s => s.weight ?? '—').join(' / ') + ' lb' : lb(e.weight));
const fmt = (date, o) => fromKey(date).toLocaleDateString('en-US', o);

/* ---------- the frame ---------- */
const TABS = [['week', 'Week'], ['plan', 'Plan'], ['library', 'Library'], ['history', 'History']];
export const nav = tab => html`<ul>${TABS.map(([id, name]) => html`<li><a href="#${id}" ${tab === id ? raw('aria-current="page"') : ''}>${icon(id)}<span>${name}</span></a></li>`)}</ul>`;
const titled = name => html`<div class="bar"><h1>${name}</h1></div>`;
const back = (href, label) => html`<a class="icon-btn" href="${href}" aria-label="${label}" id="back">${icon('left')}</a>`;
export const trouble = (title, detail) => html`<div class="card error" role="alert"><b>${title}</b><div class="sub pre">${detail}</div></div>`;

/** The address → { name, ... }. Anything unknown is Week. */
export function parseRoute(hash) {
  const [name, a, b] = hash.replace(/^#/, '').split('/');
  if (name === 'day' && b) return { name, date: a, routineId: b };
  return ['plan', 'library', 'history', 'settings'].includes(name) ? { name } : { name: 'week', date: name === 'week' ? a : undefined };
}

/* ---------- Week (L29) ---------- */
export function rangeLabel(from, today) {
  const to = addDays(from, 6), [y, z] = [from, to].map(d => d.slice(0, 4)), month = { month: 'short', day: 'numeric' };
  const end = from.slice(0, 7) === to.slice(0, 7) ? String(fromKey(to).getDate()) : fmt(to, month);
  return `${fmt(from, month)}${y === z ? '' : ', ' + y} – ${end}${z === today.slice(0, 4) && y === z ? '' : ', ' + z}`;
}
const count = w => (w.total === undefined ? 'Partly done' : `${w.done} of ${w.total} done`);
const STATUS = { planned: () => '', partial: count, complete: () => 'Complete', finished: w => `Ended early · ${count(w)}`, missed: () => 'Missed',
  untracked: () => 'Not tracked in the old app', unsettled: () => 'Not settled yet', damaged: () => 'Saved data has a problem' };
const OFF = { rest: 'Rest', none: 'Open', skipped: 'Skipped', unknown: 'No record', unsettled: 'Not settled yet' };

export function weekScreen(v) {
  const thisWeek = v.from === mondayOf(v.today);
  const day = d => {
    const isToday = d.date === v.today, main = d.workouts[0], off = !main;
    const now = isToday ? html`<span class="now">Today</span>` : '', state = (text, kind = '') => (isToday || text ? html`<span class="state ${kind}">${now}${isToday && text ? ' · ' : ''}${text}</span>` : '');
    const item = (w, i) => { const good = ['complete', 'finished'].includes(w.status), kind = good ? 'good' : ['missed', 'damaged'].includes(w.status) ? 'alert' : '';
      return html`<a class="item ${tone(w.colorId)}" href="#day/${d.date}/${w.routineId}" data-status="${w.status}"><span class="tile">${icon('lift')}</span>
        <span class="what"><b>${w.name}</b>${i ? html`<span class="state ${kind}">${STATUS[w.status](w)}</span>` : state(STATUS[w.status](w), kind)}</span><span class="end ${good ? 'good' : ''}">${icon(good ? 'check' : 'right')}</span></a>`; };
    return html`<li class="day ${isToday ? 'today' : ''} ${off ? 'off tone-rest' : tone(main.colorId)}" data-date="${d.date}" ${isToday ? raw('aria-current="date"') : ''}>
      <div class="when"><span>${fmt(d.date, { weekday: 'short' })}</span><b>${fromKey(d.date).getDate()}</b></div>
      <div class="items">${off ? html`<div class="item" data-status="${d.value}"><span class="tile">${icon(d.value === 'rest' ? 'rest' : 'open')}</span><span class="what"><b>${OFF[d.value]}</b>${state(d.reason === 'repeat-miss' ? 'Workout still waiting' : '')}</span></div>` : d.workouts.map(item)}</div></li>`;
  };
  return { title: 'Week', tab: 'week',
    top: html`<div class="bar"><div class="brand">LiftBuddy</div><a class="icon-btn" href="#settings" aria-label="Settings" id="gear">${icon('gear')}</a></div>
      <div class="bar"><button class="icon-btn" id="prev" data-week="${addDays(v.from, -7)}" aria-label="Previous week">${icon('left')}</button>
        <h1 class="range">${thisWeek ? rangeLabel(v.from, v.today) : html`<button id="thisWeek" data-week="">${rangeLabel(v.from, v.today)}<small>Back to this week</small></button>`}</h1>
        <button class="icon-btn" id="next" data-week="${addDays(v.from, 7)}" aria-label="Next week">${icon('right')}</button></div>`,
    body: html`${v.problem ? trouble('The schedule couldn\'t be brought up to date', v.problem + '\nNothing was changed. Days from the last settled one on may be wrong.') : ''}<ol class="week">${v.days.map(day)}</ol>` };
}

/* ---------- Day: the plan and the last weights. Logging is slice 3.5 ---------- */
export function dayScreen(v) {
  const { done, total } = v.progress, away = dayDiff(v.today, v.date), when = away === 0 ? 'Today, ' : '';
  const card = s => {
    const label = html`<div class="slot-label">${s.num ? `${s.num} · ` : ''}${s.label}${s.required ? '' : ' (optional)'}</div>`;
    if (s.covered) return s.entries.map(e => html`<div class="move done"><div>${label}<b>${e.exerciseName}</b></div><div class="w">${entryWeight(e)}</div><span class="end">${icon('check')}</span></div>`);
    const a = s.current && s.alternatives.find(x => x.exerciseId === s.current.exerciseId);
    return html`<div class="move"><div>${label}<b>${a ? a.name : 'No exercise available'}</b></div>${a ? html`<div class="w">${a.last ? entryWeight(a.last) : '—'}<small>${a.last ? 'Last' : 'No weight yet'}</small></div>` : ''}</div>`;
  };
  return { title: v.name, tab: 'week',
    top: html`<div class="bar ${tone(v.colorId)}">${back(`#week/${v.date}`, 'Back to week')}<h1><small>${when}${fmt(v.date, { weekday: 'long', month: 'short', day: 'numeric' })}</small><span class="mark"></span>${v.name}</h1></div>
      ${total ? html`<div class="day-progress"><span>${done} of ${total} done</span><span class="bar-track"><i style="width:${Math.round(100 * done / total)}%"></i></span></div>` : ''}`,
    body: html`${v.skipped.length ? trouble('Some history was left out', `${v.skipped.length} saved record(s) have a problem, so they aren't used for the last weights here. Nothing was changed.`) : ''}
      ${v.slots.length ? v.slots.map(card) : html`<div class="card">This workout has no exercises yet.</div>`}<div class="card sub" id="noLogging">You can look here, but not log yet. Logging comes in the next preview.</div>` };
}
export const dayTrouble = (date, e) => ({ title: 'Workout', tab: 'week', top: html`<div class="bar">${back(`#week/${date}`, 'Back to week')}<h1>Workout</h1></div>`, body: trouble('This workout can\'t be shown', e.message) });

/* ---------- Plan, Library, History: what's saved, read-only, until their own slices ---------- */
const later = text => html`<div class="card sub">${text}</div>`;
export function planScreen(data) {
  const routine = new Map(data.routines.map(r => [r.id, r])), active = data.seqstate[0] && data.seqstate[0].sequenceId, plans = data.sequences.filter(s => !s.deleted);
  return { title: 'Plan', tab: 'plan', top: titled('Plan'), body: html`${plans.map(s => html`<div class="card"><b>${s.name}</b>${s.id === active ? html`<span class="sub"> · Active</span>` : ''}
    ${s.steps.map((x, i) => html`<div class="ex"><span>${i + 1}. ${x === 'rest' ? 'Rest' : x === 'none' ? 'Open' : (routine.get(x) || {}).name || 'Deleted workout'}</span></div>`)}</div>`)}${later(`${plans.length ? '' : 'No plan yet. '}Editing plans comes in a later preview.`)}` };
}
export function routinesView(routines, ex, weightOf) {
  return routines.map(r => html`<div class="card tone ${tone(r.colorId)}"><b>${r.name}</b>${r.slots.map(s => html`<div class="slot ${s.required ? '' : 'opt'}">
    <div class="slot-label">${s.num ? `${s.num} · ` : ''}${s.label}${s.required ? '' : ' (optional)'}</div>
    ${s.exerciseIds.map(id => html`<div class="ex"><span>${ex.has(id) ? ex.get(id).name : 'Missing exercise'}</span><span class="w">${weightOf(id)}</span></div>`)}</div>`)}</div>`);
}
export const libraryScreen = (data, memory) => ({ title: 'Library', tab: 'library', top: titled('Library'),
  body: html`${routinesView(data.routines.filter(r => !r.deleted), new Map(data.exercises.map(e => [e.id, e])), id => { const l = memory.lastWeight(id); return l ? entryWeight(l) : '—'; })}${later('Editing workouts comes in a later preview.')}` });
export const historyScreen = () => ({ title: 'History', tab: 'history', top: titled('History'), body: later('Past workouts will be listed here in a later preview. Everything logged is already being kept.') });

/* ---------- Settings: this device's data, backup and import ---------- */
export function settingsScreen({ meta, data, invalid }, readOnly) {
  const at = meta && meta.migratedFrom && Number.isFinite(meta.migratedFrom.at) ? new Date(meta.migratedFrom.at).toLocaleString() : 'unknown date';
  return { title: 'Settings', tab: 'week', top: html`<div class="bar">${back('#week', 'Back to week')}<h1>Settings</h1></div>`,
    body: html`${invalid.length ? html`<div class="card error"><b>${invalid.length} invalid record(s) set aside</b><ul>${invalid.map(q => html`<li>${q.store}: ${q.why}</li>`)}</ul></div>` : ''}
    <div class="card"><b>Backup</b><div class="sub">Saves everything on this device to a file.</div><button class="btn primary" id="dlV2">Download v2 backup</button></div>
    ${readOnly ? '' : html`<div class="card"><b>Import a different backup</b><div class="sub">Replaces the data on this device. You'll save and check a backup of it first.</div><button class="btn danger" id="reset">Replace with another backup…</button><div id="replaceStep"></div></div>`}
    <div class="card"><b>v2 data on this device</b><div class="sub">From ${(meta && meta.source) || 'v1'} on ${at} · schema v${meta ? meta.schemaVersion : '?'}</div>
      <div class="sub">${Object.entries(data).map(([k, v]) => `${v.length} ${k}`).join(' · ')}</div></div>` };
}
