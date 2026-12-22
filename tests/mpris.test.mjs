// Logic tests for electron/mpris.ts — run via npm test.
import assert from 'node:assert';
import {
  fileUrlToPath,
  mprisDisplayTitle,
  selectMprisTarget,
} from '../electron/mpris.ts';

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`ok - ${name}`); };

const player = (overrides = {}) => ({
  busName: 'org.mpris.MediaPlayer2.test',
  playbackStatus: 'Stopped',
  canPlay: true,
  canPause: true,
  canSetFullscreen: false,
  canQuit: true,
  fullscreen: false,
  ...overrides,
});

const launch = { path: '/media/My Movie.mkv', at: 1000 };

check('fileUrlToPath decodes percent-encoding and spaces', () => {
  assert.equal(fileUrlToPath('file:///media/My%20Movie.mkv'), '/media/My Movie.mkv');
  assert.equal(fileUrlToPath('file:///media/plain.mkv'), '/media/plain.mkv');
  assert.equal(fileUrlToPath('file://localhost/media/a.mkv'), '/media/a.mkv');
  assert.equal(fileUrlToPath('https://example.com/a.mkv'), null);
  assert.equal(fileUrlToPath('file://otherhost/media/a.mkv'), null);
  assert.equal(fileUrlToPath('not a url'), null);
});

check('launched-file match beats another Playing player', () => {
  const vlc = player({
    busName: 'org.mpris.MediaPlayer2.vlc',
    playbackStatus: 'Paused',
    url: 'file:///media/My%20Movie.mkv',
    title: 'My Movie',
  });
  const other = player({
    busName: 'org.mpris.MediaPlayer2.other',
    playbackStatus: 'Playing',
    url: 'file:///media/song.mp3',
  });
  assert.equal(selectMprisTarget([other, vlc], launch), vlc);
});

check('launched-file match works through encoded suffixes', () => {
  const vlc = player({
    playbackStatus: 'Playing',
    url: 'file:///media/My%20Movie.mkv',
  });
  assert.equal(selectMprisTarget([vlc], launch), vlc);
});

check('suffix-impersonating player URL does not match the launch (B15)', () => {
  const impostor = player({
    playbackStatus: 'Playing',
    url: 'file:///mnt/backup/media/My%20Movie.mkv',
  });
  assert.equal(selectMprisTarget([impostor], launch), null);
  const exactEncoded = player({
    playbackStatus: 'Playing',
    url: 'file:///media/My%20Movie.mkv',
  });
  assert.equal(selectMprisTarget([exactEncoded], launch), exactEncoded);
});

check('non-matching Playing player is never a routing target', () => {
  const spotify = player({
    busName: 'org.mpris.MediaPlayer2.spotify',
    playbackStatus: 'Playing',
    url: 'https://open.spotify.com/track/abc',
  });
  const paused = player({ busName: 'a', playbackStatus: 'Paused', url: 'file:///media/song.mp3' });
  assert.equal(selectMprisTarget([spotify, paused], null), null);
  assert.equal(selectMprisTarget([spotify, paused], launch), null);
  assert.equal(selectMprisTarget([spotify], { path: '/elsewhere.mkv', at: 1 }), null);
});

check('launch-matched Paused player is targeted (remote can resume it)', () => {
  const vlc = player({
    busName: 'org.mpris.MediaPlayer2.vlc',
    playbackStatus: 'Paused',
    url: 'file:///media/My%20Movie.mkv',
  });
  assert.equal(selectMprisTarget([vlc], launch), vlc);
});

check('launch-matched Stopped player is not a target', () => {
  const vlc = player({
    busName: 'org.mpris.MediaPlayer2.vlc',
    playbackStatus: 'Stopped',
    url: 'file:///media/My%20Movie.mkv',
  });
  assert.equal(selectMprisTarget([vlc], launch), null);
});

check('matched Playing preferred over matched Paused', () => {
  const paused = player({ busName: 'a', playbackStatus: 'Paused', url: 'file:///media/My%20Movie.mkv' });
  const playing = player({ busName: 'b', playbackStatus: 'Playing', url: 'file:///media/My%20Movie.mkv' });
  assert.equal(selectMprisTarget([paused, playing], launch), playing);
});

check('no players means no target', () => {
  assert.equal(selectMprisTarget([], launch), null);
  assert.equal(selectMprisTarget([], null), null);
});

check('mprisDisplayTitle joins title and artist, falls back to file name', () => {
  assert.equal(
    mprisDisplayTitle(player({ title: 'Song', artist: 'Artist' })),
    'Song — Artist'
  );
  assert.equal(mprisDisplayTitle(player({ title: 'Song' })), 'Song');
  assert.equal(
    mprisDisplayTitle(player({ url: 'file:///media/My%20Movie.mkv' })),
    'My Movie.mkv'
  );
  assert.equal(mprisDisplayTitle(player({})), null);
});

console.log(`\n${passed} mpris tests passed`);
