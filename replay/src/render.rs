use crate::world::{Batch, SIDE, Vertex, World};
use anyhow::{Result, ensure};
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
uniform mat4 vp;
out vec3 texcoord;
out vec2 light;
out vec4 color;
out vec3 local;
void main(){
    gl_Position=vp*vec4(position,1);
    if(layer < -1900.) gl_Position=vec4(position,1.);
    local=position;
    texcoord=vec3(uv,layer);
    light=baked;
    color=tint;
}"#;
const FRAG: &str = r#"#version 330 core
in vec3 texcoord;
in vec2 light;
in vec4 color;
in vec3 local;
uniform sampler2DArray tiles;
uniform sampler2D irradiance;
uniform sampler2D shadows;
out vec4 finalColor;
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
        vec3 brightness=vec3(color.a);
        if(light.x>0.){
            vec3 bounce=texture(irradiance,light).rgb;
            float sun=texture(shadows,light).r;
            brightness=sqrt(vec3(0.10)+min(bounce,vec3(2.))*0.84+vec3(0.94,0.84,0.71)*color.a*sun);
        }
        rgb*=surface.rgb*brightness;
    }
    float haze=smoothstep(500.,4700.,1./gl_FragCoord.w)*0.43;
    finalColor=vec4(mix(rgb,vec3(0.91,0.87,0.80),haze),1.);
}"#;

pub struct Renderer {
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
            let program = g.create_program().map_err(anyhow::Error::msg)?;
            for (kind, src) in [(gl::VERTEX_SHADER, VERT), (gl::FRAGMENT_SHADER, FRAG)] {
                let s = g.create_shader(kind).map_err(anyhow::Error::msg)?;
                g.shader_source(s, src);
                g.compile_shader(s);
                ensure!(
                    g.get_shader_compile_status(s),
                    "{}",
                    g.get_shader_info_log(s)
                );
                g.attach_shader(program, s);
                g.delete_shader(s);
            }
            g.link_program(program);
            ensure!(
                g.get_program_link_status(program),
                "{}",
                g.get_program_info_log(program)
            );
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
            for (i, name, data, format) in [
                (
                    1,
                    "irradiance",
                    world.indirect,
                    gl::COMPRESSED_RGB_BPTC_UNSIGNED_FLOAT,
                ),
                (2, "shadows", world.sun, gl::COMPRESSED_RGBA_BPTC_UNORM),
            ] {
                textures[i] = create(t, name, i as u32)?;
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
            }
            g.active_texture(gl::TEXTURE0);
            g.use_program(None);
            let err = g.get_error();
            ensure!(
                err == gl::NO_ERROR,
                "Map upload failed ({err:#x}). OpenGL 4.2 with BPTC texture compression is required."
            );
            Ok(Arc::new(Self {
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
        let cb = egui_glow::CallbackFn::new(move |_, painter| renderer.draw(painter.gl(), &view));
        ui.painter().add(egui::PaintCallback {
            rect,
            callback: Arc::new(cb),
        });
    }
    fn draw(&self, g: &gl::Context, v: &View) {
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
            g.uniform_matrix_4_f32_slice(Some(&self.matrix), false, &v.vp.to_cols_array());
            for (i, &tex) in self.textures.iter().enumerate() {
                g.active_texture(gl::TEXTURE0 + i as u32);
                g.bind_texture(
                    if i == 0 {
                        gl::TEXTURE_2D_ARRAY
                    } else {
                        gl::TEXTURE_2D
                    },
                    Some(tex),
                );
            }
            g.bind_vertex_array(Some(self.map));
            for b in visible {
                g.draw_elements(gl::TRIANGLES, b.count, gl::UNSIGNED_INT, b.start * 4)
            }
            g.disable(gl::CULL_FACE);
            g.bind_vertex_array(Some(self.people));
            g.bind_buffer(gl::ARRAY_BUFFER, Some(self.dynamic));
            g.buffer_data_u8_slice(
                gl::ARRAY_BUFFER,
                bytemuck::cast_slice(&v.dynamic),
                gl::STREAM_DRAW,
            );
            g.draw_arrays(gl::TRIANGLES, 0, v.dynamic.len() as i32);
            if v.sync_gpu {
                // Benchmark only. Don't let queued frames inflate throughput.
                g.finish();
            }
            g.bind_vertex_array(None);
            g.active_texture(gl::TEXTURE0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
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
