import React, { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Gamepad2,
  Pause,
  Play,
  Star,
  Trophy,
  X,
} from 'lucide-react';
import { AchievementData, LibraryEntry, WebBookmark } from '../../types';
import { useT } from '../../i18n';
import { toMediaUrl } from '../../utils/mediaUrl';
import {
  bumperCounter,
  formatPlaytime,
  isFullDetail,
  mediaRailCards,
  monthlyRecap,
  progressOf,
  truncateSummary,
  type MediaRailCardId,
} from '../../utils/detail';
import type { PlaySessionRecord } from '../../types';

/**
 * Round-3 detail pages (TV only; desktop keeps today's behavior).
 * Games + movies get the FULL page (fanart, metadata, badges,
 * media rail); music, web bookmarks, and IPTV channels get LIGHT
 * pages. Achievements/high-score rows are render-only mock data
 * in this mockup (providers need user API keys — see settings);
 * they are never persisted.
 */

export interface TvDetailProps {
  item: LibraryEntry | null;
  bookmark: WebBookmark | null;
  /** Ordered sibling ids for bumper flips (6a). */
  siblingIds: string[];
  index: number;
  /** IPTV snapshot art for the channel light page, when captured. */
  snapshotArt?: string;
  playLog?: PlaySessionRecord[];
  manualOpen: boolean;
  onFlip: (delta: -1 | 1) => void;
  onPlay: () => void;
  onOpenMenu: () => void;
  onToggleFavorite: () => void;
  onOpenSite: () => void;
  onManualOpenChange: (open: boolean) => void;
  /** Reports panel/controls overlay state so Back unwinds one layer. */
  onOverlayChange: (open: boolean) => void;
  /** Incremented by the shell when Back should close the overlay. */
  closeSignal: number;
}

/**
 * Art references render only from local paths (via nassau-media) or
 * inline data images (generated placeholders). Remote URLs from
 * state are never loaded directly (audit B19): main caches metadata
 * art and achievement icons to local files at fetch time.
 */
function artUrl(raw: string | undefined): string {
  if (!raw) return '';
  if (raw.startsWith('/')) return toMediaUrl(raw);
  if (raw.startsWith('data:image/')) return raw;
  return '';
}

export const TvDetail: React.FC<TvDetailProps> = (props) => {
  const t = useT();
  const [panel, setPanel] = useState<MediaRailCardId | null>(null);
  const [controlsOpen, setControlsOpen] = useState(false);
  const [musicPlaying, setMusicPlaying] = useState(false);
  const [installNote, setInstallNote] = useState(false);
  /* Achievements: real provider data via main (keys never reach
     the renderer). Fetched when a full detail page opens; main
     serves fresh cache/fixture data without network. */
  const [achData, setAchData] = useState<AchievementData | null>(null);
  const [achLoading, setAchLoading] = useState(false);

  useEffect(() => {
    setAchData(null);
    if (!props.item || !isFullDetail(props.item)) return;
    let cancelled = false;
    setAchLoading(true);
    void window.nassau
      ?.getAchievements(props.item.id)
      .then((res) => {
        if (!cancelled && res?.data) setAchData(res.data);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setAchLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [props.item?.id]);

  useEffect(() => {
    props.onOverlayChange(panel !== null || controlsOpen);
  }, [panel, controlsOpen, props]);

  useEffect(() => {
    if (props.closeSignal > 0) {
      setPanel(null);
      setControlsOpen(false);
    }
  }, [props.closeSignal]);

  /* Bumper flip / new item: overlays never carry across pages. */
  useEffect(() => {
    setPanel(null);
    setControlsOpen(false);
    setMusicPlaying(false);
    setInstallNote(false);
  }, [props.item?.id, props.bookmark?.id]);

  const item = props.item;
  const bookmark = props.bookmark;

  const recapLine = useMemo(() => {
    if (!item || !props.playLog) return '';
    const now = new Date();
    const recap = monthlyRecap(props.playLog, now.getFullYear(), now.getMonth() + 1);
    const mine = recap.byItem.find((r) => r.itemId === item.id);
    return mine ? formatPlaytime(mine.seconds) : '';
  }, [item, props.playLog]);

  const counter = bumperCounter(props.index, props.siblingIds.length);

  const bumperBar = (
    <div className="tv-detail-bumpers">
      <button
        type="button"
        className="tv-detail-bumper"
        data-tv-focusable="true"
        data-tv-id="detail-prev"
        aria-label={t('detail.prev')}
        onClick={() => props.onFlip(-1)}
      >
        <ChevronLeft size={30} />
      </button>
      <span className="tv-detail-counter">{counter}</span>
      <button
        type="button"
        className="tv-detail-bumper"
        data-tv-focusable="true"
        data-tv-id="detail-next"
        aria-label={t('detail.next')}
        onClick={() => props.onFlip(1)}
      >
        <ChevronRight size={30} />
      </button>
    </div>
  );

  /* --- Web bookmark light page --- */
  if (bookmark && !item) {
    const cover = bookmark.coverPath ? toMediaUrl(bookmark.coverPath) : '';
    let host = bookmark.url;
    try {
      host = new URL(bookmark.url).hostname;
    } catch {
      /* keep raw */
    }
    return (
      <div className="tv-detail tv-detail-light">
        {cover && <img className="tv-detail-backdrop" src={cover} alt="" />}
        <div className="tv-detail-scrim" />
        {bumperBar}
        <div className="tv-detail-main">
          {cover ? (
            <img className="tv-detail-cover tv-detail-cover-wide" src={cover} alt="" />
          ) : (
            <div className="tv-detail-cover tv-detail-cover-wide tv-detail-cover-empty" />
          )}
          <div className="tv-detail-info">
            <h1 className="tv-detail-title">{bookmark.title}</h1>
            <div className="tv-detail-meta">{host}</div>
            <div className="tv-detail-actions">
              <button
                type="button"
                className="tv-detail-play"
                data-tv-focusable="true"
                data-tv-id="detail-play"
                data-tv-focus-first="true"
                onClick={props.onOpenSite}
              >
                <Play size={26} /> {t('detail.open')}
              </button>
              <button
                type="button"
                className="tv-detail-menu"
                data-tv-focusable="true"
                data-tv-id="detail-menu"
                aria-label={t('detail.menu')}
                onClick={props.onOpenMenu}
              >
                •••
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!item) return null;

  const meta = item.metadata;
  const full = isFullDetail(item);
  const cover = artUrl(item.coverImage);
  const fanart = artUrl(meta?.fanartUrl);
  /* Channels backdrop their live snapshot frame; everything else
     uses fanart, falling back to the blurred cover (8a). */
  const snapshot = item.sourceType === 'channel' ? (props.snapshotArt ?? '') : '';
  const backdrop = fanart || snapshot || cover;
  const backdropBlurred = !fanart && !snapshot && Boolean(cover);
  const progress = progressOf(item);
  const playtime = formatPlaytime(item.playtimeSeconds);
  const lastPlayed = item.lastPlayedAt
    ? new Date(item.lastPlayedAt).toLocaleDateString()
    : '';

  const metaLine = [
    meta?.releaseYear ? String(meta.releaseYear) : '',
    meta?.genres?.join(', ') ?? '',
    meta?.developers?.join(', ') ?? '',
    meta?.rating ? `${t('detail.rating')} ${meta.rating}` : '',
    meta?.runtimeMinutes ? `${meta.runtimeMinutes} min` : '',
  ]
    .filter(Boolean)
    .join(' • ');

  /* Achievements/High Scores exist only where a provider does
     (Steam + emulator games); movies keep Manual/Controls only. */
  const hasProviders = item.sourceType === 'steam' || item.sourceType === 'emulator';
  const railCards = full
    ? mediaRailCards({
        manualPath: item.manualPath,
        controlsImagePath: item.controlsImagePath,
        hasAchievements: hasProviders,
        hasHighScores: hasProviders,
      })
    : [];

  const openRailCard = (card: MediaRailCardId) => {
    if (card === 'manual') {
      void window.nassau?.openManual(item.id).then((res) => {
        if (res?.ok) props.onManualOpenChange(true);
        else setPanel('manual');
      });
      return;
    }
    if (card === 'controls') {
      setControlsOpen(true);
      return;
    }
    setPanel((prev) => (prev === card ? null : card));
  };

  const railLabel = (card: MediaRailCardId): string =>
    card === 'manual'
      ? t('detail.manual')
      : card === 'controls'
        ? t('detail.controls')
        : card === 'achievements'
          ? t('detail.achievements')
          : t('detail.highScores');

  const railIcon = (card: MediaRailCardId) =>
    card === 'manual' ? (
      <BookOpen size={30} />
    ) : card === 'controls' ? (
      <Gamepad2 size={30} />
    ) : (
      <Trophy size={30} />
    );

  return (
    <div className={`tv-detail ${full ? 'tv-detail-full' : 'tv-detail-light'}`}>
      {backdrop && (
        <img
          className={`tv-detail-backdrop ${backdropBlurred ? 'is-blurred' : ''}`}
          src={backdrop}
          alt=""
        />
      )}
      <div className="tv-detail-scrim" />
      {bumperBar}

      <div className="tv-detail-main">
        {cover ? (
          <img className="tv-detail-cover" src={cover} alt="" />
        ) : props.snapshotArt ? (
          <img className="tv-detail-cover tv-detail-cover-wide" src={props.snapshotArt} alt="" />
        ) : (
          <div className="tv-detail-cover tv-detail-cover-empty" />
        )}

        <div className="tv-detail-info">
          {artUrl(meta?.logoUrl) ? (
            <img className="tv-detail-logo" src={artUrl(meta?.logoUrl)} alt={item.title} />
          ) : (
            <h1 className="tv-detail-title">{item.title}</h1>
          )}
          {metaLine && <div className="tv-detail-meta">{metaLine}</div>}
          {!metaLine && item.subtitle && <div className="tv-detail-meta">{item.subtitle}</div>}

          <div className="tv-detail-badges">
            {(full || item.progress) && (
              <span className="tv-badge">
                {progress === 'completed'
                  ? t('detail.progressCompleted')
                  : progress === 'in-progress'
                    ? t('detail.progressInProgress')
                    : t('detail.progressNotStarted')}
              </span>
            )}
            {item.favorite && (
              <span className="tv-badge tv-badge-fav">
                <Star size={16} fill="currentColor" /> {t('detail.favorite')}
              </span>
            )}
            {item.protondb && (
              <span
                className={`tv-badge tv-badge-proton tier-${item.protondb.tier}`}
                title={t('detail.protonCredit')}
              >
                ProtonDB {item.protondb.tier}
                {item.protondb.trendingTier
                  ? ` ↑ ${item.protondb.trendingTier}`
                  : ''}
              </span>
            )}
            {playtime && (
              <span className="tv-badge">
                {t('detail.timePlayed')} {playtime}
              </span>
            )}
            {lastPlayed && (
              <span className="tv-badge">
                {t('detail.lastPlayed')} {lastPlayed}
              </span>
            )}
            {recapLine && (
              <span className="tv-badge">
                {t('detail.thisMonth')} {recapLine}
              </span>
            )}
          </div>
          {item.protondb && (
            <div className="tv-detail-credit">{t('detail.protonCredit')}</div>
          )}
          {item.protondb?.tier === 'borked' && (
            <div className="tv-detail-warning" role="alert">
              {t('detail.borkedWarning')}
            </div>
          )}

          {full && meta?.summary && (
            <p className="tv-detail-summary">{truncateSummary(meta.summary)}</p>
          )}

          {item.setHealth && <div className="tv-detail-sethealth">{item.setHealth}</div>}
          {item.missingBios && (
            <div className="tv-detail-warning" role="alert">
              {t('detail.biosMissing', { file: item.missingBios })}
            </div>
          )}
          {item.missingEmulatorId && (
            <div className="tv-detail-install">
              <div className="tv-detail-install-text">
                {t('detail.installEmulator', { name: item.missingEmulatorId })}
              </div>
              <button
                type="button"
                className="tv-detail-install-btn"
                data-tv-focusable="true"
                data-tv-id="detail-install"
                onClick={() => setInstallNote(true)}
              >
                {t('detail.install')}
              </button>
              {installNote && (
                <div className="tv-detail-install-note">{t('detail.installMock')}</div>
              )}
            </div>
          )}

          <div className="tv-detail-actions">
            {item.sourceType === 'music' ? (
              <button
                type="button"
                className="tv-detail-play"
                data-tv-focusable="true"
                data-tv-id="detail-play"
                data-tv-focus-first="true"
                onClick={() => {
                  setMusicPlaying((p) => !p);
                  props.onPlay();
                }}
              >
                {musicPlaying ? <Pause size={26} /> : <Play size={26} />}{' '}
                {musicPlaying ? t('detail.pause') : t('detail.play')}
              </button>
            ) : (
              <button
                type="button"
                className="tv-detail-play"
                data-tv-focusable="true"
                data-tv-id="detail-play"
                data-tv-focus-first="true"
                onClick={props.onPlay}
              >
                <Play size={26} /> {t('detail.play')}
              </button>
            )}
            {item.sourceType === 'channel' && (
              <button
                type="button"
                className="tv-detail-menu"
                data-tv-focusable="true"
                data-tv-id="detail-favorite"
                aria-label={t('detail.favorite')}
                onClick={props.onToggleFavorite}
              >
                <Star size={24} fill={item.favorite ? 'currentColor' : 'none'} />
              </button>
            )}
            <button
              type="button"
              className="tv-detail-menu"
              data-tv-focusable="true"
              data-tv-id="detail-menu"
              aria-label={t('detail.menu')}
              onClick={props.onOpenMenu}
            >
              •••
            </button>
          </div>
          {item.sourceType === 'music' && musicPlaying && (
            <div className="tv-detail-nowplaying">{t('detail.nowPlaying')}</div>
          )}
          {props.manualOpen && (
            <div className="tv-detail-manual-hint">{t('detail.manualHint')}</div>
          )}
        </div>
      </div>

      {railCards.length > 0 && (
        <div className="tv-detail-rail" role="group" aria-label={t('detail.mediaRail')}>
          {railCards.map((card) => (
            <button
              type="button"
              key={card}
              className={`tv-detail-rail-card ${panel === card ? 'is-open' : ''}`}
              data-tv-focusable="true"
              data-tv-id={`rail-${card}`}
              onClick={() => openRailCard(card)}
            >
              {railIcon(card)}
              <span>{railLabel(card)}</span>
            </button>
          ))}
        </div>
      )}

      {panel === 'achievements' && (
        <div className="tv-detail-panel">
          <div className="tv-detail-panel-head">
            <span>{t('detail.achievements')}</span>
            {achData?.source === 'fixture' && (
              <span className="tv-detail-sample">{t('detail.fixtureData')}</span>
            )}
            <button
              type="button"
              className="tv-detail-panel-close"
              data-tv-focusable="true"
              data-tv-id="panel-close"
              aria-label={t('detail.close')}
              onClick={() => setPanel(null)}
            >
              <X size={24} />
            </button>
          </div>
          {achLoading && <p className="tv-detail-panel-note">{t('detail.achLoading')}</p>}
          {!achLoading && achData && achData.status !== 'ok' && (
            <p className="tv-detail-panel-note">
              {achData.status === 'no-key'
                ? achData.provider === 'ra'
                  ? t('detail.achNoKeyRa')
                  : t('detail.achNoKeySteam')
                : achData.status === 'no-username'
                  ? t('detail.achNoUsername')
                  : achData.status === 'no-steamid'
                    ? t('detail.achNoSteamId')
                    : achData.status === 'private'
                      ? t('detail.achPrivate')
                      : achData.status === 'no-achievements'
                        ? t('detail.achNone')
                        : achData.status === 'not-matched'
                          ? t('detail.achNotMatched')
                          : achData.status === 'unsupported-hash'
                            ? t('detail.achUnsupportedHash')
                            : t('detail.achError')}
            </p>
          )}
          {!achLoading && achData?.status === 'ok' && (
            <>
              <p className="tv-detail-panel-note">
                {t('detail.achUnlockedOf', { unlocked: achData.unlocked, total: achData.total })}
              </p>
              <div className="tv-ach-list">
                {achData.rows.slice(0, 30).map((ach) => (
                  <div className={`tv-ach-row ${ach.unlocked ? 'is-unlocked' : ''}`} key={ach.id}>
                    {artUrl(ach.iconUrl) ? (
                      <img className="tv-ach-icon" src={artUrl(ach.iconUrl)} alt="" loading="lazy" />
                    ) : (
                      <Trophy size={22} />
                    )}
                    <span className="tv-ach-name">{ach.title}</span>
                    <span className="tv-ach-desc">{ach.desc}</span>
                    <span className="tv-ach-when">
                      {ach.unlocked
                        ? ach.unlockedAt
                          ? new Date(ach.unlockedAt).toLocaleDateString()
                          : t('detail.progressCompleted')
                        : ach.globalPercent !== undefined
                          ? `${ach.globalPercent}%`
                          : ach.points
                            ? `${ach.points}`
                            : t('detail.locked')}
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {panel === 'high-scores' && (
        <div className="tv-detail-panel">
          <div className="tv-detail-panel-head">
            <span>{t('detail.highScores')}</span>
            {achData?.source === 'fixture' && (
              <span className="tv-detail-sample">{t('detail.fixtureData')}</span>
            )}
            <button
              type="button"
              className="tv-detail-panel-close"
              data-tv-focusable="true"
              data-tv-id="panel-close"
              aria-label={t('detail.close')}
              onClick={() => setPanel(null)}
            >
              <X size={24} />
            </button>
          </div>
          {achLoading && <p className="tv-detail-panel-note">{t('detail.achLoading')}</p>}
          {!achLoading && achData?.provider === 'steam' && achData.status === 'ok' && (
            <>
              <p className="tv-detail-panel-note">{t('detail.achCompletion')}</p>
              <div className="tv-score-row">
                <span className="tv-score-name">
                  {t('detail.achUnlockedOf', { unlocked: achData.unlocked, total: achData.total })}
                </span>
                <span className="tv-score-value">
                  {achData.total > 0 ? `${Math.round((achData.unlocked / achData.total) * 100)}%` : '0%'}
                </span>
              </div>
              {achData.rows
                .filter((r) => r.unlocked)
                .slice(0, 5)
                .map((r) => (
                  <div className="tv-score-row" key={r.id}>
                    <span className="tv-score-name">{r.title}</span>
                    <span className="tv-score-value">
                      {r.unlockedAt ? new Date(r.unlockedAt).toLocaleDateString() : ''}
                    </span>
                  </div>
                ))}
            </>
          )}
          {!achLoading &&
            achData?.provider === 'ra' &&
            achData.leaderboards.map((board) => (
              <div key={board.title}>
                <p className="tv-detail-panel-note">{board.title}</p>
                {board.rows.map((row) => (
                  <div className="tv-score-row" key={`${board.title}-${row.rank}`}>
                    <span className="tv-score-rank">{row.rank}</span>
                    <span className="tv-score-name">{row.name}</span>
                    <span className="tv-score-value">{row.score}</span>
                  </div>
                ))}
              </div>
            ))}
          {!achLoading && achData && achData.status !== 'ok' && (
            <p className="tv-detail-panel-note">
              {achData.status === 'no-key'
                ? achData.provider === 'ra'
                  ? t('detail.achNoKeyRa')
                  : t('detail.achNoKeySteam')
                : achData.status === 'private'
                  ? t('detail.achPrivate')
                  : achData.status === 'no-achievements'
                    ? t('detail.achNone')
                    : t('detail.achError')}
            </p>
          )}
          {!achLoading &&
            achData?.provider === 'ra' &&
            achData.status === 'ok' &&
            achData.leaderboards.length === 0 && (
              <p className="tv-detail-panel-note">{t('detail.achNone')}</p>
            )}
        </div>
      )}

      {panel === 'manual' && (
        <div className="tv-detail-panel">
          <div className="tv-detail-panel-head">
            <span>{t('detail.manual')}</span>
            <button
              type="button"
              className="tv-detail-panel-close"
              data-tv-focusable="true"
              data-tv-id="panel-close"
              aria-label={t('detail.close')}
              onClick={() => setPanel(null)}
            >
              <X size={24} />
            </button>
          </div>
          <p className="tv-detail-panel-note">{t('detail.manualMissing')}</p>
        </div>
      )}

      {controlsOpen && item.controlsImagePath && (
        <div className="tv-controls-overlay">
          <img src={artUrl(item.controlsImagePath)} alt={t('detail.controls')} />
          <button
            type="button"
            className="tv-controls-close"
            data-tv-focusable="true"
            data-tv-id="controls-close"
            data-tv-focus-first="true"
            aria-label={t('detail.close')}
            onClick={() => setControlsOpen(false)}
          >
            <X size={30} />
          </button>
        </div>
      )}
    </div>
  );
};
