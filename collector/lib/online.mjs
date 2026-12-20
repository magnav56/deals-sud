// Online evidence: what is published online about whether a price is low, beyond our own history.
// Pure functions (no I/O). See research/online-signals.md for what was evaluated and why only
// these two signals are used.
//
//  deal.online = [{ kind, source, sourceId, referencePrice, savings, pct, url, seenAt }]
//    kind 'cross-source': the same hotel + gateway + day + nights + party priced by another source,
//    dearer than the listed price. referencePrice = that other price (a real published price: Air
//    Canada Vacations live search, Red Tag after its price verification, Sunwing feed), savings =
//    referencePrice - priceTotal, pct = savings / referencePrice, url = where a human sees it.
//
// Alerts (history.alerts, same fields as the local ones + url/source):
//    online-cross-source  a listed deal is notably cheaper than the same package elsewhere
//    online-deal-site     a deal-curation site posted a sun deal for the trip window (dealId null)
// To fire once per fact and stay idempotent within a day, the facts already alerted are kept in
// history.onlineFacts[key] = { d: day of the last alert, l: last day the fact was true, s: savings }.
import { diffDays } from './dates.mjs';
import { money, describeDeal, frDate } from './history.mjs';

export const ONLINE_ALERT_TYPES = ['online-cross-source', 'online-deal-site'];
export const EVIDENCE_KINDS = ['cross-source'];

const round2 = n => Math.round(n * 100) / 100;

/**
 * Attaches cross-source evidence to the candidates (deal.online). A candidate gets an entry for
 * every other source that priced the same package higher, both prices fresh. Returns the number of
 * candidates that got evidence.
 */
export function attachCrossSource(candidates, { day, cfg, sourceNames = {} }) {
  const oc = cfg.online.crossSource;
  const groups = new Map();
  for (const d of candidates) {
    const k = `${d.party}|${d.cluster ?? d.id}|${d.gateway}|${d.departDate}|${d.nights}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(d);
  }
  let n = 0;
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    for (const d of list) {
      const ev = [];
      for (const o of list) {
        if (o === d || o.source === d.source || !(o.priceTotal > d.priceTotal)) continue;
        const seen = o.history.lastSeen ?? o.history.firstSeen;
        if (diffDays(day, seen) > oc.maxAgeDays - 1) continue;
        if (Math.abs(diffDays(d.history.lastSeen ?? d.history.firstSeen, seen)) > oc.maxGapDays) continue;
        const savings = round2(o.priceTotal - d.priceTotal);
        if (savings < oc.minEvidence) continue;
        const name = sourceNames[o.source] ?? o.source;
        ev.push({
          kind: 'cross-source',
          source: o.operator && o.operator !== name ? `${name} (${o.operator})` : name,
          sourceId: o.source,
          referencePrice: o.priceTotal,
          savings,
          pct: Math.round((savings / o.priceTotal) * 1000) / 1000,
          url: o.bookUrl ?? null,
          seenAt: seen,
        });
      }
      if (!ev.length) continue;
      ev.sort((a, b) => b.savings - a.savings || (a.source < b.source ? -1 : 1));
      d.online = [...(d.online ?? []), ...ev];
      n++;
    }
  }
  return n;
}

/** Score nudge from online evidence: +scoreBonusPerPct per % cheaper than elsewhere, capped. */
export function onlineScoreBonus(d, cfg) {
  const best = (d.online ?? []).filter(e => e.kind === 'cross-source').reduce((m, e) => Math.max(m, e.pct ?? 0), 0);
  return Math.min(cfg.online.scoreBonusMax, Math.round(best * 100 * cfg.online.scoreBonusPerPct * 10) / 10);
}

/** The cross-source evidence that is worth an alert (largest gap), or null. */
export function notableCrossSource(d, cfg) {
  const oc = cfg.online.crossSource;
  const e = (d.online ?? []).find(x => x.kind === 'cross-source');
  return e && e.savings >= oc.alertMinAbs && e.pct >= oc.alertMinPct ? e : null;
}

/**
 * Decides whether a fact alerts today. Fires the first day it is true, again the same day (re-runs
 * regenerate the same alert), and on a later day only when `grew(previous)` says it changed enough.
 * Updates facts[key]. Returns true when an alert must be emitted today.
 */
function fire(facts, key, { day, s, grew = () => false }) {
  const f = facts[key];
  if (!f || f.d === day || grew(f)) {
    facts[key] = { d: day, l: day, s };
    return true;
  }
  f.l = day;
  return false;
}

/**
 * Online alerts of the day for the published deals and the matched deal-site posts.
 * facts = history.onlineFacts (mutated). On the very first run day nothing alerts (the facts are
 * recorded, as the local alerts do).
 */
export function onlineAlerts({ deals, sitePosts = [], facts, day, trackingSince, cfg }) {
  const out = [];
  const first = day === trackingSince;
  for (const d of deals) {
    const e = notableCrossSource(d, cfg);
    if (!e) continue;
    const key = `cross|${d.id}`;
    const yes = fire(facts, key, { day, s: e.savings, grew: f => e.savings >= (f.s ?? 0) + cfg.online.crossSource.refireAbs });
    if (!yes || first) continue;
    const { what } = describeDeal(d);
    const who = d.party === 'family4' ? 'la famille' : '2 adultes';
    const pct = Math.round(e.pct * 100);
    // Red Tag prices are only ever stored after its own price verification
    const when = e.seenAt ? `${e.sourceId === 'redtag' ? 'prix vérifié' : 'prix vu'} le ${frDate(e.seenAt)}` : '';
    // "Red Tag (Vacances Transat, prix vérifié le 19 décembre)" / "Vacances Air Canada (prix vu le 19 décembre)"
    const where = !when ? e.source : /\)$/.test(e.source) ? e.source.replace(/\)$/, `, ${when})`) : `${e.source} (${when})`;
    out.push({
      type: 'online-cross-source', dealId: d.id, date: day,
      message: `${what} : ${money(d.priceTotal)} pour ${who}, contre ${money(e.referencePrice)} sur ${where}, soit −${money(e.savings)} (−${pct} %).`,
      source: e.source, url: e.url ?? undefined,
    });
  }
  for (const p of sitePosts) {
    const key = `site|${p.sourceId}|${p.id}`;
    const yes = fire(facts, key, { day, s: null });
    if (!yes || first) continue;
    out.push({ type: 'online-deal-site', dealId: null, date: day, message: p.message, source: p.source, url: p.url });
  }
  // forget facts that have not been true for keepDays (their alerts are gone too)
  for (const [k, f] of Object.entries(facts)) if (diffDays(day, f.l) >= cfg.alerts.keepDays) delete facts[k];
  return out;
}
