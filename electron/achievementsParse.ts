/**
 * Pure parsers for round-3 achievements (RetroAchievements Web API
 * + Steam Web API). Split from achievements.ts so fixture tests
 * can pin the documented response shapes without Electron.
 *
 * Endpoint docs:
 * - RA: https://api-docs.retroachievements.org/v1/ (GetGameList,
 *   GetGameInfoAndUserProgress, GetGameLeaderboards,
 *   GetLeaderboardEntries, GetGameRankAndScore)
 * - Steam: https://partner.steamgames.com/doc/webapi/ISteamUserStats
 *   (GetSchemaForGame, GetPlayerAchievements,
 *   GetGlobalAchievementPercentagesForApp)
 */

export type AchievementStatus =
  | 'ok'
  | 'no-key'
  | 'no-username'
  | 'no-steamid'
  | 'private'
  | 'no-achievements'
  | 'not-matched'
  | 'unsupported-hash'
  | 'error';

export interface AchievementRow {
  id: string;
  title: string;
  desc: string;
  iconUrl?: string;
  unlocked: boolean;
  unlockedAt?: string;
  points?: number;
  globalPercent?: number;
}

export interface LeaderboardRow {
  rank: number;
  name: string;
  score: string;
}

export interface AchievementData {
  provider: 'ra' | 'steam';
  status: AchievementStatus;
  /** 'live' from the provider, 'fixture' for recorded-shape proof data. */
  source: 'live' | 'fixture';
  gameTitle?: string;
  total: number;
  unlocked: number;
  rows: AchievementRow[];
  leaderboards: { title: string; rows: LeaderboardRow[] }[];
  fetchedAt: number;
  /** RA game id once matched (persisted as item.raGameId). */
  raGameId?: number;
}

export const MAX_ACHIEVEMENT_ROWS = 500;
export const MAX_LEADERBOARDS = 8;
export const MAX_LEADERBOARD_ROWS = 25;

/** Cache TTLs: schemas/gamelists are stable; progress moves. */
export const ACH_TTL = {
  schemaMs: 7 * 24 * 3600 * 1000,
  gameListMs: 7 * 24 * 3600 * 1000,
  progressMs: 15 * 60 * 1000,
  leaderboardsMs: 15 * 60 * 1000,
} as const;

export function cacheFresh(fetchedAt: number, ttlMs: number, now: number): boolean {
  return Number.isFinite(fetchedAt) && fetchedAt > 0 && now - fetchedAt < ttlMs;
}

function rec(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function num(value: unknown): number {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : 0;
}

/**
 * Hosts achievement icons may be fetched from at parse time (audit
 * B19): the two providers' own CDNs. Main downloads + sniffs +
 * caches the icon and the renderer only ever sees a local path, so
 * this list bounds which hosts main will contact for icons at all.
 */
const ACHIEVEMENT_ICON_HOSTS = [
  'retroachievements.org',
  'steamstatic.com',
  'steampowered.com',
];

export function isAllowedAchievementIconUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return ACHIEVEMENT_ICON_HOSTS.some(
      (allowed) => host === allowed || host.endsWith(`.${allowed}`)
    );
  } catch {
    return false;
  }
}

function httpsIcon(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (value.startsWith('/')) {
    const absolute = `https://retroachievements.org${value}`;
    return isAllowedAchievementIconUrl(absolute) ? absolute : undefined;
  }
  return isAllowedAchievementIconUrl(value) ? value : undefined;
}

/**
 * Icon reference for PERSISTED achievement data: a local cached
 * path only. An https icon in state is dropped (B19) — main caches
 * icons at fetch time, so honest state never carries remote URLs.
 */
function localIconRef(value: unknown): string | undefined {
  if (
    typeof value === 'string' &&
    value.startsWith('/') &&
    value.length <= 1024 &&
    !/[\u0000-\u001f\u007f]/.test(value) &&
    /\.(jpe?g|png|webp|gif|ico)$/i.test(value)
  ) {
    return value;
  }
  return undefined;
}

/* --- RetroAchievements --- */

/**
 * Nassau systemId -> RA console ID candidates. IDs verified
 * against the RA console list (api-docs GetConsoleIDs): Genesis 1,
 * N64 2, SNES 3, GB 4, GBA 5, GBC 6, NES 7, PCE 8, SMS 11,
 * PS1 12, NGPC 14, GG 15, GameCube 16, DS 18, PS2 21, Arcade 27,
 * PSP 41, 3DS 62. Systems RA does not cover (Switch, PS3, Wii U)
 * are absent on purpose: they resolve to 'not-matched'.
 */
export const RA_CONSOLE_CANDIDATES: Record<string, number[]> = {
  genesis: [1],
  n64: [2],
  snes: [3],
  gb: [5, 4, 6],
  nes: [7],
  pce: [8],
  sms: [11],
  ps1: [12],
  ngp: [14],
  gg: [15],
  gamecube: [16],
  ds: [18],
  ps2: [21],
  cps2: [27],
  psp: [41],
  '3ds': [62],
};

/** Extension -> RA console candidates when no system id is stored. */
const EXT_CONSOLES: Record<string, number[]> = {
  '.sfc': [3], '.smc': [3], '.swc': [3], '.fig': [3],
  '.nes': [7],
  '.gb': [4], '.gbc': [6], '.gba': [5],
  '.n64': [2], '.z64': [2], '.v64': [2],
  '.md': [1], '.gen': [1],
  '.sms': [11], '.gg': [15], '.pce': [8], '.ngp': [14],
  '.nds': [18], '.dsi': [18],
  '.3ds': [62], '.3dsx': [62], '.cia': [62],
};

/** Disc-image extensions whose RA hash is sector-based (rcheevos). */
export const DISC_HASH_EXTS = new Set(['.iso', '.bin', '.cue', '.chd', '.cso', '.gz', '.rvz', '.wbfs', '.gcz', '.pbp']);

/**
 * RA console candidates for a ROM file. Empty + disc=true means
 * the file needs rcheevos sector hashing Nassau does not do yet
 * (documented caveat; plain MD5 would never match).
 */
export function raConsoleCandidates(
  filePath: string,
  systemId?: string
): { consoles: number[]; disc: boolean } {
  const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase();
  if (systemId && RA_CONSOLE_CANDIDATES[systemId]) {
    return { consoles: RA_CONSOLE_CANDIDATES[systemId], disc: false };
  }
  if (DISC_HASH_EXTS.has(ext)) return { consoles: [], disc: true };
  if (ext === '.zip') return { consoles: [27], disc: false };
  return { consoles: EXT_CONSOLES[ext] ?? [], disc: false };
}

/**
 * Pure RA ROM header-skip decision: NES strips a 16-byte iNES
 * header when the NES\x1a magic is present; SNES strips a 512-byte
 * copier header when size % 1024 == 512. Everything else hashes
 * the plain file.
 */
export function romHeaderSkip(ext: string, size: number, headMagic: boolean): number {
  const e = ext.toLowerCase();
  if (e === '.nes' && headMagic) return 16;
  if (['.sfc', '.smc', '.swc', '.fig'].includes(e) && size % 1024 === 512) return 512;
  return 0;
}

export interface RaGameListEntry {
  id: number;
  title: string;
  hashes: string[];
}

/** Parse API_GetGameList.php (h=1) into id/title/hashes rows. */
export function parseRaGameList(payload: unknown): RaGameListEntry[] {
  if (!Array.isArray(payload)) return [];
  const out: RaGameListEntry[] = [];
  for (const raw of payload.slice(0, 20000)) {
    const r = rec(raw);
    if (!r) continue;
    const id = num(r.ID ?? r.id);
    if (!id) continue;
    const hashes = Array.isArray(r.Hashes ?? r.hashes)
      ? ((r.Hashes ?? r.hashes) as unknown[])
          .filter((h): h is string => typeof h === 'string' && /^[a-f0-9]{32}$/i.test(h))
          .map((h) => h.toLowerCase())
          .slice(0, 64)
      : [];
    out.push({ id, title: text(r.Title ?? r.title, 200), hashes });
  }
  return out;
}

/** Find the RA game id for a ROM MD5 (case-insensitive). */
export function findRaGameByHash(list: RaGameListEntry[], md5: string): RaGameListEntry | null {
  const want = md5.toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(want)) return null;
  return list.find((g) => g.hashes.includes(want)) ?? null;
}

/** Parse API_GetGameInfoAndUserProgress.php into unified data. */
export function parseRaProgress(
  payload: unknown,
  fetchedAt: number
): AchievementData | null {
  const r = rec(payload);
  if (!r) return null;
  const achievements = rec(r.Achievements);
  if (!achievements) return null;
  const rows: AchievementRow[] = [];
  for (const raw of Object.values(achievements).slice(0, MAX_ACHIEVEMENT_ROWS)) {
    const a = rec(raw);
    if (!a) continue;
    const earned = text(a.DateEarned, 40);
    const earnedHc = text(a.DateEarnedHardcore, 40);
    const badge = text(a.BadgeName, 40);
    rows.push({
      id: String(num(a.ID)),
      title: text(a.Title, 200),
      desc: text(a.Description, 400),
      iconUrl: badge
        ? `https://media.retroachievements.org/Badge/${badge}${earned || earnedHc ? '' : '_lock'}.png`
        : undefined,
      unlocked: Boolean(earned || earnedHc),
      unlockedAt: earnedHc || earned || undefined,
      points: num(a.Points) || undefined,
    });
  }
  rows.sort((a, b) => Number(b.unlocked) - Number(a.unlocked));
  return {
    provider: 'ra',
    status: rows.length === 0 ? 'no-achievements' : 'ok',
    source: 'live',
    gameTitle: text(r.Title, 200) || undefined,
    total: rows.length,
    unlocked: rows.filter((x) => x.unlocked).length,
    rows,
    leaderboards: [],
    fetchedAt,
  };
}

/** Parse API_GetGameLeaderboards.php (list) into board stubs. */
export function parseRaLeaderboards(
  payload: unknown
): { id: number; title: string }[] {
  const r = rec(payload);
  const list = r && Array.isArray(r.Results) ? r.Results : Array.isArray(payload) ? payload : [];
  const out: { id: number; title: string }[] = [];
  for (const raw of (list as unknown[]).slice(0, MAX_LEADERBOARDS)) {
    const b = rec(raw);
    if (!b) continue;
    const id = num(b.ID ?? b.id);
    if (!id) continue;
    out.push({ id, title: text(b.Title ?? b.title, 160) || 'Leaderboard' });
  }
  return out;
}

/** Parse API_GetLeaderboardEntries.php into display rows. */
export function parseRaLeaderboardEntries(payload: unknown): LeaderboardRow[] {
  const r = rec(payload);
  const list = r && Array.isArray(r.Results) ? r.Results : [];
  const out: LeaderboardRow[] = [];
  for (const raw of (list as unknown[]).slice(0, MAX_LEADERBOARD_ROWS)) {
    const e = rec(raw);
    if (!e) continue;
    out.push({
      rank: num(e.Rank) || out.length + 1,
      name: text(e.User, 60) || '—',
      score: text(e.FormattedScore, 40) || String(num(e.Score)),
    });
  }
  return out;
}

/* --- Steam --- */

export interface SteamSchemaEntry {
  name: string;
  displayName: string;
  desc: string;
  icon?: string;
  iconGray?: string;
  hidden: boolean;
}

/** Parse ISteamUserStats/GetSchemaForGame. */
export function parseSteamSchema(payload: unknown): SteamSchemaEntry[] {
  const game = rec(rec(payload)?.game);
  const stats = rec(game?.availableGameStats);
  const list = stats && Array.isArray(stats.achievements) ? stats.achievements : [];
  const out: SteamSchemaEntry[] = [];
  for (const raw of (list as unknown[]).slice(0, MAX_ACHIEVEMENT_ROWS)) {
    const a = rec(raw);
    if (!a) continue;
    const name = text(a.name, 120);
    if (!name) continue;
    out.push({
      name,
      displayName: text(a.displayName, 200) || name,
      desc: text(a.description, 400),
      icon: httpsIcon(a.icon),
      iconGray: httpsIcon(a.icongray),
      hidden: num(a.hidden) === 1,
    });
  }
  return out;
}

export type SteamPlayerResult =
  | { status: 'ok'; earned: Map<string, number> }
  | { status: 'private' | 'no-achievements' | 'error' };

/**
 * Parse ISteamUserStats/GetPlayerAchievements. Steam reports a
 * private profile as success:false with an error string — mapped
 * to the plain 'private' panel state.
 */
export function parseSteamPlayer(payload: unknown): SteamPlayerResult {
  const stats = rec(rec(payload)?.playerstats);
  if (!stats) return { status: 'error' };
  if (stats.success !== true) {
    const err = text(stats.error, 200).toLowerCase();
    if (err.includes('not public') || err.includes('private')) return { status: 'private' };
    if (err.includes('no stats') || err.includes('not found')) return { status: 'no-achievements' };
    return { status: 'error' };
  }
  const earned = new Map<string, number>();
  const list = Array.isArray(stats.achievements) ? stats.achievements : [];
  for (const raw of list as unknown[]) {
    const a = rec(raw);
    if (!a) continue;
    const name = text(a.apiname, 120);
    if (name && num(a.achieved) === 1) earned.set(name, num(a.unlocktime));
  }
  return { status: 'ok', earned };
}

/** Parse GetGlobalAchievementPercentagesForApp into name -> %. */
export function parseSteamGlobal(payload: unknown): Map<string, number> {
  const pct = rec(rec(payload)?.achievementpercentages);
  const list = pct && Array.isArray(pct.achievements) ? pct.achievements : [];
  const out = new Map<string, number>();
  for (const raw of list as unknown[]) {
    const a = rec(raw);
    if (!a) continue;
    const name = text(a.name, 120);
    if (name) out.set(name, Math.round(num(a.percent) * 10) / 10);
  }
  return out;
}

/** Merge Steam schema + player + global into unified data. */
export function mergeSteamAchievements(
  schema: SteamSchemaEntry[],
  player: SteamPlayerResult,
  global: Map<string, number>,
  fetchedAt: number
): AchievementData {
  if (player.status !== 'ok') {
    return {
      provider: 'steam',
      status: player.status,
      source: 'live',
      total: schema.length,
      unlocked: 0,
      rows: [],
      leaderboards: [],
      fetchedAt,
    };
  }
  if (schema.length === 0) {
    return {
      provider: 'steam',
      status: 'no-achievements',
      source: 'live',
      total: 0,
      unlocked: 0,
      rows: [],
      leaderboards: [],
      fetchedAt,
    };
  }
  const rows: AchievementRow[] = schema.map((s) => {
    const unlocktime = player.earned.get(s.name);
    const unlocked = unlocktime !== undefined;
    return {
      id: s.name,
      title: s.displayName,
      desc: s.hidden && !unlocked ? '' : s.desc,
      iconUrl: unlocked ? s.icon : (s.iconGray ?? s.icon),
      unlocked,
      unlockedAt: unlocktime ? new Date(unlocktime * 1000).toISOString() : undefined,
      globalPercent: global.get(s.name),
    };
  });
  rows.sort((a, b) => {
    if (a.unlocked !== b.unlocked) return Number(b.unlocked) - Number(a.unlocked);
    return (b.unlockedAt ?? '').localeCompare(a.unlockedAt ?? '');
  });
  return {
    provider: 'steam',
    status: 'ok',
    source: 'live',
    total: rows.length,
    unlocked: rows.filter((x) => x.unlocked).length,
    rows,
    leaderboards: [],
    fetchedAt,
  };
}

/* --- Cache validation (state storage) --- */

const STATUSES = new Set([
  'ok', 'no-key', 'no-username', 'no-steamid', 'private',
  'no-achievements', 'not-matched', 'unsupported-hash', 'error',
]);

/**
 * Validate an achievement cache object for state storage. Bounded
 * rows/leaderboards, local-only icon paths (B19), unknown fields dropped —
 * a crafted state cannot plant junk into the panel.
 */
export function validateAchievementData(raw: unknown): AchievementData | null {
  const r = rec(raw);
  if (!r) return null;
  if (r.provider !== 'ra' && r.provider !== 'steam') return null;
  if (typeof r.status !== 'string' || !STATUSES.has(r.status)) return null;
  const rows: AchievementRow[] = [];
  if (Array.isArray(r.rows)) {
    for (const rawRow of r.rows.slice(0, MAX_ACHIEVEMENT_ROWS)) {
      const row = rec(rawRow);
      if (!row) continue;
      const id = text(row.id, 120);
      const title = text(row.title, 200);
      if (!id || !title) continue;
      const out: AchievementRow = {
        id,
        title,
        desc: text(row.desc, 400),
        unlocked: row.unlocked === true,
      };
      const icon = localIconRef(row.iconUrl);
      if (icon) out.iconUrl = icon;
      const at = text(row.unlockedAt, 40);
      if (at) out.unlockedAt = at;
      if (typeof row.points === 'number' && Number.isFinite(row.points)) {
        out.points = Math.max(0, Math.min(100000, Math.round(row.points)));
      }
      if (typeof row.globalPercent === 'number' && Number.isFinite(row.globalPercent)) {
        out.globalPercent = Math.max(0, Math.min(100, row.globalPercent));
      }
      rows.push(out);
    }
  }
  const leaderboards: AchievementData['leaderboards'] = [];
  if (Array.isArray(r.leaderboards)) {
    for (const rawBoard of r.leaderboards.slice(0, MAX_LEADERBOARDS)) {
      const board = rec(rawBoard);
      if (!board) continue;
      const boardRows: LeaderboardRow[] = [];
      if (Array.isArray(board.rows)) {
        for (const rawRow of board.rows.slice(0, MAX_LEADERBOARD_ROWS)) {
          const row = rec(rawRow);
          if (!row) continue;
          boardRows.push({
            rank: Math.max(1, Math.min(1000000, num(row.rank) || boardRows.length + 1)),
            name: text(row.name, 60) || '—',
            score: text(row.score, 40),
          });
        }
      }
      leaderboards.push({ title: text(board.title, 160) || 'Leaderboard', rows: boardRows });
    }
  }
  const raGameId =
    typeof r.raGameId === 'number' && Number.isInteger(r.raGameId) && r.raGameId > 0 && r.raGameId <= 10000000
      ? r.raGameId
      : undefined;
  return {
    provider: r.provider,
    status: r.status as AchievementStatus,
    ...(raGameId ? { raGameId } : {}),
    source: r.source === 'fixture' ? 'fixture' : 'live',
    gameTitle: text(r.gameTitle, 200) || undefined,
    total: Math.max(0, Math.min(MAX_ACHIEVEMENT_ROWS, num(r.total) || rows.length)),
    unlocked: Math.max(0, Math.min(MAX_ACHIEVEMENT_ROWS, num(r.unlocked) || rows.filter((x) => x.unlocked).length)),
    rows,
    leaderboards,
    fetchedAt: typeof r.fetchedAt === 'number' && Number.isFinite(r.fetchedAt) ? Math.max(0, r.fetchedAt) : 0,
  };
}
