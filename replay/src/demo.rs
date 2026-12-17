use anyhow::{Result, ensure};
use awpy::{Parser, PlayerState};
use glam::Vec3;
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, fs, path::Path, time::Instant};

#[path = "camera.rs"]
mod camera;

#[derive(Clone, Copy, Default, Serialize, Deserialize, Debug)]
pub struct Pose {
    pub tick: i32,
    pub xyz: [f32; 3],
    pub yaw: f32,
    pub pitch: f32,
    pub eye: f32,
    pub fov: f32,
    pub duck: f32,
    pub punch: Option<[f32; 3]>,
    pub velocity: [f32;2],
    pub cycle:f32,
    pub air_since:i32,
    pub reload_since:i32,
    pub silent_reload: bool,
    pub defuse_since: Option<i32>,
    pub clip: Option<u8>,
    pub blinded: bool,
    pub equipped_since:i32,
    pub ct: bool,
    pub hp: u8,
    pub armor: u8,
    pub scoped: bool,
    pub bomb: bool,
    pub kit: bool,
    pub item: u16,
    pub helmet: bool,
    pub money: u16,
    /// Primary and secondary weapon, indexes into `Demo::items` (0 = none / "").
    pub primary: u16,
    pub secondary: u16,
    /// Grenades carried: molotov/incendiary, smoke, HE, flash, decoy.
    pub nades: [u8; 5],
}
impl Pose {
    pub fn pos(self) -> Vec3 {
        Vec3::from(self.xyz)
    }
    pub fn eyes(self) -> Vec3 {
        self.pos() + Vec3::Z * self.eye
    }
    pub fn forward(self) -> Vec3 {
        let (s, c) = self.yaw.to_radians().sin_cos();
        let (z, h) = (-self.pitch).to_radians().sin_cos();
        Vec3::new(c * h, s * h, z)
    }
}
#[derive(Serialize, Deserialize)]
pub struct Track {
    pub id: u64,
    pub name: String,
    pub poses: Vec<Pose>,
    /// Equipped glove item definition per side (T, CT), 0 for the agent's default gloves.
    #[serde(default)]
    pub gloves: [u16; 2],
}
impl Track {
    pub fn at(&self, t: f32) -> Option<Pose> {
        let i = self.poses.partition_point(|p| p.tick as f32 <= t);
        let mut a = *self.poses.get(i.checked_sub(1)?)?;
        if t - a.tick as f32 > 8. {
            return None;
        }
        if let Some(b) = self.poses.get(i) {
            let dt = b.tick - a.tick;
            if (1..=8).contains(&dt) && a.pos().distance_squared(b.pos()) < 96. * 96. {
                let f = (t - a.tick as f32) / dt as f32;
                a.xyz = a.pos().lerp(b.pos(), f).into();
                let delta = |x: f32, y: f32| ((y - x + 180.).rem_euclid(360.) - 180.) * f;
                a.yaw += delta(a.yaw, b.yaw);
                a.pitch += delta(a.pitch, b.pitch);
                a.eye += (b.eye - a.eye) * f;
                a.duck += (b.duck - a.duck) * f;
                a.fov += (b.fov - a.fov) * f;
                if let (Some(x), Some(y)) = (a.punch, b.punch) {
                    a.punch = Some(Vec3::from(x).lerp(y.into(), f).into());
                }
                a.cycle+=(b.cycle-a.cycle)*f;
                for (u,v) in a.velocity.iter_mut().zip(b.velocity){ *u+=(v-*u)*f; }
            }
        }
        Some(a)
    }
}
#[derive(Serialize, Deserialize)]
pub struct Round {
    /// Controller SteamID to character item definition at freeze end (can change at halftime).
    pub agents: HashMap<u64, u16>,
    /// Controller SteamID to competitive teammate colour (`m_iCompTeammateColor`, 0..4) at freeze end.
    #[serde(default)]
    pub colors: HashMap<u64, i8>,
    /// Controller SteamID to clan tag (`m_szClan`) at freeze end, for the spectator name tags.
    #[serde(default)]
    pub clans: HashMap<u64, String>,
    pub num: i32,
    pub start: i32,
    pub live: i32,
    pub end: i32,
    pub ct: bool,
}
#[derive(Serialize, Deserialize)]
pub struct Kill {
    pub tick: i32,
    pub killer: u64,
    pub victim: u64,
    pub item: String,
    pub head: bool,
    #[serde(default)]
    pub assister: u64,
    #[serde(default)]
    pub flash_assist: bool,
    #[serde(default)]
    pub noscope: bool,
    #[serde(default)]
    pub wallbang: bool,
    #[serde(default)]
    pub smoke: bool,
}
#[derive(Serialize, Deserialize)]
pub struct Effect {
    pub start: i32,
    pub end: i32,
    pub pos: [f32; 3],
    pub smoke: bool,
    pub incendiary: bool,
    /// Fire only: each burning spot of the inferno (CInferno m_firePositions) and the tick it ignited.
    pub flames: Vec<(i32, [f32; 3])>,
}
#[derive(Default)]
struct Inferno {
    incendiary: Option<bool>,
    spots: Vec<(i32, [f32; 3])>,
}

/// The projectile dataset contains one row per fire. The network entity also
/// records the position and ignition tick of each spot as the fire spreads.
fn infernos(parser: &Parser) -> Result<HashMap<(i32, u32), Inferno>> {
    let classes = std::collections::HashSet::from(["CInferno"]);
    let mut out = HashMap::new();
    let mut keys = None;
    parser.run_to_end_filtered(&classes, |ctx| {
        for (_, e) in ctx.entities().iter() {
            if !e.active || &*e.class_name != "CInferno" {
                continue;
            }
            let Some(ser) = ctx.serializers().get(&e.class_name) else { continue };
            let (count, kind, positions) = keys.get_or_insert_with(|| {
                let pos: [_; 64] = std::array::from_fn(|i| ser.resolve_field_key(&format!("m_firePositions.{i}")));
                (ser.resolve_field_key("m_fireCount"), ser.resolve_field_key("m_nInfernoType"), pos)
            });
            let n = (e.get_i64(*count).max(0) as usize).min(positions.len());
            let fire: &mut Inferno = out.entry((e.index, e.serial)).or_default();
            if e.field_value(*kind).is_some() {
                fire.incendiary = match e.get_i64(*kind) {
                    0 => Some(false),
                    1 => Some(true),
                    _ => None,
                };
            }
            // m_fireCount grows as new spots ignite. Do not insert placeholder
            // zero vectors when older serializers omit individual array entries.
            for &key in positions.iter().take(n).skip(fire.spots.len()) {
                if e.field_value(key).is_none() { break; }
                let p = e.get_vector3(key);
                if !Vec3::from(p).is_finite() { break; }
                fire.spots.push((ctx.tick(), p));
            }
        }
    })?;
    Ok(out)
}
/// Grenade model ids (weapons/models/grenade/<id>/), indexed by flight kind.
pub const GRENADES: [&str; 6] = ["smokegrenade", "flashbang", "hegrenade", "molotov", "incendiary", "decoy"];
fn grenade_kind(t: &str) -> u8 {
    let t = t.to_ascii_lowercase();
    if t.contains("smoke") { 0 } else if t.contains("flash") { 1 } else if t.contains("molotov") { 3 }
    else if t.contains("inc") { 4 } else if t.contains("decoy") { 5 } else { 2 }
}
/// Something lying on the ground: a dropped weapon or grenade, a defuse kit, or the C4.
#[derive(Serialize, Deserialize, Clone)]
pub struct Drop {
    pub start: i32,
    pub end: i32,
    pub item: String,
    pub pos: [f32; 3],
    pub yaw: f32,
    pub planted: bool,
}
#[derive(Serialize, Deserialize)]
pub struct Decoy {
    pub start: i32,
    pub end: i32,
    pub pos: [f32;3],
    pub owner: u64,
}
impl Decoy {
    /// The demo marks activation and expiry, but omits individual simulated shots.
    pub fn pulses(&self, hz:f32) -> impl Iterator<Item=i32> + '_ {
        (0..).map(move |i| {
            let time = (i/3) as f32 * 1.24 + (i%3) as f32 * 0.105;
            self.start + (time*hz).round() as i32
        }).take_while(|&tick| tick<self.end)
    }
}
#[derive(Serialize, Deserialize)]
pub struct Demo {
    pub detonations: Vec<(i32,[f32;3],u8)>,
    pub decoys: Vec<Decoy>,
    pub hz: f32,
    pub tracks: Vec<Track>,
    pub rounds: Vec<Round>,
    pub items: Vec<String>,
    pub kills: Vec<Kill>,
    pub effects: Vec<Effect>,
    pub smoke_data: Vec<crate::smoke::network::Recording>,
    pub impacts: Vec<(i32, [f32;3])>,
    pub shots: Vec<(i32, u64)>,
    /// Knife heavy attacks (right click): tick, attacker. They send no weapon_fire, only
    /// their CS_UM_WeaponSound ("Weapon_Knife.Swish.Heavy" / ".Stab"). Sorted by tick.
    pub stabs: Vec<(i32, u64)>,
    pub flashes: Vec<(i32, u64, f32)>,
    pub bomb: Vec<(i32, String, [f32; 3])>,
    /// Grenade flight samples: tick, position, kind (index into GRENADES), entity id.
    pub flights: Vec<(i32, [f32; 3], u8, i32)>,
    pub drops: Vec<Drop>,
    /// Hits: tick, victim, attacker, health damage, headshot. Sorted by tick.
    pub hurts: Vec<(i32, u64, u64, u8, bool)>,
}
// Convert each keyframe segment as it decodes. Keeping millions of full PlayerState
// values (including inventory strings) until the last segment finishes is expensive.
#[derive(Default)]
struct Segment {
    players: HashMap<u64, (String, Vec<Pose>)>,
    items: Vec<&'static str>,
}
impl Extend<PlayerState> for Segment {
    fn extend<T: IntoIterator<Item = PlayerState>>(&mut self, rows: T) {
        for r in rows {
            let (Some(x), Some(y), Some(z), Some(id), Some(side)) =
                (r.x, r.y, r.z, r.steamid, r.side)
            else {
                continue;
            };
            if id == 0
                || !matches!(side, "terrorist" | "counter-terrorist")
                || ![x, y, z, r.pitch, r.yaw].iter().all(|v| v.is_finite())
            {
                continue;
            }
            let mut index = |item: Option<&'static str>| {
                let item = item.unwrap_or("");
                self.items.iter().position(|v| *v == item).unwrap_or_else(|| {
                    self.items.push(item);
                    self.items.len() - 1
                }) as u16
            };
            let item = index(r.active_weapon);
            let (primary, secondary) = (index(r.primary_weapon), index(r.secondary_weapon));
            let (_, poses) = self
                .players
                .entry(id)
                .or_insert_with(|| (r.name.unwrap_or_else(|| id.to_string()), vec![]));
            poses.push(Pose {
                tick: r.tick,
                xyz: [x, y, z],
                yaw: r.yaw,
                pitch: r.pitch,
                eye: if r.is_crouched { 46. } else { 64. },
                fov: if r.is_scoped { 40. } else { 90. },
                duck: if r.is_crouched { 1. } else { 0. },
                punch: None,
                velocity:[r.velocity_x.unwrap_or_default(),r.velocity_y.unwrap_or_default()],
                cycle:0.,
                air_since:if r.is_jumping {r.tick}else{-1},
                reload_since:if r.is_reloading==Some(true) {r.tick}else{-1},
                silent_reload: r.is_silent_reloading == Some(true),
                defuse_since: r.is_defusing.then_some(r.tick),
                clip: None,
                blinded: r.is_blinded,
                equipped_since:r.tick,
                ct: side == "counter-terrorist",
                hp: r.health.clamp(0, 100) as u8,
                armor: r.armor.clamp(0, 100) as u8,
                scoped: r.is_scoped,
                bomb: r.has_bomb,
                kit: r.has_defuser,
                helmet: r.has_helmet,
                money: r.money.clamp(0, 65535) as u16,
                primary,
                secondary,
                nades: [r.fire_grenades, r.smoke_grenades, r.he_grenades, r.flashbangs, r.decoy_grenades].map(|n| n.clamp(0, 255) as u8),
                item,
            });
        }
    }
}

type Controllers = (HashMap<u64, u16>, HashMap<u64, i8>, HashMap<u64, String>);
/// Each controller's character, competitive teammate colour and clan tag at `tick`.
fn agents_at(parser: &Parser, tick: i32) -> Result<Controllers> {
    let ctx = parser.parse_to_tick(tick)?;
    let (mut agents, mut colors, mut clans) = (HashMap::new(), HashMap::new(), HashMap::new());
    if let Some(schema) = ctx.serializers().get("CCSPlayerController") {
        let steam = schema.resolve_field_key("m_steamID");
        let character = schema.resolve_field_key("m_nPawnCharacterDefIndex");
        let color = schema.resolve_field_key("m_iCompTeammateColor");
        let clan = schema.resolve_field_key("m_szClan");
        for (_, entity) in ctx.entities().iter().filter(|(_,e)| e.class_name.as_ref() == "CCSPlayerController") {
            let Some(id) = entity.get_u64(steam).filter(|id| *id != 0) else { continue };
            if let Ok(def @ 1..=65534) = u16::try_from(entity.get_u32(character)) {
                agents.insert(id, def);
            }
            if let Some(k) = color.filter(|k| entity.fields.contains_key(k))
                && let Ok(c @ 0..=4) = i8::try_from(entity.get_i64(Some(k)))
            {
                colors.insert(id, c);
            }
            if let Some(tag) = entity.get_string(clan).filter(|t| !t.trim().is_empty()) {
                clans.insert(id, tag);
            }
        }
    }
    Ok((agents, colors, clans))
}
/// Origin and sound name of a CS_UM_WeaponSound user message (protobuf: entidx = 1,
/// origin x/y/z = 2..4 as fixed32 floats, sound = 5).
fn weapon_sound(payload: &[u8]) -> Option<([f32; 3], &str)> {
    let (mut at, mut pos, mut sound) = (0, [f32::NAN; 3], None);
    let varint = |at: &mut usize| -> Option<u64> {
        let mut v = 0;
        for shift in (0..64).step_by(7) {
            let b = *payload.get(*at)?;
            *at += 1;
            v |= u64::from(b & 0x7f) << shift;
            if b < 0x80 { return Some(v) }
        }
        None
    };
    while at < payload.len() {
        let key = varint(&mut at)?;
        match key & 7 {
            0 => { varint(&mut at)?; }
            1 => at += 8,
            2 => {
                let n = varint(&mut at)? as usize;
                let bytes = payload.get(at..at + n)?;
                if key >> 3 == 5 { sound = std::str::from_utf8(bytes).ok(); }
                at += n;
            }
            5 => {
                let v = f32::from_le_bytes(payload.get(at..at + 4)?.try_into().ok()?);
                if let Some(slot) = (key >> 3).checked_sub(2).and_then(|f| pos.get_mut(f as usize)) { *slot = v; }
                at += 4;
            }
            _ => return None,
        }
    }
    Some((pos, sound?))
}
fn event_position(event: &awpy::GameEvent) -> Option<[f32;3]> {
    let get = |key| event.keys.iter().find(|(k,_)| k==key)?.1.parse::<f32>().ok();
    let pos = [get("x")?,get("y")?,get("z")?];
    pos.iter().all(|n| n.is_finite()).then_some(pos)
}
impl Demo {
    pub fn load(path: &Path) -> Result<Self> {
        let now = Instant::now();
        let meta = path.metadata()?;
        let cache = directories::ProjectDirs::from("", "", "DustReplay").map(|d| {
            use std::hash::{DefaultHasher, Hash, Hasher};
            let mut h = DefaultHasher::new();
            (path.canonicalize().ok(), meta.len(), meta.modified().ok()).hash(&mut h);
            d.cache_dir().join(format!("v16-inferno2-smoke1-{:016x}.bin", h.finish()))
        });
        if let Some(file) = &cache
            && let Ok(raw) = fs::read(file)
            && let Ok(demo) = bincode::deserialize::<Self>(&raw)
            && !demo.tracks.is_empty()
            && !demo.rounds.is_empty()
        {
            eprintln!("Replay cache loaded in {:.2?}", now.elapsed());
            return Ok(demo);
        }
        let parser = Parser::from_file(path)?;
        let map = parser.file_header()?.map_name.unwrap_or_default();
        ensure!(
            map == "de_dust2",
            "This viewer supports Dust II. This demo is {map}."
        );
        let hz = parser.tickrate().round().clamp(1., 256.);
        let input = parser.player_stats_inputs_selected(None, awpy::EventDatasetSelection::ALL)?;
        use rayon::prelude::*;
        let rounds: Vec<_> = input
            .rounds()
            .par_iter()
            .map(|r| {
                let start = r.start_tick.or(r.freeze_end_tick).unwrap_or_default();
                let live = r.freeze_end_tick.unwrap_or(start);
                let (agents, colors, clans) = agents_at(&parser, live).unwrap_or_default();
                Round {
                    agents,
                    colors,
                    clans,
                    num: r.round_num,
                    start,
                    live,
                    end: r.end_tick,
                    ct: r.winner == 3,
                }
            })
            .collect();
        ensure!(!rounds.is_empty(), "No playable rounds found");
        let agents: std::collections::BTreeSet<_> = rounds.iter().flat_map(|r| r.agents.values()).collect();
        eprintln!("Recorded character definitions: {agents:?}");
        let first = rounds[0].start;
        let last = rounds.last().unwrap().end + (hz * 5.) as i32;
        let events = input.event_datasets();
        let kills = events
            .kills
            .iter()
            .filter(|k| k.tick >= first)
            .map(|k| Kill {
                tick: k.tick,
                killer: k.attacker_steamid.unwrap_or_default(),
                victim: k.victim_steamid.unwrap_or_default(),
                item: k.weapon.clone(),
                head: k.headshot,
                assister: k.assister_steamid.unwrap_or_default(),
                flash_assist: k.assist_flash,
                noscope: k.noscope,
                wallbang: k.penetrated > 0,
                smoke: k.thrusmoke,
            })
            .collect();
        let impacts = parser.events_shared()?.iter().filter(|e| e.name=="bullet_impact")
            .filter_map(|e| Some((e.tick,event_position(e)?))).collect();
        let shots = events
            .shots
            .iter()
            .filter_map(|s| Some((s.tick, s.steamid?)))
            .collect();
        let mut hurts: Vec<_> = events
            .damages
            .iter()
            .filter(|h| h.tick >= first)
            .filter_map(|h| Some((h.tick, h.victim_steamid?, h.attacker_steamid.unwrap_or_default(), h.dmg_health.clamp(0, 255) as u8, h.hitgroup == 1)))
            .collect();
        hurts.sort_by_key(|h| h.0);
        let flashes = events
            .blinds
            .iter()
            .filter_map(|s| Some((s.tick, s.victim_steamid?, s.duration)))
            .collect();
        let mut bomb: Vec<(i32, String, [f32; 3])> = events
            .bomb
            .iter()
            .map(|s| {
                (
                    s.tick,
                    s.event.clone(),
                    [
                        s.x.unwrap_or_default(),
                        s.y.unwrap_or_default(),
                        s.z.unwrap_or_default(),
                    ],
                )
            })
            .collect();
        // Awpy's bomb dataset omits detonation. Derive it from the actual
        // round result, never from an assumed 40 second timer.
        for r in input.rounds().iter().filter(|r| r.reason_name == "target_bombed") {
            if let Some((_, _, pos)) = bomb.iter().rev().find(|(t, event, _)| {
                *t >= r.start_tick.unwrap_or(first) && *t <= r.end_tick && event == "finish_plant"
            }) {
                bomb.push((r.end_tick, "exploded".into(), *pos));
            }
        }
        bomb.sort_by_key(|e| e.0);
        let item_events = parser.item_events().unwrap_or_else(|e| {
            eprintln!("Item events unavailable: {e:#}");
            vec![]
        });
        let (projectiles, fires) = rayon::join(|| parser.projectiles(), || infernos(&parser));
        let projectiles = projectiles?;
        let mut fires = fires.unwrap_or_else(|e| {
            eprintln!("Inferno flames unavailable: {e:#}");
            HashMap::new()
        });
        // Both fire grenades use CMolotovProjectile. The weapon_fire event
        // distinguishes them even when a player picked up the other side's kit.
        let throws: Vec<_> = events.shots.iter().filter_map(|s| {
            let ct = match s.weapon.trim_start_matches("weapon_") {
                "incgrenade" | "incendiary" => true,
                "molotov" => false,
                _ => return None,
            };
            Some((s.tick, s.steamid?, ct))
        }).collect();
        let fire_kind = |tick: i32, owner: Option<u64>| {
            throws.iter().rev().find(|&&(at, id, _)| Some(id) == owner
                && at <= tick + 2 && tick - at <= (hz * 4.) as i32).map(|t| t.2)
        };
        let effects: Vec<_> = projectiles
            .smokes
            .iter()
            .map(|s| Effect {
                start: s.start_tick,
                end: s.end_tick,
                pos: [s.x, s.y, s.z],
                smoke: true,
                incendiary: false,
                flames: vec![],
            })
            .chain(projectiles.fires.iter().map(|s| {
                let fire = fires.remove(&(s.entity_id, s.entity_serial)).unwrap_or_default();
                Effect {
                    start: s.start_tick,
                    end: s.end_tick,
                    pos: [s.x, s.y, s.z],
                    smoke: false,
                    incendiary: fire.incendiary.or_else(|| fire_kind(s.start_tick, s.thrower_steamid))
                        .unwrap_or_else(|| s.thrower_side.as_deref().is_some_and(|x| x.eq_ignore_ascii_case("ct"))),
                    // The entity can appear a few ticks before inferno_startburn.
                    flames: fire.spots.into_iter().filter(|(at, _)| *at <= s.end_tick)
                        .map(|(at, p)| (at.max(s.start_tick), p)).collect(),
                }
            }))
            .collect();
        // Source reuses entity slots. Assign each trajectory its own ID so
        // later throws cannot overwrite earlier bursts or bounce sounds.
        let mut flight_ids = HashMap::new();
        let mut flights: Vec<_> = projectiles
            .grenades
            .iter()
            .map(|s| {
                let next = flight_ids.len() as i32;
                let id = flight_ids.entry((s.entity_id, s.entity_serial, s.start_tick)).or_insert(next);
                let mut kind = grenade_kind(&s.grenade_type);
                if matches!(kind, 3 | 4) && let Some(ct) = fire_kind(s.start_tick, s.thrower_steamid) {
                    kind = if ct { 4 } else { 3 };
                }
                (s.tick, [s.x, s.y, s.z], kind, *id)
            })
            .collect();
        flights.sort_unstable_by_key(|s| s.0);
        let raw = parser.events_shared()?;
        let mut detonations = vec![];
        let mut decoys = vec![];
        let entity = |e:&awpy::GameEvent| e.keys.iter().find(|(k,_)| k=="entityid")?.1.parse::<i32>().ok();
        for (i,e) in raw.iter().enumerate() {
            let kind = match e.name.as_str() {
                "flashbang_detonate" => 1,
                "hegrenade_detonate" => 2,
                "decoy_detonate" => 5,
                "decoy_started" => {
                    let (Some(pos),Some(id)) = (event_position(e),entity(e)) else {continue};
                    let limit = e.tick + (18.*hz) as i32;
                    let end = raw[i+1..].iter().take_while(|ev| ev.tick<=limit)
                        .find(|ev| ev.name=="decoy_detonate" && entity(ev)==Some(id))
                        .map_or(e.tick+(15.*hz) as i32, |ev| ev.tick);
                    let flight = projectiles.grenades.iter().filter(|g| g.entity_id==id
                        && g.start_tick<=e.tick && grenade_kind(&g.grenade_type)==5)
                        .max_by_key(|g| g.start_tick);
                    if let Some(g) = flight
                        && let Some(&slot) = flight_ids.get(&(g.entity_id,g.entity_serial,g.start_tick)) {
                        flights.retain(|f| f.3!=slot || f.0<e.tick);
                    }
                    let owner = flight.and_then(|g|g.thrower_steamid).unwrap_or_default();
                    decoys.push(Decoy { start:e.tick, end, pos, owner });
                    continue
                }
                _ => continue,
            };
            if let Some(pos) = event_position(e) {detonations.push((e.tick,pos,kind));}
        }
        let mut heavy: Vec<(i32, [f32; 3])> = raw.iter().filter(|e| e.name == "CS_UM_WeaponSound")
            .filter_map(|e| weapon_sound(&e.payload).map(|(pos, sound)| (e.tick, pos, sound)))
            .filter(|(_, _, sound)| sound.starts_with("Weapon_Knife.") && (sound.contains("Heavy") || sound.ends_with(".Stab")))
            .map(|(tick, pos, _)| (tick, pos)).collect();
        heavy.dedup_by(|a, b| a.0 == b.0 && Vec3::from(a.1).distance(Vec3::from(b.1)) < 1.);
        // Older recordings may lack the named detonation events.
        for kind in [1,2] {
            if detonations.iter().any(|e| e.2==kind) {continue}
            let mut last = HashMap::new();
            for &(tick,p,k,id) in &flights {
                if k==kind { last.insert(id,(tick,p,k)); }
            }
            detonations.extend(last.into_values());
        }
        detonations.sort_by_key(|e| e.0);
        eprintln!("{} detonations, {} deployed decoys",detonations.len(),decoys.len());
        let mut players = HashMap::new();
        let mut items = vec![String::new()];
        for segment in
            parser.snapshots_query_chunks::<Segment>(None, &Default::default(), first, last)?
        {
            let remap: Vec<u16> = segment
                .items
                .into_iter()
                .map(|s| {
                    items.iter().position(|v| v == s).unwrap_or_else(|| {
                        items.push(s.to_string());
                        items.len() - 1
                    }) as u16
                })
                .collect();
            for (id, (name, mut rows)) in segment.players {
                for p in &mut rows {
                    p.item = remap[p.item as usize];
                    p.primary = remap[p.primary as usize];
                    p.secondary = remap[p.secondary as usize];
                }
                players
                    .entry(id)
                    .or_insert_with(|| Track {
                        id,
                        name,
                        poses: vec![],
                        gloves: [0; 2],
                    })
                    .poses
                    .append(&mut rows);
            }
        }
        let mut tracks: Vec<_> = players.into_values().collect();
        ensure!(!tracks.is_empty(), "No player perspectives in this demo");
        tracks.sort_by_key(|p| p.id);
        for tr in &mut tracks {
            let mut fired = events.shots.iter().filter(|s| s.steamid == Some(tr.id)).peekable();
            let mut clips = vec![None; items.len()];
            // The snapshot exposes duck as a bit. Ease the height over a few ticks.
            let mut prev = Pose::default();
            for p in &mut tr.poses {
                if prev.hp == 0 || p.tick - prev.tick > 8 {
                    clips.fill(None);
                }
                for (old, new) in [(prev.primary, p.primary), (prev.secondary, p.secondary)] {
                    if old != new {
                        clips[new as usize] = None;
                    }
                }
                if prev.reload_since >= 0 && p.reload_since < 0 && p.item == prev.item {
                    clips[p.item as usize] = None;
                }
                while let Some(shot) = fired.next_if(|s| s.tick <= p.tick) {
                    let name = shot.weapon.trim_start_matches("weapon_");
                    if let Some(i) = items.iter().position(|v| v == name) {
                        clips[i] = shot.num_bullets_remaining.and_then(|n| n.try_into().ok());
                    }
                }
                p.clip = clips[p.item as usize];
                if prev.eye > 0. && p.tick - prev.tick == 1 {
                    if p.defuse_since.is_some() && prev.defuse_since.is_some() {
                        p.defuse_since = prev.defuse_since;
                    }
                    p.eye = prev.eye + (p.eye - prev.eye).clamp(-2., 2.);
                    p.duck = (64. - p.eye) / 18.;
                    let speed=glam::Vec2::from(p.velocity).length();
                    // Integrate stride phase once, independent of render rate or seeks.
                    p.cycle=prev.cycle+(speed/136.).clamp(0.,1.35)/hz;
                    if p.air_since>=0 && prev.air_since>=0 {p.air_since=prev.air_since}
                    if p.item==prev.item && prev.hp>0 {
                        p.equipped_since=prev.equipped_since;
                        if p.reload_since>=0 && prev.reload_since>=0{p.reload_since=prev.reload_since}
                    }
                }
                prev = *p;
            }
        }
        if let Err(e) = camera::read(&parser, &mut tracks, hz, last) {
            eprintln!("Using estimated camera motion for unavailable samples: {e}");
        }
        let next_round = |tick: i32| rounds.iter().find(|r| r.start > tick).map_or(last, |r| r.start);
        let feet = |id: u64, tick: i32| tracks.iter().find(|t| t.id == id).and_then(|t| t.at(tick as f32));
        let mut drops = vec![];
        for (i, e) in item_events.iter().enumerate() {
            let (Some(x), Some(y), Some(z)) = (e.x, e.y, e.z) else { continue };
            if e.action != "drop" || e.item == "c4" {
                continue;
            }
            let mut pos = Vec3::new(x, y, z);
            let owner = e.steamid.and_then(|id| feet(id, e.tick));
            if let Some(p) = owner
                && (pos.z - p.xyz[2]).abs() < 100.
            {
                pos.z = p.xyz[2];
            }
            let end = item_events[i + 1..]
                .iter()
                .find(|p| {
                    p.action == "pickup"
                        && p.item == e.item
                        && p.x.zip(p.y).is_some_and(|(px, py)| (px - pos.x).hypot(py - pos.y) < 160.)
                })
                .map_or(i32::MAX, |p| p.tick)
                .min(next_round(e.tick));
            drops.push(Drop {
                start: e.tick,
                end,
                item: e.item.clone(),
                pos: pos.into(),
                yaw: owner.map_or((i * 47 % 360) as f32, |p| p.yaw + 70.),
                planted: false,
            });
        }
        // A CT carrying a kit drops it on death; it lies there until someone else's kit appears nearby.
        for k in &kills {
            let k: &Kill = k;
            let Some(p) = feet(k.victim, k.tick - 1) else { continue };
            if !p.kit {
                continue;
            }
            let end = next_round(k.tick);
            let taken = tracks
                .iter()
                .filter(|t| t.id != k.victim)
                .filter_map(|t| {
                    let i = t.poses.partition_point(|q| q.tick <= k.tick);
                    t.poses[i..]
                        .windows(2)
                        .take_while(|w| w[1].tick < end)
                        .find(|w| !w[0].kit && w[1].kit && w[1].pos().distance(p.pos()) < 96.)
                        .map(|w| w[1].tick)
                })
                .min()
                .unwrap_or(end);
            drops.push(Drop { start: k.tick, end: taken, item: "defuser".into(), pos: p.xyz, yaw: p.yaw + 35., planted: false });
        }
        for (i, (tick, event, pos)) in bomb.iter().enumerate() {
            let planted = event == "finish_plant" || event == "plant";
            if event != "drop" && !planted {
                continue;
            }
            let end = if planted {
                bomb[i+1..].iter().find(|b| matches!(b.1.as_str(), "defuse" | "exploded"))
                    .map_or(i32::MAX, |b| b.0).min(next_round(*tick))
            } else {
                bomb[i + 1..].iter().map(|b| b.0).next().unwrap_or(i32::MAX).min(next_round(*tick))
            };
            drops.push(Drop { start: *tick, end, item: "c4".into(), pos: *pos, yaw: 0., planted });
        }
        drops.extend(decoys.iter().map(|e| Drop {
            start: e.start,
            end: e.end + (crate::grenades::DECOY_CASING_TAIL * hz).round() as i32,
            item: "decoy".into(), pos: e.pos, yaw: 0., planted: false
        }));
        drops.sort_by_key(|d| d.start);
        // The sound plays at the attacker's origin: the nearest pawn is the attacker.
        let stabs = heavy.iter().filter_map(|&(tick, pos)| {
            let at = Vec3::from(pos);
            tracks.iter().filter_map(|t| Some((t.id, t.at(tick as f32)?.pos().distance(at))))
                .filter(|(_, d)| *d < 48.).min_by(|a, b| a.1.total_cmp(&b.1)).map(|(id, _)| (tick, id))
        }).collect();
        let demo = Demo {
            smoke_data: crate::smoke::network::read(&parser, &effects, last).unwrap_or_else(|e| {
                eprintln!("Using map-derived smoke fields: {e}");
                vec![]
            }),
            stabs,
            decoys,
            detonations,
            hz,
            tracks,
            rounds,
            items,
            kills,
            effects,
            shots,
            impacts,
            flashes,
            bomb,
            flights,
            drops,
            hurts,
        };
        eprintln!(
            "Decoded {} rounds, {} players, {} kills, {} effects in {:.2?}",
            demo.rounds.len(),
            demo.tracks.len(),
            demo.kills.len(),
            demo.effects.len(),
            now.elapsed()
        );
        if let Some(file) = cache
            && let Ok(bytes) = bincode::serialize(&demo)
        {
            let tmp = file.with_extension(format!("{}.tmp", std::process::id()));
            let _ = fs::create_dir_all(file.parent().unwrap());
            if fs::write(&tmp, bytes).is_ok() {
                let _ = fs::rename(tmp, file);
            }
        }
        Ok(demo)
    }
    pub fn name(&self, id: u64) -> &str {
        self.tracks
            .iter()
            .find(|p| p.id == id)
            .map_or("World", |p| &p.name)
    }
    pub fn round_at(&self, t: f32) -> usize {
        self.rounds
            .partition_point(|r| r.start as f32 <= t)
            .saturating_sub(1)
    }
    pub fn end(&self) -> f32 {
        self.rounds.last().unwrap().end as f32 + 4. * self.hz
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn weapon_sound_reads_origin_and_name() {
        // CS_UM_WeaponSound as recorded at he_molly 1910: entidx 393, origin, name, timestamp.
        let mut msg = vec![8, 137, 3];
        for (key, v) in [(21u8, -1313.6f32), (29, 2213.4), (37, 38.4)] {
            msg.push(key);
            msg.extend(v.to_le_bytes());
        }
        let name = b"Weapon_Knife.Swish.Heavy";
        msg.extend([42, name.len() as u8]);
        msg.extend(name);
        msg.extend([53, 0, 200, 153, 66]);
        let (pos, sound) = weapon_sound(&msg).unwrap();
        assert_eq!(pos, [-1313.6, 2213.4, 38.4]);
        assert_eq!(sound, "Weapon_Knife.Swish.Heavy");
        assert!(weapon_sound(&msg[..10]).is_none());
    }
    fn pair() -> Track {
        Track {
            id: 1,
            name: String::new(),
            gloves: [0; 2],
            poses: vec![
                Pose {
                    tick: 120,
                    xyz: [0.; 3],
                    yaw: 179.,
                    pitch: 10.,
                    eye: 64.,
                    hp: 100,
                    ..Default::default()
                },
                Pose {
                    tick: 121,
                    xyz: [2., 4., 8.],
                    yaw: -179.,
                    pitch: 30.,
                    eye: 62.,
                    hp: 0,
                    ..Default::default()
                },
            ],
        }
    }
    #[test]
    fn sample_between_ticks() {
        let tr = pair();
        let p = tr.at(120.5).unwrap();
        assert_eq!(p.xyz, [1., 2., 4.]);
        assert_eq!(p.yaw, 180.);
        assert_eq!(p.pitch, 20.);
        assert_eq!(p.eye, 63.);
        assert_eq!(p.hp, 100);
        assert_eq!(tr.at(121.).unwrap().hp, 0);
        assert!(p.forward().x < 0. && p.forward().z < 0.);
    }
    #[test]
    fn no_interpolation_over_respawns_or_gaps() {
        let mut tr = pair();
        tr.poses[1].xyz[0] = 1000.;
        assert_eq!(tr.at(120.9).unwrap().xyz, [0.; 3]);
        tr.poses[1].tick = 240;
        assert!(tr.at(119.).is_none());
        assert!(tr.at(140.).is_none());
        assert!(tr.at(300.).is_none());
    }
    #[test]
    fn compact_track_round_trip() {
        let tr = pair();
        let bytes = bincode::serialize(&tr).unwrap();
        let loaded: Track = bincode::deserialize(&bytes).unwrap();
        assert_eq!(loaded.at(120.5).unwrap().yaw, 180.);
    }
    #[test]
    #[ignore = "Set DUST_TEST_DEMO to a local 5v5 Dust II demo"]
    fn real_match() -> Result<()> {
        let d = Demo::load(Path::new(&std::env::var_os("DUST_TEST_DEMO").unwrap()))?;
        assert!(d.tracks.len() >= 10 && !d.kills.is_empty());
        assert!(d.rounds.windows(2).all(|rs| rs[0].start < rs[1].start));
        assert!(d.shots.windows(2).all(|ss| ss[0].0 <= ss[1].0));
        assert_eq!(d.items[0], "");
        let fires: Vec<_> = d.effects.iter().filter(|e| !e.smoke).collect();
        for e in &fires {
            assert!(e.flames.windows(2).all(|f| f[0].0 <= f[1].0));
            assert!(e.flames.iter().all(|(tick, p)| (e.start..=e.end).contains(tick) && Vec3::from(*p).is_finite()));
        }
        eprintln!("{} infernos, {} with positions, {} incendiaries", fires.len(),
            fires.iter().filter(|e| !e.flames.is_empty()).count(),
            fires.iter().filter(|e| e.incendiary).count());
        assert!(d.tracks.iter().flat_map(|t| &t.poses).any(|p| p.clip.is_some_and(|n| n > 0)));
        let poses = || d.tracks.iter().flat_map(|t| &t.poses);
        assert!(poses().all(|p| (5.0..=120.0).contains(&p.fov) && (0.0..=1.0).contains(&p.duck)));
        let deep = poses().filter(|p| p.scoped && p.fov < 30.).count();
        let partial = poses().filter(|p| p.duck > 0. && p.duck < 1.).count();
        let punch = poses().filter(|p| p.punch.is_some_and(|a| a[0].abs() > 0.1)).count();
        eprintln!("{deep} high zoom, {partial} intermediate crouch, {punch} view punch samples");
        let mut paths = HashMap::new();
        for &(tick, _, kind, id) in &d.flights {
            if let Some((prev, earlier)) = paths.insert(id, (tick, kind)) {
                assert_eq!(earlier, kind);
                assert!(tick >= prev && tick - prev <= 64);
            }
        }
        eprintln!("{} throws, {} input shots, {} plants, {} defuse attempts", paths.len(),
            d.shots.len(), d.bomb.iter().filter(|e| e.1 == "finish_plant").count(),
            d.tracks.iter().flat_map(|t| &t.poses).filter(|p| p.defuse_since == Some(p.tick)).count());
        for tr in &d.tracks {
            assert!(tr.poses.windows(2).all(|p| p[0].tick <= p[1].tick));
            assert!(tr.poses.iter().all(|p| (p.item as usize) < d.items.len()));
        }
        let live = d.rounds[0].live as f32;
        assert!(
            d.tracks
                .iter()
                .filter_map(|p| p.at(live))
                .filter(|p| p.hp > 0)
                .count()
                >= 8
        );
        Ok(())
    }
}
