// End-to-end test harness: serves fixtures + report endpoint on loopback, launches
// headless Chromium (Edge) with the test extension build, opens the runner page via
// the DevTools HTTP endpoint, and prints the reported results.
//
// Usage: node tools/e2e/run-e2e.js
// Requires Microsoft Edge or Chrome (see BROWSER_CANDIDATES).

import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { spawn, execSync } from 'node:child_process';
import net from 'node:net';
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
  /** Resolvers waiting for the next POSTed runner report (one per suite part). */
  const reportWaiters = [];
  const nextReport = () => new Promise((resolve) => reportWaiters.push(resolve));
  /** Set by main() once the browser is up; handles POST /signal actions. */
  let signalHandler = null;
  /** Last runner progress beacon — echoed into the timeout error for diagnosis. */
  let lastProgress = 'none yet';

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');

    if (url.pathname === '/report' && req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      res.writeHead(204).end();
      const report = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const waiter = reportWaiters.shift();
      if (waiter) waiter(report);
      else console.log('[e2e] WARNING: report received with no waiter registered');
      return;
    }

    // Live per-scenario beacon from the runner page: prints progress with the
    // runner-measured elapsed time so a slow or hung scenario is identifiable
    // before the final report exists.
    if (url.pathname === '/progress' && req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      res.writeHead(204).end();
      try {
        const p = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const line = p.label === 'RESULT'
          ? `#${p.index}  ${p.pass ? 'PASS' : 'FAIL'}  ${p.name}`
          : `${p.label}${p.index != null ? ` (#${p.index})` : ''}`;
        console.log(`[e2e] ${(p.elapsedMs / 1000).toFixed(1)}s  ${line}`);
        lastProgress = `${(p.elapsedMs / 1000).toFixed(1)}s ${line}`;
      } catch {
        /* malformed beacon — ignore */
      }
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
      resolve({ server, port: server.address().port, nextReport, setSignalHandler: (fn) => (signalHandler = fn), getLastProgress: () => lastProgress }),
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

/**
 * Edge 152 launcher behavior: the spawned msedge.exe re-executes the real
 * browser as a detached process and exits 0 immediately, so neither the
 * child's stderr nor its PID describe the browser that actually runs. Readiness
 * is therefore detected by polling a FIXED CDP port chosen here (instead of
 * parsing the detached process's stderr), and shutdown uses CDP
 * Browser.close instead of killing the dead launcher PID.
 */
async function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

function launchBrowser(browserPath, extDir, userDataDir) {
  return (async () => {
    const cdpPort = await findFreePort();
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
      `--remote-debugging-port=${cdpPort}`,
      'about:blank',
    ];
    const child = spawn(browserPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    // The launcher may exit 0 (detach) — that is expected; only a failure to
    // expose the DevTools endpoint within the deadline is a launch failure.
    const deadline = Date.now() + 30000;
    let lastError = null;
    while (Date.now() < deadline) {
      try {
        const response = await fetch(`http://127.0.0.1:${cdpPort}/json/version`);
        if (response.ok) return { child, cdpPort, detached: true };
        lastError = new Error(`CDP endpoint returned ${response.status}`);
      } catch (error) {
        lastError = error;
      }
      await sleep(250);
    }
    throw new Error(`browser did not expose a DevTools endpoint on port ${cdpPort}: ${lastError?.message ?? lastError}`);
  })();
}

/**
 * M-REL1 Slice B: close non-runner extension page targets over the CLI-side
 * CDP channel and VERIFY they are gone. The runner page's own extension-API
 * bridge demonstrably wedges once zombie Guide tabs accumulate (chrome.tabs
 * query/remove stop settling while the browser target stays alive), while the
 * CLI CDP channel stays healthy — so teardown ownership for the release
 * regression lives here. Returns { ok, survivors } where survivors is a list
 * of still-present target URLs (empty = verified clean). Never throws for
 * per-target close failures; reports them as survivors instead.
 */
async function sweepExtensionTabs(extId, cdpPort, timeoutMs = 12000) {
  const prefix = `chrome-extension://${extId}/`;
  const isOurs = (t) => t?.type === 'page' && typeof t.url === 'string'
    && t.url.startsWith(prefix) && !t.url.includes('runner.html');
  const listOurs = async () => {
    const targets = await cdpJson(cdpPort, '/json/list');
    return targets.filter(isOurs);
  };
  const closeOne = async (t) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      // /json/close answers 'Target is closing' as plain text (not JSON).
      await fetch(`http://127.0.0.1:${cdpPort}/json/close/${t.id}`, { signal: controller.signal });
    } catch {
      // Close attempt failed; the verify poll below reports the survivor.
    } finally {
      clearTimeout(timer);
    }
  };
  const deadline = Date.now() + timeoutMs;
  let last = [];
  while (Date.now() < deadline) {
    let ours;
    try {
      ours = await listOurs();
    } catch {
      await sleep(500);
      continue;
    }
    if (ours.length === 0) return { ok: true, survivors: [] };
    last = ours;
    await Promise.all(ours.map(closeOne));
    await sleep(500);
  }
  let survivors = last;
  try {
    survivors = await listOurs();
  } catch {
    // Keep the last observed set; the caller reports it loudly.
  }
  return { ok: true, survivors: survivors.map((t) => t.url) };
}

/** Close the detached headless browser politely via CDP (the launcher PID is
 * already gone under Edge 152's detach behavior). */
async function closeBrowser(cdpPort) {
  try {
    const version = await cdpJson(cdpPort, '/json/version');
    const ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve) => {
      const timeout = setTimeout(resolve, 2000);
      ws.onopen = () => {
        clearTimeout(timeout);
        try { ws.send(JSON.stringify({ id: 1, method: 'Browser.close', params: {} })); } catch { /* closing anyway */ }
        setTimeout(resolve, 800);
      };
      ws.onerror = () => { clearTimeout(timeout); resolve(); };
    });
    try { ws.close(); } catch { /* already closed */ }
  } catch {
    /* endpoint already gone: browser exited on its own */
  }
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

/**
 * The runner page stays hidden for almost the whole suite (fixture tabs must be
 * the active tab for captures), and headless Chromium suspends hidden pages'
 * timers and message dispatch once its freezing heuristics kick in — freezing
 * the whole suite mid-scenario while the page target stays alive. Attach to the
 * runner target, disable its background throttling, and periodically re-assert
 * its active lifecycle state for the rest of the run.
 */
async function attachRunnerKeepalive(cdpPort) {
  const targets = await cdpJson(cdpPort, '/json/list');
  const runner = targets.find((t) => t.type === 'page' && t.url.includes('runner.html'));
  if (!runner?.webSocketDebuggerUrl) throw new Error('runner page target has no websocket URL');
  const ws = new WebSocket(runner.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('runner websocket connect timed out')), 5000);
    ws.onopen = () => { clearTimeout(timer); resolve(); };
    ws.onerror = () => { clearTimeout(timer); reject(new Error('runner websocket connect failed')); };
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
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`runner CDP command timed out: ${method}`));
      }, 5000);
      pending.set(id, (message) => { clearTimeout(timer); resolve(message); });
      ws.send(JSON.stringify({ id, method, params }));
    });
  await send('Emulation.setBackgroundThrottling', { backgroundThrottling: false });
  const nudge = setInterval(() => { send('Page.setWebLifecycleState', { state: 'active' }).catch(() => {}); }, 10000);
  return {
    close() {
      clearInterval(nudge);
      try { ws.close(); } catch { /* already closed */ }
    },
  };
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
  const focus = process.argv.find((arg) => arg.startsWith('--focus='))?.slice('--focus='.length);
  // A hidden runner page's timers get intensively throttled (to ~1/min) after a
  // couple of minutes, stalling any single-session full-suite run. Splitting the
  // unchanged scenario list across N fresh browser sessions keeps every part
  // short enough to finish before throttling engages. Every scenario still
  // executes exactly once; reports are merged into one result.
  const parts = Math.max(1, Number(process.argv.find((arg) => arg.startsWith('--parts='))?.slice('--parts='.length)) || 1);

  console.log('[e2e] starting fixture server...');
  const { server, port, nextReport, setSignalHandler, getLastProgress } = await startFixtureServer();
  console.log(`[e2e] fixtures at http://127.0.0.1:${port}/fixture/`);

  const browserPath = findBrowser();
  const reportTimeoutMs = Number(process.env.E2E_REPORT_TIMEOUT_MS) || 420000;
  const partReports = [];
  let exitCode = 0;

  try {
    for (let part = 1; part <= parts; part++) {
      const label = parts > 1 ? `part ${part}/${parts}` : 'suite';
      console.log(`\n[e2e] === ${label} === building test extension...`);
      const extDir = buildTestExtension();
      const userDataDir = mkdtempSync(join(tmpdir(), 'pagecapture-e2e-'));
      console.log(`[e2e] launching ${browserPath} (headless)...`);
      const { child, cdpPort } = await launchBrowser(browserPath, extDir, userDataDir);
      console.log(`[e2e] DevTools on port ${cdpPort}`);
      let runnerKeepalive = null;
      try {
        const id = await waitForExtension(cdpPort);
        console.log(`[e2e] extension loaded: ${id}`);
        setSignalHandler(async (body) => {
          if (body?.action === 'kill-sw') return killServiceWorker(cdpPort);
          if (body?.action === 'sweep-extension-tabs') return sweepExtensionTabs(id, cdpPort);
          return { ok: false, error: `unknown action ${body?.action}` };
        });

        // Register the report waiter before the runner page exists so a very
        // fast part cannot post its report into the void.
        const reportPromise = nextReport();
        const runnerParams = new URLSearchParams({ base: `http://127.0.0.1:${port}/fixture/`, report: `http://127.0.0.1:${port}/report` });
        if (focus) runnerParams.set('focus', focus);
        if (parts > 1) {
          runnerParams.set('parts', String(parts));
          runnerParams.set('part', String(part));
        }
        await openRunnerPage(cdpPort, `chrome-extension://${id}/src/e2e/runner.html?${runnerParams}`);
        try {
          runnerKeepalive = await attachRunnerKeepalive(cdpPort);
          console.log('[e2e] runner keepalive attached (background throttling disabled, active state re-asserted every 10s)');
        } catch (err) {
          console.log(`[e2e] runner keepalive unavailable: ${err.message} (part may stall if the hidden page is frozen)`);
        }
        console.log(`[e2e] ${label}: runner open; waiting for report (up to ${Math.round(reportTimeoutMs / 60000)} min)...`);

        const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error(`timed out waiting for e2e report (${label}, last progress: ${getLastProgress()})`)), reportTimeoutMs));
        const report = await Promise.race([reportPromise, timeout]);
        partReports.push(report);
        console.log(`[e2e] ${label}: ${report.summary.pass} passed, ${report.summary.fail} failed`);
      } catch (err) {
        console.error('[e2e] harness error:', err.message);
        // Liveness check: did the runner page survive? A missing runner target
        // means the renderer crashed; a present one means a promise never settled.
        try {
          const targets = await cdpJson(cdpPort, '/json/list');
          const runner = targets.find((t) => t.url.includes('runner.html'));
          console.log(`[e2e] runner target after failure: ${runner ? `alive (${runner.url.slice(0, 60)})` : 'GONE (renderer crashed or target closed)'}`);
        } catch {
          console.log('[e2e] runner target after failure: unknown (CDP query failed)');
        }
        exitCode = 2;
        break; // abort remaining parts; earlier part results remain valid
      } finally {
        runnerKeepalive?.close();
        try {
          await closeBrowser(cdpPort);
        } catch {
          /* endpoint already gone */
        }
        try {
          child.kill();
          if (process.platform === 'win32') {
            execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: 'ignore' });
          }
        } catch {
          /* already gone */
        }
      }
    }

    if (partReports.length) {
      const merged = {
        results: partReports.flatMap((report) => report.results),
        summary: {
          pass: partReports.reduce((total, report) => total + report.summary.pass, 0),
          fail: partReports.reduce((total, report) => total + report.summary.fail, 0),
        },
        parts: partReports.map((report) => report.summary),
        logs: partReports.flatMap((report) => report.logs ?? []),
        userAgent: partReports[partReports.length - 1].userAgent,
        finishedAt: new Date().toISOString(),
      };
      await mkdir(ARTIFACTS, { recursive: true });
      await writeFile(join(ARTIFACTS, 'e2e-report.json'), JSON.stringify(merged, null, 2));

      console.log('\n=== E2E RESULTS ===');
      for (const r of merged.results) {
        const line = `${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? ' — ' + r.detail : ''}`;
        console.log(line);
      }
      console.log(`\n${merged.summary.pass} passed, ${merged.summary.fail} failed in ${partReports.length} part(s) (${merged.userAgent})`);
      if (merged.logs.length) {
        console.log('\n--- runner log ---');
        for (const line of merged.logs) console.log(line);
      }
      if (exitCode === 0 && merged.summary.fail > 0) exitCode = 1;
    }
  } finally {
    server.close();
  }
  process.exit(exitCode);
}

main();
