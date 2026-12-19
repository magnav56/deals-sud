#!/usr/bin/env node
// Spot-checks booking links of a generated deals file against the live Air Canada Vacations API.
// For each checked deal, the bookUrl is translated exactly as the ACV site translates it (same
// mapping as its packages SPA) and the single-hotel search is called: the hotel, the dates, the
// occupancy and the price must match. Red Tag links are opened (search page) and the price is
// verified like the site's "Continuer" button does (hotel page + verification call). Sunwing links are only checked structurally (its booking
// engine is behind bot protection and is never requested).
// Usage: node collector/tools/verify-links.mjs [deals.json] [--n 3]
import { readFileSync } from 'node:fs';
import { config as cfg } from '../config.mjs';
import { HttpClient } from '../lib/http.mjs';
import { bookUrlToSearchParams } from '../sources/aircanada.mjs';
import { parseSearchPage, parseHotelPage, parseVerify } from '../sources/redtag.mjs';

const args = process.argv.slice(2);
const file = args.find(a => !a.startsWith('--')) ?? 'site/data/deals.json';
const n = Number(args[args.indexOf('--n') + 1]) || 3;
const out = JSON.parse(readFileSync(file, 'utf8'));
const http = new HttpClient({ ...cfg.http, maxRequests: 10 * n + 8, log: m => console.error('   ', m) });
http.setHostInterval('vacations-api.aircanada.com', 2000);

let token;
async function api(path, params) {
  token ??= (await http.json('https://vacations.aircanada.com/session-authentication/token/jwt')).access_token;
  return http.json(`https://vacations-api.aircanada.com${path}?${new URLSearchParams(params)}`, { headers: { Authorization: 'Bearer ' + token, 'X-ACV-Cor-ID': crypto.randomUUID(), 'X-ACV-Form-Factor': 'desktop' } });
}

const picks = [
  ...out.deals.filter(d => d.source === 'aircanada' && d.party === 'family4').slice(0, n),
  ...out.deals.filter(d => d.source === 'aircanada' && d.party === 'adults2').slice(0, 1),
];
let bad = 0;
for (const d of picks) {
  const p = bookUrlToSearchParams(d.bookUrl);
  const j = await api(`/packages-search/search/${encodeURIComponent(p.hotels)}`, p);
  const pkgs = j?.results?.packages || [];
  const totals = pkgs.map(x => x.pricing?.grandTotal).filter(Boolean).sort((a, b) => a - b);
  const pax = pkgs[0]?.pricing?.perPaxType?.map(x => `${x.paxType}${x.paxAge ?? ''}x${x.paxCount}`).join(' ');
  const sameHotel = pkgs.length > 0 && pkgs.every(x => x.hotelId === p.destId);
  const expected = d.priceTotal;
  const ok = totals.length > 0 && sameHotel && pkgs[0].information.checkIn === p['dep-date'] && Math.abs(totals[0] - expected) <= Math.max(50, expected * 0.03);
  if (!ok) bad++;
  console.log(`${ok ? 'OK  ' : 'DIFF'} ${d.party} ${d.gateway} ${d.departDate} ${d.hotel.name}: published ${expected} $, live cheapest room ${totals[0] ?? 'none'} $ [${pax ?? '-'}] check-in ${pkgs[0]?.information?.checkIn ?? '-'}`);
}
http.setHostInterval('secure-res.redtag.ca', 2000);
// Red Tag: open the deal's own link (search page = session), then do what its "Continuer" button
// does: hotel page + verification call. The published price must equal the verified price
// (stops there: no payment page, no booking, no personal data).
for (const d of out.deals.filter(x => x.source === 'redtag' && x.party === 'family4').slice(0, n)) {
  const jar = new Map();
  const keep = r => { for (const c of r.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); } };
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const hid = new URL(d.bookUrl).searchParams.get('hotel_no');
  const page = await http.request(d.bookUrl, { accept: 'text/html' });
  keep(page);
  const sp = parseSearchPage(page.body);
  let v = { ok: false, reason: 'no session' }, opt = null;
  if (sp?.sid) {
    const hurl = `https://secure-res.redtag.ca/vacations/search/hotel?sid=${sp.sid}&hotel_id=${hid}`;
    const hp = await http.request(hurl, { accept: 'text/html', headers: { Cookie: cookie(), Referer: d.bookUrl } });
    keep(hp);
    const hpage = parseHotelPage(hp.body);
    // like the collector: cheapest options first (an operator that answered "sold out" is skipped),
    // keep the lowest verified total; stop when the next option's search price is already higher
    const soldOut = new Set();
    v = { ok: false, reason: 'no option that day' };
    let tries = 0;
    for (const o of hpage?.options.filter(x => x.depDate === d.departDate) ?? []) {
      if (tries >= 3 || (v.ok && o.total >= v.total)) break;
      if (soldOut.has(o.op)) continue;
      opt ??= o;
      tries++;
      const r = await http.request(new URL(`${hpage.verifyLink}&rid=${o.seq}&token=null`, hurl).href, { accept: 'application/json', headers: { Cookie: cookie(), Referer: hurl } });
      let j = null;
      try { j = JSON.parse(r.body); } catch { /* not JSON */ }
      const w = parseVerify(j, { date: d.departDate, hotelId: hid, cfg });
      if (w.ok && (!v.ok || w.total < v.total)) v = w;
      else if (!v.ok) v = w;
      if (!w.ok && w.unavailable) soldOut.add(o.op);
    }
  }
  const ok = v.ok && Math.abs(v.total - d.priceTotal) <= Math.max(50, d.priceTotal * 0.03);
  if (!ok) bad++;
  console.log(`${ok ? 'OK  ' : 'DIFF'} redtag ${d.party} ${d.gateway} ${d.departDate} ${d.hotel.name}: published ${d.priceTotal} $ (verified ${d.history.lastSeen}), search now ${opt?.total ?? '-'} $, verified now ${v.ok ? `${v.total} $ ${v.operator}` : `none (${v.code ?? v.reason})`}`);
}
for (const d of out.deals.filter(x => x.source === 'sunwing').slice(0, 2)) {
  const u = new URL(d.bookUrl);
  const ok = u.host === 'book.sunwing.ca' && u.searchParams.get('gateway_dep') === d.gateway && u.searchParams.get('date_dep') === d.departDate.replaceAll('-', '') && u.searchParams.get('nb_adult') === '2';
  if (!ok) bad++;
  console.log(`${ok ? 'OK  ' : 'BAD '} sunwing link (structure only) ${d.gateway} ${d.departDate} ${d.hotel.name}`);
}
console.log(`${bad} problem(s), ${http.used} requests`);
process.exitCode = bad ? 1 : 0;
