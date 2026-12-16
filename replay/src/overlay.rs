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

    /// Name tags as CS2 draws them for spectators: weapon icon, name, health and a small
    /// arrow above the head, constant size at any distance, visible through walls.
    pub(super) fn tags(&self, ui: &egui::Ui, rect: Rect, vp: Mat4, poses: &[Option<Pose>]) {
        let s = rect.height() / 900.;
        let paint = ui.painter_at(rect);
        let first = self.free.is_none().then_some(self.player);
        for (i, p) in poses.iter().enumerate() {
            let Some(p) = p.filter(|p| p.hp > 0) else { continue };
            if Some(i) == first {
                continue;
            }
            let Some(tip) = project(vp, rect, p.eyes() + Vec3::Z * 11.) else { continue };
            if !rect.expand(40.).contains(tip) {
                continue;
            }
            let (name, health) = if p.ct {
                (Color::from_rgb(140, 196, 240), Color::from_rgb(160, 205, 245))
            } else {
                (Color::from_rgb(234, 150, 62), Color::from_rgb(236, 190, 92))
            };
            let arrow = tip - vec2(0., 6. * s);
            paint.add(egui::Shape::convex_polygon(
                vec![arrow + vec2(-3.5 * s, -4.5 * s), arrow + vec2(3.5 * s, -4.5 * s), arrow],
                name,
                Stroke::new(1_f32, Color::from_black_alpha(120)),
            ));
            let text = |at: Pos2, s2: String, size: f32, color: Color| {
                paint.text(at + vec2(1., 1.), Align2::CENTER_BOTTOM, &s2, hud::font(size), Color::from_black_alpha(170));
                paint.text(at, Align2::CENTER_BOTTOM, s2, hud::font(size), color);
            };
            text(arrow - vec2(0., 5.5 * s), format!("{} %", p.hp), 10. * s, health);
            let mut label = self.d.tracks[i].name.clone();
            if label.chars().count() > 22 {
                label = label.chars().take(20).collect::<String>() + "...";
            }
            text(arrow - vec2(0., 16. * s), label, 11. * s, name);
            let item = &self.d.items[p.item as usize];
            hud::paint_icon(ui, hud::item_icon(item), arrow - vec2(0., 29. * s), Align2::CENTER_BOTTOM, 9. * s, Color::WHITE);
        }
    }
}
