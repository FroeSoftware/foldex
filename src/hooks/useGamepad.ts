import { useEffect, useRef, useState } from 'react';
import type { TvRemoteCommand } from '../types';
import {
  ConnectedGamepadInfo,
  GamepadLike,
  GamepadMapper,
  connectedGamepadInfos,
  rumbleGamepad,
} from '../utils/gamepad';

function readGamepads(): (GamepadLike | null)[] {
  try {
    const pads = navigator.getGamepads?.() ?? [];
    return Array.from(pads as ArrayLike<Gamepad | null>) as (GamepadLike | null)[];
  } catch {
    return [];
  }
}

function sameInfos(a: ConnectedGamepadInfo[], b: ConnectedGamepadInfo[]): boolean {
  return a.length === b.length && a.every((v, i) => v.index === b[i].index && v.id === b[i].id);
}

/**
 * Poll the Gamepad API and forward mapped commands. Polling runs
 * whenever the owning Nassau window is focused (desktop or TV
 * mode; the player window runs its own instance). When focus is
 * lost, held buttons reset so a launched game owns the pad.
 */
export function useGamepadCommands(
  dispatch: (command: TvRemoteCommand) => void,
  enabled = true
): ConnectedGamepadInfo[] {
  const [gamepads, setGamepads] = useState<ConnectedGamepadInfo[]>([]);
  const mapperRef = useRef(new GamepadMapper());
  const dispatchRef = useRef(dispatch);
  dispatchRef.current = dispatch;

  useEffect(() => {
    if (!enabled) {
      mapperRef.current.reset();
      return;
    }
    let cancelled = false;
    let raf = 0;

    const refreshList = () => {
      const pads = readGamepads();
      const infos = connectedGamepadInfos(pads);
      setGamepads((prev) => (sameInfos(prev, infos) ? prev : infos));
      return pads;
    };
    const onConnect = () => refreshList();
    const onDisconnect = () => refreshList();
    const onBlur = () => mapperRef.current.reset();
    window.addEventListener('gamepadconnected', onConnect);
    window.addEventListener('gamepaddisconnected', onDisconnect);
    window.addEventListener('blur', onBlur);
    refreshList();

    const loop = (now: number) => {
      if (cancelled) return;
      const pads = refreshList();
      const dispatches = mapperRef.current.update(pads, now, document.hasFocus());
      for (const item of dispatches) {
        dispatchRef.current(item.command);
        if (item.rumble) {
          rumbleGamepad(pads.find((pad) => pad?.index === item.padIndex));
        }
      }
      raf = window.requestAnimationFrame(loop);
    };
    raf = window.requestAnimationFrame(loop);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf);
      window.removeEventListener('gamepadconnected', onConnect);
      window.removeEventListener('gamepaddisconnected', onDisconnect);
      window.removeEventListener('blur', onBlur);
      mapperRef.current.reset();
    };
  }, [enabled]);

  return gamepads;
}
