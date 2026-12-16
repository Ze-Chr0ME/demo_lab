use heatel::{DirSource,Vpk,Resource,Model,kv3::Value};
fn brief(v:&Value)->String {if let Some(a)=v.as_array(){format!("{} {:?}",a.len(),a.first().map(|x|brief(x).chars().take(350).collect::<String>()))}else if let Some(b)=v.as_blob(){format!("blob {}",b.len())}else if let Some(o)=v.as_object(){format!("object {:?}",o.iter().map(|(k,_)|k).collect::<Vec<_>>())}else{format!("{v:?}")}}
fn main()->anyhow::Result<()>{
let src=DirSource::new(std::env::args().nth(1).unwrap());let pak=Vpk::open(&src,"pak01_dir.vpk")?;
for name in std::env::args().skip(2){
if name=="list"{for e in pak.entries().filter(|e|e.ext().starts_with("vnm")||e.ext()=="vmdl_c"){println!("{}",e.path())} continue}
let mut args=name.split(':');let path=args.next().unwrap();let b=pak.read_file(&src,path)?;let r=Resource::parse(&b)?;
println!("{path} {:?}",r.blocks().iter().map(|b|std::str::from_utf8(&b.kind).unwrap()).collect::<Vec<_>>());
let data=r.data().unwrap()?;let mut v=&data;let mut mode="";
for key in args{ if key.starts_with('!'){mode=key;break} v=if let Ok(i)=key.parse::<usize>(){&v.as_array().unwrap()[i]}else{v.get(key).unwrap()};}
if mode=="!model"{let m=Model::read(&r)?;println!("bones {} {:?}",m.bones.len(),m.bones.iter().map(|b|&b.name).collect::<Vec<_>>());for mesh in &m.meshes{println!("mesh {} {:?}",mesh.name,mesh.vertices.iter().map(|v|(v.positions.len(),v.uvs.len(),v.skin.is_some())).collect::<Vec<_>>());for p in &mesh.primitives{println!("{} {} {}",p.vertices,p.indices.len(),p.material)}}}
else if mode=="!dump"{println!("{v:?}")}
else if mode=="!list"{for(i,a)in v.as_array().unwrap().iter().enumerate(){println!("{i} {a:?}")}}
else if let Some(o)=v.as_object(){for(k,a)in o.iter(){println!("{k} {}",brief(a));}}else{println!("{}",brief(v))}
}Ok(())}