//! Short-lived flashbang glare and the much smaller bursts on a deployed decoy.
use super::{Light, Out, hash};
use crate::demo::Demo;
use glam::Vec3;

// Both reference clips show the first sprite four ticks after the event at 64 Hz.
// Keep the visual offset separate from POV blindness and audio event timing.
pub(crate) const DELAY: f32 = 4. / 64.;
const LIFETIME: f32 = 0.25;

pub(super) fn flash(o: &mut Out, lights: &mut Vec<Light>, pos: Vec3, elapsed: f32) {
    // explosion_flashbang: radius 256, RGB 226/244/255, one linear fade.
    // The bright center builds for about five frames in the recorded flare.
    let age = elapsed - DELAY;
    if !(0. ..LIFETIME).contains(&age) {
        return;
    }
    let rise = (age / 0.08).min(1.);
    let k = (1. - age / LIFETIME) * (0.3 + 0.7 * rise);
    o.add(7, pos, 256., age, 0., 0.62 * k);
    lights.push(Light {
        pos,
        radius: 210.,
        color: Vec3::new(226., 244., 255.) / 255. * (0.95 * k),
    });
}

// A free camera in CS2 is flashed too: a bluish-white veil over the scene (not the HUD)
// that decays with a ~0.5 s time constant. Its strength follows the game's flash
// falloff: line of sight, distance and how directly the camera faces the burst.
const VEIL_RANGE: f32 = 1500.;
const VEIL_PEAK: f32 = 0.046;
const VEIL_DECAY: f32 = 0.42;
pub(crate) const VEIL_COLOR: [u8; 3] = [230, 241, 255];

pub(crate) fn veil(d: &Demo, t: f32, eye: Vec3, forward: Vec3, clear: impl Fn(Vec3) -> bool) -> f32 {
    let first = d.detonations.partition_point(|b| (b.0 as f32) < t - d.hz * 4.);
    let mut v: f32 = 0.;
    for &(at, pos, kind) in d.detonations[first..].iter().take_while(|b| b.0 as f32 <= t) {
        let age = (t - at as f32) / d.hz - DELAY;
        let to = Vec3::from(pos) - eye;
        let dist = to.length();
        if kind != 1 || age < 0. || dist >= VEIL_RANGE || !clear(Vec3::from(pos)) {
            continue;
        }
        let dot = forward.dot(to / dist.max(1.));
        let facing = if dot >= 0.6 { 1. } else if dot >= 0.3 { 0.7 } else if dot >= -0.2 { 0.4 } else { 0.2 };
        v = v.max(VEIL_PEAK * (1. - dist / VEIL_RANGE) * facing * (-age / VEIL_DECAY).exp());
    }
    v.min(0.9)
}

fn sparks(o: &mut Out, pos: Vec3, age: f32, seed: f32) {
    if !(0. ..LIFETIME).contains(&age) {
        return;
    }
    // weapon_decoy_ground_primary_01: +/-120 horizontally, 0..300 up,
    // gravity -600, quarter-second lifetime. The white streaks break into
    // individual hot flecks just above the casing.
    let fade = 1. - age / LIFETIME;
    let origin = pos + Vec3::Z * 3.;
    for i in 0..7 {
        let f = seed + i as f32 * 3.17;
        let v = Vec3::new(
            hash(f) * 240. - 120.,
            hash(f + 1.) * 240. - 120.,
            hash(f + 2.) * 300.,
        );
        let p = origin + v * age - Vec3::Z * 300. * age * age;
        if p.z < pos.z {
            continue;
        }
        let velocity = v - Vec3::Z * 600. * age;
        let length = velocity.length() * 0.025 * fade;
        o.axis(15, p, velocity, length, age, f, 1.3 * fade * fade);
        o.add(1, p, 0.76, age, 0.05, 0.95 * fade);
    }
    o.add(1, origin, 6., age, 0.85, 0.32 * (1. - age / 0.055));
}

pub(super) fn decoys(o: &mut Out, d: &Demo, t: f32) {
    for e in d
        .decoys
        .iter()
        .filter(|e| t >= e.start as f32 && t < e.end as f32 + d.hz)
    {
        let pos = Vec3::from(e.pos);
        // Don't start another simulated burst on top of the final pop.
        for at in e.pulses(d.hz).take_while(|&n| n as f32 <= t && ((e.end - n) as f32) > d.hz * 0.12) {
            let age = (t - at as f32) / d.hz;
            sparks(o, pos, age, (at % 997) as f32);
        }
        // weapon_decoy_ground_smoke_01 produces one-second wisps around
        // the casing even between shots. Stagger them to avoid popping.
        let age = (t - e.start as f32) / d.hz;
        let last = ((t.min(e.end as f32) - e.start as f32) / d.hz * 3.).floor() as i32;
        for i in (last - 2).max(0)..=last {
            let a = age - i as f32 / 3.;
            if a >= 1. {
                continue;
            }
            let f = i as f32;
            let drift = Vec3::new(8. * hash(f), 4., 25.) * a;
            o.add(
                2,
                pos + drift + Vec3::Z * 4.,
                20. + 2. * hash(f),
                a,
                f,
                0.18 * (a * 6.).min(1.) * (1. - a),
            );
        }
    }
}

pub(super) fn final_pop(o: &mut Out, pos: Vec3, elapsed: f32) {
    // The last shot throws a handful of sparks. There is no HE cloud or scorch.
    sparks(o, pos, elapsed - DELAY, 13.);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flare_and_light_share_the_recorded_window() {
        for (elapsed, visible) in [
            (0., false),
            (DELAY, true),
            (0.18, true),
            (DELAY + LIFETIME, false),
        ] {
            let mut s = vec![];
            let mut lights = vec![];
            flash(
                &mut Out { sprites: &mut s },
                &mut lights,
                Vec3::ZERO,
                elapsed,
            );
            assert_eq!(!s.is_empty(), visible);
            assert_eq!(!lights.is_empty(), visible);
            assert!(s.iter().all(|q| q.kind == 7 && q.size == 256.));
        }
    }

    #[test]
    fn decoy_pop_has_no_fireball_or_lasting_mark() {
        let mut s = vec![];
        final_pop(&mut Out { sprites: &mut s }, Vec3::ZERO, DELAY + 0.03);
        assert!(s.iter().any(|q| q.kind == 15));
        assert!(s.iter().all(|q| matches!(q.kind, 1 | 15) && q.pos.z >= 0.));
        s.clear();
        final_pop(&mut Out { sprites: &mut s }, Vec3::ZERO, 1.);
        assert!(s.is_empty());
    }
}
