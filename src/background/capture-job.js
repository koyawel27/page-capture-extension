// Capture orchestration. One job at a time; the service worker routes CAPTURE_START
// here and the job drives the pipeline described in CAPTURE_ENGINE_SPEC.md:
//
//   validate -> inject bridge -> prepare (save state) -> scroll/capture loop
//            -> restore state -> stitch -> cache -> open preview -> broadcast done
//
// The scroll/capture handshake (D009): for each segment the SW asks the bridge to
// scroll, waits for the bridge's ACTUAL settled position, checks the tab is still
// the foreground tab, then calls captureVisibleTab (paced to Chrome's quota).

import { MSG, MODE } from '../shared/messages.js';
import { CaptureError, ERR, isCaptureQuotaError, isCaptureAccessError, isCapturePermissionError, classifyCommsFailure } from '../shared/errors.js';
import { analyzePageUrl } from '../shared/pages.js';
import { hostFromUrl } from '../shared/naming.js';
import { MAX_SEGMENTS, estimateSegmentCount } from '../shared/capture-plan.js';
import { selectionGeometryMatches } from '../shared/area-capture.js';
import { stitchSegments, cropVisibleCaptureToContent, cropAreaCapture } from './stitcher.js';
import { storeCapture, releaseCapture } from './capture-store.js';

// Chrome enforces MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND = 2 (D008).
const CAPTURE_MIN_INTERVAL_MS = 600;
const CAPTURE_QUOTA_RETRY_DELAYS_MS = [1200, 2500];
const TAB_MESSAGE_TIMEOUT_MS = 10000;

/** @type {{id:string, captureId:string, mode:string, tabId:number, windowId:number,
 *          url:string, title:string, startedAt:number, lastCaptureAt:number,
 *          segmentsDone:number, segmentsEstimated:number}|null} */
let activeJob = null;

// Preview tab -> capture id: closing a preview releases its artifact (D020).
const previewTabs = new Map();

chrome.tabs.onRemoved.addListener((tabId) => {
  const captureId = previewTabs.get(tabId);
  if (captureId !== undefined) {
    previewTabs.delete(tabId);
    releaseCapture(captureId).catch(() => {});
  }
});

let captureSeq = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function getJobStatus() {
  if (!activeJob) return { busy: false };
  return {
    busy: true,
    jobId: activeJob.id,
    mode: activeJob.mode,
    segmentsDone: activeJob.segmentsDone,
    segmentsEstimated: activeJob.segmentsEstimated,
  };
}

function broadcast(payload) {
  // No listeners (popup closed, no preview yet) is normal — swallow that error.
  chrome.runtime.sendMessage(payload).catch(() => {});
}

function setBadge(text, color = '#4f46e5') {
  const badge = { text };
  try {
    if (text) chrome.action.setBadgeBackgroundColor({ color });
    chrome.action.setBadgeText(badge);
  } catch (err) {
    console.warn('[PageCapture] badge update failed:', err);
  }
}

/**
 * Validate the request, create the job, and kick the async run.
 * Resolves as soon as the job is accepted (or rejected with a CaptureError).
 */
export async function startCaptureJob({ mode, tabId, area = null }) {
  if (activeJob) throw new CaptureError(ERR.CAPTURE_IN_PROGRESS);

  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch (err) {
    throw new CaptureError(ERR.NO_ACTIVE_TAB, { detail: `tabs.get(${tabId})`, cause: err });
  }

  const analysis = analyzePageUrl(tab.url);
  if (!analysis.allowed) throw new CaptureError(ERR.UNSUPPORTED_PAGE, { detail: tab.url });

  const now = Date.now();
  activeJob = {
    id: `job-${now}-${Math.random().toString(36).slice(2, 8)}`,
    captureId: `cap-${now}-${++captureSeq}`,
    mode,
    tabId: tab.id,
    windowId: tab.windowId,
    url: tab.url,
    title: tab.title || '',
    startedAt: now,
    lastCaptureAt: 0,
    segmentsDone: 0,
    segmentsEstimated: 1,
    area,
  };
  setBadge('\u2022'); // "recording" dot
  runJob(activeJob).catch((err) => console.error('[PageCapture] job crashed:', err)); // runJob never rejects
  return { jobId: activeJob.id, captureId: activeJob.captureId };
}

async function runJob(job) {
  try {
    if (job.mode === MODE.VISIBLE) {
      await runVisibleCapture(job);
    } else if (job.mode === MODE.AREA) {
      await runAreaCapture(job);
    } else {
      await runFullPageCapture(job);
    }
  } catch (err) {
    const ce = CaptureError.is(err) ? err : null;
    console.error('[PageCapture] capture failed:', err);
    const code = ce ? ce.code : ERR.INTERNAL;
    const message = ce ? ce.userMessage : 'Something went wrong. Please retry.';
    broadcast({
      type: MSG.JOB_DONE,
      jobId: job.id,
      ok: false,
      code,
      message,
      detail: ce?.detail ?? String(err?.message ?? err),
    });
    openPreview(job.captureId, { error: code });
  } finally {
    activeJob = null;
    setBadge('');
  }
}

// ---------------------------------------------------------------- visible area

async function runVisibleCapture(job) {
  const startedAt = Date.now();
  await assertTabForeground(job); // tab must be the active one we were invoked on
  // The bridge's ping is a read-only geometry measurement. Unlike PC_PREPARE,
  // it does not save state, force scroll behavior, or scroll the page.
  const metrics = await injectBridge(job.tabId);
  if (!(metrics?.viewportHeight > 0 && metrics?.viewportWidth > 0)) {
    throw new CaptureError(ERR.COMMS_TIMEOUT, { detail: 'bridge returned invalid visible-capture geometry' });
  }
  await assertTabForeground(job);
  const dataUrl = await capturePaced(job);
  const cleaned = await cropVisibleCaptureToContent({
    dataUrl,
    viewportHeightCss: metrics.viewportHeight,
    captureViewportWidthCss: metrics.viewportWidth,
    contentViewportWidthCss: metrics.contentViewportWidth ?? metrics.viewportWidth,
    contentViewportLeftCss: metrics.contentViewportLeft ?? 0,
  });

  const meta = buildMeta(job, {
    width: cleaned.width,
    height: cleaned.height,
    bytes: cleaned.bytes,
    scale: null,
    segments: 1,
    truncated: false,
    startedAt,
  });
  storeCapture(job.captureId, cleaned.dataUrl, meta);
  openPreview(job.captureId);
  broadcast({ type: MSG.JOB_DONE, jobId: job.id, ok: true, captureId: job.captureId });
}

// ----------------------------------------------------------------- full page

async function runFullPageCapture(job) {
  const startedAt = Date.now();
  let prepared = false;
  let restored = false;

  try {
    await injectBridge(job.tabId);
    const prep = await sendToTab(job.tabId, { type: MSG.PC_PREPARE });
    if (!prep?.ok) throw new CaptureError(ERR.COMMS_TIMEOUT, { detail: prep?.error });
    prepared = true;

    const metrics = prep.metrics;
    let pageHeight = metrics.pageHeight;
    const viewportWidth = metrics.viewportWidth;
    const contentViewportWidth = metrics.contentViewportWidth ?? viewportWidth;
    const contentViewportLeft = metrics.contentViewportLeft ?? 0;
    let viewportHeight = metrics.viewportHeight;
    job.segmentsEstimated = estimateSegmentCount(pageHeight, viewportHeight);

    /** @type {{dataUrl:string, yCss:number}[]} */
    const segments = [];
    let lastActualY = null;
    let truncated = false;
    let truncatedReason = null;

    while (true) {
      if (lastActualY !== null && lastActualY + viewportHeight >= pageHeight - 0.5) {
        break; // coverage complete
      }
      if (segments.length >= MAX_SEGMENTS) {
        truncated = true;
        truncatedReason = 'segment-cap';
        break;
      }
      const maxScroll = Math.max(0, pageHeight - viewportHeight);
      const requestY = lastActualY === null ? 0 : Math.min(lastActualY + viewportHeight, maxScroll);

      const scrolled = await sendToTab(job.tabId, { type: MSG.PC_SCROLL_TO, y: requestY });
      if (!scrolled?.ok) {
        // A closed or navigated-away tab reads differently from a slow page.
        throw new CaptureError(classifyCommsFailure(scrolled?.error), { detail: scrolled?.error });
      }

      // Segment sizes must stay consistent; a window resize mid-capture would
      // produce mismatched bitmaps that cannot be stitched correctly.
      if (
        Math.abs((scrolled.viewportHeight ?? viewportHeight) - viewportHeight) > 1 ||
        Math.abs((scrolled.viewportWidth ?? viewportWidth) - viewportWidth) > 1
      ) {
        throw new CaptureError(ERR.WINDOW_RESIZED, {
          detail: `viewport ${viewportWidth}x${viewportHeight} -> ${scrolled.viewportWidth}x${scrolled.viewportHeight}`,
        });
      }

      if (scrolled.pageHeight > pageHeight) {
        pageHeight = scrolled.pageHeight; // page grew while scrolling (CAP-012)
        job.segmentsEstimated = Math.max(job.segmentsEstimated, estimateSegmentCount(pageHeight, viewportHeight));
      }
      const actualY = scrolled.actualY ?? 0;

      if (lastActualY !== null && actualY <= lastActualY + 0.5) {
        // The page cannot scroll further than we already captured (custom scroll
        // container, clamped scrolling). Stop instead of capturing duplicates (D009).
        truncated = lastActualY + viewportHeight < pageHeight - 0.5;
        truncatedReason = truncated ? 'scroll-limited' : null;
        break;
      }

      await assertTabForeground(job);
      const dataUrl = await capturePaced(job);
      segments.push({ yCss: actualY, dataUrl });
      lastActualY = actualY;
      job.segmentsDone = segments.length;
      broadcast({
        type: MSG.JOB_PROGRESS,
        jobId: job.id,
        mode: job.mode,
        segmentsDone: job.segmentsDone,
        segmentsEstimated: job.segmentsEstimated,
      });
    }

    // All segments captured — restore the user's page BEFORE the heavy stitch,
    // so the tab is usable again even if stitching is slow (and before JOB_DONE).
    const restoreReply = await sendToTab(job.tabId, { type: MSG.PC_RESTORE });
    restored = true;
    if (!restoreReply?.ok) {
      console.warn('[PageCapture] state restore did not acknowledge:', restoreReply?.error);
    }

    // What the segments actually cover (bottom segments clamp; truncation cuts short).
    const coveredHeightCss = Math.min(pageHeight, lastActualY + viewportHeight);

    const stitched = await stitchSegments({
      segments,
      viewportHeightCss: viewportHeight,
      captureViewportWidthCss: viewportWidth,
      contentViewportWidthCss: contentViewportWidth,
      contentViewportLeftCss: contentViewportLeft,
      coveredHeightCss,
    });

    const meta = buildMeta(job, {
      width: stitched.width,
      height: stitched.height,
      bytes: stitched.bytes,
      scale: stitched.scale,
      segments: segments.length,
      truncated,
      truncatedReason,
      startedAt,
    });
    storeCapture(job.captureId, stitched.dataUrl, meta);
    openPreview(job.captureId);
    broadcast({ type: MSG.JOB_DONE, jobId: job.id, ok: true, captureId: job.captureId });
  } finally {
    if (prepared && !restored) {
      // Failure path: always attempt restore so the page is left usable (CAP-010/011).
      const restoreReply = await sendToTab(job.tabId, { type: MSG.PC_RESTORE });
      if (!restoreReply?.ok) {
        console.warn('[PageCapture] state restore (failure path) did not acknowledge:', restoreReply?.error);
      }
    }
  }
}

// ------------------------------------------------------------------ helpers

async function injectBridge(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['src/content/capture-bridge.js'],
    });
  } catch (err) {
    throw new CaptureError(ERR.INJECTION_FAILED, { detail: String(err?.message ?? err), cause: err });
  }
  const pong = await sendToTab(tabId, { type: MSG.PC_PING });
  if (!pong?.ok) {
    throw new CaptureError(ERR.INJECTION_FAILED, { detail: `bridge not responding: ${pong?.error}` });
  }
  return pong.metrics;
}

// --------------------------------------------------------------- Capture Area

async function runAreaCapture(job) {
  const startedAt = Date.now();
  if (!job.area?.selection || !job.area?.geometry) {
    throw new CaptureError(ERR.INTERNAL, { detail: 'Capture Area started without a completed selection' });
  }
  await assertTabForeground(job);
  const metrics = await injectBridge(job.tabId);
  if (!selectionGeometryMatches(job.area.geometry, metrics)) {
    throw new CaptureError(ERR.AREA_SELECTION_INVALIDATED, { detail: 'viewport, content gutter, or scroll position changed before capture' });
  }
  await assertTabForeground(job); // captureVisibleTab must still target the originating foreground tab
  const dataUrl = await capturePaced(job);
  const selected = await cropAreaCapture({ dataUrl, selection: job.area.selection, metrics });
  const meta = buildMeta(job, {
    width: selected.width,
    height: selected.height,
    bytes: selected.bytes,
    scale: null,
    segments: 1,
    truncated: false,
    startedAt,
  });
  storeCapture(job.captureId, selected.dataUrl, meta);
  openPreview(job.captureId);
  broadcast({ type: MSG.JOB_DONE, jobId: job.id, ok: true, captureId: job.captureId });
}

function sendToTab(tabId, message) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, error: `timeout after ${TAB_MESSAGE_TIMEOUT_MS}ms` }), TAB_MESSAGE_TIMEOUT_MS);
    chrome.tabs.sendMessage(tabId, message, (response) => {
      clearTimeout(timer);
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(response ?? { ok: false, error: 'no response (page navigated or bridge missing)' });
    });
  });
}

async function assertTabForeground(job) {
  let tab;
  try {
    tab = await chrome.tabs.get(job.tabId);
  } catch (err) {
    throw new CaptureError(ERR.PAGE_UNLOADED, { detail: 'tab disappeared', cause: err });
  }
  if (!tab.active) throw new CaptureError(ERR.TAB_NOT_ACTIVE, { detail: `tab ${job.tabId} not active` });
  job.windowId = tab.windowId;
}

/**
 * captureVisibleTab with quota pacing and retry (D008). Never call twice within
 * CAPTURE_MIN_INTERVAL_MS; on a quota error, back off and retry.
 */
async function capturePaced(job) {
  const since = Date.now() - job.lastCaptureAt;
  if (since < CAPTURE_MIN_INTERVAL_MS) await sleep(CAPTURE_MIN_INTERVAL_MS - since);

  for (let attempt = 0; ; attempt++) {
    try {
      const dataUrl = await chrome.tabs.captureVisibleTab(job.windowId, { format: 'png' });
      job.lastCaptureAt = Date.now();
      return dataUrl;
    } catch (err) {
      const message = String(err?.message ?? err);
      if (isCaptureQuotaError(err) && attempt < CAPTURE_QUOTA_RETRY_DELAYS_MS.length) {
        console.warn(`[PageCapture] capture quota hit (attempt ${attempt + 1}), backing off`);
        await sleep(CAPTURE_QUOTA_RETRY_DELAYS_MS[attempt]);
        continue;
      }
      if (isCapturePermissionError(err)) {
        // activeTab was not granted (e.g. capture started without a user invocation).
        throw new CaptureError(ERR.CAPTURE_PERMISSION, { detail: message, cause: err });
      }
      if (isCaptureAccessError(err)) {
        // Window occluded/minimized or tab switched since our check.
        throw new CaptureError(ERR.TAB_NOT_ACTIVE, { detail: message, cause: err });
      }
      throw new CaptureError(ERR.CAPTURE_FAILED, { detail: message, cause: err });
    }
  }
}

function buildMeta(job, { width, height, bytes, scale, segments, truncated, truncatedReason = null, startedAt }) {
  return {
    mode: job.mode,
    url: job.url,
    title: job.title,
    host: hostFromUrl(job.url),
    width,
    height,
    bytes,
    scale,
    segments,
    truncated,
    truncatedReason,
    capturedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
  };
}

function openPreview(captureId, extraQuery = {}) {
  const params = new URLSearchParams({ id: captureId });
  for (const [k, v] of Object.entries(extraQuery)) params.set(k, String(v));
  chrome.tabs
    .create({ url: `src/preview/preview.html?${params.toString()}` })
    .then((tab) => {
      if (tab?.id) {
        // Closing this tab releases the artifact (D020 cleanup contract).
        previewTabs.set(tab.id, captureId);
        while (previewTabs.size > 8) previewTabs.delete(previewTabs.keys().next().value);
      }
    })
    .catch((err) => console.error('[PageCapture] could not open preview tab:', err));
}
