import { createHash } from 'node:crypto';
import { parseHttpUrl } from './security';

/**
 * Web-section bookmarks: pure helpers shared by state validation, the
 * main-process web view, and tests.
 *
 * A bookmark is a user-pasted link opened in a sandboxed embedded
 * view. Only http/https URLs are ever accepted — a crafted state file
 * or a hostile renderer must not turn a bookmark into a file:// or
 * javascript: navigation.
 */

export const MAX_WEB_BOOKMARKS = 500;
export const MAX_WEB_BOOKMARK_TITLE = 200;
export const MAX_WEB_BOOKMARK_URL = 8192;

/**
 * Validate + normalize a bookmark URL. Returns the canonical href for
 * http/https URLs, null for anything else (other schemes, malformed
 * input, embedded credentials are kept — some sites use them — but
 * control characters and whitespace-only input are rejected).
 */
export function validateWebUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_WEB_BOOKMARK_URL) return null;
  if (/[\u0000-\u0020\u007f]/.test(trimmed)) return null;
  const parsed = parseHttpUrl(trimmed);
  if (!parsed) return null;
  if (!parsed.hostname) return null;
  return parsed.href;
}

/**
 * Persistent session partition for one bookmark, so site logins
 * survive the view being destroyed and recreated. Derived from a
 * hash of the bookmark id: partition names must be safe, stable, and
 * free of user-controlled characters.
 */
export function partitionForBookmark(bookmarkId: string): string {
  const digest = createHash('sha256').update(bookmarkId, 'utf8').digest('hex');
  return `persist:nassau-web-${digest.slice(0, 24)}`;
}

/**
 * User-agent for web-section views: a plain desktop Chrome string
 * whose version is the runtime's real Chromium version. The default
 * Electron UA carries the app token (`nassau/0.5.3`), which video
 * sites treat as an unknown browser; a version-true Chrome UA is
 * what the embedded Chromium actually is, and it stays consistent
 * with the UA client hints the runtime sends.
 */
export function chromeUserAgent(chromeVersion: string | undefined): string {
  const version =
    chromeVersion && /^\d+\.\d+\.\d+\.\d+$/.test(chromeVersion) ? chromeVersion : '140.0.0.0';
  return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Safari/537.36`;
}
