//! The LEVEL assist's world level on the desktop, fed by the camera's own roll and tilt.
//!
//! The status record carries the angles the core reads from each `0x04/0x05` attitude
//! quaternion (`OpcCameraStatus.level_*`). Like a body that reports its own virtual horizon,
//! they take the same smoothing, plumb bubble and hysteresis as the phones' attitude reading
//! (OpenCine `fafc4fc4`, `LevelReading.ingest(rollDeg:tiltDeg:now:)`, Apache-2.0; TypeScript
//! twin `Apps/Mobile/src/core/gimbal/worldLevel.ts`, whose tests these vectors mirror).
//! Times are seconds.

use serde::Serialize;

/// A reading older than this is no reading: LEVEL draws "No level data".
pub const STALE_AFTER: f64 = 1.0;
/// At most ~10 Hz, with room for push jitter.
pub const MIN_INTERVAL: f64 = 0.08;
/// Each accepted sample moves the reading this far toward itself.
pub const SMOOTHING: f64 = 0.3;
/// The bubble takes over this close to plumb and gives way below the exit angle.
pub const BUBBLE_ENTER_DEG: f64 = 65.0;
pub const BUBBLE_EXIT_DEG: f64 = 60.0;

type Vec3 = (f64, f64, f64);

/// Unit gravity in the camera frame from a roll and look-up tilt in degrees: the inverse of
/// the gauges (`WorldLevel.gravity(rollDeg:tiltDeg:)`).
pub fn gravity(roll_deg: f64, tilt_deg: f64) -> Vec3 {
    let (roll, tilt) = (roll_deg.to_radians(), tilt_deg.to_radians());
    (
        -tilt.sin(),
        -tilt.cos() * roll.cos(),
        tilt.cos() * roll.sin(),
    )
}

fn asin_deg(value: f64) -> f64 {
    value.clamp(-1.0, 1.0).asin().to_degrees()
}

fn tilt_of(g: Vec3) -> f64 {
    -asin_deg(g.0)
}

/// What LEVEL draws.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum LevelMode {
    Unavailable,
    /// Picture roll and look-up tilt from the horizon, degrees.
    Gauges {
        roll_deg: f64,
        tilt_deg: f64,
    },
    /// Offset of the lens from plumb in picture axes (x right, y up), degrees.
    Bubble {
        x_deg: f64,
        y_deg: f64,
    },
}

/// The smoothed world level.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct LevelReading {
    g: Option<Vec3>,
    accepted_at: Option<f64>,
    bubble: bool,
}

impl LevelReading {
    /// One reading of the camera's roll and look-up tilt. Non-finite angles are ignored.
    pub fn ingest_angles(&mut self, roll_deg: f64, tilt_deg: f64, now: f64) {
        if !roll_deg.is_finite() || !tilt_deg.is_finite() || !now.is_finite() {
            return;
        }
        let sample = gravity(roll_deg, tilt_deg);
        // After a gap, start over: pre-gap gravity must not bleed into a new pose.
        if self.accepted_at.is_none_or(|at| now - at > STALE_AFTER) {
            self.g = None;
            self.bubble = false;
        }
        let g = match self.g {
            Some(prev) => {
                if self.accepted_at.is_some_and(|at| now - at < MIN_INTERVAL) {
                    return;
                }
                let k = SMOOTHING;
                let blend = (
                    prev.0 * (1.0 - k) + sample.0 * k,
                    prev.1 * (1.0 - k) + sample.1 * k,
                    prev.2 * (1.0 - k) + sample.2 * k,
                );
                let n = (blend.0 * blend.0 + blend.1 * blend.1 + blend.2 * blend.2).sqrt();
                if n > 0.0 {
                    (blend.0 / n, blend.1 / n, blend.2 / n)
                } else {
                    sample
                }
            }
            None => sample,
        };
        self.g = Some(g);
        self.accepted_at = Some(now);
        let tilt = tilt_of(g).abs();
        self.bubble = if self.bubble {
            tilt >= BUBBLE_EXIT_DEG
        } else {
            tilt >= BUBBLE_ENTER_DEG
        };
    }

    fn fresh(&self, now: f64) -> Option<Vec3> {
        let at = self.accepted_at?;
        (now - at <= STALE_AFTER).then_some(self.g?)
    }

    /// Unflipped: the web overlay follows selfie and mirror itself.
    pub fn mode(&self, now: f64) -> LevelMode {
        let Some(g) = self.fresh(now) else {
            return LevelMode::Unavailable;
        };
        if self.bubble {
            LevelMode::Bubble {
                x_deg: -asin_deg(g.2),
                y_deg: -asin_deg(g.1),
            }
        } else {
            LevelMode::Gauges {
                roll_deg: g.2.atan2(-g.1).to_degrees(),
                tilt_deg: tilt_of(g),
            }
        }
    }
}

/// The lens offset from plumb, as the mobile `LevelState.bubble` carries it.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Bubble {
    pub x: f64,
    pub y: f64,
}

/// The mobile `LevelState`: `available` false draws "No level data".
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Level {
    pub roll: f64,
    pub pitch: f64,
    pub available: bool,
    pub bubble: Option<Bubble>,
}

impl Default for Level {
    fn default() -> Self {
        Self {
            roll: 0.0,
            pitch: 0.0,
            available: false,
            bubble: None,
        }
    }
}

fn round1(value: f64) -> f64 {
    (value * 10.0).round() / 10.0
}

/// Feeds a reading from the status record once per push and draws it.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct LevelFeed {
    reading: LevelReading,
    seq: u32,
    /// The last gauges: they hold while the bubble shows.
    last: Level,
}

impl LevelFeed {
    /// `seq` counts the pushes that carried a level; a repeat of the last one is not new.
    pub fn observe(&mut self, seq: u32, hundredths: Option<(i32, i32)>, now: f64) {
        let Some((roll, tilt)) = hundredths else {
            return;
        };
        if seq == 0 || seq == self.seq {
            return;
        }
        self.seq = seq;
        self.reading
            .ingest_angles(f64::from(roll) / 100.0, f64::from(tilt) / 100.0, now);
        self.last = match self.reading.mode(now) {
            LevelMode::Gauges { roll_deg, tilt_deg } => Level {
                roll: round1(roll_deg),
                pitch: round1(tilt_deg),
                available: true,
                bubble: None,
            },
            LevelMode::Bubble { .. } => self.last,
            LevelMode::Unavailable => Level::default(),
        };
    }

    /// The slice the web UI draws at `now`, rounded to 0.1°.
    pub fn level(&self, now: f64) -> Level {
        match self.reading.mode(now) {
            LevelMode::Unavailable => Level::default(),
            LevelMode::Gauges { .. } => self.last,
            LevelMode::Bubble { x_deg, y_deg } => Level {
                bubble: Some(Bubble {
                    x: round1(x_deg),
                    y: round1(y_deg),
                }),
                available: true,
                ..self.last
            },
        }
    }

    /// A new link starts without a reading.
    pub fn reset(&mut self) {
        *self = Self::default();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(a: f64, b: f64) -> bool {
        (a - b).abs() <= 1e-6
    }

    #[test]
    fn a_level_camera_reads_its_own_roll_and_tilt() {
        let mut reading = LevelReading::default();
        reading.ingest_angles(12.0, -20.0, 0.0);
        let LevelMode::Gauges { roll_deg, tilt_deg } = reading.mode(0.0) else {
            panic!("expected gauges");
        };
        assert!(close(roll_deg, 12.0) && close(tilt_deg, -20.0));
    }

    #[test]
    fn angles_round_trip_through_gravity() {
        for (tilt, roll) in [
            (0.0, 0.0),
            (20.0, 10.0),
            (-35.0, -25.0),
            (-80.0, 30.0),
            (75.0, -120.0),
        ] {
            let g = gravity(roll, tilt);
            assert!(close(g.0 * g.0 + g.1 * g.1 + g.2 * g.2, 1.0));
            assert!(close(g.2.atan2(-g.1).to_degrees(), roll));
            assert!(close(tilt_of(g), tilt));
        }
    }

    #[test]
    fn near_plumb_the_bubble_shows_the_lens_offset_in_picture_axes() {
        let mut down = LevelReading::default();
        down.ingest_angles(0.0, -80.0, 0.0);
        let LevelMode::Bubble { x_deg, y_deg } = down.mode(0.0) else {
            panic!("expected the bubble");
        };
        assert!(close(x_deg, 0.0) && close(y_deg, 10.0));
        let mut turned = LevelReading::default();
        turned.ingest_angles(90.0, -80.0, 0.0);
        let LevelMode::Bubble { x_deg, y_deg } = turned.mode(0.0) else {
            panic!("expected the bubble");
        };
        assert!(close(x_deg, -10.0) && close(y_deg, 0.0));
    }

    #[test]
    fn the_bubble_enters_at_sixty_five_and_leaves_below_sixty() {
        let mut reading = LevelReading::default();
        let mut now = 0.0;
        let mut hold = |tilt: f64| {
            for _ in 0..40 {
                reading.ingest_angles(0.0, tilt, now);
                now += 0.1;
            }
            matches!(reading.mode(now - 0.1), LevelMode::Bubble { .. })
        };
        assert!(!hold(-63.0));
        assert!(hold(-70.0));
        assert!(hold(-62.0));
        assert!(!hold(-58.0));
    }

    #[test]
    fn non_finite_angles_are_ignored() {
        let mut reading = LevelReading::default();
        reading.ingest_angles(f64::NAN, 0.0, 0.0);
        reading.ingest_angles(0.0, f64::INFINITY, 0.0);
        assert_eq!(reading.mode(0.0), LevelMode::Unavailable);
    }

    #[test]
    fn smoothing_moves_part_way_at_most_ten_times_a_second() {
        let mut reading = LevelReading::default();
        reading.ingest_angles(0.0, 0.0, 0.0);
        // Too soon: ignored.
        reading.ingest_angles(0.0, 20.0, 0.05);
        assert!(
            matches!(reading.mode(0.05), LevelMode::Gauges { tilt_deg, .. } if close(tilt_deg, 0.0))
        );
        reading.ingest_angles(0.0, 20.0, 0.1);
        let LevelMode::Gauges { tilt_deg, .. } = reading.mode(0.1) else {
            panic!("expected gauges");
        };
        assert!(tilt_deg > 4.0 && tilt_deg < 8.0, "{tilt_deg}");
    }

    #[test]
    fn the_feed_takes_each_push_once_and_goes_stale() {
        let mut feed = LevelFeed::default();
        assert!(!feed.level(0.0).available);
        feed.observe(1, Some((300, 1200)), 0.0);
        let level = feed.level(0.0);
        assert!(level.available && level.bubble.is_none());
        assert!(close(level.roll, 3.0) && close(level.pitch, 12.0));
        // The same push again changes nothing; a held reading ages out.
        feed.observe(1, Some((0, 0)), 0.5);
        assert!(close(feed.level(0.5).pitch, 12.0));
        assert!(!feed.level(1.6).available);
        // Near plumb the gauges hold and the bubble reads the lens offset.
        feed.observe(2, Some((0, -8800)), 2.0);
        let plumb = feed.level(2.0);
        assert!(plumb.available);
        assert!(plumb.bubble.is_some_and(|b| close(b.y, 2.0)), "{plumb:?}");
        feed.reset();
        assert!(!feed.level(2.0).available);
    }
}
