//! Player and equipment assets are read directly from the installed game.
//! Animation skeletons and model skeletons use different orders and helper bones.
use anyhow::{Context,Result,ensure};
use crate::{anim::{Clip,Rig,Locomotion,string,strings},demo::{Demo,Pose},world::{Archive,array,surface}};
use glam::{Mat4,Quat,Vec2,Vec3};
use heatel::{Model,Resource};
use std::collections::HashMap;

#[repr(C)]
#[derive(Clone,Copy,bytemuck::Pod,bytemuck::Zeroable)]
pub struct SkinVertex{
    pos:[f32;3],uv:[f32;2],normal:[f32;3],layer:f32,joints:[u16;4],weights:[u8;4],
}
#[derive(Default)]
pub struct Buffers{pub vertices:Vec<SkinVertex>,pub indices:Vec<u32>}
struct Binding{
    inverse:Mat4, parent:Option<usize>, track:Option<usize>,
}
struct Mesh {first:i32,count:i32,bones:Vec<Binding>}
pub struct Draw {
    pub first:i32,pub count:i32,pub matrices:Vec<[f32;16]>,pub view:bool,
    /// Spectator X-ray glow color (living players other than the first-person POV).
    pub glow:Option<[f32;3]>,
    center: Vec3,
    radius: f32,
}
impl Draw {
    pub fn sphere(&self) -> (Vec3, f32) {
        (self.center, self.radius)
    }
    pub fn visible(&self, planes: &[glam::Vec4; 6]) -> bool {
        planes.iter().all(|plane| plane.dot(self.center.extend(1.)) >= -self.radius)
    }
}

fn source([y,z,x]:[f32;3])->Vec3{Vec3::new(x,y,z)}
impl Buffers{
    fn append(&mut self,a:&Archive,model:&Model,rig:Option<&Rig>,textures:&mut Vec<String>,include:impl Fn(&str)->bool)->Result<Mesh>{
        let mut bind:Vec<Mat4>=Vec::new();
        // heatel exposes glTF positions in metres and converts only the root joint.
        let undo=Mat4::from_quat(Quat::from_xyzw(0.5,0.5,0.5,0.5));
        let bones=model.bones.iter().map(|b|{
            let local=Mat4::from_scale_rotation_translation(Vec3::splat(b.scale),Quat::from_array(b.rotation),Vec3::from(b.translation)/0.0254);
            let world=b.parent.map_or(undo,|i|bind[i])*local;
            bind.push(world);
            Binding{inverse:world.inverse(),parent:b.parent,track:rig.and_then(|r|r.find(&b.name))}
        }).collect::<Vec<_>>();
        ensure!(bones.len()<=128,"Model exceeds bone palette");
        let first=self.indices.len() as i32;
        for mesh in &model.meshes {
            if !include(&mesh.name){continue}
            for p in &mesh.primitives{
                if p.material.contains("sticker_gaps"){continue}
                let Some(mat)=surface(a,&p.material,textures,false)? else {continue};
                let vb=&mesh.vertices[p.vertices];
                let Some(uv)=vb.uvs.first() else{continue};
                let mut ids=vec![u32::MAX;vb.positions.len()];
                for &idx in &p.indices{
                    let i=idx as usize;
                    if ids[i]==u32::MAX{
                        ids[i]=self.vertices.len() as u32;
                        let (joints,weights)=vb.skin.as_ref().map_or(([0;4],[255,0,0,0]),|s|(s.joints[i],s.weights[i].map(|w|(w*255.).round() as u8)));
                        ensure!(joints.iter().all(|&j|(j as usize)<bones.len().max(1)),"Invalid joint index");
                        self.vertices.push(SkinVertex{pos:(source(vb.positions[i])/0.0254).into(),uv:uv[i],normal:vb.normals.as_ref().map_or(Vec3::Z,|n|source(n[i])).into(),layer:mat.layer,joints,weights});
                    }
                    self.indices.push(ids[i]);
                }
            }
        }
        let count=self.indices.len() as i32-first;
        ensure!(count>0,"No drawable model surfaces");
        Ok(Mesh{first,count,bones})
    }
}
impl Mesh{
    fn draw(&self,base:Mat4,pose:&[Mat4],view:bool)->Draw{
        // A helper with no animation channel keeps its local bind transform, so
        // its skinning matrix is exactly the parent's skinning matrix.
        let mut matrices=Vec::with_capacity(self.bones.len().max(1));
        for b in &self.bones{
            let transform=if let Some(&m)=b.track.and_then(|j|pose.get(j)){
                (base*m*b.inverse).to_cols_array()
            }else if let Some(parent)=b.parent{matrices[parent]}else{base.to_cols_array()};
            matrices.push(transform);
        }
        if matrices.is_empty(){matrices.push(base.to_cols_array())}
        // Animated bodies can fall a full body length away from the root.
        let radius = if self.bones.len() > 48 { 128. } else { 72. };
        Draw{first:self.first,count:self.count,matrices,view,glow:None,center:base.w_axis.truncate(),radius}
    }
}
/// `hands`: the agent's default first-person gloves and sleeves. `sleeves` alone, worn with
/// equipped econ gloves, whose viewmodel mesh brings its own forearms (CS2 draws both).
struct Agent{body:Mesh,hands:Mesh,sleeves:Option<Mesh>}
struct SoundMarker {
    seconds: f32,
    event: String,
    local: bool,
}
struct Action {main:Clip,secondary:Option<(Rig,Clip)>,sounds:Vec<SoundMarker>}
impl Action{
    fn load(a:&Archive,path:&str,rig:&Rig)->Result<Self>{
        let v=a.kv(path)?;
        let main=Clip::parse(&v,rig.names.len())?;
        let mut secondary=None;
        for sub in array(&v,"m_secondaryAnimations"){
            let name=string(sub,"m_skeleton")?;
            if !name.contains("/weapons/"){continue}
            let skeleton=Rig::load(a,name)?;
            let clip=Clip::parse(sub,skeleton.names.len())?;
            secondary=Some((skeleton,clip));
            break
        }
        let sounds = array(&v,"m_events").iter().filter_map(|e| {
            if string(e, "_class").ok()? != "CNmSoundEvent" { return None }
            let phase = crate::anim::number(e.get("m_flStartTime")?, "m_flValue").ok()?;
            Some(SoundMarker {
                seconds: phase.clamp(0., 1.) * main.duration,
                event: string(e, "m_name").ok()?.to_owned(),
                local: string(e, "m_relevance").ok() == Some("ClientOnly"),
            })
        }).collect();
        Ok(Self{main,secondary,sounds})
    }
    fn active(&self,age:f32)->Option<(&Self,f32)>{
        (age>=0. && age<self.main.duration).then(|| (self,age/self.main.duration))
    }
}
#[derive(Default)]
/// Knives: `swing` is the second light attack (light_miss2), which CS2 alternates with
/// `shoot`, and `stab` the heavy attack (right click, heavy_miss1).
struct Actions {idle:Option<Action>,draw:Option<Action>,reload:Option<Action>,shoot:Option<Action>,swing:Option<Action>,stab:Option<Action>}
/// The last attack: seconds since, and which (light, second light or heavy knife attack).
#[derive(Clone,Copy)]
enum Attack{Shot(f32),Swing(f32),Stab(f32)}
impl Actions{
    fn load(a:&Archive,path:&str,rig:&Rig)->Result<Self>{
        let v=a.kv(path)?;
        let slots=strings(&v,"m_resources");
        let lookup=|prefixes:&[&str]|{
            let name=prefixes.iter().find_map(|prefix|slots.iter().find(|s|s.rsplit('/').next().is_some_and(|s|s.starts_with(prefix)&&s.ends_with(".vnmclip"))));
            name.and_then(|s|Action::load(a,s,rig).map_err(|e|eprintln!("Skipping {s}: {e:#}")).ok())
        };
        Ok(Self{idle:lookup(&["idle_","idle1_"]),draw:lookup(&["draw_"]),reload:lookup(&["reload_"]),shoot:lookup(&["shoot1_","shoot_right1_","shoot_","light_miss1_","throw_overhand_"]),swing:lookup(&["light_miss2_"]),stab:lookup(&["heavy_miss1_"])})
    }
    fn current(&self,p:Pose,t:f32,hz:f32,attack:Attack)->Option<(&Action,f32)>{
        let (clip,age)=match attack{Attack::Shot(a)=>(None,a),Attack::Swing(a)=>(self.swing.as_ref(),a),Attack::Stab(a)=>(self.stab.as_ref(),a)};
        self.reload.as_ref().and_then(|v|if p.reload_since>=0{v.active((t-p.reload_since as f32)/hz)}else{None})
        .or_else(||clip.or(self.shoot.as_ref())?.active(age))
        .or_else(||self.draw.as_ref()?.active((t-p.equipped_since as f32)/hz))
        .or_else(||self.idle.as_ref().map(|a|(a,(t/hz/a.main.duration.max(0.001)).fract())))
    }
}
struct Item{mesh:Mesh,kind:usize,view:Actions,world:Actions}
struct Skeleton {rig:Rig,slot:usize}
impl Skeleton{
    fn load(a:&Archive,name:&str)->Result<Self>{
        let rig=Rig::load(a,&format!("animation/skeletons/characters/{name}.vnmskel"))?;
        let slot=rig.find("wpn").context("Missing equipment attachment")?;
        Ok(Self{rig,slot})
    }
}
pub struct Assets {pub buffers:Buffers,pub library:Library}
pub struct Library {
    world:Skeleton,view:Skeleton,agents:[Agent;2],custom:HashMap<u16,std::sync::Arc<Agent>>,gloves:HashMap<u16,Mesh>,movement:Vec<Locomotion>,items:HashMap<String,Item>,
    /// CS2's shared world-model death clips; bodies hold their settled pose until round end.
    /// Each with the model-space yaw (radians) its head ends up at, the way the body falls,
    /// and the phase at which it settles on the floor.
    deaths:Vec<(Clip,f32,f32)>,
}

fn variant(key:&str)->&str{
    match key{
        "m4a1_silencer"=>"m4a1s","glock18"=>"glock","usp_silencer"=>"usp","galilar"=>"galil","fiveseven"=>"five_seven",
        "hegrenade"=>"he","smokegrenade"=>"smoke","flashbang"=>"flash","elite"=>"elites",
        s=>s.strip_prefix("knife_").unwrap_or(s)
    }
}
fn key(name:&str,ct:bool)->&str{
    match name{
        "m4a1"=>"m4a4","glock"=>"glock18","incgrenade"=>"incendiary","knife_t"=>"knife_default_t",
        "knife"|"knife_ghost"=>if ct{"knife_default_ct"}else{"knife_default_t"},
        "bayonet"=>"knife_bayonet","knife_m9_bayonet"=>"knife_m9",
        "knife_survival_bowie"=>"knife_bowie","knife_gypsy_jackknife"=>"knife_navaja",
        "knife_widowmaker"=>"knife_talon",
        s=>s,
    }
}
fn item_graph(group:&str,kind:&str,id:&str)->String{
    let suffix=match (group,id){
        (_,"c4")=>String::new(),
        ("viewmodel","elite")=>"_gun_elites".into(),
        ("viewmodel","knife_butterfly"|"knife_karambit"|"knife_talon")=>format!("_{id}"),
        (_,"knife_navaja")=>"_knife.vnmgraph+navajo".into(),
        ("viewmodel","revolver")|(_,"cz75a")=>format!("_gun_{}",id.trim_end_matches('a')),
        _=>format!("_{kind}.vnmgraph+{}",variant(id))
    };
    format!("animation/graphs/{group}/{group}{suffix}.vnmgraph")
}
// Valve splits the item catalog across multiple "items" sections. Read only
// top-level item IDs with a model_player field pointing at an installed agent.
fn agent_paths(catalog: &str) -> HashMap<u16, &str> {
    model_paths(catalog, |path| path.starts_with("agents/models/tm_") || path.starts_with("agents/models/ctm_"))
}
/// Glove item definitions (econ "hands" items) to their arm models.
fn glove_paths(catalog: &str) -> HashMap<u16, &str> {
    model_paths(catalog, |path| path.starts_with("agents/models/shared/arms/glove_"))
}
fn model_paths(catalog: &str, accept: impl Fn(&str) -> bool) -> HashMap<u16, &str> {
    let mut paths = HashMap::new();
    let mut id = None;
    for line in catalog.lines() {
        let mut tokens = line.split('"').skip(1).step_by(2);
        let Some(key) = tokens.next() else { continue };
        match tokens.next() {
            None => id = key.parse::<u16>().ok(),
            Some(path) if key == "model_player" && accept(path) => {
                if let Some(def) = id.take() { paths.insert(def, path); }
            }
            _ => {}
        }
    }
    paths
}

// Some agents have an extra scalar TEXCOORD (DXGI R32_FLOAT). heatel 0.2
// rejects it even though we only need UV0. Treat that unused 4-byte lane as
// RGBA8 extra data in the in-memory KV3 v5 CTRL. Vertex data stays untouched.
fn agent_model(mut bytes: Vec<u8>) -> Result<Model> {
    let resource = Resource::parse(&bytes)?;
    match Model::read(&resource) {
        Ok(model) => return Ok(model),
        Err(e) if e.to_string().contains("TEXCOORD format 41") => {}
        Err(e) => return Err(e.into()),
    }
    let index = resource.blocks().iter().position(|b| b.kind == *b"CTRL").context("Missing CTRL")?;
    let ctrl = resource.bytes(&resource.blocks()[index]);
    let read = |b: &[u8], i: usize| u32::from_le_bytes(b[i..i+4].try_into().unwrap()) as usize;
    let n = |i| read(ctrl,i);
    ensure!(ctrl.len() >= 120 && &ctrl[..4] == b"\x053VK" && n(20)==1 && n(56)==0
        && n(72)<1<<20 && n(80)<1<<20 && 120+n(76)+n(84)==ctrl.len(), "Unknown agent CTRL layout");
    let start = 120+n(76);
    let strings = lz4_flex::block::decompress(&ctrl[120..start],n(72))?;
    let key = |name:&[u8]| strings.split(|&b| b==0).position(|s| s==name).context("Missing layout field");
    let (format,offset) = (key(b"m_Format")?,key(b"m_nOffset")?);
    let mut values = lz4_flex::block::decompress(&ctrl[start..],n(80))?;
    let lane = (n(108)*4+n(88).next_multiple_of(2)+n(92)*2).next_multiple_of(4);
    let ints = values.get_mut(lane..lane+n(96)*4).context("Missing CTRL integer lane")?;
    for i in (0..ints.len().saturating_sub(11)).step_by(4) {
        if read(ints,i)==format && read(ints,i+4)==41 && read(ints,i+8)==offset {
            ints[i+4]=28;
        }
    }
    let packed = lz4_flex::block::compress(&values);
    let mut patched = ctrl[..start].to_vec();
    let put = |b:&mut [u8],i:usize,x:usize| b[i..i+4].copy_from_slice(&(x as u32).to_le_bytes());
    put(&mut patched,52,n(76)+packed.len());
    put(&mut patched,84,packed.len());
    patched.extend(packed);
    let at = 8+read(&bytes,8)+12*index+4;
    let size = bytes.len();
    put(&mut bytes,at,size-at);
    put(&mut bytes,at+4,patched.len());
    put(&mut bytes,0,size+patched.len());
    bytes.extend(patched);
    Ok(Model::read(&Resource::parse(&bytes)?)?)
}

impl Assets{
    pub fn load(a:&Archive,textures:&mut Vec<String>)->Result<Self>{
        let world=Skeleton::load(a,"worldmodel")?;
        let view=Skeleton::load(a,"viewmodel")?;
        let movement=["rifle","pistol","knife"].iter().map(|v|Locomotion::load(a,v,world.rig.names.len()).with_context(||format!("Reading {v} movement graph"))).collect::<Result<Vec<_>>>()?;
        let mut buffers=Buffers::default();
        let mut agent=|path:&str|->Result<_>{
            let model=agent_model(a.read(path)?)?;
            let body=buffers.append(a,&model,Some(&world.rig),textures,|s|s.starts_with("thirdperson_"))?;
            let hands=buffers.append(a,&model,Some(&view.rig),textures,|s|s.starts_with("firstperson_"))?;
            let sleeves=buffers.append(a,&model,Some(&view.rig),textures,|s|s=="firstperson_sleeves").ok();
            Ok(Agent{body,hands,sleeves})
        };
        let agents=[agent("agents/models/tm_phoenix/tm_phoenix.vmdl")?,
                    agent("agents/models/ctm_sas/ctm_sas.vmdl")?];
        // The GL map and its immutable buffers are shared across demo opens.
        let mut custom = HashMap::new();
        let mut gloves = HashMap::new();
        if let Ok(bytes) = a.pak.read_file(&a.src,"scripts/items/items_game.txt") {
            let catalog = String::from_utf8_lossy(&bytes);
            let mut unique = HashMap::new();
            for (id,path) in agent_paths(&catalog) {
                if matches!(id,5036|5037) { continue }
                if let Some(mesh) = unique.get(path) {
                    custom.insert(id,std::sync::Arc::clone(mesh));
                    continue;
                }
                match agent(path) {
                    Ok(mesh) => {
                        let mesh = std::sync::Arc::new(mesh);
                        unique.insert(path,mesh.clone());
                        custom.insert(id,mesh);
                    }
                    Err(e) => eprintln!("Agent {id} ({path}) unavailable: {e}"),
                }
            }
            // Equipped gloves replace the agent's default first-person gloves. The default
            // T and CT gloves (5028, 5029) keep each agent's own.
            for (id,path) in glove_paths(&catalog) {
                if matches!(id,5028|5029) { continue }
                let mut load=||->Result<Mesh>{
                    let model=agent_model(a.read(path)?)?;
                    buffers.append(a,&model,Some(&view.rig),textures,|s|s=="viewmodel")
                };
                match load() {
                    Ok(mesh) => {gloves.insert(id,mesh);}
                    Err(e) => eprintln!("Gloves {id} ({path}) unavailable: {e}"),
                }
            }
        }
        eprintln!("Loaded {} custom agents, {} gloves",custom.len(),gloves.len());
        let main=a.kv("animation/graphs/worldmodel/worldmodel.vnmgraph")?;
        let base=strings(&main,"m_resources");
        let mut items=HashMap::new();
        for entry in a.pak.entries().filter(|e|e.ext()=="vmdl_c"){
            let path=entry.path();
            let Some(rest)=path.strip_prefix("weapons/models/") else{continue};
            let Some((folder,file))=rest.rsplit_once('/') else{continue};
            let id=folder.rsplit('/').next().unwrap();
            if !file.starts_with("weapon_") || (!file.ends_with(&format!("_{id}.vmdl_c")) && file!="weapon_incendiarygrenade.vmdl_c"){continue}
            let group=match folder{
                s if s.starts_with("knife/knife_")=>"knife",
                s if s.starts_with("grenade/")=>"grenade",
                s if !s.contains('/') && id!="healthshot"=>"gun",
                _=>continue,
            };
            let kind=if group!="gun" || id=="c4"{2}else if file.contains("_pist_")||id=="taser"{1}else{0};
            let mut load=||->Result<Item>{
                let first=Actions::load(a,&item_graph("viewmodel",group,id),&view.rig)?;
                let mut third=if id=="c4"{Actions::default()}else{Actions::load(a,&item_graph("worldmodel",group,id),&world.rig).unwrap_or_default()};
                let idle=match id{"ak47"=>"ak","hkp2000"=>"hkp","galilar"|"fiveseven"|"elite"|"cz75a"=>id,_ if group=="grenade" && id!="molotov"=>"grenade",_=>variant(id)};
                let suffix=format!("/idle_{idle}.vnmclip");
                if let Some(s)=base.iter().find(|s|s.ends_with(&suffix)){
                    third.idle=Some(Action::load(a,s,&world.rig)?);
                }
                // Gun subgraphs provide the draw and reload actions. The shared
                // graph supplies shooting, with a matching full upper-body pose.
                if group == "gun" && id != "c4" {
                    let shot = match id { "elite" => "right1_elite", "cz75a" => "cz75", _ => idle };
                    let suffix = format!("/shoot_{shot}.vnmclip");
                    if let Some(s) = base.iter().find(|s| s.ends_with(&suffix))
                        && let Ok(action) = Action::load(a, &format!("{s}+non_additive.vnmclip"), &world.rig)
                    {
                        third.shoot = Some(action);
                    }
                }
                let secondary=first.idle.as_ref().and_then(|a|a.secondary.as_ref()).map(|(r,_)|r);
                let b=a.pak.read(&a.src,entry)?;
                let model=Model::read(&Resource::parse(&b)?)?;
                let hd=model.meshes.iter().any(|m|m.name=="body_hd");
                let mesh=buffers.append(a,&model,secondary,textures,|s|if hd{s=="body_hd"}else{s.starts_with("body")||model.meshes.len()==1})?;
                Ok(Item{mesh,kind,view:first,world:third})
            };
            match load(){Ok(item)=>{items.insert(id.to_owned(),item);},Err(e)=>eprintln!("Skipping {id}: {e:#}")}
        }
        for (id,path) in [("defuser","weapons/models/defuser/defuser.vmdl")]{
            let mut load=||->Result<Mesh>{
                let model=Model::read(&Resource::parse(&a.read(path)?)?)?;
                buffers.append(a,&model,None,textures,|_|true)
            };
            match load(){Ok(mesh)=>{items.insert(id.to_owned(),Item{mesh,kind:2,view:Actions::default(),world:Actions::default()});},Err(e)=>eprintln!("Skipping {id}: {e:#}")}
        }
        eprintln!("AnimGraph 2: {} item models, {} skinned vertices",items.len(),buffers.vertices.len());
        let deaths=["chest_a","chest_b","gut_a","gut_b","rknee_a","rknee_b","rshoulder"].iter().filter_map(|n|{
            let path=format!("animation/anims/world/shared/death_{n}.vnmclip");
            a.kv(&path).and_then(|v|Clip::parse(&v,world.rig.names.len())).map_err(|e|eprintln!("Skipping {path}: {e:#}")).ok()
        }).map(|c|{
            let head=world.rig.find("head_0").unwrap_or(0);
            let pelvis=world.rig.find("pelvis").unwrap_or(0);
            // Ragdolls settle once the body is down: the first pose with the pelvis and head
            // near the floor (later frames of some clips kick the feet up).
            let settle=(1..50).map(|i|i as f32/50.).find(|&f|{
                let g=world.rig.global(&c.pose(f));
                g[pelvis].w_axis.z<=18. && g[head].w_axis.z<=30.
            }).unwrap_or(0.999);
            let end=world.rig.global(&c.pose(settle))[head].w_axis;
            (c,end.y.atan2(end.x),settle)
        }).collect::<Vec<_>>();
        eprintln!("{} death clips",deaths.len());
        Ok(Assets{buffers,library:Library{world,view,agents,custom,gloves,movement,items,deaths}})
    }
}
impl Library{
    fn agent(&self, d:&Demo, t:f32, player:u64, ct:bool) -> &Agent {
        d.rounds[d.round_at(t)].agents.get(&player)
            .and_then(|id| self.custom.get(id)).map(|a| a.as_ref())
            .unwrap_or(&self.agents[ct as usize])
    }
    /// Resolve authored clip markers once per demo. A cancelled reload or
    /// switch cannot emit the remaining markers of the abandoned action.
    pub fn animation_cues(&self, d: &Demo, cues: &mut Vec<crate::sound::Cue>) {
        for track in &d.tracks {
            for p in &track.poses {
                let reload = p.tick == p.reload_since;
                if p.hp == 0 || (!reload && p.tick != p.equipped_since) || (reload && p.silent_reload) {
                    continue;
                }
                let Some(item) = self.items.get(key(&d.items[p.item as usize], p.ct)) else { continue };
                let action = if reload { &item.view.reload } else { &item.view.draw };
                let Some(action) = action else { continue };
                for marker in &action.sounds {
                    let tick = p.tick + (marker.seconds * d.hz).round() as i32;
                    let Some(q) = track.at(tick as f32) else { continue };
                    if q.hp == 0 || q.item != p.item || q.equipped_since != p.equipped_since
                        || (reload && q.reload_since != p.tick) {
                        continue;
                    }
                    cues.push(crate::sound::Cue {
                        tick, pos: q.eyes(), owner: track.id,
                        events: vec![marker.event.clone()], local: marker.local,
                    });
                }
            }
        }
        cues.sort_by_key(|cue| cue.tick);
    }
    /// `observed`: the spectated player, who gets no X-ray glow even in a free camera (as in CS2).
    pub fn draws(&self,d:&Demo,t:f32,poses:&[Option<Pose>],corpses:&[Corpse],pov:Option<usize>,observed:Option<usize>,eye:Vec3)->Vec<Draw>{
        let mut draws=Vec::with_capacity(2*poses.len());
        let tick=t as i32;
        let recent=d.shots.partition_point(|s|s.0<=tick);
        for (i,p) in poses.iter().enumerate(){
            let Some(p)=*p else{continue};
            let first=Some(i)==pov;
            if p.hp==0 || (first && p.scoped) || (!first && eye.distance_squared(p.eyes())<144.){continue}
            let agent=self.agent(d,t,d.tracks[i].id,p.ct);
            let name=&d.items[p.item as usize];
            let item=self.items.get(key(name,p.ct)).or_else(|| {
                (name.starts_with("knife") || name == "bayonet").then(|| self.items.get(key("knife",p.ct))).flatten()
            });
            let id=d.tracks[i].id;
            let recent_shot=d.shots[..recent].iter().rev().take_while(|s|s.0>=tick-2*d.hz as i32 && s.0>=p.equipped_since).find(|s|s.1==id).map(|s|s.0);
            let stab=d.stabs[..d.stabs.partition_point(|s|s.0<=tick)].iter().rev().take_while(|s|s.0>=tick-2*d.hz as i32 && s.0>=p.equipped_since).find(|s|s.1==id).map(|s|s.0);
            let age=|at:i32|(t-at as f32)/d.hz;
            let shot=match (recent_shot,stab){
                (_,Some(s)) if recent_shot.is_none_or(|r|s>r)=>Attack::Stab(age(s)),
                (Some(r),_) if item.is_some_and(|m|m.view.swing.is_some())=>{
                    // Knives alternate their two light swings from the deploy on.
                    let n=d.shots[..recent].iter().rev().take_while(|s|s.0>=p.equipped_since).filter(|s|s.1==id).count();
                    if n%2==0{Attack::Swing(age(r))}else{Attack::Shot(age(r))}
                }
                (Some(r),_)=>Attack::Shot(age(r)),
                _=>Attack::Shot(f32::INFINITY),
            };
            let skel=if first{&self.view}else{&self.world};
            let action=item.and_then(|m|if first{&m.view}else{&m.world}.current(p,t,d.hz,shot));
            let base;
            let globals;
            if first {
                let Some((a,phase))=action else{continue};
                let mut pose=a.main.pose(phase);
                if a.main.additive && let Some(idle)=item.and_then(|m|m.view.idle.as_ref()){
                    let mut rest=idle.main.pose(0.);
                    apply(&mut rest,&pose,true,1.);pose=rest;
                }
                globals=skel.rig.global(&pose);
                base=Mat4::IDENTITY;
                let gloves=d.tracks[i].gloves[p.ct as usize];
                match (self.gloves.get(&gloves),&agent.sleeves){
                    (Some(g),Some(sleeves))=>{
                        draws.push(sleeves.draw(base,&globals,true));
                        draws.push(g.draw(base,&globals,true));
                    }
                    _=>draws.push(agent.hands.draw(base,&globals,true)),
                }
            }else{
                let yaw=p.yaw.to_radians();
                let speed=Vec2::from_angle(-yaw).rotate(Vec2::from(p.velocity));
                let air=if p.air_since<0{-1.}else{(t-p.air_since as f32)/d.hz};
                let mut pose=self.movement[item.map_or(0,|m|m.kind)].pose(speed,p.duck,air,p.cycle,skel.rig.names.len());
                if let Some((clip,f))=action{
                    let layer=clip.main.pose(f);
                    for (n,name) in skel.rig.names.iter().enumerate(){
                        if n<2 || name.starts_with("leg_")||name.starts_with("ankle")||name.starts_with("ball_"){continue}
                        apply(&mut pose[n..=n],&layer[n..=n],clip.main.additive,1.);
                    }
                }
                let mut bones=skel.rig.global(&pose);
                let pivot=bones[4].w_axis.truncate();
                let tilt=Mat4::from_translation(pivot)*Mat4::from_rotation_y(p.pitch.to_radians().clamp(-1.2,1.2))*Mat4::from_translation(-pivot);
                for (j,m) in bones.iter_mut().enumerate(){
                    if j>=4 && !(16..22).contains(&j) && !(68..72).contains(&j){*m=tilt* *m;}
                }
                globals=bones;
                base=Mat4::from_rotation_translation(Quat::from_rotation_z(yaw),p.pos());
                draws.push(agent.body.draw(base,&globals,false));
            }
            if let Some(item)=item{
                let secondary=action.and_then(|(a,f)|a.secondary.as_ref().map(|(r,c)|r.global(&c.pose(f)))).unwrap_or_default();
                draws.push(item.mesh.draw(base*globals[skel.slot],&secondary,first));
            }
            if !first && Some(i)!=observed{
                // CS2 X-ray edge colors measured at the silhouette (1600x900 reference frames).
                let glow=if p.ct{[0.745,0.898,0.996]}else{[1.,0.89,0.56]};
                let n=draws.len();
                for d in &mut draws[n-1-item.is_some() as usize..]{d.glow=Some(glow);}
            }
        }
        self.bodies(d,t,poses,corpses,&mut draws);
        // Grenades in flight, interpolated between this tick's and the next tick's samples.
        let now=d.flights.partition_point(|p|p.0<t as i32);
        let here=&d.flights[now..now+d.flights[now..].partition_point(|p|p.0<=t as i32)];
        let next=&d.flights[now+here.len()..];
        let f=t.fract();
        for (_,pos,kind,id) in here{
            let Some(item)=self.items.get(crate::demo::GRENADES[*kind as usize]) else{continue};
            let mut p=Vec3::from(*pos);
            if let Some(n)=next.iter().take_while(|n|n.0==t as i32+1).find(|n|n.3==*id){p=p.lerp(Vec3::from(n.1),f)}
            let spin=t/d.hz*11.+*id as f32;
            draws.push(item.mesh.draw(Mat4::from_translation(p)*Mat4::from_rotation_z(spin*0.37)*Mat4::from_rotation_y(spin),&[],false));
        }
        let tick=t as i32;
        for g in d.drops.iter().take_while(|g|g.start<=tick){
            if tick>=g.end{continue}
            let Some(item)=self.items.get(key(&g.item,false)).or_else(||self.items.get(g.item.as_str())) else{continue};
            // Guns lie on their side; the kit and C4 sit flat.
            let flat=matches!(g.item.as_str(),"c4"|"defuser");
            let lie=if flat{Mat4::IDENTITY}else{Mat4::from_rotation_x(std::f32::consts::FRAC_PI_2)};
            let base=Mat4::from_translation(Vec3::from(g.pos)+Vec3::Z*if flat{0.5}else{1.5})*Mat4::from_rotation_z(g.yaw.to_radians())*lie;
            draws.push(item.mesh.draw(base,&[],false));
        }
        draws
    }
    /// Index range in `Demo::kills` of this round's kills up to `t`.
    fn round_kills(d:&Demo,t:f32)->(usize,usize){
        let start=d.rounds[d.round_at(t)].start;
        let first=d.kills.partition_point(|k|k.tick<start);
        let last=d.kills.partition_point(|k|k.tick<=t as i32);
        (first,last.max(first))
    }
    /// Where each kill's corpse falls (indexed like `Demo::kills`). CS2's ragdoll is knocked away
    /// from the shot: the clip turns so its head ends pointing away from the killer. Its root
    /// motion can carry the body metres away, so the corpse slides back out of any wall the
    /// final pose would reach into (traced against the map, as CS2's physics would stop it).
    pub fn corpses(&self,d:&Demo,map:&crate::surfaces::Surfaces)->Vec<Corpse>{
        const BONES:[&str;7]=["head_0","pelvis","spine_2","hand_L","hand_R","ankle_L","ankle_R"];
        const RADIUS:f32=7.;
        const REACH:f32=36.;
        let bones:Vec<usize>=BONES.iter().filter_map(|b|self.world.rig.find(b)).collect();
        d.kills.iter().map(|k|{
            let Some(p)=d.tracks.iter().find(|q|q.id==k.victim).and_then(|q|q.at(k.tick as f32-1.)) else{return Corpse::default()};
            let away=d.tracks.iter().find(|q|q.id==k.killer).and_then(|q|q.at(k.tick as f32))
                .map(|q|(p.pos()-q.pos()).truncate()).filter(|v|v.length()>1.);
            // Hit direction picks the clip: shot from behind or the side falls forward (face down,
            // area5/death 13760), shot from the front falls backward.
            let rel=away.map_or(std::f32::consts::PI,|v|wrap(v.y.atan2(v.x)-p.yaw.to_radians()));
            let group:Vec<usize>=(0..self.deaths.len()).filter(|&i|(self.deaths[i].1.abs()<std::f32::consts::FRAC_PI_2)==(rel.abs()<std::f32::consts::FRAC_PI_2)).collect();
            let pool=if group.is_empty(){(0..self.deaths.len()).collect()}else{group};
            let Some(&n)=pool.get((k.victim as usize^k.tick as usize)%pool.len().max(1)) else{return Corpse::default()};
            let (clip,fall,settle)=&self.deaths[n];
            let yaw=away.map_or(p.yaw.to_radians(),|v|v.y.atan2(v.x)-fall);
            let end=self.world.rig.global(&clip.pose(*settle));
            let turn=Quat::from_rotation_z(yaw);
            // A ragdoll falls about its feet: some clips slide the pelvis up to 63 units away
            // (CS2's lies about 36 from where the player stood, area5/death 13760).
            let pelvis=(turn*end[self.world.rig.find("pelvis").unwrap_or(0)].w_axis.truncate()).truncate();
            let mut shift=(-pelvis*(1.-REACH/pelvis.length().max(REACH))).extend(0.);
            for _ in 0..3{
                let mut worst=Vec3::ZERO;
                for &b in &bones{
                    let bone=turn*end[b].w_axis.truncate()+shift;
                    let from=p.pos()+Vec3::Z*bone.z.clamp(8.,40.);
                    let flat=bone.truncate();
                    let (dir,len)=(flat.normalize_or_zero().extend(0.),flat.length());
                    if len<1.{continue}
                    let wall=map.cast(from,dir,len+RADIUS).map_or(f32::INFINITY,|h|h.pos.distance(from));
                    let push=dir*(wall-len-RADIUS).min(0.);
                    if push.length_squared()>worst.length_squared(){worst=push}
                }
                if worst==Vec3::ZERO{break}
                shift+=worst;
            }
            Corpse{yaw,shift,clip:n}
        }).collect()
    }
    /// A corpse falling (then lying) where `k`'s victim died: root transform, bone globals, side.
    fn corpse(&self,d:&Demo,t:f32,k:&crate::demo::Kill,c:Corpse)->Option<(Mat4,Vec<Mat4>,bool)>{
        let p=d.tracks.iter().find(|q|q.id==k.victim)?.at(k.tick as f32-1.)?;
        let (clip,_,settle)=self.deaths.get(c.clip)?;
        // CS2's ragdoll lies flat about 0.6 s after the kill (area5/death 13720): the clip plays
        // to its settled pose in that time (or its own, if shorter) and holds it.
        const RAGDOLL_SECS:f32=0.6;
        let phase=((t-k.tick as f32)/d.hz/(clip.duration*settle).clamp(0.01,RAGDOLL_SECS)).clamp(0.,1.)*settle;
        let globals=self.world.rig.global(&clip.pose(phase));
        let base=Mat4::from_rotation_translation(Quat::from_rotation_z(c.yaw),p.pos()+c.shift);
        Some((base,globals,p.ct))
    }
    /// Pelvis of track `i`'s corpse this round, CS2's death cam pivot (its ragdoll origin), and
    /// where its head, hands and feet are, which the death cam keeps clear of.
    pub fn corpse_origin(&self,d:&Demo,t:f32,i:usize,corpses:&[Corpse])->Option<(Vec3,Vec<Vec3>)>{
        let (first,last)=Self::round_kills(d,t);
        let n=(first..last).rev().find(|&n|d.kills[n].victim==d.tracks[i].id)?;
        let (base,globals,_)=self.corpse(d,t,&d.kills[n],*corpses.get(n)?)?;
        let at=|b:&str|Some(base.transform_point3(globals.get(self.world.rig.find(b)?)?.w_axis.truncate()));
        let limbs=["head_0","hand_L","hand_R","knee_L","knee_R","ankle_L","ankle_R"].iter().filter_map(|b|at(b)).collect();
        Some((at("pelvis")?,limbs))
    }
    fn bodies(&self,d:&Demo,t:f32,poses:&[Option<Pose>],corpses:&[Corpse],draws:&mut Vec<Draw>){
        let (first,last)=Self::round_kills(d,t);
        for (k,c) in d.kills[first..last].iter().zip(&corpses[first.min(corpses.len())..]){
            let Some(i)=d.tracks.iter().position(|p|p.id==k.victim) else{continue};
            if poses[i].is_some_and(|p|p.hp>0){continue}
            let Some((base,globals,ct))=self.corpse(d,t,k,*c) else{continue};
            draws.push(self.agent(d,t,k.victim,ct).body.draw(base,&globals,false));
        }
    }
}
/// A kill's corpse placement, from `Library::corpses`.
#[derive(Clone,Copy,Default)]
pub struct Corpse{yaw:f32,shift:Vec3,clip:usize}
/// Angle in radians wrapped to [-pi, pi].
fn wrap(a:f32)->f32{(a+std::f32::consts::PI).rem_euclid(std::f32::consts::TAU)-std::f32::consts::PI}
fn apply(base:&mut [crate::anim::Joint],layer:&[crate::anim::Joint],additive:bool,weight:f32){
    for (a,b) in base.iter_mut().zip(layer){
        let mut target=*b;
        if additive{target.p+=a.p;target.q=a.q*b.q;target.scale+=a.scale;}
        *a=a.mix(target,weight);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "Set DUST_TEST_DEMO and CS2_GAME_DIR for a local Dust II match"]
    fn animation_markers_follow_demo_actions() -> Result<()> {
        use std::path::Path;
        let d = Demo::load(Path::new(&std::env::var_os("DUST_TEST_DEMO").unwrap()))?;
        let w = crate::world::World::load(Path::new(&std::env::var_os("CS2_GAME_DIR").unwrap()))?;
        let recorded: std::collections::BTreeSet<_> = d.rounds.iter().flat_map(|r| r.agents.values().copied()).collect();
        eprintln!("Agent definitions: {recorded:?}");
        for id in recorded {
            assert!(matches!(id, 5036|5037) || w.models.library.custom.contains_key(&id), "Missing agent {id}");
        }
        let audio = crate::sound::cues(&d,&w.surfaces);
        let steps: std::collections::BTreeSet<_> = audio.iter().map(|c| &c.events[0])
            .filter(|s| s.ends_with(".StepLeft")).collect();
        eprintln!("Matched footsteps: {steps:?}");
        assert!(steps.len() > 3);
        let mut cues = vec![];
        w.models.library.animation_cues(&d, &mut cues);
        assert!(cues.windows(2).all(|pair| pair[0].tick <= pair[1].tick));
        assert!(cues.iter().any(|c| c.local));
        let clips = cues.iter().filter(|c| c.events[0].to_ascii_lowercase().contains("clipin")).count();
        eprintln!("{} animation cues including {clips} magazine insertions", cues.len());
        assert!(clips > 0);
        Ok(())
    }
}
