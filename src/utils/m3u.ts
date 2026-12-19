import { IptvChannelInfo } from '../types';
import { sanitizeLogoUrl, stripBidiControls, urlHostIsPrivateOrLocal } from './urlSafety';

/** EU member-state ISO codes (for the US → EU → rest country ordering). */
const EU_COUNTRY_CODES = new Set([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR',
  'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK',
  'SI', 'ES', 'SE',
]);

const COUNTRY_NAME_OVERRIDES: Record<string, string> = {
  UK: 'United Kingdom',
  US: 'United States',
  KR: 'South Korea',
  KP: 'North Korea',
  RU: 'Russia',
  IR: 'Iran',
  SY: 'Syria',
  LA: 'Laos',
  VN: 'Vietnam',
  TW: 'Taiwan',
  HK: 'Hong Kong',
  MO: 'Macau',
  PS: 'Palestine',
  BO: 'Bolivia',
  VE: 'Venezuela',
  MD: 'Moldova',
  TZ: 'Tanzania',
  BN: 'Brunei',
  FM: 'Micronesia',
  VA: 'Vatican City',
};

const displayNamesCache = new Map<string, Intl.DisplayNames | null>();

function displayNamesFor(locale: string): Intl.DisplayNames | null {
  if (!displayNamesCache.has(locale)) {
    try {
      displayNamesCache.set(locale, new Intl.DisplayNames([locale], { type: 'region' }));
    } catch {
      displayNamesCache.set(locale, null);
    }
  }
  return displayNamesCache.get(locale) ?? null;
}

/** Country display name in the given UI language (English by default). */
export function countryNameForCode(
  code: string | undefined,
  locale = 'en'
): string | undefined {
  if (!code) return undefined;
  const upper = code.toUpperCase();
  if (locale === 'en' && COUNTRY_NAME_OVERRIDES[upper]) return COUNTRY_NAME_OVERRIDES[upper];
  try {
    const name = displayNamesFor(locale)?.of(upper === 'UK' ? 'GB' : upper);
    return name && name !== upper ? name : undefined;
  } catch {
    return undefined;
  }
}

/** Sentinel country selection meaning "every country". */
export const ALL_COUNTRIES = 'ALL';

/** Default IPTV country for each UI language (English → United States). */
const LANGUAGE_DEFAULT_COUNTRY: Record<string, string> = {
  en: 'US',
  es: 'ES',
  fr: 'FR',
  de: 'DE',
  pt: 'PT',
  it: 'IT',
  nl: 'NL',
  ru: 'RU',
  ja: 'JP',
  ko: 'KR',
  zh: 'CN',
  ar: 'SA',
};

/**
 * The country an IPTV section should open on for a UI language: the
 * language's home country when it has channels, otherwise All countries.
 */
export function defaultCountryForLanguage(
  language: string,
  availableCodes: Iterable<string>
): string {
  const wanted = LANGUAGE_DEFAULT_COUNTRY[language] ?? 'US';
  for (const code of availableCodes) {
    if (code.toUpperCase() === wanted) return wanted;
  }
  return ALL_COUNTRIES;
}

/** Sort rank for country groups: US first, then EU, then the rest, unknown last. */
export function countryGroupRank(code: string | undefined): number {
  if (!code) return 3;
  const upper = code.toUpperCase();
  if (upper === 'US') return 0;
  if (EU_COUNTRY_CODES.has(upper)) return 1;
  return 2;
}

interface CountryGroup<T> {
  code: string;
  name: string;
  channels: T[];
}

/**
 * Group channels by country in Foldex's fixed order: United States first,
 * then EU countries (alphabetical), then the rest (alphabetical), with
 * unknown-country channels last. Channels within a country are alphabetical.
 */
export function groupChannelsByCountry<T extends { title: string; countryCode?: string; countryName?: string; favorite?: boolean }>(
  channels: T[]
): CountryGroup<T>[] {
  const byCode = new Map<string, T[]>();
  for (const ch of channels) {
    const code = (ch.countryCode ?? '').toUpperCase() || 'ZZ';
    const list = byCode.get(code) ?? [];
    list.push(ch);
    byCode.set(code, list);
  }
  const groups: CountryGroup<T>[] = [];
  for (const [code, list] of byCode.entries()) {
    const name =
      code === 'ZZ'
        ? 'International'
        : list[0]?.countryName || countryNameForCode(code) || code;
    groups.push({
      code,
      name,
      channels: [...list].sort(
        (a, b) =>
          Number(b.favorite === true) - Number(a.favorite === true) ||
          a.title.localeCompare(b.title, undefined, { sensitivity: 'base' })
      ),
    });
  }
  groups.sort((a, b) => {
    const rankDiff = countryGroupRank(a.code === 'ZZ' ? undefined : a.code) -
      countryGroupRank(b.code === 'ZZ' ? undefined : b.code);
    if (rankDiff !== 0) return rankDiff;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });
  return groups;
}

function parseExtinfAttrs(line: string): { attrs: Record<string, string>; name: string } {
  const attrs: Record<string, string> = {};
  const attrRegex = /([\w-]+)="([^"]*)"/g;
  let match: RegExpExecArray | null;
  let lastAttrEnd = -1;
  while ((match = attrRegex.exec(line)) !== null) {
    attrs[match[1].toLowerCase()] = match[2];
    lastAttrEnd = attrRegex.lastIndex;
  }
  let name = '';
  if (lastAttrEnd >= 0) {
    const commaIdx = line.indexOf(',', lastAttrEnd);
    name = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : '';
  } else {
    const commaIdx = line.indexOf(',');
    name = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : '';
  }
  return { attrs, name };
}

/** Country code from tvg-country, else the tvg-id suffix ("DWEnglish.de" → DE). */
function countryCodeFromAttrs(attrs: Record<string, string>): string | undefined {
  const direct = attrs['tvg-country']?.trim();
  if (direct && /^[a-zA-Z]{2}$/.test(direct)) return direct.toUpperCase();
  const tvgId = attrs['tvg-id']?.trim();
  if (tvgId) {
    // iptv-org ids look like "DWEnglish.de@HD" — country is the segment
    // after the last dot, before any "@quality" suffix.
    const base = tvgId.split('@')[0];
    const suffix = base.split('.').pop();
    if (suffix && /^[a-zA-Z]{2}$/.test(suffix)) {
      const upper = suffix.toUpperCase();
      return upper === 'UK' ? 'GB' : upper;
    }
  }
  return undefined;
}

/** Hard cap on parsed channels so a hostile playlist can't flood the library. */
const MAX_M3U_CHANNELS = 50_000;

export interface ParseM3uOptions {
  /**
   * Allow stream/logo URLs on private or local hosts. True for playlists
   * and channels the user added explicitly (home tuners are legitimate);
   * false for the default iptv-org catalog, whose entries must be public.
   */
  allowPrivateHosts?: boolean;
}

/**
 * Parse an M3U playlist into channel entries. Handles #EXTINF attributes
 * (tvg-id, tvg-logo, tvg-country, group-title) and skips malformed entries.
 * Stream URLs must be http(s); logo URLs are scheme-validated.
 */
export function parseM3u(text: string, options: ParseM3uOptions = {}): IptvChannelInfo[] {
  const allowPrivateHosts = options.allowPrivateHosts ?? true;
  const channels: IptvChannelInfo[] = [];
  const lines = text.split(/\r?\n/);
  let pending: { attrs: Record<string, string>; name: string } | null = null;

  for (const rawLine of lines) {
    if (channels.length >= MAX_M3U_CHANNELS) break;
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      pending = parseExtinfAttrs(line);
      continue;
    }
    if (line.startsWith('#')) continue;
    // A stream URL line.
    if (!/^https?:\/\//i.test(line)) {
      pending = null;
      continue;
    }
    if (!allowPrivateHosts && urlHostIsPrivateOrLocal(line)) {
      // Default-catalog entries must point at public hosts.
      pending = null;
      continue;
    }
    const attrs = pending?.attrs ?? {};
    // Playlist text is untrusted: strip bidi spoofing controls and cap
    // lengths before names reach the library or any dialog (L14).
    const name =
      stripBidiControls((pending?.name || '').trim()).slice(0, 200) ||
      nameFromStreamUrl(line);
    const countryCode = countryCodeFromAttrs(attrs);
    let logoUrl = sanitizeLogoUrl(attrs['tvg-logo']);
    if (logoUrl && !allowPrivateHosts && urlHostIsPrivateOrLocal(logoUrl)) {
      logoUrl = undefined;
    }
    const category = attrs['group-title']
      ? stripBidiControls(attrs['group-title'].trim()).slice(0, 100) || undefined
      : undefined;
    channels.push({
      name,
      streamUrl: line,
      logoUrl,
      countryCode,
      countryName: countryNameForCode(countryCode),
      category,
    });
    pending = null;
  }
  return channels;
}

export function nameFromStreamUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./, '');
    const pathPart = parsed.pathname.split('/').filter(Boolean).pop() ?? '';
    const cleaned = pathPart.replace(/\.(m3u8?|mp4|ts)$/i, '').replace(/[-_]+/g, ' ').trim();
    return cleaned ? `${host} — ${cleaned}` : host;
  } catch {
    return 'Channel';
  }
}

/** Dedupe key for a stream URL (trimmed, exact — URLs are case-sensitive). */
export function streamUrlKey(url: string): string {
  return url.trim();
}

/**
 * Stable hex key for a stream URL (snapshot file naming). Two independent
 * FNV-1a 64-bit hashes concatenated → 32 hex chars.
 */
export function snapshotKeyForUrl(url: string): string {
  const fnv = (seed: bigint): string => {
    let hash = seed;
    const prime = 1099511628211n;
    const mask = (1n << 64n) - 1n;
    for (let i = 0; i < url.length; i++) {
      hash ^= BigInt(url.charCodeAt(i));
      hash = (hash * prime) & mask;
    }
    return hash.toString(16).padStart(16, '0');
  };
  return fnv(14695981039346656037n) + fnv(1099511628211n ^ 14695981039346656037n);
}

/** Filter parsed channels down to those whose stream URL is not already present. */
export function filterNewChannels(
  incoming: IptvChannelInfo[],
  existingUrls: Set<string>
): IptvChannelInfo[] {
  const seen = new Set<string>();
  const fresh: IptvChannelInfo[] = [];
  for (const ch of incoming) {
    const key = streamUrlKey(ch.streamUrl);
    if (existingUrls.has(key) || seen.has(key)) continue;
    seen.add(key);
    fresh.push(ch);
  }
  return fresh;
}
