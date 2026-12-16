//! HE, fire (Molotov / incendiary), flashbang and decoy-final effects plus the dynamic lights they cast.
//! Timings, colors and light radii follow CS2's particle systems (particles/explosions_fx/explosion_hegrenade*,
//! particles/inferno_fx/*). Everything is a pure function of demo time, so seeking is deterministic.
//!
//! Sprite kinds used here (see render::SPRITE_FRAG):
//! 0 Molotov flame sheet, 9 incendiary flame sheet (HDR), 1 glow, 2 puff,
//! 7 flashbang flare, 8 HE smoke sheet, 10 HE fireball sheet, 11 incendiary spray,
//! 12 Molotov spray, 13 orange flare, 14 scorch decal, 15 spark streak, 16 teal glow.
use crate::{demo::Demo, render::Sprite};
use glam::Vec3;

/// Point light. Color is linear RGB already scaled by intensity.
pub struct Light {
    pub pos: Vec3,
    pub radius: f32,
    pub color: Vec3,
}

fn hash(x: f32) -> f32 {
    ((x * 12.9898).sin() * 43758.547).fract().abs()
}

struct Out<'a> {
    sprites: &'a mut Vec<Sprite>,
}
impl Out<'_> {
    fn add(&mut self, kind: u8, pos: Vec3, size: f32, age: f32, seed: f32, alpha: f32) {
        self.axis(kind, pos, Vec3::ZERO, size, age, seed, alpha);
    }
    #[allow(clippy::too_many_arguments)]
    fn axis(&mut self, kind: u8, pos: Vec3, axis: Vec3, size: f32, age: f32, seed: f32, alpha: f32) {
        if alpha > 0.003 && size > 0. {
            self.sprites.push(Sprite { axis, pos, size, kind, age, seed, alpha: alpha.min(4.) });
        }
    }
}

/// HE explosion. `scale` shrinks it for the decoy's final pop.
fn he(o: &mut Out, lights: &mut Vec<Light>, pos: Vec3, a: f32, scale: f32) {
    let c = pos + Vec3::Z * 18. * scale;
    // explosion_hegrenade_light: 0.225 s, color (255,108,34). The flash is white-hot at first.
    if a < 0.7 {
        let k = (1. - a / 0.7).powi(3);
        let white = (1. - a / 0.12).max(0.);
        lights.push(Light {
            pos: c + Vec3::Z * 30. * scale,
            radius: 430. * scale,
            color: (Vec3::new(1., 0.42, 0.13) * 2.6 + Vec3::new(1., 0.85, 0.6) * 2.4 * white) * k,
        });
    }
    // Overbright flash and bloom halo around it.
    if a < 0.4 {
        let k = (1. - a / 0.4).powi(2);
        o.add(13, c, scale * (230. + 380. * a), 0., 0., 1.3 * k);
        o.add(1, c, scale * (150. + 260. * a), 0., 0.8, 1.1 * k);
        o.add(1, c, scale * (420. + 200. * a), 0., 0.25, 0.3 * k);
    }
    // Fireball: CS2's embers child (fireball flame sheet, 1-2 s life, mostly gone in ~0.5 s).
    for i in 0..14 {
        let f = i as f32;
        let life = 0.32 + 0.22 * hash(f + 3.1);
        let t = a / life;
        if t >= 1. {
            continue;
        }
        let (s, cs) = (f * 2.39996).sin_cos();
        let dir = Vec3::new(s, cs, 0.25 + 0.9 * hash(f + 7.7)).normalize();
        let reach = 1. - (-a * 9.).exp();
        let p = c + dir * scale * (38. + 46. * hash(f)) * reach + Vec3::Z * a * 40. * scale;
        let size = scale * (52. + 40. * hash(f + 1.3)) * (0.75 + 0.6 * reach);
        o.add(10, p, size, t, f, 0.6 * (1. - t * t));
    }
    // Smoke core: 90-180 radius, 1-2 s, rises at ~90 u/s, starts at 1/3 size.
    // Lit dark red-brown first, then dark brown-black.
    for i in 0..11 {
        let f = i as f32;
        let life = 1.15 + 0.6 * hash(f + 11.);
        let t = a / life;
        if t >= 1. {
            continue;
        }
        let (s, cs) = (f * 2.39996 + 0.7).sin_cos();
        let spread = 1. - (-a * 5.5).exp();
        let off = Vec3::new(s * 50., cs * 50., 10. + 80. * hash(f + 5.)) * (0.4 + 0.6 * hash(f + 2.));
        let p = c + off * spread * scale + Vec3::Z * scale * (a * 34. - 8.);
        let radius = scale * (58. + 38. * hash(f + 9.)) * (0.42 + 0.58 * spread) * (1. + 0.25 * t);
        let alpha = ((a - 0.1) / 0.3).clamp(0., 1.).powi(2) * (1. - t).powf(1.4) * 1.15;
        o.add(8, p, radius, t, f, alpha);
    }
    // Spark trails: gravity -500, ~0.5 s.
    if a < 0.6 {
        for i in 0..12 {
            let f = i as f32;
            let life = 0.35 + 0.25 * hash(f + 13.);
            if a >= life {
                continue;
            }
            let (s, cs) = (f * 2.4 + 0.3).sin_cos();
            let v = Vec3::new(cs, s, 0.35 + 0.9 * hash(f + 17.)) * (420. + 330. * hash(f + 19.));
            let p = c + (v * a - Vec3::Z * 250. * a * a) * scale;
            let vel = v - Vec3::Z * 500. * a;
            o.axis(15, p, vel, scale * (14. + 10. * hash(f)), a, f, 0.9 * (1. - a / life));
        }
    }
    // Scorch decal.
    o.axis(14, pos + Vec3::Z * 1.5, Vec3::Z, 46. * scale, a, 3., 0.18 * (a / 0.15).min(1.) * (1. - (a - 25.) / 5.).clamp(0., 1.));
}

/// Flashbang: an instant white flare and a hard, short-lived white light.
fn flash(o: &mut Out, lights: &mut Vec<Light>, pos: Vec3, a: f32) {
    if a < 0.35 {
        let k = (1. - a / 0.35).powi(2);
        o.add(7, pos, 190. + 260. * a, 0., 0., 2.4 * k);
        o.add(1, pos, 70. + 70. * a, 0., 1., 2. * k);
        lights.push(Light { pos: pos + Vec3::Z * 10., radius: 600., color: Vec3::new(0.9, 0.95, 1.) * 4. * k });
    }
    o.add(2, pos + Vec3::Z * a * 22., 14. + a * 33., 0., 3., 0.35 * (1. - a / 0.85) * ((a - 0.08) / 0.13).clamp(0., 1.));
}

/// Burning ground fire. Incendiaries burn white-hot with a teal start burst, Molotovs orange.
fn fire(o: &mut Out, lights: &mut Vec<Light>, pos: Vec3, age: f32, left: f32, inc: bool) {
    let grow = 1. - (-age * 0.9).exp();
    let fade = (left * 1.2).clamp(0., 1.);
    let radius = 24. + 96. * grow;
    // Impact burst: inferno_fx/incendiary_explosion (teal) or molotov_explosion (orange).
    if age < 0.9 {
        let k = (1. - age / 0.9).powi(2);
        let tint = if inc { 16 } else { 13 };
        o.add(tint, pos + Vec3::Z * 22., 80. + 90. * age, age, 0., 1.4 * k);
        o.add(1, pos + Vec3::Z * 20., 40. + 40. * age, age, 1., 1. * k);
        for i in 0..10 {
            let f = i as f32;
            let (s, c) = (f * 2.39996).sin_cos();
            let v = Vec3::new(s, c, 0.6 + hash(f + 2.)) * (90. + 80. * hash(f));
            let p = pos + v * age - Vec3::Z * 120. * age * age + Vec3::Z * 12.;
            o.add(if inc { 11 } else { 12 }, p, 20. + 40. * age, (age / 0.9).min(0.99), f, 1.2 * k);
        }
        if inc {
            for i in 0..18 {
                let f = i as f32;
                let (s, c) = (f * 2.1 + 0.5).sin_cos();
                let v = Vec3::new(s, c, 0.5 + 1.4 * hash(f + 4.)) * (180. + 160. * hash(f + 8.));
                let p = pos + v * age - Vec3::Z * 300. * age * age + Vec3::Z * 10.;
                o.axis(15, p, v - Vec3::Z * 600. * age, 9., age, f, 1.2 * k);
            }
        }
    }
    let alive = fade * (age / 0.25).min(1.);
    // Flames: phyllotaxis disc that spreads with the inferno, each an animated sheet sprite.
    let kind = if inc { 9 } else { 0 };
    for i in 0..52 {
        let f = i as f32;
        let (s, c) = (f * 2.39996).sin_cos();
        let r = (f / 52.).sqrt() * radius;
        let edge = 1. - 0.45 * (f / 52.);
        let h = (22. + 26. * hash(f + 0.3)) * edge * (0.5 + 0.5 * alive);
        let phase = (age * (1.1 + 0.4 * hash(f + 9.)) + hash(f)).fract();
        o.add(kind, pos + Vec3::new(s * r, c * r, h * 0.9), h, phase, f, alive * 0.5);
    }
    // Bloom over the fire: the burning core is overbright in CS2.
    let flicker = 0.85 + 0.15 * (age * 11.).sin() * (age * 7.3 + 1.).cos();
    let warm = if inc { 0.9 } else { 0.35 };
    o.add(1, pos + Vec3::Z * 30., radius * 2.6, age, warm, 0.1 * alive * flicker);
    o.add(1, pos + Vec3::Z * 22., radius * 1.4, age, warm, 0.16 * alive * flicker);
    // Sparkles and embers rising through the flames (incendiary_groundfire_fillsparks).
    for i in 0..40 {
        let f = i as f32;
        let life = 0.6 + 0.9 * hash(f + 1.);
        let t = ((age + hash(f + 3.) * life) / life).fract();
        let (s, c) = (f * 2.39996 + age * 0.2).sin_cos();
        let r = radius * 1.15 * hash(f + 5.).sqrt();
        let p = pos + Vec3::new(s * r, c * r, 4. + t * (40. + 70. * hash(f + 6.)));
        if inc {
            o.add(if i % 3 == 0 { 16 } else { 1 }, p, 2.6, t, if i % 3 == 0 { f } else { 0.9 }, alive * (1. - t) * 1.6);
        } else {
            o.add(1, p, 2.6, t, 0.2, alive * (1. - t) * 1.4);
        }
    }
    let color = if inc { Vec3::new(242., 211., 147.) } else { Vec3::new(255., 150., 70.) } / 255.;
    lights.push(Light { pos: pos + Vec3::Z * 45., radius: 220. + 160. * grow, color: color * 0.85 * alive * flicker });
}

/// Appends the grenade effects visible at demo time `t`.
pub fn append(sprites: &mut Vec<Sprite>, lights: &mut Vec<Light>, d: &Demo, t: f32) {
    let tick = t as i32;
    let mut o = Out { sprites };
    for e in d.effects.iter().filter(|e| !e.smoke && tick >= e.start) {
        let age = (t - e.start as f32) / d.hz;
        let left = (e.end as f32 - t) / d.hz;
        let pos = Vec3::from(e.pos);
        // The scorch mark outlives the fire.
        let scorch = 0.9 * (age / 1.5).min(1.) * (1. + left / 20.).clamp(0., 1.);
        o.axis(14, pos + Vec3::Z * 1.2, Vec3::Z, 95., age, 7., scorch);
        if tick < e.end {
            fire(&mut o, lights, pos, age, left, e.incendiary);
        }
    }
    let first = d.detonations.partition_point(|b| (b.0 as f32) < t - d.hz * 30.);
    for &(at, pos, kind) in d.detonations[first..].iter().take_while(|b| b.0 <= tick) {
        let a = (t - at as f32) / d.hz;
        match kind {
            1 => flash(&mut o, lights, pos.into(), a),
            2 => he(&mut o, lights, pos.into(), a, 1.),
            5 => he(&mut o, lights, pos.into(), a, 0.26),
            _ => {}
        }
    }
    // Keep the brightest lights if there are more than the shader takes.
    lights.sort_by(|a, b| b.color.length_squared().total_cmp(&a.color.length_squared()));
    lights.truncate(8);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn he_light_fades_and_scorch_stays() {
        let mut s = vec![];
        let mut l = vec![];
        he(&mut Out { sprites: &mut s }, &mut l, Vec3::ZERO, 0.05, 1.);
        assert_eq!(l.len(), 1);
        assert!(s.iter().any(|s| s.kind == 10));
        let (mut s, mut l) = (vec![], vec![]);
        he(&mut Out { sprites: &mut s }, &mut l, Vec3::ZERO, 5., 1.);
        assert!(l.is_empty());
        assert!(s.iter().all(|s| s.kind == 14));
    }
}
