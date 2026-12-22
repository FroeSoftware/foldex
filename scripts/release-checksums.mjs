#!/usr/bin/env node
// Generate release/SHA256SUMS for the built .deb and .AppImage
// (audit C L-9: checksums are a scripted release step, not a
// manual one that can be forgotten). Run after `npm run dist`:
//   npm run checksums
// Verify with: cd release && sha256sum -c SHA256SUMS
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const releaseDir = path.join(root, 'release');
const artifacts = fs
  .readdirSync(releaseDir)
  .filter((name) => name.endsWith('.deb') || name.endsWith('.AppImage'))
  .sort();
if (artifacts.length === 0) {
  console.error('No .deb/.AppImage artifacts in release/ — build first (npm run dist).');
  process.exit(1);
}
const lines = artifacts.map((name) => {
  const hash = createHash('sha256');
  hash.update(fs.readFileSync(path.join(releaseDir, name)));
  return `${hash.digest('hex')}  ${name}`;
});
fs.writeFileSync(path.join(releaseDir, 'SHA256SUMS'), lines.join('\n') + '\n');
console.log(lines.join('\n'));
