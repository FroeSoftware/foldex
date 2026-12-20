// Logic tests for electron/webCover.ts + bookmark cover validation — run via npm test.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  coverAutoFetchAllowed,
  fetchWebCover,
  parseCoverCandidates,
  planWebCoverFetch,
  sniffImageType,
  webCoverNeedsFetch,
  WEB_COVER_MISS_TTL_MS,
} from '../electron/webCover.ts';
import { validateState } from '../electron/stateValidation.ts';

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`ok - ${name}`); };
const checkAsync = async (name, fn) => { await fn(); passed += 1; console.log(`ok - ${name}`); };

/* --- parseCoverCandidates --- */

check('og beats twitter beats apple beats icon beats favicon', () => {
  const html = `<html><head>
    <link rel="icon" sizes="32x32" href="/icon32.png">
    <meta name="twitter:image" content="https://cdn.example.com/tw.jpg">
    <link rel="apple-touch-icon" sizes="180x180" href="/apple.png">
    <meta property="og:image" content="https://cdn.example.com/og.jpg">
  </head></html>`;
  assert.deepEqual(parseCoverCandidates(html, 'https://example.com/page'), [
    'https://cdn.example.com/og.jpg',
    'https://cdn.example.com/tw.jpg',
    'https://example.com/apple.png',
    'https://example.com/icon32.png',
    'https://example.com/favicon.ico',
  ]);
});

check('largest apple-touch-icon wins; twitter:image:src works', () => {
  const html = `
    <meta name="twitter:image:src" content="/tw.png">
    <link rel="apple-touch-icon" sizes="120x120" href="/a120.png">
    <link rel="apple-touch-icon-precomposed" sizes="180x180" href="/a180.png">
    <link rel="apple-touch-icon" href="/a-none.png">`;
  assert.deepEqual(parseCoverCandidates(html, 'https://example.com/'), [
    'https://example.com/tw.png',
    'https://example.com/a180.png',
    'https://example.com/a120.png',
    'https://example.com/a-none.png',
    'https://example.com/favicon.ico',
  ]);
});

check('icon: largest >=96 preferred, else largest available', () => {
  const big = `
    <link rel="shortcut icon" sizes="32x32" href="/i32.png">
    <link rel="icon" sizes="192x192" href="/i192.png">
    <link rel="icon" sizes="64x64" href="/i64.png">`;
  assert.deepEqual(parseCoverCandidates(big, 'https://example.com/'), [
    'https://example.com/i192.png',
    'https://example.com/i64.png',
    'https://example.com/i32.png',
    'https://example.com/favicon.ico',
  ]);
  const small = `
    <link rel="icon" sizes="16x16" href="/i16.png">
    <link rel="icon" sizes="48x48" href="/i48.png">`;
  assert.deepEqual(parseCoverCandidates(small, 'https://example.com/'), [
    'https://example.com/i48.png',
    'https://example.com/i16.png',
    'https://example.com/favicon.ico',
  ]);
});

check('relative and protocol-relative URLs resolve against the page URL', () => {
  const html = `
    <meta property="og:image" content="//cdn.example.net/og.jpg">
    <meta name="twitter:image" content="img/tw.jpg">`;
  assert.deepEqual(parseCoverCandidates(html, 'https://example.com/blog/post'), [
    'https://cdn.example.net/og.jpg',
    'https://example.com/blog/img/tw.jpg',
    'https://example.com/favicon.ico',
  ]);
});

check('data: URIs and private-host candidates are skipped; http upgraded', () => {
  const html = `
    <meta property="og:image" content="data:image/png;base64,iVBORw0KGgo=">
    <meta name="twitter:image" content="http://192.168.1.5/tw.jpg">
    <link rel="icon" href="http://example.com/icon.png">`;
  assert.deepEqual(parseCoverCandidates(html, 'https://example.com/'), [
    'https://example.com/icon.png',
    'https://example.com/favicon.ico',
  ]);
});

check('malformed HTML yields only the favicon fallback', () => {
  assert.deepEqual(parseCoverCandidates('not html at all <<<', 'https://example.com/x'), [
    'https://example.com/favicon.ico',
  ]);
  assert.deepEqual(parseCoverCandidates('', 'https://example.com/x'), [
    'https://example.com/favicon.ico',
  ]);
  assert.deepEqual(parseCoverCandidates('<meta property="og:image">', 'not a url'), []);
});

check('attribute order/quoting/case handled; duplicates deduped; entities decoded', () => {
  const html = `
    <META CONTENT='https://cdn.example.com/og.jpg?a=1&amp;b=2' PROPERTY="og:image">
    <meta property="og:image" content="https://cdn.example.com/og.jpg?a=1&b=2">`;
  assert.deepEqual(parseCoverCandidates(html, 'https://example.com/'), [
    'https://cdn.example.com/og.jpg?a=1&b=2',
    'https://example.com/favicon.ico',
  ]);
});

check('mask-icon ignored as cover art', () => {
  const html = `<link rel="mask-icon" href="/mask.svg" color="#000">`;
  assert.deepEqual(parseCoverCandidates(html, 'https://example.com/'), [
    'https://example.com/favicon.ico',
  ]);
});

/* --- sniffImageType --- */

check('sniffImageType recognizes jpeg/png/webp/gif/ico by magic bytes', () => {
  assert.equal(sniffImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])), 'jpeg');
  assert.equal(sniffImageType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])), 'png');
  assert.equal(
    sniffImageType(Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP')])),
    'webp'
  );
  assert.equal(sniffImageType(Buffer.from('GIF89a....')), 'gif');
  assert.equal(sniffImageType(Buffer.from([0x00, 0x00, 0x01, 0x00, 0x01, 0x00])), 'ico');
});

check('sniffImageType rejects unknown/short/html bytes', () => {
  assert.equal(sniffImageType(Buffer.from('<!DOCTYPE html><html>')), null);
  assert.equal(sniffImageType(Buffer.from([0xff, 0xd8])), null);
  assert.equal(sniffImageType(Buffer.from('RIFFxxxxAVI ')), null);
  assert.equal(sniffImageType(Buffer.alloc(0)), null);
});

/* --- planWebCoverFetch / gates --- */

check('planWebCoverFetch upgrades http and skips private hosts without network', () => {
  assert.deepEqual(planWebCoverFetch('https://example.com/a'), { fetchUrl: 'https://example.com/a' });
  assert.deepEqual(planWebCoverFetch('http://example.com/a'), { fetchUrl: 'https://example.com/a' });
  assert.deepEqual(planWebCoverFetch('http://example.com:80/a'), { fetchUrl: 'https://example.com/a' });
  assert.deepEqual(planWebCoverFetch('http://192.168.1.10/admin'), { skip: 'private-host' });
  assert.deepEqual(planWebCoverFetch('https://localhost:8443/'), { skip: 'private-host' });
  assert.deepEqual(planWebCoverFetch('http://[::1]/'), { skip: 'private-host' });
  assert.deepEqual(planWebCoverFetch('http://nas.local/'), { skip: 'private-host' });
  assert.deepEqual(planWebCoverFetch('file:///etc/passwd'), { skip: 'invalid-url' });
  assert.deepEqual(planWebCoverFetch('not a url'), { skip: 'invalid-url' });
});

check('coverAutoFetchAllowed mirrors library consent semantics', () => {
  assert.equal(coverAutoFetchAllowed({ coverFetchConsent: true }), true);
  assert.equal(coverAutoFetchAllowed({ coverFetchConsent: true, autoFetchCovers: true }), true);
  assert.equal(coverAutoFetchAllowed({ coverFetchConsent: true, autoFetchCovers: false }), false);
  assert.equal(coverAutoFetchAllowed({ coverFetchConsent: false }), false);
  assert.equal(coverAutoFetchAllowed({}), false);
  assert.equal(coverAutoFetchAllowed(null), false);
  assert.equal(coverAutoFetchAllowed(undefined), false);
});

check('webCoverNeedsFetch honors cover presence and the 30-day negative cache', () => {
  const now = 1_000_000_000_000;
  assert.equal(webCoverNeedsFetch({}, now), true);
  assert.equal(webCoverNeedsFetch({ coverPath: '/x/y.jpg' }, now), false);
  assert.equal(webCoverNeedsFetch({ coverCheckedAt: now - 1000 }, now), false);
  assert.equal(webCoverNeedsFetch({ coverCheckedAt: now - WEB_COVER_MISS_TTL_MS }, now), true);
  assert.equal(webCoverNeedsFetch({ coverCheckedAt: -5 }, now), true);
});

/* --- fetchWebCover orchestration --- */

const pngBytes = (n) => {
  const b = Buffer.alloc(n, 1);
  b[0] = 0x89; b[1] = 0x50; b[2] = 0x4e; b[3] = 0x47;
  return b;
};

await checkAsync('fetchWebCover stores the first sniff-valid candidate', async () => {
  const stored = [];
  const deps = {
    fetchHtml: async () => ({
      html: '<meta property="og:image" content="/og.png"><link rel="icon" href="/i.png">',
      finalUrl: 'https://example.com/',
    }),
    fetchImageBytes: async (url) => (url.endsWith('/og.png') ? pngBytes(500) : null),
    storeCover: (bytes, type) => { stored.push(type); return '/cache/abc.png'; },
  };
  const res = await fetchWebCover('http://example.com/', deps);
  assert.deepEqual(res, { coverPath: '/cache/abc.png' });
  assert.deepEqual(stored, ['png']);
});

await checkAsync('fetchWebCover skips bad-magic and tiny candidates, caps attempts at 3', async () => {
  const tried = [];
  const deps = {
    fetchHtml: async () => ({
      html:
        '<meta property="og:image" content="/a.png">' +
        '<meta name="twitter:image" content="/b.png">' +
        '<link rel="apple-touch-icon" href="/c.png">' +
        '<link rel="icon" href="/d.png">',
      finalUrl: 'https://example.com/',
    }),
    fetchImageBytes: async (url) => {
      tried.push(url);
      if (url.endsWith('/a.png')) return Buffer.from('<html>error page</html>'.padEnd(200, ' '));
      if (url.endsWith('/b.png')) return pngBytes(50); // too small
      return pngBytes(500);
    },
    storeCover: () => '/cache/ok.png',
  };
  const res = await fetchWebCover('https://example.com/', deps);
  assert.deepEqual(res, { coverPath: '/cache/ok.png' });
  assert.deepEqual(tried, [
    'https://example.com/a.png',
    'https://example.com/b.png',
    'https://example.com/c.png',
  ]);
});

await checkAsync('fetchWebCover returns none for private hosts without network calls', async () => {
  let calls = 0;
  const deps = {
    fetchHtml: async () => { calls += 1; return null; },
    fetchImageBytes: async () => { calls += 1; return null; },
    storeCover: () => { calls += 1; return '/x'; },
  };
  assert.deepEqual(await fetchWebCover('http://192.168.0.5/', deps), { none: true });
  assert.equal(calls, 0);
});

await checkAsync('fetchWebCover returns none when the page fetch fails', async () => {
  const deps = {
    fetchHtml: async () => null,
    fetchImageBytes: async () => pngBytes(500),
    storeCover: () => '/x',
  };
  assert.deepEqual(await fetchWebCover('https://example.com/', deps), { none: true });
});

/* --- stateValidation cover containment --- */

const baseState = (bookmarks) => ({
  tabs: [{ id: 'web', name: 'Web', icon: 'globe', kind: 'web' }],
  subsections: [],
  items: [],
  recent: [],
  activeTabId: 'web',
  activeSubsectionId: null,
  sortMode: 'custom',
  display: {},
  trim: {},
  audio: {},
  webBookmarks: bookmarks,
});
const bm = (overrides = {}) => ({
  id: 'b1', tabId: 'web', title: 'Site', url: 'https://example.com',
  order: 0, createdAt: 1, ...overrides,
});

check('stateValidation keeps a coverPath inside the cover-cache dir', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nassau-cover-cache-'));
  const inside = path.join(dir, 'abc123.jpg');
  fs.writeFileSync(inside, 'x');
  const out = validateState(baseState([bm({ coverPath: inside, coverCheckedAt: 42 })]), dir);
  assert.equal(out.webBookmarks[0].coverPath, inside);
  assert.equal(out.webBookmarks[0].coverCheckedAt, 42);
});

check('stateValidation drops coverPath outside the cache dir / traversal / bad ext', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nassau-cover-cache-'));
  const outside = path.join(os.tmpdir(), 'evil.jpg');
  const out = validateState(baseState([
    bm({ id: 'o1', coverPath: outside }),
    bm({ id: 'o2', coverPath: path.join(dir, '..', 'escape.png') }),
    bm({ id: 'o3', coverPath: path.join(dir, 'notes.txt') }),
    bm({ id: 'o4', coverPath: 'relative/path.jpg' }),
  ]), dir);
  for (const b of out.webBookmarks) assert.equal(b.coverPath, undefined, b.id);
});

check('stateValidation drops a coverPath that symlinks out of the cache dir', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nassau-cover-cache-'));
  const outsideFile = path.join(os.tmpdir(), `nassau-outside-${Date.now()}.jpg`);
  fs.writeFileSync(outsideFile, 'x');
  const link = path.join(dir, 'link.jpg');
  fs.symlinkSync(outsideFile, link);
  const out = validateState(baseState([bm({ coverPath: link })]), dir);
  assert.equal(out.webBookmarks[0].coverPath, undefined);
});

check('stateValidation drops coverPath when no cache dir is known; bad coverCheckedAt dropped', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nassau-cover-cache-'));
  const inside = path.join(dir, 'a.png');
  const noDir = validateState(baseState([bm({ coverPath: inside })]));
  assert.equal(noDir.webBookmarks[0].coverPath, undefined);
  const badStamp = validateState(baseState([bm({ coverCheckedAt: -1 })]), dir);
  assert.equal(badStamp.webBookmarks[0].coverCheckedAt, undefined);
  const nanStamp = validateState(baseState([bm({ coverCheckedAt: 'yesterday' })]), dir);
  assert.equal(nanStamp.webBookmarks[0].coverCheckedAt, undefined);
});

console.log(`\nwebcover: ${passed} checks passed`);
