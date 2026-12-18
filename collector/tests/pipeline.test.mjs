// Simulates several days of runs with fixture offers (no network) and checks history, flags,
// alerts, byDay, idempotence of same-day reruns and the output contract.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config as liveCfg } from '../config.mjs';
// The fixtures are written around a 5000 $ budget and a 5500 $ display cap: pin them so the tests
// check the logic, whatever the real trip settings in config.mjs are.
const cfg = { ...liveCfg, family: { ...liveCfg.family, budget: 5000, maxShown: 5500 } };
import { ingest, pruneAll, buildDeals, buildByDay, buildOutput } from '../lib/pipeline.mjs';
import { validateOutput } from '../lib/validate.mjs';
import { byId as adapters } from '../sources/index.mjs';

const hotel = (over = {}) => ({
  name: 'Sunscape Coco Punta Cana', stars: 4, rating: 4.0, reviewCount: 4101, destination: 'Punta Cana', destinationRank: 2,
  country: 'République dominicaine', image: null, hotelUrl: null, adultsOnly: false, ext: { sv: '12445', dd: '10', ap: 'PUJ' }, ...over,
});
const fam = (hotelId, date, price, h = {}) => ({ party: 'family4', source: 'aircanada', hotelId, group: 'PUJ', gateway: 'YUL', departDate: date, nights: 7, mealPlan: 'AI', priceTotal: price, hotel: hotel(h) });
const ad2 = (hotelId, date, price, h = {}, gw = 'YUL') => ({ party: 'adults2', source: 'aircanada', hotelId, group: 'PUJ', gateway: gw, departDate: date, nights: 7, mealPlan: 'AI', priceTotal: price, hotel: hotel(h) });

function newStores() {
  return { history: { deals: {}, alerts: [] }, catalog: {}, market: {} };
}
function run(stores, day, offers, trackingSince) {
  const ts = trackingSince ?? day;
  ingest({ offers: structuredClone(offers), ...stores, day, cfg });
  pruneAll({ ...stores, day, cfg });
  const { family, adults2 } = buildDeals({ history: stores.history, catalog: stores.catalog, day, trackingSince: ts, cfg, adapters });
  const ids = new Set([...family, ...adults2].map(d => d.id));
  const byDay = buildByDay({ market: stores.market, catalog: stores.catalog, publishedIds: ids, day, cfg, adapters });
  const out = buildOutput({ now: new Date(`${day}T12:00:00Z`), trackingSince: ts, cfg, sourcesStatus: [{ id: 'aircanada', name: 'Vacances Air Canada', ok: true, fetchedAt: `${day}T12:00:00Z`, count: offers.length, error: null }], family, adults2, byDay, alerts: stores.history.alerts });
  return out;
}

const D1 = '2026-12-18', D2 = '2026-12-19', D3 = '2026-12-20';
const dayOffers = {
  [D1]: [
    fam('PUJSUN', '2027-07-07', 5576),
    fam('PUJIPS', '2027-07-07', 6416, { name: 'Impressive Punta Cana', rating: 4.2, reviewCount: 8110 }),
    fam('CUNBAD', '2027-07-07', 4200, { name: 'Bad Reviews Resort', rating: 3.6, reviewCount: 9000 }),
    fam('VRAX', '2027-07-08', 3900, { name: 'Varadero Cuba', country: 'Cuba' }),
    fam('PUJ3S', '2027-07-08', 4100, { name: 'Three Star', stars: 3.5 }),
    ad2('PUJSUN', '2027-07-07', 3838), ad2('PUJSUN', '2027-07-08', 3878),
    ad2('PUJSUN', '2027-07-08', 3700, {}, 'YQB'),
  ],
  [D2]: [
    fam('PUJSUN', '2027-07-07', 5290), // drops under maxShown -> appears in the list
    fam('PUJIPS', '2027-07-07', 6416, { name: 'Impressive Punta Cana', rating: 4.2, reviewCount: 8110 }),
    ad2('PUJSUN', '2027-07-07', 3600), ad2('PUJSUN', '2027-07-08', 3878),
  ],
  [D3]: [
    fam('PUJSUN', '2027-07-07', 4980), // under budget, new low
    fam('PUJNEW', '2027-07-09', 4890, { name: 'New Resort', rating: 4.5, reviewCount: 900 }),
    ad2('PUJSUN', '2027-07-07', 3600),
  ],
};

test('day by day: filters, history, flags, alerts, byDay, output contract', () => {
  const st = newStores();
  // ---- day 1 (first run ever)
  let out = run(st, D1, dayOffers[D1]);
  assert.deepEqual(validateOutput(out), []);
  assert.equal(out.deals.filter(d => d.party === 'family4').length, 0, 'nothing <= 5500 on day 1');
  assert.ok(!out.deals.some(d => d.hotel.country === 'Cuba' || d.hotel.stars < 4 || d.hotel.name === 'Bad Reviews Resort'));
  assert.deepEqual(out.alerts, []);
  // byDay shows the market even above maxShown, without a dealId
  const b = out.byDay.family4.find(x => x.date === '2027-07-07' && x.gateway === 'YUL');
  assert.equal(b.minPrice, 5576);
  assert.equal(b.dealId, null);
  assert.match(b.bookUrl, /nb_child=2&non_adult1=10&non_adult2=7/);
  assert.equal(out.byDay.adults2.find(x => x.date === '2027-07-08' && x.gateway === 'YQB').minPrice, 3700);
  assert.ok(out.deals.filter(d => d.party === 'adults2').every(d => d.flags.length === 0), 'no "new" on the first run');

  // ---- day 2
  out = run(st, D2, dayOffers[D2], D1);
  assert.deepEqual(validateOutput(out), []);
  let f = out.deals.find(d => d.id === 'family4_aircanada_PUJSUN_YUL_2027-07-07_7n');
  assert.ok(f, 'family deal listed once <= 5500');
  assert.equal(f.priceTotal, 5290);
  assert.equal(f.pricePerPerson, 1322.5);
  assert.deepEqual(f.history.series, [[D1, 5576], [D2, 5290]]);
  assert.equal(f.history.previousPrice, 5576);
  assert.deepEqual(f.flags, ['lowest-ever', 'price-drop']);
  assert.equal(out.byDay.family4.find(x => x.date === '2027-07-07' && x.gateway === 'YUL').dealId, f.id);
  const a2 = out.deals.find(d => d.id === 'adults2_aircanada_PUJSUN_YUL_2027-07-07_7n');
  assert.deepEqual(a2.flags, ['lowest-ever', 'price-drop']);
  assert.deepEqual(out.alerts.map(a => [a.type, a.dealId]).sort(), [
    ['lowest-ever', 'adults2_aircanada_PUJSUN_YUL_2027-07-07_7n'],
    ['lowest-ever', 'family4_aircanada_PUJSUN_YUL_2027-07-07_7n'],
  ]);

  // ---- day 2, second run: identical history and alerts
  const before = JSON.stringify({ deals: st.history.deals, alerts: st.history.alerts });
  const out2 = run(st, D2, dayOffers[D2], D1);
  assert.equal(JSON.stringify({ deals: st.history.deals, alerts: st.history.alerts }), before);
  assert.deepEqual(out2.deals.map(d => [d.id, d.priceTotal, d.flags]), out.deals.map(d => [d.id, d.priceTotal, d.flags]));

  // ---- day 3: under budget + a brand-new deal under budget
  out = run(st, D3, dayOffers[D3], D1);
  assert.deepEqual(validateOutput(out), []);
  f = out.deals.find(d => d.id === 'family4_aircanada_PUJSUN_YUL_2027-07-07_7n');
  assert.deepEqual(f.flags, ['lowest-ever', 'price-drop', 'under-budget']);
  assert.equal(f.history.lowestSince, D1);
  const n = out.deals.find(d => d.id === 'family4_aircanada_PUJNEW_YUL_2027-07-09_7n');
  assert.deepEqual(n.flags, ['new', 'under-budget']);
  const today = out.alerts.filter(a => a.date === D3).map(a => `${a.type}:${a.dealId.split('_')[2]}`).sort();
  assert.deepEqual(today, ['lowest-ever:PUJSUN', 'new-under-budget:PUJNEW', 'new-under-budget:PUJSUN']);
  assert.equal(out.alerts[0].date, D3, 'newest first');
  assert.ok(out.alerts.some(a => a.date === D2), 'yesterday kept');
  // family list sorted by score, best first
  const famScores = out.deals.filter(d => d.party === 'family4').map(d => d.score);
  assert.deepEqual(famScores, [...famScores].sort((x, y) => y - x));

  // ---- 3 weeks later with no observation: deals pruned, alerts expired
  out = run(st, '2027-01-15', [], D1);
  assert.deepEqual(validateOutput(out), []);
  assert.equal(out.deals.length, 0);
  assert.equal(out.alerts.length, 0);
  assert.equal(Object.keys(st.history.deals).length, 0);
  assert.equal(Object.keys(st.catalog).length, 0);
});

test('a deal not seen for a while is still listed for publish.maxAgeDays days, then not', () => {
  const st = newStores();
  run(st, D1, [fam('PUJSUN', '2027-07-07', 5000)]);
  assert.equal(run(st, '2026-12-22', [], D1).deals.length, 1);
  assert.equal(run(st, '2026-12-30', [], D1).deals.length, 0);
});

test('validator catches contract violations', () => {
  const st = newStores();
  const out = run(st, D1, [fam('PUJSUN', '2027-07-07', 5000)]);
  const bad = structuredClone(out);
  bad.deals[0].hotel.country = 'Cuba';
  bad.deals[0].priceTotal = 6000;
  bad.deals[0].departDate = '2027-09-01';
  bad.byDay.family4.push({ date: '2027-07-01', gateway: 'YUL', minPrice: 1, dealId: 'nope', hotelName: 'x', bookUrl: 'https://x' });
  const errs = validateOutput(bad).join('\n');
  assert.match(errs, /Cuba/);
  assert.match(errs, /maxShown/);
  assert.match(errs, /departDate/);
  assert.match(errs, /dealId/);
});

test('two sources, same hotel and day: one listed row (the cheaper), both in history; operator and ratingSource kept', () => {
  const st = newStores();
  const acvOffer = fam('PUJSUN', '2027-07-07', 5300, { ratingSource: 'tripadvisor' });
  const rtOffer = {
    party: 'family4', source: 'redtag', hotelId: '12445', group: '10', gateway: 'YUL', departDate: '2027-07-07', nights: 7, mealPlan: 'AI', priceTotal: 5150.4, operator: 'Transat Holidays',
    hotel: { name: 'Sunscape Coco Punta Cana Resort - All Inclusive', stars: 4, rating: 4.4, reviewCount: 2000, ratingSource: 'trustyou', destination: 'Bavaro', destinationRank: 1, country: 'Dominican Republic', image: null, hotelUrl: null, adultsOnly: false, ext: { loc: '10', sv: '12445' } },
  };
  const out = run(st, D1, [acvOffer, rtOffer]);
  assert.deepEqual(validateOutput(out), []);
  const famDeals = out.deals.filter(d => d.party === 'family4');
  assert.equal(famDeals.length, 1);
  const d = famDeals[0];
  assert.equal(d.source, 'redtag');
  assert.equal(d.operator, 'Transat Holidays');
  assert.equal(d.hotel.name, 'Sunscape Coco Punta Cana'); // canonical name (Air Canada record)
  assert.equal(d.hotel.destination, 'Punta Cana');
  assert.equal(d.hotel.country, 'République dominicaine');
  assert.equal(d.hotel.ratingSource, 'trustyou');
  assert.equal(Object.keys(st.history.deals).filter(k => k.startsWith('family4')).length, 2);
  assert.equal(out.byDay.family4.find(b => b.date === '2027-07-07').dealId, d.id);
});

test('alerts of the same day: family before adults2, under-budget first, bigger drop first', () => {
  const st = newStores();
  run(st, D1, [fam('A', '2027-07-07', 5600), fam('B', '2027-07-08', 5400), ad2('C', '2027-07-07', 4000)]);
  const out = run(st, D2, [fam('A', '2027-07-07', 4900), fam('B', '2027-07-08', 5000), ad2('C', '2027-07-07', 3000)], D1);
  const order = out.alerts.map(a => `${a.type}:${a.dealId.split('_')[2]}`);
  assert.deepEqual(order, ['new-under-budget:A', 'new-under-budget:B', 'lowest-ever:A', 'lowest-ever:B', 'lowest-ever:C']);
});
