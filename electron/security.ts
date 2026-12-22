import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import * as path from 'node:path';
import { Readable } from 'node:stream';

/**
 * Security helpers for the main process: media-protocol allowlisting,
 * bounded response reads, private-host detection, and private file writes.
 * Kept free of Electron imports so the logic is unit-testable.
 */

/* --- Private / local host detection --- */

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
  if (a === 0) return true; // "this network" / unspecified
  if (a === 10) return true; // private
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 168) return true; // private
  if (a === 192 && b === 0) return true; // 192.0.0.0/24 special-purpose
  if (a === 192 && b === 88) return true; // 192.88.99.0/24 deprecated relay
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT shared space
  if (a >= 240) return true; // reserved / broadcast
  if (a === 198 && b === 51) return true; // TEST-NET-2
  if (a === 203 && b === 0) return true; // TEST-NET-3
  if (a >= 224 && a <= 239) return true; // multicast
  if (a === 192 && b === 31 && c === 196) return true; // AS112
  if (a === 192 && b === 175 && c === 48) return true; // direct delegation AS112
  if (a === 198 && b === 97 && c === 38) return true; // 198.97.38.0/24 special-purpose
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

/**
 * True when a hostname is loopback, private, link-local, or otherwise not
 * a public internet host. This checks the literal host only; DNS-rebinding
 * (a public name resolving to a private address) is checked separately
 * for main-process fetches via validateFetchHop's resolver, and for
 * renderer streaming via the session webRequest guard.
 */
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

/** True when an http(s) URL's host is private/local. Invalid URLs count as private. */
export function urlHostIsPrivateOrLocal(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return isPrivateOrLocalHost(parsed.hostname);
  } catch {
    return true;
  }
}

/** Parse a URL and require http/https. Returns null otherwise. */
export function parseHttpUrl(rawUrl: unknown): URL | null {
  if (typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed;
  } catch {
    return null;
  }
}

/* --- Bounded response reads --- */

export const MAX_TEXT_RESPONSE_BYTES = 32 * 1024 * 1024;
export const MAX_IMAGE_RESPONSE_BYTES = 16 * 1024 * 1024;
export const MAX_JSON_RESPONSE_BYTES = 4 * 1024 * 1024;

async function readBodyWithCap(
  res: Response,
  maxBytes: number,
  label: string
): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length') ?? NaN);
  if (Number.isFinite(declared) && declared > maxBytes) {
    try {
      await res.body?.cancel();
    } catch {
      /* ignore */
    }
    throw new Error(`${label} response is too large (${declared} bytes)`);
  }
  const reader = res.body?.getReader();
  if (!reader) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) {
      throw new Error(`${label} response is too large (${buf.length} bytes)`);
    }
    return buf;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
      throw new Error(`${label} response exceeded the ${maxBytes}-byte limit`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

export async function readTextWithCap(
  res: Response,
  maxBytes: number,
  label: string
): Promise<string> {
  const buf = await readBodyWithCap(res, maxBytes, label);
  return buf.toString('utf-8');
}

export async function readBufferWithCap(
  res: Response,
  maxBytes: number,
  label: string
): Promise<Buffer> {
  return readBodyWithCap(res, maxBytes, label);
}

/* --- nassau-media:// allowlist --- */

/** Canonicalize a path: resolve symlinks when the file exists. */
export function canonicalPath(filePath: string): string {
  const resolved = path.resolve(filePath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

export function isPathWithinDir(filePath: string, dir: string): boolean {
  const canonicalFile = canonicalPath(filePath);
  const canonicalDir = canonicalPath(dir);
  return (
    canonicalFile === canonicalDir ||
    canonicalFile.startsWith(canonicalDir + path.sep)
  );
}

/**
 * A local file may be served over nassau-media:// only when it lives in one
 * of Nassau's own cache directories or was explicitly registered (picked by
 * the user in a dialog, returned by a resolver, or present in the saved
 * library state loaded from disk).
 */
export function isAllowedMediaPath(
  filePath: string,
  allowedDirs: string[],
  registeredPaths: ReadonlySet<string>
): boolean {
  if (!path.isAbsolute(filePath)) return false;
  const canonical = canonicalPath(filePath);
  if (registeredPaths.has(canonical)) return true;
  return allowedDirs.some((dir) => isPathWithinDir(canonical, dir));
}

/* --- Private file writes (0o600 files, 0o700 dirs) --- */

export function ensurePrivateDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    /* best effort */
  }
  return dir;
}

/**
 * Write a file atomically (tmp + rename) with owner-only permissions.
 * The tmp file is created with O_EXCL under an unpredictable name so a
 * pre-planted symlink (or a stale tmp from a crashed write) at a
 * guessable path can never redirect the write (audit L-8).
 */
export function writePrivateFileSync(filePath: string, data: string | Buffer): void {
  ensurePrivateDir(path.dirname(filePath));
  const bytes = typeof data === 'string' ? Buffer.from(data, 'utf-8') : data;
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 8; attempt++) {
    const tmpPath = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
    let fd: number;
    try {
      fd = fs.openSync(tmpPath, 'wx', 0o600);
    } catch (error) {
      lastError = error;
      continue; // name collision (planted file/symlink): pick a new name
    }
    try {
      fs.writeFileSync(fd, bytes);
      fs.closeSync(fd);
      fs.renameSync(tmpPath, filePath);
    } catch (error) {
      try {
        fs.closeSync(fd);
      } catch {
        /* already closed */
      }
      fs.rmSync(tmpPath, { force: true });
      throw error;
    }
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      /* best effort */
    }
    return;
  }
  throw lastError instanceof Error ? lastError : new Error('Could not create a temp file.');
}

/* --- Bounded disk reads (audit B13 / L-1) --- */

/** State JSON on disk: generous for a big library, fatal for a planted giant. */
export const MAX_STATE_FILE_BYTES = 32 * 1024 * 1024;
/** Trust registry / health map / cover-misses / catalog meta: small JSON. */
export const MAX_SMALL_JSON_FILE_BYTES = 4 * 1024 * 1024;
/** IPTV catalog + language playlist caches (matches the fetch cap). */
export const MAX_CATALOG_CACHE_BYTES = 32 * 1024 * 1024;
/** One achievements-cache entry (game lists are the largest). */
export const MAX_ACHIEVEMENTS_CACHE_BYTES = 16 * 1024 * 1024;
/** IPTV snapshot JPEGs are 320x180 frames; anything near this is not one. */
export const MAX_SNAPSHOT_BYTES = 3 * 1024 * 1024;
/** Manual PDFs larger than this are refused before PDFium sees them. */
export const MAX_MANUAL_PDF_BYTES = 200 * 1024 * 1024;

/**
 * Read at most `maxBytes` from the start of a file (prefix read for
 * parsers that can work with a truncated tail). Returns null when the
 * file is missing, not a regular file, or unreadable. Never reads the
 * whole file when it is larger than the cap.
 */
export function readFilePrefixSync(filePath: string, maxBytes: number): Buffer | null {
  let fd: number;
  try {
    fd = fs.openSync(filePath, 'r');
  } catch {
    return null;
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return null;
    const length = Math.min(stat.size, Math.max(0, maxBytes));
    const buf = Buffer.alloc(length);
    let offset = 0;
    while (offset < length) {
      const read = fs.readSync(fd, buf, offset, length - offset, offset);
      if (read <= 0) break;
      offset += read;
    }
    return buf.subarray(0, offset);
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Read a whole file only when it fits `maxBytes`; oversize files are
 * refused (null) without being read, so callers can route them into
 * their existing corrupt/fresh-start path (audit B13).
 */
export function readFileWithinCapSync(filePath: string, maxBytes: number): Buffer | null {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > maxBytes) return null;
  } catch {
    return null;
  }
  // Read one byte past the cap so a file that grows between stat
  // and read is still refused rather than silently truncated.
  const buf = readFilePrefixSync(filePath, maxBytes + 1);
  if (!buf || buf.length > maxBytes) return null;
  return buf;
}

/** Text form of readFileWithinCapSync. */
export function readTextFileWithinCapSync(filePath: string, maxBytes: number): string | null {
  const buf = readFileWithinCapSync(filePath, maxBytes);
  return buf ? buf.toString('utf-8') : null;
}

/** True when the bytes start with the JPEG SOI + marker magic (FF D8 FF). */
export function hasJpegMagic(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

/**
 * Headers for every nassau-media:// response (audit A9): nosniff stops
 * MIME confusion, and `Content-Security-Policy: sandbox` forces an
 * opaque origin if a media URL is ever navigated to as a document —
 * which is also what keeps a served .svg inert (script in SVG only
 * runs in document context; <img>/video loads are unaffected).
 */
export const MEDIA_RESPONSE_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': 'sandbox',
};

/**
 * Manual-reader navigation gate (audit L-2/A8): only the exact file
 * the reader was opened for may load. Same-file fragment/query
 * navigation (PDF page anchors) stays allowed; any other file,
 * scheme, or host is refused.
 */
export function manualNavigationAllowed(candidateUrl: string, manualFileUrl: string): boolean {
  try {
    const candidate = new URL(candidateUrl);
    const manual = new URL(manualFileUrl);
    return (
      candidate.protocol === 'file:' &&
      manual.protocol === 'file:' &&
      candidate.hostname === manual.hostname &&
      candidate.pathname === manual.pathname
    );
  } catch {
    return false;
  }
}

/** Tighten permissions on an existing file (best effort). */
export function chmodPrivateFile(filePath: string): void {
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    /* best effort */
  }
}

/* --- Redirect-validating fetch (H1: CVE-2026-70605 class) --- */

interface RedirectFetchPolicy {
  /** Allow private/loopback/link-local hosts (user-added LAN sources). */
  allowPrivateHosts: boolean;
  /**
   * When set, private hosts are allowed only at these exact origins
   * (scheme://host:port) — a user-confirmed LAN playlist may redirect
   * within its own origin, never sideways to another LAN service
   * (audit A4). Public hops still get the DNS-rebinding check.
   */
  allowedPrivateOrigins?: ReadonlySet<string>;
  /** Require https at the initial URL and every redirect hop. */
  requireHttps?: boolean;
  maxRedirects?: number;
  /**
   * Check resolved addresses for DNS rebinding. Default true. The
   * fixed iptv-org catalog host opts out: it is a hardcoded https URL
   * whose TLS certificate authenticates the server, and some
   * proxy/VPN setups legitimately resolve it to a local proxy address.
   */
  checkDns?: boolean;
}

export type HostResolver = (hostname: string) => Promise<string[]>;

/**
 * Whether a resolved address is a LAN/loopback target a rebinding
 * attack could actually reach. Deliberately narrower than
 * isPrivateOrLocalHost: benchmark (198.18/15) and CGNAT (100.64/10)
 * addresses are how fake-IP proxies (Clash/Surge) represent public
 * hosts, and they cannot route to a LAN service — blocking them
 * would break playback for those users without stopping any attack.
 * Literal URL hosts keep the strict check.
 */
function isLanIpv4(octets: number[]): boolean {
  const [a, b, c] = octets;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

export function isLanOrLoopbackAddress(rawAddr: string): boolean {
  let addr = rawAddr.trim().toLowerCase();
  if (addr.startsWith('[') && addr.endsWith(']')) addr = addr.slice(1, -1);
  const ipv4 = parseIpv4(addr);
  if (ipv4) return isLanIpv4(ipv4);
  if (addr.includes(':')) {
    const parsed = parseIpv6(addr);
    if (!parsed) return true; // unparseable resolver answer: fail closed
    const h = parsed.hextets;
    if (parsed.hasZone) return true;
    if ((h[0] & 0xffc0) === 0xfe80) return true; // link-local
    if ((h[0] & 0xffc0) === 0xfec0) return true; // site-local (deprecated)
    if ((h[0] & 0xfe00) === 0xfc00) return true; // unique-local
    // IPv4-embedding forms classify by the embedded address, including
    // the hex canonical spellings a resolver may return (::ffff:7f00:1).
    if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && (h[5] === 0xffff || h[5] === 0)) {
      return isLanIpv4(embeddedIpv4(h, 6));
    }
    if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0xffff && h[5] === 0) {
      return isLanIpv4(embeddedIpv4(h, 6)); // IPv4-translated (SIIT)
    }
    if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
      return isLanIpv4(embeddedIpv4(h, 6));
    }
    if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0x0001) return true;
    if (h[0] === 0x2002) return isLanIpv4(embeddedIpv4(h, 1));
    if (h[0] === 0x2001 && h[1] === 0x0000) {
      if (isLanIpv4(embeddedIpv4(h, 2))) return true;
      return isLanIpv4(embeddedIpv4([h[6] ^ 0xffff, h[7] ^ 0xffff], 0));
    }
    return false;
  }
  return false;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Validate one fetch hop: http(s) only, https when required, and no
 * private/local host unless the policy allows it. When a resolver is
 * supplied, hostnames are also checked by their resolved addresses so a
 * public name pointing at a LAN address (DNS rebinding) is rejected.
 */
async function validateFetchHop(
  rawUrl: string,
  policy: RedirectFetchPolicy,
  resolveHost?: HostResolver
): Promise<URL> {
  const parsed = parseHttpUrl(rawUrl);
  if (!parsed) throw new Error('Only http(s) URLs can be fetched.');
  if (policy.requireHttps && parsed.protocol !== 'https:') {
    throw new Error('Only https URLs can be fetched here.');
  }
  const privateAllowed =
    policy.allowPrivateHosts &&
    (policy.allowedPrivateOrigins === undefined ||
      policy.allowedPrivateOrigins.has(parsed.origin));
  if (!privateAllowed) {
    if (isPrivateOrLocalHost(parsed.hostname)) {
      throw new Error('That address points at a private or local network host.');
    }
    if (
      policy.checkDns !== false &&
      resolveHost &&
      !parseIpv4(parsed.hostname) &&
      !parsed.hostname.includes(':')
    ) {
      let addresses: string[] = [];
      try {
        addresses = await resolveHost(parsed.hostname);
      } catch {
        addresses = [];
      }
      if (addresses.some((addr) => isLanOrLoopbackAddress(addr))) {
        throw new Error('That hostname resolves to a private or local network address.');
      }
    }
  }
  return parsed;
}

type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; redirect?: string; signal?: AbortSignal }
) => Promise<Response>;

/**
 * A fetch that pins DNS (audit B2): resolve the hostname, validate
 * every returned address, then connect directly to a validated
 * address (original hostname preserved in Host + TLS SNI) — the
 * connect-time resolution cannot diverge from the checked one,
 * closing the check-then-connect TOCTOU that Chromium's
 * re-resolution leaves open. Redirects are not followed (the
 * redirect-validating wrapper re-pins per hop). Used for main-process
 * fetches of attacker-influenced hosts; renderer/media loads cannot
 * pin and remain best-effort via the session guard.
 */
export function createPinnedFetch(
  resolveHost: HostResolver,
  isBlockedAddress: (addr: string) => boolean = isLanOrLoopbackAddress
): FetchLike {
  return async (rawUrl, init = {}) => {
    const parsed = parseHttpUrl(rawUrl);
    if (!parsed) throw new Error('Only http(s) URLs can be fetched.');
    const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
    const isLiteral = parseIpv4(hostname) !== null || hostname.includes(':');
    let pinned: { address: string; family: number } | null = null;
    if (!isLiteral) {
      const addresses = await resolveHost(hostname);
      if (addresses.length === 0) throw new Error('That hostname could not be resolved.');
      if (addresses.some((addr) => isBlockedAddress(addr))) {
        throw new Error('That hostname resolves to a private or local network address.');
      }
      const first = addresses[0];
      pinned = { address: first, family: first.includes(':') ? 6 : 4 };
    } else if (isBlockedAddress(hostname)) {
      throw new Error('That address points at a private or local network host.');
    }
    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    // Connect straight to the validated address; the original
    // hostname rides in the Host header and TLS SNI/certificate
    // validation, so the connection cannot be rebound between the
    // check and the connect.
    const connectHost = pinned ? pinned.address : hostname;
    const headers: Record<string, string> = { ...(init.headers ?? {}) };
    if (pinned && !Object.keys(headers).some((k) => k.toLowerCase() === 'host')) {
      headers.Host = parsed.host;
    }
    return new Promise<Response>((resolve, reject) => {
      const req = transport.request(
        {
          protocol: parsed.protocol,
          hostname: connectHost,
          port: parsed.port ? Number(parsed.port) : isHttps ? 443 : 80,
          path: `${parsed.pathname}${parsed.search}`,
          method: init.method ?? 'GET',
          headers,
          servername: isHttps ? hostname : undefined,
          rejectUnauthorized: true,
        },
        (res) => {
          const headers = new Headers();
          for (const [key, value] of Object.entries(res.headers)) {
            if (Array.isArray(value)) {
              for (const v of value) headers.append(key, v);
            } else if (typeof value === 'string') {
              headers.set(key, value);
            }
          }
          const status = res.statusCode ?? 502;
          // Null-body statuses must not carry a stream: the
          // Response constructor throws, and inside this callback
          // that throw would crash the main process (second-pass
          // hunt: a pinned-fetch target answering 204/304 was a
          // remote app crash).
          const nullBody = status === 204 || status === 205 || status === 304;
          if (nullBody) res.resume();
          try {
            resolve(
              new Response(
                nullBody
                  ? null
                  : (Readable.toWeb(res) as ReadableStream<Uint8Array>),
                { status, headers }
              )
            );
          } catch (error) {
            reject(error instanceof Error ? error : new Error('Bad response'));
          }
        }
      );
      req.on('error', reject);
      if (init.signal) {
        if (init.signal.aborted) {
          req.destroy(new Error('Aborted'));
          return;
        }
        init.signal.addEventListener('abort', () => req.destroy(new Error('Aborted')), {
          once: true,
        });
      }
      req.end();
    });
  };
}

/**
 * Pinned fetch with a transport fallback: validation rejections
 * (private/resolved-private hosts) never fall back — they are the
 * security decision. Pure transport failures (proxy-only networks
 * where Node's direct connection cannot work, resolver outages) fall
 * back to the supplied fetch (Electron net.fetch) — https only.
 * Over plain http the fallback's re-resolution is a deterministic
 * rebinding path (public answers that RST force the fallback, whose
 * fresh lookup can return a LAN address; second-pass hunt), while
 * https fallback still requires a valid certificate for the
 * hostname, which a LAN impostor cannot present.
 */
export function createPinnedFetchWithFallback(
  resolveHost: HostResolver,
  fallback: FetchLike
): FetchLike {
  const pinned = createPinnedFetch(resolveHost);
  return async (url, init) => {
    try {
      return await pinned(url, init);
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (/private or local/.test(message)) throw error;
      if (init?.signal?.aborted) throw error;
      if (!url.toLowerCase().startsWith('https://')) throw error;
      return fallback(url, init);
    }
  };
}

/**
 * Fetch following redirects manually, validating every hop. Electron's
 * net.fetch historically followed redirects into file:// and LAN targets
 * (CVE-2026-70605); validating per hop closes that class regardless of
 * the Electron version's own behavior.
 */
export async function fetchWithRedirectValidation(
  fetchFn: FetchLike,
  rawUrl: string,
  init: { headers?: Record<string, string>; signal?: AbortSignal } = {},
  policy: RedirectFetchPolicy = { allowPrivateHosts: false },
  resolveHost?: HostResolver
): Promise<Response> {
  const maxRedirects = policy.maxRedirects ?? 5;
  let current = (await validateFetchHop(rawUrl, policy, resolveHost)).toString();
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = await fetchFn(current, { ...init, redirect: 'manual' });
    if (!REDIRECT_STATUSES.has(res.status)) {
      // Pinned-fetch Responses carry no URL; expose the final hop so
      // callers resolving relative candidates keep working.
      try {
        Object.defineProperty(res, 'url', { value: current });
      } catch {
        /* platform Response may seal it; callers fall back */
      }
      return res;
    }
    const location = res.headers.get('location');
    try {
      await res.body?.cancel();
    } catch {
      /* ignore */
    }
    if (!location) return res;
    if (hop === maxRedirects) throw new Error('Too many redirects.');
    const next = new URL(location, current).toString();
    current = (await validateFetchHop(next, policy, resolveHost)).toString();
  }
  throw new Error('Too many redirects.');
}

/* --- Command-string parsing (M10: escape-aware splitter) --- */

/**
 * Split a stored launch command into argv. POSIX-ish quoting: backslash
 * escapes the next character outside quotes and inside double quotes
 * (for " \ $ `), single quotes are literal. Returns null on an
 * unterminated quote so callers can refuse instead of guessing.
 */
export function splitCommandArgs(input: string): string[] | null {
  const args: string[] = [];
  let current = '';
  let hasCurrent = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else current += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === '\\' && i + 1 < input.length && '"\\$`'.includes(input[i + 1])) {
        current += input[i + 1];
        i++;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasCurrent = true;
    } else if (ch === '\\' && i + 1 < input.length) {
      current += input[i + 1];
      hasCurrent = true;
      i++;
    } else if (/\s/.test(ch)) {
      if (hasCurrent || current.length > 0) {
        args.push(current);
        current = '';
        hasCurrent = false;
      }
    } else {
      current += ch;
      hasCurrent = true;
    }
  }
  if (quote) return null;
  if (hasCurrent || current.length > 0) args.push(current);
  return args;
}

/* --- env-wrapper unwrapping (B3: trust must bind the real program) --- */

const DANGEROUS_ENV_PREFIXES = ['LD_', 'DYLD_', 'ELECTRON_'];
const DANGEROUS_ENV_NAMES = new Set([
  'NODE_OPTIONS', 'NODE_PATH', 'PATH', 'PYTHONPATH', 'PYTHONHOME',
  'PERL5LIB', 'RUBYLIB', 'JAVA_TOOL_OPTIONS', '_JAVA_OPTIONS',
  'GCONV_PATH', 'LOCPATH', 'NLSPATH', 'HOSTALIASES',
  'GTK_MODULES', 'GIO_EXTRA_MODULES', 'OPENSSL_CONF', 'QT_PLUGIN_PATH',
  'HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME',
]);

/** True for env assignments that can hijack a spawned program's loading. */
export function isDangerousEnvAssignment(name: string): boolean {
  return (
    DANGEROUS_ENV_NAMES.has(name) ||
    DANGEROUS_ENV_PREFIXES.some((prefix) => name.startsWith(prefix))
  );
}

export interface UnwrappedArgv {
  /** Effective argv with any `env` wrapper removed. */
  argv: string[];
  /** VAR=value assignments the wrapper carried (names only matter for trust). */
  assignments: { name: string; value: string }[];
  /** Variable names the wrapper unsets (-u). */
  unset: string[];
  /** True when the wrapper carried -i/--ignore-environment. */
  ignoreEnvironment: boolean;
  /** True when an `env` wrapper was present. */
  wrapped: boolean;
}

function isEnvProgram(token: string): boolean {
  // Only the system env counts as a wrapper: a user program that
  // happens to be named `env` is the real program and stays bound
  // by its own fingerprint.
  return token === 'env' || token === '/usr/bin/env' || token === '/bin/env';
}

/**
 * Unwrap leading `env` commands (nested wrappers included): skip
 * env options and VAR=value assignments so trust and spawning bind
 * the real program, not /usr/bin/env (audit B3). Unknown env
 * options (e.g. -S split-string, --chdir) stop the unwrap at that
 * token, which then fails program resolution — fail-closed rather
 * than spawning a command shape trust never bound. Returns the
 * input unchanged when argv[0] is not env.
 */
export function unwrapEnvArgv(argv: string[]): UnwrappedArgv {
  const assignments: { name: string; value: string }[] = [];
  const unset: string[] = [];
  let ignoreEnvironment = false;
  let wrapped = false;
  let rest = argv;
  while (rest.length > 0 && isEnvProgram(rest[0])) {
    wrapped = true;
    let i = 1;
    for (; i < rest.length; i++) {
      const token = rest[i];
      if (token === '--') {
        i++;
        break;
      }
      if (token === '-i' || token === '--ignore-environment' || token === '-') {
        ignoreEnvironment = true;
        continue;
      }
      if (token === '-0' || token === '--null') continue;
      if (token === '-u' || token === '--unset') {
        if (i + 1 < rest.length) unset.push(rest[i + 1]);
        i++; // consumes the variable name
        continue;
      }
      if (token.startsWith('--unset=')) {
        unset.push(token.slice('--unset='.length));
        continue;
      }
      const assign = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(token);
      if (assign) {
        assignments.push({ name: assign[1], value: assign[2] });
        continue;
      }
      break;
    }
    if (i >= rest.length) return { argv, assignments, unset, ignoreEnvironment, wrapped };
    rest = rest.slice(i);
  }
  return { argv: rest, assignments, unset, ignoreEnvironment, wrapped };
}

/**
 * Names of loader-hijacking env assignments smuggled through other
 * wrappers' argv shapes: flatpak `--env=NAME=value` / `--env NAME=value`,
 * bwrap/systemd-run `--setenv NAME value` / `--setenv=NAME=value`, or a
 * bare `NAME=value` token anywhere in the command. Nassau refuses
 * these outright, same as env-wrapper assignments (audit B3).
 */
export function findDangerousEnvTokens(argv: string[]): string[] {
  const found: string[] = [];
  const check = (candidate: string | undefined): void => {
    if (!candidate) return;
    const assign = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(candidate);
    if (assign && isDangerousEnvAssignment(assign[1])) found.push(assign[1]);
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--env=') || token.startsWith('--setenv=')) {
      check(token.slice(token.indexOf('=') + 1));
    } else if (/^-E[A-Za-z_]/.test(token)) {
      // systemd-run combined short flag: -ELD_PRELOAD=...
      check(token.slice(2));
    } else if (
      token.startsWith('--property=Environment=') ||
      token.startsWith('Environment=')
    ) {
      // systemd-run --property=Environment=NAME=value
      check(token.slice(token.indexOf('Environment=') + 'Environment='.length));
    } else if (token === '--env' || token === '--setenv' || token === '-E') {
      check(argv[i + 1]);
      // bwrap shape: --setenv NAME value (name without '=')
      const name = argv[i + 1];
      if (name && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && isDangerousEnvAssignment(name)) {
        found.push(name);
      }
    } else {
      check(token);
    }
  }
  return [...new Set(found)];
}

/** Quote one argv token for storage in a command string (round-trips via splitCommandArgs). */
export function quoteCommandArg(arg: string): string {
  if (arg.length > 0 && !/[\s"'\\$`]/.test(arg)) return arg;
  return `"${arg.replace(/["\\$`]/g, '\\$&')}"`;
}

/* --- Text hygiene (L14: bidi controls + length caps) --- */

const BIDI_CONTROLS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const C0_CONTROLS = /[\u0000-\u001f\u007f]/g;

/** Strip bidi/format controls that can spoof names in dialogs and lists. */
export function stripBidiControls(value: string): string {
  return value.replace(BIDI_CONTROLS, '');
}

/** Strip C0 controls (newlines included) that can fake dialog lines (B5). */
export function stripControlChars(value: string): string {
  return value.replace(C0_CONTROLS, '');
}

export function cleanDisplayText(value: unknown, maxLength = 200): string {
  if (typeof value !== 'string') return '';
  return stripControlChars(stripBidiControls(value)).slice(0, maxLength);
}

/**
 * Render argv for a confirm dialog: each token JSON-quoted so embedded
 * whitespace or control characters show as visible escapes instead of
 * rendering as fake dialog lines (audit B5).
 */
export function formatArgvForDialog(argv: string[]): string {
  return argv.map((token) => JSON.stringify(token)).join(' ');
}

/* --- Steam / external-target validation (L2, M9) --- */

const STEAM_RUN_RE = /^steam:\/\/rungameid\/(\d{1,12})$/;

/** True only for steam://rungameid/<digits> — the one Steam URL Nassau opens. */
export function isSafeSteamUrl(raw: string): boolean {
  return STEAM_RUN_RE.test(raw.trim());
}

export function steamRunUrl(appId: string): string | null {
  return /^\d{1,12}$/.test(appId.trim()) ? `steam://rungameid/${appId.trim()}` : null;
}

/** Extensions Nassau may hand to the OS default handler via openPath. */
const OPEN_PATH_MEDIA_EXTENSIONS = new Set([
  '.mp4', '.mkv', '.webm', '.avi', '.mov', '.m4v', '.wmv', '.mpg', '.mpeg',
  '.mp3', '.flac', '.ogg', '.wav', '.m4a', '.aac', '.opus', '.wma',
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp',
  '.pdf', '.txt', '.md',
]);

/**
 * Whether a local path may be opened with the OS default handler:
 * directories and plain media/document files only — never executables,
 * scripts, .desktop files, or AppImages (those go through Nassau's own
 * launch paths with their trust checks). The extension is checked on
 * the symlink-resolved target as well as the link name (audit B11):
 * `movie.mp4` → script must not pass. `.svg` is excluded — its
 * default handler is a browser, where SVG script runs.
 */
export function isSafeOpenPathTarget(filePath: string, isDirectory: boolean): boolean {
  if (!path.isAbsolute(filePath)) return false;
  if (isDirectory) return true;
  if (!OPEN_PATH_MEDIA_EXTENSIONS.has(path.extname(filePath).toLowerCase())) return false;
  const resolvedExt = path.extname(canonicalPath(filePath)).toLowerCase();
  return OPEN_PATH_MEDIA_EXTENSIONS.has(resolvedExt);
}
