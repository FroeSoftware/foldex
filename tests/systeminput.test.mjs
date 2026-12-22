// Logic tests for electron/systemInput.ts — run via npm test.
import assert from 'node:assert';
import {
  BoundedInputQueue,
  DEVICE_KEYBOARD,
  DEVICE_POINTER,
  DeltaCoalescer,
  MAX_BUFFERED_DELTA,
  MAX_FLUSH_DELTA,
  MAX_PENDING_INPUT_ACTIONS,
  MAX_PENDING_TEXT_CHARS,
  PORTAL_XML,
  backendLadder,
  clampDelta,
  createSystemInput,
  describeDevices,
  keysymForChar,
  keysymForName,
  parseGrantedDevices,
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

check('X11 display selects the x11 backend on an X11 session', () => {
  assert.equal(selectBackend(probes({ display: ':0' })).backend, 'x11');
  assert.deepEqual(backendLadder(probes({ display: ':0' })), ['x11', 'fallback']);
});

check('Wayland session excludes XWayland x11 (XTest cannot drive the Wayland cursor)', () => {
  const both = probes({
    waylandDisplay: 'wayland-1',
    display: ':0',
    dbusSessionBus: 'unix:path=/run/user/1000/bus',
    ydotoolPath: '/usr/bin/ydotool',
  });
  assert.deepEqual(backendLadder(both), ['portal', 'ydotool', 'fallback']);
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

check('portal XML uses spec method names and signatures', () => {
  assert.match(PORTAL_XML, /name="NotifyPointerMotion"/);
  assert.doesNotMatch(PORTAL_XML, /NotifyPointerMotionRelative/);
  const axis = PORTAL_XML.match(/<method name="NotifyPointerAxis">.*?<\/method>/s)[0];
  assert.equal((axis.match(/direction="in"/g) || []).length, 4, axis);
  assert.doesNotMatch(axis, /type="b"/);
});

check('parseGrantedDevices reads the Start bitmask', () => {
  assert.deepEqual(parseGrantedDevices({ devices: 3 }), { devices: 3, reported: true });
  assert.deepEqual(parseGrantedDevices({ devices: 0 }), { devices: 0, reported: true });
  assert.deepEqual(parseGrantedDevices({ devices: 2 }), { devices: 2, reported: true });
  assert.deepEqual(parseGrantedDevices({}), {
    devices: DEVICE_KEYBOARD | DEVICE_POINTER,
    reported: false,
  });
  assert.deepEqual(parseGrantedDevices({ devices: '3' }), {
    devices: DEVICE_KEYBOARD | DEVICE_POINTER,
    reported: false,
  });
});

check('describeDevices names grants in plain words', () => {
  assert.equal(describeDevices(3), 'keyboard+pointer');
  assert.equal(describeDevices(2), 'pointer');
  assert.equal(describeDevices(1), 'keyboard');
  assert.equal(describeDevices(0), 'none');
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const acheck = async (name, fn) => { await fn(); passed += 1; console.log(`ok - ${name}`); };

const fakeBackend = (behavior) => {
  const backend = {
    kind: 'portal',
    onDead: undefined,
    moves: [],
    async ensure() {
      if (behavior.failWith) throw new Error(behavior.failWith);
    },
    close() {},
    pointerMove(dx, dy) { this.moves.push([dx, dy]); },
    pointerClick() {},
    pointerScroll() {},
    keyText() {},
    keySym() {},
    die() { this.onDead?.(); },
  };
  return backend;
};

await acheck('a dead session auto-recovers without a new ensure call', async () => {
  const backends = [];
  const input = createSystemInput({
    env: { WAYLAND_DISPLAY: 'wayland-1', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' },
    backendFactory: () => {
      const b = fakeBackend({});
      backends.push(b);
      return b;
    },
    recoveryBaseMs: 40,
  });
  await input.ensureSession();
  assert.equal(input.status().available, true);
  backends[0].die();
  const during = input.status();
  assert.equal(during.available, false);
  assert.equal(during.backend, 'portal', 'recovery reports the candidate, not fallback');
  assert.match(during.reason, /reconnecting/);
  await sleep(150);
  assert.equal(input.status().available, true, 'recovery timer revived the backend');
  assert.equal(backends.length, 2);
  input.pointerMove(5, 5);
  await sleep(40);
  assert.deepEqual(backends[1].moves, [[5, 5]]);
  input.suspend();
});

await acheck('declined consent throttles retries for 30s', async () => {
  let clock = 1_000_000;
  let builds = 0;
  const input = createSystemInput({
    env: { WAYLAND_DISPLAY: 'wayland-1', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' },
    backendFactory: () => {
      builds += 1;
      return fakeBackend({ failWith: 'portal RemoteDesktop consent declined by user' });
    },
    now: () => clock,
    recoveryBaseMs: 40,
  });
  await input.ensureSession();
  assert.equal(builds, 1);
  assert.match(input.status().reason, /consent declined/);
  await input.ensureSession();
  assert.equal(builds, 1, 'no re-prompt inside the throttle');
  clock += 31_000;
  await input.ensureSession();
  assert.equal(builds, 2, 'retry allowed after the throttle');
  input.suspend();
});

await acheck('suspend cancels a pending recovery', async () => {
  const backends = [];
  const input = createSystemInput({
    env: { WAYLAND_DISPLAY: 'wayland-1', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' },
    backendFactory: () => {
      const b = fakeBackend({});
      backends.push(b);
      return b;
    },
    recoveryBaseMs: 40,
  });
  await input.ensureSession();
  backends[0].die();
  input.suspend();
  await sleep(150);
  assert.equal(backends.length, 1, 'no recovery while suspended');
  assert.equal(input.status().available, false);
});

/* --- Deep-audit L-4: bounded, coalescing input queue --- */

check('BoundedInputQueue coalesces consecutive text into one action', () => {
  const q = new BoundedInputQueue();
  assert.equal(q.pushText('ab'), true);
  assert.equal(q.pushText('cd'), true);
  assert.equal(q.length, 1);
  assert.equal(q.pendingTextChars, 4);
  assert.deepEqual(q.shift(), { kind: 'text', text: 'abcd' });
  assert.equal(q.pendingTextChars, 0);
  // Text after a keysym does not coalesce across it.
  q.pushText('x');
  q.push({ kind: 'keysym', keysym: 0xff0d });
  q.pushText('y');
  assert.equal(q.length, 3);
  assert.deepEqual(q.shift(), { kind: 'text', text: 'x' });
  assert.deepEqual(q.shift(), { kind: 'keysym', keysym: 0xff0d });
  assert.deepEqual(q.shift(), { kind: 'text', text: 'y' });
});

check('BoundedInputQueue caps pending text and actions, dropping excess', () => {
  const q = new BoundedInputQueue();
  assert.equal(q.pushText('x'.repeat(MAX_PENDING_TEXT_CHARS + 1000)), false, 'over-cap text truncated');
  assert.equal(q.pendingTextChars, MAX_PENDING_TEXT_CHARS);
  assert.equal(q.pushText('more'), false, 'full text budget drops');
  assert.equal(q.length, 1, 'truncated text still one coalesced action');
  q.clear();
  assert.equal(q.pendingTextChars, 0);
  for (let i = 0; i < MAX_PENDING_INPUT_ACTIONS; i += 1) {
    assert.equal(q.push({ kind: 'keysym', keysym: 0x61 }), true);
  }
  assert.equal(q.push({ kind: 'keysym', keysym: 0x61 }), false, 'action cap drops');
  assert.equal(q.push({ kind: 'click', button: 'left' }), false, 'clicks capped too');
  assert.equal(q.length, MAX_PENDING_INPUT_ACTIONS);
});

await acheck('text queued before the backend is ready coalesces and caps', async () => {
  const texts = [];
  const input = createSystemInput({
    env: { WAYLAND_DISPLAY: 'wayland-1', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' },
    backendFactory: () => {
      const b = fakeBackend({});
      b.keyText = (t) => texts.push(t);
      return b;
    },
    recoveryBaseMs: 40,
  });
  // No backend yet: consecutive text merges into one bounded run.
  input.keyText('ab');
  input.keyText('cd');
  input.keyText('x'.repeat(MAX_PENDING_TEXT_CHARS));
  await input.ensureSession();
  assert.equal(texts.length, 1, 'one coalesced keyText call');
  assert.equal(texts[0].length, MAX_PENDING_TEXT_CHARS, 'capped at the text budget');
  assert.ok(texts[0].startsWith('abcd'));
  // With a live backend, text passes straight through.
  input.keyText('live');
  assert.deepEqual(texts[1], 'live');
  input.suspend();
});

console.log(`\n${passed} systeminput tests passed`);
