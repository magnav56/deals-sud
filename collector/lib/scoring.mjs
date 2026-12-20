// Deal score, 0-100. Higher = better deal. The whole formula lives in scoreDeal().
import { onlineScoreBonus } from './online.mjs';

const clamp01 = x => Math.max(0, Math.min(1, x));
const median = arr => {
  const a = [...arr].sort((x, y) => x - y);
  if (!a.length) return null;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
const starBucket = s => (s >= 5 ? '5' : s >= 4.5 ? '4.5' : '4');

/**
 * Typical ("reference") price for comparable offers: median total of the same party, same star
 * level and same departure month. Falls back to party + month, then party, when a group has
 * fewer than 5 offers.
 */
export function buildReference(deals) {
  const groups = new Map();
  const add = (k, p) => { if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p); };
  for (const d of deals) {
    const m = d.departDate.slice(0, 7);
    add(`${d.party}|${starBucket(d.hotel.stars)}|${m}`, d.priceTotal);
    add(`${d.party}|*|${m}`, d.priceTotal);
    add(`${d.party}|*|*`, d.priceTotal);
  }
  const med = new Map([...groups].map(([k, v]) => [k, { median: median(v), n: v.length }]));
  return d => {
    const m = d.departDate.slice(0, 7);
    for (const k of [`${d.party}|${starBucket(d.hotel.stars)}|${m}`, `${d.party}|*|${m}`, `${d.party}|*|*`]) {
      const g = med.get(k);
      if (g && g.n >= 5) return g.median;
    }
    return med.get(`${d.party}|*|*`)?.median ?? d.priceTotal;
  };
}

/**
 * score = 100 x (0.60 price + 0.25 reputation + 0.15 stars) - penalties
 *
 *  price (0..1)
 *    relative = how cheap vs the reference price of comparable offers:
 *               ratio = price / reference; ratio 0.7 -> 1, 1.0 -> 0.5, 1.3 -> 0
 *    family4  : 0.6 x relative + 0.4 x budget fit, where budget fit is 0 at maxShown (5600 $),
 *               0.4 at the budget (5500 $) and 1 at 85 % of the budget (4675 $)
 *    adults2  : relative only
 *  reputation (0..1)
 *    0.8 x rating part (0-5 scale: TripAdvisor, or TrustYou / 20; 3.5 -> 0, 5.0 -> 1) + 0.2 x review volume (log10(reviews)/4)
 *    no rating at all -> 0.35
 *  stars (0..1): 4 -> 0.33, 4.5 -> 0.67, 5 -> 1
 *  family bonus: +15 when the total is within the budget (5500 $), so deals within the budget
 *               rank above those between the budget and maxShown
 *  penalties: -5 for a buffer-week departure, -5 for a missing rating
 *  online nudge: + up to 3 when another source prices the very same package higher (cross-source
 *               evidence, both real prices; +0.5 per % of gap). Announced "was" prices are never used.
 */
export function scoreDeal(d, referencePrice, cfg) {
  const ratio = d.priceTotal / referencePrice;
  const relative = clamp01((1.3 - ratio) / 0.6);
  let price = relative;
  if (d.party === 'family4') {
    const { budget, maxShown } = cfg.family;
    const fit = clamp01((maxShown - d.priceTotal) / (maxShown - 0.85 * budget));
    price = 0.6 * relative + 0.4 * fit;
  }
  const r = d.hotel.rating;
  const reputation = r == null
    ? 0.35
    : 0.8 * clamp01((r - 3.5) / 1.5) + 0.2 * clamp01(Math.log10(Math.max(1, d.hotel.reviewCount ?? 1)) / 4);
  const stars = clamp01((d.hotel.stars - 3.5) / 1.5);
  let score = 100 * (0.6 * price + 0.25 * reputation + 0.15 * stars);
  if (d.party === 'family4' && d.priceTotal <= cfg.family.budget) score += 15;
  if (!d.inCoreWindow) score -= 5;
  if (r == null) score -= 5;
  if (cfg.online) score += onlineScoreBonus(d, cfg);
  return Math.round(Math.max(0, Math.min(100, score)) * 10) / 10;
}

export function scoreAll(deals, cfg) {
  const ref = buildReference(deals);
  for (const d of deals) d.score = scoreDeal(d, ref(d), cfg);
  return deals;
}
