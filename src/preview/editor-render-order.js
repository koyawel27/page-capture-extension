import { FOCUS_ZOOM_ANNOTATION_TYPE, PRIVACY_ANNOTATION_TYPES } from './editor-document.js';

// Privacy effects apply first, Focus Zoom composites privacy-safe magnified
// regions next, and regular annotations render above both. Each returned group
// preserves document insertion order, including overlaps within the group.
// Sampling for Focus Zoom is handled by editor-focus-sampler.js, which only
// ever sees base pixels plus privacy annotations — never another Focus Zoom.
export function partitionAnnotationsForRender(annotations = []) {
  return Object.freeze({
    privacy: Object.freeze(annotations.filter((annotation) => PRIVACY_ANNOTATION_TYPES.includes(annotation.type))),
    focusZoom: Object.freeze(annotations.filter((annotation) => annotation.type === FOCUS_ZOOM_ANNOTATION_TYPE)),
    content: Object.freeze(annotations.filter((annotation) => !PRIVACY_ANNOTATION_TYPES.includes(annotation.type) && annotation.type !== FOCUS_ZOOM_ANNOTATION_TYPE)),
  });
}
