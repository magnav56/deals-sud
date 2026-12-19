// Registry of source adapters, in the order they run.
//
// An adapter is a module exporting:
//   id, name                          short id (used in deal keys) and display name (French)
//   collect(ctx) -> { offers, stats, gone? }
//                                     ctx = { http, cfg, state, log, day, runCount, hints, catalog, deadline }
//                                     http is already limited to this source's request budget;
//                                     state is a plain object persisted between runs for this source.
//                                     deadline = epoch ms after which http refuses requests.
//                                     gone (optional) = deal keys found no longer bookable: removed now.
//                                     On a fatal error, throw (attach e.partialOffers / e.gone if any).
//   buildBookUrl(hotel, {party, gateway, departDate, nights}, cfg) -> url
//                                     rebuilds the booking link from the stored hotel record, so deals
//                                     seen on an earlier run can still be published.
// Each offer: { party: 'family4'|'adults2', source, hotelId, group, gateway, departDate, nights,
//               mealPlan, priceTotal, operator (real tour operator, optional),
//               hotel: { name, stars, rating (0-5)|null, reviewCount|null, ratingSource,
//               destination, country, image|null, hotelUrl|null, adultsOnly, ext: {...} } }
// hotel.ext.sv = Softvoyage hotel id when known (shared by Air Canada, Sunwing and Red Tag): it is
// used to recognise the same hotel across sources.
// `group` is the destination bucket the source queried (used for the per-day minimum).
// To add a source: create sources/<id>.mjs with that interface, import it below, and add an
// entry under config.sources.<id> ({ enabled, maxRequests }).

import * as sunwing from './sunwing.mjs';
import * as redtag from './redtag.mjs';
import * as aircanada from './aircanada.mjs';

export const sources = [sunwing, redtag, aircanada];
export const byId = Object.fromEntries(sources.map(s => [s.id, s]));
