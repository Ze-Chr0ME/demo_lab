use crate::{
    demo::Demo,
    render::{SmokeVolume, Sprite},
};
use glam::Vec3;

/// Decoy pulses, tracers and muzzle flashes. Grenade blasts and fires live in grenades.rs.
pub fn sprites(d: &Demo, t: f32) -> Vec<Sprite> {
    let tick = t as i32;
    let mut out = vec![];
    for e in d.decoys.iter().filter(|e| e.start <= tick && tick < e.end) {
        let pos = Vec3::from(e.pos) + Vec3::Z * 4.;
        if let Some(at) = e.pulses(d.hz).take_while(|&n| n <= tick).last() {
            let age = (t - at as f32) / d.hz;
            if age < 0.09 {
                out.push(Sprite {
                    kind: 1,
                    pos,
                    axis: Vec3::ZERO,
                    size: 17.,
                    age,
                    seed: 0.3,
                    alpha: 1. - age / 0.09,
                });
            }
            if age < 0.5 {
                out.push(Sprite {
                    kind: 2,
                    pos: pos + Vec3::Z * age * 28.,
                    axis: Vec3::ZERO,
                    size: 4. + age * 14.,
                    age,
                    seed: (at % 67) as f32,
                    alpha: 0.5 - age,
                });
            }
        }
    }
    // Tracers: a short bright streak racing out from each shot for a few ticks.
    let lo = d.shots.partition_point(|s| s.0 < tick - 4);
    for &(at, id) in d.shots[lo..].iter().take_while(|s| s.0 <= tick) {
        let Some(p) = d
            .tracks
            .iter()
            .find(|tr| tr.id == id)
            .and_then(|tr| tr.at(at as f32))
        else {
            continue;
        };
        let item = d.items.get(p.item as usize).map_or("", String::as_str);
        if item.contains("knife")
            || item.contains("grenade")
            || item.contains("flash")
            || item.contains("molotov")
            || item == "c4"
            || item == "decoy"
        {
            continue;
        }
        let f = p.forward();
        let right = f.cross(Vec3::Z).normalize_or_zero();
        let muzzle = p.eyes() + f * 38. + right * 6. - Vec3::Z * 9.;
        let travelled = (t - at as f32 + 0.5) * 160.;
        for k in 0..5 {
            let along = travelled - k as f32 * 9.;
            if along < 20. {
                continue;
            }
            out.push(Sprite {
                axis: Vec3::ZERO,
                pos: muzzle + f * along,
                size: 2.2,
                kind: 1,
                age: 0.,
                seed: 0.55,
                alpha: 0.9 - k as f32 * 0.15,
            });
        }
    }
    // Muzzle flashes for two ticks after each shot.
    let lo = d.shots.partition_point(|s| s.0 < tick - 1);
    for &(at, id) in d.shots[lo..].iter().take_while(|s| s.0 <= tick) {
        let Some(p) = d
            .tracks
            .iter()
            .find(|tr| tr.id == id)
            .and_then(|tr| tr.at(t))
        else {
            continue;
        };
        let item = d.items.get(p.item as usize).map_or("", String::as_str);
        if item.contains("knife")
            || item.contains("grenade")
            || item.contains("flash")
            || item.contains("molotov")
            || item == "c4"
            || item == "decoy"
            || item.contains("silencer")
        {
            continue;
        }
        let f = p.forward();
        let right = f.cross(Vec3::Z).normalize_or_zero();
        let muzzle = p.eyes() + f * 38. + right * 6. - Vec3::Z * 9.;
        out.push(Sprite {
            axis: Vec3::ZERO,
            pos: muzzle,
            size: 11.,
            kind: 1,
            age: 0.,
            seed: 0.35,
            alpha: 1.3 - (t - at as f32) * 0.5,
        });
    }
    out
}
/// A smoke's volume: sits on the ground, grows in over the first ~0.6 s.
fn smoke_bounds(pos: Vec3, fade: f32) -> (Vec3, Vec3) {
    let radii = Vec3::new(158., 158., 118.) * (0.25 + 0.75 * fade);
    (pos + Vec3::Z * radii.z * 0.66, radii)
}
fn opening(age: f32) -> f32 {
    // Quick expansion, followed by turbulent refill.
    let x = ((age - 0.42) / 1.45).clamp(0., 1.);
    218. * (age / 0.12).clamp(0., 1.) * (1. - x * x * (3. - 2. * x))
}
pub fn smokes(d: &Demo, t: f32) -> Vec<SmokeVolume> {
    let tick = t as i32;
    d.effects
        .iter()
        .filter(|e| e.smoke && tick >= e.start && tick < e.end)
        .map(|e| {
            let age = (t - e.start as f32) / d.hz;
            let fade = (age * 1.7).min(1.).min((e.end as f32 - t) / d.hz).max(0.);
            let (center, radii) = smoke_bounds(Vec3::from(e.pos), fade);
            let mut holes = [[0.; 4]; 4];
            let mut count = 0;
            let mut insert = |p: Vec3, r: f32| {
                if count < 4 && r > 0. && p.distance_squared(center) < (r + radii.x).powi(2) {
                    holes[count] = p.extend(r).into();
                    count += 1;
                }
            };
            let end = d.detonations.partition_point(|b| b.0 <= tick);
            for &(at, p, kind) in d.detonations[..end]
                .iter()
                .rev()
                .take_while(|b| b.0 >= e.start && t - (b.0 as f32) < 2. * d.hz)
            {
                if kind == 2 {
                    insert(p.into(), opening((t - at as f32) / d.hz));
                }
            }
            // A passing HE cuts a much narrower, short-lived wake before detonation.
            let end = d.flights.partition_point(|b| b.0 <= tick);
            let mut prev = None;
            for &(at, p, kind, _) in d.flights[..end]
                .iter()
                .rev()
                .take_while(|b| b.0 >= e.start && t - (b.0 as f32) < 0.24 * d.hz)
            {
                let pos = Vec3::from(p);
                if kind == 2 && prev.is_none_or(|q: Vec3| q.distance(pos) > 25.) {
                    insert(pos, 40. * (1. - (t - at as f32) / (0.24 * d.hz)));
                    prev = Some(pos);
                }
            }
            SmokeVolume {
                center,
                radii,
                age,
                seed: (e.start % 97) as f32 * 1.37,
                holes,
                count,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn smoke_refills_and_decoy_stops() {
        assert_eq!(opening(-0.2), 0.);
        assert!(opening(0.25) > 180.);
        assert!(opening(1.) < opening(0.25));
        assert_eq!(opening(2.), 0.);
        let decoy = crate::demo::Decoy {
            start: 500,
            end: 580,
            owner: 1,
            pos: [0.; 3],
        };
        assert_eq!(decoy.pulses(64.).collect::<Vec<_>>(), [500, 507, 513, 579]);
    }
}
