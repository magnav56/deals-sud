# deals-sud

Petit site personnel qui liste les meilleurs forfaits tout inclus dans le sud pour l'été 2027,
au départ de Montréal (YUL) et de Québec (YQB), pour la famille (2 adultes + enfants de 10 et 7 ans,
budget 5500 $, affichage jusqu’à 6000 $) et pour 2 adultes.

## Folders

| Folder | What it is |
|---|---|
| `collector/` | Node.js price collector (no npm dependencies). `run.mjs` is the only entry point. |
| `collector/config.mjs` | Every trip parameter: dates, nights, stars, reputation rule, countries allowed/denied, gateways, family, request budget, paths. |
| `collector/sources/` | One adapter per source (`sunwing.mjs`, `redtag.mjs`, `aircanada.mjs`) plus the registry `index.mjs`. |
| `collector/lib/` | Pure logic: dates, filters, history/flags/alerts, scoring, same-hotel matching across sources, output validation, file writing. |
| `collector/tests/` | `node --test` tests with fixtures (no network). |
| `collector/tools/verify-links.mjs` | Optional spot-check: opens a few booking links (Air Canada API, Red Tag search) and compares hotel, day, occupancy and price. |
| `data/` | State kept between runs: `history.json` (price series + alerts), `catalog.json` (hotels), `state.json` (source scheduling + per-day minimums), `last-run.json` (stats of the last run). |
| `site/` | Static site; reads `site/data/deals.json`, written by the collector. |
| `research/` | Notes and probe scripts from the source investigation. |

## Run

Node 20+ (tested on Node 24). No `npm install` needed.

```
node collector/run.mjs                         # writes site/data/deals.json
node collector/run.mjs --out data/deals.dev.json
node collector/run.mjs --max-requests 100      # smaller request budget (default 400)
node collector/run.mjs --only redtag           # one source (or a,b); the others keep their last data
npm test                                       # unit tests (no network)
node collector/tools/verify-links.mjs data/deals.dev.json   # ~11 live requests
```

Other options: `--data-dir path` (state folder, default `data/`), `--today YYYY-MM-DD` (override the
observation day, for testing), `--quiet`.

A run takes about 15-20 minutes with the default budget (400 requests: Sunwing ~18, Red Tag 100,
Air Canada ~280; sequential, at least 1.6 s between requests to the same host, 2 s on the Air Canada
API and on Red Tag). Wall-clock guards: each source has a time limit (`maxMinutes`) and the run stops
issuing requests after 24 minutes (`http.maxRunMinutes`), then writes what it has. Logs go to stderr. Exit code: 0 if at
least one source succeeded, 1 if all failed, 2 if the output failed validation (nothing written).

### Scheduling

Run once or twice a day. Each run changes these files, which must be kept between runs (commit them
if the scheduler is GitHub Actions):

- `data/history.json`, `data/catalog.json`, `data/state.json`, `data/last-run.json`
- the output, `site/data/deals.json`

The observation day is the calendar day in `America/Toronto` (set `DEALS_TZ` to change it), so two
runs on the same day never add duplicate history points or alerts. The first ever run sets
`trackingSince`; there are no "new" flags or alerts on that day.

## How it collects (polite by design)

- **Vacances Air Canada** (main source): anonymous guest token (same as the public site), then
  1. the promotions API (cached "from" prices per hotel and month, 2 adults) over rotating
     gateway / destination / month tasks, to see where the good hotels are and feed the 2-adult list;
  2. the live package search with the family occupancy on the best destinations per gateway:
     first re-checking the family deals already listed, then a 5-day grid (it shifts each run, so
     every departure day gets queried over 5 runs), then the neighbouring days that the ±2-day price
     strip shows as cheaper. A family price is only published when it came back from the live search
     for that exact day with 2 adults + 10 and 7 years.
- **Red Tag** (agency, sells Transat, Sunwing, Air Canada Vacations, WestJet, Sunquest...): one
  family search per chosen day and gateway over every non-Cuba sun destination (fresh session each
  search, 3-4 pages of 10), giving the exact family total, the real tour operator and a TrustYou score
  (/100, published /20 on the 0-5 scale, rule >= 80/100 with >= 200 reviews); the +/- 3 day per-star
  price grid and the per-hotel month calendars of the best family hotels feed the 2-adult list and
  pick the cheapest days to family-search on the next run.
- **Sunwing**: static `page-data.json` feed of featured offers (2 adults, no rating). Its booking
  engine is behind bot protection and is never requested; links point to it for a human.
- A bot challenge or 403 stops that source for the run (marked `ok: false`), never retried or bypassed.

## Output

`site/data/deals.json` — see the contract in `collector/lib/validate.mjs` (checked before every write;
the file is written atomically). Additions to the agreed shape: `deals[].history.lastSeen` and
`deals[].hotel.ratingSource` (`tripadvisor` | `trustyou` | null). `operator` is the real tour operator
(e.g. Transat Holidays for a Red Tag row), `source` the site the price came from.
The same hotel is recognised across sources (shared Softvoyage hotel id, else the name) and always
shows one name and destination; when two sources have the same hotel, gateway, day and party only
the cheaper row is listed (both stay in the history). A hotel without a score at one source borrows
the other source's score.
Family deals are those with a total ≤ 6000 $; adults2 deals are the best 300 by score. `byDay` gives the
cheapest qualifying price per departure day and gateway, even above 6000 $ for the family.

Score (0-100, `collector/lib/scoring.mjs`): 60 % price (vs. the median of comparable offers: same
party, star level and month; for the family also how far under the budget), 25 % reputation
(TripAdvisor score and review count), 15 % stars; +15 for a family total within the 5500 $ budget; −5 for buffer-week dates, −5 without a
rating. Alerts are newest first and, within a day, family first, then under-budget, new low, price drop.

## Add a source

1. Create `collector/sources/<id>.mjs` exporting `id`, `name`, `collect(ctx)` and `buildBookUrl(hotel, deal, cfg)`
   (interface documented at the top of `collector/sources/index.mjs`). `collect` gets an HTTP client
   already limited to its request budget and must return normalized offers.
2. Add it to the list in `collector/sources/index.mjs` and add `sources.<id> = { enabled: true, maxRequests: N }`
   in `collector/config.mjs`.
3. Filters, history, scoring, alerts and output need no change.
