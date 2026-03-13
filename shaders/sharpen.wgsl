// Adaptive Sharpening Compute Shader
// Applies unsharp mask with edge-aware adaptation:
//   1. Compute a Gaussian-blurred version (5×5 kernel)
//   2. Extract detail signal (original − blurred)
//   3. Detect edges via Sobel gradient magnitude
//   4. Modulate sharpening: boost detail in smooth/textured areas,
//      reduce near strong edges to prevent halo artifacts

struct Params {
  width:    u32,
  height:   u32,
  strength: f32,   // Overall sharpening strength (0.0 – 2.0 typical)
  radius:   f32,   // Edge protection radius (higher = more protection)
}

@group(0) @binding(0) var src_tex: texture_2d<f32>;
@group(0) @binding(1) var dst_tex: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(2) var<uniform> params: Params;

fn load_pixel(x: i32, y: i32) -> vec4<f32> {
  let cx = clamp(x, 0, i32(params.width) - 1);
  let cy = clamp(y, 0, i32(params.height) - 1);
  return textureLoad(src_tex, vec2<i32>(cx, cy), 0);
}

fn luminance(c: vec3<f32>) -> f32 {
  return dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
}

// 5×5 Gaussian blur (σ ≈ 1.0)
fn gaussian_blur(x: i32, y: i32) -> vec4<f32> {
  // Kernel weights for σ ≈ 1.0, normalized (sum = 1.0)
  // Row 0: 1  4  7  4  1
  // Row 1: 4 16 26 16  4
  // Row 2: 7 26 41 26  7
  // Row 3: 4 16 26 16  4
  // Row 4: 1  4  7  4  1
  // Total = 273

  let w00 = 1.0 / 273.0; let w01 = 4.0 / 273.0; let w02 = 7.0 / 273.0;
  let w10 = 4.0 / 273.0; let w11 = 16.0 / 273.0; let w12 = 26.0 / 273.0;
  let w20 = 7.0 / 273.0; let w21 = 26.0 / 273.0; let w22 = 41.0 / 273.0;

  var result = vec4<f32>(0.0);

  result = result + load_pixel(x - 2, y - 2) * w00;
  result = result + load_pixel(x - 1, y - 2) * w01;
  result = result + load_pixel(x,     y - 2) * w02;
  result = result + load_pixel(x + 1, y - 2) * w01;
  result = result + load_pixel(x + 2, y - 2) * w00;

  result = result + load_pixel(x - 2, y - 1) * w10;
  result = result + load_pixel(x - 1, y - 1) * w11;
  result = result + load_pixel(x,     y - 1) * w12;
  result = result + load_pixel(x + 1, y - 1) * w11;
  result = result + load_pixel(x + 2, y - 1) * w10;

  result = result + load_pixel(x - 2, y)     * w20;
  result = result + load_pixel(x - 1, y)     * w21;
  result = result + load_pixel(x,     y)     * w22;
  result = result + load_pixel(x + 1, y)     * w21;
  result = result + load_pixel(x + 2, y)     * w20;

  result = result + load_pixel(x - 2, y + 1) * w10;
  result = result + load_pixel(x - 1, y + 1) * w11;
  result = result + load_pixel(x,     y + 1) * w12;
  result = result + load_pixel(x + 1, y + 1) * w11;
  result = result + load_pixel(x + 2, y + 1) * w10;

  result = result + load_pixel(x - 2, y + 2) * w00;
  result = result + load_pixel(x - 1, y + 2) * w01;
  result = result + load_pixel(x,     y + 2) * w02;
  result = result + load_pixel(x + 1, y + 2) * w01;
  result = result + load_pixel(x + 2, y + 2) * w00;

  return result;
}

// Sobel edge detection – returns gradient magnitude
fn sobel_magnitude(x: i32, y: i32) -> f32 {
  let tl = luminance(load_pixel(x - 1, y - 1).rgb);
  let tc = luminance(load_pixel(x,     y - 1).rgb);
  let tr = luminance(load_pixel(x + 1, y - 1).rgb);
  let ml = luminance(load_pixel(x - 1, y).rgb);
  let mr = luminance(load_pixel(x + 1, y).rgb);
  let bl = luminance(load_pixel(x - 1, y + 1).rgb);
  let bc = luminance(load_pixel(x,     y + 1).rgb);
  let br = luminance(load_pixel(x + 1, y + 1).rgb);

  // Sobel X: [-1 0 1; -2 0 2; -1 0 1]
  let gx = -tl + tr - 2.0 * ml + 2.0 * mr - bl + br;
  // Sobel Y: [-1 -2 -1; 0 0 0; 1 2 1]
  let gy = -tl - 2.0 * tc - tr + bl + 2.0 * bc + br;

  return sqrt(gx * gx + gy * gy);
}

@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let px = i32(gid.x);
  let py = i32(gid.y);

  if gid.x >= params.width || gid.y >= params.height {
    return;
  }

  let original = load_pixel(px, py);
  let blurred = gaussian_blur(px, py);

  // Detail signal (high-frequency content)
  let detail = original - blurred;

  // Edge strength via Sobel
  let edge = sobel_magnitude(px, py);

  // Adaptive mask: reduce sharpening near strong edges to prevent halos.
  // edge_factor → 1.0 in smooth areas, → 0.0 on hard edges.
  let edge_factor = 1.0 - clamp(edge * params.radius, 0.0, 1.0);

  // Also attenuate in very flat areas (noise prevention)
  let detail_lum = abs(luminance(detail.rgb));
  let noise_gate = smoothstep(0.002, 0.01, detail_lum);

  let adaptive_strength = params.strength * edge_factor * noise_gate;

  var result = original + detail * adaptive_strength;
  result.a = original.a;
  result = clamp(result, vec4<f32>(0.0), vec4<f32>(1.0));

  textureStore(dst_tex, vec2<i32>(px, py), result);
}
