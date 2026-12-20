// Source adapter: Red Tag (secure-res.redtag.ca), an agency that sells every big operator
// (Transat, Sunwing, Air Canada Vacations, WestJet, Sunquest...). Plain JSON/HTML, no login.
//
// Red Tag's search results are a cached feed: the price shown there is not always the price you
// can book. When a visitor clicks "Continuer" on the hotel page, the site calls a verification
// endpoint that re-prices the package live with the tour operator (Sunquest packages were up to
// +43 % on 2026-12-19, others moved by a few dollars). So this adapter only ever PUBLISHES a price
// that went through that same verification, for that exact hotel, day, gateway and family:
//
//   1. Search (session): GET the search page (2 adults + children 10 and 7, every non-Cuba sun
//      destination, 7 nights, all-inclusive) -> session id; POST ajaxRefineSearchresults (rating
//      "4" = min stars) and ajaxmorepage (10 rows per page). The rows are UNVERIFIED feed prices:
//      they are kept in this source's state as candidates, never returned as offers.
//   2. Verification (same session, 2 requests per hotel): GET search/hotel?sid&hotel_id (the hotel
//      page: every room/operator option with its seq), then GET verify/ajaxvfresults?sid&hotel_id
//      &rid=<seq>&token=null, exactly what the "Continuer" button does. Its cartResult holds the
//      live total for the 4, taxes included. The flow stops there: the payment page is never
//      opened, nothing is booked or held, no personal data is sent.
//   3. Queue: the best candidates (best per hotel first, cheapest first) and the published Red Tag
//      deals whose verification is getting old are verified in later runs, grouped by gateway and
//      day (1 search page opens a session, then 2 requests per hotel). A few published family deals
//      of other sources (Air Canada Vacations) whose hotel Red Tag sells are verified too
//      (crossCheckPerRun): the same hotel and day priced here gives the cross-source comparison.
// Only verified family totals are returned as offers (they feed history, byDay and alerts). Red
// Tag gives no verified two-adult prices: its calendars and +/- 3 day grid are only used to pick
// the cheap days to search. A challenge/captcha/403 stops the source for the run.

import { ChallengeError, BudgetExceeded, HttpError } from '../lib/http.mjs';
import { compact, diffDays, eachDay } from '../lib/dates.mjs';
import { canonicalCountry, rejectReason } from '../lib/filters.mjs';
import { dealKey } from '../lib/history.mjs';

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
const OP_FR = { 'Transat Holidays': 'Vacances Transat', 'Air Canada Vacations': 'Vacances Air Canada', 'Sunwing Vacations': 'Vacances Sunwing', 'Sunquest Vacations': 'Vacances Sunquest', Sunquest: 'Vacances Sunquest', 'Westjet Vacations': 'Vacances WestJet', 'WestJet Vacations': 'Vacances WestJet', 'WestJet Vacations Quebec': 'Vacances WestJet Québec', 'Signature Vacances': 'Signature Vacances' };
export const operatorFr = n => (n ? OP_FR[n] ?? n : null);
const AI_CODES = new Set(['AI', 'FCTC', 'TI', 'TOUT INCLUS', 'ALL INCLUSIVE']);
const mealOf = code => (AI_CODES.has(String(code || '').toUpperCase()) ? 'AI' : String(code || ''));
const title = s => String(s || '').toLowerCase().replace(/(^|[\s\-'(/])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
const round2 = n => Math.round(n * 100) / 100;
const unescapeHtml = s => s.replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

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
  const ds = JSON.parse(unescapeHtml(m[1]));
  return { sid: ds?.session?.id, deptDate: ds?.searchParams?.departdate?.Ymd, operators: ds?.filter?.tour_operator || {} };
}

/**
 * Hotel page (search/hotel?sid&hotel_id): every package option of that hotel for the session's
 * day and occupancy, with the seq the verification call needs. null when it is not a hotel page.
 * arkose: true when the site switched its captcha on (the verification would then need a token).
 */
export function parseHotelPage(html) {
  const div = html.match(/<div[^>]*\bid="page"[^>]*>/)?.[0];
  if (!div || !/data-page="hotel"/.test(div)) return null;
  const m = div.match(/data-search="([^"]*)"/);
  if (!m) return null;
  const ds = JSON.parse(unescapeHtml(m[1]));
  const vl = div.match(/data-verifylink=(['"])([^'"]*)\1/)?.[2];
  const options = (ds?.packageResults?.rows || []).map(r => ({
    seq: r.package?.attr?.seq, op: r.package?.touroptCode ?? null, depDate: r.package?.depDate, nights: Number(r.package?.duration),
    total: Number(r.rateInfo?.pricingInfo?.total), room: r.rateInfo?.attr?.roomDescription ?? null,
  })).filter(o => o.seq != null && o.total > 0).sort((a, b) => a.total - b.total);
  return {
    sid: ds?.session?.id ?? null,
    verifyLink: vl ? unescapeHtml(vl) : null,
    arkose: /ARKOSE_FEATURE\s*=\s*[1-9]/.test(html),
    options,
    operators: ds?.packageResults?.extras?.tourOperator || {},
  };
}

/**
 * Result of the verification call (verify/ajaxvfresults).
 *   { ok: true, total, operator, depDate, nights, mealPlan, room, alert }  live price, exact party
 *   { ok: false, unavailable: true, code }  the operator no longer sells that option
 *   { ok: false, code|reason }              anything else (session expired, other party...)
 */
export function parseVerify(json, { date, hotelId, cfg }) {
  if (!json || typeof json !== 'object') return { ok: false, reason: 'not JSON' };
  if (json.error) {
    const code = String(json.error.code ?? '');
    return { ok: false, unavailable: /^V\d+/.test(code), code };
  }
  const p = json.cartResult?.products;
  const pi = p?.rateInfo?.pricingInfo;
  if (!p?.package || !pi) return { ok: false, reason: 'no cart' };
  const pax = pi.passengers || {};
  const kids = Object.entries(pax).filter(([k]) => /^C\d+$/.test(k)).flatMap(([k, v]) => Array(Number(v.quantity) || 1).fill(Number(k.slice(1)))).sort((a, b) => a - b);
  const want = [...cfg.parties.family4.childAges].sort((a, b) => a - b);
  if (Number(pax.ADT?.quantity) !== cfg.parties.family4.adults || JSON.stringify(kids) !== JSON.stringify(want)) return { ok: false, reason: 'other party' };
  if (p.package.depDate !== date || Number(p.package.duration) !== cfg.nights) return { ok: false, reason: 'other day' };
  if (hotelId != null && p.package.hotel?.hotelId != null && String(p.package.hotel.hotelId) !== String(hotelId)) return { ok: false, reason: 'other hotel' };
  const total = Number(pi.total);
  if (!(total > 0)) return { ok: false, reason: 'no price' };
  const ops = json.extras?.tourOperator || {};
  return {
    ok: true, total: round2(total), operator: operatorFr(ops[p.package.touroptCode] || p.package.touroptCode || null), opCode: p.package.touroptCode ?? null,
    depDate: p.package.depDate, nights: Number(p.package.duration), mealPlan: mealOf(p.rateInfo?.attr?.mealtypeCode),
    room: p.rateInfo?.attr?.roomDescription ?? null, alert: p.rateInfo?.priceAlert ?? null,
  };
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
 * Family rows of one results page, as UNVERIFIED candidates (feed prices): rows whose passengers
 * are exactly 2 adults + the configured children, departing on the searched day.
 * Shape of a normalized offer plus opCode; never published as such.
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
      mealPlan: mealOf(row.rateInfo?.attr?.mealtypeCode), priceTotal: round2(Number(pi.total)),
      operator: operatorFr(ops[p.touroptCode] || p.touroptCode || null), opCode: p.touroptCode ?? null,
      hotel: hotelFrom(p.hotel, extras, cfg),
    });
  }
  return out;
}

/** Cheapest 4*+ double-occupancy price per person per day from the +/- 3 day grid (date picking only). */
export function gridDayPrices(json, cfg) {
  const out = {};
  for (const d of json?.packageResults?.extras?.priceMatrics?.detail || []) {
    const day = d.dateFormat?.['Y-m-d'] || `${d.date.slice(0, 4)}-${d.date.slice(4, 6)}-${d.date.slice(6, 8)}`;
    for (const cell of d.rating || []) {
      if (!cell || cell === '---' || !(cell.min_price > 0) || !(Number(cell.value) >= cfg.minStars)) continue;
      out[day] = Math.min(out[day] ?? Infinity, Number(cell.min_price));
    }
  }
  return out;
}

/** Departure days to family-search this run, per gateway: cheap days from the grid, then a rotating grid. */
export function pickSearchDates({ cfg, gateway, n, runCount, state, day }) {
  const days = eachDay(cfg.window.bufferStart, cfg.window.bufferEnd).filter(d => d >= day);
  const recent = d => { const t = state.searched?.[`${gateway}|${d}`]; return t && diffDays(day, t) < 1; };
  const picks = [];
  const add = d => { if (d && !picks.includes(d) && !recent(d) && picks.length < n) picks.push(d); };
  // cheapest days seen in the price grids of earlier runs
  for (const c of (state.cheapDays?.[gateway] || []).filter(d => d >= day).slice(0, Math.ceil(n / 3))) add(c);
  // rotating grid for coverage (the +/- 3 day price grid fills the days between)
  const step = Math.max(1, Math.floor(days.length / Math.max(1, n - picks.length)));
  const offset = runCount % step;
  const grid = days.filter((_, i) => i % step === offset);
  const core = grid.filter(d => d >= cfg.window.coreStart && d <= cfg.window.coreEnd);
  for (const d of [...core, ...grid]) add(d);
  // grid days already searched today: take the next days of the rotation instead
  const start = days.length ? (runCount * step) % days.length : 0;
  for (let i = 0; i < days.length && picks.length < n; i++) add(days[(start + i) % days.length]);
  return picks.sort();
}

/**
 * Order in which deals get verified. Items: candidates (feed prices, state.cand) and published
 * Red Tag deals ({ key, published: true, lastSeen }). Returns the items to verify, best first:
 *   tier 0  published deals whose last verification is >= reverifyDays old (1: not verified today)
 *   tier 0.5 cross-checks: other sources' published deals of hotels Red Tag sells (at most crossCheckPerRun)
 *   tier 1  candidates never verified (est. price <= maxShown + feedSlack)
 *   tier 2  other published deals not verified today (only when reverifyDays > 1)
 *   tier 3  candidates verified on an earlier day without a listable price
 * Within a tier: best date per hotel first (then the 2nd best...), then the estimated price.
 * The estimate corrects a feed price by the last verified/feed ratio seen for that hotel and operator.
 */
export function verificationQueue({ cands = {}, published = [], ratios = {}, cross = [], day, cfg }) {
  const rcfg = cfg.sources.redtag;
  const items = [];
  const pubKeys = new Set();
  for (const c of [...cross].sort((a, b) => a.price - b.price).slice(0, rcfg.crossCheckPerRun ?? 0)) {
    if (c.departDate < day) continue;
    pubKeys.add(c.key);
    items.push({ ...c, est: c.price, tier: 0.5, cross: true });
  }
  for (const p of published) {
    if (pubKeys.has(p.key)) continue;
    if (p.departDate < day || p.lastSeen === day) { pubKeys.add(p.key); continue; }
    pubKeys.add(p.key);
    items.push({ ...p, est: p.price, tier: diffDays(day, p.lastSeen) >= rcfg.reverifyDays ? 0 : 2 });
  }
  for (const [key, c] of Object.entries(cands)) {
    if (pubKeys.has(key) || c.date < day || c.checked === day) continue;
    const r = ratios[`${c.hotelId}|${c.op}`];
    const est = round2(c.price * (r && diffDays(day, r.day) <= rcfg.ratioDays ? r.r : 1));
    if (est > cfg.family.maxShown + rcfg.feedSlack) continue;
    items.push({ key, gateway: c.gw, departDate: c.date, hotelId: c.hotelId, price: c.price, est, tier: c.checked ? 3 : 1 });
  }
  const byHotel = new Map();
  for (const it of [...items].sort((a, b) => a.est - b.est)) {
    const n = byHotel.get(it.hotelId) ?? 0;
    it.rank = n;
    byHotel.set(it.hotelId, n + 1);
  }
  return items.sort((a, b) => a.tier - b.tier || a.rank - b.rank || a.est - b.est || (a.key < b.key ? -1 : 1));
}

export async function collect(ctx) {
  const offers = [], gone = [];
  const stats = { searches: 0, pages: 0, sessions: 0, hotelPages: 0, verifyCalls: 0, verified: 0, unavailable: 0, verifyFailed: 0, priceUp: 0, priceDown: 0, crossChecks: 0 };
  try {
    await collectInto(ctx, offers, gone, stats);
  } catch (e) {
    if (!(e instanceof BudgetExceeded)) throw Object.assign(e, { partialOffers: offers, gone, stats });
    ctx.log('  request budget or time reached');
  }
  return { offers, gone, stats };
}

async function collectInto({ http, cfg, state, log, day, runCount = 0, hints = {}, catalog = {}, deadline = Infinity }, offers, gone, stats) {
  const rcfg = cfg.sources.redtag;
  http.setHostInterval(new URL(BASE).host, rcfg.intervalMs);
  state.searched ??= {};
  state.cand ??= {};
  state.hotels ??= {};
  state.ratios ??= {};
  state.grid ??= {};
  delete state.calendars; // calendars are no longer read
  const kids = cfg.parties.family4.childAges;
  const destList = (rcfg.destinations || DESTS).join(',');
  const t0 = Date.now();
  const timeLeft = () => Math.min(deadline, t0 + rcfg.maxMinutes * 60_000) - Date.now();
  const budget0 = http.remaining;
  const discoveryEnds = t0 + rcfg.discoveryShare * Math.max(0, timeLeft());
  const perSearch = 1 + rcfg.pagesPerSearch;
  const verifiedToday = new Set();
  let lastVerifyAt = 0; // the site itself allows one verification per 10 s

  async function openSession(gateway, date) {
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
    stats.sessions++;
    return { gateway, date, url, sid: s.sid, deptDate: s.deptDate, operators: s.operators, keep, cookie };
  }

  // Family search in an open session: result pages -> candidates (unverified feed prices).
  async function searchPages(sess) {
    const filter = { hotel: { text: '', value: '' }, allInclusive: true, duration: null, deptDate: sess.deptDate || compact(sess.date), pkgOpt: [], tourOpt: [], priceSeq: -1, rating: String(cfg.minStars) };
    const found = [];
    let totalPage = Infinity;
    for (let pg = 0; pg < rcfg.maxPagesPerSearch && pg < totalPage; pg++) {
      const path = pg === 0 ? 'search/ajaxRefineSearchresults' : 'search/ajaxmorepage';
      const body = pg === 0 ? { sid: sess.sid, filter, token: null } : { sid: sess.sid, page: pg, token: null };
      const r = await http.request(BASE + path, { method: 'POST', redirect: 'manual', accept: 'application/json, text/javascript, */*', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', Cookie: sess.cookie(), Referer: sess.url, 'X-Requested-With': 'XMLHttpRequest' } });
      sess.keep(r);
      if (r.status >= 300) throw new Error(`${path} answered ${r.status} ${r.headers.get('location') || ''}`);
      let j;
      try { j = JSON.parse(r.body); } catch { throw new Error(`${path}: not JSON`); }
      stats.pages++;
      const pr = j.packageResults || {};
      totalPage = Number(pr.pagination?.totalPage) || 0;
      const fam = offersFromResults(j, { gateway: sess.gateway, date: sess.date, cfg, operators: sess.operators });
      found.push(...fam);
      for (const [d, pp] of Object.entries(gridDayPrices(j, cfg))) {
        const k = `${sess.gateway}|${d}`;
        if (!state.grid[k] || state.grid[k].day !== day || pp < state.grid[k].pp) state.grid[k] = { pp, day };
      }
      if (!(pr.rows || []).length) break;
      // pages beyond pagesPerSearch only while they still bring listable family totals
      if (pg + 1 >= rcfg.pagesPerSearch && !fam.some(o => o.priceTotal <= cfg.family.maxShown)) break;
    }
    return found;
  }

  // Hotel page + verification of the cheapest option(s): the live price for that hotel and day.
  async function verifyHotel(sess, item) {
    verifiedToday.add(item.key);
    if (item.cross) stats.crossChecks++;
    const hotel = state.hotels[item.hotelId] ?? recordFromCatalog(catalog[`${id}:${item.hotelId}`]);
    if (!hotel) { log(`  ${item.key}: no hotel record, skipped`); return; }
    const hurl = `${BASE}search/hotel?sid=${sess.sid}&hotel_id=${encodeURIComponent(item.hotelId)}`;
    const hp = await http.request(hurl, { accept: 'text/html,application/xhtml+xml', headers: { Cookie: sess.cookie(), Referer: sess.url } });
    sess.keep(hp);
    stats.hotelPages++;
    const page = parseHotelPage(hp.body);
    if (!page) { stats.verifyFailed++; log(`  ${item.key}: hotel page not readable`); return; }
    if (page.arkose) throw new ChallengeError('Red Tag turned its captcha on for the verification step');
    const opts = page.options.filter(o => o.depDate === item.departDate && o.nights === cfg.nights);
    const cand = state.cand[item.key];
    if (cand) cand.checked = day;
    let best = null, unavailable = 0, tried = 0;
    const soldOut = new Set(); // an operator whose option is sold out usually has no seats left on that flight
    for (const o of opts) {
      if (tried >= rcfg.maxOptionsPerHotel || (best && o.total >= best.total) || o.total > cfg.history.familyCap) break;
      if (soldOut.has(o.op)) continue;
      const wait = lastVerifyAt + (rcfg.verifyIntervalMs ?? 10_000) - Date.now();
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      lastVerifyAt = Date.now();
      const defaultVerify = `${BASE}verify/ajaxvfresults?sid=${sess.sid}&hotel_id=${item.hotelId}`;
      let vurl = new URL(`${page.verifyLink || defaultVerify}&rid=${encodeURIComponent(o.seq)}&token=null`, hurl);
      // The link comes from the page: only ever follow it to Red Tag's own price-check endpoint.
      if (vurl.origin !== new URL(BASE).origin || !vurl.pathname.endsWith('/verify/ajaxvfresults')) vurl = new URL(`${defaultVerify}&rid=${encodeURIComponent(o.seq)}&token=null`);
      vurl = vurl.href;
      const r = await http.request(vurl, { accept: 'application/json, text/javascript, */*', headers: { Cookie: sess.cookie(), Referer: hurl } });
      sess.keep(r);
      stats.verifyCalls++;
      tried++;
      let j = null;
      try { j = JSON.parse(r.body); } catch { /* not JSON */ }
      const v = parseVerify(j, { date: item.departDate, hotelId: item.hotelId, cfg });
      if (!v.ok) {
        if (v.unavailable) { unavailable++; soldOut.add(o.op); }
        log(`    option ${o.op} ${o.total} $: ${v.unavailable ? `no longer available (${v.code})` : `not verified (${v.code ?? v.reason})`}`);
        continue;
      }
      if (v.total > o.total + 1) stats.priceUp++; else if (v.total < o.total - 1) stats.priceDown++;
      log(`    ${item.gateway} ${item.departDate} ${hotel.name} ${o.op}: search ${o.total} $ -> verified ${v.total} $${item.cross ? ` (cross-check: ${item.other} ${item.price} $)` : ''}`);
      if (o.op) state.ratios[`${item.hotelId}|${o.op}`] = { r: Math.round((v.total / o.total) * 1000) / 1000, day };
      if (!best || v.total < best.total) best = v;
    }
    if (best) {
      stats.verified++;
      offers.push({
        party: 'family4', source: id, hotelId: item.hotelId, group: hotel.ext?.loc ?? '', gateway: item.gateway, departDate: item.departDate, nights: cfg.nights,
        mealPlan: best.mealPlan, priceTotal: best.total, operator: best.operator, hotel: { ...hotel },
      });
      if (cand) cand.verified = best.total;
    } else if (!opts.length || opts[0].total > cfg.history.familyCap || (unavailable > 0 && unavailable === tried)) {
      // nothing bookable for that hotel and day any more: unpublish it
      stats.unavailable++;
      gone.push(item.key);
      if (cand) cand.gone = day;
    } else {
      stats.verifyFailed++;
    }
  }

  const remember = o => {
    const key = dealKey(o);
    state.hotels[o.hotelId] = { ...o.hotel };
    const prev = state.cand[key];
    state.cand[key] = { gw: o.gateway, date: o.departDate, hotelId: o.hotelId, op: o.opCode, price: o.priceTotal, seen: day, ...(prev?.checked ? { checked: prev.checked } : {}) };
    return key;
  };
  const qualifies = o => !rejectReason(o, cfg) && o.priceTotal <= cfg.history.familyCap;
  const published = () => (hints.publishedFamily || []).filter(d => d.source === id).map(d => ({ key: dealKey({ ...d, party: 'family4', source: id }), gateway: d.gateway, departDate: d.departDate, hotelId: d.hotelId, price: d.price, lastSeen: d.lastSeen, published: true }));
  // other sources' published family deals of hotels Red Tag sells (same Softvoyage id), not priced
  // here recently: verified as cross-checks
  const crossList = crossCheckItems({ publishedFamily: hints.publishedFamily, familySeen: hints.familySeen, catalog, hotels: state.hotels, day, cfg });
  const queue = () => verificationQueue({ cands: state.cand, published: published(), ratios: state.ratios, cross: crossList, day, cfg }).filter(it => !verifiedToday.has(it.key));
  const hasTime = (need = 20_000) => timeLeft() > need && http.remaining > 0;

  // ---- 1) family searches; verify the best of each in the same session --------------------
  const plan = [];
  for (const gw of cfg.gateways) for (const date of pickSearchDates({ cfg, gateway: gw, n: rcfg.searchesPerGateway, runCount, state, day })) plan.push({ gw, date });
  const order = [];
  const byGw = Object.fromEntries(cfg.gateways.map(g => [g, plan.filter(p => p.gw === g).sort((a, b) => (a.date < b.date ? -1 : 1))]));
  for (let i = 0; order.length < plan.length; i++) for (const g of cfg.gateways) if (byGw[g][i]) order.push(byGw[g][i]);
  log(`  family searches planned: ${order.map(p => `${p.gw} ${p.date.slice(5)}`).join(', ')}`);
  const reserve = Math.floor(budget0 * (1 - rcfg.discoveryShare));
  for (const { gw, date } of order) {
    if (Date.now() > discoveryEnds || http.remaining - reserve < perSearch + 2 || !hasTime(60_000)) break;
    try {
      const sess = await openSession(gw, date);
      const found = await searchPages(sess);
      stats.searches++;
      state.searched[`${gw}|${date}`] = day;
      for (const o of found) if (qualifies(o)) remember(o);
      const here = queue().filter(it => it.gateway === gw && it.departDate === date).slice(0, rcfg.verifyPerSearch);
      for (const it of here) {
        if (!hasTime() || http.remaining < 2) break;
        await verifyHotel(sess, it);
      }
    } catch (e) {
      if (e instanceof ChallengeError || e instanceof BudgetExceeded) throw e;
      if (e instanceof HttpError && e.status === 403) throw new ChallengeError(e.message);
      log(`  search ${gw} ${date} failed: ${e.message}`);
    }
  }

  // ---- 2) verification queue: published deals getting old, then the best candidates ----------
  while (hasTime() && http.remaining >= 3) {
    const q = queue();
    if (!q.length) break;
    const head = q[0];
    const group = q.filter(it => it.gateway === head.gateway && it.departDate === head.departDate).slice(0, rcfg.verifyPerSession);
    try {
      const sess = await openSession(head.gateway, head.departDate);
      for (const it of group) {
        if (!hasTime() || http.remaining < 2) break;
        await verifyHotel(sess, it);
      }
    } catch (e) {
      if (e instanceof ChallengeError || e instanceof BudgetExceeded) throw e;
      if (e instanceof HttpError && e.status === 403) throw new ChallengeError(e.message);
      log(`  verification ${head.gateway} ${head.departDate} failed: ${e.message}`);
      for (const it of group) verifiedToday.add(it.key);
    }
  }

  // ---- housekeeping -------------------------------------------------------------------------
  // cheapest days for the next run's searches, from the price grids of the last 3 days
  state.cheapDays = {};
  for (const gw of cfg.gateways) {
    state.cheapDays[gw] = Object.entries(state.grid).filter(([k, v]) => k.startsWith(`${gw}|`) && diffDays(day, v.day) <= 3 && k.split('|')[1] >= day)
      .sort((a, b) => a[1].pp - b[1].pp).slice(0, 8).map(([k]) => k.split('|')[1]);
  }
  for (const [k, v] of Object.entries(state.grid)) if (diffDays(day, v.day) > 7 || k.split('|')[1] < day) delete state.grid[k];
  for (const [k, v] of Object.entries(state.searched)) if (diffDays(day, v) > 14) delete state.searched[k];
  for (const [k, c] of Object.entries(state.cand)) if (c.date < day || diffDays(day, c.seen) > rcfg.candidateDays) delete state.cand[k];
  const keepN = Object.entries(state.cand).sort((a, b) => a[1].price - b[1].price).slice(rcfg.maxCandidates);
  for (const [k] of keepN) delete state.cand[k];
  for (const [k, r] of Object.entries(state.ratios)) if (diffDays(day, r.day) > rcfg.ratioDays) delete state.ratios[k];
  const used = new Set(Object.values(state.cand).map(c => c.hotelId));
  for (const d of hints.publishedFamily || []) if (d.source === id) used.add(d.hotelId);
  for (const k of Object.keys(state.hotels)) if (!used.has(k)) delete state.hotels[k];
  stats.candidates = Object.keys(state.cand).length;
}

/** Cross-check items for verificationQueue (see crossCheckPerRun). */
export function crossCheckItems({ publishedFamily = [], familySeen = {}, catalog = {}, hotels = {}, day, cfg }) {
  const out = new Map();
  for (const d of publishedFamily) {
    if (d.source === id || d.departDate < day) continue;
    const sv = String(catalog[`${d.source}:${d.hotelId}`]?.ext?.sv ?? '');
    if (!sv || !(hotels[sv] || catalog[`${id}:${sv}`])) continue;
    const key = dealKey({ party: 'family4', source: id, hotelId: sv, gateway: d.gateway, departDate: d.departDate, nights: d.nights ?? cfg.nights });
    const seen = familySeen[key];
    if (seen && diffDays(day, seen) < (cfg.sources.redtag.crossCheckFreshDays ?? 2)) continue;
    if (!out.has(key) || d.price < out.get(key).price) out.set(key, { key, gateway: d.gateway, departDate: d.departDate, hotelId: sv, price: d.price, other: d.source });
  }
  return [...out.values()];
}

function recordFromCatalog(h) {
  if (!h) return null;
  const { hotelId, source, seen, ...rest } = h;
  return rest;
}
