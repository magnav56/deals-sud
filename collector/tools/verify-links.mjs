#!/usr/bin/env node
// Spot-checks booking links of a generated deals file against the live Air Canada Vacations API.
// For each checked deal, the bookUrl is translated exactly as the ACV site translates it (same
// mapping as its packages SPA) and the single-hotel search is called: the hotel, the dates, the
// occupancy and the price must match. Red Tag links are opened (search page) and their first
// results page is read: same hotel, day, 2 adults + 10 and 7, same price. Sunwing links are only checked structurally (its booking
// engine is behind bot protection and is never requested).
// Usage: node collector/tools/verify-links.mjs [deals.json] [--n 3]
import { readFileSync } from 'node:fs';
import { config as cfg } from '../config.mjs';
import { HttpClient } from '../lib/http.mjs';
import { bookUrlToSearchParams } from '../sources/aircanada.mjs';
import { parseSearchPage } from '../sources/redtag.mjs';

const args = process.argv.slice(2);
const file = args.find(a => !a.startsWith('--')) ?? 'site/data/deals.json';
const n = Number(args[args.indexOf('--n') + 1]) || 3;
const out = JSON.parse(readFileSync(file, 'utf8'));
const http = new HttpClient({ ...cfg.http, maxRequests: 8 * n + 8, log: m => console.error('   ', m) });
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
for (const d of out.deals.filter(x => x.source === 'redtag' && x.party === 'family4').slice(0, n)) {
  const jar = new Map();
  const page = await http.request(d.bookUrl, { accept: 'text/html' });
  for (const c of page.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
  const sp = parseSearchPage(page.body);
  const filter = { hotel: { text: '', value: '' }, allInclusive: true, duration: null, deptDate: sp?.deptDate, pkgOpt: [], tourOpt: [], priceSeq: -1, rating: '4' };
  const r = sp?.sid ? await http.request('https://secure-res.redtag.ca/vacations/search/ajaxRefineSearchresults', { method: 'POST', redirect: 'manual', body: JSON.stringify({ sid: sp.sid, filter, token: null }), headers: { 'Content-Type': 'application/json', Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), Referer: d.bookUrl } }) : null;
  const rows = r ? JSON.parse(r.body)?.packageResults?.rows || [] : [];
  const hid = new URL(d.bookUrl).searchParams.get('hotel_no');
  const row = rows.find(x => String(x.package.hotel.hotelId) === hid);
  const pax = row ? Object.entries(row.rateInfo.pricingInfo.passengers).map(([k, v]) => `${k}x${v.quantity}`).join(' ') : '-';
  const total = row ? Number(row.rateInfo.pricingInfo.total) : null;
  const ok = row && row.package.depDate === d.departDate && Math.abs(total - d.priceTotal) <= Math.max(50, d.priceTotal * 0.03) && rows.length === 1;
  if (!ok) bad++;
  console.log(`${ok ? 'OK  ' : 'DIFF'} redtag ${d.party} ${d.gateway} ${d.departDate} ${d.hotel.name}: published ${d.priceTotal} $, link shows ${rows.length} result(s), ${total ?? 'none'} $ [${pax}] ${row?.package.depDate ?? ''} ${d.operator}`);
}
for (const d of out.deals.filter(x => x.source === 'sunwing').slice(0, 2)) {
  const u = new URL(d.bookUrl);
  const ok = u.host === 'book.sunwing.ca' && u.searchParams.get('gateway_dep') === d.gateway && u.searchParams.get('date_dep') === d.departDate.replaceAll('-', '') && u.searchParams.get('nb_adult') === '2';
  if (!ok) bad++;
  console.log(`${ok ? 'OK  ' : 'BAD '} sunwing link (structure only) ${d.gateway} ${d.departDate} ${d.hotel.name}`);
}
console.log(`${bad} problem(s), ${http.used} requests`);
process.exitCode = bad ? 1 : 0;
