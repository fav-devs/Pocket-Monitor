# Upstream behaviour port, December 2026

This is the triage and port record for the upstream camera changes that the history merge
(`0b352e9`, see [`upstream-sync.md`](upstream-sync.md)) brought in without their behaviour. The
port follows the rules in `upstream-sync.md`: fixes and compatibility (A) are ported, protocol
capabilities behind existing UI (B) are ported, and new user-facing features (C) are listed for
a decision instead of being built.

Upstream code is Apache-2.0. Ported logic and test vectors cite the upstream commit in the
commit message or next to the code.

## Ranges examined

| Repository | Range | Size |
| --- | --- | --- |
| erik-sutton95/OpenPocketCine | `abe7ea2..0b352e9` (2026-09-21 to 2026-11-30) | 731 commits, 504 non-merge. Camera code changed in-repo in `Sources/OpenPocketViewCore` until `4b26435` (2026-10-10, #494) moved it into OpenCine; 52 non-merge commits before that. |
| erik-sutton95/OpenCine | `0128472..cb2c865` (2026-10-10 to 2026-11-30) | `01284724` is the first pin in `opencine-pins.txt` (added by `4b26435`); `cb2c8653` is the pin at `0b352e9`. 1,691 commits, of which 134 non-merge touch `OpenCineDJI`, `OpenCineCameraVocabulary`, `OpenCineMotion`, `OpenCineMedia`, `OpenCineRelay` or `OpenCineCore`. |

Starting point per target:

- **Mobile TypeScript core** (`Apps/Mobile/src/core`) was ported from current OpenCine on
  2026-11-26 (see `Apps/Mobile/src/core/README.md`), so most protocol and rule changes were
  already there. The gaps were in how `NativeCameraSession` and the app use those rules.
- **Native modules** (`Apps/Mobile/modules/pocket-native`) already ACK forward-only and already
  had the hot-path fixes that apply to them. No Kotlin or Swift module changes were needed.
- **Desktop** uses `opc-camera` (Rust UDP session, ACK pump, station provisioning),
  `pm-controller` and the Swift core through the C facade (`OpenPocketCineDesktopFacade`,
  `opc-core-sys`). The watchdog ladder, ACK windows, station role decision and zoom rules come
  from the Swift core. So the pre-extraction Swift fixes were synced from OpenPocketCine
  `4b26435^` for those code paths only. OpenCine was not re-imported wholesale.

## Ported

### A: fixes and compatibility

| What | Upstream | Lands in | Commit here |
| --- | --- | --- | --- |
| Restore the camera's access point (07/48 00, then poll 07/39) before a Camera Wi-Fi connect when a Wi-Fi or Hotspot setup may have left it in station role. The poll ends on `00 00`, or on the same unrecognized `00 xx` twice in a row, up to 15 reads. | OpenCine `f016f39e`, `c9c13b32` | `src/core/ble/stationJoin.ts`, `NativeCameraSession`, `SavedCamera.mayBeInStationRole` (optional), `PairScreen`, `savedCameras` | `b75df9f` |
| Hold session recovery while the app is in the background, and run one held attempt on return without spending the budget. Pocket Monitor keeps its two-attempt budget and its iOS background grace. | OpenCine `726f8a7b`, `f7aa8369` | `CameraSession.holdRecovery` (optional), `NativeCameraSession`, `useBackgroundGrace` | `bea6993` |
| A live camera read (0x02 `0xA0`, `0xA5`, `0x8E` GET) no longer stamps the post-SET watchdog grace, so tracking polls cannot delay a stall repair to about 6 s. | OpenCine `1ef7e001` (OpenPocketCine#639) | `opc-camera` `command.rs`, `session.rs` | `547370e` |
| An unrecognized `00 xx` Wi-Fi role (Pocket 4 Pro answers `00 08`) tries the STA switch once and still needs the `00 01` readback. The access-point restore poll runs after a reset. | OpenCine `98c9038a`, `c9c13b32` | `opc-camera` `station.rs`, `pm-desktop` and `opc-monitor` `station.rs`, Swift `MulticamCommands.swift` (desktop facade) | `2a75ca5` |
| Feed watchdog ladder: one encoder-pause enable, then the UDP rebuild after `enableAnswerWindow` (1.5 s). GOP hold follows the stalled stage. A rejoin may repair again after cooldown. | OpenPocketCine #415 `253636b`, #443 `79e9c2e`, #459 `2155b44` (Swift at `4b26435^`) | Swift `FeedWatchdog.swift` (desktop, through `DesktopWatchdogABI`) | `e2e465d` |
| ACK windows: group 1 merges 0x03 replies and telemetry forward-only on the 16-bit ring. `scanFrames` checks CRCs on slices. Pocket Monitor's `Duml.decode` is kept. | OpenPocketCine #409 `4f95521`, #459 (Swift at `4b26435^`) | Swift `DumlTransport.swift`, `DumlFrame.swift` (desktop ACK pump) | `67ed18b` |
| Auto exposure reads the applied shutter at `cam_expo_param` @20-22 and never falls back to the remembered manual value. | OpenPocketCine #408 `d97f3f5` | Swift `CameraControl.swift`, `CameraStatus.swift` (desktop). The mobile core already had it. | `fc106cd` |
| Nano's well-formed 0/0 first storage block during playback keeps the last positive SD capacity. | OpenPocketCine #453 `194c16c`, OpenCine `fd517668` | Swift `CameraStatus.swift` (desktop). The mobile core already had it. | `fc106cd` |

### B: protocol capabilities behind existing UI

| What | Upstream | Lands in | Commit here |
| --- | --- | --- | --- |
| Pocket 4 Pro zoom ceiling 18x (November 2026 firmware): stops 1/3/6/12/18, lens18x 3906, lens @14 decoded to 4200. Not gated on firmware: older bodies clamp at 12x and the readout shows the lens they report. | OpenCine `c6b0f97e` (OpenPocketCine#645) | Swift `CamFov`, `CameraModel` (desktop zoom stops and SET through the facade); `Tests/Fixtures/camfov-vectors.tsv` from upstream. The mobile vector test's 18x override is dropped because the TS core already had 18x. | `2fc0396` |
| The same ceiling in the desktop controller: the stand-in policy, the body readout clamp, the unknown-body clamp and the trigger and hand zoom ceilings. | follows `c6b0f97e` | `pm-controller` `zoom.rs`, `input.rs`; `opc-ui` lens range | `616431b` |

## Already present or not applicable

| What | Upstream | Status |
| --- | --- | --- |
| Station join: a final verify ends the join | OpenCine `215a21c1` | Present in the mobile core (`StationVerifyFinal`). The desktop has no on-network verify inside its join retry. |
| Stop retrying a Wi-Fi join the operator declined or that cannot succeed | OpenCine `9d1b6677` | Present: mobile retries only on timeout or not-found. |
| Restore the live picture after a long gallery visit (keyframe resend) | OpenCine `e2085d6c` | Present in `src/core/library/resume.ts`. |
| One storage readout cycle and precision | OpenCine `fd517668`, `138e1d6b` | Present in the mobile core. Swift has the 0/0 part (`fc106cd`). |
| Keep head tracking out of FPV, Direction Lock and past the reach | OpenCine `a546246b` | N/A: head tracking is not wired at runtime on mobile or desktop. |
| Luna and motion: ride over replies the camera leaves out | OpenCine `4f9b74b6` | **Partial** (`56586af`, `c4abf59`). The Luna gimbal and motion request builders are ported into `src/core/insta360/luna.ts` with upstream vectors. Luna runs only as a simulated body in demo/web. The live Luna session, including this reply ride-over, is not built; see [`camera-integrations.md`](camera-integrations.md). |
| Swift Wi-Fi return retry on the caller's actor; main-actor hops; snapshot re-mapping only on session change | OpenCine `901c6d03`, `4503d2dd`, `4d5dfee5` | N/A: Apple shell and adapter details. Pocket Monitor native emits each DUML frame to JS. Native coalescing of those events is now built (see the deferred rows below). |
| Keep every camera access point join; skip a needless re-apply | OpenCine `6a8d5698` | Apple `NEHotspotConfiguration` detail. Pocket Monitor's native join is its own; nothing to port to the core. |
| Osmo Action 6 support; gate zoom and focus chrome by body | OpenPocketCine #422 `51aaad2`, #421 `e6a89e6` | Present: the Swift core has Action 6, `usesCapturedLiveEnable` and `liveViewEnableReceiver`. The mobile core has `isAction6` and `supportsZoom`. Non-Pocket bodies get the `[1]` zoom stop. |
| Recording profile in the body's colour names | OpenCine `865f991d` | Adapter-layer fix for OpenCine's shared profile. Pocket Monitor labels colour from its own body tables. |
| Exposure control audit, Luna and Nikon shutter angle, Nikon takeover, Luna stall repair, Luna I-Log clip | OpenCine `74873f76`, `af2bb038`, `c0c04889`, `b247fe4e`, `709f85fe`, `87472332`, `6ea4d28d` | **Partial** (`56586af`, `c4abf59`; see [`camera-integrations.md`](camera-integrations.md)). Built: the exposure capability audit as `src/core/cameras/capabilities.ts`; the Nikon shutter-angle and picker ladders and the takeover/pairing order in `src/core/nikon` and `NikonCameraSession`; the Luna I-Log and exposure request bodies in `src/core/insta360`. Not built: Luna stall repair and the live Luna session. The Pocket parts were already in the mobile core. |
| Diagnostics, Sentry incident tagging, privacy redaction, LUT import and cache, relay secrets, delivery export, shared AppKit and Compose chrome, typed capability and vocabulary refactors | OpenCine `dd2a760c`, `5a204256`, `9ff764fb`, `b7f693af`, `69170cfb`, `b8a49179`, `e21bfdcb`, `4a4b6b1d` and their neighbours | Not ported: upstream's own app infrastructure, which Pocket Monitor implements differently. No camera wire behaviour. |
| Multiview seams and repair (`1b5e10dc`, `de636dd1`, `459f2b1c`, `dbfbed4f`, `c90c8770`, `664ff62d`, `ecbc7405`, `a6043a80`) | OpenCine | **Built** (`72388e9`, `1eae475`; see [`multiview-comparison.md`](multiview-comparison.md)). The rules are ported into `src/core/multicam` (`policy.ts`, `stageMonitor.ts`): camera policy and qualification, resource admission (entries, decoders, bandwidth, network), the foreground repair gate with a 3 s grace, the 45 s path-loss limit ("Shared network unavailable"), address memory for the same camera only, a final duplicate host, the deferred-pairing copy and Close anyway. The host restructuring itself (member link, commissioner seams) is not ported; Pocket Monitor's coordinator keeps its own shape. Phones only; not yet proven on a device. |

## Deferred, then built

The owner asked for these three items to be built. Each row says what was there and what this wave added.

| What | Upstream | Status | Size |
| --- | --- | --- | --- |
| Desktop: continuous native pitch for the Pocket 3 49-byte attitude | OpenCine `f1e46d00` | **Built** (`7c506bd`). `OpcCameraStatus.gimbal_attitude_length` carries the attitude frame length across the facade. `OPC_CAM_GIMBAL_TIMED_TARGET` takes a 4th int (1 = continuous), and the Swift core has `GimbalNativePitchWire`. `pm-controller` `NativePitchWire`: a 49-byte layout sends native pitch up to +/-(180 + 114), placed beside the pitch at Start; every other length keeps the +/-180 wrap with unchanged bytes. Moves and preset recall use it. Upstream's vectors are in `moves.rs` tests. A move whose target is out of reach of the live pitch stops with a message. The native lerp also takes the short way now; before, it added the display delta. Mobile already had the 49-byte wire but used the live pose as the reference. It now uses the pitch at Start (`6d02cea`). `opc-monitor` stays on the wrapped wire. | S-M |
| Desktop: IRAP age in the watchdog snapshot | OpenPocketCine #443/#459 (`secondsSinceLastIrap`) | **Built** (`7c506bd`). `opc-camera` `IrapProbe` finds HEVC IRAP (NAL 16-23) or AVC IDR units in each access unit, and `health.rs` notes the time. `OpcWatchdogSnapshot.seconds_since_last_irap` (-1 = none) feeds `DesktopWatchdogABI`, so the `irapAnsweredLastEnable` rule now runs on the desktop. Phones: the rule was in the TS watchdog but never fed. The native stats now carry `lastIrapAgeMs` on iOS and Android, and `feedTracker` puts it into the snapshot (`b670332`). | S |
| Native per-frame DUML event coalescing | OpenCine `4503d2dd` (spirit) | **Built** (in `4682570`, which also carries other docs rows). iOS `PocketDumlBatcher` and Android `DumlBatcher` gather DUML frames into one `onDumlBatch` event: at most 16 ms, 64 frames or 64 KiB per batch. The first frame on an idle link goes out at once, frame order is kept, and nothing is dropped. Batches flush before state events and on close. In JS, `withDumlBatches` (`src/dumlBatch.ts`) splits each batch back into per-frame `onDuml` calls, so listeners and single events stay as they were. Estimate from the `dumlBatch.test.ts` model: live 86 frames/s gives 60 events/s (30 % fewer), with 9.4 ms mean and 16 ms most added latency; 3x traffic gives 76 % fewer; a 300-frame media list burst gives 9 events. | M |

## C: new user-facing features (not built)

| Feature | Upstream | Notes | Size |
| --- | --- | --- | --- |
| Live streaming over RTMPS from the phone | OpenCine / OpenPocketCine app work (engine at OpenCine `80247e71`) | **Built** (`495f6ea`, `12f450a`, `aa9000d`; see [`live-streaming.md`](live-streaming.md)). OpenCine's own Apache-2.0 RTMP engine, with no third-party RTMP library. iOS: the Swift files, Network.framework TLS, VideoToolbox H.264, AAC and the microphone, fed by the shared video session's frame tap. Swift was not compiled here. Android: a Kotlin port with MediaCodec H.264 drawn on the shared GL thread, AudioRecord AAC, and a TLS socket with SNI and hostname checks. `compileDebugKotlin` is clean and the engine test passes against upstream's FFmpeg capture. Settings › Sharing › Live stream, source This phone: Twitch, YouTube, Facebook, Instagram or a Custom server. The stream key is kept only in secure storage and never logged. The stream ends when the app leaves the screen. Web and desktop: unavailable ("Needs the phone app"). Not yet proven on a device. | L |
| Camera's own livestream (1080p from the camera) | OpenCine `c2970bf8`, `39c6c232` | **Built** (`495f6ea`, `aa9000d`). `src/core/streaming/cameraPublish.ts` runs the Bluetooth sequence, checked against the upstream frame vectors. It joins the shared Wi-Fi network and publishes to the service directly, with no phone relay. The optional `CameraSession.livestream` covers Pocket 3, 4 and 4 Pro (Pocket 3 and 4 marked experimental). It is the Camera source in the same setup: frame rate, bitrate and codec. A shared network and a saved Wi-Fi password are required. Desktop: unavailable. Phones: shown in the web demo with a simulated camera; not yet proven on a body. | M |
| Exposure and white balance presets card | OpenCine `473c5c89`, OpenPocketCine `b804bcb` | **Built** (`9f87ca3`). Phones, web demo and desktop (shared web UI): a Presets row in the exposure panel. Save names the current mode, ISO, ISO limit, shutter, aperture, EV, white balance and tint; a tap recalls; a long-press offers Update and Delete. Up to 12 per camera model, persisted (`pm.cameraPresets.v1`). Recall writes only what differs, in upstream's order, and reports unchanged, skipped and refused values with upstream's copy (`src/core/presets/exposurePreset.ts`). | M |
| Zoom panel: ruler, presets, timed ramp and smooth zoom | OpenCine `f944748e` and the monitor-ui zoom ruler commits | **Built** (`e247d7d`). The zoom dial (hold the zoom chip) already had the per-model ruler (Pocket 4 Pro to 18x), three presets and a preset ramp. Added: smooth hold-to-zoom (Slow, Normal, Fast) and a timed A/B ramp (0.5 to 60 s, A to B or B to A, progress and Stop). Preset taps and ramps use upstream's `NativeProgramZoom` and `MonitorZoomPresets` rules (`src/core/zoom/zoomRamp.ts`). Desktop: `+`, `-` and `0` still zoom in Rust and stop a ramp in flight. | M |
| Looping motion programs with linear zoom | OpenPocketCine #387 `5b7834c` | **Built** (`e82c69e`). Motion Control: Loop Off, Ping-pong or Repeat for 2 to 10 passes or until Stop, and a Zoom track that follows each point's saved zoom linearly (50 ms, distinct lens samples; refused in D-Log2, past the format's longest stop or without a zoom readout). Phones (`NativeCameraSession`), the web demo, and the desktop natively (`pm-controller` `move_loop.rs`, `moves.rs` continued passes). Rules in `src/core/gimbal/loop.ts` and `zoomPath.ts`, see [programmed moves](programmed-moves.md#loops-and-the-zoom-track). | M |
| Level gauges and double-tap world leveling | OpenPocketCine #419 `07384f8` | **Built** (`e42b5c4`). Phones and web demo: LEVEL reads the `0x04/0x05` world attitude (`src/core/gimbal/worldLevel.ts`), with the plumb bubble and "No level data" when stale. Double-tap level (Settings, default Recenter as upstream) makes one timed move to the nearest world target. Desktop: the status ABI now carries the attitude as roll and tilt (`level_roll_hundredth`, `level_tilt_hundredth`, `level_seq`; wave 2, `0aa0a83`), so LEVEL and the bubble work there too. `N` toggles LEVEL. | M |
| Camera-native vertical EV meter | OpenPocketCine #411 `000b31c` | **Present** before this wave: `meteredEv` decode, the EV assist toggle and the movable `evMeter` item. `U` toggles it (`fdc8c0c`). Desktop: the Swift core does not expose `meteredEv` yet, so it falls back to picture stops. | S |
| Long-press focus lock | OpenPocketCine `efc1270` | **Built** (`fdc8c0c`). A long-press on the focus box locks it, and a lock badge appears. To unlock: tap the badge, long-press again or press `B`. Taps elsewhere on the picture no longer move focus. App-side only, with no camera command (upstream works the same way). | S |
| Safe-area guides | OpenCine `4fba5405` | **Present** before this wave: the GUIDES "Safe areas" tab (action/title 90/80 %, custom 50 to 99 %). `O` toggles GUIDES (`fdc8c0c`). | S |
| Zebra threshold above the ceiling (headroom) | OpenCine `aecb190c` | **Built** (`b681588`). Above 100 % the highlight threshold runs up to about 105.6 % (code 255). This is in the TS scope math and menu, the web renderer, the iOS and Android shaders, and desktop `effects.rs`. | S |
| Monitor lock also holds rotation | OpenPocketCine `0426a74` | **Built** (`fdc8c0c`). On phones, the monitor lock holds the current screen orientation through expo-screen-orientation and restores it on unlock. Web and desktop: does not apply. | S |
| Bluetooth remote shutter and volume-key record | OpenPocketCine `38ae03a`, `d84b86b` | **Built** (`495f6ea`, `12f450a`, `aa9000d`). Settings › Input › Bluetooth Remote Shutter. The keys are taken only while the live view is in front with a live camera and the app is in the foreground. They start or stop recording, with a 600 ms debounce, and the system volume stays where it was. iOS: a hidden MPVolumeView pins the volume back, and the volume is restored on release. Swift was not compiled here. Android: the activity's key dispatch plus an active media session. Web and desktop: media keys (play/pause, stop). Not yet proven on a device. | M |
| Apple Watch fixes | OpenPocketCine `a3c1b1e` | Pocket Monitor has no Watch app | n/a unless a Watch app is planned |
| VoiceOver and accessibility pass | OpenPocketCine / OpenCine accessibility commits | Cross-cutting UI work | M |
| Multiview shared-screen refactors | OpenCine Multiview seams (above) | **Rules built** (`72388e9`, `1eae475`). Compared per capability in [`multiview-comparison.md`](multiview-comparison.md). Also added: a "…" options button and battery on every tile, and shared feeds from other phones as Multiview tiles. Desktop Multiview stays demo-only. | L |
| Other cameras: gyro, Nikon, Insta360 Luna | OpenCine integrations | **Partial** (`56586af`, `c4abf59`; compared in [`camera-integrations.md`](camera-integrations.md)). Nikon Z over Wi-Fi (PTP/IP) is built on phones: pairing confirmation, JPEG live view, record and exposure, WB and focus controls, through a new `PocketTcp` native module (Android compiled; iOS not compiled here). Web and desktop show Nikon as unavailable. Luna: protocol core only, plus a simulated body; BLE auth, the Wi-Fi handoff and HEVC demux remain. Gyro: GCSV/status core only; native IMU logging and the UI remain. Capability tables now decide which controls a non-DJI body shows. Not yet proven on a device. | L each |

## Wave 2 (OpenCine cb2c8653..09ac86b4)

### Fixes and camera compatibility

| Area | Upstream | Status | Ours |
| --- | --- | --- | --- |
| Camera roll and tilt to the world level | OpenCine `fafc4fc4` | **Built.** `WorldLevel.gravityFromAngles` and `LevelReading.ingestAngles` (`src/core/gimbal/worldLevel.ts`, upstream `CameraAngleLevelTests` vectors). Nikon: the header's roll and pitch go through the same smoothing, stale and bubble rules instead of a raw readout. Desktop: the status ABI grew `level_roll_hundredth`, `level_tilt_hundredth` and `level_seq` (additive, `OpcCameraStatus` 968 bytes); the Swift core fills them from `0x04/0x05` (`WorldLevel.swift`), and `pm-controller` `level.rs` smooths them into `state.level`. DJI phones keep reading the quaternion directly. | `0aa0a83` |
| Hold reconnect while the camera is still recording | OpenCine `385565c0` | **Built.** `src/core/connection/sessionRecovery.ts`: the two-attempt budget remembers that the camera was rolling at the drop, the overlay says "Connection lost while recording" / "Camera still rolling.", and a spent budget says the camera "may still be recording". Phones (`NativeCameraSession`) and desktop (`ConnectionState.camera_recording` set on a link loss while recording, cleared at live). Not wired: Nikon (no automatic recovery yet) and Multiview tiles (no refusal signal). | `b52a046` |
| Remaining record time in hours | OpenCine `ce74f569` | **Built.** `src/core/media/recordingTime.ts`: 60 minutes and over read "1h25m" like the camera; under an hour keeps our "47m". Phones, web demo and desktop (shared card readout). | `dd4e1bd` |
| Cap the camera-media cache and report what a clear frees | OpenCine `737342c5` | **Built (phones).** `src/core/media/cacheLimit.ts` (20, 30, 40 or 50 GB, default 40): oldest files go first, partial downloads are kept. Settings › Storage › Cache Limit; the clear reports the space freed or "Nothing to remove.". Web and desktop: not shown (no phone media cache). | `08a70a3` |
| Classify the camera link from measured card reads | OpenCine `a6b02f38` | **Partly built.** `src/core/media/linkSpeed.ts` (upstream classes and labels); phones time each card download and Settings › Connection shows "Card read" (with the session peak) while live. Not built: upstream's Test Link Speed button and a desktop readout. | `6295881` |
| Luna Pro and per-body Luna names | OpenCine `d547ac5c`, `7d54e830`, `cfd87ef0` | **Built (core).** `src/core/insta360/lunaModel.ts`: Luna Ultra and the untested Luna Pro, matched without case, spacing or the Insta360 prefix; other cameras and unknown Luna variants are refused by name. The device-information read names any camera. The Ultra's zoom stops follow its profile (1, 2, 3, 6, 15x; telephoto at 3x). No Luna session connects yet, so there is no `insta360-luna-pro` model id. | `6c05181` |
| 50p and 60p conform targets | OpenCine `e9bd4d6a` (conform half) | **Built.** `src/core/media/conform.ts`: a 100p or 120p clip also conforms to 60, 50 and 48 fps (phones and web); the desktop core adds 48, 50, 59.94 and 60 and the Rust readers take up to 16 targets. The 1.25x desqueeze half came with `d7117d65`. | `a905cf9` |
| Live session declares its optical zoom stops | OpenCine `d9c1a15c` | **Present.** `ZoomState.opticalMax` per body (Pocket 4 Pro 3x) already drives the optical/digital split. | n/a |
| Never claim standby while the take is unknown | OpenCine `1aca03fd` (rule only; the rest is Mac toolbar) | **Present.** The live view shows no state word at standby (timecode only), so an unknown take never reads STBY. | n/a |

**Reviewed, not ported, with the reason:**

- `90643795` relay wire revision and the host's look for viewers: the watcher feed is Pocket
  Monitor's own wire, not upstream's relay framing. Sending the host's LUT to watchers is a
  feature to decide.
- `13ee5e13` Low Power sheds scopes: Pocket Monitor has no device-thermal scope cadence to extend.
- `93cd59ac`, `80f81b97` playback unavailable reason: our sources already fail with their own
  copy (download or file errors); there is no source that cannot share files over a connection.
- `86762922` HDMI capture recovery and rate matching: Apple UVC capture; Pocket Monitor has no
  HDMI or UVC capture source.
- `b59ab481` same-class sizes in the format picker: DJI bodies offer one size per class; the
  Nikon picker is the Nikon rows' work.
- `3cb83397` nothing under the share popup takes a touch: an iOS SwiftUI accessibility fix in
  upstream's playback host.
- `7db2230c` revoke monitor work before interface lock changes: a hook on upstream's
  `MonitorOperatorSessionModel`, which has no counterpart here.
- `3c0c1c2a` age out quiet sightings, reconnect last cameras: Multiview rows.
- Nikon (Nikon rows): `d0e5070e` `03d9fb80` `6977d92c` `88308547` `f48c820b` `785d721a`
  `0fbe06f5` `0c0308d1` `d785a0ac` `a26446e8` `db1bebbc` `468bdb64` `5d24b2a8` `0bb9c5df`
  `d39f1d35` `24c146a0` `ad29ffa4` `515ae5c4` `5f7db8af` `bd925ca8` `8767b68b` `7a9da008`
  `17aa755d` `93e7399d` `41f72404` `59ad40d1` `0791da4e` `871780a6` `2a948ef0` `ebc233b6`
  `a2b6578b` `0b871fa2` `388d8dd4` `dff1a2a7` `abb352e3` `9e38cc0f` `c3bb4402` `802f21f8`
  `71bd3bdd` `dc6d5de7` `e34b1177` `8bf4c8b2` `057043dc` `dc068b64`.
- Multiview and timecode jam (Multiview rows): `e5623d16` `cd1749f7` `fede2839` `6b04e344`
  `7d57c73a` `de3c4ba3`.
- Reference frames and the LUT split divider (ported, see the reference rows below): `27326326` `14bcd13c` `a7f9c8d0`
  `e7e957b9` `46569a8f` `8eab3d11` `a0285276` `7fe00411` `a47b07d0` `b92f4575` `6259d5ca`
  `3ee6cfec` `266627f9` `1fde95bc` `cc2e97eb` `1a8d2290` `5d37e9f1` `295b8534` `cc8fd43d`
  `b6c30f9a` `9aeab267`.
- Mac dock, module windows, tabs, toolbar, scroll wheel, Mac network pairing and the virtual
  webcam (upstream's Mac shell; Pocket Monitor's desktop is the Tauri app): `d24ef798` `ad051bdd`
  `d46499d2` `80beb12a` `7b186303` `d2168270` `16ea7ffb` `c703aadc` `733ecf30` `0dc7cdc9`
  `e73461ff` `a1e93a83` `7107d404` `4fbc1cb2` `6ff1c152` `d7dde02b` `653f3e1e` `02a462e1`
  `136bdf79` `1ef50a52` `243d441f` `20d62c09` `a3c91e1d` `a8835e6c` `7a7e5692` `58612850`
  `b70babee` `1fdac55d` `e5fa1b11` `e51abccd` `0de0394f` `c66e95da` `1aca03fd` `8a56a495`
  `2b6c2474` `f57e375d` `953a1ae8` `77809728` `947ba9d8` `7ec4d1ed` `e1c87792` `fbaadc91`
  `d63d584d` `2c242ec6` `488962ed` `fcfb115d` `b3ab99f7` `24c2419c` `0a674609` `5bc0978e`
  `50b7cbb1` `5ba856e5` `001fb68d` `fff38291` `96d192f5` `04678ffd` `25663139` `3ea379e6`
  `d106645a` `53876cdc` `d97db399` `3136fce5` `359caff9` `0bc20c41` `16ee0c86` `3c5075dd`
  `b9a37a4b` `42c35edd` `463dbb3c` `1d15adb9` `29738769` `4890b8d4` `503c944e` `72bf9336`
  `5b4aef85` `4e91f400`.
- String Catalogs and app languages: `4ae3cfa4` `96722031` `44d25a69` `ad4cd9a8` `510ce885`
  `86134364` `fc2b35a4` `493c57a4` `c65bc7f1` `31f2dbe0` `45930ef1` `2a034623` `516363e4`
  `9514ecac` `f5ce16a1` `94b9b272` `5550b33b` `a5baae61`.
- CI, build, pins and style: `b5b5fc30` `d868a0fe` `13636f5c` `fe790e58` `36fab84d` `ba476701`
  `05ff0bf8` `373af63e` `1c3a64f7` `4dff26c3` `4060ed5e` `c9aeeb41` `eece4730`.
- Upstream-only tests: `2cf116c7` `3f306027` `c77c0830` `861e49df` `c1aeae59` `88848428`
  `796009c4`.
- API snapshot chores: `bf61ba5e` `8593605e` `ebe0cb51` `33e8918e` `2c8e41ce` `cd3f70f8`
  `8e2a31ae` `72d8a531` `12ff3173` `d4a7aed0` `8cef28d0` `8dfc4500` `c5884142` `a37f604b`
  `3c4e2b4f` `c6a1e072` `7d5789b6` `196667ed` `d2bd528f` `ecd2ce0b` `70c6408d` `8e559523`
  `d9326320` `7edd520d` `d0f2cb56` `4731195c` `1a2a96e6`.
- New features rather than fixes (C items, left to their own wave-2 rows or a later decision):
  `684d302a` timelapse assembler, `09e3083c` photo review, `f0df5a37` cameras page, `47d9072b`
  gallery filters, `eadd4afa` window-picked layout, `c8f5c007` values band size, `321eba15`
  tether scope, `f1209f86` readout tile switches, `432e3258` monitor presets, `b53a44ad` and
  `e20d1ad1` vocabulary, `d7117d65` frame guide pack, `d73d8de9` tint pad Reset, `e88fa6c9`
  privacy text, `7f319983` peaking in percent, `045f2cb6` and `6bf3befb` rotation, `0c0ad8ba`
  docs, `b19e0f40` tray switches, `097f1818` scope calibration, `72664549` settings docs,
  `fbf9d4d8`, `ab80fddb`, `afa49d25` and `ce439552` refusal notices, `0f2eee22` false colour and
  zebra, `00d623ef` recording border, `c401d6dc` and `7fbbc54f` focus panel, `ba3d34de` hooks.

### Nikon

Behaviour and rules ported into `Apps/Mobile/src/core/nikon` with upstream's vectors
(`fixtures/*.tsv`), not upstream's SwiftUI or Compose views. What is built per platform and the
device checklist are in [`camera-integrations.md`](camera-integrations.md#wave-2-the-bodys-own-settings-opencine-cb2c865309ac86b4).
None of it has run on a camera.

| Area | Upstream | Status | Ours |
| --- | --- | --- | --- |
| Shared notices: refused changes, greyed controls, why a camera will not record, notice severity, toggled two-value settings | OpenCine `ab80fddb`, `afa49d25`, `e20d1ad1`, `b53a44ad` | **Built (generic).** `src/core/cameras/notices.ts` with upstream's control and record notice vectors; any camera can use it. | `04bc485` |
| Greyed control shows why; REC reason and notice colour | OpenCine `ce439552`, `fbf9d4d8` | **Partly built.** Greyed body rows carry their reason as a hint line under them (ours: no tap needed); the record block shows as a warning in the Camera tab and a notice. REC itself is not dimmed. | `3d5a7d8` |
| Older Z bodies, the Z5IIC, version 1.0 header | OpenCine `f48c820b` | **Built.** Body tokens, USB marks, gen-1 operation fallback, the 512-byte header at its own offsets. | `04bc485` |
| Lens line, lens ID swap | OpenCine `0fbe06f5`, `785d721a` | **Built.** Camera tab Lens row; a swap gives one notice. | `04bc485`, `3d5a7d8` |
| Focus pull PULL/SEQ, owner-bound focus rack | OpenCine `2a948ef0`, `8bf4c8b2`, `71bd3bdd` | **Built.** Camera › Focus tools; marks come from the last focus point (ours) rather than a marking mode. `057043dc` and `dc068b64` (removed diagnostics, docs spacing) need nothing. | `04bc485`, `3d5a7d8` |
| Focus stacking and the body's focus shift | OpenCine `88308547` | **Built.** Camera › Stack & interval. | `04bc485`, `3d5a7d8` |
| Focus punch, power zoom, Hi-Res Zoom | OpenCine `0791da4e`, `59ad40d1` | **Built.** Punch row, exit before a take; `zoomBy` drives a power-zoom lens. | `04bc485`, `3d5a7d8` |
| Interval sequences with Bulb and Time | OpenCine `6977d92c` | **Built; Bulb/Time held to the demo** until a body proves the open/close pair. | `04bc485`, `3d5a7d8` |
| Timecode settings | OpenCine `0c0308d1` | **Built.** Camera › Timecode. The Multiview jam's Nikon side (`jamTimecode`) is built; its `setTimecode` hook follows the shared contract. | `04bc485`, `3d5a7d8` |
| Video card slot, remaining record time | OpenCine `5d24b2a8`, `0bb9c5df` | **Built.** | `04bc485`, `3d5a7d8` |
| Picture Control names | OpenCine `468bdb64`, `d785a0ac` | **Built.** `db1bebbc` and `a26446e8` (Android wire) are not needed: one TS session serves both phones. | `04bc485`, `3d5a7d8` |
| EV in photo and video, ISO list per codec, greyed movie aperture, Mode / MODE / R3D ISO | OpenCine `41f72404`, `93e7399d`, `d39f1d35`, `871780a6` | **Built** in the Exposure panel, except the per-codec ISO list (rules only; the drum keeps the picker ladder). | `04bc485`, `3d5a7d8` |
| Slow-motion labels and exact sizes | OpenCine `24c146a0` | **Built.** The format sheet lists the body's own sizes and codecs. | `04bc485`, `3d5a7d8` |
| N-RAW / R3D as cards that cannot play, deletion counts | OpenCine `ebc233b6`, `802f21f8` | **Rules only.** Nikon card media is not built yet. | `04bc485` |
| Movie AF settings and touch style, refused AF notice | OpenCine `abb352e3`, `388d8dd4` | **Built.** Focus tools rows. | `04bc485`, `3d5a7d8` |
| Write refusals, Remote Mode | OpenCine `9e38cc0f`, `dff1a2a7` | **Built (refusals).** The Remote Mode words and dial tables are ported; no offer UI yet. `dff1a2a7` (a lock around the hold) has no counterpart in single-threaded JS. | `04bc485`, `3d5a7d8` |
| Why the camera refused to record | OpenCine `a2b6578b` | **Built.** The prohibition read after a refused start; MovieRecordInterrupted names a slow card. | `04bc485`, `3d5a7d8` |
| Capability scan, connect failures with the cause first | OpenCine `515ae5c4`, `5f7db8af`, `03d9fb80`, `d0e5070e` | **Built.** Settings › Support › Diagnostic options (live Nikon only); connect errors lead with the cause. | `04bc485`, `3d5a7d8` |
| Live-view entry order, tuning per transport, paced event polls | OpenCine `7a9da008`, `bd925ca8` | **Built** in the session (one TS path for Android and iOS). | `3d5a7d8` |
| Access_Denied 0x200F, Store_Not_Available 0x2013 | OpenCine `c3bb4402` | **Built.** | `04bc485` |
| Nikon reference material never committed | OpenCine `8767b68b` | **Followed.** Stated in `camera-integrations.md`. | this commit |
| Not ported | OpenCine `17aa755d` (ours already shows the pairing code in the connect step), `ad29ffa4` (a docs citation for WB fine-tune, which is not built), `e34b1177` and `dc6d5de7` (Android media release; no Nikon media here), `0b871fa2` (an upstream test) | n/a | n/a |

### Reference frames and the LUT split

Behaviour ported, not upstream's SwiftUI or Compose views. Rules and copy (Apache-2.0, OpenCine
`MonitorReference*`) are in `Apps/Mobile/src/core/reference/` with upstream's
`reference-copy.tsv`; how the pieces fit is in `Apps/Mobile/AGENTS.md`.

| Area | Upstream | Status | Ours |
| --- | --- | --- | --- |
| Continuity reference: Blend, Split, independent Split opacity, control fixes | OpenCine `b6c30f9a`, `295b8534`, `cc8fd43d` | **Built.** Blend 50 % and Split 100 % by default, kept apart; divider 0..1 with a 44 pt band; aspect must match within 1.5 % (an unknown live aspect never matches); the reference is a clean picture. Phones, web demo and desktop. Pocket Monitor keeps four references (newest first, one active) and asks before the oldest goes; `visible` is not saved, so each launch starts with the overlay off. | `ff13a34` |
| REF capture and A/B blink | OpenCine `27326326` | **Built.** Movable **REF** item (`reference` in the live layout): tap saves the first reference, then shows or hides it; hold opens the inspector. Blink 0.1–10 s in tenths, starting on the reference. Desktop and browser key `D` (Rust `UiAction::ToggleReference`). | `ff13a34` |
| One copy table | OpenCine `1fde95bc`, `e7e957b9` | **Built.** `REFERENCE_COPY` checked against the fixture; Clear, Clear all and the replace line are Pocket Monitor's own rows. | `ff13a34` |
| Opt-in capture, inspector taps off the picture, picture tap closes, live divider | OpenCine `266627f9`, `3ee6cfec`, `cc2e97eb`, `7fe00411`, `8eab3d11`, `46569a8f` | **Built as behaviour.** Nothing is captured without a tap or key; the inspector is one docked card that closes the other live panels; a tap on the picture closes it without focusing; the divider takes drags only on its band. Playback's "Use as reference" is greyed while playing. | `ff13a34` |
| Paused playback reference, arming | OpenCine `b92f4575`, `5d37e9f1`, `a0285276`, `6259d5ca`, `1a8d2290` | **Built as behaviour.** Saving from a paused clip shows the reference on the live view. Phones grab the frame with `PocketEdit.grabFrame` and encode JPEG in TS; a browser clip draws its `<video>`; the desktop renders the player's frame clean. | `ff13a34` |
| Reference docs and UI-test captures | OpenCine `a47b07d0`, `a7f9c8d0`, `9aeab267` | **Docs ported** (`Apps/Mobile/AGENTS.md`, README). Upstream's XCUITest capture has no counterpart; screenshots are taken from the web build. | this commit |
| Draggable LUT split divider | OpenCine `14bcd13c` | **Built.** `src/core/monitor/lutSplit.ts` (0.05..0.95, centred by default). Phones and browser gain the split (Assists › LUT › Split top / Split right, Divider); desktop's shader reads the boundary (`GradeOptions::split_at`, `splitAt` in the effects). Handle on the live picture, 44 pt band. | `ff13a34` |
| API snapshots | OpenCine `72d8a531`, `8e2a31ae` | Not applicable (upstream's Swift API baselines). | n/a |
| Live picture TURN override | OpenCine `6bf3befb` | **Not ported.** It needs a live rotation in three renderers plus focus and zoom mapping; we keep the rotation hold (`fdc8c0c`). The quarter-turn maths for the split is in `splitRect`. | n/a |
| Playback ROT | OpenCine `045f2cb6`, `796009c4`, `0c0ad8ba` | **Not ported.** The clip editor's Rotate already turns a clip; a playback-only ROT chip is left to a later decision. | n/a |
| Touch AF and rotation lock tray switches | OpenCine `b19e0f40` | Another wave-2 area (live tray switches). | n/a |

### Multiview

Rules ported into `Apps/Mobile/src/core/multicam` with upstream's vectors; the UI is ours. Choices
per capability are in [`multiview-comparison.md`](multiview-comparison.md#wave-2-opencine-cb2c865309ac86b4).
Not yet proven on a device.

| Area | Upstream | Status | Ours |
| --- | --- | --- | --- |
| Layouts, layout picker, drag to reorder, tile letters | OpenCine `de3c4ba3` (and OpenPocketCine `7bc794d` tests) | **Built.** `stageLayout.ts`: Center stage, Side by side, 2 × 2, 3 × 2 (past four slots), 4 × 2 (past six); choosing keeps every camera shown; drag swaps positions. Layout sheet from the rail; long press and drag on a tile; Move earlier / later for screen readers. Phones keep four slots (Center, Side, 2 × 2); web and desktop demo have eight (all five). | `38e5552` |
| Guides, false colour and audio meters on every tile | OpenCine `7d57c73a` | **Built.** Per-tile Guides and Audio meter toggles beside the existing looks, and Every tile switches (LUT, Guides, False Color, Audio meters; mixed reads "Some"). This also builds the all-tiles LUT switch deferred in wave 1. Phones, web and desktop demo. | `38e5552` |
| Frame guide pack | OpenCine `d7117d65` | **Built.** Opacity, matte opacity, frame scale, 3:2, Custom ratio, the taking frame solid and others dashed, the badge, 4x4 grid, 1.25x desqueeze, SMPTE 93/90 safe areas with a one-time move (`MonitorGuideStyle` and safe-area vectors). Live View and Multiview tiles; phones, web and desktop. | `dd90f6a` |
| Timecode jam: plan, run, verification, TC tool, panel | OpenCine `6b04e344`, `cd1749f7`, `e5623d16`, `fede2839` | **Built.** `timecodeJam.ts` against upstream's `multicam-timecode-jam.tsv`; TC rail button and Timecode sheet. `CameraController.setTimecode` is optional: no DJI write exists in our protocol layer or upstream, so DJI tiles read "Can't set timecode" and nothing is sent. Demo cameras simulate the jam (demo Nano: no timecode). Unlike upstream, TC shows whenever a camera is on stage and the sheet says which cannot jam. | `38e5552` |
| Age out quiet sightings, reconnect last cameras | OpenCine `3c0c1c2a` | **Built.** `sightings.ts`: 20 s lifetime on the reader's clock; the phone scan re-reports a camera every 2 s. Add sheet row "Reconnect last cameras · N cameras found"; remembered slot when free, else the first free tile in the operator's order. | `38e5552` |
| Catalog key for the Multiview audio label | OpenCine `44d25a69` | **Not applicable.** A Swift String Catalog key; our copy is in TS. | n/a |
| TC availability tests offer guides beside TC | OpenCine `3f306027`, `c77c0830` | **Not ported.** Upstream-only tests of its tool list; our TC button does not depend on which tools are offered. | n/a |

### OpenPocketCine 0b352e99..origin/main

- Osmo Pocket 2 protocol survey (`8258150`, `2b7830d`, `f7ca84d`,
  `67a7dbb`, `98f743b`, `5f677ec`, `cf25066`, `0d7325c`, `c897dc5`, `1cea56c`, `af4b4f4`): docs
  only, no code. What Pocket 2 support would take is in
  [`camera-integrations.md`](camera-integrations.md#osmo-pocket-2-protocol-survey-only-not-built).
- `483f756` and `b70f780` (tests for the conform targets and 1.25x desqueeze): covered by
  `a905cf9` and `d7117d65`'s row.
- The rest are Mac module shell (`63ca8f9`, `39ff286`, `234c936`, `b4f0177`, `afb7617`, `e0ef437`,
  `5fdbe5e`, `59f2811`, `26eb222`), reference frames (`b5f4d5e`, `c2d434b`, `3a176ff`, `35e0a2f`,
  `b64df1d`, `cf19951`), Multiview tests (`7bc794d`), docs (`120c4d2`, `8c44122`) and pins or
  build bumps.

## How far the port got

- **OpenPocketCine:** complete to `0b352e9` for camera behaviour that Pocket Monitor carries.
  All 52 pre-extraction commits (`abe7ea2..4b26435^`) were reviewed. Their in-repo Swift core
  fixes on desktop code paths are ported (watchdog, transport, applied shutter, Nano storage).
  The rest are UI, C items or Android/iOS shell work. After `4b26435`, upstream's camera
  behaviour lives in OpenCine.
- **OpenCine:** reviewed to `cb2c865` (2026-11-30). A and B items are ported or present. The three
  deferred items above are now built as well.
- **Not compiled here:** the Swift changes (`2a75ca5`, `e2e465d`, `67ed18b`, `fc106cd`,
  `2fc0396`, `7c506bd`, and the iOS native module in `b670332` and `4682570`). There is no Swift toolchain in this environment, so they were reviewed by hand.
  `opc-camera`, `pm-controller` and `opc-monitor` were built and tested without the Swift
  library, using the `opc_core_linked` stand-ins.

## Needs a physical camera

- Pocket 4 / 4 Pro `00 08` role: Wi-Fi and Hotspot setups (desktop), and the access-point
  restore before a Camera Wi-Fi connect (mobile and desktop).
- Background recovery hold on Android: leave the app during a dropout, then come back.
- Desktop watchdog ladder: one enable, then a rebuild after 1.5 s on an encoder pause.
- Applied shutter readout in Auto, on the desktop.
- 18x zoom on a Pocket 4 Pro with the November 2026 firmware, and the 12x clamp on older
  firmware (mobile and desktop).
- Pocket 3 (49-byte attitude): a desktop take and a preset recall that cross native pitch
  +/-180. The phones do the same through a motion program.
- Desktop and phone watchdog: on an encoder pause, an enable that brings an IRAP back should
  stop the ladder before the UDP rebuild.
- Phone DUML batches on iOS and Android: live status, tracking, the media list and SET replies
  arrive in order and on time.
- Exposure presets: recall from Auto into M and back on a body, and the skipped or refused
  report when a value is outside the current format.
- Zoom panel: smooth zoom speeds and the timed A/B ramp on a body (phones and desktop).
- Looping moves: ping-pong without a stop at the turnaround, repeat back through A, and the
  zoom track's lens samples during a take (phones and desktop).
