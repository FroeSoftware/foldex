import React, { useEffect, useRef } from 'react';
import { ArrowLeft, ArrowRight, Globe, Loader2, Plus } from 'lucide-react';
import { WebBookmark, WebNavState } from '../types';
import { useT } from '../i18n';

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
 * toolbar (back / forward / loading) above it. There is deliberately
 * no address bar — bookmarks are the only way in.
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
