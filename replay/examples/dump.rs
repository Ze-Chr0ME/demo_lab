// Writes every pak01 file whose path contains all patterns into <out>/<path>.
// usage: dump <game dir> <out dir> <pattern>...
use heatel::{DirSource, Vpk};
fn main() -> anyhow::Result<()> {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let src = DirSource::new(&a[0]);
    let pak = Vpk::open(&src, "pak01_dir.vpk")?;
    let out = std::path::Path::new(&a[1]);
    for e in pak.entries() {
        let p = e.path();
        if a[2..].iter().all(|s| p.contains(s.as_str())) {
            let dst = out.join(&p);
            std::fs::create_dir_all(dst.parent().unwrap())?;
            std::fs::write(&dst, pak.read(&src, e)?)?;
        }
    }
    Ok(())
}
