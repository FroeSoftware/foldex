import * as fs from 'node:fs';
import * as path from 'node:path';

interface PlaylistTrack {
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
 * Symlinked files are included only when their real target stays
 * inside the picked folder and itself carries an audio extension
 * (F3) — a link the user placed inside their own music folder
 * still works, but links cannot smuggle outside files in.
 */
// F4: stop collecting during the walk once a hard ceiling is hit
// (a small multiple of the final cap, so sorting still sees a fair
// sample) instead of growing `found` without bound.
const MAX_COLLECTED = PLAYLIST_MAX_TRACKS * 4;

export function scanPlaylistFolder(folder: string): PlaylistTrack[] {
  const found: { rel: string; full: string }[] = [];
  let dirsVisited = 0;
  // F3: every accepted file must realpath-resolve inside the picked
  // folder, and the resolved target must itself carry an audio
  // extension — a symlink named *.mp3 pointing at a photo (or
  // anywhere outside the folder) is skipped.
  let rootReal = '';
  try {
    rootReal = fs.realpathSync(folder);
  } catch {
    return [];
  }
  const insideRoot = (real: string): boolean =>
    real === rootReal || real.startsWith(rootReal + path.sep);

  const walk = (dir: string, depth: number): void => {
    if (depth > MAX_DEPTH || dirsVisited >= MAX_DIRS) return;
    if (found.length >= MAX_COLLECTED) return;
    dirsVisited += 1;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found.length >= MAX_COLLECTED) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (
        (entry.isFile() || entry.isSymbolicLink()) &&
        AUDIO_EXTS.has(path.extname(entry.name).toLowerCase())
      ) {
        let real = '';
        try {
          real = fs.realpathSync(full);
        } catch {
          continue;
        }
        if (!insideRoot(real)) continue;
        if (!AUDIO_EXTS.has(path.extname(real).toLowerCase())) continue;
        found.push({ rel: path.relative(folder, full), full });
      }
    }
  };

  walk(folder, 0);
  found.sort((a, b) =>
    a.rel.localeCompare(b.rel, undefined, { sensitivity: 'base' })
  );
  const capped = found.slice(0, PLAYLIST_MAX_TRACKS);

  // F7: strip bidi/control characters from display names here, not
  // only later on state save, so the transient render can't spoof.
  const cleanName = (s: string): string =>
    s.replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');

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
    return { name: cleanName(name), path: f.full };
  });
}
