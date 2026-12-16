// Dumps CS2 sound event names (and first file) matching a regex-free substring list.
use heatel::{Budget, DirSource, Resource, Vpk, sound::read_sound_events};
fn main() -> anyhow::Result<()> {
    let mut a = std::env::args().skip(1);
    let src = DirSource::new(a.next().unwrap());
    let pak = Vpk::open(&src, "pak01_dir.vpk")?;
    let pats: Vec<String> = a.map(|s| s.to_lowercase()).collect();
    for e in pak.entries().filter(|e| e.ext() == "vsndevts_c") {
        let b = pak.read(&src, e)?;
        let Ok(r) = Resource::parse(&b) else { continue };
        let Ok(evs) = read_sound_events(&r, &mut Budget::default()) else { continue };
        for ev in evs {
            let n = ev.name.to_lowercase();
            if pats.is_empty() || pats.iter().any(|p| n.contains(p)) {
                println!("{}\t{}\t{}", e.path(), ev.name, ev.files.first().map_or("", |s| s.as_str()));
            }
        }
    }
    Ok(())
}
