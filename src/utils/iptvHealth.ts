import { isStreamUrlAllowed, parseHttpUrl } from './urlSafety';

/**
 * Stream health probes for the main renderer: network-only
 * manifest checks (no media decode). Playback/preview/capture
 * decoding lives in iptvEngine and runs only in the isolated
 * player/preview contexts (audit A3), so hls.js never loads
 * in the privileged main renderer.
 */

interface HealthCheckEntry {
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
async function probeStream(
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
