//! CS2's spectator HUD drawn with egui, laid out from the game's Panorama styles
//! (panorama/styles/hud/*.vcss_c) and measured against CS2 frames at 1600x900:
//! team bars with avatars, health, money and equipment; the round clock and score;
//! the radar with the place name; money; the spectated player's health, armor, name,
//! weapon, finish and ammo; the weapon column; the kill feed; and the Tab scoreboard.
//! Positions are in 900p pixels and scale with the window height.
use super::Viewer;
use crate::demo::{Demo, Pose};
use crate::hudinfo;
use eframe::egui::{
    self, Align2, Color32 as Color, FontFamily, FontId, Image, ImageSource, Pos2, Rect, Stroke, Ui, pos2, vec2,
};
use std::collections::HashMap;
#[path = "hudassets.rs"]
mod assets;
use assets::{ASSETS, Face, Typer};

pub const CT: Color = Color::from_rgb(93, 121, 174);
pub const CT_TEXT: Color = Color::from_rgb(150, 200, 255);
pub const T: Color = Color::from_rgb(222, 155, 53);
pub const T_TEXT: Color = Color::from_rgb(234, 190, 84);
const PANEL: Color = Color::from_rgba_premultiplied(0, 0, 0, 150);
const MONEY: Color = Color::from_rgb(134, 210, 109);
/// Panorama `ct-color` / `t-color`: the spectated player's HUD text and icons.
const CT_HUD: Color = Color::from_rgb(150, 200, 250);
const T_HUD: Color = Color::from_rgb(234, 190, 84);
/// Team counter score and alive colours (`color-CT` / `color-T`).
const CT_SCORE: Color = Color::from_rgb(181, 212, 238);
const T_SCORE: Color = Color::from_rgb(234, 209, 138);
/// Team bar name wash colours.
const CT_NAME: Color = Color::from_rgb(167, 227, 255);
const T_NAME: Color = Color::from_rgb(255, 208, 99);
/// Kill feed name colours (huddeathnotice.vcss).
const CT_FEED: Color = Color::from_rgb(111, 156, 230);
const T_FEED: Color = Color::from_rgb(234, 190, 84);
/// `m_iCompTeammateColor` 0..4 (`color-player-*`).
const PLAYER: [Color; 5] = [
    Color::from_rgb(136, 206, 245),
    Color::from_rgb(29, 162, 132),
    Color::from_rgb(248, 246, 45),
    Color::from_rgb(255, 155, 37),
    Color::from_rgb(192, 54, 153),
];

fn hud_color(ct: bool) -> Color {
    if ct { CT_HUD } else { T_HUD }
}
fn player_color(info: Option<&hudinfo::Info>, id: u64) -> Option<Color> {
    let c = info?.players.get(&id)?.color;
    PLAYER.get(usize::try_from(c).ok()?).copied()
}

#[derive(Default)]
pub(super) struct Textures {
    radar: Option<egui::TextureHandle>,
    portraits: Vec<egui::TextureHandle>,
    images: HashMap<String, egui::TextureHandle>,
    avatars: HashMap<u64, egui::TextureHandle>,
    typer: Typer,
}

impl Textures {
    /// The player's Steam avatar if DemoLab saved one, else one of CS2's offline portraits.
    fn avatar(&self, id: u64, slot: usize) -> Option<&egui::TextureHandle> {
        self.avatars.get(&id).or_else(|| self.portraits.get(slot % self.portraits.len().max(1)))
    }
    fn portrait(&self, ui: &Ui, slot: usize, rect: Rect, tint: Color) {
        if self.portraits.is_empty() {
            text(ui, rect.center(), Align2::CENTER_CENTER, (slot + 1) % 10, rect.height() * 0.6, tint);
            return;
        }
        let image = &self.portraits[slot % self.portraits.len()];
        ui.painter().image(image.id(), rect, Rect::from_min_max(pos2(0., 0.), pos2(1., 1.)), tint);
    }
    fn image(&self, ui: &Ui, name: &str, rect: Rect, tint: Color) {
        if let Some(t) = self.images.get(name) {
            ui.painter().image(t.id(), rect, Rect::from_min_max(pos2(0., 0.), pos2(1., 1.)), tint);
        }
    }
}
/// Dust II overview transform (resource/overviews/de_dust2.txt): upper-left corner and units per pixel.
const RADAR_POS: (f32, f32, f32) = (-2476., 3239., 4.4);
/// 0: no HUD font, 1: requested this frame, 2: usable (egui applies fonts a frame later).
static FONT: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);
static AVATARS: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Reads HUD icons, fonts and strings from the game folder on a background thread.
pub fn init(dir: std::path::PathBuf) {
    assets::load(dir);
}

/// Installs the SVG loader, HUD textures and fonts once the assets have arrived.
pub(super) fn setup(ctx: &egui::Context, done: &mut bool, textures: &mut Textures) {
    use std::sync::atomic::Ordering::Relaxed;
    if let Some(avatars) = assets::take_avatars() {
        for (id, image) in avatars {
            textures.avatars.insert(id, ctx.load_texture(format!("steam-{id}"), image, egui::TextureOptions::LINEAR));
        }
        AVATARS.store(true, Relaxed);
    }
    textures.typer.next_frame();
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
    for (name, (w, h, px)) in &a.images {
        let img = egui::ColorImage::from_rgba_unmultiplied([*w, *h], px);
        textures.images.insert(name.clone(), ctx.load_texture(name.clone(), img, egui::TextureOptions::LINEAR));
    }
    textures.portraits = a
        .portraits
        .iter()
        .enumerate()
        .map(|(i, image)| ctx.load_texture(format!("avatar-{i}"), image.clone(), egui::TextureOptions::LINEAR))
        .collect();
    egui_extras::install_image_loaders(ctx);
    if let Some(font) = &a.font {
        let mut fonts = egui::FontDefinitions::default();
        fonts.font_data.insert("hud".into(), egui::FontData::from_owned(font.clone()));
        fonts.families.insert(FontFamily::Name("hud".into()), vec!["hud".into()]);
        ctx.set_fonts(fonts);
        FONT.store(1, Relaxed);
    }
}
/// Everything the HUD shows has loaded (fonts, match info, avatars), for deterministic screenshots.
pub(super) fn font_ready() -> bool {
    use std::sync::atomic::Ordering::Relaxed;
    let font = FONT.load(Relaxed) == 2 || ASSETS.get().is_some_and(|a| a.font.is_none());
    font && hudinfo::get().is_some() && AVATARS.load(Relaxed)
}
pub(super) fn font(size: f32) -> FontId {
    let named = FONT.load(std::sync::atomic::Ordering::Relaxed) == 2;
    FontId::new(size, if named { FontFamily::Name("hud".into()) } else { FontFamily::Proportional })
}
fn icon(name: &str) -> Option<ImageSource<'static>> {
    let bytes = ASSETS.get()?.icons.get(name)?.clone();
    Some(ImageSource::Bytes { uri: format!("bytes://{name}.svg").into(), bytes: egui::load::Bytes::Shared(bytes) })
}
fn lang() -> Option<&'static assets::Lang> {
    ASSETS.get().map(|a| &a.lang)
}
/// Equipment icon for a demo item name.
pub(super) fn item_icon(item: &str) -> Option<ImageSource<'static>> {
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
pub(super) fn paint_icon(ui: &Ui, src: Option<ImageSource<'static>>, at: Pos2, align: Align2, height: f32, tint: Color) -> f32 {
    let Some(src) = src else { return 0. };
    let img = Image::new(src).tint(tint);
    let size = img.load_and_calc_size(ui, vec2(height * 8., height)).unwrap_or(vec2(height, height));
    let rect = align.anchor_size(at, size);
    img.paint_at(ui, rect);
    size.x
}
/// Like `paint_icon`, but fits the icon inside `max` (width, height).
fn fit_icon(ui: &Ui, src: Option<ImageSource<'static>>, at: Pos2, align: Align2, max: egui::Vec2, tint: Color) -> egui::Vec2 {
    let Some(src) = src else { return egui::Vec2::ZERO };
    let img = Image::new(src).tint(tint);
    let Some(natural) = img.load_and_calc_size(ui, vec2(max.y * 8., max.y)) else { return egui::Vec2::ZERO };
    let size = natural * (max.x / natural.x).min(1.);
    img.paint_at(ui, align.anchor_size(at, size));
    size
}
fn text(ui: &Ui, at: Pos2, align: Align2, s: impl ToString, size: f32, color: Color) -> Rect {
    let p = ui.painter();
    p.text(at + vec2(1., 1.), align, s.to_string(), font(size), Color::from_black_alpha(160));
    p.text(at, align, s.to_string(), font(size), color)
}
fn clock(s: f32) -> String {
    let s = s.max(0.).ceil() as i32;
    format!("{}:{:02}", s / 60, s % 60)
}
fn alpha(c: Color, a: f32) -> Color {
    c.gamma_multiply(a)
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

/// Grenades in CS2's inventory order with their icon names: HE, flash, smoke, fire, decoy.
fn grenades(p: &Pose) -> Vec<&'static str> {
    let mut v = Vec::new();
    let fire = if p.ct { "incgrenade" } else { "molotov" };
    for (n, name) in [(p.nades[2], "hegrenade"), (p.nades[3], "flashbang"), (p.nades[1], "smokegrenade"), (p.nades[0], fire), (p.nades[4], "decoy")] {
        for _ in 0..n {
            v.push(name);
        }
    }
    v
}

/// Layout helper: positions in 900p pixels from the window's top-left corner.
struct L<'a> {
    ui: &'a Ui,
    r: Rect,
    k: f32,
    typer: &'a Typer,
}
impl L<'_> {
    fn p(&self, x: f32, y: f32) -> Pos2 {
        self.r.min + vec2(x, y) * self.k
    }
    fn rect(&self, x0: f32, y0: f32, x1: f32, y1: f32) -> Rect {
        Rect::from_min_max(self.p(x0, y0), self.p(x1, y1))
    }
    /// Text whose capital height is `cap` 900p pixels, anchored by its cap box.
    fn text(&self, face: Face, cap: f32, s: &str, x: f32, y: f32, align: Align2, color: Color) -> Rect {
        self.text_shadow(face, cap, s, x, y, align, color, 0.)
    }
    fn text_shadow(&self, face: Face, cap: f32, s: &str, x: f32, y: f32, align: Align2, color: Color, shadow: f32) -> Rect {
        let at = self.p(x, y);
        if shadow > 0. {
            let o = vec2(1., 1.) * self.k.max(1.);
            self.typer.paint(self.ui, face, cap * self.k, s, at + o, align, Color::from_black_alpha((255. * shadow) as u8));
        }
        self.typer
            .paint(self.ui, face, cap * self.k, s, at, align, color)
            .unwrap_or_else(|| text(self.ui, at, align, s, cap * self.k * 1.4, color))
    }
    fn width(&self, face: Face, cap: f32, s: &str) -> f32 {
        self.typer.width(self.ui.ctx(), face, cap * self.k, s) / self.k
    }
    fn fill(&self, x0: f32, y0: f32, x1: f32, y1: f32, c: Color) {
        self.ui.painter().rect_filled(self.rect(x0, y0, x1, y1), 0., c);
    }
    /// Vertical gradient from `top` to `bottom` colour.
    fn vgrad(&self, x0: f32, y0: f32, x1: f32, y1: f32, top: Color, bottom: Color) {
        let r = self.rect(x0, y0, x1, y1);
        let mut m = egui::Mesh::default();
        m.colored_vertex(r.left_top(), top);
        m.colored_vertex(r.right_top(), top);
        m.colored_vertex(r.right_bottom(), bottom);
        m.colored_vertex(r.left_bottom(), bottom);
        m.add_triangle(0, 1, 2);
        m.add_triangle(0, 2, 3);
        self.ui.painter().add(m);
    }
    fn hgrad(&self, x0: f32, y0: f32, x1: f32, y1: f32, left: Color, right: Color) {
        let r = self.rect(x0, y0, x1, y1);
        let mut m = egui::Mesh::default();
        m.colored_vertex(r.left_top(), left);
        m.colored_vertex(r.right_top(), right);
        m.colored_vertex(r.right_bottom(), right);
        m.colored_vertex(r.left_bottom(), left);
        m.add_triangle(0, 1, 2);
        m.add_triangle(0, 2, 3);
        self.ui.painter().add(m);
    }
    fn icon(&self, name: &str, x: f32, y: f32, align: Align2, h: f32, tint: Color) -> f32 {
        paint_icon(self.ui, icon(name), self.p(x, y), align, h * self.k, tint) / self.k
    }
    fn item(&self, item: &str, x: f32, y: f32, align: Align2, max: egui::Vec2, tint: Color) -> egui::Vec2 {
        fit_icon(self.ui, item_icon(item), self.p(x, y), align, max * self.k, tint) / self.k
    }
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
    /// The spectator HUD for the observed player. CS2 keeps it in a free camera too (he5, mo6),
    /// and drops the dead player's status bar and weapon column (area5/death).
    pub(super) fn hud(&self, ui: &Ui, rect: Rect, poses: &[Option<Pose>]) {
        let roster = self.roster(poses);
        let poses = &roster[..];
        let info = hudinfo::get();
        let info = info.as_deref();
        assets::request_avatars(self.d.tracks.iter().map(|t| t.id).collect());
        let l = L { ui, r: rect, k: rect.height() / 900., typer: &self.textures.typer };
        let cx = rect.width() / l.k / 2.;
        self.team_bar(&l, cx, poses, info);
        self.kill_feed(&l, info);
        if self.free.is_some() && self.transport {
            text(ui, rect.left_bottom() + vec2(20., -46.) * l.k, Align2::LEFT_BOTTOM, "FREE CAMERA   Drag to look · WASD · Q/E · Shift", 15. * l.k, CT_TEXT);
        }
        let Some(p) = poses[self.player] else { return };
        self.radar(&l, poses, p, info);
        self.round_banner(&l, cx);
        // Money, bottom left.
        let col = hud_color(p.ct);
        l.text_shadow(Face::Wide, 21., &format!("{} $", p.money), 76., 864., Align2::LEFT_CENTER, col, 0.4);
        if p.hp > 0 {
            self.status_bar(&l, cx, p, info);
            self.weapon_column(&l, p, info);
        }
    }

    /// Top centre: both teams' player cards around the round clock and score.
    fn team_bar(&self, l: &L, cx: f32, poses: &[Option<Pose>], info: Option<&hudinfo::Info>) {
        let d = &self.d;
        let ri = d.round_at(self.t);
        let r = &d.rounds[ri];
        let (ct_score, t_score) = score(d, self.t);
        let last_action = d.bomb.iter().rev().find(|e| e.0 >= r.start && e.0 <= self.t as i32);
        let planted = last_action.filter(|e| e.1 == "finish_plant" || e.1 == "plant");
        let timer = if self.t < r.live as f32 {
            clock((r.live as f32 - self.t) / d.hz)
        } else if self.t >= r.end as f32 || planted.is_some() {
            String::new()
        } else {
            clock(115. - (self.t - r.live as f32) / d.hz)
        };
        // Score and clock (#ScoreAndTime, 84 px wide at 1080p).
        let (x0, x1) = (cx - 35., cx + 35.);
        l.fill(x0, 4., x1, 31., Color::from_black_alpha(200));
        // Score half: 106 px (1080p) container fading out at the bottom, split by a hairline.
        l.vgrad(x0, 31., x1, 80., Color::from_black_alpha(150), Color::from_black_alpha(90));
        l.vgrad(x0, 80., x1, 92., Color::from_black_alpha(90), Color::TRANSPARENT);
        l.hgrad(x0, 31., cx, 32., Color::TRANSPARENT, Color::from_white_alpha(40));
        l.hgrad(cx, 31., x1, 32., Color::from_white_alpha(40), Color::TRANSPARENT);
        l.vgrad(cx - 0.5, 32., cx + 0.5, 86., Color::from_white_alpha(40), Color::TRANSPARENT);
        if let Some(b) = planted {
            let pulse = 0.75 + 0.25 * ((self.t - b.0 as f32) / d.hz * std::f32::consts::TAU / 0.8).sin();
            l.icon("hud/teamcounter/teamcounter_bomb-planted", cx, 17.5, Align2::CENTER_CENTER, 22., alpha(Color::from_rgb(184, 0, 0), pulse));
        } else {
            l.text(Face::Wide, 14., &timer, cx, 17.5, Align2::CENTER_CENTER, Color::WHITE);
        }
        let alive = |ct: bool| poses.iter().flatten().filter(|q| q.ct == ct && q.hp > 0).count();
        for (ct, x, sc, col) in [(true, cx - 17., ct_score, CT_SCORE), (false, cx + 17., t_score, T_SCORE)] {
            l.text(Face::Wide, 14., &sc.to_string(), x, 47., Align2::CENTER_CENTER, col);
            l.text(Face::Medium, 7.5, &alive(ct).to_string(), x - 2.5, 70., Align2::LEFT_CENTER, col);
            // Alive pawn icon: head and shoulders.
            let p = l.ui.painter();
            p.circle_filled(l.p(x - 5.5, 67.), 1.6 * l.k, col);
            p.rect_filled(l.rect(x - 7.5, 69., x - 3.5, 73.5), 1.2 * l.k, col);
        }

        let kills_this_round = |id: u64| {
            d.kills.iter().filter(|k| k.killer == id && k.victim != id && k.tick >= r.start && k.tick as f32 <= self.t).map(|k| k.head).collect::<Vec<_>>()
        };
        for ct in [true, false] {
            let mut team: Vec<(usize, Pose)> = poses.iter().enumerate().filter_map(|(i, q)| q.filter(|p| p.ct == ct).map(|p| (i, p))).collect();
            team.sort_by_key(|(i, _)| info.and_then(|f| f.players.get(&d.tracks[*i].id)).map_or(100 + *i as i32, |p| p.slot));
            team.truncate(5);
            let n = team.len();
            for (j, (slot, q)) in team.into_iter().enumerate() {
                let x = if ct { cx - 35. - 48. * (n - j) as f32 } else { cx + 35. + 48. * j as f32 };
                let id = d.tracks[slot].id;
                self.card(l, x, slot, id, q, info, &kills_this_round(id));
            }
        }
    }

    /// One 46 px wide card of the team bar.
    fn card(&self, l: &L, x: f32, slot: usize, id: u64, q: Pose, info: Option<&hudinfo::Info>, kills: &[bool]) {
        let ui = l.ui;
        let alive = q.hp > 0;
        let me = slot == self.player;
        let color = player_color(info, id);
        let w = 47.;
        // Equipment column background. The spectated player's column is their colour
        // (.AvatarL_BG) under a #555 to black gradient faded by a top/bottom mask; fitted on
        // CS2 frames as (y, share of the player colour, opacity) stops.
        let pc = color.unwrap_or(hud_color(q.ct));
        let round = egui::Rounding { nw: 0., ne: 0., sw: 8. * l.k, se: 8. * l.k };
        if me && alive {
            let stops: [(f32, f32, f32, f32); 7] =
                [(62., 0.15, 85., 0.8), (76., 0.2, 75., 0.77), (100., 0.3, 60., 0.67), (124., 0.5, 30., 0.6), (142., 0.85, 20., 0.66), (154., 0.97, 0., 0.76), (162., 1., 0., 0.7)];
            let shade = |&(_, t, g, a): &(f32, f32, f32, f32)| {
                let m = |c: u8| (c as f32 * t + g * (1. - t)).round() as u8;
                Color::from_rgba_unmultiplied(m(pc.r()), m(pc.g()), m(pc.b()), (a * 255.) as u8)
            };
            for s in stops.windows(2) {
                if s[1].0 < 162. {
                    l.vgrad(x, s[0].0, x + w, s[1].0, shade(&s[0]), shade(&s[1]));
                } else {
                    let r = l.rect(x, s[0].0, x + w, s[1].0);
                    ui.painter().rect_filled(r, round, shade(&s[0]));
                }
            }
        } else if me {
            ui.painter().rect_filled(l.rect(x, 16., x + w, 143.), round, alpha(pc, 0.4));
        } else if alive {
            l.vgrad(x, 16., x + w, 100., Color::from_black_alpha(130), Color::from_black_alpha(110));
            l.vgrad(x, 100., x + w, 160., Color::from_black_alpha(110), Color::TRANSPARENT);
        }
        // Name on its #000000cc strip (the spectated player's colour shows through).
        let strip = if me && alive {
            let m = |c: u8| (c as f32 * 0.58) as u8;
            Color::from_rgba_unmultiplied(m(pc.r()), m(pc.g()), m(pc.b()), 206)
        } else {
            Color::from_black_alpha(140)
        };
        l.fill(x, 4., x + w, 16., strip);
        let mut name = self.d.tracks[slot].name.clone();
        let wash = if q.ct { CT_NAME } else { T_NAME };
        while name.chars().count() > 3 && l.width(Face::Light, 8.5, &name) > w - 1. {
            name.pop();
            while name.ends_with(['.', ' ']) {
                name.pop();
            }
            name = name.trim_end_matches('…').to_owned() + "…";
            name = name.replacen("……", "…", 1);
            if l.width(Face::Light, 8.5, &name) <= w - 1. {
                break;
            }
            name.pop();
        }
        l.text(Face::Light, 8.5, &name, x + w / 2., 10.5, Align2::CENTER_CENTER, wash);
        // Avatar with the player's colour as border.
        let face = l.rect(x, 16., x + w, 61.);
        let tint = if alive { Color::WHITE } else { Color::from_white_alpha(14) };
        if let Some(tex) = self.textures.avatar(id, slot) {
            let inner = face.shrink(2. * l.k);
            ui.painter().image(tex.id(), inner, Rect::from_min_max(pos2(0., 0.), pos2(1., 1.)), tint);
        }
        if alive {
            let border = color.unwrap_or(hud_color(q.ct));
            ui.painter().rect_stroke(face.shrink(1. * l.k), 0., Stroke::new(2. * l.k, border));
            // Bomb carrier badge (.AvatarL__C4: 16 px, x -3, y -5, rgb(255, 255, 95) with a shadow).
            if q.bomb {
                let at = |o: f32| l.p(x + w - 2.5 + o, 56.8 + o);
                fit_icon(ui, item_icon("c4"), at(1.), Align2::RIGHT_BOTTOM, vec2(13.3, 13.3) * l.k, Color::from_black_alpha(200));
                fit_icon(ui, item_icon("c4"), at(0.), Align2::RIGHT_BOTTOM, vec2(13.3, 13.3) * l.k, Color::from_rgb(255, 255, 95));
            }
        }
        // Health: white bar over a red gradient, number in black.
        if alive {
            let (hx0, hx1) = (x + 2., x + w - 2.);
            l.hgrad(hx0, 62.5, hx1, 74., Color::from_rgb(255, 0, 0), Color::from_rgba_unmultiplied(255, 0, 0, 0));
            l.fill(hx0, 62.5, hx0 + (hx1 - hx0) * q.hp as f32 / 100., 74., Color::WHITE);
            l.text(Face::Bold, 7.6, &q.hp.to_string(), x + 3.4, 68.6, Align2::LEFT_CENTER, Color::from_rgb(10, 10, 10));
        }
        // Kills this round.
        let n = kills.len() as f32;
        for (i, head) in kills.iter().enumerate() {
            let kx = x + w / 2. + (i as f32 - (n - 1.) / 2.) * 9.;
            let name = if *head { "hud/teamcounter/killtype_headshot" } else { "hud/teamcounter/killtype_default" };
            l.icon(name, kx, 81.5, Align2::CENTER_CENTER, 8.5, if alive { Color::WHITE } else { Color::from_gray(221) });
        }
        let dim = if alive { Color::WHITE } else { Color::from_white_alpha(110) };
        // Money: the amount and "$" with a 6 px gap, centred.
        let amount = q.money.to_string();
        let total = l.width(Face::Wide, 7.4, &amount) + 5. + l.width(Face::Wide, 7.4, "$");
        let mx = x + w / 2. - total / 2.;
        l.text_shadow(Face::Wide, 7.4, &amount, mx, 97., Align2::LEFT_CENTER, dim, 0.5);
        l.text_shadow(Face::Wide, 7.4, "$", mx + total, 97., Align2::RIGHT_CENTER, dim, 0.5);
        if !alive {
            return;
        }
        // Main weapon, grenades, then armor and kit/bomb.
        let main = [q.primary, q.secondary].into_iter().map(|i| self.d.items[i as usize].as_str()).find(|s| !s.is_empty());
        if let Some(item) = main {
            l.item(item, x + w / 2., 113., Align2::CENTER_CENTER, vec2(33., 13.8), Color::WHITE);
        }
        // Grenades flow right to left in 13.5 px (1080p) slots.
        let nades = grenades(&q);
        let slot_w = 11.25;
        let nx = x + w / 2. + nades.len() as f32 * slot_w / 2.;
        for (i, n) in nades.into_iter().enumerate() {
            l.item(n, nx - (i as f32 + 0.5) * slot_w, 131., Align2::CENTER_CENTER, vec2(slot_w, 13.3), Color::WHITE);
        }
        let mut gear: Vec<(&str, Color)> = Vec::new();
        if q.armor > 0 {
            gear.push((if q.helmet { "hud/teamcounter/armor_helmet" } else { "hud/teamcounter/armor" }, Color::WHITE));
        }
        if q.kit {
            gear.push(("defuser", Color::WHITE));
        }
        if q.bomb {
            gear.push(("c4", Color::WHITE));
        }
        let gx0 = x + w / 2. - (gear.len() as f32 * 11. - 1.) / 2.;
        for (i, (name, c)) in gear.into_iter().enumerate() {
            let src = if name.starts_with("hud/") { icon(name) } else { item_icon(name) };
            fit_icon(l.ui, src, l.p(gx0 + i as f32 * 11. + 5., 147.), Align2::CENTER_CENTER, vec2(10., 14.) * l.k, c);
        }
    }

    /// Bottom centre: health and armor, the spectated player's name and avatar, weapon and ammo.
    fn status_bar(&self, l: &L, cx: f32, p: Pose, info: Option<&hudinfo::Info>) {
        let d = &self.d;
        let ui = l.ui;
        let col = hud_color(p.ct);
        let track = &d.tracks[self.player];
        let (x0, x1) = (cx - 191., cx + 191.);
        l.fill(x0, 828., x1, 886., Color::from_rgba_unmultiplied(28, 30, 36, 196));
        l.fill(x0, 828., x0 + 1.6, 886., col);
        l.fill(x1 - 1.6, 828., x1, 886., col);
        // Health with its underline, armor shield to the left.
        let hp = p.hp.to_string();
        let hr = l.text(Face::Wide, 22.5, &hp, cx - 193., 857., Align2::RIGHT_CENTER, col);
        let hw = hr.width() / l.k;
        // The underline spans the digits' ink, not the padded text box.
        l.fill(cx - 193. - hw + 3., 873., cx - 197., 877., col);
        if p.armor > 0 {
            let sx = cx - 193. - hw - 19.;
            l.icon(if p.helmet { "hud/armor_helmet" } else { "hud/armor" }, sx, 857., Align2::CENTER_CENTER, 38., col);
            l.text(Face::Wide, 9., &p.armor.to_string(), sx, 862., Align2::CENTER_CENTER, col);
        }
        // Name, avatar.
        l.text(Face::Medium, 9., &track.name, cx - 179., 856.5, Align2::LEFT_CENTER, col);
        if let Some(tex) = self.textures.avatar(track.id, self.player) {
            let c = l.p(cx, 857.);
            let rad = 25. * l.k;
            let mut m = egui::Mesh::with_texture(tex.id());
            m.vertices.push(egui::epaint::Vertex { pos: c, uv: pos2(0.5, 0.5), color: Color::WHITE });
            for i in 0..=48 {
                let a = std::f32::consts::TAU * i as f32 / 48.;
                let v = egui::Vec2::angled(a);
                m.vertices.push(egui::epaint::Vertex { pos: c + v * rad, uv: pos2(0.5 + v.x * 0.5, 0.5 + v.y * 0.5), color: Color::WHITE });
                if i > 0 {
                    m.add_triangle(0, i, i + 1);
                }
            }
            ui.painter().add(m);
        }
        // Weapon and finish names.
        let item = d.items[p.item as usize].as_str();
        let sample = info.and_then(|f| f.at(track.id, self.t));
        let def = sample.map(|s| s.def).filter(|d| *d > 0);
        let skin = sample.and_then(|s| lang()?.skin(s.paint));
        let name = lang().map_or_else(|| item.to_uppercase(), |g| g.weapon(item, def));
        // Weapon name on top whether or not a finish name follows.
        l.text(Face::Narrow, 9.5, &name, cx + 183., 846.5, Align2::RIGHT_CENTER, Color::from_gray(220));
        if let Some((skin, c)) = skin {
            l.text(Face::Narrow, 9., skin, cx + 183., 862.5, Align2::RIGHT_CENTER, c);
        }
        // Ammo: magazine, underline, reserve magazines.
        let clip = sample.filter(|s| s.def > 0 && s.clip >= 0).map(|s| s.clip as i32)
            .or_else(|| mag(item).map(|size| p.clip.map_or(size, i32::from)));
        if let Some(clip) = clip.filter(|_| mag(item).is_some()) {
            l.text(Face::Wide, 22.5, &clip.to_string(), cx + 222.5, 857., Align2::CENTER_CENTER, col);
            l.hgrad(cx + 196., 873., cx + 205., 874., alpha(col, 0.5), col);
            l.fill(cx + 205., 873., cx + 236., 874., col);
            l.hgrad(cx + 236., 873., cx + 245., 874., col, alpha(col, 0.5));
            if let Some(res) = sample.map(|s| s.reserve).filter(|r| *r >= 0) {
                let rr = l.text(Face::Wide, 17., &res.to_string(), cx + 262., 856., Align2::LEFT_CENTER, col);
                let rx = (rr.right() - l.r.min.x) / l.k + 2.;
                l.icon("hud/ammo_reserve_magazine", rx, 855.5, Align2::LEFT_CENTER, 15., col);
            }
        }
    }

    /// Right edge: owned weapons by slot with the active one highlighted, grenades below.
    fn weapon_column(&self, l: &L, p: Pose, info: Option<&hudinfo::Info>) {
        let d = &self.d;
        // Icon tints measured on CS2 frames (unselected, selected).
        let (dim, bright) = if p.ct {
            (Color::from_rgb(146, 184, 226), Color::from_rgb(163, 204, 245))
        } else {
            (Color::from_rgb(238, 205, 143), Color::from_rgb(248, 239, 187))
        };
        let item = d.items[p.item as usize].as_str();
        let right = l.r.width() / l.k;
        let primary = d.items[p.primary as usize].as_str();
        let secondary = d.items[p.secondary as usize].as_str();
        let knife = if p.ct { "knife" } else { "knife_t" };
        let mut rows: Vec<(u8, &str, bool)> = Vec::new();
        if !primary.is_empty() {
            rows.push((1, primary, p.primary == p.item));
        }
        if !secondary.is_empty() {
            rows.push((2, secondary, p.secondary == p.item));
        }
        rows.push((3, knife, item.starts_with("knife") || item == "bayonet"));
        if p.bomb {
            rows.push((5, "c4", item == "c4"));
        }
        let sample = info.and_then(|f| f.at(d.tracks[self.player].id, self.t));
        // Rows stack upward from the knife row, 64 px apart. Icons keep their SVG proportions
        // at 0.7x of the 39.6 px icon height, centred; the selected one at 0.9x, bottom-aligned.
        let mut top = 770.;
        for (i, (slot, name, active)) in rows.into_iter().rev().enumerate() {
            if i > 0 {
                top -= 64.;
            }
            if active {
                l.item(name, right - 25., top + 36., Align2::RIGHT_BOTTOM, vec2(200., 39.6 * 0.9), bright);
            } else {
                l.item(name, right - 25., top + 22.7, Align2::RIGHT_CENTER, vec2(200., 39.6 * 0.7), dim);
            }
            l.text_shadow(Face::Bold, 8., &slot.to_string(), right - 10., top + 4., Align2::RIGHT_CENTER, Color::WHITE, 0.5);
            if active {
                let mut label = lang().map_or_else(|| name.to_uppercase(), |g| g.weapon(name, sample.map(|s| s.def).filter(|d| *d > 0)));
                if let Some((skin, _)) = sample.and_then(|s| lang()?.skin(s.paint)) {
                    label = format!("{label} | {skin}");
                }
                l.text_shadow(Face::Medium, 7.7, &label, right - 22., top + 49.5, Align2::RIGHT_CENTER, Color::WHITE, 0.5);
            }
        }
        // Grenade row: owned grenades from the right, empty pips for the rest of four.
        let nades = grenades(&p);
        for i in 0..4 {
            let gx = right - 33. - 40. * i as f32;
            if let Some(n) = nades.get(i) {
                let active = *n == item;
                l.item(n, gx, 857., Align2::CENTER_CENTER, vec2(60., 39.6 * if active { 0.9 } else { 0.7 }), if active { bright } else { dim });
            } else {
                l.ui.painter().circle_filled(l.p(gx, 857.), 4.6 * l.k, Color::from_black_alpha(170));
            }
        }
        if !nades.is_empty() {
            l.text_shadow(Face::Bold, 8., "4", right - 10., 842., Align2::RIGHT_CENTER, Color::WHITE, 0.5);
        }
    }

    /// Top left: whole-map radar with players, the bomb, smokes and fires, and the place name.
    fn radar(&self, l: &L, poses: &[Option<Pose>], me: Pose, info: Option<&hudinfo::Info>) {
        let d = &self.d;
        let ui = l.ui;
        let paint = ui.painter();
        let radar = l.rect(4., 4., 245., 245.);
        let side = radar.width();
        // CS2 darkens a blurred copy of the world: a flat warm brown with a quarter of the world
        // showing through stands in for the blur (he_molly 1960: backdrop (76, 66, 58) over sand).
        // The overview is added on top at 80% (CS2's map is greyer than the raw texture).
        paint.rect_filled(radar, 0., Color::from_rgba_premultiplied(28, 25, 23, 191));
        if let Some(tex) = &self.textures.radar {
            paint.image(tex.id(), radar, Rect::from_min_max(pos2(0., 0.), pos2(1., 1.)), Color::from_rgba_premultiplied(204, 204, 204, 0));
        }
        paint.rect_stroke(radar, 0., Stroke::new(1. * l.k, alpha(CT_HUD, 0.9)));
        // Bombsite letters over the overview's site markers.
        for (letter, x, y) in [("B", 55., 31.5), ("A", 196.8, 42.5)] {
            l.text_shadow(Face::Bold, 9.5, letter, x, y, Align2::CENTER_CENTER, Color::from_rgb(200, 166, 80), 0.6);
        }
        let (ox, oy, scale) = RADAR_POS;
        let to = |p: [f32; 3]| pos2(radar.left() + (p[0] - ox) / scale / 1024. * side, radar.top() + (oy - p[1]) / scale / 1024. * side);
        let tick = self.t as i32;
        for e in d.effects.iter().filter(|e| e.smoke && tick >= e.start && tick < e.end) {
            paint.circle_filled(to(e.pos), 144. / scale / 1024. * side, Color::from_rgba_unmultiplied(200, 200, 200, 120));
        }
        let c4 = |at: Pos2| self.textures.image(ui, "hud/radar/c4_sml", Rect::from_center_size(at, vec2(10., 10.) * l.k), Color::from_rgb(240, 130, 40));
        if let Some(g) = d.drops.iter().take_while(|g| g.start <= tick).filter(|g| g.item == "c4" && tick < g.end).last() {
            c4(to(g.pos));
        }
        // Radar numbers follow the team bar order: CT 1-5, T 6-0.
        let mut order: Vec<usize> = (0..poses.len()).filter(|i| poses[*i].is_some()).collect();
        order.sort_by_key(|i| (!poses[*i].unwrap().ct, info.and_then(|f| f.players.get(&d.tracks[*i].id)).map_or(100 + *i as i32, |p| p.slot)));
        let on_map = self.textures.images.get("hud/radar/icon-on-map");
        for (n, &i) in order.iter().enumerate().rev() {
            let q = poses[i].unwrap();
            let c = to(q.xyz);
            if !radar.contains(c) {
                continue;
            }
            let me_ = i == self.player;
            let col = if q.ct { Color::from_rgb(30, 210, 255) } else { Color::from_rgb(255, 221, 35) };
            if q.hp == 0 {
                let k = 2.5 * l.k;
                for dir in [vec2(1., 1.), vec2(1., -1.)] {
                    paint.line_segment([c - dir * k, c + dir * k], Stroke::new(1.5 * l.k, alpha(col, 0.7)));
                }
                continue;
            }
            let size = vec2(9.2, 9.2) * l.k;
            if me_ {
                // The spectated player's view cone: short and wide on CS2's radar.
                let mut m = egui::Mesh::default();
                m.colored_vertex(c, Color::from_white_alpha(170));
                for j in 0..=12 {
                    let a = (-q.yaw - 55. + 110. * j as f32 / 12.).to_radians();
                    m.colored_vertex(c + egui::Vec2::angled(a) * 15. * l.k, Color::TRANSPARENT);
                    if j > 0 {
                        m.add_triangle(0, j, j + 1);
                    }
                }
                paint.add(m);
            }
            if let Some(tex) = on_map {
                // The icon points up; turn it to the player's yaw.
                Image::new((tex.id(), size)).tint(col).rotate((90. - q.yaw).to_radians(), vec2(0.5, 0.5)).paint_at(ui, Rect::from_center_size(c, size));
            } else {
                paint.circle_filled(c, size.x / 2., col);
            }
            if me_ {
                // Team-coloured like the others, ringed in white.
                paint.circle_stroke(c, size.x / 2. + 0.6 * l.k, Stroke::new(1.3 * l.k, Color::WHITE));
            }
            let num = ((n + 1) % 10).to_string();
            l.typer.paint(ui, Face::Bold, 4. * l.k, &num, c, Align2::CENTER_CENTER, Color::from_rgb(20, 30, 40));
            if q.bomb {
                c4(c + vec2(-9., 1.) * l.k);
            }
        }
        let place = info.and_then(|f| f.at(d.tracks[self.player].id, self.t)).map(|s| info.unwrap().place(s)).unwrap_or("");
        if !place.is_empty() {
            let name = lang().map_or(place, |g| g.place(place));
            l.text_shadow(Face::Medium, 11.3, name, 125., 259.5, Align2::CENTER_CENTER, hud_color(me.ct), 0.25);
        }
    }

    /// "DÉBUT DU MATCH" when the first round goes live, and again when a seek lands in round 1
    /// (CS2 replays the alert after a demo skip: he_molly 1960, he5 2196, mo2 2420).
    fn round_banner(&self, l: &L, cx: f32) {
        let d = &self.d;
        let Some(first) = d.rounds.first() else { return };
        if d.round_at(self.t) != 0 {
            return;
        }
        let age = (self.t - self.banner_from.max(first.live as f32)) / d.hz;
        if !(0.0..super::BANNER_SECS).contains(&age) {
            return;
        }
        let fade = ((super::BANNER_SECS - age) / 0.5).clamp(0., 1.);
        let label = lang().and_then(|g| g.tr("SFUI_Notice_Alert_Match_Start")).unwrap_or("MATCH START").to_uppercase();
        // A light darkening (the world shows through at 0.83, measured on he5, he_molly, mo2)
        // between 2 px blue-grey end rules.
        let (x0, x1) = (cx - 123., cx + 125.);
        l.fill(x0, 625., x1, 656., Color::from_black_alpha((44. * fade) as u8));
        for x in [x0, x1 - 2.] {
            l.fill(x, 625., x + 2., 656., alpha(Color::from_rgb(120, 146, 178), 0.8 * fade));
        }
        l.text(Face::Bold, 8., &label, cx + 1., 640.5, Align2::CENTER_CENTER, alpha(Color::from_gray(232), fade));
    }

    /// Top right: kill notices with clan tags, weapon and modifier icons.
    fn kill_feed(&self, l: &L, info: Option<&hudinfo::Info>) {
        let d = &self.d;
        let r = &d.rounds[d.round_at(self.t)];
        let right = l.r.width() / l.k - 18.;
        let mut y = 61.5;
        for k in d.kills.iter().filter(|k| k.tick >= r.start && k.tick as f32 <= self.t) {
            let life = 5.;
            let age = (self.t - k.tick as f32) / d.hz;
            if age > life + 1. {
                continue;
            }
            let fade = (life + 1. - age).clamp(0., 1.);
            let side = |id: u64| d.tracks.iter().find(|t| t.id == id).and_then(|t| t.at(k.tick as f32 - 1.)).map(|q| q.ct);
            let col = |id: u64| alpha(match side(id) { Some(true) => CT_FEED, Some(false) => T_FEED, None => Color::WHITE }, fade);
            let clan = |id: u64| info.and_then(|f| f.players.get(&id)).map(|p| p.clan.as_str()).filter(|c| !c.is_empty());
            let cap = 8.6;
            let face = Face::Narrow;
            let blind = d.tracks.iter().find(|t| t.id == k.killer).and_then(|t| t.at(k.tick as f32)).is_some_and(|p| p.blinded);
            // Measure the row from right to left.
            let mut parts: Vec<(f32, Box<dyn Fn(f32, f32) + '_>)> = Vec::new();
            let name_part = |id: u64| -> Vec<(f32, Box<dyn Fn(f32, f32) + '_>)> {
                let mut v: Vec<(f32, Box<dyn Fn(f32, f32) + '_>)> = Vec::new();
                if let Some(tag) = clan(id) {
                    let t = format!("[{tag}]");
                    // Clan tags read lighter and narrower than names.
                    let w = l.width(Face::Light, cap, &t);
                    // Rasterized text boxes carry ~4 px of padding; parts butt together.
                    v.push((w - 1., Box::new(move |x, y| { l.text_shadow(Face::Light, cap, &t, x, y, Align2::LEFT_CENTER, col(id), 0.8 * fade); })));
                }
                let n = d.name(id).to_owned();
                let w = l.width(face, cap, &n);
                v.push((w - 3., Box::new(move |x, y| { l.text_shadow(face, cap, &n, x, y, Align2::LEFT_CENTER, col(id), 0.8 * fade); })));
                v
            };
            if k.killer != 0 && k.killer != k.victim {
                parts.extend(name_part(k.killer));
                if k.assister != 0 && k.assister != k.killer {
                    let plus = "+".to_owned();
                    parts.push((l.width(face, cap, "+") + 6., Box::new(move |x, y| { l.text_shadow(face, cap, &plus, x + 2., y, Align2::LEFT_CENTER, alpha(Color::WHITE, fade), 0.8 * fade); })));
                    parts.extend(name_part(k.assister));
                }
            }
            let icon_h = 18.;
            let mut icons: Vec<Option<ImageSource<'static>>> = Vec::new();
            if k.flash_assist {
                icons.push(icon("hud/deathnotice/blind_kill"));
            }
            icons.push(item_icon(&k.item));
            for (on, name) in [(blind, "hud/deathnotice/blind_kill"), (k.noscope, "hud/deathnotice/noscope"), (k.smoke, "hud/deathnotice/smoke_kill"), (k.wallbang, "hud/deathnotice/penetrate"), (k.head, "hud/deathnotice/icon_headshot")] {
                if on {
                    icons.push(icon(name));
                }
            }
            for src in icons {
                let size = src.clone().and_then(|s| Image::new(s).load_and_calc_size(l.ui, vec2(icon_h * 8., icon_h) * l.k)).unwrap_or(vec2(icon_h, icon_h) * l.k) / l.k;
                parts.push((size.x + 6., Box::new(move |x, y| {
                    paint_icon(l.ui, src.clone(), l.p(x + 3., y), Align2::LEFT_CENTER, icon_h * l.k, alpha(Color::WHITE, fade));
                })));
            }
            parts.extend(name_part(k.victim));
            let width: f32 = parts.iter().map(|p| p.0).sum::<f32>() + 16.;
            let h = 24.5;
            let row = l.rect(right - width, y, right, y + h);
            let rounding = 2.5 * l.k;
            // DeathNotice_Killer / _Victim (red border, red backdrop, 1.5x lifetime) only mark
            // the local player; in demos every notice uses the plain backdrop (CS2 frames).
            l.ui.painter().rect_filled(row, rounding, alpha(Color::from_black_alpha(160), fade));
            let mut x = right - width + 8.;
            for (w, draw) in &parts {
                draw(x, y + h / 2. + 0.5);
                x += w;
            }
            y += h + 3.;
        }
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
            team.sort_by_key(|(t, _)| std::cmp::Reverse(self.scores.at(t.id, tick).kills));
            let played = d.rounds.partition_point(|r| r.live <= tick).max(1) as u32;
            for (t, q) in team {
                let q = q.unwrap();
                let score = self.scores.at(t.id, tick);
                let (k, dth, a) = (score.kills, score.deaths, score.assists);
                let hs = score.headshots * 100 / k.max(1);
                let row = Rect::from_min_size(pos2(board.left() + 12. * s, y), vec2(board.width() - 24. * s, row_h - 3. * s));
                let me = self.free.is_none() && d.tracks[self.player].id == t.id;
                paint.rect_filled(row, 2., if me { col.gamma_multiply(0.35) } else { Color::from_white_alpha(8) });
                let dim = if q.hp == 0 { Color::from_white_alpha(90) } else { Color::WHITE };
                let c = row.center().y;
                let slot = d.tracks.partition_point(|tr| tr.id < t.id);
                let face = Rect::from_center_size(pos2(cols[0] + 12. * s, c), vec2(24., 24.) * s);
                if let Some(tex) = self.textures.avatars.get(&t.id) {
                    paint.image(tex.id(), face, Rect::from_min_max(pos2(0., 0.), pos2(1., 1.)), dim);
                } else {
                    self.textures.portrait(ui, slot, face, dim);
                }
                text(ui, pos2(cols[0] + 34. * s, c), Align2::LEFT_CENTER, &t.name, 16. * s, if q.hp == 0 { dim } else { txt });
                text(ui, pos2(cols[1], c), Align2::LEFT_CENTER, format!("${}", q.money), 15. * s, MONEY);
                text(ui, pos2(cols[2], c), Align2::LEFT_CENTER, k, 16. * s, dim);
                text(ui, pos2(cols[3], c), Align2::LEFT_CENTER, a, 16. * s, dim);
                text(ui, pos2(cols[4], c), Align2::LEFT_CENTER, dth, 16. * s, dim);
                text(ui, pos2(cols[5], c), Align2::LEFT_CENTER, score.damage / played, 15. * s, dim);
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
        let _ = PANEL;
    }
}
