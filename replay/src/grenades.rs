//! HE, fire (Molotov / incendiary), flashbang and decoy effects plus the dynamic lights they cast.
//! Timings, colors and light radii follow CS2's particle systems (particles/explosions_fx/explosion_hegrenade*,
//! particles/inferno_fx/*). Everything is a pure function of demo time, so seeking is deterministic.
//!
//! Sprite kinds used here (see render::SPRITE_FRAG):
//! 0 Molotov flame sheet, 9 incendiary flame sheet (HDR), 1 glow, 2 puff,
//! 7 flashbang flare, 8 HE smoke sheet, 10 HE fireball sheet, 11 incendiary spray,
//! 12 Molotov spray, 13 orange flare, 14 scorch decal, 15 spark streak, 16 teal glow,
//! 17 HE flash.
use crate::{demo::{Demo, Effect}, render::Sprite};
use glam::Vec3;

mod signals;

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

// In the 64 Hz B-site clips the first burst appears five ticks after the event.
// Apply only to the particles and their light. Audio and HUD use demo time.
const BURST_DELAY: f32 = 5. / 64.;

/// HE explosion.
fn he(o: &mut Out, lights: &mut Vec<Light>, pos: Vec3, a: f32, scale: f32) {
    let c = pos + Vec3::Z * 12. * scale;
    // explosion_hegrenade_light is short-lived. The surrounding glow comes
    // from the flare, not from keeping the nearby walls lit as the smoke rises.
    if a < 0.225 {
        let k = 1. - a / 0.225;
        lights.push(Light {
            pos: c + Vec3::Z * 30. * scale,
            radius: 340. * scale,
            color: Vec3::new(1., 0.42, 0.13) * 1.35 * k,
        });
        o.add(17, c + Vec3::Z * 12., scale * (235. + 250. * a), a, 0., (k * 2.8).min(1.));
    }
    // The smoke lobes are already visible against the first flash. Keep the
    // low ones near the ground while the upper ones climb and cool first.
    let spread = 1. - (-a * 6.).exp();
    for i in 0..14 {
        let f = i as f32;
        let life = 1.3 + 0.55 * hash(f + 11.);
        if a >= life {
            continue;
        }
        let (sn, cs) = (f * 2.39996 + 0.7).sin_cos();
        let height = hash(f + 5.);
        let reach = 18. + 35. * hash(f + 2.);
        let off = Vec3::new(sn * reach, cs * reach, height * 67. - 3.);
        let p = c + scale * (off * (0.35 + 0.65 * spread) + Vec3::Z * a * height * 43.);
        let radius = scale * (53. + 35. * hash(f + 9.)) * (0.37 + 0.63 * spread);
        let fade = ((life - a) / (life - 0.48)).clamp(0., 1.);
        o.add(8, p, radius, a / life, f, (0.24 + 0.38 * spread * spread) * fade);
        if a < 0.66 {
            let t = a / 0.66;
            // Pair flame and smoke at the same depth so each lobe glows
            // from within, including those on the near side of the blast.
            o.add(10, p, radius * 1.35, t, f, (1.25 - height * 0.66) * (1. - t * t));
        }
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
            // A bright leading streak breaks up into tiny trailing flecks.
            for j in 0..6 {
                let seed = f + j as f32 * 4.7;
                let dt = a - j as f32 * 0.014;
                if dt <= 0. {
                    break;
                }
                let p = c + (v * dt - Vec3::Z * 250. * dt * dt) * scale;
                let len = if j == 0 { 14. } else { 1.5 + 4. * hash(seed) };
                let k = (1. - a / life) * (1. - j as f32 * 0.14);
                o.axis(15, p, v - Vec3::Z * 500. * dt, scale * len, a, seed, 1.35 * k);
            }
        }
    }
    // Scorch decal.
    o.axis(14, pos + Vec3::Z * 1.5, Vec3::Z, 46. * scale, a, 3., 0.18 * (a / 0.15).min(1.) * (1. - (a - 25.) / 5.).clamp(0., 1.));
}

const FLAME_ALPHA: f32 = 0.42;

/// Where the inferno burns at `age`: the recorded flame spots (CInferno m_firePositions) with their own ages,
/// or a synthetic spreading disc when the demo cache has none.
fn flame_spots(e: &Effect, t: f32, hz: f32, out: &mut Vec<(Vec3, f32)>) {
    out.clear();
    if e.flames.is_empty() {
        let age = (t - e.start as f32) / hz;
        for i in 0..12 {
            let f = i as f32;
            let born = 0.025 * f;
            if age < born {
                break;
            }
            let (s, c) = (f * 2.39996).sin_cos();
            let r = (f / 12.).sqrt() * 75.;
            out.push((Vec3::from(e.pos) + Vec3::new(s * r, c * r, 0.), age - born));
        }
        return;
    }
    for &(at, p) in e.flames.iter().take_while(|f| f.0 as f32 <= t) {
        out.push((Vec3::from(p), (t - at as f32) / hz));
    }
}

/// Burning ground fire. Incendiaries burn white-hot with a teal start burst, Molotovs orange.
/// CS2 fills the area between the inferno's flame spots with many small tongues (fire_core / fire_filler
/// snapshots); here each spot gets a cluster and close neighbours get filler flames between them.
fn fire(o: &mut Out, lights: &mut Vec<Light>, e: &Effect, t: f32, hz: f32, spots: &mut Vec<(Vec3, f32)>) {
    let pos = Vec3::from(e.pos);
    let inc = e.incendiary;
    let age = (t - e.start as f32) / hz;
    let left = (e.end as f32 - t) / hz;
    let fade = (left * 1.2).clamp(0., 1.);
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
    flame_spots(e, t, hz, spots);
    if spots.is_empty() {
        return;
    }
    let kind = if inc { 9 } else { 0 };
    let flicker = 0.85 + 0.15 * (age * 11.).sin() * (age * 7.3 + 1.).cos();
    let warm = if inc { 0.4 } else { 0.25 };
    // One animated sheet tongue: `g` is the spot's growth, `f` a stable seed.
    let tongue = |o: &mut Out, p: Vec3, g: f32, f: f32| {
        let h = (13. + 15. * hash(f + 0.3)) * (0.35 + 0.65 * g);
        let phase = (age * (1.1 + 0.4 * hash(f + 9.)) + hash(f)).fract();
        o.add(kind, p + Vec3::Z * h * 0.7, h, phase, f, fade * g * FLAME_ALPHA);
    };
    let (mut lo, mut hi, mut sum) = (Vec3::splat(f32::MAX), Vec3::splat(f32::MIN), Vec3::ZERO);
    for (i, &(p, fa)) in spots.iter().enumerate() {
        let g = 1. - (-fa * 4.).exp();
        let base = i as f32 * 7.;
        for j in 0..7 {
            let f = base + j as f32;
            let (s, c) = (f * 2.39996 + hash(base)).sin_cos();
            let r = 42. * hash(f + 4.).sqrt() * (0.4 + 0.6 * g);
            tongue(o, p + Vec3::new(s * r, c * r, 0.), g, f);
        }
        // Soft bloom over each burning spot: CS2's fire core is overbright.
        o.add(1, p + Vec3::Z * 20., 110. * (0.5 + 0.5 * g), age, warm, 0.075 * g * fade * flicker);
        // Filler between this spot and close neighbours.
        for (k, &(q, qa)) in spots[i + 1..].iter().enumerate() {
            let d = p.distance(q);
            if d < 75. {
                let g2 = g.min(1. - (-qa * 4.).exp());
                let f = base * 13. + k as f32 * 3.1;
                tongue(o, p.lerp(q, 0.3 + 0.4 * hash(f)), g2, f + 100.);
            }
        }
        lo = lo.min(p);
        hi = hi.max(p);
        sum += p;
    }
    let center = sum / spots.len() as f32;
    let extent = (hi - lo).truncate().length() * 0.5;
    // Sparkles and embers rising through the flames (incendiary_groundfire_fillsparks).
    for i in 0..40 {
        let f = i as f32;
        let (p, fa) = spots[i % spots.len()];
        let life = 0.6 + 0.9 * hash(f + 1.);
        let tt = ((age + hash(f + 3.) * life) / life).fract();
        let (s, c) = (f * 2.39996 + age * 0.2).sin_cos();
        let r = 30. * hash(f + 5.).sqrt();
        let p = p + Vec3::new(s * r, c * r, 4. + tt * (40. + 70. * hash(f + 6.)));
        let alive = fade * (fa / 0.25).min(1.);
        if inc {
            o.add(if i % 3 == 0 { 16 } else { 1 }, p, 2.6, tt, if i % 3 == 0 { f } else { 0.9 }, alive * (1. - tt) * 1.6);
        } else {
            o.add(1, p, 2.6, tt, 0.2, alive * (1. - tt) * 1.4);
        }
    }
    let alive = fade * (age / 0.25).min(1.);
    let color = if inc { Vec3::new(242., 211., 147.) } else { Vec3::new(255., 150., 70.) } / 255.;
    lights.push(Light { pos: center + Vec3::Z * 45., radius: 280. + extent, color: color * 1.5 * alive * flicker });
}

/// Appends the grenade effects visible at demo time `t`.
pub fn append(sprites: &mut Vec<Sprite>, lights: &mut Vec<Light>, d: &Demo, t: f32) {
    let tick = t as i32;
    let mut o = Out { sprites };
    signals::decoys(&mut o, d, t);
    let mut spots = vec![];
    for e in d.effects.iter().filter(|e| !e.smoke && tick >= e.start) {
        let age = (t - e.start as f32) / d.hz;
        let left = (e.end as f32 - t) / d.hz;
        // The scorch marks outlive the fire.
        // Under live flames the ground is lit by them; the char shows once the fire dies.
        let lit = if tick < e.end { 0.45 } else { 0.9 };
        let scorch = lit * (age / 1.5).min(1.) * (1. + left / 20.).clamp(0., 1.);
        if e.flames.is_empty() {
            o.axis(14, Vec3::from(e.pos) + Vec3::Z * 1.2, Vec3::Z, 95., age, 7., scorch);
        }
        for (i, &(at, p)) in e.flames.iter().enumerate().take_while(|f| f.1.0 <= tick) {
            let a = (t - at as f32) / d.hz;
            o.axis(14, Vec3::from(p) + Vec3::Z * 1.2, Vec3::Z, 52., a, 7. + i as f32, scorch.min(lit * (a / 1.5).min(1.)));
        }
        if tick < e.end {
            fire(&mut o, lights, e, t, d.hz, &mut spots);
        }
    }
    let first = d.detonations.partition_point(|b| (b.0 as f32) < t - d.hz * 30.);
    for &(at, pos, kind) in d.detonations[first..].iter().take_while(|b| b.0 <= tick) {
        let a = (t - at as f32) / d.hz;
        match kind {
            1 => signals::flash(&mut o, lights, pos.into(), a),
            2 if a >= BURST_DELAY => he(&mut o, lights, pos.into(), a - BURST_DELAY, 1.),
            5 => signals::final_pop(&mut o, pos.into(), a),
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
