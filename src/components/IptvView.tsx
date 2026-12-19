import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Antenna,
  ChevronDown,
  Star,
  Globe,
  ListVideo,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { IptvHealthMap, LanguageCode, LibraryEntry, TabItem } from '../types';
import {
  ALL_COUNTRIES,
  countryNameForCode,
  defaultCountryForLanguage,
  groupChannelsByCountry,
  snapshotKeyForUrl,
} from '../utils/m3u';
import { attachStream, captureSnapshot } from '../utils/iptvEngine';
import { sanitizeLogoUrl } from '../utils/urlSafety';
import { useT } from '../i18n';

interface IptvViewProps {
  tab: TabItem;
  channels: LibraryEntry[];
  searchQuery: string;
  health: IptvHealthMap;
  healthProgress: { done: number; total: number } | null;
  snapshotsEnabled: boolean;
  language: LanguageCode;
  catalogLoading: boolean;
  catalogError: boolean;
  onAddDefaults: () => void;
  onRefreshCatalog: () => void;
  onAddChannelUrl: () => void;
  onAddPlaylist: () => void;
  onToggleFavorite: (item: LibraryEntry) => void;
  onDeleteChannel: (item: LibraryEntry) => void;
  onRecheckUnavailable: () => void;
  onStopHealthChecks: () => void;
  onVisibleChannelsChange: (urls: string[]) => void;
  onChannelPlayed: (item: LibraryEntry) => void;
  onPlaybackResult: (streamUrl: string, ok: boolean) => void;
}

/**
 * Cards rendered (and snapshot-captured) per lazy batch. Startup renders
 * one batch of the startup language's default country; scrolling to the
 * sentinel loads the next batch, so previews never fan out across the
 * whole catalog at app open.
 */
const BATCH_SIZE = 20;
/** Snapshot captures are once-per-app-open: at most this many tries per channel per session. */
const SNAPSHOT_MAX_ATTEMPTS = 2;
const SNAPSHOT_RETRY_BACKOFF_MS = 60_000;

interface SnapshotEntry {
  dataUrl: string;
  savedAt: number;
}

export const IptvView: React.FC<IptvViewProps> = ({
  tab,
  channels,
  searchQuery,
  health,
  healthProgress,
  snapshotsEnabled,
  language,
  catalogLoading,
  catalogError,
  onAddDefaults,
  onRefreshCatalog,
  onAddChannelUrl,
  onAddPlaylist,
  onToggleFavorite,
  onDeleteChannel,
  onRecheckUnavailable,
  onStopHealthChecks,
  onVisibleChannelsChange,
  onChannelPlayed,
  onPlaybackResult,
}) => {
  const t = useT();
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [countryMenuOpen, setCountryMenuOpen] = useState(false);
  const [iptvSearch, setIptvSearch] = useState('');
  // Start on the startup language's default country from the first render
  // (when channels are already loaded) so preview loading never fans out
  // across other countries before the selection settles.
  const [countrySelection, setCountrySelection] = useState<string>(() =>
    defaultCountryForLanguage(
      language,
      groupChannelsByCountry(channels).map((g) => g.code)
    )
  );
  const [showUnavailable, setShowUnavailable] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [groupLimits, setGroupLimits] = useState<Record<string, number>>({});
  const [snapshots, setSnapshots] = useState<Record<string, SnapshotEntry>>({});
  const [visibleIds, setVisibleIds] = useState<Set<string>>(new Set());
  const addMenuRef = useRef<HTMLDivElement>(null);
  const countryMenuRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const previewTimerRef = useRef<number | null>(null);
  const snapshotBusyRef = useRef(false);
  const snapshotsRef = useRef(snapshots);
  snapshotsRef.current = snapshots;
  const healthRef = useRef(health);
  healthRef.current = health;
  /** Per-session snapshot attempts: snapshots capture once per app open, never on a timer. */
  const snapshotAttemptsRef = useRef<Record<string, { count: number; last: number }>>({});
  /** True once the user picks a country by hand; a language change clears it. */
  const manualCountryRef = useRef(false);
  const [renderedGroupCount, setRenderedGroupCount] = useState(1);

  const isUnavailable = useCallback(
    (ch: LibraryEntry) => Boolean(ch.streamUrl && health[ch.streamUrl]?.ok === false),
    [health]
  );

  const unavailableCount = useMemo(
    () => channels.filter(isUnavailable).length,
    [channels, isUnavailable]
  );

  /** Country label in the current UI language (catalog names are English data). */
  const localizedCountryName = useCallback(
    (code: string, fallback: string) =>
      code === 'ZZ' ? t('iptv.international') : (countryNameForCode(code, language) ?? fallback),
    [language, t]
  );

  /** Countries present in this section (US → EU → rest), with counts. */
  const countryOptions = useMemo(() => {
    const pool = channels.filter((ch) => showUnavailable || !isUnavailable(ch));
    return groupChannelsByCountry(pool).map((g) => ({
      code: g.code,
      name: localizedCountryName(g.code, g.name),
      count: g.channels.length,
    }));
  }, [channels, showUnavailable, isUnavailable, localizedCountryName]);

  const countryCodesRef = useRef<string[]>([]);
  countryCodesRef.current = countryOptions.map((c) => c.code);

  /* Default country follows the UI language (English → United States).
     A manual pick wins until the language changes again. */
  useEffect(() => {
    manualCountryRef.current = false;
    setCountrySelection(defaultCountryForLanguage(language, countryCodesRef.current));
  }, [language]);

  useEffect(() => {
    if (manualCountryRef.current) {
      // Keep the manual pick while it still exists; fall back if it vanished.
      if (
        countrySelection !== ALL_COUNTRIES &&
        !countryCodesRef.current.includes(countrySelection)
      ) {
        setCountrySelection(defaultCountryForLanguage(language, countryCodesRef.current));
      }
      return;
    }
    setCountrySelection(defaultCountryForLanguage(language, countryCodesRef.current));
  }, [countryOptions]);

  const pickCountry = (code: string) => {
    manualCountryRef.current = true;
    setCountrySelection(code);
    setCountryMenuOpen(false);
  };

  const selectedCountry = countryOptions.find((c) => c.code === countrySelection);

  const visibleChannels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const localQ = iptvSearch.trim().toLowerCase();
    return channels.filter((ch) => {
      if (!showUnavailable && isUnavailable(ch)) return false;
      if (countrySelection !== ALL_COUNTRIES) {
        const code = (ch.countryCode ?? '').toUpperCase() || 'ZZ';
        if (code !== countrySelection) return false;
      }
      if (q && !ch.title.toLowerCase().includes(q)) return false;
      if (localQ && !ch.title.toLowerCase().includes(localQ)) return false;
      return true;
    });
  }, [channels, searchQuery, iptvSearch, countrySelection, showUnavailable, isUnavailable]);

  /* Any filter change restarts lazy loading from the top: one group,
     one batch, scrolled back to the start. */
  useEffect(() => {
    setRenderedGroupCount(1);
    setGroupLimits({});
    scrollRef.current?.scrollTo({ top: 0 });
  }, [tab.id, searchQuery, iptvSearch, countrySelection, showUnavailable]);

  const groups = useMemo(
    () =>
      groupChannelsByCountry(
        visibleChannels.map((ch) => ({
          ...ch,
          countryName: ch.countryName ?? undefined,
        }))
      ),
    [visibleChannels]
  );

  /* --- Add Item menu outside-click --- */
  useEffect(() => {
    if (!addMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (addMenuRef.current && !addMenuRef.current.contains(e.target as Node)) {
        setAddMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [addMenuOpen]);

  /* --- Country menu outside-click --- */
  useEffect(() => {
    if (!countryMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (countryMenuRef.current && !countryMenuRef.current.contains(e.target as Node)) {
        setCountryMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [countryMenuOpen]);

  /* --- Visibility tracking for snapshots + chunk sentinels --- */
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    const observer = new IntersectionObserver(
      (entries) => {
        setVisibleIds((prev) => {
          const next = new Set(prev);
          let changed = false;
          for (const entry of entries) {
            const id = (entry.target as HTMLElement).dataset.channelId;
            if (!id) continue;
            if (entry.isIntersecting && !next.has(id)) {
              next.add(id);
              changed = true;
            } else if (!entry.isIntersecting && next.has(id)) {
              next.delete(id);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const el = entry.target as HTMLElement;
          const code = el.dataset.sentinelCode;
          if (code) {
            setGroupLimits((prev) => ({
              ...prev,
              [code]: (prev[code] ?? BATCH_SIZE) + BATCH_SIZE,
            }));
          }
          if (el.dataset.groupSentinel) {
            setRenderedGroupCount((prev) => prev + 1);
          }
        }
      },
      { root, rootMargin: '240px' }
    );
    root
      .querySelectorAll('[data-channel-id], [data-sentinel-code], [data-group-sentinel]')
      .forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [groups, groupLimits, renderedGroupCount]);

  /* Report which channels are on screen (drives 'visible' health mode). */
  useEffect(() => {
    const urls = channels
      .filter((c) => visibleIds.has(c.id) && c.streamUrl)
      .map((c) => c.streamUrl as string);
    onVisibleChannelsChange(urls);
  }, [visibleIds, channels, onVisibleChannelsChange]);

  /* --- Load stored snapshots for visible cards --- */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      for (const id of visibleIds) {
        if (cancelled) return;
        const ch = channels.find((c) => c.id === id);
        if (!ch?.streamUrl) continue;
        const key = snapshotKeyForUrl(ch.streamUrl);
        if (snapshotsRef.current[key]) continue;
        const res = await window.nassau?.getSnapshot(key);
        if (!cancelled && res?.ok && res.dataUrl) {
          setSnapshots((prev) =>
            prev[key] ? prev : { ...prev, [key]: { dataUrl: res.dataUrl as string, savedAt: res.savedAt ?? 0 } }
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [visibleIds, channels]);

  /* --- Snapshot capture: once per app open, never on a timer ---
     Stored snapshots from earlier sessions show immediately; each visible
     channel is refreshed a single time this session as it comes into view.
     A failed capture may retry once after a backoff (still bounded).
     Scope: candidates come only from the filtered list on screen (the
     selected country / search), and only once the country selection has
     settled on the startup default or a manual pick — so at app open,
     captures cover just the first batch of the default country and grow
     batch by batch as the user scrolls. Other countries capture nothing
     until the user actually views them. */
  useEffect(() => {
    if (!snapshotsEnabled) return;
    const selectionSettled =
      manualCountryRef.current ||
      countrySelection ===
        defaultCountryForLanguage(language, countryCodesRef.current);
    if (!selectionSettled) return;
    let cancelled = false;
    const abort = new AbortController();
    const processQueue = async () => {
      if (snapshotBusyRef.current) return;
      snapshotBusyRef.current = true;
      try {
        while (!cancelled) {
          const now = Date.now();
          const candidate = visibleChannels.find((ch) => {
            if (!ch.streamUrl || !visibleIds.has(ch.id)) return false;
            if (healthRef.current[ch.streamUrl]?.ok === false) return false;
            const key = snapshotKeyForUrl(ch.streamUrl);
            const attempt = snapshotAttemptsRef.current[key];
            if (!attempt) return true;
            return (
              attempt.count < SNAPSHOT_MAX_ATTEMPTS &&
              now - attempt.last > SNAPSHOT_RETRY_BACKOFF_MS
            );
          });
          if (!candidate?.streamUrl) break;
          const url = candidate.streamUrl;
          const key = snapshotKeyForUrl(url);
          const dataUrl = await captureSnapshot(url, 12000, {
            allowPrivateHosts: candidate.channelOrigin === 'user',
            signal: abort.signal,
          });
          if (cancelled) break;
          if (dataUrl) {
            // Done for this session — no periodic re-capture.
            snapshotAttemptsRef.current[key] = { count: SNAPSHOT_MAX_ATTEMPTS, last: Date.now() };
            const res = await window.nassau?.saveSnapshot(key, dataUrl);
            setSnapshots((prev) => ({
              ...prev,
              [key]: { dataUrl, savedAt: res?.savedAt ?? Date.now() },
            }));
            onPlaybackResult(url, true);
          } else {
            const prev = snapshotAttemptsRef.current[key];
            snapshotAttemptsRef.current[key] = {
              count: (prev?.count ?? 0) + 1,
              last: Date.now(),
            };
          }
        }
      } finally {
        snapshotBusyRef.current = false;
      }
    };
    void processQueue();
    return () => {
      cancelled = true;
      abort.abort();
    };
  }, [visibleChannels, visibleIds, snapshotsEnabled, onPlaybackResult, countrySelection, language]);

  const previewCapTimerRef = useRef<number | null>(null);

  const startPreview = (id: string) => {
    if (previewTimerRef.current) window.clearTimeout(previewTimerRef.current);
    previewTimerRef.current = window.setTimeout(() => {
      setPreviewId(id);
      // A preview is a glance, not a stream: stop it after a minute
      // even if the pointer never moves (L5).
      if (previewCapTimerRef.current) window.clearTimeout(previewCapTimerRef.current);
      previewCapTimerRef.current = window.setTimeout(() => setPreviewId(null), 60_000);
    }, 350);
  };

  const stopPreview = () => {
    if (previewTimerRef.current) window.clearTimeout(previewTimerRef.current);
    if (previewCapTimerRef.current) window.clearTimeout(previewCapTimerRef.current);
    setPreviewId(null);
  };

  /* A hover preview must not keep streaming after alt-tab: stop it when
     the window loses focus or the page is hidden. */
  useEffect(() => {
    const stop = () => stopPreview();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') stopPreview();
    };
    window.addEventListener('blur', stop);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('blur', stop);
      document.removeEventListener('visibilitychange', onVisibility);
    };
    // stopPreview only touches refs and setState, both stable.
  }, []);

  /** Playback opens in its own window; this window stays browsable. */
  const openPlayer = (ch: LibraryEntry) => {
    stopPreview();
    onChannelPlayed(ch);
    if (!ch.streamUrl) return;
    void window.nassau?.openPlayer({
      streamUrl: ch.streamUrl,
      title: ch.title,
      subtitle: [ch.countryName, ch.category].filter(Boolean).join(' • ') || undefined,
      language,
      allowPrivateHosts: ch.channelOrigin === 'user',
    });
  };

  const formatSnapshotTime = (savedAt: number) =>
    new Date(savedAt).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' });

  const isEmpty = channels.length === 0;

  return (
    <main className="viewer-area">
      <div className="viewer-toolbar">
        <div className="breadcrumbs">
          <span className="crumb-btn current">{tab.name}</span>
          <span className="iptv-count-label">
            {t('iptv.channelCount', { count: visibleChannels.length })}
          </span>
          {searchQuery.trim() && (
            <span className="search-chip">{t('grid.filtered', { query: searchQuery.trim() })}</span>
          )}
        </div>

        <div className="viewer-actions iptv-toolbar-actions">
          <div className="search-box iptv-search-box">
            <Search size={15} className="search-icon" />
            <input
              type="text"
              value={iptvSearch}
              onChange={(e) => setIptvSearch(e.target.value)}
              placeholder={t('iptv.searchPlaceholder')}
              aria-label={t('iptv.searchPlaceholder')}
            />
            {iptvSearch && (
              <button
                type="button"
                className="search-clear"
                onClick={() => setIptvSearch('')}
                aria-label={t('common.clear')}
              >
                <X size={13} />
              </button>
            )}
          </div>

          <div className="add-item-menu-wrap" ref={countryMenuRef}>
            <button
              type="button"
              className="toolbar-btn iptv-country-btn"
              onClick={() => setCountryMenuOpen((v) => !v)}
              aria-haspopup="menu"
              aria-expanded={countryMenuOpen}
              aria-label={t('iptv.countryMenuLabel')}
            >
              <Globe size={15} />
              <span>
                {countrySelection === ALL_COUNTRIES
                  ? t('iptv.allCountries')
                  : (selectedCountry?.name ?? t('iptv.allCountries'))}
              </span>
              <ChevronDown size={14} />
            </button>
            {countryMenuOpen && (
              <div
                className="menu-dropdown iptv-country-dropdown"
                role="menu"
                aria-label={t('iptv.countryMenuLabel')}
              >
                <button
                  type="button"
                  className={`dropdown-item ${countrySelection === ALL_COUNTRIES ? 'selected' : ''}`}
                  onClick={() => pickCountry(ALL_COUNTRIES)}
                >
                  <Globe size={15} />
                  <span>{t('iptv.allCountries')}</span>
                  <span className="iptv-country-count">
                    {countryOptions.reduce((sum, c) => sum + c.count, 0)}
                  </span>
                </button>
                <div className="dropdown-sep" />
                {countryOptions.map((c) => (
                  <button
                    key={c.code}
                    type="button"
                    className={`dropdown-item ${countrySelection === c.code ? 'selected' : ''}`}
                    onClick={() => pickCountry(c.code)}
                  >
                    <span>{c.name}</span>
                    <span className="iptv-country-count">{c.count}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            className="toolbar-btn"
            onClick={onRefreshCatalog}
            disabled={catalogLoading}
            title={t('iptv.refreshCatalog')}
          >
            <RefreshCw size={15} className={catalogLoading ? 'spin-icon' : ''} />
            <span>{t('iptv.refreshCatalog')}</span>
          </button>
          <div className="add-item-menu-wrap" ref={addMenuRef}>
            <button
              type="button"
              className="toolbar-btn primary"
              onClick={() => setAddMenuOpen((v) => !v)}
              aria-haspopup="menu"
              aria-expanded={addMenuOpen}
            >
              <Plus size={15} />
              <span>{t('grid.addItem')}</span>
            </button>
            {addMenuOpen && (
              <div className="menu-dropdown add-item-dropdown" role="menu" aria-label={t('iptv.addItemMenuLabel')}>
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    setAddMenuOpen(false);
                    onAddChannelUrl();
                  }}
                >
                  <Antenna size={15} />
                  <span>{t('iptv.addUrl')}</span>
                </button>
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    setAddMenuOpen(false);
                    onAddPlaylist();
                  }}
                >
                  <ListVideo size={15} />
                  <span>{t('iptv.addPlaylist')}</span>
                </button>
                <div className="dropdown-sep" />
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    setAddMenuOpen(false);
                    onAddDefaults();
                  }}
                >
                  <Plus size={15} />
                  <span>{t('iptv.addDefaults')}</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {(healthProgress || unavailableCount > 0) && (
        <div className="iptv-status-bar">
          {healthProgress ? (
            <span>
              {t('iptv.checking', { done: healthProgress.done, total: healthProgress.total })}
            </span>
          ) : (
            <span>{t('iptv.unavailableHidden', { count: unavailableCount })}</span>
          )}
          <span className="iptv-status-actions">
            {healthProgress && (
              <button
                type="button"
                className="ubuntu-btn small-link-btn"
                onClick={onStopHealthChecks}
              >
                {t('iptv.stopChecks')}
              </button>
            )}
            <button
              type="button"
              className="ubuntu-btn small-link-btn"
              onClick={() => setShowUnavailable((v) => !v)}
            >
              {showUnavailable ? t('iptv.hideUnavailable') : t('iptv.showUnavailable')}
            </button>
            <button
              type="button"
              className="ubuntu-btn small-link-btn"
              onClick={onRecheckUnavailable}
            >
              {t('iptv.recheckUnavailable')}
            </button>
          </span>
        </div>
      )}

      {catalogLoading && isEmpty ? (
        <div className="empty-state">
          <Antenna size={44} className="empty-icon" />
          <h3>{t('iptv.loadingCatalog')}</h3>
        </div>
      ) : isEmpty ? (
        <div className="empty-state">
          <Antenna size={44} className="empty-icon" />
          <h3>{t('iptv.emptyTitle', { name: tab.name })}</h3>
          <p>{catalogError ? t('iptv.catalogFailed') : t('iptv.emptyHelp')}</p>
          <div className="empty-cta-row">
            <button type="button" className="toolbar-btn primary" onClick={onAddDefaults}>
              <Plus size={15} />
              <span>{t('iptv.addDefaults')}</span>
            </button>
            <button type="button" className="toolbar-btn" onClick={onAddChannelUrl}>
              <Antenna size={15} />
              <span>{t('iptv.addUrl')}</span>
            </button>
          </div>
          <p className="form-hint">{t('iptv.catalogSource')}</p>
        </div>
      ) : visibleChannels.length === 0 ? (
        <div className="empty-state">
          <Antenna size={44} className="empty-icon" />
          <h3>{t('iptv.noMatches')}</h3>
          <p>{t('grid.tryClearingSearch')}</p>
        </div>
      ) : (
        <div className="viewer-scroll" ref={scrollRef}>
          {groups.slice(0, renderedGroupCount).map((group) => {
            const limit = groupLimits[group.code] ?? BATCH_SIZE;
            const shown = group.channels.slice(0, limit);
            const remaining = group.channels.length - shown.length;
            return (
              <section key={group.code} className="grid-section">
                <div className="section-heading iptv-country-heading">
                  {localizedCountryName(group.code, group.name)}
                  <span className="iptv-group-count">{group.channels.length}</span>
                </div>
                <div className="channel-grid">
                  {shown.map((ch) => (
                    <ChannelCard
                      key={ch.id}
                      channel={ch}
                      unavailable={isUnavailable(ch)}
                      snapshot={
                        snapshotsEnabled && ch.streamUrl
                          ? snapshots[snapshotKeyForUrl(ch.streamUrl)]
                          : undefined
                      }
                      snapshotTimeLabel={
                        snapshotsEnabled &&
                        ch.streamUrl &&
                        snapshots[snapshotKeyForUrl(ch.streamUrl)]?.dataUrl
                          ? t('iptv.snapshotAt', {
                              time: formatSnapshotTime(
                                snapshots[snapshotKeyForUrl(ch.streamUrl)].savedAt
                              ),
                            })
                          : undefined
                      }
                      previewing={previewId === ch.id}
                      onHoverStart={() => startPreview(ch.id)}
                      onHoverEnd={stopPreview}
                      onOpen={() => openPlayer(ch)}
                      onToggleFavorite={() => onToggleFavorite(ch)}
                      onDelete={() => onDeleteChannel(ch)}
                      onPlaybackResult={onPlaybackResult}
                    />
                  ))}
                </div>
                {remaining > 0 && (
                  <>
                    <div data-sentinel-code={group.code} className="iptv-sentinel" />
                    <button
                      type="button"
                      className="ubuntu-btn iptv-show-more"
                      onClick={() =>
                        setGroupLimits((prev) => ({ ...prev, [group.code]: limit + BATCH_SIZE }))
                      }
                    >
                      {t('iptv.showMore', { count: remaining })}
                    </button>
                  </>
                )}
              </section>
            );
          })}
          {renderedGroupCount < groups.length && (
            <div data-group-sentinel="1" className="iptv-sentinel" />
          )}
        </div>
      )}
    </main>
  );
};

/* --- Channel card with hover preview --- */

interface ChannelCardProps {
  channel: LibraryEntry;
  unavailable: boolean;
  snapshot?: SnapshotEntry;
  snapshotTimeLabel?: string;
  previewing: boolean;
  onHoverStart: () => void;
  onHoverEnd: () => void;
  onOpen: () => void;
  onToggleFavorite: () => void;
  onDelete: () => void;
  onPlaybackResult: (streamUrl: string, ok: boolean) => void;
}

const ChannelCard: React.FC<ChannelCardProps> = ({
  channel,
  unavailable,
  snapshot,
  snapshotTimeLabel,
  previewing,
  onHoverStart,
  onHoverEnd,
  onOpen,
  onToggleFavorite,
  onDelete,
  onPlaybackResult,
}) => {
  const t = useT();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [previewLive, setPreviewLive] = useState(false);

  useEffect(() => {
    if (!previewing || !channel.streamUrl) {
      setPreviewLive(false);
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    const cleanup = attachStream(video, channel.streamUrl, {
      lowestQuality: true,
      allowPrivateHosts: channel.channelOrigin === 'user',
      onFatalError: () => {
        if (channel.streamUrl) onPlaybackResult(channel.streamUrl, false);
        setPreviewLive(false);
      },
    });
    const onPlaying = () => {
      setPreviewLive(true);
      if (channel.streamUrl) onPlaybackResult(channel.streamUrl, true);
    };
    video.addEventListener('playing', onPlaying);
    video.play().catch(() => {});
    return () => {
      video.removeEventListener('playing', onPlaying);
      cleanup();
      setPreviewLive(false);
    };
  }, [previewing, channel.streamUrl, channel.channelOrigin, onPlaybackResult]);

  const streamHost = (() => {
    try {
      return channel.streamUrl ? new URL(channel.streamUrl).hostname : '';
    } catch {
      return '';
    }
  })();
  const subtitle = [channel.countryName, channel.category, streamHost]
    .filter(Boolean)
    .join(' • ');
  // Defense in depth for state files written before logo validation:
  // only http(s)/data:image logos ever render.
  const safeLogoUrl = sanitizeLogoUrl(channel.logoUrl);

  return (
    <div
      className={`media-card channel-card ${unavailable ? 'is-unavailable' : ''}`}
      data-channel-id={channel.id}
      tabIndex={0}
      role="button"
      aria-label={`${t('iptv.watchChannel')}: ${channel.title}`}
      onMouseEnter={onHoverStart}
      onMouseLeave={onHoverEnd}
      onFocus={onHoverStart}
      onBlur={onHoverEnd}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onOpen();
      }}
    >
      <div className="card-artwork channel-artwork">
        {snapshot?.dataUrl ? (
          <img src={snapshot.dataUrl} alt="" />
        ) : safeLogoUrl ? (
          <div className="channel-logo-backdrop">
            <img
              src={safeLogoUrl}
              alt=""
              className="channel-logo-big"
              loading="lazy"
              referrerPolicy="no-referrer"
            />
          </div>
        ) : (
          <div className="cover-fallback channel-fallback">
            <Antenna size={26} />
          </div>
        )}

        {previewing && (
          <video
            ref={videoRef}
            className={`channel-preview-video ${previewLive ? 'is-live' : ''}`}
            muted
            playsInline
            autoPlay
          />
        )}

        <span className="channel-live-badge">{t('iptv.live')}</span>
        {channel.favorite && (
          <span className="channel-favorite-badge" aria-hidden="true">
            <Star size={13} fill="#facc15" />
          </span>
        )}
        {previewing && (
          <span className="channel-preview-pill">
            {previewLive ? `▶ ${t('iptv.livePreview')}` : t('iptv.playerConnecting')}
          </span>
        )}
        {snapshotTimeLabel && !previewing && (
          <span className="channel-snapshot-label">{snapshotTimeLabel}</span>
        )}
        {snapshot?.dataUrl && safeLogoUrl && (
          <img
            src={safeLogoUrl}
            alt=""
            className="channel-logo-chip"
            loading="lazy"
            referrerPolicy="no-referrer"
          />
        )}
        {unavailable && (
          <span className="channel-unavailable-badge">{t('iptv.unavailableBadge')}</span>
        )}

        <div className="card-hover-tools">
          <button
            type="button"
            className="card-mini-btn play"
            title={t('iptv.watchChannel')}
            onClick={(e) => {
              e.stopPropagation();
              onOpen();
            }}
          >
            <Play size={14} />
          </button>
          <button
            type="button"
            className={`card-mini-btn favorite-btn ${channel.favorite ? 'is-favorite' : ''}`}
            title={channel.favorite ? t('iptv.unfavorite') : t('iptv.favorite')}
            aria-pressed={channel.favorite === true}
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite();
            }}
          >
            <Star size={14} fill={channel.favorite ? '#facc15' : 'none'} />
          </button>
          <button
            type="button"
            className="card-mini-btn danger"
            title={t('iptv.deleteChannel')}
            onClick={(e) => {
              e.stopPropagation();
              onDelete();
            }}
          >
            <Trash2 size={14} />
          </button>
        </div>
      </div>
      <div className="card-meta">
        <div className="card-title">{channel.title}</div>
        <div className="card-sub">{subtitle || t('source.channel')}</div>
      </div>
    </div>
  );
};
