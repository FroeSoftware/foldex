import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * Process bookkeeping for games Nassau launched, so the phone
 * remote's Back button can close exactly the game Nassau started —
 * never anything else. A tracked process is only signaled after
 * re-validating its start time and program against /proc, so a
 * recycled pid is never killed by mistake.
 */

export interface ProcEntry {
  pid: number;
  pgrp: number;
  /** /proc/<pid>/stat field 22 (start time in clock ticks). */
  startTime: string;
  cmdline: string;
  environ: string;
}

/**
 * Parse pgrp + start time from /proc/<pid>/stat content. The comm
 * field (in parentheses) may contain spaces and parens, so fields
 * are read after the last ')': state, ppid, pgrp, … starttime is
 * field 22 overall, i.e. index 19 after the comm.
 */
export function parseProcStat(
  stat: string
): { pgrp: number; startTime: string } | null {
  const close = stat.lastIndexOf(')');
  if (close < 0) return null;
  const fields = stat.slice(close + 1).trim().split(/\s+/);
  const pgrp = Number(fields[2]);
  const startTime = fields[19];
  if (!Number.isInteger(pgrp) || !startTime) return null;
  return { pgrp, startTime };
}

/** True when a /proc environ blob carries the given Steam app id. */
export function environHasSteamApp(environ: string, appId: string): boolean {
  if (!/^\d{1,12}$/.test(appId)) return false;
  return environ
    .split('\0')
    .some((entry) => entry === `SteamAppId=${appId}` || entry === `SteamGameId=${appId}`);
}

/** Read one process from /proc; null when it is gone or unreadable. */
export function readProcEntry(pid: number, procRoot = '/proc'): ProcEntry | null {
  try {
    const stat = fs.readFileSync(path.join(procRoot, String(pid), 'stat'), 'utf-8');
    const parsed = parseProcStat(stat);
    if (!parsed) return null;
    const cmdline = fs
      .readFileSync(path.join(procRoot, String(pid), 'cmdline'), 'utf-8')
      .split('\0')
      .filter(Boolean)
      .join(' ');
    let environ = '';
    try {
      environ = fs.readFileSync(path.join(procRoot, String(pid), 'environ'), 'utf-8');
    } catch {
      /* environ may be restricted; cmdline still identifies the process */
    }
    return { pid, pgrp: parsed.pgrp, startTime: parsed.startTime, cmdline, environ };
  } catch {
    return null;
  }
}

/**
 * A tracked pid may be signaled only when the live process still
 * matches what Nassau spawned: same start time (pid-reuse guard)
 * and the launched program still in its command line.
 */
export function validateTrackedProcess(
  entry: ProcEntry,
  tracked: { startTime?: string; program?: string }
): boolean {
  if (tracked.startTime && entry.startTime !== tracked.startTime) return false;
  if (tracked.program) {
    const base = path.basename(tracked.program);
    if (!entry.cmdline.split(/\s+/).some((part) => path.basename(part) === base)) {
      return false;
    }
  }
  return true;
}

export interface SteamGameGroup {
  pgid: number;
  pids: number[];
}

/**
 * Pick the process groups belonging to a Steam game from /proc
 * entries: environ carries the app id, and the group is neither
 * init nor Nassau's own group. The Steam client itself never
 * carries a per-game SteamAppId, so it is never selected.
 */
export function selectSteamGameGroups(
  entries: ProcEntry[],
  appId: string,
  ownPgid: number
): SteamGameGroup[] {
  const byPgid = new Map<number, number[]>();
  for (const entry of entries) {
    if (!environHasSteamApp(entry.environ, appId)) continue;
    if (entry.pgrp <= 1 || entry.pgrp === ownPgid) continue;
    const pids = byPgid.get(entry.pgrp) ?? [];
    pids.push(entry.pid);
    byPgid.set(entry.pgrp, pids);
  }
  return [...byPgid.entries()].map(([pgid, pids]) => ({ pgid, pids }));
}

/** True when a cmdline carries the exact file path as an argument. */
export function cmdlineHasFileArg(cmdline: string, filePath: string): boolean {
  if (!filePath) return false;
  let idx = cmdline.indexOf(filePath);
  while (idx >= 0) {
    const before = idx === 0 ? ' ' : cmdline[idx - 1];
    const afterIdx = idx + filePath.length;
    const after = afterIdx >= cmdline.length ? ' ' : cmdline[afterIdx];
    if (before === ' ' && after === ' ') return true;
    idx = cmdline.indexOf(filePath, idx + 1);
  }
  return false;
}

/**
 * Pick the processes playing a media file Nassau launched: a
 * cmdline carrying the exact launched path. Pid-level, not
 * group-level: players started through the system handler
 * (gio/xdg-open) share Nassau's own process group, so signaling
 * the group would kill Nassau itself. Nassau's own pid is never
 * selected; its cmdline never carries a media path anyway.
 */
export function selectMediaProcesses(
  entries: ProcEntry[],
  filePath: string,
  ownPid: number
): number[] {
  const pids: number[] = [];
  for (const entry of entries) {
    if (entry.pid === ownPid || entry.pid <= 1) continue;
    if (!cmdlineHasFileArg(entry.cmdline, filePath)) continue;
    pids.push(entry.pid);
  }
  return pids;
}

/** Scan /proc for the processes playing a launched media file. */
export function findMediaProcesses(
  filePath: string,
  ownPid: number,
  procRoot = '/proc'
): number[] {
  let names: string[];
  try {
    names = fs.readdirSync(procRoot);
  } catch {
    return [];
  }
  const entries: ProcEntry[] = [];
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    const entry = readProcEntry(Number(name), procRoot);
    if (entry) entries.push(entry);
  }
  return selectMediaProcesses(entries, filePath, ownPid);
}

/**
 * Find a live representative of a process group whose cmdline
 * still carries the launched program. Launchers that fork (the
 * direct child exits, the real emulator continues in the same
 * group) leave the tracked pid dead; the group representative
 * lets Back-close adopt the group instead of losing the game.
 */
export function findGroupRepresentative(
  pgid: number,
  needles: string[],
  procRoot = '/proc',
  minStartTime?: string
): ProcEntry | null {
  if (pgid <= 1) return null;
  let names: string[];
  try {
    names = fs.readdirSync(procRoot);
  } catch {
    return null;
  }
  /* A group member represents the launch when its cmdline carries
     one of the launch needles as a whole token: the program
     (basename match), the target file path (exact token / exact
     file-arg — covers re-exec shapes like Flatpak/bwrap where
     argv[0] changes), or a Flatpak app id token. Substring matches
     are not enough (audit B16): /roms/game.zip must not match
     /roms/game.zip.bak. With no needles, any member qualifies.
     When minStartTime is given (the tracked launch's start time),
     members that started earlier are rejected, so a recycled pgid
     whose group predates the launch cannot be adopted. */
  const matches = (entry: ProcEntry): boolean => {
    if (needles.length === 0) return true;
    const tokens = entry.cmdline.split(/\s+/);
    return needles.some((needle) => {
      if (!needle) return false;
      if (needle.includes('/') && cmdlineHasFileArg(entry.cmdline, needle)) return true;
      const base = path.basename(needle);
      return tokens.some((part) => part === needle || path.basename(part) === base);
    });
  };
  const startedAfterLaunch = (entry: ProcEntry): boolean => {
    if (!minStartTime) return true;
    try {
      return BigInt(entry.startTime) >= BigInt(minStartTime);
    } catch {
      return entry.startTime >= minStartTime;
    }
  };
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    const entry = readProcEntry(Number(name), procRoot);
    if (!entry || entry.pgrp !== pgid) continue;
    if (!startedAfterLaunch(entry)) continue;
    if (!matches(entry)) continue;
    return entry;
  }
  return null;
}

/** Scan /proc for the process groups of a Steam game. */
export function findSteamGameGroups(
  appId: string,
  ownPgid: number,
  procRoot = '/proc'
): SteamGameGroup[] {
  let names: string[];
  try {
    names = fs.readdirSync(procRoot);
  } catch {
    return [];
  }
  const entries: ProcEntry[] = [];
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    const entry = readProcEntry(Number(name), procRoot);
    if (entry) entries.push(entry);
  }
  return selectSteamGameGroups(entries, appId, ownPgid);
}
