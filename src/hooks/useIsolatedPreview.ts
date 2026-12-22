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
  onResult: (ok: boolean) => void,
  onPointerGone?: () => void
): { artRef: React.MutableRefObject<HTMLElement | null>; live: boolean } {
  const artRef = useRef<HTMLElement | null>(null);
  const [live, setLive] = useState(false);
  const resultRef = useRef(onResult);
  resultRef.current = onResult;
  const pointerGoneRef = useRef(onPointerGone);
  pointerGoneRef.current = onPointerGone;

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
    /* Couch-test fix (white-flash loop): the native preview view
       overlays the card and steals the pointer, so the card sees
       mouseleave the moment the preview appears; stopping then
       re-fires mouseenter and the cycle repeats. Cards therefore
       ignore leaves with no DOM relatedTarget (the overlay took
       the pointer). Real departures are caught here instead:
       pointer movement anywhere outside the artwork rect (events
       only reach this renderer when the pointer is NOT over the
       native view), or the pointer leaving the window. */
    const onMouseMove = (event: MouseEvent) => {
      const el = artRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const margin = 6;
      if (
        event.clientX < rect.left - margin ||
        event.clientX > rect.right + margin ||
        event.clientY < rect.top - margin ||
        event.clientY > rect.bottom + margin
      ) {
        pointerGoneRef.current?.();
      }
    };
    const onMouseOutWindow = (event: MouseEvent) => {
      // relatedTarget is also null when the native view steals
      // the pointer mid-window; only a departure at the window
      // edge counts as gone.
      if (
        !event.relatedTarget &&
        (event.clientX <= 0 ||
          event.clientY <= 0 ||
          event.clientX >= window.innerWidth ||
          event.clientY >= window.innerHeight)
      ) {
        pointerGoneRef.current?.();
      }
    };
    window.addEventListener('mousemove', onMouseMove, true);
    document.addEventListener('mouseout', onMouseOutWindow);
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
      window.removeEventListener('mousemove', onMouseMove, true);
      document.removeEventListener('mouseout', onMouseOutWindow);
      window.removeEventListener('resize', sendBounds);
      window.removeEventListener('scroll', sendBounds, true);
      observer?.disconnect();
      setLive(false);
      void bridge.previewStop();
    };
  }, [active, channelId, liveLabel, connectingLabel]);

  return { artRef, live };
}
