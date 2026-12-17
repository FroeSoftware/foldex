import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';

export interface SteamGameInfo {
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

export interface EmulatorCatalogEntry {
  id: string;
  name: string;
  extensions: string[];
  website: string;
  description: string;
  binaryPatterns: string[];
  flatpakIds: string[];
}

export interface DetectedEmulator {
  id: string;
  name: string;
  command: string;
  source: 'path' | 'snap' | 'flatpak' | 'appimage' | 'desktop';
  website: string;
}

export interface MissingEmulatorPrompt {
  id: string;
  name: string;
  website: string;
  description: string;
}

export interface FileResolutionResult {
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
}

export const EMULATOR_CATALOG: EmulatorCatalogEntry[] = [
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
    extensions: ['.3ds', '.3dsx', '.cia', '.cxi', '.cci', '.app'],
    website: 'https://github.com/AzaharPlus/AzaharPlus/releases',
    description: 'Nintendo 3DS emulator fork',
    binaryPatterns: ['azaharplus', 'azahar-plus', 'azahar_plus'],
    flatpakIds: [],
  },
  {
    id: 'azahar',
    name: 'Azahar / Citra',
    extensions: ['.3ds', '.3dsx', '.cia', '.cxi', '.cci', '.app'],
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

function cleanGameTitle(filePath: string): string {
  const base = path.basename(filePath, path.extname(filePath));
  return base
    .replace(/\s*[\[(][^\]\)]*[\])]/g, '')
    .replace(/[._]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function quoteIfNeeded(arg: string): string {
  return /\s/.test(arg) ? `"${arg}"` : arg;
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
      const content = fs.readFileSync(vdfPath, 'utf-8');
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
        const raw = fs.readFileSync(fullAcf, 'utf-8');
        const kv = parseVdfStringPairs(raw);
        const appId = kv['appid'];
        const name = kv['name'];
        const installDir = kv['installdir'];
        if (!appId || !name || !installDir) continue;

        // Skip Proton / Steamworks Redistributables / Steam Linux Runtime tools
        if (
          /^(Proton\b|Steam Linux Runtime|Steamworks Common Redistributables)/i.test(name)
        ) {
          continue;
        }

        if (!gamesById.has(appId)) {
          gamesById.set(appId, {
            appId,
            name,
            installDir,
            installFullPath: path.join(steamappsDir, 'common', installDir),
            libraryPath: libPath,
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

function matchSteamGameForPath(filePath: string): SteamGameInfo | null {
  const normalized = path.resolve(filePath);
  const games = scanSteamGames();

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

function collectExecutableCandidates(): {
  pathEntries: Map<string, string>;
  snapBins: Map<string, string>;
  flatpakApps: Set<string>;
  appImages: { name: string; fullPath: string }[];
  desktopEntries: { name: string; exec: string }[];
} {
  const home = os.homedir();
  const pathEntries = new Map<string, string>();
  const snapBins = new Map<string, string>();
  const flatpakApps = new Set<string>();
  const appImages: { name: string; fullPath: string }[] = [];
  const desktopEntries: { name: string; exec: string }[] = [];

  // 1. PATH binaries
  const pathDirs = (process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin')
    .split(':')
    .filter(Boolean);
  pathDirs.push(path.join(home, '.local', 'bin'));

  for (const dir of pathDirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      for (const entry of fs.readdirSync(dir)) {
        const lower = entry.toLowerCase();
        if (!pathEntries.has(lower)) {
          pathEntries.set(lower, path.join(dir, entry));
        }
      }
    } catch {
      // skip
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

  // 4. AppImages in common user folders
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
        if (entry.toLowerCase().endsWith('.appimage') && fs.statSync(full).isFile()) {
          appImages.push({ name: entry.toLowerCase(), fullPath: full });
        }
      }
    } catch {
      // skip
    }
  }

  // 5. Desktop files (for custom AppImage / local emulator installs)
  const desktopDirs = [
    path.join(home, '.local', 'share', 'applications'),
    '/usr/share/applications',
    '/var/lib/snapd/desktop/applications',
  ];
  for (const dir of desktopDirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      for (const entry of fs.readdirSync(dir)) {
        if (!entry.endsWith('.desktop')) continue;
        const content = fs.readFileSync(path.join(dir, entry), 'utf-8');
        const nameMatch = /^Name=(.+)$/m.exec(content);
        const execMatch = /^Exec=(.+)$/m.exec(content);
        if (nameMatch && execMatch) {
          const cleanedExec = execMatch[1]
            .replace(/\s+%[fFuUdDnNickvm]/g, '')
            .trim();
          desktopEntries.push({
            name: nameMatch[1].toLowerCase(),
            exec: cleanedExec,
          });
        }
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
  // 1. Check Snap bins (supports both exact binaryPatterns and <pattern>-kyu or <pattern>.* prefixes)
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
      };
    }
  }

  // 2. Check AppImages
  for (const ai of env.appImages) {
    if (entry.binaryPatterns.some((pat) => matchesPattern(ai.name, pat))) {
      return {
        id: entry.id,
        name: `${entry.name} (AppImage)`,
        command: quoteIfNeeded(ai.fullPath),
        source: 'appimage',
        website: entry.website,
      };
    }
  }

  // 3. Check Flatpak
  for (const flatId of entry.flatpakIds) {
    if (env.flatpakApps.has(flatId)) {
      return {
        id: entry.id,
        name: `${entry.name} (Flatpak)`,
        command: `flatpak run ${flatId}`,
        source: 'flatpak',
        website: entry.website,
      };
    }
  }

  // 4. Check PATH binaries
  for (const pat of entry.binaryPatterns) {
    const found = env.pathEntries.get(pat);
    if (found) {
      return {
        id: entry.id,
        name: entry.name,
        command: quoteIfNeeded(found),
        source: 'path',
        website: entry.website,
      };
    }
  }

  // 5. Check Desktop entries
  for (const d of env.desktopEntries) {
    if (
      entry.binaryPatterns.some(
        (pat) => matchesPattern(d.name, pat) || matchesPattern(d.exec, pat)
      )
    ) {
      return {
        id: entry.id,
        name: entry.name,
        command: d.exec,
        source: 'desktop',
        website: entry.website,
      };
    }
  }

  return null;
}

export function resolvePickedFile(filePath: string): FileResolutionResult {
  const ext = path.extname(filePath).toLowerCase();
  const baseTitle = cleanGameTitle(filePath) || path.basename(filePath);

  // 1. Check if inside a Steam directory
  const steamGame = matchSteamGameForPath(filePath);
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

  // 2. Check if it's a Windows .EXE outside Steam
  if (ext === '.exe') {
    return {
      kind: 'exe',
      sourceType: 'exe',
      suggestedTitle: baseTitle,
      suggestedSubtitle: 'Windows .EXE • Wine',
      targetPath: filePath,
      detectedEmulators: [],
      missingEmulators: [],
      statusMessage: 'Windows .EXE detected — Foldex will launch it with Wine.',
    };
  }

  // 3. Check if it matches any emulator ROM extension
  const matchingCatalog = EMULATOR_CATALOG.filter((em) => em.extensions.includes(ext));
  if (matchingCatalog.length > 0) {
    const env = collectExecutableCandidates();
    const detected: DetectedEmulator[] = [];
    const missing: MissingEmulatorPrompt[] = [];

    for (const em of matchingCatalog) {
      const found = detectEmulatorInstall(em, env);
      if (found) {
        detected.push(found);
      } else {
        missing.push({
          id: em.id,
          name: em.name,
          website: em.website,
          description: em.description,
        });
      }
    }

    if (detected.length > 0) {
      return {
        kind: 'emulator',
        sourceType: 'emulator',
        suggestedTitle: baseTitle,
        suggestedSubtitle: `${detected[0].name} • ${ext.slice(1).toUpperCase()}`,
        targetPath: filePath,
        launchArgs: detected[0].command,
        detectedEmulators: detected,
        missingEmulators: [],
        statusMessage: `Auto-configured to run with ${detected[0].name}.`,
      };
    }

    return {
      kind: 'emulator',
      sourceType: 'emulator',
      suggestedTitle: baseTitle,
      suggestedSubtitle: `${matchingCatalog[0].name} • ${ext.slice(1).toUpperCase()}`,
      targetPath: filePath,
      detectedEmulators: [],
      missingEmulators: missing,
      statusMessage: `No installed emulator found for ${ext} files. You can download one below.`,
    };
  }

  // 4. Video / Audio / Native fallback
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
