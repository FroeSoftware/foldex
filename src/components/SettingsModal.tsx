import React from 'react';
import {
  Check,
  Info,
  Monitor,
  Music,
  Plus,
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
  DisplaySettings,
  SystemEmulatorOptionsInfo,
  TrimColorOption,
  TrimSettings,
  VisualStyle,
} from '../types';
import { fileBaseName } from '../utils/mediaUrl';

interface SettingsModalProps {
  open: boolean;
  initialSection: 'display' | 'trim' | 'audio' | 'about';
  display: DisplaySettings;
  trim: TrimSettings;
  audio: AudioSettings;
  onClose: () => void;
  onUpdateDisplay: (patch: Partial<DisplaySettings>) => void;
  onUpdateTrim: (patch: Partial<TrimSettings>) => void;
  onUpdateAudio: (patch: Partial<AudioSettings>) => void;
  onAddAudioTracks: () => void;
  onPickBackgroundFile: (kind: 'image' | 'live') => void;
  emulatorSystems: SystemEmulatorOptionsInfo[];
  emulatorDefaults: Record<string, string>;
  onUpdateEmulatorDefault: (systemId: string, emulatorId: string) => void;
  launchFullscreen: boolean;
  onUpdateLaunchFullscreen: (fullscreen: boolean) => void;
  onRecheckEmulators: () => void;
}

const ACCENT_SWATCHES = [
  { name: 'Ubuntu Orange', value: '#e95420' },
  { name: 'Chroma Violet', value: '#8b5cf6' },
  { name: 'Electric Cyan', value: '#06b6d4' },
  { name: 'Emerald', value: '#10b981' },
  { name: 'Rose', value: '#f43f5e' },
  { name: 'Amber Gold', value: '#f59e0b' },
];

const TRIM_COLOR_OPTIONS: { id: TrimColorOption; label: string; color?: string }[] = [
  { id: 'chroma', label: 'Chroma (Animated RGB)' },
  { id: 'ubuntu-orange', label: 'Ubuntu Orange', color: '#e95420' },
  { id: 'chroma-violet', label: 'Chroma Violet', color: '#8b5cf6' },
  { id: 'electric-cyan', label: 'Electric Cyan', color: '#06b6d4' },
  { id: 'emerald', label: 'Emerald', color: '#10b981' },
  { id: 'rose', label: 'Rose', color: '#f43f5e' },
  { id: 'amber-gold', label: 'Amber Gold', color: '#f59e0b' },
  { id: 'custom', label: 'Custom Color…' },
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
  onPickBackgroundFile,
  emulatorSystems,
  emulatorDefaults,
  onUpdateEmulatorDefault,
  launchFullscreen,
  onUpdateLaunchFullscreen,
  onRecheckEmulators,
}) => {
  const [section, setSection] = React.useState<
    'display' | 'trim' | 'audio' | 'emulators' | 'about'
  >(initialSection);

  React.useEffect(() => {
    if (open) setSection(initialSection);
  }, [open, initialSection]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="ubuntu-settings-window"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Foldex Settings"
      >
        {/* Ubuntu Settings Left Category Sidebar */}
        <aside className="settings-sidebar">
          <div className="settings-sidebar-header">Settings</div>
          <nav className="settings-nav">
            <button
              type="button"
              className={`settings-nav-item ${section === 'display' ? 'active' : ''}`}
              onClick={() => setSection('display')}
            >
              <Monitor size={17} />
              <span>Display</span>
            </button>
            <button
              type="button"
              className={`settings-nav-item ${section === 'trim' ? 'active' : ''}`}
              onClick={() => setSection('trim')}
            >
              <Sparkles size={17} />
              <span>Trim</span>
            </button>
            <button
              type="button"
              className={`settings-nav-item ${section === 'audio' ? 'active' : ''}`}
              onClick={() => setSection('audio')}
            >
              <Volume2 size={17} />
              <span>Audio</span>
            </button>
            <button
              type="button"
              className={`settings-nav-item ${section === 'emulators' ? 'active' : ''}`}
              onClick={() => setSection('emulators')}
            >
              <Sparkles size={17} />
              <span>Emulators</span>
            </button>
            <button
              type="button"
              className={`settings-nav-item ${section === 'about' ? 'active' : ''}`}
              onClick={() => setSection('about')}
            >
              <Info size={17} />
              <span>About Foldex</span>
            </button>
          </nav>
        </aside>

        {/* Ubuntu Settings Right Content Pane */}
        <div className="settings-content">
          <div className="settings-topbar">
            <h2>
              {section === 'display'
                ? 'Display & Appearance'
                : section === 'trim'
                  ? 'Window & UI Trim'
                  : section === 'audio'
                    ? 'Audio & Menu Music'
                    : section === 'emulators'
                      ? 'Emulator Defaults'
                      : 'About Foldex'}
            </h2>
            <button type="button" className="close-x-btn" onClick={onClose} aria-label="Close Settings">
              <X size={18} />
            </button>
          </div>

          <div className="settings-scroll">
            {section === 'display' && (
              <>
                <div className="pref-group-label">Style &amp; Theme</div>
                <div className="pref-card">
                  <div className="pref-row">
                    <div>
                      <div className="pref-title">Appearance Mode</div>
                      <div className="pref-desc">Default out-of-the-box Ubuntu Light or Dark base</div>
                    </div>
                    <div className="segmented-control">
                      {(['light', 'dark'] as BaseMode[]).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          className={`seg-option ${display.baseMode === mode ? 'active' : ''}`}
                          onClick={() => onUpdateDisplay({ baseMode: mode })}
                        >
                          {mode === 'light' ? 'Light' : 'Dark'}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="pref-row">
                    <div>
                      <div className="pref-title">Display Preset</div>
                      <div className="pref-desc">
                        Switch between Ubuntu Default and Chroma
                      </div>
                    </div>
                    <select
                      className="ubuntu-select"
                      value={display.visualStyle}
                      onChange={(e) =>
                        onUpdateDisplay({ visualStyle: e.target.value as VisualStyle })
                      }
                    >
                      <option value="ubuntu-default">Ubuntu Default</option>
                      <option value="chroma">Chroma</option>
                    </select>
                  </div>

                  <div className="pref-row">
                    <div>
                      <div className="pref-title">Accent Color</div>
                      <div className="pref-desc">Highlights active tabs, buttons, and focus rings</div>
                    </div>
                    <div className="swatch-row">
                      <button
                        type="button"
                        className={`color-dot chroma-dot ${display.accentColor === 'chroma' ? 'active' : ''}`}
                        title="Chroma (Animated RGB)"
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
                        title="Custom accent color"
                      />
                    </div>
                  </div>
                </div>

                <div className="pref-group-label">Wallpaper &amp; Live Background</div>
                <div className="pref-card">
                  <div className="pref-row">
                    <div>
                      <div className="pref-title">Background Source</div>
                      <div className="pref-desc">
                        Choose a solid color, static image, or live GIF / MP4 video
                      </div>
                    </div>
                    <select
                      className="ubuntu-select"
                      value={display.backgroundType}
                      onChange={(e) =>
                        onUpdateDisplay({ backgroundType: e.target.value as BackgroundType })
                      }
                    >
                      <option value="none">Default Theme Surface</option>
                      <option value="solid">Solid Color</option>
                      <option value="image">Image Wallpaper (PNG / JPG / WebP)</option>
                      <option value="live">Live Background (GIF / MP4 / WebM)</option>
                    </select>
                  </div>

                  {display.backgroundType === 'solid' && (
                    <div className="pref-row">
                      <div>
                        <div className="pref-title">Solid Color</div>
                        <div className="pref-desc">Pick a preset or any custom color</div>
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
                          {display.backgroundType === 'image' ? 'Image File' : 'GIF / Video File'}
                        </div>
                        <div className="pref-desc path-preview">
                          {display.backgroundPath
                            ? fileBaseName(display.backgroundPath)
                            : 'No file selected yet'}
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
                          <span>Browse…</span>
                        </button>
                        {display.backgroundPath && (
                          <button
                            type="button"
                            className="ubuntu-btn"
                            onClick={() => onUpdateDisplay({ backgroundPath: '' })}
                          >
                            Clear
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  <div className="pref-row">
                    <div>
                      <div className="pref-title">Background Blur</div>
                      <div className="pref-desc">{display.backgroundBlur}px frosted backdrop</div>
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
                      <div className="pref-title">Background Dimming</div>
                      <div className="pref-desc">{display.backgroundDim}% overlay contrast</div>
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
                      <div className="pref-title">Panel / Glass Opacity</div>
                      <div className="pref-desc">{display.cardOpacity}% surface density</div>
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

                <div className="pref-group-label">Library Layout</div>
                <div className="pref-card">
                  <div className="pref-row">
                    <div>
                      <div className="pref-title">Cover Card Size</div>
                      <div className="pref-desc">Adjust grid density in the viewer area</div>
                    </div>
                    <select
                      className="ubuntu-select"
                      value={display.cardSize}
                      onChange={(e) => onUpdateDisplay({ cardSize: e.target.value as CardSize })}
                    >
                      <option value="compact">Compact</option>
                      <option value="standard">Standard</option>
                      <option value="large">Large</option>
                    </select>
                  </div>

                  <div className="pref-row">
                    <div>
                      <div className="pref-title">Show Source Badges</div>
                      <div className="pref-desc">Display Steam, Emulator, .EXE, or Media tags on covers</div>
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
                      <div className="pref-title">Auto-Fetch Covers</div>
                      <div className="pref-desc">Automatically find cover art online for games, movies, shows, and music without one</div>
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
                </div>
              </>
            )}

            {section === 'trim' && (
              <>
                <div className="pref-group-label">Trim Style &amp; Elements</div>
                <div className="pref-card">
                  <div className="pref-row">
                    <div>
                      <div className="pref-title">Trim Color</div>
                      <div className="pref-desc">
                        Choose Chroma, an Ubuntu accent color, or your own custom color
                      </div>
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
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      {trim.colorOption === 'custom' && (
                        <input
                          type="color"
                          className="color-picker-input"
                          value={trim.customColor}
                          onChange={(e) => onUpdateTrim({ customColor: e.target.value })}
                          title="Choose custom trim color"
                        />
                      )}
                    </div>
                  </div>

                  {(
                    [
                      {
                        key: 'windowShadow',
                        title: 'Window Shadow',
                        desc: 'Add trim glow and shadow around the main window and cards',
                      },
                      {
                        key: 'sidebarSpacer',
                        title: 'Sidebar Spacer',
                        desc: 'Highlight the divider between Quick Menu and Recently Viewed',
                      },
                      {
                        key: 'buttonTrim',
                        title: 'Button Trim',
                        desc: 'Apply the trim border around buttons and active controls',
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
              </>
            )}

            {section === 'audio' && (
              <>
                <div className="pref-group-label">Menu Music Playback</div>
                <div className="pref-card">
                  <div className="pref-row">
                    <div>
                      <div className="pref-title">Enable Menu Soundtrack</div>
                      <div className="pref-desc">Play ambient music while browsing Foldex</div>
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
                      <div className="pref-title">Music Volume</div>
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
                      <div className="pref-title">Loop Soundtrack</div>
                      <div className="pref-desc">Repeat track or cycle through playlist</div>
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
                      <div className="pref-title">Pause When Launching an Item</div>
                      <div className="pref-desc">
                        Automatically pause menu music when you open a game, movie, or song
                      </div>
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

                <div className="pref-group-label-row">
                  <span className="pref-group-label">Tracks (MP3, WAV, OGG, FLAC)</span>
                  <button type="button" className="ubuntu-btn primary" onClick={onAddAudioTracks}>
                    <Plus size={14} />
                    <span>Add Audio Files…</span>
                  </button>
                </div>

                <div className="pref-card">
                  {audio.tracks.length === 0 ? (
                    <div className="empty-tracks">
                      <Music size={22} />
                      <span>No audio files added yet. Add .mp3 or .wav files to build your soundtrack.</span>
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
                            {active && <span className="active-tag">Active</span>}
                          </button>
                          <button
                            type="button"
                            className="card-mini-btn danger"
                            title="Remove track"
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
                <div className="pref-group-label">Launching</div>
                <div className="pref-card">
                  <div className="pref-row">
                    <div>
                      <div className="pref-title">Launch Emulators Fullscreen</div>
                      <div className="pref-desc">
                        Adds each emulator's fullscreen flag to launch commands for new imports
                        and re-checked items. Existing items update when you run Re-check below —
                        flipping this switch doesn't rewrite them on its own.
                      </div>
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

                <div className="pref-group-label">Default Emulator per System</div>
                <div className="pref-card">
                  {emulatorSystems.length === 0 && (
                    <div className="pref-row">
                      <div>
                        <div className="pref-title">Scanning for installed emulators…</div>
                        <div className="pref-desc">
                          Foldex checks Snap, Flatpak, AppImage, and system installs.
                        </div>
                      </div>
                    </div>
                  )}
                  {emulatorSystems.map((system) => (
                    <div key={system.systemId} className="pref-row">
                      <div>
                        <div className="pref-title">{system.systemName}</div>
                        <div className="pref-desc">
                          {system.options.length > 0
                            ? `${system.options.length} installed`
                            : 'No emulator installed'}
                        </div>
                      </div>
                      <select
                        className="ubuntu-select"
                        value={emulatorDefaults[system.systemId] ?? ''}
                        disabled={system.options.length === 0}
                        onChange={(e) =>
                          onUpdateEmulatorDefault(system.systemId, e.target.value)
                        }
                        aria-label={`Default emulator for ${system.systemName}`}
                      >
                        <option value="">Automatic (recommended)</option>
                        {system.options.map((option) => (
                          <option key={option.id} value={option.id}>
                            {option.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>

                <div className="pref-group-label">Existing Library</div>
                <div className="pref-card">
                  <div className="pref-row">
                    <div>
                      <div className="pref-title">Re-check Emulator Connections</div>
                      <div className="pref-desc">
                        Re-identify every emulator item's system and preview any connection
                        changes before applying. Hand-typed custom commands are never changed.
                      </div>
                    </div>
                    <button
                      type="button"
                      className="ubuntu-btn primary"
                      onClick={onRecheckEmulators}
                    >
                      Re-check…
                    </button>
                  </div>
                </div>
              </>
            )}

            {section === 'about' && (
              <div className="pref-card about-card">
                <div className="about-logo">F</div>
                <h3>Foldex</h3>
                <p className="about-sub">Version 0.1.0 • Built for Ubuntu Linux</p>
                <p className="about-desc">
                  Folder-first personal launcher and media hub with Ubuntu Light/Dark and Chroma
                  themes, live GIF/MP4 backgrounds, and custom MP3/WAV menu soundtracks.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
