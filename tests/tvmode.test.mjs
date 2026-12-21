// Tests for TV mode (10-foot UI) — run via npm test.
// Covers: tvMode state persistence/validation, D-pad focus coverage
// (every element on each TV screen layout reachable), Back-stack
// unwinding, 4-digit pairing, and 12-locale key parity.
import assert from 'node:assert';
import { validateState } from '../electron/stateValidation.ts';
import { generatePairingCode } from '../electron/tvRemote.ts';
import {
  nextFocusIndex,
  reachableFocusIndexes,
  tvBackAction,
} from '../src/utils/tvFocus.ts';
import { en } from '../src/i18n/en.ts';
import { es } from '../src/i18n/es.ts';
import { fr } from '../src/i18n/fr.ts';
import { de } from '../src/i18n/de.ts';
import { pt } from '../src/i18n/pt.ts';
import { it } from '../src/i18n/it.ts';
import { nl } from '../src/i18n/nl.ts';
import { ru } from '../src/i18n/ru.ts';
import { ja } from '../src/i18n/ja.ts';
import { ko } from '../src/i18n/ko.ts';
import { zh } from '../src/i18n/zh.ts';
import { ar } from '../src/i18n/ar.ts';

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`ok - ${name}`); };

const baseState = (display) => ({
  tabs: [{ id: 'games', name: 'Games', icon: 'gamepad', kind: 'library' }],
  items: [],
  display,
});

check('tvMode persists through state validation (survives restart)', () => {
  const on = validateState(baseState({ tvMode: true, tvRemoteAutoStarted: true }));
  assert.equal(on.display.tvMode, true);
  assert.equal(on.display.tvRemoteAutoStarted, true);
  const off = validateState(baseState({ tvMode: false }));
  assert.equal(off.display.tvMode, false);
});

check('tvMode defaults off for old profiles and drops non-booleans', () => {
  const old = validateState(baseState({}));
  assert.equal(old.display.tvMode, undefined);
  const crafted = validateState(baseState({ tvMode: 'yes', tvRemoteAutoStarted: 1 }));
  assert.equal(crafted.display.tvMode, undefined);
  assert.equal(crafted.display.tvRemoteAutoStarted, undefined);
});

check('pairing codes are 4 digits', () => {
  for (let i = 0; i < 200; i += 1) {
    assert.match(generatePairingCode(), /^\d{4}$/);
  }
});

/* --- Focus coverage ---
 * Rect layouts mirror the real TV screens at 1920x1080: a left rail
 * (196px), then the card section starting at x≈219. Cards carry no
 * ••• stop of their own — options come from the remote/gamepad/key
 * command — so each layout is cards only. Each layout must be fully
 * D-pad reachable from the screen's first-focus element. */

const rect = (left, top, width, height) => ({ left, top, width, height });

function railRects(count) {
  return Array.from({ length: count }, (_, i) => rect(30, 120 + i * 74, 160, 62));
}

function homeLayout() {
  const rects = [...railRects(9)]; // home + 5 tabs + search + settings + spare
  // 5 rows x 6 cards (poster cards 232 wide, 22 gap, rows 430 apart)
  for (let row = 0; row < 5; row += 1) {
    for (let col = 0; col < 6; col += 1) {
      rects.push(rect(219 + col * 254, 224 + row * 430, 232, 380));
    }
  }
  return rects;
}

function sectionGridLayout() {
  const rects = [...railRects(8)];
  rects.push(rect(219, 190, 160, 48)); // breadcrumb root
  rects.push(rect(409, 190, 200, 48)); // breadcrumb subsection
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 5; col += 1) {
      rects.push(rect(219 + col * 254, 290 + row * 430, 232, 380));
    }
  }
  rects.push(rect(219 + 5 * 254, 290 + 2 * 430, 232, 380)); // add card
  return rects;
}

function iptvLayout() {
  const rects = [...railRects(8)];
  rects.push(rect(219, 190, 160, 48)); // breadcrumb
  // favorites row: wide channel cards 308 wide
  for (let col = 0; col < 4; col += 1) {
    rects.push(rect(219 + col * 330, 290, 308, 240));
  }
  // all-channels grid
  for (let row = 0; row < 2; row += 1) {
    for (let col = 0; col < 4; col += 1) {
      rects.push(rect(219 + col * 330, 610 + row * 270, 308, 240));
    }
  }
  return rects;
}

function searchLayout() {
  const rects = [...railRects(8)];
  // keyboard: 4 rows (10/10/9/7 keys) + action row of 4 wide keys
  const rows = [10, 10, 9, 7];
  rows.forEach((count, row) => {
    for (let col = 0; col < count; col += 1) {
      rects.push(rect(219 + col * 96, 330 + row * 84, 84, 72));
    }
  });
  for (let col = 0; col < 4; col += 1) {
    rects.push(rect(219 + col * 240, 330 + 4 * 84, 228, 72));
  }
  // results grid below
  for (let col = 0; col < 5; col += 1) {
    rects.push(rect(219 + col * 254, 750, 232, 380));
  }
  return rects;
}

function settingsLayout() {
  const rects = [...railRects(8)];
  for (let i = 0; i < 5; i += 1) rects.push(rect(219 + i * 160, 260, 144, 150)); // icons
  for (let i = 0; i < 12; i += 1) rects.push(rect(219 + (i % 6) * 190, 480 + Math.floor(i / 6) * 84, 174, 68)); // languages
  rects.push(rect(969, 700, 200, 60)); // connect show-code
  rects.push(rect(969, 780, 150, 60)); // remote toggle
  rects.push(rect(479, 920, 240, 60)); // refresh code
  rects.push(rect(969, 1000, 180, 60)); // revoke device
  rects.push(rect(219, 1100, 280, 68)); // exit TV mode
  return rects;
}

function connectLayout() {
  // Popup scope: Continue + New code, centered over home.
  return [rect(700, 820, 220, 68), rect(940, 820, 240, 68)];
}

function webLayout() {
  const rects = [...railRects(8)];
  rects.push(rect(219, 180, 64, 60)); // back
  rects.push(rect(299, 180, 64, 60)); // forward
  rects.push(rect(379, 180, 140, 60)); // page stop
  return rects;
}

function assertFullyReachable(name, rects, start) {
  const reached = reachableFocusIndexes(rects, start);
  assert.equal(
    reached.size,
    rects.length,
    `${name}: ${rects.length - reached.size} of ${rects.length} elements unreachable`
  );
}

check('focusable counts: no per-card options stops remain', () => {
  assert.equal(homeLayout().length, 9 + 30);
  assert.equal(sectionGridLayout().length, 8 + 2 + 15 + 1);
  assert.equal(iptvLayout().length, 8 + 1 + 4 + 8);
  assert.equal(searchLayout().length, 8 + 36 + 4 + 5);
});

check('focus coverage: TV home (rail + rows, cards only)', () => {
  const rects = homeLayout();
  assertFullyReachable('home', rects, 9); // first card of first row
});

check('focus coverage: section grid (crumbs + cards + add)', () => {
  const rects = sectionGridLayout();
  assertFullyReachable('section', rects, 10); // first card
});

check('focus coverage: IPTV (favorites row + channel grid)', () => {
  const rects = iptvLayout();
  assertFullyReachable('iptv', rects, 9); // first favorite
});

check('focus coverage: search (keyboard + actions + results)', () => {
  const rects = searchLayout();
  assertFullyReachable('search', rects, 8); // first key
});

check('focus coverage: TV settings (icons, languages, pairing, exit)', () => {
  const rects = settingsLayout();
  assertFullyReachable('settings', rects, 8); // first icon choice
});

check('focus coverage: connect popup + web toolbar', () => {
  assertFullyReachable('connect', connectLayout(), 0);
  assertFullyReachable('web', webLayout(), 10); // page stop
});

check('focus movement respects direction (no sideways traps)', () => {
  const rects = [rect(0, 0, 100, 100), rect(200, 0, 100, 100), rect(0, 200, 100, 100)];
  assert.equal(nextFocusIndex(rects, 0, 'right'), 1);
  assert.equal(nextFocusIndex(rects, 0, 'down'), 2);
  assert.equal(nextFocusIndex(rects, 0, 'left'), -1);
  assert.equal(nextFocusIndex(rects, 0, 'up'), -1);
});

/* --- Back unwinding: overlay -> level -> home --- */

check('Back closes the connect popup first', () => {
  assert.equal(
    tvBackAction({ screen: { kind: 'home' }, optionsOpen: false, connectOpen: true }, null),
    'close-connect'
  );
});

check('Back closes options before leaving the screen', () => {
  assert.equal(
    tvBackAction(
      { screen: { kind: 'section', tabId: 'games', subsectionId: 's1' }, optionsOpen: true, connectOpen: false },
      null
    ),
    'close-options'
  );
});

check('Back unwinds subsection -> section -> home, then stays', () => {
  assert.equal(
    tvBackAction(
      { screen: { kind: 'section', tabId: 'games', subsectionId: 's1' }, optionsOpen: false, connectOpen: false },
      null
    ),
    'up-subsection'
  );
  assert.equal(
    tvBackAction(
      { screen: { kind: 'section', tabId: 'games', subsectionId: null }, optionsOpen: false, connectOpen: false },
      null
    ),
    'go-home'
  );
  assert.equal(
    tvBackAction({ screen: { kind: 'search' }, optionsOpen: false, connectOpen: false }, null),
    'go-home'
  );
  assert.equal(
    tvBackAction({ screen: { kind: 'settings' }, optionsOpen: false, connectOpen: false }, null),
    'go-home'
  );
  assert.equal(
    tvBackAction(
      { screen: { kind: 'web', tabId: 'web1', bookmarkId: 'b1' }, optionsOpen: false, connectOpen: false },
      null
    ),
    'close-web'
  );
  assert.equal(
    tvBackAction({ screen: { kind: 'home' }, optionsOpen: false, connectOpen: false }, null),
    'stay'
  );
});

/* --- Locale parity --- */

check('all 12 locales carry identical key sets', () => {
  const dicts = { en, es, fr, de, pt, it, nl, ru, ja, ko, zh, ar };
  const enKeys = Object.keys(en).sort();
  for (const [code, dict] of Object.entries(dicts)) {
    assert.deepEqual(Object.keys(dict).sort(), enKeys, `${code} key set differs`);
  }
  const tvKeys = enKeys.filter((k) => k.startsWith('tv.'));
  assert.ok(tvKeys.length >= 40, `expected 40+ tv.* keys, got ${tvKeys.length}`);
  for (const [code, dict] of Object.entries(dicts)) {
    for (const key of tvKeys) {
      assert.ok(dict[key] && dict[key].length > 0, `${code} missing ${key}`);
    }
  }
  console.log(`  locale keys: ${enKeys.length} x 12 (${tvKeys.length} tv.* keys)`);
});


/* --- Round 2 layout geometry ---
 * Rect layouts mirror the round-2 theme flows at 1920x1080:
 * top rail (horizontal bar under the topbar), hero home (display
 * panel above the rows — not a focus stop), unified-grid home,
 * and list sections (full-width rows). Each must stay fully
 * D-pad reachable with no traps. */

function topRailRects(count) {
  // Horizontal bar: buttons ~190 wide starting x=44, y≈96.
  return Array.from({ length: count }, (_, i) => rect(44 + i * 202, 96, 190, 58));
}

function topRailHomeLayout() {
  const rects = [...topRailRects(8)];
  for (let row = 0; row < 4; row += 1) {
    for (let col = 0; col < 6; col += 1) {
      rects.push(rect(61 + col * 254, 240 + row * 430, 232, 380));
    }
  }
  return rects;
}

function heroHomeLayout() {
  const rects = [...railRects(8)];
  // Hero panel occupies y 150..534 but is display-only; rows start lower.
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 5; col += 1) {
      // large cards 300 wide, 16/9 art
      rects.push(rect(219 + col * 336, 640 + row * 360, 300, 300));
    }
  }
  return rects;
}

function gridHomeLayout() {
  const rects = [...railRects(8)];
  // Unified grid: compact cards 168 wide wrapping, subheads are not focusable.
  for (let row = 0; row < 4; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      rects.push(rect(219 + col * 184, 220 + row * 300, 168, 270));
    }
  }
  return rects;
}

function listSectionLayout() {
  const rects = [...railRects(8)];
  rects.push(rect(219, 190, 160, 48)); // breadcrumb root
  for (let i = 0; i < 10; i += 1) {
    rects.push(rect(219, 290 + i * 132, 1120, 116)); // list rows
  }
  rects.push(rect(219, 290 + 10 * 132, 1120, 104)); // add row
  return rects;
}

check('round-2 top-rail home is fully D-pad reachable', () => {
  const rects = topRailHomeLayout();
  assertFullyReachable('top-rail home', rects, 8); // start on first card
  // Up from the first card row reaches the top rail...
  const up = nextFocusIndex(rects, 8, 'up');
  assert.ok(up >= 0 && up < 8, `up from first card -> ${up}`);
  // ...Left/Right traverse the rail itself...
  assert.equal(nextFocusIndex(rects, 0, 'right'), 1);
  assert.equal(nextFocusIndex(rects, 7, 'left'), 6);
  // ...and Down from the rail returns to content (no trap).
  const down = nextFocusIndex(rects, 3, 'down');
  assert.ok(down >= 8, `down from rail -> ${down}`);
});

check('round-2 hero home (large cards) is fully D-pad reachable', () => {
  assertFullyReachable('hero home', heroHomeLayout(), 8);
});

check('round-2 unified-grid home is fully D-pad reachable', () => {
  assertFullyReachable('grid home', gridHomeLayout(), 8);
});

check('round-2 list section is fully D-pad reachable', () => {
  const rects = listSectionLayout();
  assertFullyReachable('list section', rects, 9);
  // Vertical chain: Down walks every row to the add row.
  let at = 9;
  for (let i = 0; i < 10; i += 1) at = nextFocusIndex(rects, at, 'down');
  assert.equal(at, rects.length - 1);
  // Left from a list row reaches the rail; Right returns to a row
  // (the geometric picker lands on the vertically nearest row,
  // which may be the neighbor of the row you left).
  const toRail = nextFocusIndex(rects, 12, 'left');
  assert.ok(toRail >= 0 && toRail < 8, `left from list row -> ${toRail}`);
  const back = nextFocusIndex(rects, toRail, 'right');
  assert.ok(back >= 9 && back < rects.length, `right from rail -> ${back}`);
});

check('round-2 top-rail section grid is fully D-pad reachable', () => {
  const rects = [...topRailRects(8)];
  rects.push(rect(61, 190, 160, 48)); // breadcrumb
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 5; col += 1) {
      rects.push(rect(61 + col * 254, 290 + row * 430, 232, 380));
    }
  }
  assertFullyReachable('top-rail section', rects, 9);
});


check('round-2 tile-lobby home is fully D-pad reachable', () => {
  const rects = [...railRects(8)];
  // 2 rows x 3 big tiles (430 wide, 300 tall)
  for (let row = 0; row < 2; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      rects.push(rect(236 + col * 456, 220 + row * 326, 430, 300));
    }
  }
  assertFullyReachable('tile lobby', rects, 8);
  // Down/up between tile rows, Left reaches the rail.
  assert.equal(nextFocusIndex(rects, 8, 'down'), 11);
  assert.equal(nextFocusIndex(rects, 11, 'up'), 8);
  const toRail = nextFocusIndex(rects, 8, 'left');
  assert.ok(toRail >= 0 && toRail < 8, `left from tile -> ${toRail}`);
});

check('round-2 wheel rows stay reachable with transformed rects', () => {
  const rects = [...topRailRects(8)];
  // Wheel row: center card enlarged (scale 1.22), neighbors receded.
  // Rects are the post-transform boxes the geometric picker sees.
  const widths = [185, 214, 283, 214, 185, 185];
  let x = 61;
  widths.forEach((w) => {
    rects.push(rect(x, 300 - (w - 185) / 4, w, 380 * (w / 232)));
    x += w + 30;
  });
  for (let col = 0; col < 5; col += 1) {
    rects.push(rect(61 + col * 254, 760, 232, 380));
  }
  assertFullyReachable('wheel home', rects, 10); // start on enlarged center
  // Horizontal traversal crosses the enlarged card without trapping.
  assert.equal(nextFocusIndex(rects, 10, 'right'), 11);
  assert.equal(nextFocusIndex(rects, 10, 'left'), 9);
  const up = nextFocusIndex(rects, 10, 'up');
  assert.ok(up >= 0 && up < 8, `up from wheel center -> ${up}`);
});

console.log(`\n${passed} TV-mode checks passed.`);
