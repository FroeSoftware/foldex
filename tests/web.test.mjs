// Logic tests for electron/webBookmarks.ts + web state validation — run via npm test.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { chromeUserAgent, partitionForBookmark, validateWebUrl } from '../electron/webBookmarks.ts';
import {
  isExecutableDownload,
  sanitizeDownloadFilename,
  uniqueDownloadPath,
} from '../electron/downloads.ts';
import { webHostInfo } from '../src/utils/webHost.ts';
import { validateState } from '../electron/stateValidation.ts';
import {
  orphanPartitions,
  partitionDirName,
  removedBookmarkPartitions,
  wipeWebPartitions,
} from '../electron/webSessionCleanup.ts';

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`ok - ${name}`); };

check('validateWebUrl accepts http/https and normalizes', () => {
  assert.equal(validateWebUrl('https://www.youtube.com'), 'https://www.youtube.com/');
  assert.equal(validateWebUrl('  http://example.com/path?q=1  '), 'http://example.com/path?q=1');
  assert.equal(validateWebUrl('https://sub.example.co.uk:8443/a'), 'https://sub.example.co.uk:8443/a');
});

check('validateWebUrl rejects dangerous and malformed input', () => {
  assert.equal(validateWebUrl('file:///etc/passwd'), null);
  assert.equal(validateWebUrl('javascript:alert(1)'), null);
  assert.equal(validateWebUrl('data:text/html,<script>1</script>'), null);
  assert.equal(validateWebUrl('nassau-media://cover/x.png'), null);
  assert.equal(validateWebUrl('ftp://example.com'), null);
  assert.equal(validateWebUrl('not a url'), null);
  assert.equal(validateWebUrl('https://exa mple.com'), null);
  assert.equal(validateWebUrl('https://example.com/\u0007bell'), null);
  assert.equal(validateWebUrl(''), null);
  assert.equal(validateWebUrl('   '), null);
  assert.equal(validateWebUrl(42), null);
  assert.equal(validateWebUrl(null), null);
  assert.equal(validateWebUrl('https://'), null);
});

check('partitionForBookmark is stable, persistent, and id-safe', () => {
  const a = partitionForBookmark('web-123-456');
  assert.equal(a, partitionForBookmark('web-123-456'));
  assert.ok(a.startsWith('persist:nassau-web-'));
  assert.notEqual(a, partitionForBookmark('web-123-457'));
  // A hostile id cannot smuggle path or partition syntax.
  const hostile = partitionForBookmark('../../etc/passwd');
  assert.match(hostile, /^persist:nassau-web-[0-9a-f]{24}$/);
});

const baseState = (overrides = {}) => ({
  tabs: [
    { id: 'games', name: 'Games', icon: 'gamepad', kind: 'library' },
    { id: 'web', name: 'Web', icon: 'globe', kind: 'web' },
  ],
  subsections: [],
  items: [],
  recent: [],
  activeTabId: 'games',
  activeSubsectionId: null,
  sortMode: 'custom',
  display: {},
  trim: {},
  audio: {},
  webBookmarks: [
    { id: 'b1', tabId: 'web', title: 'YouTube', url: 'https://www.youtube.com', order: 0, createdAt: 1 },
  ],
  ...overrides,
});

check('state validation keeps good web bookmarks and the web tab kind', () => {
  const out = validateState(baseState());
  assert.ok(out);
  assert.equal(out.tabs[1].kind, 'web');
  assert.equal(out.tabs[1].icon, 'globe');
  assert.equal(out.webSeeded, undefined);
  assert.equal(out.webBookmarks.length, 1);
  assert.equal(out.webBookmarks[0].url, 'https://www.youtube.com/');
  assert.equal(out.webBookmarks[0].title, 'YouTube');
});

check('state validation drops crafted bad bookmarks', () => {
  const out = validateState(baseState({
    webBookmarks: [
      { id: 'ok', tabId: 'web', title: 'Fine', url: 'https://example.com', order: 0, createdAt: 1 },
      { id: 'evil-file', tabId: 'web', title: 'File', url: 'file:///etc/passwd', order: 1, createdAt: 2 },
      { id: 'evil-js', tabId: 'web', title: 'JS', url: 'javascript:alert(1)', order: 2, createdAt: 3 },
      { id: 'orphan', tabId: 'games', title: 'Wrong tab', url: 'https://example.com', order: 3, createdAt: 4 },
      { id: 'ghost', tabId: 'nope', title: 'Ghost', url: 'https://example.com', order: 4, createdAt: 5 },
      { id: 'ok', tabId: 'web', title: 'Dupe id', url: 'https://example.org', order: 5, createdAt: 6 },
      'not-a-record',
      { tabId: 'web', title: 'No id', url: 'https://example.com' },
    ],
  }));
  assert.ok(out);
  assert.deepEqual(out.webBookmarks.map((b) => b.id), ['ok']);
});

check('state validation cleans bookmark titles and defaults', () => {
  const out = validateState(baseState({
    webBookmarks: [
      { id: 'b1', tabId: 'web', title: '  \u202eSpoof  ', url: 'https://example.com', order: 'x', createdAt: -5 },
      { id: 'b2', tabId: 'web', url: 'https://example.com' },
    ],
  }));
  assert.ok(out);
  assert.equal(out.webBookmarks[0].title.trim(), 'Spoof');
  assert.ok(!out.webBookmarks[0].title.includes('\u202e'));
  assert.equal(out.webBookmarks[0].order, 0);
  assert.equal(out.webBookmarks[0].createdAt, 0);
  assert.equal(out.webBookmarks[1].title, 'Site');
});

check('unknown tab kinds and icons fall back safely', () => {
  const out = validateState(baseState({
    tabs: [{ id: 'x', name: 'X', icon: 'skull', kind: 'portal' }],
    webBookmarks: [{ id: 'b1', tabId: 'x', title: 'T', url: 'https://example.com' }],
  }));
  assert.ok(out);
  assert.equal(out.tabs[0].icon, 'folder');
  assert.equal(out.tabs[0].kind, undefined);
  // Bookmark owned by a non-web tab is dropped.
  assert.equal(out.webBookmarks.length, 0);
});

check('sanitizeDownloadFilename strips traversal and hostile characters', () => {
  assert.equal(sanitizeDownloadFilename('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeDownloadFilename('..\\..\\windows\\evil.exe'), 'evil.exe');
  assert.equal(sanitizeDownloadFilename('/abs/path/file.zip'), 'file.zip');
  assert.equal(sanitizeDownloadFilename('report.pdf'), 'report.pdf');
  assert.equal(sanitizeDownloadFilename('a:b*c?d.txt'), 'a_b_c_d.txt');
  assert.equal(sanitizeDownloadFilename('.hidden'), 'hidden');
  assert.equal(sanitizeDownloadFilename('.._.._evil.txt'), 'evil.txt');
  assert.equal(sanitizeDownloadFilename('_notes.txt'), '_notes.txt');
  assert.equal(sanitizeDownloadFilename(''), 'download');
  assert.equal(sanitizeDownloadFilename('...'), 'download');
  assert.equal(sanitizeDownloadFilename(null), 'download');
  assert.ok(!sanitizeDownloadFilename('x\u202egnp.exe').includes('\u202e'));
  const long = sanitizeDownloadFilename(`${'a'.repeat(300)}.zip`);
  assert.ok(long.length <= 180 && long.endsWith('.zip'));
});

check('uniqueDownloadPath suffixes collisions and never overwrites', () => {
  const dir = '/home/user/Downloads';
  const taken = new Set([`${dir}/song.mp3`, `${dir}/song (1).mp3`]);
  assert.equal(uniqueDownloadPath(dir, 'song.mp3', (p) => taken.has(p)), `${dir}/song (2).mp3`);
  assert.equal(uniqueDownloadPath(dir, 'new.txt', (p) => taken.has(p)), `${dir}/new.txt`);
  assert.equal(uniqueDownloadPath(dir, 'archive.tar.gz', (p) => p.endsWith('archive.tar.gz')), `${dir}/archive.tar (1).gz`);
  assert.equal(uniqueDownloadPath(dir, 'README', (p) => p.endsWith('README')), `${dir}/README (1)`);
  // Traversal in the raw name cannot escape the folder.
  assert.equal(uniqueDownloadPath(dir, '../../etc/passwd', () => false), `${dir}/passwd`);
});

check('chromeUserAgent is a version-true desktop Chrome UA with no app token', () => {
  const ua = chromeUserAgent('156.0.8078.159');
  assert.equal(
    ua,
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.159 Safari/537.36'
  );
  assert.ok(!ua.includes('nassau') && !ua.includes('Electron'));
  // Malformed or missing runtime versions fall back, never inject.
  assert.ok(chromeUserAgent(undefined).includes('Chrome/140.0.0.0'));
  assert.ok(chromeUserAgent('156; evil').includes('Chrome/140.0.0.0'));
});

check('removedBookmarkPartitions diffs bookmark ids to partitions', () => {
  assert.deepEqual(removedBookmarkPartitions(['a', 'b'], ['a', 'b']), []);
  assert.deepEqual(removedBookmarkPartitions(['a', 'b'], ['a']), [
    partitionForBookmark('b'),
  ]);
  // Section delete removes every bookmark in it at once.
  assert.deepEqual(removedBookmarkPartitions(['a', 'b', 'c'], ['c']), [
    partitionForBookmark('a'),
    partitionForBookmark('b'),
  ]);
  assert.deepEqual(removedBookmarkPartitions([], ['a']), []);
});

check('orphanPartitions selects only unbacked nassau-web dirs', () => {
  const live = partitionDirName(partitionForBookmark('keep-me'));
  const orphan = partitionDirName(partitionForBookmark('gone'));
  const dirs = [live, orphan, 'some-other-app', 'nassau-web-nothex', ''];
  assert.deepEqual(orphanPartitions(dirs, ['keep-me']), [`persist:${orphan}`]);
  assert.deepEqual(orphanPartitions(dirs, ['keep-me', 'gone']), []);
  assert.deepEqual(orphanPartitions([], ['keep-me']), []);
});

check('state validation keeps valid channel languages, drops junk', () => {
  const item = (languages) => ({
    id: 'ch1', tabId: 'games', subsectionId: null, title: 'Chan',
    sourceType: 'channel', order: 0, createdAt: 1,
    streamUrl: 'https://streams.example/a.m3u8', languages,
  });
  const good = validateState(baseState({ items: [item(['en', 'es', 'en'])] }));
  assert.deepEqual(good.items[0].languages, ['en', 'es']);
  const junk = validateState(
    baseState({ items: [item(['ENGLISH', 'e', 42, '../x', 'fr', 'de', 'it', 'nl', 'ru'])] })
  );
  assert.deepEqual(junk.items[0].languages, ['fr', 'de', 'it', 'nl']);
  const none = validateState(baseState({ items: [item('en')] }));
  assert.equal(none.items[0].languages, undefined);
});

const checkAsync = async (name, fn) => {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

await checkAsync('wipeWebPartitions destroys the live view before clearing', async () => {
  const events = [];
  const sessions = new Map();
  const deps = {
    fromPartition: (partition) => {
      if (!sessions.has(partition)) {
        sessions.set(partition, {
          clearStorageData: async (...args) => {
            events.push(`storage:${partition}:${args.length}`);
          },
          clearCache: async () => events.push(`cache:${partition}`),
          clearAuthCache: async () => events.push(`auth:${partition}`),
        });
      }
      return sessions.get(partition);
    },
    destroyViewForPartitions: (partitions) =>
      events.push(`destroy:${partitions.join(',')}`),
    logError: () => events.push('log'),
  };
  const p1 = partitionForBookmark('a');
  const p2 = partitionForBookmark('b');
  assert.equal(await wipeWebPartitions([p1, p2], deps), true);
  // Destroy runs first (a live renderer can re-flush storage), and
  // clearStorageData is called with NO storages filter (arg count 0).
  assert.deepEqual(events, [
    `destroy:${p1},${p2}`,
    `storage:${p1}:0`,
    `cache:${p1}`,
    `auth:${p1}`,
    `storage:${p2}:0`,
    `cache:${p2}`,
    `auth:${p2}`,
  ]);
});

await checkAsync('wipeWebPartitions keeps going after one partition fails', async () => {
  const cleared = [];
  const logged = [];
  const deps = {
    fromPartition: (partition) => ({
      clearStorageData: async () => {
        if (partition.endsWith('bad')) throw new Error('disk gone');
        cleared.push(partition);
      },
      clearCache: async () => {},
      clearAuthCache: async () => {},
    }),
    destroyViewForPartitions: () => {},
    logError: (message) => logged.push(message),
  };
  const ok = await wipeWebPartitions(
    ['persist:nassau-web-bad', partitionForBookmark('good')],
    deps
  );
  assert.equal(ok, false);
  assert.deepEqual(cleared, [partitionForBookmark('good')]);
  assert.equal(logged.length, 1);
  assert.equal(await wipeWebPartitions([], deps), true);
});

/* --- A6: web toolbar host display --- */

check('webHostInfo reports host and scheme', () => {
  assert.deepEqual(webHostInfo('https://www.youtube.com/watch?v=1', 'https://www.youtube.com/'), {
    host: 'www.youtube.com',
    secure: true,
    differentHost: false,
    bookmarkHost: 'www.youtube.com',
  });
  const http = webHostInfo('http://example.com:8080/a', 'http://example.com/');
  assert.equal(http.host, 'example.com:8080');
  assert.equal(http.secure, false);
  assert.equal(http.differentHost, false);
});

check('webHostInfo flags a different host but not a www redirect', () => {
  assert.equal(
    webHostInfo('https://www.youtube.com/', 'https://youtube.com/').differentHost,
    false
  );
  assert.equal(
    webHostInfo('https://accounts.youtube.com/', 'https://www.youtube.com/').differentHost,
    true
  );
  const lookalike = webHostInfo('https://youtube-login.example.com/', 'https://www.youtube.com/');
  assert.equal(lookalike.differentHost, true);
  assert.equal(lookalike.bookmarkHost, 'www.youtube.com');
  // Scheme downgrade on the same host: not a host change, but insecure.
  const downgrade = webHostInfo('http://www.youtube.com/', 'https://www.youtube.com/');
  assert.equal(downgrade.differentHost, false);
  assert.equal(downgrade.secure, false);
});

check('webHostInfo keeps punycode and rejects non-web URLs', () => {
  const idn = webHostInfo('https://xn--ypal-43d9g.example/', 'https://paypal.example/');
  assert.equal(idn.host, 'xn--ypal-43d9g.example');
  assert.equal(idn.differentHost, true);
  assert.equal(webHostInfo('', 'https://example.com/'), null);
  assert.equal(webHostInfo(null, 'https://example.com/'), null);
  assert.equal(webHostInfo('about:blank', 'https://example.com/'), null);
  assert.equal(webHostInfo('file:///etc/passwd', 'https://example.com/'), null);
  assert.equal(webHostInfo('not a url', null), null);
  // No bookmark to compare against: host still shows, no flag.
  assert.equal(webHostInfo('https://example.com/', null).differentHost, false);
});

/* --- A10: executable download confirmation gate --- */

check('isExecutableDownload flags runnable/installable extensions', () => {
  for (const name of [
    'setup.desktop', 'install.sh', 'run.bash', 'run.zsh', 'Nassau.AppImage',
    'setup.exe', 'setup.msi', 'go.bat', 'go.cmd', 'go.com', 'go.scr',
    'mod.jar', 'installer.run', 'payload.bin', 'payload.elf', 'lib.so',
    'pkg.deb', 'pkg.rpm', 'pkg.pkg', 'disk.dmg', 'script.ps1', 'script.vbs',
    'script.js', 'script.mjs', 'script.py', 'script.pl', 'script.rb',
    'script.php', 'invoice.pdf.exe', 'SETUP.EXE', '../../evil.sh',
  ]) {
    assert.equal(isExecutableDownload(name), true, name);
  }
});

check('isExecutableDownload allows ordinary downloads', () => {
  for (const name of [
    'photo.jpg', 'manual.pdf', 'archive.zip', 'song.mp3', 'movie.mkv',
    'notes.txt', 'data.json', 'image.png', 'setup.exe.pdf', 'README',
    '.hidden', '', null, 42,
  ]) {
    assert.equal(isExecutableDownload(name), false, String(name));
  }
});

/* --- A16: player session isolation wiring --- */

check('player window uses its own guarded in-memory partition', () => {
  const main = fs.readFileSync(path.join(process.cwd(), 'electron/main.ts'), 'utf-8');
  // Non-persistent partition (no persist: prefix) for the player.
  assert.ok(main.includes("const PLAYER_PARTITION = 'nassau-player';"));
  assert.ok(main.includes('partition: PLAYER_PARTITION,'));
  // The same guard stack applies to both sessions.
  assert.ok(main.includes('applySessionGuards(session.defaultSession);'));
  assert.ok(main.includes('applySessionGuards(playerSession);'));
  // nassau-media is registered on the default session only — never
  // on the player session.
  assert.ok(!main.includes('playerSession.protocol'));
  assert.ok(!main.includes("fromPartition(PLAYER_PARTITION).protocol"));
});

console.log(`web: ${passed} checks passed`);
