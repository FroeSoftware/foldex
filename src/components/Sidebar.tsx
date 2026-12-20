import React, { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Clock,
  FolderOpen,
  Globe,
  ArrowDown,
  ArrowUp,
  Minus,
  Pencil,
  Plus,
  Shapes,
  Trash2,
} from 'lucide-react';
import { RecentEntry, TabItem, WebBookmark } from '../types';
import { DropPosition } from '../utils/tabOrder';
import { renderTabIcon } from './TabIcon';
import { useT } from '../i18n';

interface SidebarProps {
  tabs: TabItem[];
  activeTabId: string;
  activeSubsectionId: string | null;
  recent: RecentEntry[];
  /** All web bookmarks (filtered per web tab when rendering). */
  webBookmarks: WebBookmark[];
  activeWebBookmarkId: string | null;
  expandedWebTabId: string | null;
  onSelectTab: (tabId: string) => void;
  onAddTab: () => void;
  onRequestDeleteTab: (tab: TabItem) => void;
  /** Rename/re-icon a tab (opens the edit dialog at the given focus). */
  onEditTab: (tab: TabItem, focus: 'name' | 'icon') => void;
  /** Keyboard alternative to dragging: move a tab one step. */
  onMoveTab: (tabId: string, delta: -1 | 1) => void;
  /** Drag-and-drop reorder: move dragId before/after targetId. */
  onReorderTabs: (dragId: string, targetId: string, position: DropPosition) => void;
  onSelectRecent: (entry: RecentEntry) => void;
  onToggleWebTab: (tabId: string) => void;
  onOpenBookmark: (bookmark: WebBookmark) => void;
  onAddBookmark: (tabId: string) => void;
  onRenameBookmark: (bookmark: WebBookmark) => void;
  onRemoveBookmark: (bookmark: WebBookmark) => void;
  /** Reports when a sidebar menu is open so the web view can yield. */
  onOverlayChange?: (open: boolean) => void;
  footerSlot?: React.ReactNode;
}

interface BookmarkMenuState {
  bookmark: WebBookmark;
  x: number;
  y: number;
}

interface TabMenuState {
  tab: TabItem;
  x: number;
  y: number;
}

interface DropTarget {
  tabId: string;
  position: DropPosition;
}

export const Sidebar: React.FC<SidebarProps> = ({
  tabs,
  activeTabId,
  activeSubsectionId,
  recent,
  webBookmarks,
  activeWebBookmarkId,
  expandedWebTabId,
  onSelectTab,
  onAddTab,
  onRequestDeleteTab,
  onEditTab,
  onMoveTab,
  onReorderTabs,
  onSelectRecent,
  onToggleWebTab,
  onOpenBookmark,
  onAddBookmark,
  onRenameBookmark,
  onRemoveBookmark,
  onOverlayChange,
  footerSlot,
}) => {
  const t = useT();
  const [removeMode, setRemoveMode] = useState(false);
  const [bookmarkMenu, setBookmarkMenu] = useState<BookmarkMenuState | null>(null);
  const [tabMenu, setTabMenu] = useState<TabMenuState | null>(null);
  const [dragTabId, setDragTabId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);

  // Context menus close on any outside interaction.
  useEffect(() => {
    if (!bookmarkMenu && !tabMenu) return;
    const close = () => {
      setBookmarkMenu(null);
      setTabMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
    };
  }, [bookmarkMenu, tabMenu]);

  // A sidebar menu can extend past the sidebar's edge, where the
  // native web view would paint over it — report it as an overlay.
  const menuOpen = bookmarkMenu !== null || tabMenu !== null;
  useEffect(() => {
    onOverlayChange?.(menuOpen);
  }, [menuOpen, onOverlayChange]);
  useEffect(() => () => onOverlayChange?.(false), [onOverlayChange]);

  const endDrag = () => {
    setDragTabId(null);
    setDropTarget(null);
  };

  return (
    <aside className="sidebar">
      {/* Top Half: Quick Menu Tabs */}
      <div className="sidebar-section sidebar-tabs-section">
        <div className="sidebar-header">
          <span className="sidebar-title">{t('sidebar.quickMenu')}</span>
          <div className="sidebar-actions">
            <button
              type="button"
              className="mini-circle-btn"
              onClick={onAddTab}
              title={t('sidebar.addTab')}
              aria-label={t('sidebar.addTabLabel')}
            >
              <Plus size={14} />
            </button>
            <button
              type="button"
              className={`mini-circle-btn ${removeMode ? 'danger-active' : ''}`}
              onClick={() => setRemoveMode((v) => !v)}
              title={removeMode ? t('sidebar.doneRemoving') : t('sidebar.selectTabToRemove')}
              aria-label={t('sidebar.removeTabLabel')}
              disabled={tabs.length <= 1}
            >
              <Minus size={14} />
            </button>
          </div>
        </div>

        {removeMode && (
          <div className="remove-banner">
            {t('sidebar.clickTabToRemove')}
          </div>
        )}

        <div className="sidebar-list" data-testid="tab-list">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTabId && activeSubsectionId === null;
            const isParentActive = tab.id === activeTabId;
            const isWebTab = tab.kind === 'web';
            const expanded = isWebTab && expandedWebTabId === tab.id && !removeMode;
            const tabBookmarks = isWebTab
              ? webBookmarks
                  .filter((b) => b.tabId === tab.id)
                  .sort((a, b) => a.order - b.order || a.createdAt - b.createdAt)
              : [];
            const isDropBefore =
              dropTarget?.tabId === tab.id && dropTarget.position === 'before';
            const isDropAfter =
              dropTarget?.tabId === tab.id && dropTarget.position === 'after';
            return (
              <React.Fragment key={tab.id}>
                <button
                  type="button"
                  data-tab-id={tab.id}
                  draggable={!removeMode}
                  className={`sidebar-row ${isActive ? 'active' : isParentActive ? 'parent-active' : ''} ${
                    removeMode ? 'removable' : ''
                  } ${dragTabId === tab.id ? 'dragging' : ''} ${
                    isDropBefore ? 'drop-before' : ''
                  } ${isDropAfter ? 'drop-after' : ''}`}
                  onClick={() => {
                    if (removeMode) {
                      if (tabs.length > 1) {
                        onRequestDeleteTab(tab);
                      }
                      setRemoveMode(false);
                    } else if (isWebTab) {
                      onToggleWebTab(tab.id);
                    } else {
                      onSelectTab(tab.id);
                    }
                  }}
                  onContextMenu={(e) => {
                    if (removeMode) return;
                    e.preventDefault();
                    setBookmarkMenu(null);
                    setTabMenu({
                      tab,
                      x: Math.min(e.clientX, window.innerWidth - 210),
                      y: Math.min(e.clientY, window.innerHeight - 190),
                    });
                  }}
                  onDragStart={(e) => {
                    setDragTabId(tab.id);
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('application/x-nassau-tab', tab.id);
                    e.dataTransfer.setData('text/plain', tab.id);
                  }}
                  onDragOver={(e) => {
                    if (!dragTabId || dragTabId === tab.id) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    const rect = e.currentTarget.getBoundingClientRect();
                    const position: DropPosition =
                      e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                    setDropTarget((prev) =>
                      prev?.tabId === tab.id && prev.position === position
                        ? prev
                        : { tabId: tab.id, position }
                    );
                  }}
                  onDragLeave={() => {
                    setDropTarget((prev) => (prev?.tabId === tab.id ? null : prev));
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const dragId =
                      e.dataTransfer.getData('application/x-nassau-tab') || dragTabId;
                    if (dragId && dragId !== tab.id && dropTarget) {
                      onReorderTabs(dragId, tab.id, dropTarget.position);
                    }
                    endDrag();
                  }}
                  onDragEnd={endDrag}
                >
                  <span className="row-icon">{renderTabIcon(tab.icon, 16)}</span>
                  <span className="row-label">{tab.name}</span>
                  {isWebTab && !removeMode && (
                    <span className="row-chevron">
                      {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    </span>
                  )}
                  {removeMode && tabs.length > 1 && (
                    <span className="row-delete-icon">
                      <Trash2 size={14} />
                    </span>
                  )}
                </button>

                {expanded && (
                  <div className="web-dropdown">
                    {tabBookmarks.length === 0 && (
                      <div className="web-dropdown-empty">{t('web.noBookmarks')}</div>
                    )}
                    {tabBookmarks.map((bookmark) => (
                      <button
                        key={bookmark.id}
                        type="button"
                        className={`web-bookmark-row ${
                          bookmark.id === activeWebBookmarkId ? 'active' : ''
                        }`}
                        onClick={() => onOpenBookmark(bookmark)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setTabMenu(null);
                          setBookmarkMenu({
                            bookmark,
                            x: Math.min(e.clientX, window.innerWidth - 190),
                            y: Math.min(e.clientY, window.innerHeight - 110),
                          });
                        }}
                        title={bookmark.url}
                      >
                        <span className="row-icon">
                          <Globe size={14} />
                        </span>
                        <span className="row-label">{bookmark.title}</span>
                      </button>
                    ))}
                    <button
                      type="button"
                      className="web-bookmark-row web-add-row"
                      onClick={() => onAddBookmark(tab.id)}
                    >
                      <span className="row-icon">
                        <Plus size={14} />
                      </span>
                      <span className="row-label">{t('web.addBookmark')}</span>
                    </button>
                  </div>
                )}
              </React.Fragment>
            );
          })}
        </div>

        {tabMenu && (
          <div
            className="web-context-menu tab-context-menu"
            style={{ left: tabMenu.x, top: tabMenu.y }}
            onMouseDown={(e) => e.stopPropagation()}
            role="menu"
          >
            <button
              type="button"
              className="web-context-item"
              onClick={() => {
                onEditTab(tabMenu.tab, 'name');
                setTabMenu(null);
              }}
            >
              <Pencil size={14} />
              <span>{t('tab.rename')}</span>
            </button>
            <button
              type="button"
              className="web-context-item"
              onClick={() => {
                onEditTab(tabMenu.tab, 'icon');
                setTabMenu(null);
              }}
            >
              <Shapes size={14} />
              <span>{t('tab.changeIcon')}</span>
            </button>
            <button
              type="button"
              className="web-context-item"
              disabled={tabs.findIndex((x) => x.id === tabMenu.tab.id) <= 0}
              onClick={() => {
                onMoveTab(tabMenu.tab.id, -1);
                setTabMenu(null);
              }}
            >
              <ArrowUp size={14} />
              <span>{t('tab.moveUp')}</span>
            </button>
            <button
              type="button"
              className="web-context-item"
              disabled={
                tabs.findIndex((x) => x.id === tabMenu.tab.id) >= tabs.length - 1
              }
              onClick={() => {
                onMoveTab(tabMenu.tab.id, 1);
                setTabMenu(null);
              }}
            >
              <ArrowDown size={14} />
              <span>{t('tab.moveDown')}</span>
            </button>
            <div className="web-context-sep" />
            <button
              type="button"
              className="web-context-item danger"
              disabled={tabs.length <= 1}
              onClick={() => {
                onRequestDeleteTab(tabMenu.tab);
                setTabMenu(null);
              }}
            >
              <Trash2 size={14} />
              <span>{t('tab.remove')}</span>
            </button>
          </div>
        )}

        {bookmarkMenu && (
          <div
            className="web-context-menu"
            style={{ left: bookmarkMenu.x, top: bookmarkMenu.y }}
            onMouseDown={(e) => e.stopPropagation()}
            role="menu"
          >
            <button
              type="button"
              className="web-context-item"
              onClick={() => {
                onRenameBookmark(bookmarkMenu.bookmark);
                setBookmarkMenu(null);
              }}
            >
              <Pencil size={14} />
              <span>{t('web.rename')}</span>
            </button>
            <button
              type="button"
              className="web-context-item danger"
              onClick={() => {
                onRemoveBookmark(bookmarkMenu.bookmark);
                setBookmarkMenu(null);
              }}
            >
              <Trash2 size={14} />
              <span>{t('web.remove')}</span>
            </button>
          </div>
        )}
      </div>

      {/* Spacer / Divider */}
      <div className="sidebar-spacer" />

      {/* Bottom Half: Recently Viewed Tabs & Subsections */}
      <div className="sidebar-section sidebar-recent-section">
        <div className="sidebar-header">
          <span className="sidebar-title">
            <Clock size={12} style={{ marginInlineEnd: 6, verticalAlign: '-1px' }} />
            {t('sidebar.recentlyViewed')}
          </span>
        </div>

        <div className="sidebar-list">
          {recent.length === 0 ? (
            <div className="empty-recent">
              {t('sidebar.recentEmpty')}
            </div>
          ) : (
            recent.map((entry) => {
              const isCurrent =
                entry.tabId === activeTabId && entry.subsectionId === activeSubsectionId;
              return (
                <button
                  key={entry.id}
                  type="button"
                  className={`sidebar-row ${isCurrent ? 'active' : ''}`}
                  onClick={() => onSelectRecent(entry)}
                  title={entry.contextLabel ? `${entry.contextLabel} / ${entry.label}` : entry.label}
                >
                  <span className="row-icon">
                    <FolderOpen size={15} />
                  </span>
                  <span className="recent-text">
                    <span className="row-label">{entry.label}</span>
                    {entry.contextLabel && (
                      <span className="row-sublabel">{entry.contextLabel}</span>
                    )}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>

      {footerSlot && <div className="sidebar-footer">{footerSlot}</div>}
    </aside>
  );
};
