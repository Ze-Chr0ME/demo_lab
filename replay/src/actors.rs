use crate::{
    demo::Demo,
    render::{SmokeVolume, Sprite},
};
use glam::Vec3;

/// All motion is a function of demo time, so seeking and pausing are deterministic.
fn burst(out: &mut Vec<Sprite>, pos: Vec3, age: f32, kind: u8) {
    let mut add = |kind, pos, size, seed, alpha| {
        if alpha > 0. {
            out.push(Sprite {
                axis: Vec3::ZERO,
                pos,
                size,
                kind,
                age,
                seed,
                alpha,
            });
        }
    };
    if kind == 1 {
        let decay = (1. - age / 0.32).max(0.);
        add(7, pos, 155. + age * 230., 1., decay * decay);
        add(1, pos, 62. + age * 65., 1., 1.5 * decay);
        add(
            2,
            pos + Vec3::Z * age * 22.,
            14. + age * 33.,
            3.,
            0.35 * (1. - age / 0.85) * ((age - 0.11) / 0.13).clamp(0., 1.),
        );
        return;
    }
    let scale = if kind == 5 { 0.26 } else { 1. };
    let center = pos + Vec3::Z * 14. * scale;
    let expansion = 1. - (-age * 7.).exp();
    add(
        1,
        center,
        scale * (78. + 140. * expansion),
        0.18,
        1.3 * (1. - age / 0.23),
    );
    for i in 0..12 {
        let f = i as f32;
        let (s, c) = (f * 2.39996).sin_cos();
        let lift = (0.5 + 0.5 * (f * 6.87).sin()) * 66.;
        let offset = Vec3::new(s * 70., c * 70., lift) * expansion;
        let puff = center + (offset + Vec3::Z * (age * 23. - 10.)) * scale;
        let opacity = (age * 5.).min(1.) * (1. - age / 2.5);
        add(2, puff, (34. + age * 29.) * scale, f, opacity * 0.52);
        add(
            8,
            center + offset * scale * 0.72,
            scale * (27. + expansion * 30.),
            f,
            1. - age / (0.22 + f * 0.014),
        );
    }
    if age < 0.56 {
        for i in 0..24 {
            let f = i as f32;
            let (s, c) = (2.4 * f).sin_cos();
            let velocity =
                Vec3::new(c, s, 0.28 + (f * 1.8).sin() * 0.9) * (190. + (f * 4.15).cos() * 115.);
            let offset = velocity * age - Vec3::Z * 340. * age * age;
            out.push(Sprite {
                kind: 3,
                pos: center + offset * scale,
                axis: velocity - Vec3::Z * 680. * age,
                size: scale * (7. - age * 10.),
                seed: f,
                age,
                alpha: 1. - age / 0.56,
            });
        }
    }
}

pub fn sprites(d: &Demo, t: f32) -> Vec<Sprite> {
    let tick = t as i32;
    let mut out = vec![];
    for e in d
        .effects
        .iter()
        .filter(|e| !e.smoke && tick >= e.start && tick < e.end)
    {
        let age = (t - e.start as f32) / d.hz;
        let fade = (age * 2.5)
            .min(1.)
            .min((e.end as f32 - t) / d.hz * 1.5)
            .max(0.);
        let pos = Vec3::from(e.pos);
        // Flames spread over a disc that grows as the molotov spreads.
        for i in 0..64 {
            let f = i as f32;
            let (s, c) = (f * 2.39996).sin_cos();
            let r = f.sqrt() / 64f32.sqrt() * 120. * (0.35 + 0.65 * fade);
            let flicker = 0.7 + 0.3 * (age * 8. + f * 1.7).sin() * (age * 13.1 + f).cos();
            let h = (16. + 16. * ((f * 0.73).sin() * 0.5 + 0.5)) * flicker * fade;
            out.push(Sprite {
                axis: Vec3::ZERO,
                pos: pos + Vec3::new(s * r, c * r, h * 0.95),
                size: h,
                kind: 0,
                age: age + f * 0.21,
                seed: f * 0.37,
                alpha: 0.7,
            });
        }
        out.push(Sprite {
            axis: Vec3::ZERO,
            pos: pos + Vec3::Z * 20.,
            size: 150. * fade,
            kind: 1,
            age,
            seed: 0.,
            alpha: 0.18,
        });
    }
    let first = d
        .detonations
        .partition_point(|b| (b.0 as f32) < t - d.hz * 2.5);
    for &(at, pos, kind) in d.detonations[first..].iter().take_while(|b| b.0 <= tick) {
        burst(&mut out, pos.into(), (t - at as f32) / d.hz, kind);
    }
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
