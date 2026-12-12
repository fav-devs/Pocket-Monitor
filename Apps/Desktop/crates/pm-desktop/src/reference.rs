//! `reference_capture`: the clean frame for the continuity reference (ported from
//! OpenCine's reference frame, b6c30f9a and the platform follow-ups).
//!
//! The web UI keeps the references (IndexedDB, never uploaded); this only answers with the
//! picture, as PNG bytes. The frame is the one on screen (live view, or the media
//! player's paused frame), desqueezed, with no display transform, cube, input exposure,
//! mono, flip or assist: the overlay is compared with the graded live picture, so the
//! reference itself stays ungraded. Nothing is written to disk.

use std::sync::{mpsc, Arc};
use std::time::Duration;

use opc_render::{encode, Look, Rgba, Transfer};
use pm_controller::link::diagnostic;
use tauri::{AppHandle, Manager};

use crate::picture::PictureHub;

/// How long the render thread has to produce the frame.
const WAIT: Duration = Duration::from_secs(3);

/// The long edge a reference is kept at, as the phones and the web do.
const MAX_EDGE: u32 = 1600;

/// `size` scaled down, never up, so its long edge is at most `edge`; at least 1×1.
pub fn fit_edge(size: (u32, u32), edge: u32) -> (u32, u32) {
    let (width, height) = (size.0.max(1), size.1.max(1));
    let long = width.max(height);
    if long <= edge.max(1) {
        return (width, height);
    }
    let scale = f64::from(edge.max(1)) / f64::from(long);
    let fit = |side: u32| ((f64::from(side) * scale).round() as u32).max(1);
    (fit(width), fit(height))
}

/// The look with nothing applied to the camera's signal; the desqueeze stays.
pub fn clean_look(look: Look) -> Look {
    Look {
        display: Transfer::Rec709,
        exposure_stops: 0.0,
        lut_intensity: 0.0,
        monochrome: false,
        mirror_vertical: false,
        ..look
    }
}

fn png(image: &Rgba) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::with_capacity(image.pixels.len() / 2);
    encode(&mut bytes, image).map_err(|error| error.to_string())?;
    Ok(bytes)
}

/// The clean frame as PNG bytes (an `ArrayBuffer` on the web side).
#[tauri::command]
pub async fn reference_capture(app: AppHandle) -> Result<tauri::ipc::Response, String> {
    let (reply, frame) = mpsc::channel();
    app.state::<Arc<PictureHub>>().reference(MAX_EDGE, reply);
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        let image = frame
            .recv_timeout(WAIT)
            .map_err(|_| "The picture did not answer in time.".to_string())??;
        png(&image)
    })
    .await
    .map_err(|error| error.to_string())?;
    match bytes {
        Ok(bytes) => Ok(tauri::ipc::Response::new(bytes)),
        Err(error) => {
            diagnostic(format_args!("reference: {error}"));
            Err(error)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reference_is_fitted_down_never_up() {
        assert_eq!(fit_edge((3840, 2160), 1600), (1600, 900));
        assert_eq!(fit_edge((1080, 1920), 1600), (900, 1600));
        assert_eq!(fit_edge((1280, 720), 1600), (1280, 720));
        assert_eq!(fit_edge((0, 0), 1600), (1, 1));
    }

    #[test]
    fn the_clean_look_keeps_only_the_desqueeze_and_the_signal() {
        let graded = Look {
            signal: Transfer::DLog,
            display: Transfer::DLog,
            exposure_stops: 1.5,
            lut_intensity: 0.8,
            monochrome: true,
            mirror_vertical: true,
            ..Look::default()
        };
        let clean = clean_look(graded);
        assert_eq!(clean.display, Transfer::Rec709);
        assert_eq!(clean.signal, Transfer::DLog);
        assert_eq!(clean.lut_intensity, 0.0);
        assert_eq!(clean.exposure_stops, 0.0);
        assert!(!clean.monochrome && !clean.mirror_vertical);
        assert_eq!(clean.desqueeze, graded.desqueeze);
    }
}
