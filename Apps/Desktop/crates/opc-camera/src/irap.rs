//! Whether an access unit can start decoding on its own: an IRAP (HEVC BLA / IDR / CRA)
//! or an AVC IDR.
//!
//! The feed watchdog asks how long ago the last one arrived (OpenPocketCine #443/#459,
//! `secondsSinceLastIrap`): an IRAP newer than the last `0x09/0xa8` enable means that
//! enable was answered, so a new loss needs its own request rather than waiting out the
//! old one's window.
//!
//! The codec latches from the parameter sets the camera sends ahead of its refreshes
//! (HEVC VPS / SPS / PPS `0x40 0x42 0x44`, AVC SPS / PPS `0x67 0x68`), as the phones'
//! assemblers do: a NAL header byte alone is ambiguous between the two (AVC `0x21`, a
//! reference P slice, reads as an HEVC BLA). Only the headers up to the first coded
//! slice are read, so a large picture costs no more than a small one.

/// Reads access units for IRAP slices, remembering the codec between them.
#[derive(Debug, Default, Clone)]
pub struct IrapProbe {
    avc: Option<bool>,
}

impl IrapProbe {
    pub fn new() -> Self {
        Self::default()
    }

    /// Forgets the codec: a new endpoint may carry the other one.
    pub fn reset(&mut self) {
        self.avc = None;
    }

    /// True when `access_unit`'s first coded slice is a random access point. False until
    /// a parameter set has named the codec.
    pub fn is_irap(&mut self, access_unit: &[u8]) -> bool {
        let mut index = 0;
        while index + 3 < access_unit.len() {
            let start = if access_unit[index..].starts_with(&[0, 0, 0, 1]) {
                4
            } else if access_unit[index..].starts_with(&[0, 0, 1]) {
                3
            } else {
                index += 1;
                continue;
            };
            let Some(&header) = access_unit.get(index + start) else {
                break;
            };
            index += start;
            match header {
                0x40 | 0x42 | 0x44 => {
                    self.avc = Some(false);
                    continue;
                }
                0x67 | 0x68 => {
                    self.avc = Some(true);
                    continue;
                }
                _ => {}
            }
            match self.avc {
                Some(true) => {
                    let nal_type = header & 0x1F;
                    if (1..=5).contains(&nal_type) {
                        return nal_type == 5;
                    }
                }
                Some(false) => {
                    let nal_type = (header >> 1) & 0x3F;
                    if nal_type <= 31 {
                        // 16..=23 are BLA, IDR, CRA and the reserved IRAP types.
                        return (16..=23).contains(&nal_type);
                    }
                }
                // A slice before any parameter set: nothing to read it by.
                None => return false,
            }
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEVC_VPS_IDR: &[u8] = &[0, 0, 0, 1, 0x40, 0x01, 0x0C, 0, 0, 0, 1, 0x26, 0x01, 0xAF];
    const HEVC_CRA: &[u8] = &[0, 0, 1, 0x2A, 0x01, 0xAF, 0x00];
    const HEVC_TRAIL: &[u8] = &[0, 0, 0, 1, 0x02, 0x01, 0xD0, 0x00];
    const HEVC_SEI_TRAIL: &[u8] = &[0, 0, 0, 1, 0x4E, 0x01, 0x05, 0, 0, 0, 1, 0x02, 0x01, 0xD0];
    const AVC_SPS_PPS_IDR: &[u8] = &[
        0, 0, 0, 1, 0x67, 0x64, 0x00, 0, 0, 0, 1, 0x68, 0xEE, 0x3C, 0, 0, 0, 1, 0x65, 0x88, 0x84,
    ];
    const AVC_IDR: &[u8] = &[0, 0, 0, 1, 0x65, 0x88, 0x84, 0x00, 0x21];
    const AVC_REF_P: &[u8] = &[0, 0, 0, 1, 0x21, 0x9A, 0x00, 0x10];

    #[test]
    fn hevc_refreshes_are_read_after_the_parameter_sets() {
        let mut probe = IrapProbe::new();
        assert!(probe.is_irap(HEVC_VPS_IDR));
        assert!(probe.is_irap(HEVC_CRA), "a CRA is a random access point");
        assert!(!probe.is_irap(HEVC_TRAIL));
        assert!(
            !probe.is_irap(HEVC_SEI_TRAIL),
            "a prefix SEI is not the slice"
        );
    }

    #[test]
    fn an_avc_idr_behind_its_parameter_sets_is_a_refresh() {
        let mut probe = IrapProbe::new();
        assert!(probe.is_irap(AVC_SPS_PPS_IDR));
        assert!(probe.is_irap(AVC_IDR));
        // `0x21` would read as an HEVC BLA; the latched codec says it is a P slice.
        assert!(!probe.is_irap(AVC_REF_P));
    }

    #[test]
    fn nothing_is_a_refresh_before_a_parameter_set_names_the_codec() {
        let mut probe = IrapProbe::new();
        assert!(!probe.is_irap(HEVC_CRA));
        assert!(!probe.is_irap(&[]));
        assert!(!probe.is_irap(&[0, 0, 1]));
        assert!(probe.is_irap(HEVC_VPS_IDR));
        probe.reset();
        assert!(
            !probe.is_irap(AVC_IDR),
            "a new endpoint names its codec again"
        );
    }
}
