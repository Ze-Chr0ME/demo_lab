// Prints a texture's size/format or the parse error.
use heatel::{DirSource, Vpk, texture::Texture};
fn main() -> anyhow::Result<()> {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let src = DirSource::new(&a[0]);
    for vpk in ["pak01_dir.vpk", "maps/de_dust2.vpk"] {
        let Ok(pak) = Vpk::open(&src, vpk) else { continue };
        if let Ok(b) = pak.read_file(&src, &a[1]) {
            println!("{vpk}: {} bytes", b.len());
            match Texture::parse(&b) { Ok(t) => println!("{}x{} {:?} mips {}", t.width(), t.height(), t.format(), t.mips().len()), Err(e) => println!("err {e}") }
            if let Ok(r) = heatel::Resource::parse(&b) { if let Some(d) = r.block(b"DATA") { println!("DATA head {:?}", &d[..d.len().min(40)]); } }
        }
    }
    Ok(())
}
