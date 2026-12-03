# Clip metadata: markers, tags, shoots and the sidecar

Pocket Monitor lets the operator mark moments while recording, tag and annotate clips, group them
into shoots, and hand all of it to an editor next to the clip. This document is the spec of the
sidecar file (format v1) and of how the app fills it. AI Cut (Sondr) is the first reader: §6 is
the hand-off that delivers clips and sidecars to it, and how AI Cut maps them onto its model.

Code: `Apps/Mobile/src/core/markers/` (pure, tested), `src/state/clipMeta.ts` (storage),
`src/features/markers/` (capture, UI, files). Desktop: `pm_controller::sidecar`,
`pm-desktop/src/media.rs` (`media_sidecar`, `markers_save`). Schema:
[`clip-metadata.schema.json`](clip-metadata.schema.json).

## 1. Making markers while recording

| Where | How |
| --- | --- |
| Live view | The **Marker** button (flag), shown while recording. A movable item of the live layout (`marker`, default under REC / timecode at the picture's leading top corner). Its badge counts this take's markers. |
| Keyboard | **M** (web, and the desktop app through Rust `keys::route` → `UiAction::Marker`). Mirror moved from M to **I**. |
| Gamepad | **Menu** (Start / Options) on phones, web and the desktop (`pad::PadButton::Menu` → `PadAction::Marker`). |
| Hand gestures | The action **Add marker** (`GestureAction::Marker`, key `marker`) in the gesture map. Not mapped to any gesture by default. |

Each marker shows a toast for four seconds: `Marker 3 · 00:41` and chips (Good, Bad, Hook,
B-roll, Retake, then the operator's own tags). A chip tags the marker (again: untags) and sets
its colour. Not recording: the toast says `Not recording` and nothing is stored.

### Timing

A marker's time is the take's position by the **camera's own recording clock**, so it lands on
the right frame of the file:

- The camera reports the take's elapsed seconds (`RecordingState.elapsedSec`, the status push's
  `recordElapsedSec`). When it steps to `E`, the camera's `E`-th second has just begun, so
  `now − E` estimates the first frame plus the report's delay. The earliest estimate wins
  (least delayed), and between reports the phone clock carries the fraction, kept inside
  `[E, E + 1)` of the last report (`core/markers/clock.ts`).
- A camera that reports no elapsed time falls back to the phone's clock from when REC was seen,
  backdated by `PHONE_START_OFFSET_SEC` (0.15 s: REC rides the 5 Hz status push). Such markers
  carry `take.timeSource: "phone"`. This offset is an estimate; check it on hardware.
- `frame = round(time × fps)` at the take's frame rate.

### Takes and matching

REC on opens a **take**: its start, the format (fps, resolution, colour, codec), the camera, the
active shoot, a take number (per shoot, else per day) and the files listed before it. Markers go
on the take. REC off closes it with the camera's elapsed time as its length. Takes are persisted,
so they survive an app restart.

Whenever the camera's library lists, waiting takes are matched with files
(`core/markers/takes.ts`):

- **time**: the file's own time (DJI names files after their start) within 2 min of the take's
  start or stop;
- **duration**: within max(1.5 s, 3 %) of the take's;
- **novelty**: a file not listed when the take began and newer than every file that was — this
  carries the match when the camera's clock is off, as long as the duration agrees;
- best fits first, one take per file, takes from another camera wait for that camera.

A matched take gives its clip the markers, the shoot and the take; it then leaves the waiting list.

## 2. In the library and playback

- Playback: marker pins on the filmstrip (tap seeks, hold edits label / tag / colour / delete); a
  **Markers** tool opens the clip's markers (tap to seek, hold to edit, **Add marker at the
  playhead**), tags, notes and shoot. The desktop's inspector shows the same section. Rating and
  favourite are the existing ones.
- Library: a marker count on each tile, tag chips under the categories (clips carrying every
  chosen tag; clip tags and marker tags both count), a shoot filter, **Group by shoot** in Sort and
  view, and search over tags, notes, marker labels and the shoot's name and folder.
- Selection → **More**: Move to shoot, Tags, Export markers.
- Shoots: from the live view's settings panel (Camera tab, **Shoot**) and the library (folder
  button): start one (name + optional folder path like `Vlog/Tokyo/Day 2`), make one active,
  rename, end. Clips recorded while a shoot is active join it.

## 3. Storage

`src/state/clipMeta.ts`, key `pm.clipMeta.v1` in the app's persisted storage (AsyncStorage: app
storage on iOS / Android, localStorage on web and in the desktop app's web view), versioned and
read defensively (a damaged entry is dropped, never thrown). Entries are keyed by the media item
id, which is the same for a clip on the camera and its copy on the phone, and carry the camera
file's identity (name, size, time, format, camera). A clip listed under another id is found by
its file name and size. Nothing in it is logged; it leaves the device only in a sidecar or an
export the operator makes.

## 4. The sidecar, format v1

One JSON file per clip, UTF-8, named **`<clip basename>.pocketmeta.json`**
(`DJI_20261127100000_0001_D.MP4` → `DJI_20261127100000_0001_D.pocketmeta.json`), beside the clip.

```json
{
  "format": "pocket-monitor.clip-metadata",
  "version": 1,
  "app": { "name": "Pocket Monitor", "version": "0.1.0", "platform": "ios" },
  "writtenAt": "2026-11-27T10:02:11.000Z",
  "clip": {
    "fileName": "DJI_20261127100000_0001_D.MP4",
    "createdAt": "2026-11-27T10:00:00.000Z",
    "durationSec": 41.2,
    "fps": 30,
    "width": 3840,
    "height": 2160,
    "colorMode": "dlog-m",
    "codec": "h265",
    "sizeBytes": 51500000,
    "camera": { "model": "osmo-pocket-3", "name": "Pocket 3", "serial": "SN…" }
  },
  "markers": [
    { "id": "m…", "time": 3, "frame": 90, "label": "", "tag": "Good", "color": "green", "createdAt": "2026-11-27T10:00:03.010Z", "source": "key" },
    { "id": "m…", "time": 12.4, "frame": 372, "label": "Laugh", "tag": "Hook", "color": "yellow", "createdAt": "2026-11-27T10:00:12.400Z", "source": "button" }
  ],
  "tags": ["B-roll"],
  "rating": 4,
  "favorite": true,
  "notes": "Wide of the market",
  "shoot": { "id": "s…", "name": "Tokyo", "folderPath": "Vlog/Tokyo/Day 2" },
  "take": { "id": "t…", "number": 3, "startedAt": "2026-11-27T10:00:00.020Z", "timeSource": "camera" }
}
```

| Field | Meaning |
| --- | --- |
| `format`, `version` | Always `pocket-monitor.clip-metadata`; `1`. A reader reads a newer version as far as it understands it. |
| `app` | Writer, its version, `ios` / `android` / `web` / `desktop`. |
| `clip` | The clip's identity as the camera wrote it. Unknown values are `null`. `camera.model` uses the app's ids (`osmo-pocket-3`, `osmo-pocket-4`, `osmo-pocket-4-pro`, `osmo-nano`, `osmo-action-6`). `derivedFrom` (only on a clip exported from the editor): the source file and the kept range in its seconds. |
| `markers[]` | Sorted by time. `time`: seconds from the clip's first frame (ms precision). `frame`: nearest frame at `clip.fps`. `tag`: one tag or `null`. `color`: `blue cyan green yellow red pink purple cream` (DaVinci Resolve's names). `source`: `button key gamepad gesture playback import`. |
| `tags` | Clip tags (≤ 32 characters each). Marker tags are on the markers. |
| `rating`, `favorite` | 0 unrated, 1–5; the star. |
| `notes` | Free text. |
| `shoot` | `folderPath` is `/`-separated folders; empty means use `name`. `null` outside a shoot. |
| `take` | Take number in its shoot (or day), the first frame by the recording phone's clock, and whether marker times follow the camera's clock (`camera`) or the phone's (`phone`). `null` for clips this app did not see recorded. |

Rules:

- **Forward compatible.** Readers keep every field they do not know — at the top level and inside
  `app`, `clip`, `shoot`, `take` and each marker — and writers put them back unchanged
  (`parseSidecar` → `buildSidecar` round-trips them; tested).
- Times are ISO 8601 UTC; durations and positions are seconds.
- Writers replace the whole file (the desktop writes a `.part` file, then renames).
- Built-in tag colours: Good green, Bad red, Hook yellow, B-roll cyan, Retake purple, the
  operator's own pink, none blue.

### Where sidecars are written

| When | Where |
| --- | --- |
| A clip is downloaded to the phone | Beside the downloaded original, and a copy in `Documents/Sidecars/`. Rewritten whenever its metadata changes. |
| Downloaded in the desktop app | Beside the cached original (`media_sidecar`: now if the original is cached, else when its download lands). |
| Saved to Photos | Photos takes no sidecar: the copy in `Documents/Sidecars/` (and the app's storage) keeps it. |
| Exported from the clip editor | `<export name>.pocketmeta.json` in `Documents/Sidecars/`, markers moved back by the trim start and those outside the trim dropped, `clip.derivedFrom` set. |
| Shared | The share sheet gets the clip, then its sidecar (Settings → Media → **Send markers file**, on by default). On web both download. |
| Sent to AI Cut | Into the batch beside the clip (§6), with `handoff.json`. |
| Web (browser) | No file system: sidecars travel through share / download only. |

A clip copied in with a sidecar beside it takes that sidecar's metadata (markers merged by id).

## 5. Export markers

Library → select clips → More → **Export markers**. Phones open the share sheet, the browser
downloads, the desktop saves to `Videos/Pocket Monitor/Markers/` (never over an earlier file).

| Format | Contents |
| --- | --- |
| Final Cut Pro (FCPXML 1.10) | One event (the shoot, else "Pocket Monitor"); each clip an `asset-clip` referencing `./<file name>` (relink on import), with `marker`s (value = label / tag / "Marker N", note = tag · label), clip tags as a `keyword`, favourite (or 4–5 stars) as a `rating`, notes as `note`. NTSC rates are 1001-based. |
| DaVinci Resolve (EDL) | A marker EDL for *Timeline → Import → Timeline Markers from EDL*: the clips end to end from 01:00:00:00 at the first clip's rate, one event per marker, `|C:ResolveColor… |M:name |D:1`. For one clip, put it at 01:00:00:00 on a timeline and import. |
| DaVinci Resolve (CSV) | `File Name, Marker Name, Notes, Color, Source In, Duration, Frame, Seconds, Keywords, Clip Tags, Rating`, clip time. |
| Premiere Pro (CSV) | Premiere's marker export columns `Marker Name, Description, In, Out, Duration, Marker Type`, then `File Name`. |

Timecodes are non-drop at the clip's rate rounded to a whole number.

## 6. Hand-off to AI Cut

Pocket Monitor delivers clips with their sidecars to AI Cut (Sondr) as **batches**. Pocket Monitor
is the sender and is implemented; the receiver lives in AI Cut.

Code: `Apps/Mobile/src/core/handoff/` (manifest, batch planning, outbox, modes; pure, tested),
`src/state/handoff.ts` (mode and outbox, key `pm.handoff.v1`), `src/features/handoff/`
(orchestration, toast, `sender.ts` for phones, `sender.web.ts` for desktop and browser),
`modules/pocket-native/{ios/Handoff,android/…/handoff}/PocketHandoffModule.*`,
`plugins/with-sondr-handoff.js`. Desktop: `pm_controller::handoff` (the writer) and
`pm-desktop/src/handoff.rs` (`handoff_status`, `handoff_send`).

### 6.1 The batch

One folder per batch:

```
<inbox>/<id>/
  DJI_20261203_0001.MP4
  DJI_20261203_0001.pocketmeta.json
  handoff.json
```

`handoff.json` (format `pocket-monitor.handoff`, version 1):

```json
{
  "format": "pocket-monitor.handoff",
  "version": 1,
  "id": "6f1c2d3e-…",
  "createdAt": "2026-12-03T10:15:00.000Z",
  "source": { "app": "Pocket Monitor", "appVersion": "1.4.0", "platform": "ios" },
  "items": [
    { "clip": "DJI_20261203_0001.MP4", "sidecar": "DJI_20261203_0001.pocketmeta.json",
      "sizeBytes": 412345678, "shootFolder": "Client/Day 1" }
  ]
}
```

- `id` is a UUID; it names the folder and is the batch's identity (AI Cut dedupes on it).
- `platform` is `ios`, `android`, `windows`, `macos` or `linux`.
- `shootFolder` is the sidecar's `shoot.folderPath`, else `shoot.name`, else `null` (empty, `.`
  and `..` path parts dropped).
- Only videos are sent; photos are skipped. Every clip carries its sidecar (the app always has
  one: at least the clip's identity), so `sidecar` is `null` only for a manifest written by
  another sender.
- File names are unique within a batch (`name (2).MP4`, case-insensitive).
- Atomic: a sender writes `<inbox>/.partial-<id>/` and renames it to `<inbox>/<id>/` when every
  file is in. AI Cut ignores `.partial-*` folders and reads `handoff.json` last.

### 6.2 Routes

| Platform | Route | Details |
| --- | --- | --- |
| iOS | App Group `group.video.sondr.shared`, `<container>/Inbox/` | Each clip cloned (APFS `clonefile`), else copied after a free-space check (clip size + 200 MB). Then `sondr://import?source=pocketmonitor&batch=<id>` (`LSApplicationQueriesSchemes` has `sondr`). Not installed: the batch stays in the inbox ("AI Cut isn't installed · clips wait in its inbox"). No App Group in this build: the share sheet, one clip then its sidecar. |
| Android | Explicit `ACTION_SEND_MULTIPLE` to `video.sondr.app` | Type `*/*`; `EXTRA_STREAM` = content URIs [clip, sidecar, …, `handoff.json`], the same in `ClipData`; `FLAG_GRANT_READ_URI_PERMISSION`; extra `video.sondr.extra.SOURCE = "pocketmonitor"`. URIs come from expo-sharing's FileProvider (`${applicationId}.SharingFileProvider`). Files are staged under `cache/handoff/<id>/` by hard link (else copy) so their display names match the manifest; staging older than 48 h is removed. `<queries><package android:name="video.sondr.app"/>` in the module manifest. Not installed: the chooser. |
| Windows / macOS / Linux | `<Videos>/Sondr/Inbox/` | Videos = `FOLDERID_Videos`, `~/Movies`, XDG videos. Clips hard-linked from the media cache when on the same volume, else copied. The clip must be downloaded first (Rust finds it by media id). No free-space check: a full disk fails the copy and the partial folder is removed. |
| Browser | Stand-in | Writes nothing; for screenshots and UI checks. |

### 6.3 When batches are made

Settings → Media → **Send to AI Cut**: Off (default) / Ask / Automatic.

- **Automatic**: every run of downloads from the camera (it ends when nothing has been downloading
  for 2.5 s) becomes one batch, and every editor export becomes its own batch. Written to the inbox
  without opening AI Cut. On Android, where a send opens another app, nothing is sent on its own:
  the "Send N to AI Cut" toast appears instead (as on iOS without the App Group).
- **Ask**: the same batches wait in the outbox and the toast "Send N to AI Cut" offers to send
  them. Sending sends everything waiting as one batch.
- **Off**: nothing is collected. Manual sending still works.
- **Manually**, in any mode: Library → Select → More → **Send to AI Cut**, and the playback share
  menu (**Send to AI Cut**). Clips not yet on the device are downloaded first. On iOS a manual
  send opens AI Cut; an automatic one does not.

Waiting batches show as "N waiting for AI Cut" in the library and in Settings → Media (Send /
Clear). In Automatic, a batch a restart cut short is written again on the next start (iOS with the App Group, desktop). Sent batches
are kept 14 days (at most 30); at most 50 wait.

### 6.4 Signing (iOS)

The App Group entitlement must be in Pocket Monitor's provisioning profile, so it is added only
when the build can be signed with it: `POCKET_SONDR_APP_GROUP=1` at prebuild, or the plugin
option `"entitlement": true`, or `ios.appleTeamId` set in `app.json` (and `entitlement` not
`false`). Without it the app builds and signs as before and uses the share sheet. To turn it on:

1. In the Apple Developer account that signs both apps, create the App Group
   `group.video.sondr.shared` and add it to both App IDs (Pocket Monitor and AI Cut).
2. Regenerate the profiles, set `ios.appleTeamId` (or `POCKET_SONDR_APP_GROUP=1`) and prebuild.
3. AI Cut registers the `sondr` URL scheme and reads `<container>/Inbox/`.

The group goes on the app target only; the widget keeps its own group.

### 6.5 How AI Cut maps the sidecar

How the sidecar maps onto AI Cut's model (`packages/editor-core/src/model/{media,timeline}.ts`):

| Sidecar | AI Cut |
| --- | --- |
| `markers[]` | **Clip markers** on the media asset, in source time: a new optional `MediaAssetData.markers?: { id; time: MediaTime; label?; tag?; color? }[]` (`MediaTime` = `round(time × 120 000)` ticks). Like `beatMarkers` on audio elements they stay in source time, so trims, splits and speed changes keep them on the picture; the timeline draws those inside a `VideoElement`'s `trimStart … sourceDuration − trimEnd` on the clip. "Add to scene" could also turn them into scene `Bookmark`s (`note` = label, `color`). |
| `tags`, marker tags | Library filters (a new `MediaAssetData.tags?: string[]`), searchable. |
| `shoot.folderPath` (else `shoot.name`), `shootFolder` | Media folders: `folderName`, nested by `/`. |
| `rating`, `favorite` | Library rating / favourite filters. |
| `notes` | The asset's description. |
| `take.number`, `clip.camera` | Shown in the asset's info; `"Take 3"` as a default name suffix. |
| `clip.fileName`, `clip.sizeBytes` | Dedupe: the same camera file imported twice is one asset. |

## 7. Verify on hardware

Web preview and tests prove the logic, not the camera. On a phone with a Pocket 3 / 4:

1. Record ~20 s, add markers by button, M (hardware keyboard) and the pad's Menu; clap on camera
   at a marker. Stop.
2. Open Media (Camera): the new clip has the marker badge; in playback each pin lands on the clap
   frame (±1 frame with `timeSource: camera`).
3. Kill the app mid-take and after stop, relaunch, list: markers still land on the clip.
4. Download the clip: `DJI_….pocketmeta.json` beside it (Files app / adb), valid against the schema.
5. Trim in the editor and export: the library sidecar's markers are shifted.
6. Share: the share sheet offers the clip then the sidecar.
7. Desktop: download a clip; the sidecar is beside it in the media cache; Export markers writes to
   `Videos/Pocket Monitor/Markers`; import the FCPXML / EDL into Final Cut / Resolve.
8. Hand-off, Ask: download two clips; one toast "Send 2 to AI Cut"; Send. iOS (App Group build):
   `Inbox/<id>/` in the shared container holds both clips, both sidecars and `handoff.json`, no
   `.partial-` left; AI Cut opens on a manual send only. Android: AI Cut receives three or more
   streams with read access; without AI Cut, the chooser. Desktop: `Videos/Sondr/Inbox/<id>/`,
   clips hard-linked (same inode as the cache) when on one volume.
9. Hand-off, Automatic: download clips, export from the editor; batches appear without a prompt
   (iOS, desktop) or the toast appears (Android). Kill the app mid-send; relaunch; the batch
   completes once.
10. iOS build without the App Group: Settings → Media shows "Share sheet only in this build"; Send
    opens the share sheet.
