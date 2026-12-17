//! HE, fire (Molotov / incendiary), flashbang and decoy effects plus the dynamic lights they cast.
//! Timings, colors and light radii follow CS2's particle systems (particles/explosions_fx/explosion_hegrenade*,
//! particles/inferno_fx/*). Everything is a pure function of demo time, so seeking is deterministic.
//!
//! Sprite kinds used here (see render::SPRITE_FRAG):
//! 0 Molotov flame sheet, 9 incendiary flame sheet (HDR), 1 glow, 2 puff,
//! 7 flashbang flare, 8 HE smoke sheet, 10 HE fireball sheet, 11 incendiary spray,
//! 12 Molotov spray, 13 burning vapor, 14 scorch decal, 15 spark streak, 16 teal glow,
//! 17 HE flash, 18 thin spark streak (teal when seed >= 1000).
use crate::{demo::{Demo, Effect}, render::Sprite};
use glam::Vec3;

mod scorch;
pub use scorch::Scorch;
mod signals;
pub(crate) use signals::{VEIL_COLOR, veil};

// The casing is still visible for the first two frames of the final spark.
pub(crate) const DECOY_CASING_TAIL: f32 = signals::DELAY + 2. / 64.;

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

/// Sprite fallback for the two plumes. A volume pass can take over either
/// independently without also disabling the fireball or the ignition spray.
mod smoke_sprites {
    use super::{Out, Vec3};

    pub(super) const HE: bool = true;
    const MOLOTOV: bool = true;

    pub(super) fn he(o: &mut Out, p: Vec3, radius: f32, age: f32, life: f32, seed: f32, spread: f32) {
        if HE {
            let fade = ((life - age) / (life - 0.42)).clamp(0., 1.);
            o.add(8, p, radius, age / life, seed, (0.2 + 0.55 * spread * spread) * fade * (0.4 + 0.6 * (age / 0.3).min(1.)));
        }
    }

    pub(super) fn vapor(o: &mut Out, p: Vec3, size: f32, age: f32, seed: f32, incendiary: bool) {
        // The pale CT ignition plume uses the same sheet with a different tint.
        if incendiary || MOLOTOV {
            let tint = if incendiary { seed } else { seed + 8. };
            o.add(13, p, size, age, tint, (1. - age / 0.9).sqrt() * 0.84);
        }
    }
}

/// HE explosion.
fn he(o: &mut Out, lights: &mut Vec<Light>, pos: Vec3, a: f32, scale: f32) {
    let c = pos + Vec3::Z * 12. * scale;
    // explosion_hegrenade_light is short-lived. The surrounding glow comes
    // from the flare, not from keeping the nearby walls lit as the smoke rises.
    // In the clips the first frames light the walls white before the fireball
    // takes over and the light turns orange.
    let white = 1. - (a / 0.14).clamp(0., 1.);
    if a < 0.225 {
        let k = 1. - a / 0.225;
        let color = Vec3::new(1., 0.42, 0.13).lerp(Vec3::new(1., 0.62, 0.36), white);
        lights.push(Light {
            pos: c + Vec3::Z * 30. * scale,
            radius: (300. - 80. * white) * scale,
            color: color * (1.35 + 0.25 * white) * k,
        });
        o.add(17, c + Vec3::Z * 12., scale * (235. + 250. * a), a, 0., (k * 2.8).min(1.));
        // Upright bloom around the blast. It peaks as the fireball expands and
        // lights the air above it, where the ground-tilted halo cannot reach.
        let bloom = (0.3 + 0.7 * (a / 0.1).min(1.)) * (1. - ((a - 0.12) / 0.1).clamp(0., 1.));
        o.add(1, c + Vec3::Z * 45. * scale, scale * 210., a, 0.6, 0.32 * bloom);
        // White-hot core of the first frames, above the ground halo.
        o.add(1, c + Vec3::Z * 26. * scale, scale * 150., a, 0.95, 0.2 * white);
    }
    // A smaller halo shines through the near side as the fireball expands.
    if a < 0.53 {
        let k = (0.59 + 1.8 * a).min(0.8) * ((0.53 - a) / 0.32).min(1.);
        o.add(17, c + Vec3::Z * 30., scale * (76. + 220. * a), a, 1., k);
    }
    // explosion_hegrenade_fire_jet: a few tall tongues shoot up out of the
    // fireball during its first few frames.
    if a < 0.22 {
        let rise = 1. - (-a * 22.).exp();
        let k = (a / 0.03).min(1.) * (1. - a / 0.22);
        for i in 0..4 {
            let f = i as f32;
            let (sn, cs) = (f * 2.1 + 0.4).sin_cos();
            let h = scale * (46. + 28. * hash(f + 21.)) * (0.35 + 0.65 * rise);
            let p = c + Vec3::new(sn * 18., cs * 18., 0.) * scale + Vec3::Z * (40. * scale + h * 0.95);
            o.add(0, p, h, (a / 0.22 + hash(f)).fract(), f + 3., 1.1 * k);
        }
    }
    // The smoke lobes are already visible against the first flash. Keep the
    // low ones near the ground while the upper ones climb and cool first.
    if !smoke_sprites::HE && a >= 0.66 {
        return;
    }
    let spread = 1. - (-a * 14.).exp();
    for i in 0..14 {
        let f = i as f32;
        let height = hash(f + 5.);
        // Upper lobes clear first. Low wisps stay along the ground.
        let life = 1.0 + 0.5 * hash(f + 11.) - 0.2 * height;
        if a >= life {
            continue;
        }
        let (sn, cs) = (f * 2.39996 + 0.7).sin_cos();
        let reach = 26. + 40. * hash(f + 2.);
        let off = Vec3::new(sn * reach, cs * reach, height * 62. + 4.);
        let p = c + scale * (off * (0.42 + 0.58 * spread) + Vec3::Z * a * height * 24.);
        let radius = scale * (50. + 32. * hash(f + 9.)) * (0.42 + 0.58 * spread);
        smoke_sprites::he(o, p, radius, a, life, f, spread);
        // Upper lobes burn out first and leave the soot cap.
        let burn = 0.66 - 0.16 * height;
        if a < burn {
            let t = a / burn;
            // Pair flame and smoke at the same depth so each lobe glows
            // from within, including those on the near side of the blast.
            o.add(10, p, radius * 1.3, t, f, (1.2 - height * 0.78) * (1. - t * t));
        }
    }
    // Soot lobes cap the fireball and outlast it: dark, alpha blended,
    // drifting up while the core still burns underneath.
    if smoke_sprites::HE && (0.08..1.25).contains(&a) {
        for i in 0..9 {
            let f = i as f32 + 40.;
            let born = 0.15 + 0.1 * hash(f);
            let life = 0.95 + 0.3 * hash(f + 1.);
            let age = a - born;
            if !(0. ..life).contains(&age) {
                continue;
            }
            let (sn, cs) = (f * 2.39996).sin_cos();
            let reach = 22. + 46. * hash(f + 2.);
            let grow = 1. - (-age * 5.).exp();
            let up = 58. + 50. * hash(f + 3.);
            let p = c + scale * (Vec3::new(sn * reach, cs * reach, up) * (0.55 + 0.45 * grow) + Vec3::Z * age * 22.);
            let radius = scale * (44. + 30. * hash(f + 4.)) * (0.5 + 0.5 * grow);
            let k = (age / 0.1).min(1.) * ((life - age) / 0.45).min(1.);
            o.add(8, p, radius, 0.45 + age / life * 0.55, f, 0.9 * k);
        }
    }
    // Spark trails: long white streaks that arc down under gravity.
    if a < 0.6 {
        for i in 0..10 {
            let f = i as f32;
            let life = 0.32 + 0.26 * hash(f + 13.);
            if a >= life {
                continue;
            }
            let (s, cs) = (f * 2.4 + 0.3).sin_cos();
            let v = Vec3::new(cs, s, 0.3 + 1.1 * hash(f + 17.)) * (560. + 520. * hash(f + 19.));
            let vel = v - Vec3::Z * 500. * a;
            let p = c + (v * a - Vec3::Z * 250. * a * a) * scale;
            let k = (1. - a / life) * ((a - 0.03) / 0.06).clamp(0., 1.);
            // The streak trails behind its head.
            o.axis(18, p - vel * 0.04 * scale, vel, scale * vel.length() * 0.04, a, f, 1.1 * k);
            for j in 1..3 {
                let seed = f + j as f32 * 4.7;
                let dt = a - j as f32 * 0.03;
                if dt <= 0. {
                    break;
                }
                let q = c + (v * dt - Vec3::Z * 250. * dt * dt) * scale;
                o.axis(18, q, v - Vec3::Z * 500. * dt, scale * (3. + 5. * hash(seed)), a, seed, 0.8 * k);
            }
        }
    }
}

// Both groundfire_main_center systems lerp alpha to zero over 0.25 s
// after emission stops. A short hold precedes that fade in the clips.
const FIRE_TAIL: f32 = 0.32;
fn fire_fade(left: f32, incendiary: bool) -> f32 {
    // Molotov ground fire loses intensity earlier than the incendiary.
    let fade = if incendiary { 0.25 } else { 0.68 };
    ((left + FIRE_TAIL) / fade).clamp(0., 1.)
}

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

/// Growth of one flame spot. In the reference clips a new spot reaches full height
/// within about four ticks of CInferno recording it.
fn ignition(age: f32) -> f32 {
    let x = (age / IGNITION).clamp(0., 1.);
    x * x * (3. - 2. * x)
}
const IGNITION: f32 = 4. / 64.;

/// Burning ground fire. Incendiaries burn white-hot with a teal start burst, Molotovs orange.
/// CS2 fills the area between the inferno's flame spots with many small tongues (fire_core / fire_filler
/// snapshots); here each spot gets a cluster and close neighbours get filler flames between them.
fn fire(o: &mut Out, lights: &mut Vec<Light>, e: &Effect, t: f32, hz: f32, spots: &mut Vec<(Vec3, f32)>) {
    let pos = Vec3::from(e.pos);
    let inc = e.incendiary;
    let age = (t - e.start as f32) / hz;
    let left = (e.end as f32 - t) / hz;
    let fade = fire_fade(left, inc);
    // The tunnel and B-site clips differ by three frames at first contact.
    // Lead the rising gas with a low, short-lived splash on impact.
    if inc && age < 0.12 {
        let k = (1. - age / 0.12).min(1.);
        o.add(16, pos + Vec3::Z * 5., 48. + age * 160., age, 0., 0.35 * k);
        o.add(1, pos + Vec3::Z * 6., 24., age, 0.85, 0.17 * k);
    }
    if age < 0. {
        return;
    }
    // Impact burst: inferno_fx/incendiary_explosion (teal) or molotov_explosion (orange).
    if age < 0.9 {
        let k = (1. - age / 0.9).powi(2);
        // fire_gas_batch_a_v2: a tight upward spray, turquoise for the
        // incendiary. The Molotov also kicks up dark smoke at the base.
        let rise = 1. - (-age * 5.).exp();
        let center = pos + Vec3::Z * (7. + 76. * rise);
        if inc {
            o.add(16, center, 42. + 78. * rise, age, 0., 0.76 * k * (1. - age / 0.3).max(0.));
        }
        // Rising gas has a denser body than the outer sprays. The Molotov
        // cools to soot while the incendiary leaves a bright, pale plume.
        for i in 0..8 {
            let f = i as f32;
            let (s, c) = (f * 2.4).sin_cos();
            let width = if inc { 18. } else { 30. };
            let height = if inc { 116. } else { 95. };
            let off = Vec3::new(s * width, c * width, height * (hash(f + 2.) - 0.5));
            let p = center + off * rise;
            let size = 14. + 52. * rise;
            smoke_sprites::vapor(o, p, size, age, f, inc);
            if i < 5 {
                let strength = if inc { 0.78 * k } else { 1.65 * (1. - age / 0.68).max(0.).powi(2) };
                o.add(if inc { 11 } else { 12 }, p, size * 1.12, 0.19 + age * 0.9, f, strength);
            }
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
    let warm = if inc { 0.54 } else { 0.25 };
    // One animated sheet tongue: `g` is the spot's growth, `f` a stable seed.
    let tongue = |o: &mut Out, p: Vec3, g: f32, f: f32, intensity: f32| {
        let h = (12. + 14. * hash(f + 0.3)) * (0.35 + 0.65 * g) * if inc { 1.15 } else { 1. };
        let life = 0.75 + 0.75 * hash(f + 9.);
        let phase = (age / life + hash(f)).fract();
        let strength = intensity * fade * g * (0.33 + 0.22 * hash(f + 0.6));
        o.add(kind, p + Vec3::Z * h * 0.77, h, phase, f, strength);
        if inc && intensity > 0.65 {
            // Light scattered around isolated tips at the perimeter.
            let teal = f % 9. == 8.;
            o.add(if teal { 16 } else { 1 }, p + Vec3::Z * h * 0.62, h * 1.65,
                phase, 0.76, strength * (intensity - 0.65).min(0.55) * if teal { 0.98 } else { 0.34 });
        }
    };
    // The burst outshines the first flames; they reach full strength as it clears.
    let settle = {
        let x = ((age - 0.15) / 0.55).clamp(0., 1.);
        0.2 + 0.8 * x * x * (3. - 2. * x)
    };
    let (mut lo, mut hi, mut sum) = (Vec3::splat(f32::MAX), Vec3::splat(f32::MIN), Vec3::ZERO);
    for (i, &(p, fa)) in spots.iter().enumerate() {
        let g = ignition(fa) * settle;
        // Dense clusters overlap in projection. Give isolated outer spots
        // more of the energy so the center retains individual bright cores.
        let density: f32 = spots.iter().map(|(q, qa)| {
            (1. - p.distance_squared(*q) / (80. * 80.)).max(0.) * (qa * 4.).min(1.)
        }).sum();
        let intensity = if inc {
            (3.25 / density.max(1.) - 0.12).clamp(0.50, 1.65)
        } else {
            (2.1 / density.max(1.).sqrt() - 0.33).clamp(0.58, 1.3)
        };
        let base = i as f32 * 7.;
        for j in 0..if inc { 5 } else { 7 } {
            let f = base + j as f32;
            let (s, c) = (f * 2.39996 + hash(base)).sin_cos();
            let r = (if inc { 38. } else { 44. }) * hash(f + 4.).sqrt() * (0.4 + 0.6 * g);
            tongue(o, p + Vec3::new(s * r, c * r, 0.), g, f, intensity);
        }
        // At the edge the sheet extends beyond the last burning spot.
        // Keep this growth anchored to the impact so new spots don't move it.
        if inc {
            let outward = (p - pos).truncate().normalize_or_zero();
            let edge = ((p - pos).truncate().length() / 80.).min(1.);
            for j in 0..3 {
                let f = 180. + i as f32 * 3. + j as f32;
                let offset = outward * (12. + 18. * hash(f)) + outward.perp() * (22. * (j as f32 - 1.));
                tongue(o, p + (offset * g).extend(0.), g, f, edge * (0.72 + 0.48 * hash(f + 1.)));
            }
        }
        // Taller, brighter central flames persist over the point of impact.
        if i == 0 {
            for j in 0..5 {
                let f = j as f32;
                let (s, c) = (f * 2.4).sin_cos();
                let h = (32. + 16. * hash(f + 3.)) * g * if inc { 1.16 } else { 1. };
                let phase = (age / (0.75 + 0.6 * hash(f)) + f / 5.).fract();
                o.add(kind, p + Vec3::new(s * 10., c * 10., h * 0.8), h, phase, f, fade * g * 0.52);
            }
        }
        // Soft bloom over each burning spot.
        o.add(1, p + Vec3::Z * 20., 98. * (0.5 + 0.5 * g), age, warm, 0.063 * intensity * g * fade * flicker);
        // Filler between this spot and close neighbours.
        for (k, &(q, qa)) in spots[i + 1..].iter().enumerate() {
            let d = p.distance(q);
            if d < 75. {
                let g2 = g.min(ignition(qa));
                let f = base * 13. + k as f32 * 3.1;
                tongue(o, p.lerp(q, 0.3 + 0.4 * hash(f)), g2, f + 100., intensity);
            }
        }
        lo = lo.min(p);
        hi = hi.max(p);
        sum += p;
    }
    let center = sum / spots.len() as f32;
    let extent = (hi - lo).truncate().length() * 0.5;
    // Sparkles and embers rising through the flames (incendiary_groundfire_fillsparks).
    // The incendiary's are denser, and many glint teal around the edge.
    for i in 0..if inc { 72 } else { 40 } {
        let f = i as f32;
        let (p, fa) = spots[i % spots.len()];
        let life = 0.6 + 0.9 * hash(f + 1.);
        let tt = ((age + hash(f + 3.) * life) / life).fract();
        let (s, c) = (f * 2.39996 + age * 0.2).sin_cos();
        let teal = inc && i % 5 < 2;
        let r = if teal { 48. } else { 30. } * hash(f + 5.).sqrt();
        let p = p + Vec3::new(s * r, c * r, 4. + tt * (40. + 70. * hash(f + 6.)) * if teal { 1.3 } else { 1. });
        let alive = fade * (fa / 0.25).min(1.);
        if teal {
            o.add(16, p, 5., tt, f, alive * (1. - tt) * 2.2);
            if i % 3 == 0 {
                // incendiary_groundfire_sparks: short teal streaks flying up.
                let v = Vec3::new(s * 40., c * 40., 160. + 120. * hash(f + 7.));
                o.axis(18, p, v, 7., tt, 1000. + f, alive * (1. - tt) * 1.5);
            }
        } else if inc {
            o.add(1, p, 2.6, tt, 0.9, alive * (1. - tt) * 1.6);
        } else {
            o.add(1, p, 2.6, tt, 0.2, alive * (1. - tt) * 1.4);
        }
    }
    let alive = fade * (age / 0.25).min(1.);
    let color = if inc { Vec3::new(242., 211., 147.) } else { Vec3::new(255., 150., 70.) } / 255.;
    lights.push(Light { pos: center + Vec3::Z * 45., radius: 280. + extent, color: color * 0.85 * alive * flicker });
}

/// Appends the grenade effects visible at demo time `t`.
pub fn append(sprites: &mut Vec<Sprite>, lights: &mut Vec<Light>, d: &Demo, t: f32, marks: &[Scorch]) {
    let tick = t as i32;
    let mut o = Out { sprites };
    signals::decoys(&mut o, d, t);
    let mut spots = vec![];
    let fire_time = t - BURST_DELAY * d.hz;
    scorch::append(&mut o, marks, fire_time, d.hz);
    for e in d.effects.iter().filter(|e| {
        let lead = if e.incendiary { 3. / 64. } else { 0. };
        !e.smoke && fire_time >= e.start as f32 - lead * d.hz && fire_time < e.end as f32 + FIRE_TAIL * d.hz
    }) {
        fire(&mut o, lights, e, fire_time, d.hz, &mut spots);
    }
    let first = d.detonations.partition_point(|b| (b.0 as f32) < t - d.hz * 2.);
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
    fn seeking_rebuilds_only_ignited_spots_with_individual_ages() {
        let fire = Effect {
            start: 100,
            end: 452,
            pos: [1., 2., 3.],
            smoke: false,
            incendiary: true,
            flames: vec![(100, [1., 2., 3.]), (108, [20., 4., 9.])],
        };
        let mut spots = vec![];
        flame_spots(&fire, 116., 64., &mut spots);
        assert_eq!(spots, [(Vec3::new(1., 2., 3.), 0.25), (Vec3::new(20., 4., 9.), 0.125)]);
        flame_spots(&fire, 107.5, 64., &mut spots);
        assert_eq!(spots, [(Vec3::new(1., 2., 3.), 7.5 / 64.)]);
        flame_spots(&fire, 99., 64., &mut spots);
        assert!(spots.is_empty());
    }

    #[test]
    fn only_incendiaries_have_a_leading_splash() {
        for incendiary in [false, true] {
            let e = Effect {
                start: 100,
                end: 452,
                pos: [0.; 3],
                smoke: false,
                incendiary,
                flames: vec![],
            };
            let (mut sprites, mut lights, mut spots) = (vec![], vec![], vec![]);
            fire(&mut Out { sprites: &mut sprites }, &mut lights, &e, 98., 64., &mut spots);
            assert_eq!(!sprites.is_empty(), incendiary);
            assert!(sprites.iter().all(|s| matches!(s.kind, 1 | 16)));
            assert!(lights.is_empty() && spots.is_empty());
        }
    }

    #[test]
    fn flame_spots_ignite_within_a_few_ticks() {
        assert_eq!(ignition(0.), 0.);
        assert!(ignition(2. / 64.) > 0.4);
        assert_eq!(ignition(5. / 64.), 1.);
    }

    #[test]
    fn incendiary_holds_longer_than_molotov_at_the_recorded_end() {
        assert_eq!(fire_fade(0., true), 1.);
        assert!(fire_fade(0., false) < 0.5);
        assert!((0. ..1.).contains(&fire_fade(-0.2, true)));
        assert_eq!(fire_fade(-FIRE_TAIL, true), 0.);
    }

    #[test]
    fn he_light_and_particles_expire() {
        let mut s = vec![];
        let mut l = vec![];
        he(&mut Out { sprites: &mut s }, &mut l, Vec3::ZERO, 0.05, 1.);
        assert_eq!(l.len(), 1);
        assert!(s.iter().any(|s| s.kind == 10));
        s.clear();
        l.clear();
        he(&mut Out { sprites: &mut s }, &mut l, Vec3::ZERO, 0.4, 1.);
        assert!(l.is_empty());
        assert!(s.iter().any(|s| s.kind == 17));
        s.clear();
        he(&mut Out { sprites: &mut s }, &mut l, Vec3::ZERO, 0.8, 1.);
        assert_eq!(!s.is_empty(), smoke_sprites::HE);
        assert!(s.iter().all(|s| s.kind == 8));
        let (mut s, mut l) = (vec![], vec![]);
        he(&mut Out { sprites: &mut s }, &mut l, Vec3::ZERO, 5., 1.);
        assert!(l.is_empty());
        assert!(s.is_empty());
    }
}
