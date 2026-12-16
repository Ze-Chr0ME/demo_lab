//! Source 2 AnimGraph 2 playback for the movement subgraphs used by the replay.
//! Decode once at load time. Keep local transforms until after blending.
use crate::world::{Archive,array};
use anyhow::{Context,Result,ensure};
use heatel::kv3::Value;
use glam::{Mat4,Quat,Vec2,Vec3};

pub fn number(v:&Value,key:&str)->Result<f32>{
    Ok(v.get(key).and_then(Value::as_f64).with_context(||format!("Missing {key}"))? as f32)
}
fn index(v:&Value)->Result<usize>{Ok(v.as_u64().context("Expected graph index")? as usize)}
fn input(v:&Value,k:&str)->Result<usize>{index(v.get(k).with_context(||format!("Missing {k}"))?)}
pub fn string<'a>(v:&'a Value,k:&str)->Result<&'a str>{
    v.get(k).and_then(Value::as_str).with_context(||format!("Missing {k}"))
}
pub fn floats<const N:usize>(v:&Value)->Result<[f32;N]>{
    let a=v.as_array().context("Missing vector")?;
    ensure!(a.len()==N,"Expected {N} components");
    let mut out=[0.;N];for (p,x) in out.iter_mut().zip(a){*p=x.as_f64().context("Invalid component")? as f32;}
    Ok(out)
}
pub fn strings<'a>(v:&'a Value,key:&str)->Vec<&'a str>{
    array(v,key).iter().map(|s|s.as_str().unwrap_or_default()).collect()
}
#[derive(Clone,Copy,Debug,Default)]
pub struct Joint {pub q:Quat,pub p:Vec3,pub scale:f32}
impl Joint{
    pub fn matrix(self)->Mat4{Mat4::from_scale_rotation_translation(Vec3::splat(self.scale),self.q,self.p)}
    pub fn mix(self,b:Self,f:f32)->Self{
        Self{p:self.p.lerp(b.p,f),q:self.q.lerp(b.q,f),scale:self.scale+(b.scale-self.scale)*f}
    }
}
pub struct Rig {pub names:Vec<String>,parents:Vec<Option<usize>>}
impl Rig{
    pub fn load(a:&Archive,path:&str)->Result<Self>{
        let v=a.kv(path)?;
        let names:Vec<_>=strings(&v,"m_boneIDs").into_iter().map(str::to_owned).collect();
        let parents:Vec<_>=array(&v,"m_parentIndices").iter().enumerate().map(|(i,p)|p.as_u64().map(|n|n as usize).filter(|n|*n<i)).collect();
        ensure!(!names.is_empty() && names.len()==parents.len(),"Invalid skeleton {path}");
        Ok(Self{names,parents})
    }
    pub fn find(&self,name:&str)->Option<usize>{self.names.iter().position(|v|v.eq_ignore_ascii_case(name))}
    pub fn global(&self,pose:&[Joint])->Vec<Mat4>{
        let mut out=Vec::with_capacity(pose.len());
        for (p,parent) in pose.iter().zip(&self.parents){
            let local=p.matrix();
            out.push(parent.map_or(local,|i|out[i]*local));
        }
        out
    }
}
fn rotation(words:[u16;3])->Quat{
    // Largest-component quaternion packing. Its index occupies the two high flag bits.
    let omitted=((words[0]>>15)*2+(words[1]>>15)) as usize;
    let mut q=[0.;4];let mut len_sq=0.;
    for (i,w) in words.iter().enumerate(){
        let x=(f32::from(w&32767)/32767.-0.5)*std::f32::consts::SQRT_2;
        q[i+usize::from(i>=omitted)]=x;
        len_sq+=x*x;
    }
    q[omitted]=(1.-len_sq).max(0.).sqrt();
    Quat::from_array(q).normalize()
}
struct Track {
    base:Joint, extent:[f32;4],rot:bool,pos:bool,scale:bool,
}
impl Track{
    fn parse(t:&Value)->Result<Self>{
        let mut start=[0.;4];let mut extent=[0.;4];
        for (i,key) in ["m_translationRangeX","m_translationRangeY","m_translationRangeZ","m_scaleRange"].iter().enumerate(){
            let v=t.get(key).context("Missing channel range")?;
            start[i]=number(v,"m_flRangeStart")?;
            extent[i]=number(v,"m_flRangeLength")?;
        }
        let dynamic=|key|t.get(key).and_then(Value::as_bool)==Some(false);
        let q=Quat::from_array(floats(t.get("m_constantRotation").context("Missing rotation")?)?);
        Ok(Self{base:Joint{p:Vec3::from_slice(&start),q,scale:start[3]},extent,
            rot:dynamic("m_bIsRotationStatic"),pos:dynamic("m_bIsTranslationStatic"),scale:dynamic("m_bIsScaleStatic")})
    }
    fn read(&self,data:&mut &[u8])->Result<Joint>{
        let mut next=||->Result<u16>{
            let (n,tail)=data.split_first_chunk::<2>().context("Truncated pose")?;
            *data=tail;Ok(u16::from_le_bytes(*n))
        };
        let mut j=self.base;
        if self.rot {j.q=rotation([next()?,next()?,next()?])}
        if self.pos {for k in 0..3{j.p[k]+=self.extent[k]*f32::from(next()?)/65535.}}
        if self.scale {j.scale+=self.extent[3]*f32::from(next()?)/65535.}
        Ok(j)
    }
}
pub struct Clip {
    pub duration:f32,
    pub additive:bool,
    frames:Vec<Joint>,bones:usize,
}
impl Clip{
    pub fn parse(v:&Value,bones:usize)->Result<Self>{
        let tracks=array(v,"m_trackCompressionSettings").iter().map(Track::parse).collect::<Result<Vec<_>>>()?;
        let data=v.get("m_compressedPoseData").and_then(Value::as_blob).context("Missing clip channels")?;
        let offsets=array(v,"m_compressedPoseOffsets");
        ensure!(tracks.len()==bones && bones>0 && !offsets.is_empty() && offsets.len()*bones<=1_000_000,"Unexpected animation dimensions");
        let mut frames=Vec::with_capacity(bones*offsets.len());
        for offset in offsets {
            let at=index(offset)?.checked_mul(2).context("Invalid pose offset")?;
            let mut cursor=data.get(at..).context("Missing frame")?;
            for track in &tracks{frames.push(track.read(&mut cursor)?)}
        }
        Ok(Self{duration:number(v,"m_flDuration")?,additive:v.get("m_bIsAdditive").and_then(Value::as_bool)==Some(true),frames,bones})
    }
    pub fn sample(&self,phase:f32,out:&mut[Joint],weight:f32){
        let n=self.frames.len()/self.bones;
        let f=phase.clamp(0.,1.)*(n-1) as f32;
        let a=f as usize;
        let b=(a+1).min(n-1);
        for (i,j) in out.iter_mut().enumerate(){
            let x=self.frames[a*self.bones+i].mix(self.frames[b*self.bones+i],f.fract());
            *j=if weight>=1.{x}else{j.mix(x,weight)};
        }
    }
    pub fn pose(&self,phase:f32)->Vec<Joint>{
        let mut out=vec![Joint::default();self.bones];self.sample(phase,&mut out,1.);out
    }
}

struct BlendSpace{
    points:Vec<Vec2>, triangles:Vec<[usize;3]>,hull:Vec<usize>,clips:Vec<Clip>,
}
impl BlendSpace{
    fn load(a:&Archive,graph:&Value,n:&Value,bones:usize)->Result<Self>{
        ensure!(string(n,"_class")?.contains("Blend2DNode"),"Expected movement blend space");
        let nodes=array(graph,"m_nodes");
        let slots=strings(graph,"m_resources");
        let mut clips=vec![];
        for idx in array(n,"m_sourceNodeIndices"){
            let mut node=nodes.get(index(idx)?).context("Missing clip node")?;
            let mut duration=None;
            if string(node,"_class")?.contains("DurationScaleNode"){
                duration=Some(number(node,"m_flDefaultInputValue")?);
                node=nodes.get(input(node,"m_nChildNodeIdx")?).context("Missing scaled clip")?;
            }
            let name=slots.get(input(node,"m_nDataSlotIdx")?).context("Missing clip resource")?;
            let mut clip=Clip::parse(&a.kv(name)?,bones).with_context(||name.to_string())?;
            clip.duration/=number(node,"m_flSpeedMultiplier")?.max(0.01);
            if let Some(d)=duration {clip.duration=d;}
            clips.push(clip);
        }
        let points=array(n,"m_values").iter().map(|v|Ok(Vec2::from_array(floats(v)?))).collect::<Result<Vec<_>>>()?;
        let indices=|k|array(n,k).iter().map(index).collect::<Result<Vec<_>>>();
        let tri=indices("m_indices")?;let hull=indices("m_hullIndices")?;
        ensure!(points.len()==clips.len() && !tri.is_empty() && tri.len()%3==0 && hull.len()>1 && tri.iter().chain(&hull).all(|&i|i<clips.len()),"Malformed blend space");
        Ok(Self{points,triangles:tri.as_chunks::<3>().0.to_vec(),hull,clips})
    }
    fn weights(&self,p:Vec2)->[(usize,f32);3]{
        for &[a,b,c] in &self.triangles {
            let x=self.points[b]-self.points[a];let y=self.points[c]-self.points[a];
            let d=p-self.points[a];let area=x.perp_dot(y);
            if area.abs()<1e-6{continue}
            let u=d.perp_dot(y)/area;let v=x.perp_dot(d)/area;
            if u>=-1e-5 && v>=-1e-5 && u+v<=1.00001{return [(a,1.-u-v),(b,u),(c,v)]}
        }
        // Outside the authored speed envelope, project onto its closest edge.
        let mut best=f32::MAX;let mut result=[(0,0.);3];
        for edge in self.hull.windows(2){
            let (a,b)=(edge[0],edge[1]);let start=self.points[a];let d=self.points[b]-start;
            let f=((p-start).dot(d)/d.length_squared().max(1e-6)).clamp(0.,1.);
            let dist=p.distance_squared(start+d*f);
            if dist<best{best=dist;result=[(a,1.-f),(b,f),(a,0.)]}
        }
        result
    }
}
struct Stance {layers:[BlendSpace;2],range:[f32;2]}
impl Stance{
    fn load(a:&Archive,graph:&Value,path:&str,bones:usize)->Result<Self>{
        // The last landing blend is the branch directly backed by in-air clips.
        let idx=strings(graph,"m_nodePaths").iter().rposition(|s|*s==path).with_context(||path.to_owned())?;
        let nodes=array(graph,"m_nodes");
        let blend=nodes.get(idx).context("Missing stance blend")?;
        let ranges=blend.get("m_parameterization").context("Missing stance parameters")?;
        let range=array(ranges,"m_blendRanges").first().context("Missing crouch blend range")?;
        let limits=range.get("m_parameterValueRange").context("Missing crouch limits")?;
        let layer=|slot|->Result<_>{
            let id=array(blend,"m_sourceNodeIndices").get(input(range,slot)?).context("Missing blend input")?;
            BlendSpace::load(a,graph,nodes.get(index(id)?).context("Missing movement node")?,bones)
        };
        Ok(Self{layers:[layer("m_nInputIdx0")?,layer("m_nInputIdx1")?],range:[number(limits,"m_flMin")?,number(limits,"m_flMax")?]})
    }
    fn sample(&self,speed:Vec2,duck:f32,seconds:f32,repeat:bool,out:&mut [Joint]){
        let f=((duck-self.range[0])/(self.range[1]-self.range[0])).clamp(0.,1.);
        let weights=self.layers.each_ref().map(|layer|layer.weights(speed));
        let mut duration=0.;
        for (i,layer) in self.layers.iter().enumerate(){
            for (j,w) in weights[i]{duration+=layer.clips[j].duration*w*if i==0{1.-f}else{f};}
        }
        let t=seconds/duration.max(0.001);
        let phase=if repeat{seconds.fract()}else{t.min(1.)};
        let mut total=0.;
        for (i,layer) in self.layers.iter().enumerate(){
            for (j,w) in weights[i]{
                let weight=w*if i==0{1.-f}else{f};
                if weight>0.00001{total+=weight;layer.clips[j].sample(phase,out,weight/total);}
            }
        }
    }
}
pub struct Locomotion {ground:Stance,jump:Stance,air:Stance}
impl Locomotion{
    pub fn load(a:&Archive,variant:&str,bones:usize)->Result<Self>{
        let graph=a.kv(&format!("animation/graphs/worldmodel/worldmodel_locomotion.vnmgraph+{variant}.vnmgraph"))?;
        let read=|path|Stance::load(a,&graph,path,bones);
        Ok(Self{ground:read("SM/Ground/Standing/Move/Blend 1D")?,jump:read("SM/InAir/SM/Jump/Blend 1D")?,air:read("SM/InAir/SM/landing_blend/Blend 1D")?})
    }
    pub fn pose(&self,speed:Vec2,duck:f32,air:f32,time:f32,bones:usize)->Vec<Joint>{
        let mut out=vec![Joint::default();bones];
        if air>=0.{
            if air<0.24{self.jump.sample(speed,duck,air,false,&mut out)}
            else{self.air.sample(speed,duck,air-0.24,false,&mut out)}
        }else{self.ground.sample(speed,duck,time,true,&mut out)}
        out
    }
}
