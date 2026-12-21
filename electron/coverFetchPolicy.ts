import { coverAutoFetchAllowed } from './webCover';

/**
 * Authorization policy for the fetch-cover IPC (audit B7). Cover
 * lookups send a title to Steam/iTunes/Wikipedia, so main — not the
 * renderer — decides what may be looked up:
 *
 * - Automatic fetch (no force): the renderer sends an itemId only.
 *   Title and kind are read from validated state in main, and the
 *   cover consent gate (coverAutoFetchAllowed) must be open. A
 *   compromised renderer cannot turn this into an arbitrary-title
 *   lookup or bypass the consent the user declined.
 * - Manual fetch (force): the user clicked Fetch Cover in the item
 *   editor. The item may be unsaved or its title just edited, so
 *   the title necessarily comes from the renderer; consent is not
 *   required because the click itself is the consent. Residual:
 *   force is renderer-asserted, so a compromised renderer could
 *   still assert it — the binding protects the automatic/consent
 *   path, which is the one that runs without a user gesture. (The
 *   renderer could also flip consent via save-state; state
 *   provenance is tracked separately.)
 *
 * Pure and Electron-free so the policy is unit-testable.
 */

export type CoverKind = 'game' | 'movie' | 'show' | 'music';

export interface CoverFetchRequest {
  title: string;
  kind: CoverKind;
  force: boolean;
}

type Rec = Record<string, unknown>;

function rec(value: unknown): Rec | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Rec)
    : null;
}

function recList(value: unknown): Rec[] {
  return Array.isArray(value)
    ? value.filter((v): v is Rec => rec(v) !== null)
    : [];
}

/** Which cover source a library item uses, from its tab + type. */
export function coverKindFor(
  tabId: unknown,
  tabName: unknown,
  sourceType: unknown
): CoverKind {
  const key = `${typeof tabId === 'string' ? tabId : ''} ${
    typeof tabName === 'string' ? tabName : ''
  }`.toLowerCase();
  if (key.includes('movie')) return 'movie';
  if (key.includes('show')) return 'show';
  if (key.includes('music')) return 'music';
  if (key.includes('game')) return 'game';
  if (sourceType === 'movie' || sourceType === 'show' || sourceType === 'music') {
    return sourceType;
  }
  return 'game';
}

const COVER_KINDS = new Set<string>(['game', 'movie', 'show', 'music']);

function cleanTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const title = value.trim().slice(0, 300);
  return title.length >= 2 ? title : null;
}

/**
 * Resolve a renderer fetch-cover payload against validated state.
 * Returns the authorized lookup, or null to refuse without any
 * network traffic.
 */
export function resolveCoverFetchRequest(
  state: Rec | null,
  payload: unknown
): CoverFetchRequest | null {
  const req = rec(payload);
  if (!req) return null;
  const force = req.force === true;
  const items = recList(state?.items);
  const itemId = typeof req.itemId === 'string' ? req.itemId : null;
  const item = itemId ? items.find((i) => i.id === itemId) : undefined;

  if (!force) {
    // Automatic path: itemId-bound and consent-gated in main.
    if (!coverAutoFetchAllowed(rec(state?.display) ?? undefined)) return null;
    if (!item) return null;
    const title = cleanTitle(item.title);
    if (!title) return null;
    const tab = recList(state?.tabs).find((t) => t.id === item.tabId);
    return {
      title,
      kind: coverKindFor(item.tabId, tab?.name, item.sourceType),
      force: false,
    };
  }

  // Manual path: explicit user click. Title from the editor (the
  // item may be unsaved/renamed); fall back to the stored item.
  const title = cleanTitle(req.title) ?? (item ? cleanTitle(item.title) : null);
  if (!title) return null;
  const kind =
    typeof req.kind === 'string' && COVER_KINDS.has(req.kind)
      ? (req.kind as CoverKind)
      : item
        ? coverKindFor(
            item.tabId,
            recList(state?.tabs).find((t) => t.id === item.tabId)?.name,
            item.sourceType
          )
        : 'game';
  return { title, kind, force: true };
}
