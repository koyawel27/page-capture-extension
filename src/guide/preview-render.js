// Guide Preview screenshot pipeline (M-G5 Slice B — DOM-free).
//
// One narrow path turns a persisted step into privacy-safe flattened pixels:
// getSource → resolveStepRenderPlan (strict, non-repairing) → ImageBitmap →
// the existing flattenEditorDocument seam → PNG Blob → object URL. Failure
// identities stay bounded (missing-source, missing-document, invalid-document,
// render-failed); there is deliberately NO raw-source, thumbnail, partial, or
// stale-pixel fallback — unsafe steps fail visibly instead.
//
// Memory contract: bitmaps close and canvases zero in `finally`, so every
// outcome (ok / failed / aborted) releases heavy resources. Only the returned
// Blob/object URL survives, owned by the caller (the Preview view revokes it
// on dispose). Steps render SEQUENTIALLY via renderPreviewShotsSequentially —
// never Promise.all — so at most one full-size flatten is ever in flight.

import { resolveStepRenderPlan } from './guide-ui.js';

/**
 * Render one persisted step to a privacy-safe flattened PNG object URL.
 *
 * All heavy dependencies are injected so units drive fakes; the view passes
 * the production seam (store.getSource, parseEditorDocument,
 * createImageBitmap, flattenEditorDocument, canvasToBlob, URL.createObjectURL).
 * `isCurrent()` is the view's disposed/generation guard: a false return after
 * any await aborts without DOM effects (already-created resources are still
 * released by the `finally` below; a created URL can only exist on the ok
 * path, which the caller must revoke when stale).
 *
 * @returns {Promise<{status:'ok', blob:Blob, url:string} |
 *   {status:'failed', reason:string} | {status:'aborted'}>}
 */
export async function renderPreviewShot({
  stepId,
  step,
  getSource,
  parseDocument,
  createBitmap,
  flattenDocument,
  encodePng,
  createUrl,
  isCurrent = () => true,
} = {}) {
  let source = null;
  try {
    source = await getSource(stepId);
  } catch {
    return { status: 'failed', reason: 'render-failed' };
  }
  if (!isCurrent()) return { status: 'aborted' };
  // Strict and non-repairing: malformed docs become invalid-document, never a
  // guess. Missing pieces map to their bounded identities here.
  const plan = resolveStepRenderPlan({ sourceRecord: source, step, parseDocument });
  if (plan.kind === 'unavailable') return { status: 'failed', reason: plan.reason };
  let bitmap = null;
  let canvas = null;
  try {
    bitmap = await createBitmap(source.shot);
    if (!isCurrent()) return { status: 'aborted' };
    canvas = flattenDocument({ image: bitmap, document: plan.document });
    let blob = null;
    try {
      blob = await encodePng(canvas);
    } catch {
      return { status: 'failed', reason: 'render-failed' };
    }
    if (!blob) return { status: 'failed', reason: 'render-failed' };
    if (!isCurrent()) return { status: 'aborted' };
    return { status: 'ok', blob, url: createUrl(blob) };
  } catch {
    return { status: 'failed', reason: 'render-failed' };
  } finally {
    if (bitmap) {
      try {
        bitmap.close();
      } catch {
        /* already closed */
      }
    }
    if (canvas) {
      try {
        canvas.width = 0;
        canvas.height = 0;
      } catch {
        /* non-canvas fake or already released */
      }
    }
  }
}

/**
 * Render items strictly one at a time, collecting each outcome in order.
 * Sequential by construction (`await` inside the loop): at most one flatten
 * is ever in flight, so N full-page screenshots never multiply peak memory.
 */
export async function renderPreviewShotsSequentially(items, renderOne) {
  const results = [];
  for (const item of items) {
    results.push(await renderOne(item));
  }
  return results;
}
