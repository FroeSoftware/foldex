// Logic tests for electron/systemInput.ts — run via npm test.
import assert from 'node:assert';
import {
  DeltaCoalescer,
  MAX_BUFFERED_DELTA,
  MAX_FLUSH_DELTA,
  backendLadder,
  clampDelta,
  keysymForChar,
  keysymForName,
  selectBackend,
} from '../electron/systemInput.ts';
import { validateState } from '../electron/stateValidation.ts';

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`ok - ${name}`); };

const probes = (overrides = {}) => ({
  waylandDisplay: null,
  display: null,
  dbusSessionBus: null,
  ydotoolPath: null,
  xdotoolPath: null,
  ...overrides,
});

check('Wayland with a session bus leads with the portal', () => {
  const p = probes({ waylandDisplay: 'wayland-1', dbusSessionBus: 'unix:path=/run/user/1000/bus' });
  assert.equal(selectBackend(p).backend, 'portal');
  assert.deepEqual(backendLadder(p), ['portal', 'fallback']);
});

check('Wayland without a session bus cannot use the portal', () => {
  const p = probes({ waylandDisplay: 'wayland-1', ydotoolPath: '/usr/bin/ydotool' });
  assert.equal(selectBackend(p).backend, 'ydotool');
  assert.deepEqual(backendLadder(p), ['ydotool', 'fallback']);
});

check('X11 display selects the x11 backend, portal first when both exist', () => {
  assert.equal(selectBackend(probes({ display: ':0' })).backend, 'x11');
  const both = probes({
    waylandDisplay: 'wayland-1',
    display: ':0',
    dbusSessionBus: 'unix:path=/run/user/1000/bus',
    ydotoolPath: '/usr/bin/ydotool',
  });
  assert.deepEqual(backendLadder(both), ['portal', 'x11', 'ydotool', 'fallback']);
});

check('nothing available falls back with a reason', () => {
  const result = selectBackend(probes());
  assert.equal(result.backend, 'fallback');
  assert.match(result.reason, /no Wayland portal/);
});

check('keysymForChar maps ASCII directly', () => {
  assert.equal(keysymForChar('a'), 0x61);
  assert.equal(keysymForChar('Z'), 0x5a);
  assert.equal(keysymForChar(' '), 0x20);
  assert.equal(keysymForChar('!'), 0x21);
});

check('keysymForChar maps control characters to named keys', () => {
  assert.equal(keysymForChar('\n'), 0xff0d);
  assert.equal(keysymForChar('\t'), 0xff09);
});

check('keysymForChar maps Latin-1 directly and unicode via 0x01000000+', () => {
  assert.equal(keysymForChar('é'), 0xe9);
  assert.equal(keysymForChar('€'), 0x01000000 + 0x20ac);
  assert.equal(keysymForChar('😀'), 0x01000000 + 0x1f600);
});

check('keysymForName resolves named keys case-insensitively', () => {
  assert.equal(keysymForName('Left'), 0xff51);
  assert.equal(keysymForName('right'), 0xff53);
  assert.equal(keysymForName('Up'), 0xff52);
  assert.equal(keysymForName('Down'), 0xff54);
  assert.equal(keysymForName('Return'), 0xff0d);
  assert.equal(keysymForName('Escape'), 0xff1b);
  assert.equal(keysymForName('space'), 0x20);
  assert.equal(keysymForName('f'), 0x66);
  assert.equal(keysymForName('BackSpace'), 0xff08);
  assert.equal(keysymForName('NotAKey'), null);
});

check('clampDelta bounds and sanitizes', () => {
  assert.equal(clampDelta(50, 100), 50);
  assert.equal(clampDelta(500, 100), 100);
  assert.equal(clampDelta(-500, 100), -100);
  assert.equal(clampDelta(Number.NaN, 100), 0);
  assert.equal(clampDelta(Number.POSITIVE_INFINITY, 100), 0);
});

check('DeltaCoalescer accumulates and flushes in bounded steps', () => {
  const c = new DeltaCoalescer();
  assert.equal(c.take(), null);
  c.add(30, -20);
  c.add(10, 5);
  assert.deepEqual(c.take(), { dx: 40, dy: -15 });
  assert.equal(c.take(), null);
  assert.equal(c.pending, false);
});

check('DeltaCoalescer caps each flush and carries the remainder', () => {
  const c = new DeltaCoalescer();
  c.add(MAX_FLUSH_DELTA + 250, -(MAX_FLUSH_DELTA + 100));
  assert.deepEqual(c.take(), { dx: MAX_FLUSH_DELTA, dy: -MAX_FLUSH_DELTA });
  assert.equal(c.pending, true);
  assert.deepEqual(c.take(), { dx: 250, dy: -100 });
});

check('DeltaCoalescer caps total buffered delta', () => {
  const c = new DeltaCoalescer();
  c.add(MAX_BUFFERED_DELTA * 3, 0);
  let total = 0;
  let step;
  while ((step = c.take()) !== null) total += step.dx;
  assert.equal(total, MAX_BUFFERED_DELTA);
});

const baseState = () => ({
  tabs: [{ id: 'tab-1', name: 'Games', icon: 'gamepad' }],
  subsections: [],
  items: [],
  activeTabId: 'tab-1',
});

check('state validation keeps a bounded portal restore token', () => {
  const validated = validateState({
    ...baseState(),
    tvRemoteSystem: { portalRestoreToken: 'abc123-token_value' },
  });
  assert.equal(validated.tvRemoteSystem.portalRestoreToken, 'abc123-token_value');
});

check('state validation drops oversized, non-string, and control-char tokens', () => {
  for (const bad of ['x'.repeat(513), 42, 'has\u0000nul', 'line\nbreak', '']) {
    const validated = validateState({
      ...baseState(),
      tvRemoteSystem: { portalRestoreToken: bad },
    });
    assert.equal(validated.tvRemoteSystem.portalRestoreToken, undefined, JSON.stringify(bad));
  }
});

check('state validation drops a non-record tvRemoteSystem', () => {
  const validated = validateState({ ...baseState(), tvRemoteSystem: 'nope' });
  assert.equal(validated.tvRemoteSystem, undefined);
});

console.log(`\n${passed} systeminput tests passed`);
