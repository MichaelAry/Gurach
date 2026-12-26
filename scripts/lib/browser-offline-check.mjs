// Local browser/service-worker check for PROD-16. Playwright is optional:
// callers may skip this check when browser binaries are not installed.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { request as httpsRequest } from 'node:https';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function startHarness({ port, proxyUrl, proxyCa, proxyConnectHost, proxyHost, workerScript }) {
  const target = new URL(proxyUrl);
  const connectHost = proxyConnectHost || target.hostname;
  const tlsHost = proxyHost || target.hostname;
  const hostHeader = target.host || tlsHost;
  const workerSource = readFileSync(workerScript);
  const server = createServer((incoming, outgoing) => {
    const url = new URL(incoming.url ?? '/', `https://127.0.0.1:${port}`);
    if (url.pathname === '/') {
      outgoing.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      outgoing.end(`<!doctype html><meta charset="utf-8"><title>PROD-16 local browser harness</title>
<script>
(async () => {
  try {
    for (const name of ['gurach-audio-v0', 'gurach-audio-v1']) {
      const old = await caches.open(name);
      await old.put('/__prod16_old_cache__', new Response('synthetic-old-cache'));
    }
    await navigator.serviceWorker.register('/audio-cache-worker.js', { scope: '/' });
  } catch (error) {
    document.title = 'SW-ERROR:' + error.message;
  }
})();
</script>
<p>Synthetic offline cache harness</p>`);
      return;
    }
    if (url.pathname === '/audio-cache-worker.js') {
      outgoing.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' });
      outgoing.end(workerSource);
      return;
    }
    if (url.pathname === '/favicon.ico') {
      outgoing.writeHead(204);
      outgoing.end();
      return;
    }
    // Same-origin facade over the actual HTTPS proxy (so Cache Storage stays
    // same-origin while HEAD/Range/bytes are served by real Nest through it).
    const headers = { ...incoming.headers, host: hostHeader };
    const upstream = httpsRequest({
      hostname: connectHost,
      port: target.port || 443,
      method: incoming.method,
      path: incoming.url,
      headers,
      servername: tlsHost,
      ...(proxyCa ? { ca: proxyCa, rejectUnauthorized: true } : { rejectUnauthorized: false }),
    }, (response) => {
      outgoing.writeHead(response.statusCode ?? 502, response.headers);
      response.pipe(outgoing);
    });
    upstream.on('error', () => {
      if (!outgoing.headersSent) outgoing.writeHead(502, { 'content-type': 'text/plain' });
      outgoing.end();
    });
    incoming.on('aborted', () => upstream.destroy());
    incoming.pipe(upstream);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${port}`,
      close: () => new Promise((done) => server.close(() => done())),
    }));
  });
}

function loadPlaywright() {
  try {
    const requireClient = createRequire(path.join(root, 'client/package.json'));
    try {
      return requireClient('playwright');
    } catch {
      return requireClient('@playwright/test');
    }
  } catch (error) {
    throw new Error(`SKIP: Playwright is not installed (${error.code ?? error.message})`);
  }
}

export async function runBrowserOfflineCheck({
  proxyUrl, proxyCa, proxyConnectHost, proxyHost, workerScriptPath, harnessPort, mediaPath, expectedBytes, triggerDeletion,
}) {
  const playwright = loadPlaywright();
  const chromium = playwright.chromium ?? playwright;
  if (!chromium?.launch) throw new Error('SKIP: Playwright Chromium is unavailable');
  const harness = await startHarness({ port: harnessPort, proxyUrl, proxyCa, proxyConnectHost, proxyHost, workerScript: workerScriptPath });
  let browser;
  try {
    try {
      browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    } catch (error) {
      throw new Error(`SKIP: Chromium launch failed: ${error.message}`);
    }
    const context = await browser.newContext({ ignoreHTTPSErrors: true, serviceWorkers: 'allow' });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await page.goto(`${harness.url}/`, { waitUntil: 'domcontentloaded' });
    // Wait with a bounded local timeout rather than an unbounded SW ready promise.
    const workerReady = await page.evaluate(async () => {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        const registration = await navigator.serviceWorker.getRegistration();
        if (registration?.active) {
          if (navigator.serviceWorker.controller) return true;
          await new Promise((resolve) => setTimeout(resolve, 100));
        } else {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      return Boolean(navigator.serviceWorker.controller);
    });
    if (!workerReady) {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.evaluate(async () => {
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
          const registration = await navigator.serviceWorker.getRegistration();
          if (registration?.active && navigator.serviceWorker.controller) return;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      });
    }
    const title = await page.title();
    if (title.startsWith('SW-ERROR:')) throw new Error(title);
    const oldCaches = await page.evaluate(async () => {
      const keys = await caches.keys();
      return keys.filter((name) => name.startsWith('gurach-audio-') && name !== 'gurach-audio-v2');
    });
    if (oldCaches.length !== 0) throw new Error(`PROD-17 service worker did not remove old cache versions: ${oldCaches.join(',')}`);
    const absoluteMediaUrl = `${harness.url}${mediaPath}`;
    await page.evaluate((url) => {
      navigator.serviceWorker.controller.postMessage({
        type: 'audio-lookahead', url, position: 0.2, duration: 2.4,
      });
    }, absoluteMediaUrl);
    const cacheKeysFor = () => page.evaluate(async (url) => {
      const cache = await caches.open('gurach-audio-v2');
      return (await cache.keys())
        .map((entry) => new URL(entry.url).searchParams.get('url'))
        .filter((value) => value === url).length;
    }, absoluteMediaUrl);
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline && (await cacheKeysFor()) === 0) await sleep(100);
    const cachedBlocks = await cacheKeysFor();
    if (cachedBlocks < 1) throw new Error('service worker did not cache any audio range block');

    const onlineWarm = await page.evaluate(async (url) => {
      const response = await fetch(url, { headers: { Range: 'bytes=0-99' } });
      const bytes = new Uint8Array(await response.arrayBuffer());
      return { status: response.status, range: response.headers.get('Content-Range'), cacheControl: response.headers.get('Cache-Control'), length: bytes.length, first: Array.from(bytes.slice(0, 8)) };
    }, absoluteMediaUrl);
    if (onlineWarm.status !== 206 || onlineWarm.length !== 100 || !String(onlineWarm.range).startsWith('bytes 0-99/') || onlineWarm.cacheControl !== 'no-store') {
      throw new Error(`online warmed range failed: ${JSON.stringify(onlineWarm)}`);
    }
    // PROD-17 worker must ignore non-audio private paths in postMessage.
    await page.evaluate(({ base, url }) => {
      navigator.serviceWorker.controller.postMessage({ type: 'audio-lookahead', url: `${base}/api/private`, position: 0, duration: 20 });
      navigator.serviceWorker.controller.postMessage({ type: 'audio-lookahead', url: `${base}/static/picture/private.png`, position: 0, duration: 20 });
      void url;
    }, { base: harness.url, url: absoluteMediaUrl });
    await sleep(150);
    const privateCached = await page.evaluate(async () => {
      const cache = await caches.open('gurach-audio-v2');
      return (await cache.keys()).map((entry) => new URL(entry.url).searchParams.get('url') ?? '').filter((url) => url.includes('/api/private') || url.includes('/static/picture/private.png'));
    });
    if (privateCached.length !== 0) throw new Error(`private paths entered Cache Storage: ${privateCached.join(',')}`);

    await context.setOffline(true);
    const offline1 = await page.evaluate(async (url) => {
      const response = await fetch(url, { headers: { Range: 'bytes=0-99' } });
      const bytes = new Uint8Array(await response.arrayBuffer());
      return { status: response.status, range: response.headers.get('Content-Range'), cacheControl: response.headers.get('Cache-Control'), length: bytes.length, bytes: Array.from(bytes) };
    }, absoluteMediaUrl);
    if (offline1.status !== 206 || offline1.length !== 100 || offline1.range !== onlineWarm.range || offline1.cacheControl !== 'no-store') {
      throw new Error(`offline cached range failed: status=${offline1.status} range=${offline1.range} len=${offline1.length} cc=${offline1.cacheControl}`);
    }
    if (expectedBytes && !Buffer.from(offline1.bytes).equals(expectedBytes.subarray(0, 100))) {
      throw new Error('offline cached bytes differ from real Nest media');
    }

    await triggerDeletion();
    const offlineAfterDelete = await page.evaluate(async (url) => {
      const response = await fetch(url, { headers: { Range: 'bytes=0-99' } });
      const bytes = new Uint8Array(await response.arrayBuffer());
      return { status: response.status, length: bytes.length, bytes: Array.from(bytes) };
    }, absoluteMediaUrl);
    if (offlineAfterDelete.status !== 206 || offlineAfterDelete.length !== 100) {
      throw new Error('saved offline bytes unexpectedly changed while browser was offline');
    }

    await context.setOffline(false);
    const onlineAfterDelete = await page.evaluate(async (url) => {
      const response = await fetch(url, { headers: { Range: 'bytes=0-99' } });
      await response.arrayBuffer().catch(() => undefined);
      return { status: response.status };
    }, absoluteMediaUrl);
    if (onlineAfterDelete.status !== 404) {
      throw new Error(`online request after deletion should be 404, got ${onlineAfterDelete.status}`);
    }
    const remaining = await cacheKeysFor();
    if (remaining !== 0) throw new Error(`stale cached blocks remain after online 404: ${remaining}`);
    const offlineAfterCleanup = await page.evaluate(async (url) => {
      try {
        const response = await fetch(url, { headers: { Range: 'bytes=0-99' } });
        await response.arrayBuffer().catch(() => undefined);
        return response.status;
      } catch {
        return 'network-error';
      }
    }, absoluteMediaUrl);
    if (![404, 'network-error'].includes(offlineAfterCleanup)) {
      throw new Error(`unexpected status after cache invalidation: ${offlineAfterCleanup}`);
    }
    return {
      detail: `SW17-compatible worker removed old caches, ignored private paths, cached ${cachedBlocks} block(s) with no-store; offline served saved bytes even after deletion; first online request invalidated cache with 404; subsequent offline=${offlineAfterCleanup}`,
    };
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    await harness.close();
  }
}
