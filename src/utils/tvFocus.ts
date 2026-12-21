/**
 * TV-mode D-pad focus navigation.
 *
 * Extends the TV Remote prototype's geometric focus manager: focusable
 * elements carry `data-tv-focusable`, movement picks the best-scoring
 * neighbor geometrically (primary-axis distance + weighted
 * perpendicular offset), and the focused element gets a bold ring.
 * The geometry core is pure (rects in, index out) so tests can prove
 * every element on a screen is reachable by D-pad alone.
 */

export type TvDirection = 'up' | 'down' | 'left' | 'right';

export interface FocusRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Pick the next focus index from `current` in direction `dir`.
 * Returns -1 when nothing lies that way. Same scoring as the remote
 * prototype: primary distance + 2.5× perpendicular offset, with a
 * 4px dead zone so overlapping neighbors don't trap focus.
 */
export function nextFocusIndex(
  rects: FocusRect[],
  current: number,
  dir: TvDirection
): number {
  const from = rects[current];
  if (!from) return -1;
  const cx = from.left + from.width / 2;
  const cy = from.top + from.height / 2;
  let best = -1;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let i = 0; i < rects.length; i += 1) {
    if (i === current) continue;
    const r = rects[i];
    const dx = r.left + r.width / 2 - cx;
    const dy = r.top + r.height / 2 - cy;
    const primary = dir === 'left' ? -dx : dir === 'right' ? dx : dir === 'up' ? -dy : dy;
    if (primary <= 4) continue;
    const perpendicular = dir === 'left' || dir === 'right' ? Math.abs(dy) : Math.abs(dx);
    const score = primary + perpendicular * 2.5;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

/**
 * Breadth-first D-pad reachability: every index reachable from
 * `start` by repeated D-pad moves. Tests assert this covers the
 * whole screen layout.
 */
export function reachableFocusIndexes(rects: FocusRect[], start: number): Set<number> {
  const seen = new Set<number>([start]);
  const queue = [start];
  const dirs: TvDirection[] = ['up', 'down', 'left', 'right'];
  while (queue.length > 0) {
    const current = queue.shift() as number;
    for (const dir of dirs) {
      const next = nextFocusIndex(rects, current, dir);
      if (next >= 0 && !seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen;
}

/* --- DOM side --- */

export const TV_FOCUS_SELECTOR = '[data-tv-focusable]:not([disabled])';

export function tvFocusables(root: ParentNode = document): HTMLElement[] {
  const all = Array.from(root.querySelectorAll<HTMLElement>(TV_FOCUS_SELECTOR));
  return all.filter((el) => {
    const rect = el.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return false;
    const style = window.getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none';
  });
}

export function setTvFocus(el: HTMLElement | null): void {
  document
    .querySelectorAll('.tv-focus')
    .forEach((node) => node.classList.remove('tv-focus'));
  if (!el) return;
  el.classList.add('tv-focus');
  if (!el.hasAttribute('tabindex') && !/^(BUTTON|INPUT|SELECT|TEXTAREA|A)$/.test(el.tagName)) {
    el.setAttribute('tabindex', '-1');
  }
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

export function currentTvFocus(list: HTMLElement[]): HTMLElement | null {
  const marked = document.querySelector<HTMLElement>('.tv-focus');
  if (marked && list.includes(marked)) return marked;
  const active = document.activeElement as HTMLElement | null;
  if (active && list.includes(active)) return active;
  return null;
}

/** Move focus one D-pad step. Returns true when focus moved. */
export function moveTvFocus(dir: TvDirection): boolean {
  const list = tvFocusables();
  if (list.length === 0) return false;
  const current = currentTvFocus(list);
  if (!current) {
    const preferred =
      list.find((el) => el.dataset.tvFocusFirst === 'true') ?? list[0];
    setTvFocus(preferred);
    return true;
  }
  const rects = list.map((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  });
  const next = nextFocusIndex(rects, list.indexOf(current), dir);
  if (next < 0) return false;
  setTvFocus(list[next]);
  return true;
}

/**
 * Move focus within a modal scope (connect popup, options sheet):
 * D-pad stays inside the popup until Back/Continue dismisses it.
 */
export function moveTvFocusIn(root: ParentNode, dir: TvDirection): boolean {
  const list = tvFocusables(root);
  if (list.length === 0) return false;
  const current = currentTvFocus(list);
  if (!current) {
    setTvFocus(list.find((el) => el.dataset.tvFocusFirst === 'true') ?? list[0]);
    return true;
  }
  const rects = list.map((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  });
  const next = nextFocusIndex(rects, list.indexOf(current), dir);
  if (next < 0) return false;
  setTvFocus(list[next]);
  return true;
}

/** Focus the first element marked data-tv-focus-first (or the first). */
export function focusTvFirst(): void {
  const list = tvFocusables();
  if (list.length === 0) return;
  const preferred = list.find((el) => el.dataset.tvFocusFirst === 'true') ?? list[0];
  setTvFocus(preferred);
}

/* --- Back-stack unwinding ---
 * One Back press unwinds exactly one layer, in this order:
 * options sheet → search/settings overlay screens → web view →
 * subsection level → section → home. At home, Back is a no-op. */

export type TvScreen =
  | { kind: 'home' }
  | { kind: 'section'; tabId: string; subsectionId: string | null }
  | { kind: 'search' }
  | { kind: 'settings' }
  /** Theme editor; Back discards the draft and returns to settings. */
  | { kind: 'theme-editor' }
  | { kind: 'web'; tabId: string; bookmarkId: string }
  /** Round-3 detail page; `returnTo` is the browse screen Back restores. */
  | {
      kind: 'detail';
      itemId?: string;
      bookmarkId?: string;
      returnTo: Exclude<TvScreen, { kind: 'detail' }>;
      returnFocusId?: string;
    };

export interface TvNavState {
  screen: TvScreen;
  optionsOpen: boolean;
  connectOpen: boolean;
}

export type TvBackAction =
  | 'close-connect'
  | 'close-options'
  | 'close-web'
  | 'close-detail'
  | 'close-theme-editor'
  | 'up-subsection'
  | 'go-home'
  | 'stay';

/** Decide what one Back press does. Pure; unit-tested. */
export function tvBackAction(
  nav: TvNavState,
  parentSubsectionId: string | null
): TvBackAction {
  if (nav.connectOpen) return 'close-connect';
  if (nav.optionsOpen) return 'close-options';
  switch (nav.screen.kind) {
    case 'detail':
      return 'close-detail';
    case 'theme-editor':
      return 'close-theme-editor';
    case 'web':
      return 'close-web';
    case 'search':
    case 'settings':
      return 'go-home';
    case 'section':
      return nav.screen.subsectionId !== null && parentSubsectionId !== undefined
        ? 'up-subsection'
        : 'go-home';
    case 'home':
    default:
      return 'stay';
  }
}
