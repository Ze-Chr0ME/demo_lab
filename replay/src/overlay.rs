//! CS2 spectator overlays drawn over the 3D view: player tags (weapon icon, name,
//! health, arrow) above every living player, and grenade trajectory trails.
//! Sizes are measured on CS2 reference frames at 1600x900 and scale with the view height.
use super::{Viewer, hud};
use crate::demo::{Demo, Pose};
use eframe::egui::{self, Align2, Color32 as Color, Pos2, Rect, Stroke, pos2, vec2};
use glam::{Mat4, Vec3, Vec4Swizzles};
use std::collections::HashMap;

/// Each trail point stays this long after the grenade passed it: in he_molly the molotov
/// trail near the thrower (2274) is there at 2410 and gone by 2440; sm4 keeps 13140 at 13300.
pub const TRAIL_SECONDS: f32 = 2.5;

/// Side of the thrower of each flight: the player nearest to its first sample.
pub fn trail_sides(d: &Demo) -> HashMap<i32, bool> {
    let mut sides = HashMap::new();
    for &(tick, pos, _, id) in &d.flights {
        sides.entry(id).or_insert_with(|| {
            d.tracks
                .iter()
                .filter_map(|t| t.at(tick as f32).filter(|p| p.hp > 0))
                .min_by(|a, b| a.eyes().distance_squared(pos.into()).total_cmp(&b.eyes().distance_squared(pos.into())))
                .is_some_and(|p| p.ct)
        });
    }
    sides
}

fn project(vp: Mat4, rect: Rect, p: Vec3) -> Option<Pos2> {
    let c = vp * p.extend(1.);
    (c.w > 1.).then(|| {
        let n = c.xyz() / c.w;
        pos2(rect.left() + (n.x * 0.5 + 0.5) * rect.width(), rect.top() + (0.5 - n.y * 0.5) * rect.height())
    })
}

impl Viewer {
    pub(super) fn trails(&self, paint: &egui::Painter, rect: Rect, vp: Mat4) {
        let f = &self.d.flights;
        let life = TRAIL_SECONDS * self.d.hz;
        let lo = f.partition_point(|s| (s.0 as f32) < self.t - life);
        let hi = f.partition_point(|s| s.0 as f32 <= self.t);
        let mut lines: HashMap<i32, Vec<(i32, Vec3)>> = HashMap::new();
        for &(tick, pos, _, id) in &f[lo..hi] {
            lines.entry(id).or_default().push((tick, pos.into()));
        }
        let s = rect.height() / 900.;
        for (id, mut points) in lines {
            // Continue to where the grenade is now, between samples.
            if let (Some(&(last, at)), Some(next)) = (points.last(), f[hi..].iter().take_while(|n| n.0 <= self.t as i32 + 1).find(|n| n.3 == id))
                && next.0 > last
            {
                let k = ((self.t - last as f32) / (next.0 - last) as f32).clamp(0., 1.);
                points.push((last, at.lerp(next.1.into(), k)));
            }
            let ct = self.trail_sides.get(&id).copied().unwrap_or(true);
            let (glow, core) = if ct {
                (Color::from_rgba_unmultiplied(110, 150, 255, 70), Color::from_rgb(222, 234, 255))
            } else {
                (Color::from_rgba_unmultiplied(245, 205, 60, 70), Color::from_rgb(255, 238, 140))
            };
            let mut run: Vec<Pos2> = Vec::new();
            let flush = |run: &mut Vec<Pos2>| {
                if run.len() > 1 {
                    paint.add(egui::Shape::line(run.clone(), Stroke::new(4.5 * s, glow)));
                    paint.add(egui::Shape::line(run.clone(), Stroke::new(1.6 * s, core)));
                }
                run.clear();
            };
            for (_, p) in points {
                match project(vp, rect, p) {
                    Some(q) => run.push(q),
                    None => flush(&mut run),
                }
            }
            flush(&mut run);
        }
    }

    /// Name tags as CS2 draws them for spectators: weapon icon (and the bomb), name, health
    /// and a small arrow above the head, visible through walls. Name and arrow take the
    /// player's competitive colour, health the team colour. Constant size beyond TAG_NEAR,
    /// larger when closer (he_molly: arrow 5.5 px wide at 950-2300 units, 9.7 px at 342).
    pub(super) fn tags(&self, ui: &egui::Ui, rect: Rect, vp: Mat4, eye: Vec3, poses: &[Option<Pose>]) {
        let paint = ui.painter_at(rect);
        let first = self.free.is_none().then_some(self.player);
        let round = &self.d.rounds[self.d.round_at(self.t)];
        let base = rect.height() / 900.;
        for (i, p) in poses.iter().enumerate() {
            let Some(p) = p.filter(|p| p.hp > 0) else { continue };
            if Some(i) == first {
                continue;
            }
            let Some(tip) = project(vp, rect, p.eyes() + Vec3::Z * 8.5) else { continue };
            if !rect.expand(40.).contains(tip) {
                continue;
            }
            let s = base * (TAG_NEAR / eye.distance(p.eyes()).max(1.)).clamp(1., 2.);
            let track = &self.d.tracks[i];
            let team = if p.ct { TAG_CT } else { TAG_T };
            let name = round.colors.get(&track.id).and_then(|&c| PLAYER_COLORS.get(c as usize)).copied().unwrap_or(team);
            paint.add(egui::Shape::convex_polygon(
                vec![tip + vec2(-2.75 * s, -4.5 * s), tip + vec2(2.75 * s, -4.5 * s), tip],
                name,
                Stroke::NONE,
            ));
            let text = |at: Pos2, s2: String, size: f32, color: Color| {
                let font = hud::font(size);
                paint.text(at + vec2(0.6, 0.6) * s, Align2::CENTER_BOTTOM, &s2, font.clone(), Color::from_black_alpha(110));
                paint.text(at, Align2::CENTER_BOTTOM, s2, font, color);
            };
            text(tip - vec2(0., 6.4 * s), format!("{} %", p.hp), 6. * s, team);
            let label = match round.clans.get(&track.id) {
                Some(clan) => format!("[{clan}] {}", track.name),
                None => track.name.clone(),
            };
            let label = fit(ui, label, 6.6 * s, TAG_WIDTH * s, name);
            let at = tip - vec2(0., 12.8 * s);
            let corner = at - vec2(label.size().x * 0.5, label.size().y);
            paint.galley_with_override_text_color(corner + vec2(0.6, 0.6) * s, label.clone(), Color::from_black_alpha(110));
            paint.galley(corner, label, name);
            let item = &self.d.items[p.item as usize];
            let at = tip - vec2(0., 24. * s);
            let w = hud::paint_icon(ui, hud::item_icon(item), at, Align2::CENTER_BOTTOM, 7.5 * s, Color::WHITE);
            if p.bomb {
                hud::paint_icon(ui, hud::item_icon("c4"), at - vec2(w * 0.5 + 2. * s, 0.), Align2::RIGHT_BOTTOM, 7.5 * s, Color::WHITE);
            }
        }
    }
}

/// Distance (units) under which CS2 starts enlarging the player tags.
const TAG_NEAR: f32 = 600.;
/// Widest tag label in px at 900 px view height and tag scale 1. CS2's condensed font fits
/// "[Teams Negev] chpf_the_king" whole in 64 px; this font needs about 90 for it.
const TAG_WIDTH: f32 = 90.;

/// CS2's label overflow: the font shrinks to fit `width`, down to 2/3 of `size`, then the
/// text is cut with an ellipsis.
fn fit(ui: &egui::Ui, label: String, size: f32, width: f32, color: Color) -> std::sync::Arc<egui::Galley> {
    let layout = |t: String, size: f32| ui.fonts(|f| f.layout_no_wrap(t, hud::font(size), color));
    let mut g = layout(label.clone(), size);
    // Glyph sizes snap to whole pixels, so shrink in steps.
    let mut k = 1.;
    while g.size().x > width && k > 2. / 3. {
        k = (k * (width / g.size().x).min(0.97)).max(2. / 3.);
        g = layout(label.clone(), size * k);
    }
    let chars: Vec<char> = label.chars().collect();
    let mut n = chars.len();
    while n > 1 && g.size().x > width {
        n -= 1;
        g = layout(chars[..n].iter().collect::<String>().trim_end().to_owned() + "...", size * k);
    }
    g
}

/// `m_iCompTeammateColor` 0..4: blue, green, yellow, orange, purple (Panorama
/// `color-player-*`), as the thin CS2 tag text actually shows them: the brightest pixels of
/// each name in he_molly (gurt, Ze-Chrome-, T-BUG, chpf_the_king, BixTheReal_Live).
const PLAYER_COLORS: [Color; 5] = [
    Color::from_rgb(131, 179, 206),
    Color::from_rgb(97, 157, 122),
    Color::from_rgb(193, 189, 63),
    Color::from_rgb(220, 129, 55),
    Color::from_rgb(183, 74, 131),
];
/// Health text and fallback name colours (team text colours as shown in the tags).
const TAG_T: Color = Color::from_rgb(214, 176, 88);
const TAG_CT: Color = Color::from_rgb(140, 185, 230);

impl Viewer {
    /// CS2's damage direction indicator: a soft red glow on the screen edge facing the
    /// attacker, fading over 0.4 s (reference area5/death: peak (241, 64, 71) at the edge,
    /// about 0.28 of the width deep and a third of the height tall, kept in the death cam).
    pub(super) fn damage_indicator(&self, paint: &egui::Painter, rect: Rect, view: &Pose) {
        let hz = self.d.hz;
        let id = self.d.tracks[self.player].id;
        let lo = self.d.hurts.partition_point(|h| (h.0 as f32) < self.t - 0.4 * hz);
        for h in self.d.hurts[lo..].iter().take_while(|h| h.0 as f32 <= self.t).filter(|h| h.1 == id && h.2 != id) {
            let Some(attacker) = self.d.tracks.iter().find(|t| t.id == h.2).and_then(|t| t.at(h.0 as f32)) else { continue };
            let age = (self.t - h.0 as f32) / hz;
            let strength = (1. - age / 0.4).clamp(0., 1.).powf(1.5) * (h.3 as f32 / 25.).clamp(0.5, 1.);
            let to = attacker.pos() - view.pos();
            let rel = to.y.atan2(to.x) - view.yaw.to_radians();
            // Screen direction: ahead is up, to the left is left.
            let dir = vec2(-rel.sin(), -rel.cos());
            let half = rect.size() * 0.5;
            let k = (half.x / dir.x.abs().max(1e-4)).min(half.y / dir.y.abs().max(1e-4));
            let center = rect.center() + dir * k;
            let (rx, ry) = if dir.x.abs() * half.y >= dir.y.abs() * half.x {
                (rect.width() * 0.28, rect.height() * 0.33)
            } else {
                (rect.width() * 0.16, rect.height() * 0.4)
            };
            let core = Color::from_rgba_unmultiplied(255, 40, 50, (205. * strength) as u8);
            let mut mesh = egui::Mesh::default();
            // Two rings approximate the measured falloff (still strong halfway out).
            let rings = [(0., core), (0.55, core.gamma_multiply(0.7)), (1., Color::TRANSPARENT)];
            let n = 48;
            for (r, c) in rings {
                for i in 0..n {
                    let a = std::f32::consts::TAU * i as f32 / n as f32;
                    mesh.colored_vertex(center + vec2(a.cos() * rx * r, a.sin() * ry * r), c);
                }
            }
            for ring in 0..2u32 {
                for i in 0..n {
                    let (a, b) = (ring * n + i, ring * n + (i + 1) % n);
                    mesh.add_triangle(a, b, a + n);
                    mesh.add_triangle(b, b + n, a + n);
                }
            }
            paint.add(mesh);
        }
    }
}
