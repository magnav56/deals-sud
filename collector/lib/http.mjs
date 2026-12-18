// Polite HTTP client shared by all sources:
//  - hard request budget for the whole run (every attempt counts, retries included)
//  - strictly sequential use (callers await each request), minimum interval per host
//  - browser-like User-Agent, timeout, a couple of retries with backoff on network errors/5xx/429
//  - bot challenges (DataDome, Incapsula, Cloudflare, plain 403) are never retried or bypassed:
//    they throw ChallengeError and the source is marked failed for the run.

export class BudgetExceeded extends Error {
  constructor() { super('request budget exhausted'); this.name = 'BudgetExceeded'; }
}
export class ChallengeError extends Error {
  constructor(msg) { super(msg); this.name = 'ChallengeError'; }
}
export class HttpError extends Error {
  constructor(status, url, body) { super(`HTTP ${status} ${url}${body ? ` :: ${body.slice(0, 200)}` : ''}`); this.status = status; this.name = 'HttpError'; }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const CHALLENGE_RE = /captcha-delivery|datadome|incapsula|_incap_|cf-chl|challenge-platform|attention required|please enable js|are you a robot|access denied/i;

export class HttpClient {
  constructor({ maxRequests = 300, minIntervalMs = 1500, timeoutMs = 45000, retries = 2, backoffMs = 4000, userAgent, log = () => {}, fetchImpl = globalThis.fetch } = {}) {
    Object.assign(this, { maxRequests, minIntervalMs, timeoutMs, retries, backoffMs, userAgent, log, fetchImpl });
    this.used = 0;
    this.lastByHost = new Map();
    this.intervalByHost = new Map();
    this.byHost = {};
  }
  get remaining() { return Math.max(0, this.maxRequests - this.used); }
  setHostInterval(host, ms) { this.intervalByHost.set(host, ms); }

  /**
   * A view of this client limited to `n` more requests and, optionally, a wall-clock deadline
   * (epoch ms) after which it behaves as if the budget were spent. Used to give each source its share.
   */
  limited(n, deadline = Infinity) {
    const parent = this;
    const cap = this.used + Math.min(n, this.remaining);
    const over = () => parent.used >= cap || Date.now() >= deadline;
    return {
      get remaining() { return Date.now() >= deadline ? 0 : Math.max(0, Math.min(cap - parent.used, parent.remaining)); },
      get used() { return parent.used; },
      setHostInterval: (h, ms) => parent.setHostInterval(h, ms),
      request: (url, opts) => { if (over()) throw new BudgetExceeded(); return parent.request(url, opts); },
      json: (url, opts) => { if (over()) throw new BudgetExceeded(); return parent.json(url, opts); },
      text: (url, opts) => { if (over()) throw new BudgetExceeded(); return parent.text(url, opts); },
    };
  }

  async #wait(host) {
    const gap = this.intervalByHost.get(host) ?? this.minIntervalMs;
    const last = this.lastByHost.get(host) ?? 0;
    const wait = last + gap - Date.now();
    if (wait > 0) await sleep(wait);
  }

  /** Returns { status, headers, body (string), ms }. Throws on budget, challenge, or final failure. */
  async request(url, { headers = {}, accept = '*/*', method = 'GET', body, redirect = 'follow' } = {}) {
    const host = new URL(url).host;
    let lastErr;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      if (this.used >= this.maxRequests) throw new BudgetExceeded();
      await this.#wait(host);
      this.used++;
      this.byHost[host] = (this.byHost[host] ?? 0) + 1;
      const t0 = Date.now();
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
      try {
        const r = await this.fetchImpl(url, {
          headers: { 'User-Agent': this.userAgent, Accept: accept, 'Accept-Language': 'fr-CA,fr;q=0.9,en;q=0.8', ...headers },
          signal: ctrl.signal,
          method,
          body,
          redirect,
        });
        const text = await r.text();
        const ms = Date.now() - t0;
        this.lastByHost.set(host, Date.now());
        this.log(`${r.status} ${ms}ms ${url.length > 160 ? url.slice(0, 160) + '…' : url}`);
        if (r.status === 403 || (r.status === 429 && CHALLENGE_RE.test(text)) || (r.status >= 400 && CHALLENGE_RE.test(text.slice(0, 5000)))) {
          throw new ChallengeError(`bot protection / forbidden (${r.status}) on ${host}`);
        }
        // an interstitial challenge served with 200 (small HTML page, no real content)
        if (r.status === 200 && text.length < 20000 && /<html/i.test(text) && /_Incapsula_Resource|captcha-delivery|cf-chl|challenge-platform|Request unsuccessful/i.test(text)) {
          throw new ChallengeError(`bot challenge page on ${host}`);
        }
        if (r.status === 429 || r.status >= 500) { lastErr = new HttpError(r.status, url, text); }
        else if (r.status >= 400) throw new HttpError(r.status, url, text);
        else return { status: r.status, headers: r.headers, body: text, ms };
      } catch (e) {
        this.lastByHost.set(host, Date.now());
        if (e instanceof ChallengeError || e instanceof HttpError && e.status < 500 && e.status !== 429) throw e;
        lastErr = e.name === 'AbortError' ? new Error(`timeout after ${this.timeoutMs} ms: ${url}`) : e;
        this.log(`  attempt ${attempt + 1} failed: ${lastErr.message}`);
      } finally {
        clearTimeout(timer);
      }
      if (attempt < this.retries) await sleep(this.backoffMs * (attempt + 1));
    }
    throw lastErr;
  }

  async json(url, opts = {}) {
    const r = await this.request(url, { accept: 'application/json', ...opts });
    try { return JSON.parse(r.body); } catch { throw new Error(`invalid JSON from ${url}`); }
  }
  async text(url, opts = {}) {
    return (await this.request(url, { accept: 'text/html,application/xhtml+xml', ...opts })).body;
  }
}
