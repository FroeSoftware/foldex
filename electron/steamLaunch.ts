/**
 * Silent Steam launching: `steam -silent steam://rungameid/<id>`
 * sends a cold Steam start to the tray and straight into the game
 * instead of opening Steam's main window. Steam still owns and
 * runs Proton — Nassau only launches through Steam.
 */

export type SteamLaunchPlan =
  | { kind: 'spawn'; binary: string; args: string[] }
  | { kind: 'external'; url: string };

/** Args for a silent launch, or null for an invalid app id. */
export function steamSilentArgs(appId: string): string[] | null {
  if (!/^\d{1,12}$/.test(appId)) return null;
  return ['-silent', `steam://rungameid/${appId}`];
}

/**
 * Pick the launch route: spawn the resolved steam binary silently
 * when one exists, otherwise fall back to handing the steam:// URL
 * to the system handler.
 */
export function chooseSteamLaunch(
  appId: string,
  steamBinary: string | null
): SteamLaunchPlan | null {
  const args = steamSilentArgs(appId);
  if (!args) return null;
  if (steamBinary) return { kind: 'spawn', binary: steamBinary, args };
  return { kind: 'external', url: args[1] };
}
