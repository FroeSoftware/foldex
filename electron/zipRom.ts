import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/**
 * Minimal ZIP reader for zipped ROMs: central-directory listing, prefix
 * reads (for disc-header sniffing), and safe streaming extraction into
 * Nassau's own cache. Supports stored and deflated entries, including
 * ZIP64 sizes/offsets. No third-party dependency.
 */

export interface ZipEntryInfo {
  /** Entry name as stored in the archive, normalized to forward slashes. */
  name: string;
  isDirectory: boolean;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  crc32: number;
  localHeaderOffset: number;
  encrypted: boolean;
}

interface ZipExtractResult {
  ok: boolean;
  extractedPath?: string;
  message?: string;
}

/** Hard cap on a single extracted ROM (2 GiB). */
export const MAX_EXTRACTED_BYTES = 2 * 1024 * 1024 * 1024;

/** Hard cap on total bytes extracted from one zip (ROM + companions). */
export const MAX_TOTAL_EXTRACTED_BYTES = 4 * 1024 * 1024 * 1024;

/** Cap on central-directory entries; a ROM zip never has this many. */
const MAX_ZIP_ENTRIES = 4096;

/** Cap on the central directory itself (64 MiB of directory metadata). */
const MAX_ZIP_DIRECTORY_BYTES = 64 * 1024 * 1024;

/**
 * Compression-ratio ceiling for entries larger than 1 MiB uncompressed.
 * Real ROMs compress well under this; zip bombs do not. The byte caps
 * above still apply on top.
 */
const MAX_COMPRESSION_RATIO = 100;

/** Cap on companion files (.bin tracks etc.) extracted with one ROM. */
export const MAX_ZIP_COMPANIONS = 64;

/** True when an entry's declared compression ratio is bomb-like. */
export function zipEntryRatioExceeded(entry: ZipEntryInfo): boolean {
  if (entry.uncompressedSize <= 1024 * 1024) return false;
  if (entry.compressedSize <= 0) return entry.uncompressedSize > 0;
  return entry.uncompressedSize / entry.compressedSize > MAX_COMPRESSION_RATIO;
}

/**
 * Total extraction budget check for one zip: the ROM entry plus its
 * companions must fit the per-zip total cap (each entry is also capped
 * individually). Returns the combined uncompressed size when it fits.
 */
export function zipExtractionTotalBytes(
  entry: ZipEntryInfo,
  companions: ZipCompanion[] = []
): number | null {
  if (companions.length > MAX_ZIP_COMPANIONS) return null;
  if (zipEntryRatioExceeded(entry)) return null;
  let total = entry.uncompressedSize;
  if (total > MAX_EXTRACTED_BYTES) return null;
  for (const companion of companions) {
    if (companion.entry.uncompressedSize > MAX_EXTRACTED_BYTES) return null;
    if (zipEntryRatioExceeded(companion.entry)) return null;
    total += companion.entry.uncompressedSize;
    if (total > MAX_TOTAL_EXTRACTED_BYTES) return null;
  }
  return total;
}

const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

export class ZipError extends Error {}

/* --- CRC32 (for verifying extracted data against the archive) --- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32Update(crc: number, chunk: Buffer): number {
  let c = crc;
  for (let i = 0; i < chunk.length; i++) {
    c = CRC_TABLE[(c ^ chunk[i]) & 0xff] ^ (c >>> 8);
  }
  return c >>> 0;
}

/* Native zlib.crc32 (Node 20.15+) when available: the byte-loop
   table version is the fallback. Cache-hit verification CRCs whole
   ROMs, so the native path keeps launches fast. */
const nativeCrc32 = (
  zlib as unknown as { crc32?: (data: Buffer, value?: number) => number }
).crc32;

/** Advance a final-form CRC32 by one chunk. */
function crc32Chunk(crc: number, chunk: Buffer): number {
  if (nativeCrc32) return nativeCrc32(chunk, crc) >>> 0;
  return (crc32Update(crc ^ 0xffffffff, chunk) ^ 0xffffffff) >>> 0;
}

/** CRC32 of a whole buffer, in the same form the zip directory stores. */
export function crc32OfBuffer(data: Buffer): number {
  return crc32Chunk(0, data);
}

/** Stream a file's CRC32 (for verifying an extracted cache hit). */
async function crc32OfFile(filePath: string): Promise<number | null> {
  let crc = 0;
  try {
    for await (const chunk of fs.createReadStream(filePath)) {
      crc = crc32Chunk(crc, chunk as Buffer);
    }
  } catch {
    return null;
  }
  return crc;
}

/* --- Central directory parsing --- */

function readRange(fd: number, offset: number, length: number): Buffer {
  const buf = Buffer.alloc(length);
  const read = fs.readSync(fd, buf, 0, length, offset);
  if (read !== length) throw new ZipError('Unexpected end of zip file.');
  return buf;
}

function parseZip64Extra(
  extra: Buffer,
  fields: { uncompressedSize: number; compressedSize: number; localHeaderOffset: number }
): void {
  let pos = 0;
  while (pos + 4 <= extra.length) {
    const id = extra.readUInt16LE(pos);
    const size = extra.readUInt16LE(pos + 2);
    const dataStart = pos + 4;
    if (id === 0x0001) {
      let cursor = dataStart;
      const read64 = (): number => {
        const value = Number(extra.readBigUInt64LE(cursor));
        cursor += 8;
        return value;
      };
      if (fields.uncompressedSize === 0xffffffff && cursor + 8 <= dataStart + size) {
        fields.uncompressedSize = read64();
      }
      if (fields.compressedSize === 0xffffffff && cursor + 8 <= dataStart + size) {
        fields.compressedSize = read64();
      }
      if (fields.localHeaderOffset === 0xffffffff && cursor + 8 <= dataStart + size) {
        fields.localHeaderOffset = read64();
      }
      return;
    }
    pos = dataStart + size;
  }
}

/** List a zip's entries from its central directory. Throws ZipError if unreadable. */
export function listZipEntries(zipPath: string): ZipEntryInfo[] {
  let fd: number;
  try {
    fd = fs.openSync(zipPath, 'r');
  } catch {
    throw new ZipError('Could not open the zip file.');
  }
  try {
    const fileSize = fs.fstatSync(fd).size;
    if (fileSize < 22) throw new ZipError('File is too small to be a zip.');

    const tailLength = Math.min(fileSize, 22 + 65535);
    const tail = readRange(fd, fileSize - tailLength, tailLength);
    let eocdPos = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === EOCD_SIGNATURE) {
        eocdPos = i;
        break;
      }
    }
    if (eocdPos < 0) throw new ZipError('No zip directory found in this file.');

    let entryCount = tail.readUInt16LE(eocdPos + 10);
    let cdSize = tail.readUInt32LE(eocdPos + 12);
    let cdOffset = tail.readUInt32LE(eocdPos + 16);

    if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      const locatorPos = eocdPos - 20;
      if (locatorPos < 0 || tail.readUInt32LE(locatorPos) !== ZIP64_LOCATOR_SIGNATURE) {
        throw new ZipError('Malformed ZIP64 archive.');
      }
      const zip64Offset = Number(tail.readBigUInt64LE(locatorPos + 8));
      const record = readRange(fd, zip64Offset, 56);
      if (record.readUInt32LE(0) !== ZIP64_EOCD_SIGNATURE) {
        throw new ZipError('Malformed ZIP64 archive.');
      }
      entryCount = Number(record.readBigUInt64LE(32));
      cdSize = Number(record.readBigUInt64LE(40));
      cdOffset = Number(record.readBigUInt64LE(48));
    }

    if (cdOffset + cdSize > fileSize) throw new ZipError('Zip directory is out of bounds.');
    if (entryCount > MAX_ZIP_ENTRIES) {
      throw new ZipError('This zip has too many files to be a game archive.');
    }
    if (cdSize > MAX_ZIP_DIRECTORY_BYTES) {
      throw new ZipError('This zip directory is implausibly large.');
    }
    const cd = readRange(fd, cdOffset, cdSize);

    const entries: ZipEntryInfo[] = [];
    let pos = 0;
    while (pos + 46 <= cd.length && entries.length < entryCount) {
      if (cd.readUInt32LE(pos) !== CENTRAL_SIGNATURE) break;
      const flags = cd.readUInt16LE(pos + 8);
      const method = cd.readUInt16LE(pos + 10);
      const crc = cd.readUInt32LE(pos + 16);
      const fields = {
        compressedSize: cd.readUInt32LE(pos + 20),
        uncompressedSize: cd.readUInt32LE(pos + 24),
        localHeaderOffset: cd.readUInt32LE(pos + 42),
      };
      const nameLen = cd.readUInt16LE(pos + 28);
      const extraLen = cd.readUInt16LE(pos + 30);
      const commentLen = cd.readUInt16LE(pos + 32);
      const nameStart = pos + 46;
      const rawName = cd.subarray(nameStart, nameStart + nameLen);
      const name = (flags & 0x800 ? rawName.toString('utf-8') : rawName.toString('latin1'))
        .replace(/\\/g, '/');
      const extra = cd.subarray(nameStart + nameLen, nameStart + nameLen + extraLen);
      parseZip64Extra(extra, fields);

      entries.push({
        name,
        isDirectory: name.endsWith('/'),
        method,
        compressedSize: fields.compressedSize,
        uncompressedSize: fields.uncompressedSize,
        crc32: crc,
        localHeaderOffset: fields.localHeaderOffset,
        encrypted: (flags & 0x1) !== 0,
      });
      pos = nameStart + nameLen + extraLen + commentLen;
    }
    return entries;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * A zip entry name is safe to extract when it cannot escape the target
 * directory: no absolute paths, no drive letters, no `..` or `.`
 * segments, no empty segments, and no NUL/control characters or
 * backslashes (audit L-7 — `.` and NUL used to slip through and only
 * fail safe downstream; reject them explicitly).
 */
export function isSafeZipEntryName(name: string): boolean {
  if (!name || name.startsWith('/') || /^[a-zA-Z]:/.test(name)) return false;
  if (/[\0-\x1f\x7f\\]/.test(name)) return false;
  const segments = name.split('/');
  return segments.every((segment) => segment !== '..' && segment !== '.' && segment !== '');
}

function entryDataRange(
  fd: number,
  entry: ZipEntryInfo
): { start: number; end: number } {
  const header = readRange(fd, entry.localHeaderOffset, 30);
  if (header.readUInt32LE(0) !== LOCAL_SIGNATURE) {
    throw new ZipError('Malformed zip entry header.');
  }
  const nameLen = header.readUInt16LE(26);
  const extraLen = header.readUInt16LE(28);
  const start = entry.localHeaderOffset + 30 + nameLen + extraLen;
  return { start, end: start + entry.compressedSize };
}

function entryDataStream(zipPath: string, entry: ZipEntryInfo): fs.ReadStream {
  const fd = fs.openSync(zipPath, 'r');
  let range: { start: number; end: number };
  try {
    range = entryDataRange(fd, entry);
  } finally {
    fs.closeSync(fd);
  }
  return fs.createReadStream(zipPath, {
    start: range.start,
    end: Math.max(range.start, range.end - 1),
  });
}

/**
 * Read up to `maxBytes` of an entry's decompressed data (for disc-header
 * sniffing and small text files like .cue/.m3u). Stops early once the cap
 * is reached, so huge entries cost only the prefix.
 */
export async function readZipEntryPrefix(
  zipPath: string,
  entry: ZipEntryInfo,
  maxBytes: number
): Promise<Buffer> {
  if (entry.method !== 0 && entry.method !== 8) {
    throw new ZipError(`Unsupported zip compression (method ${entry.method}).`);
  }
  // Never inflate past the declared size (+1 to detect lies):
  // a record declaring 1 MiB must not yield an 8 MiB sniff
  // prefix (verification re-attack alias bomb).
  maxBytes = Math.min(maxBytes, entry.uncompressedSize + 1);
  const source = entryDataStream(zipPath, entry);
  const chunks: Buffer[] = [];
  let total = 0;
  const stream = entry.method === 8 ? source.pipe(zlib.createInflateRaw()) : source;
  try {
    for await (const chunk of stream) {
      const buf = chunk as Buffer;
      chunks.push(buf);
      total += buf.length;
      if (total >= maxBytes) break;
    }
  } finally {
    source.destroy();
    if (stream !== source) stream.destroy();
  }
  return Buffer.concat(chunks).subarray(0, maxBytes);
}

/**
 * Read a whole (small) entry, refusing anything over `maxBytes`.
 * The inflated bytes must match the directory's declared size and
 * CRC32 exactly — a truncated or CRC-corrupt entry is rejected here
 * instead of being trusted on magic bytes alone (audit L-7).
 */
export async function readZipEntryData(
  zipPath: string,
  entry: ZipEntryInfo,
  maxBytes: number
): Promise<Buffer> {
  if (entry.uncompressedSize > maxBytes) {
    throw new ZipError('Zip entry is larger than expected.');
  }
  const data = await readZipEntryPrefix(zipPath, entry, maxBytes + 1);
  if (data.length > maxBytes) throw new ZipError('Zip entry is larger than expected.');
  if (data.length !== entry.uncompressedSize || crc32OfBuffer(data) !== entry.crc32) {
    throw new ZipError('Zip entry is corrupt (size or CRC mismatch).');
  }
  return data;
}

/* --- Cache paths + extraction --- */

function sanitizeFileName(name: string): string {
  const base = name.split('/').pop() ?? 'rom';
  const cleaned = base.replace(/[\0-\x1f\x7f]/g, '').trim();
  return cleaned.length > 0 ? cleaned : 'rom';
}

/**
 * Content hash identifying one entry of one zip (stable across
 * re-scans). Memoized per process: predictedExtractedPath is called
 * during scans and must not re-hash a multi-hundred-MB entry each
 * time (L3). The cache key includes the zip's size + mtime so a
 * replaced archive rehashes.
 */
const contentHashCache = new Map<string, string>();

function zipEntryContentHash(zipPath: string, entry: ZipEntryInfo): string {
  let cacheKey = '';
  try {
    const stat = fs.statSync(zipPath);
    cacheKey = `${zipPath}\0${stat.size}\0${stat.mtimeMs}\0${entry.name}\0${entry.crc32}`;
    const cached = contentHashCache.get(cacheKey);
    if (cached) return cached;
  } catch {
    cacheKey = '';
  }
  const hash = crypto.createHash('sha256');
  hash.update(entry.name);
  hash.update('\0');
  const fd = fs.openSync(zipPath, 'r');
  try {
    const { start, end } = entryDataRange(fd, entry);
    const chunk = Buffer.alloc(1024 * 1024);
    let cursor = start;
    while (cursor < end) {
      const toRead = Math.min(chunk.length, end - cursor);
      const read = fs.readSync(fd, chunk, 0, toRead, cursor);
      if (read <= 0) break;
      hash.update(chunk.subarray(0, read));
      cursor += read;
    }
  } finally {
    fs.closeSync(fd);
  }
  const digest = hash.digest('hex').slice(0, 40);
  if (cacheKey) {
    if (contentHashCache.size > 512) contentHashCache.clear();
    contentHashCache.set(cacheKey, digest);
  }
  return digest;
}

/** Where this entry will live once extracted (computable without extracting). */
export function predictedExtractedPath(
  cacheRoot: string,
  zipPath: string,
  entry: ZipEntryInfo
): string {
  return path.join(
    cacheRoot,
    zipEntryContentHash(zipPath, entry),
    sanitizeFileName(entry.name)
  );
}

async function extractEntryToFile(
  zipPath: string,
  entry: ZipEntryInfo,
  destPath: string,
  byteBudget: number = MAX_EXTRACTED_BYTES
): Promise<void> {
  if (entry.encrypted) throw new ZipError('This zip is password-protected.');
  if (entry.method !== 0 && entry.method !== 8) {
    throw new ZipError(`Unsupported zip compression (method ${entry.method}).`);
  }
  if (entry.uncompressedSize > MAX_EXTRACTED_BYTES || entry.uncompressedSize > byteBudget) {
    throw new ZipError('The ROM inside this zip is too large to extract safely.');
  }
  if (zipEntryRatioExceeded(entry)) {
    throw new ZipError('This zip entry expands implausibly (possible zip bomb).');
  }

  try {
    const existing = fs.statSync(destPath);
    if (existing.isFile() && existing.size === entry.uncompressedSize) {
      // Cache hit: trust it only when its bytes still hash to the
      // entry's CRC32 — a same-size tampered/truncated cache file
      // re-extracts instead of being launched (audit L-8).
      if ((await crc32OfFile(destPath)) === entry.crc32) return;
    }
  } catch {
    // not extracted yet
  }

  fs.mkdirSync(path.dirname(destPath), { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(path.dirname(destPath), 0o700);
  } catch {
    /* best effort */
  }
  // O_EXCL ('wx') under an unpredictable name: a pre-planted symlink
  // at a guessable .part path can never redirect the extraction
  // write (audit L-8).
  const tmpPath = `${destPath}.part-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  let written = 0;
  let crc = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      written += chunk.length;
      if (written > MAX_EXTRACTED_BYTES || written > byteBudget) {
        callback(new ZipError('The ROM inside this zip is too large to extract safely.'));
        return;
      }
      crc = crc32Chunk(crc, chunk);
      callback(null, chunk);
    },
  });

  const source = entryDataStream(zipPath, entry);
  try {
    if (entry.method === 8) {
      await pipeline(
        source,
        zlib.createInflateRaw(),
        counter,
        fs.createWriteStream(tmpPath, { mode: 0o600, flags: 'wx' })
      );
    } else {
      await pipeline(
        source,
        counter,
        fs.createWriteStream(tmpPath, { mode: 0o600, flags: 'wx' })
      );
    }
  } catch (error) {
    fs.rmSync(tmpPath, { force: true });
    throw error instanceof ZipError
      ? error
      : new ZipError('Could not unzip this file — the zip may be damaged.');
  }

  if (written !== entry.uncompressedSize || crc !== entry.crc32) {
    fs.rmSync(tmpPath, { force: true });
    throw new ZipError('Could not unzip this file — the zip may be damaged.');
  }
  fs.renameSync(tmpPath, destPath);
  try {
    fs.chmodSync(destPath, 0o600);
  } catch {
    /* best effort */
  }
}

export interface ZipCompanion {
  entry: ZipEntryInfo;
  /** Path relative to the extraction folder (e.g. the .bin a .cue points at). */
  relativePath: string;
}

function safeRelativePath(relativePath: string): string | null {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!isSafeZipEntryName(normalized)) return null;
  return normalized;
}

/**
 * Extract one ROM entry (plus companions like a .cue's .bin) into the
 * Nassau cache. Never writes outside `cacheRoot`.
 */
export async function extractZipRomToCache(
  cacheRoot: string,
  zipPath: string,
  entry: ZipEntryInfo,
  companions: ZipCompanion[] = []
): Promise<ZipExtractResult> {
  if (!isSafeZipEntryName(entry.name)) {
    return { ok: false, message: 'This zip contains an unsafe file path and was skipped.' };
  }
  if (zipExtractionTotalBytes(entry, companions) === null) {
    return { ok: false, message: 'The ROM inside this zip is too large to extract safely.' };
  }
  const destPath = predictedExtractedPath(cacheRoot, zipPath, entry);
  const destDir = path.dirname(destPath);
  const written: string[] = [];
  let remainingBudget = MAX_TOTAL_EXTRACTED_BYTES;
  try {
    await extractEntryToFile(zipPath, entry, destPath, remainingBudget);
    remainingBudget -= entry.uncompressedSize;
    written.push(destPath);
    for (const companion of companions) {
      const relative = safeRelativePath(companion.relativePath);
      if (!relative || !isSafeZipEntryName(companion.entry.name)) continue;
      const companionDest = path.join(destDir, relative);
      if (!companionDest.startsWith(destDir + path.sep)) continue;
      await extractEntryToFile(zipPath, companion.entry, companionDest, remainingBudget);
      remainingBudget -= companion.entry.uncompressedSize;
      written.push(companionDest);
    }
    return { ok: true, extractedPath: destPath };
  } catch (error) {
    for (const file of written) fs.rmSync(file, { force: true });
    return {
      ok: false,
      message:
        error instanceof ZipError
          ? error.message
          : 'Could not unzip this file — the zip may be damaged.',
    };
  }
}
