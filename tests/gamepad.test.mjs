// Mapping tests for src/utils/gamepad.ts — run via npm test.
import assert from 'node:assert';
import {
  GAMEPAD_DEADZONE,
  GAMEPAD_LEGEND,
  GamepadMapper,
  connectedGamepadInfos,
  rumbleGamepad,
} from '../src/utils/gamepad.ts';
import { parseRemoteCommand } from '../electron/tvRemote.ts';
import { en } from '../src/i18n/en.ts';

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`ok - ${name}`); };

function pad({ buttons = [], axes = [0, 0, 0, 0], index = 0, id = 'Synthetic Pad', connected = true, vibrationActuator = undefined } = {}) {
  const btns = Array.from({ length: 17 }, () => ({ pressed: false, value: 0 }));
  for (const b of buttons) {
    if (typeof b === 'number') btns[b] = { pressed: true, value: 1 };
    else btns[b.index] = { pressed: b.value > GAMEPAD_DEADZONE, value: b.value };
  }
  return { id, index, connected, axes, buttons: btns, vibrationActuator };
}

const commands = (dispatches) => dispatches.map((d) => d.command);

check('buttons map to remote commands on press edges only', () => {
  const mapper = new GamepadMapper();
  assert.deepEqual(commands(mapper.update([pad({ buttons: [0] })], 0)), [
    { type: 'nav', key: 'select' },
  ]);
  assert.equal(mapper.update([pad({ buttons: [0] })], 16)[0]?.rumble, undefined);
  assert.deepEqual(mapper.update([pad({ buttons: [0] })], 32), []);
  assert.deepEqual(commands(mapper.update([pad({ buttons: [1] })], 48)), [
    { type: 'nav', key: 'back' },
  ]);
  assert.deepEqual(commands(mapper.update([pad({ buttons: [3] })], 64)), [
    { type: 'options' },
  ]);
  assert.deepEqual(commands(mapper.update([pad({ buttons: [4] })], 80)), [
    { type: 'section', delta: -1 },
  ]);
  assert.deepEqual(commands(mapper.update([pad({ buttons: [5] })], 96)), [
    { type: 'section', delta: 1 },
  ]);
  assert.deepEqual(commands(mapper.update([pad({ buttons: [8] })], 112)), [
    { type: 'playpause' },
  ]);
  assert.deepEqual(commands(mapper.update([pad({ buttons: [9] })], 128)), [
    { type: 'home' },
  ]);
});

check('select requests a rumble tick; rumble is guarded', () => {
  const mapper = new GamepadMapper();
  const [dispatch] = mapper.update([pad({ buttons: [0] })], 0);
  assert.equal(dispatch.rumble, true);

  let calls = 0;
  const actuator = { playEffect: () => { calls += 1; return Promise.resolve(); } };
  assert.equal(rumbleGamepad(pad({ vibrationActuator: actuator })), true);
  assert.equal(calls, 1);
  assert.equal(rumbleGamepad(pad({})), false);
  assert.equal(rumbleGamepad(null), false);
  assert.equal(
    rumbleGamepad(pad({ vibrationActuator: { playEffect: () => { throw new Error('nope'); } } })),
    false
  );
});

check('D-pad and left stick move focus with a 0.35 deadzone', () => {
  const mapper = new GamepadMapper();
  assert.deepEqual(commands(mapper.update([pad({ buttons: [12] })], 0)), [
    { type: 'nav', key: 'up' },
  ]);
  assert.deepEqual(mapper.update([pad({ axes: [0.34, 0, 0, 0] })], 16), []);
  assert.deepEqual(commands(mapper.update([pad({ axes: [0.36, 0, 0, 0] })], 32)), [
    { type: 'nav', key: 'right' },
  ]);
  assert.deepEqual(commands(mapper.update([pad({ axes: [0.4, 0.8, 0, 0] })], 48)), [
    { type: 'nav', key: 'down' },
  ]);
  assert.deepEqual(commands(mapper.update([pad({ axes: [-0.9, 0.1, 0, 0] })], 64)), [
    { type: 'nav', key: 'left' },
  ]);
});

check('held directions repeat after 350ms, then every 120ms', () => {
  const mapper = new GamepadMapper();
  const right = pad({ axes: [0.9, 0, 0, 0] });
  assert.equal(mapper.update([right], 0).length, 1);
  assert.equal(mapper.update([right], 349).length, 0);
  assert.equal(mapper.update([right], 350).length, 1);
  assert.equal(mapper.update([right], 469).length, 0);
  assert.equal(mapper.update([right], 470).length, 1);
  assert.equal(mapper.update([pad({})], 500).length, 0);
  assert.equal(mapper.update([right], 516).length, 1);
});

check('triggers and right stick adjust volume with repeat', () => {
  const mapper = new GamepadMapper();
  assert.deepEqual(commands(mapper.update([pad({ buttons: [{ index: 7, value: 0.8 }] })], 0)), [
    { type: 'volume', delta: 0.05 },
  ]);
  assert.equal(mapper.update([pad({ buttons: [{ index: 7, value: 0.8 }] })], 350).length, 1);
  assert.deepEqual(commands(mapper.update([pad({ buttons: [{ index: 6, value: 0.8 }] })], 400)), [
    { type: 'volume', delta: -0.05 },
  ]);
  assert.deepEqual(mapper.update([pad({ axes: [0, 0, 0, -0.3] })], 416), []);
  assert.deepEqual(commands(mapper.update([pad({ axes: [0, 0, 0, -0.9] })], 432)), [
    { type: 'volume', delta: 0.05 },
  ]);
  assert.deepEqual(commands(mapper.update([pad({ axes: [0, 0, 0, 0.9] })], 448)), [
    { type: 'volume', delta: -0.05 },
  ]);
});

check('focus guard ignores input and resets held state', () => {
  const mapper = new GamepadMapper();
  const right = pad({ axes: [0.9, 0, 0, 0], buttons: [0] });
  assert.deepEqual(mapper.update([right], 0, false), []);
  assert.equal(mapper.update([right], 100, true).length, 2);
  assert.deepEqual(mapper.update([right], 200, false), []);
  // After refocus the held direction is fresh, not mid-repeat.
  assert.equal(mapper.update([pad({ axes: [0.9, 0, 0, 0] })], 250, true).length, 1);
});

check('connected infos filter empty and disconnected slots', () => {
  const infos = connectedGamepadInfos([
    null,
    pad({ index: 1, id: 'Xbox Pad' }),
    pad({ index: 2, connected: false }),
    undefined,
  ]);
  assert.deepEqual(infos, [{ index: 1, id: 'Xbox Pad' }]);
});

check('options and section commands validate in the shared parser', () => {
  assert.deepEqual(parseRemoteCommand({ type: 'options' }), { type: 'options' });
  assert.deepEqual(parseRemoteCommand({ type: 'section', delta: -1 }), {
    type: 'section',
    delta: -1,
  });
  assert.equal(parseRemoteCommand({ type: 'section', delta: 2 }), null);
  assert.equal(parseRemoteCommand({ type: 'section' }), null);
});

check('mapping legend entries resolve to locale strings', () => {
  assert.equal(GAMEPAD_LEGEND.length, 8);
  for (const entry of GAMEPAD_LEGEND) {
    assert.ok(entry.buttons.length > 0, entry.labelKey);
    assert.equal(typeof en[entry.labelKey], 'string', entry.labelKey);
    assert.ok(en[entry.labelKey].length > 0, entry.labelKey);
  }
});

console.log(`\n${passed} gamepad checks passed`);
