# Other cameras: gyro, Nikon, Insta360 Luna

This compares what upstream OpenCine (`cb2c865`, Apache-2.0) supports for its non-DJI
integrations with what Pocket Monitor has. It records what was built here, and what is left
before each one reaches parity on hardware.

Upstream hosts these behind one abstraction: a per-integration `CameraBackend` that reports a
`CameraVocabulary` (23 control families, each `offered` / `readout` / `unknown` / `unsupported`)
and drives a shared monitor. The vocabulary tables are golden fixtures
(`Fixtures/control-capabilities-{dji,luna,nikon}.tsv`).

Pocket Monitor's equivalent is the `CameraSession` contract (`src/camera/session.ts`). This work
extended it additively:

- **New model ids:** `nikon-zr`, `nikon-z` and `insta360-luna-ultra`.
- **New optional fields:** `CameraIdentity.vendor`, `CameraSession.vendor`, and a
  `CameraCapabilities.controls` table taken from upstream's fixtures.
- **New video source:** a `jpeg` kind for motion-JPEG live view.

`src/core/cameras/capabilities.ts` holds upstream's tables (checked against the fixtures) and
narrows each one to what this app can actually carry out. The existing capability booleans
(`gimbal`, `aperture`, `zoom` and so on) are derived from that narrowed table for non-DJI
bodies, so the current screens hide what a body lacks without per-screen vendor checks.

| Control family | DJI Pocket 3/4 | Nikon ZR (upstream / here) | Luna Ultra (upstream / here, simulated) |
| --- | --- | --- | --- |
| ISO, shutter, white balance | offered | offered / offered | offered / simulated |
| Tint | offered | unknown / hidden | unknown / hidden |
| Iris | unsupported | offered / offered | unsupported |
| Focus | offered | offered / AF mode drum | offered / simulated |
| Tap focus | offered | offered / offered (ChangeAfArea, AfDrive by touch style) | offered / simulated |
| Exposure compensation | offered | unknown / offered (upstream's session writes it; its fixture still says unknown) | offered / simulated |
| Codec and colour | offered | offered / readout | offered / simulated |
| Recording format | offered | offered / offered (the body's own frame sizes and codecs) | offered / simulated |
| Audio settings | offered | unknown / hidden | unsupported |
| Live audio levels | readout | readout / readout | unsupported |
| Zoom | offered | unsupported | offered / simulated |
| Gimbal, head tracking | offered | unsupported | offered / simulated |
| Timecode | readout | readout / readout | readout / simulated |
| Recording | offered | offered / offered | offered / simulated |
| Photo, media, delete | offered | offered / not built (hidden) | offered / simulated |
| Multiview | offered | offered / not built | unknown |

## Nikon Z (ZR first)

**What upstream supports** (`Sources/OpenCineNikon`, `docs/nikon`, about 9k lines Swift and
Kotlin):

- **Transport:** PTP/IP (CIPA DC-005) over Wi-Fi to TCP 15740 on the camera's access point
  (192.168.1.1), or on a shared network. A command channel and an event channel, with probe
  keep-alives.
- **Pairing:** Nikon's pairing (GetPairingInfo then ConfirmPairing 0x2001), a fixed qualified
  initiator GUID and the friendly name `WTU-iPhone`.
- **App control:** ChangeApplicationMode, or a write to `ApplicationMode` on gen-1 bodies.
- **Live view:** `GetLiveViewImageEx` objects. A 1024-byte (gen-1 512) big-endian header carries
  timecode, record state, level, sound meter, rotation and AF boxes, and a JPEG follows it.
- **Controls:** movie ISO (auto off first), shutter speed or angle (never written across
  circuits), iris, white balance mode and Kelvin, focus mode, tap focus through ChangeAfArea,
  record start/stop, card media, stills and Multiview.

**Mapping onto Pocket Monitor.** The phone already joins camera Wi-Fi, so only a transport was
missing. Rather than port upstream's native transport per platform, the whole protocol lives in
tested TypeScript:

- **Protocol core:** `src/core/nikon` holds framing, handshake, transactions, DeviceInfo, events,
  the live-view header, property codecs and the picker ladders. It has 31 tests ported from
  upstream's vectors and fixture.
- **Connection:** `src/camera/nikon/ptpipConnection.ts` runs the handshake and serialises
  transactions over a plain byte socket.
- **Native:** the new native module `PocketTcp` (`ios/Tcp`, `android/.../tcp`) only moves bytes.
  On Android it binds to the held camera network.

**Built** (`NikonCameraSession`):

- **Connect and pair:** the pairing code appears in the connect detail.
- **Live view:** motion-JPEG at up to about 15 fps (`<JpegPicture>`), with the body's portrait
  rotation.
- **Status:** timecode, REC, the level and the sound meter come from the live-view header.
  Battery, ISO, shutter, iris, white balance and focus mode come from a 1 s property poll, and
  record events from `GetEvent`.
- **Controls:**
  - Record start and stop.
  - ISO, including auto.
  - Shutter speed. It refuses the write when the body is set to shutter angle.
  - Iris.
  - White balance preset and Kelvin.
  - AF-S, AF-C and MF.
- **Pairing entry:** Pair → "Over Wi-Fi" → Nikon ZR, on phone builds that include the module.

**Gaps, and what is best to build next:**

1. A native live-view pump. Today each JPEG crosses the bridge as base64 (about 1 to 1.5 MB/s at
   720p). Upstream pulls frames natively. The next step is a native `GetLiveViewImageEx` loop
   that draws straight into a view and sends only the header to JS. Picture effects, LUTs and
   scopes do not apply to the JPEG source until then.
2. The AF box overlay and the shutter-angle drum. (Tap focus and the format pickers are built
   in wave 2, below.)
3. Card media through GetObjectHandles, GetObjectInfo and GetPartialObject, plus stills and
   Multiview.
4. Shared-network (station) paths, and a persisted initiator GUID.
5. Desktop: **unavailable**. The Tauri web view cannot open TCP, and pm-controller/pm-desktop
   have no PTP/IP client. A Rust port of `src/core/nikon` would be needed.

**Needs hardware:**

- Pairing on a body that has never been paired, including whether ConfirmPairing waits for the
  OK on the camera.
- The live-view frame rate the ZR sustains.
- Whether the ZR accepts 2-byte property writes with the standard operation (upstream says Ex
  writes of 2-byte codes drop the connection).
- Battery steps, and the Android network binding on the camera's access point.

### Wave 2: the body's own settings (OpenCine cb2c8653..09ac86b4)

The rules are ported into `src/core/nikon` (one module per area, each citing its upstream
commit) and checked against upstream's TSV vectors in `src/core/nikon/fixtures` (`rules.test.ts`,
`rules2.test.ts`). Generic refusal, greyed-control and record-block wording lives in
`src/core/cameras/notices.ts` so any camera can use it. `src/camera/nikon/body.ts` (`NikonBody`)
reads and writes them through a port: PTP/IP in `NikonCameraSession`, a simulated ZR in
`demoBody.ts`. It publishes `CameraState.body` and `CameraSession.body` (both additive).

Nikon reference material (SDK headers, the MTP spec PDFs, captures) is never committed, as
upstream decided in `8767b68b`. Code cites "Nikon MTP spec (<body>)" and the upstream commit.

| Feature | Phones (Android, iOS) | Web | Desktop |
| --- | --- | --- | --- |
| Older Z bodies and the Z5IIC (body tokens, version 1.0 live-view header, gen-1 operation fallback) | built | demo ZR only | unavailable |
| Lens line ("24-120mm f/4 · 35mm", "No CPU lens"), lens swap notice | built (Camera tab) | demo | unavailable |
| Tap focus: ChangeAfArea, then AfDrive where the focus mode and touch style need it; through the magnifier when punched | built | demo (picture point only) | unavailable |
| Focus pull between AF points (PULL on tap, SEQ with holds), owner-bound MfDrive rack | built (Camera › Focus tools; marks from the last focus point) | demo | unavailable |
| Focus stacking (frames, step, direction; photo, AF-S/AF-C) | built (Camera › Stack & interval) | demo | unavailable |
| Focus punch via the live-view magnifier; exits before a take | built | demo | unavailable |
| Power zoom drive (power-zoom lenses only) and Hi-Res Zoom | zoom drive wired to `zoomBy`; Hi-Res Zoom row | demo row | unavailable |
| App-timed interval sequences; Bulb and Time | camera shutter built; **Bulb/Time held to the demo** until a body proves InitiateCaptureRecInMedia + TerminateCapture | demo (all three) | unavailable |
| Timecode: Rec TC, run mode, drop frame, origin | built (Camera › Timecode); the Multiview jam (`NikonBody.jamTimecode`) is built and is hooked to `setTimecode` once that shared contract lands | demo | unavailable |
| Video card slot read and switch, free space per slot | built | demo | unavailable |
| Remaining record time while rolling (header) | built (record readout) | demo | unavailable |
| Picture Control names (custom slots, video, photo) | built | demo | unavailable |
| Exposure compensation in photo and video, EV greyed where it changes nothing | built (Exposure panel) | demo shows the greying | unavailable |
| Mode readout from the program (P/S/A/M, U1–U4), movie aperture greyed where the camera sets it | built (Exposure panel MODE) | demo | unavailable |
| Body's ISO list per codec, R3D ISO | rules ported, not yet fed to the ISO drum | n/a | unavailable |
| Slow-motion format labels and exact sizes; N-RAW, R3D NE, ProRes codecs | built (format sheet) | demo | unavailable |
| N-RAW and R3D listed as cards that cannot play; deletion counts | rules ported; Nikon media is not built yet | n/a | unavailable |
| Movie AF speed, AF apply, tracking sensitivity, touch focus style | built (Focus tools) | demo | unavailable |
| Refused-setting notices and why the camera refused to record | built (notices, Camera tab warning) | demo | unavailable |
| Write-refusal classification (busy, dial-owned, control lock) | built | demo | unavailable |
| Remote Mode offer and hold | wording and dial tables ported; no offer UI yet (the ZR does not need it) | n/a | unavailable |
| Read-only capability scan | built (Settings › Support › Diagnostic options) | not shown (demo has no camera) | unavailable |
| Failed connect with the cause first | built (connect error) | n/a | unavailable |
| Live-view entry order (prohibition 0xD1A4, then DeviceReady), compression per transport with fallback, paced event polls | built | n/a | unavailable |
| Access_Denied 0x200F / Store_Not_Available 0x2013 names | built | n/a | unavailable |

What Pocket Monitor keeps of its own: the Camera tab's value buttons and detail pages instead of
upstream's tiles; focus pull marks taken from the last focus point instead of a separate marking
mode on the picture; the demo's Photo rail standing in for the body's photo/video selector. The
live session reads the selector and never writes it.

**Device checklist (wave 2, none run yet):**

- [ ] ZR: Lens line and focal length follow a zoom; a lens swap gives one notice.
- [ ] Tap focus in AF-S, AF-C and AF-F with each touch style; with punch on, the point lands where
      tapped.
- [ ] Focus pull: two marks, PULL steps on Next, SEQ holds each mark, the focus mode is restored.
- [ ] Focus stack: 5 frames toward infinity in photo AF-S; MfDrive pulses and the stop between
      frames.
- [ ] Punch ladder from the descriptor; recording starts with punch on (exits first).
- [ ] Power zoom on a PZ lens; Hi-Res Zoom refused at a format that cannot use it.
- [ ] Interval with the camera shutter; then Bulb and Time on a body before lifting the hold.
- [ ] Timecode rows, origin "Current time" and a manual origin; the Multiview jam.
- [ ] Card slot switch with two cards; free space per slot; remaining time while rolling.
- [ ] Picture Control custom names (C1, C2) and the photo Picture Control.
- [ ] EV in video and photo; greyed EV and aperture in the modes the rules name.
- [ ] Format and codec writes, slow-motion sizes; N-RAW and R3D NE on a ZR.
- [ ] Record refused with a full card and with no card: the notice names the reason.
- [ ] MovieRecordInterrupted with a slow card.
- [ ] Live view refused while the body is too warm (0xD1A4) and while a capture finishes.
- [ ] Compression 0 on the camera's access point; fallback when a byte is refused.
- [ ] Capability scan completes within 20 s and refuses while recording.
- [ ] A Z6III / Z5II / Z50II with dial-owned properties: refusals read "set on the camera dial".
- [ ] An older Z (Z6, Z7) with the version 1.0 header: timecode, record state and level.

## Insta360 Luna Ultra

**What upstream supports** (`Sources/Insta360Protocol`, `Insta360Apple`, about 17k lines):

- **Discovery and authorization:** Bluetooth discovery, then authorization (a check, an approval
  prompt on the camera, notification 8209). An encrypted session follows: scheme 3, P-256 ECDH,
  HKDF-SHA256 with `UCD2-ENCRYPT` / `AES-SESSION-KEY`, AES-128-GCM.
- **Wi-Fi handoff:** an encrypted request for the credentials, then the AP join, or station mode
  on a shared network.
- **Transport:** UCD2 framing over TCP 6666 (192.168.42.1), with a preface, a 2 s heartbeat and
  protobuf message bodies.
- **Live view:** HEVC Annex-B in media frames (subtype 0x20), with Deep Track boxes (0x85).
- **Controls:** a full photography option set (exposure programs, EV, white balance and Kelvin,
  colour mode, zoom 1 to 15x, AF modes, face metering, tap focus) and shooting modes. Gimbal
  VirtualRC, set and get angle, recenter and flip; tracking; capture; media list and delete; a
  screen remote; station and multicam rules.

**Mapping onto Pocket Monitor:**

- **Picture:** the native `PocketVideoSinkRegistry` already takes Annex-B access units, so Luna
  HEVC can reuse the DJI decoder path.
- **Gimbal and controls:** the gimbal controller and capture controls map one-to-one onto the
  session contract.

**Built:**

- **Protocol core** (`src/core/insta360`, 32 tests from upstream vectors):
  - UCD2 framing, the checksum, the reassembler (fragmentation, noise and oversize) and
    scheme-3 envelope placement.
  - A strict protobuf reader and writer.
  - Every request body above, byte-exact against the captured official-app bodies.
  - Parsers for device information, authorization, credentials (redacted in every string form),
    capture and device status, gimbal angle, media packets and Deep Track frames.
- **Simulated Luna Ultra** on web and in demo mode, with its capability table.
- **Supported bodies** (`lunaModel.ts`, OpenCine d547ac5c and 7d54e830): the Luna Ultra
  (hardware-qualified upstream) and the Luna Pro (untested; figures from Insta360's public
  manual: one main camera, no telephoto, 1x/2x/4x, 4x maximum). The reported model is compared
  without case, spacing or the Insta360 prefix; any other camera, an unknown Luna variant
  included, is refused by name ("This camera is Insta360 Luna Max, a Luna model Pocket Monitor
  does not support yet. Pocket Monitor currently supports the Insta360 Luna Ultra and Luna
  Pro."). The device-information read now names any camera and leaves this gate to the caller.
  The Ultra's zoom stops follow its body profile: presets 1, 2, 3, 6, 15x, telephoto at 3x.
  There is no `insta360-luna-pro` model id yet: no Luna session connects, so the Pro gets its
  profile when the session lands.

**Not built** (the rest of a Luna session, in order):

1. BLE authorization and the scheme-3 key exchange: a native P-256 and AES-GCM shim (CryptoKit /
   `javax.crypto`) on the existing Bluetooth module.
2. The encrypted credential request and the AP join (reuses the Wi-Fi module).
3. A native TCP 6666 reader that demuxes UCD2 media into the video sink registry. Only control
   messages go to JS.
4. `LunaCameraSession` on the contract, with status notifications.
5. Station mode and the multicam rules.

Each step needs a Luna Ultra to qualify. Desktop is unavailable for the same reason as Nikon.

## Gyro (phone IMU to Gyroflow)

Upstream's "gyro" is not a camera. It logs the phone's own gyroscope while the phone is rigidly
mounted on the camera, and writes Gyroflow GCSV 1.3 with a mount preset or a verified mount
calibration. It arms on camera REC.

**Built** (`src/core/gyro`, 15 tests, including upstream's shared take-status and pill vectors):

- The GCSV header and rows.
- Recovery of an abandoned partial log.
- Sample statistics and summaries.
- The take status (recording, mount moved, cut short, small gaps, not calibrated, ready).
- The monitor pill state.
- The camera-gravity solver used for mount calibration.

**Not built:**

- Native IMU capture at 100 Hz on the sensor clock, using CoreMotion and `SensorManager`.
- The take session and the arming state machine. They are pure, so porting them is next.
- The calibration flow (ring and mixed-pose check), the log store, and the pill and log screens.

None of this needs a camera other than the existing DJI session's REC state. It does need a phone
on a rig to verify drift and the timing offsets.

## Osmo Pocket 2 (protocol survey only, not built)

Upstream OpenPocketCine added a Pocket 2 protocol reference to its handbook (`8258150` to
`1cea56c`, tidied in `af4b4f4`, 2 to 10 December 2026; `handbook/src/content/docs/devices/pocket-2/`).
It is a survey of one physical Pocket 2 with the Do-It-All Handle, from DJI Mimo SoftAP captures
plus live tests from a contributor's unpublished desktop client. Firmware and Mimo versions were
not recorded. Upstream ships no Pocket 2 code, and neither does Pocket Monitor. Nothing here
has been tried on a Pocket 2.

**What is the same as our DJI path:** DUML framing, BLE `FFF4`/`FFF5` with `00/2B` and `53/10`
wake, `07/45` pairing and `07/07`/`07/0E` SoftAP credential reads on receiver `0x07`, the SoftAP
at `192.168.2.1`, the UDP 9004 8-byte link header and 40-byte handshake, H.264 Annex-B in
`Packet.VIDEO`, and the `04/05` attitude quaternion at bytes 24 to 39 (the world level can read
it the same way; yaw readouts need the 180-degree offset).

**What Pocket 2 support would take, in order:**

1. **Identity.** The Do-It-All Handle advertises model id `0x0087` (`DJIPocket-XXXXXX`).
   `src/core/ble/advert.ts` already maps product type 229 to `0x0087`, but
   `src/core/status/cameraModel.ts` has no entry for it, so it shows as an unknown camera. Add a
   `described('Osmo Pocket 2', { tcpPoke: false })` row and an additive `osmo-pocket-2` model id
   (types, `capabilities.ts`, `defaults.ts`). Compatibility copy must say the Do-It-All Handle is
   required: the body has no radio. Short settle delays after subscribe (about 0.3 s), before
   pairing (0.25 s) and before credential reads (0.8 s).
2. **Transport branch** (`src/core/transport/datalink.ts` and the native datalink): no TCP 7001
   poke; `seq = 0` on handshake and ACK packets; repeat the handshake every 0.5 s; start live view
   by piggybacking a 15-byte `02->01 00/00 [01 00]` frame (flags `0x00`) on the ACK every 0.5 s
   (without it no video arrives; `09/A8` is not used); DATA `data_count` starts at 1. Presence
   every few seconds: `00/2B [04 00]` to `0xF0`, `03/DA [05 FF FF FF FF]` to `0x03`, `02/54` clock
   sync, `07/07` to `0x1B`.
3. **Video depacketizer** (`src/core/video/depacketizer.ts` and the native readers): H.264 only,
   1280x720 (960x720 in 4:3 photo). Skip packets whose picture header has byte 9 = `0x24`
   (interleaved AAC); when byte 6 = `0xFF` the size is 24-bit (`b4 | b5<<8 | b7<<16`), seen on
   keyframes above 64 KB.
4. **Status without `00/99` topics.** Pocket 2 publishes no capability or exposure topics.
   Battery comes from `05/06` (mV, mA, 0.1 C, percent at byte 25), not `0D/02`. Exposure,
   D-Cinelike (`0x34`), zoom and mode settings come from `02/81` and classic GET commands. Modes
   switch with `02/6A`/`02/6C` + `02/10` (not `02/E1`); 2.7K is resolution `0x1F`.
5. **Controls.** Zoom is `02/34` (`08 00 00 <speed> <dir>` at about 20 Hz, `08 00 00 00 00` stops,
   `09 00 00 00 00` reads); `02/B8` is accepted but does nothing. Gimbal modes `04/4C` use second
   byte `0x00` and answer `0x06` when already in that base mode (still send `04/50`). `04/05` is
   45 bytes with yaw offset 180 degrees. `04/01` tilt is inverted and pan never flips; Mimo uses an
   8-byte `04/0C` velocity stick instead. ActiveTrack is `02/A6`/`02/A5` with `02/89` boxes.
6. **Media.** No HTTP server on port 80. A TCP 6001 backend: enter media mode with `02/10 [07]`,
   `07/45` auth to `0x1B`, 1 Hz keepalive, `00/26` requests on UDP and `00/27` manifests (67- or
   63-byte records) and chunks on TCP, transfers sliced to 1 MB or less. Favourites are `02/BF`
   byte 1; delete is `00/28` with `1 + 4N + 9` bytes, only inside media mode.
7. **Not covered by the survey:** station mode (`07/48`/`07/47`), livestream provisioning,
   charging state, manifests over 45 files, cold sleep and wake, and long thermal runs. USB-C
   enumerates as mass storage only (no UVC), so the desktop USB path does not apply.

Each step needs a Pocket 2 with the Do-It-All Handle on a phone to qualify, on iOS and Android.

## Verification and licences

- **Tests:** `npx vitest run src/core/nikon src/core/insta360 src/core/gyro src/core/cameras
  src/camera/nikon`. A fake Nikon body drives the full session over the byte socket, including
  the body settings, EV, a refused record start and a live-view prohibition.
- **Kotlin:** `PocketTcpModule` is compiled with `:pocket-native:compileDebugKotlin`.
- **Swift:** `PocketTcpModule.swift` is reviewed but not compiled here.
- **Licences:** upstream's Luna MIT reference notice (diamondfsd/luna-ai-cut) is carried in
  `THIRD-PARTY-NOTICES.md`. No Nikon or Insta360 SDK, binary or proprietary document is used.
