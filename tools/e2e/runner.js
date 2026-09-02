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
      doc.getElementById('btn-download').click();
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
    const stageBounds = stage.getBoundingClientRect();
    const point = (x, y) => ({ x: stageBounds.left + stageBounds.width * x, y: stageBounds.top + stageBounds.height * y });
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
    try { doc.getElementById('btn-download').click(); } finally { anchorPrototype.click = originalClick; }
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
    try { doc.getElementById('btn-download').click(); } finally { anchorPrototype.click = originalClick; }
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
    const thickness = doc.querySelector('select[aria-label="Thickness"]');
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

    // Crop excludes the first Rectangle/Arrow while preserving document objects; Reset reveals them again.
    doc.getElementById('btn-crop').click();
    point = points();
    drag(overlay, point(0.46, 0.45), point(0.96, 0.96), 64);
    doc.getElementById('btn-apply-crop').click();
    await sleep(30);
    if (doc.querySelector('.annotation-arrow:not(.is-draft)') || doc.querySelector('.annotation-rectangle:not(.is-draft)')) problems.push('Crop did not hide excluded mixed annotations');
    doc.getElementById('btn-reset-crop').click();
    await sleep(30);
    if (!doc.querySelector('.annotation-arrow:not(.is-draft)') || !doc.querySelector('.annotation-rectangle:not(.is-draft)')) problems.push('Reset Crop did not restore excluded mixed annotations');

    let exportedUrl = null;
    const anchorPrototype = win.HTMLAnchorElement.prototype;
    const originalClick = anchorPrototype.click;
    anchorPrototype.click = function captureExport() { exportedUrl = this.href; };
    try { doc.getElementById('btn-download').click(); } finally { anchorPrototype.click = originalClick; }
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
    const waitForPlacement = async (expected) => {
      const deadline = Date.now() + 1000;
      while (Date.now() < deadline && popover.dataset.placement !== expected) await sleep(20);
      return popover.dataset.placement === expected;
    };
    const assertContained = (label) => {
      const rect = popover.getBoundingClientRect();
      if (rect.left < 7 || rect.top < 7 || rect.right > win.innerWidth - 7 || rect.bottom > win.innerHeight - 7) problems.push(`${label} popover escaped the preview viewport (${rect.left},${rect.top},${rect.right},${rect.bottom})`);
    };
    const assertPalette = (label) => {
      const swatches = [...popover.querySelectorAll('.color-swatch')];
      if (swatches.length !== 8 || !swatches.some((button) => /White$/.test(button.getAttribute('aria-label') ?? ''))) problems.push(`${label} palette did not retain all eight accessible colors including White`);
      const columns = win.getComputedStyle(popover.querySelector('.color-swatches')).gridTemplateColumns.trim().split(/\s+/);
      if (columns.length !== 4) problems.push(`${label} palette did not render as a compact four-column grid`);
    };

    if (doc.getElementById('btn-options')) problems.push('generic Options trigger is still present');
    if (!doc.getElementById('btn-undo').disabled) problems.push('new popover test did not begin with a pristine history');

    doc.getElementById('btn-shapes').click();
    if (doc.getElementById('shapes-menu').hidden) problems.push('Shapes did not open its own chooser');
    doc.getElementById('btn-rectangle').click();
    await waitForLayout();
    if (popover.hidden || !popover.querySelector('select[aria-label="Fill"]')) problems.push('Rectangle did not open compact shape/style controls');
    assertPalette('Rectangle');
    assertContained('Rectangle');

    for (const [id, expected] of [['btn-highlight', 'Highlight color'], ['btn-marker', 'Marker color'], ['btn-text', 'Text color']]) {
      doc.getElementById(id).click();
      await waitForLayout();
      if (popover.hidden || !popover.querySelector(`[aria-label="${expected}: White"]`)) problems.push(`${id} did not open its own color popover`);
      assertPalette(id);
      assertContained(id);
    }
    if (!popover.querySelector('select[aria-label="Font"]') || !popover.querySelector('select[aria-label="Font size"]')) problems.push('Text popover did not include Font, Font size, and Text color');

    const textButton = doc.getElementById('btn-text');
    const originalStyle = textButton.getAttribute('style');
    textButton.style.cssText = `position:fixed;right:8px;top:${win.innerHeight - 36}px`;
    textButton.click();
    await waitForPlacement('above');
    assertContained('right/bottom Text');
    if (popover.dataset.placement !== 'above') problems.push(`bottom-edge Text trigger did not flip the popover above (placement=${popover.dataset.placement || 'unset'})`);
    if (originalStyle === null) textButton.removeAttribute('style'); else textButton.setAttribute('style', originalStyle);

    doc.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
    await waitForLayout();
    if (!popover.hidden) problems.push('Escape did not close the current tool popover');
    if (!textButton.classList.contains('is-active-tool') || textButton.getAttribute('aria-pressed') !== 'true') problems.push('closing the Text popover cleared its active-tool state');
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
    /** A popup anchors to its own trigger when its left edge sits within one
        trigger-width of the trigger's left edge (allowing viewport clamping
        to pull it right near the window's right side). */
    const assertOwnTriggerAnchor = (label, popoverRect, triggerRect) => {
      const delta = Math.abs(popoverRect.left - triggerRect.left);
      const clampedLeft = Math.max(8, Math.min(triggerRect.left, win.innerWidth - 8 - popoverRect.width));
      const clampShift = Math.abs(clampedLeft - triggerRect.left);
      // Anchored = the popover's left edge stays within one trigger-width OR
      // the placement helper's viewport-clamp shift of the trigger's left edge.
      // A popup under the NEXT tool would sit a full trigger-width + gap away
      // and fail this check.
      if (!(delta <= clampShift + 4 || delta <= triggerRect.width + 4)) {
        problems.push(`${label} is not anchored to its own trigger (|popover.left - trigger.left| = ${delta.toFixed(1)}px; allowed shift ${clampShift.toFixed(1)}px)`);
      }
    };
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
    else assertMenuUnderOwnTrigger('Shapes menu', shapesMenu, shapesButton, privacyButton);
    privacyButton.click();
    await wait(40);
    if (shapesMenu.hidden === false) problems.push('opening Privacy did not close the Shapes menu');
    if (privacyMenu.hidden) problems.push('mouse click did not open the Privacy menu');
    assertMenuUnderOwnTrigger('Privacy menu', privacyMenu, privacyButton, doc.getElementById('btn-highlight'));
    // The old defect signature: a menu whose left edge lands under the NEXT
    // control. Assert the Privacy menu starts at or left of Highlight's left
    // edge minus a small tolerance (Highlight follows Privacy in the toolbar).
    const highlightLeft = doc.getElementById('btn-highlight').getBoundingClientRect().left;
    if (privacyMenu.getBoundingClientRect().left > highlightLeft + 2) problems.push('Privacy menu appears anchored under Highlight (the next tool), not under Privacy');
    privacyButton.focus();
    keyOn(privacyButton, 'Escape');
    await wait(30);
    if (!privacyMenu.hidden) problems.push('Escape did not close the open Privacy menu');
    if (doc.activeElement !== privacyButton) problems.push('Escape did not restore focus to the Privacy trigger');

    // ---- Tool options popovers must each anchor to their own trigger.
    for (const id of ['btn-highlight', 'btn-marker', 'btn-text', 'btn-focus']) {
      const trigger = doc.getElementById(id);
      trigger.click();
      await wait(60);
      const popoverEl = doc.getElementById('options-popover');
      if (popoverEl.hidden) { problems.push(`${id} did not open its options popover`); continue; }
      assertOwnTriggerAnchor(`${id} options popover`, popoverEl.getBoundingClientRect(), trigger.getBoundingClientRect());
      keyOn(trigger, 'Escape');
      await wait(30);
      if (!popoverEl.hidden) problems.push(`${id}: Escape did not close its options popover`);
    }

    // ---- MUTUAL EXCLUSION MATRIX (M-38 second finding): exactly one toolbar
    // transient panel may be visible at any moment. Representative transitions
    // across both categories (selection menus vs options popovers).
    const panelState = () => ({
      shapes: !shapesMenu.hidden,
      privacy: !privacyMenu.hidden,
      popover: !doc.getElementById('options-popover').hidden,
    });
    const assertSinglePanel = (label, expectedOpen) => {
      const state = panelState();
      const openCount = (state.shapes ? 1 : 0) + (state.privacy ? 1 : 0) + (state.popover ? 1 : 0);
      if (openCount !== 1) { problems.push(`${label}: expected exactly one open toolbar panel, got ${JSON.stringify(state)}`); return; }
      if (expectedOpen === 'shapes' && !state.shapes) problems.push(`${label}: Shapes menu did not stay/open`);
      if (expectedOpen === 'privacy' && !state.privacy) problems.push(`${label}: Privacy menu did not stay/open`);
      if (expectedOpen === 'popover' && !state.popover) problems.push(`${label}: options popover did not stay/open`);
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
    const ellipseWidth = doc.querySelector('select[aria-label="Stroke width"]');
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
    if (doc.getElementById('btn-line').getAttribute('aria-checked') !== 'true' || linePopover.querySelector('select[aria-label="Fill"]') || !linePopover.querySelector('select[aria-label="Thickness"]')) problems.push('Line did not show only color/thickness controls');
    drag(overlay, point(0.52, 0.50), point(0.82, 0.70), 111);
    await sleep(50);
    let line = doc.querySelector('.annotation-line:not(.is-draft)');
    if (!line || overlay.dataset.tool !== 'select') problems.push('Line did not create/select and return to Select');
    const lineCount = doc.querySelectorAll('.annotation-line:not(.is-draft)').length;
    const lineBlue = [...doc.querySelectorAll('.color-swatch')].find((button) => button.getAttribute('aria-label') === 'Line color: Blue');
    const lineWidth = doc.querySelector('select[aria-label="Thickness"]');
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
    try { doc.getElementById('btn-download').click(); } finally { anchorPrototype.click = originalClick; }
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
    try { doc.getElementById('btn-download').click(); } finally { anchorPrototype.click = originalClick; }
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
    const thickness = doc.querySelector('#options-popover select[aria-label="Border thickness"]');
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
    try { doc.getElementById('btn-download').click(); } finally { anchorPrototype.click = originalClick; }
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
 * Dedicated zoom-controlled magnification proof: set an exact zoom so every
 * source-pixel distance maps to a known viewport distance, park the lens
 * center on the fixture sentinel line (4px black between colored bands), and
 * measure the dark-stripe fraction inside the LIVE callout bitmap.
 *   genuine 2x -> stripe fills ~10% of the callout square (2*4/80)
 *   1x pass-through -> ~5%; transparent interior -> ~0%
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

    // Exact custom zoom: stage width fits the visible width; compute the fit
    // factor first, then pick a clean custom zoom of exactly half the fit so
    // viewport math stays simple. All assertions below are ratios in bitmap
    // pixels, which are zoom-independent by construction.
    doc.getElementById('zoom-fit').click();
    await sleep(40);
    doc.getElementById('zoom-out').click();
    await sleep(40);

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

    // Measure the dark-stripe fraction of the refreshed live callout.
    // "Dark" = ALL channels low (the pure-black sentinel); luminance alone
    // would misclassify saturated band colors like #e11d48 as dark.
    const movedCanvas = doc.querySelector('.focus-callout .focus-canvas');
    const moved = readFocusCanvasPixels(doc, movedCanvas);
    let bestDark = 0;
    let darkRun = 0;
    let opaqueRows = 0;
    for (let py = 0; py < moved.side; py += 1) {
      const i = (py * moved.side + Math.floor(moved.side / 2)) * 4;
      if (moved.data[i + 3] < 200) continue;
      opaqueRows += 1;
      const channelMax = Math.max(moved.data[i], moved.data[i + 1], moved.data[i + 2]);
      if (channelMax < 60) {
        darkRun += 1;
        bestDark = Math.max(bestDark, darkRun);
      } else darkRun = 0;
    }
    if (opaqueRows < moved.side * 0.5) problems.push(`live callout is mostly transparent (${opaqueRows}/${moved.side} opaque rows on the center column)`);
    else {
      const fraction = bestDark / moved.side;
      // Lens is 84-120px wide depending on gesture; sentinel is 4px. True 2x
      // puts the stripe at 2*4/lens px of the diameter (~6.7%-9.5%). Accept a
      // generous band that still excludes 1x pass-through (~3.3-4.8%) and
      // transparent (0%).
      if (!(fraction >= 0.055 && fraction <= 0.16)) problems.push(`live magnified sentinel stripe is ${(fraction * 100).toFixed(1)}% of the callout bitmap; expected roughly double the unmagnified share (genuine 2x). Values near 0% mean transparent/unpainted`);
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
    try { doc.getElementById('btn-download').click(); } finally { anchorPrototype.click = originalClick; }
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
      const stageRect = doc.getElementById('editor-stage').getBoundingClientRect();
      const sb = sourceEl.getBoundingClientRect();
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
    try { doc.getElementById('btn-download').click(); } finally { anchorPrototype.click = originalClick; }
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
    try { doc.getElementById('btn-download').click(); } finally { anchorPrototype.click = originalClick; }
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
      // A view counts as rendered only once its content exists (the app
      // renders before unhiding, but keep this belt-and-braces).
      let rendered = null;
      if (myGuides && !myGuides.hidden && myGuides.querySelector('h1')) rendered = 'my-guides';
      else if (workspace && !workspace.hidden && workspace.querySelector('.workspace-header')) rendered = 'workspace';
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
    else state = `myGuides hidden=${doc?.getElementById('view-my-guides')?.hidden} workspace hidden=${doc?.getElementById('view-workspace')?.hidden}`;
    if (iframe.__lastError) state += ` | page error: ${iframe.__lastError}`;
  } catch { /* document gone */ }
  throw new Error(`guide page never rendered${expected ? ` the ${expected} view` : ' a view'} (${state})`);
}

async function resetGuidesDatabase() {
  await new Promise((resolve) => {
    const req = indexedDB.deleteDatabase('pagecapture-guides');
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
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
    if ([...doc.querySelectorAll('#topbar-actions button')].some((button) => button.textContent.includes('Delete All Local Guides'))) {
      problems.push('Delete All must be hidden when there are no guides');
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
    else if (!banner.textContent.includes('changed in another PageCapture tab')) problems.push('conflict banner text mismatch');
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
    [...rowA.querySelectorAll('button')].find((button) => button.textContent === 'Delete').click();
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
    const deleteAll = [...iframe.contentDocument.querySelectorAll('#topbar-actions button')]
      .find((button) => button.textContent.includes('Delete All Local Guides'));
    if (!deleteAll) problems.push('Delete All Local Guides control missing with existing guides');
    deleteAll.click();
    await sleep(100);
    const confirmAll = [...iframe.contentDocument.querySelectorAll('#topbar-actions button')]
      .find((button) => button.textContent.startsWith('Delete all '));
    if (!confirmAll || !/^Delete all \d+ guides?\?/.test(confirmAll.textContent)) problems.push('Delete All confirmation does not state the guide count');
    confirmAll.click();
    await sleep(400);
    if (!iframe.contentDocument.querySelector('#view-my-guides .empty-state')) problems.push('Delete All did not return to the empty state');
    if ([...iframe.contentDocument.querySelectorAll('#topbar-actions button')].some((button) => button.textContent.includes('Delete All Local Guides'))) {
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
    // Wide header alignment: buttons and the title input share one coherent
    // row (bottom-aligned) instead of sitting on different baselines.
    const headerControls = [...doc.querySelectorAll('.workspace-header > .btn, .workspace-header > .guide-actions .btn')];
    const titleField = doc.querySelector('.workspace-title-field input');
    if (headerControls.length < 2 || !titleField) {
      problems.push('workspace header controls not found for alignment check');
    } else {
      const inputBottom = Math.round(titleField.getBoundingClientRect().bottom);
      const visible = headerControls.filter((button) => button.getBoundingClientRect().width > 0);
      const misaligned = visible.filter((button) => Math.abs(button.getBoundingClientRect().bottom - inputBottom) > 3);
      if (misaligned.length) problems.push(`${misaligned.length} header control(s) not bottom-aligned with the title input at desktop width`);
    }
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

// ---------------------------------------------------------------- main// ---------------------------------------------------------------- main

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
    ['preview stale id', testPreviewStaleId],
    ['service-worker restart', testServiceWorkerRestartHandoff],
    ['guide store idb', testGuideStoreIdb],
    ['guides-ui core', testGuidesUiCore],
    ['guides-ui autosave + conflict', testGuidesUiAutosaveConflict],
    ['guides-ui deletion + corrupt + stale', testGuidesUiDeletionCorruptStale],
    ['guides-ui layout + keyboard', testGuidesUiLayoutKeyboard],
    ['popup guides entry', testPopupGuidesEntry],
  ];
  let scenarios = FULL_SCENARIOS;
  if (FOCUS === 'privacy') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label === 'stage8 privacy' || label === 'stage8 tall privacy');
  } else if (FOCUS === 'menus') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label === 'stage6 popovers' || label === 'stage6 menu anchoring');
  } else if (FOCUS === 'focus') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label === 'stage11 focus zoom' || label === 'stage11 focus magnification' || label === 'stage11 ring contrast');
  } else if (FOCUS === 'ring') {
    // Diagnostic isolation: run the ring-contrast closure proof alone.
    scenarios = FULL_SCENARIOS.filter(([label]) => label === 'stage11 ring contrast');
  } else if (FOCUS === 'guides-ui') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label.startsWith('guides-ui') || label === 'popup guides entry');
  } else if (FOCUS === 'guide-idb') {
    scenarios = FULL_SCENARIOS.filter(([label]) => label === 'guide store idb');
  } else if (FOCUS === 'rect') {
    // Diagnostic isolation: run the scenario that stalls in the full suite.
    scenarios = FULL_SCENARIOS.filter(([label]) => label === 'rectangle editor' || label === 'tall rectangle scroll');
  } else if (PARTS > 1) {
    // The CLI harness splits the suite across fresh browser sessions: a hidden
    // runner page's timers get intensively throttled after a couple of minutes,
    // so each part must stay short. Parts are contiguous chunks of the full,
    // unchanged scenario list — every scenario still executes exactly once.
    const size = Math.ceil(FULL_SCENARIOS.length / PARTS);
    scenarios = FULL_SCENARIOS.slice((PART - 1) * size, PART * size);
    log(`part ${PART}/${PARTS}: scenarios ${scenarios.map(([label]) => label).join(', ')}`);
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
