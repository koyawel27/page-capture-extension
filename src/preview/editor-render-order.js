import { PRIVACY_ANNOTATION_TYPES } from './editor-document.js';

// Privacy effects always apply before regular annotations. Each returned group
// preserves document insertion order, including overlaps within the group.
export function partitionAnnotationsForRender(annotations = []) {
  return Object.freeze({
    privacy: Object.freeze(annotations.filter((annotation) => PRIVACY_ANNOTATION_TYPES.includes(annotation.type))),
    content: Object.freeze(annotations.filter((annotation) => !PRIVACY_ANNOTATION_TYPES.includes(annotation.type))),
  });
}
