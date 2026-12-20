#!/usr/bin/env node
// Entry point. Usage:
//   node collector/run.mjs [--out path] [--max-requests N] [--only sourceId] [--data-dir path] [--today YYYY-MM-DD]
// Fetches prices from every enabled source (sequentially, within the request budget), updates the
// history in data/, and writes the JSON file read by the static site (atomically).
// Exit code 0 when at least one source succeeded, 1 otherwise, 2 when the output failed validation.

import { resolve, dirname, join, isAbsolute, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as cfg } from './config.mjs';
import { HttpClient } from './lib/http.mjs';
import { todayLocal, addDays } from './lib/dates.mjs';
import { readJson, writeJsonAtomic } from './lib/store.mjs';
import { ingest, pruneAll, buildDeals, buildByDay, buildOutput, migrateStores, forgetDeals } from './lib/pipeline.mjs';
import { parseKey, summarize } from './lib/history.mjs';
import { validateOutput } from './lib/validate.mjs';
import { sources as allSources, byId as adapters } from './sources/index.mjs';
import { signals as allSignals } from './signals/index.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MAX_OUTPUT_BYTES = 1.5 * 1024 * 1024;

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = () => { if (i + 1 >= argv.length) throw new Error(`missing value for ${k}`); return argv[++i]; };
    if (k === '--out') a.out = v();
    else if (k === '--max-requests') a.maxRequests = Number(v());
    else if (k === '--only') a.only = v().split(',');
    else if (k === '--data-dir') a.dataDir = v();
    else if (k === '--today') a.today = v();
    else if (k === '--quiet') a.quiet = true;
    else if (k === '--help' || k === '-h') a.help = true;
    else throw new Error(`unknown argument ${k}`);
  }
  return a;
}
const abs = p => (isAbsolute(p) ? p : resolve(ROOT, p));

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('node collector/run.mjs [--out path] [--max-requests N] [--only sourceId[,id]] [--data-dir path] [--today YYYY-MM-DD]');
    return 0;
  }
  const t0 = Date.now();
  const log = (...m) => { if (!args.quiet) console.error(`[${new Date().toISOString().slice(11, 19)}]`, ...m); };
  const outPath = abs(args.out ?? cfg.paths.out);
  const dataDir = abs(args.dataDir ?? cfg.paths.dataDir);
  const files = { history: join(dataDir, 'history.json'), catalog: join(dataDir, 'catalog.json'), state: join(dataDir, 'state.json'), lastRun: join(dataDir, 'last-run.json') };
  const day = args.today ?? todayLocal();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`bad --today ${day}`);

  const history = readJson(files.history, { version: 1, trackingSince: null, runs: 0, deals: {}, alerts: [] });
  const catalog = readJson(files.catalog, {});
  const state = readJson(files.state, { runCount: 0, sources: {}, market: {}, lastStatus: {} });
  history.deals ??= {}; history.alerts ??= [];
  state.sources ??= {}; state.market ??= {}; state.lastStatus ??= {};
  for (const m of migrateStores({ history, market: state.market, sourceState: state.sources })) log(`migration ${m}`);
  const trackingSince = history.trackingSince ?? day;
  const maxRequests = Number.isFinite(args.maxRequests) && args.maxRequests > 0 ? args.maxRequests : cfg.http.maxRequests;
  log(`collector start: day ${day}, tracking since ${trackingSince}, run #${state.runCount + 1}, budget ${maxRequests} requests`);

  const http = new HttpClient({ ...cfg.http, maxRequests, log: m => log('   ', m) });

  // Published family deals, so the live-search source can refresh them first.
  const minSeen = addDays(day, -(cfg.publish.maxAgeDays - 1));
  const publishedFamily = [];
  for (const [k, e] of Object.entries(history.deals)) {
    const p = parseKey(k);
    if (!p || p.party !== 'family4' || (e.l ?? e.f) < minSeen || p.departDate < day) continue;
    const s = summarize(e);
    if (s.current > cfg.family.maxShown) continue;
    publishedFamily.push({ ...p, price: s.current, lastSeen: e.l, group: catalog[`${p.source}:${p.hotelId}`]?.ext?.ap ?? null });
  }
  // Last day each family deal key was priced (any source): the cross-checks skip what is fresh.
  const familySeen = {};
  for (const [k, e] of Object.entries(history.deals)) if (k.startsWith('family4_')) familySeen[k] = e.l ?? e.f;

  const selected = allSources.filter(s => cfg.sources[s.id]?.enabled !== false && (!args.only || args.only.includes(s.id)));
  const selectedSignals = allSignals.filter(s => cfg.signals?.[s.id]?.enabled !== false && (!args.only || args.only.includes(s.id)));
  if (args.only && !selected.length && !selectedSignals.length) throw new Error(`no source matches --only ${args.only.join(',')}`);
  const status = {};
  const runStats = {};
  let okCount = 0;
  for (const src of selected) {
    const share = Math.min(cfg.sources[src.id]?.maxRequests ?? http.remaining, http.remaining);
    const runDeadline = t0 + (cfg.http.maxRunMinutes ?? 25) * 60_000 - 60_000; // keep a minute for writing
    const deadline = Math.min(runDeadline, Date.now() + (cfg.sources[src.id]?.maxMinutes ?? 60) * 60_000);
    const sub = http.limited(share, deadline);
    const s0 = Date.now(), u0 = http.used;
    log(`source ${src.id}: up to ${share} requests`);
    let res, error = null;
    try {
      res = await src.collect({ http: sub, cfg, state: (state.sources[src.id] ??= {}), log: m => log(' ', m), day, runCount: state.runCount, hints: { publishedFamily, familySeen }, catalog, deadline });
    } catch (e) {
      error = `${e.name === 'ChallengeError' ? 'bloqué (protection anti-robot)' : 'erreur'}: ${e.message}`.slice(0, 300);
      res = { offers: e.partialOffers || [], gone: e.gone || [], stats: e.stats || {} };
      log(`  source ${src.id} FAILED: ${e.message}`);
    }
    // deals the source found no longer bookable (Red Tag verification) leave the list now
    const forgotten = forgetDeals({ history, market: state.market, keys: res.gone || [] });
    if (forgotten) log(`  ${forgotten} deal(s) no longer bookable removed`);
    const r = ingest({ offers: res.offers, history, catalog, market: state.market, day, cfg });
    for (const u of r.unknown) log(`  unknown country excluded: ${u}`);
    const parties = {};
    for (const o of r.kept) parties[`${o.party}/${o.gateway}`] = (parties[`${o.party}/${o.gateway}`] ?? 0) + 1;
    runStats[src.id] = { requests: http.used - u0, seconds: Math.round((Date.now() - s0) / 1000), raw: res.offers.length, kept: r.kept.length, tracked: r.observed.size, rejected: r.rejected, keptBy: parties, ...res.stats };
    log(`  ${src.id}: ${res.offers.length} offers, ${r.kept.length} qualifying (${JSON.stringify(parties)}), rejected ${JSON.stringify(r.rejected)}, ${http.used - u0} requests, ${runStats[src.id].seconds}s`);
    status[src.id] = { id: src.id, name: src.name, ok: !error, fetchedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), count: r.kept.length, error };
    if (!error) okCount++;
  }

  // Deal-curation sites (general alerts only, never prices). A failure only means no new post.
  state.signals ??= {};
  const sitePosts = [];
  for (const sig of selectedSignals) {
    const runDeadline = t0 + (cfg.http.maxRunMinutes ?? 25) * 60_000 - 60_000;
    const sub = http.limited(Math.min(cfg.signals[sig.id].maxRequests ?? 2, http.remaining), runDeadline);
    const u0 = http.used;
    try {
      const r = await sig.collect({ http: sub, cfg, state: (state.signals[sig.id] ??= {}), log: m => log(' ', m), day });
      sitePosts.push(...r.posts);
      runStats[sig.id] = { requests: http.used - u0, ...r.stats, kept: r.posts.length };
      log(`signal ${sig.id}: ${r.stats.entries} posts read, ${r.stats.matched} for the trip, ${r.posts.length} kept`);
    } catch (e) {
      runStats[sig.id] = { requests: http.used - u0, error: String(e.message).slice(0, 200) };
      log(`signal ${sig.id} FAILED: ${e.message}`);
    }
  }
  // without --only, a signal not run this time still contributes its stored posts
  for (const sig of allSignals) if (!selectedSignals.includes(sig) && state.signals[sig.id]?.posts) sitePosts.push(...Object.values(state.signals[sig.id].posts));

  pruneAll({ history, catalog, market: state.market, day, cfg });
  const { family, adults2 } = buildDeals({ history, catalog, day, trackingSince, cfg, adapters, sitePosts });
  const publishedIds = new Set([...family, ...adults2].map(d => d.id));
  const byDay = buildByDay({ market: state.market, catalog, publishedIds, day, cfg, adapters });
  for (const s of allSources) if (!status[s.id] && state.lastStatus[s.id]) status[s.id] = state.lastStatus[s.id];
  const sourcesStatus = allSources.filter(s => status[s.id]).map(s => status[s.id]);

  let adultsList = adults2;
  let output, text;
  for (;;) {
    const ids = new Set([...family, ...adultsList].map(d => d.id));
    const bd = { family4: byDay.family4.map(b => ({ ...b, dealId: b.dealId && ids.has(b.dealId) ? b.dealId : null })), adults2: byDay.adults2.map(b => ({ ...b, dealId: b.dealId && ids.has(b.dealId) ? b.dealId : null })) };
    output = buildOutput({ now: new Date(), trackingSince, cfg, sourcesStatus, family, adults2: adultsList, byDay: bd, alerts: history.alerts });
    text = JSON.stringify(output);
    if (Buffer.byteLength(text) <= MAX_OUTPUT_BYTES || adultsList.length <= 50) break;
    adultsList = adultsList.slice(0, adultsList.length - 50);
  }
  const problems = validateOutput(output);
  if (problems.length) {
    console.error(`OUTPUT INVALID, not written (${problems.length} problems):\n  ${problems.slice(0, 20).join('\n  ')}`);
    return 2;
  }

  history.trackingSince = trackingSince;
  history.runs = (history.runs ?? 0) + 1;
  history.lastRun = new Date().toISOString();
  state.runCount = (state.runCount ?? 0) + 1;
  for (const s of Object.values(status)) state.lastStatus[s.id] = s;
  writeJsonAtomic(files.history, history);
  writeJsonAtomic(files.catalog, catalog);
  writeJsonAtomic(files.state, state);
  const bytes = writeJsonAtomic(outPath, output);

  const famUnder = family.filter(d => d.priceTotal <= cfg.family.budget).length;
  const summary = {
    day, finishedAt: new Date().toISOString(), seconds: Math.round((Date.now() - t0) / 1000), requests: http.used, requestsByHost: http.byHost,
    sources: runStats, out: basename(outPath), outBytes: bytes,
    deals: {
      family4: family.length, family4UnderBudget: famUnder, adults2: adultsList.length,
      byGateway: Object.fromEntries(['family4', 'adults2'].flatMap(p => cfg.gateways.map(g => [`${p}/${g}`, [...family, ...adultsList].filter(d => d.party === p && d.gateway === g).length]))),
    },
    byDayDays: { family4: output.byDay.family4.length, adults2: output.byDay.adults2.length },
    alertsToday: output.alerts.filter(a => a.date === day).length,
    alertsTodayByType: output.alerts.filter(a => a.date === day).reduce((m, a) => ({ ...m, [a.type]: (m[a.type] ?? 0) + 1 }), {}),
    onlineEvidence: [...family, ...adultsList].reduce((m, d) => { for (const e of d.online ?? []) m[`${d.party}/${e.kind}`] = (m[`${d.party}/${e.kind}`] ?? 0) + 1; return m; }, {}),
    dealsWithOnlineEvidence: { family4: family.filter(d => d.online?.length).length, adults2: adultsList.filter(d => d.online?.length).length },
    historyKeys: Object.keys(history.deals).length,
  };
  writeJsonAtomic(files.lastRun, summary, { pretty: true });
  log(`done in ${summary.seconds}s, ${http.used} requests; family4 ${family.length} (<= budget: ${famUnder}), adults2 ${adultsList.length}; ${summary.alertsToday} alerts today; wrote ${outPath} (${Math.round(bytes / 1024)} KB)`);
  if (!args.quiet) console.log(JSON.stringify(summary.deals));
  return okCount > 0 ? 0 : 1;
}

main().then(code => { process.exitCode = code; }, e => { console.error('FATAL', e?.stack || e); process.exitCode = 1; });
