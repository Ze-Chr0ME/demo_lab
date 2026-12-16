//! Extra demo fields that only the HUD shows: each player's competitive colour and clan
//! tag, the place name under the radar, and the active weapon's magazine, reserve ammo
//! and paint kit. Read in one background pass after the match loads, cached separately
//! from the main replay cache, and consulted once ready.
use anyhow::Result;
use awpy::Parser;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Instant,
};

const PAWN: &str = "CCSPlayerPawn";
const CONTROLLER: &str = "CCSPlayerController";
const PAWN_FIELDS: [&str; 3] = ["m_hController", "m_szLastPlaceName", "m_pWeaponServices.m_hActiveWeapon"];
const CONTROLLER_FIELDS: [&str; 3] = ["m_steamID", "m_iCompTeammateColor", "m_szClan"];
const ATTRS: usize = 6;

#[derive(Serialize, Deserialize, Default, Clone)]
pub struct Player {
    /// Competitive teammate colour: 0 yellow, 1 purple, 2 green, 3 blue, 4 orange, -1 none.
    pub color: i8,
    pub clan: String,
    /// Controller entity index (player slot), which orders the team bars.
    #[serde(default)]
    pub slot: i32,
}

/// State of one player from `tick` until the next sample.
#[derive(Serialize, Deserialize, Clone, Copy, Default, PartialEq, Debug)]
pub struct Sample {
    pub tick: i32,
    /// Index into `Info::places` (0 = unknown).
    pub place: u16,
    /// Active weapon item definition, magazine, reserve ammo and paint kit (0 = none).
    pub def: u16,
    pub clip: i16,
    pub reserve: i16,
    pub paint: u16,
}

#[derive(Serialize, Deserialize, Default)]
pub struct Info {
    pub players: HashMap<u64, Player>,
    pub places: Vec<String>,
    pub timeline: HashMap<u64, Vec<Sample>>,
}

impl Info {
    pub fn at(&self, id: u64, tick: f32) -> Option<Sample> {
        let t = self.timeline.get(&id)?;
        let i = t.partition_point(|s| s.tick as f32 <= tick);
        t.get(i.checked_sub(1)?).copied()
    }
    pub fn place(&self, s: Sample) -> &str {
        self.places.get(s.place as usize).map_or("", String::as_str)
    }
}

static INFO: Mutex<Option<Arc<Info>>> = Mutex::new(None);

/// The info for the loaded match, once its pass has finished.
pub fn get() -> Option<Arc<Info>> {
    INFO.lock().ok()?.clone()
}

/// Starts the pass for a newly opened demo on a background thread.
pub fn load(path: PathBuf) {
    if let Ok(mut g) = INFO.lock() {
        *g = None;
    }
    std::thread::spawn(move || {
        let now = Instant::now();
        let cache = cache_file(&path);
        let info = cache
            .as_ref()
            .and_then(|f| std::fs::read(f).ok())
            .and_then(|raw| bincode::deserialize::<Info>(&raw).ok())
            .or_else(|| {
                let info = read(&path).map_err(|e| eprintln!("HUD info: {e:#}")).ok()?;
                if let Some(f) = &cache
                    && let Ok(raw) = bincode::serialize(&info)
                {
                    let _ = std::fs::create_dir_all(f.parent().unwrap());
                    let _ = std::fs::write(f, raw);
                }
                Some(info)
            })
            .unwrap_or_default();
        eprintln!("HUD info: {} players, {} places in {:.2?}", info.players.len(), info.places.len(), now.elapsed());
        if let Ok(mut g) = INFO.lock() {
            *g = Some(Arc::new(info));
        }
    });
}

fn cache_file(path: &Path) -> Option<PathBuf> {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let meta = path.metadata().ok()?;
    let mut h = DefaultHasher::new();
    (path.canonicalize().ok(), meta.len(), meta.modified().ok()).hash(&mut h);
    let dirs = directories::ProjectDirs::from("", "", "DustReplay")?;
    Some(dirs.cache_dir().join(format!("hud2-{:016x}.bin", h.finish())))
}

struct WeaponKeys {
    def: Option<u64>,
    clip: Option<u64>,
    reserve: Option<u64>,
    fallback: Option<u64>,
    attrs: Vec<(Option<u64>, Option<u64>)>,
}
const ITEM: &str = "m_AttributeManager.m_Item";
fn weapon_fields() -> Vec<String> {
    let mut v: Vec<String> = ["m_iClip1", "m_pReserveAmmo.0", "m_nFallbackPaintKit"].map(String::from).into();
    v.push(format!("{ITEM}.m_iItemDefinitionIndex"));
    for list in ["m_NetworkedDynamicAttributes", "m_AttributeList"] {
        for i in 0..ATTRS {
            for f in ["m_iAttributeDefinitionIndex", "m_flInitialValue"] {
                v.push(format!("{ITEM}.{list}.m_Attributes.{i}.{f}"));
            }
        }
    }
    v
}

pub fn read(path: &Path) -> Result<Info> {
    let parser = Parser::from_file(path)?;
    let schema = parser.parse_send_tables()?;
    let (Some(pawn), Some(controller)) = (schema.get(PAWN), schema.get(CONTROLLER)) else {
        return Ok(Info::default());
    };
    let [owner, place, active] = PAWN_FIELDS.map(|f| pawn.resolve_field_key(f));
    let [steam, color, clan] = CONTROLLER_FIELDS.map(|f| controller.resolve_field_key(f));
    let fields = weapon_fields();
    let mut weapons: HashMap<String, WeaponKeys> = HashMap::new();
    for (name, s) in schema.iter() {
        if s.resolve_field_key("m_pReserveAmmo.0").is_none() || s.resolve_field_key(&fields[3]).is_none() {
            continue;
        }
        let k = |f: &str| s.resolve_field_key(f);
        let attrs = fields[4..].chunks(2).map(|c| (k(&c[0]), k(&c[1]))).collect();
        weapons.insert(
            name.to_owned(),
            WeaponKeys { def: k(&fields[3]), clip: k(&fields[0]), reserve: k(&fields[1]), fallback: k(&fields[2]), attrs },
        );
    }
    let mut query = vec![
        (PAWN, PAWN_FIELDS.map(String::from).to_vec()),
        (CONTROLLER, CONTROLLER_FIELDS.map(String::from).to_vec()),
    ];
    for name in weapons.keys() {
        query.push((name.as_str(), fields.clone()));
    }
    let filter = parser.tick_property_filter(query)?;
    let mut classes: HashSet<&str> = weapons.keys().map(String::as_str).collect();
    classes.extend([PAWN, CONTROLLER]);
    let mut info = Info { places: vec![String::new()], ..Default::default() };
    let mut place_ids: HashMap<String, u16> = HashMap::new();
    let mut last: HashMap<u64, Sample> = HashMap::new();
    parser.decode_segment_with_properties(None, i32::MAX, &classes, filter.as_ref(), |ctx| {
        let ents = ctx.entities();
        for (_, e) in ents.iter().filter(|(_, e)| e.active && e.class_name.as_ref() == PAWN) {
            let Some(c) = e.get_handle(owner).and_then(|h| ents.get_by_handle(h)) else { continue };
            let Some(id) = c.get_u64(steam).filter(|id| *id != 0) else { continue };
            let p = info.players.entry(id).or_insert(Player { color: -1, clan: String::new(), slot: c.index });
            p.slot = c.index;
            if c.fields.contains_key(&color.unwrap_or(u64::MAX)) {
                p.color = c.get_i64(color).clamp(-1, 9) as i8;
            }
            if let Some(tag) = c.get_string(clan) {
                p.clan = tag;
            }
            let mut s = Sample { tick: ctx.tick(), ..Default::default() };
            if let Some(name) = e.get_string(place).filter(|n| !n.is_empty()) {
                let next = place_ids.len() as u16 + 1;
                s.place = *place_ids.entry(name.clone()).or_insert_with(|| {
                    info.places.push(name);
                    next
                });
            }
            if let Some(w) = e.get_handle(active).and_then(|h| ents.get_by_handle(h))
                && let Some(k) = weapons.get(w.class_name.as_ref())
            {
                s.def = w.get_u64(k.def).unwrap_or(0) as u16;
                s.clip = w.get_i64(k.clip).clamp(-1, 999) as i16;
                s.reserve = w.get_i64(k.reserve).clamp(-1, 999) as i16;
                s.paint = k
                    .attrs
                    .iter()
                    .find(|(d, _)| w.get_u64(*d) == Some(6))
                    .map(|(_, v)| w.get_f32(*v) as u16)
                    .unwrap_or(w.get_i64(k.fallback).clamp(0, 65535) as u16);
            }
            let prev = last.entry(id).or_default();
            if (s.place, s.def, s.clip, s.reserve, s.paint) != (prev.place, prev.def, prev.clip, prev.reserve, prev.paint) {
                *prev = s;
                info.timeline.entry(id).or_default().push(s);
            }
        }
    })?;
    Ok(info)
}

#[cfg(test)]
mod tests {
    #[test]
    #[ignore]
    fn real_match() -> anyhow::Result<()> {
        let path = std::env::var("DUST_TEST_DEMO")?;
        let info = super::read(std::path::Path::new(&path))?;
        eprintln!("places: {:?}", info.places);
        for (id, p) in &info.players {
            let t = &info.timeline[id];
            eprintln!("{id} slot {} color {} clan {:?} samples {} e.g. {:?}", p.slot, p.color, p.clan, t.len(), t.iter().find(|s| s.paint > 0));
        }
        assert!(info.places.len() > 5);
        Ok(())
    }
}
