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
  TabItem,
} from '../types';
import { toMediaUrl } from '../utils/mediaUrl';

/* --- Confirmation Dialog --- */
interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open,
  title,
  message,
  confirmLabel = 'Remove',
  onConfirm,
  onCancel,
}) => {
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
            Cancel
          </button>
          <button type="button" className="ubuntu-btn danger" onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};

/* --- Add Tab Dialog --- */
interface TabModalProps {
  open: boolean;
  onClose: () => void;
  onSave: (name: string, icon: TabItem['icon']) => void;
}

export const TabModal: React.FC<TabModalProps> = ({ open, onClose, onSave }) => {
  const [name, setName] = useState('');
  const [icon, setIcon] = useState<TabItem['icon']>('folder');

  useEffect(() => {
    if (open) {
      setName('');
      setIcon('folder');
    }
  }, [open]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="dialog-card small" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="dialog-header">
          <h3>New Sidebar Tab</h3>
          <button type="button" className="close-x-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            onSave(name.trim(), icon);
            onClose();
          }}
        >
          <div className="form-field">
            <label>Tab Name</label>
            <input
              type="text"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Emulators, Comics, Favorites"
            />
          </div>
          <div className="form-field">
            <label>Icon</label>
            <select
              className="ubuntu-select full"
              value={icon}
              onChange={(e) => setIcon(e.target.value as TabItem['icon'])}
            >
              <option value="folder">Folder</option>
              <option value="gamepad">Games / Controller</option>
              <option value="film">Movies / Film</option>
              <option value="tv">Shows / TV</option>
              <option value="music">Music</option>
              <option value="sparkles">Special / Collection</option>
            </select>
          </div>
          <div className="dialog-footer">
            <button type="button" className="ubuntu-btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="ubuntu-btn primary" disabled={!name.trim()}>
              Create Tab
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
          <h3>{editing ? 'Edit Subsection' : 'New Subsection'}</h3>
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
            <label>Subsection Name</label>
            <input
              type="text"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Dark Souls Collection, Harry Potter Movies"
            />
          </div>
          <div className="form-field">
            <label>Description (optional)</label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Short note shown under folder"
            />
          </div>
          <div className="form-field">
            <label>Custom Folder Cover (optional)</label>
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
                  <span>Choose Cover…</span>
                </button>
                {coverImage && (
                  <button type="button" className="ubuntu-btn" onClick={() => setCoverImage('')}>
                    Clear
                  </button>
                )}
              </div>
            </div>
          </div>
          <div className="dialog-footer">
            <button type="button" className="ubuntu-btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="ubuntu-btn primary" disabled={!name.trim()}>
              {editing ? 'Save Changes' : 'Create Subsection'}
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
          <h3>{editing ? 'Edit Item & Cover' : 'Add Item to Library'}</h3>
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
            });
            onClose();
          }}
        >
          <div className="form-grid-2">
            <div className="form-field">
              <label>Title</label>
              <input
                type="text"
                autoFocus
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Dark Souls III"
              />
            </div>
            <div className="form-field">
              <label>Source / Type</label>
              <select
                className="ubuntu-select full"
                value={sourceType}
                onChange={(e) => setSourceType(e.target.value as SourceType)}
              >
                <option value="steam">Steam Game</option>
                <option value="emulator">Emulator ROM</option>
                <option value="exe">Windows .EXE (Wine)</option>
                <option value="native">Linux Native / AppImage</option>
                <option value="movie">Movie</option>
                <option value="show">Show</option>
                <option value="music">Music</option>
                <option value="custom">Custom</option>
              </select>
            </div>
          </div>

          <div className="form-grid-2">
            <div className="form-field">
              <label>Subtitle (optional)</label>
              <input
                type="text"
                value={subtitle}
                onChange={(e) => setSubtitle(e.target.value)}
                placeholder="e.g. PCSX2 • 2005"
              />
            </div>
            <div className="form-field">
              <label>Subsection Folder</label>
              <select
                className="ubuntu-select full"
                value={subsectionId}
                onChange={(e) => setSubsectionId(e.target.value)}
              >
                <option value="">None (Tab Root)</option>
                {orderedSubsectionOptions(subsections).map(({ sub, label }) => (
                  <option key={sub.id} value={sub.id}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="form-field">
            <label>Cover Image (PNG, JPG, WebP, GIF)</label>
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
                  <span>Choose Cover Image…</span>
                </button>
                <button
                  type="button"
                  className="ubuntu-btn"
                  disabled={fetchingCover || !title.trim()}
                  title="Find cover art online for this title"
                  onClick={async () => {
                    setFetchingCover(true);
                    const fetched = await onFetchCover(title.trim(), sourceType);
                    setFetchingCover(false);
                    if (fetched) {
                      setCoverImage(fetched);
                      setStatusMessage('Cover fetched automatically.');
                    } else {
                      setStatusMessage('No cover found online for this title.');
                    }
                  }}
                >
                  <Sparkles size={14} />
                  <span>{fetchingCover ? 'Fetching…' : 'Fetch Cover'}</span>
                </button>
                {coverImage && (
                  <button type="button" className="ubuntu-btn" onClick={() => setCoverImage('')}>
                    Clear
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="form-field">
            <label>File Path, .EXE, ROM, or Steam URI (optional)</label>
            <div className="input-with-btn">
              <input
                type="text"
                value={targetPath}
                onChange={(e) => setTargetPath(e.target.value)}
                placeholder="Click Select… to pick a ROM, .EXE, or Steam game file"
              />
              {targetPath.trim() && !targetPath.startsWith('steam://') && (
                <button
                  type="button"
                  className="ubuntu-btn"
                  title="Auto-detect Steam game or emulator for this path"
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
                Select…
              </button>
              {sourceType === 'exe' && (
                <button
                  type="button"
                  className={`ubuntu-btn ${exeRunner === 'proton' ? 'proton-active' : ''}`}
                  title="Run this .EXE directly with Steam's Proton (without opening Steam)"
                  onClick={() => {
                    const nextOn = exeRunner !== 'proton';
                    if (nextOn) {
                      setExeRunner('proton');
                      if (!protonDir && protons.length > 0) {
                        setProtonDir(protons[0].protonDir);
                      }
                      setStatusMessage(
                        protons.length > 0
                          ? `Configured to run with ${
                              (protons.find((p) => p.protonDir === protonDir) ?? protons[0]).name
                            } (Steam stays closed).`
                          : 'No Steam Proton builds found on this machine.'
                      );
                    } else {
                      setExeRunner('wine');
                      setStatusMessage('Switched back to Wine for .EXE launch.');
                    }
                  }}
                >
                  {exeRunner === 'proton' ? '✓ Use Proton' : 'Use Proton'}
                </button>
              )}
            </div>

            {sourceType === 'exe' && exeRunner === 'proton' && (
              <div className="proton-picker-row">
                <label>Proton Version:</label>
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
                  <span className="proton-none-hint">No Proton installation found in Steam</span>
                )}
              </div>
            )}

            {statusMessage && missingEmulators.length === 0 && (
              <div className={`resolve-banner ${installOnly ? 'warn' : 'ok'}`}>
                {installOnly ? <AlertTriangle size={15} /> : <CheckCircle2 size={15} />}
                <span>{statusMessage}</span>
              </div>
            )}

            {detectedEmulators.length > 1 && (
              <div className="emulator-chip-row">
                <span className="chip-label">Detected emulators:</span>
                {detectedEmulators.map((em) => (
                  <button
                    key={`${em.id}-${em.source}`}
                    type="button"
                    className={`emu-chip ${launchArgs === (em.launchCommand ?? em.command) ? 'active' : ''}`}
                    onClick={() => setLaunchArgs(em.launchCommand ?? em.command)}
                  >
                    {em.name}
                  </button>
                ))}
              </div>
            )}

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
                        <span>Website</span>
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
                {sourceType === 'emulator'
                  ? 'Emulator Command (e.g. flatpak run net.pcsx2.PCSX2 or retroarch -L core.so)'
                  : 'Launch Arguments (optional)'}
              </label>
              <input
                type="text"
                value={launchArgs}
                onChange={(e) => setLaunchArgs(e.target.value)}
                placeholder={sourceType === 'emulator' ? 'emulator command before ROM path' : '-windowed'}
              />
            </div>
          )}

          <div className="dialog-footer">
            <button type="button" className="ubuntu-btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="ubuntu-btn primary" disabled={!title.trim()}>
              {editing ? 'Save Item' : 'Add to Library'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
