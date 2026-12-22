import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import {
  extractZipRomToCache,
  isSafeZipEntryName,
  listZipEntries,
  predictedExtractedPath,
  readZipEntryData,
  readZipEntryPrefix,
  zipEntryRatioExceeded,
  ZipError,
  type ZipCompanion,
  type ZipEntryInfo,
} from './zipRom';
import { cleanDisplayText, quoteCommandArg, readFilePrefixSync } from './security';

/**
 * Loose text parsers (.cue/.m3u/VDF/ACF) read at most this prefix of
 * a file (audit L-1): a multi-GB crafted .cue must not block the main
 * process or spike memory. Real cue sheets, playlists, and Steam
 * manifests are kilobytes; anything past the prefix is ignored.
 */
export const MAX_LOOSE_TEXT_BYTES = 1024 * 1024;

/** Prefix-read a loose text file as UTF-8; null when unreadable. */
function readLooseTextPrefix(filePath: string, maxBytes = MAX_LOOSE_TEXT_BYTES): string | null {
  const buf = readFilePrefixSync(filePath, maxBytes);
  return buf ? buf.toString('utf-8') : null;
}

interface SteamGameInfo {
  appId: string;
  name: string;
  installFullPath: string;
  coverImage?: string;
}

interface ProtonVersionInfo {
  id: string;
  name: string;
  protonDir: string;
  steamRoot: string;
}

interface EmulatorCatalogEntry {
  id: string;
  name: string;
  extensions: string[];
  website: string;
  description: string;
  binaryPatterns: string[];
  flatpakIds: string[];
}

interface DetectedEmulator {
  id: string;
  name: string;
  command: string;
  /** command + launch-template flags for the system this was detected for. */
  launchCommand?: string;
  source: 'path' | 'snap' | 'flatpak' | 'appimage' | 'desktop';
  website: string;
  /** 'system' = system-wide install; 'user' = found in a home folder. */
  trust: 'system' | 'user';
  /** Resolved executable path/command shown to the user before adoption. */
  commandPath: string;
}

interface LaunchOptions {
  fullscreen?: boolean;
}

/* --- Bounded decompression for disc sniffing ---
 * Sniffing reads headers from user files that may be crafted. Every
 * decompression path is output-capped so a bomb can't spike memory.
 */
const MAX_SNIFF_DECOMPRESSED_BYTES = 128 * 1024 * 1024;

export function inflateBounded(data: Buffer, maxOutputLength: number): Buffer | null {
  try {
    return zlib.inflateSync(data, { maxOutputLength });
  } catch {
    return null;
  }
}

function inflateRawBounded(data: Buffer, maxOutputLength: number): Buffer | null {
  try {
    return zlib.inflateRawSync(data, { maxOutputLength });
  } catch {
    return null;
  }
}

export function gunzipBounded(data: Buffer, maxOutputLength: number): Buffer | null {
  try {
    return zlib.gunzipSync(data, { maxOutputLength });
  } catch {
    return null;
  }
}

interface CsoHeaderInfo {
  headerSize: number;
  totalBytes: number;
  blockSize: number;
  align: number;
  blockCount: number;
}

/**
 * Validate a CSO header before trusting its sizes for allocation. Real
 * CSO files have a small header, power-of-two-ish block sizes, and an
 * index that fits inside the file.
 */
export function validateCsoHeader(
  header: Buffer,
  fileSize: number
): CsoHeaderInfo | null {
  if (header.length < 0x18) return null;
  if (header.toString('ascii', 0, 4) !== 'CISO') return null;
  const headerSize = header.readUInt32LE(4);
  const totalBytes = Number(header.readBigUInt64LE(8));
  const blockSize = header.readUInt32LE(16);
  const align = header[21];
  if (headerSize < 0x18 || headerSize > 1024 * 1024) return null;
  if (blockSize < 2048 || blockSize > 1024 * 1024) return null;
  if (totalBytes <= 0 || totalBytes > 32 * 1024 * 1024 * 1024) return null;
  if (align > 24) return null;
  const blockCount = Math.ceil(totalBytes / blockSize);
  if (blockCount > 4_000_000) return null;
  const indexBytes = (blockCount + 1) * 4;
  if (indexBytes > 16 * 1024 * 1024) return null;
  if (headerSize + indexBytes > fileSize) return null;
  return { headerSize, totalBytes, blockSize, align, blockCount };
}

interface MissingEmulatorPrompt {
  id: string;
  name: string;
  website: string;
  description: string;
}

type IdentifiedVia = 'extension' | 'header' | 'folder' | 'unknown';

interface FileResolutionResult {
  kind: 'steam' | 'emulator' | 'exe' | 'movie' | 'music' | 'native' | 'unknown';
  sourceType: 'steam' | 'emulator' | 'exe' | 'movie' | 'music' | 'native' | 'custom';
  suggestedTitle: string;
  suggestedSubtitle?: string;
  targetPath: string;
  coverImage?: string;
  launchArgs?: string;
  detectedEmulators: DetectedEmulator[];
  missingEmulators: MissingEmulatorPrompt[];
  statusMessage?: string;
  systemId?: string;
  systemName?: string;
  identifiedVia?: IdentifiedVia;
  /** True for PS3 .pkg install packages: not directly bootable. */
  installOnly?: boolean;
  /** Show the status banner as a warning instead of a confirmation. */
  warning?: boolean;
  /** Set when the picked file is a zip containing a ROM (unzipped silently on save). */
  zipRom?: {
    entryName: string;
  };
}

interface SystemDef {
  id: string;
  name: string;
  /** Extensions only this system uses — identification is certain. */
  uniqueExtensions: string[];
  /** Disc/container extensions shared with other systems — need header/folder ID. */
  sharedExtensions: string[];
  /** Catalog emulator ids in preference order: dedicated emulators first, frontends last. */
  emulatorIds: string[];
  /** Lowercase folder-name keywords used as an identification hint. */
  folderKeywords: string[];
}

interface SystemIdentification {
  systemId: string | null;
  via: IdentifiedVia;
}

interface EmulatorOption {
  id: string;
  name: string;
  command: string;
  /** command + launch-template flags for this option's system. */
  launchCommand: string;
  trust: 'system' | 'user';
  commandPath: string;
}

interface SystemEmulatorOptions {
  systemId: string;
  systemName: string;
  options: EmulatorOption[];
}

interface ScanEntry {
  /** Unique per entry (a multi-ROM zip yields several entries sharing one path). */
  id: string;
  path: string;
  targetPath: string;
  /** Set for ROMs found inside a .zip: the entry name within the archive. */
  zipEntryName?: string;
  relativeDir: string;
  title: string;
  subtitle?: string;
  kind: 'emulator' | 'exe' | 'movie' | 'music' | 'steam';
  systemId: string | null;
  systemName?: string;
  identifiedVia: IdentifiedVia;
  emulatorOptions: EmulatorOption[];
  suggestedEmulatorId: string | null;
  ext: string;
  coverImage?: string;
}

interface ScanFolderResult {
  rootPath: string;
  entries: ScanEntry[];
  skippedCount: number;
  /** PS3 .pkg install packages found and deliberately not imported. */
  pkgSkippedCount: number;
  /** Zip files that contained no playable ROM. */
  zipSkippedCount: number;
  /** True when scan caps (files/dirs/time) stopped collection early. */
  scanTruncated?: boolean;
  systems: SystemEmulatorOptions[];
}

interface RecheckProposal {
  itemId: string;
  systemId: string;
  systemName: string;
  identifiedVia: IdentifiedVia;
  currentCommand: string;
  proposedCommand: string;
  /** Same emulator as today — only the launch-template flags change. */
  templateOnly: boolean;
  proposedTrust: 'system' | 'user';
  proposedCommandPath: string;
}

const EMULATOR_CATALOG: EmulatorCatalogEntry[] = [
  {
    id: 'eden',
    name: 'Eden',
    extensions: ['.nsp', '.xci', '.nca', '.nro'],
    website: 'https://eden-emu.dev/',
    description: 'Nintendo Switch emulator',
    binaryPatterns: ['eden', 'eden-emu'],
    flatpakIds: ['dev.eden_emu.eden'],
  },
  {
    id: 'ryubing',
    name: 'Ryubing / Ryujinx',
    extensions: ['.nsp', '.xci', '.nca', '.nro'],
    website: 'https://github.com/Ryubing/Ryujinx',
    description: 'Nintendo Switch emulator (incl. Kyu Snap)',
    binaryPatterns: ['ryubing', 'ryujinx', 'ryubing-kyu'],
    flatpakIds: ['org.ryujinx.Ryujinx', 'io.github.ryubing.Ryujinx'],
  },
  {
    id: 'azaharplus',
    name: 'AzaharPlus',
    extensions: ['.3ds', '.3dsx', '.cia', '.cxi', '.cci'],
    website: 'https://github.com/AzaharPlus/AzaharPlus/releases',
    description: 'Nintendo 3DS emulator fork',
    binaryPatterns: ['azaharplus', 'azahar-plus', 'azahar_plus'],
    flatpakIds: [],
  },
  {
    id: 'azahar',
    name: 'Azahar / Citra',
    extensions: ['.3ds', '.3dsx', '.cia', '.cxi', '.cci'],
    website: 'https://azahar-emu.org/',
    description: 'Nintendo 3DS emulator',
    binaryPatterns: ['azahar', 'lime3ds', 'citra', 'citra-qt'],
    flatpakIds: ['org.azahar_emu.Azahar', 'org.citra_emu.citra'],
  },
  {
    id: 'dolphin',
    name: 'Dolphin',
    extensions: ['.rvz', '.gcz', '.wbfs', '.wad', '.dol', '.elf', '.ciso', '.iso'],
    website: 'https://dolphin-emu.org/download/',
    description: 'GameCube & Wii emulator (incl. Kyu Snap)',
    binaryPatterns: ['dolphin-emu', 'dolphin-emulator', 'dolphin-emu-nogui'],
    flatpakIds: ['org.DolphinEmu.dolphin-emu'],
  },
  {
    id: 'mupen64plus',
    name: 'Mupen64Plus',
    extensions: ['.n64', '.z64', '.v64'],
    website: 'https://mupen64plus.org/',
    description: 'Nintendo 64 emulator',
    binaryPatterns: ['mupen64plus', 'm64p', 'rosalies-mupen-gui', 'rmg'],
    flatpakIds: ['com.github.Rosalie241.RMG'],
  },
  {
    id: 'snes9x',
    name: 'Snes9x',
    extensions: ['.sfc', '.smc', '.swc', '.fig'],
    website: 'https://www.snes9x.com/',
    description: 'Super Nintendo (SNES) emulator',
    binaryPatterns: ['snes9x', 'snes9x-gtk'],
    flatpakIds: ['com.snes9x.Snes9x'],
  },
  {
    id: 'ares',
    name: 'ares',
    extensions: [
      '.sfc',
      '.smc',
      '.n64',
      '.z64',
      '.v64',
      '.nes',
      '.gb',
      '.gbc',
      '.gba',
      '.md',
      '.gen',
      '.sms',
      '.gg',
      '.pce',
      '.ngp',
    ],
    website: 'https://ares-emu.net/',
    description: 'Multi-system emulator (incl. Kyu Snap)',
    binaryPatterns: ['ares', 'ares-kyu'],
    flatpakIds: ['dev.ares.ares'],
  },
  {
    id: 'pcsx2',
    name: 'PCSX2',
    extensions: ['.iso', '.chd', '.cso', '.gz', '.bin'],
    website: 'https://pcsx2.net/downloads/',
    description: 'PlayStation 2 emulator',
    binaryPatterns: ['pcsx2', 'pcsx2-qt'],
    flatpakIds: ['net.pcsx2.PCSX2'],
  },
  {
    id: 'duckstation',
    name: 'DuckStation',
    extensions: ['.chd', '.cue', '.bin', '.pbp', '.m3u'],
    website: 'https://www.duckstation.org/',
    description: 'PlayStation 1 emulator',
    binaryPatterns: ['duckstation', 'duckstation-qt'],
    flatpakIds: ['org.duckstation.DuckStation'],
  },
  {
    id: 'ppsspp',
    name: 'PPSSPP',
    extensions: ['.iso', '.cso', '.pbp'],
    website: 'https://www.ppsspp.org/download/',
    description: 'PSP emulator',
    binaryPatterns: ['ppsspp', 'ppssppsdl', 'ppssppqt'],
    flatpakIds: ['org.ppsspp.PPSSPP'],
  },
  {
    id: 'mgba',
    name: 'mGBA',
    extensions: ['.gba', '.gb', '.gbc'],
    website: 'https://mgba.io/downloads.html',
    description: 'Game Boy Advance / GB / GBC emulator',
    binaryPatterns: ['mgba', 'mgba-qt', 'mgba-sdl'],
    flatpakIds: ['io.mgba.mGBA'],
  },
  {
    id: 'melonds',
    name: 'melonDS',
    extensions: ['.nds', '.dsi'],
    website: 'https://melonds.kuribo64.net/downloads.php',
    description: 'Nintendo DS emulator',
    binaryPatterns: ['melonds'],
    flatpakIds: ['net.kuribo64.melonDS'],
  },
  {
    id: 'cemu',
    name: 'Cemu',
    extensions: ['.wua', '.wux', '.wud', '.rpx'],
    website: 'https://cemu.info/',
    description: 'Wii U emulator (incl. Kyu Snap)',
    binaryPatterns: ['cemu', 'cemu-kyu'],
    flatpakIds: ['info.cemu.Cemu'],
  },
  {
    id: 'rpcs3',
    name: 'RPCS3',
    extensions: ['.pkg'],
    website: 'https://rpcs3.net/download',
    description: 'PlayStation 3 emulator',
    binaryPatterns: ['rpcs3'],
    flatpakIds: ['net.rpcs3.RPCS3'],
  },
  {
    /* Round 3: arcade sets are .zip files identified by set name,
       not extension, so the catalog claims no extensions; CPS-2
       detection below routes sets here. Launch template: mame <set>. */
    id: 'mame',
    name: 'MAME',
    extensions: [],
    website: 'https://www.mamedev.org/',
    description: 'Arcade emulator (CPS-2 and other arcade boards)',
    binaryPatterns: ['mame'],
    flatpakIds: ['org.mamedev.MAME'],
  },
  {
    id: 'retroarch',
    name: 'RetroArch',
    extensions: [
      '.sfc',
      '.smc',
      '.nes',
      '.n64',
      '.z64',
      '.v64',
      '.gba',
      '.gb',
      '.gbc',
      '.nds',
      '.md',
      '.gen',
      '.chd',
      '.cue',
      '.iso',
    ],
    website: 'https://www.retroarch.com/?page=platforms',
    description: 'Multi-system frontend',
    binaryPatterns: ['retroarch'],
    flatpakIds: ['org.libretro.RetroArch'],
  },
];

const DISC_EXTENSIONS = ['.iso', '.bin', '.cue', '.chd', '.cso', '.gz'];

const SYSTEM_DEFS: SystemDef[] = [
  {
    id: 'switch',
    name: 'Nintendo Switch',
    uniqueExtensions: ['.nsp', '.xci', '.nca', '.nro'],
    sharedExtensions: [],
    emulatorIds: ['eden', 'ryubing'],
    folderKeywords: ['switch', 'nintendo switch'],
  },
  {
    id: '3ds',
    name: 'Nintendo 3DS',
    uniqueExtensions: ['.3ds', '.3dsx', '.cia', '.cxi', '.cci'],
    sharedExtensions: [],
    emulatorIds: ['azaharplus', 'azahar'],
    folderKeywords: ['3ds', 'nintendo 3ds'],
  },
  {
    id: 'gamecube',
    name: 'GameCube',
    uniqueExtensions: ['.gcz', '.ciso'],
    sharedExtensions: ['.iso', '.rvz', '.dol', '.elf', '.chd'],
    emulatorIds: ['dolphin', 'retroarch'],
    folderKeywords: ['gamecube', 'game cube', 'ngc', 'gcn'],
  },
  {
    id: 'wii',
    name: 'Wii',
    uniqueExtensions: ['.wbfs', '.wad'],
    sharedExtensions: ['.iso', '.rvz', '.dol', '.elf', '.chd'],
    emulatorIds: ['dolphin', 'retroarch'],
    folderKeywords: ['wii'],
  },
  {
    id: 'n64',
    name: 'Nintendo 64',
    uniqueExtensions: ['.n64', '.z64', '.v64'],
    sharedExtensions: [],
    emulatorIds: ['mupen64plus', 'ares', 'retroarch'],
    folderKeywords: ['n64', 'nintendo 64'],
  },
  {
    id: 'snes',
    name: 'Super Nintendo',
    uniqueExtensions: ['.sfc', '.smc', '.swc', '.fig'],
    sharedExtensions: [],
    emulatorIds: ['snes9x', 'ares', 'retroarch'],
    folderKeywords: ['snes', 'super nintendo', 'super famicom'],
  },
  {
    id: 'nes',
    name: 'NES',
    uniqueExtensions: ['.nes'],
    sharedExtensions: [],
    emulatorIds: ['ares', 'retroarch'],
    folderKeywords: ['nes', 'famicom'],
  },
  {
    id: 'gb',
    name: 'Game Boy / GBA',
    uniqueExtensions: ['.gb', '.gbc', '.gba'],
    sharedExtensions: [],
    emulatorIds: ['mgba', 'ares', 'retroarch'],
    folderKeywords: ['game boy', 'gameboy', 'gba', 'gbc'],
  },
  {
    id: 'ds',
    name: 'Nintendo DS',
    uniqueExtensions: ['.nds', '.dsi'],
    sharedExtensions: [],
    emulatorIds: ['melonds', 'retroarch'],
    folderKeywords: ['nds', 'nintendo ds', 'ds roms'],
  },
  {
    id: 'ps1',
    name: 'PlayStation 1',
    uniqueExtensions: [],
    sharedExtensions: ['.iso', '.bin', '.cue', '.chd', '.m3u'],
    emulatorIds: ['duckstation', 'retroarch'],
    folderKeywords: ['ps1', 'psx', 'playstation 1', 'playstation'],
  },
  {
    id: 'ps2',
    name: 'PlayStation 2',
    uniqueExtensions: [],
    sharedExtensions: ['.iso', '.bin', '.cue', '.chd', '.cso', '.gz'],
    emulatorIds: ['pcsx2', 'retroarch'],
    folderKeywords: ['ps2', 'playstation 2'],
  },
  {
    id: 'psp',
    name: 'PSP',
    uniqueExtensions: ['.pbp'],
    sharedExtensions: ['.iso', '.cso', '.chd'],
    emulatorIds: ['ppsspp', 'retroarch'],
    folderKeywords: ['psp'],
  },
  {
    id: 'ps3',
    name: 'PlayStation 3',
    uniqueExtensions: ['.pkg'],
    sharedExtensions: [],
    emulatorIds: ['rpcs3'],
    folderKeywords: ['ps3', 'playstation 3'],
  },
  {
    id: 'wiiu',
    name: 'Wii U',
    uniqueExtensions: ['.wua', '.wux', '.wud', '.rpx'],
    sharedExtensions: [],
    emulatorIds: ['cemu'],
    folderKeywords: ['wii u', 'wiiu'],
  },
  {
    id: 'genesis',
    name: 'Genesis / Mega Drive',
    uniqueExtensions: ['.md', '.gen'],
    sharedExtensions: [],
    emulatorIds: ['ares', 'retroarch'],
    folderKeywords: ['genesis', 'mega drive', 'megadrive'],
  },
  {
    id: 'sms',
    name: 'Master System',
    uniqueExtensions: ['.sms'],
    sharedExtensions: [],
    emulatorIds: ['ares', 'retroarch'],
    folderKeywords: ['master system', 'sms'],
  },
  {
    id: 'gg',
    name: 'Game Gear',
    uniqueExtensions: ['.gg'],
    sharedExtensions: [],
    emulatorIds: ['ares', 'retroarch'],
    folderKeywords: ['game gear'],
  },
  {
    id: 'pce',
    name: 'PC Engine / TurboGrafx',
    uniqueExtensions: ['.pce'],
    sharedExtensions: [],
    emulatorIds: ['ares', 'retroarch'],
    folderKeywords: ['pc engine', 'turbografx', 'tg16'],
  },
  {
    id: 'ngp',
    name: 'Neo Geo Pocket',
    uniqueExtensions: ['.ngp'],
    sharedExtensions: [],
    emulatorIds: ['ares', 'retroarch'],
    folderKeywords: ['neo geo pocket', 'ngp', 'ngpc'],
  },
  {
    /* Round 3: Capcom CPS-2 arcade sets. Detection only in the
       mockup: known MAME set names + folder hints; sets are .zip
       files whose inner ROMs carry no console extension. */
    id: 'cps2',
    name: 'Capcom CPS-2',
    uniqueExtensions: [],
    sharedExtensions: ['.zip'],
    emulatorIds: ['mame', 'retroarch'],
    folderKeywords: ['cps-2', 'cps2', 'capcom cps', 'cps ii'],
  },
];

/**
 * Well-known CPS-2 MAME set names (parent sets). A .zip whose
 * basename matches is a CPS-2 set regardless of folder. Detection
 * shape only — set-health/DAT verification is separate.
 */
export const CPS2_SET_NAMES = new Set([
  'sfa', 'sfa2', 'sfa3', 'sfz2al', 'ssf2', 'ssf2t', 'hsf2',
  'mvc', 'msh', 'mshvsf', 'xmcota', 'xvsf', 'xmvsf',
  'ddsom', 'ddtod', 'dstlk', 'nwarr', 'vsav', 'vsav2', 'vhunt2',
  'gigawing', 'progear', 'dimahoo', '1944', 'mpang', 'pzloop2',
  'ecofghtr', 'csclub', 'qndream', 'armwar', 'avsp', 'cybots',
  'megaman2', 'rockman2j', 'spf2t', 'sfa3u',
]);

/** CPS-2 set name for a path, or null when it is not a known set. */
export function cps2SetName(filePath: string): string | null {
  const base = path.basename(filePath).toLowerCase();
  const setName = base.endsWith('.zip') ? base.slice(0, -4) : base;
  return CPS2_SET_NAMES.has(setName) ? setName : null;
}

/** MAME set name from a set file path (basename without extension). */
export function mameSetName(targetPath: string): string {
  const base = path.basename(targetPath);
  const ext = path.extname(base);
  return (ext ? base.slice(0, -ext.length) : base).toLowerCase();
}

/**
 * A set name MAME may receive as an argv token. Real set names are
 * lowercase alphanumerics (plus `-`/`_`); anything else — above all
 * a leading dash (`-record.zip` → MAME option injection, audit B6)
 * — is refused rather than passed through.
 */
export function isSafeMameSetName(setName: string): boolean {
  return /^[a-z0-9][a-z0-9_-]*$/.test(setName);
}

/**
 * MAME launch argv: `mame <set>` — the set name replaces the file
 * path (MAME resolves sets from its rompath; the caller runs it
 * with the set's folder as cwd). Fullscreen adds -window off via
 * the documented -nowindow switch. Null when the set name is not
 * safe to pass as a token.
 */
export function buildMameArgv(
  baseArgv: string[],
  targetPath: string,
  fullscreen = false
): string[] | null {
  const setName = mameSetName(targetPath);
  if (!isSafeMameSetName(setName)) return null;
  return [...baseArgv, setName, ...(fullscreen ? ['-nowindow'] : [])];
}

const SYSTEM_BY_ID = new Map(SYSTEM_DEFS.map((s) => [s.id, s]));
const CATALOG_BY_ID = new Map(EMULATOR_CATALOG.map((e) => [e.id, e]));

function cleanGameTitle(filePath: string): string {
  const base = path.basename(filePath, path.extname(filePath));
  return base
    .replace(/\s*[\[(][^\]\)]*[\])]/g, '')
    .replace(/[._]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function quoteIfNeeded(arg: string): string {
  return quoteCommandArg(arg);
}

/* --- Launch templates: flag prefixes so a click boots straight into the game --- */

/** ares `--system` names per Nassau system id (ares uses its own system names). */
function aresSystemName(systemId: string | null, ext?: string): string | null {
  switch (systemId) {
    case 'nes':
      return 'Famicom';
    case 'snes':
      return 'Super Famicom';
    case 'n64':
      return 'Nintendo 64';
    case 'gb':
      if (ext === '.gba') return 'Game Boy Advance';
      if (ext === '.gbc') return 'Game Boy Color';
      if (ext === '.gb') return 'Game Boy';
      return null;
    case 'genesis':
      return 'Mega Drive';
    case 'sms':
      return 'Master System';
    case 'gg':
      return 'Game Gear';
    case 'pce':
      return 'PC Engine';
    case 'ngp':
      return 'Neo Geo Pocket';
    default:
      return null;
  }
}

function commandBaseName(command: string): string {
  const first = command.trim().split(/\s+/)[0] ?? '';
  return path.basename(first.replace(/^"|"$/g, '')).toLowerCase();
}

/**
 * Flag prefix for an emulator launch. Nassau's launch code appends the ROM
 * path last, so templates are flags only. Fullscreen flags are included only
 * where the emulator's documented CLI supports one.
 */
function launchTemplateFlags(
  emulatorId: string,
  baseCommand: string,
  systemId: string | null,
  ext?: string,
  options: LaunchOptions = {}
): string[] {
  const fullscreen = options.fullscreen === true;
  switch (emulatorId) {
    case 'pcsx2':
      return ['-batch', ...(fullscreen ? ['-fullscreen'] : []), '--'];
    case 'duckstation':
      return ['-batch', ...(fullscreen ? ['-fullscreen'] : []), '--'];
    case 'dolphin':
      // Dolphin has no --fullscreen flag; fullscreen is a config override (-C).
      return ['-b', ...(fullscreen ? ['-C', 'Dolphin.Display.Fullscreen=True'] : []), '-e'];
    case 'cemu':
      return [...(fullscreen ? ['-f'] : []), '-g'];
    case 'rpcs3':
      // --fullscreen is honored only together with --no-gui.
      return ['--no-gui', ...(fullscreen ? ['--fullscreen'] : [])];
    case 'ares': {
      const systemName = aresSystemName(systemId, ext);
      const base = systemName
        ? ['--system', quoteIfNeeded(systemName), '--no-file-prompt']
        : ['--no-file-prompt'];
      return fullscreen ? [...base, '--fullscreen'] : base;
    }
    case 'eden':
    case 'ryubing':
      // Ryujinx-lineage CLI: --fullscreen launches the game fullscreen.
      return fullscreen ? ['--fullscreen'] : [];
    case 'azahar':
    case 'azaharplus':
      // Short -f only: some Azahar versions misread --fullscreen.
      return fullscreen ? ['-f'] : [];
    case 'snes9x':
      return fullscreen ? ['-fullscreen'] : [];
    case 'melonds':
      return fullscreen ? ['-f'] : [];
    case 'retroarch':
      return fullscreen ? ['-f'] : [];
    case 'ppsspp':
      return fullscreen ? ['--fullscreen'] : [];
    case 'mupen64plus': {
      // --fullscreen is the mupen64plus console frontend's switch;
      // the RMG GUI frontend has no CLI fullscreen flag, and both
      // share this emulator id. Match any argv token so Flatpak
      // launches (`flatpak run …mupen64plus…`) still resolve.
      const tokens = baseCommand.split(/\s+/).map((t) => commandBaseName(t));
      return fullscreen &&
        tokens.some((t) => t.includes('mupen64plus')) &&
        !tokens.some((t) => t.includes('rmg'))
        ? ['--fullscreen']
        : [];
    }
    case 'mgba':
      // Both frontends document -f (mgba(6) and mgba-qt(6)).
      return fullscreen ? ['-f'] : [];
    default:
      return [];
  }
}

function buildLaunchCommand(
  emulatorId: string,
  baseCommand: string,
  systemId: string | null,
  ext?: string,
  options: LaunchOptions = {}
): string {
  const flags = launchTemplateFlags(emulatorId, baseCommand, systemId, ext, options);
  return flags.length > 0 ? `${baseCommand} ${flags.join(' ')}` : baseCommand;
}

function parseVdfStringPairs(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  const regex = /"([^"]+)"\s+"([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    result[match[1].toLowerCase()] = match[2];
  }
  return result;
}

/**
 * SteamID64 of the most-recent Steam login (loginusers.vdf), for
 * Steam achievements. Returns null when Steam has no login on
 * this machine. The VDF is read-only; ids are digit-validated.
 */
export function detectSteamId64(): string | null {
  for (const root of findSteamRoots()) {
    try {
      const text = readLooseTextPrefix(path.join(root, 'config', 'loginusers.vdf'));
      if (text === null) continue;
      const blocks = text.matchAll(/"(\d{17})"\s*\{([^}]*)\}/g);
      let fallback: string | null = null;
      for (const block of blocks) {
        if (/"MostRecent"\s*"1"/.test(block[2])) return block[1];
        fallback = fallback ?? block[1];
      }
      if (fallback) return fallback;
    } catch {
      /* try next root */
    }
  }
  return null;
}

function findSteamRoots(): string[] {
  const home = os.homedir();
  const candidates = [
    path.join(home, '.local', 'share', 'Steam'),
    path.join(home, '.steam', 'steam'),
    path.join(home, '.steam', 'debian-installation'),
    path.join(home, '.var', 'app', 'com.valvesoftware.Steam', '.local', 'share', 'Steam'),
    path.join(home, 'snap', 'steam', 'common', '.local', 'share', 'Steam'),
  ];

  const seenReal = new Set<string>();
  const roots: string[] = [];
  for (const dir of candidates) {
    if (!fs.existsSync(dir)) continue;
    try {
      const real = fs.realpathSync(dir);
      if (seenReal.has(real)) continue;
      seenReal.add(real);
      if (fs.existsSync(path.join(real, 'steamapps'))) {
        roots.push(real);
      }
    } catch {
      // skip unreadable candidate
    }
  }
  return roots;
}

function findSteamLibraryCover(steamRoots: string[], appId: string): string | undefined {
  for (const root of steamRoots) {
    const cacheDir = path.join(root, 'appcache', 'librarycache');
    const candidates = [
      path.join(cacheDir, `${appId}_library_600x900.jpg`),
      path.join(cacheDir, `${appId}_library_capsule.jpg`),
      path.join(cacheDir, appId, 'library_600x900.jpg'),
      path.join(cacheDir, appId, 'library_capsule.jpg'),
      path.join(cacheDir, `${appId}_header.jpg`),
      path.join(cacheDir, appId, 'header.jpg'),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
  }
  return undefined;
}

export function scanSteamGames(): SteamGameInfo[] {
  const steamRoots = findSteamRoots();
  const libraryPaths = new Set<string>(steamRoots);

  for (const root of steamRoots) {
    const vdfPath = path.join(root, 'steamapps', 'libraryfolders.vdf');
    if (!fs.existsSync(vdfPath)) continue;
    try {
      const content = readLooseTextPrefix(vdfPath);
      if (content === null) continue;
      const pathRegex = /"path"\s+"([^"]+)"/g;
      let match: RegExpExecArray | null;
      while ((match = pathRegex.exec(content)) !== null) {
        const libPath = match[1].replace(/\\\\/g, '\\');
        if (fs.existsSync(path.join(libPath, 'steamapps'))) {
          libraryPaths.add(libPath);
        }
      }
    } catch {
      // ignore malformed libraryfolders.vdf
    }
  }

  const gamesById = new Map<string, SteamGameInfo>();

  for (const libPath of libraryPaths) {
    const steamappsDir = path.join(libPath, 'steamapps');
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(steamappsDir);
    } catch {
      continue;
    }

    for (const file of entries) {
      if (!/^appmanifest_\d+\.acf$/i.test(file)) continue;
      const fullAcf = path.join(steamappsDir, file);
      try {
        const raw = readLooseTextPrefix(fullAcf);
        if (raw === null) continue;
        const kv = parseVdfStringPairs(raw);
        const appId = kv['appid'];
        const name = kv['name'];
        const installDir = kv['installdir'];
        if (!appId || !name || !installDir) continue;
        // Manifest fields are untrusted input (L2): the app id becomes
        // a steam:// URL and installdir becomes a filesystem path.
        if (!/^\d{1,12}$/.test(appId)) continue;
        if (
          installDir.includes('/') ||
          installDir.includes('\\') ||
          installDir === '.' ||
          installDir === '..'
        ) {
          continue;
        }
        const commonDir = path.resolve(steamappsDir, 'common');
        const installFullPath = path.resolve(commonDir, installDir);
        if (!installFullPath.startsWith(commonDir + path.sep)) continue;

        // Skip Proton / Steamworks Redistributables / Steam Linux Runtime tools
        if (
          /^(Proton\b|Steam Linux Runtime|Steamworks Common Redistributables)/i.test(name)
        ) {
          continue;
        }

        if (!gamesById.has(appId)) {
          gamesById.set(appId, {
            appId,
            name: cleanDisplayText(name, 200),
            installFullPath,
            coverImage: findSteamLibraryCover(steamRoots, appId),
          });
        }
      } catch {
        // skip unreadable manifest
      }
    }
  }

  return Array.from(gamesById.values()).sort((a, b) => a.name.localeCompare(b.name));
}

function protonSortWeight(name: string): number {
  const numMatch = /Proton\s+(\d+(?:\.\d+)?)/i.exec(name);
  if (numMatch) return 1000 + Number.parseFloat(numMatch[1]);
  if (/experimental/i.test(name)) return 950;
  if (/hotfix/i.test(name)) return 900;
  if (/ge-proton/i.test(name)) return 975;
  return 500;
}

export function detectProtonVersions(): ProtonVersionInfo[] {
  const steamRoots = findSteamRoots();
  const seenDirs = new Set<string>();
  const versions: ProtonVersionInfo[] = [];

  for (const root of steamRoots) {
    const searchDirs = [
      path.join(root, 'steamapps', 'common'),
      path.join(root, 'compatibilitytools.d'),
    ];

    for (const parent of searchDirs) {
      if (!fs.existsSync(parent)) continue;
      let entries: string[] = [];
      try {
        entries = fs.readdirSync(parent);
      } catch {
        continue;
      }

      for (const name of entries) {
        const dirPath = path.join(parent, name);
        const protonBin = path.join(dirPath, 'proton');
        if (!fs.existsSync(protonBin)) continue;
        try {
          const real = fs.realpathSync(dirPath);
          if (seenDirs.has(real)) continue;
          seenDirs.add(real);
          versions.push({
            id: real,
            name,
            protonDir: real,
            steamRoot: root,
          });
        } catch {
          // skip
        }
      }
    }
  }

  return versions.sort((a, b) => protonSortWeight(b.name) - protonSortWeight(a.name));
}

function matchSteamGameForPath(
  filePath: string,
  games: SteamGameInfo[] = scanSteamGames()
): SteamGameInfo | null {
  const normalized = path.resolve(filePath);

  // Check if picking appmanifest_<id>.acf directly
  const acfMatch = /^appmanifest_(\d+)\.acf$/i.exec(path.basename(normalized));
  if (acfMatch) {
    const byId = games.find((g) => g.appId === acfMatch[1]);
    if (byId) return byId;
  }

  for (const game of games) {
    const base = path.resolve(game.installFullPath);
    if (normalized === base || normalized.startsWith(base + path.sep)) {
      return game;
    }
  }
  return null;
}

interface PathCandidate {
  fullPath: string;
  trust: 'system' | 'user';
}

interface DesktopCandidate {
  name: string;
  /** Stored command string (argv, field codes stripped). */
  command: string;
  /** Executable token shown to the user. */
  commandPath: string;
  trust: 'system' | 'user';
}

function isUnderHome(dir: string, home: string): boolean {
  let resolved = path.resolve(dir);
  try {
    // A symlinked PATH dir pointing into home is a home dir.
    resolved = fs.realpathSync(dir);
  } catch {
    /* nonexistent: lexical check */
  }
  return resolved === home || resolved.startsWith(home + path.sep);
}

/**
 * Parse a .desktop Exec line per the Desktop Entry specification:
 * space-separated arguments, double-quoted arguments with backslash
 * escapes for " ` $ \, and % field codes. Returns argv without field
 * codes, or null when the line is unusable or smuggles shell syntax
 * (Exec is never run through a shell, and Nassau won't store one that
 * pretends otherwise).
 */
export function parseDesktopExec(execLine: string): string[] | null {
  const argv: string[] = [];
  let current = '';
  let hasCurrent = false;
  let inQuotes = false;
  for (let i = 0; i < execLine.length; i++) {
    const ch = execLine[i];
    if (inQuotes) {
      if (ch === '"') {
        inQuotes = false;
      } else if (ch === '\\' && i + 1 < execLine.length && '"`$\\'.includes(execLine[i + 1])) {
        current += execLine[i + 1];
        i++;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      hasCurrent = true;
    } else if (ch === '\\' && i + 1 < execLine.length) {
      current += execLine[i + 1];
      hasCurrent = true;
      i++;
    } else if (/\s/.test(ch)) {
      if (hasCurrent || current.length > 0) {
        argv.push(current);
        current = '';
        hasCurrent = false;
      }
    } else {
      current += ch;
      hasCurrent = true;
    }
  }
  if (inQuotes) return null;
  if (hasCurrent || current.length > 0) argv.push(current);

  const cleaned: string[] = [];
  for (const arg of argv) {
    if (/^%[fFuUdDnNickvm]$/.test(arg)) continue;
    cleaned.push(arg.replace(/%%/g, '%').replace(/%[fFuUdDnNickvm]/g, ''));
  }
  const result = cleaned.filter((a) => a.length > 0);
  if (result.length === 0) return null;
  // The executable token must not carry shell metacharacters.
  if (/[;|&`$<>\n\r]/.test(result[0])) return null;
  return result;
}

/** The real executable behind an argv that may start with `env VAR=...`. */
function desktopExecutableToken(argv: string[]): string {
  let i = 0;
  if (path.basename(argv[0]) === 'env') {
    i = 1;
    while (i < argv.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[i]) || argv[i].startsWith('-'))) {
      i++;
    }
  }
  return argv[i] ?? argv[0];
}

function collectExecutableCandidates(): {
  pathEntries: Map<string, PathCandidate>;
  snapBins: Map<string, string>;
  flatpakApps: Set<string>;
  appImages: { name: string; fullPath: string }[];
  desktopEntries: DesktopCandidate[];
} {
  const home = os.homedir();
  const pathEntries = new Map<string, PathCandidate>();
  const snapBins = new Map<string, string>();
  const flatpakApps = new Set<string>();
  const appImages: { name: string; fullPath: string }[] = [];
  const desktopEntries: DesktopCandidate[] = [];

  // 1. PATH binaries. System directories are scanned before home
  // directories so a planted binary in a home folder can never shadow
  // a system install of the same name (H2).
  const rawPathDirs = (process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin')
    .split(':')
    .filter(Boolean);
  // Relative PATH entries resolve against the cwd: never trusted.
  const systemPathDirs = rawPathDirs.filter((d) => path.isAbsolute(d) && !isUnderHome(d, home));
  const userPathDirs = rawPathDirs.filter((d) => path.isAbsolute(d) && isUnderHome(d, home));
  userPathDirs.push(path.join(home, '.local', 'bin'));

  for (const [dirs, trust] of [
    [systemPathDirs, 'system'],
    [userPathDirs, 'user'],
  ] as const) {
    for (const dir of dirs) {
      if (!fs.existsSync(dir)) continue;
      try {
        for (const entry of fs.readdirSync(dir)) {
          const lower = entry.toLowerCase();
          if (!pathEntries.has(lower)) {
            pathEntries.set(lower, { fullPath: path.join(dir, entry), trust });
          }
        }
      } catch {
        // skip
      }
    }
  }

  // 2. Snap binaries (/snap/bin)
  const snapDir = '/snap/bin';
  if (fs.existsSync(snapDir)) {
    try {
      for (const entry of fs.readdirSync(snapDir)) {
        snapBins.set(entry.toLowerCase(), path.join(snapDir, entry));
      }
    } catch {
      // skip
    }
  }

  // 3. Flatpak apps
  try {
    const out = execFileSync('flatpak', ['list', '--app', '--columns=application'], {
      timeout: 2000,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    for (const line of out.split('\n')) {
      const id = line.trim();
      if (id) flatpakApps.add(id);
    }
  } catch {
    // flatpak may not be installed
  }

  // 4. AppImages in common user folders. Only executable files count:
  // a downloaded AppImage the user never made executable is not an
  // installed emulator.
  const appImageDirs = [
    path.join(home, 'Applications'),
    path.join(home, 'Emulators'),
    path.join(home, 'Games'),
    path.join(home, 'Downloads'),
    path.join(home, '.local', 'bin'),
  ];
  for (const dir of appImageDirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      for (const entry of fs.readdirSync(dir)) {
        const full = path.join(dir, entry);
        if (!entry.toLowerCase().endsWith('.appimage')) continue;
        try {
          const stat = fs.statSync(full);
          if (stat.isFile() && (stat.mode & 0o111) !== 0) {
            appImages.push({ name: entry.toLowerCase(), fullPath: full });
          }
        } catch {
          // skip
        }
      }
    } catch {
      // skip
    }
  }

  // 5. Desktop files. System locations first; user entries are marked
  // 'user' trust and only considered after system installs.
  const desktopDirs: { dir: string; trust: 'system' | 'user' }[] = [
    { dir: '/usr/share/applications', trust: 'system' },
    { dir: '/var/lib/snapd/desktop/applications', trust: 'system' },
    { dir: '/var/lib/flatpak/exports/share/applications', trust: 'system' },
    { dir: path.join(home, '.local', 'share', 'applications'), trust: 'user' },
    {
      dir: path.join(home, '.local', 'share', 'flatpak', 'exports', 'share', 'applications'),
      trust: 'user',
    },
  ];
  for (const { dir, trust } of desktopDirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      for (const entry of fs.readdirSync(dir)) {
        if (!entry.endsWith('.desktop')) continue;
        const filePath = path.join(dir, entry);
        try {
          if (fs.statSync(filePath).size > 256 * 1024) continue;
        } catch {
          continue;
        }
        // Prefix read (not whole-file): the stat cap above is a
        // precheck, the read itself stays bounded if the file
        // grows between stat and read.
        const content = readLooseTextPrefix(filePath, 256 * 1024);
        if (content === null) continue;
        const nameMatch = /^Name=(.+)$/m.exec(content);
        const execMatch = /^Exec=(.+)$/m.exec(content);
        if (!nameMatch || !execMatch) continue;
        const argv = parseDesktopExec(execMatch[1].trim());
        if (!argv) continue;
        desktopEntries.push({
          name: nameMatch[1].toLowerCase(),
          command: argv.map(quoteCommandArg).join(' '),
          commandPath: desktopExecutableToken(argv),
          trust,
        });
      }
    } catch {
      // skip
    }
  }

  return { pathEntries, snapBins, flatpakApps, appImages, desktopEntries };
}

function matchesPattern(haystack: string, pattern: string): boolean {
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(haystack);
}

function detectEmulatorInstall(
  entry: EmulatorCatalogEntry,
  env: ReturnType<typeof collectExecutableCandidates>
): DetectedEmulator | null {
  // Priority: system installs first (Snap, Flatpak, system PATH, system
  // desktop entries), then user-folder installs (user PATH, user
  // desktop entries, AppImages). A binary sitting in Downloads can
  // never outrank a real install (H2).

  // 1. Snap bins (supports both exact binaryPatterns and <pattern>-kyu or <pattern>.* prefixes)
  for (const [snapName, snapPath] of env.snapBins.entries()) {
    if (
      entry.binaryPatterns.some(
        (pat) =>
          snapName === pat ||
          snapName.startsWith(`${pat}-`) ||
          snapName.startsWith(`${pat}.`)
      )
    ) {
      return {
        id: entry.id,
        name: `${entry.name} (Snap)`,
        command: quoteIfNeeded(snapPath),
        source: 'snap',
        website: entry.website,
        trust: 'system',
        commandPath: snapPath,
      };
    }
  }

  // 2. Flatpak
  for (const flatId of entry.flatpakIds) {
    if (env.flatpakApps.has(flatId)) {
      return {
        id: entry.id,
        name: `${entry.name} (Flatpak)`,
        command: `flatpak run ${flatId}`,
        source: 'flatpak',
        website: entry.website,
        trust: 'system',
        commandPath: `flatpak run ${flatId}`,
      };
    }
  }

  // 3. PATH binaries, system dirs before home dirs
  for (const trust of ['system', 'user'] as const) {
    for (const pat of entry.binaryPatterns) {
      const found = env.pathEntries.get(pat);
      if (found && found.trust === trust) {
        return {
          id: entry.id,
          name: entry.name,
          command: quoteIfNeeded(found.fullPath),
          source: 'path',
          website: entry.website,
          trust,
          commandPath: found.fullPath,
        };
      }
    }
  }

  // 4. Desktop entries, system before user
  for (const trust of ['system', 'user'] as const) {
    for (const d of env.desktopEntries) {
      if (d.trust !== trust) continue;
      if (
        entry.binaryPatterns.some(
          (pat) => matchesPattern(d.name, pat) || matchesPattern(d.command, pat)
        )
      ) {
        return {
          id: entry.id,
          name: entry.name,
          command: d.command,
          source: 'desktop',
          website: entry.website,
          trust,
          commandPath: d.commandPath,
        };
      }
    }
  }

  // 5. AppImages in home folders (lowest priority; Nassau asks before
  // the first launch — see the main-process trust registry)
  for (const ai of env.appImages) {
    if (entry.binaryPatterns.some((pat) => matchesPattern(ai.name, pat))) {
      return {
        id: entry.id,
        name: `${entry.name} (AppImage)`,
        command: quoteIfNeeded(ai.fullPath),
        source: 'appimage',
        website: entry.website,
        trust: 'user',
        commandPath: ai.fullPath,
      };
    }
  }

  return null;
}

/* --- System identification: unique extension -> disc header -> folder hint --- */

type SectorReader = (sector: number) => Buffer | null;

function readFileRange(fd: number, offset: number, length: number): Buffer | null {
  try {
    const buf = Buffer.alloc(length);
    const read = fs.readSync(fd, buf, 0, length, offset);
    return read === length ? buf : null;
  } catch {
    return null;
  }
}

function nintendoMagicSystem(sector0: Buffer): 'gamecube' | 'wii' | null {
  if (sector0.length >= 0x20) {
    if (sector0.readUInt32BE(0x18) === 0x5d1c9ea3) return 'wii';
    if (sector0.readUInt32BE(0x1c) === 0xc2339f3d) return 'gamecube';
  }
  return null;
}

interface IsoDirEntry {
  name: string;
  extent: number;
  size: number;
  isDir: boolean;
}

function parseIsoRootDir(readSector: SectorReader): IsoDirEntry[] | null {
  const pvd = readSector(16);
  if (!pvd || pvd[0] !== 1 || pvd.toString('ascii', 1, 6) !== 'CD001') return null;
  const rootExtent = pvd.readUInt32LE(156 + 2);
  const rootSize = pvd.readUInt32LE(156 + 10);
  if (rootSize <= 0 || rootSize > 16 * 1024 * 1024) return null;

  const chunks: Buffer[] = [];
  const sectorCount = Math.ceil(rootSize / 2048);
  for (let i = 0; i < sectorCount; i++) {
    const sector = readSector(rootExtent + i);
    if (!sector) return null;
    chunks.push(sector);
  }
  const dir = Buffer.concat(chunks).subarray(0, rootSize);

  const entries: IsoDirEntry[] = [];
  let pos = 0;
  while (pos < dir.length) {
    const len = dir[pos];
    if (len === 0) {
      pos = (Math.floor(pos / 2048) + 1) * 2048;
      continue;
    }
    if (pos + len > dir.length || len < 34) break;
    const nameLen = dir[pos + 32];
    const rawName = dir.toString('ascii', pos + 33, pos + 33 + nameLen);
    const name = rawName.replace(/;1$/, '').toUpperCase();
    entries.push({
      name,
      extent: dir.readUInt32LE(pos + 2),
      size: dir.readUInt32LE(pos + 10),
      isDir: (dir[pos + 25] & 0x02) !== 0,
    });
    pos += len;
  }
  return entries;
}

function readIsoFile(readSector: SectorReader, entry: IsoDirEntry, cap: number): Buffer | null {
  const size = Math.min(entry.size, cap);
  const chunks: Buffer[] = [];
  const sectorCount = Math.ceil(size / 2048);
  for (let i = 0; i < sectorCount; i++) {
    const sector = readSector(entry.extent + i);
    if (!sector) return null;
    chunks.push(sector);
  }
  return Buffer.concat(chunks).subarray(0, size);
}

function sniffWithSectorReader(readSector: SectorReader): string | null {
  const sector0 = readSector(0);
  if (sector0) {
    const nintendo = nintendoMagicSystem(sector0);
    if (nintendo) return nintendo;
  }
  const entries = parseIsoRootDir(readSector);
  if (!entries) return null;
  const names = new Set(entries.map((e) => e.name));
  if (names.has('PSP_GAME') || names.has('UMD_DATA.BIN')) return 'psp';
  const cnf = entries.find((e) => e.name === 'SYSTEM.CNF' && !e.isDir);
  if (cnf) {
    const data = readIsoFile(readSector, cnf, 65536);
    if (data) {
      const text = data.toString('ascii');
      if (/BOOT2\s*=/i.test(text)) return 'ps2';
      if (/BOOT\s*=/i.test(text)) return 'ps1';
    }
  }
  return null;
}

function sectorReaderForFile(
  fd: number,
  sectorSize: number,
  dataOffset: number
): SectorReader {
  return (sector) => readFileRange(fd, sector * sectorSize + dataOffset, 2048);
}

function sniffRawDiscFile(filePath: string, preferRaw: boolean): string | null {
  let fd: number;
  try {
    fd = fs.openSync(filePath, 'r');
  } catch {
    return null;
  }
  try {
    const modes: [number, number][] = preferRaw
      ? [
          [2352, 24],
          [2352, 16],
          [2048, 0],
        ]
      : [
          [2048, 0],
          [2352, 24],
          [2352, 16],
        ];
    for (const [sectorSize, dataOffset] of modes) {
      const found = sniffWithSectorReader(sectorReaderForFile(fd, sectorSize, dataOffset));
      if (found) return found;
    }
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

/** True when `resolved` stays inside `root` (both already absolute). */
function isInsideDir(resolved: string, root: string): boolean {
  const r = path.resolve(root);
  return resolved === r || resolved.startsWith(r + path.sep);
}

/**
 * Realpath containment for cue/m3u references (audit L-6): a symlinked
 * reference inside the scan root must not pull the sniffer outside
 * it. Mirrors playlistScan.ts: resolve the real target and require it
 * inside the real root. Returns the lexical resolved path (so scan
 * bookkeeping still matches candidate paths) when contained.
 */
function containedReference(resolved: string, root: string): string | null {
  if (!isInsideDir(resolved, root)) return null;
  try {
    const realRoot = fs.realpathSync(root);
    const realTarget = fs.realpathSync(resolved);
    if (!isInsideDir(realTarget, realRoot)) return null;
  } catch {
    return null; // missing target or unreadable root
  }
  return resolved;
}

export function parseCueReferencedFile(
  cuePath: string,
  containmentRoot?: string
): string | null {
  try {
    const text = readLooseTextPrefix(cuePath);
    if (text === null) return null;
    const match = /FILE\s+"([^"]+)"/i.exec(text) ?? /FILE\s+(\S+)/i.exec(text);
    if (!match) return null;
    const resolved = path.resolve(path.dirname(cuePath), match[1]);
    // A cue sheet must not pull the sniffer (or a launch) outside the
    // folder being scanned / the picked file's own folder (M8).
    const root = containmentRoot ?? path.dirname(cuePath);
    return containedReference(resolved, root);
  } catch {
    return null;
  }
}

/** Bound on references honored from one loose .m3u (prefix already caps bytes). */
const MAX_M3U_REFERENCES = 4096;

export function parseM3uReferences(m3uPath: string, containmentRoot?: string): string[] {
  try {
    const text = readLooseTextPrefix(m3uPath);
    if (text === null) return [];
    const refs: string[] = [];
    const root = containmentRoot ?? path.dirname(m3uPath);
    for (const line of text.split(/\r?\n/)) {
      if (refs.length >= MAX_M3U_REFERENCES) break;
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const resolved = path.resolve(path.dirname(m3uPath), trimmed);
      const contained = containedReference(resolved, root);
      if (contained) refs.push(contained);
    }
    return refs;
  } catch {
    return [];
  }
}

function sniffCsoFile(filePath: string): string | null {
  let fd: number;
  try {
    fd = fs.openSync(filePath, 'r');
  } catch {
    return null;
  }
  try {
    const header = readFileRange(fd, 0, 0x18);
    if (!header) return null;
    const fileSize = fs.fstatSync(fd).size;
    const info = validateCsoHeader(header, fileSize);
    if (!info) return null;
    const { headerSize, blockSize, align, blockCount } = info;
    const index = readFileRange(fd, headerSize, (blockCount + 1) * 4);
    if (!index) return null;

    const blockCache = new Map<number, Buffer | null>();
    const readBlock = (block: number): Buffer | null => {
      if (blockCache.has(block)) return blockCache.get(block) ?? null;
      let result: Buffer | null = null;
      if (block < 0 || block >= blockCount) {
        blockCache.set(block, null);
        return null;
      }
      const entry = index.readUInt32LE(block * 4);
      const nextEntry = index.readUInt32LE((block + 1) * 4);
      const offset = (entry & 0x7fffffff) * 2 ** align;
      const nextOffset = (nextEntry & 0x7fffffff) * 2 ** align;
      const compressed = (entry & 0x80000000) === 0;
      const storedLength = nextOffset - offset;
      // A stored block is never larger than the raw block (plus slack);
      // anything else is a crafted header.
      if (storedLength < 0 || storedLength > blockSize + 1024) {
        blockCache.set(block, null);
        return null;
      }
      const stored = readFileRange(fd, offset, storedLength);
      if (stored) {
        if (!compressed) {
          result = stored.subarray(0, blockSize);
        } else {
          result =
            inflateBounded(stored, blockSize) ?? inflateRawBounded(stored, blockSize);
        }
      }
      blockCache.set(block, result);
      return result;
    };

    const readSector: SectorReader = (sector) => {
      const byteOffset = sector * 2048;
      const block = Math.floor(byteOffset / blockSize);
      const data = readBlock(block);
      if (!data) return null;
      const within = byteOffset - block * blockSize;
      const out = Buffer.alloc(2048);
      data.copy(out, 0, within, Math.min(within + 2048, data.length));
      if (within + 2048 > data.length) {
        const next = readBlock(block + 1);
        if (next) next.copy(out, data.length - within, 0, within + 2048 - data.length);
      }
      return out;
    };
    return sniffWithSectorReader(readSector);
  } finally {
    fs.closeSync(fd);
  }
}

function sniffGzFile(filePath: string): string | null {
  try {
    const stat = fs.statSync(filePath);
    if (stat.size > 128 * 1024 * 1024) return null;
    const data = gunzipBounded(
      fs.readFileSync(filePath),
      MAX_SNIFF_DECOMPRESSED_BYTES
    );
    if (!data) return null;
    const readSector: SectorReader = (sector) => {
      const start = sector * 2048;
      if (start + 2048 > data.length) return null;
      return data.subarray(start, start + 2048);
    };
    return sniffWithSectorReader(readSector);
  } catch {
    return null;
  }
}

function sniffChdFile(filePath: string): string | null {
  let fd: number;
  try {
    fd = fs.openSync(filePath, 'r');
  } catch {
    return null;
  }
  try {
    const header = readFileRange(fd, 0, 124);
    if (!header || header.toString('ascii', 0, 8) !== 'MComprHD') return null;
    const version = header.readUInt32BE(12);
    if (version < 5) return null;
    let metaOffset = Number(header.readBigUInt64BE(40));
    const texts: string[] = [];
    for (let i = 0; i < 32 && metaOffset > 0; i++) {
      const metaHeader = readFileRange(fd, metaOffset, 16);
      if (!metaHeader) break;
      const length = metaHeader.readUIntBE(5, 3);
      const next = Number(metaHeader.readBigUInt64BE(8));
      const data = readFileRange(fd, metaOffset + 16, Math.min(length, 4096));
      if (data) texts.push(data.toString('utf-8'));
      if (next === 0 || next === metaOffset) break;
      metaOffset = next;
    }
    const haystack = texts.join('\n').toLowerCase();
    if (/playstation\s*2|\bps2\b/.test(haystack)) return 'ps2';
    if (/\bpsp\b/.test(haystack)) return 'psp';
    if (/gamecube/.test(haystack)) return 'gamecube';
    if (/\bwii\b/.test(haystack)) return 'wii';
    if (/playstation|\bpsx\b|\bps1\b/.test(haystack)) return 'ps1';
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

function sniffDiscSystem(filePath: string, ext: string): string | null {
  // A crafted disc image must never take down identification or a
  // whole folder scan (M5): any sniffer failure means "unknown".
  try {
    switch (ext) {
      case '.iso':
        return sniffRawDiscFile(filePath, false);
      case '.bin':
        return sniffRawDiscFile(filePath, true);
      case '.cue': {
        const bin = parseCueReferencedFile(filePath);
        return bin ? sniffRawDiscFile(bin, true) : null;
      }
      case '.cso':
        return sniffCsoFile(filePath);
      case '.gz':
        return sniffGzFile(filePath);
      case '.chd':
        return sniffChdFile(filePath);
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/* --- PlayStation 3 game folders (PS3_GAME/USRDIR/EBOOT.BIN) --- */

function findChildPath(dir: string, name: string): string | null {
  try {
    const lower = name.toLowerCase();
    for (const entry of fs.readdirSync(dir)) {
      if (entry.toLowerCase() === lower) return path.join(dir, entry);
    }
  } catch {
    // unreadable dir
  }
  return null;
}

function isDirectory(p: string | null): p is string {
  if (!p) return false;
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isFile(p: string | null): p is string {
  if (!p) return false;
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

interface Ps3GameFolder {
  gameDir: string;
  ebootPath: string;
  sfoPath: string | null;
}

/** Detect an extracted PS3 game rooted at `dir` (disc layout or installed layout). */
function findPs3GameFolder(dir: string): Ps3GameFolder | null {
  const ps3Game = findChildPath(dir, 'PS3_GAME');
  if (isDirectory(ps3Game)) {
    const usrdir = findChildPath(ps3Game, 'USRDIR');
    const eboot = isDirectory(usrdir) ? findChildPath(usrdir, 'EBOOT.BIN') : null;
    if (isFile(eboot)) {
      return { gameDir: dir, ebootPath: eboot, sfoPath: findChildPath(ps3Game, 'PARAM.SFO') };
    }
    return null;
  }
  // Installed layout (dev_hdd0/game/<TITLEID>): PARAM.SFO + USRDIR/EBOOT.BIN
  const sfo = findChildPath(dir, 'PARAM.SFO');
  const usrdir = findChildPath(dir, 'USRDIR');
  const eboot = isDirectory(usrdir) ? findChildPath(usrdir, 'EBOOT.BIN') : null;
  if (isFile(sfo) && isFile(eboot)) {
    return { gameDir: dir, ebootPath: eboot, sfoPath: sfo };
  }
  return null;
}

/** Minimal PARAM.SFO parse: returns the TITLE string, or null. */
function parseSfoTitle(sfoPath: string): string | null {
  try {
    const stat = fs.statSync(sfoPath);
    if (!stat.isFile() || stat.size > 1024 * 1024) return null;
    return parseSfoTitleBuffer(fs.readFileSync(sfoPath));
  } catch {
    return null;
  }
}

function parseSfoTitleBuffer(data: Buffer): string | null {
  try {
    if (data.length < 20 || data.readUInt32LE(0) !== 0x46535000) return null;
    const keyTableStart = data.readUInt32LE(8);
    const dataTableStart = data.readUInt32LE(12);
    const entryCount = data.readUInt32LE(16);
    for (let i = 0; i < entryCount; i++) {
      const entryOff = 20 + i * 16;
      if (entryOff + 16 > data.length) break;
      const keyOffset = data.readUInt16LE(entryOff);
      const dataLen = data.readUInt32LE(entryOff + 4);
      const dataOffset = data.readUInt32LE(entryOff + 12);
      const keyStart = keyTableStart + keyOffset;
      if (keyStart >= data.length) continue;
      const keyEnd = data.indexOf(0, keyStart);
      if (keyEnd < 0) continue;
      const key = data.toString('ascii', keyStart, keyEnd);
      if (key !== 'TITLE') continue;
      const valueStart = dataTableStart + dataOffset;
      const value = data
        .toString('utf-8', valueStart, Math.min(valueStart + dataLen, data.length))
        .replace(/\0.*$/s, '')
        .trim();
      return value.length > 0 ? value : null;
    }
    return null;
  } catch {
    return null;
  }
}

function ps3GameTitle(game: Ps3GameFolder): string {
  const fromSfo = game.sfoPath ? parseSfoTitle(game.sfoPath) : null;
  if (fromSfo) return fromSfo;
  return cleanGameTitle(path.basename(game.gameDir)) || path.basename(game.gameDir);
}

/** Title for a directly-picked EBOOT.BIN inside a PS3 game folder. */
function ps3TitleForEboot(ebootPath: string): string | null {
  const usrdir = path.dirname(ebootPath);
  const parent = path.dirname(usrdir);
  const candidates = [
    path.join(parent, 'PARAM.SFO'),
    path.join(path.dirname(parent), 'PARAM.SFO'),
  ];
  for (const candidate of candidates) {
    if (isFile(candidate)) {
      const title = parseSfoTitle(candidate);
      if (title) return title;
    }
  }
  const gameDir = path.basename(parent).toLowerCase() === 'ps3_game' ? path.dirname(parent) : parent;
  return cleanGameTitle(path.basename(gameDir)) || null;
}

function folderHintSystem(filePath: string): string | null {
  const dirs: string[] = [];
  let cursor = path.dirname(path.resolve(filePath));
  for (let i = 0; i < 4; i++) {
    dirs.push(path.basename(cursor).toLowerCase().replace(/[_\-.]+/g, ' '));
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  for (const dir of dirs) {
    let best: { systemId: string; keywordLength: number } | null = null;
    for (const system of SYSTEM_DEFS) {
      for (const keyword of system.folderKeywords) {
        const pattern = new RegExp(
          `(^|[^a-z0-9])${keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`
        );
        if (pattern.test(dir) && (!best || keyword.length > best.keywordLength)) {
          best = { systemId: system.id, keywordLength: keyword.length };
        }
      }
    }
    if (best) return best.systemId;
  }
  return null;
}

function identifySystem(filePath: string, depth = 0): SystemIdentification {
  const ext = path.extname(filePath).toLowerCase();

  if (ext === '.m3u' && depth < 2) {
    const refs = parseM3uReferences(filePath);
    if (refs.length > 0) {
      const inner = identifySystem(refs[0], depth + 1);
      if (inner.systemId) return inner;
    }
    return { systemId: null, via: 'unknown' };
  }

  // PS3 extracted games boot from EBOOT.BIN inside a PS3_GAME/USRDIR tree.
  if (ext === '.bin' && path.basename(filePath).toLowerCase() === 'eboot.bin') {
    const segments = path.resolve(filePath).split(path.sep).map((s) => s.toLowerCase());
    if (segments.includes('ps3_game') || segments.includes('usrdir')) {
      return { systemId: 'ps3', via: 'header' };
    }
  }

  for (const system of SYSTEM_DEFS) {
    if (system.uniqueExtensions.includes(ext)) {
      return { systemId: system.id, via: 'extension' };
    }
  }

  // CPS-2 arcade sets: known MAME set names identify the board.
  if (cps2SetName(filePath)) {
    return { systemId: 'cps2', via: 'header' };
  }

  if (DISC_EXTENSIONS.includes(ext)) {
    const sniffed = sniffDiscSystem(filePath, ext);
    if (sniffed) return { systemId: sniffed, via: 'header' };
  }

  const hinted = folderHintSystem(filePath);
  if (hinted) return { systemId: hinted, via: 'folder' };

  return { systemId: null, via: 'unknown' };
}

/* --- Zipped ROMs: peek inside .zip files, extract silently to the cache --- */

/** Extensions Nassau treats as playable ROMs inside a zip (never .pkg/.exe). */
const ZIP_ROM_EXTENSIONS = new Set<string>(
  SYSTEM_DEFS.flatMap((s) => [...s.uniqueExtensions, ...s.sharedExtensions]).filter(
    (ext) => ext !== '.pkg'
  )
);

interface ZipRomCandidate {
  entry: ZipEntryInfo;
  entryName: string;
  ext: string;
  title: string;
  systemId: string | null;
  identifiedVia: IdentifiedVia;
  companions: ZipCompanion[];
}

interface ZipPeekResult {
  candidates: ZipRomCandidate[];
  /** Set when the zip could not be read at all. */
  error?: string;
}

function sectorReaderForBuffer(
  data: Buffer,
  sectorSize: number,
  dataOffset: number
): SectorReader {
  return (sector) => {
    const start = sector * sectorSize + dataOffset;
    if (start + 2048 > data.length) return null;
    return data.subarray(start, start + 2048);
  };
}

function sniffBufferDisc(data: Buffer, preferRaw: boolean): string | null {
  const modes: [number, number][] = preferRaw
    ? [
        [2352, 24],
        [2352, 16],
        [2048, 0],
      ]
    : [
        [2048, 0],
        [2352, 24],
        [2352, 16],
      ];
  for (const [sectorSize, dataOffset] of modes) {
    const found = sniffWithSectorReader(sectorReaderForBuffer(data, sectorSize, dataOffset));
    if (found) return found;
  }
  return null;
}

function zipEntryBaseName(entryName: string): string {
  return entryName.split('/').pop() ?? entryName;
}

interface ZipEntryIndex {
  byPath: Map<string, ZipEntryInfo>;
  byBase: Map<string, ZipEntryInfo>;
}

/** Path/basename index so companion lookup is O(1), not a linear
 * scan per reference (verification re-attack: 11k cue refs x 4096
 * entries blocked the main thread for seconds). */
function indexZipEntries(entries: ZipEntryInfo[]): ZipEntryIndex {
  const byPath = new Map<string, ZipEntryInfo>();
  const byBase = new Map<string, ZipEntryInfo>();
  for (const entry of entries) {
    const lower = entry.name.toLowerCase();
    if (!byPath.has(lower)) byPath.set(lower, entry);
    const base = zipEntryBaseName(lower);
    if (!byBase.has(base)) byBase.set(base, entry);
  }
  return { byPath, byBase };
}

function findZipEntryByReference(
  index: ZipEntryIndex,
  fromEntryName: string,
  reference: string
): ZipEntryInfo | null {
  const refNormalized = reference.replace(/\\/g, '/');
  const fromDir = fromEntryName.split('/').slice(0, -1).join('/');
  const joined = fromDir ? `${fromDir}/${refNormalized}` : refNormalized;
  return (
    index.byPath.get(joined.toLowerCase()) ??
    index.byBase.get(zipEntryBaseName(refNormalized).toLowerCase()) ??
    null
  );
}

async function identifyZipCandidate(
  zipPath: string,
  entry: ZipEntryInfo,
  ext: string,
  companions: ZipCompanion[]
): Promise<SystemIdentification> {
  const lowerName = entry.name.toLowerCase();
  if (ext === '.bin' && zipEntryBaseName(lowerName) === 'eboot.bin') {
    const segments = lowerName.split('/');
    if (segments.includes('ps3_game') || segments.includes('usrdir')) {
      return { systemId: 'ps3', via: 'header' };
    }
  }

  for (const system of SYSTEM_DEFS) {
    if (system.uniqueExtensions.includes(ext)) {
      return { systemId: system.id, via: 'extension' };
    }
  }

  // Shared disc formats: sniff the header from a decompressed prefix.
  try {
    if (ext === '.iso' || ext === '.bin') {
      const prefix = await readZipEntryPrefix(zipPath, entry, 8 * 1024 * 1024);
      const sniffed = sniffBufferDisc(prefix, ext === '.bin');
      if (sniffed) return { systemId: sniffed, via: 'header' };
    } else if (ext === '.cue') {
      const bin = companions[0]?.entry;
      if (bin) {
        const prefix = await readZipEntryPrefix(zipPath, bin, 8 * 1024 * 1024);
        const sniffed = sniffBufferDisc(prefix, true);
        if (sniffed) return { systemId: sniffed, via: 'header' };
      }
    }
  } catch {
    // fall through to the folder hint
  }

  const pseudoPath = path.join(path.dirname(zipPath), ...entry.name.split('/'));
  const hinted = folderHintSystem(pseudoPath);
  if (hinted) return { systemId: hinted, via: 'folder' };

  return { systemId: null, via: 'unknown' };
}

async function zipCandidateTitle(
  zipPath: string,
  entries: ZipEntryInfo[],
  entry: ZipEntryInfo
): Promise<string> {
  const fileName = zipEntryBaseName(entry.name);
  if (fileName.toLowerCase() === 'eboot.bin') {
    const sfo = entries.find(
      (e) => zipEntryBaseName(e.name).toLowerCase() === 'param.sfo'
    );
    if (sfo) {
      try {
        const title = parseSfoTitleBuffer(
          await readZipEntryData(zipPath, sfo, 1024 * 1024)
        );
        if (title) return title;
      } catch {
        // fall back to the folder name below
      }
    }
    const segments = entry.name.split('/');
    const gameSegment =
      segments.length >= 3 ? segments[segments.length - 3] : path.basename(zipPath);
    return cleanGameTitle(gameSegment) || fileName;
  }
  return cleanGameTitle(fileName) || fileName;
}

/**
 * Find playable ROMs inside a zip without extracting anything. Unsafe
 * (zip-slip), encrypted, unsupported-compression, and oversized entries
 * are never candidates. .cue/.m3u companions are attached to their game
 * instead of becoming entries of their own.
 */
async function peekZipRomCandidates(zipPath: string): Promise<ZipPeekResult> {
  let entries: ZipEntryInfo[];
  try {
    entries = listZipEntries(zipPath);
  } catch (error) {
    return {
      candidates: [],
      error: error instanceof ZipError ? error.message : 'Could not read this zip file.',
    };
  }

  const usable = entries.filter(
    (entry) =>
      !entry.isDirectory &&
      !entry.encrypted &&
      (entry.method === 0 || entry.method === 8) &&
      entry.uncompressedSize <= 2 * 1024 * 1024 * 1024 &&
      // Ratio rule in peek too (second-pass hunt): extraction and
      // theme packs enforce it, but identification inflates an
      // 8 MiB prefix per candidate during a plain scan.
      !zipEntryRatioExceeded(entry) &&
      isSafeZipEntryName(entry.name) &&
      !entry.name.startsWith('__MACOSX/') &&
      !zipEntryBaseName(entry.name).startsWith('.')
  );
  // Alias entries (many central-directory records pointing at one
  // local header) dedupe to a single sniff, and the sniffed
  // candidate count is capped: a crafted zip must not turn a
  // folder scan into thousands of inflate operations.
  // Dedupe by local-header offset alone: varying the declared
  // crc/size in alias records must not defeat it (re-attack).
  const seenOffsets = new Set<number>();
  const romEntries = usable
    .filter((entry) => ZIP_ROM_EXTENSIONS.has(path.extname(entry.name).toLowerCase()))
    .filter((entry) => {
      if (seenOffsets.has(entry.localHeaderOffset)) return false;
      seenOffsets.add(entry.localHeaderOffset);
      return true;
    })
    .slice(0, 512);
  const entryIndex = indexZipEntries(usable);

  const consumed = new Set<string>();
  const companionsByEntry = new Map<string, ZipCompanion[]>();

  const cueCompanions = async (cue: ZipEntryInfo): Promise<ZipCompanion[]> => {
    const companions: ZipCompanion[] = [];
    try {
      const text = (await readZipEntryData(zipPath, cue, 256 * 1024)).toString('utf-8');
      let examined = 0;
      for (const match of text.matchAll(/FILE\s+"([^"]+)"|FILE\s+(\S+)/gi)) {
        if (companions.length >= 64 || examined >= 256) break;
        examined += 1;
        const reference = match[1] ?? match[2];
        const found = findZipEntryByReference(entryIndex, cue.name, reference);
        if (found && found.name !== cue.name) {
          companions.push({ entry: found, relativePath: reference });
          consumed.add(found.name);
        }
      }
    } catch {
      // unreadable cue: it stays a candidate without companions
    }
    return companions;
  };

  for (const entry of romEntries) {
    if (path.extname(entry.name).toLowerCase() === '.cue') {
      companionsByEntry.set(entry.name, await cueCompanions(entry));
    }
  }
  for (const entry of romEntries) {
    if (path.extname(entry.name).toLowerCase() !== '.m3u') continue;
    const companions: ZipCompanion[] = [];
    try {
      const text = (await readZipEntryData(zipPath, entry, 256 * 1024)).toString('utf-8');
      let examined = 0;
      for (const line of text.split(/\r?\n/)) {
        if (companions.length >= 64 || examined >= 1024) break;
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        examined += 1;
        const found = findZipEntryByReference(entryIndex, entry.name, trimmed);
        if (!found || found.name === entry.name) continue;
        companions.push({ entry: found, relativePath: trimmed });
        consumed.add(found.name);
        for (const nested of companionsByEntry.get(found.name) ?? []) {
          companions.push(nested);
        }
      }
    } catch {
      // unreadable playlist: it stays a candidate without companions
    }
    companionsByEntry.set(entry.name, companions);
  }

  const candidates: ZipRomCandidate[] = [];
  for (const entry of romEntries) {
    if (consumed.has(entry.name)) continue;
    const ext = path.extname(entry.name).toLowerCase();
    const companions = companionsByEntry.get(entry.name) ?? [];
    const identification = await identifyZipCandidate(zipPath, entry, ext, companions);
    candidates.push({
      entry,
      entryName: entry.name,
      ext,
      title: await zipCandidateTitle(zipPath, usable, entry),
      systemId: identification.systemId,
      identifiedVia: identification.via,
      companions,
    });
  }
  candidates.sort((a, b) => a.entryName.localeCompare(b.entryName));
  return { candidates };
}

function defaultExtractedRomsDir(): string {
  return path.join(os.homedir(), '.cache', 'nassau', 'extracted-roms');
}

interface ZipExtractOutcome {
  ok: boolean;
  extractedPath?: string;
  entryName?: string;
  systemId?: string | null;
  systemName?: string;
  launchArgs?: string;
  message?: string;
}

/**
 * Unzip one ROM from a zip into the Nassau cache (silently) and report
 * where it landed plus the launch command for it.
 */
export async function extractZipRomByName(
  cacheRoot: string,
  zipPath: string,
  entryName: string | undefined,
  defaults: Record<string, string> = {},
  launchOptions: LaunchOptions = {}
): Promise<ZipExtractOutcome> {
  const peek = await peekZipRomCandidates(zipPath);
  if (peek.error) return { ok: false, message: peek.error };
  const candidate =
    (entryName
      ? peek.candidates.find((c) => c.entryName === entryName)
      : undefined) ?? peek.candidates[0];
  if (!candidate) {
    return {
      ok: false,
      message: `No playable ROM found inside "${path.basename(zipPath)}".`,
    };
  }
  const extracted = await extractZipRomToCache(
    cacheRoot,
    zipPath,
    candidate.entry,
    candidate.companions
  );
  if (!extracted.ok || !extracted.extractedPath) {
    return { ok: false, message: extracted.message ?? 'Could not unzip this file.' };
  }
  const resolution = resolveWithContext(extracted.extractedPath, {
    env: collectExecutableCandidates(),
    steamGames: scanSteamGames(),
    defaults,
    launchOptions,
    cacheRoot,
  });
  return {
    ok: true,
    extractedPath: extracted.extractedPath,
    entryName: candidate.entryName,
    systemId: resolution.systemId ?? candidate.systemId,
    systemName: resolution.systemName,
    launchArgs: resolution.launchArgs,
  };
}

/* --- Emulator selection for an identified system --- */

type ExecEnv = ReturnType<typeof collectExecutableCandidates>;

function installedOptionsForSystem(
  systemId: string,
  env: ExecEnv,
  launchOptions: LaunchOptions = {},
  ext?: string
): DetectedEmulator[] {
  const system = SYSTEM_BY_ID.get(systemId);
  if (!system) return [];
  const options: DetectedEmulator[] = [];
  for (const emulatorId of system.emulatorIds) {
    const entry = CATALOG_BY_ID.get(emulatorId);
    if (!entry) continue;
    const found = detectEmulatorInstall(entry, env);
    if (found) {
      options.push({
        ...found,
        launchCommand: buildLaunchCommand(found.id, found.command, systemId, ext, launchOptions),
      });
    }
  }
  return options;
}

function missingPromptsForSystem(
  systemId: string,
  installed: DetectedEmulator[]
): MissingEmulatorPrompt[] {
  const system = SYSTEM_BY_ID.get(systemId);
  if (!system) return [];
  const installedIds = new Set(installed.map((o) => o.id));
  const missing: MissingEmulatorPrompt[] = [];
  for (const emulatorId of system.emulatorIds) {
    if (installedIds.has(emulatorId)) continue;
    const entry = CATALOG_BY_ID.get(emulatorId);
    if (entry) {
      missing.push({
        id: entry.id,
        name: entry.name,
        website: entry.website,
        description: entry.description,
      });
    }
  }
  return missing;
}

function chooseEmulatorForSystem(
  systemId: string,
  env: ExecEnv,
  defaults: Record<string, string>,
  launchOptions: LaunchOptions = {},
  ext?: string
): { chosen: DetectedEmulator | null; options: DetectedEmulator[] } {
  const options = installedOptionsForSystem(systemId, env, launchOptions, ext);
  const preferredId = defaults[systemId];
  const chosen =
    (preferredId ? options.find((o) => o.id === preferredId) : undefined) ??
    options[0] ??
    null;
  return { chosen, options };
}

export function listEmulatorSystems(
  launchOptions: LaunchOptions = {}
): SystemEmulatorOptions[] {
  const env = collectExecutableCandidates();
  return SYSTEM_DEFS.map((system) => ({
    systemId: system.id,
    systemName: system.name,
    options: installedOptionsForSystem(system.id, env, launchOptions).map((o) => ({
      id: o.id,
      name: o.name,
      command: o.command,
      launchCommand: o.launchCommand ?? o.command,
      trust: o.trust,
      commandPath: o.commandPath,
    })),
  }));
}

const DISC_FALLBACK_PRIORITY = ['pcsx2', 'duckstation', 'ppsspp', 'dolphin', 'retroarch'];

interface ResolveContext {
  env: ExecEnv;
  steamGames: SteamGameInfo[];
  defaults: Record<string, string>;
  launchOptions: LaunchOptions;
  cacheRoot: string;
}

/** Installed emulators claiming a shared disc extension, best guesses first. */
function discFallbackDetected(ext: string, ctx: ResolveContext): DetectedEmulator[] {
  const claiming = EMULATOR_CATALOG.filter((em) => em.extensions.includes(ext));
  const detected: DetectedEmulator[] = [];
  const withTemplate = (found: DetectedEmulator): DetectedEmulator => ({
    ...found,
    launchCommand: buildLaunchCommand(found.id, found.command, null, ext, ctx.launchOptions),
  });
  for (const emulatorId of DISC_FALLBACK_PRIORITY) {
    const entry = claiming.find((em) => em.id === emulatorId);
    if (!entry) continue;
    const found = detectEmulatorInstall(entry, ctx.env);
    if (found) detected.push(withTemplate(found));
  }
  for (const entry of claiming) {
    if (DISC_FALLBACK_PRIORITY.includes(entry.id)) continue;
    const found = detectEmulatorInstall(entry, ctx.env);
    if (found) detected.push(withTemplate(found));
  }
  return detected;
}

function viaLabelFor(via: IdentifiedVia): string {
  return via === 'header'
    ? 'identified from disc header'
    : via === 'folder'
      ? 'identified from folder name'
      : 'identified by file type';
}

/** Resolve a picked .zip by the ROM inside it (unzipped silently on save). */
async function resolveZipFile(
  zipPath: string,
  ctx: ResolveContext
): Promise<FileResolutionResult> {
  const baseTitle = cleanGameTitle(zipPath) || path.basename(zipPath);
  const peek = await peekZipRomCandidates(zipPath);
  if (peek.error) {
    return {
      kind: 'unknown',
      sourceType: 'custom',
      suggestedTitle: baseTitle,
      targetPath: zipPath,
      detectedEmulators: [],
      missingEmulators: [],
      statusMessage: peek.error,
      warning: true,
    };
  }
  const candidate = peek.candidates[0];
  if (!candidate) {
    /* CPS-2 arcade sets: the zip IS the game (MAME reads sets
       directly, nothing extracts). Known set names resolve to
       MAME with the `mame <set>` template. */
    const setName = cps2SetName(zipPath);
    if (setName) {
      const { chosen, options } = chooseEmulatorForSystem(
        'cps2',
        ctx.env,
        ctx.defaults,
        ctx.launchOptions,
        '.zip'
      );
      if (chosen) {
        return {
          kind: 'emulator',
          sourceType: 'emulator',
          suggestedTitle: baseTitle,
          suggestedSubtitle: `Capcom CPS-2 • ${chosen.name}`,
          targetPath: zipPath,
          launchArgs: chosen.launchCommand ?? chosen.command,
          detectedEmulators: options,
          missingEmulators: [],
          statusMessage: `Capcom CPS-2 set "${setName}" identified by set name — auto-configured to run with ${chosen.name}.`,
          systemId: 'cps2',
          systemName: 'Capcom CPS-2',
          identifiedVia: 'header',
        };
      }
      return {
        kind: 'emulator',
        sourceType: 'emulator',
        suggestedTitle: baseTitle,
        suggestedSubtitle: 'Capcom CPS-2 • ZIP',
        targetPath: zipPath,
        detectedEmulators: [],
        missingEmulators: missingPromptsForSystem('cps2', options),
        statusMessage: `Capcom CPS-2 set "${setName}" identified by set name, but no CPS-2 emulator is installed. You can download one below.`,
        systemId: 'cps2',
        systemName: 'Capcom CPS-2',
        identifiedVia: 'header',
      };
    }
    return {
      kind: 'unknown',
      sourceType: 'custom',
      suggestedTitle: baseTitle,
      targetPath: zipPath,
      detectedEmulators: [],
      missingEmulators: [],
      statusMessage:
        "No playable ROM found inside this zip. Nassau looks for game files (like .sfc, .gba, or .iso) inside zips — this one doesn't contain any it recognizes.",
      warning: true,
    };
  }

  const zipRom = {
    entryName: candidate.entryName,
  };

  if (candidate.systemId) {
    const system = SYSTEM_BY_ID.get(candidate.systemId);
    const systemName = system?.name ?? candidate.systemId;
    const { chosen, options } = chooseEmulatorForSystem(
      candidate.systemId,
      ctx.env,
      ctx.defaults,
      ctx.launchOptions,
      candidate.ext
    );
    const viaLabel = viaLabelFor(candidate.identifiedVia);
    if (chosen) {
      return {
        kind: 'emulator',
        sourceType: 'emulator',
        suggestedTitle: candidate.title,
        suggestedSubtitle: `${systemName} • ${chosen.name}`,
        targetPath: zipPath,
        launchArgs: chosen.launchCommand ?? chosen.command,
        detectedEmulators: options,
        missingEmulators: [],
        statusMessage: `${systemName} game ${viaLabel} — auto-configured to run with ${chosen.name}.`,
        systemId: candidate.systemId,
        systemName,
        identifiedVia: candidate.identifiedVia,
        zipRom,
      };
    }
    return {
      kind: 'emulator',
      sourceType: 'emulator',
      suggestedTitle: candidate.title,
      suggestedSubtitle: `${systemName} • ${candidate.ext.slice(1).toUpperCase()}`,
      targetPath: zipPath,
      detectedEmulators: [],
      missingEmulators: missingPromptsForSystem(candidate.systemId, options),
      statusMessage: `${systemName} game ${viaLabel}, but no ${systemName} emulator is installed. You can download one below.`,
      systemId: candidate.systemId,
      systemName,
      identifiedVia: candidate.identifiedVia,
      zipRom,
    };
  }

  const detected = discFallbackDetected(candidate.ext, ctx);
  const onlyOption = detected.length === 1 ? detected[0] : null;
  const claiming = EMULATOR_CATALOG.filter((em) => em.extensions.includes(candidate.ext));
  return {
    kind: 'emulator',
    sourceType: 'emulator',
    suggestedTitle: candidate.title,
    suggestedSubtitle: `Disc image • ${candidate.ext.slice(1).toUpperCase()}`,
    targetPath: zipPath,
    launchArgs: onlyOption ? onlyOption.launchCommand ?? onlyOption.command : undefined,
    detectedEmulators: detected,
    missingEmulators:
      detected.length === 0
        ? claiming.map((em) => ({
            id: em.id,
            name: em.name,
            website: em.website,
            description: em.description,
          }))
        : [],
    statusMessage: onlyOption
      ? `Couldn't identify the system for this disc image — connected to ${onlyOption.name}, the only matching emulator installed.`
      : detected.length > 1
        ? "Couldn't identify the system for this disc image — pick an emulator below."
        : `No installed emulator found for ${candidate.ext} files. You can download one below.`,
    identifiedVia: 'unknown',
    zipRom,
  };
}

function resolveWithContext(filePath: string, ctx: ResolveContext): FileResolutionResult {
  const ext = path.extname(filePath).toLowerCase();
  const baseTitle = cleanGameTitle(filePath) || path.basename(filePath);

  const steamGame = matchSteamGameForPath(filePath, ctx.steamGames);
  if (steamGame) {
    return {
      kind: 'steam',
      sourceType: 'steam',
      suggestedTitle: steamGame.name,
      suggestedSubtitle: `Steam • AppID ${steamGame.appId}`,
      targetPath: `steam://rungameid/${steamGame.appId}`,
      coverImage: steamGame.coverImage,
      detectedEmulators: [],
      missingEmulators: [],
      statusMessage: `Detected Steam game "${steamGame.name}" — auto-linked to steam://rungameid/${steamGame.appId} (Steam handles Proton & launch automatically).`,
    };
  }

  if (ext === '.exe') {
    return {
      kind: 'exe',
      sourceType: 'exe',
      suggestedTitle: baseTitle,
      suggestedSubtitle: 'Windows .EXE • Wine',
      targetPath: filePath,
      detectedEmulators: [],
      missingEmulators: [],
      statusMessage: 'Windows .EXE detected — Nassau will launch it with Wine.',
    };
  }

  if (ext === '.pkg') {
    return {
      kind: 'emulator',
      sourceType: 'emulator',
      suggestedTitle: baseTitle,
      suggestedSubtitle: 'PlayStation 3 • Install package',
      targetPath: filePath,
      detectedEmulators: [],
      missingEmulators: [],
      statusMessage:
        "This is a PS3 install package (.pkg) — RPCS3 installs these; they don't boot directly. Install it in RPCS3 (File → Install Packages), then use Scan Folder on the installed games folder to add the playable game.",
      systemId: 'ps3',
      systemName: 'PlayStation 3',
      identifiedVia: 'extension',
      installOnly: true,
    };
  }

  const identification = identifySystem(filePath);
  if (identification.systemId) {
    const system = SYSTEM_BY_ID.get(identification.systemId);
    const { chosen, options } = chooseEmulatorForSystem(
      identification.systemId,
      ctx.env,
      ctx.defaults,
      ctx.launchOptions,
      ext
    );
    const title =
      identification.systemId === 'ps3' && path.basename(filePath).toLowerCase() === 'eboot.bin'
        ? ps3TitleForEboot(filePath) ?? baseTitle
        : baseTitle;
    const systemName = system?.name ?? identification.systemId;
    const viaLabel =
      identification.via === 'header'
        ? 'identified from disc header'
        : identification.via === 'folder'
          ? 'identified from folder name'
          : 'identified by file type';
    if (chosen) {
      return {
        kind: 'emulator',
        sourceType: 'emulator',
        suggestedTitle: title,
        suggestedSubtitle: `${systemName} • ${chosen.name}`,
        targetPath: filePath,
        launchArgs: chosen.launchCommand ?? chosen.command,
        detectedEmulators: options,
        missingEmulators: [],
        statusMessage: `${systemName} game ${viaLabel} — auto-configured to run with ${chosen.name}.`,
        systemId: identification.systemId,
        systemName,
        identifiedVia: identification.via,
      };
    }
    return {
      kind: 'emulator',
      sourceType: 'emulator',
      suggestedTitle: title,
      suggestedSubtitle: `${systemName} • ${ext.slice(1).toUpperCase()}`,
      targetPath: filePath,
      detectedEmulators: [],
      missingEmulators: missingPromptsForSystem(identification.systemId, options),
      statusMessage: `${systemName} game ${viaLabel}, but no ${systemName} emulator is installed. You can download one below.`,
      systemId: identification.systemId,
      systemName,
      identifiedVia: identification.via,
    };
  }

  if (DISC_EXTENSIONS.includes(ext) || ext === '.m3u') {
    const claiming = EMULATOR_CATALOG.filter((em) => em.extensions.includes(ext));
    const detected = discFallbackDetected(ext, ctx);
    const onlyOption = detected.length === 1 ? detected[0] : null;
    return {
      kind: 'emulator',
      sourceType: 'emulator',
      suggestedTitle: baseTitle,
      suggestedSubtitle: `Disc image • ${ext.slice(1).toUpperCase()}`,
      targetPath: filePath,
      launchArgs: onlyOption ? onlyOption.launchCommand ?? onlyOption.command : undefined,
      detectedEmulators: detected,
      missingEmulators:
        detected.length === 0
          ? claiming.map((em) => ({
              id: em.id,
              name: em.name,
              website: em.website,
              description: em.description,
            }))
          : [],
      statusMessage: onlyOption
        ? `Couldn't identify the system for this disc image — connected to ${onlyOption.name}, the only matching emulator installed.`
        : detected.length > 1
          ? "Couldn't identify the system for this disc image — pick an emulator below."
          : `No installed emulator found for ${ext} files. You can download one below.`,
      identifiedVia: 'unknown',
    };
  }

  if (['.mp4', '.mkv', '.avi', '.mov', '.webm'].includes(ext)) {
    return {
      kind: 'movie',
      sourceType: 'movie',
      suggestedTitle: baseTitle,
      suggestedSubtitle: 'Local Video',
      targetPath: filePath,
      detectedEmulators: [],
      missingEmulators: [],
    };
  }

  if (['.mp3', '.wav', '.flac', '.ogg', '.m4a'].includes(ext)) {
    return {
      kind: 'music',
      sourceType: 'music',
      suggestedTitle: baseTitle,
      suggestedSubtitle: 'Local Audio',
      targetPath: filePath,
      detectedEmulators: [],
      missingEmulators: [],
    };
  }

  return {
    kind: 'native',
    sourceType: 'native',
    suggestedTitle: baseTitle,
    suggestedSubtitle: 'Linux App / File',
    targetPath: filePath,
    detectedEmulators: [],
    missingEmulators: [],
  };
}

export async function resolvePickedFile(
  filePath: string,
  defaults: Record<string, string> = {},
  launchOptions: LaunchOptions = {},
  cacheRoot: string = defaultExtractedRomsDir()
): Promise<FileResolutionResult> {
  const ctx: ResolveContext = {
    env: collectExecutableCandidates(),
    steamGames: scanSteamGames(),
    defaults,
    launchOptions,
    cacheRoot,
  };
  if (path.extname(filePath).toLowerCase() === '.zip') {
    return resolveZipFile(filePath, ctx);
  }
  return resolveWithContext(filePath, ctx);
}

/* --- Folder scan --- */

const SCAN_DEPTH_CAP = 12;
const SCAN_FILE_CAP = 5000;
/** Directory-count cap: a tree of empty dirs must not hang the scan (L-1). */
export const SCAN_DIR_CAP = 10000;
/** Wall-clock budget for candidate collection (L-1). */
export const SCAN_TIME_BUDGET_MS = 30000;

export interface ScanCandidateLimits {
  dirCap?: number;
  timeBudgetMs?: number;
  /** Clock override for tests. */
  now?: () => number;
}

export function collectScanCandidates(
  rootPath: string,
  limits: ScanCandidateLimits = {}
): {
  files: string[];
  ps3Games: Ps3GameFolder[];
  /** True when a cap/budget stopped collection before the tree ended. */
  truncated: boolean;
} {
  const dirCap = limits.dirCap ?? SCAN_DIR_CAP;
  const deadline = (limits.now ?? Date.now)() + (limits.timeBudgetMs ?? SCAN_TIME_BUDGET_MS);
  const now = limits.now ?? Date.now;
  const candidates: string[] = [];
  const ps3Games: Ps3GameFolder[] = [];
  const visitedDirs = new Set<string>();
  const stack: { dir: string; depth: number }[] = [{ dir: rootPath, depth: 0 }];
  let truncated = false;

  while (stack.length > 0 && candidates.length < SCAN_FILE_CAP) {
    if (visitedDirs.size >= dirCap || now() >= deadline) {
      truncated = true;
      break;
    }
    const { dir, depth } = stack.pop() as { dir: string; depth: number };
    let real: string;
    try {
      real = fs.realpathSync(dir);
    } catch {
      continue;
    }
    if (visitedDirs.has(real)) continue;
    visitedDirs.add(real);

    // An extracted PS3 game is one library entry — don't descend into it.
    const ps3Game = findPs3GameFolder(dir);
    if (ps3Game) {
      ps3Games.push(ps3Game);
      continue;
    }

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (candidates.length >= SCAN_FILE_CAP) break;
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < SCAN_DEPTH_CAP) stack.push({ dir: full, depth: depth + 1 });
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        try {
          if (fs.statSync(full).isFile()) candidates.push(full);
        } catch {
          // skip broken links
        }
      }
    }
  }
  if (candidates.length >= SCAN_FILE_CAP && stack.length > 0) truncated = true;
  return {
    files: candidates.sort((a, b) => a.localeCompare(b)),
    ps3Games: ps3Games.sort((a, b) => a.gameDir.localeCompare(b.gameDir)),
    truncated,
  };
}

export async function scanFolder(
  rootPath: string,
  defaults: Record<string, string> = {},
  launchOptions: LaunchOptions = {},
  cacheRoot: string = defaultExtractedRomsDir()
): Promise<ScanFolderResult> {
  const ctx: ResolveContext = {
    env: collectExecutableCandidates(),
    steamGames: scanSteamGames(),
    defaults,
    launchOptions,
    cacheRoot,
  };
  const {
    files: candidates,
    ps3Games,
    truncated: collectTruncated,
  } = collectScanCandidates(rootPath);
  let scanTruncated = collectTruncated;
  // Whole-scan deadline (re-attack): the collect budget alone
  // left the per-file peek loop unbounded across a folder.
  const scanDeadline = Date.now() + 90_000;

  const consumed = new Set<string>();
  for (const file of candidates) {
    const ext = path.extname(file).toLowerCase();
    if (ext === '.cue') {
      const bin = parseCueReferencedFile(file, rootPath);
      if (bin) consumed.add(path.resolve(bin));
    } else if (ext === '.m3u') {
      for (const ref of parseM3uReferences(file, rootPath)) {
        consumed.add(path.resolve(ref));
        if (path.extname(ref).toLowerCase() === '.cue') {
          const bin = parseCueReferencedFile(ref, rootPath);
          if (bin) consumed.add(path.resolve(bin));
        }
      }
    }
  }

  const entries: ScanEntry[] = [];
  let skippedCount = 0;
  let pkgSkippedCount = 0;
  let zipSkippedCount = 0;

  for (const game of ps3Games) {
    const { chosen, options } = chooseEmulatorForSystem(
      'ps3',
      ctx.env,
      ctx.defaults,
      ctx.launchOptions,
      '.bin'
    );
    const relativeDir = path
      .relative(rootPath, path.dirname(game.gameDir))
      .split(path.sep)
      .join('/');
    entries.push({
      id: game.gameDir,
      path: game.gameDir,
      targetPath: game.ebootPath,
      relativeDir: relativeDir === '.' ? '' : relativeDir,
      title: ps3GameTitle(game),
      subtitle: `PlayStation 3 • ${chosen?.name ?? 'RPCS3'}`,
      kind: 'emulator',
      systemId: 'ps3',
      systemName: 'PlayStation 3',
      identifiedVia: 'header',
      emulatorOptions: options.map((o) => ({
        id: o.id,
        name: o.name,
        command: o.command,
        launchCommand: o.launchCommand ?? o.command,
        trust: o.trust,
        commandPath: o.commandPath,
      })),
      suggestedEmulatorId: chosen?.id ?? null,
      ext: '',
    });
  }

  for (const file of candidates) {
    if (Date.now() > scanDeadline) {
      scanTruncated = true;
      break;
    }
    // One hostile or unreadable file must not abort the whole scan (M5).
    try {
    if (consumed.has(path.resolve(file))) continue;
    const fileExt = path.extname(file).toLowerCase();
    if (fileExt === '.pkg') {
      pkgSkippedCount++;
      continue;
    }
    if (fileExt === '.zip') {
      const peek = await peekZipRomCandidates(file);
      if (peek.error) {
        skippedCount++;
        continue;
      }
      if (peek.candidates.length === 0) {
        zipSkippedCount++;
        continue;
      }
      const relativeDir = path.relative(rootPath, path.dirname(file)).split(path.sep).join('/');
      for (const candidate of peek.candidates) {
        let emulatorOptions: EmulatorOption[];
        let suggestedEmulatorId: string | null;
        let subtitle: string;
        if (candidate.systemId) {
          const { chosen, options } = chooseEmulatorForSystem(
            candidate.systemId,
            ctx.env,
            ctx.defaults,
            ctx.launchOptions,
            candidate.ext
          );
          emulatorOptions = options.map((o) => ({
            id: o.id,
            name: o.name,
            command: o.command,
            launchCommand: o.launchCommand ?? o.command,
            trust: o.trust,
            commandPath: o.commandPath,
          }));
          suggestedEmulatorId = chosen?.id ?? null;
          const systemName =
            SYSTEM_BY_ID.get(candidate.systemId)?.name ?? candidate.systemId;
          subtitle = `${systemName} • ${chosen?.name ?? candidate.ext.slice(1).toUpperCase()}`;
        } else {
          const detected = discFallbackDetected(candidate.ext, ctx);
          emulatorOptions = detected.map((o) => ({
            id: o.id,
            name: o.name,
            command: o.command,
            launchCommand: o.launchCommand ?? o.command,
            trust: o.trust,
            commandPath: o.commandPath,
          }));
          suggestedEmulatorId = detected.length === 1 ? detected[0].id : null;
          subtitle = `Disc image • ${candidate.ext.slice(1).toUpperCase()}`;
        }
        entries.push({
          id: `${file}!${candidate.entryName}`,
          path: file,
          targetPath: predictedExtractedPath(cacheRoot, file, candidate.entry),
          zipEntryName: candidate.entryName,
          relativeDir,
          title: candidate.title,
          subtitle,
          kind: 'emulator',
          systemId: candidate.systemId,
          systemName: candidate.systemId
            ? SYSTEM_BY_ID.get(candidate.systemId)?.name
            : undefined,
          identifiedVia: candidate.identifiedVia,
          emulatorOptions,
          suggestedEmulatorId,
          ext: candidate.ext,
        });
      }
      continue;
    }
    const resolution = resolveWithContext(file, ctx);
    if (
      resolution.kind !== 'emulator' &&
      resolution.kind !== 'exe' &&
      resolution.kind !== 'movie' &&
      resolution.kind !== 'music' &&
      resolution.kind !== 'steam'
    ) {
      skippedCount++;
      continue;
    }
    const emulatorOptions = resolution.detectedEmulators.map((o) => ({
      id: o.id,
      name: o.name,
      command: o.command,
      launchCommand: o.launchCommand ?? o.command,
      trust: o.trust,
      commandPath: o.commandPath,
    }));
    const suggested =
      emulatorOptions.find((o) => o.launchCommand === resolution.launchArgs) ?? null;
    entries.push({
      id: file,
      path: file,
      targetPath: resolution.targetPath,
      relativeDir: path.relative(rootPath, path.dirname(file)).split(path.sep).join('/'),
      title: resolution.suggestedTitle,
      subtitle: resolution.suggestedSubtitle,
      kind: resolution.kind,
      systemId: resolution.systemId ?? null,
      systemName: resolution.systemName,
      identifiedVia: resolution.identifiedVia ?? 'unknown',
      emulatorOptions,
      suggestedEmulatorId: suggested?.id ?? null,
      ext: path.extname(file).toLowerCase(),
      coverImage: resolution.coverImage,
    });
    } catch {
      skippedCount++;
    }
  }

  return {
    rootPath,
    entries,
    skippedCount,
    pkgSkippedCount,
    zipSkippedCount,
    scanTruncated,
    systems: SYSTEM_DEFS.map((system) => ({
      systemId: system.id,
      systemName: system.name,
      options: installedOptionsForSystem(system.id, ctx.env, ctx.launchOptions).map((o) => ({
        id: o.id,
        name: o.name,
        command: o.command,
        launchCommand: o.launchCommand ?? o.command,
        trust: o.trust,
        commandPath: o.commandPath,
      })),
    })),
  };
}

/* --- Re-check existing library connections --- */

/** Every command Nassau itself could have stored for a detected emulator. */
function knownCommandsForEmulator(
  found: DetectedEmulator
): Set<string> {
  const known = new Set<string>([found.command]);
  const extVariants = ['.gb', '.gbc', '.gba', undefined];
  for (const system of SYSTEM_DEFS) {
    if (!system.emulatorIds.includes(found.id)) continue;
    for (const fullscreen of [false, true]) {
      for (const ext of extVariants) {
        known.add(
          buildLaunchCommand(found.id, found.command, system.id, ext, { fullscreen })
        );
      }
    }
  }
  for (const fullscreen of [false, true]) {
    known.add(buildLaunchCommand(found.id, found.command, null, undefined, { fullscreen }));
  }
  return known;
}

export function recheckEmulatorItems(
  items: { id: string; targetPath?: string; launchArgs?: string }[],
  defaults: Record<string, string> = {},
  launchOptions: LaunchOptions = {}
): RecheckProposal[] {
  const env = collectExecutableCandidates();
  const knownByEmulator = new Map<string, Set<string>>();
  const allKnownCommands = new Set<string>();
  for (const entry of EMULATOR_CATALOG) {
    const found = detectEmulatorInstall(entry, env);
    if (!found) continue;
    const known = knownCommandsForEmulator(found);
    knownByEmulator.set(found.id, known);
    for (const command of known) allKnownCommands.add(command);
  }

  const proposals: RecheckProposal[] = [];
  for (const item of items) {
    const target = item.targetPath?.trim();
    if (!target || target.startsWith('steam://') || !fs.existsSync(target)) continue;
    // PS3 .pkg entries are install-only; there is no boot command to propose.
    if (path.extname(target).toLowerCase() === '.pkg') continue;
    // Zipped ROMs are unzipped and connected at launch time instead.
    if (path.extname(target).toLowerCase() === '.zip') continue;
    const identification = identifySystem(target);
    if (!identification.systemId) continue;
    const { chosen } = chooseEmulatorForSystem(
      identification.systemId,
      env,
      defaults,
      launchOptions,
      path.extname(target).toLowerCase()
    );
    if (!chosen) continue;
    const proposed = chosen.launchCommand ?? chosen.command;
    const current = (item.launchArgs ?? '').trim();
    if (current === proposed) continue;
    const isManual = current.length > 0 && !allKnownCommands.has(current);
    if (isManual) continue;
    proposals.push({
      itemId: item.id,
      systemId: identification.systemId,
      systemName: SYSTEM_BY_ID.get(identification.systemId)?.name ?? identification.systemId,
      identifiedVia: identification.via,
      currentCommand: current,
      proposedCommand: proposed,
      templateOnly: current.length > 0 && (knownByEmulator.get(chosen.id)?.has(current) ?? false),
      proposedTrust: chosen.trust,
      proposedCommandPath: chosen.commandPath,
    });
  }
  return proposals;
}

/* --- Main-authoritative launch resolution (H3) --- */

interface ResolvedEmulatorLaunch {
  /** Full launch command (emulator + template flags), without the target. */
  command: string;
  emulatorName: string;
  trust: 'system' | 'user';
  commandPath: string;
  systemId: string;
}

/**
 * Resolve the emulator launch command for a target file entirely from
 * main-side detection + the user's saved defaults. Returns null when
 * the system can't be identified or no emulator is installed.
 */
export function resolveEmulatorLaunch(
  targetPath: string,
  defaults: Record<string, string> = {},
  launchOptions: LaunchOptions = {}
): ResolvedEmulatorLaunch | null {
  const identification = identifySystem(targetPath);
  if (!identification.systemId) return null;
  const env = collectExecutableCandidates();
  const { chosen } = chooseEmulatorForSystem(
    identification.systemId,
    env,
    defaults,
    launchOptions,
    path.extname(targetPath).toLowerCase()
  );
  if (!chosen) return null;
  return {
    command: chosen.launchCommand ?? chosen.command,
    emulatorName: chosen.name,
    trust: chosen.trust,
    commandPath: chosen.commandPath,
    systemId: identification.systemId,
  };
}

/**
 * Classify a stored launch command against currently detected
 * emulators. Returns the matching install's trust when the command is
 * exactly one Nassau itself would have stored (base command or any
 * launch-template variant); null for custom/unknown commands, which
 * require explicit user confirmation before they run.
 */
/**
 * Rebuild a stored launch command with the current fullscreen
 * choice when the stored command is exactly one Nassau itself
 * would have generated for a detected emulator. Stored commands
 * freeze the template flags from scan time, so without this a
 * TV-mode launch would reuse a desktop-era command and never
 * ask the emulator for fullscreen. Custom commands (anything
 * Nassau didn't generate) return null and run verbatim.
 */
export function rebuildStoredLaunchCommand(
  command: string,
  targetPath: string,
  fullscreen: boolean
): string | null {
  const trimmed = command.trim();
  if (!trimmed) return null;
  const env = collectExecutableCandidates();
  for (const entry of EMULATOR_CATALOG) {
    const found = detectEmulatorInstall(entry, env);
    if (!found) continue;
    if (!knownCommandsForEmulator(found).has(trimmed)) continue;
    const identification = identifySystem(targetPath);
    return buildLaunchCommand(
      found.id,
      found.command,
      identification.systemId,
      path.extname(targetPath).toLowerCase(),
      { fullscreen }
    );
  }
  return null;
}

export function classifyStoredCommand(
  command: string
): { trust: 'system' | 'user'; commandPath: string; emulatorName: string } | null {
  const trimmed = command.trim();
  if (!trimmed) return null;
  const env = collectExecutableCandidates();
  for (const entry of EMULATOR_CATALOG) {
    const found = detectEmulatorInstall(entry, env);
    if (!found) continue;
    if (knownCommandsForEmulator(found).has(trimmed)) {
      return {
        trust: found.trust,
        commandPath: found.commandPath,
        emulatorName: found.name,
      };
    }
  }
  return null;
}

/** Steam app id for a stored target (steam:// URL or install path), validated. */
export function steamAppIdForTarget(targetPath: string): string | null {
  const urlMatch = /^steam:\/\/rungameid\/(\d{1,12})$/.exec(targetPath.trim());
  if (urlMatch) return urlMatch[1];
  const game = matchSteamGameForPath(targetPath);
  return game && /^\d{1,12}$/.test(game.appId) ? game.appId : null;
}

/** Resolve a bare program name against system PATH dirs only (never home dirs). */
export function resolveSystemProgram(name: string): string | null {
  if (name.includes('/')) return null;
  const home = os.homedir();
  const dirs = (process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin')
    .split(':')
    .filter((d) => d && path.isAbsolute(d) && !isUnderHome(d, home));
  for (const dir of dirs) {
    const candidate = path.join(dir, name);
    try {
      const stat = fs.statSync(candidate);
      if (stat.isFile() && (stat.mode & 0o111) !== 0) return candidate;
    } catch {
      // keep looking
    }
  }
  return null;
}
