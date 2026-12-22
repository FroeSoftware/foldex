import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { findOnPath } from './systemVolume';

/**
 * App-icon variants (palm logo artwork) and the user-local launcher
 * override that makes the app-menu icon follow the selection.
 *
 * Two icon surfaces follow the variant:
 * - the running window / taskbar icon, via BrowserWindow.setIcon
 *   (handled in main.ts with getVariantIconPath below);
 * - the launcher / app-menu icon, via a user-local desktop entry that
 *   shadows the packaged one. The override lives at
 *   ~/.local/share/applications/com.froe.nassau.desktop (same desktop
 *   ID as the packaged entry, so it replaces it in menus instead of
 *   adding a duplicate) and points Icon= at an absolute path,
 *   ~/.local/share/nassau/icons/nassau.png. An absolute path is used
 *   instead of a hicolor theme name because it always resolves: no
 *   icon-cache rebuild, no theme shadowing surprises, and switching
 *   variants is a single in-place file rewrite.
 *
 * Selecting the default variant ('classic', the packaged artwork)
 * removes the override entirely, restoring packaged behavior. An
 * override file Nassau did not write (no marker comment) is backed
 * up before being replaced and restored on removal.
 */

export type IconVariant = 'chrome' | 'classic' | 'white-dark' | 'sunset' | 'gold';

export const ICON_VARIANTS: IconVariant[] = ['chrome', 'classic', 'white-dark', 'sunset', 'gold'];

export const DEFAULT_ICON_VARIANT: IconVariant = 'classic';

export function isIconVariant(value: unknown): value is IconVariant {
  return typeof value === 'string' && (ICON_VARIANTS as string[]).includes(value);
}

export function normalizeIconVariant(value: unknown): IconVariant {
  return isIconVariant(value) ? value : DEFAULT_ICON_VARIANT;
}

/** Desktop file ID of the packaged entry (package.json desktopName). */
export const DESKTOP_FILE_ID = 'com.froe.nassau.desktop';

const OVERRIDE_MARKER = '# Managed by Nassau (app icon picker) — delete this file to restore the packaged icon.';

export interface IconPaths {
  /** Directory holding the bundled per-variant PNGs. */
  iconsDir: string;
}

/**
 * Bundled PNG for a variant. Packaged builds carry the PNGs as
 * extraResources (resources/icons); dev runs read build/icons.
 */
export function getVariantIconPath(
  variant: IconVariant,
  opts: { isPackaged: boolean; resourcesPath: string; mainDir: string }
): string | undefined {
  const candidate = opts.isPackaged
    ? path.join(opts.resourcesPath, 'icons', `icon-${variant}.png`)
    : path.join(opts.mainDir, '..', 'build', 'icons', `icon-${variant}.png`);
  return fs.existsSync(candidate) ? candidate : undefined;
}

export interface DesktopOverridePaths {
  applicationsDir: string;
  desktopFile: string;
  backupFile: string;
  iconDir: string;
  iconFile: string;
}

export function desktopOverridePaths(env: NodeJS.ProcessEnv = process.env): DesktopOverridePaths {
  const dataHome =
    env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME)
      ? env.XDG_DATA_HOME
      : path.join(os.homedir(), '.local', 'share');
  const applicationsDir = path.join(dataHome, 'applications');
  const desktopFile = path.join(applicationsDir, DESKTOP_FILE_ID);
  const iconDir = path.join(dataHome, 'nassau', 'icons');
  return {
    applicationsDir,
    desktopFile,
    backupFile: `${desktopFile}.pre-nassau-backup`,
    iconDir,
    iconFile: path.join(iconDir, 'nassau.png'),
  };
}

/** Candidate locations of the packaged desktop entry, best first. */
export function packagedDesktopCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
  const dirs: string[] = [];
  const dataDirs = (env.XDG_DATA_DIRS ?? '/usr/local/share:/usr/share').split(':').filter(Boolean);
  for (const dir of dataDirs) dirs.push(path.join(dir, 'applications', DESKTOP_FILE_ID));
  // AppImage desktop integration drops its own entry here; Nassau's
  // override shadows it, so it is only a copy source, never the target.
  dirs.push(path.join(os.homedir(), '.local', 'share', 'applications', 'appimagekit-nassau.desktop'));
  return dirs;
}

export function readPackagedDesktopEntry(
  overrideFile: string,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  for (const candidate of packagedDesktopCandidates(env)) {
    if (path.resolve(candidate) === path.resolve(overrideFile)) continue;
    try {
      const text = fs.readFileSync(candidate, 'utf8');
      if (text.includes('[Desktop Entry]')) return text;
    } catch {
      /* keep looking */
    }
  }
  return null;
}

/** Quote one Exec argument per the desktop-entry spec. */
export function quoteExecArg(arg: string): string {
  if (/^[A-Za-z0-9_\-.\/:]+$/.test(arg)) return arg;
  return `"${arg.replace(/(["$`\\])/g, '\\$1')}"`;
}

export interface ExecResolution {
  appImage?: string;
  isPackaged: boolean;
  execPath: string;
  packagedExec?: string | null;
}

/**
 * Exec line for the override entry. AppImage runs must point at the
 * AppImage file itself; otherwise the packaged entry's Exec is kept
 * verbatim, falling back to the running binary (packaged) or the
 * installed command name (dev).
 */
export function resolveExecLine(res: ExecResolution): string {
  if (res.appImage) return `${quoteExecArg(res.appImage)} %U`;
  if (res.packagedExec) return res.packagedExec;
  if (res.isPackaged) return `${quoteExecArg(res.execPath)} %U`;
  return 'nassau %U';
}

function desktopField(text: string, key: string): string | null {
  const match = new RegExp(`^${key}=(.*)$`, 'm').exec(text);
  return match ? match[1].trim() : null;
}

/**
 * Build the override entry: the packaged entry with Icon= (and, for
 * AppImage runs, Exec=) replaced, or a synthesized entry when no
 * packaged entry can be found.
 */
export function buildDesktopEntry(opts: {
  packagedText: string | null;
  execLine: string;
  iconPath: string;
  replaceExec: boolean;
}): string {
  if (opts.packagedText) {
    let inEntry = false;
    let sawIcon = false;
    let sawExec = false;
    const lines = opts.packagedText.split('\n').map((line) => {
      if (line.trim().startsWith('[')) {
        inEntry = line.trim() === '[Desktop Entry]';
        return line;
      }
      if (!inEntry) return line;
      if (line.startsWith('Icon=')) {
        sawIcon = true;
        return `Icon=${opts.iconPath}`;
      }
      if (line.startsWith('Exec=') && opts.replaceExec) {
        sawExec = true;
        return `Exec=${opts.execLine}`;
      }
      return line;
    });
    const out: string[] = [];
    for (const line of lines) {
      out.push(line);
      if (line.trim() === '[Desktop Entry]') {
        out.push(OVERRIDE_MARKER);
        if (!sawIcon) out.push(`Icon=${opts.iconPath}`);
        if (opts.replaceExec && !sawExec) out.push(`Exec=${opts.execLine}`);
      }
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
  }
  return [
    '[Desktop Entry]',
    OVERRIDE_MARKER,
    'Type=Application',
    'Name=Nassau',
    'Comment=Folder-driven library and game/media hub',
    `Exec=${opts.execLine}`,
    `Icon=${opts.iconPath}`,
    'Terminal=false',
    'Categories=Game;',
    'StartupWMClass=Nassau',
    '',
  ].join('\n');
}

export function isManagedOverride(text: string): boolean {
  return text.includes(OVERRIDE_MARKER);
}

function runUpdateDesktopDatabase(applicationsDir: string): void {
  try {
    // System-resolved absolute path only (audit B12): a bare name
    // would search home PATH entries for a planted binary.
    const tool = findOnPath('update-desktop-database', process.env.PATH);
    if (!tool) return;
    const child = spawn(tool, [applicationsDir], {
      stdio: 'ignore',
      detached: true,
    });
    child.on('error', () => {
      /* tool not installed — menus rescan the directory anyway */
    });
    child.unref();
  } catch {
    /* best effort */
  }
}

export interface ApplyOverrideResult {
  ok: boolean;
  overrideActive: boolean;
  desktopFile?: string;
  iconFile?: string;
  error?: string;
}

/**
 * Make the launcher icon follow `variant`. The default variant
 * removes the override (restoring the packaged entry); any other
 * variant writes/refreshes the override icon + desktop entry.
 * Never throws: failures are reported, the window icon still applies.
 */
export function applyDesktopOverride(
  variant: IconVariant,
  opts: {
    variantIconPath: string | undefined;
    isPackaged: boolean;
    execPath: string;
    env?: NodeJS.ProcessEnv;
  }
): ApplyOverrideResult {
  const env = opts.env ?? process.env;
  const paths = desktopOverridePaths(env);
  try {
    if (variant === DEFAULT_ICON_VARIANT) {
      removeDesktopOverride(paths);
      return { ok: true, overrideActive: fs.existsSync(paths.desktopFile) };
    }
    if (!opts.variantIconPath) {
      return { ok: false, overrideActive: false, error: 'Variant icon PNG not found.' };
    }
    fs.mkdirSync(paths.iconDir, { recursive: true });
    fs.mkdirSync(paths.applicationsDir, { recursive: true });
    // Same path, new bytes: the entry stays valid across switches.
    // COPYFILE_EXCL + an unpredictable name: never write through a
    // pre-planted symlink at a guessable tmp path (audit L-8).
    const tmpIcon = `${paths.iconFile}.tmp-${process.pid}-${Date.now().toString(36)}`;
    fs.copyFileSync(opts.variantIconPath, tmpIcon, fs.constants.COPYFILE_EXCL);
    fs.renameSync(tmpIcon, paths.iconFile);

    const packagedText = readPackagedDesktopEntry(paths.desktopFile, env);
    const packagedExec = packagedText ? desktopField(packagedText, 'Exec') : null;
    const appImage = env.APPIMAGE && path.isAbsolute(env.APPIMAGE) ? env.APPIMAGE : undefined;
    const execLine = resolveExecLine({
      appImage,
      isPackaged: opts.isPackaged,
      execPath: opts.execPath,
      packagedExec,
    });
    const entry = buildDesktopEntry({
      packagedText,
      execLine,
      iconPath: paths.iconFile,
      replaceExec: Boolean(appImage) || !packagedExec,
    });

    // A pre-existing entry Nassau did not write is the user's own:
    // back it up once so removal can restore it. Symlinked paths
    // are never followed (second-pass hunt L9): a planted symlink
    // at the override or backup path must not redirect the write.
    const desktopStat = (() => {
      try {
        return fs.lstatSync(paths.desktopFile);
      } catch {
        return null;
      }
    })();
    if (desktopStat?.isSymbolicLink()) {
      return {
        ok: false,
        overrideActive: false,
        error: 'Desktop entry path is a symlink; not writing through it.',
      };
    }
    if (desktopStat?.isFile()) {
      const existing = fs.readFileSync(paths.desktopFile, 'utf8');
      if (!isManagedOverride(existing)) {
        try {
          fs.copyFileSync(
            paths.desktopFile,
            paths.backupFile,
            fs.constants.COPYFILE_EXCL
          );
        } catch {
          /* backup already exists (or is a symlink): keep it */
        }
      }
    }
    const tmpEntry = `${paths.desktopFile}.tmp-${process.pid}-${Date.now().toString(36)}`;
    fs.writeFileSync(tmpEntry, entry, { mode: 0o644, flag: 'wx' });
    fs.renameSync(tmpEntry, paths.desktopFile);
    runUpdateDesktopDatabase(paths.applicationsDir);
    return {
      ok: true,
      overrideActive: true,
      desktopFile: paths.desktopFile,
      iconFile: paths.iconFile,
    };
  } catch (error) {
    return {
      ok: false,
      overrideActive: fs.existsSync(paths.desktopFile),
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function removeDesktopOverride(paths: DesktopOverridePaths): void {
  let removed = false;
  if (fs.existsSync(paths.desktopFile)) {
    const existing = fs.readFileSync(paths.desktopFile, 'utf8');
    if (isManagedOverride(existing)) {
      fs.rmSync(paths.desktopFile, { force: true });
      removed = true;
      if (fs.existsSync(paths.backupFile)) {
        fs.renameSync(paths.backupFile, paths.desktopFile);
      }
    }
  }
  if (removed || !fs.existsSync(paths.desktopFile)) {
    fs.rmSync(paths.iconFile, { force: true });
  }
  runUpdateDesktopDatabase(paths.applicationsDir);
}
