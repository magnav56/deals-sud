// Red Tag: only verified prices are published (no network: a fake HTTP client serves fixtures).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { config as liveCfg } from '../config.mjs';
// The fixtures are written around a 5000 $ budget and a 5500 $ display cap: pin them so the tests
// check the logic, whatever the real trip settings in config.mjs are.
const cfg = { ...liveCfg, family: { ...liveCfg.family, budget: 5000, maxShown: 5500 } };
import * as rt from '../sources/redtag.mjs';
import { dealKey } from '../lib/history.mjs';
import { ingest, pruneAll, buildDeals, buildByDay, migrateStores, forgetDeals } from '../lib/pipeline.mjs';
import { byId as adapters } from '../sources/index.mjs';

const fx = name => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const DAY = '2026-12-19';

test('hotel page: options with their seq, cheapest first, and the verification link', () => {
  const p = rt.parseHotelPage(fx('redtag-hotel-page.html'));
  assert.equal(p.options.length, 4);
  assert.deepEqual(p.options.map(o => [o.seq, o.op, o.total]), [[0, 'SQV', 5454.68], [1, 'SQV', 5671.38], [2, 'VAC', 6620.08], [3, 'VAC', 6878.98]]);
  assert.ok(p.options.every(o => o.depDate === '2027-07-14' && o.nights === 7));
  assert.match(p.verifyLink, /\/vacations\/verify\/ajaxvfresults\?sid=[0-9a-f]{32}&hotel_id=9575$/);
  assert.equal(p.arkose, false);
  assert.equal(rt.parseHotelPage(fx('redtag-search-page.html')), null, 'a search page is not a hotel page');
  assert.equal(rt.parseHotelPage(fx('redtag-hotel-page.html').replace('ARKOSE_FEATURE = 0', 'ARKOSE_FEATURE = 1')).arkose, true);
});

test('verification: live total for the exact family (real case: Sunquest 5454.68 $ in search, 7799.02 $ verified)', () => {
  const j = JSON.parse(fx('redtag-verify-9575-YUL-20270714.json'));
  const v = rt.parseVerify(j, { date: '2027-07-14', hotelId: '9575', cfg });
  assert.equal(v.ok, true);
  assert.equal(v.total, 7799.02); // 2 x 3018.48 + 2 x 881.03
  assert.equal(v.operator, 'Vacances Sunquest');
  assert.equal(v.mealPlan, 'AI');
  assert.equal(v.alert.status, 'up');
  assert.equal(rt.parseVerify(j, { date: '2027-07-15', hotelId: '9575', cfg }).ok, false, 'another day');
  assert.equal(rt.parseVerify(j, { date: '2027-07-14', hotelId: '1', cfg }).ok, false, 'another hotel');
  const two = structuredClone(j);
  delete two.cartResult.products.rateInfo.pricingInfo.passengers.C07;
  assert.equal(rt.parseVerify(two, { date: '2027-07-14', hotelId: '9575', cfg }).reason, 'other party');
  const gone = rt.parseVerify(JSON.parse(fx('redtag-verify-unavailable.json')), { date: '2027-07-30', hotelId: '12445', cfg });
  assert.deepEqual([gone.ok, gone.unavailable, gone.code], [false, true, 'V107']);
  assert.equal(rt.parseVerify({ error: { code: 6, message: 'x' } }, { date: '2027-07-14', cfg }).unavailable, false, 'session error is not "sold out"');
  assert.equal(rt.parseVerify(null, { date: '2027-07-14', cfg }).ok, false);
});

test('verification queue: stale published deals, then the best date of each hotel, ratio-corrected', () => {
  const c = (gw, date, hotelId, op, price, extra = {}) => [dealKey({ party: 'family4', source: 'redtag', hotelId, gateway: gw, departDate: date, nights: 7 }), { gw, date, hotelId, op, price, seen: DAY, ...extra }];
  const cands = Object.fromEntries([
    c('YUL', '2027-07-01', 'A', 'SQV', 4800), c('YUL', '2027-07-02', 'A', 'SQV', 4900), c('YUL', '2027-07-03', 'A', 'SQV', 4950),
    c('YUL', '2027-07-01', 'B', 'VAT', 5300), c('YQB', '2027-07-05', 'C', 'VAT', 5600),
    c('YUL', '2027-07-04', 'D', 'VAT', 5800), // above maxShown + feedSlack: not queued
    c('YUL', '2027-07-06', 'E', 'SQV', 4000, { checked: DAY }), // already done today
    c('YUL', '2027-07-07', 'F', 'SWG', 4100, { checked: '2026-12-17' }), // verified earlier, nothing listable
    c('YUL', '2027-07-08', 'G', 'SQV', 4500), // its hotel's Sunquest prices came back 40 % dearer
  ]);
  const published = [
    { key: 'family4_redtag_P_YUL_2027-07-09_7n', gateway: 'YUL', departDate: '2027-07-09', hotelId: 'P', price: 5400, lastSeen: '2026-12-17' },
    { key: 'family4_redtag_Q_YUL_2027-07-10_7n', gateway: 'YUL', departDate: '2027-07-10', hotelId: 'Q', price: 5000, lastSeen: '2026-12-18' },
    { key: 'family4_redtag_R_YUL_2027-07-11_7n', gateway: 'YUL', departDate: '2027-07-11', hotelId: 'R', price: 5000, lastSeen: DAY },
  ];
  const q = rt.verificationQueue({ cands, published, ratios: { 'G|SQV': { r: 1.4, day: '2026-12-18' } }, day: DAY, cfg });
  assert.deepEqual(q.map(i => `${i.hotelId}${i.departDate.slice(8)}`), ['Q10', 'P09', 'A01', 'B01', 'C05', 'A02', 'A03', 'F07']);
  assert.ok(!q.some(i => i.hotelId === 'G'), '4500 x 1.4 > 5700: not worth a verification');
});

// ---- the adapter end to end, with a fake HTTP client --------------------------------------
function fakeHttp({ verify }) {
  const log = [];
  const res = (body, status = 200) => ({ status, body, headers: { get: () => null, getSetCookie: () => ['PHPSESSID=abc; path=/'] } });
  const hotelPage = hid => fx('redtag-hotel-page.html').replaceAll('9575', hid).replaceAll('2027-07-14', '2027-07-12');
  return {
    log,
    used: 0,
    get remaining() { return 100 - this.used; },
    setHostInterval() {},
    async request(url, opts = {}) {
      this.used++;
      const u = new URL(url);
      log.push(`${opts.method ?? 'GET'} ${u.pathname.replace('/vacations/', '')}${u.searchParams.get('hotel_id') ? ` ${u.searchParams.get('hotel_id')}` : ''}${u.searchParams.get('rid') ? ` rid=${u.searchParams.get('rid')}` : ''}`);
      if (u.pathname.endsWith('/search')) return res(fx('redtag-search-page.html'));
      if (u.pathname.endsWith('/ajaxRefineSearchresults')) return res(fx('redtag-results-YQB-20270712.json'));
      if (u.pathname.endsWith('/ajaxmorepage')) return res(JSON.stringify({ packageResults: { rows: [], pagination: { totalPage: 18 } } }));
      if (u.pathname.endsWith('/search/hotel')) return res(hotelPage(u.searchParams.get('hotel_id')));
      if (u.pathname.endsWith('/ajaxvfresults')) return res(verify(u.searchParams.get('hotel_id'), u.searchParams.get('rid')));
      throw new Error(`unexpected ${url}`);
    },
  };
}
const verifyOk = (hid, total) => {
  const j = JSON.parse(fx('redtag-verify-9575-YUL-20270714.json').replaceAll('9575', hid).replaceAll('2027-07-14', '2027-07-12'));
  j.cartResult.products.rateInfo.pricingInfo.total = String(total);
  return JSON.stringify(j);
};

test('collect: publishes only verified prices; a published deal that is sold out is withdrawn', async () => {
  const http = fakeHttp({ verify: hid => (hid === '776' ? verifyOk('776', 5650.1) : fx('redtag-verify-unavailable.json')) });
  const rcfg = { ...cfg, gateways: ['YQB'], sources: { ...cfg.sources, redtag: { ...cfg.sources.redtag, searchesPerGateway: 1, verifyIntervalMs: 0 } } };
  const state = { cheapDays: { YQB: ['2027-07-12'] } };
  const soldOut = { party: 'family4', source: 'redtag', hotelId: '10890', gateway: 'YQB', departDate: '2027-07-12', nights: 7, price: 5400, lastSeen: '2026-12-17' };
  const catalog = { 'redtag:10890': { hotelId: '10890', source: 'redtag', name: 'Viva Heavens By Wyndham', stars: 4, country: 'République dominicaine', destination: 'Puerto Plata', rating: 4.3, reviewCount: 1076, ratingSource: 'trustyou', ext: { loc: '8', sv: '10890' } } };
  const res = await rt.collect({ http, cfg: rcfg, state, log: () => {}, day: DAY, runCount: 0, hints: { publishedFamily: [soldOut] }, catalog });
  // search 2027-07-12: rows 1714 (5153.60, TrustYou 78 -> rejected), 776 (5685.50 feed), 10890 (6000.70 feed)
  assert.deepEqual(res.offers.map(o => [o.party, o.hotelId, o.priceTotal]), [['family4', '776', 5650.1]], 'only the verified price, never 5685.50');
  const o = res.offers[0];
  assert.equal(o.operator, 'Vacances Sunquest'); // operator of the verified package
  assert.equal(o.hotel.name, 'Vh Gran Ventana Beach Resort');
  assert.equal(o.hotel.country, 'République dominicaine');
  assert.deepEqual(res.gone, ['family4_redtag_10890_YQB_2027-07-12_7n']);
  // in the search's session: the published deal verified 2 days ago first (Sunquest option sold
  // out, so the 2nd Sunquest option is skipped and the Air Canada one, rid 2, is tried before giving
  // up), then the new candidate 776 (1 option enough: 5650.10 is below the 2nd one)
  assert.deepEqual(http.log.filter(l => /hotel|ajaxvf/.test(l)), ['GET search/hotel 10890', 'GET verify/ajaxvfresults 10890 rid=0', 'GET verify/ajaxvfresults 10890 rid=2', 'GET search/hotel 776', 'GET verify/ajaxvfresults 776 rid=0']);
  assert.equal(http.log.filter(l => l === 'GET search').length, 1, 'one session for the day');
  // feed prices stay internal, as candidates
  assert.equal(state.cand['family4_redtag_776_YQB_2027-07-12_7n'].price, 5685.5);
  assert.equal(state.cand['family4_redtag_776_YQB_2027-07-12_7n'].checked, DAY);
  assert.equal(state.cand['family4_redtag_1714_YQB_2027-07-12_7n'], undefined, 'reputation below the rule');
  assert.equal(res.stats.verified, 1);
  assert.equal(res.stats.unavailable, 1);
});

test('collect: a captcha on the verification step stops the source', async () => {
  const http = fakeHttp({ verify: () => '{}' });
  const real = http.request.bind(http);
  http.request = async (url, opts) => {
    const r = await real(url, opts);
    return url.includes('/search/hotel') ? { ...r, body: r.body.replace('ARKOSE_FEATURE = 0', 'ARKOSE_FEATURE = 1') } : r;
  };
  const rcfg = { ...cfg, gateways: ['YQB'], sources: { ...cfg.sources, redtag: { ...cfg.sources.redtag, searchesPerGateway: 1, verifyIntervalMs: 0 } } };
  await assert.rejects(rt.collect({ http, cfg: rcfg, state: { cheapDays: { YQB: ['2027-07-12'] } }, log: () => {}, day: DAY, hints: {}, catalog: {} }), e => e.name === 'ChallengeError' && e.partialOffers.length === 0);
});

// ---- stored data ----------------------------------------------------------------------------
test('migration: every stored Red Tag price, alert and per-day minimum goes, once', () => {
  const k = (src, hid, party = 'family4') => `${party}_${src}_${hid}_YUL_2027-07-10_7n`;
  const history = {
    deals: { [k('redtag', '9575')]: { s: [['2026-12-18', 5001.7]], f: '2026-12-18', l: '2026-12-19' }, [k('redtag', '9575', 'adults2')]: { s: [['2026-12-18', 3004]], f: '2026-12-18', l: '2026-12-19' }, [k('aircanada', 'PUJSUN')]: { s: [['2026-12-18', 4956]], f: '2026-12-18', l: '2026-12-19' } },
    alerts: [{ type: 'new-under-budget', dealId: k('redtag', '9575'), date: '2026-12-19', message: 'x' }, { type: 'price-drop', dealId: k('aircanada', 'PUJSUN'), date: '2026-12-19', message: 'y' }],
  };
  const market = { family4: { 'YUL|2027-07-10|redtag|24': { p: 5001.7, k: k('redtag', '9575'), seen: DAY }, 'YUL|2027-07-10|aircanada|PUJ': { p: 4956, k: k('aircanada', 'PUJSUN'), seen: DAY } }, adults2: { 'YUL|2027-07-10|redtag|cal': { p: 3004, k: k('redtag', '9575', 'adults2'), seen: DAY } } };
  const sourceState = { redtag: { calendars: { a: 1 }, searched: { 'YUL|2027-07-10': DAY } } };
  const done = migrateStores({ history, market, sourceState });
  assert.equal(done.length, 1);
  assert.match(done[0], /^redtag-verified-only: 2 Red Tag price series, 1 alerts and 2 per-day minimums removed/);
  assert.deepEqual(Object.keys(history.deals), [k('aircanada', 'PUJSUN')]);
  assert.deepEqual(history.alerts.map(a => a.type), ['price-drop']);
  assert.deepEqual(Object.keys(market.family4), ['YUL|2027-07-10|aircanada|PUJ']);
  assert.deepEqual(market.adults2, {});
  assert.equal(sourceState.redtag.calendars, undefined);
  assert.deepEqual(history.migrations, ['redtag-verified-only']);
  // a later run (with new, verified Red Tag data) is left alone
  history.deals[k('redtag', '776')] = { s: [[DAY, 5650.1]], f: DAY, l: DAY };
  assert.deepEqual(migrateStores({ history, market, sourceState }), []);
  assert.ok(history.deals[k('redtag', '776')]);
});

test('withdrawn deal: leaves history, alerts, per-day minimum and the published list', () => {
  const day1 = '2026-12-17', day2 = DAY;
  const offer = (hotelId, price) => ({ party: 'family4', source: 'redtag', hotelId, group: '8', gateway: 'YUL', departDate: '2027-07-10', nights: 7, mealPlan: 'AI', priceTotal: price, operator: 'Vacances Transat',
    hotel: { name: `Hotel ${hotelId}`, stars: 4, rating: 4.3, reviewCount: 900, ratingSource: 'trustyou', destination: 'Puerto Plata', destinationRank: 1, country: 'République dominicaine', image: null, hotelUrl: null, adultsOnly: false, ext: { loc: '8', sv: hotelId } } });
  const st = { history: { deals: {}, alerts: [] }, catalog: {}, market: {} };
  ingest({ offers: [offer('1', 4900), offer('2', 5100)], ...st, day: day1, cfg });
  const gone = 'family4_redtag_1_YUL_2027-07-10_7n';
  assert.equal(forgetDeals({ history: st.history, market: st.market, keys: [gone] }), 1);
  pruneAll({ ...st, day: day2, cfg });
  const { family } = buildDeals({ history: st.history, catalog: st.catalog, day: day2, trackingSince: day1, cfg, adapters });
  assert.deepEqual(family.map(d => d.id), ['family4_redtag_2_YUL_2027-07-10_7n']);
  const byDay = buildByDay({ market: st.market, catalog: st.catalog, publishedIds: new Set(family.map(d => d.id)), day: day2, cfg, adapters });
  assert.equal(byDay.family4.length, 0, 'the bucket pointed at the withdrawn deal (it is refilled by the next verified price)');
});
