import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config as liveCfg } from '../config.mjs';
// The fixtures are written around a 5000 $ budget and a 5500 $ display cap: pin them so the tests
// check the logic, whatever the real trip settings in config.mjs are.
const cfg = { ...liveCfg, family: { ...liveCfg.family, budget: 5000, maxShown: 5500 } };
import { dealKey, parseKey, recordObservation, summarize, computeFlags, alertsFor, mergeAlerts, pruneHistory } from '../lib/history.mjs';

const deal = { id: 'family4_aircanada_PUJSUN_YUL_2027-07-07_7n', party: 'family4', gateway: 'YUL', departDate: '2027-07-07', hotel: { name: 'Sunscape Coco Punta Cana', destination: 'Punta Cana' } };
const T0 = '2026-12-18';

function series(points) {
  let e;
  for (const [d, p] of points) e = recordObservation(e, p, d);
  return e;
}

test('deal key round-trips and is URL-safe', () => {
  const k = dealKey({ party: 'family4', source: 'aircanada', hotelId: 'PUJ/SUN', gateway: 'YUL', departDate: '2027-07-07', nights: 7 });
  assert.equal(k, 'family4_aircanada_PUJ-SUN_YUL_2027-07-07_7n');
  assert.match(k, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(parseKey(k), { party: 'family4', source: 'aircanada', hotelId: 'PUJ-SUN', gateway: 'YUL', departDate: '2027-07-07', nights: 7 });
  assert.equal(parseKey('garbage'), null);
});

test('a point is appended only when the price changes', () => {
  const e = series([['2026-12-18', 5200], ['2026-12-19', 5200], ['2026-12-20', 5100], ['2026-12-21', 5100]]);
  assert.deepEqual(e.s, [['2026-12-18', 5200], ['2026-12-20', 5100]]);
  assert.equal(e.f, '2026-12-18');
  assert.equal(e.l, '2026-12-21');
});

test('running twice the same day never adds a second point', () => {
  let e = series([['2026-12-18', 5200]]);
  e = recordObservation(e, 5000, '2026-12-19');
  e = recordObservation(e, 5000, '2026-12-19');
  assert.deepEqual(e.s, [['2026-12-18', 5200], ['2026-12-19', 5000]]);
  e = recordObservation(e, 4950, '2026-12-19'); // price moved again the same day: overwrite
  assert.deepEqual(e.s, [['2026-12-18', 5200], ['2026-12-19', 4950]]);
  e = recordObservation(e, 5200, '2026-12-19'); // back to yesterday's price: today's point disappears
  assert.deepEqual(e.s, [['2026-12-18', 5200]]);
  assert.equal(e.l, '2026-12-19');
});

test('summary: previousPrice, lowestEver, lowestSince', () => {
  let s = summarize(series([['2026-12-18', 5200]]));
  assert.equal(s.previousPrice, null);
  assert.deepEqual(s.lowestEver, { price: 5200, date: '2026-12-18' });
  assert.equal(s.lowestSince, '2026-12-18'); // all-time low -> firstSeen

  s = summarize(series([['2026-12-18', 5200], ['2026-12-20', 4900]]));
  assert.equal(s.previousPrice, 5200);
  assert.equal(s.lowestSince, '2026-12-18');

  // 5000 on d1, up to 5400, down to 5300, down to 5200: lowest since the day it left 5000
  s = summarize(series([['2026-12-18', 5000], ['2026-12-20', 5400], ['2026-12-22', 5300], ['2026-12-25', 5200]]));
  assert.deepEqual(s.lowestEver, { price: 5000, date: '2026-12-18' });
  assert.equal(s.lowestSince, '2026-12-20');

  // price just went up: it is not the lowest since anything
  s = summarize(series([['2026-12-18', 5000], ['2026-12-20', 5400]]));
  assert.equal(s.lowestSince, null);
});

test('flags', () => {
  const ctx = (day) => ({ party: 'family4', day, trackingSince: T0, cfg });
  // first run day: nothing is "new"
  assert.deepEqual(computeFlags(series([[T0, 5600]]), ctx(T0)), []);
  // first seen later: new
  assert.deepEqual(computeFlags(series([['2026-12-20', 5600]]), ctx('2026-12-20')), ['new']);
  // drop to a new low under budget
  const e = series([[T0, 5300], ['2026-12-20', 4990]]);
  assert.deepEqual(computeFlags(e, ctx('2026-12-20')), ['lowest-ever', 'price-drop', 'under-budget']);
  // a week later the drop is old news, the low is still the low
  assert.deepEqual(computeFlags(e, ctx('2026-12-28')), ['lowest-ever', 'under-budget']);
  // small move (< 3 % and < 50 $) is not a price-drop, but still the lowest ever
  assert.deepEqual(computeFlags(series([[T0, 5300], ['2026-12-20', 5260]]), ctx('2026-12-20')), ['lowest-ever']);
  // equal to an earlier price: not strictly lower -> not lowest-ever
  assert.deepEqual(computeFlags(series([[T0, 5300], ['2026-12-19', 5400], ['2026-12-20', 5300]]), ctx('2026-12-20')), ['price-drop']);
  // adults2 never gets under-budget
  assert.deepEqual(computeFlags(series([[T0, 3000]]), { party: 'adults2', day: T0, trackingSince: T0, cfg }), []);
});

test('alerts fire once on the day of the change, never on the first run', () => {
  const opts = day => ({ day, trackingSince: T0, cfg });
  assert.deepEqual(alertsFor(deal, series([[T0, 4900]]), opts(T0)), []);

  // day 2: no change -> no alert
  let e = series([[T0, 5600], ['2026-12-19', 5600]]);
  assert.deepEqual(alertsFor(deal, e, opts('2026-12-19')), []);

  // day 3: 5600 -> 4950: lowest ever (+ crosses under the budget)
  e = recordObservation(e, 4950, '2026-12-20');
  const a = alertsFor(deal, e, opts('2026-12-20'));
  assert.deepEqual(a.map(x => x.type), ['lowest-ever', 'new-under-budget']);
  assert.ok(a.every(x => x.dealId === deal.id && x.date === '2026-12-20'));
  assert.match(a[0].message, /Plus bas prix jamais vu.*Sunscape Coco Punta Cana.*4 950 \$.*avant 5 600 \$/);
  assert.match(a[1].message, /Sous le budget/);

  // day 4: unchanged -> nothing new
  e = recordObservation(e, 4950, '2026-12-21');
  assert.deepEqual(alertsFor(deal, e, opts('2026-12-21')), []);

  // day 5: up, day 6: down but not to a new low -> price-drop only if notable (>= 5 % or >= 150 $)
  e = recordObservation(e, 5400, '2026-12-22');
  e = recordObservation(e, 5200, '2026-12-23');
  assert.deepEqual(alertsFor(deal, e, opts('2026-12-23')).map(x => x.type), ['price-drop']);
  e = recordObservation(e, 5150, '2026-12-24'); // -50 $: flag yes, alert no
  assert.deepEqual(alertsFor(deal, e, opts('2026-12-24')), []);
});

test('a new deal already under budget raises new-under-budget (not on the first run)', () => {
  const e = series([['2026-12-22', 4800]]);
  assert.deepEqual(alertsFor(deal, e, { day: '2026-12-22', trackingSince: T0, cfg }).map(x => x.type), ['new-under-budget']);
  const adults = { ...deal, party: 'adults2', id: 'adults2_x_Y_YUL_2027-07-07_7n' };
  assert.deepEqual(alertsFor(adults, e, { day: '2026-12-22', trackingSince: T0, cfg }), []);
});

test('mergeAlerts: same-day reruns replace, keeps 14 days, newest first, no duplicates', () => {
  const mk = (type, id, date) => ({ type, dealId: id, date, message: 'm' });
  let stored = [mk('price-drop', 'a', '2026-12-01'), mk('price-drop', 'b', '2026-12-10'), mk('lowest-ever', 'c', '2026-12-20')];
  const todays = [mk('lowest-ever', 'c', '2026-12-20'), mk('price-drop', 'd', '2026-12-20')];
  let merged = mergeAlerts(stored, todays, { day: '2026-12-20', cfg });
  assert.deepEqual(merged.map(a => a.dealId), ['c', 'd', 'b']); // 'a' is older than 14 days
  merged = mergeAlerts(merged, todays, { day: '2026-12-20', cfg }); // second run, same day
  assert.deepEqual(merged.map(a => a.dealId), ['c', 'd', 'b']);
  merged = mergeAlerts(merged, [], { day: '2026-12-20', cfg }); // rerun found nothing: today's go away
  assert.deepEqual(merged.map(a => a.dealId), ['b']);
});

test('prune: passed departures and deals unseen for 3 weeks are dropped', () => {
  const k = d => `family4_aircanada_H_YUL_${d}_7n`;
  const deals = {
    [k('2027-07-01')]: { s: [['2026-12-18', 5000]], f: '2026-12-18', l: '2027-01-20' },
    [k('2027-07-02')]: { s: [['2026-12-18', 5000]], f: '2026-12-18', l: '2026-12-25' },
    [k('2027-01-10')]: { s: [['2026-12-18', 5000]], f: '2026-12-18', l: '2027-01-20' },
    'bad key': { s: [], f: '', l: '' },
  };
  assert.deepEqual(Object.keys(pruneHistory(deals, { day: '2027-01-20', cfg })), [k('2027-07-01')]);
});
