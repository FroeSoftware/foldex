import { partitionForBookmark } from './webBookmarks';

/**
 * Web-bookmark session cleanup: deleting a bookmark (or its
 * section) and the Privacy "clear browser data" action must wipe
 * the per-bookmark partition storage — cookies, local storage,
 * IndexedDB, cache, HTTP auth — so a deleted site's login does
 * not linger on disk forever.
 *
 * The pure helpers (diff + orphan selection) are unit-tested;
 * main injects the real Electron session access and view
 * teardown.
 */

/** On-disk partition directory name for a bookmark partition. */
export function partitionDirName(partition: string): string {
  return partition.replace(/^persist:/, '');
}

/** Partitions backing bookmarks that disappeared between two saves. */
export function removedBookmarkPartitions(
  prevIds: Iterable<string>,
  nextIds: Iterable<string>
): string[] {
  const next = new Set(nextIds);
  const removed: string[] = [];
  for (const id of prevIds) {
    if (!next.has(id)) removed.push(partitionForBookmark(id));
  }
  return removed;
}

const PARTITION_DIR_PATTERN = /^nassau-web-[0-9a-f]{24}$/;

/**
 * Partition dirs on disk that no live bookmark backs — leftovers
 * from deletions before this cleanup existed, corrupt-state
 * resets, or manual state edits. Foreign dirs are never touched.
 */
export function orphanPartitions(
  onDiskDirNames: Iterable<string>,
  liveBookmarkIds: Iterable<string>
): string[] {
  const live = new Set(
    [...liveBookmarkIds].map((id) => partitionDirName(partitionForBookmark(id)))
  );
  const orphans: string[] = [];
  for (const name of onDiskDirNames) {
    if (!PARTITION_DIR_PATTERN.test(name)) continue;
    if (!live.has(name)) orphans.push(`persist:${name}`);
  }
  return orphans;
}

export interface WebSessionLike {
  clearStorageData: () => Promise<void>;
  clearCache: () => Promise<void>;
  clearAuthCache: () => Promise<void>;
}

export interface WebSessionCleanupDeps {
  fromPartition: (partition: string) => WebSessionLike;
  /** Destroy the live web view when it shows one of these partitions. */
  destroyViewForPartitions: (partitions: string[]) => void;
  logError: (message: string, error: unknown) => void;
}

/**
 * Wipe the given partitions completely. The live view is
 * destroyed first when it shows one of them — a live renderer
 * can re-flush in-memory cookies/storage after a clear. One
 * partition failing never stops the rest; failures are logged
 * and reported via the return value.
 */
export async function wipeWebPartitions(
  partitions: string[],
  deps: WebSessionCleanupDeps
): Promise<boolean> {
  if (partitions.length === 0) return true;
  deps.destroyViewForPartitions(partitions);
  let allOk = true;
  for (const partition of partitions) {
    try {
      const ses = deps.fromPartition(partition);
      // No storages filter: clearStorageData() clears every type
      // (cookies, localstorage, indexdb, filesystem, …).
      await ses.clearStorageData();
      await ses.clearCache();
      await ses.clearAuthCache();
    } catch (error) {
      allOk = false;
      deps.logError(`Failed to wipe web partition ${partition}:`, error);
    }
  }
  return allOk;
}
