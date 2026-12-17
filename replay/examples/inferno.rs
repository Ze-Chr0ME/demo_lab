// Dumps CInferno entity fields over time: `cargo run --release --example inferno <demo> [from_tick to_tick]`.
use awpy::Parser;
use std::collections::HashSet;
fn main() -> anyhow::Result<()> {
    let mut a = std::env::args().skip(1);
    let parser = Parser::from_file(a.next().unwrap().as_ref())?;
    let from: i32 = a.next().map_or(0, |s| s.parse().unwrap());
    let to: i32 = a.next().map_or(i32::MAX, |s| s.parse().unwrap());
    let classes = HashSet::from(["CInferno"]);
    parser.run_to_end_filtered(&classes, |ctx| {
        let tick = ctx.tick();
        if tick < from || tick > to {
            return;
        }
        for (_, e) in ctx.entities().iter() {
            if &*e.class_name != "CInferno" {
                continue;
            }
            let ser = ctx.serializers().get(&e.class_name).unwrap();
            let g = |n: &str| {
                e.field_value(ser.resolve_field_key(n))
                    .map(|v| format!("{v:?}"))
                    .unwrap_or_default()
            };
            let n = e.get_i64(ser.resolve_field_key("m_fireCount"));
            let fires: Vec<_> = (0..n)
                .map(|i| {
                    let p = e.get_vector3(ser.resolve_field_key(&format!("m_firePositions.{i}")));
                    let b = e.get_bool(ser.resolve_field_key(&format!("m_bFireIsBurning.{i}")));
                    format!(
                        "{:.0},{:.0},{:.0}{}",
                        p[0],
                        p[1],
                        p[2],
                        if b { "" } else { "x" }
                    )
                })
                .collect();
            println!(
                "tick {tick} ent {} act {} type {} begin {} life {} post {} n {n} {}",
                e.index,
                e.active,
                g("m_nInfernoType"),
                g("m_nFireEffectTickBegin"),
                g("m_nFireLifetime"),
                g("m_bInPostEffectTime"),
                fires.join(" ")
            );
        }
    })?;
    Ok(())
}
