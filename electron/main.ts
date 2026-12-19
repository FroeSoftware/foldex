import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, shell } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import {
  detectProtonVersions,
  extractZipRomByName,
  listEmulatorSystems,
  recheckEmulatorItems,
  resolvePickedFile,
  scanFolder,
  scanSteamGames,
} from './resolvers';
import { fetchCoverArt } from './coverFetcher';

// AppImage mounts cannot use the setuid sandbox helper, and Ubuntu 24.04+
// restricts the unprivileged user namespaces Electron's sandbox needs, so
// AppImage launches fail silently on double-click. The .deb install keeps
// the sandbox; only the portable AppImage runs without it.
if (process.env.APPIMAGE) {
  app.commandLine.appendSwitch('no-sandbox');
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'foldex-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: true,
    },
  },
]);

const MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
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
  return path.join(app.getPath('userData'), 'foldex-state.json');
}

/** Foldex's own cache for ROMs unzipped from .zip files. */
function getExtractedRomsDir(): string {
  return path.join(app.getPath('userData'), 'extracted-roms');
}

/* --- IPTV storage --- */

const IPTV_CATALOG_URL = 'https://iptv-org.github.io/iptv/index.m3u';
const IPTV_CATALOG_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function getIptvCatalogCachePath(): string {
  return path.join(app.getPath('userData'), 'iptv-catalog.m3u');
}

function getIptvCatalogMetaPath(): string {
  return path.join(app.getPath('userData'), 'iptv-catalog-meta.json');
}

function getIptvSnapshotsDir(): string {
  return path.join(app.getPath('userData'), 'iptv-snapshots');
}

function getIptvHealthPath(): string {
  return path.join(app.getPath('userData'), 'iptv-health.json');
}

/** Fetch a URL's text through the main process (not CORS-limited). */
async function fetchTextViaMain(url: string, timeoutMs = 30000): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await net.fetch(url, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

function registerMediaProtocol(): void {
  protocol.handle('foldex-media', async (request) => {
    try {
      const reqUrl = new URL(request.url);
      const filePath = reqUrl.searchParams.get('path');
      if (!filePath || !path.isAbsolute(filePath) || !fs.existsSync(filePath)) {
        return new Response('File not found', { status: 404 });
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
              'Content-Type': mimeType,
              'Content-Length': String(chunkSize),
              'Content-Range': `bytes ${start}-${end}/${fileSize}`,
              'Accept-Ranges': 'bytes',
            },
          });
        }
      }

      const nodeStream = fs.createReadStream(filePath);
      const webStream = Readable.toWeb(nodeStream) as ReadableStream;
      return new Response(webStream, {
        status: 200,
        headers: {
          'Content-Type': mimeType,
          'Content-Length': String(fileSize),
          'Accept-Ranges': 'bytes',
        },
      });
    } catch (error) {
      console.error('foldex-media protocol error:', error);
      return new Response('Internal media error', { status: 500 });
    }
  });
}

let mainWindow: BrowserWindow | null = null;
let playerWindow: BrowserWindow | null = null;

interface PlayerPayload {
  streamUrl: string;
  title: string;
  subtitle?: string;
  language: string;
}

let pendingPlayerPayload: PlayerPayload | null = null;

function getIconPath(): string | undefined {
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.join(__dirname, '..', 'build', 'icon.png');
  return fs.existsSync(iconPath) ? iconPath : undefined;
}

function loadRendererPage(win: BrowserWindow, page: 'index.html' | 'player.html'): void {
  const devUrl = process.env.VITE_DEV_SERVER_URL ?? 'http://127.0.0.1:5173';
  const distHtml = path.join(__dirname, '..', 'dist', page);

  if (!app.isPackaged && (!fs.existsSync(distHtml) || process.env.NODE_ENV === 'development')) {
    win.loadURL(`${devUrl}/${page}`);
  } else {
    win.loadFile(distHtml);
  }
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
    playerWindow.webContents.send('foldex:player-load', payload);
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
    icon: getIconPath(),
    backgroundColor: '#111111',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  playerWindow.on('closed', () => {
    playerWindow = null;
  });
  loadRendererPage(playerWindow, 'player.html');
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 960,
    minHeight: 620,
    title: 'Foldex',
    icon: getIconPath(),
    backgroundColor: '#1e1e1e',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  Menu.setApplicationMenu(null);

  mainWindow = win;
  win.on('closed', () => {
    mainWindow = null;
    if (playerWindow && !playerWindow.isDestroyed()) playerWindow.close();
  });

  loadRendererPage(win, 'index.html');

  return win;
}

function splitCommandArgs(input: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        args.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current) args.push(current);
  return args;
}

const LAUNCH_WATCH_MS = 2000;

interface SpawnWatchResult {
  ok: boolean;
  message: string;
}

/**
 * Spawn detached, but watch the first moments: a spawn error or a nonzero
 * exit within the watch window means the launch failed and should be
 * reported instead of silently looking like nothing happened.
 */
function spawnWatched(
  cmd: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv },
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
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ ok: true, message: successMessage });
    }, LAUNCH_WATCH_MS);
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, message: `Couldn't start ${displayName}: ${error.message}` });
    });
    child.on('exit', (code) => {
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

function registerIpcHandlers(): void {
  ipcMain.handle('foldex:load-state', async () => {
    try {
      const statePath = getStateFilePath();
      if (!fs.existsSync(statePath)) return null;
      const raw = fs.readFileSync(statePath, 'utf-8');
      return JSON.parse(raw);
    } catch (error) {
      console.error('Failed to load Foldex state:', error);
      return null;
    }
  });

  ipcMain.handle('foldex:save-state', async (_event, state: unknown) => {
    try {
      const statePath = getStateFilePath();
      fs.mkdirSync(path.dirname(statePath), { recursive: true });
      const tmpPath = `${statePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf-8');
      fs.renameSync(tmpPath, statePath);
      return { ok: true };
    } catch (error) {
      console.error('Failed to save Foldex state:', error);
      return { ok: false, error: String(error) };
    }
  });

  ipcMain.handle(
    'foldex:pick-file',
    async (
      _event,
      options: { title?: string; filters?: { name: string; extensions: string[] }[]; multi?: boolean }
    ) => {
      const res = await dialog.showOpenDialog({
        title: options?.title ?? 'Select File',
        properties: options?.multi ? ['openFile', 'multiSelections'] : ['openFile'],
        filters: options?.filters ?? [{ name: 'All Files', extensions: ['*'] }],
      });
      if (res.canceled) return [];
      return res.filePaths;
    }
  );

  ipcMain.handle(
    'foldex:resolve-file',
    async (
      _event,
      filePath: string,
      defaults?: Record<string, string>,
      launchFullscreen?: boolean
    ) => {
      return resolvePickedFile(
        filePath,
        defaults ?? {},
        { fullscreen: launchFullscreen === true },
        getExtractedRomsDir()
      );
    }
  );

  ipcMain.handle(
    'foldex:extract-zip-rom',
    async (
      _event,
      zipPath: string,
      entryName?: string,
      defaults?: Record<string, string>,
      launchFullscreen?: boolean
    ) => {
      return extractZipRomByName(
        getExtractedRomsDir(),
        zipPath,
        entryName,
        defaults ?? {},
        { fullscreen: launchFullscreen === true }
      );
    }
  );

  ipcMain.handle(
    'foldex:scan-folder',
    async (_event, defaults?: Record<string, string>, launchFullscreen?: boolean) => {
      const res = await dialog.showOpenDialog({
        title: 'Select Folder to Scan',
        properties: ['openDirectory'],
      });
      if (res.canceled || res.filePaths.length === 0) return null;
      return scanFolder(
        res.filePaths[0],
        defaults ?? {},
        { fullscreen: launchFullscreen === true },
        getExtractedRomsDir()
      );
    }
  );

  ipcMain.handle('foldex:list-emulator-systems', async (_event, launchFullscreen?: boolean) => {
    return listEmulatorSystems({ fullscreen: launchFullscreen === true });
  });

  ipcMain.handle(
    'foldex:recheck-emulators',
    async (
      _event,
      items: { id: string; targetPath?: string; launchArgs?: string }[],
      defaults?: Record<string, string>,
      launchFullscreen?: boolean
    ) => {
      return recheckEmulatorItems(items ?? [], defaults ?? {}, {
        fullscreen: launchFullscreen === true,
      });
    }
  );

  ipcMain.handle('foldex:scan-steam', async () => {
    return scanSteamGames();
  });

  ipcMain.handle('foldex:list-protons', async () => {
    return detectProtonVersions();
  });

  ipcMain.handle('foldex:fetch-cover', async (_event, title: unknown, sourceType: unknown) => {
    if (typeof title !== 'string' || title.trim().length < 2) {
      return { ok: false };
    }
    return fetchCoverArt(title, typeof sourceType === 'string' ? sourceType : 'game');
  });

  ipcMain.handle('foldex:fetch-iptv-catalog', async (_event, force?: boolean) => {
    const cachePath = getIptvCatalogCachePath();
    const metaPath = getIptvCatalogMetaPath();
    let fetchedAt = 0;
    try {
      if (fs.existsSync(metaPath)) {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as { fetchedAt?: number };
        fetchedAt = typeof meta.fetchedAt === 'number' ? meta.fetchedAt : 0;
      }
    } catch {
      fetchedAt = 0;
    }
    const cacheFresh =
      !force && fetchedAt > 0 && Date.now() - fetchedAt < IPTV_CATALOG_MAX_AGE_MS;
    if (cacheFresh && fs.existsSync(cachePath)) {
      try {
        return { ok: true, text: fs.readFileSync(cachePath, 'utf-8') };
      } catch {
        /* fall through to network */
      }
    }
    try {
      const text = await fetchTextViaMain(IPTV_CATALOG_URL, 60000);
      if (!text.includes('#EXTM3U') && !text.includes('#EXTINF')) {
        throw new Error('Catalog response was not a playlist');
      }
      const now = Date.now();
      fs.mkdirSync(path.dirname(cachePath), { recursive: true });
      fs.writeFileSync(cachePath, text, 'utf-8');
      fs.writeFileSync(metaPath, JSON.stringify({ fetchedAt: now }), 'utf-8');
      return { ok: true, text };
    } catch (error) {
      // Offline or fetch failed — serve the stale cache if we have one.
      if (fs.existsSync(cachePath)) {
        try {
          return { ok: true, text: fs.readFileSync(cachePath, 'utf-8') };
        } catch {
          /* fall through */
        }
      }
      return { ok: false, error: String(error) };
    }
  });

  ipcMain.handle('foldex:fetch-playlist', async (_event, rawUrl: unknown) => {
    if (typeof rawUrl !== 'string' || !/^https?:\/\//i.test(rawUrl.trim())) {
      return { ok: false, error: 'Enter a valid http(s) playlist URL.' };
    }
    try {
      const text = await fetchTextViaMain(rawUrl.trim(), 60000);
      if (!text.includes('#EXTINF')) {
        return { ok: false, error: 'That URL did not return an M3U playlist.' };
      }
      return { ok: true, text };
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  });

  ipcMain.handle('foldex:save-snapshot', async (_event, key: unknown, dataUrl: unknown) => {
    if (typeof key !== 'string' || !/^[a-f0-9]{16,64}$/.test(key)) return { ok: false };
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/jpeg;base64,')) {
      return { ok: false };
    }
    try {
      const dir = getIptvSnapshotsDir();
      fs.mkdirSync(dir, { recursive: true });
      const filePath = path.join(dir, `${key}.jpg`);
      const base64 = dataUrl.slice('data:image/jpeg;base64,'.length);
      fs.writeFileSync(filePath, Buffer.from(base64, 'base64'));
      return { ok: true, savedAt: fs.statSync(filePath).mtimeMs };
    } catch (error) {
      console.error('Failed to save IPTV snapshot:', error);
      return { ok: false };
    }
  });

  ipcMain.handle('foldex:get-snapshot', async (_event, key: unknown) => {
    if (typeof key !== 'string' || !/^[a-f0-9]{16,64}$/.test(key)) return { ok: false };
    try {
      const filePath = path.join(getIptvSnapshotsDir(), `${key}.jpg`);
      if (!fs.existsSync(filePath)) return { ok: false };
      const buf = fs.readFileSync(filePath);
      return {
        ok: true,
        dataUrl: `data:image/jpeg;base64,${buf.toString('base64')}`,
        savedAt: fs.statSync(filePath).mtimeMs,
      };
    } catch {
      return { ok: false };
    }
  });

  ipcMain.handle('foldex:load-iptv-health', async () => {
    try {
      const healthPath = getIptvHealthPath();
      if (!fs.existsSync(healthPath)) return {};
      const parsed = JSON.parse(fs.readFileSync(healthPath, 'utf-8'));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  });

  /* --- Standalone IPTV player window --- */
  ipcMain.handle('foldex:open-player', async (_event, payload: PlayerPayload) => {
    if (!payload || typeof payload.streamUrl !== 'string' || !payload.streamUrl) {
      return { ok: false };
    }
    openPlayerWindow({
      streamUrl: payload.streamUrl,
      title: typeof payload.title === 'string' ? payload.title : 'Foldex Player',
      subtitle: typeof payload.subtitle === 'string' ? payload.subtitle : undefined,
      language: typeof payload.language === 'string' ? payload.language : 'en',
    });
    return { ok: true };
  });

  ipcMain.handle('foldex:get-player-payload', async () => pendingPlayerPayload);

  ipcMain.on('foldex:player-result', (_event, streamUrl: unknown, ok: unknown) => {
    if (typeof streamUrl !== 'string') return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('foldex:playback-result', streamUrl, ok === true);
    }
  });

  ipcMain.on('foldex:update-player-language', (_event, language: unknown) => {
    if (typeof language !== 'string') return;
    if (pendingPlayerPayload) pendingPlayerPayload.language = language;
    if (playerWindow && !playerWindow.isDestroyed()) {
      playerWindow.webContents.send('foldex:player-language', language);
    }
  });

  ipcMain.on('foldex:close-player', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
  });

  ipcMain.handle('foldex:save-iptv-health', async (_event, map: unknown) => {
    try {
      if (!map || typeof map !== 'object') return { ok: false };
      const healthPath = getIptvHealthPath();
      fs.mkdirSync(path.dirname(healthPath), { recursive: true });
      const tmpPath = `${healthPath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(map), 'utf-8');
      fs.renameSync(tmpPath, healthPath);
      return { ok: true };
    } catch (error) {
      console.error('Failed to save IPTV health map:', error);
      return { ok: false };
    }
  });

  ipcMain.handle('foldex:open-external', async (_event, rawUrl: string) => {
    if (typeof rawUrl === 'string' && /^https?:\/\//i.test(rawUrl)) {
      await shell.openExternal(rawUrl);
      return { ok: true };
    }
    return { ok: false };
  });

  ipcMain.handle(
    'foldex:launch-item',
    async (
      _event,
      payload: {
        itemId?: string;
        title: string;
        sourceType: string;
        targetPath?: string;
        args?: string;
        exeRunner?: 'wine' | 'proton';
        protonDir?: string;
        steamRoot?: string;
        defaults?: Record<string, string>;
        launchFullscreen?: boolean;
      }
    ) => {
      const target = payload.targetPath?.trim();
      if (!target) {
        return {
          ok: false,
          message: `"${payload.title}" has no file/command linked yet. Edit the item to attach a file, ROM, .exe, or Steam ID.`,
        };
      }

      try {
        if (target.startsWith('steam://') || target.startsWith('http://') || target.startsWith('https://')) {
          await shell.openExternal(target);
          return { ok: true, message: `Launched ${payload.title}` };
        }

        if (target.toLowerCase().endsWith('.pkg')) {
          return {
            ok: false,
            message: `"${payload.title}" is a PS3 install package (.pkg) — RPCS3 installs these; they don't boot directly. Install it in RPCS3, then scan the installed games folder to add the playable game.`,
          };
        }

        if (target.toLowerCase().endsWith('.zip')) {
          // Zipped ROM (e.g. imported before Foldex unzipped on import):
          // unzip silently into the Foldex cache, point the item at the
          // extracted ROM, and launch it.
          const extracted = await extractZipRomByName(
            getExtractedRomsDir(),
            target,
            undefined,
            payload.defaults ?? {},
            { fullscreen: payload.launchFullscreen === true }
          );
          if (!extracted.ok || !extracted.extractedPath) {
            return {
              ok: false,
              message:
                extracted.message ??
                `Couldn't unzip "${payload.title}" — no playable ROM was found inside.`,
            };
          }
          const storedArgs = payload.args?.trim();
          const launchArgs = storedArgs || extracted.launchArgs;
          if (!launchArgs) {
            return {
              ok: false,
              message: `"${payload.title}" is unzipped and ready, but no emulator is connected to it yet. Edit the item to pick an emulator.`,
              updatedTargetPath: extracted.extractedPath,
            };
          }
          const parts = splitCommandArgs(launchArgs);
          const displayName = friendlyCommandName(parts);
          const result = await spawnWatched(
            parts[0],
            [...parts.slice(1), extracted.extractedPath],
            {},
            displayName,
            `Launched ${payload.title} with ${displayName}`
          );
          return {
            ...result,
            updatedTargetPath: extracted.extractedPath,
            updatedLaunchArgs: storedArgs ? undefined : launchArgs,
          };
        }

        if (target.toLowerCase().endsWith('.exe')) {
          const extraArgs = payload.args ? splitCommandArgs(payload.args.trim()) : [];
          const exeCwd = path.dirname(target);

          if (payload.exeRunner === 'proton') {
            const installed = detectProtonVersions();
            const chosen =
              (payload.protonDir && installed.find((p) => p.protonDir === payload.protonDir)) ||
              installed[0];

            if (!chosen) {
              return {
                ok: false,
                message: 'No Steam Proton version found on this machine. Switch to Wine or install Proton via Steam.',
              };
            }

            const protonScript = path.join(chosen.protonDir, 'proton');
            const safePrefixName = (payload.itemId || payload.title || 'default')
              .replace(/[^a-zA-Z0-9_-]/g, '_')
              .slice(0, 64);
            const prefixDir = path.join(app.getPath('userData'), 'proton-prefixes', safePrefixName);
            fs.mkdirSync(prefixDir, { recursive: true });

            return spawnWatched(
              protonScript,
              ['run', target, ...extraArgs],
              {
                cwd: exeCwd,
                env: {
                  ...process.env,
                  STEAM_COMPAT_DATA_PATH: prefixDir,
                  STEAM_COMPAT_CLIENT_INSTALL_PATH: payload.steamRoot || chosen.steamRoot,
                  SteamAppId: '0',
                  SteamGameId: '0',
                },
              },
              chosen.name,
              `Launched ${payload.title} with ${chosen.name} (no Steam needed)`
            );
          }

          return spawnWatched(
            'wine',
            [target, ...extraArgs],
            { cwd: exeCwd },
            'Wine',
            `Launched ${payload.title} via Wine`
          );
        }

        if (payload.sourceType === 'emulator' && payload.args?.trim()) {
          const parts = splitCommandArgs(payload.args.trim());
          const cmd = parts[0];
          const cmdArgs = [...parts.slice(1), target];
          const displayName = friendlyCommandName(parts);
          return spawnWatched(
            cmd,
            cmdArgs,
            {},
            displayName,
            `Launched ${payload.title} with ${displayName}`
          );
        }

        const err = await shell.openPath(target);
        if (err) {
          return { ok: false, message: err };
        }
        return { ok: true, message: `Opened ${payload.title}` };
      } catch (error) {
        return { ok: false, message: String(error) };
      }
    }
  );
}

app.whenReady().then(() => {
  registerMediaProtocol();
  registerIpcHandlers();
  createWindow();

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
