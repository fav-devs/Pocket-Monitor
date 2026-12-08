# Live streaming and the remote shutter

Ported in the December 2026 upstream wave (`docs/upstream-port-2026-12.md` §C) from OpenCine and
OpenPocketCine (Apache 2.0; see `THIRD-PARTY-NOTICES.md`).

## Where it lives

| Piece | Path |
| --- | --- |
| Rules (destination, presets, quality, copy, camera sequence) | `Apps/Mobile/src/core/streaming/` (vitest) |
| Settings, key store, runtime, monitor pill, Live pill, sheets | `Apps/Mobile/src/features/livestream/` |
| Camera's own stream (BLE provisioning) | `NativeCameraSession.livestream`, demo in `DemoCameraSession` |
| Phone publisher | `modules/pocket-native` `PocketStream`: `ios/Stream/` (Swift, upstream engine), `android/.../stream/` (Kotlin port) |
| Remote shutter | `src/core/remoteShutter/policy.ts`, `src/features/remoteShutter/useRemoteShutter.ts`, `PocketKeyInput` (`ios/KeyInput/`, `android/.../keyinput/`) |

## Two sources

Settings → Sharing → Live stream → Source.

- **This phone.** The camera's decoded live view (no monitor LUT, no overlays) and this phone's
  microphone, encoded on the phone (H.264 High, no B-frames, keyframe every 2 s; AAC-LC 48 kHz
  stereo) and published over RTMPS. Quality: the camera feed's own size, or 1080p upscaled when the
  feed is smaller. Bitrate follows the service's cap and steps down a quarter when the network is
  more than a second behind, back up after 10 clear seconds. Whole video groups are dropped when
  the queue passes 4 MB. Reconnects back off 1 s → 15 s for 2 minutes; a refusal (wrong key) never
  retries. Without pictures for 2 s the stream shows a black slate and stays up. Instagram gets a
  9:16 centre crop.
- **Camera.** The camera encodes 1080p itself and publishes straight to the service. The phone
  only provisions it over Bluetooth: end, prepare `02/E1 1A`, join `07/47` (the saved Wi-Fi network
  and password), configure `08/78` (Pocket 3: binary address; Pocket 4 / 4 Pro: JSON with codec,
  frame rate and bitrate), start `02/8E`. End is `02/8E …02`. Upstream relays the camera's stream
  through the phone; Pocket Monitor gives the camera the service's address directly, so the
  phone's network and battery are not in the path. The camera needs the shared Wi-Fi network or
  this phone's hotspot (camera Wi-Fi has no internet).

Both need the camera on a shared Wi-Fi network or this phone's hotspot. The desktop app has
neither yet: Settings shows "Needs the phone app".

## The stream key

Kept in the iOS keychain / Android Keystore-backed secure store (`expo-secure-store`,
after-first-unlock, this device only) per service, never in AsyncStorage or zustand, never in a
log line or notice. Settings shows only "Saved"; Remove deletes it. Server text is redacted
(raw and percent-encoded) before it reaches JS. Web keeps keys in memory for the page's life.

## Operator surfaces

- Monitor: a single-line pill, a movable layout item (`liveStream`, "Live stream" in the layout
  editor) whose default slot is the top centre of the picture, clear of LEVEL and the other assist
  readouts. It reads **Live** (dimmed when something is missing; tapping it then opens Settings ›
  Sharing, where the reason is shown), **Connecting**, **LIVE m:ss** (red; "Slow network" when
  congested), **Reconnecting**. Tap a running stream to end it. Notices after an unplanned end sit
  under it; after the app left the screen, **Restart**. It is hidden where no source can publish
  (web and desktop without a camera livestream mode), and when "Show on monitor" is off.
- Elsewhere: the Live pill at the top centre with Stop, whenever no monitor pill is mounted.
- Confirmations: "Go live on <service>?" with the quality line (and the plain-RTMP warning), "End
  the stream?" with Keep streaming / End stream.
- A phone stream ends when the app leaves the screen (the encoder and picture stop in the
  background). A camera stream keeps running; if the camera disconnects, the notice says it may
  still be running.

## Bluetooth remote shutter

Settings → Input & orientation → Bluetooth Remote Shutter (off by default). Armed only while the
live view is the screen in front, the camera is live, the app is in front and the stop
confirmation is closed. A press starts or stops recording at once (no confirmation), video only.

- **iOS:** volume presses, seen as changes of the system volume, which is put straight back with a
  hidden `MPVolumeView` (anchor kept between 1/16 and 15/16; the operator's volume is restored on
  disarm). Media keys are not taken.
- **Android:** volume up/down, play/pause and headset hook toggle; play/record start; pause/stop
  stop. Consumed in the activity's key dispatch so the volume does not move; a media session is
  active while armed so Bluetooth media keys reach the app.
- **Web / desktop:** the window's media keys.

## Verified here, and not

- Engines: TS rules 30 vitest cases (upstream vectors, byte-exact camera frames); Kotlin engine 10
  JVM cases against upstream's FFmpeg capture; `:pocket-native:compileDebugKotlin` clean.
- Swift is not compiled here: the engine files are upstream's own, changed only in imports, queue
  labels and the connect `flashVer`; the module glue and key input are new.
- Device checks still owed: a phone stream to YouTube/Twitch over RTMPS on iPhone and Android
  (picture, sound, reconnect after Wi-Fi drop, refusal text with a wrong key), Instagram crop, the
  camera's own stream on Pocket 4 Pro / Pocket 4 / Pocket 3 (whether live view continues while the
  camera streams, and whether its firmware takes `rtmps://`), the remote shutter with a phone's
  volume keys and a Bluetooth shutter remote on both platforms (HUD flash on iOS).
