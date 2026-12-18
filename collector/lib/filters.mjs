// Pure filtering rules: destination allow/deny, stars, all-inclusive, reputation, window, gateway.
import { windowPosition } from './dates.mjs';

export const norm = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ').trim();

// Spelling variants seen in feeds -> canonical French name used in config.countries.
const ALIASES = {
  'republique dominicaine': 'République dominicaine', 'dominican republic': 'République dominicaine',
  'mexico': 'Mexique', 'jamaica': 'Jamaïque', 'st lucia': 'Sainte-Lucie', 'saint lucia': 'Sainte-Lucie', 'ste lucie': 'Sainte-Lucie',
  'grenada': 'Grenade', 'antigua': 'Antigua-et-Barbuda', 'antigua et barbuda': 'Antigua-et-Barbuda', 'antigua and barbuda': 'Antigua-et-Barbuda',
  'barbados': 'Barbade', 'curacao': 'Curaçao', 'st maarten': 'Saint-Martin', 'sint maarten': 'Saint-Martin', 'saint martin st maarten': 'Saint-Martin',
  'st martin': 'Saint-Martin', 'turks and caicos': 'Îles Turques-et-Caïques', 'iles turques et caiques': 'Îles Turques-et-Caïques',
  'cayman islands': 'Îles Caïmans', 'iles caimans': 'Îles Caïmans', 'iles caiman': 'Îles Caïmans',
  'st kitts et nevis': 'Saint-Kitts-et-Nevis', 'st kitts and nevis': 'Saint-Kitts-et-Nevis',
  'st vincent et les grenadines': 'Saint-Vincent-et-les-Grenadines', 'colombia': 'Colombie', 'puerto rico': 'Porto Rico',
  'el salvador': 'Salvador', 'usa': 'États-Unis', 'etats unis': 'États-Unis', 'united states': 'États-Unis', 'hawaii': 'Hawaï',
  'bermuda': 'Bermudes', 'bahamas': 'Bahamas', 'les bahamas': 'Bahamas',
};

/** Canonical French country name, or the input trimmed when unknown. */
export function canonicalCountry(name, cfg) {
  if (!name) return null;
  const n = norm(name);
  if (ALIASES[n]) return ALIASES[n];
  for (const c of [...cfg.countries.allow, ...cfg.countries.deny]) if (norm(c) === n) return c;
  return String(name).trim();
}

/** 'allow' | 'deny' | 'unknown' */
export function classifyCountry(country, cfg) {
  if (!country) return 'unknown';
  const n = norm(country);
  if (cfg.countries.deny.some(c => norm(c) === n)) return 'deny';
  if (cfg.countries.allow.some(c => norm(c) === n)) return 'allow';
  return 'unknown';
}

export function countryForAirport(code, cfg) {
  return cfg.airports[code] ?? null;
}

export const isAllInclusive = meal => /tout.?inclus|all.?inclusive|^AI$/i.test(String(meal ?? '').trim());

/** null when acceptable, otherwise the reason it is rejected. */
export function reputationProblem(rating, reviewCount, cfg) {
  if (rating == null) return null; // no rating: kept, scored lower
  if (rating < cfg.reputation.minRating) return `rating ${rating} < ${cfg.reputation.minRating}`;
  if ((reviewCount ?? 0) < cfg.reputation.minReviews) return `only ${reviewCount ?? 0} reviews`;
  return null;
}

/**
 * Checks a normalized offer against every rule. Returns null if it qualifies, else a short
 * reason string (used for logging counts).
 */
export function rejectReason(o, cfg) {
  if (!cfg.gateways.includes(o.gateway)) return 'gateway';
  if (o.nights !== cfg.nights) return 'nights';
  if (!windowPosition(o.departDate, cfg.window)) return 'window';
  if (!(o.hotel?.stars >= cfg.minStars)) return 'stars';
  if (o.mealPlan && !isAllInclusive(o.mealPlan)) return 'meal';
  const cls = classifyCountry(o.hotel?.country, cfg);
  if (cls === 'deny') return 'country-denied';
  if (cls === 'unknown') return 'country-unknown';
  if (reputationProblem(o.hotel.rating, o.hotel.reviewCount, cfg)) return 'reputation';
  if (o.party === 'adults2' && cfg.excludeAdultsOnly && o.hotel.adultsOnly) return 'adults-only';
  if (!(o.priceTotal > 0)) return 'price';
  return null;
}

/** Splits offers into kept + a {reason: count} summary; logs unknown countries once each. */
export function applyFilters(offers, cfg, log = () => {}) {
  const kept = [], rejected = {}, unknown = new Set();
  for (const o of offers) {
    const r = rejectReason(o, cfg);
    if (!r) { kept.push(o); continue; }
    rejected[r] = (rejected[r] ?? 0) + 1;
    if (r === 'country-unknown') unknown.add(`${o.hotel?.country ?? '?'} (${o.hotel?.destination ?? '?'})`);
  }
  for (const u of unknown) log(`  unknown country excluded: ${u}`);
  return { kept, rejected };
}
