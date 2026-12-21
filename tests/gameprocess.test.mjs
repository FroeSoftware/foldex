// Game-process tracking: Back may only close the exact process
// Nassau launched (pid-reuse guard) or the tracked Steam app's
// process groups.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  environHasSteamApp,
  findSteamGameGroups,
  parseProcStat,
  readProcEntry,
  selectSteamGameGroups,
  validateTrackedProcess,
} from '../electron/gameProcess.ts';

let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

// stat fields after comm: state ppid pgrp session tty tpgid flags
// minflt cminflt majflt cmajflt utime stime cutime cstime priority
// nice num_threads itrealvalue starttime ...
const statFor = (comm, pgrp, startTime) =>
  `4242 (${comm}) S 1 ${pgrp} ${pgrp} 0 -1 4194304 100 0 0 0 10 5 0 0 20 0 1 0 ${startTime} 5000000 100`;

check('parseProcStat reads pgrp and start time', () => {
  assert.deepEqual(parseProcStat(statFor('pcsx2', 4242, '987654')), {
    pgrp: 4242,
    startTime: '987654',
  });
});

check('parseProcStat survives spaces and parens in comm', () => {
  assert.deepEqual(parseProcStat(statFor('my game (emu)', 77, '12345')), {
    pgrp: 77,
    startTime: '12345',
  });
});

check('parseProcStat rejects garbage', () => {
  assert.equal(parseProcStat('not a stat'), null);
  assert.equal(parseProcStat(''), null);
});

check('environHasSteamApp matches SteamAppId and SteamGameId exactly', () => {
  assert.equal(environHasSteamApp('A=1\0SteamAppId=489830\0B=2\0', '489830'), true);
  assert.equal(environHasSteamApp('SteamGameId=489830\0', '489830'), true);
  assert.equal(environHasSteamApp('SteamAppId=4898300\0', '489830'), false);
  assert.equal(environHasSteamApp('SteamAppId=1234\0', '489830'), false);
  assert.equal(environHasSteamApp('', '489830'), false);
  assert.equal(environHasSteamApp('SteamAppId=489830\0', 'abc'), false);
});

const entry = (overrides = {}) => ({
  pid: 4242,
  pgrp: 4242,
  startTime: '987654',
  cmdline: '/usr/bin/pcsx2 -batch -fullscreen -- /games/disc.iso',
  environ: '',
  ...overrides,
});

check('validateTrackedProcess accepts the launched process', () => {
  assert.equal(
    validateTrackedProcess(entry(), { startTime: '987654', program: '/tmp/fakebin/pcsx2' }),
    true
  );
  assert.equal(validateTrackedProcess(entry(), {}), true);
});

check('validateTrackedProcess rejects a recycled pid (start time differs)', () => {
  assert.equal(
    validateTrackedProcess(entry({ startTime: '111111' }), {
      startTime: '987654',
      program: '/usr/bin/pcsx2',
    }),
    false
  );
});

check('validateTrackedProcess rejects a different program', () => {
  assert.equal(
    validateTrackedProcess(entry({ cmdline: '/usr/bin/sleep 300' }), {
      startTime: '987654',
      program: '/usr/bin/pcsx2',
    }),
    false
  );
});

check('selectSteamGameGroups picks only the tracked app groups', () => {
  const entries = [
    entry({ pid: 10, pgrp: 10, environ: 'SteamAppId=489830\0' }),
    entry({ pid: 11, pgrp: 10, environ: 'SteamAppId=489830\0' }),
    entry({ pid: 20, pgrp: 20, environ: 'SteamAppId=1234\0' }),
    entry({ pid: 30, pgrp: 30, environ: 'HOME=/home/x\0' }), // Steam client
    entry({ pid: 40, pgrp: 999, environ: 'SteamAppId=489830\0' }), // Nassau's own group
    entry({ pid: 50, pgrp: 1, environ: 'SteamAppId=489830\0' }), // init group
  ];
  assert.deepEqual(selectSteamGameGroups(entries, '489830', 999), [
    { pgid: 10, pids: [10, 11] },
  ]);
});

check('readProcEntry + findSteamGameGroups work against a fake /proc', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nassau-fakeproc-'));
  const write = (pid, comm, pgrp, startTime, cmdline, environ) => {
    const dir = path.join(root, String(pid));
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'stat'), statFor(comm, pgrp, startTime));
    fs.writeFileSync(path.join(dir, 'cmdline'), cmdline);
    fs.writeFileSync(path.join(dir, 'environ'), environ);
  };
  write(4242, 'pcsx2', 4242, '987654', '/usr/bin/pcsx2\0-batch\0', 'A=1\0');
  write(5001, 'game', 5001, '555', '/games/game\0', 'SteamAppId=489830\0');
  write(5002, 'proton', 5001, '556', 'python3\0/proton\0run\0', 'SteamGameId=489830\0');
  fs.writeFileSync(path.join(root, 'uptime'), '1 2');

  const read = readProcEntry(4242, root);
  assert.equal(read.pgrp, 4242);
  assert.equal(read.startTime, '987654');
  assert.equal(read.cmdline, '/usr/bin/pcsx2 -batch');
  assert.equal(readProcEntry(9999, root), null);
  assert.deepEqual(findSteamGameGroups('489830', 999, root), [
    { pgid: 5001, pids: [5001, 5002] },
  ]);
  fs.rmSync(root, { recursive: true, force: true });
});

console.log(`\n${passed} gameprocess tests passed`);
