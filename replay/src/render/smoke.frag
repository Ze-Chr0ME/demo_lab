#version 330 core
in vec3 world;
uniform vec3 eye,center,sun;
uniform vec4 grid; // detonation offset, inverse grid width
uniform mat4 vp,static_light;
uniform sampler2DShadow statics;
uniform sampler2D scene;
uniform vec2 viewport;
uniform sampler3D arrival,billows;
uniform vec4 params;    // age, wavefront distance, remaining opacity, phase
uniform vec4 lighting;  // ambient, direct, interior darkening, density
uniform vec4 scales;    // low/high frequency, low/high strength
uniform vec4 motion;    // speed, boil, ray step, noise strength
uniform float team,disturbance;
uniform vec4 flash;
uniform int hole_count,shot_count;
uniform vec4 holes[4],tunnels[8];
out vec4 finalColor;
// GRADE
// Linear radiance fitted to the street, mid doors and B tunnel clips.
// The sand tint dissipates while the sky contribution stays neutral.
const vec3 ambient_color=vec3(.66,.58,.55);
const vec3 sun_color=vec3(.42,.355,.33);
const vec3 early_tint=vec3(1.21,1.,.68);

vec2 fieldAt(vec3 p) {
    vec3 uv=(p+grid.xyz)*grid.w+0.5;
    return textureLod(arrival,uv,0.).rg*vec2(255.,1.);
}
float rangeAt(vec3 p) { return fieldAt(p).x; }

float spread,growth;
vec3 phase;

vec3 noiseUV(vec3 p) { return (p+vec3(0,0,48.))/(512.*max(.45,growth)); }
// The coarse band of the game's Worley-Perlin volume carries the lobes.
float coarseAt(vec4 low) { return (low.g-.147)*24.+(low.b-.42)*8.; }
float fineAt(vec4 high) { return (high.a-.075)*6.+(high.r-.074)*3.; }

// Density from the arrival field and the noise bands, before fading, gaps
// and blast displacement. The coarse lobes carry the silhouette; the fine
// band only roughens it a little, so it cannot leave detached spikes.
float shapeAt(vec3 p,float range,float coarse,float fine) {
    float n=(scales.z*coarse+scales.w*fine)*motion.w;
    float skirt=1.-smoothstep(-28.,15.,p.z);
    float offset=growth*(skirt*30.-4.)+n*8.+coarse*6.;
    float shape=spread-range+clamp(offset,-23.,26.)+fine*2.;
    return smoothstep(-11.,15.,shape)*smoothstep(-2.,20.,spread-p.z-48.);
}
// Cheap density for light probes: field and coarse lobes only.
float probe(vec3 p) {
    float range=rangeAt(p);
    if(range>250.) return 0.;
    return shapeAt(p,range,coarseAt(textureLod(billows,noiseUV(p)*(.82*scales.x)+phase,0.)),0.);
}

float gaps(vec3 p,float n) {
    float density=1.;
    for(int j=0;j<hole_count;j++){
        float r=holes[j].w;
        float edge=distance(p,holes[j].xyz)+min(r*0.35,28.)*n;
        density*=smoothstep(r*0.78,r,edge);
    }
    for(int j=0;j<shot_count;j++){
        vec4 a=tunnels[2*j], b=tunnels[2*j+1];
        vec3 q=p-a.xyz;
        q-=b.xyz*clamp(dot(q,b.xyz)*b.w,0.,1.);
        density*=smoothstep(a.w*0.44,a.w,length(q)+n*1.6);
    }
    return density;
}

void main(){
    vec3 rd=normalize(world-eye), ro=eye-center;
    // Convert the sampled GL depth to distance along this ray. The 3D
    // camera uses a 1.5 .. 11000 perspective projection.
    float depth=texture(scene,gl_FragCoord.xy*viewport).x;
    float end=1.5/((1.-depth*(1.-1.5/11000.))*(vp*vec4(rd,0.)).w);
    vec3 ground=ro+rd*end;
    // Only upward-facing surfaces take the contact shadow: a wall beside
    // the cloud stays lit (sm2 13300, the building corner).
    vec3 slope=cross(dFdx(ground),dFdy(ground));
    float level=smoothstep(.55,.85,abs(slope.z)/max(length(slope),1e-4));
    float age=params.x, fade=params.z;
    spread=params.y;
    float radius=min(spread+40.,248.);
    vec3 extent=vec3(radius,radius,min(radius,168.));
    vec3 a=(-extent-ro)/rd, b=(extent-ro)/rd;
    vec3 near=min(a,b), far=max(a,b);
    float start=max(0.,max(max(near.x,near.y),near.z));
    float stop=min(end,min(min(far.x,far.y),far.z));
    growth=min(1.,max(spread/180.,age*.5));
    phase=vec3(params.w,params.w*.71,-age*motion.x*.012);
    // Project the cloud onto the opaque surface, including sloping streets.
    float shadow=0.;
    if(level>0. && ground.z<60. && ground.z>-168. && dot(ground.xy,ground.xy)<122500.) {
        vec3 q=ground+sun*max(0.,-ground.z/sun.z);
        // Include the shadow cast by the elevated crown as well as
        // the footprint. A single ground sample misses the shaded rim.
        float cover=min(rangeAt(q),rangeAt(q+sun*62.));
        float contact=rangeAt(ground+vec3(0,0,40.))-15.;
        cover=min(cover,contact);
        float coverage=(1.-smoothstep(spread-5.,spread+30.,cover))*fade*min(spread/65.,1.);
        // Sunlight reaches the floor through a blast gap.
        coverage*=gaps(ground+sun*30.+center,0.);
        shadow=coverage*.37*level*(1.-.3*disturbance);
    }
    if(stop<=start && shadow==0.) discard;
    vec3 acc=vec3(0);
    float T=1.;
    float stepLen=motion.z;
    float jitter=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
    float t=start+stepLen*jitter;
    float tint=(1.-team)*(1.-smoothstep(7.,16.,age));
    // Sun probes, near to far, and the path length each one stands for.
    const vec3 lightAt=vec3(7.,19.,40.), lightLen=vec3(11.,15.,27.);
    for(int i=0;i<122 && t<stop && T>.02;i++){
        vec3 p=ro+rd*t;
        vec2 f=fieldAt(p);
        float range=f.x;
        float edge=spread-range;
        // Nothing is visible more than 40 units outside the wavefront. The
        // range field grows at most ~2 per unit, so skip half the margin.
        // 254 means beyond the flood fill, not a distance.
        if(edge < -40. || range > 250.) { t+=max(stepLen,(min(-edge,96.)-40.)*.5); continue; }
        // Two moving bands from the game's Worley-Perlin volume. Its channels
        // contain different spatial frequencies and have different means.
        vec3 uv=noiseUV(p);
        vec3 lowUV=uv*(.82*scales.x)+phase;
        vec4 low=textureLod(billows,lowUV,0.);
        vec4 high=textureLod(billows,uv*(.8*scales.y)+phase.yzx*motion.y,0.);
        float coarse=coarseAt(low);
        float fine=fineAt(high);
        float n=(scales.z*coarse+scales.w*fine)*motion.w;
        float z=p.z+48.;
        float d=shapeAt(p,range,coarse,fine);
        d*=mix(.45,1.3,clamp(.52+n,0.,1.))*fade*mix(.68,1.,fade);
        // Dissipate tenuous pockets near the crown first. The remaining
        // lobes stay dense enough to read as separate wisps at ground level.
        if(fade<1.){
            float erosion=1.10-3.1*fade+.014*p.z;
            d*=smoothstep(erosion-.45,erosion+.4,(n+.08*coarse)*1.2);
        }
        // The exposed crown collapses first, leaving a low bank.
        d*=1.-smoothstep(66.,108.,z+n*24.)*disturbance;
        d*=gaps(p+center,n);
        if(d>0.001){
            float k=exp2(-lighting.w*.225*d*stepLen);
            // March a few steps towards the sun through the neighbouring
            // billows: lobes facing away from it and the folds between them
            // fall into the cloud's own shadow (sm4 14000).
            float tau=0.;
            for(int j=0;j<3;j++) tau+=probe(p+sun*lightAt[j])*lightLen[j];
            float self=exp2(-tau*fade*.075);
            float highZ=clamp(z/146.,0.,1.);
            vec3 normal=normalize(vec3(p.xy,(z-46.)*.75));
            float facing=dot(normal,sun);
            float sunlit=self*smoothstep(.3,.91,facing);
            // Dust II's sun depth for occlusion by buildings.
            vec3 coord=(static_light*vec4(p+center,1.)).xyz*.5+.5;
            sunlit*=.40+.60*smoothstep(18.,101.,z);
            sunlit*=textureLod(statics,vec3(coord.xy,coord.z-.0006),0.);
            // Ambient: sky visibility, darker undersides and interior.
            // Even with no view of the sky the tunnel receives some warm
            // bounced light. Preserve it near the floor and beside walls.
            vec3 sky=.90*f.y+.10*vec3(1.05,.94,.79);
            // Low billows pick up diffuse light from sunlit ground.
            float bounce=.44*f.y*(1.-highZ)*smoothstep(-.55,.55,facing);
            float amb=(.66+.36*highZ+.045*n+bounce)*(lighting.x/.6);
            amb*=.80+.20*smoothstep(.04,.71,facing);
            amb*=1.-lighting.z*.48*smoothstep(38.,138.,edge);
            // Billows overhead hide the sky: darker folds and underside.
            amb*=1.-.22*fade*probe(p+vec3(0,0,22.));
            vec3 lin=ambient_color*sky*amb*mix(vec3(1.02,1.,.98),vec3(.96,1.,1.07),highZ)
                    +sun_color*(lighting.y/.35)*sunlit*(.94+.16*n);
            // A short directional derivative shades the small folds within
            // each lobe.
            vec4 up=textureLod(billows,lowUV+sun*(.02*scales.x),0.);
            float relief=(low.g-up.g)*11.+(low.b-up.b)*6.+fine*.61;
            lin*=clamp(1.+relief*(.12+.20*highZ),.62,1.45);
            vec3 color=grade(lin*mix(vec3(1.),early_tint,tint));
            color*=1.-disturbance*vec3(.14,.15,.15);
            if(flash.w>0.){
                vec3 delta=p+center-flash.xyz;
                color=mix(color,vec3(1.65,1.35,1.),flash.w*exp(-dot(delta,delta)*.000155));
            }
            acc+=T*(1.-k)*color;
            T*=k;
        }
        t+=stepLen;
    }
    float haze=smoothstep(500.,4700.,start)*.43;
    finalColor=vec4(mix(acc,vec3(.91,.87,.80)*(1.-T),haze),1.-T*(1.-shadow));
}
