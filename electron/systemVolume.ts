import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * System (sink) volume for the TV remote, via wpctl (PipeWire) with
 * pactl (PulseAudio) as fallback. Every spawn is execFile with a
 * fixed argv — no shell, numeric arguments only — and every failure
 * resolves to `available: false` so dispatch can fall back to the
 * in-app volume behavior.
 */

export type VolumeTool = 'wpctl' | 'pactl';

export interface SystemVolumeState {
  available: boolean;
  tool: VolumeTool | null;
  /** 0..1, clamped. */
  volume: number;
  muted: boolean;
}

const UNAVAILABLE: SystemVolumeState = {
  available: false,
  tool: null,
  volume: 0,
  muted: false,
};

/** Parse `wpctl get-volume @DEFAULT_AUDIO_SINK@` output, e.g. "Volume: 0.45" or "Volume: 0.45 [MUTED]". */
export function parseWpctlGetVolume(
  output: string
): { volume: number; muted: boolean } | null {
  const match = /Volume:\s*([0-9]*\.?[0-9]+)/.exec(output);
  if (!match) return null;
  const volume = Number.parseFloat(match[1]);
  if (!Number.isFinite(volume)) return null;
  return { volume, muted: /\[MUTED\]/.test(output) };
}

/** Parse `pactl get-sink-volume @DEFAULT_SINK@` output (first channel percent). */
export function parsePactlGetVolume(output: string): number | null {
  const match = /(\d{1,3})%/.exec(output);
  if (!match) return null;
  const percent = Number.parseInt(match[1], 10);
  if (!Number.isFinite(percent)) return null;
  return percent / 100;
}

/** Parse `pactl get-sink-mute @DEFAULT_SINK@` output, e.g. "Mute: yes". */
export function parsePactlGetMute(output: string): boolean | null {
  const match = /Mute:\s*(yes|no)/i.exec(output);
  if (!match) return null;
  return match[1].toLowerCase() === 'yes';
}

/** Target percent (0..100) for a signed 0..1 step from the current volume. */
export function targetPercent(current: number, delta: number): number {
  const target = Math.round((current + delta) * 100);
  return Math.max(0, Math.min(100, target));
}

/** wpctl set-volume argv; `-l 1.0` caps the sink at 100%. */
export function buildWpctlSetArgs(percent: number): string[] {
  const p = Math.max(0, Math.min(100, Math.round(percent)));
  return ['set-volume', '-l', '1.0', '@DEFAULT_AUDIO_SINK@', `${p}%`];
}

export function buildPactlSetArgs(percent: number): string[] {
  const p = Math.max(0, Math.min(100, Math.round(percent)));
  return ['set-sink-volume', '@DEFAULT_SINK@', `${p}%`];
}

/**
 * First executable named `name` on a PATH string, or null. Home
 * directories are skipped (audit B12): helpers Nassau spawns
 * (wpctl/pactl/ydotool/xdotool) must resolve system-first like
 * launch programs do, so a planted ~/.local/bin/wpctl never runs.
 */
export function findOnPath(
  name: string,
  pathValue: string | undefined,
  exists: (candidate: string) => boolean = (p) => {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  },
  homeDir: string = os.homedir()
): string | null {
  if (!pathValue || name.includes('/')) return null;
  for (const dir of pathValue.split(path.delimiter)) {
    // Relative PATH entries ('.', 'bin') resolve against the cwd —
    // never a trusted location for a spawned helper.
    if (!dir || !path.isAbsolute(dir)) continue;
    let resolvedDir = path.resolve(dir);
    try {
      resolvedDir = fs.realpathSync(dir);
    } catch {
      /* nonexistent dir: lexical check still applies */
    }
    if (resolvedDir === homeDir || resolvedDir.startsWith(homeDir + path.sep)) continue;
    const candidate = path.join(resolvedDir, name);
    if (exists(candidate)) return candidate;
  }
  return null;
}

export function findVolumeTool(
  pathValue: string | undefined,
  exists?: (candidate: string) => boolean
): { tool: VolumeTool; binary: string } | null {
  const wpctl = findOnPath('wpctl', pathValue, exists);
  if (wpctl) return { tool: 'wpctl', binary: wpctl };
  const pactl = findOnPath('pactl', pathValue, exists);
  if (pactl) return { tool: 'pactl', binary: pactl };
  return null;
}

let cachedTool: { pathValue: string; found: { tool: VolumeTool; binary: string } | null } | null =
  null;

function volumeTool(): { tool: VolumeTool; binary: string } | null {
  const pathValue = process.env.PATH ?? '';
  if (cachedTool && cachedTool.pathValue === pathValue) return cachedTool.found;
  const found = findVolumeTool(pathValue);
  cachedTool = { pathValue, found };
  return found;
}

function run(binary: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      binary,
      args,
      { timeout: 3000, maxBuffer: 64 * 1024, windowsHide: true },
      (err, stdout) => {
        if (err) reject(err);
        else resolve(stdout);
      }
    );
  });
}

export async function getSystemVolume(): Promise<SystemVolumeState> {
  const found = volumeTool();
  if (!found) return { ...UNAVAILABLE };
  try {
    if (found.tool === 'wpctl') {
      const out = await run(found.binary, ['get-volume', '@DEFAULT_AUDIO_SINK@']);
      const parsed = parseWpctlGetVolume(out);
      if (!parsed) return { ...UNAVAILABLE, tool: 'wpctl' };
      return {
        available: true,
        tool: 'wpctl',
        volume: Math.max(0, Math.min(1, parsed.volume)),
        muted: parsed.muted,
      };
    }
    const [volOut, muteOut] = await Promise.all([
      run(found.binary, ['get-sink-volume', '@DEFAULT_SINK@']),
      run(found.binary, ['get-sink-mute', '@DEFAULT_SINK@']),
    ]);
    const volume = parsePactlGetVolume(volOut);
    const muted = parsePactlGetMute(muteOut);
    if (volume === null || muted === null) return { ...UNAVAILABLE, tool: 'pactl' };
    return {
      available: true,
      tool: 'pactl',
      volume: Math.max(0, Math.min(1, volume)),
      muted,
    };
  } catch {
    return { ...UNAVAILABLE, tool: found.tool };
  }
}

export async function adjustSystemVolume(delta: number): Promise<SystemVolumeState> {
  const found = volumeTool();
  if (!found) return { ...UNAVAILABLE };
  const current = await getSystemVolume();
  if (!current.available) return current;
  const percent = targetPercent(current.volume, delta);
  try {
    await run(
      found.binary,
      found.tool === 'wpctl' ? buildWpctlSetArgs(percent) : buildPactlSetArgs(percent)
    );
  } catch {
    return { ...UNAVAILABLE, tool: found.tool };
  }
  return getSystemVolume();
}

export async function toggleSystemMute(): Promise<SystemVolumeState> {
  const found = volumeTool();
  if (!found) return { ...UNAVAILABLE };
  try {
    await run(
      found.binary,
      found.tool === 'wpctl'
        ? ['set-mute', '@DEFAULT_AUDIO_SINK@', 'toggle']
        : ['set-sink-mute', '@DEFAULT_SINK@', 'toggle']
    );
  } catch {
    return { ...UNAVAILABLE, tool: found.tool };
  }
  return getSystemVolume();
}
