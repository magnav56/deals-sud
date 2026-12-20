// Validates the output file against the contract the static site is built on.
// Returns a list of problems (empty = valid). No dependencies.

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isStr = x => typeof x === 'string';
const orNull = f => x => x === null || f(x);
const isUrl = x => isStr(x) && /^https:\/\/\S+$/.test(x);
const isWebUrl = x => isStr(x) && /^https?:\/\/\S+$/.test(x);
const ONLINE_KINDS = ['cross-source'];
const ALERT_TYPES = ['lowest-ever', 'price-drop', 'new-under-budget', 'online-cross-source', 'online-deal-site'];

export function validateOutput(o) {
  const errs = [];
  const check = (cond, path, msg) => { if (!cond) errs.push(`${path}: ${msg}`); };
  check(o && typeof o === 'object', '$', 'not an object');
  if (!o || typeof o !== 'object') return errs;
  check(ISO.test(o.generatedAt), 'generatedAt', 'ISO UTC expected');
  check(DATE.test(o.trackingSince), 'trackingSince', 'YYYY-MM-DD expected');
  for (const k of ['coreStart', 'coreEnd', 'bufferStart', 'bufferEnd']) check(DATE.test(o.window?.[k]), `window.${k}`, 'date expected');
  check(o.family?.adults === 2 && Array.isArray(o.family?.childAges) && isNum(o.family?.budget) && isNum(o.family?.maxShown), 'family', 'bad shape');
  check(Array.isArray(o.sources), 'sources', 'array expected');
  for (const [i, s] of (o.sources ?? []).entries()) {
    const p = `sources[${i}]`;
    check(isStr(s.id) && isStr(s.name) && typeof s.ok === 'boolean', p, 'id/name/ok');
    check(s.fetchedAt === null || ISO.test(s.fetchedAt), `${p}.fetchedAt`, 'ISO or null');
    check(Number.isInteger(s.count), `${p}.count`, 'integer');
    check(s.error === null || isStr(s.error), `${p}.error`, 'string or null');
  }
  check(Array.isArray(o.deals), 'deals', 'array expected');
  const ids = new Set();
  for (const [i, d] of (o.deals ?? []).entries()) {
    const p = `deals[${i}]`;
    check(isStr(d.id) && /^[A-Za-z0-9_.~-]+$/.test(d.id), `${p}.id`, 'URL-safe string');
    check(!ids.has(d.id), `${p}.id`, 'duplicate'); ids.add(d.id);
    check(d.party === 'family4' || d.party === 'adults2', `${p}.party`, 'family4|adults2');
    const h = d.hotel ?? {};
    check(isStr(h.name) && h.name.length > 0, `${p}.hotel.name`, 'string');
    check(isNum(h.stars) && h.stars >= 4, `${p}.hotel.stars`, '>= 4');
    check(orNull(isNum)(h.rating), `${p}.hotel.rating`, 'number|null');
    check(orNull(Number.isInteger)(h.reviewCount), `${p}.hotel.reviewCount`, 'integer|null');
    check(isStr(h.destination) && isStr(h.country), `${p}.hotel.destination/country`, 'strings');
    check(h.country !== 'Cuba', `${p}.hotel.country`, 'Cuba is excluded');
    check(orNull(isUrl)(h.image), `${p}.hotel.image`, 'url|null');
    check(d.gateway === 'YUL' || d.gateway === 'YQB', `${p}.gateway`, 'YUL|YQB');
    check(DATE.test(d.departDate) && d.departDate >= o.window.bufferStart && d.departDate <= o.window.bufferEnd, `${p}.departDate`, 'date in window');
    check(Number.isInteger(d.nights), `${p}.nights`, 'integer');
    check(isStr(d.operator) && isStr(d.source), `${p}.operator/source`, 'strings');
    check(isNum(d.priceTotal) && d.priceTotal > 0 && isNum(d.pricePerPerson), `${p}.price`, 'numbers');
    if (d.party === 'family4') check(d.priceTotal <= o.family.maxShown, `${p}.priceTotal`, '<= maxShown for family4');
    check(isUrl(d.bookUrl), `${p}.bookUrl`, 'https url');
    check(orNull(isUrl)(d.hotelUrl), `${p}.hotelUrl`, 'url|null');
    check(typeof d.inCoreWindow === 'boolean', `${p}.inCoreWindow`, 'boolean');
    const hi = d.history ?? {};
    check(DATE.test(hi.firstSeen), `${p}.history.firstSeen`, 'date');
    check(orNull(isNum)(hi.previousPrice), `${p}.history.previousPrice`, 'number|null');
    check(isNum(hi.lowestEver?.price) && DATE.test(hi.lowestEver?.date), `${p}.history.lowestEver`, '{price,date}');
    check(hi.lowestSince === null || DATE.test(hi.lowestSince), `${p}.history.lowestSince`, 'date|null');
    check(Array.isArray(hi.series) && hi.series.length > 0 && hi.series.every(x => Array.isArray(x) && DATE.test(x[0]) && isNum(x[1])), `${p}.history.series`, '[[date, price], ...]');
    check(Array.isArray(d.flags) && d.flags.every(f => ['lowest-ever', 'price-drop', 'new', 'under-budget'].includes(f)), `${p}.flags`, 'known flags');
    check(isNum(d.score) && d.score >= 0 && d.score <= 100, `${p}.score`, '0..100');
    // optional online evidence (additive field)
    check(d.online === undefined || Array.isArray(d.online), `${p}.online`, 'array when present');
    for (const [j, e] of (Array.isArray(d.online) ? d.online : []).entries()) {
      const q = `${p}.online[${j}]`;
      check(ONLINE_KINDS.includes(e?.kind), `${q}.kind`, 'known kind');
      check(isStr(e?.source) && e.source.length > 0, `${q}.source`, 'string');
      check(orNull(isNum)(e?.referencePrice ?? null) && orNull(isNum)(e?.savings ?? null) && orNull(isNum)(e?.pct ?? null), q, 'referencePrice/savings/pct numbers or null');
      if (e?.kind === 'cross-source') check(isNum(e.referencePrice) && e.referencePrice > d.priceTotal && Math.abs(e.referencePrice - d.priceTotal - e.savings) < 0.02 && e.pct > 0 && e.pct < 1, q, 'cross-source: referencePrice > priceTotal, savings = difference, 0 < pct < 1');
      check(e?.url == null || isWebUrl(e.url), `${q}.url`, 'http(s) url or null');
      check(e?.seenAt == null || DATE.test(e.seenAt), `${q}.seenAt`, 'date or null');
    }
  }
  for (const party of ['family4', 'adults2']) {
    const arr = o.byDay?.[party];
    check(Array.isArray(arr), `byDay.${party}`, 'array expected');
    for (const [i, b] of (arr ?? []).entries()) {
      const p = `byDay.${party}[${i}]`;
      check(DATE.test(b.date) && (b.gateway === 'YUL' || b.gateway === 'YQB') && isNum(b.minPrice), p, 'date/gateway/minPrice');
      check(b.dealId === null || ids.has(b.dealId), `${p}.dealId`, 'null or an id present in deals');
      check(isStr(b.hotelName) && isUrl(b.bookUrl), `${p}.hotelName/bookUrl`, 'strings');
    }
  }
  check(Array.isArray(o.alerts), 'alerts', 'array expected');
  for (const [i, a] of (o.alerts ?? []).entries()) {
    const p = `alerts[${i}]`;
    check(ALERT_TYPES.includes(a.type), `${p}.type`, 'known type');
    // only a deal-site post may have no deal
    check((isStr(a.dealId) || (a.dealId === null && a.type === 'online-deal-site')) && DATE.test(a.date) && isStr(a.message), p, 'dealId/date/message');
    check(a.url === undefined || isWebUrl(a.url), `${p}.url`, 'http(s) url when present');
    check(a.source === undefined || isStr(a.source), `${p}.source`, 'string when present');
  }
  return errs;
}
