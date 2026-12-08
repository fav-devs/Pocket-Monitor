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

## Summary

| Capability | Winner | Built this wave |
| --- | --- | --- |
| Adding cameras, and how many | Upstream's admission rules, our add sheet | Admission before any session; "Not supported" rows |
| Layouts | Ours | None |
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

## Verification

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
