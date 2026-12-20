import * as dbus from 'dbus-next';

/**
 * Shared session-bus access for the TV-mode system backends
 * (xdg-desktop-portal RemoteDesktop and MPRIS). One lazily-created
 * connection is reused; every failure surfaces as a rejected promise
 * or a null the caller handles — nothing here throws into dispatch.
 *
 * dbus-next is pure JavaScript. Its only native helper (usocket) is
 * needed solely for abstract-namespace sockets; systemd user buses
 * use unix:path=, which dbus-next serves through net.createConnection.
 * For abstract addresses we rewrite to the equivalent socket= form
 * with a leading NUL, which Node's net layer also accepts, so the
 * packaged app needs no native rebuild.
 */

export function normalizeBusAddress(address: string): string {
  return address
    .split(';')
    .map((part) => {
      const match = /^unix:abstract=([^,;]+)(.*)$/.exec(part.trim());
      if (!match) return part;
      const rest = match[2].replace(/^,guid=[^,;]+/, '');
      return `unix:socket=\u0000${match[1]}${rest}`;
    })
    .join(';');
}

let busPromise: Promise<dbus.MessageBus> | null = null;

async function connect(): Promise<dbus.MessageBus> {
  const rawAddress = process.env.DBUS_SESSION_BUS_ADDRESS;
  if (!rawAddress) {
    throw new Error('DBUS_SESSION_BUS_ADDRESS is not set');
  }
  const bus = dbus.sessionBus({ busAddress: normalizeBusAddress(rawAddress) });
  // A dead bus must never crash the main process; pending calls
  // reject on their own and callers treat that as "unavailable".
  bus.on('error', () => {
    busPromise = null;
  });
  await withTimeout(
    new Promise<void>((resolve, reject) => {
      bus.on('connect', () => resolve());
      bus.on('error', (err: unknown) =>
        reject(err instanceof Error ? err : new Error(String(err)))
      );
    }),
    5000,
    'session bus connect'
  );
  return bus;
}

/** The shared session bus, connected on first use. */
export function getSessionBus(): Promise<dbus.MessageBus> {
  if (!busPromise) {
    busPromise = connect().catch((err: unknown) => {
      busPromise = null;
      throw err;
    });
  }
  return busPromise;
}

/** The connection's unique name (e.g. ":1.42"), needed for portal request paths. */
export async function sessionBusUniqueName(): Promise<string> {
  const bus = await getSessionBus();
  const name = (bus as unknown as { name?: unknown }).name;
  if (typeof name === 'string' && name.startsWith(':')) return name;
  // Hello normally completes before 'connect'; ListNames forces the
  // round-trip if the name is somehow still missing.
  const obj = await bus.getProxyObject(
    'org.freedesktop.DBus',
    '/org/freedesktop/DBus',
    DBUS_XML
  );
  const iface = obj.getInterface('org.freedesktop.DBus') as unknown as {
    ListNames: () => Promise<string[]>;
  };
  await iface.ListNames();
  const retry = (bus as unknown as { name?: unknown }).name;
  if (typeof retry === 'string' && retry.startsWith(':')) return retry;
  throw new Error('session bus unique name unavailable');
}

/** ListNames on the session bus; rejects when the bus is unreachable. */
export async function listBusNames(): Promise<string[]> {
  const bus = await getSessionBus();
  const obj = await bus.getProxyObject(
    'org.freedesktop.DBus',
    '/org/freedesktop/DBus',
    DBUS_XML
  );
  const iface = obj.getInterface('org.freedesktop.DBus') as unknown as {
    ListNames: () => Promise<string[]>;
  };
  return withTimeout(iface.ListNames(), 3000, 'ListNames');
}

export const DBUS_XML = `<node>
  <interface name="org.freedesktop.DBus">
    <method name="ListNames"><arg type="as" direction="out"/></method>
  </interface>
</node>`;

export const PROPERTIES_XML = `<node>
  <interface name="org.freedesktop.DBus.Properties">
    <method name="Get"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="out"/></method>
    <method name="GetAll"><arg type="s" direction="in"/><arg type="a{sv}" direction="out"/></method>
    <method name="Set"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="in"/></method>
  </interface>
</node>`;

export interface PropertiesInterface {
  Get: (iface: string, prop: string) => Promise<dbus.Variant>;
  GetAll: (iface: string) => Promise<Record<string, dbus.Variant>>;
  Set: (iface: string, prop: string, value: dbus.Variant) => Promise<void>;
}

export async function propertiesInterface(
  busName: string,
  objectPath: string
): Promise<PropertiesInterface> {
  const bus = await getSessionBus();
  const obj = await bus.getProxyObject(busName, objectPath, PROPERTIES_XML);
  return obj.getInterface(
    'org.freedesktop.DBus.Properties'
  ) as unknown as PropertiesInterface;
}

/** Unwrap dbus-next Variants (and dicts/arrays containing them) to plain JS. */
export function unwrapVariant(value: unknown): unknown {
  if (value instanceof dbus.Variant) return unwrapVariant(value.value);
  if (Array.isArray(value)) return value.map(unwrapVariant);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = unwrapVariant(v);
    }
    return out;
  }
  return value;
}

export function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${ms}ms`)),
      ms
    );
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    );
  });
}
