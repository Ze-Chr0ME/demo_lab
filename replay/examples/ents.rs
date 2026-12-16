// Lists map-VPK entries and dumps one resource's top-level KV3 keys.
use heatel::{DirSource, Resource, Vpk};
fn main() -> anyhow::Result<()> {
    let mut a = std::env::args().skip(1);
    let src = DirSource::new(a.next().unwrap());
    let pak = Vpk::open(&src, &a.next().unwrap())?;
    match a.next() {
        None => for e in pak.entries() { println!("{}", e.path()) },
        Some(p) => {
            let b = pak.read_file(&src, &p)?;
            let r = Resource::parse(&b)?;
            println!("{:?}", r.data().unwrap()?);
        }
    }
    Ok(())
}
