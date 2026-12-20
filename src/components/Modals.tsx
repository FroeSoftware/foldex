import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  ImagePlus,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import {
  DetectedEmulatorInfo,
  FileResolutionInfo,
  LibraryEntry,
  MissingEmulatorInfo,
  ProtonVersionInfo,
  SourceType,
  SubsectionItem,
  TAB_ICONS,
  TabIcon,
  TabItem,
  TabKind,
} from '../types';
import { TAB_ICON_COMPONENTS } from './TabIcon';
import { toMediaUrl } from '../utils/mediaUrl';
import { useT } from '../i18n';

/* --- Confirmation Dialog --- */
interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  confirmClassName?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open,
  title,
  message,
  confirmLabel,
  cancelLabel,
  confirmClassName,
  onConfirm,
  onCancel,
}) => {
  const t = useT();
  if (!open) return null;
  return (
    <div className="modal-backdrop" onMouseDown={onCancel}>
      <div className="dialog-card small" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="dialog-header">
          <div className="dialog-title-row">
            <AlertTriangle size={18} className="warn-icon" />
            <h3>{title}</h3>
          </div>
          <button type="button" className="close-x-btn" onClick={onCancel}>
            <X size={16} />
          </button>
        </div>
        <p className="dialog-body-text">{message}</p>
        <div className="dialog-footer">
          <button type="button" className="ubuntu-btn" onClick={onCancel}>
            {cancelLabel ?? t('common.cancel')}
          </button>
          <button
            type="button"
            className={`ubuntu-btn ${confirmClassName ?? 'danger'}`}
            onClick={onConfirm}
          >
            {confirmLabel ?? t('common.remove')}
          </button>
        </div>
      </div>
    </div>
  );
};

/* --- Add / Edit Tab Dialog --- */
interface TabModalProps {
  open: boolean;
  /** When set, the dialog edits this tab's name/icon (kind is fixed). */
  editing?: TabItem | null;
  /** Which field the edit dialog focuses first (Rename vs Change icon). */
  initialFocus?: 'name' | 'icon';
  onClose: () => void;
  onSave: (name: string, icon: TabIcon, kind: TabKind) => void;
  onSaveEdit?: (name: string, icon: TabIcon) => void;
}

/** Locale key per tab icon, for picker labels/tooltips. */
const TAB_ICON_LABEL_KEYS: Record<TabIcon, string> = {
  gamepad: 'tabModal.iconGames',
  film: 'tabModal.iconMovies',
  tv: 'tabModal.iconShows',
  music: 'tabModal.iconMusic',
  folder: 'tabModal.iconFolder',
  sparkles: 'tabModal.iconSpecial',
  antenna: 'tabModal.iconIptv',
  globe: 'tabModal.iconWeb',
  play: 'tabModal.iconPlay',
  clapperboard: 'tabModal.iconClapperboard',
  radio: 'tabModal.iconRadio',
  podcast: 'tabModal.iconPodcast',
  book: 'tabModal.iconBook',
  newspaper: 'tabModal.iconNews',
  trophy: 'tabModal.iconTrophy',
  star: 'tabModal.iconStar',
  heart: 'tabModal.iconHeart',
  headphones: 'tabModal.iconHeadphones',
  disc: 'tabModal.iconDisc',
  camera: 'tabModal.iconCamera',
  mic: 'tabModal.iconMic',
  joystick: 'tabModal.iconJoystick',
  rocket: 'tabModal.iconRocket',
  library: 'tabModal.iconLibrary',
};

export const TabModal: React.FC<TabModalProps> = ({ open, editing, initialFocus = 'name', onClose, onSave, onSaveEdit }) => {
  const t = useT();
  const [name, setName] = useState('');
  const [icon, setIcon] = useState<TabIcon>('folder');
  const [kind, setKind] = useState<TabKind>('library');

  useEffect(() => {
    if (open) {
      setName(editing?.name ?? '');
      setIcon(editing?.icon ?? 'folder');
      setKind(editing?.kind ?? 'library');
    }
  }, [open, editing]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="dialog-card small" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="dialog-header">
          <h3>{editing ? t('tabModal.editTitle') : t('tabModal.title')}</h3>
          <button type="button" className="close-x-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            if (editing) {
              onSaveEdit?.(name.trim(), icon);
            } else {
              onSave(
                name.trim(),
                kind === 'iptv' && icon === 'folder'
                  ? 'antenna'
                  : kind === 'web' && icon === 'folder'
                    ? 'globe'
                    : icon,
                kind
              );
            }
            onClose();
          }}
        >
          <div className="form-field">
            <label>{t('tabModal.name')}</label>
            <input
              type="text"
              autoFocus={initialFocus === 'name'}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('tabModal.namePlaceholder')}
            />
          </div>
          {!editing && (
            <div className="form-field">
              <label>{t('tabModal.type')}</label>
              <select
                className="ubuntu-select full"
                value={kind}
                onChange={(e) => setKind(e.target.value as TabKind)}
              >
                <option value="library">{t('tabModal.typeLibrary')}</option>
                <option value="iptv">{t('tabModal.typeIptv')}</option>
                <option value="web">{t('tabModal.typeWeb')}</option>
              </select>
              {kind === 'iptv' && <p className="form-hint">{t('tabModal.typeIptvHint')}</p>}
              {kind === 'web' && <p className="form-hint">{t('tabModal.typeWebHint')}</p>}
            </div>
          )}
          <div className="form-field">
            <label>{t('tabModal.icon')}</label>
            <div className="tab-icon-grid" role="radiogroup" aria-label={t('tabModal.icon')}>
              {TAB_ICONS.map((candidate) => {
                const Icon = TAB_ICON_COMPONENTS[candidate];
                const selected = icon === candidate;
                return (
                  <button
                    key={candidate}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-tab-icon={candidate}
                    className={`tab-icon-choice ${selected ? 'selected' : ''}`}
                    autoFocus={initialFocus === 'icon' && selected}
                    title={t(TAB_ICON_LABEL_KEYS[candidate])}
                    aria-label={t(TAB_ICON_LABEL_KEYS[candidate])}
                    onClick={() => setIcon(candidate)}
                  >
                    <Icon size={19} />
                  </button>
                );
              })}
            </div>
          </div>
          <div className="dialog-footer">
            <button type="button" className="ubuntu-btn" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="ubuntu-btn primary" disabled={!name.trim()}>
              {editing ? t('common.saveChanges') : t('tabModal.create')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

/* --- Add / Edit Subsection Dialog --- */
interface SubsectionModalProps {
  open: boolean;
  editing: SubsectionItem | null;
  onClose: () => void;
  onPickCover: () => Promise<string | null>;
  onSave: (data: { name: string; description: string; coverImage: string }) => void;
}

export const SubsectionModal: React.FC<SubsectionModalProps> = ({
  open,
  editing,
  onClose,
  onPickCover,
  onSave,
}) => {
  const t = useT();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [coverImage, setCoverImage] = useState('');

  useEffect(() => {
    if (open) {
      setName(editing?.name ?? '');
      setDescription(editing?.description ?? '');
      setCoverImage(editing?.coverImage ?? '');
    }
  }, [open, editing]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="dialog-card" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="dialog-header">
          <h3>{editing ? t('subModal.editTitle') : t('subModal.newTitle')}</h3>
          <button type="button" className="close-x-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            onSave({ name: name.trim(), description: description.trim(), coverImage });
            onClose();
          }}
        >
          <div className="form-field">
            <label>{t('subModal.name')}</label>
            <input
              type="text"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('subModal.namePlaceholder')}
            />
          </div>
          <div className="form-field">
            <label>{t('subModal.description')}</label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t('subModal.descriptionPlaceholder')}
            />
          </div>
          <div className="form-field">
            <label>{t('subModal.cover')}</label>
            <div className="cover-picker-row">
              <div className="cover-thumb-preview">
                {coverImage ? (
                  <img src={toMediaUrl(coverImage)} alt="" />
                ) : (
                  <ImagePlus size={20} />
                )}
              </div>
              <div className="btn-pair">
                <button
                  type="button"
                  className="ubuntu-btn"
                  onClick={async () => {
                    const picked = await onPickCover();
                    if (picked) setCoverImage(picked);
                  }}
                >
                  <Upload size={14} />
                  <span>{t('subModal.chooseCover')}</span>
                </button>
                {coverImage && (
                  <button type="button" className="ubuntu-btn" onClick={() => setCoverImage('')}>
                    {t('common.clear')}
                  </button>
                )}
              </div>
            </div>
          </div>
          <div className="dialog-footer">
            <button type="button" className="ubuntu-btn" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="ubuntu-btn primary" disabled={!name.trim()}>
              {editing ? t('common.saveChanges') : t('subModal.create')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

function orderedSubsectionOptions(
  subsections: SubsectionItem[]
): { sub: SubsectionItem; label: string }[] {
  const byId = new Map(subsections.map((s) => [s.id, s]));
  const pathLabel = (sub: SubsectionItem): string => {
    const names: string[] = [];
    const visited = new Set<string>();
    let cursor: SubsectionItem | undefined = sub;
    while (cursor && !visited.has(cursor.id)) {
      visited.add(cursor.id);
      names.unshift(cursor.name);
      cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
    }
    return names.join(' / ');
  };
  const childrenOf = (parentId: string | null) =>
    subsections
      .filter((s) => (s.parentId ?? null) === parentId)
      .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
  const ordered: { sub: SubsectionItem; label: string }[] = [];
  const walk = (parentId: string | null, visited: Set<string>) => {
    for (const sub of childrenOf(parentId)) {
      if (visited.has(sub.id)) continue;
      visited.add(sub.id);
      ordered.push({ sub, label: pathLabel(sub) });
      walk(sub.id, visited);
    }
  };
  walk(null, new Set<string>());
  // Any subsection unreachable from the roots (bad parent data) still lists flat.
  for (const sub of subsections) {
    if (!ordered.some((o) => o.sub.id === sub.id)) {
      ordered.push({ sub, label: pathLabel(sub) });
    }
  }
  return ordered;
}

/* --- Add / Edit Library Item Dialog --- */
interface ItemModalProps {
  open: boolean;
  editing: LibraryEntry | null;
  subsections: SubsectionItem[];
  defaultSubsectionId: string | null;
  onClose: () => void;
  onPickCover: () => Promise<string | null>;
  onPickTarget: () => Promise<FileResolutionInfo | null>;
  onResolvePath: (filePath: string) => Promise<FileResolutionInfo | null>;
  onListProtons: () => Promise<ProtonVersionInfo[]>;
  onOpenExternal: (url: string) => void;
  onFetchCover: (title: string, sourceType: SourceType) => Promise<string | null>;
  onSave: (data: {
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
  }) => void;
}

export const ItemModal: React.FC<ItemModalProps> = ({
  open,
  editing,
  subsections,
  defaultSubsectionId,
  onClose,
  onPickCover,
  onPickTarget,
  onResolvePath,
  onListProtons,
  onOpenExternal,
  onFetchCover,
  onSave,
}) => {
  const t = useT();
  const [title, setTitle] = useState('');
  const [subtitle, setSubtitle] = useState('');
  const [sourceType, setSourceType] = useState<SourceType>('steam');
  const [subsectionId, setSubsectionId] = useState<string>('');
  const [coverImage, setCoverImage] = useState('');
  const [targetPath, setTargetPath] = useState('');
  const [launchArgs, setLaunchArgs] = useState('');
  const [exeRunner, setExeRunner] = useState<'wine' | 'proton'>('wine');
  const [protonDir, setProtonDir] = useState('');
  const [protons, setProtons] = useState<ProtonVersionInfo[]>([]);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [installOnly, setInstallOnly] = useState(false);
  const [resolutionWarning, setResolutionWarning] = useState(false);
  const [zipEntryName, setZipEntryName] = useState<string | undefined>(undefined);
  const [detectedEmulators, setDetectedEmulators] = useState<DetectedEmulatorInfo[]>([]);
  const [missingEmulators, setMissingEmulators] = useState<MissingEmulatorInfo[]>([]);
  const [fetchingCover, setFetchingCover] = useState(false);

  useEffect(() => {
    if (open) {
      setTitle(editing?.title ?? '');
      setSubtitle(editing?.subtitle ?? '');
      setSourceType(editing?.sourceType ?? 'steam');
      setSubsectionId(editing?.subsectionId ?? defaultSubsectionId ?? '');
      setCoverImage(editing?.coverImage ?? '');
      setTargetPath(editing?.targetPath ?? '');
      setLaunchArgs(editing?.launchArgs ?? '');
      setExeRunner(editing?.exeRunner ?? 'wine');
      setProtonDir(editing?.protonDir ?? '');
      setStatusMessage(null);
      setInstallOnly(false);
      setResolutionWarning(false);
      setZipEntryName(undefined);
      setDetectedEmulators([]);
      setMissingEmulators([]);
      setFetchingCover(false);
      onListProtons().then((list) => {
        setProtons(list ?? []);
        if (!editing?.protonDir && list && list.length > 0) {
          setProtonDir(list[0].protonDir);
        }
      });
    }
  }, [open, editing, defaultSubsectionId]);

  const applyResolution = (res: FileResolutionInfo) => {
    setTargetPath(res.targetPath);
    setSourceType(res.sourceType);
    setLaunchArgs(res.launchArgs ?? '');
    setDetectedEmulators(res.detectedEmulators);
    setMissingEmulators(res.missingEmulators);
    setStatusMessage(res.statusMessage ?? null);
    setInstallOnly(res.installOnly === true);
    setResolutionWarning(res.warning === true);
    setZipEntryName(res.zipRom?.entryName);
    if (!title.trim()) {
      setTitle(res.suggestedTitle);
    }
    if (!subtitle.trim() && res.suggestedSubtitle) {
      setSubtitle(res.suggestedSubtitle);
    }
    if (!coverImage && res.coverImage) {
      setCoverImage(res.coverImage);
    }
  };

  if (!open) return null;

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="dialog-card" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="dialog-header">
          <h3>{editing ? t('itemModal.editTitle') : t('itemModal.addTitle')}</h3>
          <button type="button" className="close-x-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!title.trim()) return;
            const selectedProton = protons.find((p) => p.protonDir === protonDir) ?? protons[0];
            onSave({
              title: title.trim(),
              subtitle: subtitle.trim(),
              sourceType,
              subsectionId: subsectionId || null,
              coverImage,
              targetPath: targetPath.trim(),
              launchArgs: launchArgs.trim(),
              exeRunner: sourceType === 'exe' ? exeRunner : undefined,
              protonDir:
                sourceType === 'exe' && exeRunner === 'proton'
                  ? selectedProton?.protonDir
                  : undefined,
              steamRoot:
                sourceType === 'exe' && exeRunner === 'proton'
                  ? selectedProton?.steamRoot
                  : undefined,
              zipEntryName,
            });
            onClose();
          }}
        >
          <div className="form-grid-2">
            <div className="form-field">
              <label>{t('itemModal.title')}</label>
              <input
                type="text"
                autoFocus
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t('itemModal.titlePlaceholder')}
              />
            </div>
            <div className="form-field">
              <label>{t('itemModal.sourceType')}</label>
              <select
                className="ubuntu-select full"
                value={sourceType}
                onChange={(e) => setSourceType(e.target.value as SourceType)}
              >
                <option value="steam">{t('itemModal.typeSteam')}</option>
                <option value="emulator">{t('itemModal.typeEmulator')}</option>
                <option value="exe">{t('itemModal.typeExe')}</option>
                <option value="native">{t('itemModal.typeNative')}</option>
                <option value="movie">{t('itemModal.typeMovie')}</option>
                <option value="show">{t('itemModal.typeShow')}</option>
                <option value="music">{t('itemModal.typeMusic')}</option>
                <option value="custom">{t('itemModal.typeCustom')}</option>
              </select>
            </div>
          </div>

          <div className="form-grid-2">
            <div className="form-field">
              <label>{t('itemModal.subtitle')}</label>
              <input
                type="text"
                value={subtitle}
                onChange={(e) => setSubtitle(e.target.value)}
                placeholder={t('itemModal.subtitlePlaceholder')}
              />
            </div>
            <div className="form-field">
              <label>{t('itemModal.subsectionFolder')}</label>
              <select
                className="ubuntu-select full"
                value={subsectionId}
                onChange={(e) => setSubsectionId(e.target.value)}
              >
                <option value="">{t('itemModal.noneTabRoot')}</option>
                {orderedSubsectionOptions(subsections).map(({ sub, label }) => (
                  <option key={sub.id} value={sub.id}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="form-field">
            <label>{t('itemModal.coverImage')}</label>
            <div className="cover-picker-row">
              <div className="cover-thumb-preview">
                {coverImage ? (
                  <img src={toMediaUrl(coverImage)} alt="" />
                ) : (
                  <ImagePlus size={20} />
                )}
              </div>
              <div className="btn-pair">
                <button
                  type="button"
                  className="ubuntu-btn"
                  onClick={async () => {
                    const picked = await onPickCover();
                    if (picked) setCoverImage(picked);
                  }}
                >
                  <Upload size={14} />
                  <span>{t('itemModal.chooseCoverImage')}</span>
                </button>
                <button
                  type="button"
                  className="ubuntu-btn"
                  disabled={fetchingCover || !title.trim()}
                  title={t('itemModal.fetchCoverTitle')}
                  onClick={async () => {
                    setFetchingCover(true);
                    const fetched = await onFetchCover(title.trim(), sourceType);
                    setFetchingCover(false);
                    if (fetched) {
                      setCoverImage(fetched);
                      setStatusMessage(t('itemModal.coverFetched'));
                    } else {
                      setStatusMessage(t('itemModal.coverNotFound'));
                    }
                  }}
                >
                  <Sparkles size={14} />
                  <span>{fetchingCover ? t('itemModal.fetching') : t('itemModal.fetchCover')}</span>
                </button>
                {coverImage && (
                  <button type="button" className="ubuntu-btn" onClick={() => setCoverImage('')}>
                    {t('common.clear')}
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="form-field">
            <label>{t('itemModal.filePath')}</label>
            <div className="input-with-btn">
              <input
                type="text"
                value={targetPath}
                onChange={(e) => {
                  setTargetPath(e.target.value);
                  setZipEntryName(undefined);
                }}
                placeholder={t('itemModal.filePathPlaceholder')}
              />
              {targetPath.trim() && !targetPath.startsWith('steam://') && (
                <button
                  type="button"
                  className="ubuntu-btn"
                  title={t('itemModal.detectTitle')}
                  onClick={async () => {
                    const res = await onResolvePath(targetPath.trim());
                    if (res) applyResolution(res);
                  }}
                >
                  <Sparkles size={14} />
                </button>
              )}
              <button
                type="button"
                className="ubuntu-btn primary"
                onClick={async () => {
                  const res = await onPickTarget();
                  if (res) applyResolution(res);
                }}
              >
                {t('common.select')}
              </button>
              {sourceType === 'exe' && (
                <button
                  type="button"
                  className={`ubuntu-btn ${exeRunner === 'proton' ? 'proton-active' : ''}`}
                  title={t('itemModal.protonTitle')}
                  onClick={() => {
                    const nextOn = exeRunner !== 'proton';
                    if (nextOn) {
                      setExeRunner('proton');
                      if (!protonDir && protons.length > 0) {
                        setProtonDir(protons[0].protonDir);
                      }
                      setStatusMessage(
                        protons.length > 0
                          ? t('itemModal.protonConfigured', {
                              name: (protons.find((p) => p.protonDir === protonDir) ?? protons[0]).name,
                            })
                          : t('itemModal.noProtonBuilds')
                      );
                    } else {
                      setExeRunner('wine');
                      setStatusMessage(t('itemModal.switchedWine'));
                    }
                  }}
                >
                  {exeRunner === 'proton' ? t('itemModal.useProtonChecked') : t('itemModal.useProton')}
                </button>
              )}
            </div>

            {sourceType === 'exe' && exeRunner === 'proton' && (
              <div className="proton-picker-row">
                <label>{t('itemModal.protonVersion')}</label>
                {protons.length > 0 ? (
                  <select
                    className="ubuntu-select"
                    value={protonDir || protons[0].protonDir}
                    onChange={(e) => setProtonDir(e.target.value)}
                  >
                    {protons.map((p) => (
                      <option key={p.protonDir} value={p.protonDir}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="proton-none-hint">{t('itemModal.noProtonFound')}</span>
                )}
              </div>
            )}

            {statusMessage && missingEmulators.length === 0 && (
              <div className={`resolve-banner ${installOnly || resolutionWarning ? 'warn' : 'ok'}`}>
                {installOnly || resolutionWarning ? (
                  <AlertTriangle size={15} />
                ) : (
                  <CheckCircle2 size={15} />
                )}
                <span>{statusMessage}</span>
              </div>
            )}

            {detectedEmulators.length > 1 && (
              <div className="emulator-chip-row">
                <span className="chip-label">{t('itemModal.detectedEmulators')}</span>
                {detectedEmulators.map((em) => (
                  <button
                    key={`${em.id}-${em.source}`}
                    type="button"
                    className={`emu-chip ${launchArgs === (em.launchCommand ?? em.command) ? 'active' : ''}`}
                    title={em.commandPath ?? em.command}
                    onClick={() => setLaunchArgs(em.launchCommand ?? em.command)}
                  >
                    {em.name}
                  </button>
                ))}
              </div>
            )}

            {detectedEmulators.length > 0 &&
              (() => {
                const selectedEm =
                  detectedEmulators.find(
                    (em) => launchArgs === (em.launchCommand ?? em.command)
                  ) ?? detectedEmulators[0];
                return (
                  <div className="emu-command-note">
                    <span className="emu-command-path">
                      {selectedEm.commandPath ?? selectedEm.command}
                    </span>
                    {selectedEm.trust === 'user' && (
                      <span className="emu-home-warning">{t('scan.emulatorFromHome')}</span>
                    )}
                  </div>
                );
              })()}

            {missingEmulators.length > 0 && (
              <div className="resolve-banner warn">
                <div className="resolve-warn-title">
                  <AlertTriangle size={15} />
                  <span>{statusMessage}</span>
                </div>
                <div className="missing-emu-list">
                  {missingEmulators.map((em) => (
                    <div key={em.id} className="missing-emu-row">
                      <div>
                        <strong>{em.name}</strong>
                        <span className="missing-emu-desc"> — {em.description}</span>
                      </div>
                      <button
                        type="button"
                        className="ubuntu-btn small-link-btn"
                        onClick={() => onOpenExternal(em.website)}
                      >
                        <span>{t('common.website')}</span>
                        <ExternalLink size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {(sourceType === 'emulator' || sourceType === 'exe' || sourceType === 'native') && (
            <div className="form-field">
              <label>
                {sourceType === 'emulator' ? t('itemModal.emulatorCommand') : t('itemModal.launchArgs')}
              </label>
              <input
                type="text"
                value={launchArgs}
                onChange={(e) => setLaunchArgs(e.target.value)}
                placeholder={sourceType === 'emulator' ? t('itemModal.emulatorCommandPlaceholder') : '-windowed'}
              />
            </div>
          )}

          <div className="dialog-footer">
            <button type="button" className="ubuntu-btn" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="ubuntu-btn primary" disabled={!title.trim()}>
              {editing ? t('itemModal.saveItem') : t('itemModal.addToLibrary')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
