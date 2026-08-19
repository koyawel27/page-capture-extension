// End-to-end test harness: serves fixtures + report endpoint on loopback, launches
// headless Chromium (Edge) with the test extension build, opens the runner page via
// the DevTools HTTP endpoint, and prints the reported results.
//
// Usage: node tools/e2e/run-e2e.js
// Requires Microsoft Edge or Chrome (see BROWSER_CANDIDATES).

import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { spawn, execSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildTestExtension, ROOT } from './build-test-extension.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ARTIFACTS = join(ROOT, 'tests', 'e2e', '.artifacts');
const FIXTURES = join(ROOT, 'tests', 'fixtures');

const BROWSER_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findBrowser() {
  for (const candidate of BROWSER_CANDIDATES) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error('No Chromium browser found for e2e (looked for Edge and Chrome).');
}

function startFixtureServer() {
  let reportResolver = null;
  const reportPromise = new Promise((resolve) => (reportResolver = resolve));
  /** Set by main() once the browser is up; handles POST /signal actions. */
  let signalHandler = null;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');

    if (url.pathname === '/report' && req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      res.writeHead(204).end();
      reportResolver(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      return;
    }

    if (url.pathname === '/signal' && req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      let reply = { ok: false, error: 'no signal handler (browser not ready)' };
      try {
        reply = signalHandler ? await signalHandler(JSON.parse(Buffer.concat(chunks).toString('utf8'))) : reply;
      } catch (err) {
        reply = { ok: false, error: err?.message ?? String(err) };
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
      return;
    }

    // Serve /fixture/<name> from tests/fixtures (path traversal guarded).
    if (url.pathname.startsWith('/fixture/')) {
      const rel = url.pathname.slice('/fixture/'.length).replace(/\.\./g, '');
      const file = join(FIXTURES, rel);
      if (!file.startsWith(FIXTURES)) {
        res.writeHead(403).end();
        return;
      }
      try {
        const body = await readFile(file);
        res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
        res.end(body);
      } catch {
        res.writeHead(404).end('fixture not found');
      }
      return;
    }

    res.writeHead(404).end('not found');
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, port: server.address().port, reportPromise, setSignalHandler: (fn) => (signalHandler = fn) }),
    );
  });
}

/** Terminate the extension service worker via the browser-level CDP endpoint. */
async function killServiceWorker(cdpPort) {
  const isOurSW = (t) => t.type === 'service_worker' && t.url.includes('src/background/service-worker.js');
  const swListed = async () => (await cdpJson(cdpPort, '/json/list')).some(isOurSW);

  let sw = (await cdpJson(cdpPort, '/json/list')).find(isOurSW);
  if (!sw) {
    // Already terminated (e.g., idle-killed) — the next message spawns a fresh
    // worker with empty globals, which is precisely the restart under test.
    console.log('[e2e] service worker already terminated before kill');
    return { ok: true, note: 'already terminated' };
  }

  const version = await cdpJson(cdpPort, '/json/version');
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('browser websocket connect failed'));
  });
  let msgId = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++msgId;
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });

  try {
    // closeTarget can be deferred while the worker finishes pending work, the
    // DevTools target list can lag the actual shutdown, and the worker can be
    // replaced with a new target between our list and the close — so verify
    // patiently and retry with a fresh target id instead of racing a grace period.
    let workerGone = false;
    for (let attempt = 0; attempt < 2 && !workerGone; attempt++) {
      const reply = await send('Target.closeTarget', { targetId: sw.id });
      if (reply.error) {
        // "No target with given id" == the target was already destroyed: desired state.
        if (!/No target with given id/i.test(reply.error.message)) {
          return { ok: false, error: reply.error.message };
        }
      }
      for (let i = 0; i < 20 && !workerGone; i++) {
        await sleep(500);
        workerGone = !(await swListed());
      }
      if (!workerGone) {
        sw = (await cdpJson(cdpPort, '/json/list')).find(isOurSW); // retry with fresh id
        if (!sw) workerGone = true;
      }
    }
    console.log(`[e2e] service-worker kill: workerGone=${workerGone}`);
    if (!workerGone) return { ok: false, error: 'service worker survived repeated Target.closeTarget' };
    return { ok: true };
  } finally {
    ws.close();
  }
}

function launchBrowser(browserPath, extDir, userDataDir) {
  const args = [
    '--headless=new',
    '--disable-gpu',
    // This managed Windows environment cannot initialize the sandboxed GPU
    // process; the test-only headless browser needs the normal renderer/CDP
    // path, so disable the sandbox instead of using in-process GPU mode.
    '--no-sandbox',
    '--no-first-run',
    '--no-default-browser-check',
    // Reduce Edge first-run noise (a mid-run sync-consent tab steals tab activation
    // and shifts viewport height; the harness also sweeps edge:// tabs below).
    '--disable-sync',
    '--disable-component-update',
    `--user-data-dir=${userDataDir}`,
    `--disable-extensions-except=${extDir}`,
    `--load-extension=${extDir}`,
    '--window-size=1200,800',
    '--remote-debugging-port=0',
    'about:blank',
  ];
  const child = spawn(browserPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });

  return new Promise((resolve, reject) => {
    let cdpPort = null;
    const timer = setTimeout(() => reject(new Error('browser did not expose a DevTools port')), 30000);
    child.stderr.on('data', (chunk) => {
      const match = String(chunk).match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/);
      if (match && !cdpPort) {
        cdpPort = Number(match[1]);
        clearTimeout(timer);
        resolve({ child, cdpPort });
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`browser exited early with code ${code}`));
    });
  });
}

async function cdpJson(cdpPort, path, method = 'GET') {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`http://127.0.0.1:${cdpPort}${path}`, { method, signal: controller.signal });
    if (!res.ok) throw new Error(`CDP ${method} ${path} -> ${res.status} ${await res.text()}`);
    return res.json();
  } finally {
    clearTimeout(timeout);
  }
}

async function waitForExtension(cdpPort) {
  // Edge bundles its own extensions, so match OUR service worker by its unique path
  // instead of grabbing the first chrome-extension:// target.
  const marker = '/src/background/service-worker.js';
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const targets = await cdpJson(cdpPort, '/json/list');
      const found = targets.find((t) => typeof t.url === 'string' && t.url.includes(marker));
      if (found) return new URL(found.url).host;
    } catch {
      /* browser not ready yet */
    }
    await sleep(500);
  }
  throw new Error('PageCapture service worker target never appeared in CDP target list');
}

/** Create a page target via the browser-level CDP WebSocket. */
async function cdpCreateTarget(cdpPort, targetUrl) {
  const version = await cdpJson(cdpPort, '/json/version');
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('CDP websocket connect timed out')), 5000);
    ws.onopen = () => { clearTimeout(timeout); resolve(); };
    ws.onerror = () => { clearTimeout(timeout); reject(new Error('CDP websocket connect failed')); };
  });
  let msgId = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++msgId;
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP command timed out: ${method}`));
      }, 5000);
      pending.set(id, (message) => { clearTimeout(timeout); resolve(message); });
      ws.send(JSON.stringify({ id, method, params }));
    });
  try {
    const created = await send('Target.createTarget', { url: targetUrl });
    if (created.error) throw new Error(`Target.createTarget error: ${created.error.message}`);
    if (!created.result?.targetId) throw new Error('Target.createTarget returned no target id');
    const activated = await send('Target.activateTarget', { targetId: created.result.targetId });
    if (activated.error) throw new Error(`Target.activateTarget error: ${activated.error.message}`);
    return created.result.targetId;
  } finally {
    ws.close();
  }
}

async function openRunnerPage(cdpPort, runnerUrl) {
  // Sweep Edge first-run tabs (sync-consent dialog etc.) that steal tab activation.
  await closeInterferenceTabs(cdpPort);

  // Target.createTarget preserves chrome-extension:// URLs in headless Edge;
  // navigating the initial about:blank page can return ERR_BLOCKED_BY_CLIENT.
  await cdpCreateTarget(cdpPort, runnerUrl);

  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const list = await cdpJson(cdpPort, '/json/list');
    if (list.some((t) => t.url.includes('runner.html'))) break;
    await sleep(500);
  }
  await sleep(2000); // let late first-run tabs appear
  await closeInterferenceTabs(cdpPort);
  const list = await cdpJson(cdpPort, '/json/list');
  if (!list.some((t) => t.url.includes('runner.html'))) {
    throw new Error('runner.html target never appeared after Target.createTarget');
  }
}

/** Close first-run/browser UI tabs that steal focus from the fixture tabs. */
async function closeInterferenceTabs(cdpPort) {
  let targets;
  try {
    targets = await cdpJson(cdpPort, '/json/list');
  } catch {
    return;
  }
  const noisy = targets.filter((t) => t.type === 'page' && /^edge:\/\//i.test(t.url ?? ''));
  if (noisy.length === 0) return;

  const version = await cdpJson(cdpPort, '/json/version');
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('browser websocket connect failed'));
  });
  let msgId = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++msgId;
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });
  try {
    for (const target of noisy) {
      const reply = await send('Target.closeTarget', { targetId: target.id });
      console.log(`[e2e] closed interference tab ${target.url}: ${reply.error ? reply.error.message : 'ok'}`);
    }
  } finally {
    ws.close();
  }
}

async function main() {
  console.log('[e2e] building test extension...');
  const extDir = buildTestExtension();

  console.log('[e2e] starting fixture server...');
  const { server, port, reportPromise, setSignalHandler } = await startFixtureServer();
  console.log(`[e2e] fixtures at http://127.0.0.1:${port}/fixture/`);

  const browserPath = findBrowser();
  const userDataDir = mkdtempSync(join(tmpdir(), 'pagecapture-e2e-'));
  console.log(`[e2e] launching ${browserPath} (headless)...`);
  const { child, cdpPort } = await launchBrowser(browserPath, extDir, userDataDir);
  console.log(`[e2e] DevTools on port ${cdpPort}`);
  setSignalHandler(async (body) => {
    if (body?.action === 'kill-sw') return killServiceWorker(cdpPort);
    return { ok: false, error: `unknown action ${body?.action}` };
  });

  let exitCode = 0;
  try {
    const id = await waitForExtension(cdpPort);
    console.log(`[e2e] extension loaded: ${id}`);

    const runnerUrl =
      `chrome-extension://${id}/src/e2e/runner.html?` +
      new URLSearchParams({ base: `http://127.0.0.1:${port}/fixture/`, report: `http://127.0.0.1:${port}/report` });
    await openRunnerPage(cdpPort, runnerUrl);
    console.log('[e2e] runner page opened; waiting for report (up to 5 min)...');

    // Diagnostics: confirm the runner target exists and stays alive.
    for (let i = 0; i < 3; i++) {
      await sleep(2000);
      try {
        const targets = await cdpJson(cdpPort, '/json/list');
        const runner = targets.find((t) => t.url.includes('runner.html'));
        console.log(`[e2e] targets now: ${targets.map((t) => t.type + ':' + t.url.slice(0, 80)).join(' | ')}`);
        if (!runner) console.log('[e2e] WARNING: no runner.html target visible');
      } catch {
        /* ignore */
      }
    }

    const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('timed out waiting for e2e report')), 420000));
    const report = await Promise.race([reportPromise, timeout]);

    await mkdir(ARTIFACTS, { recursive: true });
    await writeFile(join(ARTIFACTS, 'e2e-report.json'), JSON.stringify(report, null, 2));

    console.log('\n=== E2E RESULTS ===');
    for (const r of report.results) {
      const line = `${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? ' — ' + r.detail : ''}`;
      console.log(line);
    }
    console.log(`\n${report.summary.pass} passed, ${report.summary.fail} failed (${report.userAgent})`);
    if (report.logs?.length) {
      console.log('\n--- runner log ---');
      for (const line of report.logs) console.log(line);
    }
    exitCode = report.summary.fail > 0 ? 1 : 0;
  } catch (err) {
    console.error('[e2e] harness error:', err.message);
    exitCode = 2;
  } finally {
    try {
      child.kill();
      if (process.platform === 'win32') {
        execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: 'ignore' });
      }
    } catch {
      /* already gone */
    }
    server.close();
  }
  process.exit(exitCode);
}

main();
