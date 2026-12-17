use crate::world::{Batch, SIDE, Vertex, World};
use crate::models::{Draw, Library, SkinVertex};
use anyhow::{Context, Result, ensure};
use eframe::{
    egui, egui_glow,
    glow::{self as gl, HasContext},
};
use glam::{Mat4, Vec3, Vec4};
use std::sync::Arc;

const VERT: &str = r#"#version 330 core
layout(location=0) in vec3 position;
layout(location=1) in vec2 uv;
layout(location=2) in vec2 baked;
layout(location=3) in vec4 tint;
layout(location=4) in float layer;
layout(location=5) in float normal_layer;
layout(location=6) in vec4 blend;
flat out float detail;
flat out vec3 layers;
out float paint;
uniform mat4 vp;
out vec3 texcoord;
out vec2 light;
out vec4 color;
out vec3 local;
void main(){
    gl_Position=vp*vec4(position,1);
    if(layer < -1900.) gl_Position=vec4(position,1.);
    local=position;
    detail=normal_layer;
    layers=vec3(blend.xy-1.,blend.w/65535.);
    paint=blend.z/65535.;
    texcoord=vec3(uv,layer);
    light=baked;
    color=tint;
}"#;
// Shared by static geometry, skinned characters and the sky.
const GRADE: &str = r#"
uniform vec2 tone;
uniform vec4 fog;
uniform vec3 camera;
uniform int effect_count;
uniform vec4 effect_lights[16]; // pairs of position/radius and linear RGB
vec3 effect_light(vec3 p,vec3 n){
    vec3 sum=vec3(0.);
    for(int i=0;i<effect_count;i++){
        vec4 l=effect_lights[i*2];
        vec3 d=l.xyz-p;
        float r2=dot(d,d);
        float falloff=max(0.,1.-r2/(l.w*l.w));
        float cosine=max(0.,dot(n,d)*inversesqrt(max(r2,0.01)));
        sum+=effect_lights[i*2+1].rgb*(cosine*falloff*falloff);
    }
    return sum;
}
uniform vec3 sunlight;
uniform sampler3D correction;
uniform float lut_size;
uniform samplerCube sky;
uniform bool has_sky;
uniform float sky_gain;
vec3 linearize(vec3 c){
    return pow(max(c,vec3(0.)),vec3(2.2));
}
// Hable filmic curve with the post-processing volume's parameters
// (shoulder, linear strength, linear angle, toe strength / toe numerator, toe denominator, white).
uniform vec4 curve;
uniform vec3 toe;
vec3 hable(vec3 x){
    return (x*(curve.x*x+curve.z*curve.y)+curve.w*toe.x)/(x*(curve.x*x+curve.y)+curve.w*toe.y)-toe.x/toe.y;
}
vec3 grade(vec3 linearRgb){
    vec3 x=hable(max(linearRgb*tone.x,vec3(0.)))/hable(vec3(toe.z));
    vec3 c=pow(clamp(x,0.,1.),vec3(1./2.2));
    return lut_size>0. ? texture(correction,(c*(lut_size-1.)+0.5)/lut_size).rgb : c;
}
vec3 atmosphere(vec3 rgb,vec3 p){
    float d=clamp((distance(p,camera)-fog.x)/max(fog.y-fog.x,1.),0.,1.);
    if(d>0.){
        vec3 haze=has_sky ? textureLod(sky,p-camera,0.).rgb*sky_gain : vec3(0.85,0.78,0.7);
        // Max opacity caps the fog density, including across the miniature world.
        rgb=mix(rgb,haze,min(pow(d,fog.z),fog.w));
    }
    return grade(rgb);
}
"#;
const FRAG: &str = r#"#version 330 core
in vec3 texcoord;
in vec2 light;
in vec4 color;
in vec3 local;
flat in float detail;
flat in vec3 layers;
in float paint;
uniform vec3 sun;
// GRADE
uniform sampler2DArray tiles;
uniform sampler2D irradiance;
uniform sampler2D shadows;
uniform vec4 lamps[4];
uniform sampler2DShadow statics;
uniform mat4 static_light;
uniform sampler2DShadow players;
uniform mat4 player_light;
uniform mat4 inv_vp;
out vec4 finalColor;
float shade(sampler2DShadow map, mat4 light, vec3 p, float bias, float texel){
    vec4 s=light*vec4(p,1);
    vec3 c=s.xyz*0.5+0.5;
    if(any(lessThan(c,vec3(0)))||any(greaterThan(c,vec3(1)))) return 1.;
    float sum=0.;
    for(int x=-1;x<=1;x++) for(int y=-1;y<=1;y++)
        sum+=texture(map,vec3(c.xy+vec2(x,y)*texel,c.z-bias));
    return sum/9.;
}
// Both indexed light_barn entities on Dust II point straight down. Their
// shadow channels include wall occlusion and the projected footprint. Fit
// the soft edge and range fade to the lit plaster and stairs in lower B.
vec3 downlight(vec4 lamp,vec4 power,vec3 n,float visibility){
    vec3 delta=lamp.xyz-local;
    float d2=max(dot(delta,delta),1.);
    if(visibility<=0. || d2>=lamp.w*lamp.w*2.56) return vec3(0.);
    vec3 dir=delta*inversesqrt(d2);
    float cone=smoothstep(0.39,0.39+max(0.01,power.w*0.52),dir.z);
    float fade=1.-smoothstep(1.3,1.6,sqrt(d2)/lamp.w);
    return power.rgb*(max(dot(n,dir),0.)*visibility*cone*fade/d2);
}
float grain(vec3 p){
    p=fract(p*0.1031);
    p+=dot(p,p.yzx+33.33);
    return fract((p.x+p.y)*p.z);
}
float cloud(vec3 p){
    vec3 i=floor(p),u=fract(p);
    u=u*u*(3.-2.*u);
    vec2 h;
    for(int z=0;z<2;z++){
        vec3 q=i+vec3(0,0,z);
        h[z]=mix(mix(grain(q),grain(q+vec3(1,0,0)),u.x),
                 mix(grain(q+vec3(0,1,0)),grain(q+vec3(1,1,0)),u.x),u.y);
    }
    return mix(h.x,h.y,u.z);
}
void main(){
    vec3 rgb=color.rgb;
    if(texcoord.z < -1900.){
        if(has_sky){
            vec4 a=inv_vp*vec4(local.xy,-1.,1.), b=inv_vp*vec4(local.xy,1.,1.);
            vec3 d=normalize(b.xyz/b.w-a.xyz/a.w);
            // Valve's cube faces line up with Source's Z-up axes directly.
            finalColor=vec4(grade(texture(sky,d).rgb*sky_gain),1.);
            return;
        }
        float height=smoothstep(-0.15,0.82,texcoord.x);
        finalColor=vec4(mix(vec3(0.90,0.88,0.83),vec3(0.36,0.65,0.87),height),1.);
        return;
    }else if(texcoord.z < -1100.){
        vec3 q=local*0.033-vec3(0.0,0.0,texcoord.x*0.29);
        float d=0.56*cloud(q)+0.29*cloud(q*2.7)+0.15*cloud(q*6.4);
        rgb=vec3(0.69,0.68,0.65)*(0.61+0.60*d+texcoord.y*0.18);
    }else if(texcoord.z > -999.) {
        bool cutout=texcoord.z<0.;
        vec4 surface=texture(tiles,vec3(texcoord.xy,cutout?-1.-texcoord.z:texcoord.z));
        if(cutout && surface.a<0.44) discard;
        if(layers.x>=0.){
            // Two-layer blend: the modulation texture moves the painted
            // threshold per texel, softness widens the transition.
            float m=layers.y>=0. ? texture(tiles,vec3(texcoord.xy,layers.y)).r : 0.5;
            float t=smoothstep(max(0.,m-layers.z),min(1.,m+layers.z),paint);
            surface.rgb=mix(surface.rgb,texture(tiles,vec3(texcoord.xy,layers.x)).rgb,t);
        }
        vec3 albedo=linearize(rgb*surface.rgb);
        vec3 a=dFdx(local),b=dFdy(local),n=normalize(cross(a,b));
        vec3 diffuse;
        float direct=1., specular=0., relief=0.;
        if(light.x>0.){
            // Dust II's bakedshadowindex 0 stores linear occlusion (1 = blocked).
            // The unsigned BC6H irradiance already includes sky and bounced light.
            vec3 visibility=1.-texture(shadows,light).rgb;
            direct=visibility.r*shade(players,player_light,local,0.0004,1./2048.);
            diffuse=texture(irradiance,light).rgb;
            if(visibility.g>0.) diffuse+=downlight(lamps[0],lamps[1],n,visibility.g);
            if(visibility.b>0.) diffuse+=downlight(lamps[2],lamps[3],n,visibility.b);
        }else{
            // Props without a baked UV set still receive the map's sun.
            // Reuse the static depth atlas to keep indoor props in shade.
            direct=shade(statics,static_light,local+n*1.5,0.0006,1./4096.);
            diffuse=mix(vec3(0.28,0.26,0.24),vec3(0.55,0.56,0.58),direct);
        }
        if(detail>=0.){
            // Derivative cotangent frame supports the map's split streams and mirrored UVs.
            vec2 u=dFdx(texcoord.xy),v=dFdy(texcoord.xy);
            vec3 x=cross(b,n),y=cross(n,a);
            vec3 t=x*u.x+y*v.x,bt=x*u.y+y*v.y;
            vec3 nr=texture(tiles,vec3(texcoord.xy,detail)).rgb;
            vec2 xy=(nr.rg*2.-1.)*0.8;
            float inv=inversesqrt(max(1e-12,max(dot(t,t),dot(bt,bt))));
            vec3 m=normalize(n*sqrt(max(0.01,1.-dot(xy,xy)))+(t*xy.x-bt*xy.y)*inv);
            relief=dot(m-n,sun);
            vec3 h=normalize(sun+normalize(camera-local));
            float gloss=1.-nr.b;
            specular=pow(max(dot(m,h),0.),mix(9.,110.,gloss*gloss))
                     *(0.025+0.26*gloss)*max(dot(m,sun),0.)*direct;
        }
        diffuse+=sunlight*max(0.,dot(n,sun)+relief)*direct;
        diffuse+=effect_light(local,n);
        rgb=albedo*diffuse+specular;
    }
    finalColor=vec4(atmosphere(rgb,local),1.);
}"#;

const SKIN_VERT: &str = r#"#version 330 core
layout(location=0) in vec3 position;
layout(location=1) in vec2 uv;
layout(location=2) in vec3 normal;
layout(location=3) in float layer;
layout(location=4) in uvec4 joints;
layout(location=5) in vec4 weights;
uniform mat4 vp;
uniform mat4 model;
uniform mat4 bones[128];
out vec3 texcoord;
out vec3 n;
out vec3 world;
void main(){
    mat4 skin=model*(bones[joints.x]*weights.x+bones[joints.y]*weights.y+bones[joints.z]*weights.z+bones[joints.w]*weights.w);
    vec4 w=skin*vec4(position,1);
    world=w.xyz;
    gl_Position=vp*w;
    n=normalize(mat3(skin)*normal);
    texcoord=vec3(uv,layer);
}"#;
const SKIN_FRAG: &str = r#"#version 330 core
in vec3 texcoord;
in vec3 n;
in vec3 world;
// GRADE
uniform sampler2DArray tiles;
uniform vec3 sun;
uniform bool depth_only;
uniform sampler2DShadow statics;
uniform sampler2DShadow players;
uniform sampler2DArray ambient_atlas;
// World minimum, cells per unit, atlas origin and cell count.
uniform vec3 volume[4];
uniform mat4 static_light;
uniform mat4 player_light;
out vec4 finalColor;
float shade(sampler2DShadow map, mat4 light, vec3 p, float bias, float texel){
    vec4 s=light*vec4(p,1);
    vec3 c=s.xyz*0.5+0.5;
    if(any(lessThan(c,vec3(0)))||any(greaterThan(c,vec3(1)))) return 1.;
    float sum=0.;
    for(int x=-1;x<=1;x++) for(int y=-1;y<=1;y++)
        sum+=texture(map,vec3(c.xy+vec2(x,y)*texel,c.z-bias));
    return sum/9.;
}
// BC6H array sampling filters XY. Interpolate the two adjacent Z slices
// explicitly, staying inside the selected volume even at shared boundaries.
vec3 face(vec3 p,float axis){
    vec3 dims=vec3(textureSize(ambient_atlas,0));
    vec3 uv=vec3(p.xy/dims.xy,floor(p.z)+axis*(dims.z/6.));
    return mix(texture(ambient_atlas,uv).rgb,
               texture(ambient_atlas,uv+vec3(0.,0.,1.)).rgb,fract(p.z));
}
vec3 ambient(vec3 normal){
    if(volume[3].x==0.)
        return mix(vec3(0.30,0.28,0.26),vec3(0.52,0.58,0.66),0.5+0.5*normal.z);
    vec3 p=clamp((world-volume[0])*volume[1],vec3(0.5),volume[3]-0.5)+volume[2];
    p.z-=0.5;
    // The six slabs are +X, +Y, +Z, -X, -Y, -Z.
    vec3 axis=vec3(0.,1.,2.)+3.*step(normal,vec3(0.));
    vec3 weight=normal*normal;
    return face(p,axis.x)*weight.x+face(p,axis.y)*weight.y+face(p,axis.z)*weight.z;
}
void main(){
    bool cutout=texcoord.z<0.;
    vec4 surface=texture(tiles,vec3(texcoord.xy,cutout?-1.-texcoord.z:texcoord.z));
    if(cutout && surface.a<0.44) discard;
    if(depth_only){ finalColor=vec4(1); return; }
    vec3 nn=normalize(n);
    vec3 lift=world+nn*1.5;
    float lit=shade(statics,static_light,lift,0.0006,1./4096.)*shade(players,player_light,lift,0.0008,1./2048.);
    vec3 bounce=ambient(nn);
    vec3 light=bounce+sunlight*max(dot(nn,sun),0.)*lit;
    light+=effect_light(world,nn);
    vec3 eye=normalize(camera-world);
    float rim=pow(1.-clamp(dot(nn,eye),0.,1.),5.);
    float highlight=pow(max(0.,dot(nn,normalize(sun+eye))),42.);
    vec3 reflection=bounce*(0.012+0.055*rim)+sunlight*lit*highlight*0.075;
    finalColor=vec4(atmosphere(linearize(surface.rgb)*light+reflection,world),1.);
}"#;

fn link(g: &gl::Context, vert: &str, frag: &str) -> Result<gl::Program> {
    unsafe {
        let program = g.create_program().map_err(anyhow::Error::msg)?;
        for (kind, src) in [(gl::VERTEX_SHADER, vert), (gl::FRAGMENT_SHADER, frag)] {
            let s = g.create_shader(kind).map_err(anyhow::Error::msg)?;
            g.shader_source(s, src);
            g.compile_shader(s);
            ensure!(g.get_shader_compile_status(s), "{}", g.get_shader_info_log(s));
            g.attach_shader(program, s);
            g.delete_shader(s);
        }
        g.link_program(program);
        ensure!(g.get_program_link_status(program), "{}", g.get_program_info_log(program));
        Ok(program)
    }
}

const SMOKE_VERT: &str = r#"#version 330 core
layout(location=0) in vec3 corner;
uniform mat4 vp;
uniform vec3 center;
uniform vec3 radii;
out vec3 world;
void main(){
    world=center+corner*radii;
    gl_Position=vp*vec4(world,1);
}"#;
const SMOKE_FRAG: &str = r#"#version 330 core
in vec3 world;
uniform vec3 eye;
uniform vec3 center;
uniform vec3 radii;
uniform vec3 sun;
uniform float age;
uniform float seed;
uniform int hole_count;
uniform vec4 holes[4];
out vec4 finalColor;
float hash(vec3 p){ p=fract(p*0.3183099+0.1); p*=17.; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
float noise(vec3 x){
    vec3 i=floor(x), f=fract(x); f=f*f*(3.-2.*f);
    return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),
               mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);
}
float fbm(vec3 p){ float a=0.5,s=0.; for(int i=0;i<4;i++){ s+=a*noise(p); p=p*2.03+vec3(1.7,9.2,3.1); a*=0.5; } return s; }
void main(){
    // March the smoke ellipsoid in its unit-sphere space, from the camera through this pixel.
    vec3 ro=(eye-center)/radii, d=(world-eye)/radii;
    float a=dot(d,d), b=2.*dot(ro,d), c=dot(ro,ro)-1., disc=b*b-4.*a*c;
    if(disc<=0.) discard;
    float s=sqrt(disc), t0=max((-b-s)/(2.*a),0.), t1=(-b+s)/(2.*a);
    if(t1<=t0) discard;
    const int N=28;
    float len=length(world-eye)*(t1-t0)/float(N);
    float T=1.; vec3 acc=vec3(0);
    for(int i=0;i<N;i++){
        float t=t0+(t1-t0)*(float(i)+0.5)/float(N);
        vec3 p=eye+(world-eye)*t, q=(p-center)/radii;
        float n=fbm(p*0.03+vec3(seed,seed*0.7,-age*0.10));
        // Noise-displaced boundary gives the billowing CS2 silhouette.
        float r=length(q)+(n-0.5)*0.5;
        float shape=smoothstep(0.98,0.80,r)*smoothstep(-0.75,-0.55,q.z);
        float dens=shape*(0.6+0.8*n);
        for(int j=0;j<hole_count;j++){
            float r0=holes[j].w;
            float edge=distance(p,holes[j].xyz)+min(r0*0.35,28.)*(n-0.5);
            dens*=smoothstep(r0*0.78,r0,edge);
        }
        float sigma=dens*0.16;
        float k=exp(-sigma*len);
        float up=clamp(q.z*0.5+0.5,0.,1.);
        vec3 col=vec3(0.74,0.73,0.70)*(0.50+0.38*up+0.22*max(dot(normalize(q),sun),0.))*(0.82+0.3*n);
        acc+=T*(1.-k)*col;
        T*=k;
        if(T<0.02) break;
    }
    float haze=smoothstep(500.,4700.,1./gl_FragCoord.w)*0.43;
    float alpha=1.-T;
    finalColor=vec4(mix(acc,vec3(0.91,0.87,0.80)*alpha,haze),alpha);
}"#;
const SPRITE_VERT: &str = r#"#version 330 core
layout(location=0) in vec3 center;
layout(location=1) in vec4 cell;
layout(location=2) in vec4 params; // size, kind, age, seed
layout(location=3) in float alpha;
layout(location=4) in vec4 crop;
flat out vec4 bounds;
uniform mat4 vp;
uniform vec3 right;
uniform vec3 up;
out vec2 uv;
out vec2 flame_uv;
flat out vec4 p;
out float a;
void main(){
    vec2 corner=vec2(gl_VertexID & 1,gl_VertexID >> 1)*2.-1.;
    bounds=crop;
    flame_uv=mix(cell.xy,cell.zw,vec2(0.5)+corner*vec2(0.5,-0.5));
    // Flames stand upright; glows and puffs face the camera.
    vec3 u=(params.y==0. || params.y==9.)?vec3(0,0,1):up;
    vec3 r=right;
    if(params.y==8. || params.y==10. || params.y==11. || params.y==12. || params.y==13.){
        float angle=params.w*2.4+params.z*0.18;
        r=right*cos(angle)+up*sin(angle);
        u=up*cos(angle)-right*sin(angle);
    }else if(params.y==4. || params.y==6. || params.y==14.){
        vec3 n=cell.xyz;
        r=normalize(cross(n,abs(n.z)<0.95?vec3(0,0,1):vec3(0,1,0)));
        u=cross(n,r);
    }else if(params.y==3. || params.y==15.){
        vec2 d=vec2(dot(cell.xyz,right),dot(cell.xyz,up));
        d=length(d)>0.01?normalize(d):vec2(1.,0.);
        r=right*d.x+up*d.y;
        u=(up*d.x-right*d.y)*(params.y==15.?0.042:0.18);
    }
    // Tilt the blast halo over the ground so the depth test doesn't slice
    // through its bright center on low detonations.
    if(params.y==17.){
        u=normalize(mix(up, cross(vec3(0,0,1),right), params.w==0.?0.90:0.50));
    }
    vec3 w=center+(r*corner.x+u*corner.y)*params.x;
    gl_Position=vp*vec4(w,1);
    uv=corner; p=params; a=alpha;
}"#;
const SPRITE_FRAG: &str = r#"#version 330 core
in vec2 uv;
in vec2 flame_uv;
flat in vec4 bounds;
uniform sampler2D molotov;
uniform sampler2D incendiary;
uniform sampler2D blast_smoke;
uniform sampler2D blast_fire;
uniform sampler2D spray;
uniform sampler2D flare;
flat in vec4 p;
in float a;
out vec4 finalColor;
float hash(vec2 q){ return fract(sin(dot(q,vec2(127.1,311.7)))*43758.5453); }
float noise(vec2 x){ vec2 i=floor(x),f=fract(x); f=f*f*(3.-2.*f);
    return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y); }
void main(){
    float kind=p.y, age=p.z, seed=p.w;
    bool textured=bounds.z>0.;
    if(textured && (any(lessThan(flame_uv,bounds.xy)) || any(greaterThan(flame_uv,bounds.zw)))) discard;
    if(kind==0. || kind==9.){
        if(textured){
            // The newer incendiary sheet stores linear HDR radiance in BC6H.
            vec3 f=kind==9.?texture(incendiary,flame_uv).rgb:texture(molotov,flame_uv).rgb;
            // Compress HDR radiance before the additive pass. Keep the
            // cooler, sparse edges orange even where several sprites overlap.
            float t=kind==9.?f.r/(2.2+f.r):f.r;
            float core=kind==9.?smoothstep(0.38,0.72,t):smoothstep(0.24,0.77,t);
            vec3 heat=kind==9.?vec3(1.,0.80,0.58):vec3(1.,0.38,0.10);
            vec3 c=mix(heat,kind==9.?vec3(1.,0.98,0.94):vec3(1.,0.81,0.53),core);
            // A few peripheral tongues carry the secondary color ramp.
            if(mod(seed,9.)==8.){
                vec3 edge=kind==9.?vec3(0.13,0.80,0.72):vec3(0.78,0.19,0.74);
                c=mix(edge,vec3(1.,0.94,0.77),smoothstep(0.62,0.95,t));
            }
            float d=t*a*(0.66+0.44*core);
            // Let hot tongues partially occlude those behind them, keeping
            // the flame sheet legible even when seen through several rows.
            finalColor=kind==9.?vec4(c*d*2.6,min(0.6,d*0.55)):vec4(c*d*1.18,d*0.35);
            return;
        }
        // Flame: soft tongue licked upward by scrolling noise; hot core, orange body, dim tips.
        vec2 q=vec2(uv.x,uv.y*0.5+0.5);
        float n=noise(vec2(uv.x*2.5+seed,q.y*3.-age*6.))*0.55+noise(vec2(uv.x*6.-seed,q.y*7.-age*11.))*0.3+noise(vec2(uv.x*13.,q.y*14.-age*17.))*0.15;
        float x=abs(uv.x+(n-0.5)*0.55*q.y);
        float width=mix(0.62,0.05,pow(q.y,0.8));
        float body=smoothstep(width,width*0.15,x)*smoothstep(0.0,0.18,q.y);
        body*=smoothstep(1.0,0.35,q.y+(n-0.5)*0.5);
        if(body<0.01) discard;
        float heat=body*(1.-q.y*0.7);
        vec3 col=mix(vec3(0.85,0.18,0.02),vec3(1.0,0.55,0.12),smoothstep(0.1,0.5,heat));
        col=mix(col,vec3(1.0,0.9,0.6),smoothstep(0.55,0.9,heat));
        finalColor=vec4(col*body*a,0.);
    }else if(kind<1.5){
        // Glow: additive radial bloom (explosion core, flashbang, muzzle flash).
        float r=length(uv);
        float g=exp(-r*r*5.)*1.2+exp(-r*r*40.)*1.5;
        vec3 col=mix(vec3(1.,0.62,0.25),vec3(1.,0.97,0.9),seed);
        finalColor=vec4(col*g*a,0.);
    }else if(kind==7.){
        vec3 f=textured?texture(flare,flame_uv).rgb:vec3(exp(-dot(uv,uv)*9.));
        vec3 tint=vec3(0.89,0.96,1.);
        finalColor=vec4(tint*f*a,0.);
    }else if(kind==17.){
        // Composite the bright core as a bounded glow in display space.
        float d=exp(-dot(uv,uv)*(seed==0.?5.:3.))*a*(1.-smoothstep(0.72,1.,length(uv)));
        vec3 c=mix(vec3(1.,0.63,0.31),vec3(1.,0.96,0.84),sqrt(d));
        if(seed>0.){
            c=mix(vec3(1.,0.92,0.78),vec3(1.,0.42,0.06),smoothstep(0.13,0.26,age));
        }
        finalColor=vec4(c*d,d*0.98);
    }else if(kind==13.){
        vec4 f=textured?texture(blast_smoke,flame_uv):vec4(vec3(0.62),1.-smoothstep(0.3,0.8,length(uv)));
        float d=f.a*a*(1.-smoothstep(0.34,0.89,length(uv)));
        float rim=smoothstep(0.54,0.78,f.r);
        vec3 c=seed<8.?mix(mix(vec3(0.80,0.98,0.90),vec3(1.,0.95,0.80),smoothstep(0.12,0.32,age)),vec3(1.,0.98,0.86),rim)
                     :mix(vec3(0.048,0.018,0.011),vec3(0.98,0.28,0.025),rim*(1.-smoothstep(0.10,0.48,age)));
        finalColor=vec4(c*d,d*(seed<8.?0.91:1.));
    }else if(kind==8.){
        vec4 f=textured?texture(blast_smoke,flame_uv):vec4(vec3(0.62),1.-smoothstep(0.3,0.8,length(uv)));
        float d=f.a*a*(1.-smoothstep(0.52,0.94,length(uv)));
        float heat=1.-smoothstep(0.05,0.40,age);
        float rim=clamp((f.r-0.53)*3.2,0.,1.);
        vec3 soot=vec3(0.082,0.065,0.059)*(0.86+rim*0.65);
        vec3 hot=mix(vec3(0.52,0.085,0.025),vec3(1.,0.47,0.15),smoothstep(0.85,1.,heat));
        vec3 c=mix(soot,hot*(0.42+rim*0.80),heat);
        c+=vec3(0.45,0.045,0.005)*rim*smoothstep(0.15,0.31,age)*(1.-smoothstep(0.34,0.46,age));
        finalColor=vec4(c*d,d);
    }else if(kind==10.){
        float t=textured?texture(blast_fire,flame_uv).r:exp(-dot(uv,uv)*9.);
        // Use the sheet's radiance to stagger cooling across each lobe.
        // At the end only the hottest filaments shine through the soot.
        float core=smoothstep(0.08,0.56,t);
        float cool=age+0.12*(1.-core);
        float d=min(t*a*2.5,1.)*(1.-smoothstep(0.76,1.08,cool));
        vec3 c=mix(vec3(1.,0.59,0.20),vec3(1.,0.91,0.73),core);
        c=mix(c,vec3(0.84,0.27,0.07)+core*vec3(0.16,0.30,0.08),smoothstep(0.28,0.60,cool));
        c*=1.-0.85*smoothstep(0.63,0.97,cool);
        finalColor=vec4(c*d,d*0.97);
    }else if(kind==11. || kind==12.){
        vec3 f=textured?texture(spray,flame_uv).rgb:vec3(exp(-dot(uv,uv)*9.));
        float d=clamp(f.r*a*1.6,0.,1.);
        vec3 c=kind==11.?mix(vec3(0.34,0.96,0.88),vec3(1.,0.98,0.81),smoothstep(0.12,0.62,f.r))
                        :mix(vec3(0.92,0.15,0.02),vec3(1.,0.9,0.25),smoothstep(0.15,0.8,f.r));
        if(kind==11.) c=mix(c,vec3(1.,0.93,0.74),smoothstep(0.30,0.48,age));
        finalColor=vec4(c*d,d*(kind==11.?0.90:0.84));
    }else if(kind==14.){
        float n=noise(uv*5.+seed)*0.65+noise(uv*19.-seed)*0.35;
        float d=(1.-smoothstep(0.08,0.94,length(uv)+0.4*(n-0.5)))*a;
        finalColor=vec4(vec3(0.055,0.036,0.028)*d*n,d);
    }else if(kind==15.){
        float glow=exp(-uv.y*uv.y*5.)*(1.-abs(uv.x))*a;
        finalColor=vec4(vec3(1.,0.86,0.56)*glow,0.);
    }else if(kind==16.){
        float d=exp(-dot(uv,uv)*6.)*a;
        finalColor=vec4(vec3(0.28,1.,0.95)*d,0.);
    }else if(kind==3.){
        float glow=exp(-dot(uv,uv)*3.5)*a;
        finalColor=vec4(vec3(1.,0.68,0.2)*glow*1.9,0.);
    }else if(kind==4.){
        float r=length(uv)+(noise(uv*8.+seed)-0.5)*0.29;
        float d=(1.-smoothstep(0.52,0.92,r))*a;
        float rim=smoothstep(0.28,0.49,r)*(0.45+uv.y*0.2);
        finalColor=vec4(vec3(0.045+rim)*d,d);
    }else if(kind==5. || kind==6.){
        float n=noise(uv*6.+seed)*0.65+noise(uv*18.-seed)*0.35;
        float r=length(uv)+(n-0.5)*0.84;
        float d=(1.-smoothstep(0.25,kind==5.?0.95:0.68,r))*a;
        d*=1.-smoothstep(0.82,1.,length(uv));
        finalColor=vec4(vec3(0.42,0.024,0.014)*d*(0.5+n),d);
    }else{
        // Puff: soft grey smoke, alpha blended.
        float r=length(uv)+(noise(uv*3.+seed)-0.5)*0.35;
        float d=smoothstep(1.,0.3,r)*a;
        if(d<0.01) discard;
        vec3 col=vec3(0.38,0.36,0.34)*(0.8+0.4*noise(uv*5.-seed));
        finalColor=vec4(col*d,d);
    }
}"#;
#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct SpriteInstance {
    center: [f32; 3],
    cell: [f32; 4],
    params: [f32; 4],
    alpha: f32,
    bounds: [f32; 4],
}
/// Effect quad. Kinds 1-6 are glow/puff/spark/hole/blood/stain.
/// Grenade-specific kinds are named in grenades.rs. Sheet ages are normalized.
pub struct Sprite {
    /// Surface normal for decals or velocity for sparks. Other sprites face the viewer.
    pub axis: Vec3,
    pub pos: Vec3,
    pub size: f32,
    pub kind: u8,
    pub age: f32,
    pub seed: f32,
    pub alpha: f32,
}
struct Sprites {
    sheets: [Option<(gl::Texture, Vec<Vec<crate::world::ParticleFrame>>)>; 6],
    program: gl::Program,
    vao: gl::VertexArray,
    buf: gl::Buffer,
    u: [gl::UniformLocation; 3],
}
impl SmokeVolume {
    pub fn contains(&self,eye:Vec3)->bool {
        ((eye-self.center)/self.radii).length_squared()<0.62*0.62 &&
            !self.holes[..self.count].iter().any(|h| eye.distance(Vec3::from_slice(h))<h[3]*0.85)
    }
}
pub struct SmokeVolume {
    pub holes: [[f32;4];4],
    pub count: usize,
    pub center: Vec3,
    pub radii: Vec3,
    pub age: f32,
    pub seed: f32,
}
const GREY_VERT: &str = r#"#version 330 core
void main(){
    gl_Position=vec4(vec2((gl_VertexID<<1)&2,gl_VertexID&2)*2.-1.,0.,1.);
}"#;
const GREY_FRAG: &str = r#"#version 330 core
uniform sampler2D frame;
uniform ivec2 origin;
uniform float amount;
out vec4 finalColor;
void main(){
    vec3 c=texelFetch(frame,ivec2(gl_FragCoord.xy)-origin,0).rgb;
    // CS2's freeze-time look, fitted on display colours of the same cameras
    // during and after freeze time: desaturated, slightly warm and darker.
    vec3 g=mat3(0.536,0.263,0.250, 0.209,0.424,0.155, 0.263,0.277,0.510)*c-vec3(0.010,0.008,0.007);
    finalColor=vec4(mix(c,clamp(g,0.,1.),amount),1.);
}"#;
/// How much CS2 desaturates the screen at tick `t` of a round that starts at
/// `start` and goes live at `live` (freeze time).
pub fn freeze_grey(start: f32, live: f32, t: f32) -> f32 {
    if t >= start && t < live { FREEZE_GREY } else { 0. }
}
const FREEZE_GREY: f32 = 1.;
/// Full-screen desaturation, used during freeze time.
struct Grey {
    program: gl::Program,
    vao: gl::VertexArray,
    origin: gl::UniformLocation,
    amount: gl::UniformLocation,
    frame: std::sync::Mutex<Option<(gl::Texture, i32, i32)>>,
}
struct Smoke {
    program: gl::Program,
    vao: gl::VertexArray,
    u: [gl::UniformLocation; 8],
}

struct Skin {
    program: gl::Program,
    probes: Option<(gl::Texture, Vec<crate::world::probes::Volume>)>,
    volume: gl::UniformLocation,
    vp: gl::UniformLocation,
    model: gl::UniformLocation,
    depth_only: gl::UniformLocation,
    static_light: gl::UniformLocation,
    player_light: gl::UniformLocation,
    bones: gl::UniformLocation,
    vao: gl::VertexArray,
}

/// Sun direction (towards the sun) from Dust II's light_environment, angles 50 43 0.
pub const SUN: Vec3 = Vec3::new(-0.46999, -0.43828, 0.76604);
const STATIC_SIZE: i32 = 4096;
const PLAYER_SIZE: i32 = 2048;
struct Shadow {
    fbo: gl::Framebuffer,
    depth: gl::Texture,
    size: i32,
}
struct Skyline {
    start: i32,
    count: i32,
    lighting: [gl::Texture; 2],
}
pub struct Renderer {
    skyline: Option<Skyline>,
    grey: Grey,
    glow: crate::glow::Glow,
    sprites: Sprites,
    skin: Skin,
    smoke: Smoke,
    /// Map depth from the sun, rendered once, used only to shade dynamic models.
    statics: Shadow,
    static_light: Mat4,
    static_ready: std::sync::atomic::AtomicBool,
    /// Player-only depth from the sun, rendered every frame.
    players: Shadow,
    map_player_light: gl::UniformLocation,
    map_inv_vp: gl::UniformLocation,
    cameras: [gl::UniformLocation; 2],
    effect_uniforms: [[gl::UniformLocation; 2]; 2],
    sky: Option<gl::Texture>,
    correction: Option<gl::Texture>,
    pub models: Library,
    pub surfaces: crate::surfaces::Surfaces,
    program: gl::Program,
    matrix: gl::UniformLocation,
    map: gl::VertexArray,
    people: gl::VertexArray,
    dynamic: gl::Buffer,
    textures: [gl::Texture; 3],
    batches: Vec<Batch>,
}
pub struct View {
    pub sync_gpu: bool,
    pub vp: Mat4,
    pub eye: Vec3,
    pub dynamic: Vec<Vertex>,
    pub draws: Vec<Draw>,
    /// Projection for first-person arms and weapon (camera view, viewmodel FOV).
    pub hands: Mat4,
    /// Viewmodel space to world, for lighting the arms.
    pub hands_model: Mat4,
    /// Debug: write this frame's pixels (u32 w, u32 h, RGBA rows bottom-up) to the path.
    pub capture: Option<std::path::PathBuf>,
    pub smokes: Vec<SmokeVolume>,
    pub sprites: Vec<Sprite>,
    pub lights: Vec<crate::grenades::Light>,
    /// Screen desaturation (0-1), e.g. during freeze time.
    pub desaturate: f32,
}

fn planes(m: Mat4) -> [Vec4; 6] {
    let w = m.row(3);
    [
        w + m.row(0),
        w - m.row(0),
        w + m.row(1),
        w - m.row(1),
        w + m.row(2),
        w - m.row(2),
    ]
    .map(|p| p / p.truncate().length())
}
impl Renderer {
    pub fn upload(g: &gl::Context, world: World) -> Result<Arc<Self>> {
        // All GL handles belong to the window's current context and live until
        // the window closes. Reopening a demo reuses the same immutable map.
        unsafe {
            eprintln!("GPU {}", g.get_parameter_string(gl::RENDERER));
            ensure!(
                world.colors.len() <= g.get_parameter_i32(gl::MAX_ARRAY_TEXTURE_LAYERS) as usize,
                "Insufficient GPU texture layers"
            );
            let lit_program = |vert, frag: &str| -> Result<_> {
                let program = link(g, vert, &frag.replace("// GRADE", GRADE))?;
                g.use_program(Some(program));
                let l = &world.lighting;
                g.uniform_2_f32(g.get_uniform_location(program,"tone").as_ref(),l.exposure,l.white);
                g.uniform_4_f32_slice(g.get_uniform_location(program,"curve").as_ref(),&l.curve[..4]);
                g.uniform_3_f32(g.get_uniform_location(program,"toe").as_ref(),l.curve[4],l.curve[5],l.white);
                g.uniform_4_f32_slice(g.get_uniform_location(program,"fog").as_ref(),&l.fog);
                g.uniform_3_f32_slice(g.get_uniform_location(program,"sun").as_ref(),&SUN.to_array());
                g.uniform_3_f32_slice(g.get_uniform_location(program,"sunlight").as_ref(),&l.sunlight.to_array());
                g.uniform_1_i32(g.get_uniform_location(program,"sky").as_ref(), 5);
                g.uniform_1_i32(g.get_uniform_location(program,"has_sky").as_ref(), world.sky.is_some() as i32);
                g.uniform_1_f32(g.get_uniform_location(program,"sky_gain").as_ref(), l.sky_gain);
                g.uniform_1_i32(g.get_uniform_location(program,"correction").as_ref(), 6);
                g.uniform_1_f32(g.get_uniform_location(program,"lut_size").as_ref(), l.correction.as_ref().map_or(0., |c| c.0 as f32));
                Ok(program)
            };
            let program = lit_program(VERT, FRAG)?;
            g.uniform_4_f32_slice(g.get_uniform_location(program, "lamps[0]").as_ref(),
                world.lighting.lamps.as_flattened());
            g.use_program(Some(program));
            let matrix = g.get_uniform_location(program, "vp").unwrap();
            let array = || -> Result<_> {
                let vao = g.create_vertex_array().map_err(anyhow::Error::msg)?;
                g.bind_vertex_array(Some(vao));
                let buf = g.create_buffer().map_err(anyhow::Error::msg)?;
                g.bind_buffer(gl::ARRAY_BUFFER, Some(buf));
                for (i, n, ty, offset) in [
                    (0, 3, gl::FLOAT, 0),
                    (1, 2, gl::FLOAT, 12),
                    (2, 2, gl::UNSIGNED_SHORT, 20),
                    (3, 4, gl::UNSIGNED_BYTE, 24),
                    (4, 1, gl::FLOAT, 28),
                    (5, 1, gl::FLOAT, 32),
                ] {
                    g.enable_vertex_attrib_array(i);
                    g.vertex_attrib_pointer_f32(
                        i,
                        n,
                        ty,
                        ty != gl::FLOAT,
                        size_of::<Vertex>() as i32,
                        offset,
                    );
                }
                g.enable_vertex_attrib_array(6);
                g.vertex_attrib_pointer_f32(6, 4, gl::UNSIGNED_SHORT, false, size_of::<Vertex>() as i32, 36);
                Ok((vao, buf))
            };
            let (map, _) = array()?;
            g.buffer_data_u8_slice(
                gl::ARRAY_BUFFER,
                bytemuck::cast_slice(&world.vertices),
                gl::STATIC_DRAW,
            );
            g.bind_buffer(
                gl::ELEMENT_ARRAY_BUFFER,
                Some(g.create_buffer().map_err(anyhow::Error::msg)?),
            );
            g.buffer_data_u8_slice(
                gl::ELEMENT_ARRAY_BUFFER,
                bytemuck::cast_slice(&world.indices),
                gl::STATIC_DRAW,
            );
            let (people, dynamic) = array()?;
            g.bind_vertex_array(None);
            let create = |target, name, unit| -> Result<_> {
                let texture = g.create_texture().map_err(anyhow::Error::msg)?;
                g.active_texture(gl::TEXTURE0 + unit);
                g.bind_texture(target, Some(texture));
                g.uniform_1_i32(g.get_uniform_location(program, name).as_ref(), unit as i32);
                g.tex_parameter_i32(target, gl::TEXTURE_MAG_FILTER, gl::LINEAR as i32);
                Ok(texture)
            };
            let t = gl::TEXTURE_2D_ARRAY;
            let tiles = create(t, "tiles", 0)?;
            let side = SIDE as i32;
            g.tex_image_3d(
                t,
                0,
                gl::RGBA8 as i32,
                side,
                side,
                world.colors.len() as i32,
                0,
                gl::RGBA,
                gl::UNSIGNED_BYTE,
                None,
            );
            for (i, data) in world.colors.iter().enumerate() {
                ensure!(data.len() == SIDE * SIDE * 4, "Invalid texture size");
                g.tex_sub_image_3d(
                    t,
                    0,
                    0,
                    0,
                    i as i32,
                    side,
                    side,
                    1,
                    gl::RGBA,
                    gl::UNSIGNED_BYTE,
                    gl::PixelUnpackData::Slice(data),
                );
            }
            g.tex_parameter_i32(t, gl::TEXTURE_MIN_FILTER, gl::LINEAR_MIPMAP_LINEAR as i32);
            g.generate_mipmap(t);
            if g.supported_extensions()
                .contains("GL_EXT_texture_filter_anisotropic")
            {
                g.tex_parameter_f32(t, gl::TEXTURE_MAX_ANISOTROPY_EXT, 4.);
            }
            let t = gl::TEXTURE_2D;
            let mut textures = [tiles; 3];
            let lightmap = |unit, name, data: crate::world::Lightmap, format| -> Result<_> {
                let tex = create(t, name, unit)?;
                g.tex_parameter_i32(t, gl::TEXTURE_MIN_FILTER, gl::LINEAR as i32);
                for axis in [gl::TEXTURE_WRAP_S, gl::TEXTURE_WRAP_T] {
                    g.tex_parameter_i32(t, axis, gl::CLAMP_TO_EDGE as i32)
                }
                g.compressed_tex_image_2d(
                    t,
                    0,
                    format as i32,
                    data.w,
                    data.h,
                    0,
                    data.data.len() as i32,
                    &data.data,
                );
                Ok(tex)
            };
            let lighting = |irradiance, sun, format| -> Result<_> {
                Ok([
                    lightmap(1, "irradiance", irradiance, gl::COMPRESSED_RGB_BPTC_UNSIGNED_FLOAT)?,
                    lightmap(2, "shadows", sun, format)?,
                ])
            };
            textures[1..].copy_from_slice(&lighting(world.indirect, world.sun, gl::COMPRESSED_RGBA_BPTC_UNORM)?);
            let skyline = if let Some(s) = world.skybox {
                Some(Skyline { start: s.start, count: s.count, lighting: lighting(s.indirect, s.sun, gl::COMPRESSED_RED_RGTC1)? })
            } else {
                None
            };
            let skin = {
                let program = lit_program(SKIN_VERT, SKIN_FRAG)?;
                g.use_program(Some(program));
                g.uniform_1_i32(g.get_uniform_location(program, "tiles").as_ref(), 0);
                g.uniform_1_i32(g.get_uniform_location(program, "ambient_atlas").as_ref(), 8);
                let probes = if let Some(atlas) = world.probes {
                    let [w, h, depth] = atlas.dims;
                    let tex = g.create_texture().map_err(anyhow::Error::msg)?;
                    g.active_texture(gl::TEXTURE8);
                    let t = gl::TEXTURE_2D_ARRAY;
                    g.bind_texture(t, Some(tex));
                    g.compressed_tex_image_3d(t, 0, gl::COMPRESSED_RGB_BPTC_UNSIGNED_FLOAT as i32,
                        w, h, depth, 0, atlas.data.len() as i32, &atlas.data);
                    g.tex_parameter_i32(t, gl::TEXTURE_MIN_FILTER, gl::LINEAR as i32);
                    eprintln!("{} ambient light volumes", atlas.volumes.len());
                    Some((tex, atlas.volumes))
                } else {
                    None
                };

                let vao = g.create_vertex_array().map_err(anyhow::Error::msg)?;
                g.bind_vertex_array(Some(vao));
                let buf = g.create_buffer().map_err(anyhow::Error::msg)?;
                g.bind_buffer(gl::ARRAY_BUFFER, Some(buf));
                let b = &world.models.buffers;
                g.buffer_data_u8_slice(gl::ARRAY_BUFFER, bytemuck::cast_slice(&b.vertices), gl::STATIC_DRAW);
                let stride = size_of::<SkinVertex>() as i32;
                for (i, n, ty, offset) in [
                    (0, 3, gl::FLOAT, 0),
                    (1, 2, gl::FLOAT, 12),
                    (2, 3, gl::FLOAT, 20),
                    (3, 1, gl::FLOAT, 32),
                    (5, 4, gl::UNSIGNED_BYTE, 44),
                ] {
                    g.enable_vertex_attrib_array(i);
                    g.vertex_attrib_pointer_f32(i, n, ty, ty != gl::FLOAT, stride, offset);
                }
                g.enable_vertex_attrib_array(4);
                g.vertex_attrib_pointer_i32(4, 4, gl::UNSIGNED_SHORT, stride, 36);
                g.bind_buffer(gl::ELEMENT_ARRAY_BUFFER, Some(g.create_buffer().map_err(anyhow::Error::msg)?));
                g.buffer_data_u8_slice(gl::ELEMENT_ARRAY_BUFFER, bytemuck::cast_slice(&b.indices), gl::STATIC_DRAW);
                g.bind_vertex_array(None);
                g.uniform_1_i32(g.get_uniform_location(program, "statics").as_ref(), 3);
                g.uniform_1_i32(g.get_uniform_location(program, "players").as_ref(), 4);
                Skin {
                    probes,
                    volume: g.get_uniform_location(program, "volume[0]").unwrap(),
                    vp: g.get_uniform_location(program, "vp").unwrap(),
                    model: g.get_uniform_location(program, "model").unwrap(),
                    depth_only: g.get_uniform_location(program, "depth_only").unwrap(),
                    static_light: g.get_uniform_location(program, "static_light").unwrap(),
                    player_light: g.get_uniform_location(program, "player_light").unwrap(),
                    bones: g.get_uniform_location(program, "bones[0]").or_else(|| g.get_uniform_location(program, "bones")).unwrap(),
                    program,
                    vao,
                }
            };
            let grey = {
                let program = link(g, GREY_VERT, GREY_FRAG)?;
                g.use_program(Some(program));
                g.uniform_1_i32(g.get_uniform_location(program, "frame").as_ref(), 7);
                Grey {
                    vao: g.create_vertex_array().map_err(anyhow::Error::msg)?,
                    origin: g.get_uniform_location(program, "origin").context("origin")?,
                    amount: g.get_uniform_location(program, "amount").context("amount")?,
                    frame: Default::default(),
                    program,
                }
            };
            let smoke = {
                let program = link(g, SMOKE_VERT, SMOKE_FRAG)?;
                g.use_program(Some(program));
                g.uniform_3_f32(g.get_uniform_location(program, "sun").as_ref(), SUN.x, SUN.y, SUN.z);
                let vao = g.create_vertex_array().map_err(anyhow::Error::msg)?;
                g.bind_vertex_array(Some(vao));
                let buf = g.create_buffer().map_err(anyhow::Error::msg)?;
                g.bind_buffer(gl::ARRAY_BUFFER, Some(buf));
                let mut cube = Vec::with_capacity(108);
                for axis in 0..3 {
                    for sign in [-1f32, 1.] {
                        let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
                        let corner = |a: f32, b: f32| {
                            let mut p = [0f32; 3];
                            p[axis] = sign;
                            p[u] = a;
                            p[v] = b;
                            p
                        };
                        let quad = [corner(-1., -1.), corner(1., -1.), corner(1., 1.), corner(-1., 1.)];
                        let order = if sign > 0. { [0, 1, 2, 0, 2, 3] } else { [0, 2, 1, 0, 3, 2] };
                        for i in order {
                            cube.extend(quad[i]);
                        }
                    }
                }
                g.buffer_data_u8_slice(gl::ARRAY_BUFFER, bytemuck::cast_slice(&cube), gl::STATIC_DRAW);
                g.enable_vertex_attrib_array(0);
                g.vertex_attrib_pointer_f32(0, 3, gl::FLOAT, false, 12, 0);
                g.bind_vertex_array(None);
                let u = ["vp", "center", "radii", "eye", "age", "seed", "holes[0]", "hole_count"].map(|n| g.get_uniform_location(program, n).unwrap());
                Smoke { program, vao, u }
            };
            let sprites = {
                let program = link(g, SPRITE_VERT, SPRITE_FRAG)?;
                let vao = g.create_vertex_array().map_err(anyhow::Error::msg)?;
                g.bind_vertex_array(Some(vao));
                let buf = g.create_buffer().map_err(anyhow::Error::msg)?;
                g.bind_buffer(gl::ARRAY_BUFFER, Some(buf));
                let stride = size_of::<SpriteInstance>() as i32;
                for (i, n, off) in [(0, 3, 0), (1, 4, 12), (2, 4, 28), (3, 1, 44), (4, 4, 48)] {
                    g.enable_vertex_attrib_array(i);
                    g.vertex_attrib_pointer_f32(i, n, gl::FLOAT, false, stride, off);
                    g.vertex_attrib_divisor(i, 1);
                }
                g.bind_vertex_array(None);
                let u = ["vp", "right", "up"].map(|n| g.get_uniform_location(program, n).unwrap());
                g.use_program(Some(program));
                let names = ["molotov", "incendiary", "blast_smoke", "blast_fire", "spray", "flare"];
                let mut sheets = std::array::from_fn(|_| None);
                for (i, sheet) in world.particles.into_iter().enumerate() {
                    use heatel::texture::PixelFormat;
                    let unit = 6 + i as u32;
                    g.uniform_1_i32(g.get_uniform_location(program, names[i]).as_ref(), unit as i32);
                    let Some(sheet) = sheet else { continue };
                    let format = match sheet.format {
                        PixelFormat::Bc1 => 0x83f0, // COMPRESSED_RGB_S3TC_DXT1_EXT
                        PixelFormat::Bc3 => 0x83f3, // COMPRESSED_RGBA_S3TC_DXT5_EXT
                        PixelFormat::Bc6h => gl::COMPRESSED_RGB_BPTC_UNSIGNED_FLOAT,
                        PixelFormat::Bc7 => gl::COMPRESSED_RGBA_BPTC_UNORM,
                        _ => continue,
                    };
                    let tex = g.create_texture().map_err(anyhow::Error::msg)?;
                    let image = sheet.image;
                    g.active_texture(gl::TEXTURE0 + unit);
                    g.bind_texture(gl::TEXTURE_2D, Some(tex));
                    g.compressed_tex_image_2d(gl::TEXTURE_2D, 0, format as i32, image.w, image.h,
                        0, image.data.len() as i32, &image.data);
                    g.tex_parameter_i32(gl::TEXTURE_2D, gl::TEXTURE_MIN_FILTER, gl::LINEAR as i32);
                    sheets[i] = Some((tex, sheet.sequences));
                }
                Sprites { program, vao, buf, u, sheets }
            };
            let shadow = |size: i32| -> Result<Shadow> {
                let depth = g.create_texture().map_err(anyhow::Error::msg)?;
                g.bind_texture(gl::TEXTURE_2D, Some(depth));
                g.tex_image_2d(gl::TEXTURE_2D, 0, gl::DEPTH_COMPONENT24 as i32, size, size, 0, gl::DEPTH_COMPONENT, gl::UNSIGNED_INT, None);
                for (k, v) in [
                    (gl::TEXTURE_MIN_FILTER, gl::LINEAR),
                    (gl::TEXTURE_MAG_FILTER, gl::LINEAR),
                    (gl::TEXTURE_WRAP_S, gl::CLAMP_TO_EDGE),
                    (gl::TEXTURE_WRAP_T, gl::CLAMP_TO_EDGE),
                    (gl::TEXTURE_COMPARE_MODE, gl::COMPARE_REF_TO_TEXTURE),
                    (gl::TEXTURE_COMPARE_FUNC, gl::LEQUAL),
                ] {
                    g.tex_parameter_i32(gl::TEXTURE_2D, k, v as i32);
                }
                let fbo = g.create_framebuffer().map_err(anyhow::Error::msg)?;
                g.bind_framebuffer(gl::FRAMEBUFFER, Some(fbo));
                g.framebuffer_texture_2d(gl::FRAMEBUFFER, gl::DEPTH_ATTACHMENT, gl::TEXTURE_2D, Some(depth), 0);
                g.draw_buffer(gl::NONE);
                g.read_buffer(gl::NONE);
                ensure!(g.check_framebuffer_status(gl::FRAMEBUFFER) == gl::FRAMEBUFFER_COMPLETE, "Shadow framebuffer incomplete");
                g.bind_framebuffer(gl::FRAMEBUFFER, None);
                Ok(Shadow { fbo, depth, size })
            };
            let statics = shadow(STATIC_SIZE)?;
            let players = shadow(PLAYER_SIZE)?;
            let (lo, hi) = world.batches.iter().fold((Vec3::splat(f32::MAX), Vec3::splat(f32::MIN)), |(lo, hi), b| {
                (lo.min(b.center - b.radius), hi.max(b.center + b.radius))
            });
            let static_light = light_matrix((lo + hi) * 0.5, (hi - lo).truncate().length() * 0.5);
            g.use_program(Some(program));
            g.uniform_1_i32(g.get_uniform_location(program, "players").as_ref(), 4);
            g.uniform_1_i32(g.get_uniform_location(program, "statics").as_ref(), 3);
            g.uniform_matrix_4_f32_slice(g.get_uniform_location(program, "static_light").as_ref(),
                false, &static_light.to_cols_array());
            let map_player_light = g.get_uniform_location(program, "player_light").unwrap();
            let map_inv_vp = g.get_uniform_location(program, "inv_vp").unwrap();
            let correction = if let Some((dim, data)) = world.lighting.correction {
                let t = create(gl::TEXTURE_3D, "correction", 6)?;
                g.tex_image_3d(gl::TEXTURE_3D, 0, gl::RGBA8 as i32, dim, dim, dim, 0,
                    gl::RGBA, gl::UNSIGNED_BYTE, Some(&data));
                g.tex_parameter_i32(gl::TEXTURE_3D, gl::TEXTURE_MIN_FILTER, gl::LINEAR as i32);
                Some(t)
            } else {
                None
            };
            let sky = match &world.sky {
                Some(cube) => {
                    let t = g.create_texture().map_err(anyhow::Error::msg)?;
                    g.active_texture(gl::TEXTURE5);
                    g.bind_texture(gl::TEXTURE_CUBE_MAP, Some(t));
                    let face = cube.data.len() / 6;
                    for i in 0..6 {
                        g.compressed_tex_image_2d(gl::TEXTURE_CUBE_MAP_POSITIVE_X + i as u32, 0, gl::COMPRESSED_RGB_BPTC_UNSIGNED_FLOAT as i32, cube.w, cube.h, 0, face as i32, &cube.data[i * face..(i + 1) * face]);
                    }
                    for (k, v) in [(gl::TEXTURE_MIN_FILTER, gl::LINEAR), (gl::TEXTURE_MAG_FILTER, gl::LINEAR), (gl::TEXTURE_WRAP_S, gl::CLAMP_TO_EDGE), (gl::TEXTURE_WRAP_T, gl::CLAMP_TO_EDGE), (gl::TEXTURE_WRAP_R, gl::CLAMP_TO_EDGE)] {
                        g.tex_parameter_i32(gl::TEXTURE_CUBE_MAP, k, v as i32);
                    }
                    g.enable(gl::TEXTURE_CUBE_MAP_SEAMLESS);
                    Some(t)
                }
                None => None,
            };
            g.active_texture(gl::TEXTURE0);
            g.use_program(None);
            let err = g.get_error();
            ensure!(
                err == gl::NO_ERROR,
                "Map upload failed ({err:#x}). OpenGL 4.2 with BPTC texture compression is required."
            );
            Ok(Arc::new(Self {
                effect_uniforms: [program,skin.program].map(|p| ["effect_count", "effect_lights[0]"]
                    .map(|name| g.get_uniform_location(p, name).unwrap())),
                skyline,
                grey,
                glow: crate::glow::Glow::new(g, SKIN_VERT)?,
                cameras: [program,skin.program].map(|p| g.get_uniform_location(p,"camera").unwrap()),
                sprites,
                skin,
                smoke,
                statics,
                static_light,
                static_ready: false.into(),
                players,
                map_player_light,
                map_inv_vp,
                sky,
                correction,
                models: world.models.library,
                surfaces: world.surfaces,
                program,
                matrix,
                map,
                people,
                dynamic,
                textures,
                batches: world.batches,
            }))
        }
    }
    pub fn paint(self: &Arc<Self>, ui: &egui::Ui, rect: egui::Rect, view: View) {
        let renderer = self.clone();
        let cb = egui_glow::CallbackFn::new(move |_, painter| renderer.draw(painter.gl(), painter.intermediate_fbo(), &view));
        ui.painter().add(egui::PaintCallback {
            rect,
            callback: Arc::new(cb),
        });
    }
    unsafe fn shadow_pass(&self, g: &gl::Context, target: &Shadow, light: Mat4, map: bool, draws: &[Draw]) {
        unsafe {
            g.bind_framebuffer(gl::FRAMEBUFFER, Some(target.fbo));
            g.viewport(0, 0, target.size, target.size);
            g.clear(gl::DEPTH_BUFFER_BIT);
            g.color_mask(false, false, false, false);
            g.enable(gl::POLYGON_OFFSET_FILL);
            g.polygon_offset(1.5, 3.);
            if map {
                g.use_program(Some(self.program));
                g.uniform_matrix_4_f32_slice(Some(&self.matrix), false, &light.to_cols_array());
                g.bind_vertex_array(Some(self.map));
                for b in &self.batches {
                    g.draw_elements(gl::TRIANGLES, b.count, gl::UNSIGNED_INT, b.start * 4)
                }
            } else {
                g.use_program(Some(self.skin.program));
                g.uniform_1_i32(Some(&self.skin.depth_only), 1);
                g.uniform_matrix_4_f32_slice(Some(&self.skin.vp), false, &light.to_cols_array());
                g.uniform_matrix_4_f32_slice(Some(&self.skin.model), false, &Mat4::IDENTITY.to_cols_array());
                g.bind_vertex_array(Some(self.skin.vao));
                let casters = planes(light);
                for d in draws.iter().filter(|d| !d.view && d.visible(&casters)) {
                    g.uniform_matrix_4_f32_slice(Some(&self.skin.bones), false, bytemuck::cast_slice(&d.matrices));
                    g.draw_elements(gl::TRIANGLES, d.count, gl::UNSIGNED_INT, d.first * 4);
                }
                g.uniform_1_i32(Some(&self.skin.depth_only), 0);
            }
            g.disable(gl::POLYGON_OFFSET_FILL);
            g.color_mask(true, true, true, true);
        }
    }
    unsafe fn draw_sprites(&self, g: &gl::Context, v: &View) {
        if v.sprites.is_empty() {
            return;
        }
        let inv = v.vp.inverse();
        let at = |x: f32, y: f32| inv.project_point3(Vec3::new(x, y, 0.5));
        let right = (at(1., 0.) - at(-1., 0.)).normalize_or_zero();
        let up = (at(0., 1.) - at(0., -1.)).normalize_or_zero();
        let mut order: Vec<_> = v.sprites.iter().collect();
        // The small HE halo overlays its own puffs but still depth-tests against the map.
        let depth = |s: &Sprite| {
            let d = s.pos.distance_squared(v.eye);
            if s.kind == 17 && s.seed == 1. { (d.sqrt() - s.size).max(0.).powi(2) } else { d }
        };
        order.sort_by(|a, b| depth(b).total_cmp(&depth(a)));
        let mut verts = Vec::with_capacity(order.len());
        for s in order {
            let sheet = match s.kind {
                0 => Some(0), 9 => Some(1), 8 | 13 => Some(2), 10 => Some(3),
                11 | 12 => Some(4), 7 => Some(5), _ => None,
            };
            let mut cell = s.axis.extend(0.).to_array();
            let mut bounds = [0.; 4];
            if let Some((_, sequences)) = sheet.and_then(|i| self.sprites.sheets[i].as_ref()) {
                let seq = &sequences[s.seed as usize % sequences.len()];
                let frame = seq[((s.age * seq.len() as f32) as usize).min(seq.len() - 1)];
                cell = frame.uv;
                bounds = frame.bounds;
            }
            verts.push(SpriteInstance { center: s.pos.into(), cell, bounds,
                params: [s.size, s.kind as f32, s.age, s.seed], alpha: s.alpha });
        }
        unsafe {
            let s = &self.sprites;
            g.use_program(Some(s.program));
            for (i, sheet) in s.sheets.iter().enumerate() {
                if let Some((tex, _)) = sheet {
                    g.active_texture(gl::TEXTURE6 + i as u32);
                    g.bind_texture(gl::TEXTURE_2D, Some(*tex));
                }
            }
            g.bind_vertex_array(Some(s.vao));
            g.bind_buffer(gl::ARRAY_BUFFER, Some(s.buf));
            g.buffer_data_u8_slice(gl::ARRAY_BUFFER, bytemuck::cast_slice(&verts), gl::STREAM_DRAW);
            g.uniform_matrix_4_f32_slice(Some(&s.u[0]), false, &v.vp.to_cols_array());
            g.uniform_3_f32(Some(&s.u[1]), right.x, right.y, right.z);
            g.uniform_3_f32(Some(&s.u[2]), up.x, up.y, up.z);
            g.enable(gl::BLEND);
            g.blend_func(gl::ONE, gl::ONE_MINUS_SRC_ALPHA);
            g.depth_mask(false);
            g.disable(gl::CULL_FACE);
            g.draw_arrays_instanced(gl::TRIANGLE_STRIP, 0, 4, verts.len() as i32);
            g.depth_mask(true);
            g.disable(gl::BLEND);
        }
    }
    unsafe fn draw_smokes(&self, g: &gl::Context, v: &View) {
        if v.smokes.is_empty() {
            return;
        }
        let mut order: Vec<_> = v.smokes.iter().collect();
        order.sort_by(|a, b| b.center.distance_squared(v.eye).total_cmp(&a.center.distance_squared(v.eye)));
        unsafe {
            let s = &self.smoke;
            g.use_program(Some(s.program));
            g.bind_vertex_array(Some(s.vao));
            g.uniform_matrix_4_f32_slice(Some(&s.u[0]), false, &v.vp.to_cols_array());
            g.uniform_3_f32(Some(&s.u[3]), v.eye.x, v.eye.y, v.eye.z);
            g.enable(gl::BLEND);
            g.blend_func(gl::ONE, gl::ONE_MINUS_SRC_ALPHA);
            g.depth_mask(false);
            g.enable(gl::CULL_FACE);
            for m in order {
                // Inside the box the front faces are behind the camera: draw back faces instead.
                let inside = ((v.eye - m.center).abs() - m.radii).max_element() < 2.;
                g.cull_face(if inside { gl::FRONT } else { gl::BACK });
                g.uniform_3_f32(Some(&s.u[1]), m.center.x, m.center.y, m.center.z);
                g.uniform_3_f32(Some(&s.u[2]), m.radii.x, m.radii.y, m.radii.z);
                g.uniform_1_f32(Some(&s.u[4]), m.age);
                g.uniform_1_f32(Some(&s.u[5]), m.seed);
                if m.count>0 {
                    g.uniform_4_f32_slice(Some(&s.u[6]),m.holes[..m.count].as_flattened());
                }
                g.uniform_1_i32(Some(&s.u[7]),m.count as i32);
                g.draw_arrays(gl::TRIANGLES, 0, 36);
            }
            g.cull_face(gl::BACK);
            g.depth_mask(true);
            g.disable(gl::BLEND);
        }
    }
    /// Copies the 3D view and redraws it with less saturation (before the HUD).
    unsafe fn desaturate(&self, g: &gl::Context, amount: f32) {
        unsafe {
            let mut vp = [0i32; 4];
            g.get_parameter_i32_slice(gl::VIEWPORT, &mut vp);
            let mut frame = self.grey.frame.lock().unwrap_or_else(|e| e.into_inner());
            g.active_texture(gl::TEXTURE7);
            match *frame {
                Some((t, w, h)) if (w, h) == (vp[2], vp[3]) => g.bind_texture(gl::TEXTURE_2D, Some(t)),
                _ => {
                    if let Some((t, ..)) = frame.take() {
                        g.delete_texture(t);
                    }
                    let Ok(t) = g.create_texture() else { return };
                    g.bind_texture(gl::TEXTURE_2D, Some(t));
                    g.tex_image_2d(gl::TEXTURE_2D, 0, gl::RGBA8 as i32, vp[2], vp[3], 0, gl::RGBA, gl::UNSIGNED_BYTE, None);
                    for p in [gl::TEXTURE_MIN_FILTER, gl::TEXTURE_MAG_FILTER] {
                        g.tex_parameter_i32(gl::TEXTURE_2D, p, gl::NEAREST as i32);
                    }
                    *frame = Some((t, vp[2], vp[3]));
                }
            }
            g.copy_tex_sub_image_2d(gl::TEXTURE_2D, 0, 0, 0, vp[0], vp[1], vp[2], vp[3]);
            g.use_program(Some(self.grey.program));
            g.uniform_2_i32(Some(&self.grey.origin), vp[0], vp[1]);
            g.uniform_1_f32(Some(&self.grey.amount), amount.clamp(0., 1.));
            g.bind_vertex_array(Some(self.grey.vao));
            g.disable(gl::DEPTH_TEST);
            g.disable(gl::BLEND);
            g.draw_arrays(gl::TRIANGLES, 0, 3);
            g.enable(gl::DEPTH_TEST);
        }
    }
    fn draw(&self, g: &gl::Context, fbo: Option<gl::Framebuffer>, v: &View) {
        let forward = v.vp.row(3).truncate();
        let ahead = (forward.truncate().normalize_or_zero() * 500.).extend(0.);
        let player_light = light_matrix(v.eye + ahead, 1300.);
        let mut lights = [[0f32; 8]; 8];
        let count = v.lights.len().min(lights.len());
        for (out, light) in lights.iter_mut().zip(&v.lights) {
            out[..4].copy_from_slice(&light.pos.extend(light.radius).to_array());
            out[4..7].copy_from_slice(&light.color.to_array());
        }
        let upload_lights = |i: usize| unsafe {
            let [num, data] = &self.effect_uniforms[i];
            g.uniform_1_i32(Some(num), count as i32);
            if count > 0 {
                g.uniform_4_f32_slice(Some(data), bytemuck::cast_slice(&lights[..count]));
            }
        };
        unsafe {
            let mut viewport = [0i32; 4];
            g.get_parameter_i32_slice(gl::VIEWPORT, &mut viewport);
            let scissor = g.is_enabled(gl::SCISSOR_TEST);
            g.disable(gl::SCISSOR_TEST);
            g.enable(gl::DEPTH_TEST);
            g.depth_mask(true);
            g.disable(gl::CULL_FACE);
            g.disable(gl::BLEND);
            g.active_texture(gl::TEXTURE0);
            g.bind_texture(gl::TEXTURE_2D_ARRAY, Some(self.textures[0]));
            if !self.static_ready.swap(true, std::sync::atomic::Ordering::Relaxed) {
                self.shadow_pass(g, &self.statics, self.static_light, true, &[]);
            }
            self.shadow_pass(g, &self.players, player_light, false, &v.draws);
            g.bind_framebuffer(gl::FRAMEBUFFER, fbo);
            g.viewport(viewport[0], viewport[1], viewport[2], viewport[3]);
            if scissor {
                g.enable(gl::SCISSOR_TEST);
            }
            for (unit, t) in [(3, self.statics.depth), (4, self.players.depth)] {
                g.active_texture(gl::TEXTURE0 + unit);
                g.bind_texture(gl::TEXTURE_2D, Some(t));
            }
            g.use_program(Some(self.program));
            upload_lights(0);
            g.uniform_3_f32_slice(Some(&self.cameras[0]),&v.eye.to_array());
            g.uniform_matrix_4_f32_slice(Some(&self.map_player_light), false, &player_light.to_cols_array());
            g.uniform_matrix_4_f32_slice(Some(&self.map_inv_vp), false, &v.vp.inverse().to_cols_array());
            if let Some(sky) = self.sky {
                g.active_texture(gl::TEXTURE5);
                g.bind_texture(gl::TEXTURE_CUBE_MAP, Some(sky));
            }
            if let Some(lut) = self.correction {
                g.active_texture(gl::TEXTURE6);
                g.bind_texture(gl::TEXTURE_3D, Some(lut));
            }
            g.use_program(Some(self.skin.program));
            upload_lights(1);
            g.uniform_3_f32_slice(Some(&self.cameras[1]),&v.eye.to_array());
            g.uniform_matrix_4_f32_slice(Some(&self.skin.static_light), false, &self.static_light.to_cols_array());
            g.uniform_matrix_4_f32_slice(Some(&self.skin.player_light), false, &player_light.to_cols_array());
        }
        let frustum = planes(v.vp);
        let mut visible: Vec<_> = self
            .batches
            .iter()
            .filter(|b| {
                let p = b.center.extend(1.);
                frustum.iter().all(|n| n.dot(p) >= -b.radius)
            })
            .collect();
        visible.sort_unstable_by_key(|b| b.center.distance_squared(v.eye) as i32);
        // egui sets the callback viewport/scissor and restores its own pipeline afterwards.
        unsafe {
            g.enable(gl::DEPTH_TEST);
            g.depth_mask(true);
            g.depth_func(gl::LESS);
            g.disable(gl::BLEND);
            g.enable(gl::CULL_FACE);
            g.cull_face(gl::BACK);
            g.clear_color(0.61, 0.79, 0.91, 1.);
            g.clear(gl::COLOR_BUFFER_BIT | gl::DEPTH_BUFFER_BIT);
            g.use_program(Some(self.program));
            g.active_texture(gl::TEXTURE0);
            g.bind_texture(gl::TEXTURE_2D_ARRAY, Some(self.textures[0]));
            let bind_lighting = |maps: &[gl::Texture]| {
                for (i, &tex) in maps.iter().enumerate() {
                    g.active_texture(gl::TEXTURE1 + i as u32);
                    g.bind_texture(gl::TEXTURE_2D, Some(tex));
                }
            };
            g.bind_vertex_array(Some(self.people));
            g.bind_buffer(gl::ARRAY_BUFFER, Some(self.dynamic));
            g.buffer_data_u8_slice(
                gl::ARRAY_BUFFER,
                bytemuck::cast_slice(&v.dynamic),
                gl::STREAM_DRAW,
            );
            // The first three vertices fill the sky. Draw the miniature world
            // against it, then clear depth so it cannot cover playable geometry.
            if let Some(s) = &self.skyline {
                g.draw_arrays(gl::TRIANGLES, 0, 3);
                let mut far = v.vp;
                // Infinite far projection, near = 64. Preserve the exact view and FOV.
                for i in 0..4 {
                    let col = far.col_mut(i);
                    col.z = col.w - if i == 3 { 128. } else { 0. };
                }
                g.uniform_matrix_4_f32_slice(Some(&self.matrix), false, &far.to_cols_array());
                bind_lighting(&s.lighting);
                g.bind_vertex_array(Some(self.map));
                g.draw_elements(gl::TRIANGLES, s.count, gl::UNSIGNED_INT, s.start * 4);
                g.clear(gl::DEPTH_BUFFER_BIT);
            }
            g.uniform_matrix_4_f32_slice(Some(&self.matrix), false, &v.vp.to_cols_array());
            bind_lighting(&self.textures[1..]);
            g.bind_vertex_array(Some(self.map));
            for b in visible {
                g.draw_elements(gl::TRIANGLES, b.count, gl::UNSIGNED_INT, b.start * 4)
            }
            g.disable(gl::CULL_FACE);
            g.bind_vertex_array(Some(self.people));
            let first = if self.skyline.is_some() { 3 } else { 0 };
            g.draw_arrays(gl::TRIANGLES, first, v.dynamic.len() as i32 - first);
            if !v.draws.is_empty() || !v.sprites.is_empty() || !v.smokes.is_empty() {
                if let Some((tex, _)) = &self.skin.probes {
                    g.active_texture(gl::TEXTURE8);
                    g.bind_texture(gl::TEXTURE_2D_ARRAY, Some(*tex));
                }
                g.use_program(Some(self.skin.program));
                g.bind_vertex_array(Some(self.skin.vao));
                g.enable(gl::CULL_FACE);
                for pass in [false, true] {
                    if pass {
                        self.draw_sprites(g, v);
                        self.draw_smokes(g, v);
                        self.glow.draw(g, fbo, self.skin.vao, v.vp, &v.draws);
                        g.use_program(Some(self.skin.program));
                        g.bind_vertex_array(Some(self.skin.vao));
                        g.enable(gl::CULL_FACE);
                        // Arms and weapon never clip into walls: own depth range.
                        g.clear(gl::DEPTH_BUFFER_BIT);
                    }
                    let (vp, model) = if pass { (v.hands, v.hands_model) } else { (v.vp, Mat4::IDENTITY) };
                    g.uniform_matrix_4_f32_slice(Some(&self.skin.vp), false, &vp.to_cols_array());
                    g.uniform_matrix_4_f32_slice(Some(&self.skin.model), false, &model.to_cols_array());
                    for d in v.draws.iter().filter(|d| d.view == pass && (pass || d.visible(&frustum))) {
                        if let Some((_, volumes)) = &self.skin.probes {
                            let point = if pass { v.eye } else { d.sphere().0 };
                            let params = volumes.iter().find(|p| p.contains(point)).map_or(
                                [Vec3::ZERO; 4],
                                |p| [p.low, p.size / (p.high - p.low), p.offset, p.size],
                            );
                            g.uniform_3_f32_slice(Some(&self.skin.volume), params.map(|v| v.to_array()).as_flattened());
                        }
                        g.uniform_matrix_4_f32_slice(Some(&self.skin.bones), false, bytemuck::cast_slice(&d.matrices));
                        g.draw_elements(gl::TRIANGLES, d.count, gl::UNSIGNED_INT, d.first * 4);
                    }
                }
                g.disable(gl::CULL_FACE);
            }
            if v.desaturate > 0. {
                self.desaturate(g, v.desaturate);
            }
            if let Some(path) = &v.capture {
                let mut vp = [0i32; 4];
                g.get_parameter_i32_slice(gl::VIEWPORT, &mut vp);
                let mut px = vec![0u8; (vp[2] * vp[3] * 4) as usize];
                g.read_pixels(vp[0], vp[1], vp[2], vp[3], gl::RGBA, gl::UNSIGNED_BYTE, gl::PixelPackData::Slice(&mut px));
                let mut out = Vec::with_capacity(px.len() + 8);
                out.extend((vp[2] as u32).to_le_bytes());
                out.extend((vp[3] as u32).to_le_bytes());
                out.extend(px);
                let _ = std::fs::write(path, out);
            }
            if v.sync_gpu {
                // Benchmark only. Don't let queued frames inflate throughput.
                g.finish();
            }
            g.bind_vertex_array(None);
            g.active_texture(gl::TEXTURE0);
        }
    }
}

/// The spectator view darkens the lower part of the scene behind the HUD.
/// Opacity stops measured across sunlit streets and shaded tunnels at 900p.
/// Draw in display space so it also covers effects and the viewmodel.
pub fn spectator_fade(painter: &egui::Painter, rect: egui::Rect) {
    let mut mesh = egui::Mesh::default();
    for (y, alpha) in [(640., 0), (700., 19), (760., 46), (820., 77), (880., 120), (900., 141)] {
        let y = rect.top() + rect.height() * (y / 900.);
        let color = egui::Color32::from_black_alpha(alpha);
        let i = mesh.vertices.len() as u32;
        mesh.colored_vertex(egui::pos2(rect.left(), y), color);
        mesh.colored_vertex(egui::pos2(rect.right(), y), color);
        if i >= 2 {
            mesh.add_triangle(i - 2, i - 1, i);
            mesh.add_triangle(i, i - 1, i + 1);
        }
    }
    painter.add(mesh);
}

/// Orthographic sun view covering a square of half-size `r` around `center`.
fn light_matrix(center: Vec3, r: f32) -> Mat4 {
    let view = Mat4::look_to_rh(center + SUN * 6000., -SUN, Vec3::Z);
    // Snap to whole texels so shadows don't shimmer as the camera moves.
    let texel = 2. * r / PLAYER_SIZE as f32;
    // The light follows the camera. Snap a fixed world point, since the
    // moving center is always at (0, 0) in this view.
    let c = view.transform_point3(Vec3::ZERO);
    let snap = Mat4::from_translation(Vec3::new((c.x / texel).round() * texel - c.x, (c.y / texel).round() * texel - c.y, 0.));
    Mat4::orthographic_rh_gl(-r, r, -r, r, 100., 12000.) * snap * view
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shadow_origin_moves_in_whole_texels() {
        let m = light_matrix(Vec3::new(327.57, -1132.93, 82.4), 1300.);
        let origin = m.transform_point3(Vec3::ZERO).truncate() * (PLAYER_SIZE as f32 * 0.5);
        assert!(origin.abs_diff_eq(origin.round(), 0.001));
    }
    #[test]
    fn frustum_retains_boundary_and_rejects_behind_camera() {
        let p = planes(Mat4::perspective_rh_gl(1.0, 1.5, 1.5, 11000.));
        let in_view = |pos: Vec3, r: f32| p.iter().all(|n| n.dot(pos.extend(1.)) >= -r);
        assert!(in_view(Vec3::NEG_Z * 100., 1.));
        assert!(!in_view(Vec3::Z * 100., 1.));
        assert!(in_view(Vec3::ZERO, 10.));
        assert!(!in_view(Vec3::X * 100., 10.));
    }
}
