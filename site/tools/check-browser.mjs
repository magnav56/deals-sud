#!/usr/bin/env node
// Vérification dans un vrai navigateur (Edge ou Chrome sans interface), sans dépendance :
// sert le site, ouvre plusieurs scénarios, relève les erreurs de console, les débordements
// horizontaux et prend des captures pleine page.
// Usage : node tools/check-browser.mjs <dossier-captures> [chemin-navigateur]
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const out = process.argv[2] || join(tmpdir(), 'deals-sud-captures');
const browser = process.argv[3] || [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find(existsSync);
if (!browser) { console.error('Aucun navigateur trouvé.'); process.exit(2); }
mkdirSync(out, { recursive: true });

const PORT = 8137, DBG = 9337;
const server = spawn(process.execPath, [join(here, 'serve.mjs'), String(PORT)], { stdio: 'ignore' });
const profile = join(out, '.profile');
const br = spawn(browser, ['--headless=new', `--remote-debugging-port=${DBG}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-extensions', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connect() {
  for (let i = 0; i < 50; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${DBG}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* pas encore prêt */ }
    await sleep(200);
  }
  throw new Error('Navigateur injoignable');
}

const ws = new WebSocket(await connect());
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0;
const pending = new Map();
const events = [];
ws.addEventListener('message', (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); } else events.push(msg);
});
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)));
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expr) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result.value;

await send('Page.enable');
await send('Runtime.enable');
await send('Log.enable');

const base = `http://localhost:${PORT}/`;
const scenarios = [
  { name: 'phone-family-light', w: 360, h: 780, mobile: true, url: '?party=family4', dark: false },
  { name: 'phone-family-dark', w: 390, h: 844, mobile: true, url: '?party=family4', dark: true },
  { name: 'phone-adults-light', w: 390, h: 844, mobile: true, url: '?party=adults2', dark: false },
  { name: 'desktop-family-light', w: 1280, h: 900, mobile: false, url: '?party=family4', dark: false },
  { name: 'desktop-adults-dark', w: 1280, h: 900, mobile: false, url: '?party=adults2', dark: true },
  ...(process.env.EXTRA ? JSON.parse(process.env.EXTRA) : []),
];

const report = [];
for (const s of scenarios) {
  events.length = 0;
  await send('Emulation.setDeviceMetricsOverride', { width: s.w, height: s.h, deviceScaleFactor: s.mobile ? 2 : 1, mobile: s.mobile });
  await send('Emulation.setTouchEmulationEnabled', { enabled: s.mobile });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: s.dark ? 'dark' : 'light' }] });
  await send('Page.navigate', { url: base + s.url });
  for (let i = 0; i < 50 && !(await evaluate('document.body && document.body.classList.contains("ready")')); i++) await sleep(100);
  await sleep(300);
  if (s.actions) for (const a of s.actions) { await evaluate(a); await sleep(400); }
  const info = await evaluate(`(() => {
    const vw = document.documentElement.clientWidth;
    const wide = [...document.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.right > vw + 0.5 || r.left < -0.5) && !e.closest('.sr-only, .skip'); })
      .slice(0, 5).map((e) => e.tagName + '.' + (e.getAttribute('class') || '') + ' ' + Math.round(e.getBoundingClientRect().right));
    const small = [...document.querySelectorAll('a, button, summary, label, input')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.height && r.height < 24 && !e.closest('.sr-only'); })
      .slice(0, 5).map((e) => e.tagName + '.' + (e.getAttribute('class') || '') + ' ' + Math.round(e.getBoundingClientRect().height));
    return { scrollW: document.documentElement.scrollWidth, vw, wide, small,
      cards: document.querySelectorAll('.card').length, alerts: document.querySelectorAll('.alerts li').length,
      chart: !!document.querySelector('svg.chart'), readout: document.querySelector('.readout')?.innerText.replace(/\\s+/g, ' ').slice(0, 160),
      empty: document.querySelector('#deal-list .empty')?.innerText.replace(/\\s+/g, ' ').slice(0, 200) || null,
      status: document.getElementById('status').hidden ? null : document.getElementById('status').innerText.replace(/\\s+/g, ' '),
      height: document.documentElement.scrollHeight };
  })()`);
  info.probe = s.probe ? await evaluate(s.probe) : undefined;
  const errors = events.filter((e) => e.method === 'Runtime.exceptionThrown' || (e.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(e.params.type)) || (e.method === 'Log.entryAdded' && ['error', 'warning'].includes(e.params.entry.level)))
    .map((e) => e.params.exceptionDetails?.exception?.description || e.params.exceptionDetails?.text || e.params.entry?.text || JSON.stringify(e.params.args?.map((a) => a.value)));
  // Captures en tranches (plus lisibles qu'une seule image très haute)
  const slice = s.mobile ? 1000 : 1200;
  for (let y = 0, k = 1; y < Math.min(info.height, 12000); y += slice, k++) {
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y, width: s.w, height: Math.min(slice, info.height - y), scale: 1 } });
    writeFileSync(join(out, `${s.name}-${k}.png`), Buffer.from(shot.data, 'base64'));
  }
  report.push({ name: s.name, ...info, errors });
}

console.log(JSON.stringify(report, null, 2));
ws.close();
br.kill();
server.kill();
await sleep(500);
try { rmSync(profile, { recursive: true, force: true }); } catch { /* le navigateur peut encore tenir le dossier */ }
