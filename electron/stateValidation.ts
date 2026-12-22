import * as path from 'node:path';
import {
  cleanDisplayText,
  isPathWithinDir,
  parseHttpUrl,
  stripBidiControls,
  urlHostIsPrivateOrLocal,
} from './security';
import { MAX_WEB_BOOKMARKS, validateWebUrl } from './webBookmarks';
import { validateItemMetadata, validateProtonDbInfo } from './metadataParse';
import { validateAchievementData } from './achievementsParse';
import { DEVICE_TOKEN_TTL_MS } from './tvRemote';
import { REMOVED_BUILTIN_THEME_IDS } from './themePacks';

/**
 * Schema validation for nassau-state.json (H3/L1).
 *
 * The state file is user-writable data: a planted or corrupted file must
 * not become a launch vector or white-screen the app. Validation runs
 * in the main process on both load and save. Known fields are checked
 * and sanitized (enums, caps, URL schemes, absolute paths, bidi
 * stripping); unknown fields are dropped. Structurally broken state
 * returns null so the caller can back the file up and start fresh.
 */

type Json = Record<string, unknown>;

const MAX_TABS = 1000;
const MAX_SUBSECTIONS = 10000;
const MAX_ITEMS = 100000;
const MAX_RECENT = 100;
const MAX_TRACKS = 1000;

// Keep in sync with TAB_ICONS in src/types.ts (the picker's allowlist).
const TAB_ICONS = new Set([
  'gamepad', 'film', 'tv', 'music', 'folder', 'sparkles', 'antenna', 'globe',
  'play', 'clapperboard', 'radio', 'podcast', 'book', 'newspaper', 'trophy',
  'star', 'heart', 'headphones', 'disc', 'camera', 'mic', 'joystick',
  'rocket', 'library',
]);
const SOURCE_TYPES = new Set([
  'steam', 'emulator', 'exe', 'native', 'movie', 'show', 'music', 'channel', 'custom',
]);
const LANGUAGES = new Set(['en', 'es', 'fr', 'de', 'pt', 'it', 'nl', 'ru', 'ja', 'ko', 'zh', 'ar']);
const ICON_VARIANTS = new Set(['chrome', 'classic', 'white-dark', 'sunset', 'gold']);

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  return stripBidiControls(value).slice(0, max);
}

function displayStr(value: unknown, max = 300): string {
  return cleanDisplayText(value, max);
}

function idStr(value: unknown): string | null {
  const s = str(value, 128);
  return s && s.length > 0 ? s : null;
}

function finiteNumber(value: unknown, fallback: number, min?: number, max?: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  let n = value;
  if (min !== undefined) n = Math.max(min, n);
  if (max !== undefined) n = Math.min(max, n);
  return n;
}

function boolOrUndefined(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

/**
 * Desktop color settings are #rrggbb hex, same shape theme tokens
 * require (audit A15). Anything else falls back to the default, so
 * a crafted state cannot smuggle arbitrary CSS values into style
 * bindings. The accent additionally allows the 'chroma' sentinel
 * (animated accent), handled at its call site.
 */
function hexColor(value: unknown, fallback: string): string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)
    ? value
    : fallback;
}

function absPath(value: unknown): string | undefined {
  const s = str(value, 4096);
  if (!s) return undefined;
  return path.isAbsolute(s) ? s : undefined;
}

function httpUrl(value: unknown): string | undefined {
  const s = str(value, 8192);
  if (!s) return undefined;
  return parseHttpUrl(s) ? s : undefined;
}

/**
 * A launch target: an absolute filesystem path, a Steam run URL
 * (steam://rungameid/<appid>, the form Scan Steam stores), or an
 * http(s) URL (the launch path opens those externally). Anything else
 * — relative paths, javascript:/file: schemes, other steam:// forms —
 * is dropped.
 */
function targetRef(value: unknown): string | undefined {
  const s = str(value, 8192)?.trim();
  if (!s) return undefined;
  if (path.isAbsolute(s)) return s;
  const steam = /^steam:\/\/rungameid\/(\d{1,12})$/.exec(s);
  if (steam) return `steam://rungameid/${steam[1]}`;
  if (parseHttpUrl(s)) return s;
  return undefined;
}

/**
 * Recover a Steam target dropped by the pre-fix validator (which only
 * accepted absolute paths): a steam item with no target gets its
 * steam:// URL back from the two shapes Scan Steam itself writes —
 * the item id `item-steam-<appid>-<timestamp>` or the subtitle
 * `Steam • AppID <appid>`. App ids are digit-validated.
 */
function recoverSteamTarget(id: string, subtitle: string | undefined): string | undefined {
  const fromId = /^item-steam-(\d{1,12})-\d+$/.exec(id);
  if (fromId) return `steam://rungameid/${fromId[1]}`;
  if (subtitle) {
    const fromSubtitle = /Steam\s*•\s*AppID\s*(\d{1,12})\b/.exec(subtitle);
    if (fromSubtitle) return `steam://rungameid/${fromSubtitle[1]}`;
  }
  return undefined;
}

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.bmp', '.avif']);
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.ogg', '.flac', '.m4a']);

function mediaRef(value: unknown): string | undefined {
  const s = str(value, 8192);
  if (!s) return undefined;
  if (s.startsWith('data:image/') && s.length <= 8 * 1024 * 1024) return s;
  // F5: a local cover/background path must actually look like an
  // image — a crafted state must not register arbitrary files.
  if (path.isAbsolute(s) && IMAGE_EXTS.has(path.extname(s).toLowerCase())) return s;
  return undefined;
}

function validateTab(raw: unknown): Json | null {
  if (!isRecord(raw)) return null;
  const id = idStr(raw.id);
  if (!id) return null;
  const kind =
    raw.kind === 'iptv' || raw.kind === 'library' || raw.kind === 'web' ? raw.kind : undefined;
  const tab: Json = {
    id,
    name: displayStr(raw.name, 120) || 'Tab',
    // Unknown icons fall back to the tab kind's default, never to a
    // renderer-chosen string.
    icon: TAB_ICONS.has(raw.icon as string)
      ? raw.icon
      : kind === 'web'
        ? 'globe'
        : kind === 'iptv'
          ? 'antenna'
          : 'folder',
  };
  if (kind) tab.kind = kind;
  const defaultsLoaded = boolOrUndefined(raw.defaultsLoaded);
  if (defaultsLoaded !== undefined) tab.defaultsLoaded = defaultsLoaded;
  return tab;
}

function validateSubsection(raw: unknown): Json | null {
  if (!isRecord(raw)) return null;
  const id = idStr(raw.id);
  const tabId = idStr(raw.tabId);
  if (!id || !tabId) return null;
  const sub: Json = {
    id,
    tabId,
    name: displayStr(raw.name, 200) || 'Section',
    order: finiteNumber(raw.order, 0),
    createdAt: finiteNumber(raw.createdAt, 0, 0),
  };
  if (raw.parentId === null) sub.parentId = null;
  else {
    const parentId = idStr(raw.parentId);
    if (parentId) sub.parentId = parentId;
  }
  const cover = mediaRef(raw.coverImage);
  if (cover) sub.coverImage = cover;
  const description = str(raw.description, 5000);
  if (description) sub.description = description;
  return sub;
}

function validateItem(raw: unknown): Json | null {
  if (!isRecord(raw)) return null;
  const id = idStr(raw.id);
  const tabId = idStr(raw.tabId);
  if (!id || !tabId) return null;
  if (!SOURCE_TYPES.has(raw.sourceType as string)) return null;
  const item: Json = {
    id,
    tabId,
    subsectionId: raw.subsectionId === null ? null : (idStr(raw.subsectionId) ?? null),
    title: displayStr(raw.title, 300) || 'Untitled',
    sourceType: raw.sourceType,
    order: finiteNumber(raw.order, 0),
    createdAt: finiteNumber(raw.createdAt, 0, 0),
  };
  const subtitle = str(raw.subtitle, 500);
  if (subtitle) item.subtitle = subtitle;
  const cover = mediaRef(raw.coverImage);
  if (cover) item.coverImage = cover;
  let targetPath = targetRef(raw.targetPath);
  if (!targetPath && raw.sourceType === 'steam') {
    targetPath = recoverSteamTarget(id, subtitle);
  }
  if (targetPath) item.targetPath = targetPath;
  const launchArgs = str(raw.launchArgs, 4096);
  if (launchArgs) item.launchArgs = launchArgs;
  if (raw.exeRunner === 'wine' || raw.exeRunner === 'proton') item.exeRunner = raw.exeRunner;
  const protonDir = absPath(raw.protonDir);
  if (protonDir) item.protonDir = protonDir;
  const steamRoot = absPath(raw.steamRoot);
  if (steamRoot) item.steamRoot = steamRoot;
  const lastOpenedAt = raw.lastOpenedAt;
  if (typeof lastOpenedAt === 'number' && Number.isFinite(lastOpenedAt)) {
    item.lastOpenedAt = lastOpenedAt;
  }
  const streamUrl = httpUrl(raw.streamUrl);
  if (streamUrl) item.streamUrl = streamUrl;
  const logoUrl = str(raw.logoUrl, 8192);
  if (logoUrl && (parseHttpUrl(logoUrl) || logoUrl.startsWith('data:image/'))) {
    // Catalog channels never carry private-host logos (B9): the M3U
    // parser drops them, and crafted state gets the same rule here.
    const catalogPrivateLogo =
      raw.channelOrigin !== 'user' &&
      !logoUrl.startsWith('data:image/') &&
      urlHostIsPrivateOrLocal(logoUrl);
    if (!catalogPrivateLogo) item.logoUrl = logoUrl;
  }
  const countryCode = str(raw.countryCode, 8);
  if (countryCode) item.countryCode = countryCode.toUpperCase();
  const countryName = str(raw.countryName, 120);
  if (countryName) item.countryName = countryName;
  const favorite = boolOrUndefined(raw.favorite);
  if (favorite !== undefined) item.favorite = favorite;
  const category = str(raw.category, 200);
  if (category) item.category = category;
  if (Array.isArray(raw.languages)) {
    const languages = raw.languages
      .filter((l): l is string => typeof l === 'string' && /^[a-z]{2}$/.test(l))
      .slice(0, 4);
    if (languages.length > 0) item.languages = [...new Set(languages)];
  }
  if (raw.channelOrigin === 'catalog' || raw.channelOrigin === 'user') {
    item.channelOrigin = raw.channelOrigin;
  }
  /* --- Round-3 detail-page fields (all bounded) --- */
  if (
    raw.progress === 'not-started' ||
    raw.progress === 'in-progress' ||
    raw.progress === 'completed'
  ) {
    item.progress = raw.progress;
  }
  if (typeof raw.playtimeSeconds === 'number' && Number.isFinite(raw.playtimeSeconds)) {
    item.playtimeSeconds = Math.min(100 * 365 * 24 * 3600, Math.max(0, Math.floor(raw.playtimeSeconds)));
  }
  if (typeof raw.lastPlayedAt === 'number' && Number.isFinite(raw.lastPlayedAt) && raw.lastPlayedAt >= 0) {
    item.lastPlayedAt = raw.lastPlayedAt;
  }
  const metadata = validateItemMetadata(raw.metadata);
  if (metadata) item.metadata = metadata;
  const protondb = validateProtonDbInfo(raw.protondb);
  if (protondb) item.protondb = protondb;
  const manualPath = absPath(raw.manualPath);
  if (manualPath && path.extname(manualPath).toLowerCase() === '.pdf') {
    item.manualPath = manualPath;
  }
  const controlsImagePath = absPath(raw.controlsImagePath);
  if (controlsImagePath && IMAGE_EXTS.has(path.extname(controlsImagePath).toLowerCase())) {
    item.controlsImagePath = controlsImagePath;
  }
  const setHealth = str(raw.setHealth, 300);
  if (setHealth) item.setHealth = setHealth;
  const missingBios = str(raw.missingBios, 200);
  if (missingBios) item.missingBios = missingBios;
  const missingEmulatorId = str(raw.missingEmulatorId, 64);
  if (missingEmulatorId && /^[a-z0-9-]+$/.test(missingEmulatorId)) {
    item.missingEmulatorId = missingEmulatorId;
  }
  const achievementCache = validateAchievementData(raw.achievementCache);
  if (achievementCache) item.achievementCache = achievementCache;
  if (
    typeof raw.raGameId === 'number' &&
    Number.isInteger(raw.raGameId) &&
    raw.raGameId > 0 &&
    raw.raGameId <= 10000000
  ) {
    item.raGameId = raw.raGameId;
  }
  return item;
}

const WEB_COVER_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.ico']);

/**
 * A web-bookmark cover is written only by the main-process fetcher
 * into the cover-cache dir, so a stored coverPath is kept only when
 * it resolves inside that dir (canonical/symlink-aware containment,
 * the same isPathWithinDir the media allowlist uses) and carries an
 * image extension the fetcher writes. A crafted state pointing a
 * bookmark cover at an arbitrary file — or through a symlink out of
 * the cache — loses the field. Without a known cache dir (callers
 * that cannot name one), the field is dropped rather than trusted.
 */
function webCoverRef(value: unknown, coverCacheDir: string | undefined): string | undefined {
  const s = str(value, 4096);
  if (!s || !coverCacheDir) return undefined;
  if (!path.isAbsolute(s)) return undefined;
  if (!WEB_COVER_EXTS.has(path.extname(s).toLowerCase())) return undefined;
  return isPathWithinDir(s, coverCacheDir) ? s : undefined;
}

function validateWebBookmark(raw: unknown, coverCacheDir?: string): Json | null {
  if (!isRecord(raw)) return null;
  const id = idStr(raw.id);
  const tabId = idStr(raw.tabId);
  if (!id || !tabId) return null;
  // Only http/https bookmarks survive; a crafted state must not plant
  // a file:// or javascript: navigation in the embedded web view.
  const url = validateWebUrl(raw.url);
  if (!url) return null;
  const bookmark: Json = {
    id,
    tabId,
    title: displayStr(raw.title, 200) || 'Site',
    url,
    order: finiteNumber(raw.order, 0),
    createdAt: finiteNumber(raw.createdAt, 0, 0),
  };
  const coverPath = webCoverRef(raw.coverPath, coverCacheDir);
  if (coverPath) bookmark.coverPath = coverPath;
  const coverCheckedAt = raw.coverCheckedAt;
  if (
    typeof coverCheckedAt === 'number' &&
    Number.isFinite(coverCheckedAt) &&
    coverCheckedAt >= 0
  ) {
    bookmark.coverCheckedAt = coverCheckedAt;
  }
  return bookmark;
}

function validateDisplay(raw: unknown): Json {
  const d = isRecord(raw) ? raw : {};
  const out: Json = {
    baseMode: d.baseMode === 'light' ? 'light' : 'dark',
    visualStyle: d.visualStyle === 'chroma' ? 'chroma' : 'ubuntu-default',
    accentColor: d.accentColor === 'chroma' ? 'chroma' : hexColor(d.accentColor, '#e95420'),
    backgroundType: ['none', 'solid', 'image', 'live'].includes(d.backgroundType as string)
      ? d.backgroundType
      : 'none',
    backgroundColor: hexColor(d.backgroundColor, '#1a1a1a'),
    backgroundPath:
      typeof d.backgroundPath === 'string' &&
      IMAGE_EXTS.has(path.extname(d.backgroundPath).toLowerCase())
        ? (absPath(d.backgroundPath) ?? '')
        : '',
    backgroundBlur: finiteNumber(d.backgroundBlur, 0, 0, 32),
    backgroundDim: finiteNumber(d.backgroundDim, 0, 0, 85),
    cardOpacity: finiteNumber(d.cardOpacity, 100, 35, 100),
    cardSize: ['compact', 'standard', 'large'].includes(d.cardSize as string)
      ? d.cardSize
      : 'standard',
    showBadges: d.showBadges !== false,
    // Unknown/missing icon variants fall back to the packaged default.
    iconVariant: ICON_VARIANTS.has(d.iconVariant as string) ? d.iconVariant : 'classic',
  };
  const autoFetch = boolOrUndefined(d.autoFetchCovers);
  if (autoFetch !== undefined) out.autoFetchCovers = autoFetch;
  if (LANGUAGES.has(d.language as string)) out.language = d.language;
  const snapshots = boolOrUndefined(d.channelSnapshots);
  if (snapshots !== undefined) out.channelSnapshots = snapshots;
  const checks = boolOrUndefined(d.checkChannelsAutomatically);
  if (checks !== undefined) out.checkChannelsAutomatically = checks;
  if (d.healthCheckMode === 'off' || d.healthCheckMode === 'visible' || d.healthCheckMode === 'all') {
    out.healthCheckMode = d.healthCheckMode;
  }
  const coverConsent = boolOrUndefined(d.coverFetchConsent);
  if (coverConsent !== undefined) out.coverFetchConsent = coverConsent;
  const tvMode = boolOrUndefined(d.tvMode);
  if (tvMode !== undefined) out.tvMode = tvMode;
  const tvRemoteAutoStarted = boolOrUndefined(d.tvRemoteAutoStarted);
  if (tvRemoteAutoStarted !== undefined) out.tvRemoteAutoStarted = tvRemoteAutoStarted;
  // TV theme id: pattern-bounded here; an id that names no installed
  // theme resolves to the Default theme at render time. Ids of
  // built-in themes removed in the v0.5.5 cleanup migrate to
  // Default outright, so the saved state never points at a theme
  // that no longer exists.
  if (typeof d.tvThemeId === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(d.tvThemeId)) {
    out.tvThemeId = REMOVED_BUILTIN_THEME_IDS.includes(d.tvThemeId)
      ? 'default'
      : d.tvThemeId;
  }
  const screensaverDelay = finiteNumber(d.screensaverDelayMin, 0, 0, 120);
  if (screensaverDelay > 0) out.screensaverDelayMin = Math.round(screensaverDelay);
  return out;
}

const MAX_PLAY_LOG = 5000;

/** Play-session log: bounded records feeding playtime + monthly recap. */
function validatePlayLog(raw: unknown, itemIds: Set<string>): Json[] {
  if (!Array.isArray(raw)) return [];
  const out: Json[] = [];
  for (const rec of raw.slice(-MAX_PLAY_LOG)) {
    if (!isRecord(rec)) continue;
    const itemId = idStr(rec.itemId);
    if (!itemId || !itemIds.has(itemId)) continue;
    out.push({
      itemId,
      startedAt: finiteNumber(rec.startedAt, 0, 0),
      seconds: Math.min(7 * 24 * 3600, Math.max(0, Math.floor(finiteNumber(rec.seconds, 0, 0)))),
    });
  }
  return out;
}

/**
 * Achievement-provider settings. API keys follow the IPTV
 * credential treatment: `enc:v1:` safeStorage blobs when a keyring
 * exists, plaintext only as the 0600 no-keyring fallback. Main is
 * authoritative — it strips keys before state reaches the renderer
 * (only raKeySet/steamKeySet booleans cross) and re-attaches the
 * stored form on save. Validation here bounds every shape so a
 * crafted state cannot plant an oversized or malformed blob.
 */
function validateDetailSettings(raw: unknown): Json | null {
  if (!isRecord(raw)) return null;
  const out: Json = {};
  const username = str(raw.raUsername, 64);
  if (username && /^[A-Za-z0-9_.-]+$/.test(username)) out.raUsername = username;
  if (typeof raw.steamId === 'string' && /^\d{17}$/.test(raw.steamId)) {
    out.steamId = raw.steamId;
  }
  for (const key of ['raApiKey', 'steamApiKey'] as const) {
    const value = raw[key];
    if (
      typeof value === 'string' &&
      value.length >= 8 &&
      value.length <= 128 &&
      !/[\u0000-\u001f\u007f\s]/.test(value)
    ) {
      out[key] = value;
    }
  }
  for (const key of ['raApiKeyEnc', 'steamApiKeyEnc'] as const) {
    const value = raw[key];
    if (
      typeof value === 'string' &&
      value.startsWith('enc:v1:') &&
      value.length > 'enc:v1:'.length &&
      value.length <= 4096 &&
      /^[A-Za-z0-9+/=]+$/.test(value.slice('enc:v1:'.length))
    ) {
      out[key] = value;
    }
  }
  const raKeySet = boolOrUndefined(raw.raKeySet);
  if (raKeySet !== undefined) out.raKeySet = raKeySet;
  const steamKeySet = boolOrUndefined(raw.steamKeySet);
  if (steamKeySet !== undefined) out.steamKeySet = steamKeySet;
  return Object.keys(out).length > 0 ? out : null;
}

function validateTrim(raw: unknown): Json {
  const t = isRecord(raw) ? raw : {};
  const options = [
    'chroma', 'ubuntu-orange', 'chroma-violet', 'electric-cyan',
    'emerald', 'rose', 'amber-gold', 'custom',
  ];
  return {
    colorOption: options.includes(t.colorOption as string) ? t.colorOption : 'chroma',
    customColor: hexColor(t.customColor, '#e95420'),
    windowShadow: t.windowShadow !== false,
    sidebarSpacer: t.sidebarSpacer !== false,
    buttonTrim: t.buttonTrim !== false,
  };
}

function validateAudio(raw: unknown): Json {
  const a = isRecord(raw) ? raw : {};
  const playlistFolder = absPath(a.playlistFolder);
  const tracks: Json[] = [];
  if (Array.isArray(a.tracks)) {
    for (const t of a.tracks.slice(0, MAX_TRACKS)) {
      if (!isRecord(t)) continue;
      const id = idStr(t.id);
      const trackPath = absPath(t.path);
      if (!id || !trackPath) continue;
      // F2: a track path must carry an audio extension, and when a
      // playlist folder is set the track must live inside it (the
      // folder scan is the pool's source; the startup rescan
      // re-derives it). A crafted state can no longer point tracks
      // at arbitrary media files elsewhere on disk.
      if (!AUDIO_EXTS.has(path.extname(trackPath).toLowerCase())) continue;
      if (playlistFolder) {
        // Symlink-aware containment (audit B23): a track symlink
        // inside the folder pointing outside it is dropped, not
        // just lexical `..` escapes.
        if (!isPathWithinDir(trackPath, playlistFolder)) continue;
      }
      tracks.push({ id, name: displayStr(t.name, 300) || 'Track', path: trackPath });
    }
  }
  const audio: Json = {
    enabled: a.enabled !== false,
    volume: finiteNumber(a.volume, 0.5, 0, 1),
    loop: a.loop === true,
    pauseOnLaunch: a.pauseOnLaunch !== false,
    tracks,
    currentTrackId: idStr(a.currentTrackId),
  };
  if (playlistFolder) audio.playlistFolder = playlistFolder;
  const shuffle = boolOrUndefined(a.shuffle);
  if (shuffle !== undefined) audio.shuffle = shuffle;
  return audio;
}

/**
 * Validate + sanitize a parsed state object. Returns null when the
 * structure is unusable (caller backs up the file and starts fresh).
 */
export function validateState(raw: unknown, coverCacheDir?: string): Json | null {
  if (!isRecord(raw)) return null;
  if (!Array.isArray(raw.tabs) || !Array.isArray(raw.items)) return null;

  const tabs: Json[] = [];
  const tabIds = new Set<string>();
  for (const t of raw.tabs.slice(0, MAX_TABS)) {
    const tab = validateTab(t);
    if (tab && !tabIds.has(tab.id as string)) {
      tabIds.add(tab.id as string);
      tabs.push(tab);
    }
  }
  if (tabs.length === 0) return null;

  const subsections: Json[] = [];
  const subIds = new Set<string>();
  if (Array.isArray(raw.subsections)) {
    for (const s of raw.subsections.slice(0, MAX_SUBSECTIONS)) {
      const sub = validateSubsection(s);
      if (sub && tabIds.has(sub.tabId as string) && !subIds.has(sub.id as string)) {
        subIds.add(sub.id as string);
        subsections.push(sub);
      }
    }
  }

  const items: Json[] = [];
  const itemIds = new Set<string>();
  for (const i of raw.items.slice(0, MAX_ITEMS)) {
    const item = validateItem(i);
    if (!item || itemIds.has(item.id as string)) continue;
    if (!tabIds.has(item.tabId as string)) continue;
    if (item.subsectionId !== null && !subIds.has(item.subsectionId as string)) {
      item.subsectionId = null;
    }
    itemIds.add(item.id as string);
    items.push(item);
  }

  const recent: Json[] = [];
  if (Array.isArray(raw.recent)) {
    for (const r of raw.recent.slice(0, MAX_RECENT)) {
      if (!isRecord(r) || r.kind !== 'subsection') continue;
      const id = idStr(r.id);
      const tabId = idStr(r.tabId);
      const subsectionId = idStr(r.subsectionId);
      if (!id || !tabId || !subsectionId) continue;
      const entry: Json = {
        id, kind: 'subsection', tabId, subsectionId,
        label: displayStr(r.label, 300),
      };
      const context = str(r.contextLabel, 300);
      if (context) entry.contextLabel = context;
      recent.push(entry);
    }
  }

  const webBookmarks: Json[] = [];
  const webBookmarkIds = new Set<string>();
  if (Array.isArray(raw.webBookmarks)) {
    for (const b of raw.webBookmarks.slice(0, MAX_WEB_BOOKMARKS)) {
      const bookmark = validateWebBookmark(b, coverCacheDir);
      if (!bookmark || webBookmarkIds.has(bookmark.id as string)) continue;
      // Bookmarks belong to web tabs only; orphans are dropped.
      const owner = tabs.find((t) => t.id === bookmark.tabId);
      if (!owner || owner.kind !== 'web') continue;
      webBookmarkIds.add(bookmark.id as string);
      webBookmarks.push(bookmark);
    }
  }

  const emulatorDefaults: Record<string, string> = {};
  if (isRecord(raw.emulatorDefaults)) {
    for (const [k, v] of Object.entries(raw.emulatorDefaults).slice(0, 200)) {
      const key = str(k, 64);
      const val = str(v, 128);
      if (key && val) emulatorDefaults[key] = val;
    }
  }

  const state: Json = {
    tabs,
    subsections,
    items,
    recent,
    activeTabId: tabIds.has(raw.activeTabId as string)
      ? raw.activeTabId
      : (tabs[0].id as string),
    activeSubsectionId:
      typeof raw.activeSubsectionId === 'string' && subIds.has(raw.activeSubsectionId)
        ? raw.activeSubsectionId
        : null,
    sortMode: ['custom', 'name-asc', 'name-desc', 'recent', 'source'].includes(
      raw.sortMode as string
    )
      ? raw.sortMode
      : 'custom',
    display: validateDisplay(raw.display),
    trim: validateTrim(raw.trim),
    audio: validateAudio(raw.audio),
  };
  state.webBookmarks = webBookmarks;
  if (Object.keys(emulatorDefaults).length > 0) state.emulatorDefaults = emulatorDefaults;
  const fullscreen = boolOrUndefined(raw.launchFullscreen);
  if (fullscreen !== undefined) state.launchFullscreen = fullscreen;
  const seeded = boolOrUndefined(raw.iptvSeeded);
  if (seeded !== undefined) state.iptvSeeded = seeded;
  const tvRemote = validateTvRemote(raw.tvRemote);
  if (tvRemote) state.tvRemote = tvRemote;
  const tvRemoteSystem = validateTvRemoteSystem(raw.tvRemoteSystem);
  if (tvRemoteSystem) state.tvRemoteSystem = tvRemoteSystem;
  const consent = boolOrUndefined(raw.iptvHealthConsent);
  if (consent !== undefined) state.iptvHealthConsent = consent;
  const playLog = validatePlayLog(raw.playLog, itemIds);
  if (playLog.length > 0) state.playLog = playLog;
  const detailSettings = validateDetailSettings(raw.detailSettings);
  if (detailSettings) state.detailSettings = detailSettings;
  return state;
}

const MAX_REMOTE_DEVICES = 16;
const TOKEN_HASH_RE = /^[a-f0-9]{64}$/;

/**
 * TV Remote settings: an opt-in flag plus paired devices. Only
 * SHA-256 token hashes persist. State-file write access can
 * plant a hash for a chosen token, so expiry is clamped to the
 * 30-day TTL and device identities dedupe; malformed records
 * are dropped.
 */
function validateTvRemote(raw: unknown): Json | null {
  if (!isRecord(raw)) return null;
  const devices: Json[] = [];
  const seen = new Set<string>();
  if (Array.isArray(raw.devices)) {
    for (const d of raw.devices.slice(0, MAX_REMOTE_DEVICES)) {
      if (!isRecord(d)) continue;
      const id = idStr(d.id);
      const tokenHash = typeof d.tokenHash === 'string' ? d.tokenHash : '';
      if (!id || seen.has(id) || !TOKEN_HASH_RE.test(tokenHash)) continue;
      seen.add(id);
      // Token expiry fields. Legacy records without them migrate
      // here: issued-at falls back to createdAt, expiry to
      // issued-at + 30 days (0 when neither is known — the
      // pairing manager then treats the token as issued at load).
      const createdAt = finiteNumber(d.createdAt, 0, 0);
      const issuedRaw = finiteNumber(d.issuedAt, 0, 0);
      const issuedAt = issuedRaw > 0 ? issuedRaw : createdAt;
      const expiresRaw = finiteNumber(d.expiresAt, 0, 0);
      // Clamp to issued + TTL (second-pass hunt L3): a planted
      // state record must not mint a token that outlives the
      // 30-day pairing lifetime.
      const expiresAt =
        issuedAt > 0
          ? Math.min(
              expiresRaw > 0 ? expiresRaw : issuedAt + DEVICE_TOKEN_TTL_MS,
              issuedAt + DEVICE_TOKEN_TTL_MS
            )
          : 0;
      const device: Json = {
        id,
        name: displayStr(d.name, 60) || 'Phone',
        tokenHash,
        createdAt,
        lastSeenAt: finiteNumber(d.lastSeenAt, 0, 0),
        issuedAt,
        expiresAt,
      };
      if (typeof d.deviceKeyHash === 'string' && TOKEN_HASH_RE.test(d.deviceKeyHash)) {
        // One record per device identity: duplicates would survive
        // rotation on re-pair (second-pass hunt L3).
        if (seen.has(`key:${d.deviceKeyHash}`)) continue;
        seen.add(`key:${d.deviceKeyHash}`);
        device.deviceKeyHash = d.deviceKeyHash;
      }
      devices.push(device);
    }
  }
  return { enabled: raw.enabled === true, devices };
}

const MAX_RESTORE_TOKEN_LEN = 512;
/** Encrypted restore-token blob cap (base64 of a ≤512-char token + overhead). */
const MAX_RESTORE_TOKEN_ENC_LEN = 4096;

/**
 * TV Remote system-input state: the xdg-desktop-portal RemoteDesktop
 * restore token, so repeat sessions skip the consent dialog. The
 * token is opaque portal data — accept only a bounded printable
 * string, drop anything else.
 */
function validateTvRemoteSystem(raw: unknown): Json | null {
  if (!isRecord(raw)) return null;
  // Encrypted form wins when present and well-shaped; a malformed
  // blob is dropped here, an undecryptable one at load (main) —
  // either way the result is "no token", never a crash.
  const enc = raw.portalRestoreTokenEnc;
  if (typeof enc === 'string') {
    if (
      enc.startsWith('enc:v1:') &&
      enc.length > 'enc:v1:'.length &&
      enc.length <= MAX_RESTORE_TOKEN_ENC_LEN &&
      /^[A-Za-z0-9+/=]+$/.test(enc.slice('enc:v1:'.length))
    ) {
      return { portalRestoreTokenEnc: enc };
    }
    return {};
  }
  const token = raw.portalRestoreToken;
  if (typeof token !== 'string') return {};
  if (token.length === 0 || token.length > MAX_RESTORE_TOKEN_LEN) return {};
  if (/[\u0000-\u001f\u007f]/.test(token)) return {};
  return { portalRestoreToken: token };
}

/** Validate the persisted IPTV health map (URL -> {ok, checkedAt}). */
export function validateHealthMap(raw: unknown): Record<string, { ok: boolean; checkedAt: number }> {
  const out: Record<string, { ok: boolean; checkedAt: number }> = {};
  if (!isRecord(raw)) return out;
  for (const [url, rec] of Object.entries(raw).slice(0, MAX_ITEMS)) {
    if (!parseHttpUrl(url) || url.length > 8192) continue;
    if (!isRecord(rec)) continue;
    if (typeof rec.ok !== 'boolean') continue;
    out[url] = { ok: rec.ok, checkedAt: finiteNumber(rec.checkedAt, 0, 0) };
  }
  return out;
}
