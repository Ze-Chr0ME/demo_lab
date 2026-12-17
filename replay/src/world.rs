mod cache;
mod skybox;
pub use skybox::Skybox;
pub(crate) mod probes;
use anyhow::{Context, Result, ensure};
use glam::{Mat4, Vec3, Vec4};
use heatel::{
    DirSource, Model, Resource, Texture, Vpk, kv3::Value, material::Material, texture::PixelFormat,
};
use rayon::prelude::*;
use std::{collections::HashMap, path::Path, time::Instant};

pub const SIDE: usize = 512;
pub const MAP: &str = "maps/de_dust2.vpk";

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
pub struct Vertex {
    pub xyz: [f32; 3],
    pub uv: [f32; 2],
    pub light: [u16; 2],
    pub tint: [u8; 4],
    pub layer: f32,
    pub detail: f32,
    /// Vertex-painted second layer: layer + 1 (0 = none), blend modulation
    /// layer + 1, paint weight and blend softness (both 0-65535).
    pub blend: [u16; 4],
}
pub struct Batch {
    pub center: Vec3,
    pub radius: f32,
    pub start: i32,
    pub count: i32,
}
pub struct World {
    pub surfaces: crate::surfaces::Surfaces,
    pub smoke: crate::smoke::Material,
    pub models:crate::models::Assets,
    pub vertices: Vec<Vertex>,
    pub indices: Vec<u32>,
    pub batches: Vec<Batch>,
    pub lighting: Lighting,
    pub probes: Option<probes::Atlas>,
    pub colors: Vec<Vec<u8>>,
    pub indirect: Lightmap,
    pub sun: Lightmap,
    /// Dust II's sky: a BC6H cube map, level 0, six faces back to back (None if unreadable).
    pub sky: Option<Lightmap>,
    pub particles: [Option<ParticleSheet>; 6],
    pub skybox: Option<Skybox>,
}

/// Keep frames grouped by sequence. Valve trims and packs them irregularly,
/// so sampling outside the cropped rectangle can pick up an unrelated frame.
pub struct ParticleSheet {
    pub image: Lightmap,
    pub format: PixelFormat,
    pub sequences: Vec<Vec<ParticleFrame>>,
}
#[derive(Clone, Copy)]
pub struct ParticleFrame {
    pub uv: [f32; 4],
    pub bounds: [f32; 4],
}
impl ParticleSheet {
    fn load_all(a: &Archive) -> [Option<Self>; 6] {
        // Order matches the samplers in render::Sprites.
        [
            "inferno_fx/molotov_groundfire_main_center",
            "inferno_fx/incendiary_groundfire_main_center",
            "explosions_fx/explosion_hegrenade_smoke_core",
            "explosions_fx/explosion_hegrenade_embers",
            "inferno_fx/incen_explosion_child_sprays",
            "explosions_fx/explosion_hegrenade",
        ].map(|name| Self::load(a, name).map_err(|e| eprintln!("Particle fallback for {name}: {e:#}")).ok())
    }

    fn load(a: &Archive, name: &str) -> Result<Self> {
        let effect = a.kv(&format!("particles/{name}.vpcf"))?;
        let renderer = array(&effect, "m_Renderers").first().context("Missing particle renderer")?;
        let path = array(renderer, "m_vecTexturesInput").first()
            .and_then(|v| v.get("m_hTexture")).and_then(Value::as_str)
            .context("Missing particle texture")?;
        let tex = a.texture(path)?;
        let sequences = if let Some(sheet) = tex.sheet() {
            sheet.sequences.iter().filter(|s| !s.frames.is_empty()).map(|s| {
                s.frames.iter().map(|f| ParticleFrame { uv: f.uncropped, bounds: f.cropped }).collect()
            }).collect::<Vec<_>>()
        } else {
            let full = [0., 0., 1., 1.];
            vec![vec![ParticleFrame { uv: full, bounds: full }]]
        };
        ensure!(!sequences.is_empty(), "Empty particle sheet");
        let format = tex.format();
        ensure!(matches!(format, PixelFormat::Bc1 | PixelFormat::Bc3 | PixelFormat::Bc6h | PixelFormat::Bc7),
            "Unsupported particle format {format:?}");
        let image = Lightmap { w: tex.width() as i32, h: tex.height() as i32, data: tex.mips()[0].clone() };
        Ok(Self { image, format, sequences })
    }
}
#[derive(Debug)]
pub struct Lighting {
    pub exposure: f32,
    pub white: f32,
    /// Hable curve: shoulder, linear strength, linear angle, toe strength, toe numerator, toe denominator.
    pub curve: [f32; 6],
    pub fog: [f32; 4],
    pub sunlight: Vec3,
    /// Two downlights with baked visibility in the G/B shadow channels.
    /// Each pair packs (position, range) and (linear intensity, edge softness).
    pub lamps: [[f32; 4]; 4],
    pub sky_gain: f32,
    pub correction: Option<(i32, Vec<u8>)>,
}
impl Lighting {
    fn correction(post: &Value) -> Option<(i32, Vec<u8>)> {
        if !post.get("m_bHasColorCorrection")?.as_bool()? {
            return None;
        }
        let dim = post.get("m_nColorCorrectionVolumeDim")?.as_u64()?;
        let data = post.get("m_colorCorrectionVolumeData")?.as_blob()?;
        if !(2..=128).contains(&dim) || data.len() != 4 * (dim as usize).pow(3) {
            return None;
        }
        Some((dim as i32, data.to_vec()))
    }

    fn read(archive: &Archive, entities: Option<&Value>) -> Self {
        let mut settings = Self {
            exposure: 1., white: 1.65, curve: [0., 0.0009, 0.0009, 1., 1., 1.], fog: [512., 9000., 1.3, 0.5],
            sunlight: Vec3::new(2.5, 1.84, 1.29),
            lamps: [[0.; 4]; 4], sky_gain: 1., correction: None,
        };
        let Some(root) = entities else { return settings };
        let number = |v: &Value, k: &str, fallback| {
            v.get(k).and_then(Value::as_f64).map_or(fallback, |x| x as f32)
        };
        for e in array(root, "m_entityKeyValues") {
            let Some(v) = e.get("keyValues3Data").and_then(|d| d.get("values")) else { continue };
            if v.get("StartDisabled").and_then(Value::as_bool) == Some(true) { continue }
            match v.get("classname").and_then(Value::as_str) {
                Some("light_environment") => {
                    let color = vec3(v, "color", Vec3::new(255., 222., 189.)) / 255.;
                    settings.sunlight = color.powf(2.2) * number(v, "brightness", 2.5)
                        * number(v, "brightnessscale", 1.);
                }
                Some("light_barn") if v.get("enabled").and_then(Value::as_bool) != Some(false) => {
                    let i = match v.get("bakedshadowindex").and_then(Value::as_str) {
                        Some("1") => 0,
                        Some("2") => 2,
                        _ => continue, // Static lamps are already in irradiance.
                    };
                    let pos = vec3(v, "origin", Vec3::ZERO);
                    let color = vec3(v, "color", Vec3::splat(255.)) / 255.;
                    // Brightness is logarithmic. The reference wall and floor give
                    // a fitted intensity of about 110,000 at the first lamp's 3.15 stops.
                    let power = number(v, "brightness", 0.).exp2() * number(v, "brightnessscale", 1.)
                        * 128_f32.powi(2) * 0.76;
                    settings.lamps[i] = pos.extend(number(v, "range", 0.)).to_array();
                    settings.lamps[i + 1] = (color.powf(2.2) * power)
                        .extend(number(v, "soft_x", 0.33)).to_array();
                }
                Some("post_processing_volume") if v.get("master").and_then(Value::as_bool) == Some(true) => {
                    // Fixed geometric mean avoids adapting to unrelated frames when seeking.
                    if v.get("enableexposure").and_then(Value::as_bool) == Some(true) {
                        settings.exposure = (number(v,"minexposure",1.) * number(v,"maxexposure",1.)).sqrt();
                    }
                    if let Some(path) = v.get("postprocessing").and_then(Value::as_str)
                        && let Ok(post) = archive.kv(path) {
                        settings.correction = Self::correction(&post);
                        if post.get("m_bHasTonemapParams").and_then(Value::as_bool) == Some(true)
                            && let Some(tone) = post.get("m_toneMapParams") {
                            settings.exposure *= number(tone,"m_flExposureBias",0.).exp2();
                            settings.white = number(tone,"m_flWhitePoint",settings.white).max(0.01);
                            for (dst, key) in settings.curve.iter_mut().zip(["m_flShoulderStrength",
                                "m_flLinearStrength","m_flLinearAngle","m_flToeStrength","m_flToeNum","m_flToeDenom"]) {
                                *dst = number(tone, key, *dst);
                            }
                        }
                    }
                }
                Some("env_cubemap_fog") => {
                    for (dst,key) in settings.fog.iter_mut().zip(["cubemapfogstartdistance",
                        "cubemapfogenddistance","cubemapfogfalloffexponent","cubemapfogmaxopacity"]) {
                        *dst = number(v,key,*dst);
                    }
                }
                _ => {}
            }
        }
        // Scene-referred scale between the baked lightmaps and CS2's exposure,
        // measured against CS2 frames of the same cameras (shadowed and sunlit
        // surfaces agree on it). Dust II's curve is nearly linear (x / white).
        settings.exposure *= 1.51;
        settings
    }
}
pub struct Lightmap {
    pub w: i32,
    pub h: i32,
    pub data: Vec<u8>,
}
pub(crate) struct Archive {
    pub src: DirSource,
    map: Vpk,
    pub pak: Vpk,
}
impl Archive {
    pub fn kv(&self,name:&str)->Result<Value>{
        let b=self.read(name)?;
        Ok(Resource::parse(&b)?.data().context("Missing DATA block")??)
    }
    pub fn read(&self, name: &str) -> Result<Vec<u8>> {
        Ok(heatel::read_from(
            &self.src,
            &[&self.map, &self.pak],
            &format!("{name}_c"),
        )?)
    }
    /// Reads level 0 of a BC6H cube map (heatel only reads 2D textures).
    fn cube(&self, name: &str) -> Result<Lightmap> {
        let (w, h, format, faces, data) = level0(&self.read(name)?)?;
        ensure!(format == 19 && faces == 6, "Unexpected sky format {format}");
        Ok(Lightmap { w: w as i32, h: h as i32, data })
    }
    fn texture(&self, name: &str) -> Result<Texture> {
        let mut bytes = self.read(name)?;
        // A one-slice array has the same mip layout as a 2D texture. Only
        // normalize the in-memory header for heatel, never edit the package.
        let res = Resource::parse(&bytes)?;
        let block = *res
            .blocks()
            .iter()
            .find(|b| b.kind == *b"DATA")
            .context("Missing texture header")?;
        let i = block.offset as usize;
        ensure!(
            block.size >= 40 && bytes[i + 24..i + 26] == [1, 0],
            "Expected one texture slice"
        );
        bytes[i + 2] &= !64;

        // CS2 reports only the 12-byte compressed-mip header in the extra
        // size. heatel expects that size to include the adjacent u32 table.
        let end = i + block.size as usize;
        let u32_at =
            |b: &[u8], i: usize| u32::from_le_bytes(b[i..i + 4].try_into().unwrap()) as usize;
        let start = i + 32 + u32_at(&bytes, i + 32);
        for j in 0..u32_at(&bytes, i + 36) {
            let entry = start + j * 12;
            ensure!(entry + 12 <= end, "Invalid texture extras");
            if u32_at(&bytes, entry) == 4 && u32_at(&bytes, entry + 8) == 12 {
                let header = entry + 4 + u32_at(&bytes, entry + 4);
                ensure!(header + 12 <= end, "Missing mip table");
                let size = 12 + 4 * u32_at(&bytes, header + 8);
                ensure!(header + size <= end, "Invalid mip count");
                bytes[entry + 8..entry + 12].copy_from_slice(&(size as u32).to_le_bytes());
            }
        }
        Ok(Texture::parse(&bytes)?)
    }
    fn light(&self, root: &str, name: &str, fmt: PixelFormat) -> Result<Lightmap> {
        let tex = self.texture(&format!("{root}/lightmaps/{name}.vtex"))?;
        ensure!(tex.format() == fmt, "Unexpected {name} encoding");
        // Full resolution: half-size irradiance bleeds light into corners and
        // flattens the contact shadows CS2 shows.
        let mip = if tex.width() > 8192 && tex.mips().len() > 1 { 1 } else { 0 };
        Ok(Lightmap {
            w: (tex.width() >> mip) as i32,
            h: (tex.height() >> mip) as i32,
            data: tex.mips()[mip].clone(),
        })
    }
    fn color(&self, name: &str) -> Result<Vec<u8>> {
        let tex = self.texture(name)?;
        let mut level = 0;
        while level + 1 < tex.mips().len() && (tex.width().max(tex.height()) >> level) > SIDE as u32
        {
            level += 1
        }
        let (w, h) = (
            ((tex.width() >> level) as usize).max(1),
            ((tex.height() >> level) as usize).max(1),
        );
        use texture2ddecoder as bc;
        let rgba = match tex.format() {
            PixelFormat::Rgba8 => tex.mips()[level].clone(),
            fmt => {
                let decode = match fmt {
                    PixelFormat::Bc1 => bc::decode_bc1,
                    PixelFormat::Bc3 => bc::decode_bc3,
                    PixelFormat::Bc4 => bc::decode_bc4,
                    PixelFormat::Bc5 => bc::decode_bc5,
                    PixelFormat::Bc7 => bc::decode_bc7,
                    _ => anyhow::bail!("Unsupported color format {fmt:?}"),
                };
                let mut pixels = vec![0; w * h];
                decode(&tex.mips()[level], w, h, &mut pixels).map_err(anyhow::Error::msg)?;
                let mut bytes = bytemuck::cast_slice::<u32, u8>(&pixels).to_vec();
                for p in bytes.as_chunks_mut::<4>().0 {
                    p.swap(0, 2)
                }
                bytes
            }
        };
        if (w, h) == (SIDE, SIDE) {
            return Ok(rgba);
        }
        let mut out = vec![0; SIDE * SIDE * 4];
        for (i, p) in out.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            let b = ((i / SIDE * h / SIDE) * w + i % SIDE * w / SIDE) * 4;
            p.copy_from_slice(&rgba[b..b + 4]);
        }
        Ok(out)
    }
}
/// Level 0 of a vtex: width, height, VTEX format id, faces or depth, bytes. Reads the
/// compressed-mip table that heatel refuses (its size field covers only the table header).
pub fn level0(bytes: &[u8]) -> Result<(usize, usize, u8, usize, Vec<u8>)> {
    let res = Resource::parse(bytes)?;
    let data = res.block(b"DATA").context("No texture header")?;
    let u16_at = |i: usize| u16::from_le_bytes([data[i], data[i + 1]]);
    let u32_at = |i: usize| u32::from_le_bytes(data[i..i + 4].try_into().unwrap());
    ensure!(u16_at(0) == 1, "Unknown texture version");
    let volume = u16_at(2) & 0x20 != 0;
    let faces = if volume {
        u16_at(24) as usize
    } else if u16_at(2) & 0x10 != 0 { 6 } else { 1 };
    let (w, h) = (u16_at(20) as usize, u16_at(22) as usize);
    let (format, mips) = (data[26], data[27] as usize);
    let block = match format {
        1 => 8,
        2 | 19 | 20 => 16,
        4 | 28 => 0,
        f => anyhow::bail!("Unsupported texture format {f}"),
    };
    let level_size = |l: usize| {
        let (lw, lh) = ((w >> l).max(1), (h >> l).max(1));
        let slices = if volume { (faces >> l).max(1) } else { faces };
        slices * if block == 0 { lw * lh * 4 } else { lw.div_ceil(4) * lh.div_ceil(4) * block }
    };
    ensure!(mips >= 1, "No texture levels");
    let (list, count) = (32 + u32_at(32) as usize, u32_at(36) as usize);
    let mut stored: Vec<usize> = (0..mips).map(level_size).collect();
    let mut lz4 = false;
    for e in 0..count {
        let at = list + e * 12;
        let (kind, off) = (u32_at(at), u32_at(at + 4) as usize);
        if kind == 4 {
            // The entry's size covers its 12-byte header; the per-level sizes follow it.
            let p = data.get(at + 4 + off..).context("Mip table")?;
            let rd = |i: usize| p.get(i..i + 4).map_or(0, |b| u32::from_le_bytes(b.try_into().unwrap()));
            lz4 = rd(0) == 1;
            for (l, s) in stored.iter_mut().enumerate().take(mips.min(rd(8) as usize)) {
                *s = rd(12 + 4 * l) as usize;
            }
        }
    }
    let raw = res.trailing();
    let skip: usize = stored[1..].iter().sum();
    let part = raw.get(skip..skip + stored[0]).context("Texture data truncated")?;
    let full = level_size(0);
    let level = if part.len() >= full {
        part[..full].to_vec()
    } else {
        ensure!(lz4, "Level compressed without LZ4");
        let mut out = vec![0; full];
        lz4_flex::block::decompress_into(part, &mut out).map_err(|e| anyhow::anyhow!("{e}"))?;
        out
    };
    Ok((w, h, format, faces, level))
}
/// Level 0 of a 2D vtex as RGBA8.
pub fn rgba(bytes: &[u8]) -> Result<(usize, usize, Vec<u8>)> {
    let (w, h, format, _, mut data) = level0(bytes)?;
    use texture2ddecoder as bc;
    if format == 4 {
        return Ok((w, h, data));
    }
    if format == 28 {
        // BGRA8888
        for p in data.as_chunks_mut::<4>().0 {
            p.swap(0, 2)
        }
        return Ok((w, h, data));
    }
    let decode = match format {
        1 => bc::decode_bc1,
        2 => bc::decode_bc3,
        20 => bc::decode_bc7,
        f => anyhow::bail!("Unsupported color format {f}"),
    };
    let mut px = vec![0u32; w * h];
    decode(&data, w, h, &mut px).map_err(anyhow::Error::msg)?;
    let mut out = bytemuck::cast_slice::<u32, u8>(&px).to_vec();
    for p in out.as_chunks_mut::<4>().0 {
        p.swap(0, 2)
    }
    Ok((w, h, out))
}
pub(crate) fn array<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    v.get(k).and_then(Value::as_array).unwrap_or_default()
}
fn vec3(v: &Value, k: &str, default: Vec3) -> Vec3 {
    let a = array(v, k);
    if a.len() < 3 {
        return default;
    }
    Vec3::from_array(std::array::from_fn(|i| {
        a[i].as_f64().unwrap_or_default() as f32
    }))
}
fn transform(v: Option<&Value>) -> Mat4 {
    let Some(rows) = v.and_then(Value::as_array) else {
        return Mat4::IDENTITY;
    };
    // Aggregate fragments use a flat row-major 3x4 matrix. Standalone
    // scene objects store the same transform as three nested rows.
    let mut m = Mat4::IDENTITY;
    for i in 0..3 {
        let row = if rows.len() == 12 {
            &rows[i * 4..i * 4 + 4]
        } else if let Some(row) = rows.get(i).and_then(Value::as_array).filter(|r| r.len() == 4) {
            row
        } else {
            return Mat4::IDENTITY;
        };
        *m.col_mut(i) = Vec4::from_array(std::array::from_fn(|j| {
            row[j].as_f64().unwrap_or_default() as f32
        }));
    }
    m.transpose()
}
struct Placement {
    matrix: Mat4,
    tint: Vec3,
    draw: Option<usize>,
}
fn placements(root: &Value) -> HashMap<String, Vec<Placement>> {
    let mut models = HashMap::<String, Vec<Placement>>::new();
    for obj in array(root, "m_sceneObjects")
        .iter()
        .chain(array(root, "m_aggregateSceneObjects"))
    {
        let Some(name) = obj
            .get("m_renderableModel")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let group = models.entry(name.to_string()).or_default();
        let fragments = array(obj, "m_aggregateMeshes");
        if fragments.is_empty() {
            let tint = vec3(obj, "m_vTintColor", Vec3::ONE);
            group.push(Placement {
                matrix: transform(obj.get("m_vTransform")),
                tint: if tint == Vec3::ZERO { Vec3::ONE } else { tint },
                draw: None,
            });
        } else {
            let mut transforms = array(obj, "m_fragmentTransforms").iter();
            for f in fragments {
                let matrix = if f.get("m_bHasTransform").and_then(Value::as_bool) == Some(true) {
                    transform(transforms.next())
                } else {
                    Mat4::IDENTITY
                };
                let draw = f
                    .get("m_nDrawCallIndex")
                    .and_then(Value::as_u64)
                    .map(|d| d as usize);
                group.push(Placement {
                    matrix,
                    tint: vec3(f, "m_vTintColor", Vec3::splat(255.)) / 255.,
                    draw,
                });
            }
        }
    }
    models
}
pub(crate) struct Surface {
    pub layer: f32,
    tint: Vec3,
    alpha: bool,
    step: &'static str,
    detail: f32,
    /// Second layer, blend modulation layer (-1 = none) and softness.
    layer2: f32,
    modulation: f32,
    softness: f32,
}
pub(crate) fn surface(archive: &Archive, path: &str, textures: &mut Vec<String>, map: bool) -> Result<Option<Surface>> {
    if path.starts_with("materials/tools/")
        || path.contains("blocklight")
        || path.contains("nodraw")
    {
        return Ok(None);
    }
    let b = archive.read(path)?;
    let v = Resource::parse(&b)?.data().context("Missing material")??;
    let m = Material::from_vmat(path, &v)?;
    // Atmospheric particle cards and light shafts only make sense with
    // Source's depth-fading pass. Drawing them opaque would obscure the match.
    if m.shader == "csgo_effects.vfx"
        || (m.shader == "csgo_unlitgeneric.vfx" && m.int("F_BLEND_MODE") == 4)
        || m.shader.contains("sky")
        || m.shader.contains("decal")
        || m.shader.contains("overlay")
        || m.int("F_TRANSLUCENT") != 0
    {
        return Ok(None);
    }
    let Some((_, name)) = m
        .textures
        .iter()
        .find(|(k, _)| k == "g_tColor" || k == "g_tLayer1Color")
    else {
        return Ok(None);
    };
    let layer = textures.iter().position(|p| p == name).unwrap_or_else(|| {
        textures.push(name.clone());
        textures.len() - 1
    });
    let detail = m.textures.iter()
        .find(|(k, _)| matches!(k.as_str(), "g_tLayer1NormalRoughness" | "g_tNormalRoughness" | "g_tNormal"))
        .filter(|(_,name)| map && !name.starts_with("materials/default/"))
        .map_or(-1., |(_, name)| {
            textures.iter().position(|p| p == name).unwrap_or_else(|| {
                textures.push(name.clone());
                textures.len() - 1
            }) as f32
        });
    let mut index = |key: &str| m.textures.iter()
        .find(|(k, _)| k == key)
        .filter(|_| map && m.int("F_LAYERS") > 0)
        .map_or(-1., |(_, name)| {
            textures.iter().position(|p| p == name).unwrap_or_else(|| {
                textures.push(name.clone());
                textures.len() - 1
            }) as f32
        });
    let layer2 = index("g_tLayer2Color");
    let modulation = if layer2 >= 0. { index("g_tBlendModulation") } else { -1. };
    let color = |k| Vec4::from_array(m.vector(k).unwrap_or([1.; 4])).truncate();
    let prop = array(&v,"m_stringAttributes").iter()
        .find(|a| a.get("m_name").and_then(Value::as_str)==Some("PhysicsSurfaceProperties"))
        .and_then(|a| a.get("m_value")?.as_str()).unwrap_or("concrete");
    Ok(Some(Surface {
        step: crate::surfaces::step_name(prop),
        detail,
        layer2,
        modulation,
        softness: m.float("g_flBlendSoftness").unwrap_or(0.1).clamp(0., 1.),
        layer: layer as f32,
        tint: color("g_vColorTint") * color("g_vLayer1Tint"),
        alpha: m.int("F_ALPHA_TEST") != 0 || m.shader.contains("foliage"),
    }))
}

#[derive(Default)]
struct Geometry {
    steps: Vec<u8>,
    names: Vec<&'static str>,
    vertices: Vec<Vertex>,
    // Small spatial batches share one index buffer and one texture array.
    cells: HashMap<(i32, i32), Vec<u32>>,
}
fn source([y, z, x]: [f32; 3]) -> Vec3 {
    Vec3::new(x, y, z)
}
// heatel exposes the UV sets but drops the draw's lighting flag. Dust II
// uses UV1 for material detail on some props, including the mudbrick towers.
// Match MDAT against the selected mesh because a model can also embed other LODs.
fn lightmap_flags(resource: &Resource, mesh: &heatel::model::Mesh) -> Option<Vec<bool>> {
    resource.blocks().iter().filter(|b| &b.kind == b"MDAT").find_map(|block| {
        let data = heatel::kv3::decode(resource.bytes(block)).ok()?.root;
        let calls = array(&data, "m_sceneObjects").iter()
            .flat_map(|obj| array(obj, "m_drawCalls"));
        let mut flags = Vec::new();
        for (i, call) in calls.enumerate() {
            let draw = mesh.primitives.get(i)?;
            if call.get("m_material")?.as_str()? != draw.material
                || call.get("m_nIndexCount")?.as_u64()? != draw.indices.len() as u64
            {
                return None;
            }
            flags.push(call.get("m_bHasBakedLightingFromLightMap")
                .and_then(Value::as_bool).unwrap_or(false));
        }
        (flags.len() == mesh.primitives.len()).then_some(flags)
    })
}

impl Geometry {
    fn add(
        &mut self,
        model: &Model,
        resource: &Resource,
        instances: &[Placement],
        materials: &HashMap<String, Option<Surface>>,
        scale: f32,
    ) {
        for mesh in &model.meshes {
            let flags = lightmap_flags(resource, mesh);
            let mut remap = Vec::<u32>::new();
            for p in instances {
                let draws = if let Some(i) = p.draw {
                    mesh.primitives.get(i..=i).unwrap_or_default()
                } else {
                    &mesh.primitives
                };
                for (offset, draw) in draws.iter().enumerate() {
                    let Some(Some(s)) = materials.get(&draw.material) else {
                        continue;
                    };
                    let material = self.names.iter().position(|&n| n==s.step).unwrap_or_else(|| {
                        self.names.push(s.step);
                        self.names.len()-1
                    }) as u8;
                    let vb = &mesh.vertices[draw.vertices];
                    // CS2 often splits positions and material attributes into two streams.
                    let attrs = if vb.uvs.is_empty() {
                        mesh.vertices.get(draw.vertices + 1).unwrap_or(vb)
                    } else {
                        vb
                    };
                    let Some(uv) = attrs.uvs.first() else {
                        continue;
                    };
                    if uv.len() != vb.positions.len() {
                        continue;
                    }
                    let index = p.draw.unwrap_or(0) + offset;
                    let lm = attrs.uvs.last().filter(|_| {
                        attrs.uvs.len() > 1 && flags.as_ref().is_none_or(|f| f[index])
                    });
                    // Hammer's vertex paint (VertexPaintBlendParams): x blends towards layer 2.
                    let paint = attrs.extra.iter().chain(&vb.extra)
                        .find(|a| a.name == "_TEXCOORD_4" && a.values.len() == vb.positions.len())
                        .filter(|_| s.layer2 >= 0.);
                    let tint =
                        p.tint * s.tint * Vec4::from_array(draw.tint.unwrap_or([1.; 4])).truncate();
                    remap.resize(vb.positions.len(), u32::MAX);
                    let mut lo = usize::MAX;
                    let mut hi = 0;
                    for tri in draw.indices.as_chunks::<3>().0 {
                        let mut out = [0; 3];
                        let mut sum = Vec3::ZERO;
                        for (j, &idx) in tri.iter().enumerate() {
                            let i = idx as usize;
                            if remap[i] == u32::MAX {
                                let pos =
                                    p.matrix.transform_point3(source(vb.positions[i]) / 0.0254);
                                let light = lm.map_or([0, 0], |l| {
                                    l[i].map(|u| (u * scale * 65535.).clamp(1., 65535.) as u16)
                                });
                                let [r, g, b] = (tint * 255.).to_array().map(|x| x as u8);
                                remap[i] = self.vertices.len() as u32;
                                lo = lo.min(i);
                                hi = hi.max(i);
                                self.steps.push(material);
                                self.vertices.push(Vertex {
                                    xyz: pos.into(),
                                    uv: uv[i],
                                    detail: s.detail,
                                    light,
                                    tint: [r, g, b, 255],
                                    layer: if s.alpha { -1. - s.layer } else { s.layer },
                                    blend: paint.map_or([0; 4], |a| [
                                        s.layer2 as u16 + 1,
                                        (s.modulation + 1.) as u16,
                                        (a.values[i][0].clamp(0., 1.) * 65535.) as u16,
                                        (s.softness * 65535.) as u16,
                                    ]),
                                });
                            }
                            out[j] = remap[i];
                            sum += Vec3::from(self.vertices[out[j] as usize].xyz);
                        }
                        let cell = (sum / (3. * 448.)).floor();
                        self.cells
                            .entry((cell.x as i32, cell.y as i32))
                            .or_default()
                            .extend(out);
                    }
                    if lo <= hi {
                        remap[lo..=hi].fill(u32::MAX)
                    }
                }
            }
        }
    }
    fn finish(self) -> (Vec<Vertex>, Vec<u32>, Vec<Batch>) {
        let mut batches = vec![];
        let mut indices = Vec::with_capacity(self.cells.values().map(Vec::len).sum());
        for cell in self.cells.into_values() {
            let mut min = Vec3::splat(f32::MAX);
            let mut max = -min;
            for &i in &cell {
                let v = Vec3::from(self.vertices[i as usize].xyz);
                min = min.min(v);
                max = max.max(v)
            }
            batches.push(Batch {
                center: (min + max) * 0.5,
                radius: min.distance(max) * 0.5,
                start: indices.len() as i32,
                count: cell.len() as i32,
            });
            indices.extend(cell);
        }
        (self.vertices, indices, batches)
    }
}
impl World {
    fn decode_mesh(a: &Archive, world: &Value, node: &Value, mut textures: Vec<String>) -> Result<cache::Mesh> {
        let scale = world
            .get("m_worldLightingInfo")
            .and_then(|v| array(v, "m_vLightmapUvScale").first())
            .and_then(Value::as_f64)
            .unwrap_or(1.) as f32;
        let placements = placements(node);
        let mut geometry = Geometry::default();
        let mut materials = HashMap::new();
        for (name, instances) in placements {
            let bytes = a.read(&name).with_context(|| name.clone())?;
            let resource = Resource::parse(&bytes)?;
            let model = Model::read(&resource)?;
            for mesh in &model.meshes {
                for draw in &mesh.primitives {
                    let path = &draw.material;
                    if !materials.contains_key(path) {
                        let mat = surface(a, path, &mut textures, true).unwrap_or_else(|e| {
                            eprintln!("{path}: {e}");
                            None
                        });
                        materials.insert(path.clone(), mat);
                    }
                }
            }
            geometry.add(&model, &resource, &instances, &materials, scale);
        }
        let steps = std::mem::take(&mut geometry.steps);
        let names = std::mem::take(&mut geometry.names);
        let (vertices, indices, batches) = geometry.finish();
        ensure!(!indices.is_empty(), "No textured Dust II geometry decoded");
        let details: std::collections::HashSet<_> = materials.values().flatten()
            .filter(|s| s.detail >= 0.).map(|s| s.detail as usize).collect();
        Ok(cache::Mesh { vertices, indices, batches, steps, names, textures, details })
    }
    pub fn load(dir: &Path) -> Result<Self> {
        let now = Instant::now();
        let src = DirSource::new(dir);
        let a = Archive {
            map: Vpk::open(&src, MAP)?,
            pak: Vpk::open(&src, "pak01_dir.vpk")?,
            src,
        };
        let data = |ext: &str| -> Result<Value> {
            let e = a
                .map
                .entries()
                .find(|e| e.ext() == ext)
                .context("Missing Dust II world")?;
            Ok(Resource::parse(&a.map.read(&a.src, e)?)?
                .data()
                .context("Missing world data")??)
        };
        let cache = cache::Cache::new(dir);
        let (mesh, save) = match cache.as_ref().and_then(|c| c.read().ok()) {
            Some(m) => {
                eprintln!("Map geometry cache loaded in {:.2?}", now.elapsed());
                (m, false)
            }
            None => (Self::decode_mesh(&a, &data("vwrld_c")?, &data("vwnod_c")?, Vec::new())?, true),
        };
        // Build the surface index independently of the models. On first load
        // overlap compression with both and avoid cloning the large buffers.
        let mut textures = mesh.textures.clone();
        let ((surfaces, models), ()) = rayon::join(
            || rayon::join(
                || crate::surfaces::Surfaces::build(&mesh.vertices, &mesh.indices, mesh.steps.clone(), mesh.names.clone()),
                || crate::models::Assets::load(&a, &mut textures),
            ),
            || {
                if save && let Some(cache) = cache && let Err(e) = cache.write(&mesh) {
                    eprintln!("Map cache unavailable: {e:#}");
                }
            },
        );
        let models = models?;
        let cache::Mesh { mut vertices, mut indices, batches, mut details, .. } = mesh;
        let skybox = Skybox::load(dir, &mut vertices, &mut indices, &mut textures, &mut details)
            .map_err(|e| eprintln!("Using sky texture alone: {e:#}")).ok();
        let indirect = a.light("maps/de_dust2", "irradiance", PixelFormat::Bc6h)?;
        let sun = a.light("maps/de_dust2", "direct_light_shadows", PixelFormat::Bc7)?;
        let entities = data("vents_c").ok();
        let mut lighting = Lighting::read(&a, entities.as_ref());
        let probes = entities.as_ref().and_then(|root| {
            probes::Atlas::read(&a, root)
                .map_err(|e| eprintln!("Using fallback model lighting: {e:#}")).ok()
        });
        let sky = a
            .kv("materials/skybox/sky_de_dust2.vmat")
            .ok()
            .and_then(|m| {
                let bias: f32 = array(&m, "m_floatParams").iter()
                    .filter(|p| matches!(p.get("m_name").and_then(Value::as_str),
                        Some("g_flBrightnessExposureBias" | "g_flRenderOnlyExposureBias")))
                    .filter_map(|p| p.get("m_flValue")?.as_f64().map(|x| x as f32))
                    .sum();
                lighting.sky_gain = bias.exp2();
                array(&m, "m_textureParams")
                    .iter()
                    .find(|p| p.get("m_name").and_then(Value::as_str) == Some("g_tSkyTexture"))
                    .and_then(|p| p.get("m_pValue")?.as_str().map(str::to_owned))
            })
            .and_then(|path| a.cube(&path).map_err(|e| eprintln!("Sky: {e:#}")).ok());
        eprintln!("Exposure {:.3}, sky gain {:.3}, LUT {}³, {} normal maps",
            lighting.exposure, lighting.sky_gain, lighting.correction.as_ref().map_or(0, |c| c.0), details.len());
        let colors = textures
            .par_iter()
            .enumerate()
            .map(|(i,n)| match a.color(n) {
                Err(_) if details.contains(&i) => Ok([128,128,255,255].repeat(SIDE*SIDE)),
                result => result.with_context(|| n.clone()),
            })
            .collect::<Result<Vec<_>>>()?;
        eprintln!(
            "{} vertices, {} triangles, {} batches, {} textures, {} lightmapped vertices in {:.2?}",
            vertices.len(),
            indices.len() / 3,
            batches.len(),
            colors.len(),
            vertices.iter().filter(|v| v.light[0] != 0).count(),
            now.elapsed()
        );
        Ok(Self {
            particles: ParticleSheet::load_all(&a),
            models,
            smoke: crate::smoke::Material::load(&a),
            surfaces,
            vertices,
            indices,
            batches,
            colors,
            lighting,
            probes,
            indirect,
            sun,
            sky,
            skybox,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "Set CS2_GAME_DIR to check the installed Dust II mesh metadata"]
    fn secondary_uvs_can_be_detail_or_lightmap() -> Result<()> {
        let src = DirSource::new(std::env::var("CS2_GAME_DIR")?);
        let map = Vpk::open(&src, MAP)?;
        for (suffix, baked) in [
            ("agg_merge_dust_mudbrick_tower_02_plaster_1.vmdl_c", false),
            ("agg_nomerge_dust_mudbrick_edges_0.vmdl_c", true),
        ] {
            let entry = map.entries().find(|e| e.path().ends_with(suffix)).context(suffix)?;
            let bytes = map.read(&src, entry)?;
            let resource = Resource::parse(&bytes)?;
            let model = Model::read(&resource)?;
            let mesh = model.meshes.first().context("Missing prop mesh")?;
            assert!(mesh.vertices.iter().any(|v| v.uvs.len() == 2));
            let flags = lightmap_flags(&resource, mesh).context("Missing draw metadata")?;
            assert!(!flags.is_empty() && flags.iter().all(|&f| f == baked), "{suffix}");
        }
        Ok(())
    }

    #[test]
    fn miniature_prop_transform_matches_standalone_rows() {
        let values = [0., -0.0625, 0., 160., 0.0625, 0., 0., -350., 0., 0., 0.0625, 205.]
            .map(Value::Float);
        let nested = Value::Array(values.chunks_exact(4).map(|r| Value::Array(r.to_vec())).collect());
        let flat = Value::Array(values.to_vec());
        let m = transform(Some(&flat));
        assert_eq!(m, transform(Some(&nested)));
        assert_eq!(m.transform_point3(Vec3::new(16., 32., 48.)), Vec3::new(158., -349., 208.));
    }
}
