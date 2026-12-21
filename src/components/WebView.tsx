import React, { useEffect, useRef } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Globe,
  Loader2,
  Lock,
  LockOpen,
  Plus,
  TriangleAlert,
} from 'lucide-react';
import { WebBookmark, WebNavState } from '../types';
import { useT } from '../i18n';
import { webHostInfo } from '../utils/webHost';

/**
 * Current host + scheme chip for the web toolbar (audit A6): lock
 * for https, open lock + warning styling for plain http, and a
 * warning when the page has moved to a different host than the
 * bookmark's. Shared by the desktop toolbar and the TV web bar.
 */
export const WebHostChip: React.FC<{
  currentUrl: string | null | undefined;
  bookmarkUrl: string | null | undefined;
}> = ({ currentUrl, bookmarkUrl }) => {
  const t = useT();
  const info = webHostInfo(currentUrl, bookmarkUrl);
  if (!info) return null;
  const warning = !info.secure || info.differentHost;
  const label = info.differentHost
    ? t('web.differentHost', { host: info.bookmarkHost })
    : info.secure
      ? t('web.secureConnection')
      : t('web.insecureConnection');
  return (
    <span
      className={`web-host-chip${warning ? ' warning' : ''}`}
      title={label}
      aria-label={`${info.host} — ${label}`}
    >
      {info.differentHost ? (
        <TriangleAlert size={13} aria-hidden />
      ) : info.secure ? (
        <Lock size={13} aria-hidden />
      ) : (
        <LockOpen size={13} aria-hidden />
      )}
      <span className="web-host-name">{info.host}</span>
      {!info.secure && <span className="web-host-scheme">http</span>}
    </span>
  );
};

interface WebViewProps {
  /** The bookmark currently loaded in the embedded view, if any. */
  bookmark: WebBookmark | null;
  navState: WebNavState | null;
  onBack: () => void;
  onForward: () => void;
  onAddBookmark: () => void;
}

/**
 * Content area for a Web tab. The site itself renders in a native
 * WebContentsView owned by the main process, laid over the
 * placeholder div below; this component reports the placeholder's
 * bounds so the native view tracks the layout, and draws the slim
 * toolbar (back / forward / current host / loading) above it. There
 * is deliberately no address bar — bookmarks are the only way in —
 * but the current host and scheme always show (audit A6), so a
 * redirect to a look-alike site cannot hide.
 */
export const WebView: React.FC<WebViewProps> = ({
  bookmark,
  navState,
  onBack,
  onForward,
  onAddBookmark,
}) => {
  const t = useT();
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!bookmark) return;
    const host = hostRef.current;
    if (!host) return;
    const report = () => {
      const rect = host.getBoundingClientRect();
      void window.nassau?.webSetBounds({
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
      });
    };
    report();
    const raf = window.requestAnimationFrame(report);
    const observer = new ResizeObserver(report);
    observer.observe(host);
    window.addEventListener('resize', report);
    return () => {
      window.cancelAnimationFrame(raf);
      observer.disconnect();
      window.removeEventListener('resize', report);
    };
  }, [bookmark?.id]);

  if (!bookmark) {
    return (
      <main className="web-content">
        <div className="web-empty">
          <Globe size={44} className="web-empty-icon" />
          <h2>{t('web.emptyTitle')}</h2>
          <p>{t('web.emptyHint')}</p>
          <button type="button" className="ubuntu-btn primary" onClick={onAddBookmark}>
            <Plus size={15} />
            <span>{t('web.addBookmark')}</span>
          </button>
        </div>
      </main>
    );
  }

  const loading = navState?.loading === true;
  const title = navState?.title || bookmark.title;

  return (
    <main className="web-content">
      <div className="web-toolbar">
        <button
          type="button"
          className="web-nav-btn"
          onClick={onBack}
          disabled={navState?.canGoBack !== true}
          title={t('web.back')}
          aria-label={t('web.back')}
        >
          <ArrowLeft size={16} />
        </button>
        <button
          type="button"
          className="web-nav-btn"
          onClick={onForward}
          disabled={navState?.canGoForward !== true}
          title={t('web.forward')}
          aria-label={t('web.forward')}
        >
          <ArrowRight size={16} />
        </button>
        <span className="web-toolbar-title" title={title}>
          {title}
        </span>
        <WebHostChip currentUrl={navState?.url} bookmarkUrl={bookmark.url} />
        {loading && (
          <span className="web-loading" role="status" aria-label={t('web.loading')}>
            <Loader2 size={15} className="spinning" />
          </span>
        )}
      </div>
      <div className="web-view-host" ref={hostRef} />
    </main>
  );
};
