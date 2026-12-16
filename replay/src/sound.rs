//! Game audio. CS2 sound events are read from the installed `soundevents/*.vsndevts_c`,
//! their `.vsnd` files decoded once on a background thread, and played with distance
//! attenuation and stereo pan relative to the camera. All cues come from demo data, so the
//! sound is deterministic: scrubbing or seeking never replays the skipped span.
use crate::demo::{Demo, Effect, GRENADES};
use glam::{Vec2, Vec3};
use heatel::{Budget, DirSource, Resource, Sound, Vpk, kv3::Value};
use rodio::{OutputStream, Sink, Source, buffer::SamplesBuffer};
use std::{
    collections::HashMap,
    io::Cursor,
    path::PathBuf,
    sync::{
        Arc, Mutex, OnceLock,
        mpsc::{Receiver, Sender, channel},
    },
    time::Duration,
};

/// One sound the demo implies: a tick, event names to try in order, and where it happens.
pub struct Cue {
    pub tick: i32,
    pub events: Vec<String>,
    pub pos: Vec3,
    /// Who made it, so the POV player's own sounds play centred.
    pub owner: u64,
    /// Client-only animation sounds are audible to their owner alone.
    pub local: bool,
}

enum Cmd {
    Play { events: Vec<String>, pos: Vec3, eye: Vec3, right: Vec3, own: bool, speed: f32, seed: usize, window: Option<LoopWindow> },
    Transport { playing: bool, speed: f32 },
    Mix(usize),
    Flush(Sender<usize>),
    Stop,
}

static AUDIO: OnceLock<Sender<Cmd>> = OnceLock::new();

/// Starts the audio thread for the game folder. Silent (no error) if there's no output device.
pub fn init(dir: PathBuf, benchmark: bool) {
    if AUDIO.get().is_some() {
        return;
    }
    let (tx, rx) = channel();
    if AUDIO.set(tx).is_ok() {
        std::thread::Builder::new()
            .name("audio".into())
            .spawn(move || {
                if let Err(e) = run(dir, rx, benchmark) {
                    eprintln!("Audio off: {e:#}");
                }
            })
            .ok();
    }
}
pub fn stop() {
    if let Some(tx) = AUDIO.get() {
        let _ = tx.send(Cmd::Stop);
    }
}
const MIX_RATE: u32 = 48_000;

/// Benchmark frames play at demo time, independent of the display refresh
/// rate. Drain the audio worker at scene boundaries to include its cost.
pub fn mix_benchmark(seconds: f32, flush: bool) {
    let Some(tx) = AUDIO.get() else { return };
    if seconds > 0. {
        let _ = tx.send(Cmd::Mix((seconds * MIX_RATE as f32).round() as usize));
    }
    if flush {
        let (reply, result) = channel();
        if tx.send(Cmd::Flush(reply)).is_ok()
            && let Ok(count) = result.recv_timeout(std::time::Duration::from_secs(2)) {
            eprintln!("Benchmark audio: {count} cues mixed");
        }
    }
}
pub fn transport(playing: bool, speed: f32) {
    if let Some(tx) = AUDIO.get() {
        let _ = tx.send(Cmd::Transport { playing, speed });
    }
}
pub fn play(c: &Cue, eye: Vec3, right: Vec3, pov: u64, speed: f32, won: bool) {
    let own = c.owner == pov && pov != 0;
    if c.local && !own { return }
    if let Some(tx) = AUDIO.get() {
        // A seek must not change the sample selected for the same cue.
        use std::hash::{DefaultHasher, Hash, Hasher};
        let mut h = DefaultHasher::new();
        (c.tick, c.owner, &c.events, c.pos.to_array().map(f32::to_bits)).hash(&mut h);
        let seed = h.finish() as usize;
        let mut events = c.events.clone();
        if events[0] == "Music.WonRound.valve_cs2_01" && !won && pov != 0 {
            events[0] = "Music.LostRound.valve_cs2_01".into();
        }
        let _ = tx.send(Cmd::Play { events, pos: c.pos, eye, right, own, speed, seed, window: None });
    }
}

static LISTENER: Mutex<(Vec3, Vec3)> = Mutex::new((Vec3::ZERO, Vec3::Y));

#[derive(Clone, Copy, Debug, PartialEq)]
struct LoopWindow {
    age: f32,
    left: f32,
}

fn fire_window(e: &Effect, prev: Option<f32>, now: f32, hz: f32) -> Option<LoopWindow> {
    let (start, end) = (e.start as f32, e.end as f32);
    if e.smoke || now < start || now >= end || prev.is_some_and(|t| t >= start) {
        return None;
    }
    Some(LoopWindow { age: (now - start) / hz, left: (end - now) / hz })
}

/// A missing previous tick means the old sinks were cleared, e.g. after a seek.
pub fn ambience(d: &Demo, prev: Option<f32>, now: f32, eye: Vec3, right: Vec3, speed: f32) {
    let Some(tx) = AUDIO.get() else { return };
    if let Ok(mut listener) = LISTENER.lock() {
        *listener = (eye, right);
    }
    for e in &d.effects {
        if let Some(window) = fire_window(e, prev, now, d.hz) {
            let _ = tx.send(Cmd::Play {
                events: vec!["Inferno.Loop".into()], pos: e.pos.into(), eye, right, own: false,
                speed, seed: e.start as usize, window: Some(window),
            });
        }
    }
}

/// Read interleaved frames directly from the decode cache. Looping and seeking
/// never allocate a buffer proportional to an effect's lifetime.
struct Clip {
    samples: Arc<[f32]>,
    channels: u16,
    rate: u32,
    cursor: usize,
    remaining: usize,
}

impl Clip {
    fn new(samples: Arc<[f32]>, channels: u16, rate: u32, window: Option<LoopWindow>) -> Self {
        let ch = channels as usize;
        let frames = samples.len() / ch;
        let (cursor, remaining) = match window {
            Some(w) if frames > 0 => (
                ((w.age * rate as f32).round() as usize % frames) * ch,
                ((w.left * rate as f32).round() as usize).saturating_mul(ch),
            ),
            _ => (0, frames * ch),
        };
        Self { samples, channels, rate, cursor, remaining }
    }
}

impl Iterator for Clip {
    type Item = f32;
    fn next(&mut self) -> Option<f32> {
        if self.remaining == 0 { return None }
        let sample = self.samples[self.cursor];
        self.cursor += 1;
        if self.cursor == self.samples.len() { self.cursor = 0; }
        self.remaining -= 1;
        Some(sample)
    }
}

impl Source for Clip {
    fn current_frame_len(&self) -> Option<usize> { None }
    fn channels(&self) -> u16 { self.channels }
    fn sample_rate(&self) -> u32 { self.rate }
    fn total_duration(&self) -> Option<Duration> { None }
}

fn stereo(pos: Vec3, eye: Vec3, right: Vec3, volume: f32, own: bool) -> [f32; 2] {
    let to = pos - eye;
    let dist = to.length();
    let gain = if own { 0.9 } else { volume.min(1.3) / (1. + (dist / 520.).powf(1.6)) };
    let pan = if own || dist < 1. { 0. } else { to.normalize().dot(right).clamp(-1., 1.) * 0.8 };
    [1. - pan, 1. + pan].map(|v| v.sqrt() * gain * 0.6)
}

struct Event {
    files: Vec<String>,
    base: Option<String>,
    distant: Option<String>,
    volume: f32,
}
fn collect(v: &Value) -> Option<Event> {
    let o = v.as_object()?;
    let mut files = vec![];
    let (mut base, mut volume) = (None, 1.);
    for (k, x) in o.iter() {
        if k.starts_with("vsnd_files") {
            match x.as_array() {
                Some(a) => files.extend(a.iter().filter_map(|s| s.as_str().map(str::to_owned))),
                None => files.extend(x.as_str().map(str::to_owned)),
            }
        } else if k == "base" {
            base = x.as_str().map(|s| s.to_ascii_lowercase());
        } else if k == "volume" {
            volume = x.as_f64().unwrap_or(1.) as f32;
        }
    }
    let distant = o.iter().filter(|(k,_)| k.starts_with("soundevent_"))
        .flat_map(|(_,v)| v.as_array().unwrap_or_default()).filter_map(Value::as_str)
        .map(str::to_ascii_lowercase).find(|s| s.ends_with("distant"));
    Some(Event { files, base, volume, distant })
}

fn run(dir: PathBuf, rx: Receiver<Cmd>, benchmark: bool) -> anyhow::Result<usize> {
    let mute = benchmark || std::env::var_os("DUST_MUTE").is_some();
    let output = if mute { None } else { Some(OutputStream::try_default()?) };
    let (input, mut mix) = rodio::dynamic_mixer::mixer::<f32>(2, MIX_RATE);
    let mut mixed = 0usize;
    let src = DirSource::new(dir);
    let pak = Vpk::open(&src, "pak01_dir.vpk")?;
    let mut events: HashMap<String, Event> = HashMap::new();
    for e in pak.entries().filter(|e| e.ext() == "vsndevts_c") {
        let Ok(b) = pak.read(&src, e) else { continue };
        let Ok(r) = Resource::parse(&b) else { continue };
        let Some(Ok(root)) = r.data() else { continue };
        let Some(o) = root.as_object() else { continue };
        for (name, v) in o.iter() {
            if let Some(ev) = collect(v) {
                events.insert(name.to_ascii_lowercase(), ev);
            }
        }
    }
    eprintln!("Audio: {} sound events", events.len());
    let mut decoded: HashMap<String, Option<(u16, u32, std::sync::Arc<[f32]>)>> = HashMap::new();
    let mut sinks: Vec<Sink> = vec![];
    // DUST_MUTE: resolve and decode everything but play silently (testing). DUST_AUDIO_LOG: print each cue.
    let log = std::env::var_os("DUST_AUDIO_LOG").is_some();
    for cmd in rx {
        if let Cmd::Mix(frames) = cmd {
            for sample in mix.by_ref().take(frames * 2) {
                std::hint::black_box(sample);
            }
            continue;
        }
        if let Cmd::Flush(reply) = cmd {
            let _ = reply.send(mixed);
            continue;
        }
        if let Cmd::Transport { playing, speed } = cmd {
            if speed > 2. {
                sinks.clear();
            } else {
                for sink in &sinks {
                    sink.set_speed(speed);
                    if playing { sink.play() } else { sink.pause() }
                }
            }
            continue;
        }
        let Cmd::Play { events: names, pos, eye, right, own, speed, seed, window } = cmd else {
            sinks.clear();
            continue;
        };
        let to = pos - eye;
        let dist = to.length();
        let music = names[0].starts_with("Music.");
        // Resolve the first known event, following `base` for files it inherits.
        let Some((files, volume)) = names.iter().find_map(|name| {
            let mut key = name.to_ascii_lowercase();
            if !own && dist >= 1500.
                && let Some(far) = &events.get(&key)?.distant
                && events.get(far).is_some_and(|ev| !ev.files.is_empty()) {
                key = far.clone();
            }
            let volume = events.get(&key)?.volume;
            for _ in 0..4 {
                let ev = events.get(&key)?;
                if !ev.files.is_empty() {
                    return Some((ev.files.clone(), volume));
                }
                key = ev.base.clone()?;
            }
            None
        }) else {
            continue;
        };
        let file = &files[seed % files.len()];
        let clip = decoded.entry(file.clone()).or_insert_with(|| {
            let path = format!("{}_c", file.trim_end_matches("_c"));
            let bytes = pak.read_file(&src, &path).ok()?;
            let sound = Sound::parse(&bytes, &mut Budget::default()).ok()?;
            let dec = rodio::Decoder::new(Cursor::new(sound.file().into_owned())).ok()?;
            let (ch, rate) = (dec.channels(), dec.sample_rate());
            let samples: Vec<f32> = dec.convert_samples().collect();
            Some((ch, rate, samples.into()))
        });
        let Some((ch, rate, data)) = clip.clone() else { continue };
        if log {
            eprintln!("sound {} -> {file}", names[0]);
        }
        let levels = stereo(pos, eye, right, volume, own);
        if !music && window.is_none() && levels[0].max(levels[1]) < 0.009 {
            continue;
        }
        let sink = if let Some((_, out)) = &output {
            let Ok(sink) = Sink::try_new(out) else { continue };
            sink
        } else if benchmark {
            let (sink, source) = Sink::new_idle();
            input.add(source);
            mixed += 1;
            sink
        } else {
            continue;
        };
        sink.set_speed(speed);
        if music {
            // Keep the music kit stereo. Limit the intro to a stinger and fade its tail.
            let frames = (rate as usize * 4).min(data.len()/ch as usize);
            let mut samples = data[..frames*ch as usize].to_vec();
            for (i,frame) in samples.rchunks_exact_mut(ch as usize).take(rate as usize/3).enumerate() {
                for sample in frame { *sample *= 3.*i as f32/rate as f32; }
            }
            sink.set_volume(0.32);
            sink.append(SamplesBuffer::new(ch, rate, samples));
        } else {
            let src = Clip::new(data, ch, rate, window);
            let spatial = rodio::source::ChannelVolume::new(src, levels.to_vec());
            if window.is_some() {
                sink.append(spatial.periodic_access(Duration::from_millis(25), move |s| {
                    if let Ok(listener) = LISTENER.try_lock() {
                        let [l, r] = stereo(pos, listener.0, listener.1, volume, false);
                        s.set_volume(0, l);
                        s.set_volume(1, r);
                    }
                }));
            } else {
                sink.append(spatial);
            }
        }
        sinks.retain(|s| !s.empty());
        if sinks.len() >= 48 {
            sinks.remove(0);
        }
        sinks.push(sink);
    }
    Ok(decoded.values().flatten().count())
}

fn weapon_events(item: &str) -> Vec<String> {
    let name = match item {
        "m4a1_silencer" | "m4a1s" => return vec!["Weapon_M4A1.Silenced".into(), "Weapon_M4A1S.Single".into()],
        "usp_silencer" | "usp" => return vec!["Weapon_USP.SilencedShot".into(), "Weapon_USP.Single".into()],
        "m4a1" | "m4a4" => "M4A1",
        "glock" | "glock18" => "Glock",
        "deagle" => "DEagle",
        "hkp2000" => "HKP2000",
        "fiveseven" => "FiveSeven",
        "galilar" => "GalilAR",
        "elite" => "Elite",
        "cz75a" => "CZ75A",
        "p250" => "P250",
        "revolver" => "Revolver",
        s if s.starts_with("knife") || s == "bayonet" => return vec!["Weapon_Knife.Slash".into()],
        s => return vec![format!("Weapon_{}.Single", s.to_ascii_uppercase()), format!("Weapon_{s}.Single")],
    };
    vec![format!("Weapon_{name}.Single")]
}

/// Every sound cue in the match, sorted by tick.
pub fn cues(d: &Demo, map: &crate::surfaces::Surfaces) -> Vec<Cue> {
    let mut out = vec![];
    for round in &d.rounds {
        for (tick,kind) in [(round.start,"StartRound"),(round.end,"WonRound")] {
            out.push(Cue { local:false, tick, events:vec![format!("Music.{kind}.valve_cs2_01")],
                pos:Vec3::ZERO, owner:0 });
        }
    }
    let track = |id: u64| d.tracks.iter().find(|t| t.id == id);
    for &(tick, id) in &d.shots {
        let Some(p) = track(id).and_then(|t| t.at(tick as f32)) else { continue };
        let item = d.items.get(p.item as usize).map_or("", String::as_str);
        if GRENADES.iter().any(|g| item.contains(&g[..4])) || item.contains("grenade") || item == "c4" {
            continue;
        }
        out.push(Cue { local: false, tick, events: weapon_events(item), pos: p.eyes(), owner: id });
    }
    for k in &d.kills {
        let Some(p) = track(k.victim).and_then(|t| t.at(k.tick as f32 - 1.)) else { continue };
        let hit = if k.head && p.helmet {
            vec!["Player.DeathHeadShotArmor.Onlooker".into(), "Player.DeathHeadShot.Dink".into()]
        } else if k.head {
            vec!["Player.DeathHeadShot.Onlooker".into(), "Player.DeathHeadShot.Dink".into()]
        } else {
            vec!["Player.DeathBody.Onlooker".into(), "Player.DeathBody.Flesh".into()]
        };
        out.push(Cue { local: false, tick: k.tick, events: hit, pos: p.eyes(), owner: 0 });
        out.push(Cue { local: false, tick: k.tick, events: vec!["Player.Death".into()], pos: p.eyes(), owner: k.victim });
    }
    // Non-fatal hits: body thud or the helmet/head dink, heard from the victim.
    for &(tick, victim, _, _, head) in &d.hurts {
        if d.kills.iter().any(|k| k.tick == tick && k.victim == victim) {
            continue;
        }
        let Some(p) = track(victim).and_then(|t| t.at(tick as f32)) else { continue };
        let prior = track(victim).and_then(|t| t.at(tick as f32 - 1.)).unwrap_or(p);
        let events = if head && prior.helmet {
            vec!["Player.DamageHeadShotArmor.Onlooker".into(), "Player.DamageHeadShot.Onlooker".into()]
        } else if head {
            vec!["Player.DamageHeadShot.Onlooker".into()]
        } else if prior.armor > 0 {
            vec!["Player.DamageBodyArmor.Onlooker".into(), "Player.DamageBody.Onlooker".into()]
        } else {
            vec!["Player.DamageBody.Onlooker".into(), "Player.DamageBodyArmor.Onlooker".into(), "Player.DeathBody.Onlooker".into()]
        };
        out.push(Cue { local: false, tick, events, pos: p.eyes(), owner: 0 });
    }
    // Footsteps: running players step twice per stride cycle; walking and crouching are silent.
    for t in &d.tracks {
        for p in t.poses.iter().filter(|p| p.defuse_since == Some(p.tick)) {
            out.push(Cue { local: false, tick: p.tick, events: vec!["c4.disarmstart".into()], pos: p.pos(), owner: t.id });
        }
        for w in t.poses.windows(2) {
            let (a, b) = (w[0], w[1]);
            if a.hp == 0 || b.hp == 0 || b.tick != a.tick + 1 { continue }
            if a.air_since < 0 && b.air_since >= 0 && b.xyz[2] > a.xyz[2] {
                out.push(Cue { local: false, tick: b.tick, events: vec!["Default.WalkJump".into()], pos: b.pos(), owner: t.id });
            }
            if a.air_since >= 0 && b.air_since < 0 {
                out.push(Cue { local: false, tick: b.tick, events: vec![format!("Land_{}.StepLeft",map.ground(b.pos())), "Land_Concrete.StepLeft".into()], pos: b.pos(), owner: t.id });
                continue;
            }
            if b.hp == 0 || b.air_since >= 0 || b.eye < 60. || Vec2::from(b.velocity).length() < 135. {
                continue;
            }
            if (a.cycle * 2.).floor() != (b.cycle * 2.).floor() {
                let side = if b.ct { "CT" } else { "T" };
                // CS2 only defines StepLeft events; each picks among many samples.
                out.push(Cue { local: false, tick: b.tick, events: vec![format!("{side}_{}.StepLeft",map.ground(b.pos())), format!("{side}_Concrete.StepLeft")], pos: b.pos(), owner: t.id });
            }
        }
    }
    // Grenade bounces: where a flight's vertical velocity flips from falling to rising, or its
    // horizontal direction turns sharply between consecutive samples.
    {
        let mut paths: HashMap<i32, Vec<(i32, Vec3, u8)>> = HashMap::new();
        for &(tick, pos, kind, id) in &d.flights {
            paths.entry(id).or_default().push((tick, pos.into(), kind));
        }
        for path in paths.values_mut() {
            path.sort_by_key(|p| p.0);
            for w in path.windows(3) {
                let (a, b, c) = (w[0].1, w[1].1, w[2].1);
                if w[2].0 - w[0].0 > 16 {
                    continue;
                }
                let (v1, v2) = (b - a, c - b);
                let flip = v1.z < -0.5 && v2.z > 0.2;
                let turn = v1.truncate().length() > 2. && v2.truncate().length() > 1. && v1.truncate().normalize().dot(v2.truncate().normalize()) < 0.3;
                if flip || turn {
                    let ev = match w[1].2 { 0 => "SmokeGrenade.Bounce", 1 => "Flashbang.Bounce", 3 => "Molotov.Bounce", 4 => "IncGrenade.Bounce", 5 => "Flashbang.Bounce", _ => "HEGrenade.Bounce" };
                    out.push(Cue { local: false, tick: w[1].0, events: vec![ev.into()], pos: b, owner: 0 });
                }
            }
        }
    }
    for &(tick,pos,kind) in &d.detonations {
        let events: &[&str] = match kind {
            1 => &["Flashbang.Explode"],
            2 => &["BaseGrenade.Explode", "HEGrenade.Detonate"],
            5 => &["Flashbang.Bounce"],
            _ => continue,
        };
        out.push(Cue { local:false, tick, events:events.iter().map(|s|s.to_string()).collect(), pos:pos.into(), owner:0 });
    }
    for decoy in &d.decoys {
        let item = track(decoy.owner).and_then(|tr|tr.at(decoy.start as f32)).map(|p| {
            let id = if p.primary!=0 {p.primary} else {p.secondary};
            if id!=0 {d.items[id as usize].as_str()} else if p.ct {"hkp2000"} else {"glock"}
        }).unwrap_or("glock");
        for tick in decoy.pulses(d.hz) {
            out.push(Cue {local:false,tick,events:weapon_events(item),pos:decoy.pos.into(),owner:0});
        }
    }
    for e in &d.effects {
        let events: &[&str] = if e.smoke { &["BaseSmokeEffect.Sound", "SmokeGrenade.Detonate", "Smoke.Emit"] } else { &["Molotov.Start", "Inferno.Start"] };
        out.push(Cue { local: false, tick: e.start, events: events.iter().map(|s| s.to_string()).collect(), pos: e.pos.into(), owner: 0 });
        if e.end > e.start {
            let end = if e.smoke { "SmokeGrenade.Clear" } else { "Inferno.FadeOut" };
            out.push(Cue { local: false, tick: e.end, events: vec![end.into()], pos: e.pos.into(), owner: 0 });
        }
    }
    for (tick, event, pos) in &d.bomb {
        let events: &[&str] = match event.as_str() {
            "start_plant" => &["c4.initiate"],
            "finish_plant" | "plant" => &["c4.plant"],
            "defuse" | "defused" => &["c4.disarmfinish"],
            "exploded" => &["c4.explode", "C4.Explode"],
            "begin_defuse" => &["c4.disarmstart", "C4.DisarmStart"],
            _ => continue,
        };
        out.push(Cue { local: false, tick: *tick, events: events.iter().map(|s| s.to_string()).collect(), pos: (*pos).into(), owner: 0 });
    }
    // Planted bomb beeps speed up from about once a second to ten a second over 40 s.
    for (i, (tick, event, pos)) in d.bomb.iter().enumerate() {
        if event != "finish_plant" && event != "plant" {
            continue;
        }
        let round = d.round_at(*tick as f32);
        let end = d.bomb[i + 1..].iter().find(|e| matches!(e.1.as_str(), "defuse" | "defused" | "exploded"))
            .map_or(i32::MAX, |b| b.0).min(d.rounds[round].end);
        let mut s = 0f32;
        while s < 40. {
            let at = *tick + (s * d.hz) as i32;
            if at >= end {
                break;
            }
            let beep = if s >= 30. { "C4.PlantSoundB_10sec" } else { "C4.PlantSoundB" };
            out.push(Cue { local: false, tick: at, events: vec![beep.into(), "C4.PlantSound".into()], pos: (*pos).into(), owner: 0 });
            s += 0.1 + 0.9 * (1. - s / 40.).powf(1.5);
        }
    }
    out.sort_by_key(|c| c.tick);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn seeking_into_fire_resumes_once_and_stops_at_end() {
        let e = Effect { start: 64, end: 384, pos: [0.; 3], incendiary: false, smoke: false, flames: vec![] };
        assert_eq!(fire_window(&e, Some(63.), 64., 64.), Some(LoopWindow { age: 0., left: 5. }));
        assert_eq!(fire_window(&e, Some(64.), 65., 64.), None);
        assert_eq!(fire_window(&e, None, 384., 64.), None);
        let window = fire_window(&e, None, 272., 64.);
        assert_eq!(window, Some(LoopWindow { age: 3.25, left: 1.75 }));
        let samples = Arc::from([1., 2., 3., 4., 5., 6., 7., 8.]);
        let clip = Clip::new(samples, 2, 4, window);
        assert_eq!(clip.collect::<Vec<_>>(), [3.,4.,5.,6.,7.,8.,1.,2.,3.,4.,5.,6.,7.,8.]);
    }

    #[test]
    fn turning_reverses_stereo_and_distance_reduces_volume() {
        let [l, r] = stereo(Vec3::Y, Vec3::ZERO, Vec3::Y, 1., false);
        assert!(l < r);
        assert_eq!(stereo(Vec3::Y, Vec3::ZERO, -Vec3::Y, 1., false), [r, l]);
        assert!(stereo(Vec3::Y * 2000., Vec3::ZERO, Vec3::Y, 1., false)[1] < r * 0.2);
    }

    #[test]
    #[ignore = "Set CS2_GAME_DIR and DUST_MUTE to check installed audio"]
    fn installed_audio_variants() -> anyhow::Result<()> {
        assert!(std::env::var_os("DUST_MUTE").is_some());
        let (tx,rx) = channel();
        let names = [
            ("Weapon_AK47.Single",100.), ("Weapon_AK47.Single",2400.),
            ("CT_Sand.StepLeft",0.), ("T_Wood.StepLeft",0.), ("Land_SolidMetal.StepLeft",0.),
            ("Music.StartRound.valve_cs2_01",0.), ("Music.WonRound.valve_cs2_01",0.),
            ("Music.LostRound.valve_cs2_01",0.), ("Inferno.Loop",0.),
            ("Inferno.FadeOut",0.), ("SmokeGrenade.Clear",0.)
        ];
        for (name,distance) in names {
            tx.send(Cmd::Play { events:vec![name.into()], pos: Vec3::X*distance,
                eye:Vec3::ZERO, right:Vec3::Y, own:false, speed:1.,seed:0, window:None })?;
        }
        drop(tx);
        let count = run(std::env::var_os("CS2_GAME_DIR").unwrap().into(),rx,false)?;
        assert_eq!(count,names.len());
        Ok(())
    }
}
