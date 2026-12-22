import React, { useState } from 'react';
import iconChrome from '../assets/icons/icon-chrome.png';
import iconClassic from '../assets/icons/icon-classic.png';
import iconGold from '../assets/icons/icon-gold.png';
import iconSunset from '../assets/icons/icon-sunset.png';
import iconWhiteDark from '../assets/icons/icon-white-dark.png';
import {
  Check,
  Info,
  Monitor,
  Music,
  Plus,
  RefreshCw,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import {
  AudioSettings,
  BackgroundType,
  BaseMode,
  CardSize,
  DEFAULT_ICON_VARIANT,
  DisplaySettings,
  ICON_VARIANTS,
  IconVariant,
  LanguageCode,
  SystemEmulatorOptionsInfo,
  TrimColorOption,
  TrimSettings,
  TvRemoteStatus,
  TvThemeInfo,
  VisualStyle,
} from '../types';
import { ThemePreview } from './ThemePreview';
import { resolveTvTheme, tvThemeLayoutKeys } from '../utils/tvTheme';

const ICON_VARIANT_ART: Record<IconVariant, { thumb: string; labelKey: string }> = {
  chrome: { thumb: iconChrome, labelKey: 'settings.iconChrome' },
  classic: { thumb: iconClassic, labelKey: 'settings.iconClassic' },
  'white-dark': { thumb: iconWhiteDark, labelKey: 'settings.iconWhiteDark' },
  sunset: { thumb: iconSunset, labelKey: 'settings.iconSunset' },
  gold: { thumb: iconGold, labelKey: 'settings.iconGold' },
};
import { LANGUAGES, useT } from '../i18n';
import { fileBaseName } from '../utils/mediaUrl';

interface SettingsModalProps {
  open: boolean;
  initialSection: 'display' | 'audio' | 'about';
  display: DisplaySettings;
  trim: TrimSettings;
  audio: AudioSettings;
  onClose: () => void;
  onUpdateDisplay: (patch: Partial<DisplaySettings>) => void;
  onUpdateTrim: (patch: Partial<TrimSettings>) => void;
  onUpdateAudio: (patch: Partial<AudioSettings>) => void;
  onAddAudioTracks: () => void;
  onPickPlaylistFolder: () => void;
  onPickBackgroundFile: (kind: 'image' | 'live') => void;
  emulatorSystems: SystemEmulatorOptionsInfo[];
  emulatorDefaults: Record<string, string>;
  onUpdateEmulatorDefault: (systemId: string, emulatorId: string) => void;
  launchFullscreen: boolean;
  onUpdateLaunchFullscreen: (fullscreen: boolean) => void;
  onRecheckEmulators: () => void;
  tvRemoteStatus: TvRemoteStatus | null;
  onTvRemoteSetEnabled: (enabled: boolean) => void;
  onTvRemoteRefreshPairing: () => void;
  onTvRemoteRevoke: (deviceId: string) => void;
  /** Close Settings and open the top-bar remote popup (pairing). */
  onOpenRemotePopup: () => void;
  /** Round-3 achievement-provider settings (mock storage). */
  detailSettings?: import('../types').DetailSettings;
  onUpdateDetailSettings: (patch: Partial<import('../types').DetailSettings>) => void;
}

const ACCENT_SWATCHES = [
  { name: 'Ubuntu Orange', value: '#e95420' },
  { name: 'Chroma Violet', value: '#8b5cf6' },
  { name: 'Electric Cyan', value: '#06b6d4' },
  { name: 'Emerald', value: '#10b981' },
  { name: 'Rose', value: '#f43f5e' },
  { name: 'Amber Gold', value: '#f59e0b' },
];

const TRIM_COLOR_OPTIONS: { id: TrimColorOption; labelKey?: string; label?: string; color?: string }[] = [
  { id: 'chroma', labelKey: 'settings.chromaAnimated' },
  { id: 'ubuntu-orange', label: 'Ubuntu Orange', color: '#e95420' },
  { id: 'chroma-violet', label: 'Chroma Violet', color: '#8b5cf6' },
  { id: 'electric-cyan', label: 'Electric Cyan', color: '#06b6d4' },
  { id: 'emerald', label: 'Emerald', color: '#10b981' },
  { id: 'rose', label: 'Rose', color: '#f43f5e' },
  { id: 'amber-gold', label: 'Amber Gold', color: '#f59e0b' },
  { id: 'custom', labelKey: 'settings.customColor' },
];

const SOLID_SWATCHES = ['#18181c', '#1e293b', '#2b1b2e', '#102420', '#f3f4f6', '#e7e5e4'];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  initialSection,
  display,
  trim,
  audio,
  onClose,
  onUpdateDisplay,
  onUpdateTrim,
  onUpdateAudio,
  onAddAudioTracks,
  onPickPlaylistFolder,
  onPickBackgroundFile,
  emulatorSystems,
  emulatorDefaults,
  onUpdateEmulatorDefault,
  launchFullscreen,
  onUpdateLaunchFullscreen,
  onRecheckEmulators,
  tvRemoteStatus,
  onTvRemoteSetEnabled,
  onTvRemoteRefreshPairing,
  onTvRemoteRevoke,
  onOpenRemotePopup,
  detailSettings,
  onUpdateDetailSettings,
}) => {
  const t = useT();
  const [clearedKind, setClearedKind] = useState<string | null>(null);

  /* TV theme packs (Display section manager). */
  const [tvThemes, setTvThemes] = useState<TvThemeInfo[]>([]);
  /* Achievement API keys are write-only here: drafts go straight
     to main's encrypted store; saved keys never come back. When no
     system keyring exists the fallback is plaintext in the private
     settings file — say so instead of staying silent (audit B17). */
  const [encryptionAvailable, setEncryptionAvailable] = useState<boolean | null>(null);
  React.useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void window.nassau
      ?.getEncryptionStatus()
      .then((res) => {
        if (!cancelled) setEncryptionAvailable(res?.encryptionAvailable === true);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open]);
  const [raKeyDraft, setRaKeyDraft] = useState('');
  const [steamKeyDraft, setSteamKeyDraft] = useState('');
  const saveDetailKey = async (
    provider: 'ra' | 'steam',
    value: string,
    clear: (v: string) => void
  ) => {
    if (!value.trim()) return;
    const res = await window.nassau?.setDetailKey(provider, value.trim());
    clear('');
    if (res?.ok) {
      onUpdateDetailSettings({ raKeySet: res.raKeySet, steamKeySet: res.steamKeySet });
    }
  };
  const [themeMessage, setThemeMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [themeBusy, setThemeBusy] = useState(false);
  const activeTvTheme = resolveTvTheme(tvThemes, display.tvThemeId);
  const loadTvThemes = React.useCallback(async () => {
    const list = await window.nassau?.themesList().catch(() => null);
    if (Array.isArray(list)) setTvThemes(list);
  }, []);
  React.useEffect(() => {
    if (open) void loadTvThemes();
  }, [open, loadTvThemes]);
  const handleThemeImport = async () => {
    setThemeBusy(true);
    try {
      const res = await window.nassau?.themesImportFile();
      if (!res || res.canceled) return;
      if (res.ok) {
        setThemeMessage({
          text: t('tvThemes.imported', { name: res.name ?? res.themeId ?? '' }),
          error: false,
        });
        await loadTvThemes();
      } else {
        setThemeMessage({
          text: `${t('tvThemes.importError')}${res.reason ? ` ${res.reason}` : ''}`,
          error: true,
        });
      }
    } finally {
      setThemeBusy(false);
    }
  };
  const handleThemeScan = async () => {
    setThemeBusy(true);
    try {
      const results = await window.nassau?.themesScanFolder();
      if (!results || results.length === 0) return; // dialog canceled
      const added = results.filter((r) => r.ok);
      const failed = results.filter((r) => !r.ok);
      const lines = [
        t('tvThemes.scanResult', { added: added.length, failed: failed.length }),
        ...added.map((r) => t('tvThemes.imported', { name: r.name ?? r.file })),
        ...failed.map((r) => `${r.file}: ${r.reason ?? t('tvThemes.importError')}`),
      ];
      setThemeMessage({ text: lines.join('\n'), error: added.length === 0 });
      await loadTvThemes();
    } finally {
      setThemeBusy(false);
    }
  };
  const handleThemeOpenFolder = async () => {
    setThemeBusy(true);
    try {
      const res = await window.nassau?.themesOpenFolder();
      if (!res?.ok) {
        setThemeMessage({
          text: `${t('tvThemes.openFolderError')}${res?.reason ? ` ${res.reason}` : ''}`,
          error: true,
        });
      }
    } finally {
      setThemeBusy(false);
    }
  };
  const handleThemeRemove = async (theme: TvThemeInfo) => {
    setThemeBusy(true);
    try {
      const res = await window.nassau?.themesRemove(theme.id);
      if (res?.ok) {
        setThemeMessage({ text: t('tvThemes.removed', { name: theme.name }), error: false });
        if (display.tvThemeId === theme.id) onUpdateDisplay({ tvThemeId: 'default' });
        await loadTvThemes();
      } else {
        setThemeMessage({
          text: `${t('tvThemes.importError')}${res?.reason ? ` ${res.reason}` : ''}`,
          error: true,
        });
      }
    } finally {
      setThemeBusy(false);
    }
  };
  const handleClearData = async (
    kind: 'snapshots' | 'covers' | 'extracted' | 'health' | 'achievements' | 'browser-cache'
  ) => {
    const res = await window.nassau?.clearData(kind);
    if (res?.ok) setClearedKind(kind);
  };
  const [section, setSection] = React.useState<
    'display' | 'audio' | 'emulators' | 'tvremote' | 'about'
  >(initialSection);

  React.useEffect(() => {
    if (open) setSection(initialSection);
  }, [open, initialSection]);

  /* Theme picker scroll area: keep the active theme visible when
     the list loads or the Display section opens, without scrolling
     the outer Settings pane. Only the picker container moves, and
     only when the active card is outside its viewport (applying a
     visible card never yanks the list). */
  const themeScrollRef = React.useRef<HTMLDivElement | null>(null);
  React.useEffect(() => {
    const container = themeScrollRef.current;
    if (!open || section !== 'display' || !container) return;
    const card = container.querySelector<HTMLElement>(
      `[data-theme-id="${activeTvTheme.id}"]`
    );
    if (!card) return;
    const top = card.offsetTop;
    const bottom = top + card.offsetHeight;
    if (top < container.scrollTop) {
      container.scrollTop = Math.max(0, top - 12);
    } else if (bottom > container.scrollTop + container.clientHeight) {
      container.scrollTop = bottom - container.clientHeight + 12;
    }
  }, [open, section, tvThemes, activeTvTheme.id]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="ubuntu-settings-window"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t('settings.ariaLabel')}
      >
        {/* Ubuntu Settings Left Category Sidebar */}
        <aside className="settings-sidebar">
          <div className="settings-sidebar-header">{t('settings.title')}</div>
          <nav className="settings-nav">
            <button
              type="button"
              className={`settings-nav-item ${section === 'display' ? 'active' : ''}`}
              onClick={() => setSection('display')}
            >
              <Monitor size={17} />
              <span>{t('settings.display')}</span>
            </button>
            <button
              type="button"
              className={`settings-nav-item ${section === 'audio' ? 'active' : ''}`}
              onClick={() => setSection('audio')}
            >
              <Volume2 size={17} />
              <span>{t('settings.audio')}</span>
            </button>
            <button
              type="button"
              className={`settings-nav-item ${section === 'emulators' ? 'active' : ''}`}
              onClick={() => setSection('emulators')}
            >
              <Sparkles size={17} />
              <span>{t('settings.emulators')}</span>
            </button>
            <button
              type="button"
              className={`settings-nav-item ${section === 'tvremote' ? 'active' : ''}`}
              onClick={() => setSection('tvremote')}
            >
              <Smartphone size={17} />
              <span>{t('settings.tvRemote')}</span>
            </button>
            <button
              type="button"
              className={`settings-nav-item ${section === 'about' ? 'active' : ''}`}
              onClick={() => setSection('about')}
            >
              <Info size={17} />
              <span>{t('settings.about')}</span>
            </button>
          </nav>
        </aside>

        {/* Ubuntu Settings Right Content Pane */}
        <div className="settings-content">
          <div className="settings-topbar">
            <h2>
              {section === 'display'
                ? t('settings.displayTitle')
                : section === 'audio'
                    ? t('settings.audioTitle')
                    : section === 'emulators'
                      ? t('settings.emulatorsTitle')
                      : section === 'tvremote'
                        ? t('settings.tvRemoteTitle')
                        : t('settings.about')}
            </h2>
            <button type="button" className="close-x-btn" onClick={onClose} aria-label={t('settings.close')}>
              <X size={18} />
            </button>
          </div>

          <div className="settings-scroll">
            {section === 'display' && (
              <>
                <div className="pref-group-label">{t('settings.languageGroup')}</div>
                <div className="pref-card">
                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.language')}</div>
                      <div className="pref-desc">{t('settings.languageDesc')}</div>
                    </div>
                    <select
                      className="ubuntu-select"
                      value={display.language ?? 'en'}
                      onChange={(e) =>
                        onUpdateDisplay({ language: e.target.value as LanguageCode })
                      }
                      aria-label={t('settings.language')}
                    >
                      {LANGUAGES.map((lang) => (
                        <option key={lang.code} value={lang.code}>
                          {lang.nativeName}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="pref-group-label">{t('settings.styleGroup')}</div>
                <div className="pref-card">
                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.appearanceMode')}</div>
                      <div className="pref-desc">{t('settings.appearanceModeDesc')}</div>
                    </div>
                    <div className="segmented-control">
                      {(['light', 'dark'] as BaseMode[]).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          className={`seg-option ${display.baseMode === mode ? 'active' : ''}`}
                          onClick={() => onUpdateDisplay({ baseMode: mode })}
                        >
                          {mode === 'light' ? t('settings.light') : t('settings.dark')}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.displayPreset')}</div>
                      <div className="pref-desc">{t('settings.displayPresetDesc')}</div>
                    </div>
                    <select
                      className="ubuntu-select"
                      value={display.visualStyle}
                      onChange={(e) =>
                        onUpdateDisplay({ visualStyle: e.target.value as VisualStyle })
                      }
                    >
                      <option value="ubuntu-default">{t('settings.ubuntuDefault')}</option>
                      <option value="chroma">{t('settings.chroma')}</option>
                    </select>
                  </div>

                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.accentColor')}</div>
                      <div className="pref-desc">{t('settings.accentColorDesc')}</div>
                    </div>
                    <div className="swatch-row">
                      <button
                        type="button"
                        className={`color-dot chroma-dot ${display.accentColor === 'chroma' ? 'active' : ''}`}
                        title={t('settings.chromaAnimated')}
                        onClick={() => onUpdateDisplay({ accentColor: 'chroma' })}
                      />
                      {ACCENT_SWATCHES.map((sw) => (
                        <button
                          key={sw.value}
                          type="button"
                          className={`color-dot ${display.accentColor === sw.value ? 'active' : ''}`}
                          style={{ background: sw.value }}
                          title={sw.name}
                          onClick={() => onUpdateDisplay({ accentColor: sw.value })}
                        />
                      ))}
                      <input
                        type="color"
                        className="color-picker-input"
                        value={display.accentColor === 'chroma' ? '#8b5cf6' : display.accentColor}
                        onChange={(e) => onUpdateDisplay({ accentColor: e.target.value })}
                        title={t('settings.customAccent')}
                      />
                    </div>
                  </div>
                </div>


                <div className="pref-group-label">{t('settings.appIcon')}</div>
                <div className="pref-card">
                  <div className="pref-row icon-picker-row-wrap">
                    <div>
                      <div className="pref-title">{t('settings.appIcon')}</div>
                      <div className="pref-desc">{t('settings.appIconDesc')}</div>
                    </div>
                  </div>
                  <div
                    className="icon-picker-row"
                    role="radiogroup"
                    aria-label={t('settings.appIcon')}
                  >
                    {ICON_VARIANTS.map((variant) => {
                      const selected =
                        (display.iconVariant ?? DEFAULT_ICON_VARIANT) === variant;
                      return (
                        <button
                          key={variant}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          data-testid={`icon-variant-${variant}`}
                          className={`icon-variant-btn ${selected ? 'selected' : ''}`}
                          onClick={() => onUpdateDisplay({ iconVariant: variant })}
                        >
                          <img
                            className="icon-variant-thumb"
                            src={ICON_VARIANT_ART[variant].thumb}
                            alt=""
                            aria-hidden="true"
                          />
                          <span className="icon-variant-name">
                            {t(ICON_VARIANT_ART[variant].labelKey)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="pref-group-label">{t('settings.trimGroup')}</div>
                <div className="pref-card">
                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.trimColor')}</div>
                      <div className="pref-desc">{t('settings.trimColorDesc')}</div>
                    </div>
                    <div className="trim-select-wrap">
                      <select
                        className="ubuntu-select"
                        value={trim.colorOption}
                        onChange={(e) =>
                          onUpdateTrim({ colorOption: e.target.value as TrimColorOption })
                        }
                      >
                        {TRIM_COLOR_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.labelKey ? t(opt.labelKey) : opt.label}
                          </option>
                        ))}
                      </select>
                      {trim.colorOption === 'custom' && (
                        <input
                          type="color"
                          className="color-picker-input"
                          value={trim.customColor}
                          onChange={(e) => onUpdateTrim({ customColor: e.target.value })}
                          title={t('settings.customTrimColor')}
                        />
                      )}
                    </div>
                  </div>

                  {(
                    [
                      {
                        key: 'windowShadow',
                        title: t('settings.windowShadow'),
                        desc: t('settings.windowShadowDesc'),
                      },
                      {
                        key: 'sidebarSpacer',
                        title: t('settings.sidebarSpacer'),
                        desc: t('settings.sidebarSpacerDesc'),
                      },
                      {
                        key: 'buttonTrim',
                        title: t('settings.buttonTrim'),
                        desc: t('settings.buttonTrimDesc'),
                      },
                    ] as const
                  ).map((item) => {
                    const checked = trim[item.key];
                    return (
                      <button
                        key={item.key}
                        type="button"
                        role="checkbox"
                        aria-checked={checked}
                        className="pref-row trim-check-row"
                        onClick={() => onUpdateTrim({ [item.key]: !checked })}
                      >
                        <span className={`check-circle ${checked ? 'checked' : ''}`}>
                          {checked && <Check size={13} strokeWidth={3} />}
                        </span>
                        <div className="trim-check-text">
                          <div className="pref-title">{item.title}</div>
                          <div className="pref-desc">{item.desc}</div>
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div className="pref-group-label">{t('settings.wallpaperGroup')}</div>
                <div className="pref-card">
                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.backgroundSource')}</div>
                      <div className="pref-desc">{t('settings.backgroundSourceDesc')}</div>
                    </div>
                    <select
                      className="ubuntu-select"
                      value={display.backgroundType}
                      onChange={(e) =>
                        onUpdateDisplay({ backgroundType: e.target.value as BackgroundType })
                      }
                    >
                      <option value="none">{t('settings.bgNone')}</option>
                      <option value="solid">{t('settings.bgSolid')}</option>
                      <option value="image">{t('settings.bgImage')}</option>
                      <option value="live">{t('settings.bgLive')}</option>
                    </select>
                  </div>

                  {display.backgroundType === 'solid' && (
                    <div className="pref-row">
                      <div>
                        <div className="pref-title">{t('settings.bgSolid')}</div>
                        <div className="pref-desc">{t('settings.solidColorDesc')}</div>
                      </div>
                      <div className="swatch-row">
                        {SOLID_SWATCHES.map((c) => (
                          <button
                            key={c}
                            type="button"
                            className={`color-dot ${display.backgroundColor === c ? 'active' : ''}`}
                            style={{ background: c }}
                            onClick={() => onUpdateDisplay({ backgroundColor: c })}
                          />
                        ))}
                        <input
                          type="color"
                          className="color-picker-input"
                          value={display.backgroundColor}
                          onChange={(e) => onUpdateDisplay({ backgroundColor: e.target.value })}
                        />
                      </div>
                    </div>
                  )}

                  {(display.backgroundType === 'image' || display.backgroundType === 'live') && (
                    <div className="pref-row">
                      <div>
                        <div className="pref-title">
                          {display.backgroundType === 'image' ? t('settings.imageFile') : t('settings.gifVideoFile')}
                        </div>
                        <div className="pref-desc path-preview">
                          {display.backgroundPath
                            ? fileBaseName(display.backgroundPath)
                            : t('settings.noFileSelected')}
                        </div>
                      </div>
                      <div className="btn-pair">
                        <button
                          type="button"
                          className="ubuntu-btn primary"
                          onClick={() =>
                            onPickBackgroundFile(
                              display.backgroundType === 'image' ? 'image' : 'live'
                            )
                          }
                        >
                          <Upload size={14} />
                          <span>{t('common.browse')}</span>
                        </button>
                        {display.backgroundPath && (
                          <button
                            type="button"
                            className="ubuntu-btn"
                            onClick={() => onUpdateDisplay({ backgroundPath: '' })}
                          >
                            {t('common.clear')}
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.backgroundBlur')}</div>
                      <div className="pref-desc">{t('settings.backgroundBlurDesc', { value: display.backgroundBlur })}</div>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={32}
                      value={display.backgroundBlur}
                      onChange={(e) =>
                        onUpdateDisplay({ backgroundBlur: Number(e.target.value) })
                      }
                      className="ubuntu-slider"
                    />
                  </div>

                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.backgroundDimming')}</div>
                      <div className="pref-desc">{t('settings.backgroundDimmingDesc', { value: display.backgroundDim })}</div>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={85}
                      value={display.backgroundDim}
                      onChange={(e) =>
                        onUpdateDisplay({ backgroundDim: Number(e.target.value) })
                      }
                      className="ubuntu-slider"
                    />
                  </div>

                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.panelOpacity')}</div>
                      <div className="pref-desc">{t('settings.panelOpacityDesc', { value: display.cardOpacity })}</div>
                    </div>
                    <input
                      type="range"
                      min={35}
                      max={100}
                      value={display.cardOpacity}
                      onChange={(e) =>
                        onUpdateDisplay({ cardOpacity: Number(e.target.value) })
                      }
                      className="ubuntu-slider"
                    />
                  </div>
                </div>

                <div className="pref-group-label">{t('settings.libraryLayout')}</div>
                <div className="pref-card">
                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.coverCardSize')}</div>
                      <div className="pref-desc">{t('settings.coverCardSizeDesc')}</div>
                    </div>
                    <select
                      className="ubuntu-select"
                      value={display.cardSize}
                      onChange={(e) => onUpdateDisplay({ cardSize: e.target.value as CardSize })}
                    >
                      <option value="compact">{t('menu.sizeCompact')}</option>
                      <option value="standard">{t('menu.sizeStandard')}</option>
                      <option value="large">{t('menu.sizeLarge')}</option>
                    </select>
                  </div>

                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.showBadges')}</div>
                      <div className="pref-desc">{t('settings.showBadgesDesc')}</div>
                    </div>
                    <label className="ubuntu-switch">
                      <input
                        type="checkbox"
                        checked={display.showBadges}
                        onChange={(e) => onUpdateDisplay({ showBadges: e.target.checked })}
                      />
                      <span className="switch-track" />
                    </label>
                  </div>

                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.tvMode')}</div>
                      <div className="pref-desc">{t('settings.tvModeDesc')}</div>
                    </div>
                    <label className="ubuntu-switch">
                      <input
                        type="checkbox"
                        checked={display.tvMode === true}
                        aria-label={t('settings.tvMode')}
                        onChange={(e) => onUpdateDisplay({ tvMode: e.target.checked })}
                      />
                      <span className="switch-track" />
                    </label>
                  </div>

                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.autoFetchCovers')}</div>
                      <div className="pref-desc">{t('settings.autoFetchCoversDesc')}</div>
                    </div>
                    <label className="ubuntu-switch">
                      <input
                        type="checkbox"
                        checked={display.autoFetchCovers !== false}
                        onChange={(e) => onUpdateDisplay({ autoFetchCovers: e.target.checked })}
                      />
                      <span className="switch-track" />
                    </label>
                  </div>

                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.onlineLookups')}</div>
                      <div className="pref-desc">{t('settings.onlineLookupsDesc')}</div>
                    </div>
                    <label className="ubuntu-switch">
                      <input
                        type="checkbox"
                        checked={display.coverFetchConsent === true}
                        onChange={(e) =>
                          onUpdateDisplay({ coverFetchConsent: e.target.checked })
                        }
                        aria-label={t('settings.onlineLookups')}
                      />
                      <span className="switch-track" />
                    </label>
                  </div>
                </div>

                <div className="pref-group-label">{t('settings.iptvGroup')}</div>
                <div className="pref-card">
                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.healthMode')}</div>
                      <div className="pref-desc">{t('settings.healthModeDesc')}</div>
                    </div>
                    <select
                      className="ubuntu-select"
                      value={
                        display.healthCheckMode ??
                        (display.checkChannelsAutomatically === false ? 'off' : 'all')
                      }
                      onChange={(e) => {
                        const mode = e.target.value as 'off' | 'visible' | 'all';
                        onUpdateDisplay({
                          healthCheckMode: mode,
                          checkChannelsAutomatically: mode !== 'off',
                        });
                      }}
                      aria-label={t('settings.healthMode')}
                    >
                      <option value="off">{t('settings.healthModeOff')}</option>
                      <option value="visible">{t('settings.healthModeVisible')}</option>
                      <option value="all">{t('settings.healthModeAll')}</option>
                    </select>
                  </div>
                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.snapshots')}</div>
                      <div className="pref-desc">{t('settings.snapshotsDesc')}</div>
                    </div>
                    <label className="ubuntu-switch">
                      <input
                        type="checkbox"
                        checked={display.channelSnapshots === true}
                        onChange={(e) =>
                          onUpdateDisplay({ channelSnapshots: e.target.checked })
                        }
                        aria-label={t('settings.snapshots')}
                      />
                      <span className="switch-track" />
                    </label>
                  </div>
                </div>

                <div className="pref-group-label">{t('settings.privacyGroup')}</div>
                <div className="pref-card">
                  {(
                    [
                      ['snapshots', 'settings.clearSnapshots'],
                      ['covers', 'settings.clearCovers'],
                      ['extracted', 'settings.clearExtracted'],
                      ['health', 'settings.clearHealth'],
                      ['achievements', 'settings.clearAchievements'],
                      ['browser-cache', 'settings.clearBrowserCache'],
                    ] as const
                  ).map(([kind, labelKey]) => (
                    <div className="pref-row" key={kind}>
                      <div>
                        <div className="pref-title">{t(labelKey)}</div>
                        {clearedKind === kind && (
                          <div className="pref-desc">{t('settings.cleared')}</div>
                        )}
                      </div>
                      <button
                        type="button"
                        className="ubuntu-btn"
                        onClick={() => void handleClearData(kind)}
                      >
                        {t('common.clear')}
                      </button>
                    </div>
                  ))}
                </div>
                <div className="pref-group-label">{t('settings.tvThemes')}</div>
                <div className="pref-card">
                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.tvThemes')}</div>
                      <div className="pref-desc">{t('tvThemes.desc')}</div>
                    </div>
                    <div className="theme-pack-actions">
                      <button
                        type="button"
                        className="ubuntu-btn primary"
                        disabled={themeBusy}
                        onClick={() => void handleThemeImport()}
                      >
                        <Upload size={14} />
                        <span>{t('tvThemes.add')}</span>
                      </button>
                      <button
                        type="button"
                        className="ubuntu-btn"
                        disabled={themeBusy}
                        onClick={() => void handleThemeScan()}
                      >
                        <span>{t('tvThemes.scan')}</span>
                      </button>
                      <button
                        type="button"
                        className="ubuntu-btn"
                        disabled={themeBusy}
                        onClick={() => void handleThemeOpenFolder()}
                      >
                        <span>{t('tvThemes.openFolder')}</span>
                      </button>
                    </div>
                  </div>
                  {themeMessage && (
                    <div
                      className={`theme-pack-message ${themeMessage.error ? 'is-error' : ''}`}
                      role="status"
                    >
                      {themeMessage.text}
                    </div>
                  )}
                  <div className="theme-pack-scroll" ref={themeScrollRef}>
                  <div className="theme-pack-grid">
                    {(tvThemes.length > 0 ? tvThemes : [activeTvTheme]).map((theme) => {
                      const isActive = theme.id === activeTvTheme.id;
                      return (
                        <div
                          key={theme.id}
                          data-theme-id={theme.id}
                          className={`theme-pack-card ${isActive ? 'is-active' : ''}`}
                        >
                          <ThemePreview theme={theme} />
                          <div className="theme-pack-name-row">
                            <span className="theme-pack-name">{theme.name}</span>
                            {isActive && (
                              <span className="theme-pack-active-badge">
                                {t('tvThemes.active')}
                              </span>
                            )}
                          </div>
                          <div className="theme-pack-author">
                            {theme.builtin
                              ? t('tvThemes.builtin')
                              : t('tvThemes.byAuthor', { author: theme.author })}
                          </div>
                          <div className="theme-pack-layout">
                            {tvThemeLayoutKeys(theme)
                              .map((key) => t(key))
                              .join(' · ')}
                          </div>
                          <div className="theme-pack-buttons">
                            <button
                              type="button"
                              className="ubuntu-btn primary"
                              disabled={isActive || themeBusy}
                              onClick={() => onUpdateDisplay({ tvThemeId: theme.id })}
                            >
                              {t('tvThemes.apply')}
                            </button>
                            {!theme.builtin && (
                              <button
                                type="button"
                                className="ubuntu-btn danger"
                                disabled={themeBusy}
                                onClick={() => void handleThemeRemove(theme)}
                              >
                                {t('tvThemes.remove')}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  </div>
                </div>
                <div className="pref-group-label">{t('settings.detailProviders')}</div>
                <div className="pref-card">
                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.detailProviders')}</div>
                      <div className="pref-desc">{t('settings.detailProvidersDesc')}</div>
                      {encryptionAvailable === false && (
                        <div className="pref-desc">{t('settings.noKeyringNotice')}</div>
                      )}
                    </div>
                  </div>
                  <div className="pref-row">
                    <div className="pref-title">{t('settings.raUsername')}</div>
                    <input
                      type="text"
                      className="ubuntu-input"
                      value={detailSettings?.raUsername ?? ''}
                      autoComplete="off"
                      onChange={(e) => onUpdateDetailSettings({ raUsername: e.target.value })}
                    />
                  </div>
                  <div className="pref-row">
                    <div className="pref-title">{t('settings.raApiKey')}</div>
                    <input
                      type="password"
                      className="ubuntu-input"
                      value={raKeyDraft}
                      placeholder={detailSettings?.raKeySet ? t('settings.apiKeySaved') : ''}
                      autoComplete="off"
                      onChange={(e) => setRaKeyDraft(e.target.value)}
                      onBlur={() => void saveDetailKey('ra', raKeyDraft, setRaKeyDraft)}
                    />
                  </div>
                  <div className="pref-row">
                    <div className="pref-title">{t('settings.steamApiKey')}</div>
                    <input
                      type="password"
                      className="ubuntu-input"
                      value={steamKeyDraft}
                      placeholder={detailSettings?.steamKeySet ? t('settings.apiKeySaved') : ''}
                      autoComplete="off"
                      onChange={(e) => setSteamKeyDraft(e.target.value)}
                      onBlur={() => void saveDetailKey('steam', steamKeyDraft, setSteamKeyDraft)}
                    />
                  </div>
                  <div className="pref-row">
                    <div className="pref-title">{t('settings.steamId')}</div>
                    <input
                      type="text"
                      className="ubuntu-input"
                      value={detailSettings?.steamId ?? ''}
                      placeholder={t('settings.steamIdAuto')}
                      autoComplete="off"
                      onChange={(e) => onUpdateDetailSettings({ steamId: e.target.value })}
                    />
                  </div>
                </div>

              </>
            )}

            {section === 'audio' && (
              <>
                <div className="pref-group-label">{t('settings.menuMusicGroup')}</div>
                <div className="pref-card">
                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.enableSoundtrack')}</div>
                      <div className="pref-desc">{t('settings.enableSoundtrackDesc')}</div>
                    </div>
                    <label className="ubuntu-switch">
                      <input
                        type="checkbox"
                        checked={audio.enabled}
                        onChange={(e) => onUpdateAudio({ enabled: e.target.checked })}
                      />
                      <span className="switch-track" />
                    </label>
                  </div>

                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.musicVolume')}</div>
                      <div className="pref-desc">{Math.round(audio.volume * 100)}%</div>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={Math.round(audio.volume * 100)}
                      onChange={(e) =>
                        onUpdateAudio({ volume: Number(e.target.value) / 100 })
                      }
                      className="ubuntu-slider"
                    />
                  </div>

                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.loopSoundtrack')}</div>
                      <div className="pref-desc">{t('settings.loopSoundtrackDesc')}</div>
                    </div>
                    <label className="ubuntu-switch">
                      <input
                        type="checkbox"
                        checked={audio.loop}
                        onChange={(e) => onUpdateAudio({ loop: e.target.checked })}
                      />
                      <span className="switch-track" />
                    </label>
                  </div>

                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.pauseOnLaunch')}</div>
                      <div className="pref-desc">{t('settings.pauseOnLaunchDesc')}</div>
                    </div>
                    <label className="ubuntu-switch">
                      <input
                        type="checkbox"
                        checked={audio.pauseOnLaunch}
                        onChange={(e) => onUpdateAudio({ pauseOnLaunch: e.target.checked })}
                      />
                      <span className="switch-track" />
                    </label>
                  </div>
                </div>

                <div className="pref-group-label">{t('settings.playlistGroup')}</div>
                <div className="pref-card">
                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.playlistFolder')}</div>
                      <div className="pref-desc path-preview">
                        {audio.playlistFolder
                          ? t('settings.playlistCount', {
                              folder: fileBaseName(audio.playlistFolder),
                              count: audio.tracks.length,
                            })
                          : t('settings.playlistFolderDesc')}
                      </div>
                    </div>
                    <div className="btn-pair">
                      <button
                        type="button"
                        className="ubuntu-btn primary"
                        onClick={onPickPlaylistFolder}
                      >
                        <Upload size={14} />
                        <span>{t('common.browse')}</span>
                      </button>
                      {audio.playlistFolder && (
                        <button
                          type="button"
                          className="ubuntu-btn"
                          onClick={() =>
                            onUpdateAudio({ playlistFolder: undefined, tracks: [], currentTrackId: null })
                          }
                        >
                          {t('common.clear')}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.shuffle')}</div>
                      <div className="pref-desc">{t('settings.shuffleDesc')}</div>
                    </div>
                    <label className="ubuntu-switch">
                      <input
                        type="checkbox"
                        checked={audio.shuffle === true}
                        onChange={(e) => onUpdateAudio({ shuffle: e.target.checked })}
                      />
                      <span className="switch-track" />
                    </label>
                  </div>
                </div>

                <div className="pref-group-label-row">
                  <span className="pref-group-label">{t('settings.tracks')}</span>
                  <button type="button" className="ubuntu-btn primary" onClick={onAddAudioTracks}>
                    <Plus size={14} />
                    <span>{t('settings.addAudioFiles')}</span>
                  </button>
                </div>

                <div className="pref-card">
                  {audio.tracks.length === 0 ? (
                    <div className="empty-tracks">
                      <Music size={22} />
                      <span>{t('settings.noTracks')}</span>
                    </div>
                  ) : (
                    audio.tracks.map((track) => {
                      const active = track.id === audio.currentTrackId;
                      return (
                        <div key={track.id} className="pref-row track-row">
                          <button
                            type="button"
                            className={`track-select-btn ${active ? 'active' : ''}`}
                            onClick={() =>
                              onUpdateAudio({ currentTrackId: track.id, enabled: true })
                            }
                          >
                            <Music size={15} />
                            <span>{track.name}</span>
                            {active && <span className="active-tag">{t('common.active')}</span>}
                          </button>
                          <button
                            type="button"
                            className="card-mini-btn danger"
                            title={t('settings.removeTrack')}
                            onClick={() => {
                              const nextTracks = audio.tracks.filter((t) => t.id !== track.id);
                              onUpdateAudio({
                                tracks: nextTracks,
                                currentTrackId:
                                  audio.currentTrackId === track.id
                                    ? nextTracks[0]?.id ?? null
                                    : audio.currentTrackId,
                              });
                            }}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            )}

            {section === 'emulators' && (
              <>
                <div className="pref-group-label">{t('settings.launching')}</div>
                <div className="pref-card">
                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.launchFullscreen')}</div>
                      <div className="pref-desc">{t('settings.launchFullscreenDesc')}</div>
                    </div>
                    <label className="ubuntu-switch">
                      <input
                        type="checkbox"
                        checked={launchFullscreen}
                        onChange={(e) => onUpdateLaunchFullscreen(e.target.checked)}
                      />
                      <span className="switch-track" />
                    </label>
                  </div>
                </div>

                <div className="pref-group-label">{t('settings.defaultEmulatorGroup')}</div>
                <div className="pref-card">
                  {emulatorSystems.length === 0 && (
                    <div className="pref-row">
                      <div>
                        <div className="pref-title">{t('settings.scanningEmulators')}</div>
                        <div className="pref-desc">{t('settings.scanningEmulatorsDesc')}</div>
                      </div>
                    </div>
                  )}
                  {emulatorSystems.map((system) => (
                    <div key={system.systemId} className="pref-row">
                      <div>
                        <div className="pref-title">{system.systemName}</div>
                        <div className="pref-desc">
                          {system.options.length > 0
                            ? t('settings.installedCount', { count: system.options.length })
                            : t('settings.noEmulatorInstalled')}
                        </div>
                        {(() => {
                          const selected =
                            system.options.find(
                              (o) => o.id === emulatorDefaults[system.systemId]
                            ) ?? system.options[0];
                          if (!selected) return null;
                          return (
                            <>
                              <div className="pref-desc emulator-command">
                                {t('settings.emulatorCommand', {
                                  command: selected.commandPath ?? selected.command,
                                })}
                              </div>
                              {selected.trust === 'user' && (
                                <div className="pref-desc emulator-home-warning">
                                  {t('scan.emulatorFromHome')}
                                </div>
                              )}
                            </>
                          );
                        })()}
                      </div>
                      <select
                        className="ubuntu-select"
                        value={emulatorDefaults[system.systemId] ?? ''}
                        disabled={system.options.length === 0}
                        onChange={(e) =>
                          onUpdateEmulatorDefault(system.systemId, e.target.value)
                        }
                        aria-label={t('settings.defaultEmulatorFor', { name: system.systemName })}
                      >
                        <option value="">{t('settings.automaticRecommended')}</option>
                        {system.options.map((option) => (
                          <option key={option.id} value={option.id}>
                            {option.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>

                <div className="pref-group-label">{t('settings.existingLibrary')}</div>
                <div className="pref-card">
                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.recheckTitle')}</div>
                      <div className="pref-desc">{t('settings.recheckDesc')}</div>
                    </div>
                    <button
                      type="button"
                      className="ubuntu-btn primary"
                      onClick={onRecheckEmulators}
                    >
                      {t('settings.recheckButton')}
                    </button>
                  </div>
                </div>
              </>
            )}

            {section === 'tvremote' && (
              <>
                <div className="pref-group-label">{t('settings.tvRemoteGroup')}</div>
                <div className="pref-card">
                  <div className="pref-row">
                    <div>
                      <div className="pref-title">{t('settings.tvRemoteEnable')}</div>
                      <div className="pref-desc">{t('settings.tvRemoteEnableDesc')}</div>
                    </div>
                    <label className="ubuntu-switch">
                      <input
                        type="checkbox"
                        checked={tvRemoteStatus?.enabled === true}
                        aria-label={t('settings.tvRemoteEnable')}
                        onChange={(e) => onTvRemoteSetEnabled(e.target.checked)}
                      />
                      <span className="switch-track" />
                    </label>
                  </div>
                </div>

                {tvRemoteStatus?.enabled && display.tvMode !== true && (
                  <div className="pref-card">
                    <div className="pref-row">
                      <div className="pref-desc">{t('settings.tvRemoteTvModeNote')}</div>
                    </div>
                  </div>
                )}

                {tvRemoteStatus?.running && !tvRemoteStatus.pairingOpen && (
                  <>
                    <div className="pref-group-label">{t('settings.tvRemotePairGroup')}</div>
                    <div className="pref-card">
                      <div className="pref-row">
                        <div className="pref-desc">{t('settings.tvRemotePairClosed')}</div>
                        <button
                          type="button"
                          className="ubuntu-btn primary"
                          onClick={onOpenRemotePopup}
                        >
                          {t('menu.phoneRemote')}
                        </button>
                      </div>
                    </div>
                  </>
                )}

                {tvRemoteStatus?.running && tvRemoteStatus.pairingOpen && (
                  <>
                    <div className="pref-group-label">{t('settings.tvRemotePairGroup')}</div>
                    <div className="pref-card tvremote-pair-card">
                      <div className="tvremote-pair-row">
                        {tvRemoteStatus.qrDataUrl && (
                          <img
                            className="tvremote-qr"
                            src={tvRemoteStatus.qrDataUrl}
                            alt={t('settings.tvRemoteQrAlt')}
                          />
                        )}
                        <div className="tvremote-pair-info">
                          <div className="pref-title">{t('settings.tvRemotePairTitle')}</div>
                          <div className="pref-desc">
                            {tvRemoteStatus.pairingLocked
                              ? t('tv.connectLocked')
                              : tvRemoteStatus.pairingExpired
                                ? t('tv.connectExpired')
                                : t('settings.tvRemotePairDesc')}
                          </div>
                          <div className="pref-desc tvremote-warning">
                            {t('tv.connectWarning')}
                          </div>
                          <div className="tvremote-code" aria-label={t('settings.tvRemoteCodeLabel')}>
                            {tvRemoteStatus.pairingCode}
                          </div>
                          <div className="pref-desc tvremote-url">{tvRemoteStatus.url}</div>
                          <button
                            type="button"
                            className="ubuntu-btn"
                            onClick={onTvRemoteRefreshPairing}
                          >
                            <RefreshCw size={14} />
                            <span>{t('settings.tvRemoteRefresh')}</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  </>
                )}

                <div className="pref-group-label">{t('settings.tvRemoteDevicesGroup')}</div>
                <div className="pref-card">
                  {(tvRemoteStatus?.devices ?? []).length === 0 ? (
                    <div className="pref-row">
                      <div className="pref-desc">{t('settings.tvRemoteNoDevices')}</div>
                    </div>
                  ) : (
                    (tvRemoteStatus?.devices ?? []).map((device) => (
                      <div className="pref-row" key={device.id}>
                        <div>
                          <div className="pref-title">{device.name}</div>
                          <div className="pref-desc">
                            {t('settings.tvRemotePairedOn', {
                              date: new Date(device.createdAt).toLocaleDateString(),
                            })}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="ubuntu-btn danger"
                          onClick={() => onTvRemoteRevoke(device.id)}
                        >
                          {t('settings.tvRemoteRevoke')}
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </>
            )}

            {section === 'about' && (
              <div className="pref-card about-card">
                <div className="about-wordmark">
                  <img
                    className="about-palm"
                    src={ICON_VARIANT_ART[display.iconVariant ?? DEFAULT_ICON_VARIANT].thumb}
                    alt=""
                    aria-hidden="true"
                  />
                  <span className="about-name">nassau</span>
                </div>
                <p className="about-sub">{t('settings.aboutVersion', { version: '0.4.1' })}</p>
                <p className="about-desc">{t('settings.aboutDesc')}</p>
                <button
                  type="button"
                  className="ubuntu-btn"
                  onClick={() =>
                    void window.nassau?.openExternal(
                      'https://github.com/FroeSoftware/nassau/releases'
                    )
                  }
                >
                  {t('settings.checkUpdates')}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
