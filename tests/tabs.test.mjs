// Logic tests for tab editing/reorder + web-overlay priority — run via npm test.
import assert from 'node:assert';
import { validateState } from '../electron/stateValidation.ts';
import { applyTabOrder, moveTabBy, moveTabRelative } from '../src/utils/tabOrder.ts';
import { isOverlayOpen } from '../src/utils/overlay.ts';

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`ok - ${name}`); };

const baseState = (overrides = {}) => ({
  tabs: [
    { id: 'games', name: 'Games', icon: 'gamepad', kind: 'library' },
    { id: 'movies', name: 'Movies', icon: 'film', kind: 'library' },
    { id: 'web', name: 'Web', icon: 'globe', kind: 'web' },
    { id: 'iptv', name: 'IPTV', icon: 'antenna', kind: 'iptv' },
  ],
  subsections: [],
  items: [],
  recent: [],
  activeTabId: 'games',
  activeSubsectionId: null,
  sortMode: 'custom',
  display: {},
  trim: {},
  audio: {},
  ...overrides,
});

const NEW_ICONS = [
  'play', 'clapperboard', 'radio', 'podcast', 'book', 'newspaper', 'trophy',
  'star', 'heart', 'headphones', 'disc', 'camera', 'mic', 'joystick',
  'rocket', 'library',
];

check('every picker icon survives state validation', () => {
  for (const icon of NEW_ICONS) {
    const out = validateState(baseState({
      tabs: [{ id: 't', name: 'T', icon, kind: 'library' }],
    }));
    assert.ok(out, icon);
    assert.equal(out.tabs[0].icon, icon);
  }
});

check('unknown tab icons fall back to the kind default', () => {
  const out = validateState(baseState({
    tabs: [
      { id: 'a', name: 'A', icon: 'skull', kind: 'library' },
      { id: 'b', name: 'B', icon: 'skull', kind: 'web' },
      { id: 'c', name: 'C', icon: 'skull', kind: 'iptv' },
      { id: 'd', name: 'D', icon: 42, kind: 'library' },
      { id: 'e', name: 'E', kind: 'web' },
    ],
  }));
  assert.ok(out);
  assert.deepEqual(out.tabs.map((t) => t.icon), ['folder', 'globe', 'antenna', 'folder', 'globe']);
});

check('tab rename persists through validation (bidi stripped, capped)', () => {
  const out = validateState(baseState({
    tabs: [{ id: 'g', name: '  Retro ‮Games  ', icon: 'joystick', kind: 'library' }],
  }));
  assert.ok(out);
  assert.equal(out.tabs[0].name.trim(), 'Retro Games');
  assert.ok(!out.tabs[0].name.includes('‮'));
  assert.equal(out.tabs[0].icon, 'joystick');
});

check('tab order persists: validation keeps array order, drops duplicate ids', () => {
  const out = validateState(baseState({
    tabs: [
      { id: 'web', name: 'Web', icon: 'globe', kind: 'web' },
      { id: 'games', name: 'Games', icon: 'gamepad', kind: 'library' },
      { id: 'games', name: 'Dupe', icon: 'star', kind: 'library' },
      { id: 'movies', name: 'Movies', icon: 'film', kind: 'library' },
    ],
    activeTabId: 'movies',
  }));
  assert.ok(out);
  assert.deepEqual(out.tabs.map((t) => t.id), ['web', 'games', 'movies']);
  assert.equal(out.activeTabId, 'movies');
});

check('moveTabRelative places tabs before/after the target', () => {
  const tabs = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
  assert.deepEqual(moveTabRelative(tabs, 'a', 'c', 'after').map((t) => t.id), ['b', 'c', 'a', 'd']);
  assert.deepEqual(moveTabRelative(tabs, 'a', 'c', 'before').map((t) => t.id), ['b', 'a', 'c', 'd']);
  assert.deepEqual(moveTabRelative(tabs, 'd', 'a', 'before').map((t) => t.id), ['d', 'a', 'b', 'c']);
  assert.deepEqual(moveTabRelative(tabs, 'd', 'b', 'after').map((t) => t.id), ['a', 'b', 'd', 'c']);
  assert.deepEqual(moveTabRelative(tabs, 'b', 'b', 'after').map((t) => t.id), ['a', 'b', 'c', 'd']);
  // Input is never mutated.
  assert.deepEqual(tabs.map((t) => t.id), ['a', 'b', 'c', 'd']);
});

check('moveTabRelative ignores unknown ids', () => {
  const tabs = [{ id: 'a' }, { id: 'b' }];
  assert.deepEqual(moveTabRelative(tabs, 'ghost', 'a', 'after'), tabs);
  assert.deepEqual(moveTabRelative(tabs, 'a', 'ghost', 'after'), tabs);
});

check('moveTabBy steps one place and clamps at the ends', () => {
  const tabs = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  assert.deepEqual(moveTabBy(tabs, 'a', 1).map((t) => t.id), ['b', 'a', 'c']);
  assert.deepEqual(moveTabBy(tabs, 'c', -1).map((t) => t.id), ['a', 'c', 'b']);
  assert.deepEqual(moveTabBy(tabs, 'a', -1).map((t) => t.id), ['a', 'b', 'c']);
  assert.deepEqual(moveTabBy(tabs, 'c', 1).map((t) => t.id), ['a', 'b', 'c']);
  assert.deepEqual(moveTabBy(tabs, 'ghost', 1), tabs);
});

check('applyTabOrder sanitizes crafted orders (no drops, no dupes)', () => {
  const tabs = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  assert.deepEqual(applyTabOrder(tabs, ['c', 'a']).map((t) => t.id), ['c', 'a', 'b']);
  assert.deepEqual(applyTabOrder(tabs, ['b', 'b', 'ghost', 42, null]).map((t) => t.id), ['b', 'a', 'c']);
  assert.deepEqual(applyTabOrder(tabs, 'not-an-array'), tabs);
  assert.deepEqual(applyTabOrder(tabs, []).map((t) => t.id), ['a', 'b', 'c']);
});

check('reorder round-trips through state validation', () => {
  const reordered = moveTabRelative(baseState().tabs, 'iptv', 'games', 'before');
  const out = validateState(baseState({ tabs: reordered }));
  assert.ok(out);
  assert.deepEqual(out.tabs.map((t) => t.id), ['iptv', 'games', 'movies', 'web']);
});

const NO_OVERLAY = {
  settingsOpen: false, tabModalOpen: false, tabEditOpen: false,
  subsectionModalOpen: false, itemModalOpen: false, channelModalOpen: false,
  playlistModalOpen: false, bookmarkModalOpen: false, scanOpen: false,
  recheckOpen: false, confirmOpen: false, coverConsentOpen: false,
  healthConsentOpen: false, topMenuOpen: false, sidebarMenuOpen: false,
};

check('overlay priority: no overlay means the web view stays visible', () => {
  assert.equal(isOverlayOpen(NO_OVERLAY), false);
});

check('overlay priority: every overlay surface hides the web view', () => {
  for (const key of Object.keys(NO_OVERLAY)) {
    assert.equal(isOverlayOpen({ ...NO_OVERLAY, [key]: true }), true, key);
  }
});

console.log(`tabs: ${passed} checks passed`);
