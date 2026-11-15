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

/**
 * Inline destructive confirmation. Default: an arm button (`label`) that swaps
 * to [confirm, Cancel]. With `label` omitted the container starts empty and is
 * armed from outside through `container.startConfirm()` (the per-guide menu's
 * Delete item). `onCancel` runs after Cancel restores the idle state.
 */
function inlineConfirm({ label = null, confirmLabel, onConfirm, danger = true, onCancel = null }) {
  const container = el('span', { class: 'guide-actions' });
  const arm = label ? el('button', { class: `btn${danger ? ' btn-danger' : ''}`, type: 'button', text: label }) : null;
  let confirmButton = null;
  function startConfirm() {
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
        if (arm) container.replaceChildren(arm);
        else container.replaceChildren();
        container.classList.remove('is-armed');
        if (onCancel) onCancel();
        else arm?.focus();
      },
    });
    container.classList.add('is-armed');
    container.replaceChildren(confirmButton, cancel);
    confirmButton.focus();
  }
  container.startConfirm = startConfirm;
  if (arm) {
    arm.addEventListener('click', startConfirm);
    container.append(arm);
  }
  return container;
}

export function renderMyGuides({ store, section, topbarActions, navigate, staleNotice = null }) {
  section.replaceChildren();
  topbarActions.replaceChildren();

  let creating = false;

  const heading = el('h1', { class: 'view-heading', text: 'My Guides', tabindex: '-1' });
  // Guide count beside the heading (hybrid finish): a sibling, so the h1 text
  // stays exactly "My Guides".
  const countElement = el('span', { class: 'view-count', hidden: true });
  const headRow = el('div', { class: 'view-head' }, [heading, countElement]);
  const staleNoticeElement = staleNotice ? el('p', { class: 'notice', role: 'status', text: staleNotice }) : null;
  const listElement = el('div', { class: 'guide-list' });
  const formCard = el('div', { class: 'guide-form', hidden: true });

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

  // ---- Per-guide actions menu ------------------------------------------------
  // A real menu button (aria-haspopup="menu" + aria-expanded) with Open and
  // Delete. One menu open at a time; Escape closes with focus back on the
  // opener; an outside pointerdown closes without moving focus; focus moves
  // to the first item on open; arrow keys / Home / End move between items.
  let openMenu = null; // { button, menu } while open
  function menuItems(menu) {
    return [...menu.querySelectorAll('[role="menuitem"]')].filter((item) => !item.disabled);
  }
  function closeMenu(returnFocus) {
    if (!openMenu) return;
    const { button, menu } = openMenu;
    openMenu = null;
    // Hiding the focused item must not leave focus on a hidden node.
    if (!returnFocus && menu.contains(document.activeElement)) document.activeElement.blur();
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (returnFocus) button.focus();
  }
  function openMenuFor(button, menu) {
    closeMenu(false);
    openMenu = { button, menu };
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    menuItems(menu)[0]?.focus();
  }
  function onDocumentPointerDown(event) {
    if (openMenu && !openMenu.button.parentElement.contains(event.target)) closeMenu(false);
  }
  function onDocumentKeyDown(event) {
    if (!openMenu) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu(true);
      return;
    }
    if (event.key === 'Tab') {
      // Leave the menu on its opener so Tab continues from there.
      closeMenu(true);
      return;
    }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      const items = menuItems(openMenu.menu);
      if (!items.length) return;
      event.preventDefault();
      const current = items.indexOf(document.activeElement);
      let next;
      if (event.key === 'Home') next = items[0];
      else if (event.key === 'End') next = items[items.length - 1];
      else if (event.key === 'ArrowDown') next = items[(current + 1) % items.length];
      else next = items[(current - 1 + items.length) % items.length];
      next.focus();
    }
  }
  document.addEventListener('pointerdown', onDocumentPointerDown);
  document.addEventListener('keydown', onDocumentKeyDown);

  /** A real link that opens the guide through the router's navigate(): plain
   * clicks navigate in place; modified/middle clicks keep the browser's own
   * open-in-new-tab behaviour. */
  function openLink(guide, props) {
    const url = buildWorkspaceUrl(guide.id);
    return el('a', {
      href: url,
      ...props,
      onclick: (event) => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        navigate(url);
      },
    });
  }

  /** After a delete the focus goes to the title of the tile that took the
   * deleted tile's place (or the new last tile); an empty library lands on
   * the heading. */
  function focusAfterDelete(index) {
    const tiles = [...listElement.querySelectorAll('.guide-row')];
    const target = tiles[Math.min(index, tiles.length - 1)]?.querySelector('a.guide-title');
    (target ?? heading).focus();
  }

  function renderableCard(guide) {
    const coverUrl = coverUrls.get(guide.id);
    const stepCount = guide.stepOrder.length;
    const menuId = `guide-menu-${guide.id}`;
    const menuButton = el('button', {
      class: 'btn guide-menu-button',
      type: 'button',
      'aria-label': `Actions for ${guide.title}`,
      'aria-haspopup': 'menu',
      'aria-expanded': 'false',
      'aria-controls': menuId,
    });
    menuButton.append(icon('more'));
    const openItem = el('button', {
      class: 'guide-menu-item',
      type: 'button',
      role: 'menuitem',
      text: 'Open',
      onclick: () => { closeMenu(false); navigate(buildWorkspaceUrl(guide.id)); },
    });
    const deleteItem = el('button', {
      class: 'guide-menu-item guide-menu-delete',
      type: 'button',
      role: 'menuitem',
      onclick: () => { closeMenu(false); confirmBox.startConfirm(); },
    });
    deleteItem.append(icon('trash', { size: 14 }), el('span', { text: 'Delete' }));
    const menu = el('div', { class: 'guide-menu', id: menuId, role: 'menu', 'aria-label': `Actions for ${guide.title}`, hidden: true }, [
      openItem,
      el('span', { class: 'guide-menu-separator', 'aria-hidden': 'true' }),
      deleteItem,
    ]);
    menuButton.addEventListener('click', () => {
      if (openMenu?.button === menuButton) closeMenu(false);
      else openMenuFor(menuButton, menu);
    });
    // Delete keeps the same inline confirmation (same confirm label), armed
    // from the menu and shown directly under the meta row of THIS tile.
    const confirmBox = inlineConfirm({
      confirmLabel: 'Delete guide',
      onCancel: () => menuButton.focus(),
      onConfirm: async () => {
        const index = [...listElement.querySelectorAll('.guide-row')].indexOf(tile);
        try {
          await store.deleteGuide(guide.id);
          await clearActiveGuideFor(guide.id);
          await refresh();
          focusAfterDelete(index);
        } catch (error) {
          showDeleteFailure(error);
        }
      },
    });
    confirmBox.classList.add('guide-confirm');
    // Cover (pointer target) and title (keyboard target) are two separate
    // real links: never nested, never inside another interactive element. The
    // cover stays focusable by script but out of the Tab order, so opening
    // costs one Tab stop per tile.
    const cover = openLink(guide, { class: 'guide-cover', 'aria-label': `Open ${guide.title}`, tabindex: '-1', draggable: 'false' });
    if (coverUrl) {
      cover.append(el('img', { class: 'guide-thumb', src: coverUrl, alt: '', draggable: 'false' }));
    } else {
      cover.classList.add('is-empty');
      cover.append(
        el('span', { class: 'guide-thumb is-empty' }, [icon('image', { size: 20 })]),
        el('span', { class: 'guide-cover-note', text: stepCount === 0 ? 'No steps yet' : 'No preview' }),
      );
    }
    const tile = el('div', { class: 'guide-row', role: 'listitem', dataset: { guideId: guide.id } }, [
      cover,
      el('div', { class: 'guide-row-head' }, [
        openLink(guide, { class: 'guide-title', text: guide.title }),
        el('span', { class: 'guide-menu-wrap' }, [menuButton, menu]),
      ]),
      el('span', { class: 'guide-sub', text: `Updated ${formatUpdatedDate(guide.updatedAt)} · ${stepCount} step${stepCount === 1 ? '' : 's'}` }),
      confirmBox,
    ]);
    return tile;
  }

  function corruptCard(record) {
    return el('div', { class: 'guide-row is-corrupt', role: 'listitem' }, [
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
    return el('div', { class: 'guide-row is-unreadable', role: 'listitem' }, [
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
        el('div', { class: 'empty-state', role: 'alert' }, [
          el('strong', { text: 'Guides could not be loaded' }),
          el('span', { text: `Your saved guides were not modified (${error?.code ?? 'unknown error'}).` }),
          el('button', { class: 'btn', type: 'button', text: 'Retry', onclick: () => refresh() }),
        ]),
      );
      topbarActions.replaceChildren(newGuideButton);
      libraryFooter.hidden = true;
      libraryFooter.replaceChildren();
      countElement.hidden = true;
      listElement.removeAttribute('role');
      setLibraryState('populated');
      return;
    }
    const { renderable, corrupt, unreadable } = classifyGuideRecords(records);
    await loadCovers(renderable);
    closeMenu(false);
    listElement.replaceChildren();
    setLibraryState(records.length === 0 ? 'empty' : 'populated');
    // Guide count beside the heading; nothing to count in the empty state.
    countElement.hidden = records.length === 0;
    countElement.textContent = String(records.length);
    countElement.setAttribute('aria-label', `${records.length} guide${records.length === 1 ? '' : 's'}`);
    if (records.length === 0) listElement.removeAttribute('role');
    else listElement.setAttribute('role', 'list');

    if (records.length === 0) {
      listElement.append(
        el('div', { class: 'empty-state' }, [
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
    headRow,
    ...(staleNoticeElement ? [staleNoticeElement] : []),
    formCard,
    listElement,
    libraryFooter,
  );

  const handle = {
    async dispose() {
      document.removeEventListener('pointerdown', onDocumentPointerDown);
      document.removeEventListener('keydown', onDocumentKeyDown);
      revokeCoverUrls(); // My Guides holds no unsaved state
      delete document.body.dataset.guideLibrary;
      return true;
    },
  };

  refresh();
  return handle;
}
