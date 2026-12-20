/**
 * Pure tab-reorder helpers. Tab order is the array order of
 * `state.tabs` (there is no per-tab order field), so reordering is
 * moving an element. Every helper returns a new array and never
 * mutates its input; unknown ids return the input unchanged so a
 * stale drag event cannot corrupt the order.
 */

export type DropPosition = 'before' | 'after';

function moveToIndex<T extends { id: string }>(items: T[], from: number, to: number): T[] {
  if (from === to) return items;
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/** Move `dragId` so it lands immediately before/after `targetId`. */
export function moveTabRelative<T extends { id: string }>(
  tabs: T[],
  dragId: string,
  targetId: string,
  position: DropPosition
): T[] {
  if (dragId === targetId) return tabs;
  const from = tabs.findIndex((t) => t.id === dragId);
  const target = tabs.findIndex((t) => t.id === targetId);
  if (from < 0 || target < 0) return tabs;
  // Index in the array after the dragged tab is removed.
  let to = position === 'before' ? target : target + 1;
  if (from < to) to -= 1;
  return moveToIndex(tabs, from, to);
}

/** Move a tab one step up (-1) or down (+1); clamped at the ends. */
export function moveTabBy<T extends { id: string }>(tabs: T[], id: string, delta: -1 | 1): T[] {
  const from = tabs.findIndex((t) => t.id === id);
  if (from < 0) return tabs;
  const to = Math.max(0, Math.min(tabs.length - 1, from + delta));
  return moveToIndex(tabs, from, to);
}

/**
 * Sanitize a tab id order coming from untrusted data: keep known ids
 * in the given order (first occurrence wins), then append any tabs
 * the order forgot, in their current relative order. Used to prove
 * a crafted order can neither drop nor duplicate a tab.
 */
export function applyTabOrder<T extends { id: string }>(tabs: T[], order: unknown): T[] {
  if (!Array.isArray(order)) return tabs;
  const byId = new Map(tabs.map((t) => [t.id, t]));
  const seen = new Set<string>();
  const next: T[] = [];
  for (const raw of order) {
    if (typeof raw !== 'string' || seen.has(raw)) continue;
    const tab = byId.get(raw);
    if (!tab) continue;
    seen.add(raw);
    next.push(tab);
  }
  for (const tab of tabs) {
    if (!seen.has(tab.id)) next.push(tab);
  }
  return next;
}
