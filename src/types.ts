export type BaseMode = 'light' | 'dark';

export type VisualStyle = 'ubuntu-default' | 'chroma';

export type BackgroundType = 'none' | 'solid' | 'image' | 'live';

export type SortMode = 'custom' | 'name-asc' | 'name-desc' | 'recent' | 'source';

export type CardSize = 'compact' | 'standard' | 'large';

/** Selectable app-icon artwork (palm logo variants). */
export type IconVariant = 'chrome' | 'classic' | 'white-dark' | 'sunset' | 'gold';

export const ICON_VARIANTS: IconVariant[] = ['chrome', 'classic', 'white-dark', 'sunset', 'gold'];

/** The packaged look (black palm on light tile); also the fallback for bad state. */
export const DEFAULT_ICON_VARIANT: IconVariant = 'classic';

export function isIconVariant(value: unknown): value is IconVariant {
  return typeof value === 'string' && (ICON_VARIANTS as string[]).includes(value);
}

export type SourceType =
  | 'steam'
  | 'emulator'
  | 'exe'
  | 'native'
  | 'movie'
  | 'show'
  | 'music'
  | 'channel'
  | 'custom';

export type TabKind = 'library' | 'iptv' | 'web';

/**
 * Sidebar tab icons the user can pick. This is an allowlist: state
 * validation (electron/stateValidation.ts, same list) drops anything
 * else and falls back to the tab kind's default icon.
 */
export const TAB_ICONS = [
  'gamepad',
  'film',
  'tv',
  'music',
  'folder',
  'sparkles',
  'antenna',
  'globe',
  'play',
  'clapperboard',
  'radio',
  'podcast',
  'book',
  'newspaper',
  'trophy',
  'star',
  'heart',
  'headphones',
  'disc',
  'camera',
  'mic',
  'joystick',
  'rocket',
  'library',
] as const;

export type TabIcon = (typeof TAB_ICONS)[number];

export function isTabIcon(value: unknown): value is TabIcon {
  return typeof value === 'string' && (TAB_ICONS as readonly string[]).includes(value);
}

/** Icon a tab falls back to when its saved icon is missing/unknown. */
export function defaultTabIcon(kind: TabKind | undefined): TabIcon {
  if (kind === 'web') return 'globe';
  if (kind === 'iptv') return 'antenna';
  return 'folder';
}

export interface TabItem {
  id: string;
  name: string;
  icon: TabIcon;
  /** 'library' (default), 'iptv' (live channels), or 'web' (bookmarked sites). */
  kind?: TabKind;
  /** IPTV tabs: true once default channels were auto-loaded for this tab. */
  defaultsLoaded?: boolean;
}

/** One bookmarked site in a Web tab, opened in the embedded web view. */
export interface WebBookmark {
  id: string;
  tabId: string;
  /** Manual title the user typed when adding the bookmark. */
  title: string;
  /** http/https URL (validated in the main process on load/save). */
  url: string;
  order: number;
  createdAt: number;
  /**
   * Auto-fetched site cover art (og:image etc.) in the cover cache,
   * shown on TV-mode bookmark cards. Set only by the main-process
   * fetcher; validated to live inside the cover-cache dir.
   */
  coverPath?: string;
  /** Last cover-fetch attempt (ms epoch); a miss is not retried for 30 days. */
  coverCheckedAt?: number;
}

export interface SubsectionItem {
  id: string;
  tabId: string;
  parentId?: string | null;
  name: string;
  coverImage?: string;
  description?: string;
  order: number;
  createdAt: number;
}

export interface LibraryEntry {
  id: string;
  tabId: string;
  subsectionId: string | null;
  title: string;
  subtitle?: string;
  sourceType: SourceType;
  coverImage?: string;
  targetPath?: string;
  launchArgs?: string;
  exeRunner?: 'wine' | 'proton';
  protonDir?: string;
  steamRoot?: string;
  order: number;
  createdAt: number;
  lastOpenedAt?: number;
  /* --- IPTV channel fields (sourceType 'channel') --- */
  streamUrl?: string;
  logoUrl?: string;
  /** ISO 3166-1 alpha-2 country code, e.g. 'US'. */
  countryCode?: string;
  countryName?: string;
  category?: string;
  /**
   * Where a channel came from. 'catalog' channels (built-in defaults)
   * are restricted to public hosts at every network hop; 'user'
   * channels (pasted URL / own playlist) may use LAN hosts. Undefined
   * (pre-0.3.1 state) is treated as 'catalog'.
   */
  channelOrigin?: 'catalog' | 'user';
  /** Favorited IPTV channel: pinned to the front of the stream list. */
  favorite?: boolean;
}

export interface RecentEntry {
  id: string; // 'sub:<id>'
  kind: 'subsection';
  tabId: string;
  subsectionId: string;
  label: string;
  contextLabel?: string;
}

interface AudioTrack {
  id: string;
  name: string;
  path: string;
}

export type LanguageCode =
  | 'en'
  | 'es'
  | 'fr'
  | 'de'
  | 'pt'
  | 'it'
  | 'nl'
  | 'ru'
  | 'ja'
  | 'ko'
  | 'zh'
  | 'ar';

export interface DisplaySettings {
  baseMode: BaseMode;
  visualStyle: VisualStyle;
  accentColor: string;
  backgroundType: BackgroundType;
  backgroundColor: string;
  backgroundPath: string;
  backgroundBlur: number; // 0..32 px
  backgroundDim: number; // 0..85 %
  cardOpacity: number; // 35..100 %
  cardSize: CardSize;
  showBadges: boolean;
  /** App-icon artwork choice. Undefined in old profiles means the default. */
  iconVariant?: IconVariant;
  autoFetchCovers?: boolean;
  /** UI language for the whole app. */
  language?: LanguageCode;
  /**
   * Channel snapshot frames: captured once when the app opens (never on a
   * timer). Fresh profiles default to off; existing profiles keep their
   * saved choice (undefined in an old profile means the old default, on).
   */
  channelSnapshots?: boolean;
  /**
   * Automatically health-check IPTV channels (contacts stream servers).
   * Undefined means enabled once the user has consented to checks.
   */
  checkChannelsAutomatically?: boolean;
  /**
   * Health-check scope: 'off' never probes automatically, 'visible'
   * probes only channels on screen, 'all' probes the whole tab.
   * Undefined migrates from checkChannelsAutomatically.
   */
  healthCheckMode?: 'off' | 'visible' | 'all';
  /**
   * Cover-art consent: true once the user agreed that missing covers
   * may be looked up on Steam/iTunes/Wikipedia. Undefined = not asked.
   */
  coverFetchConsent?: boolean;
  /**
   * TV mode (10-foot UI): fullscreen couch layout driven by D-pad.
   * Undefined/false means the desktop UI. Persisted; survives restart.
   */
  tvMode?: boolean;
  /**
   * True when TV mode auto-started the TV Remote server (vs. the user
   * enabling it independently in Settings). Exiting TV mode stops the
   * server only when this is set.
   */
  tvRemoteAutoStarted?: boolean;
}

export type TrimColorOption =
  | 'chroma'
  | 'ubuntu-orange'
  | 'chroma-violet'
  | 'electric-cyan'
  | 'emerald'
  | 'rose'
  | 'amber-gold'
  | 'custom';

export interface TrimSettings {
  colorOption: TrimColorOption;
  customColor: string;
  windowShadow: boolean;
  sidebarSpacer: boolean;
  buttonTrim: boolean;
}

export interface AudioSettings {
  enabled: boolean;
  volume: number; // 0..1
  loop: boolean;
  pauseOnLaunch: boolean;
  tracks: AudioTrack[];
  currentTrackId: string | null;
  /** Folder whose audio files form the menu-music playlist pool. */
  playlistFolder?: string;
  /**
   * Pick the next menu-music track at random instead of in order.
   * Opt-in: fresh profiles seed false; undefined means off.
   */
  shuffle?: boolean;
}

export interface NassauState {
  tabs: TabItem[];
  subsections: SubsectionItem[];
  items: LibraryEntry[];
  recent: RecentEntry[];
  activeTabId: string;
  activeSubsectionId: string | null;
  sortMode: SortMode;
  display: DisplaySettings;
  trim: TrimSettings;
  audio: AudioSettings;
  /** Preferred emulator per system: systemId -> emulator catalog id. */
  emulatorDefaults?: Record<string, string>;
  /** Add documented fullscreen flags to emulator launch commands. */
  launchFullscreen?: boolean;
  /** Bookmarked sites for Web tabs (Web tabs are user-created, never seeded). */
  webBookmarks?: WebBookmark[];
  /** True once the built-in IPTV tab has been seeded (so deleting it sticks). */
  iptvSeeded?: boolean;
  /**
   * IPTV health-check consent: true = user agreed to automatic checks,
   * false = declined ("Not now"), undefined = not asked yet.
   */
  iptvHealthConsent?: boolean;
  /** TV Remote (phone web remote) settings; off unless enabled. */
  tvRemote?: TvRemoteSettings;
  /**
   * TV Remote system-input state (main-authoritative): the
   * xdg-desktop-portal RemoteDesktop restore token, so repeat
   * sessions skip the consent dialog.
   */
  tvRemoteSystem?: { portalRestoreToken?: string; portalRestoreTokenEnc?: string };
}

/** One paired phone for the TV Remote. Only the token hash persists. */
export interface RemoteDeviceInfo {
  id: string;
  name: string;
  tokenHash: string;
  createdAt: number;
  lastSeenAt: number;
}

export interface TvRemoteSettings {
  enabled: boolean;
  devices: RemoteDeviceInfo[];
}

/** Live TV Remote status reported by the main process. */
export interface TvRemoteStatus {
  enabled: boolean;
  running: boolean;
  /** Base URL phones open, e.g. http://192.168.1.20:8123 (null when off). */
  url: string | null;
  /** QR code image (data URL) encoding the pairing URL. */
  qrDataUrl: string | null;
  /** Typed pairing code fallback. */
  pairingCode: string | null;
  /** True only while the TV connect popup is open. */
  pairingOpen: boolean;
  /** True after 10 failed pairing tries, until New code/reopen. */
  pairingLocked: boolean;
  /** True when the open popup's code has passed its short TTL. */
  pairingExpired: boolean;
  devices: { id: string; name: string; createdAt: number; lastSeenAt: number }[];
}

/** A control command from a paired phone, forwarded by main. */
export type TvRemoteCommand =
  | { type: 'nav'; key: 'up' | 'down' | 'left' | 'right' | 'select' | 'back' }
  | { type: 'home' }
  | { type: 'options' }
  | { type: 'section'; delta: -1 | 1 }
  | { type: 'playpause' }
  | { type: 'volume'; delta: number }
  | { type: 'mute' }
  | { type: 'fullscreen' }
  | { type: 'text'; text: string }
  | { type: 'key'; key: 'backspace' | 'enter' }
  | { type: 'pointer-move'; dx: number; dy: number }
  | { type: 'pointer-click'; button?: 'left' | 'right' }
  | { type: 'pointer-scroll'; dy: number }
  | { type: 'pointer-show' };

/** System-input/volume/MPRIS backend status reported by main. */
export interface TvSystemStatus {
  input: {
    backend: 'portal' | 'x11' | 'ydotool' | 'fallback';
    available: boolean;
    reason: string;
  };
  volume: { available: boolean; tool: 'wpctl' | 'pactl' | null };
  mpris: { available: boolean; player: string | null };
  /** Scope state: system control is TV-mode only and hands off to games. */
  routing: { tvMode: boolean; gameActive: boolean; quiet: boolean };
}

/** Playback state the main window reports for the remote's display. */
export interface TvRemotePlaybackReport {
  musicPlaying: boolean;
  musicTitle: string | null;
  musicVolume: number;
  view: string;
}

/** One parsed channel from an M3U playlist / the iptv-org catalog. */
export interface IptvChannelInfo {
  name: string;
  streamUrl: string;
  logoUrl?: string;
  countryCode?: string;
  countryName?: string;
  category?: string;
}

/** Persisted stream-health record, keyed by stream URL. */
interface IptvHealthRecord {
  ok: boolean;
  checkedAt: number;
}

export type IptvHealthMap = Record<string, IptvHealthRecord>;

export interface DetectedEmulatorInfo {
  id: string;
  name: string;
  command: string;
  launchCommand?: string;
  source: 'path' | 'snap' | 'flatpak' | 'appimage' | 'desktop';
  website: string;
  /** 'system' = installed system-wide; 'user' = found in a home folder (Nassau asks before first launch). */
  trust?: 'system' | 'user';
  /** Resolved executable path (or command line for flatpak/desktop), shown before adoption. */
  commandPath?: string;
}

export interface MissingEmulatorInfo {
  id: string;
  name: string;
  website: string;
  description: string;
}

export interface FileResolutionInfo {
  kind: 'steam' | 'emulator' | 'exe' | 'movie' | 'music' | 'native' | 'unknown';
  sourceType: SourceType;
  suggestedTitle: string;
  suggestedSubtitle?: string;
  targetPath: string;
  coverImage?: string;
  launchArgs?: string;
  detectedEmulators: DetectedEmulatorInfo[];
  missingEmulators: MissingEmulatorInfo[];
  statusMessage?: string;
  systemId?: string;
  systemName?: string;
  identifiedVia?: 'extension' | 'header' | 'folder' | 'unknown';
  installOnly?: boolean;
  warning?: boolean;
  zipRom?: {
    entryName: string;
  };
}

interface ZipExtractResultInfo {
  ok: boolean;
  extractedPath?: string;
  entryName?: string;
  systemId?: string | null;
  systemName?: string;
  launchArgs?: string;
  message?: string;
}

interface EmulatorOptionInfo {
  id: string;
  name: string;
  command: string;
  launchCommand?: string;
  trust?: 'system' | 'user';
  commandPath?: string;
}

export interface SystemEmulatorOptionsInfo {
  systemId: string;
  systemName: string;
  options: EmulatorOptionInfo[];
}

export interface ScanEntryInfo {
  id: string;
  path: string;
  targetPath: string;
  zipEntryName?: string;
  relativeDir: string;
  title: string;
  subtitle?: string;
  kind: 'emulator' | 'exe' | 'movie' | 'music' | 'steam';
  systemId: string | null;
  systemName?: string;
  identifiedVia: 'extension' | 'header' | 'folder' | 'unknown';
  emulatorOptions: EmulatorOptionInfo[];
  suggestedEmulatorId: string | null;
  ext: string;
  coverImage?: string;
}

export interface ScanFolderResultInfo {
  rootPath: string;
  entries: ScanEntryInfo[];
  skippedCount: number;
  pkgSkippedCount: number;
  zipSkippedCount: number;
  systems: SystemEmulatorOptionsInfo[];
}

export interface RecheckProposalInfo {
  itemId: string;
  systemId: string;
  systemName: string;
  identifiedVia: 'extension' | 'header' | 'folder' | 'unknown';
  currentCommand: string;
  proposedCommand: string;
  templateOnly?: boolean;
  proposedTrust?: 'system' | 'user';
  proposedCommandPath?: string;
}

interface SteamGameDetected {
  appId: string;
  name: string;
  installFullPath: string;
  coverImage?: string;
}

export interface ProtonVersionInfo {
  id: string;
  name: string;
  protonDir: string;
  steamRoot: string;
}

declare global {
  interface Window {
    nassau?: {
      loadState: () => Promise<NassauState | null>;
      saveState: (state: NassauState) => Promise<{ ok: boolean; error?: string }>;
      pickFile: (options: {
        title?: string;
        filters?: { name: string; extensions: string[] }[];
        multi?: boolean;
      }) => Promise<string[]>;
      resolveFile: (
        filePath: string,
        defaults?: Record<string, string>,
        launchFullscreen?: boolean
      ) => Promise<FileResolutionInfo>;
      extractZipRom: (
        zipPath: string,
        entryName?: string,
        defaults?: Record<string, string>,
        launchFullscreen?: boolean
      ) => Promise<ZipExtractResultInfo>;
      scanFolder: (
        defaults?: Record<string, string>,
        launchFullscreen?: boolean
      ) => Promise<ScanFolderResultInfo | null>;
      pickAudioFolder: () => Promise<{
        folder: string;
        tracks: { name: string; path: string }[];
      } | null>;
      scanAudioFolder: () => Promise<{
        folder: string;
        tracks: { name: string; path: string }[];
      } | null>;
      listEmulatorSystems: (
        launchFullscreen?: boolean
      ) => Promise<SystemEmulatorOptionsInfo[]>;
      recheckEmulators: (
        items: { id: string; targetPath?: string; launchArgs?: string }[],
        defaults?: Record<string, string>,
        launchFullscreen?: boolean
      ) => Promise<RecheckProposalInfo[]>;
      scanSteam: () => Promise<SteamGameDetected[]>;
      listProtons: () => Promise<ProtonVersionInfo[]>;
      openExternal: (url: string) => Promise<{ ok: boolean }>;
      launchItem: (payload: { itemId: string }) => Promise<{
        ok: boolean;
        message: string;
        updatedTargetPath?: string;
        updatedLaunchArgs?: string;
      }>;
      fetchCover: (
        title: string,
        sourceType: string,
        force?: boolean
      ) => Promise<{ ok: boolean; coverPath?: string }>;
      /** Fetch the iptv-org catalog M3U (cached on disk by the main process). */
      fetchIptvCatalog: (force?: boolean) => Promise<{
        ok: boolean;
        text?: string;
        error?: string;
      }>;
      /** Fetch any M3U playlist URL's text via the main process. */
      fetchPlaylist: (url: string) => Promise<{ ok: boolean; text?: string; error?: string }>;
      /** Persist a channel snapshot frame (JPEG data URL) under a stable key. */
      saveSnapshot: (key: string, dataUrl: string) => Promise<{ ok: boolean; savedAt?: number }>;
      /** Load a previously saved snapshot frame as a data URL. */
      getSnapshot: (key: string) => Promise<{ ok: boolean; dataUrl?: string; savedAt?: number }>;
      /** Load the persisted stream-health map. */
      loadIptvHealth: () => Promise<IptvHealthMap>;
      /** Persist the stream-health map. */
      saveIptvHealth: (map: IptvHealthMap) => Promise<{ ok: boolean }>;
      /** Open (or reuse + focus) the standalone IPTV player window. */
      openPlayer: (payload: PlayerPayload) => Promise<{ ok: boolean }>;
      /** Main window: subscribe to playback outcomes from the player window. */
      onPlaybackResult: (cb: (streamUrl: string, ok: boolean) => void) => () => void;
      /** Main window: fires when the IPTV player window closes. */
      onPlayerClosed: (cb: () => void) => () => void;
      /** Main window: keep the player window's UI language in sync. */
      updatePlayerLanguage: (language: LanguageCode) => void;
      /** Prune orphaned snapshots/covers and enforce the extracted-ROM cap. */
      cleanupCaches: (payload: {
        snapshotKeys: string[];
        coverPaths: string[];
        extractedPaths: string[];
      }) => Promise<{
        ok: boolean;
        removedSnapshots: number;
        removedCovers: number;
        evictedExtractedDirs: number;
      }>;
      /** Immediately delete cached data for removed channels/items (cascading delete). */
      deleteCachedData: (payload: {
        snapshotKeys: string[];
        coverPaths: string[];
        extractedPaths: string[];
        protonItemIds: string[];
        healthUrls: string[];
      }) => Promise<{ ok: boolean }>;
      /** Clear one category of cached data from Settings. */
      clearData: (
        kind: 'snapshots' | 'covers' | 'extracted' | 'health' | 'browser-cache'
      ) => Promise<{ ok: boolean }>;
      /** Apply an app-icon variant live (window icon + launcher override). */
      setIconVariant: (variant: IconVariant) => Promise<{ ok: boolean; variant: IconVariant }>;
      /** Read back the icon variant main currently has applied. */
      getIconVariant: () => Promise<{
        variant: IconVariant;
        iconPath: string | null;
        iconSha256: string | null;
        overrideActive: boolean;
      }>;
      /** Open a web bookmark in the embedded view (ids only; main resolves the URL). */
      webOpen: (payload: { tabId: string; bookmarkId: string }) => Promise<{
        ok: boolean;
        error?: string;
      }>;
      /** Destroy the embedded web view (site unloads completely). */
      webClose: () => Promise<{ ok: boolean }>;
      /** Position the embedded web view over the renderer's content area. */
      webSetBounds: (bounds: {
        x: number;
        y: number;
        width: number;
        height: number;
      }) => Promise<{ ok: boolean }>;
      webBack: () => Promise<{ ok: boolean }>;
      /** TV mode: forward one allowlisted key to the embedded page. */
      webSendKey: (key: string) => Promise<{ ok: boolean }>;
      webForward: () => Promise<{ ok: boolean }>;
      /**
       * Hide/show the embedded web view while an app overlay (settings,
       * modal, menu) needs the screen. Hiding never unloads the page.
       */
      webSetOverlayHidden: (hidden: boolean) => Promise<{ ok: boolean; hidden: boolean }>;
      /** Read the embedded view's navigation state. */
      webGetState: () => Promise<WebNavState>;
      /** Subscribe to navigation-state changes from the embedded view. */
      onWebNavState: (cb: (state: WebNavState) => void) => () => void;
      /** Subscribe to web-download completion/failure notices from main. */
      onWebDownload: (cb: (event: WebDownloadEvent) => void) => () => void;
      /** Ask main to backfill missing web-bookmark covers (consent-gated there). */
      requestWebCoversBackfill: () => Promise<{ ok: boolean; queued: number }>;
      /** Subscribe to web-bookmark cover results pushed by main. */
      onWebCoversUpdated: (cb: (updates: WebCoverUpdate[]) => void) => () => void;
      /** TV Remote: read server/pairing status. */
      tvRemoteGetStatus: () => Promise<TvRemoteStatus>;
      /** TV Remote: turn the LAN remote server on/off (persisted). */
      tvRemoteSetEnabled: (enabled: boolean) => Promise<TvRemoteStatus>;
      /** TV Remote: report connect-popup visibility to main. */
      tvRemoteSetPairingOpen: (open: boolean) => Promise<TvRemoteStatus>;
      /** TV Remote: replace the open popup's QR + code and clear lockout. */
      tvRemoteRefreshPairing: () => Promise<TvRemoteStatus>;
      /** TV Remote: unpair a device. */
      tvRemoteRevoke: (deviceId: string) => Promise<TvRemoteStatus>;
      /** TV Remote: report menu-music/view state for the phone display. */
      tvRemoteReportState: (report: TvRemotePlaybackReport) => void;
      /** TV Remote: subscribe to commands from paired phones. */
      onTvRemoteCommand: (cb: (command: TvRemoteCommand) => void) => () => void;
      /** TV Remote: subscribe to server/pairing status changes. */
      onTvRemoteStatus: (cb: (status: TvRemoteStatus) => void) => () => void;
      /** TV Remote: pointer overlay position (fractions of window size). */
      onTvRemotePointer: (cb: (pos: { x: number; y: number; visible: boolean }) => void) => () => void;
      /** TV mode: put the main window in/out of fullscreen. */
      setTvFullscreen: (on: boolean) => Promise<boolean>;
      /** TV Remote: system input/volume/MPRIS backend status. */
      getTvSystemStatus: () => Promise<TvSystemStatus>;
      /** Gamepad: send one mapped controller command through main. */
      gamepadCommand: (command: TvRemoteCommand) => Promise<{ ok: boolean }>;
    };
    /** Minimal bridge exposed only to the standalone player window. */
    nassauPlayer?: {
      /** Player window: fetch the payload it was opened with. */
      getPlayerPayload: () => Promise<PlayerPayload | null>;
      /** Player window: subscribe to channel-switch payloads. Returns unsubscribe. */
      onPlayerLoad: (cb: (payload: PlayerPayload) => void) => () => void;
      /** Player window: report a playback outcome back to the main window. */
      reportPlayerResult: (streamUrl: string, ok: boolean) => void;
      /** Player window: subscribe to UI-language changes. */
      onPlayerLanguage: (cb: (language: LanguageCode) => void) => () => void;
      /** Player window: ask main to enter/leave window fullscreen. */
      setFullscreen: (on: boolean) => Promise<boolean>;
      /** Player window: read the current window fullscreen state. */
      getFullscreen: () => Promise<boolean>;
      /** Player window: subscribe to fullscreen state changes. */
      onFullscreenChanged: (cb: (isFullscreen: boolean) => void) => () => void;
      /** Player window: TV Remote playback commands from main. */
      onRemoteControl: (
        cb: (control: { action: 'playpause' | 'volume' | 'mute' | 'fullscreen'; delta?: number }) => void
      ) => () => void;
      /** Player window: send one mapped gamepad command through main. */
      gamepadCommand: (command: TvRemoteCommand) => Promise<{ ok: boolean }>;
      /** Player window: report playback state for the TV Remote display. */
      reportRemoteState: (state: {
        playing: boolean;
        volume: number;
        muted: boolean;
        title: string;
      }) => void;
    };
  }
}

/** Navigation state of the embedded web view, reported by main. */
export interface WebNavState {
  active: boolean;
  bookmarkId: string | null;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  /** Current page title (falls back to the bookmark title). */
  title: string;
  /** True while the view is hidden behind an app overlay (page kept alive). */
  overlayHidden: boolean;
  /** Views destroyed since launch — unload evidence for tests. */
  destroyedCount: number;
}

/** One web-bookmark cover result from main (apply only when the URL still matches). */
export interface WebCoverUpdate {
  id: string;
  url: string;
  coverPath?: string;
  coverCheckedAt: number;
}

/** A download from an embedded web site finished (saved or failed). */
export interface WebDownloadEvent {
  status: 'completed' | 'failed';
  /** Final on-disk filename (after collision suffixing). */
  filename: string;
}

/** Payload handed to the standalone IPTV player window. */
export interface PlayerPayload {
  streamUrl: string;
  title: string;
  subtitle?: string;
  language: LanguageCode;
  /** True for user-added channels, whose streams may live on the LAN. */
  allowPrivateHosts?: boolean;
}
