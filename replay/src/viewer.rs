use crate::{
    actors,
    demo::{Demo, Pose},
    render::{Renderer, View},
};
use eframe::egui::{
    self, Align2, Color32 as Color, FontId, Key, Rect, RichText, Sense, Stroke, ViewportCommand,
    pos2, vec2,
};
use glam::{Mat4, Vec3};
#[path = "hud.rs"]
mod hud;
#[path = "stats.rs"]
mod stats;
#[path = "overlay.rs"]
mod overlay;
pub use hud::init as init_hud;
use std::{sync::Arc, time::Instant};

/// CS2 keeps the death cam this long after the kill tick, then cuts to the killer's eyes
/// (reference area5/death: kill at 13682, death cam through 13879, killer from 13880).
const DEATH_HOLD: f32 = 3.09;
/// CS2 shows the "match start" alert for about this long after round 1 goes live or a demo
/// skip lands in round 1, fading out over the last half second (reference he_molly, he5, mo2).
const BANNER_SECS: f32 = 2.8;
pub const ACCENT: Color = Color::from_rgb(99, 228, 203);
const CT: Color = Color::from_rgb(119, 193, 255);
const T: Color = Color::from_rgb(255, 185, 101);
const MUTED: Color = Color::from_rgb(150, 166, 186);
fn team(ct: bool) -> Color {
    if ct { CT } else { T }
}
fn clock(s: f32) -> String {
    let s = s.max(0.).ceil() as i32;
    format!("{}:{:02}", s / 60, s % 60)
}

pub struct Viewer {
    d: Demo,
    t: f32,
    residual: f32,
    ambience_tick: Option<f32>,
    playing: bool,
    speed: f32,
    player: usize,
    free: Option<Pose>,
    last: Instant,
    /// Frame-rate cap (DUST_FPS_CAP; 60 by default for benchmark and screenshot runs, 0 = off) and
    /// how long this frame slept for it, so benchmark times only count real work.
    cap: Option<f32>,
    slept: f32,
    full: bool,
    clean: bool,
    transport: bool,
    auto: bool,
    rate: f32,
    bench: Option<Vec<f32>>,
    zoom_cuts: Vec<(usize, i32)>,
    cues: Vec<crate::sound::Cue>,
    hud_ready: bool,
    textures: hud::Textures,
    scores: stats::History,
    impacts: Vec<crate::impacts::Impact>,
    scorches: Vec<crate::grenades::Scorch>,
    clouds: Vec<crate::smoke::Cloud>,
    corpses: Vec<crate::models::Corpse>,
    shots: Option<Shots>,
    /// Tick where playback last landed after a seek (CS2 replays the round-1 alert then).
    banner_from: f32,
    /// Per flight: thrower side (CT) and first tick.
    trail_sides: std::collections::HashMap<i32, (bool, i32)>,
}
/// DUST_SHOTS=<dir> with DUST_SHOT_TICKS=a,b,c: paused screenshots at fixed ticks, then exit.
struct Shots {
    dir: std::path::PathBuf,
    /// Remaining ticks, next one last.
    ticks: Vec<f32>,
    /// DUST_SHOT_CAMS=name=tick:x,y,z,pitch,yaw[:player[:from]];... : named shots, each with its
    /// own free camera, optionally the spectated player (HUD) and the tick the CS2 recording
    /// started from.
    named: Vec<(String, f32, Pose, Option<String>, Option<f32>)>,
    /// DUST_SHOT_FROM=<tick>: the tick the CS2 reference recording started from (its last demo
    /// skip); seek-dependent HUD such as the round-1 alert counts from there. Default: each shot.
    from: Option<f32>,
    /// Player the shots start on (--player), before following kills like CS2's spectator.
    base: Option<usize>,
    /// The current named shot's spectated player.
    player: Option<usize>,
    /// Tick being captured, frames rendered at it, screenshot requested.
    at: Option<(f32, u32, bool)>,
    /// DUST_SHOT_CAM=x,y,z,pitch,yaw: a fixed free camera (eye position) instead of True view.
    cam: Option<Pose>,
    /// File name of the named shot being captured.
    name: Option<String>,
}
impl Shots {
    fn from_env() -> Option<Self> {
        let dir = std::path::PathBuf::from(std::env::var_os("DUST_SHOTS")?);
        let mut ticks: Vec<f32> = std::env::var("DUST_SHOT_TICKS")
            .unwrap_or_default()
            .split(',')
            .filter_map(|t| t.trim().parse().ok())
            .collect();
        ticks.reverse();
        let mut named: Vec<_> = std::env::var("DUST_SHOT_CAMS")
            .unwrap_or_default()
            .split(';')
            .filter_map(|e| {
                let (name, rest) = e.trim().split_once('=')?;
                let mut parts = rest.splitn(4, ':');
                let tick: f32 = parts.next()?.trim().parse().ok()?;
                let n: Vec<f32> = parts.next()?.split(',').filter_map(|x| x.trim().parse().ok()).collect();
                let player = parts.next().map(str::to_owned).filter(|p| !p.is_empty());
                let from = parts.next().and_then(|f| f.trim().parse().ok());
                (n.len() == 5).then(|| (name.to_string(), tick, Pose { xyz: [n[0], n[1], n[2]], pitch: n[3], yaw: n[4], ..Pose::default() }, player, from))
            })
            .collect();
        named.reverse();
        if ticks.is_empty() && named.is_empty() {
            return None;
        }
        let _ = std::fs::create_dir_all(&dir);
        let cam = std::env::var("DUST_SHOT_CAM").ok().and_then(|v| {
            let n: Vec<f32> = v.split(',').filter_map(|x| x.trim().parse().ok()).collect();
            (n.len() == 5).then(|| Pose { xyz: [n[0], n[1], n[2]], pitch: n[3], yaw: n[4], ..Pose::default() })
        });
        let from = std::env::var("DUST_SHOT_FROM").ok().and_then(|f| f.trim().parse().ok());
        Some(Self { dir, ticks, named, at: None, cam, name: None, from, base: None, player: None })
    }
}
fn save_png(path: &std::path::Path, image: &egui::ColorImage) -> anyhow::Result<()> {
    let [w, h] = image.size;
    let rgb: Vec<u8> = image.pixels.iter().flat_map(|px| { let [r, g, b, _] = px.to_array(); [r, g, b] }).collect();
    let mut png = png::Encoder::new(std::io::BufWriter::new(std::fs::File::create(path)?), w as u32, h as u32);
    png.set_color(png::ColorType::Rgb);
    png.set_depth(png::BitDepth::Eight);
    png.write_header()?.write_image_data(&rgb)?;
    Ok(())
}
impl Viewer {
    pub fn new(d: Demo, bench: bool) -> Self {
        let t = d.rounds[0].live as f32;
        let player = d
            .tracks
            .iter()
            .position(|p| p.at(t).is_some_and(|p| p.hp > 0))
            .unwrap_or_default();
        let cues = vec![];
        let mut zoom_cuts = Vec::new();
        if bench && std::env::var("DUST_BENCH_CHASE").is_ok_and(|v| v == "zoom") {
            for (slot, track) in d.tracks.iter().enumerate() {
                for pair in track.poses.windows(2) {
                    if pair[0].fov >= 30. && pair[1].fov < 30. && pair[1].scoped {
                        zoom_cuts.push((slot, pair[1].tick));
                    }
                }
            }
            zoom_cuts.sort_by_key(|&(_, tick)| tick);
        }
        Self {
            trail_sides: overlay::trail_sides(&d),
            impacts: vec![],
            scorches: vec![],
            clouds: vec![],
            corpses: vec![],
            hud_ready: false,
            textures: hud::Textures::default(),
            scores: stats::History::new(&d),
            cues,
            d,
            t,
            residual: 0.,
            ambience_tick: None,
            playing: bench || std::env::var_os("DUST_AUTOPLAY").is_some(),
            speed: 1.,
            player,
            free: None,
            last: Instant::now(),
            cap: match std::env::var("DUST_FPS_CAP").ok().and_then(|v| v.parse::<f32>().ok()) {
                Some(c) => (c > 0.).then_some(c),
                None => (bench || std::env::var_os("DUST_SHOTS").is_some()).then_some(60.),
            },
            slept: 0.,
            full: false,
            clean: false,
            transport: true,
            auto: true,
            rate: 0.,
            bench: bench.then(Vec::new),
            zoom_cuts,
            shots: if bench { None } else { Shots::from_env() },
            banner_from: t,
        }
    }
    pub fn prepare_scene(&mut self, renderer: &Renderer) {
        self.scorches = crate::grenades::Scorch::collect(&self.d, &renderer.surfaces);
        self.clouds = crate::smoke::prepare(&self.d, &renderer.surfaces);
        self.impacts = crate::impacts::collect(&self.d,&renderer.surfaces);
        self.corpses = renderer.models.corpses(&self.d, &renderer.surfaces);
        self.cues = crate::sound::cues(&self.d, &renderer.surfaces);
        renderer.models.animation_cues(&self.d, &mut self.cues);
    }
    /// Opens at a given demo tick and in a given player's eyes (DemoLab passes the moment
    /// shown in its 2D replay). Out-of-range ticks are clamped; an unknown player is ignored.
    /// `player` is a SteamID64 or a player name (case-insensitive).
    pub fn start_at(&mut self, tick: Option<f32>, player: Option<&str>) {
        if let Some(t) = tick {
            let first = self.d.rounds.first().map_or(0., |r| r.start as f32);
            self.t = t.clamp(first, self.d.end());
            self.banner_from = self.t;
        }
        if let Some(i) = player.and_then(|who| {
            let id = who.parse::<u64>().ok();
            self.d.tracks.iter().position(|p| Some(p.id) == id)
                .or_else(|| self.d.tracks.iter().position(|p| p.name.eq_ignore_ascii_case(who)))
        }) {
            self.player = i;
            self.free = None;
            // Staying with that player after their death is what "open in their eyes" means.
            self.auto = false;
        }
    }
    /// Tick at which track `i` died this round, if dead at `t`: its kill event, else the first
    /// tick after its last living pose.
    fn death_tick(&self, i: usize, t: f32) -> Option<i32> {
        let track = &self.d.tracks[i];
        if track.at(t).is_some_and(|p| p.hp > 0) {
            return None;
        }
        let n = track.poses.partition_point(|p| p.tick as f32 <= t);
        let last = track.poses[..n].iter().rev().find(|p| p.hp > 0)?;
        if last.tick < self.d.rounds[self.d.round_at(t)].start {
            return None;
        }
        let kill = self.d.kills.iter().rev().find(|k| k.victim == track.id && k.tick > last.tick && k.tick as f32 <= t);
        Some(kill.map_or(last.tick + 1, |k| k.tick))
    }
    /// Who CS2's spectator shows at `t` when it started on track `i`: a dead player's death cam
    /// for DEATH_HOLD, then their killer if alive, else the next living player; repeated, so a
    /// killer who dies in turn hands over to their own killer (area5/death: Ze-Chrome- to
    /// Neko-chłopak to gurt). Depends only on demo data, so seeking reproduces it.
    fn observed(&self, mut i: usize, t: f32) -> usize {
        let n = self.d.tracks.len();
        for _ in 0..n {
            let Some(died) = self.death_tick(i, t) else { return i };
            let at = died as f32 + DEATH_HOLD * self.d.hz;
            if t < at {
                return i;
            }
            let id = self.d.tracks[i].id;
            let alive = |j: usize| self.d.tracks[j].at(at).is_some_and(|p| p.hp > 0);
            let killer = self.d.kills.iter().rev().find(|k| k.victim == id && k.tick == died).map(|k| k.killer);
            let next = killer
                .filter(|&k| k != id && k != 0)
                .and_then(|k| self.d.tracks.iter().position(|p| p.id == k))
                .filter(|&j| alive(j))
                .or_else(|| (1..n).map(|s| (i + s) % n).find(|&j| alive(j)));
            match next {
                Some(j) => i = j,
                None => return i,
            }
        }
        i
    }
    fn switch(&mut self, step: isize) {
        let n = self.d.tracks.len() as isize;
        for i in 1..=n {
            let j = (self.player as isize + i * step).rem_euclid(n) as usize;
            if self.d.tracks[j].at(self.t).is_some_and(|p| p.hp > 0) {
                self.player = j;
                self.free = None;
                break;
            }
        }
    }
    fn toggle_free(&mut self) {
        if self.free.take().is_none()
            && let Some(mut p) = self.d.tracks[self.player].at(self.t)
        {
            p.xyz = p.eyes().into();
            p.eye = 0.;
            p.scoped = false;
            self.free = Some(p);
        }
    }
    fn keys(&mut self, ctx: &egui::Context, dt: f32) {
        let key = |k| ctx.input(|i| i.key_pressed(k));
        if key(Key::Space) {
            self.toggle_play()
        }
        if key(Key::H) {
            self.clean = !self.clean
        }
        if key(Key::F2) && ctx.input(|i| i.modifiers.shift) {
            self.transport = !self.transport;
        }
        if key(Key::F11) || (self.full && key(Key::Escape)) {
            self.full = !self.full;
            ctx.send_viewport_cmd(ViewportCommand::Fullscreen(self.full));
        }
        if key(Key::F) {
            self.toggle_free()
        }
        // Tab is held for the scoreboard, as in CS2; brackets cycle living players.
        if key(Key::CloseBracket) {
            self.switch(1)
        }
        if key(Key::OpenBracket) {
            self.switch(-1)
        }
        for (i, k) in [
            Key::Num1,
            Key::Num2,
            Key::Num3,
            Key::Num4,
            Key::Num5,
            Key::Num6,
            Key::Num7,
            Key::Num8,
            Key::Num9,
            Key::Num0,
        ]
        .into_iter()
        .enumerate()
        {
            if i < self.d.tracks.len() && key(k) {
                self.player = i;
                self.free = None
            }
        }
        let round = self.d.round_at(self.t);
        if key(Key::ArrowUp) {
            self.t = self.d.rounds[round.saturating_sub(1)].live as f32
        }
        if key(Key::ArrowDown) {
            self.t = self.d.rounds[(round + 1).min(self.d.rounds.len() - 1)].live as f32
        }
        for (k, dir) in [(Key::ArrowLeft, -1.), (Key::ArrowRight, 1.)] {
            if key(k) {
                if ctx.input(|i| i.modifiers.shift) {
                    self.playing = false;
                    self.t = self.t.round() + dir
                } else {
                    self.t += dir * self.d.hz * 5.
                }
            }
        }
        if let Some(p) = &mut self.free {
            let axis =
                |a, b| ctx.input(|i| i.key_down(a) as i32 as f32 - i.key_down(b) as i32 as f32);
            let f = p.forward();
            let step = f * axis(Key::W, Key::S)
                + f.cross(Vec3::Z).normalize_or_zero() * axis(Key::D, Key::A)
                + Vec3::Z * axis(Key::E, Key::Q);
            let speed = if ctx.input(|i| i.modifiers.shift) {
                1200.
            } else {
                420.
            };
            if step != Vec3::ZERO {
                p.xyz = (p.pos() + step.normalize() * dt * speed).into();
                ctx.request_repaint()
            }
        }
    }
    /// CS2 death cam (CalcDeathCamView): after the spectated player dies the camera orbits their
    /// corpse without the viewmodel. Pivot: the ragdoll origin (pelvis) 14 units up; it backs away
    /// along the dead pawn's recorded view angles, growing 48 units/s up to 96, and a hull trace
    /// against the map stops it in front of walls. CS:GO started at 16 units; CS2 already shows
    /// the falling back from about 48 (area5/death 13690: torso 300 px tall).
    /// Returns that pose and the seconds since death, within the current round.
    fn death_cam(&self, renderer: &Renderer) -> Option<(Pose, f32)> {
        const DEAD_VIEW_HEIGHT: f32 = 14.;
        const CHASE_MIN: f32 = 48.;
        const CHASE_MAX: f32 = 96.;
        const CHASE_SPEED: f32 = 48.;
        const WALL_OFFSET: f32 = 6.;
        const LIMB_CLEAR: f32 = 14.;
        const LIMB_REACH: f32 = 30.;
        let track = &self.d.tracks[self.player];
        if track.at(self.t).is_some_and(|p| p.hp > 0) {
            return None;
        }
        let i = track.poses.partition_point(|p| p.tick as f32 <= self.t);
        let last = track.poses[..i].iter().rev().find(|p| p.hp > 0)?;
        if last.tick < self.d.rounds[self.d.round_at(self.t)].start {
            return None;
        }
        let age = (self.t - last.tick as f32) / self.d.hz;
        let mut p = *last;
        // The demo keeps recording the dead pawn's view angles: the death cam turns with them.
        if let Some(now) = track.at(self.t) {
            p.yaw = now.yaw;
            p.pitch = now.pitch;
        }
        p.scoped = false;
        p.punch = None;
        p.fov = 90.;
        let (pelvis, limbs) = renderer.models.corpse_origin(&self.d, self.t, self.player, &self.corpses)
            .unwrap_or((p.pos() + Vec3::Z * 8., vec![]));
        let origin = pelvis + Vec3::Z * DEAD_VIEW_HEIGHT;
        let back = -p.forward();
        let mut chase = (CHASE_MIN + CHASE_SPEED * age).min(CHASE_MAX);
        // A limb swinging out toward the camera would fill the view: stop in front of any that
        // comes within LIMB_CLEAR of the line of sight well behind the pivot (limbs near the
        // pivot are what the death cam frames).
        for b in limbs {
            let v = b - origin;
            let s = v.dot(back);
            let h = (v - back * s).length();
            if s > LIMB_REACH && h < LIMB_CLEAR && s < chase + LIMB_CLEAR {
                chase = chase.min(s - (LIMB_CLEAR * LIMB_CLEAR - h * h).sqrt());
            }
        }
        // Hull trace (+-6 box): the box centre stops WALL_OFFSET short of a wall it meets head-on.
        let side = back.cross(Vec3::Z).normalize_or(Vec3::X);
        let up = side.cross(back);
        for (a, b) in [(0., 0.), (1., 1.), (1., -1.), (-1., 1.), (-1., -1.)] {
            let start = origin + (side * a + up * b) * WALL_OFFSET;
            if let Some(hit) = renderer.surfaces.cast(start, back, chase + WALL_OFFSET) {
                chase = chase.min((hit.pos.distance(start) - WALL_OFFSET).max(0.));
            }
        }
        let eye = origin + back * chase;
        p.xyz = (eye - Vec3::Z * p.eye).into();
        Some((p, age))
    }
    /// POV damage intensity in [0, 1], decaying over `secs`.
    fn hurt(&self, secs: f32) -> f32 {
        if self.free.is_some() {
            return 0.;
        }
        let id = self.d.tracks[self.player].id;
        let lo = self.d.hurts.partition_point(|h| (h.0 as f32) < self.t - secs * self.d.hz);
        self.d.hurts[lo..]
            .iter()
            .take_while(|h| h.0 as f32 <= self.t)
            .filter(|h| h.1 == id)
            .map(|h| (h.3 as f32 / 60.).min(1.) * (1. - (self.t - h.0 as f32) / (secs * self.d.hz)))
            .fold(0., f32::max)
    }
    /// Keep camera motion separate from recorded aim and world animation.
    fn punch(&self, mut p: Pose) -> (Pose, f32) {
        if self.free.is_some() {
            p.fov = 90.;
            return (p, 0.);
        }
        if let Some([pitch, yaw, roll]) = p.punch {
            p.pitch = (p.pitch + pitch).clamp(-89.9, 89.9);
            p.yaw += yaw;
            return (p, roll);
        }
        let id = self.d.tracks[self.player].id;
        let hz = self.d.hz;
        let lo = self.d.shots.partition_point(|s| (s.0 as f32) < self.t - hz * 0.4);
        let kick: f32 = self.d.shots[lo..]
            .iter()
            .take_while(|s| s.0 as f32 <= self.t)
            .filter(|s| s.1 == id)
            .map(|s| 0.9 * (-(self.t - s.0 as f32) / hz * 14.).exp())
            .sum();
        p.pitch -= kick.min(3.5);
        let shake = self.hurt(0.35);
        if shake > 0. {
            let w = self.t / hz * 47.;
            p.pitch += shake * 2.2 * w.sin();
            p.yaw += shake * 1.6 * (w * 1.37).cos();
        }
        (p, 0.)
    }
    fn toggle_play(&mut self) {
        if self.t >= self.d.end() {
            self.t = self.d.rounds[0].live as f32;
        }
        self.playing = !self.playing;
    }
    fn controls(&mut self, ctx: &egui::Context) -> bool {
        let mut open = false;
        egui::TopBottomPanel::top("top").show(ctx, |ui| {
            ui.horizontal_centered(|ui| {
                ui.set_height(42.);
                ui.label(RichText::new("  DUST II").strong().size(17.).color(ACCENT));
                ui.separator();
                if ui
                    .selectable_label(self.free.is_none(), "True view")
                    .clicked()
                {
                    self.free = None
                }
                if ui
                    .selectable_label(self.free.is_some(), "Free cam")
                    .on_hover_text(
                        "F   ·   Drag to look, WASD to move, Q/E down/up, Shift to boost",
                    )
                    .clicked()
                    && self.free.is_none()
                {
                    self.toggle_free()
                }
                egui::ComboBox::from_id_salt("player")
                    .width(168.)
                    .selected_text(&self.d.tracks[self.player].name)
                    .show_ui(ui, |ui| {
                        for (i, tr) in self.d.tracks.iter().enumerate() {
                            let p = tr.at(self.t);
                            let text = format!(
                                "{}    {}    {} HP",
                                (i + 1) % 10,
                                tr.name,
                                p.map_or(0, |p| p.hp)
                            );
                            if ui
                                .selectable_label(
                                    i == self.player,
                                    RichText::new(text).color(p.map_or(MUTED, |p| team(p.ct))),
                                )
                                .clicked()
                            {
                                self.player = i;
                                self.free = None;
                            }
                        }
                    });
                ui.checkbox(&mut self.auto, "Follow alive")
                    .on_hover_text("Switch to a living player after death");
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    open = ui
                        .button("Open demo")
                        .on_hover_text("Ctrl+O   ·   Drop a .dem anywhere")
                        .clicked();
                    if ui
                        .button("Cinema")
                        .on_hover_text("H to hide or restore controls   ·   F11 fullscreen")
                        .clicked()
                    {
                        self.clean = true
                    }
                    ui.label(
                        RichText::new(if self.playing {
                            format!("{:.0} fps", self.rate)
                        } else {
                            "Paused".into()
                        })
                        .monospace()
                        .color(MUTED),
                    );
                });
            });
        });
        egui::TopBottomPanel::bottom("transport")
            .frame(egui::Frame::none().fill(Color::from_rgb(14, 16, 19)).inner_margin(egui::Margin::symmetric(0., 4.)))
            .show(ctx, |ui| {
            ui.add_space(6.);
            self.timeline(ui);
            ui.add_space(7.);
        });
        open
    }
    /// CS2 demo-playback panel: whole-match scrub bar with round dividers, winner marks and
    /// kill ticks, then transport buttons, speed and the tick readout.
    fn timeline(&mut self, ui: &mut egui::Ui) {
        let d = &self.d;
        let (first, last) = (d.rounds[0].start as f32, d.end());
        let span = (last - first).max(1.);
        let (rect, res) = ui.allocate_exact_size(vec2(ui.available_width(), 30.), Sense::click_and_drag());
        let bar = rect.shrink2(vec2(10., 11.));
        let x = |t: f32| bar.left() + bar.width() * ((t - first) / span).clamp(0., 1.);
        let paint = ui.painter().clone();
        paint.rect_filled(bar, 1., Color::from_rgb(58, 62, 68));
        paint.rect_filled(Rect::from_min_max(bar.min, pos2(x(self.t), bar.bottom())), 1., Color::from_rgb(214, 214, 214));
        let ri = d.round_at(self.t);
        for (i, r) in d.rounds.iter().enumerate() {
            let x0 = x(r.start as f32);
            if i > 0 {
                paint.line_segment([pos2(x0, bar.top() - 4.), pos2(x0, bar.bottom() + 4.)], Stroke::new(1_f32, Color::from_black_alpha(200)));
            }
            let x1 = x(r.end as f32);
            let win = if r.ct { hud::CT_TEXT } else { hud::T_TEXT };
            paint.circle_filled(pos2(x1, bar.top() - 5.), 2.5, win);
            if i == ri {
                let next = d.rounds.get(i + 1).map_or(last, |n| n.start as f32);
                paint.rect_stroke(Rect::from_min_max(pos2(x0, bar.top() - 2.), pos2(x(next), bar.bottom() + 2.)), 1., Stroke::new(1_f32, Color::from_white_alpha(90)));
            }
        }
        let mut hovered = None;
        for k in &d.kills {
            let kx = x(k.tick as f32);
            paint.line_segment([pos2(kx, bar.bottom() + 1.), pos2(kx, bar.bottom() + 6.)], Stroke::new(1_f32, Color::from_rgb(220, 70, 60)));
            if res.hover_pos().is_some_and(|p| (p.x - kx).abs() < 2.5 && p.y > bar.center().y) {
                hovered = Some((k.tick, k.killer, format!("{}   ›   {}   ·   {}", d.name(k.killer), d.name(k.victim), k.item)));
            }
        }
        let hz = d.hz;
        if let Some((tick, killer, tip)) = hovered {
            res.clone().on_hover_text(tip);
            if res.clicked() {
                self.t = (tick as f32 - 2. * hz).max(first);
                if let Some(i) = self.d.tracks.iter().position(|p| p.id == killer) {
                    self.player = i;
                    self.free = None;
                }
            }
        } else if let Some(pos) = res.interact_pointer_pos() {
            self.t = first + ((pos.x - bar.left()) / bar.width()).clamp(0., 1.) * span;
        }
        paint.circle_filled(pos2(x(self.t), bar.center().y), 5., Color::WHITE);

        let ri = self.d.round_at(self.t);
        let live = self.d.rounds[ri].live as f32;
        let status = {
            let (d, r) = (&self.d, &self.d.rounds[ri]);
            format!("Round {}   {}   Tick {} / {}", r.num, clock((self.t - r.start as f32) / d.hz), self.t as i32, d.end() as i32)
        };
        const SHORTCUTS: &str = "Space   Play / pause
← →   Seek 5 s   ·   Shift for one tick
↑ ↓   Round   ·   [ ]   Prev / next alive   ·   Tab   Scoreboard
1–0   Player   ·   F   Free camera
Click a red tick to watch a kill
Shift+F2   Playback panel   ·   H   Cinema   ·   F11   Fullscreen";
        ui.horizontal(|ui| {
            ui.add_space(6.);
            ui.spacing_mut().item_spacing.x = 2.;
            let glyph = |ui: &mut egui::Ui, s: &str, tip: &str| ui.add_sized([34., 26.], egui::Button::new(RichText::new(s).size(15.))).on_hover_text(tip).clicked();
            if glyph(ui, "⏮", "Previous round   ·   ↓") {
                let i = ri.saturating_sub(if self.t - live < self.d.hz * 2. { 1 } else { 0 });
                self.t = self.d.rounds[i].live as f32;
            }
            if glyph(ui, "⏪", "Back 5 s   ·   ←") {
                self.t -= self.d.hz * 5.;
            }
            if glyph(ui, if self.playing { "⏸" } else { "▶" }, "Play / pause   ·   Space") {
                self.toggle_play()
            }
            if glyph(ui, "⏩", "Forward 5 s   ·   →") {
                self.t += self.d.hz * 5.;
            }
            if glyph(ui, "⏭", "Next round   ·   ↑") {
                if let Some(n) = self.d.rounds.get(ri + 1) {
                    self.t = n.live as f32;
                }
            }
            ui.add_space(12.);
            for sp in [0.25, 0.5, 1., 2., 4., 8.] {
                let label = RichText::new(format!("{sp}x")).size(13.);
                if ui.add_sized([40., 26.], egui::Button::new(label).selected(self.speed == sp)).clicked() {
                    self.speed = sp
                }
            }
            ui.add_space(14.);
            ui.label(RichText::new(status).monospace().color(MUTED));
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                ui.add_space(8.);
                ui.label(RichText::new("Shortcuts ?").color(MUTED)).on_hover_text(SHORTCUTS);
            });
        });
    }
    pub fn ui(&mut self, ctx: &egui::Context, renderer: &Arc<Renderer>) -> bool {
        self.slept = 0.;
        if let Some(cap) = self.cap {
            let wait = 1. / cap - self.last.elapsed().as_secs_f32();
            if wait > 0. {
                // Measure the real sleep: Windows often oversleeps, and that must not count as work.
                let before = Instant::now();
                std::thread::sleep(std::time::Duration::from_secs_f32(wait));
                self.slept = before.elapsed().as_secs_f32();
            }
        }
        hud::setup(ctx, &mut self.hud_ready, &mut self.textures);
        // Debug: DUST_CAPTURE_UI=<dir> saves whole-window screenshots (HUD included) in benchmark mode.
        if let (Some(dir), Some(n)) = (std::env::var_os("DUST_CAPTURE_UI"), self.bench.as_ref().map(Vec::len)) {
            if n % 90 == 60 {
                ctx.send_viewport_cmd(ViewportCommand::Screenshot);
            }
            ctx.input(|i| {
                for e in &i.events {
                    if let egui::Event::Screenshot { image, .. } = e {
                        let mut out = Vec::with_capacity(image.pixels.len() * 4 + 8);
                        out.extend((image.size[0] as u32).to_le_bytes());
                        out.extend((image.size[1] as u32).to_le_bytes());
                        for px in &image.pixels {
                            out.extend(px.to_array());
                        }
                        let _ = std::fs::write(std::path::Path::new(&dir).join(format!("ui{n}.rgba")), out);
                    }
                }
            });
        }
        self.shoot(ctx);
        let dt = self.last.elapsed().as_secs_f32();
        self.last = Instant::now();
        if dt > 0. && dt < 0.1 {
            self.rate = if self.rate == 0. {
                1. / dt
            } else {
                1. / (0.94 / self.rate + 0.06 * dt)
            }
        }
        let before = self.t;
        let transport = (self.playing, self.speed);
        if self.playing {
            // Preserve sub-tick precision at high refresh rates late in a match.
            let step = dt.min(0.25) * self.speed * self.d.hz + self.residual;
            let next = self.t + step;
            self.residual = step - (next - self.t);
            self.t = next;
        }
        let advanced = self.t;
        self.keys(ctx, dt.min(0.05));
        let open = !self.clean && self.transport && self.controls(ctx);
        self.t = self.t.clamp(self.d.rounds[0].start as f32, self.d.end());
        if self.t >= self.d.end() {
            self.playing = false
        }
        if let Some(samples) = &mut self.bench {
            // Work time only: the cap's sleep is not part of the frame's cost.
            samples.push((dt - self.slept).max(0.) * 1000.);

            let i = samples.len();
            // Reproducible in-motion sequence through different players and rounds.
            let k = &self.d.kills;
            if !self.zoom_cuts.is_empty() {
                let (player, tick) = self.zoom_cuts[(i / 90 * 7) % self.zoom_cuts.len()];
                self.player = player;
                self.t = tick as f32 + ((i % 90) as f32 - 40.) * self.d.hz / 180.;
            } else if !k.is_empty() {
                let event = &k[((i / 90) * 13) % k.len()];
                self.t = (event.tick as f32 - (90 - i % 90) as f32 * self.d.hz / 60.)
                    .max(self.d.rounds[0].start as f32);
                self.player = self
                    .d
                    .tracks
                    .iter()
                    .position(|p| p.id == event.killer)
                    .unwrap_or(0);
                let victim = std::env::var("DUST_BENCH_CHASE").is_ok_and(|v| v == "victim" || v == "hit");
                if victim {
                    // Look at the body after the kill.
                    self.t = event.tick as f32 + if std::env::var("DUST_BENCH_CHASE").is_ok_and(|v| v == "hit") {
                        (i % 90) as f32 * self.d.hz / 600.
                    } else { (i % 90) as f32 * self.d.hz / 45. };
                }
                let subject = if victim {
                    self.d.tracks.iter().find(|p| p.id == event.victim).and_then(|p| p.at(event.tick as f32 - 1.))
                } else {
                    self.d.tracks[self.player].at(self.t)
                };
                if std::env::var("DUST_BENCH_CHASE").is_ok_and(|v| v == "smoke")
                    && let Some((tick,center)) = self.d.detonations.iter().filter_map(|&(at,p,k)| {
                        if k != 2 { return None }
                        self.d.effects.iter().filter(|e| e.smoke && e.start <= at && at < e.end)
                            .map(|e| Vec3::from(e.pos) + Vec3::Z * 78.)
                            .find(|&c| Vec3::from(p).distance(c) < 185.)
                            .map(|c| (at,c))
                    }).cycle().nth(i / 270)
                {
                    // Same camera before, during and after a nearby blast.
                    let phase = [-0.75, -0.22, 1.36][(i / 90) % 3];
                    self.t = tick as f32 + (phase + (i % 90) as f32 / 100.) * self.d.hz;
                    if i == 1 || i % 270 == 0 {
                        // Prefer an unobstructed angle, including in the tunnels.
                        let mut best = 0.;
                        for n in 0..12 {
                            let mut camera = Pose { yaw: n as f32 * 30., pitch: 14., ..Pose::default() };
                            let dir = -camera.forward();
                            let distance = renderer.surfaces.cast(center,dir,380.)
                                .map_or(380., |hit| hit.pos.distance(center));
                            if distance > best {
                                camera.xyz = (center + dir * (distance-12.).max(1.)).into();
                                self.free = Some(camera);
                                best = distance;
                            }
                            if best >= 380. { break }
                        }
                    }
                } else if std::env::var("DUST_BENCH_CHASE").is_ok_and(|v| v=="burst") && !self.d.detonations.is_empty() {
                    let (tick,pos,kind) = self.d.detonations[(i/90*7)%self.d.detonations.len()];
                    self.t=tick as f32+(i%90) as f32*self.d.hz/if kind==1 {780.}else{420.};
                    self.free=Some(Pose { xyz:(Vec3::from(pos)+Vec3::new(-245.,-106.,82.)).into(),
                        yaw:24.,pitch:14.,..Pose::default() });
                } else if std::env::var("DUST_BENCH_CHASE").is_ok_and(|v| v == "fire")
                    && let Some(e) = self.d.effects.iter().filter(|e| !e.smoke).cycle().nth(i / 90)
                {
                    self.t = e.start as f32 + (i % 90) as f32 * self.d.hz / 45.;
                    self.free = Some(Pose {
                        xyz: (Vec3::from(e.pos) + Vec3::new(-235., -104., 99.)).into(),
                        yaw: 24., pitch: 16., ..Pose::default()
                    });
                } else if std::env::var("DUST_BENCH_CHASE").is_ok_and(|v| v == "nade") && !self.d.flights.is_empty() {
                    // Follow a grenade: pick a throw, step through its flight.
                    let f = &self.d.flights;
                    let s = &f[((i / 90) * 7919) % f.len()];
                    let path: Vec<_> = f.iter().filter(|p| p.3 == s.3 && (p.0 - s.0).abs() < 64 * 6).collect();
                    let k = path[(i % 90 * path.len() / 90).min(path.len() - 1)];
                    self.t = k.0 as f32;
                    if std::env::var_os("DUST_BENCH_LANDED").is_some() {
                        // Hold on the landing spot and watch what it does.
                        let end = path.last().unwrap();
                        self.t = end.0 as f32 + (i % 90) as f32 * self.d.hz / 45.;
                    }
                    if let Some(mut c) = self.d.tracks[0].at(self.d.tracks[0].poses[0].tick as f32) {
                        let at = if std::env::var_os("DUST_BENCH_LANDED").is_some() { path.last().unwrap().1 } else { k.1 };
                        let back = if std::env::var_os("DUST_BENCH_LANDED").is_some() { Vec3::new(-260., -110., 90.) } else { Vec3::new(-45., -20., 2.) };
                        c.xyz = (Vec3::from(at) + back - Vec3::Z * c.eye).into();
                        c.yaw = 24.;
                        c.pitch = if std::env::var_os("DUST_BENCH_LANDED").is_some() { 14. } else { 0. };
                        c.scoped = false;
                        self.free = Some(c);
                    }
                } else if std::env::var_os("DUST_BENCH_CHASE").is_some()
                    && let Some(mut c) = subject
                {
                    // Debug chase camera: look at the killer's body from behind-right.
                    let (sn, cs) = c.yaw.to_radians().sin_cos();
                    let back = c.pos() - Vec3::new(cs, sn, 0.) * 95. + Vec3::new(sn, -cs, 0.) * 35.;
                    let top = std::env::var("DUST_BENCH_CHASE").is_ok_and(|v| v == "top" || v == "victim");
                    c.xyz = (back + Vec3::Z * if top { 160. } else { 0. }).into();
                    c.pitch = if top { 50. } else { 14. };
                    c.yaw -= 15.;
                    self.free = Some(c);
                }
            }
            if i == 990 {
                let times = &mut samples[90..];
                times.sort_by(f32::total_cmp);
                let mean = times.iter().sum::<f32>() / times.len() as f32;
                eprintln!(
                    "900 frames at {:?} px, mean {mean:.2} ms ({:.1} FPS), median {:.2} ms, p95 {:.2} ms, p99 {:.2} ms",
                    ctx.screen_rect().size() * ctx.pixels_per_point(),
                    1000. / mean,
                    times[450],
                    times[855],
                    times[891]
                );
                ctx.send_viewport_cmd(ViewportCommand::Close);
            }
        }
        // Check for a seek after applying keyboard and timeline input. Even a
        // one-tick step invalidates sounds from the previous point in time.
        let elapsed = (self.t - before) / self.d.hz;
        let seek = if let Some(samples) = &self.bench {
            samples.len() == 1 || samples.len() % 90 == 0 || !(0.0..0.5).contains(&elapsed)
        } else {
            self.t != advanced || elapsed >= 0.5 || self.t >= self.d.end()
        };
        if seek {
            self.residual = 0.;
            self.banner_from = self.t;
            crate::sound::stop();
        }
        if seek || self.speed > 2. {
            self.ambience_tick = None;
        }
        if self.playing && self.speed <= 2. {
            let view = self.free.or_else(|| self.d.tracks.get(self.player).and_then(|p| p.at(self.t)));
            if let Some(p) = view {
                let right = p.forward().cross(Vec3::Z).normalize_or_zero();
                crate::sound::ambience(&self.d, self.ambience_tick, self.t, p.eyes(), right, self.speed);
                self.ambience_tick = Some(self.t);
                if !seek && transport.0 && self.t > before {
                    let pov = if self.free.is_some() { 0 } else { self.d.tracks[self.player].id };
                    let first = self.cues.partition_point(|c| c.tick as f32 <= before);
                    for c in self.cues[first..].iter().take_while(|c| c.tick as f32 <= self.t) {
                        crate::sound::play(c, p.eyes(), right, pov, self.speed, p.ct == self.d.rounds[self.d.round_at(c.tick as f32)].ct);
                    }
                }
            }
        }
        if transport != (self.playing, self.speed) {
            crate::sound::transport(self.playing, self.speed);
        }
        if let Some(samples) = &self.bench {
            crate::sound::mix_benchmark(if seek { 0. } else { elapsed }, samples.len() % 90 == 89);
        }
        let poses: Vec<_> = self.d.tracks.iter().map(|p| p.at(self.t)).collect();
        if self.auto && self.free.is_none() && self.playing {
            self.player = self.observed(self.player, self.t);
        }
        egui::CentralPanel::default()
            .frame(egui::Frame::none())
            .show(ctx, |ui| {
                let (rect, res) = ui.allocate_exact_size(ui.available_size(), Sense::drag());
                if res.dragged()
                    && let Some(p) = &mut self.free
                {
                    p.yaw -= res.drag_delta().x * 0.2;
                    p.pitch = (p.pitch + res.drag_delta().y * 0.2).clamp(-89., 89.);
                }
                let dead = if self.free.is_none() { self.death_cam(renderer) } else { None };
                let Some(p) = self.free.or(dead.map(|d| d.0)).or(poses[self.player]) else {
                    ui.painter().text(
                        rect.center(),
                        Align2::CENTER_CENTER,
                        "No view at this tick   ·   ] to switch player",
                        FontId::proportional(17.),
                        Color::WHITE,
                    );
                    return;
                };
                let (p, roll) = self.punch(p);
                let forward = p.forward();
                let eye = p.eyes();
                let fov = p.fov.clamp(5., 120.);
                let vfov = 2. * ((fov.to_radians() * 0.5).tan() * 0.75).atan();
                let camera = Mat4::from_rotation_z(roll.to_radians()) * Mat4::look_to_rh(eye, forward, Vec3::Z);
                let vp = Mat4::perspective_rh_gl(vfov, rect.aspect_ratio(), 1.5, 11000.) * camera;
                let mut dynamic = Vec::with_capacity(3);
                let smokes = crate::smoke::frame(&self.d, &self.clouds, self.t);
                let mut sprites = actors::sprites(&self.d,self.t);
                let mut lights = vec![];
                crate::grenades::append(&mut sprites, &mut lights, &self.d, self.t, &self.scorches);
                crate::impacts::append(&mut sprites,&self.impacts,&self.d,self.t,eye);
                let draws=renderer.models.draws(&self.d,self.t,&poses,&self.corpses,(self.free.is_none() && dead.is_none()).then_some(self.player),Some(self.player),eye);
                // Fill only untouched depth pixels with a horizon gradient.
                let slope = (vfov * 0.5).tan() * forward.truncate().length();
                for [x, y] in [[-1., -1.], [3., -1.], [-1., 3.]] {
                    dynamic.push(crate::world::Vertex {
                        xyz: [x, y, 0.999999],
                        uv: [forward.z + y * slope, 0.],
                        light: [0; 2],
                        tint: [0; 4],
                        layer: -2000.,
                        detail: -1.,
                        blend: [0; 4],
                    });
                }
                renderer.paint(
                    ui,
                    rect,
                    View {
                        vp,
                        eye,
                        dynamic,
                        draws,
                        hands: Mat4::perspective_rh_gl(2. * ((68_f32.to_radians() * 0.5).tan() * 0.75).atan(), rect.aspect_ratio(), 0.5, 400.)
                            * camera,
                        hands_model: Mat4::from_translation(eye)
                            * Mat4::from_rotation_z(p.yaw.to_radians())
                            * Mat4::from_rotation_y(p.pitch.to_radians())
                            // CS2 default viewmodel_presetpos 1: viewmodel_offset_x 2.5, y 0, z -1.5
                            // (right, forward, up), here as forward, left, up.
                            * Mat4::from_translation(Vec3::new(0., -2.5, -1.5)),
                        sync_gpu: self.bench.is_some(),
                        smokes,
                        sprites,
                        lights,
                        desaturate: {
                            let r = &self.d.rounds[self.d.round_at(self.t)];
                            crate::render::freeze_grey(r.start as f32, r.live as f32, self.t)
                        },
                        capture: self.bench.as_ref().filter(|s| s.len() % 90 == 60).and_then(|s| {
                            let dir = std::env::var_os("DUST_CAPTURE")?;
                            Some(std::path::Path::new(&dir).join(format!("frame{}.rgba", s.len())))
                        }),
                    },
                );
                let paint = ui.painter();
                self.trails(paint, rect, vp);
                self.tags(ui, rect, vp, eye, &poses);
                // CS2 marks hits with a red glow on the attacker's side only (no full frame),
                // also during the death cam.
                if self.free.is_none() {
                    self.damage_indicator(paint, rect, &p);
                }
                let m = rect.center();
                if self.free.is_some() {
                    let surfaces = &renderer.surfaces;
                    let veil = crate::grenades::veil(&self.d, self.t, eye, forward, |p| {
                        let to = p - eye;
                        surfaces.cast(eye, to.normalize_or_zero(), (to.length() - 8.).max(0.)).is_none()
                    });
                    if veil > 0.003 {
                        let [r, g, b] = crate::grenades::VEIL_COLOR;
                        paint.rect_filled(rect, 0., Color::from_rgba_unmultiplied(r, g, b, (veil * 255.) as u8));
                    }
                }
                if self.free.is_none() && dead.is_none() {
                    let alpha = self
                        .d
                        .flashes
                        .iter()
                        .filter(|(t, id, _)| {
                            *id == self.d.tracks[self.player].id && *t <= self.t as i32
                        })
                        .map(|(t, _, s)| {
                            let age = (self.t - *t as f32) / self.d.hz;
                            let left = ((s-age)/s.clamp(0.01,1.8)).clamp(0.,1.);
                            let strength = (s/0.75).clamp(0.,1.);
                            (255.*strength*left*left*(3.-2.*left)) as u8
                        })
                        .max()
                        .unwrap_or(0);
                    if alpha > 0 {
                        paint.rect_filled(rect, 0., Color::from_white_alpha(alpha));
                    }
                    if p.scoped {
                        let radius = rect.height() * 0.49;
                        let mut mask = egui::Mesh::default();
                        for i in 0..=96 {
                            let dir = egui::Vec2::angled(std::f32::consts::TAU * i as f32 / 96.);
                            mask.colored_vertex(m + dir * radius, Color::BLACK);
                            mask.colored_vertex(m + dir * rect.size().length(), Color::BLACK);
                            if i > 0 {
                                let j = 2 * i;
                                mask.add_triangle(j - 2, j - 1, j);
                                mask.add_triangle(j - 1, j, j + 1);
                            }
                        }
                        paint.add(mask);
                        for ray in [vec2(1., 0.), vec2(0., 1.)] {
                            paint.line_segment(
                                [m - ray * radius, m + ray * radius],
                                (1., Color::BLACK),
                            );
                        }
                    } else {
                        for dir in [vec2(1., 0.), vec2(-1., 0.), vec2(0., 1.), vec2(0., -1.)] {
                            let line = [m + dir * 3., m + dir * 9.];
                            paint.line_segment(line, (3., Color::BLACK));
                            paint.line_segment(line, (1.6, ACCENT));
                        }
                    }
                }
                if !self.clean {
                    crate::render::spectator_fade(paint, rect);
                    self.hud(ui, rect, &poses);
                    if ctx.input(|i| i.key_down(Key::Tab)) || std::env::var_os("DUST_SCOREBOARD").is_some() {
                        self.scoreboard(ui, rect, &poses)
                    }
                }
            });
        if self.playing || self.bench.is_some() || self.shots.is_some() {
            ctx.request_repaint()
        }
        open
    }
    /// Steps DUST_SHOTS: seek paused to each tick (effects are evaluated at `t`, so smokes,
    /// fires and blasts show their age), wait for the HUD and a few frames, save, then exit.
    fn shoot(&mut self, ctx: &egui::Context) {
        let Some(s) = &mut self.shots else { return };
        if let Some((tick, _, true)) = s.at {
            let image = ctx.input(|i| i.events.iter().find_map(|e| match e {
                egui::Event::Screenshot { image, .. } => Some(image.clone()),
                _ => None,
            }));
            let Some(image) = image else { return };
            let path = match s.name.take() {
                Some(n) => s.dir.join(format!("shot_{n}.png")),
                None => s.dir.join(format!("shot_{}.png", tick.round() as i64)),
            };
            match save_png(&path, &image) {
                Ok(()) => eprintln!("Saved {}", path.display()),
                Err(e) => eprintln!("{}: {e:#}", path.display()),
            }
            s.at = None;
        }
        let base = *s.base.get_or_insert(self.player);
        if s.at.is_none() {
            if let Some((name, tick, cam, player, from)) = s.named.pop() {
                s.name = Some(name);
                s.cam = Some(cam);
                s.at = Some((tick, 0, false));
                s.from = from;
                s.player = player.and_then(|who| self.d.tracks.iter().position(|p| p.name.eq_ignore_ascii_case(&who)));
            } else if let Some(tick) = s.ticks.pop() {
                s.at = Some((tick, 0, false));
            } else {
                ctx.send_viewport_cmd(ViewportCommand::Close);
                return;
            }
        }
        let Some((tick, _, _)) = s.at else { return };
        let (cam, from, start) = (s.cam, s.from, s.player.unwrap_or(base));
        let first = self.d.rounds.first().map_or(0., |r| r.start as f32);
        self.t = tick.clamp(first, self.d.end());
        self.playing = false;
        self.free = cam;
        self.banner_from = from.unwrap_or(self.t);
        // CS2's reference recordings follow kills like the live spectator does.
        self.player = self.observed(start, self.t);
        // DUST_SHOT_CINEMA=1 hides the viewer's own bars but keeps the match HUD, like CS2
        // with demo_ui_mode 0.
        if std::env::var_os("DUST_SHOT_CINEMA").is_some() {
            self.transport = false;
        }
        let Some(Shots { at: Some((_, frames, requested)), .. }) = &mut self.shots else { return };
        *frames += 1;
        let ready = self.hud_ready && hud::font_ready();
        if !*requested && ready && *frames > 8 {
            *requested = true;
            ctx.send_viewport_cmd(ViewportCommand::Screenshot);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::demo::{Round, Track};
    fn fixture() -> Viewer {
        let tracks = (1..=3)
            .map(|id| Track {
                id,
                name: id.to_string(),
                gloves: [0; 2],
                poses: vec![Pose {
                    tick: 120,
                    eye: 64.,
                    hp: if id == 2 { 0 } else { 100 },
                    ..Pose::default()
                }],
            })
            .collect();
        let rounds = (1..=2)
            .map(|num| Round {
                agents: Default::default(),
                colors: Default::default(),
                clans: Default::default(),
                num,
                start: num * 100,
                live: num * 100 + 20,
                end: num * 100 + 80,
                ct: false,
            })
            .collect();
        Viewer::new(
            Demo {
                tracks,
                rounds,
                hz: 64.,
                items: vec!["".into()],
                kills: vec![],
                effects: vec![],
                smoke_data: vec![],
                shots: vec![],
                stabs: vec![],
                impacts: vec![],
                decoys: vec![],
                detonations: vec![],
                flashes: vec![],
                bomb: vec![],
                flights: vec![],
                drops: vec![],
                hurts: vec![],
            },
            false,
        )
    }
    fn press(v: &mut Viewer, key: Key, shift: bool) {
        let modifiers = egui::Modifiers {
            shift,
            ..Default::default()
        };
        let raw = egui::RawInput {
            modifiers,
            events: vec![egui::Event::Key {
                key,
                physical_key: Some(key),
                pressed: true,
                repeat: false,
                modifiers,
            }],
            ..Default::default()
        };
        let ctx = egui::Context::default();
        let _ = ctx.run(raw, |c| v.keys(c, 0.01));
    }
    #[test]
    fn scoreboard_caps_same_tick_hits_and_tracks_sides_across_seeks() {
        let mut d = fixture().d;
        for tr in &mut d.tracks {
            tr.poses = vec![
                Pose { tick: 120, hp: 100, ct: tr.id == 2, ..Pose::default() },
                Pose { tick: 220, hp: 100, ct: tr.id != 2, ..Pose::default() },
            ];
        }
        d.hurts = vec![
            (121, 2, 2, 15, false), // self
            (122, 2, 3, 30, false),
            (122, 2, 1, 200, true), // 55 health left
            (124, 3, 1, 100, false), // teammate
            (221, 2, 1, 140, false), // fresh health after switching sides
        ];
        d.kills.push(crate::demo::Kill {
            tick: 122, killer: 1, victim: 2, item: String::new(), head: true, assister: 3,
            flash_assist: false, noscope: false, wallbang: false, smoke: false,
        });
        let scores = stats::History::new(&d);
        assert_eq!(scores.at(1, 221).damage, 155);
        assert_eq!(scores.at(1, 121), stats::Score::default());
        assert_eq!(scores.at(1, 124), stats::Score {
            kills: 1, headshots: 1, damage: 55, ..Default::default()
        });
        assert_eq!(scores.at(3, 122).assists, 1);
        assert_eq!(scores.at(3, 122).damage, 30);
        assert_eq!(scores.at(2, 122).deaths, 1);
        assert_eq!(scores.at(2, 122).damage, 0);
    }

    #[test]
    fn smoke_wake_and_blast_recover_on_seek() {
        let mut d = fixture().d;
        d.effects.push(crate::demo::Effect { start: 100, end: 600, pos: [0.; 3], incendiary: false, smoke: true, flames: vec![] });
        let center = Vec3::Z * 78.;
        d.flights.push((200, center.into(), 2, 1));
        d.detonations.push((250, center.into(), 2));
        let clouds = crate::smoke::prepare(&d, &Default::default());
        let obscured = |tick| {
            let volumes = crate::smoke::frame(&d, &clouds, tick);
            volumes[0].holes.iter().all(|h| center.distance(Vec3::from_slice(h)) >= h[3])
        };
        assert!(crate::smoke::frame(&d, &clouds, 132.).is_empty());
        assert!(crate::smoke::frame(&d, &clouds, 600.).is_empty());
        assert!(obscured(199.));
        assert!(!obscured(201.));
        assert!(obscured(230.));
        assert!(!obscured(270.));
        assert!(obscured(450.));
        assert!(!obscured(270.));
        assert!(obscured(199.));
    }
    #[test]
    fn smoke_channels_follow_recorded_impacts_and_refill_on_seek() {
        let mut d = fixture().d;
        d.effects.push(crate::demo::Effect {
            start: 100, end: 600, pos: [0.; 3], smoke: true, incendiary: false, flames: vec![],
        });
        d.items.push("ak47".into());
        let shooter = &mut d.tracks[0].poses[0];
        shooter.tick = 250;
        shooter.xyz = [-300., 0., 0.];
        shooter.item = 1;
        d.shots.push((250, 1));
        d.impacts = vec![(250, [100., 12., 64.]), (250, [100., 500., 64.])];
        let clouds = crate::smoke::prepare(&d, &Default::default());
        let channels = |tick| crate::smoke::frame(&d, &clouds, tick).remove(0).tunnels;
        assert!(channels(249.).is_empty());
        let hit = channels(250.);
        assert_eq!(hit.len(), 1);
        assert_eq!(&hit[0][1][..3], &[400., 12., 0.]);
        assert_eq!(channels(265.)[0][0][3], hit[0][0][3]);
        assert!(channels(280.)[0][0][3] < hit[0][0][3]);
        assert!(channels(290.).is_empty());
        assert_eq!(channels(250.), hit);
    }
    #[test]
    fn interrupted_defuse_restarts_audio_and_stops_beeps_on_completion() {
        let mut d = fixture().d;
        d.rounds[0].end = 990;
        d.rounds.truncate(1);
        d.bomb = vec![(110, "finish_plant".into(), [1.; 3]), (700, "defuse".into(), [1.; 3])];
        let tr = &mut d.tracks[0];
        tr.poses = (115..701).map(|tick| Pose {
            tick, hp: 100, ct: true, kit: true, air_since: -1,
            defuse_since: match tick { 121..150 => Some(121), 380..700 => Some(380), _ => None },
            ..Default::default()
        }).collect();
        let cues = crate::sound::cues(&d, &Default::default());
        let ticks = |name| cues.iter().filter(|c| c.events[0] == name).map(|c| c.tick).collect::<Vec<_>>();
        assert_eq!(ticks("c4.disarmstart"), [121, 380]);
        assert_eq!(ticks("c4.disarmfinish"), [700]);
        let beeps = ticks("C4.PlantSoundB");
        assert!(beeps.len() > 5 && beeps.iter().all(|t| *t < 700));
    }
    #[test]
    fn playback_panel_is_independent_of_cinema() {
        let mut v = fixture();
        press(&mut v, Key::F2, false);
        assert!(v.transport);
        press(&mut v, Key::F2, true);
        assert!(!v.transport && !v.clean);
        press(&mut v, Key::H, false);
        press(&mut v, Key::H, false);
        assert!(!v.transport && !v.clean);
    }
    #[test]
    fn start_at_tick_and_player() {
        let mut v = fixture();
        v.start_at(Some(150.), Some("3"));
        assert_eq!(v.t, 150.);
        assert_eq!(v.player, 2);
        assert!(!v.auto);
        v.start_at(Some(10.), Some("99"));
        assert_eq!(v.t, 100.);
        assert_eq!(v.player, 2);
        v.start_at(Some(1e9), None);
        assert_eq!(v.t, v.d.end());
    }
    #[test]
    fn switch_cameras_and_skip_dead() {
        let mut v = fixture();
        assert_eq!(v.player, 0);
        press(&mut v, Key::F, false);
        assert_eq!(v.free.unwrap().eyes(), Vec3::Z * 64.);
        press(&mut v, Key::W, false);
        assert!(v.free.unwrap().pos().x > 0.);
        press(&mut v, Key::CloseBracket, false);
        assert!(v.free.is_none());
        assert_eq!(v.player, 2);
        press(&mut v, Key::OpenBracket, false);
        assert_eq!(v.player, 0);
    }
    #[test]
    fn death_cam_then_killer_chain() {
        let mut v = fixture();
        v.d.hz = 10.;
        // Track 1 dies at 120 (killed by 3), track 3 at 160 (killed by 2).
        let death = [Some(120), None, Some(160)];
        for (track, died) in v.d.tracks.iter_mut().zip(death) {
            track.poses = (100..200)
                .map(|tick| Pose { tick, eye: 64., hp: if died.is_some_and(|d| tick >= d) { 0 } else { 100 }, ..Pose::default() })
                .collect();
        }
        for (tick, killer, victim) in [(120, 3, 1), (160, 2, 3)] {
            v.d.kills.push(crate::demo::Kill {
                tick, killer, victim, item: String::new(), head: false, assister: 0,
                flash_assist: false, noscope: false, wallbang: false, smoke: false,
            });
        }
        // Hold is DEATH_HOLD * hz = 30.9 ticks after the kill.
        assert_eq!(v.observed(0, 119.), 0);
        assert_eq!(v.observed(0, 150.), 0);
        assert_eq!(v.observed(0, 151.), 2);
        assert_eq!(v.observed(0, 170.), 2);
        assert_eq!(v.observed(0, 191.), 1);
        assert_eq!(v.observed(1, 191.), 1);
    }
    #[test]
    fn step_pause_and_restart() {
        let mut v = fixture();
        assert_eq!(v.d.round_at(199.9), 0);
        assert_eq!(v.d.round_at(200.), 1);
        press(&mut v, Key::ArrowDown, false);
        assert_eq!(v.t, 220.);
        press(&mut v, Key::Space, false);
        assert!(v.playing);
        press(&mut v, Key::ArrowLeft, true);
        assert_eq!(v.t, 219.);
        assert!(!v.playing);
        v.t = v.d.end();
        press(&mut v, Key::Space, false);
        assert_eq!(v.t, 120.);
        assert!(v.playing);
    }
}
