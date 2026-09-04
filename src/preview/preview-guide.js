// Guide integration for the screenshot editor (M-G3 Slices B+C, D042 seam).
//
// This module owns ALL guide-related editor UI and persistence. preview.js
// injects the narrow editor capabilities it needs and NEVER receives guide
// state back — there is no circular dependency and no coupling of normal
// editor initialization to guide success (fail-open contract): every failure
// here degrades to a bounded status while Crop, annotations, privacy tools,
// Focus Zoom, Undo/Redo, Copy, and PNG Download keep working untouched.
//
// Two independent actions live here and never touch each other:
//   Save as Step — targets the session Active Guide only (Slice B).
//   Add to Guide — explicit chooser targeting any existing guide or a new
//     guide (Slice C). It NEVER calls setActiveGuide/clearActiveGuide: adding
//     to guide B while A is active leaves the session at A.
//
// The active-guide context is read AFTER the normal capture claim succeeds
// (fail-open), validated against IndexedDB, and re-validated on every save:
// the target guide's LATEST revision is read at each attempt so workspace
// title/description autosave never produces false conflicts, while a genuine
// concurrent mutation still fails the addStep CAS.

import { buildWorkspaceUrl } from '../guide/guide-nav.js';
import { GUIDE_ERROR, GuideError, isGuideRecordLike, normalizeGuideTitle } from '../guide/guide-domain.js';
import {
  canSubmitGuideTitle,
  dataUrlToPngBlob,
  resolveEditorGuideContext,
  saveAsStepErrorView,
  selectableChooserGuides,
} from '../guide/guide-ui.js';
import { generateThumbnail } from '../guide/thumbnails.js';
import { openGuideStore } from '../guide/guide-store.js';
import { clearAppTab, getRegisteredAppTab } from '../guide/guide-tab-registry.js';
import { serializeEditorDocument } from './editor-document-io.js';

const SAVE_BUSY_TEXT = 'Saving…';
const ADD_BUSY_TEXT = 'Adding…';
const CREATE_BUSY_TEXT = 'Creating…';
const RETRY_TEXT = 'Retry';

/**
 * Wire the guide context into the editor. Never throws; every failure is
 * contained. Capabilities (injected by preview.js — editor-private state
 * stays private):
 *   getSourceDataUrl(): string           — the ORIGINAL capture data URL
 *   getEditorDocument(): object          — the CURRENT live semantic document
 *   commitPendingEdits(): void           — commits any in-progress inline edit
 *   closeEditorPanels(): void            — closes Shapes/Privacy/popover
 *     (optional; the chooser joins the one-panel rule through it)
 *   registerGuidePanelCloser(fn): void   — receives the chooser closer so
 *     editor panels close the chooser back (optional)
 */
export function wireGuideCaptureContext(capabilities) {
  const controls = document.getElementById('guide-controls');
  const statusElement = document.getElementById('guide-status');
  const saveButton = document.getElementById('btn-save-step');
  const addButton = document.getElementById('btn-add-to-guide');
  const chooser = document.getElementById('guide-chooser');
  if (!controls || !statusElement || !saveButton || !addButton || !chooser) return;

  const {
    getSourceDataUrl,
    getEditorDocument,
    commitPendingEdits = () => {},
    closeEditorPanels = () => {},
    registerGuidePanelCloser = () => {},
  } = capabilities;
  if (typeof getSourceDataUrl !== 'function' || typeof getEditorDocument !== 'function') {
    showStatus('Guide actions unavailable');
    return;
  }

  let activeGuideId = null;
  let saving = false;

  // The editor holds NO long-lived guide-DB connection: every operation opens
  // the store and closes it when done. A preview tab is ephemeral and may be
  // closed at any moment; a lingering open connection would keep the origin's
  // database busy and can stall another page's deleteDatabase/open forever.
  async function withStore(run) {
    const store = await openGuideStore();
    try {
      return await run(store);
    } finally {
      store.close();
    }
  }

  function setAddVisible(visible) {
    addButton.hidden = !visible;
    addButton.disabled = false;
    if (!visible) closeChooser();
  }

  function showStatus(text, { urgent = false } = {}) {
    statusElement.textContent = text;
    statusElement.hidden = false;
    statusElement.setAttribute('role', urgent ? 'alert' : 'status');
    controls.hidden = false;
    saveButton.hidden = true;
    setAddVisible(true);
  }

  function showAddOnly() {
    statusElement.hidden = true;
    saveButton.hidden = true;
    controls.hidden = false;
    setAddVisible(true);
  }

  function showActiveContext(title) {
    statusElement.textContent = `Active guide: ${title}`;
    statusElement.hidden = false;
    saveButton.textContent = 'Save as Step';
    saveButton.hidden = false;
    saveButton.disabled = false;
    controls.hidden = false;
    setAddVisible(true);
  }

  function hideAll() {
    controls.hidden = true;
  }

  async function readActiveGuideContext() {
    let sessionRecord = null;
    try {
      const { getActiveGuide } = await import('../guide/guide-session.js');
      sessionRecord = await getActiveGuide();
    } catch {
      sessionRecord = null;
    }
    let guideRecord = null;
    try {
      guideRecord = await withStore((store) => store.getGuide(sessionRecord?.guideId ?? ''));
    } catch {
      guideRecord = null;
    }
    return resolveEditorGuideContext({ sessionRecord, guideRecord: guideRecord ?? null });
  }

  /** Post-save return: reuse/focus the registered Guide tab, else create it.
   * Resolves true only when a usable Workspace tab was updated/created. */
  async function returnToWorkspace(guideId, stepId) {
    const tabUrl = chrome.runtime.getURL(buildWorkspaceUrl(guideId, stepId).replace(/^\//, ''));
    const record = await getRegisteredAppTab().catch(() => null);
    if (record) {
      const tab = await chrome.tabs.get(record.tabId).catch(() => null);
      if (tab) {
        await chrome.tabs.update(record.tabId, { url: tabUrl, active: true });
        if (typeof tab.windowId === 'number') {
          await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
        }
        return true;
      }
      await clearAppTab(record.tabId); // stale registration
    }
    await chrome.tabs.create({ url: tabUrl });
    return true;
  }

  function closeEditorTabIfTopLevel() {
    if (window.self !== window.top) return false; // embedded (tests): keep host tab
    (async () => {
      const tab = await new Promise((resolve) => chrome.tabs.getCurrent(resolve));
      if (tab && typeof tab.id === 'number') await chrome.tabs.remove(tab.id).catch(() => {});
    })();
    return true;
  }

  /**
   * Shared save-payload assembly (Slice B + Slice C): the CURRENT live editor
   * state at click time. The immutable source stays the original screenshot
   * Blob; the semantic document is stored separately; the thumbnail is the
   * flattened privacy-safe derivation — never the distributable source.
   */
  async function buildStepPayload() {
    commitPendingEdits();
    const sourceBlob = await dataUrlToPngBlob(getSourceDataUrl());
    const serialized = serializeEditorDocument(getEditorDocument());
    const thumbnail = await generateThumbnail(sourceBlob, serialized);
    return {
      doc: serialized,
      title: '',
      instruction: '',
      shot: sourceBlob,
      width: serialized.imageWidth,
      height: serialized.imageHeight,
      thumb: { thumb: thumbnail.thumb, width: thumbnail.width, height: thumbnail.height },
    };
  }

  /** Fresh, validated save target: never a revision captured at boot, chooser
   * open, or row selection. Throws GUIDE_NOT_FOUND for missing/mismatched
   * records so the caller shows the bounded error and writes nothing. */
  async function readFreshTarget(store, targetGuideId) {
    const fresh = await store.getGuide(targetGuideId);
    if (!isGuideRecordLike(fresh) || fresh.id !== targetGuideId) {
      throw new GuideError(GUIDE_ERROR.GUIDE_NOT_FOUND, 'This guide no longer exists.');
    }
    return fresh;
  }

  /**
   * Shared post-persist tail: Workspace return, editor close on success, or
   * the saved-success fallback that keeps the step saved and the editor open.
   * Navigation failure never rolls back persisted data.
   */
  async function afterPersist(guideId, stepId) {
    lastSavedStepId = stepId;
    let returned = false;
    try {
      returned = await returnToWorkspace(guideId, stepId);
    } catch { /* navigation failure must not roll back the saved step */ }
    if (returned && closeEditorTabIfTopLevel()) return; // editor tab closes
    showStatus('Step saved successfully.', { urgent: true });
    // Slice E §17: repeated saves in one editor session must not accumulate
    // fallback buttons — replace any earlier one.
    statusElement.parentElement?.querySelector(':scope > .guide-save-fallback')?.remove();
    const fallback = document.createElement('button');
    fallback.className = 'btn guide-save-fallback';
    fallback.type = 'button';
    fallback.textContent = 'Open Guide Workspace';
    fallback.addEventListener('click', async () => {
      fallback.disabled = true;
      try {
        await returnToWorkspace(guideId, stepId);
        closeEditorTabIfTopLevel();
      } catch { /* step remains saved; the user can reopen the page */ }
    });
    statusElement.after(fallback);
  }

  let lastSavedStepId = null;

  async function performSave() {
    // Fresh guide read per attempt (locked correction): the workspace may
    // have advanced the guide revision while this editor sat open.
    const context = await readActiveGuideContext();
    if (context.kind === 'stale') {
      try {
        const { clearActiveGuide } = await import('../guide/guide-session.js');
        await clearActiveGuide();
      } catch { /* best-effort */ }
      throw new GuideError(GUIDE_ERROR.GUIDE_NOT_FOUND, 'The active guide no longer exists.');
    }
    if (context.kind !== 'active') {
      throw new GuideError(GUIDE_ERROR.GUIDE_NOT_FOUND, 'No active guide.');
    }
    const result = await withStore(async (store) => {
      const latestGuide = await store.getGuide(context.guideId);
      if (!latestGuide) {
        throw new GuideError(GUIDE_ERROR.GUIDE_NOT_FOUND, 'The active guide no longer exists.');
      }
      return store.addStep(context.guideId, await buildStepPayload(), latestGuide.revision);
    });
    return { guideId: context.guideId, stepId: result.step.id };
  }

  async function onSaveClick() {
    if (saving || !activeGuideId) return;
    saving = true;
    saveButton.disabled = true;
    saveButton.textContent = SAVE_BUSY_TEXT;
    // Remove a previous fallback row so retries start clean.
    controls.parentElement?.querySelectorAll('.guide-save-fallback').forEach((element) => element.remove());
    try {
      const { guideId, stepId } = await performSave();
      await afterPersist(guideId, stepId);
    } catch (error) {
      const view = saveAsStepErrorView(error);
      if (view.kind === 'missing') {
        try {
          const { clearActiveGuide } = await import('../guide/guide-session.js');
          await clearActiveGuide();
        } catch { /* best-effort */ }
        activeGuideId = null;
        showStatus(view.message, { urgent: true }); // no Save as Step; editor normal
        return;
      }
      showStatus(view.message, { urgent: true });
      saveButton.textContent = RETRY_TEXT;
      saveButton.disabled = false;
      saveButton.hidden = false;
      saveButton.focus();
    } finally {
      saving = false;
      if (!saveButton.hidden && saveButton.textContent === SAVE_BUSY_TEXT) {
        saveButton.disabled = false;
        saveButton.textContent = 'Save as Step';
      }
    }
  }

  // ---- Add to Guide chooser (M-G3 Slice C) ----------------------------------
  //
  // A lightweight transient panel inside #guide-controls: explicit target
  // selection without navigating away from the screenshot. List mode offers
  // fresh renderable guides; New mode asks for the required title only. The
  // session is never written here — choosing B while A is active saves to B
  // and leaves A active.

  let chooserOpen = false;
  let chooserMode = 'list'; // 'list' | 'new'
  let selectedTargetId = null;
  let newForm = null; // { input, submit, fieldError } while New mode renders

  function setChooserOpen(open) {
    chooserOpen = open;
    chooser.hidden = !open;
    addButton.setAttribute('aria-expanded', String(open));
    if (!open) {
      chooserMode = 'list';
      selectedTargetId = null;
      newForm = null;
      chooser.replaceChildren();
    }
  }

  function closeChooser({ focusOpener = false } = {}) {
    if (!chooserOpen) return;
    setChooserOpen(false);
    if (focusOpener) addButton.focus();
  }

  function makeButton(text, { primary = false, disabled = false, onClick } = {}) {
    const button = document.createElement('button');
    button.className = primary ? 'btn btn-primary' : 'btn';
    button.type = 'button';
    button.textContent = text;
    button.disabled = disabled;
    if (onClick) button.addEventListener('click', onClick);
    return button;
  }

  function chooserTitle(text) {
    const title = document.createElement('p');
    title.className = 'guide-chooser-title';
    title.textContent = text;
    return title;
  }

  function chooserErrorSlot() {
    const slot = document.createElement('div');
    slot.className = 'guide-chooser-error-slot';
    slot.hidden = true;
    return slot;
  }

  function showChooserError(text) {
    const slot = chooser.querySelector('.guide-chooser-error-slot');
    if (!slot) return;
    const error = document.createElement('p');
    error.className = 'guide-chooser-error';
    error.setAttribute('role', 'alert');
    error.textContent = text;
    slot.replaceChildren(error);
    slot.hidden = false;
  }

  function setChooserBusy(busy) {
    for (const button of chooser.querySelectorAll('button')) button.disabled = busy;
    const titleInput = chooser.querySelector('.guide-chooser-input');
    if (titleInput) titleInput.disabled = busy;
  }

  function renderChooserLoading() {
    chooser.replaceChildren();
    const loading = document.createElement('p');
    loading.className = 'guide-chooser-note';
    loading.textContent = 'Loading guides…';
    const cancel = makeButton('Cancel', { onClick: () => closeChooser({ focusOpener: true }) });
    const actions = document.createElement('div');
    actions.className = 'guide-chooser-actions';
    actions.append(cancel);
    chooser.append(chooserTitle('Add to Guide'), loading, actions);
  }

  function renderChooserLoadError() {
    chooser.replaceChildren();
    const cancel = makeButton('Cancel', { onClick: () => closeChooser({ focusOpener: true }) });
    const actions = document.createElement('div');
    actions.className = 'guide-chooser-actions';
    actions.append(cancel);
    chooser.append(chooserTitle('Add to Guide'), chooserErrorSlot(), actions);
    showChooserError('Your guides could not be loaded. Your screenshot is unchanged.');
    cancel.focus();
  }

  function renderListView(targets, unusableCount) {
    chooserMode = 'list';
    newForm = null;
    chooser.replaceChildren();
    chooser.append(chooserTitle('Add to Guide'));

    const submitExisting = makeButton('Add Step', { primary: true, disabled: true });
    const syncSelection = (id) => {
      selectedTargetId = id;
      for (const row of chooser.querySelectorAll('.guide-chooser-target')) {
        row.setAttribute('aria-pressed', String(row.dataset.guideId === id));
      }
      const selected = targets.find((guide) => guide.id === id);
      submitExisting.textContent = selected ? `Add Step to “${selected.title}”` : 'Add Step';
      submitExisting.disabled = !selected;
    };

    if (!targets.length) {
      const empty = document.createElement('p');
      empty.className = 'guide-chooser-note';
      empty.textContent = 'No guides yet. Create one to add this screenshot as its first step.';
      chooser.append(empty);
    } else {
      const list = document.createElement('ul');
      list.className = 'guide-chooser-list';
      for (const guide of targets) {
        const item = document.createElement('li');
        const target = document.createElement('button');
        target.className = 'guide-chooser-target';
        target.type = 'button';
        target.textContent = guide.title;
        target.dataset.guideId = guide.id;
        target.setAttribute('aria-pressed', 'false');
        target.addEventListener('click', () => syncSelection(guide.id));
        item.append(target);
        list.append(item);
      }
      chooser.append(list);
    }
    if (unusableCount > 0) {
      const note = document.createElement('p');
      note.className = 'guide-chooser-note';
      note.textContent = `${unusableCount} saved guide${unusableCount === 1 ? ' record' : ' records'} could not be used and ${unusableCount === 1 ? 'was' : 'were'} left untouched.`;
      chooser.append(note);
    }

    submitExisting.addEventListener('click', () => void submitExistingTarget());
    const newGuide = makeButton('New Guide', { onClick: () => renderNewView() });
    const cancel = makeButton('Cancel', { onClick: () => closeChooser({ focusOpener: true }) });
    const actions = document.createElement('div');
    actions.className = 'guide-chooser-actions';
    actions.append(submitExisting, newGuide, cancel);
    chooser.append(chooserErrorSlot(), actions);
    // Menu convention: focus moves into the opened panel.
    const firstTarget = chooser.querySelector('.guide-chooser-target');
    (firstTarget ?? newGuide).focus();
  }

  function renderNewView() {
    chooserMode = 'new';
    selectedTargetId = null;
    chooser.replaceChildren();
    const label = document.createElement('label');
    label.className = 'guide-chooser-label';
    label.textContent = 'Guide title (required)';
    const input = document.createElement('input');
    input.className = 'guide-chooser-input';
    input.type = 'text';
    input.maxLength = 200;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', 'Guide title (required)');
    label.append(input);
    const fieldError = document.createElement('p');
    fieldError.className = 'guide-chooser-error';
    fieldError.setAttribute('role', 'alert');
    fieldError.hidden = true;
    const submit = makeButton('Create Guide and Add Step', { primary: true, disabled: true });
    submit.addEventListener('click', () => void submitNewGuide());
    const back = makeButton('Back', { onClick: () => void loadListView() });
    const cancel = makeButton('Cancel', { onClick: () => closeChooser({ focusOpener: true }) });
    const actions = document.createElement('div');
    actions.className = 'guide-chooser-actions';
    actions.append(submit, back, cancel);
    input.addEventListener('input', () => {
      fieldError.hidden = true;
      submit.disabled = !canSubmitGuideTitle(input.value);
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !submit.disabled) {
        event.preventDefault();
        void submitNewGuide();
      }
    });
    chooser.append(chooserTitle('New Guide'), label, fieldError, chooserErrorSlot(), actions);
    newForm = { input, submit, fieldError };
    input.focus();
  }

  /** Fresh target list on every open: renderable guides sorted by recency. */
  async function loadListView() {
    chooserMode = 'list';
    selectedTargetId = null;
    newForm = null;
    renderChooserLoading();
    try {
      const records = await withStore((store) => store.listGuides());
      if (!chooserOpen || chooserMode !== 'list') return; // closed while loading
      const { targets, unusableCount } = selectableChooserGuides(records);
      renderListView(targets, unusableCount);
    } catch {
      if (!chooserOpen || chooserMode !== 'list') return;
      renderChooserLoadError();
    }
  }

  async function openChooser() {
    if (saving || chooserOpen) return;
    try { closeEditorPanels(); } catch { /* editor panels are best-effort */ }
    setChooserOpen(true);
    await loadListView();
  }

  async function submitExistingTarget() {
    const targetId = selectedTargetId;
    if (saving || !targetId || !chooserOpen || chooserMode !== 'list') return;
    saving = true;
    setChooserBusy(true);
    const submit = chooser.querySelector('.guide-chooser-actions .btn-primary');
    if (submit) submit.textContent = ADD_BUSY_TEXT;
    try {
      // Payload first, then the fresh-revision addStep: a live-read failure
      // writes nothing, and only the CURRENT revision is ever offered.
      const payload = await buildStepPayload();
      const result = await withStore(async (store) => {
        const latestGuide = await readFreshTarget(store, targetId);
        return store.addStep(targetId, payload, latestGuide.revision);
      });
      const savedGuideId = result.guide.id;
      const savedStepId = result.step.id;
      setChooserOpen(false);
      await afterPersist(savedGuideId, savedStepId);
    } catch (error) {
      await handleChooserSubmitError(error, targetId);
    } finally {
      saving = false;
      if (chooserOpen && chooserMode === 'list') {
        setChooserBusy(false);
        const retry = chooser.querySelector('.guide-chooser-actions .btn-primary');
        if (retry) {
          retry.textContent = RETRY_TEXT;
          retry.focus();
        }
      }
    }
  }

  async function submitNewGuide() {
    const form = newForm;
    if (saving || !chooserOpen || chooserMode !== 'new' || !form) return;
    const rawTitle = form.input.value;
    let title;
    try {
      title = normalizeGuideTitle(rawTitle);
    } catch (error) {
      form.fieldError.textContent = error?.code === GUIDE_ERROR.TEXT_TOO_LONG ? error.message : 'Guide title is required.';
      form.fieldError.hidden = false;
      form.input.focus();
      return;
    }
    saving = true;
    setChooserBusy(true);
    form.fieldError.hidden = true;
    form.submit.textContent = CREATE_BUSY_TEXT;
    let attempted = false;
    try {
      // Payload BEFORE the store call: a live-read/serialize/thumbnail
      // failure writes nothing, and the single-transaction create cannot
      // leave an empty guide behind.
      const payload = await buildStepPayload();
      attempted = true;
      const result = await withStore((store) => store.createGuideWithStep({ title }, payload));
      const savedGuideId = result.guide.id;
      const savedStepId = result.step.id;
      setChooserOpen(false);
      // The new guide is NOT activated: changing the Active Guide stays an
      // explicit action, so the session is untouched here by design.
      await afterPersist(savedGuideId, savedStepId);
    } catch (error) {
      if (!attempted && (error?.code === GUIDE_ERROR.GUIDE_TITLE_REQUIRED || error?.code === GUIDE_ERROR.TEXT_TOO_LONG)) {
        form.fieldError.textContent = error.code === GUIDE_ERROR.TEXT_TOO_LONG ? error.message : 'Guide title is required.';
        form.fieldError.hidden = false;
        form.input.focus();
      } else {
        await handleChooserSubmitError(error, null);
      }
    } finally {
      saving = false;
      if (chooserOpen && chooserMode === 'new' && newForm) {
        setChooserBusy(false);
        if (attempted) {
          newForm.submit.textContent = RETRY_TEXT;
          newForm.submit.focus();
        } else {
          newForm.submit.textContent = 'Create Guide and Add Step';
          newForm.submit.disabled = !canSubmitGuideTitle(newForm.input.value);
        }
      }
    }
  }

  /**
   * Chooser submit failures keep the editor fully usable. A missing target
   * clears the session ONLY when the vanished guide is itself the Active
   * Guide (the existing Slice-B stale rule); any other target leaves the
   * session untouched. Nothing is ever rolled back after a persist.
   */
  async function handleChooserSubmitError(error, targetId) {
    if (error?.code === GUIDE_ERROR.GUIDE_NOT_FOUND) {
      if (targetId !== null && targetId === activeGuideId) {
        try {
          const { clearActiveGuide } = await import('../guide/guide-session.js');
          await clearActiveGuide();
        } catch { /* best-effort */ }
        activeGuideId = null;
        setChooserOpen(false);
        showStatus(saveAsStepErrorView(error).message, { urgent: true });
        return;
      }
      showChooserError('This guide no longer exists.');
      // The list is stale (a target vanished): refresh so the user can pick
      // again without reopening the chooser; the notice survives the refresh.
      try {
        const records = await withStore((store) => store.listGuides());
        if (!chooserOpen) return;
        const { targets, unusableCount } = selectableChooserGuides(records);
        renderListView(targets, unusableCount);
        showChooserError('This guide no longer exists.');
      } catch { /* the inline error already explains the state */ }
      return;
    }
    const view = saveAsStepErrorView(error);
    showChooserError(view.kind === 'conflict' ? 'This guide changed while saving.' : view.message);
  }

  addButton.setAttribute('aria-controls', 'guide-chooser');
  addButton.setAttribute('aria-expanded', 'false');
  addButton.addEventListener('click', () => {
    if (chooserOpen) closeChooser();
    else void openChooser();
  });
  // Menu keyboard contract mirrored: ArrowDown on the closed trigger opens
  // and focuses the panel; Escape closes and restores trigger focus.
  addButton.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' && !chooserOpen) {
      event.preventDefault();
      void openChooser();
    } else if (event.key === 'Escape' && chooserOpen) {
      event.preventDefault();
      closeChooser({ focusOpener: true });
    }
  });
  chooser.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closeChooser({ focusOpener: true });
  });
  // Outside-click follows the editor menu convention: close, no focus move.
  document.addEventListener('pointerdown', (event) => {
    if (!chooserOpen) return;
    if (event.target.closest?.('#guide-chooser') || addButton.contains?.(event.target)) return;
    closeChooser();
  }, true);
  try { registerGuidePanelCloser(() => closeChooser()); } catch { /* optional seam */ }

  // Fail-open initialization: the editor is already fully functional when
  // this runs; any failure here only degrades the guide controls.
  (async () => {
    try {
      const context = await readActiveGuideContext();
      if (context.kind === 'active') {
        activeGuideId = context.guideId;
        showActiveContext(context.title);
      } else if (context.kind === 'stale') {
        try {
          const { clearActiveGuide } = await import('../guide/guide-session.js');
          await clearActiveGuide();
        } catch { /* best-effort */ }
        showAddOnly(); // no Save as Step; Add to Guide still works (Slice C)
      } else {
        showAddOnly(); // no active guide: capture-first Add to Guide
      }
    } catch {
      showStatus('Guide actions unavailable');
    }
  })();

  saveButton.addEventListener('click', onSaveClick);
}
