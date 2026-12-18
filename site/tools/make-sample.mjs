#!/usr/bin/env node
// Génère des données d'exemple réalistes pour le site (data/deals.sample.json + data/deals.json).
// Usage : node tools/make-sample.mjs [--date AAAA-MM-JJ] [--no-copy]
//   --date    : date « d'aujourd'hui » simulée (défaut : date du jour, UTC)
//   --no-copy : n'écrase pas data/deals.json
// Les prix et les liens sont fictifs : ils servent seulement à faire fonctionner la page.

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, '..', 'data');

const args = process.argv.slice(2);
const dateArg = args.includes('--date') ? args[args.indexOf('--date') + 1] : null;
const noCopy = args.includes('--no-copy');

// ---------- utilitaires ----------
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(20270701);
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const between = (a, b) => a + rnd() * (b - a);

const iso = (d) => d.toISOString().slice(0, 10);
const parse = (s) => new Date(s + 'T00:00:00Z');
const addDays = (s, n) => { const d = parse(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const diffDays = (a, b) => Math.round((parse(b) - parse(a)) / 86400000);
const round10 = (x) => Math.round(x / 10) * 10;

const today = dateArg || iso(new Date());
const trackingSince = addDays(today, -17);

const window = { coreStart: '2027-07-01', coreEnd: '2027-08-14', bufferStart: '2027-06-24', bufferEnd: '2027-08-21' };
const family = { adults: 2, childAges: [10, 7], budget: 5000, maxShown: 5500 };

const sources = [
  { id: 'transat', name: 'Vacances Transat', ok: true, op: 'Air Transat', book: 'https://www.transat.com/fr-CA/forfaits-vacances' },
  { id: 'sunwing', name: 'Sunwing', ok: true, op: 'Sunwing', book: 'https://www.sunwing.ca/fr/forfaits' },
  { id: 'acv', name: 'Air Canada Vacances', ok: true, op: 'Air Canada Vacances', book: 'https://vacations.aircanada.com/fr' },
  { id: 'redtag', name: 'Red Tag', ok: false, op: null, book: 'https://www.redtag.ca/fr' },
];

// base = prix famille de 4 « moyen » pour une semaine en juillet
const hotels = [
  { name: 'Riu Palace Bavaro', stars: 5, rating: 4.4, reviewCount: 8120, destination: 'Punta Cana', country: 'République dominicaine', url: 'https://www.riu.com/fr/hotel/republique-dominicaine/punta-cana/hotel-riu-palace-bavaro/', base: 5150 },
  { name: 'Iberostar Selection Bávaro', stars: 5, rating: 4.5, reviewCount: 6230, destination: 'Punta Cana', country: 'République dominicaine', url: 'https://www.iberostar.com/fr/', base: 5350 },
  { name: 'Barceló Bávaro Palace', stars: 4.5, rating: 4.3, reviewCount: 12450, destination: 'Punta Cana', country: 'République dominicaine', url: 'https://www.barcelo.com/fr-ca/', base: 4650 },
  { name: 'Majestic Elegance Punta Cana', stars: 5, rating: 4.6, reviewCount: 3910, destination: 'Punta Cana', country: 'République dominicaine', url: 'https://www.majestic-resorts.com/', base: 5450 },
  { name: 'Iberostar Waves Costa Dorada', stars: 4, rating: 4.0, reviewCount: 2110, destination: 'Puerto Plata', country: 'République dominicaine', url: 'https://www.iberostar.com/fr/', base: 4100 },
  { name: 'Viva Dominicus Palace by Wyndham', stars: 4, rating: null, reviewCount: null, destination: 'Bayahibe', country: 'République dominicaine', url: null, base: 4250 },
  { name: 'Grand Sirenis Riviera Maya', stars: 4.5, rating: 4.2, reviewCount: 5340, destination: 'Akumal, Riviera Maya', country: 'Mexique', url: 'https://www.sirenishotels.com/', base: 4800 },
  { name: 'Barceló Maya Palace', stars: 5, rating: 4.4, reviewCount: 9870, destination: 'Riviera Maya', country: 'Mexique', url: 'https://www.barcelo.com/fr-ca/', base: 5050 },
  { name: 'Iberostar Selection Cancún', stars: 5, rating: 4.5, reviewCount: 4480, destination: 'Cancún', country: 'Mexique', url: null, base: 5600 },
  { name: 'Riu Vallarta', stars: 5, rating: 4.3, reviewCount: 3020, destination: 'Nuevo Vallarta', country: 'Mexique', url: 'https://www.riu.com/fr/', base: 4950 },
  { name: 'Hyatt Ziva Los Cabos', stars: 5, rating: 4.6, reviewCount: 2780, destination: 'Los Cabos', country: 'Mexique', url: 'https://www.hyatt.com/', base: 6100 },
  { name: 'Riu Montego Bay', stars: 4.5, rating: 4.2, reviewCount: 3650, destination: 'Montego Bay', country: 'Jamaïque', url: 'https://www.riu.com/fr/', base: 5000 },
  { name: 'Royalton Negril', stars: 5, rating: 4.4, reviewCount: 4120, destination: 'Negril', country: 'Jamaïque', url: 'https://www.royaltonresorts.com/', base: 5500 },
  { name: 'Jewel Runaway Bay Beach Resort & Waterpark', stars: 4.5, rating: null, reviewCount: null, destination: 'Runaway Bay', country: 'Jamaïque', url: null, base: 5250 },
  { name: 'Riu Palace Antillas', stars: 5, rating: 4.4, reviewCount: 2290, destination: 'Palm Beach', country: 'Aruba', url: 'https://www.riu.com/fr/', base: 6000, adultsOnly: true },
  { name: 'Dreams Las Mareas', stars: 5, rating: 4.6, reviewCount: 1980, destination: 'Guanacaste', country: 'Costa Rica', url: 'https://www.dreamsresorts.com/', base: 5900, yulOnly: true },
];

function season(date) {
  // Haute saison fin juillet / début août ; semaines tampon un peu moins chères.
  const d = diffDays('2027-06-24', date); // 0 .. 58
  return 0.94 + 0.12 * Math.exp(-((d - 38) ** 2) / (2 * 12 ** 2)) + (new Date(date + 'T00:00:00Z').getUTCDay() === 6 ? 0.025 : 0);
}

function slug(s) {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}

// Dates de départ possibles dans la fenêtre élargie
const allDates = [];
for (let d = window.bufferStart; d <= window.bufferEnd; d = addDays(d, 1)) allDates.push(d);

function makeHistory(current, firstSeen) {
  // Série de relevés entre firstSeen et today, se terminant au prix actuel
  const span = diffDays(firstSeen, today);
  const n = span === 0 ? 1 : Math.min(span + 1, 1 + Math.floor(between(1, 6)));
  const dates = new Set([today]);
  if (n > 1) dates.add(firstSeen);
  while (dates.size < n) dates.add(addDays(firstSeen, Math.floor(between(1, span))));
  const sorted = [...dates].sort();
  const n2 = sorted.length;
  // La plupart des prix ne bougent pas ; certains baissent, montent ou font du yo-yo.
  const kind = n2 < 2 ? 'flat' : pick(['flat', 'flat', 'flat', 'flat', 'flat', 'down', 'down', 'up', 'mixed']);
  const k = n2 < 2 ? 0 : 1 + Math.floor(rnd() * (n2 - 1)); // indice du dernier changement
  return sorted.map((date, i) => {
    if (kind === 'flat' || i >= k) return [date, current];
    if (kind === 'down') return [date, round10(current + between(60, 380) * (1 + (k - i) * 0.3))];
    if (kind === 'up') return [date, round10(current - between(40, 260))];
    // mixed : plus bas au début, plus haut juste avant le dernier changement
    return [date, i === 0 && k > 1 ? round10(current - between(40, 160)) : round10(current + between(80, 320))];
  });
}

function historyInfo(series, firstSeen) {
  const current = series[series.length - 1][1];
  // previousPrice = dernier prix observé différent du prix actuel
  let previousPrice = null;
  for (let i = series.length - 2; i >= 0; i--) if (series[i][1] !== current) { previousPrice = series[i][1]; break; }
  let low = series[0];
  for (const pt of series) if (pt[1] < low[1]) low = pt;
  let lowestSince = null;
  if (previousPrice != null && current < previousPrice) {
    lowestSince = firstSeen;
    for (let i = series.length - 2; i >= 0; i--) {
      if (series[i][1] < current) { lowestSince = series[i + 1][0]; break; }
    }
  }
  return { firstSeen, previousPrice, lowestEver: { price: low[1], date: low[0] }, lowestSince, series };
}

const deals = [];
const hiddenDeals = []; // forfaits famille > maxShown : absents de deals, mais présents dans byDay (dealId null)
for (const h of hotels) {
  const hid = slug(h.name);
  for (const party of ['family4', 'adults2']) {
    if (party === 'family4' && h.adultsOnly) continue;
    for (const gateway of h.yulOnly ? ['YUL'] : ['YUL', 'YQB']) {
      // YUL : plusieurs départs par semaine ; YQB : surtout le samedi / dimanche
      const candidates = gateway === 'YUL'
        ? allDates.filter(() => rnd() < 0.45)
        : allDates.filter((d) => [0, 6].includes(new Date(d + 'T00:00:00Z').getUTCDay()) && rnd() < 0.55);
      for (const departDate of candidates) {
        const src = pick(sources.slice(0, 3));
        const factor = party === 'family4' ? 1.1 : between(0.56, 0.62);
        const gw = gateway === 'YQB' ? 1.06 : 1;
        const price = round10(h.base * factor * gw * season(departDate) * between(0.96, 1.04));
        const people = party === 'family4' ? 4 : 2;
        const firstSeen = rnd() < 0.06 ? today : addDays(trackingSince, Math.floor(between(0, 14)));
        const series = makeHistory(price, firstSeen);
        const history = historyInfo(series, firstSeen);
        const flags = [];
        if (series.every((p) => p[1] >= price) && series.some((p) => p[1] > price)) flags.push('lowest-ever');
        if (history.previousPrice != null && history.previousPrice > price) flags.push('price-drop');
        if (party === 'family4' && price <= family.budget) flags.push('under-budget');
        if (diffDays(firstSeen, today) <= 2) flags.push('new');
        const inCoreWindow = departDate >= window.coreStart && departDate <= window.coreEnd;
        const ppp = price / people;
        const score = Math.round((100 - (ppp - 900) / 25 + ((h.rating ?? 4.1) - 4) * 30 + (h.stars - 4) * 6 + (inCoreWindow ? 0 : -6) + (flags.includes('lowest-ever') ? 3 : 0) - (party === 'family4' ? Math.max(0, price - family.budget) / 25 : 0)) * 10) / 10;
        const id = `${src.id}-${hid}-${gateway}-${departDate}-${party}`;
        const deal = {
          id,
          party,
          hotel: {
            name: h.name, stars: h.stars, rating: h.rating, reviewCount: h.reviewCount,
            destination: h.destination, country: h.country, image: null,
          },
          gateway,
          departDate,
          nights: 7,
          operator: rnd() < 0.08 ? null : src.op,
          source: src.id,
          priceTotal: price,
          pricePerPerson: Math.round(ppp * 100) / 100,
          bookUrl: `${src.book}?hotel=${hid}&depart=${departDate}&de=${gateway}&adultes=2${party === 'family4' ? '&enfants=10,7' : ''}`,
          hotelUrl: h.url,
          inCoreWindow,
          history,
          flags,
          score,
        };
        if (!deal.operator) delete deal.operator;
        if (!h.url) delete deal.hotelUrl;
        (party === 'family4' && price > family.maxShown ? hiddenDeals : deals).push(deal);
      }
    }
  }
}

// Meilleur prix par jour et par aéroport
const byDay = { family4: [], adults2: [] };
for (const party of ['family4', 'adults2']) {
  const map = new Map();
  for (const d of [...deals, ...hiddenDeals]) {
    if (d.party !== party) continue;
    const k = d.departDate + '|' + d.gateway;
    const cur = map.get(k);
    if (!cur || d.priceTotal < cur.minPrice) {
      map.set(k, { date: d.departDate, gateway: d.gateway, minPrice: d.priceTotal, dealId: hiddenDeals.includes(d) ? null : d.id, hotelName: d.hotel.name, bookUrl: d.bookUrl });
    }
  }
  byDay[party] = [...map.values()].sort((a, b) => (a.date + a.gateway).localeCompare(b.date + b.gateway));
}

// Alertes : quelques plus bas prix, baisses et nouveautés sous le budget
const alerts = [];
const byScore = [...deals].sort((a, b) => b.score - a.score);
const changeDate = (d) => { const s = d.history.series; let i = s.length - 1; while (i > 0 && s[i - 1][1] === s[i][1]) i--; return s[i][0]; };
const of = (party, pred, n) => byScore.filter((d) => d.party === party && pred(d)).slice(0, n);
const isLow = (d) => d.flags.includes('lowest-ever');
const isDrop = (d) => d.flags.includes('price-drop') && !isLow(d);
const lowest = [...of('family4', isLow, 3), ...of('adults2', isLow, 2)];
const drops = [...of('family4', isDrop, 2), ...of('adults2', isDrop, 1)];
const newUnder = of('family4', (d) => d.flags.includes('new') && d.flags.includes('under-budget'), 2);
lowest.forEach((d, i) => alerts.push({ type: 'lowest-ever', dealId: d.id, date: changeDate(d), message: i === 0 ? null : undefined }));
drops.forEach((d) => alerts.push({ type: 'price-drop', dealId: d.id, date: changeDate(d) }));
newUnder.forEach((d) => alerts.push({ type: 'new-under-budget', dealId: d.id, date: d.firstSeen ?? today }));
// Une alerte avec un message préformaté, et une alerte orpheline (offre disparue)
if (drops[0]) alerts[lowest.length].message = `Baisse de prix — ${drops[0].hotel.name} (${drops[0].hotel.destination}) : ${drops[0].priceTotal.toLocaleString('fr-CA')} $ pour le départ du ${drops[0].departDate}.`;
alerts.push({ type: 'price-drop', dealId: 'disparu-123', date: addDays(today, -3), message: 'Une offre à Cozumel a été retirée (exemple d\u2019alerte sans offre associée).' });
for (const a of alerts) if (a.message === undefined) delete a.message;
alerts.sort((a, b) => b.date.localeCompare(a.date));

const counts = Object.fromEntries(sources.map((s) => [s.id, deals.filter((d) => d.source === s.id).length]));
const generatedAt = `${today}T11:00:00Z`;
const out = {
  sample: true,
  generatedAt,
  trackingSince,
  window,
  family,
  sources: sources.map((s) => ({
    id: s.id, name: s.name, ok: s.ok, fetchedAt: s.ok ? generatedAt : `${today}T10:58:12Z`,
    count: s.ok ? counts[s.id] : 0, error: s.ok ? null : 'HTTP 503 — service indisponible',
  })),
  deals,
  byDay,
  alerts,
};

mkdirSync(dataDir, { recursive: true });
const json = JSON.stringify(out, null, 1);
writeFileSync(join(dataDir, 'deals.sample.json'), json + '\n');
if (!noCopy) writeFileSync(join(dataDir, 'deals.json'), json + '\n');
console.log(`${deals.length} offres (${deals.filter((d) => d.party === 'family4').length} famille, ${deals.filter((d) => d.party === 'adults2').length} adultes), ${alerts.length} alertes, date simulée ${today}`);
