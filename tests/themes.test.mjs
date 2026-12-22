// Logic tests for TV theme packs (electron/themePacks.ts).
// Run: npm test (esbuild-bundles each test file, then node).
//
// Validation policy under test (documented in themePacks.ts):
// invalid required color -> reject; out-of-range numbers -> clamp;
// unknown font/shadow enums -> reject; missing optional fields ->
// Default theme values; script-like names -> stripped + capped.
import assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import {
  BUILTIN_THEMES,
  dedupeThemeId,
  importThemePack,
  listThemes,
  MAX_THEME_SCAN_PACKS,
  MAX_THEMES_TOTAL_BYTES,
  parseThemePack,
  REMOVED_BUILTIN_THEME_IDS,
  removeTheme,
  resolveTheme,
  saveCustomTheme,
  scanThemeFolder,
  slugifyThemeId,
  sniffImageType,
  themesFolderUsageBytes,
  validateThemeManifest,
} from '../electron/themePacks.ts';
import {
  CHROMA_VARIANT_DEFS,
  COLOR_SWATCHES,
  GRADIENT_PRESETS,
  chromaDuration,
  hexToHsv,
  hsvToHex,
  isHexColor,
} from '../src/utils/tvColor.ts';
import { tvBackAction } from '../src/utils/tvFocus.ts';
import { validateState } from '../electron/stateValidation.ts';
import {
  DEFAULT_TV_TOKENS,
  resolveTvTheme,
  tvThemeBackground,
  tvThemeCssVars,
  tvThemeFollowsDesktop,
} from '../src/utils/tvTheme.ts';

let passed = 0;
const check = (name, fn) => {
  const result = fn();
  if (result instanceof Promise) {
    return result.then(() => {
      passed += 1;
      console.log(`ok - ${name}`);
    });
  }
  passed += 1;
  console.log(`ok - ${name}`);
  return Promise.resolve();
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nassau-theme-test-'));

/* --- tiny stored-entry zip writer (test fixture only) --- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data, crcOverride, deflate } of entries) {
    const nameBuf = Buffer.from(name, 'utf-8');
    const crc = crcOverride ?? crc32(data);
    const stored = deflate ? zlib.deflateRawSync(data) : data;
    const method = deflate ? 8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6); // UTF-8 names
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, stored);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(stored.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + stored.length;
  }
  const cdSize = centrals.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

function writePack(fileName, entries) {
  const full = path.join(tmp, fileName);
  fs.writeFileSync(full, buildZip(entries));
  return full;
}

const VALID_COLORS = {
  bg: '#101820',
  surface: '#18222e',
  card: '#1e2c3c',
  text: '#eef4fb',
  muted: '#9db2c8',
  accent: '#3fa7ff',
  focus: '#ffd23f',
};

function validManifest(overrides = {}) {
  return {
    id: 'test-theme',
    name: 'Test Theme',
    author: 'Tester',
    version: '1',
    tokens: {
      colors: { ...VALID_COLORS },
      card: { radiusPx: 12, gapScale: 1.1, shadow: 'soft', artAspect: '16/9' },
      type: { font: 'mono', scale: 1.1 },
      background: { kind: 'gradient', gradient: { from: '#101820', to: '#24344a', angle: 90 }, dim: 0.2 },
      rail: { mode: 'labels', widthPx: 200 },
      focus: { widthPx: 4, glow: 0.5, scale: 1.05 },
    },
    ...overrides,
  };
}

/* Structurally valid headers (magic + parseable dimensions): theme
   images must pass the dimension/structure check, not just sniff. */
const PNG_BYTES = (() => {
  const buf = Buffer.alloc(33);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(600, 16);
  buf.writeUInt32BE(900, 20);
  return Buffer.concat([buf, Buffer.from('fake-png-body')]);
})();
const JPEG_BYTES = (() => {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const sof = Buffer.alloc(11);
  sof.set([0xff, 0xc0, 0x00, 0x0b, 0x08], 0);
  sof.writeUInt16BE(1080, 5);
  sof.writeUInt16BE(1920, 7);
  sof[9] = 1;
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof]);
})();
const WEBP_BYTES = (() => {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'ascii');
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  buf[24] = 799 & 0xff; buf[25] = (799 >> 8) & 0xff; buf[26] = 0;
  buf[27] = 599 & 0xff; buf[28] = (599 >> 8) & 0xff; buf[29] = 0;
  return buf;
})();

/* --- manifest validation --- */

await check('valid manifest validates with tokens intact', () => {
  const res = validateThemeManifest(validManifest());
  assert.equal(res.ok, true, res.reason);
  assert.equal(res.theme.id, 'test-theme');
  assert.equal(res.theme.tokens.colors.accent, '#3fa7ff');
  assert.equal(res.theme.tokens.type.font, 'mono');
  assert.equal(res.theme.tokens.background.gradient.to, '#24344a');
});

await check('invalid required color rejects the pack', () => {
  const manifest = validManifest();
  manifest.tokens.colors.accent = 'red';
  const res = validateThemeManifest(manifest);
  assert.equal(res.ok, false);
  assert.match(res.reason, /accent/);
});

await check('missing color rejects the pack', () => {
  const manifest = validManifest();
  delete manifest.tokens.colors.focus;
  assert.equal(validateThemeManifest(manifest).ok, false);
});

await check('out-of-range numbers are clamped', () => {
  const manifest = validManifest();
  manifest.tokens.card.radiusPx = 999;
  manifest.tokens.card.gapScale = 0.01;
  manifest.tokens.background.dim = 5;
  manifest.tokens.focus.scale = 3;
  manifest.tokens.focus.widthPx = 0;
  manifest.tokens.type.scale = 9;
  manifest.tokens.rail.widthPx = 10000;
  const res = validateThemeManifest(manifest);
  assert.equal(res.ok, true, res.reason);
  assert.equal(res.theme.tokens.card.radiusPx, 48);
  assert.equal(res.theme.tokens.card.gapScale, 0.5);
  assert.equal(res.theme.tokens.background.dim, 0.85);
  assert.equal(res.theme.tokens.focus.scale, 1.2);
  assert.equal(res.theme.tokens.focus.widthPx, 1);
  assert.equal(res.theme.tokens.type.scale, 1.4);
  assert.equal(res.theme.tokens.rail.widthPx, 320);
});

await check('non-number where a number belongs rejects the pack', () => {
  const manifest = validManifest();
  manifest.tokens.card.radiusPx = '12px';
  assert.equal(validateThemeManifest(manifest).ok, false);
});

await check('script-like name is stripped of markup/bidi and capped', () => {
  const manifest = validManifest({
    name: `<script>alert(1)</script>\u202e${'x'.repeat(200)}`,
  });
  const res = validateThemeManifest(manifest);
  assert.equal(res.ok, true, res.reason);
  assert.ok(!res.theme.name.includes('<') && !res.theme.name.includes('>'));
  assert.ok(!res.theme.name.includes('\u202e'));
  assert.ok(res.theme.name.length <= 80, `name length ${res.theme.name.length}`);
});

await check('unknown font enum rejects the pack', () => {
  const manifest = validManifest();
  manifest.tokens.type.font = 'comic-sans';
  assert.equal(validateThemeManifest(manifest).ok, false);
});

await check('unknown shadow enum rejects the pack', () => {
  const manifest = validManifest();
  manifest.tokens.card.shadow = 'neon';
  assert.equal(validateThemeManifest(manifest).ok, false);
});

await check('missing optional fields fall back to Default values', () => {
  const res = validateThemeManifest({
    id: 'minimal',
    name: 'Minimal',
    tokens: { colors: { ...VALID_COLORS } },
  });
  assert.equal(res.ok, true, res.reason);
  assert.equal(res.theme.tokens.card.radiusPx, 18);
  assert.equal(res.theme.tokens.type.font, 'default');
  assert.equal(res.theme.tokens.rail.mode, 'labels');
  assert.equal(res.theme.tokens.background.kind, 'solid');
  assert.equal(res.theme.author, 'Unknown');
});

await check('built-in id collision rejects the pack', () => {
  assert.equal(validateThemeManifest(validManifest({ id: 'default' })).ok, false);
  assert.equal(validateThemeManifest(validManifest({ id: 'retro-arcade' })).ok, false);
});

await check('malformed id rejects the pack', () => {
  assert.equal(validateThemeManifest(validManifest({ id: 'Bad Id!' })).ok, false);
  assert.equal(validateThemeManifest(validManifest({ id: '../escape' })).ok, false);
});

await check('unknown manifest keys are ignored', () => {
  const manifest = validManifest({ evil: '<script>1</script>', css: 'body{display:none}' });
  manifest.tokens.extra = { anything: true };
  const res = validateThemeManifest(manifest);
  assert.equal(res.ok, true, res.reason);
  assert.equal('evil' in res.theme, false);
  assert.equal('extra' in res.theme.tokens, false);
});

await check('gradient with bad stop color rejects the pack', () => {
  const manifest = validManifest();
  manifest.tokens.background.gradient.from = 'blue';
  assert.equal(validateThemeManifest(manifest).ok, false);
});

await check('image background without safe imageAsset rejects the pack', () => {
  const manifest = validManifest();
  manifest.tokens.background = { kind: 'image', imageAsset: '../secret.png', dim: 0 };
  assert.equal(validateThemeManifest(manifest).ok, false);
});

/* --- built-ins + fallback --- */

await check('built-in themes are exactly the four kept packs', () => {
  const ids = BUILTIN_THEMES.map((t) => t.id);
  assert.deepEqual(ids, ['default', 'top-deck', 'consolized', 'dense-grid']);
  assert.deepEqual(REMOVED_BUILTIN_THEME_IDS, [
    'retro-arcade',
    'cinema',
    'paper-light',
    'hero-cinema',
    'tile-lobby',
    'arcade-wheel',
    'showcase',
  ]);
  for (const id of REMOVED_BUILTIN_THEME_IDS) {
    assert.equal(BUILTIN_THEMES.some((t) => t.id === id), false, id);
  }
});

await check('dense-grid keeps its layout with consolized colors', () => {
  const dense = BUILTIN_THEMES.find((t) => t.id === 'dense-grid');
  const consolized = BUILTIN_THEMES.find((t) => t.id === 'consolized');
  assert.deepEqual(dense.tokens.colors, consolized.tokens.colors);
  assert.deepEqual(dense.tokens.background, consolized.tokens.background);
  // Layout/flow stays Dense Grid's own.
  assert.equal(dense.tokens.home.layout, 'grid');
  assert.equal(dense.tokens.section.view, 'list');
  assert.equal(dense.tokens.card.size, 'compact');
  assert.equal(dense.tokens.rail.mode, 'icons');
  assert.equal(dense.tokens.rail.widthPx, 92);
  assert.equal(dense.tokens.backdrop, 'none');
});

await check('removed built-in ids stay reserved for imports and editor saves', () => {
  for (const id of REMOVED_BUILTIN_THEME_IDS) {
    assert.equal(validateThemeManifest(validManifest({ id })).ok, false, id);
  }
  // An editor fork named like a removed built-in gets a suffixed id.
  assert.equal(dedupeThemeId(tmp, 'cinema'), 'cinema-2');
});

await check('unknown theme id resolves to Default tokens', () => {
  assert.equal(resolveTheme(BUILTIN_THEMES, 'no-such-theme').id, 'default');
  assert.equal(resolveTheme(BUILTIN_THEMES, undefined).id, 'default');
  assert.equal(resolveTheme([], 'retro-arcade').id, 'default');
  assert.equal(resolveTheme(BUILTIN_THEMES, 'consolized').id, 'consolized');
});

await check('removed built-in id resolves to Default in main and renderer', () => {
  for (const id of REMOVED_BUILTIN_THEME_IDS) {
    assert.equal(resolveTheme(BUILTIN_THEMES, id).id, 'default', id);
    assert.equal(resolveTvTheme(BUILTIN_THEMES, id).id, 'default', id);
  }
});

await check('Default follows the desktop scheme (v0.5.4 look)', () => {
  const def = BUILTIN_THEMES.find((t) => t.id === 'default');
  assert.equal(tvThemeFollowsDesktop(def), true);
  const vars = tvThemeCssVars(def);
  // Color/font/art-aspect vars omitted: app.css fallbacks to the
  // desktop vars (light/dark, accent, 420/580 art, inherited font)
  // are what paint, as before theme packs.
  for (const key of [
    '--tv-bg', '--tv-surface', '--tv-card', '--tv-text', '--tv-muted',
    '--tv-accent', '--tv-focus-color', '--tv-font', '--tv-card-art-aspect',
  ]) {
    assert.equal(key in vars, false, key);
  }
  // Geometry still matches v0.5.4's fixed values.
  assert.equal(vars['--tv-card-radius'], '18px');
  assert.equal(vars['--tv-card-gap'], '22px');
  assert.equal(vars['--tv-card-width'], '232px');
  assert.equal(vars['--tv-card-wide-width'], '308px');
  assert.equal(vars['--tv-rail-width'], '196px');
  assert.equal(vars['--tv-focus-width'], '4px');
  assert.equal(vars['--tv-focus-glow'], '0.32');
  assert.equal(vars['--tv-focus-scale'], '1.06');
  assert.equal(vars['--tv-font-scale'], '1');
  assert.equal(tvThemeBackground(def), undefined);
  // Renderer fallback tokens are the same Default.
  assert.deepEqual(DEFAULT_TV_TOKENS, def.tokens);
  // An editor draft based on Default (same id, edited tokens)
  // paints its literal colors instead.
  const draft = {
    ...def,
    tokens: {
      ...def.tokens,
      colors: { ...def.tokens.colors, accent: '#ff0000' },
    },
  };
  assert.equal(tvThemeFollowsDesktop(draft), false);
  assert.equal(tvThemeCssVars(draft)['--tv-accent'], '#ff0000');
  // Other built-ins always paint literal token colors.
  const consolized = BUILTIN_THEMES.find((t) => t.id === 'consolized');
  assert.equal(tvThemeFollowsDesktop(consolized), false);
  assert.equal(tvThemeCssVars(consolized)['--tv-bg'], '#0d1117');
});

await check('image sniffing accepts JPEG/PNG/WebP magic only', () => {
  assert.equal(sniffImageType(PNG_BYTES), 'png');
  assert.equal(sniffImageType(JPEG_BYTES), 'jpeg');
  assert.equal(sniffImageType(WEBP_BYTES), 'webp');
  assert.equal(sniffImageType(Buffer.from('<html>not an image</html>')), null);
  assert.equal(sniffImageType(Buffer.alloc(0)), null);
});

/* --- pack parsing --- */

await check('valid pack (manifest only) parses', async () => {
  const pack = writePack('valid.nassautheme', [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(validManifest())) },
  ]);
  const res = await parseThemePack(pack);
  assert.equal(res.ok, true, res.reason);
  assert.equal(res.theme.name, 'Test Theme');
});

await check('pack with PNG background + preview parses with data URLs', async () => {
  const manifest = validManifest();
  manifest.tokens.background = { kind: 'image', imageAsset: 'bg.png', dim: 0.3 };
  manifest.previewAsset = 'preview.jpg';
  const pack = writePack('with-images.nassautheme', [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)) },
    { name: 'bg.png', data: PNG_BYTES },
    { name: 'preview.jpg', data: JPEG_BYTES },
  ]);
  const res = await parseThemePack(pack);
  assert.equal(res.ok, true, res.reason);
  assert.ok(res.background.dataUrl.startsWith('data:image/png;base64,'));
  assert.ok(res.preview.dataUrl.startsWith('data:image/jpeg;base64,'));
});

await check('zip-slip entry name is rejected', async () => {
  const pack = writePack('slip.nassautheme', [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(validManifest())) },
    { name: '../evil.txt', data: Buffer.from('x') },
  ]);
  const res = await parseThemePack(pack);
  assert.equal(res.ok, false);
  assert.match(res.reason, /unsafe/);
});

await check('oversized background image is rejected', async () => {
  const manifest = validManifest();
  manifest.tokens.background = { kind: 'image', imageAsset: 'bg.png', dim: 0 };
  const big = Buffer.concat([PNG_BYTES, Buffer.alloc(3 * 1024 * 1024)]);
  const pack = writePack('big-image.nassautheme', [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)) },
    { name: 'bg.png', data: big },
  ]);
  const res = await parseThemePack(pack);
  assert.equal(res.ok, false);
  assert.match(res.reason, /3 MB/);
});

await check('non-image bytes in an image slot are rejected', async () => {
  const manifest = validManifest();
  manifest.tokens.background = { kind: 'image', imageAsset: 'bg.png', dim: 0 };
  const pack = writePack('fake-image.nassautheme', [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)) },
    { name: 'bg.png', data: Buffer.from('MZ executable bytes, not a png') },
  ]);
  const res = await parseThemePack(pack);
  assert.equal(res.ok, false);
  assert.match(res.reason, /not a JPEG, PNG, or WebP/);
});

await check('missing manifest is rejected', async () => {
  const pack = writePack('no-manifest.nassautheme', [
    { name: 'bg.png', data: PNG_BYTES },
  ]);
  const res = await parseThemePack(pack);
  assert.equal(res.ok, false);
  assert.match(res.reason, /manifest/);
});

await check('more than 8 entries is rejected', async () => {
  const entries = [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(validManifest())) },
  ];
  for (let i = 0; i < 8; i++) entries.push({ name: `extra-${i}.txt`, data: Buffer.from('x') });
  const pack = writePack('many-entries.nassautheme', entries);
  const res = await parseThemePack(pack);
  assert.equal(res.ok, false);
  assert.match(res.reason, /too many files/);
});

await check('oversized manifest is rejected', async () => {
  const manifest = validManifest({ pad: 'x'.repeat(70 * 1024) });
  const pack = writePack('big-manifest.nassautheme', [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)) },
  ]);
  const res = await parseThemePack(pack);
  assert.equal(res.ok, false);
  assert.match(res.reason, /64 KB/);
});

await check('invalid JSON manifest is rejected', async () => {
  const pack = writePack('bad-json.nassautheme', [
    { name: 'manifest.json', data: Buffer.from('{not json') },
  ]);
  const res = await parseThemePack(pack);
  assert.equal(res.ok, false);
  assert.match(res.reason, /not valid JSON/);
});

await check('non-zip file is rejected', async () => {
  const full = path.join(tmp, 'not-a-zip.nassautheme');
  fs.writeFileSync(full, 'plain text');
  const res = await parseThemePack(full);
  assert.equal(res.ok, false);
});

/* --- deep-audit 2026-12-21 L-3/L-6/L-7: pack hardening --- */

await check('pack with directory entries is accepted, dirs skipped (L-7/PoC 10)', async () => {
  const pack = writePack('dir-entry.nassautheme', [
    { name: 'assets/', data: Buffer.alloc(0) },
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(validManifest())) },
  ]);
  const res = await parseThemePack(pack);
  assert.equal(res.ok, true, res.reason);
  assert.equal(res.theme.id, 'test-theme');
});

await check('CRC-corrupt pack entry is rejected (L-7/PoC 13)', async () => {
  const manifest = validManifest();
  manifest.tokens.background = { kind: 'image', imageAsset: 'bg.png', dim: 0 };
  const pack = writePack('crc-corrupt.nassautheme', [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)) },
    { name: 'bg.png', data: PNG_BYTES, crcOverride: 0xdeadbeef },
  ]);
  const res = await parseThemePack(pack);
  assert.equal(res.ok, false);
  assert.match(res.reason, /could not be read/);
});

await check('truncated PNG with valid magic is rejected (L-7/PoC 13)', async () => {
  const manifest = validManifest();
  manifest.tokens.background = { kind: 'image', imageAsset: 'bg.png', dim: 0 };
  const truncated = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(64, 0),
  ]);
  const pack = writePack('truncated-png.nassautheme', [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)) },
    { name: 'bg.png', data: truncated },
  ]);
  const res = await parseThemePack(pack);
  assert.equal(res.ok, false);
  assert.match(res.reason, /corrupt/);
});

await check('high-ratio theme entry is rejected like ROM bombs (L-7/PoC 05)', async () => {
  const manifest = validManifest();
  manifest.tokens.background = { kind: 'image', imageAsset: 'bg.png', dim: 0 };
  const bomb = Buffer.concat([PNG_BYTES, Buffer.alloc(2 * 1024 * 1024, 0)]);
  const pack = writePack('ratio.nassautheme', [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)) },
    { name: 'bg.png', data: bomb, deflate: true },
  ]);
  const res = await parseThemePack(pack);
  assert.equal(res.ok, false);
  assert.match(res.reason, /expands implausibly/);
});

await check('dot-segment and backslash entry names are rejected (L-7)', async () => {
  for (const [file, entryName] of [
    ['dot-seg.nassautheme', 'a/./b.txt'],
    // Backslashes normalize to '/' at listing time, so this is '../evil.txt'.
    ['backslash.nassautheme', '..\\evil.txt'],
  ]) {
    const pack = writePack(file, [
      { name: 'manifest.json', data: Buffer.from(JSON.stringify(validManifest())) },
      { name: entryName, data: Buffer.from('x') },
    ]);
    const res = await parseThemePack(pack);
    assert.equal(res.ok, false, entryName);
    assert.match(res.reason, /unsafe/);
  }
});

/* --- storage round-trip --- */

const userData = path.join(tmp, 'userData');
fs.mkdirSync(userData, { recursive: true });

await check('import stores the pack and listThemes resolves it', async () => {
  const manifest = validManifest();
  manifest.tokens.background = { kind: 'image', imageAsset: 'bg.webp', dim: 0.1 };
  const pack = writePack('import-me.nassautheme', [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)) },
    { name: 'bg.webp', data: WEBP_BYTES },
  ]);
  const imported = await importThemePack(userData, pack);
  assert.equal(imported.ok, true, imported.reason);
  assert.equal(imported.themeId, 'test-theme');

  const themes = listThemes(userData);
  const stored = themes.find((t) => t.id === 'test-theme');
  assert.ok(stored, 'stored theme listed');
  assert.equal(stored.builtin, false);
  assert.ok(stored.backgroundDataUrl.startsWith('data:image/webp;base64,'));
  assert.equal(resolveTheme(themes, 'test-theme').id, 'test-theme');

  const mode = fs.statSync(path.join(userData, 'themes', 'test-theme', 'manifest.json')).mode & 0o777;
  assert.equal(mode, 0o600, `manifest mode ${mode.toString(8)}`);
});

await check('scan folder imports good packs and reports bad ones', async () => {
  const scanDir = path.join(tmp, 'scan');
  fs.mkdirSync(scanDir, { recursive: true });
  const good = validManifest({ id: 'scanned-theme', name: 'Scanned' });
  fs.writeFileSync(
    path.join(scanDir, 'good.nassautheme'),
    buildZip([{ name: 'manifest.json', data: Buffer.from(JSON.stringify(good)) }])
  );
  fs.writeFileSync(path.join(scanDir, 'bad.nassautheme'), 'not a zip');
  fs.writeFileSync(path.join(scanDir, 'ignored.txt'), 'not a pack');
  const results = await scanThemeFolder(userData, scanDir);
  assert.equal(results.length, 2);
  assert.equal(results.find((r) => r.file === 'good.nassautheme').ok, true);
  assert.equal(results.find((r) => r.file === 'bad.nassautheme').ok, false);
  assert.ok(listThemes(userData).some((t) => t.id === 'scanned-theme'));
});

await check('removeTheme removes user packs only', () => {
  assert.equal(removeTheme(userData, 'default').ok, false);
  assert.equal(removeTheme(userData, '../escape').ok, false);
  assert.equal(removeTheme(userData, 'test-theme').ok, true);
  assert.ok(!listThemes(userData).some((t) => t.id === 'test-theme'));
  assert.equal(removeTheme(userData, 'test-theme').ok, false);
});

await check('overwrite removes stale background/preview of a changed kind (L-3)', async () => {
  const dir = path.join(userData, 'themes', 'test-theme');
  const withPng = validManifest();
  withPng.tokens.background = { kind: 'image', imageAsset: 'bg.png', dim: 0 };
  withPng.previewAsset = 'preview.png';
  await importThemePack(userData, writePack('stale-1.nassautheme', [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(withPng)) },
    { name: 'bg.png', data: PNG_BYTES },
    { name: 'preview.png', data: PNG_BYTES },
  ]));
  assert.ok(fs.existsSync(path.join(dir, 'background.png')));
  assert.ok(fs.existsSync(path.join(dir, 'preview.png')));

  const withJpeg = validManifest();
  withJpeg.tokens.background = { kind: 'image', imageAsset: 'bg.jpg', dim: 0 };
  await importThemePack(userData, writePack('stale-2.nassautheme', [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(withJpeg)) },
    { name: 'bg.jpg', data: JPEG_BYTES },
  ]));
  assert.ok(fs.existsSync(path.join(dir, 'background.jpg')));
  assert.ok(!fs.existsSync(path.join(dir, 'background.png')), 'stale png removed');
  assert.ok(!fs.existsSync(path.join(dir, 'preview.png')), 'stale preview removed');

  await importThemePack(userData, writePack('stale-3.nassautheme', [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(validManifest())) },
  ]));
  assert.ok(!fs.existsSync(path.join(dir, 'background.jpg')), 'image-less overwrite clears bg');
  removeTheme(userData, 'test-theme');
});

await check('scan caps attempted packs at 64 and reports skips (L-3)', async () => {
  const scanDir = path.join(tmp, 'scan-cap');
  fs.mkdirSync(scanDir, { recursive: true });
  for (let i = 0; i < MAX_THEME_SCAN_PACKS + 6; i++) {
    const manifest = validManifest({ id: `cap-theme-${i}`, name: `Cap ${i}` });
    fs.writeFileSync(
      path.join(scanDir, `pack-${String(i).padStart(3, '0')}.nassautheme`),
      buildZip([{ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)) }])
    );
  }
  const capUserData = path.join(tmp, 'cap-userData');
  const results = await scanThemeFolder(capUserData, scanDir);
  const ok = results.filter((r) => r.ok);
  const skipped = results.filter((r) => !r.ok && /scan limit/.test(r.reason ?? ''));
  assert.equal(ok.length, MAX_THEME_SCAN_PACKS);
  assert.equal(skipped.length, 6);
});

await check('themes-folder quota refuses imports past 256 MiB (L-3)', async () => {
  const quotaUserData = path.join(tmp, 'quota-userData');
  const fillerDir = path.join(quotaUserData, 'themes', 'filler-theme');
  fs.mkdirSync(fillerDir, { recursive: true });
  // Sparse file: stat size counts toward usage without writing 256 MiB.
  const fd = fs.openSync(path.join(fillerDir, 'background.png'), 'w');
  fs.ftruncateSync(fd, MAX_THEMES_TOTAL_BYTES);
  fs.closeSync(fd);
  assert.ok(themesFolderUsageBytes(quotaUserData) >= MAX_THEMES_TOTAL_BYTES);

  const pack = writePack('quota.nassautheme', [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(validManifest())) },
  ]);
  const refused = await importThemePack(quotaUserData, pack);
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /full/);

  // Overwriting the filler theme itself frees its bytes: allowed.
  const fillerManifest = validManifest({ id: 'filler-theme', name: 'Filler' });
  const overwrite = await importThemePack(quotaUserData, writePack('quota-2.nassautheme', [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(fillerManifest)) },
  ]));
  assert.equal(overwrite.ok, true, overwrite.reason);
  assert.ok(!fs.existsSync(path.join(fillerDir, 'background.png')));
});

await check('symlinked theme dir is rejected for write and remove (L-6)', async () => {
  const outside = path.join(tmp, 'outside-theme');
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'keep.txt'), 'keep');
  const linkUserData = path.join(tmp, 'link-userData');
  fs.mkdirSync(path.join(linkUserData, 'themes'), { recursive: true });
  fs.symlinkSync(outside, path.join(linkUserData, 'themes', 'test-theme'));

  const pack = writePack('link.nassautheme', [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(validManifest())) },
  ]);
  const imported = await importThemePack(linkUserData, pack);
  assert.equal(imported.ok, false);
  assert.ok(!fs.existsSync(path.join(outside, 'manifest.json')), 'no write through link');

  const removed = removeTheme(linkUserData, 'test-theme');
  assert.equal(removed.ok, false);
  assert.equal(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf-8'), 'keep');

  // A planted symlink also reserves the id for custom saves.
  assert.equal(dedupeThemeId(linkUserData, 'test-theme'), 'test-theme-2');
});

await check('symlinked stored image/manifest are never read (L-6)', async () => {
  const manifest = validManifest();
  manifest.tokens.background = { kind: 'image', imageAsset: 'bg.png', dim: 0 };
  const pack = writePack('link-image.nassautheme', [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)) },
    { name: 'bg.png', data: PNG_BYTES },
  ]);
  await importThemePack(userData, pack);
  const dir = path.join(userData, 'themes', 'test-theme');
  const outsidePng = path.join(tmp, 'outside.png');
  fs.writeFileSync(outsidePng, PNG_BYTES);
  fs.rmSync(path.join(dir, 'background.png'));
  fs.symlinkSync(outsidePng, path.join(dir, 'background.png'));
  const stored = listThemes(userData).find((t) => t.id === 'test-theme');
  assert.ok(stored, 'theme still listed');
  assert.equal(stored.backgroundDataUrl, undefined, 'symlinked bg not served');
  removeTheme(userData, 'test-theme');
});

/* --- state validation for display.tvThemeId --- */

await check('state validation keeps pattern-valid tvThemeId, drops others', () => {
  const base = { tabs: [{ id: 't1', name: 'Games', kind: 'library' }], items: [] };
  const kept = validateState({ ...base, display: { tvThemeId: 'my-custom-theme' } });
  assert.equal(kept.display.tvThemeId, 'my-custom-theme');
  const keptBuiltin = validateState({ ...base, display: { tvThemeId: 'consolized' } });
  assert.equal(keptBuiltin.display.tvThemeId, 'consolized');
  const dropped = validateState({ ...base, display: { tvThemeId: 'Bad Id!!' } });
  assert.equal(dropped.display.tvThemeId, undefined);
  const traversal = validateState({ ...base, display: { tvThemeId: '../etc' } });
  assert.equal(traversal.display.tvThemeId, undefined);
});

await check('state validation migrates removed built-in tvThemeId to Default', () => {
  const base = { tabs: [{ id: 't1', name: 'Games', kind: 'library' }], items: [] };
  for (const id of REMOVED_BUILTIN_THEME_IDS) {
    const migrated = validateState({ ...base, display: { tvThemeId: id } });
    assert.equal(migrated.display.tvThemeId, 'default', id);
  }
});

fs.rmSync(tmp, { recursive: true, force: true });

/* --- round 2: layout tokens --- */

await check('round-1 manifest (no layout fields) imports with layout defaults', () => {
  const res = validateThemeManifest(validManifest());
  assert.equal(res.ok, true, res.reason);
  assert.equal(res.theme.tokens.card.size, 'standard');
  assert.equal(res.theme.tokens.rail.position, 'left');
  assert.equal(res.theme.tokens.home.layout, 'rows');
  assert.equal(res.theme.tokens.section.view, 'grid');
  assert.equal(res.theme.tokens.backdrop, 'none');
  assert.equal(res.theme.tokens.attract, 'none');
});

await check('round-2 layout tokens validate and round-trip', () => {
  const manifest = validManifest();
  manifest.tokens.card.size = 'large';
  manifest.tokens.rail.position = 'top';
  manifest.tokens.home = { layout: 'hero' };
  manifest.tokens.section = { view: 'list' };
  manifest.tokens.backdrop = 'focused';
  const res = validateThemeManifest(manifest);
  assert.equal(res.ok, true, res.reason);
  assert.equal(res.theme.tokens.card.size, 'large');
  assert.equal(res.theme.tokens.rail.position, 'top');
  assert.equal(res.theme.tokens.home.layout, 'hero');
  assert.equal(res.theme.tokens.section.view, 'list');
  assert.equal(res.theme.tokens.backdrop, 'focused');
});

await check('unknown layout enum values reject the pack', () => {
  for (const mutate of [
    (m) => { m.tokens.card.size = 'huge'; },
    (m) => { m.tokens.rail.position = 'bottom'; },
    (m) => { m.tokens.home = { layout: 'carousel' }; },
    (m) => { m.tokens.section = { view: 'tiles' }; },
    (m) => { m.tokens.backdrop = 'wallpaper'; },
    (m) => { m.tokens.attract = 'screensaver'; },
    (m) => { m.tokens.home = { layout: 42 }; },
  ]) {
    const manifest = validManifest();
    mutate(manifest);
    assert.equal(validateThemeManifest(manifest).ok, false);
  }
});

await check('kept built-ins carry their layouts', () => {
  const topDeck = BUILTIN_THEMES.find((t) => t.id === 'top-deck');
  assert.equal(topDeck.tokens.rail.position, 'top');
  assert.equal(topDeck.tokens.home.layout, 'rows');
  assert.equal(topDeck.tokens.card.size, 'standard');
  const consolized = BUILTIN_THEMES.find((t) => t.id === 'consolized');
  assert.equal(consolized.tokens.rail.position, 'top');
  assert.equal(consolized.tokens.home.layout, 'rows');
  assert.equal(consolized.tokens.backdrop, 'focused');
  const dense = BUILTIN_THEMES.find((t) => t.id === 'dense-grid');
  assert.equal(dense.tokens.home.layout, 'grid');
  assert.equal(dense.tokens.card.size, 'compact');
  assert.equal(dense.tokens.section.view, 'list');
});

await check('imported packs may still use hero/tiles/wheel/attract layouts', () => {
  // Those layouts lost their built-ins but stay valid pack values,
  // so user packs and editor forks using them keep working.
  for (const layout of ['hero', 'tiles', 'wheel']) {
    const manifest = validManifest();
    manifest.tokens.home = { layout };
    manifest.tokens.attract = 'showcase';
    const res = validateThemeManifest(manifest);
    assert.equal(res.ok, true, `${layout}: ${res.reason ?? ''}`);
    assert.equal(res.theme.tokens.home.layout, layout);
    assert.equal(res.theme.tokens.attract, 'showcase');
  }
});

await check('Default keeps the round-1 layout', () => {
  for (const id of ['default']) {
    const theme = BUILTIN_THEMES.find((t) => t.id === id);
    assert.equal(theme.tokens.rail.position, 'left', id);
    assert.equal(theme.tokens.home.layout, 'rows', id);
    assert.equal(theme.tokens.card.size, 'standard', id);
    assert.equal(theme.tokens.section.view, 'grid', id);
    assert.equal(theme.tokens.backdrop, 'none', id);
    assert.equal(theme.tokens.attract, 'none', id);
  }
});

await check('round-1 user pack files still parse (backward compat)', async () => {
  const packDir = '/home/hatch/workspace/proactivity/nassau-theme-packs-2026-12-21/packs';
  if (!fs.existsSync(packDir)) return; // fixture dir is workspace-local
  for (const name of ['blueprint.nassautheme', 'ember-hearth.nassautheme', 'synthwave-drive.nassautheme']) {
    const res = await parseThemePack(path.join(packDir, name));
    assert.equal(res.ok, true, `${name}: ${res.reason ?? ''}`);
    assert.equal(res.theme.tokens.home.layout, 'rows', name);
    assert.equal(res.theme.tokens.rail.position, 'left', name);
  }
});

/* --- theme editor: chroma tokens --- */

await check('chroma tokens validate and round-trip', () => {
  const manifest = validManifest();
  manifest.tokens.chroma = { mode: 'variant', variant: 'violet', speed: 3 };
  const res = validateThemeManifest(manifest);
  assert.equal(res.ok, true, res.reason);
  assert.deepEqual(res.theme.tokens.chroma, { mode: 'variant', variant: 'violet', speed: 3 });
});

await check('pack without chroma validates with no chroma field (backward compat)', () => {
  const res = validateThemeManifest(validManifest());
  assert.equal(res.ok, true, res.reason);
  assert.equal(res.theme.tokens.chroma, undefined);
});

await check('unknown chroma mode or variant rejects the pack', () => {
  const badMode = validManifest();
  badMode.tokens.chroma = { mode: 'rainbow' };
  assert.equal(validateThemeManifest(badMode).ok, false);
  const badVariant = validManifest();
  badVariant.tokens.chroma = { mode: 'variant', variant: 'neon' };
  assert.equal(validateThemeManifest(badVariant).ok, false);
  const notObject = validManifest();
  notObject.tokens.chroma = 'animated';
  assert.equal(validateThemeManifest(notObject).ok, false);
});

await check('chroma speed is clamped and rounded; non-number rejects', () => {
  const fast = validManifest();
  fast.tokens.chroma = { mode: 'animated', speed: 99 };
  assert.equal(validateThemeManifest(fast).theme.tokens.chroma.speed, 3);
  const off = validManifest();
  off.tokens.chroma = { mode: 'animated', speed: -2 };
  assert.equal(validateThemeManifest(off).theme.tokens.chroma.speed, 0);
  const frac = validManifest();
  frac.tokens.chroma = { mode: 'animated', speed: 2.6 };
  assert.equal(validateThemeManifest(frac).theme.tokens.chroma.speed, 3);
  const junk = validManifest();
  junk.tokens.chroma = { mode: 'animated', speed: 'fast' };
  assert.equal(validateThemeManifest(junk).ok, false);
});

/* --- theme editor: save-custom --- */

const editorTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nassau-editor-test-'));
const editorUserData = path.join(editorTmp, 'userData');
fs.mkdirSync(editorUserData, { recursive: true });

const editorTokens = () => ({
  colors: { ...VALID_COLORS },
  card: { radiusPx: 14, gapScale: 1, shadow: 'soft', artAspect: '3/4', size: 'standard' },
  type: { font: 'default', scale: 1 },
  background: { kind: 'gradient', gradient: { from: '#0d1117', to: '#10233a', angle: 160 }, dim: 0.1 },
  rail: { mode: 'labels', widthPx: 196, position: 'top' },
  focus: { widthPx: 4, glow: 0.45, scale: 1.07 },
  home: { layout: 'rows' },
  section: { view: 'grid' },
  backdrop: 'focused',
  attract: 'none',
  chroma: { mode: 'animated', variant: 'spectrum', speed: 2 },
});

await check('slugifyThemeId produces safe ids', () => {
  assert.equal(slugifyThemeId('My Cool Theme!'), 'my-cool-theme');
  assert.equal(slugifyThemeId('  Consolized Custom  '), 'consolized-custom');
  assert.equal(slugifyThemeId('!!!'), 'custom-theme');
  assert.equal(slugifyThemeId('Thème'), 'theme');
  assert.ok(slugifyThemeId('x'.repeat(200)).length <= 56);
});

await check('saveCustomTheme stores a validated new theme', () => {
  const res = saveCustomTheme(editorUserData, 'Consolized Custom', editorTokens());
  assert.equal(res.ok, true, res.reason);
  assert.equal(res.themeId, 'consolized-custom');
  const stored = listThemes(editorUserData).find((t) => t.id === 'consolized-custom');
  assert.ok(stored, 'saved theme listed');
  assert.equal(stored.builtin, false);
  assert.equal(stored.author, 'You');
  assert.equal(stored.tokens.chroma.mode, 'animated');
  const mode = fs.statSync(
    path.join(editorUserData, 'themes', 'consolized-custom', 'manifest.json')
  ).mode & 0o777;
  assert.equal(mode, 0o600, `manifest mode ${mode.toString(8)}`);
});

await check('saveCustomTheme dedupes ids instead of overwriting', () => {
  const second = saveCustomTheme(editorUserData, 'Consolized Custom', editorTokens());
  assert.equal(second.ok, true, second.reason);
  assert.equal(second.themeId, 'consolized-custom-2');
  const third = saveCustomTheme(editorUserData, 'Consolized Custom', editorTokens());
  assert.equal(third.themeId, 'consolized-custom-3');
  assert.equal(dedupeThemeId(editorUserData, 'consolized-custom'), 'consolized-custom-4');
});

await check('saving over a built-in name forks to a new id', () => {
  const res = saveCustomTheme(editorUserData, 'Default', editorTokens());
  assert.equal(res.ok, true, res.reason);
  assert.equal(res.themeId, 'default-2');
  const consolized = saveCustomTheme(editorUserData, 'Consolized', editorTokens());
  assert.equal(consolized.themeId, 'consolized-2');
  const builtin = listThemes(editorUserData).find((t) => t.id === 'default');
  assert.equal(builtin.builtin, true);
  assert.equal(builtin.tokens.colors.accent, '#e95420');
});

await check('saveCustomTheme rejects bad hex and writes nothing', () => {
  const tokens = editorTokens();
  tokens.colors.accent = 'red';
  const before = fs.readdirSync(path.join(editorUserData, 'themes')).length;
  const res = saveCustomTheme(editorUserData, 'Bad Hex Theme', tokens);
  assert.equal(res.ok, false);
  assert.match(res.reason, /accent/);
  assert.equal(fs.readdirSync(path.join(editorUserData, 'themes')).length, before);
  assert.ok(!fs.existsSync(path.join(editorUserData, 'themes', 'bad-hex-theme')));
});

await check('saveCustomTheme rejects empty names, junk tokens, image backgrounds', () => {
  assert.equal(saveCustomTheme(editorUserData, '   ', editorTokens()).ok, false);
  assert.equal(saveCustomTheme(editorUserData, 42, editorTokens()).ok, false);
  assert.equal(saveCustomTheme(editorUserData, 'No Tokens', null).ok, false);
  const image = editorTokens();
  image.background = { kind: 'image', imageAsset: 'bg.png', dim: 0 };
  const res = saveCustomTheme(editorUserData, 'Image Theme', image);
  assert.equal(res.ok, false);
  assert.match(res.reason, /image background/);
});

await check('saveCustomTheme clamps out-of-range numbers like pack import', () => {
  const tokens = editorTokens();
  tokens.background.dim = 5;
  tokens.background.gradient.angle = 999;
  tokens.chroma = { mode: 'animated', speed: 42 };
  const res = saveCustomTheme(editorUserData, 'Clamped Theme', tokens);
  assert.equal(res.ok, true, res.reason);
  const stored = listThemes(editorUserData).find((t) => t.id === 'clamped-theme');
  assert.equal(stored.tokens.background.dim, 0.85);
  assert.equal(stored.tokens.background.gradient.angle, 360);
  assert.equal(stored.tokens.chroma.speed, 3);
});

fs.rmSync(editorTmp, { recursive: true, force: true });

/* --- theme editor: color helpers --- */

await check('hex <-> HSV round-trips primary and theme colors', () => {
  for (const hex of ['#ff0000', '#00ff00', '#0000ff', '#38bdf8', '#e95420', '#0d1117', '#f3f3f5']) {
    assert.equal(hsvToHex(hexToHsv(hex)), hex, hex);
  }
  assert.deepEqual(hexToHsv('#ff0000'), { h: 0, s: 100, v: 100 });
  assert.equal(hsvToHex({ h: 360, s: 100, v: 100 }), '#ff0000');
  assert.equal(isHexColor('#38bdf8'), true);
  assert.equal(isHexColor('red'), false);
});

await check('editor swatches, gradient presets, and chroma variants are curated', () => {
  assert.equal(COLOR_SWATCHES.length, 24);
  assert.ok(COLOR_SWATCHES.every((hex) => isHexColor(hex)));
  assert.equal(GRADIENT_PRESETS.length, 9);
  const deepNavy = GRADIENT_PRESETS.find((p) => p.id === 'deep-navy');
  const consolized = BUILTIN_THEMES.find((t) => t.id === 'consolized');
  assert.deepEqual(
    { from: deepNavy.from, to: deepNavy.to, angle: deepNavy.angle },
    consolized.tokens.background.gradient
  );
  assert.equal(CHROMA_VARIANT_DEFS.length, 7);
  assert.ok(CHROMA_VARIANT_DEFS.every((def) => isHexColor(def.accent)));
  assert.equal(chromaDuration(1), '14s');
  assert.equal(chromaDuration(2), '7s');
  assert.equal(chromaDuration(3), '3s');
  assert.equal(chromaDuration(undefined), '7s');
});

/* --- theme editor: navigation + IPC wiring --- */

await check('Back from the theme editor closes the editor, not home', () => {
  const action = tvBackAction(
    { screen: { kind: 'theme-editor' }, optionsOpen: false, connectOpen: false },
    null
  );
  assert.equal(action, 'close-theme-editor');
});

await check('IPC exactness: 65 invoke handlers incl. the two theme channels', () => {
  const main = fs.readFileSync(
    path.join(process.cwd(), 'electron/main.ts'),
    'utf-8'
  );
  const preload = fs.readFileSync(
    path.join(process.cwd(), 'electron/preload.ts'),
    'utf-8'
  );
  const handlers = main.match(/handle(?:Main|Player)\(\s*'nassau:/g) ?? [];
  assert.equal(handlers.length, 65, `handler count ${handlers.length}`);
  for (const channel of [
    'nassau:themes-save-custom',
    'nassau:themes-open-folder',
    'nassau:get-encryption-status',
    'nassau:preview-start',
    'nassau:capture-snapshot',
  ]) {
    assert.ok(main.includes(`'${channel}'`), `${channel} in main`);
    assert.ok(preload.includes(`'${channel}'`), `${channel} in preload`);
  }
});

console.log(`\n${passed} theme checks passed.`);
