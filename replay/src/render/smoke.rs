use super::{HasContext, Mat4, Result, View, gl, link};
use crate::smoke::{Material, OFFSET, SIZE, STEP};
use std::sync::Mutex;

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

const BLIT_VERT: &str = r#"#version 400 core
out vec2 uv;
void main(){
    uv=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
    gl_Position=vec4(uv*2.-1.,0.,1.);
}"#;
// Joint bilateral upsampling: weight each reduced-resolution texel by how
// close the depth it was traced against is to this pixel's depth, so smoke
// does not bleed over nearer players and walls.
const BLIT_FRAG: &str = r#"#version 400 core
in vec2 uv;
uniform sampler2D smoke,scene;
out vec4 color;
float dist(float d){ return 1./(1.-d*(1.-1.5/11000.)); }
void main(){
    vec2 size=vec2(textureSize(smoke,0));
    vec2 f=uv*size-.5, base=floor(f), w=f-base;
    // Sample exactly the four alpha values used below. Empty neighbourhoods
    // need neither bilateral filtering nor a round trip through scene depth.
    if(all(equal(textureGather(smoke,(base+1.)/size,3),vec4(0.)))) discard;
    float opaque=texelFetch(scene,ivec2(uv*vec2(textureSize(scene,0))),0).x;
    float z=dist(opaque);
    vec4 sum=vec4(0);
    float total=0., best=1e9;
    vec4 nearest=vec4(0);
    for(int i=0;i<4;i++){
        vec2 o=vec2(i&1,i>>1);
        vec2 t=(base+o+.5)/size;
        float dz=abs(dist(textureLod(scene,t,0.).x)-z)/z;
        vec4 c=textureLod(smoke,t,0.);
        float b=mix(1.-w.x,w.x,o.x)*mix(1.-w.y,w.y,o.y);
        float k=b/(1e-3+dz*dz*400.);
        sum+=c*k; total+=k;
        if(dz<best){ best=dz; nearest=c; }
    }
    color=total>1e-2?sum/total:nearest;
    // The following spectator outline pass tests which body pixels are
    // hidden. Only mark opaque smoke in front of the nearest surface.
    // The viewmodel clears this depth buffer immediately after outlines.
    gl_FragDepth=color.a>.90 ? 0. : opaque;
}"#;

struct Cache {
    size: [i32; 2],
    field: Option<std::sync::Arc<[u8]>>,
    // DUST_SMOKE_TIMING: GPU time of this pass, averaged over 120 frames.
    timer: Option<(gl::Query, bool, u32, u64)>,
}
pub(super) struct Pass {
    program: gl::Program,
    vao: gl::VertexArray,
    blit: gl::Program,
    target: gl::Framebuffer,
    color: gl::Texture,
    depth: gl::Texture,
    noise: gl::Texture,
    field: gl::Texture,
    cache: Mutex<Cache>,
    u: [gl::UniformLocation; 14],
}

impl Pass {
    pub(super) unsafe fn new(
        g: &gl::Context,
        mat: Material,
        lighting: &crate::world::Lighting,
        has_sky: bool,
    ) -> Result<Self> {
        unsafe {
            let program = link(
                g,
                SMOKE_VERT,
                &include_str!("smoke.frag").replace("// GRADE", super::GRADE),
            )?;
            g.use_program(Some(program));
            let grid = OFFSET.extend(1. / (SIZE.x as f32 * STEP));
            g.uniform_4_f32_slice(
                g.get_uniform_location(program, "grid").as_ref(),
                &grid.to_array(),
            );
            // Same tone curve and colour correction as the map.
            super::set_grade(g, program, lighting, has_sky);
            for (name, value) in [
                ("lighting", mat.lighting),
                ("scales", mat.scales),
                ("motion", mat.motion),
            ] {
                g.uniform_4_f32_slice(g.get_uniform_location(program, name).as_ref(), &value);
            }
            g.uniform_1_i32(g.get_uniform_location(program, "statics").as_ref(), 3);
            let tex = |target, name, unit, filter| -> Result<_> {
                let tex = g.create_texture().map_err(anyhow::Error::msg)?;
                g.active_texture(gl::TEXTURE0 + unit);
                g.bind_texture(target, Some(tex));
                g.uniform_1_i32(g.get_uniform_location(program, name).as_ref(), unit as i32);
                for param in [gl::TEXTURE_MIN_FILTER, gl::TEXTURE_MAG_FILTER] {
                    g.tex_parameter_i32(target, param, filter as i32);
                }
                Ok(tex)
            };
            let depth = tex(gl::TEXTURE_2D, "scene", 7, gl::NEAREST)?;
            let noise = tex(gl::TEXTURE_3D, "billows", 8, gl::LINEAR)?;
            g.tex_image_3d(
                gl::TEXTURE_3D,
                0,
                gl::RGBA8 as i32,
                mat.side,
                mat.side,
                mat.side,
                0,
                gl::RGBA,
                gl::UNSIGNED_BYTE,
                Some(&mat.noise),
            );
            let field = tex(gl::TEXTURE_3D, "arrival", 9, gl::LINEAR)?;
            for axis in [gl::TEXTURE_WRAP_S, gl::TEXTURE_WRAP_T, gl::TEXTURE_WRAP_R] {
                g.tex_parameter_i32(gl::TEXTURE_3D, axis, gl::CLAMP_TO_EDGE as i32);
            }
            g.tex_image_3d(
                gl::TEXTURE_3D,
                0,
                gl::RG8 as i32,
                SIZE.x,
                SIZE.y,
                SIZE.z,
                0,
                gl::RG,
                gl::UNSIGNED_BYTE,
                None,
            );
            let target = g.create_framebuffer().map_err(anyhow::Error::msg)?;
            let color = tex(gl::TEXTURE_2D, "smoke", 10, gl::LINEAR)?;
            for axis in [gl::TEXTURE_WRAP_S, gl::TEXTURE_WRAP_T] {
                g.tex_parameter_i32(gl::TEXTURE_2D, axis, gl::CLAMP_TO_EDGE as i32);
            }
            let blit = link(g, BLIT_VERT, BLIT_FRAG)?;
            g.use_program(Some(blit));
            g.uniform_1_i32(g.get_uniform_location(blit, "smoke").as_ref(), 10);
            g.uniform_1_i32(g.get_uniform_location(blit, "scene").as_ref(), 7);
            g.active_texture(gl::TEXTURE0);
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
                    let quad = [
                        corner(-1., -1.),
                        corner(1., -1.),
                        corner(1., 1.),
                        corner(-1., 1.),
                    ];
                    let order = if sign > 0. {
                        [0, 1, 2, 0, 2, 3]
                    } else {
                        [0, 2, 1, 0, 3, 2]
                    };
                    for i in order {
                        cube.extend(quad[i]);
                    }
                }
            }
            g.buffer_data_u8_slice(
                gl::ARRAY_BUFFER,
                bytemuck::cast_slice(&cube),
                gl::STATIC_DRAW,
            );
            g.enable_vertex_attrib_array(0);
            g.vertex_attrib_pointer_f32(0, 3, gl::FLOAT, false, 12, 0);
            g.bind_vertex_array(None);

            let u = [
                "vp",
                "center",
                "radii",
                "eye",
                "params",
                "holes[0]",
                "hole_count",
                "tunnels[0]",
                "shot_count",
                "static_light",
                "viewport",
                "team",
                "flash",
                "disturbance",
            ]
            .map(|n| g.get_uniform_location(program, n).unwrap());
            Ok(Self {
                program,
                target,
                color,
                blit,
                vao,
                depth,
                noise,
                field,
                u,
                cache: Mutex::new(Cache {
                    size: [0, 0],
                    field: None,
                    timer: std::env::var_os("DUST_SMOKE_TIMING")
                        .and_then(|_| g.create_query().ok())
                        .map(|q| (q, false, 0, 0)),
                }),
            })
        }
    }

    pub(super) unsafe fn draw(
        &self,
        g: &gl::Context,
        v: &View,
        [x, y, w, h]: [i32; 4],
        light: Mat4,
        lut: Option<gl::Texture>,
        output: Option<gl::Framebuffer>,
    ) {
        if v.smokes.is_empty() || w <= 0 || h <= 0 {
            return;
        }
        let frustum = super::planes(v.vp);
        let mut order: Vec<_> = v
            .smokes
            .iter()
            .filter(|m| frustum.iter().all(|n| n.dot(m.center.extend(1.)) >= -360.))
            .collect();
        if order.is_empty() {
            return;
        }
        order.sort_by(|a, b| {
            b.center
                .distance_squared(v.eye)
                .total_cmp(&a.center.distance_squared(v.eye))
        });
        let mut cache = self.cache.lock().unwrap();
        unsafe {
            if let Some((q, pending, n, total)) = &mut cache.timer {
                if *pending {
                    *total += g.get_query_parameter_u32(*q, gl::QUERY_RESULT) as u64;
                    *n += 1;
                    if *n == 120 {
                        eprintln!("smoke pass: {:.3} ms GPU", *total as f64 / 120e6);
                        (*n, *total) = (0, 0);
                    }
                }
                g.begin_query(gl::TIME_ELAPSED, *q);
                *pending = true;
            }
            // Snapshot opaque depth before drawing any smoke. Testing only
            // the bounding box makes smoke show through walls and players.
            g.active_texture(gl::TEXTURE7);
            g.bind_texture(gl::TEXTURE_2D, Some(self.depth));
            // The cloud is low frequency. Accumulate all volumes into one
            // reduced target, then bilinearly composite premultiplied RGBA.
            let (sw, sh) = ((w + 1) / 2, (h + 1) / 2);
            let resized = cache.size != [w, h];
            if resized {
                g.tex_image_2d(
                    gl::TEXTURE_2D,
                    0,
                    gl::DEPTH_COMPONENT24 as i32,
                    w,
                    h,
                    0,
                    gl::DEPTH_COMPONENT,
                    gl::UNSIGNED_INT,
                    None,
                );
                cache.size = [w, h];
            }
            g.copy_tex_sub_image_2d(gl::TEXTURE_2D, 0, 0, 0, x, y, w, h);
            let scissor = g.is_enabled(gl::SCISSOR_TEST);
            g.disable(gl::SCISSOR_TEST);
            g.bind_framebuffer(gl::FRAMEBUFFER, Some(self.target));
            g.viewport(0, 0, sw, sh);
            if resized {
                g.active_texture(gl::TEXTURE10);
                g.bind_texture(gl::TEXTURE_2D, Some(self.color));
                g.tex_image_2d(
                    gl::TEXTURE_2D,
                    0,
                    gl::RGBA8 as i32,
                    sw,
                    sh,
                    0,
                    gl::RGBA,
                    gl::UNSIGNED_BYTE,
                    None,
                );
                g.framebuffer_texture_2d(
                    gl::FRAMEBUFFER,
                    gl::COLOR_ATTACHMENT0,
                    gl::TEXTURE_2D,
                    Some(self.color),
                    0,
                );
            }
            g.clear_color(0., 0., 0., 0.);
            g.clear(gl::COLOR_BUFFER_BIT);
            if lut.is_some() {
                g.active_texture(gl::TEXTURE6);
                g.bind_texture(gl::TEXTURE_3D, lut);
            }
            g.active_texture(gl::TEXTURE8);
            g.bind_texture(gl::TEXTURE_3D, Some(self.noise));
            // Stays active: the loop below uploads each cloud's field here.
            g.active_texture(gl::TEXTURE9);
            g.bind_texture(gl::TEXTURE_3D, Some(self.field));
            g.use_program(Some(self.program));
            g.bind_vertex_array(Some(self.vao));
            let u = &self.u;
            g.uniform_matrix_4_f32_slice(Some(&u[0]), false, &v.vp.to_cols_array());
            g.uniform_matrix_4_f32_slice(Some(&u[9]), false, &light.to_cols_array());
            g.uniform_3_f32_slice(Some(&u[3]), &v.eye.to_array());
            g.uniform_2_f32(Some(&u[10]), 1. / sw as f32, 1. / sh as f32);
            g.uniform_3_f32(Some(&u[2]), 350., 350., 216.);
            g.enable(gl::BLEND);
            g.blend_func(gl::ONE, gl::ONE_MINUS_SRC_ALPHA);
            g.disable(gl::DEPTH_TEST);
            g.depth_mask(false);
            g.enable(gl::CULL_FACE);
            g.cull_face(gl::FRONT);
            for m in order {
                if !cache
                    .field
                    .as_ref()
                    .is_some_and(|p| std::sync::Arc::ptr_eq(p, &m.field))
                {
                    g.pixel_store_i32(gl::UNPACK_ALIGNMENT, 1);
                    g.tex_sub_image_3d(
                        gl::TEXTURE_3D,
                        0,
                        0,
                        0,
                        0,
                        SIZE.x,
                        SIZE.y,
                        SIZE.z,
                        gl::RG,
                        gl::UNSIGNED_BYTE,
                        gl::PixelUnpackData::Slice(&m.field),
                    );
                    g.pixel_store_i32(gl::UNPACK_ALIGNMENT, 4);
                    cache.field = Some(m.field.clone());
                }
                g.uniform_3_f32_slice(Some(&u[1]), &m.center.to_array());
                g.uniform_4_f32(Some(&u[4]), m.age, m.spread, m.fade, m.seed);
                g.uniform_1_f32(Some(&u[11]), if m.ct { 1. } else { 0. });
                g.uniform_4_f32_slice(Some(&u[12]), &m.flash);
                g.uniform_1_f32(Some(&u[13]), m.disturbance);
                if !m.holes.is_empty() {
                    g.uniform_4_f32_slice(Some(&u[5]), m.holes.as_flattened());
                }
                if !m.tunnels.is_empty() {
                    g.uniform_4_f32_slice(Some(&u[7]), m.tunnels.as_flattened().as_flattened());
                }
                g.uniform_1_i32(Some(&u[6]), m.holes.len() as i32);
                g.uniform_1_i32(Some(&u[8]), m.tunnels.len() as i32);
                g.draw_arrays(gl::TRIANGLES, 0, 36);
            }
            g.bind_framebuffer(gl::FRAMEBUFFER, output);
            g.viewport(x, y, w, h);
            if scissor {
                g.enable(gl::SCISSOR_TEST);
            }
            g.cull_face(gl::BACK);
            g.active_texture(gl::TEXTURE10);
            g.bind_texture(gl::TEXTURE_2D, Some(self.color));
            g.use_program(Some(self.blit));
            g.depth_mask(true);
            g.enable(gl::DEPTH_TEST);
            g.depth_func(gl::ALWAYS);
            g.draw_arrays(gl::TRIANGLES, 0, 3);
            g.depth_func(gl::LESS);
            g.disable(gl::BLEND);
            g.active_texture(gl::TEXTURE0);
            if cache.timer.is_some() {
                g.end_query(gl::TIME_ELAPSED);
            }
        }
    }
}
