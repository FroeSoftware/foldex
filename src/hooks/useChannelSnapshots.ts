import { useEffect, useRef, useState } from 'react';
import { IptvHealthMap, LibraryEntry } from '../types';
import { snapshotKeyForUrl } from '../utils/m3u';

export interface SnapshotEntry {
  dataUrl: string;
  savedAt: number;
}

/** Snapshot captures are once-per-app-open: at most this many tries per channel per session. */
const SNAPSHOT_MAX_ATTEMPTS = 2;
const SNAPSHOT_RETRY_BACKOFF_MS = 60_000;

/**
 * Per-session capture attempts, shared across desktop and TV mode
 * (module-level) so switching modes never re-captures a channel
 * this app-open already refreshed.
 */
const snapshotAttempts = new Map<string, { count: number; last: number }>();

interface UseChannelSnapshotsOptions {
  /**
   * Capture switch (Settings → channel snapshots, plus any
   * caller-side settling gate). Stored snapshots load regardless.
   */
  captureEnabled: boolean;
  /** Stream health: known-dead channels are never captured. */
  health: IptvHealthMap;
  onPlaybackResult: (streamUrl: string, ok: boolean) => void;
}

/**
 * Stored-snapshot loading + once-per-app-open capture for the
 * candidate channels the caller currently shows. Desktop passes
 * its visible batch; TV mode passes its windowed rendered cards.
 * Stored snapshots from earlier sessions show immediately; each
 * candidate is refreshed a single time this session, sequentially,
 * with one bounded retry after a backoff.
 */
export function useChannelSnapshots(
  candidates: LibraryEntry[],
  { captureEnabled, health, onPlaybackResult }: UseChannelSnapshotsOptions
): Record<string, SnapshotEntry> {
  const [snapshots, setSnapshots] = useState<Record<string, SnapshotEntry>>({});
  const snapshotsRef = useRef(snapshots);
  snapshotsRef.current = snapshots;
  const healthRef = useRef(health);
  healthRef.current = health;
  const busyRef = useRef(false);
  const candidatesKey = candidates.map((c) => c.id).join(',');

  /* --- Load stored snapshots for candidates --- */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      for (const ch of candidates) {
        if (cancelled) return;
        if (!ch.streamUrl) continue;
        const key = snapshotKeyForUrl(ch.streamUrl);
        if (snapshotsRef.current[key]) continue;
        const res = await window.nassau?.getSnapshot(key);
        if (!cancelled && res?.ok && res.dataUrl) {
          setSnapshots((prev) =>
            prev[key]
              ? prev
              : { ...prev, [key]: { dataUrl: res.dataUrl as string, savedAt: res.savedAt ?? 0 } }
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // candidatesKey stands in for the candidate list identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidatesKey]);

  /* --- Capture: once per app open, never on a timer --- */
  useEffect(() => {
    if (!captureEnabled) return;
    let cancelled = false;
    const processQueue = async () => {
      if (busyRef.current) return;
      busyRef.current = true;
      try {
        while (!cancelled) {
          const now = Date.now();
          const candidate = candidates.find((ch) => {
            if (!ch.streamUrl) return false;
            if (healthRef.current[ch.streamUrl]?.ok === false) return false;
            const key = snapshotKeyForUrl(ch.streamUrl);
            const attempt = snapshotAttempts.get(key);
            if (!attempt) return true;
            return (
              attempt.count < SNAPSHOT_MAX_ATTEMPTS &&
              now - attempt.last > SNAPSHOT_RETRY_BACKOFF_MS
            );
          });
          if (!candidate?.streamUrl) break;
          const url = candidate.streamUrl;
          const key = snapshotKeyForUrl(url);
          // Capture decodes in the isolated preview view (audit
          // A3); main resolves the stream from the channel id.
          const captured = await window.nassau
            ?.captureSnapshot(candidate.id)
            .catch(() => undefined);
          const dataUrl =
            captured?.status === 'live' ? captured.dataUrl ?? null : null;
          if (cancelled) break;
          if (dataUrl) {
            // Done for this session — no periodic re-capture.
            snapshotAttempts.set(key, { count: SNAPSHOT_MAX_ATTEMPTS, last: Date.now() });
            const res = await window.nassau?.saveSnapshot(key, dataUrl);
            setSnapshots((prev) => ({
              ...prev,
              [key]: { dataUrl, savedAt: res?.savedAt ?? Date.now() },
            }));
            onPlaybackResult(url, true);
          } else {
            const prev = snapshotAttempts.get(key);
            snapshotAttempts.set(key, {
              count: (prev?.count ?? 0) + 1,
              last: Date.now(),
            });
          }
        }
      } finally {
        busyRef.current = false;
      }
    };
    void processQueue();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidatesKey, captureEnabled, onPlaybackResult]);

  return snapshots;
}
