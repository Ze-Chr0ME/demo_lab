use crate::{
    demo::Demo,
    world::Vertex,
};
use glam::Vec3;

// Round effects are one small streamed triangle list.
// All motion is a function of demo time, so seeking and pausing are deterministic.
#[derive(Default)]
struct Shapes(Vec<Vertex>);
impl Shapes {
    fn tri(&mut self, a: Vec3, b: Vec3, c: Vec3, color: [u8; 3]) {
        let n = (b - a).cross(c - a).normalize_or_zero();
        let k = 0.62 + 0.38 * n.dot(Vec3::new(-0.4, -0.36, 0.84)).max(0.);
        let [r, g, b1] = color.map(|v| (v as f32 * k) as u8);
        self.0.extend([a, b, c].map(|p| Vertex {
            xyz: p.into(),
            uv: [0.; 2],
            light: [0; 2],
            tint: [r, g, b1, 255],
            layer: -1000.,
        }));
    }
    fn tube(&mut self, a: Vec3, b: Vec3, r: f32, s: f32, color: [u8; 3]) {
        let axis = (b - a).normalize_or_zero();
        if axis == Vec3::ZERO {
            return;
        }
        let (x, y) = axis.any_orthonormal_pair();
        let mut u = x;
        for i in 1..=8 {
            let (sin, cos) = (i as f32 * std::f32::consts::FRAC_PI_4).sin_cos();
            let v = x * cos + y * sin;
            let (p, q, l, h) = (a + u * r, a + v * r, b + u * s, b + v * s);
            self.tri(p, q, h, color);
            self.tri(p, h, l, color);
            self.tri(a, q, p, color);
            self.tri(b, l, h, color);
            u = v;
        }
    }
    fn oval(&mut self, o: Vec3, r: f32, h: f32, col: [u8; 3]) {
        let z = Vec3::Z * h;
        self.tube(o - z, o - z * 0.52, r * 0.37, r * 0.86, col);
        self.tube(o - z * 0.52, o + z * 0.36, r * 0.86, r, col);
        self.tube(o + z * 0.36, o + z, r, r * 0.45, col);
    }
}
// Transient effects are the only geometry streamed each frame.
pub fn geometry(d:&Demo,t:f32,camera:Vec3)->(Vec<Vertex>,bool){
    let tick=t as i32;
    let mut scene=Shapes::default();
let mut inside = false;
    for e in &d.effects {
        if tick < e.start || tick >= e.end {
            continue;
        }
        let age = (t - e.start as f32) / d.hz;
        let fade = (age * 1.7).min(1.).min((e.end as f32 - t) / d.hz);
        let pos = Vec3::from(e.pos);
        if e.smoke {
            let first = scene.0.len();
            let center = pos + Vec3::Z * 55.;
            inside |= ((camera - center) / Vec3::new(136., 136., 99.)).length() < fade;
            scene.oval(center, 120. * fade, 104. * fade, [185, 184, 179]);
            for i in 0..8 {
                let (s, c) = (i as f32 * std::f32::consts::FRAC_PI_4 + age * 0.045).sin_cos();
                scene.oval(
                    center + Vec3::new(s * 74., c * 74., s * c * 26.) * fade,
                    (69. + (age + i as f32).sin() * 5.) * fade,
                    82. * fade,
                    [184, 181, 173],
                );
            }
            for v in &mut scene.0[first..] {
                v.layer = -1200.;
                v.uv = [age, (v.xyz[2] - center.z) / 104.];
            }
        } else {
            for i in 0..23 {
                let (s, c) = (i as f32 * 2.4).sin_cos();
                let a = pos + Vec3::new(s, c, 0.) * (i as f32).sqrt() * 20. * fade;
                let b = a + Vec3::Z * (17. + 10. * (age * 9. + i as f32).sin());
                scene.tube(a, b, 17. * fade, 1., [255, 128, 31]);
            }
        }
    }
    let first = d.flights.partition_point(|p| p.0 < tick);
    for (_, pos) in d.flights[first..].iter().take_while(|p| p.0 == tick) {
        scene.oval(Vec3::from(*pos), 3.2, 3.2, [240, 212, 90])
    }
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
