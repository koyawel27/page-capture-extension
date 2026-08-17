// Export boundary for editor documents. An unchanged document returns the
// original data URL byte-for-byte: no image decode, canvas allocation, or
// resampling is needed. Future command renderers plug in only after an edit.

import { isDocumentPristine } from './editor-document.js';

export function renderEditorExport({ document, originalDataUrl, renderEditedDocument }) {
  if (typeof originalDataUrl !== 'string' || !originalDataUrl.startsWith('data:image/')) {
    throw new TypeError('originalDataUrl must be an image data URL');
  }
  if (isDocumentPristine(document)) {
    return { dataUrl: originalDataUrl, rendered: false };
  }
  if (typeof renderEditedDocument !== 'function') {
    throw new Error('edited document rendering is not available');
  }
  return renderEditedDocument({ document, originalDataUrl });
}
