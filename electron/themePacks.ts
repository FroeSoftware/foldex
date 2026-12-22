import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  cleanDisplayText,
  ensurePrivateDir,
  readFileWithinCapSync,
  writePrivateFileSync,
} from './security';
import {
  isSafeZipEntryName,
  listZipEntries,
  readZipEntryData,
  zipEntryRatioExceeded,
  ZipError,
} from './zipRom';
import { dimensionsWithinCaps, parseImageDimensions } from './webCover';

/**
 * TV theme packs (.nassautheme): token-only themes for the TV (10-foot) UI.
 *
 * A pack is a zip holding manifest.json plus optional background/preview
 * images. The manifest is validated against a strict allowlist: colors
 * must be #rrggbb, numbers are clamped to sane ranges, enums must match
 * exactly, and strings are length-capped with control/bidi characters
 * stripped. Validated values only ever map to CSS custom properties in
 * the renderer — a pack cannot carry CSS, HTML, or script into the app.
 *
 * Validation policy (also asserted in tests/themes.test.mjs):
 * - An invalid required color (any of the seven palette colors, a
 *   gradient stop, or a solid background color) rejects the pack.
 * - Out-of-range numbers are clamped; a non-number where a number
 *   belongs rejects the pack.
 * - An unknown enum value (font, shadow, art aspect, background kind,
 *   rail mode) rejects the pack; a missing optional field falls back
 *   to the Default theme's value.
 * - Unknown manifest keys are ignored.
 */

export interface TvThemeTokens {
  colors: {
    bg: string;
    surface: string;
    card: string;
    text: string;
    muted: string;
    accent: string;
    focus: string;
  };
  card: {
    radiusPx: number;
    gapScale: number;
    shadow: 'none' | 'soft' | 'glow';
    artAspect: '3/4' | '16/9' | '1/1';
    /** Round 2: card footprint preset. Missing in round-1 packs. */
    size: 'compact' | 'standard' | 'large';
  };
  type: {
    font: 'default' | 'serif' | 'mono' | 'condensed' | 'rounded';
    scale: number;
  };
  background: {
    kind: 'solid' | 'gradient' | 'image';
    color?: string;
    gradient?: { from: string; to: string; angle: number };
    imageAsset?: string;
    dim: number; // 0..0.85
  };
  rail: {
    mode: 'labels' | 'icons';
    widthPx: number;
    /** Round 2: left column (round 1) or horizontal top bar. */
    position: 'left' | 'top';
  };
  focus: {
    widthPx: number;
    glow: number; // 0..1
    scale: number;
  };
  /** Round 2: home-screen flow. Missing in round-1 packs. */
  home: {
    layout: 'rows' | 'grid' | 'hero' | 'tiles' | 'wheel';
  };
  /** Round 2: section-screen item presentation. */
  section: {
    view: 'grid' | 'list';
  };
  /** Round 2: focused card art as a dimmed full-screen backdrop. */
  backdrop: 'none' | 'focused';
  /** Round 2 exploration: idle attract/showcase state. */
  attract: 'none' | 'showcase';
  /**
   * Theme editor: accent + focus-ring chroma treatment. Optional —
   * packs without it render exactly as before (static accent/focus
   * colors). `variant` names a curated accent+gradient combo the
   * renderer applies; `animated` cycles the accent hue in CSS at
   * `speed` (0 = off, 1 = slow, 2 = medium, 3 = fast).
   */
  chroma?: {
    mode: 'static' | 'variant' | 'animated';
    variant?: ChromaVariant;
    speed?: number;
  };
}

export type ChromaVariant =
  | 'spectrum'
  | 'violet'
  | 'cyan'
  | 'emerald'
  | 'rose'
  | 'amber'
  | 'sunset';

export const CHROMA_VARIANTS: readonly ChromaVariant[] = [
  'spectrum',
  'violet',
  'cyan',
  'emerald',
  'rose',
  'amber',
  'sunset',
];

export interface ValidatedTheme {
  id: string;
  name: string;
  author: string;
  version: string;
  tokens: TvThemeTokens;
  /** Entry name of the optional preview image inside the pack. */
  previewAsset?: string;
}

export interface TvThemeInfo extends ValidatedTheme {
  builtin: boolean;
  backgroundDataUrl?: string;
  previewDataUrl?: string;
}

export type ThemeValidation =
  | { ok: true; theme: ValidatedTheme }
  | { ok: false; reason: string };

export interface ThemeImportResult {
  ok: boolean;
  themeId?: string;
  name?: string;
  reason?: string;
  canceled?: boolean;
}

export interface ThemeScanEntryResult {
  file: string;
  ok: boolean;
  themeId?: string;
  name?: string;
  reason?: string;
}

const DEFAULT_THEME_ID = 'default';

const THEME_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_THEME_IMAGE_BYTES = 3 * 1024 * 1024;
const MAX_THEME_ENTRIES = 8;
const MAX_THEME_TOTAL_BYTES = 8 * 1024 * 1024;
/** Packs attempted per folder scan; the rest are reported as skips (L-3). */
export const MAX_THEME_SCAN_PACKS = 64;
/** Aggregate quota for the installed-themes folder (L-3). */
export const MAX_THEMES_TOTAL_BYTES = 256 * 1024 * 1024;

/* --- Built-in themes --- */

const DEFAULT_TOKENS: TvThemeTokens = {
  colors: {
    bg: '#1c1c1e',
    surface: '#242427',
    card: '#2e2e32',
    text: '#f3f3f5',
    muted: '#b4b4be',
    accent: '#e95420',
    focus: '#e95420',
  },
  card: { radiusPx: 18, gapScale: 1, shadow: 'none', artAspect: '3/4', size: 'standard' },
  type: { font: 'default', scale: 1 },
  background: { kind: 'solid', color: '#1c1c1e', dim: 0 },
  rail: { mode: 'labels', widthPx: 196, position: 'left' },
  focus: { widthPx: 4, glow: 0.32, scale: 1.06 },
  home: { layout: 'rows' },
  section: { view: 'grid' },
  backdrop: 'none',
  attract: 'none',
};

export const BUILTIN_THEMES: TvThemeInfo[] = [
  {
    id: 'default',
    name: 'Default',
    author: 'Nassau',
    version: '1',
    builtin: true,
    tokens: DEFAULT_TOKENS,
  },
  {
    id: 'retro-arcade',
    name: 'Retro Arcade',
    author: 'Nassau',
    version: '1',
    builtin: true,
    tokens: {
      colors: {
        bg: '#12061f',
        surface: '#1e0b33',
        card: '#241040',
        text: '#f5e9ff',
        muted: '#b79ce0',
        accent: '#ff2ea6',
        focus: '#00e5ff',
      },
      card: { radiusPx: 6, gapScale: 0.8, shadow: 'glow', artAspect: '3/4', size: 'standard' },
      type: { font: 'condensed', scale: 1.05 },
      background: {
        kind: 'gradient',
        gradient: { from: '#12061f', to: '#2a0a3a', angle: 135 },
        dim: 0,
      },
      rail: { mode: 'labels', widthPx: 196, position: 'left' },
      focus: { widthPx: 5, glow: 1, scale: 1.08 },
      home: { layout: 'rows' },
      section: { view: 'grid' },
      backdrop: 'none',
      attract: 'none',
    },
  },
  {
    id: 'cinema',
    name: 'Cinema',
    author: 'Nassau',
    version: '1',
    builtin: true,
    tokens: {
      colors: {
        bg: '#0a0a0c',
        surface: '#121214',
        card: '#17171a',
        text: '#ece7dd',
        muted: '#9a958a',
        accent: '#c9a35c',
        focus: '#c9a35c',
      },
      card: { radiusPx: 22, gapScale: 1.15, shadow: 'soft', artAspect: '16/9', size: 'standard' },
      type: { font: 'serif', scale: 1 },
      background: { kind: 'solid', color: '#0a0a0c', dim: 0 },
      rail: { mode: 'labels', widthPx: 210, position: 'left' },
      focus: { widthPx: 3, glow: 0.3, scale: 1.03 },
      home: { layout: 'rows' },
      section: { view: 'grid' },
      backdrop: 'none',
      attract: 'none',
    },
  },
  {
    id: 'paper-light',
    name: 'Paper Light',
    author: 'Nassau',
    version: '1',
    builtin: true,
    tokens: {
      colors: {
        bg: '#f4f1ea',
        surface: '#ffffff',
        card: '#ffffff',
        text: '#1c1a17',
        muted: '#6b665c',
        accent: '#b3541e',
        focus: '#b3541e',
      },
      card: { radiusPx: 14, gapScale: 1, shadow: 'soft', artAspect: '1/1', size: 'standard' },
      type: { font: 'rounded', scale: 1 },
      background: { kind: 'solid', color: '#f4f1ea', dim: 0 },
      rail: { mode: 'icons', widthPx: 92, position: 'left' },
      focus: { widthPx: 4, glow: 0.25, scale: 1.05 },
      home: { layout: 'rows' },
      section: { view: 'grid' },
      backdrop: 'none',
      attract: 'none',
    },
  },
  {
    id: 'top-deck',
    name: 'Top Deck',
    author: 'Nassau',
    version: '1',
    builtin: true,
    tokens: {
      colors: {
        bg: '#101820',
        surface: '#18222e',
        card: '#1f2c3c',
        text: '#eef4fb',
        muted: '#9db4cc',
        accent: '#38bdf8',
        focus: '#38bdf8',
      },
      card: { radiusPx: 16, gapScale: 1, shadow: 'soft', artAspect: '3/4', size: 'standard' },
      type: { font: 'default', scale: 1 },
      background: {
        kind: 'gradient',
        gradient: { from: '#101820', to: '#0a2e3f', angle: 160 },
        dim: 0,
      },
      rail: { mode: 'labels', widthPx: 196, position: 'top' },
      focus: { widthPx: 4, glow: 0.4, scale: 1.06 },
      home: { layout: 'rows' },
      section: { view: 'grid' },
      backdrop: 'none',
      attract: 'none',
    },
  },
  {
    /* Round 3: the consolized browse/detail presentation. Top
       rail, portrait covers at moderate size (7 visible in the
       browse row), focused backdrop art. */
    id: 'consolized',
    name: 'Consolized',
    author: 'Nassau',
    version: '1',
    builtin: true,
    tokens: {
      colors: {
        bg: '#0d1117',
        surface: '#161c26',
        card: '#1d2635',
        text: '#f2f6fc',
        muted: '#9db2c9',
        accent: '#38bdf8',
        focus: '#38bdf8',
      },
      card: { radiusPx: 14, gapScale: 1, shadow: 'soft', artAspect: '3/4', size: 'standard' },
      type: { font: 'default', scale: 1 },
      background: {
        kind: 'gradient',
        gradient: { from: '#0d1117', to: '#10233a', angle: 160 },
        dim: 0,
      },
      rail: { mode: 'labels', widthPx: 196, position: 'top' },
      focus: { widthPx: 4, glow: 0.45, scale: 1.07 },
      home: { layout: 'rows' },
      section: { view: 'grid' },
      backdrop: 'focused',
      attract: 'none',
    },
  },
  {
    id: 'hero-cinema',
    name: 'Hero Cinema',
    author: 'Nassau',
    version: '1',
    builtin: true,
    tokens: {
      colors: {
        bg: '#08080a',
        surface: '#101013',
        card: '#151518',
        text: '#f0ead9',
        muted: '#a39a86',
        accent: '#d4af5f',
        focus: '#d4af5f',
      },
      card: { radiusPx: 20, gapScale: 1.2, shadow: 'soft', artAspect: '16/9', size: 'large' },
      type: { font: 'serif', scale: 1.05 },
      background: { kind: 'solid', color: '#08080a', dim: 0 },
      rail: { mode: 'labels', widthPx: 210, position: 'left' },
      focus: { widthPx: 3, glow: 0.35, scale: 1.04 },
      home: { layout: 'hero' },
      section: { view: 'grid' },
      backdrop: 'focused',
      attract: 'none',
    },
  },
  {
    id: 'dense-grid',
    name: 'Dense Grid',
    author: 'Nassau',
    version: '1',
    builtin: true,
    tokens: {
      colors: {
        bg: '#0d1410',
        surface: '#14201a',
        card: '#1a2a21',
        text: '#e9f5ec',
        muted: '#93b39d',
        accent: '#4ade80',
        focus: '#4ade80',
      },
      card: { radiusPx: 10, gapScale: 0.7, shadow: 'none', artAspect: '3/4', size: 'compact' },
      type: { font: 'condensed', scale: 0.95 },
      background: { kind: 'solid', color: '#0d1410', dim: 0 },
      rail: { mode: 'icons', widthPx: 92, position: 'left' },
      focus: { widthPx: 4, glow: 0.5, scale: 1.07 },
      home: { layout: 'grid' },
      section: { view: 'list' },
      backdrop: 'none',
      attract: 'none',
    },
  },
  {
    id: 'tile-lobby',
    name: 'Tile Lobby',
    author: 'Nassau',
    version: '1',
    builtin: true,
    tokens: {
      colors: {
        bg: '#14161c',
        surface: '#1d2029',
        card: '#262a36',
        text: '#f2f4fa',
        muted: '#a7aec2',
        accent: '#7c6cff',
        focus: '#7c6cff',
      },
      card: { radiusPx: 24, gapScale: 1.1, shadow: 'soft', artAspect: '16/9', size: 'standard' },
      type: { font: 'rounded', scale: 1.05 },
      background: {
        kind: 'gradient',
        gradient: { from: '#14161c', to: '#241a3d', angle: 150 },
        dim: 0,
      },
      rail: { mode: 'labels', widthPx: 196, position: 'left' },
      focus: { widthPx: 4, glow: 0.45, scale: 1.05 },
      home: { layout: 'tiles' },
      section: { view: 'grid' },
      backdrop: 'none',
      attract: 'none',
    },
  },
  {
    id: 'arcade-wheel',
    name: 'Arcade Wheel',
    author: 'Nassau',
    version: '1',
    builtin: true,
    tokens: {
      colors: {
        bg: '#160a24',
        surface: '#221036',
        card: '#2c1445',
        text: '#f7ecff',
        muted: '#c3a3e8',
        accent: '#ff2ea6',
        focus: '#00e5ff',
      },
      card: { radiusPx: 12, gapScale: 0.9, shadow: 'glow', artAspect: '3/4', size: 'standard' },
      type: { font: 'condensed', scale: 1.05 },
      background: {
        kind: 'gradient',
        gradient: { from: '#160a24', to: '#3a0a2e', angle: 135 },
        dim: 0,
      },
      rail: { mode: 'labels', widthPx: 196, position: 'top' },
      focus: { widthPx: 5, glow: 1, scale: 1.08 },
      home: { layout: 'wheel' },
      section: { view: 'grid' },
      backdrop: 'focused',
      attract: 'none',
    },
  },
  {
    id: 'showcase',
    name: 'Showcase',
    author: 'Nassau',
    version: '1',
    builtin: true,
    tokens: {
      colors: {
        bg: '#0a0d12',
        surface: '#11161e',
        card: '#171e29',
        text: '#eef3fa',
        muted: '#9db0c4',
        accent: '#f5b942',
        focus: '#f5b942',
      },
      card: { radiusPx: 18, gapScale: 1.1, shadow: 'soft', artAspect: '16/9', size: 'large' },
      type: { font: 'default', scale: 1 },
      background: { kind: 'solid', color: '#0a0d12', dim: 0 },
      rail: { mode: 'labels', widthPx: 196, position: 'left' },
      focus: { widthPx: 4, glow: 0.4, scale: 1.05 },
      home: { layout: 'hero' },
      section: { view: 'grid' },
      backdrop: 'focused',
      attract: 'showcase',
    },
  },
];

const BUILTIN_IDS = new Set(BUILTIN_THEMES.map((t) => t.id));

/** Resolve a theme id against a list; unknown ids fall back to Default. */
export function resolveTheme(themes: TvThemeInfo[], id: string | undefined): TvThemeInfo {
  const found = id ? themes.find((t) => t.id === id) : undefined;
  if (found) return found;
  return themes.find((t) => t.id === DEFAULT_THEME_ID) ?? BUILTIN_THEMES[0];
}

/* --- Manifest validation --- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Theme display strings: bidi/control stripped (via security helpers),
 * angle brackets removed so a name can never look like markup, then
 * length-capped. Names render as text nodes only, but the stored form
 * stays inert regardless.
 */
function cleanThemeText(value: unknown, maxLength: number): string {
  return cleanDisplayText(value, maxLength * 2)
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, maxLength);
}

function validColor(value: unknown): string | null {
  return typeof value === 'string' && COLOR_RE.test(value) ? value.toLowerCase() : null;
}

function clampNumber(
  value: unknown,
  fallback: number,
  min: number,
  max: number
): number | null {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.min(max, Math.max(min, value));
}

function validEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T
): T | null {
  if (value === undefined) return fallback;
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : null;
}

const COLOR_KEYS = ['bg', 'surface', 'card', 'text', 'muted', 'accent', 'focus'] as const;

export function validateThemeManifest(raw: unknown): ThemeValidation {
  if (!isRecord(raw)) return { ok: false, reason: 'Theme manifest is not a JSON object.' };

  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!THEME_ID_RE.test(id)) {
    return { ok: false, reason: 'Theme id must be lowercase letters, numbers, and dashes.' };
  }
  if (BUILTIN_IDS.has(id)) {
    return { ok: false, reason: 'That theme id is reserved for a built-in theme.' };
  }
  const name = cleanThemeText(raw.name, 80);
  if (!name) return { ok: false, reason: 'Theme manifest has no usable name.' };
  const author = cleanThemeText(raw.author, 80) || 'Unknown';
  const version = cleanThemeText(raw.version, 24) || '1';

  const tokensRaw = raw.tokens;
  if (!isRecord(tokensRaw)) return { ok: false, reason: 'Theme manifest has no tokens.' };

  /* Colors: all seven required, each a strict #rrggbb. */
  const colorsRaw = tokensRaw.colors;
  if (!isRecord(colorsRaw)) return { ok: false, reason: 'Theme manifest has no colors.' };
  const colors = {} as TvThemeTokens['colors'];
  for (const key of COLOR_KEYS) {
    const color = validColor(colorsRaw[key]);
    if (!color) {
      return { ok: false, reason: `Theme color "${key}" must be a #rrggbb hex color.` };
    }
    colors[key] = color;
  }

  /* Card */
  const cardRaw = isRecord(tokensRaw.card) ? tokensRaw.card : {};
  const radiusPx = clampNumber(cardRaw.radiusPx, DEFAULT_TOKENS.card.radiusPx, 0, 48);
  const gapScale = clampNumber(cardRaw.gapScale, DEFAULT_TOKENS.card.gapScale, 0.5, 2);
  const shadow = validEnum(cardRaw.shadow, ['none', 'soft', 'glow'] as const, DEFAULT_TOKENS.card.shadow);
  const artAspect = validEnum(cardRaw.artAspect, ['3/4', '16/9', '1/1'] as const, DEFAULT_TOKENS.card.artAspect);
  const cardSize = validEnum(cardRaw.size, ['compact', 'standard', 'large'] as const, DEFAULT_TOKENS.card.size);
  if (radiusPx === null || gapScale === null) {
    return { ok: false, reason: 'Theme card numbers must be numbers.' };
  }
  if (shadow === null) return { ok: false, reason: 'Theme card shadow must be none, soft, or glow.' };
  if (artAspect === null) return { ok: false, reason: 'Theme card art aspect must be 3/4, 16/9, or 1/1.' };
  if (cardSize === null) return { ok: false, reason: 'Theme card size must be compact, standard, or large.' };

  /* Type */
  const typeRaw = isRecord(tokensRaw.type) ? tokensRaw.type : {};
  const font = validEnum(
    typeRaw.font,
    ['default', 'serif', 'mono', 'condensed', 'rounded'] as const,
    DEFAULT_TOKENS.type.font
  );
  const typeScale = clampNumber(typeRaw.scale, DEFAULT_TOKENS.type.scale, 0.8, 1.4);
  if (font === null) return { ok: false, reason: 'Theme font is not a known font choice.' };
  if (typeScale === null) return { ok: false, reason: 'Theme font scale must be a number.' };

  /* Background */
  const bgRaw = isRecord(tokensRaw.background) ? tokensRaw.background : {};
  const bgKind = validEnum(bgRaw.kind, ['solid', 'gradient', 'image'] as const, 'solid');
  if (bgKind === null) return { ok: false, reason: 'Theme background kind must be solid, gradient, or image.' };
  const dim = clampNumber(bgRaw.dim, 0, 0, 0.85);
  if (dim === null) return { ok: false, reason: 'Theme background dim must be a number.' };
  const background: TvThemeTokens['background'] = { kind: bgKind, dim };
  if (bgRaw.color !== undefined) {
    const color = validColor(bgRaw.color);
    if (!color) return { ok: false, reason: 'Theme background color must be a #rrggbb hex color.' };
    background.color = color;
  }
  if (bgKind === 'gradient') {
    const gradRaw = isRecord(bgRaw.gradient) ? bgRaw.gradient : {};
    const from = validColor(gradRaw.from);
    const to = validColor(gradRaw.to);
    if (!from || !to) {
      return { ok: false, reason: 'Theme gradient needs #rrggbb from and to colors.' };
    }
    const angle = clampNumber(gradRaw.angle, 135, 0, 360);
    if (angle === null) return { ok: false, reason: 'Theme gradient angle must be a number.' };
    background.gradient = { from, to, angle };
  }
  if (bgKind === 'image') {
    const asset = typeof bgRaw.imageAsset === 'string' ? bgRaw.imageAsset.trim() : '';
    if (!asset || !isSafeZipEntryName(asset)) {
      return { ok: false, reason: 'Theme image background needs a safe imageAsset file name.' };
    }
    background.imageAsset = asset;
  }

  /* Rail */
  const railRaw = isRecord(tokensRaw.rail) ? tokensRaw.rail : {};
  const railMode = validEnum(railRaw.mode, ['labels', 'icons'] as const, DEFAULT_TOKENS.rail.mode);
  const railWidth = clampNumber(railRaw.widthPx, DEFAULT_TOKENS.rail.widthPx, 72, 320);
  const railPosition = validEnum(railRaw.position, ['left', 'top'] as const, DEFAULT_TOKENS.rail.position);
  if (railMode === null) return { ok: false, reason: 'Theme rail mode must be labels or icons.' };
  if (railWidth === null) return { ok: false, reason: 'Theme rail width must be a number.' };
  if (railPosition === null) return { ok: false, reason: 'Theme rail position must be left or top.' };

  /* Layout (round 2). Every field is optional so round-1 packs keep
     importing unchanged; an unknown value rejects the pack, the
     same policy as every other enum. */
  const homeRaw = isRecord(tokensRaw.home) ? tokensRaw.home : {};
  const homeLayout = validEnum(homeRaw.layout, ['rows', 'grid', 'hero', 'tiles', 'wheel'] as const, DEFAULT_TOKENS.home.layout);
  if (homeLayout === null) return { ok: false, reason: 'Theme home layout must be rows, grid, hero, tiles, or wheel.' };
  const sectionRaw = isRecord(tokensRaw.section) ? tokensRaw.section : {};
  const sectionView = validEnum(sectionRaw.view, ['grid', 'list'] as const, DEFAULT_TOKENS.section.view);
  if (sectionView === null) return { ok: false, reason: 'Theme section view must be grid or list.' };
  const backdrop = validEnum(tokensRaw.backdrop, ['none', 'focused'] as const, DEFAULT_TOKENS.backdrop);
  if (backdrop === null) return { ok: false, reason: 'Theme backdrop must be none or focused.' };
  const attract = validEnum(tokensRaw.attract, ['none', 'showcase'] as const, DEFAULT_TOKENS.attract);
  if (attract === null) return { ok: false, reason: 'Theme attract must be none or showcase.' };

  /* Chroma (theme editor). Optional: absent in older packs, which
     keep rendering with their static accent/focus colors. When
     present, the mode and variant must be known enums and the
     speed a number (clamped 0..3, rounded to a whole step). */
  let chroma: TvThemeTokens['chroma'];
  if (tokensRaw.chroma !== undefined) {
    if (!isRecord(tokensRaw.chroma)) {
      return { ok: false, reason: 'Theme chroma must be an object.' };
    }
    const chromaMode = validEnum(
      tokensRaw.chroma.mode,
      ['static', 'variant', 'animated'] as const,
      'static'
    );
    if (chromaMode === null) {
      return { ok: false, reason: 'Theme chroma mode must be static, variant, or animated.' };
    }
    const chromaVariant = validEnum(tokensRaw.chroma.variant, CHROMA_VARIANTS, 'spectrum');
    if (chromaVariant === null) {
      return { ok: false, reason: 'Theme chroma variant is not a known variant.' };
    }
    const chromaSpeed = clampNumber(tokensRaw.chroma.speed, 2, 0, 3);
    if (chromaSpeed === null) {
      return { ok: false, reason: 'Theme chroma speed must be a number.' };
    }
    chroma = { mode: chromaMode, variant: chromaVariant, speed: Math.round(chromaSpeed) };
  }

  /* Focus */
  const focusRaw = isRecord(tokensRaw.focus) ? tokensRaw.focus : {};
  const focusWidth = clampNumber(focusRaw.widthPx, DEFAULT_TOKENS.focus.widthPx, 1, 10);
  const focusGlow = clampNumber(focusRaw.glow, DEFAULT_TOKENS.focus.glow, 0, 1);
  const focusScale = clampNumber(focusRaw.scale, DEFAULT_TOKENS.focus.scale, 1, 1.2);
  if (focusWidth === null || focusGlow === null || focusScale === null) {
    return { ok: false, reason: 'Theme focus numbers must be numbers.' };
  }

  const theme: ValidatedTheme = {
    id,
    name,
    author,
    version,
    tokens: {
      colors,
      card: { radiusPx, gapScale, shadow, artAspect, size: cardSize },
      type: { font, scale: typeScale },
      background,
      rail: { mode: railMode, widthPx: railWidth, position: railPosition },
      focus: { widthPx: focusWidth, glow: focusGlow, scale: focusScale },
      home: { layout: homeLayout },
      section: { view: sectionView },
      backdrop,
      attract,
      ...(chroma ? { chroma } : {}),
    },
  };

  if (raw.previewAsset !== undefined) {
    const asset = typeof raw.previewAsset === 'string' ? raw.previewAsset.trim() : '';
    if (!asset || !isSafeZipEntryName(asset)) {
      return { ok: false, reason: 'Theme previewAsset must be a safe file name.' };
    }
    theme.previewAsset = asset;
  }

  return { ok: true, theme };
}

/* --- Pack parsing --- */

export type ThemeImageType = 'jpeg' | 'png' | 'webp';

/** Magic-byte sniff: JPEG, PNG, or WebP only. Extensions are not trusted. */
export function sniffImageType(buf: Buffer): ThemeImageType | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) {
    return 'png';
  }
  if (
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

const IMAGE_MIME: Record<ThemeImageType, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};
const IMAGE_EXT: Record<ThemeImageType, string> = { jpeg: 'jpg', png: 'png', webp: 'webp' };

export interface ParsedThemePack {
  ok: true;
  theme: ValidatedTheme;
  background?: { buffer: Buffer; type: ThemeImageType; dataUrl: string };
  preview?: { buffer: Buffer; type: ThemeImageType; dataUrl: string };
}

export type ThemePackResult = ParsedThemePack | { ok: false; reason: string };

async function readPackImage(
  packPath: string,
  entries: ReturnType<typeof listZipEntries>,
  assetName: string,
  label: string
): Promise<{ buffer: Buffer; type: ThemeImageType; dataUrl: string } | { error: string }> {
  const entry = entries.find((e) => e.name === assetName && !e.isDirectory);
  if (!entry) return { error: `Theme pack is missing its ${label} image.` };
  if (entry.uncompressedSize > MAX_THEME_IMAGE_BYTES) {
    return { error: `Theme ${label} image is larger than 3 MB.` };
  }
  let buffer: Buffer;
  try {
    buffer = await readZipEntryData(packPath, entry, MAX_THEME_IMAGE_BYTES);
  } catch {
    return { error: `Theme ${label} image could not be read from the pack.` };
  }
  const type = sniffImageType(buffer);
  if (!type) return { error: `Theme ${label} image is not a JPEG, PNG, or WebP image.` };
  // Structural check beyond magic bytes (L-7/PoC 13): the header
  // dimensions must parse and fit the image caps, so truncated or
  // CRC-corrupt images are rejected instead of stored broken.
  const dims = parseImageDimensions(buffer);
  if (!dims || dims.type !== type || !dimensionsWithinCaps(dims)) {
    return { error: `Theme ${label} image is corrupt or its dimensions are too large.` };
  }
  return { buffer, type, dataUrl: `data:${IMAGE_MIME[type]};base64,${buffer.toString('base64')}` };
}

export async function parseThemePack(packPath: string): Promise<ThemePackResult> {
  let entries: ReturnType<typeof listZipEntries>;
  try {
    entries = listZipEntries(packPath);
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof ZipError ? error.message : 'Theme pack could not be opened.',
    };
  }
  // Directory entries (assets/) are skipped, not fatal: many zip
  // tools emit them, and Nassau never materializes pack paths — it
  // writes fixed names only (audit L-7, PoC 10 now accepted-with-skip).
  const fileEntries = entries.filter((e) => !e.isDirectory);
  if (fileEntries.length > MAX_THEME_ENTRIES) {
    return { ok: false, reason: 'Theme pack has too many files (8 max).' };
  }
  for (const entry of fileEntries) {
    if (!isSafeZipEntryName(entry.name)) {
      return { ok: false, reason: 'Theme pack contains an unsafe file path.' };
    }
    // Mirror the ROM path's compression-ratio rule (L-7): theme
    // images are already-compressed formats, so a >100x ratio on a
    // >1 MiB entry is a bomb shape, never real art. The byte caps
    // below still apply on top.
    if (zipEntryRatioExceeded(entry)) {
      return { ok: false, reason: 'Theme pack entry expands implausibly (possible zip bomb).' };
    }
  }
  const totalBytes = fileEntries.reduce((sum, e) => sum + e.uncompressedSize, 0);
  if (totalBytes > MAX_THEME_TOTAL_BYTES) {
    return { ok: false, reason: 'Theme pack is too large (8 MB max unpacked).' };
  }

  const manifestEntry = entries.find((e) => e.name === 'manifest.json' && !e.isDirectory);
  if (!manifestEntry) return { ok: false, reason: 'Theme pack has no manifest.json.' };
  if (manifestEntry.uncompressedSize > MAX_MANIFEST_BYTES) {
    return { ok: false, reason: 'Theme manifest is larger than 64 KB.' };
  }
  let manifestText: string;
  try {
    manifestText = (await readZipEntryData(packPath, manifestEntry, MAX_MANIFEST_BYTES)).toString('utf-8');
  } catch {
    return { ok: false, reason: 'Theme manifest could not be read from the pack.' };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(manifestText);
  } catch {
    return { ok: false, reason: 'Theme manifest is not valid JSON.' };
  }
  const validated = validateThemeManifest(raw);
  if (!validated.ok) return validated;
  const theme = validated.theme;

  const result: ParsedThemePack = { ok: true, theme };
  if (theme.tokens.background.kind === 'image') {
    const image = await readPackImage(
      packPath,
      entries,
      theme.tokens.background.imageAsset as string,
      'background'
    );
    if ('error' in image) return { ok: false, reason: image.error };
    result.background = image;
  }
  if (theme.previewAsset) {
    const preview = await readPackImage(packPath, entries, theme.previewAsset, 'preview');
    if ('error' in preview) return { ok: false, reason: preview.error };
    result.preview = preview;
  }
  return result;
}

/* --- Storage: <userData>/themes/<id>/ --- */

function themesRoot(userDataDir: string): string {
  return path.join(userDataDir, 'themes');
}

/** The installed-themes folder (`<userData>/themes`), created private. */
export function ensureThemesDir(userDataDir: string): string {
  const root = themesRoot(userDataDir);
  ensurePrivateDir(root);
  return root;
}

/* --- Symlink / containment hardening (audit L-6) ---
 * Theme writes and deletes never follow a pre-planted symlink: the
 * themes root, each theme dir, and each stored file are lstat-checked
 * before write/rm, and realpath containment inside the real themes
 * root is verified. All of this needs same-user write access to
 * ~/.config/nassau to matter, but the checks are cheap. */

function isSymlink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Themes root, created private; null when the root itself is a symlink. */
function safeThemesRoot(userDataDir: string): string | null {
  const root = themesRoot(userDataDir);
  if (isSymlink(root)) return null;
  try {
    ensurePrivateDir(root);
    if (isSymlink(root) || !fs.lstatSync(root).isDirectory()) return null;
    return fs.realpathSync(root);
  } catch {
    return null;
  }
}

/**
 * Resolve `<themes>/<id>` for writing: creates it private when absent.
 * Null when the dir (or root) is a symlink or escapes the real root.
 */
function safeThemeDirForWrite(userDataDir: string, id: string): string | null {
  const realRoot = safeThemesRoot(userDataDir);
  if (!realRoot) return null;
  const dir = path.join(realRoot, id);
  try {
    const stat = fs.lstatSync(dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return null;
    if (fs.realpathSync(dir) !== dir) return null;
  } catch {
    try {
      ensurePrivateDir(dir);
    } catch {
      return null;
    }
    if (isSymlink(dir)) return null;
  }
  return dir;
}

/** True when a stored file path may be written: absent, or a regular non-symlink file inside `dir`. */
function safeStoredFileForWrite(dir: string, fileName: string): boolean {
  const full = path.join(dir, fileName);
  try {
    const stat = fs.lstatSync(full);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return true; // absent: the O_EXCL tmp + rename creates it fresh
  }
}

/**
 * Bytes used by the installed-themes folder (regular files only,
 * symlinks never followed). Stops counting past `cap` so a hostile
 * folder can't make the quota check itself expensive.
 */
export function themesFolderUsageBytes(
  userDataDir: string,
  cap: number = MAX_THEMES_TOTAL_BYTES
): number {
  const root = themesRoot(userDataDir);
  let total = 0;
  let seen = 0;
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      // A folder too large to walk counts as over quota, never under.
      if (++seen > 20000) return cap + 1;
      if (total > cap) return total;
      const full = path.join(dir, entry.name);
      try {
        const stat = fs.lstatSync(full);
        if (stat.isSymbolicLink()) continue;
        if (stat.isDirectory()) stack.push(full);
        else if (stat.isFile()) total += stat.size;
      } catch {
        /* vanished mid-walk */
      }
    }
  }
  return total;
}

/**
 * Bytes an overwrite of this theme dir actually frees: the stored
 * manifest + background/preview files (the only files import writes
 * or removes). Anything else in the dir stays, so it stays counted.
 */
function replacedThemeBytes(dir: string): number {
  let total = 0;
  const names = [
    'manifest.json',
    ...Object.values(IMAGE_EXT).flatMap((ext) => [`background.${ext}`, `preview.${ext}`]),
  ];
  for (const name of names) {
    try {
      const stat = fs.lstatSync(path.join(dir, name));
      if (stat.isFile() && !stat.isSymbolicLink()) total += stat.size;
    } catch {
      /* absent */
    }
  }
  return total;
}

/**
 * Quota gate (L-3): refuse a write that would push the themes folder
 * past MAX_THEMES_TOTAL_BYTES. `replacedBytes` is the existing size
 * of the theme being overwritten (freed by the write).
 */
function themesQuotaAllows(
  userDataDir: string,
  incomingBytes: number,
  replacedBytes: number
): boolean {
  const usage = themesFolderUsageBytes(userDataDir);
  return usage - replacedBytes + incomingBytes <= MAX_THEMES_TOTAL_BYTES;
}

/**
 * Slugify a display name into a theme id: lowercase ASCII letters,
 * numbers, and single dashes, capped so a dedupe suffix still fits
 * the 64-char id limit. Names with no usable characters fall back
 * to 'custom-theme'.
 */
export function slugifyThemeId(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56)
    .replace(/-+$/g, '');
  return slug || 'custom-theme';
}

/**
 * Pick a free theme id for a slug: the slug itself, then -2, -3, …
 * Built-in ids and ids already stored on disk are always taken, so
 * a custom save can never overwrite a built-in or another theme.
 */
export function dedupeThemeId(userDataDir: string, slug: string): string {
  const taken = new Set<string>(BUILTIN_IDS);
  try {
    for (const dirent of fs.readdirSync(themesRoot(userDataDir), { withFileTypes: true })) {
      // Any on-disk entry with the name counts — including a planted
      // symlink, whose isDirectory() is false (audit L-6).
      taken.add(dirent.name);
    }
  } catch {
    /* no themes folder yet: only built-ins are taken */
  }
  if (!taken.has(slug)) return slug;
  for (let n = 2; n < 1000; n += 1) {
    const candidate = `${slug}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${slug}-${Date.now()}`;
}

/**
 * Save a theme authored in the TV theme editor. The renderer sends
 * only a name and tokens; the manifest is built here and run
 * through the same validation as imported packs before anything
 * is written, so unvalidated renderer data never reaches disk.
 * Always creates a new theme (slug + dedupe) — there is no
 * overwrite path, and built-in ids can never be written.
 */
export function saveCustomTheme(
  userDataDir: string,
  nameRaw: unknown,
  tokensRaw: unknown
): ThemeImportResult {
  if (typeof nameRaw !== 'string' || !cleanThemeText(nameRaw, 80)) {
    return { ok: false, reason: 'Theme name must not be empty.' };
  }
  if (!isRecord(tokensRaw)) {
    return { ok: false, reason: 'Theme tokens are missing.' };
  }
  const id = dedupeThemeId(userDataDir, slugifyThemeId(nameRaw));
  const validated = validateThemeManifest({
    id,
    name: nameRaw,
    author: 'You',
    version: '1',
    tokens: tokensRaw,
  });
  if (!validated.ok) return { ok: false, reason: validated.reason };
  const { theme } = validated;
  /* The editor only authors solid/gradient backgrounds; an image
     background here would reference a pack asset that does not
     exist on disk, so reject it rather than store a broken theme. */
  if (theme.tokens.background.kind === 'image') {
    return { ok: false, reason: 'Custom themes cannot use an image background.' };
  }
  try {
    const manifest = storedManifest(theme);
    // Quota before creating the dir (second-pass hunt L7):
    // repeated over-quota saves must not leave empty dirs behind.
    if (!themesQuotaAllows(userDataDir, Buffer.byteLength(manifest), 0)) {
      return { ok: false, reason: 'The themes folder is full (256 MB limit). Remove a theme first.' };
    }
    const dir = safeThemeDirForWrite(userDataDir, theme.id);
    if (!dir || !safeStoredFileForWrite(dir, 'manifest.json')) {
      return { ok: false, reason: 'Theme could not be saved.' };
    }
    writePrivateFileSync(path.join(dir, 'manifest.json'), manifest);
  } catch {
    return { ok: false, reason: 'Theme could not be saved.' };
  }
  return { ok: true, themeId: theme.id, name: theme.name };
}

function storedManifest(theme: ValidatedTheme, backgroundFile?: string, previewFile?: string): string {
  const copy: ValidatedTheme = JSON.parse(JSON.stringify(theme)) as ValidatedTheme;
  if (backgroundFile) copy.tokens.background.imageAsset = backgroundFile;
  if (previewFile) copy.previewAsset = previewFile;
  return JSON.stringify(copy, null, 2);
}

function readStoredImage(dir: string, fileName: string | undefined): string | undefined {
  if (!fileName || !isSafeZipEntryName(fileName)) return undefined;
  try {
    const full = path.join(dir, fileName);
    // Never follow a symlinked stored image; the real file must
    // stay inside the theme dir (audit L-6).
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_THEME_IMAGE_BYTES) {
      return undefined;
    }
    const realDir = fs.realpathSync(dir);
    const realFile = fs.realpathSync(full);
    if (!realFile.startsWith(realDir + path.sep)) return undefined;
    const buffer = readFileWithinCapSync(full, MAX_THEME_IMAGE_BYTES);
    if (!buffer) return undefined;
    const type = sniffImageType(buffer);
    if (!type) return undefined;
    const dims = parseImageDimensions(buffer);
    if (!dims || dims.type !== type || !dimensionsWithinCaps(dims)) return undefined;
    return `data:${IMAGE_MIME[type]};base64,${buffer.toString('base64')}`;
  } catch {
    return undefined;
  }
}

/** Built-in themes plus valid user packs stored under <userData>/themes. */
export function listThemes(userDataDir: string): TvThemeInfo[] {
  const themes: TvThemeInfo[] = [...BUILTIN_THEMES];
  let dirs: fs.Dirent[] = [];
  try {
    dirs = fs.readdirSync(themesRoot(userDataDir), { withFileTypes: true });
  } catch {
    return themes;
  }
  // Count + aggregate image budget (second-pass hunt L7): a
  // quota-full folder must not expand into a several-hundred-MB
  // IPC payload of base64 data URLs.
  let imageBudget = 64 * 1024 * 1024;
  for (const dirent of dirs.slice(0, 256)) {
    if (!dirent.isDirectory() || !THEME_ID_RE.test(dirent.name)) continue;
    const dir = path.join(themesRoot(userDataDir), dirent.name);
    try {
      const manifestPath = path.join(dir, 'manifest.json');
      // lstat: a symlinked manifest is never read (audit L-6);
      // the capped read bounds size before parse.
      if (isSymlink(manifestPath)) continue;
      const manifestBytes = readFileWithinCapSync(manifestPath, MAX_MANIFEST_BYTES);
      if (!manifestBytes) continue;
      const raw: unknown = JSON.parse(manifestBytes.toString('utf-8'));
      const validated = validateThemeManifest(raw);
      if (!validated.ok || validated.theme.id !== dirent.name) continue;
      const theme = validated.theme;
      const info: TvThemeInfo = { ...theme, builtin: false };
      if (theme.tokens.background.kind === 'image') {
        const dataUrl =
          imageBudget > 0
            ? readStoredImage(dir, theme.tokens.background.imageAsset)
            : undefined;
        if (dataUrl) {
          info.backgroundDataUrl = dataUrl;
          imageBudget -= dataUrl.length;
        } else info.tokens = { ...theme.tokens, background: { kind: 'solid', dim: theme.tokens.background.dim } };
      }
      const previewDataUrl =
        imageBudget > 0 ? readStoredImage(dir, theme.previewAsset) : undefined;
      if (previewDataUrl) {
        info.previewDataUrl = previewDataUrl;
        imageBudget -= previewDataUrl.length;
      }
      themes.push(info);
    } catch {
      /* a broken stored pack is skipped, never fatal */
    }
  }
  return themes;
}

/** Remove stored background/preview files the incoming pack replaces (L-3). */
function removeStaleThemeImages(dir: string, keep: Set<string>): void {
  for (const base of ['background', 'preview']) {
    for (const ext of Object.values(IMAGE_EXT)) {
      const fileName = `${base}.${ext}`;
      if (keep.has(fileName)) continue;
      try {
        // Unlink semantics only: a planted symlink is removed
        // itself, never followed; directories are left alone.
        const stat = fs.lstatSync(path.join(dir, fileName));
        if (stat.isFile() || stat.isSymbolicLink()) {
          fs.rmSync(path.join(dir, fileName), { force: true });
        }
      } catch {
        /* absent or unreadable: nothing stale to remove */
      }
    }
  }
}

export async function importThemePack(
  userDataDir: string,
  packPath: string
): Promise<ThemeImportResult> {
  const parsed = await parseThemePack(packPath);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  const { theme } = parsed;
  try {
    const backgroundFile = parsed.background
      ? `background.${IMAGE_EXT[parsed.background.type]}`
      : undefined;
    const previewFile = parsed.preview ? `preview.${IMAGE_EXT[parsed.preview.type]}` : undefined;
    const manifest = storedManifest(theme, backgroundFile, previewFile);
    // Folder quota (L-3) before creating the dir (second-pass
    // hunt L7): an overwrite frees the old theme's bytes, counted
    // from the prospective path without creating anything.
    const incomingBytes =
      Buffer.byteLength(manifest) +
      (parsed.background?.buffer.length ?? 0) +
      (parsed.preview?.buffer.length ?? 0);
    const prospectiveDir = path.join(themesRoot(userDataDir), theme.id);
    if (!themesQuotaAllows(userDataDir, incomingBytes, replacedThemeBytes(prospectiveDir))) {
      return {
        ok: false,
        reason: 'The themes folder is full (256 MB limit). Remove a theme first.',
      };
    }
    const dir = safeThemeDirForWrite(userDataDir, theme.id);
    if (!dir) return { ok: false, reason: 'Theme pack could not be saved.' };
    // Symlink gate before any write (L-6).
    for (const fileName of [backgroundFile, previewFile, 'manifest.json']) {
      if (fileName && !safeStoredFileForWrite(dir, fileName)) {
        return { ok: false, reason: 'Theme pack could not be saved.' };
      }
    }
    // An overwrite whose image kind changed (or vanished) must not
    // leave the old background/preview behind (L-3).
    removeStaleThemeImages(
      dir,
      new Set([backgroundFile, previewFile].filter((f): f is string => Boolean(f)))
    );
    if (parsed.background && backgroundFile) {
      writePrivateFileSync(path.join(dir, backgroundFile), parsed.background.buffer);
    }
    if (parsed.preview && previewFile) {
      writePrivateFileSync(path.join(dir, previewFile), parsed.preview.buffer);
    }
    writePrivateFileSync(path.join(dir, 'manifest.json'), manifest);
  } catch {
    return { ok: false, reason: 'Theme pack could not be saved.' };
  }
  return { ok: true, themeId: theme.id, name: theme.name };
}

/** Import every .nassautheme/.zip in a folder; per-file results, never throws. */
export async function scanThemeFolder(
  userDataDir: string,
  folder: string
): Promise<ThemeScanEntryResult[]> {
  let names: string[] = [];
  try {
    names = fs.readdirSync(folder).sort();
  } catch {
    return [{ file: folder, ok: false, reason: 'That folder could not be read.' }];
  }
  const results: ThemeScanEntryResult[] = [];
  // Cap packs attempted per scan (L-3): a folder with thousands of
  // packs must not hang the app or fill the themes dir. Skips are
  // reported per file (bounded), then summarized.
  const packNames = names.filter((name) => /\.(nassautheme|zip)$/i.test(name));
  let attempted = 0;
  let skippedBeyondCap = 0;
  for (const name of packNames) {
    const full = path.join(folder, name);
    try {
      if (!fs.statSync(full).isFile()) continue;
    } catch {
      continue;
    }
    if (attempted >= MAX_THEME_SCAN_PACKS) {
      skippedBeyondCap += 1;
      if (skippedBeyondCap <= MAX_THEME_SCAN_PACKS) {
        results.push({
          file: name,
          ok: false,
          reason: `Skipped: scan limit of ${MAX_THEME_SCAN_PACKS} theme packs reached.`,
        });
      }
      continue;
    }
    attempted += 1;
    const imported = await importThemePack(userDataDir, full);
    results.push({
      file: name,
      ok: imported.ok,
      themeId: imported.themeId,
      name: imported.name,
      reason: imported.reason,
    });
  }
  if (skippedBeyondCap > MAX_THEME_SCAN_PACKS) {
    results.push({
      file: folder,
      ok: false,
      reason: `Skipped ${skippedBeyondCap - MAX_THEME_SCAN_PACKS} more packs beyond the ${MAX_THEME_SCAN_PACKS}-pack scan limit.`,
    });
  }
  if (results.length === 0) {
    results.push({ file: folder, ok: false, reason: 'No theme packs found in that folder.' });
  }
  return results;
}

export function removeTheme(userDataDir: string, id: string): ThemeImportResult {
  if (BUILTIN_IDS.has(id)) return { ok: false, reason: 'Built-in themes cannot be removed.' };
  if (!THEME_ID_RE.test(id)) return { ok: false, reason: 'Unknown theme.' };
  const dir = path.join(themesRoot(userDataDir), id);
  try {
    // lstat + realpath containment before any recursive delete
    // (audit L-6): a symlinked theme dir is refused, never followed.
    const stat = fs.lstatSync(dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      return { ok: false, reason: 'Theme could not be removed.' };
    }
    const realRoot = fs.realpathSync(themesRoot(userDataDir));
    if (fs.realpathSync(dir) !== path.join(realRoot, id)) {
      return { ok: false, reason: 'Theme could not be removed.' };
    }
    fs.rmSync(dir, { recursive: true, force: true });
    return { ok: true, themeId: id };
  } catch {
    return { ok: false, reason: 'Unknown theme.' };
  }
}
