// Price history, per-deal summary, flags and alerts. Everything here is pure (no I/O) so it
// can be tested with fixtures.
//
// Stored entry per deal key (data/history.json -> deals[key]):
//   { s: [[YYYY-MM-DD, price], ...]  one point per change of price (never two points per day)
//     f: firstSeen, l: lastSeen }
import { addDays, diffDays } from './dates.mjs';

const PARTIES = new Set(['family4', 'adults2']);

/** Deal key: party + source + hotel + gateway + departure date + nights. URL-safe. */
export function dealKey({ party, source, hotelId, gateway, departDate, nights }) {
  const clean = s => String(s).replace(/[^A-Za-z0-9-]/g, '-');
  return `${party}_${clean(source)}_${clean(hotelId)}_${gateway}_${departDate}_${nights}n`;
}
export function parseKey(key) {
  const m = /^([a-z0-9]+)_([A-Za-z0-9-]+)_([A-Za-z0-9-]+)_([A-Z]{3})_(\d{4}-\d{2}-\d{2})_(\d+)n$/.exec(key);
  if (!m || !PARTIES.has(m[1])) return null;
  return { party: m[1], source: m[2], hotelId: m[3], gateway: m[4], departDate: m[5], nights: Number(m[6]) };
}

/**
 * Adds one observation. Same-day re-runs overwrite today's point instead of adding one, and
 * drop it again if the price came back to the previous day's value.
 */
export function recordObservation(entry, price, day) {
  price = Math.round(price * 100) / 100;
  if (!entry) return { s: [[day, price]], f: day, l: day };
  const s = entry.s.map(p => [...p]);
  const last = s[s.length - 1];
  if (last[0] === day) {
    if (last[1] !== price) {
      if (s.length >= 2 && s[s.length - 2][1] === price) s.pop();
      else last[1] = price;
    }
  } else if (day > last[0] && last[1] !== price) {
    s.push([day, price]);
  }
  return { s, f: entry.f ?? s[0][0], l: day > (entry.l ?? '') ? day : entry.l };
}

/** History block for the output + the current price. */
export function summarize(entry) {
  const s = entry.s;
  const n = s.length;
  const current = s[n - 1][1];
  let low = s[0];
  for (const p of s) if (p[1] < low[1]) low = p;
  let j = -1;
  for (let i = n - 2; i >= 0; i--) if (s[i][1] < current) { j = i; break; }
  const lowestSince = j === -1 ? entry.f : j === n - 2 ? null : s[j + 1][0];
  return {
    current,
    firstSeen: entry.f,
    lastSeen: entry.l,
    previousPrice: n >= 2 ? s[n - 2][1] : null,
    lowestEver: { price: low[1], date: low[0] },
    lowestSince,
    series: s,
  };
}

/**
 * Flags for a deal on `day`.
 *  lowest-ever : current price strictly below every earlier observation (>= 2 points)
 *  price-drop  : down >= dropPct or >= dropAbs vs the previous observation, change within dropRecentDays
 *  new         : first seen today, except on the very first run day
 *  under-budget: family4 total <= budget
 */
export function computeFlags(entry, { party, day, trackingSince, cfg }) {
  const flags = [];
  const s = entry.s, n = s.length, cur = s[n - 1][1];
  if (n >= 2 && s.slice(0, -1).every(p => cur < p[1])) flags.push('lowest-ever');
  if (n >= 2) {
    const prev = s[n - 2][1], drop = prev - cur;
    if (drop > 0 && (drop >= cfg.flags.dropAbs || drop / prev >= cfg.flags.dropPct) && diffDays(day, s[n - 1][0]) <= cfg.flags.dropRecentDays) flags.push('price-drop');
  }
  if (entry.f === day && day !== trackingSince) flags.push('new');
  if (party === 'family4' && cur <= cfg.family.budget) flags.push('under-budget');
  return flags;
}

const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
export const frDate = d => `${Number(d.slice(8, 10))}${d.slice(8, 10) === '01' ? 'er' : ''} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
export const money = n => `${Math.round(n).toLocaleString('fr-CA').replace(/\u202f|\u00a0/g, ' ')} $`;
const GW = { YUL: 'Montréal', YQB: 'Québec' };

/** Words used in alert messages: who travels and what the deal is. */
export function describeDeal(deal) {
  return {
    who: deal.party === 'family4' ? 'la famille (2 adultes, 2 enfants)' : '2 adultes',
    what: `${deal.hotel.name} (${deal.hotel.destination}), départ de ${GW[deal.gateway] ?? deal.gateway} le ${frDate(deal.departDate)}`,
  };
}

/**
 * Alerts generated on `day` for one published deal (pure function of the stored history, so a
 * second run on the same day regenerates exactly the same set).
 */
export function alertsFor(deal, entry, { day, trackingSince, cfg }) {
  if (day === trackingSince) return []; // first run ever: everything is new, nothing to compare
  const s = entry.s, n = s.length, cur = s[n - 1][1];
  const changedToday = s[n - 1][0] === day;
  const prev = n >= 2 ? s[n - 2][1] : null;
  const { who, what } = describeDeal(deal);
  const out = [];
  const mk = (type, message) => ({ type, dealId: deal.id, date: day, message });
  if (changedToday && n >= 2 && s.slice(0, -1).every(p => cur < p[1])) {
    out.push(mk('lowest-ever', `Plus bas prix jamais vu : ${what}, ${money(cur)} pour ${who} (avant ${money(prev)}).`));
  } else if (changedToday && prev != null && prev - cur > 0 && (prev - cur >= cfg.alerts.dropAbs || (prev - cur) / prev >= cfg.alerts.dropPct)) {
    out.push(mk('price-drop', `Baisse de prix : ${what}, ${money(prev)} → ${money(cur)} pour ${who} (−${money(prev - cur)}).`));
  }
  if (deal.party === 'family4' && cur <= cfg.family.budget) {
    const becameUnder = (changedToday && prev != null && prev > cfg.family.budget) || (entry.f === day && n === 1);
    if (becameUnder) out.push(mk('new-under-budget', `Sous le budget de ${money(cfg.family.budget)} : ${what}, ${money(cur)} pour ${who}.`));
  }
  return out;
}

/** Replaces today's alerts with `todays`, keeps the last keepDays days, newest first. */
export function mergeAlerts(stored, todays, { day, cfg }) {
  const oldest = addDays(day, -(cfg.alerts.keepDays - 1));
  const kept = (stored ?? []).filter(a => a.date !== day && a.date >= oldest);
  const seen = new Set();
  const all = [...todays, ...kept].filter(a => {
    const id = `${a.type}|${a.dealId}|${a.date}|${a.url ?? ''}`; // general alerts (no deal) differ by their link
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return all.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/** Removes deals whose departure has passed or that have not been seen for pruneUnseenDays. */
export function pruneHistory(deals, { day, cfg }) {
  const minSeen = addDays(day, -cfg.history.pruneUnseenDays);
  const out = {};
  for (const [k, e] of Object.entries(deals)) {
    const p = parseKey(k);
    if (!p || p.departDate < day || (e.l ?? e.f) < minSeen) continue;
    out[k] = e;
  }
  return out;
}
