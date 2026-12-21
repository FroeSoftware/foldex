import React, { useEffect, useRef, useState } from 'react';
import { PalmGlyph } from './PalmGlyph';
import {
  ChevronDown,
  FolderPlus,
  ImagePlus,
  Info,
  Palette,
  Plus,
  Search,
  SlidersHorizontal,
  Smartphone,
  Tv,
  Volume2,
  X,
} from 'lucide-react';
import { CardSize, IconVariant, SortMode } from '../types';
import { useT } from '../i18n';

interface TopMenuBarProps {
  searchQuery: string;
  onSearchChange: (q: string) => void;
  sortMode: SortMode;
  cardSize: CardSize;
  showBadges: boolean;
  onChangeSortMode: (mode: SortMode) => void;
  onChangeCardSize: (size: CardSize) => void;
  onToggleBadges: () => void;
  onOpenSettings: (tab: 'display' | 'audio' | 'about') => void;
  /** Enter TV mode (10-foot UI). Primary entry: TV button by Settings. */
  onEnterTvMode: () => void;
  /** Phone remote on/off; the Remote button sits left of the TV button. */
  remoteEnabled: boolean;
  onOpenRemote: () => void;
  /** Reports dropdown open state so the web view can yield the screen. */
  onMenuOpenChange?: (open: boolean) => void;
  onAddItem: () => void;
  onAddSubsection: () => void;
  onAddTab: () => void;
  onScanSteam: () => void;
  onScanFolder: () => void;
  /** True when the active tab is an IPTV section (Library menu adapts). */
  isIptvTab?: boolean;
  /** True when the active tab is a Web section (Library menu adapts). */
  isWebTab?: boolean;
  /** Selected app-icon variant; the wordmark palm follows it. */
  iconVariant: IconVariant;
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
  onEnterTvMode,
  remoteEnabled,
  onOpenRemote,
  onMenuOpenChange,
  onAddItem,
  onAddSubsection,
  onAddTab,
  onScanSteam,
  onScanFolder,
  isIptvTab = false,
  isWebTab = false,
  iconVariant,
}) => {
  const t = useT();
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

  // Dropdowns hang over the content area, where the native web view
  // would paint over them — report open state as an overlay.
  useEffect(() => {
    onMenuOpenChange?.(openMenu !== null);
  }, [openMenu, onMenuOpenChange]);
  useEffect(() => () => onMenuOpenChange?.(false), [onMenuOpenChange]);

  return (
    <header className="top-menubar" ref={barRef}>
      <div className="menubar-left">
        <div className="brand-pill" title="Nassau" data-icon-variant={iconVariant}>
          <PalmGlyph className="brand-palm" variant={iconVariant} />
          <span className="brand-name">nassau</span>
        </div>

        <nav className="menu-items" aria-label={t('menu.mainMenu')}>
          {/* Library Menu */}
          <div className="menu-wrapper">
            <button
              type="button"
              className={`menu-trigger ${openMenu === 'library' ? 'active' : ''}`}
              onClick={() => toggleMenu('library')}
            >
              <span>{t('menu.library')}</span>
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
                  <span>
                    {isIptvTab
                      ? t('menu.addChannelUrl')
                      : isWebTab
                        ? t('web.addBookmark')
                        : t('menu.addItem')}
                  </span>
                </button>
                {!isIptvTab && !isWebTab && (
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onAddSubsection();
                  }}
                >
                  <FolderPlus size={15} />
                  <span>{t('menu.newSubsection')}</span>
                </button>
                )}
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onAddTab();
                  }}
                >
                  <Plus size={15} />
                  <span>{t('menu.newTab')}</span>
                </button>
                {!isIptvTab && !isWebTab && (
                  <>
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
                  <span>{t('menu.scanSteam')}</span>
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
                  <span>{t('menu.scanFolder')}</span>
                </button>
                  </>
                )}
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
              <span>{t('menu.settings')}</span>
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
                  <span>{t('menu.display')}</span>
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
                  <span>{t('menu.audio')}</span>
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
                  <span>{t('menu.about')}</span>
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
              <span>{t('menu.view')}</span>
              <ChevronDown size={14} />
            </button>
            {openMenu === 'view' && (
              <div className="menu-dropdown">
                <div className="dropdown-label">{t('menu.sortLabel')}</div>
                {(
                  [
                    ['custom', t('menu.sortCustom')],
                    ['name-asc', t('menu.sortNameAsc')],
                    ['name-desc', t('menu.sortNameDesc')],
                    ['recent', t('menu.sortRecent')],
                    ['source', t('menu.sortSource')],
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
                <div className="dropdown-label">{t('menu.coverSize')}</div>
                <div className="dropdown-segmented">
                  {(['compact', 'standard', 'large'] as CardSize[]).map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      className={`seg-btn ${cardSize === sz ? 'active' : ''}`}
                      onClick={() => onChangeCardSize(sz)}
                    >
                      {t(sz === 'compact' ? 'menu.sizeCompact' : sz === 'large' ? 'menu.sizeLarge' : 'menu.sizeStandard')}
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
                  <span>{showBadges ? t('menu.hideBadges') : t('menu.showBadges')}</span>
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
            placeholder={t('menu.searchPlaceholder')}
            aria-label={t('menu.searchLabel')}
          />
          {searchQuery && (
            <button
              type="button"
              className="search-clear"
              onClick={() => onSearchChange('')}
              aria-label={t('menu.clearSearch')}
            >
              <X size={14} />
            </button>
          )}
        </div>

        <button
          type="button"
          className={`icon-pill-btn remote-btn ${remoteEnabled ? 'is-on' : ''}`}
          onClick={onOpenRemote}
          title={t('menu.phoneRemote')}
          aria-label={t('menu.phoneRemote')}
          aria-pressed={remoteEnabled}
        >
          <Smartphone size={16} />
        </button>

        <button
          type="button"
          className="icon-pill-btn tv-mode-btn"
          onClick={onEnterTvMode}
          title={t('tv.enterTvMode')}
          aria-label={t('tv.enterTvMode')}
        >
          <Tv size={16} />
        </button>

        <button
          type="button"
          className="icon-pill-btn settings-btn"
          onClick={() => onOpenSettings('display')}
          title={t('menu.openSettings')}
          aria-label={t('menu.openSettings')}
        >
          <SlidersHorizontal size={16} />
        </button>
      </div>
    </header>
  );
};
