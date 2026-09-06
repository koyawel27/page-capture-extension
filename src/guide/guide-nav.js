// Pure URL/view-state contract for the Guide Creator page (M-G2).
//
//   guide.html                  → My Guides
//   guide.html?guide=<uuid>     → Guide Workspace
//   guide.html?guide=<id>&step=<id> → Workspace with a selected step
//     (reserved for M-G3/M-G4; parsed now so the contract is stable)
//   guide.html?guide=<uuid>&view=preview[&step=<uuid>]
//     → Guide Preview (M-G5); the step id is return context only
//
// Anything that does not parse as a valid workspace location falls back to
// My Guides — the caller shows an availability notice when a well-formed id
// turns out to be missing from the store.

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidGuideId(value) {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

/**
 * Step ids share the UUID shape (guide-domain newId). Separate name so call
 * sites read correctly; single pattern, no duplicated logic.
 */
export function isValidStepId(value) {
  return isValidGuideId(value);
}

/**
 * Parse a location search string into a view location. Invalid or missing ids
 * resolve to the My Guides view; a malformed step id is dropped, never fatal.
 * Unknown view values never enter Preview.
 */
export function parseGuideLocation(search = '') {
  const params = new URLSearchParams(search);
  const guideId = params.get('guide');
  if (guideId && isValidGuideId(guideId)) {
    const stepId = params.get('step');
    const step = stepId && isValidStepId(stepId) ? stepId : null;
    if (params.get('view') === 'preview') {
      return Object.freeze({ view: 'preview', guideId, stepId: step });
    }
    return Object.freeze({
      view: 'workspace',
      guideId,
      stepId: step,
    });
  }
  return Object.freeze({ view: 'my-guides', guideId: null, stepId: null });
}

export function buildMyGuidesUrl() {
  // Root-absolute paths are REQUIRED here: pushState/replaceState resolve
  // relative paths against the current document URL, so a relative
  // 'src/guide/guide.html' opened from /src/guide/ would accumulate
  // /src/guide/src/guide/... on every navigation (owner-reported defect).
  // A leading slash pins the canonical extension-root path forever.
  return '/src/guide/guide.html';
}

export function buildWorkspaceUrl(guideId, stepId = null) {
  if (!isValidGuideId(guideId)) throw new TypeError('workspace URL requires a valid guide id');
  let url = `/src/guide/guide.html?guide=${encodeURIComponent(guideId)}`;
  if (stepId != null) {
    if (!isValidGuideId(stepId)) throw new TypeError('workspace URL step id must be a valid id');
    url += `&step=${encodeURIComponent(stepId)}`;
  }
  return url;
}

/**
 * Canonical Guide Preview route (M-G5 Slice A): the full persisted guide
 * rendered read-only in the guide shell. The optional step id is RETURN
 * CONTEXT only (which Workspace step to reselect) — Preview always shows
 * every ordered step. Validated ids only, root-absolute like the rest.
 */
export function buildPreviewUrl(guideId, stepId = null) {
  if (!isValidGuideId(guideId)) throw new TypeError('preview URL requires a valid guide id');
  let url = `/src/guide/guide.html?guide=${encodeURIComponent(guideId)}&view=preview`;
  if (stepId != null) {
    if (!isValidStepId(stepId)) throw new TypeError('preview URL step id must be a valid id');
    url += `&step=${encodeURIComponent(stepId)}`;
  }
  return url;
}

/**
 * Canonical saved-Step screenshot editor route (M-G4): reuses the existing
 * PageCapture editor booted from a persisted step. Validated ids only —
 * callers never hand-assemble the query string.
 */
export function buildStepEditorUrl(guideId, stepId) {
  if (!isValidGuideId(guideId)) throw new TypeError('step editor URL requires a valid guide id');
  if (!isValidStepId(stepId)) throw new TypeError('step editor URL requires a valid step id');
  return `/src/preview/preview.html?guide=${encodeURIComponent(guideId)}&step=${encodeURIComponent(stepId)}`;
}
