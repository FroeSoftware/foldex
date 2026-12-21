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

/**
 * Negative-cache key for library cover misses:
 * `${sourceType}:${cleanTitle.toLowerCase()}` where cleanTitle has
 * parentheticals removed and whitespace collapsed. Shared by the
 * fetcher and the delete-cascade prune (B14) so they always agree;
 * returns null for titles too short to look up.
 */
export function coverMissKey(title: unknown, sourceType: unknown): string | null {
  if (typeof title !== 'string') return null;
  const cleanTitle = title
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleanTitle.length < 2) return null;
  const type = typeof sourceType === 'string' && sourceType ? sourceType : 'game';
  return `${type}:${cleanTitle.toLowerCase()}`;
}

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

/* --- Image dimension caps (audit B8) ---
 * Magic bytes alone don't stop decoder bombs: a tiny file can declare
 * gigapixel dimensions. Parse the header dimensions (PNG IHDR, JPEG
 * SOF, WebP VP8/VP8L/VP8X, GIF, ICO) and refuse anything over
 * 8192px per side or 64 megapixels before bytes reach the cache. */

export const MAX_IMAGE_DIMENSION_PX = 8192;
export const MAX_IMAGE_PIXELS = 64_000_000;

export interface ImageDimensions {
  width: number;
  height: number;
  type: WebCoverImageType;
}

function pngDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 24) return null;
  // First chunk must be IHDR; width/height are big-endian u32 at 16/20.
  if (
    bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52
  ) {
    return null;
  }
  const width = ((bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19]) >>> 0;
  const height = ((bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23]) >>> 0;
  return width > 0 && height > 0 ? { width, height, type: 'png' } : null;
}

function jpegDimensions(bytes: Uint8Array): ImageDimensions | null {
  // Walk marker segments until a Start-Of-Frame (C0-CF except C4/C8/CC).
  let pos = 2; // past SOI (FF D8)
  while (pos + 4 <= bytes.length) {
    if (bytes[pos] !== 0xff) return null;
    let marker = bytes[pos + 1];
    // Skip padding FF bytes.
    while (marker === 0xff && pos + 2 < bytes.length) {
      pos += 1;
      marker = bytes[pos + 1];
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      pos += 2; // standalone markers carry no segment
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null; // EOI/SOS before SOF
    const segLen = (bytes[pos + 2] << 8) | bytes[pos + 3];
    if (segLen < 2 || pos + 2 + segLen > bytes.length + 2) {
      // Segment may run past a truncated prefix; SOF is what we need.
      if (!(marker >= 0xc0 && marker <= 0xcf)) return null;
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (pos + 9 > bytes.length) return null;
      const height = (bytes[pos + 5] << 8) | bytes[pos + 6];
      const width = (bytes[pos + 7] << 8) | bytes[pos + 8];
      return width > 0 && height > 0 ? { width, height, type: 'jpeg' } : null;
    }
    if (segLen < 2) return null;
    pos += 2 + segLen;
  }
  return null;
}

function webpDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 21) return null;
  const fourcc = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  if (fourcc === 'VP8X') {
    if (bytes.length < 30) return null;
    const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
    const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
    return { width, height, type: 'webp' };
  }
  if (fourcc === 'VP8L') {
    if (bytes.length < 25 || bytes[20] !== 0x2f) return null;
    const bits =
      bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24);
    const width = 1 + (bits & 0x3fff);
    const height = 1 + ((bits >>> 14) & 0x3fff);
    return { width, height, type: 'webp' };
  }
  if (fourcc === 'VP8 ') {
    // Lossy: 3-byte frame tag, 9D 01 2A start code, then 14-bit dims.
    if (bytes.length < 30) return null;
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
    const width = (bytes[26] | (bytes[27] << 8)) & 0x3fff;
    const height = (bytes[28] | (bytes[29] << 8)) & 0x3fff;
    return width > 0 && height > 0 ? { width, height, type: 'webp' } : null;
  }
  return null;
}

/** Header dimensions for a sniffed image, or null when unparseable. */
export function parseImageDimensions(bytes: Uint8Array): ImageDimensions | null {
  const type = sniffImageType(bytes);
  if (!type) return null;
  switch (type) {
    case 'png':
      return pngDimensions(bytes);
    case 'jpeg':
      return jpegDimensions(bytes);
    case 'webp':
      return webpDimensions(bytes);
    case 'gif': {
      if (bytes.length < 10) return null;
      const width = bytes[6] | (bytes[7] << 8);
      const height = bytes[8] | (bytes[9] << 8);
      return width > 0 && height > 0 ? { width, height, type } : null;
    }
    case 'ico': {
      if (bytes.length < 8) return null;
      const width = bytes[6] === 0 ? 256 : bytes[6];
      const height = bytes[7] === 0 ? 256 : bytes[7];
      return { width, height, type };
    }
  }
}

/**
 * Whether image bytes may enter a cache: recognized type (ICO
 * excluded — cover art is never an icon), parseable dimensions, and
 * within the per-side / total-pixel caps. Unparseable headers are
 * refused rather than trusted (audit B8).
 */
export function imageWithinDimensionCap(bytes: Uint8Array): boolean {
  const dims = parseImageDimensions(bytes);
  if (!dims || dims.type === 'ico') return false;
  return dimensionsWithinCaps(dims);
}

/** Per-side + total-pixel caps on already-parsed dimensions. */
export function dimensionsWithinCaps(dims: ImageDimensions): boolean {
  if (dims.width > MAX_IMAGE_DIMENSION_PX || dims.height > MAX_IMAGE_DIMENSION_PX) {
    return false;
  }
  return dims.width * dims.height <= MAX_IMAGE_PIXELS;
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
    // Decoder-bomb guard (B8): header dimensions must parse and fit
    // the caps. ICO stays allowed here — favicons are legit covers.
    const dims = parseImageDimensions(bytes);
    if (!dims || !dimensionsWithinCaps(dims)) continue;
    try {
      return { coverPath: deps.storeCover(bytes, type) };
    } catch {
      return { none: true };
    }
  }
  return { none: true };
}
