import { contextBridge, ipcRenderer } from 'electron';

interface FileFilter {
  name: string;
  extensions: string[];
}

interface PlayerPayloadLike {
  streamUrl: string;
  title: string;
  subtitle?: string;
  language: string;
}

interface LaunchPayload {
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

contextBridge.exposeInMainWorld('foldex', {
  loadState: () => ipcRenderer.invoke('foldex:load-state'),
  saveState: (state: unknown) => ipcRenderer.invoke('foldex:save-state', state),
  pickFile: (options: { title?: string; filters?: FileFilter[]; multi?: boolean }) =>
    ipcRenderer.invoke('foldex:pick-file', options),
  resolveFile: (filePath: string, defaults?: Record<string, string>, launchFullscreen?: boolean) =>
    ipcRenderer.invoke('foldex:resolve-file', filePath, defaults, launchFullscreen),
  extractZipRom: (
    zipPath: string,
    entryName?: string,
    defaults?: Record<string, string>,
    launchFullscreen?: boolean
  ) => ipcRenderer.invoke('foldex:extract-zip-rom', zipPath, entryName, defaults, launchFullscreen),
  scanFolder: (defaults?: Record<string, string>, launchFullscreen?: boolean) =>
    ipcRenderer.invoke('foldex:scan-folder', defaults, launchFullscreen),
  listEmulatorSystems: (launchFullscreen?: boolean) =>
    ipcRenderer.invoke('foldex:list-emulator-systems', launchFullscreen),
  recheckEmulators: (
    items: { id: string; targetPath?: string; launchArgs?: string }[],
    defaults?: Record<string, string>,
    launchFullscreen?: boolean
  ) => ipcRenderer.invoke('foldex:recheck-emulators', items, defaults, launchFullscreen),
  scanSteam: () => ipcRenderer.invoke('foldex:scan-steam'),
  listProtons: () => ipcRenderer.invoke('foldex:list-protons'),
  openExternal: (url: string) => ipcRenderer.invoke('foldex:open-external', url),
  launchItem: (payload: LaunchPayload) => ipcRenderer.invoke('foldex:launch-item', payload),
  fetchCover: (title: string, sourceType: string) =>
    ipcRenderer.invoke('foldex:fetch-cover', title, sourceType),
  fetchIptvCatalog: (force?: boolean) => ipcRenderer.invoke('foldex:fetch-iptv-catalog', force),
  fetchPlaylist: (url: string) => ipcRenderer.invoke('foldex:fetch-playlist', url),
  saveSnapshot: (key: string, dataUrl: string) =>
    ipcRenderer.invoke('foldex:save-snapshot', key, dataUrl),
  getSnapshot: (key: string) => ipcRenderer.invoke('foldex:get-snapshot', key),
  loadIptvHealth: () => ipcRenderer.invoke('foldex:load-iptv-health'),
  saveIptvHealth: (map: unknown) => ipcRenderer.invoke('foldex:save-iptv-health', map),
  openPlayer: (payload: unknown) => ipcRenderer.invoke('foldex:open-player', payload),
  getPlayerPayload: () => ipcRenderer.invoke('foldex:get-player-payload'),
  onPlayerLoad: (cb: (payload: PlayerPayloadLike) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: PlayerPayloadLike) =>
      cb(payload);
    ipcRenderer.on('foldex:player-load', listener);
    return () => ipcRenderer.removeListener('foldex:player-load', listener);
  },
  reportPlayerResult: (streamUrl: string, ok: boolean) =>
    ipcRenderer.send('foldex:player-result', streamUrl, ok),
  onPlaybackResult: (cb: (streamUrl: string, ok: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, streamUrl: string, ok: boolean) =>
      cb(streamUrl, ok);
    ipcRenderer.on('foldex:playback-result', listener);
    return () => ipcRenderer.removeListener('foldex:playback-result', listener);
  },
  updatePlayerLanguage: (language: string) =>
    ipcRenderer.send('foldex:update-player-language', language),
  onPlayerLanguage: (cb: (language: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, language: string) => cb(language);
    ipcRenderer.on('foldex:player-language', listener);
    return () => ipcRenderer.removeListener('foldex:player-language', listener);
  },
  closePlayer: () => ipcRenderer.send('foldex:close-player'),
});
