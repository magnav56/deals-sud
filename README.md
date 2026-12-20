# deals-sud

Petit site personnel qui liste les meilleurs forfaits tout inclus dans le sud pour l'été 2027,
au départ de Montréal (YUL) et de Québec (YQB), pour la famille (2 adultes + enfants de 10 et 7 ans,
budget 5500 $, affichage jusqu’à 5600 $) et pour 2 adultes.

## Folders

| Folder | What it is |
|---|---|
| `collector/` | Node.js price collector (no npm dependencies). `run.mjs` is the only entry point. |
| `collector/config.mjs` | Every trip parameter: dates, nights, stars, reputation rule, countries allowed/denied, gateways, family, request budget, paths. |
| `collector/sources/` | One adapter per source (`sunwing.mjs`, `redtag.mjs`, `aircanada.mjs`) plus the registry `index.mjs`. |
| `collector/signals/` | Deal-curation sites read for general alerts (`yuldeals.mjs`), plus the registry `index.mjs`. |
| `collector/lib/` | Pure logic: dates, filters, history/flags/alerts, online evidence (`online.mjs`), scoring, same-hotel matching across sources, output validation, file writing. |
| `collector/tests/` | `node --test` tests with fixtures (no network). |
| `collector/tools/verify-links.mjs` | Optional spot-check: opens a few booking links (Air Canada API; Red Tag search + its price verification step) and compares hotel, day, occupancy and price. |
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
node collector/tools/verify-links.mjs data/deals.dev.json   # ~15 live requests
```

Other options: `--data-dir path` (state folder, default `data/`), `--today YYYY-MM-DD` (override the
observation day, for testing), `--quiet`.

A run takes about 20-25 minutes with the default budget (400 requests: Sunwing ~18, Red Tag up to 100
within 10 minutes, Air Canada ~280; sequential, at least 1.6 s between requests to the same host, 2 s on
the Air Canada API and on Red Tag). Wall-clock guards: each source has a time limit (`maxMinutes`) and
the run stops issuing requests after 27 minutes (`http.maxRunMinutes` 28), then writes what it has. Logs go to stderr. Exit code: 0 if at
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
- **Red Tag** (agency, sells Transat, Sunwing, Air Canada Vacations, WestJet, Sunquest...). Its search
  results are a cached feed: on 2026-12-19 Sunquest packages came back up to +43 % (e.g. 5 001 $ shown,
  7 188 $ at booking) when Red Tag's own "Continuer" button re-priced them, while Transat, Sunwing,
  WestJet and Air Canada packages moved by 0 to ±2 %. So **only verified Red Tag prices are published**:
  1. a few family searches per run (2 per gateway, every non-Cuba sun destination, fresh session,
     3-4 pages of 10) give *candidates*: feed totals, real tour operator, TrustYou score (/100,
     published /20 on the 0-5 scale, rule >= 80/100 with >= 200 reviews). Candidates stay in
     `state.json` (`sources.redtag.cand`) and are never published;
  2. each candidate worth listing is verified exactly as the site does when you click "Continuer":
     hotel page (`search/hotel?sid&hotel_id`, every room/operator option) then
     `verify/ajaxvfresults?sid&hotel_id&rid=<option>`, which returns the live total for 2 adults +
     10 and 7 years (2 requests, 10-20 s). It stops there: no payment page, no booking or hold, no
     personal data. A 2nd option is tried when the 1st came back dearer. That verified total is the
     price stored, published, used for history, `byDay` and alerts;
  3. order of verification: published Red Tag deals not verified today, then the best date of
     each hotel, then the next dates (a hotel+operator whose verified price came back much higher has
     its other feed prices corrected before ranking); the rest rotates over the next runs, grouped
     by gateway and day (1 search page opens a session for several hotels);
  4. a deal whose options are no longer sold is removed at once (history, alerts, `byDay`).
  Red Tag no longer feeds the 2-adult list (its calendars and +/- 3 day grid are feed prices too,
  e.g. 3 004 $ shown, 5 131 $ verified); the grid only picks the cheap days to search. The site shows
  "prix vérifié le …" on Red Tag cards. A one-time migration (`redtag-verified-only`, recorded in
  `history.migrations`) removed the Red Tag prices stored before this change.
- **Sunwing**: static `page-data.json` feed of featured offers (2 adults, no rating). Its booking
  engine is behind bot protection and is never requested; links point to it for a human.
- A bot challenge or 403 stops that source for the run (marked `ok: false`), never retried or bypassed.
- **Cross-checks** (for the online comparison below): Air Canada Vacations also prices, for the exact
  hotel and day, up to 12 published Red Tag family deals whose hotel it sells (1 request each); Red Tag
  verifies up to 4 published Air Canada Vacations family deals whose hotel it sells. A hotel and day
  priced by that source in the last 2 days is skipped.
- **YUL Deals** (deal-curation site, not a price source): its Atom feed is read once per run
  (`www.yuldeals.com/atom/1`, robots.txt allows it with a 5 s crawl-delay).

## Online alerts (what is published online, not only our history)

Researched in `research/online-signals.md`. Only two signals turned out reliable:
- **Same package cheaper than elsewhere** (`online-cross-source`): the same hotel, gateway, day and
  party priced by another source (Air Canada Vacations live search vs Red Tag *verified* price; Sunwing
  feed for 2 adults). The listed deal carries `online[]` evidence when the other source is dearer by
  ≥ 50 $ (both prices seen in the last 3 days, within 2 days of each other); it alerts when the gap is
  ≥ 150 $ **and** ≥ 3 %. It alerts once, and again only if the gap grows by ≥ 150 $. Score: +0.5 per
  % of gap, at most +3.
- **Deal posted by YUL Deals** (`online-deal-site`, no deal attached): a post about a sun destination
  (never Cuba) whose travel months overlap June-August 2027; alert on the day it first appears.
  Mostly flight-only deals: the message says so.
Not used, because they are marketing: the operators' "was"/"regular" prices (Air Canada Vacations on
80 % of family results, 5-96 % off, never seen as a real earlier price; Sunwing on 100 % of offers;
Red Tag only passes Air Canada's through). No online "typical price" for packages could be reached
without bypassing bot protection or robots.txt. Thresholds are in `config.online` / `config.signals`.
Facts already alerted are kept in `history.onlineFacts` (`d` last alert day, `l` last day true,
`s` gap); they expire 14 days after they stop being true, like the alerts.

## Output

`site/data/deals.json` — see the contract in `collector/lib/validate.mjs` (checked before every write;
the file is written atomically). Additions to the agreed shape: `deals[].history.lastSeen` and
`deals[].hotel.ratingSource` (`tripadvisor` | `trustyou` | null), optional `deals[].online` =
`[{ kind: 'cross-source', source, sourceId, referencePrice, savings, pct, url, seenAt }]` (the same package
at a dearer source, largest gap first), and on alerts optional `url` / `source`; `dealId` is null only
for `online-deal-site` alerts. `operator` is the real tour operator
(e.g. Transat Holidays for a Red Tag row), `source` the site the price came from. For Red Tag,
`history.lastSeen` is the day of the last price verification.
The same hotel is recognised across sources (shared Softvoyage hotel id, else the name) and always
shows one name and destination; when two sources have the same hotel, gateway, day and party only
the cheaper row is listed (both stay in the history). A hotel without a score at one source borrows
the other source's score.
Family deals are those with a total ≤ 5600 $; adults2 deals are the best 300 by score. `byDay` gives the
cheapest qualifying price per departure day and gateway, even above 5600 $ for the family.

Score (0-100, `collector/lib/scoring.mjs`): 60 % price (vs. the median of comparable offers: same
party, star level and month; for the family also how far under the budget), 25 % reputation
(TripAdvisor score and review count), 15 % stars; +15 for a family total within the 5500 $ budget; −5 for buffer-week dates, −5 without a
rating; up to +3 when the same package is dearer at another source (see Online alerts). Alerts are newest
first and, within a day, family first, then under-budget, new low, price drop, cheaper than elsewhere,
then deal-site posts. The site shows the 4 newest alerts with at least 2 online ones when there are any
("Voir les N alertes" for the rest).

## Add a source

1. Create `collector/sources/<id>.mjs` exporting `id`, `name`, `collect(ctx)` and `buildBookUrl(hotel, deal, cfg)`
   (interface documented at the top of `collector/sources/index.mjs`). `collect` gets an HTTP client
   already limited to its request budget and must return normalized offers.
2. Add it to the list in `collector/sources/index.mjs` and add `sources.<id> = { enabled: true, maxRequests: N }`
   in `collector/config.mjs`.
3. Filters, history, scoring, alerts and output need no change.
