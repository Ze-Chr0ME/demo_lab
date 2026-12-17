//! One replaceable, compressed copy of the derived static draw buffers. Retain
//! texture paths and material indices so UVs still address the correct layers.
use super::{Batch, MAP, Vertex};
use anyhow::{Result, ensure};
use bincode::Options;
use glam::Vec3;
use lz4_flex::frame::{FrameDecoder, FrameEncoder, FrameInfo};
use std::{
    collections::HashSet,
    fs::{self, File},
    hash::{DefaultHasher, Hash, Hasher},
    io::{BufReader, BufWriter, Read, Write},
    path::{Path, PathBuf},
};

pub(super) struct Mesh {
    pub vertices: Vec<Vertex>,
    pub indices: Vec<u32>,
    pub batches: Vec<Batch>,
    pub steps: Vec<u8>,
    pub names: Vec<&'static str>,
    pub textures: Vec<String>,
    pub details: HashSet<usize>,
}

#[derive(serde::Serialize, serde::Deserialize)]
struct Header {
    key: u64,
    vertices: usize,
    indices: usize,
    batches: Vec<([f32; 3], f32, i32, i32)>,
    names: Vec<String>,
    textures: Vec<String>,
    details: HashSet<usize>,
}

pub(super) struct Cache {
    file: PathBuf,
    key: u64,
}

impl Cache {
    pub fn new(dir: &Path) -> Option<Self> {
        let dirs = directories::ProjectDirs::from("", "", "DustReplay")?;
        let mut h = DefaultHasher::new();
        // Bump when layout or preprocessing changes, even for equal-size vertices.
        (4u32, size_of::<Vertex>(), dir.canonicalize().ok()?).hash(&mut h);
        for path in [MAP, "pak01_dir.vpk"] {
            let meta = dir.join(path).metadata().ok()?;
            (meta.len(), meta.modified().ok()?).hash(&mut h);
        }
        Some(Self {
            file: dirs.cache_dir().join("dust2-mesh.lz4"),
            key: h.finish(),
        })
    }

    pub fn read(&self) -> Result<Mesh> {
        let reader = BufReader::new(File::open(&self.file)?);
        self.decode(reader)
    }

    fn decode(&self, reader: impl Read) -> Result<Mesh> {
        let mut data = FrameDecoder::new(reader);
        let h: Header = bincode::options()
            .with_limit(2 << 20)
            .deserialize_from(&mut data)?;
        ensure!(h.key == self.key, "Map or material package changed");
        ensure!(
            (1..=8_000_000).contains(&h.vertices)
                && (3..=30_000_000).contains(&h.indices)
                && h.indices % 3 == 0
                && !h.batches.is_empty(),
            "Invalid cached mesh sizes"
        );
        let mut vertices = vec![bytemuck::Zeroable::zeroed(); h.vertices];
        let mut indices = vec![0u32; h.indices];
        let mut steps = vec![0u8; h.vertices];
        data.read_exact(bytemuck::cast_slice_mut(&mut vertices))?;
        data.read_exact(bytemuck::cast_slice_mut(&mut indices))?;
        data.read_exact(&mut steps)?;
        let mut tail = [0; 4];
        data.read_exact(&mut tail)?;
        ensure!(
            tail == *b"DONE" && data.read(&mut tail)? == 0,
            "Invalid map footer"
        );
        let names: Vec<_> = h
            .names
            .iter()
            .map(|n| crate::surfaces::step_name(n))
            .collect();
        ensure!(
            indices.iter().all(|&i| (i as usize) < h.vertices)
                && steps.iter().all(|&i| (i as usize) < names.len()),
            "Invalid cached map index"
        );
        let mut batches = Vec::with_capacity(h.batches.len());
        for (center, radius, start, count) in h.batches {
            ensure!(
                start >= 0 && count > 0 && start as usize + count as usize <= indices.len(),
                "Invalid cached batch"
            );
            batches.push(Batch {
                center: Vec3::from(center),
                radius,
                start,
                count,
            });
        }
        Ok(Mesh {
            vertices,
            indices,
            batches,
            steps,
            names,
            textures: h.textures,
            details: h.details,
        })
    }

    pub fn write(&self, mesh: &Mesh) -> Result<()> {
        let tmp = self
            .file
            .with_extension(format!("{}.tmp", std::process::id()));
        fs::create_dir_all(self.file.parent().unwrap())?;
        let result = (|| -> Result<()> {
            let mut writer = BufWriter::new(File::create(&tmp)?);
            self.encode(mesh, &mut writer)?;
            writer.flush()?;
            drop(writer);
            fs::rename(&tmp, &self.file)?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(tmp);
        }
        result
    }

    fn encode(&self, mesh: &Mesh, writer: impl Write) -> Result<()> {
        let mut data =
            FrameEncoder::with_frame_info(FrameInfo::new().content_checksum(true), writer);
        let h = Header {
            key: self.key,
            vertices: mesh.vertices.len(),
            indices: mesh.indices.len(),
            batches: mesh
                .batches
                .iter()
                .map(|b| (b.center.to_array(), b.radius, b.start, b.count))
                .collect(),
            names: mesh.names.iter().map(|s| s.to_string()).collect(),
            textures: mesh.textures.clone(),
            details: mesh.details.clone(),
        };
        bincode::options().serialize_into(&mut data, &h)?;
        data.write_all(bytemuck::cast_slice(&mesh.vertices))?;
        data.write_all(bytemuck::cast_slice(&mesh.indices))?;
        data.write_all(&mesh.steps)?;
        data.write_all(b"DONE")?;
        data.finish()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cache_preserves_layer_order_and_rejects_stale_or_damaged_buffers() -> Result<()> {
        let mut cache = Cache {
            file: PathBuf::new(),
            key: 42,
        };
        let mesh = Mesh {
            vertices: vec![bytemuck::Zeroable::zeroed(); 3],
            indices: vec![0, 1, 2],
            batches: vec![Batch {
                center: Vec3::X,
                radius: 5.,
                start: 0,
                count: 3,
            }],
            steps: vec![0, 1, 0],
            names: vec!["Sand", "Wood_Crate"],
            textures: vec!["wall".into(), "stone".into()],
            details: HashSet::from([1]),
        };
        let mut bytes = vec![];
        cache.encode(&mesh, &mut bytes)?;
        let decoded = cache.decode(bytes.as_slice())?;
        assert_eq!(decoded.textures, mesh.textures);
        assert_eq!(decoded.names, mesh.names);
        assert_eq!(decoded.steps, mesh.steps);
        assert_eq!(decoded.details, mesh.details);
        assert_eq!(decoded.indices, mesh.indices);
        cache.key += 1;
        assert!(cache.decode(bytes.as_slice()).is_err());
        cache.key -= 1;
        assert!(cache.decode(&bytes[..bytes.len() / 2]).is_err());
        *bytes.last_mut().unwrap() ^= 1;
        assert!(cache.decode(bytes.as_slice()).is_err());
        Ok(())
    }
}
