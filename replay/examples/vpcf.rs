// Dumps particle systems (and their children, recursively) as indented text.
// usage: vpcf <game dir> <particles/....vpcf> ...
use heatel::{DirSource, Resource, Vpk, kv3::Value};
fn dump(v: &Value, depth: usize, out: &mut String) {
    let pad = "  ".repeat(depth);
    if let Some(o) = v.as_object() {
        for (k, x) in o.iter() {
            if x.as_object().is_some() || x.as_array().is_some_and(|a| a.iter().any(|e| e.as_object().is_some())) {
                out.push_str(&format!("{pad}{k}:\n"));
                dump(x, depth + 1, out);
            } else {
                out.push_str(&format!("{pad}{k} = {}\n", short(x)));
            }
        }
    } else if let Some(a) = v.as_array() {
        for (i, x) in a.iter().enumerate() {
            out.push_str(&format!("{pad}[{i}]\n"));
            dump(x, depth + 1, out);
        }
    } else {
        out.push_str(&format!("{pad}{}\n", short(v)));
    }
}
fn short(v: &Value) -> String {
    let s = if let Some(a) = v.as_array() {
        format!("[{}]", a.iter().map(short).collect::<Vec<_>>().join(", "))
    } else if let Some(s) = v.as_str() { s.to_string() } else { format!("{v:?}") };
    s.replace("Float(", "").replace("Int(", "").replace("Bool(", "").replace(')', "").chars().take(400).collect()
}
fn main() -> anyhow::Result<()> {
    let mut a = std::env::args().skip(1);
    let src = DirSource::new(a.next().unwrap());
    let pak = Vpk::open(&src, "pak01_dir.vpk")?;
    let mut todo: Vec<String> = a.collect();
    let mut seen = std::collections::HashSet::new();
    while let Some(name) = todo.pop() {
        if !seen.insert(name.clone()) { continue }
        let Ok(b) = pak.read_file(&src, &format!("{name}_c")) else { println!("### {name}: missing"); continue };
        let r = Resource::parse(&b)?;
        let data = r.data().unwrap()?;
        let mut out = String::new();
        dump(&data, 0, &mut out);
        println!("### {name}\n{out}");
        if let Some(c) = data.get("m_Children").and_then(|c| c.as_array()) {
            for c in c.iter().rev() {
                if let Some(p) = c.get("m_ChildRef").and_then(Value::as_str) { todo.push(p.to_string()) }
            }
        }
    }
    Ok(())
}
