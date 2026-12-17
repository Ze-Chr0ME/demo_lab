//! Spatial index of the installed map's rendered triangles. Built once and
//! reused for every demo. Geometry remains in Source world units.
use crate::world::Vertex;
use glam::{IVec3, Vec3};
use std::collections::HashMap;

const CELL: f32 = 48.;
fn cell(p: Vec3) -> IVec3 {
    (p / CELL).floor().as_ivec3()
}

#[derive(Default)]
pub struct Surfaces {
    positions: Vec<Vec3>,
    materials: Vec<u8>,
    names: Vec<&'static str>,
    triangles: Vec<[u32; 3]>,
    grid: HashMap<IVec3, Vec<u32>>,
    large: Vec<u32>,
}

pub fn step_name(material: &str) -> &'static str {
    match material.to_ascii_lowercase().as_str() {
        "wood_crate" | "woodcrate" => "Wood_Crate",
        "wood_solid" => "Wood_Solid",
        "wood_box" | "woodbox" => "WoodBox",
        "wood_panel" => "Wood_Panel",
        s if s.contains("wood") => "Wood",
        "metalgrate" | "metal_grate" | "grate" => "MetalGrate",
        "metalvent" | "vent" => "MetalVent",
        "metalvehicle" | "vehicle" => "MetalVehicle",
        "metalbarrel" | "metal_barrel" => "MetalBarrel",
        "chainlink" => "ChainLink",
        s if s.contains("metal") => "SolidMetal",
        "dirt" | "soil" => "Dirt",
        "drywall" | "plaster" => "Drywall",
        "tile" | "ceramictile" => "Tile",
        "gravel" | "rock" => "Gravel",
        "sand" | "sandloose" => "Sand",
        "grass" => "Grass",
        "mud" => "Mud",
        "glass" => "Glass",
        "carpet" | "cloth" => "Carpet",
        "cardboard" => "Cardboard",
        "rubber" => "Rubber",
        s if s.contains("plastic") => "Plastic_Box",
        _ => "Concrete",
    }
}

impl Surfaces {
    pub fn build(
        vertices: &[Vertex],
        indices: &[u32],
        materials: Vec<u8>,
        names: Vec<&'static str>,
    ) -> Self {
        let mut map = Self {
            positions: vertices.iter().map(|v| Vec3::from(v.xyz)).collect(),
            triangles: indices.as_chunks::<3>().0.to_vec(),
            names,
            materials,
            ..Default::default()
        };
        for (i, tri) in map.triangles.iter().enumerate() {
            let [a, b, c] = tri.map(|j| map.positions[j as usize]);
            let lo = cell(a.min(b).min(c));
            let hi = cell(a.max(b).max(c));
            let size = hi - lo + IVec3::ONE;
            if size.x * size.y * size.z > 512 {
                map.large.push(i as u32);
                continue;
            }
            for z in lo.z..=hi.z {
                for y in lo.y..=hi.y {
                    for x in lo.x..=hi.x {
                        map.grid
                            .entry(IVec3::new(x, y, z))
                            .or_default()
                            .push(i as u32);
                    }
                }
            }
        }
        map
    }

    /// Visit each potentially intersecting triangle once, including oversized
    /// faces that are stored separately from the cell index.
    pub fn triangles_in(&self, lo: Vec3, hi: Vec3, mut visit: impl FnMut([Vec3; 3])) {
        let start = cell(lo);
        let end = cell(hi);
        let mut ids = self.large.clone();
        for z in start.z..=end.z {
            for y in start.y..=end.y {
                for x in start.x..=end.x {
                    if let Some(bucket) = self.grid.get(&IVec3::new(x, y, z)) {
                        ids.extend_from_slice(bucket);
                    }
                }
            }
        }
        ids.sort_unstable();
        ids.dedup();
        for id in ids {
            let tri = self.triangles[id as usize].map(|i| self.positions[i as usize]);
            let [a, b, c] = tri;
            if a.min(b).min(c).cmple(hi).all() && a.max(b).max(c).cmpge(lo).all() {
                visit(tri);
            }
        }
    }

    pub fn ground(&self, feet: Vec3) -> &'static str {
        self.cast(feet + Vec3::Z * 6., -Vec3::Z, 28.)
            .map_or("Concrete", |hit| hit.material)
    }

    /// Nearest visible face along a unit direction. Walk only grid cells
    /// crossed by the ray, including negative coordinates and parallel axes.
    pub fn cast(&self, origin: Vec3, dir: Vec3, limit: f32) -> Option<Hit> {
        if !dir.is_normalized() || !origin.is_finite() {
            return None;
        }
        let mut best = limit;
        let mut result = None;
        let mut at = cell(origin);
        let step = dir.signum().as_ivec3();
        let stride = Vec3::splat(CELL) / dir.abs();
        let boundary = (at + step.max(IVec3::ZERO)).as_vec3() * CELL;
        let mut next = (boundary - origin) / dir;
        for i in 0..3 {
            if dir[i] == 0. {
                next[i] = f32::INFINITY;
            }
        }
        let mut large = self.large.iter();
        loop {
            let ids = self.grid.get(&at).into_iter().flatten();
            for &idx in large.by_ref().chain(ids) {
                let tri = self.triangles[idx as usize];
                let [a, b, c] = tri.map(|i| self.positions[i as usize]);
                let (u, v, q) = (b - a, c - a, origin - a);
                let h = dir.cross(v);
                let det = u.dot(h);
                if det.abs() < 1e-6 {
                    continue;
                }
                let s = q.dot(h) / det;
                if !(0. ..=1.).contains(&s) {
                    continue;
                }
                let k = q.cross(u);
                let t = dir.dot(k) / det;
                if t < 0. || s + t > 1. {
                    continue;
                }
                let dist = v.dot(k) / det;
                if dist >= 0. && dist < best {
                    best = dist;
                    result = Some(Hit {
                        pos: origin + dir * dist,
                        normal: u.cross(v).normalize() * det.signum(),
                        material: self.names[self.materials[tri[0] as usize] as usize],
                    });
                }
            }
            let axis = if next.x <= next.y && next.x <= next.z {
                0
            } else if next.y <= next.z {
                1
            } else {
                2
            };
            if next[axis] >= best {
                break;
            }
            next[axis] += stride[axis];
            at[axis] += step[axis];
        }
        result
    }
}

#[derive(Clone, Copy)]
pub struct Hit {
    pub pos: Vec3,
    pub normal: Vec3,
    pub material: &'static str,
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn closest_surface_below_feet_on_stacked_floors() {
        let mut vertices = Vec::new();
        for z in [-9., 1., 40.] {
            for xy in [[-15., -15.], [15., -15.], [0., 15.]] {
                vertices.push(Vertex {
                    xyz: [xy[0], xy[1], z],
                    ..bytemuck::Zeroable::zeroed()
                });
            }
        }
        let m = Surfaces::build(
            &vertices,
            &(0..9).collect::<Vec<_>>(),
            vec![0, 0, 0, 1, 1, 1, 2, 2, 2],
            vec!["Sand", "Wood", "Tile"],
        );
        let hit = m.cast(Vec3::new(-1., -1., -100.), Vec3::Z, 200.).unwrap();
        assert_eq!(hit.normal, -Vec3::Z);
        assert_eq!(hit.pos.z, -9.);
        assert!(m.cast(Vec3::ZERO, Vec3::X, 50.).is_none());
        assert_eq!(m.ground(Vec3::ZERO), "Wood");
        assert_eq!(m.ground(-Vec3::Z * 9.), "Sand");
        assert_eq!(m.ground(Vec3::X * 90.), "Concrete");
    }
}
