import { attachStream, captureSnapshot } from '../utils/iptvEngine';

/**
 * Isolated IPTV preview/capture page (audit A3). This document
 * runs in its own sandboxed WebContentsView with a minimal bridge:
 * untrusted HLS/media parsing for hover previews and snapshot
 * capture happens here, never in the privileged main renderer.
 */

interface PreviewLoadPayload {
  token: string;
  mode: 'preview' | 'capture';
  streamUrl: string;
  allowPrivateHosts: boolean;
  liveLabel: string;
  connectingLabel: string;
}

interface PreviewBridge {
  onLoad: (cb: (payload: PreviewLoadPayload) => void) => () => void;
  onStop: (cb: () => void) => () => void;
  report: (report: { token: string; ok: boolean; dataUrl?: string }) => void;
}

declare global {
  interface Window {
    nassauPreview?: PreviewBridge;
  }
}

const video = document.getElementById('preview-video') as HTMLVideoElement;
const pill = document.getElementById('preview-pill') as HTMLDivElement;

let cleanup: (() => void) | null = null;
let currentToken: string | null = null;
let reported = false;

function stopCurrent(): void {
  if (cleanup) {
    cleanup();
    cleanup = null;
  }
  try {
    video.pause();
  } catch {
    /* ignore */
  }
  video.removeAttribute('src');
  pill.style.display = 'none';
  currentToken = null;
  reported = false;
}

function report(token: string, ok: boolean, dataUrl?: string): void {
  if (reported || token !== currentToken) return;
  reported = true;
  window.nassauPreview?.report({ token, ok, dataUrl });
}

window.nassauPreview?.onStop(() => stopCurrent());

window.nassauPreview?.onLoad((payload) => {
  stopCurrent();
  currentToken = payload.token;
  reported = false;

  if (payload.mode === 'capture') {
    video.style.display = 'none';
    void captureSnapshot(payload.streamUrl, 12000, {
      allowPrivateHosts: payload.allowPrivateHosts,
    }).then((dataUrl) => {
      report(payload.token, Boolean(dataUrl), dataUrl ?? undefined);
    });
    return;
  }

  video.style.display = '';
  pill.textContent = payload.connectingLabel;
  pill.style.display = payload.connectingLabel ? 'block' : 'none';
  cleanup = attachStream(video, payload.streamUrl, {
    lowestQuality: true,
    allowPrivateHosts: payload.allowPrivateHosts,
    onFatalError: () => report(payload.token, false),
  });
  const onPlaying = () => {
    pill.textContent = payload.liveLabel;
    pill.style.display = payload.liveLabel ? 'block' : 'none';
    report(payload.token, true);
  };
  video.addEventListener('playing', onPlaying, { once: true });
  video.play().catch(() => {
    /* muted autoplay should succeed; fatal errors report above */
  });
});
