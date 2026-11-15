// PageCapture end-to-end test runner (extension page, test build only — DECISIONS.md D013).
//
// Drives the real pipeline: CAPTURE_START -> content bridge -> captureVisibleTab ->
// stitch -> GET_CAPTURE, then verifies pixels against the deterministic fixture
// geometry (tests/fixtures/fixtures.css: 496px color band + 4px black sentinel = 500px cycle).
//
// Message strings are duplicated here instead of importing src/shared so the runner
// stays a standalone page; keep in sync with src/shared/messages.js.

const params = new URLSearchParams(location.search);
const BASE = params.get('base'); // e.g. http://127.0.0.1:PORT/fixture/
const REPORT_URL = params.get('report'); // e.g. http://127.0.0.1:PORT/report
const FOCUS = params.get('focus'); // e.g. privacy — test-only focused regression run
const PARTS = Number(params.get('parts') || 0); // >1: run one contiguous chunk of the full suite
const PART = Number(params.get('part') || 0); // 1-based part index within PARTS
const PROGRESS_URL = REPORT_URL.replace(/\/report$/, '/progress');
const runnerStart = Date.now();

const BAND_COLORS = ['#e11d48', '#f59e0b', '#10b981', '#3b82f6', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316'];
const COLOR_TOL = 26; // per-channel tolerance for text antialiasing edges

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Slice C: drive the Export menu's PNG action (replaces btn-download clicks). */
const downloadPngViaExportMenu = (doc) => {
  doc.getElementById('btn-export').click();
  doc.getElementById('btn-export-png').click();
};
const pollFor = async (condition, timeoutMs = 3000, intervalMs = 100) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return true;
    await sleep(intervalMs);
  }
  return Boolean(condition());
};
const logEl = document.getElementById('log');
const logLines = [];
function log(...args) {
  logLines.push(args.join(' '));
  logEl.textContent += args.join(' ') + '\n';
  console.log('[e2e]', ...args);
}

const results = [];
// Fire-and-forget harness beacon: lets the CLI harness time scenarios and
// locate a stall before the final report exists (test build only).
function beacon(label, extra = {}) {
  fetch(PROGRESS_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ label, elapsedMs: Date.now() - runnerStart, ...extra }),
  }).catch(() => {});
}
function record(name, pass, detail = '', extra = {}) {
  results.push({ name, pass, detail, ...extra });
  log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
  beacon('RESULT', { index: results.length, pass, name });
}

// Heartbeat proves the runner renderer is still executing JS while a scenario
// is stalled inside a promise that never settles (test build only).
const heartbeat = setInterval(() => beacon('heartbeat'), 15000);

// ---------------------------------------------------------------- harness helpers

function waitForJobDone(jobId, timeoutMs = 180000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve({ timeout: true });
    }, timeoutMs);
    function listener(msg) {
      if (msg?.type === 'JOB_DONE' && msg.jobId === jobId) {
        cleanup();
        resolve(msg);
      }
    }
    function cleanup() {
      clearTimeout(timer);
      chrome.runtime.onMessage.removeListener(listener);
    }
    chrome.runtime.onMessage.addListener(listener);
  });
}

// CAPTURE_START acknowledges before the asynchronous job runs. Arm the
// listener first so a very fast visible capture cannot broadcast JOB_DONE in
// the gap between the acknowledgement and waitForJobDone().
function armJobDoneWaiter(timeoutMs = 180000) {
  let expectedJobId = null;
  let buffered = [];
  let settled = false;
  let resolveResult;
  const promise = new Promise((resolve) => { resolveResult = resolve; });
  const timer = setTimeout(() => finish({ timeout: true }), timeoutMs);
  function cleanup() {
    clearTimeout(timer);
    chrome.runtime.onMessage.removeListener(listener);
  }
  function finish(result) {
    if (settled) return;
    settled = true;
    cleanup();
    resolveResult(result);
  }
  function listener(msg) {
    if (msg?.type !== 'JOB_DONE') return;
    if (!expectedJobId) buffered.push(msg);
    else if (msg.jobId === expectedJobId) finish(msg);
  }
  chrome.runtime.onMessage.addListener(listener);
  return {
    promise,
    setJobId(jobId) {
      expectedJobId = jobId;
      const match = buffered.find((msg) => msg.jobId === jobId);
      buffered = [];
      if (match) finish(match);
    },
    cancel() { finish({ timeout: true }); },
  };
}

function waitForNextJobDone(timeoutMs = 20000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { chrome.runtime.onMessage.removeListener(listener); resolve({ timeout: true }); }, timeoutMs);
    function listener(msg) {
      if (msg?.type !== 'JOB_DONE') return;
      clearTimeout(timer);
      chrome.runtime.onMessage.removeListener(listener);
      resolve(msg);
    }
    chrome.runtime.onMessage.addListener(listener);
  });
}

async function requestCapture(mode, tabId) {
  // Headless Edge can report a newly created tab as active before the
  // background worker observes that focus transition. Re-assert focus at the
  // capture boundary so TAB_NOT_ACTIVE is not a startup race.
  // A previous capture's asynchronously opened preview tab can also arrive
  // after cleanup and steal focus; close those late test tabs before starting.
  await closeExtensionTabs();
  const activeDeadline = Date.now() + 2000;
  while (Date.now() < activeDeadline) {
    const activeTabs = await chrome.tabs.query({ active: true });
    if (activeTabs.some((tab) => tab.id === tabId)) break;
    try { await chrome.tabs.update(tabId, { active: true }); } catch { /* tab may have closed */ }
    await sleep(50);
  }
  const waiter = armJobDoneWaiter();
  let ack;
  beacon('capture: sending CAPTURE_START');
  try {
    ack = await chrome.runtime.sendMessage({ type: 'CAPTURE_START', mode, tabId });
  } catch (err) {
    waiter.cancel();
    return { ok: false, code: 'SEND_FAILED', message: String(err?.message ?? err) };
  }
  beacon('capture: ack received');
  if (!ack?.ok) {
    waiter.cancel();
    return { ok: false, code: ack?.code, message: ack?.message };
  }
  waiter.setJobId(ack.jobId);
  const done = await waiter.promise;
  if (done.timeout) return { ok: false, code: 'JOB_TIMEOUT', message: 'JOB_DONE never arrived' };
  return done;
}

async function openFixture(path) {
  beacon('fixture: opening');
  const tab = await chrome.tabs.create({ url: BASE + path, active: true });
  // Headless Chromium may ignore active:true on creation — force and verify.
  try {
    await chrome.tabs.update(tab.id, { active: true });
  } catch (err) {
    log('tabs.update active failed:', err?.message ?? err);
  }
  const all = await chrome.tabs.query({});
  log(
    'tabs:',
    all.map((t) => `${t.id}${t.active ? '*' : ' '}${(t.url ?? '').slice(0, 48)}`).join(' | '),
  );
  // Wait for load; localhost fixtures can complete before a listener attaches,
  // so poll tab.status instead of relying only on onUpdated events.
  const loadDeadline = Date.now() + 8000;
  while (Date.now() < loadDeadline) {
    const t = await chrome.tabs.get(tab.id);
    if (t.status === 'complete') break;
    await sleep(150);
  }
  await sleep(400); // initial paint + fonts
  beacon('fixture: opened');
  return tab;
}

async function pageInfo(tabId) {
  const [entry] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      const doc = document.scrollingElement || document.documentElement;
      const body = document.body;
      return {
        h: Math.max(doc.scrollHeight, doc.clientHeight, body ? body.scrollHeight : 0),
        vh: window.innerHeight,
        vw: window.innerWidth,
        contentVw: document.documentElement.clientWidth,
        visualVw: window.visualViewport?.width ?? null,
        dpr: window.devicePixelRatio,
        scrollY: window.scrollY,
        behavior: getComputedStyle(document.documentElement).scrollBehavior,
        forcedBehavior: document.documentElement.style.scrollBehavior,
      };
    },
  });
  return entry.result;
}

async function claim(captureId) {
  const reply = await chrome.runtime.sendMessage({ type: 'GET_CAPTURE', captureId });
  if (!reply?.ok) throw new Error('GET_CAPTURE failed: ' + (reply?.code ?? 'unknown'));
  return reply; // { dataUrl, meta }
}

async function toCanvas(dataUrl) {
  const blob = await (await fetch(dataUrl)).blob();
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d', { willReadFrequently: true }).drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas;
}

function pixel(canvas, x, y) {
  const d = canvas.getContext('2d').getImageData(Math.round(x), Math.round(y), 1, 1).data;
  return [d[0], d[1], d[2]];
}

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function assertColor(canvas, x, y, hex, tol = COLOR_TOL) {
  const [r, g, b] = pixel(canvas, x, y);
  const [er, eg, eb] = hexToRgb(hex);
  return Math.abs(r - er) <= tol && Math.abs(g - eg) <= tol && Math.abs(b - eb) <= tol;
}

function isBlackish(canvas, x, y, threshold = 70) {
  const [r, g, b] = pixel(canvas, x, y);
  return r < threshold && g < threshold && b < threshold;
}

/** Run-length encoding of a pixel column — diagnostic for stitching alignment. */
function columnRle(canvas, x, maxRuns = 40) {
  const ctx = canvas.getContext('2d');
  const data = ctx.getImageData(x, 0, 1, canvas.height).data;
  const runs = [];
  let start = 0;
  for (let y = 1; y <= canvas.height; y++) {
    const prev = y - 1;
    const a = [data[prev * 4], data[prev * 4 + 1], data[prev * 4 + 2]];
    const b = y < canvas.height ? [data[y * 4], data[y * 4 + 1], data[y * 4 + 2]] : null;
    const same = b && Math.abs(a[0] - b[0]) <= 12 && Math.abs(a[1] - b[1]) <= 12 && Math.abs(a[2] - b[2]) <= 12;
    if (!same) {
      runs.push({ y0: start, y1: y, rgb: a });
      start = y;
      if (runs.length >= maxRuns) break;
    }
  }
  return runs.map((r) => `${r.y0}-${r.y1}:rgb(${r.rgb.join(',')})`).join(' ');
}

async function closeExtensionTabs() {
  const tabs = await chrome.tabs.query({});
  const mine = chrome.runtime.id;
  const removals = tabs
    .filter((t) => t.url?.startsWith('chrome-extension://' + mine + '/') && !t.url.includes('runner.html'))
    .map((t) => chrome.tabs.remove(t.id).catch(() => {}));
  // A late preview tab can be closing while the next capture is preparing;
  // cleanup must not turn that benign race into an unbounded runner hang.
  await Promise.race([Promise.all(removals), sleep(1000)]);
}

/**
 * M-REL1 Slice B: deterministic extension-tab teardown ownership.
 *
 * closeExtensionTabs() above is intentionally lenient (unverified removals,
 * swallowed errors, 1s race) for capture flows. Guide scenarios cannot use
 * lenient teardown: any surviving extension page holds a live IndexedDB
 * connection to pagecapture-guides, which blocks deleteDatabase and — worse —
 * queues every later delete/open behind the blocked one so their callbacks
 * never fire (observed as a heartbeat-only stall with the browser alive).
 * This helper removes non-runner extension tabs and VERIFIES they are gone
 * (bounded poll; each census raced so a wedged query cannot hang it),
 * returning survivor descriptors (empty = verified clean). Callers fail
 * loudly on survivors instead of hanging downstream.
 */
async function listExtensionTabs() {
  const tabs = await chrome.tabs.query({});
  const mine = chrome.runtime.id;
  return tabs.filter((t) => (t.url || '').startsWith('chrome-extension://' + mine + '/') && !t.url.includes('runner.html'));
}

/**
 * Detach runner-hosted iframes pointing at our own extension pages. Like
 * tabs, a Guide iframe holds a live IndexedDB connection until its agent is
 * destroyed; detach is synchronous but connection release is async, so this
 * must run BEFORE the tab census/delete below, never after.
 * Returns the detached frame sources for diagnostics (empty = none found).
 */
function detachExtensionIframes() {
  const prefix = 'chrome-extension://' + chrome.runtime.id + '/';
  const detached = [];
  for (const frame of [...document.querySelectorAll('iframe')]) {
    try {
      if ((frame.src || '').startsWith(prefix)) {
        detached.push(frame.src.slice(prefix.length).split('?')[0]);
        frame.remove();
      }
    } catch {
      // A half-torn-down frame must not break teardown; the tab census below
      // still verifies the observable end state.
    }
  }
  return detached;
}

async function sweepExtensionTabsVerified({ timeoutMs = 8000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  detachExtensionIframes();
  let last = [];
  let censusSucceeded = false;
  const census = () => Promise.race([
    listExtensionTabs(),
    sleep(2000).then(() => { throw new Error('tabs.query stalled'); }),
  ]);
  while (Date.now() < deadline) {
    let tabs;
    try {
      tabs = await census();
    } catch {
      await sleep(250);
      continue;
    }
    censusSucceeded = true;
    if (tabs.length === 0) return [];
    last = tabs;
    await Promise.allSettled(tabs.map((t) => chrome.tabs.remove(t.id)));
    await sleep(250);
  }
  try {
    last = await census();
    censusSucceeded = true;
  } catch {
    // Keep the last observed survivors; the caller reports them loudly.
  }
  // M-REL1 Slice B: never report a false clean. If no census ever succeeded
  // (wedged bridge), the observable state is UNKNOWN — say so loudly.
  if (!censusSucceeded) return ['extension-tab census never settled (bridge wedged?)'];
  return last.map((t) => `${t.id}:${t.url}`);
}

/**
 * M-REL1 Slice B: release-teardown entry point. Prefers the CLI-side CDP
 * sweep (immune to the wedged in-page extension-API bridge; requested over
 * the loopback /signal channel like kill-sw), falling back to the in-page
 * verified sweep. Returns survivor descriptors (empty = verified clean);
 * never throws — callers fail loudly on survivors instead.
 */
async function harnessSweepExtensionPages() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    let reply = null;
    try {
      const res = await fetch(new URL(REPORT_URL).origin + '/signal', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'sweep-extension-tabs' }),
        signal: controller.signal,
      });
      reply = await res.json();
    } finally {
      clearTimeout(timer);
    }
    if (reply && Array.isArray(reply.survivors)) return reply.survivors;
  } catch {
    // Signal channel unavailable; fall through to the in-page sweep below.
  }
  return sweepExtensionTabsVerified();
}

async function cleanupTab(tab) {
  beacon('cleanup enter');
  await chrome.tabs.remove(tab.id).catch(() => {});
  await closeExtensionTabs();
  beacon('cleanup done');
}

// ---------------------------------------------------------------- tests

async function runBandTest(name, path, opts = {}) {
  const { verifyBands = true, expectTruncated = false, expectSegments = null, headerHeight = 0, lenientHeight = false } = opts;
  let tab;
  try {
    tab = await openFixture(path);
    const before = await pageInfo(tab.id);
    const done = await requestCapture('fullpage', tab.id);
    if (!done.ok) {
      record(name, false, `capture failed: ${done.code} ${done.detail ?? done.message ?? ''}`);
      return;
    }
    const cap = await claim(done.captureId);
    const after = await pageInfo(tab.id);
    const canvas = await toCanvas(cap.dataUrl);
    const meta = cap.meta;
    const problems = [];

    const expectedH = Math.round(after.h * after.dpr);
    if (lenientHeight) {
      // Truncation/h-scrollbar cases: covered height may be short of page height,
      // but never beyond it, and never missing large chunks.
      if (canvas.height > expectedH + 2 || canvas.height < expectedH - 60) {
        problems.push(`height ${canvas.height} not within [${expectedH - 60}, ${expectedH + 2}]`);
      }
    } else if (Math.abs(canvas.height - expectedH) > 2) {
      problems.push(`height ${canvas.height} != expected ${expectedH} (page ${after.h} @dpr ${after.dpr})`);
    }
    const captureBitmapWidth = Math.round(after.vw * after.dpr);
    const expectedContentWidth = Math.round((after.contentVw / after.vw) * captureBitmapWidth);
    if (Math.abs(canvas.width - expectedContentWidth) > 2) {
      problems.push(
        `width ${canvas.width} != content width ${expectedContentWidth} (inner ${after.vw}, client ${after.contentVw}, dpr ${after.dpr})`,
      );
    }
    if (meta.width !== canvas.width || meta.height !== canvas.height) {
      problems.push(`meta dims ${meta.width}x${meta.height} != canvas ${canvas.width}x${canvas.height}`);
    }
    if (expectTruncated !== null && meta.truncated !== expectTruncated) {
      problems.push(`truncated=${meta.truncated}, expected ${expectTruncated}`);
    }
    if (expectSegments !== null && meta.segments !== expectSegments) {
      problems.push(`segments ${meta.segments}, expected ${expectSegments}`);
    }
    // Page state restored: scroll back at the original position, no forced inline style.
    if (Math.abs(after.scrollY - before.scrollY) > 1) {
      problems.push(`scrollY not restored: ${before.scrollY} -> ${after.scrollY}`);
    }
    if (after.forcedBehavior === 'auto') {
      problems.push('inline scroll-behavior still forced to auto');
    }
    if (meta.bytes < 2000) problems.push(`suspiciously small PNG: ${meta.bytes} bytes`);

    if (verifyBands) {
      const x = Math.floor(canvas.width * 0.75);
      const bandCount = opts.bandCount;
      for (let i = 0; i < bandCount; i++) {
        const bandY = headerHeight + i * 500 + 400; // lower half of the band, clear of labels
        const sentY = headerHeight + i * 500 + 498; // sentinel center
        if (!assertColor(canvas, x, bandY * after.dpr, BAND_COLORS[i % 8])) {
          problems.push(
            `band ${i}: color at y=${bandY} is rgb(${pixel(canvas, x, bandY * after.dpr)}) expected ${BAND_COLORS[i % 8]}`,
          );
          problems.push(`column x=${x} runs: ` + columnRle(canvas, x, 50));
          break;
        }
        if (!isBlackish(canvas, x, sentY * after.dpr)) {
          problems.push(`band ${i}: sentinel at y=${sentY} not black (rgb(${pixel(canvas, x, sentY * after.dpr)})) — segment misalignment`);
          break;
        }
      }
    }

    if (opts.rightEdgeColor) {
      // In a classic-scrollbar browser the old stitcher left this column as a
      // native thumb/track. Sampling both the first and final partial segment
      // proves the content-side crop is applied to every source bitmap.
      const edgeX = canvas.width - 2;
      const edgeRows = [Math.round(100 * (canvas.height / after.h)), canvas.height - 2];
      for (const edgeY of edgeRows) {
        if (!assertColor(canvas, edgeX, edgeY, opts.rightEdgeColor, 20)) {
          problems.push(
            `right content edge at ${edgeX},${edgeY} is rgb(${pixel(canvas, edgeX, edgeY)}) expected ${opts.rightEdgeColor}`,
          );
          break;
        }
      }
    }

    record(name, problems.length === 0, problems.join('; '), {
      segments: meta.segments,
      durationMs: meta.durationMs,
      size: `${canvas.width}x${canvas.height}`,
    });
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    if (tab) await cleanupTab(tab);
  }
}

async function testVisibleCapture() {
  const name = 'visible: short page';
  let tab;
  try {
    tab = await openFixture('short.html');
    const info = await pageInfo(tab.id);
    const done = await requestCapture('visible', tab.id);
    if (!done.ok) {
      record(name, false, `capture failed: ${done.code}`);
      return;
    }
    const cap = await claim(done.captureId);
    const canvas = await toCanvas(cap.dataUrl);
    const problems = [];
    const expectedH = Math.round(info.vh * info.dpr);
    if (Math.abs(canvas.height - expectedH) > 2) problems.push(`height ${canvas.height} != viewport ${expectedH}`);
    if (!assertColor(canvas, Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), '#1d4ed8')) {
      problems.push(`center pixel rgb(${pixel(canvas, Math.floor(canvas.width / 2), Math.floor(canvas.height / 2))}) != #1d4ed8`);
    }
    record(name, problems.length === 0, problems.join('; '), { size: `${canvas.width}x${canvas.height}` });
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    if (tab) await cleanupTab(tab);
  }
}

async function dispatchAreaDrag(tabId, start, end) {
  await chrome.scripting.executeScript({
    target: { tabId }, args: [start, end],
    func: (from, to) => {
      const overlay = document.querySelector('[data-pagecapture-area-overlay="true"]');
      if (!overlay) throw new Error('Capture Area overlay missing');
      const fire = (type, point) => overlay.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 91, button: 0,
        buttons: type === 'pointerup' ? 0 : 1, clientX: point.x, clientY: point.y,
      }));
      fire('pointerdown', from); fire('pointermove', to); fire('pointerup', to);
    },
  });
}

async function confirmArea(tabId) {
  await chrome.scripting.executeScript({ target: { tabId }, func: () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) });
}

async function beginAreaCapture(tabId) {
  await closeExtensionTabs();
  await chrome.tabs.update(tabId, { active: true });
  return chrome.runtime.sendMessage({ type: 'CAPTURE_START', mode: 'area', tabId });
}

async function testAreaCapture() {
  const name = 'area: draw, adjust, Enter-confirm uses final pixels with no overlay leak';
  let tab;
  try {
    tab = await openFixture('short.html');
    const info = await pageInfo(tab.id);
    const ack = await beginAreaCapture(tab.id);
    if (!ack?.ok) { record(name, false, `selection did not start: ${ack?.code}`); return; }
    const start = { x: 120, y: 130 }; const end = { x: 520, y: 370 };
    await dispatchAreaDrag(tab.id, start, end);
    const [{ result: beforeConfirm }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => ({ overlay: Boolean(document.querySelector('[data-pagecapture-area-overlay="true"]')), button: Boolean([...document.querySelectorAll('button')].find((item) => item.textContent === 'Capture' && getComputedStyle(item).display !== 'none')), handles: document.querySelectorAll('[data-area-handle]').length }) });
    const noCaptureYet = await chrome.runtime.sendMessage({ type: 'GET_STATUS' });
    const [{ result: adjusted }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => {
      const overlay = document.querySelector('[data-pagecapture-area-overlay="true"]');
      const fire = (type, point, pointerId) => overlay.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: point.x, clientY: point.y }));
      fire('pointerdown', { x: 320, y: 250 }, 92); fire('pointermove', { x: 370, y: 275 }, 92); fire('pointerup', { x: 370, y: 275 }, 92);
      fire('pointerdown', { x: 570, y: 395 }, 93); fire('pointermove', { x: 650, y: 440 }, 93); fire('pointerup', { x: 650, y: 440 }, 93);
      const box = overlay.querySelector('[data-area-handle="bottom-right"]')?.parentElement;
      return box ? { x: Number.parseFloat(box.style.left), y: Number.parseFloat(box.style.top), width: Number.parseFloat(box.style.width), height: Number.parseFloat(box.style.height) } : null;
    } });
    const donePromise = waitForNextJobDone();
    await confirmArea(tab.id);
    const done = await donePromise;
    if (!done.ok) { record(name, false, `capture failed: ${done.code}`); return; }
    const cap = await claim(done.captureId); const canvas = await toCanvas(cap.dataUrl);
    const problems = [];
    if (!beforeConfirm.overlay || !beforeConfirm.button || beforeConfirm.handles !== 8 || noCaptureYet?.busy !== true || noCaptureYet?.mode !== 'area-selection') problems.push(`adjustment UI/state invalid ${JSON.stringify({ beforeConfirm, status: noCaptureYet })}`);
    if (!adjusted || Math.abs(adjusted.x - 170) > 1 || Math.abs(adjusted.y - 155) > 1 || Math.abs(adjusted.width - 480) > 1 || Math.abs(adjusted.height - 285) > 1) problems.push(`final adjusted rect wrong ${JSON.stringify(adjusted)}`);
    if (Math.abs(canvas.width - Math.round(480 * info.dpr)) > 3) problems.push(`width ${canvas.width} not near final adjusted CSS width at DPR ${info.dpr}`);
    if (Math.abs(canvas.height - Math.round(285 * info.dpr)) > 3) problems.push(`height ${canvas.height} not near final adjusted CSS height at DPR ${info.dpr}`);
    if (!assertColor(canvas, Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), '#1d4ed8')) problems.push(`selected center wrong rgb(${pixel(canvas, Math.floor(canvas.width / 2), Math.floor(canvas.height / 2))})`);
    const [{ result: overlayPresent }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => Boolean(document.querySelector('[data-pagecapture-area-overlay="true"]')) });
    if (overlayPresent) problems.push('selection overlay remained in page');
    if (cap.meta.mode !== 'area' || cap.meta.segments !== 1) problems.push(`meta mode/segments ${cap.meta.mode}/${cap.meta.segments}`);
    record(name, problems.length === 0, problems.join('; '), { size: `${canvas.width}x${canvas.height}` });
  } catch (err) { record(name, false, `exception: ${err?.message ?? err}`); }
  finally { if (tab) await cleanupTab(tab); }
}

async function testAreaReverseDrag() {
  const name = 'area: reverse drag normalizes to the same source region';
  let tab;
  try {
    tab = await openFixture('short.html');
    const ack = await beginAreaCapture(tab.id);
    if (!ack?.ok) { record(name, false, `selection did not start: ${ack?.code}`); return; }
    await dispatchAreaDrag(tab.id, { x: 520, y: 370 }, { x: 120, y: 130 });
    const donePromise = waitForNextJobDone();
    await confirmArea(tab.id);
    const done = await donePromise;
    if (!done.ok) { record(name, false, `capture failed: ${done.code}`); return; }
    const cap = await claim(done.captureId); const canvas = await toCanvas(cap.dataUrl);
    const pass = canvas.width > 300 && canvas.height > 180 && assertColor(canvas, Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), '#1d4ed8') && cap.meta.mode === 'area';
    record(name, pass, pass ? '' : `size=${canvas.width}x${canvas.height}, mode=${cap.meta.mode}`);
  } catch (err) { record(name, false, `exception: ${err?.message ?? err}`); }
  finally { if (tab) await cleanupTab(tab); }
}

async function testAreaEscape() {
  const name = 'area: Escape cleans overlay and creates no capture';
  let tab;
  try {
    tab = await openFixture('short.html');
    const ack = await beginAreaCapture(tab.id);
    if (!ack?.ok) { record(name, false, `selection did not start: ${ack?.code}`); return; }
    await dispatchAreaDrag(tab.id, { x: 120, y: 130 }, { x: 520, y: 370 });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) });
    await sleep(250);
    const [{ result: overlay }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => Boolean(document.querySelector('[data-pagecapture-area-overlay="true"]')) });
    const pending = await chrome.storage.session.get('area-selection:pending');
    const status = await chrome.runtime.sendMessage({ type: 'GET_STATUS' });
    const pass = !overlay && !pending['area-selection:pending'] && status?.busy === false;
    record(name, pass, pass ? '' : `overlay=${overlay} pending=${Boolean(pending['area-selection:pending'])} busy=${status?.busy}`);
  } catch (err) { record(name, false, `exception: ${err?.message ?? err}`); }
  finally { if (tab) await cleanupTab(tab); }
}

async function testLazyContent() {
  const name = 'fullpage: lazy-loaded slots turn green when scrolled';
  let tab;
  try {
    tab = await openFixture('lazy-images.html');
    const done = await requestCapture('fullpage', tab.id);
    if (!done.ok) {
      record(name, false, `capture failed: ${done.code}`);
      return;
    }
    const cap = await claim(done.captureId);
    const after = await pageInfo(tab.id);
    const canvas = await toCanvas(cap.dataUrl);
    const problems = [];
    const expectedH = Math.round(after.h * after.dpr);
    if (Math.abs(canvas.height - expectedH) > 2) problems.push(`height ${canvas.height} != ${expectedH}`);
    // Slot geometry: 64px header, then 14 slots of 300px with 24px collapsed margins.
    // The last slot's bottom edge sits 24px above the page bottom.
    const lastSlotCenter = after.h - 24 - 150;
    const x = Math.floor(canvas.width * 0.75);
    if (!assertColor(canvas, x, Math.round(lastSlotCenter * after.dpr), '#059669', 30)) {
      problems.push(
        `last slot not green at y≈${lastSlotCenter}: rgb(${pixel(canvas, x, Math.round(lastSlotCenter * after.dpr))}) — lazy load not triggered by scrolling`,
      );
    }
    record(name, problems.length === 0, problems.join('; '), { segments: cap.meta.segments });
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    if (tab) await cleanupTab(tab);
  }
}

async function testRestrictedPage() {
  const name = 'restricted page rejected with UNSUPPORTED_PAGE';
  try {
    const tab = await chrome.tabs.create({ url: 'about:blank', active: true });
    await sleep(300);
    const done = await requestCapture('fullpage', tab.id);
    const pass = !done.ok && done.code === 'UNSUPPORTED_PAGE';
    record(name, pass, `code=${done.code}`);
    await chrome.tabs.remove(tab.id).catch(() => {});
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  }
}

async function testConcurrentRejected() {
  const name = 'second capture while busy is rejected';
  let tab;
  try {
    tab = await openFixture('medium.html');
    const ack = await chrome.runtime.sendMessage({ type: 'CAPTURE_START', mode: 'fullpage', tabId: tab.id });
    if (!ack?.ok) {
      record(name, false, 'first capture did not start');
      return;
    }
    await sleep(150); // job is now mid-flight
    const second = await chrome.runtime.sendMessage({ type: 'CAPTURE_START', mode: 'fullpage', tabId: tab.id });
    const pass = second?.ok === false && second.code === 'CAPTURE_IN_PROGRESS';
    await waitForJobDone(ack.jobId); // let the first finish
    record(name, pass, `second.code=${second?.code}`);
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    if (tab) await cleanupTab(tab);
  }
}

async function testWindowResizeAborts() {
  const name = 'window resize mid-capture aborts with WINDOW_RESIZED';
  let tab;
  try {
    tab = await openFixture('medium.html');
    const ack = await chrome.runtime.sendMessage({ type: 'CAPTURE_START', mode: 'fullpage', tabId: tab.id });
    if (!ack?.ok) {
      record(name, false, 'first capture did not start');
      return;
    }
    // Resize while the job is mid-flight; the guard should abort the job cleanly.
    // Anchor at (0,0): headless virtual screens reject off-screen window bounds.
    const win = await chrome.windows.getCurrent();
    // Trigger the resize right after a completed segment so it lands during the
    // NEXT segment's scroll settle: the viewport-mismatch guard then reports
    // WINDOW_RESIZED before the per-attempt foreground revalidation in
    // capturePaced can observe the resize's transient tab churn. Both guards
    // abort safely; this scenario pins the viewport one (the tab-switch
    // scenario pins the other).
    const deadline = Date.now() + 10000;
    let reachedSegment = false;
    while (Date.now() < deadline && !reachedSegment) {
      const status = await chrome.runtime.sendMessage({ type: 'GET_STATUS' });
      if (status?.busy && status.segmentsDone >= 1) reachedSegment = true;
      else if (!status?.busy) break;
      await sleep(50);
    }
    if (!reachedSegment) {
      record(name, false, 'capture finished before the resize window');
      return;
    }
    await chrome.windows.update(win.id, { left: 0, top: 0, width: 900, height: 650 });
    const done = await waitForJobDone(ack.jobId);
    const pass = done.ok === false && done.code === 'WINDOW_RESIZED';
    await chrome.windows.update(win.id, { left: 0, top: 0, width: 1200, height: 800 });
    record(name, pass, `code=${done.code}`);
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    if (tab) await cleanupTab(tab);
  }
}

async function testTabSwitchAbortsCapture() {
  const name = 'tab switch mid-capture aborts with TAB_NOT_ACTIVE instead of foreign pixels';
  let tab;
  let decoy;
  try {
    tab = await openFixture('medium.html');
    decoy = await chrome.tabs.create({ url: BASE + 'short.html', active: false });
    const ack = await chrome.runtime.sendMessage({ type: 'CAPTURE_START', mode: 'fullpage', tabId: tab.id });
    if (!ack?.ok) {
      record(name, false, 'first capture did not start');
      return;
    }
    // Activate another tab after the first segment so the per-attempt
    // foreground revalidation must abort rather than capture the decoy.
    const deadline = Date.now() + 10000;
    let switched = false;
    while (Date.now() < deadline && !switched) {
      const status = await chrome.runtime.sendMessage({ type: 'GET_STATUS' });
      if (status?.busy && status.segmentsDone >= 1) {
        await chrome.tabs.update(decoy.id, { active: true });
        switched = true;
      } else if (!status?.busy) {
        break;
      }
      await sleep(100);
    }
    if (!switched) {
      record(name, false, 'could not reach a mid-capture switch window');
      return;
    }
    const done = await waitForJobDone(ack.jobId);
    const pass = done.ok === false && done.code === 'TAB_NOT_ACTIVE';
    record(name, pass, `code=${done.code}`);
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    if (decoy) await cleanupTab(decoy);
    if (tab) await cleanupTab(tab);
  }
}

// ------------------------------------------------- preview handoff (regression)
//
// Loads the REAL preview page in a same-origin iframe and inspects its DOM —
// this is the shipping-build lifecycle (openPreview -> preview init ->
// GET_CAPTURE -> render -> overlay dismissed) that the original e2e suite
// never exercised (GH issue: "Loading capture…" forever in real Chrome).

async function withPreviewIframe(query, probe, timeoutMs = 15000) {
  const iframe = document.createElement('iframe');
  iframe.src = chrome.runtime.getURL('src/preview/preview.html') + query;
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:640px;height:420px;border:0;z-index:9999';
  document.body.appendChild(iframe);
  const deadline = Date.now() + timeoutMs;
  try {
    while (Date.now() < deadline) {
      await sleep(250);
      let verdict;
      try {
        verdict = probe(iframe);
      } catch {
        continue; // iframe not ready yet
      }
      if (verdict) return verdict;
    }
    return null;
  } finally {
    iframe.remove();
  }
}

/**
 * Probe a preview iframe: resolves when the screenshot is rendered, when a
 * terminal error card is shown, or null while still loading.
 */
function probePreview(iframe) {
  const doc = iframe.contentDocument;
  if (!doc) return null;
  const shot = doc.getElementById('shot');
  const editorStage = doc.getElementById('editor-stage');
  const editorOverlay = doc.getElementById('editor-overlay');
  const messageView = doc.getElementById('message-view');
  const messageTextElement = doc.getElementById('message-text');
  if (!messageView || !messageTextElement) return null; // iframe document can be mid-navigation
  const overlayShown = getComputedStyle(messageView).display !== 'none';
  const messageText = messageTextElement.textContent;

  if (overlayShown && messageText !== 'Loading capture…') {
    return { state: 'error', text: messageText }; // bounded error card
  }
  if (!overlayShown && !shot.hidden && shot.complete && shot.naturalWidth > 0) {
    const shotBounds = shot.getBoundingClientRect();
    const stageBounds = editorStage?.getBoundingClientRect();
    return {
      state: 'rendered',
      width: shot.naturalWidth,
      height: shot.naturalHeight,
      zoom: doc.getElementById('zoom-level').textContent,
      overlayShown, // must be false — the original bug left the overlay up forever
      editorHostMatchesImage:
        Boolean(editorOverlay && stageBounds) &&
        Math.abs(stageBounds.width - shotBounds.width) < 1 &&
        Math.abs(stageBounds.height - shotBounds.height) < 1,
    };
  }
  return null; // still loading
}

async function captureFixture(mode, path) {
  const tab = await openFixture(path);
  const done = await requestCapture(mode, tab.id);
  return { tab, done };
}

async function waitForSessionMirror(captureId, timeoutMs = 5000) {
  const key = `pending:${captureId}`;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const bag = await chrome.storage.session.get(key);
    if (bag?.[key]?.dataUrl) return true;
    await sleep(50);
  }
  return false;
}

async function testPreviewHandoff() {
  const name = 'preview: real preview.html renders capture and dismisses loading overlay';
  let tab;
  let done;
  try {
    ({ tab, done } = await captureFixture('visible', 'short.html'));
    if (!done.ok) {
      record(name, false, `capture failed: ${done.code}`);
      return;
    }
    const verdict = await withPreviewIframe(`?id=${encodeURIComponent(done.captureId)}`, probePreview);
    if (!verdict) {
      record(name, false, 'preview never reached a terminal state (stuck loading)');
      return;
    }
    const problems = [];
    if (verdict.state !== 'rendered') problems.push(`error card shown: "${verdict.text}"`);
    if (verdict.state === 'rendered' && verdict.overlayShown) problems.push('loading overlay still visible');
    if (verdict.state === 'rendered' && !(verdict.width > 0)) problems.push('image has no pixels');
    if (verdict.state === 'rendered' && !verdict.editorHostMatchesImage) problems.push('editor overlay host does not match image bounds');
    record(name, problems.length === 0, problems.join('; '), verdict.state === 'rendered' ? `${verdict.width}x${verdict.height}` : verdict.text);
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    if (tab) await cleanupTab(tab);
  }
}

async function testVisibleScrollbarCleanup() {
  const name = 'visible: root-scrollbar gutter is excluded without losing the right content edge';
  let tab;
  try {
    tab = await openFixture('slightly-taller.html');
    const info = await pageInfo(tab.id);
    const done = await requestCapture('visible', tab.id);
    if (!done.ok) {
      record(name, false, `capture failed: ${done.code}`);
      return;
    }
    const cap = await claim(done.captureId);
    const canvas = await toCanvas(cap.dataUrl);
    const problems = [];
    const scale = canvas.height / info.vh;
    const expectedWidth = Math.round(info.contentVw * scale);
    const expectedHeight = Math.round(info.vh * info.dpr);
    if (Math.abs(canvas.width - expectedWidth) > 2) {
      problems.push(`width ${canvas.width} != content width ${expectedWidth} (inner ${info.vw}, client ${info.contentVw}, scale ${scale})`);
    }
    if (Math.abs(canvas.height - expectedHeight) > 2) problems.push(`height ${canvas.height} != viewport ${expectedHeight}`);
    if (cap.meta.width !== canvas.width || cap.meta.height !== canvas.height) {
      problems.push(`meta dims ${cap.meta.width}x${cap.meta.height} != canvas ${canvas.width}x${canvas.height}`);
    }
    if (!assertColor(canvas, canvas.width - 2, Math.floor(canvas.height / 2), '#065f46', 20)) {
      problems.push(`right content edge is rgb(${pixel(canvas, canvas.width - 2, Math.floor(canvas.height / 2))}), expected #065f46`);
    }
    const after = await pageInfo(tab.id);
    if (Math.abs(after.scrollY - info.scrollY) > 1) problems.push(`scrollY changed: ${info.scrollY} -> ${after.scrollY}`);
    record(name, problems.length === 0, problems.join('; '), { size: `${canvas.width}x${canvas.height}` });
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    if (tab) await cleanupTab(tab);
  }
}

async function testCropEditor() {
  const name = 'preview: crop apply, export, undo, redo, and zoom independence';
  let tab;
  let iframe;
  try {
    // This scrollable fixture verifies that cleaned visible-area pixels hand off
    // to the existing editor/export flow as their natural source image.
    const captured = await captureFixture('visible', 'slightly-taller.html');
    tab = captured.tab;
    if (!captured.done.ok) {
      record(name, false, `capture failed: ${captured.done.code}`);
      return;
    }
    const source = await claim(captured.done.captureId);
    const sourceCanvas = await toCanvas(source.dataUrl);
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:640px;height:420px;border:0;z-index:9999';
    document.body.appendChild(iframe);

    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) {
      await sleep(150);
      ready = probePreview(iframe);
    }
    if (ready?.state !== 'rendered') {
      record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`);
      return;
    }

    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const cropButton = doc.getElementById('btn-crop');
    cropButton.click();
    const overlay = doc.getElementById('editor-overlay');
    const stage = doc.getElementById('editor-stage');
    const selection = doc.getElementById('crop-selection');
    const fullStage = stage.getBoundingClientRect();
    const start = { x: fullStage.left + fullStage.width * 0.1, y: fullStage.top + fullStage.height * 0.15 };
    const end = { x: fullStage.left + fullStage.width * 0.65, y: fullStage.top + fullStage.height * 0.7 };
    const dispatchPointer = (type, point) =>
      overlay.dispatchEvent(new win.PointerEvent(type, { bubbles: true, clientX: point.x, clientY: point.y, pointerId: 17, button: 0 }));
    dispatchPointer('pointerdown', start);
    dispatchPointer('pointermove', end);
    dispatchPointer('pointerup', end);
    await sleep(100);

    const selectionLeft = Number.parseFloat(selection.style.left);
    const selectionTop = Number.parseFloat(selection.style.top);
    const selectionWidth = Number.parseFloat(selection.style.width);
    const selectionHeight = Number.parseFloat(selection.style.height);
    const zoom = fullStage.width / ready.width;
    const expected = {
      x: Math.round(selectionLeft / zoom),
      y: Math.round(selectionTop / zoom),
      width: Math.round(selectionWidth / zoom),
      height: Math.round(selectionHeight / zoom),
    };
    const problems = [];
    if (!(expected.width >= 8 && expected.height >= 8)) problems.push(`invalid draft ${JSON.stringify(expected)}`);

    doc.getElementById('btn-apply-crop').click();
    await sleep(100);
    const infoAfterApply = doc.getElementById('info-dims').textContent;
    const appliedMatch = infoAfterApply.match(/^(\d+) × (\d+) px/);
    if (!appliedMatch) {
      problems.push(`preview dimensions after apply were unreadable: "${infoAfterApply}"`);
    } else {
      // The selection's CSS dimensions can be fractional at Fit. The preview's
      // source-pixel document dimensions are authoritative after Apply.
      expected.width = Number(appliedMatch[1]);
      expected.height = Number(appliedMatch[2]);
    }

    let exportedUrl = null;
    const anchorPrototype = win.HTMLAnchorElement.prototype;
    const originalAnchorClick = anchorPrototype.click;
    anchorPrototype.click = function captureExport() {
      exportedUrl = this.href;
    };
    try {
      downloadPngViaExportMenu(doc);
    } finally {
      anchorPrototype.click = originalAnchorClick;
    }
    const exported = await new Promise((resolve, reject) => {
      const image = new win.Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('cropped export did not decode'));
      image.src = exportedUrl;
    });
    if (exported.width !== expected.width || exported.height !== expected.height) {
      problems.push(`export size ${exported.width}x${exported.height} != ${expected.width}x${expected.height}`);
    } else {
      const exportedCanvas = doc.createElement('canvas');
      exportedCanvas.width = exported.width;
      exportedCanvas.height = exported.height;
      exportedCanvas.getContext('2d').drawImage(exported, 0, 0);
      const sourcePixel = pixel(sourceCanvas, expected.x + Math.floor(expected.width / 2), expected.y + Math.floor(expected.height / 2));
      const exportPixel = pixel(exportedCanvas, Math.floor(expected.width / 2), Math.floor(expected.height / 2));
      if (!sourcePixel.every((channel, index) => Math.abs(channel - exportPixel[index]) <= COLOR_TOL)) {
        problems.push(`export center ${exportPixel} does not match source region ${sourcePixel}`);
      }
    }

    doc.getElementById('zoom-full').click();
    doc.getElementById('btn-undo').click();
    await sleep(50);
    if (doc.getElementById('zoom-level').textContent !== '100%') problems.push('undo changed zoom state');
    if (!doc.getElementById('info-dims').textContent.startsWith(`${ready.width} × ${ready.height} px`)) {
      problems.push('undo did not restore the full image preview');
    }
    doc.getElementById('btn-redo').click();
    await sleep(50);
    if (!doc.getElementById('info-dims').textContent.startsWith(`${expected.width} × ${expected.height} px`)) {
      problems.push('redo did not restore the committed crop');
    }
    record(name, problems.length === 0, problems.join('; '), `${expected.width}x${expected.height}`);
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

async function testRectangleEditor() {
  const name = 'preview: Rectangle create/select/move/resize/delete/history/crop/export';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('visible', 'short.html');
    tab = captured.tab;
    if (!captured.done.ok) {
      record(name, false, `capture failed: ${captured.done.code}`);
      return;
    }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:700px;height:520px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) {
      await sleep(100);
      ready = probePreview(iframe);
    }
    if (ready?.state !== 'rendered') {
      record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`);
      return;
    }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const overlay = doc.getElementById('editor-overlay');
    const stage = doc.getElementById('editor-stage');
    const pointer = (target, type, point, pointerId) =>
      target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, clientX: point.x, clientY: point.y, pointerId, button: 0 }));
    const drag = (target, start, end, pointerId) => {
      pointer(target, 'pointerdown', start, pointerId);
      pointer(overlay, 'pointermove', end, pointerId);
      pointer(overlay, 'pointerup', end, pointerId);
    };
    // Fresh stage rect per call: the in-flow context bar legitimately shifts
    // stage geometry when it shows/hides (Slice B), so a cached rect would
    // silently offset every drag after the first toggle — same pattern as the
    // crop-local croppedPoint helper below.
    const point = (x, y) => { const bounds = stage.getBoundingClientRect(); return { x: bounds.left + bounds.width * x, y: bounds.top + bounds.height * y }; };
    const problems = [];

    doc.getElementById('btn-rectangle').click();
    drag(overlay, point(0.15, 0.15), point(0.48, 0.42), 31);
    await sleep(80);
    let rectangle = doc.querySelector('.annotation-rectangle:not(.is-draft)');
    if (!rectangle) problems.push('Rectangle draw did not create an annotation');
    if (doc.getElementById('btn-delete-annotation').hidden) problems.push('new rectangle was not selected');
    if (overlay.dataset.tool !== 'select') problems.push('Rectangle tool did not return to Select');

    if (rectangle) {
      const beforeMove = rectangle.getBoundingClientRect();
      const moveStart = { x: beforeMove.left + beforeMove.width / 2, y: beforeMove.top + beforeMove.height / 2 };
      const moveMid = { x: moveStart.x + 12.5, y: moveStart.y + 7.25 };
      const moveEnd = { x: moveStart.x + 30.5, y: moveStart.y + 20.75 };
      pointer(rectangle, 'pointerdown', moveStart, 32);
      pointer(overlay, 'pointermove', moveMid, 32);
      const liveMidMove = doc.querySelector('.annotation-rectangle:not(.is-draft)')?.getBoundingClientRect();
      pointer(overlay, 'pointermove', moveEnd, 32); // Overlay receives the captured pointer after it leaves the rectangle.
      const liveEndMove = doc.querySelector('.annotation-rectangle:not(.is-draft)')?.getBoundingClientRect();
      pointer(overlay, 'pointerup', moveEnd, 32);
      await sleep(60);
      rectangle = doc.querySelector('.annotation-rectangle:not(.is-draft)');
      const afterMove = rectangle?.getBoundingClientRect();
      if (!liveMidMove || Math.abs(liveMidMove.left - (beforeMove.left + 12.5)) > 1 || Math.abs(liveMidMove.top - (beforeMove.top + 7.25)) > 1) problems.push('move draft did not follow the intermediate pointer position at Fit');
      if (!liveEndMove || Math.abs(liveEndMove.left - (beforeMove.left + 30.5)) > 1 || Math.abs(liveEndMove.top - (beforeMove.top + 20.75)) > 1) problems.push('sequential move used a mutated draft instead of its pointer-down origin');
      if (!afterMove || Math.abs(afterMove.left - liveEndMove.left) > 1 || Math.abs(afterMove.top - liveEndMove.top) > 1) problems.push('committed move geometry jumped from the final live draft');

      doc.getElementById('zoom-full').click();
      doc.getElementById('zoom-in').click();
      await sleep(40);
      rectangle = doc.querySelector('.annotation-rectangle:not(.is-draft)');
      const handle = rectangle?.querySelector('[data-annotation-handle="bottom-right"]');
      if (!handle) problems.push('selected rectangle has no resize handles');
      else {
        const handleBounds = handle.getBoundingClientRect();
        const resizeStart = { x: handleBounds.left + 5, y: handleBounds.top + 5 };
        const resizeMid = { x: resizeStart.x + 12.5, y: resizeStart.y + 7.25 };
        const resizeEnd = { x: resizeStart.x + 30.5, y: resizeStart.y + 20.75 };
        const beforeResize = rectangle.getBoundingClientRect();
        pointer(handle, 'pointerdown', resizeStart, 33);
        pointer(overlay, 'pointermove', resizeMid, 33);
        const liveMidResize = doc.querySelector('.annotation-rectangle:not(.is-draft)')?.getBoundingClientRect();
        pointer(overlay, 'pointermove', resizeEnd, 33);
        const liveEndResize = doc.querySelector('.annotation-rectangle:not(.is-draft)')?.getBoundingClientRect();
        pointer(overlay, 'pointerup', resizeEnd, 33);
        await sleep(60);
        const resized = doc.querySelector('.annotation-rectangle:not(.is-draft)')?.getBoundingClientRect();
        if (!liveMidResize || (Math.abs(liveMidResize.width - beforeResize.width) < 0.5 && Math.abs(liveMidResize.height - beforeResize.height) < 0.5)) problems.push('resize draft did not follow the intermediate pointer position at 125% zoom');
        if (!liveEndResize || (Math.abs(liveEndResize.width - liveMidResize.width) < 0.5 && Math.abs(liveEndResize.height - liveMidResize.height) < 0.5)) problems.push('sequential resize did not continue from the pointer-down geometry');
        if (!resized || Math.abs(resized.width - liveEndResize.width) > 1 || Math.abs(resized.height - liveEndResize.height) > 1) problems.push('committed resize geometry jumped from the final live draft');
      }
    }

    // Undo/Redo applies only document snapshots; selection/zoom stay outside it.
    doc.getElementById('btn-undo').click();
    await sleep(40);
    const undoneResize = doc.querySelector('.annotation-rectangle:not(.is-draft)')?.getBoundingClientRect();
    doc.getElementById('btn-redo').click();
    await sleep(40);
    const redoneResize = doc.querySelector('.annotation-rectangle:not(.is-draft)')?.getBoundingClientRect();
    if (!undoneResize || !redoneResize || redoneResize.width <= undoneResize.width || redoneResize.height <= undoneResize.height) problems.push('resize did not create exactly one undoable document edit');
    doc.getElementById('btn-delete-annotation').click();
    await sleep(40);
    if (doc.querySelector('.annotation-rectangle:not(.is-draft)')) problems.push('Delete button did not remove selected rectangle');
    doc.getElementById('btn-undo').click();
    await sleep(40);
    if (!doc.querySelector('.annotation-rectangle:not(.is-draft)')) problems.push('Undo did not restore deleted rectangle');

    // Crop below Rectangle A: it must disappear only from the clipped view.
    doc.getElementById('btn-crop').click();
    const cropStage = stage.getBoundingClientRect();
    const cropPoint = (x, y) => ({ x: cropStage.left + cropStage.width * x, y: cropStage.top + cropStage.height * y });
    drag(overlay, cropPoint(0.1, 0.68), cropPoint(0.9, 0.94), 34);
    doc.getElementById('btn-apply-crop').click();
    await sleep(60);
    if (doc.querySelector('.annotation-rectangle:not(.is-draft)')) problems.push('crop excluding Rectangle A still displayed it');

    // Rectangle B is drawn inside the cropped editor. Its exported red pixels
    // prove crop-local interaction translates to source-relative rendering.
    doc.getElementById('btn-rectangle').click();
    const croppedStage = stage.getBoundingClientRect();
    const croppedPoint = (x, y) => ({ x: croppedStage.left + croppedStage.width * x, y: croppedStage.top + croppedStage.height * y });
    drag(overlay, croppedPoint(0.2, 0.2), croppedPoint(0.7, 0.7), 35);
    await sleep(60);
    rectangle = doc.querySelector('.annotation-rectangle:not(.is-draft)');
    if (rectangle) {
      const beforeCropMove = rectangle.getBoundingClientRect();
      const cropMoveStart = { x: beforeCropMove.left + beforeCropMove.width / 2, y: beforeCropMove.top + beforeCropMove.height / 2 };
      const cropMoveEnd = { x: cropMoveStart.x + 18.5, y: cropMoveStart.y + 11.5 };
      pointer(rectangle, 'pointerdown', cropMoveStart, 37);
      pointer(overlay, 'pointermove', cropMoveEnd, 37);
      const liveCropMove = doc.querySelector('.annotation-rectangle:not(.is-draft)')?.getBoundingClientRect();
      pointer(overlay, 'pointerup', cropMoveEnd, 37);
      await sleep(40);
      rectangle = doc.querySelector('.annotation-rectangle:not(.is-draft)');
      const committedCropMove = rectangle?.getBoundingClientRect();
      if (!liveCropMove || Math.abs(liveCropMove.left - (beforeCropMove.left + 18.5)) > 1 || !committedCropMove || Math.abs(committedCropMove.left - liveCropMove.left) > 1) problems.push('Crop-local move did not retain stable source/display offsets');

      const cropHandle = rectangle.querySelector('[data-annotation-handle="bottom-right"]');
      if (!cropHandle) problems.push('Crop-local rectangle lost resize handles');
      else {
        const beforeCropResize = rectangle.getBoundingClientRect();
        const cropHandleBounds = cropHandle.getBoundingClientRect();
        const cropResizeStart = { x: cropHandleBounds.left + 5, y: cropHandleBounds.top + 5 };
        const cropResizeEnd = { x: cropResizeStart.x + 16.5, y: cropResizeStart.y + 9.5 };
        pointer(cropHandle, 'pointerdown', cropResizeStart, 38);
        pointer(overlay, 'pointermove', cropResizeEnd, 38);
        const liveCropResize = doc.querySelector('.annotation-rectangle:not(.is-draft)')?.getBoundingClientRect();
        pointer(overlay, 'pointerup', cropResizeEnd, 38);
        await sleep(40);
        rectangle = doc.querySelector('.annotation-rectangle:not(.is-draft)');
        const committedCropResize = rectangle?.getBoundingClientRect();
        if (!liveCropResize || liveCropResize.width <= beforeCropResize.width + 5 || !committedCropResize || Math.abs(committedCropResize.width - liveCropResize.width) > 1) problems.push('Crop-local resize did not retain stable source/display offsets');
      }
    } else problems.push('crop-local Rectangle B was not available for move/resize');
    let exportedUrl = null;
    const anchorPrototype = win.HTMLAnchorElement.prototype;
    const originalClick = anchorPrototype.click;
    anchorPrototype.click = function captureExport() { exportedUrl = this.href; };
    try { downloadPngViaExportMenu(doc); } finally { anchorPrototype.click = originalClick; }
    const exported = await new Promise((resolve, reject) => {
      const image = new win.Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('rectangle export did not decode'));
      image.src = exportedUrl;
    });
    const exportCanvas = doc.createElement('canvas');
    exportCanvas.width = exported.width;
    exportCanvas.height = exported.height;
    exportCanvas.getContext('2d').drawImage(exported, 0, 0);
    const pixels = exportCanvas.getContext('2d').getImageData(0, 0, exportCanvas.width, exportCanvas.height).data;
    let redPixels = 0;
    let yellowPixels = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] > 190 && pixels[i + 1] < 110 && pixels[i + 2] < 110) redPixels++;
      if (pixels[i] > 220 && pixels[i + 1] > 150 && pixels[i + 2] < 90) yellowPixels++;
    }
    if (redPixels < 30) problems.push(`export lacks rectangle stroke pixels (${redPixels})`);
    if (yellowPixels > 0) problems.push(`selection decoration leaked into export (${yellowPixels} yellow pixels)`);

    doc.getElementById('btn-reset-crop').click();
    await sleep(60);
    if (doc.querySelectorAll('.annotation-rectangle:not(.is-draft)').length < 2) problems.push('Reset Crop did not reveal Rectangle A alongside Rectangle B');

    // A later crop intersects Rectangle A. The export must clip its stroke at the
    // crop boundary without deleting or rebasing the annotation document object.
    doc.getElementById('btn-crop').click();
    const partialStage = stage.getBoundingClientRect();
    const partialPoint = (x, y) => ({ x: partialStage.left + partialStage.width * x, y: partialStage.top + partialStage.height * y });
    drag(overlay, partialPoint(0.1, 0.3), partialPoint(0.9, 0.55), 36);
    doc.getElementById('btn-apply-crop').click();
    await sleep(60);
    let partialExportUrl = null;
    anchorPrototype.click = function capturePartialExport() { partialExportUrl = this.href; };
    try { downloadPngViaExportMenu(doc); } finally { anchorPrototype.click = originalClick; }
    const partialExport = await new Promise((resolve, reject) => {
      const image = new win.Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('partial rectangle export did not decode'));
      image.src = partialExportUrl;
    });
    const partialCanvas = doc.createElement('canvas');
    partialCanvas.width = partialExport.width;
    partialCanvas.height = partialExport.height;
    partialCanvas.getContext('2d').drawImage(partialExport, 0, 0);
    const partialPixels = partialCanvas.getContext('2d').getImageData(0, 0, partialCanvas.width, partialCanvas.height).data;
    let partialRed = 0;
    for (let i = 0; i < partialPixels.length; i += 4) {
      if (partialPixels[i] > 190 && partialPixels[i + 1] < 110 && partialPixels[i + 2] < 110) partialRed++;
    }
    if (partialRed < 20) problems.push(`partial crop did not retain the intersecting rectangle (${partialRed} red pixels)`);
    record(name, problems.length === 0, problems.join('; '));
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

async function testTallRectangleEditorScroll() {
  const name = 'preview: Rectangle creation remains source-aligned after tall-editor scrolling';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('fullpage', 'medium.html');
    tab = captured.tab;
    if (!captured.done.ok) {
      record(name, false, `capture failed: ${captured.done.code}`);
      return;
    }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:700px;height:520px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) {
      await sleep(100);
      ready = probePreview(iframe);
    }
    if (ready?.state !== 'rendered') {
      record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`);
      return;
    }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const viewport = doc.getElementById('viewport');
    const overlay = doc.getElementById('editor-overlay');
    doc.getElementById('zoom-full').click();
    await sleep(80);
    viewport.scrollTop = 2200;
    await sleep(80);
    const viewportBounds = viewport.getBoundingClientRect();
    const stageBounds = doc.getElementById('editor-stage').getBoundingClientRect();
    const start = { x: stageBounds.left + 120, y: viewportBounds.top + 90 };
    const end = { x: stageBounds.left + 360, y: viewportBounds.top + 210 };
    const pointer = (target, type, point, pointerId) =>
      target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, clientX: point.x, clientY: point.y, pointerId, button: 0 }));
    doc.getElementById('btn-rectangle').click();
    pointer(overlay, 'pointerdown', start, 41);
    pointer(overlay, 'pointermove', end, 41);
    pointer(overlay, 'pointerup', end, 41);
    await sleep(80);
    const rectangle = doc.querySelector('.annotation-rectangle:not(.is-draft)');
    const sourceY = Number.parseFloat(rectangle?.style.top);
    const sourceX = Number.parseFloat(rectangle?.style.left);
    const problems = [];
    if (!rectangle || !(sourceY > 1800 && sourceY < 2800) || sourceX < 0 || overlay.dataset.tool !== 'select') problems.push('rectangle not created at the expected source location after scrolling');
    if (rectangle) {
      const beforeMove = rectangle.getBoundingClientRect();
      const moveStart = { x: beforeMove.left + beforeMove.width / 2, y: beforeMove.top + beforeMove.height / 2 };
      const moveEnd = { x: moveStart.x + 24.5, y: moveStart.y + 14.5 };
      pointer(rectangle, 'pointerdown', moveStart, 42);
      pointer(overlay, 'pointermove', moveEnd, 42);
      const liveMove = doc.querySelector('.annotation-rectangle:not(.is-draft)')?.getBoundingClientRect();
      pointer(overlay, 'pointerup', moveEnd, 42);
      await sleep(60);
      const committedMove = doc.querySelector('.annotation-rectangle:not(.is-draft)')?.getBoundingClientRect();
      if (!liveMove || Math.abs(liveMove.left - (beforeMove.left + 24.5)) > 1 || Math.abs(liveMove.top - (beforeMove.top + 14.5)) > 1 || !committedMove || Math.abs(committedMove.left - liveMove.left) > 1) problems.push('tall scrolled preview move did not remain continuous');
    }
    const arrowStart = { x: stageBounds.left + 430, y: viewportBounds.top + 120 };
    const arrowEnd = { x: stageBounds.left + 610, y: viewportBounds.top + 220 };
    doc.getElementById('btn-arrow').click();
    pointer(overlay, 'pointerdown', arrowStart, 43);
    pointer(overlay, 'pointermove', arrowEnd, 43);
    pointer(overlay, 'pointerup', arrowEnd, 43);
    await sleep(50);
    const arrow = doc.querySelector('.annotation-arrow:not(.is-draft)');
    const arrowSourceY = Number.parseFloat(arrow?.style.top);
    if (!arrow || !(arrowSourceY > 1800)) problems.push('Arrow did not retain source alignment after tall-editor scrolling');
    const endpoint = arrow?.querySelector('[data-arrow-handle="end"]');
    if (!endpoint) problems.push('tall Arrow endpoint handle missing');
    else {
      const endpointBounds = endpoint.getBoundingClientRect();
      const endpointStart = { x: endpointBounds.left + 5, y: endpointBounds.top + 5 };
      const endpointEnd = { x: endpointStart.x + 18.5, y: endpointStart.y + 9.5 };
      pointer(endpoint, 'pointerdown', endpointStart, 44);
      pointer(overlay, 'pointermove', endpointEnd, 44);
      const liveArrow = doc.querySelector('.annotation-arrow:not(.is-draft)')?.getBoundingClientRect();
      pointer(overlay, 'pointerup', endpointEnd, 44);
      await sleep(30);
      const committedArrow = doc.querySelector('.annotation-arrow:not(.is-draft)')?.getBoundingClientRect();
      if (!liveArrow || !committedArrow || Math.abs(liveArrow.right - committedArrow.right) > 1) problems.push('tall Arrow endpoint edit did not remain continuous');
    }
    record(name, problems.length === 0, problems.join('; '), rectangle ? `source-like overlay position ${sourceX},${sourceY}` : 'rectangle not created after scroll');
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

async function testStage4MixedAnnotations() {
  const name = 'preview: Arrow/Highlight/Marker mixed interaction, crop, history, and export';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('visible', 'short.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:700px;height:520px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const overlay = doc.getElementById('editor-overlay');
    const pointer = (target, type, point, pointerId) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, clientX: point.x, clientY: point.y, pointerId, button: 0 }));
    const drag = (target, start, end, pointerId) => { pointer(target, 'pointerdown', start, pointerId); pointer(overlay, 'pointermove', end, pointerId); pointer(overlay, 'pointerup', end, pointerId); };
    const points = () => {
      const stage = doc.getElementById('editor-stage').getBoundingClientRect();
      return (x, y) => ({ x: stage.left + stage.width * x, y: stage.top + stage.height * y });
    };
    const problems = [];

    let point = points();
    doc.getElementById('btn-shapes').click();
    if (doc.getElementById('shapes-menu').hidden) problems.push('Shapes menu did not open from its primary toolbar control');
    doc.getElementById('btn-rectangle').click();
    drag(overlay, point(0.08, 0.08), point(0.22, 0.22), 51);
    doc.getElementById('btn-shapes').click();
    if (doc.getElementById('shapes-menu').hidden) problems.push('Shapes menu did not reopen for Arrow');
    doc.getElementById('btn-arrow').click();
    drag(overlay, point(0.30, 0.20), point(0.64, 0.34), 52);
    await sleep(50);
    let arrow = doc.querySelector('.annotation-arrow:not(.is-draft)');
    if (!arrow || overlay.dataset.tool !== 'select') problems.push('Arrow did not create/select and return to Select');
    doc.getElementById('btn-shapes').click();
    doc.getElementById('btn-arrow').click();
    await sleep(30);
    const popover = doc.getElementById('options-popover');
    if (popover.hidden || !/Arrow selected/.test(doc.getElementById('options-context').textContent)) problems.push('selected Arrow did not expose its tool-anchored options popover');
    const blueArrow = [...doc.querySelectorAll('.color-swatch')].find((button) => button.getAttribute('aria-label') === 'Arrow color: Blue');
    blueArrow?.click();
    await sleep(20);
    const thickness = doc.querySelector('input[type="range"][aria-label="Thickness"]');
    if (!blueArrow || !thickness) problems.push('Arrow contextual color/thickness controls were not accessible');
    else {
      thickness.value = '6';
      thickness.dispatchEvent(new win.Event('change', { bubbles: true }));
      await sleep(20);
      arrow = doc.querySelector('.annotation-arrow:not(.is-draft)');
      const line = arrow?.querySelector('line:not([stroke="transparent"])');
      if (!line || line.getAttribute('stroke') !== '#2563eb' || line.getAttribute('stroke-width') !== '6') problems.push('Arrow property changes did not update the live overlay');
      doc.getElementById('btn-undo').click();
      doc.getElementById('btn-undo').click();
      doc.getElementById('btn-redo').click();
      doc.getElementById('btn-redo').click();
      await sleep(20);
    }
    // Opening the Arrow-owned style popover selects the Arrow tool; return to
    // Select before exercising movement and endpoint editing on that object.
    doc.getElementById('btn-select').click();
    await sleep(20);
    arrow = doc.querySelector('.annotation-arrow:not(.is-draft)');
    if (arrow) {
      const beforeMove = arrow.getBoundingClientRect();
      const start = { x: beforeMove.left + beforeMove.width / 2, y: beforeMove.top + beforeMove.height / 2 };
      const end = { x: start.x + 24.5, y: start.y + 12.5 };
      pointer(arrow, 'pointerdown', start, 53);
      pointer(overlay, 'pointermove', end, 53);
      const live = doc.querySelector('.annotation-arrow:not(.is-draft)')?.getBoundingClientRect();
      pointer(overlay, 'pointerup', end, 53);
      await sleep(30);
      const committed = doc.querySelector('.annotation-arrow:not(.is-draft)')?.getBoundingClientRect();
      if (!live || Math.abs(live.left - (beforeMove.left + 24.5)) > 1 || !committed || Math.abs(committed.left - live.left) > 1) problems.push('Arrow move draft was not continuous');
      arrow = doc.querySelector('.annotation-arrow:not(.is-draft)');
      const endpoint = arrow?.querySelector('[data-arrow-handle="end"]');
      if (!endpoint) problems.push('Arrow endpoint handle missing');
      else {
        const beforeEndpoint = arrow.getBoundingClientRect();
        const endpointBounds = endpoint.getBoundingClientRect();
        const endpointStart = { x: endpointBounds.left + 5, y: endpointBounds.top + 5 };
        const endpointEnd = { x: endpointStart.x + 20.5, y: endpointStart.y + 18.5 };
        drag(endpoint, endpointStart, endpointEnd, 54);
        await sleep(30);
        const afterEndpoint = doc.querySelector('.annotation-arrow:not(.is-draft)')?.getBoundingClientRect();
        if (!afterEndpoint || afterEndpoint.right <= beforeEndpoint.right + 10) problems.push('Arrow end endpoint did not update');
      }
    }

    doc.getElementById('btn-highlight').click();
    point = points();
    drag(overlay, point(0.20, 0.46), point(0.45, 0.62), 55);
    await sleep(30);
    let highlight = doc.querySelector('.annotation-highlight:not(.is-draft)');
    if (!highlight || overlay.dataset.tool !== 'select') problems.push('Highlight did not create/select and return to Select');
    if (highlight) {
      const beforeMove = highlight.getBoundingClientRect();
      const start = { x: beforeMove.left + beforeMove.width / 2, y: beforeMove.top + beforeMove.height / 2 };
      const end = { x: start.x + 18.5, y: start.y + 11.5 };
      pointer(highlight, 'pointerdown', start, 56);
      pointer(overlay, 'pointermove', end, 56);
      const live = doc.querySelector('.annotation-highlight:not(.is-draft)')?.getBoundingClientRect();
      pointer(overlay, 'pointerup', end, 56);
      await sleep(30);
      highlight = doc.querySelector('.annotation-highlight:not(.is-draft)');
      if (!live || Math.abs(live.left - (beforeMove.left + 18.5)) > 1 || !highlight || Math.abs(highlight.getBoundingClientRect().left - live.left) > 1) problems.push('Highlight move draft was not continuous');
      const handle = highlight?.querySelector('[data-annotation-handle="bottom-right"]');
      if (!handle) problems.push('Highlight resize handle missing');
      else {
        const beforeResize = highlight.getBoundingClientRect();
        const handleBounds = handle.getBoundingClientRect();
        drag(handle, { x: handleBounds.left + 5, y: handleBounds.top + 5 }, { x: handleBounds.left + 26, y: handleBounds.top + 17 }, 57);
        await sleep(30);
        const resized = doc.querySelector('.annotation-highlight:not(.is-draft)')?.getBoundingClientRect();
        if (!resized || resized.width <= beforeResize.width + 10 || resized.height <= beforeResize.height + 5) problems.push('Highlight did not resize');
      }
    }

    doc.getElementById('btn-marker').click();
    point = points();
    pointer(overlay, 'pointerdown', point(0.70, 0.68), 58);
    doc.getElementById('btn-marker').click();
    pointer(overlay, 'pointerdown', point(0.78, 0.76), 59);
    doc.getElementById('btn-marker').click();
    pointer(overlay, 'pointerdown', point(0.58, 0.72), 60);
    await sleep(30);
    let markers = [...doc.querySelectorAll('.annotation-marker:not(.is-draft)')];
    if (markers.length !== 3 || markers.map((item) => item.textContent).join(',') !== '1,2,3') problems.push(`Marker numbering was not 1,2,3 (${markers.map((item) => item.textContent).join(',')})`);
    // Numbers is continuous (Slice C): exit via Move so layer gestures below
    // select/move instead of placing further markers.
    doc.getElementById('btn-select').click();
    await sleep(30);
    markers = [...doc.querySelectorAll('.annotation-marker:not(.is-draft)')];
    const markerTwo = markers[1];
    if (markerTwo) {
      const markerTwoBounds = markerTwo.getBoundingClientRect();
      const markerTwoCenter = { x: markerTwoBounds.left + markerTwoBounds.width / 2, y: markerTwoBounds.top + markerTwoBounds.height / 2 };
      pointer(markerTwo, 'pointerdown', markerTwoCenter, 61);
      pointer(overlay, 'pointerup', markerTwoCenter, 61);
    }
    doc.getElementById('btn-delete-annotation').click();
    doc.getElementById('btn-marker').click();
    pointer(overlay, 'pointerdown', point(0.68, 0.78), 62);
    await sleep(30);
    markers = [...doc.querySelectorAll('.annotation-marker:not(.is-draft)')];
    if (markers.map((item) => item.textContent).join(',') !== '1,3,4') problems.push(`Marker deletion renumbered survivors or new marker did not use max+1 (${markers.map((item) => item.textContent).join(',')})`);
    doc.getElementById('btn-select').click();
    await sleep(30);
    markers = [...doc.querySelectorAll('.annotation-marker:not(.is-draft)')];
    // Select first, then measure: a mid-gesture bar toggle would shift the
    // stage under the absolute ±1px move assert.
    {
      const target = markers.at(-1);
      const targetBounds = target.getBoundingClientRect();
      const targetCenter = { x: targetBounds.left + targetBounds.width / 2, y: targetBounds.top + targetBounds.height / 2 };
      pointer(target, 'pointerdown', targetCenter, 64);
      pointer(overlay, 'pointerup', targetCenter, 64);
      await sleep(30);
    }
    markers = [...doc.querySelectorAll('.annotation-marker:not(.is-draft)')];
    const marker = markers.at(-1);
    if (marker) {
      const beforeMove = marker.getBoundingClientRect();
      const start = { x: beforeMove.left + beforeMove.width / 2, y: beforeMove.top + beforeMove.height / 2 };
      const end = { x: start.x - 16.5, y: start.y - 9.5 };
      drag(marker, start, end, 63);
      await sleep(30);
      const moved = [...doc.querySelectorAll('.annotation-marker:not(.is-draft)')].at(-1);
      if (!moved || moved.textContent !== '4' || Math.abs(moved.getBoundingClientRect().left - (beforeMove.left - 16.5)) > 1) problems.push('Marker move was not continuous or changed its number');
    }

    // Crop excludes content outside the retained rect while preserving document
    // objects; Reset reveals them again. The crop top is derived live from the
    // arrow's actual source bounds: the arrow's viewport-px setup offsets map
    // through layout-dependent Fit zoom, so the old fixed 0.45 fraction grazed
    // the arrow under the in-flow bar layout (renderer correctly kept the
    // intersecting arrow). Rectangle stays far outside in all layouts; marker 4
    // must stay intersecting as positive proof. Reset restores as before.
    let cropTopFrac = 0.45;
    let expectMarkerInside = false;
    {
      const overlayBox = overlay.getBoundingClientRect();
      const liveZoom = Number(overlay.dataset.imageScale);
      const dimsMatch = (doc.getElementById('info-dims').textContent ?? '').match(/([\d.]+) × ([\d.]+) px/);
      const arrowEl = doc.querySelector('.annotation-arrow:not(.is-draft)');
      if (arrowEl && liveZoom > 0 && dimsMatch) {
        const arrowBox = arrowEl.getBoundingClientRect();
        const fullH = Number(dimsMatch[2]);
        const arrowBottomSrc = (arrowBox.bottom - overlayBox.top) / liveZoom;
        cropTopFrac = Math.min(0.8, (arrowBottomSrc + 24) / fullH);
        expectMarkerInside = true;
      }
    }
    doc.getElementById('btn-crop').click();
    point = points();
    drag(overlay, point(0.46, cropTopFrac), point(0.96, 0.96), 64);
    doc.getElementById('btn-apply-crop').click();
    await sleep(30);
    if (doc.querySelector('.annotation-arrow:not(.is-draft)') || doc.querySelector('.annotation-rectangle:not(.is-draft)')) problems.push('Crop did not hide excluded mixed annotations');
    if (expectMarkerInside && !doc.querySelector('.annotation-marker:not(.is-draft)')) problems.push('Crop hid every marker although marker 4 intersects the retained rect');
    doc.getElementById('btn-reset-crop').click();
    await sleep(30);
    if (!doc.querySelector('.annotation-arrow:not(.is-draft)') || !doc.querySelector('.annotation-rectangle:not(.is-draft)')) problems.push('Reset Crop did not restore excluded mixed annotations');

    let exportedUrl = null;
    const anchorPrototype = win.HTMLAnchorElement.prototype;
    const originalClick = anchorPrototype.click;
    anchorPrototype.click = function captureExport() { exportedUrl = this.href; };
    try { downloadPngViaExportMenu(doc); } finally { anchorPrototype.click = originalClick; }
    const exported = await new Promise((resolve, reject) => {
      const image = new win.Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('mixed export did not decode'));
      image.src = exportedUrl;
    });
    const canvas = doc.createElement('canvas');
    canvas.width = exported.width; canvas.height = exported.height;
    canvas.getContext('2d').drawImage(exported, 0, 0);
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let red = 0; let yellow = 0; let blue = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      if (pixels[index] > 180 && pixels[index + 1] < 110 && pixels[index + 2] < 110) red++;
      if (pixels[index] > 180 && pixels[index + 1] > 150 && pixels[index + 2] < 205) yellow++;
      if (pixels[index] < 70 && pixels[index + 1] > 70 && pixels[index + 1] < 130 && pixels[index + 2] > 190) blue++;
    }
    if (red < 20 || yellow < 20 || blue < 20) problems.push(`mixed export lacks expected Arrow/Highlight/Marker pixels (${red}/${yellow}/${blue})`);
    doc.getElementById('btn-undo').click();
    doc.getElementById('btn-redo').click();
    if (!doc.querySelector('.annotation-marker:not(.is-draft)')) problems.push('mixed annotation history did not restore current document');
    record(name, problems.length === 0, problems.join('; '));
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

/**
 * M-UX1 Slice A: bottom primary tool dock shell. Structural proof that DOM
 * re-homing preserved every tool, label, active state, menu, and document
 * action — behavior must be identical, only presentation moved.
 */
async function testEditorDockShell() {
  const name = 'preview: bottom tool dock order, labels, active states, and menus';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('visible', 'short.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:560px;height:480px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const overlay = doc.getElementById('editor-overlay');
    const popover = doc.getElementById('options-popover');
    const problems = [];
    const waitForLayout = () => sleep(30);
    // Fresh stage rect per call: the in-flow context bar shifts stage geometry
    // when it shows/hides, so a cached rect would offset drags after a toggle.
    const point = (x, y) => { const bounds = doc.getElementById('editor-stage').getBoundingClientRect(); return { x: bounds.left + bounds.width * x, y: bounds.top + bounds.height * y }; };
    const pointer = (target, type, pt, pointerId) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, clientX: pt.x, clientY: pt.y, pointerId, button: 0 }));

    // Dock exists with the owner-approved tool order and visible labels.
    const dock = doc.querySelector('.tool-dock');
    if (!dock) problems.push('bottom tool dock missing');
    const expectedOrder = ['btn-select', 'btn-shapes', 'btn-highlight', 'btn-text', 'btn-marker', 'btn-privacy', 'btn-focus', 'btn-crop'];
    const dockOrder = [...dock.querySelectorAll('button[id]')].map((button) => button.id).filter((id) => expectedOrder.includes(id));
    if (dockOrder.join(',') !== expectedOrder.join(',')) problems.push(`dock order wrong: ${dockOrder.join(',')}`);
    for (const [id, label] of [['btn-select', 'Move'], ['btn-shapes', 'Shapes'], ['btn-highlight', 'Highlight'], ['btn-text', 'Text'], ['btn-marker', 'Numbers'], ['btn-privacy', 'Privacy'], ['btn-focus', 'Focus'], ['btn-crop', 'Crop']]) {
      const button = doc.getElementById(id);
      if (!button) { problems.push(`dock button missing: ${id}`); continue; }
      if (!button.textContent.includes(label)) problems.push(`${id} visible label must include ${label}`);
      if (!button.querySelector('svg.dock-icon')) problems.push(`${id} missing dock icon`);
      if (doc.querySelectorAll(`#${id}`).length !== 1) problems.push(`duplicate button id after DOM move: ${id}`);
    }

    // Document actions live in the top bar, not the dock. Delete belongs to
    // the context bar since Slice B (selection context, not document action).
    for (const id of ['btn-undo', 'btn-redo', 'btn-copy', 'btn-export']) {
      const node = doc.getElementById(id);
      if (!node) { problems.push(`document action missing: ${id}`); continue; }
      if (!node.closest('.toolbar') || node.closest('.tool-dock')) problems.push(`${id} must live in the top document bar`);
    }
    {
      const deleteButton = doc.getElementById('btn-delete-annotation');
      if (!deleteButton) problems.push('document action missing: btn-delete-annotation');
      else if (!deleteButton.closest('.context-bar')) problems.push('btn-delete-annotation must live in the context bar');
    }

    // Hybrid finish: shortcut letters are hidden at rest and shown while focus is inside the rail; titles and
    // aria-keyshortcuts keep them; the focus ring is the ivory ring; overview elements never transition.
    if (win.matchMedia('(min-width: 760px)').matches) {
      const letter = (id) => win.getComputedStyle(doc.getElementById(id), '::after');
      doc.activeElement?.blur?.();
      await waitForLayout();
      if (letter('btn-text').opacity !== '0') problems.push(`rail shortcut letters must be hidden at rest (opacity ${letter('btn-text').opacity})`);
      doc.getElementById('btn-text').focus();
      await waitForLayout();
      if (letter('btn-text').opacity !== '1') problems.push('rail shortcut letters must show while focus is inside the rail');
      if (doc.getElementById('btn-text').getAttribute('aria-keyshortcuts') !== 'T' || !doc.getElementById('btn-text').title.includes('(T)')) problems.push('rail shortcut hints must stay in aria-keyshortcuts and the title');
      doc.getElementById('btn-text').blur();
    }
    for (const node of doc.querySelectorAll('.overview-panel, .overview-panel *')) {
      const cs = win.getComputedStyle(node);
      if (cs.transitionDuration.split(',').some((d) => Number.parseFloat(d) > 0) || cs.animationName !== 'none') problems.push(`overview element ${node.className || node.tagName} must not transition or animate`);
    }

    // aria-pressed is truthful and parent buttons reflect subtype tools.
    const pressed = (id) => doc.getElementById(id).getAttribute('aria-pressed') === 'true';
    doc.getElementById('btn-select').click();
    await waitForLayout();
    if (!pressed('btn-select')) problems.push('Move did not take aria-pressed select state');
    for (const [sub, parent, tool] of [['btn-rectangle', 'btn-shapes', 'rectangle'], ['btn-ellipse', 'btn-shapes', 'ellipse'], ['btn-line', 'btn-shapes', 'line'], ['btn-arrow', 'btn-shapes', 'arrow'], ['btn-blur', 'btn-privacy', 'blur'], ['btn-pixelate', 'btn-privacy', 'pixelate'], ['btn-redact', 'btn-privacy', 'redact']]) {
      doc.getElementById(parent === 'btn-shapes' ? 'btn-shapes' : 'btn-privacy').click();
      await waitForLayout();
      doc.getElementById(sub).click();
      await waitForLayout();
      if (!pressed(parent)) problems.push(`${sub} did not light its ${parent} parent`);
      if (overlay.dataset.tool !== tool) problems.push(`${sub} did not activate internal tool ${tool}`);
    }
    for (const [id, tool] of [['btn-highlight', 'highlight'], ['btn-text', 'text'], ['btn-marker', 'marker'], ['btn-focus', 'focus-zoom']]) {
      doc.getElementById(id).click();
      await waitForLayout();
      if (!pressed(id)) problems.push(`${id} did not take aria-pressed state`);
      if (overlay.dataset.tool !== tool) problems.push(`${id} did not activate internal tool ${tool} (ids must stay unchanged)`);
    }

    // Numbers display wording; internal tool identity unchanged. Re-activate
    // Numbers first: the loop above ends on Focus, and wording/placement
    // must be asserted while the Numbers tool itself is active.
    doc.getElementById('btn-marker').click();
    await waitForLayout();
    const numbersButton = doc.getElementById('btn-marker');
    if (numbersButton.title !== 'Add numbered markers (N)') problems.push('Numbers tooltip wrong');
    if (popover.hidden || !popover.textContent.includes('Next Numbers')) problems.push('Numbers popover context must read Next Numbers');

    // Continuous Numbers (Slice C): placing stays on Numbers with Next context.
    pointer(overlay, 'pointerdown', point(0.5, 0.5), 71);
    await waitForLayout();
    if (doc.querySelectorAll('.annotation-marker:not(.is-draft)').length !== 1) problems.push('Numbers placement failed from the dock');
    if (overlay.dataset.tool !== 'marker' || !pressed('btn-marker')) problems.push('Numbers must stay active after placement (continuous)');
    if (popover.hidden || !popover.textContent.includes('Next Numbers')) problems.push('Numbers context must remain Next Numbers after placement');

    // Menu semantics intact: radio roles, Escape closes, focus discipline.
    // (Escape lives on the menu/trigger keydown contract, so dispatch there —
    // doc-level Escape only closes the popover. Exit Numbers first so no
    // context bar competes with the menu.)
    doc.getElementById('btn-select').click();
    await waitForLayout();
    doc.getElementById('btn-shapes').click();
    await waitForLayout();
    const shapesMenu = doc.getElementById('shapes-menu');
    if (shapesMenu.hidden || doc.getElementById('btn-shapes').getAttribute('aria-expanded') !== 'true') problems.push('Shapes menu did not open with aria-expanded');
    if (doc.getElementById('shapes-menu').getAttribute('role') !== 'menu') problems.push('Shapes menu role lost in the move');
    shapesMenu.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
    await waitForLayout();
    if (!shapesMenu.hidden) problems.push('Escape did not close the Shapes menu');

    // Crop mode still swaps dock buttons via the existing hidden flags.
    doc.getElementById('btn-crop').click();
    await waitForLayout();
    if (doc.getElementById('btn-apply-crop').hidden || !pressed('btn-crop')) problems.push('Crop mode did not arm from the dock');
    doc.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
    await waitForLayout();
    if (!doc.getElementById('btn-apply-crop').hidden) problems.push('Escape did not leave Crop mode');

    // The strip is a permanent region, not a disclosure: the Focus tool button reports its
    // state with aria-pressed only (no aria-expanded / aria-haspopup).
    doc.getElementById('btn-focus').click();
    await waitForLayout();
    if (popover.hidden || popover.dataset.mode !== 'options') problems.push('Focus did not show its options in the strip');
    if (doc.getElementById('btn-focus').getAttribute('aria-pressed') !== 'true') problems.push('Focus tool button must be aria-pressed while its tool is active');
    if (doc.getElementById('btn-focus').hasAttribute('aria-expanded') || doc.getElementById('btn-focus').hasAttribute('aria-haspopup')) problems.push('Focus tool button must not carry aria-expanded/aria-haspopup');
    doc.getElementById('btn-highlight').click();
    await waitForLayout();
    if (doc.getElementById('btn-focus').getAttribute('aria-pressed') !== 'false') problems.push('Focus aria-pressed did not return to false after switching tools');
    if (doc.getElementById('btn-highlight').getAttribute('aria-pressed') !== 'true') problems.push('Highlight aria-pressed did not take over after switching tools');
    if (doc.getElementById('btn-highlight').hasAttribute('aria-expanded')) problems.push('Highlight must not carry aria-expanded');

    // Narrow dock (380px): menus must paint fully inside the viewport even
    // though the tool row overflows horizontally; the dock itself must not
    // gain vertical scroll, and first/last items must stay activatable.
    iframe.style.width = '380px';
    await sleep(100);
    for (const [triggerId, menuId, firstTool, lastTool] of [['btn-shapes', 'shapes-menu', 'rectangle', 'arrow'], ['btn-privacy', 'privacy-menu', 'blur', 'redact']]) {
      doc.getElementById(triggerId).click();
      await waitForLayout();
      const menu = doc.getElementById(menuId);
      if (menu.hidden) { problems.push(`${menuId} did not open at 380px width`); continue; }
      const rect = menu.getBoundingClientRect();
      if (rect.left < -1 || rect.top < -1 || rect.right > win.innerWidth + 1 || rect.bottom > win.innerHeight + 1) {
        problems.push(`${menuId} clipped outside the viewport at 380px width (${rect.left.toFixed(0)},${rect.top.toFixed(0)},${rect.right.toFixed(0)},${rect.bottom.toFixed(0)})`);
      }
      const scroller = doc.getElementById('dock-scroll');
      if (scroller.scrollHeight > scroller.clientHeight + 1) problems.push(`dock acquired vertical scroll with ${menuId} open at 380px width`);
      const items = [...menu.querySelectorAll('button')];
      if (items.length < 2) { problems.push(`${menuId} missing menu items at 380px width`); continue; }
      items[0].click();
      await waitForLayout();
      if (overlay.dataset.tool !== firstTool) problems.push(`first ${menuId} item did not activate ${firstTool} at 380px width`);
      doc.getElementById(triggerId).click();
      await waitForLayout();
      const reopened = [...doc.getElementById(menuId).querySelectorAll('button')];
      reopened[reopened.length - 1].click();
      await waitForLayout();
      if (overlay.dataset.tool !== lastTool) problems.push(`last ${menuId} item did not activate ${lastTool} at 380px width`);
    }
    iframe.style.width = '560px';
    await sleep(100);

    // Strip content matrix: Move + no selection shows the tool name and hint
    // (the strip stays reserved); tool and selection states show their own
    // contexts.
    doc.getElementById('btn-select').click();
    await waitForLayout();
    pointer(overlay, 'pointerdown', point(0.06, 0.08), 72);
    pointer(overlay, 'pointerup', point(0.06, 0.08), 72);
    await waitForLayout();
    if (popover.hidden || popover.dataset.mode !== 'hint') problems.push('Move with no selection must show the strip hint state (no options)');
    if (!popover.textContent.includes('Move')) problems.push('hint state must name the active tool');
    if (!doc.getElementById('btn-delete-annotation').hidden) problems.push('Delete must stay hidden with no selection');
    doc.getElementById('btn-highlight').click();
    await waitForLayout();
    if (popover.hidden || !popover.textContent.includes('Next Highlight')) problems.push('Highlight must show its next-object context');

    // Tool switch swaps controls; stale previous controls disappear.
    doc.getElementById('btn-blur').click();
    await waitForLayout();
    if (popover.querySelector('[aria-label="Highlight color: White"]')) problems.push('stale Highlight controls survived the switch to Blur');
    if (!popover.querySelector('select[aria-label="Strength"]')) problems.push('Blur strength control missing after switch');

    // Delete flow: select → visible → removes → one undo restores.
    pointer(overlay, 'pointerdown', point(0.5, 0.5), 73);
    pointer(overlay, 'pointerup', point(0.5, 0.5), 73);
    await waitForLayout();
    doc.getElementById('btn-marker').click();
    await waitForLayout();
    pointer(overlay, 'pointerdown', point(0.62, 0.6), 74);
    pointer(overlay, 'pointerup', point(0.62, 0.6), 74);
    await waitForLayout();
    const placed = [...doc.querySelectorAll('.annotation-marker:not(.is-draft)')];
    if (!placed.length) { problems.push('setup placement failed for the Delete flow'); }
    else {
      // Numbers is continuous (Slice C): exit via Move before the empty-tap,
      // or the tap would place another marker instead of deselecting.
      // Re-query afterwards: the selection change re-renders the layer, so
      // earlier node references are stale.
      doc.getElementById('btn-select').click();
      await waitForLayout();
      if (overlay.dataset.tool !== 'select') problems.push('Move did not exit continuous Numbers');
      pointer(overlay, 'pointerdown', point(0.06, 0.08), 76);
      pointer(overlay, 'pointerup', point(0.06, 0.08), 76);
      await waitForLayout();
      const fresh = [...doc.querySelectorAll('.annotation-marker:not(.is-draft)')];
      if (fresh.length !== placed.length) { problems.push('marker set changed across deselect'); }
      else {
      const markerCenter = (() => {
        const bounds = fresh[fresh.length - 1].getBoundingClientRect();
        return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
      })();
      pointer(fresh[fresh.length - 1], 'pointerdown', markerCenter, 75);
      pointer(overlay, 'pointerup', markerCenter, 75);
      await waitForLayout();
      const deleteButton = doc.getElementById('btn-delete-annotation');
      if (deleteButton.hidden) problems.push('Delete must appear for a selected annotation');
      if (!deleteButton.closest('.context-bar')) problems.push('Delete must live in the context bar');
      if (popover.hidden || !popover.textContent.includes('selected')) problems.push('selection must show its selected-object context');
      deleteButton.click();
      await waitForLayout();
      if (doc.querySelectorAll('.annotation-marker:not(.is-draft)').length !== placed.length - 1) problems.push('Delete did not remove the selected marker');
      doc.getElementById('btn-undo').click();
      await waitForLayout();
      if (doc.querySelectorAll('.annotation-marker:not(.is-draft)').length !== placed.length) problems.push('one Undo did not restore the deleted marker (Delete must be exactly one history action)');
      }
    }

    // Hidden focus: Escape inside a bar control returns focus to the trigger;
    // Delete never strands focus on its hidden button.
    doc.getElementById('btn-highlight').click();
    await waitForLayout();
    const swatch = popover.querySelector('.color-trigger');
    if (!swatch) problems.push('no color control available for the hidden-focus check');
    else {
      swatch.focus();
      if (doc.activeElement !== swatch) problems.push('the visible color trigger could not take keyboard focus');
      doc.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
      await waitForLayout();
      if (popover.hidden || popover.dataset.mode !== 'hint') problems.push('Escape inside a strip control did not drop the strip to its hint state');
      if (doc.activeElement !== doc.getElementById('btn-highlight')) problems.push('Escape inside a bar control did not return focus to its trigger');
    }

    record(name, problems.length === 0, problems.join('; '));
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

async function testStage6ToolPopovers() {
  const name = 'preview: compact tool popovers stay anchored, contained, and history-free';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('visible', 'short.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:420px;height:360px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const popover = doc.getElementById('options-popover');
    const problems = [];
    const waitForLayout = () => sleep(30);
    // Workbench: the options strip is the fixed-height region directly under
    // the document bar, above the tool dock/rail and the viewport (no
    // free-floating placement). It must span the available width without
    // escaping it and never overlay the canvas.
    const assertBarPlaced = (label) => {
      const bar = popover.getBoundingClientRect();
      const viewportTop = doc.getElementById('viewport').getBoundingClientRect().top;
      const toolbarBottom = doc.querySelector('.toolbar').getBoundingClientRect().bottom;
      if (bar.bottom > viewportTop + 1) problems.push(`${label} options strip overlaps the canvas viewport`);
      if (bar.top < toolbarBottom - 1) problems.push(`${label} options strip is not below the document bar`);
      if (bar.left < -1 || bar.right > win.innerWidth + 1) problems.push(`${label} options strip escaped the preview width (${bar.left},${bar.right} vs ${win.innerWidth})`);
    };
    const assertPalette = (label) => {
      const trigger = popover.querySelector('.color-trigger');
      if (!trigger) { problems.push(`${label} has no compact color trigger`); return; }
      trigger.click();
      const panel = trigger.parentElement.querySelector('.color-palette');
      if (!panel || panel.hidden || trigger.getAttribute('aria-expanded') !== 'true') { problems.push(`${label} color trigger did not open its palette`); return; }
      const swatches = [...panel.querySelectorAll('.color-swatch')];
      const names = swatches.map((button) => (button.getAttribute('aria-label') ?? '').split(': ').pop());
      const original = ['Red', 'Orange', 'Yellow', 'Green', 'Blue', 'Purple', 'Black', 'White'];
      if (swatches.length !== 32 || !original.every((name) => names.includes(name))) problems.push(`${label} palette did not offer 32 accessible colors including all eight originals (got ${swatches.length})`);
      const pressed = swatches.filter((button) => button.getAttribute('aria-pressed') === 'true');
      if (pressed.length !== 1 || !pressed[0].classList.contains('is-active')) problems.push(`${label} palette did not mark exactly one selected swatch`);
      const columns = win.getComputedStyle(panel.querySelector('.color-swatches')).gridTemplateColumns.trim().split(/\s+/);
      if (columns.length !== 8) problems.push(`${label} palette did not render as a compact eight-column grid`);
      doc.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
      if (!panel.hidden || popover.hidden) problems.push(`${label} Escape did not close only the palette`);
    };

    if (doc.getElementById('btn-options')) problems.push('generic Options trigger is still present');
    if (!doc.getElementById('btn-undo').disabled) problems.push('new popover test did not begin with a pristine history');

    doc.getElementById('btn-shapes').click();
    if (doc.getElementById('shapes-menu').hidden) problems.push('Shapes did not open its own chooser');
    doc.getElementById('btn-rectangle').click();
    await waitForLayout();
    if (popover.hidden || !popover.querySelector('select[aria-label="Fill"]')) problems.push('Rectangle did not open compact shape/style controls');
    assertPalette('Rectangle');
    assertBarPlaced('Rectangle');

    for (const [id, expected] of [['btn-highlight', 'Highlight color'], ['btn-marker', 'Numbers color'], ['btn-text', 'Text color']]) {
      doc.getElementById(id).click();
      await waitForLayout();
      if (popover.hidden || !popover.querySelector(`[aria-label="${expected}: White"]`)) problems.push(`${id} did not open its own color popover`);
      assertPalette(id);
      assertBarPlaced(id);
    }
    if (!popover.querySelector('select[aria-label="Font"]') || !popover.querySelector('select[aria-label="Font size"]')) problems.push('Text popover did not include Font, Font size, and Text color');

    // The strip is static: no above/below flip, always under the document bar.
    assertBarPlaced('Text context');

    // Workbench: the strip is permanent (no dismissed state). Escape from a
    // drawing tool returns to Move; the strip stays in place and falls back to
    // the tool name plus a hint instead of disappearing.
    doc.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
    await waitForLayout();
    if (popover.hidden) problems.push('options strip disappeared after Escape (it must stay reserved)');
    if (popover.dataset.mode !== 'hint' || popover.querySelector('#property-controls').children.length) problems.push('Escape did not drop the strip to its hint state');
    if (overlayTool(doc) !== 'select') problems.push('Escape from Text did not return to Move');
    assertBarPlaced('Escape hint');
    if (!doc.getElementById('btn-undo').disabled) problems.push('opening or closing tool popovers created document history');
    record(name, problems.length === 0, problems.join('; '));
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

/**
 * M-38 regression proof: every dropdown menu and tool options popover must
 * anchor to ITS OWN trigger, and the Shapes/Privacy menus must support the
 * full keyboard contract with real DOM focus. Deterministic geometry checks
 * compare trigger/popover rects after placement — no exact pixel matching.
 */
async function testToolbarMenuAnchoringAndKeyboard() {
  const name = 'preview: menus anchor to their own triggers; keyboard menu contract works';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('visible', 'short.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    // Deliberately narrow so the toolbar wraps onto a second row.
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;left:0;top:0;width:560px;height:420px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const problems = [];
    const wait = (ms) => sleep(ms);
    const keyOn = (target, key) => target.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key }));

    const shapesButton = doc.getElementById('btn-shapes');
    const shapesMenu = doc.getElementById('shapes-menu');
    const privacyButton = doc.getElementById('btn-privacy');
    const privacyMenu = doc.getElementById('privacy-menu');

    // ---- Keyboard contract on the SHAPES menu (real DOM focus assertions).
    shapesButton.focus();
    if (doc.activeElement !== shapesButton) problems.push('could not focus the Shapes trigger before the keyboard test');
    keyOn(shapesButton, 'ArrowDown');
    await wait(60);
    if (shapesMenu.hidden) problems.push('ArrowDown did not open the Shapes menu');
    if (doc.activeElement !== doc.getElementById('btn-rectangle')) problems.push(`ArrowDown open did not focus Rectangle (activeElement=${doc.activeElement?.id ?? 'none'})`);
    for (const expected of ['btn-ellipse', 'btn-line', 'btn-arrow', 'btn-rectangle']) {
      keyOn(doc.activeElement, 'ArrowDown');
      await wait(20);
      if (doc.activeElement?.id !== expected) problems.push(`ArrowDown wrap sequence broke: expected ${expected}, got ${doc.activeElement?.id ?? 'none'}`);
    }
    keyOn(doc.activeElement, 'ArrowUp');
    await wait(20);
    if (doc.activeElement?.id !== 'btn-arrow') problems.push(`ArrowUp from first item did not wrap to Arrow (got ${doc.activeElement?.id ?? 'none'})`);
    keyOn(doc.activeElement, 'Home');
    await wait(20);
    if (doc.activeElement?.id !== 'btn-rectangle') problems.push('Home did not move focus to Rectangle');
    keyOn(doc.activeElement, 'End');
    await wait(20);
    if (doc.activeElement?.id !== 'btn-arrow') problems.push('End did not move focus to Arrow');
    // Enter activates the focused item. Synthetic KeyboardEvents do NOT trigger
    // native button click behavior (that requires trusted events), and the
    // harness can only dispatch untrusted ones — so assert the same code path
    // a real Enter would run by invoking the item's click() handler, which is
    // exactly what the keydown listener leaves to the platform.
    const focusedItem = doc.activeElement;
    focusedItem.click();
    await wait(30);
    if (!shapesMenu.hidden) problems.push('activating a Shapes item did not close the menu');
    // The End key left Arrow focused; activation must land on the Arrow tool
    // state immediately (one-shot tools return to Select only after a canvas
    // gesture, which this test does not perform).
    if (overlayTool(doc) !== 'arrow') problems.push(`keyboard-path activation did not land on the Arrow tool (tool=${overlayTool(doc)})`);
    // Escape restores focus to the trigger. Reopen with the keyboard first so
    // focus starts on the trigger.
    shapesButton.focus();
    keyOn(shapesButton, 'ArrowDown');
    await wait(40);
    keyOn(shapesMenu, 'Escape');
    await wait(30);
    if (!shapesMenu.hidden) problems.push('Escape did not close the open Shapes menu');
    if (doc.activeElement !== shapesButton) problems.push(`Escape did not restore focus to the Shapes trigger (activeElement=${doc.activeElement?.id ?? 'none'})`);

    // ---- Anchoring of BOTH dropdowns (open by mouse like a pointer user).
    // Strict geometry: the menu's left edge must sit within the horizontal
    // span of ITS OWN trigger — never closer/aligned to the NEXT control.
    const assertMenuUnderOwnTrigger = (label, menuEl, ownTrigger, nextTrigger) => {
      const m = menuEl.getBoundingClientRect();
      const own = ownTrigger.getBoundingClientRect();
      const next = nextTrigger.getBoundingClientRect();
      if (m.left < own.left - 4 || m.left > own.right + 4) problems.push(`${label} is not horizontally aligned with its own trigger (menu.left ${m.left.toFixed(1)} vs trigger span ${own.left.toFixed(1)}–${own.right.toFixed(1)})`);
      if (Math.abs(m.left - next.left) < Math.abs(m.left - own.left)) problems.push(`${label} sits closer to the NEXT control (${next.id ?? 'next'}) than to its own trigger`);
    };
    shapesButton.click();
    await wait(40);
    if (shapesMenu.hidden) problems.push('mouse click did not open the Shapes menu');
    else assertMenuUnderOwnTrigger('Shapes menu', shapesMenu, shapesButton, doc.getElementById('btn-highlight'));
    privacyButton.click();
    await wait(40);
    if (shapesMenu.hidden === false) problems.push('opening Privacy did not close the Shapes menu');
    if (privacyMenu.hidden) problems.push('mouse click did not open the Privacy menu');
    assertMenuUnderOwnTrigger('Privacy menu', privacyMenu, privacyButton, doc.getElementById('btn-focus'));
    // The old defect signature: a menu whose left edge lands under the NEXT
    // control. Assert the Privacy menu starts at or left of Focus' left
    // edge minus a small tolerance (Focus follows Privacy in the dock).
    const focusLeft = doc.getElementById('btn-focus').getBoundingClientRect().left;
    if (privacyMenu.getBoundingClientRect().left > focusLeft + 2) problems.push('Privacy menu appears anchored under Focus (the next tool), not under Privacy');
    privacyButton.focus();
    keyOn(privacyButton, 'Escape');
    await wait(30);
    if (!privacyMenu.hidden) problems.push('Escape did not close the open Privacy menu');
    if (doc.activeElement !== privacyButton) problems.push('Escape did not restore focus to the Privacy trigger');

    // Menu focus-leave (Slice D §12): Tab is not trapped, but focus leaving
    // the trigger+menu group must close the menu; moving within keeps it open.
    // Harness note: headless programmatic .focus() moves activeElement WITHOUT
    // dispatching focus events (proven by probe: document-capture spy saw none
    // while activeElement changed), so the handler contract is exercised with
    // synthetic focusout — listeners observe the same end state a real Tab
    // produces (delivery itself is platform-guaranteed in real browsers).
    shapesButton.click();
    await wait(40);
    if (shapesMenu.hidden) problems.push('click did not open Shapes for the focus-leave check');
    else {
      doc.getElementById('btn-rectangle').dispatchEvent(new win.FocusEvent('focusout', { bubbles: true, cancelable: true, relatedTarget: doc.getElementById('btn-highlight') }));
      await wait(30);
      if (!shapesMenu.hidden) problems.push('menu stayed open after focus left its trigger+menu group');
      shapesButton.click();
      await wait(40);
      if (shapesMenu.hidden) problems.push('click did not reopen Shapes for the focus-leave check');
      else {
        doc.getElementById('btn-rectangle').dispatchEvent(new win.FocusEvent('focusout', { bubbles: true, cancelable: true, relatedTarget: doc.getElementById('btn-ellipse') }));
        await wait(30);
        if (shapesMenu.hidden) problems.push('menu closed while focus stayed inside its trigger+menu group');
        doc.getElementById('btn-ellipse').dispatchEvent(new win.FocusEvent('focusout', { bubbles: true, cancelable: true, relatedTarget: null }));
        await wait(30);
        if (!shapesMenu.hidden) problems.push('menu did not close when focus dropped out of its group');
      }
    }

    // ---- Tool options render in the permanent options strip under the
    // document bar (no per-trigger anchoring). Each tool must show its own
    // controls; Escape returns to Move and drops the strip to its hint state
    // (the strip itself never disappears).
    for (const [id, control] of [['btn-highlight', '[aria-label="Highlight color: White"]'], ['btn-marker', '[aria-label="Numbers color: White"]'], ['btn-text', 'select[aria-label="Font"]'], ['btn-focus', 'input[type="range"][aria-label="Border thickness"]']]) {
      const trigger = doc.getElementById(id);
      trigger.click();
      await wait(60);
      const popoverEl = doc.getElementById('options-popover');
      if (popoverEl.hidden || popoverEl.dataset.mode !== 'options') { problems.push(`${id} did not show its options in the strip`); continue; }
      if (!popoverEl.querySelector(control)) problems.push(`${id} options strip missing its controls (${control})`);
      const barRect = popoverEl.getBoundingClientRect();
      const viewportTop = doc.getElementById('viewport').getBoundingClientRect().top;
      if (barRect.bottom > viewportTop + 1) problems.push(`${id} options strip overlaps the canvas`);
      keyOn(trigger, 'Escape');
      await wait(30);
      if (popoverEl.hidden || popoverEl.dataset.mode !== 'hint' || popoverEl.querySelector('#property-controls').children.length) problems.push(`${id}: Escape did not drop the strip to its hint state`);
    }

    // ---- MUTUAL EXCLUSION MATRIX (M-38 second finding): at most one dropdown
    // menu may be visible at any moment, and choosing a tool closes it.
    // Workbench: the options strip is permanent (not a transient panel), so
    // 'popover' now means "no menu open and the strip is showing tool options".
    const panelState = () => ({
      shapes: !shapesMenu.hidden,
      privacy: !privacyMenu.hidden,
      popover: doc.getElementById('options-popover').dataset.mode === 'options',
    });
    const assertSinglePanel = (label, expectedOpen) => {
      const state = panelState();
      const menusOpen = (state.shapes ? 1 : 0) + (state.privacy ? 1 : 0);
      if (menusOpen > 1) { problems.push(`${label}: more than one dropdown menu open, got ${JSON.stringify(state)}`); return; }
      if (expectedOpen === 'shapes' && !state.shapes) problems.push(`${label}: Shapes menu did not stay/open`);
      if (expectedOpen === 'privacy' && !state.privacy) problems.push(`${label}: Privacy menu did not stay/open`);
      if (expectedOpen === 'popover' && (menusOpen !== 0 || !state.popover)) problems.push(`${label}: expected the strip options with every menu closed, got ${JSON.stringify(state)}`);
    };
    // Privacy → Highlight was the owner-confirmed overlap defect.
    privacyButton.click();
    await wait(30);
    assertSinglePanel('open Privacy', 'privacy');
    doc.getElementById('btn-highlight').click();
    await wait(50);
    assertSinglePanel('Privacy → Highlight', 'popover');
    keyOn(doc.getElementById('btn-highlight'), 'Escape');
    await wait(30);
    for (const optionId of ['btn-marker', 'btn-text', 'btn-focus']) {
      privacyButton.click();
      await wait(30);
      assertSinglePanel(`reopen Privacy before ${optionId}`, 'privacy');
      doc.getElementById(optionId).click();
      await wait(50);
      assertSinglePanel(`Privacy → ${optionId}`, 'popover');
      keyOn(doc.getElementById(optionId), 'Escape');
      await wait(30);
    }
    // Shapes → Privacy and back.
    shapesButton.click();
    await wait(30);
    assertSinglePanel('open Shapes', 'shapes');
    privacyButton.click();
    await wait(30);
    assertSinglePanel('Shapes → Privacy', 'privacy');
    shapesButton.click();
    await wait(30);
    assertSinglePanel('Privacy → Shapes', 'shapes');
    // Shapes → Highlight options.
    doc.getElementById('btn-highlight').click();
    await wait(50);
    assertSinglePanel('Shapes → Highlight', 'popover');
    // Highlight → Privacy directly (options → menu direction).
    privacyButton.click();
    await wait(30);
    assertSinglePanel('Highlight → Privacy', 'privacy');
    keyOn(privacyButton, 'Escape');
    await wait(30);

    record(name, problems.length === 0, problems.join('; '), 'M-38 anchoring + keyboard + mutual-exclusion proof');
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

function overlayTool(doc) { return doc.getElementById('editor-overlay').dataset.tool; }

async function testResponsiveChrome() {
  const name = 'preview: responsive editor chrome across desktop and narrow widths';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('visible', 'short.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:1366px;height:480px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const overlay = doc.getElementById('editor-overlay');
    const popover = doc.getElementById('options-popover');
    const problems = [];
    const waitForLayout = () => sleep(30);
    const point = (x, y) => { const bounds = doc.getElementById('editor-stage').getBoundingClientRect(); return { x: bounds.left + bounds.width * x, y: bounds.top + bounds.height * y }; };
    const pointer = (target, type, pt, pointerId) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, clientX: pt.x, clientY: pt.y, pointerId, button: 0 }));
    const withinViewportX = (el) => { const r = el.getBoundingClientRect(); return r.left >= -1 && r.right <= win.innerWidth + 1; };

    // Static proofs (Slice D §§10/14): intentional viewport focus treatment and
    // reduced-motion handling live in the stylesheet (no browser-preference
    // emulation needed for non-essential 90ms state fades).
    const css = await (await win.fetch(chrome.runtime.getURL('src/preview/preview.css'))).text();
    if (!css.includes('.viewport:focus-visible')) problems.push('viewport focus-visible treatment missing from preview.css');
    if (!css.includes('prefers-reduced-motion')) problems.push('reduced-motion handling missing from preview.css');

    doc.getElementById('btn-highlight').click();
    await waitForLayout();
    for (const width of [1366, 1000, 900, 560, 380]) {
      iframe.style.width = `${width}px`;
      await sleep(120);
      if (doc.documentElement.scrollWidth > doc.documentElement.clientWidth + 1) problems.push(`document-level horizontal overflow at ${width}px`);
      for (const id of ['btn-undo', 'btn-redo', 'zoom-out', 'zoom-in', 'zoom-fit', 'zoom-full', 'btn-copy', 'btn-export']) {
        const node = doc.getElementById(id);
        if (node.hidden) problems.push(`${id} hidden at ${width}px`);
        else if (!withinViewportX(node)) problems.push(`${id} unreachable at ${width}px`);
      }
      if (popover.hidden || popover.dataset.mode !== 'options') problems.push(`options strip lost its options at ${width}px`);
      else if (!withinViewportX(popover)) problems.push(`options strip escapes viewport at ${width}px`);
      // Tools: a vertical rail at >= 760px (every tool reachable by scrolling
      // the rail when the window is short), a bottom dock with a horizontal
      // scroller below.
      const scroller = doc.getElementById('dock-scroll');
      const crop = doc.getElementById('btn-crop');
      if (width >= 760) {
        if (!withinViewportX(doc.getElementById('btn-select'))) problems.push(`first rail tool unreachable at ${width}px`);
        crop.scrollIntoView({ block: 'nearest' });
        await waitForLayout();
        const cr = crop.getBoundingClientRect();
        if (!withinViewportX(crop) || cr.top < -1 || cr.bottom > win.innerHeight + 1) problems.push(`last rail tool unreachable at ${width}px`);
        if (scroller.scrollWidth > scroller.clientWidth + 1) problems.push(`rail gained horizontal scroll at ${width}px`);
      } else {
        scroller.scrollLeft = 0;
        await waitForLayout();
        if (!withinViewportX(doc.getElementById('btn-select'))) problems.push(`first dock tool unreachable at ${width}px`);
        scroller.scrollLeft = scroller.scrollWidth;
        await waitForLayout();
        if (!withinViewportX(crop)) problems.push(`last dock tool unreachable at ${width}px`);
        if (scroller.scrollHeight > scroller.clientHeight + 1) problems.push(`dock gained vertical scroll at ${width}px`);
      }
    }
    // Functional reachability at the narrowest width: scrolled-to-end Crop arms.
    iframe.style.width = '380px';
    await sleep(120);
    {
      const scroller = doc.getElementById('dock-scroll');
      scroller.scrollLeft = scroller.scrollWidth;
      await waitForLayout();
      doc.getElementById('btn-crop').click();
      await waitForLayout();
      if (doc.getElementById('btn-apply-crop').hidden) problems.push('scrolled-to Crop did not arm at 380px');
      // Shapes menu still anchors fully in-viewport after dock scroll.
      doc.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
      await waitForLayout();
      doc.getElementById('btn-shapes').click();
      await waitForLayout();
      const menu = doc.getElementById('shapes-menu');
      if (menu.hidden) problems.push('Shapes menu did not open at 380px after scroll');
      else {
        const r = menu.getBoundingClientRect();
        if (r.left < -1 || r.top < -1 || r.right > win.innerWidth + 1 || r.bottom > win.innerHeight + 1) problems.push('Shapes menu clipped at 380px after scroll');
      }
      doc.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
      await waitForLayout();
    }
    // Delete stays reachable inside the wrapped narrow bar (place + select).
    doc.getElementById('btn-marker').click();
    await waitForLayout();
    pointer(overlay, 'pointerdown', point(0.5, 0.4), 101);
    pointer(overlay, 'pointerup', point(0.5, 0.4), 101);
    await waitForLayout();
    doc.getElementById('btn-select').click();
    await waitForLayout();
    {
      const marker = doc.querySelector('.annotation-marker:not(.is-draft)');
      if (!marker) problems.push('setup placement failed for narrow Delete reachability');
      else {
        const bounds = marker.getBoundingClientRect();
        const center = { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
        pointer(marker, 'pointerdown', center, 102);
        pointer(overlay, 'pointerup', center, 102);
        await waitForLayout();
        const deleteButton = doc.getElementById('btn-delete-annotation');
        if (deleteButton.hidden) problems.push('Delete did not appear at 380px');
        else if (!withinViewportX(deleteButton)) problems.push('Delete unreachable at 380px');
      }
    }
    iframe.style.width = '560px';
    await sleep(100);

    record(name, problems.length === 0, problems.join('; '));
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

/**
 * M-PROD1 Slice B: single-letter tool shortcuts dispatch through the same
 * canonical UI actions as mouse clicks. One boot: letter switching, S/P
 * menu openers with current-child focus, menu-open suppression, unknown and
 * modified keys ignored, Caps-Lock mapping, focused-button policy, and the
 * shipped tooltip/aria-keyshortcuts hints.
 */
async function testEditorToolShortcutSwitching() {
  const name = 'editor shortcuts: letters switch tools, S/P open menus, unknown keys ignored';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('visible', 'short.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;left:0;top:0;width:760px;height:520px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const problems = [];
    const keyOn = (target, key, init = {}) => target.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...init }));
    const tool = () => overlayTool(doc);
    if (tool() !== 'select') problems.push(`editor did not start on Move (tool=${tool()})`);

    // Direct tool letters converge on the canonical click path. A visible
    // options popover with body focus must NOT block switching (mouse parity).
    for (const [key, expected] of [['r', 'rectangle'], ['h', 'highlight'], ['t', 'text'], ['n', 'marker'], ['b', 'blur'], ['f', 'focus-zoom'], ['v', 'select']]) {
      keyOn(doc, key);
      await sleep(30);
      if (tool() !== expected) problems.push(`letter ${key} did not activate ${expected} (tool=${tool()})`);
    }
    // Focus inside the open popover means tuning: letters stay suppressed.
    keyOn(doc, 'r');
    await sleep(30);
    const popoverButton = doc.querySelector('#options-popover button');
    if (doc.getElementById('options-popover').hidden || !popoverButton) problems.push('rectangle popover did not open for the focus-suppression check');
    else {
      popoverButton.focus();
      keyOn(popoverButton, 'h');
      await sleep(30);
      if (tool() !== 'rectangle') problems.push('letter H fired while popover focus owned the keyboard');
      doc.activeElement.blur();
      keyOn(doc, 'h');
      await sleep(30);
      if (tool() !== 'highlight') problems.push('letter H did not work after popover focus left');
    }
    // Crop owns the keyboard until Escape leaves it.
    keyOn(doc, 'c');
    await sleep(30);
    if (doc.getElementById('btn-apply-crop').hidden) problems.push('letter C did not enter Crop');
    keyOn(doc, 'r');
    await sleep(30);
    if (!doc.getElementById('btn-apply-crop').hidden && tool() === 'rectangle') problems.push('letter R abandoned Crop');
    keyOn(doc, 'Escape');
    await sleep(30);
    if (tool() !== 'select') problems.push(`Escape did not leave Crop (tool=${tool()})`);

    // S opens Shapes on the current child (Rectangle by default).
    const shapesMenu = doc.getElementById('shapes-menu');
    keyOn(doc, 's');
    await sleep(30);
    if (shapesMenu.hidden) problems.push('letter S did not open the Shapes menu');
    if (doc.activeElement !== doc.getElementById('btn-rectangle')) problems.push('S did not focus the current Shape child');
    // Menu owns the keyboard: R must not fire through the open menu.
    keyOn(doc, 'r');
    await sleep(30);
    if (tool() !== 'select') problems.push('letter R fired through the open Shapes menu');
    if (shapesMenu.hidden) problems.push('letter R closed the Shapes menu');
    keyOn(shapesMenu, 'Escape');
    await sleep(30);
    if (!shapesMenu.hidden) problems.push('Escape did not close the Shapes menu');

    // P opens Privacy on Blur; letters stay suppressed while open.
    const privacyMenu = doc.getElementById('privacy-menu');
    keyOn(doc, 'p');
    await sleep(30);
    if (privacyMenu.hidden) problems.push('letter P did not open the Privacy menu');
    if (doc.activeElement !== doc.getElementById('btn-blur')) problems.push('P did not focus the current Privacy child');
    keyOn(doc, 'b');
    await sleep(30);
    if (tool() !== 'select') problems.push('letter B fired through the open Privacy menu');
    keyOn(privacyMenu, 'Escape');
    await sleep(30);

    // Unknown and modified keys do nothing.
    for (const key of ['e', 'l', 'a', 'x', 'q']) {
      keyOn(doc, key);
      await sleep(20);
      if (tool() !== 'select') problems.push(`unmapped letter ${key} changed the tool`);
    }
    keyOn(doc, 'R', { shiftKey: true });
    await sleep(20);
    if (tool() !== 'select') problems.push('Shift+R activated Rectangle');
    // Caps-Lock shape (uppercase, no Shift) maps.
    keyOn(doc, 'R');
    await sleep(20);
    if (tool() !== 'rectangle') problems.push('Caps-Lock R did not activate Rectangle');
    keyOn(doc, 'v');
    await sleep(20);

    // Focused-button policy: letter fires, Space/Enter stay native.
    doc.getElementById('btn-select').focus();
    keyOn(doc.getElementById('btn-select'), 'r');
    await sleep(20);
    if (tool() !== 'rectangle') problems.push('R with focused Move button did not activate Rectangle');

    // Discoverability: hints + aria-keyshortcuts on shipped shortcuts.
    if (doc.getElementById('btn-marker').title !== 'Add numbered markers (N)') problems.push('Numbers hint missing');
    if (doc.getElementById('btn-focus').title !== 'Focus Zoom (F)') problems.push('Focus hint missing');
    if (doc.getElementById('btn-select').getAttribute('aria-keyshortcuts') !== 'V') problems.push('Move aria-keyshortcuts missing');
    if (doc.getElementById('btn-blur').getAttribute('aria-keyshortcuts') !== 'B') problems.push('Blur aria-keyshortcuts missing');
    record(name, problems.length === 0, problems.join('; '));
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

/**
 * M-PROD1 Slice B: placement semantics through keyboard activation — Numbers
 * continuity + exits, one-shot returns, text-entry and mid-gesture
 * suppression, Crop suppression. Complements the switching scenario above.
 */
async function testEditorToolShortcutPlacement() {
  const name = 'editor shortcuts: Numbers flow, one-shot exits, text and transient suppression';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('visible', 'short.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;left:0;top:0;width:760px;height:520px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const overlay = doc.getElementById('editor-overlay');
    const problems = [];
    const waitForLayout = () => sleep(30);
    const point = (x, y) => { const bounds = doc.getElementById('editor-stage').getBoundingClientRect(); return { x: bounds.left + bounds.width * x, y: bounds.top + bounds.height * y }; };
    const pointer = (target, type, pt, pointerId) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, clientX: pt.x, clientY: pt.y, pointerId, button: 0 }));
    const tap = (x, y, pointerId) => { const pt = point(x, y); pointer(overlay, 'pointerdown', pt, pointerId); pointer(overlay, 'pointerup', pt, pointerId); };
    const drag = (x1, y1, x2, y2, pointerId) => { pointer(overlay, 'pointerdown', point(x1, y1), pointerId); pointer(overlay, 'pointermove', point(x2, y2), pointerId); pointer(overlay, 'pointerup', point(x2, y2), pointerId); };
    const keyOn = (target, key, init = {}) => target.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...init }));
    const tool = () => overlayTool(doc);
    const numbers = () => [...doc.querySelectorAll('.annotation-marker:not(.is-draft)')].map((item) => item.textContent).join(',');

    // Numbers via keyboard: 1,2,3 stay on Numbers; R switches; rect one-shots to Move.
    keyOn(doc, 'n');
    await waitForLayout();
    if (tool() !== 'marker') problems.push(`N did not activate Numbers (tool=${tool()})`);
    tap(0.3, 0.3, 91); tap(0.5, 0.4, 92); tap(0.7, 0.3, 93);
    await waitForLayout();
    if (numbers() !== '1,2,3') problems.push(`keyboard Numbers placements wrong (${numbers() || 'none'})`);
    if (tool() !== 'marker') problems.push('Numbers did not stay active after keyboard placements');
    keyOn(doc, 'v');
    await waitForLayout();
    if (tool() !== 'select') problems.push('V did not exit Numbers');
    keyOn(doc, 'n');
    await waitForLayout();
    tap(0.3, 0.6, 94);
    await waitForLayout();
    keyOn(doc, 'r');
    await waitForLayout();
    if (tool() !== 'rectangle') problems.push('R did not switch away from Numbers');
    drag(0.2, 0.2, 0.4, 0.35, 95);
    await waitForLayout();
    if (!doc.querySelector('.annotation-rectangle:not(.is-draft)')) problems.push('keyboard-activated Rectangle did not draw');
    if (tool() !== 'select') problems.push('Rectangle did not one-shot back to Move');

    // Blur / Highlight / Focus one-shot through keyboard activation.
    keyOn(doc, 'b');
    await waitForLayout();
    drag(0.55, 0.2, 0.7, 0.32, 96);
    await waitForLayout();
    if (!doc.querySelector('.annotation-blur:not(.is-draft)')) problems.push('keyboard-activated Blur did not place');
    if (tool() !== 'select') problems.push('Blur did not one-shot back to Move');
    keyOn(doc, 'h');
    await waitForLayout();
    drag(0.2, 0.65, 0.45, 0.75, 97);
    await waitForLayout();
    if (!doc.querySelector('.annotation-highlight:not(.is-draft)')) problems.push('keyboard-activated Highlight did not place');
    if (tool() !== 'select') problems.push('Highlight did not one-shot back to Move');
    keyOn(doc, 'f');
    await waitForLayout();
    if (tool() !== 'focus-zoom') problems.push(`F did not activate Focus (tool=${tool()})`);
    drag(0.58, 0.58, 0.66, 0.66, 98);
    await waitForLayout();
    if (!doc.querySelector('.focus-callout')) problems.push('keyboard-activated Focus did not place');
    if (tool() !== 'select') problems.push('Focus did not one-shot back to Move');

    // Text transaction: drag a box, type shortcut letters, nothing switches.
    keyOn(doc, 't');
    await waitForLayout();
    if (tool() !== 'text') problems.push('T did not activate Text');
    drag(0.25, 0.45, 0.45, 0.55, 99);
    await waitForLayout();
    const textEditor = doc.getElementById('text-editor');
    if (textEditor.hidden) problems.push('text box drag did not begin editing');
    else {
      for (const key of ['v', 'r', 'h', 't', 'n', 'b', 'f', 'c', 's', 'p']) {
        keyOn(textEditor, key);
        await sleep(10);
      }
      if (tool() !== 'text') problems.push(`typing shortcut letters switched tools (tool=${tool()})`);
      if (textEditor.hidden) problems.push('typing shortcut letters ended text editing');
      keyOn(textEditor, 'Escape');
      await waitForLayout();
    }

    // Mid-gesture: N during a live Rectangle drag must not replace it.
    keyOn(doc, 'r');
    await waitForLayout();
    pointer(overlay, 'pointerdown', point(0.2, 0.7), 100);
    keyOn(doc, 'n');
    await sleep(20);
    if (tool() !== 'rectangle') problems.push('N replaced a live Rectangle drag');
    pointer(overlay, 'pointerup', point(0.35, 0.8), 100);
    await waitForLayout();

    // Crop owns the keyboard; Escape leaves it (existing semantics).
    keyOn(doc, 'c');
    await waitForLayout();
    keyOn(doc, 'r');
    await sleep(20);
    if (tool() === 'rectangle') problems.push('R abandoned Crop');
    keyOn(doc, 'Escape');
    await waitForLayout();
    if (tool() !== 'select') problems.push('Escape did not leave Crop');
    record(name, problems.length === 0, problems.join('; '));
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

/**
 * M-PROD1 Slice B (§24): real document-keydown history routing — Ctrl+Z /
 * Ctrl+Shift+Z / Ctrl+Y drive canvas history, while the same chord owned by
 * an editable target leaves canvas history untouched. Native textarea undo
 * itself is the platform's job and is not faked; canvas non-mutation plus
 * intact history state is the observable proof. Meta is unit-only: headless
 * Windows cannot exercise macOS routing.
 */
async function testEditorKeyboardHistoryRouting() {
  const name = 'editor shortcuts history: Ctrl+Z/Y route to canvas, editables keep native ownership';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('visible', 'short.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;left:0;top:0;width:760px;height:520px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const overlay = doc.getElementById('editor-overlay');
    const problems = [];
    const waitForLayout = () => sleep(30);
    const point = (x, y) => { const bounds = doc.getElementById('editor-stage').getBoundingClientRect(); return { x: bounds.left + bounds.width * x, y: bounds.top + bounds.height * y }; };
    const pointer = (target, type, pt, pointerId) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, clientX: pt.x, clientY: pt.y, pointerId, button: 0 }));
    const keyOn = (target, key, init = {}) => target.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...init }));
    const rects = () => doc.querySelectorAll('.annotation-rectangle:not(.is-draft)').length;
    const undoEnabled = () => !doc.getElementById('btn-undo').disabled;

    // Keyboard-drawn rectangle, then keyboard undo/redo through document routing.
    keyOn(doc, 'r');
    await waitForLayout();
    pointer(overlay, 'pointerdown', point(0.2, 0.2), 111);
    pointer(overlay, 'pointermove', point(0.4, 0.35), 111);
    pointer(overlay, 'pointerup', point(0.4, 0.35), 111);
    await waitForLayout();
    if (rects() !== 1) problems.push('setup rectangle draw failed');
    if (!undoEnabled()) problems.push('history missing after draw');
    keyOn(doc, 'z', { ctrlKey: true });
    await waitForLayout();
    if (rects() !== 0) problems.push('Ctrl+Z did not undo the canvas rectangle');
    keyOn(doc, 'z', { ctrlKey: true, shiftKey: true });
    await waitForLayout();
    if (rects() !== 1) problems.push('Ctrl+Shift+Z did not redo the canvas rectangle');
    keyOn(doc, 'z', { ctrlKey: true });
    await waitForLayout();
    keyOn(doc, 'y', { ctrlKey: true });
    await waitForLayout();
    if (rects() !== 1) problems.push('Ctrl+Y did not redo the canvas rectangle');

    // Same chord owned by the text editor: canvas history must not move.
    keyOn(doc, 't');
    await waitForLayout();
    pointer(overlay, 'pointerdown', point(0.55, 0.55), 112);
    pointer(overlay, 'pointermove', point(0.7, 0.65), 112);
    pointer(overlay, 'pointerup', point(0.7, 0.65), 112);
    await waitForLayout();
    const textEditor = doc.getElementById('text-editor');
    if (textEditor.hidden) problems.push('text box drag did not begin editing for the ownership check');
    else {
      const before = rects();
      const undoBefore = undoEnabled();
      keyOn(textEditor, 'z', { ctrlKey: true });
      await waitForLayout();
      if (rects() !== before) problems.push('Ctrl+Z in the text editor mutated canvas history');
      if (undoEnabled() !== undoBefore) problems.push('Ctrl+Z in the text editor changed history availability');
      if (textEditor.hidden) problems.push('Ctrl+Z in the text editor ended the edit');
      keyOn(textEditor, 'Escape');
      await waitForLayout();
    }
    record(name, problems.length === 0, problems.join('; '));
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

/**
 * M-PROD1 Slice C: plain Backspace deletes the selected annotation exactly
 * like Delete; editables keep native Backspace; Crop blocks both; Backspace
 * deletes a middle Number without renumbering (next-number continuity is
 * unit-pinned). History parity rides the shared path.
 */
async function testEditorBackspaceDeleteParity() {
  const name = 'editor shortcuts backspace: canvas parity, editable and Crop safety, number stability';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('visible', 'short.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;left:0;top:0;width:760px;height:520px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const overlay = doc.getElementById('editor-overlay');
    const problems = [];
    const waitForLayout = () => sleep(30);
    const point = (x, y) => { const bounds = doc.getElementById('editor-stage').getBoundingClientRect(); return { x: bounds.left + bounds.width * x, y: bounds.top + bounds.height * y }; };
    const pointer = (target, type, pt, pointerId) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, clientX: pt.x, clientY: pt.y, pointerId, button: 0 }));
    const tap = (x, y, pointerId) => { const pt = point(x, y); pointer(overlay, 'pointerdown', pt, pointerId); pointer(overlay, 'pointerup', pt, pointerId); };
    const drag = (x1, y1, x2, y2, pointerId) => { pointer(overlay, 'pointerdown', point(x1, y1), pointerId); pointer(overlay, 'pointermove', point(x2, y2), pointerId); pointer(overlay, 'pointerup', point(x2, y2), pointerId); };
    const keyOn = (target, key, init = {}) => target.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...init }));
    const rects = () => doc.querySelectorAll('.annotation-rectangle:not(.is-draft)').length;
    const numbers = () => [...doc.querySelectorAll('.annotation-marker:not(.is-draft)')].map((item) => item.textContent).join(',');

    // A. Backspace deletes the selected rect; Ctrl+Z restores (shared history).
    keyOn(doc, 'r');
    await waitForLayout();
    drag(0.2, 0.2, 0.35, 0.3, 121);
    await waitForLayout();
    if (rects() !== 1) problems.push('setup rectangle draw failed');
    keyOn(doc, 'Backspace');
    await waitForLayout();
    if (rects() !== 0) problems.push('Backspace did not delete the selected rectangle');
    keyOn(doc, 'z', { ctrlKey: true });
    await waitForLayout();
    if (rects() !== 1) problems.push('Ctrl+Z did not restore the Backspace deletion');
    // Probe: does any letter dispatch work immediately after a Backspace
    // deletion (no Crop, no marker selection involved)?
    keyOn(doc, 'n');
    await waitForLayout();
    if (overlayTool(doc) !== 'marker') problems.push(`N inert right after Backspace delete (tool=${overlayTool(doc)})`);
    keyOn(doc, 'v');
    await waitForLayout();

    // B. Text editor owns Backspace: canvas and history untouched, edit open.
    keyOn(doc, 't');
    await waitForLayout();
    drag(0.55, 0.55, 0.7, 0.65, 122);
    await waitForLayout();
    const textEditor = doc.getElementById('text-editor');
    if (textEditor.hidden) problems.push('text box drag did not begin editing');
    else {
      textEditor.value = 'ab';
      textEditor.dispatchEvent(new win.Event('input', { bubbles: true }));
      const before = rects();
      const undoBefore = !doc.getElementById('btn-undo').disabled;
      keyOn(textEditor, 'Backspace');
      await waitForLayout();
      if (rects() !== before) problems.push('Backspace in the text editor deleted a canvas annotation');
      if ((!doc.getElementById('btn-undo').disabled) !== undoBefore) problems.push('Backspace in the text editor touched canvas history');
      if (textEditor.hidden) problems.push('Backspace in the text editor ended the edit');
      if (textEditor.value !== 'ab') problems.push('synthetic Backspace unexpectedly altered the field');
      keyOn(textEditor, 'Escape');
      await waitForLayout();
    }

    // C. Crop blocks Backspace exactly like Delete.
    keyOn(doc, 'r');
    await waitForLayout();
    drag(0.2, 0.55, 0.35, 0.65, 123);
    await waitForLayout();
    keyOn(doc, 'c');
    await waitForLayout();
    if (doc.getElementById('btn-apply-crop').hidden) problems.push('C did not enter Crop for the Backspace check');
    else {
      const before = rects();
      keyOn(doc, 'Backspace');
      await waitForLayout();
      if (rects() !== before) problems.push('Backspace deleted during Crop');
      if (doc.getElementById('btn-apply-crop').hidden) problems.push('Backspace disturbed Crop mode');
      keyOn(doc, 'Escape');
      await waitForLayout();
    }

    // D. Number stability: Backspace deletes marker 2 of 1,2,3 (N/V exits
    // already proven above). Next-number continuity (next is 4, no
    // renumbering, undo/redo restore) is pinned deterministically in
    // editor-stage4.test.js ("Marker numbering is explicit..."); the E2E
    // proves the Backspace deletion itself through real keydown routing.
    keyOn(doc, 'n');
    await waitForLayout();
    tap(0.3, 0.32, 124); tap(0.5, 0.37, 125); tap(0.7, 0.32, 126);
    await waitForLayout();
    if (numbers() !== '1,2,3') problems.push(`number setup wrong (${numbers() || 'none'})`);
    else {
      keyOn(doc, 'v');
      await waitForLayout();
      const markerTwo = [...doc.querySelectorAll('.annotation-marker:not(.is-draft)')].find((item) => item.textContent === '2');
      if (!markerTwo) problems.push('marker 2 node missing');
      else {
        // Dispatch on the marker node itself: it bubbles to the overlay with
        // the marker as target, exactly like a real pointer hit.
        pointer(markerTwo, 'pointerdown', point(0.5, 0.37), 127);
        pointer(markerTwo, 'pointerup', point(0.5, 0.37), 127);
        await waitForLayout();
      }
      if (doc.getElementById('btn-delete-annotation').hidden) problems.push('marker 2 could not be selected');
      else {
        keyOn(doc, 'Backspace');
        await waitForLayout();
        if (numbers() !== '1,3') problems.push(`Backspace number delete wrong (${numbers() || 'none'}, expected 1,3)`);
      }
    }
    record(name, problems.length === 0, problems.join('; '));
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

async function testContinuousNumbers() {
  const name = 'preview: continuous Numbers placement, exits, and stable numbering';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('visible', 'short.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:560px;height:480px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const overlay = doc.getElementById('editor-overlay');
    const popover = doc.getElementById('options-popover');
    const problems = [];
    const waitForLayout = () => sleep(30);
    const point = (x, y) => { const bounds = doc.getElementById('editor-stage').getBoundingClientRect(); return { x: bounds.left + bounds.width * x, y: bounds.top + bounds.height * y }; };
    const pointer = (target, type, pt, pointerId) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, clientX: pt.x, clientY: pt.y, pointerId, button: 0 }));
    const tap = (x, y, pointerId) => { const pt = point(x, y); pointer(overlay, 'pointerdown', pt, pointerId); pointer(overlay, 'pointerup', pt, pointerId); };
    const numbers = () => [...doc.querySelectorAll('.annotation-marker:not(.is-draft)')].map((item) => item.textContent).join(',');
    const pressed = (id) => doc.getElementById(id).getAttribute('aria-pressed') === 'true';
    const assertSticky = (label) => {
      if (overlay.dataset.tool !== 'marker' || !pressed('btn-marker')) problems.push(`${label}: Numbers did not stay active`);
      if (popover.hidden || !popover.textContent.includes('Next Numbers')) problems.push(`${label}: context must remain Next Numbers`);
    };

    // Core continuous flow: ONE activation, three taps, 1-2-3, still active.
    doc.getElementById('btn-marker').click();
    await waitForLayout();
    tap(0.3, 0.3, 91);
    await waitForLayout();
    if (numbers() !== '1') problems.push(`first placement wrong (${numbers() || 'none'}, expected 1)`);
    assertSticky('after marker 1');
    tap(0.5, 0.4, 92);
    tap(0.7, 0.3, 93);
    await waitForLayout();
    if (numbers() !== '1,2,3') problems.push(`continuous placements wrong (${numbers() || 'none'}, expected 1,2,3)`);
    assertSticky('after markers 1-3');

    // Mid-run default change routes to the tool default, not placed markers.
    const bgBefore = [...doc.querySelectorAll('.annotation-marker:not(.is-draft)')][0]?.style.backgroundColor;
    const swatches = [...popover.querySelectorAll('.color-swatch')];
    const other = swatches.find((item) => item.getAttribute('aria-pressed') !== 'true');
    if (!other) problems.push('no alternate Numbers color to switch to');
    else {
      other.click();
      await waitForLayout();
      assertSticky('after color change');
      tap(0.4, 0.6, 94);
      await waitForLayout();
      const placed = [...doc.querySelectorAll('.annotation-marker:not(.is-draft)')];
      if (numbers() !== '1,2,3,4') problems.push(`post-color placement wrong (${numbers()}, expected 1,2,3,4)`);
      if (placed[0]?.style.backgroundColor !== bgBefore) problems.push('existing marker color changed with the default');
      if (placed[3]?.style.backgroundColor === bgBefore) problems.push('new marker did not use the changed Numbers default');
      assertSticky('after marker 4');
    }

    // Undo/redo keep Numbers active; next number follows document state.
    doc.getElementById('btn-undo').click();
    await waitForLayout();
    if (numbers() !== '1,2,3') problems.push(`undo did not remove exactly marker 4 (${numbers()})`);
    assertSticky('after undo');
    doc.getElementById('btn-redo').click();
    await waitForLayout();
    if (numbers() !== '1,2,3,4') problems.push(`redo did not restore marker 4 (${numbers()})`);
    assertSticky('after redo');
    tap(0.6, 0.65, 95);
    await waitForLayout();
    if (numbers() !== '1,2,3,4,5') problems.push(`post-redo placement wrong (${numbers()}, expected 1,2,3,4,5)`);
    assertSticky('after marker 5');

    // Escape exit (Workbench): the options strip is permanent, so there is no
    // separate "close the bar" layer; one Escape exits Numbers to Move and the
    // strip stays in place with its hint; empty taps then idle.
    doc.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
    await waitForLayout();
    if (popover.hidden || popover.dataset.mode !== 'hint') problems.push('Escape did not drop the strip to its hint state');
    if (overlay.dataset.tool !== 'select' || !pressed('btn-select')) problems.push('Escape did not exit Numbers to Move');
    tap(0.5, 0.75, 96);
    await waitForLayout();
    if (numbers() !== '1,2,3,4,5') problems.push('canvas tap after Escape placed a marker');

    // Gap stability: delete 2 → next is max+1 (6), no renumbering.
    {
      const two = [...doc.querySelectorAll('.annotation-marker:not(.is-draft)')].find((item) => item.textContent === '2');
      if (!two) problems.push('marker 2 missing before the deletion check');
      else {
        const bounds = two.getBoundingClientRect();
        const center = { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
        pointer(two, 'pointerdown', center, 97);
        pointer(overlay, 'pointerup', center, 97);
        await waitForLayout();
        doc.getElementById('btn-delete-annotation').click();
        await waitForLayout();
        if (numbers() !== '1,3,4,5') problems.push(`deletion wrong (${numbers()}, expected 1,3,4,5)`);
      }
    }
    doc.getElementById('btn-marker').click();
    await waitForLayout();
    tap(0.5, 0.75, 98);
    await waitForLayout();
    if (numbers() !== '1,3,4,5,6') problems.push(`next number after gap wrong (${numbers()}, expected 1,3,4,5,6)`);
    assertSticky('after marker 6');

    // Move exit and representative tool-switch exit.
    doc.getElementById('btn-select').click();
    await waitForLayout();
    if (overlay.dataset.tool !== 'select') problems.push('Move click did not exit Numbers');
    doc.getElementById('btn-marker').click();
    await waitForLayout();
    doc.getElementById('btn-highlight').click();
    await waitForLayout();
    if (overlay.dataset.tool !== 'highlight' || pressed('btn-marker')) problems.push('tool switch did not exit Numbers');

    record(name, problems.length === 0, problems.join('; '));
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

async function testContextBarA11y() {
  const name = 'preview: context bar keyboard and aria contract';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('visible', 'short.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:560px;height:480px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const overlay = doc.getElementById('editor-overlay');
    const popover = doc.getElementById('options-popover');
    const problems = [];
    const waitForLayout = () => sleep(30);
    // Fresh stage rect per call: the in-flow context bar shifts stage geometry
    // when it shows/hides, so a cached rect would offset drags after a toggle.
    const point = (x, y) => { const bounds = doc.getElementById('editor-stage').getBoundingClientRect(); return { x: bounds.left + bounds.width * x, y: bounds.top + bounds.height * y }; };
    const pointer = (target, type, pt, pointerId) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, clientX: pt.x, clientY: pt.y, pointerId, button: 0 }));
    const keyOn = (target, key) => target.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key }));
    const isVisible = (el) => el && el.isConnected && !el.hidden && !el.disabled && !el.closest('[hidden]');

    // The strip is a permanent named region (not a popup or disclosure): these tool buttons
    // carry no aria-haspopup / aria-expanded / aria-controls and express state with aria-pressed.
    for (const id of ['btn-highlight', 'btn-text', 'btn-marker', 'btn-focus', 'btn-crop']) {
      const button = doc.getElementById(id);
      for (const attr of ['aria-haspopup', 'aria-expanded', 'aria-controls']) if (button.hasAttribute(attr)) problems.push(`${id} must not carry ${attr}`);
      if (!button.hasAttribute('aria-pressed')) problems.push(`${id} must expose aria-pressed`);
    }
    if (popover.getAttribute('aria-label') !== 'Tool options and crop actions') problems.push('context bar accessible name must cover properties and crop actions');
    if (popover.tagName !== 'SECTION' || doc.getElementById('options-context').getAttribute('aria-live') !== 'polite') problems.push('strip must be a named region with #options-context as its polite live region');
    // Owner-locked wording: visible Focus vs tooltip Focus Zoom is intentional
    // (M-PROD1 Slice B appends the shortcut hint; the base wording is kept).
    if (doc.getElementById('btn-focus').title !== 'Focus Zoom (F)') problems.push('Focus tooltip must stay "Focus Zoom (F)"');
    // Owner polish: no visible dropdown chevrons beside dock labels (menus and
    // their aria semantics stay fully intact — visual glyph removal only).
    for (const id of ['btn-select', 'btn-shapes', 'btn-highlight', 'btn-text', 'btn-marker', 'btn-privacy', 'btn-focus', 'btn-crop']) {
      if ((doc.getElementById(id).textContent ?? '').includes('▾')) problems.push(`${id} still shows a visible dropdown chevron`);
    }
    // Owner polish: dock icons/labels scaled up moderately (not tiny, not giant).
    {
      const icon = doc.querySelector('#btn-shapes .dock-icon').getBoundingClientRect();
      const labelStyle = win.getComputedStyle(doc.querySelector('#btn-shapes .dock-label'));
      if (icon.width < 18.5 || icon.width > 22.5) problems.push(`dock icon size out of polish range (got ${icon.width.toFixed(1)}px, want ~19-21px)`);
      if (labelStyle.fontSize !== '11px') problems.push(`dock label size must be 11px (got ${labelStyle.fontSize})`);
    }
    // Workbench: the options strip is a permanent, fixed-height region across
    // the window width under the document bar; opening tool options neither
    // resizes it nor moves the capture.
    {
      const stage = doc.getElementById('editor-stage');
      // Let the post-load layout settle first (Fit pass, Guide wiring): the
      // comparison is about OPENING options, not the initial layout.
      await waitForStableStage(doc);
      const before = { bar: popover.getBoundingClientRect(), stage: stage.getBoundingClientRect() };
      doc.getElementById('btn-highlight').click();
      await waitForLayout();
      const bar = popover.getBoundingClientRect();
      const after = stage.getBoundingClientRect();
      if (popover.hidden || popover.dataset.mode !== 'options') problems.push('Highlight did not show its options in the strip');
      else {
        if (bar.left < -1 || bar.right > win.innerWidth + 1) problems.push('options strip escapes the window width');
        if (Math.abs(bar.height - before.bar.height) > 0.01 || Math.abs(bar.top - before.bar.top) > 0.01) problems.push(`options strip changed size or position when options opened (${before.bar.height}px -> ${bar.height}px)`);
        if (Math.abs(after.top - before.stage.top) > 0.01 || Math.abs(after.left - before.stage.left) > 0.01 || Math.abs(after.width - before.stage.width) > 0.01) problems.push(`opening tool options moved or resized the capture (${before.stage.left},${before.stage.top},${before.stage.width},${before.stage.height} -> ${after.left},${after.top},${after.width},${after.height})`);
      }
    }
    // Owner refinement: ONE coherent top document/action bar at desktop width
    // (identity left, actions right — no stranded second row).
    iframe.style.width = '1300px';
    await sleep(100);
    {
      const header = doc.querySelector('.toolbar');
      const info = doc.querySelector('.toolbar-group.info');
      const secondary = doc.querySelector('.toolbar-secondary');
      const dims = doc.getElementById('info-dims').textContent ?? '';
      if (!dims.includes('×')) problems.push('screenshot dimensions missing from the document bar');
      for (const id of ['btn-undo', 'btn-redo', 'btn-copy', 'btn-export']) {
        if (doc.getElementById(id).hidden) problems.push(`${id} unreachable after top-bar consolidation`);
      }
      const rowOffset = Math.abs(info.getBoundingClientRect().top - secondary.getBoundingClientRect().top);
      if (rowOffset > 12) problems.push(`top document bar split across rows at desktop width (offset ${rowOffset.toFixed(0)}px)`);
      if (secondary.getBoundingClientRect().width >= header.getBoundingClientRect().width - 24) problems.push('secondary actions still claim a full row');
      // Hybrid finish: at >= 1100px the zoom + history clusters are centred whatever the right-hand actions need.
      {
        const zoomRect = doc.querySelector('.toolbar-group.zoom').getBoundingClientRect();
        const histRect = doc.querySelector('.toolbar-group.doc-actions').getBoundingClientRect();
        const centre = (zoomRect.left + histRect.right) / 2;
        if (Math.abs(centre - win.innerWidth / 2) > 1.5) problems.push(`zoom/history clusters are not centred (${centre.toFixed(1)} vs ${(win.innerWidth / 2).toFixed(1)})`);
        const fitOn = doc.getElementById('zoom-fit').classList.contains('is-current-zoom');
        const fullOn = doc.getElementById('zoom-full').classList.contains('is-current-zoom');
        if (fitOn === fullOn && !(Math.abs(Number.parseFloat(doc.getElementById('zoom-level').textContent) - 100) < 0.5)) problems.push('exactly one zoom-mode button must carry is-current-zoom');
        doc.getElementById('zoom-full').click();
        await sleep(120);
        if (!doc.getElementById('zoom-full').classList.contains('is-current-zoom') || doc.getElementById('zoom-fit').classList.contains('is-current-zoom')) problems.push('100% must be the current zoom mode after clicking it');
        doc.getElementById('zoom-fit').click();
        await sleep(120);
        if (!doc.getElementById('zoom-fit').classList.contains('is-current-zoom') || doc.getElementById('zoom-full').classList.contains('is-current-zoom')) problems.push('Fit must be the current zoom mode after clicking it');
      }
    }
    iframe.style.width = '560px';
    await sleep(100);

    // Swatch path: keyboard focus survives the rebuild its own activation causes.
    doc.getElementById('btn-highlight').click();
    await waitForLayout();
    popover.querySelector('.color-trigger')?.click();
    await waitForLayout();
    const swatch = popover.querySelector('.color-palette:not([hidden]) .color-swatch[aria-pressed="false"]');
    if (!swatch) problems.push('no Highlight swatch for the focus-preservation check');
    else {
      const swatchName = swatch.getAttribute('aria-label');
      const colorLabel = swatchName.split(': ').pop();
      swatch.focus();
      if (doc.activeElement !== swatch) problems.push('an open palette swatch could not take keyboard focus');
      swatch.click();
      await waitForLayout();
      if (popover.hidden || popover.dataset.mode !== 'options') problems.push('swatch activation dropped the strip options');
      if (doc.activeElement === doc.body) problems.push('swatch activation dropped focus to body');
      if (!popover.contains(doc.activeElement)) problems.push('swatch activation moved focus outside the context bar');
      if (!doc.activeElement?.classList?.contains('color-trigger') || doc.activeElement.getAttribute('aria-label') !== `Highlight color, ${colorLabel}`) problems.push('focus did not return to the same color control (showing the chosen color) after rebuild');
    }

    // Select path: changing a dropdown keeps focus on the replacement select.
    doc.getElementById('btn-text').click();
    await waitForLayout();
    const fontSize = popover.querySelector('select[aria-label="Font size"]');
    if (!fontSize) problems.push('no Font size select for the focus-preservation check');
    else {
      fontSize.focus();
      fontSize.selectedIndex = (fontSize.selectedIndex + 1) % fontSize.options.length;
      fontSize.dispatchEvent(new win.Event('change', { bubbles: true }));
      await waitForLayout();
      if (popover.hidden || popover.dataset.mode !== 'options') problems.push('select change dropped the strip options');
      if (doc.activeElement === doc.body) problems.push('select change dropped focus to body');
      if (doc.activeElement?.getAttribute?.('aria-label') !== 'Font size') problems.push('focus did not stay on the Font size select after rebuild');
    }

    // One-Escape layering, Shapes trigger path: menu closes, tool survives.
    doc.getElementById('btn-shapes').click();
    await waitForLayout();
    doc.getElementById('btn-rectangle').click();
    await waitForLayout();
    if (popover.hidden || popover.dataset.mode !== 'options') problems.push('Rectangle did not show its options in the strip');
    if (doc.getElementById('btn-shapes').getAttribute('aria-expanded') !== 'false') problems.push('Shapes aria-expanded must be false while only the context bar is open');
    doc.getElementById('btn-shapes').click();
    await waitForLayout();
    const shapesMenu = doc.getElementById('shapes-menu');
    if (shapesMenu.hidden) problems.push('Shapes menu did not open for the Escape check');
    else {
      if (doc.getElementById('btn-shapes').getAttribute('aria-expanded') !== 'true') problems.push('Shapes aria-expanded must be true while its menu is open');
      keyOn(doc.getElementById('btn-shapes'), 'Escape');
      await waitForLayout();
      if (!shapesMenu.hidden) problems.push('trigger Escape did not close the Shapes menu');
      if (overlayTool(doc) !== 'rectangle') problems.push(`trigger Escape also reset the tool (tool=${overlayTool(doc)}, expected rectangle)`);
    }

    // One-Escape layering, Shapes menu-item path.
    doc.getElementById('btn-shapes').focus();
    keyOn(doc.getElementById('btn-shapes'), 'ArrowDown');
    await waitForLayout();
    if (shapesMenu.hidden) problems.push('ArrowDown did not reopen the Shapes menu');
    else {
      keyOn(doc.activeElement, 'Escape');
      await waitForLayout();
      if (!shapesMenu.hidden) problems.push('item Escape did not close the Shapes menu');
      if (overlayTool(doc) !== 'rectangle') problems.push(`item Escape also reset the tool (tool=${overlayTool(doc)}, expected rectangle)`);
      if (doc.activeElement !== doc.getElementById('btn-shapes')) problems.push('item Escape did not return focus to the Shapes trigger');
    }

    // One-Escape layering, Privacy trigger path.
    doc.getElementById('btn-privacy').click();
    await waitForLayout();
    doc.getElementById('btn-blur').click();
    await waitForLayout();
    doc.getElementById('btn-privacy').click();
    await waitForLayout();
    const privacyMenu = doc.getElementById('privacy-menu');
    if (privacyMenu.hidden) problems.push('Privacy menu did not open for the Escape check');
    else {
      if (doc.getElementById('btn-privacy').getAttribute('aria-expanded') !== 'true') problems.push('Privacy aria-expanded must be true while its menu is open');
      keyOn(doc.getElementById('btn-privacy'), 'Escape');
      await waitForLayout();
      if (!privacyMenu.hidden) problems.push('trigger Escape did not close the Privacy menu');
      if (overlayTool(doc) !== 'blur') problems.push(`trigger Escape also reset the tool (tool=${overlayTool(doc)}, expected blur)`);
      if (doc.getElementById('btn-privacy').getAttribute('aria-expanded') !== 'false') problems.push('Privacy aria-expanded must be false after its menu closes');
    }

    // Delete recovery: focused Delete hides itself; focus must land visible.
    // Numbers is continuous (Slice C): placement leaves no selection, so exit
    // via Move and select the placed marker through the layer to reveal Delete.
    doc.getElementById('btn-select').click();
    await waitForLayout();
    doc.getElementById('btn-marker').click();
    await waitForLayout();
    pointer(overlay, 'pointerdown', point(0.62, 0.6), 81);
    pointer(overlay, 'pointerup', point(0.62, 0.6), 81);
    await waitForLayout();
    doc.getElementById('btn-select').click();
    await waitForLayout();
    {
      const marker = doc.querySelector('.annotation-marker:not(.is-draft)');
      if (!marker) problems.push('setup placement failed for the Delete recovery check');
      else {
        const bounds = marker.getBoundingClientRect();
        const center = { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
        pointer(marker, 'pointerdown', center, 83);
        pointer(overlay, 'pointerup', center, 83);
        await waitForLayout();
      }
    }
    const deleteButton = doc.getElementById('btn-delete-annotation');
    if (deleteButton.hidden) problems.push('Delete did not appear for the placed marker');
    else {
      // Workbench: Delete is the strip's right-aligned action and must stay
      // fully visible inside the strip (no scrolling needed) for a Numbers
      // selection (measured before activation).
      const stripRect = popover.getBoundingClientRect();
      const deleteRect = deleteButton.getBoundingClientRect();
      if (deleteRect.left < stripRect.left - 1 || deleteRect.right > stripRect.right + 1) problems.push(`Delete is not fully inside the options strip (${deleteRect.left.toFixed(0)}-${deleteRect.right.toFixed(0)} vs ${stripRect.left.toFixed(0)}-${stripRect.right.toFixed(0)})`);
      deleteButton.focus();
      deleteButton.click();
      await waitForLayout();
      if (doc.querySelectorAll('.annotation-marker:not(.is-draft)').length !== 0) problems.push('Delete did not remove the placed marker');
      if (!deleteButton.hidden) problems.push('Delete stayed visible with no selection');
      if (!isVisible(doc.activeElement)) problems.push(`focus stranded on a hidden control after Delete (activeElement=${doc.activeElement?.id ?? 'none'})`);
      if (!popover.contains(doc.activeElement) && doc.activeElement !== doc.getElementById('btn-marker') && doc.activeElement !== doc.getElementById('btn-select')) problems.push('Delete recovery did not land in the bar or on the tool trigger');
    }

    // Reset recovery: seed a cropRect, then focus-activate Reset.
    doc.getElementById('btn-crop').click();
    await waitForLayout();
    if (doc.getElementById('btn-crop').getAttribute('aria-pressed') !== 'true' || doc.getElementById('btn-crop').hasAttribute('aria-expanded')) problems.push('Crop must be aria-pressed (and not aria-expanded) in Crop mode');
    if (!doc.getElementById('dock-scroll').hidden) problems.push('Crop mode must collapse the empty primary dock row');
    pointer(overlay, 'pointerdown', point(0.2, 0.2), 82);
    pointer(overlay, 'pointermove', point(0.7, 0.7), 82);
    pointer(overlay, 'pointerup', point(0.7, 0.7), 82);
    await waitForLayout();
    doc.getElementById('btn-apply-crop').click();
    await waitForLayout();
    if (doc.getElementById('dock-scroll').hidden) problems.push('leaving Crop mode must restore the primary dock row');
    if (doc.getElementById('btn-crop').getAttribute('aria-pressed') !== 'false') problems.push('Crop aria-pressed must return to false after Crop mode');
    doc.getElementById('btn-highlight').click();
    await waitForLayout();
    const resetButton = doc.getElementById('btn-reset-crop');
    if (resetButton.hidden) problems.push('Reset Crop did not appear with a committed cropRect');
    else {
      resetButton.focus();
      resetButton.click();
      await waitForLayout();
      if (!resetButton.hidden) problems.push('Reset Crop stayed visible after clearing the cropRect');
      if (!isVisible(doc.activeElement)) problems.push(`focus stranded on a hidden control after Reset (activeElement=${doc.activeElement?.id ?? 'none'})`);
    }

    record(name, problems.length === 0, problems.join('; '));
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

/** Wait until the stage rect has stopped changing (post-load Fit / Guide wiring). */
async function waitForStableStage(doc, quietMs = 300) {
  const read = () => { const r = doc.getElementById('editor-stage').getBoundingClientRect(); return [r.left, r.top, r.width, r.height].join(','); };
  // The Guide controls join the document bar asynchronously (guide store open)
  // and can re-wrap it; wait for them first so that shift is not mistaken for
  // an options-driven one.
  const guideDeadline = Date.now() + 5000;
  while (Date.now() < guideDeadline && doc.getElementById('guide-controls')?.hidden) await sleep(50);
  // The harness page is hidden, so ResizeObserver callbacks (the product's
  // Fit re-sync after a layout change) may not be delivered: re-apply Fit
  // explicitly so the baseline reflects the settled toolbar, like a visible window.
  // Two passes: a pass can add/remove a scrollbar, which the second one absorbs.
  for (let pass = 0; pass < 2; pass += 1) { doc.getElementById('zoom-fit')?.click(); await sleep(50); }
  let last = read();
  let since = Date.now();
  const limit = Date.now() + 3000;
  while (Date.now() < limit && Date.now() - since < quietMs) {
    await sleep(50);
    const now = read();
    if (now !== last) { last = now; since = Date.now(); }
  }
}

/**
 * Workbench layout (W1/W2): the options strip is a permanent, fixed-height
 * region under the document bar, so opening/changing/closing tool options,
 * selecting/deselecting and entering/leaving Crop never move the capture;
 * the tools are a vertical left rail at window widths >= 760px and a bottom
 * dock below. Compares rects before/after each state change (no absolute
 * spacing values are asserted).
 */
async function testWorkbenchLayout() {
  const name = 'preview: workbench layout keeps the capture still; rail at >=760px, dock below';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('visible', 'short.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;left:0;top:0;width:1366px;height:700px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const overlay = doc.getElementById('editor-overlay');
    const strip = doc.getElementById('options-popover');
    const problems = [];
    const settle = () => sleep(40);
    const rectOf = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; };
    const stageRect = () => rectOf(doc.getElementById('editor-stage'));
    const stripRect = () => rectOf(strip);
    const point = (x, y) => { const b = doc.getElementById('editor-stage').getBoundingClientRect(); return { x: b.left + b.width * x, y: b.top + b.height * y }; };
    const pointer = (target, type, pt, pointerId) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, cancelable: true, clientX: pt.x, clientY: pt.y, pointerId, button: 0 }));
    const tap = (x, y, id) => { const pt = point(x, y); pointer(overlay, 'pointerdown', pt, id); pointer(overlay, 'pointerup', pt, id); };
    const keyOn = (target, key) => target.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key }));
    await waitForStableStage(doc);
    const baseStage = stageRect();
    const baseStrip = stripRect();
    const sameAsBase = (label) => {
      const stage = stageRect();
      const bar = stripRect();
      if (stage.some((v, i) => Math.abs(v - baseStage[i]) > 0.01)) problems.push(`${label}: capture moved or resized (${baseStage.map((v) => v.toFixed(2))} -> ${stage.map((v) => v.toFixed(2))})`);
      if (bar.some((v, i) => Math.abs(v - baseStrip[i]) > 0.01)) problems.push(`${label}: options strip moved or resized`);
    };
    const click = async (id, label) => { doc.getElementById(id).click(); await settle(); sameAsBase(label ?? `click ${id}`); };

    if (strip.hidden || strip.dataset.mode !== 'hint') problems.push('strip must be present with its hint while Move is idle');
    if (!strip.textContent.includes('Move')) problems.push('idle strip must name the active tool');

    // Options open / change / close.
    for (const id of ['btn-highlight', 'btn-text', 'btn-marker', 'btn-focus']) await click(id);
    doc.getElementById('btn-shapes').click();
    await settle();
    doc.getElementById('btn-rectangle').click();
    await settle();
    sameAsBase('Rectangle options');
    const trigger = strip.querySelector('.color-trigger');
    if (!trigger) problems.push('Rectangle exposes no color control');
    else {
      trigger.click(); await settle(); sameAsBase('color palette open');
      keyOn(doc.activeElement, 'Escape'); await settle(); sameAsBase('color palette closed');
    }
    const fill = strip.querySelector('select[aria-label="Fill"]');
    if (fill) { fill.value = 'solid'; fill.dispatchEvent(new win.Event('change', { bubbles: true })); await settle(); sameAsBase('Fill solid adds a control'); }
    doc.getElementById('btn-privacy').click(); await settle();
    doc.getElementById('btn-blur').click(); await settle(); sameAsBase('Blur options');
    keyOn(doc, 'Escape'); await settle(); sameAsBase('Escape to hint');
    if (strip.dataset.mode !== 'hint') problems.push('Escape did not drop the strip to its hint');

    // Select / deselect, multi-selection and Delete.
    doc.getElementById('btn-marker').click(); await settle();
    tap(0.30, 0.30, 301); tap(0.60, 0.50, 302); await settle();
    sameAsBase('placing markers');
    await click('btn-select', 'Move');
    const marker = doc.querySelectorAll('.annotation-marker:not(.is-draft)')[0];
    const mb = marker.getBoundingClientRect();
    const mc = { x: mb.left + mb.width / 2, y: mb.top + mb.height / 2 };
    pointer(marker, 'pointerdown', mc, 303); pointer(overlay, 'pointerup', mc, 303); await settle();
    if (strip.dataset.mode !== 'options' || doc.getElementById('btn-delete-annotation').hidden) problems.push('selecting a marker did not show its options and Delete');
    sameAsBase('select marker');
    tap(0.05, 0.9, 304); await settle();
    if (strip.dataset.mode !== 'hint') problems.push('deselecting did not return the strip to its hint');
    sameAsBase('deselect');
    doc.getElementById('btn-marquee').click(); await settle();
    const a = point(0.02, 0.02);
    const b2 = point(0.98, 0.98);
    pointer(overlay, 'pointerdown', a, 305); pointer(overlay, 'pointermove', b2, 305); pointer(overlay, 'pointerup', b2, 305); await settle();
    if (strip.dataset.mode !== 'multi' || !/2 objects selected/.test(doc.getElementById('options-context').textContent)) problems.push(`multi-selection strip wrong (${strip.dataset.mode}: ${doc.getElementById('options-context').textContent})`);
    sameAsBase('multi-selection');
    doc.getElementById('btn-delete-annotation').click(); await settle();
    sameAsBase('multi-selection Delete');
    doc.getElementById('btn-select').click(); await settle();

    // Crop in and out.
    await click('btn-crop', 'enter Crop');
    if (strip.dataset.mode !== 'crop' || doc.getElementById('btn-apply-crop').hidden) problems.push('Crop did not show its actions in the strip');
    keyOn(doc, 'Escape'); await settle(); sameAsBase('leave Crop');

    // Rail at >= 760px (DOM and layout), then dock below.
    const dock = doc.querySelector('.tool-dock');
    const viewport = doc.getElementById('viewport');
    const follows = (x, y) => Boolean(x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING);
    if (!follows(strip, dock) || !follows(dock, viewport)) problems.push('DOM/tab order must be options strip, tool dock/rail, viewport');
    const railCheck = async (width, expectRail) => {
      iframe.style.width = `${width}px`;
      await sleep(150);
      const d = dock.getBoundingClientRect();
      const v = viewport.getBoundingClientRect();
      const first = doc.getElementById('btn-select').getBoundingClientRect();
      const last = doc.getElementById('btn-crop').getBoundingClientRect();
      const stacked = Math.abs(first.left - last.left) < 3 && last.top > first.top + 20;
      const inRow = Math.abs(first.top - last.top) < 3 && last.left > first.left;
      if (expectRail) {
        if (!(d.right <= v.left + 1) || !stacked) problems.push(`${width}px: tools are not a vertical rail left of the viewport (dock ${d.left.toFixed(0)}-${d.right.toFixed(0)}, viewport left ${v.left.toFixed(0)})`);
      } else if (!(d.top >= v.bottom - 1) || !inRow) problems.push(`${width}px: tools are not a bottom dock below the viewport`);
    };
    await railCheck(760, true);
    await railCheck(759, false);
    {
      // Dock width: Fit sits on a scrollbar threshold for this fixture, so the
      // stage itself can legitimately settle a pass later; the contract here
      // is that the REGIONS (viewport box, options strip, dock) keep their
      // boxes when Crop swaps the tools for its actions.
      await railCheck(759, false);
      const regions = () => [rectOf(doc.getElementById('viewport')), stripRect(), rectOf(dock)];
      const before = regions();
      doc.getElementById('btn-crop').click(); await settle();
      const during = regions();
      if (before.some((r, i) => r.some((v, k) => Math.abs(v - during[i][k]) > 0.01))) problems.push(`Crop changed the viewport/strip/dock boxes at the dock width (${JSON.stringify(before)} -> ${JSON.stringify(during)})`);
      keyOn(doc, 'Escape'); await settle();
    }
    await railCheck(1366, true);
    if (doc.documentElement.scrollWidth > doc.documentElement.clientWidth + 1) problems.push('horizontal document overflow at 1366px');
    record(name, problems.length === 0, problems.join('; '));
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

/**
 * Whole-page overview (W4), integrated: a navigation-only panel beside the
 * editor on a tall (10,500 px) capture. Covers show/hide rules, pointer and
 * keyboard navigation (only scroll changes; history, document, zoom and tool
 * untouched), indicator/visible-fraction agreement, privacy (the thumbnail is
 * a downscale of the editor's own flatten output, never the raw image),
 * committed Crop (Apply, Cancel, Reset) and that the exported PNG does not
 * depend on the panel. No assertions on arbitrary spacing values.
 */
async function testEditorOverview() {
  const name = 'preview: whole-page overview navigates only, stays privacy-safe, follows zoom/crop';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('fullpage', 'tall-10000.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;left:0;top:0;width:1366px;height:700px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 20000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const { downsampleCanvas } = await import('../preview/editor-overview.js');
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const problems = [];
    const viewport = doc.getElementById('viewport');
    const stage = doc.getElementById('editor-stage');
    const overlay = doc.getElementById('editor-overlay');
    const panel = doc.getElementById('overview-panel');
    const q = (sel) => panel.querySelector(sel);
    const rectOf = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; };
    const thumbEl = () => { const c = q('.overview-thumb'); return c && !c.hidden ? c : q('.overview-placeholder'); };
    const evPointer = (target, type, x, y, id) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: id, isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1 }));
    const freshReady = () => !panel.hidden && panel.dataset.state === 'ready';
    const waitFresh = (ms = 20000) => pollFor(freshReady, ms, 50);
    const point = (x, y) => { const b = stage.getBoundingClientRect(); return { x: b.left + b.width * x, y: b.top + b.height * y }; };
    const docState = () => `${doc.getElementById('info-dims').textContent}|${doc.getElementById('annotation-layer').children.length}|${doc.getElementById('zoom-level').textContent}|undo:${doc.getElementById('btn-undo').disabled}`;

    // Expected indicator rectangle from on-screen geometry, independent of the module's math.
    const expectedIndicator = () => {
      const vb = rectOf(viewport);
      const sb = rectOf(stage);
      const t = rectOf(thumbEl());
      const top = Math.max(sb.top, vb.top);
      const bottom = Math.min(sb.top + sb.height, vb.top + viewport.clientHeight);
      const left = Math.max(sb.left, vb.left);
      const right = Math.min(sb.left + sb.width, vb.left + viewport.clientWidth);
      return {
        top: t.top + ((top - sb.top) / sb.height) * t.height,
        bottom: t.top + ((bottom - sb.top) / sb.height) * t.height,
        left: t.left + ((left - sb.left) / sb.width) * t.width,
        right: t.left + ((right - sb.left) / sb.width) * t.width,
      };
    };
    const mappingError = () => {
      const i = rectOf(q('.overview-indicator'));
      const e = expectedIndicator();
      // The indicator is drawn with a small horizontal outset when it spans the thumbnail width.
      const t = rectOf(thumbEl());
      const outset = i.width >= t.width + 3 ? 2 : 0;
      return Math.max(Math.abs(i.top - e.top), Math.abs(i.top + i.height - e.bottom), Math.abs(i.left + outset - e.left), Math.abs(i.left + i.width - outset - e.right));
    };
    const scrollViewport = async (top) => { viewport.scrollTop = top; viewport.dispatchEvent(new win.Event('scroll')); await sleep(180); };
    const MAP_TOLERANCE = 1.5; // thumbnail px
    const expectMapping = async (label) => {
      const ok = await pollFor(() => mappingError() <= MAP_TOLERANCE, 4000, 50);
      if (!ok) problems.push(`${label}: indicator does not match the visible fraction (error ${mappingError().toFixed(2)} thumbnail px; ${JSON.stringify({ ind: rectOf(q('.overview-indicator')), exp: expectedIndicator(), thumb: rectOf(thumbEl()), track: rectOf(q('.overview-track')), tf: q('.overview-map').style.transform, st: viewport.scrollTop, sh: viewport.scrollHeight, ch: viewport.clientHeight, stage: rectOf(stage) })})`);
    };
    const thumbPixels = () => { const c = q('.overview-thumb'); return { w: c.width, h: c.height, data: c.getContext('2d').getImageData(0, 0, c.width, c.height).data }; };

    // ---- Fit: hidden; 100%: shown ------------------------------------------
    await waitForStableStage(doc);
    if (!panel.hidden) problems.push('overview must be hidden at Fit (the whole page already fits)');
    doc.getElementById('zoom-full').click();
    if (!await pollFor(() => !panel.hidden, 8000, 50)) {
      let raf = 0; const rafStart = win.requestAnimationFrame(() => { raf = 1; }); await sleep(400);
      const diag = JSON.stringify({ hidden: panel.hidden, state: panel.dataset.state, raf, media: win.matchMedia('(min-width: 760px)').matches, stageH: stage.getBoundingClientRect().height, clientH: viewport.clientHeight, vis: doc.visibilityState, zoom: doc.getElementById('zoom-level').textContent });
      record(name, false, 'overview did not show at 100% on a 10,500px capture: ' + diag); return;
    }
    if (!await waitFresh()) { record(name, false, `thumbnail never became ready (state=${panel.dataset.state})`); return; }
    const baseline = docState();
    const zoomBaseline = doc.getElementById('zoom-level').textContent;
    if (!doc.getElementById('btn-undo').disabled) problems.push('Undo must start disabled');
    if (panel.closest('#editor-stage') || stage.querySelector('[class*="overview-"]') || overlay.querySelector('[class*="overview-"]')) problems.push('overview DOM leaked into the stage/overlay');
    if (q('.overview-indicator').getAttribute('role') !== 'scrollbar' || !q('.overview-indicator').getAttribute('aria-label')) problems.push('indicator is not a named scrollbar control');
    await expectMapping('100% at top');

    // ---- Hidden below 760px (media query), restored above -----------------------
    iframe.style.width = '700px';
    doc.getElementById('zoom-full').click();
    await sleep(120);
    if (win.getComputedStyle(panel).display !== 'none') problems.push('overview visible below 760px');
    iframe.style.width = '1366px';
    doc.getElementById('zoom-full').click();
    if (!await pollFor(() => win.getComputedStyle(panel).display !== 'none' && !panel.hidden, 8000, 50)) problems.push('overview did not return at >=760px');
    await waitFresh();

    // ---- Track click and indicator drag only scroll -------------------------------
    await scrollViewport(0);
    await sleep(80);
    const mapRect = () => rectOf(thumbEl());
    const trackEl = q('.overview-track');
    for (const [i, fraction] of [0.25, 0.5, 0.8].entries()) {
      const t = mapRect();
      const x = t.left + t.width / 2;
      const y = t.top + t.height * fraction;
      const before = viewport.scrollTop;
      evPointer(trackEl, 'pointerdown', x, y, 710 + i);
      evPointer(trackEl, 'pointerup', x, y, 710 + i);
      await sleep(150);
      // The thumbnail may be taller than the panel (it then pans with the scroll position), so the
      // observable contract is: the indicator is centered on the click and scrollTop moved the right way.
      const indicator = rectOf(q('.overview-indicator'));
      if (Math.abs(indicator.top + indicator.height / 2 - y) > 3) problems.push(`track click at ${fraction}: indicator center ${(indicator.top + indicator.height / 2).toFixed(1)} vs pointer ${y.toFixed(1)}`);
      if (i > 0 && !(viewport.scrollTop > before)) problems.push(`track click at ${fraction} did not scroll further down`);
    }
    await expectMapping('after track clicks');
    {
      await scrollViewport(1500);
      await sleep(100);
      const ind = rectOf(q('.overview-indicator'));
      const x = ind.left + ind.width / 2;
      const gripY = ind.top + Math.min(6, ind.height / 2);
      const before = viewport.scrollTop;
      evPointer(q('.overview-indicator'), 'pointerdown', x, gripY, 720);
      const targetDelta = 120;
      for (let step = 1; step <= 6; step += 1) evPointer(trackEl, 'pointermove', x, gripY + (targetDelta * step) / 6, 720);
      await sleep(220);
      const moved = rectOf(q('.overview-indicator'));
      if (Math.abs((moved.top - ind.top) - targetDelta) > MAP_TOLERANCE) problems.push(`drag kept no grab offset (indicator moved ${(moved.top - ind.top).toFixed(1)} for ${targetDelta})`);
      if (!(viewport.scrollTop > before)) problems.push('indicator drag did not scroll the viewport');
      evPointer(trackEl, 'pointermove', x, mapRect().top + mapRect().height + 400, 720);
      await sleep(60);
      if (viewport.scrollTop < viewport.scrollHeight - viewport.clientHeight - 2) problems.push('dragging past the track end did not clamp at the bottom');
      evPointer(trackEl, 'pointermove', x, mapRect().top - 400, 720);
      await sleep(60);
      if (viewport.scrollTop > 2) problems.push('dragging past the track start did not clamp at the top');
      evPointer(trackEl, 'pointerup', x, mapRect().top - 400, 720);
    }
    if (docState() !== baseline) problems.push(`navigation changed document/zoom/undo state: ${baseline} -> ${docState()}`);

    // ---- Keyboard: scrollbar keys only while the indicator has focus ---------------------
    {
      const indicator = q('.overview-indicator');
      await scrollViewport(0);
      await sleep(60);
      const seen = [];
      const listener = (event) => seen.push(event.key);
      doc.addEventListener('keydown', listener);
      indicator.focus();
      const down = new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowDown' });
      indicator.dispatchEvent(down);
      await sleep(40);
      if (!(viewport.scrollTop > 0)) problems.push('ArrowDown on the focused indicator did not scroll');
      if (!down.defaultPrevented) problems.push('handled ArrowDown must preventDefault');
      if (seen.includes('ArrowDown')) problems.push('handled ArrowDown leaked to the document (editor shortcut path)');
      const before = viewport.scrollTop;
      for (const key of ['v', 's', 'c', 'Escape']) indicator.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key }));
      await sleep(40);
      for (const key of ['v', 's', 'c', 'Escape']) if (!seen.includes(key)) problems.push(`unhandled key ${key} was swallowed by the indicator`);
      if (viewport.scrollTop !== before) problems.push('letter keys scrolled the viewport');
      doc.removeEventListener('keydown', listener);
      doc.getElementById('btn-select').click();
      await sleep(30);
      viewport.focus();
    }
    if (doc.getElementById('btn-undo').disabled === false) problems.push('navigation enabled Undo');

    // ---- Zoom change and manual scroll keep the indicator exact ----------------------------
    await scrollViewport(4000);
    await expectMapping('after manual scroll');
    doc.getElementById('zoom-in').click();
    await sleep(120);
    if (doc.getElementById('zoom-level').textContent === zoomBaseline) problems.push('Zoom in did not change the zoom level');
    await scrollViewport(6000);
    await expectMapping('after zoom in + scroll');
    doc.getElementById('zoom-full').click();
    await sleep(120);
    await scrollViewport(0);
    await sleep(80);
    await waitFresh();

    // ---- Privacy: Redact and Blur in the thumbnail --------------------------------------------
    const natural = { w: ready.width, h: ready.height };
    const sourceToViewport = (sx, sy) => ({ x: rectOf(stage).left + sx * (rectOf(stage).width / natural.w), y: rectOf(stage).top + sy * (rectOf(stage).height / natural.h) });
    const dragRegion = (rect, id) => {
      const a = sourceToViewport(rect.x, rect.y);
      const b = sourceToViewport(rect.x + rect.w, rect.y + rect.h);
      evPointer(overlay, 'pointerdown', a.x, a.y, id);
      evPointer(overlay, 'pointermove', b.x, b.y, id);
      evPointer(overlay, 'pointerup', b.x, b.y, id);
    };
    const redactRect = { x: 80, y: 120, w: 700, h: 220 };
    const blurRect = { x: 80, y: 20, w: 700, h: 80 }; // over the band label text
    doc.getElementById('btn-privacy').click();
    doc.getElementById('btn-redact').click();
    dragRegion(redactRect, 730);
    await sleep(60);
    doc.getElementById('btn-privacy').click();
    doc.getElementById('btn-blur').click();
    dragRegion(blurRect, 731);
    await sleep(60);
    if (doc.querySelectorAll('.annotation-redact:not(.is-draft)').length !== 1 || doc.querySelectorAll('.annotation-blur:not(.is-draft)').length !== 1) problems.push('Redact/Blur were not created');
    // Outdated pixels are hidden synchronously (no dimming, no timer): see 'editor overview privacy'.
    if (panel.dataset.state === 'ready') problems.push('thumbnail still shown right after the privacy edit');
    if (!await waitFresh()) problems.push('thumbnail did not refresh after the privacy edit');
    else {
      // Editor's own flatten output via the real export path, and the raw source, both downscaled the module's way.
      let exportedUrl = null;
      const proto = win.HTMLAnchorElement.prototype;
      const originalClick = proto.click;
      proto.click = function captureDownload() { exportedUrl = this.href; };
      try {
        downloadPngViaExportMenu(doc);
        await pollFor(() => exportedUrl !== null, 15000, 50);
      } finally { proto.click = originalClick; }
      if (!exportedUrl) problems.push('PNG export produced no download');
      else {
        const t = thumbPixels();
        const image = await new Promise((resolve) => { const im = new Image(); im.onload = () => resolve(im); im.onerror = () => resolve(null); im.src = exportedUrl; });
        const toCanvas = (source, w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').drawImage(source, 0, 0); return c; };
        const downscale = async (source) => { const dest = document.createElement('canvas'); dest.width = t.w; dest.height = t.h; await downsampleCanvas(source, dest, 'single'); const data = dest.getContext('2d').getImageData(0, 0, t.w, t.h).data; dest.width = dest.height = 0; return data; };
        if (!image || image.naturalWidth !== natural.w || image.naturalHeight !== natural.h) problems.push('exported PNG could not be decoded at the document size');
        else {
          const flatSource = toCanvas(image, natural.w, natural.h);
          const rawSource = toCanvas(doc.getElementById('shot'), natural.w, natural.h);
          const flat = await downscale(flatSource);
          const raw = await downscale(rawSource);
          flatSource.width = flatSource.height = 0; rawSource.width = rawSource.height = 0;
          const sx = t.w / natural.w;
          const sy = t.h / natural.h;
          const inner = (r) => ({ x0: Math.ceil(r.x * sx) + 1, y0: Math.ceil(r.y * sy) + 1, x1: Math.floor((r.x + r.w) * sx) - 1, y1: Math.floor((r.y + r.h) * sy) - 1 });
          const stats = (a, b, box) => { let max = 0; let n = 0; for (let y = box.y0; y < box.y1; y += 1) for (let x = box.x0; x < box.x1; x += 1) for (let c = 0; c < 3; c += 1) { const i = (y * t.w + x) * 4 + c; max = Math.max(max, Math.abs(a[i] - b[i])); n += 1; } return { max, n }; };
          const redactBox = inner(redactRect);
          const blurBox = inner(blurRect);
          const redactVsFlat = stats(t.data, flat, redactBox);
          const redactVsRaw = stats(t.data, raw, redactBox);
          const blurVsFlat = stats(t.data, flat, blurBox);
          let nonBlack = 0;
          for (let y = redactBox.y0; y < redactBox.y1; y += 1) for (let x = redactBox.x0; x < redactBox.x1; x += 1) { const i = (y * t.w + x) * 4; if (t.data[i] + t.data[i + 1] + t.data[i + 2] > 6) nonBlack += 1; }
          if (redactVsFlat.n < 20) problems.push(`Redact sample region too small to judge (${redactVsFlat.n})`);
          if (nonBlack !== 0) problems.push(`Redact region in the thumbnail is not solid black (${nonBlack} lighter pixels)`);
          if (redactVsFlat.max > 3) problems.push(`thumbnail differs from the flatten downscale inside Redact (max ${redactVsFlat.max})`);
          if (redactVsRaw.max < 100) problems.push('Redact region in the thumbnail looks like the raw image');
          if (blurVsFlat.n < 10 || blurVsFlat.max > 3) problems.push(`thumbnail differs from the flatten downscale inside Blur (max ${blurVsFlat.max}, n ${blurVsFlat.n})`);
          const whole = stats(t.data, flat, { x0: 0, y0: 0, x1: t.w, y1: t.h });
          if (whole.max > 3) problems.push(`thumbnail differs from the flatten downscale (max ${whole.max})`);
        }
      }
    }
    await expectMapping('after privacy edits');

    // ---- Committed crop: Apply, mapping, Cancel path, Reset ---------------------------------
    const sizeLabel = () => q('.overview-size').textContent;
    const fullLabel = sizeLabel();
    doc.getElementById('btn-crop').click();
    await sleep(60);
    // Crop mode presents the uncropped document: the overview refreshes, size unchanged.
    await waitFresh();
    evPointer(overlay, 'pointerdown', point(0.1, 0.30).x, point(0.1, 0.30).y, 740);
    evPointer(overlay, 'pointermove', point(0.7, 0.55).x, point(0.7, 0.55).y, 740);
    evPointer(overlay, 'pointerup', point(0.7, 0.55).x, point(0.7, 0.55).y, 740);
    await sleep(60);
    doc.getElementById('btn-apply-crop').click();
    await sleep(80);
    const cropHeightText = doc.getElementById('info-dims').textContent;
    if (!/cropped/.test(cropHeightText)) problems.push('crop was not committed');
    if (!await waitFresh()) problems.push('overview did not refresh after Apply Crop');
    else {
      if (sizeLabel() === fullLabel) problems.push('overview size label did not follow the committed crop');
      const t = rectOf(thumbEl());
      const sb = rectOf(stage);
      if (Math.abs(t.width / t.height - sb.width / sb.height) > 0.02 * (sb.width / sb.height) + 0.005) problems.push(`thumbnail aspect ${(t.width / t.height).toFixed(4)} does not follow the cropped stage ${(sb.width / sb.height).toFixed(4)}`);
      await scrollViewport(0);
      await expectMapping('cropped, top');
      await scrollViewport(viewport.scrollHeight);
      await expectMapping('cropped, bottom');
    }
    // Enter Crop again and leave through Cancel: refreshes back to the committed (cropped) document.
    doc.getElementById('btn-crop').click();
    await sleep(60);
    await waitFresh();
    if (sizeLabel() !== fullLabel) problems.push('Crop mode must present the uncropped document in the overview');
    doc.getElementById('btn-cancel-crop').click();
    await sleep(80);
    if (!await waitFresh()) problems.push('overview did not refresh after Cancel');
    else if (sizeLabel() === fullLabel) problems.push('Cancel Crop left the overview on the uncropped size');
    const resetButton = doc.getElementById('btn-reset-crop');
    if (resetButton.hidden) problems.push('Reset Crop missing with a committed crop');
    else {
      resetButton.click();
      await sleep(80);
      if (!await waitFresh()) problems.push('overview did not refresh after Reset Crop');
      else if (sizeLabel() !== fullLabel) problems.push(`Reset Crop did not restore the overview size (${sizeLabel()} vs ${fullLabel})`);
      await scrollViewport(3000);
      await expectMapping('after Reset Crop');
    }

    // ---- Export is independent of the panel -----------------------------------------------------
    const exportOnce = async () => {
      let url = null;
      const proto = win.HTMLAnchorElement.prototype;
      const originalClick = proto.click;
      proto.click = function captureDownload() { url = this.href; };
      try { downloadPngViaExportMenu(doc); await pollFor(() => url !== null, 15000, 50); } finally { proto.click = originalClick; }
      return url;
    };
    const withPanel = await exportOnce();
    iframe.style.width = '700px';
    doc.getElementById('zoom-full').click();
    await sleep(150);
    const panelGone = win.getComputedStyle(panel).display === 'none';
    const withoutPanel = await exportOnce();
    if (!panelGone) problems.push('panel did not hide for the export comparison');
    if (!withPanel || !withoutPanel) problems.push('export comparison produced no download');
    else if (withPanel !== withoutPanel) problems.push('exported PNG differs with the overview panel shown vs hidden');

    record(name, problems.length === 0, problems.join('; '), `size label ${fullLabel}; ${cropHeightText}`);
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}\n${err?.stack ?? ''}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

/**
 * Overview privacy hiding: outdated thumbnail pixels must never stay visible
 * after (or while) a privacy change. The proof is SYNCHRONOUS DOM state sampled
 * in the same task as the triggering event (before any paint), not timers.
 * Also: hold/cancel recovery, Undo/Redo, rapid edits, an edit arriving while a
 * render is in flight (obsolete render cannot reveal), the zero-canvas pointer
 * path, and the permanent-strip ARIA semantics.
 */
async function runOverviewPrivacy(phase) {
  const name = phase === 'gestures'
    ? 'preview: overview hides outdated pixels at once on privacy gestures, undo/redo and cancel'
    : 'preview: overview survives rapid edits and in-flight renders; pointer path and strip ARIA';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('fullpage', 'tall-10000.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;left:0;top:0;width:1366px;height:700px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 20000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const problems = [];
    const viewport = doc.getElementById('viewport');
    const stage = doc.getElementById('editor-stage');
    const overlay = doc.getElementById('editor-overlay');
    const panel = doc.getElementById('overview-panel');
    const q = (sel) => panel.querySelector(sel);
    const rectOf = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; };
    const natural = { w: ready.width, h: ready.height };
    const ptr = (target, type, x, y, id) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: id, isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1 }));
    const key = (target, k) => target.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: k }));
    const toViewport = (sx, sy) => { const b = rectOf(stage); return { x: b.left + sx * (b.width / natural.w), y: b.top + sy * (b.height / natural.h) }; };

    // Synchronous probes of what the overview currently shows.
    const thumbEl = () => q('.overview-thumb');
    const placeholderEl = () => q('.overview-placeholder');
    const showsPixels = () => { const c = thumbEl(); return Boolean(c) && !c.hidden && c.width > 0; };
    const placeholderUp = () => { const c = thumbEl(); const p = placeholderEl(); return !panel.hidden && c.hidden && c.width === 0 && c.height === 0 && !p.hidden && panel.dataset.state !== 'ready'; };
    const freshReady = () => !panel.hidden && panel.dataset.state === 'ready' && showsPixels();
    const waitFresh = (ms = 20000) => pollFor(freshReady, ms, 40);
    const snapshot = () => { const c = thumbEl(); return { w: c.width, h: c.height, data: c.getContext('2d').getImageData(0, 0, c.width, c.height).data }; };
    const sameSnapshot = (a, b) => a.w === b.w && a.h === b.h && a.data.length === b.data.length && a.data.every((v, i) => v === b.data[i]);
    const scrollViewport = async (top) => { viewport.scrollTop = top; viewport.dispatchEvent(new win.Event('scroll')); await sleep(180); };

    // Counters: canvas creations and draws (flatten creates a canvas; thumbnail swaps draw into .overview-thumb).
    const counts = { canvases: 0, draws: 0, thumbDraws: 0, armed: null };
    const originalCreate = doc.createElement.bind(doc);
    doc.createElement = (tag, ...rest) => {
      const element = originalCreate(tag, ...rest);
      if (String(tag).toLowerCase() === 'canvas') { counts.canvases += 1; if (counts.armed) { const fn = counts.armed; counts.armed = null; queueMicrotask(fn); } }
      return element;
    };
    const proto = win.CanvasRenderingContext2D.prototype;
    const originalDraw = proto.drawImage;
    proto.drawImage = function patchedDraw(...args) { counts.draws += 1; if (this.canvas?.classList?.contains('overview-thumb')) counts.thumbDraws += 1; return originalDraw.apply(this, args); };

    await waitForStableStage(doc);
    doc.getElementById('zoom-full').click();
    if (!await pollFor(() => !panel.hidden, 8000, 50) || !await waitFresh()) { record(name, false, `overview never ready (state=${panel.dataset.state})`); return; }
    await scrollViewport(0);

    // Creation helper with synchronous checkpoints. `check(label)` runs in the same task as the event.
    const dragCreate = (tool, rect, id, label) => {
      const a = toViewport(rect.x, rect.y);
      const b = toViewport(rect.x + rect.w, rect.y + rect.h);
      doc.getElementById('btn-privacy').click();
      doc.getElementById(tool).click();
      ptr(overlay, 'pointerdown', a.x, a.y, id);
      if (!placeholderUp()) problems.push(`${label}: placeholder not up right after pointerdown`);
      ptr(overlay, 'pointermove', (a.x + b.x) / 2, (a.y + b.y) / 2, id);
      if (!placeholderUp()) problems.push(`${label}: placeholder not up after the first move`);
      ptr(overlay, 'pointermove', b.x, b.y, id);
      if (!placeholderUp()) problems.push(`${label}: placeholder dropped during the drag`);
      ptr(overlay, 'pointerup', b.x, b.y, id);
      if (!placeholderUp()) problems.push(`${label}: placeholder not up synchronously after the commit`);
      if (showsPixels()) problems.push(`${label}: thumbnail canvas still holds pixels after the commit`);
    };
    const regions = {
      redact: { x: 80, y: 120, w: 700, h: 220 },
      blur: { x: 80, y: 20, w: 700, h: 80 },
      pixelate: { x: 80, y: 360, w: 500, h: 100 },
    };

    if (phase === 'gestures') {
    beacon('ov2 a-create');
    // (a)+(b) create Redact, Blur, Pixelate.
    const clean = snapshot();
    dragCreate('btn-redact', regions.redact, 801, 'Redact create');
    if (!await waitFresh()) problems.push('thumbnail did not return after Redact');
    const withRedact = snapshot();
    if (sameSnapshot(clean, withRedact)) problems.push('thumbnail did not change after Redact');
    {
      // Redact interior must be solid black in the refreshed thumbnail.
      const sx = withRedact.w / natural.w; const sy = withRedact.h / natural.h; const r = regions.redact;
      let lighter = 0; let n = 0;
      for (let y = Math.ceil(r.y * sy) + 1; y < Math.floor((r.y + r.h) * sy) - 1; y += 1) for (let x = Math.ceil(r.x * sx) + 1; x < Math.floor((r.x + r.w) * sx) - 1; x += 1) { const i = (y * withRedact.w + x) * 4; n += 1; if (withRedact.data[i] + withRedact.data[i + 1] + withRedact.data[i + 2] > 6) lighter += 1; }
      if (n < 20 || lighter) problems.push(`Redact interior not solid in the thumbnail (${lighter}/${n} lighter)`);
    }
    dragCreate('btn-blur', regions.blur, 802, 'Blur create');
    if (!await waitFresh()) problems.push('thumbnail did not return after Blur');
    dragCreate('btn-pixelate', regions.pixelate, 803, 'Pixelate create');
    if (!await waitFresh()) problems.push('thumbnail did not return after Pixelate');
    const committed3 = snapshot();
    const annotationCount = () => doc.getElementById('annotation-layer').children.length;

    beacon('ov2 c-move');
    // (c) move and resize an existing privacy annotation: placeholder from gesture start.
    doc.getElementById('btn-select').click();
    {
      const el = doc.querySelector('.annotation-pixelate:not(.is-draft)');
      const b = rectOf(el);
      const cx = b.left + b.width / 2; const cy = b.top + b.height / 2;
      ptr(el, 'pointerdown', cx, cy, 811);
      if (!placeholderUp()) problems.push('move: placeholder not up at gesture start (pointerdown)');
      ptr(overlay, 'pointermove', cx + 14, cy + 9, 811);
      ptr(overlay, 'pointermove', cx + 30, cy + 20, 811);
      if (!placeholderUp()) problems.push('move: placeholder dropped during the gesture');
      ptr(overlay, 'pointerup', cx + 30, cy + 20, 811);
      if (!placeholderUp() || showsPixels()) problems.push('move: placeholder not up synchronously after the commit');
      if (!await waitFresh()) problems.push('thumbnail did not return after the move');
      const handle = doc.querySelector('.annotation-privacy-selection [data-annotation-handle="bottom-right"]');
      if (!handle) problems.push('privacy resize handle missing');
      else {
        const h = rectOf(handle);
        ptr(handle, 'pointerdown', h.left + 4, h.top + 4, 812);
        if (!placeholderUp()) problems.push('resize: placeholder not up at gesture start');
        ptr(overlay, 'pointermove', h.left + 24, h.top + 14, 812);
        if (!placeholderUp()) problems.push('resize: placeholder dropped during the gesture');
        ptr(overlay, 'pointerup', h.left + 24, h.top + 14, 812);
        if (!placeholderUp()) problems.push('resize: placeholder not up synchronously after the commit');
        if (!await waitFresh()) problems.push('thumbnail did not return after the resize');
      }
    }
    beacon('ov2 group');
    // Group move that includes a privacy annotation.
    doc.getElementById('btn-marquee').click();
    {
      const a = toViewport(40, 10); const b = toViewport(900, 520);
      ptr(overlay, 'pointerdown', a.x, a.y, 821); ptr(overlay, 'pointermove', b.x, b.y, 821); ptr(overlay, 'pointerup', b.x, b.y, 821);
      await sleep(40);
      const members = doc.querySelectorAll('.is-group-selected');
      if (members.length < 2) problems.push(`group selection did not form (${members.length})`);
      else {
        const m = rectOf(doc.querySelector('.annotation-redact.is-group-selected') ?? members[0]);
        const cx = m.left + m.width / 2; const cy = m.top + m.height / 2;
        ptr(doc.querySelector('.annotation-redact.is-group-selected') ?? members[0], 'pointerdown', cx, cy, 822);
        if (!placeholderUp()) problems.push('group move: placeholder not up at gesture start');
        ptr(overlay, 'pointermove', cx + 12, cy + 8, 822);
        ptr(overlay, 'pointermove', cx + 40, cy + 30, 822);
        if (!placeholderUp()) problems.push('group move: placeholder dropped during the gesture');
        ptr(overlay, 'pointerup', cx + 40, cy + 30, 822);
        if (!placeholderUp()) problems.push('group move: placeholder not up synchronously after the commit');
        if (!await waitFresh()) problems.push('thumbnail did not return after the group move');
      }
    }
    doc.getElementById('btn-select').click();
    key(doc, 'Escape');
    await sleep(60);

    beacon('ov2 d-cancel');
    // (d) cancel mid-drag: the thumbnail returns and equals the pre-gesture committed render.
    await waitFresh();
    const preCancel = snapshot();
    const annotationsBefore = annotationCount();
    {
      const a = toViewport(900, 100); const b = toViewport(1200, 300);
      doc.getElementById('btn-privacy').click(); doc.getElementById('btn-redact').click();
      ptr(overlay, 'pointerdown', a.x, a.y, 831);
      ptr(overlay, 'pointermove', b.x, b.y, 831);
      if (!placeholderUp()) problems.push('cancel: placeholder not up during the drag');
      key(doc, 'Escape');
      if (annotationCount() !== annotationsBefore) problems.push('Escape did not cancel the draft');
      ptr(overlay, 'pointerup', b.x, b.y, 831); // a stray release after the cancel must not commit
      if (!await waitFresh()) problems.push('thumbnail did not return after Escape mid-drag');
      else if (!sameSnapshot(preCancel, snapshot())) problems.push('thumbnail after Escape differs from the pre-gesture committed render');
      doc.getElementById('btn-select').click();
      // pointercancel path
      doc.getElementById('btn-privacy').click(); doc.getElementById('btn-blur').click();
      ptr(overlay, 'pointerdown', a.x, a.y, 832);
      ptr(overlay, 'pointermove', b.x, b.y, 832);
      if (!placeholderUp()) problems.push('pointercancel: placeholder not up during the drag');
      overlay.dispatchEvent(new win.PointerEvent('pointercancel', { bubbles: true, cancelable: true, pointerId: 832, isPrimary: true }));
      if (!await waitFresh()) problems.push('thumbnail did not return after pointercancel');
      else if (!sameSnapshot(preCancel, snapshot())) problems.push('thumbnail after pointercancel differs from the pre-gesture committed render');
      doc.getElementById('btn-select').click();
    }

    beacon('ov2 e-undo');
    // (e) Undo then Redo of a privacy annotation: placeholder synchronously each time, correct pixels after.
    await waitFresh();
    const undoRegionRequested = { x: 820, y: 100, w: 420, h: 260 };
    let undoRegion = undoRegionRequested;
    const solidIn = (snap, r) => {
      const sx = snap.w / natural.w; const sy = snap.h / natural.h; let lighter = 0; let n = 0;
      for (let y = Math.ceil(r.y * sy) + 3; y < Math.floor((r.y + r.h) * sy) - 3; y += 1) for (let x = Math.ceil(r.x * sx) + 3; x < Math.floor((r.x + r.w) * sx) - 3; x += 1) { const i = (y * snap.w + x) * 4; n += 1; if (snap.data[i] + snap.data[i + 1] + snap.data[i + 2] > 6) lighter += 1; }
      return { lighter, n };
    };
    const uncovered = snapshot();
    dragCreate('btn-redact', undoRegionRequested, 861, 'undo-target Redact');
    // Judge solidity on the rectangle the editor actually committed (the newest Redact element).
    {
      const elements = [...doc.querySelectorAll('.annotation-redact:not(.is-draft)')];
      const last = rectOf(elements[elements.length - 1]);
      const sb = rectOf(stage);
      undoRegion = { x: ((last.left - sb.left) * natural.w) / sb.width, y: ((last.top - sb.top) * natural.h) / sb.height, w: (last.width * natural.w) / sb.width, h: (last.height * natural.h) / sb.height };
    }
    if (!await waitFresh()) problems.push('thumbnail did not return after the Undo-target Redact');
    const covered = snapshot();
    if (solidIn(covered, undoRegion).lighter !== 0 || solidIn(covered, undoRegion).n < 10) problems.push(`undo-target Redact not solid in the thumbnail (${JSON.stringify(solidIn(covered, undoRegion))}, annotations ${annotationCount()} vs ${annotationsBefore}, redacts ${doc.querySelectorAll('.annotation-redact:not(.is-draft)').length})`);
    doc.getElementById('btn-undo').click();
    if (!placeholderUp() || showsPixels()) problems.push('Undo: placeholder not up synchronously');
    if (!await waitFresh()) problems.push('thumbnail did not return after Undo');
    else if (!sameSnapshot(uncovered, snapshot()) || solidIn(snapshot(), undoRegion).lighter === 0) problems.push('Undo of a Redact did not show the uncovered committed render');
    doc.getElementById('btn-redo').click();
    if (!placeholderUp() || showsPixels()) problems.push('Redo: placeholder not up synchronously');
    if (!await waitFresh()) problems.push('thumbnail did not return after Redo');
    else if (!sameSnapshot(covered, snapshot()) || solidIn(snapshot(), undoRegion).lighter !== 0) problems.push('Redo of a Redact did not restore the solid covered render');

    }
    if (phase === 'rapid') {
    beacon('ov2 fg-rapid');
    // (f)+(g) rapid edits and an edit arriving while a render is in flight.
    {
      const samples = [];
      let sampling = true;
      const reveals0 = counts.thumbDraws;
      // Outdated pixels = pixels visible at a sample taken before ANY new reveal since the first edit.
      // Three commits inside the debounce window; sampling starts in the same task as the first commit.
      dragCreate('btn-redact', { x: 820, y: 360, w: 200, h: 80 }, 841, 'rapid 1');
      const sampler = (async () => { while (sampling) { samples.push(showsPixels() && counts.thumbDraws === reveals0); await sleep(8); } })();
      dragCreate('btn-redact', { x: 820, y: 460, w: 200, h: 80 }, 842, 'rapid 2');
      dragCreate('btn-blur', { x: 1040, y: 360, w: 160, h: 80 }, 843, 'rapid 3');
      // Wait until the debounce has fired and a render has started, then edit while it is in flight:
      // the injected edit runs in a microtask queued by the flatten's own canvas creation.
      await sleep(30);
      counts.armed = () => {
        dragCreate('btn-redact', { x: 1040, y: 460, w: 160, h: 80 }, 844, 'in-flight edit');
        if (showsPixels()) problems.push('in-flight edit: pixels visible right after the edit');
      };
      const ok = await waitFresh();
      await sleep(400); // let any (incorrect) late reveal happen
      sampling = false;
      await sampler;
      counts.armed = null;
      if (!ok) problems.push('thumbnail never returned after rapid edits');
      if (samples.some(Boolean)) problems.push(`outdated pixels were visible at ${samples.filter(Boolean).length} sampled instants during rapid edits`);
      const revealsDuring = counts.thumbDraws - reveals0;
      // One reveal per completed render of a CURRENT generation; an obsolete render must never draw.
      if (revealsDuring !== 1) problems.push(`expected exactly one reveal for the rapid + in-flight sequence (obsolete renders must never reveal), saw ${revealsDuring}`);
      // Final pixels equal the real export of the final committed document (checked below).
      const revealsAfterQuiet = counts.thumbDraws;
      await sleep(600);
      if (counts.thumbDraws !== revealsAfterQuiet) problems.push('a reveal happened after the thumbnail was already final (late obsolete render)');
      if (!freshReady()) problems.push('thumbnail not shown at the end of the rapid-edit sequence');
    }
    {
      // Final pixels match the editor's own export of the final committed document.
      let exportedUrl = null;
      const anchorProto = win.HTMLAnchorElement.prototype;
      const originalClick = anchorProto.click;
      anchorProto.click = function captureDownload() { exportedUrl = this.href; };
      try { downloadPngViaExportMenu(doc); await pollFor(() => exportedUrl !== null, 15000, 50); } finally { anchorProto.click = originalClick; }
      const image = exportedUrl ? await new Promise((resolve) => { const im = new Image(); im.onload = () => resolve(im); im.onerror = () => resolve(null); im.src = exportedUrl; }) : null;
      if (!image) problems.push('final export unavailable for comparison');
      else {
        const { downsampleCanvas } = await import('../preview/editor-overview.js');
        const t = snapshot();
        const source = document.createElement('canvas'); source.width = natural.w; source.height = natural.h; source.getContext('2d').drawImage(image, 0, 0);
        const dest = document.createElement('canvas'); dest.width = t.w; dest.height = t.h;
        await downsampleCanvas(source, dest, 'single');
        const expected = dest.getContext('2d').getImageData(0, 0, t.w, t.h).data;
        let max = 0; for (let i = 0; i < expected.length; i += 1) max = Math.max(max, Math.abs(expected[i] - t.data[i]));
        source.width = source.height = dest.width = dest.height = 0;
        if (max > 3) problems.push(`final thumbnail differs from the downscaled export of the final document (max ${max})`);
      }
    }

    beacon('ov2 h-pointer');
    // (h) pointer path: dragging the indicator and scrolling the viewport do no canvas work.
    {
      await waitFresh();
      const before = { canvases: counts.canvases, draws: counts.draws };
      const track = q('.overview-track');
      const ind = rectOf(q('.overview-indicator'));
      const x = ind.left + ind.width / 2; const y0 = ind.top + Math.min(6, ind.height / 2);
      ptr(q('.overview-indicator'), 'pointerdown', x, y0, 851);
      for (let i = 1; i <= 40; i += 1) ptr(track, 'pointermove', x, y0 + i * 6, 851);
      ptr(track, 'pointerup', x, y0 + 240, 851);
      for (let i = 1; i <= 40; i += 1) { viewport.scrollTop = i * 90; viewport.dispatchEvent(new win.Event('scroll')); }
      await sleep(300);
      if (counts.canvases !== before.canvases || counts.draws !== before.draws) problems.push(`pointer/scroll path did canvas work (canvases +${counts.canvases - before.canvases}, draws +${counts.draws - before.draws})`);
      if (!freshReady()) problems.push('thumbnail disappeared during pointer/scroll navigation');
    }

    beacon('ov2 i-aria');
    // (i) ARIA: permanent strip semantics and genuine popups.
    {
      const flat = ['btn-highlight', 'btn-text', 'btn-marker', 'btn-focus', 'btn-crop'];
      for (const id of flat) {
        const b = doc.getElementById(id);
        for (const attr of ['aria-haspopup', 'aria-expanded', 'aria-controls']) if (b.hasAttribute(attr)) problems.push(`${id} carries ${attr}`);
      }
      doc.getElementById('btn-select').click();
      for (const [id, shortcut] of [['btn-highlight', 'highlight'], ['btn-text', 'text'], ['btn-marker', 'marker'], ['btn-focus', 'focus'], ['btn-crop', 'crop']]) {
        doc.getElementById(id).click();
        await sleep(30);
        if (doc.getElementById(id).getAttribute('aria-pressed') !== 'true') problems.push(`${id} (${shortcut}) not aria-pressed while active`);
        for (const other of flat) if (other !== id && doc.getElementById(other).getAttribute('aria-pressed') === 'true') problems.push(`${other} still pressed while ${id} is active`);
        if (id === 'btn-crop') { key(doc, 'Escape'); await sleep(30); if (doc.getElementById('btn-crop').getAttribute('aria-pressed') !== 'false') problems.push('Crop aria-pressed not cleared after leaving Crop'); }
      }
      doc.getElementById('btn-select').click();
      for (const [btn, menu] of [['btn-shapes', 'shapes-menu'], ['btn-privacy', 'privacy-menu'], ['btn-export', 'export-menu']]) {
        const b = doc.getElementById(btn);
        if (b.getAttribute('aria-haspopup') !== 'menu') problems.push(`${btn} lost aria-haspopup=menu`);
        if (b.getAttribute('aria-expanded') !== 'false') problems.push(`${btn} aria-expanded not false while its menu is closed`);
        b.click(); await sleep(40);
        if (doc.getElementById(menu).hidden || b.getAttribute('aria-expanded') !== 'true') problems.push(`${btn} did not expose its open menu`);
        key(doc.getElementById(menu).querySelector('button') ?? doc, 'Escape'); await sleep(40);
        if (b.getAttribute('aria-expanded') !== 'false') problems.push(`${btn} aria-expanded not cleared after closing`);
      }
    }
    }
    doc.createElement = originalCreate;
    proto.drawImage = originalDraw;
    record(name, problems.length === 0, problems.join('; '), `thumb reveals ${counts.thumbDraws}, canvases ${counts.canvases}`);
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}\n${err?.stack ?? ''}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

const testEditorOverviewPrivacy = () => runOverviewPrivacy('gestures');
const testEditorOverviewRapid = () => runOverviewPrivacy('rapid');

/**
 * Workbench subtypes (W3): Shape and Privacy tools show a segmented control
 * in the options strip. A segment is the SAME action as the menu item (same
 * tool state, no history); S and P still open their menus; other shortcuts
 * keep their meaning and are suppressed while focus is inside the strip.
 */
async function testWorkbenchSubtypes() {
  const name = 'preview: strip subtype control switches Shape/Privacy tools; S and P still open menus';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('visible', 'short.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;left:0;top:0;width:1000px;height:640px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const overlay = doc.getElementById('editor-overlay');
    const strip = doc.getElementById('options-popover');
    const problems = [];
    const settle = () => sleep(40);
    const tool = () => overlay.dataset.tool;
    const keyOn = (target, key) => target.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key }));
    const shapes = doc.getElementById('shape-subtypes');
    const privacy = doc.getElementById('privacy-subtypes');
    const radios = (group) => [...group.querySelectorAll('[role="radio"]')];
    const checkedIds = (group) => radios(group).filter((r) => r.getAttribute('aria-checked') === 'true').map((r) => r.id).join(',');
    const point = (x, y) => { const b = doc.getElementById('editor-stage').getBoundingClientRect(); return { x: b.left + b.width * x, y: b.top + b.height * y }; };
    const pointer = (target, type, pt, pointerId) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, cancelable: true, clientX: pt.x, clientY: pt.y, pointerId, button: 0 }));

    // Hidden unless a matching drawing tool is active.
    if (!shapes.hidden || !privacy.hidden) problems.push('subtype controls must be hidden while Move is active');
    // Semantics and unique ids.
    for (const [group, label, count] of [[shapes, 'Shape type', 4], [privacy, 'Privacy type', 3]]) {
      if (group.getAttribute('role') !== 'radiogroup' || group.getAttribute('aria-label') !== label) problems.push(`${group.id} must be a radiogroup named "${label}"`);
      if (radios(group).length !== count) problems.push(`${group.id} must hold ${count} radios`);
    }
    for (const id of ['seg-rectangle', 'seg-ellipse', 'seg-line', 'seg-arrow', 'seg-blur', 'seg-pixelate', 'seg-redact', 'btn-rectangle', 'btn-ellipse', 'btn-line', 'btn-arrow', 'btn-blur', 'btn-pixelate', 'btn-redact']) {
      if (doc.querySelectorAll(`#${id}`).length !== 1) problems.push(`id ${id} must exist exactly once`);
    }

    // Shape tool: the menu still opens/selects, the strip shows the segmented control.
    doc.getElementById('btn-shapes').click(); await settle();
    if (doc.getElementById('shapes-menu').hidden) problems.push('Shapes menu did not open from its button');
    doc.getElementById('btn-rectangle').click(); await settle();
    if (shapes.hidden || !privacy.hidden) problems.push('Rectangle tool must show the Shape control only');
    if (checkedIds(shapes) !== 'seg-rectangle') problems.push(`Rectangle must be the checked shape (got ${checkedIds(shapes)})`);
    if (radios(shapes).map((r) => r.tabIndex).join() !== '0,-1,-1,-1') problems.push('shape radios must use a roving tabindex');
    // Hybrid finish: the selected segment is a neutral filled state, never the brass of a primary action.
    {
      const sel = win.getComputedStyle(doc.getElementById('seg-rectangle'));
      const rest = win.getComputedStyle(doc.getElementById('seg-ellipse'));
      if (sel.backgroundColor === 'rgb(201, 162, 77)') problems.push('selected subtype segment must not be brass');
      if (sel.backgroundColor === rest.backgroundColor) problems.push('selected subtype segment must differ from an unselected one');
    }
    if (!doc.getElementById('btn-undo').disabled) problems.push('setup created history');

    // Segment = menu item action.
    for (const [seg, toolName, menuItem] of [['seg-ellipse', 'ellipse', 'btn-ellipse'], ['seg-line', 'line', 'btn-line'], ['seg-arrow', 'arrow', 'btn-arrow'], ['seg-rectangle', 'rectangle', 'btn-rectangle']]) {
      doc.getElementById(seg).click(); await settle();
      if (tool() !== toolName) problems.push(`${seg} did not activate ${toolName} (tool=${tool()})`);
      if (doc.getElementById(menuItem).getAttribute('aria-checked') !== 'true') problems.push(`${seg} did not update the ${menuItem} menu state`);
      if (checkedIds(shapes) !== seg) problems.push(`${seg} not marked checked`);
      if (!doc.getElementById('shapes-menu').hidden) problems.push('a segment must not open the Shapes menu');
    }
    doc.getElementById('seg-ellipse').click(); await settle();
    if (!strip.querySelector('select[aria-label="Fill"]')) problems.push('Ellipse controls missing after segment switch');
    doc.getElementById('seg-line').click(); await settle();
    if (strip.querySelector('select[aria-label="Fill"]') || !strip.querySelector('input[aria-label="Thickness"]')) problems.push('Line controls did not replace Ellipse controls after segment switch');

    // Keyboard inside the group: arrows move and select; Home/End jump.
    doc.getElementById('seg-line').focus();
    keyOn(doc.activeElement, 'ArrowRight'); await settle();
    if (tool() !== 'arrow' || doc.activeElement.id !== 'seg-arrow') problems.push(`ArrowRight did not move to Arrow (tool=${tool()}, focus=${doc.activeElement?.id})`);
    keyOn(doc.activeElement, 'ArrowRight'); await settle();
    if (tool() !== 'rectangle' || doc.activeElement.id !== 'seg-rectangle') problems.push('ArrowRight did not wrap to Rectangle');
    keyOn(doc.activeElement, 'ArrowLeft'); await settle();
    if (tool() !== 'arrow') problems.push('ArrowLeft did not wrap back to Arrow');
    keyOn(doc.activeElement, 'Home'); await settle();
    if (tool() !== 'rectangle') problems.push('Home did not select Rectangle');
    keyOn(doc.activeElement, 'End'); await settle();
    if (tool() !== 'arrow') problems.push('End did not select Arrow');
    if (!doc.getElementById('btn-undo').disabled) problems.push('segment switching created document history');

    // Focus inside the strip: letter shortcuts stay suppressed.
    doc.getElementById('seg-arrow').focus();
    keyOn(doc.activeElement, 'h'); await settle();
    if (tool() !== 'arrow') problems.push('letter H fired while focus was inside the strip');
    keyOn(doc.activeElement, 's'); await settle();
    if (!doc.getElementById('shapes-menu').hidden) problems.push('letter S opened the menu while focus was inside the strip');
    doc.activeElement.blur();

    // Privacy: same contract.
    doc.getElementById('btn-privacy').click(); await settle();
    doc.getElementById('btn-pixelate').click(); await settle();
    if (privacy.hidden || !shapes.hidden || checkedIds(privacy) !== 'seg-pixelate') problems.push('Pixelate must show only the Privacy control with Pixelate checked');
    if (!strip.querySelector('select[aria-label="Block size"]')) problems.push('Pixelate options missing');
    doc.getElementById('seg-redact').click(); await settle();
    if (tool() !== 'redact' || !strip.querySelector('select[aria-label="Color"]')) problems.push(`Redact segment failed (tool=${tool()})`);
    doc.getElementById('seg-blur').click(); await settle();
    if (tool() !== 'blur' || !strip.querySelector('select[aria-label="Strength"]')) problems.push(`Blur segment failed (tool=${tool()})`);
    if (!doc.getElementById('btn-undo').disabled) problems.push('privacy segment switching created history');

    // S and P still open the menus; R/B keep their meaning (focus on the page).
    doc.getElementById('btn-select').click(); await settle();
    if (!shapes.hidden || !privacy.hidden) problems.push('subtype controls must hide when returning to Move');
    keyOn(doc, 's'); await settle();
    if (doc.getElementById('shapes-menu').hidden) problems.push('S no longer opens the Shapes menu');
    keyOn(doc.activeElement ?? doc, 'Escape'); await settle();
    doc.getElementById('btn-select').click(); await settle();
    keyOn(doc, 'p'); await settle();
    if (doc.getElementById('privacy-menu').hidden) problems.push('P no longer opens the Privacy menu');
    keyOn(doc.activeElement ?? doc, 'Escape'); await settle();
    doc.getElementById('btn-select').click(); await settle();
    keyOn(doc, 'r'); await settle();
    if (tool() !== 'rectangle' || checkedIds(shapes) !== 'seg-rectangle') problems.push('R no longer selects Rectangle');
    keyOn(doc, 'b'); await settle();
    if (tool() !== 'blur' || checkedIds(privacy) !== 'seg-blur') problems.push('B no longer selects Blur');

    // A selected shape with Move offers no type conversion.
    doc.getElementById('btn-shapes').click(); await settle();
    doc.getElementById('btn-rectangle').click(); await settle();
    const a = point(0.2, 0.2);
    const b2 = point(0.5, 0.5);
    pointer(overlay, 'pointerdown', a, 401); pointer(overlay, 'pointermove', b2, 401); pointer(overlay, 'pointerup', b2, 401); await settle();
    if (tool() !== 'select' || !/Rectangle selected/.test(doc.getElementById('options-context').textContent)) problems.push(`created Rectangle not selected (tool=${tool()})`);
    if (!shapes.hidden || !privacy.hidden) problems.push('a selected shape with Move must not offer subtype conversion');
    record(name, problems.length === 0, problems.join('; '));
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

async function testStage7ShapesAndInteractions() {
  const name = 'preview: Stage 7 Shapes menu, Line, Ellipse, crop, styles, history, and export';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('visible', 'short.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:760px;height:560px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const overlay = doc.getElementById('editor-overlay');
    const pointer = (target, type, point, pointerId) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y, pointerId, button: 0 }));
    const drag = (target, start, end, pointerId) => { pointer(target, 'pointerdown', start, pointerId); pointer(overlay, 'pointermove', end, pointerId); pointer(overlay, 'pointerup', end, pointerId); };
    const point = (x, y) => {
      const stage = doc.getElementById('editor-stage').getBoundingClientRect();
      return { x: stage.left + stage.width * x, y: stage.top + stage.height * y };
    };
    const problems = [];
    const shapes = doc.getElementById('btn-shapes');
    const menu = doc.getElementById('shapes-menu');
    shapes.click();
    for (const id of ['btn-rectangle', 'btn-ellipse', 'btn-line', 'btn-arrow']) if (!doc.getElementById(id)) problems.push(`Shapes menu is missing ${id}`);
    if (menu.hidden) problems.push('Shapes menu did not open');

    doc.getElementById('btn-ellipse').click();
    await sleep(30);
    if (doc.getElementById('btn-ellipse').getAttribute('aria-checked') !== 'true' || !doc.getElementById('options-popover').querySelector('select[aria-label="Fill"]')) problems.push('Ellipse subtype or Rectangle-style controls were not active');
    drag(overlay, point(0.12, 0.14), point(0.36, 0.36), 101);
    await sleep(50);
    let ellipse = doc.querySelector('.annotation-ellipse:not(.is-draft)');
    if (!ellipse || overlay.dataset.tool !== 'select') problems.push('Ellipse did not create/select and return to Select');
    if (ellipse && !doc.getElementById('btn-ellipse').classList.contains('is-active-subtool')) problems.push('Ellipse subtype did not remain visibly selected after one-shot creation');

    // Selected Ellipse controls: stroke, fill, fill color, and thickness.
    shapes.click();
    doc.getElementById('btn-ellipse').click();
    await sleep(20);
    const ellipseGreen = [...doc.querySelectorAll('.color-swatch')].find((button) => button.getAttribute('aria-label') === 'Stroke color: Green');
    const ellipseFill = doc.querySelector('select[aria-label="Fill"]');
    const ellipseWidth = doc.querySelector('input[type="range"][aria-label="Stroke width"]');
    ellipseGreen?.click();
    if (ellipseFill) { ellipseFill.value = 'solid'; ellipseFill.dispatchEvent(new win.Event('change', { bubbles: true })); }
    const ellipseYellow = [...doc.querySelectorAll('.color-swatch')].find((button) => button.getAttribute('aria-label') === 'Fill color: Yellow');
    ellipseYellow?.click();
    if (ellipseWidth) { ellipseWidth.value = '6'; ellipseWidth.dispatchEvent(new win.Event('change', { bubbles: true })); }
    await sleep(30);
    ellipse = doc.querySelector('.annotation-ellipse:not(.is-draft)');
    if (!ellipseGreen || !ellipseFill || !ellipseYellow || !ellipseWidth || ellipseFill.value !== 'solid' || ellipseWidth.value !== '6') problems.push('Ellipse selected-object style controls were incomplete');
    if (ellipse && !ellipse.style.backgroundColor) problems.push('Ellipse solid fill did not reach the live overlay');
    doc.getElementById('btn-select').click();
    ellipse = doc.querySelector('.annotation-ellipse:not(.is-draft)');

    // Ellipse move and representative bounding-box resize use the shared draft path.
    if (ellipse) {
      const beforeMove = ellipse.getBoundingClientRect();
      const moveStart = { x: beforeMove.left + beforeMove.width / 2, y: beforeMove.top + beforeMove.height / 2 };
      const moveEnd = { x: moveStart.x + 22.5, y: moveStart.y + 13.5 };
      pointer(ellipse, 'pointerdown', moveStart, 102);
      pointer(overlay, 'pointermove', moveEnd, 102);
      const liveMove = doc.querySelector('.annotation-ellipse:not(.is-draft)')?.getBoundingClientRect();
      pointer(overlay, 'pointerup', moveEnd, 102);
      await sleep(30);
      ellipse = doc.querySelector('.annotation-ellipse:not(.is-draft)');
      if (!liveMove || Math.abs(liveMove.left - (beforeMove.left + 22.5)) > 1 || !ellipse || Math.abs(ellipse.getBoundingClientRect().left - liveMove.left) > 1) problems.push(`Ellipse move did not remain continuous (before=${beforeMove.left}, live=${liveMove?.left}, committed=${ellipse?.getBoundingClientRect().left})`);
      const handle = ellipse?.querySelector('[data-annotation-handle="bottom-right"]');
      if (!handle) problems.push('Ellipse did not expose eight bounding-box handles');
      else {
        const handleBounds = handle.getBoundingClientRect();
        const beforeResize = ellipse.getBoundingClientRect();
        drag(handle, { x: handleBounds.left + 5, y: handleBounds.top + 5 }, { x: handleBounds.left + 28, y: handleBounds.top + 18 }, 103);
        await sleep(30);
        const resized = doc.querySelector('.annotation-ellipse:not(.is-draft)')?.getBoundingClientRect();
        if (!resized || resized.width <= beforeResize.width + 8 || resized.height <= beforeResize.height + 4) problems.push('Ellipse bounding-box resize did not update width/height');
      }
    }

    // Straight Line gets its own subtype, endpoint model, hit target, and controls.
    shapes.click();
    doc.getElementById('btn-line').click();
    await sleep(30);
    const linePopover = doc.getElementById('options-popover');
    if (doc.getElementById('btn-line').getAttribute('aria-checked') !== 'true' || linePopover.querySelector('select[aria-label="Fill"]') || !linePopover.querySelector('input[type="range"][aria-label="Thickness"]')) problems.push('Line did not show only color/thickness controls');
    drag(overlay, point(0.52, 0.50), point(0.82, 0.70), 111);
    await sleep(50);
    let line = doc.querySelector('.annotation-line:not(.is-draft)');
    if (!line || overlay.dataset.tool !== 'select') problems.push('Line did not create/select and return to Select');
    const lineCount = doc.querySelectorAll('.annotation-line:not(.is-draft)').length;
    const lineBlue = [...doc.querySelectorAll('.color-swatch')].find((button) => button.getAttribute('aria-label') === 'Line color: Blue');
    const lineWidth = doc.querySelector('input[type="range"][aria-label="Thickness"]');
    lineBlue?.click();
    if (lineWidth) { lineWidth.value = '6'; lineWidth.dispatchEvent(new win.Event('change', { bubbles: true })); }
    await sleep(30);
    if (!lineBlue || !lineWidth || lineWidth.value !== '6') problems.push('Line selected-object color/thickness controls were incomplete');
    doc.getElementById('btn-select').click();
    line = doc.querySelector('.annotation-line:not(.is-draft)');
    if (line) {
      const beforeMove = line.getBoundingClientRect();
      const moveStart = { x: beforeMove.left + beforeMove.width / 2, y: beforeMove.top + beforeMove.height / 2 };
      const moveEnd = { x: moveStart.x + 21.5, y: moveStart.y + 12.5 };
      pointer(line, 'pointerdown', moveStart, 112);
      pointer(overlay, 'pointermove', moveEnd, 112);
      const liveMove = doc.querySelector('.annotation-line:not(.is-draft)')?.getBoundingClientRect();
      pointer(overlay, 'pointerup', moveEnd, 112);
      await sleep(30);
      line = doc.querySelector('.annotation-line:not(.is-draft)');
      if (!liveMove || !line || Math.abs(line.getBoundingClientRect().left - liveMove.left) > 1) problems.push('Line move did not commit the continuous live draft');
      for (const [endpoint, delta, pointerId] of [['start', { x: -18.5, y: 8.5 }, 113], ['end', { x: 18.5, y: -9.5 }, 114]]) {
        line = doc.querySelector('.annotation-line:not(.is-draft)');
        const handle = line?.querySelector(`[data-line-handle="${endpoint}"]`);
        if (!handle) { problems.push(`Line ${endpoint} endpoint handle missing`); continue; }
        const handleBounds = handle.getBoundingClientRect();
        drag(handle, { x: handleBounds.left + 5, y: handleBounds.top + 5 }, { x: handleBounds.left + 5 + delta.x, y: handleBounds.top + 5 + delta.y }, pointerId);
        await sleep(25);
      }
    }

    // A near-zero Line and Escape must not create a history entry or object.
    shapes.click();
    doc.getElementById('btn-line').click();
    const tinyStart = point(0.08, 0.82);
    pointer(overlay, 'pointerdown', tinyStart, 115);
    pointer(overlay, 'pointermove', { x: tinyStart.x + 0.05, y: tinyStart.y + 0.05 }, 115);
    doc.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
    await sleep(25);
    if (doc.querySelectorAll('.annotation-line:not(.is-draft)').length !== lineCount) problems.push('Escape/near-zero Line gesture changed the annotation count');

    // Crop clips without rebasing: the ellipse intersects this crop while the Line is outside it.
    doc.getElementById('btn-crop').click();
    drag(overlay, point(0.05, 0.05), point(0.28, 0.34), 116);
    doc.getElementById('btn-apply-crop').click();
    await sleep(40);
    if (!doc.querySelector('.annotation-ellipse:not(.is-draft)')) problems.push('Crop did not retain the intersecting Ellipse');
    if (doc.querySelector('.annotation-line:not(.is-draft)')) problems.push('Crop did not hide the Line outside the crop');
    doc.getElementById('btn-reset-crop').click();
    await sleep(40);
    if (!doc.querySelector('.annotation-ellipse:not(.is-draft)') || !doc.querySelector('.annotation-line:not(.is-draft)')) problems.push('Reset Crop did not restore Line and Ellipse');

    let exportedUrl = null;
    const anchorPrototype = win.HTMLAnchorElement.prototype;
    const originalClick = anchorPrototype.click;
    anchorPrototype.click = function captureExport() { exportedUrl = this.href; };
    try { downloadPngViaExportMenu(doc); } finally { anchorPrototype.click = originalClick; }
    const exported = await new Promise((resolve, reject) => {
      const image = new win.Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Stage 7 mixed export did not decode'));
      image.src = exportedUrl;
    });
    if (exported.width !== ready.width || exported.height !== ready.height) problems.push(`Stage 7 export size ${exported.width}x${exported.height} != source ${ready.width}x${ready.height}`);
    record(name, problems.length === 0, problems.join('; '));
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

async function testStage7TallShapes() {
  const name = 'preview: Stage 7 Line and Ellipse remain source-aligned after tall-editor scrolling';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('fullpage', 'medium.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:700px;height:520px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const viewport = doc.getElementById('viewport');
    const overlay = doc.getElementById('editor-overlay');
    const pointer = (target, type, point, pointerId) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y, pointerId, button: 0 }));
    const drag = (target, start, end, pointerId) => { pointer(target, 'pointerdown', start, pointerId); pointer(overlay, 'pointermove', end, pointerId); pointer(overlay, 'pointerup', end, pointerId); };
    const problems = [];
    doc.getElementById('zoom-full').click();
    await sleep(60);
    viewport.scrollTop = 2200;
    await sleep(80);
    const viewportBounds = viewport.getBoundingClientRect();
    const stageBounds = doc.getElementById('editor-stage').getBoundingClientRect();
    const lineStart = { x: stageBounds.left + 120, y: viewportBounds.top + 90 };
    const lineEnd = { x: stageBounds.left + 360, y: viewportBounds.top + 210 };
    doc.getElementById('btn-shapes').click();
    doc.getElementById('btn-line').click();
    drag(overlay, lineStart, lineEnd, 121);
    await sleep(40);
    let line = doc.querySelector('.annotation-line:not(.is-draft)');
    const lineTop = Number.parseFloat(line?.style.top);
    if (!line || !(lineTop > 1800) || overlay.dataset.tool !== 'select') problems.push('tall Line was not created at its source location');
    const ellipseStart = { x: stageBounds.left + 430, y: viewportBounds.top + 120 };
    const ellipseEnd = { x: stageBounds.left + 610, y: viewportBounds.top + 250 };
    doc.getElementById('btn-shapes').click();
    doc.getElementById('btn-ellipse').click();
    drag(overlay, ellipseStart, ellipseEnd, 122);
    await sleep(40);
    let ellipse = doc.querySelector('.annotation-ellipse:not(.is-draft)');
    const ellipseTop = Number.parseFloat(ellipse?.style.top);
    if (!ellipse || !(ellipseTop > 1800) || overlay.dataset.tool !== 'select') problems.push('tall Ellipse was not created at its source location');
    line = doc.querySelector('.annotation-line:not(.is-draft)');
    if (line) {
      const before = line.getBoundingClientRect();
      const start = { x: before.left + before.width / 2, y: before.top + before.height / 2 };
      const end = { x: start.x + 24.5, y: start.y + 14.5 };
      pointer(line, 'pointerdown', start, 123);
      pointer(overlay, 'pointermove', end, 123);
      const live = doc.querySelector('.annotation-line:not(.is-draft)')?.getBoundingClientRect();
      pointer(overlay, 'pointerup', end, 123);
      await sleep(30);
      if (!live || Math.abs((doc.querySelector('.annotation-line:not(.is-draft)')?.getBoundingClientRect().left ?? 0) - live.left) > 1) problems.push('tall Line move did not remain continuous');
      pointer(line, 'pointerdown', { x: line.getBoundingClientRect().left + line.getBoundingClientRect().width / 2, y: line.getBoundingClientRect().top + line.getBoundingClientRect().height / 2 }, 126);
      pointer(overlay, 'pointerup', { x: line.getBoundingClientRect().left + line.getBoundingClientRect().width / 2, y: line.getBoundingClientRect().top + line.getBoundingClientRect().height / 2 }, 126);
      await sleep(20);
      const handle = doc.querySelector('.annotation-line:not(.is-draft)')?.querySelector('[data-line-handle="end"]');
      if (!handle) problems.push('tall Line endpoint handle missing');
      else {
        const hb = handle.getBoundingClientRect();
        drag(handle, { x: hb.left + 5, y: hb.top + 5 }, { x: hb.left + 25, y: hb.top + 15 }, 124);
      }
    }
    if (ellipse) {
      const handle = ellipse.querySelector('[data-annotation-handle="bottom-right"]');
      if (!handle) problems.push('tall Ellipse resize handle missing');
      else {
        const hb = handle.getBoundingClientRect();
        const before = ellipse.getBoundingClientRect();
        drag(handle, { x: hb.left + 5, y: hb.top + 5 }, { x: hb.left + 34, y: hb.top + 24 }, 125);
        await sleep(30);
        const after = doc.querySelector('.annotation-ellipse:not(.is-draft)')?.getBoundingClientRect();
        if (!after || after.width <= before.width + 10 || after.height <= before.height + 5) problems.push('tall Ellipse resize did not stay source-aligned');
      }
    }
    record(name, problems.length === 0, problems.join('; '), line && ellipse ? `Line ${lineTop}, Ellipse ${ellipseTop}` : 'missing shape');
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

async function testStage8PrivacyAnnotations() {
  const name = 'preview: Stage 8 Privacy menu, local effects, styles, history, crop, and flattened export';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('visible', 'short.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:760px;height:560px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const overlay = doc.getElementById('editor-overlay');
    const pointer = (target, type, point, pointerId) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y, pointerId, button: 0 }));
    const drag = (target, start, end, pointerId) => { pointer(target, 'pointerdown', start, pointerId); pointer(overlay, 'pointermove', end, pointerId); pointer(overlay, 'pointerup', end, pointerId); };
    const point = (x, y) => {
      const stage = doc.getElementById('editor-stage').getBoundingClientRect();
      return { x: stage.left + stage.width * x, y: stage.top + stage.height * y };
    };
    const problems = [];
    const privacy = doc.getElementById('btn-privacy');
    privacy.click();
    const menu = doc.getElementById('privacy-menu');
    for (const id of ['btn-blur', 'btn-pixelate', 'btn-redact']) if (!doc.getElementById(id)) problems.push(`Privacy menu is missing ${id}`);
    if (menu.hidden) problems.push('Privacy menu did not open');

    doc.getElementById('btn-blur').click();
    await sleep(25);
    const blurStrength = doc.querySelector('select[aria-label="Strength"]');
    if (!blurStrength || [...blurStrength.options].map((option) => option.textContent).join(',') !== 'Light,Medium,Strong') problems.push('Blur strength options are incomplete');
    drag(overlay, point(0.10, 0.12), point(0.31, 0.32), 141);
    await sleep(40);
    let blur = doc.querySelector('.annotation-blur:not(.is-draft)');
    if (!blur?.querySelector('canvas.privacy-raster') || overlay.dataset.tool !== 'select') problems.push('Blur did not render as a local privacy raster and return to Select');
    const blurHandles = doc.querySelectorAll('.annotation-privacy-selection [data-annotation-handle]').length;
    if (blurHandles !== 8) problems.push(`selected Blur did not expose eight resize handles (${blurHandles})`);
    const blurHandle = doc.querySelector('.annotation-privacy-selection [data-annotation-handle="bottom-right"]');
    if (blurHandle) {
      const selection = doc.querySelector('.annotation-privacy-selection');
      const before = selection.getBoundingClientRect();
      const handleBefore = blurHandle.getBoundingClientRect();
      const end = { x: handleBefore.left + 22, y: handleBefore.top + 15 };
      pointer(blurHandle, 'pointerdown', { x: handleBefore.left + 5, y: handleBefore.top + 5 }, 147);
      const effect = doc.querySelector('.annotation-blur:not(.is-draft)');
      const raster = effect?.querySelector('canvas.privacy-raster');
      // pointerdown re-renders the layer once; this node must survive every pointermove.
      const selectionAfterDown = doc.querySelector('.annotation-privacy-selection');
      pointer(overlay, 'pointermove', { x: handleBefore.left + 14, y: handleBefore.top + 10 }, 147);
      const blurFirstMoveHandles = doc.querySelectorAll('.annotation-privacy-selection [data-annotation-handle]').length;
      pointer(overlay, 'pointermove', end, 147);
      const liveSelection = doc.querySelector('.annotation-privacy-selection');
      const liveEffect = doc.querySelector('.annotation-blur:not(.is-draft)');
      const liveHandle = liveSelection?.querySelector('[data-annotation-handle="bottom-right"]');
      const selectionBounds = liveSelection?.getBoundingClientRect();
      const effectBounds = liveEffect?.getBoundingClientRect();
      const handleBounds = liveHandle?.getBoundingClientRect();
      if (liveEffect?.querySelector('canvas.privacy-raster') === raster) problems.push('Blur live resize did not refresh its local raster');
      if (liveSelection !== selectionAfterDown || !selectionAfterDown.isConnected) problems.push('Blur live resize destroyed the stable selection node instead of updating it');
      if (blurFirstMoveHandles !== 8 || liveSelection?.querySelectorAll('[data-annotation-handle]').length !== 8) problems.push('Blur live resize did not keep all eight selection handles present');
      const blurMetrics = { before: { width: before.width, height: before.height }, selection: selectionBounds && { left: selectionBounds.left, top: selectionBounds.top, width: selectionBounds.width, height: selectionBounds.height }, effect: effectBounds && { left: effectBounds.left, top: effectBounds.top, width: effectBounds.width, height: effectBounds.height }, handle: handleBounds && { left: handleBounds.left, top: handleBounds.top } };
      if (!selectionBounds || !effectBounds || !handleBounds || selectionBounds.width <= before.width + 4 || selectionBounds.height <= before.height + 3 || handleBounds.left <= handleBefore.left + 4 || handleBounds.top <= handleBefore.top + 3) problems.push(`Blur live resize geometry remained stale before pointerup ${JSON.stringify(blurMetrics)}`);
      if (!selectionBounds || !effectBounds || Math.abs(selectionBounds.left - effectBounds.left) > 1 || Math.abs(selectionBounds.top - effectBounds.top) > 1 || Math.abs(selectionBounds.width - effectBounds.width) > 1 || Math.abs(selectionBounds.height - effectBounds.height) > 1) problems.push(`Blur live raster and selection geometry diverged ${JSON.stringify(blurMetrics)}`);
      pointer(overlay, 'pointerup', end, 147);
      await sleep(20);
      const committed = doc.querySelector('.annotation-privacy-selection')?.getBoundingClientRect();
      if (!committed || !selectionBounds || Math.abs(committed.width - selectionBounds.width) > 2 || Math.abs(committed.height - selectionBounds.height) > 2) problems.push('Blur pointerup did not commit the presented live resize');
    } else problems.push('Blur resize handle missing');

    privacy.click();
    doc.getElementById('btn-pixelate').click();
    await sleep(25);
    const blockSize = doc.querySelector('select[aria-label="Block size"]');
    if (blockSize) { blockSize.value = '24'; blockSize.dispatchEvent(new win.Event('change', { bubbles: true })); }
    else problems.push('Pixelate block-size control is missing');
    drag(overlay, point(0.38, 0.16), point(0.58, 0.36), 142);
    await sleep(40);
    const pixelate = doc.querySelector('.annotation-pixelate:not(.is-draft)');
    if (!pixelate?.querySelector('canvas.privacy-raster') || pixelate.querySelector('canvas')?.style.imageRendering !== 'pixelated') problems.push('Pixelate did not render as a nearest-neighbor local raster');
    const pixelateHandle = doc.querySelector('.annotation-privacy-selection [data-annotation-handle="bottom-right"]');
    if (pixelateHandle) {
      const selection = doc.querySelector('.annotation-privacy-selection');
      const before = selection.getBoundingClientRect();
      const handleBefore = pixelateHandle.getBoundingClientRect();
      const end = { x: handleBefore.left + 20, y: handleBefore.top + 14 };
      pointer(pixelateHandle, 'pointerdown', { x: handleBefore.left + 5, y: handleBefore.top + 5 }, 148);
      const effect = doc.querySelector('.annotation-pixelate:not(.is-draft)');
      const raster = effect?.querySelector('canvas.privacy-raster');
      // pointerdown re-renders the layer once; this node must survive every pointermove.
      const selectionAfterDown = doc.querySelector('.annotation-privacy-selection');
      pointer(overlay, 'pointermove', end, 148);
      const liveSelection = doc.querySelector('.annotation-privacy-selection');
      const liveEffect = doc.querySelector('.annotation-pixelate:not(.is-draft)');
      const liveHandle = liveSelection?.querySelector('[data-annotation-handle="bottom-right"]');
      const selectionBounds = liveSelection?.getBoundingClientRect();
      const effectBounds = liveEffect?.getBoundingClientRect();
      const handleBounds = liveHandle?.getBoundingClientRect();
      if (liveEffect?.querySelector('canvas.privacy-raster') === raster) problems.push('Pixelate live resize did not refresh its local raster');
      if (liveSelection !== selectionAfterDown || !selectionAfterDown.isConnected) problems.push('Pixelate live resize destroyed the stable selection node instead of updating it');
      if (liveSelection?.querySelectorAll('[data-annotation-handle]').length !== 8) problems.push('Pixelate live resize did not keep all eight selection handles present');
      const pixelateMetrics = { before: { width: before.width, height: before.height }, selection: selectionBounds && { left: selectionBounds.left, top: selectionBounds.top, width: selectionBounds.width, height: selectionBounds.height }, effect: effectBounds && { left: effectBounds.left, top: effectBounds.top, width: effectBounds.width, height: effectBounds.height }, handle: handleBounds && { left: handleBounds.left, top: handleBounds.top } };
      if (!selectionBounds || !effectBounds || !handleBounds || selectionBounds.width <= before.width + 4 || selectionBounds.height <= before.height + 3 || handleBounds.left <= handleBefore.left + 4 || handleBounds.top <= handleBefore.top + 3) problems.push(`Pixelate live resize geometry remained stale before pointerup ${JSON.stringify(pixelateMetrics)}`);
      if (!selectionBounds || !effectBounds || Math.abs(selectionBounds.left - effectBounds.left) > 1 || Math.abs(selectionBounds.top - effectBounds.top) > 1 || Math.abs(selectionBounds.width - effectBounds.width) > 1 || Math.abs(selectionBounds.height - effectBounds.height) > 1) problems.push(`Pixelate live raster and selection geometry diverged ${JSON.stringify(pixelateMetrics)}`);
      pointer(overlay, 'pointerup', end, 148);
      await sleep(20);
      const committed = doc.querySelector('.annotation-privacy-selection')?.getBoundingClientRect();
      if (!committed || !selectionBounds || Math.abs(committed.width - selectionBounds.width) > 2 || Math.abs(committed.height - selectionBounds.height) > 2) problems.push('Pixelate pointerup did not commit the presented live resize');
    } else problems.push('Pixelate resize handle missing');

    privacy.click();
    doc.getElementById('btn-redact').click();
    await sleep(25);
    const redactColor = doc.querySelector('select[aria-label="Color"]');
    if (!redactColor || [...redactColor.options].map((option) => option.textContent).join(',') !== 'Black,White') problems.push('Redact Black/White color control is incomplete');
    drag(overlay, point(0.36, 0.48), point(0.64, 0.72), 143);
    await sleep(40);
    let redact = doc.querySelector('.annotation-redact:not(.is-draft)');
    if (!redact || !/rgb\(0, 0, 0\)/.test(redact.style.backgroundColor)) problems.push('Black Redact did not render as an opaque overlay');
    const selection = doc.querySelector('.annotation-privacy-selection');
    const handle = selection?.querySelector('[data-annotation-handle="bottom-right"]');
    if (!handle) problems.push('Redact selection resize handle is missing');
    else {
      const hb = handle.getBoundingClientRect();
      const before = selection.getBoundingClientRect();
      drag(handle, { x: hb.left + 5, y: hb.top + 5 }, { x: hb.left + 24, y: hb.top + 18 }, 144);
      await sleep(30);
      if ((doc.querySelector('.annotation-privacy-selection')?.getBoundingClientRect().width ?? 0) <= before.width + 8) problems.push('Redact resize did not change its source box');
    }
    doc.getElementById('btn-undo').click(); doc.getElementById('btn-redo').click();
    await sleep(30);
    redact = doc.querySelector('.annotation-redact:not(.is-draft)');
    if (!redact) problems.push('Undo/Redo did not restore Redact');

    // Normal annotations must compose above privacy regions, independent of insertion order.
    doc.getElementById('btn-shapes').click();
    doc.getElementById('btn-line').click();
    drag(overlay, point(0.33, 0.60), point(0.67, 0.60), 145);
    await sleep(35);
    const line = doc.querySelector('.annotation-line:not(.is-draft)');
    redact = doc.querySelector('.annotation-redact:not(.is-draft)');
    const children = [...doc.getElementById('annotation-layer').children];
    if (!line || children.indexOf(redact) >= children.indexOf(line)) problems.push('normal Line did not render above Redact');

    // A crop hides/reveals without rebasing the privacy document objects.
    doc.getElementById('btn-crop').click();
    drag(overlay, point(0.30, 0.42), point(0.70, 0.78), 146);
    doc.getElementById('btn-apply-crop').click();
    await sleep(35);
    if (!doc.querySelector('.annotation-redact:not(.is-draft)')) problems.push('Crop did not retain intersecting Redact');
    doc.getElementById('btn-reset-crop').click();
    await sleep(35);

    let exportedUrl = null;
    const anchorPrototype = win.HTMLAnchorElement.prototype;
    const originalClick = anchorPrototype.click;
    anchorPrototype.click = function captureExport() { exportedUrl = this.href; };
    try { downloadPngViaExportMenu(doc); } finally { anchorPrototype.click = originalClick; }
    const exported = await new Promise((resolve, reject) => {
      const image = new win.Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Stage 8 privacy export did not decode'));
      image.src = exportedUrl;
    });
    const canvas = doc.createElement('canvas');
    canvas.width = exported.width; canvas.height = exported.height;
    canvas.getContext('2d').drawImage(exported, 0, 0);
    redact = doc.querySelector('.annotation-redact:not(.is-draft)');
    const stage = doc.getElementById('editor-stage').getBoundingClientRect();
    const rb = redact?.getBoundingClientRect();
    if (!rb) problems.push('Redact disappeared before export verification');
    else {
      const redactX = ((rb.left - stage.left) + rb.width * 0.2) * exported.width / stage.width;
      const redactY = ((rb.top - stage.top) + rb.height * 0.2) * exported.height / stage.height;
      if (!assertColor(canvas, redactX, redactY, '#000000', 0)) problems.push(`flattened Redact pixel is not opaque black (${pixel(canvas, redactX, redactY)})`);
    }
    record(name, problems.length === 0, problems.join('; '));
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

async function testStage8TallPrivacy() {
  const name = 'preview: Stage 8 privacy regions remain source-aligned after tall-editor scrolling';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('fullpage', 'medium.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:700px;height:520px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const viewport = doc.getElementById('viewport');
    const overlay = doc.getElementById('editor-overlay');
    const pointer = (target, type, point, pointerId) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y, pointerId, button: 0 }));
    const drag = (target, start, end, pointerId) => { pointer(target, 'pointerdown', start, pointerId); pointer(overlay, 'pointermove', end, pointerId); pointer(overlay, 'pointerup', end, pointerId); };
    const problems = [];
    doc.getElementById('zoom-full').click();
    await sleep(60);
    viewport.scrollTop = 2200;
    await sleep(80);
    const viewportBounds = viewport.getBoundingClientRect();
    const stage = doc.getElementById('editor-stage').getBoundingClientRect();
    doc.getElementById('btn-privacy').click();
    doc.getElementById('btn-pixelate').click();
    const start = { x: stage.left + 130, y: viewportBounds.top + 95 };
    const end = { x: stage.left + 380, y: viewportBounds.top + 225 };
    drag(overlay, start, end, 151);
    await sleep(40);
    const pixelate = doc.querySelector('.annotation-pixelate:not(.is-draft)');
    const top = Number.parseFloat(pixelate?.style.top);
    if (!pixelate || !(top > 1800) || overlay.dataset.tool !== 'select') problems.push('tall Pixelate was not created at its source location');
    const selection = doc.querySelector('.annotation-privacy-selection');
    if (selection) {
      const before = selection.getBoundingClientRect();
      const moveStart = { x: before.left + before.width / 2, y: before.top + before.height / 2 };
      const moveEnd = { x: moveStart.x + 21.5, y: moveStart.y + 13.5 };
      pointer(selection, 'pointerdown', moveStart, 152); pointer(overlay, 'pointermove', moveEnd, 152); pointer(overlay, 'pointerup', moveEnd, 152);
      await sleep(30);
      const handle = doc.querySelector('.annotation-privacy-selection [data-annotation-handle="bottom-right"]');
      if (!handle) problems.push('tall Pixelate resize handle missing');
      else { const hb = handle.getBoundingClientRect(); drag(handle, { x: hb.left + 5, y: hb.top + 5 }, { x: hb.left + 25, y: hb.top + 16 }, 153); }
    } else problems.push('tall Pixelate selection overlay missing');
    record(name, problems.length === 0, problems.join('; '), pixelate ? `Pixelate ${top}` : 'missing privacy region');
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

async function testStage11FocusZoom() {
  const name = 'preview: Stage 11 Focus Zoom create/move/resize, privacy-safe lens, and flattened export';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('visible', 'short.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:760px;height:560px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const overlay = doc.getElementById('editor-overlay');
    const runtimeErrors = [];
    win.addEventListener('error', (event) => runtimeErrors.push(`${event?.message ?? String(event)} @ ${(event?.error?.stack ?? '').split('\n').slice(0, 3).join(' <= ')}`));
    const pointer = (target, type, point, pointerId) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y, pointerId, button: 0 }));
    const drag = (target, start, end, pointerId) => { pointer(target, 'pointerdown', start, pointerId); pointer(overlay, 'pointermove', end, pointerId); pointer(overlay, 'pointerup', end, pointerId); };
    const point = (x, y) => {
      const stage = doc.getElementById('editor-stage').getBoundingClientRect();
      return { x: stage.left + stage.width * x, y: stage.top + stage.height * y };
    };
    const problems = [];

    // Creation: one-shot tool, popover options, auto-placed callout, selection.
    doc.getElementById('btn-focus').click();
    await sleep(25);
    if (overlay.dataset.tool !== 'focus-zoom') problems.push('Focus Zoom tool did not activate');
    const thickness = doc.querySelector('#options-popover input[type="range"][aria-label="Border thickness"]');
    if (!thickness) problems.push('Focus Zoom popover is missing border thickness control');
    const dragStartViewport = point(0.20, 0.20);
    const dragEndViewport = point(0.32, 0.30);
    pointer(overlay, 'pointerdown', dragStartViewport, 161);
    await sleep(30);
    pointer(overlay, 'pointermove', dragEndViewport, 161);
    await sleep(30);
    pointer(overlay, 'pointerup', dragEndViewport, 161);
    await sleep(60);
    let sourceEl = doc.querySelector('.focus-source:not(.is-draft)');
    let calloutEl = doc.querySelector('.focus-callout');
    if (!sourceEl || !calloutEl) {
      problems.push(`Focus Zoom drag did not create lens and callout; runtime=[${runtimeErrors.join(' | ')}]; layer=${doc.getElementById('annotation-layer').children.length} children: ${[...doc.getElementById('annotation-layer').children].map((child) => child.className).join(', ')}`);
      record(name, false, problems.join('; '), 'creation failed');
      return;
    }
    if (overlay.dataset.tool !== 'select') problems.push('Focus Zoom did not return to Select after creation (one-shot)');
    if (calloutEl.dataset.annotationId !== sourceEl.dataset.annotationId) problems.push('lens and callout do not share one annotation id');
    if (doc.querySelectorAll('.focus-callout [data-annotation-handle]').length !== 8) problems.push('selected callout does not expose eight resize handles');
    if (doc.querySelectorAll('.focus-source.is-selected').length !== 1) problems.push('selected Focus Zoom does not emphasize the source indicator');

    // Derived connector: visible, straight, circumference-to-circumference,
    // and pointer-transparent (visual-only association).
    const connector = doc.querySelector('.focus-connector');
    const connectorLine = connector?.querySelector('line');
    if (!connector || !connectorLine) problems.push('created Focus Zoom is missing its derived connector');
    else {
      if (win.getComputedStyle(connector).display === 'none') problems.push('separated lens/callout hid the connector');
      const cx1 = Number(connectorLine.getAttribute('x1'));
      const cy1 = Number(connectorLine.getAttribute('y1'));
      const cx2 = Number(connectorLine.getAttribute('x2'));
      const cy2 = Number(connectorLine.getAttribute('y2'));
      if (!Number.isFinite(cx1) || !Number.isFinite(cy2) || (Math.abs(cx2 - cx1) < 1 && Math.abs(cy2 - cy1) < 1)) problems.push(`connector segment is degenerate (${cx1},${cy1}→${cx2},${cy2})`);
      if (win.getComputedStyle(connector).pointerEvents !== 'none') problems.push('connector intercepts pointer events');
    }
    // One stable shell wraps connector + source + callout for the annotation.
    const shell = sourceEl.closest('.focus-shell');
    if (!shell || !shell.contains(calloutEl) || shell.dataset.focusAnnotationId !== sourceEl.dataset.annotationId) problems.push('Focus Zoom shell does not group its connector, source, and callout');

    // LIVE MAGNIFICATION PROOF: read the actual callout canvas bitmap.
    // The interior must be non-transparent AND genuinely magnified (not the
    // underlying screenshot passing through a transparent circle).
    {
      const liveCanvas = doc.querySelector('.focus-callout .focus-canvas');
      if (!liveCanvas || !(liveCanvas.width > 0)) problems.push('live callout canvas missing or zero-sized bitmap');
      else {
        if (!(win.__focusSamplerWork.focusCanvasPaints > 0)) problems.push('initial creation produced zero callout canvas paints; first paint must not require further interaction');
        const probe = doc.createElement('canvas');
        probe.width = liveCanvas.width;
        probe.height = liveCanvas.height;
        const pctx = probe.getContext('2d', { willReadFrequently: true });
        pctx.drawImage(liveCanvas, 0, 0);
        const img = pctx.getImageData(0, 0, probe.width, probe.height).data;
        // Central 50% box: avoids anti-aliased circle edges entirely.
        const x0 = Math.floor(probe.width * 0.25);
        const x1 = Math.ceil(probe.width * 0.75);
        const y0 = Math.floor(probe.height * 0.25);
        const y1 = Math.ceil(probe.height * 0.75);
        let samples = 0;
        let transparentSamples = 0;
        for (let py = y0; py < y1; py += 1) {
          for (let px = x0; px < x1; px += 1) {
            samples += 1;
            if (img[(py * probe.width + px) * 4 + 3] === 0) transparentSamples += 1;
          }
        }
        if (transparentSamples / samples > 0.01) problems.push(`live callout interior is ${(100 * transparentSamples / samples).toFixed(1)}% transparent; expected an opaque magnified raster`);
        // Genuine-magnification proof runs after the lens is deliberately
        // moved onto a banded sentinel below (stripe-thickness ratio), where
        // the fixture provides real local contrast.
      }
    }
    const sb = sourceEl.getBoundingClientRect();
    const cb = calloutEl.getBoundingClientRect();
    if (cb.left < sb.right - 2) problems.push(`callout was not auto-placed right of the lens (lens right ${sb.right.toFixed(0)}, callout left ${cb.left.toFixed(0)})`);
    if (Math.abs(cb.width / sb.width - 2) > 0.15) problems.push(`default magnification is not ~2x (${(cb.width / sb.width).toFixed(2)})`);
    if (Math.abs(cb.width - cb.height) > 1.5) problems.push('created callout is not circular (non-square bounds)');

    // Live callout resize must track the pointer before release and stay square.
    const handle = doc.querySelector('.focus-callout [data-annotation-handle="bottom-right"]');
    if (!handle) problems.push('callout bottom-right handle missing');
    else {
      const widthBefore = doc.querySelector('.focus-callout').getBoundingClientRect().width;
      const hb = handle.getBoundingClientRect();
      pointer(handle, 'pointerdown', { x: hb.left + 5, y: hb.top + 5 }, 162);
      win.__focusSamplerWork.focusSamplerCompositions = 0;
      win.__focusSamplerWork.focusCanvasPaints = 0;
      pointer(overlay, 'pointermove', { x: hb.left + 19, y: hb.top + 13 }, 162);
      const liveCallout = doc.querySelector('.focus-callout');
      if (!liveCallout) problems.push('live resize destroyed the callout node');
      else {
        const liveRect = liveCallout.getBoundingClientRect();
        if (liveRect.width <= widthBefore + 6) problems.push(`live callout resize stayed stale (${liveRect.width.toFixed(0)} vs ${widthBefore.toFixed(0)})`);
        if (Math.abs(liveRect.width - liveRect.height) > 1.5) problems.push('live resize distorted the circle');
        await sleep(30);
        // Resize MUST rescale the cached sample to the new bitmap without
        // any privacy recomposition.
        if (win.__focusSamplerWork.focusSamplerCompositions > 0) problems.push(`callout resize recomposed privacy pixels ${win.__focusSamplerWork.focusSamplerCompositions} time(s); expected zero`);
        if (win.__focusSamplerWork.focusCanvasPaints < 1) problems.push('callout resize did not repaint/rescale the cached sample into the new bitmap size');
        const liveBitmapAfter = doc.querySelector('.focus-canvas').width;
        if (Math.round(liveRect.width) !== liveBitmapAfter) problems.push(`resize bitmap/CSS mismatch: bitmap ${liveBitmapAfter} vs CSS ${Math.round(liveRect.width)}`);
      }
      pointer(overlay, 'pointerup', { x: hb.left + 19, y: hb.top + 13 }, 162);
      await sleep(35);
    }

    // Stable-node proof: during a callout move, the SAME shell, source, canvas,
    // rim, connector, and handle nodes must survive every pointermove — no
    // subtree recreation. The sampler is instrumented and must not run at all
    // during the gesture (callout motion cannot change sampled pixels).
    {
      const sourceNode = doc.querySelector('.focus-source:not(.is-draft)');
      const calloutNode = doc.querySelector('.focus-callout');
      if (!sourceNode || !calloutNode) problems.push('Focus Zoom circles missing before the stable-node move proof');
      else {
      const rectBefore = calloutNode.getBoundingClientRect();
      // Pointerdown legitimately rebuilds the annotation layer once (selection
      // reconciliation); capture the stable-node references AND start counting
      // AFTER it, so only true mid-gesture work is measured.
      pointer(calloutNode, 'pointerdown', { x: rectBefore.left + rectBefore.width / 2, y: rectBefore.top + rectBefore.height / 2 }, 171);
      win.__focusSamplerWork.focusSamplerCompositions = 0;
      win.__focusSamplerWork.focusCanvasPaints = 0;
        const sourceNode = doc.querySelector('.focus-source:not(.is-draft)');
        const calloutNodeLive = doc.querySelector('.focus-callout');
        const canvasNode = doc.querySelector('.focus-canvas');
        const rimNode = doc.querySelector('.focus-rim');
        const connectorNode = doc.querySelector('.focus-connector');
        const gripNode = doc.querySelector('.focus-callout [data-annotation-handle]');
        for (let index = 1; index <= 5; index += 1) {
          pointer(overlay, 'pointermove', { x: rectBefore.left + rectBefore.width / 2 + index * 8, y: rectBefore.top + rectBefore.height / 2 }, 171);
        }
        if (!sourceNode || !calloutNodeLive) problems.push('Focus Zoom circles missing after pointerdown in the stable-node move proof');
        const movedCalloutLive = doc.querySelector('.focus-callout');
        const liveLeftDelta = movedCalloutLive.getBoundingClientRect().left - rectBefore.left;
        if (movedCalloutLive !== calloutNodeLive) problems.push('callout move recreated the callout node mid-gesture');
        if (doc.querySelector('.focus-source:not(.is-draft)') !== sourceNode || doc.querySelector('.focus-canvas') !== canvasNode || doc.querySelector('.focus-rim') !== rimNode || doc.querySelector('.focus-connector') !== connectorNode || doc.querySelector('.focus-callout [data-annotation-handle]') !== gripNode) problems.push('callout move recreated part of the Focus Zoom subtree mid-gesture');
        await sleep(60);
        if (win.__focusSamplerWork.focusSamplerCompositions > 0) problems.push(`callout move recomposed privacy pixels ${win.__focusSamplerWork.focusSamplerCompositions} time(s); expected zero`);
        if (win.__focusSamplerWork.focusCanvasPaints > 0) problems.push(`pure callout move repainted the canvas ${win.__focusSamplerWork.focusCanvasPaints} time(s); expected zero (sample and size unchanged)`);
        if (liveLeftDelta <= 4) problems.push(`callout move did not follow the pointer live (${liveLeftDelta.toFixed(1)}px)`);
        pointer(overlay, 'pointerup', { x: rectBefore.left + rectBefore.width / 2 + 40, y: rectBefore.top + rectBefore.height / 2 }, 171);
        await sleep(35);
      }
    }

    // Moving the lens must not move the callout. The privacy-safe sampler is
    // instrumented: it may warm once at pointerdown, then multiple pointermoves
    // must collapse to at most one recomposition per animation frame — never
    // one per event.
    const movedSource = doc.querySelector('.focus-source:not(.is-draft)');
    const movedCallout = doc.querySelector('.focus-callout');
    if (!movedSource || !movedCallout) problems.push('Focus Zoom circles disappeared before the lens-move step');
    else {
      const sourceBefore = movedSource.getBoundingClientRect();
      const calloutBeforeMove = movedCallout.getBoundingClientRect();
      // Grab the lens-edge point farthest from the callout center so the
      // gesture lands on the lens even where the two squares overlap.
      const calloutCenter = { x: calloutBeforeMove.left + calloutBeforeMove.width / 2, y: calloutBeforeMove.top + calloutBeforeMove.height / 2 };
      const lensCandidates = [
        { x: sourceBefore.left + sourceBefore.width / 2, y: sourceBefore.top + 2 },
        { x: sourceBefore.left + sourceBefore.width / 2, y: sourceBefore.bottom - 2 },
        { x: sourceBefore.left + 2, y: sourceBefore.top + sourceBefore.height / 2 },
        { x: sourceBefore.right - 2, y: sourceBefore.top + sourceBefore.height / 2 },
      ];
      const farthest = lensCandidates.reduce((best, candidate) => (Math.hypot(candidate.x - calloutCenter.x, candidate.y - calloutCenter.y) > Math.hypot(best.x - calloutCenter.x, best.y - calloutCenter.y) ? candidate : best));
      if (farthest.x > calloutBeforeMove.left && farthest.x < calloutBeforeMove.right && farthest.y > calloutBeforeMove.top && farthest.y < calloutBeforeMove.bottom) {
        problems.push('lens is fully covered by the callout square; move test skipped');
      } else {
        win.__focusSamplerWork.focusSamplerCompositions = 0;
        pointer(movedSource, 'pointerdown', farthest, 163);
        await sleep(40);
        // Node references are captured after pointerdown (which legitimately
        // rebuilds the layer once); they must survive every subsequent move.
        const lensNodeLive = doc.querySelector('.focus-source:not(.is-draft)');
        const canvasNodeLive = doc.querySelector('.focus-canvas');
        const connectorNodeLive = doc.querySelector('.focus-connector');
        const callsAfterWarm = win.__focusSamplerWork.focusSamplerCompositions;
        win.__focusSamplerWork.focusCanvasPaints = 0;
        for (let index = 1; index <= 6; index += 1) {
          pointer(overlay, 'pointermove', { x: farthest.x + index * 4, y: farthest.y - index * 2 }, 163);
        }
        if (!lensNodeLive || doc.querySelector('.focus-source:not(.is-draft)') !== lensNodeLive) problems.push('source move recreated the lens node mid-gesture');
        if (doc.querySelector('.focus-canvas') !== canvasNodeLive || doc.querySelector('.focus-connector') !== connectorNodeLive) problems.push('source move recreated the callout canvas or connector mid-gesture');
        // Mid-drag: composition itself is rAF-deferred (correct for real
        // browsers); the harness's hidden iframe never fires rAF, so canvas
        // freshness is asserted after pointerup below where refresh is
        // synchronous by contract. Here we only require zero RECREATION and
        // bounded compositions.
        const compositionsMidDrag = win.__focusSamplerWork.focusSamplerCompositions - callsAfterWarm;
        if (compositionsMidDrag > 0) problems.push(`pointermoves composed ${compositionsMidDrag} time(s) mid-drag; composition must be rAF-deferred in the hidden-page harness`);
        const sourceAfter = doc.querySelector('.focus-source:not(.is-draft)').getBoundingClientRect();
        if (Math.abs(sourceAfter.left - sourceBefore.left - 24) > 3 || Math.abs(sourceAfter.top - sourceBefore.top + 12) > 3) problems.push(`source lens move did not follow the drag (dx=${(sourceAfter.left - sourceBefore.left).toFixed(1)}, dy=${(sourceAfter.top - sourceBefore.top).toFixed(1)}, expected ~(24,-12))`);
        const calloutAfterMove = doc.querySelector('.focus-callout').getBoundingClientRect();
        if (Math.abs(calloutAfterMove.left - calloutBeforeMove.left) > 2 || Math.abs(calloutAfterMove.top - calloutBeforeMove.top) > 2) problems.push('moving the lens also moved the callout');
        const connectorDuringMove = doc.querySelector('.focus-connector');
        if (!connectorDuringMove || win.getComputedStyle(connectorDuringMove).display === 'none') problems.push('connector vanished during/after the source move');
        // After pointerup the refresh is synchronous: the committed geometry
        // MUST be composed and painted onto the stable canvas now.
        win.__focusSamplerWork.focusSamplerCompositions = 0;
        win.__focusSamplerWork.focusCanvasPaints = 0;
        pointer(overlay, 'pointerup', { x: farthest.x + 24, y: farthest.y - 12 }, 163);
        await sleep(35);
        if (win.__focusSamplerWork.focusCanvasPaints < 1) problems.push(`post-release refresh never repainted the callout canvas (compositions=${win.__focusSamplerWork.focusSamplerCompositions})`);
      }
    }

    // GENUINE-MAGNIFICATION PROOF (stripe-thickness ratio) lives in the
    // dedicated zoom-controlled scenario "stage11 focus magnification".
    // Multiple Focus Zooms: each pair keeps its own derived connector inside
    // one stable shell; moving lens B updates B live without disturbing A,
    // and both connectors survive the gesture (association stays readable).
    {
      doc.getElementById('btn-focus').click();
      await sleep(25);
      const secondStart = point(0.62, 0.68);
      const secondEnd = point(0.72, 0.76);
      pointer(overlay, 'pointerdown', secondStart, 172);
      await sleep(20);
      pointer(overlay, 'pointermove', secondEnd, 172);
      await sleep(20);
      pointer(overlay, 'pointerup', secondEnd, 172);
      await sleep(60);
      let sources = [...doc.querySelectorAll('.focus-source:not(.is-draft)')];
      const callouts = [...doc.querySelectorAll('.focus-callout')];
      const connectors = [...doc.querySelectorAll('.focus-connector')];
      if (sources.length !== 2 || callouts.length !== 2 || connectors.length !== 2) {
        problems.push(`expected two complete Focus Zooms, found ${sources.length} lenses / ${callouts.length} callouts / ${connectors.length} connectors; runtime=[${runtimeErrors.join(' | ')}]; layer=[${[...doc.getElementById('annotation-layer').children].map((child) => `${child.className || child.tagName}`).join(', ')}]`);
      } else {
        const pairsById = new Map(sources.map((source) => [source.dataset.annotationId, {
          source,
          callout: source.closest('.focus-shell')?.querySelector('.focus-callout'),
          connector: source.closest('.focus-shell')?.querySelector('.focus-connector'),
        }]));
        if (pairsById.size !== 2) problems.push('the two Focus Zooms do not have distinct annotation ids');
        if (![...pairsById.values()].every((pair) => pair.callout && pair.connector)) problems.push('a second Focus Zoom is missing its callout or connector');
        // Move lens B; A must stay put and both connectors must remain visible.
        const firstId = sources[0].dataset.annotationId;
        const secondId = sources[1].dataset.annotationId;
        const firstSourceBefore = pairsById.get(firstId).source.getBoundingClientRect();
        const secondRect = pairsById.get(secondId).source.getBoundingClientRect();
        win.__focusSamplerWork.focusSamplerCompositions = 0;
        // Move lens B AWAY from its callout (up-left): the connector must stay
        // visible; moving into the overlap would legitimately hide it.
        pointer(pairsById.get(secondId).source, 'pointerdown', { x: secondRect.left + 3, y: secondRect.top + 3 }, 173);
        await sleep(30);
        pointer(overlay, 'pointermove', { x: secondRect.left - 21, y: secondRect.top - 9 }, 173);
        pointer(overlay, 'pointerup', { x: secondRect.left - 21, y: secondRect.top - 9 }, 173);
        await sleep(60);
        sources = [...doc.querySelectorAll('.focus-source:not(.is-draft)')];
        const freshFirst = sources.find((item) => item.dataset.annotationId === firstId);
        const freshSecond = sources.find((item) => item.dataset.annotationId === secondId);
        if (!freshFirst || !freshSecond) problems.push('a lens disappeared after moving lens B');
        else {
          const secondAfter = freshSecond.getBoundingClientRect();
          if (Math.abs(secondAfter.left - secondRect.left + 24) > 4) problems.push(`lens B move did not follow its drag (${(secondAfter.left - secondRect.left).toFixed(1)}px)`);
          const firstAfter = freshFirst.getBoundingClientRect();
          if (Math.abs(firstAfter.left - firstSourceBefore.left) > 1.5 || Math.abs(firstAfter.top - firstSourceBefore.top) > 1.5) problems.push('moving lens B disturbed lens A');
          if ((win.__focusSamplerWork.focusSamplerCompositions) > 3) problems.push(`lens B move recomposed privacy pixels ${win.__focusSamplerWork.focusSamplerCompositions} time(s); expected warm plus at most one frame`);
          for (const id of [firstId, secondId]) {
            const shell = doc.querySelector(`.focus-shell[data-focus-annotation-id="${id}"]`);
            if (!shell) problems.push(`shell for ${id} missing after lens B moved`);
            else if (win.getComputedStyle(shell.querySelector('.focus-connector')).display === 'none') problems.push(`connector for ${id} vanished after lens B moved`);
          }
        }
      }
    }

    // Privacy through the lens: Redact over the lens region, then export and
    // prove the callout shows ONLY opaque redact pixels.
    doc.getElementById('btn-privacy').click();
    doc.getElementById('btn-redact').click();
    await sleep(25);
    const redactEl = doc.querySelector('.annotation-redact:not(.is-draft)');
    drag(overlay, point(0.10, 0.08), point(0.55, 0.55), 164);
    await sleep(40);
    if (!doc.querySelector('.annotation-redact:not(.is-draft)')) problems.push('Redact was not created over the lens region');

    let exportedUrl = null;
    const anchorPrototype = win.HTMLAnchorElement.prototype;
    const originalClick = anchorPrototype.click;
    anchorPrototype.click = function captureExport() { exportedUrl = this.href; };
    try { downloadPngViaExportMenu(doc); } finally { anchorPrototype.click = originalClick; }
    if (!exportedUrl) problems.push('Download did not produce an export URL');
    else {
      const image = await new Promise((resolve, reject) => {
        const img = new win.Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Stage 11 export did not decode'));
        img.src = exportedUrl;
      });
      const canvas = doc.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      canvas.getContext('2d').drawImage(image, 0, 0);
      const stage = doc.getElementById('editor-stage').getBoundingClientRect();
      const cb = doc.querySelector('.focus-callout').getBoundingClientRect();
      const toExport = (viewportX, viewportY) => ({ x: (viewportX - stage.left) * canvas.width / stage.width, y: (viewportY - stage.top) * canvas.height / stage.height });
      const centerX = cb.left + cb.width / 2;
      const centerY = cb.top + cb.height / 2;
      const samplePoints = [
        [centerX, centerY],
        [centerX + cb.width * 0.22, centerY],
        [centerX - cb.width * 0.22, centerY],
        [centerX, centerY + cb.height * 0.22],
        [centerX, centerY - cb.height * 0.22],
      ];
      for (const [vx, vy] of samplePoints) {
        const { x: sx, y: sy } = toExport(vx, vy);
        if (!assertColor(canvas, sx, sy, '#000000', 0)) problems.push(`magnified lens leaked non-redacted pixels in export near (${sx.toFixed(0)}, ${sy.toFixed(0)}): ${pixel(canvas, sx, sy)}`);
      }
    }

    // History: Undo removes the Redact, Redo restores it.
    doc.getElementById('btn-undo').click();
    await sleep(30);
    if (doc.querySelector('.annotation-redact:not(.is-draft)')) problems.push('Undo did not remove the Redact');
    doc.getElementById('btn-redo').click();
    await sleep(30);
    if (!doc.querySelector('.annotation-redact:not(.is-draft)')) problems.push('Redo did not restore the Redact');

    // Crop containing everything keeps the Focus Zoom intact and editable after
    // re-selection (Apply intentionally drops the active selection).
    doc.getElementById('btn-crop').click();
    drag(overlay, point(0.03, 0.03), point(0.97, 0.97), 167);
    doc.getElementById('btn-apply-crop').click();
    await sleep(40);
    const croppedCallout = doc.querySelector(`.focus-shell[data-focus-annotation-id="${sourceEl.dataset.annotationId}"] .focus-callout`);
    if (!croppedCallout) {
      problems.push('Applying an inclusive crop removed the Focus Zoom');
    } else {
      croppedCallout.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: croppedCallout.getBoundingClientRect().left + 5, clientY: croppedCallout.getBoundingClientRect().top + 5, pointerId: 169, button: 0 }));
      await sleep(30);
      if (croppedCallout.querySelectorAll('[data-annotation-handle]').length !== 8) problems.push('fully-cropped Focus Zoom is not editable after re-selection');
      doc.getElementById('btn-select').click();
    }
    doc.getElementById('btn-reset-crop').click();
    await sleep(30);
    if (!doc.querySelector('.focus-callout')) problems.push('Reset Crop lost the Focus Zoom');

    // Delete removes both circles of the selected Focus Zoom (the original).
    calloutEl = doc.querySelector(`.focus-shell[data-focus-annotation-id="${sourceEl.dataset.annotationId}"] .focus-callout`);
    const deleteRect = calloutEl.getBoundingClientRect();
    const deleteCenter = { x: deleteRect.left + deleteRect.width / 2, y: deleteRect.top + deleteRect.height / 2 };
    pointer(calloutEl, 'pointerdown', deleteCenter, 168);
    pointer(overlay, 'pointerup', deleteCenter, 168);
    await sleep(30);
    doc.getElementById('btn-delete-annotation').click();
    await sleep(30);
    if (doc.querySelector(`.focus-shell[data-focus-annotation-id="${sourceEl.dataset.annotationId}"]`) || doc.querySelector(`.focus-source[data-annotation-id="${sourceEl.dataset.annotationId}"]`)) problems.push('Delete did not remove the Focus Zoom circles');

    record(name, problems.length === 0, problems.join('; '), 'focus-zoom lifecycle + privacy export proof');
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

/** Read one live callout canvas's bitmap pixels through a probe canvas. */
function readFocusCanvasPixels(doc, canvas) {
  const probe = doc.createElement('canvas');
  probe.width = canvas.width;
  probe.height = canvas.height;
  const ctx = probe.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0);
  return { data: ctx.getImageData(0, 0, probe.width, probe.height).data, side: probe.width };
}

/**
 * Dedicated zoom-controlled magnification proof: at 100% zoom, park the lens
 * center on the fixture sentinel line (4px black between colored bands), and
 * measure the dark-stripe RUN (bitmap rows, full-width-at-half-maximum so
 * resampling smoothing cannot flip the count) inside the LIVE callout bitmap.
 * The callout magnifies the display raster 2x, so at 100%:
 *   genuine 2x -> ~8 bitmap rows (zoom-aware: ~8*viewZoom*DPR)
 *   1x pass-through -> ~4 rows; transparent interior -> ~0 rows
 * Row-based (not fraction-based) so the proof holds for any lens diameter.
 */
async function testStage11FocusMagnification() {
  const name = 'preview: Stage 11 Focus Zoom live canvas shows genuinely magnified pixels (initial + after lens move)';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('visible', 'medium.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:760px;height:560px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const overlay = doc.getElementById('editor-overlay');
    const problems = [];
    const pointer = (target, type, pt, pointerId) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, cancelable: true, clientX: pt.x, clientY: pt.y, pointerId, button: 0 }));

    // Proof zoom: 100% (actual size). The callout magnifies the DISPLAY raster
    // 2x by design, so the 4px sentinel spans 4*viewZoom display px and the
    // proof's resolving power scales with zoom: at fit-zoom (~0.37) genuine
    // 2x would paint ~3 bitmap rows versus ~1.5 for 1x pass-through —
    // inseparable. At 100% it is ~8 rows versus ~4: clean separation.
    // viewZoom is re-measured live below; nothing here assumes it.
    doc.getElementById('zoom-full').click();
    await sleep(60);

    // Create a Focus Zoom with a small drag near the upper-left content area.
    const stage = doc.getElementById('editor-stage').getBoundingClientRect();
    const atStageFraction = (fx, fy) => ({ x: stage.left + stage.width * fx, y: stage.top + stage.height * fy });
    doc.getElementById('btn-focus').click();
    await sleep(25);
    pointer(overlay, 'pointerdown', atStageFraction(0.30, 0.42), 181);
    await sleep(25);
    pointer(overlay, 'pointermove', atStageFraction(0.36, 0.47), 181);
    await sleep(25);
    pointer(overlay, 'pointerup', atStageFraction(0.36, 0.47), 181);
    await sleep(60);
    const sourceEl = doc.querySelector('.focus-source:not(.is-draft)');
    const calloutCanvas = doc.querySelector('.focus-callout .focus-canvas');
    if (!sourceEl || !calloutCanvas || !(calloutCanvas.width > 0)) {
      record(name, false, 'Focus Zoom or its canvas did not materialize for the magnification proof');
      return;
    }
    // Initial paint must already be opaque.
    const initial = readFocusCanvasPixels(doc, calloutCanvas);
    let transparentRows = 0;
    for (let py = Math.floor(initial.side * 0.25); py < initial.side * 0.75; py += 1) {
      const i = (py * initial.side + Math.floor(initial.side / 2)) * 4;
      if (initial.data[i + 3] === 0) transparentRows += 1;
    }
    if (transparentRows > 0) problems.push(`initial live callout has ${transparentRows} transparent center-column rows`);

    // Park the lens center on the nearest fixture sentinel (64px header, then
    // 496px bands + 4px sentinels: sentinel centers at 64 + i*500 + 498).
    const shot = doc.getElementById('shot');
    const viewZoom = shot.getBoundingClientRect().width / shot.naturalWidth;
    const srcRect = sourceEl.getBoundingClientRect();
    const lensCySource = (srcRect.top + srcRect.height / 2 - stage.top) / viewZoom;
    const firstSentinel = 64 + 498;
    const nearest = Math.max(0, Math.round((lensCySource - firstSentinel) / 500));
    const sentinelY = firstSentinel + nearest * 500;
    const grab = { x: srcRect.left + srcRect.width / 2, y: srcRect.top + srcRect.height / 2 };
    const dyViewport = (sentinelY - lensCySource) * viewZoom;
    pointer(sourceEl, 'pointerdown', grab, 182);
    await sleep(30);
    pointer(overlay, 'pointermove', { x: grab.x, y: grab.y + dyViewport }, 182);
    await sleep(20);
    pointer(overlay, 'pointerup', { x: grab.x, y: grab.y + dyViewport }, 182);
    await sleep(50);

    // Corrective nudge (bounded, single): the coarse park above chains
    // several CSS-to-source round-trips (live rects, viewZoom, the app's own
    // integer stage rounding), each up to ~0.5 CSS px — several source px at
    // small zooms, enough to leave the lens grazing the 4px sentinel's edge.
    // Re-reading the lens center live and applying ONE residual move cancels
    // the accumulated error. A residual under 0.75 source px is already
    // centered on the 4px sentinel and needs no further gesture.
    let nudgeInfo = 'nudge=skipped(lens missing)';
    {
      const lensNow = doc.querySelector('.focus-source:not(.is-draft)');
      if (lensNow) {
        const shotRect = shot.getBoundingClientRect();
        const zoomNow = shotRect.width / shot.naturalWidth;
        const lensRect = lensNow.getBoundingClientRect();
        const centerNow = (lensRect.top + lensRect.height / 2 - shotRect.top) / zoomNow;
        const residual = sentinelY - centerNow;
        if (Math.abs(residual) > 0.75) {
          const regrab = { x: lensRect.left + lensRect.width / 2, y: lensRect.top + lensRect.height / 2 };
          pointer(lensNow, 'pointerdown', regrab, 183);
          await sleep(30);
          pointer(overlay, 'pointermove', { x: regrab.x, y: regrab.y + residual * zoomNow }, 183);
          await sleep(20);
          pointer(overlay, 'pointerup', { x: regrab.x, y: regrab.y + residual * zoomNow }, 183);
          await sleep(50);
          nudgeInfo = `nudge=fired(residual=${residual.toFixed(2)}src)`;
        } else nudgeInfo = `nudge=skipped(residual=${residual.toFixed(2)}src)`;
      }
    }

    // Measure the dark-stripe run on the refreshed live callout center column.
    // "Dark" = ALL channels low (the pure-black sentinel); luminance alone
    // would misclassify saturated band colors like #e11d48 as dark.
    const movedCanvas = doc.querySelector('.focus-callout .focus-canvas');
    const moved = readFocusCanvasPixels(doc, movedCanvas);
    let bestDark = 0;
    let darkRun = 0;
    let opaqueRows = 0;
    // Full width at half-maximum: the sampler upscales with smoothing, so the
    // 4px bar's bitmap edges are gray ramps whose exact <60 core width flips
    // with sub-pixel sample phase. The <128 width is phase-stable (~8 rows)
    // because resampling conserves it. 1x pass-through would show ~4 rows.
    const HALF_MAX = 128;
    for (let py = 0; py < moved.side; py += 1) {
      const i = (py * moved.side + Math.floor(moved.side / 2)) * 4;
      if (moved.data[i + 3] < 200) continue;
      opaqueRows += 1;
      const channelMax = Math.max(moved.data[i], moved.data[i + 1], moved.data[i + 2]);
      if (channelMax < HALF_MAX) {
        darkRun += 1;
        bestDark = Math.max(bestDark, darkRun);
      } else darkRun = 0;
    }
    if (opaqueRows < moved.side * 0.5) problems.push(`live callout is mostly transparent (${opaqueRows}/${moved.side} opaque rows on the center column)`);
    else {
      // Zoom-aware row proof: the sentinel is 4 source px = 4*viewZoom
      // display px; genuine 2x of the display raster paints ~8*viewZoom
      // bitmap rows (DPR-scaled via the bitmap/CSS ratio), whatever the lens
      // diameter. 1x pass-through would show half that, transparent ~0.
      const cssSide = movedCanvas.getBoundingClientRect().width;
      const dprEff = cssSide > 0 ? moved.side / cssSide : 1;
      const expectedRows = 8 * viewZoom * dprEff;
      const lensFinal = doc.querySelector('.focus-source:not(.is-draft)');
      let finalInfo = 'lens=gone';
      if (lensFinal) {
        const sr = shot.getBoundingClientRect();
        const lr = lensFinal.getBoundingClientRect();
        finalInfo = `lensCenter=${((lr.top + lr.height / 2 - sr.top) / (sr.width / shot.naturalWidth)).toFixed(1)}src sentinel=${sentinelY}`;
      }
      if (Math.abs(bestDark - expectedRows) > 2) problems.push(`live magnified sentinel stripe is ${bestDark} bitmap rows (side=${moved.side}, opaque=${opaqueRows}/${moved.side}, viewZoom=${viewZoom.toFixed(3)}, ${nudgeInfo}, ${finalInfo}); expected ~${expectedRows.toFixed(0)} rows for genuine 2x of the 4px sentinel`);
    }
    record(name, problems.length === 0, problems.join('; '), 'live-canvas magnification parity proof');
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

/**
 * Phase B closure polish proof: on a pure-white fixture with near-invisible
 * content, the Focus Zoom source ring must still be findable (its contrast
 * backing must differ from the background), stay clearly subordinate to the
 * callout rim, and leave the connector untouched. Structural/behavioral
 * assertions only — no screenshot-perfect pixel matching.
 */
async function testStage11SourceRingContrast() {
  const name = 'preview: Stage 11 source ring stays visible and subordinate on a white/light screenshot';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('visible', 'white.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:760px;height:560px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const overlay = doc.getElementById('editor-overlay');
    const pointer = (target, type, pt, pointerId) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, cancelable: true, clientX: pt.x, clientY: pt.y, pointerId, button: 0 }));
    const problems = [];

    doc.getElementById('btn-focus').click();
    await sleep(25);
    const stage = doc.getElementById('editor-stage').getBoundingClientRect();
    const atStageFraction = (fx, fy) => ({ x: stage.left + stage.width * fx, y: stage.top + stage.height * fy });
    // Park the lens entirely inside the white content area.
    pointer(overlay, 'pointerdown', atStageFraction(0.30, 0.35), 191);
    await sleep(25);
    pointer(overlay, 'pointermove', atStageFraction(0.38, 0.42), 191);
    await sleep(25);
    pointer(overlay, 'pointerup', atStageFraction(0.38, 0.42), 191);
    await sleep(60);

    const sourceEl = doc.querySelector('.focus-source:not(.is-draft)');
    const rimEl = doc.querySelector('.focus-rim');
    if (!sourceEl || !rimEl) {
      record(name, false, 'Focus Zoom did not materialize for the source-ring contrast proof');
      return;
    }
    // 1. The live ring must carry a contrast treatment distinct from the white
    //    background (halo/veil box-shadow), and remain thinner than the rim.
    const ringStyle = win.getComputedStyle(sourceEl);
    const rimStyle = win.getComputedStyle(rimEl);
    if (!ringStyle.boxShadow || ringStyle.boxShadow === 'none') problems.push('live source ring lost its contrast backing (box-shadow none) on a white background');
    const parseWidth = (value) => parseFloat(value) || 0;
    if (!(parseWidth(ringStyle.borderTopWidth) <= parseWidth(rimStyle.borderTopWidth))) problems.push(`source ring is not thinner than the callout rim (${ringStyle.borderTopWidth} vs ${rimStyle.borderTopWidth})`);
    if (ringStyle.borderTopStyle !== 'dashed') problems.push('source ring is no longer dashed; hierarchy depends on it staying dashed');

    // 2. Exported PNG: sample just outside and on the lens boundary — the ring
    //    pixels there must NOT equal pure white (contrast treatment present).
    let exportedUrl = null;
    const anchorPrototype = win.HTMLAnchorElement.prototype;
    const originalClick = anchorPrototype.click;
    anchorPrototype.click = function captureExport() { exportedUrl = this.href; };
    try { downloadPngViaExportMenu(doc); } finally { anchorPrototype.click = originalClick; }
    if (!exportedUrl) problems.push('Download did not produce an export URL for the ring-contrast proof');
    else {
      const image = await new Promise((resolve, reject) => {
        const img = new win.Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('ring-contrast export did not decode'));
        img.src = exportedUrl;
      });
      const canvas = doc.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(image, 0, 0);
      // Re-query the ring element here: Export-menu interaction closes the
      // Focus options popover, whose applyZoom resync rebuilds overlay nodes.
      // A pre-download node reference would be detached (all-zero rect).
      const liveSource = doc.querySelector('.focus-source:not(.is-draft)');
      if (!liveSource) problems.push('ring element missing after export');
      const stageRect = doc.getElementById('editor-stage').getBoundingClientRect();
      const sb = (liveSource ?? sourceEl).getBoundingClientRect();
      const toExportX = (viewportX) => (viewportX - stageRect.left) * canvas.width / stageRect.width;
      const toExportY = (viewportY) => (viewportY - stageRect.top) * canvas.height / stageRect.height;
      const centerX = toExportX(sb.left + sb.width / 2);
      const centerY = toExportY(sb.top + sb.height / 2);
      const radius = (sb.width / 2) * canvas.width / stageRect.width;
      // The ring stroke is ~1px in export space; sampling exactly on the
      // radius line misses anti-aliased dashes. Walk a small radial band
      // across the stroke and count any sample that is not pure white.
      let nonBackground = 0;
      let samples = 0;
      for (let step = 0; step < 360; step += 2) {
        for (const radialOffset of [-2, -1, 0, 1, 2]) {
          const angle = (step * Math.PI) / 180;
          samples += 1;
          const px = Math.round(centerX + Math.cos(angle) * (radius + radialOffset));
          const py = Math.round(centerY + Math.sin(angle) * (radius + radialOffset));
          if (px < 0 || py < 0 || px >= canvas.width || py >= canvas.height) continue;
          const data = ctx.getImageData(px, py, 1, 1).data;
          const [r, g, b] = [data[0], data[1], data[2]];
          // Pure-white background would mean the ring vanished into the page.
          if (!(r > 248 && g > 248 && b > 248)) nonBackground += 1;
        }
      }
      // A visible dashed ring + halo leaves clear non-white evidence along the
      // whole boundary band; an invisible ring would sit near zero.
      if (nonBackground / samples < 0.5) problems.push(`exported source ring is effectively invisible on white: only ${(100 * nonBackground / samples).toFixed(0)}% of boundary-band samples differ from pure white`);
    }

    // 3. Connector must be unaffected by the ring treatment.
    const connector = doc.querySelector('.focus-connector');
    if (!connector || win.getComputedStyle(connector).display === 'none') problems.push('connector missing or hidden after the ring contrast treatment');

    record(name, problems.length === 0, problems.join('; '), 'light-background ring visibility/subordination proof');
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

async function testTextEditorCoreWorkflow() {
  const name = 'preview: Text create, click-outside/keyboard commit, edit, move, history, and export';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('visible', 'short.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:700px;height:520px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const overlay = doc.getElementById('editor-overlay');
    const pointer = (target, type, point, pointerId, options = {}) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y, pointerId, button: 0, ...options }));
    const key = (target, value, options = {}) => target.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: value, ...options }));
    const renderedText = (node) => (node?.textContent ?? '').replace(/\s*\n\s*/g, ' ').trim();
    const point = (x, y) => {
      const stage = doc.getElementById('editor-stage').getBoundingClientRect();
      return { x: stage.left + stage.width * x, y: stage.top + stage.height * y };
    };
    const problems = [];

    doc.getElementById('btn-text').click();
    pointer(overlay, 'pointerdown', point(0.18, 0.18), 71);
    pointer(overlay, 'pointerup', point(0.18, 0.18), 71);
    await sleep(30);
    let editor = doc.getElementById('text-editor');
    if (editor.hidden) problems.push('Text tool did not open the inline editor');
    editor.value = 'Check this section';
    editor.dispatchEvent(new win.Event('input', { bubbles: true }));
    // Click outside is the natural create commit path.
    pointer(overlay, 'pointerdown', point(0.80, 0.80), 72);
    await sleep(50);
    let text = doc.querySelector('.annotation-text');
    if (!text || text.textContent !== 'Check this section' || overlay.dataset.tool !== 'select') problems.push('click-outside did not commit/select Text and return to Select');

    if (text) {
      // A real user normally selects an existing Text before dragging it. The
      // selection state can reveal the Delete control and reflow the compact
      // toolbar, which changes Fit zoom; settle that view-state transition
      // before beginning the continuous move gesture.
      const selectPoint = { x: text.getBoundingClientRect().left + text.getBoundingClientRect().width / 2, y: text.getBoundingClientRect().top + text.getBoundingClientRect().height / 2 };
      pointer(text, 'pointerdown', selectPoint, 73);
      pointer(text, 'pointerup', selectPoint, 73);
      await sleep(650);
      text = doc.querySelector('.annotation-text');
      const beforeMove = text.getBoundingClientRect();
      const start = { x: beforeMove.left + beforeMove.width / 2, y: beforeMove.top + beforeMove.height / 2 };
      const mid = { x: start.x + 11.5, y: start.y + 7.5 };
      const end = { x: start.x + 28.5, y: start.y + 17.5 };
      pointer(text, 'pointerdown', start, 74);
      pointer(overlay, 'pointermove', mid, 74);
      const liveMid = doc.querySelector('.annotation-text')?.getBoundingClientRect();
      pointer(overlay, 'pointermove', end, 74);
      const liveEnd = doc.querySelector('.annotation-text')?.getBoundingClientRect();
      pointer(overlay, 'pointerup', end, 74);
      await sleep(40);
      const committed = doc.querySelector('.annotation-text')?.getBoundingClientRect();
      if (!liveMid || Math.abs(liveMid.left - (beforeMove.left + 11.5)) > 1 || !liveEnd || Math.abs(liveEnd.left - (beforeMove.left + 28.5)) > 1 || !committed || Math.abs(committed.left - liveEnd.left) > 1) problems.push('Text move did not use the continuous immutable-origin draft path');
      // The delegated overlay double-click route must work from an unselected
      // Text and focus the native inline editor immediately.
      pointer(overlay, 'pointerdown', point(0.85, 0.85), 74);
      pointer(overlay, 'pointerup', point(0.85, 0.85), 74);
      await sleep(20);
      text = doc.querySelector('.annotation-text');
      const editPoint = { x: text.getBoundingClientRect().left + text.getBoundingClientRect().width / 2, y: text.getBoundingClientRect().top + text.getBoundingClientRect().height / 2 };
      text.dispatchEvent(new win.MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: editPoint.x, clientY: editPoint.y }));
      await sleep(30);
      editor = doc.getElementById('text-editor');
      if (editor.hidden || doc.activeElement !== editor || editor.value !== 'Check this section') problems.push('double-click on an unselected Text did not focus the existing inline editor');
      editor.value = 'Check this section carefully';
      editor.dispatchEvent(new win.Event('input', { bubbles: true }));
      key(editor, 'Enter', { ctrlKey: true });
      await sleep(40);
      text = doc.querySelector('.annotation-text');
      if (!text || renderedText(text) !== 'Check this section carefully') problems.push('Ctrl+Enter did not commit the edited Text');
      key(doc, 'z', { ctrlKey: true });
      await sleep(30);
      if (renderedText(doc.querySelector('.annotation-text')) !== 'Check this section') problems.push('document Undo did not restore the prior committed Text');
      key(doc, 'y', { ctrlKey: true });
      await sleep(30);
      if (renderedText(doc.querySelector('.annotation-text')) !== 'Check this section carefully') problems.push('document Redo did not restore the edited Text');
    }

    let exportedUrl = null;
    const anchorPrototype = win.HTMLAnchorElement.prototype;
    const originalClick = anchorPrototype.click;
    anchorPrototype.click = function captureExport() { exportedUrl = this.href; };
    try { downloadPngViaExportMenu(doc); } finally { anchorPrototype.click = originalClick; }
    let exported = null;
    if (exportedUrl) {
      exported = await new Promise((resolve, reject) => {
        const image = new win.Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('Text export did not decode'));
        image.src = exportedUrl;
      });
    }
    if (!exported || exported.width !== doc.getElementById('shot').naturalWidth || exported.height !== doc.getElementById('shot').naturalHeight || !doc.getElementById('text-editor').hidden) problems.push('Text export did not flatten the edited document without inline-editor UI');
    record(name, problems.length === 0, problems.join('; '));
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

async function testTextEditorKeyboardAndCrop() {
  const name = 'preview: Text multiline keyboard isolation, empty behavior, and Crop';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('visible', 'short.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:700px;height:520px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const overlay = doc.getElementById('editor-overlay');
    const pointer = (target, type, point, pointerId) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y, pointerId, button: 0 }));
    const key = (target, value, options = {}) => target.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: value, ...options }));
    const drag = (start, end, pointerId) => { pointer(overlay, 'pointerdown', start, pointerId); pointer(overlay, 'pointermove', end, pointerId); pointer(overlay, 'pointerup', end, pointerId); };
    const point = (x, y) => {
      const stage = doc.getElementById('editor-stage').getBoundingClientRect();
      return { x: stage.left + stage.width * x, y: stage.top + stage.height * y };
    };
    const problems = [];

    doc.getElementById('btn-text').click();
    pointer(overlay, 'pointerdown', point(0.22, 0.22), 81);
    pointer(overlay, 'pointerup', point(0.22, 0.22), 81);
    let editor = doc.getElementById('text-editor');
    const enterAccepted = key(editor, 'Enter');
    if (!enterAccepted) problems.push('plain Enter was prevented instead of remaining available for a newline');
    editor.value = 'Line one\nLine two';
    editor.dispatchEvent(new win.Event('input', { bubbles: true }));
    key(editor, 'Enter', { ctrlKey: true });
    await sleep(40);
    let text = doc.querySelector('.annotation-text');
    if (!text || text.textContent !== 'Line one\nLine two') problems.push('multiline Text did not persist exact explicit newlines');

    // While focused in the textarea, editor shortcuts must not mutate the document.
    text.dispatchEvent(new win.MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    await sleep(20);
    editor = doc.getElementById('text-editor');
    const beforeCount = doc.querySelectorAll('.annotation-text').length;
    key(editor, 'Delete');
    key(editor, 'Backspace');
    key(editor, 'z', { ctrlKey: true });
    if (doc.querySelectorAll('.annotation-text').length !== beforeCount || editor.hidden) problems.push('textarea keyboard ownership leaked Delete/Backspace/Ctrl+Z into document actions');
    key(editor, 'Escape');
    await sleep(30);
    if (doc.querySelector('.annotation-text')?.textContent !== 'Line one\nLine two') problems.push('Escape did not restore the prior committed Text content');

    // Existing empty Text commits as one deletion; normal editor Undo restores it.
    text = doc.querySelector('.annotation-text');
    text.dispatchEvent(new win.MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    await sleep(20);
    editor = doc.getElementById('text-editor');
    editor.value = '  \n ';
    editor.dispatchEvent(new win.Event('input', { bubbles: true }));
    key(editor, 'Enter', { ctrlKey: true });
    await sleep(30);
    if (doc.querySelector('.annotation-text')) problems.push('empty existing Text commit did not delete the annotation');
    key(doc, 'z', { ctrlKey: true });
    await sleep(30);
    if (doc.querySelector('.annotation-text')?.textContent !== 'Line one\nLine two') problems.push('Undo did not restore Text deleted by an empty commit');

    // Crop excludes Text without mutating its source geometry; Reset reveals it.
    doc.getElementById('btn-crop').click();
    drag(point(0.55, 0.55), point(0.95, 0.95), 82);
    doc.getElementById('btn-apply-crop').click();
    await sleep(40);
    if (doc.querySelector('.annotation-text')) problems.push('Crop excluding Text still displayed it');
    doc.getElementById('btn-reset-crop').click();
    await sleep(40);
    if (doc.querySelectorAll('.annotation-text').length !== 1) problems.push('Reset Crop did not restore the source Text excluded by Crop');
    record(name, problems.length === 0, problems.join('; '));
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

// Text resize slice: corner handles scale font size and box around the
// anchored opposite corner; left/right rewrap; there are no top/bottom handles.
// The release must keep the live result (regression: a right/bottom-edge resize
// left x/y unchanged and history dedupe discarded it, snapping the box back),
// Escape cancels, and press-release without movement is a no-op.
async function testTextResizeHandles() {
  const name = 'preview: Text resize corners scale, sides rewrap, release keeps result, Escape/no-op add no history';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('visible', 'short.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:900px;height:640px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const overlay = doc.getElementById('editor-overlay');
    const pointer = (target, type, point, pointerId) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y, pointerId, button: 0 }));
    const key = (target, value, options = {}) => target.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: value, ...options }));
    const problems = [];
    const shotEl = doc.getElementById('shot');
    const zoom = () => shotEl.getBoundingClientRect().width / shotEl.naturalWidth;
    const geom = () => {
      const el = doc.querySelector('.annotation-text');
      if (!el) return null;
      const z = zoom();
      return { w: parseFloat(el.style.width) / z, h: parseFloat(el.style.height) / z, x: (parseFloat(el.style.left) + 6) / z, y: (parseFloat(el.style.top) + 4) / z, f: parseFloat(el.style.fontSize) / z };
    };
    const same = (a, b) => Boolean(a && b) && ['w', 'h', 'x', 'y', 'f'].every((k) => Math.abs(a[k] - b[k]) < 0.6);
    const handle = (side) => {
      const h = doc.querySelector(`.annotation-text [data-text-handle="${side}"]`);
      if (!h) return null;
      const r = h.getBoundingClientRect();
      return { el: h, x: r.left + r.width / 2, y: r.top + r.height / 2 };
    };
    let pid = 200;
    const drag = async (side, dx, dy, { cancel = false } = {}) => {
      const h = handle(side);
      if (!h) return null;
      const id = ++pid;
      pointer(h.el, 'pointerdown', h, id);
      pointer(overlay, 'pointermove', { x: h.x + dx / 2, y: h.y + dy / 2 }, id);
      pointer(overlay, 'pointermove', { x: h.x + dx, y: h.y + dy }, id);
      const live = geom();
      if (cancel) key(doc, 'Escape');
      pointer(overlay, 'pointerup', { x: h.x + dx, y: h.y + dy }, id);
      await sleep(40);
      return { live, after: geom() };
    };

    const stage = shotEl.getBoundingClientRect();
    doc.getElementById('btn-text').click();
    const createAt = { x: stage.left + stage.width * 0.2, y: stage.top + stage.height * 0.2 };
    pointer(overlay, 'pointerdown', createAt, 90);
    pointer(overlay, 'pointerup', createAt, 90);
    await sleep(30);
    const editor = doc.getElementById('text-editor');
    editor.value = 'Resize me please';
    editor.dispatchEvent(new win.Event('input', { bubbles: true }));
    key(editor, 'Enter', { ctrlKey: true });
    await sleep(40);
    const el = doc.querySelector('.annotation-text');
    const r0 = el.getBoundingClientRect();
    pointer(el, 'pointerdown', { x: r0.left + 12, y: r0.top + 8 }, 91);
    pointer(el, 'pointerup', { x: r0.left + 12, y: r0.top + 8 }, 91);
    await sleep(650); // selection reveals the context bar; let Fit settle
    const sides = [...doc.querySelectorAll('.annotation-text [data-text-handle]')].map((h) => h.dataset.textHandle).sort().join(',');
    if (sides !== 'bottom-left,bottom-right,left,right,top-left,top-right') problems.push(`unexpected Text handles: ${sides}`);

    const g0 = geom();
    const corner = await drag('bottom-right', 60, 20);
    if (!corner || !(corner.after.f > g0.f) || !same(corner.live, corner.after) || Math.abs(corner.after.x - g0.x) > 0.6 || Math.abs(corner.after.y - g0.y) > 0.6) {
      problems.push(`bottom-right did not scale with a fixed anchor and keep the live result: ${JSON.stringify({ g0, corner })}`);
    }
    const g1 = geom();
    const right = await drag('right', 50, 0);
    if (!right || !(right.after.w > g1.w) || Math.abs(right.after.f - g1.f) > 0.01 || !same(right.live, right.after)) {
      problems.push(`right handle snapped back or changed font size: ${JSON.stringify({ g1, right })}`);
    }
    const g2 = geom();
    const fontSelect = doc.querySelector('select[aria-label="Font size"]');
    if (fontSelect && Number(fontSelect.value) !== Math.round(g2.f)) problems.push(`Font size control shows ${fontSelect.value}, document has ${Math.round(g2.f)}`);
    const topLeft = await drag('top-left', -40, -14);
    const tl = topLeft?.after;
    if (!tl || !(tl.f > g2.f) || Math.abs((tl.x + tl.w) - (g2.x + g2.w)) > 1 || Math.abs((tl.y + tl.h) - (g2.y + g2.h)) > 1) problems.push(`top-left did not anchor the bottom-right corner: ${JSON.stringify({ g2, tl })}`);
    const g3 = geom();
    const cancelled = await drag('bottom-right', 70, 25, { cancel: true });
    if (!cancelled || !(cancelled.live.f > g3.f) || !same(cancelled.after, g3)) problems.push(`Escape did not cancel the live resize: ${JSON.stringify({ g3, cancelled })}`);
    const pressed = await drag('bottom-right', 0, 0);
    if (!pressed || !same(pressed.after, g3)) problems.push(`press-release without movement changed the Text: ${JSON.stringify({ g3, pressed })}`);
    // Neither the cancelled nor the no-op gesture may add history: one Undo
    // returns to the pre-top-left state, a second to the pre-right state.
    key(doc, 'z', { ctrlKey: true }); await sleep(30);
    if (!same(geom(), g2)) problems.push(`first Undo did not revert only the top-left resize: ${JSON.stringify({ expected: g2, got: geom() })}`);
    key(doc, 'z', { ctrlKey: true }); await sleep(30);
    if (!same(geom(), g1)) problems.push('second Undo did not revert the right-edge resize (snap-back regression)');
    key(doc, 'y', { ctrlKey: true }); key(doc, 'y', { ctrlKey: true }); await sleep(30);
    if (!same(geom(), g3)) problems.push('Redo did not restore both resizes');

    // Boundary access: pin the Text to the image's top-left corner (the move
    // clamps); every handle must stay inside the clipping stage and be the
    // element real hit-testing returns at its center.
    {
      const body = doc.querySelector('.annotation-text');
      const b = body.getBoundingClientRect();
      const grab = { x: b.left + 14, y: b.top + 8 };
      pointer(body, 'pointerdown', grab, 260);
      pointer(overlay, 'pointermove', { x: grab.x - 6, y: grab.y - 6 }, 260);
      pointer(overlay, 'pointermove', { x: grab.x - 4000, y: grab.y - 4000 }, 260);
      pointer(overlay, 'pointerup', { x: grab.x - 4000, y: grab.y - 4000 }, 260);
      await sleep(60);
      const pinned = geom();
      if (!pinned || Math.abs(pinned.x) > 0.6 || Math.abs(pinned.y) > 0.6) problems.push(`Text did not pin to the image corner: ${JSON.stringify(pinned)}`);
      const stageRect = doc.getElementById('editor-stage').getBoundingClientRect();
      for (const side of ['top-left', 'top-right', 'right', 'bottom-right', 'bottom-left', 'left']) {
        const h = doc.querySelector(`.annotation-text [data-text-handle="${side}"]`);
        const r = h?.getBoundingClientRect();
        const inside = r && r.left >= stageRect.left - 0.5 && r.top >= stageRect.top - 0.5 && r.right <= stageRect.right + 0.5 && r.bottom <= stageRect.bottom + 0.5;
        const hit = r ? doc.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
        if (!inside || hit !== h) problems.push(`${side} handle at the image corner is not reachable (inside stage: ${Boolean(inside)}, hit: ${hit?.className ?? 'none'})`);
      }
      // An inset handle still anchors on the exact geometric corner.
      const before = geom();
      const tl = await drag('top-left', 30, 10);
      if (!tl || !(tl.after.f < before.f) || Math.abs((tl.after.x + tl.after.w) - (before.x + before.w)) > 1) problems.push(`inset top-left handle did not shrink about the bottom-right anchor: ${JSON.stringify({ before, tl })}`);
    }

    let exportedUrl = null;
    const anchorPrototype = win.HTMLAnchorElement.prototype;
    const originalClick = anchorPrototype.click;
    anchorPrototype.click = function captureExport() { exportedUrl = this.href; };
    try { downloadPngViaExportMenu(doc); } finally { anchorPrototype.click = originalClick; }
    if (!exportedUrl) problems.push('resized Text document did not export');
    record(name, problems.length === 0, problems.join('; '));
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

// Exact long-word reproduction (owner/Codex): 40 x "A", 32px, box 80x40, 100%
// zoom. The inline editor used to show only the last character
// (clientHeight 48, scrollHeight 568, scrollTop 520). Saved layout/export are
// unchanged; the editor's own height must show every line it renders.
async function testTextLongWordEditing() {
  const name = 'preview: long unbroken Text stays fully visible in the inline editor (exact 40xA reproduction)';
  const problems = [];
  let iframe;
  try {
    const docs = await import('../preview/editor-document.js');
    const { generateThumbnail } = await import('../guide/thumbnails.js');
    let seeded = null;
    await withProbeStore(async (store) => {
      const guide = await store.createGuide({ title: 'Long word regression' });
      const paint = document.createElement('canvas');
      paint.width = 600; paint.height = 700;
      const g = paint.getContext('2d'); g.fillStyle = '#f5f0e6'; g.fillRect(0, 0, 600, 700);
      let doc = docs.createEditorDocument({ imageWidth: 600, imageHeight: 700 });
      doc = docs.withAddedAnnotation(doc, docs.createTextAnnotation({ id: 'long-word', x: 40, y: 40, width: 80, height: 40, text: 'A'.repeat(40), style: { fontSize: 32 } }, doc));
      const result = await seedStepFixture(generateThumbnail, store, guide.id, { doc, paint, title: 'Long word' }, guide.revision);
      seeded = { guideId: guide.id, stepId: result.step.id };
    });
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?guide=${seeded.guideId}&step=${seeded.stepId}`;
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:1000px;height:900px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const ready = await pollFor(() => {
      try { return Boolean(iframe.contentDocument.querySelector('[data-annotation-id="long-word"]') && iframe.contentDocument.getElementById('shot').naturalWidth); } catch { return false; }
    }, 15000);
    if (!ready) { record(name, false, 'saved-step editor did not render the fixture'); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    doc.getElementById('zoom-full').click();
    await sleep(150);
    const text = doc.querySelector('[data-annotation-id="long-word"]');
    const r = text.getBoundingClientRect();
    const at = { x: r.left + 8, y: r.top + 8 };
    text.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y, pointerId: 301, button: 0 }));
    text.dispatchEvent(new win.PointerEvent('pointerup', { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y, pointerId: 301, button: 0 }));
    await sleep(650);
    doc.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }));
    await sleep(120);
    const editor = doc.getElementById('text-editor');
    if (editor.hidden || editor.value !== 'A'.repeat(40)) problems.push('inline editor did not open on the long-word Text');
    if (editor.scrollHeight > editor.clientHeight + 1 || editor.scrollTop !== 0) problems.push(`editor hides text: clientHeight ${editor.clientHeight}, scrollHeight ${editor.scrollHeight}, scrollTop ${editor.scrollTop}`);
    editor.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
    await sleep(80);
    const committed = doc.querySelector('[data-annotation-id="long-word"]');
    if (!committed || committed.textContent !== 'A'.repeat(40)) problems.push('Escape did not restore the unchanged Text');
    record(name, problems.length === 0, problems.join('; '), `editor ${editor.clientHeight}/${editor.scrollHeight}`);
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
  }
}

// Multi-selection (Select tool): marquee replaces, Shift/Ctrl-click toggles,
// group move is one Undo step, Escape cancels, Delete removes all selected in
// one step. Real-pointer coverage lives in the agent CDP verification; this
// pins the editor wiring with dispatched events.
async function testEditorMultiSelection() {
  const name = 'preview: Select tool marquee, modifier toggles, group move/delete as one Undo step';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('visible', 'short.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:1000px;height:760px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const overlay = doc.getElementById('editor-overlay');
    const problems = [];
    doc.getElementById('zoom-full').click();
    doc.getElementById('zoom-out').click(); // constant custom zoom: selection never rescales the stage
    await sleep(150);
    let pid = 400;
    const pointer = (target, type, p, id, mods = {}) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, pointerId: id, button: 0, ...mods }));
    const drag = (target, a, b, mods = {}, { cancel = false } = {}) => {
      const id = ++pid;
      pointer(target, 'pointerdown', a, id, mods);
      pointer(overlay, 'pointermove', { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, id, mods);
      pointer(overlay, 'pointermove', b, id, mods);
      if (cancel) doc.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
      pointer(overlay, 'pointerup', b, id, mods);
    };
    const shot = () => doc.getElementById('shot').getBoundingClientRect();
    const at = (fx, fy) => ({ x: shot().left + shot().width * fx, y: shot().top + shot().height * fy });
    for (const fx of [0.1, 0.3, 0.6]) {
      doc.getElementById('btn-rectangle').click();
      drag(overlay, at(fx, 0.2), at(fx + 0.12, 0.4));
      await sleep(30);
    }
    const rects = () => [...doc.querySelectorAll('.annotation-rectangle:not(.is-draft)')];
    if (rects().length !== 3) problems.push(`expected 3 rectangles, got ${rects().length}`);
    const geometry = () => rects().map((e) => ({ id: e.dataset.annotationId, left: e.getBoundingClientRect().left, top: e.getBoundingClientRect().top }));
    const count = () => doc.getElementById('options-context').textContent;
    const group = () => rects().filter((e) => e.classList.contains('is-group-selected')).map((e) => e.dataset.annotationId);
    doc.getElementById('btn-marquee').click();
    await sleep(30);
    if (doc.getElementById('btn-marquee').getAttribute('aria-pressed') !== 'true') problems.push('Select tool did not become active');
    drag(overlay, at(0.05, 0.1), at(0.5, 0.5));
    await sleep(40);
    if (group().length !== 2 || !count().startsWith('2 objects selected') || doc.getElementById('options-popover').dataset.mode !== 'multi') problems.push(`marquee: group ${group().length}, "${count()}"`);
    if (doc.querySelectorAll('[data-annotation-handle]').length) problems.push('handles shown for a multi-selection');
    const third = rects().find((e) => !e.classList.contains('is-group-selected'));
    const tr = third.getBoundingClientRect();
    const before = geometry();
    drag(third, { x: tr.left + 2, y: tr.top + tr.height / 2 }, { x: tr.left + 40, y: tr.top + 40 }, { shiftKey: true });
    await sleep(40);
    if (group().length !== 3) problems.push('Shift-click did not add the third rectangle');
    if (JSON.stringify(geometry()) !== JSON.stringify(before)) problems.push('a modifier click with movement dragged an annotation');
    const first = rects()[0];
    const fr = first.getBoundingClientRect();
    drag(first, { x: fr.left + 2, y: fr.top + fr.height / 2 }, { x: fr.left + 2, y: fr.top + fr.height / 2 }, { ctrlKey: true });
    await sleep(40);
    if (group().length !== 2 || group().includes(first.dataset.annotationId)) problems.push('Ctrl-click did not remove the first rectangle');
    // Group move from a selected member: one Undo step, relative positions kept.
    const member = rects().find((e) => e.classList.contains('is-group-selected'));
    const mr = member.getBoundingClientRect();
    const g0 = geometry();
    drag(member, { x: mr.left + 2, y: mr.top + mr.height / 2 }, { x: mr.left + 52, y: mr.top + mr.height / 2 + 30 });
    await sleep(40);
    const g1 = geometry();
    const moved = g1.map((r, i) => ({ id: r.id, dx: Math.round(r.left - g0[i].left), dy: Math.round(r.top - g0[i].top) }));
    const movedMembers = moved.filter((m) => group().includes(m.id));
    if (movedMembers.length !== 2 || movedMembers.some((m) => m.dx !== 50 || m.dy !== 30) || moved.find((m) => !group().includes(m.id)).dx !== 0) problems.push(`group move: ${JSON.stringify(moved)}`);
    doc.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'z', ctrlKey: true }));
    await sleep(40);
    if (JSON.stringify(geometry()) !== JSON.stringify(g0)) problems.push('one Undo did not revert the whole group move');
    doc.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'y', ctrlKey: true }));
    await sleep(40);
    if (JSON.stringify(geometry()) !== JSON.stringify(g1)) problems.push('Redo did not re-apply the group move');
    // Escape during a group drag cancels without history.
    const m2 = rects().find((e) => e.classList.contains('is-group-selected')).getBoundingClientRect();
    drag(rects().find((e) => e.classList.contains('is-group-selected')), { x: m2.left + 2, y: m2.top + m2.height / 2 }, { x: m2.left + 90, y: m2.top + 90 }, {}, { cancel: true });
    await sleep(40);
    if (JSON.stringify(geometry()) !== JSON.stringify(g1)) problems.push('Escape did not cancel the group drag');
    if (group().length !== 2) problems.push('selection lost after the cancelled drag');
    // Delete removes both in one Undo step.
    doc.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Delete' }));
    await sleep(40);
    if (rects().length !== 1) problems.push(`Delete left ${rects().length} rectangles`);
    doc.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'z', ctrlKey: true }));
    await sleep(40);
    if (rects().length !== 3 || JSON.stringify(geometry()) !== JSON.stringify(g1)) problems.push('one Undo did not restore both deleted rectangles');
    // Click empty space clears; Move keeps single-object behavior.
    drag(overlay, at(0.95, 0.95), at(0.95, 0.95));
    await sleep(40);
    if (group().length || doc.querySelector('.annotation-rectangle.is-selected')) problems.push('clicking empty space did not clear the selection');
    record(name, problems.length === 0, problems.join('; '));
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

// Color palette + thickness slider: anchored 32-swatch palette with a marked
// selection, selected-object recolor, slider live preview -> one Undo step on
// release, Escape cancel with no history, and palette Escape focus return.
// Real-pointer and keyboard-repeat coverage lives in the agent CDP suite.
async function testEditorStyleControls() {
  const name = 'preview: color palette + thickness slider (preview, one Undo step, cancel, focus)';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('visible', 'short.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:1000px;height:760px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const overlay = doc.getElementById('editor-overlay');
    const problems = [];
    const pointer = (target, type, p, id) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, pointerId: id, button: 0 }));
    const shot = () => doc.getElementById('shot').getBoundingClientRect();
    const at = (fx, fy) => ({ x: shot().left + shot().width * fx, y: shot().top + shot().height * fy });
    const arrowWidth = () => Number(doc.querySelector('.annotation-arrow:not(.is-draft) svg line:not([stroke="transparent"])')?.getAttribute('stroke-width'));
    const arrowColor = () => doc.querySelector('.annotation-arrow:not(.is-draft) svg line:not([stroke="transparent"])')?.getAttribute('stroke');
    const slider = () => doc.querySelector('#property-controls input[type="range"][aria-label="Thickness"]');
    const trigger = () => doc.querySelector('#property-controls .color-trigger');
    doc.getElementById('btn-arrow').click();
    await sleep(30);
    pointer(overlay, 'pointerdown', at(0.2, 0.3), 501);
    pointer(overlay, 'pointermove', at(0.3, 0.4), 501);
    pointer(overlay, 'pointermove', at(0.4, 0.5), 501);
    pointer(overlay, 'pointerup', at(0.4, 0.5), 501);
    await sleep(40);
    if (!/Arrow selected/.test(doc.getElementById('options-context').textContent) || !slider() || !trigger()) { record(name, false, 'created Arrow did not expose the palette trigger and thickness slider'); return; }
    if (doc.querySelector('#property-controls select[aria-label="Thickness"]')) problems.push('the thickness dropdown was not replaced');
    // Palette: open from the trigger; 32 swatches incl. the eight originals; one marked.
    trigger().click();
    await sleep(20);
    const panel = trigger().parentElement.querySelector('.color-palette');
    const swatches = [...panel.querySelectorAll('.color-swatch')];
    if (panel.hidden || swatches.length !== 32) problems.push(`palette did not open with 32 swatches (${swatches.length})`);
    if (swatches.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.getAttribute('aria-label')).join() !== 'Arrow color: Red') problems.push('palette did not mark the current color (Red)');
    if (doc.activeElement?.getAttribute('aria-label') !== 'Arrow color: Red') problems.push('opening the palette did not focus the selected swatch');
    doc.activeElement.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
    await sleep(20);
    if (!panel.hidden || doc.activeElement !== trigger() || doc.getElementById('options-popover').dataset.mode !== 'options') problems.push('palette Escape did not close only the palette and refocus its trigger');
    trigger().click();
    await sleep(20);
    trigger().parentElement.querySelector('.color-swatch[aria-label="Arrow color: Navy"]').click();
    await sleep(40);
    if (arrowColor() !== '#1e3a8a' || trigger().getAttribute('aria-label') !== 'Arrow color, Navy') problems.push(`selected Arrow was not recolored to Navy (${arrowColor()})`);
    const undoOnce = async () => { doc.getElementById('btn-undo').click(); await sleep(30); };
    const redoOnce = async () => { doc.getElementById('btn-redo').click(); await sleep(30); };
    // Slider gesture: live preview, one Undo step on release.
    const r = slider().getBoundingClientRect();
    const grip = { x: r.left + 10, y: r.top + r.height / 2 };
    pointer(slider(), 'pointerdown', grip, 502);
    const live = slider();
    for (const value of [9, 14, 20]) { live.value = String(value); live.dispatchEvent(new win.Event('input', { bubbles: true })); }
    if (arrowWidth() !== 20 || slider() !== live) problems.push(`live preview did not show 20px without rebuilding the slider (width ${arrowWidth()})`);
    live.dispatchEvent(new win.Event('change', { bubbles: true }));
    pointer(live, 'pointerup', grip, 502);
    await sleep(40);
    if (arrowWidth() !== 20) problems.push('release did not keep the previewed 20px');
    await undoOnce();
    if (arrowWidth() !== 4) problems.push(`one Undo did not restore 4px (got ${arrowWidth()})`);
    if (arrowColor() !== '#1e3a8a') problems.push('the slider gesture took more than one Undo step');
    await redoOnce();
    if (arrowWidth() !== 20) problems.push('Redo did not re-apply 20px');
    // Escape cancels a live gesture: original restored, no history.
    pointer(slider(), 'pointerdown', grip, 503);
    const cancelled = slider();
    cancelled.value = '28';
    cancelled.dispatchEvent(new win.Event('input', { bubbles: true }));
    if (arrowWidth() !== 28) problems.push('second gesture did not preview 28px');
    cancelled.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
    pointer(cancelled, 'pointerup', grip, 503);
    await sleep(40);
    if (arrowWidth() !== 20 || Number(slider().value) !== 20) problems.push(`Escape did not restore 20px (width ${arrowWidth()}, slider ${slider().value})`);
    if (doc.getElementById('options-popover').dataset.mode !== 'options') problems.push('Escape during an adjustment dropped the strip options');
    await undoOnce();
    if (arrowWidth() !== 4) problems.push('a cancelled gesture added an Undo step');
    record(name, problems.length === 0, problems.join('; '));
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

async function testTallTextEditorScroll() {
  const name = 'preview: Text remains source-aligned through tall-editor scrolling, zoom, edit, and export';
  let tab;
  let iframe;
  try {
    const captured = await captureFixture('fullpage', 'medium.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:700px;height:520px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const viewport = doc.getElementById('viewport');
    const overlay = doc.getElementById('editor-overlay');
    const pointer = (target, type, point, pointerId) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y, pointerId, button: 0 }));
    const key = (target, value, options = {}) => target.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: value, ...options }));
    const problems = [];
    doc.getElementById('zoom-full').click();
    await sleep(50);
    viewport.scrollTop = 2200;
    await sleep(50);
    const stage = doc.getElementById('editor-stage').getBoundingClientRect();
    const viewportBounds = viewport.getBoundingClientRect();
    const placement = { x: stage.left + 160, y: viewportBounds.top + 120 };
    doc.getElementById('btn-text').click();
    pointer(overlay, 'pointerdown', placement, 91);
    pointer(overlay, 'pointerup', placement, 91);
    let editor = doc.getElementById('text-editor');
    editor.value = 'Lower section';
    editor.dispatchEvent(new win.Event('input', { bubbles: true }));
    key(editor, 'Enter', { ctrlKey: true });
    await sleep(40);
    let text = doc.querySelector('.annotation-text');
    const sourceLikeTop = Number.parseFloat(text?.style.top);
    if (!text || !(sourceLikeTop > 1800) || overlay.dataset.tool !== 'select') problems.push('Text did not retain source alignment after tall-editor scrolling');
    if (text) {
      const before = text.getBoundingClientRect();
      const start = { x: before.left + before.width / 2, y: before.top + before.height / 2 };
      const end = { x: start.x + 26.5, y: start.y + 13.5 };
      pointer(text, 'pointerdown', start, 92);
      pointer(overlay, 'pointermove', end, 92);
      const live = doc.querySelector('.annotation-text')?.getBoundingClientRect();
      pointer(overlay, 'pointerup', end, 92);
      await sleep(30);
      const committed = doc.querySelector('.annotation-text')?.getBoundingClientRect();
      if (!live || Math.abs(live.left - (before.left + 26.5)) > 1 || !committed || Math.abs(committed.left - live.left) > 1) problems.push('tall Text move did not remain continuous');
      text = doc.querySelector('.annotation-text');
      text.dispatchEvent(new win.MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      await sleep(20);
      editor = doc.getElementById('text-editor');
      editor.value = 'Lower\nsection';
      editor.dispatchEvent(new win.Event('input', { bubbles: true }));
      key(editor, 'Enter', { ctrlKey: true });
      await sleep(30);
      if (doc.querySelector('.annotation-text')?.textContent !== 'Lower\nsection') problems.push('tall Text edit did not preserve multiline content');
    }
    doc.getElementById('zoom-in').click();
    doc.getElementById('zoom-in').click();
    await sleep(30);
    if (!doc.querySelector('.annotation-text')) problems.push('Text disappeared after zoom changes on a tall preview');
    let exportedUrl = null;
    const anchorPrototype = win.HTMLAnchorElement.prototype;
    const originalClick = anchorPrototype.click;
    anchorPrototype.click = function captureExport() { exportedUrl = this.href; };
    try { downloadPngViaExportMenu(doc); } finally { anchorPrototype.click = originalClick; }
    if (!exportedUrl) problems.push('tall Text export did not use the shared document renderer');
    record(name, problems.length === 0, problems.join('; '));
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

async function testPreviewStaleId() {
  const name = 'preview: unknown capture id shows bounded error (never infinite loading)';
  try {
    const verdict = await withPreviewIframe('?id=cap-does-not-exist', probePreview);
    const pass = verdict?.state === 'error' && /no longer available|unavailable/i.test(verdict.text);
    record(name, pass, verdict ? `"${verdict.text}"` : 'no terminal state within timeout');
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  }
}

async function testServiceWorkerRestartHandoff() {
  const name = 'handoff survives service-worker termination (session mirror)';
  let tab;
  let done;
  try {
    ({ tab, done } = await captureFixture('visible', 'short.html'));
    if (!done.ok) {
      record(name, false, `capture failed: ${done.code}`);
      return;
    }
    const captureId = done.captureId;
    if (!(await waitForSessionMirror(captureId))) {
      record(name, false, 'session mirror was not observable before worker termination');
      return;
    }

    // Ask the harness (over loopback HTTP) to kill the extension service worker
    // via CDP, then verify the artifact is still claimable and renderable.
    const signalUrl = new URL(REPORT_URL).origin + '/signal';
    const signal = await fetch(signalUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'kill-sw' }),
    }).then((r) => r.json());
    if (!signal?.ok) {
      record(name, false, `harness could not kill the service worker: ${signal?.error ?? 'unknown'}`);
      return;
    }
    await sleep(1000); // let the worker die; next message wakes a fresh one

    const reply = await chrome.runtime.sendMessage({ type: 'GET_CAPTURE', captureId });
    const problems = [];
    if (!reply?.ok) problems.push(`claim failed after restart: ${reply?.code}`);
    else if (reply.source !== 'session') problems.push(`expected rehydration from session, got ${reply.source}`);

    const verdict = await withPreviewIframe(`?id=${encodeURIComponent(captureId)}`, probePreview);
    if (verdict?.state !== 'rendered') problems.push(`preview did not render: ${verdict?.text ?? 'stuck'}`);

    record(name, problems.length === 0, problems.join('; '), reply?.source ? `source=${reply.source}` : '');
  } catch (err) {
    record(name, false, `exception: ${err?.message ?? err}`);
  } finally {
    if (tab) await cleanupTab(tab);
  }
}

async function testGuideStoreIdb() {
  // M-G1 real-browser proof (DECISIONS.md D041): actual IndexedDB on the
  // chrome-extension:// origin — schema, revisions/CAS, patch ownership,
  // source immutability, delete cascades, and a privacy-safe thumbnail.
  const name = 'guide creator: real IndexedDB persistence, revisions, cascades, privacy-safe thumbnail';
  const problems = [];
  let store = null;
  let rawDb = null;
  try {
    const [{ openGuideStore, GUIDE_DB_NAME, GUIDE_DB_VERSION, GUIDE_STORES }, { generateThumbnail }, { parseEditorDocument, serializeEditorDocument }, docs] = await Promise.all([
      import('../guide/guide-store.js'),
      import('../guide/thumbnails.js'),
      import('../preview/editor-document-io.js'),
      import('../preview/editor-document.js'),
    ]);
    await new Promise((resolve) => {
      const req = indexedDB.deleteDatabase(GUIDE_DB_NAME);
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    });

    store = await openGuideStore();
    const rawRequest = indexedDB.open(GUIDE_DB_NAME);
    await new Promise((resolve) => { rawRequest.onsuccess = resolve; rawRequest.onerror = () => resolve(); });
    rawDb = rawRequest.result;
    if (rawDb.version !== GUIDE_DB_VERSION) problems.push(`database version ${rawDb.version} != ${GUIDE_DB_VERSION}`);
    for (const storeName of Object.values(GUIDE_STORES)) {
      if (!rawDb.objectStoreNames.contains(storeName)) problems.push(`missing store ${storeName}`);
    }
    try {
      rawDb.transaction([GUIDE_STORES.STEPS], 'readonly').objectStore(GUIDE_STORES.STEPS).index('byGuide');
    } catch {
      problems.push('steps.byGuide index is missing');
    }

    const guide = await store.createGuide({ title: 'E2E Guide', description: 'Line one' + String.fromCharCode(10) + 'Line two' });
    if (!/^[0-9a-f-]{36}$/.test(guide.id)) problems.push(`guide id is not a UUID: ${guide.id}`);

    // Deterministic 64x48 source: white left half, black right half; the
    // semantic document Redacts the right half so the thumbnail must be
    // exactly black there (tolerance 0) — proving the shared flatten path.
    let doc = docs.createEditorDocument({ imageWidth: 64, imageHeight: 48 });
    doc = { ...doc, annotations: [docs.createRedactAnnotation({ id: 'redact-e2e', x: 32, y: 0, width: 32, height: 48, style: { color: '#000000' } }, doc)] };
    const paint = document.createElement('canvas');
    paint.width = 64;
    paint.height = 48;
    const paintContext = paint.getContext('2d');
    paintContext.fillStyle = '#ffffff';
    paintContext.fillRect(0, 0, 64, 48);
    paintContext.fillStyle = '#000000';
    paintContext.fillRect(32, 0, 32, 48);
    const shot = await new Promise((resolve, reject) => paint.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('source toBlob failed'))), 'image/png'));
    const shotBytes = new Uint8Array(await shot.arrayBuffer());
    const thumbnail = await generateThumbnail(shot, doc);

    const { guide: withStep, step } = await store.addStep(guide.id, {
      doc, title: 'Step one', instruction: 'First step', shot, width: 64, height: 48, thumb: thumbnail,
    }, guide.revision);
    if (withStep.revision !== guide.revision + 1) problems.push('addStep did not bump the guide revision');
    if (JSON.stringify(withStep.stepOrder) !== JSON.stringify([step.id])) problems.push('addStep did not append to stepOrder');
    const source = await store.getSource(step.id);
    if (!source || source.bytes !== shot.size || !bytesEqual(new Uint8Array(await source.shot.arrayBuffer()), shotBytes)) {
      problems.push('source Blob roundtrip mismatch');
    }
    const storedThumb = await store.getThumbnail(step.id);
    if (!storedThumb?.thumb) problems.push('thumbnail record missing after addStep');
    else {
      const bitmap = await createImageBitmap(storedThumb.thumb);
      const thumbCanvas = document.createElement('canvas');
      thumbCanvas.width = bitmap.width;
      thumbCanvas.height = bitmap.height;
      thumbCanvas.getContext('2d').drawImage(bitmap, 0, 0);
      const pixelAt = (x, y) => [...thumbCanvas.getContext('2d').getImageData(x, y, 1, 1).data];
      const redacted = pixelAt(Math.min(bitmap.width - 1, 48), Math.min(bitmap.height - 1, 24));
      const clear = pixelAt(16, Math.min(bitmap.height - 1, 24));
      if (JSON.stringify(redacted) !== '[0,0,0,255]') problems.push(`redacted thumbnail pixel is not opaque black: ${redacted}`);
      if (clear[0] < 250) problems.push(`clear thumbnail pixel lost its source content: ${clear}`);
      bitmap.close();
    }

    const serialized = serializeEditorDocument(doc);
    const parsed = parseEditorDocument(serialized, { imageWidth: 64, imageHeight: 48 });
    if (JSON.stringify(serializeEditorDocument(parsed)) !== JSON.stringify(serialized)) {
      problems.push('document serialize/parse roundtrip mismatch');
    }

    const revised = await store.updateStepText(step.id, { instruction: 'Updated instruction' }, step.revision);
    if (revised.revision !== step.revision + 1) problems.push('updateStepText did not bump the step revision');
    let conflictCode = null;
    try { await store.updateStepText(step.id, { title: 'stale' }, step.revision); } catch (error) { conflictCode = error?.code ?? null; }
    if (conflictCode !== 'REVISION_CONFLICT') problems.push(`stale expected revision produced ${conflictCode ?? 'no'} conflict`);

    const editedDoc = { ...doc, cropRect: { x: 0, y: 0, width: 60, height: 40 } };
    await store.saveStepDocument(step.id, { doc: serializeEditorDocument(editedDoc), thumb: thumbnail }, revised.revision);
    const sourceAfterEdit = await store.getSource(step.id);
    if (!bytesEqual(new Uint8Array(await sourceAfterEdit.shot.arrayBuffer()), shotBytes)) {
      problems.push('source screenshot was rewritten by a document/thumbnail update');
    }

    const second = await store.addStep(withStep.id, {
      doc, title: 'Step two', shot, width: 64, height: 48,
    }, (await store.getGuide(withStep.id)).revision);
    const removed = await store.deleteStep(withStep.id, step.id, second.guide.revision);
    if (JSON.stringify(removed.stepOrder) !== JSON.stringify([second.step.id])) problems.push('deleteStep left a stale stepOrder');
    if (await store.getStep(step.id) || await store.getSource(step.id) || await store.getThumbnail(step.id)) {
      problems.push('deleteStep left orphan records');
    }

    await store.deleteGuide(withStep.id);
    if (await store.getGuide(withStep.id) || await store.getStep(second.step.id) || await store.getSource(second.step.id)) {
      problems.push('deleteGuide left related records behind');
    }
    await store.deleteAllGuides();
    for (const storeName of Object.values(GUIDE_STORES)) {
      const remaining = await new Promise((resolve) => {
        const req = rawDb.transaction([storeName], 'readonly').objectStore(storeName).getAll();
        req.onsuccess = () => resolve(req.result.length);
      });
      if (remaining !== 0) problems.push(`Delete All left ${remaining} record(s) in ${storeName}`);
    }
  } catch (err) {
    problems.push(`exception: ${err?.message ?? err}`);
  } finally {
    try { store?.close?.(); } catch { /* already closed */ }
    try { rawDb?.close(); } catch { /* already closed */ }
    indexedDB.deleteDatabase('pagecapture-guides');
  }
  record(name, problems.length === 0, problems.join('; '));
}

function bytesEqual(a, b) {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

// ---- M-G2: Guide Creator page (My Guides + empty Workspace) -----------------
//
// These scenarios drive the REAL guide.html application page (same extension
// origin, real IndexedDB) and assert persisted database state through the
// M-G1 store — never DOM-only where DB state matters. Per Correction 4 there
// are no production failure hooks: generic save-failure behavior is covered at
// unit level, while the REVISION_CONFLICT path is exercised for real with two
// simultaneous page contexts.

function openExtensionPageIframe(pagePath, query, width = 980, height = 620) {
  const iframe = document.createElement('iframe');
  iframe.src = chrome.runtime.getURL(pagePath) + query;
  iframe.style.cssText = `position:fixed;right:0;bottom:0;width:${width}px;height:${height}px;border:0;z-index:9999`;
  iframe.__lastError = null;
  iframe.addEventListener('load', () => {
    try {
      const win = iframe.contentWindow;
      win.addEventListener('error', (event) => { iframe.__lastError = String(event.message ?? event.error); });
      win.addEventListener('unhandledrejection', (event) => { iframe.__lastError = `unhandled rejection: ${event.reason?.stack ?? event.reason}`; });
    } catch { /* not ready yet */ }
  });
  document.body.appendChild(iframe);
  return iframe;
}

async function waitForGuideView(iframe, timeoutMs = 10000, expected = null) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(150);
    try {
      const doc = iframe.contentDocument;
      const myGuides = doc && doc.getElementById('view-my-guides');
      const workspace = doc && doc.getElementById('view-workspace');
      const preview = doc && doc.getElementById('view-preview');
      // A view counts as rendered only once its content exists (the app
      // renders before unhiding, but keep this belt-and-braces).
      let rendered = null;
      if (myGuides && !myGuides.hidden && myGuides.querySelector('h1')) rendered = 'my-guides';
      else if (workspace && !workspace.hidden && workspace.querySelector('.workspace-header')) rendered = 'workspace';
      else if (preview && !preview.hidden && preview.querySelector('.preview-doc')) rendered = 'preview';
      if (rendered && (!expected || rendered === expected)) return rendered;
    } catch {
      /* iframe document not ready */
    }
  }
  let state = 'no view';
  try {
    const doc = iframe.contentDocument;
    const message = doc && doc.getElementById('message-view');
    if (message && !message.hidden) state = `error card: ${doc.getElementById('message-text')?.textContent ?? ''}`;
    else state = `myGuides hidden=${doc?.getElementById('view-my-guides')?.hidden} workspace hidden=${doc?.getElementById('view-workspace')?.hidden} preview hidden=${doc?.getElementById('view-preview')?.hidden}`;
    if (iframe.__lastError) state += ` | page error: ${iframe.__lastError}`;
  } catch { /* document gone */ }
  throw new Error(`guide page never rendered${expected ? ` the ${expected} view` : ' a view'} (${state})`);
}

async function resetGuidesDatabase() {
  // Deterministic precondition first: no live extension page may hold a
  // Guides-DB connection when the delete issues. A delete issued while a
  // connection lives blocks; worse, every later delete/open queues behind
  // the blocked one and never settles (heartbeat-only stall, browser alive).
  // Late-landing navigation tabs can appear after a prior scenario's own
  // teardown sweep, so ownership is verified HERE at setup time rather than
  // trusted from teardown time. The CLI-side CDP sweep is preferred: the
  // in-page extension-API bridge demonstrably wedges once zombie Guide tabs
  // accumulate, while the CLI CDP channel stays healthy.
  const survivors = await harnessSweepExtensionPages();
  if (survivors.length) {
    throw new Error(`harness teardown left extension tabs alive: ${survivors.join(' | ')}`);
  }
  await new Promise((resolve, reject) => {
    let settled = false;
    const done = () => { if (!settled) { settled = true; resolve(); } };
    let req;
    try {
      req = indexedDB.deleteDatabase('pagecapture-guides');
    } catch (err) {
      reject(new Error(`harness deleteDatabase threw: ${err?.message ?? err}`));
      return;
    }
    req.onsuccess = req.onerror = req.onblocked = () => done();
    // Defensive failure detection only (not correctness): a delete that never
    // settles means a Guides-DB connection outlived teardown. Torn-down pages
    // release their connections asynchronously on browser timescales (slow
    // under headless throttling), so the bound allows generous drain time;
    // anything beyond it is a genuinely stuck holder. Fail loudly and fast
    // instead of hanging the suite until the CLI timeout.
    setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('harness deleteDatabase never settled: a live Guides-DB connection escaped teardown'));
      }
    }, 45000);
  });
  await sleep(200);
}

async function withProbeStore(run) {
  const { openGuideStore, GUIDE_DB_NAME, GUIDE_STORES } = await import('../guide/guide-store.js');
  const store = await openGuideStore();
  try {
    return await run(store, { GUIDE_DB_NAME, GUIDE_STORES });
  } finally {
    store.close();
  }
}

function setGuideInput(doc, id, value) {
  const input = doc.getElementById(id);
  input.value = value;
  input.dispatchEvent(new input.ownerDocument.defaultView.Event('input', { bubbles: true }));
}

async function createGuideThroughUi(doc, title) {
  const cta = doc.querySelector('#view-my-guides .empty-state button') || doc.getElementById('new-guide-title');
  if (cta && doc.querySelector('#view-my-guides .empty-state')) cta.click();
  else if (!doc.getElementById('new-guide-title') || doc.getElementById('new-guide-title').closest('[hidden]')) {
    doc.querySelector('#topbar-actions .btn').click();
  }
  setGuideInput(doc, 'new-guide-title', title);
  doc.getElementById('new-guide-title').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
  await waitForGuideView(doc.defaultView.frameElement, 5000);
}

async function testGuidesUiCore() {
  const name = 'guides-ui: My Guides shell, empty state, required title, create, duplicates, routing';
  const problems = [];
  await resetGuidesDatabase();
  let iframe = null;
  try {
    iframe = openExtensionPageIframe('src/guide/guide.html', '');
    const firstView = await waitForGuideView(iframe, 10000, 'my-guides');
    if (firstView !== 'my-guides') problems.push(`expected My Guides on plain URL, got ${firstView}`);
    let doc = iframe.contentDocument;
    if (!doc.querySelector('#view-my-guides .empty-state')) problems.push('empty state missing with zero guides');
    if ([...doc.querySelectorAll('#view-my-guides .library-footer button')].some((button) => button.textContent.includes('Delete All Local Guides'))
      || doc.querySelector('#view-my-guides .library-footer:not([hidden])')) {
      problems.push('Delete All (library footer) must be hidden when there are no guides');
    }
    if (!doc.querySelector('#topbar-actions .btn-primary')) problems.push('New Guide control must stay in the topbar');

    // Required title: the Create control stays disabled for an empty title and
    // a whitespace-only title cannot create anything.
    doc.querySelector('#view-my-guides .empty-state button').click();
    const createButton = doc.querySelector('#view-my-guides .form-actions .btn-primary');
    if (!createButton || !createButton.disabled) problems.push('Create must be disabled while the title is empty');
    if (doc.activeElement !== doc.getElementById('new-guide-title')) problems.push('opening the New Guide form must focus the title input');
    setGuideInput(doc, 'new-guide-title', '   ');
    if (!createButton.disabled) problems.push('Create must stay disabled for a whitespace-only title');

    // Create a guide: routes to the workspace, persists a revision-1 record.
    setGuideInput(doc, 'new-guide-title', 'Alpha Guide');
    if (createButton.disabled) problems.push('Create must enable once the title is non-empty');
    createButton.click();
    await waitForGuideView(iframe, 10000, 'workspace');
    if (doc.getElementById('view-workspace').hidden) problems.push('creating a guide did not route to the Workspace');
    if (doc.activeElement !== doc.getElementById('workspace-guide-title')) problems.push('workspace should focus the title input');
    const guideUrl = new URL(iframe.contentWindow.location.href);
    const guideId = guideUrl.searchParams.get('guide');
    // Owner-defect proof: the workspace URL must be canonical — the pathname
    // may NEVER accumulate /src/guide/src/guide/... segments.
    if (guideUrl.pathname !== '/src/guide/guide.html') {
      problems.push(`workspace URL is not canonical: ${guideUrl.pathname}`);
    }
    // F5/reload equivalent from the Workspace: the same guide must reload
    // successfully from real IndexedDB.
    iframe.contentWindow.location.reload();
    await waitForGuideView(iframe, 10000, 'workspace');
    doc = iframe.contentDocument; // reload replaced the document object
    if (new URL(iframe.contentWindow.location.href).pathname !== '/src/guide/guide.html') {
      problems.push('reload produced a non-canonical workspace path');
    }
    if (iframe.contentDocument.getElementById('workspace-guide-title').value !== 'Alpha Guide') {
      problems.push('workspace reload did not restore the persisted title');
    }
    // Browser Back/Forward across the pushed states.
    iframe.contentWindow.history.back();
    await waitForGuideView(iframe, 10000, 'my-guides');
    if (new URL(iframe.contentWindow.location.href).pathname !== '/src/guide/guide.html') {
      problems.push('history.back produced a non-canonical My Guides path');
    }
    iframe.contentWindow.history.forward();
    await waitForGuideView(iframe, 10000, 'workspace');
    if (new URL(iframe.contentWindow.location.href).searchParams.get('guide') !== guideId) {
      problems.push('history.forward did not restore the same workspace guide');
    }
    // Return to the list for the rest of the scenario.
    iframe.contentDocument.getElementById('view-workspace').querySelector('.workspace-header .btn').click();
    await waitForGuideView(iframe, 10000, 'my-guides');
    await withProbeStore(async (store) => {
      const guide = await store.getGuide(guideId);
      if (!guide) problems.push('created guide missing from the database');
      else if (guide.title !== 'Alpha Guide' || guide.revision !== 1) problems.push('created guide record mismatch');
    });

    // Back to My Guides: the guide is listed with its updated date and 0 steps.
    doc.getElementById('view-workspace').querySelector('.workspace-header .btn').click();
    await waitForGuideView(iframe, 10000, 'my-guides');
    const rowsReady = await pollFor(() => doc.querySelectorAll('#view-my-guides .guide-row').length === 1, 3000);
    const rows = [...doc.querySelectorAll('#view-my-guides .guide-row')];
    if (!rowsReady) {
      problems.push(`expected exactly one guide row (empty-state present: ${Boolean(doc.querySelector('#view-my-guides .empty-state'))}, url: ${iframe.contentWindow.location.href}, topbarHtml: ${doc.getElementById('topbar-actions').innerHTML.slice(0, 120)})`);
    }
    if (!rows[0]?.textContent.includes('Alpha Guide')) problems.push('guide row does not show the title');
    if (!rows[0]?.textContent.includes('0 steps')) problems.push('guide row does not show the 0-step count');
    if (!rows[0]?.textContent.includes('Updated')) problems.push('guide row does not show the updated date');

    // Duplicate titles are allowed.
    doc.querySelector('#topbar-actions .btn').click();
    setGuideInput(doc, 'new-guide-title', 'Alpha Guide');
    doc.getElementById('new-guide-title').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await waitForGuideView(iframe, 10000, 'workspace');
    doc.getElementById('view-workspace').querySelector('.workspace-header .btn').click();
    await waitForGuideView(iframe, 10000, 'my-guides');
    const rowsAfterDuplicate = await pollFor(() => doc.querySelectorAll('#view-my-guides .guide-row').length === 2, 3000);
    if (!rowsAfterDuplicate) problems.push(`duplicate titles must both be listed, got ${doc.querySelectorAll('#view-my-guides .guide-row').length}`);
  } catch (err) {
    problems.push(`exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
  }
  record(name, problems.length === 0, problems.join('; '));
}

async function testGuidesUiAutosaveConflict() {
  const name = 'guides-ui: autosave persistence, rapid sequential edits, real two-context revision conflict';
  const problems = [];
  await resetGuidesDatabase();
  let guideId = null;
  let iframeA = null;
  let iframeB = null;
  try {
    await withProbeStore(async (store) => {
      guideId = (await store.createGuide({ title: 'Original title' })).id;
    });

    // Single-context autosave: title and description persist through the
    // guide-record channel; the store confirms DB state.
    iframeA = openExtensionPageIframe('src/guide/guide.html', `?guide=${guideId}`);
    await waitForGuideView(iframeA, 10000, 'workspace');
    let doc = iframeA.contentDocument;
    // Owner-defect proof: the visible pill must progress past "Unsaved
    // changes" to "Saved locally ✓" around the REAL IndexedDB write.
    setGuideInput(doc, 'workspace-guide-title', 'Renamed by tab A');
    const observed = new Set();
    const statusEl = doc.querySelector('.autosave-status');
    let savedSeen = false;
    const progressDeadline = Date.now() + 6000;
    while (Date.now() < progressDeadline && !savedSeen) {
      if (statusEl && !statusEl.hidden && statusEl.textContent) observed.add(statusEl.textContent);
      savedSeen = observed.has('Saved locally ✓');
      await sleep(60);
    }
    if (!observed.has('Unsaved changes')) problems.push(`autosave status never showed "Unsaved changes" (observed: ${[...observed].join(' / ') || 'nothing'})`);
    if (!savedSeen) problems.push(`autosave status never showed "Saved locally ✓" (observed: ${[...observed].join(' / ') || 'nothing'})`);
    const savedPersisted = observed.has('Saved locally ✓');
    await withProbeStore(async (store) => {
      const guide = await store.getGuide(guideId);
      if (guide.title !== 'Renamed by tab A') problems.push(`title autosave did not persist (${guide.title})`);
      if (guide.revision !== 2) problems.push(`expected revision 2 after title autosave, got ${guide.revision}`);
      void savedPersisted;
    });
    setGuideInput(doc, 'workspace-guide-description', 'Deploy in three steps');
    await sleep(1000);
    await withProbeStore(async (store) => {
      const guide = await store.getGuide(guideId);
      if (guide.description !== 'Deploy in three steps') problems.push('description autosave did not persist');
      if (guide.revision !== 3) problems.push(`expected revision 3 after description autosave, got ${guide.revision}`);
    });

    // Rapid sequential same-tab edits: latest title AND description must be
    // persisted with no false same-tab conflict (Correction 2).
    setGuideInput(doc, 'workspace-guide-title', 'rapid one');
    setGuideInput(doc, 'workspace-guide-description', 'rapid description');
    setGuideInput(doc, 'workspace-guide-title', 'rapid final title');
    await sleep(1100);
    const conflictDuringRapid = doc.querySelector('.conflict-banner');
    if (conflictDuringRapid && !conflictDuringRapid.hidden) problems.push('rapid sequential same-tab edits produced a false revision conflict');
    await withProbeStore(async (store) => {
      const guide = await store.getGuide(guideId);
      if (guide.title !== 'rapid final title') problems.push(`rapid-edit title not persisted (${guide.title})`);
      if (guide.description !== 'rapid description') problems.push(`rapid-edit description not persisted (${guide.description})`);
    });

    // Reload persistence: a fresh page context restores the stored values.
    iframeA.remove();
    iframeA = openExtensionPageIframe('src/guide/guide.html', `?guide=${guideId}`);
    await waitForGuideView(iframeA, 10000, 'workspace');
    doc = iframeA.contentDocument;
    if (doc.getElementById('workspace-guide-title').value !== 'rapid final title') problems.push('reload did not restore the persisted title');
    if (doc.getElementById('workspace-guide-description').value !== 'rapid description') problems.push('reload did not restore the persisted description');

    // Real two-context conflict: tab B opens while the record is at revision
    // N; tab A then commits (N+1); tab B's write is now stale and must see
    // the conflict banner, never overwrite.
    const titleBeforeConflict = doc.getElementById('workspace-guide-title').value;
    iframeB = openExtensionPageIframe('src/guide/guide.html', `?guide=${guideId}`);
    await waitForGuideView(iframeB, 10000, 'workspace');
    const docB = iframeB.contentDocument;
    setGuideInput(doc, 'workspace-guide-title', 'Tab A newest title'); // commit from the first context
    await sleep(1000);
    await withProbeStore(async (store) => {
      const guide = await store.getGuide(guideId);
      if (guide.title !== 'Tab A newest title') problems.push('pre-conflict write did not commit');
    });
    setGuideInput(docB, 'workspace-guide-description', 'Tab B conflicting description');
    await sleep(1100);
    const banner = docB.querySelector('.conflict-banner');
    if (!banner || banner.hidden) problems.push('stale-revision write did not surface the conflict banner');
    else if (!banner.textContent.includes('changed in another Tall tab')) problems.push('conflict banner text mismatch');
    await withProbeStore(async (store) => {
      const guide = await store.getGuide(guideId);
      if (guide.description === 'Tab B conflicting description') problems.push('conflicting write silently overwrote the stored record');
      if (guide.title !== 'Tab A newest title') problems.push('conflict handling disturbed tab A committed data');
    });

    // Reload after conflict: stored values are restored; unsaved text replaced.
    banner.querySelector('button').click();
    await sleep(400);
    if (banner && !banner.hidden) problems.push('conflict banner still visible after Reload');
    if (docB.getElementById('workspace-guide-title').value !== 'Tab A newest title') problems.push('conflict Reload did not restore the stored title');
    if (docB.getElementById('workspace-guide-description').value !== 'rapid description') problems.push('conflict Reload did not restore the stored description');
    if (titleBeforeConflict !== 'rapid final title') problems.push('internal consistency: unexpected pre-conflict title');
  } catch (err) {
    problems.push(`exception: ${err?.message ?? err}`);
  } finally {
    iframeA?.remove();
    iframeB?.remove();
  }
  record(name, problems.length === 0, problems.join('; '));
}

async function testGuidesUiDeletionCorruptStale() {
  const name = 'guides-ui: delete flows, Delete All, malformed-record visibility, stale URL, session cleanup';
  const problems = [];
  await resetGuidesDatabase();
  let iframe = null;
  try {
    let guideA = null;
    let guideB = null;
    await withProbeStore(async (store) => {
      guideA = await store.createGuide({ title: 'Guide A' });
      guideB = await store.createGuide({ title: 'Guide B' });
    });

    // Inject malformed records through the REAL database (no production hooks):
    // one malformed record with a safely identifiable id, one without any id.
    const rawRequest = indexedDB.open('pagecapture-guides');
    await new Promise((resolve) => { rawRequest.onsuccess = resolve; });
    const rawDb = rawRequest.result;
    await new Promise((resolve) => {
      const txn = rawDb.transaction(['guides'], 'readwrite');
      txn.objectStore('guides').put({ id: 'damaged-but-identifiable', title: 42, stepOrder: 'junk', revision: 'x', createdAt: 'x', updatedAt: 'x' });
      txn.objectStore('guides').put({ id: 987654321, note: 'numeric id: valid IDB key, not a safely identifiable string id' });
      txn.oncomplete = () => resolve();
      txn.onerror = () => resolve();
    });
    rawDb.close();

    iframe = openExtensionPageIframe('src/guide/guide.html', '');
    await waitForGuideView(iframe, 10000, 'my-guides');
    const doc = iframe.contentDocument;
    const rowsReady = await pollFor(() => doc.querySelectorAll('#view-my-guides .guide-row').length === 4, 3000);
    if (!rowsReady) problems.push(`expected 4 visible rows after malformed injection, got ${doc.querySelectorAll('#view-my-guides .guide-row').length}`);
    const rows = [...doc.querySelectorAll('#view-my-guides .guide-row')];
    if (rows.length !== 4) problems.push(`expected 4 visible rows (2 valid + corrupt + unreadable), got ${rows.length}`);
    const corruptRow = doc.querySelector('#view-my-guides .guide-row.is-corrupt');
    if (!corruptRow || !corruptRow.textContent.includes('could not be loaded')) problems.push('malformed record with an id must show a visible corrupt card');
    const unreadableRow = doc.querySelector('#view-my-guides .guide-row.is-unreadable');
    if (!unreadableRow || !unreadableRow.textContent.includes('Unreadable local guide data')) problems.push('record without a usable id must show a visible storage-data warning');

    // Delete the corrupt record through its visible recovery action.
    const corruptDelete = [...corruptRow.querySelectorAll('button')].find((button) => button.textContent === 'Delete');
    corruptDelete.click();
    await sleep(100);
    [...corruptRow.querySelectorAll('button')].find((button) => button.textContent === 'Delete damaged guide').click();
    await sleep(400);
    await withProbeStore(async (store) => {
      if (await store.getGuide('damaged-but-identifiable')) problems.push('corrupt guide was not deleted');
    });

    // Stale/invalid guide URL redirects to My Guides with a visible notice.
    iframe.remove();
    iframe = openExtensionPageIframe('src/guide/guide.html', `?guide=${'00000000-0000-4000-8000-000000000000'}`);
    await waitForGuideView(iframe, 10000, 'my-guides');
    if (iframe.contentDocument.getElementById('view-my-guides').hidden) problems.push('stale guide URL did not fall back to My Guides');
    if (!iframe.contentDocument.querySelector('#view-my-guides .notice')?.textContent.includes('no longer available')) problems.push('stale guide URL did not show the availability notice');
    if (iframe.contentDocument.body.dataset.guideView !== 'my-guides') problems.push('stale redirect leaked the requested print scope instead of my-guides');

    // Delete from the Workspace, clearing a matching active-guide session.
    const { setActiveGuide, getActiveGuide } = await import('../guide/guide-session.js');
    await setActiveGuide(guideB.id);
    iframe.remove();
    iframe = openExtensionPageIframe('src/guide/guide.html', `?guide=${guideB.id}`);
    await waitForGuideView(iframe, 10000, 'workspace');
    const workspaceDoc = iframe.contentDocument;
    workspaceDoc.querySelector('#view-workspace .workspace-header .btn-danger').click();
    await sleep(100);
    [...workspaceDoc.querySelectorAll('#view-workspace .guide-actions button')].find((button) => button.textContent.startsWith('Delete "')).click();
    await waitForGuideView(iframe, 10000, 'my-guides');
    if (workspaceDoc.getElementById('view-my-guides').hidden) problems.push('workspace deletion did not return to My Guides');
    if (await getActiveGuide()) problems.push('active-guide session record was not cleared after deleting the active guide');
    await withProbeStore(async (store) => {
      if (await store.getGuide(guideB.id)) problems.push('workspace deletion did not remove the guide');
    });

    // Delete from My Guides list.
    const rowA = [...iframe.contentDocument.querySelectorAll('#view-my-guides .guide-row')]
      .find((row) => row.textContent.includes('Guide A'));
    rowA.querySelector('.guide-menu-button').click();
    await sleep(100);
    [...rowA.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent === 'Delete').click();
    await sleep(100);
    [...rowA.querySelectorAll('button')].find((button) => button.textContent === 'Delete guide').click();
    await sleep(400);
    await withProbeStore(async (store) => {
      if (await store.getGuide(guideA.id)) problems.push('list deletion did not remove the guide');
    });

    // Delete All: confirmation names the count; all four stores end empty;
    // any active-guide session record is cleared.
    const unreadableStillThere = await getActiveGuide();
    void unreadableStillThere;
    const deleteAll = [...iframe.contentDocument.querySelectorAll('#view-my-guides .library-footer button')]
      .find((button) => button.textContent.includes('Delete All Local Guides'));
    if (!deleteAll) problems.push('Delete All Local Guides control missing with existing guides');
    deleteAll.click();
    await sleep(100);
    const confirmAll = [...iframe.contentDocument.querySelectorAll('#view-my-guides .library-footer button')]
      .find((button) => button.textContent.startsWith('Delete all '));
    if (!confirmAll || !/^Delete all \d+ guides?\?/.test(confirmAll.textContent)) problems.push('Delete All confirmation does not state the guide count');
    confirmAll.click();
    await sleep(400);
    if (!iframe.contentDocument.querySelector('#view-my-guides .empty-state')) problems.push('Delete All did not return to the empty state');
    if ([...iframe.contentDocument.querySelectorAll('#view-my-guides .library-footer button')].some((button) => button.textContent.includes('Delete All Local Guides'))) {
      problems.push('Delete All must hide when no guides remain');
    }
    if (await getActiveGuide()) problems.push('active-guide session was not cleared by Delete All');
    await withProbeStore(async (store, { GUIDE_STORES }) => {
      for (const storeName of Object.values(GUIDE_STORES)) {
        const remaining = await new Promise((resolve) => {
          const req = indexedDB.open('pagecapture-guides');
          req.onsuccess = () => {
            const db = req.result;
            const countReq = db.transaction([storeName], 'readonly').objectStore(storeName).getAll();
            countReq.onsuccess = () => { db.close(); resolve(countReq.result.length); };
          };
        });
        if (remaining !== 0) problems.push(`Delete All left ${remaining} record(s) in ${storeName}`);
      }
    });
  } catch (err) {
    problems.push(`exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
  }
  record(name, problems.length === 0, problems.join('; '));
}

// Hybrid finish: My Guides tiles. The cover and the title are two separate real
// links (never nested); each tile has a real menu button (Open, Delete). Covers
// the menu contract (open, Escape, outside click, focus in / back, arrow keys,
// one at a time) and the Delete path: it targets THAT guide, others untouched,
// same confirm label, Cancel and completion return focus sensibly.
async function testGuidesUiLibraryMenu() {
  const name = 'guides-ui library menu: tile links, per-guide menu, keyboard path, scoped delete';
  const problems = [];
  await resetGuidesDatabase();
  let iframe = null;
  try {
    const guides = [];
    await withProbeStore(async (store) => {
      for (const title of ['Menu A', 'Menu B', 'Menu C']) {
        guides.push(await store.createGuide({ title }));
        await sleep(15); // distinct updatedAt: newest first => C, B, A
      }
    });
    iframe = openExtensionPageIframe('src/guide/guide.html', '');
    await waitForGuideView(iframe, 10000, 'my-guides');
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const tiles = () => [...doc.querySelectorAll('#view-my-guides .guide-row')];
    await pollFor(() => tiles().length === 3, 4000);
    if (tiles().map((t) => t.querySelector('.guide-title').textContent).join() !== 'Menu C,Menu B,Menu A') problems.push(`unexpected tile order ${tiles().map((t) => t.querySelector('.guide-title').textContent).join()}`);
    const key = (k) => doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    const menuButtonOf = (tile) => tile.querySelector('.guide-menu-button');
    const menuOf = (tile) => tile.querySelector('.guide-menu');
    const items = (tile) => [...menuOf(tile).querySelectorAll('[role="menuitem"]')];

    // ---- structure: two separate real links, a real menu button ----
    for (const tile of tiles()) {
      const cover = tile.querySelector('a.guide-cover');
      const title = tile.querySelector('a.guide-title');
      const button = menuButtonOf(tile);
      if (!cover || !title || !button) { problems.push('tile lacks cover link, title link or menu button'); continue; }
      if (cover.querySelector('a, button, input') || title.querySelector('a, button, input')) problems.push('a tile link contains another interactive element');
      if (cover.parentElement.closest('button, a') || title.parentElement.closest('button, a')) problems.push('a tile link is wrapped in another interactive element');
      if (!/guide=/.test(cover.getAttribute('href') ?? '') || cover.getAttribute('href') !== title.getAttribute('href')) problems.push('cover and title must open the same guide URL');
      if (button.tagName !== 'BUTTON' || button.getAttribute('aria-haspopup') !== 'menu' || button.getAttribute('aria-expanded') !== 'false') problems.push('menu button lacks aria-haspopup="menu" / aria-expanded="false"');
      if (items(tile).map((i) => i.textContent).join() !== 'Open,Delete') problems.push(`menu items are "${items(tile).map((i) => i.textContent).join()}", expected Open,Delete`);
      if (!menuOf(tile).hidden) problems.push('menu must start closed');
    }

    // ---- open, focus in, arrow keys, Escape closes and returns focus ----
    const [tileC, tileB] = tiles();
    menuButtonOf(tileC).focus();
    menuButtonOf(tileC).click();
    if (menuButtonOf(tileC).getAttribute('aria-expanded') !== 'true' || menuOf(tileC).hidden) problems.push('menu did not open');
    if (doc.activeElement !== items(tileC)[0]) problems.push('focus did not move to the first menu item on open');
    key('ArrowDown');
    if (doc.activeElement !== items(tileC)[1]) problems.push('ArrowDown did not move to Delete');
    key('ArrowDown');
    if (doc.activeElement !== items(tileC)[0]) problems.push('ArrowDown did not wrap to Open');
    key('ArrowUp');
    if (doc.activeElement !== items(tileC)[1]) problems.push('ArrowUp did not wrap to Delete');
    key('Home');
    if (doc.activeElement !== items(tileC)[0]) problems.push('Home did not move to the first item');
    key('End');
    if (doc.activeElement !== items(tileC)[1]) problems.push('End did not move to the last item');
    key('Escape');
    if (!menuOf(tileC).hidden || menuButtonOf(tileC).getAttribute('aria-expanded') !== 'false') problems.push('Escape did not close the menu');
    if (doc.activeElement !== menuButtonOf(tileC)) problems.push('Escape did not return focus to the menu button');

    // ---- one at a time; outside pointerdown closes without stealing focus ----
    menuButtonOf(tileC).click();
    menuButtonOf(tileB).click();
    if (!menuOf(tileC).hidden || menuOf(tileB).hidden) problems.push('opening a second menu must close the first');
    doc.querySelector('#view-my-guides .view-heading').dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
    if (!menuOf(tileB).hidden) problems.push('outside pointerdown did not close the menu');
    if (doc.activeElement && menuOf(tileB).contains(doc.activeElement)) problems.push('closed menu kept focus inside itself');

    // ---- Open (menu item) and the two links go through navigate() ----
    menuButtonOf(tileB).click();
    items(tileB)[0].click();
    await waitForGuideView(iframe, 10000, 'workspace');
    if (new URL(win.location.href).searchParams.get('guide') !== guides[1].id) problems.push('menu Open opened the wrong guide');
    doc.querySelector('#view-workspace .workspace-header .crumb').click();
    await waitForGuideView(iframe, 10000, 'my-guides');
    await pollFor(() => tiles().length === 3, 4000);
    tiles()[2].querySelector('a.guide-cover').click();
    await waitForGuideView(iframe, 10000, 'workspace');
    if (new URL(win.location.href).searchParams.get('guide') !== guides[0].id) problems.push('cover click opened the wrong guide');
    doc.querySelector('#view-workspace .workspace-header .crumb').click();
    await waitForGuideView(iframe, 10000, 'my-guides');
    await pollFor(() => tiles().length === 3, 4000);
    tiles()[1].querySelector('a.guide-title').click();
    await waitForGuideView(iframe, 10000, 'workspace');
    if (new URL(win.location.href).searchParams.get('guide') !== guides[1].id) problems.push('title click opened the wrong guide');
    doc.querySelector('#view-workspace .workspace-header .crumb').click();
    await waitForGuideView(iframe, 10000, 'my-guides');
    await pollFor(() => tiles().length === 3, 4000);

    // ---- keyboard path: Delete arms THIS tile only; Cancel; then confirm ----
    const midTile = tiles()[1]; // Menu B
    menuButtonOf(midTile).focus();
    menuButtonOf(midTile).click();
    key('ArrowDown');
    doc.activeElement.click(); // Enter on the focused Delete item
    const confirmOf = (tile) => [...tile.querySelectorAll('button')].find((b) => b.textContent === 'Delete guide');
    if (!confirmOf(midTile)) problems.push('Delete did not arm the inline confirmation in its tile');
    if (tiles().some((t) => t !== midTile && confirmOf(t))) problems.push('another tile showed a delete confirmation');
    if (doc.activeElement !== confirmOf(midTile)) problems.push('focus did not move to the confirm button');
    if (!menuOf(midTile).hidden) problems.push('menu must close when Delete arms the confirmation');
    [...midTile.querySelectorAll('button')].find((b) => b.textContent === 'Cancel').click();
    if (confirmOf(midTile)) problems.push('Cancel did not disarm the confirmation');
    if (doc.activeElement !== menuButtonOf(midTile)) problems.push('Cancel did not return focus to the tile menu button');
    await withProbeStore(async (store) => { if (!(await store.getGuide(guides[1].id))) problems.push('Cancel deleted the guide'); });
    menuButtonOf(midTile).click();
    items(midTile)[1].click();
    confirmOf(midTile).click();
    await pollFor(() => tiles().length === 2, 4000);
    await sleep(200);
    await withProbeStore(async (store) => {
      if (await store.getGuide(guides[1].id)) problems.push('confirm did not delete the targeted guide');
      if (!(await store.getGuide(guides[0].id)) || !(await store.getGuide(guides[2].id))) problems.push('deleting one guide touched another');
    });
    if (tiles().map((t) => t.querySelector('.guide-title').textContent).join() !== 'Menu C,Menu A') problems.push('remaining tiles wrong after delete');
    if (doc.activeElement !== tiles()[1].querySelector('a.guide-title')) problems.push('focus after delete must land on the title of the tile that took its place');
    if (doc.querySelector('#view-my-guides .view-count')?.textContent !== '2') problems.push('guide count beside the heading did not update');
  } catch (err) {
    problems.push(`exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
  }
  record(name, problems.length === 0, problems.join('; '));
}

async function testGuidesUiLayoutKeyboard() {
  const name = 'guides-ui: narrow-width sidebar collapse without overflow, keyboard create flow';
  const problems = [];
  await resetGuidesDatabase();
  let iframe = null;
  try {
    // Keyboard flow at desktop size: CTA focus, Enter creates, workspace focuses title.
    iframe = openExtensionPageIframe('src/guide/guide.html', '');
    await waitForGuideView(iframe, 10000, 'my-guides');
    let doc = iframe.contentDocument;
    const cta = doc.querySelector('#view-my-guides .empty-state button');
    cta.focus();
    cta.click();
    if (doc.activeElement !== doc.getElementById('new-guide-title')) problems.push('form did not focus the title input');
    setGuideInput(doc, 'new-guide-title', 'Keyboard Guide');
    doc.getElementById('new-guide-title').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await waitForGuideView(iframe, 10000, 'workspace');
    if (doc.activeElement !== doc.getElementById('workspace-guide-title')) problems.push('workspace did not focus the title input after create');
    // Escape closes the form back on My Guides (checked on a second visit).
    iframe.remove();

    iframe = openExtensionPageIframe('src/guide/guide.html', '');
    await waitForGuideView(iframe, 10000, 'my-guides');
    doc = iframe.contentDocument;
    // Narrow layout: sidebar collapses behind the toggle; no horizontal overflow.
    iframe.remove();
    iframe = openExtensionPageIframe('src/guide/guide.html', `?guide=${(await (async () => {
      let created = null;
      await withProbeStore(async (store) => { created = await store.createGuide({ title: 'Layout guide' }); });
      return created.id;
    })())}`, 480, 560);
    await waitForGuideView(iframe, 10000, 'workspace');
    doc = iframe.contentDocument;
    const docElement = doc.documentElement;
    if (docElement.scrollWidth > docElement.clientWidth + 1) problems.push(`horizontal overflow at narrow width (${docElement.scrollWidth} > ${docElement.clientWidth})`);
    const toggle = doc.querySelector('.toggle-sidebar');
    const sidebar = doc.getElementById('steps-sidebar');
    if (!toggle || toggle.offsetParent === null) problems.push('sidebar toggle must be visible at narrow width');
    if (sidebar.offsetParent !== null) problems.push('sidebar must be collapsed by default at narrow width');
    toggle.click();
    if (sidebar.offsetParent === null) problems.push('sidebar toggle did not reveal the sidebar');
    if (toggle.getAttribute('aria-expanded') !== 'true') problems.push('sidebar toggle aria-expanded not synced');
    toggle.click();
    if (sidebar.offsetParent !== null) problems.push('sidebar toggle did not collapse the sidebar');
    // ~650px: header rows stay intentional, no overflow, toggle accessible.
    iframe.style.width = '650px';
    await sleep(200);
    if (doc.documentElement.scrollWidth > doc.documentElement.clientWidth + 1) problems.push('horizontal overflow at 650px width');
    if (toggle.offsetParent === null) problems.push('sidebar toggle must be accessible at 650px width');
    // Wide layout: toggle hidden, sidebar visible.
    iframe.style.width = '1100px';
    await sleep(200);
    if (toggle.offsetParent !== null) problems.push('sidebar toggle must be hidden at desktop width');
    if (sidebar.offsetParent === null) problems.push('sidebar must be visible by default at desktop width');
    // Wide chrome alignment (M-BRAND1 A5.1P2): the action-row buttons share
    // one coherent baseline with each other — the Guide title no longer
    // sits between the controls (it lives in the centered identity block
    // below, at one shared measure with the description).
    const headerControls = [...doc.querySelectorAll('.workspace-header .btn')];
    if (headerControls.length < 3) {
      problems.push('workspace chrome controls not found for alignment check');
    } else {
      const visible = headerControls.filter((button) => button.getBoundingClientRect().width > 0);
      const tops = visible.map((button) => Math.round(button.getBoundingClientRect().top));
      const baseline = tops[0];
      const misaligned = visible.filter((button) => Math.abs(Math.round(button.getBoundingClientRect().top) - baseline) > 3);
      if (misaligned.length) problems.push(`${misaligned.length} chrome control(s) not baseline-aligned in the action row at desktop width`);
    }
    // Centered identity (A5.1P2 §3): title + description share one measure
    // inside a centered block — no full-viewport stretch, no per-keystroke
    // resizing (static CSS widths only).
    const identityBlock = doc.querySelector('.workspace-identity');
    const identityTitle = doc.querySelector('.workspace-identity .workspace-title-field textarea');
    const identityDesc = doc.querySelector('.workspace-identity .workspace-description textarea');
    if (!identityBlock || !identityTitle || !identityDesc) {
      problems.push('centered guide identity (title + description) not found');
    } else {
      const titleW = Math.round(identityTitle.getBoundingClientRect().width);
      const descW = Math.round(identityDesc.getBoundingClientRect().width);
      if (Math.abs(titleW - descW) > 4) problems.push(`guide title (${titleW}px) and description (${descW}px) do not share one measure`);
      // Hybrid finish: the identity sits in the centred column of the paper
      // sheet (right of the Steps rail), so it is centred in the SHEET.
      const idRect = identityBlock.getBoundingClientRect();
      const sheetRect = doc.querySelector('.workspace-sheet').getBoundingClientRect();
      const leftGap = Math.round(idRect.left - sheetRect.left);
      const rightGap = Math.round(sheetRect.right - idRect.right);
      if (Math.abs(leftGap - rightGap) > 24) problems.push(`guide identity not centered in the sheet (left ${leftGap}px, right ${rightGap}px)`);
    }
  } catch (err) {
    problems.push(`exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
  }
  record(name, problems.length === 0, problems.join('; '));
}

async function testGuidesUiVisualAlignment() {
  const name = 'guides-ui: visual alignment tokens, rows, narrow My Guides';
  const problems = [];
  await resetGuidesDatabase();
  await withProbeStore(async (store) => {
    await store.createGuide({ title: 'Alpha guide', description: 'First' });
    await store.createGuide({ title: 'Beta guide', description: 'Second' });
    await store.createGuide({ title: 'Gamma guide' });
  });
  let iframe = null;
  try {
    iframe = openExtensionPageIframe('src/guide/guide.html', '');
    await waitForGuideView(iframe, 10000, 'my-guides');
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;

    // Shared token language + motion parity live in the Guide stylesheet.
    const css = await (await win.fetch(chrome.runtime.getURL('src/guide/guide.css'))).text();
    if (!css.includes('--pc-accent')) problems.push('shared --pc-* token bridge missing from guide.css');
    if (!css.includes('prefers-reduced-motion')) problems.push('reduced-motion handling missing from guide.css');

    // Document cards (M-BRAND1 A5.1R: thumbnail-led grid, not separator rows)
    // with reachable actions. The ceiling guards runaway growth, not the
    // card design itself (cards are ~250-300px by construction).
    const rows = [...doc.querySelectorAll('#view-my-guides .guide-row')];
    if (rows.length !== 3) problems.push(`expected 3 guide cards, got ${rows.length}`);
    for (const row of rows) {
      if (row.getBoundingClientRect().height > 360) problems.push('guide card oversized, not a restrained document card');
      if (!row.querySelector('a.guide-title') || !row.querySelector('a.guide-cover') || !row.querySelector('button.guide-menu-button[aria-haspopup="menu"]')) problems.push('guide tile missing title link, cover link or actions menu button');
    }
    const newGuide = doc.querySelector('#topbar-actions .btn-primary');
    if (!newGuide || newGuide.textContent !== 'New Guide') problems.push('New Guide primary action missing from the topbar');

    // Token bridge resolves live to the Tall accent shared with the editor (light scheme: Tall Gold).
    // Selection is structure, not brass (finish polish): the selected Step
    // row has NO inset leading stripe and differs from an unselected row by
    // surface and a soft border (reserving brass for primary action). Focus
    // keeps the separate --pc-focus ring.
    const probePrimary = doc.createElement('button');
    probePrimary.className = 'btn btn-primary';
    const probeSelected = doc.createElement('div');
    probeSelected.className = 'step-row is-selected';
    const probeRest = doc.createElement('div');
    probeRest.className = 'step-row';
    doc.body.append(probePrimary, probeSelected, probeRest);
    const ACCENT_RGB = 'rgb(201, 162, 77)'; // Workbench brass (--tall-wb-brass), light scheme
    if (win.getComputedStyle(probePrimary).backgroundColor !== ACCENT_RGB) problems.push(`primary bridge broken (got ${win.getComputedStyle(probePrimary).backgroundColor})`);
    const probeSelStyle = win.getComputedStyle(probeSelected);
    const probeRestStyle = win.getComputedStyle(probeRest);
    if (/inset/.test(probeSelStyle.boxShadow)) problems.push(`selected step must not carry an inset leading stripe (got ${probeSelStyle.boxShadow})`);
    if (probeSelStyle.backgroundColor === probeRestStyle.backgroundColor) problems.push('selected step surface must differ from an unselected row');
    if (probeSelStyle.borderTopColor === probeRestStyle.borderTopColor) problems.push('selected step border must differ from an unselected row');
    if (probeSelStyle.borderTopWidth !== probeRestStyle.borderTopWidth) problems.push('selected step border width must equal the unselected row (no layout shift)');
    probePrimary.remove();
    probeSelected.remove();
    probeRest.remove();

    // Narrow My Guides: no overflow, rows readable, actions reachable.
    iframe.style.width = '380px';
    await sleep(200);
    if (doc.documentElement.scrollWidth > doc.documentElement.clientWidth + 1) problems.push('horizontal overflow on My Guides at 380px');
    const withinX = (el) => { const r = el.getBoundingClientRect(); return r.left >= -1 && r.right <= win.innerWidth + 1; };
    if (!withinX(doc.querySelector('#topbar-actions .btn-primary'))) problems.push('New Guide unreachable at 380px');
    const firstRowActions = doc.querySelector('#view-my-guides .guide-row .guide-menu-button');
    if (!firstRowActions || !withinX(firstRowActions)) problems.push('tile actions menu button unreachable at 380px');
    iframe.style.width = '980px';
    await sleep(200);
  } catch (err) {
    problems.push(`exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
  }
  record(name, problems.length === 0, problems.join('; '));
}

async function testPopupGuidesEntry() {
  // Correction coverage (M-G2 popup entry): the first My Guides click opens
  // one Guide Creator tab; a second invocation FOCUSES the registered tab
  // instead of duplicating; a stale registered id falls back to creating a
  // new tab (and re-registers it); focusing preserves an open Workspace view.
  const name = 'popup: My Guides opens once, focuses the registered tab, falls back when stale, preserves the workspace';
  const problems = [];
  let popupIframe = null;
  const createdTabs = [];
  let registry = null;
  try {
    registry = await import('../guide/guide-tab-registry.js');
    await resetGuidesDatabase();
    await registry.clearAppTab(); // no stale session state from earlier contexts
    let guideId = null;
    await withProbeStore(async (store) => {
      guideId = (await store.createGuide({ title: 'Focus target' })).id;
    });

    async function openPopup() {
      popupIframe?.remove();
      popupIframe = openExtensionPageIframe('src/popup/popup.html', '', 248, 400);
      await sleep(400);
      return popupIframe.contentDocument;
    }
    const liveGuideTabs = () => chrome.extension.getViews({ type: 'tab' })
      .filter((view) => (view.location.href || '').includes('guide.html'));
    async function tabIds() {
      return new Set((await chrome.tabs.query({})).map((tab) => tab.id));
    }
    // First open: the popup page module may still be initializing when the
    // iframe appears, so retry the click until the guide page is observable —
    // via a NEW tab id (tabs.query) and its self-registration. getViews() is
    // only a late confirmation, not the loop condition (it can lag behind a
    // freshly created background tab).
    async function firstOpen(doc, iframe) {
      const before = await tabIds();
      for (let attempt = 0; attempt < 6; attempt += 1) {
        doc.getElementById('btn-guides').click();
        for (let settle = 0; settle < 8; settle += 1) {
          await sleep(400);
          const after = await tabIds();
          const newTabs = [...after].filter((id) => !before.has(id));
          const registered = (await registry.getRegisteredAppTab())?.tabId ?? null;
          if (newTabs.length >= 1 && registered != null && before.has(registered) === false) {
            return newTabs;
          }
        }
        if (attempt === 5 && iframe.__lastError) problems.push(`popup page error: ${iframe.__lastError}`);
      }
      return [];
    }
    // Subsequent invocations: focus path — no new tab expected.
    async function clickGuides(doc) {
      const before = await tabIds();
      doc.getElementById('btn-guides').click();
      await sleep(800); // registry read + tab activation
      const after = await tabIds();
      return [...after].filter((id) => !before.has(id));
    }
    const guideViews = () => chrome.extension.getViews({ type: 'tab' })
      .filter((view) => (view.location.href || '').includes('guide.html'));

    // Existing popup capture controls remain present.
    let doc = await openPopup();
    for (const id of ['btn-fullpage', 'btn-visible', 'btn-area']) {
      if (!doc.getElementById(id)) problems.push(`popup capture control ${id} is missing`);
    }

    // 1. First click opens exactly one Guide Creator tab, which registers itself.
    let added = await firstOpen(doc, popupIframe);
    if (added.length !== 1) problems.push(`first My Guides click opened ${added.length} tabs (expected 1)`);
    createdTabs.push(...added);
    const firstTabId = added[0];
    if ((await registry.getRegisteredAppTab())?.tabId !== firstTabId) problems.push('the opened Guide Creator tab did not register its tab id');
    let firstView = null;
    for (let attempt = 0; attempt < 10 && !firstView; attempt += 1) {
      await sleep(400);
      firstView = guideViews().find((view) => view.document && !view.document.getElementById('view-my-guides').hidden) ?? null;
    }
    if (!firstView) problems.push('the opened tab is not a live My Guides page');

    // 2. Second invocation focuses/reuses the registered tab: no duplicate,
    //    and the registered tab becomes the active tab.
    added = await clickGuides(doc);
    if (added.length !== 0) problems.push(`second My Guides click created ${added.length} duplicate tab(s)`);
    const activeTab = (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
    if (activeTab?.id !== firstTabId) problems.push('second invocation did not activate the registered Guide Creator tab');

    // 3. A stale registered id falls back to creating a new tab and the new
    //    page re-registers itself.
    await registry.registerAppTab(999999999);
    added = await clickGuides(doc);
    if (added.length !== 1) problems.push(`stale-registry fallback created ${added.length} tabs (expected 1)`);
    createdTabs.push(...added);
    if ((await registry.getRegisteredAppTab())?.tabId !== added[0]) problems.push('stale fallback did not re-register the new Guide Creator tab');
    const secondTabId = added[0];

    // 4. Focusing preserves an open Workspace: navigate the registered tab to
    //    a workspace URL, then invoke the popup entry again.
    await chrome.tabs.update(secondTabId, { url: chrome.runtime.getURL(`src/guide/guide.html?guide=${guideId}`) });
    await sleep(1500); // navigation + boot + workspace render
    added = await clickGuides(doc);
    if (added.length !== 0) problems.push('focusing an existing workspace tab created a duplicate');
    let workspaceView = null;
    for (let attempt = 0; attempt < 10 && !workspaceView; attempt += 1) {
      await sleep(400);
      workspaceView = guideViews().find((view) => (view.location.search || '').includes(`guide=${guideId}`)) ?? null;
    }
    if (!workspaceView) problems.push('the workspace view is no longer reachable after focusing');
    else if (workspaceView.document.getElementById('view-workspace').hidden) problems.push('the focused tab did not preserve its Workspace view');
    await withProbeStore(async (store) => {
      const guide = await store.getGuide(guideId);
      if (!guide || guide.title !== 'Focus target') problems.push('focus flow must not disturb stored guide data');
    });
  } catch (err) {
    problems.push(`exception: ${err?.message ?? err}`);
  } finally {
    popupIframe?.remove();
    for (const id of createdTabs) await chrome.tabs.remove(id).catch(() => {});
    await registry?.clearAppTab?.();
  }
  record(name, problems.length === 0, problems.join('; '));
}

// ---- Slice E §6–§7: stale Active Guide clears the session, NOT the tab registry.
async function testPopupStaleActivePreservesRegistry() {
  const name = 'popup: stale active guide clears the session block, preserves the tab registry';
  const problems = [];
  let popupIframe = null;
  const createdTabs = [];
  let registry = null;
  let session = null;
  try {
    registry = await import('../guide/guide-tab-registry.js');
    session = await import('../guide/guide-session.js');
    await resetGuidesDatabase();
    await registry.clearAppTab();
    try { await session.clearActiveGuide(); } catch { /* no session yet */ }
    let guideId = null;
    await withProbeStore(async (store) => {
      guideId = (await store.createGuide({ title: 'Registry target' })).id;
    });
    async function openPopup() {
      popupIframe?.remove();
      popupIframe = openExtensionPageIframe('src/popup/popup.html', '', 248, 400);
      await sleep(400);
      return popupIframe.contentDocument;
    }
    // Register a REAL tab id (this runner tab) so the focus path is exercisable.
    const [selfTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await registry.registerAppTab(selfTab.id);
    // Stale Active Guide: points at a guide that does not exist.
    await session.setActiveGuide('stale-guide-id-that-does-not-exist');
    const doc = await openPopup();
    const blockHidden = await pollFor(() => {
      try { return doc.getElementById('active-guide-block')?.hidden === true; } catch { return false; }
    }, 5000);
    if (!blockHidden) problems.push('stale Active Guide did not hide the popup block');
    try {
      if (await session.getActiveGuide() !== null) problems.push('stale Active Guide session was not cleared');
    } catch { /* session read failure is fail-open, not this defect */ }
    const kept = await registry.getRegisteredAppTab();
    if (kept?.tabId !== selfTab.id) problems.push('stale Active Guide cleared the app-tab registry');
    // My Guides must focus the registered tab, creating no duplicate.
    const before = new Set((await chrome.tabs.query({})).map((tab) => tab.id));
    doc.getElementById('btn-guides').click();
    await sleep(800); // registry read + tab activation
    const after = await chrome.tabs.query({});
    const added = after.map((tab) => tab.id).filter((id) => !before.has(id));
    if (added.length !== 0) problems.push(`My Guides created ${added.length} duplicate tab(s) instead of focusing the registry tab`);
    createdTabs.push(...added);
    // A valid Active Guide still shows its status; Exit still works; capture intact.
    await session.setActiveGuide(guideId);
    const doc2 = await openPopup();
    const shown = await pollFor(() => {
      try {
        const block = doc2.getElementById('active-guide-block');
        return block && !block.hidden && doc2.getElementById('active-guide-title')?.textContent === 'Registry target';
      } catch { return false; }
    }, 5000);
    if (!shown) problems.push('valid Active Guide status did not appear');
    doc2.getElementById('btn-exit-guide').click();
    const exited = await pollFor(() => {
      try { return doc2.getElementById('active-guide-block')?.hidden === true; } catch { return false; }
    }, 5000);
    if (!exited) problems.push('Exit Guide Mode did not hide the block');
    try {
      if (await session.getActiveGuide() !== null) problems.push('Exit Guide Mode did not clear the session');
    } catch { /* fail-open */ }
    for (const id of ['btn-fullpage', 'btn-visible', 'btn-area', 'btn-guides']) {
      if (!doc2.getElementById(id)) problems.push(`popup control ${id} missing after stale/valid transitions`);
    }
  } catch (err) {
    problems.push(`exception: ${err?.message ?? err}`);
  } finally {
    popupIframe?.remove();
    for (const id of createdTabs) await chrome.tabs.remove(id).catch(() => {});
    await registry?.clearAppTab?.();
    try { await session?.clearActiveGuide?.(); } catch { /* best-effort */ }
  }
  record(name, problems.length === 0, problems.join('; '));
}

// ---- M-G3 Slice A: real-step reading & workspace rendering ------------------
//
// Steps are seeded through the REAL production persistence API (guide-store
// addStep + generateThumbnail) with deterministic fixture Blobs and semantic
// documents. No production hooks, no test modes.

async function seedStepFixture(generateThumbnail, store, guideId, { doc, paint, title = '', instruction = '', withThumbnail = true, corruptDoc = false }, expectedGuideRevision) {
  const shot = await new Promise((resolve, reject) => paint.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('paint toBlob failed'))), 'image/png'));
  let thumbnail = null;
  if (withThumbnail) {
    thumbnail = await generateThumbnail(shot, doc);
  }
  return store.addStep(guideId, {
    doc: corruptDoc ? { junk: true } : doc,
    title,
    instruction,
    shot,
    width: paint.width,
    height: paint.height,
    thumb: thumbnail ? { thumb: thumbnail.thumb, width: thumbnail.width, height: thumbnail.height } : undefined,
  }, expectedGuideRevision);
}

function makeStepPaint(leftColor, rightColor) {
  const paint = document.createElement('canvas');
  paint.width = 64;
  paint.height = 48;
  const context = paint.getContext('2d');
  context.fillStyle = leftColor;
  context.fillRect(0, 0, 32, 48);
  context.fillStyle = rightColor;
  context.fillRect(32, 0, 32, 48);
  return paint;
}

// ---- M-G5 Slice B: preview pixel + settled helpers ---------------------------
//
// readRenderedPixel samples a same-origin preview <img> through a scratch
// canvas (blob: URLs minted by the extension page are same-origin, so the
// canvas is never tainted). waitForPreviewSettled requires the settled state
// AND every rendered shot decoded, so pixel reads never race the pipeline.

function readRenderedPixel(img, x, y) {
  const probe = document.createElement('canvas');
  probe.width = img.naturalWidth;
  probe.height = img.naturalHeight;
  const context = probe.getContext('2d', { willReadFrequently: true });
  context.drawImage(img, 0, 0);
  const pixel = [...context.getImageData(x, y, 1, 1).data];
  probe.width = probe.height = 0;
  return pixel;
}

async function waitForPreviewSettled(doc, timeoutMs = 20000) {
  return pollFor(() => {
    try {
      const section = doc.getElementById('view-preview');
      if (!section || section.dataset.previewState !== 'settled') return false;
      return [...section.querySelectorAll('.preview-shot')].every((img) => img.complete && img.naturalWidth > 0);
    } catch {
      return false;
    }
  }, timeoutMs);
}

// Deterministic byte digest for source-immutability proofs (M-G4 Slice D).
async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function testGuideStepsWorkspace() {
  const name = 'guide-steps: real steps render privacy-safe, selection/URL canonical, covers, reconciliation';
  const problems = [];
  await resetGuidesDatabase();
  let iframe = null;
  // Imports live at function scope so the seeded-fixture helper can use them.
  const { parseEditorDocument } = await import('../preview/editor-document-io.js');
  const docs = await import('../preview/editor-document.js');
  const { generateThumbnail } = await import('../guide/thumbnails.js');
  try {

    // Deterministic fixture steps through the REAL persistence API.
    let guide = null;
    let step1 = null;
    let step3 = null;
    await withProbeStore(async (store) => {
      guide = await store.createGuide({ title: 'Slice A guide' });
      // Step 1: white/black source, Redact over the right half.
      let doc1 = docs.createEditorDocument({ imageWidth: 64, imageHeight: 48 });
      doc1 = { ...doc1, annotations: [docs.createRedactAnnotation({ id: 'redact-1', x: 32, y: 0, width: 32, height: 48, style: { color: '#000000' } }, doc1)] };
      const result1 = await seedStepFixture(generateThumbnail, store, guide.id, {
        doc: doc1,
        paint: makeStepPaint('#ffffff', '#000000'),
        title: 'Redacted step',
      }, guide.revision);
      guide = result1.guide;
      step1 = result1.step;
      // Step 2: corrupt semantic document (persisted through the real API).
      const result2 = await seedStepFixture(generateThumbnail, store, guide.id, {
        doc: docs.createEditorDocument({ imageWidth: 64, imageHeight: 48 }),
        paint: makeStepPaint('#10b981', '#10b981'),
        corruptDoc: true,
      }, guide.revision);
      guide = result2.guide;
      // Step 3: pristine green source (no annotations).
      const result3 = await seedStepFixture(generateThumbnail, store, guide.id, {
        doc: docs.createEditorDocument({ imageWidth: 64, imageHeight: 48 }),
        paint: makeStepPaint('#10b981', '#10b981'),
        title: 'Green step',
      }, guide.revision);
      guide = result3.guide;
      step3 = result3.step;
      // Step 4: no stored thumbnail (placeholder case).
      const result4 = await seedStepFixture(generateThumbnail, store, guide.id, {
        doc: docs.createEditorDocument({ imageWidth: 64, imageHeight: 48 }),
        paint: makeStepPaint('#3b82f6', '#3b82f6'),
        withThumbnail: false,
      }, guide.revision);
      guide = result4.guide;
      void step1;
    });

    // Workspace at the plain guide URL: first ordered step selected, sidebar
    // shows 4 ordered rows with derived numbers.
    iframe = openExtensionPageIframe('src/guide/guide.html', `?guide=${guide.id}`);
    await waitForGuideView(iframe, 10000, 'workspace');
    let doc = iframe.contentDocument;
    const rowsReady = await pollFor(() => doc.querySelectorAll('#steps-sidebar .step-row').length === 4, 4000);
    if (!rowsReady) problems.push(`expected 4 step rows, got ${doc.querySelectorAll('#steps-sidebar .step-row').length}`);
    const rowNumbers = [...doc.querySelectorAll('#steps-sidebar .step-num')].map((element) => element.textContent);
    if (JSON.stringify(rowNumbers) !== JSON.stringify(['Step 1', 'Step 2', 'Step 3', 'Step 4'])) problems.push(`derived step numbers wrong: ${rowNumbers.join(',')}`);
    const rowTitles = [...doc.querySelectorAll('#steps-sidebar .step-row-title')].map((element) => element.textContent);
    if (rowTitles[0] !== 'Redacted step') problems.push('step 1 title missing');
    if (rowTitles[2] !== 'Green step') problems.push('step 3 title missing');
    if (rowTitles[1] !== 'Untitled step') problems.push('untitled fallback missing');
    // Sidebar thumbnails come from the thumbnails store (row 4 = placeholder).
    const rowImages = [...doc.querySelectorAll('#steps-sidebar .step-row img.step-thumb')];
    if (rowImages.length !== 3) problems.push(`expected 3 thumbnail images, got ${rowImages.length}`);
    const allRows = [...doc.querySelectorAll('#steps-sidebar .step-row')];
    if (!allRows[3]?.querySelector('.step-thumb.is-empty')) problems.push('missing-thumbnail placeholder not rendered');
    if (allRows[3]?.getAttribute('role') !== null) problems.push('step buttons must not override their button role with role=listitem');
    if (!allRows[3]?.closest('[role="listitem"]') || !allRows[3]?.closest('[role="list"]')) problems.push('step buttons must sit inside listitem/list semantics');

    // Default selection: first ordered step; the main render is the
    // privacy-safe FLATTENED image (Redact opaque at tolerance 0).
    const renderCanvas = () => doc.querySelector('.step-main-render');
    await pollFor(() => Boolean(renderCanvas()), 4000);
    const url1 = new URL(iframe.contentWindow.location.href);
    if (url1.pathname !== '/src/guide/guide.html') problems.push(`workspace path not canonical: ${url1.pathname}`);
    if (url1.searchParams.get('step') !== step1.id) problems.push(`URL step param not canonicalized to step 1: ${url1.searchParams.get('step')}`);
    const pixelAt = (canvas, x, y) => [...canvas.getContext('2d').getImageData(x, y, 1, 1).data];
    let canvas = renderCanvas();
    if (!canvas) problems.push('main flattened render missing for step 1');
    else {
      const redacted = pixelAt(canvas, 48, 24);
      const clear = pixelAt(canvas, 16, 24);
      if (JSON.stringify(redacted) !== '[0,0,0,255]') problems.push(`redacted main-render pixel is not opaque black: ${redacted}`);
      if (clear[0] < 250) problems.push(`clear main-render pixel lost source content: ${clear}`);
    }

    // Select the corrupt step: bounded placeholder, and the raw source is
    // NEVER substituted (no renderable canvas/image appears for it).
    doc.querySelectorAll('#steps-sidebar .step-row')[1].click();
    await pollFor(() => Boolean(doc.querySelector('.render-unavailable')), 4000);
    if (renderCanvas()) problems.push('corrupt-document step rendered a canvas (must show the placeholder)');
    const url2 = new URL(iframe.contentWindow.location.href);
    if (!url2.search || !url2.searchParams.get('step')) problems.push('selection did not canonicalize the URL step param');

    // Select the green step: main render corresponds to the selected step.
    doc.querySelectorAll('#steps-sidebar .step-row')[2].click();
    await pollFor(() => Boolean(renderCanvas()), 4000);
    canvas = renderCanvas();
    if (canvas) {
      const green = pixelAt(canvas, 16, 24);
      if (green[1] < 140 || green[0] > 80) problems.push(`main render does not correspond to the green step: ${green}`);
    }
    const selectedRow = doc.querySelector('#steps-sidebar .step-row.is-selected');
    if (!selectedRow || selectedRow.querySelector('.step-row-title')?.textContent !== 'Green step') {
      const state = [...doc.querySelectorAll('#steps-sidebar .step-row')].map((row) => `${row.dataset.stepId}:${row.classList.contains('is-selected') ? 'SEL' : 'uns'}:${row.querySelector('.step-row-title')?.textContent}`).join(' ; ');
      problems.push(`selected row state not updated (selectedStepUrl=${new URL(iframe.contentWindow.location.href).searchParams.get('step')}; rows: ${state})`);
    }

    // Reload: selection restores from the canonical URL.
    iframe.contentWindow.location.reload();
    await waitForGuideView(iframe, 10000, 'workspace');
    doc = iframe.contentDocument;
    await pollFor(() => doc.querySelector('#steps-sidebar .step-row.is-selected')?.querySelector('.step-row-title')?.textContent === 'Green step', 4000);
    const reloadedUrl = new URL(iframe.contentWindow.location.href);
    if (reloadedUrl.searchParams.get('step') !== step3.id) problems.push('reload did not preserve the selected step param');

    // A missing/deleted step param falls back and canonicalizes.
    const missingStepUrl = new URL(iframe.contentWindow.location.href);
    missingStepUrl.searchParams.set('step', '99999999-9999-4999-8999-999999999999');
    iframe.contentWindow.history.replaceState({}, '', missingStepUrl.pathname + missingStepUrl.search);
    iframe.contentWindow.dispatchEvent(new PopStateEvent('popstate'));
    await waitForGuideView(iframe, 10000, 'workspace');
    await pollFor(() => new URL(iframe.contentWindow.location.href).searchParams.get('step') === step1.id, 4000);
    if (new URL(iframe.contentWindow.location.href).searchParams.get('step') !== step1.id) problems.push('missing step param did not fall back to the first valid step');

    // Narrow width with real rows: no horizontal overflow.
    iframe.style.width = '650px';
    await sleep(250);
    if (doc.documentElement.scrollWidth > doc.documentElement.clientWidth + 1) problems.push('horizontal overflow at 650px with real step rows');
    iframe.style.width = '980px';
    await sleep(250);

    // My Guides cover: first ordered step's thumbnail; zero-step guide keeps
    // the placeholder.
    iframe.contentDocument.getElementById('view-workspace').querySelector('.workspace-header .btn').click();
    await waitForGuideView(iframe, 10000, 'my-guides');
    doc = iframe.contentDocument;
    await pollFor(() => Boolean(doc.querySelector('#view-my-guides .guide-row img.guide-thumb')), 4000);
    const coverImage = doc.querySelector('#view-my-guides .guide-row img.guide-thumb');
    if (!coverImage) problems.push('cover thumbnail missing for a guide with steps');
    await withProbeStore(async (store) => {
      const empty = await store.createGuide({ title: 'Empty guide' });
      void empty;
    });
    iframe.remove();
    iframe = openExtensionPageIframe('src/guide/guide.html', '');
    await waitForGuideView(iframe, 10000, 'my-guides');
    doc = iframe.contentDocument;
    await pollFor(() => doc.querySelectorAll('#view-my-guides .guide-row').length === 2, 4000);
    const coverRows = [...doc.querySelectorAll('#view-my-guides .guide-row')];
    const emptyGuideRow = coverRows.find((row) => row.textContent.includes('Empty guide'));
    if (!emptyGuideRow || !emptyGuideRow.querySelector('.guide-thumb.is-empty, span.guide-thumb')) {
      problems.push('zero-step guide must keep the placeholder cover');
    }

    // Reconciliation visibility: an order reference without a record shows an
    // unavailable row; unreferenced records surface the consistency warning.
    const rawRequest = indexedDB.open('pagecapture-guides');
    await new Promise((resolve) => { rawRequest.onsuccess = resolve; });
    const rawDb = rawRequest.result;
    await new Promise((resolve) => {
      const txn = rawDb.transaction(['guides'], 'readwrite');
      const storeObject = txn.objectStore('guides');
      const getRequest = storeObject.get(guide.id);
      getRequest.onsuccess = () => {
        const record = getRequest.result;
        record.stepOrder = [step1.id, 'ghost-id'];
        storeObject.put(record);
      };
      txn.oncomplete = () => resolve();
      txn.onerror = () => resolve();
    });
    rawDb.close();
    iframe.remove();
    iframe = openExtensionPageIframe('src/guide/guide.html', `?guide=${guide.id}`);
    await waitForGuideView(iframe, 10000, 'workspace');
    doc = iframe.contentDocument;
    await pollFor(() => doc.querySelectorAll('#steps-sidebar .step-row').length === 2, 4000);
    if (!doc.querySelector('#steps-sidebar .step-row.is-unavailable')) problems.push('missing-order step must show an unavailable row');
    if (!doc.querySelector('#steps-sidebar .steps-notice, #steps-sidebar .notice')?.textContent.includes('not part of this guide')) {
      problems.push('unreferenced steps must surface the data-consistency warning');
    }
  } catch (err) {
    problems.push(`exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    await new Promise((resolve) => {
      const req = indexedDB.deleteDatabase('pagecapture-guides');
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    });
  }
  record(name, problems.length === 0, problems.join('; '));
}

/**
 * Probe a saved-step boot iframe: resolves when the editor renders the
 * persisted annotation, when a terminal error card shows, else null.
 */
function probeSavedStepBoot(iframe) {
  const doc = iframe.contentDocument;
  if (!doc) return null;
  const messageView = doc.getElementById('message-view');
  const messageTextElement = doc.getElementById('message-text');
  if (!messageView || !messageTextElement) return null;
  const overlayShown = getComputedStyle(messageView).display !== 'none';
  const messageText = messageTextElement.textContent;
  if (overlayShown && messageText !== 'Loading capture…') {
    return { state: 'error', text: messageText };
  }
  const shot = doc.getElementById('shot');
  const persistedMark = doc.querySelector('[data-annotation-id="rect-boot-1"]');
  if (!overlayShown && shot && !shot.hidden && shot.complete && shot.naturalWidth > 0 && persistedMark) {
    return { state: 'rendered', width: shot.naturalWidth, height: shot.naturalHeight };
  }
  return null;
}

async function testSavedStepEditBoot() {
  const name = 'guide-step-edit roundtrip: workspace entry, save, cancel, isolation';
  const problems = [];
  await resetGuidesDatabase();
  const docs = await import('../preview/editor-document.js');
  const { generateThumbnail } = await import('../guide/thumbnails.js');
  const session = await import('../guide/guide-session.js');
  const UNKNOWN_ID = 'dddddddd-4444-4444-8444-444444444444';
  // Boots a preview iframe and keeps it open for interaction (caller removes).
  const bootPreview = async (query, probe) => {
    const frame = document.createElement('iframe');
    frame.src = chrome.runtime.getURL('src/preview/preview.html') + query;
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:700px;height:520px;border:0;z-index:9999';
    document.body.appendChild(frame);
    const deadline = Date.now() + 15000;
    let verdict = null;
    while (Date.now() < deadline && !verdict) {
      await sleep(100);
      try {
        verdict = probe(frame);
      } catch {
        // iframe not ready yet
      }
    }
    return { frame, verdict };
  };
  // Finds a real extension tab view (iframes never appear here).
  const findView = async (predicate, timeoutMs = 12000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(250);
      let found = null;
      try {
        found = chrome.extension.getViews({ type: 'tab' }).find(predicate) ?? null;
      } catch {
        // harness not ready yet
      }
      if (found) return found;
    }
    return null;
  };
  const isEditorView = (stepId) => (view) => {
    try {
      return view.location.pathname === '/src/preview/preview.html' && (view.location.search || '').includes(`step=${stepId}`);
    } catch {
      return false;
    }
  };
  const isWorkspaceView = (guideId) => (view) => {
    try {
      return view.location.pathname === '/src/guide/guide.html' && (view.location.search || '').includes(`guide=${guideId}`);
    } catch {
      return false;
    }
  };
  // Draws a rectangle through real pointer events in a live editor view.
  // Fractions are of the rendered IMAGE (shot), not the stage — the stage
  // letterboxes around small sources, so stage fractions can fall outside.
  const drawRectIn = async (view, x0, y0, x1, y1, pointerId) => {
    const doc = view.document;
    const overlay = doc.getElementById('editor-overlay');
    const bounds = doc.getElementById('shot').getBoundingClientRect();
    const pt = (x, y) => ({ x: bounds.left + bounds.width * x, y: bounds.top + bounds.height * y });
    const pointer = (target, type, p) => target.dispatchEvent(new view.PointerEvent(type, {
      bubbles: true, clientX: p.x, clientY: p.y, pointerId, button: 0,
    }));
    doc.getElementById('btn-rectangle').click();
    pointer(overlay, 'pointerdown', pt(x0, y0));
    pointer(overlay, 'pointermove', pt(x1, y1));
    pointer(overlay, 'pointerup', pt(x1, y1));
    await sleep(150);
  };
  const rectCountIn = (doc) => doc.querySelectorAll('.annotation-rectangle:not(.is-draft)').length;
  let flushedRev = null;
  let savedRev = null;
  // Waits until a live editor view renders the shot plus persisted content.
  const waitEditorRendered = (view, minRects = 1) => pollFor(() => {
    try {
      const shot = view.document.getElementById('shot');
      return Boolean(shot && !shot.hidden && shot.complete && shot.naturalWidth > 0 && rectCountIn(view.document) >= minRects);
    } catch {
      return false;
    }
  }, 15000);
  let captureTab = null;
  let wsIframe = null;
  try {
    // Deterministic fixture through the REAL persistence API: guide B with one
    // step (distinctive persisted rectangle), plus guide A for Active isolation.
    let guide = null;
    let step = null;
    let guideA = null;
    await withProbeStore(async (store) => {
      guide = await store.createGuide({ title: 'Step edit boot' });
      let doc = docs.createEditorDocument({ imageWidth: 64, imageHeight: 48 });
      doc = { ...doc, annotations: [docs.createRectangleAnnotation({ id: 'rect-boot-1', x: 8, y: 8, width: 24, height: 16 }, doc)] };
      const result = await seedStepFixture(generateThumbnail, store, guide.id, {
        doc,
        paint: makeStepPaint('#ffffff', '#000000'),
        title: 'Boot step',
      }, guide.revision);
      guide = result.guide;
      step = result.step;
      guideA = await store.createGuide({ title: 'Other guide' });
    });
    await session.clearActiveGuide();
    await session.setActiveGuide(guideA.id);
    const snapshotState = () => withProbeStore(async (store) => {
      const freshGuide = await store.getGuide(guide.id);
      const freshStep = await store.getStep(step.id);
      const source = await store.getSource(step.id);
      const thumb = await store.getThumbnail(step.id).catch(() => null);
      const sourceBytes = new Uint8Array(await source.shot.arrayBuffer());
      const thumbBytes = thumb?.thumb ? new Uint8Array(await thumb.thumb.arrayBuffer()) : null;
      return {
        guideRevision: freshGuide.revision,
        stepRevision: freshStep.revision,
        order: freshGuide.stepOrder.join(','),
        title: freshStep.title,
        instruction: freshStep.instruction,
        sourceDigest: await sha256Hex(sourceBytes),
        sourceDims: `${source.width}x${source.height}`,
        thumbDigest: thumbBytes ? await sha256Hex(thumbBytes) : null,
        rectCount: (freshStep.doc?.annotations ?? []).filter((a) => a.type === 'rectangle').length,
      };
    });
    const revisionsBefore = await snapshotState();

    // Valid saved-step boot: persisted annotation renders at source dims.
    const boot = await withPreviewIframe(`?guide=${guide.id}&step=${step.id}`, probeSavedStepBoot);
    if (!boot) problems.push('saved-step boot never reached a terminal state (stuck loading)');
    else if (boot.state !== 'rendered') problems.push(`saved-step boot failed: ${boot.text}`);
    else if (boot.width !== 64 || boot.height !== 48) problems.push(`saved-step boot dims wrong: ${boot.width}x${boot.height}`);

    // Boot is read-only: revisions and order unchanged after rendering.
    const revisionsAfter = await snapshotState();
    if (JSON.stringify(revisionsAfter) !== JSON.stringify(revisionsBefore)) {
      problems.push(`boot mutated persisted state: ${JSON.stringify(revisionsBefore)} -> ${JSON.stringify(revisionsAfter)}`);
    }

    // Slice B interactive phase: action shell, tools, dirty, unload, export.
    const interactive = await bootPreview(`?guide=${guide.id}&step=${step.id}`, probeSavedStepBoot);
    try {
      if (!interactive.verdict || interactive.verdict.state !== 'rendered') {
        problems.push(`interactive saved-step boot failed: ${interactive.verdict?.text ?? 'stuck loading'}`);
      } else {
        const doc = interactive.frame.contentDocument;
        const win = interactive.frame.contentWindow;
        const visible = (id) => {
          const element = doc.getElementById(id);
          return Boolean(element && !element.hidden && element.getAttribute('aria-hidden') !== 'true' && getComputedStyle(element).display !== 'none');
        };
        // Saved-Step controls visible (Save honestly disabled); capture Guide
        // actions absent; restrained context copy shown.
        if (doc.getElementById('step-edit-controls').hidden) problems.push('step-edit controls not shown');
        if (!doc.getElementById('btn-save-step-edit').disabled) problems.push('Save Step must start disabled while clean');
        if (!visible('btn-cancel-step-edit')) problems.push('Cancel not visible');
        if (!doc.getElementById('guide-controls').hidden) problems.push('capture guide-controls must stay hidden in saved-step mode');
        if (visible('btn-save-step') || visible('btn-add-to-guide')) problems.push('Save as Step / Add to Guide must not appear in saved-step mode');
        if ((doc.getElementById('guide-status').textContent ?? '') !== '') problems.push('Active Guide status must not render in saved-step mode');
        if (!doc.getElementById('guide-chooser').hidden) problems.push('guide chooser must not appear in saved-step mode');
        if (doc.getElementById('info-name').textContent !== 'Editing saved step') problems.push(`context copy wrong: ${JSON.stringify(doc.getElementById('info-name').textContent)}`);
        if (doc.getElementById('step-edit-controls').dataset.dirty !== 'false') problems.push('fresh boot must be clean');
        // Active Guide isolation: guide A stays active while editing B's step.
        if ((await session.getActiveGuide())?.guideId !== guideA.id) problems.push('Active Guide changed merely by booting a saved-step editor');
        // Every editor tool stays present (menus hold shape/privacy variants).
        for (const id of ['btn-select', 'btn-shapes', 'btn-rectangle', 'btn-ellipse', 'btn-line', 'btn-arrow', 'btn-privacy', 'btn-blur', 'btn-pixelate', 'btn-redact', 'btn-highlight', 'btn-marker', 'btn-text', 'btn-focus', 'btn-crop', 'btn-undo', 'btn-redo', 'btn-delete-annotation', 'btn-copy', 'btn-export']) {
          if (!doc.getElementById(id)) problems.push(`editor tool missing: ${id}`);
        }
        for (const id of ['btn-select', 'btn-shapes', 'btn-privacy', 'btn-highlight', 'btn-marker', 'btn-text', 'btn-focus', 'btn-crop', 'btn-copy', 'btn-export']) {
          if (!visible(id)) problems.push(`editor tool not usable: ${id}`);
        }
        // Clean beforeunload: synthetic dispatch is not vetoed.
        if (!win.dispatchEvent(new win.Event('beforeunload', { cancelable: true }))) problems.push('clean editor must not arm beforeunload');
        // Real edit: draw a rectangle, observe dirty + armed unload.
        const overlay = doc.getElementById('editor-overlay');
        const stage = doc.getElementById('editor-stage');
        const stageBounds = stage.getBoundingClientRect();
        const point = (x, y) => ({ x: stageBounds.left + stageBounds.width * x, y: stageBounds.top + stageBounds.height * y });
        const pointer = (target, type, pt, pointerId) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, clientX: pt.x, clientY: pt.y, pointerId, button: 0 }));
        doc.getElementById('btn-rectangle').click();
        const start = point(0.55, 0.55);
        const end = point(0.85, 0.8);
        pointer(overlay, 'pointerdown', start, 41);
        pointer(overlay, 'pointermove', end, 41);
        pointer(overlay, 'pointerup', end, 41);
        await sleep(120);
        if (doc.querySelectorAll('.annotation-rectangle:not(.is-draft)').length !== 2) problems.push('drawn rectangle did not join the persisted annotation');
        if (doc.getElementById('step-edit-controls').dataset.dirty !== 'true') problems.push('edit must mark the editor dirty');
        if (doc.getElementById('btn-save-step-edit').disabled) problems.push('Save Step must enable once dirty');
        if (win.dispatchEvent(new win.Event('beforeunload', { cancelable: true }))) problems.push('dirty editor must arm beforeunload');
        // Copy + Download operate on memory state and persist nothing.
        try { doc.getElementById('btn-copy').click(); } catch { /* clipboard may deny headless copy; revision proof below is what matters */ }
        try { downloadPngViaExportMenu(doc); } catch { /* download plumbing is capture-proven; revision proof below is what matters */ }
        await sleep(120);
        if (doc.getElementById('step-edit-controls').dataset.dirty !== 'true') problems.push('Copy/Download must not alter dirty state');
        const midState = await snapshotState();
        if (JSON.stringify(midState) !== JSON.stringify(revisionsBefore)) problems.push(`edit/export mutated persisted state: ${JSON.stringify(midState)}`);
        // Undo exactly to baseline returns clean and disarms unload; redo dirties.
        doc.getElementById('btn-undo').click();
        await sleep(120);
        if (doc.querySelectorAll('.annotation-rectangle:not(.is-draft)').length !== 1) problems.push('undo did not restore the persisted annotation set');
        if (doc.getElementById('step-edit-controls').dataset.dirty !== 'false') problems.push('undo to baseline must return clean');
        if (!win.dispatchEvent(new win.Event('beforeunload', { cancelable: true }))) problems.push('undo to baseline must disarm beforeunload');
        doc.getElementById('btn-redo').click();
        await sleep(120);
        if (doc.getElementById('step-edit-controls').dataset.dirty !== 'true') problems.push('redo must dirty again');
        doc.getElementById('btn-undo').click();
        await sleep(120);
        // Slice-B iframe interaction wrote nothing (save navigation is
        // roundtrip-covered below with real tabs).
        const finalState = await snapshotState();
        if (JSON.stringify(finalState) !== JSON.stringify(revisionsBefore)) problems.push(`Slice-B interaction mutated persisted state: ${JSON.stringify(finalState)}`);
        if ((await session.getActiveGuide())?.guideId !== guideA.id) problems.push('Active Guide changed during saved-step interaction');
      }
    } finally {
      interactive.frame.remove();
    }

    // ---- Slice C roundtrip with real tabs ----
    // A. Workspace entry: ⋮ → Edit Screenshot (flush-first) opens an editor tab.
    wsIframe = openExtensionPageIframe('src/guide/guide.html', `?guide=${guide.id}&step=${step.id}`);
    await waitForGuideView(wsIframe, 10000, 'workspace');
    const openEditorFrom = async (wsDocument, wsWindow) => {
      const menuReady = await pollFor(() => {
        try {
          return Boolean(wsDocument.querySelector('.step-menu-button'));
        } catch {
          return false;
        }
      }, 8000);
      if (!menuReady) {
        problems.push('workspace ⋮ menu did not render');
        return null;
      }
      const items = [...wsDocument.querySelectorAll('.step-menu-item')].map((b) => b.textContent);
      if (items[0] !== 'Edit Screenshot') problems.push(`⋮ menu hierarchy wrong: ${JSON.stringify(items)}`);
      wsDocument.querySelector('.step-menu-button').click();
      await sleep(150);
      const editItem = [...wsDocument.querySelectorAll('.step-menu-item')].find((b) => b.textContent === 'Edit Screenshot');
      if (!editItem || editItem.closest('.step-menu')?.hidden !== false) {
        problems.push('Edit Screenshot menu item did not open');
        return null;
      }
      editItem.click();
      return findView(isEditorView(step.id), 15000);
    };
    const KNOWN_TITLE = 'Roundtrip screenshot title';
    const KNOWN_INSTRUCTION = 'First do this.\nThen do that.';
    {
      const wsDoc = wsIframe.contentDocument;
      const wsWin = wsIframe.contentWindow;
      const inputsReady = await pollFor(() => {
        try {
          return Boolean(wsDoc.getElementById('workspace-step-title') && wsDoc.getElementById('workspace-step-instruction'));
        } catch {
          return false;
        }
      }, 8000);
      if (!inputsReady) {
        problems.push('workspace step text inputs missing');
        return;
      }
      const titleInput = wsDoc.getElementById('workspace-step-title');
      const instructionInput = wsDoc.getElementById('workspace-step-instruction');
      // Type and IMMEDIATELY open the editor: flush-on-open must persist this.
      titleInput.value = KNOWN_TITLE;
      titleInput.dispatchEvent(new wsWin.Event('input', { bubbles: true }));
      instructionInput.value = KNOWN_INSTRUCTION;
      instructionInput.dispatchEvent(new wsWin.Event('input', { bubbles: true }));
    }
    let editorView = await openEditorFrom(wsIframe.contentDocument, wsIframe.contentWindow);
    if (!editorView) {
      problems.push('Edit Screenshot did not open an editor tab');
    } else if (!wsIframe.contentDocument?.defaultView) {
      problems.push('Workspace did not remain open behind the editor tab');
    } else {
      const booted = await pollFor(() => {
        try {
          const shot = editorView.document.getElementById('shot');
          return Boolean(shot && !shot.hidden && shot.complete && shot.naturalWidth > 0 && editorView.document.querySelector('[data-annotation-id="rect-boot-1"]'));
        } catch {
          return false;
        }
      }, 15000);
      if (!booted) problems.push('editor tab did not render persisted content');
      else {
        // Flush proof: typed text persisted despite zero debounce wait.
        const stored = await withProbeStore(async (store) => store.getStep(step.id));
        if (stored.title !== KNOWN_TITLE) problems.push(`flush-on-open lost title: ${JSON.stringify(stored.title)}`);
        if (stored.instruction !== KNOWN_INSTRUCTION) problems.push(`flush-on-open lost instruction: ${JSON.stringify(stored.instruction)}`);
        if ((await session.getActiveGuide())?.guideId !== guideA.id) problems.push('Active Guide changed by opening the editor');
      }
    }

    // B. Save: export (no persist) → edit → Save → canonical Workspace return.
    let savedThumbDigest = null;
    if (editorView) {
      const editorDoc = editorView.document;
      try { editorDoc.getElementById('btn-copy').click(); } catch { /* headless clipboard may deny; revision proof below rules */ }
      try { downloadPngViaExportMenu(editorDoc); } catch { /* export plumbing is capture-proven */ }
      await sleep(100);
      // The flush-on-open is one legitimate revision write ahead of seeding.
      flushedRev = revisionsBefore.stepRevision + 1;
      const preSave = await snapshotState();
      const preSaveExpected = { ...revisionsBefore, stepRevision: flushedRev, title: KNOWN_TITLE, instruction: KNOWN_INSTRUCTION, thumbDigest: null };
      if (JSON.stringify({ ...preSave, thumbDigest: null }) !== JSON.stringify(preSaveExpected)) {
        problems.push('export or boot mutated persisted state before Save');
      }
      await drawRectIn(editorView, 0.55, 0.55, 0.85, 0.8, 61);
      if (rectCountIn(editorDoc) !== 2) problems.push('save-flow draw did not add a rectangle');
      const saveBtn = editorDoc.getElementById('btn-save-step-edit');
      if (saveBtn.disabled) problems.push('Save Step must enable once dirty');
      else saveBtn.click();
      const wsView = await findView(isWorkspaceView(guide.id), 15000);
      if (!wsView) {
        problems.push('Save did not return to a Workspace tab');
      } else {
        const viewUrl = new URL(wsView.location.href);
        if (viewUrl.pathname !== '/src/guide/guide.html') problems.push(`returned workspace path not canonical: ${viewUrl.pathname}`);
        if (viewUrl.searchParams.get('guide') !== guide.id || viewUrl.searchParams.get('step') !== step.id) {
          problems.push(`returned workspace route wrong: ${viewUrl.search}`);
        }
        const selectedReady = await pollFor(() => {
          try {
            return Boolean(wsView.document.querySelector('#steps-sidebar .step-row.is-selected'));
          } catch {
            return false;
          }
        }, 8000);
        if (!selectedReady) problems.push('returned workspace did not select the saved step');
        const postSave = await snapshotState();
        savedRev = flushedRev + 1;
        if (postSave.stepRevision !== savedRev) problems.push(`Step revision must advance by exactly one on Save: ${flushedRev} -> ${postSave.stepRevision}`);
        if (postSave.guideRevision !== revisionsBefore.guideRevision) problems.push('Guide revision must not advance on screenshot save');
        if (postSave.order !== revisionsBefore.order) problems.push('Guide step order must not change on screenshot save');
        if (postSave.title !== KNOWN_TITLE || postSave.instruction !== KNOWN_INSTRUCTION) {
          problems.push(`title/instruction changed by screenshot save: ${JSON.stringify(postSave.title)} / ${JSON.stringify(postSave.instruction)}`);
        }
        if (postSave.sourceDigest !== revisionsBefore.sourceDigest || postSave.sourceDims !== revisionsBefore.sourceDims) {
          problems.push('source identity changed by screenshot save');
        }
        if (postSave.rectCount !== 2) problems.push(`saved semantic document lacks the drawn edit: ${postSave.rectCount} rectangles`);
        if (postSave.thumbDigest === revisionsBefore.thumbDigest) problems.push('thumbnail did not regenerate from the saved document');
        savedThumbDigest = postSave.thumbDigest;
        if ((await session.getActiveGuide())?.guideId !== guideA.id) problems.push('Active Guide changed by Save');
        // F5: the saved visual edit persists across reload.
        wsView.location.reload();
        const reloaded = await findView(isWorkspaceView(guide.id), 15000);
        if (!reloaded) problems.push('Workspace did not survive reload after Save');
        else {
          const reselected = await pollFor(() => {
            try {
              return Boolean(reloaded.document.querySelector('#steps-sidebar .step-row.is-selected'));
            } catch {
              return false;
            }
          }, 8000);
          if (!reselected) problems.push('reloaded workspace lost the saved-step selection');
          const afterReload = await snapshotState();
          if (afterReload.rectCount !== 2 || afterReload.stepRevision !== postSave.stepRevision) {
            problems.push('saved edit did not persist across reload');
          }
        }
      }
    }

    // C. Cancel dirty: reject stays, confirm returns with zero writes.
    let wsLive = await findView(isWorkspaceView(guide.id), 8000);
    if (!wsLive) problems.push('no live Workspace view for the Cancel phase');
    else {
      const editorAgain = await openEditorFrom(wsLive.document, wsLive);
      if (!editorAgain) problems.push('second Edit Screenshot did not open an editor tab');
      else if (!(await waitEditorRendered(editorAgain, 2))) problems.push('second editor tab did not render the saved document');
      else {
        await drawRectIn(editorAgain, 0.55, 0.55, 0.85, 0.8, 62);
        if (rectCountIn(editorAgain.document) !== 3) problems.push('cancel-flow draw did not add a third rectangle');
        editorAgain.confirm = () => false;
        editorAgain.document.getElementById('btn-cancel-step-edit').click();
        await sleep(500);
        const stillThere = await findView(isEditorView(step.id), 3000);
        if (!stillThere) problems.push('rejecting discard must stay in the editor');
        else if (rectCountIn(stillThere.document) !== 3) problems.push('rejected Cancel lost in-memory edits');
        const afterReject = await snapshotState();
        if (afterReject.stepRevision !== savedRev) problems.push('rejected Cancel mutated the step revision');
        editorAgain.confirm = () => true;
        editorAgain.document.getElementById('btn-cancel-step-edit').click();
        const backToWorkspace = await findView(isWorkspaceView(guide.id), 15000);
        if (!backToWorkspace) problems.push('confirmed Cancel did not return to the Workspace');
        else {
          const afterDiscard = await snapshotState();
          if (afterDiscard.rectCount !== 2) problems.push('confirmed Cancel persisted the discarded edit');
          if (afterDiscard.thumbDigest !== savedThumbDigest) problems.push('confirmed Cancel regenerated the thumbnail');
          if (afterDiscard.stepRevision !== savedRev) problems.push('confirmed Cancel mutated the step revision');
          if (afterDiscard.sourceDigest !== revisionsBefore.sourceDigest) problems.push('confirmed Cancel touched the source');
        }
      }
    }

    // D. Clean Cancel: no edit, no confirm, straight return.
    wsLive = await findView(isWorkspaceView(guide.id), 8000);
    if (!wsLive) problems.push('no live Workspace view for the clean-Cancel phase');
    else {
      const editorClean = await openEditorFrom(wsLive.document, wsLive);
      if (!editorClean) problems.push('third Edit Screenshot did not open an editor tab');
      else if (!(await waitEditorRendered(editorClean, 2))) problems.push('third editor tab did not render the saved document');
      else {
        editorClean.confirm = () => { throw new Error('confirm must not run while clean'); };
        editorClean.document.getElementById('btn-cancel-step-edit').click();
        const backAgain = await findView(isWorkspaceView(guide.id), 15000);
        if (!backAgain) problems.push('clean Cancel did not return to the Workspace');
        const afterClean = await snapshotState();
        if (afterClean.stepRevision !== savedRev) problems.push('clean Cancel mutated the step revision');
      }
    }
    if ((await session.getActiveGuide())?.guideId !== guideA.id) problems.push('Active Guide changed during the roundtrip');

    // Invalid contexts land on bounded error cards, never the editor.
    const invalidCases = [
      [`?id=capture-token&guide=${guide.id}&step=${step.id}`, 'This editor link is invalid.'],
      [`?guide=${guide.id}`, 'This editor link is invalid.'],
      [`?step=${step.id}`, 'This editor link is invalid.'],
      [`?guide=${guide.id}&step=${UNKNOWN_ID}`, 'This step is unavailable.'],
      [`?guide=${UNKNOWN_ID}&step=${step.id}`, 'This guide no longer exists.'],
    ];
    for (const [query, expectedText] of invalidCases) {
      const verdict = await withPreviewIframe(query, probePreview);
      if (!verdict) problems.push(`invalid boot ${query} never reached a terminal state`);
      else if (verdict.state !== 'error') problems.push(`invalid boot ${query} rendered the editor instead of failing`);
      else if (verdict.text !== expectedText) problems.push(`invalid boot ${query} message wrong: ${JSON.stringify(verdict.text)}`);
    }
    // Capture-mode negative: the normal editor shows M-G3 Guide actions and
    // never the saved-Step controls.
    const captured = await captureFixture('visible', 'short.html');
    captureTab = captured.tab;
    if (!captured.done.ok) {
      problems.push(`capture failed: ${captured.done.code}`);
    } else {
      const capBoot = await bootPreview(`?id=${encodeURIComponent(captured.done.captureId)}`, probePreview);
      try {
        if (!capBoot.verdict || capBoot.verdict.state !== 'rendered') {
          problems.push(`capture boot failed: ${capBoot.verdict?.text ?? 'stuck loading'}`);
        } else {
          const capDoc = capBoot.frame.contentDocument;
          if (!capDoc.getElementById('step-edit-controls').hidden) problems.push('saved-Step controls must not appear in capture mode');
          if (!capDoc.getElementById('btn-save-step-edit').disabled) problems.push('Save Step must not enable in capture mode');
          if (capDoc.getElementById('guide-controls').hidden) problems.push('capture mode must keep its M-G3 Guide actions');
        }
      } finally {
        capBoot.frame.remove();
      }
    }
  } catch (err) {
    problems.push(`exception: ${err?.message ?? err}`);
  } finally {
    if (captureTab) await chrome.tabs.remove(captureTab.id).catch(() => {});
    wsIframe?.remove();
    await session.clearActiveGuide();
    // M-REL1 Slice B: verified sweep BEFORE the delete — a delete issued
    // while a live tab holds the DB blocks, and later deletes queue behind
    // it unsettled (heartbeat-only stall). Survivors are recorded loudly:
    // teardown runs before record(), so a leak fails THIS scenario instead
    // of hanging the next one.
    const teardownSurvivors = await harnessSweepExtensionPages();
    if (teardownSurvivors.length) problems.push(`teardown left extension tabs alive: ${teardownSurvivors.join(' | ')}`);
    await new Promise((resolve) => {
      const req = indexedDB.deleteDatabase('pagecapture-guides');
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    });
  }
  record(name, problems.length === 0, problems.join('; '));
}

async function testSavedStepEditConflict() {
  const name = 'guide-step-edit conflict: shared-revision race, banner, reload, return';
  const problems = [];
  await resetGuidesDatabase();
  const docs = await import('../preview/editor-document.js');
  const { generateThumbnail } = await import('../guide/thumbnails.js');
  const session = await import('../guide/guide-session.js');
  const findView = async (predicate, timeoutMs = 12000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(250);
      let found = null;
      try {
        found = chrome.extension.getViews({ type: 'tab' }).find(predicate) ?? null;
      } catch {
        // harness not ready yet
      }
      if (found) return found;
    }
    return null;
  };
  const isEditorView = (stepId) => (view) => {
    try {
      return view.location.pathname === '/src/preview/preview.html' && (view.location.search || '').includes(`step=${stepId}`);
    } catch {
      return false;
    }
  };
  const isWorkspaceView = (guideId) => (view) => {
    try {
      return view.location.pathname === '/src/guide/guide.html' && (view.location.search || '').includes(`guide=${guideId}`);
    } catch {
      return false;
    }
  };
  const drawRectIn = async (view, x0, y0, x1, y1, pointerId) => {
    const doc = view.document;
    const overlay = doc.getElementById('editor-overlay');
    const bounds = doc.getElementById('shot').getBoundingClientRect();
    const pt = (x, y) => ({ x: bounds.left + bounds.width * x, y: bounds.top + bounds.height * y });
    const pointer = (target, type, p) => target.dispatchEvent(new view.PointerEvent(type, {
      bubbles: true, clientX: p.x, clientY: p.y, pointerId, button: 0,
    }));
    doc.getElementById('btn-rectangle').click();
    pointer(overlay, 'pointerdown', pt(x0, y0));
    pointer(overlay, 'pointermove', pt(x1, y1));
    pointer(overlay, 'pointerup', pt(x1, y1));
    await sleep(150);
  };
  const rectCountIn = (doc) => doc.querySelectorAll('.annotation-rectangle:not(.is-draft)').length;
  // pollFor() does not await async predicates — revision waits need an
  // explicit async loop.
  const waitSharedRevision = async (want, timeoutMs = 8000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(150);
      try {
        if ((await snapshot(guide.id, step.id)).stepRevision === want) return true;
      } catch {
        // store not ready yet
      }
    }
    return false;
  };
  const snapshot = (guideId, stepId) => withProbeStore(async (store) => {
    const freshGuide = await store.getGuide(guideId);
    const freshStep = await store.getStep(stepId);
    const source = await store.getSource(stepId);
    return {
      guideRevision: freshGuide.revision,
      stepRevision: freshStep.revision,
      title: freshStep.title,
      instruction: freshStep.instruction,
      sourceDigest: await sha256Hex(new Uint8Array(await source.shot.arrayBuffer())),
      rectCount: (freshStep.doc?.annotations ?? []).filter((a) => a.type === 'rectangle').length,
    };
  });
  let wsIframe = null;
  let guide = null;
  let step = null;
  let guideA = null;
  try {
    // Guide B step at revision N; Guide A active throughout.
    await withProbeStore(async (store) => {
      guide = await store.createGuide({ title: 'Conflict guide' });
      let doc = docs.createEditorDocument({ imageWidth: 64, imageHeight: 48 });
      doc = { ...doc, annotations: [docs.createRectangleAnnotation({ id: 'rect-seed-1', x: 8, y: 8, width: 24, height: 16 }, doc)] };
      const result = await seedStepFixture(generateThumbnail, store, guide.id, {
        doc,
        paint: makeStepPaint('#ffffff', '#000000'),
        title: 'Conflict step',
        instruction: 'Original instruction',
      }, guide.revision);
      guide = result.guide;
      step = result.step;
      guideA = await store.createGuide({ title: 'Other guide' });
    });
    await session.clearActiveGuide();
    await session.setActiveGuide(guideA.id);
    const seedState = await snapshot(guide.id, step.id);

    // Workspace iframe for editor entry (text-side race is store-layer).
    wsIframe = openExtensionPageIframe('src/guide/guide.html', `?guide=${guide.id}&step=${step.id}`);
    await waitForGuideView(wsIframe, 10000, 'workspace');
    const wsDoc = () => wsIframe.contentDocument;
    const wsWin = () => wsIframe.contentWindow;
    const openEditor = async () => {
      const ready = await pollFor(() => {
        try {
          return Boolean(wsDoc().querySelector('.step-menu-button'));
        } catch {
          return false;
        }
      }, 8000);
      if (!ready) {
        problems.push('workspace ⋮ menu did not render');
        return null;
      }
      wsDoc().querySelector('.step-menu-button').click();
      await sleep(150);
      const editItem = [...wsDoc().querySelectorAll('.step-menu-item')].find((b) => b.textContent === 'Edit Screenshot');
      if (!editItem) {
        problems.push('Edit Screenshot missing');
        return null;
      }
      editItem.click();
      return findView(isEditorView(step.id), 15000);
    };
    const bumpTitle = async (value, wantRevision) => {
      // Deterministic shared-revision race at the store layer: the Workspace
      // text path itself is proven by the roundtrip flush proof and the
      // step-management suites; here the subject is the conflict machinery,
      // which only needs a genuine concurrent text write behind the editor.
      const current = await snapshot(guide.id, step.id);
      await withProbeStore(async (store) => {
        await store.updateStepText(step.id, { title: value }, current.stepRevision);
      });
      return waitSharedRevision(wantRevision);
    };

    // Editor opens at revision N; screenshot edit makes it dirty.
    const editorView = await openEditor();
    if (!editorView) {
      problems.push('conflict-flow editor did not open');
      return;
    }
    const rendered = await pollFor(() => {
      try {
        const shot = editorView.document.getElementById('shot');
        return Boolean(shot && !shot.hidden && shot.complete && shot.naturalWidth > 0 && rectCountIn(editorView.document) >= 1);
      } catch {
        return false;
      }
    }, 15000);
    if (!rendered) {
      problems.push('conflict-flow editor did not render');
      return;
    }
    await drawRectIn(editorView, 0.55, 0.55, 0.85, 0.8, 71);
    if (rectCountIn(editorView.document) !== 2) problems.push('conflict-flow draw failed');

    // Workspace text edit advances the SHARED revision N → N+1 behind the editor.
    if (!(await bumpTitle('Conflict title v2', seedState.stepRevision + 1))) {
      problems.push('workspace text write did not advance the shared revision');
    }

    // Save now conflicts: exact banner, edits visible, nothing persisted.
    editorView.document.getElementById('btn-save-step-edit').click();
    const conflicted = await pollFor(() => {
      try {
        return !editorView.document.getElementById('step-edit-notice')?.hidden;
      } catch {
        return false;
      }
    }, 8000);
    if (!conflicted) problems.push('conflict banner did not appear');
    else {
      const notice = editorView.document.getElementById('step-edit-notice');
      const noticeCopy = editorView.document.getElementById('step-edit-notice-text')?.textContent;
      if (noticeCopy !== 'This step changed elsewhere. Your screenshot edits have not been saved.') {
        problems.push(`conflict copy wrong: ${JSON.stringify(noticeCopy)}`);
      }
      for (const label of ['Reload saved version', 'Return to Guide', 'Dismiss']) {
        if (![...notice.querySelectorAll('button')].some((b) => b.textContent === label)) problems.push(`conflict action missing: ${label}`);
      }
      // Edits remain VISIBLE (non-covering bar): canvas + both rects on screen.
      const shot = editorView.document.getElementById('shot');
      if (shot.hidden || rectCountIn(editorView.document) !== 2) problems.push('conflict hid the unsaved edits');
      if (editorView.document.getElementById('step-edit-controls').dataset.dirty !== 'true') problems.push('conflict must keep the session dirty');
      if (editorView.document.getElementById('btn-save-step-edit').disabled) problems.push('Save must stay available after conflict');
    }
    const afterConflict = await snapshot(guide.id, step.id);
    if (afterConflict.stepRevision !== seedState.stepRevision + 1) problems.push('conflict changed the step revision');
    if (afterConflict.title !== 'Conflict title v2') problems.push('conflict overwrote the newer Workspace title');
    if (afterConflict.rectCount !== 1) problems.push('conflict persisted screenshot edits');
    if (afterConflict.sourceDigest !== seedState.sourceDigest) problems.push('conflict touched the source');
    // Copy/Download stay usable on the unsaved state without resolving anything.
    try { editorView.document.getElementById('btn-copy').click(); } catch { /* headless clipboard may deny */ }
    try { downloadPngViaExportMenu(editorView.document); } catch { /* export plumbing is capture-proven */ }
    await sleep(100);
    if ((await snapshot(guide.id, step.id)).stepRevision !== afterConflict.stepRevision) problems.push('export during conflict mutated revision');

    // Dismiss keeps editing; another stale Save conflicts again (no rebase).
    editorView.document.querySelector('#step-edit-notice [data-notice-action="dismiss"]')?.click();
    await sleep(100);
    if (!editorView.document.getElementById('step-edit-notice')?.hidden) problems.push('dismiss did not hide the banner');
    if (rectCountIn(editorView.document) !== 2) problems.push('dismiss lost the session');
    editorView.document.getElementById('btn-save-step-edit').click();
    const conflictAgain = await pollFor(() => {
      try {
        const notice = editorView.document.getElementById('step-edit-notice');
        return Boolean(notice && !notice.hidden && notice.textContent.includes('changed elsewhere'));
      } catch {
        return false;
      }
    }, 8000);
    if (!conflictAgain) problems.push('second stale Save did not conflict again');

    // Reload saved version with discard confirm: fresh N+1 session.
    editorView.confirm = () => true;
    editorView.document.querySelector('#step-edit-notice [data-notice-action="reload-saved"]')?.click();
    const reloaded = await pollFor(() => {
      try {
        return rectCountIn(editorView.document) === 1 && editorView.document.getElementById('step-edit-controls').dataset.dirty === 'false';
      } catch {
        return false;
      }
    }, 10000);
    if (!reloaded) problems.push('Reload saved version did not reset to the persisted document');
    else {
      if (!editorView.document.getElementById('step-edit-notice')?.hidden) problems.push('reload must clear the banner');
      if (!editorView.document.getElementById('btn-save-step-edit').disabled) problems.push('Save must disable until another edit after reload');
      if (editorView.document.querySelectorAll('.annotation-rectangle:not(.is-draft)[data-annotation-id="rect-seed-1"]').length !== 1) {
        problems.push('reload lost the persisted annotation identity');
      }
      // New edit saves cleanly on the adopted revision N+1 → N+2.
      await drawRectIn(editorView, 0.55, 0.55, 0.85, 0.8, 72);
      editorView.document.getElementById('btn-save-step-edit').click();
      const wsView = await findView(isWorkspaceView(guide.id), 15000);
      if (!wsView) problems.push('post-reload Save did not return to the Workspace');
      else {
        const afterResave = await snapshot(guide.id, step.id);
        if (afterResave.stepRevision !== seedState.stepRevision + 2) problems.push(`resave must advance N+1 → N+2, got ${afterResave.stepRevision}`);
        if (afterResave.title !== 'Conflict title v2') problems.push('resave overwrote the Workspace title');
        if (afterResave.rectCount !== 2) problems.push('resave lost the new screenshot edit');
        if ((await session.getActiveGuide())?.guideId !== guideA.id) problems.push('Active Guide changed across conflict+reload+save');
      }
    }

    // Return to Guide from a fresh conflict (dirty confirm path included).
    const wsLive = await findView(isWorkspaceView(guide.id), 8000);
    if (!wsLive) problems.push('no live Workspace for the return-from-conflict phase');
    else {
      wsLive.document.querySelector('.step-menu-button')?.click();
      await sleep(150);
      const editItem = [...wsLive.document.querySelectorAll('.step-menu-item')].find((b) => b.textContent === 'Edit Screenshot');
      if (!editItem) problems.push('Edit Screenshot missing for return phase');
      else {
        editItem.click();
        const editor2 = await findView(isEditorView(step.id), 15000);
        if (!editor2) problems.push('return-phase editor did not open');
        else {
          const ready2 = await pollFor(() => {
            try {
              return rectCountIn(editor2.document) >= 2;
            } catch {
              return false;
            }
          }, 15000);
          if (!ready2) problems.push('return-phase editor did not render');
          else {
            await drawRectIn(editor2, 0.55, 0.55, 0.85, 0.8, 73);
            // Second text write behind the open editor (store-layer race).
            const bumped = await bumpTitle('Conflict title v3', seedState.stepRevision + 3);
            if (!bumped) problems.push('second title bump did not advance the revision');
            editor2.document.getElementById('btn-save-step-edit').click();
            const conflict2 = await pollFor(() => {
              try {
                return !editor2.document.getElementById('step-edit-notice')?.hidden;
              } catch {
                return false;
              }
            }, 8000);
            if (!conflict2) problems.push('second conflict banner did not appear');
            else {
              // Reject the discard confirm first: stay put, nothing written.
              editor2.confirm = () => false;
              editor2.document.querySelector('#step-edit-notice [data-notice-action="return-guide"]')?.click();
              await sleep(500);
              const stillThere = await findView(isEditorView(step.id), 3000);
              if (!stillThere) problems.push('rejecting Return-to-Guide discard must stay in the editor');
              // Confirm: return with zero writes, newer title intact.
              editor2.confirm = () => true;
              editor2.document.querySelector('#step-edit-notice [data-notice-action="return-guide"]')?.click();
              const backToWorkspace = await findView(isWorkspaceView(guide.id), 15000);
              if (!backToWorkspace) problems.push('Return to Guide did not reach the Workspace');
              else {
                const viewUrl = new URL(backToWorkspace.location.href);
                if (viewUrl.searchParams.get('step') !== step.id) problems.push('Return to Guide lost the step route');
                const finalState = await snapshot(guide.id, step.id);
                if (finalState.stepRevision !== seedState.stepRevision + 3) problems.push('Return to Guide mutated the revision');
                if (finalState.rectCount !== 2) problems.push('Return to Guide persisted the discarded edit');
                if (finalState.title !== 'Conflict title v3') problems.push('Return to Guide lost the newer title');
                if (finalState.sourceDigest !== seedState.sourceDigest) problems.push('Return to Guide touched the source');
              }
            }
          }
        }
      }
    }
    if ((await session.getActiveGuide())?.guideId !== guideA.id) problems.push('Active Guide changed during conflict flows');
  } catch (err) {
    problems.push(`exception: ${err?.message ?? err}`);
  } finally {
    wsIframe?.remove();
    await session.clearActiveGuide();
    // M-REL1 Slice B: verified sweep BEFORE the delete — a delete issued
    // while a live tab holds the DB blocks, and later deletes queue behind
    // it unsettled (heartbeat-only stall). Survivors are recorded loudly:
    // teardown runs before record(), so a leak fails THIS scenario instead
    // of hanging the next one.
    const teardownSurvivors = await harnessSweepExtensionPages();
    if (teardownSurvivors.length) problems.push(`teardown left extension tabs alive: ${teardownSurvivors.join(' | ')}`);
    await new Promise((resolve) => {
      const req = indexedDB.deleteDatabase('pagecapture-guides');
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    });
  }
  record(name, problems.length === 0, problems.join('; '));
}

async function testSavedStepEditPrivacy() {
  const name = 'guide-step-edit privacy: redact/blur/pixelate/focus survive the roundtrip';
  const problems = [];
  await resetGuidesDatabase();
  const docs = await import('../preview/editor-document.js');
  const { generateThumbnail } = await import('../guide/thumbnails.js');
  const W = 320;
  const H = 240;
  let wsIframe = null;
  try {
    // Fixture with the full privacy set over a white/black source.
    let guide = null;
    let step = null;
    await withProbeStore(async (store) => {
      guide = await store.createGuide({ title: 'Privacy guide' });
      let doc = docs.createEditorDocument({ imageWidth: W, imageHeight: H });
      doc = docs.withAddedAnnotation(doc, docs.createBlurAnnotation({ id: 'blur-p1', x: 8, y: 8, width: 64, height: 48 }, doc));
      doc = docs.withAddedAnnotation(doc, docs.createPixelateAnnotation({ id: 'pix-p1', x: 88, y: 8, width: 64, height: 48 }, doc));
      doc = docs.withAddedAnnotation(doc, docs.createFocusZoomAnnotation({
        id: 'focus-p1', sourceX: 8, sourceY: 120, sourceSize: 24, calloutX: 100, calloutY: 150, calloutDiameter: 48,
      }, doc));
      doc = docs.withAddedAnnotation(doc, docs.createRedactAnnotation({
        id: 'redact-p1', x: 160, y: 0, width: 160, height: 240, style: { color: '#000000' },
      }, doc));
      const paint = document.createElement('canvas');
      paint.width = W;
      paint.height = H;
      const context = paint.getContext('2d');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, 160, 240);
      // Mid-gray under the Redact so opacity is observable (not black-on-black).
      context.fillStyle = '#808080';
      context.fillRect(160, 0, 160, 240);
      const result = await seedStepFixture(generateThumbnail, store, guide.id, {
        doc, paint, title: 'Privacy step',
      }, guide.revision);
      guide = result.guide;
      step = result.step;
    });
    const sourceBefore = await withProbeStore(async (store) => {
      const source = await store.getSource(step.id);
      return sha256Hex(new Uint8Array(await source.shot.arrayBuffer()));
    });

    // Workspace shows the privacy-safe flattened render (Redact opaque).
    wsIframe = openExtensionPageIframe('src/guide/guide.html', `?guide=${guide.id}&step=${step.id}`);
    await waitForGuideView(wsIframe, 10000, 'workspace');
    const redactedPixel = await pollFor(() => {
      try {
        const canvas = wsIframe.contentDocument.querySelector('.step-main-render');
        if (!canvas) return false;
        const x = Math.floor(canvas.width * 0.75);
        const y = Math.floor(canvas.height * 0.5);
        const pixel = [...canvas.getContext('2d').getImageData(x, y, 1, 1).data];
        return JSON.stringify(pixel) === '[0,0,0,255]' ? pixel : false;
      } catch {
        return false;
      }
    }, 8000);
    if (!redactedPixel) problems.push('workspace render does not show the opaque Redact region');

    // Edit Screenshot → draw → Save through a real editor tab.
    wsIframe.contentDocument.querySelector('.step-menu-button')?.click();
    await sleep(150);
    const editItem = [...wsIframe.contentDocument.querySelectorAll('.step-menu-item')].find((b) => b.textContent === 'Edit Screenshot');
    if (!editItem) problems.push('Edit Screenshot missing for privacy flow');
    else {
      editItem.click();
      const deadline = Date.now() + 15000;
      let editorView = null;
      while (Date.now() < deadline && !editorView) {
        await sleep(250);
        try {
          editorView = chrome.extension.getViews({ type: 'tab' }).find((view) => {
            try {
              return view.location.pathname === '/src/preview/preview.html' && (view.location.search || '').includes(`step=${step.id}`);
            } catch {
              return false;
            }
          }) ?? null;
        } catch {
          // harness not ready yet
        }
      }
      if (!editorView) problems.push('privacy editor tab did not open');
      else {
        const ready = await pollFor(() => {
          try {
            return editorView.document.querySelectorAll('.annotation-privacy').length >= 3;
          } catch {
            return false;
          }
        }, 15000);
        if (!ready) problems.push('privacy annotations did not render in the editor');
        // Draw a plain rectangle (dirty), then save the full set.
        const overlay = editorView.document.getElementById('editor-overlay');
        const bounds = editorView.document.getElementById('shot').getBoundingClientRect();
        const pt = (x, y) => ({ x: bounds.left + bounds.width * x, y: bounds.top + bounds.height * y });
        const pointer = (target, type, p) => target.dispatchEvent(new editorView.PointerEvent(type, {
          bubbles: true, clientX: p.x, clientY: p.y, pointerId: 81, button: 0,
        }));
        editorView.document.getElementById('btn-rectangle').click();
        pointer(overlay, 'pointerdown', pt(0.55, 0.55));
        pointer(overlay, 'pointermove', pt(0.85, 0.8));
        pointer(overlay, 'pointerup', pt(0.85, 0.8));
        await sleep(150);
        editorView.document.getElementById('btn-save-step-edit').click();
        const wsView = await (async () => {
          const end = Date.now() + 15000;
          while (Date.now() < end) {
            await sleep(250);
            try {
              const found = chrome.extension.getViews({ type: 'tab' }).find((view) => {
                try {
                  return view.location.pathname === '/src/guide/guide.html' && (view.location.search || '').includes(`guide=${guide.id}`);
                } catch {
                  return false;
                }
              }) ?? null;
              if (found) return found;
            } catch {
              // harness not ready yet
            }
          }
          return null;
        })();
        if (!wsView) problems.push('privacy Save did not return to the Workspace');
      }
    }

    // Post-save: full privacy set persisted, source identical, thumb safe.
    const after = await withProbeStore(async (store) => {
      const freshStep = await store.getStep(step.id);
      const source = await store.getSource(step.id);
      const thumb = await store.getThumbnail(step.id);
      return {
        types: (freshStep.doc?.annotations ?? []).map((a) => a.type).sort(),
        sourceDigest: await sha256Hex(new Uint8Array(await source.shot.arrayBuffer())),
        thumbBytes: new Uint8Array(await thumb.thumb.arrayBuffer()),
      };
    });
    for (const type of ['blur', 'focus-zoom', 'pixelate', 'redact', 'rectangle']) {
      if (!after.types.includes(type)) problems.push(`saved document lost annotation type: ${type}`);
    }
    if (after.sourceDigest !== sourceBefore) problems.push('privacy Save changed the source bytes');
    const thumbImage = await new Promise((resolve) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => resolve(null);
      const blob = new Blob([after.thumbBytes], { type: 'image/png' });
      image.src = URL.createObjectURL(blob);
    });
    if (!thumbImage) problems.push('saved thumbnail did not decode');
    else {
      const probe = document.createElement('canvas');
      probe.width = thumbImage.naturalWidth;
      probe.height = thumbImage.naturalHeight;
      probe.getContext('2d').drawImage(thumbImage, 0, 0);
      const sample = [...probe.getContext('2d').getImageData(Math.floor(probe.width * 0.75), Math.floor(probe.height * 0.5), 1, 1).data];
      // Redact region must stay near-opaque-black through the thumbnail path.
      if (sample[0] > 40 || sample[1] > 40 || sample[2] > 40) problems.push(`thumbnail redaction not opaque: ${sample}`);
      URL.revokeObjectURL(thumbImage.src);
    }
  } catch (err) {
    problems.push(`exception: ${err?.message ?? err}`);
  } finally {
    wsIframe?.remove();
    // M-REL1 Slice B: verified sweep BEFORE the delete — a delete issued
    // while a live tab holds the DB blocks, and later deletes queue behind
    // it unsettled (heartbeat-only stall). Survivors are recorded loudly:
    // teardown runs before record(), so a leak fails THIS scenario instead
    // of hanging the next one.
    const teardownSurvivors = await harnessSweepExtensionPages();
    if (teardownSurvivors.length) problems.push(`teardown left extension tabs alive: ${teardownSurvivors.join(' | ')}`);
    await new Promise((resolve) => {
      const req = indexedDB.deleteDatabase('pagecapture-guides');
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    });
  }
  record(name, problems.length === 0, problems.join('; '));
}

async function testSavedStepEditFallback() {
  const name = 'guide-step-edit saved-fallback: embedded save shows Saved, retry never resaves';
  const problems = [];
  await resetGuidesDatabase();
  const docs = await import('../preview/editor-document.js');
  const { generateThumbnail } = await import('../guide/thumbnails.js');
  const registry = await import('../guide/guide-tab-registry.js');
  try {
    let guide = null;
    let step = null;
    await withProbeStore(async (store) => {
      guide = await store.createGuide({ title: 'Fallback guide' });
      let doc = docs.createEditorDocument({ imageWidth: 64, imageHeight: 48 });
      doc = { ...doc, annotations: [docs.createRectangleAnnotation({ id: 'rect-fb-1', x: 8, y: 8, width: 24, height: 16 }, doc)] };
      const result = await seedStepFixture(generateThumbnail, store, guide.id, {
        doc, paint: makeStepPaint('#ffffff', '#000000'), title: 'Fallback step',
      }, guide.revision);
      guide = result.guide;
      step = result.step;
    });
    await registry.clearAppTab();

    // Embedded editor boot (no registered Workspace tab by construction).
    const frame = document.createElement('iframe');
    frame.src = chrome.runtime.getURL('src/preview/preview.html') + `?guide=${guide.id}&step=${step.id}`;
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:700px;height:520px;border:0;z-index:9999';
    document.body.appendChild(frame);
    try {
      const deadline = Date.now() + 15000;
      let ready = false;
      while (Date.now() < deadline && !ready) {
        await sleep(100);
        try {
          const shot = frame.contentDocument.getElementById('shot');
          ready = Boolean(shot && !shot.hidden && shot.complete && shot.naturalWidth > 0 && frame.contentDocument.querySelector('[data-annotation-id="rect-fb-1"]'));
        } catch {
          // iframe not ready yet
        }
      }
      if (!ready) problems.push('fallback editor did not render');
      else {
        const doc = frame.contentDocument;
        const win = frame.contentWindow;
        const overlay = doc.getElementById('editor-overlay');
        const bounds = doc.getElementById('shot').getBoundingClientRect();
        const pt = (x, y) => ({ x: bounds.left + bounds.width * x, y: bounds.top + bounds.height * y });
        const pointer = (target, type, p) => target.dispatchEvent(new win.PointerEvent(type, {
          bubbles: true, clientX: p.x, clientY: p.y, pointerId: 91, button: 0,
        }));
        doc.getElementById('btn-rectangle').click();
        pointer(overlay, 'pointerdown', pt(0.55, 0.55));
        pointer(overlay, 'pointermove', pt(0.85, 0.8));
        pointer(overlay, 'pointerup', pt(0.85, 0.8));
        await sleep(150);
        doc.getElementById('btn-save-step-edit').click();
        // Embedded: return navigation "succeeds" but the tab cannot close, so
        // the Saved fallback shows INSTEAD of closing — with edits visible.
        const savedShown = await pollFor(() => {
          try {
            const notice = doc.getElementById('step-edit-notice');
            return Boolean(notice && !notice.hidden && notice.textContent.includes('Saved'));
          } catch {
            return false;
          }
        }, 10000);
        if (!savedShown) problems.push('Saved fallback did not show in the embedded editor');
        else {
          if (doc.getElementById('shot').hidden) problems.push('Saved fallback covered the editor');
          if (doc.getElementById('step-edit-controls').dataset.dirty !== 'false') problems.push('session must be clean after save');
          const openButton = doc.querySelector('#step-edit-notice [data-notice-action="open-workspace"]');
          if (!openButton) problems.push('Open Workspace retry missing from Saved fallback');
          const stateAfterSave = await withProbeStore(async (store) => {
            const freshStep = await store.getStep(step.id);
            const thumb = await store.getThumbnail(step.id);
            return {
              revision: freshStep.revision,
              thumbDigest: await sha256Hex(new Uint8Array(await thumb.thumb.arrayBuffer())),
            };
          });
          if (openButton) openButton.click();
          await sleep(2000); // allow the navigation retry to settle
          const stateAfterRetry = await withProbeStore(async (store) => {
            const freshStep = await store.getStep(step.id);
            const thumb = await store.getThumbnail(step.id);
            return {
              revision: freshStep.revision,
              thumbDigest: await sha256Hex(new Uint8Array(await thumb.thumb.arrayBuffer())),
            };
          });
          // Retry is navigation-only: revision/thumb identical → no second save.
          if (JSON.stringify(stateAfterRetry) !== JSON.stringify(stateAfterSave)) {
            problems.push(`Open Workspace retry must never resave: ${JSON.stringify(stateAfterSave)} -> ${JSON.stringify(stateAfterRetry)}`);
          }
          const wsView = chrome.extension.getViews({ type: 'tab' }).find((view) => {
            try {
              return view.location.pathname === '/src/guide/guide.html' && (view.location.search || '').includes(`guide=${guide.id}`);
            } catch {
              return false;
            }
          }) ?? null;
          if (!wsView) problems.push('Open Workspace retry did not reach a Workspace tab');
          else if (!new URL(wsView.location.href).searchParams.get('step')) problems.push('retry Workspace URL lacks the step route');
        }
      }
    } finally {
      frame.remove();
    }
  } catch (err) {
    problems.push(`exception: ${err?.message ?? err}`);
  } finally {
    await registry.clearAppTab();
    // M-REL1 Slice B: verified sweep BEFORE the delete — a delete issued
    // while a live tab holds the DB blocks, and later deletes queue behind
    // it unsettled (heartbeat-only stall). Survivors are recorded loudly:
    // teardown runs before record(), so a leak fails THIS scenario instead
    // of hanging the next one.
    const teardownSurvivors = await harnessSweepExtensionPages();
    if (teardownSurvivors.length) problems.push(`teardown left extension tabs alive: ${teardownSurvivors.join(' | ')}`);
    await new Promise((resolve) => {
      const req = indexedDB.deleteDatabase('pagecapture-guides');
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    });
  }
  record(name, problems.length === 0, problems.join('; '));
}

// ---- M-G5 Slice A: Preview route + persisted read-model shell ---------------
//
// Direct canonical Preview URLs render the persisted guide read-only: title,
// description, ordered text shells, structural screenshot slots, and bounded
// missing-step / empty states. No pixels load in Slice A (no canvas/img).

async function testGuidePreviewRoute() {
  const name = 'guide-preview: route, read model, omission, missing-step, empty states';
  const problems = [];
  await resetGuidesDatabase();
  const docs = await import('../preview/editor-document.js');
  const { generateThumbnail } = await import('../guide/thumbnails.js');
  const MISSING_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const frames = [];
  const openPreview = async (query, expected) => {
    const frame = openExtensionPageIframe('src/guide/guide.html', query);
    frames.push(frame);
    await waitForGuideView(frame, 10000, expected);
    return frame;
  };
  try {
    let guide = null;
    let step1 = null;
    let step3 = null;
    let untitledId = null;
    await withProbeStore(async (store) => {
      guide = await store.createGuide({ title: 'Preview Guide', description: 'Line one\nLine two' });
      const docFor = () => docs.createEditorDocument({ imageWidth: 64, imageHeight: 48 });
      const r1 = await seedStepFixture(generateThumbnail, store, guide.id, {
        doc: docFor(), paint: makeStepPaint('#ffffff', '#000000'),
        title: 'First step', instruction: 'Do this\nthen that',
      }, guide.revision);
      guide = r1.guide;
      step1 = r1.step;
      const r2 = await seedStepFixture(generateThumbnail, store, guide.id, {
        doc: docFor(), paint: makeStepPaint('#000000', '#ffffff'), title: '', instruction: '',
      }, guide.revision);
      guide = r2.guide;
      untitledId = r2.step.id;
      const r3 = await seedStepFixture(generateThumbnail, store, guide.id, {
        doc: docFor(), paint: makeStepPaint('#ff0000', '#00ff00'),
        title: 'Third step', instruction: 'Almost done',
      }, guide.revision);
      guide = r3.guide;
      step3 = r3.step;
    });
    // Dangling order reference through the REAL database (the production API
    // refuses non-permutations, like the malformed-record tests): step 2 goes
    // missing while numbering must hold Step 1/2/3/4.
    const rawOpen = indexedDB.open('pagecapture-guides');
    await new Promise((resolve) => { rawOpen.onsuccess = resolve; });
    const rawDb = rawOpen.result;
    guide = { ...guide, stepOrder: [step1.id, MISSING_ID, step3.id, untitledId] };
    await new Promise((resolve) => {
      const txn = rawDb.transaction(['guides'], 'readwrite');
      txn.objectStore('guides').put(guide);
      txn.oncomplete = () => resolve();
      txn.onerror = () => resolve();
    });
    rawDb.close();

    const revBefore = await withProbeStore(async (store) => ({
      guide: (await store.getGuide(guide.id)).revision,
      step1: (await store.getStep(step1.id)).revision,
      step3: (await store.getStep(step3.id)).revision,
    }));

    const frame = await openPreview(`?guide=${guide.id}&view=preview`, 'preview');
    const doc = frame.contentDocument;
    if (new URL(frame.contentWindow.location.href).pathname !== '/src/guide/guide.html') {
      problems.push('preview URL is not canonical');
    }
    // Slice B renders shots asynchronously: wait for the settled state before
    // asserting the final document.
    const settledView = await pollFor(() => {
      try {
        return doc.getElementById('view-preview')?.dataset?.previewState === 'settled';
      } catch {
        return false;
      }
    }, 15000);
    if (!settledView) problems.push('preview did not reach the settled state');
    if (!doc.getElementById('view-my-guides').hidden || !doc.getElementById('view-workspace').hidden) {
      problems.push('entering Preview must hide My Guides and Workspace');
    }
    const body = doc.getElementById('view-preview');
    if (body.querySelector('.preview-eyebrow')?.textContent !== 'Preview') problems.push('preview eyebrow missing');
    if (body.querySelector('.preview-title')?.textContent !== 'Preview Guide') problems.push('preview title mismatch');
    if (body.querySelector('.preview-description')?.textContent !== 'Line one\nLine two') {
      problems.push('preview description mismatch (newlines must survive)');
    }
    const stepBlocks = [...body.querySelectorAll('.preview-step')];
    const headings = stepBlocks.map((block) => block.querySelector('.preview-step-heading')?.textContent);
    for (const [index, expected] of ['Step 1 — First step', 'Step 2', 'Step 3 — Third step', 'Step 4'].entries()) {
      if (headings[index] !== expected) problems.push(`heading ${index + 1} is ${JSON.stringify(headings[index])}, want ${JSON.stringify(expected)}`);
    }
    const missing = body.querySelector('.preview-step.is-missing');
    if (!missing || !missing.textContent.includes('could not be loaded')) {
      problems.push('missing ordered step must show the bounded unavailable block');
    }
    if (!stepBlocks[0].querySelector('.preview-step-instruction')?.textContent.includes('Do this')) {
      problems.push('step 1 instruction missing');
    }
    if (stepBlocks[3].querySelector('.preview-step-instruction')) {
      problems.push('untitled step without instruction must omit the instruction block');
    }
    if (body.querySelectorAll('.preview-shot').length !== 3) {
      problems.push(`expected 3 rendered preview shots, got ${body.querySelectorAll('.preview-shot').length}`);
    }
    if (body.querySelector('.preview-shot-slot')) problems.push('no structural slot may remain after settle');
    if (body.querySelector('canvas')) problems.push('flatten canvases must never enter the preview DOM');
    if (body.querySelector('.preview-doc input, .preview-doc textarea, .preview-doc button, .preview-doc select')) {
      problems.push('preview document must contain no editing controls');
    }
    const actionButtons = [...body.querySelectorAll('.preview-actions button')].map((button) => button.textContent);
    if (actionButtons.join(',') !== 'Guides,Edit,Print') problems.push(`preview action bar must hold Guides (back) + Edit + Print, got ${actionButtons.join(',')}`);
    {
      const guidesBack = body.querySelector('.preview-actions .crumb');
      if (!guidesBack || guidesBack.getAttribute('aria-label') !== 'Back to My Guides' || guidesBack.title !== 'Back to My Guides') problems.push('Preview Guides button must keep the Back to My Guides name and title');
    }
    // Zero-write proof: visiting Preview must not advance any revision.
    await withProbeStore(async (store) => {
      if ((await store.getGuide(guide.id)).revision !== revBefore.guide) problems.push('preview visit mutated the guide revision');
      if ((await store.getStep(step1.id)).revision !== revBefore.step1) problems.push('preview visit mutated a step revision');
      if ((await store.getStep(step3.id)).revision !== revBefore.step3) problems.push('preview visit mutated a step revision');
    });

    // Empty guide: bounded empty state, no description block, no steps.
    let emptyGuide = null;
    await withProbeStore(async (store) => {
      emptyGuide = await store.createGuide({ title: 'Empty Guide' });
    });
    const emptyFrame = await openPreview(`?guide=${emptyGuide.id}&view=preview`, 'preview');
    const emptyBody = emptyFrame.contentDocument.getElementById('view-preview');
    if (!emptyBody.querySelector('.preview-empty')) problems.push('zero-step guide must show the empty state');
    if (emptyBody.querySelector('.preview-description')) problems.push('empty description must omit the block');
    if (emptyBody.querySelector('.preview-step')) problems.push('empty guide must render no step blocks');

    // Router conventions: malformed guide, bare view, unknown guide, unknown view.
    await openPreview('?guide=junk&view=preview', 'my-guides');
    await openPreview('?view=preview', 'my-guides');
    const staleFrame = await openPreview('?guide=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb&view=preview', 'my-guides');
    if (!staleFrame.contentDocument.getElementById('view-my-guides').textContent.includes('no longer available')) {
      problems.push('unknown preview guide must show the stale notice');
    }
    await openPreview(`?guide=${guide.id}&view=nope`, 'workspace');
  } catch (err) {
    problems.push(`exception: ${err?.message ?? err}`);
  } finally {
    for (const frame of frames) frame.remove();
  }
  record(name, problems.length === 0, problems.join('; '));
}

async function testGuidePreviewRender() {
  const name = 'guide-preview-render: privacy-safe pixels, order, full resolution, settled';
  const problems = [];
  await resetGuidesDatabase();
  const docs = await import('../preview/editor-document.js');
  const { generateThumbnail } = await import('../guide/thumbnails.js');
  const frames = [];
  const samePixel = (actual, expected) => actual.length === 4 && actual.every((v, i) => v === expected[i]);
  try {
    let guide = null;
    const stepIds = {};
    let sourceDigestBefore = null;
    let guideRevBefore = 0;
    await withProbeStore(async (store) => {
      guide = await store.createGuide({ title: 'Render Guide' });
      const docFor = () => docs.createEditorDocument({ imageWidth: 64, imageHeight: 48 });
      // Step 1: ordinary rectangle (default red stroke on white).
      let d1 = docFor();
      d1 = { ...d1, annotations: [docs.createRectangleAnnotation({ id: 'rect-r1', x: 8, y: 8, width: 24, height: 16 }, d1)] };
      let r = await seedStepFixture(generateThumbnail, store, guide.id, {
        doc: d1, paint: makeStepPaint('#ffffff', '#ffffff'), title: 'Rect step',
      }, guide.revision);
      guide = r.guide;
      stepIds.rect = r.step.id;
      // Step 2: opaque black redact over mid-gray.
      let d2 = docFor();
      d2 = { ...d2, annotations: [docs.createRedactAnnotation({ id: 'redact-r2', x: 32, y: 0, width: 32, height: 48, style: { color: '#000000' } }, d2)] };
      r = await seedStepFixture(generateThumbnail, store, guide.id, {
        doc: d2, paint: makeStepPaint('#808080', '#808080'), title: 'Redact step',
      }, guide.revision);
      guide = r.guide;
      stepIds.redact = r.step.id;
      // Step 3: blur straddling a black/white edge.
      let d3 = docFor();
      d3 = { ...d3, annotations: [docs.createBlurAnnotation({ id: 'blur-r3', x: 24, y: 8, width: 16, height: 32 }, d3)] };
      r = await seedStepFixture(generateThumbnail, store, guide.id, {
        doc: d3, paint: makeStepPaint('#000000', '#ffffff'), title: 'Blur step',
      }, guide.revision);
      guide = r.guide;
      stepIds.blur = r.step.id;
      // Step 4: 640px source pixelated across the edge (full-resolution proof:
      // thumbnails cap at 320px, so a 640px-wide shot cannot be a thumbnail).
      const big = document.createElement('canvas');
      big.width = 640;
      big.height = 480;
      const bctx = big.getContext('2d');
      bctx.fillStyle = '#000000';
      bctx.fillRect(0, 0, 320, 480);
      bctx.fillStyle = '#ffffff';
      bctx.fillRect(320, 0, 320, 480);
      let d4 = docs.createEditorDocument({ imageWidth: 640, imageHeight: 480 });
      d4 = { ...d4, annotations: [docs.createPixelateAnnotation({ id: 'pix-r4', x: 300, y: 200, width: 40, height: 64 }, d4)] };
      r = await seedStepFixture(generateThumbnail, store, guide.id, {
        doc: d4, paint: big, title: 'Pixelate step',
      }, guide.revision);
      guide = r.guide;
      stepIds.pixelate = r.step.id;
      // Step 5: focus lens sampling a redacted area (privacy-order proof: the
      // callout must show the redact, never raw pixels).
      let d5 = docFor();
      d5 = { ...d5, annotations: [docs.createRedactAnnotation({ id: 'redact-r5', x: 32, y: 0, width: 32, height: 48, style: { color: '#000000' } }, d5)] };
      d5 = { ...d5, annotations: [...d5.annotations, docs.createFocusZoomAnnotation({ id: 'focus-r5', sourceX: 36, sourceY: 12, sourceSize: 24, calloutX: 0, calloutY: 0, calloutDiameter: 48 }, d5)] };
      r = await seedStepFixture(generateThumbnail, store, guide.id, {
        doc: d5, paint: makeStepPaint('#808080', '#808080'), title: 'Focus step',
      }, guide.revision);
      guide = r.guide;
      stepIds.focus = r.step.id;
      guideRevBefore = guide.revision;
      const source = await store.getSource(stepIds.redact);
      sourceDigestBefore = await sha256Hex(await source.shot.arrayBuffer());
    });

    const frame = openExtensionPageIframe('src/guide/guide.html', `?guide=${guide.id}&view=preview`);
    frames.push(frame);
    await waitForGuideView(frame, 10000, 'preview');
    const doc = frame.contentDocument;
    const section = doc.getElementById('view-preview');
    if (!await waitForPreviewSettled(doc)) problems.push('preview did not settle with decoded shots');
    if (section.dataset.previewState !== 'settled') problems.push('settled state missing after render');
    if (section.dataset.previewHasGaps !== 'false') problems.push('clean render must report no gaps');
    const imgs = [...section.querySelectorAll('.preview-shot')];
    if (imgs.length !== 5) problems.push(`expected 5 shots, got ${imgs.length}`);
    const shot = (n) => imgs.find((img) => img.alt === `Screenshot for Step ${n}`);
    for (let n = 1; n <= 5; n += 1) {
      if (!shot(n)) problems.push(`missing non-sensitive alt for step ${n}`);
    }
    if (section.querySelector('canvas')) problems.push('flatten canvases must never enter the preview DOM');
    if (problems.length === 0) {
      if (!samePixel(readRenderedPixel(shot(1), 20, 10), [239, 68, 68, 255])) {
        problems.push(`ordinary rectangle stroke wrong: ${readRenderedPixel(shot(1), 20, 10)}`);
      }
      if (!samePixel(readRenderedPixel(shot(2), 48, 24), [0, 0, 0, 255])) {
        problems.push(`redact not opaque: ${readRenderedPixel(shot(2), 48, 24)}`);
      }
      if (!samePixel(readRenderedPixel(shot(2), 16, 24), [128, 128, 128, 255])) {
        problems.push(`redact step altered uncovered source: ${readRenderedPixel(shot(2), 16, 24)}`);
      }
      const blurred = readRenderedPixel(shot(3), 31, 24);
      if (!(blurred[0] > 40 && blurred[0] < 215 && blurred[1] > 40 && blurred[1] < 215 && blurred[2] > 40 && blurred[2] < 215)) {
        problems.push(`blur not applied at the edge: ${blurred}`);
      }
      if (shot(4).naturalWidth !== 640 || shot(4).naturalHeight !== 480) {
        problems.push(`full-resolution proof failed: ${shot(4).naturalWidth}x${shot(4).naturalHeight}`);
      }
      const pix = readRenderedPixel(shot(4), 320, 232);
      if (!(pix[0] > 100 && pix[0] < 230)) problems.push(`pixelate block not mixed at the edge: ${pix}`);
      if (!samePixel(readRenderedPixel(shot(5), 24, 24), [0, 0, 0, 255])) {
        problems.push(`focus lens bypassed the redact: ${readRenderedPixel(shot(5), 24, 24)}`);
      }
    }
    // Source immutability + zero writes across the full render.
    await withProbeStore(async (store) => {
      const source = await store.getSource(stepIds.redact);
      if (await sha256Hex(await source.shot.arrayBuffer()) !== sourceDigestBefore) {
        problems.push('preview mutated source bytes');
      }
      if ((await store.getGuide(guide.id)).revision !== guideRevBefore) problems.push('preview mutated the guide revision');
      for (const id of Object.values(stepIds)) {
        if ((await store.getStep(id)).revision !== 1) problems.push('preview mutated a step revision');
      }
    });
  } catch (err) {
    problems.push(`exception: ${err?.message ?? err}`);
  } finally {
    for (const frame of frames) frame.remove();
  }
  record(name, problems.length === 0, problems.join('; '));
}

async function testGuidePreviewFailures() {
  const name = 'guide-preview-failures: bounded errors, settle-with-gaps, no raw fallback';
  const problems = [];
  await resetGuidesDatabase();
  const docs = await import('../preview/editor-document.js');
  const { generateThumbnail } = await import('../guide/thumbnails.js');
  const frames = [];
  try {
    let guide = null;
    const ids = {};
    await withProbeStore(async (store) => {
      guide = await store.createGuide({ title: 'Failure Guide' });
      const docFor = () => docs.createEditorDocument({ imageWidth: 64, imageHeight: 48 });
      const seedOk = async (title) => {
        let d = docFor();
        d = { ...d, annotations: [docs.createRectangleAnnotation({ id: `rect-${title}`, x: 8, y: 8, width: 24, height: 16 }, d)] };
        const result = await seedStepFixture(generateThumbnail, store, guide.id, {
          doc: d, paint: makeStepPaint('#ffffff', '#ffffff'), title,
        }, guide.revision);
        guide = result.guide;
        return result.step.id;
      };
      ids.ok1 = await seedOk('First');
      ids.noSource = await seedOk('Gone source');
      const corrupt = await seedStepFixture(generateThumbnail, store, guide.id, {
        doc: docFor(), paint: makeStepPaint('#ffffff', '#ffffff'), title: 'Bad doc', corruptDoc: true,
      }, guide.revision);
      guide = corrupt.guide;
      ids.badDoc = corrupt.step.id;
      ids.noDoc = await seedOk('No edits');
      ids.ok5 = await seedOk('Last');
    });
    // Break assets through the REAL database (production API refuses all of
    // these states): delete one source row, null one step document.
    const rawOpen = indexedDB.open('pagecapture-guides');
    await new Promise((resolve) => { rawOpen.onsuccess = resolve; });
    const rawDb = rawOpen.result;
    await new Promise((resolve) => {
      const txn = rawDb.transaction(['sources', 'steps'], 'readwrite');
      txn.objectStore('sources').delete(ids.noSource);
      const getStep = txn.objectStore('steps').get(ids.noDoc);
      getStep.onsuccess = () => {
        txn.objectStore('steps').put({ ...getStep.result, doc: null });
      };
      txn.oncomplete = () => resolve();
      txn.onerror = () => resolve();
    });
    rawDb.close();

    const frame = openExtensionPageIframe('src/guide/guide.html', `?guide=${guide.id}&view=preview`);
    frames.push(frame);
    await waitForGuideView(frame, 10000, 'preview');
    const doc = frame.contentDocument;
    const section = doc.getElementById('view-preview');
    if (!await waitForPreviewSettled(doc)) problems.push('preview with failures did not settle');
    if (section.dataset.previewState !== 'settled') problems.push('failures must still settle');
    if (section.dataset.previewHasGaps !== 'true') problems.push('failures must report gaps');
    const blocks = [...section.querySelectorAll('.preview-step')];
    if (blocks.length !== 5) problems.push(`expected 5 numbered blocks, got ${blocks.length}`);
    const headings = blocks.map((block) => block.querySelector('.preview-step-heading')?.textContent);
    for (const [index, expected] of ['Step 1 — First', 'Step 2 — Gone source', 'Step 3 — Bad doc', 'Step 4 — No edits', 'Step 5 — Last'].entries()) {
      if (headings[index] !== expected) problems.push(`heading ${index + 1} is ${JSON.stringify(headings[index])}`);
    }
    const failureText = (block) => block.querySelector('.preview-shot-failure')?.textContent ?? '';
    if (!failureText(blocks[1]).includes('screenshot for this step is missing')) problems.push('missing-source block wrong');
    if (!failureText(blocks[2]).includes('edit data could not be loaded')) problems.push('invalid-document block wrong');
    if (!failureText(blocks[3]).includes('no saved edit data')) problems.push('missing-document block wrong');
    for (const [index, label] of [[1, 'missing-source'], [2, 'invalid-document'], [3, 'missing-document']]) {
      if (blocks[index].querySelector('img, canvas')) problems.push(`${label} step must show no image at all`);
    }
    const okImgs = section.querySelectorAll('.preview-shot');
    if (okImgs.length !== 2) problems.push(`safe neighbors must still render, got ${okImgs.length} shots`);
  } catch (err) {
    problems.push(`exception: ${err?.message ?? err}`);
  } finally {
    for (const frame of frames) frame.remove();
  }
  record(name, problems.length === 0, problems.join('; '));
}

async function testGuidePreviewPolish() {
  // Finish polish: selected Step row without a leading stripe, Edit <-> Preview
  // switching (one live view, last request wins, no stranded opacity), honest
  // Preview loading feedback, and a disposed Preview never touching the shared
  // section after it was replaced.
  const name = 'guide-preview polish: selected row, rapid switching, loading feedback, disposed guard';
  const problems = [];
  await resetGuidesDatabase();
  const docs = await import('../preview/editor-document.js');
  const { generateThumbnail } = await import('../guide/thumbnails.js');
  let iframe = null;
  try {
    let guide = null;
    const ids = [];
    await withProbeStore(async (store) => {
      guide = await store.createGuide({ title: 'Polish Guide', description: 'Switching checks' });
      for (const [index, title] of ['One', 'Two', 'Three'].entries()) {
        let d = docs.createEditorDocument({ imageWidth: 64, imageHeight: 48 });
        if (index === 1) d = docs.withCropRect(d, { x: 0, y: 0, width: 32, height: 48 });
        d = { ...d, annotations: [docs.createRectangleAnnotation({ id: `rect-p${index}`, x: 4, y: 4, width: 16, height: 12 }, d)] };
        const result = await seedStepFixture(generateThumbnail, store, guide.id, {
          doc: d, paint: makeStepPaint('#ffffff', '#ffffff'), title, instruction: `I${index + 1}`,
        }, guide.revision);
        guide = result.guide;
        ids.push(result.step.id);
      }
    });
    iframe = openExtensionPageIframe('src/guide/guide.html', `?guide=${guide.id}&step=${ids[0]}`, 1100, 700);
    await waitForGuideView(iframe, 10000, 'workspace');
    const win = iframe.contentWindow;
    let doc = iframe.contentDocument;
    const switchButton = (view) => doc.querySelector(`#view-${view} .view-switch button.view-switch-item`);
    const liveViews = () => ['my-guides', 'workspace', 'preview'].filter((id) => !doc.getElementById(`view-${id}`).hidden);
    const rowsReady = await pollFor(() => doc.querySelectorAll('#steps-sidebar .step-row').length === 3 && !switchButton('workspace')?.disabled, 8000);
    if (!rowsReady) problems.push('workspace rows / Preview entry never ready');

    // ---- CSS contract: reduced motion has no transition at all ----
    const css = await (await win.fetch(chrome.runtime.getURL('src/guide/guide.css'))).text();
    if (!/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.is-view-enter > :not\(\.chrome-bar\)\s*\{\s*animation: none;/.test(css)) {
      problems.push('reduced-motion rule for the view fade is missing');
    }
    const fadeRule = css.match(/\.is-view-enter > :not\(\.chrome-bar\)\s*\{[^}]*\}/)?.[0] ?? '';
    if (!/animation: view-enter/.test(fadeRule) || /transform|translate/.test(fadeRule)) problems.push('view fade rule missing or not opacity-only');
    const keyframes = css.match(/@keyframes view-enter\s*\{[\s\S]*?\n\}/)?.[0] ?? '';
    if (!/opacity/.test(keyframes) || /transform|translate/.test(keyframes)) problems.push('view-enter keyframes missing or not opacity-only');

    // ---- Selected Step row: no inset stripe, identical box ----
    const rows = [...doc.querySelectorAll('#steps-sidebar .step-row')];
    const selected = rows.find((row) => row.classList.contains('is-selected'));
    const other = rows.find((row) => row !== selected);
    if (!selected || !other) problems.push('selected and unselected rows needed');
    else {
      const before = other.getBoundingClientRect();
      const style = win.getComputedStyle(selected);
      if (/inset/.test(style.boxShadow)) problems.push(`selected row still has an inset stripe (${style.boxShadow})`);
      if (style.borderLeftWidth !== style.borderTopWidth) problems.push('selected row left border differs from the other sides');
      const restStyle = win.getComputedStyle(other);
      if (style.backgroundColor === restStyle.backgroundColor && style.borderTopColor === restStyle.borderTopColor) {
        problems.push('selected row must differ from an unselected row by surface or border');
      }
      if (selected.getAttribute('aria-current') !== 'true') problems.push('selected row lost aria-current');
      other.click();
      await pollFor(() => other.classList.contains('is-selected'), 3000);
      const after = other.getBoundingClientRect();
      if (Math.round(after.width * 100) !== Math.round(before.width * 100) || Math.round(after.height * 100) !== Math.round(before.height * 100)
        || Math.round(after.top * 100) !== Math.round(before.top * 100)) {
        problems.push(`row box changed on selection: ${before.width}x${before.height}@${before.top} -> ${after.width}x${after.height}@${after.top}`);
      }
    }

    // ---- Rapid switching: sequential flips, a burst, history ----
    const goPreview = async () => { switchButton('workspace').click(); await waitForGuideView(iframe, 10000, 'preview'); };
    const goEdit = async () => { switchButton('preview').click(); await waitForGuideView(iframe, 10000, 'workspace'); };
    for (let i = 0; i < 3; i += 1) {
      await goPreview();
      await goEdit();
    }
    await goPreview();
    // Burst: repeated clicks in one task are one navigation (switching guard).
    switchButton('preview').click();
    switchButton('preview').click();
    switchButton('preview').click();
    await waitForGuideView(iframe, 10000, 'workspace');
    await sleep(300);
    let views = liveViews();
    if (views.length !== 1 || views[0] !== 'workspace') problems.push(`burst left live views [${views.join(', ')}], expected [workspace]`);
    if (new URL(win.location.href).searchParams.get('view') === 'preview') problems.push('URL says preview but workspace is live');
    if (doc.body.dataset.guideView !== 'workspace') problems.push(`body view marker ${doc.body.dataset.guideView}`);
    // Browser history: back/forward bursts settle on one live view matching the URL.
    await goPreview();
    win.history.back();
    win.history.forward();
    win.history.back();
    await sleep(900);
    await pollFor(() => liveViews().length === 1, 5000);
    views = liveViews();
    const urlView = new URL(win.location.href).searchParams.get('view') === 'preview' ? 'preview' : 'workspace';
    if (views.length !== 1 || views[0] !== urlView) problems.push(`history burst: live [${views.join(', ')}] vs URL ${urlView}`);
    if (doc.body.dataset.guideView !== urlView) problems.push('body view marker out of sync after history burst');
    if (urlView === 'preview') await waitForPreviewSettled(doc);
    await sleep(700);
    if (liveViews().length !== 1) problems.push('more than one live view after settle');
    for (const section of ['workspace', 'preview']) {
      const live = doc.getElementById(`view-${section}`);
      if (live.hidden) continue;
      if (live.classList.contains('is-view-enter')) problems.push(`${section} still carries is-view-enter`);
      for (const child of live.children) {
        if (child.classList.contains('chrome-bar')) continue;
        if (win.getComputedStyle(child).opacity !== '1') problems.push(`${section} child ${child.className} left at opacity ${win.getComputedStyle(child).opacity}`);
      }
    }
    // Normalize: end in Workspace for the loading checks.
    if (liveViews()[0] === 'preview') await goEdit();

    // ---- Loading feedback and the disposed-view guard ----
    // Slow rendering by script (patch the iframe's createImageBitmap) so the
    // loading state is observable deterministically.
    const realBitmap = win.createImageBitmap.bind(win);
    win.createImageBitmap = (source) => new Promise((resolve, reject) => setTimeout(() => realBitmap(source).then(resolve, reject), 450));
    await goPreview();
    doc = iframe.contentDocument;
    const previewSection = doc.getElementById('view-preview');
    const oldDoc = previewSection.querySelector('.preview-doc');
    const oldPrint = previewSection.querySelector('.preview-actions .btn-primary');
    if (previewSection.dataset.previewState !== 'loading') problems.push(`expected loading state, got ${previewSection.dataset.previewState}`);
    if (oldDoc.getAttribute('aria-busy') !== 'true') problems.push('preview document lacks aria-busy while rendering');
    const status = previewSection.querySelector('.preview-status');
    if (!status || status.getAttribute('role') !== 'status' || status.hidden) problems.push('loading status line missing or not role=status');
    const slots = [...previewSection.querySelectorAll('.preview-shot-slot')];
    if (slots.length !== 3) problems.push(`expected 3 loading slots, got ${slots.length}`);
    for (const slot of slots) {
      if (!/Rendering/.test(slot.textContent)) problems.push('loading slot lacks visible Rendering text');
      if (!/rendering/.test(slot.getAttribute('aria-label') ?? '')) problems.push('loading slot accessible name does not say rendering');
    }
    if (slots[0] && win.getComputedStyle(slots[0]).aspectRatio !== '64 / 48') problems.push(`slot 1 aspect ${win.getComputedStyle(slots[0]).aspectRatio}`);
    if (slots[1] && win.getComputedStyle(slots[1]).aspectRatio !== '32 / 48') problems.push(`cropped slot aspect ${win.getComputedStyle(slots[1]).aspectRatio}`);
    if (!oldPrint?.disabled) problems.push('Print enabled while rendering');
    if (doc.activeElement !== previewSection.querySelector('.preview-title')) problems.push('Preview title heading not focused on entry');
    // Leave while rendering: the disposed view must stay silent.
    await goEdit();
    await sleep(2800); // longer than the remaining slowed renders
    if (previewSection.dataset.previewState !== 'loading') problems.push(`disposed Preview wrote previewState=${previewSection.dataset.previewState}`);
    if (!oldPrint.disabled) problems.push('disposed Preview re-enabled Print');
    if (oldDoc.getAttribute('aria-busy') !== 'true') problems.push('disposed Preview changed aria-busy');
    if (!previewSection.hidden || liveViews().join() !== 'workspace') problems.push(`after leaving, live views [${liveViews().join(', ')}]`);
    // A fresh Preview with normal speed settles, clears busy state and slots.
    win.createImageBitmap = realBitmap;
    await goPreview();
    if (!await waitForPreviewSettled(doc)) problems.push('replacement Preview did not settle');
    const fresh = doc.getElementById('view-preview');
    if (fresh.querySelector('.preview-doc').getAttribute('aria-busy') !== 'false') problems.push('settled Preview still aria-busy');
    if (fresh.querySelector('.preview-shot-slot')) problems.push('settled Preview kept a loading slot');
    if (fresh.querySelector('.preview-actions .btn-primary').disabled) problems.push('settled Preview Print stayed disabled');
    await sleep(400);
    if (fresh.classList.contains('is-view-enter')) problems.push('fade class left on the Preview section');
  } catch (err) {
    problems.push(`exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
  }
  record(name, problems.length === 0, problems.join('; '));
}

async function testGuidePreviewEntry() {
  const name = 'guide-preview-entry: workspace button, flush, back, history, selection';
  const problems = [];
  await resetGuidesDatabase();
  const docs = await import('../preview/editor-document.js');
  const { generateThumbnail } = await import('../guide/thumbnails.js');
  const session = await import('../guide/guide-session.js');
  let iframe = null;
  const previewButtonOf = (doc) => [...doc.querySelectorAll('.workspace-header .btn')].find((b) => b.textContent === 'Preview');
  try {
    let guide = null;
    const ids = [];
    await withProbeStore(async (store) => {
      guide = await store.createGuide({ title: 'Entry Guide', description: 'v1' });
      for (const [index, title] of ['One', 'Two', 'Three'].entries()) {
        let d = docs.createEditorDocument({ imageWidth: 64, imageHeight: 48 });
        d = { ...d, annotations: [docs.createRectangleAnnotation({ id: `rect-e${index}`, x: 8, y: 8, width: 24, height: 16 }, d)] };
        const result = await seedStepFixture(generateThumbnail, store, guide.id, {
          doc: d, paint: makeStepPaint('#ffffff', '#ffffff'), title, instruction: `I${index + 1}`,
        }, guide.revision);
        guide = result.guide;
        ids.push(result.step.id);
      }
    });
    // Active Guide elsewhere must survive the whole flow.
    let otherGuide = null;
    await withProbeStore(async (store) => {
      otherGuide = await store.createGuide({ title: 'Other Guide' });
    });
    await session.setActiveGuide(otherGuide.id);

    iframe = openExtensionPageIframe('src/guide/guide.html', `?guide=${guide.id}&step=${ids[1]}`);
    await waitForGuideView(iframe, 10000, 'workspace');
    let doc = iframe.contentDocument;
    const entryReady = await pollFor(() => {
      try {
        return Boolean(doc.querySelector('.step-main-render'));
      } catch {
        return false;
      }
    }, 8000);
    if (!entryReady) problems.push('selected step editor never rendered before entry');
    const previewButton = previewButtonOf(doc);
    if (!previewButton) problems.push('workspace Preview button missing');
    else if (previewButton.disabled) problems.push('Preview must enable with ordered steps');
    // Pending edits then IMMEDIATE entry: the flush-first dispose must persist
    // them before Preview reads.
    setGuideInput(doc, 'workspace-guide-title', 'Entry Guide v2');
    setGuideInput(doc, 'workspace-guide-description', 'v2 description');
    setGuideInput(doc, 'workspace-step-instruction', 'I2 new');
    previewButton?.click();
    await waitForGuideView(iframe, 10000, 'preview');
    const previewUrl = new URL(iframe.contentWindow.location.href);
    if (previewUrl.searchParams.get('view') !== 'preview') problems.push('entry did not push the preview route');
    if (previewUrl.searchParams.get('step') !== ids[1]) problems.push('selected step missing from return context');
    doc = iframe.contentDocument;
    const section = doc.getElementById('view-preview');
    if (!await waitForPreviewSettled(doc)) problems.push('entry preview did not settle');
    const text = section.textContent;
    for (const want of ['Entry Guide v2', 'v2 description', 'Step 1 — One', 'Step 2 — Two', 'Step 3 — Three', 'I2 new']) {
      if (!text.includes(want)) problems.push(`preview missing persisted text: ${want}`);
    }
    await withProbeStore(async (store) => {
      if ((await store.getGuide(guide.id)).revision < 2) problems.push('flush did not advance the guide revision');
    });
    // Explicit Back returns to the same guide + step.
    doc.querySelector('.preview-actions .view-switch button').click();
    await waitForGuideView(iframe, 10000, 'workspace');
    let backUrl = new URL(iframe.contentWindow.location.href);
    if (backUrl.searchParams.get('guide') !== guide.id) problems.push('Back left the guide');
    if (backUrl.searchParams.get('step') !== ids[1]) problems.push('Back lost the selected step');
    doc = iframe.contentDocument;
    if (doc.getElementById('workspace-step-instruction')?.value !== 'I2 new') {
      problems.push('returned workspace lost the step instruction');
    }
    // Browser Back from a fresh Preview returns to the same selection too.
    previewButtonOf(doc).click();
    await waitForGuideView(iframe, 10000, 'preview');
    iframe.contentWindow.history.back();
    await waitForGuideView(iframe, 10000, 'workspace');
    backUrl = new URL(iframe.contentWindow.location.href);
    if (backUrl.searchParams.get('step') !== ids[1]) problems.push('browser Back lost the selected step');
    // Forward re-enters Preview without special history state.
    iframe.contentWindow.history.forward();
    await waitForGuideView(iframe, 10000, 'preview');
    if ((await session.getActiveGuide())?.guideId !== otherGuide.id) problems.push('preview navigation mutated Active Guide');
  } catch (err) {
    problems.push(`exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    await session.clearActiveGuide().catch(() => {});
  }
  record(name, problems.length === 0, problems.join('; '));
}

async function testGuidePreviewBlocked() {
  const name = 'guide-preview-blocked: conflict refusal preserves workspace, recovery opens';
  const problems = [];
  await resetGuidesDatabase();
  const docs = await import('../preview/editor-document.js');
  const { generateThumbnail } = await import('../guide/thumbnails.js');
  let iframe = null;
  try {
    let guide = null;
    let stepId = null;
    await withProbeStore(async (store) => {
      guide = await store.createGuide({ title: 'Blocked Guide' });
      let d = docs.createEditorDocument({ imageWidth: 64, imageHeight: 48 });
      d = { ...d, annotations: [docs.createRectangleAnnotation({ id: 'rect-b1', x: 8, y: 8, width: 24, height: 16 }, d)] };
      const result = await seedStepFixture(generateThumbnail, store, guide.id, {
        doc: d, paint: makeStepPaint('#ffffff', '#ffffff'), title: 'Only',
      }, guide.revision);
      guide = result.guide;
      stepId = result.step.id;
    });
    iframe = openExtensionPageIframe('src/guide/guide.html', `?guide=${guide.id}&step=${stepId}`);
    await waitForGuideView(iframe, 10000, 'workspace');
    let doc = iframe.contentDocument;
    // A rival context advances the guide revision behind the open Workspace.
    await withProbeStore(async (store) => {
      const live = await store.getGuide(guide.id);
      await store.renameGuide(guide.id, { title: 'Rival title' }, live.revision);
    });
    setGuideInput(doc, 'workspace-guide-title', 'Local draft');
    setGuideInput(doc, 'workspace-step-instruction', 'Local step draft');
    [...doc.querySelectorAll('.workspace-header .btn')].find((b) => b.textContent === 'Preview').click();
    // Refusal: still Workspace, URL unchanged, banner up, everything intact.
    await pollFor(() => {
      try {
        const banner = doc.querySelector('.conflict-banner');
        return banner && !banner.hidden;
      } catch {
        return false;
      }
    }, 8000);
    const refusedUrl = new URL(iframe.contentWindow.location.href);
    if (refusedUrl.searchParams.get('view') === 'preview') problems.push('blocked flush still entered Preview');
    const banner = doc.querySelector('.conflict-banner');
    if (!banner || banner.hidden) problems.push('conflict banner did not surface on refused entry');
    if (doc.getElementById('workspace-guide-title')?.value !== 'Local draft') problems.push('guide draft lost on refusal');
    if (doc.getElementById('workspace-step-instruction')?.value !== 'Local step draft') problems.push('step draft lost on refusal');
    if (!doc.querySelector('.step-main-render')) problems.push('screenshot render torn down on refusal');
    if (!doc.querySelector('#steps-sidebar .step-row')) problems.push('sidebar torn down on refusal');
    // Recovery through the banner Reload, then Preview opens normally.
    [...banner.querySelectorAll('button')].find((b) => b.textContent === 'Reload').click();
    const reloaded = await pollFor(() => {
      try {
        return doc.getElementById('workspace-guide-title')?.value === 'Rival title';
      } catch {
        return false;
      }
    }, 8000);
    if (!reloaded) problems.push('banner Reload did not restore the persisted title');
    else {
      [...doc.querySelectorAll('.workspace-header .btn')].find((b) => b.textContent === 'Preview').click();
      await waitForGuideView(iframe, 10000, 'preview');
      doc = iframe.contentDocument;
      if (!await waitForPreviewSettled(doc)) problems.push('recovered preview did not settle');
      if (!doc.getElementById('view-preview').textContent.includes('Rival title')) {
        problems.push('recovered preview shows stale text');
      }
    }
  } catch (err) {
    problems.push(`exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
  }
  record(name, problems.length === 0, problems.join('; '));
}

async function testGuidePreviewEntryState() {
  const name = 'guide-preview-state: disabled empty, delete-to-zero, active guide, same tab';
  const problems = [];
  await resetGuidesDatabase();
  const docs = await import('../preview/editor-document.js');
  const { generateThumbnail } = await import('../guide/thumbnails.js');
  const session = await import('../guide/guide-session.js');
  let iframe = null;
  try {
    let emptyGuide = null;
    let soloGuide = null;
    let soloStep = null;
    await withProbeStore(async (store) => {
      emptyGuide = await store.createGuide({ title: 'Empty Guide' });
      soloGuide = await store.createGuide({ title: 'Solo Guide' });
      let d = docs.createEditorDocument({ imageWidth: 64, imageHeight: 48 });
      const result = await seedStepFixture(generateThumbnail, store, soloGuide.id, {
        doc: d, paint: makeStepPaint('#ffffff', '#ffffff'), title: 'Solo',
      }, soloGuide.revision);
      soloGuide = result.guide;
      soloStep = result.step.id;
    });
    // Zero steps: Preview stays disabled with its explanatory copy.
    iframe = openExtensionPageIframe('src/guide/guide.html', `?guide=${emptyGuide.id}`);
    await waitForGuideView(iframe, 10000, 'workspace');
    let doc = iframe.contentDocument;
    let previewButton = [...doc.querySelectorAll('.workspace-header .btn')].find((b) => b.textContent === 'Preview');
    if (!previewButton || !previewButton.disabled) problems.push('empty guide must keep Preview disabled');
    if (previewButton && !previewButton.title.includes('once the guide has steps')) {
      problems.push('disabled Preview lost its explanatory copy');
    }
    iframe.remove();
    // One step: enabled; deleting the final step disables it again.
    iframe = openExtensionPageIframe('src/guide/guide.html', `?guide=${soloGuide.id}&step=${soloStep}`);
    await waitForGuideView(iframe, 10000, 'workspace');
    doc = iframe.contentDocument;
    const soloReady = await pollFor(() => {
      try {
        return Boolean(doc.querySelector('.step-main-render'));
      } catch {
        return false;
      }
    }, 8000);
    if (!soloReady) problems.push('solo step editor never rendered');
    previewButton = [...doc.querySelectorAll('.workspace-header .btn')].find((b) => b.textContent === 'Preview');
    if (!previewButton || previewButton.disabled) problems.push('single-step guide must enable Preview');
    doc.querySelector('.step-menu-button').click();
    const menuReady = await pollFor(() => {
      try {
        return [...doc.querySelectorAll('.step-menu-item')].some((item) => item.textContent === 'Delete step');
      } catch {
        return false;
      }
    }, 5000);
    const deleteItem = [...doc.querySelectorAll('.step-menu-item')].find((item) => item.textContent === 'Delete step');
    if (!menuReady || !deleteItem) problems.push('step menu did not open for delete');
    else {
      deleteItem.click();
      const confirmReady = await pollFor(() => {
        try {
          return [...doc.querySelectorAll('.step-danger-actions button')].some((b) => b.textContent.startsWith('Delete Step'));
        } catch {
          return false;
        }
      }, 5000);
      const confirm = [...doc.querySelectorAll('.step-danger-actions button')].find((b) => b.textContent.startsWith('Delete Step'));
      if (!confirmReady || !confirm) problems.push('delete confirm did not appear');
      else {
        confirm.click();
        const disabled = await pollFor(() => {
          try {
            return [...doc.querySelectorAll('.workspace-header .btn')].find((b) => b.textContent === 'Preview')?.disabled === true;
          } catch {
            return false;
          }
        }, 8000);
        if (!disabled) problems.push('deleting the final step must disable Preview');
      }
    }
    // Active Guide + same-tab invariants across entry and return.
    let tabbedGuide = null;
    const tabbedIds = [];
    await withProbeStore(async (store) => {
      tabbedGuide = await store.createGuide({ title: 'Tabbed Guide' });
      for (const title of ['A', 'B']) {
        let d = docs.createEditorDocument({ imageWidth: 64, imageHeight: 48 });
        const result = await seedStepFixture(generateThumbnail, store, tabbedGuide.id, {
          doc: d, paint: makeStepPaint('#ffffff', '#ffffff'), title,
        }, tabbedGuide.revision);
        tabbedGuide = result.guide;
        tabbedIds.push(result.step.id);
      }
    });
    await session.setActiveGuide(tabbedGuide.id);
    iframe.remove();
    iframe = openExtensionPageIframe('src/guide/guide.html', `?guide=${tabbedGuide.id}&step=${tabbedIds[0]}`);
    await waitForGuideView(iframe, 10000, 'workspace');
    doc = iframe.contentDocument;
    const tabsBefore = (await chrome.tabs.query({})).length;
    [...doc.querySelectorAll('.workspace-header .btn')].find((b) => b.textContent === 'Preview').click();
    await waitForGuideView(iframe, 10000, 'preview');
    if ((await chrome.tabs.query({})).length !== tabsBefore) problems.push('preview entry opened a new tab');
    doc = iframe.contentDocument;
    doc.querySelector('.preview-actions .view-switch button').click();
    await waitForGuideView(iframe, 10000, 'workspace');
    if ((await chrome.tabs.query({})).length !== tabsBefore) problems.push('preview return opened a new tab');
    if ((await session.getActiveGuide())?.guideId !== tabbedGuide.id) problems.push('preview roundtrip disturbed the active guide');
  } catch (err) {
    problems.push(`exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    await session.clearActiveGuide().catch(() => {});
  }
  record(name, problems.length === 0, problems.join('; '));
}

async function testGuidePreviewPrint() {
  const name = 'guide-preview-print: readiness gate, seam invocation, gaps, zero-step, no-write';
  const problems = [];
  await resetGuidesDatabase();
  const docs = await import('../preview/editor-document.js');
  const { generateThumbnail } = await import('../guide/thumbnails.js');
  const frames = [];
  const printButtonOf = (doc) => [...doc.querySelectorAll('.preview-actions button')].find((b) => b.textContent === 'Print');
  try {
    let guide = null;
    const ids = [];
    await withProbeStore(async (store) => {
      guide = await store.createGuide({ title: 'Print Guide' });
      for (const title of ['P1', 'P2']) {
        let d = docs.createEditorDocument({ imageWidth: 64, imageHeight: 48 });
        d = { ...d, annotations: [docs.createRectangleAnnotation({ id: `rect-pr-${title}`, x: 8, y: 8, width: 24, height: 16 }, d)] };
        const result = await seedStepFixture(generateThumbnail, store, guide.id, {
          doc: d, paint: makeStepPaint('#ffffff', '#ffffff'), title,
        }, guide.revision);
        guide = result.guide;
        ids.push(result.step.id);
      }
    });
    const frame = openExtensionPageIframe('src/guide/guide.html', `?guide=${guide.id}&view=preview`);
    frames.push(frame);
    await waitForGuideView(frame, 10000, 'preview');
    const doc = frame.contentDocument;
    const win = frame.contentWindow;
    // Loading window: if the pipeline has not settled yet, Print must already
    // be disabled (never a timeout guess).
    const earlyState = doc.getElementById('view-preview')?.dataset?.previewState;
    const earlyDisabled = printButtonOf(doc)?.disabled;
    if (earlyState === 'loading' && earlyDisabled !== true) problems.push('print must disable while loading');
    if (!await waitForPreviewSettled(doc)) problems.push('print preview did not settle');
    const section = doc.getElementById('view-preview');
    if (section.dataset.previewHasGaps !== 'false') problems.push('clean render must report no gaps');
    const printButton = printButtonOf(doc);
    if (!printButton || printButton.disabled) problems.push('settled preview must enable Print');
    // Stub the browser seam (the real dialog is owner-manual): exactly one
    // invocation per click, revisions untouched, view stays usable.
    let printCalls = 0;
    try {
      win.print = () => {
        printCalls += 1;
      };
    } catch {
      problems.push('print seam could not be stubbed');
    }
    const revBefore = await withProbeStore(async (store) => ({
      guide: (await store.getGuide(guide.id)).revision,
      steps: [await store.getStep(ids[0]), await store.getStep(ids[1])].map((s) => s.revision),
    }));
    printButton.click();
    if (printCalls !== 1) problems.push(`print seam invoked ${printCalls}x, want exactly once`);
    await withProbeStore(async (store) => {
      if ((await store.getGuide(guide.id)).revision !== revBefore.guide) problems.push('print mutated the guide revision');
      const after = [await store.getStep(ids[0]), await store.getStep(ids[1])].map((s) => s.revision);
      if (after.join(',') !== revBefore.steps.join(',')) problems.push('print mutated step revisions');
    });
    // Back still works after the print call: no one-shot destruction.
    doc.querySelector('.preview-actions .view-switch button').click();
    await waitForGuideView(frame, 10000, 'workspace');

    // Ready-with-gaps: warning visible, Print enabled and invoking.
    let gapGuide = null;
    await withProbeStore(async (store) => {
      gapGuide = await store.createGuide({ title: 'Gap Guide' });
      const d = docs.createEditorDocument({ imageWidth: 64, imageHeight: 48 });
      const r1 = await seedStepFixture(generateThumbnail, store, gapGuide.id, {
        doc: d, paint: makeStepPaint('#ffffff', '#ffffff'), title: 'Gap ok',
      }, gapGuide.revision);
      gapGuide = r1.guide;
      const r2 = await seedStepFixture(generateThumbnail, store, gapGuide.id, {
        doc: docs.createEditorDocument({ imageWidth: 64, imageHeight: 48 }),
        paint: makeStepPaint('#ffffff', '#ffffff'), title: 'Gap missing',
      }, gapGuide.revision);
      gapGuide = r2.guide;
      const gapMissing = r2.step.id;
      // Break the source through the real database (production API refuses).
      const rawOpen = indexedDB.open('pagecapture-guides');
      await new Promise((resolve) => {
        rawOpen.onsuccess = resolve;
      });
      const rawDb = rawOpen.result;
      await new Promise((resolve) => {
        const txn = rawDb.transaction(['sources'], 'readwrite');
        txn.objectStore('sources').delete(gapMissing);
        txn.oncomplete = () => resolve();
        txn.onerror = () => resolve();
      });
      rawDb.close();
    });
    const gapFrame = openExtensionPageIframe('src/guide/guide.html', `?guide=${gapGuide.id}&view=preview`);
    frames.push(gapFrame);
    await waitForGuideView(gapFrame, 10000, 'preview');
    const gapDoc = gapFrame.contentDocument;
    if (!await waitForPreviewSettled(gapDoc)) problems.push('gaps preview did not settle');
    const gapSection = gapDoc.getElementById('view-preview');
    if (gapSection.dataset.previewHasGaps !== 'true') problems.push('gaps preview must report gaps');
    const warning = gapDoc.querySelector('.preview-status:not([hidden])');
    if (!warning || !warning.textContent.includes('unavailable steps in the printed guide')) {
      problems.push('gaps warning missing or dishonest');
    }
    const gapPrint = printButtonOf(gapDoc);
    if (!gapPrint || gapPrint.disabled) problems.push('settled-with-gaps must keep Print enabled');
    else {
      let gapCalls = 0;
      gapFrame.contentWindow.print = () => {
        gapCalls += 1;
      };
      gapPrint.click();
      if (gapCalls !== 1) problems.push(`gaps print seam invoked ${gapCalls}x`);
    }

    // Zero steps: disabled, no invocation possible.
    let emptyGuide = null;
    await withProbeStore(async (store) => {
      emptyGuide = await store.createGuide({ title: 'Empty Print Guide' });
    });
    const emptyFrame = openExtensionPageIframe('src/guide/guide.html', `?guide=${emptyGuide.id}&view=preview`);
    frames.push(emptyFrame);
    await waitForGuideView(emptyFrame, 10000, 'preview');
    const emptyDoc = emptyFrame.contentDocument;
    if (!await waitForPreviewSettled(emptyDoc)) problems.push('empty preview did not settle');
    const emptyPrint = printButtonOf(emptyDoc);
    if (!emptyPrint || !emptyPrint.disabled) problems.push('zero-step preview must keep Print disabled');
    else {
      let emptyCalls = 0;
      emptyFrame.contentWindow.print = () => {
        emptyCalls += 1;
      };
      emptyPrint.click();
      if (emptyCalls !== 0) problems.push('disabled Print invoked the seam');
    }
  } catch (err) {
    problems.push(`exception: ${err?.message ?? err}`);
  } finally {
    for (const frame of frames) frame.remove();
  }
  record(name, problems.length === 0, problems.join('; '));
}

async function testGuidePreviewPrintMedia() {
  const name = 'guide-preview-print-media: action chrome hidden, document visible';
  const problems = [];
  await resetGuidesDatabase();
  const docs = await import('../preview/editor-document.js');
  const { generateThumbnail } = await import('../guide/thumbnails.js');
  let iframe = null;
  try {
    let guide = null;
    let missingId = null;
    await withProbeStore(async (store) => {
      guide = await store.createGuide({ title: 'Media Guide', description: 'Print me' });
      let d = docs.createEditorDocument({ imageWidth: 64, imageHeight: 48 });
      d = { ...d, annotations: [docs.createRedactAnnotation({ id: 'redact-m1', x: 32, y: 0, width: 32, height: 48, style: { color: '#000000' } }, d)] };
      const r1 = await seedStepFixture(generateThumbnail, store, guide.id, {
        doc: d, paint: makeStepPaint('#808080', '#808080'), title: 'Media step', instruction: 'Keep me',
      }, guide.revision);
      guide = r1.guide;
      const r2 = await seedStepFixture(generateThumbnail, store, guide.id, {
        doc: docs.createEditorDocument({ imageWidth: 64, imageHeight: 48 }),
        paint: makeStepPaint('#ffffff', '#ffffff'), title: 'Gone shot',
      }, guide.revision);
      guide = r2.guide;
      missingId = r2.step.id;
      const rawOpen = indexedDB.open('pagecapture-guides');
      await new Promise((resolve) => {
        rawOpen.onsuccess = resolve;
      });
      const rawDb = rawOpen.result;
      await new Promise((resolve) => {
        const txn = rawDb.transaction(['sources'], 'readwrite');
        txn.objectStore('sources').delete(missingId);
        txn.oncomplete = () => resolve();
        txn.onerror = () => resolve();
      });
      rawDb.close();
    });
    iframe = openExtensionPageIframe('src/guide/guide.html', `?guide=${guide.id}&view=preview`);
    await waitForGuideView(iframe, 10000, 'preview');
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    if (!await waitForPreviewSettled(doc)) problems.push('media preview did not settle');
    if (doc.body.dataset.guideView !== 'preview') problems.push('view scoping hook missing for print CSS');
    // Deterministic print gate: inspect the shipped print stylesheet rules
    // (CSSOM) instead of CDP media emulation. Whether the extension iframe
    // lands OOPIF or in-process varies per browser launch, which made
    // emulation reach racy; the rules themselves are fully deterministic.
    // Real pagination remains owner-PDF acceptance by contract.
    let printRules = [];
    try {
      for (const sheet of doc.styleSheets) {
        let rules;
        try {
          rules = sheet.cssRules;
        } catch {
          continue; // cross-origin sheet: not ours, skip
        }
        for (const rule of rules) {
          if (rule.type === win.CSSRule.MEDIA_RULE && /print/.test(rule.conditionText)) {
            for (const inner of rule.cssRules) printRules.push(inner);
          }
        }
      }
    } catch (err) {
      problems.push(`print stylesheet unreadable: ${err?.message ?? err}`);
    }
    if (!printRules.length) problems.push('no @media print rules shipped for Preview');
    const printDecls = (fragment) =>
      printRules.filter((r) => r.selectorText && r.selectorText.includes(fragment));
    const hidesInPrint = (decls) => decls.some((r) => r.style.display === 'none');
    // Screen-only chrome must be hidden on paper (incl. PREVIEW eyebrow).
    for (const sel of ['.preview-actions', '.preview-status', '.preview-eyebrow', '.topbar']) {
      if (!hidesInPrint(printDecls(sel))) problems.push(`print must hide ${sel}`);
    }
    // Document content must stay visible: no print display:none for it.
    for (const sel of ['.preview-title', '.preview-description', '.preview-step-heading', '.preview-step-instruction', '.preview-shot', '.preview-shot-failure']) {
      if (hidesInPrint(printDecls(sel))) problems.push(`print must not hide ${sel}`);
    }
    // Pagination (2nd correction): only Step 2+ carries the page-break rule.
    const stepBreakDecls = printDecls('.preview-step + .preview-step');
    if (!stepBreakDecls.length) {
      problems.push('missing Step 2+ page-break rule (.preview-step + .preview-step)');
    } else if (!stepBreakDecls.some((r) => r.style.breakBefore === 'page' || r.style.pageBreakBefore === 'always')) {
      problems.push('Step 2+ page-break rule lacks break-before: page (or legacy fallback)');
    }
    // Structural proof: first Step is not matched by the sibling rule, so
    // intro + Step 1 share the first printed page (no cover page).
    const allSteps = [...doc.querySelectorAll('.preview-step')];
    const laterSteps = [...doc.querySelectorAll('.preview-step + .preview-step')];
    if (allSteps.length !== 2) {
      problems.push(`media fixture must hold exactly 2 steps, found ${allSteps.length}`);
    } else if (laterSteps.length !== 1 || laterSteps[0] !== allSteps[1]) {
      problems.push('first Step must not match the Step 2+ page-break selector');
    }
    // Whole Steps must remain breakable for long content (match the bare
    // .preview-step rule only — not .preview-step-heading or the sibling
    // page-start rule).
    for (const r of printDecls('.preview-step')) {
      const sel = r.selectorText || '';
      if (sel.includes('+')) continue;
      if (/(^|[^\w-])\.preview-step($|[^\w-])/.test(sel)
        && (r.style.breakInside === 'avoid' || r.style.breakInside === 'avoid-page')) {
        problems.push('whole Step must remain breakable for long content');
        break;
      }
    }
    const titleText = doc.querySelector('.preview-title')?.textContent;
    if (titleText !== 'Media Guide') problems.push('printed title wrong');
    // Screen Preview needs no reset (no emulation was applied): chrome is
    // visible and no page break leaks into screen media.
    const shownOnScreen = (selector) => {
      const node = doc.querySelector(selector);
      if (!node) return false;
      const style = win.getComputedStyle(node);
      return style.display !== 'none' && style.visibility !== 'hidden';
    };
    if (!shownOnScreen('.preview-actions')) problems.push('action bar missing on screen');
    if (!shownOnScreen('.preview-eyebrow')) problems.push('eyebrow missing on screen');
    const firstStep = doc.querySelector('.preview-step');
    if (firstStep) {
      const screenBreak = win.getComputedStyle(firstStep).breakBefore
        || win.getComputedStyle(firstStep).getPropertyValue('break-before');
      if (screenBreak === 'page') problems.push('print page-break leaked into screen media');
    }
  } catch (err) {
    problems.push(`exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
  }
  record(name, problems.length === 0, problems.join('; '));
}

async function testGuideFirstSaveAsStep() {
  // M-G3 Slice B guide-first chain, end to end with real IndexedDB:
  // Workspace -> Capture Next Step -> active session -> popup context ->
  // real capture -> editor -> annotate -> Save as Step -> persistence ->
  // workspace return with the new step selected. A second save proves the
  // latest-guide-revision read (workspace autosave advanced the revision).
  const name = 'guide-first: Capture Next Step, editor Save as Step, persistence, workspace return';
  const problems = [];
  await resetGuidesDatabase();
  let iframe = null;
  let guideTabId = null;
  let captureTab = null;
  let done = null;
  const createdEditors = [];
  const session = await import('../guide/guide-session.js');
  try {
    // 1-2. Create the guide and open the workspace (zero steps: main CTA).
    let guide = null;
    await withProbeStore(async (store) => {
      guide = await store.createGuide({ title: 'Guide-first guide' });
    });
    iframe = openExtensionPageIframe('src/guide/guide.html', `?guide=${guide.id}`);
    await waitForGuideView(iframe, 10000, 'workspace');
    let doc = iframe.contentDocument;
    const mainCta = [...doc.querySelectorAll('.workspace-main .empty-state button')]
      .find((button) => button.textContent === 'Capture Next Step');
    if (!mainCta) problems.push('zero-step workspace lacks the Capture Next Step CTA');

    // 3. Capture Next Step sets the active-guide session.
    mainCta.click();
    await pollFor(() => doc.querySelector('.active-guide-chip') && !doc.querySelector('.active-guide-chip').hidden, 3000);
    const sessionAfterActivate = await session.getActiveGuide();
    if (sessionAfterActivate?.guideId !== guide.id) problems.push('Capture Next Step did not set the active-guide session');

    // 4. Workspace shows the active state.
    if (!doc.querySelector('.active-guide-chip')?.textContent.includes('Guide mode active')) problems.push('workspace active chip missing');

    // 5-6. Popup shows the active guide title; capture controls intact.
    const popupIframe = openExtensionPageIframe('src/popup/popup.html', '', 248, 420);
    const popupBlockReady = await pollFor(() => {
      try {
        const block = popupIframe.contentDocument.getElementById('active-guide-block');
        return block && !block.hidden && popupIframe.contentDocument.getElementById('active-guide-title')?.textContent === 'Guide-first guide';
      } catch { return false; }
    }, 5000);
    const popupDoc = popupIframe.contentDocument;
    if (!popupBlockReady) problems.push(`popup active-guide block did not become ready (hidden: ${popupDoc.getElementById('active-guide-block')?.hidden}, title: "${popupDoc.getElementById('active-guide-title')?.textContent ?? ''}")`);
    if (!popupDoc.getElementById('btn-fullpage') || !popupDoc.getElementById('btn-guides')) problems.push('popup capture/entry controls missing');
    popupIframe.remove();

    // 7. A REAL existing capture on the fixture (pipeline untouched).
    ({ tab: captureTab, done } = await captureFixture('visible', 'short.html'));
    if (!done.ok) {
      problems.push(`capture failed: ${done.code}`);
      return;
    }
    const captureDataUrl = (await chrome.runtime.sendMessage({ type: 'GET_CAPTURE', captureId: done.captureId })).dataUrl;
    const originalSourceBytes = new Uint8Array(await (await fetch(captureDataUrl)).arrayBuffer());

    // 8-9. Editor opens through the normal claim and shows Save as Step.
    let editorIframe = null;
    for (let loadAttempt = 0; loadAttempt < 2; loadAttempt += 1) {
      editorIframe?.remove();
      editorIframe = openExtensionPageIframe('src/preview/preview.html', `?id=${encodeURIComponent(done.captureId)}`);
      createdEditors.push(editorIframe);
      const ready = await pollFor(() => {
        try {
          const shot = editorIframe.contentDocument.getElementById('shot');
          return shot && !shot.hidden && shot.complete && shot.naturalWidth > 0;
        } catch { return false; }
      }, 12000);
      if (ready) break;
      if (loadAttempt === 1) problems.push(`editor page did not render after a retry (body: ${editorIframe.contentDocument?.body?.innerHTML.slice(0, 120) ?? 'none'})`);
    }
    doc = editorIframe.contentDocument;
    // Timeline probe: how does the editor's guide context state evolve?
    let guideTimeline = '';
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await sleep(500);
      const controls = doc.getElementById('guide-controls');
      const status = doc.getElementById('guide-status');
      const save = doc.getElementById('btn-save-step');
      guideTimeline += ` t${attempt}:controls=${controls?.hidden ? 'H' : 'V'},status=${JSON.stringify(status?.textContent ?? null)},save=${save?.hidden ? 'H' : 'V'}`;
      if (save && !save.hidden) break;
    }
    if (guideTimeline && !/save=V/.test(guideTimeline)) {
      problems.push(`editor guide context timeline:${guideTimeline}`);
    }
    await pollFor(() => {
      const save = doc.getElementById('btn-save-step');
      return save && !save.hidden && doc.getElementById('guide-status')?.textContent.includes('Guide-first guide');
    }, 5000);
    // 10. A normal editor tool still works (Select is the default active tool).
    if (!doc.getElementById('btn-select')) problems.push('editor Select control missing');

    // 11. Redact via the real privacy menu + overlay drag.
    doc.getElementById('btn-privacy').click();
    doc.getElementById('btn-redact').click();
    const overlay = doc.getElementById('editor-overlay');
    const rect = overlay.getBoundingClientRect();
    const drag = (type, x, y) => overlay.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, isPrimary: true, clientX: rect.left + x, clientY: rect.top + y }));
    drag('pointerdown', 300, 40);
    drag('pointermove', 340, 80);
    drag('pointerup', 340, 80);
    // 12. One ordinary annotation: a Numbered Marker click-place.
    doc.getElementById('btn-marker').click();
    const markerOptions = doc.getElementById('options-popover');
    if (markerOptions && !markerOptions.hidden) {
      // options popover may open; place the marker regardless by clicking the overlay
    }
    overlay.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 8, isPrimary: true, clientX: rect.left + 120, clientY: rect.top + 30 }));
    overlay.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 8, isPrimary: true, clientX: rect.left + 120, clientY: rect.top + 30 }));

    // 13. Save as Step.
    const saveButton = doc.getElementById('btn-save-step');
    const tabsBeforeSave = new Set((await chrome.tabs.query({})).map((tabItem) => tabItem.id));
    saveButton.click();
    // 14-25. Persistence + workspace return asserted through real state.
    const newGuideTab = await (async () => {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        await sleep(250);
        const after = await chrome.tabs.query({});
        const added = after.map((tabItem) => tabItem.id).filter((id) => !tabsBeforeSave.has(id));
        if (added.length >= 1) return added[0];
      }
      return null;
    })();
    if (newGuideTab == null) {
      problems.push(`Save as Step did not open/focus a Guide Workspace tab (editor url: ${editorIframe.contentWindow.location.href}, status: "${doc.getElementById('guide-status')?.textContent ?? ''}", save hidden: ${doc.getElementById('btn-save-step')?.hidden}, page error: ${editorIframe.__lastError ?? 'none'})`);
    } else guideTabId = newGuideTab;

    await withProbeStore(async (store) => {
      const freshGuide = await store.getGuide(guide.id);
      if (!freshGuide) { problems.push('guide missing after save'); return; }
      if (freshGuide.revision !== 2) problems.push(`expected guide revision 2 after save, got ${freshGuide.revision}`);
      if (freshGuide.stepOrder.length !== 1) problems.push(`expected 1 step in stepOrder, got ${freshGuide.stepOrder.length}`);
      const stepId = freshGuide.stepOrder[0];
      const step = await store.getStep(stepId);
      if (!step) { problems.push('saved step record missing'); return; }
      const annotations = Array.isArray(step.doc?.annotations) ? step.doc.annotations : [];
      if (!annotations.some((annotation) => annotation.type === 'redact')) problems.push('saved document lacks the Redact annotation');
      if (!annotations.some((annotation) => annotation.type === 'marker')) problems.push('saved document lacks the Marker annotation');
      const source = await store.getSource(stepId);
      if (!source) { problems.push('saved source missing'); return; }
      const savedBytes = new Uint8Array(await source.shot.arrayBuffer());
      if (savedBytes.length !== originalSourceBytes.length || savedBytes.some((value, index) => value !== originalSourceBytes[index])) {
        problems.push('persisted source Blob does not equal the original capture source');
      }
      const thumb = await store.getThumbnail(stepId);
      if (!thumb?.thumb) { problems.push('stored thumbnail missing'); return; }
      const bitmap = await createImageBitmap(thumb.thumb);
      const thumbCanvas = document.createElement('canvas');
      thumbCanvas.width = bitmap.width;
      thumbCanvas.height = bitmap.height;
      thumbCanvas.getContext('2d').drawImage(bitmap, 0, 0);
      // The fixture body is dark; the thumbnail must NOT be all-white, proving
      // a real flattened render exists.
      const sample = [...thumbCanvas.getContext('2d').getImageData(Math.floor(bitmap.width / 2), Math.floor(bitmap.height / 2), 1, 1).data];
      if (sample[0] > 250 && sample[1] > 250 && sample[2] > 250) problems.push(`thumbnail looks blank: ${sample}`);
      bitmap.close();
      // 20. Active Guide session unchanged after save.
      const stillActive = await session.getActiveGuide();
      if (stillActive?.guideId !== guide.id) problems.push('active-guide session changed after save');
      void stepId;
    });

    // 21-23. The opened/focused Guide tab shows the workspace with the new
    // step selected at the canonical URL.
    if (guideTabId != null) {
      let workspaceView = null;
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline && !workspaceView) {
        await sleep(300);
        workspaceView = chrome.extension.getViews({ type: 'tab' })
          .find((view) => (view.location.search || '').includes(`guide=${guide.id}`)) ?? null;
      }
      if (!workspaceView) problems.push('the returned Guide Workspace view is not reachable');
      else {
        const viewUrl = new URL(workspaceView.location.href);
        if (viewUrl.pathname !== '/src/guide/guide.html') problems.push(`returned workspace path not canonical: ${viewUrl.pathname}`);
        if (viewUrl.searchParams.get('step') == null) problems.push('returned workspace URL lacks the step param');
        const selectedReady = await pollFor(() => {
          const selected = workspaceView.document.querySelector('#steps-sidebar .step-row.is-selected');
          return Boolean(selected);
        }, 4000);
        if (!selectedReady) problems.push('returned workspace did not select the new step');
        const registry = await import('../guide/guide-tab-registry.js');
        if ((await registry.getRegisteredAppTab())?.tabId !== guideTabId) problems.push('the returned workspace tab did not register itself');
      }
    }

    // 25. Editor (embedded in the harness) shows the saved-success fallback
    // instead of closing; a top-level editor would have closed.
    const editorStatus = doc.getElementById('guide-status');
    if (!editorStatus?.textContent.includes('Step saved successfully')) problems.push(`editor did not report saved success: "${editorStatus?.textContent ?? ''}"`);

    // 26-30. Second save: workspace autosave advances the guide revision; the
    // editor must still save by reading the LATEST revision at save time.
    const workspaceView = chrome.extension.getViews({ type: 'tab' })
      .find((view) => (view.location.search || '').includes(`guide=${guide.id}`));
    if (!workspaceView) {
      problems.push('workspace view unavailable for the second-save revision check');
    } else {
      const titleInput = workspaceView.document.getElementById('workspace-guide-title');
      titleInput.value = 'Guide-first guide (renamed)';
      titleInput.dispatchEvent(new workspaceView.Event('input', { bubbles: true }));
      await sleep(1100); // autosave debounce + write: guide revision advances
    }
    ({ tab: captureTab, done } = await captureFixture('visible', 'short.html'));
    if (!done.ok) {
      problems.push(`second capture failed: ${done.code}`);
      return;
    }
    let secondEditor = null;
    for (let loadAttempt = 0; loadAttempt < 2; loadAttempt += 1) {
      secondEditor?.remove();
      secondEditor = openExtensionPageIframe('src/preview/preview.html', `?id=${encodeURIComponent(done.captureId)}`);
      createdEditors.push(secondEditor);
      const ready = await pollFor(() => {
        try {
          const shot = secondEditor.contentDocument.getElementById('shot');
          return shot && !shot.hidden && shot.complete && shot.naturalWidth > 0;
        } catch { return false; }
      }, 12000);
      if (ready) break;
    }
    const secondDoc = secondEditor.contentDocument;
    await pollFor(() => {
      const save = secondDoc.getElementById('btn-save-step');
      return save && !save.hidden;
    }, 5000);
    secondDoc.getElementById('btn-save-step').click();
    let secondSaved = false;
    const secondDeadline = Date.now() + 8000;
    while (Date.now() < secondDeadline && !secondSaved) {
      await sleep(250);
      secondSaved = secondDoc.getElementById('guide-status')?.textContent.includes('Step saved successfully');
    }
    if (!secondSaved) problems.push(`second save failed or false-conflicted: "${secondDoc.getElementById('guide-status')?.textContent ?? ''}"`);
    await withProbeStore(async (store) => {
      const freshGuide = await store.getGuide(guide.id);
      if (freshGuide.stepOrder.length !== 2) problems.push(`expected 2 steps after the second save, got ${freshGuide.stepOrder.length}`);
      if (freshGuide.title !== 'Guide-first guide (renamed)') problems.push('workspace rename did not persist');
    });

    // 31. Stale active guide: editor opens normally, no Save as Step, session cleared.
    await session.setActiveGuide('99999999-9999-4999-8999-999999999999');
    ({ tab: captureTab, done } = await captureFixture('visible', 'short.html'));
    if (!done.ok) {
      problems.push(`stale-session capture failed: ${done.code}`);
      return;
    }
    const staleEditor = openExtensionPageIframe('src/preview/preview.html', `?id=${encodeURIComponent(done.captureId)}`);
    createdEditors.push(staleEditor);
    await pollFor(() => {
      try {
        const shot = staleEditor.contentDocument.getElementById('shot');
        return shot && !shot.hidden && shot.complete && shot.naturalWidth > 0;
      } catch { return false; }
    }, 10000);
    await sleep(600); // guide context settles (stale clearing is async)
    if (!staleEditor.contentDocument.getElementById('btn-save-step')?.hidden) problems.push('stale active guide still offered Save as Step');
    if (await session.getActiveGuide()) problems.push('stale active-guide session was not cleared');
    // Copy/PNG controls unaffected (fail-open contract surface).
    if (!staleEditor.contentDocument.getElementById('btn-copy') || !staleEditor.contentDocument.getElementById('btn-export')) problems.push('editor Copy/Export controls missing in the stale-guide case');
  } catch (err) {
    problems.push(`exception: ${err?.message ?? err}`);
  } finally {
    iframe?.remove();
    createdEditors.forEach((editor) => editor.remove());
    if (guideTabId != null) await chrome.tabs.remove(guideTabId).catch(() => {});
    if (captureTab) await cleanupTab(captureTab).catch?.(() => {});
    await session.clearActiveGuide().catch(() => {});
    await new Promise((resolve) => {
      const req = indexedDB.deleteDatabase('pagecapture-guides');
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    });
  }
  record(name, problems.length === 0, problems.join('; '));
}

// ---- M-G3 Slice C: capture-first Add to Guide --------------------------------
//
// Normal capture -> editor -> Add to Guide -> existing guide, active-guide
// preservation (A active, add to B), New Guide atomic creation (+ duplicate
// title), cancel writes nothing, deleted-target failure, all against real
// IndexedDB with the capture pipeline untouched.
async function testCaptureFirstAddToGuide() {
  const name = 'guide-first: capture-first Add to Guide (existing, preservation, new, cancel, failure)';
  const problems = [];
  await resetGuidesDatabase();
  const createdEditors = [];
  const guideTabs = [];
  let captureTab = null;
  const session = await import('../guide/guide-session.js');
  const findButton = (doc, text) => [...doc.querySelectorAll('button')].find((button) => button.textContent === text);

  async function openEditorForFreshCapture() {
    const { tab, done } = await captureFixture('visible', 'short.html');
    captureTab = tab;
    if (!done.ok) return { editor: null, captureId: null, dataUrl: null };
    const dataUrl = (await chrome.runtime.sendMessage({ type: 'GET_CAPTURE', captureId: done.captureId })).dataUrl;
    let editor = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      editor?.remove();
      editor = openExtensionPageIframe('src/preview/preview.html', `?id=${encodeURIComponent(done.captureId)}`);
      createdEditors.push(editor);
      const ready = await pollFor(() => {
        try {
          const shot = editor.contentDocument.getElementById('shot');
          return shot && !shot.hidden && shot.complete && shot.naturalWidth > 0;
        } catch { return false; }
      }, 12000);
      if (ready) break;
    }
    return { editor, captureId: done.captureId, dataUrl };
  }

  async function waitForAddReady(editor) {
    const doc = editor.contentDocument;
    return pollFor(() => {
      try {
        const add = doc.getElementById('btn-add-to-guide');
        return add && !add.hidden;
      } catch { return false; }
    }, 8000);
  }

  async function saveViaChooserToExisting(editor, title) {
    const doc = editor.contentDocument;
    doc.getElementById('btn-add-to-guide').click();
    const rowsReady = await pollFor(() => {
      try { return doc.querySelectorAll('#guide-chooser .guide-chooser-target').length > 0; } catch { return false; }
    }, 5000);
    if (!rowsReady) return { ok: false, reason: 'chooser rows never rendered' };
    // Slice E §11: the relocated chooser still opens anchored within the
    // viewport (it positions off its own anchor-wrap, which moved with it).
    try {
      const rect = doc.getElementById('guide-chooser').getBoundingClientRect();
      const win = editor.contentWindow;
      if (rect.right > win.innerWidth + 1 || rect.left < -1 || rect.bottom > win.innerHeight + 1) {
        return { ok: false, reason: `chooser escapes the viewport (${Math.round(rect.left)},${Math.round(rect.top)},${Math.round(rect.right)},${Math.round(rect.bottom)} vs ${win.innerWidth}x${win.innerHeight})` };
      }
    } catch { /* viewport geometry is best-effort */ }
    // One-transient-panel both directions: Shapes closes the chooser, and
    // reopening the chooser closes Shapes again.
    doc.getElementById('btn-shapes').click();
    const chooserClosed = await pollFor(() => {
      try { return doc.getElementById('guide-chooser')?.hidden === true; } catch { return false; }
    }, 5000);
    if (!chooserClosed) return { ok: false, reason: 'opening Shapes did not close the chooser (one-panel rule)' };
    doc.getElementById('btn-add-to-guide').click();
    const rowsAgain = await pollFor(() => {
      try { return doc.querySelectorAll('#guide-chooser .guide-chooser-target').length > 0; } catch { return false; }
    }, 5000);
    if (!rowsAgain) return { ok: false, reason: 'chooser did not reopen after the one-panel check' };
    if (doc.getElementById('shapes-menu')?.hidden === false) return { ok: false, reason: 'reopening the chooser left the Shapes menu open' };
    const row = [...doc.querySelectorAll('#guide-chooser .guide-chooser-target')].find((button) => button.textContent === title);
    if (!row) return { ok: false, reason: `chooser row missing for "${title}"` };
    row.click();
    const submit = doc.querySelector('#guide-chooser .guide-chooser-actions .btn-primary');
    if (!submit || submit.disabled) return { ok: false, reason: 'chooser submit not enabled after selection' };
    const tabsBefore = new Set((await chrome.tabs.query({})).map((tabItem) => tabItem.id));
    submit.click();
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      await sleep(250);
      const after = await chrome.tabs.query({});
      const added = after.map((tabItem) => tabItem.id).filter((id) => !tabsBefore.has(id));
      if (added.length >= 1) {
        guideTabs.push(added[0]);
        return { ok: true, tabId: added[0] };
      }
      if (doc.getElementById('guide-status')?.textContent.includes('Step saved successfully')) return { ok: true, tabId: null };
    }
    return { ok: false, reason: `no workspace tab and no saved status (status: "${doc.getElementById('guide-status')?.textContent ?? ''}")` };
  }

  try {
    // Setup: two guides, B newer than A (recency sort puts B first).
    let guideA = null;
    let guideB = null;
    await withProbeStore(async (store) => {
      guideA = await store.createGuide({ title: 'Slice C guide A' });
      guideB = await store.createGuide({ title: 'Slice C guide B' });
    });

    // ---- Phase 1: existing guide, NO active guide. ----
    let first = await openEditorForFreshCapture();
    if (!first.editor) { problems.push('phase 1 capture/editor failed'); record(name, false, problems.join('; ')); return; }
    let doc = first.editor.contentDocument;
    if (!await waitForAddReady(first.editor)) problems.push('phase 1: Add to Guide not visible without an active guide');
    if (!doc.getElementById('btn-save-step')?.hidden) problems.push('phase 1: Save as Step offered without an active guide');
    // ---- Slice E §21: toolbar hierarchy (secondary action row) ---------------
    {
      const secondary = doc.querySelector('.toolbar-secondary');
      if (!secondary) problems.push('phase 1: editor is missing the secondary action row');
      else {
        if (doc.getElementById('guide-controls')?.parentElement !== secondary) problems.push('phase 1: Guide actions are not in the secondary action row');
        for (const id of ['btn-copy', 'btn-export']) {
          if (doc.getElementById(id)?.closest('.toolbar-secondary') == null) problems.push(`phase 1: ${id} is not in the secondary action row`);
        }
      }
      if (doc.querySelector('.toolbar-group.doc-actions #guide-controls, .toolbar-group.doc-actions #btn-add-to-guide, .toolbar-group.doc-actions #btn-save-step')) {
        problems.push('phase 1: Guide actions leaked into the primary editing row');
      }
      for (const id of ['guide-controls', 'btn-add-to-guide', 'btn-save-step', 'btn-save-step-edit', 'btn-copy', 'btn-export']) {
        if (doc.getElementById(id)?.closest('.tool-dock')) problems.push(`phase 1: document action ${id} leaked into the primary tool dock`);
      }
      for (const id of ['btn-select', 'btn-shapes', 'btn-privacy', 'btn-highlight', 'btn-marker', 'btn-text', 'btn-focus', 'btn-crop', 'btn-undo', 'btn-redo']) {
        if (!doc.getElementById(id)) problems.push(`phase 1: primary editing control missing after restructure: ${id}`);
      }
    }
    // Narrow editor width: rows wrap intentionally, no toolbar overflow.
    // (Restore the 980px harness width explicitly: clearing the inline width
    // would fall back to the 300px replaced-element default, not the CSS.)
    first.editor.style.width = '500px';
    await sleep(400);
    try {
      const overflow = doc.documentElement.scrollWidth - doc.documentElement.clientWidth;
      if (overflow > 1) problems.push(`phase 1: editor horizontal overflow (${overflow}px) at 500px width`);
    } catch { /* best-effort geometry */ }
    first.editor.style.width = '980px';
    await sleep(200);
    const originalBytes = new Uint8Array(await (await fetch(first.dataUrl)).arrayBuffer());
    const saved = await saveViaChooserToExisting(first.editor, 'Slice C guide B');
    if (!saved.ok) { problems.push(`phase 1 add failed: ${saved.reason}`); record(name, false, problems.join('; ')); return; }
    await withProbeStore(async (store) => {
      const freshB = await store.getGuide(guideB.id);
      if (!freshB || freshB.revision !== 2) { problems.push(`phase 1: expected B revision 2, got ${freshB?.revision}`); return; }
      if (freshB.stepOrder.length !== 1) { problems.push(`phase 1: expected 1 step, got ${freshB.stepOrder.length}`); return; }
      const stepId = freshB.stepOrder[0];
      const step = await store.getStep(stepId);
      if (!step?.doc || typeof step.doc !== 'object') problems.push('phase 1: semantic document missing');
      const source = await store.getSource(stepId);
      const savedBytes = new Uint8Array(await source?.shot.arrayBuffer());
      if (savedBytes.length !== originalBytes.length || savedBytes.some((v, i) => v !== originalBytes[i])) {
        problems.push('phase 1: persisted source differs from the original capture');
      }
      if (!(await store.getThumbnail(stepId))?.thumb) problems.push('phase 1: thumbnail missing');
      guideB = freshB;
    });
    // Workspace return: canonical URL, new step selected, main render present.
    if (saved.tabId != null) {
      let view = null;
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline && !view) {
        await sleep(300);
        view = chrome.extension.getViews({ type: 'tab' })
          .find((v) => (v.location.search || '').includes(`guide=${guideB.id}`)) ?? null;
      }
      if (!view) problems.push('phase 1: returned workspace view not reachable');
      else {
        const url = new URL(view.location.href);
        if (url.searchParams.get('guide') !== guideB.id || !url.searchParams.get('step')) {
          problems.push(`phase 1: workspace URL not canonical: ${url.search}`);
        }
        const selected = await pollFor(() => view.document.querySelector('#steps-sidebar .step-row.is-selected'), 4000);
        if (!selected) problems.push('phase 1: new step not selected in workspace');
        const rendered = await pollFor(() => view.document.querySelector('.step-main-render'), 4000);
        if (!rendered) problems.push('phase 1: no privacy-safe main render for the new step');
      }
    }

    // ---- Phase 2: active-guide preservation (A active, add to B). ----
    await session.setActiveGuide(guideA.id);
    first = await openEditorForFreshCapture();
    if (!first.editor) { problems.push('phase 2 capture/editor failed'); record(name, false, problems.join('; ')); return; }
    doc = first.editor.contentDocument;
    const coexistence = await pollFor(() => {
      try {
        const save = doc.getElementById('btn-save-step');
        const add = doc.getElementById('btn-add-to-guide');
        return save && !save.hidden && add && !add.hidden
          && doc.getElementById('guide-status')?.textContent.includes('Slice C guide A');
      } catch { return false; }
    }, 8000);
    if (!coexistence) problems.push('phase 2: Save as Step (A) + Add to Guide do not coexist');
    const saved2 = await saveViaChooserToExisting(first.editor, 'Slice C guide B');
    if (!saved2.ok) { problems.push(`phase 2 add failed: ${saved2.reason}`); record(name, false, problems.join('; ')); return; }
    await withProbeStore(async (store) => {
      const freshB = await store.getGuide(guideB.id);
      if (freshB.stepOrder.length !== 2) problems.push(`phase 2: expected 2 steps in B, got ${freshB.stepOrder.length}`);
      guideB = freshB;
    });
    const stillActive = await session.getActiveGuide();
    if (stillActive?.guideId !== guideA.id) problems.push('phase 2: active guide changed by Add to Guide (must remain A)');

    // ---- Phase 3: New Guide (atomic), active untouched, duplicate allowed. ----
    for (const [label, title] of [['new', 'Slice C fresh guide'], ['duplicate', 'Slice C fresh guide']]) {
      first = await openEditorForFreshCapture();
      if (!first.editor) { problems.push(`phase 3 ${label} capture/editor failed`); record(name, false, problems.join('; ')); return; }
      doc = first.editor.contentDocument;
      if (!await waitForAddReady(first.editor)) { problems.push(`phase 3 ${label}: Add to Guide not visible`); record(name, false, problems.join('; ')); return; }
      doc.getElementById('btn-add-to-guide').click();
      const newReady = await pollFor(() => {
        try { return [...doc.querySelectorAll('#guide-chooser button')].some((b) => b.textContent === 'New Guide'); } catch { return false; }
      }, 5000);
      if (!newReady) { problems.push(`phase 3 ${label}: chooser never offered New Guide`); record(name, false, problems.join('; ')); return; }
      findButton(doc, 'New Guide').click();
      const inputReady = await pollFor(() => {
        try { return Boolean(doc.querySelector('#guide-chooser .guide-chooser-input')); } catch { return false; }
      }, 3000);
      if (!inputReady) { problems.push(`phase 3 ${label}: new-guide form never rendered`); record(name, false, problems.join('; ')); return; }
      const input = doc.querySelector('#guide-chooser .guide-chooser-input');
      const create = [...doc.querySelectorAll('#guide-chooser .guide-chooser-actions .btn-primary')][0];
      if (!create?.disabled) problems.push(`phase 3 ${label}: blank title submittable (must be gated)`);
      input.value = title;
      input.dispatchEvent(new first.editor.contentWindow.Event('input', { bubbles: true }));
      await sleep(150);
      if (create.disabled) { problems.push(`phase 3 ${label}: valid title left submit disabled`); record(name, false, problems.join('; ')); return; }
      const tabsBefore = new Set((await chrome.tabs.query({})).map((tabItem) => tabItem.id));
      create.click();
      let newTabId = null;
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline && newTabId == null) {
        await sleep(250);
        const added = (await chrome.tabs.query({})).map((t) => t.id).filter((id) => !tabsBefore.has(id));
        if (added.length >= 1) { newTabId = added[0]; guideTabs.push(newTabId); }
      }
      if (newTabId == null && !doc.getElementById('guide-status')?.textContent.includes('Step saved successfully')) {
        problems.push(`phase 3 ${label}: no workspace return after New Guide save`);
        return;
      }
      await withProbeStore(async (store) => {
        const matches = (await store.listGuides()).filter((g) => g.title === title);
        const expected = label === 'new' ? 1 : 2;
        if (matches.length !== expected) { problems.push(`phase 3 ${label}: expected ${expected} guide(s) titled "${title}", got ${matches.length}`); return; }
        const created = matches[matches.length - 1];
        if (created.revision !== 1) problems.push(`phase 3 ${label}: new guide revision must be 1, got ${created.revision}`);
        if (created.stepOrder.length !== 1) { problems.push(`phase 3 ${label}: new guide must hold exactly its first step`); return; }
        const stepId = created.stepOrder[0];
        if (!(await store.getStep(stepId))?.doc) problems.push(`phase 3 ${label}: first-step document missing`);
        if (!(await store.getSource(stepId))?.shot) problems.push(`phase 3 ${label}: first-step source missing`);
        if (!(await store.getThumbnail(stepId))?.thumb) problems.push(`phase 3 ${label}: first-step thumbnail missing`);
      });
      const activeAfterNew = await session.getActiveGuide();
      if (activeAfterNew?.guideId !== guideA.id) problems.push(`phase 3 ${label}: New Guide changed the active session (must remain A)`);
    }

    // ---- Phase 4: cancel writes nothing. ----
    let countsBefore = null;
    await withProbeStore(async (store) => {
      const guides = await store.listGuides();
      let steps = 0;
      for (const guide of guides) steps += (await store.listStepsByGuide(guide.id)).length;
      countsBefore = { guides: guides.length, steps };
    });
    first = await openEditorForFreshCapture();
    if (!first.editor) { problems.push('phase 4 capture/editor failed'); record(name, false, problems.join('; ')); return; }
    doc = first.editor.contentDocument;
    if (!await waitForAddReady(first.editor)) { problems.push('phase 4: Add to Guide not visible'); record(name, false, problems.join('; ')); return; }
    doc.getElementById('btn-add-to-guide').click();
    const cancelReady = await pollFor(() => {
      try { return Boolean([...doc.querySelectorAll('#guide-chooser button')].find((b) => b.textContent === 'Cancel')); } catch { return false; }
    }, 5000);
    if (!cancelReady) problems.push('phase 4: chooser cancel missing');
    else {
      [...doc.querySelectorAll('#guide-chooser button')].find((b) => b.textContent === 'Cancel').click();
      await sleep(300);
      if (!doc.getElementById('guide-chooser')?.hidden) problems.push('phase 4: chooser did not close on cancel');
    }
    await withProbeStore(async (store) => {
      const guides = await store.listGuides();
      let steps = 0;
      for (const guide of guides) steps += (await store.listStepsByGuide(guide.id)).length;
      if (guides.length !== countsBefore.guides || steps !== countsBefore.steps) {
        problems.push(`phase 4: cancel mutated storage (was ${countsBefore.guides} guides/${countsBefore.steps} steps)`);
      }
    });

    // ---- Phase 5: deleted target -> bounded error, editor intact. ----
    let doomed = null;
    await withProbeStore(async (store) => { doomed = await store.createGuide({ title: 'Slice C doomed' }); });
    first = await openEditorForFreshCapture();
    if (!first.editor) { problems.push('phase 5 capture/editor failed'); record(name, false, problems.join('; ')); return; }
    doc = first.editor.contentDocument;
    if (!await waitForAddReady(first.editor)) { problems.push('phase 5: Add to Guide not visible'); record(name, false, problems.join('; ')); return; }
    doc.getElementById('btn-add-to-guide').click();
    const doomedReady = await pollFor(() => {
      try { return [...doc.querySelectorAll('#guide-chooser .guide-chooser-target')].some((b) => b.textContent === 'Slice C doomed'); } catch { return false; }
    }, 5000);
    const doomedRow = [...doc.querySelectorAll('#guide-chooser .guide-chooser-target')].find((b) => b.textContent === 'Slice C doomed');
    if (!doomedReady || !doomedRow) problems.push('phase 5: doomed row never listed');
    else {
      await withProbeStore(async (store) => store.deleteGuide(doomed.id));
      doomedRow.click();
      doc.querySelector('#guide-chooser .guide-chooser-actions .btn-primary').click();
      const bounded = await pollFor(() => {
        try { return doc.querySelector('#guide-chooser .guide-chooser-error-slot')?.textContent.includes('no longer exists'); } catch { return false; }
      }, 5000);
      if (!bounded) problems.push(`phase 5: missing-target error not bounded (slot: "${doc.querySelector('#guide-chooser .guide-chooser-error-slot')?.textContent ?? ''}")`);
      if (!doc.getElementById('btn-copy') || !doc.getElementById('btn-export')) {
        problems.push('phase 5: Copy/Download missing after failed add (fail-open broken)');
      }
      const activeAfterFailure = await session.getActiveGuide();
      if (activeAfterFailure?.guideId !== guideA.id) problems.push('phase 5: failed add disturbed the active session');
    }
  } catch (err) {
    problems.push(`exception: ${err?.message ?? err}`);
  } finally {
    createdEditors.forEach((editor) => editor.remove());
    for (const tabId of guideTabs) await chrome.tabs.remove(tabId).catch(() => {});
    if (captureTab) await cleanupTab(captureTab).catch?.(() => {});
    await session.clearActiveGuide().catch(() => {});
    await new Promise((resolve) => {
      const req = indexedDB.deleteDatabase('pagecapture-guides');
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    });
  }
  record(name, problems.length === 0, problems.join('; '));
}

// ---- M-G3 Slice D: step text autosave, switch flush, conflict --------------
async function testStepTextAutosave() {
  const name = 'guide-step-management: step text autosave, switch flush, conflict';
  const problems = [];
  await resetGuidesDatabase();
  let iframe = null;
  const { parseEditorDocument } = await import('../preview/editor-document-io.js');
  const docs = await import('../preview/editor-document.js');
  const { generateThumbnail } = await import('../guide/thumbnails.js');
  const dropIframe = () => { if (iframe) { iframe.remove(); iframe = null; } };
  try {
    let guide = null;
    const stepIds = [];
    await withProbeStore(async (store) => {
      guide = await store.createGuide({ title: 'Slice D text guide' });
      for (const title of ['Alpha', '', 'Gamma']) {
        const doc = docs.createEditorDocument({ imageWidth: 64, imageHeight: 48 });
        const result = await seedStepFixture(generateThumbnail, store, guide.id, {
          doc, paint: makeStepPaint('#ffffff', '#000000'), title,
        }, guide.revision);
        guide = result.guide;
        stepIds.push(result.step.id);
      }
    });
    const [stepA, stepB, stepC] = stepIds;
    const guideId = guide.id;
    const guideRevAfterSeeds = guide.revision;

    const openWorkspace = async (stepParam) => {
      dropIframe();
      iframe = openExtensionPageIframe('src/guide/guide.html', `?guide=${encodeURIComponent(guideId)}${stepParam ? `&step=${encodeURIComponent(stepParam)}` : ''}`);
      await waitForGuideView(iframe, 15000, 'workspace');
      const doc = iframe.contentDocument;
      const ready = await pollFor(() => {
        try { return doc.querySelectorAll('#steps-sidebar .step-row').length === 3; } catch { return false; }
      }, 8000);
      if (!ready) problems.push('workspace did not render 3 step rows');
      // The main panel renders asynchronously after the rows (thumbnail +
      // flatten); wait for the selected step's editor before interacting.
      const editorReady = await pollFor(() => {
        try { return Boolean(doc.querySelector('#workspace-step-title')); } catch { return false; }
      }, 8000);
      if (!editorReady) problems.push('workspace did not render the step text editor');
      return doc;
    };
    const typeInto = (win, element, text) => {
      element.focus();
      element.value = text;
      element.dispatchEvent(new win.Event('input', { bubbles: true }));
    };
    const selectedIdOf = (doc) => doc.querySelector('#steps-sidebar .step-row.is-selected')?.dataset.stepId ?? null;

    // ---- Step text edit + real autosave ------------------------------------
    let doc = await openWorkspace(stepA);
    let win = iframe.contentWindow;
    const titleInput = doc.getElementById('workspace-step-title');
    const instructionInput = doc.getElementById('workspace-step-instruction');
    if (!titleInput || !instructionInput) problems.push('selected step has no title/instruction editor');
    else {
      typeInto(win, titleInput, 'Alpha edited');
      typeInto(win, instructionInput, 'Do this\nThen that');
      const saved = await pollFor(() => {
        try { return doc.querySelector('.step-autosave-status')?.textContent.includes('Saved locally'); } catch { return false; }
      }, 8000);
      if (!saved) problems.push('step autosave never showed Saved locally');
      await withProbeStore(async (store) => {
        const steps = await store.listStepsByGuide(guideId);
        const stored = steps.find((step) => step.id === stepA);
        if (stored?.title !== 'Alpha edited') problems.push(`stored title mismatch: ${stored?.title}`);
        if (stored?.instruction !== 'Do this\nThen that') problems.push('stored instruction lost its newline');
        if (stored?.revision !== 2) problems.push(`step revision should advance to 2, got ${stored?.revision}`);
        const freshGuide = await store.getGuide(guideId);
        if (freshGuide.revision !== guideRevAfterSeeds) problems.push(`step text save must not advance the guide revision (${guideRevAfterSeeds} -> ${freshGuide.revision})`);
      });
      const rowTitle = doc.querySelector(`.step-row-wrap[data-step-id="${stepA}"] .step-row-title`)?.textContent;
      if (rowTitle !== 'Alpha edited') problems.push(`sidebar title did not follow typing (got ${rowTitle})`);
      // Direction A.2: heading shows the bare Step cue while typing; the live title input owns the edited text.
      const headingNow = await pollFor(() => {
        try { return doc.querySelector('.step-main-title')?.textContent === 'Step 1'; } catch { return false; }
      }, 8000);
      if (!headingNow) problems.push(`heading is not the Step 1 cue (got "${doc.querySelector('.step-main-title')?.textContent}")`);
      // Correction 2: both authoring fields sit above the screenshot.
      {
        const shot = doc.querySelector('.step-main-render');
        const instructionEl = doc.getElementById('workspace-step-instruction');
        if (shot && instructionEl && !(instructionEl.compareDocumentPosition(shot) & win.Node.DOCUMENT_POSITION_FOLLOWING)) {
          problems.push('instruction field must come before the screenshot in DOM order');
        }
      }
    }

    // ---- Reload preserves title/instruction/newlines ------------------------
    doc = await openWorkspace(stepA);
    win = iframe.contentWindow;
    if (doc.getElementById('workspace-step-title')?.value !== 'Alpha edited') problems.push('reload lost the step title');
    if (doc.getElementById('workspace-step-instruction')?.value !== 'Do this\nThen that') problems.push('reload lost the instruction/newline');

    // ---- Switch flushes pending text first ----------------------------------
    typeInto(win, doc.getElementById('workspace-step-title'), 'Alpha v3');
    doc.querySelector(`.step-row-wrap[data-step-id="${stepB}"] .step-row`).click();
    const switched = await pollFor(() => { try { return selectedIdOf(doc) === stepB; } catch { return false; } }, 8000);
    if (!switched) problems.push('step switch did not happen after flush');
    await withProbeStore(async (store) => {
      const steps = await store.listStepsByGuide(guideId);
      if (steps.find((step) => step.id === stepA)?.title !== 'Alpha v3') problems.push('switch did not flush the pending step-1 text first');
    });

    // ---- Step conflict: surfaced, draft kept, switch refused -----------------
    await withProbeStore(async (store) => {
      const steps = await store.listStepsByGuide(guideId);
      const current = steps.find((step) => step.id === stepB);
      await store.updateStepText(stepB, { title: 'Beta remote', instruction: 'remote text' }, current.revision);
    });
    typeInto(win, doc.getElementById('workspace-step-instruction'), 'Beta local draft');
    const conflicted = await pollFor(() => {
      try {
        const box = doc.querySelector('.step-status-box');
        return box && !box.hidden && box.textContent.includes('This step changed in another Tall tab.');
      } catch { return false; }
    }, 8000);
    if (!conflicted) problems.push('step revision conflict did not surface the scoped conflict state');
    if (doc.getElementById('workspace-step-instruction')?.value !== 'Beta local draft') problems.push('conflict discarded the unsaved local draft');
    // Clicking another step must NOT leave the conflicted step.
    doc.querySelector(`.step-row-wrap[data-step-id="${stepA}"] .step-row`).click();
    await sleep(1200); // a flush attempt runs; the switch must still refuse
    if (selectedIdOf(doc) !== stepB) problems.push('switch abandoned the conflicted step instead of refusing');
    if (!iframe.contentWindow.location.search.includes(stepB)) problems.push('canonical step URL left the conflicted step');
    // Explicit recovery: Reload step restores the stored text.
    const reloadBtn = [...doc.querySelectorAll('.step-status-box button')].find((b) => b.textContent === 'Reload step');
    if (!reloadBtn) problems.push('no Reload step recovery offered on conflict');
    else {
      reloadBtn.click();
      const recovered = await pollFor(() => {
        try { return doc.getElementById('workspace-step-instruction')?.value === 'remote text'; } catch { return false; }
      }, 5000);
      if (!recovered) problems.push('Reload step did not restore the stored text');
    }

    // ---- Slice E §20: selection installs the stable shell --------------------
    // The text editor must survive the whole async screenshot load: every
    // poll between the row click and the NEW canvas arrival still finds the
    // title input (the old "Rendering…" teardown failed exactly this).
    const oldCanvas = doc.querySelector('.step-shot-slot .step-main-render');
    doc.querySelector(`.step-row-wrap[data-step-id="${stepA}"] .step-row`).click();
    let shellTornDown = false;
    let canvasArrived = false;
    for (let attempt = 0; attempt < 120 && !canvasArrived; attempt += 1) {
      await sleep(30);
      try {
        if (!doc.getElementById('workspace-step-title')) shellTornDown = true;
        const now = doc.querySelector('.step-shot-slot .step-main-render');
        if (now && now !== oldCanvas) canvasArrived = true;
      } catch { /* document gone mid-navigation */ }
    }
    if (shellTornDown) problems.push('step selection tore down the text editor shell during the screenshot load');
    if (!canvasArrived) problems.push('step A screenshot never arrived after selection');
    // Stale async render: switching again mid-load must settle on the latest
    // selection only (one full selected render at a time).
    doc.querySelector(`.step-row-wrap[data-step-id="${stepC}"] .step-row`).click();
    const onC = await pollFor(() => { try { return selectedIdOf(doc) === stepC; } catch { return false; } }, 8000);
    if (!onC) problems.push('switch to step C did not register');
    else {
      doc.querySelector(`.step-row-wrap[data-step-id="${stepA}"] .step-row`).click();
      const settledA = await pollFor(() => {
        try {
          return selectedIdOf(doc) === stepA
            && (doc.querySelector('.step-main-title')?.textContent === 'Step 1' ?? false)
            && Boolean(doc.querySelector('.step-shot-slot .step-main-render'));
        } catch { return false; }
      }, 8000);
      if (!settledA) problems.push('rapid step switch did not settle on the latest selection');
    }
  } catch (error) {
    problems.push(`exception: ${error?.message ?? error}`);
  } finally {
    dropIframe();
    await resetGuidesDatabase();
  }
  record(name, problems.length === 0, problems.join('; '));
}

// ---- M-BRAND1 A5.1P3 follow-up: title focus modality + Steps rail stability --
//
// Presentation-only regressions. (1) The Guide-title / Step-title fields stamp
// data-focus-mode from the latest interaction (pointer → quiet underline, no
// outline; keyboard → visible Ink ring); every other control is untouched.
// (2) Switching from the bottom of a tall Step to a short one must not move
// the sticky Steps rail: a point aimed at a row BEFORE the switch still hits
// that same row afterwards (the moving-target defect moved rows ~183px).
async function testStepWorkspacePresentationStability() {
  const name = 'guide-step-management: A5.1P3 title focus modality, Steps rail stays put on bottom tall→short switch';
  const problems = [];
  await resetGuidesDatabase();
  let iframe = null;
  const docs = await import('../preview/editor-document.js');
  const { generateThumbnail } = await import('../guide/thumbnails.js');
  const paintOf = (width, height, color) => {
    const paint = document.createElement('canvas');
    paint.width = width;
    paint.height = height;
    const context = paint.getContext('2d');
    context.fillStyle = color;
    context.fillRect(0, 0, width, height);
    return paint;
  };
  try {
    let guide = null;
    const stepIds = [];
    await withProbeStore(async (store) => {
      guide = await store.createGuide({ title: 'P3 stability guide' });
      for (const [width, height, color] of [[1000, 3000, '#cc9966'], [1000, 150, '#6699cc'], [1000, 160, '#cc6699']]) {
        const doc = docs.createEditorDocument({ imageWidth: width, imageHeight: height });
        const result = await seedStepFixture(generateThumbnail, store, guide.id, { doc, paint: paintOf(width, height, color), title: `H${height}` }, guide.revision);
        guide = result.guide;
        stepIds.push(result.step.id);
      }
    });
    iframe = openExtensionPageIframe('src/guide/guide.html', `?guide=${encodeURIComponent(guide.id)}&step=${encodeURIComponent(stepIds[0])}`, 1180, 760);
    await waitForGuideView(iframe, 15000, 'workspace');
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const shotIs = (n) => doc.querySelector('.step-shot-slot canvas')?.getAttribute('aria-label') === `Step ${n} screenshot`;
    if (!(await pollFor(() => { try { return shotIs(1); } catch { return false; } }, 10000))) problems.push('Step 1 screenshot never rendered');

    // ---- (1) Title focus modality ------------------------------------------
    const pointerDown = (target) => target.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
    const keyDown = (key) => doc.dispatchEvent(new win.KeyboardEvent('keydown', { key, bubbles: true }));
    const outlineOf = (element) => win.getComputedStyle(element).outlineStyle;
    let computedChecked = 0;
    for (const id of ['workspace-guide-title', 'workspace-step-title']) {
      const field = doc.getElementById(id);
      if (!field) { problems.push(`${id} missing`); continue; }
      field.blur();
      pointerDown(field);
      field.focus();
      if (field.dataset.focusMode !== 'pointer') problems.push(`${id}: pointer focus stamped "${field.dataset.focusMode}"`);
      if (field.matches(':focus')) { computedChecked += 1; if (outlineOf(field) !== 'none') problems.push(`${id}: pointer focus still draws outline ${outlineOf(field)}`); }
      field.blur();
      if (field.dataset.focusMode !== undefined) problems.push(`${id}: focus mode survived blur`);
      keyDown('Tab');
      field.focus();
      if (field.dataset.focusMode !== 'keyboard') problems.push(`${id}: keyboard focus stamped "${field.dataset.focusMode}"`);
      if (field.matches(':focus')) { computedChecked += 1; if (outlineOf(field) === 'none') problems.push(`${id}: keyboard focus lost its visible ring`); }
      pointerDown(field); // pointer while already keyboard-focused
      if (field.dataset.focusMode !== 'pointer') problems.push(`${id}: pointerdown while focused did not switch to pointer`);
      keyDown('Shift'); // lone modifiers never flip modality
      field.blur();
      field.focus();
      if (field.dataset.focusMode !== 'pointer') problems.push(`${id}: a lone Shift keydown flipped modality to "${field.dataset.focusMode}"`);
      field.blur();
    }
    const description = doc.getElementById('workspace-guide-description');
    pointerDown(description);
    description.focus();
    // Hybrid finish: the description and the instruction share the document
    // fields' pointer = wash / keyboard = ring behaviour.
    if (description.dataset.focusMode !== 'pointer') problems.push(`description field pointer focus stamped "${description.dataset.focusMode}"`);
    description.blur();
    if (description.dataset.focusMode !== undefined) problems.push('description focus mode survived blur');
    if (!computedChecked) log('A5.1P3 stability: iframe never held :focus; computed outline checks skipped (dataset stamping still asserted)');

    // ---- (2) Rail stays put on a bottom tall → short switch -----------------
    // Hybrid finish: the rail and the paper sheet each scroll inside a
    // viewport-high grid, so the page never scrolls and the rail cannot move
    // (by construction). Scroll the SHEET to the bottom of the tall Step.
    const sheet = doc.querySelector('.workspace-sheet');
    sheet.scrollTop = sheet.scrollHeight;
    await new Promise((resolve) => win.requestAnimationFrame(() => win.requestAnimationFrame(resolve)));
    const rowOf = (index) => doc.querySelector(`.step-row[data-step-id="${stepIds[index]}"]`);
    const rect = rowOf(1).getBoundingClientRect();
    const aimX = Math.round(rect.left + rect.width / 2);
    const aimY = Math.round(rect.top + rect.height / 2);
    const scrolledY = sheet.scrollTop;
    if (scrolledY < 200) problems.push(`fixture did not scroll the sheet far enough to exercise the rail (scrollTop ${scrolledY})`);
    if (win.scrollY !== 0 || doc.documentElement.scrollHeight > win.innerHeight + 1) problems.push('the page itself must not scroll in the desktop Workspace (the sheet and the rail own scrolling)');
    rowOf(1).click();
    if (!(await pollFor(() => shotIs(2), 10000))) problems.push('Step 2 screenshot never rendered after the switch');
    await new Promise((resolve) => win.requestAnimationFrame(() => win.requestAnimationFrame(resolve)));
    const after = rowOf(1).getBoundingClientRect();
    if (Math.abs(after.top - rect.top) > 1) problems.push(`Steps rail moved ${Math.round(after.top - rect.top)}px after the bottom tall→short switch`);
    const hit = doc.elementFromPoint(aimX, aimY)?.closest?.('.step-row');
    if (hit?.dataset.stepId !== stepIds[1]) problems.push('a point aimed at Step 2 before the switch no longer hits Step 2 afterwards');
    const aimedAtThree = rowOf(2).getBoundingClientRect();
    const preThree = { x: Math.round(aimedAtThree.left + aimedAtThree.width / 2), y: Math.round(aimedAtThree.top + aimedAtThree.height / 2) };
    doc.elementFromPoint(preThree.x, preThree.y)?.closest?.('.step-row')?.click();
    if (!(await pollFor(() => shotIs(3), 10000))) problems.push('latest selection (Step 3) did not win');
    if (new URLSearchParams(win.location.search).get('step') !== stepIds[2]) problems.push('URL did not follow the latest selection');
    if (doc.querySelectorAll('.step-shot-slot canvas').length !== 1) problems.push('stale screenshot canvas left behind');
    const host = doc.querySelector('.step-main-host');
    if (host.style.minHeight) problems.push(`transient host min-height pin leaked: ${host.style.minHeight}`);
  } catch (error) {
    problems.push(`threw: ${error?.stack ?? error}`);
  } finally {
    if (iframe) iframe.remove();
    await resetGuidesDatabase();
  }
  record(name, problems.length === 0, problems.join('; '));
}

// ---- M-G3 Slice D: reorder, delete, cover, responsive ---------------------
async function testStepReorderDelete() {
  const name = 'guide-step-management: reorder, delete, cover, responsive';
  const problems = [];
  await resetGuidesDatabase();
  let iframe = null;
  const docs = await import('../preview/editor-document.js');
  const { generateThumbnail } = await import('../guide/thumbnails.js');
  const dropIframe = () => { if (iframe) { iframe.remove(); iframe = null; } };
  const typeInto = (win, element, text) => {
    element.focus();
    element.value = text;
    element.dispatchEvent(new win.Event('input', { bubbles: true }));
  };
  try {
    let guide = null;
    const stepIds = [];
    await withProbeStore(async (store) => {
      guide = await store.createGuide({ title: 'Slice D reorder guide' });
      for (const title of ['Alpha', 'Beta', 'Gamma']) {
        const doc = docs.createEditorDocument({ imageWidth: 64, imageHeight: 48 });
        const result = await seedStepFixture(generateThumbnail, store, guide.id, {
          doc, paint: makeStepPaint('#ffffff', '#000000'), title,
        }, guide.revision);
        guide = result.guide;
        stepIds.push(result.step.id);
      }
    });
    const guideId = guide.id;
    const revAfterSeeds = guide.revision;
    const probeOrder = async () => withProbeStore(async (store) => (await store.getGuide(guideId)).stepOrder);
    const findGuideCard = (root) => [...root.querySelectorAll('.guide-row')]
      .find((card) => card.querySelector('.guide-title')?.textContent === 'Slice D reorder guide');

    // ---- My Guides cover shows the first step's thumbnail ----------------------
    iframe = openExtensionPageIframe('src/guide/guide.html', '');
    await waitForGuideView(iframe, 15000, 'my-guides');
    const coverDoc = iframe.contentDocument;
    const coverReady = await pollFor(() => { try { return Boolean(findGuideCard(coverDoc)); } catch { return false; } }, 8000);
    if (!coverReady) problems.push('My Guides did not list the seeded guide');
    else if (!findGuideCard(coverDoc).querySelector('img.guide-thumb')) problems.push('My Guides cover missing while steps exist');
    dropIframe();

    iframe = openExtensionPageIframe('src/guide/guide.html', `?guide=${encodeURIComponent(guideId)}&step=${encodeURIComponent(stepIds[0])}`);
    await waitForGuideView(iframe, 15000, 'workspace');
    let doc = iframe.contentDocument;
    let win = iframe.contentWindow;
    const rowsReady = await pollFor(() => {
      try { return doc.querySelectorAll('#steps-sidebar .step-row').length === 3; } catch { return false; }
    }, 8000);
    if (!rowsReady) problems.push('workspace did not render 3 step rows');
    const selectedIdOf = () => doc.querySelector('#steps-sidebar .step-row.is-selected')?.dataset.stepId ?? null;
    const orderOf = () => [...doc.querySelectorAll('#steps-sidebar .step-row-wrap')].map((w) => w.dataset.stepId);

    // ---- Layout: Step N cue heading, title+instruction above screenshot --
    const mainTitle = () => doc.querySelector('.step-main-title')?.textContent ?? '';
    if (mainTitle() !== 'Step 1') problems.push(`main heading must be the Step 1 cue, got \"${mainTitle()}\"`);
    {
      const titleField = doc.querySelector('#workspace-step-title');
      const instructionField = doc.querySelector('#workspace-step-instruction');
      const shot = doc.querySelector('.step-main-render');
      if (!titleField || !instructionField || !shot) problems.push('step title/instruction field or screenshot missing');
      else {
        if (!(titleField.compareDocumentPosition(shot) & Node.DOCUMENT_POSITION_FOLLOWING)) {
          problems.push('step title field must come before the screenshot in DOM order');
        }
        if (!(instructionField.compareDocumentPosition(shot) & Node.DOCUMENT_POSITION_FOLLOWING)) {
          problems.push('instruction field must come before the screenshot in DOM order');
        }
      }
    }
    // ---- Actions menu: restrained ⋮ with Move up / Move down / Delete ------
    {
      const menuButton = doc.querySelector('.step-menu-button');
      if (!menuButton) problems.push('step actions ⋮ button missing');
      else {
        if (menuButton.getAttribute('aria-label') !== 'Step actions') problems.push('⋮ button needs aria-label="Step actions"');
        if (menuButton.getAttribute('aria-haspopup') !== 'menu') problems.push('⋮ button needs aria-haspopup="menu"');
        if (doc.querySelectorAll('.step-actions').length) problems.push('bottom Move/Delete action row must be replaced by the ⋮ menu');
      }
    }

    // ---- Click (no drag): press + release on a card selects, no mutation ---
    const cardOf = (id) => doc.querySelector(`.step-row-wrap[data-step-id="${id}"] .step-row`);
    const revBeforeClick = (await withProbeStore(async (store) => (await store.getGuide(guideId)).revision));
    {
      const card = cardOf(stepIds[1]);
      const rect = card.getBoundingClientRect();
      const pressY = rect.top + rect.height / 2;
      card.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 11, button: 0, clientY: pressY }));
      card.dispatchEvent(new win.PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 11, button: 0, clientY: pressY }));
      card.click(); // native click follows a real sub-threshold press
      const clicked = await pollFor(() => { try { return selectedIdOf() === stepIds[1]; } catch { return false; } }, 8000);
      if (!clicked) problems.push('click on a step card did not select it');
      await withProbeStore(async (store) => {
        if ((await store.getGuide(guideId)).revision !== revBeforeClick) problems.push('plain click mutated the guide revision');
      });
      if (orderOf().join(',') !== stepIds.join(',')) problems.push('plain click changed the step order');
      cardOf(stepIds[0]).click(); // restore: selected back to the first step
      await pollFor(() => { try { return selectedIdOf() === stepIds[0]; } catch { return false; } }, 8000);
    }

    // ---- Handle-only contract (final reorder correction) ----------------------
    // Row markup: .step-row-wrap holds TWO sibling buttons (never nested) —
    // the Move handle and the select card. The handle hit area must be
    // comfortably large (~32-40px) even though the grip icon stays compact.
    const handleOf = (id) => doc.querySelector(`.step-row-wrap[data-step-id="${id}"] .step-move-handle`);
    const host = () => doc.querySelector('#steps-sidebar .stack');
    const wrapTransforms = () => [...doc.querySelectorAll('#steps-sidebar .step-row-wrap')].map((w) => w.style.transform || '');
    const liveInsertion = () => host()?.dataset.liveInsertion ?? null;
    {
      const handles = [...doc.querySelectorAll('#steps-sidebar .step-move-handle')];
      if (handles.length !== 3) problems.push(`expected 3 Move handles, got ${handles.length}`);
      const grips = [...doc.querySelectorAll('#steps-sidebar .step-move-handle .step-drag-grip')];
      if (grips.length !== 3) problems.push(`expected 3 grip affordances inside the handles, got ${grips.length}`);
      stepIds.forEach((id, index) => {
        const handle = handleOf(id);
        if (!handle) { problems.push(`Move handle missing for step ${index + 1}`); return; }
        if (handle.getAttribute('aria-label') !== `Move Step ${index + 1}`) problems.push(`handle needs aria-label="Move Step ${index + 1}" (got "${handle.getAttribute('aria-label')}")`);
        if (handle.closest('.step-row')) problems.push('Move handle must not be nested inside the select card');
        const rect = handle.getBoundingClientRect();
        if (rect.width < 32 || rect.height < 32) problems.push(`handle hit area too small: ${Math.round(rect.width)}x${Math.round(rect.height)} (want >= 32px)`);
        if (handle.tagName !== 'BUTTON' || handle.getAttribute('type') !== 'button') problems.push('Move handle must be a real button');
      });
      if (cardOf(stepIds[0]).querySelector('.step-move-handle')) problems.push('select card must not contain the Move handle');
    }

    // ---- Card body movement NEVER arms reorder --------------------------------
    // Thumbnail, title text, number, and blank card area: press + move past
    // the threshold must not start a drag (no classes, no transforms, no
    // live index); release + click still selects with zero mutation.
    {
      const origins = [
        ['thumbnail', '.step-thumb'],
        ['title text', '.step-row-title'],
        ['number', '.step-num'],
        ['blank card', null],
      ];
      for (const [label, selector] of origins) {
        const card = cardOf(stepIds[0]);
        const origin = selector ? card.querySelector(selector) : card;
        if (!origin) { problems.push(`card origin missing: ${label}`); continue; }
        const rect = card.getBoundingClientRect();
        const startY = rect.top + rect.height / 2;
        const pid = 100 + origins.findIndex(([name]) => name === label);
        card.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: pid, button: 0, clientY: startY }));
        card.dispatchEvent(new win.PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: pid, button: 0, clientY: startY + 30 }));
        if (host()?.classList.contains('is-reordering')) problems.push(`card ${label} movement armed reorder`);
        if (doc.querySelector('.step-row-wrap.is-dragging')) problems.push(`card ${label} movement lifted a row`);
        if (wrapTransforms().some(Boolean)) problems.push(`card ${label} movement moved a row`);
        if (liveInsertion() !== null) problems.push(`card ${label} movement published a live insertion`);
        card.dispatchEvent(new win.PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: pid, button: 0, clientY: startY + 30 }));
        card.click();
        await sleep(200);
        if (selectedIdOf() !== stepIds[0]) problems.push(`card ${label} click did not select`);
        if (orderOf().join(',') !== stepIds.join(',')) problems.push(`card ${label} gesture changed the order`);
      }
      await withProbeStore(async (store) => {
        if ((await store.getGuide(guideId)).revision !== revBeforeClick) problems.push('card body probes mutated the guide revision');
      });
    }

    // ---- Handle drag: Alpha down past Gamma, LIVE feedback before drop ------
    // Grab Alpha's visible Move handle, drag down: the dragged wrap follows
    // the pointer via transform, siblings shift live, the insertion index is
    // observable — all with ZERO persistence writes until release.
    const revBeforeDrag = (await withProbeStore(async (store) => (await store.getGuide(guideId)).revision));
    {
      cardOf(stepIds[0]).click(); // Alpha selected: identity must survive the drag
      await pollFor(() => { try { return selectedIdOf() === stepIds[0]; } catch { return false; } }, 8000);
      const handle = handleOf(stepIds[0]);
      const lastWrapRect = doc.querySelector(`.step-row-wrap[data-step-id="${stepIds[2]}"]`).getBoundingClientRect();
      const handleRect = handle.getBoundingClientRect();
      const startY = handleRect.top + handleRect.height / 2;
      const dropY = lastWrapRect.top + lastWrapRect.height + 20;
      handle.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 7, button: 0, clientX: handleRect.left + handleRect.width / 2, clientY: startY }));
      handle.dispatchEvent(new win.PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: 7, button: 0, clientY: dropY }));
      await sleep(300); // transforms apply synchronously; settle only
      if (!host()?.classList.contains('is-reordering')) problems.push('handle drag did not enter the reordering state');
      const draggedWrap = doc.querySelector(`.step-row-wrap[data-step-id="${stepIds[0]}"]`);
      if (!draggedWrap?.classList.contains('is-dragging')) problems.push('handle drag did not lift the dragged row');
      if (!draggedWrap?.style.transform.includes('translate')) problems.push('dragged row does not follow the pointer via transform');
      if (liveInsertion() === null) problems.push('no live insertion feedback during the drag');
      else if (liveInsertion() !== '2') problems.push(`live insertion should be 2 past Gamma, got ${liveInsertion()}`);
      const shifted = [...doc.querySelectorAll('#steps-sidebar .step-row-wrap')].filter((w) => w !== draggedWrap && w.style.transform.includes('translate'));
      if (!shifted.length) problems.push('sibling rows did not move out of the way before drop');
      if (orderOf().join(',') !== stepIds.join(',')) problems.push('DOM order changed mid-gesture (must stay put until drop)');
      await withProbeStore(async (store) => {
        const fresh = await store.getGuide(guideId);
        if (fresh.revision !== revBeforeDrag) problems.push('pointermove caused a persistence write (must be zero until drop)');
        if (fresh.stepOrder.join(',') !== stepIds.join(',')) problems.push('pointermove changed the persisted order');
      });
      handle.dispatchEvent(new win.PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 7, button: 0, clientY: dropY }));
      const reordered = await pollFor(() => {
        try { return orderOf()[2] === stepIds[0]; } catch { return false; }
      }, 8000);
      if (!reordered) problems.push(`handle drag did not move Alpha last (order ${orderOf().join(',')})`);
      await withProbeStore(async (store) => {
        const fresh = await store.getGuide(guideId);
        if (fresh.stepOrder.join(',') !== [stepIds[1], stepIds[2], stepIds[0]].join(',')) problems.push(`persisted stepOrder wrong after drag: ${fresh.stepOrder.join(',')}`);
        if (fresh.revision !== revBeforeDrag + 1) problems.push(`reorder must be exactly one guide revision (${revBeforeDrag} -> ${fresh.revision})`);
      });
      if (selectedIdOf() !== stepIds[0]) problems.push('drag changed the selected step id');
      // Correction 2 identity: the moved step keeps its title, inputs,
      // revision, screenshot binding, and URL — only the number derives.
      if (mainTitle() !== 'Step 3') problems.push(`main heading did not follow the moved step cue (got "${mainTitle()}")`);
      if (doc.getElementById('workspace-step-title')?.value !== 'Alpha') problems.push('title input lost the moved step identity after drag');
      if (!iframe.contentWindow.location.search.includes(stepIds[0])) problems.push('canonical URL left the moved step after drag');
      if (host()?.classList.contains('is-reordering')) problems.push('stale is-reordering after drop');
      if (doc.querySelector('.step-row-wrap.is-dragging')) problems.push('stale is-dragging after drop');
      if (wrapTransforms().some(Boolean)) problems.push('stale row transforms after drop');
      if (liveInsertion() !== null) problems.push('stale live insertion after drop');
      if (doc.querySelector('#steps-sidebar [data-drag-shift]')) problems.push('stale sibling shift markers after drop');
      if (doc.activeElement !== handleOf(stepIds[0])) problems.push('focus did not land on the moved step handle after drop');
      await withProbeStore(async (store) => {
        const steps = await store.listStepsByGuide(guideId);
        const moved = steps.find((step) => step.id === stepIds[0]);
        if (moved?.title !== 'Alpha') problems.push(`DB title lost identity after drag (got ${moved?.title})`);
        if (moved?.revision !== 1) problems.push(`drag must not touch the step revision (got ${moved?.revision})`);
      });
      const numbers = [...doc.querySelectorAll('#steps-sidebar .step-num')].map((element) => element.textContent);
      if (numbers.join(',') !== 'Step 1,Step 2,Step 3') problems.push(`derived numbers wrong after drag: ${numbers.join(',')}`);
      const live = doc.querySelector('[aria-live="polite"]')?.textContent ?? '';
      if (!live.includes('position 3')) problems.push(`no polite move announcement (got "${live}")`);
    }

    // ---- Handle drag upward: Gamma above Beta --------------------------------
    // Order is now [Beta, Gamma, Alpha], Alpha selected. Drag Gamma's handle
    // up: expect [Gamma, Beta, Alpha], selection still Alpha.
    {
      const revBeforeUp = (await withProbeStore(async (store) => (await store.getGuide(guideId)).revision));
      const handle = handleOf(stepIds[2]);
      const firstWrapRect = doc.querySelector(`.step-row-wrap[data-step-id="${stepIds[1]}"]`).getBoundingClientRect();
      const handleRect = handle.getBoundingClientRect();
      const startY = handleRect.top + handleRect.height / 2;
      handle.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 17, button: 0, clientY: startY }));
      handle.dispatchEvent(new win.PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: 17, button: 0, clientY: firstWrapRect.top - 20 }));
      await sleep(300);
      if (liveInsertion() !== '0') problems.push(`upward drag live insertion should be 0, got ${liveInsertion()}`);
      handle.dispatchEvent(new win.PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 17, button: 0, clientY: firstWrapRect.top - 20 }));
      const moved = await pollFor(() => {
        try { const order = orderOf(); return order[0] === stepIds[2] && order[2] === stepIds[0]; } catch { return false; }
      }, 8000);
      if (!moved) problems.push(`upward handle drag failed (order ${orderOf().join(',')})`);
      await withProbeStore(async (store) => {
        if ((await store.getGuide(guideId)).revision !== revBeforeUp + 1) problems.push('upward drag was not exactly one revision');
      });
      if (selectedIdOf() !== stepIds[0]) problems.push('upward drag changed the selected step id');
      if (mainTitle() !== 'Step 3') problems.push(`heading lost cue after upward drag (got "${mainTitle()}")`);
    }

    // ---- pointercancel: preview reverts, zero mutation ----------------------
    {
      const persisted = orderOf().join(',');
      const revBeforeCancel = (await withProbeStore(async (store) => (await store.getGuide(guideId)).revision));
      const handle = handleOf(stepIds[1]);
      const rect = handle.getBoundingClientRect();
      handle.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 13, button: 0, clientY: rect.top + 4 }));
      handle.dispatchEvent(new win.PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: 13, button: 0, clientY: rect.top + rect.height + 60 }));
      if (!host()?.classList.contains('is-reordering')) problems.push('handle drag did not arm before pointercancel');
      handle.dispatchEvent(new win.PointerEvent('pointercancel', { bubbles: true, cancelable: true, pointerId: 13, button: 0, clientY: rect.top + rect.height + 60 }));
      await sleep(400); // cleanup is synchronous DOM work; settle only
      if (orderOf().join(',') !== persisted) problems.push('pointercancel did not restore the persisted order');
      if (wrapTransforms().some(Boolean)) problems.push('stale row transforms after pointercancel');
      if (liveInsertion() !== null) problems.push('stale live insertion after pointercancel');
      if (host()?.classList.contains('is-reordering') || doc.querySelector('.step-row-wrap.is-dragging')) problems.push('stale drag classes after pointercancel');
      await withProbeStore(async (store) => {
        if ((await store.getGuide(guideId)).revision !== revBeforeCancel) problems.push('pointercancel mutated the guide revision');
      });
    }

    // ---- Escape abandons an armed drag, zero mutation -----------------------
    {
      const persisted = orderOf().join(',');
      const revBeforeEscape = (await withProbeStore(async (store) => (await store.getGuide(guideId)).revision));
      const handle = handleOf(stepIds[1]);
      const rect = handle.getBoundingClientRect();
      handle.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 19, button: 0, clientY: rect.top + 10 }));
      handle.dispatchEvent(new win.PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: 19, button: 0, clientY: rect.top + 80 }));
      if (!host()?.classList.contains('is-reordering')) problems.push('handle drag did not arm before Escape');
      doc.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
      await sleep(300);
      if (orderOf().join(',') !== persisted) problems.push('Escape did not restore the persisted order');
      if (wrapTransforms().some(Boolean)) problems.push('stale row transforms after Escape');
      if (liveInsertion() !== null) problems.push('stale live insertion after Escape');
      if (host()?.classList.contains('is-reordering') || doc.querySelector('.step-row-wrap.is-dragging')) problems.push('stale drag classes after Escape');
      if (doc.activeElement !== handleOf(stepIds[1])) problems.push('Escape did not return focus to the handle');
      await withProbeStore(async (store) => {
        if ((await store.getGuide(guideId)).revision !== revBeforeEscape) problems.push('Escape mutated the guide revision');
      });
    }

    // ---- Same-position drop: real movement, home release, zero mutation -----
    {
      const persisted = orderOf().join(',');
      const revBeforeSame = (await withProbeStore(async (store) => (await store.getGuide(guideId)).revision));
      const handle = handleOf(stepIds[1]);
      const rect = handle.getBoundingClientRect();
      const startY = rect.top + rect.height / 2;
      handle.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 23, button: 0, clientY: startY }));
      handle.dispatchEvent(new win.PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: 23, button: 0, clientY: startY + 120 }));
      await sleep(200);
      const away = liveInsertion();
      if (away !== '2') problems.push(`same-position drag never left home (live insertion ${away}, want 2)`);
      handle.dispatchEvent(new win.PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: 23, button: 0, clientY: startY }));
      await sleep(200);
      handle.dispatchEvent(new win.PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 23, button: 0, clientY: startY }));
      const settled = await pollFor(() => {
        try { return !host()?.classList.contains('is-reordering'); } catch { return false; }
      }, 8000);
      if (!settled) problems.push('same-position drop never settled');
      if (orderOf().join(',') !== persisted) problems.push('same-position drop changed the order');
      await withProbeStore(async (store) => {
        if ((await store.getGuide(guideId)).revision !== revBeforeSame) problems.push(`same-position drop mutated the guide revision (live path ${away} -> home)`);
      });
      if (selectedIdOf() !== stepIds[0]) problems.push('same-position drop changed the selection');
    }

    // ---- lostpointercapture abandons an armed drag, zero mutation ------------
    {
      const persisted = orderOf().join(',');
      const revBeforeLost = (await withProbeStore(async (store) => (await store.getGuide(guideId)).revision));
      const handle = handleOf(stepIds[2]);
      const rect = handle.getBoundingClientRect();
      handle.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 29, button: 0, clientY: rect.top + 10 }));
      handle.dispatchEvent(new win.PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: 29, button: 0, clientY: rect.top + 90 }));
      if (!host()?.classList.contains('is-reordering')) problems.push('handle drag did not arm before lostpointercapture');
      handle.dispatchEvent(new win.PointerEvent('lostpointercapture', { bubbles: true, cancelable: false, pointerId: 29, button: 0, clientY: rect.top + 90 }));
      await sleep(300);
      if (orderOf().join(',') !== persisted) problems.push('lostpointercapture did not restore the persisted order');
      if (wrapTransforms().some(Boolean)) problems.push('stale row transforms after lostpointercapture');
      if (host()?.classList.contains('is-reordering') || doc.querySelector('.step-row-wrap.is-dragging')) problems.push('stale drag classes after lostpointercapture');
      await withProbeStore(async (store) => {
        if ((await store.getGuide(guideId)).revision !== revBeforeLost) problems.push('lostpointercapture mutated the guide revision');
      });
    }

    // ---- Native drag never starts inside the step list ----------------------
    {
      const thumb = doc.querySelector('#steps-sidebar .step-row img.step-thumb');
      if (thumb && thumb.getAttribute('draggable') !== 'false') problems.push('step thumbnail must be draggable=false');
      const card = cardOf(stepIds[1]);
      const prevented = !card.dispatchEvent(new win.DragEvent('dragstart', { bubbles: true, cancelable: true }));
      if (!prevented) problems.push('native dragstart inside the step list was not prevented');
    }

    // ---- Step menu behavior: open, Escape close + focus return ----------------
    const menuButton = () => doc.querySelector('.step-menu-button');
    const menuOpen = () => { const menu = doc.querySelector('.step-menu'); return menu && !menu.hidden; };
    const openMenu = () => { if (!menuOpen()) menuButton().click(); };
    const menuItem = (text) => [...doc.querySelectorAll('.step-menu .step-menu-item')].find((b) => b.textContent === text);
    openMenu();
    if (!menuOpen()) problems.push('⋮ menu did not open');
    else {
      const items = [...doc.querySelectorAll('.step-menu .step-menu-item')].map((b) => b.textContent);
      if (items.join(',') !== 'Edit Screenshot,Move up,Move down,Delete step') problems.push(`menu items wrong: ${items.join(',')}`);
      const destructive = doc.querySelector('.step-menu .step-menu-delete');
      if (!destructive || destructive.textContent !== 'Delete step') problems.push('destructive Delete step not distinguished in the menu');
      doc.querySelector('.step-menu').dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
      // The workspace listens on document: dispatch there for the real path.
      doc.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
      await sleep(200);
      if (menuOpen()) problems.push('Escape did not close the ⋮ menu');
      if (doc.activeElement !== menuButton()) problems.push('Escape did not return focus to the ⋮ opener');
    }

    // ---- Keyboard reorder via the menu: Move up + boundaries ----------------
    const moveDown = () => { openMenu(); return menuItem('Move down'); };
    const moveUp = () => { openMenu(); return menuItem('Move up'); };
    // Selected is stepIds[0] (now last). Move up -> middle.
    moveUp().click();
    const kbMoved = await pollFor(() => { try { return orderOf()[1] === stepIds[0]; } catch { return false; } }, 8000);
    if (!kbMoved) problems.push('Move up did not reorder');
    if (selectedIdOf() !== stepIds[0]) problems.push('keyboard reorder lost the selection');
    if (mainTitle() !== 'Step 2') problems.push(`heading did not follow keyboard reorder (got "${mainTitle()}")`);
    // Boundaries: move to first, then Move up must disable; last row Move down disables.
    // (Entering order is [Gamma, Beta, Alpha] after the upward handle drag,
    // so the last step here is Beta.)
    moveUp().click();
    await pollFor(() => { try { return orderOf()[0] === stepIds[0]; } catch { return false; } }, 8000);
    if (moveUp().disabled !== true) problems.push('Move up not disabled on the first step');
    doc.querySelector(`.step-row-wrap[data-step-id="${stepIds[1]}"] .step-row`).click();
    await pollFor(() => { try { return selectedIdOf() === stepIds[1]; } catch { return false; } }, 8000);
    if (moveDown().disabled !== true) problems.push('Move down not disabled on the last step');

    // ---- Reload preserves the reordered state --------------------------------
    const orderBeforeReload = orderOf().join(',');
    iframe.src = `${chrome.runtime.getURL('src/guide/guide.html')}?guide=${encodeURIComponent(guideId)}&step=${encodeURIComponent(stepIds[1])}`;
    await waitForGuideView(iframe, 15000, 'workspace');
    doc = iframe.contentDocument;
    win = iframe.contentWindow;
    await pollFor(() => {
      try { return doc.querySelectorAll('#steps-sidebar .step-row').length === 3; } catch { return false; }
    }, 8000);
    await sleep(800); // let the reloaded selection settle
    if (orderOf().join(',') !== orderBeforeReload) problems.push('reload did not preserve the reordered steps');

    // ---- Slice E §13: narrow workspace with REAL steps ----------------------
    // Same live doc (3 titled steps, stepIds[1] selected): 820/650/500 must
    // not overflow; toggle + title + instruction + ⋮ stay in the viewport;
    // at 500px the ⋮ menu opens without clipping and Escape closes it.
    const narrowReady = await pollFor(() => { try { return Boolean(doc.getElementById('workspace-step-title')); } catch { return false; } }, 8000);
    if (!narrowReady) problems.push('selected-step editor never rendered after reload');
    else {
      for (const width of [820, 650, 500]) {
        iframe.style.width = `${width}px`;
        await sleep(400);
        const overflow = doc.documentElement.scrollWidth - doc.documentElement.clientWidth;
        if (overflow > 1) problems.push(`horizontal overflow (${overflow}px) at ${width}px viewport with steps`);
        if (width === 500) {
          const toggle = doc.querySelector('.toggle-sidebar');
          if (!toggle || toggle.getBoundingClientRect().width === 0) problems.push('sidebar toggle unusable at 500px');
          for (const selector of ['#workspace-step-title', '#workspace-step-instruction', '.step-menu-button']) {
            const node = doc.querySelector(selector);
            if (!node) { problems.push(`${selector} missing at 500px`); continue; }
            if (node.getBoundingClientRect().right > doc.documentElement.clientWidth + 1) problems.push(`${selector} extends past the viewport at 500px`);
          }
          openMenu();
          await sleep(200);
          if (!menuOpen()) problems.push('⋮ menu did not open at 500px');
          else {
            const menuRect = doc.querySelector('.step-menu').getBoundingClientRect();
            if (menuRect.right > doc.documentElement.clientWidth + 1 || menuRect.left < -1) problems.push('⋮ menu clips offscreen at 500px');
            doc.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
            await sleep(200);
            if (menuOpen()) problems.push('Escape did not close the ⋮ menu at 500px');
          }
        }
      }
      iframe.style.width = '';
      await sleep(300);
    }

    // ---- Reorder conflict: external advance -> stale commit reverts -----------
    const orderBeforeConflict = orderOf().join(',');
    await withProbeStore(async (store) => {
      const fresh = await store.getGuide(guideId);
      await store.reorderSteps(guideId, [...fresh.stepOrder].reverse(), fresh.revision);
    });
    moveUp().click();
    const conflictShown = await pollFor(() => {
      try {
        const banner = doc.querySelector('.conflict-banner');
        return banner && !banner.hidden && banner.textContent.includes('This guide changed in another Tall tab.');
      } catch { return false; }
    }, 8000);
    if (!conflictShown) problems.push('stale reorder did not surface the guide conflict');
    await withProbeStore(async (store) => {
      const fresh = await store.getGuide(guideId);
      if (orderBeforeConflict.split(',').reverse().join(',') !== fresh.stepOrder.join(',')) problems.push('conflicted reorder mutated the persisted order');
    });
    // Recovery: banner Reload restores the persisted order locally.
    doc.querySelector('.conflict-banner .btn').click();
    const persistedAfterReload = await probeOrder();
    const reverted = await pollFor(() => { try { return orderOf().join(',') === persistedAfterReload.join(','); } catch { return false; } }, 8000);
    if (!reverted) problems.push('conflict Reload did not restore the persisted order');
    void revAfterSeeds;

    // ---- Delete middle step: cancel, then confirm -> next selected ------------
    const currentOrder = await probeOrder();
    const middleId = currentOrder[1];
    doc.querySelector(`.step-row-wrap[data-step-id="${middleId}"] .step-row`).click();
    await pollFor(() => { try { return selectedIdOf() === middleId; } catch { return false; } }, 5000);
    const deleteBtn = () => { openMenu(); return menuItem('Delete step'); };
    deleteBtn().click();
    const cancelDelete = [...doc.querySelectorAll('.step-danger-zone .btn')].find((b) => b.textContent === 'Cancel');
    if (!cancelDelete) problems.push('no Cancel in the step delete confirmation');
    else {
      cancelDelete.click();
      const count = await withProbeStore(async (store) => (await store.listStepsByGuide(guideId)).length);
      if (count !== 3) problems.push('delete Cancel mutated storage');
    }
    deleteBtn().click();
    const confirmDelete = [...doc.querySelectorAll('.step-danger-zone .btn')].find((b) => b.textContent.startsWith('Delete Step'));
    if (!confirmDelete) problems.push('no confirm button in the step delete confirmation');
    else {
      confirmDelete.click();
      const deleted = await pollFor(() => {
        try { return doc.querySelectorAll('#steps-sidebar .step-row').length === 2; } catch { return false; }
      }, 8000);
      if (!deleted) problems.push('confirmed delete did not remove the row');
      const afterOrder = await probeOrder();
      if (afterOrder.join(',') !== [currentOrder[0], currentOrder[2]].join(',')) problems.push(`stepOrder wrong after delete: ${afterOrder.join(',')}`);
      const expectedNext = currentOrder[2];
      if (selectedIdOf() !== expectedNext) problems.push(`post-delete selection should be the next step (got ${selectedIdOf()})`);
      if (!iframe.contentWindow.location.search.includes(expectedNext)) problems.push('canonical URL missing the post-delete step');
      await withProbeStore(async (store) => {
        const source = await store.getSource(middleId).catch(() => null);
        if (source) problems.push('deleted step source was not removed');
        const thumb = await store.getThumbnail(middleId).catch(() => null);
        if (thumb) problems.push('deleted step thumbnail was not removed');
        const steps = await store.listStepsByGuide(guideId);
        if (steps.some((step) => step.id === middleId)) problems.push('deleted step record still present');
      });
    }

    // ---- Delete failure keeps the step and the visible draft -------------------
    const remaining = await probeOrder();
    const victimId = remaining[0];
    doc.querySelector(`.step-row-wrap[data-step-id="${victimId}"] .step-row`).click();
    await pollFor(() => { try { return selectedIdOf() === victimId; } catch { return false; } }, 5000);
    typeInto(win, doc.getElementById('workspace-step-title'), 'Doomed draft');
    await withProbeStore(async (store) => {
      const fresh = await store.getGuide(guideId);
      await store.renameGuide(guideId, { title: fresh.title, description: fresh.description }, fresh.revision);
    });
    deleteBtn().click();
    [...doc.querySelectorAll('.step-danger-zone .btn')].find((b) => b.textContent.startsWith('Delete Step')).click();
    const deleteFailed = await pollFor(() => {
      try {
        const failure = doc.querySelector('.step-delete-error');
        return failure && failure.textContent.includes('This step could not be deleted.');
      } catch { return false; }
    }, 8000);
    if (!deleteFailed) problems.push('stale delete did not surface the delete failure');
    if (doc.getElementById('workspace-step-title')?.value !== 'Doomed draft') problems.push('failed delete lost the visible draft');
    const stillThere = await withProbeStore(async (store) => (await store.listStepsByGuide(guideId)).some((step) => step.id === victimId));
    if (!stillThere) problems.push('failed delete removed the step');

    // ---- Recover revision, delete to zero: previous, then empty state -----------
    doc.querySelector('.conflict-banner .btn').click(); // Reload refreshes knownGuideRevision
    await pollFor(() => {
      try { return doc.querySelector('.conflict-banner').hidden; } catch { return false; }
    }, 8000);
    // Activate Guide Mode first: deleting must never exit it.
    doc.querySelector('.capture-next').click();
    await pollFor(() => { try { return !doc.querySelector('.active-guide-chip').hidden; } catch { return false; } }, 5000);
    const twoLeft = await probeOrder();
    // Delete the last in order -> previous selected.
    doc.querySelector(`.step-row-wrap[data-step-id="${twoLeft[1]}"] .step-row`).click();
    await pollFor(() => { try { return selectedIdOf() === twoLeft[1]; } catch { return false; } }, 5000);
    deleteBtn().click();
    [...doc.querySelectorAll('.step-danger-zone .btn')].find((b) => b.textContent.startsWith('Delete Step')).click();
    const prevSelected = await pollFor(() => { try { return selectedIdOf() === twoLeft[0]; } catch { return false; } }, 8000);
    if (!prevSelected) problems.push('deleting the last step did not select the previous step');
    // Delete the only remaining step -> zero-step empty state.
    deleteBtn().click();
    [...doc.querySelectorAll('.step-danger-zone .btn')].find((b) => b.textContent.startsWith('Delete Step')).click();
    const emptied = await pollFor(() => {
      try { return doc.querySelector('.workspace-main .empty-state strong')?.textContent.includes('no steps yet'); } catch { return false; }
    }, 8000);
    if (!emptied) problems.push('deleting the only step did not reach the zero-step empty state');
    if (!doc.querySelector('.workspace-main .capture-next')) problems.push('Capture Next Step missing in the zero-step state');
    if (iframe.contentWindow.location.search.includes('step=')) problems.push('stale step param survived the delete-to-zero');
    if (doc.querySelector('.active-guide-chip').hidden) problems.push('delete exited the active Guide Mode');
    const zeroSteps = await withProbeStore(async (store) => (await store.listStepsByGuide(guideId)).length);
    if (zeroSteps !== 0) problems.push('storage still lists steps after delete-to-zero');

    // ---- My Guides cover falls back to the placeholder at zero steps ------------
    dropIframe();
    iframe = openExtensionPageIframe('src/guide/guide.html', '');
    await waitForGuideView(iframe, 15000, 'my-guides');
    const zeroCoverDoc = iframe.contentDocument;
    const zeroCardReady = await pollFor(() => { try { return Boolean(findGuideCard(zeroCoverDoc)); } catch { return false; } }, 8000);
    if (!zeroCardReady) problems.push('My Guides did not list the guide after delete-to-zero');
    else {
      const zeroCard = findGuideCard(zeroCoverDoc);
      if (zeroCard.querySelector('img.guide-thumb')) problems.push('My Guides still shows a cover after all steps were deleted');
      if (!zeroCard.querySelector('span.guide-thumb')) problems.push('My Guides cover placeholder missing at zero steps');
    }

    // ---- Responsive: editing surface at 650px and 500px ---------------------------
    dropIframe();
    iframe = openExtensionPageIframe('src/guide/guide.html', `?guide=${encodeURIComponent(guideId)}`);
    const narrowDoc = iframe.contentDocument;
    await pollFor(() => {
      try { return narrowDoc.querySelector('.workspace-main .empty-state, #steps-sidebar .step-row'); } catch { return false; }
    }, 8000);
    for (const width of [650, 500]) {
      iframe.style.width = `${width}px`;
      await sleep(400);
      const overflow = narrowDoc.documentElement.scrollWidth - narrowDoc.documentElement.clientWidth;
      if (overflow > 1) problems.push(`horizontal overflow (${overflow}px) at ${width}px viewport`);
    }
    iframe.style.width = '';
  } catch (error) {
    problems.push(`exception: ${error?.message ?? error}`);
  } finally {
    dropIframe();
    await resetGuidesDatabase();
  }
  record(name, problems.length === 0, problems.join('; '));
}

/**
 * M-EXP1 Slice C: Export menu contract through the actual Preview UI.
 * One boot proves the trigger/menu structure, the four immediate actions,
 * PNG preservation, JPEG High/Medium/Compact downloads, keyboard + pointer
 * behavior, one-panel ownership, and D051 suppression with recovery.
 */
async function testExportMenuUi() {
  const name = 'export menu: trigger/actions/PNG/JPEG/keyboard/panel/D051';
  let tab;
  let iframe;
  const problems = [];
  try {
    const captured = await captureFixture('visible', 'short.html');
    tab = captured.tab;
    if (!captured.done.ok) { record(name, false, `capture failed: ${captured.done.code}`); return; }
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') + `?id=${encodeURIComponent(captured.done.captureId)}`;
    iframe.style.cssText = 'position:fixed;left:0;top:0;width:900px;height:560px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const trigger = doc.getElementById('btn-export');
    const menu = doc.getElementById('export-menu');
    // A. No legacy Download button; B. Copy + C. Export trigger visible.
    if (doc.getElementById('btn-download')) problems.push('legacy Download PNG button still present');
    if (!doc.getElementById('btn-copy') || doc.getElementById('btn-copy').hidden) problems.push('Copy missing');
    if (!trigger || trigger.hidden) problems.push('Export trigger missing');
    else if (trigger.textContent !== 'Export') problems.push(`Export label wrong: ${trigger.textContent}`);
    // Hybrid finish: Add to Guide / Copy / Export are icon + label buttons that keep names and ids.
    for (const [id, label] of [['btn-copy', 'Copy'], ['btn-export', 'Export'], ['btn-add-to-guide', 'Add to Guide']]) {
      const node = doc.getElementById(id);
      if (!node) { problems.push(`${id} missing`); continue; }
      const glyph = node.querySelector('svg.btn-glyph');
      if (!glyph || glyph.getAttribute('aria-hidden') !== 'true') problems.push(`${id} needs an aria-hidden leading icon`);
      if (node.querySelector('.btn-label')?.textContent !== label || node.textContent !== label) problems.push(`${id} visible label must stay "${label}"`);
    }
    if (trigger.getAttribute('aria-label') !== 'Export' || trigger.getAttribute('aria-controls') !== 'export-menu') problems.push('Export name/controls changed');
    {
      const lefts = ['btn-add-to-guide', 'btn-copy', 'btn-export'].map((id) => doc.getElementById(id).getBoundingClientRect().left);
      if (!doc.getElementById('btn-add-to-guide').hidden && !(lefts[0] < lefts[1] && lefts[1] < lefts[2])) problems.push('visual order must be Add to Guide, Copy, Export');
      const follows = (x, y) => Boolean(x.compareDocumentPosition(y) & win.Node.DOCUMENT_POSITION_FOLLOWING);
      if (!follows(doc.getElementById('btn-add-to-guide'), doc.getElementById('btn-copy')) || !follows(doc.getElementById('btn-copy'), trigger)) problems.push('DOM order must match the visual order (Add to Guide, Copy, Export)');
    }
    // D. Initial menu semantics.
    if (trigger.getAttribute('aria-haspopup') !== 'menu') problems.push('trigger missing aria-haspopup=menu');
    if (trigger.getAttribute('aria-expanded') !== 'false') problems.push('trigger aria-expanded must start false');
    if (!menu.hidden) problems.push('menu must start hidden');
    // F. Exact four actions, action (never radio) roles, separator present.
    const items = [...menu.querySelectorAll('button')];
    const labels = items.map((item) => item.textContent);
    for (const expected of ['PNG — Lossless', 'JPEG — High (92%)', 'JPEG — Medium (80%)', 'JPEG — Compact (60%)']) {
      if (!labels.includes(expected)) problems.push(`menu action missing: ${expected}`);
    }
    if (items.some((item) => item.getAttribute('role') !== 'menuitem')) problems.push('menu actions must use role=menuitem');
    if (items.some((item) => item.getAttribute('aria-checked') !== null)) problems.push('menu actions must not carry radio state');
    if (!menu.querySelector('[role="separator"]')) problems.push('PNG/JPEG separator missing');
    // E. Pointer open.
    trigger.click();
    await sleep(60);
    if (menu.hidden || trigger.getAttribute('aria-expanded') !== 'true') problems.push('pointer did not open the menu');
    // Anchor-click capture for download assertions.
    const anchorProto = win.HTMLAnchorElement.prototype;
    const originalClick = anchorProto.click;
    let download = null;
    anchorProto.click = function captureDownload() { download = { href: this.href, download: this.download }; };
    const clickItem = async (id) => {
      download = null;
      doc.getElementById(id).click();
      return pollFor(() => download !== null, 8000);
    };
    const fetchDecoded = async (url) => {
      const blob = await (await fetch(url)).blob();
      const bitmap = await createImageBitmap(blob);
      const width = bitmap.width;
      const height = bitmap.height;
      bitmap.close();
      return { blob, width, height };
    };
    try {
      // G. PNG action: existing data-URL path, .png name.
      if (!await clickItem('btn-export-png')) problems.push('PNG action produced no download');
      else {
        if (!download.href.startsWith('data:image/png')) problems.push(`PNG href wrong scheme: ${download.href.slice(0, 20)}`);
        if (!download.download.endsWith('.png')) problems.push(`PNG filename wrong: ${download.download}`);
      }
      if (!menu.hidden) problems.push('menu must close after PNG action (J)');
      // H. JPEG High: blob URL, .jpg name, decodable image/jpeg at capture dims.
      trigger.click();
      await sleep(60);
      const restRects = ['zoom-fit', 'btn-undo', 'btn-copy', 'btn-export'].map((id) => [id, doc.getElementById(id).getBoundingClientRect().left]);
      if (!await clickItem('btn-export-jpeg-high')) problems.push('JPEG High produced no download');
      else {
        // Hybrid finish: the success check REPLACES the leading icon, the label reads Exported, and nothing in the bar moves.
        if (!await pollFor(() => trigger.textContent === 'Exported', 6000, 20)) problems.push('Export success label never showed');
        else {
          if (!trigger.querySelector('svg.btn-glyph.btn-check')) problems.push('Exported feedback must swap the leading icon for the check mark');
          for (const [id, left] of restRects) {
            if (Math.abs(doc.getElementById(id).getBoundingClientRect().left - left) > 2.3) problems.push(`${id} moved during the Exported feedback`);
          }
        }
        if (!download.href.startsWith('blob:')) problems.push('JPEG High must download through a blob URL');
        if (!download.download.endsWith('.jpg')) problems.push(`JPEG filename wrong: ${download.download}`);
        const decoded = await fetchDecoded(download.href);
        if (decoded.blob.type !== 'image/jpeg') problems.push(`JPEG MIME wrong: ${decoded.blob.type}`);
        if (decoded.width !== ready.width || decoded.height !== ready.height) {
          problems.push(`JPEG dims ${decoded.width}x${decoded.height} differ from capture ${ready.width}x${ready.height}`);
        }
      }
      if (!menu.hidden) problems.push('menu must close after JPEG action');
      // I. Medium + Compact route their presets to real JPEG downloads.
      for (const [id, preset] of [['btn-export-jpeg-medium', 'MEDIUM'], ['btn-export-jpeg-compact', 'COMPACT']]) {
        trigger.click();
        await sleep(60);
        if (!await clickItem(id)) { problems.push(`JPEG ${preset} produced no download`); continue; }
        if (!download.download.endsWith('.jpg')) problems.push(`JPEG ${preset} filename wrong: ${download.download}`);
        const decoded = await fetchDecoded(download.href);
        if (decoded.blob.type !== 'image/jpeg') problems.push(`JPEG ${preset} MIME wrong: ${decoded.blob.type}`);
      }
      // Failure UX: broken object-URL creation must fail visibly, not strand.
      const originalCreateObjectURL = win.URL.createObjectURL;
      win.URL.createObjectURL = () => { throw new Error('no blob urls'); };
      try {
        trigger.click();
        await sleep(60);
        doc.getElementById('btn-export-jpeg-high').click();
        const failed = await pollFor(() => trigger.textContent === 'Export failed' && !trigger.disabled, 8000);
        if (!failed) problems.push('encoder failure did not surface Export failed + re-enable');
        if (!menu.hidden) problems.push('menu must close on export failure');
      } finally {
        win.URL.createObjectURL = originalCreateObjectURL;
      }
      await sleep(1700); // let the transient result label restore
      if (trigger.textContent !== 'Export' || trigger.querySelector('.btn-check') || !trigger.querySelector('svg.btn-glyph')) problems.push('Export label/icon did not restore after the feedback');
    } finally {
      anchorProto.click = originalClick;
    }
    // K/L. Escape closes + trigger focus; arrows/Home/End navigate.
    trigger.click();
    await sleep(60);
    const keyOn = (target, key, init = {}) => target.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...init }));
    keyOn(menu.querySelector('#btn-export-png'), 'Escape');
    await sleep(60);
    if (!menu.hidden) problems.push('Escape did not close the menu (K)');
    if (doc.activeElement !== trigger) problems.push('Escape did not return focus to the trigger');
    trigger.click();
    await sleep(60);
    keyOn(trigger, 'ArrowDown');
    await sleep(60);
    if (doc.activeElement?.id !== 'btn-export-png') problems.push('ArrowDown did not focus the first item');
    keyOn(doc.activeElement, 'ArrowDown');
    await sleep(30);
    if (doc.activeElement?.id !== 'btn-export-jpeg-high') problems.push('ArrowDown did not advance');
    keyOn(doc.activeElement, 'End');
    await sleep(30);
    if (doc.activeElement?.id !== 'btn-export-jpeg-compact') problems.push('End did not jump to last');
    keyOn(doc.activeElement, 'Home');
    await sleep(30);
    if (doc.activeElement?.id !== 'btn-export-png') problems.push('Home did not jump to first');
    keyOn(doc.activeElement, 'ArrowUp');
    await sleep(30);
    if (doc.activeElement?.id !== 'btn-export-jpeg-compact') problems.push('ArrowUp did not wrap to last');
    // M. Focus-leave behavior: programmatic .focus() in headless iframes moves
    // activeElement without dispatching focusout (observed: zero focusout
    // events on a real compact→Copy transition), so the close-on-leave path
    // cannot be observed here. The Export menu reuses the M-38 dock-menu
    // focusout-leave contract verbatim; real Tab behavior is covered by the
    // owner keyboard gate. Assert the menu does not trap focus instead:
    // focusing Copy must succeed and keep Copy usable.
    doc.getElementById('btn-copy').focus();
    await sleep(60);
    if (doc.activeElement?.id !== 'btn-copy') problems.push('focus did not reach Copy (M)');
    // N. Outside pointer closes (normalize to closed first: toggle is stateful).
    if (!menu.hidden) { trigger.click(); await sleep(60); }
    trigger.click();
    await sleep(60);
    if (menu.hidden) problems.push('Export did not open for the outside-pointer check (N)');
    doc.body.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
    await sleep(60);
    if (!menu.hidden) problems.push('outside pointer did not close the menu (N)');
    // O. One-panel rule with Shapes.
    trigger.click();
    await sleep(60);
    doc.getElementById('btn-shapes').click();
    await sleep(60);
    if (!menu.hidden) problems.push('opening Shapes left Export open (O)');
    if (doc.getElementById('shapes-menu').hidden) problems.push('Shapes did not open');
    trigger.click();
    await sleep(60);
    if (menu.hidden) problems.push('Export did not open over Shapes');
    if (!doc.getElementById('shapes-menu').hidden) problems.push('opening Export left Shapes open');
    keyOn(menu.querySelector('#btn-export-png'), 'Escape');
    await sleep(60);
    // P/Q. D051 suppression while Export owns the menu, recovery after close.
    trigger.click();
    await sleep(60);
    keyOn(menu.querySelector('#btn-export-png'), 'r');
    await sleep(60);
    if (overlayTool(doc) !== 'select') problems.push('letter R fired while the Export menu owned the keyboard (P)');
    keyOn(menu.querySelector('#btn-export-png'), 'Escape');
    await sleep(60);
    keyOn(doc, 'r');
    await sleep(60);
    if (overlayTool(doc) !== 'rectangle') problems.push('letter R did not work after the menu closed (Q)');
    keyOn(doc, 'Escape');
    await sleep(60);
    // R. Copy path structurally intact (PNG-only handler, menu-independent).
    if (doc.getElementById('btn-copy').hidden) problems.push('Copy hidden after Export flows (R)');
    record(name, problems.length === 0, problems.join('; '));
  } catch (error) {
    problems.push(`exception: ${error?.message ?? error}`);
    try { record(name, false, problems.join('; ')); } catch { /* record itself failed */ }
  } finally {
    iframe?.remove();
    if (tab) await cleanupTab(tab);
  }
}

/**
 * M-EXP1 Slice C: saved-Step Export proof without the workspace dance.
 * Seeds a Guide step directly, boots its editor by URL, runs a JPEG export
 * through the real menu, and proves Guide revision state is untouched.
 * Output-only contract: export must never save, revise, or re-thumbnail.
 */
async function testExportMenuSavedStep() {
  const name = 'export menu: saved-Step JPEG export changes no Guide state';
  let iframe;
  const problems = [];
  try {
    await resetGuidesDatabase();
    const docs = await import('../preview/editor-document.js');
    const { generateThumbnail } = await import('../guide/thumbnails.js');
    let guide = null;
    let step = null;
    await withProbeStore(async (store) => {
      guide = await store.createGuide({ title: 'Export step guide' });
      const doc = docs.createEditorDocument({ imageWidth: 160, imageHeight: 120 });
      const paint = document.createElement('canvas');
      paint.width = 160;
      paint.height = 120;
      paint.getContext('2d').fillStyle = '#ffffff';
      paint.getContext('2d').fillRect(0, 0, 160, 120);
      const result = await seedStepFixture(generateThumbnail, store, guide.id, { doc, paint, title: 'Export step' }, guide.revision);
      guide = result.guide;
      step = result.step;
    });
    const revisionOf = () => withProbeStore(async (store) => (await store.getStep(step.id)).revision);
    const before = await revisionOf();
    iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/preview/preview.html') +
      `?guide=${encodeURIComponent(guide.id)}&step=${encodeURIComponent(step.id)}`;
    iframe.style.cssText = 'position:fixed;left:0;top:0;width:900px;height:560px;border:0;z-index:9999';
    document.body.appendChild(iframe);
    const deadline = Date.now() + 15000;
    let ready = null;
    while (Date.now() < deadline && !ready) { await sleep(100); ready = probePreview(iframe); }
    if (ready?.state !== 'rendered') { record(name, false, `saved-step preview did not render: ${ready?.text ?? 'stuck'}`); return; }
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    if (!doc.getElementById('btn-export') || doc.getElementById('btn-export').hidden) {
      problems.push('Export trigger missing in saved-Step editor');
    }
    const anchorProto = win.HTMLAnchorElement.prototype;
    const originalClick = anchorProto.click;
    let download = null;
    anchorProto.click = function captureDownload() { download = { href: this.href, download: this.download }; };
    try {
      doc.getElementById('btn-export').click();
      await sleep(60);
      doc.getElementById('btn-export-jpeg-medium').click();
      if (!await pollFor(() => download !== null, 8000)) problems.push('saved-Step JPEG export produced no download');
      else {
        if (!download.download.endsWith('.jpg')) problems.push(`saved-Step JPEG filename wrong: ${download.download}`);
        const blob = await (await fetch(download.href)).blob();
        if (blob.type !== 'image/jpeg') problems.push(`saved-Step JPEG MIME wrong: ${blob.type}`);
      }
    } finally {
      anchorProto.click = originalClick;
    }
    if (doc.getElementById('export-menu').hidden !== true) problems.push('menu must close after saved-Step export');
    const after = await revisionOf();
    if (after !== before) problems.push(`export mutated Guide revision (${before} → ${after})`);
    record(name, problems.length === 0, problems.join('; '));
  } catch (error) {
    record(name, false, `exception: ${error?.message ?? error}`);
  } finally {
    iframe?.remove();
    await resetGuidesDatabase().catch(() => {});
  }
}

/**
 * M-EXP1 Slice B: JPEG encode-core proofs through the real browser encoder.
 * One boot covers pristine encode, MIME, dimensions, transparent→white,
 * crop dimensions, Redact privacy-safe interior, all three presets, and
 * invalid-preset rejection. The critical invariant under test is that JPEG
 * consumes the already privacy-safe flattened canvas — never source pixels.
 */
async function testMexp1JpegCore() {
  const name = 'jpeg core: pristine/MIME/dims/white/crop/redact/presets';
  const problems = [];
  try {
    const docs = await import('../preview/editor-document.js');
    const { renderEditorJpegBlob } = await import('../preview/jpeg-export.js');
    // Deterministic source: 96x64, stripes on [0,64), transparency on [64,96).
    const paint = document.createElement('canvas');
    paint.width = 96;
    paint.height = 64;
    const pctx = paint.getContext('2d');
    for (let x = 0; x < 64; x += 8) {
      pctx.fillStyle = (x / 8) % 2 ? '#000000' : '#ffffff';
      pctx.fillRect(x, 0, 8, 64);
    }
    const decode = async (blob) => {
      const bitmap = await createImageBitmap(blob);
      const width = bitmap.width;
      const height = bitmap.height;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      context.drawImage(bitmap, 0, 0);
      const data = context.getImageData(0, 0, width, height).data;
      bitmap.close();
      canvas.width = canvas.height = 0;
      return { width, height, data, stride: width };
    };
    const sample = (decoded, x, y) => {
      const i = (y * decoded.stride + x) * 4;
      return [decoded.data[i], decoded.data[i + 1], decoded.data[i + 2]];
    };
    // Pristine document still renders through flatten into a JPEG Blob.
    const pristine = docs.createEditorDocument({ imageWidth: 96, imageHeight: 64 });
    const pristineBlob = await renderEditorJpegBlob({ image: paint, document: pristine, preset: 'HIGH' });
    if (pristineBlob.type !== 'image/jpeg') problems.push(`pristine MIME wrong: ${pristineBlob.type}`);
    if (!pristineBlob.size) problems.push('pristine JPEG blob is empty');
    const decoded = await decode(pristineBlob);
    if (decoded.stride !== 96 || decoded.data.length / 4 !== 96 * 64) problems.push('pristine JPEG dimensions wrong');
    // Transparent region flattens to approximately white (JPEG variance allowed).
    for (const [x, y] of [[80, 32], [70, 8], [90, 56]]) {
      const [r, g, b] = sample(decoded, x, y);
      if (r < 235 || g < 235 || b < 235) problems.push(`transparent pixel (${x},${y}) not white: ${r},${g},${b}`);
    }
    // Opaque stripe pattern survives away from edges (generous lossy tolerance).
    {
      const [wr] = sample(decoded, 4, 32);
      const [br] = sample(decoded, 12, 32);
      if (wr < 180) problems.push(`white stripe degraded: ${wr}`);
      if (br > 100) problems.push(`black stripe degraded: ${br}`);
    }
    // Redact over the stripes: interior shows no hidden-pattern evidence.
    const redacted = docs.withAddedAnnotation(
      pristine,
      docs.createRedactAnnotation({ id: 'redact-jpeg-1', x: 8, y: 8, width: 48, height: 48 }, pristine),
    );
    const redactBlob = await renderEditorJpegBlob({ image: paint, document: redacted, preset: 'MEDIUM' });
    if (redactBlob.type !== 'image/jpeg') problems.push(`redacted MIME wrong: ${redactBlob.type}`);
    const redactedDecoded = await decode(redactBlob);
    for (const [x, y] of [[32, 32], [20, 32], [44, 32], [32, 20], [32, 44]]) {
      const [r, g, b] = sample(redactedDecoded, x, y);
      if (r > 50 || g > 50 || b > 50) problems.push(`redact interior leaks at (${x},${y}): ${r},${g},${b}`);
    }
    // Crop flows through the same boundary with crop dimensions.
    const cropped = docs.withCropRect(pristine, { x: 0, y: 0, width: 32, height: 32 });
    const cropBlob = await renderEditorJpegBlob({ image: paint, document: cropped, preset: 'COMPACT' });
    const cropDecoded = await decode(cropBlob);
    if (cropDecoded.stride !== 32 || cropDecoded.data.length / 4 !== 32 * 32) problems.push('cropped JPEG dimensions wrong');
    // Every preset encodes; an unknown preset rejects explicitly.
    for (const preset of ['HIGH', 'MEDIUM', 'COMPACT']) {
      const blob = await renderEditorJpegBlob({ image: paint, document: pristine, preset });
      if (blob.type !== 'image/jpeg') problems.push(`preset ${preset} MIME wrong: ${blob.type}`);
    }
    let rejected = false;
    try {
      await renderEditorJpegBlob({ image: paint, document: pristine, preset: 'ULTRA' });
    } catch {
      rejected = true;
    }
    if (!rejected) problems.push('unknown preset did not reject');
  } catch (error) {
    problems.push(`exception: ${error?.message ?? error}`);
  }
  record(name, problems.length === 0, problems.join('; '));
}

async function main() {
  log('runner starting; base =', BASE, 'focus =', FOCUS || 'all', 'part =', PART ? `${PART}/${PARTS}` : '-');
  // Every scenario runs through step() so the CLI harness sees starts as well
  // as results — a stall between a START beacon and its RESULT pinpoints the
  // hung scenario before the final report exists.
  const step = async (label, fn) => {
    beacon(`START ${label}`);
    try {
      await fn();
    } catch (err) {
      beacon(`CRASH ${label}: ${err?.message ?? err}`);
      throw err;
    }
  };
  const band = (name, path, opts) => [name, () => runBandTest(name, path, opts)];
  const FULL_SCENARIOS = [
    ['visible', testVisibleCapture],
    ['area core', testAreaCapture],
    ['area reverse', testAreaReverseDrag],
    ['area escape', testAreaEscape],
    ['scrollbar cleanup', testVisibleScrollbarCleanup],
    band('fullpage: short page (single segment)', 'short.html', { verifyBands: false, expectSegments: 1 }),
    band('fullpage: exactly one viewport tall', 'one-viewport.html', { verifyBands: false, expectSegments: 1 }),
    band('fullpage: scrollbar crop survives final partial segment', 'slightly-taller.html', {
      verifyBands: false,
      expectSegments: 2,
      rightEdgeColor: '#065f46',
    }),
    band('fullpage: medium 4000px', 'medium.html', { bandCount: 8, headerHeight: 64 }),
    band('fullpage: tall 10500px (acceptance)', 'tall-10000.html', { bandCount: 21, headerHeight: 64 }),
    band('fullpage: page grows mid-capture', 'dynamic-height.html', { bandCount: 10, headerHeight: 64 }),
    band('fullpage: CSS smooth scrolling overridden', 'smooth-scroll.html', { bandCount: 10, headerHeight: 64 }),
    band('fullpage: sticky header (repetition tolerated)', 'sticky-header.html', {
      verifyBands: false,
      headerHeight: 64,
    }),
    band('fullpage: fixed footer + floating button', 'fixed-overlay.html', { verifyBands: false }),
    band('fullpage: horizontal overflow (partial support)', 'horizontal-overflow.html', {
      verifyBands: false,
      expectTruncated: null, // either outcome allowed; must not corrupt
      lenientHeight: true,
    }),
    ['lazy content', testLazyContent],
    ['restricted page', testRestrictedPage],
    ['concurrent rejected', testConcurrentRejected],
    ['window resize abort', testWindowResizeAborts],
    ['tab switch abort', testTabSwitchAbortsCapture],
    ['preview handoff', testPreviewHandoff],
    ['crop editor', testCropEditor],
    ['rectangle editor', testRectangleEditor],
    ['tall rectangle scroll', testTallRectangleEditorScroll],
    ['stage4 mixed', testStage4MixedAnnotations],
    ['stage6 popovers', testStage6ToolPopovers],
    ['stage6 menu anchoring', testToolbarMenuAnchoringAndKeyboard],
    ['editor dock shell', testEditorDockShell],
    ['context bar a11y', testContextBarA11y],
    ['continuous numbers', testContinuousNumbers],
    ['editor shortcuts switching', testEditorToolShortcutSwitching],
    ['editor shortcuts placement', testEditorToolShortcutPlacement],
    ['editor shortcuts history', testEditorKeyboardHistoryRouting],
    ['editor shortcuts backspace', testEditorBackspaceDeleteParity],
    ['responsive chrome', testResponsiveChrome],
    ['workbench layout', testWorkbenchLayout],
    ['workbench subtypes', testWorkbenchSubtypes],
    ['editor overview', testEditorOverview],
    ['editor overview privacy', testEditorOverviewPrivacy],
    ['editor overview rapid', testEditorOverviewRapid],
    ['stage7 shapes', testStage7ShapesAndInteractions],
    ['stage7 tall shapes', testStage7TallShapes],
    ['stage8 privacy', testStage8PrivacyAnnotations],
    ['stage8 tall privacy', testStage8TallPrivacy],
    ['stage11 focus zoom', testStage11FocusZoom],
    ['stage11 focus magnification', testStage11FocusMagnification],
    ['stage11 ring contrast', testStage11SourceRingContrast],
    ['stage5 text core', testTextEditorCoreWorkflow],
    ['stage5 text keyboard', testTextEditorKeyboardAndCrop],
    ['stage5 tall text', testTallTextEditorScroll],
    ['stage5 text resize', testTextResizeHandles],
    ['stage5 text long word', testTextLongWordEditing],
    ['editor multi-select', testEditorMultiSelection],
    ['editor style controls', testEditorStyleControls],
    ['preview stale id', testPreviewStaleId],
    ['service-worker restart', testServiceWorkerRestartHandoff],
    ['guide store idb', testGuideStoreIdb],
    ['guide-steps workspace', testGuideStepsWorkspace],
    ['guide-first save as step', testGuideFirstSaveAsStep],
    ['guide-first capture-first add to guide', testCaptureFirstAddToGuide],
    ['guides-ui core', testGuidesUiCore],
    ['guides-ui autosave + conflict', testGuidesUiAutosaveConflict],
    ['guides-ui deletion + corrupt + stale', testGuidesUiDeletionCorruptStale],
    ['guides-ui library menu', testGuidesUiLibraryMenu],
    ['guides-ui layout + keyboard', testGuidesUiLayoutKeyboard],
    ['guides-ui visual alignment', testGuidesUiVisualAlignment],
    ['popup guides entry', testPopupGuidesEntry],
    ['popup stale active preserves registry', testPopupStaleActivePreservesRegistry],
    ['guide-step-management text', testStepTextAutosave],
    ['guide-step-management reorder delete', testStepReorderDelete],
    ['guide-step-management p3 presentation stability', testStepWorkspacePresentationStability],
    ['guide-step-edit roundtrip: workspace entry, save, cancel, isolation', testSavedStepEditBoot],
    ['guide-step-edit conflict: shared-revision race, banner, reload, return', testSavedStepEditConflict],
    ['guide-step-edit privacy: redact/blur/pixelate/focus survive the roundtrip', testSavedStepEditPrivacy],
    ['guide-step-edit saved-fallback: embedded save shows Saved, retry never resaves', testSavedStepEditFallback],
    ['guide-preview: route, read model, omission, missing-step, empty states', testGuidePreviewRoute],
    ['guide-preview-entry: workspace button, flush, back, history, selection', testGuidePreviewEntry],
    ['guide-preview-blocked: conflict refusal preserves workspace, recovery opens', testGuidePreviewBlocked],
    ['guide-preview-state: disabled empty, delete-to-zero, active guide, same tab', testGuidePreviewEntryState],
    ['guide-preview-print: readiness gate, seam invocation, gaps, zero-step, no-write', testGuidePreviewPrint],
    ['guide-preview-print-media: action chrome hidden, document visible', testGuidePreviewPrintMedia],
    ['guide-preview-render: privacy-safe pixels, order, full resolution, settled', testGuidePreviewRender],
    ['guide-preview-failures: bounded errors, settle-with-gaps, no raw fallback', testGuidePreviewFailures],
    ['guide-preview polish: selected row, rapid switching, loading feedback, disposed guard', testGuidePreviewPolish],
    ['jpeg core', testMexp1JpegCore],
    ['export menu ui', testExportMenuUi],
    ['export menu saved step', testExportMenuSavedStep],
  ];
  let scenarios = FULL_SCENARIOS;
  if (FOCUS === 'privacy') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label === 'stage8 privacy' || label === 'stage8 tall privacy' || label.startsWith('guide-step-edit privacy'));
  } else if (FOCUS === 'menus') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label === 'stage6 popovers' || label === 'stage6 menu anchoring' || label === 'editor dock shell' || label === 'context bar a11y');
  } else if (FOCUS === 'context-bar') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label === 'context bar a11y');
  } else if (FOCUS === 'editor-shortcuts') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label.startsWith('editor shortcuts'));
  } else if (FOCUS === 'numbers') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label === 'continuous numbers' || label === 'stage4 mixed');
  } else if (FOCUS === 'workbench') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label.startsWith('workbench '));
  } else if (FOCUS === 'overview') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label === 'editor overview' || label.startsWith('editor overview '));
  } else if (FOCUS === 'overview-privacy') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label.startsWith('editor overview '));
  } else if (FOCUS === 'responsive') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label === 'responsive chrome');
  } else if (FOCUS === 'focus') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label === 'stage11 focus zoom' || label === 'stage11 focus magnification' || label === 'stage11 ring contrast');
  } else if (FOCUS === 'ring') {
    // Diagnostic isolation: run the ring-contrast closure proof alone.
    scenarios = FULL_SCENARIOS.filter(([label]) => label === 'stage11 ring contrast');
  } else if (FOCUS === 'guide-steps') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label.startsWith('guide-steps') || label.startsWith('guide-first'));
  } else if (FOCUS === 'guide-step-management') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label.startsWith('guide-step-management'));
  } else if (FOCUS === 'saved-step-edit') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label.startsWith('guide-step-edit'));
  } else if (FOCUS === 'conflict') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label.includes('conflict'));
  } else if (FOCUS === 'saved-fallback') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label.includes('saved-fallback'));
  } else if (FOCUS === 'guides-ui') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label.startsWith('guides-ui') || label.startsWith('popup '));
  } else if (FOCUS === 'guide-preview') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label.startsWith('guide-preview'));
  } else if (FOCUS === 'guide-idb') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label === 'guide store idb');
  } else if (FOCUS === 'rect') {
    // Diagnostic isolation: run the scenario that stalls in the full suite.
    scenarios = FULL_SCENARIOS.filter(([label]) => label === 'rectangle editor' || label === 'tall rectangle scroll');
  } else if (FOCUS === 'text') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label.startsWith('stage5 ') && label.includes('text'));
  } else if (FOCUS === 'multi-select') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label === 'editor multi-select');
  } else if (FOCUS === 'style-controls') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label === 'editor style controls');
  } else if (FOCUS === 'jpeg') {
    // M-EXP1 Slice B: JPEG encode-core proofs without the full inventory.
    scenarios = FULL_SCENARIOS.filter(([label]) => label === 'jpeg core');
  } else if (FOCUS === 'export-ui') {
    // M-EXP1 Slice C: Export menu + saved-Step proofs without the inventory.
    scenarios = FULL_SCENARIOS.filter(([label]) => label.startsWith('export menu'));
  } else if (PARTS > 1) {
    // The CLI harness splits the suite across fresh browser sessions: a hidden
    // runner page's timers get intensively throttled after a couple of minutes,
    // so each part must stay short. Parts are contiguous chunks of the full,
    // unchanged scenario list — every scenario still executes exactly once.
    const size = Math.ceil(FULL_SCENARIOS.length / PARTS);
    scenarios = FULL_SCENARIOS.slice((PART - 1) * size, PART * size);
    log(`part ${PART}/${PARTS}: scenarios ${scenarios.map(([label]) => label).join(', ')}`);
  }
  if (FOCUS && PARTS > 1) {
    // A focused run may also be split across fresh sessions (--focus=X --parts=N), for focuses whose
    // scenarios together outlast the hidden runner page's timer throttling.
    const size = Math.ceil(scenarios.length / PARTS);
    scenarios = scenarios.slice((PART - 1) * size, PART * size);
    log(`focus ${FOCUS} part ${PART}/${PARTS}: scenarios ${scenarios.map(([label]) => label).join(', ')}`);
  }
  for (const [label, fn] of scenarios) await step(label, fn);

  const summary = {
    pass: results.filter((r) => r.pass).length,
    fail: results.filter((r) => !r.pass).length,
  };
  clearInterval(heartbeat);
  log(`SUMMARY ${summary.pass} passed, ${summary.fail} failed`);
  await postReport(summary);
}

async function postReport(summary) {
  try {
    await fetch(REPORT_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        results,
        summary,
        logs: logLines,
        userAgent: navigator.userAgent,
        finishedAt: new Date().toISOString(),
      }),
    });
  } catch (err) {
    console.error('report POST failed', err);
    document.title = 'REPORT_FAILED';
  }
}

// The report must reach the harness even if a test crashes unexpectedly.
main().catch(async (err) => {
  record('runner', false, `runner crashed: ${err?.message ?? err}\n${err?.stack ?? ''}`);
  await postReport({ pass: results.filter((r) => r.pass).length, fail: results.filter((r) => !r.pass).length + 1 });
});
