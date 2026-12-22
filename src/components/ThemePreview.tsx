import React from 'react';
import { TvThemeInfo } from '../types';
import { tvThemeBackground, tvThemeCssVars } from '../utils/tvTheme';

/**
 * Live mini-preview of the TV home screen in one theme: rail, cards,
 * and a focus ring, all styled from the theme's tokens. Round 2
 * previews are structural: a top rail draws across the top, hero
 * shows its backdrop panel, grid wraps, list stacks wide rows, and
 * card size changes how many cards fit. Purely presentational
 * (aria-hidden); used by the desktop theme manager and the TV
 * settings selector.
 */
export const ThemePreview: React.FC<{ theme: TvThemeInfo; large?: boolean }> = ({
  theme,
  large,
}) => {
  const vars = tvThemeCssVars(theme) as React.CSSProperties;
  /* Default paints no theme background; its preview follows the
     desktop scheme like the real TV shell does. */
  const background = tvThemeBackground(theme) ?? 'var(--bg-app)';
  const t = theme.tokens;
  const iconsRail = t.rail.mode === 'icons';
  const cardsClass = [
    'theme-preview-cards',
    t.home.layout === 'grid' ? 'is-grid' : '',
    t.section.view === 'list' ? 'is-list' : '',
    t.card.size === 'compact' ? 'is-compact' : '',
    t.card.size === 'large' ? 'is-large' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <span
      className={`theme-preview ${large ? 'theme-preview-large' : ''}`}
      style={{ ...vars, background }}
      data-layout-rail={t.rail.position}
      aria-hidden="true"
    >
      <span className="theme-preview-dim" />
      <span className="theme-preview-rail">
        <span className="theme-preview-rail-dot is-active" />
        <span className="theme-preview-rail-dot" />
        <span className="theme-preview-rail-dot" />
        {!iconsRail && <span className="theme-preview-rail-label" />}
      </span>
      <span className="theme-preview-main">
        {t.home.layout === 'hero' && <span className="theme-preview-hero" />}
        <span className="theme-preview-title" />
        <span className={cardsClass}>
          <span className="theme-preview-card" />
          <span className="theme-preview-card is-focused" />
          <span className="theme-preview-card" />
          {t.home.layout === 'grid' && (
            <>
              <span className="theme-preview-card" />
              <span className="theme-preview-card" />
              <span className="theme-preview-card" />
            </>
          )}
        </span>
      </span>
    </span>
  );
};
