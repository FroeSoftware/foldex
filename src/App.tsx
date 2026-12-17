import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createInitialState } from './data/seedData';
import {
  DisplaySettings,
  FileResolutionInfo,
  FoldexState,
  LibraryEntry,
  RecheckProposalInfo,
  RecentEntry,
  ScanFolderResultInfo,
  SourceType,
  SubsectionItem,
  SystemEmulatorOptionsInfo,
  TabItem,
  TrimColorOption,
  TrimSettings,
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
  return !item.coverImage || item.coverImage.startsWith('data:image/svg+xml');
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

export const App: React.FC = () => {
  const [state, setState] = useState<FoldexState>(() => createInitialState());
  const [loaded, setLoaded] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const [pausedByLaunch, setPausedByLaunch] = useState(false);

  // Modal states
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'display' | 'trim' | 'audio' | 'about'>('display');
  const [tabModalOpen, setTabModalOpen] = useState(false);
  const [subModalOpen, setSubModalOpen] = useState(false);
  const [editingSub, setEditingSub] = useState<SubsectionItem | null>(null);
  const [itemModalOpen, setItemModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<LibraryEntry | null>(null);
  const [scanResult, setScanResult] = useState<ScanFolderResultInfo | null>(null);
  const [scanEntries, setScanEntries] = useState<ScanPreviewEntry[]>([]);
  const [scanOpen, setScanOpen] = useState(false);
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
        const saved = await window.foldex?.loadState();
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
          setState({
            ...saved,
            recent,
            subsections: sanitizeSubsectionParents(
              Array.isArray(saved.subsections) ? saved.subsections : []
            ),
            display: {
              ...saved.display,
              visualStyle,
            },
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

  useEffect(() => {
    if (!loaded) return;
    const timer = window.setTimeout(() => {
      window.foldex?.saveState(state);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [state, loaded]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const fetchAndApplyCover = async (itemId: string, title: string, kind: string) => {
    if (!window.foldex?.fetchCover) return;
    const res = await window.foldex.fetchCover(title, kind);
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
    coverBackfillStartedRef.current = true;
    let cancelled = false;
    (async () => {
      const queue = state.items.filter(needsAutoCover);
      for (const item of queue) {
        if (cancelled) break;
        const tab = state.tabs.find((t) => t.id === item.tabId);
        await fetchAndApplyCover(
          item.id,
          item.title,
          coverKindFor(item.tabId, tab?.name, item.sourceType)
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loaded, state.display.autoFetchCovers]);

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
    entry: Omit<RecentEntry, 'viewedAt'>
  ): RecentEntry[] => {
    const filtered = prevRecent.filter((r) => r.id !== entry.id);
    return [{ ...entry, viewedAt: Date.now() }, ...filtered].slice(0, 12);
  };

  const handleSelectTab = (tabId: string) => {
    const tab = state.tabs.find((t) => t.id === tabId);
    if (!tab) return;
    setState((prev) => ({
      ...prev,
      activeTabId: tabId,
      activeSubsectionId: null,
    }));
  };

  const handleOpenSubsection = (sub: SubsectionItem) => {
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
    setState((prev) => ({
      ...prev,
      activeTabId: entry.tabId,
      activeSubsectionId: entry.subsectionId,
      recent: recordRecent(prev.recent, entry),
    }));
  };

  const handleAddTab = (name: string, icon: TabItem['icon']) => {
    const newTab: TabItem = {
      id: `tab-${Date.now()}`,
      name,
      icon,
    };
    setState((prev) => ({
      ...prev,
      tabs: [...prev.tabs, newTab],
      activeTabId: newTab.id,
      activeSubsectionId: null,
    }));
  };

  const handleRequestDeleteTab = (tab: TabItem) => {
    setConfirmState({
      title: `Remove "${tab.name}" tab?`,
      message: `This will remove the "${tab.name}" tab along with its subsections and items from Foldex.`,
      confirmLabel: 'Remove Tab',
      onConfirm: () => {
        setState((prev) => {
          const remainingTabs = prev.tabs.filter((t) => t.id !== tab.id);
          const nextActiveTab =
            prev.activeTabId === tab.id ? remainingTabs[0]?.id ?? '' : prev.activeTabId;
          return {
            ...prev,
            tabs: remainingTabs,
            subsections: prev.subsections.filter((s) => s.tabId !== tab.id),
            items: prev.items.filter((i) => i.tabId !== tab.id),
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
    const destination = parentSub ? `"${parentSub.name}"` : `the "${activeTab.name}" root folder`;
    setConfirmState({
      title: `Remove "${sub.name}"?`,
      message:
        insideCount > 0 || childCount > 0
          ? `Removing this subsection will move its ${insideCount} item(s) and ${childCount} subfolder(s) up to ${destination}. Nothing inside will be deleted.`
          : `Are you sure you want to remove the "${sub.name}" subsection?`,
      confirmLabel: 'Remove Subsection',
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

  const handleSaveItem = (data: {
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
  }) => {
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
      void fetchAndApplyCover(
        savedItemId,
        data.title,
        coverKindFor(activeTab.id, activeTab.name, data.sourceType)
      );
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

    const result = await window.foldex?.launchItem({
      itemId: item.id,
      title: item.title,
      sourceType: item.sourceType,
      targetPath: item.targetPath,
      args: item.launchArgs,
      exeRunner: item.exeRunner,
      protonDir: item.protonDir,
      steamRoot: item.steamRoot,
    });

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
    if (!window.foldex?.fetchCover) return null;
    const res = await window.foldex.fetchCover(
      title,
      coverKindFor(activeTab.id, activeTab.name, sourceType)
    );
    return res?.ok && res.coverPath ? res.coverPath : null;
  };

  const pickCoverFile = async (): Promise<string | null> => {
    const files = await window.foldex?.pickFile({
      title: 'Select Cover Image',
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
    });
    return files?.[0] ?? null;
  };

  const pickAndResolveTargetFile = async (): Promise<FileResolutionInfo | null> => {
    const files = await window.foldex?.pickFile({
      title: 'Select Game, .EXE, ROM, Video, or Audio File',
      filters: [{ name: 'All Files', extensions: ['*'] }],
    });
    const filePath = files?.[0];
    if (!filePath || !window.foldex) return null;
    return window.foldex.resolveFile(
      filePath,
      state.emulatorDefaults ?? {},
      state.launchFullscreen === true
    );
  };

  const resolveExistingPath = async (filePath: string): Promise<FileResolutionInfo | null> => {
    if (!filePath || !window.foldex) return null;
    return window.foldex.resolveFile(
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
    if (!window.foldex) return;
    const result = await window.foldex.scanFolder(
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

  const handleImportScan = (choices: ScanImportChoice[], mirrorFolders: boolean) => {
    if (choices.length === 0) return;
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

    const newItems: LibraryEntry[] = choices.map((choice, idx) => {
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
          ? `${entry.systemName ?? 'Emulator'}${emulatorName ? ` • ${emulatorName}` : ''}`
          : entry.subtitle;
      return {
        id: `item-scan-${now}-${idx}`,
        tabId: entry.tabId,
        subsectionId,
        title: entry.title,
        subtitle,
        sourceType,
        coverImage: entry.coverImage,
        targetPath: entry.targetPath,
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
      `Imported ${newItems.length} item(s) from folder scan${skipped > 0 ? ` • ${skipped} unrecognized file(s) skipped` : ''}${pkgSkipped > 0 ? ` • ${pkgSkipped} .pkg install package(s) skipped` : ''}.`
    );

    if (state.display.autoFetchCovers !== false) {
      void (async () => {
        for (const item of newItems) {
          if (needsAutoCover(item)) {
            const tab = state.tabs.find((t) => t.id === item.tabId);
            await fetchAndApplyCover(
              item.id,
              item.title,
              coverKindFor(item.tabId, tab?.name, item.sourceType)
            );
          }
        }
      })();
    }
  };

  const handleRecheckEmulators = async () => {
    if (!window.foldex) return;
    const emulatorItems = state.items
      .filter((i) => i.sourceType === 'emulator')
      .map((i) => ({ id: i.id, targetPath: i.targetPath, launchArgs: i.launchArgs }));
    const proposals = await window.foldex.recheckEmulators(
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
    showToast(`Updated ${proposals.length} emulator connection(s).`);
  };

  const handleEmulatorDefaultChange = (systemId: string, emulatorId: string) => {
    setState((prev) => ({
      ...prev,
      emulatorDefaults: { ...(prev.emulatorDefaults ?? {}), [systemId]: emulatorId },
    }));
  };

  useEffect(() => {
    if (!settingsOpen || !window.foldex) return;
    let active = true;
    window.foldex.listEmulatorSystems(state.launchFullscreen === true).then((systems) => {
      if (active) setEmulatorSystems(systems ?? []);
    });
    return () => {
      active = false;
    };
  }, [settingsOpen]);

  const handleScanSteam = async () => {
    if (!window.foldex) return;
    const found = await window.foldex.scanSteam();
    if (!found || found.length === 0) {
      showToast('No installed Steam games found in local Steam libraries.');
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
      showToast(`All ${found.length} installed Steam games are already in Foldex.`);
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
    showToast(`Imported ${newEntries.length} Steam game(s) with cached covers.`);

    if (state.display.autoFetchCovers !== false) {
      void (async () => {
        for (const entry of newEntries) {
          if (needsAutoCover(entry)) {
            await fetchAndApplyCover(entry.id, entry.title, 'game');
          }
        }
      })();
    }
  };

  const handlePickBackgroundFile = async (kind: 'image' | 'live') => {
    const files = await window.foldex?.pickFile({
      title: kind === 'image' ? 'Select Background Image' : 'Select Live Background (GIF / MP4)',
      filters:
        kind === 'image'
          ? [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
          : [{ name: 'Live Backgrounds', extensions: ['gif', 'mp4', 'webm'] }],
    });
    if (files?.[0]) {
      updateDisplay({ backgroundPath: files[0] });
    }
  };

  const handleAddAudioTracks = async () => {
    const files = await window.foldex?.pickFile({
      title: 'Select Menu Music Files',
      multi: true,
      filters: [{ name: 'Audio Files', extensions: ['mp3', 'wav', 'ogg', 'flac', 'm4a'] }],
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

  const updateDisplay = (patch: Partial<DisplaySettings>) => {
    setState((prev) => ({
      ...prev,
      display: { ...prev.display, ...patch },
    }));
  };

  const updateTrim = (patch: Partial<TrimSettings>) => {
    setState((prev) => ({
      ...prev,
      trim: { ...prev.trim, ...patch },
    }));
  };

  const TRIM_COLOR_MAP: Record<Exclude<TrimColorOption, 'chroma' | 'custom'>, string> = {
    'ubuntu-orange': '#e95420',
    'chroma-violet': '#8b5cf6',
    'electric-cyan': '#06b6d4',
    emerald: '#10b981',
    rose: '#f43f5e',
    'amber-gold': '#f59e0b',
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

  const bgMediaUrl = toMediaUrl(state.display.backgroundPath);
  const hasCustomBg =
    state.display.backgroundType === 'solid' ||
    ((state.display.backgroundType === 'image' || state.display.backgroundType === 'live') &&
      Boolean(bgMediaUrl));

  return (
    <div
      className="foldex-root"
      data-mode={state.display.baseMode}
      data-style={state.display.visualStyle}
      data-accent-mode={state.display.accentColor === 'chroma' ? 'chroma' : 'solid'}
      data-trim-mode={state.trim.colorOption === 'chroma' ? 'chroma' : 'solid'}
      data-trim-shadow={String(state.trim.windowShadow)}
      data-trim-spacer={String(state.trim.sidebarSpacer)}
      data-trim-buttons={String(state.trim.buttonTrim)}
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

      <div className="app-shell">
        <TopMenuBar
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          sortMode={state.sortMode}
          cardSize={state.display.cardSize}
          showBadges={state.display.showBadges}
          onChangeSortMode={(sortMode) => setState((prev) => ({ ...prev, sortMode }))}
          onChangeCardSize={(cardSize) => updateDisplay({ cardSize })}
          onToggleBadges={() => updateDisplay({ showBadges: !state.display.showBadges })}
          onOpenSettings={(tab) => {
            setSettingsTab(tab);
            setSettingsOpen(true);
          }}
          onAddItem={() => {
            setEditingItem(null);
            setItemModalOpen(true);
          }}
          onAddSubsection={() => {
            setEditingSub(null);
            setSubModalOpen(true);
          }}
          onAddTab={() => setTabModalOpen(true)}
          onScanSteam={handleScanSteam}
          onScanFolder={handleScanFolder}
        />

        <div className="workspace-body">
          <Sidebar
            tabs={state.tabs}
            activeTabId={activeTab.id}
            activeSubsectionId={activeSubsection?.id ?? null}
            recent={state.recent}
            onSelectTab={handleSelectTab}
            onAddTab={() => setTabModalOpen(true)}
            onRequestDeleteTab={handleRequestDeleteTab}
            onSelectRecent={handleSelectRecent}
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
                title: `Remove "${item.title}"?`,
                message: 'This will remove the cover entry from your Foldex library.',
                confirmLabel: 'Remove Item',
                onConfirm: () => {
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
                showToast(`Moved item into "${targetSub.name}"`);
              }
            }}
          />
        </div>
      </div>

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
        onPickBackgroundFile={handlePickBackgroundFile}
        emulatorSystems={emulatorSystems}
        emulatorDefaults={state.emulatorDefaults ?? {}}
        onUpdateEmulatorDefault={handleEmulatorDefaultChange}
        launchFullscreen={state.launchFullscreen === true}
        onUpdateLaunchFullscreen={(fullscreen) =>
          setState((prev) => ({ ...prev, launchFullscreen: fullscreen }))
        }
        onRecheckEmulators={handleRecheckEmulators}
      />

      <TabModal
        open={tabModalOpen}
        onClose={() => setTabModalOpen(false)}
        onSave={handleAddTab}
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
        onListProtons={async () => (await window.foldex?.listProtons()) ?? []}
        onOpenExternal={(url) => window.foldex?.openExternal(url)}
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

      {toast && <div className="toast-banner">{toast}</div>}
    </div>
  );
};
