import { BLUR_ANNOTATION_TYPE, PIXELATE_ANNOTATION_TYPE, REDACT_ANNOTATION_TYPE } from './editor-document.js';

// Pure, local-raster privacy rendering shared by preview and flattened export.
// It never changes the supplied source pixels.
export function renderPrivacyPixels({ type, style, width, height, data }) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError('privacy raster dimensions must be positive integers');
  }
  if (!(data instanceof Uint8ClampedArray) || data.length !== width * height * 4) {
    throw new TypeError('privacy raster data must be an RGBA Uint8ClampedArray');
  }
  switch (type) {
    case BLUR_ANNOTATION_TYPE: return boxBlur(data, width, height, style.strength);
    case PIXELATE_ANNOTATION_TYPE: return pixelate(data, width, height, style.blockSize);
    case REDACT_ANNOTATION_TYPE: return redact(width, height, style.color);
    default: throw new RangeError(`unsupported privacy renderer type: ${type}`);
  }
}

function boxBlur(source, width, height, radius) {
  if (!Number.isInteger(radius) || radius < 1) throw new RangeError('blur strength must be a positive integer');
  const horizontal = new Uint8ClampedArray(source.length);
  const output = new Uint8ClampedArray(source.length);
  const span = radius * 2 + 1;
  for (let y = 0; y < height; y += 1) {
    for (let channel = 0; channel < 4; channel += 1) {
      let total = 0;
      for (let sample = -radius; sample <= radius; sample += 1) total += source[(y * width + Math.min(width - 1, Math.max(0, sample))) * 4 + channel];
      for (let x = 0; x < width; x += 1) {
        horizontal[(y * width + x) * 4 + channel] = Math.round(total / span);
        total -= source[(y * width + Math.max(0, x - radius)) * 4 + channel];
        total += source[(y * width + Math.min(width - 1, x + radius + 1)) * 4 + channel];
      }
    }
  }
  for (let x = 0; x < width; x += 1) {
    for (let channel = 0; channel < 4; channel += 1) {
      let total = 0;
      for (let sample = -radius; sample <= radius; sample += 1) total += horizontal[(Math.min(height - 1, Math.max(0, sample)) * width + x) * 4 + channel];
      for (let y = 0; y < height; y += 1) {
        output[(y * width + x) * 4 + channel] = Math.round(total / span);
        total -= horizontal[(Math.max(0, y - radius) * width + x) * 4 + channel];
        total += horizontal[(Math.min(height - 1, y + radius + 1) * width + x) * 4 + channel];
      }
    }
  }
  return output;
}

function pixelate(source, width, height, blockSize) {
  if (!Number.isInteger(blockSize) || blockSize < 1) throw new RangeError('pixelate block size must be a positive integer');
  const output = new Uint8ClampedArray(source.length);
  for (let top = 0; top < height; top += blockSize) {
    for (let left = 0; left < width; left += blockSize) {
      const right = Math.min(width, left + blockSize);
      const bottom = Math.min(height, top + blockSize);
      const totals = [0, 0, 0, 0];
      const count = (right - left) * (bottom - top);
      for (let y = top; y < bottom; y += 1) for (let x = left; x < right; x += 1) {
        const index = (y * width + x) * 4;
        for (let channel = 0; channel < 4; channel += 1) totals[channel] += source[index + channel];
      }
      for (let y = top; y < bottom; y += 1) for (let x = left; x < right; x += 1) {
        const index = (y * width + x) * 4;
        for (let channel = 0; channel < 4; channel += 1) output[index + channel] = Math.round(totals[channel] / count);
      }
    }
  }
  return output;
}

function redact(width, height, color) {
  const value = color === '#ffffff' ? 255 : 0;
  const output = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < output.length; index += 4) {
    output[index] = value;
    output[index + 1] = value;
    output[index + 2] = value;
    output[index + 3] = 255;
  }
  return output;
}
