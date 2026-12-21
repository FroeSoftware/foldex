import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  Folder,
  Globe,
  Home,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings as SettingsIcon,
  Star,
  Tv,
} from 'lucide-react';
import iconChrome from '../../assets/icons/icon-chrome.png';
import iconClassic from '../../assets/icons/icon-classic.png';
import iconGold from '../../assets/icons/icon-gold.png';
import iconSunset from '../../assets/icons/icon-sunset.png';
import iconWhiteDark from '../../assets/icons/icon-white-dark.png';
import {
  DEFAULT_ICON_VARIANT,
  DisplaySettings,
  ICON_VARIANTS,
  IptvHealthMap,
  IconVariant,
  LanguageCode,
  LibraryEntry,
  NassauState,
  SubsectionItem,
  TabItem,
  TvRemoteCommand,
  TvRemoteStatus,
  TvSystemStatus,
  TvThemeInfo,
  TvThemeTokens,
  WebBookmark,
  WebNavState,
} from '../../types';
import { LANGUAGES, useT } from '../../i18n';
import { toMediaUrl } from '../../utils/mediaUrl';
import { snapshotKeyForUrl } from '../../utils/m3u';
import {
  TvBackAction,
  TvScreen,
  currentTvFocus,
  focusTvFirst,
  moveTvFocus,
  moveTvFocusIn,
  setTvFocus,
  tvBackAction,
  tvFocusables,
} from '../../utils/tvFocus';
import {
  TV_GRID_BATCH,
  TvOptionsTarget,
  gridBatchForSize,
  grownGridLimit,
  resolveOptionsTarget,
  shouldCloseWeb,
  shouldGrowGrid,
} from '../../utils/tvNavigation';
import { renderTabIcon } from '../TabIcon';
import { ThemePreview } from '../ThemePreview';
import {
  resolveTvTheme,
  tvChromaMode,
  tvThemeBackground,
  tvThemeCssVars,
  tvThemeLayoutKeys,
} from '../../utils/tvTheme';
import { TvThemeEditor } from './TvThemeEditor';
import { WebView } from '../WebView';
import { ConnectedGamepadInfo, GAMEPAD_LEGEND } from '../../utils/gamepad';
import { channelMatchesTvLanguage } from '../../utils/m3u';
import { attachStream } from '../../utils/iptvEngine';
import { sanitizeLogoUrlForOrigin } from '../../utils/urlSafety';
import { SnapshotEntry, useChannelSnapshots } from '../../hooks/useChannelSnapshots';
import { TvDetail } from './TvDetail';
import {
  AZ_LETTERS,
  azAvailableLetters,
  azJumpIndex,
  bumperIndex,
  formatPlaytime,
  isGamesTab,
  progressOf,
  steamAppIdOf,
} from '../../utils/detail';

const ICON_ART: Record<IconVariant, { thumb: string; labelKey: string }> = {
  chrome: { thumb: iconChrome, labelKey: 'settings.iconChrome' },
  classic: { thumb: iconClassic, labelKey: 'settings.iconClassic' },
  'white-dark': { thumb: iconWhiteDark, labelKey: 'settings.iconWhiteDark' },
  sunset: { thumb: iconSunset, labelKey: 'settings.iconSunset' },
  gold: { thumb: iconGold, labelKey: 'settings.iconGold' },
};

type OptionsTarget = TvOptionsTarget;

export interface TvShellProps {
  state: NassauState;
  /** Stream health map (snapshot capture + preview skip dead streams). */
  iptvHealth: IptvHealthMap;
  /** Stream URLs in the UI language (iptv-org index); null until loaded. */
  tvLanguageUrls: ReadonlySet<string> | null;
  onPlaybackResult: (streamUrl: string, ok: boolean) => void;
  /** Rendered channel URLs, for health probing of what TV shows. */
  onVisibleChannelsChange: (urls: string[]) => void;
  gamepads: ConnectedGamepadInfo[];
  tvRemoteStatus: TvRemoteStatus | null;
  activeWebBookmark: WebBookmark | null;
  webNav: WebNavState | null;
  /** App registers the remote-command sink here while TV mode is on. */
  navRef: React.MutableRefObject<((command: TvRemoteCommand) => void) | null>;
  onUpdateDisplay: (patch: Partial<DisplaySettings>) => void;
  onLaunchItem: (item: LibraryEntry) => void;
  onPlayChannel: (item: LibraryEntry) => void;
  onToggleFavorite: (item: LibraryEntry) => void;
  onDeleteChannel: (item: LibraryEntry) => void;
  onEditItem: (item: LibraryEntry) => void;
  onDeleteItem: (item: LibraryEntry) => void;
  onOpenSubsection: (sub: SubsectionItem) => void;
  onEditSubsection: (sub: SubsectionItem) => void;
  onDeleteSubsection: (sub: SubsectionItem) => void;
  onOpenBookmark: (bookmark: WebBookmark) => void;
  onCloseWebView: () => void;
  onRenameBookmark: (bookmark: WebBookmark) => void;
  onRemoveBookmark: (bookmark: WebBookmark) => void;
  onTvAdd: (tab: TabItem) => void;
  onTvRemoteSetEnabled: (enabled: boolean) => void;
  onTvRemoteRefreshPairing: () => void;
  onTvRemoteRevoke: (deviceId: string) => void;
  /** Round-3 detail pages: patch one item (progress, metadata cache). */
  onPatchItem: (itemId: string, patch: Partial<LibraryEntry>) => void;
}

const KEYBOARD_ROWS = [
  '1234567890',
  'QWERTYUIOP',
  'ASDFGHJKL',
  'ZXCVBNM',
];

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

export const TvShell: React.FC<TvShellProps> = (props) => {
  const { state, tvRemoteStatus } = props;
  const t = useT();
  const [screen, setScreen] = useState<TvScreen>({ kind: 'home' });
  /* Windowed section grids: rendered-card limit per list key
     ('iptv', 'iptv-favorites', 'library'), reset per screen. */
  const [gridLimits, setGridLimits] = useState<Record<string, number>>({});
  const gridTotalsRef = useRef<Record<string, number>>({});
  /* Windowing batch follows the theme's card-size preset (large
     cards render fewer per batch); set from the active theme below. */
  const gridBatchRef = useRef(TV_GRID_BATCH);
  const gridLimitFor = useCallback(
    (key: string) => gridLimits[key] ?? gridBatchRef.current,
    [gridLimits]
  );
  const growGrid = useCallback((key: string) => {
    setGridLimits((prev) => {
      const total = gridTotalsRef.current[key] ?? 0;
      const current = prev[key] ?? gridBatchRef.current;
      const next = grownGridLimit(current, total, gridBatchRef.current);
      if (next === current) return prev;
      return { ...prev, [key]: next };
    });
  }, []);
  const screenKey =
    screen.kind === 'section'
      ? `section:${screen.tabId}:${screen.subsectionId ?? ''}`
      : screen.kind;

  /* --- IPTV: language filter, snapshots, live preview ---
     TV IPTV shows only channels in the selected UI language
     (favorites always show). Rendered cards are the snapshot
     capture candidates and the health-probe set, mirroring the
     desktop visible-batch behavior. */
  const uiLanguage = state.display.language ?? 'en';
  const tvChannelsOf = useCallback(
    (tabId: string) =>
      state.items
        .filter((i) => i.tabId === tabId && i.sourceType === 'channel')
        .sort((a, b) => a.order - b.order)
        .filter((c) => channelMatchesTvLanguage(c, uiLanguage, props.tvLanguageUrls)),
    [state.items, uiLanguage, props.tvLanguageUrls]
  );
  const renderedChannels = useMemo(() => {
    const seen = new Set<string>();
    const out: LibraryEntry[] = [];
    const push = (items: LibraryEntry[]) => {
      for (const item of items) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          out.push(item);
        }
      }
    };
    if (screen.kind === 'section') {
      const tab = state.tabs.find((tb) => tb.id === screen.tabId);
      if (tab?.kind === 'iptv') {
        const channels = tvChannelsOf(tab.id);
        push(channels.filter((c) => c.favorite).slice(0, gridLimitFor('iptv-favorites')));
        push(channels.slice(0, gridLimitFor('iptv')));
      }
    } else if (screen.kind === 'home') {
      for (const tab of state.tabs) {
        if (tab.kind !== 'iptv') continue;
        const channels = tvChannelsOf(tab.id);
        const favorites = channels.filter((c) => c.favorite);
        push((favorites.length > 0 ? favorites : channels).slice(0, 10));
      }
    }
    return out;
  }, [screen, state.tabs, tvChannelsOf, gridLimitFor]);
  /* Live preview: the single focused channel card plays muted
     after a short dwell, capped, stopping on focus move, screen
     change, options sheet, or playback. Mirrors desktop, where the
     hover preview runs regardless of the snapshots setting (the
     setting gates snapshot capture/display only). */
  const [previewId, setPreviewId] = useState<string | null>(null);
  const previewTimerRef = useRef<number | null>(null);
  const previewCapRef = useRef<number | null>(null);
  const stopPreview = useCallback(() => {
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    if (previewCapRef.current !== null) {
      window.clearTimeout(previewCapRef.current);
      previewCapRef.current = null;
    }
    setPreviewId(null);
  }, []);
  const schedulePreview = useCallback(
    (item: LibraryEntry, instanceKey: string) => {
      if (!item.streamUrl) return;
      stopPreview();
      previewTimerRef.current = window.setTimeout(() => {
        setPreviewId(instanceKey);
        previewCapRef.current = window.setTimeout(stopPreview, 60_000);
      }, 350);
    },
    [stopPreview]
  );
  /* Don't capture a snapshot of the channel the preview is already
     streaming — one stream per channel at a time. */
  const previewChannelId = previewId ? previewId.slice(previewId.lastIndexOf(':') + 1) : null;
  const snapshotCandidates = previewChannelId
    ? renderedChannels.filter((c) => c.id !== previewChannelId)
    : renderedChannels;
  const snapshots = useChannelSnapshots(snapshotCandidates, {
    captureEnabled: state.display.channelSnapshots === true,
    health: props.iptvHealth,
    onPlaybackResult: props.onPlaybackResult,
  });
  useEffect(() => {
    props.onVisibleChannelsChange(
      renderedChannels
        .map((c) => c.streamUrl)
        .filter((u): u is string => Boolean(u))
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [renderedChannels]);
  useEffect(() => {
    stopPreview();
  }, [screenKey, stopPreview]);
  useEffect(() => {
    setGridLimits({});
  }, [screenKey]);
  /* After a D-pad move, grow the focused card's list when focus
     nears the rendered end (or lands on the add-card past it). */
  const maybeGrowGrid = useCallback(() => {
    const current = currentTvFocus(tvFocusables());
    if (!current) return;
    if (current.dataset.tvId === 'add-card') {
      for (const key of Object.keys(gridTotalsRef.current)) growGrid(key);
      return;
    }
    const key = current.dataset.tvGridKey;
    const index = Number(current.dataset.tvGridIndex);
    if (!key) return;
    if (shouldGrowGrid(index, gridLimitFor(key))) growGrid(key);
  }, [gridLimitFor, growGrid]);
  const [options, setOptions] = useState<OptionsTarget | null>(null);
  /** Options sheet sub-level: the Update Progress picker (5b). */
  const [optionsMode, setOptionsMode] = useState<'main' | 'progress'>('main');
  useEffect(() => {
    if (options) stopPreview();
  }, [options, stopPreview]);
  /* Connect popup: shown on TV-mode entry when no phone is paired yet
     (a paired phone goes straight in); reachable again from TV
     settings. It floats over the current screen, home included. */
  const [connectOpen, setConnectOpen] = useState(false);
  const connectRef = useRef<HTMLDivElement | null>(null);
  const optionsSheetRef = useRef<HTMLDivElement | null>(null);
  const connectDecidedRef = useRef(false);
  const connectAutoRef = useRef(false);
  const prevDeviceCountRef = useRef<number | null>(null);
  const prevPairingLockedRef = useRef(false);
  const prevControllerConnectedRef = useRef(false);
  const [justPaired, setJustPaired] = useState(false);
  const [controllerNote, setControllerNote] = useState(false);
  const controllerConnected = props.gamepads.length > 0;
  const controllerConnectedRef = useRef(controllerConnected);
  controllerConnectedRef.current = controllerConnected;
  const pairedDeviceCount = tvRemoteStatus?.devices?.length ?? null;

  /* Entry decision: a connected controller is the remote, so the
     pairing popup is skipped. Gamepads can appear only after a
     button press, so wait a short grace period on entry and keep
     listening; a pad arriving while the auto-popup is open
     dismisses it with a note. Manual Pair phone opens are never
     auto-dismissed. */
  useEffect(() => {
    if (connectDecidedRef.current || pairedDeviceCount === null) return;
    if (pairedDeviceCount > 0) {
      connectDecidedRef.current = true;
      return;
    }
    const timer = window.setTimeout(() => {
      connectDecidedRef.current = true;
      if (!controllerConnectedRef.current) {
        connectAutoRef.current = true;
        setConnectOpen(true);
      }
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [pairedDeviceCount]);

  useEffect(() => {
    const wasConnected = prevControllerConnectedRef.current;
    prevControllerConnectedRef.current = controllerConnected;
    if (!connectOpen || !controllerConnected || wasConnected || !connectAutoRef.current) {
      return;
    }
    setControllerNote(true);
    const timer = window.setTimeout(() => {
      setControllerNote(false);
      connectAutoRef.current = false;
      setConnectOpen(false);
    }, 1600);
    return () => window.clearTimeout(timer);
  }, [connectOpen, controllerConnected]);

  /* A phone pairing while the popup is open: confirm, then dismiss. */
  useEffect(() => {
    const count = tvRemoteStatus?.devices?.length ?? 0;
    const prev = prevDeviceCountRef.current;
    prevDeviceCountRef.current = count;
    if (!connectOpen || prev === null || count <= prev) return;
    setJustPaired(true);
  }, [connectOpen, tvRemoteStatus]);
  useEffect(() => {
    if (!justPaired) return;
    const timer = window.setTimeout(() => {
      connectAutoRef.current = false;
      setJustPaired(false);
      setConnectOpen(false);
    }, 1600);
    return () => window.clearTimeout(timer);
  }, [justPaired]);

  /* Bookmark covers whose file failed to load (evicted cache):
     fall back to the globe placeholder instead of a broken image. */
  const [brokenBookmarkCovers, setBrokenBookmarkCovers] = useState<Set<string>>(
    () => new Set()
  );

  /* Opening a web section grid asks main to backfill missing
     bookmark covers; results stream back into state and the cards
     re-render with real art. */
  useEffect(() => {
    if (screen.kind !== 'section') return;
    const tab = state.tabs.find((tb) => tb.id === screen.tabId);
    if (tab?.kind === 'web') void window.nassau?.requestWebCoversBackfill();
  }, [screen, state.tabs]);

  /* Main is authoritative for pairing: it accepts codes only while
     this popup is actually open. Report every visibility change and
     close pairing if TV mode unmounts with the popup up. */
  useEffect(() => {
    void window.nassau?.tvRemoteSetPairingOpen(connectOpen);
  }, [connectOpen]);
  useEffect(
    () => () => {
      void window.nassau?.tvRemoteSetPairingOpen(false);
    },
    []
  );

  /* When the 10-try lockout lands, put D-pad focus on New code. */
  useEffect(() => {
    const locked = tvRemoteStatus?.pairingLocked === true;
    const wasLocked = prevPairingLockedRef.current;
    prevPairingLockedRef.current = locked;
    if (!connectOpen || !locked || wasLocked) return;
    const raf = window.requestAnimationFrame(() => {
      const button = connectRef.current?.querySelector<HTMLElement>(
        '[data-tv-id="connect-refresh"]'
      );
      if (button) setTvFocus(button);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [connectOpen, tvRemoteStatus?.pairingLocked]);
  const [query, setQuery] = useState('');
  const [clock, setClock] = useState(() => new Date());
  /* System-control status (system mouse/volume, external player),
     polled while TV settings is open so recovery and backend
     changes show up live instead of going stale. */
  const [systemStatus, setSystemStatus] = useState<TvSystemStatus | null>(null);
  const [systemStatusLoaded, setSystemStatusLoaded] = useState(false);
  useEffect(() => {
    if (screen.kind !== 'settings') return;
    let cancelled = false;
    const refresh = () => {
      (window.nassau?.getTvSystemStatus() ?? Promise.resolve(null))
        .then((status) => {
          if (!cancelled) setSystemStatus(status);
        })
        .catch(() => {
          if (!cancelled) setSystemStatus(null);
        })
        .finally(() => {
          if (!cancelled) setSystemStatusLoaded(true);
        });
    };
    refresh();
    const timer = window.setInterval(refresh, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [screen.kind]);
  /* TV theme packs: fetched on entry, whenever the active theme id
     changes, and when TV settings opens (so packs imported on the
     desktop appear without restarting TV mode). Unknown ids resolve
     to Default in resolveTvTheme. */
  const [tvThemes, setTvThemes] = useState<TvThemeInfo[]>([]);
  const tvThemeId = state.display.tvThemeId;
  const loadTvThemes = useCallback(() => {
    (window.nassau?.themesList() ?? Promise.resolve([] as TvThemeInfo[]))
      .then((list) => {
        if (Array.isArray(list)) setTvThemes(list);
      })
      .catch(() => {
        /* keep the previous list; Default tokens still apply */
      });
  }, []);
  useEffect(() => {
    loadTvThemes();
  }, [loadTvThemes, tvThemeId]);
  useEffect(() => {
    if (screen.kind === 'settings') loadTvThemes();
  }, [loadTvThemes, screen.kind]);
  const activeTheme = resolveTvTheme(tvThemes, tvThemeId);
  /* Theme editor: a draft copy of the active theme's tokens. While
     a draft exists it drives the shell vars/background (live
     preview on the real UI); discarding it reverts the preview.
     Saving always creates a new theme in main. */
  const [editorDraft, setEditorDraft] = useState<TvThemeTokens | null>(null);
  const [editorBase, setEditorBase] = useState<TvThemeInfo | null>(null);
  const [editorBackSignal, setEditorBackSignal] = useState(0);
  const [saveName, setSaveName] = useState('');
  const [editorSaving, setEditorSaving] = useState(false);
  const [editorSaveError, setEditorSaveError] = useState<string | null>(null);
  const [editorSavedName, setEditorSavedName] = useState<string | null>(null);
  const effectiveTheme: TvThemeInfo =
    editorDraft && editorBase ? { ...editorBase, tokens: editorDraft } : activeTheme;
  const themeStyle = tvThemeCssVars(effectiveTheme) as React.CSSProperties;
  const themeBackground = tvThemeBackground(effectiveTheme, editorDraft !== null);
  gridBatchRef.current = gridBatchForSize(effectiveTheme.tokens.card.size);
  const homeLayout = effectiveTheme.tokens.home.layout;
  const sectionView = effectiveTheme.tokens.section.view;
  const backdropMode = effectiveTheme.tokens.backdrop;
  /* Focus-following presentation (hero layout + focused backdrop):
     the last focused card's title/meta/art. Focus landing on the
     rail or a toolbar keeps the previous card, so the hero never
     blanks while the user is just passing through navigation. */
  const [focusedCard, setFocusedCard] = useState<{
    title: string;
    sub: string;
    art: string;
    /** IPTV: snapshot lookup key; the snapshot frame replaces the
        logo as hero/backdrop art when one exists (see effect). */
    snapshotKey?: string;
  } | null>(null);
  const snapshotArtCacheRef = useRef<Map<string, string | null>>(new Map());
  /* Channel hero/backdrop art prefers the captured snapshot frame
     (a real 16/9 picture of the channel) over the logo: logos are
     often transparent or odd-aspect and make poor backdrops. The
     logo shows immediately; the snapshot swaps in when loaded.
     Fallback chain: snapshot -> logo -> theme background. */
  useEffect(() => {
    const key = focusedCard?.snapshotKey;
    if (!key || state.display.channelSnapshots === false) return;
    const cached = snapshotArtCacheRef.current.get(key);
    if (cached !== undefined) {
      if (cached && focusedCard.art !== cached) {
        setFocusedCard((prev) =>
          prev?.snapshotKey === key ? { ...prev, art: cached } : prev
        );
      }
      return;
    }
    let cancelled = false;
    (window.nassau?.getSnapshot(key) ?? Promise.resolve(null))
      .then((res) => {
        const dataUrl = res && typeof res === 'object' ? res.dataUrl : undefined;
        snapshotArtCacheRef.current.set(key, dataUrl ?? null);
        if (!cancelled && dataUrl) {
          setFocusedCard((prev) =>
            prev?.snapshotKey === key ? { ...prev, art: dataUrl } : prev
          );
        }
      })
      .catch(() => snapshotArtCacheRef.current.set(key, null));
    return () => {
      cancelled = true;
    };
  }, [focusedCard, state.display.channelSnapshots]);
  /* Attract/showcase (round-2 exploration): after an idle stretch
     on home/section screens, a full-screen art slideshow takes
     over; any input exits. MOCKUP NOTE: the idle delay is 12s so
     the state can be judged in a demo — a real build would use
     minutes and a settings choice. */
  const [attractOn, setAttractOn] = useState(false);
  const [attractIndex, setAttractIndex] = useState(0);
  /* Screensaver (round 3): the Showcase attract, generalized — any
     theme honors the TV-settings idle delay; Showcase keeps its
     12s demo delay when no delay is set. Any input exits. */
  const screensaverDelayMin = state.display.screensaverDelayMin ?? 0;
  const attractEnabled =
    activeTheme.tokens.attract === 'showcase' || screensaverDelayMin > 0;
  const idleDelayMs =
    screensaverDelayMin > 0 ? screensaverDelayMin * 60_000 : 12_000;
  const idleTimerRef = useRef<number | null>(null);
  const pokeIdle = useCallback(() => {
    if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current);
    idleTimerRef.current = null;
    if (!attractEnabled) return;
    const kind = screenRef.current.kind;
    if (kind !== 'home' && kind !== 'section' && kind !== 'detail') return;
    idleTimerRef.current = window.setTimeout(() => setAttractOn(true), idleDelayMs);
  }, [attractEnabled, idleDelayMs]);
  useEffect(() => {
    pokeIdle();
    return () => {
      if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current);
    };
  }, [pokeIdle, screen, focusedCard]);
  useEffect(() => {
    if (!attractOn) return;
    const timer = window.setInterval(() => setAttractIndex((i) => i + 1), 4_000);
    return () => window.clearInterval(timer);
  }, [attractOn]);
  const exitAttract = useCallback(() => {
    setAttractOn(false);
    pokeIdle();
  }, [pokeIdle]);
  const optionsReturnIdRef = useRef<string | null>(null);
  const screenRef = useRef(screen);
  screenRef.current = screen;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const connectOpenRef = useRef(connectOpen);
  connectOpenRef.current = connectOpen;

  useEffect(() => {
    const timer = window.setInterval(() => setClock(new Date()), 20_000);
    return () => window.clearInterval(timer);
  }, []);

  const tabs = state.tabs;
  const bookmarks = state.webBookmarks ?? [];

  const itemsOf = useCallback(
    (tabId: string) =>
      state.items
        .filter((i) => i.tabId === tabId)
        .sort((a, b) => a.order - b.order),
    [state.items]
  );
  const subsOf = useCallback(
    (tabId: string, parentId: string | null) =>
      state.subsections
        .filter((s) => s.tabId === tabId && (s.parentId ?? null) === parentId)
        .sort((a, b) => a.order - b.order),
    [state.subsections]
  );

  /* Recently opened reuses the existing lastOpenedAt tracking (set on
     launch/play today) — no new tracking is added for TV mode. */
  const recentItems = useMemo(
    () =>
      state.items
        .filter((i) => typeof i.lastOpenedAt === 'number')
        .sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0))
        .slice(0, 10),
    [state.items]
  );

  /* Every screen change goes through here so an open web page is
     unloaded before anything else paints — the native view would
     otherwise keep covering the new screen. Web destinations are
     the one exception: opening a bookmark replaces the view
     atomically via onOpenBookmark, so those clicks setScreen
     directly. */
  const navigate = useCallback(
    (next: TvScreen) => {
      if (
        shouldCloseWeb(
          screenRef.current,
          next,
          props.activeWebBookmark != null
        )
      ) {
        props.onCloseWebView();
      }
      /* Leaving the theme editor by any path drops the draft, so
         the live preview can never leak onto another screen. */
      if (screenRef.current.kind === 'theme-editor' && next.kind !== 'theme-editor') {
        setEditorDraft(null);
        setEditorBase(null);
        setEditorSavedName(null);
        setEditorSaveError(null);
      }
      setScreen(next);
    },
    [props]
  );

  /* --- Theme editor lifecycle --- */

  const draftFromTheme = useCallback((theme: TvThemeInfo): TvThemeTokens => {
    const tokens = JSON.parse(JSON.stringify(theme.tokens)) as TvThemeTokens;
    /* The editor authors solid/gradient backgrounds only; an image
       background forks to a solid in the base bg color. */
    if (tokens.background.kind === 'image') {
      tokens.background = { kind: 'solid', color: tokens.colors.bg, dim: tokens.background.dim };
    }
    return tokens;
  }, []);

  const openThemeEditor = useCallback(() => {
    setEditorBase(activeTheme);
    setEditorDraft(draftFromTheme(activeTheme));
    setSaveName(`${activeTheme.name} Custom`);
    setEditorSaveError(null);
    setEditorSavedName(null);
    navigate({ kind: 'theme-editor' });
  }, [activeTheme, draftFromTheme, navigate]);

  const discardThemeEditor = useCallback(() => {
    pendingFocusRef.current = 'edit-colors';
    navigate({ kind: 'settings' });
  }, [navigate]);

  const resetThemeEditor = useCallback(() => {
    if (editorBase) setEditorDraft(draftFromTheme(editorBase));
  }, [draftFromTheme, editorBase]);

  const saveThemeEditor = useCallback(async () => {
    if (!editorDraft || editorSaving) return;
    const name = saveName.trim();
    if (!name) {
      setEditorSaveError(t('tvEditor.nameEmpty'));
      return;
    }
    setEditorSaving(true);
    setEditorSaveError(null);
    try {
      const res = await window.nassau?.themesSaveCustom(name, editorDraft);
      if (res?.ok && res.themeId) {
        setEditorSavedName(res.name ?? name);
        /* Point the preview base at the saved theme so the shell
           already reports the new theme id on the confirmation. */
        setEditorBase((base) =>
          base ? { ...base, id: res.themeId as string, name: res.name ?? name, builtin: false } : base
        );
        loadTvThemes();
        props.onUpdateDisplay({ tvThemeId: res.themeId });
      } else {
        setEditorSaveError(
          `${t('tvEditor.saveError')}${res?.reason ? ` ${res.reason}` : ''}`
        );
      }
    } catch {
      setEditorSaveError(t('tvEditor.saveError'));
    } finally {
      setEditorSaving(false);
    }
  }, [editorDraft, editorSaving, loadTvThemes, props, saveName, t]);

  /* Safety net: no non-web screen may coexist with a live web view,
     whatever path set the screen. */
  useEffect(() => {
    if (screen.kind !== 'web' && props.activeWebBookmark) {
      props.onCloseWebView();
    }
  }, [screen, props]);

  const goSection = useCallback(
    (tabId: string, subsectionId: string | null) => {
      navigate({ kind: 'section', tabId, subsectionId });
    },
    [navigate]
  );

  const activateItem = useCallback(
    (item: LibraryEntry) => {
      if (item.sourceType === 'channel') props.onPlayChannel(item);
      else props.onLaunchItem(item);
    },
    [props]
  );

  /* --- Round-3 detail pages --- */
  const [manualOpen, setManualOpen] = useState(false);
  const [detailOverlayOpen, setDetailOverlayOpen] = useState(false);
  const [detailCloseSignal, setDetailCloseSignal] = useState(0);
  const [detailSiblings, setDetailSiblings] = useState<string[]>([]);
  const [detailIndex, setDetailIndex] = useState(0);
  const [chipFilter, setChipFilter] = useState<string>('all');
  const [focusedItemId, setFocusedItemId] = useState<string | null>(null);
  const pendingFocusRef = useRef<string | null>(null);
  const metadataAttemptedRef = useRef<Set<string>>(new Set());

  const detailSiblingsFor = useCallback(
    (item: LibraryEntry): string[] => {
      if (item.sourceType === 'channel') {
        return tvChannelsOf(item.tabId).map((c) => c.id);
      }
      return itemsOf(item.tabId)
        .filter((i) => i.subsectionId === item.subsectionId)
        .map((i) => i.id);
    },
    [itemsOf, tvChannelsOf]
  );

  const openDetailForItem = useCallback(
    (item: LibraryEntry) => {
      const siblings = detailSiblingsFor(item);
      const index = Math.max(0, siblings.indexOf(item.id));
      setDetailSiblings(siblings);
      setDetailIndex(index);
      setDetailOverlayOpen(false);
      const current = screenRef.current;
      navigate({
        kind: 'detail',
        itemId: item.id,
        returnTo:
          current.kind === 'detail'
            ? current.returnTo
            : current,
        returnFocusId: `item-${item.id}`,
      });
    },
    [detailSiblingsFor, navigate]
  );

  const openDetailForBookmark = useCallback(
    (bookmark: WebBookmark) => {
      const siblings = bookmarks
        .filter((b) => b.tabId === bookmark.tabId)
        .sort((a, b) => a.order - b.order)
        .map((b) => b.id);
      setDetailSiblings(siblings);
      setDetailIndex(Math.max(0, siblings.indexOf(bookmark.id)));
      setDetailOverlayOpen(false);
      const current = screenRef.current;
      navigate({
        kind: 'detail',
        bookmarkId: bookmark.id,
        returnTo: current.kind === 'detail' ? current.returnTo : current,
        returnFocusId: `bm-${bookmark.id}`,
      });
    },
    [bookmarks, navigate]
  );

  /* Bumper flip (6a): prev/next sibling on the detail page. */
  const flipDetail = useCallback(
    (delta: -1 | 1) => {
      const current = screenRef.current;
      if (current.kind !== 'detail' || detailSiblings.length === 0) return;
      const next = bumperIndex(detailIndex, delta, detailSiblings.length);
      if (next < 0) return;
      setDetailIndex(next);
      setDetailOverlayOpen(false);
      setScreen({
        ...current,
        itemId: current.bookmarkId ? undefined : detailSiblings[next],
        bookmarkId: current.bookmarkId ? detailSiblings[next] : undefined,
        returnFocusId: current.bookmarkId
          ? `bm-${detailSiblings[next]}`
          : `item-${detailSiblings[next]}`,
      });
    },
    [detailIndex, detailSiblings]
  );

  /* Store metadata: fetched once per Steam item when the detail
     page opens and cover consent is on; cached via onPatchItem
     (state validation bounds it again in main). */
  const detailItemId = screen.kind === 'detail' ? screen.itemId : undefined;
  useEffect(() => {
    if (!detailItemId) return;
    const item = state.items.find((i) => i.id === detailItemId);
    if (!item || item.metadata || !steamAppIdOf(item)) return;
    if (state.display.coverFetchConsent !== true) return;
    if (metadataAttemptedRef.current.has(item.id)) return;
    metadataAttemptedRef.current.add(item.id);
    void window.nassau
      ?.fetchMetadata(item.id)
      .then((res) => {
        if (res?.ok && (res.metadata || res.protondb)) {
          props.onPatchItem(item.id, {
            ...(res.metadata ? { metadata: res.metadata } : {}),
            ...(res.protondb ? { protondb: res.protondb } : {}),
          });
        }
      })
      .catch(() => undefined);
  }, [detailItemId, state.items, state.display.coverFetchConsent, props]);

  /* Manual reader closed (Back in the reader or its window X):
     TV focus returns to the Manual rail card. */
  useEffect(() => {
    const off = window.nassau?.onManualClosed(() => {
      setManualOpen(false);
      window.requestAnimationFrame(() => {
        const el = document.querySelector<HTMLElement>('[data-tv-id="rail-manual"]');
        if (el) setTvFocus(el);
      });
    });
    return () => off?.();
  }, []);

  /* Resolve a focused card id to hero/backdrop presentation data. */
  const describeFocusCard = useCallback(
    (tvId: string | null): { title: string; sub: string; art: string; snapshotKey?: string } | null => {
      if (!tvId) return null;
      const artOf = (raw: string | undefined): string =>
        raw ? (raw.startsWith('/') ? toMediaUrl(raw) : raw) : '';
      if (tvId.startsWith('item-')) {
        const item = state.items.find((i) => i.id === tvId.slice('item-'.length));
        if (!item) return null;
        const tabName = tabs.find((tb) => tb.id === item.tabId)?.name ?? '';
        return {
          title: item.title,
          sub: item.subtitle || tabName,
          art: artOf(item.sourceType === 'channel' ? item.logoUrl : item.coverImage),
          snapshotKey:
            item.sourceType === 'channel' && item.streamUrl
              ? snapshotKeyForUrl(item.streamUrl)
              : undefined,
        };
      }
      if (tvId.startsWith('sub-')) {
        const sub = state.subsections.find((x) => x.id === tvId.slice('sub-'.length));
        if (!sub) return null;
        const fallback = state.items
          .filter((i) => i.subsectionId === sub.id && i.coverImage)
          .sort((a, b) => a.order - b.order)[0]?.coverImage;
        return { title: sub.name, sub: tabs.find((tb) => tb.id === sub.tabId)?.name ?? '', art: artOf(sub.coverImage ?? fallback) };
      }
      if (tvId.startsWith('bm-')) {
        const bm = bookmarks.find((b) => b.id === tvId.slice('bm-'.length));
        if (!bm) return null;
        return {
          title: bm.title,
          sub: hostOf(bm.url),
          art: bm.coverPath && !brokenBookmarkCovers.has(bm.id) ? toMediaUrl(bm.coverPath) : '',
        };
      }
      return null;
    },
    [bookmarks, brokenBookmarkCovers, state.items, state.subsections, tabs]
  );

  const handleShellFocus = useCallback(
    (e: React.FocusEvent) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-tv-id]');
      const info = describeFocusCard(el?.dataset.tvId ?? null);
      if (info) setFocusedCard(info);
      const tvId = el?.dataset.tvId ?? '';
      if (tvId.startsWith('item-')) setFocusedItemId(tvId.slice('item-'.length));
      /* Wheel home: recede neighbors by distance from the focused
         card and center it. Transforms are set imperatively; the
         focus ring (outline) is unaffected. Cleared when the
         layout leaves wheel (effect below). */
      if (homeLayout === 'wheel' && el) {
        const strip = el.closest('.tv-row-cards');
        if (strip) {
          const cards = Array.from(strip.querySelectorAll<HTMLElement>('.tv-card'));
          const at = cards.indexOf(el as HTMLElement);
          cards.forEach((card, idx) => {
            const d = Math.abs(idx - at);
            card.style.transform =
              d === 0 ? 'scale(1.22)' : d === 1 ? 'scale(0.92)' : 'scale(0.8)';
            card.style.opacity = d === 0 ? '1' : d === 1 ? '0.78' : '0.5';
          });
          window.requestAnimationFrame(() =>
            el.scrollIntoView({ block: 'nearest', inline: 'center' })
          );
        }
      }
    },
    [describeFocusCard, homeLayout]
  );

  /* Leaving the wheel layout: drop imperative card transforms. */
  useEffect(() => {
    if (homeLayout === 'wheel') return;
    document
      .querySelectorAll<HTMLElement>('.tv-row-cards .tv-card')
      .forEach((card) => {
        card.style.transform = '';
        card.style.opacity = '';
      });
  }, [homeLayout]);

  const openOptions = useCallback((target: OptionsTarget, returnId: string) => {
    optionsReturnIdRef.current = returnId;
    setOptionsMode('main');
    setOptions(target);
  }, []);

  const closeOptions = useCallback(() => {
    setOptionsMode('main');
    setOptions(null);
    const id = optionsReturnIdRef.current;
    window.requestAnimationFrame(() => {
      const el = id
        ? document.querySelector<HTMLElement>(`[data-tv-id="${id}"]`)
        : null;
      if (el) setTvFocus(el);
      else focusTvFirst();
    });
  }, []);

  const parentSubsectionId = useMemo(() => {
    if (screen.kind !== 'section' || !screen.subsectionId) return null;
    const sub = state.subsections.find((s) => s.id === screen.subsectionId);
    return sub?.parentId ?? null;
  }, [screen, state.subsections]);

  const handleBack = useCallback(() => {
    /* Detail layers unwind first: manual reader, then panel/controls
       overlay, then the page itself (handled by tvBackAction). */
    if (manualOpen) {
      void window.nassau?.manualKey('close');
      return;
    }
    if (screenRef.current.kind === 'detail' && detailOverlayOpen) {
      setDetailCloseSignal((n) => n + 1);
      return;
    }
    const action: TvBackAction = tvBackAction(
      {
        screen: screenRef.current,
        optionsOpen: optionsRef.current !== null,
        connectOpen: connectOpenRef.current,
      },
      parentSubsectionId
    );
    switch (action) {
      case 'close-theme-editor':
        /* The editor unwinds its own sub-screens; at its main
           screen it calls back into discardThemeEditor. */
        setEditorBackSignal((n) => n + 1);
        return;
      case 'close-detail': {
        const scr = screenRef.current;
        if (scr.kind === 'detail') {
          pendingFocusRef.current = scr.returnFocusId ?? null;
          navigate(scr.returnTo);
        }
        return;
      }
      // navigate() below unloads any open web page on the way home.
      case 'close-connect':
        connectAutoRef.current = false;
        setConnectOpen(false);
        return;
      case 'close-options':
        closeOptions();
        return;
      case 'close-web': {
        // Walk page history first; at the start, leave the site.
        if (props.webNav?.canGoBack) {
          void window.nassau?.webBack();
          return;
        }
        props.onCloseWebView();
        const scr = screenRef.current;
        if (scr.kind === 'web') goSection(scr.tabId, null);
        return;
      }
      case 'up-subsection': {
        const scr = screenRef.current;
        if (scr.kind === 'section') goSection(scr.tabId, parentSubsectionId);
        return;
      }
      case 'go-home':
        setQuery('');
        navigate({ kind: 'home' });
        return;
      case 'stay':
      default:
        return;
    }
  }, [closeOptions, detailOverlayOpen, goSection, manualOpen, navigate, parentSubsectionId, props]);

  const goHome = useCallback(() => {
    connectAutoRef.current = false;
    setConnectOpen(false);
    setOptions(null);
    setQuery('');
    navigate({ kind: 'home' });
  }, [navigate]);

  const activateFocused = useCallback(() => {
    const list = tvFocusables();
    const current = currentTvFocus(list);
    if (!current) {
      focusTvFirst();
      return;
    }
    current.click();
  }, []);

  /* Options (remote •••, gamepad Y, O / ContextMenu keys): cards
     carry no ••• stop of their own, so resolve the target from
     the focused card's tv id. Focus anywhere else (rail, toolbar,
     see-all) is a no-op. */
  const handleOptionsCommand = useCallback(() => {
    if (connectOpenRef.current) return;
    if (optionsRef.current) {
      closeOptions();
      return;
    }
    /* On a detail page, ••• targets the page's item/bookmark. */
    const scr = screenRef.current;
    if (scr.kind === 'detail') {
      if (scr.itemId) {
        const item = state.items.find((i) => i.id === scr.itemId);
        if (item) {
          openOptions(
            item.sourceType === 'channel' ? { kind: 'channel', item } : { kind: 'item', item },
            'detail-menu'
          );
        }
      } else if (scr.bookmarkId) {
        const bookmark = bookmarks.find((b) => b.id === scr.bookmarkId);
        if (bookmark) openOptions({ kind: 'bookmark', bookmark }, 'detail-menu');
      }
      return;
    }
    const current = currentTvFocus(tvFocusables());
    const target = resolveOptionsTarget(current?.dataset.tvId ?? null, {
      items: state.items,
      subsections: state.subsections,
      bookmarks,
    });
    if (target && current) openOptions(target, current.dataset.tvId as string);
  }, [bookmarks, closeOptions, openOptions, state.items, state.subsections]);

  /* Bumpers: on a detail page they flip prev/next item (6a);
     elsewhere they cycle sections in sidebar order. */
  const cycleSection = useCallback(
    (delta: -1 | 1) => {
      if (connectOpenRef.current || optionsRef.current) return;
      if (screenRef.current.kind === 'theme-editor') {
        /* Bumpers step the focused editor slider faster; they
           never cycle sections out of the editor. */
        const current = currentTvFocus(tvFocusables());
        const sliderId = current?.dataset.tvSlider;
        if (sliderId) {
          window.dispatchEvent(
            new CustomEvent('nassau:tv-slider', { detail: { id: sliderId, delta: delta * 3 } })
          );
        }
        return;
      }
      if (screenRef.current.kind === 'detail') {
        flipDetail(delta);
        return;
      }
      const tabs = state.tabs;
      if (tabs.length === 0) return;
      const scr = screenRef.current;
      const currentTabId =
        scr.kind === 'section' || scr.kind === 'web' ? scr.tabId : null;
      if (!currentTabId) {
        goSection(delta > 0 ? tabs[0].id : tabs[tabs.length - 1].id, null);
        return;
      }
      const index = tabs.findIndex((tab) => tab.id === currentTabId);
      const next = tabs[(index + delta + tabs.length) % tabs.length];
      goSection(next.id, null);
    },
    [flipDetail, goSection, state.tabs]
  );

  /* D-pad handling shared by the phone remote and a physical keyboard. */
  const handleNav = useCallback(
    (key: 'up' | 'down' | 'left' | 'right' | 'select' | 'back') => {
      if (attractOn) return exitAttract();
      /* Manual reader open: D-pad flips pages, Back closes it. */
      if (manualOpen) {
        if (key === 'back') return handleBack();
        void window.nassau?.manualKey(
          key === 'up' || key === 'left' ? 'PageUp' : 'PageDown'
        );
        return;
      }
      if (key === 'back') return handleBack();
      // Modal popups (connect card, options sheet) trap D-pad focus
      // until dismissed with Back or their Continue/Cancel stop.
      const modalRoot = connectOpenRef.current
        ? connectRef.current
        : optionsRef.current
          ? optionsSheetRef.current
          : null;
      if (modalRoot) {
        if (key === 'select') {
          const list = tvFocusables(modalRoot);
          const current = currentTvFocus(list);
          if (current) current.click();
          else moveTvFocusIn(modalRoot, 'down');
          return;
        }
        moveTvFocusIn(modalRoot, key);
        return;
      }
      // While the web page stop is focused, D-pad drives the page.
      const list = tvFocusables();
      const current = currentTvFocus(list);
      /* Editor sliders: Left/Right adjusts the value instead of
         moving focus (Up/Down still moves between controls). */
      if (
        (key === 'left' || key === 'right') &&
        current?.dataset.tvSlider &&
        screenRef.current.kind === 'theme-editor'
      ) {
        window.dispatchEvent(
          new CustomEvent('nassau:tv-slider', {
            detail: { id: current.dataset.tvSlider, delta: key === 'right' ? 1 : -1 },
          })
        );
        return;
      }
      if (current?.dataset.tvPage === 'true' && !optionsRef.current) {
        if (key === 'select') {
          void window.nassau?.webSendKey('Enter');
          return;
        }
        if (key === 'up' || key === 'down') {
          void window.nassau?.webSendKey(key === 'up' ? 'ArrowUp' : 'ArrowDown');
          return;
        }
        // Left/right leave the page stop for the toolbar rail.
        moveTvFocus(key);
        return;
      }
      if (key === 'select') return activateFocused();
      moveTvFocus(key);
      maybeGrowGrid();
    },
    [activateFocused, attractOn, exitAttract, handleBack, manualOpen, maybeGrowGrid]
  );

  useEffect(() => {
    props.navRef.current = (command: TvRemoteCommand) => {
      if (command.type === 'nav') handleNav(command.key);
      else if (command.type === 'home') goHome();
      else if (command.type === 'options') handleOptionsCommand();
      else if (command.type === 'section') cycleSection(command.delta);
    };
    return () => {
      props.navRef.current = null;
    };
  }, [cycleSection, goHome, handleNav, handleOptionsCommand, props.navRef]);

  /* Physical keyboard: arrows/Enter/Escape mirror the remote; in
     search, typed characters (incl. the phone keyboard's char events
     from main) append to the query. */
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inField =
        target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
      if (inField) return; // modals keep their own keyboard behavior
      switch (e.key) {
        case 'ArrowUp':
          e.preventDefault();
          handleNav('up');
          return;
        case 'ArrowDown':
          e.preventDefault();
          handleNav('down');
          return;
        case 'ArrowLeft':
          e.preventDefault();
          handleNav('left');
          return;
        case 'ArrowRight':
          e.preventDefault();
          handleNav('right');
          return;
        case 'Enter':
          e.preventDefault();
          handleNav('select');
          return;
        case 'Escape':
          e.preventDefault();
          handleNav('back');
          return;
        case 'Backspace':
          if (screenRef.current.kind === 'search') {
            e.preventDefault();
            setQuery((q) => q.slice(0, -1));
          } else if (
            screenRef.current.kind === 'theme-editor' &&
            document.querySelector('[data-tv-editor-view="save"]')
          ) {
            e.preventDefault();
            setSaveName((name) => name.slice(0, -1));
          }
          return;
        case 'PageDown':
          e.preventDefault();
          cycleSection(1);
          return;
        case 'PageUp':
          e.preventDefault();
          cycleSection(-1);
          return;
        case 'ContextMenu':
          e.preventDefault();
          handleOptionsCommand();
          return;
        case 'o':
        case 'O':
          // In search (and the editor name entry), O is typed text.
          if (screenRef.current.kind === 'search') return;
          if (
            screenRef.current.kind === 'theme-editor' &&
            document.querySelector('[data-tv-editor-view="save"]')
          ) {
            return;
          }
          e.preventDefault();
          handleOptionsCommand();
          return;
        default:
          return;
      }
    };
    const onKeyPress = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (!e.key || e.key.length !== 1) return;
      if (screenRef.current.kind === 'search') {
        setQuery((q) => (q + e.key).slice(0, 80));
      } else if (
        screenRef.current.kind === 'theme-editor' &&
        document.querySelector('[data-tv-editor-view="save"]')
      ) {
        setSaveName((name) => (name + e.key).slice(0, 60));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keypress', onKeyPress);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keypress', onKeyPress);
    };
  }, [cycleSection, handleNav, handleOptionsCommand]);

  /* Land focus deterministically whenever the screen changes. */
  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      if (connectOpen && connectRef.current) {
        moveTvFocusIn(connectRef.current, 'down');
        return;
      }
      if (options && optionsSheetRef.current) {
        moveTvFocusIn(optionsSheetRef.current, 'down');
        return;
      }
      /* Back from a detail page restores the exact card focus. */
      const pending = pendingFocusRef.current;
      if (pending) {
        pendingFocusRef.current = null;
        const el = document.querySelector<HTMLElement>(`[data-tv-id="${pending}"]`);
        if (el) {
          setTvFocus(el);
          return;
        }
      }
      focusTvFirst();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [screen, options, optionsMode, connectOpen]);

  const screenTitle =
    screen.kind === 'home'
      ? t('tv.home')
      : screen.kind === 'search'
        ? t('tv.search')
        : screen.kind === 'settings'
          ? t('tv.settings')
          : screen.kind === 'theme-editor'
            ? t('tvEditor.title')
          : screen.kind === 'web'
            ? (bookmarks.find((b) => b.id === screen.bookmarkId)?.title ?? t('tv.web'))
            : screen.kind === 'detail'
              ? (state.items.find((i) => i.id === screen.itemId)?.title ??
                bookmarks.find((b) => b.id === screen.bookmarkId)?.title ??
                '')
              : (tabs.find((tb) => tb.id === screen.tabId)?.name ?? '');

  const timeLabel = clock.toLocaleTimeString(state.display.language ?? 'en', {
    hour: '2-digit',
    minute: '2-digit',
  });

  /* --- Card renderers --- */

  const itemCard = (
    item: LibraryEntry,
    first = false,
    gridKey?: string,
    gridIndex?: number
  ) => {
    const id = `item-${item.id}`;
    if (item.sourceType === 'channel') {
      return (
        <TvChannelCard
          key={id}
          item={item}
          first={first}
          gridKey={gridKey}
          gridIndex={gridIndex}
          snapshot={
            state.display.channelSnapshots === true && item.streamUrl
              ? snapshots[snapshotKeyForUrl(item.streamUrl)]
              : undefined
          }
          previewing={previewId === `${gridKey ?? 'home'}:${item.id}`}
          onActivate={() => {
            stopPreview();
            openDetailForItem(item);
          }}
          onPreviewStart={() => schedulePreview(item, `${gridKey ?? 'home'}:${item.id}`)}
          onPreviewStop={stopPreview}
          onPlaybackResult={props.onPlaybackResult}
        />
      );
    }
    const cover = item.coverImage;
    const coverUrl = cover && cover.startsWith('/') ? toMediaUrl(cover) : cover;
    return (
      <div className="tv-card-wrap" key={id}>
        <button
          type="button"
          className="tv-card"
          data-tv-focusable="true"
          data-tv-id={id}
          data-tv-focus-first={first ? 'true' : undefined}
          data-tv-grid-key={gridKey}
          data-tv-grid-index={gridIndex}
          onClick={() => openDetailForItem(item)}
        >
          <span className="tv-card-art">
            {coverUrl ? (
              <img src={coverUrl} alt="" loading="lazy" decoding="async" />
            ) : (
              <Play size={64} />
            )}
          </span>
          <span className="tv-card-title">{item.title}</span>
          {item.subtitle && <span className="tv-card-sub">{item.subtitle}</span>}
        </button>
      </div>
    );
  };

  const subCard = (sub: SubsectionItem, first = false) => {
    const id = `sub-${sub.id}`;
    const count = state.items.filter((i) => i.subsectionId === sub.id).length;
    // A folder without its own cover borrows its first item's cover,
    // matching how the desktop grid presents subsections.
    const fallbackCover = state.items
      .filter((i) => i.subsectionId === sub.id && i.coverImage)
      .sort((a, b) => a.order - b.order)[0]?.coverImage;
    const rawCover = sub.coverImage ?? fallbackCover;
    const coverUrl =
      rawCover && rawCover.startsWith('/') ? toMediaUrl(rawCover) : rawCover;
    return (
      <div className="tv-card-wrap" key={id}>
        <button
          type="button"
          className="tv-card"
          data-tv-focusable="true"
          data-tv-id={id}
          data-tv-focus-first={first ? 'true' : undefined}
          onClick={() => {
            props.onOpenSubsection(sub);
            goSection(sub.tabId, sub.id);
          }}
        >
          <span className="tv-card-art">
            {coverUrl ? (
              <img src={coverUrl} alt="" loading="lazy" decoding="async" />
            ) : (
              <Folder size={64} />
            )}
          </span>
          <span className="tv-card-title">{sub.name}</span>
          <span className="tv-card-sub">
            {t('grid.itemCount', {
              count,
              items: count === 1 ? t('common.item') : t('common.items'),
            })}
          </span>
        </button>
      </div>
    );
  };

  const bookmarkCard = (bookmark: WebBookmark, first = false) => {
    const id = `bm-${bookmark.id}`;
    const coverUrl =
      bookmark.coverPath && !brokenBookmarkCovers.has(bookmark.id)
        ? toMediaUrl(bookmark.coverPath)
        : '';
    return (
      <div className="tv-card-wrap tv-card-wide" key={id}>
        <button
          type="button"
          className="tv-card tv-channel-card"
          data-tv-focusable="true"
          data-tv-id={id}
          data-tv-focus-first={first ? 'true' : undefined}
          onClick={() => openDetailForBookmark(bookmark)}
        >
          <span className="tv-card-art">
            {coverUrl ? (
              <img
                className="tv-bookmark-cover"
                src={coverUrl}
                alt=""
                loading="lazy"
                decoding="async"
                onError={() =>
                  setBrokenBookmarkCovers((prev) => new Set(prev).add(bookmark.id))
                }
              />
            ) : (
              <Globe size={64} />
            )}
          </span>
          <span className="tv-card-title">{bookmark.title}</span>
          <span className="tv-card-sub">{hostOf(bookmark.url)}</span>
        </button>
      </div>
    );
  };

  const seeAllCard = (tab: TabItem) => (
    <button
      type="button"
      className="tv-card tv-seeall-card"
      data-tv-focusable="true"
      data-tv-id={`seeall-${tab.id}`}
      onClick={() => goSection(tab.id, null)}
    >
      <ChevronRight size={48} />
      <span className="tv-card-title">{t('tv.seeAll')}</span>
    </button>
  );

  /* --- Screens --- */

  const homeRows = useMemo(() => {
    const rows: { id: string; title: string; cards: React.ReactNode[] }[] = [];
    if (recentItems.length > 0) {
      rows.push({
        id: 'recent',
        title: t('tv.recentlyOpened'),
        cards: recentItems.map((item, idx) => itemCard(item, idx === 0)),
      });
    }
    for (const tab of tabs) {
      if (tab.kind === 'iptv') {
        const channels = tvChannelsOf(tab.id);
        const favorites = channels.filter((c) => c.favorite);
        const shown = (favorites.length > 0 ? favorites : channels).slice(0, 10);
        rows.push({
          id: tab.id,
          title:
            favorites.length > 0 ? t('tv.liveFavorites') : tab.name,
          cards: [
            ...shown.map((item, idx) =>
              itemCard(item, rows.length === 0 && idx === 0)
            ),
            seeAllCard(tab),
          ],
        });
      } else if (tab.kind === 'web') {
        const tabBookmarks = bookmarks
          .filter((b) => b.tabId === tab.id)
          .sort((a, b) => a.order - b.order)
          .slice(0, 10);
        rows.push({
          id: tab.id,
          title: tab.name,
          cards: [
            ...tabBookmarks.map((b, idx) =>
              bookmarkCard(b, rows.length === 0 && idx === 0)
            ),
            seeAllCard(tab),
          ],
        });
      } else {
        const rootSubs = subsOf(tab.id, null).slice(0, 6);
        const rootItems = itemsOf(tab.id)
          .filter((i) => i.subsectionId === null)
          .slice(0, 10);
        const cards: React.ReactNode[] = [
          ...rootSubs.map((sub, idx) =>
            subCard(sub, rows.length === 0 && idx === 0)
          ),
          ...rootItems.map((item, idx) =>
            itemCard(item, rows.length === 0 && rootSubs.length === 0 && idx === 0)
          ),
          seeAllCard(tab),
        ];
        rows.push({ id: tab.id, title: tab.name, cards });
      }
    }
    return rows;
    // Card renderers close over current state; rows rebuild each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, tabs, bookmarks, recentItems]);

  /* Hero presentation: the focused card (or the first recent item
     before anything is focused) as a large backdrop panel with its
     title/meta; the rows continue below it. The hero is display
     only — focus stays on the cards, so no new focus stops or
     traps are introduced. */
  const heroCard =
    focusedCard ??
    (recentItems[0]
      ? describeFocusCard(`item-${recentItems[0].id}`)
      : state.items[0]
        ? describeFocusCard(`item-${state.items[0].id}`)
        : null);

  /* Category-tile home: sections themselves are the home screen —
     one big tile per tab with its first cover as art. Content is
     one Select deeper than rows; navigation is a plain 2D grid. */
  const renderTilesHome = () => (
    <div className="tv-home">
      <div className="tv-tiles">
        {tabs.map((tab, idx) => {
          const tabItems = itemsOf(tab.id);
          const tabBookmarks = bookmarks.filter((b) => b.tabId === tab.id);
          const firstCover =
            tab.kind === 'web'
              ? tabBookmarks.find((b) => b.coverPath && !brokenBookmarkCovers.has(b.id))
                  ?.coverPath
              : tabItems.find((i) => i.coverImage || i.logoUrl)?.coverImage ??
                tabItems.find((i) => i.logoUrl)?.logoUrl;
          const art = firstCover
            ? firstCover.startsWith('/')
              ? toMediaUrl(firstCover)
              : firstCover
            : '';
          const count = tab.kind === 'web' ? tabBookmarks.length : tabItems.length;
          return (
            <button
              type="button"
              key={tab.id}
              className="tv-tile"
              data-tv-focusable="true"
              data-tv-id={`tile-${tab.id}`}
              data-tv-focus-first={idx === 0 ? 'true' : undefined}
              onClick={() => goSection(tab.id, null)}
            >
              {art ? (
                <img className="tv-tile-art" src={art} alt="" decoding="async" />
              ) : (
                <span className="tv-tile-icon">{renderTabIcon(tab.icon, 72)}</span>
              )}
              <span className="tv-tile-scrim" />
              <span className="tv-tile-text">
                <span className="tv-tile-name">{tab.name}</span>
                <span className="tv-tile-count">
                  {t('grid.itemCount', {
                    count,
                    items: count === 1 ? t('common.item') : t('common.items'),
                  })}
                </span>
              </span>
            </button>
          );
        })}
      </div>
      {state.items.length === 0 && bookmarks.length === 0 && (
        <p className="tv-empty">{t('tv.homeEmpty')}</p>
      )}
    </div>
  );

  const renderHome = () => {
    if (homeLayout === 'tiles') return renderTilesHome();
    if (homeLayout === 'grid') {
      /* Unified grid: every home card in one wrapping flow, grouped
         by full-width subheads. Chosen over a section-tile grid
         because it keeps the same cards (and options targets) as
         rows — only the flow changes. */
      return (
        <div className="tv-home">
          <div className="tv-grid tv-home-grid">
            {homeRows.map((row) => (
              <React.Fragment key={row.id}>
                <h2 className="tv-home-grid-head">{row.title}</h2>
                {row.cards}
              </React.Fragment>
            ))}
          </div>
          {state.items.length === 0 && bookmarks.length === 0 && (
            <p className="tv-empty">{t('tv.homeEmpty')}</p>
          )}
        </div>
      );
    }
    return (
      <div className="tv-home">
        {homeLayout === 'hero' && heroCard && (
          <div className="tv-hero" aria-hidden="true">
            {heroCard.art && (
              <>
                {/* Aspect-safe hero art: a blurred cover-fill behind
                    the real art shown whole (contain, right-anchored),
                    so portrait covers, square album art, landscape
                    snapshots, and site covers all read correctly. */}
                <img
                  key={`fill-${heroCard.art}`}
                  className="tv-hero-art-fill"
                  src={heroCard.art}
                  alt=""
                  decoding="async"
                />
                <img
                  key={heroCard.art}
                  className="tv-hero-art"
                  src={heroCard.art}
                  alt=""
                  decoding="async"
                />
              </>
            )}
            <div className="tv-hero-scrim" />
            <div className="tv-hero-text">
              <div className="tv-hero-title">{heroCard.title}</div>
              {heroCard.sub && <div className="tv-hero-sub">{heroCard.sub}</div>}
            </div>
          </div>
        )}
        {homeRows.map((row) => (
          <section
            className={`tv-row ${homeLayout === 'wheel' ? 'tv-wheel-row' : ''}`}
            key={row.id}
            aria-label={row.title}
          >
            <h2 className="tv-row-title">{row.title}</h2>
            <div className="tv-row-cards">{row.cards}</div>
          </section>
        ))}
        {state.items.length === 0 && bookmarks.length === 0 && (
          <p className="tv-empty">{t('tv.homeEmpty')}</p>
        )}
      </div>
    );
  };

  const renderSection = (tabId: string, subsectionId: string | null) => {
    const tab = tabs.find((tb) => tb.id === tabId) ?? tabs[0];
    if (!tab) return null;
    const trail: SubsectionItem[] = [];
    if (subsectionId) {
      let cursor = state.subsections.find((s) => s.id === subsectionId);
      const seen = new Set<string>();
      while (cursor && !seen.has(cursor.id)) {
        seen.add(cursor.id);
        trail.unshift(cursor);
        cursor = cursor.parentId
          ? state.subsections.find((s) => s.id === cursor?.parentId)
          : undefined;
      }
    }
    const crumbs = (
      <div className="tv-crumbs">
        <button
          type="button"
          className="tv-crumb"
          data-tv-focusable="true"
          data-tv-id="crumb-root"
          onClick={() => goSection(tab.id, null)}
        >
          {tab.name}
        </button>
        {trail.map((sub) => (
          <React.Fragment key={sub.id}>
            <ChevronRight size={22} aria-hidden="true" />
            <button
              type="button"
              className="tv-crumb"
              data-tv-focusable="true"
              data-tv-id={`crumb-${sub.id}`}
              onClick={() => goSection(tab.id, sub.id)}
            >
              {sub.name}
            </button>
          </React.Fragment>
        ))}
      </div>
    );

    if (tab.kind === 'iptv') {
      const allChannels = itemsOf(tab.id).filter((i) => i.sourceType === 'channel');
      const channels = tvChannelsOf(tab.id);
      const favorites = channels.filter((c) => c.favorite);
      gridTotalsRef.current = {
        iptv: channels.length,
        'iptv-favorites': favorites.length,
      };
      const shownChannels = channels.slice(0, gridLimitFor('iptv'));
      const shownFavorites = favorites.slice(0, gridLimitFor('iptv-favorites'));
      return (
        <div className="tv-section">
          {crumbs}
          {favorites.length > 0 && (
            <>
              <h2 className="tv-row-title">{t('tv.liveFavorites')}</h2>
              <div className={`tv-grid tv-grid-wide ${sectionView === 'list' ? 'tv-list' : ''}`}>
                {shownFavorites.map((item, idx) =>
                  itemCard(item, idx === 0, 'iptv-favorites', idx)
                )}
              </div>
              <h2 className="tv-row-title">{t('tv.allChannels')}</h2>
            </>
          )}
          <div className={`tv-grid tv-grid-wide ${sectionView === 'list' ? 'tv-list' : ''}`}>
            {shownChannels.map((item, idx) =>
              itemCard(item, favorites.length === 0 && idx === 0, 'iptv', idx)
            )}
            <button
              type="button"
              className="tv-card tv-add-card tv-channel-card"
              data-tv-focusable="true"
              data-tv-id="add-card"
              onClick={() => props.onTvAdd(tab)}
            >
              <Plus size={48} />
              <span className="tv-card-title">{t('tv.addChannel')}</span>
            </button>
          </div>
          {allChannels.length === 0 && <p className="tv-empty">{t('tv.noChannels')}</p>}
          {allChannels.length > 0 && channels.length === 0 && (
            <p className="tv-empty">{t('tv.noChannelsInLanguage')}</p>
          )}
        </div>
      );
    }

    if (tab.kind === 'web') {
      gridTotalsRef.current = {};
      const tabBookmarks = bookmarks
        .filter((b) => b.tabId === tab.id)
        .sort((a, b) => a.order - b.order);
      return (
        <div className="tv-section">
          {crumbs}
          <div className={`tv-grid tv-grid-wide ${sectionView === 'list' ? 'tv-list' : ''}`}>
            {tabBookmarks.map((b, idx) => bookmarkCard(b, idx === 0))}
            <button
              type="button"
              className="tv-card tv-add-card tv-channel-card"
              data-tv-focusable="true"
              data-tv-id="add-card"
              data-tv-focus-first={tabBookmarks.length === 0 ? 'true' : undefined}
              onClick={() => props.onTvAdd(tab)}
            >
              <Plus size={48} />
              <span className="tv-card-title">{t('web.addBookmark')}</span>
            </button>
          </div>
          {tabBookmarks.length === 0 && <p className="tv-empty">{t('web.noBookmarks')}</p>}
        </div>
      );
    }

    const childSubs = subsOf(tab.id, subsectionId);
    const childItems = itemsOf(tab.id).filter(
      (i) => i.subsectionId === subsectionId
    );
    gridTotalsRef.current = { library: childItems.length };
    const shownItems = childItems.slice(0, gridLimitFor('library'));
    const firstIsSub = childSubs.length > 0;

    /* Consolized browse (round 3, 1a/7b): top-rail theme with a
       portrait row (7 visible, scrolls), subsection/platform
       chips, an A–Z jump bar on Games sections, and a focused-
       game info block under the row. Other themes keep the grid. */
    if (activeTheme.id === 'consolized') {
      const allTabItems = itemsOf(tab.id);
      const gamesTab = isGamesTab(allTabItems);
      const chipSubs = subsOf(tab.id, null);
      const effectiveChip =
        chipFilter !== 'all' && chipSubs.some((s) => s.id === chipFilter)
          ? chipFilter
          : 'all';
      const rowItems = (
        effectiveChip === 'all'
          ? allTabItems
          : allTabItems.filter((i) => i.subsectionId === effectiveChip)
      )
        .slice()
        .sort((a, b) => a.title.localeCompare(b.title));
      const titles = rowItems.map((i) => i.title);
      const available = azAvailableLetters(titles);
      const focusedItem =
        rowItems.find((i) => i.id === focusedItemId) ?? rowItems[0] ?? null;
      const focusedMeta = focusedItem?.metadata;
      const focusedMetaLine = focusedItem
        ? [
            focusedMeta?.genres?.join(', ') ?? '',
            focusedMeta?.developers?.join(', ') ?? '',
            focusedMeta?.rating ? `${t('detail.rating')} ${focusedMeta.rating}` : '',
          ]
            .filter(Boolean)
            .join(' • ') || focusedItem.subtitle || ''
        : '';
      const jumpToLetter = (letter: string) => {
        const idx = azJumpIndex(titles, letter);
        if (idx < 0) return;
        const el = document.querySelector<HTMLElement>(
          `[data-tv-id="item-${rowItems[idx].id}"]`
        );
        if (el) setTvFocus(el);
      };
      return (
        <div className="tv-section tv-consolized">
          {crumbs}
          <div className="tv-chips" role="group" aria-label={t('detail.chips')}>
            <button
              type="button"
              className={`tv-chip ${effectiveChip === 'all' ? 'is-active' : ''}`}
              data-tv-focusable="true"
              data-tv-id="chip-all"
              onClick={() => setChipFilter('all')}
            >
              {t('detail.all')}
            </button>
            {chipSubs.map((sub) => (
              <button
                type="button"
                key={sub.id}
                className={`tv-chip ${effectiveChip === sub.id ? 'is-active' : ''}`}
                data-tv-focusable="true"
                data-tv-id={`chip-${sub.id}`}
                onClick={() => setChipFilter(sub.id)}
              >
                {sub.name}
              </button>
            ))}
          </div>
          <div className="tv-consolized-row">
            {rowItems.map((item, idx) => itemCard(item, idx === 0, 'consolized', idx))}
            {rowItems.length === 0 && <p className="tv-empty">{t('tv.sectionEmpty')}</p>}
          </div>
          {gamesTab && (
            <div className="tv-azbar" role="group" aria-label={t('detail.azBar')}>
              {AZ_LETTERS.map((letter) => (
                <button
                  type="button"
                  key={letter}
                  className={`tv-az-letter ${available.has(letter) ? '' : 'is-dim'}`}
                  data-tv-focusable="true"
                  data-tv-id={`az-${letter}`}
                  disabled={!available.has(letter)}
                  onClick={() => jumpToLetter(letter)}
                >
                  {letter}
                </button>
              ))}
            </div>
          )}
          {focusedItem && (
            <div className="tv-focused-info" aria-live="polite">
              <div className="tv-focused-title">{focusedItem.title}</div>
              {focusedMetaLine && (
                <div className="tv-focused-meta">{focusedMetaLine}</div>
              )}
              <div className="tv-focused-stats">
                {formatPlaytime(focusedItem.playtimeSeconds) && (
                  <span>
                    {t('detail.timePlayed')} {formatPlaytime(focusedItem.playtimeSeconds)}
                  </span>
                )}
                {focusedItem.lastPlayedAt && (
                  <span>
                    {t('detail.lastPlayed')}{' '}
                    {new Date(focusedItem.lastPlayedAt).toLocaleDateString()}
                  </span>
                )}
                <span>
                  {progressOf(focusedItem) === 'completed'
                    ? t('detail.progressCompleted')
                    : progressOf(focusedItem) === 'in-progress'
                      ? t('detail.progressInProgress')
                      : t('detail.progressNotStarted')}
                </span>
              </div>
            </div>
          )}
        </div>
      );
    }
    return (
      <div className="tv-section">
        {crumbs}
        <div className={`tv-grid ${sectionView === 'list' ? 'tv-list' : ''}`}>
          {childSubs.map((sub, idx) => subCard(sub, idx === 0))}
          {shownItems.map((item, idx) =>
            itemCard(item, !firstIsSub && idx === 0, 'library', idx)
          )}
          <button
            type="button"
            className="tv-card tv-add-card"
            data-tv-focusable="true"
            data-tv-id="add-card"
            data-tv-focus-first={
              childSubs.length === 0 && childItems.length === 0 ? 'true' : undefined
            }
            onClick={() => props.onTvAdd(tab)}
          >
            <Plus size={48} />
            <span className="tv-card-title">{t('grid.addItem')}</span>
          </button>
        </div>
        {childSubs.length === 0 && childItems.length === 0 && (
          <p className="tv-empty">{t('tv.sectionEmpty')}</p>
        )}
      </div>
    );
  };

  const searchResults = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return { items: [] as LibraryEntry[], subs: [] as SubsectionItem[], bms: [] as WebBookmark[] };
    return {
      items: state.items
        .filter(
          (i) =>
            i.title.toLowerCase().includes(q) ||
            (i.subtitle ?? '').toLowerCase().includes(q)
        )
        .slice(0, 18),
      subs: state.subsections
        .filter((s) => s.name.toLowerCase().includes(q))
        .slice(0, 6),
      bms: bookmarks.filter((b) => b.title.toLowerCase().includes(q)).slice(0, 6),
    };
  }, [query, state.items, state.subsections, bookmarks]);

  const renderSearch = () => (
    <div className="tv-search">
      <div className="tv-search-box" role="status" aria-label={t('tv.search')}>
        <Search size={34} aria-hidden="true" />
        <span className="tv-search-query">
          {query || t('tv.searchPlaceholder')}
        </span>
        {query && <span className="tv-search-caret" aria-hidden="true" />}
      </div>
      <p className="tv-search-hint">{t('tv.searchPhoneHint')}</p>
      <div className="tv-keyboard" role="group" aria-label={t('tv.keyboard')}>
        {KEYBOARD_ROWS.map((row) => (
          <div className="tv-key-row" key={row}>
            {row.split('').map((ch) => (
              <button
                type="button"
                key={ch}
                className="tv-key"
                data-tv-focusable="true"
                data-tv-id={`key-${ch}`}
                data-tv-focus-first={ch === '1' ? 'true' : undefined}
                onClick={() => setQuery((q) => (q + ch).slice(0, 80))}
              >
                {ch}
              </button>
            ))}
          </div>
        ))}
        <div className="tv-key-row">
          <button
            type="button"
            className="tv-key tv-key-wide"
            data-tv-focusable="true"
            data-tv-id="key-space"
            onClick={() => setQuery((q) => (q + ' ').slice(0, 80))}
          >
            {t('tv.keySpace')}
          </button>
          <button
            type="button"
            className="tv-key tv-key-wide"
            data-tv-focusable="true"
            data-tv-id="key-backspace"
            onClick={() => setQuery((q) => q.slice(0, -1))}
          >
            {t('tv.keyDelete')}
          </button>
          <button
            type="button"
            className="tv-key tv-key-wide"
            data-tv-focusable="true"
            data-tv-id="key-clear"
            onClick={() => setQuery('')}
          >
            {t('common.clear')}
          </button>
          <button
            type="button"
            className="tv-key tv-key-wide"
            data-tv-focusable="true"
            data-tv-id="key-done"
            onClick={handleBack}
          >
            {t('tv.keyDone')}
          </button>
        </div>
      </div>
      <div className={`tv-grid tv-search-results ${sectionView === 'list' ? 'tv-list' : ''}`}>
        {searchResults.subs.map((sub) => subCard(sub))}
        {searchResults.items.map((item) => itemCard(item))}
        {searchResults.bms.map((b) => bookmarkCard(b))}
      </div>
      {query.trim() &&
        searchResults.items.length === 0 &&
        searchResults.subs.length === 0 &&
        searchResults.bms.length === 0 && (
          <p className="tv-empty">{t('grid.noMatches')}</p>
        )}
    </div>
  );

  const renderSettings = () => {
    const status = tvRemoteStatus;
    return (
      <div className="tv-settings">
        <section className="tv-settings-group">
          <h2 className="tv-row-title">{t('tv.settingsIcon')}</h2>
          <div className="tv-icon-row">
            {ICON_VARIANTS.map((variant, idx) => (
              <button
                type="button"
                key={variant}
                className={`tv-icon-choice ${
                  (state.display.iconVariant ?? DEFAULT_ICON_VARIANT) === variant
                    ? 'is-active'
                    : ''
                }`}
                data-tv-focusable="true"
                data-tv-id={`icon-${variant}`}
                data-tv-focus-first={idx === 0 ? 'true' : undefined}
                onClick={() => props.onUpdateDisplay({ iconVariant: variant })}
              >
                <img src={ICON_ART[variant].thumb} alt="" />
                <span>{t(ICON_ART[variant].labelKey)}</span>
              </button>
            ))}
          </div>
        </section>

        <section className="tv-settings-group">
          <h2 className="tv-row-title">{t('tv.settingsThemes')}</h2>
          <div className="tv-theme-row">
            {(tvThemes.length > 0 ? tvThemes : [activeTheme]).map((theme) => {
              const isActive = theme.id === activeTheme.id;
              return (
                <button
                  type="button"
                  key={theme.id}
                  className={`tv-theme-choice ${isActive ? 'is-active' : ''}`}
                  data-tv-focusable="true"
                  data-tv-id={`theme-${theme.id}`}
                  aria-pressed={isActive}
                  onClick={() => props.onUpdateDisplay({ tvThemeId: theme.id })}
                >
                  <ThemePreview theme={theme} large />
                  <span className="tv-theme-choice-head">
                    <span className="tv-theme-choice-name">{theme.name}</span>
                    {isActive && (
                      <span className="tv-theme-check" aria-label={t('tvThemes.active')}>
                        <Check size={20} strokeWidth={3} />
                      </span>
                    )}
                  </span>
                  <span className="tv-theme-layout">
                    {tvThemeLayoutKeys(theme)
                      .map((key) => t(key))
                      .join(' · ')}
                  </span>
                  <span className="tv-theme-swatches" aria-hidden="true">
                    <span
                      className="tv-theme-swatch"
                      style={{ background: theme.tokens.colors.bg }}
                    />
                    <span
                      className="tv-theme-swatch"
                      style={{ background: theme.tokens.colors.accent }}
                    />
                    <span
                      className="tv-theme-swatch"
                      style={{ background: theme.tokens.colors.focus }}
                    />
                  </span>
                </button>
              );
            })}
          </div>
          <div className="tv-settings-row">
            <span className="tv-settings-label">{activeTheme.name}</span>
            <button
              type="button"
              className="tv-action-btn"
              data-tv-focusable="true"
              data-tv-id="edit-colors"
              onClick={openThemeEditor}
            >
              {t('tvThemes.editColors')}
            </button>
          </div>
          <p className="tv-settings-note">{t('tvThemes.tvNote')}</p>
        </section>

        <section className="tv-settings-group">
          <h2 className="tv-row-title">{t('detail.screensaver')}</h2>
          <div className="tv-lang-row">
            {[0, 1, 5, 10, 15].map((mins) => (
              <button
                type="button"
                key={mins}
                className={`tv-lang-choice ${
                  (state.display.screensaverDelayMin ?? 0) === mins ? 'is-active' : ''
                }`}
                data-tv-focusable="true"
                data-tv-id={`screensaver-${mins}`}
                aria-pressed={(state.display.screensaverDelayMin ?? 0) === mins}
                onClick={() => props.onUpdateDisplay({ screensaverDelayMin: mins })}
              >
                {mins === 0 ? t('tv.off') : `${mins} ${t('detail.minutes')}`}
              </button>
            ))}
          </div>
          <p className="tv-settings-note">{t('detail.screensaverNote')}</p>
          <p className="tv-settings-note">{t('detail.providersNote')}</p>
        </section>

        <section className="tv-settings-group">
          <h2 className="tv-row-title">{t('tv.settingsLanguage')}</h2>
          <div className="tv-lang-row">
            {LANGUAGES.map((lang) => (
              <button
                type="button"
                key={lang.code}
                className={`tv-lang-choice ${
                  (state.display.language ?? 'en') === lang.code ? 'is-active' : ''
                }`}
                data-tv-focusable="true"
                data-tv-id={`lang-${lang.code}`}
                onClick={() =>
                  props.onUpdateDisplay({ language: lang.code as LanguageCode })
                }
              >
                {lang.nativeName}
              </button>
            ))}
          </div>
        </section>

        <section className="tv-settings-group">
          <h2 className="tv-row-title">{t('settings.tvRemote')}</h2>
          <div className="tv-settings-row">
            <span className="tv-settings-label">{t('tv.connectPhone')}</span>
            <button
              type="button"
              className="tv-action-btn"
              data-tv-focusable="true"
              data-tv-id="connect-open"
              onClick={() => {
                connectAutoRef.current = false;
                setConnectOpen(true);
              }}
            >
              {t('tv.pairPhone')}
            </button>
          </div>
          <div className="tv-settings-row">
            <span className="tv-settings-label">{t('settings.tvRemoteEnable')}</span>
            <button
              type="button"
              className={`tv-toggle ${status?.enabled ? 'is-on' : ''}`}
              data-tv-focusable="true"
              data-tv-id="remote-toggle"
              aria-pressed={status?.enabled === true}
              onClick={() => props.onTvRemoteSetEnabled(!(status?.enabled === true))}
            >
              {status?.enabled ? t('tv.on') : t('tv.off')}
            </button>
          </div>
          {status?.running && !status.pairingOpen && (
            <p className="tv-settings-note">{t('tv.connectClosed')}</p>
          )}
          {status?.running && status.pairingOpen && (
            <div className="tv-pair-row">
              {status.qrDataUrl && (
                <img
                  className="tv-pair-qr"
                  src={status.qrDataUrl}
                  alt={t('settings.tvRemoteQrAlt')}
                />
              )}
              <div className="tv-pair-info">
                <div className="tv-pair-title">{t('settings.tvRemotePairTitle')}</div>
                <div className="tv-pair-desc">{t('settings.tvRemotePairDesc')}</div>
                <div className="tv-pair-warning">{t('tv.connectWarning')}</div>
                <div className="tv-pair-code">{status.pairingCode}</div>
                <div className="tv-pair-url">{status.url}</div>
                <button
                  type="button"
                  className="tv-action-btn"
                  data-tv-focusable="true"
                  data-tv-id="remote-refresh"
                  onClick={props.onTvRemoteRefreshPairing}
                >
                  <RefreshCw size={24} />
                  <span>{t('settings.tvRemoteRefresh')}</span>
                </button>
              </div>
            </div>
          )}
          {(status?.devices ?? []).map((device) => (
            <div className="tv-settings-row" key={device.id}>
              <span className="tv-settings-label">{device.name}</span>
              <button
                type="button"
                className="tv-action-btn tv-danger-btn"
                data-tv-focusable="true"
                data-tv-id={`revoke-${device.id}`}
                onClick={() => props.onTvRemoteRevoke(device.id)}
              >
                {t('settings.tvRemoteRevoke')}
              </button>
            </div>
          ))}
        </section>

        <section className="tv-settings-group">
          <h2 className="tv-row-title">{t('tv.controllersTitle')}</h2>
          {props.gamepads.length === 0 ? (
            <p className="tv-settings-note">{t('tv.controllerNone')}</p>
          ) : (
            props.gamepads.map((pad) => (
              <div className="tv-settings-row" key={`${pad.index}-${pad.id}`}>
                <span className="tv-settings-label">{pad.id}</span>
                <span className="tv-controller-status">{t('tv.controllerConnected')}</span>
              </div>
            ))
          )}
          <div className="tv-controller-legend">
            <div className="tv-pair-title">{t('tv.controllerLegendTitle')}</div>
            {GAMEPAD_LEGEND.map((entry) => (
              <div className="tv-legend-row" key={entry.labelKey}>
                <span className="tv-legend-buttons">{entry.buttons}</span>
                <span>{t(entry.labelKey)}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="tv-settings-group" data-tv-system-control="true">
          <h2 className="tv-row-title">{t('tv.systemControl')}</h2>
          <div className="tv-settings-row">
            <span className="tv-settings-label">{t('tv.systemMouse')}</span>
            <span className="tv-settings-value">
              {!systemStatusLoaded
                ? t('tv.systemChecking')
                : systemStatus?.input.available
                  ? t(
                      systemStatus.input.backend === 'portal'
                        ? 'tv.systemBackendPortal'
                        : systemStatus.input.backend === 'x11'
                          ? 'tv.systemBackendX11'
                          : 'tv.systemBackendYdotool',
                    )
                  : t('tv.systemUnavailable')}
            </span>
          </div>
          {systemStatusLoaded &&
            systemStatus &&
            systemStatus.input.reason &&
            (!systemStatus.input.available ||
              systemStatus.input.reason.includes('granted')) && (
              <p className="tv-settings-note">{systemStatus.input.reason}</p>
            )}
          <div className="tv-settings-row">
            <span className="tv-settings-label">{t('tv.systemVolume')}</span>
            <span className="tv-settings-value">
              {!systemStatusLoaded
                ? t('tv.systemChecking')
                : systemStatus?.volume.available
                  ? (systemStatus.volume.tool ?? t('tv.systemUnavailable'))
                  : t('tv.systemUnavailable')}
            </span>
          </div>
          <div className="tv-settings-row">
            <span className="tv-settings-label">{t('tv.externalPlayer')}</span>
            <span className="tv-settings-value">
              {!systemStatusLoaded
                ? t('tv.systemChecking')
                : systemStatus?.mpris.available && systemStatus.mpris.player
                  ? systemStatus.mpris.player
                  : t('tv.systemNoneDetected')}
            </span>
          </div>
          <p className="tv-settings-note">{t('tv.systemScope')}</p>
          {systemStatusLoaded && systemStatus?.routing.quiet && (
            <p className="tv-settings-note">{t('tv.systemHandedOff')}</p>
          )}
        </section>

        <section className="tv-settings-group">
          <button
            type="button"
            className="tv-action-btn tv-exit-btn"
            data-tv-focusable="true"
            data-tv-id="exit-tv"
            onClick={() => props.onUpdateDisplay({ tvMode: false })}
          >
            {t('tv.exitTvMode')}
          </button>
          <p className="tv-settings-note">{t('tv.settingsDesktopNote')}</p>
        </section>
      </div>
    );
  };

  const renderWeb = (tabId: string, bookmarkId: string) => {
    const bookmark =
      bookmarks.find((b) => b.id === bookmarkId) ?? props.activeWebBookmark;
    return (
      <div className="tv-web">
        <div className="tv-web-bar">
          <button
            type="button"
            className="tv-web-btn"
            data-tv-focusable="true"
            data-tv-id="web-back"
            disabled={props.webNav?.canGoBack !== true}
            onClick={() => void window.nassau?.webBack()}
            aria-label={t('web.back')}
          >
            <ArrowLeft size={28} />
          </button>
          <button
            type="button"
            className="tv-web-btn"
            data-tv-focusable="true"
            data-tv-id="web-forward"
            disabled={props.webNav?.canGoForward !== true}
            onClick={() => void window.nassau?.webForward()}
            aria-label={t('web.forward')}
          >
            <ArrowRight size={28} />
          </button>
          <button
            type="button"
            className="tv-web-btn tv-web-page-btn"
            data-tv-focusable="true"
            data-tv-id="web-page"
            data-tv-page="true"
            data-tv-focus-first="true"
            onClick={() => void window.nassau?.webSendKey('Enter')}
          >
            {t('tv.webPage')}
          </button>
          <span className="tv-web-title">{bookmark?.title ?? ''}</span>
          <span className="tv-web-hint">{t('tv.webHint')}</span>
        </div>
        <div className="tv-web-host">
          <WebView
            bookmark={bookmark}
            navState={props.webNav}
            onBack={() => void window.nassau?.webBack()}
            onForward={() => void window.nassau?.webForward()}
            onAddBookmark={() => goSection(tabId, null)}
          />
        </div>
      </div>
    );
  };

  const renderDetail = () => {
    if (screen.kind !== 'detail') return null;
    const item = screen.itemId
      ? (state.items.find((i) => i.id === screen.itemId) ?? null)
      : null;
    const bookmark = screen.bookmarkId
      ? (bookmarks.find((b) => b.id === screen.bookmarkId) ?? null)
      : null;
    const snapshotArt =
      item?.sourceType === 'channel' && item.streamUrl
        ? snapshots[snapshotKeyForUrl(item.streamUrl)]?.dataUrl
        : undefined;
    return (
      <TvDetail
        item={item}
        bookmark={bookmark}
        siblingIds={detailSiblings}
        index={detailIndex}
        snapshotArt={snapshotArt}
        playLog={state.playLog}
        manualOpen={manualOpen}
        closeSignal={detailCloseSignal}
        onOverlayChange={setDetailOverlayOpen}
        onFlip={flipDetail}
        onPlay={() => {
          if (item) activateItem(item);
        }}
        onOpenMenu={handleOptionsCommand}
        onToggleFavorite={() => {
          if (item) props.onToggleFavorite(item);
        }}
        onOpenSite={() => {
          if (bookmark) {
            props.onOpenBookmark(bookmark);
            setScreen({ kind: 'web', tabId: bookmark.tabId, bookmarkId: bookmark.id });
          }
        }}
        onManualOpenChange={setManualOpen}
      />
    );
  };

  /* --- Options sheet --- */

  const optionsActions = (): { id: string; label: string; run: () => void }[] => {
    if (!options) return [];
    switch (options.kind) {
      case 'item': {
        if (optionsMode === 'progress') {
          const current = progressOf(options.item);
          return (['not-started', 'in-progress', 'completed'] as const).map((p) => ({
            id: `progress-${p}`,
            label: `${current === p ? '✓ ' : ''}${
              p === 'completed'
                ? t('detail.progressCompleted')
                : p === 'in-progress'
                  ? t('detail.progressInProgress')
                  : t('detail.progressNotStarted')
            }`,
            run: () => {
              props.onPatchItem(options.item.id, { progress: p });
              closeOptions();
            },
          }));
        }
        return [
          {
            id: 'play',
            label: t('grid.launchPlay'),
            run: () => {
              setOptions(null);
              activateItem(options.item);
            },
          },
          {
            id: 'favorite',
            label: options.item.favorite ? t('iptv.unfavorite') : t('iptv.favorite'),
            run: () => {
              props.onPatchItem(options.item.id, { favorite: options.item.favorite !== true });
              closeOptions();
            },
          },
          {
            id: 'progress',
            label: t('detail.updateProgress'),
            run: () => setOptionsMode('progress'),
          },
          {
            id: 'edit',
            label: t('grid.editItem'),
            run: () => {
              setOptions(null);
              props.onEditItem(options.item);
            },
          },
          {
            id: 'delete',
            label: t('grid.deleteItem'),
            run: () => {
              setOptions(null);
              props.onDeleteItem(options.item);
            },
          },
        ];
      }
      case 'channel':
        return [
          {
            id: 'play',
            label: t('tv.playChannel'),
            run: () => {
              setOptions(null);
              props.onPlayChannel(options.item);
            },
          },
          {
            id: 'favorite',
            label: options.item.favorite ? t('iptv.unfavorite') : t('iptv.favorite'),
            run: () => {
              setOptions(null);
              props.onToggleFavorite(options.item);
            },
          },
          {
            id: 'delete',
            label: t('confirm.removeChannel'),
            run: () => {
              setOptions(null);
              props.onDeleteChannel(options.item);
            },
          },
        ];
      case 'subsection':
        return [
          {
            id: 'open',
            label: t('tv.openFolder'),
            run: () => {
              setOptions(null);
              props.onOpenSubsection(options.sub);
              goSection(options.sub.tabId, options.sub.id);
            },
          },
          {
            id: 'edit',
            label: t('grid.editSubsection'),
            run: () => {
              setOptions(null);
              props.onEditSubsection(options.sub);
            },
          },
          {
            id: 'delete',
            label: t('grid.deleteSubsection'),
            run: () => {
              setOptions(null);
              props.onDeleteSubsection(options.sub);
            },
          },
        ];
      case 'bookmark':
        return [
          {
            id: 'open',
            label: t('tv.openSite'),
            run: () => {
              setOptions(null);
              props.onOpenBookmark(options.bookmark);
              setScreen({
                kind: 'web',
                tabId: options.bookmark.tabId,
                bookmarkId: options.bookmark.id,
              });
            },
          },
          {
            id: 'rename',
            label: t('web.rename'),
            run: () => {
              setOptions(null);
              props.onRenameBookmark(options.bookmark);
            },
          },
          {
            id: 'remove',
            label: t('web.remove'),
            run: () => {
              setOptions(null);
              props.onRemoveBookmark(options.bookmark);
            },
          },
        ];
      default:
        return [];
    }
  };

  const optionsTitle = !options
    ? ''
    : options.kind === 'subsection'
      ? options.sub.name
      : options.kind === 'bookmark'
        ? options.bookmark.title
        : options.item.title;

  const railActive =
    screen.kind === 'home'
      ? 'home'
      : screen.kind === 'search'
        ? 'search'
        : screen.kind === 'settings' || screen.kind === 'theme-editor'
          ? 'settings'
          : screen.kind === 'detail'
            ? screen.returnTo.kind === 'section' || screen.returnTo.kind === 'web'
              ? screen.returnTo.tabId
              : 'home'
            : screen.tabId;

  const attractItems = useMemo(() => {
    const seen = new Set<string>();
    const out: { title: string; sub: string; art: string }[] = [];
    const push = (info: { title: string; sub: string; art: string } | null) => {
      if (info?.art && !seen.has(info.art)) {
        seen.add(info.art);
        out.push(info);
      }
    };
    recentItems.forEach((item) => push(describeFocusCard(`item-${item.id}`)));
    state.items.forEach((item) => push(describeFocusCard(`item-${item.id}`)));
    bookmarks.forEach((b) => push(describeFocusCard(`bm-${b.id}`)));
    return out.slice(0, 12);
  }, [bookmarks, describeFocusCard, recentItems, state.items]);
  const attractItem =
    attractItems.length > 0 ? attractItems[attractIndex % attractItems.length] : null;

  const showFocusBackdrop =
    backdropMode === 'focused' &&
    (screen.kind === 'home' || screen.kind === 'section') &&
    Boolean(focusedCard?.art);

  return (
    <div
      className="tv-shell"
      style={themeStyle}
      data-tv-theme={effectiveTheme.id}
      data-tv-chroma={tvChromaMode(effectiveTheme)}
      data-tv-rail={effectiveTheme.tokens.rail.mode}
      data-tv-rail-position={effectiveTheme.tokens.rail.position}
      data-tv-home-layout={homeLayout}
      data-tv-card-size={effectiveTheme.tokens.card.size}
      data-tv-section-view={sectionView}
      data-tv-backdrop={backdropMode}
      onFocusCapture={handleShellFocus}
      onClickCapture={() => {
        if (attractOn) exitAttract();
      }}
    >
      <div
        className="tv-bg-layer"
        style={themeBackground ? { background: themeBackground } : undefined}
        aria-hidden="true"
      />
      {showFocusBackdrop && (
        <div className="tv-focus-backdrop" aria-hidden="true">
          <img
            key={focusedCard?.art}
            src={focusedCard?.art}
            alt=""
            decoding="async"
          />
          <div className="tv-focus-backdrop-scrim" />
        </div>
      )}
      <header className="tv-topbar">
        <span className="tv-wordmark">nassau</span>
        <span className="tv-topbar-section">{screenTitle}</span>
        <span className="tv-topbar-spacer" />
        {tvRemoteStatus?.enabled && (
          <span className="tv-remote-status">
            <span className="tv-remote-dot" aria-hidden="true" />
            {(tvRemoteStatus.devices?.length ?? 0) > 0
              ? t('tv.remoteConnected')
              : t('tv.remoteReady')}
          </span>
        )}
        <span className="tv-clock">{timeLabel}</span>
      </header>

      <div className="tv-body">
        <nav className="tv-rail" aria-label={t('tv.navLabel')}>
          <button
            type="button"
            className={`tv-rail-btn ${railActive === 'home' ? 'is-active' : ''}`}
            data-tv-focusable="true"
            data-tv-id="rail-home"
            aria-label={t('tv.home')}
            title={t('tv.home')}
            onClick={goHome}
          >
            <Home size={30} />
            <span className="tv-rail-label">{t('tv.home')}</span>
          </button>
          {tabs.map((tab) => (
            <button
              type="button"
              key={tab.id}
              className={`tv-rail-btn ${railActive === tab.id ? 'is-active' : ''}`}
              data-tv-focusable="true"
              data-tv-id={`rail-${tab.id}`}
              aria-label={tab.name}
              title={tab.name}
              onClick={() => goSection(tab.id, null)}
            >
              {renderTabIcon(tab.icon, 30)}
              <span className="tv-rail-label">{tab.name}</span>
            </button>
          ))}
          <button
            type="button"
            className={`tv-rail-btn ${railActive === 'search' ? 'is-active' : ''}`}
            data-tv-focusable="true"
            data-tv-id="rail-search"
            aria-label={t('tv.search')}
            title={t('tv.search')}
            onClick={() => navigate({ kind: 'search' })}
          >
            <Search size={30} />
            <span className="tv-rail-label">{t('tv.search')}</span>
          </button>
          <button
            type="button"
            className={`tv-rail-btn ${railActive === 'settings' ? 'is-active' : ''}`}
            data-tv-focusable="true"
            data-tv-id="rail-settings"
            aria-label={t('tv.settings')}
            title={t('tv.settings')}
            onClick={() => navigate({ kind: 'settings' })}
          >
            <SettingsIcon size={30} />
            <span className="tv-rail-label">{t('tv.settings')}</span>
          </button>
        </nav>

        <main
          className="tv-main"
          onScroll={(e) => {
            const el = e.currentTarget;
            if (el.scrollTop + el.clientHeight > el.scrollHeight - 800) {
              for (const key of Object.keys(gridTotalsRef.current)) growGrid(key);
            }
          }}
        >
          {screen.kind === 'home' && renderHome()}
          {screen.kind === 'section' &&
            renderSection(screen.tabId, screen.subsectionId)}
          {screen.kind === 'search' && renderSearch()}
          {screen.kind === 'settings' && renderSettings()}
          {screen.kind === 'theme-editor' && editorDraft && editorBase && (
            <TvThemeEditor
              t={t}
              draft={editorDraft}
              baseName={editorBase.name}
              onDraftChange={setEditorDraft}
              onReset={resetThemeEditor}
              onDiscard={discardThemeEditor}
              backSignal={editorBackSignal}
              saveName={saveName}
              onSaveNameChange={setSaveName}
              onSave={() => void saveThemeEditor()}
              saving={editorSaving}
              saveError={editorSaveError}
              savedName={editorSavedName}
              onDone={discardThemeEditor}
            />
          )}
          {screen.kind === 'web' && renderWeb(screen.tabId, screen.bookmarkId)}
          {screen.kind === 'detail' && renderDetail()}
        </main>
      </div>

      <footer className="tv-hints" aria-hidden="true">
        <span>{t('tv.hintNav')}</span>
        <span>{t('tv.hintSelect')}</span>
        <span>{t('tv.hintBack')}</span>
        <span>{t('tv.hintOptions')}</span>
      </footer>

      {attractOn && attractItem && (
        <div className="tv-attract" aria-hidden="true">
          <img
            key={attractItem.art}
            className="tv-attract-art"
            src={attractItem.art}
            alt=""
            decoding="async"
          />
          <div className="tv-attract-scrim" />
          <div className="tv-attract-text">
            <div className="tv-attract-title">{attractItem.title}</div>
            {attractItem.sub && <div className="tv-attract-sub">{attractItem.sub}</div>}
            <div className="tv-attract-hint">{t('tv.attractHint')}</div>
          </div>
        </div>
      )}

      {connectOpen && (
        <div className="tv-connect-scrim">
          <div
            className={`tv-connect-card ${
              tvRemoteStatus?.pairingLocked ? 'is-locked' : ''
            }`}
            role="dialog"
            aria-label={t('tv.connectTitle')}
            ref={connectRef}
          >
            <div className="tv-connect-title">{t('tv.connectTitle')}</div>
            {tvRemoteStatus?.running && tvRemoteStatus.qrDataUrl ? (
              <img
                className="tv-connect-qr"
                src={tvRemoteStatus.qrDataUrl}
                alt={t('settings.tvRemoteQrAlt')}
              />
            ) : (
              <div className="tv-connect-starting">
                {tvRemoteStatus?.pairingExpired
                  ? t('tv.connectExpired')
                  : t('tv.connectStarting')}
              </div>
            )}
            {tvRemoteStatus?.url && (
              <div className="tv-connect-url">{tvRemoteStatus.url}</div>
            )}
            {tvRemoteStatus?.pairingCode && (
              <div
                className="tv-connect-code"
                aria-label={t('settings.tvRemoteCodeLabel')}
              >
                {tvRemoteStatus.pairingCode}
              </div>
            )}
            <div
              className={`tv-connect-hint ${
                tvRemoteStatus?.pairingLocked ? 'is-locked' : ''
              }`}
              aria-live="polite"
            >
              {controllerNote
                ? t('tv.controllerConnectedNote')
                : tvRemoteStatus?.pairingLocked
                  ? t('tv.connectLocked')
                  : justPaired
                  ? t('tv.connectPaired')
                  : tvRemoteStatus?.pairingExpired
                    ? t('tv.connectExpired')
                    : (tvRemoteStatus?.devices?.length ?? 0) > 0
                      ? t('tv.connectAlreadyPaired')
                      : t('tv.connectHint')}
            </div>
            <div className="tv-connect-warning">{t('tv.connectWarning')}</div>
            <div className="tv-connect-actions">
              <button
                type="button"
                className="tv-action-btn tv-connect-continue"
                data-tv-focusable="true"
                data-tv-id="connect-continue"
                data-tv-focus-first="true"
                onClick={() => {
                  connectAutoRef.current = false;
                  setConnectOpen(false);
                }}
              >
                {t('tv.connectContinue')}
              </button>
              {tvRemoteStatus?.running && (
                <button
                  type="button"
                  className="tv-action-btn"
                  data-tv-focusable="true"
                  data-tv-id="connect-refresh"
                  onClick={props.onTvRemoteRefreshPairing}
                >
                  <RefreshCw size={24} />
                  <span>{t('settings.tvRemoteRefresh')}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {options && (
        <div className="tv-options-scrim">
          <div
            className="tv-options-sheet"
            role="menu"
            aria-label={optionsTitle}
            ref={optionsSheetRef}
          >
            <div className="tv-options-title">{optionsTitle}</div>
            {optionsActions().map((action, idx) => (
              <button
                type="button"
                key={action.id}
                className="tv-options-action"
                data-tv-focusable="true"
                data-tv-id={`opt-${action.id}`}
                data-tv-focus-first={idx === 0 ? 'true' : undefined}
                onClick={action.run}
              >
                {action.label}
              </button>
            ))}
            <button
              type="button"
              className="tv-options-action tv-options-cancel"
              data-tv-focusable="true"
              data-tv-id="opt-cancel"
              onClick={closeOptions}
            >
              {t('common.cancel')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};


interface TvChannelCardProps {
  item: LibraryEntry;
  first: boolean;
  gridKey?: string;
  gridIndex?: number;
  snapshot?: SnapshotEntry;
  previewing: boolean;
  onActivate: () => void;
  onPreviewStart: () => void;
  onPreviewStop: () => void;
  onPlaybackResult: (streamUrl: string, ok: boolean) => void;
}

/**
 * TV channel card: snapshot frame art with the channel logo as a
 * chip (desktop card precedence), and a muted live preview of the
 * single focused card. Focus arrives from D-pad moves (real DOM
 * focus) and from the mouse alike.
 */
const TvChannelCard: React.FC<TvChannelCardProps> = ({
  item,
  first,
  gridKey,
  gridIndex,
  snapshot,
  previewing,
  onActivate,
  onPreviewStart,
  onPreviewStop,
  onPlaybackResult,
}) => {
  const t = useT();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [previewLive, setPreviewLive] = useState(false);
  const logoUrl = sanitizeLogoUrlForOrigin(item.logoUrl, item.channelOrigin === 'user');
  const showSnapshot = Boolean(snapshot?.dataUrl);
  const previewActive = previewing && Boolean(item.streamUrl);

  useEffect(() => {
    if (!previewActive || !item.streamUrl) {
      setPreviewLive(false);
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    const cleanup = attachStream(video, item.streamUrl, {
      lowestQuality: true,
      allowPrivateHosts: item.channelOrigin === 'user',
      onFatalError: () => {
        if (item.streamUrl) onPlaybackResult(item.streamUrl, false);
        setPreviewLive(false);
      },
    });
    const onPlaying = () => {
      setPreviewLive(true);
      if (item.streamUrl) onPlaybackResult(item.streamUrl, true);
    };
    video.addEventListener('playing', onPlaying);
    video.play().catch(() => undefined);
    return () => {
      video.removeEventListener('playing', onPlaying);
      cleanup();
      setPreviewLive(false);
    };
  }, [previewActive, item.streamUrl, item.channelOrigin, onPlaybackResult]);

  return (
    <div className="tv-card-wrap tv-card-wide">
      <button
        type="button"
        className="tv-card tv-channel-card"
        data-tv-focusable="true"
        data-tv-id={`item-${item.id}`}
        data-tv-focus-first={first ? 'true' : undefined}
        data-tv-grid-key={gridKey}
        data-tv-grid-index={gridIndex}
        onClick={onActivate}
        onFocus={onPreviewStart}
        onBlur={onPreviewStop}
        onMouseEnter={onPreviewStart}
        onMouseLeave={onPreviewStop}
      >
        <span className="tv-card-art">
          {showSnapshot ? (
            <img
              className="tv-snapshot"
              src={snapshot?.dataUrl}
              alt=""
              loading="lazy"
              decoding="async"
            />
          ) : logoUrl ? (
            <img src={logoUrl} alt="" loading="lazy" decoding="async" />
          ) : (
            <Tv size={64} />
          )}
          {previewActive && (
            <video
              ref={videoRef}
              className={`tv-preview-video ${previewLive ? 'is-live' : ''}`}
              muted
              playsInline
              autoPlay
              aria-label={t('iptv.livePreview')}
            />
          )}
          {(previewLive || showSnapshot) && logoUrl && (
            <span className="tv-logo-chip" aria-hidden="true">
              <img src={logoUrl} alt="" loading="lazy" decoding="async" />
            </span>
          )}
          {item.favorite && (
            <span className="tv-fav-badge" aria-hidden="true">
              <Star size={22} fill="#facc15" color="#facc15" />
            </span>
          )}
          {previewActive && (
            <span className="tv-preview-pill" aria-hidden="true">
              {previewLive ? t('iptv.livePreview') : t('iptv.playerConnecting')}
            </span>
          )}
        </span>
        <span className="tv-card-title">{item.title}</span>
        {item.subtitle && <span className="tv-card-sub">{item.subtitle}</span>}
      </button>
    </div>
  );
};
