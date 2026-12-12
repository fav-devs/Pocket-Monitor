# Multiview: Pocket Monitor and upstream compared

This note compares Pocket Monitor's Multiview with upstream's, one capability at a time. It says
which side wins and what this wave built. "Upstream" means two projects. OpenCine has the
Multiview host and its rules (`MultiviewCoordinator`, `ResourceAdmission`, the station
commissioner). OpenPocketCine is the phone app built on it. Both are Apache-2.0. The rules ported
here come from OpenCine commits `1b5e10dc`, `de636dd1`, `459f2b1c`, `dbfbed4f`, `c90c8770`,
`664ff62d`, `ecbc7405` and `a6043a80`, plus OpenPocketCine's Multiview behaviour. No upstream UI
code was copied.

Code:

- Rules: `Apps/Mobile/src/core/multicam/` (`policy.ts`, `stageMonitor.ts`, `recovery.ts`,
  `recordAll.ts`, `stageJournal.ts`).
- Stage host: `Apps/Mobile/src/camera/multiview/MultiviewCoordinator.ts`.
- UI: `Apps/Mobile/src/features/multiview/`.

Related: [watcher relay](watcher-relay.md) and
[multicam networking research](research-multicam-networking.md).

Wave 2 (OpenCine `cb2c8653..09ac86b4`) added layouts, tile tools, the timecode jam and
Reconnect last cameras. Its choices are in [Wave 2](#wave-2-opencine-cb2c865309ac86b4) below.

## Summary

| Capability | Winner | Built this wave |
| --- | --- | --- |
| Adding cameras, and how many | Upstream's admission rules, our add sheet | Admission before any session; "Not supported" rows |
| Layouts | Ours, plus upstream's layouts and drag order (wave 2) | Wave 2: Side by side, 3 × 2, 4 × 2, a Layout sheet, drag to reorder |
| Per-tile controls and looks | Ours, plus upstream's tile affordances | "…" options button on every tile, battery on tiles, resolved LUT label |
| Audio | Tie (both muted) | None |
| Focus / solo tile | Ours | None |
| Record all | Ours (strict); upstream's freshness rule noted | Feeds stay out of Record all |
| Connection model | Tie; upstream's path watch wins | Path-loss clock and "Shared network unavailable" |
| Per-camera repair | Upstream's gates, our budget | Foreground grace, path hold, address memory, final duplicate |
| Seams | Upstream's policy seam | `MultiviewCameraPolicy` and `admissionReasons` in core |
| Bandwidth and decoder limits | Upstream | `ResourceAdmission` port |
| Sharing to other screens | Ours | Shared feeds as Multiview tiles |
| Desktop | Ours (upstream has none) | None; desktop stays demo-only |

## Capabilities

### Adding cameras, and how many

- **Ours:** an add sheet lists the paired cameras and the shared Wi-Fi network form. Up to four
  slots. Duplicate cameras were refused by id. Any paired model could be tried. A camera that
  could not show a picture failed only after joining.
- **Upstream:** `ResourceAdmission` runs before anything connects. It checks four things:
  - the camera policy's qualification (preview models qualify, listed models without preview
    need the experimental switch, and an unknown model blocks);
  - free entries;
  - decoders and bandwidth;
  - the network (one shared network per stage).
- **Winner:** upstream's rules, with our sheet.
- **Built:**
  - `djiMultiviewPolicy` and `admissionReasons` (`policy.ts`). The coordinator's `add()` refuses
    a camera before it makes a session and shows upstream's copy. For example: "Multiview preview
    is not available for this camera model yet."
  - The add sheet keeps blocked cameras, disabled at the end of the list, with "<model> · Not
    supported".
  - Osmo Action 6 is listed but refused (no preview). Pocket 3, Pocket 4, Pocket 4 Pro and Nano
    qualify.
- **Not built:** upstream's experimental path for models without preview ("Wi-Fi join verified ·
  Preview not supported yet"). The policy takes an `experimental` flag, but no setting turns it
  on.

### Layouts

Wave 2 changed this: see [Wave 2](#wave-2-opencine-cb2c865309ac86b4).

- **Ours:** four persistent slots in a Grid or a Center stage layout, plus Fit/Fill. Changing the
  layout moves the pictures and never recreates them. The top bar counts the cameras on the stage
  (`3/4`).
- **Upstream:** a fixed grid. Double-tap opens that camera's full Live View and leaves
  Multiview.
- **Winner:** ours. No change.

### Per-tile controls and looks

- **Ours:** each tile has its own look: a LUT (Auto, Mono, Contrast, Warm, Cool) and its own
  assists (peaking, zebra, false colour). Center stage shows the selected camera's own live
  controls.
- **Upstream:** a "…" options button on every tile. Battery, timecode and storage on the tile.
  One LUT toggle in the toolbar for all tiles, and DISP to hide the chrome.
- **Winner:** our per-tile looks. Upstream's options button is easier to find than our
  tap-to-select.
- **Built:**
  - A "…" options button on every occupied tile (32 pt, 24 pt when compact, with a larger hit
    area). It opens that tile's sheet.
  - A battery gauge in each tile's top row.
  - The LUT toggle now shows what Auto resolves to (for example "Auto · Off for Rec.709").
- **Not built:** a global LUT toggle and DISP. Per-tile looks cover the first. DISP is a small
  follow-up.

### Audio

- **Both:** tiles play no audio. Four camera tracks at once would be noise. Neither side has a
  "listen to this tile" control. No change.

### Focus / solo tile

- **Ours:** Center stage makes one tile large and puts that camera's live controls (exposure,
  white balance, zoom and so on) beside it. The other tiles keep running.
- **Upstream:** double-tap leaves Multiview for that camera's Live View.
- **Winner:** ours. The operator never loses the other pictures.

### Record all

- **Ours:** `planRecord` sends start or stop only to tiles in a known state. It waits up to 8 s
  for each camera to confirm, and reports the cameras that did not.
- **Upstream:** the same idea. A tile's record state counts as fresh only for 3 s after its last
  report.
- **Winner:** ours, which is stricter about confirmation.
- **Built:** shared feeds stay out of Record all. A feed's own sheet can record, but only when
  this phone holds control of that feed.
- **Not built:** upstream's 3 s freshness timestamp. Our confirmation window covers the main
  case.

### Connection model (station, access point, hotspot)

- **Both:** Multiview works only in station mode. Every camera joins one shared Wi-Fi network
  (a router or a phone hotspot) through the Bluetooth commissioner. Access-point mode stays
  single-camera.
- **Upstream** also watches the network path. It holds repairs while the phone is off the
  shared network, and after 45 s it shows "Shared network unavailable…".
- **Winner:** upstream's path watch.
- **Built:**
  - `PathLossClock` (`stageMonitor.ts`) and a `pathReady` dependency on the coordinator. On
    phones, `phoneOnNetwork(ssid)` reads the current SSID and falls back to "has a LAN
    address".
  - Station tiles hold while the path is down. After 45 s they end with "Shared network
    unavailable. Rejoin it, then reconnect this camera." Reconnect starts them again.
  - Until the first path answer arrives, station repairs wait.

### Per-camera repair and recovery

- **Ours:**
  - `RecoveryBudget`: 2 attempts, reset after 30 s healthy.
  - A 60 s repair deadline.
  - A serial Bluetooth turn, so only one camera commissions at a time.
- **Upstream:**
  - repair only in the foreground, after a 3 s grace;
  - a removed camera's last address is offered back only to that same camera;
  - a duplicate host is final;
  - reconnect tries the known address first, then commissions again;
  - close returns cameras in parallel and journals unfinished returns. It shows "Camera is not
    ready to pair again" for a deferred return, and offers "Close anyway".
- **Winner:** both. We keep our budget and turn, and add upstream's gates.
- **Built:**
  - `repairAllowed` with `setApplicationActive` (fed by `AppState`).
  - `AddressMemory`.
  - `hostHeldElsewhere`: a duplicate host fails at once, with the budget exhausted and the host
    not stored.
  - The deferred-pairing copy.
  - An exit sheet that shows "Cameras not returned" with **Close anyway** and **Try again**.
- **Not built:**
  - Upstream's two-pass native probe, which excludes the other members' hosts. Our native join
    makes one probe pass, and that code belongs to the native session.
  - LAN-first reconnect without Bluetooth.

### Seams between tiles

- **Code seams:** upstream splits the host into a member link, a camera policy, a station
  commissioner and a host path. Ours has one coordinator with injected dependencies
  (`createSession`, `pathReady`, `policy`, `budget`). We ported the policy seam, because it
  holds the rules. The other seams are upstream's restructuring and add nothing a test here
  needs.
- **Visual seams:** both draw tiles with a fixed gap between them. Ours is laid out in
  `multiviewLayout.ts`. No change.

### Bandwidth and decoder limits

- **Ours:** a fixed four slots.
- **Upstream:** admission checks the decoders and the bits per second against a budget.
- **Winner:** upstream.
- **Built:** `AdmissionBudget` (entries, decoders, bits per second). The coordinator counts one
  decoder for each picture tile. The default budget is four entries and four decoders. Per-model
  bitrates are not filled in yet, so the bandwidth check does not run until a budget gives one.

### Sharing to other screens

- **Ours:** the watcher relay. A phone shares its live picture, and other phones watch it and
  can request control. The native watchers are keyed by session, so several can run at once.
- **Upstream:** sharing is not available from Multiview tiles.
- **Winner:** ours.
- **Built:** shared feeds as Multiview tiles. The add sheet has a "Shared feeds" group, listing
  the relay hosts it finds while open. A feed tile:
  - shows an eye in its name;
  - takes no Bluetooth turn and stays out of Record all;
  - has a sheet with **Request control**, then Record or Stop recording and **Release control**
    once control is held.

  The web demo simulates a feed with the studio scene.

### Desktop

- **Ours:** the desktop app uses the same web UI. Multiview runs in demo mode there. The Rust
  relay runs one watcher session into one picture hub.
- **Upstream:** has no desktop Multiview.
- **Winner:** ours, by default.
- **No change.** Shared feeds are hidden on the desktop (`FEEDS = !desktopCameraEnabled`) until
  the Rust relay can run more than one watcher at once.

## Wave 2 (OpenCine cb2c8653..09ac86b4)

Rules ported from OpenCine `de3c4ba3`, `7d57c73a`, `d7117d65`, `6b04e344`, `cd1749f7`,
`e5623d16`, `fede2839` and `3c0c1c2a` (Apache-2.0), with upstream's test vectors. No upstream
SwiftUI or Compose code was copied.

Code:

- Rules: `src/core/multicam/stageLayout.ts`, `timecodeJam.ts` (with
  `fixtures/multicam-timecode-jam.tsv`, copied from upstream) and `sightings.ts`; the guide pack
  in `src/core/media/framing.ts`.
- Stage: `src/camera/multiview/stage.ts` (layout, order, remembered cameras, all-tiles looks) and
  `timecodeTargets.ts` (one jam target per tile).
- UI: `src/features/multiview/StageSheets.tsx` (Layout and Timecode sheets), `MultiviewTile.tsx`,
  `MultiviewScreen.tsx`.

| Capability | Winner | Built |
| --- | --- | --- |
| Layouts | Upstream's set, our geometry | Center stage, Side by side, 2 × 2, 3 × 2, 4 × 2 |
| Tile order | Upstream | Long press and drag; tile letters; Move earlier / later |
| Slots | Ours on phones, upstream's eight in the demo | Phones 4; web and desktop demo 8 |
| Guides, false colour, meters on tiles | Ours per tile, plus upstream's stage switches | Per-tile toggles and Every tile switches |
| Guide ratios | Ours (one set, shared with Live View) | The frame guide pack in the shared Guides options |
| Timecode jam | Upstream's rules | Plan, write together, read back; DJI says it cannot |
| Quiet cameras, reconnect last | Upstream | 20 s sighting lifetime; Reconnect last cameras |

### Layouts and order

- **Upstream:** Center stage, Side by side, 2 × 2, 3 × 2 and 4 × 2 from a layout picker. 3 × 2
  is offered only past four slots and 4 × 2 past six. Choosing a layout keeps every camera on a
  shown tile. A drag swaps two tiles' positions; tiles carry letters (A, B, …) by position. A
  camera that joins past the shown tiles grows the layout or moves onto an empty tile.
- **Ours before:** Grid and Center stage, toggled from the rail.
- **Winner:** upstream's set and rules; our geometry. Our 2 × 2 keeps 16:9 cells (upstream fills
  the stage) and a portrait phone shows 2 × 2 as four rows.
- **Built:**
  - `stageLayout.ts`: `offeredLayouts`, `layoutCapacity`, `layoutCells`, `moveSlot`,
    `revealOccupied`, `chooseLayout`, `tileLetter`, `firstFreeSlot`. The order is stored only
    when it is not slot order.
  - The Layout rail button opens a Layout sheet. Its caption names the layout (Stage, Side, 2×2,
    3×2, 4×2). A layout with fewer tiles than cameras is greyed. Tapping a tile in a grid
    still shows it large in Center stage.
  - Drag: long press a tile, then drag it onto another tile or an empty well to swap them. A long
    press without a drag opens the tile's options, as before. Screen readers get Move earlier and
    Move later.
  - Add puts a camera on the first free tile in the operator's order.
  - Center stage shows the cameras and one empty tile in its strip, not every empty slot.
- **Slots:** a phone keeps four slots (its decoder and radio budget), so it offers Center stage,
  Side by side and 2 × 2. The web preview and the desktop app (both demo cameras) have eight
  slots and offer all five. The coordinator takes its slot count from its admission budget, so a
  phone can grow later without UI changes.

### Guides, false colour and audio meters on every tile

- **Upstream:** stage-wide switches for Guides (with a matte), False colour and Audio meters,
  meters on by default, and one LUT switch for all tiles.
- **Ours before:** a look per tile (LUT, peaking, zebra, false colour, mono). No guides or meters
  on tiles.
- **Winner:** ours, with upstream's switches added. Each tile keeps its own look. The Every tile
  switches write the same change into every camera's look; a stage where only some tiles have a
  tool reads "Some". This is also the all-tiles LUT switch deferred in wave 1.
- **Built:**
  - Per tile (the tile's options sheet): Guides and Audio meter, beside Peaking, Zebra, False
    Color and Mono. Meters default on, as upstream; guides default off.
  - Layout sheet, Every tile: LUT, Guides, False Color, Audio meters, and Frame lines (the app's
    Guides options, with the ratio badge).
  - Guide ratios are the app's own (shared with Live View) rather than a separate Multiview set:
    one place to choose the taking frame. Tiles draw lines and the matte only: no tags and no
    safe areas (as upstream), so the tile's pills stay readable.
  - The meter is a small stereo bar on the tile's leading edge. It hides on a tile too small to
    hold it.
  - Cost on web and desktop: each tile is already its own WebGL picture; guides are one SVG per
    tile, and each meter has its own 20 Hz tick. Every tool is off per tile, so a heavy stage can
    turn them off together.
- **Frame guide pack (`d7117d65`), in Live View too:** guide and matte opacity, frame scale, 3:2
  and a Custom ratio (0.25–4.0), the taking frame solid and the others dashed, a badge
  ("2.39+2"), a 4x4 grid, 1.25x desqueeze and SMPTE safe areas at 93 % / 90 % (older saves move
  once).

### Timecode jam

- **Upstream:** a TC tool opens the Timecode Jam panel: Rec Run or Free Run, a start (00, 01,
  10 hours or the current time), every camera with its readiness, and one jam. All writes go out
  before any is awaited; after 1.5 s the panel reads each camera back. Free Run passes within a
  second, Rec Run within a frame. Upstream sends the write only to bodies that take it; its DJI
  layer reads `timecode_info` and never sets it.
- **Winner:** upstream's rules. **Built:** `timecodeJam.ts` (plan, values, verification,
  summary, the run) tested against upstream's fixture, and a TC rail button with a Timecode
  sheet: mode, start presets and a typed HH:MM:SS:FF, a row per camera (its status, then its
  outcome and running timecode), the summary and the jam button.
- **DJI:** our DJI protocol layer has no timecode write, and upstream proves none. So
  `CameraController.setTimecode` is optional and absent on DJI sessions; a DJI tile reads
  "Can't set timecode", and when no camera can, the sheet says so. Nothing is sent to a DJI
  camera.
- **Demo:** demo cameras simulate the write (a short, uneven delay; refused during a take) and
  run the jammed count, so the jam verifies. The demo Nano has no timecode and reads "Can't set
  timecode". Shared feeds are not listed.
- **Nikon:** the Nikon session implements `setTimecode` (Nikon rows), but Multiview does not
  admit Nikon bodies yet.

### Quiet cameras and Reconnect last cameras

- **Upstream:** a camera not heard for 20 s leaves the found list until it is heard again.
  Reconnect last cameras re-adds the last stage's cameras that are found again, each in its
  remembered slot when free, else the first free slot.
- **Winner:** upstream. **Built:**
  - `SightingBook`: a camera counts as heard when its `lastSeen` changes, on the reader's clock.
    The phone scan now reports an unchanged camera every 2 s, so a camera that is still
    advertising stays listed.
  - The stage remembers its last cameras (`remembered`) after they leave.
  - The Add sheet shows **Reconnect last cameras · N cameras found** when any of them is heard
    (demo: always). The empty stage's Reconnect last button uses the same plan and the operator's
    order.

## Verification

### Wave 2

- `npx tsc --noEmit`: clean.
- `npx vitest run`: 97 files and 1,192 tests pass, among them `timecodeJam.test.ts` (upstream's
  fixture), `stageLayout.test.ts` (layouts, drag, Reconnect last, sightings),
  `guidePack.test.ts`, `timecodeTargets.test.ts` (DJI unsupported, Nano unsupported, demo jam),
  and new coordinator and layout cases.
- Web screenshots (dark, 2x) at 393x852, 852x393 and 1440x900: each layout, the Layout sheet,
  guides and meters, and the Timecode sheet before and after a jam.

**Not proven on a device.** Check on phones: drag to reorder on iOS and Android, meters on four
live DJI tiles, a DJI tile reading "Can't set timecode", a camera leaving the Add list 20 s after
it is switched off, and Reconnect last cameras after closing Multiview.

### Wave 1

- `npx tsc --noEmit`: clean.
- `npx vitest run`: 81 files and 956 tests pass. These include:
  - 30 multicam core tests (`stageRules.test.ts` and the existing journal, recovery and record
    tests);
  - 23 coordinator tests: admission, address memory, final duplicate, foreground grace, path
    loss and its return, feeds, and the exit copy;
  - 3 add-sheet tests.
- Web screenshots (dark, 2x) at 393x852, 852x393 and 1440x900: the grid, the tile options, the
  add sheet and a feed tile.

**Not proven on a device.** Check these on phones:

- Path loss on real Wi-Fi.
- Returning from the background.
- The same camera added twice.
- Action 6 refused.
- Feeds from two phones.
- Close anyway and Try again.
- The options button.
