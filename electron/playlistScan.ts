import * as fs from 'node:fs';
import * as path from 'node:path';

export interface PlaylistTrack {
  name: string;
  path: string;
}

const AUDIO_EXTS = new Set(['.mp3', '.wav', '.ogg', '.flac', '.m4a']);

/** Hard caps so a huge or pathological folder tree stays a quick scan. */
export const PLAYLIST_MAX_TRACKS = 1000;
const MAX_DEPTH = 10;
const MAX_DIRS = 2000;

/**
 * Scan a picked music folder recursively (Music/Artist/Album layouts
 * included) and return its audio files in sorted relative-path order.
 *
 * Symlinked directories are never descended into: Dirent.isDirectory()
 * is false for a symlink, so a link cycle cannot loop the walk.
 * Symlinked files are included by extension — a link the user placed
 * inside the folder they picked is their intent, and a file link
 * cannot loop a directory walk.
 */
export function scanPlaylistFolder(folder: string): PlaylistTrack[] {
  const found: { rel: string; full: string }[] = [];
  let dirsVisited = 0;

  const walk = (dir: string, depth: number): void => {
    if (depth > MAX_DEPTH || dirsVisited >= MAX_DIRS) return;
    dirsVisited += 1;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (
        (entry.isFile() || entry.isSymbolicLink()) &&
        AUDIO_EXTS.has(path.extname(entry.name).toLowerCase())
      ) {
        found.push({ rel: path.relative(folder, full), full });
      }
    }
  };

  walk(folder, 0);
  found.sort((a, b) =>
    a.rel.localeCompare(b.rel, undefined, { sensitivity: 'base' })
  );
  const capped = found.slice(0, PLAYLIST_MAX_TRACKS);

  // Display names are basenames; when two subfolders hold the same
  // basename, prefix the parent folder so the playlist stays readable.
  const baseCounts = new Map<string, number>();
  for (const f of capped) {
    const base = path.basename(f.rel);
    baseCounts.set(base, (baseCounts.get(base) ?? 0) + 1);
  }
  return capped.map((f) => {
    const base = path.basename(f.rel);
    const parent = path.basename(path.dirname(f.rel));
    const name =
      (baseCounts.get(base) ?? 0) > 1 && parent && parent !== '.'
        ? `${parent} / ${base}`
        : base;
    return { name, path: f.full };
  });
}
