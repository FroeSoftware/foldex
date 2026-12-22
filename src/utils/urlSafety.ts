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
    // Reject leading zeros: some parsers read them as octal (0177.0.0.1),
    // and the URL parser's normalization must not be load-bearing.
    if (part.length > 1 && part.startsWith('0')) return null;
    const value = Number(part);
    if (value > 255) return null;
    octets.push(value);
  }
  return octets;
}

/** Decode a bare-integer IPv4 spelling (2130706433) to octets, else null. */
function parseIpv4Integer(host: string): number[] | null {
  if (!/^\d{1,10}$/.test(host)) return null;
  const value = Number(host);
  if (!Number.isSafeInteger(value) || value > 0xffffffff) return null;
  return [
    Math.floor(value / 0x1000000) % 256,
    Math.floor(value / 0x10000) % 256,
    Math.floor(value / 0x100) % 256,
    value % 256,
  ];
}

/**
 * Parse an IPv6 literal into 8 hextets, or null when malformed. Handles
 * `::` compression, a trailing dotted-IPv4 tail, and a `%zone` suffix
 * (reported via the zone flag: a scoped address is link-local by nature).
 * Numeric parsing is load-bearing: the WHATWG URL parser canonicalizes
 * `[::ffff:127.0.0.1]` to `[::ffff:7f00:1]`, so string/regex checks for
 * dotted embeddings miss the canonical form entirely (audit B1).
 */
function parseIpv6(host: string): { hextets: number[]; hasZone: boolean } | null {
  let addr = host.toLowerCase();
  let hasZone = false;
  const zoneAt = addr.indexOf('%');
  if (zoneAt !== -1) {
    hasZone = true;
    addr = addr.slice(0, zoneAt);
  }
  if (!addr.includes(':')) return null;
  const dcAt = addr.indexOf('::');
  if (dcAt !== -1 && addr.indexOf('::', dcAt + 1) !== -1) return null;
  const parseSide = (side: string): number[] | null => {
    if (side === '') return [];
    const out: number[] = [];
    const parts = side.split(':');
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (part.includes('.')) {
        // Dotted IPv4 tail is only valid as the final group.
        if (i !== parts.length - 1) return null;
        const octets = parseIpv4(part);
        if (!octets) return null;
        out.push(octets[0] * 256 + octets[1], octets[2] * 256 + octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
        out.push(Number.parseInt(part, 16));
      }
    }
    return out;
  };
  if (dcAt === -1) {
    const hextets = parseSide(addr);
    return hextets && hextets.length === 8 ? { hextets, hasZone } : null;
  }
  const head = parseSide(addr.slice(0, dcAt));
  const tail = parseSide(addr.slice(dcAt + 2));
  if (!head || !tail) return null;
  const zeros = 8 - head.length - tail.length;
  if (zeros < 1) return null; // `::` must compress at least one group
  return { hextets: [...head, ...new Array<number>(zeros).fill(0), ...tail], hasZone };
}

function embeddedIpv4(hextets: number[], at: number): number[] {
  return [
    Math.floor(hextets[at] / 256), hextets[at] % 256,
    Math.floor(hextets[at + 1] / 256), hextets[at + 1] % 256,
  ];
}

function isPrivateIpv4(octets: number[]): boolean {
  const [a, b, c] = octets;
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
  if (a >= 224 && a <= 239) return true; // multicast
  if (a === 192 && b === 31 && c === 196) return true; // AS112
  if (a === 192 && b === 175 && c === 48) return true; // direct delegation AS112
  if (a === 198 && b === 97 && c === 38) return true; // special-purpose
  return false;
}

function isPrivateIpv6(host: string): boolean {
  const parsed = parseIpv6(host);
  if (!parsed) return true; // unparseable literal: fail closed
  const h = parsed.hextets;
  if (parsed.hasZone) return true; // scoped (zone-id) addresses are link-local
  if ((h[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((h[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (deprecated)
  if ((h[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((h[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (h[0] === 0x2001 && h[1] === 0x0db8) return true; // documentation
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true; // 100::/64 discard
  if (h[0] === 0x2001 && h[1] >= 0x0010 && h[1] <= 0x002f) return true; // ORCHID/ORCHIDv2, benchmarking
  // IPv4-embedding forms: classify by the embedded IPv4. Covers the
  // URL-canonical hex spellings ([::ffff:7f00:1]) as well as dotted ones.
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff) {
    return isPrivateIpv4(embeddedIpv4(h, 6)); // ::ffff:0:0/96 mapped
  }
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0xffff && h[5] === 0) {
    return isPrivateIpv4(embeddedIpv4(h, 6)); // ::ffff:0:0:0/96 IPv4-translated (SIIT)
  }
  if (h[0] === 0x2001 && h[1] === 0x0002) return true; // 2001:2::/48 benchmarking
  if (h[0] === 0x5f00) return true; // 5f00::/16 SRv6 SIDs
  if ((h[0] & 0xfff0) === 0x3ff0) return true; // 3fff::/20 documentation
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
    return isPrivateIpv4(embeddedIpv4(h, 6)); // ::/96 compatible (incl. :: and ::1)
  }
  if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
    return isPrivateIpv4(embeddedIpv4(h, 6)); // 64:ff9b::/96 NAT64
  }
  if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0x0001) return true; // 64:ff9b:1::/48 local NAT64
  if (h[0] === 0x2002) return isPrivateIpv4(embeddedIpv4(h, 1)); // 2002::/16 6to4
  if (h[0] === 0x2001 && h[1] === 0x0000) {
    // Teredo: server IPv4 in hextets 2-3, client IPv4 XOR-obfuscated in 6-7.
    if (isPrivateIpv4(embeddedIpv4(h, 2))) return true;
    return isPrivateIpv4(embeddedIpv4([h[6] ^ 0xffff, h[7] ^ 0xffff], 0));
  }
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
  // Numeric-looking hosts that failed strict parsing (leading-zero octets,
  // bare integers, short forms): classify numerically or fail closed —
  // never fall through to "public hostname".
  const ipv4Int = parseIpv4Integer(host);
  if (ipv4Int) return isPrivateIpv4(ipv4Int);
  if (/^[0-9.]+$/.test(host)) return true;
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
 * (file:, nassau-media:, javascript:, …) is rejected so a crafted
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

/**
 * Render-time logo policy (audit B9): a catalog channel's logo must
 * not point at a private/LAN host even if crafted state says so —
 * the M3U parser drops those at parse time, and render re-checks so
 * state written by anything else gets the same rule. User channels
 * may use LAN logos (their tuner serves them).
 */
export function sanitizeLogoUrlForOrigin(
  rawUrl: string | undefined,
  allowPrivateHosts: boolean
): string | undefined {
  const url = sanitizeLogoUrl(rawUrl);
  if (!url) return undefined;
  if (!allowPrivateHosts && urlHostIsPrivateOrLocal(url)) return undefined;
  return url;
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
