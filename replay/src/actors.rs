use crate::{
    demo::Demo,
    world::Vertex,
};
use glam::Vec3;

// Round effects are one small streamed triangle list.
// All motion is a function of demo time, so seeking and pausing are deterministic.
#[derive(Default)]
struct Shapes(Vec<Vertex>);
/// Grenade detonations (tick, position, kind) from the last sample of each flight: 1 flash, 2 HE.
pub fn bursts(d: &Demo) -> Vec<(i32, Vec3, u8)> {
    let mut ends: std::collections::HashMap<i32, (i32, [f32; 3], u8)> = Default::default();
    for &(tick, pos, kind, id) in &d.flights {
        let e = ends.entry(id).or_insert((tick, pos, kind));
        if tick >= e.0 && tick - e.0 < 64 * 20 {
            *e = (tick, pos, kind);
        }
    }
    let mut v: Vec<_> = ends.into_values().filter(|e| e.2 == 1 || e.2 == 2).map(|(t, p, k)| (t, Vec3::from(p), k)).collect();
    v.sort_by_key(|e| e.0);
    v
}
/// Fire, explosion, flash and muzzle-flash sprites for time `t`.
pub fn sprites(d: &Demo, t: f32, bursts: &[(i32, Vec3, u8)]) -> Vec<crate::render::Sprite> {
    use crate::render::Sprite;
    let tick = t as i32;
    let mut out = vec![];
    for e in d.effects.iter().filter(|e| !e.smoke && tick >= e.start && tick < e.end) {
        let age = (t - e.start as f32) / d.hz;
        let fade = (age * 2.5).min(1.).min((e.end as f32 - t) / d.hz * 1.5).max(0.);
        let pos = Vec3::from(e.pos);
        // Flames spread over a disc that grows as the molotov spreads.
        for i in 0..64 {
            let f = i as f32;
            let (s, c) = (f * 2.39996).sin_cos();
            let r = f.sqrt() / 64f32.sqrt() * 120. * (0.35 + 0.65 * fade);
            let flicker = 0.7 + 0.3 * (age * 8. + f * 1.7).sin() * (age * 13.1 + f).cos();
            let h = (16. + 16. * ((f * 0.73).sin() * 0.5 + 0.5)) * flicker * fade;
            out.push(Sprite { axis: Vec3::ZERO, pos: pos + Vec3::new(s * r, c * r, h * 0.95), size: h, kind: 0, age: age + f * 0.21, seed: f * 0.37, alpha: 0.7 });
        }
        out.push(Sprite { axis: Vec3::ZERO, pos: pos + Vec3::Z * 20., size: 150. * fade, kind: 1, age, seed: 0., alpha: 0.18 });
    }
    let first = bursts.partition_point(|b| (b.0 as f32) < t - d.hz * 2.5);
    for &(at, pos, kind) in bursts[first..].iter().take_while(|b| b.0 <= tick) {
        let age = (t - at as f32) / d.hz;
        if kind == 1 {
            let a = (1. - age / 0.3).max(0.);
            out.push(Sprite { axis: Vec3::ZERO, pos, size: 160., kind: 1, age, seed: 1., alpha: a * 1.5 });
        } else {
            let a = (1. - age / 0.35).max(0.);
            out.push(Sprite { axis: Vec3::ZERO, pos: pos + Vec3::Z * 20., size: 110. + 120. * age, kind: 1, age, seed: 0.2, alpha: a * 1.4 });
            for i in 0..10 {
                let f = i as f32;
                let (s, c) = (f * 2.39996).sin_cos();
                let spread = 30. + 70. * (age * 1.5).min(1.);
                let p = pos + Vec3::new(s * spread * 0.6, c * spread * 0.6, 25. + age * 30. + (f * 1.3).sin() * 15.);
                let a = (age * 6.).min(1.) * (1. - age / 2.5).max(0.) * 0.75;
                out.push(Sprite { axis: Vec3::ZERO, pos: p, size: 55. + 50. * age, kind: 2, age, seed: f, alpha: a });
            }
        }
    }
    // Tracers: a short bright streak racing out from each shot for a few ticks.
    let lo = d.shots.partition_point(|s| s.0 < tick - 4);
    for &(at, id) in d.shots[lo..].iter().take_while(|s| s.0 <= tick) {
        let Some(p) = d.tracks.iter().find(|tr| tr.id == id).and_then(|tr| tr.at(at as f32)) else { continue };
        let item = d.items.get(p.item as usize).map_or("", String::as_str);
        if item.contains("knife") || item.contains("grenade") || item.contains("flash") || item.contains("molotov") || item == "c4" || item == "decoy" {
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
            out.push(Sprite { axis: Vec3::ZERO, pos: muzzle + f * along, size: 2.2, kind: 1, age: 0., seed: 0.55, alpha: 0.9 - k as f32 * 0.15 });
        }
    }
    // Muzzle flashes for two ticks after each shot.
    let lo = d.shots.partition_point(|s| s.0 < tick - 1);
    for &(at, id) in d.shots[lo..].iter().take_while(|s| s.0 <= tick) {
        let Some(p) = d.tracks.iter().find(|tr| tr.id == id).and_then(|tr| tr.at(t)) else { continue };
        let item = d.items.get(p.item as usize).map_or("", String::as_str);
        if item.contains("knife") || item.contains("grenade") || item.contains("flash") || item.contains("molotov") || item == "c4" || item.contains("silencer") {
            continue;
        }
        let f = p.forward();
        let right = f.cross(Vec3::Z).normalize_or_zero();
        let muzzle = p.eyes() + f * 38. + right * 6. - Vec3::Z * 9.;
        out.push(Sprite { axis: Vec3::ZERO, pos: muzzle, size: 11., kind: 1, age: 0., seed: 0.35, alpha: 1.3 - (t - at as f32) * 0.5 });
    }
    out
}
/// A smoke's volume: sits on the ground, grows in over the first ~0.6 s.
fn smoke_bounds(pos: Vec3, fade: f32) -> (Vec3, Vec3) {
    let radii = Vec3::new(158., 158., 118.) * (0.25 + 0.75 * fade);
    (pos + Vec3::Z * radii.z * 0.66, radii)
}
pub fn smokes(d: &Demo, t: f32) -> Vec<crate::render::SmokeVolume> {
    let tick = t as i32;
    d.effects
        .iter()
        .filter(|e| e.smoke && tick >= e.start && tick < e.end)
        .map(|e| {
            let age = (t - e.start as f32) / d.hz;
            let fade = (age * 1.7).min(1.).min((e.end as f32 - t) / d.hz).max(0.);
            let (center, radii) = smoke_bounds(Vec3::from(e.pos), fade);
            crate::render::SmokeVolume { center, radii, age, seed: (e.start % 97) as f32 * 1.37 }
        })
        .collect()
}
// Transient effects are the only geometry streamed each frame.
pub fn geometry(d:&Demo,t:f32,camera:Vec3)->(Vec<Vertex>,bool){
    let tick=t as i32;
    let scene=Shapes::default();
let mut inside = false;
    for e in &d.effects {
        if tick < e.start || tick >= e.end {
            continue;
        }
        let age = (t - e.start as f32) / d.hz;
        let fade = (age * 1.7).min(1.).min((e.end as f32 - t) / d.hz);
        let pos = Vec3::from(e.pos);
        if e.smoke {
            // Drawn as a raymarched volume (render::SmokeVolume); only the inside test lives here.
            let (center, radii) = smoke_bounds(pos, fade);
            inside |= ((camera - center) / radii).length() < 0.62;
        }
    }
    // Grenade projectiles are drawn with their game models by models::Library.
    if let Some((_, event, pos)) = d
        .bomb
        .iter()
        .rev()
        .find(|e| e.0 <= tick && e.0 >= d.rounds[d.round_at(t)].start)
        && matches!(event.as_str(), "drop" | "finish_plant")
    {
        // The C4 model itself is drawn by models::Library; keep only a faint marker for spotting.
        let _ = pos;
    }
    (scene.0, inside)
}
