// Logique pure (sans DOM) : lecture des données, classement, regroupement, formatage, géométrie.
// Importable dans le navigateur et dans Node (tests : tools/test.mjs).

export const PARTIES = ['family4', 'adults2'];
export const GATEWAYS = ['YUL', 'YQB'];
export const GATEWAY_CITY = { YUL: 'Montréal', YQB: 'Québec' };

const DEFAULT_WINDOW = { coreStart: '2027-07-01', coreEnd: '2027-08-14', bufferStart: '2027-06-24', bufferEnd: '2027-08-21' };
const DEFAULT_FAMILY = { adults: 2, childAges: [10, 7], budget: 5500, maxShown: 5600 };
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})/;

// ---------- petites aides ----------
export function num(x) {
  const n = typeof x === 'string' && x.trim() !== '' ? Number(x) : x;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}
export function str(x) {
  return typeof x === 'string' ? x.trim() : (typeof x === 'number' ? String(x) : '');
}

/** Valide un « AAAA-MM-JJ » (ou le début d'un ISO) et renvoie "AAAA-MM-JJ", sinon null. */
export function dayStr(s) {
  if (typeof s !== 'string') return null;
  const m = ISO_DAY.exec(s);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}
/** Date « civile » à midi UTC : pas de décalage de fuseau à l'affichage. */
export function dayToDate(s) {
  const v = dayStr(s);
  if (!v) return null;
  const [y, m, d] = v.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12));
}
export function addDays(s, n) {
  const d = dayToDate(s);
  if (!d) return null;
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function daysBetween(a, b) {
  const da = dayToDate(a), db = dayToDate(b);
  return da && db ? Math.round((db - da) / 86400000) : null;
}
export function dayRange(start, end) {
  const out = [];
  if (!dayStr(start) || !dayStr(end)) return out;
  for (let d = dayStr(start); d <= end && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}

/** N'accepte que des URL absolues http(s). */
export function safeUrl(u) {
  if (typeof u !== 'string' || !u.trim()) return null;
  try {
    const url = new URL(u.trim());
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

// ---------- formatage fr-CA ----------
const NF_PRICE = new Intl.NumberFormat('fr-CA', { style: 'currency', currency: 'CAD', minimumFractionDigits: 0, maximumFractionDigits: 0 });
const NF_INT = new Intl.NumberFormat('fr-CA', { maximumFractionDigits: 0 });
const NF_1 = new Intl.NumberFormat('fr-CA', { minimumFractionDigits: 0, maximumFractionDigits: 1 });
const DF_SHORT = new Intl.DateTimeFormat('fr-CA', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const DF_WEEK = new Intl.DateTimeFormat('fr-CA', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const DF_LONG = new Intl.DateTimeFormat('fr-CA', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const DF_STAMP = new Intl.DateTimeFormat('fr-CA', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const RTF = new Intl.RelativeTimeFormat('fr-CA', { numeric: 'auto' });

/** Remplace les espaces fines insécables par des insécables ordinaires (meilleur rendu des polices système). */
const tidy = (s) => s.replace(/\u202f/g, '\u00a0');

export function fmtPrice(n) {
  const v = num(n);
  return v == null ? '' : tidy(NF_PRICE.format(Math.round(v)));
}
export function fmtInt(n) {
  const v = num(n);
  return v == null ? '' : tidy(NF_INT.format(v));
}
export function fmtDecimal(n) {
  const v = num(n);
  return v == null ? '' : tidy(NF_1.format(v));
}
/** Écart signé : « −230 $ », « +120 $ ». */
export function fmtDelta(n) {
  const v = num(n);
  if (v == null) return '';
  const r = Math.round(v);
  return (r < 0 ? '\u2212' : r > 0 ? '+' : '') + fmtPrice(Math.abs(r));
}
export function fmtDay(s) {
  const d = dayToDate(s);
  return d ? DF_SHORT.format(d) : '';
}
export function fmtDayWeek(s) {
  const d = dayToDate(s);
  return d ? DF_WEEK.format(d) : '';
}
export function fmtDayLong(s) {
  const d = dayToDate(s);
  return d ? DF_LONG.format(d) : '';
}
export function fmtStamp(iso) {
  const d = parseStamp(iso);
  return d ? tidy(DF_STAMP.format(d)) : '';
}
export function parseStamp(iso) {
  if (typeof iso !== 'string') return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}
export function fmtRelative(iso, now = new Date()) {
  const d = parseStamp(iso);
  if (!d) return '';
  const sec = (d.getTime() - now.getTime()) / 1000;
  const abs = Math.abs(sec);
  if (abs < 60) return 'à l\u2019instant';
  if (abs < 3600) return RTF.format(Math.round(sec / 60), 'minute');
  if (abs < 86400) return RTF.format(Math.round(sec / 3600), 'hour');
  return RTF.format(Math.round(sec / 86400), 'day');
}
export function hoursOld(iso, now = new Date()) {
  const d = parseStamp(iso);
  return d ? (now.getTime() - d.getTime()) / 3600000 : null;
}

// ---------- normalisation des données ----------
function normWindow(w) {
  const o = { ...DEFAULT_WINDOW };
  if (w && typeof w === 'object') for (const k of Object.keys(o)) if (dayStr(w[k])) o[k] = dayStr(w[k]);
  return o;
}
function normFamily(f) {
  const o = { ...DEFAULT_FAMILY };
  if (f && typeof f === 'object') {
    if (num(f.adults) != null) o.adults = num(f.adults);
    if (Array.isArray(f.childAges)) o.childAges = f.childAges.map(num).filter((x) => x != null);
    if (num(f.budget) != null) o.budget = num(f.budget);
    if (num(f.maxShown) != null) o.maxShown = num(f.maxShown);
  }
  return o;
}
function normSeries(s) {
  if (!Array.isArray(s)) return [];
  const out = [];
  for (const pt of s) {
    const d = Array.isArray(pt) ? dayStr(pt[0]) : dayStr(pt?.date);
    const p = Array.isArray(pt) ? num(pt[1]) : num(pt?.price);
    if (d && p != null) out.push([d, p]);
  }
  return out.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}
/** Preuves « en ligne » d'un forfait (champ facultatif deal.online) : on garde ce qui est lisible. */
const ONLINE_KINDS = new Set(['cross-source']);
function normOnline(list, price) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const e of list) {
    if (!e || typeof e !== 'object' || !ONLINE_KINDS.has(e.kind)) continue;
    const source = str(e.source);
    const ref = num(e.referencePrice);
    const savings = num(e.savings) ?? (ref != null ? ref - price : null);
    if (!source || savings == null || savings <= 0) continue;
    out.push({ kind: e.kind, source, referencePrice: ref, savings, pct: num(e.pct), url: safeUrl(e.url), seenAt: dayStr(e.seenAt) });
  }
  return out.sort((a, b) => b.savings - a.savings);
}
function normDeal(d, i, win) {
  if (!d || typeof d !== 'object') return null;
  const party = d.party === 'family4' || d.party === 'adults2' ? d.party : null;
  const price = num(d.priceTotal);
  const departDate = dayStr(d.departDate);
  const h = d.hotel && typeof d.hotel === 'object' ? d.hotel : {};
  const name = str(h.name);
  if (!party || price == null || price <= 0 || !departDate || !name) return null;
  const nights = num(d.nights) ?? 7;
  const people = party === 'family4' ? 4 : 2;
  const hist = d.history && typeof d.history === 'object' ? d.history : {};
  const lowestEver = hist.lowestEver && typeof hist.lowestEver === 'object'
    ? { price: num(hist.lowestEver.price), date: dayStr(hist.lowestEver.date) } : null;
  const inCore = typeof d.inCoreWindow === 'boolean' ? d.inCoreWindow : departDate >= win.coreStart && departDate <= win.coreEnd;
  const rating = num(h.rating);
  return {
    id: str(d.id) || `deal-${i}`,
    party,
    hotel: {
      name,
      stars: num(h.stars),
      rating: rating != null && rating >= 0 && rating <= 5 ? rating : null,
      reviewCount: num(h.reviewCount),
      destination: str(h.destination),
      country: str(h.country),
      image: safeUrl(h.image),
    },
    gateway: str(d.gateway).toUpperCase(),
    departDate,
    returnDate: addDays(departDate, nights),
    nights,
    operator: str(d.operator) || null,
    source: str(d.source) || null,
    priceTotal: price,
    pricePerPerson: num(d.pricePerPerson) ?? price / people,
    bookUrl: safeUrl(d.bookUrl),
    hotelUrl: safeUrl(d.hotelUrl),
    inCoreWindow: inCore,
    history: {
      firstSeen: dayStr(hist.firstSeen),
      lastSeen: dayStr(hist.lastSeen),
      previousPrice: num(hist.previousPrice),
      lowestEver: lowestEver && lowestEver.price != null ? lowestEver : null,
      lowestSince: dayStr(hist.lowestSince),
      series: normSeries(hist.series),
    },
    flags: Array.isArray(d.flags) ? d.flags.filter((f) => typeof f === 'string') : [],
    score: num(d.score),
    online: normOnline(d.online, price),
  };
}

/** Rend les données sûres à utiliser : tout champ absent ou invalide est remplacé ou écarté. */
export function normalizeData(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const win = normWindow(r.window);
  const deals = [];
  const seen = new Set();
  (Array.isArray(r.deals) ? r.deals : []).forEach((d, i) => {
    const n = normDeal(d, i, win);
    if (!n) return;
    if (seen.has(n.id)) n.id = `${n.id}~${i}`;
    seen.add(n.id);
    deals.push(n);
  });
  const sources = (Array.isArray(r.sources) ? r.sources : [])
    .filter((s) => s && typeof s === 'object')
    .map((s) => ({ id: str(s.id), name: str(s.name) || str(s.id) || 'Source', ok: s.ok !== false, fetchedAt: str(s.fetchedAt) || null, count: num(s.count), error: str(s.error) || null }));
  const byDay = {};
  for (const p of PARTIES) {
    const list = r.byDay && Array.isArray(r.byDay[p]) ? r.byDay[p] : null;
    byDay[p] = list
      ? list.map((e) => ({
        date: dayStr(e?.date), gateway: str(e?.gateway).toUpperCase(), minPrice: num(e?.minPrice),
        dealId: str(e?.dealId) || null, hotelName: str(e?.hotelName) || null, bookUrl: safeUrl(e?.bookUrl),
      }))
        .filter((e) => e.date && e.gateway && e.minPrice != null)
      : null;
  }
  const alerts = (Array.isArray(r.alerts) ? r.alerts : [])
    .filter((a) => a && typeof a === 'object')
    .map((a, i) => ({ i, type: str(a.type), dealId: str(a.dealId) || null, date: dayStr(a.date), message: str(a.message) || null, url: safeUrl(a.url), source: str(a.source) || null }))
    .filter((a) => a.dealId || a.message);
  return {
    sample: r.sample === true,
    generatedAt: parseStamp(r.generatedAt) ? r.generatedAt : null,
    trackingSince: dayStr(r.trackingSince),
    window: win,
    family: normFamily(r.family),
    sources,
    deals,
    byDay,
    alerts,
  };
}

// ---------- classement & regroupement ----------
export function compareDeals(a, b) {
  const sa = a.score, sb = b.score;
  if (sa != null || sb != null) {
    if (sa == null) return 1;
    if (sb == null) return -1;
    if (sb !== sa) return sb - sa;
  }
  // Sans score : les dates des vacances d'abord (les semaines tampon sont incertaines), puis le prix
  if (a.score == null && a.inCoreWindow !== b.inCoreWindow) return a.inCoreWindow ? -1 : 1;
  if (a.priceTotal !== b.priceTotal) return a.priceTotal - b.priceTotal;
  if (a.inCoreWindow !== b.inCoreWindow) return a.inCoreWindow ? -1 : 1;
  if (a.departDate !== b.departDate) return a.departDate < b.departDate ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
export function rankDeals(deals) {
  return [...deals].sort(compareDeals);
}

export function hotelKey(deal) {
  const n = (s) => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return `${n(deal.hotel.name)}|${n(deal.hotel.destination)}`;
}

/** Une entrée par hôtel, dans l'ordre de son meilleur forfait ; les autres dates triées par date puis aéroport. */
export function groupByHotel(ranked) {
  const groups = new Map();
  for (const d of ranked) {
    const k = hotelKey(d);
    let g = groups.get(k);
    if (!g) {
      g = { key: k, hotel: d.hotel, best: d, others: [] };
      groups.set(k, g);
    } else g.others.push(d);
  }
  const out = [...groups.values()];
  for (const g of out) {
    g.others.sort((a, b) => (a.departDate === b.departDate ? (a.gateway < b.gateway ? -1 : 1) : a.departDate < b.departDate ? -1 : 1));
    g.count = g.others.length + 1;
    g.minPrice = Math.min(g.best.priceTotal, ...g.others.map((o) => o.priceTotal));
  }
  return out;
}

export function dealsForParty(data, party) {
  return data.deals.filter((d) => d.party === party);
}

/** 'within' (≤ budget), 'over' (≤ maxShown), 'beyond' (> maxShown) */
export function budgetStatus(price, family) {
  const v = num(price);
  if (v == null || !family) return null;
  if (v <= family.budget) return 'within';
  if (v <= family.maxShown) return 'over';
  return 'beyond';
}

// ---------- historique & badges ----------
/** Badges d'un forfait, dans l'ordre d'affichage. */
export function dealBadges(deal, data) {
  const out = [];
  const h = deal.history;
  const flags = new Set(deal.flags);
  // Un prix qui n'a jamais bougé n'est pas un « plus bas prix » : il faut au moins un changement observé.
  if (flags.has('lowest-ever') || (h.lowestSince && h.series.length >= 2)) {
    const since = h.lowestSince || h.firstSeen || data.trackingSince;
    out.push({ kind: 'low', text: since ? `Plus bas prix depuis le ${fmtDay(since)}` : 'Plus bas prix observé' });
  }
  if (flags.has('price-drop') || (h.previousPrice != null && h.previousPrice > deal.priceTotal)) {
    const drop = h.previousPrice != null ? h.previousPrice - deal.priceTotal : null;
    out.push({ kind: 'drop', text: drop != null && drop > 0 ? `Baisse de ${fmtPrice(drop)}` : 'Prix en baisse' });
  }
  if (flags.has('new')) out.push({ kind: 'new', text: 'Nouveau' });
  return out;
}

/** Nom court d'une source : « Red Tag (Vacances Transat) » -> « Red Tag ». */
export function sourceShort(s) {
  return str(s).replace(/\s*\(.*\)\s*$/, '') || str(s);
}

/**
 * Lignes « en ligne » d'une carte (au plus 2) : { text, title, url }.
 * cross-source : le même forfait (hôtel, jour, aéroport, groupe) coûte plus cher ailleurs.
 */
export function dealOnlineLines(deal, max = 2) {
  return (deal.online || []).filter((e) => e.kind === 'cross-source').slice(0, max).map((e) => ({
    kind: e.kind,
    text: `${fmtPrice(e.savings)} de moins que sur ${sourceShort(e.source)}`,
    title: `Même forfait (même hôtel, même jour, même aéroport) à ${fmtPrice(e.referencePrice)} sur ${e.source}${e.seenAt ? `, prix vu le ${fmtDay(e.seenAt)}` : ''}`.replace(/\.?$/, '.'),
    url: e.url,
  }));
}

// ---------- alertes ----------
const ALERT_RANK = { 'lowest-ever': 0, 'new-under-budget': 1, 'price-drop': 2, 'online-cross-source': 3, 'online-deal-site': 4 };

/** Alerte fondée sur de l'information en ligne (et non sur notre propre historique de prix). */
export function isOnlineAlert(alert) {
  return typeof alert?.type === 'string' && alert.type.startsWith('online-');
}

/**
 * Alertes affichées avant « Voir plus » : les n plus récentes, mais toujours un mélange —
 * au moins minOnline alertes en ligne (s'il y en a) et le reste pour le suivi local. L'ordre est conservé.
 */
export function visibleAlerts(items, n = 4, minOnline = 2) {
  const online = items.filter((x) => isOnlineAlert(x.alert));
  const local = items.filter((x) => !isOnlineAlert(x.alert));
  let nOnline = Math.min(online.length, Math.max(minOnline, n - local.length));
  const nLocal = Math.min(local.length, n - nOnline);
  nOnline = Math.min(online.length, n - nLocal);
  const keep = new Set([...online.slice(0, nOnline), ...local.slice(0, nLocal)]);
  return items.filter((x) => keep.has(x));
}

export function alertsForParty(data, party, byId) {
  const out = [];
  for (const a of data.alerts) {
    const deal = a.dealId ? byId.get(a.dealId) || null : null;
    if (deal && deal.party !== party) continue;
    if (!deal && !a.message) continue;
    out.push({ alert: a, deal });
  }
  return out.sort((x, y) => {
    const dx = x.alert.date || '', dy = y.alert.date || '';
    if (dx !== dy) return dx < dy ? 1 : -1;
    const rx = ALERT_RANK[x.alert.type] ?? 9, ry = ALERT_RANK[y.alert.type] ?? 9;
    return rx - ry || x.alert.i - y.alert.i;
  });
}

/** Texte d'une alerte : { title, detail }. Le message préformaté du collecteur l'emporte s'il existe. */
export function alertText(alert, deal, data) {
  if (!deal) return { title: alertTitle(alert, null, data), detail: alert.message || '' };
  const drop = deal.history.previousPrice != null && deal.history.previousPrice > deal.priceTotal
    ? deal.history.previousPrice - deal.priceTotal : null;
  const detail = `${deal.hotel.name}, départ ${fmtDayWeek(deal.departDate)} de ${GATEWAY_CITY[deal.gateway] || deal.gateway} : ${fmtPrice(deal.priceTotal)}${drop ? ` (${fmtDelta(-drop)})` : ''}${deal.inCoreWindow ? '' : ' — semaine tampon'}`;
  if (alert.message) return { title: alertTitle(alert, deal, data), detail: alert.message };
  return { title: alertTitle(alert, deal, data), detail };
}
function alertTitle(alert, deal, data) {
  if (alert.type === 'lowest-ever') {
    const since = deal ? deal.history.lowestSince || deal.history.firstSeen || data.trackingSince : data.trackingSince;
    return since ? `Plus bas prix depuis le ${fmtDay(since)}` : 'Plus bas prix';
  }
  if (alert.type === 'price-drop') return 'Baisse de prix';
  if (alert.type === 'new-under-budget') return 'Nouveau, dans le budget';
  if (alert.type === 'online-cross-source') {
    const src = alert.source || deal?.online?.[0]?.source;
    return src ? `Moins cher que sur ${sourceShort(src)}` : 'Moins cher qu’ailleurs';
  }
  if (alert.type === 'online-deal-site') return `Aubaine signalée par ${alert.source || 'un site d’aubaines'}`;
  return 'Alerte';
}

// ---------- prix par jour ----------
/** Prix minimum par jour et par aéroport : byDay du collecteur s'il existe, sinon calculé à partir des forfaits. */
export function dailyMins(data, party) {
  const given = data.byDay?.[party];
  if (given && given.length) return given.filter((e) => GATEWAYS.includes(e.gateway));
  const map = new Map();
  for (const d of data.deals) {
    if (d.party !== party || !GATEWAYS.includes(d.gateway)) continue;
    const k = `${d.departDate}|${d.gateway}`;
    const cur = map.get(k);
    if (!cur || d.priceTotal < cur.minPrice) map.set(k, { date: d.departDate, gateway: d.gateway, minPrice: d.priceTotal, dealId: d.id, hotelName: d.hotel.name, bookUrl: d.bookUrl });
  }
  return [...map.values()].sort((a, b) => (a.date === b.date ? (a.gateway < b.gateway ? -1 : 1) : a.date < b.date ? -1 : 1));
}

/** Le jour le moins cher (tous aéroports), éventuellement au-dessus d'un seuil. */
export function cheapestDay(points, above = -Infinity) {
  let best = null;
  for (const p of points) if (p.minPrice > above && (!best || p.minPrice < best.minPrice || (p.minPrice === best.minPrice && p.date < best.date))) best = p;
  return best;
}

/** Graduations « propres » (pas de 1, 2, 2,5 ou 5 × 10^n). */
export function niceTicks(min, max, target = 5) {
  if (!(Number.isFinite(min) && Number.isFinite(max))) return { min: 0, max: 1, step: 1, ticks: [0, 1] };
  if (max - min < 1e-9) { min -= 1; max += 1; }
  const raw = (max - min) / Math.max(1, target - 1);
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw) || 10 * p;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v * 1000) / 1000);
  return { min: lo, max: hi, step, ticks };
}

/**
 * Géométrie du graphique « prix par jour ».
 * points : [{date, gateway, minPrice}] ; refs : [{value}] (lignes de référence à inclure dans l'échelle).
 */
export function chartGeometry({ start, end, points, refs = [], width, height, pad }) {
  const days = dayRange(start, end);
  const n = Math.max(1, days.length - 1);
  const plotW = Math.max(10, width - pad.left - pad.right);
  const plotH = Math.max(10, height - pad.top - pad.bottom);
  const values = points.map((p) => p.minPrice).concat(refs.map((r) => r.value)).filter((v) => Number.isFinite(v));
  const lo = values.length ? Math.min(...values) : 0;
  const hi = values.length ? Math.max(...values) : 1;
  const span = Math.max(hi - lo, 200);
  const nt = niceTicks(lo - span * 0.06, hi + span * 0.06, plotH < 160 ? 4 : 5);
  const x = (date) => pad.left + (daysBetween(start, date) / n) * plotW;
  const y = (v) => pad.top + plotH - ((v - nt.min) / (nt.max - nt.min)) * plotH;
  const series = {};
  for (const gw of GATEWAYS) {
    const pts = points.filter((p) => p.gateway === gw && p.date >= start && p.date <= end)
      .sort((a, b) => (a.date < b.date ? -1 : 1))
      .map((p) => ({ ...p, x: x(p.date), y: y(p.minPrice) }));
    // Tracé : coupé si plus de 8 jours sans départ
    let d = '';
    pts.forEach((p, i) => {
      const gap = i > 0 ? daysBetween(pts[i - 1].date, p.date) : Infinity;
      d += `${gap > 8 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`;
    });
    series[gw] = { points: pts, path: d };
  }
  // Graduations de dates : le 1er et le 15 de chaque mois, sauf si trop serré
  const xTicks = days.filter((d) => d.endsWith('-01') || (plotW > 420 && d.endsWith('-15')))
    .map((d) => ({ date: d, x: x(d) }));
  return { days, plotW, plotH, x, y, yTicks: nt.ticks.map((v) => ({ value: v, y: y(v) })), yMin: nt.min, yMax: nt.max, xTicks, series, dayWidth: plotW / n };
}

/** Jour (avec données) le plus proche d'une abscisse. */
export function nearestDay(geom, px, datesWithData) {
  let best = null, bestDist = Infinity;
  for (const d of datesWithData) {
    const dist = Math.abs(geom.x(d) - px);
    if (dist < bestDist) { bestDist = dist; best = d; }
  }
  return best;
}

/** Mini-courbe : chemin SVG d'une série [[date, prix], ...]. */
export function sparkPath(series, w, h, padY = 2) {
  if (!Array.isArray(series) || series.length < 2) return null;
  const first = series[0][0], last = series[series.length - 1][0];
  const span = Math.max(1, daysBetween(first, last));
  const vals = series.map((p) => p[1]);
  const lo = Math.min(...vals), hi = Math.max(...vals);
  const range = hi - lo || 1;
  const pts = series.map(([d, v]) => [
    (daysBetween(first, d) / span) * (w - 4) + 2,
    hi === lo ? h / 2 : padY + (1 - (v - lo) / range) * (h - 2 * padY),
  ]);
  return { d: pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(''), last: pts[pts.length - 1], lo, hi, first: vals[0], current: vals[vals.length - 1] };
}

export function starsText(stars) {
  const s = num(stars);
  if (s == null) return '';
  const full = Math.floor(s);
  return '★'.repeat(Math.min(full, 5)) + (s - full >= 0.5 ? '½' : '');
}
