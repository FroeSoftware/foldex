import Hls from 'hls.js';

/**
 * Probe one stream the same way playback would reach it: a direct renderer
 * fetch (so CORS-blocked streams count as unavailable, matching real
 * playback). Reads only the first chunk of the manifest/body.
 */
export async function probeStream(url: string, timeoutMs = 7000): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, redirect: 'follow' });
    if (!res.ok) return false;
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

/**
 * Run health probes over a queue with a small concurrency cap.
 * onResult fires per channel; returns when the queue drains or is cancelled.
 */
export async function runHealthChecks(
  urls: string[],
  onResult: (url: string, ok: boolean) => void,
  isCancelled: () => boolean,
  concurrency = 6
): Promise<void> {
  let index = 0;
  const worker = async () => {
    while (!isCancelled()) {
      const current = index++;
      if (current >= urls.length) return;
      const url = urls[current];
      const ok = await probeStream(url);
      if (isCancelled()) return;
      onResult(url, ok);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, urls.length) }, worker));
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
  } = {}
): () => void {
  if (isHlsUrl(url) && Hls.isSupported()) {
    const hls = new Hls({
      enableWorker: true,
      capLevelToPlayerSize: true,
      startLevel: options.lowestQuality ? 0 : -1,
      maxBufferLength: options.lowestQuality ? 10 : 30,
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
export function captureSnapshot(url: string, timeoutMs = 12000): Promise<string | null> {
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
      onFatalError: () => finish(null),
    });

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
