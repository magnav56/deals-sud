// From normalized offers to the published file. Pure functions (no I/O, no network); run.mjs
// does the reading/writing. Stored data:
//   history.deals[key] = { s: [[day, price]...], f, l }         price series per deal
//   catalog[source:hotelId] = { hotelId, source, name, stars, ... ext }  hotel records
//   market[party][gateway|day|source|group] = { p, k, seen }     cheapest qualifying offer per
//                                                                 queried bucket (feeds byDay)
import { addDays, windowPosition } from './dates.mjs';
import { dealKey, parseKey, recordObservation, summarize, computeFlags, alertsFor, mergeAlerts, pruneHistory } from './history.mjs';
import { rejectReason, canonicalCountry } from './filters.mjs';
import { scoreAll } from './scoring.mjs';
import { canonicalHotels } from './hotels.mjs';
import { attachCrossSource, onlineAlerts } from './online.mjs';

const hotelRef = (source, hotelId) => `${source}:${hotelId}`;
const round2 = n => Math.round(n * 100) / 100;

/** Merges a hotel record, keeping the best destination label and non-null values. */
export function upsertHotel(catalog, o, day) {
  const ref = hotelRef(o.source, o.hotelId);
  const prev = catalog[ref];
  const h = o.hotel;
  const next = { hotelId: o.hotelId, source: o.source, ...(prev || {}), seen: day };
  for (const k of ['name', 'stars', 'country', 'image', 'hotelUrl']) if (h[k] != null && h[k] !== '') next[k] = h[k];
  // a rating is replaced by a newer one; a missing one does not erase it
  if (h.rating != null) { next.rating = h.rating; next.reviewCount = h.reviewCount ?? null; next.ratingSource = h.ratingSource ?? null; }
  next.rating ??= null; next.reviewCount ??= null; next.ratingSource ??= null; next.image ??= null; next.hotelUrl ??= null;
  if (h.destination && (h.destinationRank ?? 0) >= (prev?.destinationRank ?? 0)) { next.destination = h.destination; next.destinationRank = h.destinationRank ?? 0; }
  next.adultsOnly = Boolean(h.adultsOnly || prev?.adultsOnly);
  next.ext = { ...(prev?.ext || {}), ...Object.fromEntries(Object.entries(h.ext || {}).filter(([, v]) => v != null && v !== '')) };
  catalog[ref] = next;
  return next;
}

/**
 * Applies one run's offers: filters, catalog, market (per-day minimum), history.
 * Returns { kept, rejected, observed: Set(keys) }.
 */
export function ingest({ offers, history, catalog, market, day, cfg }) {
  const kept = [], rejected = {}, unknown = new Set();
  for (const o of offers) {
    // a source that sometimes misses the score (TrustYou) reuses the last one known for the hotel
    const known = catalog[hotelRef(o.source, o.hotelId)];
    if (o.hotel.rating == null && known?.rating != null) Object.assign(o.hotel, { rating: known.rating, reviewCount: known.reviewCount, ratingSource: known.ratingSource ?? null });
    o.hotel.country = canonicalCountry(o.hotel.country ?? known?.country, cfg);
    const r = rejectReason(o, cfg);
    if (r) {
      rejected[r] = (rejected[r] ?? 0) + 1;
      if (r === 'country-unknown') unknown.add(`${o.hotel.country ?? '?'} / ${o.hotel.destination ?? '?'}`);
      continue;
    }
    kept.push(o);
  }
  // cheapest observation per deal key in this run
  const byKey = new Map();
  for (const o of kept) {
    o.key = dealKey(o);
    const cur = byKey.get(o.key);
    if (!cur || o.priceTotal < cur.priceTotal) byKey.set(o.key, o);
  }
  for (const o of byKey.values()) upsertHotel(catalog, o, day);

  // market: overwrite every bucket observed this run with this run's minimum
  const runMarket = {};
  for (const o of byKey.values()) {
    const mk = `${o.gateway}|${o.departDate}|${o.source}|${o.group}`;
    const m = (runMarket[o.party] ??= {});
    if (!m[mk] || o.priceTotal < m[mk].p) m[mk] = { p: o.priceTotal, k: o.key, seen: day };
  }
  for (const party of Object.keys(runMarket)) Object.assign((market[party] ??= {}), runMarket[party]);

  // history: family up to familyCap; adults2 the N cheapest per gateway/day (+ keys already tracked)
  const deals = history.deals;
  const adultsByDay = new Map();
  for (const o of byKey.values()) {
    if (o.party !== 'adults2') continue;
    const k = `${o.gateway}|${o.departDate}`;
    if (!adultsByDay.has(k)) adultsByDay.set(k, []);
    adultsByDay.get(k).push(o);
  }
  const adultsKeep = new Set();
  for (const list of adultsByDay.values()) list.sort((a, b) => a.priceTotal - b.priceTotal).slice(0, cfg.history.adults2PerDay).forEach(o => adultsKeep.add(o.key));
  const observed = new Set();
  for (const o of byKey.values()) {
    const track = o.party === 'family4' ? o.priceTotal <= cfg.history.familyCap : adultsKeep.has(o.key);
    if (!track && !deals[o.key]) continue;
    const prevOp = deals[o.key]?.o;
    deals[o.key] = recordObservation(deals[o.key], o.priceTotal, day);
    if (o.operator || prevOp) deals[o.key].o = o.operator || prevOp; // real tour operator (Red Tag rows)
    observed.add(o.key);
  }
  return { kept, rejected, observed, unknown: [...unknown] };
}

/**
 * Forgets deals a source reported as no longer bookable: their history (so they leave the list),
 * their alerts and the per-day minimums that point to them.
 */
export function forgetDeals({ history, market, keys }) {
  const gone = new Set(keys);
  if (!gone.size) return 0;
  let n = 0;
  for (const k of gone) if (history.deals[k]) { delete history.deals[k]; n++; }
  history.alerts = (history.alerts ?? []).filter(a => !gone.has(a.dealId));
  for (const party of Object.keys(market)) for (const [mk, v] of Object.entries(market[party])) if (gone.has(v.k)) delete market[party][mk];
  return n;
}

/**
 * One-time data migrations, applied in order and recorded in history.migrations so a later run
 * never applies one twice.
 *   redtag-verified-only: Red Tag prices stored before 2026-12-19 were search-feed prices, some far
 *   below the price Red Tag confirms when booking. Drop every Red Tag history entry (family and
 *   2 adults), alert and per-day minimum; from then on only verified Red Tag prices are stored.
 */
export const MIGRATIONS = [
  {
    id: 'redtag-verified-only',
    apply({ history, market, sourceState }) {
      const keys = Object.keys(history.deals).filter(k => parseKey(k)?.source === 'redtag');
      for (const k of keys) delete history.deals[k];
      const alerts = (history.alerts ?? []).length;
      history.alerts = (history.alerts ?? []).filter(a => parseKey(a.dealId ?? '')?.source !== 'redtag');
      let buckets = 0;
      for (const party of Object.keys(market)) for (const [mk, v] of Object.entries(market[party])) {
        if (mk.split('|')[2] === 'redtag' || parseKey(v.k ?? '')?.source === 'redtag') { delete market[party][mk]; buckets++; }
      }
      if (sourceState.redtag) delete sourceState.redtag.calendars;
      return `${keys.length} Red Tag price series, ${alerts - history.alerts.length} alerts and ${buckets} per-day minimums removed`;
    },
  },
];

export function migrateStores({ history, market, sourceState }) {
  history.migrations ??= [];
  const done = [];
  for (const m of MIGRATIONS) {
    if (history.migrations.includes(m.id)) continue;
    done.push(`${m.id}: ${m.apply({ history, market, sourceState })}`);
    history.migrations.push(m.id);
  }
  return done;
}

/** Removes stale data from every store. */
export function pruneAll({ history, catalog, market, day, cfg }) {
  history.deals = pruneHistory(history.deals, { day, cfg });
  const minSeen = addDays(day, -cfg.publish.byDayMaxAgeDays);
  for (const party of Object.keys(market)) {
    for (const [mk, v] of Object.entries(market[party])) {
      const date = mk.split('|')[1];
      if (v.seen < minSeen || date < day) delete market[party][mk];
    }
  }
  const used = new Set();
  for (const k of Object.keys(history.deals)) { const p = parseKey(k); used.add(hotelRef(p.source, p.hotelId)); }
  for (const party of Object.keys(market)) for (const v of Object.values(market[party])) { const p = parseKey(v.k); if (p) used.add(hotelRef(p.source, p.hotelId)); }
  for (const ref of Object.keys(catalog)) if (!used.has(ref)) delete catalog[ref];
}

/** Turns a stored key + hotel record into a published deal (without score/flags). */
function makeDeal(key, entry, catalog, adapters, cfg, canon) {
  const p = parseKey(key);
  if (!p) return null;
  const h = catalog[hotelRef(p.source, p.hotelId)];
  const adapter = adapters[p.source];
  if (!h || !adapter) return null;
  const sum = summarize(entry);
  const pos = windowPosition(p.departDate, cfg.window);
  const size = cfg.parties[p.party].size;
  const c = canon?.get(hotelRef(p.source, p.hotelId));
  // no score from this source: borrow the one another source gives for the same hotel
  const rt = h.rating != null ? { rating: h.rating, reviewCount: h.reviewCount ?? null, ratingSource: h.ratingSource ?? null } : c?.rating ?? { rating: null, reviewCount: null, ratingSource: null };
  const deal = {
    id: key,
    party: p.party,
    hotel: { name: c?.name ?? h.name, stars: h.stars, rating: rt.rating, reviewCount: rt.reviewCount, ratingSource: rt.rating != null ? rt.ratingSource : null, destination: c?.destination ?? h.destination ?? '', country: h.country ?? '', image: h.image ?? null },
    gateway: p.gateway,
    departDate: p.departDate,
    nights: p.nights,
    operator: entry.o || adapter.name,
    source: p.source,
    priceTotal: sum.current,
    pricePerPerson: round2(sum.current / size),
    bookUrl: adapter.buildBookUrl(h, p, cfg),
    hotelUrl: h.hotelUrl ?? null,
    inCoreWindow: pos === 'core',
    history: {
      firstSeen: sum.firstSeen,
      lastSeen: sum.lastSeen,
      previousPrice: sum.previousPrice,
      lowestEver: sum.lowestEver,
      lowestSince: sum.lowestSince,
      series: sum.series.slice(-cfg.history.maxSeriesPoints),
    },
    flags: [],
    score: 0,
  };
  Object.defineProperty(deal, 'cluster', { value: c?.cluster ?? hotelRef(p.source, p.hotelId), enumerable: false });
  // re-check the rules with the current hotel record (a rating can change)
  const reason = rejectReason({ ...p, hotel: { ...h, ...rt }, priceTotal: sum.current }, cfg);
  return reason ? null : deal;
}

/**
 * Builds the published lists: family4 (total <= maxShown) and adults2 (best by score), plus the
 * alerts of the day (local history + online evidence + deal-site posts). Candidates are deals seen
 * in the last publish.maxAgeDays days. sitePosts = matched deal-site posts (collector/signals).
 */
export function buildDeals({ history, catalog, day, trackingSince, cfg, adapters, sitePosts = [] }) {
  const minSeen = addDays(day, -(cfg.publish.maxAgeDays - 1));
  const canon = canonicalHotels(catalog);
  const candidates = [];
  for (const [key, entry] of Object.entries(history.deals)) {
    if ((entry.l ?? entry.f) < minSeen) continue;
    const d = makeDeal(key, entry, catalog, adapters, cfg, canon);
    if (!d || d.departDate < day) continue;
    d.flags = computeFlags(entry, { party: d.party, day, trackingSince, cfg });
    candidates.push(d);
  }
  // online evidence first: the score takes it into account (a small nudge)
  const sourceNames = Object.fromEntries(Object.values(adapters).map(a => [a.id, a.name]));
  if (cfg.online) attachCrossSource(candidates, { day, cfg, sourceNames });
  scoreAll(candidates, cfg);
  const byScore = (a, b) => b.score - a.score || a.priceTotal - b.priceTotal || (a.id < b.id ? -1 : 1);
  const family = dedupe(candidates.filter(d => d.party === 'family4' && d.priceTotal <= cfg.family.maxShown)).sort(byScore);
  const adults2 = dedupe(candidates.filter(d => d.party === 'adults2')).sort(byScore).slice(0, cfg.publish.adults2Max);
  // today's alerts, most significant first: family before adults2, then under-budget, new low,
  // price drop, cheaper than elsewhere (online), then the bigger drop in dollars; deal-site posts last
  const TYPE = { 'new-under-budget': 0, 'lowest-ever': 1, 'price-drop': 2, 'online-cross-source': 3 };
  const ranked = [];
  const listed = new Map([...family, ...adults2].map(d => [d.id, d]));
  for (const d of listed.values()) {
    const drop = d.history.previousPrice != null ? d.history.previousPrice - d.priceTotal : 0;
    for (const a of alertsFor(d, history.deals[d.id], { day, trackingSince, cfg })) ranked.push({ a, r: [d.party === 'family4' ? 0 : 1, TYPE[a.type], -drop, d.priceTotal] });
  }
  if (cfg.online) {
    history.onlineFacts ??= {};
    for (const a of onlineAlerts({ deals: [...listed.values()], sitePosts, facts: history.onlineFacts, day, trackingSince, cfg })) {
      const d = a.dealId ? listed.get(a.dealId) : null;
      const gap = d?.online?.[0]?.savings ?? 0;
      ranked.push({ a, r: d ? [d.party === 'family4' ? 0 : 1, TYPE[a.type], -gap, d.priceTotal] : [2, 0, 0, 0] });
    }
  }
  ranked.sort((x, y) => { for (let i = 0; i < x.r.length; i++) if (x.r[i] !== y.r[i]) return x.r[i] - y.r[i]; return 0; });
  history.alerts = mergeAlerts(history.alerts, ranked.map(x => x.a), { day, cfg });
  return { family, adults2, candidates };
}

/**
 * Same hotel (across sources) + gateway + day + nights + party: only the cheaper deal is listed
 * (both stay in the history). Ties go to the most recently seen, then the id.
 */
export function dedupe(deals) {
  const best = new Map();
  for (const d of deals) {
    const k = `${d.party}|${d.cluster ?? d.id}|${d.gateway}|${d.departDate}|${d.nights}`;
    const b = best.get(k);
    if (!b || d.priceTotal < b.priceTotal || (d.priceTotal === b.priceTotal && (d.history.lastSeen > b.history.lastSeen || (d.history.lastSeen === b.history.lastSeen && d.id < b.id)))) best.set(k, d);
  }
  return [...best.values()];
}

/** Cheapest qualifying price per departure day and gateway, per party. */
export function buildByDay({ market, catalog, publishedIds, day, cfg, adapters }) {
  const out = { family4: [], adults2: [] };
  const canon = canonicalHotels(catalog);
  const minSeen = addDays(day, -cfg.publish.byDayMaxAgeDays);
  for (const party of ['family4', 'adults2']) {
    const best = new Map();
    for (const [mk, v] of Object.entries(market[party] || {})) {
      const [gateway, date] = mk.split('|');
      if (v.seen < minSeen || date < day || !windowPosition(date, cfg.window) || !cfg.gateways.includes(gateway)) continue;
      const bk = `${date}|${gateway}`;
      if (!best.has(bk) || v.p < best.get(bk).p) best.set(bk, v);
    }
    for (const [bk, v] of best) {
      const [date, gateway] = bk.split('|');
      const p = parseKey(v.k);
      const h = p && catalog[hotelRef(p.source, p.hotelId)];
      const adapter = p && adapters[p.source];
      if (!h || !adapter) continue;
      out[party].push({ date, gateway, minPrice: v.p, dealId: publishedIds.has(v.k) ? v.k : null, hotelName: canon.get(hotelRef(p.source, p.hotelId))?.name ?? h.name, bookUrl: adapter.buildBookUrl(h, p, cfg) });
    }
    out[party].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.gateway.localeCompare(b.gateway)));
  }
  return out;
}

export function buildOutput({ now, trackingSince, cfg, sourcesStatus, family, adults2, byDay, alerts }) {
  return {
    generatedAt: now.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    trackingSince,
    window: { ...cfg.window },
    family: { adults: cfg.family.adults, childAges: [...cfg.family.childAges], budget: cfg.family.budget, maxShown: cfg.family.maxShown },
    sources: sourcesStatus,
    deals: [...family, ...adults2],
    byDay,
    alerts,
  };
}
