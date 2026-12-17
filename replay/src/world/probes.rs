//! Dust II packs six ambient cube faces into consecutive Z ranges of one
//! BC6H volume. The finer local volumes overlap a map-wide fallback.
use super::{Archive, Value, array, level0, vec3};
use anyhow::{Context, Result, ensure};
use glam::Vec3;

pub struct Atlas {
    pub dims: [i32; 3],
    pub data: Vec<u8>,
    pub volumes: Vec<Volume>,
}

pub struct Volume {
    pub low: Vec3,
    pub high: Vec3,
    pub offset: Vec3,
    pub size: Vec3,
}

impl Volume {
    fn read(v: &Value, dims: Vec3) -> Option<Self> {
        if v.get("StartDisabled").and_then(Value::as_bool) == Some(true)
            || vec3(v, "angles", Vec3::ZERO) != Vec3::ZERO
        {
            return None;
        }
        let number = |k| v.get(k)?.as_f64().map(|n| n as f32);
        let offset = Vec3::new(
            number("light_probe_atlas_x")?,
            number("light_probe_atlas_Y")?,
            number("light_probe_atlas_Z")?,
        );
        let size = Vec3::new(
            number("light_probe_size_x")?,
            number("light_probe_size_y")?,
            number("light_probe_size_z")?,
        );
        let origin = vec3(v, "origin", Vec3::ZERO);
        let low = origin + vec3(v, "box_mins", Vec3::ZERO);
        let high = origin + vec3(v, "box_maxs", Vec3::ZERO);
        (high.cmpgt(low).all()
            && size.min_element() >= 1.
            && offset.min_element() >= 0.
            && (offset + size).cmple(dims).all())
        .then_some(Self {
            low,
            high,
            offset,
            size,
        })
    }

    pub fn contains(&self, p: Vec3) -> bool {
        p.cmpge(self.low).all() && p.cmple(self.high).all()
    }

    fn volume(&self) -> f32 {
        let d = self.high - self.low;
        d.x * d.y * d.z
    }
}

impl Atlas {
    pub(super) fn read(a: &Archive, root: &Value) -> Result<Self> {
        let entries = array(root, "m_entityKeyValues").iter().filter_map(|e| {
            let v = e.get("keyValues3Data")?.get("values")?;
            Some((v.get("lightprobetexture")?.as_str()?, v))
        });
        let (path, _) = entries.clone().next().context("Missing light probes")?;
        let (w, h, format, depth, data) = level0(&a.read(path)?)?;
        ensure!(
            format == 19 && depth > 0 && depth % 6 == 0,
            "Invalid ambient cube atlas"
        );
        let dims = Vec3::new(w as f32, h as f32, (depth / 6) as f32);
        let mut volumes: Vec<_> = entries
            .filter(|(p, _)| *p == path)
            .filter_map(|(_, v)| Volume::read(v, dims))
            .collect();
        ensure!(!volumes.is_empty(), "No usable light probe volumes");
        volumes.sort_by(|a, b| a.volume().total_cmp(&b.volume()));
        Ok(Self {
            dims: [w as i32, h as i32, depth as i32],
            data,
            volumes,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn probe_boxes_use_world_space_and_stay_inside_one_face() {
        let v = heatel::kv3::parse_text(
            br#"{
            origin = [10, 20, 30]
            box_mins = [-2, -3, -4]
            box_maxs = [2, 3, 4]
            light_probe_atlas_x = 1
            light_probe_atlas_Y = 2
            light_probe_atlas_Z = 3
            light_probe_size_x = 3
            light_probe_size_y = 5
            light_probe_size_z = 7
        }"#,
        )
        .unwrap()
        .root;
        let dims = Vec3::new(4., 7., 10.);
        let volume = Volume::read(&v, dims).unwrap();
        assert!(volume.contains(Vec3::new(8., 17., 26.)));
        assert!(volume.contains(Vec3::new(12., 23., 34.)));
        assert!(!volume.contains(Vec3::new(12., 23., 35.)));
        assert!(Volume::read(&v, dims - Vec3::Z).is_none());
    }
}
