// Logic tests for electron/resolvers.ts launch templates — run via npm test.
// Fake emulator binaries on PATH exercise the real detection +
// template code: TV launches must carry each emulator's documented
// fullscreen flag, and stored desktop-era commands must rebuild
// with the current fullscreen choice.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  collectScanCandidates,
  MAX_LOOSE_TEXT_BYTES,
  parseCueReferencedFile,
  parseM3uReferences,
  rebuildStoredLaunchCommand,
} from '../electron/resolvers.ts';

let passed = 0;
const check = (name, fn) => {
  const result = fn();
  if (result instanceof Promise) {
    return result.then(() => {
      passed += 1;
      console.log(`ok - ${name}`);
    });
  }
  passed += 1;
  console.log(`ok - ${name}`);
  return Promise.resolve();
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

/* --- Deep-audit 2026-12-21 L-1/L-6: loose-file caps + containment --- */

const scanTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nassau-scan-test-'));
const romRoot = path.join(scanTmp, 'roms');
fs.mkdirSync(romRoot, { recursive: true });
fs.writeFileSync(path.join(romRoot, 'game.bin'), 'bin-bytes');
fs.writeFileSync(path.join(scanTmp, 'outside.bin'), 'outside-bytes');

await check('loose .cue reads are prefix-capped at 1 MiB (L-1)', () => {
  const early = path.join(romRoot, 'early.cue');
  fs.writeFileSync(
    early,
    `FILE "game.bin" BINARY\n${'REM padding\n'.repeat(200_000)}`
  );
  assert.ok(fs.statSync(early).size > MAX_LOOSE_TEXT_BYTES);
  // FILE line is inside the prefix: parsed without reading the rest.
  assert.equal(parseCueReferencedFile(early, romRoot), path.join(romRoot, 'game.bin'));

  const late = path.join(romRoot, 'late.cue');
  fs.writeFileSync(
    late,
    `${'REM padding\n'.repeat(200_000)}FILE "game.bin" BINARY\n`
  );
  // FILE line is past the prefix: not honored (no whole-file read).
  assert.equal(parseCueReferencedFile(late, romRoot), null);
});

await check('cue/m3u references cannot escape via symlink (L-6)', () => {
  fs.symlinkSync(path.join(scanTmp, 'outside.bin'), path.join(romRoot, 'link.bin'));
  const cue = path.join(romRoot, 'escape.cue');
  fs.writeFileSync(cue, 'FILE "link.bin" BINARY\n');
  assert.equal(parseCueReferencedFile(cue, romRoot), null);

  const m3u = path.join(romRoot, 'escape.m3u');
  fs.writeFileSync(m3u, 'link.bin\ngame.bin\n../outside.bin\n');
  assert.deepEqual(parseM3uReferences(m3u, romRoot), [path.join(romRoot, 'game.bin')]);

  // A symlink whose real target stays inside the root still works.
  fs.symlinkSync(path.join(romRoot, 'game.bin'), path.join(romRoot, 'inside-link.bin'));
  const okCue = path.join(romRoot, 'ok.cue');
  fs.writeFileSync(okCue, 'FILE "inside-link.bin" BINARY\n');
  assert.equal(parseCueReferencedFile(okCue, romRoot), path.join(romRoot, 'inside-link.bin'));
});

await check('collectScanCandidates enforces dir cap and time budget (L-1)', () => {
  const tree = path.join(scanTmp, 'tree');
  for (let i = 0; i < 30; i++) {
    const dir = path.join(tree, `d${i}`, 'sub');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'game.gb'), 'x');
  }
  const capped = collectScanCandidates(tree, { dirCap: 5 });
  assert.equal(capped.truncated, true);
  assert.ok(capped.files.length < 30, `files ${capped.files.length}`);

  let tick = 0;
  const timed = collectScanCandidates(tree, {
    timeBudgetMs: 10,
    now: () => (tick += 100),
  });
  assert.equal(timed.truncated, true);

  const full = collectScanCandidates(tree);
  assert.equal(full.truncated, false);
  assert.equal(full.files.length, 30);
});

fs.rmSync(scanTmp, { recursive: true, force: true });

fs.rmSync(binDir, { recursive: true, force: true });
console.log(`\n${passed} resolvers tests passed`);
