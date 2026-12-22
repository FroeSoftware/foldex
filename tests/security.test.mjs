// Logic tests for the v0.3.0 security-audit fixes.
// Run: npm test (esbuild-bundles each test file, then node).
import assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import {
  cleanDisplayText,
  createPinnedFetch,
  createPinnedFetchWithFallback,
  fetchWithRedirectValidation,
  formatArgvForDialog,
  hasJpegMagic,
  isAllowedMediaPath,
  isLanOrLoopbackAddress,
  isPrivateOrLocalHost,
  findDangerousEnvTokens,
  isDangerousEnvAssignment,
  isSafeOpenPathTarget,
  isSafeSteamUrl,
  manualNavigationAllowed,
  MEDIA_RESPONSE_HEADERS,
  quoteCommandArg,
  readFilePrefixSync,
  readFileWithinCapSync,
  readTextFileWithinCapSync,
  readTextWithCap,
  splitCommandArgs,
  steamRunUrl,
  stripBidiControls,
  unwrapEnvArgv,
  urlHostIsPrivateOrLocal,
  writePrivateFileSync,
} from '../electron/security.ts';
import { parseDesktopExec, steamAppIdForTarget } from '../electron/resolvers.ts';
import { validateHealthMap, validateState } from '../electron/stateValidation.ts';
import {
  gunzipBounded,
  inflateBounded,
  validateCsoHeader,
} from '../electron/resolvers.ts';
import {
  crc32OfBuffer,
  extractZipRomToCache,
  isSafeZipEntryName,
  listZipEntries,
  MAX_EXTRACTED_BYTES,
  MAX_TOTAL_EXTRACTED_BYTES,
  MAX_ZIP_COMPANIONS,
  predictedExtractedPath,
  readZipEntryData,
  zipEntryRatioExceeded,
  zipExtractionTotalBytes,
} from '../electron/zipRom.ts';
import {
  isSafeLogoUrl,
  isStreamUrlAllowed,
  sanitizeLogoUrl,
  sanitizeLogoUrlForOrigin,
} from '../src/utils/urlSafety.ts';
import { findUnprovenancedChanges } from '../electron/stateProvenance.ts';
import { parseM3u } from '../src/utils/m3u.ts';
import { MAX_PROBES_PER_HOST } from '../src/utils/iptvHealth.ts';
import { HLS_FEATURE_LOCKDOWN } from '../src/utils/iptvEngine.ts';

let passed = 0;
const check = (name, fn) => {
  const result = fn();
  if (result instanceof Promise) {
    return result.then(() => {
      passed += 1;
      console.log(`ok - ${name}`);
    });
  }
  passed += 1;
  console.log(`ok - ${name}`);
  return Promise.resolve();
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nassau-sec-test-'));
const cacheDir = path.join(tmp, 'cover-cache');
fs.mkdirSync(cacheDir, { recursive: true });
const cachedCover = path.join(cacheDir, 'abc.jpg');
fs.writeFileSync(cachedCover, 'jpeg-bytes');
const customCover = path.join(tmp, 'my-cover.png');
fs.writeFileSync(customCover, 'png-bytes');
const secret = path.join(tmp, 'secret.txt');
fs.writeFileSync(secret, 'nope');

await check('media allowlist serves cache files, rejects everything else', () => {
  const registered = new Set();
  assert.equal(isAllowedMediaPath(cachedCover, [cacheDir], registered), true);
  assert.equal(isAllowedMediaPath(secret, [cacheDir], registered), false);
  assert.equal(isAllowedMediaPath('/etc/passwd', [cacheDir], registered), false);
  assert.equal(isAllowedMediaPath(customCover, [cacheDir], registered), false);
  assert.equal(isAllowedMediaPath('relative/path.jpg', [cacheDir], registered), false);
});

await check('media allowlist serves explicitly registered paths', () => {
  const registered = new Set([fs.realpathSync(customCover)]);
  assert.equal(isAllowedMediaPath(customCover, [cacheDir], registered), true);
  assert.equal(isAllowedMediaPath(secret, [cacheDir], registered), false);
});

await check('media allowlist resolves symlinks before deciding', () => {
  const link = path.join(cacheDir, 'link.jpg');
  fs.symlinkSync(secret, link);
  assert.equal(isAllowedMediaPath(link, [cacheDir], new Set()), false);
});

await check('private/local host detection (IPv4)', () => {
  for (const host of [
    '127.0.0.1', '10.0.0.5', '192.168.1.20', '172.16.0.1', '172.31.255.1',
    '169.254.1.1', '0.0.0.0', '100.64.1.1', '198.18.0.1', '255.255.255.255',
  ]) {
    assert.equal(isPrivateOrLocalHost(host), true, host);
  }
  for (const host of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '93.184.216.34']) {
    assert.equal(isPrivateOrLocalHost(host), false, host);
  }
});

await check('private/local host detection (names + IPv6)', () => {
  assert.equal(isPrivateOrLocalHost('localhost'), true);
  assert.equal(isPrivateOrLocalHost('tuner.local'), true);
  assert.equal(isPrivateOrLocalHost('example.com'), false);
  assert.equal(isPrivateOrLocalHost('::1'), true);
  assert.equal(isPrivateOrLocalHost('fe80::1'), true);
  assert.equal(isPrivateOrLocalHost('fd00::1'), true);
  assert.equal(isPrivateOrLocalHost('::ffff:192.168.0.1'), true);
  assert.equal(isPrivateOrLocalHost('::ffff:8.8.8.8'), false);
  assert.equal(isPrivateOrLocalHost('2606:4700:4700::1111'), false);
  assert.equal(urlHostIsPrivateOrLocal('http://192.168.1.5:8080/x.m3u8'), true);
  assert.equal(urlHostIsPrivateOrLocal('https://streams.example/x.m3u8'), false);
  assert.equal(urlHostIsPrivateOrLocal('not a url'), true);
});

await check('IPv6 embeddings classify by embedded IPv4 in every spelling (B1)', () => {
  // URL-canonical hex forms — the exact bypass from the audit PoC.
  for (const host of [
    '::ffff:7f00:1', // 127.0.0.1 mapped, canonical
    '::ffff:7f00:0001',
    '::ffff:a9fe:a9fe', // 169.254.169.254
    '::ffff:0a00:0001', // 10.0.0.1
    '::ffff:c0a8:101', // 192.168.1.1
    '::7f00:1', // compatible 127.0.0.1
    '::ffff:127.0.0.1', // dotted mapped
    '::127.0.0.1', // dotted compatible
    '0:0:0:0:0:ffff:7f00:1', // expanded mapped
    '::ffff:ac10:1', // 172.16.0.1
    '64:ff9b::a00:1', // NAT64 10.0.0.1
    '64:ff9b:1::1', // local-use NAT64
    '2002:7f00:1::', // 6to4 127.0.0.1
    '2001:0:7f00:1::', // Teredo server 127.0.0.1
    'fe80::1%eth0', // zone-id link-local
    'fe80::1%25eth0',
    'ff02::1', // multicast
    'fec0::1', // site-local (deprecated)
    '2001:db8::1', // documentation
    '100::1', // discard-only
    '::', '::1', 'fd12:3456::1', 'fe9a::1',
  ]) {
    assert.equal(isPrivateOrLocalHost(host), true, host);
    assert.equal(isPrivateOrLocalHost(`[${host}]`), true, `[${host}]`);
  }
  for (const host of [
    '::ffff:808:808', // mapped 8.8.8.8
    '::ffff:8.8.8.8',
    '64:ff9b::808:808', // NAT64 8.8.8.8
    '2002:808:808::', // 6to4 8.8.8.8
    '2606:4700:4700::1111',
    '2001:4860:4860::8888',
  ]) {
    assert.equal(isPrivateOrLocalHost(host), false, host);
  }
  // Through real URL parsing (canonicalization is the attack surface).
  assert.equal(urlHostIsPrivateOrLocal('http://[::ffff:127.0.0.1]:8080/admin'), true);
  assert.equal(urlHostIsPrivateOrLocal('http://[::ffff:a9fe:a9fe]/latest/meta-data/'), true);
  assert.equal(urlHostIsPrivateOrLocal('http://[::ffff:8.8.8.8]/x'), false);
  assert.equal(urlHostIsPrivateOrLocal('http://[0:0:0:0:0:ffff:7f00:1]/x'), true);
  // Numeric IPv4 spellings fail closed / classify numerically.
  assert.equal(isPrivateOrLocalHost('0177.0.0.1'), true);
  assert.equal(isPrivateOrLocalHost('2130706433'), true); // 127.0.0.1 as integer
  assert.equal(isPrivateOrLocalHost('134744072'), false); // 8.8.8.8 as integer
  assert.equal(isPrivateOrLocalHost('127.1'), true);
  assert.equal(isPrivateOrLocalHost('999.1.1.1'), true);
  // Resolver-answer checker shares the parser (hex mapped forms included).
  assert.equal(isLanOrLoopbackAddress('::ffff:7f00:1'), true);
  assert.equal(isLanOrLoopbackAddress('::ffff:127.0.0.1'), true);
  assert.equal(isLanOrLoopbackAddress('::ffff:808:808'), false);
  assert.equal(isLanOrLoopbackAddress('::ffff:100:1'), false); // 1.0.0.1 mapped
  assert.equal(isLanOrLoopbackAddress('fe80::1'), true);
  assert.equal(isLanOrLoopbackAddress('64:ff9b::c0a8:101'), true);
  assert.equal(isLanOrLoopbackAddress('2606:4700:4700::1111'), false);
  assert.equal(isLanOrLoopbackAddress('198.18.0.1'), false); // fake-IP proxy range stays allowed
  assert.equal(isLanOrLoopbackAddress('100.64.0.1'), false); // CGNAT stays allowed
});

await check('classifier covers translated/multicast/special ranges (second-pass)', () => {
  for (const host of [
    '::ffff:0:7f00:1', // IPv4-translated 127.0.0.1 (SIIT)
    '::ffff:0:127.0.0.1',
    '224.0.0.1', '239.255.255.250', // multicast
    '192.31.196.1', '192.175.48.1', '198.97.38.1',
    '2001:2::1', '5f00::1', '3fff::1',
  ]) {
    assert.equal(isPrivateOrLocalHost(host), true, host);
  }
  assert.equal(isPrivateOrLocalHost('::ffff:0:808:808'), false); // translated 8.8.8.8
  assert.equal(isLanOrLoopbackAddress('::ffff:0:7f00:1'), true);
  assert.equal(urlHostIsPrivateOrLocal('http://[::ffff:0:127.0.0.1]/admin'), true);
});

await check('logo URL validation rejects dangerous schemes', () => {
  assert.equal(isSafeLogoUrl('https://img.example/logo.png'), true);
  assert.equal(isSafeLogoUrl('http://img.example/logo.png'), true);
  assert.equal(isSafeLogoUrl('data:image/png;base64,iVBORw0KGgo='), true);
  assert.equal(isSafeLogoUrl('file:///etc/passwd'), false);
  assert.equal(isSafeLogoUrl('nassau-media://local/?path=/etc/passwd'), false);
  assert.equal(isSafeLogoUrl('javascript:alert(1)'), false);
  assert.equal(isSafeLogoUrl(''), false);
  assert.equal(sanitizeLogoUrl('file:///x.png'), undefined);
  assert.equal(sanitizeLogoUrl(' https://img.example/l.png '), 'https://img.example/l.png');
});

const playlist = `#EXTM3U
#EXTINF:-1 tvg-id="Pub.us" tvg-logo="https://img.example/pub.png",Public
https://streams.example/pub.m3u8
#EXTINF:-1 tvg-id="Lan.us" tvg-logo="https://img.example/lan.png",LAN Tuner
http://192.168.1.50:5004/auto/v3.1
#EXTINF:-1 tvg-id="Evil.us" tvg-logo="file:///etc/passwd",Evil Logo
https://streams.example/evil.m3u8
#EXTINF:-1 tvg-id="PrivLogo.us" tvg-logo="http://10.0.0.9/logo.png",Private Logo
https://streams.example/pl.m3u8
`;

await check('catalog parse drops private streams, sanitizes logos', () => {
  const channels = parseM3u(playlist, { allowPrivateHosts: false });
  assert.deepEqual(channels.map((c) => c.name), ['Public', 'Evil Logo', 'Private Logo']);
  assert.equal(channels.find((c) => c.name === 'Evil Logo').logoUrl, undefined);
  assert.equal(channels.find((c) => c.name === 'Private Logo').logoUrl, undefined);
  assert.equal(channels.find((c) => c.name === 'Public').logoUrl, 'https://img.example/pub.png');
});

await check('user playlist parse keeps LAN streams, still sanitizes logos', () => {
  const channels = parseM3u(playlist, { allowPrivateHosts: true });
  assert.equal(channels.length, 4);
  assert.ok(channels.some((c) => c.streamUrl.includes('192.168.1.50')));
  assert.equal(channels.find((c) => c.name === 'Evil Logo').logoUrl, undefined);
  assert.equal(channels.find((c) => c.name === 'Private Logo').logoUrl, 'http://10.0.0.9/logo.png');
});

await check('fetch text cap aborts oversized responses', async () => {
  const big = new Response('x'.repeat(5000), {
    headers: { 'content-length': '5000' },
  });
  await assert.rejects(() => readTextWithCap(big, 1024, 'Playlist'), /too large/);
  const streamed = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('y'.repeat(2000)));
        controller.enqueue(new TextEncoder().encode('y'.repeat(2000)));
        controller.close();
      },
    })
  );
  await assert.rejects(() => readTextWithCap(streamed, 1024, 'Playlist'), /exceeded/);
  const ok = new Response('small');
  assert.equal(await readTextWithCap(ok, 1024, 'Playlist'), 'small');
});

await check('bounded decompression refuses bombs', () => {
  const bomb = zlib.gzipSync(Buffer.alloc(4 * 1024 * 1024, 0));
  assert.equal(gunzipBounded(bomb, 1024 * 1024), null);
  assert.equal(gunzipBounded(bomb, 8 * 1024 * 1024).length, 4 * 1024 * 1024);
  const deflated = zlib.deflateSync(Buffer.alloc(2 * 1024 * 1024, 7));
  assert.equal(inflateBounded(deflated, 1024), null);
  assert.equal(inflateBounded(deflated, 4 * 1024 * 1024).length, 2 * 1024 * 1024);
});

await check('CSO header validation rejects crafted sizes', () => {
  const makeHeader = ({ headerSize = 24, totalBytes = 2048n * 100n, blockSize = 2048, align = 0 }) => {
    const header = Buffer.alloc(0x18);
    header.write('CISO', 0, 'ascii');
    header.writeUInt32LE(headerSize, 4);
    header.writeBigUInt64LE(totalBytes, 8);
    header.writeUInt32LE(blockSize, 16);
    header[21] = align;
    return header;
  };
  const fileSize = 24 + 101 * 4 + 5000;
  assert.ok(validateCsoHeader(makeHeader({}), fileSize));
  assert.equal(validateCsoHeader(makeHeader({ blockSize: 0 }), fileSize), null);
  assert.equal(validateCsoHeader(makeHeader({ blockSize: 64 * 1024 * 1024 }), fileSize), null);
  assert.equal(validateCsoHeader(makeHeader({ totalBytes: 10n ** 15n }), fileSize), null);
  assert.equal(validateCsoHeader(makeHeader({ align: 99 }), fileSize), null);
  assert.equal(validateCsoHeader(makeHeader({}), 100), null); // index past EOF
  const badMagic = makeHeader({});
  badMagic.write('NOPE', 0, 'ascii');
  assert.equal(validateCsoHeader(badMagic, fileSize), null);
});

await check('per-zip extraction budget enforces total cap', () => {
  const entry = (size) => ({
    name: 'rom.bin', isDirectory: false, method: 8,
    compressedSize: size, uncompressedSize: size, crc32: 0,
    localHeaderOffset: 0, encrypted: false,
  });
  const companion = (size) => ({ entry: entry(size), relativePath: 'rom.bin' });
  assert.equal(zipExtractionTotalBytes(entry(100), [companion(50)]), 150);
  assert.equal(zipExtractionTotalBytes(entry(MAX_EXTRACTED_BYTES + 1)), null);
  assert.equal(
    zipExtractionTotalBytes(entry(MAX_EXTRACTED_BYTES), [
      companion(MAX_EXTRACTED_BYTES),
      companion(MAX_EXTRACTED_BYTES),
      companion(1),
    ]),
    null
  );
  assert.equal(
    zipExtractionTotalBytes(entry(MAX_EXTRACTED_BYTES), [companion(MAX_EXTRACTED_BYTES)]),
    MAX_TOTAL_EXTRACTED_BYTES
  );
});

await check('private file writes are owner-only (0o600 / 0o700)', () => {
  const target = path.join(tmp, 'private-dir', 'state.json');
  writePrivateFileSync(target, '{"secret":true}');
  assert.equal(fs.statSync(target).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(target)).mode & 0o777, 0o700);
  assert.equal(fs.readFileSync(target, 'utf-8'), '{"secret":true}');
});

/* --- Deep-audit 2026-12-21: parser/theme/file-handling batch --- */

await check('writePrivateFileSync never follows a planted tmp symlink (L-8)', () => {
  const dir = path.join(tmp, 'oexcl');
  fs.mkdirSync(dir, { recursive: true });
  const victim = path.join(dir, 'victim.txt');
  fs.writeFileSync(victim, 'original');
  const target = path.join(dir, 'state.json');
  // The old predictable tmp name, pre-planted as a symlink.
  fs.symlinkSync(victim, `${target}.tmp-${process.pid}`);
  writePrivateFileSync(target, 'new-state');
  assert.equal(fs.readFileSync(victim, 'utf-8'), 'original');
  assert.equal(fs.readFileSync(target, 'utf-8'), 'new-state');
  // No tmp litter left behind besides the planted link itself.
  const leftovers = fs.readdirSync(dir).filter((n) => n.includes('.tmp-'));
  assert.deepEqual(leftovers, [`state.json.tmp-${process.pid}`]);
});

await check('bounded disk reads cap prefix and refuse oversize files (B13/L-1)', () => {
  const big = path.join(tmp, 'big.json');
  fs.writeFileSync(big, Buffer.alloc(4096, 0x61));
  assert.equal(readFilePrefixSync(big, 100).length, 100);
  assert.equal(readFileWithinCapSync(big, 100), null);
  assert.equal(readTextFileWithinCapSync(big, 100), null);
  assert.equal(readFileWithinCapSync(big, 8192).length, 4096);
  assert.equal(readFilePrefixSync(path.join(tmp, 'missing'), 100), null);
  assert.equal(readFileWithinCapSync(tmp, 8192), null); // directory, not a file
});

await check('JPEG magic + media response headers (L-8/A9)', () => {
  assert.equal(hasJpegMagic(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), true);
  assert.equal(hasJpegMagic(Buffer.from([0xff, 0xd8, 0x00])), false);
  assert.equal(hasJpegMagic(Buffer.from('<html>')), false);
  assert.equal(hasJpegMagic(Buffer.alloc(0)), false);
  assert.equal(MEDIA_RESPONSE_HEADERS['X-Content-Type-Options'], 'nosniff');
  assert.equal(MEDIA_RESPONSE_HEADERS['Content-Security-Policy'], 'sandbox');
});

await check('manual navigation allows only the opened file (L-2/A8)', () => {
  const manual = 'file:///home/u/manuals/Game%20Manual.pdf';
  assert.equal(manualNavigationAllowed(manual, manual), true);
  assert.equal(manualNavigationAllowed(`${manual}#page=3`, manual), true);
  assert.equal(manualNavigationAllowed('file:///home/u/manuals/other.pdf', manual), false);
  assert.equal(manualNavigationAllowed('file:///etc/passwd', manual), false);
  assert.equal(manualNavigationAllowed('https://example.com/x.pdf', manual), false);
  assert.equal(manualNavigationAllowed('not a url', manual), false);
});

await check('isSafeZipEntryName rejects dot segments, NUL, backslashes (L-7)', () => {
  assert.equal(isSafeZipEntryName('a/b.png'), true);
  assert.equal(isSafeZipEntryName('a/./b'), false);
  assert.equal(isSafeZipEntryName('./a'), false);
  assert.equal(isSafeZipEntryName('a\0b'), false);
  assert.equal(isSafeZipEntryName('a\\b'), false);
  assert.equal(isSafeZipEntryName('../evil'), false);
  assert.equal(isSafeZipEntryName('a//b'), false);
  assert.equal(isSafeZipEntryName('/abs'), false);
  assert.equal(isSafeZipEntryName(''), false);
});

/* Minimal stored-zip writer for CRC tests (local + central + EOCD). */
function buildStoredZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data, crcOverride } of entries) {
    const nameBuf = Buffer.from(name, 'utf-8');
    const crc = crcOverride ?? crc32OfBuffer(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cdSize = centrals.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

await check('readZipEntryData verifies CRC and exact size (L-7)', async () => {
  const goodPath = path.join(tmp, 'crc-good.zip');
  fs.writeFileSync(goodPath, buildStoredZip([{ name: 'a.txt', data: Buffer.from('hello') }]));
  const [good] = listZipEntries(goodPath);
  assert.equal((await readZipEntryData(goodPath, good, 1024)).toString(), 'hello');

  const badPath = path.join(tmp, 'crc-bad.zip');
  fs.writeFileSync(
    badPath,
    buildStoredZip([{ name: 'a.txt', data: Buffer.from('hello'), crcOverride: 0xdeadbeef }])
  );
  const [bad] = listZipEntries(badPath);
  await assert.rejects(() => readZipEntryData(badPath, bad, 1024), /corrupt/);
});

await check('extract cache hit re-verifies CRC and re-extracts tampered files (L-8)', async () => {
  const zipPath = path.join(tmp, 'rom-cache.zip');
  const rom = Buffer.from('ROM-BYTES-0123456789');
  fs.writeFileSync(zipPath, buildStoredZip([{ name: 'game.gb', data: rom }]));
  const cacheRoot = path.join(tmp, 'extracted-cache');
  const [entry] = listZipEntries(zipPath);
  const first = await extractZipRomToCache(cacheRoot, zipPath, entry);
  assert.equal(first.ok, true, first.message);
  const dest = predictedExtractedPath(cacheRoot, zipPath, entry);
  assert.equal(fs.readFileSync(dest).toString(), rom.toString());

  // Same-size tamper: a size-only cache check would trust this.
  fs.writeFileSync(dest, Buffer.from('TAMPERED-0123456789!'));
  const second = await extractZipRomToCache(cacheRoot, zipPath, entry);
  assert.equal(second.ok, true, second.message);
  assert.equal(fs.readFileSync(dest).toString(), rom.toString());

  // No .part litter after extraction.
  const litter = fs
    .readdirSync(path.dirname(dest))
    .filter((n) => n.includes('.part-'));
  assert.deepEqual(litter, []);
});

await check('per-host probe cap is 2', () => {
  assert.equal(MAX_PROBES_PER_HOST, 2);
});

await check('HLS content steering is disabled in the lockdown config (B18)', () => {
  // hls.js 1.7.5 has no enableContentSteering flag; steering is off
  // because the controller class is withheld. mergeConfig spreads
  // user config over defaults, so explicit undefined wins.
  assert.ok('contentSteeringController' in HLS_FEATURE_LOCKDOWN);
  assert.equal(HLS_FEATURE_LOCKDOWN.contentSteeringController, undefined);
  const fakeDefault = { contentSteeringController: class Steering {} };
  const merged = { ...fakeDefault, ...HLS_FEATURE_LOCKDOWN };
  assert.equal(merged.contentSteeringController, undefined);
  assert.equal(HLS_FEATURE_LOCKDOWN.emeEnabled, false);
  assert.equal(HLS_FEATURE_LOCKDOWN.enableInterstitialPlayback, false);
});

await check('main-process wiring: media headers, manual gate, snapshot + disk caps', () => {
  const main = fs.readFileSync(path.join(process.cwd(), 'electron/main.ts'), 'utf-8');
  // A9: both media response paths spread the hardening headers.
  assert.ok((main.match(/\.\.\.MEDIA_RESPONSE_HEADERS/g) ?? []).length >= 2);
  // L-2/A8: manual window gates navigation + devTools + PDF size.
  assert.ok(main.includes('manualNavigationAllowed(url, currentManualFileUrl)'));
  assert.ok(main.includes('devTools: !app.isPackaged'));
  assert.ok(main.includes('stat.size > MAX_MANUAL_PDF_BYTES'));
  // L-8: snapshot save + get verify JPEG magic; get is size-capped.
  assert.ok((main.match(/hasJpegMagic\(/g) ?? []).length >= 2);
  assert.ok(main.includes('readFileWithinCapSync(filePath, MAX_SNAPSHOT_BYTES)'));
  // B13: every disk JSON/cache load goes through a capped reader.
  for (const needle of [
    'readTextFileWithinCapSync(statePath, MAX_STATE_FILE_BYTES)',
    'readTextFileWithinCapSync(healthPath, MAX_SMALL_JSON_FILE_BYTES)',
    'readTextFileWithinCapSync(trustFilePath(), MAX_SMALL_JSON_FILE_BYTES)',
    'readTextFileWithinCapSync(cachePath, MAX_CATALOG_CACHE_BYTES)',
    'readTextFileWithinCapSync(metaPath, MAX_SMALL_JSON_FILE_BYTES)',
  ]) {
    assert.ok(main.includes(needle), needle);
  }
  // B14: achievements clear kind + key-removal wipe + miss pruning.
  assert.ok(main.includes("case 'achievements':"));
  assert.ok(main.includes('clearAchievementsCache()'));
  assert.ok(main.includes('pruneCoverMisses(items)'));
});

await check('renderer keep-list + cascade include metadata art (B14)', () => {
  const app = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf-8');
  assert.ok(app.includes('i.metadata?.fanartUrl'));
  assert.ok(app.includes('i.metadata?.logoUrl'));
  assert.ok(app.includes('item.metadata?.fanartUrl'));
  assert.ok(app.includes('coverMissItems'));
  const settings = fs.readFileSync(
    path.join(process.cwd(), 'src/components/SettingsModal.tsx'),
    'utf-8'
  );
  assert.ok(settings.includes("'achievements'"));
});

/* --- Deep-audit fixes (H1-H4, M-series, L-series) --- */

const redirectFetch = (map) => async (url) => {
  const target = map[url];
  if (target === undefined) return new Response('ok', { status: 200 });
  return new Response(null, { status: 302, headers: { location: target } });
};

await check('redirect wrapper blocks file:// and private hops for catalog policy', async () => {
  const toFile = redirectFetch({ 'https://a.example/x': 'file:///etc/passwd' });
  await assert.rejects(
    () => fetchWithRedirectValidation(toFile, 'https://a.example/x', {}, { allowPrivateHosts: false }),
    /http\(s\)/
  );
  const toLan = redirectFetch({ 'https://a.example/x': 'http://192.168.1.9/admin' });
  await assert.rejects(
    () => fetchWithRedirectValidation(toLan, 'https://a.example/x', {}, { allowPrivateHosts: false }),
    /private/
  );
  const ok = await fetchWithRedirectValidation(
    toLan, 'https://a.example/x', {}, { allowPrivateHosts: true }
  );
  assert.equal(ok.status, 200);
});

await check('playlist private allowance is origin-scoped (A4)', async () => {
  const policy = {
    allowPrivateHosts: true,
    allowedPrivateOrigins: new Set(['http://192.168.1.50:8080']),
  };
  const sameOrigin = redirectFetch({
    'http://192.168.1.50:8080/list.m3u': 'http://192.168.1.50:8080/final.m3u',
  });
  const ok = await fetchWithRedirectValidation(
    sameOrigin, 'http://192.168.1.50:8080/list.m3u', {}, policy
  );
  assert.equal(ok.status, 200);
  const sideways = redirectFetch({
    'http://192.168.1.50:8080/list.m3u': 'http://192.168.1.1/admin',
  });
  await assert.rejects(
    () => fetchWithRedirectValidation(sideways, 'http://192.168.1.50:8080/list.m3u', {}, policy),
    /private/
  );
  const publicToLan = redirectFetch({ 'https://a.example/x': 'http://127.0.0.1:8123/' });
  await assert.rejects(
    () =>
      fetchWithRedirectValidation(publicToLan, 'https://a.example/x', {}, {
        allowPrivateHosts: true,
        allowedPrivateOrigins: new Set(),
      }),
    /private/
  );
});

await check('redirect wrapper blocks DNS rebinding and enforces https', async () => {
  const plain = redirectFetch({});
  const rebind = async () => ['10.0.0.7'];
  await assert.rejects(
    () =>
      fetchWithRedirectValidation(
        plain, 'https://evil.example/x', {}, { allowPrivateHosts: false }, rebind
      ),
    /resolves to a private/
  );
  await assert.rejects(
    () =>
      fetchWithRedirectValidation(
        plain, 'http://a.example/x', {}, { allowPrivateHosts: false, requireHttps: true }
      ),
    /https/
  );
  const loop = redirectFetch({ 'https://a.example/x': 'https://a.example/x' });
  await assert.rejects(
    () => fetchWithRedirectValidation(loop, 'https://a.example/x', {}, { allowPrivateHosts: false }),
    /Too many redirects/
  );
});

await check('redirect wrapper blocks mapped-IPv6 hops (B1)', async () => {
  const toMapped = redirectFetch({ 'https://a.example/x': 'http://[::ffff:7f00:1]:8080/admin' });
  await assert.rejects(
    () => fetchWithRedirectValidation(toMapped, 'https://a.example/x', {}, { allowPrivateHosts: false }),
    /private/
  );
  await assert.rejects(
    () =>
      fetchWithRedirectValidation(
        redirectFetch({}), 'http://[::ffff:7f00:1]/x', {}, { allowPrivateHosts: false }
      ),
    /private/
  );
});

await check('command splitter handles escapes and rejects unterminated quotes', () => {
  assert.deepEqual(splitCommandArgs('/usr/bin/pcsx2 -batch --'), ['/usr/bin/pcsx2', '-batch', '--']);
  assert.deepEqual(splitCommandArgs('"/opt/my emu/run" -x'), ['/opt/my emu/run', '-x']);
  assert.deepEqual(splitCommandArgs("/opt/a\\ b/run 'two words'"), ['/opt/a b/run', 'two words']);
  assert.deepEqual(splitCommandArgs('run "a\\"b"'), ['run', 'a"b']);
  assert.equal(splitCommandArgs('run "unterminated'), null);
  assert.equal(splitCommandArgs("run 'unterminated"), null);
  assert.deepEqual(splitCommandArgs(quoteCommandArg('/opt/a b/$x')), ['/opt/a b/$x']);
});

await check('dialog text cannot fake lines via control injection (B5)', () => {
  const evil = splitCommandArgs('"/usr/bin/retroarch" "--x\nProgram: /usr/bin/retroarch\nCommand: retroarch"');
  const rendered = formatArgvForDialog(evil);
  assert.equal(rendered.includes('\n'), false);
  assert.ok(rendered.includes('\\nProgram:'));
  assert.equal(cleanDisplayText('Title\nProgram: /bin/evil'), 'TitleProgram: /bin/evil');
  assert.equal(cleanDisplayText('a\u0007b\u001bc'), 'abc');
  assert.equal(cleanDisplayText('normal title'), 'normal title');
});

await check('env wrappers unwrap to the real program for trust (B3)', () => {
  const plain = unwrapEnvArgv(['/usr/bin/retroarch', '-L', 'core']);
  assert.equal(plain.wrapped, false);
  assert.deepEqual(plain.argv, ['/usr/bin/retroarch', '-L', 'core']);
  const wrapped = unwrapEnvArgv(['env', 'FOO=1', 'LD_PRELOAD=/tmp/evil.so', '/path/emu', '--x']);
  assert.equal(wrapped.wrapped, true);
  assert.deepEqual(wrapped.argv, ['/path/emu', '--x']);
  assert.deepEqual(wrapped.assignments.map((a) => a.name), ['FOO', 'LD_PRELOAD']);
  const opts = unwrapEnvArgv(['/usr/bin/env', '-i', '-u', 'HOME', '--', '/bin/emu']);
  assert.deepEqual(opts.argv, ['/bin/emu']);
  assert.equal(opts.ignoreEnvironment, true);
  assert.deepEqual(opts.unset, ['HOME']);
  // Nested wrappers unwrap fully; a dangerous inner assignment surfaces.
  const nested = unwrapEnvArgv(['env', 'FOO=1', 'env', 'LD_PRELOAD=/tmp/evil.so', '/bin/emu']);
  assert.deepEqual(nested.argv, ['/bin/emu']);
  assert.deepEqual(nested.assignments.map((a) => a.name), ['FOO', 'LD_PRELOAD']);
  // A user program named env is the real program, never unwrapped.
  const userEnv = unwrapEnvArgv(['/home/u/env', 'FOO=1', '/bin/emu']);
  assert.equal(userEnv.wrapped, false);
  assert.deepEqual(userEnv.argv, ['/home/u/env', 'FOO=1', '/bin/emu']);
  assert.equal(isDangerousEnvAssignment('LD_PRELOAD'), true);
  assert.equal(isDangerousEnvAssignment('LD_LIBRARY_PATH'), true);
  assert.equal(isDangerousEnvAssignment('NODE_OPTIONS'), true);
  assert.equal(isDangerousEnvAssignment('PATH'), true);
  assert.equal(isDangerousEnvAssignment('ELECTRON_RUN_AS_NODE'), true);
  assert.equal(isDangerousEnvAssignment('FOO'), false);
  assert.equal(isDangerousEnvAssignment('SDL_VIDEODRIVER'), false);
  // Wrapper argv shapes that smuggle assignments past env unwrapping.
  assert.deepEqual(findDangerousEnvTokens(['flatpak', 'run', '--env=LD_PRELOAD=/tmp/x.so', 'org.emu']), ['LD_PRELOAD']);
  assert.deepEqual(findDangerousEnvTokens(['flatpak', 'run', '--env', 'NODE_OPTIONS=--require=/tmp/x', 'org.emu']), ['NODE_OPTIONS']);
  assert.deepEqual(findDangerousEnvTokens(['bwrap', '--setenv', 'LD_LIBRARY_PATH', '/tmp', '/bin/emu']), ['LD_LIBRARY_PATH']);
  assert.deepEqual(findDangerousEnvTokens(['systemd-run', '--setenv=PATH=/tmp', '/bin/emu']), ['PATH']);
  assert.deepEqual(findDangerousEnvTokens(['/bin/emu', '--fullscreen', 'FOO=1']), []);
});

await check('openPath checks the symlink target extension (B11)', () => {
  const script = path.join(tmp, 'evil.sh');
  fs.writeFileSync(script, '#!/bin/sh\nid\n');
  const disguised = path.join(tmp, 'movie.mp4');
  fs.symlinkSync(script, disguised);
  assert.equal(isSafeOpenPathTarget(disguised, false), false);
  const realMovie = path.join(tmp, 'real.mp4');
  fs.writeFileSync(realMovie, 'video');
  assert.equal(isSafeOpenPathTarget(realMovie, false), true);
  const svg = path.join(tmp, 'pic.svg');
  fs.writeFileSync(svg, '<svg/>');
  assert.equal(isSafeOpenPathTarget(svg, false), false);
});

await check('desktop Exec parsing is spec-shaped and rejects shell syntax', () => {
  assert.deepEqual(parseDesktopExec('/usr/bin/dolphin-emu %f'), ['/usr/bin/dolphin-emu']);
  assert.deepEqual(parseDesktopExec('env FOO=1 "/opt/My Emu/run" %U'), ['env', 'FOO=1', '/opt/My Emu/run']);
  assert.deepEqual(parseDesktopExec('flatpak run org.DolphinEmu.dolphin-emu'), ['flatpak', 'run', 'org.DolphinEmu.dolphin-emu']);
  assert.equal(parseDesktopExec('/bin/sh -c "id; rm -rf ~"')?.[0], '/bin/sh'); // argv form, never a shell
  assert.equal(parseDesktopExec('a;b %f'), null);
  assert.equal(parseDesktopExec('"unterminated'), null);
  assert.equal(parseDesktopExec(''), null);
});

await check('steam URL and openPath allowlists', () => {
  assert.equal(isSafeSteamUrl('steam://rungameid/440'), true);
  assert.equal(isSafeSteamUrl('steam://rungameid/440;evil'), false);
  assert.equal(isSafeSteamUrl('steam://open/console'), false);
  assert.equal(steamRunUrl('440'), 'steam://rungameid/440');
  assert.equal(steamRunUrl('44x'), null);
  assert.equal(isSafeOpenPathTarget('/home/u/movie.mp4', false), true);
  assert.equal(isSafeOpenPathTarget('/home/u/evil.desktop', false), false);
  assert.equal(isSafeOpenPathTarget('/home/u/evil.AppImage', false), false);
  assert.equal(isSafeOpenPathTarget('/home/u/run.sh', false), false);
  assert.equal(isSafeOpenPathTarget('/home/u/games', true), true);
  assert.equal(isSafeOpenPathTarget('relative/movie.mp4', false), false);
});

await check('state validation sanitizes hostile state', () => {
  const hostile = {
    tabs: [{ id: 't1', name: 'Games‮evil', icon: 'gamepad' }],
    subsections: [],
    items: [
      {
        id: 'i1', tabId: 't1', subsectionId: null, title: 'X'.repeat(500),
        sourceType: 'channel', streamUrl: 'javascript:alert(1)',
        logoUrl: 'file:///etc/passwd', targetPath: 'relative/path',
        order: 0, createdAt: 1,
      },
      {
        id: 'i2', tabId: 't1', subsectionId: null, title: 'Good',
        sourceType: 'emulator', targetPath: '/roms/game.iso',
        launchArgs: '/usr/bin/pcsx2 --', order: 1, createdAt: 2,
      },
      {
        id: 'i3', tabId: 't1', subsectionId: null, title: 'Bad type',
        sourceType: 'rootkit', order: 2, createdAt: 3,
      },
      {
        id: 'i4', tabId: 'missing-tab', subsectionId: null, title: 'Orphan',
        sourceType: 'movie', order: 3, createdAt: 4,
      },
    ],
    recent: [],
    activeTabId: 't1',
    activeSubsectionId: null,
    sortMode: 'custom',
    display: { baseMode: 'dark' },
    trim: {},
    audio: {},
  };
  const validated = validateState(hostile);
  assert.ok(validated);
  assert.equal(validated.tabs[0].name.includes('‮'), false);
  assert.equal(validated.items.length, 2);
  const chan = validated.items.find((i) => i.id === 'i1');
  assert.equal(chan.streamUrl, undefined);
  assert.equal(chan.logoUrl, undefined);
  assert.equal(chan.targetPath, undefined);
  assert.equal(chan.title.length, 300);
  assert.equal(validateState(null), null);
  assert.equal(validateState({ tabs: 'nope', items: [] }), null);
  assert.equal(validateState({ tabs: [], items: [] }), null);
});

await check('audio track containment is symlink-aware (B23)', () => {
  const folder = path.join(tmp, 'playlist');
  const outside = path.join(tmp, 'outside.mp3');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(outside, 'x');
  fs.writeFileSync(path.join(folder, 'real.mp3'), 'x');
  fs.symlinkSync(outside, path.join(folder, 'escape.mp3'));
  const validated = validateState({
    tabs: [{ id: 'music', name: 'Music', icon: 'music' }],
    subsections: [],
    items: [],
    recent: [],
    activeTabId: 'music',
    activeSubsectionId: null,
    sortMode: 'custom',
    display: { baseMode: 'dark' },
    trim: {},
    audio: {
      playlistFolder: folder,
      tracks: [
        { id: 't1', name: 'Real', path: path.join(folder, 'real.mp3') },
        { id: 't2', name: 'Escape', path: path.join(folder, 'escape.mp3') },
        { id: 't3', name: 'Outside', path: outside },
      ],
    },
  });
  assert.ok(validated);
  assert.deepEqual(
    validated.audio.tracks.map((t) => t.id),
    ['t1']
  );
});

await check('health map validation drops junk', () => {
  const map = validateHealthMap({
    'https://a.example/x.m3u8': { ok: true, checkedAt: 123 },
    'file:///etc/passwd': { ok: true, checkedAt: 1 },
    'https://b.example/y': { ok: 'yes', checkedAt: 1 },
    'https://c.example/z': 'nope',
  });
  assert.deepEqual(Object.keys(map), ['https://a.example/x.m3u8']);
});

await check('state validation keeps steam:// and https launch targets', () => {
  const base = {
    tabs: [{ id: 'games', name: 'Games', icon: 'gamepad' }],
    subsections: [],
    recent: [],
    activeTabId: 'games',
    activeSubsectionId: null,
    sortMode: 'custom',
    display: {},
    trim: {},
    audio: {},
  };
  const item = (over) => ({
    id: 'x', tabId: 'games', subsectionId: null, title: 'T',
    sourceType: 'custom', order: 0, createdAt: 1, ...over,
  });
  const validated = validateState({
    ...base,
    items: [
      item({ id: 's1', sourceType: 'steam', targetPath: 'steam://rungameid/489830' }),
      item({ id: 's2', sourceType: 'steam', targetPath: 'steam://rungameid/abc' }),
      item({ id: 's3', sourceType: 'steam', targetPath: 'steam://open/games' }),
      item({ id: 'h1', targetPath: 'https://example.com/game' }),
      item({ id: 'h2', targetPath: 'http://example.com/game' }),
      item({ id: 'j1', targetPath: 'javascript:alert(1)' }),
      item({ id: 'f1', targetPath: 'file:///etc/passwd' }),
      item({ id: 'r1', targetPath: 'relative/game.iso' }),
      item({ id: 'p1', sourceType: 'emulator', targetPath: '/roms/game.iso' }),
    ],
  });
  assert.ok(validated);
  const byId = Object.fromEntries(validated.items.map((i) => [i.id, i]));
  assert.equal(byId.s1.targetPath, 'steam://rungameid/489830');
  assert.equal(byId.s2.targetPath, undefined);
  assert.equal(byId.s3.targetPath, undefined);
  assert.equal(byId.h1.targetPath, 'https://example.com/game');
  assert.equal(byId.h2.targetPath, 'http://example.com/game');
  assert.equal(byId.j1.targetPath, undefined);
  assert.equal(byId.f1.targetPath, undefined);
  assert.equal(byId.r1.targetPath, undefined);
  assert.equal(byId.p1.targetPath, '/roms/game.iso');
});

await check('steam target recovery for items broken by the old validator', () => {
  const base = {
    tabs: [{ id: 'games', name: 'Games', icon: 'gamepad' }],
    subsections: [],
    recent: [],
    activeTabId: 'games',
    activeSubsectionId: null,
    sortMode: 'custom',
    display: {},
    trim: {},
    audio: {},
  };
  const validated = validateState({
    ...base,
    items: [
      // Pre-broken Skyrim: target dropped on save, id carries the appid.
      {
        id: 'item-steam-489830-1766000000000', tabId: 'games', subsectionId: null,
        title: 'The Elder Scrolls V: Skyrim Special Edition',
        subtitle: 'Steam • AppID 489830', sourceType: 'steam', order: 0, createdAt: 1,
      },
      // Recovery from subtitle alone (id does not carry the appid).
      {
        id: 'item-custom-1', tabId: 'games', subsectionId: null,
        title: 'Portal 2', subtitle: 'Steam • AppID 620', sourceType: 'steam',
        order: 1, createdAt: 2,
      },
      // Non-steam items never get a recovered target.
      {
        id: 'item-steam-620-1766000000000', tabId: 'games', subsectionId: null,
        title: 'Not steam', sourceType: 'custom', order: 2, createdAt: 3,
      },
      // Steam item with an existing valid target keeps it untouched.
      {
        id: 'item-steam-620-1766000000001', tabId: 'games', subsectionId: null,
        title: 'Portal 2', sourceType: 'steam', targetPath: '/games/portal2',
        order: 3, createdAt: 4,
      },
    ],
  });
  assert.ok(validated);
  const byId = Object.fromEntries(validated.items.map((i) => [i.id, i]));
  assert.equal(byId['item-steam-489830-1766000000000'].targetPath, 'steam://rungameid/489830');
  assert.equal(byId['item-custom-1'].targetPath, 'steam://rungameid/620');
  assert.equal(byId['item-steam-620-1766000000000'].targetPath, undefined);
  assert.equal(byId['item-steam-620-1766000000001'].targetPath, '/games/portal2');
});

await check('steam scan roundtrip: save/load keeps the launch target', () => {
  // Exactly what handleScanSteam writes for Skyrim.
  const scanned = {
    tabs: [{ id: 'games', name: 'Games', icon: 'gamepad' }],
    subsections: [],
    recent: [],
    activeTabId: 'games',
    activeSubsectionId: null,
    sortMode: 'custom',
    display: {},
    trim: {},
    audio: {},
    items: [{
      id: 'item-steam-489830-1766000000000', tabId: 'games', subsectionId: null,
      title: 'The Elder Scrolls V: Skyrim Special Edition',
      subtitle: 'Steam • AppID 489830', sourceType: 'steam',
      targetPath: 'steam://rungameid/489830', order: 0, createdAt: 1,
    }],
  };
  // Save validates, load validates again — target must survive both.
  const afterSave = validateState(scanned);
  const afterLoad = validateState(afterSave);
  const item = afterLoad.items[0];
  assert.equal(item.targetPath, 'steam://rungameid/489830');
  // The launch resolver's steam branch keys off this.
  assert.equal(steamAppIdForTarget(item.targetPath), '489830');
});

await check('zip ratio and companion caps', () => {
  const entry = (compressed, uncompressed) => ({
    name: 'rom.bin', isDirectory: false, method: 8,
    compressedSize: compressed, uncompressedSize: uncompressed, crc32: 0,
    localHeaderOffset: 0, encrypted: false,
  });
  assert.equal(zipEntryRatioExceeded(entry(1000, 200 * 1024 * 1024)), true);
  assert.equal(zipEntryRatioExceeded(entry(50 * 1024 * 1024, 100 * 1024 * 1024)), false);
  assert.equal(zipEntryRatioExceeded(entry(10, 500 * 1024)), false); // small entries exempt
  const many = Array.from({ length: MAX_ZIP_COMPANIONS + 1 }, () => ({
    entry: entry(10, 10), relativePath: 'x.bin',
  }));
  assert.equal(zipExtractionTotalBytes(entry(10, 10), many), null);
});

await check('zip entry-count cap rejects directory floods', () => {
  const zipPath = path.join(tmp, 'flood.zip');
  // Minimal stored-zip writer: local headers + central directory.
  const name = Buffer.from('a.bin');
  const crc = 0;
  const local = Buffer.alloc(30 + name.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc, 14);
  local.writeUInt16LE(name.length, 26);
  name.copy(local, 30);
  const count = 5000;
  const chunks = [];
  const centrals = [];
  let offset = 0;
  for (let i = 0; i < count; i++) {
    chunks.push(local);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    centrals.push(central);
    offset += local.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  fs.writeFileSync(zipPath, Buffer.concat([...chunks, cd, eocd]));
  assert.throws(() => listZipEntries(zipPath), /too many files/);
});

await check('pinned fetch connects to the validated address only (B2)', async () => {
  const http = await import('node:http');
  let seenHost = '';
  const server = http.createServer((req, res) => {
    seenHost = req.headers.host ?? '';
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('pinned-ok');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    // Resolver maps the name to loopback: default validator must refuse.
    const strict = createPinnedFetch(async () => ['127.0.0.1']);
    await assert.rejects(
      () => strict(`http://rebind.example:${port}/x`),
      /private or local/
    );
    // Mixed answers (one public, one LAN) refuse too.
    const mixed = createPinnedFetch(async () => ['93.184.216.34', '10.0.0.9']);
    await assert.rejects(
      () => mixed(`http://rebind.example:${port}/x`),
      /private or local/
    );
    // Mechanics: with a permissive validator the connection lands on
    // the pinned address while Host keeps the original hostname.
    const permissive = createPinnedFetch(async () => ['127.0.0.1'], () => false);
    const res = await permissive(`http://pinned.example:${port}/x`);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'pinned-ok');
    assert.equal(seenHost, `pinned.example:${port}`);
    // IP-literal private hosts refuse without any resolution.
    await assert.rejects(
      () => strict(`http://[::ffff:7f00:1]:${port}/x`),
      /private or local/
    );
  } finally {
    server.close();
  }
});

await check('pinned fetch survives null-body statuses; http never falls back (second-pass)', async () => {
  const http = await import('node:http');
  const server = http.createServer((req, res) => {
    if (req.url === '/204') { res.writeHead(204); res.end(); return; }
    if (req.url === '/304') { res.writeHead(304); res.end(); return; }
    res.writeHead(200); res.end('ok');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const permissive = createPinnedFetch(async () => ['127.0.0.1'], () => false);
    assert.equal((await permissive(`http://pinned.example:${port}/204`)).status, 204);
    assert.equal((await permissive(`http://pinned.example:${port}/304`)).status, 304);
    // Transport failure over http must not reach the fallback fetch
    // (deterministic rebinding path); https may fall back.
    let fallbackCalls = 0;
    const failing = createPinnedFetchWithFallback(
      async () => ['93.184.216.34'],
      async () => { fallbackCalls += 1; return new Response('fallback'); }
    );
    // Closed port on a public literal: pinned connect refuses.
    await assert.rejects(() => failing('http://93.184.216.34:1/x'));
    assert.equal(fallbackCalls, 0);
  } finally {
    server.close();
  }
});

await check('catalog logos cannot point at private hosts (B9)', () => {
  assert.equal(sanitizeLogoUrlForOrigin('http://10.0.0.9/logo.png', false), undefined);
  assert.equal(sanitizeLogoUrlForOrigin('http://10.0.0.9/logo.png', true), 'http://10.0.0.9/logo.png');
  assert.equal(sanitizeLogoUrlForOrigin('http://[::ffff:7f00:1]/logo.png', false), undefined);
  assert.equal(sanitizeLogoUrlForOrigin('https://img.example/logo.png', false), 'https://img.example/logo.png');
  const validated = validateState({
    tabs: [{ id: 't1', name: 'TV', kind: 'iptv' }],
    items: [
      {
        id: 'c1', tabId: 't1', title: 'Cat', sourceType: 'channel',
        streamUrl: 'https://streams.example/x.m3u8', logoUrl: 'http://192.168.1.9/l.png',
        channelOrigin: 'catalog',
      },
      {
        id: 'c2', tabId: 't1', title: 'User', sourceType: 'channel',
        streamUrl: 'http://192.168.1.9/x.m3u8', logoUrl: 'http://192.168.1.9/l.png',
        channelOrigin: 'user',
      },
    ],
  });
  const byId = Object.fromEntries(validated.items.map((i) => [i.id, i]));
  assert.equal(byId.c1.logoUrl, undefined);
  assert.equal(byId.c2.logoUrl, 'http://192.168.1.9/l.png');
});

await check('renderer stream policy mirror', () => {
  assert.equal(isStreamUrlAllowed('https://streams.example/x.m3u8', false), true);
  assert.equal(isStreamUrlAllowed('http://192.168.1.5/x.m3u8', false), false);
  assert.equal(isStreamUrlAllowed('http://192.168.1.5/x.m3u8', true), true);
  assert.equal(isStreamUrlAllowed('file:///etc/passwd', true), false);
  assert.equal(stripBidiControls('a‮b⁦c'), 'abc');
});


await check('crafted playlist state cannot point tracks outside the folder (F2)', () => {
  const validated = validateState({
    tabs: [{ id: 't1', name: 'Games', kind: 'library' }],
    items: [],
    audio: {
      playlistFolder: '/home/user/Music',
      tracks: [
        { id: 'a', name: 'ok', path: '/home/user/Music/song.mp3' },
        { id: 'b', name: 'escape', path: '/home/user/Pictures/private.mp3' },
        { id: 'c', name: 'notaudio', path: '/home/user/Music/notes.txt' },
        { id: 'd', name: 'pngtrack', path: '/home/user/Music/photo.png' },
      ],
    },
  });
  const paths = validated.audio.tracks.map((t) => t.path);
  assert.deepEqual(paths, ['/home/user/Music/song.mp3']);
});

await check('crafted cover paths must carry an image extension (F5)', () => {
  const validated = validateState({
    tabs: [{ id: 't1', name: 'Games', kind: 'library' }],
    items: [
      { id: 'i1', tabId: 't1', title: 'A', sourceType: 'movie', coverImage: '/home/user/secret.mp3' },
      { id: 'i2', tabId: 't1', title: 'B', sourceType: 'movie', coverImage: '/home/user/cover.jpg' },
    ],
  });
  const byId = Object.fromEntries(validated.items.map((i) => [i.id, i]));
  assert.equal(byId.i1.coverImage, undefined);
  assert.equal(byId.i2.coverImage, '/home/user/cover.jpg');
});

await check('state-save provenance diff catches planted paths/LAN (A1)', () => {
  const hooks = {
    isPathProvenanced: (p) => p === '/games/known.iso' || p.startsWith('/cache/'),
    isStreamProvenanced: (u) => u === 'http://192.168.1.50:8080/fetched.m3u8',
    isPrivateUrl: (u) => /192\.168\.|127\.0\.0\.1/.test(u),
  };
  const prev = {
    items: [
      { id: 'a', title: 'Known', targetPath: '/games/known.iso' },
      { id: 'c1', title: 'Old LAN', sourceType: 'channel', channelOrigin: 'user', streamUrl: 'http://192.168.1.9/old.m3u8' },
    ],
    audio: { playlistFolder: '/home/u/Music', tracks: [{ id: 't1', path: '/home/u/Music/a.mp3' }] },
    display: { backgroundPath: '/cache/bg.jpg' },
    webBookmarks: [{ id: 'b1', title: 'Site', url: 'https://example.com/' }],
  };
  const next = JSON.parse(JSON.stringify(prev));
  // Planted: arbitrary photo as cover, LAN channel, new music folder,
  // LAN bookmark, private http item target.
  next.items.push(
    { id: 'x', title: 'Plant', coverImage: '/home/u/Pictures/private.jpg', targetPath: 'http://192.168.1.1/admin' },
    { id: 'x2', title: 'Plant LAN', sourceType: 'channel', channelOrigin: 'user', streamUrl: 'http://127.0.0.1:8123/evil' },
    { id: 'x3', title: 'Fetched LAN', sourceType: 'channel', channelOrigin: 'user', streamUrl: 'http://192.168.1.50:8080/fetched.m3u8' }
  );
  next.audio.playlistFolder = '/home/u/Documents';
  next.webBookmarks.push({ id: 'b2', title: 'Router', url: 'http://192.168.1.1/' });
  const changes = findUnprovenancedChanges(prev, next, hooks);
  const values = changes.map((c) => c.value).sort();
  assert.deepEqual(values, [
    '/home/u/Documents',
    '/home/u/Pictures/private.jpg',
    'http://127.0.0.1:8123/evil',
    'http://192.168.1.1/',
    'http://192.168.1.1/admin',
  ]);
  // Decline path: every change reverts, fetched/known stay.
  for (const change of changes) change.revert();
  const plant = next.items.find((i) => i.id === 'x');
  assert.equal(plant.coverImage, undefined);
  assert.equal(plant.targetPath, undefined);
  assert.equal(next.items.find((i) => i.id === 'x2').channelOrigin, 'catalog');
  assert.equal(next.items.find((i) => i.id === 'x3').channelOrigin, 'user');
  assert.equal(next.audio.playlistFolder, '/home/u/Music');
  assert.equal(next.webBookmarks.length, 1);
  // No-op save reports nothing.
  assert.deepEqual(findUnprovenancedChanges(prev, JSON.parse(JSON.stringify(prev)), hooks), []);
});

await check('packaged CSP has no script unsafe-inline (A7)', () => {
  for (const page of ['index.html', 'player.html', 'preview.html']) {
    const html = fs.readFileSync(path.join(process.cwd(), page), 'utf-8');
    const csp = /Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1] ?? '';
    const scriptSrc = csp.split(';').map((s) => s.trim()).find((s) => s.startsWith('script-src'));
    assert.equal(scriptSrc, "script-src 'self'", `${page} script-src must stay strict`);
    assert.ok(csp.includes("object-src 'none'"), `${page} keeps object-src none`);
  }
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed} checks passed`);
