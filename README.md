# Pocket Monitor

Pocket Monitor is an open-source field monitor and control surface for DJI Osmo Pocket cameras. It runs on **iPhone, Android, Windows, macOS and Linux**, and as a browser demo. It talks to the camera directly to give you:

- a large live viewfinder with camera, gimbal and lens controls;
- monitoring assists;
- a media library with a clip editor;
- recording markers, which travel with each clip into your editor.

<p align="center">
  <img src="docs/assets/screenshots/desktop-live.jpg" alt="Pocket Monitor live view on the desktop: picture, exposure readout, record button and mode strip" width="900">
</p>

| Phone live view | Markers on a clip | Face effects in the editor |
| --- | --- | --- |
| ![Live view on a phone](docs/assets/screenshots/phone-live.jpg) | ![Markers, tags, notes and shoot for a clip](docs/assets/screenshots/phone-markers.jpg) | ![Face panel: Auto, Smooth, Brighten, Slim, Eyes](docs/assets/screenshots/phone-face.jpg) |

| Cameras | Media library |
| --- | --- |
| ![Desktop sidebar with nearby cameras and the demo camera](docs/assets/screenshots/desktop-cameras.jpg) | ![Desktop media library grouped by day, with marker counts and favourites](docs/assets/screenshots/desktop-media.jpg) |

_Screenshots use the built-in demo camera and contain no camera footage._

> **Independent project.** Pocket Monitor is not made by, affiliated with, or endorsed by DJI. It talks to the camera through independently implemented protocol code and does not bundle a DJI SDK.

## Status

One codebase now drives every platform:

- the **Expo / React Native** app in [`Apps/Mobile`](Apps/Mobile) runs on iOS, Android and the web;
- the **Tauri 2** desktop app in [`Apps/Desktop`](Apps/Desktop) uses that same interface, with the live picture drawn natively (Vulkan) underneath it.

The earlier Windows viewfinder, `opc-monitor`, still builds while the port finishes. Progress is tracked in [`docs/desktop-expo-port.md`](docs/desktop-expo-port.md).

| | Where it stands |
| --- | --- |
| `opc-monitor` (earlier Windows app) | Tested against an Osmo Pocket 3; the [v0.1.0 release](https://github.com/fav-devs/Pocket-Monitor/releases/latest) |
| Desktop app (Tauri) | Builds and passes its tests; physical-camera testing under way |
| Phone apps (iOS, Android) | Built and unit-tested; not yet proven on a physical camera |
| Browser demo | Every screen works against a simulated camera |

Anything you see on screen has to be proven on a physical device before it counts as done. Until a feature has been, check the recording state on the camera body before you rely on it for a paid shoot.

**Cameras.** Osmo Pocket 3 is the reference camera. Osmo Pocket 4 / 4 Pro and Osmo Nano are recognised and handled. Other Osmo models are recognised by name only.

## Features

| Area | What you get |
| --- | --- |
| Connection | Bluetooth pairing that hands the camera's Wi-Fi to the device. Reconnects through the saved Wi-Fi, or puts the camera on your own Wi-Fi and finds it there. |
| Live view | Low-latency feed with a watchdog and recovery. Bigger picture layouts. On-picture controls you can drag into place and save as named layouts per orientation. |
| Camera control | Record / stop, countdown, stills, exposure, resolution and frame rate, white balance, colour, field of view |
| Gimbal and lens | Pan and tilt, recentre, flip, gimbal modes and presets, zoom stops, draw-to-track subject tracking, programmed moves |
| Monitoring | Waveform, vectorscope, histogram, zebra, focus peaking, false colour, LUT preview with a draggable before/after divider, guides, grid, audio meters (scopes and meters can be dragged). A continuity reference: save a live or paused-clip frame and lay it over the picture as a blend, a split or an A/B blink. References stay on the device. |
| Gestures | Hand and finger tracking on the phone's or laptop's camera to steer the gimbal, zoom and record. A double clap recentres the gimbal. |
| Markers | Add markers while recording with a button, the `M` key, a gamepad or a gesture. Markers are timed from the camera's own clock and attached to the clip it produces. Clips get quick tags (Good, Bad, Hook, B-roll, Retake), notes, and shoots with folder paths. |
| Media | Camera and local library, filters, search, tags, Group by shoot, downloads, sharing, Frame.io upload |
| Clip editor | Trim, filters and LUTs, aspect ratio, rotate, volume, presets, and face effects (Auto, Smooth, Brighten, Slim, Eyes). Before/after compare, HDR-aware export. |
| Clip metadata | A `.pocketmeta.json` file beside each clip ([spec](docs/clip-metadata.md)). Marker export to Final Cut (FCPXML), DaVinci Resolve (EDL, CSV) and Premiere (CSV). |
| Send to AI Cut | Clips and their markers go to the AI Cut editor: through a folder both apps share on iPhone, a share on Android, or `Videos/Sondr/Inbox` on desktop. Choose Off, Ask or Automatic. |
| Multicam | Multiview of several cameras; watch a feed another device hosts; server mode |
| Desktop | Sidebar layout, keyboard and game-controller control, virtual-camera output for video apps, Liquid Glass on macOS, Mica on Windows 11 |

### Desktop keys

| Key | Action | Key | Action |
| --- | --- | --- | --- |
| `Space` / `R` | Start / stop recording | `T` | Countdown, or cancel it |
| `S` | Still | `M` | Marker while recording |
| Arrows | Pan and tilt | `C` | Recentre |
| `F` | Flip | `V` | Follow · Tilt locked · FPV |
| `+` / `-` | Next / previous zoom stop | `0` | Wide |
| `X` | Stop tracking | `[` / `]` | Resolution / frame rate |
| `1`–`6` | Gimbal preset | `G` | Library |
| `Z` `P` `L` `I` | Zebra · Peaking · Cube · Mirror | `A` | Assists |
| `E` | Exposure | `K` | Moves |
| `J` | Gestures on / off | `Y` | Hand view |
| `Tab` | Settings | `H` | Hide the chrome |
| `D` | Reference: save one, then show or hide it | `F11` | Fullscreen |
| `Esc` | Close a sheet, then the viewfinder | | |

## Pocket Monitor and DJI Mimo

DJI Mimo is DJI's official companion app. Use it for firmware updates, activation, account services and DJI support. Pocket Monitor does not claim to replace it or to match it feature for feature.

| Workflow | Pocket Monitor | DJI Mimo |
| --- | --- | --- |
| Live view and control | Phone, tablet or laptop; keyboard, controller and hand gestures; movable controls and saved layouts | Phone app |
| Monitoring | Full scope and assist set, multiview | Basic |
| Editing | Clip editor with filters, LUTs and face effects; markers carried into Final Cut, Resolve, Premiere and AI Cut | Mobile editing and sharing |
| Firmware, activation, accounts | Not provided | Yes |
| Support | Community project; the camera link is still being proven on hardware | Supported by DJI |

### Limitations

- The camera protocol is reverse engineered and still being hardened. Model and firmware coverage is not universal.
- On the camera's own Wi-Fi, the device usually loses its internet connection while monitoring, unless the camera has been moved onto your Wi-Fi.
- A live feed can still expose decoder, Wi-Fi, GPU-driver or camera-firmware problems. Keep the log when you report one.
- Releases are not yet signed or notarised.

## Getting started

### Try it in a browser

```bash
cd Apps/Mobile
npm ci
npx expo start --web
```

Open the page and choose **Try the demo camera**.

### Phone apps (iOS, Android)

Expo SDK 58 / React Native 0.88. The native folders are generated (`ios/` and `android/` are never edited by hand). Native code lives in [`Apps/Mobile/modules/pocket-native`](Apps/Mobile/modules/pocket-native).

```bash
cd Apps/Mobile
npm ci
npm run ios       # or: npm run android
```

An iPhone build needs an Apple developer team to sign it. The shared folder used by **Send to AI Cut** also needs the App Group `group.video.sondr.shared` on both apps; see [`docs/clip-metadata.md`](docs/clip-metadata.md) §6.

### Desktop app (Tauri)

Prerequisites:

- Rust stable (MSVC on Windows)
- a Swift toolchain for the protocol core
- FFmpeg shared libraries (LGPL build for public releases)
- the Vulkan SDK
- Node.js 22, for the interface export (run `npm ci` in `Apps/Mobile` first)
- on Windows, the WebView2 runtime (the installer adds it if missing)

```powershell
# Windows, from the repository root
.\Apps\Desktop\build-tauri-release.ps1 -StopRunning   # stages target\pm-release\pocket-monitor.exe
.\Apps\Desktop\build-tauri-installer.ps1              # installer
.\Apps\Desktop\build-tauri-debug.ps1                  # diagnostics build
```

```bash
# macOS
Apps/Desktop/build-tauri-macos.sh --dmg               # dist/tauri/Pocket Monitor.app (+ .dmg)
```

The log is `pocket-monitor.log`. It sits beside a portable copy; an installed copy writes it to `%LOCALAPPDATA%\Pocket Monitor\logs`.

`pocket-monitor --help` lists the command line. More detail is in [`Apps/Desktop/README.md`](Apps/Desktop/README.md) and [`docs/DESKTOP.md`](docs/DESKTOP.md). The earlier `opc-monitor` still builds with `build-release.ps1` / `build-installer.ps1`.

### Pair and reconnect

1. Turn on the camera.
2. Choose it under **Cameras** and complete the Bluetooth pairing.
3. Let the device join the camera's Wi-Fi, or move the camera onto your own Wi-Fi.
4. Next time, the device reconnects over Wi-Fi without pairing again.

If the camera's password changes or the saved network is forgotten, pair again.

### Reporting a problem

Reproduce the problem for 30–60 seconds, close the app, then attach the log. Include:

- camera model and firmware;
- operating system;
- GPU, on desktop;
- which Wi-Fi the device was on.

See [`docs/diagnostics.md`](docs/diagnostics.md).

## Repository layout

| Path | Purpose |
| --- | --- |
| [`Apps/Mobile/`](Apps/Mobile/) | The Expo app (iOS, Android, web, and the desktop interface): `src/core` protocol and logic in TypeScript, `src/features` screens, `modules/pocket-native` Swift and Kotlin |
| [`Apps/Desktop/`](Apps/Desktop/) | Rust workspace: `pm-desktop` (Tauri app), `pm-surface` (native picture, glass), `pm-controller` (shared desktop logic), and the `opc-*` crates of the earlier app |
| [`Sources/`](Sources/) | Swift protocol core (`OpenPocketViewCore`) and its C facade for the desktop |
| [`Tests/`](Tests/) | Swift core tests |
| [`docs/`](docs/) | Architecture, protocol, live session, clip metadata, desktop port and operator references |

Checks:

```bash
cd Apps/Mobile && npm run typecheck && npm test
just desktop-check     # cargo fmt, clippy and tests for Apps/Desktop
swift test
```

## Contributing and protocol research

Contributions are welcome. Especially useful:

- camera and firmware compatibility reports;
- device testing on iPhone, Android, Windows, macOS and Linux;
- repeatable live-session captures;
- tests, documentation and small focused fixes.

Please read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) before opening a pull request. Never commit camera Wi-Fi passwords, captures, personal data, signing material or unofficial LUTs. DJI LUT `.cube` files are not bundled.

### Attribution and original research material

Pocket Monitor began as a continuation of [OpenPocketCine](https://github.com/erik-sutton95/OpenPocketCine). Thank you to its original creator, [Erik Sutton](https://github.com/erik-sutton95), and to every contributor to that project for the foundation, research and open-source work that made this direction possible.

The initial understanding of the Osmo Bluetooth pairing and camera Wi-Fi connection path was informed by [Osmosis](https://github.com/KonradIT/osmosis), the open Android client by Konrad Iturbe. Pocket Monitor is an independent implementation; Osmosis is acknowledged as research and inspiration, not copied source code.

Hand and face tracking use Google's MediaPipe models (Apache-2.0); see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

Camera behaviour is also validated against real hardware and captured protocol observations. Please:

- preserve this attribution in derivative protocol documentation;
- link to the relevant public source or reproducible observation;
- not add proprietary DJI materials, camera passwords or redistributable vendor assets to this repository.

## License and trademarks

Pocket Monitor is licensed under [Apache-2.0](LICENSE). "DJI", "Osmo", "Osmo Pocket" and "Mimo" are trademarks of SZ DJI Technology Co., Ltd.; they are used only to identify compatible products and comparison workflows.
