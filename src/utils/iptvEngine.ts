import Hls from 'hls.js';
import { isStreamUrlAllowed, parseHttpUrl } from './urlSafety';

function isHlsUrl(url: string): boolean {
  return /\.m3u8?(\?|$)/i.test(url);
}

/**
 * hls.js feature lockdown (H4/B18): Nassau plays plain live streams.
 * DRM, ad interstitials, content steering, subtitles/captions and
 * metadata tracks only widen the attack surface of untrusted
 * playlists, so they stay off. hls.js 1.7.5 has no
 * enableContentSteering flag: steering is disabled by withholding
 * its controller — mergeConfig spreads user config over defaults,
 * so an explicit undefined replaces the default controller class
 * with a falsy value and the controller is never instantiated (a
 * manifest CONTENT-STEERING tag then triggers no steering fetches
 * and no pathway switching).
 */
export const HLS_FEATURE_LOCKDOWN = {
  contentSteeringController: undefined,
  emeEnabled: false,
  enableInterstitialPlayback: false,
  enableWebVTT: false,
  enableCEA708Captions: false,
  enableID3MetadataCues: false,
  enableEmsgMetadataCues: false,
  enableEmsgKLVMetadata: false,
} as const;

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
      ...HLS_FEATURE_LOCKDOWN,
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
