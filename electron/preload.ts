import { contextBridge, ipcRenderer } from 'electron';

interface FileFilter {
  name: string;
  extensions: string[];
}

interface LaunchPayload {
  itemId: string;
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
  pickAudioFolder: () => ipcRenderer.invoke('foldex:pick-audio-folder'),
  scanAudioFolder: (folder: string) =>
    ipcRenderer.invoke('foldex:scan-audio-folder', folder),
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
  fetchCover: (title: string, sourceType: string, force?: boolean) =>
    ipcRenderer.invoke('foldex:fetch-cover', title, sourceType, force),
  fetchIptvCatalog: (force?: boolean) => ipcRenderer.invoke('foldex:fetch-iptv-catalog', force),
  fetchPlaylist: (url: string) => ipcRenderer.invoke('foldex:fetch-playlist', url),
  saveSnapshot: (key: string, dataUrl: string) =>
    ipcRenderer.invoke('foldex:save-snapshot', key, dataUrl),
  getSnapshot: (key: string) => ipcRenderer.invoke('foldex:get-snapshot', key),
  loadIptvHealth: () => ipcRenderer.invoke('foldex:load-iptv-health'),
  saveIptvHealth: (map: unknown) => ipcRenderer.invoke('foldex:save-iptv-health', map),
  openPlayer: (payload: unknown) => ipcRenderer.invoke('foldex:open-player', payload),
  onPlaybackResult: (cb: (streamUrl: string, ok: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, streamUrl: string, ok: boolean) =>
      cb(streamUrl, ok);
    ipcRenderer.on('foldex:playback-result', listener);
    return () => ipcRenderer.removeListener('foldex:playback-result', listener);
  },
  onPlayerClosed: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('foldex:player-closed', listener);
    return () => ipcRenderer.removeListener('foldex:player-closed', listener);
  },
  updatePlayerLanguage: (language: string) =>
    ipcRenderer.send('foldex:update-player-language', language),
  cleanupCaches: (payload: {
    snapshotKeys: string[];
    coverPaths: string[];
    extractedPaths: string[];
  }) => ipcRenderer.invoke('foldex:cleanup-caches', payload),
  deleteCachedData: (payload: {
    snapshotKeys: string[];
    coverPaths: string[];
    extractedPaths: string[];
    protonItemIds: string[];
    healthUrls: string[];
  }) => ipcRenderer.invoke('foldex:delete-cached-data', payload),
  clearData: (kind: string) => ipcRenderer.invoke('foldex:clear-data', kind),
});
