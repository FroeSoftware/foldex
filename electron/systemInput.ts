import { execFile } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as dbus from 'dbus-next';
import {
  getSessionBus,
  sessionBusUniqueName,
  unwrapVariant,
  withTimeout,
} from './dbusSession';
import { findOnPath } from './systemVolume';

/**
 * System pointer/keyboard injection for the TV remote, so the phone
 * trackpad and keyboard drive the real desktop (and whatever player
 * is focused there), not just an in-app overlay.
 *
 * Backend ladder, auto-detected:
 * 1. Wayland: xdg-desktop-portal RemoteDesktop over D-Bus
 *    (CreateSession → SelectDevices → Start, then Notify* calls).
 *    The portal asks the user once; a restore token makes later
 *    sessions silent until revoked.
 * 2. X11: XTest through the pure-JS `x11` package; xdotool spawn as
 *    a sub-fallback when the protocol connection fails.
 * 3. ydotool spawn, when the binary is present.
 * 4. Fallback: unavailable — system input reports why and keeps
 *    retrying. There is no in-app pointer fallback anywhere.
 *
 * All spawns are execFile with fixed argv (numeric args only for
 * pointer/key commands; typed text travels as one argv entry, never
 * through a shell). Injection is reachable only through the paired
 * remote dispatch in main; this module opens no network surface.
 */

export type SystemInputBackend = 'portal' | 'x11' | 'ydotool' | 'fallback';

export interface SystemInputStatus {
  backend: SystemInputBackend;
  available: boolean;
  reason: string;
}

export interface BackendProbes {
  waylandDisplay: string | null;
  display: string | null;
  dbusSessionBus: string | null;
  ydotoolPath: string | null;
  xdotoolPath: string | null;
}

export function probeEnvironment(env: NodeJS.ProcessEnv): BackendProbes {
  return {
    waylandDisplay: env.WAYLAND_DISPLAY || null,
    display: env.DISPLAY || null,
    dbusSessionBus: env.DBUS_SESSION_BUS_ADDRESS || null,
    ydotoolPath: findOnPath('ydotool', env.PATH),
    xdotoolPath: findOnPath('xdotool', env.PATH),
  };
}

/** Ordered backends worth attempting for these probes (fallback last). */
export function backendLadder(probes: BackendProbes): SystemInputBackend[] {
  const ladder: SystemInputBackend[] = [];
  if (probes.waylandDisplay && probes.dbusSessionBus) ladder.push('portal');
  // On a Wayland session DISPLAY is XWayland: XTest there is
  // confined to X11 clients and cannot move the compositor cursor
  // over native Wayland apps, so an "x11 ready" would be a false
  // ready. X11 is a real backend only on an X11 session.
  if (probes.display && !probes.waylandDisplay) ladder.push('x11');
  if (probes.ydotoolPath) ladder.push('ydotool');
  ladder.push('fallback');
  return ladder;
}

/** The first backend the ladder will try, with the reason it leads. */
export function selectBackend(probes: BackendProbes): {
  backend: SystemInputBackend;
  reason: string;
} {
  const ladder = backendLadder(probes);
  const backend = ladder[0];
  switch (backend) {
    case 'portal':
      return { backend, reason: 'Wayland session with a session bus' };
    case 'x11':
      return { backend, reason: 'X11 display available' };
    case 'ydotool':
      return { backend, reason: 'ydotool binary present' };
    default:
      return {
        backend,
        reason: 'no Wayland portal, X11 display, or ydotool available',
      };
  }
}

/* --- Keysym mapping (X11/portal keysym convention) --- */

const NAMED_KEYSYMS: Record<string, number> = {
  left: 0xff51,
  right: 0xff53,
  up: 0xff52,
  down: 0xff54,
  return: 0xff0d,
  enter: 0xff0d,
  escape: 0xff1b,
  esc: 0xff1b,
  space: 0x0020,
  backspace: 0xff08,
  tab: 0xff09,
  delete: 0xffff,
  home: 0xff50,
  end: 0xff57,
  page_up: 0xff55,
  pageup: 0xff55,
  page_down: 0xff56,
  pagedown: 0xff56,
  shift_l: 0xffe1,
};

/** Keysym for one character: ASCII/Latin-1 directly, else 0x01000000+codepoint. */
export function keysymForChar(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0;
  if (ch === '\n' || ch === '\r') return NAMED_KEYSYMS.return;
  if (ch === '\t') return NAMED_KEYSYMS.tab;
  if (cp >= 0x20 && cp <= 0xff) return cp;
  if (cp < 0x20) return cp;
  return 0x01000000 + cp;
}

/** Keysym for a named key ('Left', 'Return', 'f', 'space', …), or null. */
export function keysymForName(name: string): number | null {
  const named = NAMED_KEYSYMS[name.toLowerCase()];
  if (named !== undefined) return named;
  const chars = [...name];
  if (chars.length === 1) return keysymForChar(chars[0]);
  return null;
}

/* --- Pointer delta coalescing --- */

/** Largest delta delivered in one flush; excess carries to the next. */
export const MAX_FLUSH_DELTA = 1000;
/** Hard cap on buffered delta while a backend is still connecting. */
export const MAX_BUFFERED_DELTA = 4000;

export function clampDelta(value: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(-max, Math.min(max, value));
}

/**
 * Accumulates pointer deltas between flushes (~16ms). take() returns
 * at most MAX_FLUSH_DELTA per axis and keeps any remainder buffered,
 * so a fast swipe becomes a short stream of bounded motions.
 */
export class DeltaCoalescer {
  private dx = 0;
  private dy = 0;

  add(dx: number, dy: number): void {
    this.dx = clampDelta(this.dx + (Number.isFinite(dx) ? dx : 0), MAX_BUFFERED_DELTA);
    this.dy = clampDelta(this.dy + (Number.isFinite(dy) ? dy : 0), MAX_BUFFERED_DELTA);
  }

  take(): { dx: number; dy: number } | null {
    if (this.dx === 0 && this.dy === 0) return null;
    const dx = clampDelta(this.dx, MAX_FLUSH_DELTA);
    const dy = clampDelta(this.dy, MAX_FLUSH_DELTA);
    this.dx -= dx;
    this.dy -= dy;
    return { dx, dy };
  }

  get pending(): boolean {
    return this.dx !== 0 || this.dy !== 0;
  }

  clear(): void {
    this.dx = 0;
    this.dy = 0;
  }
}

/* --- Bounded input queue (portal/X11 key injection) --- */

/** Hard cap on queued key/click actions waiting for a backend. */
export const MAX_PENDING_INPUT_ACTIONS = 256;
/** Hard cap on queued text characters across all pending actions. */
export const MAX_PENDING_TEXT_CHARS = 4000;

export type PendingInputAction =
  | { kind: 'text'; text: string }
  | { kind: 'keysym'; keysym: number }
  | { kind: 'click'; button: 'left' | 'right' };

/**
 * Bounded FIFO for serialized key/click injection. Consecutive
 * text coalesces into the tail text action (one drain step types
 * it all); beyond the caps, new input is dropped rather than
 * queued — a flooded remote cannot grow memory or keep typing
 * long after the flood stops.
 */
export class BoundedInputQueue {
  private items: PendingInputAction[] = [];
  private textChars = 0;

  get length(): number {
    return this.items.length;
  }

  get pendingTextChars(): number {
    return this.textChars;
  }

  /** Queue text, coalescing into a tail text action. False if dropped. */
  pushText(text: string): boolean {
    if (!text) return true;
    const room = MAX_PENDING_TEXT_CHARS - this.textChars;
    if (room <= 0) return false;
    const chunk = text.slice(0, room);
    const tail = this.items[this.items.length - 1];
    if (tail?.kind === 'text') {
      tail.text += chunk;
    } else {
      if (this.items.length >= MAX_PENDING_INPUT_ACTIONS) return false;
      this.items.push({ kind: 'text', text: chunk });
    }
    this.textChars += chunk.length;
    return chunk.length === text.length;
  }

  push(action: PendingInputAction): boolean {
    if (action.kind === 'text') return this.pushText(action.text);
    if (this.items.length >= MAX_PENDING_INPUT_ACTIONS) return false;
    this.items.push(action);
    return true;
  }

  shift(): PendingInputAction | undefined {
    const action = this.items.shift();
    if (action?.kind === 'text') this.textChars -= action.text.length;
    return action;
  }

  clear(): void {
    this.items.length = 0;
    this.textChars = 0;
  }
}

/* --- Backend implementations --- */

export interface InputBackend {
  readonly kind: SystemInputBackend;
  /** Extra status detail (e.g. a partial portal device grant). */
  readonly note?: string;
  ensure(): Promise<void>;
  /** Best-effort teardown (portal session close, X11 disconnect). */
  close(): void;
  pointerMove(dx: number, dy: number): void;
  pointerClick(button: 'left' | 'right'): void;
  pointerScroll(dy: number): void;
  keyText(text: string): void;
  keySym(sym: string): void;
  /** Set when the backend dies mid-session; the ladder re-runs. */
  onDead?: () => void;
}

type LogFn = (message: string) => void;

const PORTAL_DEST = 'org.freedesktop.portal.Desktop';
const PORTAL_PATH = '/org/freedesktop/portal/desktop';
const REMOTE_DESKTOP_IFACE = 'org.freedesktop.portal.RemoteDesktop';

// Method signatures follow the RemoteDesktop portal spec v2 exactly:
// relative motion is NotifyPointerMotion (there is no
// NotifyPointerMotionRelative), and NotifyPointerAxis takes
// (session, options, dx, dy) — "finish" is an options key, never a
// trailing argument. Real portals reject anything else.
export const PORTAL_XML = `<node>
  <interface name="org.freedesktop.portal.RemoteDesktop">
    <method name="CreateSession"><arg type="a{sv}" direction="in"/><arg type="o" direction="out"/></method>
    <method name="SelectDevices"><arg type="o" direction="in"/><arg type="a{sv}" direction="in"/><arg type="o" direction="out"/></method>
    <method name="Start"><arg type="o" direction="in"/><arg type="s" direction="in"/><arg type="a{sv}" direction="in"/><arg type="o" direction="out"/></method>
    <method name="NotifyPointerMotion"><arg type="o" direction="in"/><arg type="a{sv}" direction="in"/><arg type="d" direction="in"/><arg type="d" direction="in"/></method>
    <method name="NotifyPointerButton"><arg type="o" direction="in"/><arg type="a{sv}" direction="in"/><arg type="i" direction="in"/><arg type="u" direction="in"/></method>
    <method name="NotifyPointerAxis"><arg type="o" direction="in"/><arg type="a{sv}" direction="in"/><arg type="d" direction="in"/><arg type="d" direction="in"/></method>
    <method name="NotifyKeyboardKeysym"><arg type="o" direction="in"/><arg type="a{sv}" direction="in"/><arg type="i" direction="in"/><arg type="u" direction="in"/></method>
  </interface>
</node>`;

const REQUEST_XML = `<node>
  <interface name="org.freedesktop.portal.Request">
    <signal name="Response"><arg type="u"/><arg type="a{sv}"/></signal>
    <method name="Close"/>
  </interface>
</node>`;

const SESSION_XML = `<node>
  <interface name="org.freedesktop.portal.Session">
    <signal name="Closed"><arg type="a{sv}"/></signal>
    <method name="Close"/>
  </interface>
</node>`;

interface RemoteDesktopInterface {
  CreateSession: (options: Record<string, dbus.Variant>) => Promise<string>;
  SelectDevices: (
    session: string,
    options: Record<string, dbus.Variant>
  ) => Promise<string>;
  Start: (
    session: string,
    parentWindow: string,
    options: Record<string, dbus.Variant>
  ) => Promise<string>;
  NotifyPointerMotion: (
    session: string,
    options: Record<string, dbus.Variant>,
    dx: number,
    dy: number
  ) => Promise<void>;
  NotifyPointerButton: (
    session: string,
    options: Record<string, dbus.Variant>,
    button: number,
    state: number
  ) => Promise<void>;
  NotifyPointerAxis: (
    session: string,
    options: Record<string, dbus.Variant>,
    dx: number,
    dy: number
  ) => Promise<void>;
  NotifyKeyboardKeysym: (
    session: string,
    options: Record<string, dbus.Variant>,
    keysym: number,
    state: number
  ) => Promise<void>;
}

interface PortalResponse {
  response: number;
  results: Record<string, unknown>;
}

/** Portal device-type bits (SelectDevices types / Start devices). */
export const DEVICE_KEYBOARD = 1;
export const DEVICE_POINTER = 2;
export const DEVICE_TOUCHSCREEN = 4;

/**
 * Read the granted-device bitmask from a Start response. A portal
 * that reports nothing is treated as a full keyboard+pointer grant
 * (older implementations); a reported 0 is a real empty grant —
 * the session exists but no Notify* call is authorized.
 */
export function parseGrantedDevices(results: Record<string, unknown>): {
  devices: number;
  reported: boolean;
} {
  const raw = results.devices;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return { devices: raw & 0x7, reported: true };
  }
  return { devices: DEVICE_KEYBOARD | DEVICE_POINTER, reported: false };
}

/** Plain-words device list for logs and the status row. */
export function describeDevices(devices: number): string {
  const parts: string[] = [];
  if (devices & DEVICE_KEYBOARD) parts.push('keyboard');
  if (devices & DEVICE_POINTER) parts.push('pointer');
  if (devices & DEVICE_TOUCHSCREEN) parts.push('touchscreen');
  return parts.length > 0 ? parts.join('+') : 'none';
}

/** Start succeeded but granted no input devices at all. */
export class PortalNoDevicesError extends Error {
  readonly noDevices = true;
  constructor() {
    super('portal granted no input devices');
    this.name = 'PortalNoDevicesError';
  }
}

function requestPath(uniqueName: string, token: string): string {
  const sender = uniqueName.replace(/^:/, '').replace(/\./g, '_');
  return `/org/freedesktop/portal/desktop/request/${sender}/${token}`;
}

function newToken(): string {
  return `nassau_${crypto.randomBytes(8).toString('hex')}`;
}

class PortalBackend implements InputBackend {
  readonly kind = 'portal' as const;
  onDead?: () => void;
  private sessionHandle: string | null = null;
  private iface: RemoteDesktopInterface | null = null;
  private dead = false;
  private grantedDevices = DEVICE_KEYBOARD | DEVICE_POINTER;

  constructor(
    private opts: {
      getRestoreToken: () => string | undefined;
      onRestoreToken: (token: string) => void;
      onClearRestoreToken?: () => void;
      log: LogFn;
      timeoutMs: number;
    }
  ) {}

  get note(): string | undefined {
    if (this.grantedDevices === (DEVICE_KEYBOARD | DEVICE_POINTER)) return undefined;
    return `granted: ${describeDevices(this.grantedDevices)}`;
  }

  private async portalRequest(
    call: (token: string) => Promise<string>,
    label: string
  ): Promise<PortalResponse> {
    const bus = await getSessionBus();
    const uniqueName = await sessionBusUniqueName();
    const token = newToken();
    const path = requestPath(uniqueName, token);
    const reqObj = await bus.getProxyObject(PORTAL_DEST, path, REQUEST_XML);
    const reqIface = reqObj.getInterface('org.freedesktop.portal.Request');
    const responsePromise = new Promise<PortalResponse>((resolve) => {
      reqIface.once('Response', (response: unknown, results: unknown) => {
        resolve({
          response: typeof response === 'number' ? response : 2,
          results: (unwrapVariant(results) ?? {}) as Record<string, unknown>,
        });
      });
    });
    await withTimeout(call(token), this.opts.timeoutMs, label);
    return withTimeout(responsePromise, this.opts.timeoutMs, `${label} response`);
  }

  async ensure(): Promise<void> {
    if (this.sessionHandle && !this.dead) return;
    const bus = await getSessionBus();
    const obj = await bus.getProxyObject(PORTAL_DEST, PORTAL_PATH, PORTAL_XML);
    const iface = obj.getInterface(
      REMOTE_DESKTOP_IFACE
    ) as unknown as RemoteDesktopInterface;
    this.iface = iface;

    // A restore token can resurrect an empty (devices=0) grant; if
    // that happens, drop the token and ask once more with a fresh
    // consent instead of looping on the useless session.
    let useToken = true;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await this.startSession(iface, useToken);
        return;
      } catch (err) {
        if (err instanceof PortalNoDevicesError && useToken) {
          useToken = false;
          continue;
        }
        throw err;
      }
    }
  }

  private async startSession(
    iface: RemoteDesktopInterface,
    useToken: boolean
  ): Promise<void> {
    const bus = await getSessionBus();
    const created = await this.portalRequest(
      (token) =>
        iface.CreateSession({
          handle_token: new dbus.Variant('s', token),
          session_handle_token: new dbus.Variant('s', newToken()),
        }),
      'portal CreateSession'
    );
    if (created.response !== 0) {
      throw new Error(`portal CreateSession declined (response ${created.response})`);
    }
    const sessionHandle = created.results.session_handle;
    if (typeof sessionHandle !== 'string' || !sessionHandle.startsWith('/')) {
      throw new Error('portal CreateSession returned no session handle');
    }
    this.sessionHandle = sessionHandle;

    const selectOptions: Record<string, dbus.Variant> = {
      types: new dbus.Variant('u', 3), // keyboard (1) | pointer (2)
      persist_mode: new dbus.Variant('u', 2), // persist until revoked
    };
    const restoreToken = useToken ? this.opts.getRestoreToken() : undefined;
    if (restoreToken) {
      selectOptions.restore_token = new dbus.Variant('s', restoreToken);
    }
    const selected = await this.portalRequest(
      (token) =>
        iface.SelectDevices(sessionHandle, {
          ...selectOptions,
          handle_token: new dbus.Variant('s', token),
        }),
      'portal SelectDevices'
    );
    if (selected.response !== 0) {
      throw new Error(`portal SelectDevices declined (response ${selected.response})`);
    }

    const started = await this.portalRequest(
      (token) =>
        iface.Start(sessionHandle, '', {
          handle_token: new dbus.Variant('s', token),
        }),
      'portal Start'
    );
    if (started.response !== 0) {
      throw new Error(
        started.response === 1
          ? 'portal RemoteDesktop consent declined by user'
          : `portal Start failed (response ${started.response})`
      );
    }
    const { devices, reported } = parseGrantedDevices(started.results);
    if (devices === 0) {
      // Session started with no input authorized: Notify* calls
      // would be silently ignored. Tear it down; if a restore token
      // produced this grant, forget the token so the retry asks
      // for a fresh consent.
      this.opts.log('portal Start granted no input devices (devices=0)');
      if (restoreToken) this.opts.onClearRestoreToken?.();
      await this.closeSessionHandle(sessionHandle);
      this.sessionHandle = null;
      throw new PortalNoDevicesError();
    }
    this.grantedDevices = devices;
    if (!reported) {
      this.opts.log('portal Start did not report devices; assuming keyboard+pointer');
    }
    const newTokenValue =
      typeof started.results.restore_token === 'string'
        ? started.results.restore_token
        : typeof selected.results.restore_token === 'string'
          ? selected.results.restore_token
          : null;
    if (newTokenValue) this.opts.onRestoreToken(newTokenValue);

    // Watch for the session being closed/revoked so the ladder can
    // re-run instead of silently injecting into a dead session.
    try {
      const sessionObj = await bus.getProxyObject(PORTAL_DEST, sessionHandle, SESSION_XML);
      const sessionIface = sessionObj.getInterface('org.freedesktop.portal.Session');
      sessionIface.once('Closed', () => {
        this.dead = true;
        this.sessionHandle = null;
        this.opts.log('portal RemoteDesktop session closed');
        this.onDead?.();
      });
    } catch {
      /* Closed watch is best-effort */
    }
    this.dead = false;
    this.opts.log(
      `portal RemoteDesktop session ready (devices: ${describeDevices(devices)})`
    );
  }

  private async closeSessionHandle(handle: string): Promise<void> {
    try {
      const bus = await getSessionBus();
      const obj = await bus.getProxyObject(PORTAL_DEST, handle, SESSION_XML);
      const session = obj.getInterface('org.freedesktop.portal.Session') as unknown as {
        Close: () => Promise<void>;
      };
      await session.Close();
    } catch {
      /* best-effort: the portal reaps it when our bus name drops */
    }
  }

  close(): void {
    const handle = this.sessionHandle;
    this.sessionHandle = null;
    this.dead = true;
    this.inputQueue.clear();
    if (!handle) return;
    // Fire-and-forget: the portal frees the session; a failure here
    // only means the compositor reaps it when our bus name drops.
    void (async () => {
      try {
        const bus = await getSessionBus();
        const obj = await bus.getProxyObject(PORTAL_DEST, handle, SESSION_XML);
        const session = obj.getInterface('org.freedesktop.portal.Session') as unknown as {
          Close: () => Promise<void>;
        };
        await session.Close();
        this.opts.log('portal RemoteDesktop session closed (suspend)');
      } catch {
        /* best-effort */
      }
    })();
  }

  private send(
    label: string,
    fn: (iface: RemoteDesktopInterface, session: string) => Promise<void>
  ): void {
    if (!this.iface || !this.sessionHandle || this.dead) return;
    fn(this.iface, this.sessionHandle).catch((err: unknown) => {
      this.markDead(label, err);
    });
  }

  pointerMove(dx: number, dy: number): void {
    if (!(this.grantedDevices & DEVICE_POINTER)) return;
    this.send('NotifyPointerMotion', (iface, s) =>
      iface.NotifyPointerMotion(s, {}, dx, dy)
    );
  }

  pointerClick(button: 'left' | 'right'): void {
    if (!(this.grantedDevices & DEVICE_POINTER)) return;
    // Queued with keys so press/release pairs never interleave.
    this.enqueue({ kind: 'click', button });
  }

  pointerScroll(dy: number): void {
    if (!(this.grantedDevices & DEVICE_POINTER)) return;
    // Portal axis units are scroll steps; remote dy is pixel-scale.
    // "finish" is an options key in the spec, not an argument.
    const steps = clampDelta(dy / 50, 10);
    if (steps === 0) return;
    this.send('NotifyPointerAxis', (iface, s) =>
      iface.NotifyPointerAxis(s, { finish: new dbus.Variant('b', true) }, 0, steps)
    );
  }

  keyText(text: string): void {
    if (!(this.grantedDevices & DEVICE_KEYBOARD)) return;
    // Coalesced into the queue's tail text action and capped:
    // a text flood types at most MAX_PENDING_TEXT_CHARS, then
    // drops, instead of chaining hundreds of press/release
    // pairs per command without bound.
    if (this.inputQueue.pushText(text)) void this.drainInput();
  }

  keySym(sym: string): void {
    if (!(this.grantedDevices & DEVICE_KEYBOARD)) return;
    const value = keysymForName(sym);
    if (value === null) return;
    this.enqueue({ kind: 'keysym', keysym: value });
  }

  private inputQueue = new BoundedInputQueue();
  private draining = false;

  private enqueue(action: PendingInputAction): void {
    if (this.inputQueue.push(action)) void this.drainInput();
  }

  /** Serialize press/release pairs so fast input can't interleave. */
  private async drainInput(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      let action: PendingInputAction | undefined;
      while ((action = this.inputQueue.shift())) {
        if (!this.iface || !this.sessionHandle || this.dead) {
          this.inputQueue.clear();
          break;
        }
        try {
          if (action.kind === 'text') {
            for (const ch of action.text) {
              const keysym = keysymForChar(ch);
              await this.iface.NotifyKeyboardKeysym(this.sessionHandle, {}, keysym, 1);
              await this.iface.NotifyKeyboardKeysym(this.sessionHandle, {}, keysym, 0);
            }
          } else if (action.kind === 'keysym') {
            await this.iface.NotifyKeyboardKeysym(this.sessionHandle, {}, action.keysym, 1);
            await this.iface.NotifyKeyboardKeysym(this.sessionHandle, {}, action.keysym, 0);
          } else {
            const code = action.button === 'left' ? 272 : 273; // BTN_LEFT / BTN_RIGHT
            await this.iface.NotifyPointerButton(this.sessionHandle, {}, code, 1);
            await this.iface.NotifyPointerButton(this.sessionHandle, {}, code, 0);
          }
        } catch (err) {
          this.markDead(
            action.kind === 'click' ? 'NotifyPointerButton' : 'NotifyKeyboardKeysym',
            err
          );
          this.inputQueue.clear();
          break;
        }
      }
    } finally {
      this.draining = false;
    }
  }

  private markDead(label: string, err: unknown): void {
    this.opts.log(
      `portal notify failed (${label}): ${err instanceof Error ? err.message : String(err)}`
    );
    this.dead = true;
    this.sessionHandle = null;
    this.onDead?.();
  }
}

/* --- X11 backend (x11 package, xdotool sub-fallback) --- */

interface X11State {
  X: import('x11').XClient;
  xtest: import('x11').XTestExtension;
  root: number;
  minKeycode: number;
  maxKeycode: number;
  mapping: number[][] | null;
  shiftKeycode: number | null;
  spareKeycode: number | null;
}

class X11Backend implements InputBackend {
  readonly kind = 'x11' as const;
  onDead?: () => void;
  private state: X11State | null = null;
  private motionChain: Promise<void> = Promise.resolve();
  private xdotool: string | null = null;

  constructor(
    private display: string,
    private xdotoolPath: string | null,
    private log: LogFn
  ) {}

  close(): void {
    try {
      this.state?.X.terminate();
    } catch {
      /* connection already gone */
    }
    this.state = null;
    this.xdotool = null;
  }

  async ensure(): Promise<void> {
    if (this.state || this.xdotool) return;
    try {
      this.state = await this.connect();
      this.log('x11 XTest backend ready');
    } catch (err) {
      if (this.xdotoolPath) {
        this.xdotool = this.xdotoolPath;
        this.log(
          `x11 protocol failed (${err instanceof Error ? err.message : String(err)}); using xdotool`
        );
        return;
      }
      throw err;
    }
  }

  private async connect(): Promise<X11State> {
    // Loaded lazily so a missing/broken install degrades to the
    // xdotool/fallback rungs instead of breaking module load.
    const mod = (await import('x11')) as unknown as {
      default?: typeof import('x11');
    } & typeof import('x11');
    const x11 = mod.default ?? mod;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('x11 connect timed out')), 5000);
      x11.createClient({ display: this.display }, (err, display) => {
        clearTimeout(timer);
        if (err) {
          reject(err);
          return;
        }
        const X = display.client;
        X.on('error', (xerr: Error) => {
          this.log(`x11 client error: ${xerr.message}`);
          this.state = null;
          this.onDead?.();
        });
        X.require('xtest', (xerr, xtest) => {
          if (xerr) {
            reject(xerr);
            return;
          }
          resolve({
            X,
            xtest,
            root: display.screen[0].root,
            minKeycode: display.min_keycode,
            maxKeycode: display.max_keycode,
            mapping: null,
            shiftKeycode: null,
            spareKeycode: null,
          });
        });
      });
    });
  }

  private runXdotool(args: string[]): void {
    if (!this.xdotool) return;
    execFile(this.xdotool, args, { timeout: 3000 }, (err) => {
      if (err) this.log(`xdotool failed: ${err.message}`);
    });
  }

  pointerMove(dx: number, dy: number): void {
    if (this.xdotool) {
      this.runXdotool([
        'mousemove_relative',
        '--',
        String(Math.round(dx)),
        String(Math.round(dy)),
      ]);
      return;
    }
    const state = this.state;
    if (!state) return;
    // Serialize Query+Warp so overlapping flushes can't race.
    this.motionChain = this.motionChain.then(
      () =>
        new Promise<void>((resolve) => {
          state.X.QueryPointer(state.root, (err, pos) => {
            if (!err && pos) {
              state.X.WarpPointer(
                0,
                state.root,
                0,
                0,
                0,
                0,
                Math.round(pos.rootX + dx),
                Math.round(pos.rootY + dy)
              );
            }
            resolve();
          });
        })
    );
  }

  pointerClick(button: 'left' | 'right'): void {
    if (this.xdotool) {
      this.runXdotool(['click', button === 'left' ? '1' : '3']);
      return;
    }
    const state = this.state;
    if (!state) return;
    const code = button === 'left' ? 1 : 3;
    // Root None (0) = deliver at the current pointer position, the
    // XTestFakeButtonEvent semantics xdotool uses. Release after a
    // short press duration so press/release carry distinct
    // timestamps like a real click (zero-duration pairs are dropped
    // by some toolkits' click detection).
    state.xtest.FakeInput(state.xtest.ButtonPress, code, 0, 0, 0, 0);
    setTimeout(() => {
      state.xtest.FakeInput(state.xtest.ButtonRelease, code, 0, 0, 0, 0);
    }, 40);
  }

  pointerScroll(dy: number): void {
    const notches = Math.max(1, Math.min(10, Math.round(Math.abs(dy) / 50)));
    if (dy === 0) return;
    const code = dy > 0 ? 5 : 4; // wheel down / up
    if (this.xdotool) {
      this.runXdotool(['click', '--repeat', String(notches), String(code)]);
      return;
    }
    const state = this.state;
    if (!state) return;
    for (let i = 0; i < notches; i += 1) {
      state.xtest.FakeInput(state.xtest.ButtonPress, code, 0, 0, 0, 0);
      state.xtest.FakeInput(state.xtest.ButtonRelease, code, 0, 0, 0, 0);
    }
  }

  private async loadMapping(state: X11State): Promise<number[][]> {
    if (state.mapping) return state.mapping;
    const mapping = await new Promise<number[][]>((resolve, reject) => {
      state.X.GetKeyboardMapping(
        state.minKeycode,
        state.maxKeycode - state.minKeycode + 1,
        (err, rows) => (err ? reject(err) : resolve(rows))
      );
    });
    state.mapping = mapping;
    for (let i = 0; i < mapping.length; i += 1) {
      if (mapping[i].includes(NAMED_KEYSYMS.shift_l)) {
        state.shiftKeycode = state.minKeycode + i;
      }
      if (state.spareKeycode === null && mapping[i].every((k) => k === 0)) {
        state.spareKeycode = state.minKeycode + i;
      }
    }
    return mapping;
  }

  private async pressKeysym(keysym: number): Promise<void> {
    const state = this.state;
    if (!state) return;
    const mapping = await this.loadMapping(state);
    let keycode: number | null = null;
    let needsShift = false;
    for (let i = 0; i < mapping.length && keycode === null; i += 1) {
      const idx = mapping[i].indexOf(keysym);
      if (idx === 0) keycode = state.minKeycode + i;
      else if (idx === 1) {
        keycode = state.minKeycode + i;
        needsShift = true;
      }
    }
    let borrowed = false;
    if (keycode === null) {
      // Not on the layout (e.g. unicode): borrow an unused keycode,
      // map the keysym onto it, press, then restore. Requests on one
      // connection are processed in order, so the restore is safe.
      if (state.spareKeycode === null) return;
      keycode = state.spareKeycode;
      borrowed = true;
      state.X.ChangeKeyboardMapping(keycode, 1, [keysym]);
    }
    const { xtest } = state;
    if (needsShift && state.shiftKeycode !== null) {
      xtest.FakeInput(xtest.KeyPress, state.shiftKeycode, 0, state.root, 0, 0);
    }
    xtest.FakeInput(xtest.KeyPress, keycode, 0, state.root, 0, 0);
    xtest.FakeInput(xtest.KeyRelease, keycode, 0, state.root, 0, 0);
    if (needsShift && state.shiftKeycode !== null) {
      xtest.FakeInput(xtest.KeyRelease, state.shiftKeycode, 0, state.root, 0, 0);
    }
    if (borrowed) state.X.ChangeKeyboardMapping(keycode, 1, [0]);
  }

  private keyChain: Promise<void> = Promise.resolve();
  private pendingKeyOps = 0;
  private pendingTextChars = 0;

  private enqueueKeysym(keysym: number): void {
    // Bounded like the portal queue: beyond the cap, keys drop
    // instead of chaining without limit.
    if (this.pendingKeyOps >= MAX_PENDING_INPUT_ACTIONS) return;
    this.pendingKeyOps += 1;
    // Serialize key operations: pressKeysym awaits the keyboard
    // mapping, so unqueued calls could overtake each other.
    this.keyChain = this.keyChain
      .then(() => this.pressKeysym(keysym))
      .catch((err: unknown) =>
        this.log(`x11 key failed: ${err instanceof Error ? err.message : String(err)}`)
      )
      .finally(() => {
        this.pendingKeyOps -= 1;
      });
  }

  keyText(text: string): void {
    if (this.xdotool) {
      this.runXdotool(['type', '--', text]);
      return;
    }
    // One chained step per text run (chars stay ordered), with
    // the same pending-text cap as the portal queue.
    const room = MAX_PENDING_TEXT_CHARS - this.pendingTextChars;
    if (room <= 0 || this.pendingKeyOps >= MAX_PENDING_INPUT_ACTIONS) return;
    const chunk = text.slice(0, room);
    this.pendingKeyOps += 1;
    this.pendingTextChars += chunk.length;
    this.keyChain = this.keyChain
      .then(async () => {
        for (const ch of chunk) await this.pressKeysym(keysymForChar(ch));
      })
      .catch((err: unknown) =>
        this.log(`x11 key failed: ${err instanceof Error ? err.message : String(err)}`)
      )
      .finally(() => {
        this.pendingKeyOps -= 1;
        this.pendingTextChars -= chunk.length;
      });
  }

  keySym(sym: string): void {
    if (this.xdotool) {
      const name = xdotoolKeyName(sym);
      if (name) this.runXdotool(['key', name]);
      return;
    }
    const value = keysymForName(sym);
    if (value === null) return;
    this.enqueueKeysym(value);
  }
}

function xdotoolKeyName(sym: string): string | null {
  const lower = sym.toLowerCase();
  const map: Record<string, string> = {
    left: 'Left',
    right: 'Right',
    up: 'Up',
    down: 'Down',
    return: 'Return',
    enter: 'Return',
    escape: 'Escape',
    esc: 'Escape',
    space: 'space',
    backspace: 'BackSpace',
    tab: 'Tab',
    delete: 'Delete',
    home: 'Home',
    end: 'End',
    page_up: 'Page_Up',
    pageup: 'Page_Up',
    page_down: 'Page_Down',
    pagedown: 'Page_Down',
  };
  if (map[lower]) return map[lower];
  return [...sym].length === 1 ? sym : null;
}

/* --- ydotool backend --- */

const EVDEV_KEYS: Record<string, number> = {
  escape: 1,
  esc: 1,
  backspace: 14,
  tab: 15,
  return: 28,
  enter: 28,
  space: 57,
  up: 103,
  page_up: 104,
  pageup: 104,
  left: 105,
  right: 106,
  down: 108,
  page_down: 109,
  pagedown: 109,
  home: 102,
  end: 107,
  delete: 111,
  f: 33,
};

class YdotoolBackend implements InputBackend {
  readonly kind = 'ydotool' as const;

  constructor(
    private binary: string,
    private log: LogFn
  ) {}

  async ensure(): Promise<void> {
    // Spawn-based and stateless; a missing ydotoold surfaces on use.
  }

  close(): void {
    // Stateless spawns: nothing to tear down. The suspended flag in
    // createSystemInput stops further spawns.
  }

  private run(args: string[]): void {
    execFile(this.binary, args, { timeout: 3000 }, (err) => {
      if (err) this.log(`ydotool failed: ${err.message}`);
    });
  }

  pointerMove(dx: number, dy: number): void {
    this.run(['mousemove', '-x', String(Math.round(dx)), '-y', String(Math.round(dy))]);
  }

  pointerClick(button: 'left' | 'right'): void {
    this.run(['click', button === 'left' ? '0xC0' : '0xC1']);
  }

  pointerScroll(dy: number): void {
    // ydotool has no wheel command; arrow keys are the closest
    // equivalent for scrolling focused content.
    if (dy === 0) return;
    const code = dy > 0 ? EVDEV_KEYS.down : EVDEV_KEYS.up;
    const notches = Math.max(1, Math.min(10, Math.round(Math.abs(dy) / 50)));
    for (let i = 0; i < notches; i += 1) {
      this.run(['key', `${code}:1`, `${code}:0`]);
    }
  }

  keyText(text: string): void {
    this.run(['type', '--', text]);
  }

  keySym(sym: string): void {
    const code = EVDEV_KEYS[sym.toLowerCase()];
    if (code !== undefined) {
      this.run(['key', `${code}:1`, `${code}:0`]);
      return;
    }
    if ([...sym].length === 1) this.run(['type', '--', sym]);
  }
}

/* --- Ladder driver --- */

export interface SystemInputOptions {
  getRestoreToken?: () => string | undefined;
  onRestoreToken?: (token: string) => void;
  /** Forget the stored restore token (it restored an empty grant). */
  onClearRestoreToken?: () => void;
  log?: LogFn;
  env?: NodeJS.ProcessEnv;
  /** Portal request/response timeout (consent can take a while). */
  portalTimeoutMs?: number;
  /** Test seam: build a backend instead of the real one. */
  backendFactory?: (kind: SystemInputBackend) => InputBackend | null;
  /** Test seam: clock for retry throttles. */
  now?: () => number;
  /** Test seam: first auto-recovery delay after a session death. */
  recoveryBaseMs?: number;
}

export interface SystemInput {
  status: () => SystemInputStatus;
  ensureSession: () => Promise<void>;
  /**
   * Tear the session down so no system input can flow (TV mode
   * exited). ensureSession() brings it back. While suspended,
   * status().available is false and commands are dropped.
   */
  suspend: () => void;
  pointerMove: (dx: number, dy: number) => void;
  pointerClick: (button: 'left' | 'right') => void;
  pointerScroll: (dy: number) => void;
  keyText: (text: string) => void;
  keyBackspace: () => void;
  keySym: (sym: string) => void;
}

const FLUSH_INTERVAL_MS = 16;
const MAX_QUEUED_ACTIONS = 32;

export function createSystemInput(opts: SystemInputOptions = {}): SystemInput {
  const env = opts.env ?? process.env;
  const log: LogFn = opts.log ?? (() => {});
  const now = opts.now ?? (() => Date.now());
  const recoveryBaseMs = opts.recoveryBaseMs ?? 3000;
  const probes = probeEnvironment(env);
  const coalescer = new DeltaCoalescer();

  let active: InputBackend | null = null;
  let suspended = false;
  let activeReason = '';
  let failureReason = '';
  let nextRetryAt = 0;
  let consecutiveDeaths = 0;
  let ensurePromise: Promise<void> | null = null;
  let recoveryTimer: NodeJS.Timeout | null = null;
  let flushTimer: NodeJS.Timeout | null = null;
  // Actions waiting for a backend. Text entries coalesce into a
  // tail text entry (capped), so typing while the portal consent
  // is up queues one bounded string, not one closure per command.
  const queuedActions: { text?: string; run: (backend: InputBackend) => void }[] = [];
  let queuedTextChars = 0;

  function buildBackend(kind: SystemInputBackend): InputBackend | null {
    if (opts.backendFactory) return opts.backendFactory(kind);
    switch (kind) {
      case 'portal':
        return new PortalBackend({
          getRestoreToken: opts.getRestoreToken ?? (() => undefined),
          onRestoreToken: opts.onRestoreToken ?? (() => {}),
          onClearRestoreToken: opts.onClearRestoreToken,
          log,
          timeoutMs: opts.portalTimeoutMs ?? 120_000,
        });
      case 'x11':
        return probes.display
          ? new X11Backend(probes.display, probes.xdotoolPath, log)
          : null;
      case 'ydotool':
        return probes.ydotoolPath ? new YdotoolBackend(probes.ydotoolPath, log) : null;
      default:
        return null;
    }
  }

  async function runLadder(): Promise<void> {
    const failures: string[] = [];
    for (const kind of backendLadder(probes)) {
      if (kind === 'fallback') break;
      const backend = buildBackend(kind);
      if (!backend) continue;
      try {
        await backend.ensure();
        if (suspended) {
          // Suspended while the ladder was running (TV mode exited
          // mid-consent): don't go live.
          try {
            backend.close();
          } catch {
            /* best-effort */
          }
          return;
        }
        backend.onDead = () => {
          if (active === backend) {
            active = null;
            ensurePromise = null;
            failureReason = `${kind} session ended`;
            consecutiveDeaths += 1;
            scheduleRecovery();
          }
        };
        active = backend;
        activeReason = backend.note
          ? `${kind} backend ready (${backend.note})`
          : `${kind} backend ready`;
        failureReason = '';
        nextRetryAt = 0;
        consecutiveDeaths = 0;
        log(activeReason);
        flushPointer();
        const actions = queuedActions.splice(0, queuedActions.length);
        queuedTextChars = 0;
        for (const action of actions) action.run(backend);
        return;
      } catch (err) {
        const reason = `${kind}: ${err instanceof Error ? err.message : String(err)}`;
        failures.push(reason);
        log(`system input ${reason}`);
      }
    }
    active = null;
    if (failures.some((f) => f.includes('granted no input devices'))) {
      failureReason =
        'the system granted no input devices — approve keyboard and mouse in the permission dialog';
    } else {
      failureReason =
        failures.length > 0
          ? failures.join('; ')
          : selectBackend(probes).reason;
    }
    // A failed ladder (declined consent, empty grant, missing
    // service) must not re-prompt on every trackpad swipe.
    nextRetryAt = now() + 30_000;
    coalescer.clear();
    queuedActions.length = 0;
    queuedTextChars = 0;
  }

  /**
   * A backend that was live and died gets a prompt retry (3s, then
   * doubling to a 30s cap) instead of waiting for a TV re-entry.
   * Declined consents never reach here — they fail the ladder and
   * take the 30s throttle above.
   */
  function scheduleRecovery(): void {
    if (suspended || recoveryTimer) return;
    const delay = Math.min(
      recoveryBaseMs * 2 ** Math.max(0, consecutiveDeaths - 1),
      30_000
    );
    nextRetryAt = now() + delay;
    log(`system input session lost; retrying in ${Math.round(delay / 1000)}s`);
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null;
      if (!suspended && !active) void ensureSession();
    }, delay);
    recoveryTimer.unref?.();
  }

  function suspend(): void {
    suspended = true;
    if (recoveryTimer) {
      clearTimeout(recoveryTimer);
      recoveryTimer = null;
    }
    if (active) {
      try {
        active.close();
      } catch {
        /* teardown is best-effort */
      }
      active = null;
    }
    ensurePromise = null;
    nextRetryAt = 0;
    consecutiveDeaths = 0;
    coalescer.clear();
    queuedActions.length = 0;
    queuedTextChars = 0;
    log('system input suspended');
  }

  function ensureSession(): Promise<void> {
    suspended = false;
    if (active) return Promise.resolve();
    if (now() < nextRetryAt) return Promise.resolve();
    if (!ensurePromise) {
      ensurePromise = runLadder().finally(() => {
        if (!active) ensurePromise = null;
      });
    }
    return ensurePromise;
  }

  function flushPointer(): void {
    // No backend yet: deltas stay buffered until the ladder settles.
    if (!active) return;
    const delta = coalescer.take();
    if (!delta) return;
    active.pointerMove(delta.dx, delta.dy);
    if (coalescer.pending) scheduleFlush();
  }

  function scheduleFlush(): void {
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flushPointer();
    }, FLUSH_INTERVAL_MS);
    flushTimer.unref?.();
  }

  function dispatch(action: (backend: InputBackend) => void): void {
    if (suspended) return;
    if (active) {
      action(active);
      return;
    }
    if (queuedActions.length < MAX_QUEUED_ACTIONS) queuedActions.push({ run: action });
    void ensureSession();
  }

  function dispatchText(text: string): void {
    if (suspended || !text) return;
    if (active) {
      active.keyText(text);
      return;
    }
    const room = MAX_PENDING_TEXT_CHARS - queuedTextChars;
    if (room > 0) {
      const chunk = text.slice(0, room);
      const tail = queuedActions[queuedActions.length - 1];
      if (tail?.text !== undefined) {
        tail.text += chunk;
        const merged = tail.text;
        tail.run = (backend) => backend.keyText(merged);
        queuedTextChars += chunk.length;
      } else if (queuedActions.length < MAX_QUEUED_ACTIONS) {
        queuedActions.push({ text: chunk, run: (backend) => backend.keyText(chunk) });
        queuedTextChars += chunk.length;
      }
    }
    void ensureSession();
  }

  return {
    status(): SystemInputStatus {
      if (suspended) {
        const candidate = selectBackend(probes);
        return {
          backend: candidate.backend,
          available: false,
          reason: 'system input off (TV mode inactive)',
        };
      }
      if (active) {
        return { backend: active.kind, available: true, reason: activeReason };
      }
      const candidate = selectBackend(probes);
      if (ensurePromise || recoveryTimer) {
        return {
          backend: candidate.backend,
          available: false,
          reason: `${candidate.backend} session reconnecting`,
        };
      }
      if (failureReason) {
        return { backend: 'fallback', available: false, reason: failureReason };
      }
      return {
        backend: candidate.backend,
        available: false,
        reason: `${candidate.reason}; session not started yet`,
      };
    },
    ensureSession,
    suspend,
    pointerMove(dx: number, dy: number): void {
      if (suspended) return;
      coalescer.add(dx, dy);
      if (active) scheduleFlush();
      else void ensureSession();
    },
    pointerClick(button: 'left' | 'right'): void {
      flushPointer();
      dispatch((backend) => backend.pointerClick(button));
    },
    pointerScroll(dy: number): void {
      dispatch((backend) => backend.pointerScroll(dy));
    },
    keyText(text: string): void {
      dispatchText(text);
    },
    keyBackspace(): void {
      dispatch((backend) => backend.keySym('BackSpace'));
    },
    keySym(sym: string): void {
      dispatch((backend) => backend.keySym(sym));
    },
  };
}
