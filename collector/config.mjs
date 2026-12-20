// Single place for every trip parameter, filter, budget and path used by the collector.
// Paths are relative to the project root (the folder that contains collector/), so the
// same config works on Windows (Task Scheduler) and Linux (GitHub Actions).

export const config = {
  // ---- The trip ---------------------------------------------------------------------
  nights: 7,
  minStars: 4,
  gateways: ['YUL', 'YQB'],
  window: {
    coreStart: '2027-07-01',
    coreEnd: '2027-08-14',
    bufferStart: '2027-06-24', // buffer week before (inCoreWindow = false)
    bufferEnd: '2027-08-21', // buffer week after (inCoreWindow = false)
  },
  family: { adults: 2, childAges: [10, 7], budget: 5500, maxShown: 5600 },
  parties: {
    family4: { adults: 2, childAges: [10, 7], size: 4 },
    adults2: { adults: 2, childAges: [], size: 2 },
  },
  // The whole group travels with the children, so adults-only resorts are dropped from the
  // adults2 list too. Set to false to show them.
  excludeAdultsOnly: true,

  // ---- Reputation ---------------------------------------------------------------------
  // When a TripAdvisor score exists it must be >= minRating with >= minReviews reviews.
  // Offers without any rating (Sunwing) are kept, but score lower and carry rating null.
  reputation: { minRating: 4.0, minReviews: 200 },

  // ---- Destinations -------------------------------------------------------------------
  // Allow / deny by country (French names, as published). Anything not in either list is
  // treated as unknown: excluded and logged.
  countries: {
    allow: [
      'Mexique', 'République dominicaine', 'Jamaïque', 'Bahamas', 'Aruba', 'Curaçao', 'Bonaire',
      'Sainte-Lucie', 'Grenade', 'Antigua-et-Barbuda', 'Barbade', 'Martinique', 'Guadeloupe',
      'Îles Turques-et-Caïques', 'Îles Caïmans', 'Saint-Vincent-et-les-Grenadines', 'Saint-Kitts-et-Nevis',
      'Saint-Martin', 'Porto Rico', 'Îles Vierges', 'Trinité-et-Tobago', 'Haïti',
      'Costa Rica', 'Panama', 'Belize', 'Honduras', 'Nicaragua', 'Guatemala', 'Salvador', 'Colombie',
    ],
    deny: ['Cuba', 'États-Unis', 'Bermudes', 'Hawaï', 'Canada', 'Europe', 'Portugal', 'Espagne',
      'France', 'Italie', 'Grèce', 'Royaume-Uni', 'Irlande', 'Maroc', 'Égypte', 'Turquie', 'Japon'],
  },
  // Airport code -> country for sources that only give an airport (Air Canada Vacations).
  airports: {
    CUN: 'Mexique', TQO: 'Mexique', CZM: 'Mexique', HUX: 'Mexique', PVR: 'Mexique', SJD: 'Mexique',
    ZIH: 'Mexique', MZT: 'Mexique', ACA: 'Mexique',
    PUJ: 'République dominicaine', POP: 'République dominicaine', LRM: 'République dominicaine',
    AZS: 'République dominicaine', SDQ: 'République dominicaine',
    MBJ: 'Jamaïque', KIN: 'Jamaïque', NAS: 'Bahamas', GGT: 'Bahamas', FPO: 'Bahamas',
    AUA: 'Aruba', CUR: 'Curaçao', BON: 'Bonaire', UVF: 'Sainte-Lucie', GND: 'Grenade',
    ANU: 'Antigua-et-Barbuda', BGI: 'Barbade', FDF: 'Martinique', PTP: 'Guadeloupe',
    PLS: 'Îles Turques-et-Caïques', GCM: 'Îles Caïmans', SVD: 'Saint-Vincent-et-les-Grenadines',
    SKB: 'Saint-Kitts-et-Nevis', SXM: 'Saint-Martin', SJU: 'Porto Rico', POS: 'Trinité-et-Tobago',
    LIR: 'Costa Rica', SJO: 'Costa Rica', PTY: 'Panama', BZE: 'Belize', RTB: 'Honduras',
    MGA: 'Nicaragua', CTG: 'Colombie',
    BDA: 'Bermudes', HNL: 'États-Unis', OGG: 'États-Unis', KOA: 'États-Unis', LIH: 'États-Unis',
    MCO: 'États-Unis', FLL: 'États-Unis', TPA: 'États-Unis', PBI: 'États-Unis', RSW: 'États-Unis',
    MIA: 'États-Unis', LAS: 'États-Unis',
    HAV: 'Cuba', VRA: 'Cuba', VAR: 'Cuba', CCC: 'Cuba', HOG: 'Cuba', SNU: 'Cuba', CYO: 'Cuba', SCU: 'Cuba', MZO: 'Cuba',
  },

  // ---- Politeness and budget ------------------------------------------------------------
  http: {
    maxRequests: 400, // whole run, all sources (override with --max-requests)
    maxRunMinutes: 28, // wall clock for the whole run; a source stops cleanly when its time is up
    minIntervalMs: 1600, // between two requests to the same host
    timeoutMs: 45000,
    retries: 2, // on network error / 5xx / 429 (never on a bot challenge)
    backoffMs: 4000,
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  },
  // Sources run one after the other in this order; each gets at most maxRequests of what is left.
  sources: {
    sunwing: { enabled: true, maxRequests: 25, maxMinutes: 3 },
    // Red Tag: only prices re-checked by its verification step (the site's "Continuer" button) are
    // published. A verification costs 2 requests (hotel page + verify) and 10-20 s.
    redtag: {
      enabled: true,
      maxRequests: 100,
      maxMinutes: 10,
      intervalMs: 2000,
      searchesPerGateway: 2, // new family searches per gateway and run (feed prices = candidates)
      pagesPerSearch: 3, // 10 rows per page, no server sort
      maxPagesPerSearch: 4, // a 4th page only if the 3rd still had family totals <= maxShown
      discoveryShare: 0.45, // share of the time/requests for the searches; the rest verifies the queue
      verifyPerSearch: 3, // best candidates verified in the search's own session
      verifyPerSession: 4, // queued deals of the same gateway and day verified in one session
      verifyIntervalMs: 10000, // at least 10 s between two verifications, as the site's own page enforces
      maxOptionsPerHotel: 2, // a 2nd room/operator option is verified when the 1st came back dearer
      reverifyDays: 1, // a published deal verified this many days ago goes first in the queue
      feedSlack: 200, // candidates up to maxShown + this (feed prices can also go down)
      ratioDays: 7, // verified/feed ratio of a hotel+operator corrects its other candidates this long
      candidateDays: 7, // a candidate not seen in a search for this long is forgotten
      maxCandidates: 400,
      crossCheckPerRun: 4, // published Air Canada Vacations family deals also verified here (cross-source price)
      crossCheckFreshDays: 2, // ... unless Red Tag verified that hotel and day this recently
    },
    aircanada: {
      enabled: true,
      maxRequests: 280,
      maxMinutes: 15,
      apiIntervalMs: 2000,
      promoCacheDays: 2, // rediscover promo ids from /fr/toutes-les-offres at most every 2 days
      promoShare: 0.3, // share of this source's budget for the cached promotions API
      emptyRetryDays: 7, // a gateway/destination/month with no qualifying hotel is skipped this long
      searchPairsPerGateway: 5, // live family search on the best N destinations per gateway
      gridStepDays: 5, // query every 5th day; alternateDates covers +/- 2 days
      refreshShare: 0.25, // live-search share for re-checking the published family deals
      gridShare: 0.55, // live-search share for the rotating date grid; the rest goes to follow-ups
      maxPagesPerSearch: 3, // 24 results per page
      crossCheckMax: 12, // live searches per run for published Red Tag family deals of hotels Air Canada Vacations sells
      crossCheckFreshDays: 2, // ... unless Air Canada Vacations priced that hotel and day this recently
    },
  },

  // ---- History, publication, alerts -------------------------------------------------------
  history: {
    pruneUnseenDays: 21, // forget a deal not seen for 3 weeks
    familyCap: 7000, // keep family history up to this total (published list stops at maxShown)
    adults2PerDay: 12, // keep the N cheapest adults2 offers per gateway/day each run
    maxSeriesPoints: 60, // trimmed in the output (the stored series is pruned with the deal)
  },
  publish: {
    maxAgeDays: 6, // a deal is listed if seen in the last N days (live search rotates)
    byDayMaxAgeDays: 7,
    adults2Max: 300,
  },
  flags: { dropPct: 0.03, dropAbs: 50, dropRecentDays: 7 },
  alerts: { keepDays: 14, dropPct: 0.05, dropAbs: 150 },

  // ---- Online evidence ("is this price low according to what is published online") ---------
  // See research/online-signals.md. Only signals found reliable are used:
  //  - cross-source: the same hotel, gateway, day and party priced by another source (Air Canada
  //    Vacations live search vs Red Tag price-verified total, Sunwing feed for 2 adults). Both
  //    prices are real published prices; the listed deal is the cheaper one.
  //  - deal sites: posts of YUL Deals (Atom feed) about a sun destination with travel possible in
  //    the trip window (general alert, no deal attached).
  // Not used (marketing noise): operators' "was"/"regular" prices (Air Canada Vacations wasPrice on
  // ~85 % of family results, 5-96 % off; Sunwing RegPrice on 100 % of offers; Red Tag wasPriceTaxin
  // is the same Air Canada figure passed through).
  online: {
    crossSource: {
      minEvidence: 50, // smaller gaps (e.g. the same package via an agency, +/- 20 $) are not shown
      alertMinAbs: 150, // alert when the other source is dearer by >= 150 $ ...
      alertMinPct: 0.03, // ... and by >= 3 % of its price
      maxAgeDays: 3, // the other price was observed in the last 3 days ...
      maxGapDays: 2, // ... and within 2 days of the listed price
      refireAbs: 150, // the same deal alerts again only if the gap grew by >= 150 $ since its last alert
    },
    // score nudge: +0.5 point per % cheaper than the dearest fresh other source, at most +3 (out of 100)
    scoreBonusPerPct: 0.5,
    scoreBonusMax: 3,
  },
  // Deal-curation sites read once per run (not price sources: they only raise general alerts).
  signals: {
    yuldeals: { enabled: true, maxRequests: 2, intervalMs: 5000, maxAgeDays: 30 },
  },

  // ---- Files -----------------------------------------------------------------------------
  paths: {
    out: 'site/data/deals.json',
    dataDir: 'data',
  },
};

export default config;
