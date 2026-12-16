//! Sparse score history for random access during playback.
use crate::demo::Demo;
use std::collections::{BTreeMap, HashMap};

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub(super) struct Score {
    pub kills: u32,
    pub assists: u32,
    pub deaths: u32,
    pub headshots: u32,
    pub damage: u32,
}

#[derive(Default)]
pub(super) struct History(HashMap<u64, BTreeMap<i32, Score>>);

impl History {
    fn change(&mut self, id: u64, tick: i32) -> &mut Score {
        self.0.entry(id).or_default().entry(tick).or_default()
    }

    pub fn new(d: &Demo) -> Self {
        let mut history = Self::default();
        let track = |id| d.tracks.iter().find(|t| t.id == id);
        // Resolve sides at the event, even when viewing the other half.
        let enemies = |attacker, victim, tick| {
            let side = |id| {
                let poses = &track(id)?.poses;
                let i = poses.partition_point(|p| p.tick <= tick);
                poses.get(i.checked_sub(1)?).map(|p| p.ct)
            };
            matches!((side(attacker), side(victim)), (Some(a), Some(v)) if a != v)
        };
        for k in &d.kills {
            history.change(k.victim, k.tick).deaths += 1;
            if enemies(k.killer, k.victim, k.tick) {
                let row = history.change(k.killer, k.tick);
                row.kills += 1;
                row.headshots += u32::from(k.head);
                if k.assister != k.killer && enemies(k.assister, k.victim, k.tick) {
                    history.change(k.assister, k.tick).assists += 1;
                }
            }
        }
        // Raw damage includes overkill. Debit every hit from the same health
        // pool, even when a teammate, fall or self-damage caused it.
        let mut remaining = HashMap::new();
        for &(tick, victim, attacker, raw, _) in &d.hurts {
            let Some(t) = track(victim) else { continue };
            let round = d.round_at(tick as f32);
            let hp = remaining.entry((round, victim)).or_insert(100u8);
            let i = t.poses.partition_point(|p| p.tick < tick);
            if let Some(p) = t.poses[..i]
                .last()
                .filter(|p| p.tick >= d.rounds[round].live)
            {
                *hp = (*hp).min(p.hp);
            }
            let amount = raw.min(*hp);
            *hp -= amount;
            if amount > 0 && enemies(attacker, victim, tick) {
                history.change(attacker, tick).damage += u32::from(amount);
            }
        }
        for rows in history.0.values_mut() {
            let mut total = Score::default();
            for row in rows.values_mut() {
                total.kills += row.kills;
                total.assists += row.assists;
                total.deaths += row.deaths;
                total.headshots += row.headshots;
                total.damage += row.damage;
                *row = total;
            }
        }
        history
    }

    pub fn at(&self, id: u64, tick: i32) -> Score {
        self.0
            .get(&id)
            .and_then(|rows| rows.range(..=tick).next_back())
            .map(|(_, row)| *row)
            .unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "Set DUST_TEST_DEMO to a local 5v5 Dust II demo"]
    fn match_score_history() -> anyhow::Result<()> {
        let path = std::env::var_os("DUST_TEST_DEMO").unwrap();
        let d = Demo::load(std::path::Path::new(&path))?;
        let history = History::new(&d);
        let mut credited = 0;
        let mut deaths = 0;
        for track in &d.tracks {
            let score = history.at(track.id, i32::MAX);
            assert!(score.headshots <= score.kills);
            credited += score.damage;
            deaths += score.deaths;
        }
        let raw: u32 = d.hurts.iter().map(|h| u32::from(h.3)).sum();
        eprintln!("{deaths} deaths, {credited} enemy health lost from {raw} raw damage");
        assert!(credited > 0 && credited <= raw);
        assert!(credited as usize <= 100 * d.rounds.len() * d.tracks.len());
        assert_eq!(
            deaths as usize,
            d.kills
                .iter()
                .filter(|k| d.tracks.iter().any(|t| t.id == k.victim))
                .count()
        );
        Ok(())
    }
}
