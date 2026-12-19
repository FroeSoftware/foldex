import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, FolderSearch, X } from 'lucide-react';
import {
  RecheckProposalInfo,
  ScanEntryInfo,
  ScanFolderResultInfo,
} from '../types';
import { TranslateFn, useT } from '../i18n';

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

function groupEntries(entries: ScanPreviewEntry[], t: TranslateFn): ScanGroup[] {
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
          ? entry.systemName ?? t('scan.unknownSystem')
          : entry.kind === 'exe'
            ? t('scan.groupExe')
            : entry.kind === 'movie'
              ? t('scan.groupMovies')
              : entry.kind === 'music'
                ? t('scan.groupMusic')
                : t('scan.groupSteam');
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
    a.systemId === null && a.label === t('scan.unknownSystem')
      ? 1
      : b.systemId === null && b.label === t('scan.unknownSystem')
        ? -1
        : a.label.localeCompare(b.label)
  );
}

const VIA_LABEL_KEYS: Record<ScanEntryInfo['identifiedVia'], string> = {
  extension: 'via.extension',
  header: 'via.header',
  folder: 'via.folder',
  unknown: 'via.unknown',
};

export const ScanPreviewModal: React.FC<ScanPreviewModalProps> = ({
  open,
  result,
  entries,
  onClose,
  onDefaultsChange,
  onImport,
}) => {
  const t = useT();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [groupEmulator, setGroupEmulator] = useState<Record<string, string>>({});
  const [unknownSystem, setUnknownSystem] = useState<Record<string, string>>({});
  const [mirrorFolders, setMirrorFolders] = useState(true);

  const groups = useMemo(() => groupEntries(entries, t), [entries, t]);

  useEffect(() => {
    if (!open) return;
    const initial = new Set<string>();
    for (const entry of entries) {
      if (entry.duplicate) continue;
      if (entry.kind === 'emulator' && !entry.systemId) continue;
      initial.add(entry.id);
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
      if (checked) next.add(entry.id);
      else next.delete(entry.id);
      return next;
    });
  };

  const toggleGroup = (group: ScanGroup, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const entry of group.entries) {
        if (entry.duplicate) continue;
        if (entry.kind === 'emulator' && !entry.systemId && !unknownSystem[entry.id]) {
          continue;
        }
        if (checked) next.add(entry.id);
        else next.delete(entry.id);
      }
      return next;
    });
  };

  const buildChoices = (): ScanImportChoice[] => {
    const choices: ScanImportChoice[] = [];
    for (const group of groups) {
      for (const entry of group.entries) {
        if (!selected.has(entry.id) || entry.duplicate) continue;
        if (entry.kind !== 'emulator') {
          choices.push({ entry, systemId: null, emulatorId: null, emulatorCommand: '' });
          continue;
        }
        const systemId = entry.systemId ?? unknownSystem[entry.id] ?? null;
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
        aria-label={t('scan.resultsLabel')}
      >
        <div className="dialog-header">
          <div className="dialog-title-row">
            <FolderSearch size={18} />
            <h3>{t('scan.title')}</h3>
          </div>
          <button type="button" className="close-x-btn" onClick={onClose} aria-label={t('common.close')}>
            <X size={16} />
          </button>
        </div>

        <p className="dialog-body-text scan-root-path">
          {t('scan.summary', {
            path: result.rootPath,
            count: entries.length,
            skipped:
              result.skippedCount > 0
                ? t('scan.summarySkipped', { count: result.skippedCount })
                : '',
          })}
        </p>
        {result.pkgSkippedCount > 0 && (
          <p className="dialog-body-text scan-pkg-note">
            {t('scan.pkgNote', { count: result.pkgSkippedCount })}
          </p>
        )}
        {result.zipSkippedCount > 0 && (
          <p className="dialog-body-text scan-pkg-note">
            {t('scan.zipNote', { count: result.zipSkippedCount })}
          </p>
        )}

        <div className="scan-groups">
          {groups.map((group) => {
            const groupOptions =
              group.systemId !== null
                ? result.systems.find((s) => s.systemId === group.systemId)?.options ?? []
                : [];
            const allChecked = group.entries.every(
              (e) => e.duplicate || selected.has(e.id)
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
                      aria-label={t('scan.emulatorFor', { label: group.label })}
                    >
                      {groupOptions.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.name}
                        </option>
                      ))}
                    </select>
                  )}
                  {groupOptions.length > 0 &&
                    (() => {
                      const selectedOption =
                        groupOptions.find(
                          (o) => o.id === (groupEmulator[group.key] ?? groupOptions[0].id)
                        ) ?? groupOptions[0];
                      return (
                        <span className="scan-emu-command">
                          <span className="scan-emu-command-path">
                            {selectedOption.commandPath ?? selectedOption.command}
                          </span>
                          {selectedOption.trust === 'user' && (
                            <span className="scan-emu-home-warning">
                              {t('scan.emulatorFromHome')}
                            </span>
                          )}
                        </span>
                      );
                    })()}
                  {group.systemId !== null && groupOptions.length === 0 && (
                    <span className="scan-no-emu">{t('scan.noEmulatorInstalled')}</span>
                  )}
                </div>

                {group.entries.map((entry) => {
                  const needsSystem =
                    entry.kind === 'emulator' && !entry.systemId && !unknownSystem[entry.id];
                  const displayName = entry.zipEntryName
                    ? entry.zipEntryName.split('/').pop()
                    : entry.path.split('/').pop();
                  return (
                    <div
                      key={entry.id}
                      className={`scan-entry-row ${entry.duplicate ? 'is-duplicate' : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={selected.has(entry.id)}
                        disabled={entry.duplicate || needsSystem}
                        onChange={(e) => toggleEntry(entry, e.target.checked)}
                        aria-label={t('scan.importLabel', { title: entry.title })}
                      />
                      <div className="scan-entry-text">
                        <span className="scan-entry-title">{entry.title}</span>
                        <span className="scan-entry-meta">
                          {entry.relativeDir ? `${entry.relativeDir}/` : ''}
                          {displayName} • {t(VIA_LABEL_KEYS[entry.identifiedVia])}
                          {entry.duplicate ? ` • ${t('scan.alreadyInLibrary')}` : ''}
                        </span>
                      </div>
                      {entry.kind === 'emulator' && !entry.systemId && (
                        <select
                          className="ubuntu-select scan-emu-select"
                          value={unknownSystem[entry.id] ?? ''}
                          onChange={(e) => {
                            const systemId = e.target.value;
                            setUnknownSystem((prev) => ({ ...prev, [entry.id]: systemId }));
                            if (systemId && !entry.duplicate) {
                              setSelected((prev) => new Set(prev).add(entry.id));
                            }
                          }}
                          aria-label={t('scan.systemFor', { title: entry.title })}
                        >
                          <option value="">{t('scan.chooseSystem')}</option>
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
            <p className="dialog-body-text">{t('scan.noneFound')}</p>
          )}
        </div>

        <label className="scan-mirror-row">
          <input
            type="checkbox"
            checked={mirrorFolders}
            onChange={(e) => setMirrorFolders(e.target.checked)}
          />
          <span>{t('scan.mirrorFolders')}</span>
        </label>

        <div className="dialog-footer">
          <button type="button" className="ubuntu-btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="ubuntu-btn primary"
            disabled={selectedCount === 0}
            onClick={() => onImport(buildChoices(), mirrorFolders)}
          >
            {t('scan.importButton', { count: selectedCount })}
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
  const t = useT();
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
        aria-label={t('recheck.title')}
      >
        <div className="dialog-header">
          <div className="dialog-title-row">
            <AlertTriangle size={18} className="warn-icon" />
            <h3>{t('recheck.title')}</h3>
          </div>
          <button type="button" className="close-x-btn" onClick={onClose} aria-label={t('common.close')}>
            <X size={16} />
          </button>
        </div>

        {proposals.length === 0 ? (
          <p className="dialog-body-text">{t('recheck.none')}</p>
        ) : (
          <>
            <p className="dialog-body-text">{t('recheck.intro')}</p>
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
                    aria-label={t('recheck.updateLabel', { title: itemTitles[proposal.itemId] ?? proposal.itemId })}
                  />
                  <div className="scan-entry-text">
                    <span className="scan-entry-title">
                      {itemTitles[proposal.itemId] ?? proposal.itemId}
                    </span>
                    <span className="scan-entry-meta">
                      {proposal.systemName} ({t(VIA_LABEL_KEYS[proposal.identifiedVia])}):{' '}
                      {proposal.currentCommand || t('recheck.noEmulator')} → {proposal.proposedCommand}
                      {proposal.templateOnly ? t('recheck.flagsUpdated') : ''}
                    </span>
                    {proposal.proposedCommandPath && (
                      <span className="scan-entry-meta scan-emu-command-path">
                        {proposal.proposedCommandPath}
                      </span>
                    )}
                    {proposal.proposedTrust === 'user' && (
                      <span className="scan-entry-meta scan-emu-home-warning">
                        {t('scan.emulatorFromHome')}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        <div className="dialog-footer">
          <button type="button" className="ubuntu-btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="ubuntu-btn primary"
            disabled={selected.size === 0}
            onClick={() => onApply(proposals.filter((p) => selected.has(p.itemId)))}
          >
            {t('recheck.applyButton', { count: selected.size })}
          </button>
        </div>
      </div>
    </div>
  );
};
