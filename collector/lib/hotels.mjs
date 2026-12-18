// Recognises the same hotel across sources and gives it one display name and one destination.
//
// Air Canada Vacations (no_hotel / svHotelId), Sunwing (no_hotel) and Red Tag (hotel id) all use
// Softvoyage hotel ids, stored as hotel.ext.sv. Hotels sharing that id (and at least one name
// word, as a safety check) form one cluster; hotels without an id fall back to a name key
// (country + significant name words). Each cluster takes the name of its preferred source
// (Air Canada > Sunwing > Red Tag: the cleanest names) and its most precise destination label.
import { norm } from './filters.mjs';

const STOP = new Set(['resort', 'resorts', 'and', 'spa', 'hotel', 'hotels', 'the', 'by', 'all', 'inclusive', 'tout', 'inclus', 'de', 'del', 'la', 'le', 'el', 'les', 'beach', 'suites', 'suite', 'adults', 'only', 'a', 'et', 'y', 'golf', 'club', 'casino', 'wyndham', 'collection']);
export const nameTokens = name => norm(name).split(' ').filter(t => t && !STOP.has(t));
export const nameKey = (name, country) => `${norm(country)}|${[...new Set(nameTokens(name))].sort().join(' ')}`;

const PRIORITY = { aircanada: 3, sunwing: 2, redtag: 1 };

/**
 * Map catalog ref (source:hotelId) -> { cluster, name, destination, rating }. `rating` is the
 * cluster's best-sourced score ({rating, reviewCount, ratingSource}, TripAdvisor preferred), for
 * members whose own source has none.
 */
export function canonicalHotels(catalog) {
  const parent = new Map();
  const find = x => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  const refs = Object.keys(catalog);
  for (const r of refs) parent.set(r, r);
  const bySv = new Map(), byName = new Map();
  for (const r of refs) {
    const h = catalog[r];
    const sv = h.ext?.sv;
    if (sv) {
      const other = bySv.get(sv);
      if (other) {
        const a = new Set(nameTokens(h.name)), b = nameTokens(catalog[other].name);
        if (b.some(t => a.has(t))) union(r, other);
      } else bySv.set(sv, r);
    }
    const nk = nameKey(h.name, h.country);
    if (nk.split('|')[1].split(' ').length >= 2) {
      if (byName.has(nk)) union(r, byName.get(nk)); else byName.set(nk, r);
    }
  }
  const groups = new Map();
  for (const r of refs) { const g = find(r); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(r); }
  const out = new Map();
  for (const members of groups.values()) {
    const best = [...members].sort((a, b) => (PRIORITY[catalog[b].source] ?? 0) - (PRIORITY[catalog[a].source] ?? 0) || (a < b ? -1 : 1))[0];
    const h = catalog[best];
    // destination: the most precise label among the members (live-search region or hotel city
    // beat an airport label), ties going to the preferred source
    const destRef = [...members].filter(m => catalog[m].destination).sort((a, b) => (catalog[b].destinationRank ?? 0) - (catalog[a].destinationRank ?? 0) || (PRIORITY[catalog[b].source] ?? 0) - (PRIORITY[catalog[a].source] ?? 0) || (a < b ? -1 : 1))[0];
    const destination = destRef ? catalog[destRef].destination : '';
    const cluster = members.sort()[0];
    const rated = members.map(m => catalog[m]).filter(x => x.rating != null)
      .sort((a, b) => (b.ratingSource === 'tripadvisor') - (a.ratingSource === 'tripadvisor') || (b.reviewCount ?? 0) - (a.reviewCount ?? 0))[0];
    const rating = rated ? { rating: rated.rating, reviewCount: rated.reviewCount ?? null, ratingSource: rated.ratingSource ?? null } : null;
    for (const m of members) out.set(m, { cluster, name: h.name, destination, rating });
  }
  return out;
}
