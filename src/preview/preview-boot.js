// Preview editor boot-context parser (M-G4 Slice A).
//
// DOM-free and Node-testable: decides which of the two mutually exclusive
// editor modes a preview.html URL requests.
//
//   preview.html?id=<captureId>               → ephemeral capture editor
//   preview.html?guide=<guideId>&step=<stepId> → persisted saved-step editor
//
// Mixed (?id=…&guide=…&step=…), partial (?guide=… / ?step=…), malformed, or
// empty ids fail as INVALID_BOOT_CONTEXT — the caller shows a bounded
// unavailable state and never silently prefers one mode. Capture ids carry
// no shape contract (the claim path owns that), so any non-empty id passes
// through; guide/step ids must be valid UUIDs.

import { GUIDE_ERROR, GuideError } from '../guide/guide-domain.js';
import { isValidGuideId, isValidStepId } from '../guide/guide-nav.js';

function invalidBootContext(detail) {
  return new GuideError(GUIDE_ERROR.INVALID_BOOT_CONTEXT, `invalid editor boot context: ${detail}`);
}

/**
 * Parse a preview.html location search string into an explicit boot context.
 *
 * @param {string} search location.search (with or without the leading '?')
 * @returns {{kind:'capture', captureId:string} | {kind:'saved-step', guideId:string, stepId:string}}
 * @throws {GuideError} INVALID_INPUT with INVALID_BOOT_CONTEXT detail marker
 */
export function parsePreviewBootContext(search = '') {
  const params = new URLSearchParams(search);
  const captureId = params.get('id');
  const guideId = params.get('guide');
  const stepId = params.get('step');
  const hasCapture = typeof captureId === 'string' && captureId.length > 0;
  const hasGuide = typeof guideId === 'string' && guideId.length > 0;
  const hasStep = typeof stepId === 'string' && stepId.length > 0;

  if (hasCapture && (hasGuide || hasStep)) {
    throw invalidBootContext('capture id must not be combined with guide/step');
  }
  if (hasCapture) {
    return { kind: 'capture', captureId };
  }
  if (hasGuide || hasStep) {
    if (!hasGuide || !hasStep) {
      throw invalidBootContext('guide and step are required together');
    }
    if (!isValidGuideId(guideId)) {
      throw invalidBootContext('guide id is not a valid id');
    }
    if (!isValidStepId(stepId)) {
      throw invalidBootContext('step id is not a valid id');
    }
    return { kind: 'saved-step', guideId, stepId };
  }
  throw invalidBootContext('expected ?id=<captureId> or ?guide=<guideId>&step=<stepId>');
}
