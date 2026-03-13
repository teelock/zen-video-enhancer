// Lanczos3 Upscaling Compute Shader
// High-quality image resampling using a Lanczos kernel with a=3.
// For each output pixel, computes the corresponding source coordinate and
// samples a 6×6 neighborhood weighted by the separable Lanczos3 kernel.

struct Params {
  src_width:  u32,
  src_height: u32,
  dst_width:  u32,
  dst_height: u32,
}

@group(0) @binding(0) var src_tex: texture_2d<f32>;
@group(0) @binding(1) var dst_tex: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(2) var<uniform> params: Params;

const PI: f32 = 3.14159265358979;
const LANCZOS_A: f32 = 3.0;

fn sinc(x: f32) -> f32 {
  let ax = abs(x);
  if ax < 1.0e-7 {
    return 1.0;
  }
  let px = PI * x;
  return sin(px) / px;
}

fn lanczos_weight(x: f32) -> f32 {
  let ax = abs(x);
  if ax >= LANCZOS_A {
    return 0.0;
  }
  return sinc(x) * sinc(x / LANCZOS_A);
}

@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let ox = gid.x;
  let oy = gid.y;

  if ox >= params.dst_width || oy >= params.dst_height {
    return;
  }

  // Map output pixel center to source coordinates
  let scale_x = f32(params.src_width) / f32(params.dst_width);
  let scale_y = f32(params.src_height) / f32(params.dst_height);
  let src_x = (f32(ox) + 0.5) * scale_x - 0.5;
  let src_y = (f32(oy) + 0.5) * scale_y - 0.5;

  // Integer center of the sampling window
  let cx = i32(floor(src_x));
  let cy = i32(floor(src_y));

  var color = vec4<f32>(0.0, 0.0, 0.0, 0.0);
  var weight_sum: f32 = 0.0;

  let max_x = i32(params.src_width) - 1;
  let max_y = i32(params.src_height) - 1;

  // 6×6 tap kernel: from center-2 to center+3 covers all samples within ±3
  for (var dy: i32 = -2; dy <= 3; dy = dy + 1) {
    let py = cy + dy;
    let wy = lanczos_weight(src_y - f32(py));

    if wy == 0.0 {
      continue;
    }

    let clamped_y = clamp(py, 0, max_y);

    for (var dx: i32 = -2; dx <= 3; dx = dx + 1) {
      let px = cx + dx;
      let wx = lanczos_weight(src_x - f32(px));

      if wx == 0.0 {
        continue;
      }

      let clamped_x = clamp(px, 0, max_x);
      let w = wx * wy;
      let sample = textureLoad(src_tex, vec2<i32>(clamped_x, clamped_y), 0);

      color = color + sample * w;
      weight_sum = weight_sum + w;
    }
  }

  // Normalize and clamp
  if weight_sum > 0.0 {
    color = color / weight_sum;
  }
  color = clamp(color, vec4<f32>(0.0), vec4<f32>(1.0));

  textureStore(dst_tex, vec2<i32>(i32(ox), i32(oy)), color);
}
