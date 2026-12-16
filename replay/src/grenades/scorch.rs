//! Fit marks to the rendered ground once when opening a demo. Horizontal
//! decals otherwise intersect sloped paving and leave a straight cut edge.
use super::{Out, fire_fade};
use crate::{demo::Demo, surfaces::Surfaces};
use glam::Vec3;

pub struct Scorch {
    at: i32,
    pos: Vec3,
    normal: Vec3,
    radius: f32,
    seed: f32,
    burn: Option<(i32, bool)>,
}

impl Scorch {
    pub fn collect(d: &Demo, map: &Surfaces) -> Vec<Self> {
        let mut marks = vec![];
        let mut place = |at, p: [f32; 3], radius, seed, burn| {
            let origin = Vec3::from(p) + Vec3::Z * 6.;
            // Avoid floating marks under airbursts or in gaps in the mesh.
            if let Some(hit) = map.cast(origin, -Vec3::Z, 24.) {
                marks.push(Self {
                    at,
                    pos: hit.pos + hit.normal * 1.5,
                    normal: hit.normal,
                    radius,
                    seed,
                    burn,
                });
            }
        };
        for &(at, pos, kind) in &d.detonations {
            if kind == 2 {
                place(at, pos, 46., 3., None);
            }
        }
        for e in d.effects.iter().filter(|e| !e.smoke) {
            let burn = Some((e.end, e.incendiary));
            if e.flames.is_empty() {
                place(e.start, e.pos, 95., 7., burn);
            }
            for (i, &(at, pos)) in e.flames.iter().enumerate() {
                place(at, pos, 60., 7. + i as f32, burn);
            }
        }
        marks.sort_by_key(|m| m.at);
        marks
    }

    fn opacity(&self, t: f32, hz: f32) -> f32 {
        let age = (t - self.at as f32) / hz;
        if let Some((end, inc)) = self.burn {
            let left = (end as f32 - t) / hz;
            let soot = 0.78 - 0.43 * fire_fade(left, inc);
            soot * (age / 1.5).clamp(0., 1.) * (1. + left / 20.).clamp(0., 1.)
        } else {
            0.18 * (age / 0.15).clamp(0., 1.) * ((30. - age) / 5.).clamp(0., 1.)
        }
    }
}

pub(super) fn append(o: &mut Out, marks: &[Scorch], t: f32, hz: f32) {
    for mark in marks.iter().take_while(|m| m.at as f32 <= t) {
        let alpha = mark.opacity(t, hz);
        o.axis(
            14,
            mark.pos,
            mark.normal,
            mark.radius,
            (t - mark.at as f32) / hz,
            mark.seed,
            alpha,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scorch_outlasts_burst_and_fades() {
        let mut m = Scorch {
            at: 100,
            pos: Vec3::ZERO,
            normal: Vec3::Z,
            radius: 46.,
            seed: 3.,
            burn: None,
        };
        assert_eq!(m.opacity(100., 64.), 0.);
        assert!(m.opacity(420., 64.) > 0.);
        assert_eq!(m.opacity(2020., 64.), 0.);
        m.burn = Some((452, true));
        assert!(m.opacity(484., 64.) > m.opacity(420., 64.));
        assert_eq!(m.opacity(1732., 64.), 0.);
    }
}
