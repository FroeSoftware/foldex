import { contextBridge, ipcRenderer } from 'electron';

export interface FileFilter {
  name: string;
  extensions: string[];
}

export interface LaunchPayload {
  itemId?: string;
  title: string;
  sourceType: string;
  targetPath?: string;
  args?: string;
  exeRunner?: 'wine' | 'proton';
  protonDir?: string;
  steamRoot?: string;
}

contextBridge.exposeInMainWorld('foldex', {
  loadState: () => ipcRenderer.invoke('foldex:load-state'),
  saveState: (state: unknown) => ipcRenderer.invoke('foldex:save-state', state),
  pickFile: (options: { title?: string; filters?: FileFilter[]; multi?: boolean }) =>
    ipcRenderer.invoke('foldex:pick-file', options),
  resolveFile: (filePath: string, defaults?: Record<string, string>, launchFullscreen?: boolean) =>
    ipcRenderer.invoke('foldex:resolve-file', filePath, defaults, launchFullscreen),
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
});
