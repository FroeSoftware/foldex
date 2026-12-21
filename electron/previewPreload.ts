import { contextBridge, ipcRenderer } from 'electron';

/**
 * Minimal bridge for the isolated IPTV preview/capture view
 * (audit A3): main sends one stream to preview or capture, the
 * page reports playing/failed or the captured frame. Nothing
 * else — untrusted HLS parsing happens here, never in the
 * privileged main renderer, and this bridge cannot reach any
 * library, launch, or state API.
 */

interface PreviewLoadPayload {
  token: string;
  mode: 'preview' | 'capture';
  streamUrl: string;
  allowPrivateHosts: boolean;
  liveLabel: string;
  connectingLabel: string;
}

interface PreviewReport {
  token: string;
  ok: boolean;
  dataUrl?: string;
}

contextBridge.exposeInMainWorld('nassauPreview', {
  onLoad: (cb: (payload: PreviewLoadPayload) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: PreviewLoadPayload) =>
      cb(payload);
    ipcRenderer.on('nassau:preview-load', listener);
    return () => ipcRenderer.removeListener('nassau:preview-load', listener);
  },
  onStop: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('nassau:preview-stop-stream', listener);
    return () => ipcRenderer.removeListener('nassau:preview-stop-stream', listener);
  },
  report: (report: PreviewReport) => ipcRenderer.send('nassau:preview-report', report),
});
