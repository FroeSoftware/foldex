// Phone-remote routing scope: system input in both modes, game
// handoff in both modes, volume/MPRIS TV-only for now.
import assert from 'node:assert/strict';
import { commandLiveDuringQuiet, decideTvRouting } from '../electron/tvRouting.ts';

let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

const base = {
  remoteEnabled: true,
  tvMode: true,
  gameActive: false,
  mprisPlaying: false,
  nassauFocused: true,
};

check('TV mode, Nassau focused: everything live, not quiet', () => {
  const r = decideTvRouting(base);
  assert.equal(r.quiet, false);
  assert.equal(r.systemInput, true);
  assert.equal(r.systemVolume, true);
  assert.equal(r.mprisRouting, true);
});

check('desktop mode, remote on: input, volume, and MPRIS all live', () => {
  const r = decideTvRouting({ ...base, tvMode: false });
  assert.equal(r.quiet, false);
  assert.equal(r.systemInput, true);
  assert.equal(r.systemVolume, true);
  assert.equal(r.mprisRouting, true);
});

check('remote off: no system control in either mode', () => {
  for (const tvMode of [true, false]) {
    const r = decideTvRouting({ ...base, remoteEnabled: false, tvMode });
    assert.equal(r.systemInput, false);
    assert.equal(r.pointerInput, false);
    assert.equal(r.systemVolume, false);
    assert.equal(r.mprisRouting, false);
  }
});

check('TV mode, game front: quiet — keys/volume off, pointer stays live', () => {
  const r = decideTvRouting({ ...base, gameActive: true, nassauFocused: false });
  assert.equal(r.quiet, true);
  assert.equal(r.systemInput, false);
  assert.equal(r.pointerInput, true);
  assert.equal(r.systemVolume, false);
  assert.equal(r.mprisRouting, false);
});

check('desktop mode, game front: quiet too (handoff in both modes)', () => {
  const r = decideTvRouting({
    ...base,
    tvMode: false,
    gameActive: true,
    nassauFocused: false,
  });
  assert.equal(r.quiet, true);
  assert.equal(r.systemInput, false);
});

check('game + background music (no launch-matched player): still quiet except pointer', () => {
  // Background Spotify Playing never reaches routing as mprisPlaying:
  // selectMprisTarget only returns launch-matched players, so main
  // passes mprisPlaying=false here. The handoff must hold for keys,
  // volume, and playback routing; only the pointer stays live.
  const r = decideTvRouting({ ...base, gameActive: true, mprisPlaying: false, nassauFocused: false });
  assert.equal(r.quiet, true);
  assert.equal(r.systemInput, false);
  assert.equal(r.pointerInput, true);
  assert.equal(r.systemVolume, false);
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

check('desktop mode with MPRIS playing: volume/MPRIS live', () => {
  const r = decideTvRouting({
    ...base,
    tvMode: false,
    mprisPlaying: true,
    nassauFocused: false,
  });
  assert.equal(r.systemInput, true);
  assert.equal(r.systemVolume, true);
  assert.equal(r.mprisRouting, true);
});

check('quiet: Home, Back, and pointer live; keys/volume/playback dropped', () => {
  assert.equal(commandLiveDuringQuiet({ type: 'home' }), true);
  assert.equal(commandLiveDuringQuiet({ type: 'nav', key: 'back' }), true);
  assert.equal(commandLiveDuringQuiet({ type: 'nav', key: 'up' }), false);
  assert.equal(commandLiveDuringQuiet({ type: 'nav', key: 'select' }), false);
  assert.equal(commandLiveDuringQuiet({ type: 'playpause' }), false);
  assert.equal(commandLiveDuringQuiet({ type: 'volume' }), false);
  assert.equal(commandLiveDuringQuiet({ type: 'mute' }), false);
  assert.equal(commandLiveDuringQuiet({ type: 'fullscreen' }), false);
  assert.equal(commandLiveDuringQuiet({ type: 'pointer-show' }), true);
  assert.equal(commandLiveDuringQuiet({ type: 'pointer-move' }), true);
  assert.equal(commandLiveDuringQuiet({ type: 'pointer-click' }), true);
  assert.equal(commandLiveDuringQuiet({ type: 'pointer-scroll' }), true);
  assert.equal(commandLiveDuringQuiet({ type: 'text' }), false);
  assert.equal(commandLiveDuringQuiet({ type: 'key' }), false);
  assert.equal(commandLiveDuringQuiet({ type: 'options' }), false);
  assert.equal(commandLiveDuringQuiet({ type: 'section' }), false);
});

console.log(`\n${passed} tvrouting tests passed`);
