# Releasing Nassau

1. Bump the version, merge to `main`, wait for CI green.
2. **Castlabs check (audit C M-3):** Nassau ships the Castlabs
   Electron fork (`electron` in `package.json`,
   `github:castlabs/electron-releases#vX.Y.Z+wvcus`) for Widevine
   DRM. The fork trails stock Electron security releases, so
   before every release check for a newer `+wvcus` rebase:
   `git ls-remote --tags https://github.com/castlabs/electron-releases.git`
   and compare against the pinned version. Upgrading the engine
   is a deliberate, separately-tested change — never a silent
   bump — but the lag should be a known number at release time,
   not a surprise.
3. Build: `npm run dist` (`.deb` + AppImage in `release/`).
4. Checksums: `npm run checksums` writes `release/SHA256SUMS`.
   Upload it with the artifacts and verify the published digests
   match.
5. Smoke-test the packaged build fresh and as an upgrade.
6. Release notes: plain and factual. Note when relevant that
   the AppImage runs without the Chromium sandbox (AppImage
   mounts cannot use it on Ubuntu 24.04+); the `.deb` keeps the
   sandbox and is the recommended install.
