import * as path from 'node:path';

/**
 * Downloads from embedded web sites: pure helpers for choosing a safe
 * on-disk filename. A site controls its Content-Disposition filename,
 * so it must never be able to write outside the Downloads folder or
 * silently overwrite an existing file.
 */

const MAX_FILENAME_LENGTH = 180;

/**
 * Reduce a site-supplied filename to a single safe path component:
 * directory parts are stripped (both separators), control and
 * bidi-spoof characters are neutralized, leading dots are removed so
 * a download cannot hide as a dotfile, and overlong names are cut
 * while keeping the extension. Empty results fall back to "download".
 */
export function sanitizeDownloadFilename(raw: unknown): string {
  let name = typeof raw === 'string' ? raw : '';
  name = name.replace(/\\/g, '/').split('/').pop() ?? '';
  name = name.replace(
    /[\u0000-\u001f\u007f<>:"|?*\u202a-\u202e\u2066-\u2069]/g,
    '_'
  );
  // Drop a leading dot/underscore run that contains a dot: covers
  // dotfiles (".hidden") and traversal remnants Chromium may have
  // already flattened (".._.._evil.txt" -> "evil.txt").
  name = name.trim().replace(/^[._\s]*\.[._\s]*/, '').trim();
  if (!name) return 'download';
  if (name.length > MAX_FILENAME_LENGTH) {
    const ext = extensionOf(name);
    const stem = ext ? name.slice(0, name.length - ext.length) : name;
    name = stem.slice(0, MAX_FILENAME_LENGTH - ext.length) + ext;
  }
  return name;
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot) : '';
}

/**
 * Extensions that run code (or install software) when opened.
 * Downloads with one of these need an explicit native confirmation
 * before saving (audit A10): a site must not silently drop a
 * runnable file into ~/Downloads. The check is on the final
 * extension of the sanitized filename, case-insensitive, so
 * "setup.AppImage" and "invoice.pdf.exe" both count.
 */
export const EXECUTABLE_DOWNLOAD_EXTENSIONS = new Set([
  '.desktop', '.sh', '.bash', '.zsh', '.appimage', '.exe', '.msi',
  '.bat', '.cmd', '.com', '.scr', '.jar', '.run', '.bin', '.elf',
  '.so', '.deb', '.rpm', '.pkg', '.dmg', '.ps1', '.vbs', '.js',
  '.mjs', '.py', '.pl', '.rb', '.php',
  // Second-pass additions: active content and installers that
  // execute or install on open.
  '.html', '.htm', '.svg', '.flatpak', '.snap', '.apk', '.iso',
  '.url', '.hta', '.wsf', '.xpi', '.crx', '.gadget', '.workflow',
]);

export function isExecutableDownload(filename: unknown): boolean {
  // Trailing dots/spaces are stripped by some filesystems/tools,
  // so `setup.sh.` must classify as `.sh` (second-pass hunt).
  const safe = sanitizeDownloadFilename(filename).replace(/[. ]+$/, '');
  return EXECUTABLE_DOWNLOAD_EXTENSIONS.has(extensionOf(safe).toLowerCase());
}

/**
 * Pick a free path inside `dir` for `filename`: the name itself when
 * unused, otherwise "name (1).ext", "name (2).ext", … — a download
 * never overwrites an existing file. `isTaken` decides occupancy so
 * the caller can also reserve names for in-flight downloads.
 */
export function uniqueDownloadPath(
  dir: string,
  filename: string,
  isTaken: (candidate: string) => boolean
): string {
  const safe = sanitizeDownloadFilename(filename);
  const first = path.join(dir, safe);
  if (!isTaken(first)) return first;
  const ext = extensionOf(safe);
  const stem = ext ? safe.slice(0, safe.length - ext.length) : safe;
  for (let n = 1; ; n += 1) {
    const candidate = path.join(dir, `${stem} (${n})${ext}`);
    if (!isTaken(candidate)) return candidate;
  }
}
