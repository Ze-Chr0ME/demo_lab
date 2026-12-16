// Writes one pak01 file's raw bytes to stdout path given.
use heatel::{DirSource, Vpk};
fn main() -> anyhow::Result<()> {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let src = DirSource::new(&a[0]);
    let pak = Vpk::open(&src, "pak01_dir.vpk")?;
    std::fs::write(&a[2], pak.read_file(&src, &a[1])?)?;
    Ok(())
}
