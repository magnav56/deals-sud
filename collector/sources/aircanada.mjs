// Source adapter: Vacances Air Canada (vacations.aircanada.com).
//
// Uses the same anonymous "guest" JWT the public site gives every visitor, and two JSON APIs:
//   1. /promotion/promotions   cached "from" price per hotel for (gateway, destination, month),
//                              2 adults double occupancy, taxes in. Cheap: used to find where the
//                              good hotels are and to feed the adults2 list.
//   2. /packages-search/search live search with the family occupancy (2 adults + 10 and 7 years):
//                              exact family total for the queried day, plus a +/- 2 day strip of
//                              per-adult prices (feeds adults2 day by day).
// Plan per run (all within the request budget handed in by run.mjs):
//   a) rediscover promo ids from /fr/toutes-les-offres (cached promoCacheDays)
//   b) promotions API on the stalest (gateway, destination, month) tasks
//   c) live family search: refresh the published family deals, cross-check the published family
//      deals of other sources (Red Tag) for hotels this operator sells (same hotel and day: gives the
//      cross-source comparison), then a rotating 5-day grid on the best destinations per gateway,
//      then follow-up days that the price strips show as cheaper.
// A family price is only ever emitted from a live search for that exact date and occupancy.

import { HttpError, ChallengeError, BudgetExceeded } from '../lib/http.mjs';
import { addDays, compact, ddmmyyyy, diffDays, gridDates, windowMonths, inWindow } from '../lib/dates.mjs';
import { dealKey } from '../lib/history.mjs';
import { classifyCountry, countryForAirport, isAllInclusive, reputationProblem } from '../lib/filters.mjs';

export const id = 'aircanada';
export const name = 'Vacances Air Canada';

const SITE = 'https://vacations.aircanada.com';
const API = 'https://vacations-api.aircanada.com';
const PAGE = 24;

// ---------------------------------------------------------------------------------------------
// Pure helpers (exported for tests)

export function parsePromoPage(html) {
  const m = html.match(/data-promo='([^']+)'/) || html.match(/data-promo="([^"]+)"/);
  if (!m) return null;
  const raw = m[1].replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  const p = JSON.parse(raw);
  return {
    id: p.promo_id,
    alias: p.alias || 'acv',
    start: p.promo_travel_start,
    end: p.promo_travel_end,
    gateways: (p.gateways || []).map(g => g.code),
    destinations: (p.destinations || []).map(d => ({ code: d.code, label: d.label, tts: d.tts || null })),
  };
}

export function promoLinks(html) {
  return [...new Set([...html.matchAll(/href="(\/fr\/toutes-les-offres\/[a-z0-9-]+)\/?"/g)].map(m => m[1]))];
}

/** "Punta Cana, République dominicaine (PUJ)" -> "Punta Cana"; "Sainte-Lucie (UVF)" -> "Sainte-Lucie" */
export function labelCity(label) {
  return String(label || '').replace(/\s*\([A-Z]{3}\)\s*$/, '').split(',')[0].trim() || null;
}

const imageUrl = u => (u ? u.replace('{VARIATION}', 'wide').replace('{SIZE}', '800x') : null);
const familyCapable = room => /2 adultes et 2 enfants/i.test(room?.occupancyDetails || '') || Number(room?.maxOccupancy) >= 4;

/** Offers (adults2) from one promotions API response. */
export function offersFromPromotions(json, { gateway, dest, city, cfg }) {
  const country = countryForAirport(dest, cfg);
  const out = [];
  for (const p of json?.products || []) {
    const dd = safeParam(p.action_url, 'dest_dep');
    out.push({
      party: 'adults2',
      source: id,
      hotelId: p.acv_hotel_id,
      group: dest,
      gateway,
      departDate: p.departure_date,
      nights: Number(p.nb_nights),
      mealPlan: p.room?.mealPlanCode || p.room?.mealPlanName,
      priceTotal: Number(p.price) * 2,
      familyRoom: familyCapable(p.room),
      hotel: {
        name: p.hotel_name,
        stars: Number(p.star_category),
        rating: p.rating?.rating ?? null,
        reviewCount: p.rating?.reviews ?? null,
        ratingSource: p.rating?.rating != null ? 'tripadvisor' : null,
        destination: city || p.hotel_city || dest,
        destinationRank: 0.5, // airport label (e.g. Juan Dolio hotels sold under Punta Cana): weakest
        country,
        image: p.images?.[0]?.link_large || null,
        hotelUrl: null,
        adultsOnly: (p.idealFor || []).includes('adults-only'),
        ext: { sv: String(p.tts_hotel_id), dd: dd || null, ap: dest },
      },
    });
  }
  return out;
}

/**
 * Offers from one live family search page.
 *  family4: grandTotal, only when the response really is 2 adults + exactly the configured
 *           children for the queried check-in day.
 *  adults2: per-adult price strip (alternateDates) x 2, for the queried day +/- 2 days.
 */
export function offersFromSearch(json, { gateway, dest, date, cfg }) {
  const kids = [...cfg.parties.family4.childAges].sort((a, b) => a - b);
  const country = countryForAirport(dest, cfg);
  const out = [];
  const hotels = json?.hotels || {};
  for (const p of json?.results?.packages || []) {
    const h = hotels[p.hotelId];
    if (!h) continue;
    const room = h.rooms?.[p.roomId];
    const hotel = {
      name: h.name,
      stars: Number(h.starCategory),
      rating: h.rating?.value ?? null,
      reviewCount: h.rating?.reviews ?? null,
      ratingSource: h.rating?.value != null ? 'tripadvisor' : null,
      destination: h.destination || dest,
      destinationRank: 2,
      country,
      image: imageUrl(h.media?.images?.[0]?.url),
      hotelUrl: null,
      adultsOnly: false,
      ext: { sv: String(p.svHotelId), dd: h.destinationId || null, ap: dest },
    };
    const meal = room?.mealPlanCode || p.information?.mealPlanName;
    const pax = p.pricing?.perPaxType || [];
    const adult = pax.find(x => x.paxType === 'A');
    const childAges = pax.filter(x => x.paxType === 'C').flatMap(x => Array(x.paxCount || 1).fill(x.paxAge)).sort((a, b) => a - b);
    const exactOccupancy = adult?.paxCount === cfg.parties.family4.adults && JSON.stringify(childAges) === JSON.stringify(kids);
    const exactDay = p.information?.checkIn === compact(date) && p.information?.checkOut === compact(addDays(date, cfg.nights));
    if (exactOccupancy && exactDay && p.pricing?.grandTotal > 0) {
      out.push({ party: 'family4', source: id, hotelId: p.hotelId, group: dest, gateway, departDate: date, nights: cfg.nights, mealPlan: meal, priceTotal: Number(p.pricing.grandTotal), hotel, adultPrice: adult.total });
    }
    for (const a of p.alternateDates || []) {
      if (!(a.price > 0)) continue;
      out.push({ party: 'adults2', source: id, hotelId: p.hotelId, group: dest, gateway, departDate: a.date, nights: cfg.nights, mealPlan: meal, priceTotal: Number(a.price) * 2, hotel });
    }
  }
  return out;
}

/** Deep link that opens the package for this hotel, day and occupancy on the ACV site. */
export function buildBookUrl(hotel, { party, gateway, departDate, nights }, cfg) {
  const kids = party === 'family4' ? cfg.parties.family4.childAges : [];
  const q = new URLSearchParams({
    departureLocation: gateway,
    departureLocationPlaceId: gateway,
    departureLocationSuggestionType: 'AIRPORTGROUP',
    arrivalLocationPlaceId: hotel.hotelId,
    arrivalLocationSuggestionType: 'HOTEL',
    arrivalLocation: hotel.name,
    arrivalLocationName: hotel.name,
    no_hotel: hotel.ext?.sv ?? '',
    dest_dep: hotel.ext?.dd ?? '',
    departingDateTime: ddmmyyyy(departDate),
    returnDateTime: ddmmyyyy(addDays(departDate, nights)),
    numberOfRooms: '1',
    nb_adult: '2',
    nb_child: String(kids.length),
  });
  kids.forEach((age, i) => q.set(`non_adult${i + 1}`, String(age)));
  q.set('r0', ['2-adult-0', ...kids.map(a => `1-child-${a}`)].join(','));
  q.set('cabinClass', 'economy');
  q.set('tripType', 'RETURN');
  q.set('language', 'fr');
  return `${SITE}/fr/forfaits/produit-details?${q}`;
}

/**
 * The same mapping the ACV packages SPA applies to a produit-details URL (function `jz` in its
 * bundle): used by the verification script to check a bookUrl against the live API.
 */
export function bookUrlToSearchParams(url) {
  const u = new URL(url).searchParams;
  const kids = [];
  for (let i = 1; i <= Number(u.get('nb_child') || 0); i++) kids.push(u.get(`non_adult${i}`));
  const dmy = s => s.split('/').reverse().join('');
  return {
    orig: u.get('departureLocation'), destId: u.get('arrivalLocationPlaceId'), destType: u.get('arrivalLocationSuggestionType'),
    dest: u.get('dest_dep'), adults: u.get('nb_adult'), ...(kids.length ? { 'child-ages': kids.join(',') } : {}),
    'dep-date': dmy(u.get('departingDateTime')), 'ret-date': dmy(u.get('returnDateTime')), cabin: 'Y', lang: 'fr',
    rooms: u.get('numberOfRooms'), hotels: u.get('no_hotel'), sort: 'priceasc',
  };
}

function safeParam(url, key) {
  try { return new URL(url).searchParams.get(key); } catch { return null; }
}

/**
 * Published family deals of other sources worth a same-hotel, same-day live search here: the hotel
 * is in this source's catalog (same Softvoyage id) and this source has not priced that hotel and
 * day for crossCheckFreshDays. Cheapest first, one per hotel/gateway/day.
 */
export function crossCheckTargets({ publishedFamily = [], catalog = {}, familySeen = {}, day, cfg }) {
  const acfg = cfg.sources.aircanada;
  const bySv = new Map();
  for (const h of Object.values(catalog)) if (h?.source === id && h.ext?.sv && h.ext?.ap && h.ext?.dd) bySv.set(String(h.ext.sv), h);
  const out = new Map();
  for (const d of [...publishedFamily].sort((a, b) => a.price - b.price)) {
    if (d.source === id || d.departDate < day) continue;
    const sv = String(catalog[`${d.source}:${d.hotelId}`]?.ext?.sv ?? d.hotelId);
    const h = bySv.get(sv);
    if (!h) continue;
    const key = dealKey({ party: 'family4', source: id, hotelId: h.hotelId, gateway: d.gateway, departDate: d.departDate, nights: d.nights ?? cfg.nights });
    const seen = familySeen[key];
    if (seen && diffDays(day, seen) < (acfg.crossCheckFreshDays ?? 2)) continue;
    if (!out.has(key)) out.set(key, { key, gateway: d.gateway, date: d.departDate, hotel: h, otherPrice: d.price, otherSource: d.source });
  }
  return [...out.values()];
}

/** k-th cheapest per-person price among hotels that qualify and take 2 adults + 2 children. */
export function pairStrength(offers, cfg, k = 3) {
  const prices = offers
    .filter(o => o.familyRoom && !o.hotel.adultsOnly && o.hotel.stars >= cfg.minStars && isAllInclusive(o.mealPlan) && !reputationProblem(o.hotel.rating, o.hotel.reviewCount, cfg) && inWindow(o.departDate, cfg.window))
    .map(o => o.priceTotal / 2)
    .sort((a, b) => a - b);
  if (!prices.length) return { n: 0, best: null };
  return { n: prices.length, best: prices[Math.min(k, prices.length) - 1] };
}

/**
 * Follow-up days suggested by the price strips: estimated family total on a neighbour day =
 * exact total on the queried day + 2 x (adult price on that day - adult price on the queried day).
 * Only used to decide what to query next, never published.
 */
export function followUpCandidates(searchResults, cfg) {
  const best = new Map();
  for (const r of searchResults) {
    for (const p of r.json?.results?.packages || []) {
      const total = p.pricing?.grandTotal;
      const alt = p.alternateDates || [];
      const q = alt.find(a => a.date === r.date);
      if (!(total > 0) || !q) continue;
      for (const a of alt) {
        if (a.date === r.date || !inWindow(a.date, cfg.window)) continue;
        const est = total + 2 * (a.price - q.price);
        const k = `${r.gateway}|${r.dest}|${a.date}`;
        if (!best.has(k) || est < best.get(k).est) best.set(k, { gateway: r.gateway, dest: r.dest, date: a.date, est });
      }
    }
  }
  return [...best.values()].sort((a, b) => a.est - b.est);
}

// ---------------------------------------------------------------------------------------------
// Collection

export async function collect(ctx) {
  const offers = [];
  const stats = { promoCalls: 0, searchCalls: 0, searches: 0, pagesBeyondFirst: 0, refresh: 0, crossCheck: 0, grid: 0, followUps: 0, extraGrid: 0 };
  try {
    await collectInto(ctx, offers, stats);
  } catch (e) {
    if (!(e instanceof BudgetExceeded)) throw Object.assign(e, { partialOffers: offers, stats });
    ctx.log('  request budget reached');
  }
  return { offers, stats };
}

async function collectInto(ctx, offers, stats) {
  const { http, cfg, state, log, day, runCount = 0, hints = {} } = ctx;
  const acfg = cfg.sources.aircanada;
  http.setHostInterval(new URL(API).host, acfg.apiIntervalMs);
  state.promoTasks ??= {};
  state.searchTasks ??= {};
  state.tts ??= {};

  let token = null, tokenAt = 0;
  async function getToken() {
    if (token && Date.now() - tokenAt < 4 * 60_000) return token;
    const j = await http.json(`${SITE}/session-authentication/token/jwt`);
    if (!j?.access_token) throw new Error('no guest token');
    token = j.access_token; tokenAt = Date.now();
    return token;
  }
  async function api(path, params) {
    for (let attempt = 0; ; attempt++) {
      const headers = { Authorization: 'Bearer ' + await getToken(), 'X-ACV-Cor-ID': crypto.randomUUID(), 'X-ACV-Form-Factor': 'desktop' };
      try {
        return await http.json(`${API}${path}?${new URLSearchParams(params)}`, { headers });
      } catch (e) {
        if (e instanceof HttpError && e.status === 401 && attempt === 0) { token = null; continue; }
        throw e;
      }
    }
  }

  // ---- a) promo discovery --------------------------------------------------------------
  const fresh = state.promos && diffDays(day, state.promos.day) < acfg.promoCacheDays && state.promos.list?.length;
  if (!fresh) {
    try {
      const list = [];
      const html = await http.text(`${SITE}/fr/toutes-les-offres`);
      state.promoPages ??= {};
      for (const link of promoLinks(html).slice(0, 12)) {
        // a page found irrelevant recently is not fetched again for 14 days
        const seen = state.promoPages[link];
        if (seen && !seen.used && diffDays(day, seen.day) < 14) continue;
        try {
          const p = parsePromoPage(await http.text(SITE + link));
          if (!p?.id) { state.promoPages[link] = { day, used: false }; continue; }
          const overlaps = p.start <= compact(cfg.window.bufferEnd) && p.end >= compact(cfg.window.bufferStart);
          const gw = p.gateways.some(g => cfg.gateways.includes(g));
          const sun = p.destinations.some(d => classifyCountry(countryForAirport(d.code, cfg), cfg) === 'allow');
          log(`  promo ${p.id}: travel ${p.start}-${p.end}, ${p.destinations.length} destinations${overlaps && gw && sun ? ' -> used' : ' -> ignored'}`);
          state.promoPages[link] = { day, used: overlaps && gw && sun };
          if (overlaps && gw && sun) list.push(p);
        } catch (e) {
          if (e instanceof ChallengeError || e instanceof BudgetExceeded) throw e;
          log(`  promo page ${link} skipped: ${e.message}`);
        }
      }
      if (list.length) state.promos = { day, list };
      else if (!state.promos) throw new Error('no summer promotion found on /fr/toutes-les-offres');
    } catch (e) {
      if (e instanceof ChallengeError || !state.promos) throw e;
      log(`  promo discovery failed (${e.message}); using cached promo list from ${state.promos.day}`);
    }
  }
  const promos = state.promos.list;

  // Destination metadata (airport -> TTS code + city label), unknown countries logged once.
  const destInfo = new Map();
  const unknown = new Set();
  for (const p of promos) for (const d of p.destinations) {
    const cls = classifyCountry(countryForAirport(d.code, cfg), cfg);
    if (cls === 'unknown') unknown.add(`${d.code} ${d.label}`);
    if (cls !== 'allow') continue;
    if (!destInfo.has(d.code)) destInfo.set(d.code, { code: d.code, city: labelCity(d.label), tts: d.tts || state.tts[d.code] || null, order: destInfo.size });
  }
  for (const u of unknown) log(`  destination with unknown country excluded: ${u}`);

  // ---- b) promotions API -----------------------------------------------------------------
  const MONTH_ORDER = { '07': 0, '08': 1, '06': 2 };
  const tasks = [];
  for (const p of promos) for (const gw of p.gateways.filter(g => cfg.gateways.includes(g))) for (const d of p.destinations) {
    if (!destInfo.has(d.code)) continue;
    for (const m of windowMonths(cfg.window)) {
      const start = compact(m.start) > p.start ? compact(m.start) : p.start;
      const end = compact(m.end) < p.end ? compact(m.end) : p.end;
      if (start > end) continue;
      const key = `${p.id}|${gw}|${d.code}|${m.month}`;
      const st = state.promoTasks[key];
      if (st?.empty && diffDays(day, st.day) < acfg.emptyRetryDays) continue;
      if (st && st.at && Date.now() - Date.parse(st.at) < 12 * 3600_000) continue; // already fresh today
      tasks.push({ key, promo: p, gw, dest: d.code, month: m.month, start, end, st });
    }
  }
  tasks.sort((a, b) => (a.st?.at ?? '') < (b.st?.at ?? '') ? -1 : (a.st?.at ?? '') > (b.st?.at ?? '') ? 1
    : (MONTH_ORDER[a.month.slice(5)] - MONTH_ORDER[b.month.slice(5)]) || (destInfo.get(a.dest).order - destInfo.get(b.dest).order) || a.gw.localeCompare(b.gw));
  const promoBudget = Math.floor(http.remaining * acfg.promoShare);
  const startUsed = http.used;
  for (const t of tasks) {
    if (http.used - startUsed >= promoBudget || http.remaining < 2) break;
    try {
      const j = await api('/promotion/promotions', {
        year_month: t.month, gateway: t.gw, destination: t.dest, duration: String(cfg.nights), lang: 'fr',
        promo_start_date: t.start, promo_end_date: t.end, promotion_id: t.promo.id, alias: t.promo.alias, productType: 'package',
      });
      stats.promoCalls++;
      const got = offersFromPromotions(j, { gateway: t.gw, dest: t.dest, city: destInfo.get(t.dest).city, cfg });
      offers.push(...got);
      const strength = pairStrength(got, cfg);
      // learn the TTS destination code when the promo page did not give one
      if (!destInfo.get(t.dest).tts) {
        const counts = {};
        for (const o of got) if (o.hotel.ext.dd) counts[o.hotel.ext.dd] = (counts[o.hotel.ext.dd] ?? 0) + 1;
        const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0];
        if (best) { state.tts[t.dest] = best; destInfo.get(t.dest).tts = best; }
      }
      state.promoTasks[t.key] = { at: new Date().toISOString(), day, n: strength.n, best: strength.best, empty: strength.n === 0 };
    } catch (e) {
      if (e instanceof ChallengeError || e instanceof BudgetExceeded) throw e;
      log(`  promotions ${t.key} failed: ${e.message}`);
      state.promoTasks[t.key] = { at: new Date().toISOString(), day, n: 0, best: null, empty: false, error: String(e.message).slice(0, 120) };
    }
  }
  // forget promo tasks of promos that no longer exist
  const live = new Set(promos.map(p => p.id));
  for (const k of Object.keys(state.promoTasks)) if (!live.has(k.split('|')[0])) delete state.promoTasks[k];

  // ---- c) live family search -------------------------------------------------------------
  // Rank (gateway, destination) pairs by the 3rd cheapest qualifying family-capable hotel.
  const pairBest = new Map();
  for (const [k, v] of Object.entries(state.promoTasks)) {
    if (!(v.best > 0)) continue;
    const [, gw, dest] = k.split('|');
    if (!destInfo.get(dest)?.tts) continue;
    const pk = `${gw}|${dest}`;
    if (!pairBest.has(pk) || v.best < pairBest.get(pk)) pairBest.set(pk, v.best);
  }
  // destinations whose search answered very slowly (15-30 s) are left out for 7 days, to keep runs short
  state.slow ??= {};
  for (const [k, d] of Object.entries(state.slow)) if (diffDays(day, d) >= 7) delete state.slow[k];
  const rankedByGw = {};
  for (const [pk, best] of [...pairBest].sort((a, b) => (Boolean(state.slow[a[0]]) - Boolean(state.slow[b[0]])) || a[1] - b[1])) {
    const [gw, dest] = pk.split('|');
    (rankedByGw[gw] ??= []).push({ gw, dest, best });
  }
  const N = acfg.searchPairsPerGateway;
  const topPairs = [], extraPairs = [];
  // a destination where even 2 adults cost more than maxShown cannot hold a family deal: it only
  // gets leftover budget (for the per-day minimum)
  for (const gw of cfg.gateways) (rankedByGw[gw] ??= []).sort((x, y) => (Boolean(state.slow[`${x.gw}|${x.dest}`]) - Boolean(state.slow[`${y.gw}|${y.dest}`])) || (x.best * 2 > cfg.family.maxShown) - (y.best * 2 > cfg.family.maxShown) || x.best - y.best);
  for (let i = 0; i < 2 * N; i++) for (const gw of cfg.gateways) {
    const p = rankedByGw[gw]?.[i];
    if (p && !state.slow[`${p.gw}|${p.dest}`]) (i < N && p.best * 2 <= cfg.family.maxShown ? topPairs : extraPairs).push(p);
  }
  log(`  live-search destinations: ${topPairs.map(p => `${p.gw}-${p.dest}(${Math.round(p.best)}$/pers.)`).join(', ') || 'none yet'}`);

  const searchedThisRun = new Set();
  const slowNow = new Set();
  const results = [];
  const childFloorDefault = 2 * 500;
  async function search(gw, dest, date, phase) {
    const sk = `${gw}|${dest}|${date}`;
    if (searchedThisRun.has(sk)) return;
    if (phase !== 'refresh' && (slowNow.has(`${gw}|${dest}`) || state.slow[`${gw}|${dest}`])) return;
    searchedThisRun.add(sk);
    const base = {
      orig: gw, destId: dest, destType: 'AIRPORT', dest: destInfo.get(dest)?.tts ?? state.tts[dest] ?? '',
      adults: String(cfg.parties.family4.adults), 'child-ages': cfg.parties.family4.childAges.join(','),
      'dep-date': compact(date), 'ret-date': compact(addDays(date, cfg.nights)),
      cabin: 'Y', lang: 'fr', rooms: '1', sort: 'priceasc', limit: String(PAGE), frating: `${cfg.minStars}-5`,
    };
    let offset = 1, total = Infinity, pages = 0, minFamily = Infinity;
    stats.searches++; stats[phase]++;
    while (offset <= total && pages < acfg.maxPagesPerSearch && http.remaining > 0) {
      let j;
      const tq = Date.now();
      try {
        j = await api('/packages-search/search', { ...base, offset: String(offset) });
        if (Date.now() - tq > 15000) { state.slow[`${gw}|${dest}`] = day; slowNow.add(`${gw}|${dest}`); log(`  ${gw}-${dest} is slow (${Math.round((Date.now() - tq) / 1000)} s): skipped for the rest of the run`); }
      } catch (e) {
        if (e instanceof ChallengeError || e instanceof BudgetExceeded) throw e;
        log(`  search ${sk} offset ${offset} failed: ${e.message}`);
        break;
      }
      stats.searchCalls++; pages++;
      if (pages > 1) stats.pagesBeyondFirst++;
      total = j?.results?.metaData?.totalAvailable ?? 0;
      results.push({ gateway: gw, dest, date, json: j });
      const got = offersFromSearch(j, { gateway: gw, dest, date, cfg });
      offers.push(...got);
      const pk = j?.results?.packages || [];
      for (const o of got) if (o.party === 'family4' && o.hotel.stars >= cfg.minStars && isAllInclusive(o.mealPlan) && !reputationProblem(o.hotel.rating, o.hotel.reviewCount, cfg)) minFamily = Math.min(minFamily, o.priceTotal);
      // Next page only if it could still hold a family total under maxShown or under the best so far:
      // pages are sorted by adult price, and a child never costs less than its taxes.
      const last = pk[pk.length - 1];
      const lastAdult = last?.pricing?.perPaxType?.find(x => x.paxType === 'A')?.total;
      const childTaxes = pk.flatMap(p => (p.pricing?.perPaxType || []).filter(x => x.paxType === 'C').map(x => x.taxFees)).filter(x => x > 0);
      const childFloor = childTaxes.length ? 2 * Math.min(...childTaxes) : childFloorDefault;
      const lowerBound = lastAdult ? 2 * lastAdult + childFloor : Infinity;
      // (a page that can only improve the per-day minimum, not add a listable deal, is fetched once)
      if (!(lowerBound <= cfg.family.maxShown || (lowerBound < minFamily - 150 && pages < 2))) break;
      offset += PAGE;
    }
    state.searchTasks[sk] = { day, min: Number.isFinite(minFamily) ? minFamily : null };
  }

  {
    const searchBudget = http.remaining;
    const used0 = http.used;
    // c1) refresh what is currently published (cheapest first)
    const refresh = [...new Map((hints.publishedFamily || [])
      .filter(d => d.source === id && d.group && destInfo.get(d.group)?.tts && d.lastSeen !== day)
      .sort((a, b) => a.price - b.price)
      .map(d => [`${d.gateway}|${d.group}|${d.departDate}`, d])).values()];
    for (const d of refresh) {
      if (http.used - used0 >= searchBudget * acfg.refreshShare) break;
      await search(d.gateway, d.group, d.departDate, 'refresh');
    }
    // c1b) cross-check other sources' published family deals: the same hotel and day here
    for (const t of crossCheckTargets({ publishedFamily: hints.publishedFamily, catalog: ctx.catalog, familySeen: hints.familySeen, day, cfg }).slice(0, acfg.crossCheckMax ?? 0)) {
      if (http.remaining <= 0) break;
      if (offers.some(o => o.party === 'family4' && o.hotelId === t.hotel.hotelId && o.gateway === t.gateway && o.departDate === t.date)) continue;
      try {
        const j = await api('/packages-search/search', {
          orig: t.gateway, destId: t.hotel.hotelId, destType: 'HOTEL', dest: t.hotel.ext.dd,
          adults: String(cfg.parties.family4.adults), 'child-ages': cfg.parties.family4.childAges.join(','),
          'dep-date': compact(t.date), 'ret-date': compact(addDays(t.date, cfg.nights)), cabin: 'Y', lang: 'fr', rooms: '1', hotels: t.hotel.ext.sv, sort: 'priceasc',
        });
        stats.searchCalls++; stats.crossCheck++;
        const got = offersFromSearch(j, { gateway: t.gateway, dest: t.hotel.ext.ap, date: t.date, cfg });
        offers.push(...got);
        const f = got.find(o => o.party === 'family4' && o.hotelId === t.hotel.hotelId);
        log(`  cross-check ${t.gateway} ${t.date} ${t.hotel.name}: ${t.otherSource} ${t.otherPrice} $, here ${f ? f.priceTotal + ' $' : 'not sold for the family'}`);
      } catch (e) {
        if (e instanceof ChallengeError || e instanceof BudgetExceeded) throw e;
        log(`  cross-check ${t.key} failed: ${e.message}`);
      }
    }
    // c2) rotating grid on the best destinations
    const grid = gridDates(cfg.window, acfg.gridStepDays, runCount % acfg.gridStepDays);
    const coreFirst = [...grid].sort((a, b) => (inCore(a, cfg) === inCore(b, cfg) ? (a < b ? -1 : 1) : inCore(a, cfg) ? -1 : 1));
    const gridLimit = searchBudget * (acfg.refreshShare + acfg.gridShare);
    outer: for (const date of coreFirst) for (const p of topPairs) {
      if (http.used - used0 >= gridLimit || http.remaining <= 0) break outer;
      await search(p.gw, p.dest, date, 'grid');
    }
    // c3) follow-up days that the +/- 2 day strips show as cheaper
    const known = new Map(); // best exact family total per gateway/day this run
    for (const [k, v] of Object.entries(state.searchTasks)) if (v.day === day && v.min) {
      const [gw, , date] = k.split('|');
      const kk = `${gw}|${date}`;
      known.set(kk, Math.min(known.get(kk) ?? Infinity, v.min));
    }
    for (const c of followUpCandidates(results, cfg)) {
      if (http.remaining <= 0) break;
      if (searchedThisRun.has(`${c.gateway}|${c.dest}|${c.date}`) || state.searchTasks[`${c.gateway}|${c.dest}|${c.date}`]?.day === day) continue;
      const bestKnown = known.get(`${c.gateway}|${c.date}`) ?? Infinity;
      if (!(c.est <= cfg.family.maxShown + 200 || c.est < bestKnown - 100)) continue;
      await search(c.gateway, c.dest, c.date, 'followUps');
    }
    // c4) anything left: extend the grid to the next destinations
    outer2: for (const date of coreFirst) for (const p of extraPairs) {
      if (http.remaining <= 0) break outer2;
      await search(p.gw, p.dest, date, 'extraGrid');
    }
  }

  // keep the scheduling state small
  for (const [k, v] of Object.entries(state.searchTasks)) if (diffDays(day, v.day) > 30 || k.split('|')[2] < day) delete state.searchTasks[k];

}

function inCore(date, cfg) {
  return date >= cfg.window.coreStart && date <= cfg.window.coreEnd;
}

