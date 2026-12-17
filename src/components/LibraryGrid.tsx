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

const SOURCE_LABELS: Record<string, string> = {
  steam: 'Steam',
  emulator: 'Emulator',
  exe: '.EXE',
  native: 'Native',
  movie: 'Movie',
  show: 'Show',
  music: 'Audio',
  custom: 'Custom',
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
              title={`Back to ${parentSubsection?.name ?? activeTab.name}`}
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
            <span className="search-chip">Filtered: &ldquo;{searchQuery.trim()}&rdquo;</span>
          )}
        </div>

        <div className="viewer-actions">
          <button
            type="button"
            className="toolbar-btn"
            onClick={onAddSubsection}
            title={
              activeSubsection
                ? `Add a subsection inside ${activeSubsection.name}`
                : 'Add subsection folder'
            }
          >
            <FolderPlus size={15} />
            <span>+ New Subsection</span>
          </button>
          <button
            type="button"
            className={`toolbar-btn ${removeSubMode ? 'danger-active' : ''}`}
            onClick={() => setRemoveSubMode((v) => !v)}
            disabled={subsections.length === 0}
            title="Remove a subsection folder"
          >
            <FolderMinus size={15} />
            <span>{removeSubMode ? 'Cancel' : 'Remove…'}</span>
          </button>
          <button type="button" className="toolbar-btn primary" onClick={onAddItem}>
            <Plus size={15} />
            <span>Add Item</span>
          </button>
        </div>
      </div>

      {removeSubMode && (
        <div className="remove-banner viewer-banner">
          Select any subsection folder below to remove it. Its items and subfolders move up one level — nothing is deleted.
        </div>
      )}

      {sortMode === 'custom' && !searchQuery.trim() && (
        <div className="sort-hint">
          Drag cards to reorder • Drag any item onto a subsection folder to file it inside
        </div>
      )}

      {isEmpty ? (
        <div className="empty-state">
          <Folder size={44} className="empty-icon" />
          <h3>
            {searchQuery.trim()
              ? 'No matching covers or subsections'
              : activeSubsection
                ? `${activeSubsection.name} is empty`
                : `No items in ${activeTab.name} yet`}
          </h3>
          <p>
            {searchQuery.trim()
              ? 'Try clearing the search bar or switching tabs.'
              : 'Use "New Subsection" to create collection folders or "Add Item" to add covers and executables.'}
          </p>
          {!searchQuery.trim() && (
            <div className="empty-cta-row">
              <button type="button" className="toolbar-btn" onClick={onAddSubsection}>
                <FolderPlus size={15} />
                <span>New Subsection</span>
              </button>
              <button type="button" className="toolbar-btn primary" onClick={onAddItem}>
                <Plus size={15} />
                <span>Add Item</span>
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="viewer-scroll">
          {/* Subsections Section */}
          {subsections.length > 0 && (
            <section className="grid-section">
              <div className="section-heading">Subsections</div>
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
                      className={`media-card folder-card ${removeSubMode ? 'removable' : ''} ${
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
                            <span>Remove</span>
                          </div>
                        ) : (
                          <div className="card-hover-tools">
                            <button
                              type="button"
                              className="card-mini-btn"
                              title="Edit subsection cover & name"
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
                              title="Delete subsection"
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
                            `${inside.length} ${inside.length === 1 ? 'item' : 'items'}${
                              childFolderCount > 0
                                ? ` • ${childFolderCount} ${childFolderCount === 1 ? 'folder' : 'folders'}`
                                : ''
                            }`}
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
                <div className="section-heading">Library Covers</div>
              )}
              <div className={`cover-grid size-${cardSize}`}>
                {visibleItems.map((item) => (
                  <div
                    key={item.id}
                    className="media-card item-card"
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
                          {SOURCE_LABELS[item.sourceType] ?? item.sourceType}
                        </span>
                      )}

                      {sortMode === 'custom' && (
                        <span className="drag-handle" title="Drag to reorder">
                          <GripVertical size={14} />
                        </span>
                      )}

                      <div className="card-hover-tools">
                        <button
                          type="button"
                          className="card-mini-btn play"
                          title="Launch / Play"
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
                          title="Edit cover & details"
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
                          title="Delete item"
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
                        {item.subtitle || SOURCE_LABELS[item.sourceType] || 'Library Item'}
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
