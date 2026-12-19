# Foldex

A customizable, folder-driven library and game/media hub for Ubuntu Linux — organize your games, movies, shows, and music into folders that look as good as they feel.

![Foldex games library with automatically fetched cover art](docs/screenshots/games-library.png)

## Features

- **One library for everything** — Games, Movies, Shows, Music, and IPTV tabs in a single cover-driven hub
- **Live IPTV** — ~11,500 free channels from the iptv-org catalog with a country dropdown, channel search, snapshot preview cards, hover-to-preview, and a separate player window; add your own stream URLs or M3U playlists, and dead streams are filtered out automatically
- **12 interface languages** — English, Spanish, French, German, Portuguese, Italian, Dutch, Russian, Japanese, Korean, Chinese, and Arabic (with full right-to-left layout)
- **Nested subsections** — folders inside folders, with breadcrumbs, recursive item counts, drag-to-file, and safe deletes that move contents up instead of destroying them
- **Automatic cover art** — covers fetch themselves by default (Steam art for games, poster/artwork lookup for movies, shows, and music), cached locally; a manual "Fetch Cover" button and a settings toggle are included
- **Steam integration** — scan your installed Steam library and launch games straight from Foldex
- **Proton & Wine launching** — run Windows .exe games through detected Proton versions or Wine, with per-game Proton prefixes
- **Emulator catalog** — a built-in catalog of emulators with install prompts, plus custom emulator commands for ROMs
- **Scan Folder** — point Foldex at a ROM folder and import everything with a grouped preview; discs are identified by their headers (GameCube, Wii, PS1, PS2, PSP, and more), not just file extensions
- **Zipped ROMs just work** — .zip ROMs are unzipped automatically in the background, no manual extraction
- **Launch templates** — games boot straight into the emulator (batch mode, fullscreen toggle, PS3 game-folder detection), and launch failures are reported instead of failing silently
- **Menu music** — ambient background music for the library, with a mini player bar
- **Make it yours** — themes, display density, sorting, and layout options in Settings

![Foldex IPTV section with live channel snapshots](docs/screenshots/iptv.png)

![Nested subsections with breadcrumb navigation](docs/screenshots/nested-subsections.png)

![Movies library with fetched posters](docs/screenshots/movies-library.png)

## Install

Download the latest release from the [Releases page](https://github.com/FroeSoftware/foldex/releases).

### .deb (Ubuntu / Debian)

```bash
sudo apt install ./foldex_0.3.0_amd64.deb
```

### AppImage (any Linux)

```bash
chmod +x Foldex-0.3.0.AppImage
./Foldex-0.3.0.AppImage
```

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

Built with Muse, directed and tested by froe.
