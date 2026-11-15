// Shared Guide chrome helpers (Workbench direction): local inline SVG icons,
// the Tall brand mark, and the Edit / Preview view switch used by the Workspace
// and Preview top bars. Presentation only: no navigation, storage or guard
// logic lives here. The switch only ARRANGES the existing Preview entry button
// (Workspace) and the existing Back-to-workspace button (Preview); it never
// navigates by itself, so the flush/conflict guards stay the router's.
//
// Icon family: 16-unit grid, 1.5 stroke, round caps, currentColor (the same
// family the editor and popup use). Icons are decorative (aria-hidden); every
// control keeps its own accessible name.

const SVG_NS = 'http://www.w3.org/2000/svg';

const ICONS = {
  plus: ['M8 3.25v9.5M3.25 8h9.5'],
  close: ['M4 4l8 8M12 4l-8 8'],
  'arrow-left': ['M13 8H3.25M7.25 4L3.25 8l4 4'],
  back: ['M9.5 3.5L5 8l4.5 4.5'],
  trash: ['M3 4.5h10M6.2 4.5V3h3.6v1.5M4.3 4.5l.6 8.5h6.2l.6-8.5'],
  pencil: ['M3 13l.55-2.9 7.35-7.35a1.25 1.25 0 0 1 1.77 0l.58.58a1.25 1.25 0 0 1 0 1.77L5.9 12.45z', 'M9.6 4.1l2.3 2.3'],
  eye: ['M1.5 8S4 3.6 8 3.6 14.5 8 14.5 8 12 12.4 8 12.4 1.5 8 1.5 8z'],
  printer: ['M4.5 6V2.5h7V6', 'M4.5 11.5H2.75a.75.75 0 0 1-.75-.75v-3.5A.75.75 0 0 1 2.75 6.5h10.5a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-.75.75H11.5', 'M4.5 9.25h7v4.25h-7z'],
  camera: ['M2 5.25h2.6l1.1-1.75h4.6l1.1 1.75H14a.5.5 0 0 1 .5.5v6.75a.5.5 0 0 1-.5.5H2a.5.5 0 0 1-.5-.5V5.75a.5.5 0 0 1 .5-.5z'],
  list: ['M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01'],
  image: ['M2 3.25h12v9.5H2z', 'M2 11l3.5-3.5L8.5 10.5l2-2L14 12'],
};

/** @param {keyof typeof ICONS | 'dots' | 'more'} name ('more' = horizontal) */
export function icon(name, { size = 16 } = {}) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', 'icon');
  if (name === 'dots' || name === 'more') {
    for (const pos of [3.5, 8, 12.5]) {
      const dot = document.createElementNS(SVG_NS, 'circle');
      dot.setAttribute('cx', name === 'more' ? String(pos) : '8');
      dot.setAttribute('cy', name === 'more' ? '8' : String(pos));
      dot.setAttribute('r', '1.2');
      dot.setAttribute('fill', 'currentColor');
      svg.append(dot);
    }
    return svg;
  }
  const group = document.createElementNS(SVG_NS, 'g');
  group.setAttribute('fill', 'none');
  group.setAttribute('stroke', 'currentColor');
  group.setAttribute('stroke-width', '1.5');
  group.setAttribute('stroke-linecap', 'round');
  group.setAttribute('stroke-linejoin', 'round');
  for (const d of ICONS[name] ?? []) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    group.append(path);
  }
  if (name === 'eye') {
    const pupil = document.createElementNS(SVG_NS, 'circle');
    pupil.setAttribute('cx', '8');
    pupil.setAttribute('cy', '8');
    pupil.setAttribute('r', '1.9');
    group.append(pupil);
  }
  if (name === 'camera') {
    const lens = document.createElementNS(SVG_NS, 'circle');
    lens.setAttribute('cx', '8');
    lens.setAttribute('cy', '8.9');
    lens.setAttribute('r', '2.1');
    group.append(lens);
  }
  svg.append(group);
  return svg;
}

/** Build a button label as [icon, text] so setting the label never drops the
 * icon and textContent stays exactly the label (E2E and AT read the text). */
export function setButtonContent(button, iconName, text) {
  const nodes = [];
  if (iconName) nodes.push(icon(iconName));
  const label = document.createElement('span');
  label.className = 'btn-label';
  label.textContent = text;
  nodes.push(label);
  button.replaceChildren(...nodes);
}

/** The existing Tall brand (same wordmark the top bar always showed), for the
 * view-owned chrome bars that replace the shared top bar in Workspace and
 * Preview. Decorative duplicate of the page brand: not a control. */
export function brandMark() {
  const brand = document.createElement('span');
  brand.className = 'brand';
  const name = document.createElement('span');
  name.className = 'brand-name';
  name.append('Tall ');
  const sub = document.createElement('span');
  sub.className = 'brand-sub';
  sub.textContent = 'Guides';
  name.append(sub);
  brand.append(name);
  return brand;
}

/** The current-view marker of the Edit / Preview switch. */
export function currentViewItem(label, iconName) {
  const item = document.createElement('span');
  item.className = 'view-switch-item is-current';
  item.setAttribute('aria-current', 'page');
  item.append(icon(iconName, { size: 14 }));
  const text = document.createElement('span');
  text.className = 'btn-label';
  text.textContent = label;
  item.append(text);
  return item;
}

/** The back-arrow "Guides" button at the start of the Workspace and Preview
 * bars (hybrid finish, D066). Visible text is the short "Guides"; the
 * accessible name and tooltip stay "Back to My Guides". The caller supplies
 * the navigation handler (the router's navigate()), so no guard lives here. */
export function backToGuidesButton(onclick) {
  const button = document.createElement('button');
  button.className = 'btn crumb';
  button.type = 'button';
  button.title = 'Back to My Guides';
  button.setAttribute('aria-label', 'Back to My Guides');
  button.append(icon('back', { size: 14 }));
  const label = document.createElement('span');
  label.className = 'btn-label';
  label.textContent = 'Guides';
  button.append(label);
  button.addEventListener('click', onclick);
  return button;
}

/** Wrap the two switch items (existing button + current marker, in visual
 * order) in the shared group. */
export function viewSwitch(items) {
  const group = document.createElement('div');
  group.className = 'view-switch';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', 'Guide view');
  group.append(...items);
  return group;
}
