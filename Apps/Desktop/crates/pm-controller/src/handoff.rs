//! Hand-off of clips and their sidecars to AI Cut through its inbox folder
//! (`docs/clip-metadata.md` §6, contract v1).
//!
//! The web decides what a batch holds (`Apps/Mobile/src/core/handoff`): its id, the clips by
//! media id, their names in the batch and their sidecars. This writes the folder:
//! `<Videos>/Sondr/Inbox/<id>/` with each clip, each sidecar and `handoff.json`, filled under
//! `.partial-<id>/` and renamed, so AI Cut (which skips folders starting with `.`) never reads
//! half a batch. A clip is hard-linked from the media cache when both are on one volume (no
//! space, no time), else copied. Nothing here logs what a sidecar says.

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::sidecar;

/// The manifest's `format`.
pub const FORMAT: &str = "pocket-monitor.handoff";
/// The manifest's `version`.
pub const VERSION: u32 = 1;
/// The manifest's file name inside a batch folder.
pub const MANIFEST: &str = "handoff.json";
/// A batch is written under this prefix plus its id, then renamed.
pub const PARTIAL_PREFIX: &str = ".partial-";

/// `<videos>/Sondr/Inbox`.
pub fn inbox_folder(videos: &Path) -> PathBuf {
    videos.join("Sondr").join("Inbox")
}

/// The manifest's `source.platform` for this build.
pub fn platform() -> &'static str {
    if cfg!(windows) {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    }
}

/// A batch id usable as a folder name: 8–64 ASCII letters, digits and dashes (a UUID).
pub fn is_batch_id(id: &str) -> bool {
    (8..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// A file name for inside a batch folder on any file system.
pub fn is_safe_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && !name.starts_with('.')
        && name.trim() == name
        && !name.chars().any(|c| {
            matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control()
        })
}

fn normalize_folder(path: &str) -> Option<String> {
    let parts: Vec<&str> = path
        .split(['/', '\\'])
        .map(str::trim)
        .filter(|p| !p.is_empty() && *p != "." && *p != "..")
        .collect();
    (!parts.is_empty()).then(|| parts.join("/"))
}

/// The manifest's `shootFolder`: the sidecar's `shoot.folderPath`, else `shoot.name`, else none.
pub fn shoot_folder(sidecar_json: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(sidecar_json).ok()?;
    let shoot = value.get("shoot")?;
    let field = |key: &str| {
        shoot
            .get(key)
            .and_then(|v| v.as_str())
            .and_then(normalize_folder)
    };
    field("folderPath").or_else(|| field("name"))
}

/// One clip of a batch.
#[derive(Debug, Clone)]
pub struct BatchItem {
    /// The clip on this machine (the media cache's original).
    pub source: PathBuf,
    /// Its name in the batch folder.
    pub clip: String,
    /// Its sidecar's name in the batch folder and its JSON.
    pub sidecar: Option<(String, String)>,
}

/// A batch to write.
#[derive(Debug, Clone)]
pub struct Batch {
    pub id: String,
    /// ISO 8601, from the web.
    pub created_at: String,
    pub app_version: String,
    pub items: Vec<BatchItem>,
}

/// How a clip got into the batch.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Placed {
    Linked,
    Copied,
}

/// A written batch.
#[derive(Debug, Clone)]
pub struct Written {
    pub folder: PathBuf,
    /// Per clip; empty when the batch was already in the inbox.
    pub placed: Vec<Placed>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ManifestSource<'a> {
    app: &'a str,
    app_version: &'a str,
    platform: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ManifestItem<'a> {
    clip: &'a str,
    sidecar: Option<&'a str>,
    size_bytes: u64,
    shoot_folder: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Manifest<'a> {
    format: &'a str,
    version: u32,
    id: &'a str,
    created_at: &'a str,
    source: ManifestSource<'a>,
    items: Vec<ManifestItem<'a>>,
}

/// `handoff.json` for a batch, with each clip's size as written.
pub fn manifest_json(batch: &Batch, sizes: &[u64]) -> String {
    let manifest = Manifest {
        format: FORMAT,
        version: VERSION,
        id: &batch.id,
        created_at: &batch.created_at,
        source: ManifestSource {
            app: "Pocket Monitor",
            app_version: &batch.app_version,
            platform: platform(),
        },
        items: batch
            .items
            .iter()
            .zip(sizes.iter().copied().chain(std::iter::repeat(0)))
            .map(|(item, size)| ManifestItem {
                clip: &item.clip,
                sidecar: item.sidecar.as_ref().map(|(name, _)| name.as_str()),
                size_bytes: size,
                shoot_folder: item
                    .sidecar
                    .as_ref()
                    .and_then(|(_, json)| shoot_folder(json)),
            })
            .collect(),
    };
    let mut text = serde_json::to_string_pretty(&manifest).unwrap_or_else(|_| "{}".into());
    text.push('\n');
    text
}

/// Everything about a batch that can be refused before a byte is written.
pub fn validate(batch: &Batch) -> Result<(), String> {
    if !is_batch_id(&batch.id) {
        return Err("Not a batch.".into());
    }
    if batch.items.is_empty() {
        return Err("The batch has no clips.".into());
    }
    if batch.created_at.is_empty() || batch.created_at.len() > 64 {
        return Err("The batch has no time.".into());
    }
    let mut names = std::collections::HashSet::new();
    let mut claim = |name: &str| -> Result<(), String> {
        if !is_safe_name(name) || name.eq_ignore_ascii_case(MANIFEST) {
            return Err(format!("Not a file name for a batch: {name}"));
        }
        if !names.insert(name.to_lowercase()) {
            return Err(format!("{name} is in the batch twice."));
        }
        Ok(())
    };
    for item in &batch.items {
        claim(&item.clip)?;
        if let Some((name, json)) = &item.sidecar {
            claim(name)?;
            if !name.ends_with(sidecar::SUFFIX) {
                return Err(format!("Not a sidecar name: {name}"));
            }
            sidecar::validate(json)?;
        }
        if !item.source.is_file() {
            return Err(format!("{} is not on this computer.", item.clip));
        }
    }
    Ok(())
}

/// A hard link when the clip and the inbox share a volume (and the file system has links),
/// else a copy.
fn place(source: &Path, destination: &Path) -> std::io::Result<Placed> {
    match std::fs::hard_link(source, destination) {
        Ok(()) => Ok(Placed::Linked),
        Err(_) => std::fs::copy(source, destination).map(|_| Placed::Copied),
    }
}

/// Writes the batch into `inbox` and returns its folder. A batch id already there is done (a
/// retry of a send that finished): it is left as it is.
pub fn write_batch(inbox: &Path, batch: &Batch) -> Result<Written, String> {
    validate(batch)?;
    let done = inbox.join(&batch.id);
    if done.exists() {
        return Ok(Written {
            folder: done,
            placed: Vec::new(),
        });
    }
    std::fs::create_dir_all(inbox).map_err(|e| format!("Could not make AI Cut's inbox: {e}"))?;
    let partial = inbox.join(format!("{PARTIAL_PREFIX}{}", batch.id));
    if partial.exists() {
        let _ = std::fs::remove_dir_all(&partial);
    }
    std::fs::create_dir(&partial).map_err(|e| format!("Could not start the batch: {e}"))?;
    let fill = || -> std::io::Result<Vec<Placed>> {
        let mut placed = Vec::with_capacity(batch.items.len());
        let mut sizes = Vec::with_capacity(batch.items.len());
        for item in &batch.items {
            let destination = partial.join(&item.clip);
            placed.push(place(&item.source, &destination)?);
            sizes.push(std::fs::metadata(&destination)?.len());
            if let Some((name, json)) = &item.sidecar {
                std::fs::write(partial.join(name), json.as_bytes())?;
            }
        }
        std::fs::write(partial.join(MANIFEST), manifest_json(batch, &sizes))?;
        // One rename: the batch appears whole.
        std::fs::rename(&partial, &done)?;
        Ok(placed)
    };
    match fill() {
        Ok(placed) => Ok(Written {
            folder: done,
            placed,
        }),
        Err(error) => {
            let _ = std::fs::remove_dir_all(&partial);
            Err(format!("Could not write the batch: {error}"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pm-handoff-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sidecar_json(folder_path: &str, name: &str) -> String {
        format!(
            r#"{{"format":"pocket-monitor.clip-metadata","version":1,"clip":{{"fileName":"DJI_0001.MP4"}},"markers":[],"shoot":{{"id":"s1","name":"{name}","folderPath":"{folder_path}"}}}}"#
        )
    }

    const ID: &str = "0b9a7c1e-5d2f-4c3a-9e8b-1a2b3c4d5e6f";

    fn batch(dir: &Path, sidecar: bool) -> Batch {
        let cache = dir.join("cache");
        std::fs::create_dir_all(&cache).unwrap();
        let a = cache.join("DCIM_DJI_001_DJI_0001.MP4");
        let b = cache.join("DCIM_DJI_001_DJI_0002.MP4");
        std::fs::write(&a, b"first clip").unwrap();
        std::fs::write(&b, b"second").unwrap();
        Batch {
            id: ID.into(),
            created_at: "2026-11-27T10:00:00.000Z".into(),
            app_version: "0.1.0".into(),
            items: vec![
                BatchItem {
                    source: a,
                    clip: "DJI_0001.MP4".into(),
                    sidecar: sidecar.then(|| {
                        (
                            "DJI_0001.pocketmeta.json".into(),
                            sidecar_json("Vlog/Tokyo/Day 2", "Tokyo"),
                        )
                    }),
                },
                BatchItem {
                    source: b,
                    clip: "DJI_0002.MP4".into(),
                    sidecar: None,
                },
            ],
        }
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut out: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        out.sort();
        out
    }

    #[test]
    fn the_inbox_is_sondr_inbox_under_videos() {
        assert_eq!(
            inbox_folder(Path::new("/home/u/Videos")),
            PathBuf::from("/home/u/Videos/Sondr/Inbox")
        );
    }

    #[test]
    fn a_batch_lands_whole_with_clips_sidecars_and_the_manifest() {
        let dir = scratch("whole");
        let inbox = inbox_folder(&dir.join("Videos"));
        let batch = batch(&dir, true);
        let written = write_batch(&inbox, &batch).unwrap();
        assert_eq!(written.folder, inbox.join(ID));
        assert_eq!(names(&inbox), vec![ID.to_string()]);
        assert_eq!(
            names(&written.folder),
            vec![
                "DJI_0001.MP4",
                "DJI_0001.pocketmeta.json",
                "DJI_0002.MP4",
                "handoff.json"
            ]
        );
        assert_eq!(
            std::fs::read(written.folder.join("DJI_0001.MP4")).unwrap(),
            b"first clip"
        );
        let manifest: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(written.folder.join(MANIFEST)).unwrap())
                .unwrap();
        assert_eq!(manifest["format"], FORMAT);
        assert_eq!(manifest["version"], 1);
        assert_eq!(manifest["id"], ID);
        assert_eq!(manifest["createdAt"], "2026-11-27T10:00:00.000Z");
        assert_eq!(manifest["source"]["app"], "Pocket Monitor");
        assert_eq!(manifest["source"]["appVersion"], "0.1.0");
        assert_eq!(manifest["source"]["platform"], platform());
        assert_eq!(
            manifest["items"],
            serde_json::json!([
                { "clip": "DJI_0001.MP4", "sidecar": "DJI_0001.pocketmeta.json", "sizeBytes": 10, "shootFolder": "Vlog/Tokyo/Day 2" },
                { "clip": "DJI_0002.MP4", "sidecar": null, "sizeBytes": 6, "shootFolder": null }
            ])
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn clips_are_linked_on_one_volume() {
        let dir = scratch("link");
        let inbox = inbox_folder(&dir.join("Videos"));
        let batch = batch(&dir, false);
        let written = write_batch(&inbox, &batch).unwrap();
        assert_eq!(written.placed, vec![Placed::Linked, Placed::Linked]);
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let original = std::fs::metadata(&batch.items[0].source).unwrap();
            let linked = std::fs::metadata(written.folder.join("DJI_0001.MP4")).unwrap();
            assert_eq!(
                (original.dev(), original.ino()),
                (linked.dev(), linked.ino())
            );
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_failed_batch_leaves_nothing_behind() {
        let dir = scratch("fail");
        let inbox = inbox_folder(&dir.join("Videos"));
        let mut missing = batch(&dir, true);
        missing.items[1].source = dir.join("gone.MP4");
        assert!(write_batch(&inbox, &missing).is_err());
        let mut bad = batch(&dir, true);
        bad.id = "../../etc".into();
        assert!(write_batch(&inbox, &bad).is_err());
        let mut twice = batch(&dir, false);
        twice.items[1].clip = "dji_0001.mp4".into();
        assert!(write_batch(&inbox, &twice).is_err());
        let mut hidden = batch(&dir, false);
        hidden.items[0].clip = ".DJI_0001.MP4".into();
        assert!(write_batch(&inbox, &hidden).is_err());
        let mut not_sidecar = batch(&dir, true);
        not_sidecar.items[0].sidecar = Some(("DJI_0001.pocketmeta.json".into(), "{}".into()));
        assert!(write_batch(&inbox, &not_sidecar).is_err());
        assert!(!inbox.exists() || names(&inbox).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_stale_partial_is_replaced_and_a_written_batch_is_kept() {
        let dir = scratch("again");
        let inbox = inbox_folder(&dir.join("Videos"));
        let stale = inbox.join(format!("{PARTIAL_PREFIX}{ID}"));
        std::fs::create_dir_all(&stale).unwrap();
        std::fs::write(stale.join("half.MP4"), b"half").unwrap();
        let batch = batch(&dir, true);
        let first = write_batch(&inbox, &batch).unwrap();
        assert!(!stale.exists());
        assert!(!first.folder.join("half.MP4").exists());
        let again = write_batch(&inbox, &batch).unwrap();
        assert_eq!(again.folder, first.folder);
        assert!(again.placed.is_empty());
        assert_eq!(names(&inbox), vec![ID.to_string()]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_shoot_folder_is_the_path_else_the_name() {
        assert_eq!(
            shoot_folder(&sidecar_json(" Vlog//Tokyo/../Day 2/ ", "Tokyo")).as_deref(),
            Some("Vlog/Tokyo/Day 2")
        );
        assert_eq!(
            shoot_folder(&sidecar_json("", "Tokyo")).as_deref(),
            Some("Tokyo")
        );
        assert_eq!(shoot_folder(&sidecar_json(" ", " ")), None);
        assert_eq!(
            shoot_folder(r#"{"format":"pocket-monitor.clip-metadata","shoot":null}"#),
            None
        );
        assert_eq!(shoot_folder("not json"), None);
    }

    #[test]
    fn names_and_ids_are_checked() {
        assert!(is_batch_id(ID));
        assert!(!is_batch_id("short"));
        assert!(!is_batch_id(".partial-0b9a7c1e"));
        assert!(is_safe_name("DJI_0001 (2).MP4"));
        assert!(!is_safe_name("a/b.MP4"));
        assert!(!is_safe_name("a:b.MP4"));
        assert!(!is_safe_name(".hidden"));
        assert!(!is_safe_name(" padded"));
    }
}
