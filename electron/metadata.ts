import { app, net } from 'electron';
import * as path from 'node:path';
import {
  createPinnedFetchWithFallback,
  fetchWithRedirectValidation,
  MAX_IMAGE_RESPONSE_BYTES,
  MAX_JSON_RESPONSE_BYTES,
  readBufferWithCap,
  readTextWithCap,
  writePrivateFileSync,
  type HostResolver,
} from './security';
import { imageWithinDimensionCap, sniffImageType, webCoverExtension } from './webCover';
import {
  cleanLookupTitle,
  parseMusicBrainzArtists,
  parseMusicBrainzReleaseGroups,
  parseMusicTitle,
  parseProtonDbSummary,
  parseSteamAppDetails,
  parseTvMazeShow,
  parseWikipediaSummary,
  rankWikipediaTitles,
  wikipediaSearchTitles,
  wikipediaTitleSearchTitles,
  type CleanedTitle,
  type MusicLookup,
  type OpenMetadata,
  type ProtonDbSummary,
  type SteamMetadata,
  type WikipediaKind,
} from './metadataParse';

export {
  composeChannelMetadata,
  parseProtonDbSummary,
  parseSteamAppDetails,
  truncateMetadataSummary,
  validateItemMetadata,
  validateProtonDbInfo,
  type MetadataSource,
  type OpenMetadata,
  type ProtonDbSummary,
  type SteamMetadata,
} from './metadataParse';

/**
 * Detail-page metadata: Steam store API + ProtonDB for Steam
 * items, keyless open sources (Wikipedia / TVMaze / MusicBrainz)
 * for everything else. Fetches go through the same
 * redirect-validating wrapper as cover lookups (public https
 * only, rebinding-checked hops); parsers are pure and unit-tested
 * against recorded shapes. Callers gate on the user's lookup
 * consent — this module never decides consent itself.
 */

let hostResolver: HostResolver | undefined;
export function setMetadataHostResolver(resolver: HostResolver): void {
  hostResolver = resolver;
}

const FETCH_TIMEOUT_MS = 15000;

const netFetch = (
  u: string,
  init?: { method?: string; headers?: Record<string, string>; redirect?: string; signal?: AbortSignal }
) => net.fetch(u, init as Parameters<typeof net.fetch>[1]);

/** DNS-pinned fetch (audit B2); see coverFetcher for the fallback rules. */
const pinnedFetch = createPinnedFetchWithFallback(
  (hostname) => (hostResolver ? hostResolver(hostname) : Promise.resolve([])),
  netFetch
);

async function fetchJson(url: string): Promise<unknown | null> {
  try {
    const res = await fetchWithRedirectValidation(
      pinnedFetch,
      url,
      {
        headers: { 'User-Agent': `Nassau/${app.getVersion()} (+https://github.com/FroeSoftware/nassau)` },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
      { allowPrivateHosts: false, requireHttps: true },
      hostResolver
    );
    if (!res.ok) return null;
    const text = await readTextWithCap(res, MAX_JSON_RESPONSE_BYTES, 'Metadata lookup');
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/**
 * Download one art image into the cover cache (redirect-validated,
 * byte-sniffed) and return its local path. Detail pages render
 * local art only — remote URLs stay out of the renderer, matching
 * the cover-cache pattern. Null on any failure (the detail page
 * falls back to the blurred cover).
 */
async function cacheArtImage(url: string | undefined, appId: string, kind: 'fanart' | 'logo'): Promise<string | undefined> {
  if (!url) return undefined;
  try {
    const res = await fetchWithRedirectValidation(
      pinnedFetch,
      url,
      {
        headers: { 'User-Agent': `Nassau/${app.getVersion()} (+https://github.com/FroeSoftware/nassau)` },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
      { allowPrivateHosts: false, requireHttps: true },
      hostResolver
    );
    if (!res.ok) return undefined;
    const bytes = await readBufferWithCap(res, MAX_IMAGE_RESPONSE_BYTES, 'Metadata art');
    const type = sniffImageType(bytes);
    if (!type || type === 'ico') return undefined;
    // Decoder-bomb guard (B8): dimensions must parse and fit caps.
    if (!imageWithinDimensionCap(bytes)) return undefined;
    const filePath = path.join(
      app.getPath('userData'),
      'cover-cache',
      `metadata-${appId}-${kind}${webCoverExtension(type)}`
    );
    writePrivateFileSync(filePath, bytes);
    return filePath;
  } catch {
    return undefined;
  }
}

/** Fetch Steam store metadata for one app id (consent-gated by caller). */
export async function fetchSteamMetadata(appId: string): Promise<SteamMetadata | null> {
  if (!/^\d{1,12}$/.test(appId)) return null;
  const url = `https://store.steampowered.com/api/appdetails?appids=${appId}&l=en`;
  const payload = await fetchJson(url);
  const meta = payload ? parseSteamAppDetails(payload, appId) : null;
  if (!meta) return null;
  meta.fanartUrl = await cacheArtImage(meta.fanartUrl, appId, 'fanart');
  meta.logoUrl = await cacheArtImage(meta.logoUrl, appId, 'logo');
  return meta;
}

/** Fetch the ProtonDB summary for one app id (ODbL data). */
export async function fetchProtonDbSummary(appId: string): Promise<ProtonDbSummary | null> {
  if (!/^\d{1,12}$/.test(appId)) return null;
  const payload = await fetchJson(
    `https://www.protondb.com/api/v1/reports/summaries/${appId}.json`
  );
  return payload ? parseProtonDbSummary(payload, appId) : null;
}

/* --- Keyless open sources for non-Steam items ---
 *
 * Shows go to TVMaze (Wikipedia fallback), movies and non-Steam
 * games to Wikipedia, music to MusicBrainz + Wikipedia. Every
 * request is a fixed-host public https GET through the same
 * DNS-pinned fetchJson as Steam; only the cleaned item title (and
 * artist, for music) leaves the machine, and callers gate on the
 * user's lookup consent. Any failure returns null silently.
 */

const WIKIPEDIA_HINTS: Record<WikipediaKind, string> = {
  film: 'film',
  'video game': 'video game',
  'tv series': 'TV series',
  album: 'album',
  artist: 'band',
};

async function fetchWikipediaMetadata(
  cleaned: CleanedTitle,
  kind: WikipediaKind,
  extraQuery = ''
): Promise<OpenMetadata | null> {
  if (cleaned.title.length < 2) return null;
  const searchText = [cleaned.title, extraQuery, WIKIPEDIA_HINTS[kind]]
    .filter(Boolean)
    .join(' ');
  const searchPayload = await fetchJson(
    `https://en.wikipedia.org/w/api.php?action=query&format=json&list=search` +
      `&srnamespace=0&srlimit=10&srsearch=${encodeURIComponent(searchText)}`
  );
  let ranked = rankWikipediaTitles(
    wikipediaSearchTitles(searchPayload),
    cleaned,
    kind
  );
  if (ranked.length === 0) {
    // Full-text search misses concatenated exe names entirely
    // ("eldenring" returns zero hits); title search resolves them.
    const titlePayload = await fetchJson(
      `https://en.wikipedia.org/w/rest.php/v1/search/title?q=${encodeURIComponent(
        cleaned.title
      )}&limit=10`
    );
    ranked = rankWikipediaTitles(
      wikipediaTitleSearchTitles(titlePayload),
      cleaned,
      kind
    );
  }
  // Verify each ranked candidate's summary in turn: a plain-title
  // page of the wrong type (the novel, the soundtrack) is rejected
  // by the parser and the next candidate gets its chance.
  for (const pageTitle of ranked.slice(0, 3)) {
    const payload = await fetchJson(
      `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(
        pageTitle.replace(/ /g, '_')
      )}`
    );
    const meta = payload ? parseWikipediaSummary(payload, kind, cleaned.year) : null;
    if (meta) return meta;
  }
  return null;
}

async function fetchTvMazeMetadata(cleaned: CleanedTitle): Promise<OpenMetadata | null> {
  if (cleaned.title.length < 2) return null;
  const payload = await fetchJson(
    `https://api.tvmaze.com/singlesearch/shows?q=${encodeURIComponent(cleaned.title)}`
  );
  return payload ? parseTvMazeShow(payload, cleaned) : null;
}

/** MusicBrainz asks for at most one request per second. */
let lastMusicBrainzAt = 0;
async function fetchMusicBrainzJson(url: string): Promise<unknown | null> {
  const wait = lastMusicBrainzAt + 1100 - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastMusicBrainzAt = Date.now();
  const payload = await fetchJson(url);
  if (payload) return payload;
  // A null here is a network/5xx failure (an empty search is a
  // 200), most often the per-IP rate limit: one spaced retry.
  await new Promise((resolve) => setTimeout(resolve, 1200));
  lastMusicBrainzAt = Date.now();
  return fetchJson(url);
}

function lucenePhrase(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

async function fetchMusicAlbumMetadata(lookup: MusicLookup): Promise<OpenMetadata | null> {
  if (!lookup.album || lookup.album.length < 2) return null;
  const query = lookup.artist
    ? `releasegroup:${lucenePhrase(lookup.album)} AND artist:${lucenePhrase(lookup.artist)}`
    : `releasegroup:${lucenePhrase(lookup.album)}`;
  const payload = await fetchMusicBrainzJson(
    `https://musicbrainz.org/ws/2/release-group/?query=${encodeURIComponent(query)}&fmt=json&limit=10`
  );
  const musicBrainz = payload ? parseMusicBrainzReleaseGroups(payload, lookup) : null;
  const wikipedia = await fetchWikipediaMetadata(
    { title: lookup.album, year: lookup.year },
    'album',
    lookup.artist ?? ''
  );
  if (musicBrainz && wikipedia) {
    return {
      ...musicBrainz,
      summary: wikipedia.summary,
      developers:
        musicBrainz.developers.length > 0 ? musicBrainz.developers : wikipedia.developers,
      releaseYear: musicBrainz.releaseYear ?? wikipedia.releaseYear,
    };
  }
  if (musicBrainz) {
    // No Wikipedia page: a one-line factual summary from the
    // MusicBrainz match itself, so the cache entry is complete.
    const artist = musicBrainz.developers[0];
    const summary = artist
      ? musicBrainz.releaseYear
        ? `${lookup.album} is a ${musicBrainz.releaseYear} album by ${artist}.`
        : `${lookup.album} is an album by ${artist}.`
      : undefined;
    return { ...musicBrainz, summary };
  }
  return wikipedia;
}

async function fetchMusicArtistMetadata(name: string): Promise<OpenMetadata | null> {
  if (name.length < 2) return null;
  const payload = await fetchMusicBrainzJson(
    `https://musicbrainz.org/ws/2/artist/?query=${encodeURIComponent(
      `artist:${lucenePhrase(name)}`
    )}&fmt=json&limit=10`
  );
  const musicBrainz = payload ? parseMusicBrainzArtists(payload, name) : null;
  const wikipedia = await fetchWikipediaMetadata({ title: name }, 'artist');
  if (musicBrainz && wikipedia) {
    const { artistType: _t, country: _c, beginYear: _y, ...rest } = musicBrainz;
    return { ...rest, summary: wikipedia.summary, developers: wikipedia.developers };
  }
  if (musicBrainz) {
    const { artistType, country, beginYear, ...rest } = musicBrainz;
    const kind = artistType === 'Group' ? 'group' : 'artist';
    const from = country ? ` from ${country}` : '';
    const since = beginYear ? `, active since ${beginYear}` : '';
    return { ...rest, summary: `${name} is a ${kind}${from}${since}.` };
  }
  return wikipedia;
}

async function fetchMusicMetadata(
  title: string,
  subtitle: string | undefined
): Promise<OpenMetadata | null> {
  const lookup = parseMusicTitle(title, subtitle);
  if (lookup.artistFromTitle && lookup.artist && lookup.album) {
    // "Artist - Album" (or a track): album first, artist bio as
    // the fallback when the album/track has no page of its own.
    return (
      (await fetchMusicAlbumMetadata(lookup)) ??
      (await fetchMusicArtistMetadata(lookup.artist))
    );
  }
  if (lookup.artist && lookup.album) {
    // Artist came from the subtitle: try the album with it, then
    // without it in case the subtitle was not an artist at all.
    return (
      (await fetchMusicAlbumMetadata(lookup)) ??
      (await fetchMusicAlbumMetadata({ ...lookup, artist: undefined }))
    );
  }
  if (!lookup.album) return null;
  // A lone title may be an artist or an album; artist first so a
  // band name does not match a same-titled album by someone else.
  return (
    (await fetchMusicArtistMetadata(lookup.album)) ??
    (await fetchMusicAlbumMetadata(lookup))
  );
}

/**
 * Fetch detail metadata for a non-Steam item from the open source
 * for its type. Steam items with an app id and IPTV channels are
 * handled by the caller; a Steam item without an app id (manual
 * entry) falls through to the game lookup here.
 */
export async function fetchOpenMetadata(item: {
  title: string;
  subtitle?: string;
  sourceType: string;
}): Promise<OpenMetadata | null> {
  const cleaned = cleanLookupTitle(item.title);
  if (cleaned.title.length < 2) return null;
  switch (item.sourceType) {
    case 'show':
      return (
        (await fetchTvMazeMetadata(cleaned)) ??
        (await fetchWikipediaMetadata(cleaned, 'tv series'))
      );
    case 'movie':
      return fetchWikipediaMetadata(cleaned, 'film');
    case 'music':
      return fetchMusicMetadata(item.title, item.subtitle);
    case 'channel':
      return null;
    default:
      // emulator / exe / native / custom / steam-without-app-id
      return fetchWikipediaMetadata(cleaned, 'video game');
  }
}
