// Chrome extension-level keyboard commands (Slice D).
//
// Thin adapter over the EXISTING capture lifecycle: this module owns only
// command-id -> MODE mapping, originating-tab resolution, and busy/pending
// preflight. All capture behavior (validation, reservation, injection,
// scroll/stitch, area completion, preview, badge) stays in capture-job.js
// and service-worker.js's shared start routing. Chrome/DOM independent so
// node --test can cover it without a fake Chrome.

import { MODE } from '../shared/messages.js';

export const CAPTURE_COMMANDS = {
  VISIBLE: 'capture-visible',
  FULLPAGE: 'capture-fullpage',
  AREA: 'capture-area',
};

// Explicit mapping only: no substring/prefix inference, no dynamic MODE
// derivation. Unknown/malformed input resolves to null (ignore safely).
export function mapCommandToMode(command) {
  if (command === CAPTURE_COMMANDS.VISIBLE) return MODE.VISIBLE;
  if (command === CAPTURE_COMMANDS.FULLPAGE) return MODE.FULLPAGE;
  if (command === CAPTURE_COMMANDS.AREA) return MODE.AREA;
  return null;
}

export function isValidCommandTabId(value) {
  return Number.isInteger(value) && value >= 0;
}

// Preferred tab policy: the originating callback tab wins when it carries a
// valid numeric id; otherwise fall back to the active tab of the current
// window. Never picks an arbitrary/background tab or Guide registry state.
// Returns the numeric tab id, or null when no usable tab exists.
export async function resolveCommandTabId(providedTab, queryTabs) {
  if (isValidCommandTabId(providedTab?.id)) return providedTab.id;
  try {
    const tabs = await queryTabs({ active: true, currentWindow: true });
    const first = Array.isArray(tabs) ? tabs[0] : null;
    if (isValidCommandTabId(first?.id)) return first.id;
  } catch {
    // Fall through to the safe failure below.
  }
  return null;
}

// Testable command dispatch. deps injects the live service-worker seams so
// unit tests avoid loading the side-effectful worker:
//   { getJobStatus, getPendingAreaSelection, queryTabs, startCaptureRequest }
// Returns { handled: true, mode, tabId } when a capture was started, or
// { handled: false, reason } when the command was safely ignored. Start
// failures propagate to the caller, which logs concisely without touching
// badge state. Preflight never replaces the job's synchronous reservation:
// a race that passes here still loses inside startCaptureJob.
export async function dispatchCaptureCommand(command, tab, deps) {
  const mode = mapCommandToMode(command);
  if (!mode) return { handled: false, reason: 'unknown-command' };

  const tabId = await resolveCommandTabId(tab, deps.queryTabs);
  if (tabId === null) return { handled: false, reason: 'no-tab' };

  if (deps.getJobStatus()?.busy) return { handled: false, reason: 'busy', mode, tabId };

  const pending = await deps.getPendingAreaSelection().catch(() => null);
  if (pending) return { handled: false, reason: 'area-active', mode, tabId };

  await deps.startCaptureRequest(mode, tabId);
  return { handled: true, mode, tabId };
}
