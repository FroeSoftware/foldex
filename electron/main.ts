import { app, BrowserWindow, components, dialog, ipcMain, Menu, net, protocol, safeStorage, session, shell, WebContentsView } from 'electron';
import * as crypto from 'node:crypto';
import * as dns from 'node:dns';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import {
  buildMameArgv,
  classifyStoredCommand,
  cps2SetName,
  detectProtonVersions,
  extractZipRomByName,
  listEmulatorSystems,
  rebuildStoredLaunchCommand,
  recheckEmulatorItems,
  resolveEmulatorLaunch,
  resolvePickedFile,
  resolveSystemProgram,
  detectSteamId64,
  scanFolder,
  scanSteamGames,
  steamAppIdForTarget,
} from './resolvers';
import {
  composeChannelMetadata,
  fetchOpenMetadata,
  fetchProtonDbSummary,
  fetchSteamMetadata,
  setMetadataHostResolver,
  truncateMetadataSummary,
} from './metadata';
import {
  clearAchievementsCache,
  fetchRaAchievements,
  fetchSteamAchievements,
  setAchievementsHostResolver,
} from './achievements';
import {
  ACH_TTL,
  cacheFresh,
  isAllowedAchievementIconUrl,
  type AchievementData,
} from './achievementsParse';
import {
  downloadImageBytes,
  fetchCoverArt,
  fetchPageHtml,
  getCoverCacheDir,
  getCoverMissesPath,
  pruneCoverMisses,
  setCoverHostResolver,
  storeCoverBytes,
} from './coverFetcher';
import {
  coverAutoFetchAllowed,
  fetchWebCover,
  imageWithinDimensionCap,
  sniffImageType,
  webCoverExtension,
  webCoverNeedsFetch,
} from './webCover';
import { resolveCoverFetchRequest } from './coverFetchPolicy';
import {
  canonicalPath,
  chmodPrivateFile,
  cleanDisplayText,
  createPinnedFetchWithFallback,
  formatArgvForDialog,
  findDangerousEnvTokens,
  isDangerousEnvAssignment,
  unwrapEnvArgv,
  ensurePrivateDir,
  fetchWithRedirectValidation,
  hasJpegMagic,
  isAllowedMediaPath,
  isLanOrLoopbackAddress,
  isPathWithinDir,
  isPrivateOrLocalHost,
  isSafeOpenPathTarget,
  manualNavigationAllowed,
  MAX_CATALOG_CACHE_BYTES,
  MAX_MANUAL_PDF_BYTES,
  MAX_SMALL_JSON_FILE_BYTES,
  MAX_SNAPSHOT_BYTES,
  MAX_STATE_FILE_BYTES,
  MAX_TEXT_RESPONSE_BYTES,
  MEDIA_RESPONSE_HEADERS,
  parseHttpUrl,
  readFilePrefixSync,
  readFileWithinCapSync,
  readTextFileWithinCapSync,
  readTextWithCap,
  splitCommandArgs,
  steamRunUrl,
  urlHostIsPrivateOrLocal,
  writePrivateFileSync,
  type HostResolver,
} from './security';
import { validateHealthMap, validateState } from './stateValidation';
import { findUnprovenancedChanges } from './stateProvenance';
import { scanPlaylistFolder } from './playlistScan';
import {
  BUILTIN_THEMES,
  ensureThemesDir,
  importThemePack,
  listThemes,
  removeTheme,
  saveCustomTheme,
  scanThemeFolder,
} from './themePacks';
import {
  applyDesktopOverride,
  desktopOverridePaths,
  getVariantIconPath,
  normalizeIconVariant,
  type IconVariant,
} from './iconVariant';
import { chromeUserAgent, partitionForBookmark, validateWebUrl } from './webBookmarks';
import {
  orphanPartitions,
  removedBookmarkPartitions,
  wipeWebPartitions,
  type WebSessionCleanupDeps,
} from './webSessionCleanup';
import {
  isExecutableDownload,
  sanitizeDownloadFilename,
  uniqueDownloadPath,
} from './downloads';
import {
  isGamepadCommand,
  lanAddress,
  parseRemoteCommand,
  TvRemoteServer,
  type RemoteCommand,
  type RemotePublicState,
} from './tvRemote';
import { createSystemInput } from './systemInput';
import { filterChannelsForTvCycling, nextCycledChannel } from './playerChannels';
import { commandLiveDuringQuiet, decideTvRouting } from './tvRouting';
import {
  environHasSteamApp,
  findGroupRepresentative,
  cmdlineHasFileArg,
  findMediaProcesses,
  findSteamGameGroups,
  readProcEntry,
  validateTrackedProcess,
} from './gameProcess';
import { chooseSteamLaunch } from './steamLaunch';
import {
  decodeRestoreToken,
  encodeRestoreToken,
  type StoredRestoreToken,
  type TokenCrypto,
} from './tokenCrypto';
import {
  adjustSystemVolume,
  getSystemVolume,
  toggleSystemMute,
  type SystemVolumeState,
} from './systemVolume';
import {
  getMprisStatus,
  getMprisTarget,
  mprisDisplayTitle,
  mprisPlayPause,
  mprisQuit,
  mprisSetFullscreen,
  type LastExternalLaunch,
  type MprisPlayerInfo,
} from './mpris';
import QRCode from 'qrcode';

// AppImage mounts cannot use the setuid sandbox helper, and Ubuntu 24.04+
// restricts the unprivileged user namespaces Electron's sandbox needs, so
// AppImage launches fail silently on double-click. The .deb install keeps
// the sandbox; only the portable AppImage runs without it. Gate on the
// real AppImage shape (audit C L-9/A14): the runtime sets APPIMAGE and
// APPDIR and the binary runs from inside the mount — a stray APPIMAGE
// env var alone no longer disables the sandbox.
if (
  process.env.APPIMAGE &&
  process.env.APPDIR &&
  process.execPath.startsWith(process.env.APPDIR + path.sep)
) {
  app.commandLine.appendSwitch('no-sandbox');
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'nassau-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      // No bypassCSP: the pages' CSP explicitly allows nassau-media:.
      bypassCSP: false,
    },
  },
  {
    // Legacy alias: pre-rename builds used foldex-media://. URLs are
    // generated at runtime from paths, so nothing persisted needs it,
    // but keeping the handler costs nothing and covers any straggler.
    scheme: 'foldex-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: false,
    },
  },
]);

const MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  // .svg stays servable: user-picked library covers may be SVG files
  // on disk (state validation allows them). Every media response
  // carries nosniff + `Content-Security-Policy: sandbox`
  // (MEDIA_RESPONSE_HEADERS), so an SVG navigated to as a document
  // runs in an opaque origin with scripts disabled, and <img> loads
  // never execute SVG script (audit A9).
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
};

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_MAP[ext] ?? 'application/octet-stream';
}

function getStateFilePath(): string {
  return path.join(app.getPath('userData'), 'nassau-state.json');
}

/** Nassau's own cache for ROMs unzipped from .zip files. */
function getExtractedRomsDir(): string {
  return ensurePrivateDir(path.join(app.getPath('userData'), 'extracted-roms'));
}

/* --- nassau-media:// allowlist --- */

/**
 * Local files the renderer may load over nassau-media://: Nassau's
 * cache dirs, plus individual paths registered here. Registration
 * happens only main-side (audit A1/A2): files the user picked in a
 * dialog, paths returned by resolvers/scans/cover fetches, paths
 * the user approved in a native confirm dialog, and — once, as a
 * migration seed — paths in the state file present at first boot
 * of this build. The registry persists in media-registry.json
 * (0600) so provenance survives restarts without trusting state:
 * renderer-supplied state saves never register new paths, and
 * load-state no longer re-reads disk, so the save→load allowlist
 * chain is closed.
 */
const registeredMediaPaths = new Set<string>();
const MEDIA_REGISTRY_MAX_PATHS = 20_000;
const MEDIA_REGISTRY_MAX_BYTES = 8 * 1024 * 1024;
let mediaRegistryLoaded = false;
let mediaRegistryDirty = false;
let mediaRegistryTimer: ReturnType<typeof setTimeout> | null = null;

function mediaRegistryPath(): string {
  return path.join(app.getPath('userData'), 'media-registry.json');
}

/** Load the persisted provenance registry. Returns true if it existed. */
function loadMediaRegistry(): boolean {
  try {
    const file = mediaRegistryPath();
    if (!fs.existsSync(file)) return false;
    if (fs.statSync(file).size > MEDIA_REGISTRY_MAX_BYTES) return true;
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf-8'));
    const paths =
      parsed && typeof parsed === 'object' && Array.isArray((parsed as StateRecord).paths)
        ? ((parsed as StateRecord).paths as unknown[])
        : [];
    for (const entry of paths.slice(0, MEDIA_REGISTRY_MAX_PATHS)) {
      if (typeof entry === 'string' && path.isAbsolute(entry)) {
        registeredMediaPaths.add(canonicalPath(entry));
      }
    }
    chmodPrivateFile(file);
    return true;
  } catch {
    // A corrupt registry fails closed: paths re-register through
    // dialogs/scans/approvals; state alone never re-seeds it.
    return true;
  }
}

function flushMediaRegistry(): void {
  if (!mediaRegistryDirty) return;
  mediaRegistryDirty = false;
  if (mediaRegistryTimer) {
    clearTimeout(mediaRegistryTimer);
    mediaRegistryTimer = null;
  }
  try {
    ensurePrivateDir(app.getPath('userData'));
    const paths = [...registeredMediaPaths].slice(-MEDIA_REGISTRY_MAX_PATHS);
    writePrivateFileSync(
      mediaRegistryPath(),
      JSON.stringify({ version: 1, paths }, null, 2)
    );
  } catch {
    /* provenance persistence is best-effort; in-memory set still gates */
  }
}

function scheduleMediaRegistryFlush(): void {
  mediaRegistryDirty = true;
  if (mediaRegistryTimer) return;
  mediaRegistryTimer = setTimeout(flushMediaRegistry, 250);
  mediaRegistryTimer.unref?.();
}

function registerMediaPath(candidate: unknown): void {
  if (typeof candidate !== 'string' || !path.isAbsolute(candidate)) return;
  const canonical = canonicalPath(candidate);
  if (!registeredMediaPaths.has(canonical)) {
    registeredMediaPaths.add(canonical);
    scheduleMediaRegistryFlush();
  }
}

const MEDIA_PATH_KEYS = new Set([
  'coverImage',
  'coverPath',
  'targetPath',
  'backgroundPath',
  'extractedPath',
  'path',
  'manualPath',
  'playlistFolder',
  'controlsImagePath',
  'fanartUrl',
  'logoUrl',
]);

/** Register media paths found under known keys in a main-side value. */
function registerMediaPathsFromValue(value: unknown, depth = 0): void {
  if (depth > 8 || value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const entry of value) registerMediaPathsFromValue(entry, depth + 1);
    return;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (MEDIA_PATH_KEYS.has(key)) registerMediaPath(entry);
    registerMediaPathsFromValue(entry, depth + 1);
  }
}

/** Collect media paths found under known keys (registry pruning). */
function collectMediaPathsFromValue(value: unknown, into = new Set<string>(), depth = 0): Set<string> {
  if (depth > 8 || value === null || typeof value !== 'object') return into;
  if (Array.isArray(value)) {
    for (const entry of value) collectMediaPathsFromValue(entry, into, depth + 1);
    return into;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (MEDIA_PATH_KEYS.has(key) && typeof entry === 'string' && path.isAbsolute(entry)) {
      into.add(canonicalPath(entry));
    }
    collectMediaPathsFromValue(entry, into, depth + 1);
  }
  return into;
}

function allowedMediaDirs(): string[] {
  return [getCoverCacheDir(), getIptvSnapshotsDir(), getExtractedRomsDir()];
}

/**
 * True when main has already vouched for a local path: registered
 * provenance, or inside Nassau's own cache dirs.
 */
function isPathProvenanced(filePath: string): boolean {
  if (!path.isAbsolute(filePath)) return false;
  const canonical = canonicalPath(filePath);
  if (registeredMediaPaths.has(canonical)) return true;
  return allowedMediaDirs().some((dir) => isPathWithinDir(canonical, canonicalPath(dir)));
}

/** Stream URLs returned by a main-side playlist fetch this session. */
const fetchedPlaylistStreamUrls = new Set<string>();
/** Provenance-change ids the user already declined this session. */
const declinedProvenanceIds = new Set<string>();
let provenancePromptCount = 0;
const PROVENANCE_PROMPT_BUDGET = 10;

/* --- IPTV storage --- */

const IPTV_CATALOG_URL = 'https://iptv-org.github.io/iptv/index.m3u';
const IPTV_CATALOG_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** iptv-org language-playlist code per UI language (fixed allowlist). */
const IPTV_LANGUAGE_PLAYLIST_CODES: Record<string, string> = {
  en: 'eng', es: 'spa', fr: 'fra', de: 'deu', pt: 'por', it: 'ita',
  nl: 'nld', ru: 'rus', ja: 'jpn', ko: 'kor', zh: 'zho', ar: 'ara',
};

function getIptvLanguageCachePath(code: string): string {
  return path.join(app.getPath('userData'), `iptv-lang-${code}.m3u`);
}

function getIptvCatalogCachePath(): string {
  return path.join(app.getPath('userData'), 'iptv-catalog.m3u');
}

function getIptvCatalogMetaPath(): string {
  return path.join(app.getPath('userData'), 'iptv-catalog-meta.json');
}

function getIptvSnapshotsDir(): string {
  return path.join(app.getPath('userData'), 'iptv-snapshots');
}

function getProtonPrefixesDir(): string {
  return path.join(app.getPath('userData'), 'proton-prefixes');
}

/**
 * Proton prefix dir name for an item: sanitized id + short hash of
 * the full id, so ids differing only in punctuation or past the
 * truncation point never share a Wine prefix (audit B20). Launch
 * and delete-cascade must derive the identical name.
 */
function protonPrefixName(rawId: string): string {
  return `${rawId
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 48)}-${crypto.createHash('sha256').update(rawId).digest('hex').slice(0, 12)}`;
}

function getIptvHealthPath(): string {
  return path.join(app.getPath('userData'), 'iptv-health.json');
}

/** Fetch a URL's text through the main process (not CORS-limited), size-capped. */
async function fetchTextViaMain(
  url: string,
  timeoutMs = 30000,
  maxBytes = MAX_TEXT_RESPONSE_BYTES,
  allowPrivateHosts = false,
  checkDns = true,
  allowedPrivateOrigins?: ReadonlySet<string>
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchWithRedirectValidation(
      // DNS-pinned transport for public-host fetches (audit B2): the
      // connect uses a validated address, so Chromium's re-resolution
      // cannot diverge. LAN-allowed fetches (user playlists) keep
      // net.fetch — pinning would reject their private hosts.
      allowPrivateHosts
        ? (u, init) => net.fetch(u, { ...init, credentials: 'omit' } as Parameters<typeof net.fetch>[1])
        : createPinnedFetchWithFallback(
            resolveHostAddresses,
            (u, init) => net.fetch(u, { ...init, credentials: 'omit' } as Parameters<typeof net.fetch>[1])
          ),
      url,
      { signal: controller.signal },
      { allowPrivateHosts, checkDns, allowedPrivateOrigins },
      resolveHostAddresses
    );
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await readTextWithCap(res, maxBytes, 'Playlist');
  } finally {
    clearTimeout(timer);
  }
}

/* --- Network guards (H1/M2/L6/L7) --- */

/** Resolve a hostname to its addresses (for DNS-rebinding checks). */
const resolveHostAddresses: HostResolver = async (hostname) => {
  const records = await dns.promises.lookup(hostname, { all: true });
  return records.map((r) => r.address);
};

/**
 * Origins (scheme://host:port) belonging to user-added
 * channels/playlists. Catalog traffic must stay on public hosts;
 * these origins may be on the LAN. Keyed by origin, not hostname
 * (audit B9): trusting one port of a LAN host must not allowlist
 * every service on it.
 */
const userStreamOrigins = new Set<string>();

function registerUserStreamHost(rawUrl: unknown): void {
  const parsed = parseHttpUrl(rawUrl);
  // Exemption is for literal-private/LAN origins only (second-pass
  // hunt): registering a public hostname would exempt it from the
  // session guard's DNS-rebinding check, and provenance never
  // prompts for public hostnames.
  if (parsed && urlHostIsPrivateOrLocal(rawUrl as string)) {
    userStreamOrigins.add(parsed.origin);
  }
}

const dnsVerdictCache = new Map<string, { at: number; resolvesPrivate: boolean }>();
// Short verdict lifetime (audit B2): a 5-minute cache widens the
// rebinding window for renderer traffic; 30s bounds it while still
// absorbing segment-request bursts.
const DNS_CACHE_MS = 30 * 1000;

async function hostResolvesPrivate(hostname: string): Promise<boolean> {
  const cached = dnsVerdictCache.get(hostname);
  if (cached && Date.now() - cached.at < DNS_CACHE_MS) return cached.resolvesPrivate;
  let resolvesPrivate = false;
  try {
    const addresses = await resolveHostAddresses(hostname);
    resolvesPrivate = addresses.some((a) => isLanOrLoopbackAddress(a));
  } catch {
    resolvesPrivate = false;
  }
  dnsVerdictCache.set(hostname, { at: Date.now(), resolvesPrivate });
  return resolvesPrivate;
}

const GENERIC_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

/**
 * The IPTV player window's own session partition (audit A16). No
 * "persist:" prefix, so the session is in-memory only: nothing the
 * player loads (stream cookies, cache, storage) touches disk or
 * shares state with the main window, and the nassau-media://
 * protocol handler — registered on the default session only — does
 * not exist here, so untrusted stream content in the player cannot
 * reach local media files even through a renderer bug.
 */
const PLAYER_PARTITION = 'nassau-player';

/**
 * Session-level network policy, applied identically to the default
 * session (main window) and the player session:
 * - a generic browser user-agent (no Electron/OS fingerprint, L6);
 * - every http(s) request (streams, HLS segments, logos, probes) is
 *   checked per hop: private/LAN targets are blocked unless the
 *   origin belongs to a user-added channel or playlist (so user LAN
 *   streams still play in the player, catalog private hosts stay
 *   blocked), and hostnames that resolve to private addresses are
 *   blocked (H1/M2);
 * - Set-Cookie headers are stripped so stream servers can't plant
 *   persistent identifiers (L7);
 * - downloads are denied outright (audit A11): Nassau's own pages
 *   never legitimately download files — web-section downloads live
 *   in their per-bookmark partitions with their own handler.
 */
function applySessionGuards(ses: Electron.Session): void {
  ses.setUserAgent(GENERIC_USER_AGENT);

  ses.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*'] },
    (details, callback) => {
      void (async () => {
        try {
          const parsed = new URL(details.url);
          if (!app.isPackaged) {
            const devUrl = process.env.VITE_DEV_SERVER_URL ?? 'http://127.0.0.1:5173';
            if (parsed.origin === new URL(devUrl).origin) {
              callback({ cancel: false });
              return;
            }
          }
          const hostname = parsed.hostname.toLowerCase();
          if (userStreamOrigins.has(parsed.origin)) {
            callback({ cancel: false });
            return;
          }
          if (isPrivateOrLocalHost(hostname)) {
            callback({ cancel: true });
            return;
          }
          // Main-process fetches (catalog/playlists/covers) already go
          // through the redirect-validating wrapper with its own DNS
          // policy; the session guard's DNS check applies to renderer
          // traffic (streams, segments, logos, probes).
          const fromRenderer =
            typeof details.webContentsId === 'number' && details.webContentsId >= 0;
          if (
            fromRenderer &&
            !hostname.includes(':') &&
            !/^\d+\.\d+\.\d+\.\d+$/.test(hostname)
          ) {
            if (await hostResolvesPrivate(hostname)) {
              callback({ cancel: true });
              return;
            }
          }
          callback({ cancel: false });
        } catch {
          callback({ cancel: true });
        }
      })();
    }
  );

  ses.webRequest.onHeadersReceived(
    { urls: ['http://*/*', 'https://*/*'] },
    (details, callback) => {
      const headers = { ...(details.responseHeaders ?? {}) };
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === 'set-cookie') delete headers[key];
      }
      callback({ responseHeaders: headers });
    }
  );

  ses.on('will-download', (event) => {
    event.preventDefault();
  });
}

function registerNetworkGuards(): void {
  const playerSession = session.fromPartition(PLAYER_PARTITION);
  applySessionGuards(session.defaultSession);
  applySessionGuards(playerSession);
  // The isolated preview/capture view gets the same policy on its
  // own session (audit A3): catalog streams stay off the LAN, user
  // channel origins stay reachable, cookies never stick, and the
  // nassau-media:// handler does not exist there either.
  const previewSession = session.fromPartition('nassau-preview');
  applySessionGuards(previewSession);
  previewSession.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(false);
  });
  previewSession.setPermissionCheckHandler(() => false);
  // Nassau needs no mic/camera/geolocation/notifications — deny all
  // on the default session. The player session additionally allows
  // fullscreen, but only for the player window's own contents (its
  // whole job; the deny-all handler previously also blocked the
  // player's HTML fullscreen with "Permissions check failed").
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(false);
  });
  session.defaultSession.setPermissionCheckHandler(() => false);
  const isPlayerContents = (contents: Electron.WebContents | null): boolean =>
    Boolean(
      contents && playerWindow && !playerWindow.isDestroyed() && contents === playerWindow.webContents
    );
  playerSession.setPermissionRequestHandler((contents, permission, callback) => {
    callback(permission === 'fullscreen' && isPlayerContents(contents));
  });
  playerSession.setPermissionCheckHandler(
    (contents, permission) => permission === 'fullscreen' && isPlayerContents(contents)
  );
}

function registerMediaProtocol(): void {
  const handleMedia = async (request: GlobalRequest): Promise<Response> => {
    try {
      const reqUrl = new URL(request.url);
      const requestedPath = reqUrl.searchParams.get('path');
      if (!requestedPath || !path.isAbsolute(requestedPath)) {
        return new Response('File not found', { status: 404 });
      }
      // Allowlist: Nassau cache dirs + main-side registered paths only.
      if (!isAllowedMediaPath(requestedPath, allowedMediaDirs(), registeredMediaPaths)) {
        return new Response('Forbidden', { status: 403 });
      }
      const filePath = canonicalPath(requestedPath);
      if (!fs.existsSync(filePath)) {
        return new Response('File not found', { status: 404 });
      }
      const ext = path.extname(filePath).toLowerCase();
      if (!(ext in MIME_MAP)) {
        return new Response('Unsupported media type', { status: 415 });
      }

      const stat = fs.statSync(filePath);
      if (!stat.isFile()) {
        return new Response('Not a file', { status: 400 });
      }

      const fileSize = stat.size;
      const mimeType = getMimeType(filePath);
      const rangeHeader = request.headers.get('range');

      if (rangeHeader) {
        const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
        if (match) {
          const start = match[1] ? Number.parseInt(match[1], 10) : 0;
          const end = match[2] ? Math.min(Number.parseInt(match[2], 10), fileSize - 1) : fileSize - 1;
          if (start >= fileSize || end < start) {
            return new Response('Range Not Satisfiable', {
              status: 416,
              headers: { 'Content-Range': `bytes */${fileSize}` },
            });
          }

          const chunkSize = end - start + 1;
          const nodeStream = fs.createReadStream(filePath, { start, end });
          const webStream = Readable.toWeb(nodeStream) as ReadableStream;
          return new Response(webStream, {
            status: 206,
            headers: {
              ...MEDIA_RESPONSE_HEADERS,
              'Content-Type': mimeType,
              'Content-Length': String(chunkSize),
              'Content-Range': `bytes ${start}-${end}/${fileSize}`,
              'Accept-Ranges': 'bytes',
              'Cache-Control': 'no-store',
            },
          });
        }
      }

      const nodeStream = fs.createReadStream(filePath);
      const webStream = Readable.toWeb(nodeStream) as ReadableStream;
      return new Response(webStream, {
        status: 200,
        headers: {
          ...MEDIA_RESPONSE_HEADERS,
          'Content-Type': mimeType,
          'Content-Length': String(fileSize),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
        },
      });
    } catch (error) {
      console.error('nassau-media protocol error:', error);
      return new Response('Internal media error', { status: 500 });
    }
  };
  // protocol.handle registers on the default session only: the
  // player partition and web-bookmark partitions have no
  // nassau-media handler at all (audit A16).
  protocol.handle('nassau-media', handleMedia);
  protocol.handle('foldex-media', handleMedia);
}

let mainWindow: BrowserWindow | null = null;
let playerWindow: BrowserWindow | null = null;
/** Round-3 manual reader window (Electron built-in PDF viewer). */
let manualWindow: BrowserWindow | null = null;

/**
 * Open a local PDF manual in a dedicated window using Chromium's
 * built-in PDF viewer (plugins: true). No preload, no Node, no
 * navigation away from the file; D-pad page flips arrive as
 * PageDown/PageUp input events from the main window's IPC.
 */
/** File URL of the manual the reader window currently shows (L-2/A8). */
let currentManualFileUrl: string | null = null;

function openManualWindow(manualPath: string): void {
  currentManualFileUrl = pathToFileURLString(manualPath);
  if (manualWindow && !manualWindow.isDestroyed()) {
    void manualWindow.loadFile(manualPath);
    manualWindow.show();
    manualWindow.focus();
    return;
  }
  manualWindow = new BrowserWindow({
    width: 1100,
    height: 800,
    title: 'Manual',
    autoHideMenuBar: true,
    webPreferences: {
      plugins: true,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      devTools: !app.isPackaged,
    },
  });
  manualWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // Only the opened manual itself may load (same-file page/fragment
  // navigation included); a PDF link to any other local file or URL
  // is refused (audit L-2/A8).
  const gateNavigation = (event: Electron.Event, url: string): void => {
    if (!currentManualFileUrl || !manualNavigationAllowed(url, currentManualFileUrl)) {
      event.preventDefault();
    }
  };
  manualWindow.webContents.on('will-navigate', gateNavigation);
  manualWindow.webContents.on('will-redirect', gateNavigation);
  manualWindow.on('closed', () => {
    manualWindow = null;
    currentManualFileUrl = null;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('nassau:manual-closed');
    }
  });
  void manualWindow.loadFile(manualPath);
}

/** file: URL for a local path, matching what loadFile navigates to. */
function pathToFileURLString(filePath: string): string {
  return pathToFileURL(filePath).toString();
}

interface PlayerPayload {
  streamUrl: string;
  title: string;
  subtitle?: string;
  language: string;
  /** Main-decided: true only for user-added channels (LAN allowed). */
  allowPrivateHosts?: boolean;
}

let pendingPlayerPayload: PlayerPayload | null = null;

function getIconPath(): string | undefined {
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.join(__dirname, '..', 'build', 'icon.png');
  return fs.existsSync(iconPath) ? iconPath : undefined;
}

/* --- App-icon variants --- */

/** Variant main currently has applied (window icon + launcher override). */
let currentIconVariant: IconVariant = 'classic';
/** Icon file most recently handed to setIcon (read-back for verification). */
let appliedIconPath: string | null = null;

function variantIconPath(variant: IconVariant): string | undefined {
  return (
    getVariantIconPath(variant, {
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      mainDir: __dirname,
    }) ?? getIconPath()
  );
}

function applyWindowIcon(variant: IconVariant): void {
  const iconPath = variantIconPath(variant);
  appliedIconPath = iconPath ?? null;
  if (!iconPath) return;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setIcon(iconPath);
  if (playerWindow && !playerWindow.isDestroyed()) playerWindow.setIcon(iconPath);
}

/**
 * Apply an icon variant everywhere it shows: the running windows'
 * taskbar icons (setIcon, instant) and the launcher/app-menu icon
 * (user-local desktop override; the default variant removes it).
 */
function applyIconVariant(rawVariant: unknown): IconVariant {
  const variant = normalizeIconVariant(rawVariant);
  currentIconVariant = variant;
  applyWindowIcon(variant);
  const result = applyDesktopOverride(variant, {
    variantIconPath: getVariantIconPath(variant, {
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      mainDir: __dirname,
    }),
    isPackaged: app.isPackaged,
    execPath: process.execPath,
  });
  if (!result.ok) {
    console.error('Launcher icon override failed (window icon still applied):', result.error);
  }
  return variant;
}

type AppPage = 'index.html' | 'player.html' | 'preview.html';

function loadRendererPage(win: BrowserWindow, page: AppPage): void {
  void loadAppPage(win.webContents, page);
}

function loadAppPage(wc: Electron.WebContents, page: AppPage): Promise<void> {
  const devUrl = process.env.VITE_DEV_SERVER_URL ?? 'http://127.0.0.1:5173';
  const distHtml = path.join(__dirname, '..', 'dist', page);

  if (!app.isPackaged && (!fs.existsSync(distHtml) || process.env.NODE_ENV === 'development')) {
    return wc.loadURL(`${devUrl}/${page}`);
  }
  return wc.loadFile(distHtml);
}

function isAppPageUrl(url: string, page: AppPage): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'file:') {
      // Exact bundled page only — not any local file with the same name.
      const distHtml = path.join(__dirname, '..', 'dist', page);
      return decodeURIComponent(parsed.pathname) === distHtml;
    }
    if (app.isPackaged) return false;
    const devUrl = process.env.VITE_DEV_SERVER_URL ?? 'http://127.0.0.1:5173';
    return parsed.origin === new URL(devUrl).origin && parsed.pathname === `/${page}`;
  } catch {
    return false;
  }
}

/**
 * Standard Electron hardening for both windows: no in-app navigation away
 * from the bundled page, no window.open popups (http/https links go to the
 * system browser instead), no webview embedding.
 */
/**
 * Open an http(s) URL in the system browser. Private/LAN targets
 * ask first (audit B10): a planted library item or link must not
 * silently land the user on a router/LAN admin page.
 */
async function openExternalConfirmed(url: string): Promise<boolean> {
  const parsed = parseHttpUrl(url);
  if (!parsed) return false;
  if (urlHostIsPrivateOrLocal(url)) {
    const approved = await confirmNative(
      'Open a local network address?',
      `This link points at ${cleanDisplayText(parsed.host, 200)}, an address on your local network.\n\n${cleanDisplayText(url, 500)}\n\nOpen it in your browser?`,
      'Open'
    );
    if (!approved) return false;
  }
  await shell.openExternal(url);
  return true;
}

function hardenWindow(win: BrowserWindow, page: 'index.html' | 'player.html'): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (parseHttpUrl(url)) void openExternalConfirmed(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (isAppPageUrl(url, page)) return;
    event.preventDefault();
    if (parseHttpUrl(url)) void openExternalConfirmed(url);
  });
  win.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
}

/**
 * The IPTV player lives in its own window so the main window stays browsable
 * while a channel plays. One player window is reused: opening another
 * channel switches its stream and brings it to front.
 */
function openPlayerWindow(payload: PlayerPayload): void {
  pendingPlayerPayload = payload;
  if (playerWindow && !playerWindow.isDestroyed()) {
    playerWindow.setTitle(payload.title);
    playerWindow.webContents.send('nassau:player-load', payload);
    if (playerWindow.isMinimized()) playerWindow.restore();
    playerWindow.show();
    playerWindow.focus();
    return;
  }
  playerWindow = new BrowserWindow({
    width: 960,
    height: 600,
    minWidth: 480,
    minHeight: 320,
    title: payload.title,
    icon: variantIconPath(currentIconVariant),
    backgroundColor: '#111111',
    webPreferences: {
      // Own in-memory session (audit A16): no shared storage/cache
      // with the main window and no nassau-media:// handler.
      partition: PLAYER_PARTITION,
      // Minimal player bridge: payload in, playback results out, close.
      // The player never gets launch/save/pick APIs.
      preload: path.join(__dirname, 'playerPreload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: !app.isPackaged,
    },
  });
  hardenWindow(playerWindow, 'player.html');
  // Fullscreen is a window state owned here (main-authoritative): the
  // player asks over IPC, and enter/leave events keep its UI in sync
  // however fullscreen changes (button, Esc, or the window manager).
  playerWindow.on('enter-full-screen', () => {
    playerWindow?.webContents.send('nassau:player-fullscreen-changed', true);
  });
  playerWindow.on('leave-full-screen', () => {
    playerWindow?.webContents.send('nassau:player-fullscreen-changed', false);
  });
  playerWindow.on('focus', () => {
    if (gameLaunch && !gameLaunch.pid && !gameLaunch.steamAppId) {
      gameLaunch = null;
    }
  });
  playerWindow.on('closed', () => {
    playerWindow = null;
    playerRemoteState = null;
    // Menu music paused for this stream resumes when the player goes
    // away (the renderer only clears its launch-pause flag, so a
    // manual pause still wins). No-op while quitting: the main
    // window is already gone by then.
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('nassau:player-closed');
    }
  });
  loadRendererPage(playerWindow, 'player.html');

  // TV mode: the player takes the whole TV. Back on the remote
  // leaves fullscreen first, then closes (existing routing).
  const inTvMode =
    tvModeActive();
  if (inTvMode) {
    playerWindow.once('ready-to-show', () => {
      if (playerWindow && !playerWindow.isDestroyed()) playerWindow.setFullScreen(true);
    });
  }
}

/* --- Embedded web view (Web sections) ---
 * A bookmarked site loads in a sandboxed WebContentsView laid over
 * the renderer's content area. The view has no preload and no bridge
 * to Nassau internals; navigation is confined to http/https inside
 * the view, popups and downloads are denied, and each bookmark gets
 * its own persistent session partition so site logins survive the
 * view being destroyed. Clicking away destroys the view outright —
 * nothing keeps running in the background.
 */
let webView: WebContentsView | null = null;
let webViewBookmarkId: string | null = null;
let webViewBookmarkTitle = '';
let webViewBounds: Electron.Rectangle = { x: 0, y: 0, width: 0, height: 0 };
let webViewDestroyedCount = 0;
/**
 * True while an app overlay (settings, modal, menu) needs the screen.
 * The native view paints over the renderer, so it is hidden — never
 * destroyed — and restored with its page state intact afterwards.
 */
let webViewOverlayHidden = false;
let webViewFullscreen = false;
let webViewPrevBounds: Electron.Rectangle | null = null;
let webViewPrevWindowFullscreen = false;
const hardenedWebPartitions = new Set<string>();

function webNavState(): {
  active: boolean;
  bookmarkId: string | null;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  title: string;
  /** Current page URL (http/https only; '' before first commit). */
  url: string;
  overlayHidden: boolean;
  destroyedCount: number;
} {
  const wc = webView?.webContents;
  const alive = Boolean(wc && !wc.isDestroyed());
  return {
    active: alive,
    bookmarkId: alive ? webViewBookmarkId : null,
    // Derived from the history index, not canGoBack(): in this
    // Electron build canGoBack() reported false with 2 entries
    // present (verified against renderer history.length).
    canGoBack: alive ? wc!.navigationHistory.getActiveIndex() > 0 : false,
    canGoForward: alive
      ? wc!.navigationHistory.getActiveIndex() < wc!.navigationHistory.length() - 1
      : false,
    loading: alive ? wc!.isLoading() : false,
    title: (alive ? wc!.getTitle() : '') || webViewBookmarkTitle,
    // Audit A6: the renderer shows the current host + scheme in the
    // web toolbar, so a redirect to a look-alike site is visible.
    // Only http/https URLs cross; anything else reports ''.
    url: alive && parseHttpUrl(wc!.getURL()) ? wc!.getURL() : '',
    overlayHidden: alive ? webViewOverlayHidden : false,
    destroyedCount: webViewDestroyedCount,
  };
}

function sendWebNavState(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('nassau:web-nav-state', webNavState());
  }
}

function applyWebViewBounds(): void {
  if (!webView || !mainWindow || mainWindow.isDestroyed()) return;
  if (webViewFullscreen) {
    const [width, height] = mainWindow.getContentSize();
    webView.setBounds({ x: 0, y: 0, width, height });
    return;
  }
  webView.setBounds(webViewBounds);
}

/**
 * Yield the screen to an app overlay without unloading the page:
 * setVisible(false) keeps the webContents (scroll, form state,
 * playing media) alive; the renderer underneath becomes visible and
 * clickable. Restoring re-shows the same view at the same bounds.
 */
function setWebViewOverlayHidden(hidden: boolean): boolean {
  webViewOverlayHidden = hidden;
  if (webView && !webView.webContents.isDestroyed()) {
    webView.setVisible(!hidden);
    if (!hidden) {
      applyWebViewBounds();
      webView.webContents.focus();
    } else if (mainWindow && !mainWindow.isDestroyed()) {
      // Keyboard input belongs to the overlay while it is up.
      mainWindow.webContents.focus();
    }
  }
  sendWebNavState();
  return webViewOverlayHidden;
}

function destroyWebView(): void {
  if (!webView) return;
  const view = webView;
  webView = null;
  webViewBookmarkId = null;
  webViewBookmarkTitle = '';
  if (webViewFullscreen && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setFullScreen(webViewPrevWindowFullscreen);
  }
  webViewFullscreen = false;
  webViewOverlayHidden = false;
  webViewPrevBounds = null;
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.contentView.removeChildView(view);
    } catch {
      // View already detached (window tearing down).
    }
  }
  if (!view.webContents.isDestroyed()) view.webContents.close();
  webViewDestroyedCount += 1;
  sendWebNavState();
}

/** Real Electron wiring for webSessionCleanup's wipe orchestration. */
function webSessionCleanupDeps(): WebSessionCleanupDeps {
  return {
    fromPartition: (partition) => session.fromPartition(partition),
    destroyViewForPartitions: (partitions) => {
      if (
        webViewBookmarkId &&
        partitions.includes(partitionForBookmark(webViewBookmarkId))
      ) {
        destroyWebView();
      }
    },
    logError: (message, error) => console.error(message, error),
  };
}

/**
 * Wipe partition dirs no live bookmark backs (pre-cleanup
 * leftovers, corrupt-state resets). Returns wipe success.
 */
async function sweepOrphanWebPartitions(): Promise<boolean> {
  const state = currentState();
  const liveIds = stateBookmarks(state)
    .map((b) => (typeof b.id === 'string' ? b.id : ''))
    .filter(Boolean);
  let dirNames: string[] = [];
  try {
    dirNames = fs.readdirSync(path.join(app.getPath('userData'), 'Partitions'));
  } catch {
    return true; // No partitions dir yet — nothing to sweep.
  }
  return wipeWebPartitions(
    orphanPartitions(dirNames, liveIds),
    webSessionCleanupDeps()
  );
}

/** Save paths reserved by in-flight downloads, so two simultaneous
 * same-name downloads cannot pick the same target. */
const reservedDownloads = new Set<string>();

function downloadsDir(): string {
  let dir: string;
  try {
    dir = app.getPath('downloads');
    // Without XDG user-dirs configured, Electron reports the home
    // directory itself; downloads still belong in ~/Downloads.
    if (path.resolve(dir) === path.resolve(os.homedir())) {
      dir = path.join(os.homedir(), 'Downloads');
    }
  } catch {
    dir = path.join(os.homedir(), 'Downloads');
  }
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    // If the folder cannot be created the download will fail and the
    // user gets the failure notice.
  }
  return dir;
}

function sendWebDownload(event: { status: 'completed' | 'failed'; filename: string }): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('nassau:web-download', event);
  }
}

function hardenWebSession(partition: string): void {
  if (hardenedWebPartitions.has(partition)) return;
  hardenedWebPartitions.add(partition);
  const ses = session.fromPartition(partition);
  // Present as the desktop Chrome this Chromium build actually is,
  // so video sites serve their normal format sets.
  ses.setUserAgent(chromeUserAgent(process.versions.chrome));
  // Sites get no mic/camera/geolocation/notifications. Fullscreen is
  // allowed for the embedded view only, so video sites can expand.
  ses.setPermissionRequestHandler((contents, permission, callback) => {
    callback(
      permission === 'fullscreen' &&
        Boolean(webView && !webView.webContents.isDestroyed() && contents === webView.webContents)
    );
  });
  ses.setPermissionCheckHandler(
    (contents, permission) =>
      permission === 'fullscreen' &&
      Boolean(
        contents && webView && !webView.webContents.isDestroyed() && contents === webView.webContents
      )
  );
  // Downloads save to the user's Downloads folder with a completion
  // notice. The filename is sanitized and collision-suffixed, so a
  // site can neither escape the folder nor overwrite existing files.
  // Executable/script types ask first (audit A10): a site must not
  // silently drop a runnable file into ~/Downloads.
  ses.on('will-download', (_event, item) => {
    const filename = sanitizeDownloadFilename(item.getFilename());
    const dir = downloadsDir();
    const target = uniqueDownloadPath(dir, filename, (candidate) => {
      if (reservedDownloads.has(candidate)) return true;
      try {
        // lstat, not existsSync: a planted broken symlink counts
        // as taken, so Chromium never writes through it to the
        // link target (second-pass hunt L6).
        fs.lstatSync(candidate);
        return true;
      } catch {
        return false;
      }
    });
    reservedDownloads.add(target);
    const save = () => {
      item.setSavePath(target);
      item.once('done', (_doneEvent, state) => {
        reservedDownloads.delete(target);
        sendWebDownload({
          status: state === 'completed' ? 'completed' : 'failed',
          filename: path.basename(target),
        });
      });
    };
    if (!isExecutableDownload(filename)) {
      save();
      return;
    }
    item.pause();
    void (async () => {
      const source = parseHttpUrl(item.getURL());
      const options: Electron.MessageBoxOptions = {
        type: 'warning',
        buttons: ['Download', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        title: 'Confirm download',
        message: 'Download a file that can run code?',
        detail:
          `${cleanDisplayText(path.basename(target), 200)}` +
          (source ? `\nFrom: ${cleanDisplayText(source.host, 200)}` : '') +
          '\n\nThis file type can run programs or install software when opened. ' +
          'Only download it if you trust the site and expected this file.',
      };
      let approved = false;
      try {
        // Through the dialog mutex: a site must not stack download
        // dialogs or race a provenance/trust dialog (second-pass).
        approved = await withDialogLock(async () => {
          const result =
            mainWindow && !mainWindow.isDestroyed()
              ? await dialog.showMessageBox(mainWindow, options)
              : await dialog.showMessageBox(options);
          return result.response === 0;
        });
      } catch {
        approved = false;
      }
      if (!approved) {
        reservedDownloads.delete(target);
        item.cancel();
        return;
      }
      save();
      item.resume();
    })();
  });
}

function openWebBookmark(tabId: unknown, bookmarkId: unknown): { ok: boolean; error?: string } {
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: 'No window.' };
  if (typeof tabId !== 'string' || typeof bookmarkId !== 'string') {
    return { ok: false, error: 'Invalid bookmark.' };
  }
  // Main-authoritative: the renderer sends ids only. The URL comes
  // from validated state and is re-checked here.
  const state = currentState();
  const tabs = Array.isArray(state?.tabs) ? (state.tabs as StateRecord[]) : [];
  const tab = tabs.find((t) => t.id === tabId);
  if (!tab || tab.kind !== 'web') return { ok: false, error: 'Not a web section.' };
  const bookmarks = Array.isArray(state?.webBookmarks)
    ? (state.webBookmarks as StateRecord[])
    : [];
  const bookmark = bookmarks.find((b) => b.id === bookmarkId && b.tabId === tabId);
  const url = bookmark ? validateWebUrl(bookmark.url) : null;
  if (!bookmark || !url) return { ok: false, error: 'Bookmark not found.' };

  destroyWebView();

  const partition = partitionForBookmark(bookmarkId);
  hardenWebSession(partition);

  const view = new WebContentsView({
    webPreferences: {
      partition,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      devTools: false,
      // No preload: web content gets no bridge to Nassau internals.
    },
  });
  webView = view;
  webViewBookmarkId = bookmarkId;
  webViewBookmarkTitle = typeof bookmark.title === 'string' ? bookmark.title : '';

  const wc = view.webContents;
  // Present as the underlying Chromium, not as Electron: several
  // sites gate features (or sign-in) on the Electron UA token.
  wc.setUserAgent(chromeUserAgent(process.versions.chrome));

  // Popups are denied: a bookmark opens one site in one view.
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
  // Navigation stays inside the view and on http/https.
  const guardNavigation = (event: Electron.Event, navUrl: string) => {
    if (navUrl === 'about:blank') return;
    if (!parseHttpUrl(navUrl)) event.preventDefault();
  };
  wc.on('will-navigate', guardNavigation);
  wc.on('will-redirect', guardNavigation);
  wc.on('did-start-loading', sendWebNavState);
  wc.on('did-stop-loading', sendWebNavState);
  wc.on('did-navigate', sendWebNavState);
  wc.on('did-navigate-in-page', sendWebNavState);
  wc.on('page-title-updated', sendWebNavState);
  wc.on('did-fail-load', sendWebNavState);
  wc.on('destroyed', () => {
    if (webView === view) {
      webView = null;
      webViewBookmarkId = null;
      webViewFullscreen = false;
    }
    sendWebNavState();
  });
  // HTML5 fullscreen (a video site's own fullscreen button): expand
  // the view over the whole window and take the window fullscreen.
  wc.on('enter-html-full-screen', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    webViewPrevBounds = { ...webViewBounds };
    webViewPrevWindowFullscreen = mainWindow.isFullScreen();
    webViewFullscreen = true;
    mainWindow.setFullScreen(true);
    applyWebViewBounds();
  });
  wc.on('leave-html-full-screen', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    webViewFullscreen = false;
    mainWindow.setFullScreen(webViewPrevWindowFullscreen);
    if (webViewPrevBounds) webViewBounds = webViewPrevBounds;
    webViewPrevBounds = null;
    applyWebViewBounds();
  });

  mainWindow.contentView.addChildView(view);
  applyWebViewBounds();
  // An overlay may already be up (e.g. a toast-triggered modal race);
  // honor it from the first frame.
  if (webViewOverlayHidden) view.setVisible(false);
  void wc.loadURL(url).catch(() => {
    // Load failures surface through did-fail-load / nav state.
  });
  wc.focus();
  sendWebNavState();
  return { ok: true };
}

/* --- Isolated IPTV preview/capture view (audit A3) ---
 * Hover previews and snapshot capture decode untrusted streams in
 * a sandboxed WebContentsView with a minimal bridge, never in the
 * privileged main renderer. Main resolves the channel from state
 * (renderer sends only the id), validates the stream policy, and
 * owns the view lifecycle: one preview at a time, captures
 * serialized, views destroyed on stop so no parser state lingers.
 */
interface StreamViewJob {
  view: WebContentsView;
  token: string;
  channelId: string;
  resolve: (result: { status: string; dataUrl?: string }) => void;
  timer: ReturnType<typeof setTimeout>;
}

let previewJob: StreamViewJob | null = null;
let previewBounds: Electron.Rectangle = { x: 0, y: 0, width: 0, height: 0 };
let previewOverlayHidden = false;
let captureJob: StreamViewJob | null = null;
let captureChain: Promise<unknown> = Promise.resolve();
let capturePending = 0;

function destroyStreamJob(
  job: StreamViewJob,
  result: { status: string; dataUrl?: string }
): void {
  clearTimeout(job.timer);
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.contentView.removeChildView(job.view);
    } catch {
      /* already detached */
    }
  }
  if (!job.view.webContents.isDestroyed()) job.view.webContents.close();
  job.resolve(result);
}

function stopPreview(status = 'stopped'): void {
  if (!previewJob) return;
  const job = previewJob;
  previewJob = null;
  destroyStreamJob(job, { status });
}

function createStreamView(): WebContentsView {
  const view = new WebContentsView({
    webPreferences: {
      partition: 'nassau-preview',
      preload: path.join(__dirname, 'previewPreload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      devTools: !app.isPackaged,
    },
  });
  // Couch-test fix: the view is visible before preview.html
  // paints; without this its default white background flashes
  // over the card on every hover start.
  view.setBackgroundColor('#000000');
  const wc = view.webContents;
  wc.setUserAgent(GENERIC_USER_AGENT);
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (event, url) => {
    if (!isAppPageUrl(url, 'preview.html')) event.preventDefault();
  });
  wc.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
  return view;
}

/** Resolve a channel's stream + LAN policy from main-side state. */
function channelStreamForPreview(
  channelId: unknown
): { streamUrl: string; allowPrivateHosts: boolean } | null {
  if (typeof channelId !== 'string' || !channelId) return null;
  const channel = stateItems(currentState()).find(
    (i) => i.id === channelId && i.sourceType === 'channel'
  );
  const streamUrl = typeof channel?.streamUrl === 'string' ? channel.streamUrl : '';
  if (!channel || !parseHttpUrl(streamUrl)) return null;
  const allowPrivateHosts = channel.channelOrigin === 'user';
  if (!allowPrivateHosts && urlHostIsPrivateOrLocal(streamUrl)) return null;
  return { streamUrl, allowPrivateHosts };
}

async function startPreview(
  channelId: unknown,
  liveLabel: unknown,
  connectingLabel: unknown
): Promise<{ status: string }> {
  if (!mainWindow || mainWindow.isDestroyed()) return { status: 'failed' };
  const target = channelStreamForPreview(channelId);
  if (!target) return { status: 'failed' };
  stopPreview('superseded');
  const view = createStreamView();
  const token = crypto.randomBytes(12).toString('hex');
  const result = new Promise<{ status: string; dataUrl?: string }>((resolve) => {
    const timer = setTimeout(() => {
      if (previewJob?.token === token) stopPreview('failed');
    }, 20_000);
    previewJob = {
      view,
      token,
      channelId: channelId as string,
      resolve,
      timer,
    };
  });
  view.setBounds(previewBounds);
  // Visible from the start: Chromium will not start muted
  // playback in a hidden WebContentsView (harness-verified), so
  // the page itself shows the connecting pill over black until
  // the stream plays.
  view.setVisible(!previewOverlayHidden);
  mainWindow.contentView.addChildView(view);
  try {
    await loadAppPage(view.webContents, 'preview.html');
  } catch {
    if (previewJob?.token === token) stopPreview('failed');
    return result;
  }
  if (previewJob?.token !== token) return result;
  view.webContents.send('nassau:preview-load', {
    token,
    mode: 'preview',
    streamUrl: target.streamUrl,
    allowPrivateHosts: target.allowPrivateHosts,
    liveLabel: cleanDisplayText(liveLabel, 60),
    connectingLabel: cleanDisplayText(connectingLabel, 60),
  });
  return result;
}

function captureSnapshotIsolated(
  channelId: unknown
): Promise<{ status: string; dataUrl?: string }> {
  // Bounded queue (second-pass hunt): each capture can hold the
  // chain for 16 s, so an unbounded queue is a renderer DoS lever.
  if (capturePending >= 8) return Promise.resolve({ status: 'failed' });
  capturePending += 1;
  const run = captureChain.then(async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return { status: 'failed' };
    const target = channelStreamForPreview(channelId);
    if (!target) return { status: 'failed' };
    const view = createStreamView();
    const token = crypto.randomBytes(12).toString('hex');
    const result = new Promise<{ status: string; dataUrl?: string }>((resolve) => {
      const timer = setTimeout(() => {
        if (captureJob?.token === token) {
          const job = captureJob;
          captureJob = null;
          destroyStreamJob(job, { status: 'failed' });
        }
      }, 16_000);
      captureJob = { view, token, channelId: channelId as string, resolve, timer };
    });
    view.setBounds({ x: 0, y: 0, width: 320, height: 180 });
    view.setVisible(false);
    mainWindow.contentView.addChildView(view);
    try {
      await loadAppPage(view.webContents, 'preview.html');
    } catch {
      if (captureJob?.token === token) {
        const job = captureJob;
        captureJob = null;
        destroyStreamJob(job, { status: 'failed' });
      }
      return result;
    }
    if (captureJob?.token !== token) return result;
    view.webContents.send('nassau:preview-load', {
      token,
      mode: 'capture',
      streamUrl: target.streamUrl,
      allowPrivateHosts: target.allowPrivateHosts,
      liveLabel: '',
      connectingLabel: '',
    });
    return result;
  });
  captureChain = run.then(
    () => undefined,
    () => undefined
  );
  return run.finally(() => {
    capturePending -= 1;
  });
}

/** Report from the isolated preview/capture page. */
function handlePreviewReport(
  event: Electron.IpcMainEvent,
  raw: unknown
): void {
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame) return;
  if (!isAppPageUrl(frame.url, 'preview.html')) return;
  if (!raw || typeof raw !== 'object') return;
  const report = raw as Record<string, unknown>;
  const token = typeof report.token === 'string' ? report.token : '';
  const ok = report.ok === true;

  if (previewJob && token === previewJob.token && event.sender === previewJob.view.webContents) {
    if (ok) {
      // Live: reveal the view over the card art and settle the
      // start call. The view keeps playing until preview-stop.
      const job = previewJob;
      clearTimeout(job.timer);
      if (!previewOverlayHidden) job.view.setVisible(true);
      job.resolve({ status: 'live' });
    } else {
      stopPreview('failed');
    }
    return;
  }
  if (captureJob && token === captureJob.token && event.sender === captureJob.view.webContents) {
    const job = captureJob;
    captureJob = null;
    const dataUrl =
      ok && typeof report.dataUrl === 'string' ? report.dataUrl : undefined;
    // Validate the frame before it reaches snapshot storage:
    // JPEG data URL, bounded size, real JPEG magic bytes.
    let valid = false;
    if (dataUrl && dataUrl.startsWith('data:image/jpeg;base64,')) {
      const base64 = dataUrl.slice('data:image/jpeg;base64,'.length);
      if (base64.length <= 3_000_000) {
        const bytes = Buffer.from(base64, 'base64');
        valid =
          bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
      }
    }
    destroyStreamJob(job, {
      status: valid ? 'live' : 'failed',
      dataUrl: valid ? dataUrl : undefined,
    });
  }
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 960,
    minHeight: 620,
    title: 'Nassau',
    icon: variantIconPath(currentIconVariant),
    backgroundColor: '#1e1e1e',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: !app.isPackaged,
    },
  });
  hardenWindow(win, 'index.html');

  Menu.setApplicationMenu(null);

  mainWindow = win;
  // Nassau back in front ends the game handoff while it is
  // focused (routing treats focused Nassau as never quiet).
  // Tracked games stay tracked across focus so Back can still
  // close them when their window comes front again; untracked
  // launches (no pid/Steam app to validate) end here.
  win.on('focus', () => {
    if (gameLaunch && !gameLaunch.pid && !gameLaunch.steamAppId) {
      gameLaunch = null;
    }
  });
  // Keep the embedded web view glued to the content area (and to the
  // full window while a site is in HTML5 fullscreen).
  win.on('resize', applyWebViewBounds);
  win.on('closed', () => {
    destroyWebView();
    mainWindow = null;
    if (playerWindow && !playerWindow.isDestroyed()) playerWindow.close();
  });

  loadRendererPage(win, 'index.html');

  // TV mode persists across restarts: a profile saved with TV mode on
  // comes back fullscreen in the 10-foot layout.
  const bootDisplay = (currentState()?.display ?? {}) as Record<string, unknown>;
  if (bootDisplay.tvMode === true) {
    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) win.setFullScreen(true);
    });
  }

  return win;
}

const LAUNCH_WATCH_MS = 2000;

interface SpawnWatchResult {
  ok: boolean;
  message: string;
  /** Child pid (also its process-group id: detached spawn). */
  pid?: number;
}

/**
 * Spawn detached, but watch the first moments: a spawn error or a nonzero
 * exit within the watch window means the launch failed and should be
 * reported instead of silently looking like nothing happened. The pid
 * is retained by callers so a launched game can be closed later, and
 * onExit fires whenever the child eventually exits.
 */
function spawnWatched(
  cmd: string,
  args: string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    onExit?: (pid: number) => void;
  },
  displayName: string,
  successMessage: string
): Promise<SpawnWatchResult> {
  return new Promise((resolve) => {
    let settled = false;
    const child = spawn(cmd, args, {
      cwd: options.cwd,
      env: options.env,
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    const pid = child.pid;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ ok: true, message: successMessage, pid });
    }, LAUNCH_WATCH_MS);
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, message: `Couldn't start ${displayName}: ${error.message}` });
    });
    child.on('exit', (code) => {
      if (pid) options.onExit?.(pid);
      if (settled || code === 0 || code === null) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ok: false,
        message: `${displayName} exited immediately (code ${code}) — the game didn't start. Check the emulator command in the item editor.`,
      });
    });
  });
}

function friendlyCommandName(parts: string[]): string {
  const base = path.basename(parts[0] ?? '');
  if (base === 'flatpak' && parts[1] === 'run' && parts[2]) {
    return parts[2].split('.').pop() ?? parts[2];
  }
  return base || 'emulator';
}

/* --- IPC sender validation ---
 * Privileged handlers answer only the main window; player handlers only
 * the player window. A compromised renderer in one window can't reach the
 * other window's APIs.
 */
function isMainSender(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): boolean {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || !mainWindow || win !== mainWindow || mainWindow.isDestroyed()) return false;
  // Main frame only, on the bundled page (audit A13): a subframe —
  // should one ever exist — never inherits the bridge's authority.
  const frame = event.senderFrame;
  return Boolean(frame && frame === event.sender.mainFrame && isAppPageUrl(frame.url, 'index.html'));
}

function isPlayerSender(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): boolean {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || !playerWindow || win !== playerWindow || playerWindow.isDestroyed()) return false;
  const frame = event.senderFrame;
  return Boolean(frame && frame === event.sender.mainFrame && isAppPageUrl(frame.url, 'player.html'));
}

type IpcHandler = (
  event: Electron.IpcMainInvokeEvent,
  ...args: any[]
) => unknown;

function handleMain(channel: string, fallback: unknown, handler: IpcHandler): void {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!isMainSender(event)) return fallback;
    try {
      return await handler(event, ...args);
    } catch (error) {
      // Malformed IPC payloads fail clean with the channel fallback
      // instead of an unhandled rejection (audit A12). Payloads are
      // never logged — they can carry credentials.
      console.error(`IPC ${channel} failed (${error instanceof Error ? error.name : 'error'})`);
      return fallback;
    }
  });
}

function handlePlayer(channel: string, fallback: unknown, handler: IpcHandler): void {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!isPlayerSender(event)) return fallback;
    try {
      return await handler(event, ...args);
    } catch (error) {
      console.error(`IPC ${channel} failed (${error instanceof Error ? error.name : 'error'})`);
      return fallback;
    }
  });
}

/**
 * Native dialogs serialize through one mutex (audit A12): a renderer
 * loop cannot stack modal dialogs, and a confirm dialog can never
 * race a file picker into ambiguity about which the user answered.
 */
let dialogChain: Promise<unknown> = Promise.resolve();
function withDialogLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = dialogChain.then(fn, fn);
  dialogChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

/** Native file/folder picker, serialized through the dialog mutex. */
function showOpenDialogLocked(
  options: Electron.OpenDialogOptions
): Promise<Electron.OpenDialogReturnValue> {
  return withDialogLock(() =>
    mainWindow && !mainWindow.isDestroyed()
      ? dialog.showOpenDialog(mainWindow, options)
      : dialog.showOpenDialog(options)
  );
}

/* --- Cache cleanup (orphaned snapshots/covers, extracted-ROM LRU cap) --- */

const EXTRACTED_ROMS_CAP_BYTES = 2 * 1024 * 1024 * 1024;
const SNAPSHOTS_CAP_BYTES = 256 * 1024 * 1024;
const COVERS_CAP_BYTES = 512 * 1024 * 1024;
const CLEANUP_GRACE_MS = 60_000;

/** Evict oldest files in a flat cache dir until it fits the cap (keeps `keep`). */
function enforceFlatDirCap(dir: string, capBytes: number, keep: Set<string>): number {
  let removed = 0;
  try {
    const files = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => {
        const full = path.join(dir, e.name);
        const stat = fs.statSync(full);
        return { full, size: stat.size, mtime: stat.mtimeMs };
      });
    let total = files.reduce((sum, f) => sum + f.size, 0);
    const evictable = files
      .filter((f) => !keep.has(canonicalPath(f.full)))
      .sort((a, b) => a.mtime - b.mtime);
    for (const file of evictable) {
      if (total <= capBytes) break;
      fs.rmSync(file.full, { force: true });
      total -= file.size;
      removed += 1;
    }
  } catch {
    /* dir may not exist yet */
  }
  return removed;
}

function dirSizeBytes(dir: string): number {
  let total = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) {
        try {
          total += fs.statSync(full).size;
        } catch {
          /* ignore */
        }
      }
    }
  }
  return total;
}

function newestMtimeMs(dir: string): number {
  let newest = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    try {
      newest = Math.max(newest, fs.statSync(current).mtimeMs);
    } catch {
      continue;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) stack.push(path.join(current, entry.name));
    }
  }
  return newest;
}

interface CleanupPayload {
  snapshotKeys: string[];
  coverPaths: string[];
  extractedPaths: string[];
}

function cleanupCaches(payload: CleanupPayload): {
  ok: boolean;
  removedSnapshots: number;
  removedCovers: number;
  evictedExtractedDirs: number;
} {
  const now = Date.now();
  let removedSnapshots = 0;
  let removedCovers = 0;
  let evictedExtractedDirs = 0;

  // Snapshots: drop frames for channels no longer in the library.
  const keepKeys = new Set(payload.snapshotKeys.filter((k) => /^[a-f0-9]{16,64}$/.test(k)));
  const snapshotsDir = getIptvSnapshotsDir();
  try {
    for (const entry of fs.readdirSync(snapshotsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.jpg')) continue;
      const key = entry.name.slice(0, -4);
      if (keepKeys.has(key)) continue;
      const full = path.join(snapshotsDir, entry.name);
      if (now - fs.statSync(full).mtimeMs < CLEANUP_GRACE_MS) continue;
      fs.rmSync(full, { force: true });
      removedSnapshots += 1;
    }
  } catch {
    /* dir may not exist yet */
  }

  // Covers: drop cached art no library entry references anymore.
  const coverDir = getCoverCacheDir();
  const keepCovers = new Set(
    payload.coverPaths
      .filter((p) => typeof p === 'string' && path.isAbsolute(p))
      .map((p) => canonicalPath(p))
      .filter((p) => isPathWithinDir(p, coverDir))
  );
  try {
    for (const entry of fs.readdirSync(coverDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const full = path.join(coverDir, entry.name);
      if (keepCovers.has(canonicalPath(full))) continue;
      if (now - fs.statSync(full).mtimeMs < CLEANUP_GRACE_MS) continue;
      fs.rmSync(full, { force: true });
      removedCovers += 1;
    }
  } catch {
    /* dir may not exist yet */
  }

  // Retention caps: snapshots and covers stay bounded even when every
  // file is still referenced (oldest unreferenced go first, then the
  // oldest overall beyond the cap).
  removedSnapshots += enforceFlatDirCap(
    snapshotsDir,
    SNAPSHOTS_CAP_BYTES,
    new Set(
      [...keepKeys].map((k) => canonicalPath(path.join(snapshotsDir, `${k}.jpg`)))
    )
  );
  removedCovers += enforceFlatDirCap(coverDir, COVERS_CAP_BYTES, keepCovers);

  // Extracted ROMs: LRU cap. Hash dirs still referenced by library items
  // are protected; the oldest unreferenced dirs go first.
  const extractedRoot = getExtractedRomsDir();
  const protectedDirs = new Set<string>();
  for (const p of payload.extractedPaths) {
    if (typeof p !== 'string' || !path.isAbsolute(p)) continue;
    const canonical = canonicalPath(p);
    if (!isPathWithinDir(canonical, extractedRoot)) continue;
    const rel = path.relative(canonicalPath(extractedRoot), canonical);
    const top = rel.split(path.sep)[0];
    if (top) protectedDirs.add(path.join(canonicalPath(extractedRoot), top));
  }
  try {
    const dirs = fs
      .readdirSync(extractedRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => {
        const full = path.join(extractedRoot, e.name);
        return { full, size: dirSizeBytes(full), mtime: newestMtimeMs(full) };
      });
    let total = dirs.reduce((sum, d) => sum + d.size, 0);
    const evictable = dirs
      .filter((d) => !protectedDirs.has(canonicalPath(d.full)))
      .sort((a, b) => a.mtime - b.mtime);
    for (const dir of evictable) {
      if (total <= EXTRACTED_ROMS_CAP_BYTES) break;
      if (now - dir.mtime < CLEANUP_GRACE_MS) continue;
      fs.rmSync(dir.full, { recursive: true, force: true });
      total -= dir.size;
      evictedExtractedDirs += 1;
    }
  } catch {
    /* dir may not exist yet */
  }

  return { ok: true, removedSnapshots, removedCovers, evictedExtractedDirs };
}

/* --- State ownership: validation, credential encryption, user hosts --- */

type StateRecord = Record<string, unknown>;

/** Last validated state (decrypted form). Launches read items from here. */
let lastValidatedState: StateRecord | null = null;

const ENC_PREFIX = 'enc:v1:';

let encryptionReady = false;

async function initEncryption(): Promise<void> {
  try {
    encryptionReady =
      (await safeStorage.isAsyncEncryptionAvailable()) &&
      safeStorage.getSelectedStorageBackend() !== 'basic_text';
    if (encryptionReady) {
      // Probe a real round-trip: a locked keyring reports
      // available but throws on encrypt, which must not take
      // every state save down with it (second-pass hunt).
      const probe = safeStorage.encryptString('nassau-encryption-probe');
      encryptionReady =
        safeStorage.decryptString(probe) === 'nassau-encryption-probe';
    }
  } catch {
    encryptionReady = false;
  }
}

function encryptionAvailable(): boolean {
  return encryptionReady;
}

/** Encrypt, or null when the keyring fails mid-session. */
function encryptSecret(plain: string): string | null {
  try {
    return ENC_PREFIX + safeStorage.encryptString(plain).toString('base64');
  } catch {
    encryptionReady = false;
    return null;
  }
}

function decryptSecret(value: string): string | null {
  try {
    return safeStorage.decryptString(Buffer.from(value.slice(ENC_PREFIX.length), 'base64'));
  } catch {
    return null;
  }
}

/**
 * Stream and logo URLs can carry paid-IPTV credentials in userinfo,
 * query params, or path segments (Xtream `/live/user/pass/…`). Rather
 * than detecting credential shapes — the path style evaded detection
 * (audit B4) — every stream/logo URL is encrypted at rest whenever a
 * keyring exists; the enc:v1: round-trip handles arbitrary URLs.
 */

function stateItems(state: StateRecord | null): StateRecord[] {
  if (!state || !Array.isArray(state.items)) return [];
  return state.items.filter(
    (i): i is StateRecord => typeof i === 'object' && i !== null
  );
}

function rebuildUserStreamHosts(state: StateRecord | null): void {
  userStreamOrigins.clear();
  for (const item of stateItems(state)) {
    if (item.sourceType !== 'channel' || item.channelOrigin !== 'user') continue;
    registerUserStreamHost(item.streamUrl);
    registerUserStreamHost(item.logoUrl);
  }
}

/** Decrypt encrypted stream/logo URLs in a freshly parsed state. */
function decryptStateSecrets(parsed: unknown): void {
  if (!parsed || typeof parsed !== 'object') return;
  const items = (parsed as StateRecord).items;
  if (!Array.isArray(items)) return;
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as StateRecord;
    for (const field of ['streamUrl', 'logoUrl'] as const) {
      const value = rec[field];
      if (typeof value === 'string' && value.startsWith(ENC_PREFIX)) {
        const plain = decryptSecret(value);
        if (plain) rec[field] = plain;
        else delete rec[field];
      }
    }
  }
}

/** Encrypt stream/logo URLs for writing (0600 fallback when no keyring). */
function encryptStateSecrets(state: StateRecord): StateRecord {
  const copy: StateRecord = { ...state, items: stateItems(state).map((i) => ({ ...i })) };
  if (encryptionAvailable()) {
    for (const item of stateItems(copy)) {
      if (typeof item.streamUrl === 'string' && item.streamUrl) {
        item.streamUrl = encryptSecret(item.streamUrl) ?? item.streamUrl;
      }
      if (typeof item.logoUrl === 'string' && item.logoUrl.startsWith('http')) {
        item.logoUrl = encryptSecret(item.logoUrl) ?? item.logoUrl;
      }
    }
  }
  /* Achievement API keys: main-held secrets ride the disk copy
     only — enc:v1: blobs with a keyring, plaintext on the 0600
     state file without one (the IPTV credential fallback). The
     renderer-facing state carries only raKeySet/steamKeySet. */
  const ds = (copy.detailSettings ?? {}) as StateRecord;
  const diskSettings: StateRecord = { ...ds };
  delete diskSettings.raKeySet;
  delete diskSettings.steamKeySet;
  if (detailKeys.ra) {
    const enc = encryptionAvailable() ? encryptSecret(detailKeys.ra) : null;
    if (enc) diskSettings.raApiKeyEnc = enc;
    else diskSettings.raApiKey = detailKeys.ra;
  }
  if (detailKeys.steam) {
    const enc = encryptionAvailable() ? encryptSecret(detailKeys.steam) : null;
    if (enc) diskSettings.steamApiKeyEnc = enc;
    else diskSettings.steamApiKey = detailKeys.steam;
  }
  copy.detailSettings = diskSettings;
  return copy;
}

/**
 * Achievement API keys held by main only. Extracted from state at
 * load (decrypting enc:v1: blobs), stripped from every
 * renderer-facing state, written back authoritatively on save.
 * Never logged, never sent to the renderer.
 */
const detailKeys: { ra: string | null; steam: string | null } = { ra: null, steam: null };

function extractDetailKeys(state: StateRecord): void {
  const ds = (state.detailSettings ?? {}) as StateRecord;
  const read = (enc: unknown, plain: unknown): string | null => {
    if (typeof enc === 'string' && enc.startsWith(ENC_PREFIX)) {
      return decryptSecret(enc);
    }
    return typeof plain === 'string' && plain.length > 0 ? plain : null;
  };
  detailKeys.ra = read(ds.raApiKeyEnc, ds.raApiKey);
  detailKeys.steam = read(ds.steamApiKeyEnc, ds.steamApiKey);
  const safe: StateRecord = {};
  if (typeof ds.raUsername === 'string') safe.raUsername = ds.raUsername;
  if (typeof ds.steamId === 'string') safe.steamId = ds.steamId;
  safe.raKeySet = detailKeys.ra !== null;
  safe.steamKeySet = detailKeys.steam !== null;
  state.detailSettings = safe;
}

/**
 * Cache a remote https image (metadata art, achievement icon) in
 * the cover cache and return its local path (audit B19): the
 * renderer and persisted state only ever hold local paths, never
 * remote image URLs. Bytes go through the same public-https,
 * redirect-validated, size-capped fetch as covers and are stored
 * only when the magic bytes sniff as a real image. Returns
 * undefined on any failure — the art simply does not show.
 */
async function cacheRemoteArt(url: string): Promise<string | undefined> {
  const parsed = parseHttpUrl(url);
  if (!parsed || parsed.protocol !== 'https:') return undefined;
  const key = `art:${url}`;
  // storeCoverBytes names files sha1(key)[..16] + ext; an existing
  // file under any image extension is a cache hit, no refetch.
  const hash = crypto.createHash('sha1').update(key).digest('hex').slice(0, 16);
  for (const ext of ['.jpg', '.png', '.webp', '.gif', '.ico']) {
    const candidate = path.join(getCoverCacheDir(), `${hash}${ext}`);
    try {
      const head = readFilePrefixSync(candidate, 65536);
      if (head && head.length > 0 && imageWithinDimensionCap(head)) {
        registerMediaPath(candidate);
        return candidate;
      }
    } catch {
      /* not cached under this extension */
    }
  }
  const bytes = await downloadImageBytes(url);
  if (!bytes || bytes.length < 32) return undefined;
  const type = sniffImageType(bytes);
  if (!type || !imageWithinDimensionCap(bytes)) return undefined;
  const stored = storeCoverBytes(bytes, key, webCoverExtension(type));
  registerMediaPath(stored);
  return stored;
}

/**
 * Replace every remote achievement icon with its cached local path
 * (dropping icons that fail or come from non-provider hosts).
 * Deduplicated by URL, bounded concurrency: a 500-row schema must
 * not open 500 sockets, and repeat fetches hit the disk cache.
 */
async function cacheAchievementIcons(data: AchievementData): Promise<AchievementData> {
  const remote = [
    ...new Set(
      data.rows
        .map((row) => row.iconUrl)
        .filter((url): url is string => typeof url === 'string' && url.startsWith('https://'))
    ),
  ];
  if (remote.length === 0) return data;
  const local = new Map<string, string | undefined>();
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < remote.length) {
      const url = remote[next];
      next += 1;
      local.set(
        url,
        isAllowedAchievementIconUrl(url) ? await cacheRemoteArt(url) : undefined
      );
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(8, remote.length) }, () => worker())
  );
  return {
    ...data,
    rows: data.rows.map((row) => {
      if (!row.iconUrl || !row.iconUrl.startsWith('https://')) return row;
      const cached = local.get(row.iconUrl);
      const { iconUrl: _dropped, ...rest } = row;
      return cached ? { ...rest, iconUrl: cached } : rest;
    }),
  };
}

/** Persist a fetched achievements payload (+ RA match) on its item. */
function persistAchievementCache(itemId: string, data: AchievementData): void {
  const state = currentState();
  if (!state) return;
  const item = stateItems(state).find((i) => i.id === itemId);
  if (!item) return;
  item.achievementCache = data as unknown as StateRecord;
  if (data.raGameId) item.raGameId = data.raGameId;
  void saveStateToDisk(state);
}


/**
 * One-time profile migration from the pre-rename Foldex profile
 * (~/.config/foldex). Runs before any state load: if Nassau has no
 * state file yet but a Foldex state file exists, copy the Foldex
 * profile data across (state, IPTV health + catalog, snapshots,
 * cover cache, extracted ROMs, Proton prefixes, trusted launchers)
 * so libraries, favorites, and settings carry over. The legacy
 * profile is copied, never moved or deleted, so a rollback to
 * Foldex still works.
 */
function migrateLegacyProfile(): void {
  try {
    const userData = app.getPath('userData');
    const legacyDir = path.join(app.getPath('appData'), 'foldex');
    const legacyState = path.join(legacyDir, 'foldex-state.json');
    if (fs.existsSync(getStateFilePath()) || !fs.existsSync(legacyState)) return;
    ensurePrivateDir(userData);
    const copyFile = (from: string, to: string): void => {
      if (!fs.existsSync(to) && fs.existsSync(from)) {
        fs.copyFileSync(from, to);
        chmodPrivateFile(to);
      }
    };
    const copyDir = (from: string, to: string): void => {
      if (!fs.existsSync(from) || fs.existsSync(to)) return;
      ensurePrivateDir(to);
      for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
        const src = path.join(from, entry.name);
        const dst = path.join(to, entry.name);
        if (entry.isDirectory()) copyDir(src, dst);
        else if (entry.isFile()) copyFile(src, dst);
      }
    };
    copyFile(legacyState, getStateFilePath());
    for (const name of [
      'iptv-health.json',
      'iptv-catalog.m3u',
      'iptv-catalog-meta.json',
      'trusted-launchers.json',
      'cover-misses.json',
    ]) {
      copyFile(path.join(legacyDir, name), path.join(userData, name));
    }
    for (const name of ['iptv-snapshots', 'cover-cache', 'extracted-roms', 'proton-prefixes']) {
      copyDir(path.join(legacyDir, name), path.join(userData, name));
    }
    // Legacy extracted-ROM cache under ~/.cache/foldex (older builds).
    copyDir(
      path.join(os.homedir(), '.cache', 'foldex', 'extracted-roms'),
      path.join(userData, 'extracted-roms')
    );
    console.log('Migrated Foldex profile data to Nassau profile.');
  } catch (error) {
    console.error('Foldex profile migration failed (starting fresh):', error);
  }
}

/**
 * Boot-time state load — the only disk read of state. After boot,
 * load-state serves the in-memory validated state, so a renderer
 * save can never re-register paths by reloading (audit A1).
 */
function loadStateFromDisk(): StateRecord | null {
  const statePath = getStateFilePath();
  // Provenance registry: seed once from the boot state on upgrade
  // (existing libraries keep working), then trust only the registry.
  let seedRegistry = false;
  if (!mediaRegistryLoaded) {
    mediaRegistryLoaded = true;
    seedRegistry = !loadMediaRegistry();
  }
  try {
    if (!fs.existsSync(statePath)) {
      if (seedRegistry) {
        // Fresh profile: create the (empty) registry so later boots
        // never seed from a renderer-written state file.
        scheduleMediaRegistryFlush();
        flushMediaRegistry();
      }
      return null;
    }
    // Size gate before parse (B13): an oversize state file takes
    // the corrupt path — backed up, fresh start — without being
    // read into memory.
    const stateText = readTextFileWithinCapSync(statePath, MAX_STATE_FILE_BYTES);
    if (stateText === null) {
      const backup = `${statePath}.corrupt-${Date.now()}`;
      try {
        fs.renameSync(statePath, backup);
        chmodPrivateFile(backup);
      } catch {
        /* best effort */
      }
      console.error('Nassau state file is oversize or unreadable; backed up and starting fresh.');
      if (seedRegistry) {
        scheduleMediaRegistryFlush();
        flushMediaRegistry();
      }
      return null;
    }
    const parsed: unknown = JSON.parse(stateText);
    decryptStateSecrets(parsed);
    const validated = validateState(parsed, getCoverCacheDir());
    if (!validated) {
      // Structurally broken or hostile state: keep a copy for the user
      // to inspect, then start fresh instead of white-screening (L1).
      const backup = `${statePath}.corrupt-${Date.now()}`;
      try {
        fs.renameSync(statePath, backup);
        chmodPrivateFile(backup);
      } catch {
        /* best effort */
      }
      console.error('Nassau state failed validation; backed up and starting fresh.');
      if (seedRegistry) {
        scheduleMediaRegistryFlush();
        flushMediaRegistry();
      }
      return null;
    }
    chmodPrivateFile(statePath);
    extractDetailKeys(validated);
    lastValidatedState = validated;
    rebuildUserStreamHosts(validated);
    if (seedRegistry) {
      // One-time migration seed: the library on disk at upgrade was
      // built through dialogs/scans under the old model. From here
      // on, only main-side registration adds provenance.
      registerMediaPathsFromValue(validated);
      flushMediaRegistry();
    } else {
      // Prune provenance for paths no longer in the library, so a
      // deleted item's files stop being servable after restart.
      const inState = collectMediaPathsFromValue(validated);
      let pruned = false;
      for (const registered of [...registeredMediaPaths]) {
        if (!inState.has(registered)) {
          registeredMediaPaths.delete(registered);
          pruned = true;
        }
      }
      if (pruned) {
        scheduleMediaRegistryFlush();
        flushMediaRegistry();
      }
    }
    return validated;
  } catch (error) {
    console.error('Failed to load Nassau state:', error);
    return null;
  }
}

let saveStateChain: Promise<unknown> = Promise.resolve();

/**
 * Saves serialize: provenance diffing and native confirm dialogs
 * must see a stable previous state, and concurrent renderer saves
 * must not race the diff.
 */
function saveStateToDisk(
  incoming: unknown
): Promise<{ ok: boolean; error?: string }> {
  const run = saveStateChain.then(() => saveStateToDiskInner(incoming));
  saveStateChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

async function saveStateToDiskInner(
  incoming: unknown
): Promise<{ ok: boolean; error?: string }> {
  // Payload size cap before validation work (audit A12): a real
  // library state is a few MB; 32 MiB is generous headroom.
  try {
    const approxBytes = JSON.stringify(incoming)?.length ?? 0;
    if (approxBytes > 32 * 1024 * 1024) {
      return { ok: false, error: 'State is too large; keeping the last good save.' };
    }
  } catch {
    return { ok: false, error: 'State failed validation; keeping the last good save.' };
  }
  const validated = validateState(incoming, getCoverCacheDir());
  if (!validated) {
    return { ok: false, error: 'State failed validation; keeping the last good save.' };
  }
  // Provenance gate (audit A1): new/changed access-granting fields
  // (local paths, private-host URLs) that main never vouched for
  // need the user's native say-so, or they revert. Normal flows —
  // dialog picks, scans, resolvers, playlist fetches, edits to
  // existing items — never prompt.
  {
    const changes = findUnprovenancedChanges(lastValidatedState, validated, {
      isPathProvenanced,
      isStreamProvenanced: (url) => fetchedPlaylistStreamUrls.has(url),
      isPrivateUrl: (url) => urlHostIsPrivateOrLocal(url),
    });
    const toAsk = [];
    for (const change of changes) {
      if (declinedProvenanceIds.has(change.id)) change.revert();
      else toAsk.push(change);
    }
    if (toAsk.length > 0) {
      let approved = false;
      if (provenancePromptCount < PROVENANCE_PROMPT_BUDGET) {
        provenancePromptCount += 1;
        const lines = toAsk
          .slice(0, 12)
          .map((c) => `${c.label}: ${cleanDisplayText(c.value, 300)}`)
          .join('\n');
        const more =
          toAsk.length > 12 ? `\n…and ${toAsk.length - 12} more` : '';
        approved = await confirmNative(
          'Allow access to new files or local addresses?',
          `Nassau is being asked to add these to your library:\n\n${lines}${more}\n\nOnly allow this if you just added them yourself.`,
          'Allow'
        );
      }
      if (approved) {
        for (const change of toAsk) {
          for (const p of change.registerPaths) registerMediaPath(p);
          if (change.kind === 'private-url') {
            fetchedPlaylistStreamUrls.add(change.value);
          }
        }
        flushMediaRegistry();
      } else {
        for (const change of toAsk) {
          declinedProvenanceIds.add(change.id);
          change.revert();
        }
      }
    }
  }
  // Web-cover triggers ride the save path (bookmark add/edit are
  // renderer state changes): diff against the previous validated
  // state. A URL change invalidates the old cover here in main too,
  // so a stale renderer save cannot resurrect it.
  const prevBookmarks = new Map<string, StateRecord>();
  const prevList = Array.isArray(lastValidatedState?.webBookmarks)
    ? (lastValidatedState.webBookmarks as StateRecord[])
    : [];
  for (const b of prevList) {
    if (typeof b.id === 'string') prevBookmarks.set(b.id, b);
  }
  const webCoverTriggers: { id: string; url: string }[] = [];
  const nextList = Array.isArray(validated.webBookmarks)
    ? (validated.webBookmarks as StateRecord[])
    : [];
  // Bookmarks that disappeared in this save (delete, section
  // delete, validation drop) lose their stored site logins too.
  const removedPartitions = removedBookmarkPartitions(
    prevBookmarks.keys(),
    nextList
      .map((b) => (typeof b.id === 'string' ? b.id : ''))
      .filter(Boolean)
  );
  for (const b of nextList) {
    if (typeof b.id !== 'string' || typeof b.url !== 'string') continue;
    const prev = prevBookmarks.get(b.id);
    if (!prev) {
      webCoverTriggers.push({ id: b.id, url: b.url });
    } else if (prev.url !== b.url) {
      delete b.coverPath;
      delete b.coverCheckedAt;
      webCoverTriggers.push({ id: b.id, url: b.url });
    } else {
      // Cover fields are main-authoritative (like TV Remote pairings):
      // a renderer save racing a just-finished fetch must not drop a
      // cover main already stored. Same-URL saves never legitimately
      // clear them — clearing happens only on URL change, above.
      if (typeof prev.coverPath === 'string' && typeof b.coverPath !== 'string') {
        b.coverPath = prev.coverPath;
      }
      if (typeof prev.coverCheckedAt === 'number' && typeof b.coverCheckedAt !== 'number') {
        b.coverCheckedAt = prev.coverCheckedAt;
      }
    }
  }
  // TV Remote pairings are main-authoritative: a renderer save must
  // never resurrect a revoked device or drop a fresh pairing.
  validated.tvRemote = authoritativeTvRemote();
  // Same for the portal restore token: only main writes it.
  validated.tvRemoteSystem = authoritativeTvRemoteSystem();
  // Achievement keys are main-held: the renderer-facing state gets
  // only the *KeySet booleans; encryptStateSecrets re-attaches the
  // stored secret form to the disk copy.
  {
    const ds = (validated.detailSettings ?? {}) as StateRecord;
    const safe: StateRecord = { raKeySet: detailKeys.ra !== null, steamKeySet: detailKeys.steam !== null };
    if (typeof ds.raUsername === 'string') safe.raUsername = ds.raUsername;
    if (typeof ds.steamId === 'string') safe.steamId = ds.steamId;
    validated.detailSettings = safe;
  }
  try {
    // Note: saving state does not register new media paths beyond
    // the provenance gate above. Paths enter the allowlist only via
    // dialogs/resolvers/fetches/approvals (main-side).
    writePrivateFileSync(
      getStateFilePath(),
      JSON.stringify(encryptStateSecrets(validated), null, 2)
    );
    flushMediaRegistry();
    lastValidatedState = validated;
    rebuildUserStreamHosts(validated);
    // Keep the window/launcher icon in step with the saved choice
    // (covers state written by any path, not just the picker IPC).
    const savedVariant = (validated.display as StateRecord | undefined)?.iconVariant;
    if (normalizeIconVariant(savedVariant) !== currentIconVariant) {
      applyIconVariant(savedVariant);
    }
    // Fire-and-forget: cover fetches for added/URL-changed bookmarks
    // (consent + negative-cache checks happen in the queue runner).
    for (const trigger of webCoverTriggers) {
      queueWebCoverFetch(trigger.id, trigger.url);
    }
    // Fire-and-forget: wipe stored site data for bookmarks this
    // save removed. The save already succeeded — a wipe failure
    // logs and leaves the privacy-clear sweep as the retry path,
    // never resurrecting the bookmark by failing the save.
    if (removedPartitions.length > 0) {
      void wipeWebPartitions(removedPartitions, webSessionCleanupDeps());
    }
    return { ok: true };
  } catch (error) {
    console.error('Failed to save Nassau state:', error);
    return { ok: false, error: 'Could not write the state file.' };
  }
}

function currentState(): StateRecord | null {
  return lastValidatedState ?? loadStateFromDisk();
}

/* --- Web-bookmark cover fetching (TV-mode card art) --- */

/**
 * Bounded-concurrency queue: bookmark add/edit saves and renderer
 * backfill requests enqueue jobs; at most two fetches run at once.
 * A job re-reads state before fetching (bookmark may have been
 * edited/removed meanwhile) and again before applying its result.
 * The consent gate is checked per job with library semantics; a
 * closed gate drops the job WITHOUT stamping coverCheckedAt, so
 * enabling consent later backfills. A no-cover outcome stamps
 * coverCheckedAt (30-day negative cache).
 */
const WEB_COVER_CONCURRENCY = 2;
const webCoverQueue: { id: string; url: string }[] = [];
const webCoverQueuedIds = new Set<string>();
let webCoverActive = 0;

function queueWebCoverFetch(id: string, url: string): void {
  if (webCoverQueuedIds.has(id)) return;
  webCoverQueuedIds.add(id);
  webCoverQueue.push({ id, url });
  pumpWebCoverQueue();
}

function pumpWebCoverQueue(): void {
  while (webCoverActive < WEB_COVER_CONCURRENCY && webCoverQueue.length > 0) {
    const job = webCoverQueue.shift() as { id: string; url: string };
    webCoverActive += 1;
    void runWebCoverJob(job).finally(() => {
      webCoverActive -= 1;
      webCoverQueuedIds.delete(job.id);
      pumpWebCoverQueue();
    });
  }
}

function stateBookmarks(state: StateRecord | null): StateRecord[] {
  return Array.isArray(state?.webBookmarks) ? (state.webBookmarks as StateRecord[]) : [];
}

async function runWebCoverJob(job: { id: string; url: string }): Promise<void> {
  try {
    const state = currentState();
    if (!state) return;
    if (!coverAutoFetchAllowed(state.display as StateRecord | undefined)) return;
    const bookmark = stateBookmarks(state).find((b) => b.id === job.id);
    if (!bookmark || bookmark.url !== job.url) return;
    if (!webCoverNeedsFetch(bookmark, Date.now())) return;

    const result = await fetchWebCover(job.url, {
      fetchHtml: fetchPageHtml,
      fetchImageBytes: downloadImageBytes,
      storeCover: (bytes, type) =>
        storeCoverBytes(bytes, `webcover:${job.url}`, webCoverExtension(type)),
    });

    // Apply only if the bookmark still points at the fetched URL.
    const fresh = currentState();
    if (!fresh) return;
    const target = stateBookmarks(fresh).find((b) => b.id === job.id);
    if (!target || target.url !== job.url) return;
    const now = Date.now();
    const updatedBookmarks = stateBookmarks(fresh).map((b) => {
      if (b.id !== job.id) return b;
      if ('coverPath' in result) {
        return { ...b, coverPath: result.coverPath, coverCheckedAt: now };
      }
      const next: StateRecord = { ...b, coverCheckedAt: now };
      delete next.coverPath;
      return next;
    });
    const saved = await saveStateToDisk({ ...fresh, webBookmarks: updatedBookmarks });
    if (!saved.ok) return;
    if ('coverPath' in result) registerMediaPath(result.coverPath);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('nassau:web-covers-updated', [
        {
          id: job.id,
          url: job.url,
          ...('coverPath' in result ? { coverPath: result.coverPath } : {}),
          coverCheckedAt: now,
        },
      ]);
    }
  } catch (error) {
    console.error('Web cover fetch failed:', error);
  }
}

/** Enqueue fetches for every bookmark lacking a fresh cover check. */
function backfillWebCovers(): number {
  const state = currentState();
  if (!state) return 0;
  if (!coverAutoFetchAllowed(state.display as StateRecord | undefined)) return 0;
  const now = Date.now();
  let queued = 0;
  for (const b of stateBookmarks(state)) {
    if (typeof b.id !== 'string' || typeof b.url !== 'string') continue;
    if (!webCoverNeedsFetch(b, now)) continue;
    queueWebCoverFetch(b.id, b.url);
    queued += 1;
  }
  return queued;
}

/* --- Health map storage (validated; encrypted when a keyring exists) --- */

function loadHealthFromDisk(): Record<string, { ok: boolean; checkedAt: number }> {
  try {
    const healthPath = getIptvHealthPath();
    if (!fs.existsSync(healthPath)) return {};
    // Size gate before parse (B13): oversize = corrupt = empty map.
    const healthText = readTextFileWithinCapSync(healthPath, MAX_SMALL_JSON_FILE_BYTES);
    if (healthText === null) return {};
    const parsed: unknown = JSON.parse(healthText);
    chmodPrivateFile(healthPath);
    if (
      parsed &&
      typeof parsed === 'object' &&
      (typeof (parsed as StateRecord).nassauHealthEnc === 'string' ||
        typeof (parsed as StateRecord).foldexHealthEnc === 'string')
    ) {
      const plain = decryptSecret(
        ENC_PREFIX +
          (((parsed as StateRecord).nassauHealthEnc as string) ??
            ((parsed as StateRecord).foldexHealthEnc as string))
      );
      if (!plain) return {};
      return validateHealthMap(JSON.parse(plain) as unknown);
    }
    return validateHealthMap(parsed);
  } catch {
    return {};
  }
}

function saveHealthToDisk(map: unknown): { ok: boolean } {
  try {
    const validated = validateHealthMap(map);
    const encBlob = encryptionAvailable()
      ? encryptSecret(JSON.stringify(validated))
      : null;
    if (encBlob) {
      const enc = encBlob.slice(ENC_PREFIX.length);
      writePrivateFileSync(getIptvHealthPath(), JSON.stringify({ nassauHealthEnc: enc }));
    } else {
      writePrivateFileSync(getIptvHealthPath(), JSON.stringify(validated));
    }
    return { ok: true };
  } catch (error) {
    console.error('Failed to save IPTV health map:', error);
    return { ok: false };
  }
}

/* --- Trusted-launcher registry (H2/L15) --- */

interface TrustEntry {
  label: string;
  approvedAt: number;
}

function trustFilePath(): string {
  return path.join(app.getPath('userData'), 'trusted-launchers.json');
}

function loadTrustRegistry(): Record<string, TrustEntry> {
  try {
    // Size gate before parse (B13): oversize = no registry (every
    // launcher re-confirms, the safe direction).
    const trustText = readTextFileWithinCapSync(trustFilePath(), MAX_SMALL_JSON_FILE_BYTES);
    if (trustText === null) return {};
    const parsed: unknown = JSON.parse(trustText);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, TrustEntry>;
    }
  } catch {
    // no registry yet
  }
  return {};
}

function saveTrustRegistry(registry: Record<string, TrustEntry>): void {
  try {
    writePrivateFileSync(trustFilePath(), JSON.stringify(registry, null, 2));
  } catch {
    /* best effort */
  }
}

/**
 * Fingerprint a binary by content (SHA-256) so any replacement —
 * including same-size swaps with restored mtimes (audit B3) —
 * re-triggers confirmation. Hashes are cached per session keyed by
 * realpath+inode+size+mtime+ctime; ctime cannot be restored with
 * utimes, so an in-place same-size swap still rehashes.
 */
const fingerprintCache = new Map<string, string>();

function binaryFingerprint(filePath: string): string {
  try {
    const real = fs.realpathSync(filePath);
    const stat = fs.statSync(real);
    const cacheKey = `${real}:${stat.ino}:${stat.size}:${Math.round(stat.mtimeMs)}:${Math.round(stat.ctimeMs)}`;
    const cached = fingerprintCache.get(cacheKey);
    if (cached) return cached;
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(real, 'r');
    try {
      const buffer = Buffer.alloc(1024 * 1024);
      let read = 0;
      while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
        hash.update(buffer.subarray(0, read));
      }
    } finally {
      fs.closeSync(fd);
    }
    const fingerprint = `${real}:sha256:${hash.digest('hex')}`;
    fingerprintCache.set(cacheKey, fingerprint);
    return fingerprint;
  } catch {
    return filePath;
  }
}

/**
 * Trust key for a launch argv. Every token that names an existing
 * file is bound by content fingerprint, not just argv[0]: an
 * interpreter wrapper (`python3 /home/u/emu.py`, `java -jar x.jar`,
 * a RetroArch core path) must re-prompt when the script/core it
 * runs is replaced, exactly like a replaced binary (audit B3).
 */
function fingerprintFileToken(token: string): string {
  // `--core=/path`, `-L/path`-style joined forms, and relative
  // paths that name an existing file bind by content too
  // (second-pass hunt L1), not just bare absolute tokens.
  const eq = token.indexOf('=');
  if (eq > 0 && token.startsWith('-')) {
    const value = token.slice(eq + 1);
    const bound = fingerprintFileToken(value);
    return bound === value ? token : `${token.slice(0, eq + 1)}${bound}`;
  }
  // Joined short-flag form: -L/path/to/core.so
  const joined = /^(-[A-Za-z])(\/.+)$/.exec(token);
  if (joined) {
    const bound = fingerprintFileToken(joined[2]);
    return bound === joined[2] ? token : `${joined[1]}${bound}`;
  }
  const candidate = path.isAbsolute(token) ? token : path.resolve(token);
  try {
    if (fs.statSync(candidate).isFile()) {
      return `file:${binaryFingerprint(candidate)}`;
    }
  } catch {
    /* not a file token; bind the literal string */
  }
  return token;
}

function trustKeyForArgv(
  argv: string[],
  envTokens: string[] = [],
  target?: string
): string {
  const parts = argv.map((token, index) =>
    index === 0 ? binaryFingerprint(token) : fingerprintFileToken(token)
  );
  // Structured key: env assignments and the bound target can never
  // collide with literal argv tokens (second-pass hunt L1/M3).
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        argv: parts,
        env: envTokens,
        target: target ? binaryFingerprint(target) : null,
      })
    )
    .digest('hex');
}

function isTrustedLaunch(
  argv: string[],
  envTokens: string[] = [],
  target?: string
): boolean {
  return Boolean(loadTrustRegistry()[trustKeyForArgv(argv, envTokens, target)]);
}

/**
 * Exe trust binds the program file, the runner binary, and the
 * extra arguments (audit B3) — editing any of them re-prompts.
 */
function trustKeyForExe(
  target: string,
  runner: string,
  runnerBin: string,
  extraArgs: string[]
): string {
  const parts = [
    binaryFingerprint(target),
    binaryFingerprint(runnerBin),
    runner,
    ...extraArgs.map((token) => fingerprintFileToken(token)),
  ];
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function isTrustedExeLaunch(key: string): boolean {
  return Boolean(loadTrustRegistry()[key]);
}

function recordTrustedExeLaunch(key: string, label: string): void {
  const registry = loadTrustRegistry();
  registry[key] = { label, approvedAt: Date.now() };
  saveTrustRegistry(registry);
}

function recordTrustedLaunch(
  argv: string[],
  label: string,
  envTokens: string[] = [],
  target?: string
): void {
  const registry = loadTrustRegistry();
  registry[trustKeyForArgv(argv, envTokens, target)] = {
    label,
    approvedAt: Date.now(),
  };
  saveTrustRegistry(registry);
}

/**
 * Native confirm dialog — the trust boundary a compromised
 * renderer cannot cross. Serialized through the dialog mutex,
 * Cancel is the default, and callers pass pre-sanitized text.
 */
async function confirmNative(
  message: string,
  detail: string,
  approveLabel = 'Allow'
): Promise<boolean> {
  return withDialogLock(async () => {
    const options: Electron.MessageBoxOptions = {
      type: 'question',
      buttons: [approveLabel, 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      title: 'Confirm',
      message: cleanDisplayText(message, 300),
      detail,
    };
    const result =
      mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showMessageBox(mainWindow, options)
        : await dialog.showMessageBox(options);
    return result.response === 0;
  });
}

async function confirmLaunch(message: string, detail: string): Promise<boolean> {
  return confirmNative(message, detail, 'Launch');
}

/* --- Main-authoritative launching (H3) --- */

interface LaunchResult {
  ok: boolean;
  message: string;
  updatedTargetPath?: string;
  updatedLaunchArgs?: string;
  /** Direct-spawn tracking for the game handoff (Back closes it). */
  pid?: number;
  startTime?: string;
  program?: string;
  /** Cmdline needles identifying the launch after a re-exec
   * (target path, Flatpak app id) — see findGroupRepresentative. */
  needles?: string[];
  generation?: number;
}

function sanitizedSpawnEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  // Loader/runtime injection vectors never reach spawned programs.
  for (const key of Object.keys(env)) {
    if (
      key.startsWith('LD_') ||
      key.startsWith('DYLD_') ||
      key === 'ELECTRON_RUN_AS_NODE' ||
      key === 'NODE_OPTIONS'
    ) {
      delete env[key];
    }
  }
  return env;
}

function statFile(filePath: string): fs.Stats | null {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() ? stat : null;
  } catch {
    return null;
  }
}

/** Resolve argv[0] to an absolute executable; refuses relative/unknown programs. */
function resolveArgvProgram(argv: string[]): string[] | null {
  if (argv.length === 0) return null;
  const program = argv[0];
  if (path.isAbsolute(program)) {
    const stat = statFile(program);
    if (!stat || (stat.mode & 0o111) === 0) return null;
    return argv;
  }
  if (program.includes('/')) return null;
  const resolved = resolveSystemProgram(program);
  if (!resolved) return null;
  return [resolved, ...argv.slice(1)];
}

async function launchEmulatorTarget(
  target: string,
  item: StateRecord,
  defaults: Record<string, string>,
  fullscreen: boolean,
  fallbackCommand?: string
): Promise<LaunchResult> {
  const title = cleanDisplayText(item.title, 200) || 'This item';
  if (!statFile(target)) {
    return { ok: false, message: `"${title}" points at a file that no longer exists.` };
  }

  let command: string | null = null;
  let trust: 'system' | 'user' | 'custom' = 'custom';
  let commandPath = '';
  let displayName = 'emulator';
  let fromDetection = false;

  const resolved = resolveEmulatorLaunch(target, defaults, { fullscreen });
  if (resolved) {
    command = resolved.command;
    trust = resolved.trust;
    commandPath = resolved.commandPath;
    displayName = resolved.emulatorName;
    fromDetection = true;
  } else {
    const stored =
      (typeof item.launchArgs === 'string' && item.launchArgs.trim()) ||
      fallbackCommand?.trim() ||
      '';
    if (stored) {
      command = stored;
      const classified = classifyStoredCommand(stored);
      if (classified) {
        trust = classified.trust;
        commandPath = classified.commandPath;
        displayName = classified.emulatorName;
        // A command Nassau itself generated carries scan-time
        // template flags; rebuild it with the current fullscreen
        // choice so TV launches actually request fullscreen.
        // Custom commands run verbatim.
        const rebuilt = rebuildStoredLaunchCommand(stored, target, fullscreen);
        if (rebuilt) command = rebuilt;
      }
    }
  }

  if (!command) {
    return {
      ok: false,
      message: `No emulator is connected to "${title}" yet. Edit the item to pick an emulator, or re-check emulators in Settings.`,
    };
  }

  const parsedArgv = splitCommandArgs(command);
  if (!parsedArgv || parsedArgv.length === 0) {
    return {
      ok: false,
      message: `The launch command for "${title}" couldn't be read. Edit the item to fix it.`,
    };
  }
  // Trust and spawning bind the real program, not an `env` wrapper
  // (audit B3): unwrap env + assignments, refuse loader-hijacking
  // assignments outright, and fold the rest into the trust key.
  const unwrapped = unwrapEnvArgv(parsedArgv);
  const dangerousNames = [
    ...new Set([
      ...unwrapped.assignments
        .filter((a) => isDangerousEnvAssignment(a.name))
        .map((a) => a.name),
      // flatpak/bwrap/systemd-run --env/--setenv shapes and bare
      // NAME=value tokens anywhere in the command.
      ...findDangerousEnvTokens(parsedArgv),
    ]),
  ];
  if (dangerousNames.length > 0) {
    return {
      ok: false,
      message: `The launch command for "${title}" sets ${dangerousNames.join(', ')}, which can hijack how programs load. Nassau won't run it. Edit the item to remove that setting.`,
    };
  }
  const argv = resolveArgvProgram(unwrapped.argv);
  if (!argv) {
    return {
      ok: false,
      message: `The emulator program for "${title}" wasn't found on this machine.`,
    };
  }
  const assignmentTokens = [
    ...(unwrapped.ignoreEnvironment ? ['-i'] : []),
    ...unwrapped.unset.map((name) => `--unset=${name}`),
    ...unwrapped.assignments.map((a) => `${a.name}=${a.value}`),
  ];
  // Custom commands bind the game file itself (second-pass hunt
  // M3): approving `python3 emu.py` once must not authorize it
  // against any later target. Detected emulators stay per-program.
  const trustTarget = trust === 'custom' ? target : undefined;
  const spawnEnv = sanitizedSpawnEnv(
    Object.fromEntries(unwrapped.assignments.map((a) => [a.name, a.value]))
  );
  if (unwrapped.ignoreEnvironment) {
    // env -i: only the assignments (plus loader-sanitized basics the
    // program needs to start) survive.
    for (const key of Object.keys(spawnEnv)) {
      if (!unwrapped.assignments.some((a) => a.name === key) && key !== 'PATH' && key !== 'HOME') {
        delete spawnEnv[key];
      }
    }
  }
  for (const name of unwrapped.unset) delete spawnEnv[name];
  if (displayName === 'emulator') displayName = friendlyCommandName(argv);
  if (!commandPath || unwrapped.wrapped) commandPath = argv[0];

  if (trust !== 'system' && !isTrustedLaunch(argv, assignmentTokens, trustTarget)) {
    const where =
      trust === 'user'
        ? 'This emulator was found in a home folder, not installed system-wide.'
        : 'This is a custom launch command.';
    const envLine =
      assignmentTokens.length > 0
        ? `\nEnvironment: ${formatArgvForDialog(assignmentTokens)}`
        : '';
    const approved = await confirmLaunch(
      `Launch "${title}" with ${displayName}?`,
      `${where}\n\nProgram: ${cleanDisplayText(commandPath, 500)}\nCommand: ${formatArgvForDialog(argv)}${envLine}\nGame file: ${cleanDisplayText(target, 500)}\n\nNassau will remember this exact program. If the program file changes, Nassau will ask again.`
    );
    if (!approved) return { ok: false, message: 'Launch cancelled.' };
    recordTrustedLaunch(argv, `${displayName} (${commandPath})`, assignmentTokens, trustTarget);
  }

  /* MAME takes a set name, not a file path: `mame <set>` run from
     the set's folder so its rompath finds the set. */
  const isMame = path.basename(argv[0]).toLowerCase() === 'mame';
  const mameArgv = isMame ? buildMameArgv(argv, target, fullscreen) : null;
  if (isMame && !mameArgv) {
    return {
      ok: false,
      message: `The file name for "${title}" isn't a valid MAME set name, so Nassau won't pass it to MAME. Rename the set file to its MAME set name (letters, numbers, dashes).`,
    };
  }
  const spawnArgv = mameArgv ?? argv;

  const generation = ++gameLaunchGeneration;
  const result = await spawnWatched(
    spawnArgv[0],
    isMame ? spawnArgv.slice(1) : [...spawnArgv.slice(1), target],
    {
      cwd: isMame ? path.dirname(target) : undefined,
      env: spawnEnv,
      onExit: (pid) => {
        if (gameLaunch?.generation === generation && gameLaunch.pid === pid) {
          endGameLaunch();
        }
      },
    },
    displayName,
    `Launched ${title} with ${displayName}`
  );
  const entry = result.pid ? readProcEntry(result.pid) : null;
  return {
    ...result,
    updatedLaunchArgs: fromDetection ? command : undefined,
    startTime: entry?.startTime,
    program: argv[0],
    needles: launchNeedles(argv, target),
    generation,
  };
}

async function launchExeTarget(item: StateRecord, target: string): Promise<LaunchResult> {
  const title = cleanDisplayText(item.title, 200) || 'This item';
  if (!statFile(target)) {
    return { ok: false, message: `"${title}" points at a file that no longer exists.` };
  }
  const extraArgs =
    typeof item.launchArgs === 'string' && item.launchArgs.trim()
      ? splitCommandArgs(item.launchArgs.trim())
      : [];
  if (extraArgs === null) {
    return {
      ok: false,
      message: `The extra arguments for "${title}" couldn't be read. Edit the item to fix them.`,
    };
  }

  const runner = item.exeRunner === 'proton' ? 'proton' : 'wine';
  let argv: string[];
  let displayName: string;
  let env: NodeJS.ProcessEnv;

  if (runner === 'proton') {
    const installed = detectProtonVersions();
    const wanted = typeof item.protonDir === 'string' ? item.protonDir : '';
    const chosen = wanted
      ? installed.find((p) => p.protonDir === wanted || binaryFingerprint(p.protonDir) === binaryFingerprint(wanted))
      : installed[0];
    if (!chosen) {
      return {
        ok: false,
        message: wanted
          ? 'The Proton version saved for this item was not found. Edit the item to pick an installed Proton.'
          : 'No Steam Proton version found on this machine. Switch to Wine or install Proton via Steam.',
      };
    }
    const protonScript = path.join(chosen.protonDir, 'proton');
    if (!statFile(protonScript)) {
      return { ok: false, message: 'The selected Proton install looks incomplete.' };
    }
    const safePrefixName = protonPrefixName(String(item.id ?? 'default'));
    const prefixDir = ensurePrivateDir(
      path.join(getProtonPrefixesDir(), safePrefixName)
    );
    argv = [protonScript, 'run', target, ...extraArgs];
    displayName = chosen.name;
    env = sanitizedSpawnEnv({
      STEAM_COMPAT_DATA_PATH: prefixDir,
      STEAM_COMPAT_CLIENT_INSTALL_PATH: chosen.steamRoot,
      SteamAppId: '0',
      SteamGameId: '0',
    });
  } else {
    const wineBin = resolveSystemProgram('wine');
    if (!wineBin) {
      return {
        ok: false,
        message: 'Wine is not installed on this machine. Install Wine or switch this item to Proton.',
      };
    }
    argv = [wineBin, target, ...extraArgs];
    displayName = 'Wine';
    env = sanitizedSpawnEnv();
  }

  // First launch of a Windows program asks once (L15): the .exe runs
  // with the user's full account inside Wine/Proton.
  const exeTrustKey = trustKeyForExe(target, runner, argv[0], extraArgs);
  if (!isTrustedExeLaunch(exeTrustKey)) {
    const approved = await confirmLaunch(
      `Run "${title}" with ${displayName}?`,
      `Windows program: ${cleanDisplayText(target, 500)}\nRunner: ${cleanDisplayText(argv[0], 500)}\nArguments: ${formatArgvForDialog(extraArgs)}\n\nNassau will remember this exact file, runner, and arguments. If any of them changes, Nassau will ask again.`
    );
    if (!approved) return { ok: false, message: 'Launch cancelled.' };
    recordTrustedExeLaunch(exeTrustKey, `${title} (${target})`);
  }

  const generation = ++gameLaunchGeneration;
  const result = await spawnWatched(
    argv[0],
    argv.slice(1),
    {
      cwd: path.dirname(target),
      env,
      onExit: (pid) => {
        if (gameLaunch?.generation === generation && gameLaunch.pid === pid) {
          endGameLaunch();
        }
      },
    },
    displayName,
    runner === 'proton'
      ? `Launched ${title} with ${displayName} (no Steam needed)`
      : `Launched ${title} via Wine`
  );
  const entry = result.pid ? readProcEntry(result.pid) : null;
  return {
    ...result,
    startTime: entry?.startTime,
    program: argv[0],
    needles: launchNeedles(argv, target),
    generation,
  };
}

/**
 * Launch a Steam game silently (`steam -silent steam://…`) so a
 * cold Steam start goes to the tray instead of opening its main
 * window. Falls back to the system steam:// handler when no steam
 * binary resolves or the spawn fails; a fallback failure throws
 * into the caller's existing error path.
 */
async function launchSteamGame(appId: string): Promise<void> {
  const binary =
    resolveSystemProgram('steam') ??
    (statFile('/usr/bin/steam') ? '/usr/bin/steam' : null);
  const plan = chooseSteamLaunch(appId, binary);
  if (!plan) throw new Error('invalid Steam app id');
  if (plan.kind === 'spawn') {
    const spawned = await new Promise<boolean>((resolve) => {
      const child = spawn(plan.binary, plan.args, {
        detached: true,
        stdio: 'ignore',
        env: sanitizedSpawnEnv(),
      });
      child.unref();
      child.once('spawn', () => resolve(true));
      child.once('error', () => resolve(false));
    });
    if (spawned) return;
  }
  await shell.openExternal(plan.kind === 'external' ? plan.url : plan.args[1]);
}

async function launchItemById(itemId: unknown): Promise<LaunchResult> {
  if (typeof itemId !== 'string' || !itemId) {
    return { ok: false, message: 'Invalid launch request.' };
  }
  const state = currentState();
  const item = stateItems(state).find((i) => i.id === itemId);
  if (!item) {
    return { ok: false, message: 'That item is no longer in your library.' };
  }
  const title = cleanDisplayText(item.title, 200) || 'This item';
  const sourceType = typeof item.sourceType === 'string' ? item.sourceType : 'custom';
  if (sourceType === 'channel') {
    return { ok: false, message: 'Use the channel card to play this channel.' };
  }
  const target = typeof item.targetPath === 'string' ? item.targetPath.trim() : '';
  if (!target) {
    return {
      ok: false,
      message: `"${title}" has no file/command linked yet. Edit the item to attach a file, ROM, .exe, or Steam ID.`,
    };
  }
  const defaults =
    state && typeof state.emulatorDefaults === 'object' && state.emulatorDefaults !== null
      ? (state.emulatorDefaults as Record<string, string>)
      : {};
  // TV launches always ask emulators for fullscreen (couch use);
  // the desktop toggle keeps governing desktop launches. Steam and
  // .exe games get no injected args — their own saved display
  // setting decides, with per-item launchArgs as the override.
  const fullscreen = state?.launchFullscreen === true || tvModeActive();

  try {
    if (sourceType === 'steam' || target.startsWith('steam://')) {
      const appId = steamAppIdForTarget(target);
      const url = appId ? steamRunUrl(appId) : null;
      if (!url) {
        return { ok: false, message: `"${title}" doesn't have a valid Steam game ID.` };
      }
      await launchSteamGame(appId ?? '');
      gameLaunch = {
        at: Date.now(),
        title,
        itemId,
        steamAppId: appId ?? undefined,
        generation: ++gameLaunchGeneration,
      };
      return { ok: true, message: `Launched ${title}` };
    }

    if (parseHttpUrl(target)) {
      const opened = await openExternalConfirmed(target);
      return opened
        ? { ok: true, message: `Launched ${title}` }
        : { ok: false, message: 'Launch cancelled.' };
    }

    const lower = target.toLowerCase();
    if (lower.endsWith('.pkg')) {
      return {
        ok: false,
        message: `"${title}" is a PS3 install package (.pkg) — RPCS3 installs these; they don't boot directly. Install it in RPCS3, then scan the installed games folder to add the playable game.`,
      };
    }

    if (lower.endsWith('.zip') && cps2SetName(target)) {
      // CPS-2 sets boot as-is in MAME — no extraction.
      const result = await launchEmulatorTarget(target, item, defaults, fullscreen);
      trackGameLaunch(title, result, itemId);
      return result;
    }

    if (lower.endsWith('.zip')) {
      const extracted = await extractZipRomByName(
        getExtractedRomsDir(),
        target,
        undefined,
        defaults,
        { fullscreen }
      );
      if (!extracted.ok || !extracted.extractedPath) {
        return {
          ok: false,
          message:
            extracted.message ??
            `Couldn't unzip "${title}" — no playable ROM was found inside.`,
        };
      }
      registerMediaPath(extracted.extractedPath);
      const result = await launchEmulatorTarget(
        extracted.extractedPath,
        item,
        defaults,
        fullscreen,
        extracted.launchArgs
      );
      trackGameLaunch(title, result, itemId);
      return { ...result, updatedTargetPath: extracted.extractedPath };
    }

    if (sourceType === 'exe' || lower.endsWith('.exe')) {
      if (!lower.endsWith('.exe')) {
        return { ok: false, message: `"${title}" is not a Windows .exe file.` };
      }
      const result = await launchExeTarget(item, target);
      trackGameLaunch(title, result, itemId);
      return result;
    }

    if (sourceType === 'emulator') {
      const result = await launchEmulatorTarget(target, item, defaults, fullscreen);
      trackGameLaunch(title, result, itemId);
      return result;
    }

    // Movies, music, native and custom items open with the system
    // handler — media/document files and folders only (M9).
    let isDir = false;
    try {
      isDir = fs.statSync(target).isDirectory();
    } catch {
      return { ok: false, message: `"${title}" points at a file that no longer exists.` };
    }
    if (!isSafeOpenPathTarget(target, isDir)) {
      return {
        ok: false,
        message: `Nassau won't open "${title}" with the system handler — that file type can run code. Add it as a game or emulator item instead.`,
      };
    }
    const err = await shell.openPath(target);
    if (err) return { ok: false, message: `Couldn't open "${title}".` };
    // Remember the file handed to the system player so the TV
    // remote can drive that player over MPRIS — and close it on
    // Back/Home. Local files only — this branch never sees
    // steam:// or http targets.
    if (path.isAbsolute(target)) {
      recordMediaLaunch(target);
    }
    return { ok: true, message: `Opened ${title}` };
  } catch (error) {
    console.error('Launch failed:', error);
    return { ok: false, message: `Couldn't launch "${title}".` };
  }
}

/* --- TV Remote (phone web remote, LAN only, opt-in) --- */

const TV_REMOTE_PORT = 8123;

interface TvRemoteStatusPayload {
  enabled: boolean;
  running: boolean;
  url: string | null;
  qrDataUrl: string | null;
  pairingCode: string | null;
  pairingOpen: boolean;
  pairingLocked: boolean;
  pairingExpired: boolean;
  devices: { id: string; name: string; createdAt: number; lastSeenAt: number }[];
}

let tvRemoteEnabled = false;
let musicReport = { musicPlaying: false, musicTitle: null as string | null, musicVolume: 0.5, view: 'library' };
let playerRemoteState: { playing: boolean; volume: number; muted: boolean; title: string } | null = null;

/* --- TV Remote system backends (real mouse/keys, system volume,
   MPRIS external-player control). Input injection is reachable only
   through the paired-remote dispatch below. --- */

let portalRestoreToken: string | null = null;
let lastExternalLaunch: LastExternalLaunch | null = null;
/**
 * Media files Nassau handed to the system player this session
 * (newest last, capped). Back closes the front one; Home closes
 * them all. Games never land here — Home leaves games running.
 */
let mediaLaunches: LastExternalLaunch[] = [];

function recordMediaLaunch(filePath: string): void {
  const entry = { path: filePath, at: Date.now() };
  lastExternalLaunch = entry;
  mediaLaunches = [
    ...mediaLaunches.filter((m) => m.path !== filePath),
    entry,
  ].slice(-8);
}
/**
 * Game handoff (TV-remote scope): set when Nassau launches a game
 * (Steam, .exe/Proton, emulator, zipped ROM). While set and Nassau
 * is unfocused, the phone goes quiet except Home (raise Nassau,
 * game keeps running) and Back (close the game, raise Nassau).
 * Cleared when a Nassau window regains focus, Home/Back is
 * pressed, or a directly spawned game exits on its own. Media
 * launches (shell.openPath) and http(s) opens never set it. A game
 * focused manually, not launched by Nassau, is not detected.
 *
 * Direct spawns record pid/pgid plus the process start time and
 * program, re-validated against /proc before any signal, so Back
 * can only ever close the exact process Nassau started. Steam
 * launches record the app id; Back finds that game's processes by
 * their SteamAppId/SteamGameId environment.
 */
interface GameLaunch {
  at: number;
  title: string;
  /** Library item this launch belongs to (playtime attribution). */
  itemId?: string;
  generation: number;
  pid?: number;
  pgid?: number;
  startTime?: string;
  program?: string;
  needles?: string[];
  steamAppId?: string;
}

let gameLaunch: GameLaunch | null = null;
let gameLaunchGeneration = 0;

/**
 * End the tracked game session: clear the handoff and report the
 * finished session to the renderer, which accumulates playtime
 * (playtimeSeconds + lastPlayedAt + play log). Sessions under a
 * second still report — the renderer decides what counts.
 */
function endGameLaunch(): void {
  if (!gameLaunch) return;
  const launch = gameLaunch;
  gameLaunch = null;
  if (launch.itemId && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('nassau:play-session-ended', {
      itemId: launch.itemId,
      startedAt: launch.at,
      seconds: Math.max(0, Math.floor((Date.now() - launch.at) / 1000)),
    });
  }
}

function tvModeActive(): boolean {
  return ((currentState()?.display ?? {}) as Record<string, unknown>).tvMode === true;
}

/** Cmdline needles that identify a launch after a re-exec: the
 * target file plus dotted argv tokens (Flatpak app ids). */
function launchNeedles(argv: string[], target: string): string[] {
  const needles = [target];
  for (const token of argv) {
    if (/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+$/.test(token)) needles.push(token);
  }
  return needles;
}

/** Record a successful direct-spawn launch for the game handoff. */
function trackGameLaunch(title: string, result: LaunchResult, itemId?: string): void {
  if (!result.ok) return;
  if (result.pid) {
    const entry = readProcEntry(result.pid);
    if (entry && validateTrackedProcess(entry, result)) {
      gameLaunch = {
        at: Date.now(),
        title,
        itemId,
        pid: result.pid,
        pgid: entry.pgrp,
        startTime: result.startTime ?? entry.startTime,
        program: result.program,
        needles: result.needles,
        generation: result.generation ?? ++gameLaunchGeneration,
      };
      return;
    }
    // The direct child is gone but its process group may live on:
    // launchers that fork (wrapper scripts, some AppImages) exit
    // immediately while the real emulator continues in the group
    // the detached spawn created (pgid == child pid). Adopt the
    // group when a member still carries the launched program, so
    // Back can close the game instead of losing the handoff.
    const needles = [result.program ?? '', ...(result.needles ?? [])].filter(Boolean);
    const representative = findGroupRepresentative(result.pid, needles);
    if (representative) {
      gameLaunch = {
        at: Date.now(),
        title,
        pid: representative.pid,
        pgid: representative.pgrp,
        startTime: representative.startTime,
        program: result.program,
        needles: result.needles,
        generation: result.generation ?? ++gameLaunchGeneration,
      };
    }
    // No live group member: the game exited cleanly during the
    // watch window — no handoff to hold.
    return;
  }
  gameLaunch = {
    at: Date.now(),
    title,
    itemId,
    generation: result.generation ?? ++gameLaunchGeneration,
  };
}

function ownPgid(): number {
  return readProcEntry(process.pid)?.pgrp ?? process.pid;
}

function signalGameGroup(pgid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(-pgid, signal);
    return true;
  } catch {
    return false;
  }
}

function gameGroupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

/** SIGTERM a launched process group; SIGKILL after a grace. */
function terminateProcessGroup(pgid: number): void {
  if (pgid <= 1 || pgid === ownPgid()) return;
  if (!signalGameGroup(pgid, 'SIGTERM')) return;
  const timer = setTimeout(() => {
    if (gameGroupAlive(pgid)) signalGameGroup(pgid, 'SIGKILL');
  }, 3000);
  timer.unref();
}

function raiseNassau(closePlayer: boolean): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
  if (closePlayer && playerWindow && !playerWindow.isDestroyed()) {
    playerWindow.close();
  }
}

/**
 * Remote Back during a game: close only the game Nassau launched
 * (validated tracked process, or the tracked Steam app's process
 * groups), then raise Nassau. A game already gone just raises.
 */
function closeLaunchedGame(): void {
  const launch = gameLaunch;
  endGameLaunch();
  if (launch?.pid && launch.pgid) {
    const entry = readProcEntry(launch.pid);
    if (entry && entry.pgrp === launch.pgid && validateTrackedProcess(entry, launch)) {
      terminateProcessGroup(launch.pgid);
    } else {
      // The tracked pid may have re-exec'd (Flatpak/bwrap, AppImage
      // mounts) since tracking: fall back to a needle-matching
      // member of the tracked group before giving up, so Back
      // still closes the game instead of only raising Nassau.
      const needles = [launch.program ?? '', ...(launch.needles ?? [])].filter(Boolean);
      const representative = findGroupRepresentative(launch.pgid, needles, '/proc', launch.startTime);
      if (representative) terminateProcessGroup(representative.pgrp);
    }
  } else if (launch?.steamAppId) {
    const appId = launch.steamAppId;
    for (const group of findSteamGameGroups(appId, ownPgid())) {
      // Re-validate right before signaling: a pid recycled since
      // the scan must not be signaled.
      const stillValid = group.pids.some((pid) => {
        const entry = readProcEntry(pid);
        return (
          entry !== null &&
          entry.pgrp === group.pgid &&
          environHasSteamApp(entry.environ, appId)
        );
      });
      if (stillValid) terminateProcessGroup(group.pgid);
    }
  }
  raiseNassau(false);
}

/**
 * Close the external player for one media file Nassau launched:
 * MPRIS Quit when the launch-matched player accepts it, else
 * terminate the validated processes carrying that exact
 * file path. Only Nassau-launched media is ever closed — the
 * launch match (MPRIS url or cmdline path) is the proof.
 * Returns true when a player was found and closed.
 */
async function closeExternalMediaPlayer(
  launch: LastExternalLaunch
): Promise<boolean> {
  const target = await getMprisTarget(launch);
  if (target && target.canQuit && (await mprisQuit(target.busName))) {
    return true;
  }
  // Pid-level termination: handler-launched players share
  // Nassau's process group, so the group is never signaled.
  // Each pid is re-validated (still carrying the exact file)
  // right before signaling, and again before the SIGKILL grace
  // expires — a recycled pid must never be signaled.
  const pids = findMediaProcesses(launch.path, process.pid);
  let closed = false;
  for (const pid of pids) {
    const entry = readProcEntry(pid);
    if (!entry || !cmdlineHasFileArg(entry.cmdline, launch.path)) continue;
    try {
      process.kill(pid, 'SIGTERM');
      closed = true;
    } catch {
      /* already gone */
    }
  }
  if (closed) {
    const timer = setTimeout(() => {
      for (const pid of pids) {
        const entry = readProcEntry(pid);
        if (!entry || !cmdlineHasFileArg(entry.cmdline, launch.path)) continue;
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          /* already gone */
        }
      }
    }, 3000);
    timer.unref();
  }
  return closed;
}

/**
 * Remote Home: close every media window Nassau opened — the
 * IPTV player window (raiseNassau) and each external player for
 * a launched media file. Games are not media windows: a running
 * game is left running.
 */
function closeAllMediaWindows(): void {
  const launches = mediaLaunches;
  mediaLaunches = [];
  lastExternalLaunch = null;
  mprisCache = null;
  for (const launch of launches) {
    void closeExternalMediaPlayer(launch);
  }
}

const systemInput = createSystemInput({
  getRestoreToken: () => portalRestoreToken ?? undefined,
  onRestoreToken: (token) => {
    portalRestoreToken = token;
    persistTvRemoteSystem();
  },
  onClearRestoreToken: () => {
    portalRestoreToken = null;
    persistTvRemoteSystem();
  },
  log: (message) => console.log(`[tv-system-input] ${message}`),
});

/**
 * Restore-token storage crypto: the same safeStorage keyring path
 * IPTV credential URLs use (encryptSecret/decryptSecret). With a
 * real keyring only the `enc:v1:` blob reaches state; without one
 * the token rides the owner-only 0600 state file in plaintext —
 * the documented fallback, identical to credential URLs.
 */
function restoreTokenCrypto(): TokenCrypto {
  return {
    available: encryptionAvailable(),
    encrypt: encryptSecret,
    decrypt: decryptSecret,
  };
}

/** Main is authoritative for tvRemoteSystem in state, like tvRemote. */
function authoritativeTvRemoteSystem(): StateRecord {
  return encodeRestoreToken(portalRestoreToken, restoreTokenCrypto()) as StateRecord;
}

function persistTvRemoteSystem(): void {
  const state = currentState();
  if (!state) return;
  state.tvRemoteSystem = authoritativeTvRemoteSystem();
  void saveStateToDisk(state);
}

/** Start the system-input session early (portal consent) whenever
 * the remote server is on — system input serves desktop and TV
 * mode alike. */
function maybeEnsureSystemInput(): void {
  if (tvRemoteEnabled) void systemInput.ensureSession();
}

let systemVolumeCache: { state: SystemVolumeState; at: number } | null = null;
let systemVolumeRefresh: Promise<SystemVolumeState> | null = null;

function refreshSystemVolume(force = false): Promise<SystemVolumeState> {
  if (!force && systemVolumeCache && Date.now() - systemVolumeCache.at < 2000) {
    return Promise.resolve(systemVolumeCache.state);
  }
  if (!systemVolumeRefresh) {
    systemVolumeRefresh = getSystemVolume()
      .then((state) => {
        systemVolumeCache = { state, at: Date.now() };
        return state;
      })
      .finally(() => {
        systemVolumeRefresh = null;
      });
  }
  return systemVolumeRefresh;
}

let mprisCache: { target: MprisPlayerInfo | null; at: number } | null = null;
let mprisRefresh: Promise<MprisPlayerInfo | null> | null = null;

function refreshMprisTarget(force = false): Promise<MprisPlayerInfo | null> {
  if (!force && mprisCache && Date.now() - mprisCache.at < 2000) {
    return Promise.resolve(mprisCache.target);
  }
  if (!mprisRefresh) {
    mprisRefresh = getMprisTarget(lastExternalLaunch)
      .then((target) => {
        mprisCache = { target, at: Date.now() };
        return target;
      })
      .finally(() => {
        mprisRefresh = null;
      });
  }
  return mprisRefresh;
}

/** Current phone-remote routing scope (both modes, hand off to games). */
function gameLaunchAlive(): boolean {
  if (!gameLaunch) return false;
  if (gameLaunch.pid && gameLaunch.pgid) {
    const entry = readProcEntry(gameLaunch.pid);
    return Boolean(
      entry &&
        entry.pgrp === gameLaunch.pgid &&
        validateTrackedProcess(entry, gameLaunch)
    );
  }
  if (gameLaunch.steamAppId) {
    return findSteamGameGroups(gameLaunch.steamAppId, ownPgid()).length > 0;
  }
  return true;
}

function currentTvRouting() {
  void refreshMprisTarget();
  if (gameLaunch && !gameLaunchAlive()) endGameLaunch();
  return decideTvRouting({
    remoteEnabled: tvRemoteEnabled,
    tvMode: tvModeActive(),
    gameActive: gameLaunch !== null,
    mprisPlaying: mprisCache?.target?.playbackStatus === 'Playing',
    nassauFocused: Boolean(
      (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()) ||
        (playerWindow && !playerWindow.isDestroyed() && playerWindow.isFocused())
    ),
  });
}

async function tvSystemStatus(): Promise<{
  input: { backend: 'portal' | 'x11' | 'ydotool' | 'fallback'; available: boolean; reason: string };
  volume: { available: boolean; tool: 'wpctl' | 'pactl' | null };
  mpris: { available: boolean; player: string | null };
  routing: { tvMode: boolean; gameActive: boolean; quiet: boolean };
}> {
  const [volume, mpris] = await Promise.all([
    refreshSystemVolume(),
    getMprisStatus(lastExternalLaunch),
  ]);
  const routing = currentTvRouting();
  return {
    input: systemInput.status(),
    volume: { available: volume.available, tool: volume.tool },
    mpris,
    routing: {
      tvMode:
        tvModeActive(),
      gameActive: gameLaunch !== null,
      quiet: routing.quiet,
    },
  };
}

const tvRemote = new TvRemoteServer({
  onCommand: (command) => dispatchRemoteCommand(command),
  getPublicState: () => remotePublicState(),
  onDevicesChanged: () => {
    persistTvRemote();
    broadcastTvRemoteStatus();
  },
  onPairingChanged: () => {
    broadcastTvRemoteStatus();
  },
});

function remotePublicState(): RemotePublicState {
  // System volume / MPRIS readout follows the remote in both
  // modes. Keep the caches warm (refreshes throttle to one per 2s).
  void refreshSystemVolume();
  void refreshMprisTarget();
  const sysVol =
    systemVolumeCache && systemVolumeCache.state.available
      ? systemVolumeCache.state
      : null;
  // The phone trackpad drives the system mouse whenever the
  // remote is on — including during a game handoff (pointer stays
  // live for accessibility; keys/volume still go quiet).
  const trackpad = currentTvRouting().pointerInput;

  if (playerWindow && !playerWindow.isDestroyed() && playerRemoteState) {
    // Nassau's own player keeps the readout; volume follows the
    // system sink when the remote controls it.
    return {
      nowPlaying: playerRemoteState.title || pendingPlayerPayload?.title || null,
      playing: playerRemoteState.playing,
      volume: sysVol ? sysVol.volume : playerRemoteState.volume,
      muted: sysVol ? sysVol.muted : playerRemoteState.muted,
      fullscreen: playerWindow.isFullScreen(),
      view: 'player',
      trackpad,
    };
  }

  const mprisTarget = mprisCache?.target ?? null;
  const mprisActive =
    mprisTarget &&
    (mprisTarget.playbackStatus === 'Playing' ||
      mprisTarget.playbackStatus === 'Paused') &&
    (mprisTarget.title || mprisTarget.url)
      ? mprisTarget
      : null;
  if (mprisActive) {
    return {
      nowPlaying: mprisDisplayTitle(mprisActive),
      playing: mprisActive.playbackStatus === 'Playing',
      volume: sysVol ? sysVol.volume : musicReport.musicVolume,
      muted: sysVol ? sysVol.muted : false,
      fullscreen: mprisActive.fullscreen,
      view: musicReport.view,
      trackpad,
    };
  }

  return {
    nowPlaying: musicReport.musicTitle,
    playing: musicReport.musicPlaying,
    volume: sysVol ? sysVol.volume : musicReport.musicVolume,
    muted: sysVol ? sysVol.muted : false,
    fullscreen: Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFullScreen()),
    view: musicReport.view,
    trackpad,
  };
}

/** Main is authoritative for tvRemote in state; renderer saves can't clobber it. */
function authoritativeTvRemote(): StateRecord {
  return {
    enabled: tvRemoteEnabled,
    devices: tvRemote.pairing.devices.map((d) => ({ ...d })),
  };
}

function persistTvRemote(): void {
  const state = currentState();
  if (!state) return;
  state.tvRemote = authoritativeTvRemote();
  void saveStateToDisk(state);
}

async function tvRemoteStatus(): Promise<TvRemoteStatusPayload> {
  const devices = tvRemote.pairing.devices.map((d) => ({
    id: d.id,
    name: d.name,
    createdAt: d.createdAt,
    lastSeenAt: d.lastSeenAt,
    expiresAt: d.expiresAt,
  }));
  const pairingState = {
    pairingOpen: tvRemote.pairing.isPairingOpen,
    pairingLocked: tvRemote.pairing.isPairingLocked,
    pairingExpired: tvRemote.pairing.isPairingExpired,
  };
  if (!tvRemote.running) {
    return {
      enabled: tvRemoteEnabled,
      running: false,
      url: null,
      qrDataUrl: null,
      pairingCode: null,
      ...pairingState,
      devices,
    };
  }
  const pairing = tvRemote.pairing.currentPairing();
  const url = `http://${lanAddress()}:${tvRemote.port}/`;
  let qrDataUrl: string | null = null;
  if (pairing) {
    try {
      qrDataUrl = await QRCode.toDataURL(`${url}#pair=${pairing.qrToken}`, { width: 260, margin: 1 });
    } catch {
      qrDataUrl = null;
    }
  }
  return {
    enabled: tvRemoteEnabled,
    running: true,
    url,
    qrDataUrl,
    pairingCode: pairing?.code ?? null,
    ...pairingState,
    devices,
  };
}

function broadcastTvRemoteStatus(): void {
  void tvRemoteStatus().then((status) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('nassau:tv-remote-status', status);
    }
  });
}

async function setTvRemoteEnabled(enabled: boolean): Promise<TvRemoteStatusPayload> {
  tvRemoteEnabled = enabled;
  if (enabled && !tvRemote.running) {
    try {
      await tvRemote.start(TV_REMOTE_PORT);
    } catch {
      await tvRemote.start(0);
    }
  } else if (!enabled && tvRemote.running) {
    await tvRemote.stop();
  }
  persistTvRemote();
  if (enabled) maybeEnsureSystemInput();
  else systemInput.suspend();
  const status = await tvRemoteStatus();
  broadcastTvRemoteStatus();
  return status;
}

function remoteTargetWindow(): BrowserWindow | null {
  if (playerWindow && !playerWindow.isDestroyed() && playerWindow.isFocused()) return playerWindow;
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
  return null;
}

/** The embedded web view's contents when a site is open and visible. */
function activeWebContents(): Electron.WebContents | null {
  if (webView && !webView.webContents.isDestroyed() && !webViewOverlayHidden) {
    return webView.webContents;
  }
  return null;
}

/**
 * Cycle the standalone player to the previous/next channel.
 * Favorites come first (the order the favorites row shows), then
 * the rest of the list; wrapping is handled by nextCycledChannel.
 */
/* Stream URLs from the cached iptv-org language playlist for the
   UI language, or null when no cache exists yet (the cycling
   filter then uses the country fallback, like the renderer). */
let languageIndexCache: { code: string; mtimeMs: number; urls: Set<string> } | null = null;
function readLanguageIndexUrls(uiLanguage: string): Set<string> | null {
  const code = IPTV_LANGUAGE_PLAYLIST_CODES[uiLanguage];
  if (!code) return null;
  const file = getIptvLanguageCachePath(code);
  try {
    const stat = fs.statSync(file);
    if (
      languageIndexCache &&
      languageIndexCache.code === code &&
      languageIndexCache.mtimeMs === stat.mtimeMs
    ) {
      return languageIndexCache.urls;
    }
    const urls = new Set<string>();
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const trimmed = line.trim();
      if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
        urls.add(trimmed);
      }
    }
    languageIndexCache = { code, mtimeMs: stat.mtimeMs, urls };
    return urls;
  } catch {
    return null;
  }
}

function cyclePlayerChannel(delta: -1 | 1): boolean {
  if (!playerWindow || playerWindow.isDestroyed() || !pendingPlayerPayload) return false;
  const state = currentState();
  let channels = stateItems(state).filter(
    (item) =>
      item.sourceType === 'channel' &&
      typeof item.streamUrl === 'string' &&
      parseHttpUrl(item.streamUrl)
  );
  if (channels.length < 2) return false;
  // In TV mode the browse list is language-filtered; surfing walks
  // the same set so it can't surface channels TV mode hides.
  if (tvModeActive()) {
    const display = (state?.display ?? {}) as Record<string, unknown>;
    const language = typeof display.language === 'string' ? display.language : 'en';
    channels = filterChannelsForTvCycling(
      channels,
      pendingPlayerPayload.streamUrl,
      language,
      readLanguageIndexUrls(language)
    );
    if (channels.length < 2) return false;
  }
  const next = nextCycledChannel(
    channels,
    pendingPlayerPayload.streamUrl,
    delta
  );
  if (!next) return false;
  const subtitle = [next.countryName, next.category]
    .filter((v): v is string => typeof v === 'string' && v.length > 0)
    .join(' • ');
  openPlayerWindow({
    streamUrl: next.streamUrl as string,
    title:
      typeof next.title === 'string' ? cleanDisplayText(next.title, 200) : 'Nassau Player',
    subtitle: subtitle || undefined,
    language: pendingPlayerPayload.language || 'en',
    allowPrivateHosts: next.channelOrigin === 'user',
  });
  return true;
}

function dispatchRemoteCommand(command: RemoteCommand): void {
  const playerOpen = Boolean(playerWindow && !playerWindow.isDestroyed());
  const toMain = (cmd: RemoteCommand) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('nassau:tv-remote-command', cmd);
    }
  };
  const toPlayer = (action: 'playpause' | 'volume' | 'mute' | 'fullscreen', delta?: number) => {
    if (playerOpen) playerWindow?.webContents.send('nassau:player-remote-control', { action, delta });
  };
  // Scope (user's pick): system control follows the remote in
  // both modes, and the phone goes quiet while a Nassau-launched
  // game is in front — every command except Home, Back, and the
  // trackpad pointer is dropped. Home raises Nassau and leaves
  // the game running; Back closes the game; the pointer keeps
  // driving the real cursor (accessibility).
  const routing = currentTvRouting();
  if (routing.quiet && !commandLiveDuringQuiet(command)) return;
  if (routing.quiet && command.type === 'nav' && command.key === 'back') {
    closeLaunchedGame();
    return;
  }

  // System input drives the real desktop when the scope allows it
  // and a backend session is live. Whenever the remote is on and
  // no backend is up, (re)start the session — throttling and
  // auto-recovery live inside systemInput, so a dead session can
  // never strand TV mode on a fallback. Keys follow systemInput
  // (quiet during games); the pointer follows pointerInput (live
  // during games too).
  const sysInputActive = (): boolean => {
    if (!routing.systemInput) return false;
    const status = systemInput.status();
    if (status.available) return true;
    void systemInput.ensureSession();
    return false;
  };
  const pointerInputActive = (): boolean => {
    if (!routing.pointerInput) return false;
    const status = systemInput.status();
    if (status.available) return true;
    void systemInput.ensureSession();
    return false;
  };
  const nassauFocused = (): boolean =>
    Boolean(
      (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()) ||
        (playerWindow && !playerWindow.isDestroyed() && playerWindow.isFocused())
    );
  const inTvMode = (): boolean =>
    tvModeActive();

  const dispatchNavInternal = (key: 'up' | 'down' | 'left' | 'right' | 'select' | 'back'): void => {
    if (playerOpen) {
      if (key === 'back') {
        if (playerWindow?.isFullScreen()) toPlayer('fullscreen');
        else playerWindow?.close();
      } else if (key === 'select') {
        toPlayer('playpause');
      } else if (key === 'up') {
        toPlayer('volume', 0.1);
      } else if (key === 'down') {
        toPlayer('volume', -0.1);
      } else if (key === 'left') {
        cyclePlayerChannel(-1);
      } else if (key === 'right') {
        cyclePlayerChannel(1);
      }
      return;
    }
    // An open web site takes D-pad input directly (arrows/Enter
    // scroll and activate page elements; Back walks its history).
    // In TV mode the renderer owns focus instead: it forwards keys
    // to the page only while its page stop is focused, so the TV
    // web toolbar stays D-pad reachable.
    const webContents = activeWebContents();
    if (webContents && !inTvMode()) {
      if (key === 'back') {
        if (webContents.navigationHistory.canGoBack()) webContents.navigationHistory.goBack();
        else toMain(command);
        return;
      }
      const keyCode =
        key === 'select' ? 'Enter' : `Arrow${key[0].toUpperCase()}${key.slice(1)}`;
      webContents.sendInputEvent({ type: 'keyDown', keyCode });
      webContents.sendInputEvent({ type: 'keyUp', keyCode });
      return;
    }
    toMain(command);
  };

  switch (command.type) {
    case 'options':
      if (!playerOpen) toMain(command);
      return;
    case 'section':
      if (playerOpen && cyclePlayerChannel(command.delta)) return;
      if (!playerOpen) toMain(command);
      return;
    case 'playpause': {
      if (playerOpen) {
        toPlayer('playpause');
        return;
      }
      if (!routing.mprisRouting) {
        toMain(command);
        return;
      }
      void refreshMprisTarget(true).then((target) => {
        if (target) {
          void mprisPlayPause(target.busName).then(() => refreshMprisTarget(true));
        } else {
          toMain(command);
        }
      });
      return;
    }
    case 'volume': {
      const delta = command.delta;
      if (!routing.systemVolume) {
        if (playerOpen) toPlayer('volume', delta);
        else toMain(command);
        return;
      }
      void adjustSystemVolume(delta).then((state) => {
        systemVolumeCache = { state, at: Date.now() };
        if (!state.available) {
          if (playerOpen) toPlayer('volume', delta);
          else toMain(command);
        }
      });
      return;
    }
    case 'mute': {
      if (!routing.systemVolume) {
        if (playerOpen) toPlayer('mute');
        else toMain(command);
        return;
      }
      void toggleSystemMute().then((state) => {
        systemVolumeCache = { state, at: Date.now() };
        if (!state.available) {
          if (playerOpen) toPlayer('mute');
          else toMain(command);
        }
      });
      return;
    }
    case 'fullscreen': {
      if (playerOpen) {
        toPlayer('fullscreen');
        return;
      }
      if (!routing.mprisRouting) {
        // Desktop scope: legacy main-window toggle. (TV mode with
        // routing off only happens while quiet, handled above.)
        if (!inTvMode() && mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.setFullScreen(!mainWindow.isFullScreen());
        }
        return;
      }
      void refreshMprisTarget(true).then((target) => {
        if (target && target.canSetFullscreen) {
          void mprisSetFullscreen(target.busName, !target.fullscreen).then(() =>
            refreshMprisTarget(true)
          );
          return;
        }
        if (sysInputActive()) {
          // Most desktop players toggle fullscreen on 'f'.
          systemInput.keySym('f');
          return;
        }
        if (inTvMode()) return; // never toggle the TV window itself
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.setFullScreen(!mainWindow.isFullScreen());
        }
      });
      return;
    }
    case 'nav': {
      // Nassau focused: internal dispatch (this also keeps gamepad
      // commands internal — the gamepad IPC already requires focus,
      // so a launched game keeps its controller). An external app
      // focused: real arrow/Enter/Escape keys to that app — except
      // Back over a Nassau-launched media player, which closes
      // that player instead of sending Escape (VLC only minimized
      // on Escape; the couch expectation is close).
      if (nassauFocused()) {
        dispatchNavInternal(command.key);
        return;
      }
      if (command.key === 'back' && lastExternalLaunch) {
        const launch = lastExternalLaunch;
        void (async () => {
          const target = await refreshMprisTarget(true);
          const mediaFront =
            target !== null ||
            findMediaProcesses(launch.path, process.pid).length > 0;
          if (mediaFront && (await closeExternalMediaPlayer(launch))) {
            if (lastExternalLaunch === launch) {
              lastExternalLaunch = null;
              mediaLaunches = mediaLaunches.filter((m) => m !== launch);
              mprisCache = null;
            }
            raiseNassau(false);
            return;
          }
          if (sysInputActive()) {
            systemInput.keySym('Escape');
            return;
          }
          dispatchNavInternal('back');
        })();
        return;
      }
      if (sysInputActive()) {
        const sym =
          command.key === 'select'
            ? 'Return'
            : command.key === 'back'
              ? 'Escape'
              : command.key[0].toUpperCase() + command.key.slice(1);
        systemInput.keySym(sym);
        return;
      }
      dispatchNavInternal(command.key);
      return;
    }
    case 'home': {
      // Home always works; a running game is left running (and
      // stays tracked, so Back closes it when it is front again).
      // Media windows close: the IPTV player window and every
      // external player Nassau launched.
      closeAllMediaWindows();
      raiseNassau(true);
      toMain(command);
      return;
    }
    case 'text': {
      if (sysInputActive()) {
        systemInput.keyText(command.text);
        return;
      }
      const contents = activeWebContents() ?? remoteTargetWindow()?.webContents;
      if (!contents) return;
      for (const ch of command.text) {
        contents.sendInputEvent({ type: 'char', keyCode: ch });
      }
      return;
    }
    case 'key': {
      if (sysInputActive()) {
        if (command.key === 'backspace') systemInput.keyBackspace();
        else systemInput.keySym('Return');
        return;
      }
      const contents = activeWebContents() ?? remoteTargetWindow()?.webContents;
      if (!contents) return;
      const keyCode = command.key === 'backspace' ? 'Backspace' : 'Enter';
      contents.sendInputEvent({ type: 'keyDown', keyCode });
      contents.sendInputEvent({ type: 'keyUp', keyCode });
      return;
    }
    case 'pointer-show': {
      // No in-app pointer anywhere: the trackpad drives the real
      // system cursor whenever the remote is on (both modes, and
      // during games). Showing the trackpad just kicks the
      // session off if needed.
      if (routing.pointerInput) pointerInputActive();
      return;
    }
    case 'pointer-move': {
      if (routing.pointerInput && pointerInputActive()) {
        systemInput.pointerMove(command.dx, command.dy);
      }
      return;
    }
    case 'pointer-click': {
      if (routing.pointerInput && pointerInputActive()) {
        systemInput.pointerClick(command.button === 'right' ? 'right' : 'left');
      }
      return;
    }
    case 'pointer-scroll': {
      if (routing.pointerInput && pointerInputActive()) {
        systemInput.pointerScroll(command.dy);
      }
      return;
    }
  }
}

/**
 * Dialog-provenance gate for path-taking IPCs (audit A2): a path
 * main already vouched for (dialog pick, scan, registry) proceeds
 * silently; anything else — e.g. a path typed into the item editor,
 * which a compromised renderer could also fabricate — needs the
 * user's native say-so. Approval registers provenance.
 */
async function confirmPathProvenance(
  action: string,
  filePath: string
): Promise<boolean> {
  if (isPathProvenanced(filePath)) return true;
  const id = `path:${filePath}`;
  if (declinedProvenanceIds.has(id)) return false;
  if (provenancePromptCount >= PROVENANCE_PROMPT_BUDGET) return false;
  provenancePromptCount += 1;
  const approved = await confirmNative(
    `${action} this file?`,
    `${cleanDisplayText(filePath, 500)}\n\nNassau will be able to read this file and show it in your library. Only allow this if you just chose it yourself.`,
    'Allow'
  );
  if (approved) {
    registerMediaPath(filePath);
    flushMediaRegistry();
  } else {
    declinedProvenanceIds.add(id);
  }
  return approved;
}

/** Renderer-supplied emulator defaults: string→string, bounded. */
function sanitizeDefaults(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>).slice(0, 64)) {
    if (typeof value === 'string' && key.length <= 64 && value.length <= 128) {
      out[key] = value;
    }
  }
  return out;
}

function registerIpcHandlers(): void {
  handleMain('nassau:load-state', null, async () => {
    // Boot-only disk load (audit A1): after boot this serves the
    // in-memory validated state. Re-reading disk here let a
    // renderer save→load round-trip register planted media paths.
    const state = lastValidatedState ?? loadStateFromDisk();
    if (!state) return state;
    // The portal restore token (even encrypted) never reaches the
    // renderer: main is its only consumer, and saves re-attach it
    // authoritatively in saveStateToDisk.
    const { tvRemoteSystem: _stripped, ...rendererState } = state;
    return rendererState;
  });

  handleMain('nassau:save-state', { ok: false }, async (_event, state: unknown) => {
    return saveStateToDisk(state);
  });

  /* --- TV mode (10-foot UI) --- */

  handleMain('nassau:set-tv-fullscreen', false, async (_event, on: unknown) => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    mainWindow.setFullScreen(on === true);
    // The system-input session follows the remote, not TV mode:
    // entering TV mode with the remote on just makes sure it is up.
    if (on === true) maybeEnsureSystemInput();
    return mainWindow.isFullScreen();
  });

  handleMain(
    'nassau:get-tv-system-status',
    {
      input: { backend: 'fallback', available: false, reason: 'unavailable' },
      volume: { available: false, tool: null },
      mpris: { available: false, player: null },
    },
    async () => tvSystemStatus()
  );

  /* --- TV theme packs --- */

  handleMain('nassau:themes-list', BUILTIN_THEMES, async () => {
    return listThemes(app.getPath('userData'));
  });

  handleMain(
    'nassau:themes-import-file',
    { ok: false, reason: 'Theme import is unavailable.' },
    async (_event, explicitPath?: unknown) => {
      // Explicit paths are a dev/harness convenience only (audit
      // A2): packaged builds always go through the native picker,
      // so a compromised renderer cannot silently install themes.
      if (
        !app.isPackaged &&
        typeof explicitPath === 'string' &&
        explicitPath.length <= 4096 &&
        path.isAbsolute(explicitPath)
      ) {
        return importThemePack(app.getPath('userData'), explicitPath);
      }
      const dialogOptions: Electron.OpenDialogOptions = {
        title: 'Add TV Theme Pack',
        properties: ['openFile'],
        filters: [{ name: 'Nassau theme packs', extensions: ['nassautheme', 'zip'] }],
      };
      const res = await showOpenDialogLocked(dialogOptions);
      if (res.canceled || res.filePaths.length === 0) return { ok: false, canceled: true };
      return importThemePack(app.getPath('userData'), res.filePaths[0]);
    }
  );

  handleMain(
    'nassau:themes-scan-folder',
    [{ file: '', ok: false, reason: 'Theme scan is unavailable.' }],
    async (_event, explicitDir?: unknown) => {
      if (
        !app.isPackaged &&
        typeof explicitDir === 'string' &&
        explicitDir.length <= 4096 &&
        path.isAbsolute(explicitDir)
      ) {
        return scanThemeFolder(app.getPath('userData'), explicitDir);
      }
      const dialogOptions: Electron.OpenDialogOptions = {
        title: 'Scan Folder for TV Theme Packs',
        properties: ['openDirectory'],
      };
      const res = await showOpenDialogLocked(dialogOptions);
      if (res.canceled || res.filePaths.length === 0) return [];
      return scanThemeFolder(app.getPath('userData'), res.filePaths[0]);
    }
  );

  handleMain(
    'nassau:themes-remove',
    { ok: false, reason: 'Theme removal is unavailable.' },
    async (_event, id?: unknown) => {
      if (typeof id !== 'string') return { ok: false, reason: 'Unknown theme.' };
      return removeTheme(app.getPath('userData'), id);
    }
  );

  handleMain(
    'nassau:themes-save-custom',
    { ok: false, reason: 'Theme saving is unavailable.' },
    async (_event, name?: unknown, tokens?: unknown) => {
      /* saveCustomTheme builds the manifest in main and validates
         it like an imported pack; the renderer never writes files
         and can never overwrite a built-in or existing theme. */
      return saveCustomTheme(app.getPath('userData'), name, tokens);
    }
  );

  handleMain(
    'nassau:themes-open-folder',
    { ok: false, reason: 'Opening the themes folder is unavailable.' },
    async () => {
      /* The path is fixed to the themes root — the renderer cannot
         supply or influence it. Dropping files here does not
         install them; Add/Scan remains the install path. */
      try {
        const dir = ensureThemesDir(app.getPath('userData'));
        const error = await shell.openPath(dir);
        return error ? { ok: false, reason: error } : { ok: true };
      } catch {
        return { ok: false, reason: 'The themes folder could not be opened.' };
      }
    }
  );

  /* --- Round-3 detail pages: store metadata + manual reader --- */

  handleMain(
    'nassau:fetch-metadata',
    { ok: false },
    async (_event, itemId?: unknown) => {
      if (typeof itemId !== 'string' || !itemId) return { ok: false };
      const state = currentState();
      const item = stateItems(state).find((i) => i.id === itemId);
      if (!item) return { ok: false };
      const sourceType = typeof item.sourceType === 'string' ? item.sourceType : '';
      // IPTV channels never hit the network: their summary is
      // composed from fields already on the item, so no consent
      // gate applies. Nothing known → no-source, page shows less.
      if (sourceType === 'channel') {
        const composed = composeChannelMetadata(item);
        if (!composed) return { ok: false, reason: 'no-source' };
        return { ok: true, metadata: { ...composed, fetchedAt: Date.now() } };
      }
      // Same consent gate as cover lookups: no consent, no network.
      if (!coverAutoFetchAllowed(state?.display as StateRecord | undefined)) {
        return { ok: false, reason: 'consent' };
      }
      const target = typeof item.targetPath === 'string' ? item.targetPath : '';
      const appId = steamAppIdForTarget(target);
      if (!appId) {
        // Non-Steam item (manual .exe game, movie, show, music…):
        // keyless open sources, routed by type in metadata.ts.
        // Only the item's own title/subtitle from validated state
        // is looked up — nothing renderer-supplied crosses.
        const open = await fetchOpenMetadata({
          title: typeof item.title === 'string' ? item.title : '',
          subtitle: typeof item.subtitle === 'string' ? item.subtitle : undefined,
          sourceType,
        });
        if (!open) return { ok: false, reason: 'no-source' };
        return { ok: true, metadata: { ...open, fetchedAt: Date.now() } };
      }
      const [metadata, protondb] = await Promise.all([
        fetchSteamMetadata(appId),
        fetchProtonDbSummary(appId),
      ]);
      if (!metadata && !protondb) return { ok: false, reason: 'unreachable' };
      // Audit B19: cache fanart/logo main-side (sniffed fetch) and
      // hand the renderer local paths only — persisted metadata
      // never carries a remote image URL. Art that fails to cache
      // is dropped, not passed through as https.
      let localMetadata: Record<string, unknown> | undefined;
      if (metadata) {
        const { fanartUrl, logoUrl, summary, ...rest } = metadata;
        // fetchSteamMetadata already caches art into the cover
        // cache and returns local paths; pass those through
        // (registering them for the media allowlist) instead of
        // re-caching them as remote URLs, which dropped the art.
        const localizeArt = async (
          art: string | undefined
        ): Promise<string | undefined> => {
          if (!art) return undefined;
          if (path.isAbsolute(art)) {
            registerMediaPath(art);
            return art;
          }
          return cacheRemoteArt(art);
        };
        const [fanart, logo] = await Promise.all([
          localizeArt(fanartUrl),
          localizeArt(logoUrl),
        ]);
        localMetadata = {
          ...rest,
          summary: truncateMetadataSummary(summary),
          ...(fanart ? { fanartUrl: fanart } : {}),
          ...(logo ? { logoUrl: logo } : {}),
          source: 'steam' as const,
          fetchedAt: Date.now(),
        };
      }
      return {
        ok: true,
        metadata: localMetadata,
        protondb: protondb ? { ...protondb, fetchedAt: Date.now() } : undefined,
      };
    }
  );

  handleMain(
    'nassau:set-detail-key',
    { ok: false, raKeySet: false, steamKeySet: false },
    async (_event, provider?: unknown, value?: unknown) => {
      if (provider !== 'ra' && provider !== 'steam') {
        return { ok: false, raKeySet: detailKeys.ra !== null, steamKeySet: detailKeys.steam !== null };
      }
      const clean = typeof value === 'string' ? value.trim() : '';
      if (clean.length > 128 || /[\u0000-\u001f\u007f\s]/.test(clean)) {
        return { ok: false, raKeySet: detailKeys.ra !== null, steamKeySet: detailKeys.steam !== null };
      }
      detailKeys[provider] = clean.length >= 8 ? clean : null;
      // Removing a key also wipes the achievements cache: its file
      // presence reveals which games/consoles were queried (B14).
      if (detailKeys[provider] === null) clearAchievementsCache();
      const state = currentState();
      if (state) void saveStateToDisk(state);
      return { ok: true, raKeySet: detailKeys.ra !== null, steamKeySet: detailKeys.steam !== null };
    }
  );

  // Audit B17: the no-keyring plaintext fallback must not be silent.
  // Settings asks once on open and shows a one-line notice when
  // secrets are stored unencrypted (0600 file) instead.
  handleMain('nassau:get-encryption-status', { encryptionAvailable: false }, async () => ({
    encryptionAvailable: encryptionAvailable(),
  }));

  handleMain('nassau:get-achievements', { ok: false }, async (_event, itemId?: unknown) => {
    if (typeof itemId !== 'string' || !itemId) return { ok: false };
    const state = currentState();
    const item = stateItems(state).find((i) => i.id === itemId);
    if (!item) return { ok: false };
    const sourceType = typeof item.sourceType === 'string' ? item.sourceType : '';
    const cached = item.achievementCache as AchievementData | undefined;
    const empty = (provider: 'ra' | 'steam', status: AchievementData['status']): AchievementData => ({
      provider,
      status,
      source: 'live',
      total: 0,
      unlocked: 0,
      rows: [],
      leaderboards: [],
      fetchedAt: Date.now(),
    });

    if (sourceType === 'steam') {
      if (!detailKeys.steam) {
        return { ok: true, data: cached?.source === 'fixture' ? await cacheAchievementIcons(cached) : empty('steam', 'no-key') };
      }
      if (cached && cached.source === 'live' && cacheFresh(cached.fetchedAt, ACH_TTL.progressMs, Date.now())) {
        return { ok: true, data: await cacheAchievementIcons(cached) };
      }
      const ds = (state?.detailSettings ?? {}) as StateRecord;
      const steamId = typeof ds.steamId === 'string' ? ds.steamId : detectSteamId64();
      if (!steamId) return { ok: true, data: empty('steam', 'no-steamid') };
      const appId = steamAppIdForTarget(typeof item.targetPath === 'string' ? item.targetPath : '');
      if (!appId) return { ok: true, data: empty('steam', 'error') };
      const fetched = await fetchSteamAchievements({ key: detailKeys.steam, steamId, appId });
      // B19: icons cached main-side; only local paths persist/render.
      const data = await cacheAchievementIcons(fetched);
      if (data.status === 'ok' || data.status === 'no-achievements') {
        persistAchievementCache(itemId, data);
      }
      return { ok: true, data };
    }

    if (sourceType === 'emulator') {
      const ds = (state?.detailSettings ?? {}) as StateRecord;
      const username = typeof ds.raUsername === 'string' ? ds.raUsername : '';
      if (!detailKeys.ra) {
        return { ok: true, data: cached?.source === 'fixture' ? await cacheAchievementIcons(cached) : empty('ra', 'no-key') };
      }
      if (!username) return { ok: true, data: empty('ra', 'no-username') };
      if (cached && cached.source === 'live' && cacheFresh(cached.fetchedAt, ACH_TTL.progressMs, Date.now())) {
        return { ok: true, data: await cacheAchievementIcons(cached) };
      }
      const romPath = typeof item.targetPath === 'string' ? item.targetPath : '';
      if (!romPath || !path.isAbsolute(romPath)) return { ok: true, data: empty('ra', 'error') };
      const fetched = await fetchRaAchievements({
        username,
        key: detailKeys.ra,
        romPath,
        knownGameId: typeof item.raGameId === 'number' ? item.raGameId : undefined,
      });
      const data = await cacheAchievementIcons(fetched);
      if (data.status === 'ok' || data.status === 'no-achievements') {
        persistAchievementCache(itemId, data);
      }
      return { ok: true, data };
    }

    return { ok: true, data: empty('steam', 'no-achievements') };
  });

  handleMain('nassau:open-manual', { ok: false }, async (_event, itemId?: unknown) => {
    if (typeof itemId !== 'string' || !itemId) return { ok: false };
    const state = currentState();
    const item = stateItems(state).find((i) => i.id === itemId);
    const manualPath = typeof item?.manualPath === 'string' ? item.manualPath : '';
    const stat =
      manualPath && path.isAbsolute(manualPath) ? statFile(manualPath) : null;
    if (
      !manualPath ||
      !path.isAbsolute(manualPath) ||
      path.extname(manualPath).toLowerCase() !== '.pdf' ||
      !stat
    ) {
      return { ok: false };
    }
    // Size cap before PDFium sees the file (audit L-2): a huge PDF
    // is a memory/CPU load on the renderer. The manual panel shows
    // its "could not be opened" note on this refusal.
    if (stat.size > MAX_MANUAL_PDF_BYTES) {
      return { ok: false, reason: 'too-large' };
    }
    openManualWindow(manualPath);
    return { ok: true };
  });

  handleMain('nassau:manual-key', { ok: false }, async (_event, key?: unknown) => {
    if (!manualWindow || manualWindow.isDestroyed()) return { ok: false };
    if (key === 'close') {
      manualWindow.close();
      return { ok: true };
    }
    if (key !== 'PageDown' && key !== 'PageUp') return { ok: false };
    manualWindow.webContents.sendInputEvent({ type: 'keyDown', keyCode: key });
    manualWindow.webContents.sendInputEvent({ type: 'keyUp', keyCode: key });
    return { ok: true };
  });

  /* --- TV Remote --- */

  handleMain('nassau:tv-remote-get-status', null, async () => tvRemoteStatus());

  handleMain('nassau:tv-remote-set-enabled', null, async (_event, enabled: unknown) => {
    // Starting the LAN server from the renderer needs native
    // confirmation (second-pass hunt): a compromised renderer must
    // not silently expose the remote-control surface. Boot-time
    // auto-start from the persisted setting is main-side and does
    // not pass through here.
    if (enabled === true && !tvRemote.running) {
      const approved = await confirmNative(
        'Turn on the phone remote?',
        'Nassau will start listening on your local network so a paired phone can control it.\n\nOnly continue if you just turned this on yourself.',
        'Turn on'
      );
      if (!approved) return tvRemoteStatus();
    }
    return setTvRemoteEnabled(enabled === true);
  });

  handleMain('nassau:tv-remote-set-pairing-open', null, async (_event, open: unknown) => {
    // Pairing only opens while the server is actually running
    // (audit A5); closing always works. Opening needs native
    // confirmation (second-pass hunt): the pairing code is read
    // back through get-status, so renderer-only access must not
    // be able to mint a pairable code for a LAN accomplice.
    if (open === true && !tvRemote.running) {
      return tvRemoteStatus();
    }
    if (open === true && !tvRemote.pairing.isPairingOpen) {
      const approved = await confirmNative(
        'Pair a phone?',
        'A pairing code will be shown. Anyone on your local network who enters it can type and click anywhere on this computer.\n\nOnly continue if you are pairing your own phone right now.',
        'Show code'
      );
      if (!approved) return tvRemoteStatus();
    }
    tvRemote.pairing.setPairingOpen(open === true);
    const status = await tvRemoteStatus();
    broadcastTvRemoteStatus();
    return status;
  });

  handleMain('nassau:tv-remote-refresh-pairing', null, async () => {
    // Refresh only inside an already-open pairing window: it must
    // never mint a fresh code (or clear a lockout) on its own.
    if (tvRemote.running && tvRemote.pairing.isPairingOpen) {
      tvRemote.pairing.refreshPairing();
    }
    const status = await tvRemoteStatus();
    broadcastTvRemoteStatus();
    return status;
  });

  handleMain('nassau:tv-remote-revoke', null, async (_event, deviceId: unknown) => {
    if (typeof deviceId === 'string') {
      tvRemote.pairing.revoke(deviceId);
      persistTvRemote();
    }
    return tvRemoteStatus();
  });

  /* Gamepad commands enter the exact phone-remote dispatch path.
     The renderer polls only while focused; main re-checks focus so
     a launched game keeps its controller. */
  handleMain('nassau:gamepad-command', { ok: false }, async (_event, raw: unknown) => {
    if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isFocused()) {
      return { ok: false };
    }
    const command = parseRemoteCommand(raw);
    // Nav-class only (audit A5): text/pointer system input is
    // phone-only, never reachable through the renderer bridge.
    if (!command || !isGamepadCommand(command)) return { ok: false };
    dispatchRemoteCommand(command);
    return { ok: true };
  });

  handlePlayer('nassau:player-gamepad-command', { ok: false }, async (_event, raw: unknown) => {
    if (!playerWindow || playerWindow.isDestroyed() || !playerWindow.isFocused()) {
      return { ok: false };
    }
    const command = parseRemoteCommand(raw);
    // Nav-class only (audit A5): text/pointer system input is
    // phone-only, never reachable through the renderer bridge.
    if (!command || !isGamepadCommand(command)) return { ok: false };
    dispatchRemoteCommand(command);
    return { ok: true };
  });

  ipcMain.on('nassau:tv-remote-report-state', (event, report: unknown) => {
    if (!isMainSender(event)) return;
    if (!report || typeof report !== 'object') return;
    const r = report as Record<string, unknown>;
    musicReport = {
      musicPlaying: r.musicPlaying === true,
      musicTitle: typeof r.musicTitle === 'string' ? r.musicTitle.slice(0, 200) : null,
      musicVolume:
        typeof r.musicVolume === 'number' && Number.isFinite(r.musicVolume)
          ? Math.max(0, Math.min(1, r.musicVolume))
          : musicReport.musicVolume,
      view: typeof r.view === 'string' ? r.view.slice(0, 40) : 'library',
    };
  });

  ipcMain.on('nassau:player-remote-state', (event, state: unknown) => {
    if (!isPlayerSender(event)) return;
    if (!state || typeof state !== 'object') return;
    const s = state as Record<string, unknown>;
    playerRemoteState = {
      playing: s.playing === true,
      volume:
        typeof s.volume === 'number' && Number.isFinite(s.volume)
          ? Math.max(0, Math.min(1, s.volume))
          : 0.9,
      muted: s.muted === true,
      title: typeof s.title === 'string' ? s.title.slice(0, 200) : '',
    };
  });

  /* --- Embedded web view (Web sections) --- */

  handleMain(
    'nassau:web-open',
    { ok: false, error: 'Unavailable.' },
    async (_event, payload: { tabId?: unknown; bookmarkId?: unknown }) => {
      return openWebBookmark(payload?.tabId, payload?.bookmarkId);
    }
  );

  handleMain('nassau:web-close', { ok: false }, async () => {
    destroyWebView();
    return { ok: true };
  });

  // TV-mode bookmark cover art: renderer asks for a backfill when a
  // web grid/dropdown opens; main queues bounded fetches and pushes
  // per-bookmark results back over nassau:web-covers-updated.
  handleMain('nassau:web-covers-backfill', { ok: false, queued: 0 }, async () => {
    return { ok: true, queued: backfillWebCovers() };
  });

  handleMain(
    'nassau:web-set-bounds',
    { ok: false },
    async (_event, bounds: { x?: unknown; y?: unknown; width?: unknown; height?: unknown }) => {
      if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
      const num = (v: unknown): number =>
        typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : NaN;
      const x = num(bounds?.x);
      const y = num(bounds?.y);
      const width = num(bounds?.width);
      const height = num(bounds?.height);
      if ([x, y, width, height].some((n) => Number.isNaN(n))) return { ok: false };
      const [contentWidth, contentHeight] = mainWindow.getContentSize();
      const clamp = (v: number, max: number) => Math.max(0, Math.min(v, max));
      webViewBounds = {
        x: clamp(x, contentWidth),
        y: clamp(y, contentHeight),
        width: clamp(width, contentWidth),
        height: clamp(height, contentHeight),
      };
      applyWebViewBounds();
      return { ok: true };
    }
  );

  handleMain('nassau:web-back', { ok: false }, async () => {
    const wc = webView?.webContents;
    if (!wc || wc.isDestroyed() || wc.navigationHistory.getActiveIndex() <= 0) {
      return { ok: false };
    }
    // goToOffset, not goBack(): goBack()/canGoBack() proved to be
    // no-ops in this Electron build (verified live against
    // renderer history.length); offset traversal works.
    wc.navigationHistory.goToOffset(-1);
    return { ok: true };
  });

  handleMain('nassau:web-send-key', { ok: false }, async (_event, key: unknown) => {
    // TV mode forwards D-pad keys to the page while its page stop is
    // focused. Allowlist only — the renderer cannot inject arbitrary
    // input into web content.
    const allowed = new Set([
      'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', ' ',
      'PageUp', 'PageDown', 'Home', 'End', 'Tab',
    ]);
    const wc = webView?.webContents;
    if (!wc || wc.isDestroyed() || typeof key !== 'string' || !allowed.has(key)) {
      return { ok: false };
    }
    // Arrow keys scroll via wheel events: synthetic key events do not
    // reliably scroll a page that never took keyboard focus, and
    // focusing the page would steal Escape/Back from the renderer.
    if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'PageDown' || key === 'PageUp') {
      const step = key.startsWith('Page') ? 600 : 240;
      wc.sendInputEvent({
        type: 'mouseWheel',
        x: Math.round(webViewBounds.width / 2),
        y: Math.round(webViewBounds.height / 2),
        deltaY: key === 'ArrowDown' || key === 'PageDown' ? -step : step,
      });
      return { ok: true };
    }
    wc.sendInputEvent({ type: 'keyDown', keyCode: key });
    wc.sendInputEvent({ type: 'keyUp', keyCode: key });
    return { ok: true };
  });

  handleMain('nassau:web-forward', { ok: false }, async () => {
    const wc = webView?.webContents;
    if (
      !wc ||
      wc.isDestroyed() ||
      wc.navigationHistory.getActiveIndex() >= wc.navigationHistory.length() - 1
    ) {
      return { ok: false };
    }
    wc.navigationHistory.goToOffset(1);
    return { ok: true };
  });

  handleMain(
    'nassau:web-set-overlay-hidden',
    { ok: false, hidden: false },
    async (_event, hidden: unknown) => {
      if (typeof hidden !== 'boolean') return { ok: false, hidden: webViewOverlayHidden };
      // The isolated preview view paints over the renderer too:
      // app overlays hide it alongside the web view (audit A3).
      previewOverlayHidden = hidden;
      if (previewJob && !previewJob.view.webContents.isDestroyed()) {
        previewJob.view.setVisible(!hidden);
      }
      return { ok: true, hidden: setWebViewOverlayHidden(hidden) };
    }
  );

  /* --- Isolated IPTV preview/capture (audit A3) --- */

  handleMain(
    'nassau:preview-start',
    { status: 'failed' },
    async (_event, payload?: unknown) => {
      const rec =
        payload && typeof payload === 'object'
          ? (payload as Record<string, unknown>)
          : {};
      return startPreview(rec.channelId, rec.liveLabel, rec.connectingLabel);
    }
  );

  handleMain('nassau:preview-stop', { ok: false }, async () => {
    stopPreview();
    return { ok: true };
  });

  handleMain(
    'nassau:preview-set-bounds',
    { ok: false },
    async (_event, bounds?: unknown) => {
      if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
      const rec =
        bounds && typeof bounds === 'object'
          ? (bounds as Record<string, unknown>)
          : {};
      const num = (v: unknown): number =>
        typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : NaN;
      const x = num(rec.x);
      const y = num(rec.y);
      const width = num(rec.width);
      const height = num(rec.height);
      if ([x, y, width, height].some((n) => Number.isNaN(n))) return { ok: false };
      const [contentWidth, contentHeight] = mainWindow.getContentSize();
      const clamp = (v: number, max: number) => Math.max(0, Math.min(v, max));
      previewBounds = {
        x: clamp(x, contentWidth),
        y: clamp(y, contentHeight),
        width: clamp(width, contentWidth),
        height: clamp(height, contentHeight),
      };
      if (previewJob && !previewJob.view.webContents.isDestroyed()) {
        previewJob.view.setBounds(previewBounds);
      }
      return { ok: true };
    }
  );

  handleMain(
    'nassau:capture-snapshot',
    { status: 'failed' },
    async (_event, channelId?: unknown) => captureSnapshotIsolated(channelId)
  );

  ipcMain.on('nassau:preview-report', (event, report: unknown) => {
    handlePreviewReport(event, report);
  });

  handleMain(
    'nassau:web-get-state',
    {
      active: false,
      bookmarkId: null,
      canGoBack: false,
      canGoForward: false,
      loading: false,
      title: '',
      overlayHidden: false,
      destroyedCount: 0,
    },
    async () => webNavState()
  );

  handleMain(
    'nassau:set-icon-variant',
    { ok: false, variant: 'classic' },
    async (_event, variant: unknown) => {
      return { ok: true, variant: applyIconVariant(variant) };
    }
  );

  handleMain(
    'nassau:get-icon-variant',
    { variant: 'classic', iconPath: null, iconSha256: null, overrideActive: false },
    async () => {
      let iconSha256: string | null = null;
      if (appliedIconPath) {
        try {
          iconSha256 = crypto
            .createHash('sha256')
            .update(fs.readFileSync(appliedIconPath))
            .digest('hex');
        } catch {
          iconSha256 = null;
        }
      }
      return {
        variant: currentIconVariant,
        iconPath: appliedIconPath,
        iconSha256,
        overrideActive: fs.existsSync(desktopOverridePaths().desktopFile),
      };
    }
  );

  handleMain(
    'nassau:pick-file',
    [],
    async (_event, rawOptions?: unknown) => {
      // Options are renderer-supplied: sanitize title/filters so a
      // crafted call cannot spoof dialog text or wedge the picker
      // (audit A12).
      const options =
        rawOptions && typeof rawOptions === 'object'
          ? (rawOptions as Record<string, unknown>)
          : {};
      const filters: Electron.FileFilter[] = [];
      if (Array.isArray(options.filters)) {
        for (const raw of options.filters.slice(0, 10)) {
          if (!raw || typeof raw !== 'object') continue;
          const rec = raw as Record<string, unknown>;
          const extensions = Array.isArray(rec.extensions)
            ? rec.extensions
                .filter(
                  (e): e is string =>
                    typeof e === 'string' && /^[a-zA-Z0-9*]{1,16}$/.test(e)
                )
                .slice(0, 32)
            : [];
          if (extensions.length === 0) continue;
          filters.push({
            name: cleanDisplayText(rec.name, 60) || 'Files',
            extensions,
          });
        }
      }
      const dialogOptions: Electron.OpenDialogOptions = {
        title: cleanDisplayText(options.title, 120) || 'Select File',
        properties:
          options.multi === true ? ['openFile', 'multiSelections'] : ['openFile'],
        filters: filters.length > 0 ? filters : [{ name: 'All Files', extensions: ['*'] }],
      };
      const res = await showOpenDialogLocked(dialogOptions);
      if (res.canceled) return [];
      // The user picked these files explicitly — allow media loads of them.
      for (const filePath of res.filePaths) registerMediaPath(filePath);
      flushMediaRegistry();
      return res.filePaths;
    }
  );

  handleMain(
    'nassau:resolve-file',
    null,
    async (
      _event,
      filePath?: unknown,
      defaults?: unknown,
      launchFullscreen?: unknown
    ) => {
      if (
        typeof filePath !== 'string' ||
        filePath.length > 4096 ||
        !path.isAbsolute(filePath)
      ) {
        return null;
      }
      // Dialog provenance (audit A2): picked/scanned/registered
      // paths proceed; a typed path needs native approval first.
      if (!(await confirmPathProvenance('Identify', filePath))) return null;
      const result = await resolvePickedFile(
        filePath,
        sanitizeDefaults(defaults),
        { fullscreen: launchFullscreen === true },
        getExtractedRomsDir()
      );
      registerMediaPathsFromValue(result);
      return result;
    }
  );

  handleMain(
    'nassau:extract-zip-rom',
    { ok: false, message: 'Extraction is unavailable.' },
    async (
      _event,
      zipPath?: unknown,
      entryName?: unknown,
      defaults?: unknown,
      launchFullscreen?: unknown
    ) => {
      if (
        typeof zipPath !== 'string' ||
        zipPath.length > 4096 ||
        !path.isAbsolute(zipPath)
      ) {
        return { ok: false, message: 'That is not a valid zip file path.' };
      }
      if (!(await confirmPathProvenance('Extract a game from', zipPath))) {
        return { ok: false, message: 'Extraction cancelled.' };
      }
      const result = await extractZipRomByName(
        getExtractedRomsDir(),
        zipPath,
        typeof entryName === 'string' && entryName.length <= 1024
          ? entryName
          : undefined,
        sanitizeDefaults(defaults),
        { fullscreen: launchFullscreen === true }
      );
      registerMediaPathsFromValue(result);
      return result;
    }
  );

  handleMain(
    'nassau:scan-folder',
    null,
    async (_event, defaults?: unknown, launchFullscreen?: unknown) => {
      const folderOptions: Electron.OpenDialogOptions = {
        title: 'Select Folder to Scan',
        properties: ['openDirectory'],
      };
      const res = await showOpenDialogLocked(folderOptions);
      if (res.canceled || res.filePaths.length === 0) return null;
      registerMediaPath(res.filePaths[0]);
      const result = await scanFolder(
        res.filePaths[0],
        sanitizeDefaults(defaults),
        { fullscreen: launchFullscreen === true },
        getExtractedRomsDir()
      );
      registerMediaPathsFromValue(result);
      flushMediaRegistry();
      return result;
    }
  );

  handleMain(
    'nassau:pick-audio-folder',
    null,
    async (_event) => {
      const folderOptions: Electron.OpenDialogOptions = {
        title: 'Select Music Folder',
        properties: ['openDirectory'],
      };
      const res = await showOpenDialogLocked(folderOptions);
      if (res.canceled || res.filePaths.length === 0) return null;
      const folder = res.filePaths[0];
      // The picked folder itself is provenanced, so the save that
      // records it as playlistFolder never prompts (audit A1).
      registerMediaPath(folder);
      const tracks = scanPlaylistFolder(folder);
      registerMediaPathsFromValue(tracks);
      flushMediaRegistry();
      return { folder, tracks };
    }
  );

  // Startup rescan of the saved playlist folder. The folder path comes
  // from the renderer's validated state; it is re-checked here (must be
  // an absolute path to an existing directory). A folder that was moved
  // or deleted since it was picked scans to an empty pool instead of
  // failing, so menu music degrades to silence, never a crash.
  handleMain('nassau:scan-audio-folder', null, async () => {
    // F1: the folder comes from main's own validated state, never
    // from the renderer — a compromised renderer must not be able
    // to allowlist arbitrary directories for media serving.
    const state = currentState();
    const audio =
      state && typeof state.audio === 'object' && state.audio !== null
        ? (state.audio as StateRecord)
        : null;
    const folder =
      audio && typeof audio.playlistFolder === 'string' && path.isAbsolute(audio.playlistFolder)
        ? audio.playlistFolder
        : null;
    if (!folder) return null;
    // Provenance (audit A1): only a folder the user picked (or
    // approved, or had at migration seed) may be rescanned.
    if (!isPathProvenanced(folder)) return null;
    let isDir = false;
    try {
      isDir = fs.statSync(folder).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir) return { folder, tracks: [] };
    const tracks = scanPlaylistFolder(folder);
    registerMediaPathsFromValue(tracks);
    return { folder, tracks };
  });

  handleMain('nassau:list-emulator-systems', [], async (_event, launchFullscreen?: boolean) => {
    return listEmulatorSystems({ fullscreen: launchFullscreen === true });
  });

  handleMain(
    'nassau:recheck-emulators',
    [],
    async (_event) => {
      // Items come from the validated saved state, never the renderer.
      const state = currentState();
      const items = stateItems(state)
        .filter((i) => i.sourceType === 'emulator')
        .map((i) => ({
          id: String(i.id),
          targetPath: typeof i.targetPath === 'string' ? i.targetPath : undefined,
          launchArgs: typeof i.launchArgs === 'string' ? i.launchArgs : undefined,
        }));
      const defaults =
        state && typeof state.emulatorDefaults === 'object' && state.emulatorDefaults !== null
          ? (state.emulatorDefaults as Record<string, string>)
          : {};
      return recheckEmulatorItems(items, defaults, {
        fullscreen: state?.launchFullscreen === true,
      });
    }
  );

  handleMain('nassau:scan-steam', [], async () => {
    const games = await scanSteamGames();
    registerMediaPathsFromValue(games);
    return games;
  });

  handleMain('nassau:list-protons', [], async () => {
    return detectProtonVersions();
  });

  handleMain('nassau:fetch-cover', { ok: false }, async (_event, payload: unknown) => {
    // Audit B7: main authorizes the lookup. Automatic fetches are
    // itemId-bound with title/kind read from validated state and
    // the consent gate checked here; only an explicit manual force
    // (the editor's Fetch Cover button) may name a title, since
    // that item can be unsaved or just renamed.
    const request = resolveCoverFetchRequest(currentState(), payload);
    if (!request) return { ok: false };
    const result = await fetchCoverArt(request.title, request.kind, request.force);
    if (result.coverPath) registerMediaPath(result.coverPath);
    return result;
  });

  // Catalog/language caches are read through a size gate (B13):
  // an oversize cache file is treated as no cache.
  const readCatalogCache = (cachePath: string): string | null => {
    const text = readTextFileWithinCapSync(cachePath, MAX_CATALOG_CACHE_BYTES);
    if (text !== null) chmodPrivateFile(cachePath);
    return text;
  };

  handleMain('nassau:fetch-iptv-catalog', { ok: false }, async (_event, force?: boolean) => {
    const cachePath = getIptvCatalogCachePath();
    const metaPath = getIptvCatalogMetaPath();
    let fetchedAt = 0;
    try {
      const metaText = readTextFileWithinCapSync(metaPath, MAX_SMALL_JSON_FILE_BYTES);
      if (metaText !== null) {
        const meta = JSON.parse(metaText) as { fetchedAt?: number };
        fetchedAt = typeof meta.fetchedAt === 'number' ? meta.fetchedAt : 0;
      }
    } catch {
      fetchedAt = 0;
    }
    const cacheFresh =
      !force && fetchedAt > 0 && Date.now() - fetchedAt < IPTV_CATALOG_MAX_AGE_MS;
    if (cacheFresh) {
      const cached = readCatalogCache(cachePath);
      if (cached !== null) return { ok: true, text: cached };
      /* fall through to network */
    }
    try {
      // Fixed first-party https host: literal private hosts stay
      // blocked, but skip the DNS-rebinding check (TLS authenticates
      // github.io; some proxies resolve it locally).
      const text = await fetchTextViaMain(IPTV_CATALOG_URL, 60000, MAX_TEXT_RESPONSE_BYTES, false, false);
      if (!text.includes('#EXTM3U') && !text.includes('#EXTINF')) {
        throw new Error('Catalog response was not a playlist');
      }
      const now = Date.now();
      writePrivateFileSync(cachePath, text);
      writePrivateFileSync(metaPath, JSON.stringify({ fetchedAt: now }));
      return { ok: true, text };
    } catch (error) {
      // Offline or fetch failed — serve the stale cache if we have one.
      const stale = readCatalogCache(cachePath);
      if (stale !== null) return { ok: true, text: stale };
      console.error('Catalog fetch failed:', error);
      return { ok: false, error: 'Could not download the channel catalog.' };
    }
  });

  // TV-mode IPTV shows only the selected language's channels; the
  // language index is iptv-org's per-language playlist (stream
  // URLs), cached like the catalog. The language argument is
  // validated against the fixed UI-language allowlist — the URL
  // is never renderer-controlled.
  handleMain(
    'nassau:fetch-iptv-language-playlist',
    { ok: false },
    async (_event, language: unknown) => {
      const code =
        typeof language === 'string'
          ? IPTV_LANGUAGE_PLAYLIST_CODES[language]
          : undefined;
      if (!code) return { ok: false, error: 'Unknown language.' };
      const cachePath = getIptvLanguageCachePath(code);
      try {
        const stat = fs.statSync(cachePath);
        if (Date.now() - stat.mtimeMs < IPTV_CATALOG_MAX_AGE_MS) {
          const cached = readCatalogCache(cachePath);
          if (cached !== null) return { ok: true, text: cached };
        }
      } catch {
        /* no cache yet — fetch below */
      }
      try {
        const text = await fetchTextViaMain(
          `https://iptv-org.github.io/iptv/languages/${code}.m3u`,
          60000,
          MAX_TEXT_RESPONSE_BYTES,
          false,
          false
        );
        if (!text.includes('#EXTM3U') && !text.includes('#EXTINF')) {
          throw new Error('Language response was not a playlist');
        }
        writePrivateFileSync(cachePath, text);
        return { ok: true, text };
      } catch (error) {
        const stale = readCatalogCache(cachePath);
        if (stale !== null) return { ok: true, text: stale };
        console.error('Language playlist fetch failed:', error);
        return { ok: false, error: 'Could not download the language index.' };
      }
    }
  );

  handleMain('nassau:fetch-playlist', { ok: false }, async (_event, rawUrl: unknown) => {
    // Playlists are fetched only when the user explicitly adds one, so
    // LAN addresses (home tuners, local servers) stay allowed here —
    // but a private/LAN target needs native confirmation first, so
    // this IPC is not a silent LAN GET primitive (audit A4).
    const parsed = parseHttpUrl(rawUrl);
    if (!parsed) {
      return { ok: false, error: 'Enter a valid http(s) playlist URL.' };
    }
    const playlistUrl = (rawUrl as string).trim();
    const hostname = parsed.hostname.toLowerCase();
    const literalPrivate = urlHostIsPrivateOrLocal(playlistUrl);
    const resolvesPrivate =
      !literalPrivate &&
      !hostname.includes(':') &&
      !/^\d+\.\d+\.\d+\.\d+$/.test(hostname) &&
      (await hostResolvesPrivate(hostname));
    const allowedPrivateOrigins = new Set<string>();
    if (literalPrivate || resolvesPrivate) {
      const approved = await confirmNative(
        'Download a playlist from your local network?',
        `This playlist address points at ${cleanDisplayText(parsed.host, 200)}, on your local network.\n\n${cleanDisplayText(playlistUrl, 500)}\n\nChannels in it may also point at local addresses. Only continue if you just added this playlist yourself.`,
        'Download'
      );
      if (!approved) return { ok: false, error: 'Playlist download cancelled.' };
      allowedPrivateOrigins.add(parsed.origin);
    }
    try {
      const text = await fetchTextViaMain(
        playlistUrl,
        60000,
        MAX_TEXT_RESPONSE_BYTES,
        // Public playlists go through the DNS-pinned transport
        // with private hops blocked; only a user-confirmed LAN
        // playlist gets the LAN-allowed path (second-pass hunt:
        // the net.fetch check-then-connect TOCTOU was forceable).
        allowedPrivateOrigins.size > 0,
        true,
        allowedPrivateOrigins
      );
      if (!text.includes('#EXTINF')) {
        return { ok: false, error: 'That URL did not return an M3U playlist.' };
      }
      // The user added this source themselves: its host may be on the LAN.
      registerUserStreamHost(playlistUrl);
      // Stream URLs in the fetched playlist are provenanced, so the
      // save that adds them as user channels never prompts (A1) —
      // but private/LAN URLs only when the playlist itself was a
      // user-confirmed LAN source. A public playlist smuggling LAN
      // channels must prompt at save time, not silently grant LAN
      // access (second-pass hunt). The set is capped; overflow
      // clears it (provenance loss prompts, fail-closed).
      if (fetchedPlaylistStreamUrls.size > 20000) {
        fetchedPlaylistStreamUrls.clear();
      }
      const lanConfirmed = allowedPrivateOrigins.size > 0;
      for (const match of text.matchAll(/https?:\/\/[^\s"']+/gi)) {
        const candidate = match[0];
        if (candidate.length > 8192) continue;
        if (!lanConfirmed && urlHostIsPrivateOrLocal(candidate)) continue;
        fetchedPlaylistStreamUrls.add(candidate);
        if (fetchedPlaylistStreamUrls.size > 40000) break;
      }
      return { ok: true, text };
    } catch (error) {
      console.error('Playlist fetch failed:', error instanceof Error ? error.name : 'error');
      return { ok: false, error: 'Could not download that playlist.' };
    }
  });

  handleMain('nassau:save-snapshot', { ok: false }, async (_event, key: unknown, dataUrl: unknown) => {
    if (typeof key !== 'string' || !/^[a-f0-9]{16,64}$/.test(key)) return { ok: false };
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/jpeg;base64,')) {
      return { ok: false };
    }
    const base64 = dataUrl.slice('data:image/jpeg;base64,'.length);
    // 320×180 JPEGs are tens of KB; refuse anything remotely larger.
    if (base64.length > 3_000_000) return { ok: false };
    try {
      const bytes = Buffer.from(base64, 'base64');
      // Verify the decoded bytes really are a JPEG before storing
      // them under a .jpg name (audit L-8/A9).
      if (bytes.length === 0 || bytes.length > MAX_SNAPSHOT_BYTES || !hasJpegMagic(bytes) || !imageWithinDimensionCap(bytes)) {
        return { ok: false };
      }
      const dir = ensurePrivateDir(getIptvSnapshotsDir());
      const filePath = path.join(dir, `${key}.jpg`);
      writePrivateFileSync(filePath, bytes);
      return { ok: true, savedAt: fs.statSync(filePath).mtimeMs };
    } catch (error) {
      console.error('Failed to save IPTV snapshot:', error);
      return { ok: false };
    }
  });

  handleMain('nassau:get-snapshot', { ok: false }, async (_event, key: unknown) => {
    if (typeof key !== 'string' || !/^[a-f0-9]{16,64}$/.test(key)) return { ok: false };
    try {
      const filePath = path.join(getIptvSnapshotsDir(), `${key}.jpg`);
      // Size-capped read + JPEG magic re-check (L-8): an oversize
      // or non-JPEG file in the snapshot dir is never served.
      const buf = readFileWithinCapSync(filePath, MAX_SNAPSHOT_BYTES);
      if (!buf || !hasJpegMagic(buf) || !imageWithinDimensionCap(buf)) return { ok: false };
      return {
        ok: true,
        dataUrl: `data:image/jpeg;base64,${buf.toString('base64')}`,
        savedAt: fs.statSync(filePath).mtimeMs,
      };
    } catch {
      return { ok: false };
    }
  });

  handleMain('nassau:load-iptv-health', {}, async () => {
    return loadHealthFromDisk();
  });

  handleMain('nassau:save-iptv-health', { ok: false }, async (_event, map: unknown) => {
    return saveHealthToDisk(map);
  });

  handleMain(
    'nassau:cleanup-caches',
    { ok: false, removedSnapshots: 0, removedCovers: 0, evictedExtractedDirs: 0 },
    async (_event, payload: unknown) => {
      const raw = (payload ?? {}) as Partial<CleanupPayload>;
      const strings = (value: unknown): string[] =>
        Array.isArray(value)
          ? value.filter((v): v is string => typeof v === 'string').slice(0, 100_000)
          : [];
      return cleanupCaches({
        snapshotKeys: strings(raw.snapshotKeys),
        coverPaths: strings(raw.coverPaths),
        extractedPaths: strings(raw.extractedPaths),
      });
    }
  );

  /* --- Standalone IPTV player window --- */
  handleMain('nassau:open-player', { ok: false }, async (_event, payload: PlayerPayload) => {
    if (!payload || !parseHttpUrl(payload.streamUrl)) {
      return { ok: false };
    }
    // Main decides LAN policy from the saved library: only channels
    // the user added themselves may point at private/LAN hosts.
    const channel = stateItems(currentState()).find(
      (i) => i.sourceType === 'channel' && i.streamUrl === payload.streamUrl
    );
    const allowPrivateHosts = channel?.channelOrigin === 'user';
    if (!allowPrivateHosts && urlHostIsPrivateOrLocal(payload.streamUrl)) {
      return { ok: false };
    }
    openPlayerWindow({
      streamUrl: payload.streamUrl,
      title:
        typeof payload.title === 'string'
          ? cleanDisplayText(payload.title, 200)
          : 'Nassau Player',
      subtitle:
        typeof payload.subtitle === 'string'
          ? cleanDisplayText(payload.subtitle, 200)
          : undefined,
      language: typeof payload.language === 'string' ? payload.language : 'en',
      allowPrivateHosts,
    });
    return { ok: true };
  });

  handlePlayer('nassau:get-player-payload', null, async () => pendingPlayerPayload);

  handlePlayer('nassau:player-set-fullscreen', false, async (_event, on: unknown) => {
    if (!playerWindow || playerWindow.isDestroyed()) return false;
    playerWindow.setFullScreen(on === true);
    return playerWindow.isFullScreen();
  });

  handlePlayer('nassau:player-get-fullscreen', false, async () =>
    playerWindow && !playerWindow.isDestroyed() ? playerWindow.isFullScreen() : false
  );

  ipcMain.on('nassau:player-result', (event, streamUrl: unknown, ok: unknown) => {
    if (!isPlayerSender(event)) return;
    if (typeof streamUrl !== 'string') return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('nassau:playback-result', streamUrl, ok === true);
    }
  });

  ipcMain.on('nassau:update-player-language', (event, language: unknown) => {
    if (!isMainSender(event)) return;
    if (typeof language !== 'string') return;
    if (pendingPlayerPayload) pendingPlayerPayload.language = language;
    if (playerWindow && !playerWindow.isDestroyed()) {
      playerWindow.webContents.send('nassau:player-language', language);
    }
  });

  handleMain('nassau:open-external', { ok: false }, async (_event, rawUrl: unknown) => {
    if (parseHttpUrl(rawUrl)) {
      return { ok: await openExternalConfirmed((rawUrl as string).trim()) };
    }
    return { ok: false };
  });

  handleMain(
    'nassau:launch-item',
    { ok: false, message: 'Launching is unavailable.' },
    async (_event, payload: { itemId?: unknown }) => {
      // The renderer sends item identity only. Commands, targets and
      // trust decisions are resolved here from the validated state
      // and main-side detection (H3).
      return launchItemById(payload?.itemId);
    }
  );

  handleMain('nassau:delete-cached-data', { ok: false }, async (_event, payload: unknown) => {
    const raw = (payload ?? {}) as {
      snapshotKeys?: unknown;
      coverPaths?: unknown;
      extractedPaths?: unknown;
      protonItemIds?: unknown;
      healthUrls?: unknown;
      coverMissItems?: unknown;
    };
    const strings = (value: unknown): string[] =>
      Array.isArray(value)
        ? value.filter((v): v is string => typeof v === 'string').slice(0, 100_000)
        : [];
    try {
      // Cascading delete (M3): removing a channel/item removes its
      // snapshot, cached cover, extracted ROM files, Proton prefix
      // and health record right away — not at the next cleanup pass.
      for (const key of strings(raw.snapshotKeys)) {
        if (!/^[a-f0-9]{16,64}$/.test(key)) continue;
        fs.rmSync(path.join(getIptvSnapshotsDir(), `${key}.jpg`), { force: true });
      }
      const coverDir = getCoverCacheDir();
      for (const coverPath of strings(raw.coverPaths)) {
        if (!path.isAbsolute(coverPath)) continue;
        const canonical = canonicalPath(coverPath);
        if (!isPathWithinDir(canonical, coverDir)) continue;
        fs.rmSync(canonical, { force: true });
      }
      const extractedRoot = getExtractedRomsDir();
      for (const extractedPath of strings(raw.extractedPaths)) {
        if (!path.isAbsolute(extractedPath)) continue;
        const canonical = canonicalPath(extractedPath);
        if (!isPathWithinDir(canonical, extractedRoot)) continue;
        const rel = path.relative(canonicalPath(extractedRoot), canonical);
        const top = rel.split(path.sep)[0];
        if (top) {
          fs.rmSync(path.join(canonicalPath(extractedRoot), top), {
            recursive: true,
            force: true,
          });
        }
      }
      for (const itemId of strings(raw.protonItemIds)) {
        if (!itemId) continue;
        // Current hashed name plus the pre-B20 legacy name.
        for (const safe of [
          protonPrefixName(itemId),
          itemId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64),
        ]) {
          if (!safe) continue;
          fs.rmSync(path.join(getProtonPrefixesDir(), safe), {
            recursive: true,
            force: true,
          });
        }
      }
      const healthUrls = strings(raw.healthUrls);
      if (healthUrls.length > 0) {
        const health = loadHealthFromDisk();
        let changed = false;
        for (const url of healthUrls) {
          if (url in health) {
            delete health[url];
            changed = true;
          }
        }
        if (changed) saveHealthToDisk(health);
      }
      // Deleted items lose their cover-miss entries too, so a
      // re-added title is not stuck behind a stale 30-day miss and
      // deleted titles don't linger on disk (B14).
      if (Array.isArray(raw.coverMissItems)) {
        const items = raw.coverMissItems
          .filter(
            (i): i is { title?: unknown; sourceType?: unknown } =>
              typeof i === 'object' && i !== null
          )
          .slice(0, 100_000);
        pruneCoverMisses(items);
      }
      return { ok: true };
    } catch (error) {
      console.error('Failed to delete cached data:', error);
      return { ok: false };
    }
  });

  handleMain('nassau:clear-data', { ok: false }, async (_event, kind: unknown) => {
    try {
      switch (kind) {
        case 'snapshots': {
          const dir = getIptvSnapshotsDir();
          for (const entry of fs.readdirSync(dir)) {
            fs.rmSync(path.join(dir, entry), { force: true });
          }
          return { ok: true };
        }
        case 'covers': {
          const dir = getCoverCacheDir();
          for (const entry of fs.readdirSync(dir)) {
            fs.rmSync(path.join(dir, entry), { force: true });
          }
          fs.rmSync(getCoverMissesPath(), {
            force: true,
          });
          return { ok: true };
        }
        case 'extracted': {
          const dir = getExtractedRomsDir();
          for (const entry of fs.readdirSync(dir)) {
            fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
          }
          return { ok: true };
        }
        case 'health': {
          return saveHealthToDisk({});
        }
        case 'achievements': {
          // RA game lists + Steam schemas/global percentages (B14).
          clearAchievementsCache();
          return { ok: true };
        }
        case 'browser-cache': {
          // The app shell session plus every web-bookmark
          // partition: this button promises a logout, so bookmark
          // logins (cookies, local storage, IndexedDB, HTTP auth)
          // go too, along with any orphaned partitions.
          await session.defaultSession.clearCache();
          await session.defaultSession.clearStorageData();
          await session.defaultSession.clearAuthCache();
          // Player session is in-memory only, but clear it too so
          // no stream cache survives the button press.
          const playerSession = session.fromPartition(PLAYER_PARTITION);
          await playerSession.clearCache();
          await playerSession.clearStorageData();
          await playerSession.clearAuthCache();
          const livePartitions = stateBookmarks(currentState())
            .map((b) => (typeof b.id === 'string' ? b.id : ''))
            .filter(Boolean)
            .map((id) => partitionForBookmark(id));
          const wipedLive = await wipeWebPartitions(
            livePartitions,
            webSessionCleanupDeps()
          );
          const swept = await sweepOrphanWebPartitions();
          return { ok: wipedLive && swept };
        }
        default:
          return { ok: false };
      }
    } catch (error) {
      console.error('Failed to clear data:', error);
      return { ok: false };
    }
  });
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}
app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

/**
 * Widevine CDM (Castlabs Electron): start the component install early
 * so the download overlaps the rest of startup. Bounded wait — if the
 * CDM can't install (offline, component service down), the app still
 * starts and DRM content simply stays unavailable, as on stock
 * Electron. Windows are created only after this settles.
 */
async function waitForWidevineComponents(): Promise<void> {
  const timeoutMs = 15_000;
  try {
    const results = await Promise.race([
      components.whenReady(),
      new Promise<never>((_resolve, reject) => {
        setTimeout(() => reject(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
    console.log(`[widevine] components ready: ${JSON.stringify(results)}`);
    console.log(`[widevine] status: ${JSON.stringify(components.status())}`);
  } catch (err) {
    console.log(
      `[widevine] CDM unavailable, continuing without DRM: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return;
  const widevineReady = waitForWidevineComponents();
  // Session guards + permission handlers (default deny-all, player
  // fullscreen-only) are registered in registerNetworkGuards below,
  // before any window exists.
  migrateLegacyProfile();
  await initEncryption();
  // Apply the saved icon variant before the first window exists, so
  // the taskbar/launcher icons are right from launch.
  const bootState = loadStateFromDisk();
  applyIconVariant((bootState?.display as StateRecord | undefined)?.iconVariant);
  // Self-healing: wipe web partitions no live bookmark backs
  // (leftovers from before delete-cleanup existed). Gated on a
  // successful state load so a transient read failure can never
  // wipe live logins.
  if (bootState) void sweepOrphanWebPartitions();
  // TV Remote: restore pairings; start the server only if the user
  // left it enabled (off by default on fresh profiles).
  {
    const savedRemote = bootState?.tvRemote as StateRecord | undefined;
    const savedDevices = Array.isArray(savedRemote?.devices) ? savedRemote.devices : [];
    // loadDevices migrates pre-expiry records (issued-at from
    // createdAt, +30 days), drops already-expired tokens, and
    // re-sanitizes names; re-persist when it changed anything.
    const devicesMigrated = tvRemote.pairing.loadDevices(
      savedDevices as typeof tvRemote.pairing.devices
    );
    if (devicesMigrated) persistTvRemote();
    tvRemoteEnabled = savedRemote?.enabled === true;
    const savedSystem = bootState?.tvRemoteSystem as StoredRestoreToken | undefined;
    const decoded = decodeRestoreToken(savedSystem, restoreTokenCrypto());
    portalRestoreToken = decoded.token;
    if (decoded.migrated) {
      // Legacy plaintext token + keyring present: re-persist now so
      // the plaintext field is replaced by the encrypted blob.
      persistTvRemoteSystem();
    }
    if (tvRemoteEnabled) {
      try {
        await tvRemote.start(TV_REMOTE_PORT);
      } catch {
        await tvRemote.start(0).catch(() => {});
      }
    }
  }
  registerNetworkGuards();
  setCoverHostResolver(resolveHostAddresses);
  setMetadataHostResolver(resolveHostAddresses);
  setAchievementsHostResolver(resolveHostAddresses);
  registerMediaProtocol();
  registerIpcHandlers();
  await widevineReady;
  createWindow();
  // A profile with the remote on starts the system-input session
  // alongside it, in whichever mode it comes back.
  maybeEnsureSystemInput();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  flushMediaRegistry();
});
