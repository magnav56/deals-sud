import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { config as liveCfg } from '../config.mjs';
// The fixtures are written around a 5000 $ budget and a 5500 $ display cap: pin them so the tests
// check the logic, whatever the real trip settings in config.mjs are.
const cfg = { ...liveCfg, family: { ...liveCfg.family, budget: 5000, maxShown: 5500 } };
import * as acv from '../sources/aircanada.mjs';
import * as sw from '../sources/sunwing.mjs';
import { rejectReason } from '../lib/filters.mjs';

const fx = name => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const search = () => JSON.parse(fx('acv-search-YQB-PUJ-20270801.json'));

test('ACV promo page: promo id, travel dates, gateways, destinations', () => {
  const p = acv.parsePromoPage(fx('acv-promo-page.html'));
  assert.equal(p.id, 'reservez-tot-economisez-gros');
  assert.equal(p.start, '20270401');
  assert.ok(p.gateways.includes('YUL') && p.gateways.includes('YQB'));
  assert.ok(p.destinations.some(d => d.code === 'PUJ' && d.tts === '10'));
  assert.equal(acv.labelCity('Punta Cana, République dominicaine (PUJ)'), 'Punta Cana');
  assert.equal(acv.labelCity('Sainte-Lucie (UVF)'), 'Sainte-Lucie');
  assert.deepEqual(acv.promoLinks('<a href="/fr/toutes-les-offres/abc">x</a><a href="/fr/toutes-les-offres/abc/">y</a>'), ['/fr/toutes-les-offres/abc']);
});

test('ACV live search: exact family totals for the queried day + adults2 strip', () => {
  const offers = acv.offersFromSearch(search(), { gateway: 'YQB', dest: 'PUJ', date: '2027-08-01', cfg });
  const fam = offers.filter(o => o.party === 'family4');
  const adults = offers.filter(o => o.party === 'adults2');
  assert.equal(fam.length, 3);
  const sun = fam.find(o => o.hotelId === 'PUJSUN');
  assert.equal(sun.priceTotal, 6936); // 2 x 2199 + 2 x 1269
  assert.equal(sun.departDate, '2027-08-01');
  assert.equal(sun.hotel.country, 'République dominicaine');
  assert.equal(sun.hotel.rating, 4);
  assert.match(sun.hotel.image, /^https:\/\/vacations\.aircanada\.com\/\.imaging\/focalarea\/wide\/800x\//);
  assert.equal(rejectReason(sun, cfg), null);
  assert.equal(adults.length, 15); // 3 hotels x 5 days
  const a = adults.find(o => o.hotelId === 'PUJSUN' && o.departDate === '2027-08-02');
  assert.equal(a.priceTotal, 2 * 1959);
});

test('ACV live search: never emits a family price that is not for 2 adults + 10 and 7 on that day', () => {
  const j = search();
  j.results.packages[0].pricing.perPaxType = j.results.packages[0].pricing.perPaxType.map(x => (x.paxAge === 7 ? { ...x, paxAge: 12 } : x));
  j.results.packages[1].information.checkIn = '20270802';
  const fam = acv.offersFromSearch(j, { gateway: 'YQB', dest: 'PUJ', date: '2027-08-01', cfg }).filter(o => o.party === 'family4');
  assert.deepEqual(fam.map(o => o.hotelId), [j.results.packages[2].hotelId]);
});

test('ACV promotions: adults2 offers, adults-only and family-capable rooms detected', () => {
  const offers = acv.offersFromPromotions(JSON.parse(fx('acv-promotions-YQB-PUJ-2027-08.json')), { gateway: 'YQB', dest: 'PUJ', city: 'Punta Cana', cfg });
  assert.equal(offers.length, 4);
  const o = offers[0];
  assert.equal(o.party, 'adults2');
  assert.equal(o.priceTotal, 2 * 2299);
  assert.equal(o.hotel.ext.sv, '11957');
  assert.equal(o.hotel.ext.dd, '10');
  assert.equal(offers.filter(x => x.hotel.adultsOnly).length, 1);
  assert.equal(offers.find(x => x.hotel.adultsOnly).familyRoom, false);
});

test('ACV follow-up candidates estimate neighbour days from the price strip', () => {
  const c = acv.followUpCandidates([{ gateway: 'YQB', dest: 'PUJ', date: '2027-08-01', json: search() }], cfg);
  const best = c[0];
  assert.equal(best.date, '2027-08-02'); // adult price 1959 vs 2199 on the queried day
  assert.equal(best.est, 6936 + 2 * (1959 - 2199));
});

test('ACV bookUrl opens the hotel with the right day and family occupancy (same mapping as the site)', () => {
  const hotel = { hotelId: 'PUJSUN', name: 'Sunscape Coco Punta Cana', ext: { sv: '12445', dd: '10' } };
  const url = acv.buildBookUrl(hotel, { party: 'family4', gateway: 'YUL', departDate: '2027-07-07', nights: 7 }, cfg);
  assert.equal(new URL(url).pathname, '/fr/forfaits/produit-details');
  const p = acv.bookUrlToSearchParams(url);
  assert.deepEqual(p, {
    orig: 'YUL', destId: 'PUJSUN', destType: 'HOTEL', dest: '10', adults: '2', 'child-ages': '10,7',
    'dep-date': '20270707', 'ret-date': '20270714', cabin: 'Y', lang: 'fr', rooms: '1', hotels: '12445', sort: 'priceasc',
  });
  const a = acv.bookUrlToSearchParams(acv.buildBookUrl(hotel, { party: 'adults2', gateway: 'YQB', departDate: '2027-08-30', nights: 7 }, cfg));
  assert.equal(a['child-ages'], undefined);
  assert.equal(a.orig, 'YQB');
  assert.equal(a['ret-date'], '20270906');
});

test('Sunwing feed: offers extracted and normalized (2 adults, no rating)', () => {
  const raw = sw.extractOffers(JSON.parse(fx('sunwing-page-data.json')));
  assert.equal(raw.length, 3);
  const offers = sw.normalizeOffers(raw, cfg);
  const o = offers[0];
  assert.equal(o.party, 'adults2');
  assert.equal(o.priceTotal, raw[0].Price * 2);
  assert.equal(o.hotel.rating, null);
  assert.equal(o.hotel.country, 'République dominicaine');
  assert.equal(o.departDate, '2027-06-16');
  assert.equal(rejectReason(o, cfg), 'window'); // mid-June: outside the trip window
  const url = new URL(sw.buildBookUrl(o.hotel, { gateway: 'YQB', departDate: '2027-07-09', nights: 7 }));
  assert.equal(url.host, 'book.sunwing.ca');
  assert.equal(url.searchParams.get('gateway_dep'), 'YQB');
  assert.equal(url.searchParams.get('date_dep'), '20270709');
  assert.equal(url.searchParams.get('no_hotel'), o.hotel.ext.nh);
  assert.equal(url.searchParams.get('nb_adult'), '2');
});

test('Sunwing: a Cuban offer is rejected', () => {
  const raw = sw.extractOffers(JSON.parse(fx('sunwing-page-data.json')));
  const cuba = structuredClone(raw[0]);
  cuba.Destination = { Name: 'Varadero', ProviderCode: '5', CountryName: 'Cuba' };
  cuba.DepartureDate = '2027-07-10T00:00:00';
  cuba.AccommodationInfo = { ...cuba.AccommodationInfo, StarRating: 5 };
  const [ok] = sw.normalizeOffers([{ ...cuba, Destination: { Name: 'Cancun', ProviderCode: '2', CountryName: 'Mexique' } }], cfg);
  assert.equal(rejectReason(ok, cfg), null); // same offer in Mexico passes
  const [o] = sw.normalizeOffers([cuba], cfg);
  assert.equal(rejectReason(o, cfg), 'country-denied');
});
