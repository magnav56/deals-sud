// Online evidence: cross-source comparison, deal-site posts (YUL Deals), their alerts (once per
// fact, idempotent within a day, 14-day expiry), the score nudge, the cross-checks and the contract.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { config as liveCfg } from '../config.mjs';
// The fixtures are written around a 5000 $ budget and a 5500 $ display cap: pin them so the tests
// check the logic, whatever the real trip settings in config.mjs are.
const cfg = { ...liveCfg, family: { ...liveCfg.family, budget: 5000, maxShown: 5500 } };
import { ingest, pruneAll, buildDeals, buildByDay, buildOutput } from '../lib/pipeline.mjs';
import { attachCrossSource, onlineScoreBonus, onlineAlerts, notableCrossSource } from '../lib/online.mjs';
import { mergeAlerts } from '../lib/history.mjs';
import { validateOutput } from '../lib/validate.mjs';
import { scoreDeal } from '../lib/scoring.mjs';
import { byId as adapters } from '../sources/index.mjs';
import * as yul from '../signals/yuldeals.mjs';
import * as acv from '../sources/aircanada.mjs';
import * as rt from '../sources/redtag.mjs';

const fx = name => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const D1 = '2026-12-18', D2 = '2026-12-19', D3 = '2026-12-20';

const acvHotel = { name: 'Sunscape Coco Punta Cana', stars: 4, rating: 4.0, reviewCount: 4101, ratingSource: 'tripadvisor', destination: 'Punta Cana', destinationRank: 2, country: 'République dominicaine', image: null, hotelUrl: null, adultsOnly: false, ext: { sv: '12445', dd: '10', ap: 'PUJ' } };
const rtHotel = { name: 'Sunscape Coco Punta Cana', stars: 4, rating: 4.4, reviewCount: 2000, ratingSource: 'trustyou', destination: 'Bavaro', destinationRank: 1, country: 'République dominicaine', image: null, hotelUrl: null, adultsOnly: false, ext: { loc: '10', sv: '12445' } };
const acvFam = (price, date = '2027-07-07') => ({ party: 'family4', source: 'aircanada', hotelId: 'PUJSUN', group: 'PUJ', gateway: 'YUL', departDate: date, nights: 7, mealPlan: 'AI', priceTotal: price, hotel: { ...acvHotel } });
const rtFam = (price, date = '2027-07-07', op = 'Vacances Transat') => ({ party: 'family4', source: 'redtag', hotelId: '12445', group: '10', gateway: 'YUL', departDate: date, nights: 7, mealPlan: 'AI', priceTotal: price, operator: op, hotel: { ...rtHotel } });

function newStores() { return { history: { deals: {}, alerts: [] }, catalog: {}, market: {} }; }
function run(st, day, offers, { trackingSince = D1, sitePosts = [] } = {}) {
  ingest({ offers: structuredClone(offers), ...st, day, cfg });
  pruneAll({ ...st, day, cfg });
  const { family, adults2 } = buildDeals({ history: st.history, catalog: st.catalog, day, trackingSince, cfg, adapters, sitePosts });
  const ids = new Set([...family, ...adults2].map(d => d.id));
  const byDay = buildByDay({ market: st.market, catalog: st.catalog, publishedIds: ids, day, cfg, adapters });
  return buildOutput({ now: new Date(`${day}T12:00:00Z`), trackingSince, cfg, sourcesStatus: [], family, adults2, byDay, alerts: st.history.alerts });
}

// ---------- cross-source evidence ----------------------------------------------------------------
const cand = (over) => ({
  id: over.id, party: 'family4', source: 'aircanada', cluster: 'c1', gateway: 'YUL', departDate: '2027-07-07', nights: 7, priceTotal: 5000,
  operator: 'Vacances Air Canada', bookUrl: 'https://vacations.aircanada.com/x', history: { firstSeen: D3, lastSeen: D3 }, ...over,
});

test('cross-source: only the cheaper row gets evidence, with the dearer price, gap, % and link', () => {
  const a = cand({ id: 'a', priceTotal: 5764.38, source: 'redtag', operator: 'Vacances Transat', bookUrl: 'https://secure-res.redtag.ca/x' });
  const b = cand({ id: 'b', priceTotal: 6336 });
  assert.equal(attachCrossSource([a, b], { day: D3, cfg, sourceNames: { aircanada: 'Vacances Air Canada', redtag: 'Red Tag' } }), 1);
  assert.equal(b.online, undefined);
  assert.deepEqual(a.online, [{ kind: 'cross-source', source: 'Vacances Air Canada', sourceId: 'aircanada', referencePrice: 6336, savings: 571.62, pct: 0.09, url: 'https://vacations.aircanada.com/x', seenAt: D3 }]);
  assert.ok(notableCrossSource(a, cfg));
  assert.equal(onlineScoreBonus(a, cfg), 3); // 9 % x 0.5 = 4.5, capped at 3
});

test('cross-source: names the real operator, ignores small gaps, stale prices, other days and the same source', () => {
  const sn = { aircanada: 'Vacances Air Canada', redtag: 'Red Tag' };
  const x = cand({ id: 'x', priceTotal: 5620.44 });
  const y = cand({ id: 'y', priceTotal: 5636, source: 'redtag', operator: 'Vacances Air Canada' }); // the same package resold: 15.56 $
  attachCrossSource([x, y], { day: D3, cfg, sourceNames: sn });
  assert.equal(x.online, undefined, 'a 16 $ gap is below minEvidence');

  const c = cand({ id: 'c', priceTotal: 5000 });
  const old = cand({ id: 'old', priceTotal: 6000, source: 'redtag', operator: 'Vacances Transat', history: { firstSeen: '2026-12-10', lastSeen: '2026-12-15' } });
  const otherDay = cand({ id: 'od', priceTotal: 6000, source: 'redtag', departDate: '2027-07-08' });
  const sameSrc = cand({ id: 'ss', priceTotal: 6000, cluster: 'c1' });
  attachCrossSource([c, old, otherDay, sameSrc], { day: D3, cfg, sourceNames: sn });
  assert.equal(c.online, undefined);

  const d = cand({ id: 'd', priceTotal: 5000, source: 'aircanada' });
  const e = cand({ id: 'e', priceTotal: 5300, source: 'redtag', operator: 'Vacances Transat', history: { firstSeen: D2, lastSeen: D2 } });
  attachCrossSource([d, e], { day: D3, cfg, sourceNames: sn });
  assert.equal(d.online[0].source, 'Red Tag (Vacances Transat)');
  assert.equal(d.online[0].seenAt, D2);
  assert.equal(notableCrossSource(d, cfg).savings, 300);
  assert.equal(onlineScoreBonus(d, cfg), 2.9); // 5.7 % x 0.5
});

// ---------- alerts: once per fact, idempotent, refire on growth, expiry ---------------------------
test('online alerts fire once per fact, are regenerated by a same-day re-run, refire only when the gap grows', () => {
  const facts = {};
  const deal = (price, ref) => ({ id: 'family4_aircanada_PUJSUN_YUL_2027-07-07_7n', party: 'family4', gateway: 'YUL', departDate: '2027-07-07', priceTotal: price, hotel: { name: 'Sunscape', destination: 'Punta Cana' },
    online: [{ kind: 'cross-source', source: 'Red Tag (Vacances Transat)', sourceId: 'redtag', referencePrice: ref, savings: ref - price, pct: (ref - price) / ref, url: 'https://secure-res.redtag.ca/x', seenAt: D2 }] });
  const args = day => ({ facts, day, trackingSince: D1, cfg });
  const a1 = onlineAlerts({ deals: [deal(5000, 5400)], ...args(D2) });
  assert.equal(a1.length, 1);
  assert.equal(a1[0].type, 'online-cross-source');
  assert.equal(a1[0].url, 'https://secure-res.redtag.ca/x');
  assert.equal(a1[0].source, 'Red Tag (Vacances Transat)');
  assert.equal(a1[0].message, 'Sunscape (Punta Cana), départ de Montréal le 7 juillet : 5 000 $ pour la famille, contre 5 400 $ sur Red Tag (Vacances Transat, prix vérifié le 19 décembre), soit −400 $ (−7 %).');
  // same day again: same alert (mergeAlerts replaces today's set)
  assert.deepEqual(onlineAlerts({ deals: [deal(5000, 5400)], ...args(D2) }), a1);
  // next day, unchanged fact: nothing new
  assert.equal(onlineAlerts({ deals: [deal(5000, 5400)], ...args(D3) }).length, 0);
  // gap grows by less than refireAbs: still nothing; by >= refireAbs: alerts again
  assert.equal(onlineAlerts({ deals: [deal(4900, 5400)], ...args('2026-12-21') }).length, 0);
  assert.equal(onlineAlerts({ deals: [deal(4800, 5400)], ...args('2026-12-22') }).length, 1);
  // a fact not true for keepDays is forgotten
  onlineAlerts({ deals: [], ...args('2027-01-05') });
  assert.deepEqual(facts, {});
  // no online alert on the very first day of tracking (facts recorded, like the local alerts)
  const f2 = {};
  assert.equal(onlineAlerts({ deals: [deal(5000, 5400)], facts: f2, day: D1, trackingSince: D1, cfg }).length, 0);
  assert.equal(onlineAlerts({ deals: [deal(5000, 5400)], facts: f2, day: D2, trackingSince: D1, cfg }).length, 0);
  // below the alert thresholds: no alert, no fact
  const f3 = {};
  assert.equal(onlineAlerts({ deals: [deal(5000, 5100)], facts: f3, day: D2, trackingSince: D1, cfg }).length, 0);
  assert.deepEqual(f3, {});
});

test('pipeline: cross-source alert with the real numbers, no duplicate on re-run, expires after 14 days', () => {
  const st = newStores();
  run(st, D1, [acvFam(5600), rtFam(5650)]); // first day: gap 50 $, no alert anyway
  let out = run(st, D2, [acvFam(5600), rtFam(5300)]);
  assert.deepEqual(validateOutput(out), []);
  const listed = out.deals.find(d => d.party === 'family4');
  assert.equal(listed.source, 'redtag');
  assert.equal(listed.online[0].referencePrice, 5600);
  assert.equal(listed.online[0].savings, 300);
  assert.equal(listed.online[0].source, 'Vacances Air Canada');
  assert.match(listed.online[0].url, /^https:\/\/vacations\.aircanada\.com\//);
  const online = out.alerts.filter(a => a.type === 'online-cross-source');
  assert.equal(online.length, 1);
  assert.equal(online[0].dealId, listed.id);
  // the local alert of the same day is still there (lowest-ever) and comes first
  assert.deepEqual(out.alerts.map(a => a.type), ['lowest-ever', 'online-cross-source']);
  // same-day re-run: identical alerts
  const again = run(st, D2, [acvFam(5600), rtFam(5300)]);
  assert.deepEqual(again.alerts, out.alerts);
  // next days, same prices: the D2 alert stays, no new one
  out = run(st, D3, [acvFam(5600), rtFam(5300)]);
  assert.equal(out.alerts.filter(a => a.type === 'online-cross-source').length, 1);
  assert.equal(out.alerts.find(a => a.type === 'online-cross-source').date, D2);
  // 14 days later the alert has expired (both prices re-observed meanwhile)
  for (const d of ['2026-12-25', '2026-12-30', '2027-01-01']) run(st, d, [acvFam(5600), rtFam(5300)]);
  out = run(st, '2027-01-02', [acvFam(5600), rtFam(5300)]);
  assert.equal(out.alerts.filter(a => a.type === 'online-cross-source').length, 0);
  assert.deepEqual(validateOutput(out), []);
});

test('scoring: the online nudge is small (<= 3 points) and only comes from cross-source evidence', () => {
  const base = { party: 'family4', priceTotal: 5000, inCoreWindow: true, hotel: { stars: 4, rating: 4.4, reviewCount: 2000 } };
  const ev = pct => [{ kind: 'cross-source', source: 'x', referencePrice: 6000, savings: 1000, pct }];
  const s0 = scoreDeal(base, 5300, cfg);
  assert.equal(Math.round((scoreDeal({ ...base, online: ev(0.04) }, 5300, cfg) - s0) * 10) / 10, 2);
  assert.equal(Math.round((scoreDeal({ ...base, online: ev(0.5) }, 5300, cfg) - s0) * 10) / 10, 3, 'capped at 3');
  assert.equal(scoreDeal({ ...base, online: [{ kind: 'was-price', pct: 0.6 }] }, 5300, cfg), s0, 'announced discounts never count');
});

// ---------- deal-site posts (YUL Deals Atom feed) --------------------------------------------------
test('YUL Deals: Atom parsing (trimmed real feed + constructed entries), unsafe links dropped', () => {
  const posts = yul.parseAtom(fx('yuldeals-atom.xml'));
  assert.equal(posts.length, 5); // the javascript: link entry is dropped
  assert.equal(posts[0].title, 'Montreal to Lisbon, Porto or Faro, Portugal - $499 to $588 CAD roundtrip including taxes');
  assert.equal(posts[0].url, 'https://www.yuldeals.com/montreal-to-porto-portugal-588-roundtrip');
  assert.equal(posts[0].published, '2026-12-09');
  assert.ok(posts[0].categories.includes('portugal'));
  assert.deepEqual(yul.travelMonths(posts[0].text).filter(m => m >= '2027-01'), ['2027-01', '2027-02', '2027-03', '2027-04', '2027-05']);
});

test('YUL Deals: travel months', () => {
  assert.deepEqual(yul.travelMonths('Availability for travel September, October 2026 January, July 2027'), ['2026-09', '2026-10', '2027-01', '2027-07']);
  assert.deepEqual(yul.travelMonths('from June to August 2027'), ['2027-06', '2027-07', '2027-08']);
  assert.deepEqual(yul.travelMonths('juin à août 2027'), ['2027-06', '2027-07', '2027-08']);
  assert.deepEqual(yul.travelMonths('été 2027'), ['2027-06', '2027-07', '2027-08']);
  assert.deepEqual(yul.travelMonths('no dates here'), []);
});

test('YUL Deals: only sun destinations (no Cuba) with travel in the trip window are kept', () => {
  const posts = yul.parseAtom(fx('yuldeals-atom.xml'));
  const kept = posts.map(p => yul.matchPost(p, { cfg, day: D3 })).filter(Boolean);
  assert.equal(kept.length, 1);
  const k = kept[0];
  assert.equal(k.url, 'https://www.yuldeals.com/montreal-to-cancun-mexico-389-roundtrip-test');
  assert.deepEqual(k.places, ['Cancún / Riviera Maya']);
  assert.deepEqual(k.months, ['2027-06', '2027-07', '2027-08']);
  assert.equal(k.kind, 'flight');
  assert.match(k.message, /^YUL Deals signale : « Montreal to Cancun, Mexico - \$389 CAD roundtrip including taxes \[Nonstop Flights\] » \(Cancún \/ Riviera Maya, voyages possibles en juin, juillet et août 2027\)\. Vol seulement/);
  // too old
  assert.equal(yul.matchPost({ ...posts[2], published: '2026-10-01' }, { cfg, day: D3 }), null);
});

test('YUL Deals: collect() with a fake HTTP client keeps posts across runs; a feed failure keeps the known ones', async () => {
  const ok = { setHostInterval() {}, request: async () => ({ body: fx('yuldeals-atom.xml') }) };
  const bad = { setHostInterval() {}, request: async () => { throw new Error('HTTP 503'); } };
  const state = {};
  const r1 = await yul.collect({ http: ok, cfg, state, log: () => {}, day: D3 });
  assert.equal(r1.posts.length, 1);
  assert.equal(r1.posts[0].firstSeen, D3);
  const r2 = await yul.collect({ http: bad, cfg, state, log: () => {}, day: '2026-12-21' });
  assert.equal(r2.posts.length, 1);
  assert.match(r2.stats.error, /503/);
  const r3 = await yul.collect({ http: bad, cfg, state, log: () => {}, day: '2027-02-01' });
  assert.equal(r3.posts.length, 0, 'forgotten after maxAgeDays');
});

test('deal-site alerts: general (no deal), once, two posts the same day are both kept, valid output', () => {
  const st = newStores();
  const p = id => ({ sourceId: 'yuldeals', source: 'YUL Deals', id, url: `https://www.yuldeals.com/${id}`, message: `YUL Deals signale : ${id}` });
  run(st, D1, [acvFam(5000)]);
  let out = run(st, D2, [acvFam(5000)], { sitePosts: [p('a'), p('b')] });
  let site = out.alerts.filter(a => a.type === 'online-deal-site');
  assert.equal(site.length, 2);
  assert.equal(site[0].dealId, null);
  assert.equal(site[0].source, 'YUL Deals');
  assert.deepEqual(validateOutput(out), []);
  out = run(st, D2, [acvFam(5000)], { sitePosts: [p('a'), p('b')] });
  assert.equal(out.alerts.filter(a => a.type === 'online-deal-site').length, 2, 'same-day re-run: no duplicate');
  out = run(st, D3, [acvFam(5000)], { sitePosts: [p('a'), p('b')] });
  site = out.alerts.filter(a => a.type === 'online-deal-site');
  assert.equal(site.length, 2);
  assert.ok(site.every(a => a.date === D2), 'not re-fired the next day');
  // mergeAlerts keeps two general alerts of the same day apart (their links differ)
  assert.equal(mergeAlerts([], [{ type: 'online-deal-site', dealId: null, date: D3, url: 'https://x/1', message: 'm' }, { type: 'online-deal-site', dealId: null, date: D3, url: 'https://x/2', message: 'm' }], { day: D3, cfg }).length, 2);
});

// ---------- cross-checks (requests that make cross-source comparisons possible) --------------------
test('Air Canada cross-check: targets are other sources\u2019 published deals of hotels it sells, not priced recently', () => {
  const catalog = {
    'aircanada:PUJSUN': { hotelId: 'PUJSUN', source: 'aircanada', name: 'Sunscape Coco Punta Cana', ext: { sv: '12445', dd: '10', ap: 'PUJ' } },
    'redtag:12445': { hotelId: '12445', source: 'redtag', name: 'Sunscape', ext: { sv: '12445', loc: '10' } },
    'redtag:999': { hotelId: '999', source: 'redtag', name: 'Not at ACV', ext: { sv: '999' } },
  };
  const published = [
    { party: 'family4', source: 'redtag', hotelId: '12445', gateway: 'YUL', departDate: '2027-08-19', nights: 7, price: 5100 },
    { party: 'family4', source: 'redtag', hotelId: '12445', gateway: 'YQB', departDate: '2027-07-05', nights: 7, price: 5300 },
    { party: 'family4', source: 'redtag', hotelId: '999', gateway: 'YUL', departDate: '2027-07-05', nights: 7, price: 4000 },
    { party: 'family4', source: 'aircanada', hotelId: 'PUJSUN', gateway: 'YUL', departDate: '2027-07-10', nights: 7, price: 4000 },
  ];
  const familySeen = { 'family4_aircanada_PUJSUN_YQB_2027-07-05_7n': D3 };
  const t = acv.crossCheckTargets({ publishedFamily: published, catalog, familySeen, day: D3, cfg });
  assert.deepEqual(t.map(x => [x.key, x.otherPrice]), [['family4_aircanada_PUJSUN_YUL_2027-08-19_7n', 5100]]);
  // the hotel search response (trimmed real one) gives the family price of exactly that hotel and day
  const offers = acv.offersFromSearch(JSON.parse(fx('acv-hotel-search-PUJSUN-YUL-20270819.json')), { gateway: 'YUL', dest: 'PUJ', date: '2027-08-19', cfg });
  const fam = offers.filter(o => o.party === 'family4');
  assert.deepEqual(fam.map(o => [o.hotelId, o.priceTotal]), [['PUJSUN', 4956]]);
});

test('Red Tag cross-check: Air Canada published deals of hotels Red Tag knows, verified after its own published deals', () => {
  const catalog = { 'aircanada:PUJSUN': { hotelId: 'PUJSUN', source: 'aircanada', ext: { sv: '12445' } }, 'aircanada:CUNX': { hotelId: 'CUNX', source: 'aircanada', ext: { sv: '777' } } };
  const hotels = { 12445: { name: 'Sunscape' } };
  const published = [
    { party: 'family4', source: 'aircanada', hotelId: 'PUJSUN', gateway: 'YUL', departDate: '2027-07-10', nights: 7, price: 5400 },
    { party: 'family4', source: 'aircanada', hotelId: 'CUNX', gateway: 'YUL', departDate: '2027-07-10', nights: 7, price: 5000 }, // unknown at Red Tag
  ];
  const cross = rt.crossCheckItems({ publishedFamily: published, familySeen: {}, catalog, hotels, day: D3, cfg });
  assert.deepEqual(cross.map(c => [c.key, c.hotelId]), [['family4_redtag_12445_YUL_2027-07-10_7n', '12445']]);
  assert.equal(rt.crossCheckItems({ publishedFamily: published, familySeen: { 'family4_redtag_12445_YUL_2027-07-10_7n': D3 }, catalog, hotels, day: D3, cfg }).length, 0, 'verified recently: skipped');
  const q = rt.verificationQueue({
    cands: { 'family4_redtag_1_YUL_2027-07-11_7n': { gw: 'YUL', date: '2027-07-11', hotelId: '1', op: 'VAT', price: 4000, seen: D3 } },
    published: [{ key: 'family4_redtag_2_YUL_2027-07-12_7n', gateway: 'YUL', departDate: '2027-07-12', hotelId: '2', price: 5000, lastSeen: D2 }],
    cross, day: D3, cfg,
  });
  assert.deepEqual(q.map(i => i.tier), [0, 0.5, 1]);
  assert.equal(q[1].cross, true);
  const none = rt.verificationQueue({ cands: {}, published: [], cross, day: D3, cfg: { ...cfg, sources: { ...cfg.sources, redtag: { ...cfg.sources.redtag, crossCheckPerRun: 0 } } } });
  assert.equal(none.length, 0);
});

// ---------- contract ---------------------------------------------------------------------------------
test('validator checks the online fields', () => {
  const st = newStores();
  run(st, D1, [acvFam(5600), rtFam(5650)]);
  const out = run(st, D2, [acvFam(5600), rtFam(5300)]);
  assert.deepEqual(validateOutput(out), []);
  const bad = structuredClone(out);
  const d = bad.deals.find(x => x.online);
  d.online[0].url = 'javascript:alert(1)';
  d.online[0].savings = 999;
  d.online.push({ kind: 'was-price', source: 'x' });
  bad.alerts.push({ type: 'online-cross-source', dealId: null, date: D2, message: 'x' });
  bad.alerts.push({ type: 'online-deal-site', dealId: null, date: D2, message: 'x', url: 'ftp://x' });
  bad.alerts.push({ type: 'something', dealId: 'x', date: D2, message: 'x' });
  const errs = validateOutput(bad).join('\n');
  assert.match(errs, /online\[0\]\.url/);
  assert.match(errs, /savings = difference/);
  assert.match(errs, /online\[1\]\.kind/);
  assert.match(errs, /alerts\[\d+\]: dealId/);
  assert.match(errs, /alerts\[\d+\]\.url/);
  assert.match(errs, /alerts\[\d+\]\.type/);
});
