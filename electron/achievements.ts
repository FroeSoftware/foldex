import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { app, net } from 'electron';
import {
  createPinnedFetchWithFallback,
  ensurePrivateDir,
  fetchWithRedirectValidation,
  MAX_ACHIEVEMENTS_CACHE_BYTES,
  MAX_JSON_RESPONSE_BYTES,
  readTextFileWithinCapSync,
  readTextWithCap,
  writePrivateFileSync,
  type HostResolver,
} from './security';
import {
  ACH_TTL,
  cacheFresh,
  findRaGameByHash,
  mergeSteamAchievements,
  parseRaGameList,
  parseRaLeaderboardEntries,
  parseRaLeaderboards,
  parseRaProgress,
  parseSteamGlobal,
  parseSteamPlayer,
  parseSteamSchema,
  raConsoleCandidates,
  romHeaderSkip,
  type AchievementData,
  type RaGameListEntry,
} from './achievementsParse';

/**
 * Round-3 achievements clients (main process): RetroAchievements
 * Web API + Steam Web API. All fetches go through the
 * redirect-validating wrapper (public https only), requests are
 * serialized through one queue with 429 backoff, and results are
 * cached on disk under userData/achievements-cache with TTLs
 * (schemas/game lists 7d, progress/leaderboards 15min). Keys are
 * supplied by main from its encrypted store; this module never
 * logs them and never sends them anywhere except the provider.
 *
 * RA ROM hashing: plain-file MD5 with the two documented header
 * rules (iNES 16-byte header strip, SNES 512-byte copier header
 * strip). Disc systems need rcheevos sector hashing — Nassau
 * reports 'unsupported-hash' for those instead of guessing.
 */

let hostResolver: HostResolver | undefined;
export function setAchievementsHostResolver(resolver: HostResolver): void {
  hostResolver = resolver;
}

const FETCH_TIMEOUT_MS = 20000;

const netFetch = (
  u: string,
  init?: { method?: string; headers?: Record<string, string>; redirect?: string; signal?: AbortSignal }
) => net.fetch(u, init as Parameters<typeof net.fetch>[1]);

/** DNS-pinned fetch (audit B2); see coverFetcher for the fallback rules. */
const pinnedFetch = createPinnedFetchWithFallback(
  (hostname) => (hostResolver ? hostResolver(hostname) : Promise.resolve([])),
  netFetch
);

/* Serialized request queue: one provider request at a time. */
let queueTail: Promise<unknown> = Promise.resolve();
function serialized<T>(job: () => Promise<T>): Promise<T> {
  const run = queueTail.then(job, job);
  queueTail = run.catch(() => undefined);
  return run;
}

async function fetchJsonOnce(url: string): Promise<{ status: number; body: unknown | null }> {
  const res = await fetchWithRedirectValidation(
    pinnedFetch,
    url,
    {
      headers: { 'User-Agent': `Nassau/${app.getVersion()} (+https://github.com/FroeSoftware/nassau)` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    },
    { allowPrivateHosts: false, requireHttps: true },
    hostResolver
  );
  if (!res.ok) return { status: res.status, body: null };
  const text = await readTextWithCap(res, MAX_JSON_RESPONSE_BYTES, 'Achievements lookup');
  try {
    return { status: res.status, body: JSON.parse(text) as unknown };
  } catch {
    return { status: res.status, body: null };
  }
}

/** Fetch JSON with one 429 backoff retry; null on any failure. */
async function fetchJson(url: string): Promise<unknown | null> {
  return serialized(async () => {
    try {
      const first = await fetchJsonOnce(url);
      if (first.status !== 429) return first.body;
      await new Promise((r) => setTimeout(r, 3000));
      const second = await fetchJsonOnce(url);
      return second.body;
    } catch {
      return null;
    }
  });
}

/* --- Disk cache (userData/achievements-cache) --- */

function cacheDir(): string {
  return ensurePrivateDir(path.join(app.getPath('userData'), 'achievements-cache'));
}

function cacheRead<T>(name: string, ttlMs: number): T | null {
  try {
    const file = path.join(cacheDir(), `${name}.json`);
    // Size-capped before parse (B13): oversize entries are misses.
    const text = readTextFileWithinCapSync(file, MAX_ACHIEVEMENTS_CACHE_BYTES);
    if (text === null) return null;
    const parsed = JSON.parse(text) as {
      fetchedAt?: unknown;
      data?: unknown;
    };
    if (typeof parsed.fetchedAt !== 'number' || !cacheFresh(parsed.fetchedAt, ttlMs, Date.now())) {
      return null;
    }
    return (parsed.data ?? null) as T | null;
  } catch {
    return null;
  }
}

function cacheWrite(name: string, data: unknown): void {
  try {
    const text = JSON.stringify({ fetchedAt: Date.now(), data });
    // Never write an entry the capped reader would refuse (B13).
    if (Buffer.byteLength(text) > MAX_ACHIEVEMENTS_CACHE_BYTES) return;
    writePrivateFileSync(path.join(cacheDir(), `${name}.json`), text);
  } catch {
    /* cache is best-effort */
  }
}

/** Wipe every achievements-cache entry (clear-data + key removal, B14). */
export function clearAchievementsCache(): void {
  try {
    const dir = cacheDir();
    for (const entry of fs.readdirSync(dir)) {
      fs.rmSync(path.join(dir, entry), { force: true });
    }
  } catch {
    /* no cache yet */
  }
}

/* --- ROM hashing --- */

const MAX_HASH_BYTES = 8 * 1024 * 1024 * 1024;

/**
 * MD5 of a ROM file with RA's documented header rules:
 * - NES: strip the 16-byte iNES header when the NES\x1a magic is present.
 * - SNES: strip a 512-byte copier header when size % 1024 == 512.
 * Everything else hashes the plain file. Streams the file; files
 * over 8 GiB are refused (no console ROM is that large).
 */
export async function md5RomFile(filePath: string): Promise<string | null> {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_HASH_BYTES) return null;
    const ext = path.extname(filePath).toLowerCase();
    let headMagic = false;
    if (ext === '.nes') {
      const head = Buffer.alloc(4);
      const fd = fs.openSync(filePath, 'r');
      fs.readSync(fd, head, 0, 4, 0);
      fs.closeSync(fd);
      headMagic = head[0] === 0x4e && head[1] === 0x45 && head[2] === 0x53 && head[3] === 0x1a;
    }
    const skip = romHeaderSkip(ext, stat.size, headMagic);
    return await new Promise<string | null>((resolve) => {
      const hash = crypto.createHash('md5');
      const stream = fs.createReadStream(filePath, { start: skip });
      stream.on('data', (chunk) => hash.update(chunk as Buffer));
      stream.on('end', () => resolve(hash.digest('hex')));
      stream.on('error', () => resolve(null));
    });
  } catch {
    return null;
  }
}

/* --- RetroAchievements --- */

const RA_BASE = 'https://retroachievements.org/API';

async function raGameList(key: string, consoleId: number): Promise<RaGameListEntry[] | null> {
  const cached = cacheRead<RaGameListEntry[]>(`ra-gamelist-${consoleId}`, ACH_TTL.gameListMs);
  if (cached) return cached;
  const body = await fetchJson(`${RA_BASE}/API_GetGameList.php?y=${encodeURIComponent(key)}&i=${consoleId}&h=1&f=1`);
  if (!body) return null;
  const list = parseRaGameList(body);
  cacheWrite(`ra-gamelist-${consoleId}`, list);
  return list;
}

export interface RaFetchInput {
  username: string;
  key: string;
  romPath: string;
  systemId?: string;
  /** Cached hash->gameId from a previous match. */
  knownGameId?: number;
}

/**
 * RA achievements for one ROM: hash -> game (via per-console game
 * lists, cached) -> progress + leaderboards. Statuses stay plain:
 * no fetch happens without username+key (caller gates).
 */
export async function fetchRaAchievements(input: RaFetchInput): Promise<AchievementData> {
  const now = Date.now();
  const base: AchievementData = {
    provider: 'ra',
    status: 'error',
    source: 'live',
    total: 0,
    unlocked: 0,
    rows: [],
    leaderboards: [],
    fetchedAt: now,
  };
  const { consoles, disc } = raConsoleCandidates(input.romPath, input.systemId);
  if (disc) return { ...base, status: 'unsupported-hash' };
  if (consoles.length === 0) return { ...base, status: 'not-matched' };

  let gameId = input.knownGameId;
  if (!gameId) {
    const md5 = await md5RomFile(input.romPath);
    if (!md5) return { ...base, status: 'error' };
    for (const consoleId of consoles) {
      const list = await raGameList(input.key, consoleId);
      if (!list) return { ...base, status: 'error' };
      const found = findRaGameByHash(list, md5);
      if (found) {
        gameId = found.id;
        break;
      }
    }
    if (!gameId) return { ...base, status: 'not-matched' };
  }

  const progressBody = await fetchJson(
    `${RA_BASE}/API_GetGameInfoAndUserProgress.php?y=${encodeURIComponent(input.key)}&u=${encodeURIComponent(input.username)}&g=${gameId}`
  );
  if (!progressBody) return { ...base, status: 'error' };
  const data = parseRaProgress(progressBody, now);
  if (!data) return { ...base, status: 'error' };
  data.raGameId = gameId;

  /* Leaderboards feed the High Scores card (first boards + entries). */
  const boardsBody = await fetchJson(
    `${RA_BASE}/API_GetGameLeaderboards.php?y=${encodeURIComponent(input.key)}&g=${gameId}&c=3`
  );
  if (boardsBody) {
    for (const board of parseRaLeaderboards(boardsBody).slice(0, 3)) {
      const entriesBody = await fetchJson(
        `${RA_BASE}/API_GetLeaderboardEntries.php?y=${encodeURIComponent(input.key)}&i=${board.id}&c=10`
      );
      data.leaderboards.push({
        title: board.title,
        rows: entriesBody ? parseRaLeaderboardEntries(entriesBody) : [],
      });
    }
  }
  return data;
}

/* --- Steam --- */

const STEAM_BASE = 'https://api.steampowered.com/ISteamUserStats';

export interface SteamFetchInput {
  key: string;
  steamId: string;
  appId: string;
}

/**
 * Steam achievements: schema (7d cache) + player unlocks (15min)
 * + global percentages (7d). Private profiles and games without
 * achievements map to plain panel states.
 */
export async function fetchSteamAchievements(input: SteamFetchInput): Promise<AchievementData> {
  const now = Date.now();
  const key = encodeURIComponent(input.key);
  let schema = cacheRead<ReturnType<typeof parseSteamSchema>>(
    `steam-schema-${input.appId}`,
    ACH_TTL.schemaMs
  );
  if (!schema) {
    const body = await fetchJson(
      `${STEAM_BASE}/GetSchemaForGame/v2/?key=${key}&appid=${input.appId}&l=english`
    );
    schema = body ? parseSteamSchema(body) : [];
    if (schema.length > 0) cacheWrite(`steam-schema-${input.appId}`, schema);
  }
  let global = cacheRead<[string, number][]>(`steam-global-${input.appId}`, ACH_TTL.schemaMs);
  if (!global) {
    const body = await fetchJson(
      `${STEAM_BASE}/GetGlobalAchievementPercentagesForApp/v2/?gameid=${input.appId}`
    );
    global = body ? [...parseSteamGlobal(body).entries()] : [];
    if (global.length > 0) cacheWrite(`steam-global-${input.appId}`, global);
  }
  const playerBody = await fetchJson(
    `${STEAM_BASE}/GetPlayerAchievements/v1/?appid=${input.appId}&key=${key}&steamid=${encodeURIComponent(input.steamId)}&l=english`
  );
  if (!playerBody) {
    return {
      provider: 'steam',
      status: 'error',
      source: 'live',
      total: schema.length,
      unlocked: 0,
      rows: [],
      leaderboards: [],
      fetchedAt: now,
    };
  }
  return mergeSteamAchievements(schema, parseSteamPlayer(playerBody), new Map(global), now);
}
