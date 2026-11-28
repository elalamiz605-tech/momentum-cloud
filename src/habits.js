// Server-side port of the app's habit rules (js/logic.js), just enough to know
// what is due and what is done on a given local day. Dates are 'YYYY-MM-DD' keys.

export const addDays = (key, n) => {
  const [y, m, d] = key.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
};
export const weekday = (key) => { const [y, m, d] = key.split('-').map(Number); return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; }; // 0 = Monday
const startOfWeek = (key) => addDays(key, -weekday(key));
const startOfMonth = (key) => `${key.slice(0, 8)}01`;
const nextMonth = (key) => { const [y, m] = key.split('-').map(Number); return `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01`; };

/** Local "now" in a timezone: { key: 'YYYY-MM-DD', hm: 'HH:MM' }, honouring the app's day-start setting. */
/** Settings of a state, whether it is in clear or end-to-end encrypted (then from its digest). */
export const stateSettings = (s) => (s && s.enc && s.meta) ? s.meta : ((s && s.settings) || {});

export function localNow(tz, dayStart = 0, at = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(fmt.formatToParts(at).map((x) => [x.type, x.value]));
  let key = `${p.year}-${p.month}-${p.day}`;
  const hm = `${p.hour}:${p.minute}`;
  if (Number(p.hour) < (dayStart || 0)) key = addDays(key, -1);
  return { key, hm };
}

const valueOn = (h, k) => (h.log && h.log[k]) || 0;
export const isDone = (h, k) => valueOn(h, k) >= (h.target || 1) || (!!(h.mini && h.mini[k]) && valueOn(h, k) >= 1);
const isPaused = (h, k) => (h.pauses || []).some((p) => k >= p.from && (!p.to || k <= p.to));
const isVacation = (s, k) => ((s.settings && s.settings.vacations) || []).some((v) => k >= v.from && (!v.to || k <= v.to));
const isOff = (s, h, k) => !!(h.skips && h.skips[k]) || isPaused(h, k) || isVacation(s, k);
const isPeriodic = (h) => h.schedule?.type === 'weekly' || h.schedule?.type === 'monthly';

function intervalScheduled(h, k) {
  const n = Math.max(1, h.schedule.every || 2);
  if (isDone(h, k)) return true;
  for (let i = 1; i < n; i++) if (isDone(h, addDays(k, -i))) return false;
  return true;
}

export function isScheduled(s, h, k) {
  if (isOff(s, h, k)) return false;
  const t = h.schedule?.type || 'daily';
  if (t === 'days') return (h.schedule.days || []).includes(weekday(k));
  if (t === 'interval') return intervalScheduled(h, k);
  return true;
}

function periodBounds(h, k) {
  if (h.schedule.type === 'monthly') { const start = startOfMonth(k); return { start, end: addDays(nextMonth(start), -1), per: h.schedule.perMonth || 10 }; }
  const start = startOfWeek(k); return { start, end: addDays(start, 6), per: h.schedule.perWeek || 3 };
}
function periodState(s, h, k) {
  const { start, end, per } = periodBounds(h, k);
  let total = 0, off = 0, done = 0;
  for (let d = start; d <= end; d = addDays(d, 1)) { total++; if (isOff(s, h, d)) off++; if (isDone(h, d)) done++; }
  const need = off ? Math.max(0, Math.round(per * (total - off) / total)) : per;
  return { done, need };
}

export function isDueToday(s, h, k) {
  if (h.archived) return false;
  if (isOff(s, h, k)) return false;
  if (isPeriodic(h)) { const { done, need } = periodState(s, h, k); return done < need || isDone(h, k); }
  return isScheduled(s, h, k);
}

/** Current streak in days (non-periodic) or periods (weekly/monthly). */
export function currentStreak(s, h, k) {
  if (isPeriodic(h)) {
    let n = 0, cur = k;
    let p = periodState(s, h, cur);
    if (p.done < p.need) cur = addDays(periodBounds(h, cur).start, -1);
    while (n < 520) {
      const { start } = periodBounds(h, cur);
      if (addDays(start, 6) < (h.createdAt || '0000')) break;
      const st = periodState(s, h, cur);
      if (st.done < st.need) break;
      n++; cur = addDays(start, -1);
    }
    return n;
  }
  let d = k, n = 0;
  if (isScheduled(s, h, d) && !isDone(h, d)) d = addDays(d, -1);
  for (let i = 0; i < 3650; i++) {
    if (d < (h.createdAt || '0000')) break;
    if (isScheduled(s, h, d)) { if (isDone(h, d)) n++; else break; }
    d = addDays(d, -1);
  }
  return n;
}

/** Summary from the plaintext digest of an end-to-end encrypted state (see routes/data.js). */
function metaSummary(meta, k) {
  const plan = (meta.plan && meta.plan[k]) || { due: [], reminders: [] };
  const isToday = meta.today && meta.today.date === k;
  const names = isToday ? meta.today.left : plan.due;
  const remaining = names.map((n) => ({ id: 'n:' + n, name: n, reminders: plan.reminders.filter((r) => r.name === n).map((r) => r.time) }));
  const total = isToday ? meta.today.total : plan.due.length;
  const done = isToday ? meta.today.done : 0;
  return { total, done, remaining, bestStreak: meta.bestStreak || 0, perfect: isToday ? !!meta.today.perfect : false };
}

/** Today's summary for a state: due habits, done count, remaining names, best streak. */
export function daySummary(s, k) {
  if (s && s.enc && s.meta) return metaSummary(s.meta, k);
  const habits = (s.habits || []).filter((h) => !h.archived);
  const due = habits.filter((h) => isDueToday(s, h, k));
  const done = due.filter((h) => isDone(h, k));
  const best = habits.reduce((m, h) => Math.max(m, currentStreak(s, h, k)), 0);
  return { total: due.length, done: done.length, remaining: due.filter((h) => !isDone(h, k)), bestStreak: best, perfect: due.length > 0 && done.length === due.length };
}
