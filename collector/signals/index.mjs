// Registry of deal-site signals, read after the price sources. A signal is a module exporting
//   id, name
//   collect({ http, cfg, state, log, day }) -> { posts, stats }
// posts = [{ sourceId, source, id, url, message, ... }] currently kept for the trip; they become
// general alerts ("online-deal-site", no deal attached) on the day they are first seen.
// Each signal has cfg.signals.<id> = { enabled, maxRequests, ... }.

import * as yuldeals from './yuldeals.mjs';

export const signals = [yuldeals];
