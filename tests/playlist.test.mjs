// Logic tests for electron/playlistScan.ts — run via npm test.
import assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { scanPlaylistFolder, PLAYLIST_MAX_TRACKS } from '../electron/playlistScan.ts';

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`ok - ${name}`); };

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foldex-playlist-'));
const put = (rel) => {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, 'x');
};
put('top.mp3');
put('Artist A/Album 1/01 Intro.mp3');
put('Artist A/Album 1/02 Song.flac');
put('Artist A/Album 2/01 Intro.mp3'); // duplicate basename
put('Artist B/deep/deeper/track.ogg');
put('Artist B/notes.txt'); // not audio
put('Artist B/cover.jpg'); // not audio
put('UPPER.MP3'); // case-insensitive extension

check('recursive scan finds nested tracks, sorted by relative path', () => {
  const tracks = scanPlaylistFolder(root);
  assert.equal(tracks.length, 6);
  const rels = tracks.map((t) => path.relative(root, t.path));
  assert.deepEqual(rels, [...rels].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })));
  assert.ok(rels.includes(path.join('Artist B', 'deep', 'deeper', 'track.ogg')));
});

check('non-audio files are excluded, uppercase extensions included', () => {
  const tracks = scanPlaylistFolder(root);
  assert.ok(tracks.every((t) => !t.path.endsWith('.txt') && !t.path.endsWith('.jpg')));
  assert.ok(tracks.some((t) => t.name === 'UPPER.MP3'));
});

check('duplicate basenames get a parent-folder prefix', () => {
  const tracks = scanPlaylistFolder(root);
  const intros = tracks.filter((t) => t.name.endsWith('01 Intro.mp3'));
  assert.equal(intros.length, 2);
  assert.ok(intros.every((t) => t.name.includes(' / ')));
  const top = tracks.find((t) => t.name === 'top.mp3');
  assert.ok(top);
});

check('symlinked directories are not descended (no loop risk)', () => {
  const loopDir = path.join(root, 'loop');
  try { fs.symlinkSync(root, loopDir, 'dir'); } catch { return; }
  const tracks = scanPlaylistFolder(root);
  assert.equal(tracks.length, 6);
  assert.ok(tracks.every((t) => !t.path.includes(`${path.sep}loop${path.sep}`)));
});

check('symlinked audio files are included', () => {
  const target = path.join(root, 'top.mp3');
  const link = path.join(root, 'Artist B', 'linked.mp3');
  try { fs.symlinkSync(target, link); } catch { return; }
  const tracks = scanPlaylistFolder(root);
  assert.ok(tracks.some((t) => t.name === 'linked.mp3'));
});

check('missing folder scans to empty', () => {
  assert.deepEqual(scanPlaylistFolder(path.join(root, 'nope')), []);
});

check('empty folder scans to empty', () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'foldex-playlist-empty-'));
  assert.deepEqual(scanPlaylistFolder(empty), []);
  fs.rmSync(empty, { recursive: true, force: true });
});

check('unreadable subfolder is skipped, readable tracks still found', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'foldex-playlist-perm-'));
  fs.writeFileSync(path.join(base, 'good.mp3'), 'x');
  const locked = path.join(base, 'locked');
  fs.mkdirSync(locked);
  fs.writeFileSync(path.join(locked, 'hidden.mp3'), 'x');
  fs.chmodSync(locked, 0o000);
  try {
    const tracks = scanPlaylistFolder(base);
    // Running as root ignores permission bits; only assert the good
    // track is present and nothing threw.
    assert.ok(tracks.some((t) => t.name === 'good.mp3'));
    if (process.getuid && process.getuid() !== 0) {
      assert.ok(!tracks.some((t) => t.name === 'hidden.mp3'));
    }
  } finally {
    fs.chmodSync(locked, 0o755);
    fs.rmSync(base, { recursive: true, force: true });
  }
});

check('a file path (not a directory) scans to empty', () => {
  assert.deepEqual(scanPlaylistFolder(path.join(root, 'top.mp3')), []);
});

check('track cap is enforced', () => {
  const big = fs.mkdtempSync(path.join(os.tmpdir(), 'foldex-playlist-big-'));
  for (let i = 0; i < PLAYLIST_MAX_TRACKS + 25; i += 1) {
    fs.writeFileSync(path.join(big, `t${String(i).padStart(4, '0')}.mp3`), 'x');
  }
  assert.equal(scanPlaylistFolder(big).length, PLAYLIST_MAX_TRACKS);
  fs.rmSync(big, { recursive: true, force: true });
});

fs.rmSync(root, { recursive: true, force: true });
console.log(`playlist: ${passed} checks passed`);
