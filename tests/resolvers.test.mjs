// Logic tests for electron/resolvers.ts launch templates — run via npm test.
// Fake emulator binaries on PATH exercise the real detection +
// template code: TV launches must carry each emulator's documented
// fullscreen flag, and stored desktop-era commands must rebuild
// with the current fullscreen choice.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rebuildStoredLaunchCommand } from '../electron/resolvers.ts';

let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nassau-fakebin-'));
for (const name of [
  'pcsx2',
  'rpcs3',
  'azahar',
  'retroarch',
  'snes9x',
  'melonds',
  'eden',
  'ares',
  'mgba-qt',
  'mupen64plus',
]) {
  fs.writeFileSync(path.join(binDir, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
}
process.env.PATH = `${binDir}:${process.env.PATH ?? ''}`;

check('TV fullscreen flags reach the launch command per emulator', () => {
  assert.equal(
    rebuildStoredLaunchCommand(`${binDir}/pcsx2 -batch --`, '/games/disc.iso', true),
    `${binDir}/pcsx2 -batch -fullscreen --`
  );
  const windowed = rebuildStoredLaunchCommand(
    `${binDir}/pcsx2 -batch -fullscreen --`,
    '/games/disc.iso',
    false
  );
  assert.equal(windowed, `${binDir}/pcsx2 -batch --`);
  assert.ok(!windowed.includes('-fullscreen'));
  const ares = rebuildStoredLaunchCommand(`${binDir}/ares --no-file-prompt`, '/games/game.sfc', true);
  assert.match(ares, /--fullscreen$/);
  assert.match(ares, /--system/);
});

check('rpcs3 fullscreen pairs with --no-gui', () => {
  // PS3 targets are folders/EBOOT; use the stored-command rebuild
  // path with the base command Nassau stores.
  const rebuilt = rebuildStoredLaunchCommand(`${binDir}/rpcs3 --no-gui`, '/games/ps3', true);
  assert.equal(rebuilt, `${binDir}/rpcs3 --no-gui --fullscreen`);
  const windowed = rebuildStoredLaunchCommand(
    `${binDir}/rpcs3 --no-gui --fullscreen`,
    '/games/ps3',
    false
  );
  assert.equal(windowed, `${binDir}/rpcs3 --no-gui`);
});

check('stored desktop-era commands rebuild with the TV fullscreen choice', () => {
  assert.equal(
    rebuildStoredLaunchCommand(`${binDir}/pcsx2 -batch --`, '/games/disc.iso', true),
    `${binDir}/pcsx2 -batch -fullscreen --`
  );
  assert.equal(
    rebuildStoredLaunchCommand(`${binDir}/pcsx2 -batch -fullscreen --`, '/games/disc.iso', false),
    `${binDir}/pcsx2 -batch --`
  );
  assert.equal(
    rebuildStoredLaunchCommand(`${binDir}/azahar`, '/games/game.3ds', true),
    `${binDir}/azahar -f`
  );
  assert.equal(
    rebuildStoredLaunchCommand(`${binDir}/retroarch`, '/games/game.sfc', true),
    `${binDir}/retroarch -f`
  );
  assert.equal(
    rebuildStoredLaunchCommand(`${binDir}/snes9x`, '/games/game.sfc', true),
    `${binDir}/snes9x -fullscreen`
  );
  assert.equal(
    rebuildStoredLaunchCommand(`${binDir}/melonds`, '/games/game.nds', true),
    `${binDir}/melonds -f`
  );
  assert.equal(
    rebuildStoredLaunchCommand(`${binDir}/eden`, '/games/game.nsp', true),
    `${binDir}/eden --fullscreen`
  );
  // mGBA: -f is documented for both the SDL and Qt frontends.
  assert.equal(
    rebuildStoredLaunchCommand(`${binDir}/mgba-qt`, '/games/game.gba', true),
    `${binDir}/mgba-qt -f`
  );
  // mupen64plus console frontend takes --fullscreen; the RMG GUI
  // frontend (the Flatpak form) does not.
  assert.equal(
    rebuildStoredLaunchCommand(`${binDir}/mupen64plus`, '/games/game.z64', true),
    `${binDir}/mupen64plus --fullscreen`
  );
  // (Flatpak stored forms need a live flatpak install to classify,
  // so they are exercised on the couch machine, not here.)
});

check('custom commands are never rewritten', () => {
  assert.equal(
    rebuildStoredLaunchCommand(`${binDir}/pcsx2 -batch -- --my-own-flag`, '/games/disc.iso', true),
    null
  );
  assert.equal(rebuildStoredLaunchCommand('my-emu --whatever', '/games/disc.iso', true), null);
  assert.equal(rebuildStoredLaunchCommand('', '/games/disc.iso', true), null);
});

fs.rmSync(binDir, { recursive: true, force: true });
console.log(`\n${passed} resolvers tests passed`);
