import { useEffect, useRef, useState } from 'react';

/**
 * Hover/focus channel preview through the isolated preview view
 * (audit A3): the untrusted stream decodes in main's sandboxed
 * WebContentsView laid over the card artwork, never in this
 * renderer. Attach the returned ref to the artwork element; the
 * hook keeps the native view glued to its rect while active.
 */
export function useIsolatedPreview(
  active: boolean,
  channelId: string,
  liveLabel: string,
  connectingLabel: string,
  onResult: (ok: boolean) => void
): { artRef: React.MutableRefObject<HTMLElement | null>; live: boolean } {
  const artRef = useRef<HTMLElement | null>(null);
  const [live, setLive] = useState(false);
  const resultRef = useRef(onResult);
  resultRef.current = onResult;

  useEffect(() => {
    if (!active) {
      setLive(false);
      return;
    }
    const bridge = window.nassau;
    if (!bridge) return;
    let cancelled = false;

    const sendBounds = () => {
      const el = artRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      void bridge.previewSetBounds({
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
      });
    };
    sendBounds();
    window.addEventListener('resize', sendBounds);
    window.addEventListener('scroll', sendBounds, true);
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sendBounds) : null;
    if (observer && artRef.current) observer.observe(artRef.current);

    void bridge
      .previewStart({ channelId, liveLabel, connectingLabel })
      .then((result) => {
        if (cancelled) return;
        if (result.status === 'live') {
          setLive(true);
          sendBounds();
          resultRef.current(true);
        } else if (result.status === 'failed') {
          resultRef.current(false);
        }
        // superseded/stopped: another preview took over or the
        // card went away — no health verdict either way.
      })
      .catch(() => {
        if (!cancelled) resultRef.current(false);
      });

    return () => {
      cancelled = true;
      window.removeEventListener('resize', sendBounds);
      window.removeEventListener('scroll', sendBounds, true);
      observer?.disconnect();
      setLive(false);
      void bridge.previewStop();
    };
  }, [active, channelId, liveLabel, connectingLabel]);

  return { artRef, live };
}
