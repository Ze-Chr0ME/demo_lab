//! Dust II stores the distant skyline in a separate, miniature world.
//! It has its own baked lighting and must never affect footsteps or shadows.
use super::{Archive, Lightmap, Vertex, World, array};
use anyhow::{Context, Result, ensure};
use glam::Vec3;
use heatel::{DirSource, Vpk, kv3::Value, texture::PixelFormat};
use std::{collections::HashSet, path::Path};

const ROOT: &str = "maps/prefabs/de_dust2/de_dust2_skybox";

pub struct Skybox {
    pub start: i32,
    pub count: i32,
    pub indirect: Lightmap,
    pub sun: Lightmap,
}

fn camera(root: &Value) -> Result<(Vec3, f32)> {
    let v = array(root, "m_entityKeyValues")
        .iter()
        .filter_map(|e| e.get("keyValues3Data")?.get("values"))
        .find(|v| v.get("classname").and_then(Value::as_str) == Some("sky_camera"))
        .context("Missing sky_camera")?;
    let origin = v
        .get("origin")
        .and_then(Value::as_str)
        .context("Missing sky origin")?;
    let xyz = origin
        .split_whitespace()
        .map(str::parse::<f32>)
        .collect::<Result<Vec<_>, _>>()?;
    let scale = v
        .get("scale")
        .and_then(Value::as_f64)
        .context("Missing sky scale")? as f32;
    ensure!(
        xyz.len() == 3 && scale.is_finite() && scale > 0.,
        "Invalid sky camera"
    );
    Ok((Vec3::from_slice(&xyz), scale))
}

impl Skybox {
    pub(super) fn load(
        dir: &Path,
        vertices: &mut Vec<Vertex>,
        indices: &mut Vec<u32>,
        textures: &mut Vec<String>,
        details: &mut HashSet<usize>,
    ) -> Result<Self> {
        let src = DirSource::new(dir);
        let a = Archive {
            map: Vpk::open(&src, &format!("{ROOT}.vpk"))?,
            pak: Vpk::open(&src, "pak01_dir.vpk")?,
            src,
        };
        let (origin, scale) = camera(&a.kv(&format!("{ROOT}/entities/default_ents.vents"))?)?;
        let indirect = a.light(ROOT, "irradiance", PixelFormat::Bc6h)?;
        let sun = a.light(ROOT, "direct_light_shadows", PixelFormat::Bc4)?;
        let world = a.kv(&format!("{ROOT}/world.vwrld"))?;
        let node = a.kv(&format!("{ROOT}/worldnodes/node000.vwnod"))?;
        let mesh = World::decode_mesh(&a, &world, &node, textures.clone())?;
        let start = indices.len() as i32;
        let count = mesh.indices.len() as i32;
        let base = vertices.len() as u32;
        indices.extend(mesh.indices.into_iter().map(|i| base + i));
        vertices.extend(mesh.vertices.into_iter().map(|mut v| {
            v.xyz = ((Vec3::from(v.xyz) - origin) * scale).into();
            v
        }));
        details.extend(mesh.details);
        *textures = mesh.textures;
        eprintln!("Skybox: {} triangles, scale {scale}", count / 3);
        Ok(Self {
            start,
            count,
            indirect,
            sun,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sky_camera_uses_string_origin_and_positive_scale() {
        let read = |scale| {
            let text = format!(
                r#"{{ m_entityKeyValues = [
                {{ keyValues3Data = {{ values = {{ classname = "env_sky" }} }} }},
                {{ keyValues3Data = {{ values = {{
                    classname = "sky_camera" origin = "-8 -308 202" scale = {scale}
                }} }} }}
            ] }}"#
            );
            camera(&heatel::kv3::parse_text(text.as_bytes()).unwrap().root)
        };
        assert_eq!(read(16).unwrap(), (Vec3::new(-8., -308., 202.), 16.));
        assert!(read(0).is_err());
    }
}
