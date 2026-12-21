import { ChromaVariant } from '../types';

/**
 * Pure color helpers for the TV theme editor: hex <-> HSV math,
 * the curated swatch grid, gradient presets, and chroma variants.
 * No DOM, no React — unit-tested in tests/themes.test.mjs.
 */

export interface Hsv {
  /** 0..360 */
  h: number;
  /** 0..100 */
  s: number;
  /** 0..100 */
  v: number;
}

const HEX_RE = /^#([0-9a-fA-F]{6})$/;

export function isHexColor(value: string): boolean {
  return HEX_RE.test(value);
}

export function hexToHsv(hex: string): Hsv {
  const match = HEX_RE.exec(hex.trim());
  if (!match) return { h: 0, s: 0, v: 0 };
  const n = parseInt(match[1], 16);
  const r = ((n >> 16) & 0xff) / 255;
  const g = ((n >> 8) & 0xff) / 255;
  const b = (n & 0xff) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let h = 0;
  if (delta > 0) {
    if (max === r) h = ((g - b) / delta) % 6;
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : (delta / max) * 100;
  /* Keep float precision so hex -> HSV -> hex round-trips; the
     picker rounds only for display. */
  return { h, s, v: max * 100 };
}

export function hsvToHex(hsv: Hsv): string {
  const h = ((hsv.h % 360) + 360) % 360;
  const s = Math.min(100, Math.max(0, hsv.s)) / 100;
  const v = Math.min(100, Math.max(0, hsv.v)) / 100;
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const channel = (value: number) =>
    Math.round((value + m) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${channel(r)}${channel(g)}${channel(b)}`;
}

/** Curated D-pad swatch grid for the color picker (24 stops). */
export const COLOR_SWATCHES: readonly string[] = [
  '#000000', '#1c1c1e', '#3a3a3c', '#6b7280', '#b4b4be', '#f3f3f5',
  '#7f1d1d', '#dc2626', '#f97316', '#e95420', '#f5b942', '#facc15',
  '#14532d', '#22c55e', '#4ade80', '#14b8a6', '#06b6d4', '#38bdf8',
  '#1d4ed8', '#3b82f6', '#7c6cff', '#a855f7', '#ec4899', '#ff2ea6',
];

export interface GradientPreset {
  id: string;
  /** Locale key suffix under tvEditor.gradient*. */
  labelKey: string;
  from: string;
  to: string;
  angle: number;
}

/** Curated background gradients; Deep Navy matches Consolized. */
export const GRADIENT_PRESETS: readonly GradientPreset[] = [
  { id: 'deep-navy', labelKey: 'tvEditor.gradientDeepNavy', from: '#0d1117', to: '#10233a', angle: 160 },
  { id: 'synthwave', labelKey: 'tvEditor.gradientSynthwave', from: '#12061f', to: '#3a0a3f', angle: 135 },
  { id: 'ember', labelKey: 'tvEditor.gradientEmber', from: '#1a0b06', to: '#4a1c0a', angle: 150 },
  { id: 'forest', labelKey: 'tvEditor.gradientForest', from: '#0a140e', to: '#14301f', angle: 160 },
  { id: 'violet-haze', labelKey: 'tvEditor.gradientVioletHaze', from: '#14101f', to: '#2e1a4d', angle: 145 },
  { id: 'ocean', labelKey: 'tvEditor.gradientOcean', from: '#06121f', to: '#0a2e4a', angle: 155 },
  { id: 'sunset', labelKey: 'tvEditor.gradientSunset', from: '#2a0f1e', to: '#6b2340', angle: 140 },
  { id: 'aurora', labelKey: 'tvEditor.gradientAurora', from: '#07141a', to: '#0d3327', angle: 150 },
  { id: 'graphite', labelKey: 'tvEditor.gradientGraphite', from: '#141416', to: '#2b2b30', angle: 160 },
];

export interface ChromaVariantDef {
  id: ChromaVariant;
  labelKey: string;
  accent: string;
  gradient: { from: string; to: string; angle: number };
}

/**
 * Curated chroma combos: an accent hex plus a matching 2-stop
 * background gradient, applied together (accent + focus ring take
 * the accent; the background takes the gradient).
 */
export const CHROMA_VARIANT_DEFS: readonly ChromaVariantDef[] = [
  { id: 'spectrum', labelKey: 'tvEditor.chromaSpectrum', accent: '#ff3b7f', gradient: { from: '#160a24', to: '#0a2e4a', angle: 140 } },
  { id: 'violet', labelKey: 'tvEditor.chromaViolet', accent: '#8b5cf6', gradient: { from: '#14101f', to: '#2e1a4d', angle: 145 } },
  { id: 'cyan', labelKey: 'tvEditor.chromaCyan', accent: '#06b6d4', gradient: { from: '#06121f', to: '#083344', angle: 155 } },
  { id: 'emerald', labelKey: 'tvEditor.chromaEmerald', accent: '#22c55e', gradient: { from: '#0a140e', to: '#14532d', angle: 160 } },
  { id: 'rose', labelKey: 'tvEditor.chromaRose', accent: '#f43f5e', gradient: { from: '#1f0a12', to: '#4a1025', angle: 140 } },
  { id: 'amber', labelKey: 'tvEditor.chromaAmber', accent: '#f59e0b', gradient: { from: '#1a1206', to: '#453008', angle: 150 } },
  { id: 'sunset', labelKey: 'tvEditor.chromaSunset', accent: '#f97316', gradient: { from: '#2a0f1e', to: '#6b2340', angle: 140 } },
];

export function chromaVariantDef(id: ChromaVariant | undefined): ChromaVariantDef {
  return CHROMA_VARIANT_DEFS.find((def) => def.id === id) ?? CHROMA_VARIANT_DEFS[0];
}

/** Animated chroma speed steps: 0 = off, 1/2/3 = slow/medium/fast. */
export const CHROMA_SPEEDS: readonly { speed: number; labelKey: string; duration: string }[] = [
  { speed: 1, labelKey: 'tvEditor.speedSlow', duration: '14s' },
  { speed: 2, labelKey: 'tvEditor.speedMedium', duration: '7s' },
  { speed: 3, labelKey: 'tvEditor.speedFast', duration: '3s' },
];

export function chromaDuration(speed: number | undefined): string {
  const entry = CHROMA_SPEEDS.find((s) => s.speed === speed);
  return entry ? entry.duration : '7s';
}
