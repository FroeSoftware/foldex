// Logic + HTTP tests for electron/tvRemote.ts — run via npm test.
import assert from 'node:assert';
import * as http from 'node:http';
import {
  CommandRateLimiter,
  DEVICE_TOKEN_TTL_MS,
  GENERIC_PAIR_ERROR,
  MAX_REMOTE_DEVICES,
  PairingManager,
  REMOTE_PAGE_HTML,
  TvRemoteServer,
  hashToken,
  isAllowedHostHeader,
  isAllowedOriginHeader,
  isGamepadCommand,
  parseRemoteCommand,
  sanitizeDeviceName,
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
  // Pairing auto-closes on success (A5): credentials stop existing.
  assert.equal(pm.isPairingOpen, false);
  assert.equal(pm.currentPairing(), null);
  const spent = pm.pair('10.0.0.3', { qrToken }, 'Phone');
  assert.equal(spent.ok, false);
  assert.equal(spent.errorCode, 'not-open');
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

check('gamepad IPC command set excludes text/pointer/key (A5)', () => {
  for (const raw of [
    { type: 'nav', key: 'select' },
    { type: 'home' },
    { type: 'options' },
    { type: 'section', delta: 1 },
    { type: 'playpause' },
    { type: 'volume', delta: 0.1 },
    { type: 'mute' },
    { type: 'fullscreen' },
  ]) {
    assert.equal(isGamepadCommand(parseRemoteCommand(raw)), true, raw.type);
  }
  for (const raw of [
    { type: 'text', text: 'hello' },
    { type: 'key', key: 'enter' },
    { type: 'pointer-move', dx: 1, dy: 1 },
    { type: 'pointer-click' },
    { type: 'pointer-scroll', dy: 1 },
    { type: 'pointer-show' },
  ]) {
    assert.equal(isGamepadCommand(parseRemoteCommand(raw)), false, raw.type);
  }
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
    // Generic failure: no errorCode oracle for popup state.
    assert.deepEqual(await closedPair.json(), { ok: false, error: GENERIC_PAIR_ERROR });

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
    assert.deepEqual(await afterClosePair.json(), { ok: false, error: GENERIC_PAIR_ERROR });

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

/* --- Deep-audit fixes: expiry/rotation (M-1), rate limit (L-4),
 * server hardening (L-5) --- */

check('device tokens expire after 30 days and the record is dropped', () => {
  let now = 1_000_000_000;
  const pm = new PairingManager(() => now);
  const { code } = pm.setPairingOpen(true);
  const result = pm.pair('10.0.0.2', { code }, 'Phone');
  assert.equal(result.ok, true);
  assert.equal(pm.devices[0].issuedAt, now);
  assert.equal(pm.devices[0].expiresAt, now + DEVICE_TOKEN_TTL_MS);
  now += 29 * 24 * 60 * 60 * 1000;
  assert.ok(pm.authenticate(result.token), 'still valid at 29 days');
  now += 2 * 24 * 60 * 60 * 1000;
  assert.equal(pm.authenticate(result.token), null, 'expired at 31 days');
  assert.equal(pm.devices.length, 0, 'expired record dropped');
});

check('re-pairing the same device identity rotates the token', () => {
  let now = 2_000_000_000;
  const pm = new PairingManager(() => now);
  const first = pm.setPairingOpen(true);
  const r1 = pm.pair('10.0.0.2', { code: first.code }, 'iPhone', 'phone-key-1');
  assert.equal(r1.ok, true);
  now += 60_000;
  const second = pm.setPairingOpen(true);
  const r2 = pm.pair('10.0.0.2', { code: second.code }, 'iPhone', 'phone-key-1');
  assert.equal(r2.ok, true);
  assert.equal(r2.deviceId, r1.deviceId, 'same device record');
  assert.equal(pm.devices.length, 1);
  assert.equal(pm.authenticate(r1.token), null, 'old token invalidated');
  assert.ok(pm.authenticate(r2.token), 'new token works');
  assert.equal(pm.devices[0].issuedAt, now, 'expiry clock restarted');
  // A different device key is a different device.
  const third = pm.setPairingOpen(true);
  const r3 = pm.pair('10.0.0.3', { code: third.code }, 'Android phone', 'phone-key-2');
  assert.equal(r3.ok, true);
  assert.equal(pm.devices.length, 2);
  assert.ok(pm.authenticate(r2.token), 'rotation touched only its own device');
});

check('loadDevices migrates legacy records and drops expired ones', () => {
  const now = 10_000_000_000;
  const pm = new PairingManager(() => now);
  const changed = pm.loadDevices([
    // Paired 40 days ago, pre-expiry record: already expired.
    { id: 'dev-old', name: 'Old', tokenHash: 'a'.repeat(64), createdAt: now - 40 * 86400e3, lastSeenAt: now - 86400e3 },
    // Paired 1 day ago: expiry derives from createdAt.
    { id: 'dev-recent', name: 'Recent', tokenHash: 'b'.repeat(64), createdAt: now - 86400e3, lastSeenAt: now },
    // No timestamps at all: issued at load.
    { id: 'dev-unknown', name: 'Unknown', tokenHash: 'c'.repeat(64), createdAt: 0, lastSeenAt: 0 },
    // Bidi-spoofed name gets cleaned on load.
    { id: 'dev-bidi', name: 'Evil\u202ename', tokenHash: 'd'.repeat(64), createdAt: now, lastSeenAt: now },
  ]);
  assert.equal(changed, true);
  assert.deepEqual(pm.devices.map((d) => d.id).sort(), ['dev-bidi', 'dev-recent', 'dev-unknown']);
  const recent = pm.devices.find((d) => d.id === 'dev-recent');
  assert.equal(recent.expiresAt, now - 86400e3 + DEVICE_TOKEN_TTL_MS);
  const unknown = pm.devices.find((d) => d.id === 'dev-unknown');
  assert.equal(unknown.issuedAt, now);
  assert.equal(unknown.expiresAt, now + DEVICE_TOKEN_TTL_MS);
  assert.equal(pm.devices.find((d) => d.id === 'dev-bidi').name, 'Evilname');
});

check('device names are bidi-stripped at pair time', () => {
  const pm = new PairingManager();
  const { code } = pm.setPairingOpen(true);
  const result = pm.pair('10.0.0.2', { code }, 'My\u202ePhone\u2066');
  assert.equal(result.ok, true);
  assert.equal(pm.devices[0].name, 'MyPhone');
  assert.equal(sanitizeDeviceName('\u202e\u2069'), 'Phone');
  assert.equal(sanitizeDeviceName('  Padded  '), 'Padded');
});

check('in-memory device list is capped at 16 with LRU eviction', () => {
  let now = 4_000_000_000;
  const pm = new PairingManager(() => now);
  let firstToken;
  for (let i = 0; i < MAX_REMOTE_DEVICES + 1; i += 1) {
    const { code } = pm.setPairingOpen(true);
    const r = pm.pair('10.0.0.2', { code }, `Phone ${i}`, `key-${i}`);
    assert.equal(r.ok, true);
    if (i === 0) firstToken = r.token;
    now += 1000;
  }
  assert.equal(pm.devices.length, MAX_REMOTE_DEVICES);
  assert.equal(pm.authenticate(firstToken), null, 'least recently seen evicted');
});

check('state validation derives expiry for legacy devices and keeps new fields', () => {
  const createdAt = 1_700_000_000_000;
  const validated = validateState({
    tabs: [{ id: 'games', name: 'Games', icon: 'gamepad', kind: 'library' }],
    items: [],
    tvRemote: {
      enabled: true,
      devices: [
        { id: 'dev-legacy', name: 'Legacy', tokenHash: 'a'.repeat(64), createdAt, lastSeenAt: createdAt },
        {
          id: 'dev-new', name: 'New', tokenHash: 'b'.repeat(64), createdAt, lastSeenAt: createdAt,
          issuedAt: createdAt + 1000, expiresAt: createdAt + 2000, deviceKeyHash: 'c'.repeat(64),
        },
        { id: 'dev-badkey', name: 'BadKey', tokenHash: 'd'.repeat(64), createdAt, lastSeenAt: createdAt, deviceKeyHash: 'raw-key' },
      ],
    },
  });
  const [legacy, fresh, badkey] = validated.tvRemote.devices;
  assert.equal(legacy.issuedAt, createdAt);
  assert.equal(legacy.expiresAt, createdAt + DEVICE_TOKEN_TTL_MS);
  assert.equal(fresh.issuedAt, createdAt + 1000);
  assert.equal(fresh.expiresAt, createdAt + 2000);
  assert.equal(fresh.deviceKeyHash, 'c'.repeat(64));
  assert.equal(badkey.deviceKeyHash, undefined, 'malformed device key hash dropped');
});

check('command rate limiter: burst of 60, then refill at 30/s', () => {
  let now = 5_000_000;
  const limiter = new CommandRateLimiter(60, 30, () => now);
  for (let i = 0; i < 60; i += 1) assert.equal(limiter.allow('dev-a'), true, `burst ${i}`);
  assert.equal(limiter.allow('dev-a'), false, '61st in the burst denied');
  assert.equal(limiter.allow('dev-b'), true, 'other devices unaffected');
  now += 1000;
  for (let i = 0; i < 30; i += 1) assert.equal(limiter.allow('dev-a'), true, `refill ${i}`);
  assert.equal(limiter.allow('dev-a'), false, 'refill exhausted');
  now += 10_000;
  for (let i = 0; i < 60; i += 1) assert.equal(limiter.allow('dev-a'), true, 'bucket caps at burst size');
  assert.equal(limiter.allow('dev-a'), false);
});

check('Host validation accepts LAN names and IP literals, rejects public DNS', () => {
  for (const ok of ['127.0.0.1:8123', '192.168.1.20:8123', 'localhost:8123', '[::1]:8123', '[fe80::1]:8123', 'my-pc:8123', 'my-pc.local:8123', 'nas.lan:8123', 'tv.home.arpa:8123', '10.0.0.5']) {
    assert.equal(isAllowedHostHeader(ok), true, ok);
  }
  for (const bad of ['evil.example.com:8123', 'example.com', 'attacker.io:8123', 'sub.evil.com:8123', undefined, '', 'has space:8123', 'bad_host!.com:8123', 'example.com.:8123']) {
    assert.equal(isAllowedHostHeader(bad), false, String(bad));
  }
});

check('Origin validation requires same-origin when present', () => {
  assert.equal(isAllowedOriginHeader(undefined, '192.168.1.20:8123'), true, 'absent Origin allowed');
  assert.equal(isAllowedOriginHeader('http://192.168.1.20:8123', '192.168.1.20:8123'), true);
  assert.equal(isAllowedOriginHeader('http://192.168.1.20:9999', '192.168.1.20:8123'), false, 'port mismatch');
  assert.equal(isAllowedOriginHeader('http://evil.example.com', '192.168.1.20:8123'), false);
  assert.equal(isAllowedOriginHeader('null', '192.168.1.20:8123'), false);
  assert.equal(isAllowedOriginHeader('https://192.168.1.20:8123', '192.168.1.20:8123'), false, 'scheme must be http');
  assert.equal(isAllowedOriginHeader('not a url', '192.168.1.20:8123'), false);
});

const rawRequest = (port, { method = 'POST', path = '/api/control', headers = {}, body } = {}) =>
  new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        setHost: false,
        headers: { 'Content-Type': 'application/json', Host: `127.0.0.1:${port}`, ...headers },
      },
      (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => {
          let parsed = null;
          try { parsed = JSON.parse(data); } catch { parsed = data; }
          resolve({ status: res.statusCode, body: parsed });
        });
      }
    );
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });

await checkAsync('server: generic pair errors, Host/Origin rejection, 429s, expiry, rotation', async () => {
  let now = 6_000_000_000;
  let devicesChanged = 0;
  const commands = [];
  const server = new TvRemoteServer(
    {
      onCommand: (c) => commands.push(c),
      getPublicState: () => ({ nowPlaying: null, playing: false, volume: 0.5, muted: false, fullscreen: false, view: 'home', trackpad: true }),
      onDevicesChanged: () => { devicesChanged += 1; },
    },
    () => now
  );
  const port = await server.start(0);
  try {
    // Generic pair errors: closed popup, wrong code, and the
    // rate-limited 6th attempt are indistinguishable.
    const closed = await rawRequest(port, { path: '/api/pair', body: { code: '1234', name: 'P' } });
    const { code } = server.pairing.setPairingOpen(true);
    const wrong = code === '9999' ? '0000' : '9999';
    let wrongRes;
    for (let i = 0; i < 5; i += 1) {
      wrongRes = await rawRequest(port, { path: '/api/pair', body: { code: wrong, name: 'P' } });
    }
    const limited = await rawRequest(port, { path: '/api/pair', body: { code: wrong, name: 'P' } });
    for (const res of [closed, wrongRes, limited]) {
      assert.equal(res.status, 403);
      assert.deepEqual(res.body, { ok: false, error: GENERIC_PAIR_ERROR });
    }

    // Host / Origin hardening.
    const badHost = await rawRequest(port, { method: 'GET', path: '/', headers: { Host: 'evil.example.com:8123' } });
    assert.equal(badHost.status, 403, 'public DNS Host rejected');
    const lanHost = await rawRequest(port, { method: 'GET', path: '/', headers: { Host: `my-pc.local:${port}` } });
    assert.equal(lanHost.status, 200, 'LAN mDNS Host accepted');
    const badOrigin = await rawRequest(port, { path: '/api/pair', headers: { Origin: 'http://evil.example.com' }, body: { code, name: 'P' } });
    assert.equal(badOrigin.status, 403, 'cross-origin POST rejected');
    const nullOrigin = await rawRequest(port, { path: '/api/pair', headers: { Origin: 'null' }, body: { code, name: 'P' } });
    assert.equal(nullOrigin.status, 403, 'Origin: null rejected');

    // Pair with a same-origin Origin (what the phone page sends).
    server.pairing.refreshPairing();
    const freshCode = server.pairing.currentPairing().code;
    const pairRes = await rawRequest(port, {
      path: '/api/pair',
      headers: { Origin: `http://127.0.0.1:${port}` },
      body: { code: freshCode, name: 'Test\u202ePhone', deviceKey: 'phone-key-1' },
    });
    assert.equal(pairRes.status, 200);
    const token1 = pairRes.body.token;
    assert.equal(server.pairing.devices[0].name, 'TestPhone', 'bidi stripped over HTTP');

    // Rate limit: 60-command burst passes, the 61st is a 429.
    let lastStatus = 0;
    for (let i = 0; i < 61; i += 1) {
      const res = await rawRequest(port, {
        headers: { Authorization: `Bearer ${token1}` },
        body: { type: 'nav', key: 'down' },
      });
      lastStatus = res.status;
      if (i < 60) assert.equal(res.status, 200, `command ${i + 1}`);
    }
    assert.equal(lastStatus, 429, '61st command rate-limited');
    assert.equal(commands.length, 60, 'rate-limited command not dispatched');
    now += 2000;
    const afterRefill = await rawRequest(port, {
      headers: { Authorization: `Bearer ${token1}` },
      body: { type: 'home' },
    });
    assert.equal(afterRefill.status, 200, 'bucket refills');

    // Rotation over HTTP: same deviceKey re-pairs, old token dies.
    const reopened = server.pairing.setPairingOpen(true);
    const pair2 = await rawRequest(port, {
      path: '/api/pair',
      body: { code: reopened.code, name: 'Test Phone', deviceKey: 'phone-key-1' },
    });
    assert.equal(pair2.status, 200);
    const token2 = pair2.body.token;
    assert.notEqual(token2, token1);
    assert.equal(server.pairing.devices.length, 1);
    const oldTokenRes = await rawRequest(port, {
      headers: { Authorization: `Bearer ${token1}` },
      body: { type: 'home' },
    });
    assert.equal(oldTokenRes.status, 401, 'rotated-out token rejected');
    const newTokenRes = await rawRequest(port, {
      headers: { Authorization: `Bearer ${token2}` },
      body: { type: 'home' },
    });
    assert.equal(newTokenRes.status, 200);

    // Expiry over HTTP: 31 days later the token is dead and the
    // record is pruned (persisted via onDevicesChanged).
    const changedBefore = devicesChanged;
    now += DEVICE_TOKEN_TTL_MS + 1000;
    const expiredRes = await rawRequest(port, {
      headers: { Authorization: `Bearer ${token2}` },
      body: { type: 'home' },
    });
    assert.equal(expiredRes.status, 401, 'expired token rejected');
    assert.equal(server.pairing.devices.length, 0);
    assert.ok(devicesChanged > changedBefore, 'expiry prune persisted');
  } finally {
    await server.stop();
  }
});

console.log(`\n${passed} tv-remote checks passed`);
