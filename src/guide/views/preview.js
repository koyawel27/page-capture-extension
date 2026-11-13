// Guide Preview view (M-G5 Slices A+B: route + read model + privacy-safe shots).
//
// READ-ONLY: the only store calls are listStepsByGuide and per-step getSource.
// No autosave coordinator, no writes, no Active Guide access, no tab creation —
// Preview lives in the existing guide.html shell, so boot, tab registration,
// and navigation serialization are the router's.
//
// Pixels come exclusively from the existing flattenEditorDocument seam
// (base → privacy → Focus Zoom → content) via preview-render.js: immutable
// source Blob + strictly parsed semantic document, rendered SEQUENTIALLY into
// PNG Blob object URLs. Unsafe steps fail as bounded blocks — never raw
// source, never thumbnails, never partial pixels.
//
// Dynamic text uses textContent exclusively (no HTML injection surface).

import { parseEditorDocument } from '../../preview/editor-document-io.js';
import { canvasToBlob, flattenEditorDocument } from '../../preview/editor-flatten.js';
import { buildWorkspaceUrl } from '../guide-nav.js';
import { brandMark, currentViewItem, setButtonContent, viewSwitch } from '../guide-chrome.js';
import {
  buildPreviewModel,
  createPrintRequest,
  derivePreviewSummary,
  previewPrintAvailability,
  previewShotFailureText,
  previewStepHeading,
} from '../guide-ui.js';
import { renderPreviewShot, renderPreviewShotsSequentially } from '../preview-render.js';

const EMPTY_GUIDE_TEXT = 'This guide has no steps to preview.';
const MISSING_STEP_TEXT = 'This saved step could not be loaded.';
const STEPS_LOAD_FAILED_TEXT = 'Steps could not be loaded. Your saved guide was not modified.';
const SHOT_FAILURE_LEAD_TEXT = 'This screenshot could not be rendered.';
const PREVIEW_LOADING_TEXT = 'Preparing guide…';
const PREVIEW_GAPS_TEXT = 'Some screenshots could not be rendered. They will appear as unavailable steps in the printed guide.';

function el(tag, props = {}, children = []) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') element.className = value;
    else if (key === 'text') element.textContent = value;
    else if (key === 'dataset') Object.assign(element.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') element.addEventListener(key.slice(2), value);
    else if (value !== undefined && value !== null) element.setAttribute(key, value);
  }
  for (const child of children) if (child) element.append(child);
  return element;
}

/**
 * Render the persisted guide as a read-only preview document.
 *
 * @param {object} args
 * @param {object} args.store guide store (listStepsByGuide + getSource only)
 * @param {HTMLElement} args.section the #view-preview section (cleared + filled)
 * @param {object} args.guide persisted guide record (router-supplied)
 * @param {(url: string) => Promise<boolean>} args.navigate router navigation
 *   (Back to Guide; Preview dispose is read-only and always allows leaving)
 * @param {string|null} [args.returnStepId] Workspace step selection restored
 *   by Back to Guide — RETURN CONTEXT only; Preview always shows every
 *   ordered step.
 * @returns {{focus(): void, dispose(): Promise<boolean>}} router handle
 */
export function renderPreview({ store, section, guide, navigate, returnStepId = null } = {}) {
  section.replaceChildren();

  let disposed = false;
  const shotUrls = new Set(); // flattened-Blobject URLs this render owns; revoked on dispose.
  const guideId = guide.id;
  // Screen-only action bar (print hiding belongs to Slice D): the explicit
  // return uses navigate() so Preview dispose runs its URL-revoking cleanup;
  // browser Back stays supported independently via popstate.
  // Workbench direction: Edit and Preview are two views of one guide. The
  // "Edit" switch item IS the existing Back-to-workspace button (same
  // navigate() path, same returned step selection); "Preview" is the current
  // view marker. Print stays the one brass action in the shared chrome bar.
  const backButton = el('button', {
    class: 'btn view-switch-item',
    type: 'button',
    title: 'Back to Guide',
    'aria-label': 'Edit (Back to Guide)',
    onclick: () => {
      void navigate(buildWorkspaceUrl(guideId, returnStepId));
    },
  });
  setButtonContent(backButton, 'pencil', 'Edit');
  const printButton = el('button', {
    class: 'btn btn-primary',
    type: 'button',
    disabled: true,
    'aria-label': 'Print this guide (available when the preview is ready)',
    onclick: () => {
      printRequest();
    },
  });
  setButtonContent(printButton, 'printer', 'Print');
  const actionBar = el('div', { class: 'preview-actions chrome-bar' }, [
    el('div', { class: 'chrome-start' }, [brandMark()]),
    el('div', { class: 'chrome-center' }, [viewSwitch([backButton, currentViewItem('Preview', 'eye')])]),
    el('div', { class: 'chrome-end' }, [printButton]),
  ]);
  // Screen-only readiness status (Slice D print CSS hides it): loading text
  // while shots render, honest gaps warning when settled with failures.
  const statusLine = el('p', { class: 'preview-status', role: 'status', text: PREVIEW_LOADING_TEXT });
  // Availability snapshot owned by writeSettled; the print seam re-checks it
  // at click time, so a stale enabled button can never print early.
  let printAvailable = false;
  const printRequest = createPrintRequest({
    isAvailable: () => printAvailable && !disposed,
    invoke: () => window.print(),
  });
  const doc = el('article', { class: 'preview-doc' });
  const titleHeading = el('h1', { class: 'preview-title', tabindex: '-1' });
  section.append(actionBar, statusLine, doc);
  section.dataset.previewState = 'loading';
  section.dataset.previewHasGaps = 'false';

  load();

  async function load() {
    let records = [];
    try {
      records = await store.listStepsByGuide(guide.id);
    } catch {
      if (disposed) return;
      titleHeading.textContent = guide.title;
      doc.replaceChildren(
        el('p', { class: 'preview-eyebrow', text: 'Preview' }),
        titleHeading,
        el('p', { class: 'preview-error', role: 'alert', text: STEPS_LOAD_FAILED_TEXT }),
      );
      writeSettled();
      return;
    }
    if (disposed) return;
    renderModel(buildPreviewModel({ guide, stepRecords: records }), records);
  }

  function renderModel(model, records) {
    titleHeading.textContent = model.title;
    const jobs = [];
    const byId = new Map((records ?? []).map((record) => [record?.id, record]));
    const stepBlocks = model.steps.map((step) => renderStep(step, jobs, byId));
    doc.replaceChildren(
      el('p', { class: 'preview-eyebrow', text: 'Preview' }),
      titleHeading,
      ...(model.description ? [el('p', { class: 'preview-description', text: model.description })] : []),
      ...(model.empty ? [el('p', { class: 'preview-empty', text: EMPTY_GUIDE_TEXT })] : []),
      ...stepBlocks,
    );
    // Missing records and document-less records settle synchronously with
    // their blocks; shot jobs settle as the sequential pipeline finishes.
    renderCounts.total = model.steps.length;
    renderCounts.settled = model.steps.filter((step) => step.missing || step.missingDocument).length;
    renderCounts.failed = renderCounts.settled;
    renderCounts.empty = model.empty;
    writeSettled();
    void renderShots(jobs);
  }

  function renderStep(step, jobs, byId) {
    if (step.missing) {
      return el('section', { class: 'preview-step is-missing', 'aria-label': `Step ${step.number} unavailable` }, [
        el('h2', { class: 'preview-step-heading', text: `Step ${step.number}` }),
        el('p', { class: 'preview-missing-text', text: MISSING_STEP_TEXT }),
      ]);
    }
    const heading = previewStepHeading(step.number, step.title);
    const parts = [el('h2', { class: 'preview-step-heading', text: heading })];
    if (step.instruction) parts.push(el('p', { class: 'preview-step-instruction', text: step.instruction }));
    if (step.missingDocument) {
      // No edit data: text shell stands, no source read is attempted.
      parts.push(shotFailureBlock('missing-document'));
    } else {
      // Structural slot until the sequential pipeline replaces it (Slice B);
      // the data-step-id lets later slices address the step without re-query.
      const slot = el('div', {
        class: 'preview-shot-slot',
        role: 'img',
        'aria-label': `Step ${step.number} screenshot placeholder`,
        ...(step.stepId ? { dataset: { stepId: step.stepId } } : {}),
      });
      parts.push(slot);
      jobs.push({ number: step.number, stepId: step.stepId, slot, step: byId.get(step.stepId) ?? null });
    }
    return el('section', { class: 'preview-step', 'aria-label': heading }, [...parts]);
  }

  function shotFailureBlock(reason) {
    return el('div', { class: 'preview-shot-failure', role: 'alert' }, [
      el('p', { class: 'preview-shot-failure-lead', text: SHOT_FAILURE_LEAD_TEXT }),
      el('p', { class: 'preview-shot-failure-reason', text: previewShotFailureText(reason) }),
    ]);
  }

  // Render counts owned here so every settle path refreshes the Print button,
  // the status line, and the section datasets from one derivation.
  const renderCounts = { total: 0, settled: 0, failed: 0, empty: true };

  function writeSettled() {
    const summary = derivePreviewSummary(renderCounts);
    const availability = previewPrintAvailability({ state: summary.state, empty: renderCounts.empty });
    printAvailable = availability.enabled;
    printButton.disabled = !availability.enabled;
    section.dataset.previewState = summary.state;
    section.dataset.previewHasGaps = String(summary.hasFailures);
    if (summary.state !== 'settled') {
      statusLine.hidden = false;
      if (statusLine.textContent !== PREVIEW_LOADING_TEXT) statusLine.textContent = PREVIEW_LOADING_TEXT;
    } else if (renderCounts.empty) {
      // Empty guide: the empty block speaks; Print stays disabled.
      statusLine.hidden = true;
    } else if (summary.hasFailures) {
      statusLine.hidden = false;
      statusLine.textContent = PREVIEW_GAPS_TEXT;
    } else {
      statusLine.hidden = true;
    }
  }

  async function renderShots(jobs) {
    await renderPreviewShotsSequentially(jobs, async (job) => {
      if (disposed) return { status: 'aborted' };
      const outcome = await renderPreviewShot({
        stepId: job.stepId,
        step: job.step,
        getSource: (id) => store.getSource(id),
        parseDocument: parseEditorDocument,
        createBitmap: (shot) => createImageBitmap(shot),
        flattenDocument: (args) => flattenEditorDocument(args),
        encodePng: (canvas) => canvasToBlob(canvas),
        createUrl: (blob) => URL.createObjectURL(blob),
        isCurrent: () => !disposed,
      });
      if (disposed || outcome.status === 'aborted') {
        // Late or stale: a created URL must never leak, and disposed DOM is
        // never touched.
        if (outcome.status === 'ok') URL.revokeObjectURL(outcome.url);
        return outcome;
      }
      if (outcome.status === 'ok') {
        shotUrls.add(outcome.url);
        const img = el('img', {
          class: 'preview-shot',
          src: outcome.url,
          alt: `Screenshot for Step ${job.number}`,
        });
        job.slot.replaceWith(img);
        try {
          await img.decode();
        } catch {
          if (!disposed) {
            img.replaceWith(shotFailureBlock('render-failed'));
            renderCounts.failed += 1;
          }
          shotUrls.delete(outcome.url);
          URL.revokeObjectURL(outcome.url);
          renderCounts.settled += 1;
          writeSettled();
          return outcome;
        }
        if (disposed) {
          img.remove();
          shotUrls.delete(outcome.url);
          URL.revokeObjectURL(outcome.url);
          return outcome;
        }
      } else {
        job.slot.replaceWith(shotFailureBlock(outcome.reason));
        renderCounts.failed += 1;
      }
      renderCounts.settled += 1;
      writeSettled();
      return outcome;
    });
  }

  function revokeShotUrls() {
    for (const url of shotUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        /* already revoked */
      }
    }
    shotUrls.clear();
  }

  return {
    /** Router calls this after unhiding (focus is a no-op in display:none). */
    focus() {
      titleHeading.focus({ preventScroll: true });
    },
    /** Read-only view: revoke flattened-image URLs, stop late work, leave. */
    async dispose() {
      disposed = true;
      revokeShotUrls();
      return true;
    },
  };
}
