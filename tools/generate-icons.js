#!/usr/bin/env node
// Generates the extension toolbar/store icons as PNGs using only Node built-ins
// (zlib for IDAT, hand-rolled CRC32 and chunk writing). No dependencies.
//
// Design (independent identity, deliberately simple so it reads at 16px):
// indigo rounded square, white camera body with viewfinder bump, indigo lens.
//
// Usage: node tools/generate-icons.js

import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// ---------- PNG writing ----------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

// ---------- Drawing (analytic shapes, supersampled) ----------

const S = 4; // supersampling factor per axis

function inRoundedRect(px, py, x0, y0, x1, y1, r) {
  if (px < x0 || px > x1 || py < y0 || py > y1) return false;
  const cx = Math.min(Math.max(px, x0 + r), x1 - r);
  const cy = Math.min(Math.max(py, y0 + r), y1 - r);
  return (px - cx) ** 2 + (py - cy) ** 2 <= r * r;
}

function inCircle(px, py, cx, cy, r) {
  return (px - cx) ** 2 + (py - cy) ** 2 <= r * r;
}

const BG = [0x4f, 0x46, 0xe5]; // indigo
const FG = [0xff, 0xff, 0xff]; // white
const LENS = [0x31, 0x2e, 0x81]; // deep indigo

/** Paint one output pixel via 16x supersampling. u,v in [0,1). */
function samplePixel(u, v) {
  let fgHits = 0;
  let bgHits = 0;
  let lensHits = 0;
  for (let sy = 0; sy < S; sy++) {
    for (let sx = 0; sx < S; sx++) {
      const x = u + (sx + 0.5) / S;
      const y = v + (sy + 0.5) / S;
      if (!inRoundedRect(x, y, 0.035, 0.035, 0.965, 0.965, 0.2)) continue;
      // camera viewfinder bump (top) + body, lens ring + hole
      const bump = inRoundedRect(x, y, 0.3, 0.24, 0.7, 0.36, 0.05);
      const body = inRoundedRect(x, y, 0.18, 0.34, 0.82, 0.76, 0.08);
      if (bump || body) {
        if (inCircle(x, y, 0.5, 0.55, 0.13)) {
          if (!inCircle(x, y, 0.5, 0.55, 0.06)) lensHits++; // ring
          else fgHits++; // inner white
        } else {
          fgHits++;
        }
        continue;
      }
      bgHits++;
    }
  }
  const total = S * S;
  if (fgHits + lensHits + bgHits === 0) return [0, 0, 0, 0]; // fully transparent corner
  // Composite: background first, then foreground shapes.
  const out = [0, 0, 0, 0];
  const mix = (w, color) => {
    for (let i = 0; i < 3; i++) out[i] += w * color[i];
    out[3] += w * 255;
  };
  const wFg = fgHits / total;
  const wLens = lensHits / total;
  const wBg = bgHits / total;
  // draw order: bg, then lens ring, then white
  const acc = [0, 0, 0];
  for (let i = 0; i < 3; i++) acc[i] = wBg * BG[i] + wLens * LENS[i] + wFg * FG[i];
  const alpha = Math.round(out[3] === 0 ? (wBg + wLens + wFg) * 255 : out[3]);
  return [Math.round(acc[0]), Math.round(acc[1]), Math.round(acc[2]), alpha];
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = samplePixel(x / size, y / size);
      const o = (y * size + x) * 4;
      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = a;
    }
  }
  return encodePng(size, size, rgba);
}

mkdirSync(join(ROOT, 'icons'), { recursive: true });
for (const size of [16, 32, 48, 128]) {
  const png = renderIcon(size);
  const file = join(ROOT, 'icons', `icon${size}.png`);
  writeFileSync(file, png);
  console.log(`wrote ${file} (${png.length} bytes)`);
}
