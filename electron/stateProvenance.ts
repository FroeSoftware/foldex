/**
 * State-save provenance diff (audit A1).
 *
 * The renderer saves the whole library state; main must not let a
 * save silently allowlist new local files or LAN origins. Fields
 * that grant access — local paths that become servable/launchable,
 * private-host URLs that become reachable — are diffed against the
 * previous validated state. A new/changed value is accepted without
 * asking only when main already vouched for it (dialog pick, scan,
 * resolver, fetch) or it was already in the previous state. Anything
 * else is reported here so main can ask the user natively, and
 * reverted when the user declines.
 */

export type StateRecord = Record<string, unknown>;

export interface ProvenanceChange {
  /** Stable id for decline-memory: field + value. */
  id: string;
  kind: 'path' | 'private-url';
  /** Human field label for the confirm dialog. */
  label: string;
  value: string;
  /** Undo this change in the next state (restore prev / delete). */
  revert: () => void;
  /** Path values to register as provenanced when approved. */
  registerPaths: string[];
}

export interface ProvenanceHooks {
  /** True when main already vouched for this local path. */
  isPathProvenanced: (filePath: string) => boolean;
  /** True when this exact stream URL came from a main fetch. */
  isStreamProvenanced: (url: string) => boolean;
  /** True for http(s) URLs whose host is private/LAN/loopback. */
  isPrivateUrl: (url: string) => boolean;
}

function asRecord(value: unknown): StateRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as StateRecord)
    : null;
}

function asArray(value: unknown): StateRecord[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is StateRecord => asRecord(v) !== null);
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function byId(records: StateRecord[]): Map<string, StateRecord> {
  const map = new Map<string, StateRecord>();
  for (const rec of records) {
    if (typeof rec.id === 'string') map.set(rec.id, rec);
  }
  return map;
}

const ITEM_PATH_FIELDS: { field: string; label: string }[] = [
  { field: 'targetPath', label: 'Item file' },
  { field: 'coverImage', label: 'Cover image' },
  { field: 'manualPath', label: 'Manual' },
  { field: 'controlsImagePath', label: 'Controls image' },
];

function isLocalPathValue(value: string): boolean {
  return value.startsWith('/') && !value.startsWith('//');
}

/**
 * Find access-granting changes in `next` that neither the previous
 * state nor main-side provenance vouches for.
 */
export function findUnprovenancedChanges(
  prev: StateRecord | null,
  next: StateRecord,
  hooks: ProvenanceHooks
): ProvenanceChange[] {
  const changes: ProvenanceChange[] = [];
  const byChangeId = new Map<string, ProvenanceChange>();

  const addPath = (
    label: string,
    value: string,
    prevValue: string,
    revert: () => void
  ): void => {
    if (!value || value === prevValue) return;
    if (!isLocalPathValue(value)) return;
    if (hooks.isPathProvenanced(value)) return;
    const id = `path:${value}`;
    const existing = byChangeId.get(id);
    if (existing) {
      const priorRevert = existing.revert;
      existing.revert = () => {
        priorRevert();
        revert();
      };
      return;
    }
    const change: ProvenanceChange = {
      id,
      kind: 'path',
      label,
      value,
      revert,
      registerPaths: [value],
    };
    byChangeId.set(id, change);
    changes.push(change);
  };

  const addPrivateUrl = (
    label: string,
    value: string,
    prevValue: string,
    revert: () => void,
    streamProvenanced = false
  ): void => {
    if (!value || value === prevValue) return;
    if (!/^https?:\/\//i.test(value)) return;
    if (!hooks.isPrivateUrl(value)) return;
    if (streamProvenanced && hooks.isStreamProvenanced(value)) return;
    const id = `url:${value}`;
    const existing = byChangeId.get(id);
    if (existing) {
      const priorRevert = existing.revert;
      existing.revert = () => {
        priorRevert();
        revert();
      };
      return;
    }
    const change: ProvenanceChange = {
      id,
      kind: 'private-url',
      label,
      value,
      revert,
      registerPaths: [],
    };
    byChangeId.set(id, change);
    changes.push(change);
  };

  /* Items */
  const prevItems = byId(asArray(prev?.items));
  const prevUserStreamUrls = new Set<string>();
  for (const item of prevItems.values()) {
    if (item.channelOrigin === 'user' && typeof item.streamUrl === 'string') {
      prevUserStreamUrls.add(item.streamUrl);
    }
  }
  for (const item of asArray(next.items)) {
    const prevItem = typeof item.id === 'string' ? prevItems.get(item.id) : undefined;
    const title = str(item.title) || 'Item';
    for (const { field, label } of ITEM_PATH_FIELDS) {
      const value = str(item[field]);
      const prevValue = str(prevItem?.[field]);
      addPath(`${label} for "${title}"`, value, prevValue, () => {
        if (prevValue) item[field] = prevValue;
        else delete item[field];
      });
      // http(s) item targets open in the system browser on launch:
      // a new private-host target needs the same say-so as a LAN
      // channel (public targets are ordinary bookmarks).
      if (field === 'targetPath') {
        addPrivateUrl(`Web address for "${title}"`, value, prevValue, () => {
          if (prevValue) item[field] = prevValue;
          else delete item[field];
        });
      }
    }
    // Metadata art: local paths only ever come from main fetches;
    // a new local art path in a save is unprovenanced by definition
    // unless the fetch registered it.
    const metadata = asRecord(item.metadata);
    const prevMetadata = asRecord(prevItem?.metadata);
    if (metadata) {
      for (const field of ['fanartUrl', 'logoUrl'] as const) {
        const value = str(metadata[field]);
        const prevValue = str(prevMetadata?.[field]);
        addPath(`Artwork for "${title}"`, value, prevValue, () => {
          if (prevValue) metadata[field] = prevValue;
          else delete metadata[field];
        });
      }
    }
    // Channels: channelOrigin 'user' is what unlocks LAN reach.
    // Accept it silently only for streams already user-added in the
    // previous state or returned by a main-side playlist fetch.
    if (item.sourceType === 'channel' && item.channelOrigin === 'user') {
      const streamUrl = str(item.streamUrl);
      const prevStreamUrl =
        prevItem?.channelOrigin === 'user' ? str(prevItem.streamUrl) : '';
      const effectivePrev = prevUserStreamUrls.has(streamUrl) ? streamUrl : prevStreamUrl;
      addPrivateUrl(
        `Channel stream for "${title}"`,
        streamUrl,
        effectivePrev,
        () => {
          // Declined: keep the channel, drop the LAN privilege.
          item.channelOrigin = 'catalog';
        },
        true
      );
      const logoUrl = str(item.logoUrl);
      const prevLogoUrl =
        prevItem?.channelOrigin === 'user' ? str(prevItem.logoUrl) : '';
      addPrivateUrl(
        `Channel logo for "${title}"`,
        logoUrl,
        prevLogoUrl,
        () => {
          delete item.logoUrl;
        },
        true
      );
    }
  }

  /* Subsections */
  const prevSubs = byId(asArray(prev?.subsections));
  for (const sub of asArray(next.subsections)) {
    const prevSub = typeof sub.id === 'string' ? prevSubs.get(sub.id) : undefined;
    const value = str(sub.coverImage);
    const prevValue = str(prevSub?.coverImage);
    addPath(`Section cover for "${str(sub.name) || 'Section'}"`, value, prevValue, () => {
      if (prevValue) sub.coverImage = prevValue;
      else delete sub.coverImage;
    });
  }

  /* Display background */
  const display = asRecord(next.display);
  const prevDisplay = asRecord(prev?.display);
  if (display) {
    const value = str(display.backgroundPath);
    const prevValue = str(prevDisplay?.backgroundPath);
    addPath('Background image', value, prevValue, () => {
      display.backgroundPath = prevValue;
    });
  }

  /* Audio playlist folder + tracks */
  const audio = asRecord(next.audio);
  const prevAudio = asRecord(prev?.audio);
  if (audio) {
    const folder = str(audio.playlistFolder);
    const prevFolder = str(prevAudio?.playlistFolder);
    addPath('Music playlist folder', folder, prevFolder, () => {
      if (prevFolder) audio.playlistFolder = prevFolder;
      else delete audio.playlistFolder;
    });
    const prevTrackPaths = new Set(
      asArray(prevAudio?.tracks).map((t) => str(t.path)).filter(Boolean)
    );
    for (const track of asArray(audio.tracks)) {
      const value = str(track.path);
      if (prevTrackPaths.has(value)) continue;
      addPath('Music track', value, '', () => {
        const tracks = asArray(audio.tracks).filter((t) => t !== track);
        audio.tracks = tracks;
      });
    }
  }

  /* Web bookmarks: a new private-host bookmark is a LAN page the
     embedded browser will open with persistent logins. */
  const prevBookmarks = byId(asArray(prev?.webBookmarks));
  for (const bookmark of asArray(next.webBookmarks)) {
    const prevBookmark =
      typeof bookmark.id === 'string' ? prevBookmarks.get(bookmark.id) : undefined;
    const value = str(bookmark.url);
    const prevValue = str(prevBookmark?.url);
    addPrivateUrl(
      `Web bookmark "${str(bookmark.title) || 'Site'}"`,
      value,
      prevValue,
      () => {
        if (prevValue) bookmark.url = prevValue;
        else {
          next.webBookmarks = asArray(next.webBookmarks).filter((b) => b !== bookmark);
        }
      }
    );
  }

  return changes;
}
