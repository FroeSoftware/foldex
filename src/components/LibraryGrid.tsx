import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ChevronRight,
  Edit3,
  Folder,
  FolderMinus,
  FolderPlus,
  GripVertical,
  Play,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  CardSize,
  LibraryEntry,
  SortMode,
  SubsectionItem,
  TabItem,
} from '../types';
import { toMediaUrl } from '../utils/mediaUrl';
import { useT } from '../i18n';

interface LibraryGridProps {
  activeTab: TabItem;
  activeSubsection: SubsectionItem | null;
  subsectionTrail: SubsectionItem[];
  subsections: SubsectionItem[];
  allSubsections: SubsectionItem[];
  allTabItems: LibraryEntry[];
  visibleItems: LibraryEntry[];
  sortMode: SortMode;
  cardSize: CardSize;
  showBadges: boolean;
  searchQuery: string;
  onOpenSubsection: (sub: SubsectionItem) => void;
  onNavigateSubsection: (sub: SubsectionItem | null) => void;
  onAddSubsection: () => void;
  onRequestDeleteSubsection: (sub: SubsectionItem) => void;
  onEditSubsection: (sub: SubsectionItem) => void;
  onAddItem: () => void;
  onEditItem: (item: LibraryEntry) => void;
  onDeleteItem: (item: LibraryEntry) => void;
  onLaunchItem: (item: LibraryEntry) => void;
  onReorderSubsections: (dragId: string, targetId: string) => void;
  onReorderItems: (dragId: string, targetId: string) => void;
  onMoveItemToSubsection: (itemId: string, subsectionId: string | null) => void;
}

const SOURCE_LABEL_KEYS: Record<string, string> = {
  steam: 'source.steam',
  emulator: 'source.emulator',
  exe: 'source.exe',
  native: 'source.native',
  movie: 'source.movie',
  show: 'source.show',
  music: 'source.music',
  channel: 'source.channel',
  custom: 'source.custom',
};

export const LibraryGrid: React.FC<LibraryGridProps> = ({
  activeTab,
  activeSubsection,
  subsectionTrail,
  subsections,
  allSubsections,
  allTabItems,
  visibleItems,
  sortMode,
  cardSize,
  showBadges,
  searchQuery,
  onOpenSubsection,
  onNavigateSubsection,
  onAddSubsection,
  onRequestDeleteSubsection,
  onEditSubsection,
  onAddItem,
  onEditItem,
  onDeleteItem,
  onLaunchItem,
  onReorderSubsections,
  onReorderItems,
  onMoveItemToSubsection,
}) => {
  const t = useT();
  const sourceLabel = (sourceType: string) =>
    SOURCE_LABEL_KEYS[sourceType] ? t(SOURCE_LABEL_KEYS[sourceType]) : sourceType;
  const [removeSubMode, setRemoveSubMode] = useState(false);
  const [draggedSubId, setDraggedSubId] = useState<string | null>(null);
  const [draggedItemId, setDraggedItemId] = useState<string | null>(null);
  const [dropTargetSubId, setDropTargetSubId] = useState<string | null>(null);

  const itemsBySubId = useMemo(() => {
    const map = new Map<string, LibraryEntry[]>();
    for (const item of allTabItems) {
      if (!item.subsectionId) continue;
      const list = map.get(item.subsectionId) ?? [];
      list.push(item);
      map.set(item.subsectionId, list);
    }
    return map;
  }, [allTabItems]);

  const childrenByParentId = useMemo(() => {
    const map = new Map<string, SubsectionItem[]>();
    for (const sub of allSubsections) {
      const key = sub.parentId ?? '';
      const list = map.get(key) ?? [];
      list.push(sub);
      map.set(key, list);
    }
    return map;
  }, [allSubsections]);

  const descendantItems = (rootId: string): LibraryEntry[] => {
    const collected: LibraryEntry[] = [];
    const visited = new Set<string>();
    const stack = [rootId];
    while (stack.length > 0) {
      const current = stack.pop() as string;
      if (visited.has(current)) continue;
      visited.add(current);
      collected.push(...(itemsBySubId.get(current) ?? []));
      for (const child of childrenByParentId.get(current) ?? []) {
        stack.push(child.id);
      }
    }
    return collected;
  };

  const parentSubsection =
    subsectionTrail.length > 1 ? subsectionTrail[subsectionTrail.length - 2] : null;

  const isEmpty = subsections.length === 0 && visibleItems.length === 0;

  return (
    <main className="viewer-area">
      {/* Viewer Toolbar / Breadcrumb */}
      <div className="viewer-toolbar">
        <div className="breadcrumbs">
          {activeSubsection && (
            <button
              type="button"
              className="back-btn"
              onClick={() => onNavigateSubsection(parentSubsection)}
              title={t('grid.backTo', { name: parentSubsection?.name ?? activeTab.name })}
            >
              <ArrowLeft size={16} />
            </button>
          )}
          <button
            type="button"
            className={`crumb-btn ${!activeSubsection ? 'current' : ''}`}
            onClick={() => onNavigateSubsection(null)}
          >
            {activeTab.name}
          </button>
          {subsectionTrail.map((sub, idx) => {
            const isCurrent = idx === subsectionTrail.length - 1;
            return (
              <React.Fragment key={sub.id}>
                <ChevronRight size={15} className="crumb-sep" />
                {isCurrent ? (
                  <span className="crumb-btn current">{sub.name}</span>
                ) : (
                  <button
                    type="button"
                    className="crumb-btn"
                    onClick={() => onNavigateSubsection(sub)}
                  >
                    {sub.name}
                  </button>
                )}
              </React.Fragment>
            );
          })}
          {searchQuery.trim() && (
            <span className="search-chip">{t('grid.filtered', { query: searchQuery.trim() })}</span>
          )}
        </div>

        <div className="viewer-actions">
          <button
            type="button"
            className="toolbar-btn"
            onClick={onAddSubsection}
            title={
              activeSubsection
                ? t('grid.addSubInside', { name: activeSubsection.name })
                : t('grid.addSubFolder')
            }
          >
            <FolderPlus size={15} />
            <span>{t('grid.newSubsection')}</span>
          </button>
          <button
            type="button"
            className={`toolbar-btn ${removeSubMode ? 'danger-active' : ''}`}
            onClick={() => setRemoveSubMode((v) => !v)}
            disabled={subsections.length === 0}
            title={t('grid.removeSubsectionTitle')}
          >
            <FolderMinus size={15} />
            <span>{removeSubMode ? t('common.cancel') : t('grid.removeEllipsis')}</span>
          </button>
          <button type="button" className="toolbar-btn primary" onClick={onAddItem}>
            <Plus size={15} />
            <span>{t('grid.addItem')}</span>
          </button>
        </div>
      </div>

      {removeSubMode && (
        <div className="remove-banner viewer-banner">
{t('grid.removeBanner')}
        </div>
      )}

      {sortMode === 'custom' && !searchQuery.trim() && (
        <div className="sort-hint">
{t('grid.sortHint')}
        </div>
      )}

      {isEmpty ? (
        <div className="empty-state">
          <Folder size={44} className="empty-icon" />
          <h3>
            {searchQuery.trim()
              ? t('grid.noMatches')
              : activeSubsection
                ? t('grid.subEmpty', { name: activeSubsection.name })
                : t('grid.tabEmpty', { name: activeTab.name })}
          </h3>
          <p>
            {searchQuery.trim() ? t('grid.tryClearingSearch') : t('grid.emptyHelp')}
          </p>
          {!searchQuery.trim() && (
            <div className="empty-cta-row">
              <button type="button" className="toolbar-btn" onClick={onAddSubsection}>
                <FolderPlus size={15} />
                <span>{t('grid.newSubsectionPlain')}</span>
              </button>
              <button type="button" className="toolbar-btn primary" onClick={onAddItem}>
                <Plus size={15} />
                <span>{t('grid.addItem')}</span>
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="viewer-scroll">
          {/* Subsections Section */}
          {subsections.length > 0 && (
            <section className="grid-section">
              <div className="section-heading">{t('grid.subsections')}</div>
              <div className={`cover-grid size-${cardSize}`}>
                {subsections.map((sub) => {
                  const inside = descendantItems(sub.id);
                  const childFolderCount = (childrenByParentId.get(sub.id) ?? []).length;
                  const previewCovers = inside
                    .map((i) => i.coverImage)
                    .filter((c): c is string => Boolean(c))
                    .slice(0, 4);

                  return (
                    <div
                      key={sub.id}
                      className={`media-card ${removeSubMode ? 'removable' : ''} ${
                        dropTargetSubId === sub.id ? 'drop-highlight' : ''
                      }`}
                      draggable={!removeSubMode && sortMode === 'custom'}
                      onDragStart={() => {
                        setDraggedSubId(sub.id);
                        setDraggedItemId(null);
                      }}
                      onDragEnd={() => {
                        setDraggedSubId(null);
                        setDropTargetSubId(null);
                      }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        if (draggedItemId || (draggedSubId && draggedSubId !== sub.id)) {
                          setDropTargetSubId(sub.id);
                        }
                      }}
                      onDragLeave={() => {
                        if (dropTargetSubId === sub.id) setDropTargetSubId(null);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        setDropTargetSubId(null);
                        if (draggedItemId) {
                          onMoveItemToSubsection(draggedItemId, sub.id);
                          setDraggedItemId(null);
                        } else if (draggedSubId && draggedSubId !== sub.id) {
                          onReorderSubsections(draggedSubId, sub.id);
                          setDraggedSubId(null);
                        }
                      }}
                      onClick={() => {
                        if (removeSubMode) {
                          onRequestDeleteSubsection(sub);
                          setRemoveSubMode(false);
                        } else {
                          onOpenSubsection(sub);
                        }
                      }}
                    >
                      <div className="folder-tab-lip" />
                      <div className="card-artwork folder-artwork">
                        {sub.coverImage ? (
                          <img src={toMediaUrl(sub.coverImage)} alt={sub.name} />
                        ) : previewCovers.length > 0 ? (
                          <div className="collage-grid">
                            {previewCovers.map((src, idx) => (
                              <img key={idx} src={toMediaUrl(src)} alt="" />
                            ))}
                          </div>
                        ) : (
                          <div className="folder-placeholder">
                            <Folder size={40} />
                          </div>
                        )}

                        <div className="folder-pill">
                          <Folder size={12} />
                          <span>{inside.length}</span>
                        </div>

                        {removeSubMode ? (
                          <div className="card-overlay always-show danger">
                            <Trash2 size={22} />
                            <span>{t('common.remove')}</span>
                          </div>
                        ) : (
                          <div className="card-hover-tools">
                            <button
                              type="button"
                              className="card-mini-btn"
                              title={t('grid.editSubsection')}
                              onClick={(e) => {
                                e.stopPropagation();
                                onEditSubsection(sub);
                              }}
                            >
                              <Edit3 size={14} />
                            </button>
                            <button
                              type="button"
                              className="card-mini-btn danger"
                              title={t('grid.deleteSubsection')}
                              onClick={(e) => {
                                e.stopPropagation();
                                onRequestDeleteSubsection(sub);
                              }}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        )}
                      </div>

                      <div className="card-meta">
                        <div className="card-title">{sub.name}</div>
                        <div className="card-sub">
                          {sub.description ||
                            (childFolderCount > 0
                              ? t('grid.itemFolderCount', {
                                  count: inside.length,
                                  items: t(inside.length === 1 ? 'common.item' : 'common.items'),
                                  folders: childFolderCount,
                                  folderWord: t(childFolderCount === 1 ? 'common.folder' : 'common.folders'),
                                })
                              : t('grid.itemCount', {
                                  count: inside.length,
                                  items: t(inside.length === 1 ? 'common.item' : 'common.items'),
                                }))}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Media / Game Items Section */}
          {visibleItems.length > 0 && (
            <section className="grid-section">
              {subsections.length > 0 && (
                <div className="section-heading">{t('grid.libraryCovers')}</div>
              )}
              <div className={`cover-grid size-${cardSize}`}>
                {visibleItems.map((item) => (
                  <div
                    key={item.id}
                    className="media-card"
                    draggable={sortMode === 'custom'}
                    onDragStart={() => {
                      setDraggedItemId(item.id);
                      setDraggedSubId(null);
                    }}
                    onDragEnd={() => {
                      setDraggedItemId(null);
                      setDropTargetSubId(null);
                    }}
                    onDragOver={(e) => {
                      if (draggedItemId && draggedItemId !== item.id) {
                        e.preventDefault();
                      }
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (draggedItemId && draggedItemId !== item.id) {
                        onReorderItems(draggedItemId, item.id);
                        setDraggedItemId(null);
                      }
                    }}
                    onDoubleClick={() => onLaunchItem(item)}
                  >
                    <div className="card-artwork">
                      {item.coverImage ? (
                        <img src={toMediaUrl(item.coverImage)} alt={item.title} />
                      ) : (
                        <div className="cover-fallback">
                          <span>{item.title.slice(0, 2).toUpperCase()}</span>
                        </div>
                      )}

                      {showBadges && (
                        <span className={`source-badge src-${item.sourceType}`}>
                          {sourceLabel(item.sourceType)}
                        </span>
                      )}

                      {sortMode === 'custom' && (
                        <span className="drag-handle" title={t('grid.dragReorder')}>
                          <GripVertical size={14} />
                        </span>
                      )}

                      <div className="card-hover-tools">
                        <button
                          type="button"
                          className="card-mini-btn play"
                          title={t('grid.launchPlay')}
                          onClick={(e) => {
                            e.stopPropagation();
                            onLaunchItem(item);
                          }}
                        >
                          <Play size={14} />
                        </button>
                        <button
                          type="button"
                          className="card-mini-btn"
                          title={t('grid.editItem')}
                          onClick={(e) => {
                            e.stopPropagation();
                            onEditItem(item);
                          }}
                        >
                          <Edit3 size={14} />
                        </button>
                        <button
                          type="button"
                          className="card-mini-btn danger"
                          title={t('grid.deleteItem')}
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteItem(item);
                          }}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>

                    <div className="card-meta">
                      <div className="card-title">{item.title}</div>
                      <div className="card-sub">
                        {item.subtitle || sourceLabel(item.sourceType) || t('grid.libraryItem')}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </main>
  );
};
