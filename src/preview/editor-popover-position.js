// Viewport-space placement for the compact tool options popover. This is kept
// separate from editor geometry because it never changes source-image state.

function clamp(value, minimum, maximum) {
  return Math.min(Math.max(value, minimum), Math.max(minimum, maximum));
}

export function placeToolPopover({ triggerRect, popoverSize, viewportSize, margin = 8, gap = 6 }) {
  const width = Math.min(popoverSize.width, Math.max(0, viewportSize.width - margin * 2));
  const height = Math.min(popoverSize.height, Math.max(0, viewportSize.height - margin * 2));
  const maximumLeft = viewportSize.width - margin - width;
  const maximumTop = viewportSize.height - margin - height;
  const belowTop = triggerRect.bottom + gap;
  const aboveTop = triggerRect.top - gap - height;
  const belowFits = belowTop + height <= viewportSize.height - margin;
  const aboveFits = aboveTop >= margin;
  const placement = belowFits || !aboveFits ? 'below' : 'above';

  return {
    left: clamp(triggerRect.left, margin, maximumLeft),
    top: clamp(placement === 'below' ? belowTop : aboveTop, margin, maximumTop),
    placement,
  };
}
