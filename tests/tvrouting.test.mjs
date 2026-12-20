// TV-remote routing scope: TV mode only, hand off to games.
import assert from 'node:assert/strict';
import { decideTvRouting } from '../electron/tvRouting.ts';

let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

const base = { tvMode: true, gameActive: false, mprisPlaying: false, nassauFocused: true };

check('TV mode, Nassau focused: system control live, not quiet', () => {
  const r = decideTvRouting(base);
  assert.equal(r.quiet, false);
  assert.equal(r.systemInput, true);
  assert.equal(r.systemVolume, true);
  assert.equal(r.mprisRouting, true);
});

check('TV mode, external media front (unfocused, no game): live', () => {
  const r = decideTvRouting({ ...base, nassauFocused: false });
  assert.equal(r.quiet, false);
  assert.equal(r.systemInput, true);
});

check('TV mode, game front: quiet, everything off', () => {
  const r = decideTvRouting({ ...base, gameActive: true, nassauFocused: false });
  assert.equal(r.quiet, true);
  assert.equal(r.systemInput, false);
  assert.equal(r.systemVolume, false);
  assert.equal(r.mprisRouting, false);
});

check('game + background music (no launch-matched player): still quiet', () => {
  // Background Spotify Playing never reaches routing as mprisPlaying:
  // selectMprisTarget only returns launch-matched players, so main
  // passes mprisPlaying=false here. The handoff must hold.
  const r = decideTvRouting({ ...base, gameActive: true, mprisPlaying: false, nassauFocused: false });
  assert.equal(r.quiet, true);
  assert.equal(r.systemInput, false);
  assert.equal(r.mprisRouting, false);
});

check('game flag but launch-matched MPRIS Playing: front app is media, stays live', () => {
  const r = decideTvRouting({
    ...base,
    gameActive: true,
    mprisPlaying: true,
    nassauFocused: false,
  });
  assert.equal(r.quiet, false);
  assert.equal(r.systemInput, true);
  assert.equal(r.mprisRouting, true);
});

check('game flag but Nassau focused: never quiet', () => {
  const r = decideTvRouting({ ...base, gameActive: true, nassauFocused: true });
  assert.equal(r.quiet, false);
  assert.equal(r.systemInput, true);
});

check('desktop mode: no system control, not quiet (legacy behavior)', () => {
  for (const gameActive of [false, true]) {
    for (const nassauFocused of [false, true]) {
      const r = decideTvRouting({ tvMode: false, gameActive, mprisPlaying: false, nassauFocused });
      assert.equal(r.quiet, false);
      assert.equal(r.systemInput, false);
      assert.equal(r.systemVolume, false);
      assert.equal(r.mprisRouting, false);
    }
  }
});

check('desktop mode with MPRIS playing: still legacy (TV scope only)', () => {
  const r = decideTvRouting({ tvMode: false, gameActive: false, mprisPlaying: true, nassauFocused: false });
  assert.equal(r.systemInput, false);
  assert.equal(r.mprisRouting, false);
});

console.log(`\n${passed} tvrouting tests passed`);
