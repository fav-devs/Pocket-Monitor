# Upstream sync

Pocket Monitor shares history with [OpenPocketCine](https://github.com/erik-sutton95/OpenPocketCine).
Upstream is a Swift iOS and Android app, and Pocket Monitor rebuilt its apps in Expo / React Native
(`Apps/Mobile`) and Tauri (`Apps/Desktop`), so a sync has two parts:

1. **Merge the history.** `git merge upstream/main`, so the fork is never "N commits behind" and
   each merge only carries new upstream commits. Conflicts resolve to Pocket Monitor's tree:
   - files Pocket Monitor deleted stay deleted (`ios/`, `Apps/Android`, `handbook/`, upstream's
     release, store and Android scripts and CI);
   - files upstream adds under those paths, or for its own apps, are not added;
   - shared files (`Sources/OpenPocketViewCore`, `Tests`, `Package.swift`, docs, repository
     files) keep Pocket Monitor's version. Their behaviour changes come in through part 2.
2. **Port the behaviour.** Upstream changes to camera behaviour are carried into this
   repository's own code, per the table below. Upstream UI is not copied.

The history merge says nothing about what has been ported. The tables below track the two
separately.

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

## History merged

| Repository | Commit | Date |
| --- | --- | --- |
| erik-sutton95/OpenPocketCine | `0b352e99d9bb318f2389aaaeff095b684c9b71ea` | 2026-12-08 |

## Behaviour ported

| Repository | Commit | Date | Notes |
| --- | --- | --- | --- |
| erik-sutton95/OpenPocketCine | `0b352e99d9bb318f2389aaaeff095b684c9b71ea` | 2026-11-30 | Port of 2026-12-08 (`docs/upstream-port-2026-12.md`). Camera behaviour after `4b26435` lives in OpenCine. |
| erik-sutton95/OpenCine | `cb2c8653cdbe084fab6d3dd41fa4c36b7a3715d2` | 2026-11-30 | The pin at `0b352e9`, reviewed from the first pin `01284724`. A and B are ported or present, except three deferred items, and C is listed for a decision (`docs/upstream-port-2026-12.md`). |

Each sync updates both tables and adds a line to the log below.

## Log

- 2026-09-22: `7c140d7` synced the Swift core (`Sources/OpenPocketViewCore`, `Tests`) with upstream.
- 2026-12-08: merged upstream history up to `0b352e9` with Pocket Monitor's tree kept (`git merge -s ours`). Behaviour after `abe7ea2` not yet ported.
- 2026-12-08: ported behaviour from OpenPocketCine `abe7ea2..0b352e9` and OpenCine `01284724..cb2c865`: commits `b75df9f`, `bea6993`, `547370e`, `2a75ca5`, `e2e465d`, `67ed18b`, `fc106cd`, `2fc0396` and `616431b`. Triage, deferred items and the C list are in `docs/upstream-port-2026-12.md`. The Swift changes were not compiled here.
- 2026-12-12: wave 2, fixes and camera compatibility from OpenCine `cb2c8653..09ac86b4`: ported `fafc4fc4`, `385565c0`, `ce74f569`, `737342c5`, `a6b02f38` (part), `d547ac5c`, `7d54e830`, `cfd87ef0` and the conform half of `e9bd4d6a` (our `0aa0a83`, `b52a046`, `dd4e1bd`, `08a70a3`, `6295881`, `6c05181`, `a905cf9`); `d9c1a15c` and the standby rule of `1aca03fd` were already present. OpenPocketCine `0b352e99..origin/main` adds only the Pocket 2 protocol survey (`8258150..1cea56c`, `af4b4f4`), recorded in `docs/camera-integrations.md`. The OpenCine behaviour row stays at `cb2c865` until the other wave-2 areas and the C features are settled; skipped hashes and reasons are under "Wave 2" in `docs/upstream-port-2026-12.md`. Swift changes were not compiled here.
- 2026-12-12: wave 2, Multiview from OpenCine `cb2c8653..09ac86b4`: ported `de3c4ba3`, `7d57c73a`, `d7117d65`, `6b04e344`, `cd1749f7`, `e5623d16`, `fede2839` and `3c0c1c2a` (our `dd90f6a`, `38e5552`); `44d25a69` (a Swift catalog key) and the upstream-only tests `3f306027` and `c77c0830` were skipped. DJI has no timecode write, so the jam runs only on demo cameras for now. Choices are in `docs/multiview-comparison.md`.
