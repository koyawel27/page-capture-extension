// Unit tests for naming, page policy, and error taxonomy (node --test tests/unit/).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildPngFilename, sanitizeHost, hostFromUrl } from '../../src/shared/naming.js';
import { analyzePageUrl } from '../../src/shared/pages.js';
import { CaptureError, ERR, USER_MESSAGES, isCaptureQuotaError, isCaptureAccessError, isCapturePermissionError, classifyCommsFailure } from '../../src/shared/errors.js';

// ---------------------------------------------------------------- naming

test('sanitizeHost keeps safe characters and lowercases', () => {
  assert.equal(sanitizeHost('Example.COM'), 'example.com');
  assert.equal(sanitizeHost('sub.domain.co.uk'), 'sub.domain.co.uk');
});

test('sanitizeHost replaces unsafe characters', () => {
  assert.equal(sanitizeHost('bad host/name'), 'bad-host-name');
  assert.equal(sanitizeHost(''), 'page');
  assert.equal(sanitizeHost(null), 'page');
});

test('buildPngFilename produces stable, sortable names', () => {
  const name = buildPngFilename({ host: 'example.com', date: new Date(2026, 7, 16, 14, 5, 33) });
  assert.equal(name, 'PageCapture-2026-08-16_14-05-33_example.com.png');
  assert.equal(buildPngFilename({ date: new Date(2026, 0, 2, 3, 4, 5) }), 'PageCapture-2026-01-02_03-04-05.png');
});

test('hostFromUrl tolerates bad input', () => {
  assert.equal(hostFromUrl('https://a.example.com/x'), 'a.example.com');
  assert.equal(hostFromUrl('not a url'), '');
  assert.equal(hostFromUrl(undefined), '');
});

// ---------------------------------------------------------------- page policy

test('analyzePageUrl allows normal web pages', () => {
  assert.equal(analyzePageUrl('https://example.com/page').allowed, true);
  assert.equal(analyzePageUrl('http://localhost:3000/app').allowed, true);
});

test('analyzePageUrl flags file:// as allowed but needing file access', () => {
  const res = analyzePageUrl('file:///C:/tmp/page.html');
  assert.equal(res.allowed, true);
  assert.equal(res.needsFileAccess, true);
});

test('analyzePageUrl blocks browser-internal pages', () => {
  for (const url of [
    'chrome://settings',
    'edge://extensions',
    'about:blank',
    'devtools://devtools/bundled/inspector.html',
    'view-source:https://example.com',
    'chrome-extension://abcdef/popup.html',
  ]) {
    assert.deepEqual(analyzePageUrl(url), { allowed: false, reason: 'restricted' }, url);
  }
});

test('analyzePageUrl blocks extension stores', () => {
  assert.equal(analyzePageUrl('https://chromewebstore.google.com/detail/x').allowed, false);
  assert.equal(analyzePageUrl('https://chrome.google.com/webstore/category/extensions').allowed, false);
  assert.equal(analyzePageUrl('https://microsoftedge.microsoft.com/addons/detail/x').allowed, false);
});

test('analyzePageUrl blocks PDF viewer pages', () => {
  assert.equal(analyzePageUrl('https://example.com/doc.pdf').reason, 'pdf');
  assert.equal(analyzePageUrl('https://example.com/doc.pdf?v=1').reason, 'pdf');
});

test('analyzePageUrl blocks unknown/empty URLs', () => {
  assert.equal(analyzePageUrl(undefined).allowed, false);
  assert.equal(analyzePageUrl('').allowed, false);
});

// ---------------------------------------------------------------- errors

test('every error code has a user message', () => {
  for (const code of Object.values(ERR)) {
    assert.ok(typeof USER_MESSAGES[code] === 'string' && USER_MESSAGES[code].length > 0, code);
  }
});

test('CaptureError carries code, detail, and user message', () => {
  const err = new CaptureError(ERR.PAGE_TOO_LARGE, { detail: 'canvas area exceeds 268435456px' });
  assert.equal(err.code, ERR.PAGE_TOO_LARGE);
  assert.match(err.message, /PAGE_TOO_LARGE/);
  assert.equal(err.userMessage, USER_MESSAGES[ERR.PAGE_TOO_LARGE]);
});

test('CaptureError.is recognizes instances and cross-realm shapes', () => {
  const err = new CaptureError(ERR.INTERNAL);
  assert.equal(CaptureError.is(err), true);
  assert.equal(CaptureError.is(new Error('plain')), false);
  assert.equal(CaptureError.is({ name: 'CaptureError', code: 'X' }), true);
  assert.equal(CaptureError.is(null), false);
});

test('quota/access/permission classifiers match Chrome error strings', () => {
  assert.equal(isCaptureQuotaError(new Error('The maximum number of captureVisibleTab calls has been reached.')), true);
  assert.equal(isCaptureQuotaError(new Error('boom')), false);
  assert.equal(isCaptureAccessError(new Error('Cannot access contents of the page.')), true);
  assert.equal(isCaptureAccessError(new Error('permission denied')), false); // permission has its own classifier
  assert.equal(
    isCapturePermissionError(new Error("Either the '<all_urls>' or 'activeTab' permission is required.")),
    true,
  );
  assert.equal(isCapturePermissionError(new Error('boom')), false);
  assert.equal(isCaptureAccessError(new Error('The maximum number of captureVisibleTab calls has been reached.')), false);
});

test('comms failures classify closed/navigated tabs as PAGE_UNLOADED', () => {
  assert.equal(classifyCommsFailure('Receiving end does not exist.'), ERR.PAGE_UNLOADED);
  assert.equal(classifyCommsFailure('no response (page navigated or bridge missing)'), ERR.PAGE_UNLOADED);
  assert.equal(classifyCommsFailure('timeout after 10000ms'), ERR.COMMS_TIMEOUT);
  assert.equal(classifyCommsFailure(undefined), ERR.COMMS_TIMEOUT);
});
