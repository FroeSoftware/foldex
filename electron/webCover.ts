import { parseHttpUrl, urlHostIsPrivateOrLocal } from './security';

/**
 * Web-bookmark cover art: pick a representative image for a bookmarked
 * site (og:image, twitter:image, touch/icon links, favicon) so TV-mode
 * bookmark cards can show real art instead of a globe placeholder.
 *
 * Kept free of Electron imports so the parsing/sniffing/planning logic
 * is unit-testable; the main process injects the network + cache
 * operations (see coverFetcher.ts for the Electron-backed deps).
 *
 * Privacy rules mirror library cover fetching:
 * - public hosts only — private/LAN/localhost bookmarks are never
 *   contacted (the embedded web view may show LAN sites, but cover
 *   fetching must not probe them);
 * - https only — http bookmarks are upgraded to https for the fetch,
 *   and a site that only answers on http simply gets no cover;
 * - consent-gated by the caller (coverAutoFetchAllowed) with the exact
 *   semantics library auto-fetch uses.
 */

/** A bookmark with no cover is not re-checked for 30 days. */
export const WEB_COVER_MISS_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** HTML is only scanned for <head> metadata; stop reading past this. */
export const MAX_WEB_COVER_HTML_BYTES = 512 * 1024;

/** Images smaller than this are trackers/spacers, not cover art. */
export const MIN_WEB_COVER_IMAGE_BYTES = 100;

/** At most this many candidate downloads per bookmark fetch. */
export const MAX_WEB_COVER_ATTEMPTS = 3;

export type WebCoverImageType = 'jpeg' | 'png' | 'webp' | 'gif' | 'ico';

/** File extension for a sniffed type (jpeg normalizes to .jpg). */
export function webCoverExtension(type: WebCoverImageType): string {
  return type === 'jpeg' ? '.jpg' : `.${type}`;
}

/**
 * Identify an image by magic bytes. Remote servers lie about
 * Content-Type (error pages served as image/png are common), so the
 * bytes decide. Returns null for anything unrecognized.
 */
export function sniffImageType(bytes: Uint8Array): WebCoverImageType | null {
  if (bytes.length < 4) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'png';
  }
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return 'gif'; // GIF8
  }
  if (bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x01 && bytes[3] === 0x00) {
    return 'ico';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && // RIFF
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50 // WEBP
  ) {
    return 'webp';
  }
  return null;
}

/**
 * Whether automatic cover fetching may run at all. Mirrors the
 * renderer's library auto-fetch gate exactly: the Settings toggle
 * defaults on (only an explicit false disables it), and the one-time
 * consent must have been granted (undefined = not asked = no fetch).
 */
export function coverAutoFetchAllowed(display: {
  autoFetchCovers?: unknown;
  coverFetchConsent?: unknown;
} | null | undefined): boolean {
  if (!display) return false;
  return display.autoFetchCovers !== false && display.coverFetchConsent === true;
}

/** Whether a bookmark should be (re)checked for a cover right now. */
export function webCoverNeedsFetch(
  bookmark: { coverPath?: unknown; coverCheckedAt?: unknown },
  now: number
): boolean {
  if (typeof bookmark.coverPath === 'string' && bookmark.coverPath.length > 0) return false;
  const checkedAt = bookmark.coverCheckedAt;
  if (typeof checkedAt === 'number' && Number.isFinite(checkedAt) && checkedAt >= 0) {
    return now - checkedAt >= WEB_COVER_MISS_TTL_MS;
  }
  return true;
}

export type WebCoverFetchPlan =
  | { fetchUrl: string }
  | { skip: 'private-host' | 'invalid-url' };

/**
 * Decide whether a bookmark URL may be fetched for a cover, and at
 * what address. Private/LAN/localhost hosts are skipped without any
 * network traffic; http is upgraded to https (same host and path).
 */
export function planWebCoverFetch(rawUrl: string): WebCoverFetchPlan {
  const parsed = parseHttpUrl(rawUrl);
  if (!parsed || !parsed.hostname) return { skip: 'invalid-url' };
  if (urlHostIsPrivateOrLocal(parsed.href)) return { skip: 'private-host' };
  if (parsed.protocol === 'http:') {
    parsed.protocol = 'https:';
    // An explicit :80 on the http URL would point https at the wrong
    // port; drop it so the default https port is used.
    if (parsed.port === '80') parsed.port = '';
  }
  return { fetchUrl: parsed.href };
}

/* --- HTML candidate parsing --- */

function decodeAttrEntities(value: string): string {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

/** Parse the attributes of one tag's inner text (name -> value, lowercased names). */
function parseTagAttrs(tagInner: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const re = /([a-zA-Z][a-zA-Z0-9-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`=<>]+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tagInner)) !== null) {
    const name = m[1].toLowerCase();
    if (!attrs.has(name)) attrs.set(name, decodeAttrEntities(m[2] ?? m[3] ?? m[4] ?? ''));
  }
  return attrs;
}

/** Largest dimension in a sizes attribute ("180x180", "16x16 32x32"); 0 when absent/unparsable. */
function largestSize(sizes: string | undefined): number {
  if (!sizes) return 0;
  let best = 0;
  for (const part of sizes.toLowerCase().split(/\s+/)) {
    const m = /^(\d+)x(\d+)$/.exec(part);
    if (m) best = Math.max(best, Number(m[1]), Number(m[2]));
  }
  return best;
}

/** Resolve a candidate against the page URL; null when unusable for a public https fetch. */
function resolveCandidate(raw: string, pageUrl: URL): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /^data:/i.test(trimmed)) return null;
  let resolved: URL;
  try {
    resolved = new URL(trimmed, pageUrl);
  } catch {
    return null;
  }
  if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
  if (!resolved.hostname) return null;
  if (urlHostIsPrivateOrLocal(resolved.href)) return null;
  if (resolved.protocol === 'http:') {
    resolved.protocol = 'https:';
    if (resolved.port === '80') resolved.port = '';
  }
  return resolved.href;
}

/**
 * Cover-image candidates from a page's HTML, best first:
 * og:image, twitter:image, apple-touch-icon (largest), icon links
 * (largest, preferring >= 96px), then /favicon.ico. Relative and
 * protocol-relative URLs resolve against the final page URL; data:
 * URIs and private-host targets are dropped. Malformed HTML still
 * yields the favicon fallback. An unparsable page URL yields [].
 */
export function parseCoverCandidates(html: string, pageUrl: string): string[] {
  const page = parseHttpUrl(pageUrl);
  if (!page) return [];

  const og: string[] = [];
  const ogUrl: string[] = [];
  const twitter: string[] = [];
  const apple: { url: string; size: number }[] = [];
  const icons: { url: string; size: number }[] = [];

  const tagRe = /<(meta|link)\b([^>]*)>/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html)) !== null) {
    const attrs = parseTagAttrs(m[2]);
    if (m[1].toLowerCase() === 'meta') {
      const key = (attrs.get('property') ?? attrs.get('name') ?? '').trim().toLowerCase();
      const content = attrs.get('content');
      if (!content) continue;
      if (key === 'og:image') og.push(content);
      else if (key === 'og:image:url') ogUrl.push(content);
      else if (key === 'twitter:image' || key === 'twitter:image:src') twitter.push(content);
    } else {
      const href = attrs.get('href');
      if (!href) continue;
      const rel = (attrs.get('rel') ?? '').trim().toLowerCase();
      const relTokens = rel.split(/\s+/).filter(Boolean);
      if (relTokens.includes('apple-touch-icon') || relTokens.includes('apple-touch-icon-precomposed')) {
        apple.push({ url: href, size: largestSize(attrs.get('sizes')) });
      } else if (relTokens.includes('icon')) {
        // mask-icon is a monochrome SVG silhouette, not cover art.
        if (relTokens.includes('mask-icon')) continue;
        icons.push({ url: href, size: largestSize(attrs.get('sizes')) });
      }
    }
  }

  apple.sort((a, b) => b.size - a.size);
  // Prefer the largest icon at least 96px; smaller icons only when
  // nothing bigger exists (they still beat the bare favicon guess).
  icons.sort((a, b) => {
    const aBig = a.size >= 96 ? 1 : 0;
    const bBig = b.size >= 96 ? 1 : 0;
    if (aBig !== bBig) return bBig - aBig;
    return b.size - a.size;
  });

  const ordered = [
    ...og,
    ...ogUrl,
    ...twitter,
    ...apple.map((a) => a.url),
    ...icons.map((i) => i.url),
    `${page.origin}/favicon.ico`,
  ];

  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ordered) {
    const resolved = resolveCandidate(raw, page);
    if (!resolved || seen.has(resolved)) continue;
    seen.add(resolved);
    out.push(resolved);
    if (out.length >= 16) break;
  }
  return out;
}

/* --- Fetch orchestration (network + storage injected by main) --- */

export interface WebCoverDeps {
  /** Fetch a page's HTML (bounded); null on any failure. finalUrl is post-redirect. */
  fetchHtml: (url: string) => Promise<{ html: string; finalUrl: string } | null>;
  /** Download image bytes (bounded, public https only); null on any failure. */
  fetchImageBytes: (url: string) => Promise<Uint8Array | null>;
  /** Persist verified image bytes into the cover cache; returns the stored path. */
  storeCover: (bytes: Uint8Array, type: WebCoverImageType) => string;
}

export type WebCoverResult = { coverPath: string } | { none: true };

/**
 * Fetch a cover for one bookmark URL. Private hosts return none
 * without touching the network. Candidates are tried best-first;
 * a candidate only counts when its bytes sniff as a real image of
 * at least MIN_WEB_COVER_IMAGE_BYTES. The caller stamps
 * coverCheckedAt on a none outcome (negative cache) — but only when
 * the consent gate was open; a closed gate must not stamp, so
 * enabling consent later backfills.
 */
export async function fetchWebCover(
  bookmarkUrl: string,
  deps: WebCoverDeps
): Promise<WebCoverResult> {
  const plan = planWebCoverFetch(bookmarkUrl);
  if ('skip' in plan) return { none: true };

  const page = await deps.fetchHtml(plan.fetchUrl);
  if (!page) return { none: true };

  const candidates = parseCoverCandidates(page.html, page.finalUrl || plan.fetchUrl);
  let attempts = 0;
  for (const candidate of candidates) {
    if (attempts >= MAX_WEB_COVER_ATTEMPTS) break;
    attempts += 1;
    const bytes = await deps.fetchImageBytes(candidate);
    if (!bytes || bytes.length < MIN_WEB_COVER_IMAGE_BYTES) continue;
    const type = sniffImageType(bytes);
    if (!type) continue;
    try {
      return { coverPath: deps.storeCover(bytes, type) };
    } catch {
      return { none: true };
    }
  }
  return { none: true };
}
