// Shared semantic Text-box layout. The optional measure callback lets preview
// and Canvas export use their native font metrics while Node tests use the same
// deterministic fallback contract.

export const DEFAULT_TEXT_BOX_WIDTH = 360;
export const DEFAULT_TEXT_BOX_HEIGHT = 120;
export const MIN_TEXT_BOX_WIDTH = 80;

export function wrapTextLines({ text, width, style }, measure = fallbackMeasure) {
  if (typeof text !== 'string' || !(width > 0) || !(style?.fontSize > 0)) throw new RangeError('text, width, and fontSize are required');
  const lines = [];
  for (const paragraph of text.split('\n')) {
    if (!paragraph) { lines.push(''); continue; }
    const words = paragraph.split(/(\s+)/).filter(Boolean);
    let line = '';
    for (const word of words) {
      const candidate = line + word;
      if (!line || measure(candidate, style) <= width) { line = candidate; continue; }
      lines.push(line.trimEnd());
      line = word.trimStart();
      while (line && measure(line, style) > width) {
        const count = fittingCharacterCount(line, width, style, measure);
        lines.push(line.slice(0, count));
        line = line.slice(count);
      }
    }
    lines.push(line.trimEnd());
  }
  return lines.length ? lines : [''];
}

export function textBoxLayout(annotation, measure = fallbackMeasure) {
  const lines = wrapTextLines(annotation, measure);
  return { lines, width: annotation.width, height: Math.max(annotation.style.fontSize, lines.length * annotation.style.fontSize * annotation.style.lineHeight) };
}

/**
 * Integer height floor for a Text box. The document creator enforces the
 * deterministic fallback layout; the live editor can additionally pass its
 * native Canvas measure. Taking the larger of the two keeps a committed box
 * from being re-grown by the creator after the editor has shown it.
 */
export function minimumTextBoxHeight(annotation, measure) {
  const fallback = textBoxLayout(annotation).height;
  const measured = measure ? textBoxLayout(annotation, measure).height : 0;
  return Math.ceil(Math.max(fallback, measured));
}

function fittingCharacterCount(text, width, style, measure) {
  let count = 1;
  while (count < text.length && measure(text.slice(0, count + 1), style) <= width) count++;
  return count;
}

function fallbackMeasure(text, style) {
  // A stable source-pixel approximation for geometry tests; browser preview and
  // export supply Canvas measureText instead.
  const familyFactor = style.fontFamily === 'Courier New' ? 0.6 : style.fontFamily === 'Georgia' ? 0.58 : 0.56;
  return [...text].length * style.fontSize * familyFactor;
}
