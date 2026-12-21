// Logic tests for electron/webBookmarks.ts + web state validation — run via npm test.
import assert from 'node:assert';
import { chromeUserAgent, partitionForBookmark, validateWebUrl } from '../electron/webBookmarks.ts';
import { sanitizeDownloadFilename, uniqueDownloadPath } from '../electron/downloads.ts';
import { validateState } from '../electron/stateValidation.ts';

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

console.log(`web: ${passed} checks passed`);
