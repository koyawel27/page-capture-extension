// Guide Workspace view (M-G2): header (Back, editable title, autosave status,
// disabled Preview, Delete guide), description field, structural empty Steps
// sidebar, and the empty main panel. Capture Next Step is intentionally ABSENT
// until M-G3 (locked scope: no dead controls).
//
// Autosave (Correction 2): title and description share ONE guide autosave
// channel; the send boundary reads the latest input values plus the live
// known revision (never a stale input-event payload), so rapid sequential
// edits in this tab cannot false-conflict while another tab's stale write
// still does. Undo/redo-free text editing; one guide-record channel.

import { createAutosaveCoordinator } from '../autosave.js';
import { buildMyGuidesUrl } from '../guide-nav.js';
import { autosaveStatusView, createAutosaveStatusPresenter, createGuideAutosaveChannel } from '../guide-ui.js';

const CONFLICT_TEXT = 'This guide changed in another PageCapture tab. Reload to continue.';
const SAVED_FLASH_MS = 1600;

function el(tag, props = {}, children = []) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') element.className = value;
    else if (key === 'text') element.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') element.addEventListener(key.slice(2), value);
    else if (value !== undefined && value !== null) element.setAttribute(key, value);
  }
  for (const child of children) if (child) element.append(child);
  return element;
}

export function renderWorkspace({ store, section, topbarActions, navigate, guide }) {
  section.replaceChildren();
  topbarActions.replaceChildren();

  const guideId = guide.id;
  let knownRevision = guide.revision;
  let deleted = false;

  // ---- Header controls ----------------------------------------------------

  const backButton = el('button', {
    class: 'btn',
    type: 'button',
    text: 'Back to My Guides',
    onclick: () => navigate(buildMyGuidesUrl()),
  });
  const titleInput = el('input', {
    type: 'text',
    id: 'workspace-guide-title',
    maxlength: '200',
    autocomplete: 'off',
    value: guide.title,
    'aria-label': 'Guide title',
  });
  const descriptionInput = el('textarea', {
    id: 'workspace-guide-description',
    maxlength: '10000',
    'aria-label': 'Guide description',
    rows: '3',
    placeholder: 'What is this guide for? (optional)',
  });
  descriptionInput.value = guide.description;
  const autosaveStatus = el('p', { class: 'autosave-status', role: 'status', hidden: true });
  const previewButton = el('button', {
    class: 'btn',
    type: 'button',
    text: 'Preview',
    disabled: true,
    'aria-label': 'Preview becomes available once the guide has steps',
    title: 'Preview becomes available once the guide has steps',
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
    knownRevision = fresh.revision;
    conflictBanner.hidden = true;
    coordinator.retry('guide'); // clears the blocked status; no pending write exists
    renderStatus('clean');
  }

  function showDeletedElsewhere() {
    deleted = true;
    conflictBanner.replaceChildren(
      el('p', { text: 'This guide was deleted in another PageCapture tab.', style: 'margin:0;' }),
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
  }

  // ---- Autosave (Correction 2 send-time channel) ---------------------------

  let knownText = { title: guide.title, description: guide.description };
  const channel = createGuideAutosaveChannel({
    rename: (text, expectedRevision) => store.renameGuide(guideId, text, expectedRevision),
    getLatestText: () => ({
      title: titleInput.value,
      description: descriptionInput.value,
    }),
    getRevision: () => knownRevision,
    onCommitted: (record) => {
      knownRevision = record.revision;
      knownText = { title: record.title, description: record.description };
    },
  });
  const coordinator = createAutosaveCoordinator({
    write: channel.write,
    onStatus: (event) => {
      if (deleted) return;
      if (event.status === 'conflict') {
        renderStatus('conflict');
        showConflictBanner();
        return;
      }
      renderStatus(event.status);
    },
  });

  // Presentation policy: real coordinator events in, visible pill out. The
  // presenter holds "Saved locally ✓" through the coordinator's immediate
  // `clean` event for the accepted dwell (owner-defect fix) — no synthetic
  // states, no arbitrary write-delay fakery.
  const statusPresenter = createAutosaveStatusPresenter({ flashMs: SAVED_FLASH_MS });
  function renderStatus(status) {
    const view = statusPresenter.handle(status);
    autosaveStatus.textContent = view.text;
    autosaveStatus.className = `autosave-status${view.kind === 'hidden' ? '' : ` kind-${view.kind}`}`;
    autosaveStatus.hidden = view.kind === 'hidden';
    autosaveStatus.dataset.kind = view.kind;
  }

  function onFieldInput() {
    if (deleted) return;
    // Title and description are one guide-record channel; the payload passed
    // here is intentionally ignored by the send-time channel (Correction 2).
    coordinator.submit('guide', { value: null, expectedRevision: knownRevision });
  }
  titleInput.addEventListener('input', onFieldInput);
  descriptionInput.addEventListener('input', onFieldInput);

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

  // ---- Assembly ---------------------------------------------------------------

  const headerActions = el('div', { class: 'guide-actions' }, [deleteButton]);
  const sidebarToggle = el('button', {
    class: 'btn toggle-sidebar',
    type: 'button',
    text: 'Steps',
    'aria-expanded': 'false',
    'aria-controls': 'steps-sidebar',
  });
  sidebarToggle.addEventListener('click', () => {
    const open = sidebar.classList.toggle('sidebar-open');
    sidebarToggle.setAttribute('aria-expanded', String(open));
  });

  const sidebar = el('nav', { class: 'steps-sidebar', id: 'steps-sidebar', 'aria-label': 'Steps' }, [
    el('h2', { text: 'Steps' }),
    el('p', { class: 'muted', text: 'No steps yet. Capturing steps into this guide arrives with the next update.' }),
  ]);

  const main = el('div', { class: 'workspace-main' }, [
    el('div', { class: 'empty-state' }, [
      el('strong', { text: 'This guide has no steps yet' }),
      el('span', { text: 'Capture your first screenshot step to begin. Step capture arrives with the next update.' }),
    ]),
  ]);

  section.append(
    el('div', { class: 'workspace-header' }, [
      backButton,
      el('div', { class: 'field workspace-title-field' }, [
        el('label', { class: 'field-label', for: 'workspace-guide-title', text: 'Guide title' }),
        titleInput,
      ]),
      autosaveStatus,
      sidebarToggle,
      previewButton,
      headerActions,
    ]),
    conflictBanner,
    deleteFailure,
    el('div', { class: 'field workspace-description' }, [
      el('label', { class: 'field-label', for: 'workspace-guide-description', text: 'Description (optional)' }),
      descriptionInput,
    ]),
    el('div', { class: 'workspace-grid' }, [sidebar, main]),
  );

  const handle = {
    /** Called by the router after the section is unhidden (focus() is a
     * no-op inside a display:none subtree). */
    focus() {
      titleInput.focus();
    },
    /** Flush pending writes; refuse to leave while a conflict/failed write is
     * unresolved (the visible state tells the user what to do). */
    async dispose() {
      if (deleted) return true;
      const outcomes = await coordinator.flush();
      const blocked = outcomes.find((outcome) => outcome.conflict || !outcome.ok);
      if (blocked) {
        const finalStatus = coordinator.state('guide');
        renderStatus(finalStatus.status);
        if (finalStatus.status === 'conflict') showConflictBanner();
        return false;
      }
      coordinator.dispose();
      return true;
    },
  };
  return handle;
}
