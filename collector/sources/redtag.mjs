// Source adapter: Red Tag (secure-res.redtag.ca), an agency that sells every big operator
// (Transat, Sunwing, Air Canada Vacations, WestJet, Sunquest...). Plain JSON/HTML, no login.
//
//   1. Family search (session): GET the search page (2 adults + children 10 and 7, every non-Cuba
//      sun destination, 7 nights, all-inclusive) -> session id + cookies; then POST
//      ajaxRefineSearchresults (rating "4" = min stars) and ajaxmorepage for the next pages
//      (10 rows per page, no server sort). Each row: exact family total with taxes, the real tour
//      operator, flights, room; extras: TrustYou score /100 + review count, hotel images, and a
//      +/- 3 day grid of the cheapest double-occupancy price per star level (feeds adults2).
//   2. Calendar (no session): cheapest double-occupancy price per day of a month for one hotel ->
//      adults2 day-by-day prices, and the cheapest days to family-search on the next run.
// A fresh session is opened for every search. A challenge/captcha/403 stops the source for the run.

import { ChallengeError, BudgetExceeded, HttpError } from '../lib/http.mjs';
import { compact, diffDays, eachDay, windowMonths, inWindow } from '../lib/dates.mjs';
import { canonicalCountry, reputationProblem } from '../lib/filters.mjs';

export const id = 'redtag';
export const name = 'Red Tag';

const BASE = 'https://secure-res.redtag.ca/vacations/';
const GW_NAME = { YUL: 'Montreal', YQB: 'Quebec' };
// Red Tag / Softvoyage destination ids of the sun destinations (no Cuba).
export const DESTS = [
  2, 24, 3049111, 17, 9, 156, 77, 7, 44, 69, // Mexique
  10, 710451, 73, 8, 12, 13, 14, 40, // République dominicaine
  18, 1843, 4244, 1341400, // Jamaïque
  25, 70, 29, 30, 36, 76, 62, 226, 27, 39, // Bahamas, Costa Rica, Aruba, Barbade, Sainte-Lucie, Curaçao, Turks, Panama, Antigua, St-Martin
];
// Country of each destination id, for rows that come without one.
const DEST_COUNTRY = {
  ...Object.fromEntries([2, 24, 3049111, 17, 9, 156, 77, 7, 44, 69].map(i => [i, 'Mexique'])),
  ...Object.fromEntries([10, 710451, 73, 8, 12, 13, 14, 40].map(i => [i, 'République dominicaine'])),
  ...Object.fromEntries([18, 1843, 4244, 1341400].map(i => [i, 'Jamaïque'])),
  25: 'Bahamas', 70: 'Costa Rica', 29: 'Aruba', 30: 'Barbade', 36: 'Sainte-Lucie', 76: 'Curaçao', 62: 'Îles Turques-et-Caïques', 226: 'Panama', 27: 'Antigua-et-Barbuda', 39: 'Saint-Martin',
};
// French names of the tour operators (Red Tag gives English names)
const OP_FR = { 'Transat Holidays': 'Vacances Transat', 'Air Canada Vacations': 'Vacances Air Canada', 'Sunwing Vacations': 'Vacances Sunwing', 'Sunquest Vacations': 'Vacances Sunquest', 'Westjet Vacations': 'Vacances WestJet', 'WestJet Vacations Quebec': 'Vacances WestJet Québec', 'Signature Vacances': 'Signature Vacances' };
export const operatorFr = n => (n ? OP_FR[n] ?? n : null);
const AI_CODES = new Set(['AI', 'FCTC', 'TI', 'TOUT INCLUS', 'ALL INCLUSIVE']);
const mealOf = code => (AI_CODES.has(String(code || '').toUpperCase()) ? 'AI' : String(code || ''));
const title = s => String(s || '').toLowerCase().replace(/(^|[\s\-'(/])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());

/** Red Tag search URL; with hotelId it reopens exactly that hotel, day and occupancy. */
export function searchUrl({ gateway, date, dest, hotelId, childAges = [] }) {
  const p = new URLSearchParams({
    dest_dep: String(dest), sentdest: hotelId ? 'Hotel' : 'Sud', gateway_dep: gateway, remember_dep: GW_NAME[gateway] ?? gateway,
    date: compact(date), duration: '7days', numberOfRooms: '1', numberOfAdults: '2', numberOfChildren: String(childAges.length),
  });
  for (const a of childAges) p.append('child[]', String(a));
  p.set('all_inclusive', 'y');
  p.set('date_format', 'Ymd');
  if (hotelId) { p.set('hotel_no', String(hotelId)); p.set('destType', 'hotel'); }
  p.set('alias', 'engine'); p.set('sentalias', 'api'); p.set('lang', 'fr');
  return `${BASE}search?${p}`;
}

export function buildBookUrl(hotel, { party, gateway, departDate }, cfg) {
  return searchUrl({ gateway, date: departDate, dest: hotel.ext?.loc ?? '', hotelId: hotel.hotelId, childAges: party === 'family4' ? cfg.parties.family4.childAges : [] });
}

export function parseSearchPage(html) {
  const m = html.match(/data-search="([^"]*)"/);
  if (!m) return null;
  const ds = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
  return { sid: ds?.session?.id, deptDate: ds?.searchParams?.departdate?.Ymd, operators: ds?.filter?.tour_operator || {} };
}

function hotelFrom(h, extras, cfg) {
  const ty = extras?.trustyouReviews?.[h.hotelId];
  const score = Number(ty?.summary?.score);
  return {
    name: title(h.hotelName),
    stars: Number(h.hotelRating),
    rating: score > 0 ? Math.round((score / 20) * 100) / 100 : null,
    reviewCount: score > 0 ? Number(ty.reviews_count) || 0 : null,
    ratingSource: score > 0 ? 'trustyou' : null,
    destination: h.location?.address?.city || null,
    destinationRank: 1,
    country: canonicalCountry(h.location?.address?.country || DEST_COUNTRY[h.hotelLocId], cfg),
    image: extras?.hotelImages?.[h.hotelId] || null,
    hotelUrl: null,
    adultsOnly: false,
    ext: { loc: String(h.hotelLocId ?? ''), sv: String(h.hotelId) },
  };
}

/**
 * Offers from one results page.
 *  family4: rows whose passengers are exactly 2 adults + the configured children, departing on
 *           the searched day (pricingInfo.total = family total with taxes).
 *  adults2: the +/- 3 day per-star grid (cheapest double-occupancy price per person, x 2).
 */
export function offersFromResults(json, { gateway, date, cfg, operators = {} }) {
  const pr = json?.packageResults || {};
  const extras = pr.extras || {};
  const ops = { ...operators, ...(extras.tourOperator || {}) };
  const kids = [...cfg.parties.family4.childAges].sort((a, b) => a - b);
  const out = [];
  for (const row of pr.rows || []) {
    const p = row.package, pi = row.rateInfo?.pricingInfo;
    if (!p?.hotel || !pi) continue;
    const pax = pi.passengers || {};
    const childAges = Object.entries(pax).filter(([k]) => /^C\d+$/.test(k)).flatMap(([k, v]) => Array(Number(v.quantity) || 1).fill(Number(k.slice(1)))).sort((a, b) => a - b);
    const exact = Number(pax.ADT?.quantity) === cfg.parties.family4.adults && JSON.stringify(childAges) === JSON.stringify(kids) && p.depDate === date && Number(p.duration) === cfg.nights;
    if (!exact || !(Number(pi.total) > 0)) continue;
    out.push({
      party: 'family4', source: id, hotelId: String(p.hotel.hotelId), group: String(p.hotel.hotelLocId ?? ''), gateway, departDate: date, nights: cfg.nights,
      mealPlan: mealOf(row.rateInfo?.attr?.mealtypeCode), priceTotal: Math.round(Number(pi.total) * 100) / 100,
      operator: operatorFr(ops[p.touroptCode] || p.touroptCode || null),
      hotel: hotelFrom(p.hotel, extras, cfg),
    });
  }
  for (const d of extras.priceMatrics?.detail || []) {
    const day = d.dateFormat?.['Y-m-d'] || `${d.date.slice(0, 4)}-${d.date.slice(4, 6)}-${d.date.slice(6, 8)}`;
    for (const cell of d.rating || []) {
      if (!cell || cell === '---' || !(cell.min_price > 0) || !cell.hotel?.id) continue;
      out.push({
        party: 'adults2', source: id, hotelId: String(cell.hotel.id), group: 'grid', gateway, departDate: day, nights: Number(cell.hotel.duration) || cfg.nights,
        mealPlan: /tout inclus|all inclusive/i.test(cell.hotel.meal_plan || '') ? 'AI' : cell.hotel.meal_plan, priceTotal: Number(cell.min_price) * 2, operator: null,
        hotel: { ...gridHotel(cell, extras) },
      });
    }
  }
  return out;
}

function gridHotel(cell, extras) {
  const ty = extras?.trustyouReviews?.[cell.hotel.id];
  const score = Number(ty?.summary?.score);
  return {
    name: title(cell.hotel.name), stars: Number(cell.value),
    rating: score > 0 ? Math.round((score / 20) * 100) / 100 : null, reviewCount: score > 0 ? Number(ty.reviews_count) || 0 : null, ratingSource: score > 0 ? 'trustyou' : null,
    destination: cell.hotel.destination || null, destinationRank: 0, country: null, image: extras?.hotelImages?.[cell.hotel.id] || null, hotelUrl: null, adultsOnly: false,
    ext: { sv: String(cell.hotel.id) }, partial: true,
  };
}

/**
 * Grid offers only carry a hotel id, name, stars and destination: complete them with what the
 * rows of this run or the stored catalog know (country, booking destination id, TrustYou).
 * Offers whose hotel stays unknown are dropped (they could not be linked or filtered by country).
 */
export function completeGridOffers(offers, catalog = {}) {
  const known = new Map();
  for (const [ref, h] of Object.entries(catalog)) if (ref.startsWith(id + ':')) known.set(ref.slice(id.length + 1), h);
  for (const o of offers) if (o.party === 'family4') known.set(o.hotelId, { ...o.hotel, hotelId: o.hotelId });
  const out = [];
  let dropped = 0;
  for (const o of offers) {
    if (!o.hotel.partial) { out.push(o); continue; }
    const k = known.get(o.hotelId);
    if (!k?.country || !k?.ext?.loc) { dropped++; continue; }
    const { partial, ...h } = o.hotel;
    out.push({ ...o, hotel: { ...h, name: k.name || h.name, country: k.country, destination: k.destination || h.destination, image: h.image || k.image || null,
      rating: h.rating ?? k.rating ?? null, reviewCount: h.rating != null ? h.reviewCount : k.reviewCount ?? null, ratingSource: h.rating != null ? h.ratingSource : k.ratingSource ?? null,
      ext: { ...k.ext, ...h.ext } } });
  }
  return { offers: out, dropped };
}

/** adults2 offers from a per-hotel calendar (one entry per day of the month). */
export function offersFromCalendar(json, { gateway, hotel, cfg }) {
  const out = [];
  for (const [day, v] of Object.entries(json?.deals || {})) {
    let dj = {};
    try { dj = JSON.parse(v.dealJson || '{}'); } catch { /* ignore */ }
    if (String(dj.HotelID ?? hotel.hotelId) !== String(hotel.hotelId)) continue;
    const price = Number(v.price || dj.TotalPrice);
    if (!(price > 0) || !inWindow(day, cfg.window)) continue;
    out.push({
      party: 'adults2', source: id, hotelId: String(hotel.hotelId), group: 'cal', gateway, departDate: day, nights: Number(dj.Duration) || cfg.nights,
      mealPlan: mealOf(dj.MealType), priceTotal: price * 2, operator: null,
      hotel: { ...hotel.record, destinationRank: 0 },
    });
  }
  return out;
}

/** Departure days to family-search this run, per gateway. */
export function pickSearchDates({ cfg, gateway, n, runCount, state, day, refreshDates = [] }) {
  const days = eachDay(cfg.window.bufferStart, cfg.window.bufferEnd).filter(d => d >= day);
  const recent = d => { const t = state.searched?.[`${gateway}|${d}`]; return t && diffDays(day, t) < 1; };
  const picks = [];
  const add = d => { if (d && !picks.includes(d) && !recent(d) && picks.length < n) picks.push(d); };
  for (const d of refreshDates.slice(0, Math.ceil(n / 3))) add(d);
  // cheapest days seen in the calendars of the previous run
  for (const c of (state.cheapDays?.[gateway] || []).slice(0, Math.ceil(n / 3))) add(c);
  // rotating grid for coverage (the +/- 3 day price grid fills the days between)
  const step = Math.max(1, Math.floor(days.length / Math.max(1, n - picks.length)));
  const offset = runCount % step;
  const grid = days.filter((_, i) => i % step === offset);
  const core = grid.filter(d => d >= cfg.window.coreStart && d <= cfg.window.coreEnd);
  for (const d of [...core, ...grid]) add(d);
  return picks.sort();
}

export async function collect(ctx) {
  const offers = [];
  const stats = { searches: 0, pages: 0, calendars: 0, familyRows: 0 };
  const finish = () => {
    const done = completeGridOffers(offers, ctx.catalog);
    stats.gridDroppedUnknownHotel = done.dropped;
    return done.offers;
  };
  try {
    await collectInto(ctx, offers, stats);
  } catch (e) {
    if (!(e instanceof BudgetExceeded)) throw Object.assign(e, { partialOffers: finish(), stats });
    ctx.log('  request budget reached');
  }
  return { offers: finish(), stats };
}

async function collectInto({ http, cfg, state, log, day, runCount = 0, hints = {} }, offers, stats) {
  const rcfg = cfg.sources.redtag;
  http.setHostInterval(new URL(BASE).host, rcfg.intervalMs);
  state.searched ??= {};
  state.calendars ??= {};
  const kids = cfg.parties.family4.childAges;
  const destList = (rcfg.destinations || DESTS).join(',');
  const budget0 = http.remaining;
  const calendarReserve = Math.floor(budget0 * rcfg.calendarShare);
  const perSearch = 1 + rcfg.pagesPerSearch;
  const nPerGw = Math.max(1, Math.floor((budget0 - calendarReserve) / perSearch / cfg.gateways.length));

  async function familySearch(gateway, date) {
    const jar = new Map();
    const keep = r => { for (const c of r.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1)); } };
    const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const url = searchUrl({ gateway, date, dest: destList, childAges: kids });
    const page = await http.request(url, { accept: 'text/html,application/xhtml+xml' });
    keep(page);
    const s = parseSearchPage(page.body);
    if (!s?.sid) {
      if (/captcha|arkose|incapsula/i.test(page.body.slice(0, 50000)) && !/data-search=/.test(page.body)) throw new ChallengeError('Red Tag served a challenge instead of the search page');
      throw new Error(`no search session for ${gateway} ${date}`);
    }
    stats.searches++;
    state.searched[`${gateway}|${date}`] = day;
    const filter = { hotel: { text: '', value: '' }, allInclusive: true, duration: null, deptDate: s.deptDate || compact(date), pkgOpt: [], tourOpt: [], priceSeq: -1, rating: String(cfg.minStars) };
    const found = [];
    let totalPage = Infinity;
    for (let pg = 0; pg < rcfg.maxPagesPerSearch && pg < totalPage; pg++) {
      const path = pg === 0 ? 'search/ajaxRefineSearchresults' : 'search/ajaxmorepage';
      const body = pg === 0 ? { sid: s.sid, filter, token: null } : { sid: s.sid, page: pg, token: null };
      const r = await http.request(BASE + path, { method: 'POST', redirect: 'manual', accept: 'application/json, text/javascript, */*', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', Cookie: cookie(), Referer: url, 'X-Requested-With': 'XMLHttpRequest' } });
      keep(r);
      if (r.status >= 300) throw new Error(`${path} answered ${r.status} ${r.headers.get('location') || ''}`);
      let j;
      try { j = JSON.parse(r.body); } catch { throw new Error(`${path}: not JSON`); }
      stats.pages++;
      const pr = j.packageResults || {};
      totalPage = Number(pr.pagination?.totalPage) || 0;
      const got = offersFromResults(j, { gateway, date, cfg, operators: s.operators });
      offers.push(...got);
      const fam = got.filter(o => o.party === 'family4');
      found.push(...fam);
      stats.familyRows += fam.length;
      if (!(pr.rows || []).length) break;
      // pages beyond pagesPerSearch only while they still bring listable family totals
      if (pg + 1 >= rcfg.pagesPerSearch && !fam.some(o => o.priceTotal <= cfg.family.maxShown)) break;
    }
    return found;
  }

  // ---- 1) family searches on the chosen days ---------------------------------------------
  const watch = new Map(); // hotels worth a calendar: best family total per gateway+hotel
  const refreshByGw = {};
  for (const d of hints.publishedFamily || []) if (d.source === id && d.lastSeen !== day) (refreshByGw[d.gateway] ??= []).push(d);
  const plan = [];
  for (const gw of cfg.gateways) {
    const refreshDates = [...new Set((refreshByGw[gw] || []).sort((a, b) => a.price - b.price).map(d => d.departDate))];
    for (const date of pickSearchDates({ cfg, gateway: gw, n: nPerGw, runCount, state, day, refreshDates })) plan.push({ gw, date });
  }
  // alternate gateways so a short budget still covers both
  plan.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.gw.localeCompare(b.gw)));
  const order = [];
  const byGw = Object.fromEntries(cfg.gateways.map(g => [g, plan.filter(p => p.gw === g)]));
  for (let i = 0; order.length < plan.length; i++) for (const g of cfg.gateways) if (byGw[g][i]) order.push(byGw[g][i]);
  log(`  family searches planned: ${order.map(p => `${p.gw} ${p.date.slice(5)}`).join(', ')}`);
  for (const { gw, date } of order) {
    if (http.remaining - calendarReserve < perSearch) break;
    try {
      for (const o of await familySearch(gw, date)) {
        const ok = o.hotel.stars >= cfg.minStars && !reputationProblem(o.hotel.rating, o.hotel.reviewCount, cfg) && o.hotel.country;
        if (!ok) continue;
        const k = `${gw}|${o.hotelId}`;
        if (!watch.has(k) || o.priceTotal < watch.get(k).price) watch.set(k, { gw, hotelId: o.hotelId, price: o.priceTotal, record: { ...o.hotel }, rated: o.hotel.rating != null });
      }
    } catch (e) {
      if (e instanceof ChallengeError || e instanceof BudgetExceeded) throw e;
      if (e instanceof HttpError && e.status === 403) throw new ChallengeError(e.message);
      log(`  search ${gw} ${date} failed: ${e.message}`);
    }
  }

  // ---- 2) calendars of the best hotels (adults2 per day + cheapest days for next run) -------
  const months = windowMonths(cfg.window).filter(m => m.end >= day);
  const watchList = [...watch.values()].sort((a, b) => (b.rated - a.rated) || a.price - b.price);
  const calTasks = [];
  for (const w of watchList.slice(0, rcfg.calendarHotels)) for (const m of months) {
    const key = `${w.gw}|${w.hotelId}|${m.month}`;
    const last = state.calendars[key];
    calTasks.push({ ...w, month: m.month, key, last: last ?? '' });
  }
  calTasks.sort((a, b) => (a.last < b.last ? -1 : a.last > b.last ? 1 : a.price - b.price));
  const cheap = {};
  for (const t of calTasks) {
    if (http.remaining <= 0) break;
    if (t.last === day) continue;
    const q = new URLSearchParams({ gateway: t.gw, hotel_id: t.hotelId, destination_id: t.record.ext.loc, duration: '7days', date: `${t.month}-01`, filter_stars: '', all_inclusive: '1', lang: 'fr' });
    try {
      const j = await http.json(`${BASE}engine/calendar/?${q}`);
      stats.calendars++;
      state.calendars[t.key] = day;
      const got = offersFromCalendar(j, { gateway: t.gw, hotel: { hotelId: t.hotelId, record: t.record }, cfg });
      offers.push(...got);
      for (const o of got) (cheap[t.gw] ??= []).push({ date: o.departDate, pp: o.priceTotal / 2 });
    } catch (e) {
      if (e instanceof ChallengeError || e instanceof BudgetExceeded) throw e;
      log(`  calendar ${t.key} failed: ${e.message}`);
    }
  }
  // remember the cheapest days (lowest average over the watched hotels) for the next run
  state.cheapDays ??= {};
  for (const [gw, list] of Object.entries(cheap)) {
    const byDay = new Map();
    for (const x of list) { const a = byDay.get(x.date) || []; a.push(x.pp); byDay.set(x.date, a); }
    state.cheapDays[gw] = [...byDay].map(([d, a]) => [d, a.reduce((s, v) => s + v, 0) / a.length]).sort((a, b) => a[1] - b[1]).slice(0, 8).map(([d]) => d);
  }
  for (const [k, v] of Object.entries(state.searched)) if (diffDays(day, v) > 14) delete state.searched[k];
  for (const [k, v] of Object.entries(state.calendars)) if (diffDays(day, v) > 14) delete state.calendars[k];
}

