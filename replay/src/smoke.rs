//! A smoke is evaluated at demo time, including on backwards seeks. Build its
//! obstacle-constrained arrival field and intersecting shot paths once at load.
use crate::{
    demo::{Demo, Effect},
    surfaces::Surfaces,
};
use glam::{IVec3, Vec3};
use rayon::prelude::*;
use std::sync::Arc;

pub mod network;

// 8 cubed Morton blocks of 4 cubed cells. 20 units gave the best
// alignment of recorded solid faces with the Dust II render mesh.
pub const SIZE: IVec3 = IVec3::splat(32);
pub const STEP: f32 = 20.;
const SOURCE: IVec3 = IVec3::splat(16);
pub const OFFSET: Vec3 = Vec3::new(0., 0., 48.);

const N: usize = (SIZE.x * SIZE.y * SIZE.z) as usize;

fn index(p: IVec3) -> usize {
    ((p.z * SIZE.y + p.y) * SIZE.x + p.x) as usize
}

// Rasterize a triangle onto the grid lines along each axis. A bit on a
// voxel blocks the link to its positive neighbour, in *both* directions.
// Thin walls thus block flow without swallowing a full cell on either side.
fn barrier(links: &mut [u8], [a, b, c]: [Vec3; 3]) {
    let lo = a.min(b).min(c).ceil().max(Vec3::ZERO).as_ivec3();
    let hi = a.max(b).max(c).floor().as_ivec3().min(SIZE - 1);
    let ab = b - a;
    let ac = c - a;
    let n = ab.cross(ac);
    for k in 0..3 {
        if n[k].abs() < 1e-6 {
            continue;
        }
        let (u, v) = ((k + 1) % 3, (k + 2) % 3);
        for j in lo[v]..=hi[v] {
            for i in lo[u]..=hi[u] {
                let x = i as f32 - a[u];
                let y = j as f32 - a[v];
                let s = (x * ac[v] - y * ac[u]) / n[k];
                let t = (ab[u] * y - ab[v] * x) / n[k];
                if s < -1e-5 || t < -1e-5 || s + t > 1.00001 {
                    continue;
                }
                let z = (a[k] + s * ab[k] + t * ac[k]).floor() as i32;
                if (0..SIZE[k] - 1).contains(&z) {
                    let mut p = IVec3::ZERO;
                    p[u] = i;
                    p[v] = j;
                    p[k] = z;
                    links[index(p)] |= 1 << k;
                }
            }
        }
    }
}

fn flood(pos: Vec3, map: &Surfaces) -> Vec<u8> {
    let mut links = vec![0u8; N];
    // Lift just off the floor to avoid seeding below uneven render meshes.
    let origin = pos - (SOURCE.as_vec3() - 0.5) * STEP;
    map.triangles_in(origin, origin + SIZE.as_vec3() * STEP, |tri| {
        barrier(&mut links, tri.map(|p| (p - origin) / STEP));
    });
    let mut cost = vec![255; N];
    let mut queue = vec![(SOURCE, 0, 0)];
    cost[index(SOURCE)] = 0;
    let mut head = 0;
    while head < queue.len() {
        let (p, steps, flat) = queue[head];
        head += 1;
        let i = index(p);
        let d = (p - SOURCE).as_vec3() * STEP;
        // A broad ground layer with a rounded crown. Penalize horizontal
        // detours around walls and corners, not steps over sloped ground,
        // without imposing a Manhattan diamond in open space.
        let z = if d.z > 32. {
            (d.z - 32.) * 1.73
        } else {
            (-d.z).max(0.) * 1.45
        };
        let straight = d.truncate().length();
        let detour = (flat as f32 * STEP - d.x.abs() - d.y.abs()).max(0.);
        let range = (straight.powi(2) + z * z).sqrt() + detour * 1.5;
        cost[i] = range.min(254.) as u8;
        if steps >= 27 {
            continue;
        }
        for axis in 0..3 {
            for sign in [-1, 1] {
                let mut q = p;
                q[axis] += sign;
                if !(0..SIZE[axis]).contains(&q[axis]) {
                    continue;
                }
                let j = index(q);
                if cost[j] == 255 && links[i.min(j)] & (1 << axis) == 0 {
                    cost[j] = 254;
                    queue.push((q, steps + 1, flat + (axis < 2) as i32));
                }
            }
        }
    }
    cost
}

// Fraction of the sky hemisphere seen from each voxel, cosine weighted.
// Ambient light inside tunnels and narrow streets is much darker than in
// the open. Cast on every fourth voxel and interpolate.
fn sky(pos: Vec3, map: &Surfaces) -> Vec<u8> {
    const RAYS: usize = 32;
    let dirs: Vec<Vec3> = (0..RAYS)
        .map(|i| {
            let u = (i as f32 + 0.5) / RAYS as f32;
            let r = u.sqrt();
            let a = i as f32 * 2.399_963;
            Vec3::new(r * a.cos(), r * a.sin(), (1. - u).sqrt()).normalize()
        })
        .collect();
    let origin = pos - (SOURCE.as_vec3() - 0.5) * STEP;
    let coarse = SIZE / 4 + 1;
    let at = |c: IVec3| ((c.z * coarse.y + c.y) * coarse.x + c.x) as usize;
    let mut seen = vec![0f32; (coarse.x * coarse.y * coarse.z) as usize];
    for z in 0..coarse.z {
        for y in 0..coarse.y {
            for x in 0..coarse.x {
                let c = IVec3::new(x, y, z);
                let p = origin + (c * 4).as_vec3() * STEP;
                let open = dirs
                    .iter()
                    .filter(|&&d| map.cast(p, d, 1500.).is_none())
                    .count();
                seen[at(c)] = open as f32 / RAYS as f32;
            }
        }
    }
    let mut out = vec![0u8; N];
    for z in 0..SIZE.z {
        for y in 0..SIZE.y {
            for x in 0..SIZE.x {
                let f = Vec3::new(x as f32, y as f32, z as f32) / 4.;
                let lo = f.floor().as_ivec3().min(coarse - 1);
                let hi = (lo + 1).min(coarse - 1);
                let w = f - lo.as_vec3();
                let mut v = 0.;
                for k in 0..8 {
                    let pick = |bit: i32, a: i32, b: i32| if k >> bit & 1 == 1 { b } else { a };
                    let c = IVec3::new(
                        pick(0, lo.x, hi.x),
                        pick(1, lo.y, hi.y),
                        pick(2, lo.z, hi.z),
                    );
                    let wx = if k & 1 == 1 { w.x } else { 1. - w.x };
                    let wy = if k >> 1 & 1 == 1 { w.y } else { 1. - w.y };
                    let wz = if k >> 2 & 1 == 1 { w.z } else { 1. - w.z };
                    v += seen[at(c)] * wx * wy * wz;
                }
                out[index(IVec3::new(x, y, z))] = (v * 255.).round() as u8;
            }
        }
    }
    out
}

/// Interleaved RG8 voxels: arrival range, sky visibility.
fn field(pos: Vec3, map: &Surfaces, grid: Option<network::Grid>) -> Arc<[u8]> {
    let range = grid.map_or_else(|| flood(pos, map), |g| g.ranges());
    let sky = sky(pos, map);
    range.iter().zip(&sky).flat_map(|(&r, &s)| [r, s]).collect()
}

struct Shot {
    tick: i32,
    start: Vec3,
    delta: Vec3,
}

pub struct Cloud {
    effect: usize,
    fade_tick: Option<i32>,
    field: Arc<[u8]>,
    shots: Vec<Shot>,
    ct: bool,
}

fn thrower_ct(d: &Demo, e: &Effect) -> bool {
    // Match to the last flight sample, then use the player at the release
    // point. Cached projectile samples have an entity ID but no owner.
    let end = d.flights.partition_point(|f| f.0 <= e.start);
    let Some(&(_, _, _, id)) = d.flights[..end]
        .iter()
        .rev()
        .take_while(|f| f.0 >= e.start - d.hz as i32 * 3)
        .find(|f| f.2 == 0 && Vec3::from(f.1).distance_squared(e.pos.into()) < 32. * 32.)
    else {
        return false;
    };
    let (tick, p, _, _) = d.flights.iter().find(|f| f.3 == id).unwrap();
    d.tracks
        .iter()
        .filter_map(|tr| tr.at(*tick as f32))
        .filter(|p| p.hp > 0)
        .min_by_key(|pose| pose.eyes().distance_squared((*p).into()) as u32)
        .is_some_and(|p| p.ct)
}

fn shots(d: &Demo, e: &Effect, map: &Surfaces) -> Vec<Shot> {
    let center = Vec3::from(e.pos) + OFFSET;
    let start = d.shots.partition_point(|s| s.0 < e.start);
    d.shots[start..]
        .iter()
        .take_while(|s| s.0 < e.end)
        .filter_map(|&(tick, id)| {
            let pose = d.tracks.iter().find(|p| p.id == id)?.at(tick as f32)?;
            let item = d.items.get(pose.item as usize)?.as_str();
            if item.is_empty()
                || item.contains("knife")
                || item == "bayonet"
                || item == "c4"
                || crate::demo::GRENADES.contains(&item)
            {
                return None;
            }
            let start = pose.eyes();
            let aim = pose.forward();
            // Impacts have no shooter ID in the cache. Use only a matching ray.
            let first = d.impacts.partition_point(|s| s.0 < tick);
            let delta = d.impacts[first..]
                .iter()
                .take_while(|s| s.0 == tick)
                .map(|s| Vec3::from(s.1) - start)
                .filter(|v| v.normalize_or_zero().dot(aim) > 0.995)
                .max_by(|a, b| a.length_squared().total_cmp(&b.length_squared()))
                .unwrap_or_else(|| aim * 6000.);
            let dir = delta.normalize_or_zero();
            let closest = (center - start).dot(dir).clamp(0., delta.length());
            if (start + dir * closest).distance_squared(center) > 260. * 260. {
                return None;
            }
            let delta = map
                .cast(start, dir, delta.length())
                .map_or(delta, |hit| hit.pos - start);
            if delta.length_squared() < 1. || delta.length() + 260. < closest {
                return None;
            }
            Some(Shot { tick, start, delta })
        })
        .collect()
}

pub fn prepare(d: &Demo, map: &Surfaces) -> Vec<Cloud> {
    d.effects
        .par_iter()
        .enumerate()
        .filter(|(_, e)| e.smoke)
        .map(|(effect, e)| {
            let record = d.smoke_data.iter().find(|r| r.effect == effect);
            let grid = record.and_then(|r| r.grid());
            Cloud {
                effect,
                fade_tick: record.and_then(|r| r.fade_tick),
                field: field(e.pos.into(), map, grid),
                shots: shots(d, e, map),
                ct: record
                    .filter(|r| r.color[2] != r.color[0])
                    .map_or_else(|| thrower_ct(d, e), |r| r.color[2] > r.color[0]),
            }
        })
        .collect()
}

pub struct Volume {
    pub center: Vec3,
    pub field: Arc<[u8]>,
    pub age: f32,
    pub spread: f32,
    pub fade: f32,
    pub seed: f32,
    pub ct: bool,
    pub holes: Vec<[f32; 4]>,
    pub flash: [f32; 4], // World position and strength of the brightest burst.
    pub disturbance: f32,
    pub tunnels: Vec<[[f32; 4]; 2]>,
}

fn spread(age: f32) -> f32 {
    // Measured on CS2 frames at 64 Hz: nothing until +38 ticks, a radius of
    // ~50 units at +44, ~170 at +64. A ragged skirt extends beyond
    // the dense core once the cloud settles.
    let t = (age - 0.6).max(0.);
    let x = (t / 0.49).min(1.);
    167. * (1. - (1. - x).powi(2)) + 21. * (1. - (-t * 0.6).exp())
}

// In the street clip the rim recedes before the dense core separates
// into wisps. Both phases end about 54 ticks before smokegrenade_expired.
fn envelope(age: f32, left: f32) -> (f32, f32) {
    let remaining = (left - 0.85).max(0.);
    let recession = 59. * (1. - (remaining / 1.85).min(1.));
    ((spread(age) - recession).max(0.), (remaining / 0.8).min(1.))
}

pub fn frame(d: &Demo, clouds: &[Cloud], t: f32) -> Vec<Volume> {
    clouds
        .iter()
        .filter_map(|cloud| {
            let e = &d.effects[cloud.effect];
            let age = (t - e.start as f32) / d.hz;
            let mut left = (e.end as f32 - t) / d.hz;
            if let Some(at) = cloud.fade_tick {
                // The recorded fade flag precedes expiry by ~3 seconds.
                left = left.min(3. + (at as f32 - t) / d.hz);
            }
            let (spread, fade) = envelope(age, left);
            if spread <= 0. || fade <= 0. {
                return None;
            }
            let center = Vec3::from(e.pos) + OFFSET;
            let tick = t as i32;
            let mut holes = Vec::new();
            let mut flash = [0.; 4];
            let mut disturbance = 0_f32;
            let mut insert = |p: Vec3, r: f32| {
                if holes.len() < 4 && r > 0. && p.distance_squared(center) < (r + 260.).powi(2) {
                    holes.push(p.extend(r).into());
                }
            };
            let end = d.detonations.partition_point(|b| b.0 <= tick);
            for &(at, p, kind) in d.detonations[..end]
                .iter()
                .rev()
                .take_while(|b| b.0 >= e.start && t - (b.0 as f32) < 3. * d.hz)
            {
                if kind == 2 {
                    let elapsed = (t - at as f32) / d.hz;
                    let pos = Vec3::from(p);
                    insert(pos, opening(elapsed));
                    let weight = ((300. - pos.distance(center)) / 155.).clamp(0., 1.);
                    let [light, displacement] = blast_response(elapsed);
                    if light * weight > flash[3] {
                        flash = pos.extend(light * weight).into();
                    }
                    disturbance = disturbance.max(weight * displacement);
                }
            }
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
            let end = cloud.shots.partition_point(|s| s.tick <= tick);
            let tunnels = cloud.shots[..end]
                .iter()
                .rev()
                .take_while(|s| t - (s.tick as f32) < 0.6 * d.hz)
                .take(4)
                .map(|s| {
                    // sm4 13975..14000: CS2 holds each channel open for a
                    // quarter second, and it has refilled by +46 ticks.
                    let r = 10. * (1. - ramp(0.25, 0.6, (t - s.tick as f32) / d.hz));
                    [
                        s.start.extend(r).into(),
                        s.delta.extend(s.delta.length_squared().recip()).into(),
                    ]
                })
                .collect();
            Some(Volume {
                center,
                field: cloud.field.clone(),
                age,
                spread,
                fade,
                seed: (e.start % 97) as f32 * 0.127,
                ct: cloud.ct,
                flash,
                disturbance,
                holes,
                tunnels,
            })
        })
        .collect()
}

pub fn opening(age: f32) -> f32 {
    // The local void opens after the flash. At Xbox (HE +95 ticks, 12990)
    // CS2 still shows a wide gap with the floor in sunlight; it refills
    // over the following second and a half.
    150. * ramp(0.12, 0.265, age) * (1. - ramp(1.2, 3.0, age))
}

fn ramp(start: f32, end: f32, t: f32) -> f32 {
    let x = ((t - start) / (end - start)).clamp(0., 1.);
    x * x * (3. - 2. * x)
}

// At Xbox and mid the burst illuminates the cloud around ticks +7..12,
// the crown collapses at +18, and the smoke remains disturbed past +130.
fn blast_response(age: f32) -> [f32; 2] {
    [
        ramp(0.035, 0.13, age) * (1. - ramp(0.17, 0.28, age)),
        ramp(0.10, 0.28, age) * (1. - ramp(1.38, 2.99, age)),
    ]
}

pub struct Material {
    pub noise: Vec<u8>,
    pub side: i32,
    pub lighting: [f32; 4],
    pub scales: [f32; 4],
    pub motion: [f32; 4],
}
impl Material {
    pub fn load(a: &crate::world::Archive) -> Self {
        // Defaults are from materials/dev/smoke_volume.vmat on Dust II.
        let mat = a.kv("materials/dev/smoke_volume.vmat").ok();
        let param = |group: &str, name: &str| {
            mat.as_ref()?
                .get(group)?
                .as_array()?
                .iter()
                .find(|v| v.get("m_name").and_then(|n| n.as_str()) == Some(name))
        };
        let f = |name, default: f32| {
            param("m_floatParams", name)
                .and_then(|v| v.get("m_flValue")?.as_f64())
                .map(|x| x as f32)
                .filter(|x| x.is_finite())
                .unwrap_or(default)
        };
        let volume = || -> Option<(Vec<u8>, i32)> {
            let path = param("m_textureParams", "g_tSmokeNoiseTex")?
                .get("m_pValue")?
                .as_str()?;
            let bytes = a.read(path).ok()?;
            let res = heatel::Resource::parse(&bytes).ok()?;
            // heatel's Texture reader handles 2D only. This VTEX is a single
            // uncompressed RGBA8888 mip, with slices contiguous in Z.
            let h = res.block(b"DATA")?;
            if h.get(20..28)? != [128, 0, 128, 0, 128, 0, 4, 1]
                || res.trailing().len() != 128 * 128 * 128 * 4
            {
                return None;
            }
            eprintln!("Smoke: 128 cubed noise volume from {path}");
            Some((res.trailing().to_vec(), 128))
        };
        let (noise, side) = volume().unwrap_or_else(|| {
            eprintln!("Smoke noise texture unavailable, using seeded value noise");
            let mut x = 12345u32;
            let data = (0..16 * 16 * 16)
                .flat_map(|_| {
                    x = x.wrapping_mul(1664525).wrapping_add(1013904223);
                    let b = x.to_le_bytes();
                    [b[0] / 7, b[1] / 9 + 24, b[2] / 7 + 89, b[3] / 7]
                })
                .collect();
            (data, 16)
        });
        Self {
            noise,
            side,
            lighting: [
                f("g_flAmbientStrength", 0.6),
                f("g_flDirectStrength", 0.35),
                f("g_flInteriorDarkening", 0.5),
                f("g_flDensity", 0.85),
            ],
            scales: [
                f("g_flNoiseScaleLow", 3.),
                f("g_flNoiseScaleHigh", 7.),
                f("g_flNoiseStrengthLow", 0.5),
                f("g_flNoiseStrengthHigh", 0.35),
            ],
            motion: [
                f("g_flNoiseSpeed", 1.5),
                f("g_flBoilStrength", -0.3),
                f("g_flRayStepLength", 6.).clamp(3., 12.),
                f("g_flSmokeNoiseStrength", 0.8),
            ],
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::Vertex;
    #[test]
    fn wall_blocks_direct_flow_and_smoke_can_go_around_a_corner() {
        let wall = |y: f32| {
            let vertices =
                [[-500., -500.], [y, -500.], [y, 500.], [-500., 500.]].map(|[y, z]| Vertex {
                    xyz: [18., y, z],
                    ..bytemuck::Zeroable::zeroed()
                });
            Surfaces::build(&vertices, &[0, 1, 2, 2, 3, 0], vec![0; 4], vec!["Concrete"])
        };
        let p = index(SOURCE + IVec3::X * 3);
        let full = flood(Vec3::ZERO, &wall(500.));
        assert_eq!(full[index(SOURCE)], 0);
        assert_eq!(full[p], 255);
        let around = flood(Vec3::ZERO, &wall(40.));
        assert!(around[p] > 60 && around[p] < 255);
    }
    #[test]
    fn sky_visibility_distinguishes_a_roof_from_open_air() {
        let vertices = [
            [-2000., -2000.],
            [2000., -2000.],
            [2000., 2000.],
            [-2000., 2000.],
        ]
        .map(|[x, y]| Vertex {
            xyz: [x, y, 80.],
            ..bytemuck::Zeroable::zeroed()
        });
        let roof = Surfaces::build(&vertices, &[0, 1, 2, 2, 3, 0], vec![0; 4], vec!["Concrete"]);
        let rg = field(Vec3::ZERO, &roof, None);
        assert_eq!(rg.len(), 2 * N);
        assert_eq!(&rg[2 * index(SOURCE)..][..2], &[0, 0]);
        assert_eq!(rg[2 * index(SOURCE + IVec3::Z * 8) + 1], 255);
    }

    #[test]
    fn rim_recedes_before_the_core_thins() {
        let full = envelope(19., 3.);
        let rim = envelope(20., 2.);
        let wisps = envelope(21., 1.);
        assert!(full.0 > rim.0 && rim.0 > wisps.0);
        assert_eq!(rim.1, 1.);
        assert!(wisps.1 > 0. && wisps.1 < rim.1);
        assert_eq!(envelope(22., 0.85).1, 0.);
    }

    #[test]
    fn flash_precedes_displacement_and_the_crown_recovers_last() {
        assert_eq!(blast_response(0.), [0., 0.]);
        assert_eq!(blast_response(0.14)[0], 1.);
        assert!(opening(9. / 64.) < 10.);
        assert!(opening(18. / 64.) > 120.);
        assert_eq!(blast_response(0.3), [0., 1.]);
        assert!(opening(95. / 64.) > 120.);
        assert_eq!(opening(3.), 0.);
        assert!(blast_response(2.)[1] > 0.);
        assert_eq!(blast_response(3.), [0., 0.]);
    }

    #[test]
    fn initial_pop_and_slow_spread() {
        assert_eq!(spread(0.6), 0.);
        assert!((45.0..60.0).contains(&spread(44. / 64.)));
        assert!((160.0..175.0).contains(&spread(1.)));
        assert!(spread(4.) > spread(1.1));
        assert!(spread(19.) < 200.);
    }
}
