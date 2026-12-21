/**
 * Phone-remote routing scope (user's picks, 2026-12-20): the
 * trackpad drives the system mouse in desktop mode and TV mode
 * alike, with a game handoff in both.
 *
 * System mouse/keyboard control, system volume, and MPRIS
 * external-player routing are all live whenever the remote is
 * enabled, in desktop mode and TV mode alike.
 *
 * While a game Nassau launched is in front, the phone goes quiet
 * except Home and Back (Back closes the game): no pointer, no
 * keys, no D-pad system keys, no play/pause/fullscreen routing,
 * and volume/mute quiet too. Only a launch-matched MPRIS player
 * reporting Playing (the file Nassau itself opened, still
 * playing) means the front app is media, not a game, so the phone
 * stays live — background music from any other player never
 * defeats the handoff (tightened 2026-12-20). Nassau regaining
 * focus also ends the handoff (the focus event clears the game
 * flag in main; this function treats focused Nassau as never
 * quiet as a second guard).
 */

export interface TvRoutingInput {
  /** The phone remote server is enabled. */
  remoteEnabled: boolean;
  /** TV (10-foot) mode is active. Reported for status display. */
  tvMode: boolean;
  /** A game Nassau launched (Steam/.exe/emulator) is believed front. */
  gameActive: boolean;
  /**
   * The launch-matched MPRIS target (file Nassau last opened)
   * currently reports PlaybackStatus Playing. Non-matching players
   * never set this — see selectMprisTarget.
   */
  mprisPlaying: boolean;
  /** The main or player window currently has focus. */
  nassauFocused: boolean;
}

export interface TvRouting {
  /** Game handoff: drop every remote command except Home/Back. */
  quiet: boolean;
  /** Pointer/keyboard commands may drive the real desktop. */
  systemInput: boolean;
  /** Volume/mute commands may drive the system sink. */
  systemVolume: boolean;
  /** Play/pause/fullscreen may route to an MPRIS external player. */
  mprisRouting: boolean;
}

/**
 * While a game is front (quiet), Home and Back stay live: Home
 * raises Nassau and leaves the game running; Back closes the
 * Nassau-launched game and raises Nassau. Everything else drops.
 */
export function commandLiveDuringQuiet(command: {
  type: string;
  key?: string;
}): boolean {
  if (command.type === 'home') return true;
  return command.type === 'nav' && command.key === 'back';
}

export function decideTvRouting(input: TvRoutingInput): TvRouting {
  const quiet =
    input.gameActive && !input.mprisPlaying && !input.nassauFocused;
  // Input, volume, and MPRIS routing all follow the remote in
  // both modes (user's pick, 2026-12-20).
  const volumeMprisLive = input.remoteEnabled && !quiet;
  return {
    quiet,
    systemInput: input.remoteEnabled && !quiet,
    systemVolume: volumeMprisLive,
    mprisRouting: volumeMprisLive,
  };
}
