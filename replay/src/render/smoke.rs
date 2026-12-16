use super::{HasContext, Mat4, Result, SUN, View, gl, link};
use crate::smoke::{Material, SIZE};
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

struct Cache {
    size: [i32; 2],
    field: Option<std::sync::Arc<[u8]>>,
}
pub(super) struct Pass {
    program: gl::Program,
    vao: gl::VertexArray,
    depth: gl::Texture,
    noise: gl::Texture,
    field: gl::Texture,
    cache: Mutex<Cache>,
    u: [gl::UniformLocation; 12],
}

impl Pass {
    pub(super) unsafe fn new(g: &gl::Context, mat: Material) -> Result<Self> {
        unsafe {
            let program = link(g, SMOKE_VERT, include_str!("smoke.frag"))?;
            g.use_program(Some(program));
            for (name, value) in [
                ("lighting", mat.lighting),
                ("scales", mat.scales),
                ("motion", mat.motion),
            ] {
                g.uniform_4_f32_slice(g.get_uniform_location(program, name).as_ref(), &value);
            }
            g.uniform_3_f32_slice(
                g.get_uniform_location(program, "sun").as_ref(),
                &SUN.to_array(),
            );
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
                gl::R8 as i32,
                SIZE.x,
                SIZE.y,
                SIZE.z,
                0,
                gl::RED,
                gl::UNSIGNED_BYTE,
                None,
            );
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
            ]
            .map(|n| g.get_uniform_location(program, n).unwrap());
            Ok(Self {
                program,
                vao,
                depth,
                noise,
                field,
                u,
                cache: Mutex::new(Cache {
                    size: [0, 0],
                    field: None,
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
            // Snapshot opaque depth before drawing any smoke. Testing only
            // the bounding box makes smoke show through walls and players.
            g.active_texture(gl::TEXTURE7);
            g.bind_texture(gl::TEXTURE_2D, Some(self.depth));
            if cache.size != [w, h] {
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
            g.active_texture(gl::TEXTURE8);
            g.bind_texture(gl::TEXTURE_3D, Some(self.noise));
            g.active_texture(gl::TEXTURE9);
            g.bind_texture(gl::TEXTURE_3D, Some(self.field));
            g.use_program(Some(self.program));
            g.bind_vertex_array(Some(self.vao));
            let u = &self.u;
            g.uniform_matrix_4_f32_slice(Some(&u[0]), false, &v.vp.to_cols_array());
            g.uniform_matrix_4_f32_slice(Some(&u[9]), false, &light.to_cols_array());
            g.uniform_3_f32_slice(Some(&u[3]), &v.eye.to_array());
            g.uniform_2_i32(Some(&u[10]), x, y);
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
                        gl::RED,
                        gl::UNSIGNED_BYTE,
                        gl::PixelUnpackData::Slice(&m.field),
                    );
                    g.pixel_store_i32(gl::UNPACK_ALIGNMENT, 4);
                    cache.field = Some(m.field.clone());
                }
                g.uniform_3_f32_slice(Some(&u[1]), &m.center.to_array());
                g.uniform_4_f32(Some(&u[4]), m.age, m.spread, m.fade, m.seed);
                g.uniform_1_f32(Some(&u[11]), if m.ct { 1. } else { 0. });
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
            g.cull_face(gl::BACK);
            g.depth_mask(true);
            g.enable(gl::DEPTH_TEST);
            g.disable(gl::BLEND);
            g.active_texture(gl::TEXTURE0);
        }
    }
}
