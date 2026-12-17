use crate::{
    demo::Demo,
    render::Sprite,
};
use glam::Vec3;

/// Tracers and muzzle flashes. Grenade effects live in grenades.rs.
pub fn sprites(d: &Demo, t: f32) -> Vec<Sprite> {
    let tick = t as i32;
    let mut out = vec![];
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
#[cfg(test)]
mod tests {
    #[test]
    fn smoke_refills_and_decoy_stops() {
        use crate::smoke::opening;
        assert_eq!(opening(-0.2), 0.);
        // The Xbox and mid-door clips retain a bank around the opening.
        assert!((140.0..155.0).contains(&opening(0.25)));
        assert!(opening(2.) < opening(0.25));
        assert_eq!(opening(3.), 0.);
        let decoy = crate::demo::Decoy {
            start: 500,
            end: 580,
            owner: 1,
            pos: [0.; 3],
        };
        assert_eq!(decoy.pulses(64.).collect::<Vec<_>>(), [500, 507, 513, 579]);
    }
}
