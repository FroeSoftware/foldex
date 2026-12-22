import * as crypto from 'node:crypto';
import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import { stripBidiControls } from './security';

/**
 * TV Remote: a LAN-only HTTP server that serves a self-contained
 * phone remote page and accepts control commands from paired
 * devices. Security model:
 * - The server only binds while the user has the feature enabled.
 * - Pairing is required: while the TV connect popup is open, the
 *   app shows a QR code (URL + one-time pairing token) and a
 *   4-digit typed code. Either one exchanges for a persistent
 *   per-device token. Pairing attempts are rejected while the
 *   popup is closed, and 10 failed tries lock pairing until the
 *   user refreshes the code or reopens the popup.
 * - Device tokens are stored only as SHA-256 hashes in state,
 *   expire 30 days after issue, and rotate on re-pairing: a fresh
 *   pairing for the same device identity (the phone page's stored
 *   device key) invalidates the previous token immediately.
 * - Requests must carry a LAN Host header and, when an Origin
 *   header is present, a same-origin one; pairing failures all
 *   return one generic response so the endpoint is not an oracle
 *   for popup/lockout state. Control commands are rate-limited
 *   per device.
 * - Unpaired clients can reach only the remote page shell and the
 *   pairing endpoint; control/state endpoints require a valid
 *   device token. Pairing attempts are rate-limited per address.
 * - The server exposes no library data — only minimal control state
 *   (now-playing title, playback flags) for paired devices.
 */

export interface RemoteDeviceRecord {
  id: string;
  name: string;
  tokenHash: string;
  createdAt: number;
  lastSeenAt: number;
  /** When the current token was issued (rotates on re-pairing). */
  issuedAt: number;
  /** When the current token stops working (issuedAt + 30 days). */
  expiresAt: number;
  /**
   * SHA-256 of the phone page's stable device key, when the phone
   * presented one. Re-pairing with the same key rotates this
   * device's token instead of adding a second record.
   */
  deviceKeyHash?: string;
}

export type RemoteCommand =
  | { type: 'nav'; key: 'up' | 'down' | 'left' | 'right' | 'select' | 'back' }
  | { type: 'home' }
  | { type: 'options' }
  | { type: 'section'; delta: -1 | 1 }
  | { type: 'playpause' }
  | { type: 'volume'; delta: number }
  | { type: 'mute' }
  | { type: 'fullscreen' }
  | { type: 'text'; text: string }
  | { type: 'key'; key: 'backspace' | 'enter' }
  | { type: 'pointer-move'; dx: number; dy: number }
  | { type: 'pointer-click'; button?: 'left' | 'right' }
  | { type: 'pointer-scroll'; dy: number }
  | { type: 'pointer-show' };

export interface RemotePublicState {
  nowPlaying: string | null;
  playing: boolean;
  volume: number; // 0..1
  muted: boolean;
  fullscreen: boolean;
  view: string;
  /** Trackpad live (pointer scope: remote on — stays live during
   * the game handoff, unlike system keys). */
  trackpad: boolean;
}

// 10 minutes: the 4-digit code space is small (10,000), so the window
// stays short and attempts are rate-limited per address below.
const PAIRING_TTL_MS = 10 * 60 * 1000;
const PAIRING_MAX_ATTEMPTS = 5;
const PAIRING_WINDOW_MS = 60 * 1000;
const PAIRING_MAX_FAILED_ATTEMPTS = 10;

export type PairingErrorCode =
  | 'not-open'
  | 'locked'
  | 'rate-limited'
  | 'expired'
  | 'used'
  | 'mismatch';

export type PairingResult =
  | { ok: true; token: string; deviceId: string }
  | { ok: false; error: string; errorCode: PairingErrorCode };
const MAX_BODY_BYTES = 16 * 1024;
const MAX_TEXT_LEN = 500;

/** Paired-device tokens live 30 days, then the phone re-pairs. */
export const DEVICE_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** In-memory device cap, matching the persisted state cap. */
export const MAX_REMOTE_DEVICES = 16;
/** Per-device /api/control budget: 30 commands/s, burst of 60. */
export const CONTROL_RATE_PER_SEC = 30;
export const CONTROL_RATE_BURST = 60;
const MAX_CONNECTIONS = 32;

/** One generic pairing failure for every HTTP pair rejection. */
export const GENERIC_PAIR_ERROR =
  'Pairing failed. Check the code on the TV and try again.';

function positiveFinite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

/** Device name as stored/shown: bidi + control chars stripped. */
export function sanitizeDeviceName(name: unknown): string {
  if (typeof name !== 'string') return 'Phone';
  const cleaned = stripBidiControls(name)
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 60);
  return cleaned || 'Phone';
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function generateDeviceToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function generatePairingCode(): string {
  // 4 digits, uniformly distributed. The smaller space is balanced by
  // the 10-minute window and per-address attempt rate limiting.
  return String(crypto.randomInt(0, 10_000)).padStart(4, '0');
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

interface PendingPairing {
  code: string;
  qrToken: string;
  expiresAt: number;
}

/**
 * Pairing + device-token logic, kept free of HTTP/Electron so it can
 * be unit-tested directly. `now` is injectable for tests.
 */
export class PairingManager {
  private pending: PendingPairing | null = null;
  private attempts = new Map<string, number[]>();
  private pairingOpen = false;
  private pairingLocked = false;
  private pairingConsumed = false;
  private failedAttempts = 0;
  devices: RemoteDeviceRecord[] = [];

  constructor(private now: () => number = Date.now) {}

  /**
   * Load persisted devices, migrating legacy records that predate
   * token expiry. Migration rule: issued-at is the stored
   * issuedAt, else createdAt (the original pairing time), else
   * load time; expiry is issued-at + 30 days unless a stored
   * expiresAt says otherwise. A legacy token paired more than
   * 30 days ago is therefore already expired and dropped here —
   * that phone simply re-pairs. Names are re-sanitized, expired
   * records dropped, and the list capped to the most recently
   * seen MAX_REMOTE_DEVICES. Returns true when anything changed
   * (caller should re-persist).
   */
  loadDevices(devices: RemoteDeviceRecord[]): boolean {
    const now = this.now();
    let changed = false;
    const migrated: RemoteDeviceRecord[] = [];
    for (const d of devices ?? []) {
      if (!d || typeof d.id !== 'string' || typeof d.tokenHash !== 'string') {
        changed = true;
        continue;
      }
      const issuedAt =
        positiveFinite(d.issuedAt) ?? positiveFinite(d.createdAt) ?? now;
      const expiresAt = Math.min(
        positiveFinite(d.expiresAt) ?? issuedAt + DEVICE_TOKEN_TTL_MS,
        issuedAt + DEVICE_TOKEN_TTL_MS
      );
      if (expiresAt <= now) {
        changed = true;
        continue;
      }
      const record: RemoteDeviceRecord = {
        ...d,
        name: sanitizeDeviceName(d.name),
        issuedAt,
        expiresAt,
      };
      if (
        record.name !== d.name ||
        record.issuedAt !== d.issuedAt ||
        record.expiresAt !== d.expiresAt
      ) {
        changed = true;
      }
      migrated.push(record);
    }
    migrated.sort((a, b) => b.lastSeenAt - a.lastSeenAt);
    this.devices = migrated.slice(0, MAX_REMOTE_DEVICES);
    if (this.devices.length !== migrated.length) changed = true;
    return changed;
  }

  /** Drop devices whose tokens have expired. True when any dropped. */
  pruneExpired(): boolean {
    const now = this.now();
    const before = this.devices.length;
    this.devices = this.devices.filter(
      (d) => (positiveFinite(d.expiresAt) ?? Number.POSITIVE_INFINITY) > now
    );
    return this.devices.length !== before;
  }

  get isPairingOpen(): boolean {
    return this.pairingOpen;
  }

  get isPairingLocked(): boolean {
    return this.pairingLocked;
  }

  get pairingFailedAttempts(): number {
    return this.failedAttempts;
  }

  get isPairingExpired(): boolean {
    return Boolean(
      this.pairingOpen && this.pending && this.now() > this.pending.expiresAt
    );
  }

  /**
   * Open or close pairing. Opening always creates a fresh code/QR
   * pair and clears any lockout; closing invalidates the pending
   * credentials immediately.
   */
  setPairingOpen(open: boolean): { code: string; qrToken: string; expiresAt: number } | null {
    if (!open) {
      this.pairingOpen = false;
      this.pending = null;
      this.pairingLocked = false;
      this.pairingConsumed = false;
      this.failedAttempts = 0;
      this.attempts.clear();
      return null;
    }
    this.pairingOpen = true;
    return this.refreshPairing();
  }

  /**
   * Replace the current code/QR pair. Refreshing is the local
   * user's explicit reset, so it also clears the lockout and the
   * per-address attempt window.
   */
  refreshPairing(): { code: string; qrToken: string; expiresAt: number } | null {
    if (!this.pairingOpen) return null;
    this.pending = {
      code: generatePairingCode(),
      qrToken: crypto.randomBytes(16).toString('hex'),
      expiresAt: this.now() + PAIRING_TTL_MS,
    };
    this.pairingLocked = false;
    this.pairingConsumed = false;
    this.failedAttempts = 0;
    this.attempts.clear();
    return { ...this.pending };
  }

  /** Backwards-compatible helper: explicitly open a fresh pairing. */
  beginPairing(): { code: string; qrToken: string; expiresAt: number } {
    const pairing = this.setPairingOpen(true);
    if (!pairing) throw new Error('Pairing did not open.');
    return pairing;
  }

  currentPairing(): { code: string; qrToken: string; expiresAt: number } | null {
    if (!this.pairingOpen || !this.pending || this.now() > this.pending.expiresAt) return null;
    return { ...this.pending };
  }

  private rateLimited(address: string): boolean {
    const cutoff = this.now() - PAIRING_WINDOW_MS;
    const list = (this.attempts.get(address) ?? []).filter((t) => t > cutoff);
    this.attempts.set(address, list);
    return list.length >= PAIRING_MAX_ATTEMPTS;
  }

  /**
   * Exchange a typed code or QR token for a persistent device token.
   * Returns the raw token once; only its hash is kept.
   */
  pair(
    address: string,
    credential: { code?: string; qrToken?: string },
    deviceName: string,
    deviceKey?: string
  ): PairingResult {
    if (!this.pairingOpen) {
      return {
        ok: false,
        error: 'Pairing is not open. Open the connect popup on the TV.',
        errorCode: 'not-open',
      };
    }
    if (this.pairingLocked) {
      return {
        ok: false,
        error: 'Too many tries. Press New code on the TV.',
        errorCode: 'locked',
      };
    }
    if (this.rateLimited(address)) {
      return {
        ok: false,
        error: 'Too many pairing attempts. Wait a minute and try again.',
        errorCode: 'rate-limited',
      };
    }
    const list = this.attempts.get(address) ?? [];
    list.push(this.now());
    this.attempts.set(address, list);

    const pending = this.currentPairing();
    if (!pending) {
      return this.pairingConsumed
        ? {
            ok: false,
            error: 'That pairing code was already used. Press New code on the TV.',
            errorCode: 'used',
          }
        : {
            ok: false,
            error: 'Pairing code expired. Press New code on the TV.',
            errorCode: 'expired',
          };
    }
    const codeOk =
      typeof credential.code === 'string' && timingSafeEqualStr(credential.code, pending.code);
    const qrOk =
      typeof credential.qrToken === 'string' &&
      timingSafeEqualStr(credential.qrToken, pending.qrToken);
    if (!codeOk && !qrOk) {
      this.failedAttempts += 1;
      if (this.failedAttempts >= PAIRING_MAX_FAILED_ATTEMPTS) {
        this.pairingLocked = true;
        return {
          ok: false,
          error: 'Too many tries. Press New code on the TV.',
          errorCode: 'locked',
        };
      }
      return { ok: false, error: 'That code did not match.', errorCode: 'mismatch' };
    }

    const token = generateDeviceToken();
    const now = this.now();
    this.pruneExpired();
    const deviceKeyHash =
      typeof deviceKey === 'string' && deviceKey.length > 0
        ? hashToken(deviceKey.slice(0, 128))
        : undefined;
    // Rotation: re-pairing the same device identity replaces its
    // token in place, so the previous token stops working the
    // moment the new one is issued.
    let device = deviceKeyHash
      ? this.devices.find((d) => d.deviceKeyHash === deviceKeyHash)
      : undefined;
    if (device) {
      device.name = sanitizeDeviceName(deviceName);
      device.tokenHash = hashToken(token);
      device.issuedAt = now;
      device.expiresAt = now + DEVICE_TOKEN_TTL_MS;
      device.lastSeenAt = now;
    } else {
      device = {
        id: `dev-${crypto.randomBytes(6).toString('hex')}`,
        name: sanitizeDeviceName(deviceName),
        tokenHash: hashToken(token),
        createdAt: now,
        lastSeenAt: now,
        issuedAt: now,
        expiresAt: now + DEVICE_TOKEN_TTL_MS,
        ...(deviceKeyHash ? { deviceKeyHash } : {}),
      };
      // In-memory cap matches the persisted cap: evict the least
      // recently seen device rather than growing without bound.
      if (this.devices.length >= MAX_REMOTE_DEVICES) {
        let lru = 0;
        for (let i = 1; i < this.devices.length; i += 1) {
          if (this.devices[i].lastSeenAt < this.devices[lru].lastSeenAt) lru = i;
        }
        this.devices.splice(lru, 1);
      }
      this.devices.push(device);
    }
    // One popup opening pairs one device. Consume the credentials
    // and close pairing outright (audit A5): the code/QR stop
    // existing the moment a device pairs, instead of lingering
    // until the popup happens to close.
    this.pending = null;
    this.pairingOpen = false;
    this.pairingConsumed = true;
    this.failedAttempts = 0;
    return { ok: true, token, deviceId: device.id };
  }

  /**
   * Resolve a bearer token to its device, or null. Updates
   * lastSeen. An expired token resolves to null and its record
   * is dropped, so a sniffed or stale token cannot come back.
   */
  authenticate(token: string | null | undefined): RemoteDeviceRecord | null {
    if (!token || typeof token !== 'string' || token.length > 256) return null;
    const hash = hashToken(token);
    const device = this.devices.find((d) => timingSafeEqualStr(d.tokenHash, hash));
    if (!device) return null;
    const now = this.now();
    // Defensive migration for any record that reached us without
    // expiry fields (loadDevices normally handles this).
    if (!positiveFinite(device.expiresAt)) {
      device.issuedAt =
        positiveFinite(device.issuedAt) ?? positiveFinite(device.createdAt) ?? now;
      device.expiresAt = device.issuedAt + DEVICE_TOKEN_TTL_MS;
    }
    if (now >= device.expiresAt) {
      this.devices = this.devices.filter((d) => d !== device);
      return null;
    }
    device.lastSeenAt = now;
    return device;
  }

  revoke(deviceId: string): boolean {
    const before = this.devices.length;
    this.devices = this.devices.filter((d) => d.id !== deviceId);
    return this.devices.length !== before;
  }
}

/**
 * Commands a gamepad may legitimately send through the renderer
 * bridge (audit A5). Text entry and pointer control drive the real
 * desktop cursor/keyboard and are phone-only: a compromised
 * renderer must not reach system input through the gamepad IPC.
 */
export function isGamepadCommand(command: RemoteCommand): boolean {
  switch (command.type) {
    case 'nav':
    case 'home':
    case 'options':
    case 'section':
    case 'playpause':
    case 'volume':
    case 'mute':
    case 'fullscreen':
      return true;
    default:
      return false;
  }
}

/** Validate + normalize a control command from the wire. */
export function parseRemoteCommand(raw: unknown): RemoteCommand | null {
  if (!raw || typeof raw !== 'object') return null;
  const cmd = raw as Record<string, unknown>;
  switch (cmd.type) {
    case 'nav': {
      const key = cmd.key;
      if (key === 'up' || key === 'down' || key === 'left' || key === 'right' || key === 'select' || key === 'back') {
        return { type: 'nav', key };
      }
      return null;
    }
    case 'home':
      return { type: 'home' };
    case 'options':
      return { type: 'options' };
    case 'section': {
      if (cmd.delta === -1 || cmd.delta === 1) return { type: 'section', delta: cmd.delta };
      return null;
    }
    case 'playpause':
      return { type: 'playpause' };
    case 'volume': {
      const delta = typeof cmd.delta === 'number' && Number.isFinite(cmd.delta) ? cmd.delta : 0;
      if (delta === 0) return null;
      return { type: 'volume', delta: Math.max(-1, Math.min(1, delta)) };
    }
    case 'mute':
      return { type: 'mute' };
    case 'fullscreen':
      return { type: 'fullscreen' };
    case 'text': {
      if (typeof cmd.text !== 'string') return null;
      return { type: 'text', text: cmd.text.slice(0, MAX_TEXT_LEN) };
    }
    case 'key': {
      if (cmd.key === 'backspace' || cmd.key === 'enter') return { type: 'key', key: cmd.key };
      return null;
    }
    case 'pointer-move': {
      const dx = typeof cmd.dx === 'number' && Number.isFinite(cmd.dx) ? cmd.dx : 0;
      const dy = typeof cmd.dy === 'number' && Number.isFinite(cmd.dy) ? cmd.dy : 0;
      return { type: 'pointer-move', dx: Math.max(-2000, Math.min(2000, dx)), dy: Math.max(-2000, Math.min(2000, dy)) };
    }
    case 'pointer-click': {
      // Absent button = left click (older pages). An unrecognized
      // button value rejects the command, like other strict fields.
      if (cmd.button === undefined) return { type: 'pointer-click' };
      if (cmd.button === 'left' || cmd.button === 'right') {
        return { type: 'pointer-click', button: cmd.button };
      }
      return null;
    }
    case 'pointer-scroll': {
      // dy follows the wheel-deltaY convention: positive scrolls
      // down (content moves up). Non-finite values are rejected;
      // finite values clamp to the same ±2000 range as deltas.
      if (typeof cmd.dy !== 'number' || !Number.isFinite(cmd.dy)) return null;
      const dy = Math.max(-2000, Math.min(2000, cmd.dy));
      if (dy === 0) return null;
      return { type: 'pointer-scroll', dy };
    }
    case 'pointer-show':
      return { type: 'pointer-show' };
    default:
      return null;
  }
}

/**
 * Per-device token bucket for /api/control. Each device may burst
 * `capacity` commands, refilling at `refillPerSec`; a flooded or
 * stolen token gets 429s instead of unbounded desktop input.
 * `now` is injectable for tests.
 */
export class CommandRateLimiter {
  private buckets = new Map<string, { tokens: number; updatedAt: number }>();

  constructor(
    private capacity: number = CONTROL_RATE_BURST,
    private refillPerSec: number = CONTROL_RATE_PER_SEC,
    private now: () => number = Date.now
  ) {}

  allow(deviceId: string): boolean {
    const now = this.now();
    let bucket = this.buckets.get(deviceId);
    if (!bucket) {
      bucket = { tokens: this.capacity, updatedAt: now };
      this.buckets.set(deviceId, bucket);
    }
    const elapsedSec = Math.max(0, (now - bucket.updatedAt) / 1000);
    bucket.tokens = Math.min(
      this.capacity,
      bucket.tokens + elapsedSec * this.refillPerSec
    );
    bucket.updatedAt = now;
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    // Bound memory: revoked/expired devices leave stale buckets.
    if (this.buckets.size > 64) {
      for (const [id, b] of this.buckets) {
        if (now - b.updatedAt > 60_000) this.buckets.delete(id);
      }
    }
    return true;
  }

  forget(deviceId: string): void {
    this.buckets.delete(deviceId);
  }
}

/* --- Host / Origin validation (DNS-rebinding + cross-site POSTs) --- */

const LAN_HOST_SUFFIXES = ['.local', '.lan', '.home', '.internal', '.home.arpa', '.localdomain'];
const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** Hostname from a Host header (lowercase, no port/brackets), or null. */
export function parseHostHeader(host: string | undefined): string | null {
  if (typeof host !== 'string') return null;
  const trimmed = host.trim().toLowerCase();
  if (!trimmed || trimmed.length > 300 || /[\s\u0000-\u001f\u007f]/.test(trimmed)) return null;
  let hostname: string;
  if (trimmed.startsWith('[')) {
    const close = trimmed.indexOf(']');
    if (close < 0) return null;
    hostname = trimmed.slice(1, close);
    const rest = trimmed.slice(close + 1);
    if (rest && !/^:\d{1,5}$/.test(rest)) return null;
  } else {
    const colon = trimmed.lastIndexOf(':');
    if (colon >= 0) {
      if (!/^\d{1,5}$/.test(trimmed.slice(colon + 1))) return null;
      hostname = trimmed.slice(0, colon);
    } else {
      hostname = trimmed;
    }
  }
  if (hostname.endsWith('.')) hostname = hostname.slice(0, -1);
  return hostname || null;
}

function hostHeaderPort(host: string | undefined): number {
  if (typeof host !== 'string') return 80;
  const trimmed = host.trim();
  const match = trimmed.startsWith('[')
    ? /^\[[^\]]*\]:(\d{1,5})$/.exec(trimmed)
    : /:(\d{1,5})$/.exec(trimmed);
  return match ? Number(match[1]) : 80;
}

/**
 * The remote is a LAN server: accept only IP literals, localhost,
 * single-label LAN names, and known LAN suffixes. A public DNS
 * name in Host is a rebinding/cross-site attempt, not a phone.
 */
export function isAllowedHostHeader(host: string | undefined): boolean {
  const hostname = parseHostHeader(host);
  if (!hostname) return false;
  if (hostname === 'localhost') return true;
  if (net.isIP(hostname) !== 0) return true;
  const labels = hostname.split('.');
  if (!labels.every((label) => HOST_LABEL_RE.test(label))) return false;
  if (labels.length === 1) return true;
  return LAN_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix));
}

/**
 * Browsers send Origin on POSTs; the phone page is same-origin,
 * so a present Origin must name this server's own host:port.
 * Absent Origin (non-browser clients) is allowed — the bearer
 * token still gates control/state, and pairing stays generic.
 */
export function isAllowedOriginHeader(
  origin: string | undefined,
  host: string | undefined
): boolean {
  if (origin === undefined) return true;
  if (typeof origin !== 'string' || origin === 'null') return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:') return false;
  const originHost = parseHostHeader(parsed.host);
  const requestHost = parseHostHeader(host);
  if (!originHost || !requestHost || originHost !== requestHost) return false;
  const originPort = parsed.port ? Number(parsed.port) : 80;
  return originPort === hostHeaderPort(host);
}

/** First non-internal IPv4 address, for the pairing URL. */
export function lanAddress(): string {
  const nets = os.networkInterfaces();
  for (const entries of Object.values(nets)) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) return entry.address;
    }
  }
  return '127.0.0.1';
}

export interface RemoteServerHooks {
  onCommand: (command: RemoteCommand) => void;
  getPublicState: () => RemotePublicState;
  onDevicesChanged: () => void;
  onPairingChanged?: () => void;
}

export class TvRemoteServer {
  readonly pairing: PairingManager;
  private readonly rateLimiter: CommandRateLimiter;
  private server: http.Server | null = null;
  private sockets = new Set<net.Socket>();
  port = 0;

  constructor(
    private hooks: RemoteServerHooks,
    now: () => number = Date.now
  ) {
    this.pairing = new PairingManager(now);
    this.rateLimiter = new CommandRateLimiter(
      CONTROL_RATE_BURST,
      CONTROL_RATE_PER_SEC,
      now
    );
  }

  get running(): boolean {
    return this.server !== null;
  }

  async start(port = 0): Promise<number> {
    if (this.server) return this.port;
    const server = http.createServer((req, res) => {
      void this.handle(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Server error.' }));
      });
    });
    // Slow-loris / connection-flood guards: bounded header and
    // request lifetimes, and a hard cap on live sockets (a phone
    // plus a few polls is single digits; 32 is generous).
    server.headersTimeout = 10_000;
    server.requestTimeout = 30_000;
    server.keepAliveTimeout = 5_000;
    server.maxConnections = MAX_CONNECTIONS;
    server.on('connection', (socket) => {
      if (this.sockets.size >= MAX_CONNECTIONS) {
        socket.destroy();
        return;
      }
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '0.0.0.0', () => resolve());
    });
    const address = server.address();
    this.port = typeof address === 'object' && address ? address.port : port;
    this.server = server;
    return this.port;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.port = 0;
    this.pairing.setPairingOpen(false);
    if (!server) return;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private bearer(req: http.IncomingMessage): string | null {
    const header = req.headers.authorization;
    if (typeof header === 'string' && header.startsWith('Bearer ')) {
      return header.slice('Bearer '.length);
    }
    return null;
  }

  private async readBody(req: http.IncomingMessage): Promise<Record<string, unknown> | null> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
      total += (chunk as Buffer).length;
      if (total > MAX_BODY_BYTES) return null;
      chunks.push(chunk as Buffer);
    }
    try {
      const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }

  private json(res: http.ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(JSON.stringify(body));
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const address = req.socket.remoteAddress ?? 'unknown';

    // LAN-only surface: reject public-DNS Host headers (rebinding)
    // and cross-origin browser POSTs before any route runs.
    if (
      !isAllowedHostHeader(req.headers.host) ||
      !isAllowedOriginHeader(req.headers.origin, req.headers.host)
    ) {
      return this.json(res, 403, { ok: false, error: 'Forbidden.' });
    }

    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
      });
      res.end(REMOTE_PAGE_HTML);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/pair') {
      // Every pairing failure — popup closed, wrong code, expired,
      // used, locked, rate-limited, malformed body — returns the
      // same status and body, so the endpoint cannot be probed
      // for popup or lockout state. Lockout behavior is unchanged.
      const fail = () => this.json(res, 403, { ok: false, error: GENERIC_PAIR_ERROR });
      const body = await this.readBody(req);
      if (!body) return fail();
      const result = this.pairing.pair(
        address,
        {
          code: typeof body.code === 'string' ? body.code : undefined,
          qrToken: typeof body.qrToken === 'string' ? body.qrToken : undefined,
        },
        typeof body.name === 'string' ? body.name : 'Phone',
        typeof body.deviceKey === 'string' ? body.deviceKey : undefined
      );
      if (!result.ok) {
        if (result.errorCode !== 'not-open') this.hooks.onPairingChanged?.();
        return fail();
      }
      this.hooks.onDevicesChanged();
      return this.json(res, 200, { ok: true, token: result.token, deviceId: result.deviceId });
    }

    // Everything below requires a paired device token.
    const deviceCountBefore = this.pairing.devices.length;
    const device = this.pairing.authenticate(this.bearer(req));
    if (this.pairing.devices.length !== deviceCountBefore) {
      // authenticate() dropped an expired record; persist that.
      this.hooks.onDevicesChanged();
    }
    if (!device) return this.json(res, 401, { ok: false, error: 'Not paired.' });

    if (req.method === 'POST' && url.pathname === '/api/control') {
      if (!this.rateLimiter.allow(device.id)) {
        return this.json(res, 429, { ok: false, error: 'Too many commands. Slow down.' });
      }
      const body = await this.readBody(req);
      const command = parseRemoteCommand(body);
      if (!command) return this.json(res, 400, { ok: false, error: 'Unknown command.' });
      this.hooks.onCommand(command);
      return this.json(res, 200, { ok: true, state: this.hooks.getPublicState() });
    }

    if (req.method === 'POST' && url.pathname === '/api/state') {
      return this.json(res, 200, { ok: true, state: this.hooks.getPublicState() });
    }

    return this.json(res, 404, { ok: false, error: 'Not found.' });
  }
}

/**
 * The phone remote page. Fully self-contained: inline CSS/JS, no
 * external assets, no library data. The pairing token may arrive in
 * the URL fragment (from the QR code) and is exchanged immediately;
 * the device token then lives in localStorage on the phone.
 */
export const REMOTE_PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Nassau Remote</title>
<style>
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:#101014; color:#f2f2f5; min-height:100dvh; display:flex; flex-direction:column; }
  header { display:flex; align-items:center; gap:10px; padding:14px 16px 6px; }
  .palm { width:26px; height:26px; border-radius:7px; background:#f5f2eb; color:#141414; display:flex; align-items:center; justify-content:center; font-weight:800; }
  header h1 { font-size:17px; margin:0; font-weight:700; letter-spacing:.2px; }
  .status { margin-left:auto; font-size:12px; color:#9a9aa5; display:flex; align-items:center; gap:6px; }
  .dot { width:9px; height:9px; border-radius:50%; background:#e5484d; }
  .dot.on { background:#46a758; }
  main { flex:1; display:flex; flex-direction:column; padding:8px 16px 18px; gap:14px; max-width:430px; width:100%; margin:0 auto; }
  .now { background:#1b1b21; border:1px solid #2a2a33; border-radius:14px; padding:12px 14px; min-height:64px; }
  .now .label { font-size:11px; text-transform:uppercase; letter-spacing:.12em; color:#8b8b96; }
  .now .title { font-size:16px; font-weight:650; margin-top:3px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .now .sub { font-size:12px; color:#9a9aa5; margin-top:2px; }
  .dpad { display:grid; grid-template-columns:1fr 1fr 1fr; grid-template-rows:64px 64px 64px; gap:8px; }
  button { border:1px solid #33333f; background:#22222b; color:#f2f2f5; border-radius:14px; font-size:15px; font-weight:600; padding:12px; cursor:pointer; touch-action:manipulation; user-select:none; display:flex; align-items:center; justify-content:center; gap:7px; }
  button:active, button.pressed { background:#e95420; border-color:#e95420; transform:scale(.97); }
  button svg { width:22px; height:22px; flex:none; }
  .dpad button svg { width:26px; height:26px; }
  .icon-slot { display:inline-flex; }
  .icon-slot[hidden] { display:none; }
  .dpad .up { grid-column:2; } .dpad .left { grid-column:1; grid-row:2; } .dpad .select { grid-column:2; grid-row:2; background:#e95420; border-color:#e95420; font-size:16px; }
  .dpad .right { grid-column:3; grid-row:2; } .dpad .down { grid-column:2; grid-row:3; }
  .row { display:grid; grid-template-columns:1fr 1fr; gap:8px; }
  .row3 { display:grid; grid-template-columns:1fr 1fr 1fr; gap:8px; }
  .row5 { display:grid; grid-template-columns:repeat(5,1fr); gap:8px; }
  .row5 button { padding:12px 4px; font-size:13px; }
  .modes button.active { background:#f5f2eb; color:#141414; border-color:#f5f2eb; }
  #trackpad { display:none; height:240px; border:1px dashed #3a3a48; border-radius:14px; background:#16161c; align-items:center; justify-content:center; color:#8b8b96; font-size:14px; touch-action:none; text-align:center; padding:16px; }
  #trackpad.on { display:flex; }
  #trackpad.holding { border-style:solid; border-color:#e95420; background:#241a14; color:#f2c9b8; }
  #tpBtn:disabled { opacity:.35; }
  #kb { display:none; gap:8px; }
  #kb.on { display:flex; }
  #kb input { flex:1; background:#1b1b21; border:1px solid #33333f; color:#fff; border-radius:12px; padding:12px; font-size:16px; }
  #pairing { display:none; flex-direction:column; gap:12px; background:#1b1b21; border:1px solid #2a2a33; border-radius:14px; padding:16px; }
  #pairing.on { display:flex; }
  #pairing input { background:#101014; border:1px solid #33333f; color:#fff; border-radius:12px; padding:14px; font-size:22px; letter-spacing:.3em; text-align:center; }
  #pairing .err { color:#ff8589; font-size:13px; min-height:16px; }
  .hint { font-size:12px; color:#8b8b96; text-align:center; }
</style>
</head>
<body>
<header>
  <div class="palm">N</div>
  <h1>Nassau Remote</h1>
  <div class="status"><span class="dot" id="dot"></span><span id="statusText">Not paired</span></div>
</header>
<main>
  <section id="pairing">
    <div><strong>Pair this phone</strong></div>
    <div class="hint" style="text-align:left">Enter the 4-digit code shown on the Nassau connect screen, or scan the QR code there.</div>
    <input id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="4" placeholder="0000">
    <button id="pairBtn">Pair</button>
    <div class="err" id="pairErr"></div>
  </section>

  <section class="now" id="nowBox">
    <div class="label">Now playing</div>
    <div class="title" id="nowTitle">—</div>
    <div class="sub" id="nowSub">Connect to Nassau to see playback state.</div>
  </section>

  <div class="dpad" id="dpad">
    <button class="up" data-cmd="up" aria-label="Up"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="5 15 12 8 19 15"/></svg></button>
    <button class="left" data-cmd="left" aria-label="Left"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 5 8 12 15 19"/></svg></button>
    <button class="select" data-cmd="select">Select</button>
    <button class="right" data-cmd="right" aria-label="Right"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 5 16 12 9 19"/></svg></button>
    <button class="down" data-cmd="down" aria-label="Down"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="5 9 12 16 19 9"/></svg></button>
  </div>

  <div class="row3">
    <button data-cmd="back" aria-label="Back"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5"/><polyline points="12 19 5 12 12 5"/></svg>Back</button>
    <button data-cmd="options" aria-label="Options"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="19" cy="12" r="1.9"/></svg>Options</button>
    <button data-cmd="home" aria-label="Home"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/></svg>Home</button>
  </div>

  <div class="row5">
    <button data-cmd="playpause" id="playBtn" aria-label="Play"><span class="icon-slot" id="playIcon"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg></span><span class="icon-slot" id="pauseIcon" hidden><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg></span></button>
    <button data-cmd="voldown" aria-label="Volume down">Vol −</button>
    <button data-cmd="volup" aria-label="Volume up">Vol +</button>
    <button data-cmd="mute">Mute</button>
    <button data-cmd="fullscreen" aria-label="Fullscreen"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M16 3h3a2 2 0 0 1 2 2v3"/><path d="M8 21H5a2 2 0 0 1-2-2v-3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>Full</button>
  </div>

  <div class="row modes">
    <button id="kbBtn"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M6 14h.01M18 14h.01M9 14h6"/></svg>Keyboard</button>
    <button id="tpBtn">Trackpad</button>
  </div>

  <div id="kb">
    <input id="kbInput" placeholder="Type, then Send">
    <button id="kbSend">Send</button>
    <button id="kbBack" aria-label="Backspace"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 5H9L2 12l7 7h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2z"/><path d="m12 9 6 6M18 9l-6 6"/></svg></button>
  </div>

  <div id="trackpad">Swipe to move the mouse · tap to click · hold for right-click · two fingers to scroll</div>
  <div class="hint">Your phone talks only to Nassau on your home network.</div>
</main>
<script>
(function () {
  var tokenKey = 'nassau-remote-token';
  var token = localStorage.getItem(tokenKey) || '';
  // Stable per-phone identity (kept across token expiry) so
  // re-pairing rotates this phone's token instead of piling up
  // device records. randomUUID needs a secure context, which a
  // LAN http:// page is not — getRandomValues works there.
  var deviceKeyName = 'nassau-remote-device-key';
  var deviceKey = localStorage.getItem(deviceKeyName) || '';
  if (!deviceKey) {
    var bytes = new Uint8Array(16);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(bytes);
    else for (var i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    deviceKey = Array.from(bytes, function (b) { return b.toString(16).padStart(2, '0'); }).join('');
    localStorage.setItem(deviceKeyName, deviceKey);
  }
  var dot = document.getElementById('dot');
  var statusText = document.getElementById('statusText');
  var pairing = document.getElementById('pairing');

  function setStatus(connected, text) {
    dot.className = 'dot' + (connected ? ' on' : '');
    statusText.textContent = text;
    pairing.className = connected ? '' : 'on';
  }

  function deviceName() {
    var ua = navigator.userAgent || '';
    if (/iPhone/i.test(ua)) return 'iPhone';
    if (/iPad/i.test(ua)) return 'iPad';
    if (/Android/i.test(ua)) return 'Android phone';
    return 'Phone';
  }

  function applyState(state) {
    if (!state) return;
    document.getElementById('nowTitle').textContent = state.nowPlaying || 'Nothing playing';
    var bits = [];
    bits.push(state.playing ? 'Playing' : 'Paused');
    bits.push('Volume ' + Math.round((state.volume || 0) * 100) + '%');
    if (state.muted) bits.push('Muted');
    if (state.fullscreen) bits.push('Fullscreen');
    document.getElementById('nowSub').textContent = bits.join(' · ');
    // Swap inline SVG icons, never text glyphs (iOS renders some
    // glyphs as emoji). Playing shows pause bars; paused shows play.
    document.getElementById('playIcon').hidden = !!state.playing;
    document.getElementById('pauseIcon').hidden = !state.playing;
    document.getElementById('playBtn').setAttribute('aria-label', state.playing ? 'Pause' : 'Play');
    // The trackpad moves the system mouse whenever the remote is
    // on (it stays live during games); with the remote off the
    // button is disabled and an open trackpad closes.
    var tpBtn = document.getElementById('tpBtn');
    tpBtn.disabled = !state.trackpad;
    if (!state.trackpad) {
      document.getElementById('trackpad').className = '';
      tpBtn.className = '';
    }
  }

  function api(path, body) {
    return fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
      body: JSON.stringify(body || {})
    }).then(function (r) { return r.json().then(function (j) { return { status: r.status, body: j }; }); });
  }

  function send(cmd) {
    if (!token) { setStatus(false, 'Not paired'); return; }
    api('/api/control', cmd).then(function (res) {
      if (res.status === 401) { token = ''; localStorage.removeItem(tokenKey); setStatus(false, 'Not paired'); return; }
      // 429 = rate-limited burst; the pairing is still valid.
      if (res.status === 429) { setStatus(true, 'Connected'); return; }
      setStatus(true, 'Connected');
      applyState(res.body.state);
    }).catch(function () { setStatus(false, 'Connection lost'); });
  }

  function poll() {
    if (!token) return;
    api('/api/state', {}).then(function (res) {
      if (res.status === 401) { token = ''; localStorage.removeItem(tokenKey); setStatus(false, 'Not paired'); return; }
      setStatus(true, 'Connected');
      applyState(res.body.state);
    }).catch(function () { setStatus(false, 'Connection lost'); });
  }

  function pair(credential) {
    var err = document.getElementById('pairErr');
    err.textContent = '';
    fetch('/api/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign({ name: deviceName(), deviceKey: deviceKey }, credential))
    }).then(function (r) { return r.json(); }).then(function (j) {
      if (j.ok && j.token) {
        token = j.token;
        localStorage.setItem(tokenKey, token);
        setStatus(true, 'Connected');
        poll();
      } else {
        err.textContent = j.error || 'Pairing failed.';
      }
    }).catch(function () { err.textContent = 'Could not reach Nassau.'; });
  }

  document.getElementById('pairBtn').addEventListener('click', function () {
    pair({ code: document.getElementById('code').value.trim() });
  });

  var map = {
    up: { type: 'nav', key: 'up' }, down: { type: 'nav', key: 'down' },
    left: { type: 'nav', key: 'left' }, right: { type: 'nav', key: 'right' },
    select: { type: 'nav', key: 'select' }, back: { type: 'nav', key: 'back' },
    home: { type: 'home' }, options: { type: 'options' }, playpause: { type: 'playpause' },
    volup: { type: 'volume', delta: 0.1 }, voldown: { type: 'volume', delta: -0.1 },
    mute: { type: 'mute' }, fullscreen: { type: 'fullscreen' }
  };
  document.querySelectorAll('[data-cmd]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      btn.classList.add('pressed');
      setTimeout(function () { btn.classList.remove('pressed'); }, 150);
      if (navigator.vibrate) navigator.vibrate(10);
      send(map[btn.getAttribute('data-cmd')]);
    });
  });

  var kb = document.getElementById('kb');
  document.getElementById('kbBtn').addEventListener('click', function () {
    kb.className = kb.className === 'on' ? '' : 'on';
    this.className = kb.className === 'on' ? 'active' : '';
    if (kb.className === 'on') document.getElementById('kbInput').focus();
  });
  document.getElementById('kbSend').addEventListener('click', function () {
    var input = document.getElementById('kbInput');
    if (input.value) send({ type: 'text', text: input.value });
    input.value = '';
  });
  document.getElementById('kbBack').addEventListener('click', function () {
    send({ type: 'key', key: 'backspace' });
  });

  var tp = document.getElementById('trackpad');
  document.getElementById('tpBtn').addEventListener('click', function () {
    tp.className = tp.className === 'on' ? '' : 'on';
    this.className = tp.className === 'on' ? 'active' : '';
    if (tp.className === 'on') send({ type: 'pointer-show' });
  });
  // Trackpad gestures (the trackpad drives the system mouse):
  // one-finger swipe moves, a short tap left-clicks, holding still
  // for 500ms right-clicks, and a two-finger vertical swipe
  // scrolls. pointer-scroll dy follows the wheel-deltaY
  // convention: positive = scroll down (content moves up), so a
  // finger swipe up sends a positive dy.
  var lastX = null, lastY = null, startX = 0, startY = 0, moved = 0;
  var longPressTimer = null, longPressFired = false;
  var twoFinger = false, lastTwoY = null, scrollAccum = 0;
  // Pointer moves/scrolls are accumulated and flushed at most
  // every 33ms: touchmove can fire 60+/s, and the server rate-
  // limits commands per device. Deltas sum, so motion is exact.
  var pendingDx = 0, pendingDy = 0, pendingScroll = 0, moveTimer = null;
  function flushMoves() {
    moveTimer = null;
    if (pendingDx !== 0 || pendingDy !== 0) {
      send({ type: 'pointer-move', dx: Math.round(pendingDx), dy: Math.round(pendingDy) });
      pendingDx = 0; pendingDy = 0;
    }
    if (pendingScroll !== 0) {
      send({ type: 'pointer-scroll', dy: Math.round(pendingScroll) });
      pendingScroll = 0;
    }
  }
  function queueMove(dx, dy) {
    pendingDx += dx; pendingDy += dy;
    if (moveTimer === null) moveTimer = setTimeout(flushMoves, 33);
  }
  function queueScroll(dy) {
    pendingScroll += dy;
    if (moveTimer === null) moveTimer = setTimeout(flushMoves, 33);
  }
  function cancelLongPress() {
    if (longPressTimer !== null) { clearTimeout(longPressTimer); longPressTimer = null; }
  }
  function resetTrackpad() {
    cancelLongPress();
    tp.classList.remove('holding');
    lastX = null; lastY = null; moved = 0;
    longPressFired = false; twoFinger = false; lastTwoY = null; scrollAccum = 0;
    pendingDx = 0; pendingDy = 0; pendingScroll = 0;
    if (moveTimer !== null) { clearTimeout(moveTimer); moveTimer = null; }
  }
  tp.addEventListener('touchstart', function (e) {
    if (e.touches.length === 2) {
      // Two fingers: scroll mode. Stop any pending click/hold so a
      // scroll never also moves the pointer or clicks.
      twoFinger = true;
      cancelLongPress();
      tp.classList.remove('holding');
      lastTwoY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      scrollAccum = 0;
      lastX = null; lastY = null;
      return;
    }
    if (e.touches.length !== 1) return;
    var t = e.touches[0];
    lastX = t.clientX; lastY = t.clientY; startX = t.clientX; startY = t.clientY;
    moved = 0; longPressFired = false;
    cancelLongPress();
    longPressTimer = setTimeout(function () {
      longPressTimer = null;
      if (moved >= 12 || twoFinger) return;
      longPressFired = true;
      tp.classList.add('holding');
      if (navigator.vibrate) navigator.vibrate(25);
      flushMoves();
      send({ type: 'pointer-click', button: 'right' });
    }, 500);
  }, { passive: true });
  tp.addEventListener('touchmove', function (e) {
    if (twoFinger && e.touches.length === 2) {
      var midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      if (lastTwoY !== null) {
        // Finger moves up (midY drops) -> positive dy = scroll down.
        scrollAccum += (lastTwoY - midY) * 2;
        var dy = Math.round(scrollAccum);
        if (dy !== 0) {
          scrollAccum -= dy;
          queueScroll(dy);
        }
      }
      lastTwoY = midY;
      return;
    }
    if (twoFinger || e.touches.length !== 1) return;
    var t = e.touches[0];
    moved = Math.max(moved, Math.hypot(t.clientX - startX, t.clientY - startY));
    if (moved >= 12) cancelLongPress();
    if (lastX !== null) {
      var dx = (t.clientX - lastX) * 2.2, dy2 = (t.clientY - lastY) * 2.2;
      queueMove(dx, dy2);
    }
    lastX = t.clientX; lastY = t.clientY;
  }, { passive: true });
  tp.addEventListener('touchend', function (e) {
    if (twoFinger) {
      // Stay in scroll mode until every finger lifts, so the
      // remaining finger cannot jump the pointer or tap-click.
      if (e.touches.length === 0) resetTrackpad();
      return;
    }
    cancelLongPress();
    tp.classList.remove('holding');
    flushMoves();
    if (!longPressFired && moved < 12) send({ type: 'pointer-click', button: 'left' });
    lastX = null; lastY = null; longPressFired = false;
  });
  tp.addEventListener('touchcancel', resetTrackpad);

  // QR pairing: the QR code links here with #pair=<token>.
  var hash = (location.hash || '').match(/pair=([a-f0-9]+)/i);
  if (hash && !token) pair({ qrToken: hash[1] });
  else if (token) { setStatus(true, 'Connected'); poll(); }
  else setStatus(false, 'Not paired');
  setInterval(poll, 1500);
})();
</script>
</body>
</html>`;
