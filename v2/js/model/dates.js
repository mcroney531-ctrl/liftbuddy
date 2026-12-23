// Local calendar dates as 'YYYY-MM-DD' strings. Pure helpers; callers pass "today".
export const pad = n => String(n).padStart(2, '0');
export const toKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export function fromKey(k) { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); }
export function addDays(k, n) { const d = fromKey(k); d.setDate(d.getDate() + n); return toKey(d); }
// whole days from a to b (noon, so a daylight-saving change can't shift the count)
export const dayDiff = (a, b) => Math.round((fromKey(b).setHours(12) - fromKey(a).setHours(12)) / 864e5);
export const isDateKey = k => typeof k === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(k) && toKey(fromKey(k)) === k;
// Monday = 0 … Sunday = 6 (v1's cycle "Day 1" is Monday).
export function weekdayIndex(k) { const g = fromKey(k).getDay(); return g === 0 ? 6 : g - 1; }
