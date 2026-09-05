// Guide Creator domain model (DECISIONS.md D040/D041).
//
// Pure, DOM-free record logic shared by the persistence layer and the future
// guide UI. Records are plain JSON-safe objects; identity uses
// crypto.randomUUID(), order is the guide's stepOrder array, and every
// persisted Guide/Step record carries a monotonically increasing revision used
// for compare-and-swap writes (stale writers must never overwrite newer state).
// Text fields are plain text only: outer whitespace is trimmed, internal
// spacing and newlines are preserved verbatim (an instruction's paragraph
// structure is never collapsed). Nothing here touches HTML.

/** Typed error shared by the guide domain and persistence layers. */
export class GuideError extends Error {
  constructor(code, message, { cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'GuideError';
    this.code = code;
  }
}

/** Stable error codes surfaced to UI and tests. */
export const GUIDE_ERROR = Object.freeze({
  INVALID_INPUT: 'INVALID_INPUT',
  INVALID_BOOT_CONTEXT: 'INVALID_BOOT_CONTEXT',
  GUIDE_TITLE_REQUIRED: 'GUIDE_TITLE_REQUIRED',
  TEXT_TOO_LONG: 'TEXT_TOO_LONG',
  INVALID_REVISION: 'INVALID_REVISION',
  INVALID_STEP_ORDER: 'INVALID_STEP_ORDER',
  REVISION_CONFLICT: 'REVISION_CONFLICT',
  GUIDE_NOT_FOUND: 'GUIDE_NOT_FOUND',
  STEP_NOT_FOUND: 'STEP_NOT_FOUND',
  INVALID_DOCUMENT: 'INVALID_DOCUMENT',
  DB_OPEN_FAILED: 'DB_OPEN_FAILED',
  DB_UPGRADE_FAILED: 'DB_UPGRADE_FAILED',
  DB_VERSION_NEWER: 'DB_VERSION_NEWER',
  DB_WRITE_FAILED: 'DB_WRITE_FAILED',
});

export const MAX_GUIDE_TITLE_LENGTH = 200;
export const MAX_DESCRIPTION_LENGTH = 10000;
export const MAX_STEP_TITLE_LENGTH = 200;
export const MAX_INSTRUCTION_LENGTH = 10000;

function nowMs() {
  return Date.now();
}

function newId() {
  if (typeof crypto === 'undefined' || typeof crypto.randomUUID !== 'function') {
    throw new GuideError(GUIDE_ERROR.INVALID_INPUT, 'crypto.randomUUID is unavailable in this context');
  }
  return crypto.randomUUID();
}

/**
 * Plain-text normalization: trim OUTER whitespace only; internal spacing and
 * line breaks are intentional content and are preserved verbatim.
 */
export function normalizePlainText(value, { maxLength, label = 'text', required = false } = {}) {
  if (value === null || value === undefined) {
    if (required) throw new GuideError(GUIDE_ERROR.INVALID_INPUT, `${label} is required`);
    return '';
  }
  if (typeof value !== 'string') throw new GuideError(GUIDE_ERROR.INVALID_INPUT, `${label} must be a string`);
  const normalized = value.trim();
  if (required && !normalized) throw new GuideError(GUIDE_ERROR.INVALID_INPUT, `${label} must not be empty`);
  if (maxLength != null && normalized.length > maxLength) {
    throw new GuideError(GUIDE_ERROR.TEXT_TOO_LONG, `${label} exceeds ${maxLength} characters`);
  }
  return normalized;
}

/** Guide titles are required, trimmed, and length-bounded. */
export function normalizeGuideTitle(value) {
  if (value === null || value === undefined) throw new GuideError(GUIDE_ERROR.GUIDE_TITLE_REQUIRED, 'guide title is required');
  if (typeof value !== 'string') throw new GuideError(GUIDE_ERROR.INVALID_INPUT, 'guide title must be a string');
  const title = value.trim();
  if (!title) throw new GuideError(GUIDE_ERROR.GUIDE_TITLE_REQUIRED, 'guide title is required');
  if (title.length > MAX_GUIDE_TITLE_LENGTH) {
    throw new GuideError(GUIDE_ERROR.TEXT_TOO_LONG, `guide title exceeds ${MAX_GUIDE_TITLE_LENGTH} characters`);
  }
  return title;
}

export function normalizeDescription(value) {
  return normalizePlainText(value, { maxLength: MAX_DESCRIPTION_LENGTH, label: 'guide description' });
}

export function normalizeStepTitle(value) {
  return normalizePlainText(value, { maxLength: MAX_STEP_TITLE_LENGTH, label: 'step title' });
}

export function normalizeInstruction(value) {
  return normalizePlainText(value, { maxLength: MAX_INSTRUCTION_LENGTH, label: 'step instruction' });
}

/** Revisions are positive integers used only for compare-and-swap writes. */
export function validateRevision(revision, label = 'revision') {
  if (!Number.isInteger(revision) || revision < 1) {
    throw new GuideError(GUIDE_ERROR.INVALID_REVISION, `${label} must be a positive integer`);
  }
  return revision;
}

/**
 * The guide's stepOrder is the single order authority: it must be an array of
 * unique step-id strings. Completeness against the step records is enforced by
 * the store at mutation time (same transaction), not here.
 */
export function validateStepOrderShape(stepOrder) {
  if (!Array.isArray(stepOrder) || stepOrder.some((id) => typeof id !== 'string' || !id)) {
    throw new GuideError(GUIDE_ERROR.INVALID_STEP_ORDER, 'stepOrder must be an array of step-id strings');
  }
  if (new Set(stepOrder).size !== stepOrder.length) {
    throw new GuideError(GUIDE_ERROR.INVALID_STEP_ORDER, 'stepOrder must not repeat a step id');
  }
  return Object.freeze([...stepOrder]);
}

/** A minimal structural check that a value looks like a persisted guide record. */
export function isGuideRecordLike(value) {
  return Boolean(
    value &&
      typeof value.id === 'string' && value.id &&
      typeof value.title === 'string' &&
      typeof value.description === 'string' &&
      Array.isArray(value.stepOrder) &&
      Number.isInteger(value.revision) && value.revision >= 1 &&
      Number.isFinite(value.createdAt) &&
      Number.isFinite(value.updatedAt),
  );
}

/** A minimal structural check that a value looks like a persisted step record. */
export function isStepRecordLike(value) {
  return Boolean(
    value &&
      typeof value.id === 'string' && value.id &&
      typeof value.guideId === 'string' && value.guideId &&
      value.doc && typeof value.doc === 'object' &&
      typeof value.title === 'string' &&
      typeof value.instruction === 'string' &&
      Number.isInteger(value.revision) && value.revision >= 1 &&
      Number.isFinite(value.createdAt) &&
      Number.isFinite(value.updatedAt),
  );
}

function assertPlainObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new GuideError(GUIDE_ERROR.INVALID_INPUT, `${label} is required`);
  }
}

/**
 * Create a Guide record. The store persists it verbatim; no URL, tab title,
 * host, or browsing metadata is accepted or stored (D041).
 */
export function createGuideRecord({ title, description = '', now = nowMs, id = newId } = {}) {
  const createdAt = now();
  return Object.freeze({
    id: id(),
    title: normalizeGuideTitle(title),
    description: normalizeDescription(description),
    stepOrder: [],
    revision: 1,
    createdAt,
    updatedAt: createdAt,
  });
}

/**
 * Create a Step record. `doc` must already be a validated editor document (the
 * persistence boundary owns strict validation; see editor-document-io.js).
 */
export function createStepRecord({ guideId, doc, title = '', instruction = '', now = nowMs, id = newId } = {}) {
  if (typeof guideId !== 'string' || !guideId) throw new GuideError(GUIDE_ERROR.INVALID_INPUT, 'guideId is required');
  assertPlainObject(doc, 'step document');
  const createdAt = now();
  return Object.freeze({
    id: id(),
    guideId,
    doc,
    title: normalizeStepTitle(title),
    instruction: normalizeInstruction(instruction),
    revision: 1,
    createdAt,
    updatedAt: createdAt,
  });
}

/**
 * Compare-and-swap guard shared by every store mutation: the caller's expected
 * revision must match the currently stored record's revision exactly.
 */
export function assertRevisionMatches(record, expectedRevision, label) {
  validateRevision(expectedRevision, `expected ${label} revision`);
  if (!record || record.revision !== expectedRevision) {
    throw new GuideError(
      GUIDE_ERROR.REVISION_CONFLICT,
      `${label} changed in another PageCapture tab (expected revision ${expectedRevision}, stored ${record?.revision ?? 'none'})`,
    );
  }
  return record;
}

/** Apply a patch to the owned fields of a CAS-verified record, bumping revision. */
export function withRevisionPatch(record, patch, now = nowMs) {
  return Object.freeze({
    ...record,
    ...patch,
    // Identity, creation time, and the revision counter itself are never patchable.
    id: record.id,
    createdAt: record.createdAt,
    revision: record.revision + 1,
    updatedAt: now(),
  });
}
