// Prints network field paths of demo classes: fields <demo> <class substring> [field substring]...
use awpy::Parser;
fn walk(s: &awpy::Serializer, prefix: &str, pats: &[String], depth: usize) {
    for f in &s.fields {
        let node = f.send_node.as_deref().filter(|n| !n.is_empty()).map(|n| format!("{n}.")).unwrap_or_default();
        let path = format!("{prefix}{node}{}", f.var_name);
        if pats.iter().all(|p| path.to_lowercase().contains(&p.to_lowercase())) {
            println!("  {path}: {}", f.var_type);
        }
        if let Some(c) = &f.field_serializer
            && depth < 4
        {
            walk(c, &format!("{path}."), pats, depth + 1);
        }
    }
}
fn main() -> anyhow::Result<()> {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let parser = Parser::from_file(std::path::Path::new(&a[0]))?;
    let schema = parser.parse_send_tables()?;
    for (name, s) in schema.iter() {
        if name.contains(a[1].as_str()) {
            println!("{name}");
            walk(s, "", &a[2..], 0);
        }
    }
    Ok(())
}
