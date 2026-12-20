import { contextBridge, ipcRenderer } from 'electron';

/**
 * Minimal bridge for the standalone IPTV player window: receive the
 * channel payload, report playback outcomes, and follow language
 * changes. Nothing else — no launch/save/pick APIs reach this window.
 * Closing is the window's own titlebar X.
 */

interface PlayerPayloadLike {
  streamUrl: string;
  title: string;
  subtitle?: string;
  language: string;
  allowPrivateHosts?: boolean;
}

contextBridge.exposeInMainWorld('nassauPlayer', {
  getPlayerPayload: () => ipcRenderer.invoke('nassau:get-player-payload'),
  onPlayerLoad: (cb: (payload: PlayerPayloadLike) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: PlayerPayloadLike) =>
      cb(payload);
    ipcRenderer.on('nassau:player-load', listener);
    return () => ipcRenderer.removeListener('nassau:player-load', listener);
  },
  reportPlayerResult: (streamUrl: string, ok: boolean) =>
    ipcRenderer.send('nassau:player-result', streamUrl, ok),
  onPlayerLanguage: (cb: (language: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, language: string) => cb(language);
    ipcRenderer.on('nassau:player-language', listener);
    return () => ipcRenderer.removeListener('nassau:player-language', listener);
  },
  setFullscreen: (on: boolean) => ipcRenderer.invoke('nassau:player-set-fullscreen', on),
  getFullscreen: () => ipcRenderer.invoke('nassau:player-get-fullscreen'),
  onFullscreenChanged: (cb: (isFullscreen: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, isFullscreen: boolean) =>
      cb(isFullscreen === true);
    ipcRenderer.on('nassau:player-fullscreen-changed', listener);
    return () => ipcRenderer.removeListener('nassau:player-fullscreen-changed', listener);
  },
  onRemoteControl: (cb: (control: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, control: unknown) => cb(control);
    ipcRenderer.on('nassau:player-remote-control', listener);
    return () => ipcRenderer.removeListener('nassau:player-remote-control', listener);
  },
  gamepadCommand: (command: unknown) =>
    ipcRenderer.invoke('nassau:player-gamepad-command', command),
  reportRemoteState: (state: unknown) => ipcRenderer.send('nassau:player-remote-state', state),
});
