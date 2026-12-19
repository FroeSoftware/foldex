import { contextBridge, ipcRenderer } from 'electron';

/**
 * Minimal bridge for the standalone IPTV player window: receive the
 * channel payload, report playback outcomes, follow language changes,
 * and close. Nothing else — no launch/save/pick APIs reach this window.
 */

interface PlayerPayloadLike {
  streamUrl: string;
  title: string;
  subtitle?: string;
  language: string;
  allowPrivateHosts?: boolean;
}

contextBridge.exposeInMainWorld('foldexPlayer', {
  getPlayerPayload: () => ipcRenderer.invoke('foldex:get-player-payload'),
  onPlayerLoad: (cb: (payload: PlayerPayloadLike) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: PlayerPayloadLike) =>
      cb(payload);
    ipcRenderer.on('foldex:player-load', listener);
    return () => ipcRenderer.removeListener('foldex:player-load', listener);
  },
  reportPlayerResult: (streamUrl: string, ok: boolean) =>
    ipcRenderer.send('foldex:player-result', streamUrl, ok),
  onPlayerLanguage: (cb: (language: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, language: string) => cb(language);
    ipcRenderer.on('foldex:player-language', listener);
    return () => ipcRenderer.removeListener('foldex:player-language', listener);
  },
  closePlayer: () => ipcRenderer.send('foldex:close-player'),
});
