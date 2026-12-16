//! CS2 spectator X-ray: the parts of living players hidden behind the map are darkened
//! and get a soft team-colored glow around them, drawn through walls. Visible parts get
//! none (sm4 13240: gurt in the open has no glow; he_molly 2196: chpf_the_king behind a
//! wall glows all around).
//! Measured on CS2 frames at 1600x900: the glow peaks at the silhouette edge and fades
//! out over about 10 px (he_molly 2196: 240, 212, 175, 148, 130, 121 every 2 px over a
//! 110 wall); hidden body parts are about 35 % darker than the wall in front.
use crate::models::Draw;
use anyhow::{Result, ensure};
use eframe::glow::{self as gl, HasContext};
use glam::Mat4;
use std::sync::Mutex;

const FRAG: &str = r#"#version 330 core
in vec3 texcoord;
in vec3 n;
in vec3 world;
uniform sampler2DArray tiles;
uniform sampler2D depth;
uniform sampler2D scene;
uniform int mode;
uniform vec3 color;
uniform ivec2 origin;
out vec4 o;
void main(){
    if(texcoord.z<0. && texture(tiles,vec3(texcoord.xy,-1.-texcoord.z)).a<0.44) discard;
    // Mask: the team color where the body is behind the scene, black where it shows.
    if(mode==0){ o=vec4(gl_FragCoord.z>texelFetch(scene,ivec2(gl_FragCoord.xy),0).r+1e-6?color:vec3(0),1.); return; }
    // Only the nearest player surface: a body never darkens itself.
    if(gl_FragCoord.z>texelFetch(depth,ivec2(gl_FragCoord.xy)-origin,0).r+1e-6) discard;
    o=vec4(vec3(0.64),1.);
}"#;
const QUAD: &str = r#"#version 330 core
void main(){ vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2); gl_Position=vec4(p*2.-1.,0.,1.); }"#;
const DOWN: &str = r#"#version 330 core
uniform sampler2D mask;
out vec4 o;
vec4 at(ivec2 p){ vec3 c=texelFetch(mask,p,0).rgb; return vec4(c,dot(c,vec3(1))>0.?1.:0.); }
void main(){
    ivec2 p=ivec2(gl_FragCoord.xy)*2;
    o=(at(p)+at(p+ivec2(1,0))+at(p+ivec2(0,1))+at(p+ivec2(1,1)))*0.25;
}"#;
const BLUR: &str = r#"#version 330 core
uniform sampler2D src;
uniform vec2 step;
uniform float w[TAPS];
uniform float off[TAPS];
out vec4 o;
void main(){
    vec2 uv=gl_FragCoord.xy/vec2(textureSize(src,0));
    vec4 s=texture(src,uv)*w[0];
    // Linear filtering reads two texels per tap.
    for(int i=1;i<TAPS;i++) s+=(texture(src,uv+step*off[i])+texture(src,uv-step*off[i]))*w[i];
    o=s;
}"#;
const COMPOSITE: &str = r#"#version 330 core
uniform sampler2D blurred;
uniform sampler2D body;
uniform ivec2 origin;
uniform vec2 size;
out vec4 o;
void main(){
    vec2 local=gl_FragCoord.xy-vec2(origin);
    vec4 b=texture(blurred,local/size);
    bool inside=texelFetch(body,ivec2(local),0).r<1.;
    if(inside || b.a<0.004) discard;
    o=vec4(b.rgb/b.a,clamp(b.a*1.8,0.,1.));
}"#;

struct Targets {
    size: (i32, i32),
    /// Team color (black where visible) and depth of the nearest player surface per pixel.
    mask: (gl::Framebuffer, gl::Texture, gl::Texture),
    /// Copy of the scene depth.
    scene: gl::Texture,
    half: [(gl::Framebuffer, gl::Texture); 2],
}
pub struct Glow {
    models: gl::Program,
    down: gl::Program,
    blur: gl::Program,
    composite: gl::Program,
    empty: gl::VertexArray,
    u: [gl::UniformLocation; 8],
    targets: Mutex<Option<Targets>>,
}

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

/// Blur taps per side, the center included: texels 1..=10 read in linear-filtered pairs.
const TAPS: usize = 6;
/// Gaussian weights and texel offsets for the half-resolution blur (sigma 3 half-res
/// texels, 6 px at full resolution, as the CS2 falloff).
fn weights() -> ([f32; TAPS], [f32; TAPS]) {
    let g = |i: usize| (-(i as f32).powi(2) / (2. * 3f32.powi(2))).exp();
    let (mut w, mut off) = ([g(0); TAPS], [0.; TAPS]);
    for k in 1..TAPS {
        let (a, b) = (2 * k - 1, 2 * k);
        w[k] = g(a) + g(b);
        off[k] = (a as f32 * g(a) + b as f32 * g(b)) / w[k];
    }
    let sum = w[0] + 2. * w[1..].iter().sum::<f32>();
    (w.map(|x| x / sum), off)
}

impl Glow {
    pub fn new(g: &gl::Context, skin_vert: &str) -> Result<Self> {
        unsafe {
            let models = link(g, skin_vert, FRAG)?;
            g.use_program(Some(models));
            g.uniform_1_i32(g.get_uniform_location(models, "tiles").as_ref(), 0);
            g.uniform_1_i32(g.get_uniform_location(models, "depth").as_ref(), 7);
            g.uniform_1_i32(g.get_uniform_location(models, "scene").as_ref(), 9);
            g.uniform_matrix_4_f32_slice(g.get_uniform_location(models, "model").as_ref(), false, &Mat4::IDENTITY.to_cols_array());
            let down = link(g, QUAD, DOWN)?;
            g.use_program(Some(down));
            g.uniform_1_i32(g.get_uniform_location(down, "mask").as_ref(), 7);
            let blur = link(g, QUAD, &BLUR.replace("TAPS", &TAPS.to_string()))?;
            g.use_program(Some(blur));
            g.uniform_1_i32(g.get_uniform_location(blur, "src").as_ref(), 7);
            let (w, off) = weights();
            for (name, v) in [("w", w), ("off", off)] {
                let at = g.get_uniform_location(blur, &format!("{name}[0]")).or_else(|| g.get_uniform_location(blur, name));
                g.uniform_1_f32_slice(at.as_ref(), &v);
            }
            let composite = link(g, QUAD, COMPOSITE)?;
            g.use_program(Some(composite));
            g.uniform_1_i32(g.get_uniform_location(composite, "blurred").as_ref(), 7);
            g.uniform_1_i32(g.get_uniform_location(composite, "body").as_ref(), 8);
            g.use_program(None);
            let at = |p, n| g.get_uniform_location(p, n).unwrap();
            Ok(Self {
                u: [at(models, "vp"), at(models, "bones[0]"), at(models, "mode"), at(models, "color"), at(models, "origin"), at(blur, "step"), at(composite, "origin"), at(composite, "size")],
                empty: g.create_vertex_array().map_err(anyhow::Error::msg)?,
                targets: Mutex::new(None),
                models,
                down,
                blur,
                composite,
            })
        }
    }

    unsafe fn targets(g: &gl::Context, w: i32, h: i32) -> Targets {
        unsafe {
            let texture = |w: i32, h: i32, format: u32, filter: u32| {
                let t = g.create_texture().unwrap();
                g.bind_texture(gl::TEXTURE_2D, Some(t));
                g.tex_image_2d(gl::TEXTURE_2D, 0, format as i32, w, h, 0, gl::RGBA, gl::FLOAT, None);
                for (k, v) in [(gl::TEXTURE_MIN_FILTER, filter), (gl::TEXTURE_MAG_FILTER, filter), (gl::TEXTURE_WRAP_S, gl::CLAMP_TO_EDGE), (gl::TEXTURE_WRAP_T, gl::CLAMP_TO_EDGE)] {
                    g.tex_parameter_i32(gl::TEXTURE_2D, k, v as i32);
                }
                let f = g.create_framebuffer().unwrap();
                g.bind_framebuffer(gl::FRAMEBUFFER, Some(f));
                g.framebuffer_texture_2d(gl::FRAMEBUFFER, gl::COLOR_ATTACHMENT0, gl::TEXTURE_2D, Some(t), 0);
                (f, t)
            };
            let (fbo, color) = texture(w, h, gl::RGBA8, gl::NEAREST);
            let depth_texture = || {
                let t = g.create_texture().unwrap();
                g.bind_texture(gl::TEXTURE_2D, Some(t));
                g.tex_image_2d(gl::TEXTURE_2D, 0, gl::DEPTH_COMPONENT24 as i32, w, h, 0, gl::DEPTH_COMPONENT, gl::UNSIGNED_INT, None);
                for (k, v) in [(gl::TEXTURE_MIN_FILTER, gl::NEAREST), (gl::TEXTURE_MAG_FILTER, gl::NEAREST)] {
                    g.tex_parameter_i32(gl::TEXTURE_2D, k, v as i32);
                }
                t
            };
            let depth = depth_texture();
            g.framebuffer_texture_2d(gl::FRAMEBUFFER, gl::DEPTH_ATTACHMENT, gl::TEXTURE_2D, Some(depth), 0);
            let scene = depth_texture();
            let (hw, hh) = ((w + 1) / 2, (h + 1) / 2);
            Targets {
                size: (w, h),
                mask: (fbo, color, depth),
                scene,
                half: [texture(hw, hh, gl::RGBA16F, gl::LINEAR), texture(hw, hh, gl::RGBA16F, gl::LINEAR)],
            }
        }
    }

    /// Call after the opaque world and players, with the skinning VAO bound state free.
    /// Leaves `fbo` bound with the caller's viewport and no blending.
    pub unsafe fn draw(&self, g: &gl::Context, fbo: Option<gl::Framebuffer>, skin_vao: gl::VertexArray, vp: Mat4, draws: &[Draw]) {
        if !draws.iter().any(|d| d.glow.is_some()) {
            return;
        }
        unsafe {
            let mut viewport = [0i32; 4];
            g.get_parameter_i32_slice(gl::VIEWPORT, &mut viewport);
            let [x, y, w, h] = viewport;
            if w <= 0 || h <= 0 {
                return;
            }
            let scissor = g.is_enabled(gl::SCISSOR_TEST);
            g.disable(gl::SCISSOR_TEST);
            let mut guard = self.targets.lock().unwrap();
            if guard.as_ref().is_some_and(|t| t.size != (w, h)) {
                let t = guard.take().unwrap();
                g.delete_framebuffer(t.mask.0);
                g.delete_texture(t.mask.1);
                g.delete_texture(t.mask.2);
                g.delete_texture(t.scene);
                for (f, tex) in t.half {
                    g.delete_framebuffer(f);
                    g.delete_texture(tex);
                }
            }
            let t = guard.get_or_insert_with(|| Self::targets(g, w, h));
            // 0. The scene depth, to tell hidden body parts from visible ones.
            g.bind_framebuffer(gl::READ_FRAMEBUFFER, fbo);
            g.active_texture(gl::TEXTURE9);
            g.bind_texture(gl::TEXTURE_2D, Some(t.scene));
            g.copy_tex_sub_image_2d(gl::TEXTURE_2D, 0, 0, 0, x, y, w, h);
            g.active_texture(gl::TEXTURE0);
            // 1. Nearest player surface per pixel: team color and depth.
            g.bind_framebuffer(gl::FRAMEBUFFER, Some(t.mask.0));
            g.viewport(0, 0, w, h);
            g.clear_color(0., 0., 0., 1.);
            g.clear(gl::COLOR_BUFFER_BIT | gl::DEPTH_BUFFER_BIT);
            g.enable(gl::DEPTH_TEST);
            g.depth_func(gl::LESS);
            g.depth_mask(true);
            g.disable(gl::BLEND);
            g.disable(gl::CULL_FACE);
            g.use_program(Some(self.models));
            g.bind_vertex_array(Some(skin_vao));
            g.uniform_matrix_4_f32_slice(Some(&self.u[0]), false, &vp.to_cols_array());
            g.uniform_2_i32(Some(&self.u[4]), x, y);
            let models = |mode: i32| {
                g.uniform_1_i32(Some(&self.u[2]), mode);
                for d in draws {
                    let Some(c) = d.glow else { continue };
                    g.uniform_3_f32(Some(&self.u[3]), c[0], c[1], c[2]);
                    g.uniform_matrix_4_f32_slice(Some(&self.u[1]), false, bytemuck::cast_slice(&d.matrices));
                    g.draw_elements(gl::TRIANGLES, d.count, gl::UNSIGNED_INT, d.first * 4);
                }
            };
            models(0);
            // 2. Darken the hidden parts in the scene: scene depth in front of the body.
            g.bind_framebuffer(gl::FRAMEBUFFER, fbo);
            g.viewport(x, y, w, h);
            g.active_texture(gl::TEXTURE7);
            g.bind_texture(gl::TEXTURE_2D, Some(t.mask.2));
            g.depth_func(gl::GREATER);
            g.depth_mask(false);
            g.enable(gl::BLEND);
            g.blend_func(gl::ZERO, gl::SRC_COLOR);
            models(1);
            g.depth_func(gl::LESS);
            g.disable(gl::DEPTH_TEST);
            g.disable(gl::BLEND);
            // Only the players' screen bounds, padded past the blur reach, need the glow passes.
            let Some([x0, y0, x1, y1]) = bounds(vp, draws, w, h) else {
                g.enable(gl::DEPTH_TEST);
                g.depth_mask(true);
                if scissor {
                    g.enable(gl::SCISSOR_TEST);
                }
                g.active_texture(gl::TEXTURE0);
                return;
            };
            let mut restore = [0i32; 4];
            g.get_parameter_i32_slice(gl::SCISSOR_BOX, &mut restore);
            // 3. Half-resolution coverage, blurred horizontally then vertically.
            g.bind_vertex_array(Some(self.empty));
            let (hw, hh) = ((w + 1) / 2, (h + 1) / 2);
            g.viewport(0, 0, hw, hh);
            g.clear_color(0., 0., 0., 0.);
            for (f, _) in &t.half {
                g.bind_framebuffer(gl::FRAMEBUFFER, Some(*f));
                g.clear(gl::COLOR_BUFFER_BIT);
            }
            g.enable(gl::SCISSOR_TEST);
            g.scissor(x0 / 2, y0 / 2, (x1 - x0) / 2 + 1, (y1 - y0) / 2 + 1);
            g.bind_framebuffer(gl::FRAMEBUFFER, Some(t.half[0].0));
            g.bind_texture(gl::TEXTURE_2D, Some(t.mask.1));
            g.use_program(Some(self.down));
            g.draw_arrays(gl::TRIANGLES, 0, 3);
            g.use_program(Some(self.blur));
            for (i, step) in [[1. / hw as f32, 0.], [0., 1. / hh as f32]].into_iter().enumerate() {
                g.bind_framebuffer(gl::FRAMEBUFFER, Some(t.half[1 - i].0));
                g.bind_texture(gl::TEXTURE_2D, Some(t.half[i].1));
                g.uniform_2_f32(Some(&self.u[5]), step[0], step[1]);
                g.draw_arrays(gl::TRIANGLES, 0, 3);
            }
            // 4. Glow outside the silhouettes, over the scene and through walls.
            g.bind_framebuffer(gl::FRAMEBUFFER, fbo);
            g.viewport(x, y, w, h);
            g.scissor(x + x0, y + y0, x1 - x0, y1 - y0);
            g.bind_texture(gl::TEXTURE_2D, Some(t.half[0].1));
            g.active_texture(gl::TEXTURE8);
            g.bind_texture(gl::TEXTURE_2D, Some(t.mask.2));
            g.use_program(Some(self.composite));
            g.uniform_2_i32(Some(&self.u[6]), x, y);
            g.uniform_2_f32(Some(&self.u[7]), w as f32, h as f32);
            g.enable(gl::BLEND);
            g.blend_func(gl::SRC_ALPHA, gl::ONE_MINUS_SRC_ALPHA);
            g.draw_arrays(gl::TRIANGLES, 0, 3);
            g.disable(gl::BLEND);
            g.scissor(restore[0], restore[1], restore[2], restore[3]);
            if !scissor {
                g.disable(gl::SCISSOR_TEST);
            }
            g.enable(gl::DEPTH_TEST);
            g.depth_mask(true);
            g.active_texture(gl::TEXTURE0);
        }
    }
}

/// Pixel bounds [x0, y0, x1, y1] of the glowing players' bounding spheres in a w x h view,
/// padded by 64 px (the blur reaches 24 px past a silhouette).
fn bounds(vp: Mat4, draws: &[Draw], w: i32, h: i32) -> Option<[i32; 4]> {
    let (sx, sy) = (vp.row(0).truncate().length(), vp.row(1).truncate().length());
    let mut b = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];
    for d in draws.iter().filter(|d| d.glow.is_some()) {
        let (center, radius) = d.sphere();
        let c = vp * center.extend(1.);
        if c.w <= radius + 1. {
            b = [-1., -1., 1., 1.];
            break;
        }
        let (rx, ry) = (radius * sx / c.w, radius * sy / c.w);
        let (x, y) = (c.x / c.w, c.y / c.w);
        b = [b[0].min(x - rx), b[1].min(y - ry), b[2].max(x + rx), b[3].max(y + ry)];
    }
    let px = |v: f32, n: i32, pad: f32| ((v.clamp(-1., 1.) * 0.5 + 0.5) * n as f32 + pad).clamp(0., n as f32) as i32;
    let r = [px(b[0], w, -64.), px(b[1], h, -64.), px(b[2], w, 64.), px(b[3], h, 64.)];
    (b[0] <= b[2] && r[0] < r[2] && r[1] < r[3]).then_some(r)
}

#[cfg(test)]
mod tests {
    #[test]
    fn blur_weights_are_normalized() {
        let (w, off) = super::weights();
        assert!((w[0] + 2. * w[1..].iter().sum::<f32>() - 1.).abs() < 1e-5);
        assert!(off.windows(2).all(|p| p[0] < p[1]) && off[super::TAPS - 1] < 10.);
    }
}
