# Upstream sync

Pocket Monitor shares history with [OpenPocketCine](https://github.com/erik-sutton95/OpenPocketCine),
but it is not merged with `git merge`. Upstream is a Swift iOS and Android app, and Pocket Monitor
rebuilt its apps in Expo / React Native (`Apps/Mobile`) and Tauri (`Apps/Desktop`). A sync is
therefore a **port**: upstream changes to camera behaviour are carried into this repository's own
code. Upstream UI is not copied.

Since late 2026 upstream keeps most of its camera code in the
[OpenCine](https://github.com/erik-sutton95/OpenCine) package, pinned from upstream's
`opencine-pins.txt`: `OpenCineDJI` (protocol, wire, session, status), `OpenCineMedia`,
`OpenCineMotion`, `OpenCineRelay` and `OpenCineCore`. A sync reads both repositories.

## Where changes land

| Upstream | Pocket Monitor |
| --- | --- |
| Protocol, commands, status decode, session and watchdog rules (`OpenCineDJI`, `Sources/OpenPocketViewCore`) | `Apps/Mobile/src/core` (TypeScript, with tests), `Sources/OpenPocketViewCore` (Swift core used by the desktop facade), `Apps/Desktop/crates/pm-controller` where the desktop has its own copy |
| Hot path: UDP transport, ACK pump, depacketizing, decode | `Apps/Mobile/modules/pocket-native` (Swift / Kotlin), `Apps/Desktop` crates |
| Media math, motion, relay wire (`OpenCineMedia`, `OpenCineMotion`, `OpenCineRelay`) | The matching `src/core` modules and Rust crates |
| New camera models, firmware quirks, bug fixes | Wherever the behaviour lives here |
| New user-facing features | Listed in the sync report for a decision; not built by the sync |

Keep the Pocket Monitor-only behaviour that earlier syncs kept: the Pocket 3 playback-entry frame,
the split media-store decoder and the false-colour cube (see `docs/desktop-parity-audit.md`).

## Last synced

| Repository | Commit | Date | Notes |
| --- | --- | --- | --- |
| erik-sutton95/OpenPocketCine | `abe7ea2499c05a368114468387afb62bbfdbb439` | 2026-09-21 | Swift core sync `7c140d7` |
| erik-sutton95/OpenCine | — | — | Not synced yet. Start from the OpenCine commit that upstream pinned at the OpenPocketCine baseline above, or from its first pin if there was none. |

Each sync updates this table and adds a line to the log below.

## Log

- 2026-09-22: `7c140d7` synced the Swift core (`Sources/OpenPocketViewCore`, `Tests`) with upstream.
