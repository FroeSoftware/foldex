// Logic tests for electron/iconVariant.ts — run via npm test.
import assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  applyDesktopOverride,
  buildDesktopEntry,
  desktopOverridePaths,
  isManagedOverride,
  normalizeIconVariant,
  quoteExecArg,
  resolveExecLine,
} from '../electron/iconVariant.ts';
import { validateState } from '../electron/stateValidation.ts';

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`ok - ${name}`); };

check('normalizeIconVariant falls back to classic', () => {
  assert.equal(normalizeIconVariant('chrome'), 'chrome');
  assert.equal(normalizeIconVariant('bogus'), 'classic');
  assert.equal(normalizeIconVariant(undefined), 'classic');
  assert.equal(normalizeIconVariant(42), 'classic');
});

check('state validation normalizes iconVariant', () => {
  const base = {
    tabs: [{ id: 'games', name: 'Games', icon: 'gamepad' }],
    subsections: [],
    items: [],
    recent: [],
    activeTabId: 'games',
    activeSubsectionId: null,
    sortMode: 'custom',
    trim: {},
    audio: {},
  };
  const bad = validateState({ ...base, display: { iconVariant: 'neon' } });
  assert.equal(bad.display.iconVariant, 'classic');
  const good = validateState({ ...base, display: { iconVariant: 'sunset' } });
  assert.equal(good.display.iconVariant, 'sunset');
  const missing = validateState({ ...base, display: {} });
  assert.equal(missing.display.iconVariant, 'classic');
});

check('quoteExecArg quotes only when needed', () => {
  assert.equal(quoteExecArg('/usr/bin/nassau'), '/usr/bin/nassau');
  assert.equal(quoteExecArg('/home/a b/Nassau.AppImage'), '"/home/a b/Nassau.AppImage"');
  assert.equal(quoteExecArg('/x/"y"'), '"/x/\\"y\\""');
});

check('resolveExecLine prefers AppImage, then packaged Exec', () => {
  assert.equal(
    resolveExecLine({ appImage: '/opt/Nassau.AppImage', isPackaged: true, execPath: '/x', packagedExec: 'nassau %U' }),
    '/opt/Nassau.AppImage %U'
  );
  assert.equal(
    resolveExecLine({ isPackaged: true, execPath: '/opt/Nassau/nassau', packagedExec: 'nassau %U' }),
    'nassau %U'
  );
  assert.equal(
    resolveExecLine({ isPackaged: true, execPath: '/opt/Nassau/nassau' }),
    '/opt/Nassau/nassau %U'
  );
  assert.equal(resolveExecLine({ isPackaged: false, execPath: '/electron' }), 'nassau %U');
});

check('buildDesktopEntry rewrites Icon and keeps packaged fields', () => {
  const packaged = [
    '[Desktop Entry]',
    'Name=Nassau',
    'Exec=nassau %U',
    'Terminal=false',
    'Type=Application',
    'Icon=nassau',
    'Categories=Game;',
    '',
  ].join('\n');
  const entry = buildDesktopEntry({
    packagedText: packaged,
    execLine: 'nassau %U',
    iconPath: '/home/u/.local/share/nassau/icons/nassau.png',
    replaceExec: false,
  });
  assert.ok(entry.includes('Icon=/home/u/.local/share/nassau/icons/nassau.png'));
  assert.ok(entry.includes('Exec=nassau %U'));
  assert.ok(entry.includes('Categories=Game;'));
  assert.ok(isManagedOverride(entry));
});

check('buildDesktopEntry synthesizes an entry without a packaged one', () => {
  const entry = buildDesktopEntry({
    packagedText: null,
    execLine: '/opt/Nassau.AppImage %U',
    iconPath: '/home/u/icon.png',
    replaceExec: true,
  });
  assert.ok(entry.includes('Name=Nassau'));
  assert.ok(entry.includes('Exec=/opt/Nassau.AppImage %U'));
  assert.ok(entry.includes('Icon=/home/u/icon.png'));
});

check('override write/switch/remove round-trip', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nassau-icon-'));
  const env = { ...process.env, XDG_DATA_HOME: path.join(root, 'share'), XDG_DATA_DIRS: path.join(root, 'sys') };
  const paths = desktopOverridePaths(env);
  const chromePng = path.join(root, 'chrome.png');
  const sunsetPng = path.join(root, 'sunset.png');
  fs.writeFileSync(chromePng, 'CHROME-BYTES');
  fs.writeFileSync(sunsetPng, 'SUNSET-BYTES');

  const r1 = applyDesktopOverride('chrome', { variantIconPath: chromePng, isPackaged: false, execPath: '/electron', env });
  assert.equal(r1.ok, true);
  assert.equal(r1.overrideActive, true);
  assert.equal(fs.readFileSync(paths.iconFile, 'utf8'), 'CHROME-BYTES');
  const entry1 = fs.readFileSync(paths.desktopFile, 'utf8');
  assert.ok(entry1.includes(`Icon=${paths.iconFile}`));
  assert.ok(isManagedOverride(entry1));

  const r2 = applyDesktopOverride('sunset', { variantIconPath: sunsetPng, isPackaged: false, execPath: '/electron', env });
  assert.equal(r2.ok, true);
  assert.equal(fs.readFileSync(paths.iconFile, 'utf8'), 'SUNSET-BYTES');

  const r3 = applyDesktopOverride('classic', { variantIconPath: undefined, isPackaged: false, execPath: '/electron', env });
  assert.equal(r3.ok, true);
  assert.equal(r3.overrideActive, false);
  assert.equal(fs.existsSync(paths.desktopFile), false);
  assert.equal(fs.existsSync(paths.iconFile), false);
});

check('a foreign user entry is backed up and restored', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nassau-icon-foreign-'));
  const env = { ...process.env, XDG_DATA_HOME: path.join(root, 'share'), XDG_DATA_DIRS: path.join(root, 'sys') };
  const paths = desktopOverridePaths(env);
  fs.mkdirSync(paths.applicationsDir, { recursive: true });
  const foreign = '[Desktop Entry]\nName=My Nassau\nExec=mine\nIcon=mine\n';
  fs.writeFileSync(paths.desktopFile, foreign);
  const png = path.join(root, 'gold.png');
  fs.writeFileSync(png, 'GOLD');

  applyDesktopOverride('gold', { variantIconPath: png, isPackaged: false, execPath: '/electron', env });
  assert.ok(isManagedOverride(fs.readFileSync(paths.desktopFile, 'utf8')));
  assert.equal(fs.readFileSync(paths.backupFile, 'utf8'), foreign);

  applyDesktopOverride('classic', { variantIconPath: undefined, isPackaged: false, execPath: '/electron', env });
  assert.equal(fs.readFileSync(paths.desktopFile, 'utf8'), foreign);
});

console.log(`\n${passed} icon checks passed`);
