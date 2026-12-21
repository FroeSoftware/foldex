import { contextBridge, ipcRenderer } from 'electron';

interface FileFilter {
  name: string;
  extensions: string[];
}

interface LaunchPayload {
  itemId: string;
}

contextBridge.exposeInMainWorld('nassau', {
  loadState: () => ipcRenderer.invoke('nassau:load-state'),
  saveState: (state: unknown) => ipcRenderer.invoke('nassau:save-state', state),
  pickFile: (options: { title?: string; filters?: FileFilter[]; multi?: boolean }) =>
    ipcRenderer.invoke('nassau:pick-file', options),
  resolveFile: (filePath: string, defaults?: Record<string, string>, launchFullscreen?: boolean) =>
    ipcRenderer.invoke('nassau:resolve-file', filePath, defaults, launchFullscreen),
  extractZipRom: (
    zipPath: string,
    entryName?: string,
    defaults?: Record<string, string>,
    launchFullscreen?: boolean
  ) => ipcRenderer.invoke('nassau:extract-zip-rom', zipPath, entryName, defaults, launchFullscreen),
  scanFolder: (defaults?: Record<string, string>, launchFullscreen?: boolean) =>
    ipcRenderer.invoke('nassau:scan-folder', defaults, launchFullscreen),
  pickAudioFolder: () => ipcRenderer.invoke('nassau:pick-audio-folder'),
  // No folder argument: main reads the saved playlist folder from
  // its own validated state (F1) — the renderer cannot name one.
  scanAudioFolder: () => ipcRenderer.invoke('nassau:scan-audio-folder'),
  listEmulatorSystems: (launchFullscreen?: boolean) =>
    ipcRenderer.invoke('nassau:list-emulator-systems', launchFullscreen),
  recheckEmulators: (
    items: { id: string; targetPath?: string; launchArgs?: string }[],
    defaults?: Record<string, string>,
    launchFullscreen?: boolean
  ) => ipcRenderer.invoke('nassau:recheck-emulators', items, defaults, launchFullscreen),
  scanSteam: () => ipcRenderer.invoke('nassau:scan-steam'),
  listProtons: () => ipcRenderer.invoke('nassau:list-protons'),
  openExternal: (url: string) => ipcRenderer.invoke('nassau:open-external', url),
  launchItem: (payload: LaunchPayload) => ipcRenderer.invoke('nassau:launch-item', payload),
  // Automatic fetch sends an itemId only (main reads title/kind from
  // state and checks consent); manual Fetch Cover sends force+title.
  fetchCover: (payload: {
    itemId?: string;
    force?: boolean;
    title?: string;
    kind?: string;
  }) => ipcRenderer.invoke('nassau:fetch-cover', payload),
  fetchIptvCatalog: (force?: boolean) => ipcRenderer.invoke('nassau:fetch-iptv-catalog', force),
  fetchPlaylist: (url: string) => ipcRenderer.invoke('nassau:fetch-playlist', url),
  fetchIptvLanguagePlaylist: (language: string) =>
    ipcRenderer.invoke('nassau:fetch-iptv-language-playlist', language),
  saveSnapshot: (key: string, dataUrl: string) =>
    ipcRenderer.invoke('nassau:save-snapshot', key, dataUrl),
  getSnapshot: (key: string) => ipcRenderer.invoke('nassau:get-snapshot', key),
  loadIptvHealth: () => ipcRenderer.invoke('nassau:load-iptv-health'),
  saveIptvHealth: (map: unknown) => ipcRenderer.invoke('nassau:save-iptv-health', map),
  openPlayer: (payload: unknown) => ipcRenderer.invoke('nassau:open-player', payload),
  previewStart: (payload: { channelId: string; liveLabel: string; connectingLabel: string }) =>
    ipcRenderer.invoke('nassau:preview-start', payload),
  previewStop: () => ipcRenderer.invoke('nassau:preview-stop'),
  previewSetBounds: (bounds: { x: number; y: number; width: number; height: number }) =>
    ipcRenderer.invoke('nassau:preview-set-bounds', bounds),
  captureSnapshot: (channelId: string) =>
    ipcRenderer.invoke('nassau:capture-snapshot', channelId),
  onPlaybackResult: (cb: (streamUrl: string, ok: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, streamUrl: string, ok: boolean) =>
      cb(streamUrl, ok);
    ipcRenderer.on('nassau:playback-result', listener);
    return () => ipcRenderer.removeListener('nassau:playback-result', listener);
  },
  onPlayerClosed: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('nassau:player-closed', listener);
    return () => ipcRenderer.removeListener('nassau:player-closed', listener);
  },
  updatePlayerLanguage: (language: string) =>
    ipcRenderer.send('nassau:update-player-language', language),
  cleanupCaches: (payload: {
    snapshotKeys: string[];
    coverPaths: string[];
    extractedPaths: string[];
  }) => ipcRenderer.invoke('nassau:cleanup-caches', payload),
  deleteCachedData: (payload: {
    snapshotKeys: string[];
    coverPaths: string[];
    extractedPaths: string[];
    protonItemIds: string[];
    healthUrls: string[];
    coverMissItems?: { title: string; sourceType: string }[];
  }) => ipcRenderer.invoke('nassau:delete-cached-data', payload),
  clearData: (kind: string) => ipcRenderer.invoke('nassau:clear-data', kind),
  setIconVariant: (variant: string) => ipcRenderer.invoke('nassau:set-icon-variant', variant),
  getIconVariant: () => ipcRenderer.invoke('nassau:get-icon-variant'),
  webOpen: (payload: { tabId: string; bookmarkId: string }) =>
    ipcRenderer.invoke('nassau:web-open', payload),
  webClose: () => ipcRenderer.invoke('nassau:web-close'),
  webSetBounds: (bounds: { x: number; y: number; width: number; height: number }) =>
    ipcRenderer.invoke('nassau:web-set-bounds', bounds),
  webBack: () => ipcRenderer.invoke('nassau:web-back'),
  webSendKey: (key: string) => ipcRenderer.invoke('nassau:web-send-key', key),
  webForward: () => ipcRenderer.invoke('nassau:web-forward'),
  webSetOverlayHidden: (hidden: boolean) =>
    ipcRenderer.invoke('nassau:web-set-overlay-hidden', hidden),
  webGetState: () => ipcRenderer.invoke('nassau:web-get-state'),
  onWebNavState: (cb: (state: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: unknown) => cb(state);
    ipcRenderer.on('nassau:web-nav-state', listener);
    return () => ipcRenderer.removeListener('nassau:web-nav-state', listener);
  },
  onWebDownload: (cb: (event: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, event: unknown) => cb(event);
    ipcRenderer.on('nassau:web-download', listener);
    return () => ipcRenderer.removeListener('nassau:web-download', listener);
  },
  requestWebCoversBackfill: () => ipcRenderer.invoke('nassau:web-covers-backfill'),
  onWebCoversUpdated: (cb: (updates: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, updates: unknown) => cb(updates);
    ipcRenderer.on('nassau:web-covers-updated', listener);
    return () => ipcRenderer.removeListener('nassau:web-covers-updated', listener);
  },
  tvRemoteGetStatus: () => ipcRenderer.invoke('nassau:tv-remote-get-status'),
  tvRemoteSetEnabled: (enabled: boolean) =>
    ipcRenderer.invoke('nassau:tv-remote-set-enabled', enabled),
  tvRemoteSetPairingOpen: (open: boolean) =>
    ipcRenderer.invoke('nassau:tv-remote-set-pairing-open', open),
  tvRemoteRefreshPairing: () => ipcRenderer.invoke('nassau:tv-remote-refresh-pairing'),
  tvRemoteRevoke: (deviceId: string) => ipcRenderer.invoke('nassau:tv-remote-revoke', deviceId),
  tvRemoteReportState: (report: unknown) => ipcRenderer.send('nassau:tv-remote-report-state', report),
  onTvRemoteCommand: (cb: (command: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, command: unknown) => cb(command);
    ipcRenderer.on('nassau:tv-remote-command', listener);
    return () => ipcRenderer.removeListener('nassau:tv-remote-command', listener);
  },
  onTvRemoteStatus: (cb: (status: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: unknown) => cb(status);
    ipcRenderer.on('nassau:tv-remote-status', listener);
    return () => ipcRenderer.removeListener('nassau:tv-remote-status', listener);
  },
  setTvFullscreen: (on: boolean) => ipcRenderer.invoke('nassau:set-tv-fullscreen', on),
  getTvSystemStatus: () => ipcRenderer.invoke('nassau:get-tv-system-status'),
  gamepadCommand: (command: unknown) => ipcRenderer.invoke('nassau:gamepad-command', command),
  themesList: () => ipcRenderer.invoke('nassau:themes-list'),
  themesImportFile: (path?: string) => ipcRenderer.invoke('nassau:themes-import-file', path),
  themesScanFolder: (dir?: string) => ipcRenderer.invoke('nassau:themes-scan-folder', dir),
  themesRemove: (id: string) => ipcRenderer.invoke('nassau:themes-remove', id),
  themesSaveCustom: (name: string, tokens: unknown) =>
    ipcRenderer.invoke('nassau:themes-save-custom', name, tokens),
  themesOpenFolder: () => ipcRenderer.invoke('nassau:themes-open-folder'),
  fetchMetadata: (itemId: string) => ipcRenderer.invoke('nassau:fetch-metadata', itemId),
  openManual: (itemId: string) => ipcRenderer.invoke('nassau:open-manual', itemId),
  manualKey: (key: string) => ipcRenderer.invoke('nassau:manual-key', key),
  onManualClosed: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('nassau:manual-closed', listener);
    return () => ipcRenderer.removeListener('nassau:manual-closed', listener);
  },
  onPlaySessionEnded: (cb: (session: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, session: unknown) => cb(session);
    ipcRenderer.on('nassau:play-session-ended', listener);
    return () => ipcRenderer.removeListener('nassau:play-session-ended', listener);
  },
  getAchievements: (itemId: string) => ipcRenderer.invoke('nassau:get-achievements', itemId),
  setDetailKey: (provider: string, value: string) =>
    ipcRenderer.invoke('nassau:set-detail-key', provider, value),
  getEncryptionStatus: () => ipcRenderer.invoke('nassau:get-encryption-status'),
});
