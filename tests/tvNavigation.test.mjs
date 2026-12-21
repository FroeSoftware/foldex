// Tests for TV navigation decisions (src/utils/tvNavigation.ts) —
// run via npm test. Covers: web-view close decisions on every
// screen switch, and options-target resolution from focus ids.
import assert from 'node:assert';
import {
  TV_GRID_BATCH,
  gridBatchForSize,
  grownGridLimit,
  resolveOptionsTarget,
  shouldCloseWeb,
  shouldGrowGrid,
} from '../src/utils/tvNavigation.ts';

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`ok - ${name}`); };

const web = (bookmarkId) => ({ kind: 'web', tabId: 'webtab', bookmarkId });
const section = (tabId) => ({ kind: 'section', tabId, subsectionId: null });

check('no active web view: never closes', () => {
  assert.equal(shouldCloseWeb(web('b1'), section('shows'), false), false);
  assert.equal(shouldCloseWeb({ kind: 'home' }, section('shows'), false), false);
});

check('leaving the web screen for any other screen closes the view', () => {
  assert.equal(shouldCloseWeb(web('b1'), section('shows'), true), true);
  assert.equal(shouldCloseWeb(web('b1'), section('webtab'), true), true); // back to bookmark grid
  assert.equal(shouldCloseWeb(web('b1'), { kind: 'home' }, true), true);
  assert.equal(shouldCloseWeb(web('b1'), { kind: 'search' }, true), true);
  assert.equal(shouldCloseWeb(web('b1'), { kind: 'settings' }, true), true);
});

check('staying on the same web screen keeps the page', () => {
  assert.equal(shouldCloseWeb(web('b1'), web('b1'), true), false);
});

check('a different bookmark replaces the open one', () => {
  assert.equal(shouldCloseWeb(web('b1'), web('b2'), true), true);
  assert.equal(shouldCloseWeb(section('webtab'), web('b1'), true), true);
});

/* --- Options target resolution --- */

const data = {
  items: [
    { id: 'g1', tabId: 'games', subsectionId: null, title: 'Game One', sourceType: 'steam', order: 0, createdAt: 1 },
    { id: 'c1', tabId: 'iptv', subsectionId: null, title: 'Channel One', sourceType: 'channel', order: 0, createdAt: 1 },
  ],
  subsections: [
    { id: 's1', tabId: 'games', parentId: null, name: 'RPGs', order: 0, createdAt: 1 },
  ],
  bookmarks: [
    { id: 'b1', tabId: 'webtab', title: 'Example', url: 'https://example.com/', order: 0, createdAt: 1 },
  ],
};

check('options resolve from the focused card id', () => {
  assert.deepEqual(resolveOptionsTarget('item-g1', data), { kind: 'item', item: data.items[0] });
  assert.deepEqual(resolveOptionsTarget('item-c1', data), { kind: 'channel', item: data.items[1] });
  assert.deepEqual(resolveOptionsTarget('sub-s1', data), { kind: 'subsection', sub: data.subsections[0] });
  assert.deepEqual(resolveOptionsTarget('bm-b1', data), { kind: 'bookmark', bookmark: data.bookmarks[0] });
});

check('options are a no-op away from cards', () => {
  for (const id of [null, 'rail-home', 'rail-shows', 'seeall-games', 'add-card', 'crumb-root', 'web-page', 'key-A', 'connect-open']) {
    assert.equal(resolveOptionsTarget(id, data), null, `expected null for ${id}`);
  }
});

check('options ignore stale card ids', () => {
  assert.equal(resolveOptionsTarget('item-gone', data), null);
  assert.equal(resolveOptionsTarget('sub-gone', data), null);
  assert.equal(resolveOptionsTarget('bm-gone', data), null);
});

check('grid limit grows by one batch and stops at the total', () => {
  assert.equal(grownGridLimit(TV_GRID_BATCH, 2400), TV_GRID_BATCH * 2);
  assert.equal(grownGridLimit(2390, 2400), 2400);
  assert.equal(grownGridLimit(2400, 2400), 2400);
  assert.equal(grownGridLimit(10, 5), 10);
});

check('grid growth triggers only near the rendered end', () => {
  assert.equal(shouldGrowGrid(0, TV_GRID_BATCH), false);
  assert.equal(shouldGrowGrid(TV_GRID_BATCH - 19, TV_GRID_BATCH), false);
  assert.equal(shouldGrowGrid(TV_GRID_BATCH - 18, TV_GRID_BATCH), true);
  assert.equal(shouldGrowGrid(TV_GRID_BATCH - 1, TV_GRID_BATCH), true);
  assert.equal(shouldGrowGrid(Number.NaN, TV_GRID_BATCH), false);
});

check('repeated growth reaches every entry (reachability precondition)', () => {
  let limit = TV_GRID_BATCH;
  let guard = 0;
  while (limit < 2400 && guard < 1000) {
    limit = grownGridLimit(limit, 2400);
    guard += 1;
  }
  assert.equal(limit, 2400);
});


check('grid batch follows card size (large renders fewer, compact more)', () => {
  assert.equal(gridBatchForSize('standard'), TV_GRID_BATCH);
  assert.equal(gridBatchForSize('large'), 32);
  assert.equal(gridBatchForSize('compact'), 72);
  assert.equal(grownGridLimit(32, 2400, gridBatchForSize('large')), 64);
  assert.equal(grownGridLimit(72, 2400, gridBatchForSize('compact')), 144);
  // Growth still terminates exactly at the total for every size.
  for (const size of ['compact', 'standard', 'large']) {
    let limit = gridBatchForSize(size);
    let guard = 0;
    while (limit < 2400 && guard < 1000) {
      limit = grownGridLimit(limit, 2400, gridBatchForSize(size));
      guard += 1;
    }
    assert.equal(limit, 2400, size);
  }
});

console.log(`\n${passed} TV-navigation checks passed.`);
