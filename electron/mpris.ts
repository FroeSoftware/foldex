import * as dbus from 'dbus-next';
import * as path from 'node:path';
import {
  getSessionBus,
  listBusNames,
  propertiesInterface,
  unwrapVariant,
  withTimeout,
} from './dbusSession';

/**
 * MPRIS control of external media players (VLC, mpv, browsers, …)
 * for the TV remote: when a movie/music item was launched into the
 * system default player, remote play/pause and fullscreen should
 * drive that player, not Nassau. Every client call resolves to
 * null/false on failure — nothing throws into dispatch.
 */

export interface MprisPlayerInfo {
  busName: string;
  playbackStatus: 'Playing' | 'Paused' | 'Stopped' | string;
  url?: string;
  title?: string;
  artist?: string;
  canPlay: boolean;
  canPause: boolean;
  canSetFullscreen: boolean;
  fullscreen: boolean;
  /** Root CanQuit: the player accepts org.mpris.MediaPlayer2.Quit. */
  canQuit: boolean;
  /** Player Identity property (e.g. "VLC media player"), when reported. */
  identity?: string;
}

export interface LastExternalLaunch {
  path: string;
  at: number;
}

const MPRIS_PREFIX = 'org.mpris.MediaPlayer2.';
const MPRIS_PATH = '/org/mpris/MediaPlayer2';
const PLAYER_IFACE = 'org.mpris.MediaPlayer2.Player';
const ROOT_IFACE = 'org.mpris.MediaPlayer2';

const MPRIS_XML = `<node>
  <interface name="org.mpris.MediaPlayer2.Player">
    <method name="PlayPause"/>
  </interface>
  <interface name="org.mpris.MediaPlayer2">
    <method name="Quit"/>
  </interface>
</node>`;

/** Decode a file:// URL to a filesystem path, or null when not a local file URL. */
export function fileUrlToPath(url: string): string | null {
  if (!url.startsWith('file://')) return null;
  try {
    const parsed = new URL(url);
    if (parsed.hostname && parsed.hostname !== 'localhost') return null;
    return decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
}

function matchesLaunch(player: MprisPlayerInfo, launch: LastExternalLaunch): boolean {
  if (!player.url) return false;
  const decoded = fileUrlToPath(player.url);
  if (decoded !== null) return decoded === launch.path;
  // Some players report the URL still percent-encoded in ways
  // decodeURIComponent round-trips differently (e.g. '+' or partial
  // encoding). Compare the URL's pathname exactly (audit B15): a
  // suffix match let /mnt/backup/home/u/movie.mp4 impersonate
  // /home/u/movie.mp4 and Quit the wrong player.
  try {
    const parsed = new URL(player.url);
    if (parsed.protocol !== 'file:') return false;
    return parsed.pathname === encodeURI(launch.path);
  } catch {
    return false;
  }
}

function statusRank(status: string): number {
  if (status === 'Playing') return 0;
  if (status === 'Paused') return 1;
  return 2;
}

/**
 * Pick the external player the remote should drive. Tightened
 * (user's pick, 2026-12-20: "only Nassau-launched players count"):
 * ONLY a player whose current file is the one Nassau last launched
 * externally qualifies — Playing or Paused (a Paused match can be
 * resumed from the remote). Any other player (background Spotify, a
 * browser tab) is never a routing target and never defeats the
 * game handoff; it stays controllable by trackpad/system keys
 * while system input is live, just not by the playback buttons.
 * A Stopped match is not a target: nothing to resume.
 */
export function selectMprisTarget(
  players: MprisPlayerInfo[],
  lastLaunch?: LastExternalLaunch | null
): MprisPlayerInfo | null {
  if (!lastLaunch) return null;
  const matches = players
    .filter(
      (p) =>
        matchesLaunch(p, lastLaunch) &&
        (p.playbackStatus === 'Playing' || p.playbackStatus === 'Paused')
    )
    .sort((a, b) => statusRank(a.playbackStatus) - statusRank(b.playbackStatus));
  return matches[0] ?? null;
}

function strProp(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

async function readPlayer(busName: string): Promise<MprisPlayerInfo | null> {
  try {
    const props = await propertiesInterface(busName, MPRIS_PATH);
    const [playerRaw, rootRaw] = await Promise.all([
      withTimeout(props.GetAll(PLAYER_IFACE), 1500, 'MPRIS player GetAll'),
      withTimeout(props.GetAll(ROOT_IFACE), 1500, 'MPRIS root GetAll').catch(
        () => ({}) as Record<string, dbus.Variant>
      ),
    ]);
    const player = unwrapVariant(playerRaw) as Record<string, unknown>;
    const root = unwrapVariant(rootRaw) as Record<string, unknown>;
    const metadata = (
      player.Metadata && typeof player.Metadata === 'object'
        ? (player.Metadata as Record<string, unknown>)
        : {}
    ) as Record<string, unknown>;
    const artists = metadata['xesam:artist'];
    return {
      busName,
      playbackStatus: strProp(player.PlaybackStatus) ?? 'Stopped',
      url: strProp(metadata['xesam:url']),
      title: strProp(metadata['xesam:title']),
      artist: Array.isArray(artists)
        ? artists.filter((a): a is string => typeof a === 'string').join(', ') || undefined
        : strProp(artists),
      canPlay: player.CanPlay === true,
      canPause: player.CanPause === true,
      canSetFullscreen: root.CanSetFullscreen === true,
      fullscreen: root.Fullscreen === true,
      canQuit: root.CanQuit === true,
      identity: strProp(root.Identity),
    };
  } catch {
    return null;
  }
}

export async function listMprisPlayers(): Promise<MprisPlayerInfo[]> {
  let names: string[];
  try {
    names = await listBusNames();
  } catch {
    return [];
  }
  const playerNames = names.filter((n) => n.startsWith(MPRIS_PREFIX));
  const players = await Promise.all(playerNames.map(readPlayer));
  return players.filter((p): p is MprisPlayerInfo => p !== null);
}

export async function getMprisTarget(
  lastLaunch?: LastExternalLaunch | null
): Promise<MprisPlayerInfo | null> {
  return selectMprisTarget(await listMprisPlayers(), lastLaunch);
}

export async function mprisPlayPause(busName: string): Promise<boolean> {
  try {
    const bus = await getSessionBus();
    const obj = await bus.getProxyObject(busName, MPRIS_PATH, MPRIS_XML);
    const iface = obj.getInterface(PLAYER_IFACE) as unknown as {
      PlayPause: () => Promise<void>;
    };
    await withTimeout(iface.PlayPause(), 2000, 'MPRIS PlayPause');
    return true;
  } catch {
    return false;
  }
}

/** Ask the player to quit (remote Back/Home close the media window). */
export async function mprisQuit(busName: string): Promise<boolean> {
  try {
    const bus = await getSessionBus();
    const obj = await bus.getProxyObject(busName, MPRIS_PATH, MPRIS_XML);
    const iface = obj.getInterface(ROOT_IFACE) as unknown as {
      Quit: () => Promise<void>;
    };
    await withTimeout(iface.Quit(), 2000, 'MPRIS Quit');
    return true;
  } catch {
    return false;
  }
}

export async function mprisSetFullscreen(
  busName: string,
  value: boolean
): Promise<boolean> {
  try {
    const props = await propertiesInterface(busName, MPRIS_PATH);
    await withTimeout(
      props.Set(ROOT_IFACE, 'Fullscreen', new dbus.Variant('b', value)),
      2000,
      'MPRIS Set Fullscreen'
    );
    return true;
  } catch {
    return false;
  }
}

/** Bus reachability + selected target, for the TV system status IPC. */
export async function getMprisStatus(
  lastLaunch?: LastExternalLaunch | null
): Promise<{ available: boolean; player: string | null }> {
  let names: string[];
  try {
    names = await listBusNames();
  } catch {
    return { available: false, player: null };
  }
  const playerNames = names.filter((n) => n.startsWith(MPRIS_PREFIX));
  const players = (await Promise.all(playerNames.map(readPlayer))).filter(
    (p): p is MprisPlayerInfo => p !== null
  );
  const target = selectMprisTarget(players, lastLaunch);
  return {
    available: true,
    player: target ? (target.identity ?? target.busName.slice(MPRIS_PREFIX.length)) : null,
  };
}

/** Display title for the remote readout: title, else the file name. */
export function mprisDisplayTitle(player: MprisPlayerInfo): string | null {
  if (player.title) {
    return player.artist ? `${player.title} — ${player.artist}` : player.title;
  }
  if (player.url) {
    const decoded = fileUrlToPath(player.url);
    if (decoded) return path.basename(decoded);
    return player.url;
  }
  return null;
}
