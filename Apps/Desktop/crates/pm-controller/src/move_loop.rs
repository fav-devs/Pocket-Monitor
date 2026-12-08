//! Looping programmed moves and their linear zoom track.
//!
//! Transcribed from OpenPocketCine #387 (`5b7834c`, Apache-2.0): `GimbalMoveEngine.turnAround`,
//! `GimbalZoomPath` and the preflight of `GimbalProgramZoom`, with the TypeScript twin in
//! `Apps/Mobile/src/core/gimbal/loop.ts` and `zoomPath.ts` (same rules, same vectors).
//!
//! - Ping-pong: at the timed boundary the program reverses (C→B→A with the leg durations
//!   swapped, or B→A) and the reverse starts at once: no dwell, no preparation.
//! - Repeat (Pocket Monitor): each pass runs A→B(→C) again, going back to A through the
//!   ordinary preparation (approach and hold).
//! - A pass count of 2…99, or until Stop.
//! - The zoom track: the lens follows the saved zoom amounts on the take clock, one straight
//!   line per leg, visiting B's amount even when the curve rounds B. Only when the saved
//!   amounts differ; never in D-Log2, past the current format's longest stop, or without a
//!   zoom readout. Samples go out at most every 50 ms and only when the lens moves.

use crate::moves::Program;

/// The colour mode the body cannot zoom in (`zoom.rs`).
const DLOG2: u8 = 0x41;
pub const MAX_PASSES: u32 = 99;
/// Lens samples no faster than this.
pub const ZOOM_INTERVAL: f64 = 0.05;
/// How far ahead each lens sample looks, inside the current leg.
pub const ZOOM_LOOK_AHEAD: f64 = 0.05;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum LoopMode {
    #[default]
    Off,
    PingPong,
    Repeat,
}

impl LoopMode {
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "off" => Some(Self::Off),
            "pingpong" => Some(Self::PingPong),
            "repeat" => Some(Self::Repeat),
            _ => None,
        }
    }

    /// The mobile `MotionLoopSetting.mode` word.
    pub fn name(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::PingPong => "pingpong",
            Self::Repeat => "repeat",
        }
    }
}

/// The loop, the zoom track switch and each point's saved zoom.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MoveExtras {
    pub mode: LoopMode,
    /// Total passes including the first; `None` runs until Stop.
    pub count: Option<u32>,
    pub zoom_track: bool,
    /// The zoom saved with A, B and C.
    pub zooms: [Option<f64>; 3],
}

impl Default for MoveExtras {
    fn default() -> Self {
        Self {
            mode: LoopMode::Off,
            count: None,
            zoom_track: true,
            zooms: [None; 3],
        }
    }
}

impl MoveExtras {
    /// From the web: an unknown mode changes nothing; a count of 0 or 1 is until Stop.
    pub fn configure(&mut self, mode: Option<&str>, count: Option<u32>, zoom_track: Option<bool>) {
        if let Some(mode) = mode.and_then(LoopMode::parse) {
            self.mode = mode;
            self.count = count.filter(|n| *n >= 2).map(|n| n.min(MAX_PASSES));
        }
        if let Some(on) = zoom_track {
            self.zoom_track = on;
        }
    }

    /// Whether another pass follows `passes_done` finished passes.
    pub fn continues(&self, passes_done: u32) -> bool {
        match self.mode {
            LoopMode::Off => false,
            _ => self.count.is_none_or(|count| passes_done < count),
        }
    }

    /// Whether pass `pass` (0-based) starts with the approach to A and the hold.
    pub fn needs_preparation(&self, pass: u32) -> bool {
        pass == 0 || self.mode == LoopMode::Repeat
    }

    pub fn is_reverse(&self, pass: u32) -> bool {
        self.mode == LoopMode::PingPong && pass % 2 == 1
    }

    /// The program pass `pass` runs.
    pub fn pass_program(&self, program: &Program, pass: u32) -> Program {
        if self.is_reverse(pass) {
            reversed(program)
        } else {
            *program
        }
    }

    /// The saved zooms of the set points, in A·B·C order.
    fn set_zooms(&self, program: &Program) -> Vec<f64> {
        [
            program.a.is_some(),
            program.b.is_some(),
            program.c.is_some(),
        ]
        .iter()
        .zip(self.zooms)
        .filter_map(|(set, zoom)| if *set { zoom } else { None })
        .collect()
    }

    /// Whether the track has something to follow: on, and the saved amounts differ.
    pub fn changes_zoom(&self, program: &Program) -> bool {
        let zooms = self.set_zooms(program);
        self.zoom_track
            && zooms
                .windows(2)
                .any(|pair| (pair[0] - pair[1]).abs() > 1e-6)
    }

    /// The lens path of pass `pass`, when the track runs.
    pub fn zoom_path(&self, program: &Program, pass: u32) -> Option<ZoomPath> {
        if !self.changes_zoom(program) {
            return None;
        }
        let [za, zb, zc] = self.zooms;
        let (za, zb) = (za?, zb?);
        let path = match (program.c.is_some(), zc) {
            (true, Some(zc)) => {
                let forward =
                    ZoomPath::new(&[(za, zb, program.duration_ab), (zb, zc, program.duration_bc)]);
                if self.is_reverse(pass) {
                    ZoomPath::new(&[(zc, zb, program.duration_bc), (zb, za, program.duration_ab)])
                } else {
                    forward
                }
            }
            (true, None) => return None,
            (false, _) if self.is_reverse(pass) => ZoomPath::new(&[(zb, za, program.duration_ab)]),
            (false, _) => ZoomPath::new(&[(za, zb, program.duration_ab)]),
        };
        Some(path)
    }

    /// Why a zooming take cannot start; `None` when it can (or does not zoom).
    pub fn zoom_failure(
        &self,
        program: &Program,
        color_mode: Option<u8>,
        maximum: f64,
        live: Option<f64>,
    ) -> Option<&'static str> {
        if !self.changes_zoom(program) {
            return None;
        }
        let Some(color) = color_mode else {
            return Some("WAIT FOR THE CAMERA'S COLOUR MODE");
        };
        if color == DLOG2 {
            return Some("ZOOM MOVES ARE UNAVAILABLE IN D-LOG2");
        }
        if !self
            .set_zooms(program)
            .iter()
            .all(|zoom| zoom.is_finite() && *zoom >= 1.0 && *zoom <= maximum + 1e-9)
        {
            return Some("SAVED ZOOM EXCEEDS THIS FORMAT'S LIMIT");
        }
        match live {
            Some(zoom) if zoom.is_finite() && (1.0..=maximum + 1e-9).contains(&zoom) => None,
            _ => Some("WAIT FOR THE CAMERA'S ZOOM"),
        }
    }

    pub fn label(&self) -> String {
        let count = self
            .count
            .map_or_else(|| "∞".to_string(), |count| format!("×{count}"));
        match self.mode {
            LoopMode::Off => "Off".to_string(),
            LoopMode::PingPong => format!("Ping-pong · {count}"),
            LoopMode::Repeat => format!("Repeat · {count}"),
        }
    }
}

/// `turnAround`: C→B→A with the durations swapped when there is a C, else B→A.
pub fn reversed(program: &Program) -> Program {
    match program.c {
        Some(c) => Program {
            a: Some(c),
            c: program.a,
            duration_ab: program.duration_bc,
            duration_bc: program.duration_ab,
            ..*program
        },
        None => Program {
            a: program.b,
            b: program.a,
            ..*program
        },
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct ZoomLeg {
    from: f64,
    to: f64,
    duration: f64,
}

/// The lens on the take clock: one straight line per leg.
#[derive(Debug, Clone, PartialEq)]
pub struct ZoomPath {
    legs: Vec<ZoomLeg>,
}

impl ZoomPath {
    fn new(legs: &[(f64, f64, f64)]) -> Self {
        Self {
            legs: legs
                .iter()
                .map(|&(from, to, duration)| ZoomLeg { from, to, duration })
                .collect(),
        }
    }

    pub fn start(&self) -> f64 {
        self.legs.first().map_or(1.0, |leg| leg.from)
    }

    pub fn end(&self) -> f64 {
        self.legs.last().map_or(1.0, |leg| leg.to)
    }

    pub fn duration(&self) -> f64 {
        self.legs.iter().map(|leg| leg.duration).sum()
    }

    /// The zoom `time` seconds in, `look_ahead` early, never past the current leg's end.
    pub fn position(&self, time: f64, look_ahead: f64) -> f64 {
        let mut t = time.max(0.0);
        for leg in &self.legs {
            if t < leg.duration - 1e-9 {
                let fraction = ((t + look_ahead) / leg.duration).min(1.0);
                return leg.from + (leg.to - leg.from) * fraction;
            }
            t -= leg.duration;
        }
        self.end()
    }
}

/// Lens samples at most every [`ZOOM_INTERVAL`], and only when the lens position changes.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ZoomDispatch {
    sampled_at: f64,
    last_lens: Option<i64>,
}

impl Default for ZoomDispatch {
    fn default() -> Self {
        Self {
            sampled_at: f64::NEG_INFINITY,
            last_lens: None,
        }
    }
}

impl ZoomDispatch {
    /// The factor to send at `now`, or `None`: too soon, out of range, or the same lens.
    pub fn target(&mut self, factor: f64, now: f64, maximum: f64) -> Option<f64> {
        if !factor.is_finite() || !now.is_finite() || now - self.sampled_at < ZOOM_INTERVAL - 1e-9 {
            return None;
        }
        self.sampled_at = now;
        if !(1.0..=maximum + 1e-9).contains(&factor) {
            return None;
        }
        // The body's lens position: 217 per 1× (`CamFov.lens1x`).
        let lens = (factor * 217.0).round() as i64;
        if self.last_lens == Some(lens) {
            return None;
        }
        self.last_lens = Some(lens);
        Some(factor)
    }

    /// The next sample goes out whatever the clock: a pass's endpoint must not be skipped.
    pub fn reset(&mut self) {
        *self = Self::default();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::moves::Waypoint;

    fn at(yaw: f64, pitch: f64) -> Waypoint {
        Waypoint {
            yaw,
            pitch,
            native_pitch: pitch,
        }
    }

    fn program(c: bool) -> Program {
        Program {
            a: Some(at(0.0, 0.0)),
            b: Some(at(30.0, 0.0)),
            c: c.then(|| at(30.0, 20.0)),
            duration_ab: 3.0,
            duration_bc: 2.0,
            ..Program::default()
        }
    }

    fn extras(mode: LoopMode, count: Option<u32>) -> MoveExtras {
        MoveExtras {
            mode,
            count,
            ..MoveExtras::default()
        }
    }

    #[test]
    fn loop_defaults_off_and_finishes_once() {
        let off = MoveExtras::default();
        assert_eq!(off.mode, LoopMode::Off);
        assert!(!off.continues(1));
        assert!(off.zoom_track);
    }

    #[test]
    fn ping_pong_alternates_saved_points_with_matching_leg_durations() {
        for has_c in [false, true] {
            let p = program(has_c);
            let loop_ = extras(LoopMode::PingPong, None);
            for pass in 0..3u32 {
                let q = loop_.pass_program(&p, pass);
                let reverse = pass == 1;
                if has_c {
                    assert_eq!(q.b, p.b);
                    assert_eq!(q.c, if reverse { p.a } else { p.c });
                    assert_eq!(
                        (q.duration_ab, q.duration_bc),
                        if reverse { (2.0, 3.0) } else { (3.0, 2.0) }
                    );
                } else {
                    assert_eq!(q.b, if reverse { p.a } else { p.b });
                    assert_eq!(q.duration_ab, 3.0);
                }
                assert_eq!(loop_.needs_preparation(pass), pass == 0);
                if pass > 0 {
                    let previous = loop_.pass_program(&p, pass - 1);
                    assert_eq!(q.a, previous.c.or(previous.b), "no dwell, no return trip");
                }
            }
        }
    }

    #[test]
    fn repeat_prepares_each_pass_and_counts() {
        let loop_ = extras(LoopMode::Repeat, Some(3));
        assert_eq!(loop_.pass_program(&program(true), 1), program(true));
        assert!(loop_.needs_preparation(1));
        assert!(loop_.continues(2));
        assert!(!loop_.continues(3));
        assert!(extras(LoopMode::Repeat, None).continues(1000));
    }

    #[test]
    fn configure_reads_the_web_tolerantly() {
        let mut e = MoveExtras::default();
        e.configure(Some("pingpong"), Some(0), None);
        assert_eq!((e.mode, e.count), (LoopMode::PingPong, None));
        e.configure(Some("repeat"), Some(500), Some(false));
        assert_eq!(
            (e.mode, e.count, e.zoom_track),
            (LoopMode::Repeat, Some(99), false)
        );
        e.configure(Some("spin"), Some(3), None);
        assert_eq!(e.mode, LoopMode::Repeat, "an unknown mode changes nothing");
        e.configure(None, None, Some(true));
        assert!(e.zoom_track);
        assert_eq!(e.label(), "Repeat · ×99");
    }

    #[test]
    fn zoom_visits_saved_amounts_on_every_pass() {
        let p = program(true);
        let mut e = extras(LoopMode::PingPong, Some(3));
        e.zooms = [Some(1.0), Some(2.0), Some(3.0)];
        let visited: Vec<[f64; 3]> = (0..3)
            .map(|pass| {
                let path = e.zoom_path(&p, pass).unwrap();
                let first = path.legs[0].duration;
                [
                    path.position(0.0, 0.0),
                    path.position(first, 0.0),
                    path.end(),
                ]
            })
            .collect();
        assert_eq!(
            visited,
            vec![[1.0, 2.0, 3.0], [3.0, 2.0, 1.0], [1.0, 2.0, 3.0]]
        );
    }

    #[test]
    fn exact_zoom_amounts_survive_look_ahead() {
        // `GimbalProgramZoomTests.exactZoomAmountsSurviveRoundedPathsAndMeasuredResume`.
        let e = MoveExtras {
            zooms: [Some(1.0), Some(3.0), Some(2.0)],
            ..MoveExtras::default()
        };
        let path = e.zoom_path(&program(true), 0).unwrap();
        assert!((path.position(1.45, ZOOM_LOOK_AHEAD) - 2.0).abs() < 1e-9);
        assert_eq!(
            path.position(2.98, ZOOM_LOOK_AHEAD),
            3.0,
            "look-ahead stops at B"
        );
        assert_eq!(path.position(4.98, ZOOM_LOOK_AHEAD), 2.0);
        assert_eq!(path.duration(), 5.0);
    }

    #[test]
    fn the_track_runs_only_when_saved_amounts_differ() {
        let p = program(false);
        let mut e = MoveExtras {
            zooms: [Some(2.0), Some(2.0), None],
            ..MoveExtras::default()
        };
        assert!(!e.changes_zoom(&p));
        assert!(e.zoom_path(&p, 0).is_none());
        assert_eq!(e.zoom_failure(&p, Some(DLOG2), 12.0, None), None);
        e.zooms = [Some(1.0), Some(3.0), Some(9.0)];
        assert!(e.changes_zoom(&p), "C's zoom is ignored without C");
        e.zoom_track = false;
        assert!(!e.changes_zoom(&p));
    }

    #[test]
    fn preflight_refuses_d_log2_the_format_limit_and_no_readout() {
        let p = program(false);
        let e = MoveExtras {
            zooms: [Some(1.0), Some(3.0), None],
            ..MoveExtras::default()
        };
        assert_eq!(e.zoom_failure(&p, Some(0), 12.0, Some(1.0)), None);
        assert_eq!(
            e.zoom_failure(&p, Some(DLOG2), 12.0, Some(1.0)),
            Some("ZOOM MOVES ARE UNAVAILABLE IN D-LOG2")
        );
        assert!(e.zoom_failure(&p, None, 12.0, Some(1.0)).is_some());
        assert_eq!(
            e.zoom_failure(&p, Some(0), 2.0, Some(1.0)),
            Some("SAVED ZOOM EXCEEDS THIS FORMAT'S LIMIT")
        );
        assert!(e.zoom_failure(&p, Some(0), 12.0, None).is_some());
    }

    #[test]
    fn lens_dispatch_is_distinct_and_no_faster_than_twenty_hertz() {
        let mut z = ZoomDispatch::default();
        assert_eq!(z.target(1.0, 0.0, 12.0), Some(1.0));
        assert_eq!(z.target(2.0, 0.049, 12.0), None);
        assert_eq!(z.target(2.0, 0.05, 12.0), Some(2.0));
        assert_eq!(z.target(2.0, 0.1, 12.0), None, "same lens");
        assert_eq!(z.target(3.0, 0.149, 12.0), None);
        assert_eq!(z.target(3.0, 0.15, 12.0), Some(3.0));
        assert_eq!(z.target(13.0, 0.2, 12.0), None, "past the format's limit");
        z.reset();
        assert_eq!(z.target(3.5, 0.21, 12.0), Some(3.5));
    }
}
