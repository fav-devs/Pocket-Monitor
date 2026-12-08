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
| erik-sutton95/OpenPocketCine | `abe7ea2499c05a368114468387afb62bbfdbb439` | 2026-09-21 | Swift core sync `7c140d7`. Everything after this up to the merged commit above is still to port. |
| erik-sutton95/OpenCine | — | — | Not ported yet. Start from the OpenCine commit that upstream pinned at the OpenPocketCine commit above, or from its first pin if there was none. |

Each sync updates both tables and adds a line to the log below.

## Log

- 2026-09-22: `7c140d7` synced the Swift core (`Sources/OpenPocketViewCore`, `Tests`) with upstream.
- 2026-12-08: merged upstream history up to `0b352e9` with Pocket Monitor's tree kept (`git merge -s ours`). Behaviour after `abe7ea2` not yet ported.
