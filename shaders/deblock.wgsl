// Deblocking Filter Compute Shader
// Removes DCT-domain compression artifacts (blockiness) from video frames.
// Detects 8×8 block boundaries, measures the discontinuity gradient, and
// applies selective low-pass smoothing only where block artifacts are likely.

struct Params {
  width:     u32,
  height:    u32,
  strength:  f32,  // 0.0 – 1.0, controls deblocking intensity
  _padding:  u32,
}

@group(0) @binding(0) var src_tex: texture_2d<f32>;
@group(0) @binding(1) var dst_tex: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(2) var<uniform> params: Params;

const BLOCK_SIZE: i32 = 8;

// Threshold below which a gradient is considered a blocking artifact
const ARTIFACT_THRESHOLD: f32 = 0.08;
// Maximum distance (in pixels) from a block edge to apply smoothing
const SMOOTH_RADIUS: i32 = 2;

fn load_pixel(x: i32, y: i32) -> vec4<f32> {
  let cx = clamp(x, 0, i32(params.width) - 1);
  let cy = clamp(y, 0, i32(params.height) - 1);
  return textureLoad(src_tex, vec2<i32>(cx, cy), 0);
}

fn luminance(c: vec4<f32>) -> f32 {
  return dot(c.rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
}

// Measure how "blocky" a boundary is by comparing gradients across and along it
fn boundary_strength_h(x: i32, y: i32) -> f32 {
  // Pixels immediately on each side of a vertical block boundary
  let left1 = luminance(load_pixel(x - 1, y));
  let right0 = luminance(load_pixel(x, y));
  let left2 = luminance(load_pixel(x - 2, y));
  let right1 = luminance(load_pixel(x + 1, y));

  // The step across the boundary
  let cross_grad = abs(right0 - left1);
  // Interior gradients (should be smaller if blockiness is present)
  let inner_left = abs(left1 - left2);
  let inner_right = abs(right1 - right0);

  // Artifact signature: large cross-boundary step with small interior gradients
  let interior_avg = (inner_left + inner_right) * 0.5;
  if cross_grad > ARTIFACT_THRESHOLD && cross_grad > interior_avg * 2.0 {
    // Return a normalized strength clamped to [0,1]
    return clamp((cross_grad - interior_avg) / (cross_grad + 0.001), 0.0, 1.0);
  }
  return 0.0;
}

fn boundary_strength_v(x: i32, y: i32) -> f32 {
  let top1 = luminance(load_pixel(x, y - 1));
  let bot0 = luminance(load_pixel(x, y));
  let top2 = luminance(load_pixel(x, y - 2));
  let bot1 = luminance(load_pixel(x, y + 1));

  let cross_grad = abs(bot0 - top1);
  let inner_top = abs(top1 - top2);
  let inner_bot = abs(bot1 - bot0);
  let interior_avg = (inner_top + inner_bot) * 0.5;

  if cross_grad > ARTIFACT_THRESHOLD && cross_grad > interior_avg * 2.0 {
    return clamp((cross_grad - interior_avg) / (cross_grad + 0.001), 0.0, 1.0);
  }
  return 0.0;
}

@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let px = i32(gid.x);
  let py = i32(gid.y);

  if gid.x >= params.width || gid.y >= params.height {
    return;
  }

  let original = load_pixel(px, py);

  // Determine proximity to block boundaries
  let mod_x = px % BLOCK_SIZE;
  let mod_y = py % BLOCK_SIZE;

  // Distance to nearest vertical block boundary (x direction)
  var dist_to_v_boundary: i32 = min(mod_x, BLOCK_SIZE - mod_x);
  // Distance to nearest horizontal block boundary (y direction)
  var dist_to_h_boundary: i32 = min(mod_y, BLOCK_SIZE - mod_y);

  // Only process pixels near a boundary
  if dist_to_v_boundary > SMOOTH_RADIUS && dist_to_h_boundary > SMOOTH_RADIUS {
    textureStore(dst_tex, vec2<i32>(px, py), original);
    return;
  }

  var smoothed = vec4<f32>(0.0);
  var total_weight: f32 = 0.0;
  var blend_factor: f32 = 0.0;

  // Check and smooth near vertical block boundaries
  if dist_to_v_boundary <= SMOOTH_RADIUS {
    // Find the nearest vertical boundary x-coordinate
    let boundary_x = select(
      px - mod_x + BLOCK_SIZE,
      px - mod_x,
      mod_x <= BLOCK_SIZE / 2
    );

    let bs = boundary_strength_h(boundary_x, py);
    if bs > 0.0 {
      // Apply horizontal smoothing kernel across the boundary
      let fade = 1.0 - f32(dist_to_v_boundary) / f32(SMOOTH_RADIUS + 1);
      let local_strength = bs * fade * params.strength;
      blend_factor = max(blend_factor, local_strength);

      for (var dx: i32 = -SMOOTH_RADIUS; dx <= SMOOTH_RADIUS; dx = dx + 1) {
        let w = 1.0 - f32(abs(dx)) / f32(SMOOTH_RADIUS + 1);
        smoothed = smoothed + load_pixel(px + dx, py) * w;
        total_weight = total_weight + w;
      }
    }
  }

  // Check and smooth near horizontal block boundaries
  if dist_to_h_boundary <= SMOOTH_RADIUS {
    let boundary_y = select(
      py - mod_y + BLOCK_SIZE,
      py - mod_y,
      mod_y <= BLOCK_SIZE / 2
    );

    let bs = boundary_strength_v(px, boundary_y);
    if bs > 0.0 {
      let fade = 1.0 - f32(dist_to_h_boundary) / f32(SMOOTH_RADIUS + 1);
      let local_strength = bs * fade * params.strength;
      blend_factor = max(blend_factor, local_strength);

      for (var dy: i32 = -SMOOTH_RADIUS; dy <= SMOOTH_RADIUS; dy = dy + 1) {
        let w = 1.0 - f32(abs(dy)) / f32(SMOOTH_RADIUS + 1);
        smoothed = smoothed + load_pixel(px, py + dy) * w;
        total_weight = total_weight + w;
      }
    }
  }

  var result: vec4<f32>;
  if total_weight > 0.0 && blend_factor > 0.0 {
    smoothed = smoothed / total_weight;
    blend_factor = clamp(blend_factor, 0.0, 1.0);
    result = mix(original, smoothed, blend_factor);
    result.a = original.a;
  } else {
    result = original;
  }

  result = clamp(result, vec4<f32>(0.0), vec4<f32>(1.0));
  textureStore(dst_tex, vec2<i32>(px, py), result);
}
