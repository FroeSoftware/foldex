# Nassau

A customizable, folder-driven library and game/media hub for Ubuntu Linux — organize your games, movies, shows, and music into folders that look as good as they feel.

![Nassau games library with automatically fetched cover art](docs/screenshots/games-library.png)

## Features

- **One library for everything** — Games, Movies, Shows, Music, Live TV, and Web tabs in a single cover-driven hub
- **TV mode** — a fullscreen 10-foot layout for the couch, driven by a game controller or a phone web remote (QR pairing, D-pad, trackpad, keyboard, playback and system-volume control). The remote can drive the real system mouse, close games and players with Back, and hand off to external players
- **Themes** — built-in TV themes including Consolized (top rail, portrait covers, A–Z jump bar), importable `.nassautheme` packs, and a theme editor inside TV mode: edit colors, gradients, and chroma variants with live preview, then save as a new theme. Pick and apply themes in desktop Settings, including an Open themes folder button
- **Game and movie pages** — fanart backdrops, ratings, playtime and monthly recaps, progress states (Not Started / In Progress / Completed), and a media rail for manuals, controls, achievements, and high scores. Bumpers flip between games; Back returns to the same card
- **Achievements** — RetroAchievements (ROM matching, unlocks, leaderboards) and Steam achievements with global percentages, using your own API keys. Keys are stored encrypted and never leave the main process
- **Live IPTV** — ~11,500 free channels from the iptv-org catalog with a country dropdown, channel search, snapshot preview cards, hover-to-preview, and a separate player window; add your own stream URLs or M3U playlists, and dead streams are filtered out automatically. In TV mode, channels show live previews and filter by your selected language
- **Web sections** — add your own streaming sites as tabs; each site runs in an isolated, sandboxed view with its own login storage, and DRM video (Netflix and similar) plays up to 720p
- **12 interface languages** — English, Spanish, French, German, Portuguese, Italian, Dutch, Russian, Japanese, Korean, Chinese, and Arabic (with full right-to-left layout)
- **Nested subsections** — folders inside folders, with breadcrumbs, recursive item counts, drag-to-file, and safe deletes that move contents up instead of destroying them
- **Automatic cover art** — covers fetch themselves by default (Steam art for games, poster/artwork lookup for movies, shows, and music), cached locally; a manual "Fetch Cover" button and a settings toggle are included
- **Steam integration** — scan your installed Steam library and launch games straight from Nassau. Game pages show Steam metadata and ProtonDB ratings
- **Proton & Wine launching** — run Windows .exe games through detected Proton versions or Wine, with per-game Proton prefixes
- **Emulator catalog** — a built-in catalog of emulators (including MAME with CPS-2 set detection) that detects your installed emulators, plus custom emulator commands for ROMs
- **Scan Folder** — point Nassau at a ROM folder and import everything with a grouped preview; discs are identified by their headers (GameCube, Wii, PS1, PS2, PSP, and more), not just file extensions
- **Zipped ROMs just work** — .zip ROMs are unzipped automatically in the background, no manual extraction
- **Launch templates** — games boot straight into the emulator (batch mode, fullscreen toggle, PS3 game-folder detection), and launch failures are reported instead of failing silently
- **Playtime tracking** — sessions are timed from real launches, with last-played dates and a monthly recap on game pages
- **Menu music** — ambient background music for the library, with a mini player bar
- **Screensaver** — an idle slideshow in TV mode with a delay setting
- **Make it yours** — themes, display density, sorting, and layout options in Settings

![Nassau TV mode with the Consolized theme](docs/screenshots/tv-consolized.png)

![Nassau IPTV section with live channel snapshots](docs/screenshots/iptv.png)

![Nested subsections with breadcrumb navigation](docs/screenshots/nested-subsections.png)

![Movies library with fetched posters](docs/screenshots/movies-library.png)

## Install

Download the latest release from the [Releases page](https://github.com/FroeSoftware/nassau/releases).

### .deb (Ubuntu / Debian)

```bash
sudo apt install ./nassau_0.5.4_amd64.deb
```

Upgrading from the old package name? Install Nassau, launch it once to migrate your profile, then remove the old package: `sudo apt remove foldex`

### AppImage (any Linux)

```bash
chmod +x Nassau-0.5.4.AppImage
./Nassau-0.5.4.AppImage
```

## Privacy

Nassau has no accounts, telemetry, analytics, crash reporting, or automatic update checks. Your library, settings, channel health results, snapshots, playtime, and themes stay on your machine (in `~/.config/nassau`, written owner-only). Stream URLs that contain credentials are encrypted with your system keyring when one is available, and so are the RetroAchievements and Steam API keys you enter. Settings → Privacy & Data can clear snapshots, the cover cache, extracted ROMs, channel check results, and the browser cache at any time. Deleting a channel or item also deletes its snapshot, cached cover, extracted files, and check results.

Network requests happen only for features you use:

- **Cover art** — Nassau asks before the first automatic lookup; item titles are sent to Steam, iTunes, and Wikipedia to find matches, and titles with no match are remembered so they are not sent again. Images are cached locally. The manual Fetch Cover button works without the automatic lookup.
- **Game metadata** — game pages fetch Steam store details (genre, developer, rating, artwork) and ProtonDB ratings. These lookups use the same consent as cover art: no consent, no request. Results are cached locally.
- **Achievements** — only if you enter your own keys in Settings. RetroAchievements requests send your username, your API key, and ROM hashes (not ROM files) to retroachievements.org. Steam requests send your Steam Web API key and SteamID to api.steampowered.com. Without keys, no achievement requests are made. Keys are encrypted at rest and are never shown to the interface layer or written to logs.
- **Web sections** — sites you add load directly in isolated views, like browser tabs. The site sees your IP address and whatever you type into it; Nassau does not see your passwords, and one site's storage is not visible to another. Nassau does not block ads or trackers inside sites.
- **IPTV catalog** — the channel list is downloaded from iptv-org and cached for 24 hours.
- **Channel health checks** — Nassau asks first, then contacts channel servers to hide dead streams; those servers can see your IP address, like any streaming app. Settings offers Off, Visible channels only, or All channels, and a running check can be stopped. Checks are capped globally and per host.
- **Streams and logos** — playing, previewing, snapshotting, or showing a channel logo contacts that channel's server directly. Default-catalog channels are restricted to public hosts at every step (including redirects and HLS segments); playlists and channels you add yourself may use local-network addresses (home tuners). Stream servers cannot set cookies in Nassau.
- **Emulator website buttons** and the manual **Check for updates** button open your system browser.

Launching is conservative: Nassau resolves emulator commands itself from detected installs (system installs outrank binaries in home folders), shows the resolved command before you adopt it, and asks for confirmation before the first launch of an emulator found in a home folder, a custom command, or a Windows .exe. If the program file changes later, it asks again.

The .deb build keeps Electron's sandbox. The AppImage runs with `--no-sandbox` because AppImage mounts can't use the setuid sandbox helper and Ubuntu 24.04+ restricts the user namespaces it needs; the renderer is still isolated from Node (`contextIsolation`, no `nodeIntegration`, CSP, navigation guards, and a minimal player-window bridge). Packaged builds lock Electron's fuses (no RunAsNode, no Node inspector flags, asar integrity validation).

## Build from source

Requires Node.js 20+ and npm.

```bash
npm ci
npm run build   # typecheck + build
npm start       # build and run
npm run dist    # build .deb + AppImage into release/
```

## Links

- froe website: https://froesoftware.github.io/froe.github.io/
- FroeSoftware on GitHub: https://github.com/FroeSoftware

## License

MIT — see [LICENSE](LICENSE).

Built with Muse, Meta's AI agent, as a contributor.
