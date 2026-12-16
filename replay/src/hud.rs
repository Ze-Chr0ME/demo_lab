//! CS2-style spectator HUD drawn with egui: score bar with avatars and round timer,
//! health/armor, money, ammo and the weapon column, the kill feed with the game's own
//! weapon and modifier icons, the spectated-player plate, and the Tab scoreboard.
//! Icons are the installed Panorama SVGs (`panorama/images/...vsvg_c`), read once on a
//! background thread. Text uses the game's bundled Noto Sans Bold (Stratum2 ships
//! encrypted, so it is not used).
use super::Viewer;
use crate::demo::{Demo, Pose};
use eframe::egui::{
    self, Align2, Color32 as Color, FontFamily, FontId, Image, ImageSource, Pos2, Rect, Stroke, Ui, pos2, vec2,
};
use heatel::{DirSource, Vpk};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, OnceLock},
};

pub const CT: Color = Color::from_rgb(93, 121, 174);
pub const CT_TEXT: Color = Color::from_rgb(150, 200, 255);
pub const T: Color = Color::from_rgb(222, 155, 53);
pub const T_TEXT: Color = Color::from_rgb(234, 190, 84);
const PANEL: Color = Color::from_rgba_premultiplied(0, 0, 0, 150);
const LOW: Color = Color::from_rgb(232, 64, 50);
const MONEY: Color = Color::from_rgb(134, 210, 109);

struct Assets {
    icons: HashMap<String, Arc<[u8]>>,
    font: Option<Vec<u8>>,
    radar: Option<(usize, usize, Vec<u8>)>,
    portraits: Vec<egui::ColorImage>,
}

#[derive(Default)]
pub(super) struct Textures {
    radar: Option<egui::TextureHandle>,
    portraits: Vec<egui::TextureHandle>,
}

impl Textures {
    fn portrait(&self, ui: &Ui, slot: usize, rect: Rect, tint: Color) {
        if self.portraits.is_empty() {
            text(ui, rect.center(), Align2::CENTER_CENTER, (slot + 1) % 10, rect.height() * 0.6, tint);
            return;
        }
        let image = &self.portraits[slot % self.portraits.len()];
        ui.painter().image(image.id(), rect, Rect::from_min_max(pos2(0., 0.), pos2(1., 1.)), tint);
    }
}
/// Dust II overview transform (resource/overviews/de_dust2.txt): upper-left corner and units per pixel.
const RADAR_POS: (f32, f32, f32) = (-2476., 3239., 4.4);
static ASSETS: OnceLock<Assets> = OnceLock::new();
/// 0: no HUD font, 1: requested this frame, 2: usable (egui applies fonts a frame later).
static FONT: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);

/// Reads HUD icons and font from the game folder on a background thread.
pub fn init(dir: PathBuf) {
    std::thread::spawn(move || {
        let src = DirSource::new(&dir);
        let mut icons = HashMap::new();
        let mut portraits = Vec::new();
        let mut radar = None;
        if let Ok(pak) = Vpk::open(&src, "pak01_dir.vpk") {
            let image = |path: &str| crate::world::rgba(&pak.read_file(&src, path).ok()?).ok();
            radar = image("panorama/images/overheadmaps/de_dust2_radar_psd.vtex_c");
            // CS2's offline replacement portraits keep identities consistent
            // across the HUD and scoreboard without contacting Steam.
            for n in 1..=15 {
                if let Some((w, h, px)) = image(&format!("panorama/images/avatars/avatar_sub_{n:02}_psd.vtex_c")) {
                    portraits.push(egui::ColorImage::from_rgba_unmultiplied([w, h], &px));
                }
            }
            for e in pak.entries() {
                let path = e.path();
                let Some(rest) = path.strip_prefix("panorama/images/") else { continue };
                if !(rest.starts_with("icons/equipment/") || rest.starts_with("hud/")) || e.ext() != "vsvg_c" {
                    continue;
                }
                let Ok(raw) = pak.read(&src, e) else { continue };
                let (Some(a), Some(b)) = (find(&raw, b"<svg"), rfind(&raw, b"</svg>")) else { continue };
                let name = rest.rsplit('/').next().unwrap().trim_end_matches(".vsvg_c").to_owned();
                let key = if rest.starts_with("hud/") { format!("hud/{name}") } else { name };
                icons.insert(key, Arc::from(&raw[a..b + 6]));
            }
        }
        let font = std::fs::read(dir.join("panorama/fonts/notosans-bold.ttf")).ok();
        eprintln!("HUD: {} icons, {} portraits", icons.len(), portraits.len());
        let _ = ASSETS.set(Assets { icons, font, radar, portraits });
    });
}
fn find(h: &[u8], n: &[u8]) -> Option<usize> {
    h.windows(n.len()).position(|w| w == n)
}
fn rfind(h: &[u8], n: &[u8]) -> Option<usize> {
    h.windows(n.len()).rposition(|w| w == n)
}

/// Installs the SVG loader and HUD font once the assets have arrived.
pub(super) fn setup(ctx: &egui::Context, done: &mut bool, textures: &mut Textures) {
    use std::sync::atomic::Ordering::Relaxed;
    if *done {
        let _ = FONT.compare_exchange(1, 2, Relaxed, Relaxed);
        return;
    }
    let Some(a) = ASSETS.get() else { return };
    *done = true;
    if let Some((w, h, px)) = &a.radar {
        let img = egui::ColorImage::from_rgba_unmultiplied([*w, *h], px);
        textures.radar = Some(ctx.load_texture("radar", img, egui::TextureOptions::LINEAR));
    }
    textures.portraits = a.portraits.iter().enumerate().map(|(i, image)| {
        ctx.load_texture(format!("avatar-{i}"), image.clone(), egui::TextureOptions::LINEAR)
    }).collect();
    egui_extras::install_image_loaders(ctx);
    if let Some(font) = &a.font {
        let mut fonts = egui::FontDefinitions::default();
        fonts.font_data.insert("hud".into(), egui::FontData::from_owned(font.clone()));
        fonts.families.insert(FontFamily::Name("hud".into()), vec!["hud".into()]);
        ctx.set_fonts(fonts);
        FONT.store(1, std::sync::atomic::Ordering::Relaxed);
    }
}
fn font(size: f32) -> FontId {
    let named = FONT.load(std::sync::atomic::Ordering::Relaxed) == 2;
    FontId::new(size, if named { FontFamily::Name("hud".into()) } else { FontFamily::Proportional })
}
fn icon(name: &str) -> Option<ImageSource<'static>> {
    let bytes = ASSETS.get()?.icons.get(name)?.clone();
    Some(ImageSource::Bytes { uri: format!("bytes://{name}.svg").into(), bytes: egui::load::Bytes::Shared(bytes) })
}
/// Equipment icon for a demo item name.
fn item_icon(item: &str) -> Option<ImageSource<'static>> {
    let name = match item {
        "m4a4" => "m4a1",
        "p2000" => "hkp2000",
        "glock18" => "glock",
        "incendiary" => "incgrenade",
        "knife_default_ct" => "knife",
        "knife_default_t" => "knife_t",
        s => s,
    };
    icon(name).or_else(|| item.starts_with("knife").then(|| icon("knife")).flatten())
}
/// Draws an icon scaled to `height`, keeping its aspect, anchored at `at`. Returns its width.
fn paint_icon(ui: &Ui, src: Option<ImageSource<'static>>, at: Pos2, align: Align2, height: f32, tint: Color) -> f32 {
    let Some(src) = src else { return 0. };
    let img = Image::new(src).tint(tint);
    let size = img
        .load_and_calc_size(ui, vec2(height * 8., height))
        .unwrap_or(vec2(height, height));
    let rect = align.anchor_size(at, size);
    img.paint_at(ui, rect);
    size.x
}
fn text(ui: &Ui, at: Pos2, align: Align2, s: impl ToString, size: f32, color: Color) -> Rect {
    let p = ui.painter();
    let shadow = align.anchor_size(at, vec2(0., 0.));
    let _ = shadow;
    p.text(at + vec2(1., 1.), align, s.to_string(), font(size), Color::from_black_alpha(160));
    p.text(at, align, s.to_string(), font(size), color)
}
fn clock(s: f32) -> String {
    let s = s.max(0.).ceil() as i32;
    format!("{}:{:02}", s / 60, s % 60)
}

/// Fallback before the first recorded shot of a magazine.
fn mag(item: &str) -> Option<i32> {
    Some(match item {
        "ak47" | "m4a1" | "m4a4" | "aug" | "sg556" | "mp9" | "mac10" | "mp7" | "mp5sd" | "elite" => 30,
        "m4a1_silencer" | "glock" | "glock18" | "fiveseven" | "g3sg1" | "scar20" => 20,
        "awp" => 5,
        "ssg08" => 10,
        "deagle" => 7,
        "revolver" => 8,
        "usp_silencer" | "cz75a" => 12,
        "hkp2000" | "p2000" | "p250" => 13,
        "tec9" => 18,
        "famas" | "ump45" => 25,
        "galilar" => 35,
        "p90" => 50,
        "bizon" => 64,
        "nova" => 8,
        "xm1014" | "sawedoff" => 7,
        "mag7" => 5,
        "negev" => 150,
        "m249" => 100,
        "taser" => 1,
        _ => return None,
    })
}

/// Round score per side for the round containing `t`: the team now on CT, then the team on T.
fn score(d: &Demo, t: f32) -> (usize, usize) {
    let ri = d.round_at(t);
    let Some(reference) = d.tracks.first() else { return (0, 0) };
    let side = |r: &crate::demo::Round| reference.at(r.live as f32 + 64.).map(|p| p.ct);
    let finished = d.rounds[..ri].iter().chain(d.rounds.get(ri).filter(|r| t >= r.end as f32));
    let (mut mine, mut total) = (0, 0);
    for r in finished {
        total += 1;
        if side(r) == Some(r.ct) {
            mine += 1;
        }
    }
    let now_ct = side(&d.rounds[ri]).unwrap_or(true);
    if now_ct { (mine, total - mine) } else { (total - mine, mine) }
}

impl Viewer {
    /// Every player's pose now; players without one (dead, disconnected) keep their last
    /// known pose, marked dead, so team lists stay complete.
    fn roster(&self, poses: &[Option<Pose>]) -> Vec<Option<Pose>> {
        self.d
            .tracks
            .iter()
            .zip(poses)
            .map(|(t, p)| {
                p.or_else(|| {
                    let i = t.poses.partition_point(|q| q.tick as f32 <= self.t);
                    let mut q = *t.poses.get(i.checked_sub(1)?)?;
                    if q.tick < self.d.rounds[self.d.round_at(self.t)].start {
                        return None;
                    }
                    q.hp = 0;
                    Some(q)
                })
            })
            .collect()
    }
    pub(super) fn hud(&self, ui: &Ui, rect: Rect, p: Pose, poses: &[Option<Pose>]) {
        let roster = self.roster(poses);
        let poses = &roster[..];
        let d = &self.d;
        let paint = ui.painter();
        let ri = d.round_at(self.t);
        let r = &d.rounds[ri];
        let s = (rect.height() / 1080.).clamp(0.6, 1.6);

        // Keep stable player slots as health changes and players die.
        let top = rect.center_top() + vec2(0., 8. * s);
        let (ct_score, t_score) = score(d, self.t);
        let last_action = d
            .bomb
            .iter()
            .rev()
            .find(|e| e.0 >= r.start && e.0 <= self.t as i32);
        let planted = last_action.filter(|e| e.1 == "finish_plant" || e.1 == "plant");
        let timer = if self.t < r.live as f32 {
            clock((r.live as f32 - self.t) / d.hz)
        } else if self.t >= r.end as f32 {
            String::new()
        } else if planted.is_some() {
            String::new()
        } else {
            clock(115. - (self.t - r.live as f32) / d.hz)
        };
        let mid = Rect::from_center_size(top + vec2(0., 22. * s), vec2(86. * s, 44. * s));
        paint.rect_filled(mid, 2., PANEL);
        if let Some(b) = planted {
            let pulse = 0.5 + 0.5 * ((self.t - b.0 as f32) / d.hz * 6.).sin();
            paint_icon(ui, icon("hud/teamcounter_bomb-planted").or_else(|| icon("planted_c4")), mid.center(), Align2::CENTER_CENTER, 30. * s, Color::from_rgb(255, (60. + 80. * pulse) as u8, 50));
        } else {
            text(ui, mid.center(), Align2::CENTER_CENTER, timer, 26. * s, Color::WHITE);
        }
        for (ct, x) in [(true, -1.), (false, 1.)] {
            let col = if ct { CT } else { T };
            let box_ = Rect::from_center_size(mid.center() + vec2(x * 79. * s, 0.), vec2(68. * s, 44. * s));
            paint.rect_filled(box_, 2., col.gamma_multiply(0.85));
            text(ui, box_.center(), Align2::CENTER_CENTER, if ct { ct_score } else { t_score }, 28. * s, Color::WHITE);
            let team = poses.iter().enumerate().filter_map(|(slot, q)| {
                q.filter(|p| p.ct == ct).map(|p| (slot, p))
            });
            for (i, (slot, q)) in team.take(5).enumerate() {
                let c = box_.center() + vec2(x * (59. + i as f32 * 43.) * s, 0.);
                let card = Rect::from_center_size(c, vec2(40., 44.) * s);
                paint.rect_filled(card, 1., PANEL);
                let face = Rect::from_min_size(card.min + vec2(2., 2.) * s, vec2(36., 36.) * s);
                let alive = q.hp > 0;
                self.textures.portrait(ui, slot, face, if alive { Color::WHITE } else { Color::from_gray(60) });
                if alive {
                    let bar = Rect::from_min_size(card.left_bottom() + vec2(2., -5.) * s,
                        vec2(36. * q.hp as f32 / 100., 4.) * s);
                    paint.rect_filled(bar, 0., if q.hp <= 20 { LOW } else if ct { CT_TEXT } else { T_TEXT });
                    if self.free.is_none() && slot == self.player {
                        paint.rect_stroke(card, 1., (1.5 * s, Color::WHITE));
                    }
                } else {
                    for (a, b) in [(face.left_top(), face.right_bottom()), (face.right_top(), face.left_bottom())] {
                        paint.line_segment([a, b], Stroke::new(2. * s, Color::from_white_alpha(150)));
                    }
                }
            }
        }

        let action = if planted.is_some() {
            poses.iter().flatten().find_map(|q| {
                let at = q.defuse_since?;
                (q.hp > 0).then_some(("DEFUSING", at, if q.kit { 5. } else { 10. }, CT_TEXT))
            })
        } else {
            last_action.filter(|e| e.1 == "start_plant").map(|e| ("PLANTING", e.0, 3.125, T_TEXT))
        };
        if let Some((label, at, duration, color)) = action {
            let elapsed = (self.t - at as f32) / d.hz;
            if (0.0..duration).contains(&elapsed) && self.t < r.end as f32 {
                let panel = Rect::from_center_size(mid.center_bottom() + vec2(0., 33. * s), vec2(248., 44.) * s);
                paint.rect_filled(panel, 2., PANEL);
                let bar = Rect::from_min_size(panel.left_bottom() + vec2(10., -11.) * s, vec2(228., 5.) * s);
                paint.rect_filled(bar, 0., Color::from_white_alpha(45));
                paint.rect_filled(Rect::from_min_size(bar.min, vec2(bar.width() * elapsed / duration, bar.height())), 0., color);
                text(ui, panel.left_top() + vec2(10., 5.) * s, Align2::LEFT_TOP, label, 16. * s, color);
                text(ui, panel.right_top() + vec2(-10., 5.) * s, Align2::RIGHT_TOP, format!("{:.1} s", duration - elapsed), 16. * s, Color::WHITE);
            }
        }

        // ---- Kill feed, top right
        for (i, k) in d
            .kills
            .iter()
            .rev()
            .filter(|k| k.tick >= r.start && (0.0..7.).contains(&((self.t - k.tick as f32) / d.hz)))
            .take(5)
            .enumerate()
        {
            let side = |id: u64| d.tracks.iter().find(|t| t.id == id).and_then(|t| t.at(k.tick as f32 - 1.)).map(|q| q.ct);
            let col = |id: u64| match side(id) {
                Some(true) => CT_TEXT,
                Some(false) => T_TEXT,
                None => Color::WHITE,
            };
            let h = 30. * s;
            let right = rect.right() - 14. * s;
            let y = rect.top() + 70. * s + i as f32 * (h + 4. * s);
            let f = font(15. * s);
            let victim = paint.layout_no_wrap(d.name(k.victim).to_owned(), f.clone(), col(k.victim));
            let mut who = if k.killer == 0 || k.killer == k.victim { String::new() } else { d.name(k.killer).to_owned() };
            if k.assister != 0 && k.assister != k.killer {
                who = format!("{who} + {}", d.name(k.assister));
            }
            let killer = paint.layout_no_wrap(who, f, col(k.killer));
            let gun = 18. * s;
            let blind = d.tracks.iter().find(|t| t.id == k.killer)
                .and_then(|t| t.at(k.tick as f32)).is_some_and(|p| p.blinded);
            let marks = [k.flash_assist, blind, k.noscope, k.smoke, k.wallbang, k.head];
            let icons_w = 80. * s + marks.iter().filter(|m| **m).count() as f32 * 26. * s;
            let w = victim.size().x + killer.size().x + icons_w + 30. * s;
            let row = Rect::from_min_size(pos2(right - w, y), vec2(w, h));
            let pov = self.free.is_none() && d.tracks.get(self.player).is_some_and(|t| t.id == k.killer);
            paint.rect_filled(row, 3., if pov { Color::from_rgba_premultiplied(40, 0, 0, 200) } else { PANEL });
            if pov {
                paint.rect_stroke(row, 3., Stroke::new(2. * s, Color::from_rgb(200, 30, 30)));
            }
            let cy = row.center().y;
            let mut x = row.left() + 10. * s;
            paint.galley(pos2(x, cy - killer.size().y / 2.), killer.clone(), Color::WHITE);
            x += killer.size().x + 6. * s;
            if k.flash_assist {
                x += paint_icon(ui, icon("flashbang_assist").or_else(|| icon("hud/blind_kill")), pos2(x, cy), Align2::LEFT_CENTER, gun, Color::WHITE) + 6. * s;
            }
            x += paint_icon(ui, item_icon(&k.item), pos2(x, cy), Align2::LEFT_CENTER, gun, Color::WHITE) + 6. * s;
            for (on, name) in [(blind, "hud/blind_kill"), (k.noscope, "hud/noscope"), (k.smoke, "hud/smoke_kill"), (k.wallbang, "hud/penetrate"), (k.head, "hud/icon_headshot")] {
                if on {
                    x += paint_icon(ui, icon(name), pos2(x, cy), Align2::LEFT_CENTER, gun, Color::WHITE) + 6. * s;
                }
            }
            paint.galley(pos2(row.right() - 10. * s - victim.size().x, cy - victim.size().y / 2.), victim, Color::WHITE);
            let _ = x;
        }

        if self.free.is_some() {
            text(ui, rect.left_bottom() + vec2(20., -20.) * s, Align2::LEFT_BOTTOM, "FREE CAMERA   Drag to look · WASD · Q/E · Shift", 15. * s, CT_TEXT);
            return;
        }
        let item = d.items[p.item as usize].as_str();
        let teamc = if p.ct { CT } else { T };

        // ---- Health and armor, bottom left
        let base = rect.left_bottom() + vec2(14., -14.) * s;
        let hp_box = Rect::from_min_size(base - vec2(0., 46. * s), vec2(250. * s, 46. * s));
        paint.rect_filled(hp_box, 2., PANEL);
        let hp_col = if p.hp <= 20 { LOW } else { Color::WHITE };
        paint_icon(ui, icon("hud/health_cross"), hp_box.left_center() + vec2(12. * s, 0.), Align2::LEFT_CENTER, 22. * s, hp_col);
        text(ui, hp_box.left_center() + vec2(42. * s, 1.), Align2::LEFT_CENTER, p.hp, 32. * s, hp_col);
        let armor = if p.helmet { "hud/armor_helmet" } else { "hud/armor" };
        paint_icon(ui, icon(armor), hp_box.left_center() + vec2(130. * s, 0.), Align2::LEFT_CENTER, 22. * s, Color::WHITE);
        text(ui, hp_box.left_center() + vec2(160. * s, 1.), Align2::LEFT_CENTER, p.armor, 32. * s, Color::WHITE);
        let bar = Rect::from_min_size(hp_box.left_bottom() - vec2(0., 3. * s), vec2(hp_box.width() * p.hp as f32 / 100., 3. * s));
        paint.rect_filled(bar, 0., hp_col);

        // ---- Radar, top left: whole map, team dots with facing, the bomb, smokes and fires.
        let side = 270. * s;
        let radar = Rect::from_min_size(rect.left_top() + vec2(14., 14.) * s, vec2(side, side));
        if let Some(tex) = &self.textures.radar {
            paint.rect_filled(radar, 3., Color::from_black_alpha(140));
            paint.image(tex.id(), radar, Rect::from_min_max(pos2(0., 0.), pos2(1., 1.)), Color::from_white_alpha(225));
            let (ox, oy, scale) = RADAR_POS;
            let to = |p: [f32; 3]| pos2(radar.left() + (p[0] - ox) / scale / 1024. * side, radar.top() + (oy - p[1]) / scale / 1024. * side);
            let tick = self.t as i32;
            for e in d.effects.iter().filter(|e| tick >= e.start && tick < e.end) {
                let (r, c) = if e.smoke { (144., Color::from_rgba_unmultiplied(200, 200, 200, 170)) } else { (110., Color::from_rgba_unmultiplied(255, 120, 30, 140)) };
                paint.circle_filled(to(e.pos), r / scale / 1024. * side, c);
            }
            if let Some(g) = d.drops.iter().take_while(|g| g.start <= tick).filter(|g| g.item == "c4" && tick < g.end).last() {
                paint_icon(ui, icon("c4"), to(g.pos), Align2::CENTER_CENTER, 10. * s, if g.planted { LOW } else { T_TEXT });
            }
            for (i, q) in poses.iter().enumerate() {
                let Some(q) = q else { continue };
                let c = to(q.xyz);
                if !radar.contains(c) {
                    continue;
                }
                let col = if q.ct { CT_TEXT } else { T_TEXT };
                if q.hp == 0 {
                    let k = 3. * s;
                    for dir in [vec2(1., 1.), vec2(1., -1.)] {
                        paint.line_segment([c - dir * k, c + dir * k], Stroke::new(1.5 * s, Color::from_rgb(200, 40, 40)));
                    }
                    continue;
                }
                let me = self.free.is_none() && i == self.player;
                let r = if me { 5. } else { 4. } * s;
                let f = egui::Vec2::angled(-q.yaw.to_radians());
                paint.line_segment([c, c + f * (r + 5. * s)], Stroke::new(1.5 * s, col));
                paint.circle_filled(c, r, col);
                if me {
                    paint.circle_stroke(c, r + 1.5 * s, Stroke::new(1.5 * s, Color::WHITE));
                }
                if q.bomb {
                    paint.circle_stroke(c, r + 3. * s, Stroke::new(1. * s, LOW));
                }
            }
        }
        // ---- Money, under the radar
        let money = Rect::from_min_size(radar.left_bottom() + vec2(0., 8. * s), vec2(130. * s, 34. * s));
        paint.rect_filled(money, 2., PANEL);
        text(ui, money.left_center() + vec2(12. * s, 1.), Align2::LEFT_CENTER, format!("${}", p.money), 22. * s, MONEY);

        // ---- Spectated player plate, bottom centre
        let name = &d.tracks[self.player].name;
        let plate = Rect::from_center_size(rect.center_bottom() - vec2(0., 34. * s), vec2(330. * s, 40. * s));
        paint.rect_filled(plate, 2., PANEL);
        paint.rect_filled(Rect::from_min_size(plate.left_top(), vec2(6. * s, plate.height())), 0., teamc);
        self.textures.portrait(ui, self.player, Rect::from_center_size(plate.left_center() + vec2(26., 0.) * s, vec2(32., 32.) * s), Color::WHITE);
        text(ui, plate.center(), Align2::CENTER_CENTER, name, 20. * s, Color::WHITE);
        if p.kit {
            paint_icon(ui, icon("defuser"), plate.right_center() - vec2(10. * s, 0.), Align2::RIGHT_CENTER, 20. * s, CT_TEXT);
        }
        if p.bomb {
            paint_icon(ui, icon("c4"), plate.right_center() - vec2(10. * s, 0.), Align2::RIGHT_CENTER, 20. * s, T_TEXT);
        }

        // ---- Ammo and weapon column, bottom right
        let ammo = Rect::from_min_size(rect.right_bottom() - vec2(200., 60.) * s, vec2(186. * s, 46. * s));
        paint.rect_filled(ammo, 2., PANEL);
        if let Some(size) = mag(item) {
            let left = p.clip.map_or(size, i32::from);
            let c = if left * 5 <= size { LOW } else { Color::WHITE };
            text(ui, ammo.right_center() - vec2(14. * s, -1.), Align2::RIGHT_CENTER, left, 32. * s, c);
        }
        paint_icon(ui, item_icon(item), ammo.left_center() + vec2(12. * s, 0.), Align2::LEFT_CENTER, 24. * s, Color::WHITE);
        let mut y = ammo.top() - 8. * s;
        let mut slot = |name: &str, active: bool| {
            if name.is_empty() {
                return;
            }
            let w = paint_icon(ui, item_icon(name), pos2(ammo.right() - 10. * s, y), Align2::RIGHT_BOTTOM, 20. * s, if active { Color::WHITE } else { Color::from_white_alpha(110) });
            if w > 0. {
                y -= 28. * s;
            }
        };
        const NADES: [&str; 5] = ["molotov", "smokegrenade", "hegrenade", "flashbang", "decoy"];
        for (i, n) in p.nades.iter().enumerate().rev() {
            for _ in 0..*n {
                let nm = if i == 0 && p.ct { "incgrenade" } else { NADES[i] };
                slot(nm, item == nm);
            }
        }
        slot(if p.ct { "knife" } else { "knife_t" }, item.starts_with("knife"));
        slot(&d.items[p.secondary as usize], p.secondary == p.item);
        slot(&d.items[p.primary as usize], p.primary == p.item);
    }

    /// Tab scoreboard: both teams with money, kills, deaths, headshot %, equipment.
    pub(super) fn scoreboard(&self, ui: &Ui, rect: Rect, poses: &[Option<Pose>]) {
        let roster = self.roster(poses);
        let poses = &roster[..];
        let d = &self.d;
        let paint = ui.painter();
        let s = (rect.height() / 1080.).clamp(0.6, 1.6);
        let tick = self.t as i32;
        let board = Rect::from_center_size(rect.center(), vec2(860. * s, 640. * s));
        paint.rect_filled(board, 4., Color::from_rgba_premultiplied(8, 10, 14, 225));
        let (ct_score, t_score) = score(d, self.t);
        let row_h = 34. * s;
        let cols = [24., 310., 395., 440., 485., 530., 585., 650.].map(|x| board.left() + x * s);
        let mut y = board.top() + 20. * s;
        for ct in [true, false] {
            let col = if ct { CT } else { T };
            let txt = if ct { CT_TEXT } else { T_TEXT };
            let head = Rect::from_min_size(pos2(board.left() + 12. * s, y), vec2(board.width() - 24. * s, 40. * s));
            paint.rect_filled(head, 2., col.gamma_multiply(0.5));
            text(ui, head.left_center() + vec2(12. * s, 0.), Align2::LEFT_CENTER, if ct { "COUNTER-TERRORISTS" } else { "TERRORISTS" }, 18. * s, Color::WHITE);
            text(ui, head.right_center() - vec2(12. * s, 0.), Align2::RIGHT_CENTER, if ct { ct_score } else { t_score }, 28. * s, Color::WHITE);
            y += 48. * s;
            for (label, x) in ["PLAYER", "MONEY", "K", "A", "D", "ADR", "HS%", "EQUIPMENT"].iter().zip(cols) {
                text(ui, pos2(x, y), Align2::LEFT_TOP, label, 12. * s, Color::from_white_alpha(130));
            }
            y += 20. * s;
            let mut team: Vec<_> = d.tracks.iter().zip(poses).filter(|(_, q)| q.is_some_and(|q| q.ct == ct)).collect();
            let stats = |id: u64| {
                let ks = d.kills.iter().take_while(|k| k.tick <= tick);
                let (mut k, mut dth, mut hs, mut a) = (0, 0, 0, 0);
                for x in ks {
                    a += (x.assister == id) as i32;
                    if x.killer == id && x.victim != id {
                        k += 1;
                        hs += x.head as i32;
                    }
                    if x.victim == id {
                        dth += 1;
                    }
                }
                (k, dth, if k > 0 { hs * 100 / k } else { 0 }, a)
            };
            team.sort_by_key(|(t, _)| std::cmp::Reverse(stats(t.id).0));
            for (t, q) in team {
                let q = q.unwrap();
                let (k, dth, hs, a) = stats(t.id);
                let row = Rect::from_min_size(pos2(board.left() + 12. * s, y), vec2(board.width() - 24. * s, row_h - 3. * s));
                let me = self.free.is_none() && d.tracks[self.player].id == t.id;
                paint.rect_filled(row, 2., if me { col.gamma_multiply(0.35) } else { Color::from_white_alpha(8) });
                let dim = if q.hp == 0 { Color::from_white_alpha(90) } else { Color::WHITE };
                let c = row.center().y;
                let slot = d.tracks.partition_point(|tr| tr.id < t.id);
                let face = Rect::from_center_size(pos2(cols[0] + 12. * s, c), vec2(24., 24.) * s);
                self.textures.portrait(ui, slot, face, dim);
                text(ui, pos2(cols[0] + 34. * s, c), Align2::LEFT_CENTER, &t.name, 16. * s, if q.hp == 0 { dim } else { txt });
                text(ui, pos2(cols[1], c), Align2::LEFT_CENTER, format!("${}", q.money), 15. * s, MONEY);
                text(ui, pos2(cols[2], c), Align2::LEFT_CENTER, k, 16. * s, dim);
                text(ui, pos2(cols[3], c), Align2::LEFT_CENTER, a, 16. * s, dim);
                text(ui, pos2(cols[4], c), Align2::LEFT_CENTER, dth, 16. * s, dim);
                let played = (d.round_at(self.t) + 1) as i32;
                let dmg: i32 = d.hurts.iter().take_while(|h| h.0 <= tick).filter(|h| h.2 == t.id && h.1 != t.id).map(|h| h.3 as i32).sum();
                text(ui, pos2(cols[5], c), Align2::LEFT_CENTER, dmg / played.max(1), 15. * s, dim);
                text(ui, pos2(cols[6], c), Align2::LEFT_CENTER, format!("{hs}%"), 15. * s, dim);
                let mut x = cols[7];
                for item in [q.primary, q.secondary] {
                    let name = &d.items[item as usize];
                    if !name.is_empty() {
                        x += paint_icon(ui, item_icon(name), pos2(x, c), Align2::LEFT_CENTER, 16. * s, dim) + 8. * s;
                    }
                }
                if q.kit {
                    x += paint_icon(ui, icon("defuser"), pos2(x, c), Align2::LEFT_CENTER, 16. * s, CT_TEXT) + 8. * s;
                }
                if q.bomb {
                    paint_icon(ui, icon("c4"), pos2(x, c), Align2::LEFT_CENTER, 16. * s, T_TEXT);
                }
                y += row_h;
            }
            y += 14. * s;
        }
    }
}
