import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/**
 * Minimal ZIP reader for zipped ROMs: central-directory listing, prefix
 * reads (for disc-header sniffing), and safe streaming extraction into
 * Foldex's own cache. Supports stored and deflated entries, including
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
const MAX_EXTRACTED_BYTES = 2 * 1024 * 1024 * 1024;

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
 * directory: no absolute paths, no drive letters, no `..` segments.
 */
export function isSafeZipEntryName(name: string): boolean {
  if (!name || name.startsWith('/') || /^[a-zA-Z]:/.test(name)) return false;
  const segments = name.split('/');
  return segments.every((segment) => segment !== '..' && segment !== '');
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

/** Read a whole (small) entry, refusing anything over `maxBytes`. */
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
  return data;
}

/* --- Cache paths + extraction --- */

function sanitizeFileName(name: string): string {
  const base = name.split('/').pop() ?? 'rom';
  const cleaned = base.replace(/[\0-\x1f\x7f]/g, '').trim();
  return cleaned.length > 0 ? cleaned : 'rom';
}

/** Content hash identifying one entry of one zip (stable across re-scans). */
function zipEntryContentHash(zipPath: string, entry: ZipEntryInfo): string {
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
  return hash.digest('hex').slice(0, 40);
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
  destPath: string
): Promise<void> {
  if (entry.encrypted) throw new ZipError('This zip is password-protected.');
  if (entry.method !== 0 && entry.method !== 8) {
    throw new ZipError(`Unsupported zip compression (method ${entry.method}).`);
  }
  if (entry.uncompressedSize > MAX_EXTRACTED_BYTES) {
    throw new ZipError('The ROM inside this zip is too large to extract safely.');
  }

  try {
    const existing = fs.statSync(destPath);
    if (existing.isFile() && existing.size === entry.uncompressedSize) return;
  } catch {
    // not extracted yet
  }

  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.part-${process.pid}`;
  let written = 0;
  let crc = 0xffffffff;
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      written += chunk.length;
      if (written > MAX_EXTRACTED_BYTES) {
        callback(new ZipError('The ROM inside this zip is too large to extract safely.'));
        return;
      }
      crc = crc32Update(crc, chunk);
      callback(null, chunk);
    },
  });

  const source = entryDataStream(zipPath, entry);
  try {
    if (entry.method === 8) {
      await pipeline(source, zlib.createInflateRaw(), counter, fs.createWriteStream(tmpPath));
    } else {
      await pipeline(source, counter, fs.createWriteStream(tmpPath));
    }
  } catch (error) {
    fs.rmSync(tmpPath, { force: true });
    throw error instanceof ZipError
      ? error
      : new ZipError('Could not unzip this file — the zip may be damaged.');
  }

  if (written !== entry.uncompressedSize || (crc ^ 0xffffffff) >>> 0 !== entry.crc32) {
    fs.rmSync(tmpPath, { force: true });
    throw new ZipError('Could not unzip this file — the zip may be damaged.');
  }
  fs.renameSync(tmpPath, destPath);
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
 * Foldex cache. Never writes outside `cacheRoot`.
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
  const destPath = predictedExtractedPath(cacheRoot, zipPath, entry);
  const destDir = path.dirname(destPath);
  const written: string[] = [];
  try {
    await extractEntryToFile(zipPath, entry, destPath);
    written.push(destPath);
    for (const companion of companions) {
      const relative = safeRelativePath(companion.relativePath);
      if (!relative || !isSafeZipEntryName(companion.entry.name)) continue;
      const companionDest = path.join(destDir, relative);
      if (!companionDest.startsWith(destDir + path.sep)) continue;
      await extractEntryToFile(zipPath, companion.entry, companionDest);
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
