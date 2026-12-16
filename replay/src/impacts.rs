//! Deterministic impact placement at demo open, with no simulation state to
//! carry across seeks. Some GOTV recordings omit bullet_impact entirely.
use crate::{
    demo::Demo,
    render::Sprite,
    surfaces::{Hit, Surfaces},
};
use glam::Vec3;
use rayon::prelude::*;

pub struct Impact {
    tick: i32,
    hit: Hit,
    blood: bool,
}

fn nearby(map: &Surfaces, p: Vec3) -> Option<Hit> {
    [Vec3::X, Vec3::Y, Vec3::Z]
        .into_iter()
        .filter_map(|dir| map.cast(p - dir * 2., dir, 4.))
        .min_by(|a, b| {
            a.pos
                .distance_squared(p)
                .total_cmp(&b.pos.distance_squared(p))
        })
}

pub fn collect(d: &Demo, map: &Surfaces) -> Vec<Impact> {
    let mut hits: Vec<_> = if d.impacts.is_empty() {
        d.shots
            .par_iter()
            .filter_map(|&(tick, id)| {
                let p = d.tracks.iter().find(|tr| tr.id == id)?.at(tick as f32)?;
                let item = &d.items[p.item as usize];
                if item.is_empty()
                    || item.starts_with("knife")
                    || item == "bayonet"
                    || item == "c4"
                    || crate::demo::GRENADES.contains(&item.as_str())
                {
                    return None;
                }
                Some(Impact {
                    tick,
                    hit: map.cast(p.eyes(), p.forward(), 6000.)?,
                    blood: false,
                })
            })
            .collect()
    } else {
        d.impacts
            .iter()
            .filter_map(|&(tick, xyz)| {
                Some(Impact {
                    tick,
                    hit: nearby(map, xyz.into())?,
                    blood: false,
                })
            })
            .collect()
    };
    let walls = hits.len();
    for &(tick, victim, attacker, damage, head) in &d.hurts {
        if damage == 0 {
            continue;
        }
        let pose = |id| d.tracks.iter().find(|tr| tr.id == id)?.at(tick as f32 - 1.);
        let Some(p) = pose(victim) else { continue };
        let pos = p.pos() + Vec3::Z * p.eye * if head { 1. } else { 0.66 };
        let dir = pose(attacker).map_or(Vec3::Z, |a| (pos - a.eyes()).normalize_or_zero());
        hits.push(Impact {
            tick,
            hit: Hit {
                pos,
                normal: dir,
                material: "Flesh",
            },
            blood: true,
        });
        if let Some(hit) = map.cast(pos, dir, 88.) {
            hits.push(Impact {
                tick,
                hit,
                blood: true,
            });
        }
    }
    hits.sort_by_key(|h| h.tick);
    eprintln!("{walls} map impacts, {} hit effects", hits.len() - walls);
    hits
}

pub fn append(out: &mut Vec<Sprite>, impacts: &[Impact], d: &Demo, t: f32, eye: Vec3) {
    let start = d.rounds[d.round_at(t)].start;
    let first = impacts.partition_point(|h| h.tick < start);
    for impact in impacts[first..].iter().take_while(|h| h.tick as f32 <= t) {
        let age = (t - impact.tick as f32) / d.hz;
        let Hit {
            pos,
            normal,
            material,
        } = impact.hit;
        let seed = (impact.tick % 101) as f32;
        if material == "Flesh" {
            if age > 0.32 || eye.distance_squared(pos) < 25. * 25. {
                continue;
            }
            for i in 0..8 {
                let f = i as f32;
                let (s, c) = (seed + f * 2.4).sin_cos();
                let velocity =
                    normal * (70. + f * 12.) + Vec3::new(s * 45., c * 45., (f * 3.7).sin() * 60.);
                out.push(Sprite {
                    pos: pos + velocity * age - Vec3::Z * 150. * age * age,
                    size: if i == 0 {
                        10. + age * 25.
                    } else {
                        2. + 0.5 * f
                    },
                    axis: Vec3::ZERO,
                    kind: 5,
                    age,
                    seed: seed + f,
                    alpha: 0.92 * (1. - age / 0.32),
                });
            }
            continue;
        }
        let offset = pos + normal * 0.16;
        out.push(Sprite {
            pos: offset,
            axis: normal,
            kind: if impact.blood { 6 } else { 4 },
            size: if impact.blood { 12. } else { 2.25 },
            age,
            seed,
            alpha: 0.9,
        });
        if impact.blood || age > 0.2 {
            continue;
        }
        let metal = material.contains("Metal");
        let u = normal.any_orthonormal_vector();
        let v = normal.cross(u);
        for i in 0..if metal { 10 } else { 4 } {
            let f = i as f32;
            let (s, c) = (seed + f * 2.4).sin_cos();
            let velocity = (normal * 0.8 + u * c + v * s)
                * (58. + (f * 7.3).sin() * 32.)
                * if metal { 2. } else { 1. };
            out.push(Sprite {
                pos: offset + velocity * age - Vec3::Z * 260. * age * age,
                axis: velocity - Vec3::Z * 520. * age,
                size: if metal { 4. } else { 2.5 },
                kind: 3,
                age,
                seed: f,
                alpha: (1. - age / 0.2) * if metal { 1.4 } else { 0.75 },
            });
        }
        out.push(Sprite {
            pos: offset + normal * age * 25.,
            size: 4. + age * 36.,
            kind: 2,
            age,
            seed,
            alpha: 0.52 * (1. - age / 0.2),
            axis: Vec3::ZERO,
        });
    }
}
