import { TvThemeInfo, TvThemeTokens } from '../types';
import { chromaDuration, chromaVariantDef } from './tvColor';

/**
 * Renderer side of TV theme packs: turns validated tokens (from the
 * main process) into CSS custom properties scoped to .tv-shell.
 * Values are already allowlist-validated in electron/themePacks.ts;
 * this module only maps them, never parses pack content.
 */

export const DEFAULT_TV_THEME_ID = 'default';

/** Fallback tokens matching the built-in Default theme. */
export const DEFAULT_TV_TOKENS: TvThemeTokens = {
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

const FALLBACK_THEME: TvThemeInfo = {
  id: DEFAULT_TV_THEME_ID,
  name: 'Default',
  author: 'Nassau',
  version: '1',
  builtin: true,
  tokens: DEFAULT_TV_TOKENS,
};

/**
 * True when this is the unmodified built-in Default theme. Default
 * follows the desktop color scheme (light/dark mode, accent, style
 * preset, wallpaper stage) exactly as TV mode did before theme
 * packs (v0.5.4): tvThemeCssVars omits the color, font, and
 * art-aspect vars for it, so the app.css fallbacks to the desktop
 * vars (--text-primary, --bg-card, --accent, 420/580 art, inherited
 * font) are what actually paint. The token values above stay as
 * the editor/validation base. An editor draft based on Default
 * keeps id 'default' but changes tokens, so it no longer matches
 * and paints its literal edited colors; saving it creates a new
 * theme with its own id.
 */
export function tvThemeFollowsDesktop(theme: TvThemeInfo): boolean {
  if (theme.id !== DEFAULT_TV_THEME_ID || theme.tokens.chroma) return false;
  const t = theme.tokens;
  const d = DEFAULT_TV_TOKENS;
  return (
    t.colors.bg === d.colors.bg &&
    t.colors.surface === d.colors.surface &&
    t.colors.card === d.colors.card &&
    t.colors.text === d.colors.text &&
    t.colors.muted === d.colors.muted &&
    t.colors.accent === d.colors.accent &&
    t.colors.focus === d.colors.focus &&
    t.card.radiusPx === d.card.radiusPx &&
    t.card.gapScale === d.card.gapScale &&
    t.card.shadow === d.card.shadow &&
    t.card.artAspect === d.card.artAspect &&
    t.card.size === d.card.size &&
    t.type.font === d.type.font &&
    t.type.scale === d.type.scale &&
    t.background.kind === d.background.kind &&
    t.background.color === d.background.color &&
    t.background.dim === d.background.dim &&
    !t.background.gradient &&
    !t.background.imageAsset &&
    t.rail.mode === d.rail.mode &&
    t.rail.widthPx === d.rail.widthPx &&
    t.rail.position === d.rail.position &&
    t.focus.widthPx === d.focus.widthPx &&
    t.focus.glow === d.focus.glow &&
    t.focus.scale === d.focus.scale &&
    t.home.layout === d.home.layout &&
    t.section.view === d.section.view &&
    t.backdrop === d.backdrop &&
    t.attract === d.attract
  );
}

/** Chroma mode for the shell's data-tv-chroma attribute. */
export function tvChromaMode(theme: TvThemeInfo): 'static' | 'variant' | 'animated' {
  const chroma = theme.tokens.chroma;
  if (!chroma) return 'static';
  if (chroma.mode === 'animated' && (chroma.speed ?? 2) <= 0) return 'static';
  return chroma.mode;
}

/** Resolve a theme id; unknown ids fall back to Default. */
export function resolveTvTheme(
  themes: TvThemeInfo[] | null | undefined,
  id: string | undefined
): TvThemeInfo {
  const list = themes ?? [];
  const found = id ? list.find((t) => t.id === id) : undefined;
  if (found) return found;
  return list.find((t) => t.id === DEFAULT_TV_THEME_ID) ?? FALLBACK_THEME;
}

/* System font stacks only — packs name a choice, never a font file. */
const FONT_STACKS: Record<TvThemeTokens['type']['font'], string> = {
  default: "'Ubuntu', 'Cantarell', system-ui, -apple-system, 'Segoe UI', sans-serif",
  serif: "Georgia, 'Times New Roman', 'Liberation Serif', serif",
  mono: "'Ubuntu Mono', ui-monospace, 'DejaVu Sans Mono', monospace",
  condensed: "'Ubuntu Condensed', 'Arial Narrow', 'Liberation Sans Narrow', sans-serif",
  rounded: "'Arial Rounded MT Bold', 'Helvetica Rounded', 'Ubuntu', system-ui, sans-serif",
};

function cardShadow(tokens: TvThemeTokens): string {
  switch (tokens.card.shadow) {
    case 'soft':
      return '0 10px 28px rgba(0, 0, 0, 0.35)';
    case 'glow':
      return '0 0 22px color-mix(in srgb, var(--tv-accent) 55%, transparent), 0 10px 28px rgba(0, 0, 0, 0.4)';
    default:
      return 'none';
  }
}

/** CSS custom properties for .tv-shell (and mini-previews). */
export function tvThemeCssVars(theme: TvThemeInfo): Record<string, string> {
  const t = theme.tokens;
  const cardWidth = CARD_WIDTHS[t.card.size] ?? CARD_WIDTHS.standard;
  /* Chroma: variant mode pins accent + focus ring to the curated
     accent; animated mode drives both from the --tv-chroma-hue
     custom property the shell animates (see app.css). Static and
     pre-chroma packs keep their literal colors. */
  const chroma = t.chroma;
  const animated = chroma?.mode === 'animated' && (chroma.speed ?? 2) > 0;
  const accent = animated
    ? 'hsl(var(--tv-chroma-hue, 200) 85% 62%)'
    : chroma?.mode === 'variant'
      ? chromaVariantDef(chroma.variant).accent
      : t.colors.accent;
  const focusColor = animated
    ? 'hsl(var(--tv-chroma-hue, 200) 85% 62%)'
    : chroma?.mode === 'variant'
      ? chromaVariantDef(chroma.variant).accent
      : t.colors.focus;
  /* Unmodified Default: omit the color/font/art-aspect vars so the
     desktop scheme paints through the app.css fallbacks (the
     v0.5.4 look). Geometry vars below match v0.5.4's fixed values
     and are still emitted. */
  const followsDesktop = tvThemeFollowsDesktop(theme);
  return {
    ...(followsDesktop
      ? {}
      : {
          '--tv-bg': t.colors.bg,
          '--tv-surface': t.colors.surface,
          '--tv-card': t.colors.card,
          '--tv-text': t.colors.text,
          '--tv-muted': t.colors.muted,
          '--tv-accent': accent,
          '--tv-focus-color': focusColor,
          '--tv-card-art-aspect': t.card.artAspect.replace('/', ' / '),
          '--tv-font': FONT_STACKS[t.type.font],
        }),
    '--tv-chroma-duration': chromaDuration(chroma?.speed),
    '--tv-card-radius': `${t.card.radiusPx}px`,
    '--tv-card-gap': `${Math.round(22 * t.card.gapScale)}px`,
    '--tv-card-shadow': cardShadow(t),
    '--tv-card-width': `${cardWidth.normal}px`,
    '--tv-card-wide-width': `${cardWidth.wide}px`,
    '--tv-font-scale': String(t.type.scale),
    '--tv-focus-width': `${t.focus.widthPx}px`,
    '--tv-focus-glow': String(t.focus.glow),
    '--tv-focus-scale': String(t.focus.scale),
    '--tv-rail-width': `${t.rail.widthPx}px`,
    '--tv-bg-dim': String(t.background.dim),
  };
}

/* Card footprints per size preset. Standard matches the pre-theme
   fixed widths (232 / 308) so Default renders unchanged. */
export const CARD_WIDTHS: Record<
  TvThemeTokens['card']['size'],
  { normal: number; wide: number }
> = {
  compact: { normal: 168, wide: 224 },
  standard: { normal: 232, wide: 308 },
  large: { normal: 300, wide: 396 },
};

/**
 * One-line layout summary for the theme pickers, as locale keys the
 * caller translates and joins: rail position, home layout, card
 * size, plus list/backdrop flags when they differ from round 1.
 */
export function tvThemeLayoutKeys(theme: TvThemeInfo): string[] {
  const t = theme.tokens;
  const keys = [
    t.rail.position === 'top' ? 'tvThemes.layoutRailTop' : 'tvThemes.layoutRailLeft',
    t.home.layout === 'grid'
      ? 'tvThemes.layoutHomeGrid'
      : t.home.layout === 'hero'
        ? 'tvThemes.layoutHomeHero'
        : t.home.layout === 'tiles'
          ? 'tvThemes.layoutHomeTiles'
          : t.home.layout === 'wheel'
            ? 'tvThemes.layoutHomeWheel'
            : 'tvThemes.layoutHomeRows',
    t.card.size === 'compact'
      ? 'menu.sizeCompact'
      : t.card.size === 'large'
        ? 'menu.sizeLarge'
        : 'menu.sizeStandard',
  ];
  if (t.section.view === 'list') keys.push('tvThemes.layoutList');
  if (t.backdrop === 'focused') keys.push('tvThemes.layoutBackdrop');
  if (t.attract === 'showcase') keys.push('tvThemes.layoutAttract');
  return keys;
}

/**
 * Background layer paint for the TV shell. The Default theme paints
 * nothing, preserving today's behavior (the desktop wallpaper stage
 * shows through TV mode); every other theme paints its solid color,
 * gradient, or image over the shell, dimmed by --tv-bg-dim.
 */
export function tvThemeBackground(
  theme: TvThemeInfo,
  force = false
): string | undefined {
  /* `force` is the theme-editor live preview: a draft based on
     Default must still paint its edited background. */
  if (theme.id === DEFAULT_TV_THEME_ID && !force) return undefined;
  const chroma = theme.tokens.chroma;
  if (chroma?.mode === 'variant') {
    const gradient = chromaVariantDef(chroma.variant).gradient;
    return `linear-gradient(${gradient.angle}deg, ${gradient.from}, ${gradient.to})`;
  }
  const bg = theme.tokens.background;
  if (bg.kind === 'gradient' && bg.gradient) {
    return `linear-gradient(${bg.gradient.angle}deg, ${bg.gradient.from}, ${bg.gradient.to})`;
  }
  if (bg.kind === 'image' && theme.backgroundDataUrl) {
    return `center / cover no-repeat url("${theme.backgroundDataUrl}")`;
  }
  return bg.color ?? theme.tokens.colors.bg;
}
