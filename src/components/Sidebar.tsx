import React, { useState } from 'react';
import {
  Clock,
  Film,
  Folder,
  FolderOpen,
  Gamepad2,
  Minus,
  Music,
  Plus,
  Sparkles,
  Trash2,
  Tv,
} from 'lucide-react';
import { RecentEntry, TabItem } from '../types';

interface SidebarProps {
  tabs: TabItem[];
  activeTabId: string;
  activeSubsectionId: string | null;
  recent: RecentEntry[];
  onSelectTab: (tabId: string) => void;
  onAddTab: () => void;
  onRequestDeleteTab: (tab: TabItem) => void;
  onSelectRecent: (entry: RecentEntry) => void;
  footerSlot?: React.ReactNode;
}

export function renderTabIcon(icon: TabItem['icon'], size = 16) {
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
    default:
      return <Folder size={size} />;
  }
}

export const Sidebar: React.FC<SidebarProps> = ({
  tabs,
  activeTabId,
  activeSubsectionId,
  recent,
  onSelectTab,
  onAddTab,
  onRequestDeleteTab,
  onSelectRecent,
  footerSlot,
}) => {
  const [removeMode, setRemoveMode] = useState(false);

  return (
    <aside className="sidebar">
      {/* Top Half: Quick Menu Tabs */}
      <div className="sidebar-section sidebar-tabs-section">
        <div className="sidebar-header">
          <span className="sidebar-title">Quick Menu</span>
          <div className="sidebar-actions">
            <button
              type="button"
              className="mini-circle-btn"
              onClick={onAddTab}
              title="Add new tab"
              aria-label="Add tab"
            >
              <Plus size={14} />
            </button>
            <button
              type="button"
              className={`mini-circle-btn ${removeMode ? 'danger-active' : ''}`}
              onClick={() => setRemoveMode((v) => !v)}
              title={removeMode ? 'Done removing tabs' : 'Select a tab to remove'}
              aria-label="Remove tab"
              disabled={tabs.length <= 1}
            >
              <Minus size={14} />
            </button>
          </div>
        </div>

        {removeMode && (
          <div className="remove-banner">
            Click a tab below to remove it
          </div>
        )}

        <div className="sidebar-list">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTabId && activeSubsectionId === null;
            const isParentActive = tab.id === activeTabId;
            return (
              <button
                key={tab.id}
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
                  } else {
                    onSelectTab(tab.id);
                  }
                }}
              >
                <span className="row-icon">{renderTabIcon(tab.icon, 16)}</span>
                <span className="row-label">{tab.name}</span>
                {removeMode && tabs.length > 1 && (
                  <span className="row-delete-icon">
                    <Trash2 size={14} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Spacer / Divider */}
      <div className="sidebar-spacer" />

      {/* Bottom Half: Recently Viewed Tabs & Subsections */}
      <div className="sidebar-section sidebar-recent-section">
        <div className="sidebar-header">
          <span className="sidebar-title">
            <Clock size={12} style={{ marginRight: 6, verticalAlign: '-1px' }} />
            Recently Viewed
          </span>
        </div>

        <div className="sidebar-list">
          {recent.length === 0 ? (
            <div className="empty-recent">
              Open a subsection or launch an item inside one and it will show up here.
            </div>
          ) : (
            recent.map((entry) => {
              const isCurrent =
                entry.tabId === activeTabId && entry.subsectionId === activeSubsectionId;
              return (
                <button
                  key={entry.id}
                  type="button"
                  className={`sidebar-row recent-row ${isCurrent ? 'active' : ''}`}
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
