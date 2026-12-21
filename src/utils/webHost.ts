/**
 * Host display for embedded web sections (audit A6). Web sections
 * deliberately have no address bar, so the toolbar shows the current
 * host + scheme instead: a bookmarked site that redirects (or is
 * compromised) into a look-alike login page must not be able to hide
 * where the user actually is.
 */

export interface WebHostInfo {
  /** Current host as shown to the user (punycode IDN, port if any). */
  host: string;
  /** True for https, false for plain http. */
  secure: boolean;
  /** True when the current host differs from the bookmark's host. */
  differentHost: boolean;
  /** The bookmark's host, for the different-host explanation. */
  bookmarkHost: string;
}

function parseWebUrl(raw: string | null | undefined): URL | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Host comparison ignores a leading "www." only: bookmarking
 * youtube.com and landing on www.youtube.com is the same site, but
 * any other subdomain change (accounts., login., evil.) is flagged.
 */
function comparableHost(hostname: string): string {
  const lower = hostname.toLowerCase();
  return lower.startsWith('www.') ? lower.slice(4) : lower;
}

/**
 * Describe the embedded view's current location relative to its
 * bookmark. Returns null before the first navigation commits (or for
 * non-http(s) URLs, which the view never loads).
 */
export function webHostInfo(
  currentUrl: string | null | undefined,
  bookmarkUrl: string | null | undefined
): WebHostInfo | null {
  const current = parseWebUrl(currentUrl);
  if (!current) return null;
  const bookmark = parseWebUrl(bookmarkUrl);
  return {
    // URL.host keeps punycode (xn--) for IDN hosts, so a homograph
    // domain cannot render as the real name, and keeps a non-default
    // port visible.
    host: current.host,
    secure: current.protocol === 'https:',
    differentHost: bookmark
      ? comparableHost(current.hostname) !== comparableHost(bookmark.hostname)
      : false,
    bookmarkHost: bookmark ? bookmark.host : '',
  };
}
