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

const BAND_COLORS = ['#e11d48', '#f59e0b', '#10b981', '#3b82f6', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316'];
const COLOR_TOL = 26; // per-channel tolerance for text antialiasing edges

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const logEl = document.getElementById('log');
const logLines = [];
function log(...args) {
  logLines.push(args.join(' '));
  logEl.textContent += args.join(' ') + '\n';
  console.log('[e2e]', ...args);
}

const results = [];
function record(name, pass, detail = '', extra = {}) {
  results.push({ name, pass, detail, ...extra });
  log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
}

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

async function requestCapture(mode, tabId) {
  let ack;
  try {
    ack = await chrome.runtime.sendMessage({ type: 'CAPTURE_START', mode, tabId });
  } catch (err) {
    return { ok: false, code: 'SEND_FAILED', message: String(err?.message ?? err) };
  }
  if (!ack?.ok) return { ok: false, code: ack?.code, message: ack?.message };
  const done = await waitForJobDone(ack.jobId);
  if (done.timeout) return { ok: false, code: 'JOB_TIMEOUT', message: 'JOB_DONE never arrived' };
  return done;
}

async function openFixture(path) {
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
  await Promise.all(
    tabs
      .filter((t) => t.url?.startsWith('chrome-extension://' + mine + '/') && !t.url.includes('runner.html'))
      .map((t) => chrome.tabs.remove(t.id).catch(() => {})),
  );
}

async function cleanupTab(tab) {
  await chrome.tabs.remove(tab.id).catch(() => {});
  await closeExtensionTabs();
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
    await sleep(1500);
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
  const overlayShown = getComputedStyle(messageView).display !== 'none';
  const messageText = doc.getElementById('message-text').textContent;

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
    doc.getElementById('btn-rectangle').click();
    drag(overlay, point(0.08, 0.08), point(0.22, 0.22), 51);
    doc.getElementById('btn-arrow').click();
    drag(overlay, point(0.30, 0.20), point(0.64, 0.34), 52);
    await sleep(50);
    let arrow = doc.querySelector('.annotation-arrow:not(.is-draft)');
    if (!arrow || overlay.dataset.tool !== 'select') problems.push('Arrow did not create/select and return to Select');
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

// ---------------------------------------------------------------- main

async function main() {
  log('runner starting; base =', BASE);
  await testVisibleCapture();
  await testVisibleScrollbarCleanup();
  await runBandTest('fullpage: short page (single segment)', 'short.html', { verifyBands: false, expectSegments: 1 });
  await runBandTest('fullpage: exactly one viewport tall', 'one-viewport.html', { verifyBands: false, expectSegments: 1 });
  await runBandTest('fullpage: scrollbar crop survives final partial segment', 'slightly-taller.html', {
    verifyBands: false,
    expectSegments: 2,
    rightEdgeColor: '#065f46',
  });
  await runBandTest('fullpage: medium 4000px', 'medium.html', { bandCount: 8, headerHeight: 64 });
  await runBandTest('fullpage: tall 10500px (acceptance)', 'tall-10000.html', { bandCount: 21, headerHeight: 64 });
  await runBandTest('fullpage: page grows mid-capture', 'dynamic-height.html', { bandCount: 10, headerHeight: 64 });
  await runBandTest('fullpage: CSS smooth scrolling overridden', 'smooth-scroll.html', { bandCount: 10, headerHeight: 64 });
  await runBandTest('fullpage: sticky header (repetition tolerated)', 'sticky-header.html', {
    verifyBands: false,
    headerHeight: 64,
  });
  await runBandTest('fullpage: fixed footer + floating button', 'fixed-overlay.html', { verifyBands: false });
  await runBandTest('fullpage: horizontal overflow (partial support)', 'horizontal-overflow.html', {
    verifyBands: false,
    expectTruncated: null, // either outcome allowed; must not corrupt
    lenientHeight: true,
  });
  await testLazyContent();
  await testRestrictedPage();
  await testConcurrentRejected();
  await testWindowResizeAborts();
  await testPreviewHandoff();
  await testCropEditor();
  await testRectangleEditor();
  await testTallRectangleEditorScroll();
  await testStage4MixedAnnotations();
  await testPreviewStaleId();
  await testServiceWorkerRestartHandoff();

  const summary = {
    pass: results.filter((r) => r.pass).length,
    fail: results.filter((r) => !r.pass).length,
  };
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
