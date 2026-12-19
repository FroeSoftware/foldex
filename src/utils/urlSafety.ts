/**
 * URL safety helpers for IPTV data (renderer side): private-host detection
 * and logo-URL validation. Mirrors electron/security.ts host rules so the
 * catalog filter and the main-process guards agree.
 */

function parseIpv4(host: string): number[] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    octets.push(value);
  }
  return octets;
}

function isPrivateIpv4(octets: number[]): boolean {
  const [a, b] = octets;
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0) return true;
  if (a === 192 && b === 88) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 240) return true;
  if (a === 198 && b === 51) return true;
  if (a === 203 && b === 0) return true;
  return false;
}

function isPrivateIpv6(host: string): boolean {
  const lower = host.toLowerCase();
  if (lower === '::1' || lower === '::') return true;
  const mapped = /^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped) {
    const octets = parseIpv4(mapped[1]);
    return octets ? isPrivateIpv4(octets) : true;
  }
  const first = lower.split(':')[0];
  const firstValue = Number.parseInt(first || '0', 16);
  if (Number.isNaN(firstValue)) return false;
  if ((firstValue & 0xffc0) === 0xfe80) return true;
  if ((firstValue & 0xfe00) === 0xfc00) return true;
  if ((firstValue & 0xff00) === 0xff00) return true;
  if (lower.startsWith('2001:db8:') || lower === '2001:db8') return true;
  return false;
}

export function isPrivateOrLocalHost(rawHost: string): boolean {
  let host = rawHost.trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    return true;
  }
  const ipv4 = parseIpv4(host);
  if (ipv4) return isPrivateIpv4(ipv4);
  if (host.includes(':')) return isPrivateIpv6(host);
  return false;
}

export function urlHostIsPrivateOrLocal(rawUrl: string): boolean {
  try {
    return isPrivateOrLocalHost(new URL(rawUrl).hostname);
  } catch {
    return true;
  }
}

/** http/https URL with a parseable host, else null. */
export function parseHttpUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed;
  } catch {
    return null;
  }
}

const MAX_DATA_LOGO_CHARS = 1_000_000;

/**
 * A logo URL may be http(s) or an inline data:image. Everything else
 * (file:, foldex-media:, javascript:, …) is rejected so a crafted
 * playlist can't make the renderer attempt local-file loads.
 */
export function isSafeLogoUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  const url = rawUrl.trim();
  if (!url) return false;
  if (/^data:image\//i.test(url)) return url.length <= MAX_DATA_LOGO_CHARS;
  return parseHttpUrl(url) !== null;
}

/** The logo URL if safe, else undefined. */
export function sanitizeLogoUrl(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  const url = rawUrl.trim();
  return isSafeLogoUrl(url) ? url : undefined;
}

const BIDI_CONTROLS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

/** Strip bidi/format controls that can spoof names in lists and dialogs. */
export function stripBidiControls(value: string): string {
  return value.replace(BIDI_CONTROLS, '');
}

/**
 * Stream URL policy (renderer mirror of the main-process guards):
 * http(s) only, and private/LAN hosts only for user-added channels.
 */
export function isStreamUrlAllowed(rawUrl: string, allowPrivateHosts: boolean): boolean {
  const parsed = parseHttpUrl(rawUrl);
  if (!parsed) return false;
  if (!allowPrivateHosts && isPrivateOrLocalHost(parsed.hostname)) return false;
  return true;
}
