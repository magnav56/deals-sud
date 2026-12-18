import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { config as liveCfg } from '../config.mjs';
// The fixtures are written around a 5000 $ budget and a 5500 $ display cap: pin them so the tests
// check the logic, whatever the real trip settings in config.mjs are.
const cfg = { ...liveCfg, family: { ...liveCfg.family, budget: 5000, maxShown: 5500 } };
import * as rt from '../sources/redtag.mjs';
import { rejectReason } from '../lib/filters.mjs';
import { canonicalHotels, nameKey } from '../lib/hotels.mjs';
import { dedupe } from '../lib/pipeline.mjs';
import { scoreDeal } from '../lib/scoring.mjs';

const fx = name => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const results = () => JSON.parse(fx('redtag-results-YQB-20270712.json'));

test('Red Tag search page: session id and departure date', () => {
  const s = rt.parseSearchPage(fx('redtag-search-page.html'));
  assert.match(s.sid, /^[0-9a-f]{32}$/);
  assert.equal(s.deptDate, '20270712');
  assert.equal(rt.parseSearchPage('<html>blocked</html>'), null);
});

test('Red Tag rows: family total, real operator, TrustYou /100 -> /5', () => {
  const offers = rt.offersFromResults(results(), { gateway: 'YQB', date: '2027-07-12', cfg });
  const fam = offers.filter(o => o.party === 'family4');
  assert.equal(fam.length, 3);
  const v = fam.find(o => o.hotelId === '1714');
  assert.equal(v.priceTotal, 5153.6); // 2 x 1603.60 + 2 x 973.20
  assert.equal(v.operator, 'Vacances Transat');
  assert.equal(v.hotel.name, 'Viva Tangerine By Wyndham');
  assert.equal(v.hotel.country, 'République dominicaine');
  assert.equal(v.hotel.ratingSource, 'trustyou');
  assert.ok(v.hotel.rating > 0 && v.hotel.rating <= 5);
  assert.equal(v.mealPlan, 'AI');
  assert.equal(v.hotel.ext.loc, '13');
  assert.equal(rejectReason(v, cfg) === null || rejectReason(v, cfg) === 'reputation', true);
  // the +/- 3 day per-star grid becomes adults2 prices (double occupancy x 2)
  const grid = offers.filter(o => o.party === 'adults2');
  assert.ok(grid.length >= 3);
  assert.ok(grid.every(o => o.hotel.partial && o.priceTotal > 0));
  assert.equal(grid.find(o => o.hotelId === '1596').priceTotal, 2 * 1877);
});

test('Red Tag: rows with other occupancy or another day are not family prices', () => {
  const j = results();
  delete j.packageResults.rows[0].rateInfo.pricingInfo.passengers.C07;
  j.packageResults.rows[1].package.depDate = '2027-07-13';
  const fam = rt.offersFromResults(j, { gateway: 'YQB', date: '2027-07-12', cfg }).filter(o => o.party === 'family4');
  assert.deepEqual(fam.map(o => o.hotelId), ['10890']);
});

test('Red Tag: grid offers are completed from known hotels, unknown ones dropped', () => {
  const offers = rt.offersFromResults(results(), { gateway: 'YQB', date: '2027-07-12', cfg });
  const catalog = { 'redtag:1596': { hotelId: '1596', source: 'redtag', name: 'Occidental Caribe', country: 'République dominicaine', destination: 'Punta Cana', rating: 4.3, reviewCount: 5000, ratingSource: 'trustyou', ext: { loc: '10', sv: '1596' } } };
  const { offers: done, dropped } = rt.completeGridOffers(offers, catalog);
  const oc = done.find(o => o.party === 'adults2' && o.hotelId === '1596');
  assert.equal(oc.hotel.country, 'République dominicaine');
  assert.equal(oc.hotel.rating, 4.3);
  assert.equal(oc.hotel.partial, undefined);
  assert.equal(rejectReason(oc, cfg), null);
  assert.ok(dropped > 0);
  assert.ok(done.every(o => !o.hotel.partial));
});

test('Red Tag booking link reopens that hotel, day and occupancy', () => {
  const u = new URL(rt.buildBookUrl({ hotelId: '1714', ext: { loc: '13' } }, { party: 'family4', gateway: 'YQB', departDate: '2027-07-12' }, cfg));
  assert.equal(u.host, 'secure-res.redtag.ca');
  const q = u.searchParams;
  assert.equal(q.get('hotel_no'), '1714');
  assert.equal(q.get('destType'), 'hotel');
  assert.equal(q.get('dest_dep'), '13');
  assert.equal(q.get('gateway_dep'), 'YQB');
  assert.equal(q.get('remember_dep'), 'Quebec');
  assert.equal(q.get('date'), '20270712');
  assert.deepEqual(q.getAll('child[]'), ['10', '7']);
  assert.equal(q.get('numberOfChildren'), '2');
  const a = new URL(rt.buildBookUrl({ hotelId: '1714', ext: { loc: '13' } }, { party: 'adults2', gateway: 'YUL', departDate: '2027-07-12' }, cfg)).searchParams;
  assert.equal(a.get('numberOfChildren'), '0');
  assert.deepEqual(a.getAll('child[]'), []);
});

test('Red Tag date plan: refresh days, cheap days, then a rotating grid, no repeat the same day', () => {
  const state = { cheapDays: { YUL: ['2027-08-19', '2027-07-03'] }, searched: { 'YUL|2027-07-20': '2026-12-18' } };
  const d = rt.pickSearchDates({ cfg, gateway: 'YUL', n: 9, runCount: 3, state, day: '2026-12-18', refreshDates: ['2027-07-20', '2027-07-08'] });
  assert.equal(d.length, 9);
  assert.ok(d.includes('2027-07-08') && d.includes('2027-08-19') && d.includes('2027-07-03'));
  assert.ok(!d.includes('2027-07-20'), 'already searched today');
  assert.ok(d.every(x => x >= cfg.window.bufferStart && x <= cfg.window.bufferEnd));
});

test('same hotel across sources gets one name and destination (Softvoyage id, then name)', () => {
  const catalog = {
    'aircanada:PUJRPB': { source: 'aircanada', hotelId: 'PUJRPB', name: 'Riu Palace Bavaro', destination: 'Punta Cana', country: 'République dominicaine', ext: { sv: '1001' } },
    'redtag:1001': { source: 'redtag', hotelId: '1001', name: 'Riu Palace Bávaro Resort - All Inclusive', destination: 'Bavaro', country: 'République dominicaine', ext: { sv: '1001' } },
    'sunwing:PUJRPB': { source: 'sunwing', hotelId: 'PUJRPB', name: 'RIU Palace Bavaro', destination: 'Punta Cana', country: 'République dominicaine', ext: { sv: '1001' } },
    'redtag:2222': { source: 'redtag', hotelId: '2222', name: 'Dreams Jade Resort And Spa', destination: 'Riviera Maya', country: 'Mexique', ext: { sv: '2222' } },
    'sunwing:CUNJAD': { source: 'sunwing', hotelId: 'CUNJAD', name: 'Dreams Jade Resort & Spa', destination: 'Riviera Maya', country: 'Mexique', ext: {} },
    'redtag:3333': { source: 'redtag', hotelId: '3333', name: 'Riu Palace Punta Cana', destination: 'Punta Cana', country: 'République dominicaine', ext: { sv: '3333' } },
  };
  const c = canonicalHotels(catalog);
  assert.equal(c.get('redtag:1001').name, 'Riu Palace Bavaro');
  assert.equal(c.get('redtag:1001').destination, 'Punta Cana');
  assert.equal(c.get('sunwing:PUJRPB').cluster, c.get('aircanada:PUJRPB').cluster);
  assert.equal(c.get('redtag:2222').cluster, c.get('sunwing:CUNJAD').cluster);
  assert.equal(c.get('redtag:2222').name, 'Dreams Jade Resort & Spa');
  assert.notEqual(c.get('redtag:3333').cluster, c.get('redtag:1001').cluster);
  assert.equal(nameKey('Dreams Jade Resort And Spa', 'Mexique'), nameKey('DREAMS JADE RESORT & SPA', 'mexique'));
});

test('dedupe keeps the cheaper of two sources for the same hotel, gateway, day and party', () => {
  const mk = (id, price, cluster, party = 'family4', gateway = 'YUL') => {
    const d = { id, party, gateway, departDate: '2027-07-10', nights: 7, priceTotal: price, history: { lastSeen: '2026-12-18' } };
    Object.defineProperty(d, 'cluster', { value: cluster, enumerable: false });
    return d;
  };
  const out = dedupe([mk('a', 5200, 'X'), mk('b', 5100, 'X'), mk('c', 5000, 'X', 'adults2'), mk('d', 5300, 'X', 'family4', 'YQB'), mk('e', 4000, 'Y')]);
  assert.deepEqual(out.map(d => d.id).sort(), ['b', 'c', 'd', 'e']);
});

test('family score favours totals within the 5000 $ budget over 5001-5500 $', () => {
  const d = p => ({ party: 'family4', priceTotal: p, departDate: '2027-07-10', inCoreWindow: true, hotel: { stars: 4, rating: 4.0, reviewCount: 300 } });
  const good = { ...d(5400), hotel: { stars: 5, rating: 4.8, reviewCount: 20000 } };
  assert.ok(scoreDeal(d(5000), 5500, cfg) > scoreDeal(good, 5500, cfg), 'a plain deal within budget beats an excellent one above it');
  assert.ok(scoreDeal(d(5000), 5500, cfg) - scoreDeal(d(5001), 5500, cfg) >= 14);
});
