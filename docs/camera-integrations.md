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
| Tap focus | offered | unknown / hidden | offered / simulated |
| Codec and colour, recording format | offered | offered / readout | offered / simulated |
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
2. Tap focus (ChangeAfArea and the AF box overlay), the shutter-angle drum, and the
   codec/format pickers (readout for now).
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

## Verification and licences

- **Tests:** `npx vitest run src/core/nikon src/core/insta360 src/core/gyro src/core/cameras
  src/camera/nikon`. A fake Nikon body drives the full session over the byte socket.
- **Kotlin:** `PocketTcpModule` is compiled with `:pocket-native:compileDebugKotlin`.
- **Swift:** `PocketTcpModule.swift` is reviewed but not compiled here.
- **Licences:** upstream's Luna MIT reference notice (diamondfsd/luna-ai-cut) is carried in
  `THIRD-PARTY-NOTICES.md`. No Nikon or Insta360 SDK, binary or proprietary document is used.
