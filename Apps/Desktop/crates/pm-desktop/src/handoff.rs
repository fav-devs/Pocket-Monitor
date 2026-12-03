//! Send to AI Cut (`docs/clip-metadata.md` §6): the web's batch into
//! `<Videos>/Sondr/Inbox/<id>/` (pm-controller `handoff`).
//!
//! The web (`Apps/Mobile/src/features/handoff`) decides when a batch is made (Settings → Media →
//! "Send to AI Cut": Automatic after each run of downloads, Ask, or by hand from the library) and
//! what it holds. It names clips by media id; this finds each in the media cache, so the web
//! never hands Rust a path to read.

use std::path::PathBuf;

use pm_controller::handoff::{self, Batch, BatchItem, Placed};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::media::MediaService;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HandoffRequestItem {
    media_id: String,
    clip: String,
    sidecar: Option<String>,
    sidecar_json: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HandoffRequest {
    id: String,
    created_at: String,
    app_version: String,
    items: Vec<HandoffRequestItem>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HandoffStatus {
    inbox: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HandoffSent {
    path: String,
    linked: usize,
    copied: usize,
}

/// The user's Videos folder (Windows `FOLDERID_Videos`, macOS `~/Movies`, Linux XDG videos),
/// else `~/Videos`.
fn videos_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(dir) = app.path().video_dir() {
        return Ok(dir);
    }
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(|home| PathBuf::from(home).join("Videos"))
        .ok_or_else(|| "No Videos folder to send into.".to_string())
}

fn inbox(app: &AppHandle) -> Result<PathBuf, String> {
    videos_dir(app).map(|videos| handoff::inbox_folder(&videos))
}

/// Where batches go (for Settings → Media).
#[tauri::command]
pub fn handoff_status(app: AppHandle) -> Result<HandoffStatus, String> {
    Ok(HandoffStatus {
        inbox: inbox(&app)?.display().to_string(),
    })
}

/// Writes one batch. Every clip must be downloaded (in the media cache) first.
#[tauri::command]
pub async fn handoff_send(app: AppHandle, request: HandoffRequest) -> Result<HandoffSent, String> {
    let inbox = inbox(&app)?;
    let media = app
        .try_state::<MediaService>()
        .ok_or_else(|| "The library is not available.".to_string())?;
    let mut items = Vec::with_capacity(request.items.len());
    for item in request.items {
        let source = media
            .local_original(&item.media_id)
            .ok_or_else(|| format!("{} is not downloaded yet.", item.clip))?;
        let sidecar = match (item.sidecar, item.sidecar_json) {
            (Some(name), Some(json)) => Some((name, json)),
            _ => None,
        };
        items.push(BatchItem {
            source,
            clip: item.clip,
            sidecar,
        });
    }
    let batch = Batch {
        id: request.id,
        created_at: request.created_at,
        app_version: request.app_version,
        items,
    };
    let written =
        tauri::async_runtime::spawn_blocking(move || handoff::write_batch(&inbox, &batch))
            .await
            .map_err(|error| error.to_string())??;
    let linked = written
        .placed
        .iter()
        .filter(|p| **p == Placed::Linked)
        .count();
    Ok(HandoffSent {
        path: written.folder.display().to_string(),
        linked,
        copied: written.placed.len() - linked,
    })
}
