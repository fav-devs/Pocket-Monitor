# pocket-native

Local Expo module (Expo Modules 2.0 macro API, SDK 58) that owns Pocket Monitor's camera I/O:
Bluetooth LE, camera Wi-Fi join, the UDP datalink with its 40 Hz ACK pump, video reassembly,
gamepad input and AirPods head motion. The JS ⇄ native contract is [`src/types.ts`](src/types.ts);
`src/native.ts` resolves each module with `requireOptionalNativeModule` (null on web / Expo Go).

Protocol policy (command building, reply parsing, status decode, watchdog, enable-once) stays in
`src/core`. Native code owns only the hot path: sockets, framing, ACK windows, depacketizing.

| JS name | iOS class | Android class | Files |
| --- | --- | --- | --- |
| `PocketBluetooth` | `PocketBluetoothModule` | `bluetooth.PocketBluetoothModule` | `ios/Bluetooth`, `android/.../bluetooth` |
| `PocketWifi` | `PocketWifiModule` | `wifi.PocketWifiModule` | `ios/Wifi`, `android/.../wifi` |
| `PocketDatalink` | `PocketDatalinkModule` | `datalink.PocketDatalinkModule` | `ios/Datalink`, `android/.../datalink` |
| `PocketVideo` | `PocketVideoModule` | `video.PocketVideoModule` | `ios/Video`, `android/.../video` (video owner) |
| `PocketGamepad` | `PocketGamepadModule` | `gamepad.PocketGamepadModule` | `ios/Gamepad`, `android/.../gamepad` |
| `PocketHeadMotion` | `PocketHeadMotionModule` | `headmotion.PocketHeadMotionModule` | `ios/HeadMotion`, `android/.../headmotion` |
| `PocketHands` | `PocketHandsModule` | `hands.PocketHandsModule` | `ios/Hands`, `android/.../hands`, `android/src/main/assets/pocket-hands` |
| `PocketEdit` | `PocketEditModule` | `edit.PocketEditModule` | `ios/Edit`, `android/.../edit` (face model in `assets/pocket-hands`) |
| `PocketHandoff` | `PocketHandoffModule` | `handoff.PocketHandoffModule` | `ios/Handoff`, `android/.../handoff` (hand-off to AI Cut, `docs/clip-metadata.md` §6) |

Event names are the full contract names (`onAdvert`, `onDuml`, …), set explicitly with
`@Event("onX")` because the macros would otherwise strip the `on` prefix.

## Connection spine

BLE → SoftAP → UDP datalink → live view (`CONTEXT.md` "Spine").

### PocketBluetooth

- Scan: unfiltered by default (`startScan(null)`), duplicates on — Pocket 3 omits manufacturer
  data and the first advert is often nameless. Adverts are forwarded on change, else ~1 Hz per
  device. `manufacturerData` is raw, company id first (little-endian), for `src/core` BleAdvert
  decode. iOS also surfaces peripherals iOS already holds for the service filter (or `FFF0`),
  with `rssi: 127` ("unknown").
- Connect: GATT (Android: `TRANSPORT_LE`, `requestMtu(512)` then discovery with a 1.5 s fallback),
  find `service`, enable notify (+ CCCD) on each `notifyCharacteristics` entry one at a time, wait
  for every CCCD callback (a missing or failed CCCD does not hang), then, unless
  `armPairing: false`, write the DJI app-pairing arm `[01 00]` with response to
  `notifyCharacteristics[0]` (fff4). The promise resolves after that write; 10 s deadline.
  DJI UUIDs: service `0000FFF0-…`, notify `FFF4`, write `FFF5` (`src/core/status/cameraModel.ts`).
- Write: queued per link. Without-response writes are paced 120 ms apart (back-to-back fff5 writes
  drop); with-response writes resolve on the write callback.
- UUIDs in events are always full 128-bit upper-case. Inputs accept `FFF4`, `0000FFF4` or full.
- Notifications are forwarded raw; DUML reassembly is `src/core/duml/assembler.ts`.
- Ids: iOS peripheral UUID, Android MAC.

### PocketWifi

- iOS: `NEHotspotConfiguration` (`joinOnce` honoured). Skips `apply` when already on the SSID with a
  `192.168.2.x` address (re-applying prompts "Wants to Join" again). `apply` success is *not*
  association, so `joined` waits for a `192.168.2.2…254` address or the target SSID. A wrong
  passphrase also returns `apply` success and then never associates: that surfaces as `timeout`.
  Error mapping: userDenied → `user-denied`, invalidSSID(Prefix) → `not-found`,
  invalidWPA/WEPPassphrase → `wrong-password`, alreadyAssociated → `already-associated`,
  pending / no answer → `timeout`, anything else → `failed`.
- Android (API 29+): `WifiNetworkSpecifier` + `requestNetwork(…, timeout)` on the main looper +
  `bindProcessToNetwork`. The request stays registered while the session lives. A Wi-Fi network
  that already carries a `192.168.2.x` address (and a matching or unreadable SSID) is adopted as
  `already-associated`. `onUnavailable` (user cancel, not found and timeout look the same) is
  mapped by elapsed time and scan results. `onLost` keeps the process binding for an 8 s
  reassociation grace; the datalink is told when the Network object is replaced or lost.
  `joinOnce` has no Android equivalent and is ignored. `leave` unbinds and unregisters.
- `localAddress` is the camera-AP address (`192.168.2.2…254`).

### PocketDatalink

One session per `sessionId`. `open` resolves when the UDP socket is ready; it does **not** handshake.

1. Path: waits up to 8 s for a `192.168.2.x` address when `host` is on the SoftAP (sockets created
   earlier bind to the old Wi-Fi and RST).
2. Optional `tcpPoke` (SetPairingPIN bytes from `src/core`, port 7001): opened first, drained, kept
   for the session. Best effort.
3. UDP to `host:port` from an **ephemeral** local port (`localPort: 9004` is forced to 0 — binding
   :9004 dropped every pktType `0x02`).
   - iOS: `NWConnection`, `prohibitedInterfaceTypes = [.cellular]`,
     `requiredLocalEndpoint = <camera DHCP IPv4>:0` + `requiredInterface`, falling back to
     interface-only, then `requiredInterfaceType = .wifi`. Local Network denial is reported.
   - Android: `DatagramSocket(null)` → `Network.bindSocket` (camera network from PocketWifi) →
     bind `0.0.0.0:0` → connect.
4. JS sends the handshake with `sendRaw` (`DatalinkSequencer.handshake()`). Native sniffs pktType
   `0x00` for session id / seq / `baseSeq` (state `handshaking`) and admits the session on the
   camera's `0x00` ACK plus the 34-byte `0x01` initial window (`DatalinkHandshakeAdmission`):
   the command seq is reseeded from that window, `0x02` ingest is armed, state → `open`.
   A handshake with a new session id / baseSeq restarts admission on the same socket.
5. `sendDuml(frame)`: JS stamps the DUML seq (it matches replies); native prepends the transport
   header + routing header (`udpSeq += 8`, `cmdCounter += 1`). Frames sent before admission are
   dropped (logged).
6. Inbound: every non-video datagram updates the ACK windows and is scanned for CRC-valid DUML
   frames → `onDumlBatch` (frames back to back plus their lengths; see "DUML batches" below).
   pktType `0x02` feeds group 0 and, when `attachVideo` was called, the depacketizer.
7. **Native never sends `0x09/0xa8` or any command on its own** — only window ACKs. Enable-once and
   every repeat belong to JS / the watchdog.

#### ACK pump and windows

pktType `0x04`, transport seq 0, 26-byte payload of three groups (CONTEXT.md "ACK window"):
group 0 = latest video `0x02` seq (seeded from 34-byte telemetry only before the first `0x02`),
group 1 = ackedData `0x03` seq (command replies incl. Flip GET), merged forward-only with
telemetry, group 2 = telemetry extra. Unseen groups 1/2 fall back to `baseSeq`; seq `0` is valid
once seen. The pump is silent until admission. It runs at `ackHz` (40):

- iOS: `DispatchSourceTimer(.strict)` on the session's private serial queue (`.userInteractive`),
  which also owns receive and every UDP write, so writes serialize like upstream `DjiAppleDatalink.q`.
- Android: a dedicated `pocket.datalink.ack` thread at `THREAD_PRIORITY_URGENT_DISPLAY` with
  absolute deadlines (`LockSupport.parkNanos`), no burst after a stall. Writes serialize on one
  send lock; JS writes go through a single-thread `pocket.datalink.tx` executor.

Neither depends on the JS thread. `onStats` (1 Hz) reports the measured `ackHz`, and
`lastIrapAgeMs`: ms since the last access unit with an IRAP / IDR slice (-1 when none), which the
feed watchdog reads as `secondsSinceLastIrap` (OpenPocketCine #443/#459).

#### DUML batches

Native no longer wakes JS once per DUML frame (spirit of OpenCine `4503d2dd`). `PocketDumlBatcher`
(iOS, on the session queue) and `DumlBatcher` (Android, receive thread plus a
`pocket.datalink.duml` timer) follow the policy in `src/dumlBatch.ts` (`DumlCoalescer`, where it
is tested): a datagram's frames travel together in arrival order, nothing is dropped; at most one
batch per 16 ms, sent at once after a quiet interval, so the worst added latency is 16 ms; a batch
of 64 frames or 64 KiB goes at once; pending frames are flushed before every `onState` and on
close. The JS export `PocketDatalink` hands every `onDuml` listener the frames of each batch one by
one (`withDumlBatches`), so session code is unchanged and an older native build that still emits
`onDuml` works too. Modelled rates (`dumlBatch.test.ts`, every push in its own datagram, an
estimate rather than a capture): 86 frames/s → 60 events/s; 256 frames/s → 62.5 events/s; a
300-frame media-list burst → 9 events.

#### Video

Port of `HevcDepacketizer` (sized DJI-marker mode with the declared length and seq continuity
+8, plus the legacy frame/position mode) and upstream `SoftAPVideoAssembler`'s random-access gate
(after a lost fragment, drop dependants until an AU with a keyframe NAL). The Nano private SEI
(`06 F0 19`, raw 25 bytes) is removed from each AU so its fake start codes never reach a decoder.
Codec latches from parameter sets (HEVC `0x40/0x42/0x44`, AVC `0x67/0x68`), else the `attachVideo`
hint. Complete Annex-B AUs go to `PocketVideoSinkRegistry` sinks for the session on a separate
video queue/thread (`presentationTimeUs` = monotonic receive time). `reset()` is sent on attach,
detach, a new handshake and close — not on fragment loss (the gate handles that).

#### States

`opening` → `handshaking` (handshake sent) → `open` (admitted) ⇄ `stalled` (no datagram for 2 s, or
Android camera Network replaced) → `closed`. `failed` on socket failure, path not ready, Local
Network denial or Android camera network lost.

### PocketGamepad

- iOS: `GameController`, first controller with an extended profile, main queue (as upstream),
  `valueChangedHandler` with no actor isolation, coalesced to ≤ ~60 Hz, only on change.
  `shouldMonitorBackgroundEvents = true`.
- Android (view-less): wraps the resumed Activity's `Window.Callback` and reads gamepad/joystick
  `KeyEvent`s and `MotionEvent`s; re-wraps across Activity recreation; `InputManager` device
  listener for connect/disconnect. Limitations: gamepad input is consumed while started (BUTTON_B
  must not become Back), only arrives while our Activity is focused, and stacking with another
  library that swaps `Window.Callback` must unwind in order. Y axes are negated to the iOS
  convention (stick up = positive); hat axes feed the D-pad.

### PocketHeadMotion

iOS `CMHeadphoneMotionManager` quaternion `(x, y, z, w)` + `CMDeviceMotion.timestamp`, and
connect/disconnect events. Android reports `isAvailable() == false` and `start()` rejects.

### PocketHands

Hand landmarks and faces for the gestures (`src/core/gestures`, the desktop's `pm_controller`
rules in TypeScript; `src/features/gestures` runs them). Native only reads pictures and sound;
every rule is JS. JS starts it only while gestures are on, the live view is on screen and the
app is in front, and stops it otherwise (camera, models and microphone released; nothing runs in
the background, Android server mode included).

| | iOS (`ios/Hands`) | Android (`android/.../hands`) |
| --- | --- | --- |
| Hands | Apple Vision `VNDetectHumanHandPoseRequest`, 2 hands, joints mapped to MediaPipe's 21 in order | MediaPipe Tasks `HandLandmarker` (`tasks-vision` 0.10.35, `hand_landmarker.task` float16 v1), VIDEO mode, 2 hands; GPU delegate, CPU when the GPU will not load |
| Faces (when `setWantsFaces(true)`, ≤ every 0.25 s) | `VNDetectFaceRectanglesRequest` | MediaPipe `FaceDetector`, `blaze_face_short_range.tflite`, IMAGE mode, CPU |
| `provider` | `Vision` | `GPU` / `CPU` |
| Camera picture (`cameraFeed`) | a `DispatchSourceTimer` at `rate` on `pocket.hands` takes `PocketVideoSession.latestFrame()` (skipping one already read), copies it `width` across into its own BGRA buffer with `VTPixelTransferSession` (the decoder's pool buffer is let go at once) and runs Vision; a tick while busy is merged, so frames drop | a `PocketVideoSession.FrameTap` on the GL thread, only when the models are free, draws the latched OES picture (the relay encoder's `ingestOes` pass) `width` across into an `ImageReader` (RGBA, GPU output + CPU read) and swaps; the `pocket-hands` worker copies the buffer into a reused bitmap. No `glReadPixels` on the GL thread. The tap follows a remounted view's new decoder session |
| Front camera (`frontCamera`) | `AVCaptureSession` 640×480, 15 fps where offered, late frames discarded, upright via `AVCaptureDevice.RotationCoordinator`, not mirrored | CameraX `ImageAnalysis` (1.6.0, expo-camera's), ~640×480 RGBA, keep-latest, bound to the Activity's lifecycle, rotated upright, not mirrored |
| Microphone (`startMicrophone`) | `AVAudioEngine` input tap; audio session `.playAndRecord` / `.measurement`, mixes with others, previous category put back on stop | `AudioRecord` 16 kHz mono 16-bit, `VOICE_RECOGNITION` source, own thread |

Events (≤ 15 Hz for hands): `onHands {source, hands: [{points: 42 numbers, score, right}], faces |
null, aspect, ms}`, `onStatus {state: starting | ready | stopped | failed, provider, error}`,
`onAudio {sampleRate, peaks, levels}` (ten 10 ms blocks a call, about 10 Hz; raw audio never
crosses). Points are fractions of the picture read, origin top-left, never mirrored. `right` is
MediaPipe's handedness label on that picture (the desktop's own reading); iOS maps Vision's
`chirality` `.left` → `right` (MediaPipe's label assumes a mirrored picture) — **verify on a
device**, the Stick hand setting swaps them either way.

Permissions: the camera (`NSCameraUsageDescription`, Android `CAMERA`) for the front-camera
source and the microphone (`NSMicrophoneUsageDescription`, Android `RECORD_AUDIO`) for the clap,
set in `app.json` / the expo-camera plugin and asked for by JS (`expo-camera`) before `start` /
`startMicrophone`; native refuses with `camera access is off` / `microphone access is off`.
Models: `android/src/main/assets/pocket-hands/` (≈ 8 MB, Google's published files, licence and
SHA-256 in `NOTICE.md` there and `THIRD-PARTY-NOTICES.md`), loaded from a direct buffer so asset
compression does not matter. iOS ships no model. On web `src/native.web.ts` returns a made-up
`PocketHands` (`demoHands.ts`) for the demo.

### PocketRelay host picture

Phone-as-encoder (`docs/watcher-relay.md`): while sharing runs the host holds the camera's video
session in `PocketVideoSessionHub`; while at least one watcher is authorized it re-encodes the
decoded picture with the hardware encoder and the last watcher leaving tears the encoder down.

| | iOS (`ios/Relay/PocketRelayEncoder.swift`) | Android (`relay/RelayEncoder.kt`) |
| --- | --- | --- |
| Input | decoder `CVPixelBuffer` frame tap (as PiP) | OES frame drawn into the encoder input Surface on the shared GL context |
| Codec | HEVC Main, identity size (720p from the Pocket/Nano) | same, hardware, Surface input; long edge capped at 1920 |
| Keyframes | `MaxKeyFrameInterval` 50 / `…Duration` 2 s; `ForceKeyFrame` on join | `KEY_I_FRAME_INTERVAL` 2 s; `PARAMETER_KEY_REQUEST_SYNC_FRAME` on join |
| Bitrate | 10 → 7 → 4.5 → 3 Mb/s ladder, steps on saturation / camera starvation | same |
| Latency | real time, no reordering, `MaxFrameDelayCount` 1 | `KEY_PRIORITY` 0, `KEY_MAX_B_FRAMES` 0, `KEY_LATENCY` 1 (API 30+), CBR when offered |

Forced keyframes are at least one second apart. Frames go out as codec 1 (HEVC), so upstream
OpenPocketCine watchers can watch a Nano host too. Without a hardware HEVC encoder (or when the
Android encoder fails) the host forwards the camera's own access units with its GOP cache
(`status.video = "forward"`; Settings says new watchers may wait for a camera keyframe). The host
never sends `0x09/0xa8` in either mode.

### PocketEdit face retouch

The playback editor's face stage (Face panel: Auto, Smooth, Brighten, Slim, Eyes; strengths in
`ClipEdit.face`). The maths is `src/core/edit/face.ts` (tested there); `ios/Edit/PocketFaceMath.swift`
and `android/.../edit/PocketFaceMath.kt` port it line for line, and the web demo's
`src/features/picture/web/faceShader.ts` is the GLSL both GPUs follow. It runs after colour and
before geometry on the full source frame, in the player preview and the export alike, and only
while a strength is above 0 (or the Face panel is open, to say "No face found").

| | iOS (`ios/Edit/PocketFaceRetouch.swift`) | Android (`edit/PocketFaceRetouchEffect.kt`) |
| --- | --- | --- |
| Landmarks | Vision `VNDetectFaceLandmarksRequest` on the frame drawn 640 on its long side (sRGB BGRA, own buffer); contour, eyes, pupils, lips and nose mapped onto the 35 MediaPipe points (no forehead: an arc over the eyes) | MediaPipe `FaceLandmarker` (`face_landmarker.task` float16 v1, VIDEO mode, GPU then CPU) on the frame drawn 640 on its long side into an RGBA8 target and read back (HDR encoded 1/2.4 first) |
| Faces | up to 3, largest first | same |
| Preview rate | ≤ 10 Hz on `pocket.edit.face`, dropped while busy | ≤ 10 Hz on the effect's `pocket-face` thread, dropped while busy |
| Export | every frame, inline | every frame, the GL thread waits for its worker (≤ 3 s) |
| Tracking | `PocketFaceTracker`: One-Euro per face, 0.4 s hold then 0.3 s fade, interpolation between detections, ≤ 80 ms extrapolation | same class in Kotlin |
| Pixels | two Core Image Metal kernels (`[[stitchable]]`, compiled at runtime with `CIKernel.kernels(withMetalString:)`): `pocketFaceSkin`, then `pocketFaceWarp`, each over the face's bounds, composited over the frame | one GLSL ES 1.00 pass, `uFace[75]` (25 vec4 per face, `packFaceUniforms` layout) |
| HDR | Core Image's linear working space, kernels on pow(c, 1/2.2); the lift never touches values above 1 | `useHdr`: pow(c, 1/2.4) around the work like the colour stage; export keeps HDR when there is no LUT |

Skin mask: the face oval (soft edge) less ellipses round the eyes and lips, times a chroma check
against the cheeks' colour. Smooth = three rings of eight taps weighted by colour distance (an
edge-keeping bilateral) blended in by the mask; Brighten = a gamma lift of the mid-tones over a
wider glow, fading out above 0.8 so highlights stay; Slim = six local pushes along the jaw towards
the face's middle line, (1 − d²/R²)² falloff, capped so they cannot fold; Eyes = a local magnifier
on each iris. Auto adds a mix chosen per face from its size and the skin's luma (more smoothing on
close-ups, lift only on dim skin). The preview reports `onFaceCount {count}` when the count
changes; a paused frame drawn before its landmarks arrived is drawn again.

## Threading summary

| Work | iOS | Android |
| --- | --- | --- |
| BLE | private serial queue `pocket.ble` (manager delegate queue) | HandlerThread `pocket.ble` |
| UDP rx / tx / ACK | per-session serial queue `pocket.datalink.<id>` | `rx`, `ack` threads + `tx` executor |
| Video sinks | per-session `pocket.datalink.video.<id>` | `pocket.datalink.video` executor |
| Gamepad | main | main |
| Head motion | `OperationQueue` `pocket.headmotion` | — |
| Hands | serial queue `pocket.hands` (timer, Vision, front camera); mic tap thread | `pocket-hands` HandlerThread (MediaPipe, CameraX analyzer, ImageReader); GL thread draws only; `pocket-hands-mic` |
| Face retouch (preview) | serial queue `pocket.edit.face` (Vision); the composition's render threads draw | `pocket-face` HandlerThread per effect (MediaPipe); Media3's GL thread draws and reads back small |

JS calls only enqueue onto those; events are emitted from them (Expo schedules them onto JS).

## App configuration this module needs (set in app.json / config plugins, not here)

- iOS Info.plist: `NSBluetoothAlwaysUsageDescription`, `NSLocalNetworkUsageDescription`,
  `NSMotionUsageDescription`; location usage only if reading SSIDs of networks the app did not
  configure.
- iOS entitlements: `com.apple.developer.networking.HotspotConfiguration`,
  `com.apple.developer.networking.wifi-info`.
- Android manifest: the library declares BLUETOOTH_SCAN/CONNECT, Wi-Fi/network state, NEARBY_WIFI_DEVICES
  and INTERNET. **Not declared:** `ACCESS_FINE_LOCATION` (BLE scan on Android ≤ 11, SSID reads) and
  legacy `BLUETOOTH` / `BLUETOOTH_ADMIN` with `maxSdkVersion="30"` — the app must add them.

## Must be verified on a physical device

Nothing here has been compiled (no Xcode / Android SDK in the authoring environment). Swift macro
usage was checked with `expo-modules-macros expand --diagnostics-only`; Kotlin by review only.

- Every module loads (`requireOptionalNativeModule` finds v2 modules) and event names fire as
  `onX` on both platforms.
- **Android byte payloads**: Kotlin `ByteArray` crosses to JS as an `ArrayBuffer`, iOS `Data` as a
  `Uint8Array`. Until verified, JS consumers (`onAdvert.manufacturerData`, `onNotify.bytes`,
  `onDuml.bytes`) should normalize with `new Uint8Array(x)`. `Uint8Array` arguments (`write`,
  `sendDuml`, `sendRaw`) are accepted on both. A `Uint8Array` nested in an options object
  (`tcpPoke.bytes`) arrives on Android as an index-keyed map and is decoded natively.
- Pairing on Pocket 3 / Pocket 4 / Nano: scan finds the camera, connect resolves after the arm
  write, fff4/fff5 notifications arrive, 120 ms paced fff5 writes are not dropped.
- Wi-Fi: first join (prompt + DHCP), second join (`already-associated`, no prompt), user deny,
  wrong password (expected `timeout` on iOS), Android SoftAP `onLost` → reassociation.
- Datalink: handshake admitted from the 34-byte window, ACK at 40 Hz measured on the camera side
  (`onStats.ackHz` is local submission only), Flip GET / SET replies keep flowing for minutes
  (group 1 echo), HEVC and AVC (Nano) pictures decode from the sinks, Local Network denial is
  reported on iOS, TCP 7001 poke stays open, no `0x09/0xa8` is ever sent natively.
- Gamepad: DualSense / Xbox pads on both platforms; Android Activity recreation keeps input.
- Head motion: AirPods Pro / Max connect, samples and authorization denial.
- Hands: `PocketHands` loads (iOS listed in `expo-module.config.json`; Android v2, not listed);
  `onHands` at ~15 Hz with the live picture and the front camera; `provider` GPU on Android
  (CPU fallback logged); `ms` per picture; the live view's presented fps and the 40 Hz ACK
  unchanged while it reads; handedness matches between iOS and Android; faces found; the
  microphone opens and closes with gestures (indicator), PiP audio still works after; nothing
  runs after backgrounding (camera indicator off).
