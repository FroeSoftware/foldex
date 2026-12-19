import Hls from 'hls.js';
import { isStreamUrlAllowed, parseHttpUrl } from './urlSafety';

export interface HealthCheckEntry {
  url: string;
  /** User-added channels may live on the LAN; catalog channels may not. */
  allowPrivateHosts: boolean;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Fetch following redirects manually, validating every hop against the
 * channel's policy (H1/M2). The main process re-checks every request
 * at the session level; this keeps renderer probes honest on their own.
 */
async function fetchWithPolicy(
  url: string,
  allowPrivateHosts: boolean,
  signal: AbortSignal
): Promise<Response | null> {
  let current = url;
  for (let hop = 0; hop <= 5; hop++) {
    if (!isStreamUrlAllowed(current, allowPrivateHosts)) return null;
    const res = await fetch(current, {
      signal,
      redirect: 'manual',
      credentials: 'omit',
    });
    if (!REDIRECT_STATUSES.has(res.status)) return res;
    const location = res.headers.get('location');
    try {
      await res.body?.cancel();
    } catch {
      /* ignore */
    }
    if (!location) return res;
    current = new URL(location, current).toString();
  }
  return null;
}

/**
 * Probe one stream the same way playback would reach it: a direct renderer
 * fetch (so CORS-blocked streams count as unavailable, matching real
 * playback). Reads only the first chunk of the manifest/body.
 */
export async function probeStream(
  url: string,
  allowPrivateHosts = false,
  timeoutMs = 7000
): Promise<boolean> {
  if (!parseHttpUrl(url)) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchWithPolicy(url, allowPrivateHosts, controller.signal);
    if (!res || !res.ok) return false;
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    const isHls =
      /\.m3u8?(\?|$)/i.test(url) ||
      contentType.includes('mpegurl') ||
      contentType.includes('application/vnd.apple');
    if (!isHls) {
      // Direct media (mp4 etc.): a 200 with a media-ish body is enough.
      try {
        await res.body?.cancel();
      } catch {
        /* ignore */
      }
      return true;
    }
    const reader = res.body?.getReader();
    if (!reader) return false;
    let text = '';
    const decoder = new TextDecoder();
    while (text.length < 4096) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) text += decoder.decode(value, { stream: true });
    }
    try {
      await reader.cancel();
    } catch {
      /* ignore */
    }
    return text.includes('#EXTM3U') || text.includes('#EXTINF') || text.includes('#EXT-X');
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Max simultaneous probes against one host (many channels share a host). */
export const MAX_PROBES_PER_HOST = 2;

function hostKeyForUrl(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * Run health probes over a queue with a small global concurrency cap and
 * a per-host cap, so one shared host (e.g. a big FAST provider) never sees
 * a burst. onResult fires per channel; returns when the queue drains or
 * is cancelled.
 */
export async function runHealthChecks(
  entries: HealthCheckEntry[],
  onResult: (url: string, ok: boolean) => void,
  isCancelled: () => boolean,
  concurrency = 6
): Promise<void> {
  const pending = [...entries];
  const hostActive = new Map<string, number>();
  let waiters: (() => void)[] = [];
  const wakeAll = () => {
    const current = waiters;
    waiters = [];
    for (const wake of current) wake();
  };

  const worker = async () => {
    for (;;) {
      if (isCancelled()) return;
      const idx = pending.findIndex(
        (e) => (hostActive.get(hostKeyForUrl(e.url)) ?? 0) < MAX_PROBES_PER_HOST
      );
      if (idx < 0) {
        if (pending.length === 0) return;
        // Everything left is host-blocked; wait for a probe to finish.
        await new Promise<void>((resolve) => waiters.push(resolve));
        continue;
      }
      const [entry] = pending.splice(idx, 1);
      const host = hostKeyForUrl(entry.url);
      hostActive.set(host, (hostActive.get(host) ?? 0) + 1);
      try {
        const ok = await probeStream(entry.url, entry.allowPrivateHosts);
        if (isCancelled()) return;
        onResult(entry.url, ok);
      } finally {
        hostActive.set(host, Math.max(0, (hostActive.get(host) ?? 1) - 1));
        wakeAll();
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, entries.length) }, worker)
  );
}

function isHlsUrl(url: string): boolean {
  return /\.m3u8?(\?|$)/i.test(url);
}

/**
 * Attach a stream to a <video> element for playback. HLS goes through
 * hls.js (direct fetch — CORS-blocked streams fail, by design); other
 * formats use the native src. Returns a cleanup function.
 */
export function attachStream(
  video: HTMLVideoElement,
  url: string,
  options: {
    lowestQuality?: boolean;
    onFatalError?: (message: string) => void;
    /** User-added channels may use LAN hosts; catalog channels may not. */
    allowPrivateHosts?: boolean;
  } = {}
): () => void {
  const allowPrivateHosts = options.allowPrivateHosts === true;
  if (!isStreamUrlAllowed(url, allowPrivateHosts)) {
    // Only http(s) streams may reach the player, whatever the state
    // file says; catalog channels additionally stay off the LAN.
    options.onFatalError?.('network');
    return () => {};
  }
  if (isHlsUrl(url) && Hls.isSupported()) {
    const guardUrl = (candidate: string): void => {
      if (!isStreamUrlAllowed(candidate, allowPrivateHosts)) {
        throw new Error('Stream URL blocked by policy');
      }
    };
    const hls = new Hls({
      enableWorker: true,
      capLevelToPlayerSize: true,
      startLevel: options.lowestQuality ? 0 : -1,
      maxBufferLength: options.lowestQuality ? 10 : 30,
      // Feature lockdown (H4): Foldex plays plain live streams. DRM,
      // ad interstitials, content steering, subtitles/captions and
      // metadata tracks only widen the attack surface of untrusted
      // playlists, so they stay off.
      emeEnabled: false,
      enableInterstitialPlayback: false,
      enableWebVTT: false,
      enableCEA708Captions: false,
      enableID3MetadataCues: false,
      enableEmsgMetadataCues: false,
      enableEmsgKLVMetadata: false,
      // Every sub-resource (variant playlists, segments, keys) is
      // policy-checked before it loads; the main process re-checks
      // at the session level as the authoritative guard.
      fetchSetup: (context, initParams) => {
        guardUrl(context.url);
        return new Request(context.url, initParams);
      },
      xhrSetup: (_xhr, xhrUrl) => {
        guardUrl(xhrUrl);
      },
    });
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      try {
        hls.subtitleDisplay = false;
        hls.subtitleTrack = -1;
      } catch {
        /* ignore */
      }
    });
    hls.on(Hls.Events.ERROR, (_event, data) => {
      if (data.fatal) {
        options.onFatalError?.(
          data.type === Hls.ErrorTypes.NETWORK_ERROR
            ? 'network'
            : data.type === Hls.ErrorTypes.MEDIA_ERROR
              ? 'media'
              : 'unknown'
        );
      }
    });
    hls.loadSource(url);
    hls.attachMedia(video);
    return () => {
      try {
        hls.destroy();
      } catch {
        /* ignore */
      }
    };
  }
  video.src = url;
  const onError = () => options.onFatalError?.('network');
  video.addEventListener('error', onError);
  return () => {
    video.removeEventListener('error', onError);
    video.removeAttribute('src');
    try {
      video.load();
    } catch {
      /* ignore */
    }
  };
}

/**
 * Capture one frame from a stream as a JPEG data URL, using a hidden video
 * element at the lowest HLS variant. Resolves null when the stream can't
 * produce a frame (dead, CORS-blocked, timeout).
 */
export function captureSnapshot(
  url: string,
  timeoutMs = 12000,
  options: { allowPrivateHosts?: boolean; signal?: AbortSignal } = {}
): Promise<string | null> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.crossOrigin = 'anonymous';
    video.style.position = 'fixed';
    video.style.left = '-9999px';
    video.style.top = '-9999px';
    video.style.width = '320px';
    video.style.height = '180px';
    document.body.appendChild(video);

    let settled = false;
    let poll: ReturnType<typeof setInterval> | undefined;
    const cleanup = attachStream(video, url, {
      lowestQuality: true,
      allowPrivateHosts: options.allowPrivateHosts,
      onFatalError: () => finish(null),
    });

    if (options.signal) {
      if (options.signal.aborted) {
        finish(null);
        return;
      }
      options.signal.addEventListener('abort', () => finish(null), { once: true });
    }

    const timer = setTimeout(() => finish(null), timeoutMs);

    function finish(result: string | null) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (poll) clearInterval(poll);
      cleanup();
      try {
        video.pause();
      } catch {
        /* ignore */
      }
      video.remove();
      resolve(result);
    }

    const tryDraw = () => {
      if (settled) return;
      if (video.videoWidth === 0 || video.videoHeight === 0 || video.readyState < 2) return;
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 320;
        canvas.height = 180;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          finish(null);
          return;
        }
        // Cover-fit the frame into 16:9.
        const scale = Math.max(320 / video.videoWidth, 180 / video.videoHeight);
        const w = video.videoWidth * scale;
        const h = video.videoHeight * scale;
        ctx.drawImage(video, (320 - w) / 2, (180 - h) / 2, w, h);
        finish(canvas.toDataURL('image/jpeg', 0.72));
      } catch {
        finish(null);
      }
    };

    // Poll for a decoded frame — HLS/MSE timing varies a lot by stream.
    poll = setInterval(() => {
      if (settled) {
        if (poll) clearInterval(poll);
        return;
      }
      tryDraw();
    }, 300);
    video.addEventListener('loadeddata', () => setTimeout(tryDraw, 300));
    video.addEventListener('playing', () => setTimeout(tryDraw, 200));
    video.play().catch(() => {
      /* autoplay of muted video should succeed; loadeddata path still runs */
    });
  });
}
