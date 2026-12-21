// Silent Steam launch: argv construction + fallback selection.
import assert from 'node:assert/strict';
import { chooseSteamLaunch, steamSilentArgs } from '../electron/steamLaunch.ts';

let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

check('silent args are -silent plus the exact rungameid URL', () => {
  assert.deepEqual(steamSilentArgs('489830'), ['-silent', 'steam://rungameid/489830']);
  assert.deepEqual(steamSilentArgs('570'), ['-silent', 'steam://rungameid/570']);
});

check('invalid app ids produce no args', () => {
  assert.equal(steamSilentArgs(''), null);
  assert.equal(steamSilentArgs('abc'), null);
  assert.equal(steamSilentArgs('489830; rm -rf /'), null);
  assert.equal(steamSilentArgs('1234567890123'), null);
});

check('resolved steam binary -> detached spawn plan', () => {
  assert.deepEqual(chooseSteamLaunch('489830', '/usr/bin/steam'), {
    kind: 'spawn',
    binary: '/usr/bin/steam',
    args: ['-silent', 'steam://rungameid/489830'],
  });
});

check('no steam binary -> system handler fallback', () => {
  assert.deepEqual(chooseSteamLaunch('489830', null), {
    kind: 'external',
    url: 'steam://rungameid/489830',
  });
});

check('invalid app id -> no plan either way', () => {
  assert.equal(chooseSteamLaunch('nope', '/usr/bin/steam'), null);
  assert.equal(chooseSteamLaunch('nope', null), null);
});

console.log(`\n${passed} steamlaunch tests passed`);
