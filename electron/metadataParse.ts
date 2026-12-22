import { parseHttpUrl } from './security';

/**
 * Pure parsers/validators for round-3 store metadata (Steam store
 * API + ProtonDB). Split from metadata.ts so tests can exercise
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
    source: rec.source === 'seeded' ? 'seeded' : 'steam',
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
    rec.releaseYear >= 1950 &&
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
