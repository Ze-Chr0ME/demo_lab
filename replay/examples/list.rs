// Lists pak01 entries whose path contains every argument after the game dir.
use heatel::{DirSource, Vpk};
fn main() -> anyhow::Result<()> {
    let mut a = std::env::args().skip(1);
    let src = DirSource::new(a.next().unwrap());
    let pak = Vpk::open(&src, "pak01_dir.vpk")?;
    let pats: Vec<String> = a.collect();
    for e in pak.entries() {
        let p = e.path();
        if pats.iter().all(|s| p.contains(s.as_str())) { println!("{p}") }
    }
    Ok(())
}
