import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, shell } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import {
  detectProtonVersions,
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

function createWindow(): BrowserWindow {
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.join(__dirname, '..', 'build', 'icon.png');
  const win = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 960,
    minHeight: 620,
    title: 'Foldex',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    backgroundColor: '#1e1e1e',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  Menu.setApplicationMenu(null);

  const devUrl = process.env.VITE_DEV_SERVER_URL ?? 'http://127.0.0.1:5173';
  const distHtml = path.join(__dirname, '..', 'dist', 'index.html');

  if (!app.isPackaged && !fs.existsSync(distHtml)) {
    win.loadURL(devUrl);
  } else if (!app.isPackaged && process.env.NODE_ENV === 'development') {
    win.loadURL(devUrl);
  } else {
    win.loadFile(distHtml);
  }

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
      return resolvePickedFile(filePath, defaults ?? {}, {
        fullscreen: launchFullscreen === true,
      });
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
      return scanFolder(res.filePaths[0], defaults ?? {}, {
        fullscreen: launchFullscreen === true,
      });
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
      }
    ) => {
      const target = payload.targetPath?.trim();
      if (!target) {
        return {
          ok: false,
          simulated: true,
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
