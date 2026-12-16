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

    pub fn ground(&self, feet: Vec3) -> &'static str {
        let p = feet + Vec3::Z * 6.;
        let lo = cell(feet - Vec3::Z * 22.);
        let hi = cell(p);
        let mut best = 28.;
        let mut surface = "Concrete";
        let nearby = (lo.z..=hi.z)
            .filter_map(|z| self.grid.get(&IVec3::new(lo.x, lo.y, z)))
            .flatten();
        for &idx in nearby.chain(&self.large) {
            let tri = self.triangles[idx as usize];
            let [a, b, c] = tri.map(|i| self.positions[i as usize]);
            let (u, v, q) = (b - a, c - a, p - a);
            let area = u.truncate().perp_dot(v.truncate());
            if area.abs() < 1e-5 {
                continue;
            }
            let s = q.truncate().perp_dot(v.truncate()) / area;
            let t = u.truncate().perp_dot(q.truncate()) / area;
            if s < 0. || t < 0. || s + t > 1. {
                continue;
            }
            let below = q.z - s * u.z - t * v.z;
            if below >= 0. && below < best {
                best = below;
                surface = self.names[self.materials[tri[0] as usize] as usize];
            }
        }
        surface
    }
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
        assert_eq!(m.ground(Vec3::ZERO), "Wood");
        assert_eq!(m.ground(-Vec3::Z * 9.), "Sand");
        assert_eq!(m.ground(Vec3::X * 90.), "Concrete");
    }
}
