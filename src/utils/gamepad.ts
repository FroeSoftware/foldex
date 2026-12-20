import type { TvRemoteCommand } from '../types';

/**
 * Gamepad mapping for TV mode (and focused desktop use).
 *
 * The mapper is pure: synthetic pad snapshots + a clock go in,
 * remote commands come out. The renderer polls the real Gamepad
 * API and forwards every command through the same main-process
 * dispatch path as the phone remote.
 */

export interface GamepadButtonLike {
  pressed: boolean;
  value: number;
}

export interface GamepadLike {
  id: string;
  index: number;
  connected: boolean;
  mapping?: string;
  axes: readonly number[];
  buttons: readonly GamepadButtonLike[];
  vibrationActuator?: {
    playEffect?: (
      type: string,
      params: { duration: number; weakMagnitude: number; strongMagnitude: number }
    ) => Promise<unknown> | unknown;
  } | null;
}

export interface ConnectedGamepadInfo {
  index: number;
  id: string;
}

export interface GamepadDispatch {
  command: TvRemoteCommand;
  padIndex: number;
  /** True for Select: the caller should fire a short rumble tick. */
  rumble?: boolean;
}

export const GAMEPAD_DEADZONE = 0.35;
export const GAMEPAD_REPEAT_DELAY_MS = 350;
export const GAMEPAD_REPEAT_MS = 120;
export const GAMEPAD_VOLUME_DELTA = 0.05;

const BUTTON = {
  select: 0, // A / Cross
  back: 1, // B / Circle
  options: 3, // Y / Triangle
  bumperLeft: 4,
  bumperRight: 5,
  triggerLeft: 6,
  triggerRight: 7,
  playPause: 8, // Back / Select / View
  home: 9, // Start / Menu
  dpadUp: 12,
  dpadDown: 13,
  dpadLeft: 14,
  dpadRight: 15,
} as const;

type Direction = 'up' | 'down' | 'left' | 'right';

interface PadState {
  prevButtons: boolean[];
  direction: Direction | null;
  directionSince: number;
  directionLastAt: number;
  volumeDirection: -1 | 0 | 1;
  volumeSince: number;
  volumeLastAt: number;
}

function buttonPressed(pad: GamepadLike, index: number): boolean {
  const button = pad.buttons[index];
  if (!button) return false;
  return button.pressed === true || (button.value ?? 0) > GAMEPAD_DEADZONE;
}

function stickDirection(pad: GamepadLike): Direction | null {
  const x = pad.axes[0] ?? 0;
  const y = pad.axes[1] ?? 0;
  if (Math.max(Math.abs(x), Math.abs(y)) <= GAMEPAD_DEADZONE) return null;
  if (Math.abs(x) > Math.abs(y)) return x > 0 ? 'right' : 'left';
  return y > 0 ? 'down' : 'up';
}

function padDirection(pad: GamepadLike): Direction | null {
  if (buttonPressed(pad, BUTTON.dpadUp)) return 'up';
  if (buttonPressed(pad, BUTTON.dpadDown)) return 'down';
  if (buttonPressed(pad, BUTTON.dpadLeft)) return 'left';
  if (buttonPressed(pad, BUTTON.dpadRight)) return 'right';
  return stickDirection(pad);
}

function volumeDirection(pad: GamepadLike): -1 | 0 | 1 {
  if (buttonPressed(pad, BUTTON.triggerRight)) return 1;
  if (buttonPressed(pad, BUTTON.triggerLeft)) return -1;
  const y = pad.axes[3] ?? 0;
  if (y < -GAMEPAD_DEADZONE) return 1;
  if (y > GAMEPAD_DEADZONE) return -1;
  return 0;
}

function repeatDue(
  current: number,
  next: number,
  since: number,
  lastAt: number,
  now: number
): 'emit' | 'hold' | 'none' {
  if (next === 0) return 'none';
  if (next !== current) return 'emit';
  if (now - since >= GAMEPAD_REPEAT_DELAY_MS && now - lastAt >= GAMEPAD_REPEAT_MS) {
    return 'emit';
  }
  return 'hold';
}

export class GamepadMapper {
  private states = new Map<number, PadState>();

  reset(): void {
    this.states.clear();
  }

  /**
   * Convert one polling snapshot into commands. When the Nassau
   * window is not focused, input is ignored and held-state resets
   * so a button held while a game launches cannot stick.
   */
  update(
    pads: readonly (GamepadLike | null | undefined)[],
    now: number,
    focused = true
  ): GamepadDispatch[] {
    if (!focused) {
      this.reset();
      return [];
    }
    const out: GamepadDispatch[] = [];
    const seen = new Set<number>();
    for (const pad of pads) {
      if (!pad || pad.connected === false) continue;
      seen.add(pad.index);
      const state =
        this.states.get(pad.index) ??
        ({
          prevButtons: [],
          direction: null,
          directionSince: now,
          directionLastAt: now,
          volumeDirection: 0,
          volumeSince: now,
          volumeLastAt: now,
        } satisfies PadState);
      this.states.set(pad.index, state);

      const pressed = pad.buttons.map((_, i) => buttonPressed(pad, i));
      const edge = (index: number) => pressed[index] === true && state.prevButtons[index] !== true;

      if (edge(BUTTON.select)) {
        out.push({
          command: { type: 'nav', key: 'select' },
          padIndex: pad.index,
          rumble: true,
        });
      }
      if (edge(BUTTON.back)) out.push({ command: { type: 'nav', key: 'back' }, padIndex: pad.index });
      if (edge(BUTTON.options)) out.push({ command: { type: 'options' }, padIndex: pad.index });
      if (edge(BUTTON.bumperLeft)) {
        out.push({ command: { type: 'section', delta: -1 }, padIndex: pad.index });
      }
      if (edge(BUTTON.bumperRight)) {
        out.push({ command: { type: 'section', delta: 1 }, padIndex: pad.index });
      }
      if (edge(BUTTON.playPause)) out.push({ command: { type: 'playpause' }, padIndex: pad.index });
      if (edge(BUTTON.home)) out.push({ command: { type: 'home' }, padIndex: pad.index });

      const direction = padDirection(pad);
      const directionCode = direction === 'up' ? 1 : direction === 'down' ? 2 : direction === 'left' ? 3 : direction === 'right' ? 4 : 0;
      const prevDirectionCode =
        state.direction === 'up' ? 1 : state.direction === 'down' ? 2 : state.direction === 'left' ? 3 : state.direction === 'right' ? 4 : 0;
      const directionAction = repeatDue(
        prevDirectionCode,
        directionCode,
        state.directionSince,
        state.directionLastAt,
        now
      );
      if (directionAction === 'emit' && direction) {
        out.push({ command: { type: 'nav', key: direction }, padIndex: pad.index });
        if (direction !== state.direction) state.directionSince = now;
        state.directionLastAt = now;
      }
      if (direction !== state.direction) {
        state.direction = direction;
        state.directionSince = now;
        state.directionLastAt = now;
      }

      const volume = volumeDirection(pad);
      const volumeAction = repeatDue(
        state.volumeDirection,
        volume,
        state.volumeSince,
        state.volumeLastAt,
        now
      );
      if (volumeAction === 'emit' && volume !== 0) {
        out.push({
          command: { type: 'volume', delta: volume * GAMEPAD_VOLUME_DELTA },
          padIndex: pad.index,
        });
        if (volume !== state.volumeDirection) state.volumeSince = now;
        state.volumeLastAt = now;
      }
      if (volume !== state.volumeDirection) {
        state.volumeDirection = volume;
        state.volumeSince = now;
        state.volumeLastAt = now;
      }

      state.prevButtons = pressed;
    }
    for (const index of [...this.states.keys()]) {
      if (!seen.has(index)) this.states.delete(index);
    }
    return out;
  }
}

export function connectedGamepadInfos(
  pads: readonly (GamepadLike | null | undefined)[]
): ConnectedGamepadInfo[] {
  return pads
    .filter((pad): pad is GamepadLike => Boolean(pad && pad.connected !== false))
    .map((pad) => ({ index: pad.index, id: pad.id || `Controller ${pad.index + 1}` }));
}

/** Fire a short Select rumble when the pad supports it; never throws. */
export function rumbleGamepad(pad: GamepadLike | null | undefined): boolean {
  try {
    const play = pad?.vibrationActuator?.playEffect;
    if (!play) return false;
    const result = play.call(pad.vibrationActuator, 'dual-rumble', {
      duration: 60,
      weakMagnitude: 0.25,
      strongMagnitude: 0.15,
    });
    if (result && typeof (result as Promise<unknown>).catch === 'function') {
      (result as Promise<unknown>).catch(() => {});
    }
    return true;
  } catch {
    return false;
  }
}

export interface GamepadLegendEntry {
  buttons: string;
  labelKey: string;
}

/** TV-settings mapping legend (buttons are universal glyphs/names). */
export const GAMEPAD_LEGEND: GamepadLegendEntry[] = [
  { buttons: 'D-pad / Left stick', labelKey: 'tv.controllerMove' },
  { buttons: 'A / Cross', labelKey: 'tv.controllerSelect' },
  { buttons: 'B / Circle', labelKey: 'tv.controllerBack' },
  { buttons: 'Y / Triangle', labelKey: 'tv.controllerOptions' },
  { buttons: 'LB / RB', labelKey: 'tv.controllerSection' },
  { buttons: 'LT / RT / Right stick', labelKey: 'tv.controllerVolume' },
  { buttons: 'Start', labelKey: 'tv.controllerHome' },
  { buttons: 'Back / View', labelKey: 'tv.controllerPlayPause' },
];
