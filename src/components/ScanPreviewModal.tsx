import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, FolderSearch, X } from 'lucide-react';
import {
  RecheckProposalInfo,
  ScanEntryInfo,
  ScanFolderResultInfo,
} from '../types';

export interface ScanPreviewEntry extends ScanEntryInfo {
  tabId: string;
  tabName: string;
  duplicate: boolean;
}

export interface ScanImportChoice {
  entry: ScanPreviewEntry;
  systemId: string | null;
  emulatorId: string | null;
  emulatorCommand: string;
}

interface ScanPreviewModalProps {
  open: boolean;
  result: ScanFolderResultInfo | null;
  entries: ScanPreviewEntry[];
  onClose: () => void;
  onDefaultsChange: (systemId: string, emulatorId: string) => void;
  onImport: (choices: ScanImportChoice[], mirrorFolders: boolean) => void;
}

interface ScanGroup {
  key: string;
  label: string;
  tabName: string;
  systemId: string | null;
  entries: ScanPreviewEntry[];
}

function groupEntries(entries: ScanPreviewEntry[]): ScanGroup[] {
  const groups = new Map<string, ScanGroup>();
  for (const entry of entries) {
    const systemKey = entry.kind === 'emulator' ? entry.systemId ?? 'unknown' : entry.kind;
    const key = `${entry.tabId}:${systemKey}`;
    const existing = groups.get(key);
    if (existing) {
      existing.entries.push(entry);
    } else {
      const label =
        entry.kind === 'emulator'
          ? entry.systemName ?? 'Unknown system'
          : entry.kind === 'exe'
            ? 'Windows .EXE'
            : entry.kind === 'movie'
              ? 'Movies'
              : entry.kind === 'music'
                ? 'Music'
                : 'Steam games';
      groups.set(key, {
        key,
        label,
        tabName: entry.tabName,
        systemId: entry.kind === 'emulator' ? entry.systemId : null,
        entries: [entry],
      });
    }
  }
  return Array.from(groups.values()).sort((a, b) =>
    a.systemId === null && a.label === 'Unknown system'
      ? 1
      : b.systemId === null && b.label === 'Unknown system'
        ? -1
        : a.label.localeCompare(b.label)
  );
}

const VIA_LABEL: Record<ScanEntryInfo['identifiedVia'], string> = {
  extension: 'file type',
  header: 'disc header',
  folder: 'folder name',
  unknown: 'not identified',
};

export const ScanPreviewModal: React.FC<ScanPreviewModalProps> = ({
  open,
  result,
  entries,
  onClose,
  onDefaultsChange,
  onImport,
}) => {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [groupEmulator, setGroupEmulator] = useState<Record<string, string>>({});
  const [unknownSystem, setUnknownSystem] = useState<Record<string, string>>({});
  const [mirrorFolders, setMirrorFolders] = useState(true);

  const groups = useMemo(() => groupEntries(entries), [entries]);

  useEffect(() => {
    if (!open) return;
    const initial = new Set<string>();
    for (const entry of entries) {
      if (entry.duplicate) continue;
      if (entry.kind === 'emulator' && !entry.systemId) continue;
      initial.add(entry.path);
    }
    setSelected(initial);
    const initialEmulators: Record<string, string> = {};
    for (const group of groups) {
      const suggested = group.entries.find((e) => e.suggestedEmulatorId)?.suggestedEmulatorId;
      if (suggested) initialEmulators[group.key] = suggested;
    }
    setGroupEmulator(initialEmulators);
    setUnknownSystem({});
    setMirrorFolders(true);
  }, [open, entries, groups]);

  if (!open || !result) return null;

  const toggleEntry = (entry: ScanPreviewEntry, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(entry.path);
      else next.delete(entry.path);
      return next;
    });
  };

  const toggleGroup = (group: ScanGroup, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const entry of group.entries) {
        if (entry.duplicate) continue;
        if (entry.kind === 'emulator' && !entry.systemId && !unknownSystem[entry.path]) {
          continue;
        }
        if (checked) next.add(entry.path);
        else next.delete(entry.path);
      }
      return next;
    });
  };

  const buildChoices = (): ScanImportChoice[] => {
    const choices: ScanImportChoice[] = [];
    for (const group of groups) {
      for (const entry of group.entries) {
        if (!selected.has(entry.path) || entry.duplicate) continue;
        if (entry.kind !== 'emulator') {
          choices.push({ entry, systemId: null, emulatorId: null, emulatorCommand: '' });
          continue;
        }
        const systemId = entry.systemId ?? unknownSystem[entry.path] ?? null;
        if (!systemId) continue;
        const systemOptions =
          result.systems.find((s) => s.systemId === systemId)?.options ??
          entry.emulatorOptions;
        const emulatorId =
          groupEmulator[group.key] && entry.systemId
            ? groupEmulator[group.key]
            : (systemOptions[0]?.id ?? null);
        const option = systemOptions.find((o) => o.id === emulatorId) ?? systemOptions[0];
        // Prefer the entry's own option: its launch command carries the
        // template flags computed for this file's exact system/extension.
        const entryOption =
          entry.systemId === systemId
            ? entry.emulatorOptions.find((o) => o.id === option?.id)
            : undefined;
        choices.push({
          entry,
          systemId,
          emulatorId: option?.id ?? null,
          emulatorCommand:
            entryOption?.launchCommand ?? option?.launchCommand ?? option?.command ?? '',
        });
      }
    }
    return choices;
  };

  const selectedCount = buildChoices().length;

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="dialog-card scan-dialog"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Scan Folder results"
      >
        <div className="dialog-header">
          <div className="dialog-title-row">
            <FolderSearch size={18} />
            <h3>Scan Folder — Preview</h3>
          </div>
          <button type="button" className="close-x-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <p className="dialog-body-text scan-root-path">
          {result.rootPath} — {entries.length} recognized file(s)
          {result.skippedCount > 0 ? `, ${result.skippedCount} unrecognized skipped` : ''}.
          Nothing is imported until you confirm.
        </p>
        {result.pkgSkippedCount > 0 && (
          <p className="dialog-body-text scan-pkg-note">
            {result.pkgSkippedCount} .pkg file(s) skipped — PS3 packages install games in
            RPCS3; they don't boot directly. Install in RPCS3, then scan the installed games
            folder.
          </p>
        )}

        <div className="scan-groups">
          {groups.map((group) => {
            const groupOptions =
              group.systemId !== null
                ? result.systems.find((s) => s.systemId === group.systemId)?.options ?? []
                : [];
            const allChecked = group.entries.every(
              (e) => e.duplicate || selected.has(e.path)
            );
            return (
              <div key={group.key} className="scan-group">
                <div className="scan-group-header">
                  <label className="scan-group-title">
                    <input
                      type="checkbox"
                      checked={allChecked}
                      onChange={(e) => toggleGroup(group, e.target.checked)}
                    />
                    <span>
                      {group.tabName} • {group.label} ({group.entries.length})
                    </span>
                  </label>
                  {group.systemId !== null && groupOptions.length > 0 && (
                    <select
                      className="ubuntu-select scan-emu-select"
                      value={groupEmulator[group.key] ?? groupOptions[0].id}
                      onChange={(e) => {
                        setGroupEmulator((prev) => ({ ...prev, [group.key]: e.target.value }));
                        if (group.systemId) onDefaultsChange(group.systemId, e.target.value);
                      }}
                      aria-label={`Emulator for ${group.label}`}
                    >
                      {groupOptions.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.name}
                        </option>
                      ))}
                    </select>
                  )}
                  {group.systemId !== null && groupOptions.length === 0 && (
                    <span className="scan-no-emu">No emulator installed</span>
                  )}
                </div>

                {group.entries.map((entry) => {
                  const needsSystem =
                    entry.kind === 'emulator' && !entry.systemId && !unknownSystem[entry.path];
                  return (
                    <div
                      key={entry.path}
                      className={`scan-entry-row ${entry.duplicate ? 'is-duplicate' : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={selected.has(entry.path)}
                        disabled={entry.duplicate || needsSystem}
                        onChange={(e) => toggleEntry(entry, e.target.checked)}
                        aria-label={`Import ${entry.title}`}
                      />
                      <div className="scan-entry-text">
                        <span className="scan-entry-title">{entry.title}</span>
                        <span className="scan-entry-meta">
                          {entry.relativeDir ? `${entry.relativeDir}/` : ''}
                          {entry.path.split('/').pop()} • {VIA_LABEL[entry.identifiedVia]}
                          {entry.duplicate ? ' • already in library' : ''}
                        </span>
                      </div>
                      {entry.kind === 'emulator' && !entry.systemId && (
                        <select
                          className="ubuntu-select scan-emu-select"
                          value={unknownSystem[entry.path] ?? ''}
                          onChange={(e) => {
                            const systemId = e.target.value;
                            setUnknownSystem((prev) => ({ ...prev, [entry.path]: systemId }));
                            if (systemId && !entry.duplicate) {
                              setSelected((prev) => new Set(prev).add(entry.path));
                            }
                          }}
                          aria-label={`System for ${entry.title}`}
                        >
                          <option value="">Choose system…</option>
                          {result.systems.map((system) => (
                            <option key={system.systemId} value={system.systemId}>
                              {system.systemName}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
          {groups.length === 0 && (
            <p className="dialog-body-text">No recognized games or media found in this folder.</p>
          )}
        </div>

        <label className="scan-mirror-row">
          <input
            type="checkbox"
            checked={mirrorFolders}
            onChange={(e) => setMirrorFolders(e.target.checked)}
          />
          <span>Mirror folder structure into subsections (ROMs/N64 → ROMs › N64)</span>
        </label>

        <div className="dialog-footer">
          <button type="button" className="ubuntu-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="ubuntu-btn primary"
            disabled={selectedCount === 0}
            onClick={() => onImport(buildChoices(), mirrorFolders)}
          >
            Import {selectedCount} item(s)
          </button>
        </div>
      </div>
    </div>
  );
};

/* --- Re-check emulator connections confirm list --- */

interface RecheckModalProps {
  open: boolean;
  proposals: RecheckProposalInfo[];
  itemTitles: Record<string, string>;
  onClose: () => void;
  onApply: (proposals: RecheckProposalInfo[]) => void;
}

export const RecheckModal: React.FC<RecheckModalProps> = ({
  open,
  proposals,
  itemTitles,
  onClose,
  onApply,
}) => {
  const [selected, setSelected] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (open) setSelected(new Set(proposals.map((p) => p.itemId)));
  }, [open, proposals]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="dialog-card scan-dialog"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Re-check emulator connections"
      >
        <div className="dialog-header">
          <div className="dialog-title-row">
            <AlertTriangle size={18} className="warn-icon" />
            <h3>Re-check Emulator Connections</h3>
          </div>
          <button type="button" className="close-x-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        {proposals.length === 0 ? (
          <p className="dialog-body-text">
            Every emulator connection already matches the identified system and your defaults.
            Nothing to change.
          </p>
        ) : (
          <>
            <p className="dialog-body-text">
              These items would get updated emulator launch commands — a different emulator, or
              updated launch flags (batch mode, fullscreen, system hints) for the same one.
              Items with a hand-typed custom command are never touched.
            </p>
            <div className="scan-groups">
              {proposals.map((proposal) => (
                <div key={proposal.itemId} className="scan-entry-row">
                  <input
                    type="checkbox"
                    checked={selected.has(proposal.itemId)}
                    onChange={(e) =>
                      setSelected((prev) => {
                        const next = new Set(prev);
                        if (e.target.checked) next.add(proposal.itemId);
                        else next.delete(proposal.itemId);
                        return next;
                      })
                    }
                    aria-label={`Update ${itemTitles[proposal.itemId] ?? proposal.itemId}`}
                  />
                  <div className="scan-entry-text">
                    <span className="scan-entry-title">
                      {itemTitles[proposal.itemId] ?? proposal.itemId}
                    </span>
                    <span className="scan-entry-meta">
                      {proposal.systemName} ({VIA_LABEL[proposal.identifiedVia]}):{' '}
                      {proposal.currentCommand || 'no emulator'} → {proposal.proposedCommand}
                      {proposal.templateOnly ? ' (launch flags updated)' : ''}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        <div className="dialog-footer">
          <button type="button" className="ubuntu-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="ubuntu-btn primary"
            disabled={selected.size === 0}
            onClick={() => onApply(proposals.filter((p) => selected.has(p.itemId)))}
          >
            Apply {selected.size} change(s)
          </button>
        </div>
      </div>
    </div>
  );
};
