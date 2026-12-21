import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { app, net } from 'electron';
import {
  createPinnedFetchWithFallback,
  ensurePrivateDir,
  fetchWithRedirectValidation,
  MAX_IMAGE_RESPONSE_BYTES,
  MAX_JSON_RESPONSE_BYTES,
  MAX_SMALL_JSON_FILE_BYTES,
  parseHttpUrl,
  readBufferWithCap,
  readFilePrefixSync,
  readTextFileWithinCapSync,
  readTextWithCap,
  urlHostIsPrivateOrLocal,
  writePrivateFileSync,
  type HostResolver,
} from './security';
import {
  coverMissKey,
  imageWithinDimensionCap,
  MAX_WEB_COVER_HTML_BYTES,
  sniffImageType,
  webCoverExtension,
} from './webCover';

function userAgent(): string {
  // Wikimedia asks API clients for a descriptive UA with a contact
  // point; the project page serves that without personal data (L6).
  return `Nassau/${app.getVersion()} (+https://github.com/FroeSoftware/nassau)`;
}

/** DNS resolver injected by main so redirect hops can be checked for rebinding. */
let hostResolver: HostResolver | undefined;
export function setCoverHostResolver(resolver: HostResolver): void {
  hostResolver = resolver;
}

export function getCoverCacheDir(): string {
  return ensurePrivateDir(path.join(app.getPath('userData'), 'cover-cache'));
}

const FETCH_TIMEOUT_MS = 15000;

/** net.fetch adapted to the redirect-validating wrapper's fetch shape. */
const netFetch = (
  u: string,
  init?: { method?: string; headers?: Record<string, string>; redirect?: string; signal?: AbortSignal }
) => net.fetch(u, init as Parameters<typeof net.fetch>[1]);

/**
 * DNS-pinned fetch (audit B2): connects to a validated address so the
 * connect-time resolution cannot diverge from the checked one.
 * Transport failures fall back to net.fetch; private-host rejections
 * never do.
 */
const pinnedFetch = createPinnedFetchWithFallback(
  (hostname) => (hostResolver ? hostResolver(hostname) : Promise.resolve([])),
  netFetch
);

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetchWithRedirectValidation(
      pinnedFetch,
      url,
      {
        headers: { 'User-Agent': userAgent() },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
      { allowPrivateHosts: false, requireHttps: true },
      hostResolver
    );
    if (!res.ok) return null;
    const text = await readTextWithCap(res, MAX_JSON_RESPONSE_BYTES, 'Cover lookup');
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

async function downloadToCache(imageUrl: string, key: string): Promise<string | null> {
  try {
    // Cover URLs come from third-party API responses: only fetch public
    // https images, never LAN/localhost targets.
    const parsed = parseHttpUrl(imageUrl);
    if (!parsed || parsed.protocol !== 'https:' || urlHostIsPrivateOrLocal(imageUrl)) {
      return null;
    }
    const hash = crypto.createHash('sha1').update(key).digest('hex').slice(0, 16);
    const cacheDir = getCoverCacheDir();

    // Cache hit: re-verify the stored bytes before trusting them —
    // a pre-fix or tampered cache file must not be served as a
    // cover (audit B8). Headers live in the first bytes; a 1 MiB
    // prefix covers every format's dimension fields (JPEG SOF can
    // sit behind large APP/EXIF segments).
    for (const ext of ['.jpg', '.jpeg', '.png', '.webp', '.gif']) {
      const cached = path.join(cacheDir, `${hash}${ext}`);
      try {
        if (!fs.existsSync(cached) || fs.statSync(cached).size === 0) continue;
        const head = readFilePrefixSync(cached, 1024 * 1024);
        if (head && imageWithinDimensionCap(head)) return cached;
        fs.rmSync(cached, { force: true }); // poisoned/legacy entry: refetch
      } catch {
        /* fall through to the network */
      }
    }

    const res = await fetchWithRedirectValidation(
      pinnedFetch,
      imageUrl,
      {
        headers: { 'User-Agent': userAgent() },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
      { allowPrivateHosts: false, requireHttps: true },
      hostResolver
    );
    if (!res.ok) return null;

    const buf = await readBufferWithCap(res, MAX_IMAGE_RESPONSE_BYTES, 'Cover image');
    if (buf.length < 512) return null;
    // Sniff + dimension-cap before anything is stored (B8): the URL
    // extension is not trusted, non-images and decoder bombs are
    // refused, and the stored extension comes from the sniffed type.
    const type = sniffImageType(buf);
    if (!type || type === 'ico' || !imageWithinDimensionCap(buf)) return null;
    const dest = path.join(cacheDir, `${hash}${webCoverExtension(type)}`);
    writePrivateFileSync(dest, buf);
    return dest;
  } catch {
    return null;
  }
}

/* --- Web-bookmark covers (deps for electron/webCover.ts) --- */

/**
 * Read a response body as text, stopping at maxBytes instead of
 * failing: cover metadata lives in <head>, so a truncated page is
 * still useful. Returns the partial text.
 */
async function readTextTruncated(res: Response, maxBytes: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) {
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.subarray(0, maxBytes).toString('utf-8');
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      chunks.push(Buffer.from(value).subarray(0, value.byteLength - (total - maxBytes)));
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
      break;
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf-8');
}

/**
 * Fetch a bookmarked page's HTML for cover-candidate parsing. Public
 * https only (the caller upgrades http and skips private hosts);
 * redirects are validated per hop. The content-type must look like
 * HTML/text when present — a PDF or image response is not a page.
 */
export async function fetchPageHtml(
  url: string
): Promise<{ html: string; finalUrl: string } | null> {
  try {
    const res = await fetchWithRedirectValidation(
      pinnedFetch,
      url,
      {
        headers: { 'User-Agent': userAgent(), Accept: 'text/html,application/xhtml+xml' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
      { allowPrivateHosts: false, requireHttps: true },
      hostResolver
    );
    if (!res.ok) return null;
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    if (contentType && !contentType.includes('html') && !contentType.includes('text')) {
      try {
        await res.body?.cancel();
      } catch {
        /* ignore */
      }
      return null;
    }
    const html = await readTextTruncated(res, MAX_WEB_COVER_HTML_BYTES);
    return { html, finalUrl: res.url || url };
  } catch {
    return null;
  }
}

/**
 * Download candidate cover bytes for a web bookmark. Same public-
 * https, redirect-validated, size-capped path as library covers;
 * the caller sniffs the magic bytes before anything is stored.
 */
export async function downloadImageBytes(imageUrl: string): Promise<Buffer | null> {
  try {
    const parsed = parseHttpUrl(imageUrl);
    if (!parsed || parsed.protocol !== 'https:' || urlHostIsPrivateOrLocal(imageUrl)) {
      return null;
    }
    const res = await fetchWithRedirectValidation(
      pinnedFetch,
      imageUrl,
      {
        headers: { 'User-Agent': userAgent() },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
      { allowPrivateHosts: false, requireHttps: true },
      hostResolver
    );
    if (!res.ok) return null;
    return await readBufferWithCap(res, MAX_IMAGE_RESPONSE_BYTES, 'Web cover image');
  } catch {
    return null;
  }
}

/** Store verified cover bytes in the cover cache under a stable key. */
export function storeCoverBytes(bytes: Uint8Array, key: string, ext: string): string {
  const hash = crypto.createHash('sha1').update(key).digest('hex').slice(0, 16);
  const dest = path.join(getCoverCacheDir(), `${hash}${ext}`);
  writePrivateFileSync(dest, Buffer.from(bytes));
  return dest;
}

function normalizeTitle(value: string): string {
  return value
    .toLowerCase()
    .replace(/[™®©]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function pickBestMatch<T>(query: string, candidates: T[], nameOf: (c: T) => string): T | null {
  if (candidates.length === 0) return null;
  const q = normalizeTitle(query);
  const exact = candidates.find((c) => normalizeTitle(nameOf(c)) === q);
  if (exact) return exact;
  const starts = candidates.find((c) => normalizeTitle(nameOf(c)).startsWith(q));
  if (starts) return starts;
  const contains = candidates.find((c) => normalizeTitle(nameOf(c)).includes(q));
  return contains ?? candidates[0];
}

async function fetchGameCover(query: string): Promise<string | null> {
  const url = `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(
    query
  )}&l=english&cc=US`;
  const data = await fetchJson<{
    items?: { id: number; name: string; tiny_image?: string }[];
  }>(url);

  const first = pickBestMatch(query, data?.items ?? [], (i) => i.name);
  if (!first) return null;

  const portraitUrl = `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${first.id}/library_600x900.jpg`;
  const cachedPortrait = await downloadToCache(portraitUrl, `steam-${first.id}-600x900`);
  if (cachedPortrait) return cachedPortrait;

  if (first.tiny_image) {
    return downloadToCache(first.tiny_image, `steam-${first.id}-tiny`);
  }
  return null;
}

async function fetchItunesCover(
  query: string,
  media: 'movie' | 'tvShow' | 'music'
): Promise<string | null> {
  // The iTunes media=movie search returns no results; search unfiltered
  // for movies and keep only feature-movie entries.
  const url =
    media === 'movie'
      ? `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&limit=10`
      : `https://itunes.apple.com/search?term=${encodeURIComponent(
          query
        )}&media=${media}&limit=5`;
  const data = await fetchJson<{
    results?: {
      artworkUrl100?: string;
      trackName?: string;
      collectionName?: string;
      kind?: string;
    }[];
  }>(url);

  const candidates = (data?.results ?? []).filter(
    (r) => r.artworkUrl100 && (media !== 'movie' || r.kind === 'feature-movie')
  );
  const best = pickBestMatch(query, candidates, (r) => r.trackName ?? r.collectionName ?? '');
  const art = best?.artworkUrl100;
  if (!art) return null;

  const hiRes = art.replace(/100x100bb/i, '600x600bb');
  return downloadToCache(hiRes, `itunes-${media}-${query.toLowerCase()}`);
}

async function fetchWikipediaCover(
  query: string,
  hint: 'film' | 'video game'
): Promise<string | null> {
  const searchUrl = `https://en.wikipedia.org/w/api.php?action=query&format=json&generator=search&gsrsearch=${encodeURIComponent(
    `${query} ${hint}`
  )}&gsrlimit=5&prop=info`;
  const search = await fetchJson<{
    query?: { pages?: Record<string, { title?: string; index?: number }> };
  }>(searchUrl);

  const titles = Object.values(search?.query?.pages ?? {})
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .map((p) => p.title)
    .filter((t): t is string => Boolean(t))
    .filter((t) => !/\((soundtrack|video game|franchise|novel|book|album)\)/i.test(t));
  if (titles.length === 0) return null;

  const hinted = titles.find((t) => t.toLowerCase().endsWith(`(${hint})`));
  const pageTitle = hinted ?? pickBestMatch(query, titles, (t) => t) ?? titles[0];

  const summary = await fetchJson<{
    thumbnail?: { source?: string };
    originalimage?: { source?: string };
  }>(
    `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(
      pageTitle.replace(/ /g, '_')
    )}`
  );
  const imageUrl = summary?.originalimage?.source ?? summary?.thumbnail?.source;
  if (!imageUrl) return null;

  return downloadToCache(imageUrl.split('?')[0], `wiki-${hint}-${normalizeTitle(query)}`);
}

/* --- Negative cache: titles with no cover are not re-asked every launch (M7) --- */

const MISS_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_MISS_ENTRIES = 5000;

export function getCoverMissesPath(): string {
  return path.join(app.getPath('userData'), 'cover-misses.json');
}

function loadMisses(): Record<string, number> {
  try {
    // Size-capped before parse (B13): an oversize misses file is
    // treated as no cache, never read whole.
    const text = readTextFileWithinCapSync(getCoverMissesPath(), MAX_SMALL_JSON_FILE_BYTES);
    if (text === null) return {};
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<string, number> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
      }
      return out;
    }
  } catch {
    // no cache yet
  }
  return {};
}

/**
 * Drop negative-cache entries for deleted library items (B14).
 * Misses are keyed `${sourceType}:${cleanTitle.toLowerCase()}` (see
 * fetchCoverArt), so pruning matches by the same key derivation.
 * Returns how many entries were removed.
 */
export function pruneCoverMisses(
  deleted: { title?: unknown; sourceType?: unknown }[]
): number {
  if (deleted.length === 0) return 0;
  const misses = loadMisses();
  let removed = 0;
  for (const item of deleted) {
    const key = coverMissKey(item.title, item.sourceType);
    if (key && key in misses) {
      delete misses[key];
      removed += 1;
    }
  }
  if (removed > 0) saveMisses(misses);
  return removed;
}

function saveMisses(misses: Record<string, number>): void {
  try {
    const now = Date.now();
    const entries = Object.entries(misses)
      .filter(([, at]) => now - at < MISS_TTL_MS)
      .slice(-MAX_MISS_ENTRIES);
    writePrivateFileSync(getCoverMissesPath(), JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // cache is best-effort
  }
}

export async function fetchCoverArt(
  title: string,
  sourceType: string,
  force = false
): Promise<{ ok: boolean; coverPath?: string }> {
  const cleanTitle = title
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleanTitle.length < 2) {
    return { ok: false };
  }

  const missKey = coverMissKey(title, sourceType) as string;
  const misses = loadMisses();
  if (!force) {
    const missedAt = misses[missKey];
    if (missedAt && Date.now() - missedAt < MISS_TTL_MS) {
      return { ok: false };
    }
  }

  let coverPath: string | null = null;
  if (sourceType === 'movie') {
    coverPath =
      (await fetchItunesCover(cleanTitle, 'movie')) ??
      (await fetchWikipediaCover(cleanTitle, 'film'));
  } else if (sourceType === 'show') {
    coverPath = await fetchItunesCover(cleanTitle, 'tvShow');
  } else if (sourceType === 'music') {
    coverPath = await fetchItunesCover(cleanTitle, 'music');
  } else {
    coverPath =
      (await fetchGameCover(cleanTitle)) ??
      (await fetchWikipediaCover(cleanTitle, 'video game'));
  }

  if (coverPath) {
    if (misses[missKey]) {
      delete misses[missKey];
      saveMisses(misses);
    }
    return { ok: true, coverPath };
  }
  misses[missKey] = Date.now();
  saveMisses(misses);
  return { ok: false };
}
