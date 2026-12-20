import React, { useEffect, useState } from 'react';
import {
  Antenna,
  ChevronDown,
  ChevronRight,
  Clock,
  Film,
  Folder,
  FolderOpen,
  Gamepad2,
  Globe,
  Minus,
  Music,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  Tv,
} from 'lucide-react';
import { RecentEntry, TabItem, WebBookmark } from '../types';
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
  onSelectRecent: (entry: RecentEntry) => void;
  onToggleWebTab: (tabId: string) => void;
  onOpenBookmark: (bookmark: WebBookmark) => void;
  onAddBookmark: (tabId: string) => void;
  onRenameBookmark: (bookmark: WebBookmark) => void;
  onRemoveBookmark: (bookmark: WebBookmark) => void;
  footerSlot?: React.ReactNode;
}

interface BookmarkMenuState {
  bookmark: WebBookmark;
  x: number;
  y: number;
}

function renderTabIcon(icon: TabItem['icon'], size = 16) {
  switch (icon) {
    case 'gamepad':
      return <Gamepad2 size={size} />;
    case 'film':
      return <Film size={size} />;
    case 'tv':
      return <Tv size={size} />;
    case 'music':
      return <Music size={size} />;
    case 'sparkles':
      return <Sparkles size={size} />;
    case 'antenna':
      return <Antenna size={size} />;
    case 'globe':
      return <Globe size={size} />;
    default:
      return <Folder size={size} />;
  }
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
  onSelectRecent,
  onToggleWebTab,
  onOpenBookmark,
  onAddBookmark,
  onRenameBookmark,
  onRemoveBookmark,
  footerSlot,
}) => {
  const t = useT();
  const [removeMode, setRemoveMode] = useState(false);
  const [bookmarkMenu, setBookmarkMenu] = useState<BookmarkMenuState | null>(null);

  // The bookmark context menu closes on any outside interaction.
  useEffect(() => {
    if (!bookmarkMenu) return;
    const close = () => setBookmarkMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setBookmarkMenu(null);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
    };
  }, [bookmarkMenu]);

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

        <div className="sidebar-list">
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
            return (
              <React.Fragment key={tab.id}>
                <button
                  type="button"
                  className={`sidebar-row ${isActive ? 'active' : isParentActive ? 'parent-active' : ''} ${
                    removeMode ? 'removable' : ''
                  }`}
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
