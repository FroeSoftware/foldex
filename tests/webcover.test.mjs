// Logic tests for electron/webCover.ts + bookmark cover validation — run via npm test.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  coverAutoFetchAllowed,
  coverMissKey,
  fetchWebCover,
  imageWithinDimensionCap,
  parseCoverCandidates,
  parseImageDimensions,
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

/* --- image dimension caps (B8) --- */

function pngHeader(width, height) {
  const buf = Buffer.alloc(33);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function jpegHeader(width, height) {
  // SOI + APP0 segment + SOF0 segment.
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const sof = Buffer.alloc(11);
  sof.set([0xff, 0xc0, 0x00, 0x0b, 0x08], 0);
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  sof[9] = 1;
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof]);
}

function webpVp8x(width, height) {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'ascii');
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  buf[24] = (width - 1) & 0xff;
  buf[25] = ((width - 1) >> 8) & 0xff;
  buf[26] = ((width - 1) >> 16) & 0xff;
  buf[27] = (height - 1) & 0xff;
  buf[28] = ((height - 1) >> 8) & 0xff;
  buf[29] = ((height - 1) >> 16) & 0xff;
  return buf;
}

function webpVp8l(width, height) {
  const buf = Buffer.alloc(25);
  buf.write('RIFF', 0, 'ascii');
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8L', 12, 'ascii');
  buf[20] = 0x2f;
  const bits = (width - 1) | ((height - 1) << 14);
  buf[21] = bits & 0xff;
  buf[22] = (bits >> 8) & 0xff;
  buf[23] = (bits >> 16) & 0xff;
  buf[24] = (bits >> 24) & 0xff;
  return buf;
}

check('parseImageDimensions reads PNG/JPEG/WebP headers (B8)', () => {
  assert.deepEqual(parseImageDimensions(pngHeader(600, 900)), { width: 600, height: 900, type: 'png' });
  assert.deepEqual(parseImageDimensions(jpegHeader(1920, 1080)), { width: 1920, height: 1080, type: 'jpeg' });
  assert.deepEqual(parseImageDimensions(webpVp8x(800, 600)), { width: 800, height: 600, type: 'webp' });
  assert.deepEqual(parseImageDimensions(webpVp8l(320, 240)), { width: 320, height: 240, type: 'webp' });
  assert.equal(parseImageDimensions(Buffer.from('<html>nope</html>')), null);
  assert.equal(parseImageDimensions(Buffer.from([0x89, 0x50, 0x4e, 0x47])), null);
});

check('imageWithinDimensionCap rejects decoder bombs and non-images (B8)', () => {
  assert.equal(imageWithinDimensionCap(pngHeader(600, 900)), true);
  assert.equal(imageWithinDimensionCap(jpegHeader(8192, 8192)), false); // 67MP > 64MP
  assert.equal(imageWithinDimensionCap(pngHeader(8193, 10)), false); // per-side cap
  assert.equal(imageWithinDimensionCap(pngHeader(100000, 100000)), false);
  assert.equal(imageWithinDimensionCap(webpVp8x(16384, 16384)), false);
  assert.equal(imageWithinDimensionCap(Buffer.from('MZ not an image at all')), false);
  assert.equal(
    imageWithinDimensionCap(Buffer.from([0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 32, 32])),
    false,
    'ico excluded from library covers'
  );
});

check('coverMissKey derivation matches fetcher + prune (B14)', () => {
  assert.equal(coverMissKey('Some Game (USA)', 'game'), 'game:some game');
  assert.equal(coverMissKey('  Movie   Title ', 'movie'), 'movie:movie title');
  assert.equal(coverMissKey('x', 'game'), null);
  assert.equal(coverMissKey(42, 'game'), null);
  assert.equal(coverMissKey('Game', undefined), 'game:game');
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
  // Valid PNG signature + IHDR (600x900) so dimension parsing passes.
  const b = Buffer.alloc(n, 1);
  pngHeader(600, 900).copy(b, 0, 0, Math.min(33, n));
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

await checkAsync('fetchWebCover rejects dimension-bomb candidates (B8)', async () => {
  const deps = {
    fetchHtml: async () => ({
      html: '<meta property="og:image" content="/bomb.png"><link rel="icon" href="/ok.png">',
      finalUrl: 'https://example.com/',
    }),
    fetchImageBytes: async (url) =>
      url.endsWith('/bomb.png')
        ? Buffer.concat([pngHeader(100000, 100000), Buffer.alloc(500, 1)])
        : pngBytes(500),
    storeCover: () => '/cache/ok.png',
  };
  const res = await fetchWebCover('https://example.com/', deps);
  assert.deepEqual(res, { coverPath: '/cache/ok.png' });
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
