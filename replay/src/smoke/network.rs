//! The projectile carries a cumulative, sparse voxel stream. Keep one copy per
//! throw. Its static collision samples can be used on seeks before the last
//! packet, but blast and shot displacement are evaluated at playback time.
use super::{Effect, IVec3, N, Vec3, index};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Serialize, Deserialize)]
pub struct Recording {
    pub effect: usize,
    pub color: [f32; 3],
    pub fade_tick: Option<i32>,
    bytes: Vec<u8>,
}

pub fn read(
    parser: &awpy::Parser,
    effects: &[Effect],
    last: i32,
) -> anyhow::Result<Vec<Recording>> {
    const CLASS: &str = "CSmokeGrenadeProjectile";
    let schema = parser.parse_send_tables()?;
    let Some(class) = schema.get(CLASS) else {
        return Ok(vec![]);
    };
    let [start, size, pos, color] = [
        "m_nSmokeEffectTickBegin",
        "m_nVoxelFrameDataSize",
        "m_vSmokeDetonationPos",
        "m_vSmokeColor",
    ]
    .map(|s| class.resolve_field_key(s));
    if start.is_none() || size.is_none() || pos.is_none() {
        return Ok(vec![]);
    }
    let keys: Vec<_> = (0..3072)
        .map(|i| class.resolve_field_key(&format!("m_VoxelFrameData.{i}")))
        .collect();
    let mut records = HashMap::new();
    parser.decode_segment_with_properties(None, last, &HashSet::from([CLASS]), None, |ctx| {
        for (id, e) in ctx
            .entities()
            .iter()
            .filter(|(_, e)| e.active && e.class_name.as_ref() == CLASS)
        {
            let n = e.get_u32(size) as usize;
            if n < 7 || n > keys.len() {
                continue;
            }
            // Server ticks have a different epoch. Use the first update's
            // demo tick and position to match a throw, including reused slots.
            let entry = records.entry((id, e.get_i64(start))).or_insert_with(|| {
                let p = Vec3::from(e.get_vector3(pos));
                let effect = effects.iter().position(|m| {
                    m.smoke
                        && m.start.abs_diff(ctx.tick()) <= 2
                        && p.distance_squared(m.pos.into()) < 4.
                })?;
                Some(Recording {
                    effect,
                    color: e.get_vector3(color),
                    fade_tick: None,
                    bytes: Vec::new(),
                })
            });
            let Some(r) = entry else { continue };
            let old = r.bytes.len();
            if n <= old {
                continue;
            }
            for &key in &keys[old..n] {
                if key.is_none_or(|k| !e.fields.contains_key(&k)) {
                    *entry = None;
                    break;
                }
                r.bytes.push(e.get_u32(key) as u8);
            }
            if let Some(r) = entry
                && r.bytes.get(old + 4) == Some(&1)
            {
                r.fade_tick.get_or_insert(ctx.tick());
            }
        }
    })?;
    let records: Vec<_> = records.into_values().flatten().collect();
    eprintln!(
        "Smoke: {} recorded voxel streams for {} throws",
        records.len(),
        effects.iter().filter(|e| e.smoke).count()
    );
    Ok(records)
}

pub(super) struct Grid {
    pub seeds: Vec<IVec3>,
    pub open: Vec<bool>,
}

// Both block and in-block indices interleave X,Y,Z bits (Morton order).
fn xyz(i: usize) -> IVec3 {
    let axis = |k: usize| (0..5).map(|b| (((i >> (3 * b + k)) & 1) << b) as i32).sum();
    IVec3::new(axis(0), axis(1), axis(2))
}

fn take<const LEN: usize>(data: &mut &[u8]) -> Option<[u8; LEN]> {
    data.split_off(..LEN)?.try_into().ok()
}

impl Recording {
    pub(super) fn grid(&self) -> Option<Grid> {
        let mut bytes = self.bytes.as_slice();
        let mut seeds = Vec::new();
        let mut open = vec![false; N];
        // Frame header: u16 sequence, u16 payload length. Reject unknown
        // layouts in their entirety so the map-derived fallback takes over.
        let mut seq = 0;
        while !bytes.is_empty() {
            let [a, b, c, d] = take(&mut bytes)?;
            if u16::from_le_bytes([a, b]) != seq {
                return None;
            }
            seq += 1;
            let mut data = bytes.split_off(..u16::from_le_bytes([c, d]) as usize)?;
            let [phase, flags] = take(&mut data)?;
            if phase > 1 || flags & !3 != 0 {
                return None;
            }
            if flags & 1 != 0 {
                let count = *data.split_off_first()?;
                for _ in 0..count {
                    let p = take::<8>(&mut data)?;
                    if p[..3].iter().any(|&v| v >= 32) {
                        return None;
                    }
                    seeds.push(IVec3::new(p[0] as i32, p[1] as i32, p[2] as i32));
                }
            }
            if flags & 2 != 0 {
                let count = u16::from_le_bytes(take(&mut data)?);
                for _ in 0..count {
                    let block = u16::from_le_bytes(take(&mut data)?) as usize;
                    if block >= 512 {
                        return None;
                    }
                    let mask = u64::from_le_bytes(take(&mut data)?);
                    for i in 0..64 {
                        open[index(xyz(block * 64 + i))] = mask & (1 << i) == 0;
                    }
                }
            }
            if data != [0] {
                return None;
            }
        }
        (!seeds.is_empty() && seeds.iter().all(|&p| open[index(p)])).then_some(Grid { seeds, open })
    }
}

impl Grid {
    pub(super) fn ranges(self) -> Vec<u8> {
        use super::{SIZE, SOURCE, STEP};
        let detour = self.detours();
        let mut range = vec![255; N];
        let mut queue = self.seeds.clone();
        for &seed in &queue {
            range[index(seed)] = 0;
        }
        let mut head = 0;
        while head < queue.len() {
            let p = queue[head];
            head += 1;
            // Blend radial growth near the canister into the recorded
            // distribution of emission sites around walls and steps.
            let d = (p - SOURCE).as_vec3() * STEP + STEP * 0.5;
            let z = (d.z - 40.).max(0.) * 1.73 + (-d.z).max(0.) * 1.45;
            let radius = d.truncate().extend(z).length();
            let nearest = self
                .seeds
                .iter()
                .map(|&s| {
                    let mut v = (s - p).as_vec3();
                    v.z *= 2.;
                    v.length_squared()
                })
                .fold(f32::INFINITY, f32::min)
                .sqrt()
                * STEP;
            let influence = ((radius - 65.) / 110.).clamp(0., 1.) * 0.55;
            // Smoke reaches cells hidden behind a corner only by flowing
            // around it (sm2 13300: the cloud stops at the building corner).
            let around = detour[index(p)] * 0.9;
            range[index(p)] =
                (radius + (nearest + 90. - radius) * influence + around).min(254.) as u8;
            for step in [IVec3::X, IVec3::Y, IVec3::Z] {
                for q in [p - step, p + step] {
                    if q.cmpge(IVec3::ZERO).all()
                        && q.cmplt(SIZE).all()
                        && self.open[index(q)]
                        && range[index(q)] == 255
                    {
                        range[index(q)] = 254;
                        queue.push(q);
                    }
                }
            }
        }
        range
    }

    /// Extra path length, in units, from the emission site nearest the
    /// canister to each open cell, compared with a straight line. Cells in
    /// direct view of that site are 0, so the open-air shape is unchanged.
    fn detours(&self) -> Vec<f32> {
        use super::{SIZE, SOURCE, STEP};
        use std::{cmp::Reverse, collections::BinaryHeap};
        let inside = |q: IVec3| q.cmpge(IVec3::ZERO).all() && q.cmplt(SIZE).all();
        let open = |q: IVec3| inside(q) && self.open[index(q)];
        let center = |p: IVec3| p.as_vec3() + 0.5;
        let Some(&origin) = self.seeds.iter().min_by_key(|&&s| (s - SOURCE).length_squared())
        else {
            return vec![0.; N];
        };
        let o = center(origin);
        let mut geo = vec![f32::INFINITY; N];
        let mut heap = BinaryHeap::new();
        for z in 0..SIZE.z {
            for y in 0..SIZE.y {
                for x in 0..SIZE.x {
                    let p = IVec3::new(x, y, z);
                    if !open(p) {
                        continue;
                    }
                    let v = center(p) - o;
                    let samples = (v.length() * 3.).ceil() as i32;
                    let seen = (1..samples).all(|i| {
                        open((o + v * (i as f32 / samples as f32)).floor().as_ivec3())
                    });
                    if seen {
                        geo[index(p)] = v.length();
                        // Non-negative floats order like their bit patterns.
                        heap.push(Reverse((v.length().to_bits(), p.x, p.y, p.z)));
                    }
                }
            }
        }
        while let Some(Reverse((bits, x, y, z))) = heap.pop() {
            let (g, p) = (f32::from_bits(bits), IVec3::new(x, y, z));
            if g > geo[index(p)] {
                continue;
            }
            for dz in -1..=1 {
                for dy in -1..=1 {
                    for dx in -1..=1 {
                        let step = IVec3::new(dx, dy, dz);
                        let q = p + step;
                        // Diagonal moves may not cut through a solid edge.
                        let clear = (1..8).all(|m| {
                            let part = IVec3::new(m & 1, m >> 1 & 1, m >> 2 & 1) * step;
                            part == step || open(p + part)
                        });
                        if step == IVec3::ZERO || !open(q) || !clear {
                            continue;
                        }
                        let next = g + step.as_vec3().length();
                        if next < geo[index(q)] {
                            geo[index(q)] = next;
                            heap.push(Reverse((next.to_bits(), q.x, q.y, q.z)));
                        }
                    }
                }
            }
        }
        (0..N)
            .map(|i| {
                let p = IVec3::new(
                    (i % SIZE.x as usize) as i32,
                    (i / SIZE.x as usize % SIZE.y as usize) as i32,
                    (i / (SIZE.x * SIZE.y) as usize) as i32,
                );
                let g = geo[i];
                if g.is_finite() {
                    (g - (center(p) - o).length()).max(0.) * STEP
                } else {
                    0.
                }
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::smoke::{SIZE, SOURCE};
    #[test]
    fn smoke_flows_around_a_corner_later_than_in_the_open() {
        // A wall in the plane x = SOURCE.x + 3, ending at y = SOURCE.y.
        let mut open = vec![true; N];
        for z in 0..SIZE.z {
            for y in 0..SOURCE.y {
                open[index(IVec3::new(SOURCE.x + 3, y, z))] = false;
            }
        }
        let grid = Grid { seeds: vec![SOURCE], open };
        let detour = grid.detours();
        // Beside the source, in plain view: no detour.
        assert_eq!(detour[index(SOURCE + IVec3::new(0, -6, 0))], 0.);
        // Behind the wall: reached only around its end.
        let hidden = detour[index(SOURCE + IVec3::new(6, -6, 0))];
        assert!(hidden > 20., "{hidden}");
        let ranges = grid.ranges();
        assert!(
            ranges[index(SOURCE + IVec3::new(6, -6, 0))]
                > ranges[index(SOURCE + IVec3::new(-6, -6, 0))] + 20
        );
    }
}
