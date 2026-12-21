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
