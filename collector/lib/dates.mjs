// Date helpers. All dates are plain 'YYYY-MM-DD' strings handled in UTC, so results do not
// depend on the machine's time zone.

const DAY = 86400000;

export function toDate(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
export function ymd(date) {
  return date.toISOString().slice(0, 10);
}
export function addDays(s, n) {
  return ymd(new Date(toDate(s).getTime() + n * DAY));
}
export function diffDays(a, b) {
  // a - b in whole days
  return Math.round((toDate(a) - toDate(b)) / DAY);
}
export function todayLocal(now = new Date()) {
  // The "observation day" is the local calendar day of the machine running the collector
  // (Quebec users run it on Eastern time; GitHub Actions runs in UTC - both are fine as long as
  // runs of the same day share the date).
  const tz = process.env.DEALS_TZ || 'America/Toronto';
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    return ymd(now);
  }
}
export function compact(s) {
  return s.replaceAll('-', ''); // 2027-07-06 -> 20270706
}
export function fromCompact(s) {
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}
export function ddmmyyyy(s) {
  return `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;
}
export function eachDay(start, end) {
  const out = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Where a departure date falls: 'core', 'buffer' or null (outside, not collected). */
export function windowPosition(date, w) {
  if (!date || date < w.bufferStart || date > w.bufferEnd) return null;
  if (date >= w.coreStart && date <= w.coreEnd) return 'core';
  return 'buffer';
}
export function inWindow(date, w) {
  return windowPosition(date, w) !== null;
}

/** Months (YYYY-MM) touched by the collection window, with the clipped date range of each. */
export function windowMonths(w) {
  const out = [];
  let start = w.bufferStart;
  while (start <= w.bufferEnd) {
    const month = start.slice(0, 7);
    const nextMonth = ymd(new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 1)));
    const end = addDays(nextMonth, -1) < w.bufferEnd ? addDays(nextMonth, -1) : w.bufferEnd;
    out.push({ month, start, end });
    start = nextMonth;
  }
  return out;
}

/**
 * Grid of departure days to query so that, with a +/- 2 day price strip, the whole window is
 * covered. `offset` (0..step-1) shifts the grid between runs so that every day eventually gets
 * an exact query.
 */
export function gridDates(w, step = 5, offset = 0) {
  const days = eachDay(w.bufferStart, w.bufferEnd);
  const half = Math.floor(step / 2);
  const out = [];
  for (let i = (half + offset) % step; i < days.length; i += step) out.push(days[i]);
  // keep both ends covered when the offset pushed the first/last point too far in
  if (out.length && diffDays(out[0], w.bufferStart) > half) out.unshift(days[Math.min(half, days.length - 1)]);
  if (out.length && diffDays(w.bufferEnd, out[out.length - 1]) > half) out.push(days[Math.max(0, days.length - 1 - half)]);
  return [...new Set(out)].sort();
}
