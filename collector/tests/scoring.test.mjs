import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config as liveCfg } from '../config.mjs';
// The fixtures are written around a 5000 $ budget and a 5500 $ display cap: pin them so the tests
// check the logic, whatever the real trip settings in config.mjs are.
const cfg = { ...liveCfg, family: { ...liveCfg.family, budget: 5000, maxShown: 5500 } };
import { scoreDeal, scoreAll, buildReference } from '../lib/scoring.mjs';

const mk = (over = {}) => ({
  party: 'family4', departDate: '2027-07-10', priceTotal: 5200, inCoreWindow: true,
  ...over,
  hotel: { stars: 4, rating: 4.3, reviewCount: 3000, ...(over.hotel || {}) },
});

test('cheaper scores higher, everything else equal', () => {
  assert.ok(scoreDeal(mk({ priceTotal: 4800 }), 5500, cfg) > scoreDeal(mk({ priceTotal: 5300 }), 5500, cfg));
});

test('better reputation and more stars score higher', () => {
  const ref = 5500;
  assert.ok(scoreDeal(mk({ hotel: { rating: 4.7 } }), ref, cfg) > scoreDeal(mk({ hotel: { rating: 4.0 } }), ref, cfg));
  assert.ok(scoreDeal(mk({ hotel: { reviewCount: 20000 } }), ref, cfg) > scoreDeal(mk({ hotel: { reviewCount: 250 } }), ref, cfg));
  assert.ok(scoreDeal(mk({ hotel: { stars: 5 } }), ref, cfg) > scoreDeal(mk({ hotel: { stars: 4 } }), ref, cfg));
});

test('missing rating and buffer week are penalized', () => {
  const ref = 5500;
  const rated = scoreDeal(mk({ hotel: { rating: 4.0, reviewCount: 200 } }), ref, cfg);
  const unrated = scoreDeal(mk({ hotel: { rating: null, reviewCount: null } }), ref, cfg);
  assert.ok(unrated < rated, `${unrated} < ${rated}`);
  assert.ok(scoreDeal(mk({ inCoreWindow: false }), ref, cfg) < scoreDeal(mk(), ref, cfg));
});

test('score stays within 0..100 for extreme inputs', () => {
  for (const p of [1, 1000, 5000, 20000]) for (const r of [null, 3, 5]) {
    const s = scoreDeal(mk({ priceTotal: p, hotel: { rating: r, stars: 5 } }), 5000, cfg);
    assert.ok(s >= 0 && s <= 100, String(s));
  }
});

test('reference price is the median of comparable offers (same party, stars, month)', () => {
  const deals = [5000, 5200, 5400, 5600, 5800].map(p => mk({ priceTotal: p }));
  deals.push(mk({ party: 'adults2', priceTotal: 3000 }));
  const ref = buildReference(deals);
  assert.equal(ref(deals[0]), 5400);
  // too few 5-star July offers -> falls back to party+month
  assert.equal(ref(mk({ hotel: { stars: 5 } })), 5400);
  scoreAll(deals, cfg);
  assert.ok(deals[0].score > deals[4].score);
});
