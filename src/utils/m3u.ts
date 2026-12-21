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
 * Group channels by country in Nassau's fixed order: United States first,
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

/** Language names + ISO 639-2 codes → ISO 639-1, for tvg-language parsing. */
const LANGUAGE_NAME_TO_CODE: Record<string, string> = {
  english: 'en', spanish: 'es', french: 'fr', german: 'de',
  portuguese: 'pt', italian: 'it', dutch: 'nl', russian: 'ru',
  japanese: 'ja', korean: 'ko', chinese: 'zh', arabic: 'ar',
  eng: 'en', spa: 'es', fra: 'fr', fre: 'fr', deu: 'de', ger: 'de',
  por: 'pt', ita: 'it', nld: 'nl', dut: 'nl', rus: 'ru', jpn: 'ja',
  kor: 'ko', zho: 'zh', chi: 'zh', ara: 'ar',
  hin: 'hi', urd: 'ur', ben: 'bn', tam: 'ta', tel: 'te', mar: 'mr',
  guj: 'gu', pan: 'pa', kan: 'kn', mal: 'ml', tha: 'th', vie: 'vi',
  ind: 'id', msa: 'ms', tur: 'tr', pol: 'pl', ukr: 'uk', ces: 'cs',
  ell: 'el', heb: 'he', fas: 'fa', pus: 'ps', sin: 'si', mya: 'my',
  khm: 'km', lao: 'lo', amh: 'am', som: 'so', hau: 'ha', yor: 'yo',
  ibo: 'ig', swa: 'sw', ron: 'ro', hun: 'hu', bul: 'bg', hrv: 'hr',
  srp: 'sr', slk: 'sk', slv: 'sl', dan: 'da', nor: 'no', swe: 'sv',
  fin: 'fi', est: 'et', lav: 'lv', lit: 'lt', kat: 'ka', aze: 'az',
  kaz: 'kk', uzb: 'uz', tgk: 'tg', kir: 'ky', hye: 'hy',
};

/**
 * Normalize a tvg-language attribute ("English", "eng", "en",
 * "Spanish;English") to ISO 639-1 codes. Unknown tokens drop.
 */
export function parseTvgLanguages(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined;
  const codes: string[] = [];
  for (const token of raw.split(/[;,/]/)) {
    const t = token.trim().toLowerCase();
    if (!t) continue;
    const code = LANGUAGE_NAME_TO_CODE[t] ?? (/^[a-z]{2}$/.test(t) ? t : undefined);
    if (code && !codes.includes(code)) codes.push(code);
    if (codes.length >= 4) break;
  }
  return codes.length > 0 ? codes : undefined;
}

/** iptv-org language-playlist code for each UI language. */
export const IPTV_ORG_LANGUAGE_CODES: Record<string, string> = {
  en: 'eng', es: 'spa', fr: 'fra', de: 'deu', pt: 'por', it: 'ita',
  nl: 'nld', ru: 'rus', ja: 'jpn', ko: 'kor', zh: 'zho', ar: 'ara',
};

/**
 * Countries whose broadcasts are primarily in each UI language.
 * Fallback for channels with no language data (the iptv-org
 * language index is the primary source). Multilingual countries
 * leak some foreign-language channels through this fallback —
 * e.g. Hindi channels under 'en' via IN — which is why the
 * index membership wins whenever it is loaded.
 */
export const LANGUAGE_COUNTRIES: Record<string, string[]> = {
  en: ['US', 'GB', 'AU', 'CA', 'NZ', 'IE', 'ZA', 'IN', 'PH', 'SG', 'NG', 'KE', 'GH', 'JM', 'TT', 'BS', 'BZ', 'GY', 'MT', 'UG', 'TZ', 'ZM', 'ZW', 'BW', 'LK', 'FJ', 'PG'],
  es: ['ES', 'MX', 'AR', 'CO', 'CL', 'PE', 'VE', 'EC', 'GT', 'CU', 'DO', 'BO', 'PY', 'UY', 'HN', 'NI', 'SV', 'CR', 'PA', 'PR', 'GQ'],
  fr: ['FR', 'BE', 'CH', 'CA', 'LU', 'MC', 'SN', 'CI', 'CM', 'ML', 'BF', 'NE', 'TG', 'BJ', 'GA', 'CG', 'CD', 'MG', 'HT', 'MU', 'DZ', 'MA', 'TN', 'LB'],
  de: ['DE', 'AT', 'CH', 'LI', 'LU'],
  pt: ['PT', 'BR', 'AO', 'MZ', 'CV', 'GW', 'ST', 'TL'],
  it: ['IT', 'CH', 'SM', 'VA'],
  nl: ['NL', 'BE', 'SR'],
  ru: ['RU', 'BY', 'KZ', 'KG'],
  ja: ['JP'],
  ko: ['KR', 'KP'],
  zh: ['CN', 'TW', 'HK', 'MO', 'SG'],
  ar: ['SA', 'EG', 'AE', 'QA', 'KW', 'OM', 'BH', 'JO', 'LB', 'IQ', 'SY', 'YE', 'LY', 'TN', 'DZ', 'MA', 'SD', 'PS', 'MR'],
};

export interface TvLanguageChannel {
  streamUrl?: string;
  countryCode?: string;
  languages?: string[];
  channelOrigin?: 'catalog' | 'user';
  favorite?: boolean;
}

/**
 * TV-mode IPTV language filter: does this channel belong to the
 * selected UI language? Favorites always show (the user pinned
 * them). Otherwise, in order: the channel's own tvg-language
 * data; membership in the iptv-org language index (stream URL
 * set, when loaded); the country fallback for user channels and
 * for everything while the index is unavailable. Catalog
 * channels absent from a loaded index are excluded — the index
 * refreshes on the same daily cadence as the catalog.
 */
export function channelMatchesTvLanguage(
  channel: TvLanguageChannel,
  uiLanguage: string,
  languageUrls: ReadonlySet<string> | null
): boolean {
  if (channel.favorite) return true;
  if (channel.languages && channel.languages.length > 0) {
    return channel.languages.includes(uiLanguage);
  }
  if (languageUrls && channel.streamUrl && languageUrls.has(channel.streamUrl)) {
    return true;
  }
  const indexLoaded = languageUrls !== null;
  if (indexLoaded && channel.channelOrigin !== 'user') return false;
  const countries = LANGUAGE_COUNTRIES[uiLanguage] ?? LANGUAGE_COUNTRIES.en;
  const code = (channel.countryCode ?? '').toUpperCase();
  return countries.includes(code);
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

interface ParseM3uOptions {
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
      languages: parseTvgLanguages(attrs['tvg-language']),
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
