/**
 * TV-mode navigation decisions, kept pure so tests can pin them.
 *
 * The native web view lives outside React: switching TV screens
 * must unload it explicitly or it keeps painting over whatever
 * screen replaces it. `shouldCloseWeb` is the single decision
 * point every TvShell navigation path goes through.
 */

import { LibraryEntry, SubsectionItem, WebBookmark } from '../types';
import { TvScreen } from './tvFocus';

/**
 * True when moving from `current` to `next` must unload the open
 * web view first. Staying on the exact web screen that is already
 * open (same bookmark) keeps the page; every other destination —
 * another section, search, settings, home, or a different
 * bookmark — closes it.
 */
export function shouldCloseWeb(
  current: TvScreen,
  next: TvScreen,
  hasActiveWeb: boolean
): boolean {
  if (!hasActiveWeb) return false;
  if (next.kind !== 'web') return true;
  return current.kind !== 'web' || current.bookmarkId !== next.bookmarkId;
}

/* --- Options target resolution ---
 * TV cards carry no ••• button of their own; the remote's •••,
 * gamepad Y, and the O / ContextMenu keys open options for the
 * currently focused card. Focus ids encode the card kind:
 * `item-<id>`, `sub-<id>`, `bm-<id>`. Anything else (rail,
 * toolbar, see-all, add card, keys) has no options. */

export type TvOptionsTarget =
  | { kind: 'item'; item: LibraryEntry }
  | { kind: 'subsection'; sub: SubsectionItem }
  | { kind: 'channel'; item: LibraryEntry }
  | { kind: 'bookmark'; bookmark: WebBookmark };

export interface TvOptionsData {
  items: LibraryEntry[];
  subsections: SubsectionItem[];
  bookmarks: WebBookmark[];
}

/* --- Windowed section grids ---
 * TV section grids render in batches so a multi-thousand-channel
 * catalog does not mount every card (and decode every logo) on
 * section entry, and D-pad geometry stays over ~100 focusables
 * instead of thousands. The batch grows as focus or scroll nears
 * the rendered end; every entry remains reachable. */

export const TV_GRID_BATCH = 48;
export const TV_GRID_GROW_MARGIN = 18;

/**
 * Rendered-card batch per card-size preset: bigger cards show fewer
 * per screen, so a smaller batch still covers ~2 screens while
 * keeping section-entry DOM (and logo decodes) bounded; compact
 * cards pack more per screen and get a larger batch.
 */
export function gridBatchForSize(size: 'compact' | 'standard' | 'large'): number {
  switch (size) {
    case 'compact':
      return 72;
    case 'large':
      return 32;
    default:
      return TV_GRID_BATCH;
  }
}

/** Next rendered-count limit after one growth step. */
export function grownGridLimit(
  current: number,
  total: number,
  batch: number = TV_GRID_BATCH
): number {
  if (current >= total) return current;
  return Math.min(total, current + batch);
}

/** True when focus at `index` is close enough to the rendered end to grow. */
export function shouldGrowGrid(index: number, limit: number): boolean {
  return Number.isFinite(index) && index >= limit - TV_GRID_GROW_MARGIN;
}

/** Resolve the options target for a focused element's tv id. */
export function resolveOptionsTarget(
  focusId: string | null,
  data: TvOptionsData
): TvOptionsTarget | null {
  if (!focusId) return null;
  if (focusId.startsWith('item-')) {
    const item = data.items.find((i) => i.id === focusId.slice('item-'.length));
    if (!item) return null;
    return item.sourceType === 'channel'
      ? { kind: 'channel', item }
      : { kind: 'item', item };
  }
  if (focusId.startsWith('sub-')) {
    const sub = data.subsections.find((s) => s.id === focusId.slice('sub-'.length));
    return sub ? { kind: 'subsection', sub } : null;
  }
  if (focusId.startsWith('bm-')) {
    const bookmark = data.bookmarks.find((b) => b.id === focusId.slice('bm-'.length));
    return bookmark ? { kind: 'bookmark', bookmark } : null;
  }
  return null;
}
