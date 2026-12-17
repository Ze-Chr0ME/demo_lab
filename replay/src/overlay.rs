//! CS2 spectator overlays drawn over the 3D view: player tags (weapon icon, name,
//! health, arrow) above every living player, and grenade trajectory trails.
//! Sizes are measured on CS2 reference frames at 1600x900 and scale with the view height.
use super::{Viewer, hud};
use crate::demo::{Demo, Pose};
use eframe::egui::{self, Align2, Color32 as Color, Pos2, Rect, Stroke, pos2, vec2};
use glam::{Mat4, Vec3, Vec4Swizzles};
use std::collections::HashMap;

/// Each trail point stays this long, fading out (alpha and width) over the last TRAIL_FADE
/// seconds. sm4 (static camera) shows the smoke thrown at 13043 whole at 13280, its oldest
/// part faint at 13320, only the part after the bounce (~13100) at 13360, the last few
/// samples (~13165) at 13400 and nothing at 13440.
pub const TRAIL_SECONDS: f32 = 4.3;
const TRAIL_FADE: f32 = 0.6;

/// A line `color` along its middle fading linearly to nothing `half` px either side, as one
/// mesh (no stacked strokes at the joins; miters capped at twice the width).
fn soft_line(points: &[Pos2], half: f32, color: Color) -> egui::Mesh {
    let mut mesh = egui::Mesh::default();
    let n = points.len();
    let dir = |i: usize| (points[(i + 1).min(n - 1)] - points[i.saturating_sub(1)]).normalized();
    for i in 0..n {
        let d = dir(i);
        // Widen the joins by the half-angle (the miter), up to twice.
        let cos = if i == 0 || i == n - 1 { 1. } else { d.dot((points[i] - points[i - 1]).normalized()).max(0.5) };
        let side = d.rot90() * (half / cos);
        mesh.colored_vertex(points[i] + side, Color::TRANSPARENT);
        mesh.colored_vertex(points[i], color);
        mesh.colored_vertex(points[i] - side, Color::TRANSPARENT);
    }
    for i in 0..n as u32 - 1 {
        let (a, b) = (3 * i, 3 * i + 3);
        mesh.add_triangle(a, a + 1, b);
        mesh.add_triangle(a + 1, b + 1, b);
        mesh.add_triangle(a + 1, a + 2, b + 1);
        mesh.add_triangle(a + 2, b + 2, b + 1);
    }
    mesh
}

/// Chaikin corner cutting, keeping the ends, over points at least `spacing` px apart: CS2
/// rounds a bounce into a U where the raw samples meet in a V with a pointed tip (sm4 13240),
/// and a grenade settling would otherwise fold the line into spikes.
fn round_corners(points: &[Pos2], spacing: f32) -> Vec<Pos2> {
    let mut out: Vec<Pos2> = Vec::with_capacity(points.len());
    for (i, &p) in points.iter().enumerate() {
        if i + 1 == points.len() {
            if out.len() > 1 && out.last().is_some_and(|l| l.distance(p) < spacing) {
                out.pop();
            }
            out.push(p);
        } else if out.last().is_none_or(|l| l.distance(p) >= spacing) {
            out.push(p);
        }
    }
    for _ in 0..3 {
        if out.len() < 3 {
            break;
        }
        let mut next = Vec::with_capacity(2 * out.len());
        next.push(out[0]);
        for w in out.windows(2) {
            next.push(w[0].lerp(w[1], 0.25));
            next.push(w[0].lerp(w[1], 0.75));
        }
        next.push(out[out.len() - 1]);
        out = next;
    }
    out
}

/// CS2 starts a trail this long after the grenade leaves the hand (he_molly 2196: the HE
/// thrown at 2087 is drawn from 2093 on; sm4: no rise from the hand at 13043-13047).
const TRAIL_SKIP: f32 = 0.09;

/// Side of the thrower of each flight (the player nearest to its first sample) and the
/// flight's first tick.
pub fn trail_sides(d: &Demo) -> HashMap<i32, (bool, i32)> {
    let mut sides = HashMap::new();
    for &(tick, pos, _, id) in &d.flights {
        sides.entry(id).or_insert_with(|| {
            let ct = d
                .tracks
                .iter()
                .filter_map(|t| t.at(tick as f32).filter(|p| p.hp > 0))
                .min_by(|a, b| a.eyes().distance_squared(pos.into()).total_cmp(&b.eyes().distance_squared(pos.into())))
                .is_some_and(|p| p.ct);
            (ct, tick)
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
        let skip = TRAIL_SKIP * self.d.hz;
        for &(tick, pos, _, id) in &f[lo..hi] {
            if self.trail_sides.get(&id).is_none_or(|&(_, start)| (tick - start) as f32 >= skip) {
                lines.entry(id).or_default().push((tick, pos.into()));
            }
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
            let ct = self.trail_sides.get(&id).is_none_or(|s| s.0);
            // CS2 (1600x900): a ~5 px core, light blue for CT (he_molly 2196: 165, 198, 244)
            // and yellow for T (sm4 13240: 255, 250, 125), in an additive halo that adds
            // about +45 blue 3 px out, +26 at 7 px and +9 at 11 px over a dark wall: linear
            // from the center to 0 at 15 px (the T halo adds under +15 over the smoke).
            let (core, halo) = if ct {
                (Color::from_rgb(165, 200, 245), [35., 52., 71.])
            } else {
                (Color::from_rgb(255, 250, 125), [25., 22., 6.])
            };
            // Runs of on-screen points with the same fade step share one polyline.
            let steps = 6.;
            let mut run: Vec<Pos2> = Vec::new();
            let mut level = -1.;
            let flush = |run: &mut Vec<Pos2>, k: f32| {
                if run.len() > 1 && k > 0. {
                    let [r, g, b] = halo.map(|c| (c * k) as u8);
                    let line = round_corners(run, 4. * s);
                    paint.add(soft_line(&line, 15. * s * k, Color::from_rgba_premultiplied(r, g, b, 0)));
                    paint.add(egui::Shape::line(line, Stroke::new(5. * s * k.sqrt(), core.gamma_multiply(k))));
                }
            };
            for (tick, p) in points {
                let age = (self.t - tick as f32) / self.d.hz;
                let k = (((TRAIL_SECONDS - age) / TRAIL_FADE).clamp(0., 1.) * steps).ceil() / steps;
                match project(vp, rect, p) {
                    Some(q) => {
                        if k != level {
                            if let Some(&last) = run.last() {
                                flush(&mut run, level);
                                run.clear();
                                run.push(last);
                            }
                            level = k;
                        }
                        // Sub-pixel steps (a grenade at rest) would stack the additive halo.
                        if run.last().is_none_or(|l| l.distance(q) >= 1.5 * s) {
                            run.push(q);
                        }
                    }
                    None => {
                        flush(&mut run, level);
                        run.clear();
                    }
                }
            }
            flush(&mut run, level);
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
            // Measured from the victim's pawn, not the death cam behind it: a fatal hit from the
            // side glows mid-edge (area5/death 13690), clear of the radar.
            let from = self.d.tracks[self.player].at(h.0 as f32 - 1.).map_or(view.pos(), |v| v.pos());
            let age = (self.t - h.0 as f32) / hz;
            let strength = (1. - age / 0.4).clamp(0., 1.).powf(1.5) * (h.3 as f32 / 25.).clamp(0.5, 1.);
            let to = attacker.pos() - from;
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
