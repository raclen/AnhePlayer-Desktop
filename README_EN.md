<div align="center">

<img src="./res/logo.svg" width="96" height="96" alt="AnhePlayer logo" />

# AnhePlayer

A cross-platform desktop music player for local libraries, online playlists, LX Music sources, music servers and radio stations.

English | [简体中文](./README.md) | [Android app](https://github.com/raclen/AnhePlayer-Mobile) | [iOS app](https://github.com/raclen/AnhePlayer-iOS)

[![License](https://img.shields.io/github/license/raclen/AnhePlayer-Desktop?style=flat&color=blue)](./LICENSE)
[![Version](https://img.shields.io/github/package-json/v/raclen/AnhePlayer-Desktop?style=flat&color=orange)](./package.json)
[![Release](https://img.shields.io/github/v/release/raclen/AnhePlayer-Desktop?style=flat&color=green)](https://anhe-player.loc.cc)
[![Downloads](https://img.shields.io/github/downloads/raclen/AnhePlayer-Desktop/total?style=flat&color=brightgreen)](https://anhe-player.loc.cc)
[![Stars](https://img.shields.io/github/stars/raclen/AnhePlayer-Desktop?style=flat&color=yellow)](https://github.com/raclen/AnhePlayer-Desktop/stargazers)

</div>

## Overview

AnhePlayer runs on Windows, Linux and macOS. Play music from your computer with its embedded artwork and lyrics, use your own LX source scripts or connect a compatible Subsonic / OpenSubsonic server. Playlists and listening history are stored locally; backups can be saved to a file or to your own WebDAV server.

The desktop app uses **Tauri v2 and Rust**. LX source scripts run in a Web Worker sandbox. The interface is in Simplified Chinese; menu labels below include the text you will see in the app.

<img width="1022" height="692" alt="AnhePlayer desktop interface" src="https://img.meituan.net/content/1a7c6bc9cfc1c3f7dfa9a95d2a194cf0337799.png" />

## Download

Choose the installer for your operating system and processor from the [official website](https://anhe-player.loc.cc):

| Platform | Architecture / requirements                     | Format                                                       |
| -------- | ----------------------------------------------- | ------------------------------------------------------------ |
| Windows  | Windows 10 / 11, x64                            | `.exe` (NSIS) or `.msi`; choose either                       |
| Linux    | amd64 / x86_64                                  | `.deb`; requires system dependencies including WebKitGTK 4.1 |
| macOS    | macOS 12+, Apple Silicon (arm64) or Intel (x64) | `.dmg`; choose the matching architecture                     |

Availability depends on the assets provided for each release on the website. There is no portable Windows ZIP.

Already installed? Open **Settings → About → Check for updates** (设置 → 关于 → 检查更新). The app verifies the downloaded update's signature before you choose to install and restart.

### Desktop repository migration

Desktop development and future releases use [AnhePlayer-Desktop](https://github.com/raclen/AnhePlayer-Desktop). The [original repository](https://github.com/raclen/AnhePlayer) retains historical code and releases. The app name, user-data identity and update signature remain compatible. See the [dual-repository transition guide](./DESKTOP_TRANSITION_RELEASE.md) for older clients and maintenance details.

## Features

| Feature                | What you can do                                                                                                                                                                                                                                                |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local library          | Scan folders; browse and sort songs, artists, albums and directories; read embedded artwork and lyrics, edit music tags and play WMA using the bundled native component.                                                                                       |
| Lyrics and player      | Search and associate lyrics, display supplied translations, adjust timing and use a desktop lyric window. Optionally enable AMLL word-by-word effects. Fullscreen backgrounds can follow the theme, use light or dark colors, or derive colors from the cover. |
| Online discovery       | Enable a source to search the platforms it supports: Kugou, NetEase, QQ Music, Kuwo, Migu or Qishui. Kugou, NetEase and QQ Music also offer public charts and popular playlists without signing in.                                                            |
| Music accounts         | Separate NetEase, QQ Music, Kugou Concept and Qishui account areas offer recommendations and account playlists according to each platform's capabilities. See below for details.                                                                               |
| Playlists              | Create, rename, favorite and search playlists, add tracks in batches, import LX files or platform links, and manually check a linked public NetEase playlist for new tracks.                                                                                   |
| Playback queue         | Queue a track next, shuffle or repeat, drag to reorder, favorite or download in batches, change speed and enable volume fades. Select an output device where supported by the runtime. Prepare the next online track in advance to reduce switching delays.    |
| Downloads              | Choose an available quality for individual downloads; reselect quality or retry failed tasks in batches. Configure the directory, default quality, concurrency and file names, with embedded tags, artwork and lyrics when available.                          |
| Radio                  | Browse domestic and global directories with categories, search, region filters, favorites and listening history. Some stations also provide schedules or live titles.                                                                                          |
| Music servers          | Connect a compatible Subsonic / OpenSubsonic server to browse and search songs, albums, artists, playlists and favorites without an LX source.                                                                                                                 |
| Startup and appearance | Choose a startup page, rename the sidebar or reduce blur under **设置 → 定制**. Use built-in themes, marketplace themes or your own theme pack.                                                                                                                |
| Shortcuts and cache    | Configure in-app and system-wide shortcuts separately. Set a browser-resource cache limit and automatic cleanup without clearing accounts, playlists or listening history.                                                                                     |
| Backup and sync        | Back up and restore files, import older data, or manually / automatically merge playlists and favorites through WebDAV, with optional source-script sync.                                                                                                      |

## Accounts and music servers

Manage sidebar visibility under **Settings → Extensions** (设置 → 扩展功能). **QQ Music, Kugou Concept, Qishui and Music Server are hidden by default.** Hiding an entry does not sign you out or delete data. NetEase Recommendations and Radio visibility are managed here too.

| Entry         | Sign-in and limitations                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NetEase Music | Sign in through a separate official web window to view daily recommendations, Private Radar, and your created or collected playlists.                                                                                                                                                                                                                                                                                             |
| QQ Music      | Choose official QQ QR, WeChat QR or web sign-in to view personalized recommendations and created or collected playlists. If the login method does not switch automatically, select it manually on the official page.                                                                                                                                                                                                              |
| Kugou Concept | Sign in with the Kugou Concept app's QR scanner or SMS. Browse daily recommendations, personalized radio, search and account playlists. Playback uses the quality permitted by your official account. Downloads require a separately imported Kugou-compatible LX source, with source and quality selection. Daily free-benefit claims depend on platform eligibility; success and access to all paid content are not guaranteed. |
| Qishui Music  | Supports only car-client authorization by scanning with the Douyin app. View your profile and created or collected playlists. Sign-in does not unlock subscription audio; playback still needs a Qishui-compatible LX source.                                                                                                                                                                                                     |
| Music Server  | Add your Subsonic / OpenSubsonic server address and account credentials or a server-supported API key. Credentials are encrypted locally; playback does not require an LX script.                                                                                                                                                                                                                                                 |

## Import and update playlists

### LX playlist files

You do not need a source script or a platform account to import an LX playlist file. To play its online tracks afterwards, enable a source that supports their platforms.

1. In LX Music, export a **playlist**, not settings or a full backup. In AnhePlayer, click **导入歌单** next to **创建的歌单** in the sidebar and select **洛雪歌单文件（.lxmc / .json）**.
2. Open the file. If it contains several playlists, choose one. Supported online tracks keep their order and original platforms; duplicate, invalid or unsupported entries are skipped.
3. Add the tracks to an existing playlist or create one using the exported name. This imports track information, not audio files. For a platform share link instead, choose its platform in the same menu.

### Updates from a public NetEase playlist

Choose the public NetEase playlist entry in **导入歌单** and paste a playlist link or ID to create a local playlist linked to that source. No NetEase account is required, but a loaded source with playlist-reading support is needed.

Later, manually select **查看更新** on the playlist page to preview and append new tracks. This does not refresh in the background, write back to NetEase, delete or reorder local tracks, or re-add previously synced tracks you removed manually.

## Backup and WebDAV sync

Open **Settings → Backup and restore** (设置 → 备份与恢复) for file backups and restores or to configure your own WebDAV service. Automatic WebDAV sync is off by default; **立即同步** runs a manual sync.

- Choose whether to sync liked songs and created playlists, domestic / network radio favorites, and favorite public online-playlist entries. Radio sync includes station IDs and display information, not stream URLs. Online-playlist favorites include links and display information, not track lists or account authorization.
- **LX source sync is off by default and requires confirmation.** Enabling it uploads source scripts verbatim to your WebDAV server. Scripts may contain their own tokens or private settings; review them and the server's access permissions first. Platform account credentials, login sessions and private account playlists are not part of this sync.
- Initial backup or sync creates a missing `AnhePlayer` folder when permissions allow. Existing backups keep their previous paths. Connection tests and cloud restores do not create folders; a successful connection test does not guarantee complete read/write permissions.
- Sync does not upload local audio files or make this computer's file paths accessible from another device. Before restoring, choose append or overwrite carefully: overwrite replaces existing playlists.

## Sources and troubleshooting

- **Install or switch sources:** Open **插件管理 → 安装插件** and select a local LX `.js` file or an HTTP(S) link to one. You can keep several source packs installed. Turning on a pack's switch makes it active and turns the others off; no reinstall is needed.
- **Automatic source recovery:** Online playback tries the current script pack's supported platforms before other imported, successfully loaded packs. The entire attempt has a 90-second budget, with at most 30 seconds per pack. A working pack becomes the default only after playback progress is confirmed. Results superseded by pause, track changes, seeking or a manual source choice are discarded.
- **A song appears but will not play:** The app does not bundle a song playback source. A catalog result does not guarantee a stream or a particular audio quality. In the plugin manager, click **检测** to check each platform; hover over a platform badge to see why a check failed.
- **Download quality:** Ordinary single-track downloads show the current source's available qualities when applicable. A manual choice locks the download to that source and quality. If a default 320K download only gets 128K or cannot resolve the original platform, the app tries to match the same track at 320K on other platforms supported by the current source, then follows the missing-quality setting. Availability is not guaranteed; downloads do not automatically switch script packs.
- **Source updates:** An update indicator appears beside the current source name in the plugin manager. Click it for details; updates do not automatically open a popup at startup or during playback.
- **Playback stops:** Open **设置 → 关于 → 日志与错误排查** to inspect, copy or export logs for playback, buffering, source changes and network errors. Logs stay on your PC unless you share them.
- **Network proxy:** The app connects directly by default and does not inherit the system proxy. To use an HTTP proxy, configure it under **设置 → 网络** and restart for web requests to use it. Optional credentials are supported; the app does not change system settings.

## Theme Packs

AnhePlayer includes light and pure black themes. You can also install a theme pack from the theme marketplace.

A theme pack can be a folder or a `.mftheme` archive:

```text
my-theme/
├── config.json
├── index.css
├── preview.png
└── iframes/
    └── app.html
```

Example `config.json`:

```jsonc
{
    "name": "Theme name",
    "preview": "#000000",
    "description": "Theme description",
    "author": "Author",
    "authorUrl": "https://example.com",
    "version": "1.0.0",
    "srcUrl": "https://example.com/theme.mftheme",
    "thumb": "@/thumb.png",
    "blurHash": "LEHV6nWB2yk8pyo...",
    "iframe": {
        "app": "@/iframes/app.html",
    },
}
```

Use `@/` to reference the theme pack root directory. For the full list of supported theme variables, see the built-in light theme:

[`res/builtin-themes/light/index.css`](./res/builtin-themes/light/index.css)

Curated themes currently available in the marketplace:

- `柔雾白昼`: Figma-inspired light theme
- `极夜流光`: Figma-inspired dark theme
- `Silk Motion`: more Apple Music-like
- `Pulse Grid`: more Linear / Raycast-like
- `Hype Wave`: more trend-driven music product styling
- `SaltUI-浅色` / `SaltUI-深色`: SaltUI-inspired minimal card themes

## Development

### Requirements

| Dependency | Version | Note                                                                  |
| ---------- | ------- | --------------------------------------------------------------------- |
| Node.js    | 22      | Frontend and build runtime                                            |
| pnpm       | 9+      | Package manager                                                       |
| Rust       | stable  | Tauri development and builds; platform-native tools are also required |

- **Windows:** Visual Studio C++ Build Tools (MSVC x64) and WebView2 Runtime. Building WMA also requires MSYS2 **MSYS** tools: `make`, `diffutils`, `curl`, `tar` and `xz`.
- **Linux:** C/C++ compiler, `make`, `curl`, `xz`, and development libraries for WebKitGTK 4.1, AppIndicator, librsvg and OpenSSL. See the [preview workflow](./.github/workflows/tauri-desktop-preview.yml) for Ubuntu packages.
- **macOS:** Xcode Command Line Tools. Deployment targets macOS 12 or later, with separate Apple Silicon and Intel builds.

For architecture and migration details, see the [Tauri migration and development guide](./TAURI_MIGRATION_GUIDE.md).

### Quick start

```bash
git clone https://github.com/raclen/AnhePlayer-Desktop.git
cd AnhePlayer-Desktop
pnpm install
```

For full WMA support, first build the native component for your target as described below, then start development:

```bash
pnpm tauri:dev
```

### Commands

| Command                    | Description                                                                       |
| -------------------------- | --------------------------------------------------------------------------------- |
| `pnpm tauri:dev`           | Tauri development mode: Vite and Rust                                             |
| `pnpm tauri:build`         | Build an installer for the current platform; prepare WMA before release packaging |
| `pnpm build:tauri-prepare` | Build only the Vite frontend, not an installer                                    |
| `pnpm exec tsc --noEmit`   | Check TypeScript types                                                            |
| `pnpm run lint`            | Run code checks                                                                   |
| `pnpm run format`          | Format files                                                                      |
| `pnpm run format:check`    | Check formatting without rewriting files                                          |

### Native WMA component

Desktop installers bundle the native WMA component; users do not need extra codecs. Before release packaging or full native validation, build the static libraries for the target and set `ANHE_WMA_REQUIRED=1` so missing libraries fail the build. Without this variable, development builds may only warn and omit WMA; those builds must not be published as official installers.

| Target              | Build                                  | Smoke check                            | Environment                                                                           |
| ------------------- | -------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------- |
| Windows x64         | `bash native/wma/build.sh windows-x64` | `bash native/wma/smoke.sh windows-x64` | MSVC x64 and MSYS2 **MSYS** tools listed above                                        |
| Linux amd64         | `bash native/wma/build.sh linux-x64`   | `bash native/wma/smoke.sh linux-x64`   | x64 C compiler, `make`, `curl` and `xz`                                               |
| macOS Apple Silicon | `bash native/wma/build.sh macos-arm64` | `bash native/wma/smoke.sh macos-arm64` | Xcode tools; cross-compilation supported, ARM host needed to run the smoke binary     |
| macOS Intel         | `bash native/wma/build.sh macos-x64`   | `bash native/wma/smoke.sh macos-x64`   | macOS host and Xcode tools; Rosetta 2 needed to run x64 smoke checks on Apple Silicon |

On Windows, initialize the Visual Studio x64 development environment and let an MSYS2 **MSYS** shell inherit it for the native build and smoke commands. Do not use a MinGW shell or let GNU `link.exe` shadow the MSVC linker. Return to an MSVC-initialized PowerShell for Tauri / cargo:

```powershell
$env:ANHE_WMA_REQUIRED = '1'
pnpm tauri:build
```

On Linux / macOS, run the matching native build and smoke commands first, then invoke Tauri / cargo with `ANHE_WMA_REQUIRED=1`. CI prepares these components automatically.

## Release

GitHub Actions separates validation from publishing:

- [`Tauri Build & Release`](./.github/workflows/tauri-build.yml): `v*` tags in `raclen/AnhePlayer-Desktop` attempt Windows x64, Linux amd64 and macOS Apple Silicon / Intel packages and signed update assets. Windows must succeed; Linux / macOS failure or cancellation does not block draft creation, so check which platforms actually succeeded. CI leaves a draft Release for manual publication after verifying installers, signatures and `latest.json`. Tags in the old repository no longer build or release automatically. Manual dispatch compiles Windows and uploads artifacts without bundling installers or creating a tag or Release.
- [`Linux & macOS Desktop Preview`](./.github/workflows/tauri-desktop-preview.yml): manual dispatch builds preview packages and uploads artifacts only; default standalone previews include application startup smoke checks. Release calls or enabling `signed-updates` generate signed update assets but skip startup smoke checks. In that mode, both macOS architectures are cross-built on Intel runners and the ARM WMA smoke check validates compilation and linking only. macOS apps use ad-hoc signing, not Apple Developer ID signing or notarization.
- [`Desktop Check`](./.github/workflows/desktop-check.yml): runs on `main` pushes, pull requests targeting `main`, or manual dispatch. Checks Windows WMA, non-UI regressions, TypeScript types and Rust compilation, plus a Linux Rust compilation / native NetEase test job. It does not package, sign or publish.

All three platforms bundle `licenses/wma/LICENSE.LGPL-3.0`, `licenses/wma/LICENSE.GPL-3.0` and `licenses/wma/NOTICE.md`, relative to the app resource directory. Windows tag builds also generate the corresponding source archive and upload it as a separate Release asset:

```bash
bash native/wma/build.sh source wma-source/anhe-wma-source-ffmpeg-8.1.4.tar.xz
```

The archive contains the original FFmpeg source archive, local adapter, build / smoke scripts, tests and licenses. It is not included in `latest.json` and does not change in-app updates. Modification, rebuild and relinking instructions are in the [WMA component notice](./native/wma/NOTICE.md).

## Contributing

Issues and pull requests are welcome. Please read the [contributing guide](./CONTRIBUTING.md) before starting development.

## Original repository star history

This chart preserves the original repository's history. It does not mean those stars were transferred to this repository.

[![Star History Chart](https://api.star-history.com/svg?repos=raclen/AnhePlayer&type=Date)](https://star-history.com/#raclen/AnhePlayer&Date)

## License

This project is open-sourced under [AGPL-3.0-only](./LICENSE). Follow the license when using, modifying, distributing or republishing it.

The player integrates the React components and lyric parser from [Apple Music-like Lyrics (AMLL)](https://github.com/amll-dev/applemusic-like-lyrics), also under AGPL-3.0-only, for word-by-word highlighting, spring transitions, TTML duets and background vocals. It supports matching local `.ttml` files; plugin-provided TTML, YRC, QRC, plaintext KRC and structured lyrics; and ordinary LRC fallback. Detailed effects depend on the timing and vocal markers supplied by the lyric source.

**Settings → Lyrics → Lyric effects (AMLL)** (设置 → 歌词 → 歌词动效（AMLL）) is **off by default**. Enabling it loads the AMLL player renderer. With it off, ordinary line lyrics remain available without word-by-word or spring animation loops; local TTML can still be parsed as line text. The setting applies immediately and is saved. Keep it off on lower-powered devices.
