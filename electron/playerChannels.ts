/**
 * Channel cycling order for the standalone IPTV player.
 *
 * Right/Left on the remote (and gamepad bumpers) walk favorites
 * first — in the same `order` the favorites row shows — then the
 * rest of the channel list in its existing order, wrapping around.
 * Catalog order is country-grouped, so plain order cycling jumped
 * across countries; favorites-first matches how the user actually
 * surfs. With no favorites the walk is the plain list order.
 */

export interface CyclableChannel {
  streamUrl?: unknown;
  order?: unknown;
  favorite?: unknown;
}

function channelOrder(channel: CyclableChannel): number {
  return typeof channel.order === 'number' ? channel.order : 0;
}

/** Favorites first (by order), then the rest (by order). Stable. */
export function orderChannelsForCycling<T extends CyclableChannel>(
  channels: T[]
): T[] {
  const byOrder = (a: T, b: T) => channelOrder(a) - channelOrder(b);
  const favorites = channels.filter((c) => c.favorite === true).sort(byOrder);
  const rest = channels.filter((c) => c.favorite !== true).sort(byOrder);
  return [...favorites, ...rest];
}

/* TV-mode language filter for cycling. Mirrors
   channelMatchesTvLanguage in src/utils/m3u.ts (the renderer owns
   browsing; this copy keeps channel-surfing consistent with what
   TV mode shows). Favorites always pass; then the channel's own
   language data; then iptv-org language-index membership; then
   the country fallback. Keep the two maps in sync. */
const LANGUAGE_COUNTRIES: Record<string, string[]> = {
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

export interface TvCyclableChannel extends CyclableChannel {
  countryCode?: unknown;
  languages?: unknown;
  channelOrigin?: unknown;
}

export function channelMatchesTvLanguageForCycling(
  channel: TvCyclableChannel,
  uiLanguage: string,
  languageUrls: ReadonlySet<string> | null
): boolean {
  if (channel.favorite === true) return true;
  if (Array.isArray(channel.languages) && channel.languages.length > 0) {
    return channel.languages.includes(uiLanguage);
  }
  if (
    languageUrls &&
    typeof channel.streamUrl === 'string' &&
    languageUrls.has(channel.streamUrl)
  ) {
    return true;
  }
  if (languageUrls !== null && channel.channelOrigin !== 'user') return false;
  const countries = LANGUAGE_COUNTRIES[uiLanguage] ?? LANGUAGE_COUNTRIES.en;
  const code = typeof channel.countryCode === 'string' ? channel.countryCode.toUpperCase() : '';
  return countries.includes(code);
}

/**
 * The TV-mode cycling list: channels matching the UI language,
 * with the currently-playing channel kept in the walk even when
 * it falls outside the filter (the user is watching it; the next
 * step lands on a filtered neighbor). An empty filtered list
 * falls back to the full list so surfing never dead-ends.
 */
export function filterChannelsForTvCycling<T extends TvCyclableChannel>(
  channels: T[],
  currentStreamUrl: string | undefined,
  uiLanguage: string,
  languageUrls: ReadonlySet<string> | null
): T[] {
  const filtered = channels.filter((c) =>
    channelMatchesTvLanguageForCycling(c, uiLanguage, languageUrls)
  );
  if (filtered.length === 0) return channels;
  const current = channels.find((c) => c.streamUrl === currentStreamUrl);
  if (current && !filtered.includes(current)) return [current, ...filtered];
  return filtered;
}

/**
 * The channel one step from `currentStreamUrl` in the cycling
 * order. A current channel missing from the list starts the walk
 * at the first favorite (or first channel when none are favorited).
 */
export function nextCycledChannel<T extends CyclableChannel>(
  channels: T[],
  currentStreamUrl: string | undefined,
  delta: -1 | 1
): T | null {
  const ordered = orderChannelsForCycling(channels);
  if (ordered.length === 0) return null;
  const currentIndex = ordered.findIndex(
    (channel) => channel.streamUrl === currentStreamUrl
  );
  if (currentIndex < 0) return ordered[0];
  return ordered[(currentIndex + delta + ordered.length) % ordered.length];
}
