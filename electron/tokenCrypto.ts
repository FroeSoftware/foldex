/**
 * Portal restore-token storage encoding (user's pick, 2026-12-20:
 * "Encrypt the token with the keyring"). Mirrors the IPTV
 * credential-URL treatment in main.ts: when a real keyring backend
 * exists the token is stored only as an `enc:v1:` safeStorage blob;
 * with no keyring it falls back to the owner-only (0600) state file
 * in plaintext, exactly like credential URLs. Pure helpers with
 * injected crypto so the encoding is unit-testable without Electron.
 */

export interface TokenCrypto {
  /** True when a real keyring backend can encrypt (not basic_text). */
  available: boolean;
  /** Encrypt plaintext -> `enc:v1:` + base64 blob; null on keyring failure. */
  encrypt: (plain: string) => string | null;
  /** Decrypt an `enc:v1:` blob; null when undecryptable. */
  decrypt: (blob: string) => string | null;
}

export interface StoredRestoreToken {
  /** Legacy/plaintext form (no-keyring fallback only). */
  portalRestoreToken?: string;
  /** Keyring-encrypted form (`enc:v1:` + base64). */
  portalRestoreTokenEnc?: string;
}

export const ENC_PREFIX = 'enc:v1:';

/**
 * Encode the in-memory token for state. With a keyring only the
 * encrypted blob is stored; without one, plaintext rides the 0600
 * state file (the documented fallback, same as IPTV credentials).
 */
export function encodeRestoreToken(
  token: string | null,
  crypto: TokenCrypto
): StoredRestoreToken {
  if (!token) return {};
  if (crypto.available) {
    const enc = crypto.encrypt(token);
    if (enc) return { portalRestoreTokenEnc: enc };
    // Keyring failed mid-session: same documented plaintext
    // fallback as no keyring, never a broken save.
  }
  return { portalRestoreToken: token };
}

/**
 * Decode a stored token at load. An encrypted blob that fails to
 * decrypt (crafted, or keyring changed) is discarded — the result
 * is simply "no token", so the portal consent dialog appears again
 * on next TV entry; never a crash, never trust in the blob. A
 * legacy plaintext token is returned with `migrated: true` when a
 * keyring exists, so the caller can re-persist it encrypted and
 * drop the plaintext field.
 */
export function decodeRestoreToken(
  stored: StoredRestoreToken | null | undefined,
  crypto: TokenCrypto
): { token: string | null; migrated: boolean } {
  if (!stored || typeof stored !== 'object') return { token: null, migrated: false };
  const enc = stored.portalRestoreTokenEnc;
  if (typeof enc === 'string' && enc.startsWith(ENC_PREFIX)) {
    const plain = crypto.decrypt(enc);
    return { token: plain && plain.length > 0 ? plain : null, migrated: false };
  }
  const plain = stored.portalRestoreToken;
  if (typeof plain === 'string' && plain.length > 0) {
    return { token: plain, migrated: crypto.available };
  }
  return { token: null, migrated: false };
}
