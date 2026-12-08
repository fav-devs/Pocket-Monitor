//! Programmed gimbal moves: A → B, optionally → C, each leg over a chosen duration,
//! driven with native timed targets (`0x04/0x14`).
//!
//! Transcribed from the core's `GimbalMoveEngine` and the timing contract in
//! `docs/programmed-moves.md`, without the parts the desktop does not do yet: no
//! Bézier smoothing at B, no pause and resume, and no fitted-delay verification of
//! B. What is kept is everything that keeps the camera safe and the take honest:
//! the approach to A in steps under 120°, the two-second hold, legs split into native
//! sub-moves when they span 180° or 25.5 s, every target checked against fresh actual
//! pan so the firmware can never pick the route through the missing sector, and a
//! final check that the camera stopped where it was sent.
//!
//! Status: experimental; timing and positional accuracy are not qualified on a body.

use opc_camera::{Command, Status};

/// The reachable pan arc and tilt range, in display `0x04/0x05` degrees.
pub const PAN_MIN: f64 = -48.0;
pub const PAN_MAX: f64 = 225.0;
pub const TILT_MIN: f64 = -44.0;
pub const TILT_MAX: f64 = 70.0;
/// Middle of the unreachable arc in raw yaw; raw yaw below it is the long side.
pub const GAP_MID: f64 = (PAN_MAX + PAN_MIN - 360.0) / 2.0;

pub const MIN_DURATION: f64 = 0.5;
pub const MAX_DURATION: f64 = 120.0;
/// The firmware's one-command limit.
pub const NATIVE_MAX: f64 = 25.5;
pub const ARRIVE_DEG: f64 = 0.15;
pub const HOLD_SECONDS: f64 = 2.0;
/// Feedback older than this is not a pose to dispatch against.
pub const FRESH_SECONDS: f64 = 0.3;
/// A boundary dispatch later than this invalidates the take. The phones allow 20 ms
/// from a dedicated scheduler; the window's draw loop gets twice that.
pub const LATE_SECONDS: f64 = 0.04;

/// One gimbal pose: unwrapped yaw, display tilt, and the native pitch a target takes.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Waypoint {
    pub yaw: f64,
    pub pitch: f64,
    pub native_pitch: f64,
}

impl Waypoint {
    /// Raw `0x04/0x05` yaw (±180) onto the reachable interval, so A→B is plain
    /// subtraction and a straight line cannot cross the gap.
    pub fn unwrap_yaw(raw: f64) -> f64 {
        if raw < GAP_MID {
            raw + 360.0
        } else {
            raw
        }
    }

    /// The body's last attitude, if it has reported one.
    pub fn from_status(status: &Status) -> Option<Self> {
        let yaw = status.gimbal_yaw_tenth?;
        let pitch = status.gimbal_pitch_tenth?;
        let native = status.gimbal_native_pitch_tenth?;
        Some(Self {
            yaw: Self::unwrap_yaw(f64::from(yaw) / 10.0),
            pitch: f64::from(pitch) / 10.0,
            native_pitch: f64::from(native) / 10.0,
        })
    }

    pub fn is_reachable(&self) -> bool {
        self.yaw.is_finite()
            && self.pitch.is_finite()
            && self.native_pitch.is_finite()
            && (PAN_MIN..=PAN_MAX).contains(&self.yaw)
            && (TILT_MIN..=TILT_MAX).contains(&self.pitch)
            && (-180.0..=180.0).contains(&self.native_pitch)
    }

    pub fn label(&self) -> String {
        format!("pan {:+.1}° · tilt {:+.1}°", self.yaw, self.pitch)
    }

    fn distance(&self, other: &Self) -> f64 {
        (other.yaw - self.yaw).hypot(other.pitch - self.pitch)
    }

    /// The straight line between two poses. Native pitch follows its own short way
    /// between the two native pitches, as the core's `GimbalMoveEngine.lerp` does: it falls
    /// as display tilt rises, so adding the display delta would send a midpoint the wrong
    /// way.
    pub fn lerp(&self, to: &Self, u: f64) -> Self {
        let t = u.clamp(0.0, 1.0);
        let native_delta = wrap_angle(to.native_pitch - self.native_pitch);
        Self {
            yaw: self.yaw + (to.yaw - self.yaw) * t,
            pitch: self.pitch + (to.pitch - self.pitch) * t,
            native_pitch: wrap_angle(self.native_pitch + native_delta * t),
        }
    }

    /// The wire form: tenths, and the duration in tenths of a second, on the wrapped
    /// ±180° native pitch wire every layout but the Pocket 3's compact one reads.
    pub fn timed_target(&self, duration: f64) -> Command {
        self.timed_target_on(duration, NativePitchWire::Wrapped)
    }

    /// The wire form for a body that reads native pitch the `wire` way. The target's
    /// native pitch must already be in that convention ([`Self::on_wire`]).
    pub fn timed_target_on(&self, duration: f64, wire: NativePitchWire) -> Command {
        Command::GimbalTimedTarget {
            yaw_tenth: (self.yaw * 10.0).round() as i32,
            native_pitch_tenth: (self.native_pitch * 10.0).round() as i32,
            duration_tenths: ((duration * 10.0).round() as i64).clamp(1, 255) as u8,
            continuous_pitch: wire == NativePitchWire::Continuous,
        }
    }

    /// This target as a body on `wire` takes it while it reports `live`. `reference` is
    /// the reported native pitch the target is relative to: the pose at Start for a take,
    /// the pose at the recall for a preset. On the wrapped wire the target is unchanged.
    /// `None` stops the move: a reference or live pitch out of range, or a target farther
    /// than [`NativePitchWire::MAX_OFFSET_DEG`] from either.
    pub fn on_wire(&self, wire: NativePitchWire, reference: f64, live: &Self) -> Option<Self> {
        let around = wire.target(self.native_pitch, reference)?;
        let native_pitch = wire.wire_deg(around, live.native_pitch)?;
        Some(Self {
            native_pitch,
            ..*self
        })
    }
}

/// How the gimbal reads the native pitch of a `0x04/0x14` absolute target, per
/// `0x04/0x05` attitude layout. Native pitch is about 180° at level, so small tilts cross
/// the ±180° wrap of the reported value.
///
/// Transcribed from OpenCine `GimbalNativePitchWire` (`f1e46d00`, OpenPocketCine#621):
/// the 50-byte layout (and the desktop's other accepted lengths) keeps the wrapped wire
/// and its bytes; the Pocket 3's 49-byte compact layout drives straight to the number it
/// is sent, so a target is sent continuous beside its reference instead of wrapped to the
/// far side (a +174.4° reference looking down 9° is +183.4°, not −176.6°, which sent the
/// gimbal the long way into its limit).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum NativePitchWire {
    /// Targets go out in ±180°; this firmware turns the short way across the wrap.
    #[default]
    Wrapped,
    /// This firmware drives straight to the number it is sent.
    Continuous,
}

impl NativePitchWire {
    /// The Pocket 3's compact attitude layout on current firmware.
    pub const COMPACT_ATTITUDE_LENGTH: u16 = 49;
    /// The farthest a native target may sit from its reference or the live pitch: the
    /// tilt reach, as native pitch moves 1° per 1° of display tilt. Under half a turn, so
    /// the continuous value is unambiguous.
    pub const MAX_OFFSET_DEG: f64 = TILT_MAX - TILT_MIN;

    /// The convention of a body whose last attitude push was `length` bytes. Unknown
    /// (no push yet) and every length but the compact one keep the wrapped wire.
    pub fn for_attitude_length(length: Option<u16>) -> Self {
        if length == Some(Self::COMPACT_ATTITUDE_LENGTH) {
            Self::Continuous
        } else {
            Self::Wrapped
        }
    }

    pub fn from_status(status: &Status) -> Self {
        Self::for_attitude_length(status.gimbal_attitude_length)
    }

    /// Native pitch values the wire accepts in this convention.
    pub fn range(self) -> std::ops::RangeInclusive<f64> {
        match self {
            Self::Wrapped => -180.0..=180.0,
            Self::Continuous => (-180.0 - Self::MAX_OFFSET_DEG)..=(180.0 + Self::MAX_OFFSET_DEG),
        }
    }

    /// `target` expressed beside `reference`, a reported native pitch. The wrapped wire
    /// keeps it as is. `None` when the reference is outside ±180° or the offset exceeds
    /// [`Self::MAX_OFFSET_DEG`].
    pub fn target(self, target: f64, reference: f64) -> Option<f64> {
        if !target.is_finite() || !reference.is_finite() {
            return None;
        }
        match self {
            Self::Wrapped => Some(target),
            Self::Continuous => {
                if !(-180.0..=180.0).contains(&reference) {
                    return None;
                }
                let offset = wrap_angle(target - reference);
                (offset.abs() <= Self::MAX_OFFSET_DEG).then_some(reference + offset)
            }
        }
    }

    /// The native pitch to send for `target` while the gimbal reports `live`. The wrapped
    /// wire folds a continuous target back into ±180°, so its bytes match a wrapped one.
    /// The continuous wire sends the target as is when it lies within
    /// [`Self::MAX_OFFSET_DEG`] of `live`.
    pub fn wire_deg(self, target: f64, live: f64) -> Option<f64> {
        if !target.is_finite() || !live.is_finite() {
            return None;
        }
        match self {
            Self::Wrapped => Some(if (-180.0..=180.0).contains(&target) {
                target
            } else {
                wrap_angle(target)
            }),
            Self::Continuous => ((-180.0..=180.0).contains(&live)
                && self.range().contains(&target)
                && wrap_angle(target - live).abs() <= Self::MAX_OFFSET_DEG)
                .then_some(target),
        }
    }
}

fn wrap_angle(deg: f64) -> f64 {
    let mut wrapped = (deg + 180.0) % 360.0;
    if wrapped < 0.0 {
        wrapped += 360.0;
    }
    wrapped - 180.0
}

/// Absolute firmware targets may choose the shortest circular arc. Never send one
/// that could cross the body's missing pan sector.
pub fn can_send(live: &Waypoint, target: &Waypoint) -> bool {
    live.is_reachable()
        && target.is_reachable()
        && ((target.yaw * 10.0).round() / 10.0 - live.yaw).abs() < 180.0
}

/// The session's A·B·C path. C is optional. Durations are per leg.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Program {
    pub a: Option<Waypoint>,
    pub b: Option<Waypoint>,
    pub c: Option<Waypoint>,
    pub duration_ab: f64,
    pub duration_bc: f64,
    /// 0 keeps the exact B target; above it a Bézier fillet rounds B (see [`Curve`]).
    pub smoothness: f64,
}

impl Default for Program {
    fn default() -> Self {
        Self {
            a: None,
            b: None,
            c: None,
            duration_ab: 5.0,
            duration_bc: 5.0,
            smoothness: 0.0,
        }
    }
}

/// How often a smoothed take streams a target, and how far ahead each one is.
pub const CURVE_INTERVAL: f64 = 0.05;
pub const CURVE_LOOK_AHEAD: f64 = 0.1;

/// A quadratic Bézier fillet joining the two legs with matching angular velocity at
/// each join, transcribed from the core's `GimbalProgramCurve`. The fillet's
/// half-duration is half the shorter leg scaled by the smoothness; A and C stay exact,
/// B is the control point and is bypassed; the take's total duration is unchanged.
#[derive(Debug, Clone, PartialEq)]
pub struct Curve {
    pieces: Vec<Piece>,
    end: Waypoint,
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct Piece {
    from: Waypoint,
    control: Option<Waypoint>,
    to: Waypoint,
    duration: f64,
}

impl Curve {
    /// `None` without a positive smoothness or positive leg durations.
    pub fn new(
        a: Waypoint,
        b: Waypoint,
        c: Waypoint,
        duration_ab: f64,
        duration_bc: f64,
        smoothness: f64,
    ) -> Option<Self> {
        let sane = smoothness.is_finite()
            && smoothness > 0.0
            && duration_ab.is_finite()
            && duration_ab > 0.0
            && duration_bc.is_finite()
            && duration_bc > 0.0;
        if !sane {
            return None;
        }
        let half = duration_ab.min(duration_bc) * 0.5 * smoothness.min(1.0);
        let p = a.lerp(&b, 1.0 - half / duration_ab);
        let q = b.lerp(&c, half / duration_bc);
        Some(Self {
            pieces: vec![
                Piece {
                    from: a,
                    control: None,
                    to: p,
                    duration: duration_ab - half,
                },
                Piece {
                    from: p,
                    control: Some(b),
                    to: q,
                    duration: 2.0 * half,
                },
                Piece {
                    from: q,
                    control: None,
                    to: c,
                    duration: duration_bc - half,
                },
            ],
            end: c,
        })
    }

    pub fn duration(&self) -> f64 {
        self.pieces.iter().map(|piece| piece.duration).sum()
    }

    pub fn position(&self, time: f64) -> Waypoint {
        let Some(first) = self.pieces.first() else {
            return self.end;
        };
        if time <= 0.0 {
            return first.from;
        }
        let mut remaining = time;
        for piece in &self.pieces {
            if remaining <= piece.duration {
                let u = remaining / piece.duration;
                return match piece.control {
                    Some(control) => piece
                        .from
                        .lerp(&control, u)
                        .lerp(&control.lerp(&piece.to, u), u),
                    None => piece.from.lerp(&piece.to, u),
                };
            }
            remaining -= piece.duration;
        }
        self.end
    }

    /// The rest of the curve after `time`, starting from the pose the body actually
    /// stopped at: the cut piece's start moves, every later control point stays.
    pub fn remaining(&self, time: f64, pose: Waypoint) -> Self {
        let mut consumed = time.max(0.0);
        let mut rest: Vec<Piece> = Vec::new();
        for (index, piece) in self.pieces.iter().enumerate() {
            if consumed >= piece.duration {
                consumed -= piece.duration;
                continue;
            }
            let u = consumed / piece.duration;
            let mut cut = *piece;
            cut.from = pose;
            cut.control = piece.control.map(|control| control.lerp(&piece.to, u));
            cut.duration -= consumed;
            rest.push(cut);
            rest.extend(self.pieces[index + 1..].iter().copied());
            break;
        }
        if rest.is_empty() {
            rest.push(Piece {
                from: pose,
                control: None,
                to: self.end,
                duration: 0.1,
            });
        }
        let total: f64 = rest.iter().map(|piece| piece.duration).sum();
        if total < 0.1 {
            rest[0].duration += 0.1 - total;
        }
        Self {
            pieces: rest,
            end: self.end,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct Leg {
    label: &'static str,
    from: Waypoint,
    to: Waypoint,
    duration: f64,
}

impl Leg {
    fn needs_sub_moves(&self) -> bool {
        self.duration > NATIVE_MAX || (self.to.yaw - self.from.yaw).abs() >= 180.0
    }
}

#[derive(Debug, Clone, PartialEq)]
enum Phase {
    Approach,
    Hold,
    Run,
    /// Stopped mid-leg by the operator, with the remaining time frozen.
    Paused,
    Verify,
    Done,
    Failed(String),
}

/// What one tick asks the shell to do.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Output {
    /// A target and how long the camera has to reach it.
    pub target: Option<(Waypoint, f64)>,
    /// Send the native stop: the take is over, well or badly.
    pub stop: bool,
    pub finished: bool,
}

/// One take, from the approach to the final check.
#[derive(Debug, Clone, PartialEq)]
pub struct MoveEngine {
    phase: Phase,
    legs: Vec<Leg>,
    index: usize,
    elapsed: f64,
    approach_targets: Vec<Waypoint>,
    approach_duration: f64,
    pending_command: bool,
    /// Where the current routed leg's next part starts, in leg time.
    next_part_at: f64,
    /// The smoothed path, when the program asks for one; the legs then only name
    /// the take and its final target.
    curve: Option<Curve>,
    /// When the next look-ahead target is due, in curve time, and whether the final
    /// C target has gone out.
    next_curve_at: f64,
    final_sent: bool,
    /// Leg (or curve) time at the pause.
    paused_at: f64,
    /// How the body reads native pitch, and the reported native pitch at Start that every
    /// target of the take is sent beside.
    wire: NativePitchWire,
    reference: f64,
    /// A looped pass that continues without preparation: the first tick starts the take.
    pending_run: bool,
    /// Another looped pass follows: the take ends at its timed end, without the check.
    continues: bool,
}

impl MoveEngine {
    /// Plans the take from the body's live pose on the wrapped native pitch wire. An
    /// error is the operator's message.
    pub fn start(program: &Program, live: Waypoint) -> Result<Self, String> {
        Self::start_on(program, live, NativePitchWire::Wrapped)
    }

    /// Plans the take for a body that reads native pitch the `wire` way
    /// ([`NativePitchWire::from_status`]). Targets are planned as before and sent beside
    /// the native pitch the body reported at Start.
    pub fn start_on(
        program: &Program,
        live: Waypoint,
        wire: NativePitchWire,
    ) -> Result<Self, String> {
        let (Some(a), Some(b)) = (program.a, program.b) else {
            return Err("Set A and B before running".to_string());
        };
        let mut points = vec![a, b, live];
        points.extend(program.c);
        if !points.iter().all(Waypoint::is_reachable) {
            return Err("Set reachable gimbal points again".to_string());
        }
        let mut legs = vec![Leg {
            label: "A→B",
            from: a,
            to: b,
            duration: program.duration_ab,
        }];
        if let Some(c) = program.c {
            legs.push(Leg {
                label: "B→C",
                from: b,
                to: c,
                duration: program.duration_bc,
            });
        }
        if !legs.iter().all(|leg| {
            leg.duration.is_finite()
                && (MIN_DURATION..=MAX_DURATION).contains(&leg.duration)
                && (leg.duration * 10.0 - (leg.duration * 10.0).round()).abs() < 1e-6
        }) {
            return Err("Increase the move duration".to_string());
        }
        // Preparation follows the reachable arc to A in steps under 120°, each at least
        // half a second, then waits at A. It is outside the timed take.
        let steps = ((a.yaw - live.yaw).abs() / 120.0).ceil().max(1.0) as usize;
        let approach_targets = (1..=steps)
            .map(|step| live.lerp(&a, step as f64 / steps as f64))
            .collect();
        let approach_duration =
            (MIN_DURATION).max((live.distance(&a) / steps as f64 / 120.0 * 10.0).ceil() / 10.0);
        let needs_approach = live.distance(&a) > ARRIVE_DEG;
        let curve = program.c.and_then(|c| {
            Curve::new(
                a,
                b,
                c,
                program.duration_ab,
                program.duration_bc,
                program.smoothness,
            )
        });
        Ok(Self {
            phase: if needs_approach {
                Phase::Approach
            } else {
                Phase::Hold
            },
            legs,
            index: 0,
            elapsed: 0.0,
            approach_targets,
            approach_duration,
            pending_command: needs_approach,
            next_part_at: 0.0,
            curve,
            next_curve_at: 0.0,
            final_sent: false,
            paused_at: 0.0,
            wire,
            reference: live.native_pitch,
            pending_run: false,
            continues: false,
        })
    }

    /// A looped pass that continues the previous one ([`crate::move_loop`]): no approach
    /// and no hold, the take starts on the first tick, and targets stay beside the
    /// previous pass's `reference`.
    pub fn continue_on(
        program: &Program,
        live: Waypoint,
        wire: NativePitchWire,
        reference: f64,
    ) -> Result<Self, String> {
        let mut engine = Self::start_on(program, live, wire)?;
        engine.phase = Phase::Run;
        engine.pending_command = false;
        engine.pending_run = true;
        engine.reference = reference;
        Ok(engine)
    }

    /// Another pass follows: end at the timed end, as `finished`, without the check.
    pub fn set_continues(&mut self, continues: bool) {
        self.continues = continues;
    }

    /// Names the legs of a reversed pass: C→B, B→A (or B→A).
    pub fn set_reversed_labels(&mut self) {
        let labels: &[&'static str] = if self.legs.len() == 2 {
            &["C→B", "B→A"]
        } else {
            &["B→A"]
        };
        for (leg, label) in self.legs.iter_mut().zip(labels) {
            leg.label = label;
        }
    }

    /// The native pitch at Start the take's targets go beside.
    pub fn reference(&self) -> f64 {
        self.reference
    }

    /// Whether the timed take is under way (not preparing, paused or checking).
    pub fn is_taking(&self) -> bool {
        self.phase == Phase::Run && !self.pending_run
    }

    /// The native pitch convention the take's targets are in; the shell encodes them
    /// with it ([`Waypoint::timed_target_on`]).
    pub fn wire(&self) -> NativePitchWire {
        self.wire
    }

    pub fn is_running(&self) -> bool {
        matches!(
            self.phase,
            Phase::Approach | Phase::Hold | Phase::Run | Phase::Paused | Phase::Verify
        )
    }

    pub fn is_paused(&self) -> bool {
        self.phase == Phase::Paused
    }

    /// Whether the take rounds B rather than touching it.
    pub fn is_smoothed(&self) -> bool {
        self.curve.is_some()
    }

    /// Stops the motors and freezes the remaining time. Only a running leg pauses;
    /// the approach and the hold carry on.
    pub fn pause(&mut self) -> Output {
        if self.phase != Phase::Run {
            return Output::default();
        }
        self.paused_at = self.elapsed;
        self.phase = Phase::Paused;
        Output {
            target: None,
            stop: true,
            finished: false,
        }
    }

    /// Continues from the pose the body actually stopped at, without returning to A
    /// or counting down again. An exact leg is re-timed to its remaining tenths; a
    /// curve is cut and joined from the stopped pose.
    pub fn resume(&mut self, live: Waypoint) -> Output {
        if self.phase != Phase::Paused {
            return Output::default();
        }
        if !live.is_reachable() {
            return self.stop("Move interrupted — camera feedback lost");
        }
        self.phase = Phase::Run;
        self.elapsed = 0.0;
        if let Some(curve) = &self.curve {
            self.curve = Some(curve.remaining(self.paused_at, live));
            self.next_curve_at = 0.0;
            self.final_sent = false;
            return Output::default();
        }
        let leg = self.legs[self.index];
        let remaining = ((leg.duration - self.paused_at) * 10.0).ceil() / 10.0;
        self.legs[self.index] = Leg {
            label: leg.label,
            from: live,
            to: leg.to,
            duration: remaining.max(0.1),
        };
        self.start_leg(&live)
    }

    pub fn failure(&self) -> Option<&str> {
        match &self.phase {
            Phase::Failed(reason) => Some(reason),
            _ => None,
        }
    }

    /// The take in the mobile `MotionProgramState.status` words: the approach and the
    /// hold are `preparing`, a leg (paused or not) and the final check are `running`.
    pub fn stage(&self) -> &'static str {
        match self.phase {
            Phase::Approach | Phase::Hold => "preparing",
            Phase::Run | Phase::Paused | Phase::Verify => "running",
            Phase::Done => "done",
            Phase::Failed(_) => "failed",
        }
    }

    /// How far through the timed take, 0…1 (0 while preparing, 1 once checking).
    pub fn progress(&self) -> f64 {
        let total: f64 = match &self.curve {
            Some(curve) => curve.duration(),
            None => self.legs.iter().map(|leg| leg.duration).sum(),
        };
        if total <= 0.0 {
            return 0.0;
        }
        let at = if self.phase == Phase::Paused {
            self.paused_at
        } else {
            self.elapsed
        };
        let done = match (&self.phase, &self.curve) {
            (Phase::Approach | Phase::Hold, _) => 0.0,
            (Phase::Verify | Phase::Done, _) => total,
            (_, Some(_)) => at,
            _ => {
                let before: f64 = self.legs[..self.index].iter().map(|leg| leg.duration).sum();
                before + at.min(self.legs[self.index].duration)
            }
        };
        (done / total).clamp(0.0, 1.0)
    }

    /// What the top bar says while the take runs.
    pub fn readout(&self) -> String {
        match &self.phase {
            Phase::Approach => "MOVE · APPROACHING A".to_string(),
            Phase::Hold => format!(
                "MOVE · HOLD {:.1} s",
                (HOLD_SECONDS - self.elapsed).max(0.0)
            ),
            Phase::Run => match &self.curve {
                Some(curve) => format!(
                    "MOVE · CURVE {:.1} / {:.1} s",
                    self.elapsed.min(curve.duration()),
                    curve.duration()
                ),
                None => {
                    let leg = &self.legs[self.index];
                    format!(
                        "MOVE · {} {:.1} / {:.1} s",
                        leg.label,
                        self.elapsed.min(leg.duration),
                        leg.duration
                    )
                }
            },
            Phase::Paused => "MOVE · PAUSED".to_string(),
            Phase::Verify => "MOVE · CHECKING".to_string(),
            Phase::Done => "MOVE · DONE".to_string(),
            Phase::Failed(reason) => format!("MOVE STOPPED · {reason}"),
        }
    }

    pub fn cancel(&mut self) -> Output {
        self.phase = Phase::Failed("Stopped".to_string());
        Output {
            target: None,
            stop: true,
            finished: true,
        }
    }

    fn stop(&mut self, reason: &str) -> Output {
        self.phase = Phase::Failed(reason.to_string());
        Output {
            target: None,
            stop: true,
            finished: true,
        }
    }

    fn command(&self, live: &Waypoint, target: Waypoint, duration: f64) -> Result<Output, String> {
        if !can_send(live, &target) {
            return Err("Target would cross the gimbal's missing sector".to_string());
        }
        let Some(target) = target.on_wire(self.wire, self.reference, live) else {
            return Err("Move interrupted — gimbal pitch out of reach".to_string());
        };
        Ok(Output {
            target: Some((target, duration)),
            stop: false,
            finished: false,
        })
    }

    /// One step of `dt` seconds with the body's pose, `telemetry_age` seconds old.
    pub fn tick(&mut self, dt: f64, live: Option<Waypoint>, telemetry_age: f64) -> Output {
        if !self.is_running() {
            return Output::default();
        }
        let Some(live) = live.filter(|live| live.is_reachable()) else {
            return self.stop("Move interrupted — camera feedback lost");
        };
        let timing_ok = dt.is_finite() && dt > 0.0 && dt <= 0.12;
        if !timing_ok || !(0.0..=FRESH_SECONDS).contains(&telemetry_age) {
            return self.stop("Move interrupted — timing or camera feedback lost");
        }
        if self.pending_command {
            self.pending_command = false;
            self.elapsed = 0.0;
            let target = self.approach_targets[0];
            return match self.command(&live, target, self.approach_duration) {
                Ok(output) => output,
                Err(reason) => self.stop(&reason),
            };
        }
        if self.pending_run {
            self.pending_run = false;
            return self.begin_run(&live);
        }
        self.elapsed += dt;
        let a = self.legs[0].from;
        match self.phase.clone() {
            Phase::Approach => {
                let target = self.approach_targets[0];
                if self.elapsed >= self.approach_duration && live.distance(&target) <= ARRIVE_DEG {
                    self.approach_targets.remove(0);
                    self.elapsed = 0.0;
                    if let Some(next) = self.approach_targets.first().copied() {
                        return match self.command(&live, next, self.approach_duration) {
                            Ok(output) => output,
                            Err(reason) => self.stop(&reason),
                        };
                    }
                    self.phase = Phase::Hold;
                } else if self.elapsed > self.approach_duration + 0.5 {
                    return self.stop("Camera did not reach A");
                }
                Output::default()
            }
            Phase::Hold => {
                if live.distance(&a) > ARRIVE_DEG {
                    return self.stop("Camera moved before the take");
                }
                if self.elapsed + 1e-9 < HOLD_SECONDS {
                    return Output::default();
                }
                self.begin_run(&live)
            }
            Phase::Run if self.curve.is_some() => self.tick_curve(&live),
            Phase::Run => {
                let leg = self.legs[self.index];
                if self.elapsed + 1e-9 < leg.duration {
                    if leg.needs_sub_moves() {
                        return self.tick_routed_leg(&live);
                    }
                    return Output::default();
                }
                if leg.needs_sub_moves() && self.next_part_at < leg.duration {
                    return self.stop("Move interrupted — waypoint dispatch was late");
                }
                if self.elapsed - leg.duration > LATE_SECONDS + 1e-9 {
                    return self.stop("Move interrupted — waypoint dispatch was late");
                }
                if self.index + 1 < self.legs.len() {
                    self.index += 1;
                    self.elapsed = 0.0;
                    return self.start_leg(&live);
                }
                self.end_run()
            }
            Phase::Verify => {
                if self.elapsed < 0.3 {
                    return Output::default();
                }
                if live.distance(&self.legs[self.index].to) > ARRIVE_DEG {
                    return self.stop("Camera missed its final position");
                }
                self.phase = Phase::Done;
                Output {
                    target: None,
                    stop: false,
                    finished: true,
                }
            }
            Phase::Paused | Phase::Done | Phase::Failed(_) => Output::default(),
        }
    }

    /// A smoothed take: a 100 ms look-ahead target every 50 ms straight off the curve,
    /// the final C 100 ms before the end, and no exact-B checkpoint because the curve
    /// does not promise to touch B.
    fn tick_curve(&mut self, live: &Waypoint) -> Output {
        let Some(curve) = self.curve.clone() else {
            return Output::default();
        };
        let total = curve.duration();
        if self.elapsed >= total {
            // The check is against C, the last leg's end, which the curve promises.
            self.index = self.legs.len() - 1;
            return self.end_run();
        }
        if self.elapsed + 1e-9 < self.next_curve_at {
            return Output::default();
        }
        if self.elapsed - self.next_curve_at > LATE_SECONDS + 1e-9 {
            return self.stop("Move interrupted — waypoint dispatch was late");
        }
        let final_due = self.elapsed >= total - CURVE_LOOK_AHEAD - 1e-9;
        let (target, duration) = if final_due {
            if self.final_sent {
                self.next_curve_at = total;
                return Output::default();
            }
            self.final_sent = true;
            self.next_curve_at = total;
            (curve.position(total), (total - self.elapsed).max(0.1))
        } else {
            self.next_curve_at = self.elapsed + CURVE_INTERVAL;
            (
                curve.position(self.elapsed + CURVE_LOOK_AHEAD),
                CURVE_LOOK_AHEAD,
            )
        };
        match self.command(live, target, duration) {
            Ok(output) => output,
            Err(reason) => self.stop(&reason),
        }
    }

    fn begin_run(&mut self, live: &Waypoint) -> Output {
        self.phase = Phase::Run;
        self.elapsed = 0.0;
        if self.curve.is_some() {
            self.next_curve_at = 0.0;
            return self.tick_curve(live);
        }
        self.start_leg(live)
    }

    /// The timed end: the final check, or straight to done when another pass follows.
    fn end_run(&mut self) -> Output {
        self.elapsed = 0.0;
        if self.continues {
            self.phase = Phase::Done;
            return Output {
                target: None,
                stop: false,
                finished: true,
            };
        }
        self.phase = Phase::Verify;
        Output::default()
    }

    fn start_leg(&mut self, live: &Waypoint) -> Output {
        let leg = self.legs[self.index];
        if leg.needs_sub_moves() {
            self.next_part_at = 0.0;
            return self.send_routed_part(live);
        }
        match self.command(live, leg.to, leg.duration) {
            Ok(output) => output,
            Err(reason) => self.stop(&reason),
        }
    }

    fn tick_routed_leg(&mut self, live: &Waypoint) -> Output {
        if self.elapsed + 1e-9 < self.next_part_at {
            return Output::default();
        }
        if self.elapsed - self.next_part_at > LATE_SECONDS + 1e-9 {
            return self.stop("Move interrupted — waypoint dispatch was late");
        }
        self.send_routed_part(live)
    }

    /// A leg too long or too wide for one native command goes out as parts along the
    /// arc, each part's duration in native tenths and its target on the straight line
    /// at the elapsed fraction of the original leg.
    fn send_routed_part(&mut self, live: &Waypoint) -> Output {
        let leg = self.legs[self.index];
        let parts = (((leg.to.yaw - leg.from.yaw).abs() / 120.0).ceil() as usize)
            .max((leg.duration / NATIVE_MAX).ceil() as usize)
            .max(1);
        let ticks = (leg.duration * 10.0).round() as usize;
        let start = self.next_part_at;
        let mut end_ticks = 0usize;
        for part in 0..parts {
            end_ticks += ticks / parts + usize::from(part < ticks % parts);
            let end = end_ticks as f64 / 10.0;
            if end <= start + 1e-9 {
                continue;
            }
            self.next_part_at = end;
            let target = if part == parts - 1 {
                leg.to
            } else {
                leg.from.lerp(&leg.to, end / leg.duration)
            };
            let duration = (end_ticks as f64 - (start * 10.0).round()) / 10.0;
            return match self.command(live, target, duration) {
                Ok(output) => output,
                Err(reason) => self.stop(&reason),
            };
        }
        self.stop("Move interrupted — waypoint dispatch was late")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(yaw: f64, pitch: f64) -> Waypoint {
        Waypoint {
            yaw,
            pitch,
            native_pitch: pitch,
        }
    }

    fn program(a: Waypoint, b: Waypoint, c: Option<Waypoint>, seconds: f64) -> Program {
        Program {
            a: Some(a),
            b: Some(b),
            c,
            duration_ab: seconds,
            duration_bc: seconds,
            smoothness: 0.0,
        }
    }

    /// Drives the engine with a body that lands wherever it was sent, on time.
    fn run(engine: &mut MoveEngine, mut live: Waypoint, seconds: f64) -> Vec<(Waypoint, f64)> {
        let mut sent = Vec::new();
        let mut t = 0.0;
        while t < seconds && engine.is_running() {
            let out = engine.tick(0.04, Some(live), 0.05);
            if let Some((target, duration)) = out.target {
                sent.push((target, duration));
                live = target;
            }
            t += 0.04;
        }
        sent
    }

    #[test]
    fn a_smoothed_take_streams_look_ahead_targets_and_bypasses_b() {
        let (a, b, c) = (at(10.0, 0.0), at(50.0, 10.0), at(90.0, 0.0));
        let mut program = program(a, b, Some(c), 2.0);
        program.smoothness = 0.5;
        let mut engine = MoveEngine::start(&program, a).unwrap();
        assert!(engine.is_smoothed());
        let sent = run(&mut engine, a, 12.0);
        assert!(!engine.is_running());
        assert_eq!(engine.readout(), "MOVE · DONE");
        // A target every 50 ms for a 4 s take; this driver ticks at 40 ms, so one
        // goes out every second tick, less the final look-ahead, plus C.
        assert!(
            (45..=82).contains(&sent.len()),
            "targets streamed: {}",
            sent.len()
        );
        assert!(sent[..sent.len() - 1]
            .iter()
            .all(|(_, duration)| (duration - 0.1).abs() < 1e-9));
        assert_eq!(sent.last().unwrap().0, c, "C is exact");
        assert!(
            sent.iter().all(|(target, _)| target.distance(&b) > 0.5),
            "B is rounded, never touched"
        );
        // The curve's midpoint sits between the legs, not on B.
        let curve = Curve::new(a, b, c, 2.0, 2.0, 0.5).unwrap();
        let mid = curve.position(2.0);
        assert!(mid.distance(&b) > 1.0 && mid.distance(&b) < 20.0);
        assert_eq!(curve.position(0.0), a);
        assert_eq!(curve.position(4.0), c);
    }

    #[test]
    fn a_paused_leg_resumes_from_where_the_body_stopped_with_the_time_left() {
        let (a, b) = (at(10.0, 0.0), at(50.0, 0.0));
        let mut engine = MoveEngine::start(&program(a, b, None, 4.0), a).unwrap();
        // Through the hold and into the leg.
        let sent = run(&mut engine, a, 2.5);
        assert_eq!(sent.last().unwrap(), &(b, 4.0));
        assert!(engine.readout().starts_with("MOVE · A→B"));
        // One second in, the operator pauses: the motors stop, the time freezes.
        for _ in 0..25 {
            engine.tick(0.04, Some(a), 0.05);
        }
        let paused = engine.pause();
        assert!(paused.stop && !paused.finished);
        assert!(engine.is_paused() && engine.is_running());
        assert_eq!(engine.readout(), "MOVE · PAUSED");
        assert!(
            engine.tick(0.04, Some(a), 0.05).target.is_none(),
            "paused sends nothing"
        );
        // Resume from the pose the body settled at: the rest of the leg, re-timed.
        let stopped = at(20.0, 0.0);
        let resumed = engine.resume(stopped);
        let (target, duration) = resumed.target.expect("a target");
        assert_eq!(target, b);
        // Half a second ran before the extra second of ticks: 2.5 s of the 4 are left.
        assert!(
            (duration - 2.5).abs() < 0.11,
            "the time left, in tenths: {duration}"
        );
        assert!(engine.pause().stop, "and it can pause again");
        let again = engine.resume(at(30.0, 0.0)).target.expect("a target");
        assert_eq!(again.0, b);
        // The body lands on B as sent; the take checks and finishes.
        let rest = run(&mut engine, b, 10.0);
        assert!(rest.is_empty());
        assert_eq!(engine.readout(), "MOVE · DONE");
    }

    #[test]
    fn a_paused_curve_is_cut_and_joined_from_the_stopped_pose() {
        let (a, b, c) = (at(10.0, 0.0), at(50.0, 10.0), at(90.0, 0.0));
        let mut program = program(a, b, Some(c), 2.0);
        program.smoothness = 1.0;
        let mut engine = MoveEngine::start(&program, a).unwrap();
        run(&mut engine, a, 2.5);
        for _ in 0..25 {
            engine.tick(0.04, Some(a), 0.05);
        }
        assert!(engine.pause().stop);
        let stopped = at(25.0, 3.0);
        assert!(
            engine.resume(stopped).target.is_none(),
            "the next tick streams"
        );
        let sent = run(&mut engine, stopped, 10.0);
        assert!(!sent.is_empty());
        assert_eq!(sent.last().unwrap().0, c);
        assert_eq!(engine.readout(), "MOVE · DONE");
        assert!(engine.cancel().stop);
    }

    #[test]
    fn raw_yaw_unwraps_onto_the_reachable_arc() {
        assert_eq!(Waypoint::unwrap_yaw(10.0), 10.0);
        assert_eq!(Waypoint::unwrap_yaw(-135.0), 225.0);
        assert_eq!(Waypoint::unwrap_yaw(-48.0), -48.0);
        assert!(at(225.0, 0.0).is_reachable());
        assert!(!at(-60.0, 0.0).is_reachable());
        assert!(!at(0.0, 80.0).is_reachable());
    }

    #[test]
    fn a_take_approaches_holds_runs_and_verifies() {
        let a = at(10.0, 0.0);
        let b = at(50.0, 10.0);
        let mut engine = MoveEngine::start(&program(a, b, None, 4.0), at(0.0, 0.0)).unwrap();
        let sent = run(&mut engine, at(0.0, 0.0), 10.0);
        assert_eq!(sent.len(), 2, "one approach command, one leg: {sent:?}");
        assert_eq!(sent[0].0, a);
        assert!(
            (sent[0].1 - 0.5).abs() < 1e-9,
            "a short approach takes the floor"
        );
        assert_eq!(sent[1], (b, 4.0));
        assert_eq!(engine.readout(), "MOVE · DONE");
        assert!(!engine.is_running());
    }

    #[test]
    fn a_continued_pass_starts_at_once_and_a_continuing_take_skips_the_check() {
        // Ping-pong (`crate::move_loop`): the reverse starts on the first tick from where
        // the forward ended, with no approach, no hold and no final check in between.
        let (a, b) = (at(10.0, 0.0), at(50.0, 10.0));
        let forward = program(a, b, None, 1.0);
        let mut engine = MoveEngine::start(&forward, a).unwrap();
        engine.set_continues(true);
        let mut live = a;
        let mut ticks = 0;
        while engine.is_running() {
            let out = engine.tick(0.04, Some(live), 0.05);
            if let Some((target, _)) = out.target {
                live = target;
            }
            ticks += 1;
        }
        assert_eq!(engine.stage(), "done");
        // 2 s hold, 1 s leg, then done on the same tick: no 0.3 s check.
        assert!(ticks <= 77, "ticks: {ticks}");

        let reverse = crate::move_loop::reversed(&forward);
        let mut engine =
            MoveEngine::continue_on(&reverse, b, NativePitchWire::Wrapped, 3.0).unwrap();
        engine.set_reversed_labels();
        assert_eq!(engine.reference(), 3.0);
        assert!(!engine.is_taking());
        let out = engine.tick(0.04, Some(b), 0.05);
        assert!(engine.is_taking());
        assert_eq!(out.target.map(|(_, duration)| duration), Some(1.0));
        assert!(engine.readout().starts_with("MOVE · B→A"));
        let sent = run(&mut engine, out.target.unwrap().0, 3.0);
        assert!(sent.is_empty());
        assert_eq!(engine.readout(), "MOVE · DONE");
    }

    #[test]
    fn a_far_approach_is_taken_in_steps_under_120_degrees() {
        let a = at(220.0, 0.0);
        let mut engine =
            MoveEngine::start(&program(a, at(200.0, 0.0), None, 2.0), at(0.0, 0.0)).unwrap();
        let sent = run(&mut engine, at(0.0, 0.0), 12.0);
        let approach: Vec<f64> = sent.iter().take(2).map(|(w, _)| w.yaw).collect();
        assert_eq!(approach, [110.0, 220.0]);
        assert!(
            sent[0].1 >= 110.0 / 120.0,
            "each step allows 120°/s: {}",
            sent[0].1
        );
        assert_eq!(sent.last().unwrap().0.yaw, 200.0);
    }

    #[test]
    fn a_wide_leg_goes_out_as_native_parts_along_the_arc() {
        let a = at(0.0, 0.0);
        let b = at(200.0, 0.0);
        let mut engine = MoveEngine::start(&program(a, b, None, 10.0), a).unwrap();
        let sent = run(&mut engine, a, 20.0);
        assert_eq!(sent.len(), 2, "{sent:?}");
        assert_eq!(sent[0].0.yaw, 100.0);
        assert_eq!(sent[0].1, 5.0);
        assert_eq!(sent[1].0.yaw, 200.0);
        assert_eq!(sent[1].1, 5.0);
        assert_eq!(engine.readout(), "MOVE · DONE");
    }

    #[test]
    fn a_long_leg_is_split_at_the_native_limit() {
        let a = at(0.0, 0.0);
        let b = at(30.0, 0.0);
        let mut engine = MoveEngine::start(&program(a, b, None, 40.0), a).unwrap();
        let sent = run(&mut engine, a, 60.0);
        assert_eq!(sent.len(), 2);
        assert!(sent.iter().all(|(_, d)| *d <= NATIVE_MAX));
        assert!((sent[0].1 + sent[1].1 - 40.0).abs() < 1e-9);
    }

    #[test]
    fn stale_feedback_or_a_body_that_never_arrives_stops_the_take() {
        let a = at(10.0, 0.0);
        let mut engine =
            MoveEngine::start(&program(a, at(20.0, 0.0), None, 2.0), at(0.0, 0.0)).unwrap();
        assert!(engine.tick(0.04, Some(at(0.0, 0.0)), 0.05).target.is_some());
        let out = engine.tick(0.04, Some(at(0.0, 0.0)), 0.5);
        assert!(out.stop);
        assert!(engine.failure().unwrap().contains("feedback"));

        let mut engine =
            MoveEngine::start(&program(a, at(20.0, 0.0), None, 2.0), at(0.0, 0.0)).unwrap();
        engine.tick(0.04, Some(at(0.0, 0.0)), 0.05);
        let mut out = Output::default();
        for _ in 0..40 {
            out = engine.tick(0.04, Some(at(0.0, 0.0)), 0.05);
            if out.stop {
                break;
            }
        }
        assert!(out.stop);
        assert_eq!(engine.failure(), Some("Camera did not reach A"));
    }

    #[test]
    fn a_target_half_a_turn_away_is_never_sent() {
        assert!(!can_send(&at(0.0, 0.0), &at(180.0, 0.0)));
        assert!(can_send(&at(0.0, 0.0), &at(179.9, 0.0)));
        assert!(!can_send(&at(-60.0, 0.0), &at(0.0, 0.0)));
        assert_eq!(
            at(12.34, -5.0).timed_target(2.0),
            Command::GimbalTimedTarget {
                yaw_tenth: 123,
                native_pitch_tenth: -50,
                duration_tenths: 20,
                continuous_pitch: false,
            }
        );
    }

    // OpenCine `f1e46d00` (OpenPocketCine#621): the Pocket 3's 49-byte attitude reads
    // continuous native pitch. Vectors from upstream `GimbalAttitudeLayoutTests`.

    fn near(value: Option<f64>, expected: f64) -> bool {
        value.is_some_and(|v| (v - expected).abs() < 1e-9)
    }

    fn native_tenths(command: &Command) -> i32 {
        match command {
            Command::GimbalTimedTarget {
                native_pitch_tenth, ..
            } => *native_pitch_tenth,
            other => panic!("not a timed target: {other:?}"),
        }
    }

    #[test]
    fn only_the_compact_attitude_reads_continuous_native_pitch() {
        let wire = NativePitchWire::for_attitude_length;
        assert_eq!(wire(Some(49)), NativePitchWire::Continuous);
        for other in [None, Some(50), Some(22), Some(48), Some(64)] {
            assert_eq!(wire(other), NativePitchWire::Wrapped, "{other:?}");
        }
        let status = Status {
            gimbal_attitude_length: Some(49),
            ..Status::default()
        };
        assert_eq!(
            NativePitchWire::from_status(&status),
            NativePitchWire::Continuous
        );
        assert_eq!(NativePitchWire::MAX_OFFSET_DEG, 114.0);
    }

    #[test]
    fn continuous_targets_stop_when_the_reference_or_live_pose_is_implausible() {
        let wire = NativePitchWire::Continuous;
        assert!(near(wire.target(-176.6, 174.4), 183.4));
        assert!(near(wire.target(169.4, 174.4), 169.4));
        assert!(near(wire.target(-178.3, 174.4), 181.7));
        assert_eq!(wire.target(0.0, 174.4), None, "outside the reach");
        assert_eq!(
            wire.target(10.0, 190.0),
            None,
            "a reference is a reported pitch"
        );
        assert_eq!(wire.target(10.0, f64::NAN), None);
        assert!(near(wire.wire_deg(183.4, -178.3), 183.4));
        assert_eq!(
            wire.wire_deg(183.4, 20.0),
            None,
            "the gimbal is not near it"
        );
        assert_eq!(wire.wire_deg(183.4, 200.0), None);
        assert_eq!(wire.wire_deg(400.0, 179.0), None);
        let wrapped = NativePitchWire::Wrapped;
        assert_eq!(
            wrapped.wire_deg(183.4, 174.4).map(|v| (v * 10.0).round()),
            Some(-1766.0)
        );
        assert_eq!(wrapped.target(-176.6, 174.4), Some(-176.6));
    }

    #[test]
    fn programmed_targets_are_sent_beside_the_start_reference() {
        let start = Waypoint {
            yaw: 0.0,
            pitch: 5.6,
            native_pitch: 174.4,
        };
        // Upstream plans B's native pitch from the live pose: 174.4 + 15.6 wraps to -170.
        let b = Waypoint {
            yaw: 30.0,
            pitch: -10.0,
            native_pitch: -170.0,
        };
        let mid = start.lerp(&b, 0.5);
        assert!(near(Some(mid.native_pitch), -177.8), "{mid:?}");
        for (target, continuous, wrapped) in [(b, 1900, -1700), (mid, 1822, -1778)] {
            let sent = target
                .on_wire(NativePitchWire::Continuous, 174.4, &start)
                .unwrap();
            let command = sent.timed_target_on(2.0, NativePitchWire::Continuous);
            assert_eq!(native_tenths(&command), continuous);
            assert!(matches!(
                command,
                Command::GimbalTimedTarget {
                    continuous_pitch: true,
                    ..
                }
            ));
            let same = target
                .on_wire(NativePitchWire::Wrapped, 174.4, &start)
                .unwrap();
            assert_eq!(native_tenths(&same.timed_target(2.0)), wrapped);
            assert_eq!(
                same.timed_target(2.0),
                target.timed_target(2.0),
                "unchanged"
            );
        }
        assert_eq!(b.on_wire(NativePitchWire::Continuous, 250.0, &start), None);
    }

    /// A take near the wrap on the compact layout: every target stays on the Start side,
    /// even after the body has crossed and reports the other sign.
    #[test]
    fn a_compact_take_keeps_native_pitch_on_the_start_side() {
        let a = Waypoint {
            yaw: 0.0,
            pitch: 5.6,
            native_pitch: 174.4,
        };
        let b = Waypoint {
            yaw: 30.0,
            pitch: -10.0,
            native_pitch: -170.0,
        };
        let mut engine =
            MoveEngine::start_on(&program(a, b, None, 4.0), a, NativePitchWire::Continuous)
                .unwrap();
        assert_eq!(engine.wire(), NativePitchWire::Continuous);
        let mut live = a;
        let mut sent = Vec::new();
        let mut t = 0.0;
        while t < 10.0 && engine.is_running() {
            let out = engine.tick(0.04, Some(live), 0.05);
            if let Some((target, _)) = out.target {
                sent.push(target.native_pitch);
                // The body lands there and reports it wrapped, as attitude does.
                live = Waypoint {
                    native_pitch: wrap_angle(target.native_pitch),
                    ..target
                };
            }
            t += 0.04;
        }
        assert!(engine.failure().is_none(), "{:?}", engine.failure());
        assert!(near(sent.last().copied(), 190.0), "{sent:?}");
        assert!(sent.iter().all(|native| *native > 0.0), "{sent:?}");

        // The same take on the wrapped wire sends the bytes it always did.
        let mut engine = MoveEngine::start(&program(a, b, None, 4.0), a).unwrap();
        let sent = run(&mut engine, a, 10.0);
        assert_eq!(sent.last().unwrap().0, b);
    }

    #[test]
    fn a_compact_take_stops_on_implausible_live_pitch() {
        let a = Waypoint {
            yaw: 0.0,
            pitch: 5.6,
            native_pitch: 174.4,
        };
        let b = Waypoint {
            yaw: 30.0,
            pitch: -10.0,
            native_pitch: -170.0,
        };
        let mut engine =
            MoveEngine::start_on(&program(a, b, None, 4.0), a, NativePitchWire::Continuous)
                .unwrap();
        // Held at A for the hold, then the body reports native 0° at the leg's start.
        let mut t = 0.0;
        while t < HOLD_SECONDS + 0.2 && engine.is_running() {
            let live = if t < HOLD_SECONDS - 0.1 {
                a
            } else {
                Waypoint {
                    native_pitch: 0.0,
                    ..a
                }
            };
            let out = engine.tick(0.04, Some(live), 0.05);
            assert!(out.target.is_none(), "{out:?}");
            t += 0.04;
        }
        assert_eq!(
            engine.failure(),
            Some("Move interrupted — gimbal pitch out of reach")
        );
    }

    #[test]
    fn a_program_needs_a_and_b_and_a_sane_duration() {
        let live = at(0.0, 0.0);
        assert!(MoveEngine::start(&Program::default(), live).is_err());
        let mut bad = program(at(0.0, 0.0), at(10.0, 0.0), None, 0.3);
        assert_eq!(
            MoveEngine::start(&bad, live).unwrap_err(),
            "Increase the move duration"
        );
        bad.duration_ab = 2.0;
        bad.b = Some(at(300.0, 0.0));
        assert_eq!(
            MoveEngine::start(&bad, live).unwrap_err(),
            "Set reachable gimbal points again"
        );
    }
}
