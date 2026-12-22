import { parseHttpUrl } from './security';

/**
 * Pure parsers/validators for detail-page metadata: Steam store
 * API + ProtonDB, plus the keyless open sources for non-Steam
 * items (Wikipedia, TVMaze, MusicBrainz) and locally composed
 * channel summaries. Split from metadata.ts so tests can exercise
 * the shapes without Electron. Fetching lives in metadata.ts.
 */

export interface SteamMetadata {
  summary?: string;
  genres: string[];
  developers: string[];
  rating?: string;
  releaseYear?: number;
  fanartUrl?: string;
  logoUrl?: string;
}

function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const parsed = parseHttpUrl(value);
  return parsed && parsed.protocol === 'https:' ? value : undefined;
}

/**
 * Art reference for PERSISTED metadata: an absolute local image
 * path only (audit B19). Main caches store art into the cover cache
 * at fetch time and hands the renderer the local path; an https URL
 * in state is dropped, so crafted state can never make the renderer
 * load a remote image directly. Local paths only ever render when
 * the nassau-media allowlist serves them (registered main-side).
 */
function artRef(value: unknown): string | undefined {
  if (
    typeof value === 'string' &&
    value.startsWith('/') &&
    value.length <= 1024 &&
    !/[\u0000-\u001f\u007f]/.test(value) &&
    /\.(jpe?g|png|webp|gif)$/i.test(value)
  ) {
    return value;
  }
  return undefined;
}

function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  // Slice before cleaning and strip tags with a linear scan
  // (second-pass hunt): the regex form is quadratic on a long
  // run of '<' with no '>', reachable from crafted state.
  const bounded = value.slice(0, max * 8 + 4096);
  let stripped = '';
  let i = 0;
  while (i < bounded.length) {
    const lt = bounded.indexOf('<', i);
    if (lt === -1) {
      stripped += bounded.slice(i);
      break;
    }
    stripped += bounded.slice(i, lt) + ' ';
    const gt = bounded.indexOf('>', lt + 1);
    if (gt === -1) break;
    i = gt + 1;
  }
  const clean = stripped.replace(/\s+/g, ' ').trim();
  return clean ? clean.slice(0, max) : undefined;
}

/**
 * Parse a Steam store `appdetails` payload into detail-page
 * metadata. Pure: recorded responses in tests pin the shape.
 * Summary is the store short_description (renderer truncates to
 * the 2–3 line budget); fanart prefers the first screenshot,
 * falling back to the header image; logo uses capsule art.
 */
export function parseSteamAppDetails(payload: unknown, appId: string): SteamMetadata | null {
  if (!/^\d{1,12}$/.test(appId)) return null;
  if (typeof payload !== 'object' || payload === null) return null;
  const entry = (payload as Record<string, unknown>)[appId];
  if (typeof entry !== 'object' || entry === null) return null;
  const rec = entry as Record<string, unknown>;
  if (rec.success !== true || typeof rec.data !== 'object' || rec.data === null) return null;
  const data = rec.data as Record<string, unknown>;

  const genres: string[] = [];
  if (Array.isArray(data.genres)) {
    for (const g of data.genres.slice(0, 8)) {
      if (typeof g === 'object' && g !== null) {
        const desc = cleanText((g as Record<string, unknown>).description, 60);
        if (desc) genres.push(desc);
      }
    }
  }
  const developers: string[] = [];
  if (Array.isArray(data.developers)) {
    for (const d of data.developers.slice(0, 4)) {
      const name = cleanText(d, 80);
      if (name) developers.push(name);
    }
  }
  let releaseYear: number | undefined;
  const release = data.release_date;
  if (typeof release === 'object' && release !== null) {
    const dateText = cleanText((release as Record<string, unknown>).date, 40);
    const yearMatch = dateText ? /(\d{4})/.exec(dateText) : null;
    if (yearMatch) releaseYear = Number(yearMatch[1]);
  }
  let rating: string | undefined;
  const meta = data.metacritic;
  if (typeof meta === 'object' && meta !== null) {
    const score = (meta as Record<string, unknown>).score;
    if (typeof score === 'number' && Number.isFinite(score)) rating = String(Math.round(score));
  }
  let fanartUrl: string | undefined;
  if (Array.isArray(data.screenshots)) {
    for (const shot of data.screenshots.slice(0, 4)) {
      if (typeof shot === 'object' && shot !== null) {
        fanartUrl = httpsUrl((shot as Record<string, unknown>).path_full);
        if (fanartUrl) break;
      }
    }
  }
  fanartUrl = fanartUrl ?? httpsUrl(data.header_image);
  const logoUrl = httpsUrl(data.capsule_imagev5) ?? httpsUrl(data.capsule_image);

  return {
    summary: cleanText(data.short_description, 1200),
    genres,
    developers,
    rating,
    releaseYear,
    fanartUrl,
    logoUrl,
  };
}


export interface ProtonDbSummary {
  appId: string;
  tier: string;
  trendingTier?: string;
}

const PROTON_TIERS = new Set(['platinum', 'gold', 'silver', 'bronze', 'borked', 'pending']);

/** Parse a ProtonDB summary payload. Pure; tiers are allowlisted. */
export function parseProtonDbSummary(payload: unknown, appId: string): ProtonDbSummary | null {
  if (!/^\d{1,12}$/.test(appId)) return null;
  if (typeof payload !== 'object' || payload === null) return null;
  const rec = payload as Record<string, unknown>;
  const tier = typeof rec.tier === 'string' ? rec.tier.toLowerCase() : '';
  if (!PROTON_TIERS.has(tier)) return null;
  const trending =
    typeof rec.trendingTier === 'string' && PROTON_TIERS.has(rec.trendingTier.toLowerCase())
      ? rec.trendingTier.toLowerCase()
      : undefined;
  return { appId, tier, trendingTier: trending };
}


/**
 * Validate a metadata cache object coming back from the renderer
 * for storage in state. Bounded fields, local-only art paths (B19),
 * unknown keys dropped — a crafted state cannot plant junk.
 */
export function validateItemMetadata(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {
    source: METADATA_SOURCES.has(rec.source as MetadataSource)
      ? (rec.source as MetadataSource)
      : 'steam',
    fetchedAt:
      typeof rec.fetchedAt === 'number' && Number.isFinite(rec.fetchedAt)
        ? Math.max(0, rec.fetchedAt)
        : 0,
  };
  const summary = cleanText(rec.summary, 600);
  if (summary) out.summary = summary;
  const rating = cleanText(rec.rating, 40);
  if (rating) out.rating = rating;
  if (Array.isArray(rec.genres)) {
    const genres = rec.genres
      .slice(0, 64)
      .map((g) => cleanText(g, 60))
      .filter((g): g is string => Boolean(g))
      .slice(0, 8);
    if (genres.length > 0) out.genres = genres;
  }
  if (Array.isArray(rec.developers)) {
    const devs = rec.developers
      .slice(0, 64)
      .map((d) => cleanText(d, 80))
      .filter((d): d is string => Boolean(d))
      .slice(0, 4);
    if (devs.length > 0) out.developers = devs;
  }
  if (
    typeof rec.releaseYear === 'number' &&
    Number.isInteger(rec.releaseYear) &&
    rec.releaseYear >= 1900 &&
    rec.releaseYear <= 2100
  ) {
    out.releaseYear = rec.releaseYear;
  }
  if (
    typeof rec.runtimeMinutes === 'number' &&
    Number.isFinite(rec.runtimeMinutes) &&
    rec.runtimeMinutes > 0 &&
    rec.runtimeMinutes <= 10000
  ) {
    out.runtimeMinutes = Math.round(rec.runtimeMinutes);
  }
  const fanart = artRef(rec.fanartUrl);
  if (fanart) out.fanartUrl = fanart;
  const logo = artRef(rec.logoUrl);
  if (logo) out.logoUrl = logo;
  return out;
}

/** Validate a ProtonDB cache object for state storage. */
export function validateProtonDbInfo(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.appId !== 'string' || !/^\d{1,12}$/.test(rec.appId)) return null;
  const tier = typeof rec.tier === 'string' ? rec.tier.toLowerCase() : '';
  if (!PROTON_TIERS.has(tier)) return null;
  const out: Record<string, unknown> = {
    appId: rec.appId,
    tier,
    fetchedAt:
      typeof rec.fetchedAt === 'number' && Number.isFinite(rec.fetchedAt)
        ? Math.max(0, rec.fetchedAt)
        : 0,
  };
  if (typeof rec.trendingTier === 'string' && PROTON_TIERS.has(rec.trendingTier.toLowerCase())) {
    out.trendingTier = rec.trendingTier.toLowerCase();
  }
  return out;
}

/* --- Keyless open sources: Wikipedia / TVMaze / MusicBrainz ---
 *
 * Non-Steam detail pages (manual .exe games are the common case)
 * look descriptions up from open, keyless sources. Matching is
 * deliberately strict: a candidate page must match the cleaned
 * title exactly (article- and punctuation-insensitively) with an
 * allowed disambiguation suffix for the item kind, and a year in
 * the title must agree with the page. Anything ambiguous returns
 * null — a missing description beats a wrong one.
 */

export type MetadataSource =
  | 'steam'
  | 'seeded'
  | 'wikipedia'
  | 'tvmaze'
  | 'musicbrainz';

const METADATA_SOURCES = new Set<MetadataSource>([
  'steam',
  'seeded',
  'wikipedia',
  'tvmaze',
  'musicbrainz',
]);

/** Metadata from an open source (or composed locally for channels). */
export interface OpenMetadata {
  summary?: string;
  genres: string[];
  developers: string[];
  rating?: string;
  releaseYear?: number;
  runtimeMinutes?: number;
  source: 'wikipedia' | 'tvmaze' | 'musicbrainz' | 'seeded';
}

export type WikipediaKind = 'film' | 'video game' | 'tv series' | 'album' | 'artist';

/** Cache-time summary budget: 2–3 lines, ~300 chars, word-boundary cut. */
export function truncateMetadataSummary(
  text: string | undefined,
  maxChars = 300
): string | undefined {
  const clean = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return undefined;
  if (clean.length <= maxChars) return clean;
  const cut = clean.slice(0, maxChars);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > maxChars * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/**
 * Compact title comparison key: case, diacritics, punctuation,
 * spacing, and a leading article are all ignored, so an exe named
 * "eldenring" matches the page "Elden Ring" and "Office" matches
 * "The Office". Distinct titles that differ only in spacing are
 * rare enough to accept.
 */
export function normalizeLookupTitle(value: string): string {
  return value
    .slice(0, 512)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/^(the|a|an)\s+/, '')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

export interface CleanedTitle {
  title: string;
  year?: number;
}

const LOOKUP_FILE_EXTENSIONS = new Set([
  'exe', 'lnk', 'bat', 'cmd', 'com', 'sh', 'appimage', 'msi',
  'mp4', 'mkv', 'avi', 'mov', 'webm', 'm4v', 'wmv', 'mpg', 'mpeg', 'ts',
  'mp3', 'flac', 'ogg', 'oga', 'wav', 'm4a', 'aac', 'opus', 'wma',
  'sfc', 'smc', 'nes', 'gb', 'gbc', 'gba', 'n64', 'z64', 'v64', 'md',
  'gen', 'sms', 'gg', 'pce', 'iso', 'bin', 'cue', 'chd', 'zip', '7z',
  'rar', 'nds', '3ds', 'wbfs', 'xci', 'nsp', 'rom', 'adf', 'd64',
]);

/** Scene/quality/exe tokens: the title ends where one of these starts. */
const LOOKUP_TRUNCATE_TAGS = new Set([
  '240p', '360p', '480p', '576p', '720p', '1080p', '1440p', '2160p',
  '4320p', '4k', '8k', 'uhd', 'hdr', 'hdr10', 'dv', 'bluray', 'blu-ray',
  'bdrip', 'brrip', 'web-dl', 'webdl', 'webrip', 'hdtv', 'hdrip',
  'dvdrip', 'dvdscr', 'dvd', 'x264', 'x265', 'h264', 'h265', 'hevc',
  'av1', 'xvid', 'divx', 'ac3', 'eac3', 'dts', 'truehd', 'atmos',
  'remux', 'proper', 'repack', 'amzn', 'nf', 'dsnp', 'hmax', 'atvp',
  '10bit', '8bit', 'cam', 'telesync', 'screener', 'workprint',
  'win64', 'win32', 'x64', 'x86', 'shipping', 'launcher', 'setup',
  'installer', 'uninstall',
]);

const BRACKET_TAG_RE =
  /\b(19\d\d|20[0-2]\d|usa|europe|japan|world|korea|australia|germany|france|spain|italy|brazil|canada|pal|ntsc|rev|disc|disk|cd\d|dvd|blu-?ray|1080p|720p|2160p|4k|hdr|web-?dl|webrip|remux|extended|unrated|theatrical|director|edition|goty|complete|deluxe|remaster|proto|beta|demo|sample|virtual console|eshop|wii|psn|xbla|steam|gog|epic|repack|proper|multi|subs|dubbed|hardcoded|region free|en|fr|de|es|it|ja|ko|pt|nl|ru|zh)\b/i;

const EDITION_SUFFIX_RE =
  /\s+(deluxe|complete|definitive|ultimate|gold|special|collector'?s|game of the year|goty|enhanced|anniversary|director'?s cut|extended cut|theatrical cut|final cut|remastered|hd remaster)\s*(edition|cut)?$/i;

function isPlausibleYear(token: string): number | undefined {
  if (!/^(19\d\d|20[0-2]\d)$/.test(token)) return undefined;
  const year = Number(token);
  return year >= 1920 && year <= 2030 ? year : undefined;
}

function tagToken(token: string): string {
  return token.toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9+-]+$/g, '');
}

/**
 * Clean a library title for lookup: strip file extensions,
 * bracketed year/region/quality tags, scene quality tags and
 * release-group suffixes, edition suffixes, and exe-derived
 * cruft ("EldenRing-Win64-Shipping.exe" → "Elden Ring"). A year
 * found in brackets, or trailing before quality tags, is returned
 * for match verification instead of staying in the title.
 */
export function cleanLookupTitle(raw: string): CleanedTitle {
  let text = (typeof raw === 'string' ? raw : '').slice(0, 512).trim();
  // Path-like titles keep only the final segment.
  const slash = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'));
  if (slash >= 0) text = text.slice(slash + 1);
  const ext = /\.([a-z0-9]{2,8})$/i.exec(text);
  if (ext && LOOKUP_FILE_EXTENSIONS.has(ext[1].toLowerCase())) {
    text = text.slice(0, ext.index);
  }
  // Mixed-case scene tags would be split apart by the CamelCase
  // pass below ("BluRay" → "Blu Ray"); flatten them first.
  text = text
    .replace(/blu-?ray/gi, 'bluray')
    .replace(/web-?rip/gi, 'webrip')
    .replace(/web-?dl/gi, 'webdl')
    .replace(/divx/gi, 'divx')
    .replace(/true-?hd/gi, 'truehd')
    .replace(/dolby[ .]?vision/gi, 'dv')
    .replace(/dolby[ .]?atmos/gi, 'atmos');
  // CamelCase exe names split into words ("EldenRing" → "Elden Ring").
  text = text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[_+.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let year: number | undefined;
  // Bracketed groups: tag-like ones (year/region/quality/rev…)
  // drop out, descriptive ones keep their words.
  text = text.replace(/[[({]([^\])}]{0,80})[\])}]/g, (_whole, inner: string) => {
    const yearMatch = /\b(19\d\d|20[0-2]\d)\b/.exec(inner);
    if (yearMatch && year === undefined) year = Number(yearMatch[1]);
    return BRACKET_TAG_RE.test(inner) ? ' ' : ` ${inner} `;
  });
  // Leading track number ("01 - Title"); a bare leading number is
  // part of the title ("12 Angry Men", "1917") and stays.
  text = text.replace(/^\d{1,2}\s*[-–—]\s+/, '');

  const tokens = text.split(' ').filter(Boolean);
  let end = tokens.length;
  for (let i = 0; i < tokens.length; i += 1) {
    // Hyphen-joined cruft: "Ring-Win64-Shipping", "x264-GECKOS".
    // The title ends at the first tag segment; a real hyphenated
    // name ("Spider-Man") has no tag segment and stays whole.
    const segments = tokens[i].split('-');
    if (segments.length > 1) {
      const tagAt = segments.findIndex((seg) =>
        LOOKUP_TRUNCATE_TAGS.has(tagToken(seg))
      );
      if (tagAt === 0 && i > 0) {
        end = i;
        break;
      }
      if (tagAt > 0) {
        tokens[i] = segments.slice(0, tagAt).join('-');
        end = i + 1;
        break;
      }
    }
    if (i === 0) continue;
    const token = tagToken(tokens[i]);
    if (
      LOOKUP_TRUNCATE_TAGS.has(token) ||
      /^v\d+(\.\d+)*$/.test(token) ||
      (token === 'update' && /^\d+$/.test(tagToken(tokens[i + 1] ?? '')))
    ) {
      end = i;
      break;
    }
    const bareYear = isPlausibleYear(token);
    if (bareYear !== undefined) {
      // A bare year only counts when everything after it is tags
      // (or nothing): "Dune 2021 1080p" yes, "Blade Runner 2049"
      // is out of range, "Movie 2021 Returns" keeps its words.
      const restAreTags = tokens
        .slice(i + 1)
        .every(
          (t) =>
            LOOKUP_TRUNCATE_TAGS.has(tagToken(t.split('-')[0])) ||
            isPlausibleYear(tagToken(t)) !== undefined ||
            /^[-–—]/.test(t) || /^[A-Z0-9]{2,}$/.test(t) || /^\d{1,2}$/.test(t)
        );
      if (restAreTags) {
        if (year === undefined) year = bareYear;
        end = i;
        break;
      }
    }
  }
  text = tokens.slice(0, end).join(' ');
  // Release-group suffix ("Elden Ring-CODEX"); mixed-case hyphen
  // names ("Spider-Man", "Half-Life") are untouched.
  text = text.replace(/-[A-Z0-9]{3,}$/, '');
  let previous = '';
  while (previous !== text) {
    previous = text;
    text = text.replace(EDITION_SUFFIX_RE, '');
  }
  text = text.replace(/^[\s\-–—:;,.]+|[\s\-–—:;,.]+$/g, '').trim();
  return year === undefined ? { title: text } : { title: text, year };
}

/** Wikipedia search payload → candidate page titles, best first. */
export function wikipediaSearchTitles(payload: unknown): string[] {
  if (typeof payload !== 'object' || payload === null) return [];
  const query = (payload as Record<string, unknown>).query;
  if (typeof query !== 'object' || query === null) return [];
  const search = (query as Record<string, unknown>).search;
  if (!Array.isArray(search)) return [];
  const titles: string[] = [];
  for (const entry of search.slice(0, 20)) {
    if (typeof entry === 'object' && entry !== null) {
      const title = cleanText((entry as Record<string, unknown>).title, 200);
      if (title) titles.push(title);
    }
  }
  return titles;
}

/**
 * Wikipedia REST title-search payload → candidate titles. This
 * endpoint matches concatenated exe names ("eldenring" → "Elden
 * Ring") that full-text search returns nothing for; it is the
 * fallback when list=search finds no exact candidate.
 */
export function wikipediaTitleSearchTitles(payload: unknown): string[] {
  if (typeof payload !== 'object' || payload === null) return [];
  const pages = (payload as Record<string, unknown>).pages;
  if (!Array.isArray(pages)) return [];
  const titles: string[] = [];
  for (const entry of pages.slice(0, 20)) {
    if (typeof entry === 'object' && entry !== null) {
      const title = cleanText((entry as Record<string, unknown>).title, 200);
      if (title) titles.push(title);
    }
  }
  return titles;
}

const WIKIPEDIA_SUFFIX_RES: Record<WikipediaKind, RegExp> = {
  film: /^(\d{4}\s+)?[a-z ]*film$/,
  'video game': /^(\d{4}\s+)?[a-z ]*video game$/,
  'tv series': /^(\d{4}\s+)?.*(tv series|miniseries|television series)$/,
  album: /^(\d{4}\s+)?.*album$/,
  artist: /^.*\b(band|musician|singer|rapper|duo|trio|group|producer|dj|songwriter)$/,
};

/**
 * Rank search candidates for a cleaned title: exact base-title
 * match plus an allowed disambiguation suffix for the kind.
 * Suffixed pages rank before the plain title (the plain "Dune"
 * page is the novel), year-suffixed before generic. Multiple
 * year variants with no title year to choose between them is
 * ambiguous and returns [] rather than guessing.
 */
export function rankWikipediaTitles(
  candidates: string[],
  cleaned: CleanedTitle,
  kind: WikipediaKind
): string[] {
  const wanted = normalizeLookupTitle(cleaned.title);
  if (!wanted) return [];
  interface Survivor {
    title: string;
    suffixYear?: number;
    suffixed: boolean;
    index: number;
  }
  const survivors: Survivor[] = [];
  const seen = new Set<string>();
  candidates.slice(0, 20).forEach((candidate, index) => {
    if (seen.has(candidate)) return;
    seen.add(candidate);
    const match = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(candidate);
    const base = match ? match[1] : candidate;
    if (normalizeLookupTitle(base) !== wanted) return;
    if (!match) {
      survivors.push({ title: candidate, suffixed: false, index });
      return;
    }
    const suffix = match[2].trim().toLowerCase();
    if (!WIKIPEDIA_SUFFIX_RES[kind].test(suffix)) return;
    const yearMatch = /^(\d{4})\b/.exec(suffix);
    const suffixYear = yearMatch ? Number(yearMatch[1]) : undefined;
    if (cleaned.year !== undefined && suffixYear !== undefined && suffixYear !== cleaned.year) {
      return;
    }
    survivors.push({ title: candidate, suffixYear, suffixed: true, index });
  });
  const distinctYears = new Set(
    survivors.map((s) => s.suffixYear).filter((y): y is number => y !== undefined)
  );
  if (cleaned.year === undefined && distinctYears.size > 1) return [];
  survivors.sort((a, b) => {
    const rank = (s: Survivor) => (s.suffixYear !== undefined ? 0 : s.suffixed ? 1 : 2);
    return rank(a) - rank(b) || a.index - b.index;
  });
  return survivors.map((s) => s.title);
}

const WIKIPEDIA_KIND_RES: Record<WikipediaKind, RegExp> = {
  film: /\bfilm\b/,
  'video game': /\bgame\b/,
  'tv series': /\b(tv|television) series\b|\bminiseries\b/,
  album: /\balbum\b/,
  artist: /\b(band|musician|singer|rapper|duo|trio|group|artist|producer|songwriter)\b/,
};

const WIKIPEDIA_OTHER_TYPE_RE =
  /\b(novel|book|song|soundtrack|franchise|comic|manga|character|actor|actress|director|footballer|politician|village|town|city|river|mountain|species|genus|board game|card game|film|video game|tv series|television series|miniseries|album|band|musician|singer)\b/;

/**
 * Parse a Wikipedia REST summary into metadata, verifying the
 * page is the right kind of thing: the short description must
 * either name the kind ("2022 video game") or stay neutral; a
 * description naming another type ("1965 novel") rejects. A
 * title year must agree with the page year when both are known.
 */
export function parseWikipediaSummary(
  payload: unknown,
  kind: WikipediaKind,
  year?: number
): OpenMetadata | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const rec = payload as Record<string, unknown>;
  if (rec.type === 'disambiguation') return null;
  const extract = cleanText(rec.extract, 4000);
  if (!extract) return null;
  const description = (cleanText(rec.description, 200) ?? '').toLowerCase();
  if (
    description &&
    !WIKIPEDIA_KIND_RES[kind].test(description) &&
    WIKIPEDIA_OTHER_TYPE_RE.test(description)
  ) {
    return null;
  }
  const descriptionYear = /^(\d{4})\b/.exec(description);
  const extractYear = /\bis an?\s+(\d{4})\b/.exec(extract.slice(0, 160));
  const pageYear = descriptionYear
    ? Number(descriptionYear[1])
    : extractYear
      ? Number(extractYear[1])
      : undefined;
  if (year !== undefined && pageYear !== undefined && pageYear !== year) return null;

  const developers: string[] = [];
  const credit =
    /(?:developed|directed|created)(?:\s+and\s+\w+)?\s+by ([^.,;]{2,80}?)(?: and | for |,|\.|$)/.exec(
      extract.slice(0, 500)
    ) ?? /\balbum by ([^.,;]{2,80}?)(?:,|\.|$)/.exec(extract.slice(0, 300));
  if (credit) {
    // "album by the English rock band Radiohead" → "Radiohead".
    const raw = credit[1].replace(/\s+who\b.*$/, '');
    const bandAt = raw.toLowerCase().lastIndexOf(' band ');
    const name = cleanText(bandAt >= 0 ? raw.slice(bandAt + 6) : raw, 80);
    if (name) developers.push(name);
  }
  return {
    summary: truncateMetadataSummary(extract),
    genres: [],
    developers,
    releaseYear: pageYear ?? year,
    source: 'wikipedia',
  };
}

/**
 * Parse a TVMaze singlesearch show. Singlesearch is fuzzy, so the
 * returned name must match the cleaned title exactly and a title
 * year must agree with the premiere year (±1) — otherwise the
 * caller falls back to Wikipedia.
 */
export function parseTvMazeShow(payload: unknown, cleaned: CleanedTitle): OpenMetadata | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const rec = payload as Record<string, unknown>;
  const name = cleanText(rec.name, 200);
  if (!name || normalizeLookupTitle(name) !== normalizeLookupTitle(cleaned.title)) return null;
  const premiered = typeof rec.premiered === 'string' ? /^(\d{4})/.exec(rec.premiered) : null;
  const releaseYear = premiered ? Number(premiered[1]) : undefined;
  if (
    cleaned.year !== undefined &&
    releaseYear !== undefined &&
    Math.abs(releaseYear - cleaned.year) > 1
  ) {
    return null;
  }
  const genres: string[] = [];
  if (Array.isArray(rec.genres)) {
    for (const g of rec.genres.slice(0, 8)) {
      const genre = cleanText(g, 60);
      if (genre) genres.push(genre);
    }
  }
  const developers: string[] = [];
  for (const key of ['network', 'webChannel']) {
    const channel = rec[key];
    if (typeof channel === 'object' && channel !== null) {
      const channelName = cleanText((channel as Record<string, unknown>).name, 80);
      if (channelName) {
        developers.push(channelName);
        break;
      }
    }
  }
  let rating: string | undefined;
  const ratingRec = rec.rating;
  if (typeof ratingRec === 'object' && ratingRec !== null) {
    const average = (ratingRec as Record<string, unknown>).average;
    if (typeof average === 'number' && average > 0 && average <= 10) {
      rating = `${average.toFixed(1)}/10`;
    }
  }
  const runtime =
    typeof rec.averageRuntime === 'number'
      ? rec.averageRuntime
      : typeof rec.runtime === 'number'
        ? rec.runtime
        : undefined;
  const summary = truncateMetadataSummary(cleanText(rec.summary, 4000));
  if (!summary && genres.length === 0 && !releaseYear) return null;
  return {
    summary,
    genres,
    developers,
    rating,
    releaseYear,
    runtimeMinutes:
      runtime !== undefined && runtime > 0 && runtime <= 10000
        ? Math.round(runtime)
        : undefined,
    source: 'tvmaze',
  };
}

export interface MusicLookup {
  artist?: string;
  album?: string;
  year?: number;
  /** True when the title itself named the artist ("Artist - Album"). */
  artistFromTitle: boolean;
}

/**
 * Split a music title into artist/album. Handles "Artist - Album",
 * filename-ish titles (extension/year/track number cleaned first),
 * and a lone title with the artist in the subtitle.
 */
export function parseMusicTitle(rawTitle: string, subtitle?: string): MusicLookup {
  const cleaned = cleanLookupTitle(rawTitle);
  const parts = cleaned.title.split(/\s+[-–—]\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return {
      artist: parts[0],
      album: parts.slice(1).join(' - '),
      year: cleaned.year,
      artistFromTitle: true,
    };
  }
  let artist: string | undefined;
  if (subtitle) {
    const candidate = cleanLookupTitle(subtitle.split('•')[0]).title;
    if (candidate && normalizeLookupTitle(candidate) !== normalizeLookupTitle(cleaned.title)) {
      artist = candidate;
    }
  }
  return { artist, album: cleaned.title, year: cleaned.year, artistFromTitle: false };
}

const MUSIC_TAG_JUNK = new Set([
  'owned', 'favorite', 'favourite', 'favorites', 'favourites',
  'seen live', 'wishlist', 'i own this', 'albums i own', 'cd',
  'vinyl', 'british', 'american', 'uk', 'usa', 'male vocalist',
  'female vocalist', 'under 2000 listeners',
]);

/** MusicBrainz tags → up to 3 genres, most-voted first, junk dropped. */
function musicGenres(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const ranked = tags
    .slice(0, 100)
    .filter(
      (t): t is Record<string, unknown> =>
        typeof t === 'object' && t !== null
    )
    .map((t) => ({
      name: cleanText(t.name, 40)?.toLowerCase() ?? '',
      count: typeof t.count === 'number' ? t.count : 0,
    }))
    .filter(
      (t) =>
        t.name.length >= 3 &&
        t.name.length <= 32 &&
        t.count >= 3 &&
        !/^\d+$/.test(t.name) &&
        !MUSIC_TAG_JUNK.has(t.name)
    )
    .sort((a, b) => b.count - a.count);
  const genres: string[] = [];
  for (const tag of ranked) {
    const pretty = tag.name.replace(/\b[a-z]/g, (c) => c.toUpperCase());
    if (!genres.includes(pretty)) genres.push(pretty);
    if (genres.length >= 3) break;
  }
  return genres;
}

function artistCreditNames(credit: unknown): string[] {
  if (!Array.isArray(credit)) return [];
  const names: string[] = [];
  for (const entry of credit.slice(0, 4)) {
    if (typeof entry === 'object' && entry !== null) {
      const rec = entry as Record<string, unknown>;
      const artist = rec.artist;
      const name =
        cleanText(rec.name, 80) ??
        (typeof artist === 'object' && artist !== null
          ? cleanText((artist as Record<string, unknown>).name, 80)
          : undefined);
      if (name) names.push(name);
    }
  }
  return names;
}

/**
 * Parse a MusicBrainz release-group search. Exact album-title
 * match required; a known artist must match the credit. With no
 * known artist, same-titled albums by different artists are
 * ambiguous and return null.
 */
export function parseMusicBrainzReleaseGroups(
  payload: unknown,
  lookup: MusicLookup
): OpenMetadata | null {
  if (typeof payload !== 'object' || payload === null || !lookup.album) return null;
  const groups = (payload as Record<string, unknown>)['release-groups'];
  if (!Array.isArray(groups)) return null;
  const wantedAlbum = normalizeLookupTitle(lookup.album);
  const wantedArtist = lookup.artist ? normalizeLookupTitle(lookup.artist) : '';
  interface Candidate {
    meta: OpenMetadata;
    artistKey: string;
    primaryType: string;
    score: number;
  }
  const candidates: Candidate[] = [];
  for (const entry of groups.slice(0, 25)) {
    if (typeof entry !== 'object' || entry === null) continue;
    const rec = entry as Record<string, unknown>;
    const title = cleanText(rec.title, 200);
    if (!title || normalizeLookupTitle(title) !== wantedAlbum) continue;
    const score = typeof rec.score === 'number' ? rec.score : 0;
    if (score < 80) continue;
    const artists = artistCreditNames(rec['artist-credit']);
    if (wantedArtist && !artists.some((a) => normalizeLookupTitle(a) === wantedArtist)) {
      continue;
    }
    const firstRelease =
      typeof rec['first-release-date'] === 'string'
        ? /^(\d{4})/.exec(rec['first-release-date'])
        : null;
    candidates.push({
      artistKey: artists.map(normalizeLookupTitle).join('|'),
      primaryType: typeof rec['primary-type'] === 'string' ? rec['primary-type'] : '',
      score,
      meta: {
        genres: musicGenres(rec.tags),
        developers: artists.length > 0 ? [artists.join(' & ')] : [],
        releaseYear: firstRelease ? Number(firstRelease[1]) : lookup.year,
        source: 'musicbrainz',
      },
    });
  }
  if (candidates.length === 0) return null;
  if (!wantedArtist && new Set(candidates.map((c) => c.artistKey)).size > 1) return null;
  candidates.sort((a, b) => {
    const albumRank = (c: Candidate) => (c.primaryType === 'Album' ? 0 : 1);
    const yearRank = (c: Candidate) =>
      lookup.year !== undefined && c.meta.releaseYear === lookup.year ? 0 : 1;
    return (
      albumRank(a) - albumRank(b) ||
      yearRank(a) - yearRank(b) ||
      (a.meta.releaseYear ?? 9999) - (b.meta.releaseYear ?? 9999) ||
      b.score - a.score
    );
  });
  return candidates[0].meta;
}

/**
 * Parse a MusicBrainz artist search: exact name match, and two
 * equally-scored exact names (different artists, same name) are
 * ambiguous. Summary is composed by the caller when Wikipedia
 * has no page; `developers` stays empty (the name is the title).
 */
export function parseMusicBrainzArtists(
  payload: unknown,
  name: string
): (OpenMetadata & { artistType?: string; country?: string; beginYear?: number }) | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const artists = (payload as Record<string, unknown>).artists;
  if (!Array.isArray(artists)) return null;
  const wanted = normalizeLookupTitle(name);
  const exact = artists
    .slice(0, 25)
    .filter(
      (a): a is Record<string, unknown> =>
        typeof a === 'object' &&
        a !== null &&
        normalizeLookupTitle(cleanText((a as Record<string, unknown>).name, 200) ?? '') ===
          wanted &&
        typeof (a as Record<string, unknown>).score === 'number' &&
        ((a as Record<string, unknown>).score as number) >= 80
    );
  if (exact.length === 0) return null;
  if (exact.length > 1 && (exact[1].score as number) >= 90) return null;
  const rec = exact[0];
  const area = rec.area;
  const lifeSpan = rec['life-span'];
  const begin =
    typeof lifeSpan === 'object' && lifeSpan !== null
      ? (lifeSpan as Record<string, unknown>).begin
      : undefined;
  const beginYear = typeof begin === 'string' ? /^(\d{4})/.exec(begin) : null;
  return {
    genres: musicGenres(rec.tags),
    developers: [],
    source: 'musicbrainz',
    artistType: cleanText(rec.type, 40),
    country:
      typeof area === 'object' && area !== null
        ? cleanText((area as Record<string, unknown>).name, 80)
        : undefined,
    beginYear: beginYear ? Number(beginYear[1]) : undefined,
  };
}

/**
 * Compose channel metadata from fields already on the item —
 * IPTV channels never trigger a network lookup. Returns null
 * when nothing is known, so the detail page shows nothing extra.
 */
export function composeChannelMetadata(fields: {
  subtitle?: unknown;
  category?: unknown;
  countryName?: unknown;
  countryCode?: unknown;
  languages?: unknown;
}): OpenMetadata | null {
  const segments: string[] = [];
  const push = (value: string | undefined) => {
    if (value && !segments.some((s) => normalizeLookupTitle(s) === normalizeLookupTitle(value))) {
      segments.push(value);
    }
  };
  const subtitle = cleanText(fields.subtitle, 200);
  if (subtitle) {
    for (const part of subtitle.split('•')) push(cleanText(part, 80));
  }
  const category = cleanText(fields.category, 60);
  push(category);
  push(cleanText(fields.countryName, 80) ?? cleanText(fields.countryCode, 8));
  if (Array.isArray(fields.languages)) {
    const languages = fields.languages
      .slice(0, 8)
      .map((l) => cleanText(l, 20))
      .filter((l): l is string => Boolean(l));
    if (languages.length > 0) push(languages.join(', '));
  }
  if (segments.length === 0) return null;
  return {
    summary: truncateMetadataSummary(segments.join(' • ')),
    genres: category ? [category] : [],
    developers: [],
    source: 'seeded',
  };
}
