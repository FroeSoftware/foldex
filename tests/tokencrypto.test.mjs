// Logic tests for electron/tokenCrypto.ts — run via npm test.
import assert from 'node:assert/strict';
import {
  decodeRestoreToken,
  encodeRestoreToken,
  ENC_PREFIX,
} from '../electron/tokenCrypto.ts';
import { validateState } from '../electron/stateValidation.ts';

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`ok - ${name}`); };

// Fake safeStorage: reversible XOR+base64, like the real thing's shape.
const fakeCrypto = {
  available: true,
  encrypt: (plain) =>
    ENC_PREFIX +
    Buffer.from([...plain].map((c) => String.fromCharCode(c.charCodeAt(0) ^ 0x5a)).join(''), 'utf8').toString('base64'),
  decrypt: (blob) => {
    try {
      const b64 = blob.slice(ENC_PREFIX.length);
      // Real safeStorage throws on garbage; be strict like it.
      if (!/^[A-Za-z0-9+/=]+$/.test(b64)) return null;
      const raw = Buffer.from(b64, 'base64').toString('utf8');
      if (!raw || Buffer.from(raw, 'utf8').toString('base64') !== b64) return null;
      return [...raw].map((c) => String.fromCharCode(c.charCodeAt(0) ^ 0x5a)).join('');
    } catch {
      return null;
    }
  },
};
const noKeyring = { ...fakeCrypto, available: false };

check('keyring: round-trip encrypt/decrypt, only blob stored', () => {
  const stored = encodeRestoreToken('token-abc-123', fakeCrypto);
  assert.equal(stored.portalRestoreToken, undefined);
  assert.ok(stored.portalRestoreTokenEnc.startsWith(ENC_PREFIX));
  assert.ok(!stored.portalRestoreTokenEnc.includes('token-abc-123'));
  const decoded = decodeRestoreToken(stored, fakeCrypto);
  assert.equal(decoded.token, 'token-abc-123');
  assert.equal(decoded.migrated, false);
});

check('no keyring: plaintext fallback (0600 state file)', () => {
  const stored = encodeRestoreToken('token-abc-123', noKeyring);
  assert.deepEqual(stored, { portalRestoreToken: 'token-abc-123' });
  const decoded = decodeRestoreToken(stored, noKeyring);
  assert.equal(decoded.token, 'token-abc-123');
  assert.equal(decoded.migrated, false);
});

check('crafted/undecryptable blob is discarded, not trusted', () => {
  const crafted = { portalRestoreTokenEnc: ENC_PREFIX + '!!!not-base64!!!' };
  assert.equal(decodeRestoreToken(crafted, fakeCrypto).token, null);
  const wrongKey = {
    ...fakeCrypto,
    decrypt: () => null,
  };
  const stored = encodeRestoreToken('token-abc-123', fakeCrypto);
  assert.equal(decodeRestoreToken(stored, wrongKey).token, null);
  assert.equal(decodeRestoreToken({ portalRestoreTokenEnc: 'garbage' }, fakeCrypto).token, null);
  assert.equal(decodeRestoreToken(null, fakeCrypto).token, null);
  assert.equal(decodeRestoreToken({}, fakeCrypto).token, null);
});

check('legacy plaintext migrates when a keyring exists', () => {
  const legacy = { portalRestoreToken: 'old-token' };
  const decoded = decodeRestoreToken(legacy, fakeCrypto);
  assert.equal(decoded.token, 'old-token');
  assert.equal(decoded.migrated, true);
  const reEncoded = encodeRestoreToken(decoded.token, fakeCrypto);
  assert.equal(reEncoded.portalRestoreToken, undefined);
  assert.ok(reEncoded.portalRestoreTokenEnc.startsWith(ENC_PREFIX));
});

check('no token encodes to empty stored form', () => {
  assert.deepEqual(encodeRestoreToken(null, fakeCrypto), {});
  assert.deepEqual(encodeRestoreToken('', fakeCrypto), {});
});

const minimalState = (tvRemoteSystem) => ({
  tabs: [{ id: 'games', name: 'Games', kind: 'library', icon: 'gamepad' }],
  items: [],
  subsections: [],
  tvRemoteSystem,
});

check('validation keeps a well-shaped encrypted blob', () => {
  const stored = encodeRestoreToken('token-abc-123', fakeCrypto);
  const validated = validateState(minimalState(stored), '/tmp/nassau-test-covers');
  assert.deepEqual(validated.tvRemoteSystem, stored);
});

check('validation drops malformed blobs and oversized tokens', () => {
  const bad = validateState(
    minimalState({ portalRestoreTokenEnc: ENC_PREFIX + 'not base64!' }),
    '/tmp/nassau-test-covers'
  );
  assert.deepEqual(bad.tvRemoteSystem, {});
  const oversized = validateState(
    minimalState({ portalRestoreToken: 'x'.repeat(600) }),
    '/tmp/nassau-test-covers'
  );
  assert.deepEqual(oversized.tvRemoteSystem, {});
  const control = validateState(
    minimalState({ portalRestoreToken: 'a\u0007b' }),
    '/tmp/nassau-test-covers'
  );
  assert.deepEqual(control.tvRemoteSystem, {});
});

check('validation keeps legacy plaintext token (migration input)', () => {
  const validated = validateState(
    minimalState({ portalRestoreToken: 'old-token' }),
    '/tmp/nassau-test-covers'
  );
  assert.deepEqual(validated.tvRemoteSystem, { portalRestoreToken: 'old-token' });
});

console.log(`\n${passed} tokencrypto tests passed`);
