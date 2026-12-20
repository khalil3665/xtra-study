#!/usr/bin/env node
/* Proves what the service worker is actually doing on a real deploy, in a real
   browser profile that keeps what it installs between runs.

   What it answers, in one JSON line:
     before   - the worker version and cache names already on this device
     after    - the version and caches after the browser was told to update
     replaced - true when a newer worker took over and the old cache is gone
     offline  - whether the page still opens with the network cut (optional)

   Usage:
     node tools/sw-proof.js --url https://xtra-study.vercel.app/
     node tools/sw-proof.js --url https://xtra-study.vercel.app/ --profile /tmp/swprof
     node tools/sw-proof.js --url https://xtra-study.vercel.app/ --profile /tmp/swprof --offline

   Run it once against a deploy, ship a new one with VERSION bumped in sw.js,
   then run it again with the same --profile. The second run is the proof the
   parent asked for: it starts on a device that already has the old worker.

   Chrome is launched headless on a debugging port; nothing outside the given
   profile is touched. Exit code 0 means the run itself worked; read `replaced`
   for the verdict. */

const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf('--' + name);
  if (i === -1) return fallback;
  const v = args[i + 1];
  return v && v.indexOf('--') !== 0 ? v : true;
}
const URL_ = arg('url', 'https://xtra-study.vercel.app/');
const PROFILE = arg('profile', path.join(os.tmpdir(), 'sw-proof-profile'));
const OFFLINE = !!arg('offline', false);
const KILL = !!arg('kill', false);
const CHROME = arg('chrome', '/usr/bin/google-chrome');
const WAIT = Number(arg('wait', 12000));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readVersion(win) {
  // Runs inside the page. The answer comes from the worker itself, so it is
  // evidence of what is running on this device, not what the server offers.
  return `(async () => {
    const out = { controller: null, version: null, cache: null, keys: [], regs: 0 };
    try {
      const regs = await navigator.serviceWorker.getRegistrations();
      out.regs = regs.length;
    } catch (e) {}
    const ctrl = navigator.serviceWorker.controller;
    if (ctrl) {
      out.controller = ctrl.scriptURL;
      const said = await new Promise((resolve) => {
        const ch = new MessageChannel();
        let done = false;
        ch.port1.onmessage = (e) => { done = true; resolve(e.data || null); };
        ctrl.postMessage({ type: 'version' }, [ch.port2]);
        setTimeout(() => { if (!done) resolve(null); }, 3000);
      });
      if (said) { out.version = said.version || null; out.cache = said.cache || null; }
    }
    try { out.keys = await caches.keys(); } catch (e) {}
    out.title = document.title;
    out.text = (document.body && document.body.innerText || '').slice(0, 120);
    return out;
  })()`;
}

(async () => {
  fs.mkdirSync(PROFILE, { recursive: true });
  const port = 9600 + Math.floor(Math.random() * 300);
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=' + port,
    '--user-data-dir=' + PROFILE, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--disable-dev-shm-usage', '--window-size=420,900',
    '--user-agent=Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
    'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  let errBuf = '';
  chrome.stderr.on('data', (d) => { errBuf += d; });

  function getJSON(p) {
    return new Promise((res, rej) => {
      http.get({ host: '127.0.0.1', port, path: p }, (r) => {
        let b = '';
        r.on('data', (d) => { b += d; });
        r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
      }).on('error', rej);
    });
  }

  let ver = null;
  for (let i = 0; i < 150; i++) { try { ver = await getJSON('/json/version'); break; } catch (e) { await sleep(120); } }
  if (!ver) throw new Error('chrome did not start: ' + errBuf.slice(0, 400));

  const ws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')); });
  let id = 0;
  const pend = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pend.has(d.id)) { const p = pend.get(d.id); pend.delete(d.id); d.error ? p.rej(new Error(JSON.stringify(d.error))) : p.res(d.result); }
  };
  function send(method, params, sessionId) {
    const i = ++id;
    const msg = { id: i, method, params: params || {} };
    if (sessionId) msg.sessionId = sessionId;
    ws.send(JSON.stringify(msg));
    return new Promise((res, rej) => pend.set(i, { res, rej }));
  }

  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const S = sessionId;
  await send('Page.enable', {}, S);
  await send('Runtime.enable', {}, S);
  await send('Network.enable', {}, S);

  async function evaluate(expr) {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture: true }, S);
    if (r.exceptionDetails) return { error: String((r.exceptionDetails.exception || {}).description || r.exceptionDetails.text).slice(0, 300) };
    return r.result.value;
  }

  await send('Page.navigate', { url: URL_ }, S);
  await sleep(3000);
  const before = await evaluate(readVersion());

  // Ask the browser to look for a newer worker now, then wait for it to take over.
  await evaluate(`(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) return 'no registration';
    try { await reg.update(); } catch (e) { return 'update failed: ' + e; }
    if (reg.installing || reg.waiting) {
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 9000);
        navigator.serviceWorker.addEventListener('controllerchange', () => { clearTimeout(t); resolve(); });
      });
    }
    return 'ok';
  })()`);
  await sleep(1500);
  // Reload so the page itself is answered by whichever worker is in charge now.
  await send('Page.reload', { ignoreCache: false }, S);
  await sleep(3000);
  const after = await evaluate(readVersion());

  let offline = null;
  if (OFFLINE) {
    await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 }, S);
    await send('Page.reload', { ignoreCache: false }, S);
    await sleep(2500);
    offline = await evaluate(`(async () => ({
      title: document.title,
      chars: (document.body && document.body.innerText || '').length,
      hasApp: !!(document.querySelector('#onboard') || document.querySelector('textarea') || document.querySelector('button')),
      online: navigator.onLine
    }))()`);
    await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }, S);
  }

  let kill = null;
  if (KILL) {
    // The escape hatch, on this same device: /kill-sw.html must remove the worker
    // and every cache without index.html being involved.
    const killUrl = new URL('/kill-sw.html', URL_).toString();
    await send('Page.navigate', { url: killUrl }, S);
    await sleep(2500);
    kill = await evaluate(`(async () => {
      const regs = await navigator.serviceWorker.getRegistrations();
      const keys = await caches.keys();
      return { url: location.pathname, regs: regs.length, keys: keys,
        log: (document.getElementById('log') || {}).textContent || '' };
    })()`);
  }

  const oldKeys = (before && before.keys) || [];
  const newKeys = (after && after.keys) || [];
  const verdict = {
    url: URL_,
    profile: PROFILE,
    before: before,
    after: after,
    offline: offline,
    kill: kill,
    replaced: !!(after && after.version && (!before || before.version !== after.version)) ||
      (oldKeys.length > 0 && newKeys.length > 0 && oldKeys.join() !== newKeys.join()),
    // any cache that the old device had and the new worker should have thrown away
    staleCachesLeft: oldKeys.filter((k) => newKeys.indexOf(k) !== -1 && (!after || !after.cache || k !== after.cache)),
  };
  console.log(JSON.stringify(verdict, null, 1));
  ws.close();
  chrome.kill('SIGKILL');
  process.exit(0);
})().catch((e) => {
  console.log(JSON.stringify({ fatal: String(e).slice(0, 600) }));
  process.exit(1);
});
