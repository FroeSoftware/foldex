import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createInitialState } from './data/seedData';
import {
  DEFAULT_ICON_VARIANT,
  defaultTabIcon,
  DisplaySettings,
  FileResolutionInfo,
  isIconVariant,
  isTabIcon,
  TabIcon,
  NassauState,
  IptvChannelInfo,
  IptvHealthMap,
  LibraryEntry,
  RecheckProposalInfo,
  RecentEntry,
  ScanFolderResultInfo,
  SourceType,
  SubsectionItem,
  SystemEmulatorOptionsInfo,
  TabItem,
  TabKind,
  TrimColorOption,
  TrimSettings,
  TvRemoteCommand,
  TvRemoteStatus,
  WebBookmark,
  WebNavState,
} from './types';
import { fileBaseName, isVideoPath, toMediaUrl } from './utils/mediaUrl';
import { TopMenuBar } from './components/TopMenuBar';
import { Sidebar } from './components/Sidebar';
import { LibraryGrid } from './components/LibraryGrid';
import { MiniAudioBar } from './components/MiniAudioBar';
import { SettingsModal } from './components/SettingsModal';
import { ConfirmDialog, ItemModal, SubsectionModal, TabModal } from './components/Modals';
import {
  RecheckModal,
  ScanImportChoice,
  ScanPreviewEntry,
  ScanPreviewModal,
} from './components/ScanPreviewModal';
import { IptvView } from './components/IptvView';
import { TvShell } from './components/tv/TvShell';
import { RemotePopup } from './components/RemotePopup';
import { WebView } from './components/WebView';
import { WebBookmarkModal } from './components/WebBookmarkModal';
import { ChannelFormData, ChannelModal, PlaylistModal } from './components/IptvModals';
import { LocaleProvider, languageDir, makeTranslate } from './i18n';
import {
  countryNameForCode,
  filterNewChannels,
  nameFromStreamUrl,
  parseM3u,
  snapshotKeyForUrl,
  streamUrlKey,
} from './utils/m3u';
import { sanitizeLogoUrl } from './utils/urlSafety';
import { DropPosition, moveTabBy, moveTabRelative } from './utils/tabOrder';
import { isOverlayOpen } from './utils/overlay';
import { runHealthChecks } from './utils/iptvHealth';
import { accumulatePlaytime, appendPlaySession } from './utils/detail';
import { useGamepadCommands } from './hooks/useGamepad';

function reorderByIds<T extends { id: string; order: number }>(
  list: T[],
  dragId: string,
  targetId: string
): T[] {
  const ordered = [...list].sort((a, b) => a.order - b.order);
  const fromIdx = ordered.findIndex((x) => x.id === dragId);
  const toIdx = ordered.findIndex((x) => x.id === targetId);
  if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return list;
  const [moved] = ordered.splice(fromIdx, 1);
  ordered.splice(toIdx, 0, moved);
  return ordered.map((item, idx) => ({ ...item, order: idx }));
}

function coverKindFor(tabId: string, tabName: string | undefined, sourceType: SourceType): string {
  const key = `${tabId} ${tabName ?? ''}`.toLowerCase();
  if (key.includes('movie')) return 'movie';
  if (key.includes('show')) return 'show';
  if (key.includes('music')) return 'music';
  if (key.includes('game')) return 'game';
  if (sourceType === 'movie' || sourceType === 'show' || sourceType === 'music') {
    return sourceType;
  }
  return 'game';
}

function needsAutoCover(item: LibraryEntry): boolean {
  if (item.sourceType === 'channel') return false;
  return !item.coverImage || item.coverImage.startsWith('data:image/svg+xml');
}

/** Detail page would look a description up online for this item. */
function needsMetadataLookup(item: LibraryEntry): boolean {
  if (item.sourceType === 'channel') return false;
  return !item.metadata?.summary;
}

function sanitizeSubsectionParents(subsections: SubsectionItem[]): SubsectionItem[] {
  const byId = new Map(subsections.map((s) => [s.id, s]));
  return subsections.map((sub) => {
    let parentId = sub.parentId ?? null;
    if (parentId !== null) {
      const parent = byId.get(parentId);
      if (!parent || parent.tabId !== sub.tabId || parentId === sub.id) {
        parentId = null;
      } else {
        const visited = new Set<string>([sub.id]);
        let cursor: SubsectionItem | undefined = parent;
        while (cursor) {
          if (visited.has(cursor.id)) {
            parentId = null;
            break;
          }
          visited.add(cursor.id);
          cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
        }
      }
    }
    return parentId === (sub.parentId ?? null) ? sub : { ...sub, parentId };
  });
}

function subsectionTrail(
  sub: SubsectionItem,
  subsections: SubsectionItem[]
): SubsectionItem[] {
  const byId = new Map(subsections.map((s) => [s.id, s]));
  const chain: SubsectionItem[] = [];
  const visited = new Set<string>();
  let cursor: SubsectionItem | undefined = sub;
  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    chain.unshift(cursor);
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  return chain;
}

const TRIM_COLOR_MAP: Record<Exclude<TrimColorOption, 'chroma' | 'custom'>, string> = {
  'ubuntu-orange': '#e95420',
  'chroma-violet': '#8b5cf6',
  'electric-cyan': '#06b6d4',
  emerald: '#10b981',
  rose: '#f43f5e',
  'amber-gold': '#f59e0b',
};

/* --- TV Remote focus navigation ---
 * D-pad movement over the existing UI: collect visible interactive
 * elements, move a visible focus highlight geometrically, and
 * activate with click(). Cards are divs, so they are included by
 * class; real focus is also set so keyboard text lands in inputs. */
const REMOTE_FOCUS_SELECTOR = [
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'a[href]',
  '.media-card',
  '.sidebar-row',
  '.web-bookmark-row',
  '.settings-nav-item',
].join(', ');

function remoteFocusables(): HTMLElement[] {
  const all = Array.from(document.querySelectorAll<HTMLElement>(REMOTE_FOCUS_SELECTOR));
  return all.filter((el) => {
    // Card/row hover tools live inside the card itself; the card is
    // the focus target, not its tiny inner buttons.
    const cardAncestor = el.closest('.media-card, .sidebar-row, .web-bookmark-row');
    if (cardAncestor && cardAncestor !== el) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return false;
    const style = window.getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none';
  });
}

function setRemoteFocus(el: HTMLElement | null): void {
  document
    .querySelectorAll('.remote-focus')
    .forEach((node) => node.classList.remove('remote-focus'));
  if (!el) return;
  el.classList.add('remote-focus');
  if (!el.hasAttribute('tabindex') && !/^(BUTTON|INPUT|SELECT|TEXTAREA|A)$/.test(el.tagName)) {
    el.setAttribute('tabindex', '-1');
  }
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function currentRemoteFocus(list: HTMLElement[]): HTMLElement | null {
  const marked = document.querySelector<HTMLElement>('.remote-focus');
  if (marked && list.includes(marked)) return marked;
  const active = document.activeElement as HTMLElement | null;
  if (active && list.includes(active)) return active;
  return null;
}

function remoteMoveFocus(dir: 'up' | 'down' | 'left' | 'right'): void {
  const list = remoteFocusables();
  if (list.length === 0) return;
  const current = currentRemoteFocus(list);
  if (!current) {
    // Prefer the first library/channel card, else the first element.
    const firstCard = list.find((el) => el.classList.contains('media-card'));
    setRemoteFocus(firstCard ?? list[0]);
    return;
  }
  const from = current.getBoundingClientRect();
  const cx = from.left + from.width / 2;
  const cy = from.top + from.height / 2;
  let best: HTMLElement | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const el of list) {
    if (el === current) continue;
    const r = el.getBoundingClientRect();
    const dx = r.left + r.width / 2 - cx;
    const dy = r.top + r.height / 2 - cy;
    const primary = dir === 'left' ? -dx : dir === 'right' ? dx : dir === 'up' ? -dy : dy;
    if (primary <= 4) continue;
    const perpendicular = dir === 'left' || dir === 'right' ? Math.abs(dy) : Math.abs(dx);
    const score = primary + perpendicular * 2.5;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }
  if (best) setRemoteFocus(best);
}

function remoteActivateFocus(): void {
  const list = remoteFocusables();
  const current = currentRemoteFocus(list);
  if (!current) {
    remoteMoveFocus('down');
    return;
  }
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(current.tagName)) {
    current.focus();
    return;
  }
  current.click();
}

/** Desktop Options command: open the focused element's context menu. */
function remoteOptionsFocus(): void {
  const current = currentRemoteFocus(remoteFocusables());
  if (!current) return;
  const rect = current.getBoundingClientRect();
  current.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
    })
  );
}

export const App: React.FC = () => {
  const [state, setState] = useState<NassauState>(() => createInitialState());
  const language = state.display.language ?? 'en';
  const t = useMemo(() => makeTranslate(language), [language]);

  useEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = languageDir(language);
  }, [language]);
  const [loaded, setLoaded] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const [pausedByLaunch, setPausedByLaunch] = useState(false);

  // Modal states
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'display' | 'audio' | 'about'>('display');
  const [tabModalOpen, setTabModalOpen] = useState(false);
  const [editingTab, setEditingTab] = useState<TabItem | null>(null);
  const [editingTabFocus, setEditingTabFocus] = useState<'name' | 'icon'>('name');
  const [topMenuOpen, setTopMenuOpen] = useState(false);
  const [sidebarMenuOpen, setSidebarMenuOpen] = useState(false);
  const [subModalOpen, setSubModalOpen] = useState(false);
  const [editingSub, setEditingSub] = useState<SubsectionItem | null>(null);
  const [itemModalOpen, setItemModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<LibraryEntry | null>(null);
  const [scanResult, setScanResult] = useState<ScanFolderResultInfo | null>(null);
  const [scanEntries, setScanEntries] = useState<ScanPreviewEntry[]>([]);
  const [scanOpen, setScanOpen] = useState(false);
  const [channelModalOpen, setChannelModalOpen] = useState(false);
  const [playlistModalOpen, setPlaylistModalOpen] = useState(false);
  const [recheckProposals, setRecheckProposals] = useState<RecheckProposalInfo[]>([]);
  const [recheckOpen, setRecheckOpen] = useState(false);
  const [emulatorSystems, setEmulatorSystems] = useState<SystemEmulatorOptionsInfo[]>([]);

  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    onConfirm: () => void;
  } | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const saved = await window.nassau?.loadState();
        if (active && saved && Array.isArray(saved.tabs) && saved.tabs.length > 0) {
          const rawStyle = String(saved.display?.visualStyle ?? 'ubuntu-default');
          const visualStyle =
            rawStyle === 'chroma' || rawStyle === 'liquid-glass-chroma'
              ? 'chroma'
              : 'ubuntu-default';
          const recent = Array.isArray(saved.recent)
            ? saved.recent.filter(
                (r) => r.kind === 'subsection' && typeof r.subsectionId === 'string' && r.subsectionId.length > 0
              )
            : [];
          const fallbackTrim = createInitialState().trim;
          const migratedTabs: TabItem[] = saved.tabs.map((tab) => ({
            ...tab,
            kind: tab.kind ?? 'library',
            icon: isTabIcon(tab.icon) ? tab.icon : defaultTabIcon(tab.kind),
          }));
          let iptvSeeded = saved.iptvSeeded === true;
          if (!iptvSeeded) {
            const musicIdx = migratedTabs.findIndex((tab) => tab.id === 'music');
            const iptvTab: TabItem = { id: 'iptv', name: 'IPTV', icon: 'antenna', kind: 'iptv' };
            if (musicIdx >= 0) migratedTabs.splice(musicIdx + 1, 0, iptvTab);
            else migratedTabs.push(iptvTab);
            iptvSeeded = true;
          }
          setState({
            ...saved,
            tabs: migratedTabs,
            iptvSeeded,
            webBookmarks: Array.isArray(saved.webBookmarks) ? saved.webBookmarks : [],
            recent,
            subsections: sanitizeSubsectionParents(
              Array.isArray(saved.subsections) ? saved.subsections : []
            ),
            display: (() => {
              // Strip the pre-release snapshotInterval field if an old
              // state file still carries it. Existing profiles keep
              // their saved snapshot choice; profiles that predate the
              // toggle keep the old default (on). Fresh profiles seed
              // snapshots off (see seedData).
              const { snapshotInterval: _legacyInterval, ...restDisplay } =
                saved.display as typeof saved.display & { snapshotInterval?: string };
              return {
                ...restDisplay,
                visualStyle,
                channelSnapshots: restDisplay.channelSnapshots ?? true,
                iconVariant: isIconVariant(restDisplay.iconVariant)
                  ? restDisplay.iconVariant
                  : DEFAULT_ICON_VARIANT,
              };
            })(),
            trim: saved.trim ? { ...fallbackTrim, ...saved.trim } : fallbackTrim,
          });
        }
      } finally {
        if (active) setLoaded(true);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    if (!loaded) return;
    const timer = window.setTimeout(() => {
      window.nassau?.saveState(state);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [state, loaded]);

  // Apply the icon variant live (window/taskbar icon + launcher
  // override in main). Main also applies it on save and at startup,
  // so this is the immediate path for picker clicks.
  useEffect(() => {
    if (!loaded) return;
    void window.nassau?.setIconVariant(state.display.iconVariant ?? DEFAULT_ICON_VARIANT);
  }, [loaded, state.display.iconVariant]);

  // Dragging a file over the window must never navigate the app to it.
  useEffect(() => {
    const prevent = (e: DragEvent) => e.preventDefault();
    window.addEventListener('dragover', prevent);
    window.addEventListener('drop', prevent);
    return () => {
      window.removeEventListener('dragover', prevent);
      window.removeEventListener('drop', prevent);
    };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const autoFetchCoversRef = useRef(true);
  useEffect(() => {
    autoFetchCoversRef.current = state.display.autoFetchCovers !== false;
  }, [state.display.autoFetchCovers]);

  // Online lookups send titles to Steam/iTunes/Wikipedia/TVMaze/
  // MusicBrainz, so automatic fetching (covers and detail
  // descriptions) asks first (M7). The manual Fetch Cover button
  // is user-initiated and does not need this consent.
  const coverConsentRef = useRef(false);
  useEffect(() => {
    coverConsentRef.current = state.display.coverFetchConsent === true;
  }, [state.display.coverFetchConsent]);
  const [coverConsentOpen, setCoverConsentOpen] = useState(false);
  const coverConsentAskedRef = useRef(false);

  const fetchAndApplyCover = async (itemId: string) => {
    // Auto-fetch only: the Settings toggle is honored strictly, including
    // mid-backfill. (The manual Fetch Cover button is a separate,
    // user-initiated path.) Main re-checks consent and reads the
    // title/kind from its validated state (audit B7) — only the
    // itemId crosses.
    if (!autoFetchCoversRef.current) return;
    if (!coverConsentRef.current) return;
    if (!window.nassau?.fetchCover) return;
    let res = await window.nassau.fetchCover({ itemId });
    if (!res?.ok) {
      // A just-added item may not be in main's state yet (saves are
      // debounced); one retry after the save lands. A genuine
      // no-cover result hits main's negative cache, so this is cheap.
      await new Promise((resolve) => window.setTimeout(resolve, 450));
      if (!autoFetchCoversRef.current || !coverConsentRef.current) return;
      res = await window.nassau.fetchCover({ itemId });
    }
    if (!autoFetchCoversRef.current) return;
    if (!res?.ok || !res.coverPath) return;
    const coverPath = res.coverPath;
    setState((prev) => ({
      ...prev,
      items: prev.items.map((i) =>
        i.id === itemId && needsAutoCover(i) ? { ...i, coverImage: coverPath } : i
      ),
    }));
  };

  const coverBackfillStartedRef = useRef(false);
  useEffect(() => {
    if (!loaded || coverBackfillStartedRef.current) return;
    if (state.display.autoFetchCovers === false) return;
    if (state.display.coverFetchConsent === undefined) {
      // Ask when anything would be looked up — a missing cover or
      // a detail description. Gating the prompt on covers alone
      // left users whose covers were complete with descriptions
      // silently blocked and no visible way to allow them.
      if (
        state.items.some((i) => needsAutoCover(i) || needsMetadataLookup(i)) &&
        !coverConsentAskedRef.current
      ) {
        coverConsentAskedRef.current = true;
        setCoverConsentOpen(true);
      }
      return;
    }
    if (state.display.coverFetchConsent !== true) return;
    coverBackfillStartedRef.current = true;
    let cancelled = false;
    (async () => {
      const queue = state.items.filter(needsAutoCover);
      for (const item of queue) {
        if (cancelled || !autoFetchCoversRef.current) break;
        await fetchAndApplyCover(item.id);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loaded, state.display.autoFetchCovers, state.display.coverFetchConsent]);

  const handleCoverConsent = (granted: boolean) => {
    setCoverConsentOpen(false);
    setState((prev) => ({
      ...prev,
      display: { ...prev.display, coverFetchConsent: granted },
    }));
  };

  const showToast = (msg: string) => setToast(msg);

  const activeTab = useMemo(
    () => state.tabs.find((t) => t.id === state.activeTabId) ?? state.tabs[0],
    [state.tabs, state.activeTabId]
  );

  const activeSubsection = useMemo(
    () =>
      state.activeSubsectionId
        ? state.subsections.find(
            (s) => s.id === state.activeSubsectionId && s.tabId === activeTab.id
          ) ?? null
        : null,
    [state.subsections, state.activeSubsectionId, activeTab.id]
  );

  const allTabSubsections = useMemo(
    () => state.subsections.filter((s) => s.tabId === activeTab.id),
    [state.subsections, activeTab.id]
  );

  const activeTrail = useMemo(
    () => (activeSubsection ? subsectionTrail(activeSubsection, state.subsections) : []),
    [activeSubsection, state.subsections]
  );

  const tabSubsections = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const parentKey = activeSubsection?.id ?? null;
    const list = state.subsections.filter((s) => {
      if (s.tabId !== activeTab.id) return false;
      if (q) return s.name.toLowerCase().includes(q);
      return (s.parentId ?? null) === parentKey;
    });
    return [...list].sort((a, b) => {
      if (state.sortMode === 'name-asc') return a.name.localeCompare(b.name);
      if (state.sortMode === 'name-desc') return b.name.localeCompare(a.name);
      if (state.sortMode === 'recent') return b.createdAt - a.createdAt;
      return a.order - b.order;
    });
  }, [state.subsections, activeTab.id, activeSubsection, state.sortMode, searchQuery]);

  const allTabItems = useMemo(
    () => state.items.filter((i) => i.tabId === activeTab.id),
    [state.items, activeTab.id]
  );

  const visibleItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = state.items.filter((item) => {
      if (item.tabId !== activeTab.id) return false;
      if (q) {
        return (
          item.title.toLowerCase().includes(q) ||
          (item.subtitle ?? '').toLowerCase().includes(q)
        );
      }
      return activeSubsection
        ? item.subsectionId === activeSubsection.id
        : item.subsectionId === null;
    });

    return [...list].sort((a, b) => {
      if (state.sortMode === 'name-asc') return a.title.localeCompare(b.title);
      if (state.sortMode === 'name-desc') return b.title.localeCompare(a.title);
      if (state.sortMode === 'recent') {
        return (b.lastOpenedAt ?? b.createdAt) - (a.lastOpenedAt ?? a.createdAt);
      }
      if (state.sortMode === 'source') return a.sourceType.localeCompare(b.sourceType);
      return a.order - b.order;
    });
  }, [state.items, activeTab.id, activeSubsection, state.sortMode, searchQuery]);

  const recordRecent = (
    prevRecent: RecentEntry[],
    entry: RecentEntry
  ): RecentEntry[] => {
    const filtered = prevRecent.filter((r) => r.id !== entry.id);
    return [entry, ...filtered].slice(0, 12);
  };

  /* --- Web sections --- */
  const [expandedWebTabId, setExpandedWebTabId] = useState<string | null>(null);
  const [activeWebBookmarkId, setActiveWebBookmarkId] = useState<string | null>(null);
  const [webNav, setWebNav] = useState<WebNavState | null>(null);
  const [bookmarkModal, setBookmarkModal] = useState<{
    tabId: string;
    editing: WebBookmark | null;
  } | null>(null);

  useEffect(() => {
    const off = window.nassau?.onWebNavState((nav) => setWebNav(nav));
    const offDownload = window.nassau?.onWebDownload((event) => {
      showToast(
        event.status === 'completed'
          ? t('web.downloadSaved', { name: event.filename })
          : t('web.downloadFailed', { name: event.filename })
      );
    });
    const offCovers = window.nassau?.onWebCoversUpdated((updates) => {
      if (!Array.isArray(updates) || updates.length === 0) return;
      setState((prev) => ({
        ...prev,
        webBookmarks: (prev.webBookmarks ?? []).map((b) => {
          const update = updates.find((u) => u.id === b.id && u.url === b.url);
          if (!update) return b;
          const next: WebBookmark = { ...b, coverCheckedAt: update.coverCheckedAt };
          if (update.coverPath) next.coverPath = update.coverPath;
          else delete next.coverPath;
          return next;
        }),
      }));
    });
    return () => {
      off?.();
      offDownload?.();
      offCovers?.();
    };
  }, [t]);

  // Opening a web tab's bookmark dropdown asks main to backfill any
  // missing bookmark covers (TV-mode card art). Main applies the
  // cover consent gate and the 30-day negative cache.
  useEffect(() => {
    if (!expandedWebTabId) return;
    void window.nassau?.requestWebCoversBackfill();
  }, [expandedWebTabId]);

  const webBookmarks = state.webBookmarks ?? [];
  const activeWebBookmark =
    webBookmarks.find((b) => b.id === activeWebBookmarkId) ?? null;

  /** Unload the embedded site completely and resume launch-paused music. */
  const closeWebView = useCallback(() => {
    setActiveWebBookmarkId(null);
    setWebNav(null);
    setPausedByLaunch(false);
    void window.nassau?.webClose();
  }, []);

  const openWebBookmark = useCallback(
    async (bookmark: WebBookmark) => {
      setExpandedWebTabId(bookmark.tabId);
      setActiveWebBookmarkId(bookmark.id);
      // Same treatment as launching a stream: menu music pauses.
      if (stateRef.current.audio.enabled && stateRef.current.audio.pauseOnLaunch) {
        setPausedByLaunch(true);
      }
      setState((prev) => ({ ...prev, activeTabId: bookmark.tabId, activeSubsectionId: null }));
      // Main resolves the URL from saved state, so flush first — a
      // just-added bookmark must exist there before it can open.
      await window.nassau?.saveState(stateRef.current);
      const res = await window.nassau?.webOpen({
        tabId: bookmark.tabId,
        bookmarkId: bookmark.id,
      });
      if (!res?.ok) {
        setActiveWebBookmarkId(null);
        setPausedByLaunch(false);
        showToast(t('web.openFailed'));
      }
    },
    [t]
  );

  const handleToggleWebTab = (tabId: string) => {
    if (activeTab.id !== tabId) {
      // Switching sections unloads any loaded site.
      if (activeWebBookmarkId) closeWebView();
      setState((prev) => ({ ...prev, activeTabId: tabId, activeSubsectionId: null }));
      setExpandedWebTabId(tabId);
    } else {
      setExpandedWebTabId((prev) => (prev === tabId ? null : tabId));
    }
  };

  const handleSaveBookmark = (data: { title: string; url: string }) => {
    if (!bookmarkModal) return;
    const { tabId, editing } = bookmarkModal;
    if (editing) {
      const urlChanged = editing.url !== data.url;
      setState((prev) => ({
        ...prev,
        webBookmarks: (prev.webBookmarks ?? []).map((b) => {
          if (b.id !== editing.id) return b;
          const next: WebBookmark = { ...b, title: data.title, url: data.url };
          // A new address invalidates the old site's cover art; main
          // refetches on save (and clears again there as a backstop).
          if (urlChanged) {
            delete next.coverPath;
            delete next.coverCheckedAt;
          }
          return next;
        }),
      }));
      if (urlChanged && activeWebBookmarkId === editing.id) {
        // Reload the open site at its new address.
        window.setTimeout(() => {
          void openWebBookmark({ ...editing, title: data.title, url: data.url });
        }, 250);
      }
    } else {
      const now = Date.now();
      const bookmark: WebBookmark = {
        id: `web-${now}-${Math.floor(Math.random() * 1e6)}`,
        tabId,
        title: data.title,
        url: data.url,
        order: webBookmarks.filter((b) => b.tabId === tabId).length,
        createdAt: now,
      };
      setState((prev) => ({
        ...prev,
        webBookmarks: [...(prev.webBookmarks ?? []), bookmark],
      }));
      showToast(t('web.bookmarkAdded', { name: data.title }));
    }
    setBookmarkModal(null);
  };

  const handleRemoveBookmark = (bookmark: WebBookmark) => {
    setConfirmState({
      title: t('web.removeBookmarkTitle', { name: bookmark.title }),
      message: t('web.removeBookmarkMessage'),
      confirmLabel: t('web.remove'),
      onConfirm: () => {
        if (activeWebBookmarkId === bookmark.id) closeWebView();
        setState((prev) => ({
          ...prev,
          webBookmarks: (prev.webBookmarks ?? []).filter((b) => b.id !== bookmark.id),
        }));
        setConfirmState(null);
      },
    });
  };

  const handleSelectTab = (tabId: string) => {
    const tab = state.tabs.find((t) => t.id === tabId);
    if (!tab) return;
    // Clicking away from a loaded site unloads it.
    if (activeWebBookmark && activeWebBookmark.tabId !== tabId) closeWebView();
    setExpandedWebTabId(tab.kind === 'web' ? tabId : expandedWebTabId);
    setState((prev) => ({
      ...prev,
      activeTabId: tabId,
      activeSubsectionId: null,
    }));
  };

  const handleOpenSubsection = (sub: SubsectionItem) => {
    if (activeWebBookmarkId) closeWebView();
    const parentTab = state.tabs.find((t) => t.id === sub.tabId);
    const parentSub = sub.parentId
      ? state.subsections.find((s) => s.id === sub.parentId) ?? null
      : null;
    setState((prev) => ({
      ...prev,
      activeTabId: sub.tabId,
      activeSubsectionId: sub.id,
      recent: recordRecent(prev.recent, {
        id: `sub:${sub.id}`,
        kind: 'subsection',
        tabId: sub.tabId,
        subsectionId: sub.id,
        label: sub.name,
        contextLabel: parentSub?.name ?? parentTab?.name,
      }),
    }));
  };

  const handleSelectRecent = (entry: RecentEntry) => {
    if (activeWebBookmarkId) closeWebView();
    setState((prev) => ({
      ...prev,
      activeTabId: entry.tabId,
      activeSubsectionId: entry.subsectionId,
      recent: recordRecent(prev.recent, entry),
    }));
  };

  const handleSaveEditTab = (name: string, icon: TabIcon) => {
    if (!editingTab) return;
    const tabId = editingTab.id;
    setState((prev) => ({
      ...prev,
      tabs: prev.tabs.map((tab) => (tab.id === tabId ? { ...tab, name, icon } : tab)),
    }));
    setEditingTab(null);
  };

  const handleMoveTab = (tabId: string, delta: -1 | 1) => {
    setState((prev) => ({ ...prev, tabs: moveTabBy(prev.tabs, tabId, delta) }));
  };

  const handleReorderTabs = (dragId: string, targetId: string, position: DropPosition) => {
    setState((prev) => ({
      ...prev,
      tabs: moveTabRelative(prev.tabs, dragId, targetId, position),
    }));
  };

  const handleAddTab = (name: string, icon: TabIcon, kind: TabKind) => {
    const newTab: TabItem = {
      id: `tab-${Date.now()}`,
      name,
      icon,
      kind,
    };
    if (kind === 'web') setExpandedWebTabId(newTab.id);
    setState((prev) => ({
      ...prev,
      tabs: [...prev.tabs, newTab],
      activeTabId: newTab.id,
      activeSubsectionId: null,
    }));
  };

  const handleRequestDeleteTab = (tab: TabItem) => {
    setConfirmState({
      title: t('confirm.removeTabTitle', { name: tab.name }),
      message: t('confirm.removeTabMessage', { name: tab.name }),
      confirmLabel: t('confirm.removeTab'),
      onConfirm: () => {
        cascadeDeleteItems(
          state.items.filter((i) => i.tabId === tab.id),
          state.items.filter((i) => i.tabId !== tab.id)
        );
        if (activeWebBookmark && activeWebBookmark.tabId === tab.id) closeWebView();
        setState((prev) => {
          const remainingTabs = prev.tabs.filter((t) => t.id !== tab.id);
          const nextActiveTab =
            prev.activeTabId === tab.id ? remainingTabs[0]?.id ?? '' : prev.activeTabId;
          return {
            ...prev,
            tabs: remainingTabs,
            subsections: prev.subsections.filter((s) => s.tabId !== tab.id),
            items: prev.items.filter((i) => i.tabId !== tab.id),
            webBookmarks: (prev.webBookmarks ?? []).filter((b) => b.tabId !== tab.id),
            recent: prev.recent.filter((r) => r.tabId !== tab.id),
            activeTabId: nextActiveTab,
            activeSubsectionId: prev.activeTabId === tab.id ? null : prev.activeSubsectionId,
          };
        });
        setConfirmState(null);
      },
    });
  };

  const handleSaveSubsection = (data: {
    name: string;
    description: string;
    coverImage: string;
  }) => {
    if (editingSub) {
      setState((prev) => ({
        ...prev,
        subsections: prev.subsections.map((s) =>
          s.id === editingSub.id
            ? { ...s, name: data.name, description: data.description, coverImage: data.coverImage }
            : s
        ),
        recent: prev.recent.map((r) =>
          r.subsectionId === editingSub.id ? { ...r, label: data.name } : r
        ),
      }));
    } else {
      const parentId = activeSubsection?.id ?? null;
      const nextOrder = state.subsections.filter(
        (s) => s.tabId === activeTab.id && (s.parentId ?? null) === parentId
      ).length;
      const newSub: SubsectionItem = {
        id: `sub-${Date.now()}`,
        tabId: activeTab.id,
        parentId,
        name: data.name,
        description: data.description,
        coverImage: data.coverImage || undefined,
        order: nextOrder,
        createdAt: Date.now(),
      };
      setState((prev) => ({
        ...prev,
        subsections: [...prev.subsections, newSub],
      }));
    }
  };

  const handleRequestDeleteSubsection = (sub: SubsectionItem) => {
    const parentId = sub.parentId ?? null;
    const parentSub = parentId
      ? state.subsections.find((s) => s.id === parentId) ?? null
      : null;
    const insideCount = state.items.filter((i) => i.subsectionId === sub.id).length;
    const childCount = state.subsections.filter((s) => (s.parentId ?? null) === sub.id).length;
    const destination = parentSub
      ? `"${parentSub.name}"`
      : t('confirm.rootFolder', { name: activeTab.name });
    setConfirmState({
      title: t('confirm.removeSubTitle', { name: sub.name }),
      message:
        insideCount > 0 || childCount > 0
          ? t('confirm.removeSubMove', {
              items: insideCount,
              children: childCount,
              destination,
            })
          : t('confirm.removeSubPlain', { name: sub.name }),
      confirmLabel: t('confirm.removeSubsection'),
      onConfirm: () => {
        setState((prev) => ({
          ...prev,
          subsections: prev.subsections
            .filter((s) => s.id !== sub.id)
            .map((s) => ((s.parentId ?? null) === sub.id ? { ...s, parentId } : s)),
          items: prev.items.map((i) =>
            i.subsectionId === sub.id ? { ...i, subsectionId: parentId } : i
          ),
          recent: prev.recent.filter((r) => r.subsectionId !== sub.id),
          activeSubsectionId:
            prev.activeSubsectionId === sub.id ? parentId : prev.activeSubsectionId,
        }));
        setConfirmState(null);
      },
    });
  };

  const handleSaveItem = async (data: {
    title: string;
    subtitle: string;
    sourceType: SourceType;
    subsectionId: string | null;
    coverImage: string;
    targetPath: string;
    launchArgs: string;
    exeRunner?: 'wine' | 'proton';
    protonDir?: string;
    steamRoot?: string;
    zipEntryName?: string;
  }) => {
    // Zipped ROMs are unzipped silently into the Nassau cache on save.
    if (data.targetPath.toLowerCase().endsWith('.zip') && window.nassau?.extractZipRom) {
      const extracted = await window.nassau.extractZipRom(
        data.targetPath,
        data.zipEntryName,
        state.emulatorDefaults ?? {},
        state.launchFullscreen === true
      );
      if (extracted.ok && extracted.extractedPath) {
        data = {
          ...data,
          targetPath: extracted.extractedPath,
          launchArgs: data.launchArgs || extracted.launchArgs || '',
        };
      } else {
        showToast(extracted.message ?? t('toast.unzipFailed', { title: data.title }));
      }
    }
    let savedItemId = '';
    if (editingItem) {
      savedItemId = editingItem.id;
      setState((prev) => ({
        ...prev,
        items: prev.items.map((item) =>
          item.id === editingItem.id
            ? {
                ...item,
                title: data.title,
                subtitle: data.subtitle,
                sourceType: data.sourceType,
                subsectionId: data.subsectionId,
                coverImage: data.coverImage || undefined,
                targetPath: data.targetPath || undefined,
                launchArgs: data.launchArgs || undefined,
                exeRunner: data.exeRunner,
                protonDir: data.protonDir,
                steamRoot: data.steamRoot,
              }
            : item
        ),
      }));
    } else {
      const siblingCount = state.items.filter(
        (i) => i.tabId === activeTab.id && i.subsectionId === data.subsectionId
      ).length;
      const newItem: LibraryEntry = {
        id: `item-${Date.now()}`,
        tabId: activeTab.id,
        subsectionId: data.subsectionId,
        title: data.title,
        subtitle: data.subtitle,
        sourceType: data.sourceType,
        coverImage: data.coverImage || undefined,
        targetPath: data.targetPath || undefined,
        launchArgs: data.launchArgs || undefined,
        exeRunner: data.exeRunner,
        protonDir: data.protonDir,
        steamRoot: data.steamRoot,
        order: siblingCount,
        createdAt: Date.now(),
      };
      savedItemId = newItem.id;
      setState((prev) => ({
        ...prev,
        items: [...prev.items, newItem],
      }));
    }

    if (
      state.display.autoFetchCovers !== false &&
      (!data.coverImage || data.coverImage.startsWith('data:image/svg+xml'))
    ) {
      void fetchAndApplyCover(savedItemId);
    }
  };

  const handleLaunchItem = async (item: LibraryEntry) => {
    const parentSub = item.subsectionId
      ? state.subsections.find((s) => s.id === item.subsectionId) ?? null
      : null;
    const parentTab = state.tabs.find((t) => t.id === item.tabId);

    setState((prev) => ({
      ...prev,
      items: prev.items.map((i) =>
        i.id === item.id ? { ...i, lastOpenedAt: Date.now() } : i
      ),
      recent: parentSub
        ? recordRecent(prev.recent, {
            id: `sub:${parentSub.id}`,
            kind: 'subsection',
            tabId: parentSub.tabId,
            subsectionId: parentSub.id,
            label: parentSub.name,
            contextLabel: parentTab?.name,
          })
        : prev.recent,
    }));

    // Main resolves the launch from the saved state + its own
    // detection; flush the latest state first, then send identity only.
    await window.nassau?.saveState(stateRef.current);
    const result = await window.nassau?.launchItem({ itemId: item.id });

    // A zipped ROM was unzipped during launch — point the item at the ROM.
    if (result?.updatedTargetPath) {
      const updatedTargetPath = result.updatedTargetPath;
      const updatedLaunchArgs = result.updatedLaunchArgs;
      setState((prev) => ({
        ...prev,
        items: prev.items.map((i) =>
          i.id === item.id
            ? {
                ...i,
                targetPath: updatedTargetPath,
                launchArgs: updatedLaunchArgs ?? i.launchArgs,
              }
            : i
        ),
      }));
    }

    if (result?.ok && state.audio.pauseOnLaunch && state.audio.enabled) {
      setPausedByLaunch(true);
    }
    if (result?.message) {
      showToast(result.message);
    }
  };

  const handleFetchCover = async (
    title: string,
    sourceType: SourceType
  ): Promise<string | null> => {
    if (!window.nassau?.fetchCover) return null;
    // Manual button = explicit force: the item may be unsaved or
    // just renamed in the editor, so the title comes from here.
    const res = await window.nassau.fetchCover({
      force: true,
      title,
      kind: coverKindFor(activeTab.id, activeTab.name, sourceType),
    });
    return res?.ok && res.coverPath ? res.coverPath : null;
  };

  const pickCoverFile = async (): Promise<string | null> => {
    const files = await window.nassau?.pickFile({
      title: t('picker.coverImage'),
      filters: [{ name: t('picker.images'), extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
    });
    return files?.[0] ?? null;
  };

  const pickAndResolveTargetFile = async (): Promise<FileResolutionInfo | null> => {
    const files = await window.nassau?.pickFile({
      title: t('picker.targetFile'),
      filters: [{ name: t('picker.allFiles'), extensions: ['*'] }],
    });
    const filePath = files?.[0];
    if (!filePath) return null;
    return resolveExistingPath(filePath);
  };

  const resolveExistingPath = async (filePath: string): Promise<FileResolutionInfo | null> => {
    if (!filePath || !window.nassau) return null;
    return window.nassau.resolveFile(
      filePath,
      state.emulatorDefaults ?? {},
      state.launchFullscreen === true
    );
  };

  const tabForScanKind = (kind: ScanPreviewEntry['kind']): TabItem => {
    const findTab = (id: string, name: string) =>
      state.tabs.find((t) => t.id === id || t.name.toLowerCase() === name);
    if (kind === 'movie') {
      const showsTab = findTab('shows', 'shows');
      if (showsTab && activeTab.id === showsTab.id) return showsTab;
      return findTab('movies', 'movies') ?? activeTab;
    }
    if (kind === 'music') return findTab('music', 'music') ?? activeTab;
    return findTab('games', 'games') ?? activeTab;
  };

  const handleScanFolder = async () => {
    if (!window.nassau) return;
    const result = await window.nassau.scanFolder(
      state.emulatorDefaults ?? {},
      state.launchFullscreen === true
    );
    if (!result) return;
    const existingTargets = new Set(
      state.items.map((i) => i.targetPath?.trim().toLowerCase()).filter(Boolean)
    );
    const enriched: ScanPreviewEntry[] = result.entries.map((entry) => {
      const tab = tabForScanKind(entry.kind);
      return {
        ...entry,
        tabId: tab.id,
        tabName: tab.name,
        duplicate: existingTargets.has(entry.targetPath.trim().toLowerCase()),
      };
    });
    setScanResult(result);
    setScanEntries(enriched);
    setScanOpen(true);
  };

  const handleImportScan = async (choices: ScanImportChoice[], mirrorFolders: boolean) => {
    if (choices.length === 0) return;

    // Zipped ROMs are unzipped silently into the Nassau cache during import.
    const prepared: { choice: ScanImportChoice; targetPath: string }[] = [];
    let unzipFailures = 0;
    for (const choice of choices) {
      if (choice.entry.zipEntryName && window.nassau?.extractZipRom) {
        const extracted = await window.nassau.extractZipRom(
          choice.entry.path,
          choice.entry.zipEntryName,
          state.emulatorDefaults ?? {},
          state.launchFullscreen === true
        );
        if (extracted.ok && extracted.extractedPath) {
          prepared.push({ choice, targetPath: extracted.extractedPath });
        } else {
          unzipFailures++;
        }
      } else {
        prepared.push({ choice, targetPath: choice.entry.targetPath });
      }
    }
    if (prepared.length === 0) {
      showToast(t('toast.nothingImported'));
      return;
    }

    const now = Date.now();
    const newSubsections: SubsectionItem[] = [];
    const subsectionByKey = new Map<string, string>();
    for (const sub of state.subsections) {
      subsectionByKey.set(`${sub.tabId}|${sub.parentId ?? ''}|${sub.name.toLowerCase()}`, sub.id);
    }

    const ensureSubsectionPath = (tabId: string, relativeDir: string): string | null => {
      if (!mirrorFolders || !relativeDir) return null;
      let parentId: string | null = null;
      for (const segment of relativeDir.split('/').filter(Boolean)) {
        const key = `${tabId}|${parentId ?? ''}|${segment.toLowerCase()}`;
        const existingId = subsectionByKey.get(key);
        if (existingId) {
          parentId = existingId;
          continue;
        }
        const siblings = [...state.subsections, ...newSubsections].filter(
          (s) => s.tabId === tabId && (s.parentId ?? null) === parentId
        );
        const created: SubsectionItem = {
          id: `sub-scan-${now}-${newSubsections.length}`,
          tabId,
          parentId,
          name: segment,
          order: siblings.length,
          createdAt: now + newSubsections.length,
        };
        newSubsections.push(created);
        subsectionByKey.set(key, created.id);
        parentId = created.id;
      }
      return parentId;
    };

    const orderCounters = new Map<string, number>();
    const nextOrder = (tabId: string, subsectionId: string | null): number => {
      const key = `${tabId}|${subsectionId ?? ''}`;
      const current =
        orderCounters.get(key) ??
        state.items.filter((i) => i.tabId === tabId && i.subsectionId === subsectionId).length;
      orderCounters.set(key, current + 1);
      return current;
    };

    const newItems: LibraryEntry[] = prepared.map(({ choice, targetPath }, idx) => {
      const { entry } = choice;
      const subsectionId = ensureSubsectionPath(entry.tabId, entry.relativeDir);
      const sourceType: SourceType =
        entry.kind === 'emulator'
          ? 'emulator'
          : entry.kind === 'exe'
            ? 'exe'
            : entry.kind === 'steam'
              ? 'steam'
              : entry.kind === 'music'
                ? 'music'
                : entry.tabId === 'shows'
                  ? 'show'
                  : 'movie';
      const emulatorName = entry.emulatorOptions.find(
        (o) => o.id === choice.emulatorId
      )?.name;
      const subtitle =
        entry.kind === 'emulator'
          ? `${entry.systemName ?? t('scan.subtitleEmulator')}${emulatorName ? ` • ${emulatorName}` : ''}`
          : entry.subtitle;
      return {
        id: `item-scan-${now}-${idx}`,
        tabId: entry.tabId,
        subsectionId,
        title: entry.title,
        subtitle,
        sourceType,
        coverImage: entry.coverImage,
        targetPath,
        launchArgs: entry.kind === 'emulator' ? choice.emulatorCommand || undefined : undefined,
        exeRunner: entry.kind === 'exe' ? 'wine' : undefined,
        order: nextOrder(entry.tabId, subsectionId),
        createdAt: now + idx,
      };
    });

    setState((prev) => ({
      ...prev,
      subsections: [...prev.subsections, ...newSubsections],
      items: [...prev.items, ...newItems],
    }));
    setScanOpen(false);
    const skipped = scanResult?.skippedCount ?? 0;
    const pkgSkipped = scanResult?.pkgSkippedCount ?? 0;
    showToast(
      t('toast.importedScan', {
        count: newItems.length,
        skipped: skipped > 0 ? t('toast.scanSkipped', { count: skipped }) : '',
        pkg: pkgSkipped > 0 ? t('toast.scanPkg', { count: pkgSkipped }) : '',
        unzip: unzipFailures > 0 ? t('toast.scanUnzip', { count: unzipFailures }) : '',
      })
    );

    if (state.display.autoFetchCovers !== false) {
      void (async () => {
        for (const item of newItems) {
          if (needsAutoCover(item)) {
            await fetchAndApplyCover(item.id);
          }
        }
      })();
    }
  };

  const handleRecheckEmulators = async () => {
    if (!window.nassau) return;
    const emulatorItems = state.items
      .filter((i) => i.sourceType === 'emulator')
      .map((i) => ({ id: i.id, targetPath: i.targetPath, launchArgs: i.launchArgs }));
    const proposals = await window.nassau.recheckEmulators(
      emulatorItems,
      state.emulatorDefaults ?? {},
      state.launchFullscreen === true
    );
    setRecheckProposals(proposals ?? []);
    setRecheckOpen(true);
  };

  const handleApplyRecheck = (proposals: RecheckProposalInfo[]) => {
    const byId = new Map(proposals.map((p) => [p.itemId, p]));
    setState((prev) => ({
      ...prev,
      items: prev.items.map((item) => {
        const proposal = byId.get(item.id);
        return proposal ? { ...item, launchArgs: proposal.proposedCommand } : item;
      }),
    }));
    setRecheckOpen(false);
    showToast(t('toast.updatedEmulators', { count: proposals.length }));
  };

  const handleEmulatorDefaultChange = (systemId: string, emulatorId: string) => {
    setState((prev) => ({
      ...prev,
      emulatorDefaults: { ...(prev.emulatorDefaults ?? {}), [systemId]: emulatorId },
    }));
  };

  useEffect(() => {
    if (!settingsOpen || !window.nassau) return;
    let active = true;
    window.nassau.listEmulatorSystems(state.launchFullscreen === true).then((systems) => {
      if (active) setEmulatorSystems(systems ?? []);
    });
    return () => {
      active = false;
    };
  }, [settingsOpen]);

  const handleScanSteam = async () => {
    if (!window.nassau) return;
    const found = await window.nassau.scanSteam();
    if (!found || found.length === 0) {
      showToast(t('toast.noSteamGames'));
      return;
    }

    const gamesTabId =
      state.tabs.find((t) => t.id === 'games' || t.name.toLowerCase() === 'games')?.id ??
      activeTab.id;

    const existingTargets = new Set(
      state.items.map((i) => i.targetPath?.trim().toLowerCase()).filter(Boolean)
    );
    const toAdd = found.filter(
      (g) => !existingTargets.has(`steam://rungameid/${g.appId}`.toLowerCase())
    );

    if (toAdd.length === 0) {
      showToast(t('toast.allSteamPresent', { count: found.length }));
      return;
    }

    const baseOrder = state.items.filter(
      (i) => i.tabId === gamesTabId && i.subsectionId === null
    ).length;
    const now = Date.now();
    const newEntries: LibraryEntry[] = toAdd.map((g, idx) => ({
      id: `item-steam-${g.appId}-${now}`,
      tabId: gamesTabId,
      subsectionId: null,
      title: g.name,
      subtitle: `Steam • AppID ${g.appId}`,
      sourceType: 'steam',
      coverImage: g.coverImage,
      targetPath: `steam://rungameid/${g.appId}`,
      order: baseOrder + idx,
      createdAt: now + idx,
    }));

    setState((prev) => ({
      ...prev,
      activeTabId: gamesTabId,
      activeSubsectionId: null,
      items: [...prev.items, ...newEntries],
    }));
    showToast(t('toast.importedSteam', { count: newEntries.length }));

    if (state.display.autoFetchCovers !== false) {
      void (async () => {
        for (const entry of newEntries) {
          if (needsAutoCover(entry)) {
            await fetchAndApplyCover(entry.id);
          }
        }
      })();
    }
  };

  const handlePickBackgroundFile = async (kind: 'image' | 'live') => {
    const files = await window.nassau?.pickFile({
      title: kind === 'image' ? t('picker.backgroundImage') : t('picker.backgroundLive'),
      filters:
        kind === 'image'
          ? [{ name: t('picker.images'), extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
          : [{ name: t('picker.liveBackgrounds'), extensions: ['gif', 'mp4', 'webm'] }],
    });
    if (files?.[0]) {
      updateDisplay({ backgroundPath: files[0] });
    }
  };

  const handleAddAudioTracks = async () => {
    const files = await window.nassau?.pickFile({
      title: t('picker.menuMusic'),
      multi: true,
      filters: [{ name: t('picker.audioFiles'), extensions: ['mp3', 'wav', 'ogg', 'flac', 'm4a'] }],
    });
    if (!files || files.length === 0) return;

    const added = files.map((filePath, idx) => ({
      id: `trk-${Date.now()}-${idx}`,
      name: fileBaseName(filePath),
      path: filePath,
    }));

    setState((prev) => ({
      ...prev,
      audio: {
        ...prev.audio,
        enabled: true,
        tracks: [...prev.audio.tracks, ...added],
        currentTrackId: prev.audio.currentTrackId ?? added[0].id,
      },
    }));
  };


  const handlePickPlaylistFolder = async () => {
    const res = await window.nassau?.pickAudioFolder();
    if (!res) return;
    setState((prev) => {
      // Keep ids stable by path (same as the startup rescan) so the
      // current track survives a re-pick of the same folder (O1).
      const byPath = new Map(prev.audio.tracks.map((tr) => [tr.path, tr]));
      const tracks = res.tracks.map((track, idx) => ({
        id: byPath.get(track.path)?.id ?? `pl-${Date.now()}-${idx}`,
        name: track.name,
        path: track.path,
      }));
      const currentPath = prev.audio.tracks.find(
        (tr) => tr.id === prev.audio.currentTrackId
      )?.path;
      return {
        ...prev,
        audio: {
          ...prev.audio,
          playlistFolder: res.folder,
          tracks,
          currentTrackId:
            tracks.find((track) => track.path === currentPath)?.id ??
            tracks[0]?.id ??
            null,
        },
      };
    });
  };

  // Refresh the playlist pool from its folder once per app start, so
  // songs added to (or removed from) the folder since last run show up
  // without re-picking it. Track ids are kept stable by path and the
  // current track survives if its file is still there. A folder that
  // was moved or deleted scans to an empty pool (menu music just goes
  // quiet); the folder stays recorded so Settings still shows it.
  const playlistRescanDoneRef = useRef(false);
  useEffect(() => {
    if (!loaded || playlistRescanDoneRef.current) return;
    const folder = state.audio.playlistFolder;
    if (!folder) return;
    playlistRescanDoneRef.current = true;
    let active = true;
    (async () => {
      const res = await window.nassau?.scanAudioFolder();
      if (!active || !res) return;
      setState((prev) => {
        if (prev.audio.playlistFolder !== folder) return prev;
        const byPath = new Map(prev.audio.tracks.map((tr) => [tr.path, tr]));
        const tracks = res.tracks.map((track, idx) => ({
          id: byPath.get(track.path)?.id ?? `pl-${Date.now()}-${idx}`,
          name: track.name,
          path: track.path,
        }));
        const currentPath = prev.audio.tracks.find(
          (tr) => tr.id === prev.audio.currentTrackId
        )?.path;
        return {
          ...prev,
          audio: {
            ...prev.audio,
            tracks,
            currentTrackId:
              tracks.find((track) => track.path === currentPath)?.id ??
              tracks[0]?.id ??
              null,
          },
        };
      });
    })();
    return () => {
      active = false;
    };
  }, [loaded, state.audio.playlistFolder]);

  /* --- IPTV --- */
  const isIptvTab = activeTab.kind === 'iptv';
  const isWebTab = activeTab.kind === 'web';
  const [iptvHealth, setIptvHealth] = useState<IptvHealthMap>({});
  const [iptvHealthProgress, setIptvHealthProgress] = useState<{ done: number; total: number } | null>(null);
  const [healthConsentOpen, setHealthConsentOpen] = useState(false);
  const healthConsentAskedRef = useRef(false);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState(false);
  const catalogCacheRef = useRef<IptvChannelInfo[] | null>(null);
  const healthRef = useRef<IptvHealthMap>({});
  const healthSaveTimerRef = useRef<number | null>(null);
  const healthRunRef = useRef(0);

  useEffect(() => {
    let active = true;
    window.nassau?.loadIptvHealth().then((map) => {
      if (active && map) {
        healthRef.current = map;
        setIptvHealth(map);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const persistHealth = useCallback(() => {
    if (healthSaveTimerRef.current) window.clearTimeout(healthSaveTimerRef.current);
    healthSaveTimerRef.current = window.setTimeout(() => {
      window.nassau?.saveIptvHealth(healthRef.current);
    }, 1500);
  }, []);

  const recordHealth = useCallback(
    (url: string, ok: boolean) => {
      const prev = healthRef.current[url];
      if (prev && prev.ok === ok && Date.now() - prev.checkedAt < 60_000) return;
      healthRef.current = { ...healthRef.current, [url]: { ok, checkedAt: Date.now() } };
      setIptvHealth(healthRef.current);
      persistHealth();
    },
    [persistHealth]
  );

  /**
   * Cascading delete (M3): removing items/channels also removes their
   * snapshots, cached covers, extracted ROM files, Proton prefixes and
   * health records immediately.
   */
  const cascadeDeleteItems = useCallback(
    (deleted: LibraryEntry[], remaining: LibraryEntry[]) => {
      if (deleted.length === 0) return;
      const remainingUrls = new Set(
        remaining.map((i) => i.streamUrl).filter((u): u is string => Boolean(u))
      );
      const snapshotKeys: string[] = [];
      const coverPaths: string[] = [];
      const extractedPaths: string[] = [];
      const protonItemIds: string[] = [];
      const healthUrls: string[] = [];
      const coverMissItems: { title: string; sourceType: string }[] = [];
      // Metadata art files still referenced by remaining items must
      // survive the cascade (shared cache files).
      const remainingCoverPaths = new Set<string>();
      for (const item of remaining) {
        if (item.coverImage) remainingCoverPaths.add(item.coverImage);
        if (item.metadata?.fanartUrl) remainingCoverPaths.add(item.metadata.fanartUrl);
        if (item.metadata?.logoUrl) remainingCoverPaths.add(item.metadata.logoUrl);
      }
      for (const item of deleted) {
        if (
          item.sourceType === 'channel' &&
          item.streamUrl &&
          !remainingUrls.has(item.streamUrl)
        ) {
          snapshotKeys.push(snapshotKeyForUrl(item.streamUrl));
          healthUrls.push(item.streamUrl);
        }
        if (item.coverImage && !remainingCoverPaths.has(item.coverImage)) {
          coverPaths.push(item.coverImage);
        }
        // Metadata fanart/logo are cover-cache files too (B14):
        // cascade them with the cover instead of orphaning them.
        for (const artPath of [item.metadata?.fanartUrl, item.metadata?.logoUrl]) {
          if (artPath && artPath.startsWith('/') && !remainingCoverPaths.has(artPath)) {
            coverPaths.push(artPath);
          }
        }
        coverMissItems.push({ title: item.title, sourceType: item.sourceType });
        if (item.targetPath) extractedPaths.push(item.targetPath);
        if (item.sourceType === 'exe') protonItemIds.push(item.id);
      }
      if (healthUrls.length > 0) {
        const next = { ...healthRef.current };
        for (const url of healthUrls) delete next[url];
        healthRef.current = next;
        setIptvHealth(next);
        persistHealth();
      }
      void window.nassau?.deleteCachedData({
        snapshotKeys,
        coverPaths,
        extractedPaths,
        protonItemIds,
        healthUrls,
        coverMissItems,
      });
    },
    [persistHealth]
  );

  /* Playback outcomes from the standalone player window feed the health filter. */
  useEffect(() => {
    const off = window.nassau?.onPlaybackResult((url, ok) => recordHealth(url, ok));
    /* Playtime: main reports each tracked game session's end;
       accumulate per-item totals + the capped session log. */
    const offSession = window.nassau?.onPlaySessionEnded((session) => {
      if (!session || typeof session.itemId !== 'string') return;
      const seconds = Math.max(0, Math.floor(session.seconds) || 0);
      if (seconds < 5) return;
      setState((prev) => ({
        ...prev,
        items: prev.items.map((i) =>
          i.id === session.itemId
            ? {
                ...i,
                ...accumulatePlaytime(i, seconds, session.startedAt + seconds * 1000),
              }
            : i
        ),
        playLog: appendPlaySession(prev.playLog, {
          itemId: session.itemId,
          startedAt: session.startedAt,
          seconds,
        }),
      }));
    });
    return () => {
      off?.();
      offSession?.();
    };
  }, [recordHealth]);

  /* Closing the IPTV player resumes menu music that pause-on-launch
     paused for the stream. Only the launch-pause flag clears: if the
     user paused the music by hand (audio disabled), it stays paused. */
  useEffect(() => {
    const off = window.nassau?.onPlayerClosed(() => setPausedByLaunch(false));
    return () => off?.();
  }, []);

  /* Keep the player window's UI language in sync with the main window. */
  useEffect(() => {
    window.nassau?.updatePlayerLanguage(language);
  }, [language]);

  const tabChannels = useMemo(
    () => state.items.filter((i) => i.tabId === activeTab.id && i.sourceType === 'channel'),
    [state.items, activeTab.id]
  );

  const healthMode: 'off' | 'visible' | 'all' =
    state.display.healthCheckMode ??
    (state.display.checkChannelsAutomatically === false ? 'off' : 'all');
  const [visibleChannelUrls, setVisibleChannelUrls] = useState<string[]>([]);

  const startHealthChecks = useCallback(
    (entries: { url: string; allowPrivateHosts: boolean }[]) => {
      if (entries.length === 0) return;
      const runId = ++healthRunRef.current;
      let done = 0;
      setIptvHealthProgress({ done: 0, total: entries.length });
      void runHealthChecks(
        entries,
        (url, ok) => {
          recordHealth(url, ok);
          done += 1;
          if (healthRunRef.current === runId) {
            setIptvHealthProgress(
              done >= entries.length ? null : { done, total: entries.length }
            );
          }
        },
        () => healthRunRef.current !== runId
      );
    },
    [recordHealth]
  );

  const stopHealthChecks = useCallback(() => {
    healthRunRef.current += 1;
    setIptvHealthProgress(null);
  }, []);

  const tvMode = state.display.tvMode === true;

  // Health-check unchecked/stale channels whenever an IPTV tab is open —
  // but only with the user's consent and the automatic-checks toggle on.
  // The first time checks would run, ask first: probing contacts every
  // channel's server, which can see the user's IP address. TV mode
  // probes its rendered channels the same way (visible-only there).
  useEffect(() => {
    if (!loaded || (!isIptvTab && !tvMode)) return;
    if (healthMode === 'off') return;
    const staleMs = 7 * 24 * 60 * 60 * 1000;
    const now = Date.now();
    const visibleSet = new Set(visibleChannelUrls);
    const source = tvMode
      ? state.items.filter((c) => c.streamUrl)
      : tabChannels.filter((c) => c.streamUrl);
    const entries = source
      .filter((c) =>
        tvMode
          ? visibleSet.has(c.streamUrl as string)
          : healthMode === 'all' || visibleSet.has(c.streamUrl as string)
      )
      .filter((c) => {
        const rec = healthRef.current[c.streamUrl as string];
        return !rec || now - rec.checkedAt > staleMs;
      })
      .map((c) => ({
        url: c.streamUrl as string,
        allowPrivateHosts: c.channelOrigin === 'user',
      }));
    if (entries.length === 0) return;
    if (state.iptvHealthConsent === undefined) {
      if (!healthConsentAskedRef.current) {
        healthConsentAskedRef.current = true;
        setHealthConsentOpen(true);
      }
      return;
    }
    if (state.iptvHealthConsent !== true) return;
    startHealthChecks(entries);
    return () => {
      healthRunRef.current += 1;
      setIptvHealthProgress(null);
    };
    // tabChannels identity changes on item edits; keyed on tab + count instead.
  }, [
    loaded,
    isIptvTab,
    tvMode,
    activeTab.id,
    tabChannels.length,
    state.iptvHealthConsent,
    healthMode,
    visibleChannelUrls,
  ]);

  // TV-mode IPTV language index: stream URLs in the UI language,
  // from iptv-org's per-language playlist. Null until loaded (or
  // when unavailable) — the TV filter then uses its country
  // fallback. Refetched when the UI language changes.
  const [tvLanguageIndex, setTvLanguageIndex] = useState<{
    language: string;
    urls: ReadonlySet<string>;
  } | null>(null);
  useEffect(() => {
    if (!tvMode) return;
    let cancelled = false;
    (async () => {
      const res = await window.nassau?.fetchIptvLanguagePlaylist(language);
      if (cancelled || !res?.ok || !res.text) return;
      const urls = new Set(
        parseM3u(res.text).map((ch) => ch.streamUrl)
      );
      setTvLanguageIndex({ language, urls });
    })();
    return () => {
      cancelled = true;
    };
  }, [tvMode, language]);
  const tvLanguageUrls =
    tvLanguageIndex?.language === language ? tvLanguageIndex.urls : null;

  const handleHealthConsent = (granted: boolean) => {
    setHealthConsentOpen(false);
    setState((prev) => ({
      ...prev,
      iptvHealthConsent: granted,
      display: granted
        ? {
            ...prev.display,
            checkChannelsAutomatically: true,
            healthCheckMode: prev.display.healthCheckMode ?? 'all',
          }
        : prev.display,
    }));
  };

  const handleRecheckUnavailable = useCallback(() => {
    const entries = tabChannels
      .filter((c) => c.streamUrl && healthRef.current[c.streamUrl]?.ok === false)
      .map((c) => ({
        url: c.streamUrl as string,
        allowPrivateHosts: c.channelOrigin === 'user',
      }));
    startHealthChecks(entries);
  }, [tabChannels, startHealthChecks]);

  const ensureCatalog = useCallback(
    async (force = false): Promise<IptvChannelInfo[] | null> => {
      if (!force && catalogCacheRef.current) return catalogCacheRef.current;
      if (!window.nassau?.fetchIptvCatalog) return null;
      setCatalogLoading(true);
      setCatalogError(false);
      try {
        const res = await window.nassau.fetchIptvCatalog(force);
        if (!res?.ok || !res.text) {
          setCatalogError(true);
          return null;
        }
        // Default-catalog entries must point at public hosts; private/LAN
        // entries are dropped. User-added playlists keep LAN access.
        const parsed = parseM3u(res.text, { allowPrivateHosts: false });
        catalogCacheRef.current = parsed;
        return parsed;
      } finally {
        setCatalogLoading(false);
      }
    },
    []
  );

  const addChannelsToTab = useCallback(
    (tabId: string, incoming: IptvChannelInfo[], origin: 'catalog' | 'user'): number => {
      const existing = new Set(
        state.items
          .filter((i) => i.tabId === tabId && i.streamUrl)
          .map((i) => streamUrlKey(i.streamUrl as string))
      );
      const fresh = filterNewChannels(incoming, existing);
      if (fresh.length === 0) return 0;
      const now = Date.now();
      const baseOrder = state.items.filter((i) => i.tabId === tabId).length;
      const newItems: LibraryEntry[] = fresh.map((ch, idx) => ({
        id: `chan-${now}-${idx}`,
        tabId,
        subsectionId: null,
        title: ch.name,
        subtitle: [ch.countryName, ch.category].filter(Boolean).join(' • ') || undefined,
        sourceType: 'channel',
        streamUrl: ch.streamUrl,
        logoUrl: ch.logoUrl,
        countryCode: ch.countryCode,
        countryName: ch.countryName,
        category: ch.category,
        languages: ch.languages,
        channelOrigin: origin,
        order: baseOrder + idx,
        createdAt: now + idx,
      }));
      setState((prev) => ({ ...prev, items: [...prev.items, ...newItems] }));
      return newItems.length;
    },
    [state.items]
  );

  const handleAddDefaultChannels = useCallback(
    async (force = false, tabId = activeTab.id, silent = false) => {
      const catalog = await ensureCatalog(force);
      if (!catalog) {
        if (!silent) showToast(t('iptv.catalogFailed'));
        return;
      }
      const added = addChannelsToTab(tabId, catalog, 'catalog');
      setState((prev) => ({
        ...prev,
        tabs: prev.tabs.map((tab) =>
          tab.id === tabId ? { ...tab, defaultsLoaded: true } : tab
        ),
      }));
      if (!silent) {
        showToast(
          added > 0
            ? t('iptv.defaultsAdded', { count: added })
            : t('iptv.defaultsUpToDate')
        );
      }
    },
    [ensureCatalog, addChannelsToTab, activeTab.id, t]
  );

  // First open of an IPTV tab loads the default catalog automatically.
  // TV mode browses IPTV tabs without making one the desktop active
  // tab, so in TV mode every IPTV tab missing its defaults loads
  // them (silently — the toast layer sits under the TV shell).
  const defaultsAutoLoadedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!loaded) return;
    const candidates = tvMode
      ? state.tabs.filter((tab) => tab.kind === 'iptv' && !tab.defaultsLoaded)
      : isIptvTab && !activeTab.defaultsLoaded
        ? [activeTab]
        : [];
    for (const tab of candidates) {
      if (defaultsAutoLoadedRef.current.has(tab.id)) continue;
      defaultsAutoLoadedRef.current.add(tab.id);
      void handleAddDefaultChannels(false, tab.id, tvMode);
    }
  }, [loaded, tvMode, state.tabs, isIptvTab, activeTab, handleAddDefaultChannels]);

  const handleSaveChannel = (data: ChannelFormData) => {
    const countryCode = /^[A-Z]{2}$/.test(data.countryCode) ? data.countryCode : undefined;
    const name = data.name || nameFromStreamUrl(data.streamUrl);
    const duplicate = state.items.some(
      (i) => i.tabId === activeTab.id && i.streamUrl && streamUrlKey(i.streamUrl) === streamUrlKey(data.streamUrl)
    );
    if (duplicate) {
      showToast(t('iptv.channelDuplicate'));
      return;
    }
    const added = addChannelsToTab(
      activeTab.id,
      [
        {
          name,
          streamUrl: data.streamUrl,
          logoUrl: sanitizeLogoUrl(data.logoUrl),
          countryCode,
          countryName: countryNameForCode(countryCode),
        },
      ],
      'user'
    );
    if (added > 0) showToast(t('iptv.channelAdded', { name }));
  };

  const handleAddPlaylist = async (url: string): Promise<boolean> => {
    if (!window.nassau?.fetchPlaylist) return false;
    const res = await window.nassau.fetchPlaylist(url);
    if (!res?.ok || !res.text) return false;
    const parsed = parseM3u(res.text, { allowPrivateHosts: true });
    if (parsed.length === 0) return false;
    const added = addChannelsToTab(activeTab.id, parsed, 'user');
    showToast(
      added > 0 ? t('iptv.playlistAdded', { count: added }) : t('iptv.playlistNoneNew')
    );
    return true;
  };

  const handleDeleteChannel = (item: LibraryEntry) => {
    setConfirmState({
      title: t('confirm.removeItemTitle', { name: item.title }),
      message: t('confirm.removeChannelMessage'),
      confirmLabel: t('confirm.removeChannel'),
      onConfirm: () => {
        cascadeDeleteItems(
          [item],
          state.items.filter((i) => i.id !== item.id)
        );
        setState((prev) => ({
          ...prev,
          items: prev.items.filter((i) => i.id !== item.id),
        }));
        setConfirmState(null);
      },
    });
  };

  const handleChannelPlayed = (item: LibraryEntry) => {
    if (state.audio.enabled && state.audio.pauseOnLaunch) {
      setPausedByLaunch(true);
    }
    setState((prev) => ({
      ...prev,
      items: prev.items.map((i) =>
        i.id === item.id ? { ...i, lastOpenedAt: Date.now() } : i
      ),
    }));
  };

  const updateDisplay = (patch: Partial<DisplaySettings>) => {
    // TV-mode entry/exit also starts/stops the remote server (see the
    // tvMode effect below); route it through the same state write.
    setState((prev) => ({
      ...prev,
      display: { ...prev.display, ...patch },
      // Turning automatic checks on in Settings is explicit consent.
      iptvHealthConsent:
        patch.checkChannelsAutomatically === true ? true : prev.iptvHealthConsent,
    }));
  };

  /* Cache cleanup: prune snapshots/covers for deleted entries and keep
     extracted ROMs under their LRU cap. Runs after load and (debounced)
     after library changes; the main process protects recent files. */
  useEffect(() => {
    if (!loaded) return;
    const timer = window.setTimeout(() => {
      const snapshotKeys = state.items
        .filter((i) => i.sourceType === 'channel' && i.streamUrl)
        .map((i) => snapshotKeyForUrl(i.streamUrl as string));
      const coverPaths = [
        ...state.items.map((i) => i.coverImage),
        // Metadata fanart/logo are cover-cache files referenced by
        // detail pages (B14): keep them, or cleanup deletes art
        // that never refetches.
        ...state.items.map((i) => i.metadata?.fanartUrl),
        ...state.items.map((i) => i.metadata?.logoUrl),
        ...state.subsections.map((s) => s.coverImage),
        // Web-bookmark covers live in the same cache; keep referenced ones.
        ...(state.webBookmarks ?? []).map((b) => b.coverPath),
      ].filter((p): p is string => Boolean(p && p.startsWith('/')));
      const extractedPaths = state.items
        .map((i) => i.targetPath)
        .filter((p): p is string => Boolean(p && p.startsWith('/')));
      void window.nassau?.cleanupCaches({ snapshotKeys, coverPaths, extractedPaths });
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [loaded, state.items, state.subsections, state.webBookmarks]);

  const updateTrim = (patch: Partial<TrimSettings>) => {
    setState((prev) => ({
      ...prev,
      trim: { ...prev.trim, ...patch },
    }));
  };

  const resolvedAccent =
    state.display.accentColor === 'chroma' ? '#a855f7' : state.display.accentColor;

  const resolvedTrimColor =
    state.trim.colorOption === 'custom'
      ? state.trim.customColor
      : state.trim.colorOption === 'chroma'
        ? resolvedAccent
        : TRIM_COLOR_MAP[state.trim.colorOption];

  const rootStyle = {
    '--accent': resolvedAccent,
    '--trim-color': resolvedTrimColor,
    '--bg-blur': `${state.display.backgroundBlur}px`,
    '--bg-dim': String(state.display.backgroundDim / 100),
    '--panel-opacity': String(state.display.cardOpacity / 100),
  } as React.CSSProperties;

  // The native web view paints over the renderer, so any app overlay
  // (settings, modal, dialog, menu) hides it — without unloading the
  // page — and closing the overlay restores it exactly as left.
  const [remotePopupOpen, setRemotePopupOpen] = useState(false);

  const overlayOpen = isOverlayOpen({
    settingsOpen,
    tabModalOpen,
    tabEditOpen: editingTab !== null,
    subsectionModalOpen: subModalOpen,
    itemModalOpen,
    channelModalOpen,
    playlistModalOpen,
    bookmarkModalOpen: bookmarkModal !== null,
    scanOpen,
    recheckOpen,
    confirmOpen: confirmState !== null,
    coverConsentOpen,
    healthConsentOpen,
    topMenuOpen,
    sidebarMenuOpen,
    remotePopupOpen,
  });

  useEffect(() => {
    if (!activeWebBookmarkId) return;
    void window.nassau?.webSetOverlayHidden(overlayOpen);
  }, [overlayOpen, activeWebBookmarkId]);

  /* --- TV Remote (phone web remote) --- */
  const [tvRemoteStatus, setTvRemoteStatus] = useState<TvRemoteStatus | null>(null);
  /* Top-bar Remote button: turn the remote on if needed, then open
     the connect popup. Pairing is open only while the popup is. */
  const openRemotePopup = useCallback(async () => {
    if (!tvRemoteStatus?.enabled) {
      const next = await window.nassau?.tvRemoteSetEnabled(true);
      if (next) setTvRemoteStatus(next);
    }
    setRemotePopupOpen(true);
  }, [tvRemoteStatus?.enabled]);

  useEffect(() => {
    void window.nassau?.tvRemoteSetPairingOpen(remotePopupOpen);
    if (remotePopupOpen) {
      void window.nassau?.tvRemoteGetStatus().then((status) => {
        if (status) setTvRemoteStatus(status);
      });
    }
  }, [remotePopupOpen]);
  const preMuteVolumeRef = useRef<number | null>(null);

  useEffect(() => {
    let active = true;
    void window.nassau?.tvRemoteGetStatus().then((status) => {
      if (active && status) setTvRemoteStatus(status);
    });
    const offStatus = window.nassau?.onTvRemoteStatus((status) => setTvRemoteStatus(status));
    return () => {
      active = false;
      offStatus?.();
    };
  }, []);

  /* Report menu-music/view state for the phone's now-playing display. */
  useEffect(() => {
    if (!loaded) return;
    const track = state.audio.tracks.find((tr) => tr.id === state.audio.currentTrackId);
    window.nassau?.tvRemoteReportState({
      musicPlaying: state.audio.enabled && !pausedByLaunch && state.audio.tracks.length > 0,
      musicTitle: track?.name ?? null,
      musicVolume: state.audio.volume,
      view: settingsOpen ? 'settings' : (activeTab.kind ?? 'library'),
    });
  }, [loaded, state.audio, pausedByLaunch, settingsOpen, activeTab.kind]);

  const remoteBack = useCallback(() => {
    if (confirmState) return setConfirmState(null);
    if (settingsOpen) return setSettingsOpen(false);
    if (tabModalOpen || editingTab) {
      setTabModalOpen(false);
      return setEditingTab(null);
    }
    if (subModalOpen) return setSubModalOpen(false);
    if (itemModalOpen) return setItemModalOpen(false);
    if (channelModalOpen) return setChannelModalOpen(false);
    if (playlistModalOpen) return setPlaylistModalOpen(false);
    if (bookmarkModal) return setBookmarkModal(null);
    if (scanOpen) return setScanOpen(false);
    if (recheckOpen) return setRecheckOpen(false);
    if (activeWebBookmarkId) return closeWebView();
    if (searchQuery) return setSearchQuery('');
    const sub = activeSubsection;
    if (sub) {
      setState((prev) => ({ ...prev, activeSubsectionId: sub.parentId ?? null }));
    }
  }, [
    confirmState, settingsOpen, tabModalOpen, editingTab, subModalOpen, itemModalOpen,
    channelModalOpen, playlistModalOpen, bookmarkModal, scanOpen, recheckOpen,
    activeWebBookmarkId, searchQuery, activeSubsection, closeWebView,
  ]);

  const remoteHome = useCallback(() => {
    setSettingsOpen(false);
    setTabModalOpen(false);
    setEditingTab(null);
    setSubModalOpen(false);
    setItemModalOpen(false);
    setChannelModalOpen(false);
    setPlaylistModalOpen(false);
    setBookmarkModal(null);
    setScanOpen(false);
    setRecheckOpen(false);
    setConfirmState(null);
    setSearchQuery('');
    if (activeWebBookmarkId) closeWebView();
    const first = stateRef.current.tabs[0];
    if (first) {
      setState((prev) => ({ ...prev, activeTabId: first.id, activeSubsectionId: null }));
    }
  }, [activeWebBookmarkId, closeWebView]);

  const tvNavRef = useRef<((command: TvRemoteCommand) => void) | null>(null);

  /* TV mode takes the window fullscreen; leaving it restores the
     windowed desktop exactly as it was. */
  useEffect(() => {
    if (!loaded) return;
    void window.nassau?.setTvFullscreen(tvMode);
  }, [loaded, tvMode]);

  /* Entering TV mode auto-starts the TV Remote server so the phone
     can pair from the connect screen. Exiting stops it again — but
     only when TV mode started it. A server the user enabled
     independently in Settings keeps running. tvRemoteAutoStarted
     records which case applies (persisted, so a restart into TV
     mode behaves the same). */
  const prevTvModeRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (!loaded) return;
    const prev = prevTvModeRef.current;
    prevTvModeRef.current = tvMode;
    if (tvMode && prev !== true) {
      void (async () => {
        const status =
          tvRemoteStatus ?? (await window.nassau?.tvRemoteGetStatus()) ?? null;
        if (status && !status.enabled) {
          setState((p) => ({
            ...p,
            display: { ...p.display, tvRemoteAutoStarted: true },
          }));
          const next = await window.nassau?.tvRemoteSetEnabled(true);
          if (next) setTvRemoteStatus(next);
        }
      })();
    }
    if (!tvMode && prev === true && stateRef.current.display.tvRemoteAutoStarted) {
      setState((p) => ({
        ...p,
        display: { ...p.display, tvRemoteAutoStarted: false },
      }));
      void window.nassau
        ?.tvRemoteSetEnabled(false)
        .then((s) => s && setTvRemoteStatus(s));
    }
    // Runs on TV-mode transitions only; tvRemoteStatus is read fresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, tvMode]);

  /* Manual remote toggles (desktop Settings or TV settings) are the
     user's own choice: they clear the auto-started flag so exiting
     TV mode never stops a server the user turned on themselves. */
  const handleTvRemoteSetEnabled = useCallback((enabled: boolean) => {
    setState((p) => ({
      ...p,
      display: { ...p.display, tvRemoteAutoStarted: false },
    }));
    void window.nassau?.tvRemoteSetEnabled(enabled).then((s) => s && setTvRemoteStatus(s));
  }, []);

  const handleTvPlayChannel = useCallback(
    (item: LibraryEntry) => {
      handleChannelPlayed(item);
      if (!item.streamUrl) return;
      void window.nassau?.openPlayer({
        streamUrl: item.streamUrl,
        title: item.title,
        subtitle:
          [item.countryName, item.category].filter(Boolean).join(' • ') || undefined,
        language,
        allowPrivateHosts: item.channelOrigin === 'user',
      });
    },
    // handleChannelPlayed is stable enough for this call path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [language]
  );

  const handleTvAdd = useCallback(
    (tab: TabItem) => {
      setState((prev) => ({ ...prev, activeTabId: tab.id, activeSubsectionId: null }));
      if (tab.kind === 'iptv') setChannelModalOpen(true);
      else if (tab.kind === 'web') setBookmarkModal({ tabId: tab.id, editing: null });
      else {
        setEditingItem(null);
        setItemModalOpen(true);
      }
    },
    []
  );

  const handleRemoteCommand = useCallback(
    (command: TvRemoteCommand) => {
      // TV mode: the 10-foot shell owns D-pad focus, except while a
      // desktop modal is open on top of it (edit/delete dialogs),
      // where the prototype's geometric manager drives the modal.
      if (tvMode && !overlayOpen && tvNavRef.current) {
        if (
          command.type === 'nav' ||
          command.type === 'home' ||
          command.type === 'options' ||
          command.type === 'section'
        ) {
          tvNavRef.current(command);
          return;
        }
      }
      switch (command.type) {
        case 'nav': {
          if (command.key === 'back') return remoteBack();
          if (command.key === 'select') return remoteActivateFocus();
          return remoteMoveFocus(command.key);
        }
        case 'home':
          return remoteHome();
        case 'options':
          return remoteOptionsFocus();
        case 'section': {
          if (overlayOpen) return;
          const tabs = stateRef.current.tabs;
          if (tabs.length === 0) return;
          const currentIndex = tabs.findIndex((tab) => tab.id === stateRef.current.activeTabId);
          const next =
            currentIndex >= 0
              ? tabs[(currentIndex + command.delta + tabs.length) % tabs.length]
              : command.delta > 0
                ? tabs[0]
                : tabs[tabs.length - 1];
          setSearchQuery('');
          return setState((prev) => ({
            ...prev,
            activeTabId: next.id,
            activeSubsectionId: null,
          }));
        }
        case 'playpause':
          setPausedByLaunch(false);
          return setState((prev) => ({
            ...prev,
            audio: { ...prev.audio, enabled: !prev.audio.enabled },
          }));
        case 'volume':
          return setState((prev) => ({
            ...prev,
            audio: {
              ...prev.audio,
              volume: Math.max(0, Math.min(1, prev.audio.volume + command.delta)),
            },
          }));
        case 'mute':
          return setState((prev) => {
            if (prev.audio.volume > 0) {
              preMuteVolumeRef.current = prev.audio.volume;
              return { ...prev, audio: { ...prev.audio, volume: 0 } };
            }
            return {
              ...prev,
              audio: { ...prev.audio, volume: preMuteVolumeRef.current ?? 0.5 },
            };
          });
        default:
          return;
      }
    },
    [remoteBack, remoteHome, tvMode, overlayOpen]
  );

  useEffect(() => {
    const off = window.nassau?.onTvRemoteCommand(handleRemoteCommand);
    return () => off?.();
  }, [handleRemoteCommand]);

  /* Gamepad input uses the same main dispatch path as the phone
     remote. Polling is active whenever this window is focused
     (desktop included); the hook resets held state on blur. */
  const gamepads = useGamepadCommands(
    useCallback(
      (command: TvRemoteCommand) => {
        if (window.nassau?.gamepadCommand) {
          void window.nassau.gamepadCommand(command);
        } else {
          handleRemoteCommand(command);
        }
      },
      [handleRemoteCommand]
    ),
    loaded
  );

  const bgMediaUrl = toMediaUrl(state.display.backgroundPath);
  const hasCustomBg =
    state.display.backgroundType === 'solid' ||
    ((state.display.backgroundType === 'image' || state.display.backgroundType === 'live') &&
      Boolean(bgMediaUrl));

  return (
    <LocaleProvider language={language}>
    <div
      className="nassau-root"
      data-mode={state.display.baseMode}
      data-style={state.display.visualStyle}
      data-accent-mode={state.display.accentColor === 'chroma' ? 'chroma' : 'solid'}
      data-trim-mode={state.trim.colorOption === 'chroma' ? 'chroma' : 'solid'}
      data-trim-shadow={String(state.trim.windowShadow)}
      data-trim-spacer={String(state.trim.sidebarSpacer)}
      data-trim-buttons={String(state.trim.buttonTrim)}
      data-tv-mode={String(tvMode)}
      style={rootStyle}
    >
      {/* Background Stage */}
      <div
        className="bg-stage"
        style={
          state.display.backgroundType === 'solid'
            ? { background: state.display.backgroundColor }
            : undefined
        }
      >
        {!hasCustomBg && state.display.visualStyle === 'chroma' && (
          <div className="bg-ambient-mesh" />
        )}

        {state.display.backgroundType === 'image' && bgMediaUrl && (
          <img className="bg-media" src={bgMediaUrl} alt="" />
        )}

        {state.display.backgroundType === 'live' && bgMediaUrl && (
          isVideoPath(state.display.backgroundPath) ? (
            <video
              className="bg-media"
              src={bgMediaUrl}
              autoPlay
              loop
              muted
              playsInline
            />
          ) : (
            <img className="bg-media" src={bgMediaUrl} alt="" />
          )
        )}

        {hasCustomBg && <div className="bg-dim-overlay" />}
      </div>

      {tvMode ? (
        <TvShell
          state={state}
          iptvHealth={iptvHealth}
          tvLanguageUrls={tvLanguageUrls}
          onPlaybackResult={recordHealth}
          onVisibleChannelsChange={setVisibleChannelUrls}
          gamepads={gamepads}
          tvRemoteStatus={tvRemoteStatus}
          activeWebBookmark={activeWebBookmark}
          webNav={webNav}
          navRef={tvNavRef}
          onUpdateDisplay={updateDisplay}
          onLaunchItem={handleLaunchItem}
          onPlayChannel={handleTvPlayChannel}
          onToggleFavorite={(item) =>
            setState((prev) => ({
              ...prev,
              items: prev.items.map((i) =>
                i.id === item.id ? { ...i, favorite: i.favorite !== true } : i
              ),
            }))
          }
          onPatchItem={(itemId, patch) =>
            setState((prev) => ({
              ...prev,
              items: prev.items.map((i) => (i.id === itemId ? { ...i, ...patch } : i)),
            }))
          }
          onDeleteChannel={handleDeleteChannel}
          onEditItem={(item) => {
            setEditingItem(item);
            setItemModalOpen(true);
          }}
          onDeleteItem={(item) =>
            setConfirmState({
              title: t('confirm.removeItemTitle', { name: item.title }),
              message: t('confirm.removeItemMessage'),
              confirmLabel: t('confirm.removeItem'),
              onConfirm: () => {
                cascadeDeleteItems(
                  [item],
                  state.items.filter((i) => i.id !== item.id)
                );
                setState((prev) => ({
                  ...prev,
                  items: prev.items.filter((i) => i.id !== item.id),
                }));
                setConfirmState(null);
              },
            })
          }
          onOpenSubsection={handleOpenSubsection}
          onEditSubsection={(sub) => {
            setEditingSub(sub);
            setSubModalOpen(true);
          }}
          onDeleteSubsection={handleRequestDeleteSubsection}
          onOpenBookmark={(bookmark) => void openWebBookmark(bookmark)}
          onCloseWebView={closeWebView}
          onRenameBookmark={(bookmark) =>
            setBookmarkModal({ tabId: bookmark.tabId, editing: bookmark })
          }
          onRemoveBookmark={handleRemoveBookmark}
          onTvAdd={handleTvAdd}
          onTvRemoteSetEnabled={handleTvRemoteSetEnabled}
          onTvRemoteRefreshPairing={() => {
            void window.nassau?.tvRemoteRefreshPairing().then((st) => st && setTvRemoteStatus(st));
          }}
          onTvRemoteRevoke={(deviceId) => {
            void window.nassau?.tvRemoteRevoke(deviceId).then((st) => st && setTvRemoteStatus(st));
          }}
        />
      ) : (
      <div className="app-shell">
        <TopMenuBar
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          sortMode={state.sortMode}
          cardSize={state.display.cardSize}
          showBadges={state.display.showBadges}
          iconVariant={state.display.iconVariant ?? DEFAULT_ICON_VARIANT}
          onChangeSortMode={(sortMode) => setState((prev) => ({ ...prev, sortMode }))}
          onChangeCardSize={(cardSize) => updateDisplay({ cardSize })}
          onToggleBadges={() => updateDisplay({ showBadges: !state.display.showBadges })}
          onMenuOpenChange={setTopMenuOpen}
          onOpenSettings={(tab) => {
            setSettingsTab(tab);
            setSettingsOpen(true);
          }}
          onEnterTvMode={() => updateDisplay({ tvMode: true })}
          remoteEnabled={tvRemoteStatus?.enabled === true}
          onOpenRemote={() => void openRemotePopup()}
          onAddItem={() => {
            if (isIptvTab) {
              setChannelModalOpen(true);
            } else if (isWebTab) {
              setBookmarkModal({ tabId: activeTab.id, editing: null });
            } else {
              setEditingItem(null);
              setItemModalOpen(true);
            }
          }}
          onAddSubsection={() => {
            setEditingSub(null);
            setSubModalOpen(true);
          }}
          onAddTab={() => setTabModalOpen(true)}
          onScanSteam={handleScanSteam}
          onScanFolder={handleScanFolder}
          isIptvTab={isIptvTab}
          isWebTab={isWebTab}
        />

        <div className="workspace-body">
          <Sidebar
            tabs={state.tabs}
            activeTabId={activeTab.id}
            activeSubsectionId={activeSubsection?.id ?? null}
            recent={state.recent}
            webBookmarks={webBookmarks}
            activeWebBookmarkId={activeWebBookmarkId}
            expandedWebTabId={expandedWebTabId}
            onSelectTab={handleSelectTab}
            onAddTab={() => setTabModalOpen(true)}
            onRequestDeleteTab={handleRequestDeleteTab}
            onEditTab={(tab, focus) => {
              setEditingTabFocus(focus);
              setEditingTab(tab);
            }}
            onMoveTab={handleMoveTab}
            onReorderTabs={handleReorderTabs}
            onOverlayChange={setSidebarMenuOpen}
            onSelectRecent={handleSelectRecent}
            onToggleWebTab={handleToggleWebTab}
            onOpenBookmark={(bookmark) => void openWebBookmark(bookmark)}
            onAddBookmark={(tabId) => setBookmarkModal({ tabId, editing: null })}
            onRenameBookmark={(bookmark) =>
              setBookmarkModal({ tabId: bookmark.tabId, editing: bookmark })
            }
            onRemoveBookmark={handleRemoveBookmark}
            footerSlot={
              <MiniAudioBar
                audio={state.audio}
                isPausedByLaunch={pausedByLaunch}
                onSelectTrack={(trackId) => {
                  setPausedByLaunch(false);
                  setState((prev) => ({
                    ...prev,
                    audio: { ...prev.audio, currentTrackId: trackId, enabled: true },
                  }));
                }}
                onToggleEnabled={() => {
                  setPausedByLaunch(false);
                  setState((prev) => ({
                    ...prev,
                    audio: { ...prev.audio, enabled: !prev.audio.enabled },
                  }));
                }}
              />
            }
          />

          {isWebTab ? (
            <WebView
              bookmark={activeWebBookmark}
              navState={webNav}
              onBack={() => void window.nassau?.webBack()}
              onForward={() => void window.nassau?.webForward()}
              onAddBookmark={() => setBookmarkModal({ tabId: activeTab.id, editing: null })}
            />
          ) : isIptvTab ? (
            <IptvView
              tab={activeTab}
              channels={tabChannels}
              searchQuery={searchQuery}
              health={iptvHealth}
              healthProgress={iptvHealthProgress}
              snapshotsEnabled={state.display.channelSnapshots === true}
              language={language}
              catalogLoading={catalogLoading}
              catalogError={catalogError}
              onAddDefaults={() => void handleAddDefaultChannels(false)}
              onRefreshCatalog={() => void handleAddDefaultChannels(true)}
              onAddChannelUrl={() => {
                setChannelModalOpen(true);
              }}
              onAddPlaylist={() => setPlaylistModalOpen(true)}
              onToggleFavorite={(item) =>
                setState((prev) => ({
                  ...prev,
                  items: prev.items.map((i) =>
                    i.id === item.id ? { ...i, favorite: i.favorite !== true } : i
                  ),
                }))
              }
              onDeleteChannel={handleDeleteChannel}
              onRecheckUnavailable={handleRecheckUnavailable}
              onStopHealthChecks={stopHealthChecks}
              onVisibleChannelsChange={setVisibleChannelUrls}
              onChannelPlayed={handleChannelPlayed}
              onPlaybackResult={recordHealth}
            />
          ) : (
          <LibraryGrid
            activeTab={activeTab}
            activeSubsection={activeSubsection}
            subsectionTrail={activeTrail}
            subsections={tabSubsections}
            allSubsections={allTabSubsections}
            allTabItems={allTabItems}
            visibleItems={visibleItems}
            sortMode={state.sortMode}
            cardSize={state.display.cardSize}
            showBadges={state.display.showBadges}
            searchQuery={searchQuery}
            onOpenSubsection={handleOpenSubsection}
            onNavigateSubsection={(sub) => {
              if (sub) {
                handleOpenSubsection(sub);
              } else {
                setState((prev) => ({ ...prev, activeSubsectionId: null }));
              }
            }}
            onAddSubsection={() => {
              setEditingSub(null);
              setSubModalOpen(true);
            }}
            onRequestDeleteSubsection={handleRequestDeleteSubsection}
            onEditSubsection={(sub) => {
              setEditingSub(sub);
              setSubModalOpen(true);
            }}
            onAddItem={() => {
              setEditingItem(null);
              setItemModalOpen(true);
            }}
            onEditItem={(item) => {
              setEditingItem(item);
              setItemModalOpen(true);
            }}
            onDeleteItem={(item) =>
              setConfirmState({
                title: t('confirm.removeItemTitle', { name: item.title }),
                message: t('confirm.removeItemMessage'),
                confirmLabel: t('confirm.removeItem'),
                onConfirm: () => {
                  cascadeDeleteItems(
                    [item],
                    state.items.filter((i) => i.id !== item.id)
                  );
                  setState((prev) => ({
                    ...prev,
                    items: prev.items.filter((i) => i.id !== item.id),
                  }));
                  setConfirmState(null);
                },
              })
            }
            onLaunchItem={handleLaunchItem}
            onReorderSubsections={(dragId, targetId) =>
              setState((prev) => {
                const dragged = prev.subsections.find((s) => s.id === dragId);
                if (!dragged) return prev;
                const parentKey = dragged.parentId ?? null;
                const siblings = prev.subsections.filter(
                  (s) => s.tabId === activeTab.id && (s.parentId ?? null) === parentKey
                );
                const others = prev.subsections.filter(
                  (s) => !(s.tabId === activeTab.id && (s.parentId ?? null) === parentKey)
                );
                return {
                  ...prev,
                  subsections: [...others, ...reorderByIds(siblings, dragId, targetId)],
                };
              })
            }
            onReorderItems={(dragId, targetId) =>
              setState((prev) => {
                const subKey = activeSubsection?.id ?? null;
                const matching = prev.items.filter(
                  (i) => i.tabId === activeTab.id && i.subsectionId === subKey
                );
                const others = prev.items.filter(
                  (i) => !(i.tabId === activeTab.id && i.subsectionId === subKey)
                );
                return {
                  ...prev,
                  items: [...others, ...reorderByIds(matching, dragId, targetId)],
                };
              })
            }
            onMoveItemToSubsection={(itemId, subsectionId) => {
              const targetSub = state.subsections.find((s) => s.id === subsectionId);
              setState((prev) => ({
                ...prev,
                items: prev.items.map((i) =>
                  i.id === itemId ? { ...i, subsectionId } : i
                ),
              }));
              if (targetSub) {
                showToast(t('toast.movedItem', { name: targetSub.name }));
              }
            }}
          />
          )}
        </div>
      </div>
      )}

      {/* Modals */}
      <SettingsModal
        open={settingsOpen}
        initialSection={settingsTab}
        display={state.display}
        trim={state.trim}
        audio={state.audio}
        onClose={() => setSettingsOpen(false)}
        onUpdateDisplay={updateDisplay}
        onUpdateTrim={updateTrim}
        onUpdateAudio={(patch) => {
          if (patch.enabled) setPausedByLaunch(false);
          setState((prev) => ({
            ...prev,
            audio: { ...prev.audio, ...patch },
          }));
        }}
        onAddAudioTracks={handleAddAudioTracks}
        onPickPlaylistFolder={handlePickPlaylistFolder}
        onPickBackgroundFile={handlePickBackgroundFile}
        emulatorSystems={emulatorSystems}
        emulatorDefaults={state.emulatorDefaults ?? {}}
        onUpdateEmulatorDefault={handleEmulatorDefaultChange}
        launchFullscreen={state.launchFullscreen === true}
        onUpdateLaunchFullscreen={(fullscreen) =>
          setState((prev) => ({ ...prev, launchFullscreen: fullscreen }))
        }
        onRecheckEmulators={handleRecheckEmulators}
        tvRemoteStatus={tvRemoteStatus}
        onTvRemoteSetEnabled={handleTvRemoteSetEnabled}
        onTvRemoteRefreshPairing={() => {
          void window.nassau?.tvRemoteRefreshPairing().then((s) => s && setTvRemoteStatus(s));
        }}
        onTvRemoteRevoke={(deviceId) => {
          void window.nassau?.tvRemoteRevoke(deviceId).then((s) => s && setTvRemoteStatus(s));
        }}
        detailSettings={state.detailSettings}
        onUpdateDetailSettings={(patch) =>
          setState((prev) => ({
            ...prev,
            detailSettings: { ...(prev.detailSettings ?? {}), ...patch },
          }))
        }
        onOpenRemotePopup={() => {
          setSettingsOpen(false);
          void openRemotePopup();
        }}
      />

      <TabModal
        open={tabModalOpen || editingTab !== null}
        editing={editingTab}
        initialFocus={editingTabFocus}
        onClose={() => {
          setTabModalOpen(false);
          setEditingTab(null);
        }}
        onSave={handleAddTab}
        onSaveEdit={handleSaveEditTab}
      />

      <WebBookmarkModal
        open={bookmarkModal !== null}
        editing={bookmarkModal?.editing ?? null}
        onClose={() => setBookmarkModal(null)}
        onSave={handleSaveBookmark}
      />

      <ChannelModal
        open={channelModalOpen}
        onClose={() => setChannelModalOpen(false)}
        onSave={handleSaveChannel}
      />

      <PlaylistModal
        open={playlistModalOpen}
        onClose={() => setPlaylistModalOpen(false)}
        onSubmit={handleAddPlaylist}
      />

      <SubsectionModal
        open={subModalOpen}
        editing={editingSub}
        onClose={() => setSubModalOpen(false)}
        onPickCover={pickCoverFile}
        onSave={handleSaveSubsection}
      />

      <ItemModal
        open={itemModalOpen}
        editing={editingItem}
        subsections={state.subsections.filter((s) => s.tabId === activeTab.id)}
        defaultSubsectionId={activeSubsection?.id ?? null}
        onClose={() => setItemModalOpen(false)}
        onPickCover={pickCoverFile}
        onPickTarget={pickAndResolveTargetFile}
        onResolvePath={resolveExistingPath}
        onListProtons={async () => (await window.nassau?.listProtons()) ?? []}
        onOpenExternal={(url) => window.nassau?.openExternal(url)}
        onFetchCover={handleFetchCover}
        onSave={handleSaveItem}
      />

      <ScanPreviewModal
        open={scanOpen}
        result={scanResult}
        entries={scanEntries}
        onClose={() => setScanOpen(false)}
        onDefaultsChange={handleEmulatorDefaultChange}
        onImport={handleImportScan}
      />

      <RecheckModal
        open={recheckOpen}
        proposals={recheckProposals}
        itemTitles={Object.fromEntries(state.items.map((i) => [i.id, i.title]))}
        onClose={() => setRecheckOpen(false)}
        onApply={handleApplyRecheck}
      />

      <ConfirmDialog
        open={Boolean(confirmState)}
        title={confirmState?.title ?? ''}
        message={confirmState?.message ?? ''}
        confirmLabel={confirmState?.confirmLabel}
        onConfirm={() => confirmState?.onConfirm()}
        onCancel={() => setConfirmState(null)}
      />

      <ConfirmDialog
        open={coverConsentOpen}
        title={t('cover.consentTitle')}
        message={t('cover.consentMessage')}
        confirmLabel={t('cover.consentAllow')}
        cancelLabel={t('iptv.healthConsentNotNow')}
        confirmClassName="primary"
        onConfirm={() => handleCoverConsent(true)}
        onCancel={() => handleCoverConsent(false)}
      />

      <ConfirmDialog
        open={healthConsentOpen}
        title={t('iptv.healthConsentTitle')}
        message={`${t('iptv.healthConsentMessage')} ${t('iptv.healthConsentCatalogNote')}`}
        confirmLabel={t('iptv.healthConsentStart')}
        cancelLabel={t('iptv.healthConsentNotNow')}
        confirmClassName="primary"
        onConfirm={() => handleHealthConsent(true)}
        onCancel={() => handleHealthConsent(false)}
      />

      {remotePopupOpen && !tvMode && (
        <RemotePopup
          status={tvRemoteStatus}
          onClose={() => setRemotePopupOpen(false)}
          onRefreshPairing={() => {
            void window.nassau?.tvRemoteRefreshPairing().then((s) => s && setTvRemoteStatus(s));
          }}
          onRevokeDevice={(deviceId) => {
            void window.nassau?.tvRemoteRevoke(deviceId).then((s) => s && setTvRemoteStatus(s));
          }}
          onTurnOff={() => {
            void window.nassau?.tvRemoteSetEnabled(false).then((s) => s && setTvRemoteStatus(s));
            setRemotePopupOpen(false);
          }}
        />
      )}

      {toast && (
        <div
          className={`toast-banner ${activeWebBookmark ? 'toast-web' : ''}`}
          role="status"
        >
          {toast}
        </div>
      )}

    </div>
    </LocaleProvider>
  );
};
