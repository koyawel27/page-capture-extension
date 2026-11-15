// Guide Workspace view (M-G2 + M-G3 Slices A–D): header (Back, editable
// title, autosave status, disabled Preview, Delete guide), description field,
// real persisted Steps with per-step text editing, pointer + keyboard
// reorder, and step deletion.

import { createAutosaveCoordinator } from '../autosave.js';
import { buildMyGuidesUrl, buildPreviewUrl, buildStepEditorUrl, buildWorkspaceUrl } from '../guide-nav.js';
import { backToGuidesButton, brandMark, currentViewItem, icon, setButtonContent, viewSwitch } from '../guide-chrome.js';
import { flattenEditorDocument } from '../../preview/editor-flatten.js';
import { parseEditorDocument } from '../../preview/editor-document-io.js';
import {
  autosaveStatusView,
  captureNextStepDecision,
  createAutosaveStatusPresenter,
  createGuideAutosaveChannel,
  createRecordAutosaveChannel,
  createStepAutosaveWriter,
  dragSiblingShift,
  dropOrderForHandleDrag,
  insertionIndexForPointer,
  isPreviewAvailable,
  isStorageFullError,
  moveStepByDelta,
  pointerReorderExceeded,
  reconcileGuideSteps,
  resolveDeleteSelection,
  resolveInitialStepId,
  resolveStepRenderPlan,
  STEP_STORAGE_FULL_TEXT,
  stepAutosaveKey,
  stepDisplayTitle,
  stepNumberCue,
  workspaceDisposeOrder,
} from '../guide-ui.js';

const CONFLICT_TEXT = 'This guide changed in another Tall tab. Reload to continue.';
const STEP_CONFLICT_TEXT = 'This step changed in another Tall tab.';
const STEP_SAVE_FAILED_TEXT = 'Step changes could not be saved.';
const REORDER_FAILED_TEXT = 'Step order could not be saved.';
const DELETE_FAILED_TEXT = 'This step could not be deleted.';
const SAVED_FLASH_MS = 1600;
const DRAG_THRESHOLD_PX = 4;

function el(tag, props = {}, children = []) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') element.className = value;
    else if (key === 'text') element.textContent = value;
    else if (key === 'dataset') Object.assign(element.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') element.addEventListener(key.slice(2), value);
    else if (value !== undefined && value !== null) element.setAttribute(key, value);
  }
  for (const child of children) if (child) element.append(child);
  return element;
}

export function renderWorkspace({ store, section, topbarActions, navigate, replaceLocation, guide, initialStepId = null }) {
  section.replaceChildren();
  topbarActions.replaceChildren();

  const guideId = guide.id;
  let knownGuideRevision = guide.revision;
  let deleted = false;

  // ---- Header controls ----------------------------------------------------

  // Back-arrow "Guides" button (hybrid finish): the visible text is short,
  // the accessible name and tooltip stay "Back to My Guides"; same
  // navigate() path as before.
  const backButton = backToGuidesButton(() => navigate(buildMyGuidesUrl()));
  // The two document titles wrap instead of truncating, so they are
  // single-paragraph textareas (field-sizing: content) rather than one-line
  // inputs: same ids, aria-labels, maxlength, input events and autosave.
  // Line breaks never enter a title (Enter is swallowed; pasted breaks
  // become spaces). Registered before the autosave listeners so the value
  // they read is already clean.
  function singleParagraph(field) {
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') event.preventDefault();
    });
    field.addEventListener('input', () => {
      if (!/[\r\n]/.test(field.value)) return;
      const caret = field.selectionStart;
      field.value = field.value.replace(/[\r\n]+/g, ' ');
      try { field.setSelectionRange(caret, caret); } catch { /* not selectable */ }
    });
    return field;
  }
  const titleInput = singleParagraph(el('textarea', {
    id: 'workspace-guide-title',
    maxlength: '200',
    autocomplete: 'off',
    rows: '1',
    placeholder: 'Guide title',
    'aria-label': 'Guide title',
  }));
  titleInput.value = guide.title;
  const descriptionInput = el('textarea', {
    id: 'workspace-guide-description',
    maxlength: '10000',
    'aria-label': 'Guide description',
    rows: '1',
    placeholder: 'What is this guide for? (optional)',
  });
  descriptionInput.value = guide.description;

  // ---- Document-title focus modality (M-BRAND1 A5.1P3 §1 follow-up) --------
  // Text inputs match :focus-visible even on pointer focus, so CSS alone
  // cannot give the Guide-title / Step-title fields a quiet underline while
  // pointer-editing AND a visible ring for keyboard focus. The existing
  // document pointerdown/keydown handlers record the latest interaction; each
  // focus of these two fields stamps data-focus-mode from it (pointerdown on
  // an already-focused field switches it to pointer). Presentation only: no
  // effect on editing, values, autosave, or Tab order. Programmatic focus with
  // no prior interaction defaults to keyboard so the ring stays visible.
  let titleFocusModality = 'keyboard';
  function bindTitleFocusMode(input) {
    input.addEventListener('focus', () => { input.dataset.focusMode = titleFocusModality; });
    input.addEventListener('blur', () => { delete input.dataset.focusMode; });
  }
  bindTitleFocusMode(titleInput);
  bindTitleFocusMode(descriptionInput);

  const autosaveStatus = el('p', { class: 'autosave-status', role: 'status', hidden: true });
  const previewButton = el('button', {
    class: 'btn view-switch-item',
    type: 'button',
    text: 'Preview',
    disabled: true,
    'aria-label': 'Preview becomes available once the guide has steps',
    title: 'Preview becomes available once the guide has steps',
  });
  previewButton.prepend(icon('eye', { size: 14 }));
  previewButton.addEventListener('click', () => {
    // Navigation only: the router's navigate() awaits this view's dispose(),
    // whose flush-first contract persists pending text or refuses (leaving
    // the Workspace intact) on conflict/failure. Never write here.
    const returnStepId = selectedStepId && stepsById.has(selectedStepId) ? selectedStepId : null;
    void navigate(buildPreviewUrl(guideId, returnStepId));
  });
  const deleteButton = el('button', { class: 'btn btn-danger', type: 'button', text: 'Delete guide' });

  const conflictBanner = el('div', { class: 'conflict-banner', role: 'alert', hidden: true });
  function showConflictBanner() {
    conflictBanner.replaceChildren(
      el('p', { class: '', text: CONFLICT_TEXT, style: 'margin:0;' }),
      el('p', { class: 'muted', text: 'Unsaved edits on this page are replaced by the saved version when you reload.', style: 'margin:0;' }),
      el('button', { class: 'btn', type: 'button', text: 'Reload', onclick: () => reloadFromStore() }),
    );
    conflictBanner.hidden = false;
  }

  async function reloadFromStore() {
    const fresh = await store.getGuide(guideId);
    if (!fresh) {
      showDeletedElsewhere();
      return;
    }
    titleInput.value = fresh.title;
    descriptionInput.value = fresh.description;
    guide.stepOrder = Array.isArray(fresh.stepOrder) ? [...fresh.stepOrder] : [];
    knownGuideRevision = fresh.revision;
    knownText = { title: fresh.title, description: fresh.description };
    // Full state reload: re-read steps so order/text match storage, then
    // rebind the editor to the stored draft (the banner warned that unsaved
    // edits are replaced). Selection survives when the step still exists.
    let records = [];
    try {
      records = await store.listStepsByGuide(guideId);
    } catch { /* keep the previously loaded steps on read failure */ }
    if (records.length) {
      stepsById.clear();
      knownStepRevisions.clear();
      for (const record of records) {
        stepsById.set(record.id, record);
        if (Number.isInteger(record.revision)) knownStepRevisions.set(record.id, record.revision);
      }
    }
    conflictBanner.hidden = true;
    coordinator.retry('guide');
    if (selectedStepId) coordinator.retry(stepAutosaveKey(selectedStepId));
    renderStatus('clean');
    renderStepsFromState();
    if (selectedStepId && stepsById.has(selectedStepId)) await renderMain(selectedStepId);
    else if (selectedStepId) await renderMain(selectedStepId);
  }

  function showDeletedElsewhere() {
    deleted = true;
    conflictBanner.replaceChildren(
      el('p', { text: 'This guide was deleted in another Tall tab.', style: 'margin:0;' }),
      el('button', {
        class: 'btn',
        type: 'button',
        text: 'Back to My Guides',
        onclick: () => navigate(buildMyGuidesUrl(), { replace: true }),
      }),
    );
    conflictBanner.hidden = false;
    titleInput.disabled = true;
    descriptionInput.disabled = true;
    deleteButton.disabled = true;
    setStepInputsDisabled(true);
  }

  // ---- Autosave (Correction 2 send-time channels + Slice D step keys) ------
  //
  // ONE coordinator, TWO independent channels: 'guide' (title/description,
  // guide revision) and 'step:<id>' (selected step title/instruction, that
  // step's own revision). Revisions never cross records.

  let knownText = { title: guide.title, description: guide.description };
  const knownStepRevisions = new Map();
  const guideChannel = createGuideAutosaveChannel({
    rename: (text, expectedRevision) => store.renameGuide(guideId, text, expectedRevision),
    getLatestText: () => ({
      title: titleInput.value,
      description: descriptionInput.value,
    }),
    getRevision: () => knownGuideRevision,
    onCommitted: (record) => {
      knownGuideRevision = record.revision;
      knownText = { title: record.title, description: record.description };
    },
  });
  const stepWriter = createStepAutosaveWriter({
    // Identity (Correction 2): the submission snapshot carries the step id
    // the text was typed for, and the revision is read live at the send
    // boundary from THAT step's own known revision. Never the live global
    // editor — reading it here once saved Step 1's title into Step 3.
    updateStepText: (stepId, text, expectedRevision) => store.updateStepText(stepId, text, expectedRevision),
    getRevision: (stepId) => knownStepRevisions.get(stepId),
    onCommitted: (record) => {
      knownStepRevisions.set(record.id, record.revision);
      stepsById.set(record.id, record);
      syncStepChrome(record.id);
    },
  });
  const coordinator = createAutosaveCoordinator({
    write: (key, submission) => {
      if (key === 'guide') return guideChannel.write(key, submission);
      if (typeof key === 'string' && key.startsWith('step:')) {
        return stepWriter.write(key, submission);
      }
      return Promise.reject(new Error(`unknown autosave key ${key}`));
    },
    onStatus: (event) => {
      if (deleted) return;
      if (event.key === 'guide') {
        if (event.status === 'conflict') {
          renderStatus('conflict');
          showConflictBanner();
          return;
        }
        renderStatus(event.status);
        return;
      }
      renderStepStatus(event.status, event.error ?? null);
    },
  });

  // Presentation policy: real coordinator events in, visible pill out (same
  // dwell semantics as the guide pill — no synthetic states).
  const statusPresenter = createAutosaveStatusPresenter({ flashMs: SAVED_FLASH_MS });
  function renderStatus(status) {
    const view = statusPresenter.handle(status);
    autosaveStatus.textContent = view.text;
    autosaveStatus.className = `autosave-status${view.kind === 'hidden' ? '' : ` kind-${view.kind}`}`;
    autosaveStatus.hidden = view.kind === 'hidden';
    autosaveStatus.dataset.kind = view.kind;
  }

  const stepStatusPresenter = createAutosaveStatusPresenter({ flashMs: SAVED_FLASH_MS });
  function renderStepStatus(status, error = null) {
    if (!activeStepEdit) return;
    const box = activeStepEdit.statusBox;
    const view = stepStatusPresenter.handle(status);
    activeStepEdit.statusEl.textContent = view.text;
    activeStepEdit.statusEl.className = `autosave-status step-autosave-status${view.kind === 'hidden' ? '' : ` kind-${view.kind}`}`;
    activeStepEdit.statusEl.hidden = view.kind === 'hidden';
    if (status === 'conflict') {
      box.replaceChildren(
        el('p', { text: STEP_CONFLICT_TEXT, style: 'margin:0;' }),
        el('button', { class: 'btn', type: 'button', text: 'Reload step', onclick: () => reloadSelectedStep() }),
      );
      box.hidden = false;
    } else if (status === 'failed') {
      // Quota exhaustion gets the storage-full message; every other failure
      // keeps the bounded generic text. Either way the draft stays visible.
      box.replaceChildren(
        el('p', { text: isStorageFullError(error) ? STEP_STORAGE_FULL_TEXT : STEP_SAVE_FAILED_TEXT, style: 'margin:0;' }),
        el('button', { class: 'btn', type: 'button', text: 'Retry', onclick: () => retryStepSave() }),
      );
      box.hidden = false;
    } else {
      box.hidden = true;
    }
  }

  function retryStepSave() {
    if (!activeStepEdit || deleted) return;
    coordinator.retry(stepAutosaveKey(activeStepEdit.stepId));
    // Retry is explicit: re-submit the still-visible draft at send time.
    coordinator.submit(stepAutosaveKey(activeStepEdit.stepId), { value: snapshotStepText(activeStepEdit) });
    activeStepEdit.titleInput.focus();
  }

  async function reloadSelectedStep() {
    if (!activeStepEdit) return;
    const stepId = activeStepEdit.stepId;
    let fresh = null;
    try {
      const records = await store.listStepsByGuide(guideId);
      fresh = records.find((record) => record.id === stepId) ?? null;
    } catch { /* fall through to the bounded error below */ }
    if (!fresh) {
      renderStepStatus('failed');
      if (activeStepEdit) {
        activeStepEdit.statusBox.replaceChildren(el('p', { text: 'This step no longer exists in storage.', style: 'margin:0;' }));
        activeStepEdit.statusBox.hidden = false;
      }
      return;
    }
    stepsById.set(stepId, fresh);
    if (Number.isInteger(fresh.revision)) knownStepRevisions.set(stepId, fresh.revision);
    coordinator.retry(stepAutosaveKey(stepId)); // clears the blocked state; no pending write exists
    bindStepEditor(stepId, fresh);
    syncStepChrome(stepId);
    renderStepStatus('clean');
  }

  function onFieldInput() {
    if (deleted) return;
    coordinator.submit('guide', { value: null, expectedRevision: knownGuideRevision });
  }
  titleInput.addEventListener('input', onFieldInput);
  descriptionInput.addEventListener('input', onFieldInput);

  // ---- Real steps (M-G3 Slice A + Slice D management) -----------------------
  //
  // guide.stepOrder is the sole ordering authority (reconciled, never
  // repaired). The raw immutable source is NEVER displayed: the main panel
  // renders source + strictly parsed document through the shared
  // privacy-safe flatten path, or a bounded placeholder.

  const stepsById = new Map();
  let stepEntries = [];
  let selectedStepId = null;
  let switchingStep = false;
  const thumbnailUrls = new Map(); // stepId -> object URL (revoked on refresh/dispose)
  let mainGeneration = 0; // inflight full renders are discarded on selection change
  // The selected step's live editor binding. Draft text lives in these inputs;
  // persistence always reads them at send time (never a stale payload).
  let activeStepEdit = null;

  const stepsNotice = el('p', { class: 'notice', hidden: true });
  const stepsOrderError = el('p', { class: 'steps-error', role: 'alert', hidden: true });
  const stepsHost = el('div', { class: 'stack', role: 'list' });
  // Belt-and-braces: no native HTML5 drag may ever start inside the step
  // list (thumbnails are also draggable=false + CSS). Reorder is Pointer
  // Events only.
  stepsHost.addEventListener('dragstart', (event) => event.preventDefault());
  const mainRenderHost = el('div', { class: 'step-main-host' });
  const stepLiveRegion = el('p', { class: 'visually-hidden', role: 'status', 'aria-live': 'polite' });

  function announceStep(message) {
    stepLiveRegion.textContent = '';
    stepLiveRegion.textContent = message;
  }

  // ---- Selected-step actions menu (Correction 2) ---------------------------
  // A restrained ⋮ menu holding the only step actions: Move up, Move down,
  // Delete step. One menu open at most; Escape closes with focus back on the
  // opener; outside pointerdown closes without stealing focus.
  let openStepMenu = null; // { wrap, button, menu } while open
  function openStepMenuFor(wrap, button, menu) {
    closeStepMenu(false);
    openStepMenu = { wrap, button, menu };
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    const first = [...menu.querySelectorAll('.step-menu-item')].find((item) => !item.disabled);
    if (first) first.focus();
  }
  function closeStepMenu(returnFocus) {
    if (!openStepMenu) return;
    const { button, menu } = openStepMenu;
    openStepMenu = null;
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (returnFocus) button.focus();
  }

  function trackThumbnailUrl(stepId, blob) {
    const url = URL.createObjectURL(blob);
    thumbnailUrls.set(stepId, url);
    return url;
  }

  function revokeThumbnailUrl(stepId) {
    const url = thumbnailUrls.get(stepId);
    if (url) {
      URL.revokeObjectURL(url);
      thumbnailUrls.delete(stepId);
    }
  }

  function revokeThumbnailUrls() {
    for (const url of thumbnailUrls.values()) URL.revokeObjectURL(url);
    thumbnailUrls.clear();
  }

  function releaseMainRender() {
    mainGeneration += 1; // inflight renders discard themselves
    closeStepMenu(false);
    activeStepEdit = null;
    // A5.1P3 §6: the host height pin is transient swap stability only — it
    // must never survive teardown or leak into the next selection.
    mainRenderHost.style.minHeight = '';
    mainRenderHost.classList.remove('is-step-enter');
    mainRenderHost.replaceChildren();
  }

  function stepUnavailableRow(number, message) {
    return el('div', { role: 'listitem' }, [
      el('div', { class: 'card step-row is-unavailable' }, [
        el('span', { class: 'step-thumb is-empty', 'aria-hidden': 'true' }),
        el('span', { class: 'step-meta' }, [
          el('span', { class: 'step-num', text: `Step ${number}` }),
          el('span', { class: 'step-row-title muted', text: message }),
        ]),
      ]),
    ]);
  }

  function isLoadableStep(step) {
    // Local structural check for row eligibility; the strict document
    // validation happens at render time (failures show the placeholder).
    return Boolean(step && typeof step.id === 'string' && step.doc && typeof step.doc === 'object');
  }

  /** Reorder is offered only when every ordered entry is a loadable step:
   * the store requires a complete permutation of stored ids, so missing or
   * malformed entries lock reordering rather than risk a partial order. */
  function canReorderSteps() {
    return stepEntries.length > 1 && stepEntries.every((entry) => entry.kind === 'step' && isLoadableStep(entry.step));
  }

  function renderSidebar() {
    stepsHost.replaceChildren();
    const reorderable = canReorderSteps();
    let number = 0;
    for (const entry of stepEntries) {
      number += 1;
      if (entry.kind === 'missing') {
        stepsHost.append(stepUnavailableRow(number, 'Saved step data is missing.'));
        continue;
      }
      if (!isLoadableStep(entry.step)) {
        stepsHost.append(stepUnavailableRow(number, 'This step could not be loaded.'));
        continue;
      }
      const stepId = entry.step.id;
      // Keep-like split (final reorder UX correction): the row container
      // holds TWO sibling buttons — never nested. The select card owns
      // selection (thumbnail, number, title, blank: click selects, pointer
      // movement never arms reorder). The dedicated Move handle owns reorder
      // (press + move past ~4px). Keyboard reorder stays in the ⋮ menu.
      const selectButton = el('button', {
        class: `step-row${stepId === selectedStepId ? ' is-selected' : ''}`,
        type: 'button',
        'aria-current': stepId === selectedStepId ? 'true' : null,
        dataset: { stepId },
        title: `Select Step ${number}`,
        onclick: () => {
          selectStep(stepId);
        },
      }, [
        thumbnailUrls.has(stepId)
          ? el('img', { class: 'step-thumb', src: thumbnailUrls.get(stepId), alt: '', draggable: 'false' })
          : el('span', { class: 'step-thumb is-empty', 'aria-hidden': 'true' }),
        el('span', { class: 'step-meta' }, [
          // Rail shows the bare digit; the hidden "Step " keeps the row's text
          // (and its accessible name) "Step N".
          el('span', { class: 'step-num' }, [el('span', { class: 'visually-hidden', text: 'Step ' }), String(number)]),
          el('span', { class: 'step-row-title', text: stepDisplayTitle(entry.step) }),
        ]),
      ]);
      const rowChildren = [selectButton];
      if (reorderable) {
        const handle = el('button', {
          class: 'step-move-handle',
          type: 'button',
          title: `Move Step ${number} (drag to reorder)`,
          'aria-label': `Move Step ${number}`,
          dataset: { stepId },
          onclick: () => {
            // The trailing click of a completed/abandoned drag must not ALSO
            // move selection — the gesture already decided that.
            if (suppressHandleClick) { suppressHandleClick = false; return; }
            selectStep(stepId);
          },
        }, [
          el('span', { class: 'step-drag-grip', 'aria-hidden': 'true' }),
        ]);
        handle.addEventListener('pointerdown', (event) => beginStepDrag(event, stepId, handle));
        rowChildren.unshift(handle);
      }
      const wrap = el('div', { role: 'listitem', class: 'step-row-wrap', dataset: { stepId } }, rowChildren);
      stepsHost.append(wrap);
    }
    if (!stepEntries.length) {
      stepsHost.append(el('p', { class: 'muted', text: 'No steps yet. Use “Capture Next Step” to capture a page into this guide.' }));
    }
  }

  /**
   * Render the card shown inside the screenshot slot when the saved pixels
   * cannot be produced. The text shell above it stays live: title/instruction
   * are independent stored data and remain editable (Slice E §15 — a render
   * failure never takes the draft with it). Never a raw source fallback.
   */
  function showShotUnavailable(slot, reason) {
    const messages = {
      'missing-source': 'The saved screenshot for this step is missing.',
      'missing-document': 'This step has no saved edit data.',
      'invalid-document': "This screenshot's edit data could not be loaded.",
      'render-failed': 'This screenshot could not be rendered.',
    };
    slot.classList.remove('is-loading');
    slot.replaceChildren(
      el('div', { class: 'card empty-state render-unavailable', role: 'alert' }, [
        el('strong', { text: 'This screenshot could not be rendered.' }),
        el('span', { class: 'muted', text: messages[reason] ?? messages['render-failed'] }),
      ]),
    );
  }

  function stepNumberFor(stepId) {
    const index = stepEntries.findIndex((entry) => entry.kind === 'step' && entry.step?.id === stepId);
    return index === -1 ? '?' : index + 1;
  }

  /** Keep already-rendered chrome (row title, main head, move states) in sync
   * with a step record without rebuilding inputs or the canvas — used on
   * autosave commit and live typing. */
  function syncStepChrome(stepId) {
    const step = stepsById.get(stepId);
    const display = step ? stepDisplayTitle(step) : 'Untitled step';
    const number = stepNumberFor(stepId);
    const row = stepsHost.querySelector(`.step-row-wrap[data-step-id="${CSS.escape(stepId)}"] .step-row-title`);
    if (row) row.textContent = activeStepEdit && activeStepEdit.stepId === stepId && activeStepEdit.titleInput.value.trim() ? activeStepEdit.titleInput.value.trim() : display;
    // Main heading owns the bare number cue only (M-BRAND1 A5.1I-R1 §6);
    // the editable title input below owns the text. Re-derive the number —
    // reorder may have moved it. Row titles still follow typed text.
    const head = mainRenderHost.querySelector('.step-main-title');
    if (head && activeStepEdit && activeStepEdit.stepId === stepId) {
      head.textContent = stepNumberCue(number);
    }
    refreshStepOf();
    refreshMoveStates();
  }

  /** "of M" beside the bare "Step N" cue (the h2 text stays exactly the cue). */
  function refreshStepOf() {
    const of = mainRenderHost.querySelector('.step-of');
    if (of) of.textContent = `of ${stepEntries.length}`;
    stepsCount.textContent = String(stepEntries.length);
  }

  function refreshMoveStates() {
    if (!activeStepEdit) return;
    const { stepId, moveUp, moveDown } = activeStepEdit;
    const index = guide.stepOrder.indexOf(stepId);
    const reorderable = canReorderSteps();
    moveUp.disabled = !reorderable || index <= 0;
    moveDown.disabled = !reorderable || index === -1 || index >= guide.stepOrder.length - 1;
  }

  function setStepInputsDisabled(disabled) {
    if (!activeStepEdit) return;
    activeStepEdit.titleInput.disabled = disabled;
    activeStepEdit.instructionInput.disabled = disabled;
    activeStepEdit.moveUp.disabled = disabled || activeStepEdit.moveUp.disabled;
    activeStepEdit.moveDown.disabled = disabled || activeStepEdit.moveDown.disabled;
    activeStepEdit.deleteButton.disabled = disabled;
    activeStepEdit.menuButton.disabled = disabled;
    activeStepEdit.editShotButton.disabled = disabled;
  }

  /** (Re)bind the selected step's editor inputs to a record. Rebuilds the
   * field values from storage; live typing never triggers this. */
  function bindStepEditor(stepId, step) {
    if (!activeStepEdit || activeStepEdit.stepId !== stepId) return;
    activeStepEdit.titleInput.value = typeof step.title === 'string' ? step.title : '';
    activeStepEdit.instructionInput.value = typeof step.instruction === 'string' ? step.instruction : '';
  }

  /** Snapshot the draft for the step being edited: the submission payload
   * carries its own step id so the debounced write can never be attributed
   * to whatever step is selected when it fires. */
  function snapshotStepText(edit) {
    return {
      stepId: edit.stepId,
      title: edit.titleInput.value,
      instruction: edit.instructionInput.value,
    };
  }

  function onStepFieldInput() {
    if (deleted || !activeStepEdit) return;
    syncStepChrome(activeStepEdit.stepId);
    coordinator.submit(stepAutosaveKey(activeStepEdit.stepId), { value: snapshotStepText(activeStepEdit) });
  }

  /**
   * Viewport top of the Step-switch anchor. Measured on the untransformed
   * .workspace-main surface, not the host: the host's restrained enter
   * animation (translateY ≤ 6px) is included in getBoundingClientRect, so a
   * switch starting mid-animation used to feed that transient offset into the
   * bounded compensation and nudge the scroll/rail a few pixels. The host's
   * offset inside the surface is constant, so the shift math is unchanged.
   */
  function sheetScrolls() {
    return getComputedStyle(sheet).overflowY === 'auto';
  }

  function switchAnchorViewportTop() {
    return (mainRenderHost.parentElement ?? mainRenderHost).getBoundingClientRect().top;
  }

  /**
   * Settle a selected-Step swap (M-BRAND1 A5.1P3 §6/§7 — presentation and
   * scroll-stability ONLY; no persistence, ordering, or render-output
   * effect). Releases both transient height pins, performs one bounded
   * anchor compensation so small layout drift cannot nudge the viewport,
   * then re-arms the restrained enter motion. Callers invoke this ONLY for
   * the current generation — stale generations return early and must never
   * touch scroll or animation state. Bottom-of-document physics is honest:
   * when much-shorter content makes the old scrollY unreachable, the
   * browser clamp stands (we never auto-scroll to top or fix heights).
   */
  function settleStepSwitch(shotSlot, anchorViewportTop) {
    shotSlot.style.minHeight = '';
    mainRenderHost.style.minHeight = '';
    const shift = Math.round(switchAnchorViewportTop() - anchorViewportTop);
    if (shift !== 0) {
      // Desktop: the sheet is its own scroll container (the rail never moves
      // because the page itself does not scroll). Narrow: the document scrolls.
      if (sheetScrolls()) {
        const maxY = Math.max(0, sheet.scrollHeight - sheet.clientHeight);
        const y = Math.min(Math.max(0, sheet.scrollTop + shift), maxY);
        if (y !== Math.round(sheet.scrollTop)) sheet.scrollTop = y;
      } else {
        const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        const y = Math.min(Math.max(0, window.scrollY + shift), maxY);
        if (y !== Math.round(window.scrollY)) window.scrollTo(0, y);
      }
    }
    mainRenderHost.classList.remove('is-step-enter');
    void mainRenderHost.offsetWidth; // restart so rapid switches replay the latest only
    mainRenderHost.classList.add('is-step-enter');
  }

  async function renderMain(stepId) {
    const generation = ++mainGeneration;
    closeStepMenu(false);
    // ---- Step-switch stability anchor (M-BRAND1 A5.1P3 §5/§6) ---------------
    // Measured BEFORE the synchronous swap while the outgoing Step is still
    // laid out: the host's viewport offset (stable visual anchor) and its
    // full rendered height (transient pin so text-field deltas + slot box
    // differences cannot collapse or grow the document during the async
    // screenshot gap). First paint has no outgoing content: no pin.
    const switchAnchorTop = switchAnchorViewportTop();
    const prevHostH = mainRenderHost.firstElementChild
      ? Math.round(mainRenderHost.getBoundingClientRect().height)
      : 0;
    // ---- Stable selected-step shell (Slice E §3–§5) -------------------------
    // ROOT CAUSE of the selection shake (§2): the old path replaced the whole
    // main panel with a tiny "Rendering…" stub, then — after IndexedDB +
    // decode + flatten — rebuilt head/fields/canvas. Collapse, then expand.
    // Now ONE synchronous swap installs the complete shell (head, both text
    // fields, status, and a loading screenshot slot that reserves the previous
    // canvas height). Only the slot content arrives async; title/instruction/
    // menu DOM is never torn down by the screenshot load. Scroll position is
    // preserved because the panel height barely moves.
    const prevCanvas = mainRenderHost.querySelector('.step-main-render');
    const reserveH = prevCanvas ? Math.round(prevCanvas.getBoundingClientRect().height) : 0;
    // Same-step re-render (e.g. conflict reload) must not drop a visible
    // draft: the pending coordinator submission already snapshots it, so
    // carry the visible values into the rebuilt inputs.
    const carried = activeStepEdit && activeStepEdit.stepId === stepId
      ? snapshotStepText(activeStepEdit)
      : null;
    activeStepEdit = null;
    // Fresh read (Correction 2): text fields bind to the CURRENT stored
    // record, not a copy captured before an async render. ID-keyed — a
    // reorder mid-render changes only the derived number.
    const stored = stepsById.get(stepId);
    const number = stepNumberFor(stepId);
    const storedTitle = typeof stored?.title === 'string' ? stored.title : '';
    const storedInstruction = typeof stored?.instruction === 'string' ? stored.instruction : '';
    const titleInputEl = singleParagraph(el('textarea', {
      class: 'step-title-input',
      id: 'workspace-step-title',
      maxlength: '200',
      autocomplete: 'off',
      rows: '1',
      placeholder: 'Add a Step title',
      'aria-label': 'Step title',
    }));
    titleInputEl.value = carried ? carried.title : storedTitle;
    const instructionInputEl = el('textarea', {
      class: 'step-instruction-input',
      id: 'workspace-step-instruction',
      maxlength: '10000',
      rows: '1',
      placeholder: 'Add an instruction…',
      'aria-label': 'Instruction (optional)',
    });
    instructionInputEl.value = carried ? carried.instruction : storedInstruction;
    const statusEl = el('p', { class: 'autosave-status step-autosave-status', role: 'status', hidden: true });
    const statusBox = el('div', { class: 'step-status-box', role: 'alert', hidden: true });
    const moveUp = el('button', { class: 'btn step-menu-item', type: 'button', role: 'menuitem', text: 'Move up', onclick: () => { closeStepMenu(false); moveSelectedStep(-1); } });
    const moveDown = el('button', { class: 'btn step-menu-item', type: 'button', role: 'menuitem', text: 'Move down', onclick: () => { closeStepMenu(false); moveSelectedStep(1); } });
    const deleteStepButton = el('button', { class: 'btn btn-danger step-menu-item step-menu-delete', type: 'button', role: 'menuitem', text: 'Delete step', onclick: () => { closeStepMenu(false); confirmDeleteStep(); } });
    const editScreenshotButton = el('button', { class: 'btn step-menu-item', type: 'button', role: 'menuitem', text: 'Edit Screenshot', onclick: () => { closeStepMenu(false); void openStepScreenshotEditor(); } });
    const menu = el('div', { class: 'step-menu', role: 'menu', 'aria-label': 'Step actions', hidden: true }, [
      editScreenshotButton,
      el('span', { class: 'step-menu-separator', 'aria-hidden': 'true' }),
      moveUp,
      moveDown,
      el('span', { class: 'step-menu-separator', 'aria-hidden': 'true' }),
      deleteStepButton,
    ]);
    const menuButton = el('button', {
      class: 'btn step-menu-button',
      type: 'button',
      'aria-label': 'Step actions',
      'aria-haspopup': 'menu',
      'aria-expanded': 'false',
    });
    menuButton.append(icon('more'));
    menuButton.addEventListener('click', () => {
      if (openStepMenu) closeStepMenu(false);
      else openStepMenuFor(menuWrap, menuButton, menu);
    });
    const menuWrap = el('div', { class: 'step-menu-wrap' }, [menuButton, menu]);
    // Workbench direction: Edit Screenshot is promoted to a visible secondary
    // button on the step; the menu item above stays (same handler) so the
    // keyboard menu path and existing hooks keep working.
    const editShotButton = el('button', {
      class: 'btn step-edit-shot',
      type: 'button',
      onclick: () => { void openStepScreenshotEditor(); },
    });
    setButtonContent(editShotButton, 'pencil', 'Edit Screenshot');
    const headRow = el('div', { class: 'step-main-head' }, [
      el('div', { class: 'step-meta-line' }, [
        el('h2', { class: 'step-main-title', text: stepNumberCue(number) }),
        el('span', { class: 'step-of', text: `of ${stepEntries.length}` }),
      ]),
      el('div', { class: 'step-head-actions' }, [editShotButton, menuWrap]),
    ]);
    // The screenshot slot: a bounded loading state with the previous canvas
    // height reserved (min-height only — tall/short captures size naturally
    // once decoded; no fixed heights). Never the previous step's pixels: the
    // old canvas is gone at swap time, so nothing misleading can display.
    const shotSlot = el('div', { class: 'step-shot-slot is-loading' }, [
      el('span', { class: 'step-shot-loading muted', text: 'Loading screenshot…' }),
    ]);
    if (reserveH > 0) shotSlot.style.minHeight = `${reserveH}px`;
    mainRenderHost.replaceChildren(
      headRow,
      el('div', { class: 'field step-title-field' }, [
        // Document reading (M-BRAND1 A5.1P1 §2): the visible "Step title"
        // label is removed from normal presentation — the large title face
        // IS the visual label. The label node stays (visually-hidden) so
        // the programmatic association survives; the input also carries
        // its aria-label. Same node, same behavior, no contenteditable.
        el('label', { class: 'field-label visually-hidden', for: 'workspace-step-title', text: 'Step title (optional)' }),
        titleInputEl,
      ]),
      el('div', { class: 'field step-instruction-field' }, [
        // Same treatment for the instruction (A5.1P1 §5): placeholder
        // carries the visual cue; hidden label + aria-label name it.
        el('label', { class: 'field-label visually-hidden', for: 'workspace-step-instruction', text: 'Instruction (optional)' }),
        instructionInputEl,
      ]),
      statusEl,
      statusBox,
      shotSlot,
    );
    // Pin the outgoing shell height through the async screenshot gap (§6A):
    // min-height only, so longer incoming text can still grow naturally and
    // no permanent same-height constraint is created. Released at settle.
    if (prevHostH > 0) mainRenderHost.style.minHeight = `${prevHostH}px`;
    activeStepEdit = {
      stepId,
      titleInput: titleInputEl,
      instructionInput: instructionInputEl,
      statusEl,
      statusBox,
      moveUp,
      moveDown,
      deleteButton: deleteStepButton,
      editShotButton,
      menuButton,
      menu,
      menuWrap,
      actions: headRow,
    };
    bindTitleFocusMode(titleInputEl);
    bindTitleFocusMode(instructionInputEl);
    titleInputEl.addEventListener('input', onStepFieldInput);
    instructionInputEl.addEventListener('input', onStepFieldInput);
    if (deleted) setStepInputsDisabled(true);
    refreshMoveStates();
    // ---- Async screenshot: swap into the slot only when ready --------------
    let bitmap = null;
    try {
      const source = await store.getSource(stepId);
      const live = stepsById.get(stepId);
      const plan = resolveStepRenderPlan({ sourceRecord: source, step: live, parseDocument: parseEditorDocument });
      if (plan.kind === 'unavailable') {
        if (generation === mainGeneration && activeStepEdit?.stepId === stepId) {
          showShotUnavailable(shotSlot, plan.reason);
          settleStepSwitch(shotSlot, switchAnchorTop);
        }
        return;
      }
      bitmap = await createImageBitmap(source.shot);
      const canvas = flattenEditorDocument({ image: bitmap, document: plan.document });
      try { bitmap.close(); } catch { /* already closed */ }
      bitmap = null;
      if (generation !== mainGeneration || activeStepEdit?.stepId !== stepId) {
        canvas.width = canvas.height = 0; // stale selection: discard quietly
        return;
      }
      canvas.className = 'step-main-render';
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', `Step ${stepNumberFor(stepId)} screenshot`);
      shotSlot.classList.remove('is-loading');
      shotSlot.replaceChildren(canvas);
      settleStepSwitch(shotSlot, switchAnchorTop);
    } catch (error) {
      if (generation === mainGeneration && activeStepEdit?.stepId === stepId) {
        showShotUnavailable(shotSlot, 'render-failed');
        settleStepSwitch(shotSlot, switchAnchorTop);
      }
    } finally {
      if (bitmap) { try { bitmap.close(); } catch { /* already closed */ } }
    }
  }

  /**
   * Step switching with flush-first (locked Slice D rule): the current
   * step's pending text is flushed before leaving it. On failure or
   * conflict the switch is REFUSED — selection, URL, inputs, and draft all
   * stay exactly where they were.
   */
  async function selectStep(stepId, { canonicalize = true } = {}) {
    if (selectedStepId === stepId && mainRenderHost.querySelector('.step-main-render')) return;
    if (switchingStep) return;
    if (selectedStepId && selectedStepId !== stepId && !deleted) {
      switchingStep = true;
      try {
        const outcomes = await coordinator.flush(stepAutosaveKey(selectedStepId));
        const blocked = outcomes.find((outcome) => outcome.conflict || !outcome.ok);
        if (blocked) {
          const blockedState = coordinator.state(stepAutosaveKey(selectedStepId));
          renderStepStatus(blockedState.status, blockedState.error);
          return; // stay on the current step with the draft visible
        }
      } finally {
        switchingStep = false;
      }
    }
    selectedStepId = stepId;
    for (const row of stepsHost.querySelectorAll('.step-row')) {
      const selected = row.dataset.stepId === stepId;
      row.classList.toggle('is-selected', selected);
      if (selected) row.setAttribute('aria-current', 'true');
      else row.removeAttribute('aria-current');
    }
    if (canonicalize) replaceLocation(buildWorkspaceUrl(guideId, stepId));
    await renderMain(stepId);
  }

  /**
   * Edit Screenshot entry (M-G4 Slice C): flush-first, then open the
   * canonical saved-Step editor in a new tab. The flush guarantees the editor
   * loads the freshest persisted Step revision. A blocked/failed flush aborts
   * the open — the draft stays visible with the existing bounded status.
   * Active Guide, tab ids, and Guide records are never touched here.
   */
  async function openStepScreenshotEditor() {
    const stepId = selectedStepId;
    if (!stepId || deleted || !store) return;
    try {
      const outcomes = await coordinator.flush(stepAutosaveKey(stepId));
      const blocked = outcomes.find((outcome) => outcome.conflict || !outcome.ok);
      if (blocked) {
        const blockedState = coordinator.state(stepAutosaveKey(stepId));
        renderStepStatus(blockedState.status, blockedState.error);
        return;
      }
    } catch (error) {
      renderStepStatus('failed', error);
      return;
    }
    const url = chrome.runtime.getURL(buildStepEditorUrl(guideId, stepId).replace(/^\//, ''));
    await chrome.tabs.create({ url });
  }

  /** Preview eligibility follows the persisted order authority (M-G5 Slice C):
   * any ordered step enables entry — asset health is Preview's own concern
   * (bounded gaps), never the button's. */
  function renderPreviewButton() {
    const available = isPreviewAvailable(guide.stepOrder);
    previewButton.disabled = !available;
    const label = available ? 'Preview this guide' : 'Preview becomes available once the guide has steps';
    previewButton.setAttribute('aria-label', label);
    previewButton.title = label;
  }

  /** Reconcile + re-render the step chrome from current in-memory state
   * (persisted order authority). No store reads: used after reorder/delete
   * commits and conflict reloads. */
  function renderStepsFromState() {
    // A state-driven rebuild wins over any ephemeral drag preview: cancel
    // the gesture visuals first (no mutation — the rebuild owns the order).
    endStepDragCleanup();
    const records = [...stepsById.values()];
    stepEntries = reconcileGuideSteps(guide.stepOrder, records).entries;
    const unreferencedCount = records.filter((record) => !guide.stepOrder.includes(record.id)).length;
    if (unreferencedCount > 0) {
      stepsNotice.textContent = `${unreferencedCount} saved step${unreferencedCount === 1 ? ' is' : 's are'} not part of this guide's sequence. Its data was left untouched.`;
      stepsNotice.hidden = false;
    } else {
      stepsNotice.hidden = true;
    }
    renderSidebar();
    refreshStepOf();
    if (selectedStepId) {
      const step = stepsById.get(selectedStepId);
      const head = mainRenderHost.querySelector('.step-main-title');
      if (head && step && activeStepEdit && activeStepEdit.stepId === selectedStepId) {
        head.textContent = stepNumberCue(stepNumberFor(selectedStepId));
      }
      refreshMoveStates();
    }
    sidebarFooter.hidden = stepEntries.length === 0;
    renderPreviewButton();
  }

  async function loadSteps() {
    let records;
    try {
      records = await store.listStepsByGuide(guideId);
    } catch (error) {
      stepsHost.replaceChildren(
        el('div', { class: 'card empty-state', role: 'alert' }, [
          el('strong', { text: 'Steps could not be loaded' }),
          el('span', { class: 'muted', text: `Your saved steps were not modified (${error?.code ?? 'unknown error'}).` }),
          el('button', { class: 'btn', type: 'button', text: 'Retry', onclick: () => loadSteps() }),
        ]),
      );
      return;
    }
    revokeThumbnailUrls();
    stepsById.clear();
    knownStepRevisions.clear();
    for (const record of records) {
      stepsById.set(record.id, record);
      if (Number.isInteger(record.revision)) knownStepRevisions.set(record.id, record.revision);
    }
    // Thumbnails resolve BEFORE the first sidebar render (Slice A contract:
    // rows and their covers appear together; no placeholder-then-pop-in race
    // for the E2E or for real users).
    await Promise.all(records.map(async (record) => {
      try {
        const thumb = await store.getThumbnail(record.id);
        if (thumb?.thumb) trackThumbnailUrl(record.id, thumb.thumb);
      } catch { /* missing thumbnail renders as the neutral placeholder */ }
    }));
    renderStepsFromState();
    const resolved = resolveInitialStepId(initialStepId, stepEntries);
    selectedStepId = resolved;
    for (const row of stepsHost.querySelectorAll('.step-row')) {
      if (row.dataset.stepId === resolved) {
        row.classList.add('is-selected');
        row.setAttribute('aria-current', 'true');
      }
    }
    // Exactly ONE Capture Next Step primary at a time (locked correction D):
    // zero steps -> main empty-state CTA; one or more -> sidebar action.
    sidebarFooter.hidden = stepEntries.length === 0;
    if (resolved) {
      // Canonicalize: a missing/malformed step param falls back to the first
      // valid ordered step; a fresh workspace gains its step param.
      const canonical = buildWorkspaceUrl(guideId, resolved);
      if (canonical !== `${window.location.pathname}${window.location.search}`) {
        replaceLocation(canonical);
      }
      await renderMain(resolved);
    } else {
      replaceLocation(buildWorkspaceUrl(guideId));
      renderZeroStepMain();
    }
  }

  /** The accepted zero-step empty state: Capture Next Step is the single
   * primary, Guide Mode indication unchanged. */
  function renderZeroStepMain() {
    activeStepEdit = null;
    releaseMainRender();
    mainRenderHost.replaceChildren(
      el('div', { class: 'empty-state' }, [
        el('strong', { text: 'This guide has no steps yet' }),
        el('span', { text: 'Capture your first screenshot step to begin.' }),
        captureNextButton,
        activeChip,
      ]),
    );
  }

  // ---- Active Guide Mode (M-G3 Slice B) ---------------------------------------
  //
  // Capture Next Step activates THIS guide as the capture target for the
  // popup/editor. The workspace stays open; activation never starts a capture
  // or switches tabs. A pending guide-title/description flush must succeed
  // before activation (Correction A: a failed/conflicted flush blocks and
  // keeps the unsaved text visible). The session is read once at load and
  // validated at every use — no watchers.

  let activeHere = false;
  let confirmingSwitch = false;

  const captureNextButton = el('button', { class: 'btn btn-primary capture-next', type: 'button', text: 'Capture Next Step' });
  captureNextButton.prepend(icon('camera'));
  const activeChip = el('div', { class: 'active-guide-chip', hidden: true }, [
    el('strong', { text: 'Guide mode active' }),
    el('span', { class: 'muted', text: 'Capture any page with the Tall popup, then save it as a step.' }),
  ]);
  const activeChipExit = el('button', { class: 'btn', type: 'button', text: 'Exit guide mode', onclick: () => exitGuideMode() });
  activeChip.append(activeChipExit);
  const switchConfirm = el('div', { class: 'switch-confirm', hidden: true });

  async function exitGuideMode() {
    try {
      const { clearActiveGuide } = await import('../guide-session.js');
      await clearActiveGuide();
    } catch { /* session cleanup is best-effort */ }
    setActiveHere(false);
  }

  function setActiveHere(active) {
    activeHere = active;
    captureNextButton.hidden = active;
    activeChip.hidden = !active;
    if (!active) {
      confirmingSwitch = false;
      switchConfirm.hidden = true;
    }
  }

  /** Surface a blocked flush on both pills (guide + selected step). */
  function renderBlockedFlush() {
    const guideState = coordinator.state('guide');
    renderStatus(guideState.status);
    if (guideState.status === 'conflict') showConflictBanner();
    if (activeStepEdit) {
      const stepKey = stepAutosaveKey(activeStepEdit.stepId);
      const stepState = coordinator.state(stepKey);
      if (stepState.status === 'conflict' || stepState.status === 'failed') renderStepStatus(stepState.status, stepState.error);
    }
  }

  captureNextButton.addEventListener('click', async () => {
    captureNextButton.disabled = true;
    try {
      // Correction A: pending writes must succeed first (guide AND step).
      const outcomes = await coordinator.flush();
      const blocked = outcomes.find((outcome) => outcome.conflict || !outcome.ok);
      if (blocked) {
        renderBlockedFlush();
        return;
      }
      let sessionRecord = null;
      try {
        const { getActiveGuide } = await import('../guide-session.js');
        sessionRecord = await getActiveGuide();
      } catch { /* treated as no active guide */ }
      const decision = captureNextStepDecision(sessionRecord?.guideId ?? null, guideId);
      if (decision === 'set' || decision === 'keep') {
        await activateThisGuide();
      } else if (decision === 'confirm-switch' && !confirmingSwitch) {
        confirmingSwitch = true;
        switchConfirm.replaceChildren(
          el('span', { text: `Switch active guide to '${titleInput.value.trim() || guide.title}'?` }),
          el('button', {
            class: 'btn btn-primary', type: 'button', text: 'Switch',
            onclick: async () => { confirmingSwitch = false; switchConfirm.hidden = true; await activateThisGuide(); },
          }),
          el('button', {
            class: 'btn', type: 'button', text: 'Cancel',
            onclick: () => { confirmingSwitch = false; switchConfirm.hidden = true; captureNextButton.focus(); },
          }),
        );
        switchConfirm.hidden = false;
        switchConfirm.querySelector('.btn-primary').focus();
      }
    } finally {
      captureNextButton.disabled = false;
    }
  });

  async function activateThisGuide() {
    try {
      const { setActiveGuide } = await import('../guide-session.js');
      await setActiveGuide(guideId);
      setActiveHere(true);
    } catch { /* activation is best-effort; the popup/editor fall back */ }
  }

  async function loadActiveState() {
    try {
      const { getActiveGuide } = await import('../guide-session.js');
      const sessionRecord = await getActiveGuide();
      setActiveHere(sessionRecord?.guideId === guideId);
    } catch {
      setActiveHere(false);
    }
  }

  // ---- Delete guide ---------------------------------------------------------

  let confirmingDelete = false;
  let confirmDeleteButton = null;
  let cancelDeleteButton = null;
  deleteButton.addEventListener('click', () => {
    if (confirmingDelete) return;
    confirmingDelete = true;
    const currentTitle = titleInput.value.trim() || guide.title;
    confirmDeleteButton = el('button', {
      class: 'btn btn-danger',
      type: 'button',
      text: `Delete "${currentTitle}" permanently`,
      onclick: () => deleteGuide(),
    });
    cancelDeleteButton = el('button', {
      class: 'btn',
      type: 'button',
      text: 'Cancel',
      onclick: () => {
        confirmingDelete = false;
        headerActions.replaceChildren(deleteButton);
        deleteButton.focus();
      },
    });
    headerActions.replaceChildren(confirmDeleteButton, cancelDeleteButton);
    confirmDeleteButton.focus();
  });

  const deleteFailure = el('p', { class: 'field-error', role: 'alert', hidden: true });
  async function deleteGuide() {
    try {
      await store.deleteGuide(guideId);
      try {
        const { getActiveGuide, clearActiveGuide } = await import('../guide-session.js');
        const active = await getActiveGuide();
        if (active?.guideId === guideId) await clearActiveGuide();
      } catch {
        /* best-effort session cleanup; consumers validate stale IDs */
      }
      deleted = true;
      coordinator.dispose();
      await navigate(buildMyGuidesUrl(), { replace: true });
    } catch (error) {
      deleteFailure.textContent = `The guide could not be deleted (${error?.code ?? 'unknown error'}). Please try again.`;
      deleteFailure.hidden = false;
      confirmingDelete = false;
      headerActions.replaceChildren(deleteButton);
    }
  }

  // ---- Step reorder: dedicated Move handle (final M-G3 correction) -----------
  //
  // Google Keep-like split: the select card NEVER starts a drag; only a
  // press that starts on the Move handle can arm reorder (never HTML5
  // drag-and-drop). No IndexedDB writes during the gesture: pointermove only
  // adjusts inline transforms (ephemeral FLIP-style preview — DOM order is
  // never touched mid-gesture), and pointerup commits EXACTLY ONE
  // reorderSteps mutation. guide.stepOrder stays the ordering authority;
  // numbers stay derived.

  let reorderBusy = false;
  let stepDrag = null;
  // Set when a handle drag activates so the gesture's trailing click event
  // is swallowed instead of ALSO firing selection navigation.
  let suppressHandleClick = false;

  async function commitStepOrder(newOrder) {
    const current = guide.stepOrder;
    const sameOrder = newOrder.length === current.length && newOrder.every((id, index) => id === current[index]);
    if (sameOrder) return true; // dropped back where it started: no mutation
    if (reorderBusy) return false;
    const members = new Set(current);
    if (newOrder.length !== current.length || newOrder.some((id) => !members.has(id))) {
      renderStepsFromState(); // not a permutation of the persisted order: revert
      return false;
    }
    reorderBusy = true;
    try {
      const updated = await store.reorderSteps(guideId, newOrder, knownGuideRevision);
      guide.stepOrder = [...updated.stepOrder];
      knownGuideRevision = updated.revision;
      stepsOrderError.hidden = true;
      renderStepsFromState();
      if (selectedStepId) {
        syncStepChrome(selectedStepId); // main heading follows the new number
        const position = guide.stepOrder.indexOf(selectedStepId) + 1;
        if (position > 0) announceStep(`Step moved to position ${position}.`);
      }
      return true;
    } catch (error) {
      renderStepsFromState(); // revert ephemeral UI to the persisted order
      if (error?.code === 'REVISION_CONFLICT') {
        renderStatus('conflict');
        showConflictBanner();
      } else {
        stepsOrderError.textContent = `${REORDER_FAILED_TEXT} (${error?.code ?? 'unknown error'})`;
        stepsOrderError.hidden = false;
      }
      return false;
    } finally {
      reorderBusy = false;
    }
  }

  async function moveSelectedStep(delta) {
    if (!activeStepEdit || deleted || reorderBusy) return;
    const next = moveStepByDelta(guide.stepOrder, activeStepEdit.stepId, delta);
    await commitStepOrder(next);
    // The main panel inputs are untouched by reorder; focus lands on the
    // actions opener so keyboard users stay oriented.
    if (activeStepEdit) activeStepEdit.menuButton.focus();
  }

  function dragWraps() {
    return [...stepsHost.querySelectorAll('.step-row-wrap[data-step-id]')];
  }

  function focusHandle(stepId) {
    const handle = stepsHost.querySelector(`.step-row-wrap[data-step-id="${CSS.escape(stepId)}"] .step-move-handle`);
    if (handle) handle.focus();
  }

  /** Swallow exactly one trailing handle click after an armed gesture, so a
   * completed/abandoned drag never ALSO moves selection. */
  function armHandleClickSuppress() {
    suppressHandleClick = true;
    setTimeout(() => { suppressHandleClick = false; }, 0);
  }

  function beginStepDrag(event, stepId, handle) {
    if (event.button !== undefined && event.button !== 0) return;
    if (deleted || reorderBusy || !canReorderSteps()) return;
    // No preventDefault here: a sub-threshold press must keep its native
    // click behavior (focus + select). Prevention starts once the drag
    // activates.
    const pointerId = event.pointerId;
    try { handle.setPointerCapture(pointerId); } catch { /* no capture: track anyway */ }
    stepDrag = { stepId, handle, pointerId, startY: event.clientY, active: false };
    handle.addEventListener('pointermove', onStepDragMove);
    handle.addEventListener('pointerup', onStepDragUp, { once: true });
    handle.addEventListener('pointercancel', onStepDragCancel, { once: true });
    handle.addEventListener('lostpointercapture', onStepDragCaptureLost);
  }

  /** Snapshot the list layout at activation and lift the dragged wrap. DOM
   * order is frozen from here until drop: only inline transforms move. */
  function activateStepDrag() {
    const wraps = dragWraps();
    const draggedIndex = wraps.findIndex((wrap) => wrap.dataset.stepId === stepDrag.stepId);
    if (draggedIndex === -1) return false;
    const tops = wraps.map((wrap) => wrap.getBoundingClientRect().top);
    const heights = wraps.map((wrap) => wrap.offsetHeight || wrap.getBoundingClientRect().height);
    let gap = 6;
    if (wraps.length > 1) {
      const near = draggedIndex > 0 ? draggedIndex - 1 : 0;
      gap = Math.max(0, Math.round(tops[near + 1] - tops[near] - heights[near]));
    }
    const others = wraps.filter((_, index) => index !== draggedIndex);
    Object.assign(stepDrag, {
      active: true,
      draggedIndex,
      rowH: heights[draggedIndex],
      gap,
      // Live insertion index into the others-only array; the dragged row
      // starts in its own slot, so the initial value is its own index.
      insertion: draggedIndex,
      midpoints: others.map((wrap) => {
        const rect = wrap.getBoundingClientRect();
        return rect.top + rect.height / 2;
      }),
      minDelta: tops[0] - tops[draggedIndex],
      maxDelta: (tops[tops.length - 1] + heights[heights.length - 1]) - (tops[draggedIndex] + heights[draggedIndex]),
    });
    stepsHost.classList.add('is-reordering');
    wraps[draggedIndex].classList.add('is-dragging');
    stepsHost.dataset.liveInsertion = String(draggedIndex);
    return true;
  }

  function onStepDragMove(event) {
    if (!stepDrag || event.pointerId !== stepDrag.pointerId) return;
    if (!stepDrag.active) {
      if (!pointerReorderExceeded(stepDrag.startY, event.clientY, DRAG_THRESHOLD_PX)) return;
      if (!activateStepDrag()) return;
    }
    if (event.cancelable) event.preventDefault();
    // Ephemeral visual preview only — zero IndexedDB writes during the
    // gesture. The dragged wrap follows the pointer 1:1 (clamped to the
    // list bounds); siblings glide one slot out of the way LIVE via
    // transform only, so the drop gap is visible before release.
    const wraps = dragWraps();
    const dragged = wraps[stepDrag.draggedIndex];
    if (!dragged || dragged.dataset.stepId !== stepDrag.stepId) return;
    const delta = Math.min(stepDrag.maxDelta, Math.max(stepDrag.minDelta, event.clientY - stepDrag.startY));
    dragged.style.transform = `translate3d(0, ${Math.round(delta)}px, 0)`;
    const insertion = insertionIndexForPointer(event.clientY, stepDrag.midpoints);
    stepDrag.insertion = insertion;
    stepsHost.dataset.liveInsertion = String(insertion);
    const shiftPx = Math.round(stepDrag.rowH + stepDrag.gap);
    wraps.forEach((wrap, originalIndex) => {
      if (originalIndex === stepDrag.draggedIndex) return;
      const othersIndex = originalIndex < stepDrag.draggedIndex ? originalIndex : originalIndex - 1;
      const shift = dragSiblingShift(originalIndex, stepDrag.draggedIndex, othersIndex, insertion);
      wrap.style.transform = shift ? `translate3d(0, ${shift * shiftPx}px, 0)` : '';
      if (shift) wrap.dataset.dragShift = String(shift);
      else delete wrap.dataset.dragShift;
    });
  }

  /** ONE centralized drag cleanup path: every exit — click, drop, cancel,
   * Escape, lost capture, failure, conflict, dispose — runs here, so no
   * stale dragging class, shift, transform, live index, or listener can
   * survive. DOM order was never touched mid-gesture, so clearing the
   * ephemeral visuals fully restores the persisted order. */
  function endStepDragCleanup() {
    if (!stepDrag) return;
    const { handle, pointerId } = stepDrag;
    handle.removeEventListener('pointermove', onStepDragMove);
    handle.removeEventListener('pointerup', onStepDragUp);
    handle.removeEventListener('pointercancel', onStepDragCancel);
    handle.removeEventListener('lostpointercapture', onStepDragCaptureLost);
    try {
      if (typeof handle.hasPointerCapture === 'function' && handle.hasPointerCapture(pointerId)) {
        handle.releasePointerCapture(pointerId);
      }
    } catch { /* implicit release already ran; nothing to do */ }
    for (const wrap of stepsHost.querySelectorAll('.step-row-wrap')) {
      wrap.classList.remove('is-dragging');
      wrap.style.transform = '';
      delete wrap.dataset.dragShift;
    }
    stepsHost.classList.remove('is-reordering');
    delete stepsHost.dataset.liveInsertion;
    stepDrag = null;
  }

  async function onStepDragUp(event) {
    if (!stepDrag || event.pointerId !== stepDrag.pointerId) return;
    // DOM order never changed mid-gesture: compose the drop from the current
    // (persisted) order plus the last live insertion index.
    const { stepId, active, insertion } = stepDrag;
    const currentOrder = dragWraps().map((wrap) => wrap.dataset.stepId);
    endStepDragCleanup();
    if (!active) return; // plain handle press: its click selects, no mutation
    armHandleClickSuppress();
    await commitStepOrder(dropOrderForHandleDrag(currentOrder, stepId, insertion));
    focusHandle(stepId);
  }

  function abandonStepDrag(event) {
    if (!stepDrag || event.pointerId !== stepDrag.pointerId) return;
    const { stepId, active } = stepDrag;
    endStepDragCleanup();
    if (!active) return; // press never crossed the threshold: nothing to undo
    armHandleClickSuppress();
    focusHandle(stepId); // visuals cleared = persisted order; no DB mutation
  }

  function onStepDragCancel(event) {
    abandonStepDrag(event);
  }

  function onStepDragCaptureLost(event) {
    // pointerup cleans up first (this listener is removed there), so reaching
    // here means capture was lost MID-gesture: abandon with zero mutation.
    abandonStepDrag(event);
  }

  // Outside click follows the app's transient-panel convention: a press
  // outside the open step menu closes it without moving focus. Named (not
  // inline) so dispose() can remove them: renderWorkspace runs again on every
  // in-page navigation, and anonymous document listeners would accumulate
  // across visits (Slice E §17 — the only document-level subscriptions here).
  function onDocumentPointerDown(event) {
    titleFocusModality = 'pointer';
    const target = event.target;
    if (target === document.activeElement && target?.dataset?.focusMode) target.dataset.focusMode = 'pointer';
    if (openStepMenu && !openStepMenu.wrap.contains(event.target)) closeStepMenu(false);
  }

  function onDocumentKeyDown(event) {
    if (!['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) titleFocusModality = 'keyboard';
    if (event.key === 'Escape' && openStepMenu) {
      event.preventDefault();
      closeStepMenu(true);
      return;
    }
    if (openStepMenu && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      const items = [...openStepMenu.menu.querySelectorAll('.step-menu-item')].filter((item) => !item.disabled);
      if (!items.length) return;
      event.preventDefault();
      const current = items.indexOf(document.activeElement);
      const next = event.key === 'ArrowDown'
        ? items[(current + 1 + items.length) % items.length]
        : items[(current - 1 + items.length) % items.length];
      next.focus();
      return;
    }
    if (event.key === 'Escape' && stepDrag?.active) {
      event.preventDefault();
      const { stepId } = stepDrag;
      endStepDragCleanup();
      armHandleClickSuppress();
      focusHandle(stepId); // ephemeral visuals cleared; no DB mutation
    }
  }

  document.addEventListener('pointerdown', onDocumentPointerDown);
  document.addEventListener('keydown', onDocumentKeyDown);

  // ---- Delete step (M-G3 Slice D) --------------------------------------------
  //
  // Single atomic store.deleteStep (step + source + thumbnail + stepOrder
  // reference, guide CAS). The selected step's queued autosave is cancelled
  // BEFORE the mutation so text is never saved merely to be deleted; the
  // visible draft stays in the inputs so a failed delete loses nothing and
  // autosave simply re-arms. Deleting never touches the Active Guide session.

  let confirmingStepDelete = false;

  function confirmDeleteStep() {
    if (!activeStepEdit || deleted || confirmingStepDelete) return;
    confirmingStepDelete = true;
    const { stepId, actions, deleteButton: deleteBtn } = activeStepEdit;
    const number = stepNumberFor(stepId);
    const dangerZone = el('div', { class: 'step-danger-zone', role: 'alert' }, [
      el('p', { text: `Delete Step ${number}?`, style: 'margin:0;font-weight:600;' }),
      el('p', { class: 'muted', text: "Its saved screenshot and Step data will be removed from Tall's local Guide storage. There is no recycle bin or history.", style: 'margin:0;' }),
      el('div', { class: 'step-danger-actions' }, [
        el('button', { class: 'btn btn-danger', type: 'button', text: `Delete Step ${number}`, onclick: () => performDeleteStep(stepId) }),
        el('button', {
          class: 'btn', type: 'button', text: 'Cancel',
          onclick: () => {
            confirmingStepDelete = false;
            dangerZone.remove();
            deleteBtn.disabled = false;
            deleteBtn.focus();
          },
        }),
      ]),
    ]);
    deleteBtn.disabled = true;
    actions.after(dangerZone);
    dangerZone.querySelector('.btn-danger').focus();
  }

  async function performDeleteStep(stepId) {
    if (!activeStepEdit || activeStepEdit.stepId !== stepId || deleted) return;
    const key = stepAutosaveKey(stepId);
    const { actions, deleteButton: deleteBtn } = activeStepEdit;
    const dangerZone = mainRenderHost.querySelector('.step-danger-zone');
    if (dangerZone) dangerZone.querySelectorAll('button').forEach((button) => { button.disabled = true; });
    deleteBtn.disabled = true;
    // Cancel the QUEUED draft write first (never save merely to delete),
    // then settle a write that was already in flight. Outcomes are ignored:
    // the delete proceeds regardless; the draft stays visible in the inputs.
    coordinator.cancel(key);
    try { await coordinator.flush(key); } catch { /* settle-only; delete proceeds */ }
    if (!activeStepEdit || activeStepEdit.stepId !== stepId) return; // selection moved on; abort
    try {
      const oldOrder = [...guide.stepOrder];
      const updated = await store.deleteStep(guideId, stepId, knownGuideRevision);
      guide.stepOrder = [...updated.stepOrder];
      knownGuideRevision = updated.revision;
      stepsById.delete(stepId);
      knownStepRevisions.delete(stepId);
      revokeThumbnailUrl(stepId);
      confirmingStepDelete = false;
      const { selectedId } = resolveDeleteSelection(oldOrder, stepId);
      announceStep(selectedId ? `Step deleted. Step ${guide.stepOrder.indexOf(selectedId) + 1} selected.` : 'Step deleted. This guide has no steps.');
      if (selectedId && stepsById.has(selectedId)) {
        selectedStepId = selectedId;
        replaceLocation(buildWorkspaceUrl(guideId, selectedId));
        renderStepsFromState();
        await renderMain(selectedId);
        const row = stepsHost.querySelector(`.step-row-wrap[data-step-id="${CSS.escape(selectedId)}"] .step-row`);
        if (row) row.focus();
      } else {
        selectedStepId = null;
        replaceLocation(buildWorkspaceUrl(guideId));
        renderStepsFromState();
        renderZeroStepMain();
        captureNextButton.focus();
      }
    } catch (error) {
      confirmingStepDelete = false;
      if (dangerZone) dangerZone.remove();
      deleteBtn.disabled = false;
      const failure = el('div', { class: 'step-delete-error', role: 'alert' }, [
        el('p', { text: `${DELETE_FAILED_TEXT} (${error?.code ?? 'unknown error'})`, style: 'margin:0;' }),
      ]);
      actions.after(failure);
      // The draft never left the inputs; re-arm autosave from visible state.
      if (activeStepEdit && activeStepEdit.stepId === stepId) {
        coordinator.submit(key, { value: snapshotStepText(activeStepEdit) });
      }
      deleteBtn.focus();
    }
  }

  // ---- Assembly ---------------------------------------------------------------

  const headerActions = el('div', { class: 'guide-actions' }, [deleteButton]);
  const sidebarToggle = el('button', {
    class: 'btn toggle-sidebar',
    type: 'button',
    text: 'Steps',
    'aria-expanded': 'false',
    'aria-controls': 'steps-sidebar',
  });
  sidebarToggle.prepend(icon('list'));
  sidebarToggle.addEventListener('click', () => {
    const open = sidebar.classList.toggle('sidebar-open');
    sidebarToggle.setAttribute('aria-expanded', String(open));
  });

  const sidebarFooter = el('div', { class: 'steps-footer' }, [captureNextButton, activeChip, switchConfirm]);
  const stepsCount = el('span', { class: 'steps-count', 'aria-hidden': 'true', text: '0' });
  const sidebar = el('nav', { class: 'steps-sidebar', id: 'steps-sidebar', 'aria-label': 'Steps' }, [
    el('div', { class: 'steps-head' }, [el('h2', { text: 'Steps' }), stepsCount]),
    stepsNotice,
    stepsOrderError,
    stepsHost,
    sidebarFooter,
  ]);

  const main = el('div', { class: 'workspace-main' }, [mainRenderHost, stepLiveRegion]);

  // ---- Description field (M-BRAND1 A5.1P1 §4: label visually removed) --------
  // Always-visible normal field around the SAME live description textarea:
  // same node, same id, same listeners, same autosave channel. The visible
  // "Description (optional)" label is removed from normal presentation so
  // the description reads as Guide identity — the placeholder carries the
  // visual cue, while the hidden label + aria-label keep the name.
  const descriptionField = el('div', { class: 'field workspace-description' }, [
    el('label', { class: 'field-label visually-hidden', for: 'workspace-guide-description', text: 'Description (optional)' }),
    descriptionInput,
  ]);

  // ---- Header recomposition (M-BRAND1 A5.1P2 §2–§4) --------------------------
  // The SAME live nodes, regrouped: the chrome row owns application actions
  // only (Back / Steps toggle / Preview / Delete), while the centered
  // identity block owns document metadata (title + description + guide
  // autosave status) at ONE shared measure. Same nodes, same ids, same
  // listeners, same autosave channel — markup grouping only, no behavior
  // change. Native inputs remain authoritative (no contenteditable, no JS
  // autosizing).
  const titleField = el('div', { class: 'field workspace-title-field' }, [
    // Document identity (A5.1P1 §3): no visible "Guide title" label —
    // the title input itself identifies the document. Hidden label +
    // aria-label preserve naming. Native input remains authoritative.
    el('label', { class: 'field-label visually-hidden', for: 'workspace-guide-title', text: 'Guide title' }),
    titleInput,
  ]);

  // The sheet: ONE continuous paper surface holding the Guide identity, the
  // notices and the selected Step in a centred column. On desktop the rail
  // and the sheet each scroll on their own inside a viewport-high grid, so a
  // Step switch can never move the rail.
  const sheet = el('div', { class: 'workspace-sheet' }, [
    el('div', { class: 'workspace-col' }, [
      el('div', { class: 'workspace-identity' }, [
        titleField,
        descriptionField,
        autosaveStatus,
      ]),
      conflictBanner,
      deleteFailure,
      main,
    ]),
  ]);

  section.append(
    // Shared Workbench chrome bar (replaces the hidden top bar in this
    // view): brand + Back at the start, the Edit / Preview switch centered,
    // Steps toggle + Delete guide at the end. Same live nodes and listeners;
    // the Preview entry is the existing button (flush/conflict guard intact).
    el('div', { class: 'workspace-header chrome-bar' }, [
      el('div', { class: 'chrome-start' }, [brandMark(), backButton]),
      el('div', { class: 'chrome-center' }, [viewSwitch([currentViewItem('Edit', 'pencil'), previewButton])]),
      el('div', { class: 'workspace-chrome-actions chrome-end' }, [
        sidebarToggle,
        headerActions,
      ]),
    ]),
    el('div', { class: 'workspace-grid' }, [sidebar, sheet]),
  );

  loadSteps();
  loadActiveState();

  const handle = {
    /** Called by the router after the section is unhidden (focus() is a
     * no-op inside a display:none subtree). */
    focus() {
      titleInput.focus();
    },
    /** Flush pending guide AND step writes FIRST; refuse to leave while a
     * conflict/failed write is unresolved, WITHOUT tearing down the visible
     * Workspace (M-G5 Slice C: pre-flush teardown could strand a blank
     * screenshot area on refusal). Only a successful flush proceeds to
     * destructive cleanup. */
    async dispose() {
      return workspaceDisposeOrder({
        deleted,
        flush: () => coordinator.flush(),
        onBlocked: () => renderBlockedFlush(),
        teardown: () => {
          endStepDragCleanup();
          releaseMainRender();
          revokeThumbnailUrls();
          if (!deleted) coordinator.dispose();
          document.removeEventListener('pointerdown', onDocumentPointerDown);
          document.removeEventListener('keydown', onDocumentKeyDown);
        },
      });
    },
  };
  return handle;
}
