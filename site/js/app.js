// Interface : lit data/deals.json et affiche alertes, meilleurs deals et prix par jour.
// Toutes les données externes sont insérées avec textContent / setAttribute — jamais en HTML brut.

import {
  GATEWAYS, GATEWAY_CITY, normalizeData, rankDeals, groupByHotel, dealsForParty, budgetStatus,
  dealBadges, dealOnlineLines, sourceShort, alertsForParty, alertText, isOnlineAlert, visibleAlerts, dailyMins, cheapestDay, chartGeometry, nearestDay, sparkPath, starsText,
  fmtPrice, fmtInt, fmtDecimal, fmtDelta, fmtDay, fmtDayWeek, fmtDayLong, fmtStamp, fmtRelative,
  hoursOld, addDays, safeUrl,
} from './lib.js';

const PAGE = 20;
const ALERTS_SHOWN = 4;
const SHORT_LIST = 5;
const STORE_KEY = 'deals-sud:party';
const STALE_HOURS = 36;
const SVGNS = 'http://www.w3.org/2000/svg';
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

const state = {
  data: null,
  party: 'family4',
  byId: new Map(),
  groups: [],
  points: [],
  shown: PAGE,
  alertsOpen: false,
  selectedDay: null,
  cardEls: [],
  rowEls: new Map(),
};

// ---------- aides DOM ----------
function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  setAttrs(e, attrs);
  appendKids(e, kids);
  return e;
}
function svg(tag, attrs, ...kids) {
  const e = document.createElementNS(SVGNS, tag);
  setAttrs(e, attrs);
  appendKids(e, kids);
  return e;
}
function appendKids(e, kids) {
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false || c === '') continue;
    e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}
function setAttrs(e, attrs) {
  if (!attrs) return;
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'text') e.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : String(v));
  }
}
/** Lien externe : seulement http(s), nouvel onglet. */
function extLink(url, cls, ...kids) {
  const href = safeUrl(url);
  if (!href) return null;
  return el('a', { class: cls, href, target: '_blank', rel: 'noopener noreferrer' }, ...kids);
}
const ICONS = {
  low: 'M8 2v8.5M4.5 7 8 10.5 11.5 7M3 14h10',
  drop: 'M8 2.5v10M4 8.5l4 4 4-4',
  new: 'M8 2.5l1.6 3.6 3.9.4-2.9 2.6.8 3.9L8 11l-3.4 2 .8-3.9-2.9-2.6 3.9-.4z',
  check: 'M3 8.5l3.2 3L13 4.5',
  over: 'M8 13V3.5M4 7.5l4-4 4 4',
  ext: 'M6.5 3.5H3.5v9h9v-3M9.5 2.5h4v4M13.5 2.5 7.5 8.5',
  // globe : information trouvée en ligne
  online: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM2 8h12M8 2c1.7 1.6 2.5 3.6 2.5 6S9.7 12.4 8 14M8 2C6.3 3.6 5.5 5.6 5.5 8s.8 4.4 2.5 6',
};
const icon = (name) => svg('svg', { class: `ico ico-${name}`, viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' },
  svg('path', { d: ICONS[name] || ICONS.check }));
const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const city = (gw) => GATEWAY_CITY[gw] || gw;

// ---------- chargement ----------
function dataUrl() {
  // ?data=autre.json permet de tester un autre fichier du dossier data/ (nom simple seulement)
  const p = new URLSearchParams(location.search).get('data');
  return p && /^[\w.-]+\.json$/.test(p) ? `data/${p}` : 'data/deals.json';
}

async function fetchData() {
  let raw = null, error = null;
  try {
    const res = await fetch(dataUrl(), { cache: 'no-cache' });
    if (!res.ok) error = res.status === 404 ? 'missing' : `http-${res.status}`;
    else {
      const text = await res.text();
      try { raw = text.trim() ? JSON.parse(text) : null; } catch { error = 'invalid'; }
      if (!raw && !error) error = 'empty';
    }
  } catch {
    error = 'network';
  }
  return { raw, error };
}

let loadedAt = 0;
let loadError = null;

async function load() {
  const { raw, error } = await fetchData();
  state.data = normalizeData(raw);
  state.byId = new Map(state.data.deals.map((d) => [d.id, d]));
  loadError = error;
  loadedAt = Date.now();
  renderHeader(error);
  renderFooter();
  initToggle();
  renderParty();
  document.body.classList.add('ready');
}

// Page laissée ouverte sur le téléphone : au retour (après 30 min), on recharge les prix.
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || !state.data || Date.now() - loadedAt < 30 * 60 * 1000) return;
  loadedAt = Date.now();
  const { raw, error } = await fetchData();
  if (!error) {
    const next = normalizeData(raw);
    if (next.generatedAt !== state.data.generatedAt) {
      state.data = next;
      state.byId = new Map(next.deals.map((d) => [d.id, d]));
      loadError = null;
      renderFooter();
      renderParty();
    }
  }
  renderHeader(error && !state.data.generatedAt ? error : loadError);
});

// ---------- en-tête & pied de page ----------
function renderHeader(error) {
  const { data } = state;
  const updated = document.getElementById('updated');
  const status = document.getElementById('status');
  updated.replaceChildren();
  if (data.generatedAt) {
    updated.append('Mis à jour ',
      el('time', { datetime: data.generatedAt }, el('strong', null, fmtRelative(data.generatedAt))),
      ' ', el('span', { class: 'muted nowrap' }, `· ${fmtStamp(data.generatedAt)}`));
  } else {
    updated.textContent = error ? 'Aucune donnée chargée' : 'Date de mise à jour inconnue';
  }

  const notes = [];
  if (error) {
    notes.push({
      missing: 'Aucun fichier de prix pour l’instant (data/deals.json introuvable).',
      invalid: 'Le fichier de prix est illisible (JSON invalide).',
      empty: 'Le fichier de prix est vide.',
      network: 'Impossible de charger les prix (connexion ?).',
    }[error] || `Impossible de charger les prix (${error.replace('http-', 'erreur ')}).`);
  }
  const age = hoursOld(data.generatedAt);
  if (age != null && age > STALE_HOURS) {
    const days = Math.floor(age / 24);
    notes.push(`Les prix datent de plus de ${days >= 2 ? `${days} jours` : '36 heures'} : la collecte automatique ne roule peut-être plus.`);
  }
  const failed = data.sources.filter((s) => !s.ok);
  if (failed.length) {
    const names = failed.map((s) => (s.error ? `${s.name} (${s.error})` : s.name)).join(', ');
    notes.push(failed.length === 1
      ? `Une source n’a pas répondu : ${names}. Ses prix peuvent manquer.`
      : `${failed.length} sources n’ont pas répondu : ${names}. Leurs prix peuvent manquer.`);
  }
  status.hidden = notes.length === 0;
  status.replaceChildren(...notes.map((n) => el('span', null, n)));
  document.getElementById('sample-note').hidden = !data.sample;
}

function renderFooter() {
  const { data } = state;
  const f = data.family;
  const n = f.childAges.length;
  const kids = n ? ` + ${n} enfant${n > 1 ? 's' : ''} de ${f.childAges.join(' et ')} ans` : '';
  document.getElementById('foot-prices').textContent =
    `Prix totaux en dollars canadiens, taxes incluses, pour 7 nuits en tout inclus avec vol. « Famille de 4 » : ${f.adults} adultes${kids} dans une même chambre — budget ${fmtPrice(f.budget)}, forfaits affichés jusqu’à ${fmtPrice(f.maxShown)}. « 2 adultes » : prix pour deux personnes en occupation double.`;
  const w = data.window;
  document.getElementById('foot-window').textContent =
    `Départs du ${fmtDay(w.coreStart)} au ${fmtDay(w.coreEnd)} (vacances d’été). Les semaines du ${fmtDay(w.bufferStart)} au ${fmtDay(addDays(w.coreStart, -1))} et du ${fmtDay(addDays(w.coreEnd, 1))} au ${fmtDay(w.bufferEnd)} sont des semaines tampon, à confirmer.`;
  document.getElementById('foot-tracking').textContent = data.trackingSince ? `Suivi des prix depuis le ${fmtDayLong(data.trackingSince)}.` : '';
}

// ---------- bascule Famille / 2 adultes ----------
function initToggle() {
  let saved = null;
  const fromUrl = new URLSearchParams(location.search).get('party');
  try { saved = localStorage.getItem(STORE_KEY); } catch { /* stockage indisponible */ }
  const initial = fromUrl === 'adults2' || fromUrl === 'family4' ? fromUrl : saved === 'adults2' ? 'adults2' : 'family4';
  state.party = initial;
  document.getElementById(`party-${initial}`).checked = true;
  document.getElementById('party-toggle').addEventListener('change', (e) => {
    if (e.target.name !== 'party') return;
    state.party = e.target.value;
    try { localStorage.setItem(STORE_KEY, state.party); } catch { /* ignore */ }
    state.shown = PAGE;
    state.alertsOpen = false;
    state.selectedDay = null;
    renderParty();
  });
}

function renderParty() {
  const deals = dealsForParty(state.data, state.party);
  state.groups = groupByHotel(rankDeals(deals));
  state.points = dailyMins(state.data, state.party);
  document.body.dataset.party = state.party;
  renderAlerts();
  renderDeals();
  renderChart();
}

// ---------- alertes ----------
function renderAlerts() {
  const box = document.getElementById('alerts-body');
  const items = alertsForParty(state.data, state.party, state.byId);
  box.replaceChildren();
  if (!items.length) {
    const since = state.data.trackingSince ? ` depuis le début du suivi (${fmtDay(state.data.trackingSince)})` : '';
    box.append(el('p', { class: 'empty' },
      'Aucune alerte pour l’instant. Une alerte apparaît ici quand un prix baisse ou atteint son plus bas', since,
      ', ou quand le même forfait est nettement moins cher qu’ailleurs.'));
    return;
  }
  const list = el('ul', { class: 'alerts' });
  // Replié : les plus récentes, avec toujours un mélange « suivi local » / « en ligne »
  const shown = new Set(visibleAlerts(items, ALERTS_SHOWN));
  items.forEach((it) => {
    const { alert, deal } = it;
    const { title, detail } = alertText(alert, deal, state.data);
    const online = isOnlineAlert(alert);
    const kind = online ? 'online' : alert.type === 'lowest-ever' ? 'low' : alert.type === 'new-under-budget' ? 'new' : 'drop';
    const inner = [
      el('span', { class: `alert-ico k-${kind}` }, icon(kind)),
      el('span', { class: 'alert-text' },
        el('strong', null, title),
        el('span', null, detail),
        el('span', { class: `alert-basis${online ? ' is-online' : ''}` }, online ? 'Info en ligne' : 'Notre suivi des prix')),
      alert.date ? el('time', { class: 'alert-date', datetime: alert.date }, fmtDay(alert.date)) : null,
    ];
    const node = deal
      ? el('button', { type: 'button', class: 'alert', onclick: () => focusDeal(deal.id) }, inner)
      : el('div', { class: `alert alert-static${online ? ' alert-online' : ''}` }, inner);
    // le lien vers la preuve est à côté du bouton (pas de lien dans un bouton)
    const proof = alert.url ? extLink(alert.url, 'alert-link', `Voir sur ${alert.source ? sourceShort(alert.source) : 'le site'}`, icon('ext')) : null;
    list.append(el('li', { hidden: !state.alertsOpen && !shown.has(it) }, node, proof));
  });
  box.append(list);
  if (items.length > ALERTS_SHOWN) {
    const btn = el('button', { type: 'button', class: 'btn btn-quiet btn-small', 'aria-expanded': String(state.alertsOpen) },
      state.alertsOpen ? 'Moins d’alertes' : `Voir les ${items.length} alertes`);
    btn.addEventListener('click', () => { state.alertsOpen = !state.alertsOpen; renderAlerts(); });
    box.append(btn);
  }
}

// ---------- cartes ----------
function renderDeals() {
  const list = document.getElementById('deal-list');
  const sub = document.getElementById('deals-sub');
  const more = document.getElementById('more');
  const { groups, data } = state;
  const fam = state.party === 'family4';
  const deals = groups.flatMap((g) => [g.best, ...g.others]);
  list.replaceChildren();
  document.getElementById('deals-note')?.remove();
  state.cardEls = [];
  state.rowEls = new Map();
  more.hidden = true;

  if (!groups.length) {
    sub.textContent = '';
    list.append(el('li', { class: 'empty empty-rich' }, emptyDeals()));
    return;
  }
  const min = Math.min(...deals.map((d) => d.priceTotal));
  const parts = [`${groups.length} hôtel${groups.length > 1 ? 's' : ''}`, `${fmtInt(deals.length)} forfait${deals.length > 1 ? 's' : ''}`, `dès ${fmtPrice(min)}`];
  if (fam) {
    const within = deals.filter((d) => budgetStatus(d.priceTotal, data.family) === 'within').length;
    parts.push(`${fmtInt(within)} dans le budget`);
  }
  sub.textContent = `${parts.join(' · ')}. Une carte par hôtel, avec sa meilleure date.`;
  groups.slice(0, state.shown).forEach((g, i) => {
    const card = renderCard(g, i);
    state.cardEls.push(card);
    list.append(card);
  });
  if (fam && groups.length < SHORT_LIST) {
    const note = shortListNote(groups.length);
    if (note) list.after(note);
  }
  if (groups.length > state.shown) {
    more.hidden = false;
    more.textContent = `Voir plus (${groups.length - state.shown} autres hôtels)`;
    more.onclick = () => {
      const first = state.shown;
      state.shown += PAGE;
      renderDeals();
      state.cardEls[first]?.querySelector('h3')?.focus();
    };
  }
}

/** Liste vide : dire clairement où en est le marché plutôt qu'un vide. */
function emptyDeals() {
  const { data } = state;
  const fam = state.party === 'family4';
  if (!fam || !state.points.length) {
    return el('p', null, data.deals.length
      ? 'Aucun forfait pour ce groupe pour l’instant.'
      : 'Aucun forfait à afficher pour l’instant. Les prix apparaîtront après la prochaine collecte.');
  }
  const w = data.window;
  const core = state.points.filter((p) => p.date >= w.coreStart && p.date <= w.coreEnd);
  const c = cheapestDay(core.length ? core : state.points);
  return [
    el('p', null, el('strong', null, `Rien à ${fmtPrice(data.family.maxShown)} ou moins pour une famille de 4 en ce moment.`)),
    c ? cheapestLine('Le moins cher trouvé', c) : null,
    el('p', { class: 'muted' }, 'Les prix sont vérifiés chaque jour : une carte et une alerte apparaîtront ici dès qu’un forfait passe sous la limite.'),
  ];
}

function shortListNote(count) {
  const { data } = state;
  const w = data.window;
  const core = state.points.filter((p) => p.date >= w.coreStart && p.date <= w.coreEnd);
  const c = cheapestDay(core, data.family.maxShown) || cheapestDay(state.points, data.family.maxShown);
  return el('div', { class: 'note', id: 'deals-note' },
    el('p', null, `Seulement ${count} hôtel${count > 1 ? 's' : ''} à ${fmtPrice(data.family.maxShown)} ou moins pour l’instant.`),
    c ? cheapestLine('Au-dessus de la limite, le moins cher', c) : null);
}

function cheapestLine(label, p) {
  const { data } = state;
  const deal = p.dealId ? state.byId.get(p.dealId) : null;
  const name = deal?.hotel.name || p.hotelName;
  const over = p.minPrice - data.family.budget;
  return el('p', { class: 'cheapest' },
    `${label} : `, el('strong', null, fmtPrice(p.minPrice)),
    name ? ` — ${name}` : '', `, départ ${fmtDayWeek(p.date)} de ${city(p.gateway)}`,
    over > 0 ? ` (${fmtPrice(over)} au-dessus du budget)` : '',
    p.date >= data.window.coreStart && p.date <= data.window.coreEnd ? '.' : [' ', bufferBadge(true), '.'],
    el('span', { class: 'cheapest-actions' },
      el('button', { type: 'button', class: 'btn btn-quiet btn-small', onclick: () => goToDay(p.date) }, 'Voir ce jour'),
      deal ? null : extLink(p.bookUrl, 'btn btn-secondary btn-small', 'Réserver', icon('ext'))));
}

function renderCard(g, i) {
  const d = g.best;
  const h = d.hotel;
  const fam = state.party === 'family4';
  const headingId = `card-h-${i}`;
  const people = fam ? 4 : 2;

  const meta = [];
  if (h.stars != null) meta.push(el('span', { class: 'stars', role: 'img', 'aria-label': `${fmtDecimal(h.stars)} étoiles`, title: `${fmtDecimal(h.stars)} étoiles` }, starsText(h.stars)));
  if (h.rating != null) {
    meta.push(el('span', { class: 'rating' }, `Note ${fmtDecimal(h.rating)}/5`,
      h.reviewCount != null ? el('span', { class: 'muted' }, ` (${fmtInt(h.reviewCount)} avis)`) : null));
  }

  const badges = dealBadges(d, state.data).map((b) => el('span', { class: `badge b-${b.kind}` }, icon(b.kind), b.text));
  if (!d.inCoreWindow) badges.push(bufferBadge());
  // Preuves en ligne : le même forfait plus cher ailleurs (avec lien pour le voir)
  const online = dealOnlineLines(d).map((l) => el('li', { class: 'ev' },
    el('span', { class: 'ev-text', title: l.title }, icon('online'), l.text,
      el('span', { class: 'sr-only' }, ` — ${l.title}`)),
    l.url ? extLink(l.url, 'ev-link', 'voir', el('span', { class: 'sr-only' }, ` le prix sur ${l.text.replace(/^.* sur /, '')} (nouvel onglet)`), icon('ext')) : null));

  const status = fam ? budgetStatus(d.priceTotal, state.data.family) : null;
  const budget = status === 'within'
    ? el('span', { class: 'budget within' }, icon('check'), 'Dans le budget')
    : status === 'over' || status === 'beyond'
      ? el('span', { class: 'budget over' }, icon('over'), `${fmtPrice(d.priceTotal - state.data.family.budget)} au-dessus du budget`)
      : null;

  const book = extLink(d.bookUrl, 'btn btn-primary', 'Réserver', icon('ext'));
  if (book) book.setAttribute('aria-label', `Réserver ${h.name}, départ ${fmtDayWeek(d.departDate)} de ${city(d.gateway)} (nouvel onglet)`);
  const hotel = extLink(d.hotelUrl, 'btn btn-secondary', 'Voir l’hôtel', icon('ext'));
  if (hotel) hotel.setAttribute('aria-label', `Voir le site de l’hôtel ${h.name} (nouvel onglet)`);

  return el('li', { class: `card${d.inCoreWindow ? '' : ' is-buffer'}` },
    el('article', { 'aria-labelledby': headingId },
      el('div', { class: 'card-head' },
        el('span', { class: 'rank', 'aria-hidden': 'true' }, String(i + 1)),
        el('div', { class: 'titles' },
          el('h3', { id: headingId, tabindex: '-1' }, el('span', { class: 'sr-only' }, `${i + 1}. `), h.name),
          el('p', { class: 'place' }, [h.destination, h.country].filter(Boolean).join(', ')),
          meta.length ? el('p', { class: 'meta' }, meta.flatMap((m, k) => (k ? [el('span', { class: 'sep', 'aria-hidden': 'true' }, '·'), m] : [m]))) : null),
        h.image ? el('img', { class: 'thumb', src: h.image, alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer', width: '64', height: '64', onerror: (e) => e.target.remove() }) : null),
      badges.length ? el('p', { class: 'badges' }, badges) : null,
      online.length ? el('ul', { class: 'evidence', 'aria-label': 'Comparaison avec d’autres sites' }, online) : null,
      el('p', { class: 'trip' },
        el('span', { class: 'gw', title: city(d.gateway) }, d.gateway),
        el('span', null,
          el('span', { class: 'city' }, `Départ de ${city(d.gateway)}`), ' · ',
          el('span', { class: 'nowrap' }, fmtDayWeek(d.departDate)), ' → ',
          el('span', { class: 'nowrap' }, fmtDayWeek(d.returnDate)), ' · ',
          el('span', { class: 'nowrap' }, `${d.nights} nuits`),
          d.operator ? [' · ', el('span', { class: 'nowrap' }, d.operator)] : null)),
      el('div', { class: 'price-row' },
        el('span', { class: 'total' }, fmtPrice(d.priceTotal)),
        el('span', { class: 'pp' }, `${fmtPrice(d.pricePerPerson)} / pers. · ${people} pers. · taxes incl.`,
          // Red Tag prices are re-checked with the operator before being listed: say when
          d.source === 'redtag' && d.history.lastSeen ? ` · prix vérifié le ${fmtDay(d.history.lastSeen)}` : null),
        budget,
        sparkline(d)),
      el('div', { class: 'actions' }, book || el('span', { class: 'muted small' }, 'Lien de réservation indisponible'), hotel),
      g.others.length ? otherDates(g) : null));
}

function bufferBadge(small) {
  return el('span', { class: `badge b-buffer${small ? ' small' : ''}`, title: 'Hors des vacances scolaires prévues : à confirmer' },
    small ? 'tampon' : 'Semaine tampon — à confirmer');
}

function otherDates(g) {
  const fam = state.party === 'family4';
  const rows = g.others.map((o) => {
    const status = fam ? budgetStatus(o.priceTotal, state.data.family) : null;
    const low = dealBadges(o, state.data).find((f) => f.kind === 'low');
    const ev = dealOnlineLines(o, 1)[0];
    const li = el('li', { class: 'odate' },
      el('span', { class: 'od-when' },
        el('span', { class: 'od-gw', title: city(o.gateway) }, o.gateway),
        el('span', null, fmtDayWeek(o.departDate)),
        !o.inCoreWindow ? bufferBadge(true) : null),
      el('span', { class: 'od-price' },
        el('strong', null, fmtPrice(o.priceTotal)),
        status === 'within' ? el('span', { class: 'od-flag within', title: 'Dans le budget' }, icon('check'), el('span', { class: 'sr-only' }, 'dans le budget')) : null,
        low ? el('span', { class: 'od-flag low', title: low.text }, icon('low'), el('span', { class: 'sr-only' }, low.text)) : null,
        ev ? el('span', { class: 'od-flag online', title: `${ev.text}. ${ev.title}` }, icon('online'), el('span', { class: 'sr-only' }, ev.text)) : null),
      extLink(o.bookUrl, 'od-book', 'Réserver',
        el('span', { class: 'sr-only' }, ` — départ ${fmtDayWeek(o.departDate)} de ${city(o.gateway)} (nouvel onglet)`), icon('ext')));
    state.rowEls.set(o.id, li);
    return li;
  });
  return el('details', { class: 'more-dates' },
    el('summary', null, `Autres dates pour cet hôtel (${g.others.length})`),
    el('ul', null, rows));
}

function sparkline(d) {
  const s = d.history.series;
  const W = 72, H = 30;
  const p = sparkPath(s, W, H, 4);
  if (!p) return null;
  const first = s[0], cur = s[s.length - 1];
  const label = `Historique du prix : ${fmtPrice(first[1])} le ${fmtDay(first[0])}, ${fmtPrice(cur[1])} le ${fmtDay(cur[0])}` +
    (p.lo < cur[1] ? `, plus bas ${fmtPrice(p.lo)}` : '') + '.';
  const delta = p.current - p.first;
  return el('figure', { class: 'spark' },
    svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': label },
      svg('title', null, label),
      svg('path', { d: p.d, class: 'spark-line' }),
      svg('circle', { cx: p.last[0].toFixed(1), cy: p.last[1].toFixed(1), r: 3, class: 'spark-dot' })),
    el('figcaption', { 'aria-hidden': 'true' }, delta ? `${fmtDelta(delta)} depuis le ${fmtDay(first[0])}` : `stable depuis le ${fmtDay(first[0])}`));
}

// ---------- navigation ----------
function focusDeal(id) {
  const gi = state.groups.findIndex((g) => g.best.id === id || g.others.some((o) => o.id === id));
  if (gi < 0) return;
  if (gi >= state.shown) {
    state.shown = Math.ceil((gi + 1) / PAGE) * PAGE;
    renderDeals();
  }
  const card = state.cardEls[gi];
  if (!card) return;
  let target = card;
  if (state.groups[gi].best.id !== id) {
    const det = card.querySelector('details');
    if (det) det.open = true;
    target = state.rowEls.get(id) || card;
  }
  card.querySelector('h3')?.focus({ preventScroll: true });
  target.scrollIntoView({ behavior: reducedMotion.matches ? 'auto' : 'smooth', block: 'center' });
  for (const n of new Set([card, target])) {
    n.classList.remove('flash');
    void n.offsetWidth; // relance l'animation
    n.classList.add('flash');
    clearTimeout(n.flashTimer);
    n.flashTimer = setTimeout(() => n.classList.remove('flash'), 1800);
  }
}

function goToDay(day) {
  state.selectedDay = day;
  renderChart();
  const sec = document.getElementById('days');
  sec.scrollIntoView({ behavior: reducedMotion.matches ? 'auto' : 'smooth', block: 'start' });
  sec.querySelector('svg.chart')?.focus({ preventScroll: true });
}

// ---------- graphique « prix par jour » ----------
let resizeObs = null;
let lastWidth = 0;

function renderChart() {
  const box = document.getElementById('chart');
  const sub = document.getElementById('days-sub');
  const { points } = state;
  const fam = state.party === 'family4';
  box.replaceChildren();
  resizeObs?.disconnect();
  if (!points.length) {
    sub.textContent = '';
    box.append(el('p', { class: 'empty' }, 'Pas encore de prix par jour pour ce groupe.'));
    return;
  }
  sub.textContent = fam
    ? `Prix le plus bas trouvé pour chaque jour de départ, par aéroport, même au-dessus de ${fmtPrice(state.data.family.maxShown)}. Touchez le graphique pour voir le deal du jour.`
    : 'Prix le plus bas trouvé pour chaque jour de départ, par aéroport. Touchez le graphique pour voir le deal du jour.';
  if (!state.selectedDay || !points.some((p) => p.date === state.selectedDay)) {
    const w = state.data.window;
    const core = points.filter((p) => p.date >= w.coreStart && p.date <= w.coreEnd);
    state.selectedDay = cheapestDay(core.length ? core : points).date;
  }

  const legend = el('ul', { class: 'legend' },
    GATEWAYS.filter((gw) => points.some((p) => p.gateway === gw)).map((gw) => el('li', null, legendKey(gw), `${city(gw)} (${gw})`)),
    fam ? el('li', null, legendKey('ref'), `Budget ${fmtPrice(state.data.family.budget)} · max ${fmtPrice(state.data.family.maxShown)}`) : null,
    el('li', null, el('span', { class: 'key-band', 'aria-hidden': 'true' }), 'Semaine tampon'));
  const plot = el('div', { class: 'plot' });
  const readout = el('div', { class: 'readout', 'aria-live': 'polite' });
  box.append(legend, plot, readout, chartTable(points));

  const draw = () => drawChart(plot, readout, points);
  draw();
  lastWidth = plot.clientWidth;
  resizeObs = new ResizeObserver(() => {
    if (Math.abs(plot.clientWidth - lastWidth) < 2) return;
    lastWidth = plot.clientWidth;
    draw();
  });
  resizeObs.observe(plot);
}

function legendKey(kind) {
  const s = svg('svg', { class: 'key', viewBox: '0 0 28 12', width: 28, height: 12, 'aria-hidden': 'true', focusable: 'false' });
  if (kind === 'ref') s.append(svg('line', { x1: 1, x2: 27, y1: 6, y2: 6, class: 'ref-line' }));
  else s.append(svg('line', { x1: 1, x2: 27, y1: 6, y2: 6, class: `s-line s-${kind}` }), marker(kind, 14, 6));
  return s;
}
function marker(gw, x, y, big) {
  const r = big ? 6 : 4;
  return gw === 'YQB'
    ? svg('rect', { x: (x - r).toFixed(1), y: (y - r).toFixed(1), width: 2 * r, height: 2 * r, rx: 1.5, class: `s-mark s-${gw}` })
    : svg('circle', { cx: x.toFixed(1), cy: y.toFixed(1), r, class: `s-mark s-${gw}` });
}

function drawChart(plot, readout, points) {
  const { data } = state;
  const w = data.window;
  const width = Math.max(280, Math.round(plot.clientWidth || 340));
  const narrow = width < 520;
  const height = narrow ? 290 : 320;
  const pad = { top: 26, right: 54, bottom: 28, left: 56 };
  const refs = state.party === 'family4'
    ? [{ value: data.family.budget, short: 'budget' }, { value: data.family.maxShown, short: 'max' }]
    : [];
  const allDates = points.map((p) => p.date).sort();
  const start = w.bufferStart < allDates[0] ? w.bufferStart : allDates[0];
  const end = w.bufferEnd > allDates.at(-1) ? w.bufferEnd : allDates.at(-1);
  const g = chartGeometry({ start, end, points, refs, width, height, pad });
  const half = g.dayWidth / 2;
  const right = width - pad.right;
  const bottom = pad.top + g.plotH;

  const root = svg('svg', {
    class: 'chart', viewBox: `0 0 ${width} ${height}`, width, height, tabindex: '0', role: 'group',
    'aria-label': 'Graphique du prix le plus bas par jour de départ. Flèches gauche et droite pour changer de jour. Le tableau sous le graphique donne toutes les valeurs.',
  });

  // Semaines tampon : zone grisée + étiquette (pas seulement une couleur)
  for (const [a, b] of [[start, addDays(w.coreStart, -1)], [addDays(w.coreEnd, 1), end]]) {
    if (!a || !b || a > b) continue;
    const x0 = Math.max(pad.left, g.x(a) - half), x1 = Math.min(right, g.x(b) + half);
    if (x1 - x0 < 2) continue;
    root.append(svg('rect', { x: x0.toFixed(1), y: pad.top, width: (x1 - x0).toFixed(1), height: g.plotH, class: 'band' }));
    root.append(svg('text', { x: ((x0 + x1) / 2).toFixed(1), y: pad.top - 8, class: 'band-label', 'text-anchor': 'middle' }, 'tampon'));
  }
  for (const t of g.yTicks) {
    root.append(svg('line', { x1: pad.left, x2: right, y1: t.y.toFixed(1), y2: t.y.toFixed(1), class: 'grid' }));
    root.append(svg('text', { x: pad.left - 6, y: (t.y + 4).toFixed(1), class: 'tick', 'text-anchor': 'end' }, fmtPrice(t.value)));
  }
  root.append(svg('line', { x1: pad.left, x2: right, y1: bottom, y2: bottom, class: 'axis' }));
  for (const t of g.xTicks) {
    root.append(svg('line', { x1: t.x.toFixed(1), x2: t.x.toFixed(1), y1: bottom, y2: bottom + 4, class: 'axis' }));
    root.append(svg('text', { x: t.x.toFixed(1), y: bottom + 18, class: 'tick', 'text-anchor': 'middle' }, fmtDay(t.date)));
  }
  // Étiquettes dans la marge de droite : lignes de référence d'abord, puis bouts de courbe s'il reste de la place
  const placed = [];
  const marginLabel = (y, text, cls) => {
    if (placed.some((p) => Math.abs(p - y) < 13)) return false;
    placed.push(y);
    root.append(svg('text', { x: right + 8, y: (y + 4).toFixed(1), class: cls }, text));
    return true;
  };
  for (const r of refs) {
    const y = g.y(r.value);
    root.append(svg('line', { x1: pad.left, x2: right, y1: y.toFixed(1), y2: y.toFixed(1), class: 'ref-line' }));
    marginLabel(y, r.short, 'ref-label');
  }
  const cross = svg('line', { y1: pad.top, y2: bottom, class: 'cross' });
  root.append(cross);
  const ends = [];
  for (const gw of GATEWAYS) {
    const s = g.series[gw];
    if (!s.points.length) continue;
    root.append(svg('path', { d: s.path, class: `s-line s-${gw}` }));
    // Un repère par départ si l'espace le permet ; sinon seulement au bout (le jour choisi en a toujours un)
    const spacing = s.points.length > 1 ? (s.points.at(-1).x - s.points[0].x) / (s.points.length - 1) : Infinity;
    const shown = spacing >= 9 ? s.points : [s.points.at(-1)];
    root.append(svg('g', null, shown.map((p) => marker(gw, p.x, p.y))));
    ends.push({ gw, p: s.points.at(-1) });
  }
  // Bouts de courbe nommés seulement s'ils touchent le bord droit et ne chevauchent rien (la légende reste)
  for (const e of ends) if (right - e.p.x < 3 * g.dayWidth + 1) marginLabel(e.p.y, e.gw, 'end-label');
  const hi = svg('g', { class: 'hi' });
  root.append(hi);
  root.append(svg('rect', { x: Math.max(0, pad.left - half - 8), y: 0, width: g.plotW + 2 * half + 16, height, class: 'hit' }));

  const dates = [...new Set(allDates)];
  const select = (day) => {
    if (!day) return;
    state.selectedDay = day;
    const x = g.x(day).toFixed(1);
    cross.setAttribute('x1', x);
    cross.setAttribute('x2', x);
    hi.replaceChildren();
    for (const gw of GATEWAYS) {
      const p = g.series[gw].points.find((q) => q.date === day);
      if (p) hi.append(marker(gw, p.x, p.y, true));
    }
    renderReadout(readout, day, points);
  };
  let lastDay = state.selectedDay;
  const onPointer = (e) => {
    const rect = root.getBoundingClientRect();
    const day = nearestDay(g, ((e.clientX - rect.left) / rect.width) * width, dates);
    if (day && day !== lastDay) { lastDay = day; select(day); }
  };
  root.addEventListener('pointermove', onPointer);
  root.addEventListener('pointerdown', onPointer);
  root.addEventListener('keydown', (e) => {
    const i = dates.indexOf(state.selectedDay);
    const j = { ArrowRight: i + 1, ArrowUp: i + 1, ArrowLeft: i - 1, ArrowDown: i - 1, Home: 0, End: dates.length - 1 }[e.key];
    if (j == null) return;
    e.preventDefault();
    lastDay = dates[Math.max(0, Math.min(dates.length - 1, j))];
    select(lastDay);
  });

  plot.replaceChildren(root);
  select(state.selectedDay);
}

function renderReadout(box, day, points) {
  const { data } = state;
  const w = data.window;
  const fam = state.party === 'family4';
  const inCore = day >= w.coreStart && day <= w.coreEnd;
  const rows = GATEWAYS.filter((gw) => points.some((q) => q.gateway === gw)).map((gw) => {
    const p = points.find((q) => q.date === day && q.gateway === gw);
    if (!p) return el('li', null, legendKey(gw), el('span', { class: 'ro-city' }, city(gw)), el('span', { class: 'muted' }, 'aucun départ trouvé'));
    const deal = p.dealId ? state.byId.get(p.dealId) : null;
    const name = deal?.hotel.name || p.hotelName;
    const status = fam ? budgetStatus(p.minPrice, data.family) : null;
    return el('li', null,
      legendKey(gw),
      el('span', { class: 'ro-city' }, city(gw)),
      el('strong', { class: 'ro-price' }, fmtPrice(p.minPrice)),
      status === 'within' ? el('span', { class: 'ro-tag within' }, icon('check'), 'budget')
        : status === 'beyond' ? el('span', { class: 'ro-tag beyond' }, icon('over'), `> ${fmtPrice(data.family.maxShown)}`) : null,
      el('span', { class: 'ro-deal' },
        deal
          ? el('button', { type: 'button', class: 'ro-link', onclick: () => focusDeal(deal.id) }, name, el('span', { class: 'sr-only' }, ' — voir la carte'))
          : [name ? el('span', { class: 'ro-name' }, name) : null, extLink(p.bookUrl, 'ro-book', 'Réserver', el('span', { class: 'sr-only' }, ' (nouvel onglet)'), icon('ext'))]));
  });
  box.replaceChildren(
    el('p', { class: 'ro-day' }, el('strong', null, capitalize(fmtDayLong(day))), !inCore ? bufferBadge(true) : null),
    el('ul', { class: 'ro-rows' }, rows));
}

function chartTable(points) {
  const dates = [...new Set(points.map((p) => p.date))].sort();
  const w = state.data.window;
  const gws = GATEWAYS.filter((gw) => points.some((p) => p.gateway === gw));
  const fam = state.party === 'family4';
  const cell = (date, gw) => {
    const p = points.find((q) => q.date === date && q.gateway === gw);
    if (!p) return el('td', { class: 'muted' }, '—');
    const st = fam ? budgetStatus(p.minPrice, state.data.family) : null;
    return el('td', null, fmtPrice(p.minPrice),
      st === 'within' ? el('span', { class: 'tbl-ok', title: 'Dans le budget' }, ' ✓', el('span', { class: 'sr-only' }, ' dans le budget')) : null);
  };
  return el('details', { class: 'table-view' },
    el('summary', null, 'Voir les prix en tableau'),
    el('div', { class: 'table-scroll' },
      el('table', null,
        el('caption', { class: 'sr-only' }, 'Prix le plus bas par jour de départ et par aéroport'),
        el('thead', null, el('tr', null, el('th', { scope: 'col' }, 'Départ'), gws.map((gw) => el('th', { scope: 'col' }, city(gw))))),
        el('tbody', null, dates.map((d) => {
          const core = d >= w.coreStart && d <= w.coreEnd;
          return el('tr', { class: core ? null : 'is-buffer' },
            el('th', { scope: 'row' }, fmtDayWeek(d), core ? null : el('span', { class: 'tbl-buf' }, ' · tampon')),
            gws.map((gw) => cell(d, gw)));
        })))));
}

load();
