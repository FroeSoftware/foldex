import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  FolderPlus,
  ImagePlus,
  Info,
  Palette,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import { CardSize, SortMode } from '../types';

interface TopMenuBarProps {
  searchQuery: string;
  onSearchChange: (q: string) => void;
  sortMode: SortMode;
  cardSize: CardSize;
  showBadges: boolean;
  onChangeSortMode: (mode: SortMode) => void;
  onChangeCardSize: (size: CardSize) => void;
  onToggleBadges: () => void;
  onOpenSettings: (tab: 'display' | 'trim' | 'audio' | 'about') => void;
  onAddItem: () => void;
  onAddSubsection: () => void;
  onAddTab: () => void;
  onScanSteam: () => void;
  onScanFolder: () => void;
}

type OpenMenu = 'library' | 'settings' | 'view' | null;

export const TopMenuBar: React.FC<TopMenuBarProps> = ({
  searchQuery,
  onSearchChange,
  sortMode,
  cardSize,
  showBadges,
  onChangeSortMode,
  onChangeCardSize,
  onToggleBadges,
  onOpenSettings,
  onAddItem,
  onAddSubsection,
  onAddTab,
  onScanSteam,
  onScanFolder,
}) => {
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    window.addEventListener('mousedown', handleOutside);
    return () => window.removeEventListener('mousedown', handleOutside);
  }, []);

  const toggleMenu = (menu: Exclude<OpenMenu, null>) => {
    setOpenMenu((prev) => (prev === menu ? null : menu));
  };

  return (
    <header className="top-menubar" ref={barRef}>
      <div className="menubar-left">
        <div className="brand-pill" title="Foldex">
          <span className="brand-dot" />
          <span className="brand-name">Foldex</span>
        </div>

        <nav className="menu-items" aria-label="Main Menu">
          {/* Library Menu */}
          <div className="menu-wrapper">
            <button
              type="button"
              className={`menu-trigger ${openMenu === 'library' ? 'active' : ''}`}
              onClick={() => toggleMenu('library')}
            >
              <span>Library</span>
              <ChevronDown size={14} />
            </button>
            {openMenu === 'library' && (
              <div className="menu-dropdown">
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onAddItem();
                  }}
                >
                  <Plus size={15} />
                  <span>Add Game / Media / .exe…</span>
                </button>
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onAddSubsection();
                  }}
                >
                  <FolderPlus size={15} />
                  <span>New Subsection…</span>
                </button>
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onAddTab();
                  }}
                >
                  <Plus size={15} />
                  <span>New Sidebar Tab…</span>
                </button>
                <div className="dropdown-sep" />
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onScanSteam();
                  }}
                >
                  <Plus size={15} />
                  <span>Scan Installed Steam Games</span>
                </button>
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onScanFolder();
                  }}
                >
                  <FolderPlus size={15} />
                  <span>Scan Folder…</span>
                </button>
              </div>
            )}
          </div>

          {/* Settings Menu */}
          <div className="menu-wrapper">
            <button
              type="button"
              className={`menu-trigger ${openMenu === 'settings' ? 'active' : ''}`}
              onClick={() => toggleMenu('settings')}
            >
              <span>Settings</span>
              <ChevronDown size={14} />
            </button>
            {openMenu === 'settings' && (
              <div className="menu-dropdown">
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onOpenSettings('display');
                  }}
                >
                  <Palette size={15} />
                  <span>Display &amp; Appearance…</span>
                </button>
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onOpenSettings('trim');
                  }}
                >
                  <Sparkles size={15} />
                  <span>Trim…</span>
                </button>
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onOpenSettings('audio');
                  }}
                >
                  <Volume2 size={15} />
                  <span>Audio &amp; Menu Music…</span>
                </button>
                <div className="dropdown-sep" />
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onOpenSettings('about');
                  }}
                >
                  <Info size={15} />
                  <span>About Foldex</span>
                </button>
              </div>
            )}
          </div>

          {/* View Menu */}
          <div className="menu-wrapper">
            <button
              type="button"
              className={`menu-trigger ${openMenu === 'view' ? 'active' : ''}`}
              onClick={() => toggleMenu('view')}
            >
              <span>View</span>
              <ChevronDown size={14} />
            </button>
            {openMenu === 'view' && (
              <div className="menu-dropdown">
                <div className="dropdown-label">Sort Items &amp; Folders</div>
                {(
                  [
                    ['custom', 'Custom Folder Order'],
                    ['name-asc', 'Name (A → Z)'],
                    ['name-desc', 'Name (Z → A)'],
                    ['recent', 'Recently Added / Opened'],
                    ['source', 'Source / Type'],
                  ] as [SortMode, string][]
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    className={`dropdown-item ${sortMode === mode ? 'selected' : ''}`}
                    onClick={() => {
                      onChangeSortMode(mode);
                      setOpenMenu(null);
                    }}
                  >
                    <span>{label}</span>
                    {sortMode === mode && <span className="check-dot">●</span>}
                  </button>
                ))}
                <div className="dropdown-sep" />
                <div className="dropdown-label">Cover Size</div>
                <div className="dropdown-segmented">
                  {(['compact', 'standard', 'large'] as CardSize[]).map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      className={`seg-btn ${cardSize === sz ? 'active' : ''}`}
                      onClick={() => onChangeCardSize(sz)}
                    >
                      {sz[0].toUpperCase() + sz.slice(1)}
                    </button>
                  ))}
                </div>
                <div className="dropdown-sep" />
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    onToggleBadges();
                    setOpenMenu(null);
                  }}
                >
                  <ImagePlus size={15} />
                  <span>{showBadges ? 'Hide' : 'Show'} Source Badges</span>
                </button>
              </div>
            )}
          </div>
        </nav>
      </div>

      <div className="menubar-right">
        <div className="search-box">
          <Search size={15} className="search-icon" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search library, subsections, covers…"
            aria-label="Search library"
          />
          {searchQuery && (
            <button
              type="button"
              className="search-clear"
              onClick={() => onSearchChange('')}
              aria-label="Clear search"
            >
              <X size={14} />
            </button>
          )}
        </div>

        <button
          type="button"
          className="icon-pill-btn"
          onClick={() => onOpenSettings('display')}
          title="Open Settings"
        >
          <SlidersHorizontal size={16} />
        </button>
      </div>
    </header>
  );
};
