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
  parseProtonDbSummary,
  parseSteamAppDetails,
  type ProtonDbSummary,
  type SteamMetadata,
} from './metadataParse';

export {
  parseProtonDbSummary,
  parseSteamAppDetails,
  validateItemMetadata,
  validateProtonDbInfo,
  type ProtonDbSummary,
  type SteamMetadata,
} from './metadataParse';

/**
 * Round-3 store metadata: Steam store API + ProtonDB lookups for
 * detail pages. Fetches go through the same redirect-validating
 * wrapper as cover lookups (public https only, rebinding-checked
 * hops); parsers are pure and unit-tested against recorded shapes.
 * Callers gate on the user's cover-fetch consent — this module
 * never decides consent itself.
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
