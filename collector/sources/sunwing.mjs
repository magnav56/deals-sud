// Source adapter: Sunwing (www.sunwing.ca) merchandising feed.
//
// The public site is a Gatsby build; every page's data is a static JSON file
// (https://www.sunwing.ca/page-data/fr/<page>/page-data.json) holding thousands of "featured"
// offers: hotel, stars, destination, gateway, date, price per adult (2 adults, taxes in).
// No ratings and no family pricing, so this source only feeds the adults2 list, with rating null.
// The booking engine (book.sunwing.ca) is behind DataDome: it is never requested here; the deep
// links simply point to it for a human to open in a browser.

import { compact } from '../lib/dates.mjs';
import { canonicalCountry } from '../lib/filters.mjs';
import { ChallengeError, BudgetExceeded } from '../lib/http.mjs';

export const id = 'sunwing';
export const name = 'Sunwing';

export const PAGES = [
  '', // homepage
  'promotion/packages/family-vacations',
  'promotion/packages/family-of-five-vacations',
  'promotion/packages/all-inclusive-vacation-packages',
  'promotion/packages/exclusives',
  'destinations/mexique',
  'destinations/republique-dominicaine',
  'destinations/jamaique',
  'destinations/costa-rica',
  'destinations/bahamas',
  'destinations/aruba',
  'destinations/panama',
  'destinations/antigua',
  'destinations/honduras',
  'destinations/nicaragua',
  'destinations/sainte-lucie',
  'destinations/st-maarten',
  'destinations/colombie',
];

/** Walks a page-data JSON and returns raw offers (PascalCase on sunwing.ca, camelCase on sister sites). */
export function extractOffers(node, out = []) {
  if (Array.isArray(node)) { for (const x of node) extractOffers(x, out); return out; }
  if (!node || typeof node !== 'object') return out;
  const ai = node.AccommodationInfo || node.accommodationInfo;
  const link = node.DeepLink || node.deepLink;
  if (ai && link) { out.push(node); return out; }
  for (const k in node) extractOffers(node[k], out);
  return out;
}

const pick = (o, k) => o[k] ?? o[k[0].toLowerCase() + k.slice(1)];

/** Normalized adults2 offers from raw feed offers (gateways/dates outside the trip are dropped later). */
export function normalizeOffers(raw, cfg) {
  const out = [];
  for (const o of raw) {
    const ai = pick(o, 'AccommodationInfo') || {};
    const dest = pick(o, 'Destination') || {};
    const gw = pick(o, 'Gateway') || {};
    const link = pick(o, 'DeepLink');
    let noHotel = null;
    try { noHotel = new URL(link).searchParams.get('no_hotel'); } catch { /* ignore */ }
    const collections = (pick(o, 'Collection') || []).map(c => c?.collectionName?.NameOfTheConceptOrCollection || '').join(' | ');
    const hotelName = pick(ai, 'AccommodationName');
    const price = Number(pick(o, 'Price'));
    out.push({
      party: 'adults2',
      source: id,
      hotelId: pick(ai, 'AccommodationCode'),
      group: String(pick(dest, 'ProviderCode') ?? pick(dest, 'Name') ?? ''),
      gateway: pick(gw, 'Code'),
      departDate: String(pick(o, 'DepartureDate') || '').slice(0, 10),
      nights: Number(pick(o, 'Duration')),
      mealPlan: pick(o, 'MealPlan'),
      priceTotal: price * 2,
      hotel: {
        name: hotelName,
        stars: Number(pick(ai, 'StarRating')),
        rating: null,
        reviewCount: null,
        destination: pick(dest, 'Name') || null,
        destinationRank: 1,
        country: canonicalCountry(pick(dest, 'CountryName'), cfg),
        image: null,
        hotelUrl: null,
        adultsOnly: /adult|adulte/i.test(collections) || /adults? only|adultes seulement/i.test(hotelName || ''),
        ratingSource: null,
        ext: { nh: noHotel, sv: noHotel, dd: String(pick(dest, 'ProviderCode') ?? '') },
      },
    });
  }
  return out;
}

export function buildBookUrl(hotel, { gateway, departDate, nights }) {
  const q = new URLSearchParams({
    gateway_dep: gateway, dest_dep: 'ALL', no_hotel: hotel.ext?.nh ?? '', date_dep: compact(departDate), duration: String(nights),
    price_max: '999999', searchtype: 'PA', code_ag: 'rds', language: 'fr', swg_engine: '1',
    nb_rooms: '1', nb_adult_forf: '2', nb_adult: '2', nb_child_forf: '0', nb_child: '0',
  });
  return `https://book.sunwing.ca/cgi-bin/handler.cgi?${q}`;
}

export async function collect({ http, cfg, log, state }) {
  const offers = [];
  const stats = { pages: 0, rawOffers: 0, failedPages: 0 };
  state.etags ??= {};
  try {
    for (const p of PAGES) {
      const url = `https://www.sunwing.ca/page-data/fr/${p ? p + '/' : ''}page-data.json`;
      try {
        const r = await http.request(url, { accept: 'application/json' });
        const raw = extractOffers(JSON.parse(r.body));
        stats.pages++; stats.rawOffers += raw.length;
        state.etags[p || '/'] = r.headers.get('etag');
        // Only the trip's gateways and window matter; filter early to keep memory small.
        offers.push(...normalizeOffers(raw, cfg).filter(o => cfg.gateways.includes(o.gateway) && o.departDate >= cfg.window.bufferStart && o.departDate <= cfg.window.bufferEnd));
      } catch (e) {
        if (e instanceof ChallengeError || e instanceof BudgetExceeded) throw e;
        stats.failedPages++;
        log(`  page ${p || '/'} failed: ${e.message}`);
      }
    }
  } catch (e) {
    if (!(e instanceof BudgetExceeded)) throw Object.assign(e, { partialOffers: offers, stats });
  }
  if (stats.pages === 0) throw Object.assign(new Error('no Sunwing page could be read'), { partialOffers: [], stats });
  return { offers, stats };
}
