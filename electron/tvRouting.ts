/**
 * TV-remote routing scope (user's pick, 2026-12-20): "TV mode only,
 * hand off to games."
 *
 * System mouse/keyboard control, system volume, and MPRIS external
 * player routing are live only while TV mode is active. The desktop
 * UI with a manually enabled remote keeps the legacy behavior
 * (in-app pointer, internal volumes, Nassau player/menu music).
 *
 * While a game Nassau launched is in front, the phone goes quiet
 * except Home: no pointer, no keys, no D-pad system keys, no
 * play/pause/fullscreen routing, and volume/mute quiet too. An
 * MPRIS player reporting Playing means the front app is media, not
 * a game, so the phone stays live. Nassau regaining focus also ends
 * the handoff (the focus event clears the game flag in main; this
 * function treats focused Nassau as never quiet as a second guard).
 */

export interface TvRoutingInput {
  tvMode: boolean;
  /** A game Nassau launched (Steam/.exe/emulator) is believed front. */
  gameActive: boolean;
  /** An MPRIS target currently reports PlaybackStatus Playing. */
  mprisPlaying: boolean;
  /** The main or player window currently has focus. */
  nassauFocused: boolean;
}

export interface TvRouting {
  /** Game handoff: drop every remote command except Home. */
  quiet: boolean;
  /** Pointer/keyboard commands may drive the real desktop. */
  systemInput: boolean;
  /** Volume/mute commands may drive the system sink. */
  systemVolume: boolean;
  /** Play/pause/fullscreen may route to an MPRIS external player. */
  mprisRouting: boolean;
}

export function decideTvRouting(input: TvRoutingInput): TvRouting {
  const quiet =
    input.tvMode && input.gameActive && !input.mprisPlaying && !input.nassauFocused;
  const live = input.tvMode && !quiet;
  return {
    quiet,
    systemInput: live,
    systemVolume: live,
    mprisRouting: live,
  };
}
