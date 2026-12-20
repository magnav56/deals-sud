// Deal-site signal: YUL Deals (www.yuldeals.com, Chris Myden), deals from Montréal.
//
// Not a price source: its posts are mostly flight deals ("Montreal to Cancun - $350 roundtrip")
// with the months when the price is available, and sometimes package deals. One request per run
// to its public Atom feed (5 newest posts). robots.txt allows generic crawlers with a 5 s
// crawl-delay (and explicitly allows on-demand retrieval agents); the bare-domain feed
// (yuldeals.com/atom) answers 403 and is never used.
// A post is kept only when it is specific enough for this trip: a sun destination in its title or
// tags (never Cuba) AND travel months that overlap the trip window (e.g. "July, August 2027").
// Kept posts become general alerts (no deal attached) on the day they are first seen.

import { ChallengeError, BudgetExceeded } from '../lib/http.mjs';
import { diffDays } from '../lib/dates.mjs';

export const id = 'yuldeals';
export const name = 'YUL Deals';
export const FEED = 'https://www.yuldeals.com/atom/1';

const unescape = s => String(s ?? '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&amp;/g, '&');
const text = html => unescape(unescape(html)).replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

/** Atom feed -> [{ id, title, url, published, categories, text }] (only http(s) links). */
export function parseAtom(xml) {
  const out = [];
  for (const m of String(xml).matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/g)) {
    const e = m[1];
    const tag = t => e.match(new RegExp(`<${t}\\b[^>]*>([\\s\\S]*?)</${t}>`))?.[1] ?? null;
    const link = e.match(/<link\b[^>]*rel="alternate"[^>]*href="([^"]+)"/)?.[1] ?? e.match(/<link\b[^>]*href="([^"]+)"/)?.[1] ?? null;
    const url = link && /^https?:\/\//.test(unescape(link)) ? unescape(link) : null;
    const title = text(tag('title'));
    if (!title || !url) continue;
    out.push({
      id: text(tag('id')) || url,
      title,
      url,
      published: (tag('published') || tag('updated') || '').trim().slice(0, 10) || null,
      categories: [...e.matchAll(/<category\b[^>]*term="([^"]*)"/g)].map(c => unescape(c[1]).toLowerCase()),
      text: text(tag('content') || tag('summary') || ''),
    });
  }
  return out;
}

// Sun destinations (beach places, not whole countries that also have big inland cities). French
// label shown to the user. Cuba is checked separately and always excluded.
const PLACES = [
  [/canc[uú]n|riviera maya|playa del carmen|tulum|puerto morelos|costa mujeres|isla mujeres/i, 'Cancún / Riviera Maya'],
  [/cozumel/i, 'Cozumel'], [/puerto vallarta|riviera nayarit/i, 'Puerto Vallarta'], [/los cabos|cabo san lucas|san jos[eé] del cabo/i, 'Los Cabos'],
  [/huatulco/i, 'Huatulco'], [/ixtapa|zihuatanejo/i, 'Ixtapa'], [/mazatl[aá]n/i, 'Mazatlán'], [/manzanillo/i, 'Manzanillo'], [/acapulco/i, 'Acapulco'],
  [/punta cana|b[aá]varo/i, 'Punta Cana'], [/puerto plata/i, 'Puerto Plata'], [/saman[aá]/i, 'Samaná'], [/la romana/i, 'La Romana'], [/juan dolio|santo domingo/i, 'Saint-Domingue'],
  [/dominican republic|r[ée]publique dominicaine/i, 'République dominicaine'],
  [/montego bay|negril|ocho rios|jamaica|jama[iï]que/i, 'Jamaïque'], [/nassau|bahamas/i, 'Bahamas'], [/aruba/i, 'Aruba'], [/cura[cç]ao/i, 'Curaçao'],
  [/st\.? lucia|saint lucia|sainte-lucie/i, 'Sainte-Lucie'], [/antigua/i, 'Antigua'], [/barbados|barbade/i, 'Barbade'], [/grenada|grenade/i, 'Grenade'],
  [/st\.? maarten|sint maarten|saint-martin/i, 'Saint-Martin'], [/turks|caicos|providenciales/i, 'Îles Turques-et-Caïques'], [/cayman|ca[iï]mans/i, 'Îles Caïmans'],
  [/costa rica/i, 'Costa Rica'], [/roat[aá]n/i, 'Roatán'], [/belize/i, 'Belize'], [/panama|panam[aá]/i, 'Panama'], [/cartagena|carthag[eè]ne|san andr[eé]s/i, 'Colombie (côte)'],
  [/martinique/i, 'Martinique'], [/guadeloupe/i, 'Guadeloupe'],
];
const CUBA = /\bcuba\b|havana|la havane|varadero|cayo |cayo-|holgu[ií]n|santa clara|cayo coco|cayo santa maria/i;
const PACKAGE = /all[- ]inclusive|tout[- ]inclus|package|forfait|hotel|resort/i;

const MONTHS = [
  ['january', 'janvier'], ['february', 'février|fevrier'], ['march', 'mars'], ['april', 'avril'], ['may', 'mai'], ['june', 'juin'],
  ['july', 'juillet'], ['august', 'août|aout'], ['september', 'septembre'], ['october', 'octobre'], ['november', 'novembre'], ['december', 'décembre|decembre'],
];
// (?<!\p{L}) / (?!\p{L}) instead of \b: \b does not see accented letters (« été », « août »)
const MONTH_RE = new RegExp(`(?<!\\p{L})(?:(${MONTHS.flat().join('|')})|(20\\d\\d)|(summer|été|ete)\\s+(20\\d\\d))(?![\\p{L}\\d])`, 'giu');
const monthIndex = w => MONTHS.findIndex(names => names.join('|').split('|').includes(w.toLowerCase()));
const FR_MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

/**
 * Travel months mentioned in a text, as "YYYY-MM". A month gets the first year written after it
 * ("September, October 2026 January, May 2027"); "June to August 2027" and "summer 2027" expand.
 */
export function travelMonths(s) {
  const toks = [];
  for (const m of String(s).matchAll(MONTH_RE)) {
    if (m[1]) toks.push({ t: 'm', m: monthIndex(m[1]), at: m.index, end: m.index + m[0].length });
    else if (m[2]) toks.push({ t: 'y', y: Number(m[2]), at: m.index, end: m.index + m[0].length });
    else toks.push({ t: 's', y: Number(m[4]) });
  }
  const out = new Set();
  let pending = []; // months waiting for their year
  for (let i = 0; i < toks.length; i++) {
    const k = toks[i];
    if (k.t === 's') { for (const mm of [5, 6, 7]) out.add(`${k.y}-${String(mm + 1).padStart(2, '0')}`); continue; }
    if (k.t === 'm') {
      // a range "June to August": remember it so the months between are added too
      const prev = pending[pending.length - 1];
      const between = prev ? String(s).slice(prev.end, k.at) : '';
      if (prev && /^\s*(?:to|until|through|thru|-|–|à|au|jusqu.?(?:en|à|au))\s*$/i.test(between)) {
        for (let mm = prev.m + 1; mm < k.m; mm++) pending.push({ m: mm, end: k.at });
      }
      pending.push(k);
      continue;
    }
    for (const p of pending) out.add(`${k.y}-${String(p.m + 1).padStart(2, '0')}`);
    pending = [];
  }
  return [...out].sort();
}

/** Months (YYYY-MM) covered by the trip window, buffer weeks included. */
function windowMonths(cfg) {
  const out = [];
  for (let d = cfg.window.bufferStart.slice(0, 7); d <= cfg.window.bufferEnd.slice(0, 7);) {
    out.push(d);
    const [y, m] = d.split('-').map(Number);
    d = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  }
  return out;
}

/**
 * A post kept for the trip, or null: sun destination in the title or tags (no Cuba), travel months
 * that overlap the trip window, published within maxAgeDays.
 */
export function matchPost(post, { cfg, day }) {
  const where = `${post.title} | ${post.categories.join(' | ')}`;
  const places = [...new Set(PLACES.filter(([re]) => re.test(where)).map(([, label]) => label))];
  if (!places.length) return null;
  // a Cuba post is dropped unless its title also names a sun destination outside Cuba
  if (CUBA.test(post.title) && !PLACES.some(([re]) => re.test(post.title))) return null;
  const months = travelMonths(`${post.title} ${post.text}`);
  const win = windowMonths(cfg);
  const inWindow = months.filter(m => win.includes(m));
  if (!inWindow.length) return null;
  if (post.published && day && diffDays(day, post.published) > (cfg.signals?.yuldeals?.maxAgeDays ?? 30)) return null;
  const pkg = PACKAGE.test(post.title);
  const when = inWindow.map(m => FR_MONTHS[Number(m.slice(5)) - 1]);
  const year = inWindow[0].slice(0, 4);
  const whenText = `${when.length > 1 ? `${when.slice(0, -1).join(', ')} et ${when[when.length - 1]}` : when[0]} ${year}`;
  return {
    sourceId: id, source: name, id: post.id, url: post.url, title: post.title, published: post.published, places, months: inWindow, kind: pkg ? 'package' : 'flight',
    message: `${name} signale : « ${post.title} » (${places.join(', ')}, voyages possibles en ${whenText}).${pkg ? '' : ' Vol seulement : l’hôtel et le tout inclus ne sont pas compris.'}`,
  };
}

/**
 * Reads the feed and returns the posts currently kept (this run's matches + earlier ones still
 * young enough, from state.posts). Never throws on a feed problem: the stored posts are used.
 */
export async function collect({ http, cfg, state, log, day }) {
  const scfg = cfg.signals?.yuldeals ?? {};
  http.setHostInterval(new URL(FEED).host, scfg.intervalMs ?? 5000);
  state.posts ??= {};
  const stats = { entries: 0, matched: 0, error: null };
  try {
    const xml = (await http.request(FEED, { accept: 'application/atom+xml, application/xml;q=0.9, */*;q=0.5' })).body;
    const posts = parseAtom(xml);
    stats.entries = posts.length;
    for (const p of posts) {
      const m = matchPost(p, { cfg, day });
      if (!m) continue;
      stats.matched++;
      state.posts[m.id] = { ...m, firstSeen: state.posts[m.id]?.firstSeen ?? day };
    }
  } catch (e) {
    stats.error = `${e instanceof ChallengeError ? 'bloqué' : e instanceof BudgetExceeded ? 'budget' : 'erreur'}: ${e.message}`.slice(0, 200);
    log(`  ${id}: ${stats.error} (posts already known are kept)`);
  }
  for (const [k, p] of Object.entries(state.posts)) if (diffDays(day, p.published ?? p.firstSeen) > (scfg.maxAgeDays ?? 30)) delete state.posts[k];
  return { posts: Object.values(state.posts), stats };
}
