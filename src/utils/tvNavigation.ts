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
