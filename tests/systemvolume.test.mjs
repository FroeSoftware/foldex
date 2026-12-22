// Logic tests for electron/systemVolume.ts — run via npm test.
import assert from 'node:assert';
import {
  buildPactlSetArgs,
  buildWpctlSetArgs,
  findOnPath,
  findVolumeTool,
  parsePactlGetMute,
  parsePactlGetVolume,
  parseWpctlGetVolume,
  targetPercent,
} from '../electron/systemVolume.ts';

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`ok - ${name}`); };

check('parseWpctlGetVolume reads plain volume', () => {
  assert.deepEqual(parseWpctlGetVolume('Volume: 0.45\n'), { volume: 0.45, muted: false });
  assert.deepEqual(parseWpctlGetVolume('Volume: 1.00\n'), { volume: 1, muted: false });
  assert.deepEqual(parseWpctlGetVolume('Volume: 0.00\n'), { volume: 0, muted: false });
});

check('parseWpctlGetVolume reads the MUTED marker', () => {
  assert.deepEqual(parseWpctlGetVolume('Volume: 0.45 [MUTED]\n'), { volume: 0.45, muted: true });
});

check('parseWpctlGetVolume rejects garbage', () => {
  assert.equal(parseWpctlGetVolume(''), null);
  assert.equal(parseWpctlGetVolume('error: no such sink'), null);
});

check('parsePactlGetVolume reads the first channel percent', () => {
  const out =
    'Volume: front-left: 32768 /  50% / -18.06 dB,   front-right: 32768 /  50% / -18.06 dB\n' +
    '        balance 0.00\n';
  assert.equal(parsePactlGetVolume(out), 0.5);
  assert.equal(parsePactlGetVolume('Volume: mono: 65536 / 100% / 0.00 dB'), 1);
  assert.equal(parsePactlGetVolume('no volume here'), null);
});

check('parsePactlGetMute reads yes/no', () => {
  assert.equal(parsePactlGetMute('Mute: yes\n'), true);
  assert.equal(parsePactlGetMute('Mute: no\n'), false);
  assert.equal(parsePactlGetMute(''), null);
});

check('targetPercent applies the step and caps at 0..100', () => {
  assert.equal(targetPercent(0.45, 0.1), 55);
  assert.equal(targetPercent(0.45, -0.1), 35);
  assert.equal(targetPercent(0.95, 0.1), 100);
  assert.equal(targetPercent(1, 0.5), 100);
  assert.equal(targetPercent(0.05, -0.1), 0);
  assert.equal(targetPercent(0, -1), 0);
});

check('wpctl set args carry the 1.0 limit cap', () => {
  assert.deepEqual(buildWpctlSetArgs(55), [
    'set-volume',
    '-l',
    '1.0',
    '@DEFAULT_AUDIO_SINK@',
    '55%',
  ]);
  assert.deepEqual(buildWpctlSetArgs(140), [
    'set-volume',
    '-l',
    '1.0',
    '@DEFAULT_AUDIO_SINK@',
    '100%',
  ]);
  assert.deepEqual(buildWpctlSetArgs(-5), [
    'set-volume',
    '-l',
    '1.0',
    '@DEFAULT_AUDIO_SINK@',
    '0%',
  ]);
});

check('pactl set args target the default sink', () => {
  assert.deepEqual(buildPactlSetArgs(35), ['set-sink-volume', '@DEFAULT_SINK@', '35%']);
});

check('findOnPath resolves executables against PATH dirs only', () => {
  const exists = (p) => p === '/usr/bin/wpctl' || p === '/opt/bin/pactl';
  assert.equal(findOnPath('wpctl', '/opt/bin:/usr/bin', exists), '/usr/bin/wpctl');
  assert.equal(findOnPath('pactl', '/opt/bin:/usr/bin', exists), '/opt/bin/pactl');
  assert.equal(findOnPath('wpctl', '', exists), null);
  assert.equal(findOnPath('wpctl', undefined, exists), null);
  assert.equal(findOnPath('missing', '/usr/bin', exists), null);
});

check('findOnPath never resolves helpers from home dirs (B12)', () => {
  const exists = () => true;
  assert.equal(
    findOnPath('wpctl', '/home/u/.local/bin:/usr/bin', exists, '/home/u'),
    '/usr/bin/wpctl'
  );
  assert.equal(findOnPath('wpctl', '/home/u/bin', exists, '/home/u'), null);
  // Relative PATH entries never resolve helpers.
  assert.equal(findOnPath('wpctl', '.:bin', exists, '/home/u'), null);
});

check('findVolumeTool prefers wpctl over pactl', () => {
  const both = () => true;
  assert.equal(findVolumeTool('/usr/bin', both).tool, 'wpctl');
  const pactlOnly = (p) => p.endsWith('/pactl');
  assert.equal(findVolumeTool('/usr/bin', pactlOnly).tool, 'pactl');
  assert.equal(findVolumeTool('/usr/bin', () => false), null);
});

console.log(`\n${passed} systemvolume tests passed`);
