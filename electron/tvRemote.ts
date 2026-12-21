import * as crypto from 'node:crypto';
import * as http from 'node:http';
import * as os from 'node:os';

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
 * - Device tokens are stored only as SHA-256 hashes in state.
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
    deviceName: string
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
    const device: RemoteDeviceRecord = {
      id: `dev-${crypto.randomBytes(6).toString('hex')}`,
      name: (deviceName || 'Phone').slice(0, 60),
      tokenHash: hashToken(token),
      createdAt: this.now(),
      lastSeenAt: this.now(),
    };
    this.devices.push(device);
    // One popup opening pairs one device. Consume the credentials;
    // reopening the popup or pressing New code creates the next pair.
    this.pending = null;
    this.pairingConsumed = true;
    this.failedAttempts = 0;
    return { ok: true, token, deviceId: device.id };
  }

  /** Resolve a bearer token to its device, or null. Updates lastSeen. */
  authenticate(token: string | null | undefined): RemoteDeviceRecord | null {
    if (!token || typeof token !== 'string' || token.length > 256) return null;
    const hash = hashToken(token);
    const device = this.devices.find((d) => timingSafeEqualStr(d.tokenHash, hash));
    if (!device) return null;
    device.lastSeenAt = this.now();
    return device;
  }

  revoke(deviceId: string): boolean {
    const before = this.devices.length;
    this.devices = this.devices.filter((d) => d.id !== deviceId);
    return this.devices.length !== before;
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
  readonly pairing = new PairingManager();
  private server: http.Server | null = null;
  port = 0;

  constructor(private hooks: RemoteServerHooks) {}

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
      const body = await this.readBody(req);
      if (!body) return this.json(res, 400, { ok: false, error: 'Bad request.' });
      const result = this.pairing.pair(
        address,
        {
          code: typeof body.code === 'string' ? body.code : undefined,
          qrToken: typeof body.qrToken === 'string' ? body.qrToken : undefined,
        },
        typeof body.name === 'string' ? body.name : 'Phone'
      );
      if (!result.ok) {
        if (result.errorCode !== 'not-open') this.hooks.onPairingChanged?.();
        const status =
          result.errorCode === 'not-open' || result.errorCode === 'locked'
            ? 403
            : result.errorCode === 'rate-limited'
              ? 429
              : 401;
        return this.json(res, status, result);
      }
      this.hooks.onDevicesChanged();
      return this.json(res, 200, { ok: true, token: result.token, deviceId: result.deviceId });
    }

    // Everything below requires a paired device token.
    const device = this.pairing.authenticate(this.bearer(req));
    if (!device) return this.json(res, 401, { ok: false, error: 'Not paired.' });

    if (req.method === 'POST' && url.pathname === '/api/control') {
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
      body: JSON.stringify(Object.assign({ name: deviceName() }, credential))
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
  function cancelLongPress() {
    if (longPressTimer !== null) { clearTimeout(longPressTimer); longPressTimer = null; }
  }
  function resetTrackpad() {
    cancelLongPress();
    tp.classList.remove('holding');
    lastX = null; lastY = null; moved = 0;
    longPressFired = false; twoFinger = false; lastTwoY = null; scrollAccum = 0;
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
          send({ type: 'pointer-scroll', dy: dy });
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
      send({ type: 'pointer-move', dx: Math.round(dx), dy: Math.round(dy2) });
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
