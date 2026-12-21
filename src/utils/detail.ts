import { LibraryEntry, PlaySessionRecord, ProgressState } from '../types';

/**
 * Round-3 detail-page pure logic: progress transitions, playtime
 * accumulation, bumper ordering, summary truncation, A–Z jump
 * targets, media-rail composition, and the monthly-recap shape.
 * Kept pure so tests can prove the rules without the DOM.
 */

export const PROGRESS_ORDER: ProgressState[] = ['not-started', 'in-progress', 'completed'];

/** Progress of an item; undefined legacy state reads as not-started. */
export function progressOf(item: Pick<LibraryEntry, 'progress'>): ProgressState {
  return item.progress && PROGRESS_ORDER.includes(item.progress)
    ? item.progress
    : 'not-started';
}

/**
 * Apply a progress pick (5b: plain set, no Hide/Broken states).
 * Returns the patch to merge into the item.
 */
export function applyProgress(
  item: Pick<LibraryEntry, 'progress'>,
  next: ProgressState
): { progress: ProgressState } {
  void item;
  return { progress: next };
}

/** Seconds are accumulated only from real tracked sessions (≥1s). */
export function accumulatePlaytime(
  item: Pick<LibraryEntry, 'playtimeSeconds' | 'lastPlayedAt'>,
  sessionSeconds: number,
  endedAt: number
): { playtimeSeconds: number; lastPlayedAt: number } {
  const add = Number.isFinite(sessionSeconds) ? Math.max(0, Math.floor(sessionSeconds)) : 0;
  const prev = Number.isFinite(item.playtimeSeconds) ? Math.max(0, item.playtimeSeconds ?? 0) : 0;
  return {
    playtimeSeconds: prev + add,
    lastPlayedAt: Number.isFinite(endedAt) && endedAt > 0 ? endedAt : (item.lastPlayedAt ?? 0),
  };
}

/** Cap on stored play sessions; oldest drop first. */
export const MAX_PLAY_LOG = 5000;

/** Append one session record, keeping the log bounded. */
export function appendPlaySession(
  log: PlaySessionRecord[] | undefined,
  record: PlaySessionRecord
): PlaySessionRecord[] {
  const clean: PlaySessionRecord = {
    itemId: String(record.itemId).slice(0, 128),
    startedAt: Math.max(0, Math.floor(record.startedAt) || 0),
    seconds: Math.max(0, Math.floor(record.seconds) || 0),
  };
  return [...(log ?? []), clean].slice(-MAX_PLAY_LOG);
}

/**
 * Monthly recap data shape: total seconds + per-item seconds for
 * one calendar month (local time). The mockup documents this shape
 * and renders a small recap line on the game page; a full recap
 * screen is real-build work.
 */
export interface MonthlyRecap {
  year: number;
  month: number; // 1–12
  totalSeconds: number;
  sessionCount: number;
  byItem: { itemId: string; seconds: number }[];
}

export function monthlyRecap(
  log: PlaySessionRecord[] | undefined,
  year: number,
  month: number
): MonthlyRecap {
  const byItemMap = new Map<string, number>();
  let totalSeconds = 0;
  let sessionCount = 0;
  for (const rec of log ?? []) {
    const d = new Date(rec.startedAt);
    if (d.getFullYear() !== year || d.getMonth() + 1 !== month) continue;
    totalSeconds += rec.seconds;
    sessionCount += 1;
    byItemMap.set(rec.itemId, (byItemMap.get(rec.itemId) ?? 0) + rec.seconds);
  }
  return {
    year,
    month,
    totalSeconds,
    sessionCount,
    byItem: [...byItemMap.entries()]
      .map(([itemId, seconds]) => ({ itemId, seconds }))
      .sort((a, b) => b.seconds - a.seconds),
  };
}

/** Human playtime: "12h 5m", "45m", "3m", or "" for none. */
export function formatPlaytime(totalSeconds: number | undefined): string {
  const s = Math.max(0, Math.floor(totalSeconds ?? 0));
  if (s < 60) return s > 0 ? '<1m' : '';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

/**
 * Truncate a store summary to the 2–3 line budget (3b): at most
 * `maxChars`, cut at a word boundary, ellipsis when trimmed.
 */
export function truncateSummary(text: string | undefined, maxChars = 280): string {
  const clean = (text ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  const cut = clean.slice(0, maxChars);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > maxChars * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/**
 * Bumper flip (6a): move within the ordered sibling list, wrapping
 * at both ends. Returns the new index; -1 for an empty list.
 */
export function bumperIndex(current: number, delta: -1 | 1, total: number): number {
  if (total <= 0) return -1;
  const cur = current >= 0 && current < total ? current : 0;
  return (cur + delta + total) % total;
}

/** Counter label for the detail page, e.g. "112/144". */
export function bumperCounter(current: number, total: number): string {
  if (total <= 0) return '';
  const cur = current >= 0 && current < total ? current : 0;
  return `${cur + 1}/${total}`;
}

/** A–Z jump bar letters (7b: Games sections only). */
export const AZ_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

/**
 * First index whose title starts with `letter` (case-insensitive,
 * leading articles ignored); -1 when the letter has no entries.
 */
export function azJumpIndex(titles: string[], letter: string): number {
  const want = letter.toUpperCase();
  for (let i = 0; i < titles.length; i += 1) {
    const title = titles[i].replace(/^(the|a|an)\s+/i, '').trim();
    if (title && title[0].toUpperCase() === want) return i;
  }
  return -1;
}

/** Letters that have at least one title (others render dimmed). */
export function azAvailableLetters(titles: string[]): Set<string> {
  const out = new Set<string>();
  for (const title of titles) {
    const clean = title.replace(/^(the|a|an)\s+/i, '').trim();
    if (clean) out.add(clean[0].toUpperCase());
  }
  return out;
}

/** Media-rail cards in the user's order (4): no Videos card. */
export type MediaRailCardId = 'manual' | 'controls' | 'achievements' | 'high-scores';

export const MEDIA_RAIL_ORDER: MediaRailCardId[] = [
  'manual',
  'controls',
  'achievements',
  'high-scores',
];

/** Which rail cards exist for an item; empty cards stay hidden. */
export function mediaRailCards(item: {
  manualPath?: string;
  controlsImagePath?: string;
  hasAchievements?: boolean;
  hasHighScores?: boolean;
}): MediaRailCardId[] {
  const present = new Set<MediaRailCardId>();
  if (item.manualPath) present.add('manual');
  if (item.controlsImagePath) present.add('controls');
  if (item.hasAchievements) present.add('achievements');
  if (item.hasHighScores) present.add('high-scores');
  return MEDIA_RAIL_ORDER.filter((id) => present.has(id));
}

/** Steam app id from a steam:// target or the scan subtitle shape. */
export function steamAppIdOf(item: Pick<LibraryEntry, 'targetPath' | 'subtitle' | 'id'>): string | null {
  const fromTarget = /^steam:\/\/rungameid\/(\d{1,12})$/.exec(item.targetPath ?? '');
  if (fromTarget) return fromTarget[1];
  const fromId = /^item-steam-(\d{1,12})-\d+$/.exec(item.id);
  if (fromId) return fromId[1];
  const fromSubtitle = /Steam\s*•\s*AppID\s*(\d{1,12})\b/.exec(item.subtitle ?? '');
  return fromSubtitle ? fromSubtitle[1] : null;
}

/** True for items that get the FULL detail page (2a: games+movies). */
export function isFullDetail(item: Pick<LibraryEntry, 'sourceType'>): boolean {
  return ['steam', 'emulator', 'exe', 'native', 'custom', 'movie', 'show'].includes(
    item.sourceType
  );
}

/** True when a tab's items make it a Games section (A–Z bar scope). */
export function isGamesTab(items: Pick<LibraryEntry, 'sourceType'>[]): boolean {
  return items.some((i) => ['steam', 'emulator', 'exe', 'native'].includes(i.sourceType));
}
