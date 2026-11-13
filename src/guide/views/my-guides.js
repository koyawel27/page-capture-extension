// My Guides view (M-G2): guide list, inline New Guide form, per-guide delete,
// Delete All Local Guides, empty state, and Correction 3's malformed-record
// visibility (corrupt records stay visible with Delete-only recovery;
// unreadable records show a storage-data warning and are never touched).
// All dynamic text is set via textContent — no HTML injection surface.

import { createGuideRecord, GUIDE_ERROR } from '../guide-domain.js';
import { buildWorkspaceUrl } from '../guide-nav.js';
import { icon, setButtonContent } from '../guide-chrome.js';
import { classifyGuideRecords, coverStepId, formatUpdatedDate, sortGuidesByUpdatedDesc } from '../guide-ui.js';

const CONFIRM_DELETE_ALL_PREFIX = 'Delete all ';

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

function inlineConfirm({ label, confirmLabel, onConfirm, danger = true }) {
  const container = el('span', { class: 'guide-actions' });
  const arm = el('button', { class: `btn${danger ? ' btn-danger' : ''}`, type: 'button', text: label });
  let confirmButton = null;
  arm.addEventListener('click', () => {
    confirmButton = el('button', {
      class: `btn${danger ? ' btn-danger is-confirm' : ''}`,
      type: 'button',
      text: confirmLabel,
      onclick: () => onConfirm(),
    });
    const cancel = el('button', {
      class: 'btn',
      type: 'button',
      text: 'Cancel',
      onclick: () => {
        container.replaceChildren(arm);
        arm.focus();
      },
    });
    container.replaceChildren(confirmButton, cancel);
    confirmButton.focus();
  });
  container.append(arm);
  return container;
}

export function renderMyGuides({ store, section, topbarActions, navigate, staleNotice = null }) {
  section.replaceChildren();
  topbarActions.replaceChildren();

  let creating = false;

  const heading = el('h1', { class: 'view-heading', text: 'My Guides' });
  const staleNoticeElement = staleNotice ? el('p', { class: 'notice', role: 'status', text: staleNotice }) : null;
  const listElement = el('div', { class: 'guide-list stack' });
  const formCard = el('div', { class: 'card', hidden: true });

  // ---- New Guide inline form (locked correction: title is required) ----
  const titleInput = el('input', { type: 'text', id: 'new-guide-title', maxlength: '200', autocomplete: 'off' });
  const descriptionInput = el('textarea', { id: 'new-guide-description', maxlength: '10000' });
  const titleError = el('p', { class: 'field-error', hidden: true });
  const createError = el('p', { class: 'field-error', hidden: true });
  const createButton = el('button', { class: 'btn btn-primary', type: 'button', text: 'Create guide', disabled: true });
  const cancelButton = el('button', { class: 'btn', type: 'button', text: 'Cancel' });
  const newGuideButton = el('button', { class: 'btn btn-primary', type: 'button' });
  setButtonContent(newGuideButton, 'plus', 'New Guide');
  // The topbar New Guide is the one brass action while the library has
  // guides; in the empty state the in-page CTA takes that role (CSS keys off
  // this hook so the topbar button stays present for existing flows).
  function setLibraryState(state) {
    document.body.dataset.guideLibrary = state;
  }
  setLibraryState('loading');

  function syncCreateState() {
    titleError.hidden = true;
    createButton.disabled = titleInput.value.trim().length === 0;
  }
  titleInput.addEventListener('input', syncCreateState);
  titleInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') createButton.click();
    if (event.key === 'Escape') cancelButton.click();
  });
  descriptionInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') cancelButton.click();
  });

  cancelButton.addEventListener('click', () => {
    hideForm();
    newGuideButton.focus();
  });

  createButton.addEventListener('click', async () => {
    titleError.hidden = true;
    createError.hidden = true;
    try {
      const guide = await store.createGuide({ title: titleInput.value, description: descriptionInput.value });
      try { navigator.storage?.persist?.(); } catch { /* optional hardening only */ }
      hideForm();
      await navigate(buildWorkspaceUrl(guide.id));
    } catch (error) {
      if (error?.code === GUIDE_ERROR.GUIDE_TITLE_REQUIRED || error?.code === GUIDE_ERROR.TEXT_TOO_LONG) {
        titleError.textContent = error.code === GUIDE_ERROR.TEXT_TOO_LONG ? error.message : 'Guide title is required.';
        titleError.hidden = false;
      } else {
        createError.textContent = 'The guide could not be created. Please try again.';
        createError.hidden = false;
      }
    }
  });

  newGuideButton.addEventListener('click', () => {
    creating = !creating;
    if (creating) showForm();
    else hideForm();
  });

  function showForm() {
    creating = true;
    formCard.hidden = false;
    titleInput.value = '';
    descriptionInput.value = '';
    titleError.hidden = true;
    createError.hidden = true;
    createButton.disabled = true;
    setButtonContent(newGuideButton, 'close', 'Hide form');
    titleInput.focus();
  }

  function hideForm() {
    creating = false;
    formCard.hidden = true;
    setButtonContent(newGuideButton, 'plus', 'New Guide');
  }

  formCard.append(
    el('div', { class: 'stack' }, [
      el('div', { class: 'field' }, [
        el('label', { class: 'field-label', for: 'new-guide-title', text: 'Guide title (required)' }),
        titleInput,
        titleError,
      ]),
      el('div', { class: 'field' }, [
        el('label', { class: 'field-label', for: 'new-guide-description', text: 'Description (optional)' }),
        descriptionInput,
      ]),
      el('div', { class: 'form-actions' }, [createButton, cancelButton, createError]),
    ]),
  );

  // ---- List rendering ------------------------------------------------------

  function renderableCard(guide) {
    const open = () => navigate(buildWorkspaceUrl(guide.id));
    const coverUrl = coverUrls.get(guide.id);
    // The cover sits on a mat so white and near-black captures both separate
    // from the card; the image keeps its own hairline + soft shadow (CSS).
    return el('div', { class: 'card guide-row' }, [
      el('span', { class: 'guide-cover', 'aria-hidden': coverUrl ? null : 'true' }, [
        coverUrl
          ? el('img', { class: 'guide-thumb', src: coverUrl, alt: '' })
          : el('span', { class: 'guide-thumb is-empty' }, [icon('image', { size: 20 })]),
      ]),
      el('span', { class: 'guide-meta' }, [
        el('span', { class: 'guide-title', text: guide.title }),
        el('span', { class: 'guide-sub', text: `Updated ${formatUpdatedDate(guide.updatedAt)} · ${guide.stepOrder.length} step${guide.stepOrder.length === 1 ? '' : 's'}` }),
      ]),
      el('div', { class: 'guide-card-footer' }, [
        el('span', { class: 'guide-actions' }, [
          el('button', { class: 'btn', type: 'button', text: 'Open', onclick: open }),
        ]),
        inlineConfirm({
          label: 'Delete',
          confirmLabel: 'Delete guide',
          onConfirm: async () => {
            try {
              await store.deleteGuide(guide.id);
              await clearActiveGuideFor(guide.id);
              await refresh();
            } catch (error) {
              showDeleteFailure(error);
            }
          },
        }),
      ]),
    ]);
  }

  function corruptCard(record) {
    return el('div', { class: 'card guide-row is-corrupt' }, [
      el('span', { class: 'guide-meta' }, [
        el('span', { class: 'guide-title', text: 'This guide could not be loaded' }),
        el('span', { class: 'guide-sub', text: 'Its saved data appears to be damaged. It was left untouched; you can delete it to recover the space.' }),
      ]),
      el('div', { class: 'guide-card-footer' }, [
        inlineConfirm({
          label: 'Delete',
          confirmLabel: 'Delete damaged guide',
          onConfirm: async () => {
            try {
              await store.deleteGuide(record.id);
              await clearActiveGuideFor(record.id);
              await refresh();
            } catch (error) {
              showDeleteFailure(error);
            }
          },
        }),
      ]),
    ]);
  }

  function unreadableCard() {
    return el('div', { class: 'card guide-row is-unreadable' }, [
      el('span', { class: 'guide-meta' }, [
        el('span', { class: 'guide-title', text: 'Unreadable local guide data was found' }),
        el('span', { class: 'guide-sub', text: 'A saved record could not be identified. Tall left it untouched — no data was changed or removed.' }),
      ]),
    ]);
  }

  function showDeleteFailure(error) {
    const failure = el('p', { class: 'field-error', role: 'alert', text: `The guide could not be deleted (${error?.code ?? 'unknown error'}). Please try again.` });
    section.prepend(failure);
    setTimeout(() => failure.remove(), 6000);
  }

  async function clearActiveGuideFor(guideId) {
    try {
      const { getActiveGuide, clearActiveGuide } = await import('../guide-session.js');
      const active = await getActiveGuide();
      if (active?.guideId === guideId) await clearActiveGuide();
    } catch {
      /* session cleanup is best-effort; consumers validate stale IDs */
    }
  }

  // Cover thumbnails (M-G3): the first ordered step's stored thumbnail.
  // Object URLs are tracked and revoked on every refresh/dispose; any
  // missing/zero-step/malformed case falls back to the existing placeholder.
  const coverUrls = new Map(); // guideId -> object URL

  function revokeCoverUrls() {
    for (const url of coverUrls.values()) URL.revokeObjectURL(url);
    coverUrls.clear();
  }

  async function loadCovers(renderable) {
    revokeCoverUrls();
    await Promise.all(renderable.map(async (guide) => {
      try {
        const firstStepId = coverStepId(guide);
        if (!firstStepId) return;
        const thumb = await store.getThumbnail(firstStepId);
        if (thumb?.thumb) coverUrls.set(guide.id, URL.createObjectURL(thumb.thumb));
      } catch { /* cover falls back to the placeholder */ }
    }));
  }

  function emptyStateCta() {
    const cta = el('button', { class: 'btn btn-primary', type: 'button', onclick: () => showForm() });
    setButtonContent(cta, 'plus', 'New Guide');
    return cta;
  }

  async function refresh() {
    let records;
    try {
      records = await store.listGuides();
    } catch (error) {
      // A failed read is a visible failure state, never a silent empty list.
      listElement.replaceChildren(
        el('div', { class: 'card empty-state', role: 'alert' }, [
          el('strong', { text: 'Guides could not be loaded' }),
          el('span', { text: `Your saved guides were not modified (${error?.code ?? 'unknown error'}).` }),
          el('button', { class: 'btn', type: 'button', text: 'Retry', onclick: () => refresh() }),
        ]),
      );
      topbarActions.replaceChildren(newGuideButton);
      libraryFooter.hidden = true;
      libraryFooter.replaceChildren();
      setLibraryState('populated');
      return;
    }
    const { renderable, corrupt, unreadable } = classifyGuideRecords(records);
    await loadCovers(renderable);
    listElement.replaceChildren();
    setLibraryState(records.length === 0 ? 'empty' : 'populated');

    if (records.length === 0) {
      listElement.append(
        el('div', { class: 'card empty-state' }, [
          el('strong', { text: 'No guides yet' }),
          el('span', { text: 'Create a guide, then capture screenshots into it as steps. Everything stays on this device.' }),
          emptyStateCta(),
        ]),
      );
    } else {
      for (const guide of sortGuidesByUpdatedDesc(renderable)) listElement.append(renderableCard(guide));
      for (const record of corrupt) listElement.append(corruptCard(record));
      for (let index = 0; index < unreadable.length; index += 1) listElement.append(unreadableCard());
    }

    // Topbar rebuild must PRESERVE the New Guide control (it lives here for
    // non-empty lists; the empty state has its own CTA). Delete All Local
    // Guides now lives in a quiet footer row at the bottom of the library,
    // apart from the create action; same element classes, label and
    // confirmation flow. It exists only when at least one record exists.
    topbarActions.replaceChildren(newGuideButton);
    libraryFooter.replaceChildren();
    if (records.length > 0) {
      const count = records.length;
      libraryFooter.append(
        el('p', { class: 'library-footer-note', text: 'Guides are saved only on this device, in this browser profile.' }),
        inlineConfirm({
          label: 'Delete All Local Guides',
          confirmLabel: `${CONFIRM_DELETE_ALL_PREFIX}${count} guide${count === 1 ? '' : 's'}?`,
          onConfirm: async () => {
            try {
              await store.deleteAllGuides();
              await clearAllActiveGuideSession();
              await refresh();
            } catch (error) {
              showDeleteFailure(error);
            }
          },
        }),
      );
      libraryFooter.hidden = false;
    } else {
      libraryFooter.hidden = true;
    }
    if (!creating) setButtonContent(newGuideButton, 'plus', 'New Guide');
  }

  async function clearAllActiveGuideSession() {
    try {
      const { getActiveGuide, clearActiveGuide } = await import('../guide-session.js');
      if (await getActiveGuide()) await clearActiveGuide();
    } catch {
      /* best-effort; consumers validate stale IDs */
    }
  }

  // ---- Assemble -------------------------------------------------------------

  const libraryFooter = el('div', { class: 'library-footer', hidden: true });
  topbarActions.append(newGuideButton);
  section.append(
    heading,
    ...(staleNoticeElement ? [staleNoticeElement] : []),
    formCard,
    listElement,
    libraryFooter,
  );

  const handle = {
    async dispose() {
      revokeCoverUrls(); // My Guides holds no unsaved state
      delete document.body.dataset.guideLibrary;
      return true;
    },
  };

  refresh();
  return handle;
}
