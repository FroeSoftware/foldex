import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { ChromaVariant, TvThemeTokens } from '../../types';
import { TranslateFn } from '../../i18n';
import { focusTvFirst } from '../../utils/tvFocus';
import {
  CHROMA_SPEEDS,
  CHROMA_VARIANT_DEFS,
  COLOR_SWATCHES,
  GRADIENT_PRESETS,
  Hsv,
  chromaVariantDef,
  hexToHsv,
  hsvToHex,
} from '../../utils/tvColor';

/**
 * TV theme editor: edits a draft copy of the active theme's tokens.
 * Every change flows up through onDraftChange so TvShell can apply
 * it live to the shell CSS vars (the real UI behind the editor is
 * the preview). Saving always creates a new theme in main; Back
 * discards the draft. All controls are D-pad focusable; sliders
 * adjust with Left/Right (bumpers step faster) via the
 * 'nassau:tv-slider' event TvShell dispatches.
 */

export type EditorView = 'main' | 'picker' | 'gradient' | 'chroma' | 'save';

type ColorKey = keyof TvThemeTokens['colors'];
type PickerTarget = ColorKey | 'gradientFrom' | 'gradientTo';

const COLOR_KEYS: { key: ColorKey; labelKey: string }[] = [
  { key: 'bg', labelKey: 'tvEditor.colorBg' },
  { key: 'surface', labelKey: 'tvEditor.colorSurface' },
  { key: 'card', labelKey: 'tvEditor.colorCard' },
  { key: 'text', labelKey: 'tvEditor.colorText' },
  { key: 'muted', labelKey: 'tvEditor.colorMuted' },
  { key: 'accent', labelKey: 'tvEditor.colorAccent' },
  { key: 'focus', labelKey: 'tvEditor.colorFocus' },
];

const KEYBOARD_ROWS = ['1234567890', 'QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'];

/** Slider step sizes per slider id (Left/Right = 1 step). */
const SLIDER_STEPS: Record<string, number> = {
  hue: 5,
  sat: 2,
  val: 2,
  dim: 0.05,
  angle: 5,
};

export interface TvThemeEditorProps {
  t: TranslateFn;
  draft: TvThemeTokens;
  baseName: string;
  onDraftChange: (draft: TvThemeTokens) => void;
  onReset: () => void;
  onDiscard: () => void;
  /** Incremented by TvShell on each Back press while the editor is open. */
  backSignal: number;
  saveName: string;
  onSaveNameChange: (name: string) => void;
  onSave: () => void;
  saving: boolean;
  saveError: string | null;
  savedName: string | null;
  onDone: () => void;
}

export const TvThemeEditor: React.FC<TvThemeEditorProps> = (props) => {
  const { t, draft } = props;
  const [view, setView] = useState<EditorView>('main');
  const [pickerTarget, setPickerTarget] = useState<PickerTarget>('accent');
  const [pickerReturn, setPickerReturn] = useState<EditorView>('main');
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(draft.colors.accent));
  const [shift, setShift] = useState(false);
  const viewRef = useRef(view);
  viewRef.current = view;
  const pickerReturnRef = useRef(pickerReturn);
  pickerReturnRef.current = pickerReturn;
  /* Latest draft/HSV for slider steps: rapid D-pad repeats can
     arrive before React re-renders, so steps read refs, not the
     render closure, and every step composes. */
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const hsvRef = useRef(hsv);
  hsvRef.current = hsv;

  /* Land focus deterministically on each sub-screen, anchored to
     the top so the sub-screen title is never scrolled off. */
  useEffect(() => {
    document.querySelector('.tv-main')?.scrollTo({ top: 0 });
    const raf = window.requestAnimationFrame(() => focusTvFirst());
    return () => window.cancelAnimationFrame(raf);
  }, [view, props.savedName]);

  /* Back unwinds one editor layer: picker -> its opener, other
     sub-screens -> main, main -> discard (TvShell drops the draft
     and the live preview reverts with it). */
  const lastBackSignal = useRef(props.backSignal);
  useEffect(() => {
    if (props.backSignal === lastBackSignal.current) return;
    lastBackSignal.current = props.backSignal;
    if (props.savedName) {
      props.onDone();
      return;
    }
    const current = viewRef.current;
    if (current === 'picker') setView(pickerReturnRef.current);
    else if (current !== 'main') setView('main');
    else props.onDiscard();
  }, [props]);

  const targetHex = useCallback(
    (target: PickerTarget): string => {
      if (target === 'gradientFrom') return draft.background.gradient?.from ?? draft.colors.bg;
      if (target === 'gradientTo') return draft.background.gradient?.to ?? draft.colors.accent;
      return draft.colors[target];
    },
    [draft]
  );

  const applyHex = useCallback(
    (target: PickerTarget, hex: string) => {
      const current = draftRef.current;
      const next: TvThemeTokens = {
        ...current,
        colors: { ...current.colors },
        background: { ...current.background },
        /* A hand-picked color forks away from a chroma variant:
           the variant's accent/gradient stay as static values. */
        chroma: current.chroma ? { ...current.chroma, mode: 'static' } : current.chroma,
      };
      if (target === 'gradientFrom' || target === 'gradientTo') {
        const gradient = next.background.gradient ?? {
          from: current.colors.bg,
          to: current.colors.accent,
          angle: 160,
        };
        next.background = {
          ...next.background,
          kind: 'gradient',
          gradient:
            target === 'gradientFrom' ? { ...gradient, from: hex } : { ...gradient, to: hex },
        };
      } else {
        next.colors[target] = hex;
        if (target === 'bg' && next.background.kind === 'solid') {
          next.background = { ...next.background, color: hex };
        }
      }
      draftRef.current = next;
      props.onDraftChange(next);
    },
    [props]
  );

  const openPicker = (target: PickerTarget, returnTo: EditorView) => {
    setPickerTarget(target);
    setPickerReturn(returnTo);
    setHsv(hexToHsv(targetHex(target)));
    setView('picker');
  };

  const setHsvAndApply = useCallback(
    (next: Hsv) => {
      hsvRef.current = next;
      setHsv(next);
      applyHex(pickerTarget, hsvToHex(next));
    },
    [applyHex, pickerTarget]
  );

  /* D-pad slider steps dispatched by TvShell (Left/Right, bumpers). */
  useEffect(() => {
    const onSlider = (event: Event) => {
      const detail = (event as CustomEvent<{ id: string; delta: number }>).detail;
      if (!detail) return;
      const step = (SLIDER_STEPS[detail.id] ?? 1) * detail.delta;
      const currentHsv = hsvRef.current;
      const current = draftRef.current;
      if (detail.id === 'hue') {
        setHsvAndApply({ ...currentHsv, h: (currentHsv.h + step + 360) % 360 });
      } else if (detail.id === 'sat') {
        setHsvAndApply({ ...currentHsv, s: clamp(currentHsv.s + step, 0, 100) });
      } else if (detail.id === 'val') {
        setHsvAndApply({ ...currentHsv, v: clamp(currentHsv.v + step, 0, 100) });
      } else if (detail.id === 'dim') {
        const next: TvThemeTokens = {
          ...current,
          background: {
            ...current.background,
            dim: round2(clamp(current.background.dim + step, 0, 0.85)),
          },
        };
        draftRef.current = next;
        props.onDraftChange(next);
      } else if (detail.id === 'angle') {
        const gradient = current.background.gradient ?? {
          from: current.colors.bg,
          to: current.colors.accent,
          angle: 160,
        };
        const next: TvThemeTokens = {
          ...current,
          chroma: current.chroma ? { ...current.chroma, mode: 'static' } : current.chroma,
          background: {
            ...current.background,
            kind: 'gradient',
            gradient: { ...gradient, angle: Math.round(clamp(gradient.angle + step, 0, 360)) },
          },
        };
        draftRef.current = next;
        props.onDraftChange(next);
      }
    };
    window.addEventListener('nassau:tv-slider', onSlider);
    return () => window.removeEventListener('nassau:tv-slider', onSlider);
  }, [props, setHsvAndApply]);

  const sliderClick = (id: string) => (event: React.MouseEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const fraction = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    if (id === 'hue') setHsvAndApply({ ...hsv, h: Math.round(fraction * 360) });
    else if (id === 'sat') setHsvAndApply({ ...hsv, s: Math.round(fraction * 100) });
    else if (id === 'val') setHsvAndApply({ ...hsv, v: Math.round(fraction * 100) });
    else if (id === 'dim') {
      props.onDraftChange({
        ...draft,
        background: { ...draft.background, dim: round2(fraction * 0.85) },
      });
    } else if (id === 'angle') {
      const gradient = draft.background.gradient ?? {
        from: draft.colors.bg,
        to: draft.colors.accent,
        angle: 160,
      };
      props.onDraftChange({
        ...draft,
        chroma: draft.chroma ? { ...draft.chroma, mode: 'static' } : draft.chroma,
        background: {
          ...draft.background,
          kind: 'gradient',
          gradient: { ...gradient, angle: Math.round(fraction * 360) },
        },
      });
    }
  };

  const renderSlider = (
    id: string,
    label: string,
    value: number,
    min: number,
    max: number,
    display: string,
    trackBackground: string,
    first = false
  ) => (
    <div className="tv-editor-slider-row" key={id}>
      <span className="tv-editor-slider-label">{label}</span>
      <div
        className="tv-editor-slider"
        role="slider"
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={Math.round(value)}
        data-tv-focusable="true"
        data-tv-id={`slider-${id}`}
        data-tv-slider={id}
        data-tv-focus-first={first ? 'true' : undefined}
        onClick={sliderClick(id)}
      >
        <div className="tv-editor-slider-track" style={{ background: trackBackground }}>
          <div
            className="tv-editor-slider-thumb"
            style={{ left: `${((value - min) / (max - min)) * 100}%` }}
          />
        </div>
      </div>
      <span className="tv-editor-slider-value">{display}</span>
    </div>
  );

  const chroma = draft.chroma ?? { mode: 'static' as const };
  const gradient = draft.background.gradient ?? {
    from: draft.colors.bg,
    to: draft.colors.accent,
    angle: 160,
  };

  const applyGradientPreset = (preset: (typeof GRADIENT_PRESETS)[number]) => {
    props.onDraftChange({
      ...draft,
      chroma: draft.chroma ? { ...draft.chroma, mode: 'static' } : draft.chroma,
      background: {
        ...draft.background,
        kind: 'gradient',
        gradient: { from: preset.from, to: preset.to, angle: preset.angle },
      },
    });
  };

  const applyChromaVariant = (id: ChromaVariant) => {
    const def = chromaVariantDef(id);
    props.onDraftChange({
      ...draft,
      colors: { ...draft.colors, accent: def.accent, focus: def.accent },
      background: { ...draft.background, kind: 'gradient', gradient: { ...def.gradient } },
      chroma: { mode: 'variant', variant: id, speed: draft.chroma?.speed ?? 2 },
    });
  };

  const setChromaMode = (mode: 'static' | 'variant' | 'animated') => {
    if (mode === 'variant') {
      applyChromaVariant(draft.chroma?.variant ?? 'spectrum');
      return;
    }
    props.onDraftChange({
      ...draft,
      chroma: {
        mode,
        variant: draft.chroma?.variant ?? 'spectrum',
        speed: draft.chroma?.speed ?? 2,
      },
    });
  };

  const pickerLabel =
    pickerTarget === 'gradientFrom'
      ? t('tvEditor.gradientFrom')
      : pickerTarget === 'gradientTo'
        ? t('tvEditor.gradientTo')
        : t(COLOR_KEYS.find((c) => c.key === pickerTarget)?.labelKey ?? 'tvEditor.colors');

  return (
    <div className="tv-editor" data-tv-editor-view={view}>
      {view === 'main' && (
        <>
          <h2 className="tv-row-title">{t('tvEditor.title')}</h2>
          <p className="tv-settings-note">
            {t('tvEditor.editingBase', { name: props.baseName })}
          </p>
          <p className="tv-settings-note">{t('tvEditor.liveNote')}</p>

          <h3 className="tv-editor-heading">{t('tvEditor.colors')}</h3>
          <div className="tv-editor-color-grid">
            {COLOR_KEYS.map(({ key, labelKey }, idx) => (
              <button
                type="button"
                key={key}
                className="tv-editor-color-btn"
                data-tv-focusable="true"
                data-tv-id={`color-${key}`}
                data-tv-focus-first={idx === 0 ? 'true' : undefined}
                onClick={() => openPicker(key, 'main')}
              >
                <span
                  className="tv-editor-swatch"
                  style={{ background: draft.colors[key] }}
                  aria-hidden="true"
                />
                <span className="tv-editor-color-name">{t(labelKey)}</span>
                <span className="tv-editor-color-hex">{draft.colors[key]}</span>
              </button>
            ))}
          </div>

          <h3 className="tv-editor-heading">{t('tvEditor.background')}</h3>
          <div className="tv-lang-row">
            <button
              type="button"
              className={`tv-lang-choice ${draft.background.kind === 'solid' ? 'is-active' : ''}`}
              data-tv-focusable="true"
              data-tv-id="bg-solid"
              aria-pressed={draft.background.kind === 'solid'}
              onClick={() =>
                props.onDraftChange({
                  ...draft,
                  chroma: draft.chroma ? { ...draft.chroma, mode: 'static' } : draft.chroma,
                  background: { ...draft.background, kind: 'solid', color: draft.colors.bg },
                })
              }
            >
              {t('tvEditor.bgSolid')}
            </button>
            <button
              type="button"
              className={`tv-lang-choice ${draft.background.kind === 'gradient' ? 'is-active' : ''}`}
              data-tv-focusable="true"
              data-tv-id="bg-gradient"
              aria-pressed={draft.background.kind === 'gradient'}
              onClick={() =>
                props.onDraftChange({
                  ...draft,
                  background: { ...draft.background, kind: 'gradient', gradient },
                })
              }
            >
              {t('tvEditor.bgGradient')}
            </button>
            <button
              type="button"
              className="tv-action-btn"
              data-tv-focusable="true"
              data-tv-id="open-gradients"
              onClick={() => setView('gradient')}
            >
              {t('tvEditor.gradients')}
            </button>
          </div>
          <div
            className="tv-editor-gradient-strip"
            style={{
              background:
                draft.background.kind === 'gradient'
                  ? `linear-gradient(${gradient.angle}deg, ${gradient.from}, ${gradient.to})`
                  : draft.colors.bg,
            }}
            aria-hidden="true"
          />
          {renderSlider(
            'dim',
            t('tvEditor.dim'),
            draft.background.dim,
            0,
            0.85,
            `${Math.round(draft.background.dim * 100)}%`,
            'linear-gradient(90deg, #ffffff, #000000)'
          )}

          <h3 className="tv-editor-heading">{t('tvEditor.chroma')}</h3>
          <div className="tv-lang-row">
            <button
              type="button"
              className="tv-action-btn"
              data-tv-focusable="true"
              data-tv-id="open-chroma"
              onClick={() => setView('chroma')}
            >
              {chroma.mode === 'animated'
                ? t('tvEditor.chromaAnimated')
                : chroma.mode === 'variant'
                  ? `${t('tvEditor.chromaVariants')} · ${t(chromaVariantDef(chroma.variant).labelKey)}`
                  : t('tvEditor.chromaStatic')}
            </button>
          </div>
          <p className="tv-settings-note">{t('tvEditor.chromaNote')}</p>

          <div className="tv-editor-actions">
            <button
              type="button"
              className="tv-action-btn tv-editor-save-btn"
              data-tv-focusable="true"
              data-tv-id="editor-save"
              onClick={() => setView('save')}
            >
              {t('tvEditor.save')}
            </button>
            <button
              type="button"
              className="tv-action-btn"
              data-tv-focusable="true"
              data-tv-id="editor-reset"
              onClick={props.onReset}
            >
              {t('tvEditor.reset')}
            </button>
            <button
              type="button"
              className="tv-action-btn"
              data-tv-focusable="true"
              data-tv-id="editor-discard"
              onClick={props.onDiscard}
            >
              {t('tvEditor.discard')}
            </button>
          </div>
        </>
      )}

      {view === 'picker' && (
        <>
          <h2 className="tv-row-title">{pickerLabel}</h2>
          <div className="tv-editor-picker-head">
            <span
              className="tv-editor-picker-preview"
              style={{ background: targetHex(pickerTarget) }}
              aria-hidden="true"
            />
            <span className="tv-editor-picker-hex">{targetHex(pickerTarget)}</span>
          </div>
          <h3 className="tv-editor-heading">{t('tvEditor.swatches')}</h3>
          <div className="tv-editor-swatch-grid">
            {COLOR_SWATCHES.map((hex, idx) => (
              <button
                type="button"
                key={hex}
                className={`tv-editor-swatch-btn ${
                  targetHex(pickerTarget).toLowerCase() === hex ? 'is-active' : ''
                }`}
                style={{ background: hex }}
                aria-label={hex}
                data-tv-focusable="true"
                data-tv-id={`swatch-${idx}`}
                data-tv-focus-first={idx === 0 ? 'true' : undefined}
                onClick={() => {
                  applyHex(pickerTarget, hex);
                  setHsv(hexToHsv(hex));
                }}
              />
            ))}
          </div>
          {renderSlider(
            'hue',
            t('tvEditor.hue'),
            hsv.h,
            0,
            360,
            `${Math.round(hsv.h)}°`,
            'linear-gradient(90deg, #ff0000, #ffff00, #00ff00, #00ffff, #0000ff, #ff00ff, #ff0000)'
          )}
          {renderSlider(
            'sat',
            t('tvEditor.saturation'),
            hsv.s,
            0,
            100,
            `${Math.round(hsv.s)}%`,
            `linear-gradient(90deg, ${hsvToHex({ ...hsv, s: 0 })}, ${hsvToHex({ ...hsv, s: 100 })})`
          )}
          {renderSlider(
            'val',
            t('tvEditor.value'),
            hsv.v,
            0,
            100,
            `${Math.round(hsv.v)}%`,
            `linear-gradient(90deg, #000000, ${hsvToHex({ ...hsv, v: 100 })})`
          )}
          <div className="tv-editor-actions">
            <button
              type="button"
              className="tv-action-btn tv-editor-save-btn"
              data-tv-focusable="true"
              data-tv-id="picker-done"
              onClick={() => setView(pickerReturn)}
            >
              {t('tvEditor.done')}
            </button>
          </div>
        </>
      )}

      {view === 'gradient' && (
        <>
          <h2 className="tv-row-title">{t('tvEditor.gradients')}</h2>
          <div className="tv-editor-gradient-grid">
            {GRADIENT_PRESETS.map((preset, idx) => (
              <button
                type="button"
                key={preset.id}
                className={`tv-editor-gradient-btn ${
                  draft.background.kind === 'gradient' &&
                  gradient.from === preset.from &&
                  gradient.to === preset.to &&
                  gradient.angle === preset.angle
                    ? 'is-active'
                    : ''
                }`}
                data-tv-focusable="true"
                data-tv-id={`gradient-${preset.id}`}
                data-tv-focus-first={idx === 0 ? 'true' : undefined}
                onClick={() => applyGradientPreset(preset)}
              >
                <span
                  className="tv-editor-gradient-preview"
                  style={{
                    background: `linear-gradient(${preset.angle}deg, ${preset.from}, ${preset.to})`,
                  }}
                  aria-hidden="true"
                />
                <span>{t(preset.labelKey)}</span>
              </button>
            ))}
          </div>
          <h3 className="tv-editor-heading">{t('tvEditor.customGradient')}</h3>
          <div className="tv-editor-color-grid">
            <button
              type="button"
              className="tv-editor-color-btn"
              data-tv-focusable="true"
              data-tv-id="gradient-from"
              onClick={() => openPicker('gradientFrom', 'gradient')}
            >
              <span
                className="tv-editor-swatch"
                style={{ background: gradient.from }}
                aria-hidden="true"
              />
              <span className="tv-editor-color-name">{t('tvEditor.gradientFrom')}</span>
              <span className="tv-editor-color-hex">{gradient.from}</span>
            </button>
            <button
              type="button"
              className="tv-editor-color-btn"
              data-tv-focusable="true"
              data-tv-id="gradient-to"
              onClick={() => openPicker('gradientTo', 'gradient')}
            >
              <span
                className="tv-editor-swatch"
                style={{ background: gradient.to }}
                aria-hidden="true"
              />
              <span className="tv-editor-color-name">{t('tvEditor.gradientTo')}</span>
              <span className="tv-editor-color-hex">{gradient.to}</span>
            </button>
          </div>
          {renderSlider(
            'angle',
            t('tvEditor.angle'),
            gradient.angle,
            0,
            360,
            `${Math.round(gradient.angle)}°`,
            `linear-gradient(90deg, ${gradient.from}, ${gradient.to})`
          )}
          <div className="tv-editor-actions">
            <button
              type="button"
              className="tv-action-btn tv-editor-save-btn"
              data-tv-focusable="true"
              data-tv-id="gradient-done"
              onClick={() => setView('main')}
            >
              {t('tvEditor.done')}
            </button>
          </div>
        </>
      )}

      {view === 'chroma' && (
        <>
          <h2 className="tv-row-title">{t('tvEditor.chroma')}</h2>
          <p className="tv-settings-note">{t('tvEditor.chromaNote')}</p>
          <div className="tv-lang-row">
            {(
              [
                ['static', 'tvEditor.chromaStatic'],
                ['variant', 'tvEditor.chromaVariants'],
                ['animated', 'tvEditor.chromaAnimated'],
              ] as const
            ).map(([mode, labelKey], idx) => (
              <button
                type="button"
                key={mode}
                className={`tv-lang-choice ${chroma.mode === mode ? 'is-active' : ''}`}
                data-tv-focusable="true"
                data-tv-id={`chroma-mode-${mode}`}
                data-tv-focus-first={idx === 0 ? 'true' : undefined}
                aria-pressed={chroma.mode === mode}
                onClick={() => setChromaMode(mode)}
              >
                {t(labelKey)}
              </button>
            ))}
          </div>

          {chroma.mode === 'variant' && (
            <div className="tv-editor-gradient-grid">
              {CHROMA_VARIANT_DEFS.map((def) => (
                <button
                  type="button"
                  key={def.id}
                  className={`tv-editor-gradient-btn ${chroma.variant === def.id ? 'is-active' : ''}`}
                  data-tv-focusable="true"
                  data-tv-id={`chroma-variant-${def.id}`}
                  aria-pressed={chroma.variant === def.id}
                  onClick={() => applyChromaVariant(def.id)}
                >
                  <span
                    className="tv-editor-gradient-preview"
                    style={{
                      background: `linear-gradient(${def.gradient.angle}deg, ${def.gradient.from}, ${def.gradient.to})`,
                    }}
                    aria-hidden="true"
                  />
                  <span className="tv-editor-variant-name">
                    <span
                      className="tv-editor-variant-dot"
                      style={{ background: def.accent }}
                      aria-hidden="true"
                    />
                    {t(def.labelKey)}
                  </span>
                </button>
              ))}
            </div>
          )}

          {chroma.mode === 'animated' && (
            <>
              <h3 className="tv-editor-heading">{t('tvEditor.speed')}</h3>
              <div className="tv-lang-row">
                {CHROMA_SPEEDS.map(({ speed, labelKey }) => (
                  <button
                    type="button"
                    key={speed}
                    className={`tv-lang-choice ${(chroma.speed ?? 2) === speed ? 'is-active' : ''}`}
                    data-tv-focusable="true"
                    data-tv-id={`chroma-speed-${speed}`}
                    aria-pressed={(chroma.speed ?? 2) === speed}
                    onClick={() =>
                      props.onDraftChange({
                        ...draft,
                        chroma: {
                          mode: 'animated',
                          variant: chroma.variant ?? 'spectrum',
                          speed,
                        },
                      })
                    }
                  >
                    {t(labelKey)}
                  </button>
                ))}
              </div>
            </>
          )}
          <p className="tv-settings-note">{t('tvEditor.chromaManualNote')}</p>
          <div className="tv-editor-actions">
            <button
              type="button"
              className="tv-action-btn tv-editor-save-btn"
              data-tv-focusable="true"
              data-tv-id="chroma-done"
              onClick={() => setView('main')}
            >
              {t('tvEditor.done')}
            </button>
          </div>
        </>
      )}

      {view === 'save' &&
        (props.savedName ? (
          <>
            <h2 className="tv-row-title">{t('tvEditor.saveTitle')}</h2>
            <p className="tv-editor-saved" role="status">
              <Check size={28} aria-hidden="true" />
              {t('tvEditor.saved', { name: props.savedName })}
            </p>
            <div className="tv-editor-actions">
              <button
                type="button"
                className="tv-action-btn tv-editor-save-btn"
                data-tv-focusable="true"
                data-tv-id="save-done"
                data-tv-focus-first="true"
                onClick={props.onDone}
              >
                {t('tvEditor.done')}
              </button>
            </div>
          </>
        ) : (
          <>
            <h2 className="tv-row-title">{t('tvEditor.saveTitle')}</h2>
            <p className="tv-settings-note">{t('tvEditor.nameHint')}</p>
            <div className="tv-search-box" role="status" aria-label={t('tvEditor.nameLabel')}>
              <span className="tv-search-query">{props.saveName || t('tvEditor.nameLabel')}</span>
              <span className="tv-search-caret" aria-hidden="true" />
            </div>
            <div className="tv-keyboard" role="group" aria-label={t('tv.keyboard')}>
              {KEYBOARD_ROWS.map((row) => (
                <div className="tv-key-row" key={row}>
                  {row.split('').map((ch) => {
                    const letter = shift || /\d/.test(ch) ? ch : ch.toLowerCase();
                    return (
                      <button
                        type="button"
                        key={ch}
                        className="tv-key"
                        data-tv-focusable="true"
                        data-tv-id={`name-key-${ch}`}
                        data-tv-focus-first={ch === '1' ? 'true' : undefined}
                        onClick={() =>
                          props.onSaveNameChange((props.saveName + letter).slice(0, 60))
                        }
                      >
                        {letter}
                      </button>
                    );
                  })}
                </div>
              ))}
              <div className="tv-key-row">
                <button
                  type="button"
                  className={`tv-key tv-key-wide ${shift ? 'is-active' : ''}`}
                  data-tv-focusable="true"
                  data-tv-id="name-key-shift"
                  aria-pressed={shift}
                  onClick={() => setShift((s) => !s)}
                >
                  {t('tvEditor.keyShift')}
                </button>
                <button
                  type="button"
                  className="tv-key tv-key-wide"
                  data-tv-focusable="true"
                  data-tv-id="name-key-space"
                  onClick={() => props.onSaveNameChange((props.saveName + ' ').slice(0, 60))}
                >
                  {t('tv.keySpace')}
                </button>
                <button
                  type="button"
                  className="tv-key tv-key-wide"
                  data-tv-focusable="true"
                  data-tv-id="name-key-backspace"
                  onClick={() => props.onSaveNameChange(props.saveName.slice(0, -1))}
                >
                  {t('tv.keyDelete')}
                </button>
                <button
                  type="button"
                  className="tv-key tv-key-wide"
                  data-tv-focusable="true"
                  data-tv-id="name-key-clear"
                  onClick={() => props.onSaveNameChange('')}
                >
                  {t('common.clear')}
                </button>
              </div>
            </div>
            {props.saveError && (
              <p className="tv-editor-error" role="alert">
                {props.saveError}
              </p>
            )}
            <div className="tv-editor-actions">
              <button
                type="button"
                className="tv-action-btn tv-editor-save-btn"
                data-tv-focusable="true"
                data-tv-id="save-confirm"
                disabled={props.saving}
                onClick={props.onSave}
              >
                {props.saving ? t('tvEditor.saving') : t('tvEditor.save')}
              </button>
              <button
                type="button"
                className="tv-action-btn"
                data-tv-focusable="true"
                data-tv-id="save-back"
                onClick={() => setView('main')}
              >
                {t('tvEditor.back')}
              </button>
            </div>
          </>
        ))}
    </div>
  );
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
