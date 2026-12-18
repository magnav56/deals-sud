import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config as liveCfg } from '../config.mjs';
// The fixtures are written around a 5000 $ budget and a 5500 $ display cap: pin them so the tests
// check the logic, whatever the real trip settings in config.mjs are.
const cfg = { ...liveCfg, family: { ...liveCfg.family, budget: 5000, maxShown: 5500 } };
import { windowPosition, windowMonths, gridDates, eachDay, addDays, diffDays } from '../lib/dates.mjs';
import { rejectReason, classifyCountry, canonicalCountry, reputationProblem } from '../lib/filters.mjs';

test('window: core, buffer and outside', () => {
  const w = cfg.window;
  assert.equal(windowPosition('2027-06-23', w), null);
  assert.equal(windowPosition('2027-06-24', w), 'buffer');
  assert.equal(windowPosition('2027-06-30', w), 'buffer');
  assert.equal(windowPosition('2027-07-01', w), 'core');
  assert.equal(windowPosition('2027-08-14', w), 'core');
  assert.equal(windowPosition('2027-08-15', w), 'buffer');
  assert.equal(windowPosition('2027-08-21', w), 'buffer');
  assert.equal(windowPosition('2027-08-22', w), null);
});

test('window months are clipped to the window', () => {
  assert.deepEqual(windowMonths(cfg.window), [
    { month: '2027-06', start: '2027-06-24', end: '2027-06-30' },
    { month: '2027-07', start: '2027-07-01', end: '2027-07-31' },
    { month: '2027-08', start: '2027-08-01', end: '2027-08-21' },
  ]);
});

test('every grid offset covers every day of the window within +/- 2 days', () => {
  const days = eachDay(cfg.window.bufferStart, cfg.window.bufferEnd);
  for (let offset = 0; offset < 5; offset++) {
    const grid = gridDates(cfg.window, 5, offset);
    assert.ok(grid.length >= 12 && grid.length <= 14, `offset ${offset}: ${grid.length} dates`);
    for (const d of days) assert.ok(grid.some(g => Math.abs(diffDays(g, d)) <= 2), `offset ${offset} misses ${d}`);
    for (const g of grid) assert.ok(windowPosition(g, cfg.window));
  }
  // over 5 runs every single day is queried exactly at least once
  const all = new Set([0, 1, 2, 3, 4].flatMap(o => gridDates(cfg.window, 5, o)));
  assert.equal(days.filter(d => !all.has(d)).length, 0);
  assert.equal(addDays('2027-06-30', 1), '2027-07-01');
});

const base = () => ({
  party: 'family4', source: 'aircanada', hotelId: 'X', group: 'PUJ', gateway: 'YUL', departDate: '2027-07-10', nights: 7,
  mealPlan: 'AI', priceTotal: 5000,
  hotel: { name: 'H', stars: 4, rating: 4.3, reviewCount: 1500, destination: 'Punta Cana', country: 'République dominicaine', adultsOnly: false },
});

test('filters: a good offer passes', () => {
  assert.equal(rejectReason(base(), cfg), null);
});

test('filters: Cuba, US, Bermuda are denied; unknown countries are excluded', () => {
  for (const c of ['Cuba', 'États-Unis', 'Bermudes']) {
    const o = base(); o.hotel.country = c;
    assert.equal(rejectReason(o, cfg), 'country-denied', c);
  }
  const o = base(); o.hotel.country = 'Atlantide';
  assert.equal(rejectReason(o, cfg), 'country-unknown');
  assert.equal(classifyCountry('Republique Dominicaine', cfg), 'allow');
  assert.equal(canonicalCountry('Dominican Republic', cfg), 'République dominicaine');
  assert.equal(canonicalCountry('mexique', cfg), 'Mexique');
});

test('filters: stars, meal plan, nights, gateway, window', () => {
  let o = base(); o.hotel.stars = 3.5; assert.equal(rejectReason(o, cfg), 'stars');
  o = base(); o.hotel.stars = 4.5; assert.equal(rejectReason(o, cfg), null);
  o = base(); o.mealPlan = 'Formule petit-déjeuner'; assert.equal(rejectReason(o, cfg), 'meal');
  o = base(); o.mealPlan = 'Formule tout-inclus'; assert.equal(rejectReason(o, cfg), null);
  o = base(); o.mealPlan = 'Tout inclus'; assert.equal(rejectReason(o, cfg), null);
  o = base(); o.nights = 8; assert.equal(rejectReason(o, cfg), 'nights');
  o = base(); o.gateway = 'YYZ'; assert.equal(rejectReason(o, cfg), 'gateway');
  o = base(); o.departDate = '2027-08-22'; assert.equal(rejectReason(o, cfg), 'window');
});

test('filters: reputation rule (rating >= 4.0 with >= 200 reviews; no rating is kept)', () => {
  assert.equal(reputationProblem(null, null, cfg), null);
  assert.equal(reputationProblem(4.0, 200, cfg), null);
  assert.match(reputationProblem(3.9, 5000, cfg), /rating/);
  assert.match(reputationProblem(4.6, 150, cfg), /reviews/);
  const o = base(); o.hotel.rating = null; o.hotel.reviewCount = null;
  assert.equal(rejectReason(o, cfg), null);
});

test('filters: adults-only resorts are dropped from adults2 when configured', () => {
  const o = base(); o.party = 'adults2'; o.hotel.adultsOnly = true;
  assert.equal(rejectReason(o, cfg), cfg.excludeAdultsOnly ? 'adults-only' : null);
});
