#!/usr/bin/env node
// Tests de la logique du site (js/lib.js) contre les données d'exemple et des cas limites.
// Usage : node tools/test.mjs
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import * as L from '../js/lib.js';

const here = dirname(fileURLToPath(import.meta.url));
const raw = JSON.parse(readFileSync(join(here, '..', 'data', 'deals.sample.json'), 'utf8'));
let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; } catch (e) { console.error(`ÉCHEC : ${name}\n`, e); process.exitCode = 1; }
};
const NB = '\u00a0';

test('formatage des prix fr-CA', () => {
  assert.equal(L.fmtPrice(4890), `4${NB}890${NB}$`);
  assert.equal(L.fmtPrice(1222.5), `1${NB}223${NB}$`);
  assert.equal(L.fmtPrice(null), '');
  assert.equal(L.fmtDelta(-230), `\u2212230${NB}$`);
  assert.equal(L.fmtDelta(120), `+120${NB}$`);
  assert.equal(L.fmtInt(12450), `12${NB}450`);
  assert.equal(L.fmtDecimal(4.5), '4,5');
});

test('formatage des dates fr-CA sans décalage de fuseau', () => {
  assert.equal(L.fmtDay('2027-07-10'), '10 juill.'); // abréviation CLDR/OQLF
  assert.equal(L.fmtDayWeek('2027-07-10'), 'sam. 10 juill.');
  assert.equal(L.fmtDayLong('2027-08-01'), 'dimanche 1 août 2027');
  assert.equal(L.addDays('2027-07-10', 7), '2027-07-17');
  assert.equal(L.addDays('2027-06-30', 1), '2027-07-01');
  assert.equal(L.daysBetween('2027-06-24', '2027-08-21'), 58);
  assert.equal(L.dayStr('2027-02-30'), null);
  assert.equal(L.dayStr('2026-12-18T11:00:00Z'), '2026-12-18');
  const now = new Date('2026-12-18T14:00:00Z');
  assert.equal(L.fmtRelative('2026-12-18T11:00:00Z', now), 'il y a 3 heures');
  assert.equal(L.fmtRelative('2026-12-16T11:00:00Z', now), 'avant-hier');
  assert.ok(L.hoursOld('2026-12-16T11:00:00Z', now) > 36);
});

test('URL : seulement http(s)', () => {
  assert.equal(L.safeUrl('https://www.transat.com/fr-CA?x=1'), 'https://www.transat.com/fr-CA?x=1');
  assert.equal(L.safeUrl('javascript:alert(1)'), null);
  assert.equal(L.safeUrl(' JavaScript:alert(1)'), null);
  assert.equal(L.safeUrl('data:text/html,hi'), null);
  assert.equal(L.safeUrl('/relatif'), null);
  assert.equal(L.safeUrl(42), null);
});

const data = L.normalizeData(raw);

test('normalisation des données d’exemple', () => {
  assert.equal(data.deals.length, raw.deals.length, 'aucun forfait valide perdu');
  assert.equal(data.sample, true);
  assert.equal(data.sources.filter((s) => !s.ok).length, 1);
  for (const d of data.deals) {
    assert.ok(d.bookUrl.startsWith('https://'));
    assert.equal(d.returnDate, L.addDays(d.departDate, 7));
    if (d.party === 'family4') assert.ok(d.priceTotal <= data.family.maxShown);
  }
  assert.ok(data.byDay.family4.some((e) => e.dealId === null && e.minPrice > 5500 && e.hotelName && e.bookUrl), 'byDay famille contient des jours > 5 500 $ sans dealId');
  // date du dernier relevé (pour Red Tag : date de la vérification du prix)
  const one = L.normalizeData({ deals: [{ ...raw.deals[0], history: { ...raw.deals[0].history, lastSeen: '2026-12-19' } }] }).deals[0];
  assert.equal(one.history.lastSeen, '2026-12-19');
  assert.equal(L.normalizeData({ deals: [{ ...raw.deals[0], history: { ...raw.deals[0].history, lastSeen: 'n/a' } }] }).deals[0].history.lastSeen, null);
});

for (const party of L.PARTIES) {
  test(`classement et regroupement par hôtel (${party})`, () => {
    const deals = L.dealsForParty(data, party);
    const ranked = L.rankDeals(deals);
    for (let i = 1; i < ranked.length; i++) assert.ok(ranked[i - 1].score >= ranked[i].score, 'score décroissant');
    const groups = L.groupByHotel(ranked);
    const keys = new Set(groups.map((g) => g.key));
    assert.equal(keys.size, groups.length, 'une carte par hôtel');
    assert.equal(groups.reduce((n, g) => n + g.count, 0), deals.length, 'aucun forfait perdu');
    for (const g of groups) {
      assert.ok(g.others.every((o) => L.compareDeals(g.best, o) <= 0), 'meilleur forfait en tête');
      for (let i = 1; i < g.others.length; i++) assert.ok(g.others[i - 1].departDate <= g.others[i].departDate, 'autres dates triées');
    }
    for (let i = 1; i < groups.length; i++) assert.ok(L.compareDeals(groups[i - 1].best, groups[i].best) <= 0, 'cartes dans l’ordre du meilleur forfait');
  });

  test(`prix par jour (${party})`, () => {
    const pts = L.dailyMins(data, party);
    assert.ok(pts.length > 20);
    assert.ok(pts.some((p) => p.gateway === 'YQB') && pts.some((p) => p.gateway === 'YUL'));
    // byDay et calcul depuis deals doivent concorder là où le forfait est connu
    const computed = L.dailyMins({ ...data, byDay: {} }, party);
    for (const c of computed) {
      const p = pts.find((q) => q.date === c.date && q.gateway === c.gateway);
      assert.ok(p && p.minPrice <= c.minPrice, `byDay ≤ min des forfaits pour ${c.date} ${c.gateway}`);
    }
  });

  test(`géométrie du graphique (${party})`, () => {
    const pts = L.dailyMins(data, party);
    const pad = { top: 26, right: 36, bottom: 28, left: 56 };
    const refs = party === 'family4' ? [{ value: 5500 }, { value: 5000 }] : [];
    for (const width of [300, 360, 1000]) {
      const g = L.chartGeometry({ start: data.window.bufferStart, end: data.window.bufferEnd, points: pts, refs, width, height: 240, pad });
      assert.equal(g.days.length, 59);
      assert.equal(g.x(data.window.bufferStart), pad.left);
      assert.ok(Math.abs(g.x(data.window.bufferEnd) - (width - pad.right)) < 1e-6);
      for (const gw of L.GATEWAYS) for (const p of g.series[gw].points) {
        assert.ok(p.x >= pad.left - 1e-6 && p.x <= width - pad.right + 1e-6, 'x dans la zone');
        assert.ok(p.y >= pad.top - 1e-6 && p.y <= 240 - pad.bottom + 1e-6, 'y dans la zone');
        assert.ok(!/NaN/.test(g.series[gw].path));
      }
      for (const r of refs) assert.ok(g.y(r.value) > pad.top && g.y(r.value) < 240 - pad.bottom, 'lignes de référence visibles');
      assert.ok(g.yTicks.length >= 3 && g.yTicks.length <= 8);
      assert.ok(g.xTicks.some((t) => t.date === '2027-07-01') && g.xTicks.some((t) => t.date === '2027-08-01'));
      const dates = [...new Set(pts.map((p) => p.date))];
      assert.equal(L.nearestDay(g, g.x(dates[3]) + 1, dates), dates[3]);
    }
  });
}

test('graduations propres', () => {
  const t = L.niceTicks(3480, 6620, 5);
  assert.ok(t.min <= 3480 && t.max >= 6620);
  assert.ok([500, 1000].includes(t.step));
  assert.deepEqual(L.niceTicks(5, 5, 5).ticks.length >= 2, true);
});

test('badges et budget', () => {
  assert.equal(L.budgetStatus(5000, data.family), 'within');
  assert.equal(L.budgetStatus(5001, data.family), 'over');
  assert.equal(L.budgetStatus(5500, data.family), 'over');
  assert.equal(L.budgetStatus(5501, data.family), 'beyond');
  const drop = data.deals.find((d) => d.flags.includes('price-drop') && d.history.previousPrice);
  const b = L.dealBadges(drop, data);
  assert.ok(b.some((x) => x.kind === 'drop' && x.text === `Baisse de ${L.fmtPrice(drop.history.previousPrice - drop.priceTotal)}`));
  const low = data.deals.find((d) => d.flags.includes('lowest-ever'));
  assert.ok(L.dealBadges(low, data).some((x) => x.kind === 'low' && x.text.startsWith('Plus bas prix depuis le ')));
  assert.equal(L.starsText(4.5), '★★★★½');
  assert.equal(L.starsText(5), '★★★★★');
});

test('alertes par groupe, les plus récentes d’abord', () => {
  const byId = new Map(data.deals.map((d) => [d.id, d]));
  for (const party of L.PARTIES) {
    const items = L.alertsForParty(data, party, byId);
    assert.ok(items.length > 0);
    for (const it of items) if (it.deal) assert.equal(it.deal.party, party);
    for (let i = 1; i < items.length; i++) assert.ok((items[i - 1].alert.date || '') >= (items[i].alert.date || ''));
    assert.ok(items.some((it) => !it.deal && it.alert.message), 'alerte orpheline avec message affichée');
    for (const it of items) {
      const t = L.alertText(it.alert, it.deal, data);
      assert.ok(t.title && t.detail, 'titre et détail');
    }
  }
  const it = L.alertsForParty(data, 'family4', byId).find((x) => x.deal && x.alert.type === 'lowest-ever' && !x.alert.message);
  const t = L.alertText(it.alert, it.deal, data);
  assert.match(t.detail, /départ .+ de (Montréal|Québec) : /);
});

test('cas limites : données absentes, vides ou invalides', () => {
  for (const bad of [null, undefined, 42, 'x', {}, { deals: 'nope' }, { deals: [null, 1, {}] }]) {
    const d = L.normalizeData(bad);
    assert.equal(d.deals.length, 0);
    assert.equal(d.window.coreStart, '2027-07-01');
    assert.equal(d.family.budget, 5500);
    for (const p of L.PARTIES) {
      assert.deepEqual(L.dailyMins(d, p), []);
      assert.deepEqual(L.groupByHotel(L.rankDeals(L.dealsForParty(d, p))), []);
    }
  }
  const odd = L.normalizeData({
    deals: [
      { id: 'a', party: 'family4', hotel: { name: '<img src=x onerror=alert(1)>', rating: 9 }, departDate: '2027-07-10', priceTotal: '4800', bookUrl: 'javascript:alert(1)', hotelUrl: 'https://ok.example/' },
      { id: 'a', party: 'family4', hotel: { name: 'Sans score' }, departDate: '2027-06-25', priceTotal: 4700, gateway: 'yqb', history: { series: [['2026-12-01', 5000], ['bad', 1], ['2026-11-30', 5100]] } },
      { id: 'c', party: 'adults2', hotel: { name: 'X' }, departDate: '2027-13-01', priceTotal: 3000 },
      { id: 'd', party: 'other', hotel: { name: 'X' }, departDate: '2027-07-01', priceTotal: 3000 },
    ],
    byDay: { family4: [{ date: '2027-07-10', gateway: 'YUL', minPrice: 6100, dealId: null, hotelName: 'Cher', bookUrl: 'ftp://x' }] },
    alerts: [{ type: 'lowest-ever', dealId: 'zzz' }, { type: 'price-drop', dealId: 'a', date: '2026-12-01' }],
  });
  assert.equal(odd.deals.length, 2);
  assert.notEqual(odd.deals[0].id, odd.deals[1].id, 'identifiants uniques');
  assert.equal(odd.deals[0].bookUrl, null);
  assert.equal(odd.deals[0].hotel.rating, null, 'note hors 0–5 ignorée');
  assert.equal(odd.deals[0].priceTotal, 4800);
  assert.equal(odd.deals[0].pricePerPerson, 1200);
  assert.equal(odd.deals[1].gateway, 'YQB');
  assert.equal(odd.deals[1].inCoreWindow, false);
  assert.deepEqual(odd.deals[1].history.series.map((p) => p[0]), ['2026-11-30', '2026-12-01']);
  assert.equal(odd.byDay.family4[0].bookUrl, null);
  assert.equal(odd.byDay.adults2, null);
  // Sans score : dates des vacances avant les semaines tampon, puis prix
  const r = L.rankDeals(odd.deals);
  assert.equal(r[0].priceTotal, 4800);
  assert.equal(r[1].inCoreWindow, false);
  // Alerte sans forfait ni message : écartée
  assert.equal(L.alertsForParty(odd, 'family4', new Map(odd.deals.map((x) => [x.id, x]))).length, 1);
  assert.equal(L.cheapestDay(odd.byDay.family4).minPrice, 6100);
  assert.equal(L.cheapestDay(odd.byDay.family4, 6100), null);
});

test('score partiel : forfaits notés d’abord', () => {
  const d = L.normalizeData({ deals: [
    { id: 'a', party: 'adults2', hotel: { name: 'A' }, departDate: '2027-07-10', priceTotal: 2000 },
    { id: 'b', party: 'adults2', hotel: { name: 'B' }, departDate: '2027-07-10', priceTotal: 3000, score: 50 },
    { id: 'c', party: 'adults2', hotel: { name: 'C' }, departDate: '2027-07-10', priceTotal: 3500, score: 80 },
  ] });
  assert.deepEqual(L.rankDeals(d.deals).map((x) => x.id), ['c', 'b', 'a']);
});

test('preuves en ligne : lecture sûre du champ facultatif deal.online', () => {
  const d = L.normalizeData({ deals: [
    { id: 'a', party: 'family4', hotel: { name: 'A' }, departDate: '2027-07-10', priceTotal: 5300, online: [
      { kind: 'cross-source', source: 'Vacances Air Canada', referencePrice: 5600, savings: 300, pct: 0.054, url: 'https://vacations.aircanada.com/x', seenAt: '2026-12-19' },
      { kind: 'cross-source', source: 'Red Tag (Vacances Transat)', referencePrice: 5900, savings: 600, pct: 0.1, url: 'javascript:alert(1)', seenAt: 'pas une date' },
      { kind: 'was-price', source: 'Pub', referencePrice: 9000, savings: 3700 },
      { kind: 'cross-source', source: '', referencePrice: 6000, savings: 700 },
      { kind: 'cross-source', source: 'X', referencePrice: 5000, savings: -300 },
      null, 'x',
    ] },
    { id: 'b', party: 'family4', hotel: { name: 'B' }, departDate: '2027-07-10', priceTotal: 5300 },
    { id: 'c', party: 'family4', hotel: { name: 'C' }, departDate: '2027-07-10', priceTotal: 5300, online: 'nope' },
  ] });
  const [a, b, c] = d.deals;
  assert.equal(a.online.length, 2, 'types inconnus, sources vides et écarts négatifs écartés');
  assert.equal(a.online[0].savings, 600, 'le plus gros écart d’abord');
  assert.equal(a.online[0].url, null, 'lien non http(s) retiré');
  assert.equal(a.online[0].seenAt, null);
  assert.deepEqual(b.online, []);
  assert.deepEqual(c.online, []);
  const lines = L.dealOnlineLines(a);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].text, `600${NB}$ de moins que sur Red Tag`);
  assert.equal(lines[1].title, `Même forfait (même hôtel, même jour, même aéroport) à 5${NB}600${NB}$ sur Vacances Air Canada, prix vu le 19 déc.`);
  assert.equal(lines[1].url, 'https://vacations.aircanada.com/x');
  assert.deepEqual(L.dealOnlineLines(b), []);
  assert.equal(L.sourceShort('Red Tag (Vacances Transat)'), 'Red Tag');
  assert.equal(L.sourceShort('YUL Deals'), 'YUL Deals');
});

test('alertes en ligne : titres, liens sûrs, alerte générale sans forfait', () => {
  const d = L.normalizeData({
    deals: [{ id: 'a', party: 'family4', hotel: { name: 'A' }, departDate: '2027-07-10', priceTotal: 5300,
      online: [{ kind: 'cross-source', source: 'Red Tag (Vacances Transat)', referencePrice: 5600, savings: 300 }] }],
    alerts: [
      { type: 'online-cross-source', dealId: 'a', date: '2026-12-20', message: 'Moins cher qu’ailleurs : …', source: 'Red Tag (Vacances Transat)', url: 'https://secure-res.redtag.ca/x' },
      { type: 'online-deal-site', dealId: null, date: '2026-12-20', message: 'YUL Deals signale : « Montreal to Cancun »', source: 'YUL Deals', url: 'https://www.yuldeals.com/x' },
      { type: 'online-deal-site', dealId: null, date: '2026-12-20', message: 'Sans source', url: 'javascript:alert(1)' },
      { type: 'online-cross-source', dealId: 'a', date: '2026-12-19' },
    ],
  });
  const byId = new Map(d.deals.map((x) => [x.id, x]));
  const items = L.alertsForParty(d, 'family4', byId);
  assert.equal(items.length, 4);
  assert.ok(items.every((x) => L.isOnlineAlert(x.alert)));
  const t = items.map((x) => L.alertText(x.alert, x.deal, d));
  assert.equal(t[0].title, 'Moins cher que sur Red Tag');
  assert.equal(t[1].title, 'Aubaine signalée par YUL Deals');
  assert.equal(t[2].title, 'Aubaine signalée par un site d’aubaines');
  assert.equal(t[3].title, 'Moins cher que sur Red Tag', 'sans source dans l’alerte : celle du forfait');
  assert.ok(t[3].detail.length > 0);
  assert.equal(items[1].alert.url, 'https://www.yuldeals.com/x');
  assert.equal(items[2].alert.url, null, 'lien dangereux retiré');
  assert.equal(items[1].deal, null);
  // aussi visible côté « 2 adultes » (alerte générale)
  assert.equal(L.alertsForParty(d, 'adults2', byId).length, 2);
  assert.equal(L.isOnlineAlert({ type: 'lowest-ever' }), false);
});

test('alertes repliées : toujours un mélange suivi local / en ligne', () => {
  const mk = (type, i) => ({ alert: { type, i }, deal: null });
  const local = [0, 1, 2, 3, 4, 5].map((i) => mk('price-drop', i));
  const online = [6, 7, 8].map((i) => mk('online-cross-source', i));
  const ids = (xs) => xs.map((x) => x.alert.i);
  // 6 locales plus récentes puis 3 en ligne : 2 locales + 2 en ligne, ordre conservé
  assert.deepEqual(ids(L.visibleAlerts([...local, ...online], 4)), [0, 1, 6, 7]);
  // une seule alerte en ligne : 3 locales + 1 en ligne
  assert.deepEqual(ids(L.visibleAlerts([...local, online[0]], 4)), [0, 1, 2, 6]);
  // peu de locales : les en ligne complètent
  assert.deepEqual(ids(L.visibleAlerts([local[0], ...online], 4)), [0, 6, 7, 8]);
  // aucune en ligne, ou moins de 4 en tout
  assert.deepEqual(ids(L.visibleAlerts(local, 4)), [0, 1, 2, 3]);
  assert.deepEqual(ids(L.visibleAlerts([local[0], online[0]], 4)), [0, 6]);
  assert.deepEqual(L.visibleAlerts([], 4), []);
});

test('mini-courbe', () => {
  assert.equal(L.sparkPath([['2026-12-01', 5000]], 72, 30), null);
  const p = L.sparkPath([['2026-12-01', 5200], ['2026-12-05', 5000], ['2026-12-18', 4890]], 72, 30, 4);
  assert.match(p.d, /^M2\.0,4\.0L/);
  assert.equal(p.last[0], 70);
  assert.equal(p.last[1], 26);
  const flat = L.sparkPath([['2026-12-01', 5000], ['2026-12-18', 5000]], 72, 30);
  assert.equal(flat.last[1], 15);
});

console.log(process.exitCode ? 'Des tests ont échoué.' : `${passed} tests réussis.`);
