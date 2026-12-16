//! Game data behind the HUD: Panorama SVG icons and textures, the game's localization in
//! the player's Steam language, weapon and paint kit names from items_game.txt, HUD text
//! rasterized from a DIN-like font, and Steam avatars that DemoLab already saved.
use ab_glyph::{Font, FontVec, PxScale, ScaleFont, VariableFont, point};
use eframe::egui::{self, Color32 as Color};
use heatel::{DirSource, Vpk};
use std::{
    cell::RefCell,
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
};

pub struct Assets {
    /// SVG sources keyed by path under panorama/images without extension
    /// ("hud/teamcounter/armor"), plus equipment icons by bare name ("ak47").
    pub icons: HashMap<String, Arc<[u8]>>,
    pub font: Option<Vec<u8>>,
    pub radar: Option<(usize, usize, Vec<u8>)>,
    /// Raster HUD images keyed like icons ("hud/radar/icon-on-map").
    pub images: HashMap<String, (usize, usize, Vec<u8>)>,
    pub portraits: Vec<egui::ColorImage>,
    pub lang: Lang,
    /// HUD faces: Bahnschrift (Windows) at Stratum2's weights, with Noto Sans Bold as fallback.
    pub faces: Vec<FontVec>,
}

pub static ASSETS: OnceLock<Assets> = OnceLock::new();

pub fn load(dir: PathBuf) {
    std::thread::spawn(move || {
        let src = DirSource::new(&dir);
        let mut icons = HashMap::new();
        let mut portraits = Vec::new();
        let mut radar = None;
        let mut images = HashMap::new();
        let mut files: HashMap<&str, Vec<u8>> = HashMap::new();
        if let Ok(pak) = Vpk::open(&src, "pak01_dir.vpk") {
            let image = |path: &str| crate::world::rgba(&pak.read_file(&src, path).ok()?).ok();
            radar = image("panorama/images/overheadmaps/de_dust2_radar_psd.vtex_c");
            for name in ["hud/radar/icon-on-map", "hud/radar/icon-selected", "hud/radar/icon-direction-indicator", "hud/radar/c4_sml", "hud/healtharmor/icon-shield", "hud/teamcounter/teamcounter_skull"] {
                if let Some(img) = image(&format!("panorama/images/{name}_png.vtex_c")) {
                    images.insert(name.to_owned(), img);
                }
            }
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
                let svg: Arc<[u8]> = Arc::from(&raw[a..b + 6]);
                let key = rest.trim_end_matches(".vsvg_c");
                if let Some(name) = key.strip_prefix("icons/equipment/") {
                    icons.insert(name.to_owned(), svg.clone());
                }
                icons.insert(key.to_owned(), svg);
            }
            let language = steam_language(&dir);
            for (key, path) in [
                ("loc", format!("resource/csgo_{language}.txt")),
                ("en", "resource/csgo_english.txt".into()),
                ("items", "scripts/items/items_game.txt".into()),
            ] {
                if let Ok(raw) = pak.read_file(&src, &path) {
                    files.insert(key, raw);
                }
            }
        }
        let text = |k: &str| files.get(k).map(|b| String::from_utf8_lossy(b).into_owned()).unwrap_or_default();
        let lang = Lang::new(&text("loc"), &text("en"), &text("items"));
        let font = std::fs::read(dir.join("panorama/fonts/notosans-bold.ttf")).ok();
        let windir = std::env::var_os("WINDIR").map_or(PathBuf::from("C:/Windows"), PathBuf::from);
        let mut faces = Vec::new();
        if let Ok(raw) = std::fs::read(windir.join("Fonts/bahnschrift.ttf")) {
            // Stratum2 Bold, Stratum2 Regular (medium), Stratum2 Light Condensed.
            for (wght, wdth) in [(700., 100.), (600., 100.), (350., 75.)] {
                if let Ok(mut f) = FontVec::try_from_vec(raw.clone()) {
                    f.set_variation(b"wght", wght);
                    f.set_variation(b"wdth", wdth);
                    faces.push(f);
                }
            }
        }
        if let Some(f) = font.clone().and_then(|raw| FontVec::try_from_vec(raw).ok()) {
            faces.push(f);
        }
        eprintln!("HUD: {} icons, {} portraits, {} strings", icons.len(), portraits.len(), lang.loc.len());
        let _ = ASSETS.set(Assets { icons, font, radar, images, portraits, lang, faces });
    });
}
fn find(h: &[u8], n: &[u8]) -> Option<usize> {
    h.windows(n.len()).position(|w| w == n)
}
fn rfind(h: &[u8], n: &[u8]) -> Option<usize> {
    h.windows(n.len()).rposition(|w| w == n)
}

/// CS2's language from the Steam app manifest next to the game (steamapps/appmanifest_730.acf).
fn steam_language(game: &Path) -> String {
    game.ancestors()
        .find(|p| p.file_name().is_some_and(|n| n.eq_ignore_ascii_case("steamapps")))
        .and_then(|apps| std::fs::read_to_string(apps.join("appmanifest_730.acf")).ok())
        .and_then(|acf| {
            let line = acf.lines().find(|l| l.trim_start().starts_with("\"language\""))?;
            let value = line.split('"').nth(3)?.trim().to_ascii_lowercase();
            (!value.is_empty() && value.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')).then_some(value)
        })
        .unwrap_or_else(|| "english".into())
}

/// Tokens of a Valve KeyValues text file: quoted or bare strings and braces.
fn kv_tokens(s: &str) -> impl Iterator<Item = &str> {
    let b = s.as_bytes();
    let mut i = 0;
    std::iter::from_fn(move || {
        loop {
            while i < b.len() && b[i].is_ascii_whitespace() {
                i += 1;
            }
            if i + 1 < b.len() && b[i] == b'/' && b[i + 1] == b'/' {
                while i < b.len() && b[i] != b'\n' {
                    i += 1;
                }
                continue;
            }
            break;
        }
        if i >= b.len() {
            return None;
        }
        let start = i;
        match b[i] {
            b'{' | b'}' => {
                i += 1;
                Some(&s[start..i])
            }
            b'"' => {
                i += 1;
                while i < b.len() && b[i] != b'"' {
                    i += if b[i] == b'\\' { 2 } else { 1 };
                }
                i = (i + 1).min(b.len());
                Some(&s[start + 1..(i - 1).max(start + 1)])
            }
            _ => {
                while i < b.len() && !b[i].is_ascii_whitespace() && !matches!(b[i], b'{' | b'}' | b'"') {
                    i += 1;
                }
                Some(&s[start..i])
            }
        }
    })
}
/// Calls `f(path, key, value)` for every key/value pair; `path` holds the enclosing block keys.
fn kv_walk<'a>(s: &'a str, mut f: impl FnMut(&[&'a str], &'a str, &'a str)) {
    let s = s.trim_start_matches('\u{feff}');
    let mut path: Vec<&str> = Vec::new();
    let mut key: Option<&str> = None;
    for t in kv_tokens(s) {
        match (t, key) {
            ("{", Some(k)) => {
                path.push(k);
                key = None;
            }
            ("{", None) => path.push(""),
            ("}", _) => {
                path.pop();
                key = None;
            }
            (v, Some(k)) => {
                f(&path, k, v);
                key = None;
            }
            (k, None) => key = Some(k),
        }
    }
}

#[derive(Default)]
pub struct Lang {
    /// Lowercase token to text, game language first, English filling gaps.
    loc: HashMap<String, String>,
    /// "weapon_ak47" or item definition index to its name token.
    weapons: HashMap<String, String>,
    by_def: HashMap<u16, String>,
    /// Paint kit id to (name token, item rarity).
    kits: HashMap<u16, (String, u8)>,
}

/// Item rarity colours (items_game.txt "colors", desc_common .. desc_immortal).
const RARITY: [Color; 8] = [
    Color::from_rgb(106, 97, 86),
    Color::from_rgb(176, 195, 217),
    Color::from_rgb(94, 152, 217),
    Color::from_rgb(75, 105, 255),
    Color::from_rgb(136, 71, 255),
    Color::from_rgb(211, 44, 230),
    Color::from_rgb(235, 75, 75),
    Color::from_rgb(228, 174, 57),
];

impl Lang {
    fn new(loc: &str, en: &str, items: &str) -> Self {
        let mut map = HashMap::new();
        for text in [en, loc] {
            kv_walk(text, |path, k, v| {
                if path.last() == Some(&"Tokens") {
                    map.insert(k.to_ascii_lowercase(), v.replace("\\\"", "\"").replace("\\n", " "));
                }
            });
        }
        let mut prefabs: HashMap<&str, (Option<&str>, Option<&str>)> = HashMap::new();
        let mut defs: HashMap<&str, (Option<&str>, Option<&str>, Option<&str>)> = HashMap::new();
        let mut kit_names: HashMap<&str, (Option<&str>, Option<&str>)> = HashMap::new();
        let mut kit_rarity: HashMap<&str, &str> = HashMap::new();
        let mut rarity_value: HashMap<&str, u8> = HashMap::new();
        let mut loot_rarity: HashMap<&str, &str> = HashMap::new();
        kv_walk(items, |path, k, v| match path {
            ["items_game", "prefabs", name] => {
                let e = prefabs.entry(name).or_default();
                match k {
                    "prefab" => e.0 = Some(v),
                    "item_name" => e.1 = Some(v),
                    _ => {}
                }
            }
            ["items_game", "items", id] => {
                let e = defs.entry(id).or_default();
                match k {
                    "name" => e.0 = Some(v),
                    "prefab" => e.1 = Some(v),
                    "item_name" => e.2 = Some(v),
                    _ => {}
                }
            }
            ["items_game", "paint_kits", id] => {
                let e = kit_names.entry(id).or_default();
                match k {
                    "name" => e.0 = Some(v),
                    "description_tag" => e.1 = Some(v),
                    _ => {}
                }
            }
            ["items_game", "paint_kits_rarity"] => {
                kit_rarity.entry(k).or_insert(v);
            }
            // Collection lists ("set_nuke_2_uncommon") hold the item's real grade.
            ["items_game", "client_loot_lists", list] if k.starts_with('[') => {
                if let (Some(kit), Some(grade)) = (k[1..].split(']').next(), list.rsplit('_').next())
                    && list.starts_with("set_")
                {
                    loot_rarity.entry(kit).or_insert(grade);
                }
            }
            ["items_game", "rarities", name] if k == "value" => {
                rarity_value.insert(name, v.parse().unwrap_or(0));
            }
            _ => {}
        });
        fn resolve<'a>(prefabs: &HashMap<&'a str, (Option<&'a str>, Option<&'a str>)>, mut prefab: Option<&'a str>, mut name: Option<&'a str>) -> Option<String> {
            for _ in 0..8 {
                if name.is_some() {
                    break;
                }
                let Some(p) = prefab.and_then(|p| prefabs.get(p)) else { break };
                (prefab, name) = (p.0, p.1);
            }
            name.map(|n| n.trim_start_matches('#').to_owned())
        }
        let mut weapons = HashMap::new();
        let mut by_def = HashMap::new();
        for (id, (name, prefab, item_name)) in &defs {
            if let Some(token) = resolve(&prefabs, *prefab, *item_name) {
                if let Some(n) = name {
                    weapons.insert(n.to_string(), token.clone());
                }
                if let Ok(id) = id.parse() {
                    by_def.insert(id, token);
                }
            }
        }
        let kits = kit_names
            .iter()
            .filter_map(|(id, (name, tag))| {
                // Collection grade when listed, else one above the finish's own rarity.
                let rarity = name
                    .and_then(|n| loot_rarity.get(n).and_then(|r| rarity_value.get(r)).copied())
                    .or_else(|| name.and_then(|n| kit_rarity.get(n)).and_then(|r| rarity_value.get(r)).map(|r| r + 1))
                    .unwrap_or(2);
                Some((id.parse().ok()?, ((*tag)?.trim_start_matches('#').to_owned(), rarity.min(7))))
            })
            .collect();
        Lang { loc: map, weapons, by_def, kits }
    }
    pub fn tr(&self, token: &str) -> Option<&str> {
        self.loc.get(&token.trim_start_matches('#').to_ascii_lowercase()).map(String::as_str)
    }
    /// Display name of a demo weapon ("usp_silencer", "m4a4", "knife_default_ct").
    pub fn weapon(&self, item: &str, def: Option<u16>) -> String {
        let id = match item {
            "m4a4" => "m4a1",
            "p2000" => "hkp2000",
            "glock18" => "glock",
            "incendiary" => "incgrenade",
            "knife_default_ct" => "knife",
            "knife_default_t" => "knife_t",
            s => s,
        };
        def.and_then(|d| self.by_def.get(&d))
            .or_else(|| self.weapons.get(&format!("weapon_{id}")))
            .and_then(|t| self.tr(t))
            .map(str::to_owned)
            .unwrap_or_else(|| item.to_uppercase())
    }
    /// Finish name and rarity colour for a paint kit.
    pub fn skin(&self, kit: u16) -> Option<(&str, Color)> {
        let (tag, rarity) = self.kits.get(&kit).filter(|_| kit > 0)?;
        Some((self.tr(tag)?, RARITY[*rarity as usize]))
    }
    /// Localized place name ("BombsiteB" -> "Site de bombe B").
    pub fn place<'a>(&'a self, name: &'a str) -> &'a str {
        self.tr(name).unwrap_or(name)
    }
}

/// Text styles: bold, regular and light condensed (Stratum2's HUD faces).
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub enum Face {
    Bold = 0,
    Medium = 1,
    Light = 2,
    /// Bold, drawn 1.14x wider: Stratum2's big HUD digits are wider than Bahnschrift's.
    Wide = 3,
    /// Medium, drawn 0.92x narrower: the kill feed's Stratum2 Regular.
    Narrow = 4,
}

/// One rasterized line of text: white coverage in a texture, sized in physical pixels.
struct Line {
    tex: egui::TextureHandle,
    /// Size in physical pixels and baseline offset from the top.
    size: [f32; 2],
    baseline: f32,
    used: u64,
}

/// Rasterizes HUD text with ab_glyph so the font's weight and width axes can be chosen,
/// caching one texture per distinct string and size.
#[derive(Default)]
pub struct Typer {
    lines: RefCell<HashMap<(String, Face, u32), Line>>,
    frame: std::cell::Cell<u64>,
}

impl Face {
    fn index(self) -> usize {
        match self {
            Face::Wide => 0,
            Face::Narrow => 1,
            f => f as usize,
        }
    }
    fn stretch(self) -> f32 {
        match self {
            Face::Wide => 1.14,
            Face::Narrow => 0.92,
            Face::Light => 0.74,
            _ => 1.,
        }
    }
}

impl Typer {
    pub fn next_frame(&self) {
        let f = self.frame.get() + 1;
        self.frame.set(f);
        let mut lines = self.lines.borrow_mut();
        if lines.len() > 400 {
            lines.retain(|_, l| l.used + 120 > f);
        }
    }
    /// Width in points of `text` at cap height `cap` (points).
    pub fn width(&self, ctx: &egui::Context, face: Face, cap: f32, text: &str) -> f32 {
        self.line(ctx, face, cap, text, |l| l.size[0]).unwrap_or(0.) * face.stretch() / ctx.pixels_per_point()
    }
    fn line<R>(&self, ctx: &egui::Context, face: Face, cap: f32, text: &str, f: impl FnOnce(&Line) -> R) -> Option<R> {
        let ppp = ctx.pixels_per_point();
        let px = (cap * ppp * 8.).round() as u32;
        let key = (text.to_owned(), face, px);
        let mut lines = self.lines.borrow_mut();
        if !lines.contains_key(&key) {
            let a = ASSETS.get()?;
            let main = a.faces.get(face.index()).or_else(|| a.faces.last())?;
            let fallback = a.faces.last()?;
            let (image, size, baseline) = rasterize(main, fallback, px as f32 / 8., text)?;
            let tex = ctx.load_texture(format!("txt:{text}:{px}:{}", face as u8), image, egui::TextureOptions::LINEAR);
            lines.insert(key.clone(), Line { tex, size, baseline, used: 0 });
        }
        let l = lines.get_mut(&key)?;
        l.used = self.frame.get();
        Some(f(l))
    }
    /// Paints `text` so that its cap-height box (baseline to top of capitals) is anchored at `at`.
    pub fn paint(&self, ui: &egui::Ui, face: Face, cap: f32, text: &str, at: egui::Pos2, align: egui::Align2, color: Color) -> Option<egui::Rect> {
        if text.is_empty() {
            return None;
        }
        let ctx = ui.ctx();
        let ppp = ctx.pixels_per_point();
        let (tex, size, baseline) = self.line(ctx, face, cap, text, |l| (l.tex.id(), l.size, l.baseline))?;
        let w = size[0] * face.stretch() / ppp;
        let cap_box = align.anchor_size(at, egui::vec2(w, cap));
        let top = cap_box.bottom() - baseline / ppp;
        let x = cap_box.left();
        let min = egui::pos2((x * ppp).round() / ppp, (top * ppp).round() / ppp);
        let rect = egui::Rect::from_min_size(min, egui::vec2(size[0] * face.stretch(), size[1]) / ppp);
        let uv = egui::Rect::from_min_max(egui::pos2(0., 0.), egui::pos2(1., 1.));
        ui.painter().image(tex, rect, uv, color);
        Some(cap_box)
    }
}

/// Lays out one line with kerning and returns white RGBA coverage, its pixel size and the
/// baseline's offset from the top. `cap` is the cap height in pixels.
fn rasterize(font: &FontVec, fallback: &FontVec, cap: f32, text: &str) -> Option<(egui::ColorImage, [f32; 2], f32)> {
    // Cap height as a fraction of the pixel scale, measured on a rasterized 'H'.
    let scale_for = |f: &FontVec| {
        let ratio = f
            .outline_glyph(f.glyph_id('H').with_scale(100.))
            .map(|o| o.px_bounds().height() / 100.)
            .filter(|r| r.is_finite() && *r > 0.1)
            .unwrap_or(0.7);
        PxScale::from(cap / ratio)
    };
    let main = font.as_scaled(scale_for(font));
    let alt = fallback.as_scaled(scale_for(fallback));
    let pad = 2.;
    let ascent = main.ascent().max(alt.ascent()).ceil();
    let descent = main.descent().min(alt.descent()).floor();
    let mut glyphs = Vec::new();
    let mut x = pad;
    let mut prev: Option<(ab_glyph::GlyphId, bool)> = None;
    for c in text.chars() {
        let id = font.glyph_id(c);
        let primary = id.0 != 0 || c == ' ';
        let (id, sf) = if primary { (id, &main) } else { (fallback.glyph_id(c), &alt) };
        if let Some((p, same)) = prev
            && same == primary
        {
            x += sf.kern(p, id);
        }
        glyphs.push((id.with_scale_and_position(sf.scale(), point(x, pad + ascent)), primary));
        x += sf.h_advance(id);
        prev = Some((id, primary));
    }
    let w = (x + pad).ceil().clamp(1., 4096.) as usize;
    let h = (ascent - descent + 2. * pad).ceil().clamp(1., 1024.) as usize;
    let mut cov = vec![0f32; w * h];
    for (g, primary) in glyphs {
        let outlined = if primary { font.outline_glyph(g) } else { fallback.outline_glyph(g) };
        let Some(o) = outlined else { continue };
        let b = o.px_bounds();
        o.draw(|gx, gy, c| {
            let (px, py) = (b.min.x as i32 + gx as i32, b.min.y as i32 + gy as i32);
            if px >= 0 && py >= 0 && (px as usize) < w && (py as usize) < h {
                let v = &mut cov[py as usize * w + px as usize];
                *v = (*v + c).min(1.);
            }
        });
    }
    let pixels = cov.iter().map(|c| Color::from_white_alpha((c * 255.).round() as u8)).collect();
    let image = egui::ColorImage { size: [w, h], pixels };
    Some((image, [w as f32, h as f32], pad + ascent))
}

/// Steam avatars saved by DemoLab (%APPDATA%/cs2-demolab/avatars), decoded off the UI thread.
/// The viewer itself never contacts Steam.
static AVATARS: Mutex<Option<HashMap<u64, egui::ColorImage>>> = Mutex::new(None);
static AVATARS_ASKED: OnceLock<()> = OnceLock::new();

pub fn request_avatars(ids: Vec<u64>) {
    if AVATARS_ASKED.set(()).is_err() {
        return;
    }
    std::thread::spawn(move || {
        let mut out = HashMap::new();
        let dir = std::env::var_os("APPDATA").map(|a| PathBuf::from(a).join("cs2-demolab").join("avatars"));
        let index = dir.as_ref().and_then(|d| std::fs::read_to_string(d.join("index.json")).ok()).unwrap_or_default();
        for id in ids {
            let Some(at) = index.find(&format!("\"{id}\"")) else { continue };
            let entry = &index[at..];
            let entry = &entry[..entry.find('}').unwrap_or(entry.len())];
            let field = |k: &str| {
                let i = entry.find(&format!("\"{k}\""))? + k.len() + 2;
                let rest = entry[i..].trim_start().strip_prefix(':')?.trim_start().strip_prefix('"')?;
                Some(rest[..rest.find('"')?].to_owned())
            };
            let file = field("pic").or_else(|| field("hash").map(|h| format!("{h}.jpg")));
            let Some(path) = file.filter(|f| !f.contains(['/', '\\'])).and_then(|f| Some(dir.as_ref()?.join(f))) else { continue };
            let Ok(img) = std::fs::read(&path).map_err(|_| ()).and_then(|b| image::load_from_memory(&b).map_err(|_| ())) else { continue };
            let img = img.resize_exact(128, 128, image::imageops::FilterType::Triangle).to_rgba8();
            out.insert(id, egui::ColorImage::from_rgba_unmultiplied([128, 128], img.as_raw()));
        }
        eprintln!("HUD: {} Steam avatars from DemoLab's cache", out.len());
        if let Ok(mut g) = AVATARS.lock() {
            *g = Some(out);
        }
    });
}
/// Avatars once decoded (taken once by the UI thread).
pub fn take_avatars() -> Option<HashMap<u64, egui::ColorImage>> {
    AVATARS.lock().ok()?.take()
}
