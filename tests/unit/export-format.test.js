// M-EXP1 Slice A: pure export-format policy + filename contracts (D054/D055).
// No DOM, no Chrome APIs, no canvas — direct module imports only.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  EXPORT_MIME,
  EXPORT_FORMATS,
  EXPORT_EXTENSION,
  JPEG_QUALITY_PRESETS,
  DEFAULT_JPEG_PRESET,
  jpegQualityForPreset,
  mimeForExportFormat,
  EXPORT_MENU_ACTIONS,
  jpegPresetForExportAction,
} from '../../src/shared/export-format.js';
import { buildPngFilename, buildJpegFilename } from '../../src/shared/naming.js';

// ------------------------------------------------------------------- MIME

test('export MIME constants are the exact browser encoding types', () => {
  assert.equal(EXPORT_MIME.PNG, 'image/png');
  assert.equal(EXPORT_MIME.JPEG, 'image/jpeg');
});

test('supported formats are PNG then JPEG', () => {
  assert.deepEqual([...EXPORT_FORMATS], ['png', 'jpeg']);
});

test('format extensions are png and jpg (never jpeg)', () => {
  assert.equal(EXPORT_EXTENSION.png, 'png');
  assert.equal(EXPORT_EXTENSION.jpeg, 'jpg');
});

test('mimeForExportFormat resolves known formats and fails safe otherwise', () => {
  assert.equal(mimeForExportFormat('png'), 'image/png');
  assert.equal(mimeForExportFormat('jpeg'), 'image/jpeg');
  for (const bad of [null, undefined, '', 'jpg', 'PNG', 'webp', 'image/jpeg', 0]) {
    assert.equal(mimeForExportFormat(bad), null, `must be null for ${String(bad)}`);
  }
});

// ---------------------------------------------------------------- presets

test('JPEG presets carry the exact owner-locked values', () => {
  assert.equal(JPEG_QUALITY_PRESETS.HIGH, 0.92);
  assert.equal(JPEG_QUALITY_PRESETS.MEDIUM, 0.8);
  assert.equal(JPEG_QUALITY_PRESETS.COMPACT, 0.6);
  assert.equal(DEFAULT_JPEG_PRESET, 'HIGH');
});

test('jpegQualityForPreset resolves all three presets exactly', () => {
  assert.equal(jpegQualityForPreset('HIGH'), 0.92);
  assert.equal(jpegQualityForPreset('MEDIUM'), 0.8);
  assert.equal(jpegQualityForPreset('COMPACT'), 0.6);
});

test('jpegQualityForPreset fails safe on unknown/malformed input (no silent fallback)', () => {
  for (const bad of [null, undefined, '', 'high', 'High', ' JPEG', 'ULTRA', 'png', 0.92, 0, 92, {}, []]) {
    assert.equal(jpegQualityForPreset(bad), null, `must be null for ${String(bad)}`);
  }
});

test('export policy objects are frozen against accidental mutation', () => {
  assert.ok(Object.isFrozen(EXPORT_MIME));
  assert.ok(Object.isFrozen(EXPORT_FORMATS));
  assert.ok(Object.isFrozen(EXPORT_EXTENSION));
  assert.ok(Object.isFrozen(JPEG_QUALITY_PRESETS));
  assert.ok(Object.isFrozen(EXPORT_MENU_ACTIONS));
  assert.throws(() => { JPEG_QUALITY_PRESETS.HIGH = 1; }, TypeError);
  assert.equal(jpegQualityForPreset('HIGH'), 0.92);
});

// --------------------------------------------------------------- filenames

const FIXED_DATE = new Date(2026, 7, 16, 14, 5, 33);

test('PNG filename behavior is unchanged (byte-for-byte contract)', () => {
  assert.equal(
    buildPngFilename({ host: 'example.com', date: FIXED_DATE }),
    'PageCapture-2026-08-16_14-05-33_example.com.png',
  );
  assert.equal(buildPngFilename({ date: new Date(2026, 0, 2, 3, 4, 5) }), 'PageCapture-2026-01-02_03-04-05.png');
});

test('JPEG filename shares the identical basename with only .jpg differing', () => {
  const png = buildPngFilename({ host: 'example.com', date: FIXED_DATE });
  const jpg = buildJpegFilename({ host: 'example.com', date: FIXED_DATE });
  assert.equal(jpg, 'PageCapture-2026-08-16_14-05-33_example.com.jpg');
  assert.equal(jpg.slice(0, -4), png.slice(0, -4));
});

test('host sanitization is identical between PNG and JPEG', () => {
  for (const host of ['Example.COM', 'bad host/name', '', null, undefined]) {
    const png = buildPngFilename({ host, date: FIXED_DATE });
    const jpg = buildJpegFilename({ host, date: FIXED_DATE });
    assert.equal(jpg.slice(0, -4), png.slice(0, -4), `basename must match for host ${String(host)}`);
  }
});

test('JPEG filenames never use .jpeg', () => {
  const jpg = buildJpegFilename({ host: 'example.com', date: FIXED_DATE });
  assert.match(jpg, /\.jpg$/);
  assert.doesNotMatch(jpg, /\.jpeg$/);
});

// ------------------------------------------------------- export actions

test('export menu actions resolve to exactly one locked preset (PNG has none)', () => {
  assert.equal(jpegPresetForExportAction(EXPORT_MENU_ACTIONS.JPEG_HIGH), 'HIGH');
  assert.equal(jpegPresetForExportAction(EXPORT_MENU_ACTIONS.JPEG_MEDIUM), 'MEDIUM');
  assert.equal(jpegPresetForExportAction(EXPORT_MENU_ACTIONS.JPEG_COMPACT), 'COMPACT');
  assert.equal(jpegPresetForExportAction(EXPORT_MENU_ACTIONS.PNG), null);
});

test('export menu action mapping never yields a numeric quality', () => {
  for (const action of Object.values(EXPORT_MENU_ACTIONS)) {
    const preset = jpegPresetForExportAction(action);
    assert.ok(preset === null || typeof preset === 'string', `no numeric quality for ${action}`);
  }
});

test('unknown export actions fail safe (never a preset)', () => {
  for (const bad of [null, undefined, '', 'export-jpeg-ultra', 'export-png ', 'HIGH', 'jpeg-high', 0]) {
    assert.equal(jpegPresetForExportAction(bad), null, `must be null for ${String(bad)}`);
  }
});
