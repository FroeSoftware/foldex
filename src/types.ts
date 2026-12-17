export type BaseMode = 'light' | 'dark';

export type VisualStyle = 'ubuntu-default' | 'chroma';

export type BackgroundType = 'none' | 'solid' | 'image' | 'live';

export type SortMode = 'custom' | 'name-asc' | 'name-desc' | 'recent' | 'source';

export type CardSize = 'compact' | 'standard' | 'large';

export type SourceType =
  | 'steam'
  | 'emulator'
  | 'exe'
  | 'native'
  | 'movie'
  | 'show'
  | 'music'
  | 'custom';

export interface TabItem {
  id: string;
  name: string;
  icon: 'gamepad' | 'film' | 'tv' | 'music' | 'folder' | 'sparkles';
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
}

export interface RecentEntry {
  id: string; // 'sub:<id>'
  kind: 'subsection';
  tabId: string;
  subsectionId: string;
  label: string;
  contextLabel?: string;
  viewedAt: number;
}

export interface AudioTrack {
  id: string;
  name: string;
  path: string;
}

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
  autoFetchCovers?: boolean;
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
}

export interface FoldexState {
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
}

export interface DetectedEmulatorInfo {
  id: string;
  name: string;
  command: string;
  launchCommand?: string;
  source: 'path' | 'snap' | 'flatpak' | 'appimage' | 'desktop';
  website: string;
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
}

export interface EmulatorOptionInfo {
  id: string;
  name: string;
  command: string;
  launchCommand?: string;
}

export interface SystemEmulatorOptionsInfo {
  systemId: string;
  systemName: string;
  options: EmulatorOptionInfo[];
}

export interface ScanEntryInfo {
  path: string;
  targetPath: string;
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
  systems: SystemEmulatorOptionsInfo[];
}

export interface RecheckProposalInfo {
  itemId: string;
  systemId: string;
  systemName: string;
  identifiedVia: 'extension' | 'header' | 'folder' | 'unknown';
  currentCommand: string;
  proposedCommand: string;
  proposedEmulatorName: string;
  templateOnly?: boolean;
}

export interface SteamGameDetected {
  appId: string;
  name: string;
  installDir: string;
  installFullPath: string;
  libraryPath: string;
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
    foldex?: {
      loadState: () => Promise<FoldexState | null>;
      saveState: (state: FoldexState) => Promise<{ ok: boolean; error?: string }>;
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
      scanFolder: (
        defaults?: Record<string, string>,
        launchFullscreen?: boolean
      ) => Promise<ScanFolderResultInfo | null>;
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
      launchItem: (payload: {
        itemId?: string;
        title: string;
        sourceType: string;
        targetPath?: string;
        args?: string;
        exeRunner?: 'wine' | 'proton';
        protonDir?: string;
        steamRoot?: string;
      }) => Promise<{ ok: boolean; simulated?: boolean; message: string }>;
      fetchCover: (
        title: string,
        sourceType: string
      ) => Promise<{ ok: boolean; coverPath?: string }>;
    };
  }
}
