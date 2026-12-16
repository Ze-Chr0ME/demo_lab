//! Sparse network impulses and zoom changes are expanded once at import time.
use super::{Parser, Pose, Result, Track};
use std::{collections::HashSet, time::Instant};

const PAWN: &str = "CCSPlayerPawn";
const CONTROLLER: &str = "CCSPlayerController";
const FIELDS: [&str; 10] = [
    "m_hController",
    "m_vecViewOffset.m_vecZ",
    "m_pMovementServices.m_flDuckAmount",
    "m_pCameraServices.m_iFOV",
    "m_pCameraServices.m_iFOVStart",
    "m_pCameraServices.m_flFOVTime",
    "m_pCameraServices.m_flFOVRate",
    "m_pCameraServices.m_vecCsViewPunchAngle",
    "m_pCameraServices.m_nCsViewPunchAngleTick",
    "m_EconGloves.m_iItemDefinitionIndex",
];

#[derive(Default)]
struct State {
    next: usize,
    zoom: Option<(u32, i32)>,
    impulse: Option<(i64, i32)>,
}

impl State {
    // Server timestamps use a different epoch from demo ticks. Use their
    // changes as markers, then measure elapsed time in the demo clock.
    fn zoom(&mut self, p: &mut Pose, hz: f32, time: f32, rate: f32, start: u32, target: u32) {
        let target = match target {
            0 if !p.scoped => 90,
            5..=120 => target,
            _ => return,
        };
        let marker = time.to_bits();
        let (old, since) = self.zoom.get_or_insert((marker, p.tick));
        if *old != marker {
            *old = marker;
            *since = p.tick;
        }
        p.fov = target as f32;
        if (5..=120).contains(&start) && rate > 0. && rate <= 1. {
            let t = ((p.tick - *since) as f32 / (hz * rate)).clamp(0., 1.);
            p.fov = start as f32 + (p.fov - start as f32) * t * t * (3. - 2. * t);
        }
    }

    fn punch(&mut self, p: &mut Pose, hz: f32, marker: i64, angles: [f32; 3]) {
        let (old, since) = self.impulse.get_or_insert((marker, p.tick - hz as i32));
        if *old != marker {
            *old = marker;
            *since = p.tick;
        }
        let age = (p.tick - *since) as f32 / hz;
        // The last impulse remains in the network field even after recovery.
        if marker > 0 && angles.iter().all(|v| v.is_finite() && v.abs() <= 45.) {
            let weight = if age < 0.5 { (-14. * age).exp() } else { 0. };
            p.punch = Some(angles.map(|a| a * weight));
        }
    }
}

pub(super) fn read(parser: &Parser, tracks: &mut [Track], hz: f32, last: i32) -> Result<()> {
    let now = Instant::now();
    let schema = parser.parse_send_tables()?;
    let (Some(pawn), Some(controller)) = (schema.get(PAWN), schema.get(CONTROLLER)) else {
        return Ok(());
    };
    let steam = controller.resolve_field_key("m_steamID");
    let [owner, eye, duck, fov, start, time, rate, angles, tick, gloves] =
        FIELDS.map(|field| pawn.resolve_field_key(field));
    let filter = parser.tick_property_filter(vec![
        (PAWN, FIELDS.map(String::from).to_vec()),
        (CONTROLLER, vec!["m_steamID".into()]),
    ])?;
    // Packed keys only remain valid while the schema is unchanged.
    let Some(filter) = filter else { return Ok(()) };
    let mut states: Vec<_> = tracks.iter().map(|_| State::default()).collect();
    let mut count = 0;
    parser.decode_segment_with_properties(
        None,
        last,
        &HashSet::from([CONTROLLER, PAWN]),
        Some(&filter),
        |ctx| {
            for (_, e) in ctx
                .entities()
                .iter()
                .filter(|(_, e)| e.active && e.class_name.as_ref() == PAWN)
            {
                let Some(id) = ctx
                    .entities()
                    .get_by_handle(e.get_u32(owner))
                    .and_then(|c| c.get_u64(steam))
                else {
                    continue;
                };
                let Ok(i) = tracks.binary_search_by_key(&id, |t| t.id) else {
                    continue;
                };
                let state = &mut states[i];
                let track = &mut tracks[i];
                let poses = &mut track.poses;
                while poses.get(state.next).is_some_and(|p| p.tick < ctx.tick()) {
                    state.next += 1;
                }
                let Some(p) = poses.get_mut(state.next).filter(|p| p.tick == ctx.tick()) else {
                    continue;
                };
                if p.hp == 0 {
                    continue;
                }
                let has = |k: Option<u64>| k.is_some_and(|k| e.fields.contains_key(&k));
                let height = e.get_f32(eye);
                if (30.0..=78.0).contains(&height) {
                    p.eye = height;
                }
                let amount = e.get_f32(duck);
                if has(duck) && (0.0..=1.0).contains(&amount) {
                    p.duck = amount;
                }
                if has(fov) {
                    state.zoom(
                        p,
                        hz,
                        e.get_f32(time),
                        e.get_f32(rate),
                        e.get_u32(start),
                        e.get_u32(fov),
                    );
                }
                if has(gloves) {
                    track.gloves[p.ct as usize] = e.get_u32(gloves) as u16;
                }
                if has(angles) && has(tick) {
                    state.punch(p, hz, e.get_i64(tick), e.get_qangle(angles));
                }
                count += 1;
            }
        },
    )?;
    eprintln!("{count} recorded camera samples in {:.2?}", now.elapsed());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zoom_uses_demo_ticks_and_the_recorded_transition_duration() {
        let mut state = State::default();
        let mut p = Pose {
            tick: 100,
            scoped: true,
            ..Default::default()
        };
        for (tick, expected) in [(100, 40.), (102, 25.), (104, 10.), (200, 10.)] {
            p.tick = tick;
            state.zoom(&mut p, 64., 303.8, 0.0625, 40, 10);
            assert_eq!(p.fov, expected);
        }
        p.scoped = false;
        state.zoom(&mut p, 64., 304., 0., 10, 0);
        assert_eq!(p.fov, 90.);
    }

    #[test]
    fn persistent_punch_field_only_kicks_on_a_new_marker() {
        let mut state = State::default();
        let mut p = Pose::default();
        let a = [-2., 1., -4.];
        state.punch(&mut p, 64., 1234, a);
        assert_eq!(p.punch, Some([0.; 3]));
        p.tick = 100;
        state.punch(&mut p, 64., 1434, a);
        assert_eq!(p.punch, Some(a));
        p.tick += 32;
        state.punch(&mut p, 64., 1434, a);
        assert_eq!(p.punch, Some([0.; 3]));
    }
}
