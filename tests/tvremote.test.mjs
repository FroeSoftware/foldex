// Logic + HTTP tests for electron/tvRemote.ts — run via npm test.
import assert from 'node:assert';
import {
  PairingManager,
  REMOTE_PAGE_HTML,
  TvRemoteServer,
  hashToken,
  parseRemoteCommand,
} from '../electron/tvRemote.ts';
import { validateState } from '../electron/stateValidation.ts';

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`ok - ${name}`); };
const checkAsync = async (name, fn) => { await fn(); passed += 1; console.log(`ok - ${name}`); };

check('pairing by typed code issues a token stored only as a hash', () => {
  const pm = new PairingManager();
  const { code } = pm.setPairingOpen(true);
  assert.match(code, /^\d{4}$/);
  const result = pm.pair('192.168.1.5', { code }, 'iPhone');
  assert.equal(result.ok, true);
  assert.equal(pm.devices.length, 1);
  assert.equal(pm.devices[0].tokenHash, hashToken(result.token));
  assert.notEqual(pm.devices[0].tokenHash, result.token);
  assert.equal(pm.authenticate(result.token)?.id, result.deviceId);
});

check('pairing by QR token works; wrong credentials are rejected', () => {
  const pm = new PairingManager();
  const { qrToken } = pm.setPairingOpen(true);
  assert.equal(pm.pair('10.0.0.2', { code: '0000' }, 'Phone').ok, false);
  assert.equal(pm.pair('10.0.0.2', { qrToken: 'deadbeef' }, 'Phone').ok, false);
  assert.equal(pm.pair('10.0.0.2', { qrToken }, 'Phone').ok, true);
  // One popup opening pairs one device: the same QR token is spent.
  const spent = pm.pair('10.0.0.3', { qrToken }, 'Phone');
  assert.equal(spent.ok, false);
  assert.equal(spent.errorCode, 'used');
});

check('pairing is rejected while the connect popup is closed', () => {
  const pm = new PairingManager();
  const closed = pm.pair('10.0.0.2', { code: '1234' }, 'Phone');
  assert.equal(closed.ok, false);
  assert.equal(closed.errorCode, 'not-open');
  assert.match(closed.error, /Pairing is not open/);
  assert.equal(pm.currentPairing(), null);

  const first = pm.setPairingOpen(true);
  pm.setPairingOpen(false);
  const afterClose = pm.pair('10.0.0.2', { qrToken: first.qrToken }, 'Phone');
  assert.equal(afterClose.ok, false);
  assert.equal(afterClose.errorCode, 'not-open');

  const second = pm.setPairingOpen(true);
  assert.notEqual(second.qrToken, first.qrToken);
  assert.equal(pm.pair('10.0.0.2', { qrToken: first.qrToken }, 'Phone').ok, false);
  assert.equal(pm.pair('10.0.0.2', { qrToken: second.qrToken }, 'Phone').ok, true);
});

check('expired pairing codes are rejected', () => {
  let now = 1_000_000;
  const pm = new PairingManager(() => now);
  const { code } = pm.setPairingOpen(true);
  now += 11 * 60 * 1000;
  const expired = pm.pair('10.0.0.2', { code }, 'Phone');
  assert.equal(expired.ok, false);
  assert.equal(expired.errorCode, 'expired');
  assert.equal(pm.isPairingExpired, true);
});

check('pairing attempts are rate-limited per address', () => {
  const pm = new PairingManager();
  const { code } = pm.setPairingOpen(true);
  const wrong = code === '9999' ? '0000' : '9999';
  for (let i = 0; i < 5; i += 1) {
    assert.equal(pm.pair('10.0.0.9', { code: wrong }, 'Phone').ok, false);
  }
  const sixth = pm.pair('10.0.0.9', { code: wrong }, 'Phone');
  assert.equal(sixth.ok, false);
  assert.equal(sixth.errorCode, 'rate-limited');
  assert.match(sixth.error, /Too many/);
  // A different address is unaffected.
  const other = pm.pair('10.0.0.10', { code: wrong }, 'Phone');
  assert.equal(other.errorCode, 'mismatch');
  assert.doesNotMatch(other.error ?? '', /Too many/);
});

check('ten failed tries lock pairing until refresh or reopen', () => {
  const pm = new PairingManager();
  const { code } = pm.setPairingOpen(true);
  const wrong = code === '9999' ? '0000' : '9999';
  for (let i = 0; i < 5; i += 1) {
    assert.equal(pm.pair('10.0.0.9', { code: wrong }, 'Phone').errorCode, 'mismatch');
  }
  let tenth;
  for (let i = 0; i < 5; i += 1) {
    tenth = pm.pair('10.0.0.10', { code: wrong }, 'Phone');
  }
  assert.equal(tenth.errorCode, 'locked');
  assert.equal(pm.isPairingLocked, true);
  assert.equal(pm.pairingFailedAttempts, 10);
  const correctWhileLocked = pm.pair('10.0.0.11', { code }, 'Phone');
  assert.equal(correctWhileLocked.ok, false);
  assert.equal(correctWhileLocked.errorCode, 'locked');

  const refreshed = pm.refreshPairing();
  assert.equal(pm.isPairingLocked, false);
  assert.equal(pm.pairingFailedAttempts, 0);
  assert.equal(pm.pair('10.0.0.9', { code: refreshed.code }, 'Phone').ok, true);

  const reopenedPm = new PairingManager();
  const reopenedFirst = reopenedPm.setPairingOpen(true);
  const reopenedWrong = reopenedFirst.code === '9999' ? '0000' : '9999';
  for (let i = 0; i < 5; i += 1) reopenedPm.pair('10.0.0.9', { code: reopenedWrong }, 'Phone');
  for (let i = 0; i < 5; i += 1) reopenedPm.pair('10.0.0.10', { code: reopenedWrong }, 'Phone');
  assert.equal(reopenedPm.isPairingLocked, true);
  reopenedPm.setPairingOpen(false);
  const reopened = reopenedPm.setPairingOpen(true);
  assert.equal(reopenedPm.isPairingLocked, false);
  assert.equal(reopenedPm.pair('10.0.0.9', { code: reopened.code }, 'Phone').ok, true);
});

check('revoked devices can no longer authenticate', () => {
  const pm = new PairingManager();
  const { code } = pm.setPairingOpen(true);
  const result = pm.pair('10.0.0.2', { code }, 'Phone');
  assert.equal(result.ok, true);
  assert.ok(pm.authenticate(result.token));
  assert.equal(pm.revoke(result.deviceId), true);
  assert.equal(pm.authenticate(result.token), null);
  assert.equal(pm.revoke(result.deviceId), false);
});

check('authenticate rejects empty, oversized, and unknown tokens', () => {
  const pm = new PairingManager();
  assert.equal(pm.authenticate(''), null);
  assert.equal(pm.authenticate(null), null);
  assert.equal(pm.authenticate('x'.repeat(300)), null);
  assert.equal(pm.authenticate('f'.repeat(64)), null);
});

check('parseRemoteCommand accepts the command set and clamps values', () => {
  assert.deepEqual(parseRemoteCommand({ type: 'nav', key: 'up' }), { type: 'nav', key: 'up' });
  assert.deepEqual(parseRemoteCommand({ type: 'home' }), { type: 'home' });
  assert.deepEqual(parseRemoteCommand({ type: 'volume', delta: 5 }), { type: 'volume', delta: 1 });
  assert.equal(parseRemoteCommand({ type: 'volume', delta: 0 }), null);
  assert.equal(parseRemoteCommand({ type: 'nav', key: 'sideways' }), null);
  assert.equal(parseRemoteCommand({ type: 'launch', path: '/etc/passwd' }), null);
  assert.equal(parseRemoteCommand(null), null);
  assert.equal(parseRemoteCommand('nav'), null);
  const text = parseRemoteCommand({ type: 'text', text: 'x'.repeat(900) });
  assert.equal(text.text.length, 500);
  const move = parseRemoteCommand({ type: 'pointer-move', dx: 99999, dy: -99999 });
  assert.deepEqual(move, { type: 'pointer-move', dx: 2000, dy: -2000 });
});

check('pointer-click button: absent defaults left, right kept, invalid rejected', () => {
  assert.deepEqual(parseRemoteCommand({ type: 'pointer-click' }), { type: 'pointer-click' });
  assert.deepEqual(parseRemoteCommand({ type: 'pointer-click', button: 'left' }), { type: 'pointer-click', button: 'left' });
  assert.deepEqual(parseRemoteCommand({ type: 'pointer-click', button: 'right' }), { type: 'pointer-click', button: 'right' });
  assert.equal(parseRemoteCommand({ type: 'pointer-click', button: 'middle' }), null);
  assert.equal(parseRemoteCommand({ type: 'pointer-click', button: 1 }), null);
  assert.equal(parseRemoteCommand({ type: 'pointer-click', button: null }), null);
});

check('pointer-scroll clamps dy and rejects non-finite or zero', () => {
  assert.deepEqual(parseRemoteCommand({ type: 'pointer-scroll', dy: 120 }), { type: 'pointer-scroll', dy: 120 });
  assert.deepEqual(parseRemoteCommand({ type: 'pointer-scroll', dy: 99999 }), { type: 'pointer-scroll', dy: 2000 });
  assert.deepEqual(parseRemoteCommand({ type: 'pointer-scroll', dy: -99999 }), { type: 'pointer-scroll', dy: -2000 });
  assert.equal(parseRemoteCommand({ type: 'pointer-scroll', dy: 0 }), null);
  assert.equal(parseRemoteCommand({ type: 'pointer-scroll', dy: 'down' }), null);
  assert.equal(parseRemoteCommand({ type: 'pointer-scroll', dy: Infinity }), null);
  assert.equal(parseRemoteCommand({ type: 'pointer-scroll', dy: NaN }), null);
  assert.equal(parseRemoteCommand({ type: 'pointer-scroll' }), null);
});

check('remote page: SVG icons, options button, no emoji-prone glyphs', () => {
  // Every icon is inline SVG; the glyphs iOS can render as emoji
  // (pause/play triangles, d-pad arrows, etc.) must not reappear.
  for (const glyph of ['⏸', '⏯', '▶', '▲', '▼', '◀', '⌂', '⛶', '⌨', '⌫', '←']) {
    assert.ok(!REMOTE_PAGE_HTML.includes(glyph), `glyph ${glyph} still in page`);
  }
  assert.match(REMOTE_PAGE_HTML, /data-cmd="options"/);
  assert.match(REMOTE_PAGE_HTML, /options: \{ type: 'options' \}/);
  assert.match(REMOTE_PAGE_HTML, /id="playIcon"/);
  assert.match(REMOTE_PAGE_HTML, /id="pauseIcon"/);
  assert.match(REMOTE_PAGE_HTML, /state\.playing \? 'Pause' : 'Play'/);
  assert.ok((REMOTE_PAGE_HTML.match(/<svg/g) || []).length >= 10, 'expected inline SVG icons');
  // Trackpad gestures + hint.
  assert.match(REMOTE_PAGE_HTML, /Swipe to move the mouse · tap to click · hold for right-click · two fingers to scroll/);
  assert.match(REMOTE_PAGE_HTML, /type: 'pointer-scroll'/);
  assert.match(REMOTE_PAGE_HTML, /button: 'right'/);
  assert.match(REMOTE_PAGE_HTML, /button: 'left'/);
  // Trackpad is TV-mode only: the page disables it from public state.
  assert.match(REMOTE_PAGE_HTML, /tpBtn\.disabled = !state\.trackpad/);
});

check('state validation keeps hashed devices and drops malformed ones', () => {
  const base = {
    tabs: [{ id: 'games', name: 'Games', icon: 'gamepad', kind: 'library' }],
    items: [],
    tvRemote: {
      enabled: true,
      devices: [
        { id: 'dev-1', name: 'iPhone', tokenHash: 'a'.repeat(64), createdAt: 1, lastSeenAt: 2 },
        { id: 'dev-2', name: 'Raw token plant', tokenHash: 'rawtoken', createdAt: 1, lastSeenAt: 2 },
        { id: 'dev-1', name: 'Duplicate', tokenHash: 'b'.repeat(64), createdAt: 1, lastSeenAt: 2 },
        { name: 'No id', tokenHash: 'c'.repeat(64) },
      ],
    },
  };
  const validated = validateState(base);
  assert.equal(validated.tvRemote.enabled, true);
  assert.equal(validated.tvRemote.devices.length, 1);
  assert.equal(validated.tvRemote.devices[0].id, 'dev-1');
});

check('state validation defaults TV Remote off for old profiles', () => {
  const validated = validateState({
    tabs: [{ id: 'games', name: 'Games', icon: 'gamepad', kind: 'library' }],
    items: [],
  });
  assert.equal(validated.tvRemote, undefined);
});

await checkAsync('server: unpaired clients are rejected, paired clients control', async () => {
  const commands = [];
  const server = new TvRemoteServer({
    onCommand: (c) => commands.push(c),
    getPublicState: () => ({ nowPlaying: 'Test Channel', playing: true, volume: 0.5, muted: false, fullscreen: false, view: 'player', trackpad: true }),
    onDevicesChanged: () => {},
  });
  assert.equal(server.running, false);
  const port = await server.start(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    // Page shell is public (it contains no data).
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Nassau Remote/);

    // Control without a token: rejected, nothing dispatched.
    const noAuth = await fetch(`${base}/api/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'nav', key: 'down' }),
    });
    assert.equal(noAuth.status, 401);
    assert.equal(commands.length, 0);

    // Pairing stays closed until the TV connect popup opens.
    assert.equal(server.pairing.currentPairing(), null);
    const closedPair = await fetch(`${base}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: '1234', name: 'Test Phone' }),
    });
    assert.equal(closedPair.status, 403);
    assert.equal((await closedPair.json()).errorCode, 'not-open');

    // Pair with the typed code while the popup is open.
    const code = server.pairing.setPairingOpen(true).code;
    const pairRes = await fetch(`${base}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, name: 'Test Phone' }),
    });
    assert.equal(pairRes.status, 200);
    const { token } = await pairRes.json();
    assert.ok(token);

    server.pairing.setPairingOpen(false);
    const afterClosePair = await fetch(`${base}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, name: 'Second Phone' }),
    });
    assert.equal(afterClosePair.status, 403);
    assert.equal((await afterClosePair.json()).errorCode, 'not-open');

    // Control with the token dispatches and returns public state.
    const ctl = await fetch(`${base}/api/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ type: 'nav', key: 'down' }),
    });
    assert.equal(ctl.status, 200);
    const ctlBody = await ctl.json();
    assert.equal(ctlBody.state.nowPlaying, 'Test Channel');
    assert.deepEqual(commands, [{ type: 'nav', key: 'down' }]);

    // Unknown commands are rejected without dispatch.
    const bad = await fetch(`${base}/api/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ type: 'exec', cmd: 'rm -rf /' }),
    });
    assert.equal(bad.status, 400);
    assert.equal(commands.length, 1);

    // Revoke: the token dies immediately.
    server.pairing.revoke(server.pairing.devices[0].id);
    const afterRevoke = await fetch(`${base}/api/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ type: 'home' }),
    });
    assert.equal(afterRevoke.status, 401);
  } finally {
    await server.stop();
  }
  assert.equal(server.running, false);
});

console.log(`\n${passed} tv-remote checks passed`);
