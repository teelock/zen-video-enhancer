/**
 * Zen Video Enhancer – WebGL2 Fallback Pipeline
 *
 * When WebGPU is unavailable, this module provides the same three-stage
 * enhancement pipeline (upscale → deblock → sharpen) using WebGL2 fragment
 * shaders rendered via fullscreen quads and framebuffer objects.
 */

(function () {
  "use strict";

  if (typeof window.ZVE === "undefined") {
    window.ZVE = {};
  }

  // ── GLSL Shader Sources ──────────────────────────────────────────────

  var VERTEX_SRC = "#version 300 es\n" +
    "in vec2 a_position;\n" +
    "out vec2 v_uv;\n" +
    "void main() {\n" +
    "  v_uv = a_position * 0.5 + 0.5;\n" +
    "  gl_Position = vec4(a_position, 0.0, 1.0);\n" +
    "}\n";

  var LANCZOS_FRAG = "#version 300 es\n" +
    "precision highp float;\n" +
    "in vec2 v_uv;\n" +
    "out vec4 fragColor;\n" +
    "uniform sampler2D u_src;\n" +
    "uniform vec2 u_srcSize;\n" +
    "uniform vec2 u_dstSize;\n" +
    "\n" +
    "const float PI = 3.14159265358979;\n" +
    "const float A  = 3.0;\n" +
    "\n" +
    "float sinc(float x) {\n" +
    "  if (abs(x) < 1.0e-7) return 1.0;\n" +
    "  float px = PI * x;\n" +
    "  return sin(px) / px;\n" +
    "}\n" +
    "float lanczos(float x) {\n" +
    "  if (abs(x) >= A) return 0.0;\n" +
    "  return sinc(x) * sinc(x / A);\n" +
    "}\n" +
    "\n" +
    "void main() {\n" +
    "  vec2 srcCoord = v_uv * u_srcSize - 0.5;\n" +
    "  ivec2 center = ivec2(floor(srcCoord));\n" +
    "  vec4 color = vec4(0.0);\n" +
    "  float wSum = 0.0;\n" +
    "  for (int dy = -2; dy <= 3; dy++) {\n" +
    "    float wy = lanczos(srcCoord.y - float(center.y + dy));\n" +
    "    if (wy == 0.0) continue;\n" +
    "    for (int dx = -2; dx <= 3; dx++) {\n" +
    "      float wx = lanczos(srcCoord.x - float(center.x + dx));\n" +
    "      if (wx == 0.0) continue;\n" +
    "      float w = wx * wy;\n" +
    "      ivec2 tc = clamp(center + ivec2(dx, dy), ivec2(0), ivec2(u_srcSize) - 1);\n" +
    "      vec4 s = texelFetch(u_src, tc, 0);\n" +
    "      color += s * w;\n" +
    "      wSum += w;\n" +
    "    }\n" +
    "  }\n" +
    "  fragColor = clamp(color / max(wSum, 1e-6), 0.0, 1.0);\n" +
    "}\n";

  var DEBLOCK_FRAG = "#version 300 es\n" +
    "precision highp float;\n" +
    "in vec2 v_uv;\n" +
    "out vec4 fragColor;\n" +
    "uniform sampler2D u_src;\n" +
    "uniform vec2 u_size;\n" +
    "uniform float u_strength;\n" +
    "\n" +
    "const int BLOCK = 8;\n" +
    "const float THRESHOLD = 0.08;\n" +
    "const int RADIUS = 2;\n" +
    "\n" +
    "float lum(vec4 c) { return dot(c.rgb, vec3(0.2126, 0.7152, 0.0722)); }\n" +
    "\n" +
    "vec4 px(int x, int y) {\n" +
    "  return texelFetch(u_src, clamp(ivec2(x, y), ivec2(0), ivec2(u_size) - 1), 0);\n" +
    "}\n" +
    "\n" +
    "float bsH(int bx, int y) {\n" +
    "  float l1 = lum(px(bx-1,y)), r0 = lum(px(bx,y));\n" +
    "  float l2 = lum(px(bx-2,y)), r1 = lum(px(bx+1,y));\n" +
    "  float cg = abs(r0-l1), ia = (abs(l1-l2)+abs(r1-r0))*0.5;\n" +
    "  return (cg > THRESHOLD && cg > ia*2.0) ? clamp((cg-ia)/(cg+0.001), 0.0, 1.0) : 0.0;\n" +
    "}\n" +
    "float bsV(int x, int by) {\n" +
    "  float t1 = lum(px(x,by-1)), b0 = lum(px(x,by));\n" +
    "  float t2 = lum(px(x,by-2)), b1 = lum(px(x,by+1));\n" +
    "  float cg = abs(b0-t1), ia = (abs(t1-t2)+abs(b1-b0))*0.5;\n" +
    "  return (cg > THRESHOLD && cg > ia*2.0) ? clamp((cg-ia)/(cg+0.001), 0.0, 1.0) : 0.0;\n" +
    "}\n" +
    "\n" +
    "void main() {\n" +
    "  ivec2 p = ivec2(v_uv * u_size);\n" +
    "  vec4 orig = px(p.x, p.y);\n" +
    "  int mx = p.x % BLOCK, my = p.y % BLOCK;\n" +
    "  int dvb = min(mx, BLOCK-mx), dhb = min(my, BLOCK-my);\n" +
    "  if (dvb > RADIUS && dhb > RADIUS) { fragColor = orig; return; }\n" +
    "  vec4 sm = vec4(0.0); float tw = 0.0; float bf = 0.0;\n" +
    "  if (dvb <= RADIUS) {\n" +
    "    int bx = (mx <= BLOCK/2) ? p.x - mx : p.x - mx + BLOCK;\n" +
    "    float bs = bsH(bx, p.y);\n" +
    "    if (bs > 0.0) {\n" +
    "      float fade = 1.0 - float(dvb)/float(RADIUS+1);\n" +
    "      bf = max(bf, bs * fade * u_strength);\n" +
    "      for (int dx = -RADIUS; dx <= RADIUS; dx++) {\n" +
    "        float w = 1.0 - float(abs(dx))/float(RADIUS+1);\n" +
    "        sm += px(p.x+dx, p.y) * w; tw += w;\n" +
    "      }\n" +
    "    }\n" +
    "  }\n" +
    "  if (dhb <= RADIUS) {\n" +
    "    int by = (my <= BLOCK/2) ? p.y - my : p.y - my + BLOCK;\n" +
    "    float bs = bsV(p.x, by);\n" +
    "    if (bs > 0.0) {\n" +
    "      float fade = 1.0 - float(dhb)/float(RADIUS+1);\n" +
    "      bf = max(bf, bs * fade * u_strength);\n" +
    "      for (int dy = -RADIUS; dy <= RADIUS; dy++) {\n" +
    "        float w = 1.0 - float(abs(dy))/float(RADIUS+1);\n" +
    "        sm += px(p.x, p.y+dy) * w; tw += w;\n" +
    "      }\n" +
    "    }\n" +
    "  }\n" +
    "  if (tw > 0.0 && bf > 0.0) {\n" +
    "    sm /= tw; bf = clamp(bf, 0.0, 1.0);\n" +
    "    vec4 r = mix(orig, sm, bf); r.a = orig.a;\n" +
    "    fragColor = clamp(r, 0.0, 1.0);\n" +
    "  } else { fragColor = orig; }\n" +
    "}\n";

  var SHARPEN_FRAG = "#version 300 es\n" +
    "precision highp float;\n" +
    "in vec2 v_uv;\n" +
    "out vec4 fragColor;\n" +
    "uniform sampler2D u_src;\n" +
    "uniform vec2 u_size;\n" +
    "uniform float u_strength;\n" +
    "uniform float u_radius;\n" +
    "\n" +
    "float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }\n" +
    "vec4 px(int x, int y) {\n" +
    "  return texelFetch(u_src, clamp(ivec2(x,y), ivec2(0), ivec2(u_size)-1), 0);\n" +
    "}\n" +
    "\n" +
    "vec4 gaussBlur(int cx, int cy) {\n" +
    "  float k[25] = float[25](\n" +
    "    1.0,4.0,7.0,4.0,1.0, 4.0,16.0,26.0,16.0,4.0,\n" +
    "    7.0,26.0,41.0,26.0,7.0, 4.0,16.0,26.0,16.0,4.0,\n" +
    "    1.0,4.0,7.0,4.0,1.0);\n" +
    "  vec4 s = vec4(0.0);\n" +
    "  for (int dy = -2; dy <= 2; dy++)\n" +
    "    for (int dx = -2; dx <= 2; dx++)\n" +
    "      s += px(cx+dx, cy+dy) * k[(dy+2)*5+(dx+2)];\n" +
    "  return s / 273.0;\n" +
    "}\n" +
    "\n" +
    "float sobelMag(int cx, int cy) {\n" +
    "  float tl=lum(px(cx-1,cy-1).rgb),tc=lum(px(cx,cy-1).rgb),tr=lum(px(cx+1,cy-1).rgb);\n" +
    "  float ml=lum(px(cx-1,cy).rgb),mr=lum(px(cx+1,cy).rgb);\n" +
    "  float bl=lum(px(cx-1,cy+1).rgb),bc=lum(px(cx,cy+1).rgb),br=lum(px(cx+1,cy+1).rgb);\n" +
    "  float gx = -tl+tr-2.0*ml+2.0*mr-bl+br;\n" +
    "  float gy = -tl-2.0*tc-tr+bl+2.0*bc+br;\n" +
    "  return sqrt(gx*gx+gy*gy);\n" +
    "}\n" +
    "\n" +
    "void main() {\n" +
    "  ivec2 p = ivec2(v_uv * u_size);\n" +
    "  vec4 orig = px(p.x, p.y);\n" +
    "  vec4 blur = gaussBlur(p.x, p.y);\n" +
    "  vec4 detail = orig - blur;\n" +
    "  float edge = sobelMag(p.x, p.y);\n" +
    "  float ef = 1.0 - clamp(edge * u_radius, 0.0, 1.0);\n" +
    "  float dl = abs(lum(detail.rgb));\n" +
    "  float ng = smoothstep(0.002, 0.01, dl);\n" +
    "  float as = u_strength * ef * ng;\n" +
    "  vec4 r = orig + detail * as; r.a = orig.a;\n" +
    "  fragColor = clamp(r, 0.0, 1.0);\n" +
    "}\n";

  // ── Helpers ───────────────────────────────────────────────────────────

  function compileShader(gl, type, src) {
    var shader = gl.createShader(type);
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.error("[ZVE WebGL] Shader compile:", gl.getShaderInfoLog(shader));
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  function createProgram(gl, vsSrc, fsSrc) {
    var vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
    var fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) return null;
    var prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.error("[ZVE WebGL] Link:", gl.getProgramInfoLog(prog));
      gl.deleteProgram(prog);
      return null;
    }
    // Detach and delete individual shaders after linking
    gl.detachShader(prog, vs);
    gl.detachShader(prog, fs);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return prog;
  }

  function createFBO(gl, width, height) {
    var tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    var fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    return { texture: tex, framebuffer: fbo, width: width, height: height };
  }

  // ── WebGLFallback Constructor ─────────────────────────────────────────

  function WebGLFallback() {
    this.canvas = null;
    this.gl = null;
    this.quadVAO = null;

    // Programs
    this.lanczosProg = null;
    this.deblockProg = null;
    this.sharpenProg = null;

    // FBOs
    this.srcTexture = null;
    this.upscaledFBO = null;
    this.deblockedFBO = null;

    this.srcWidth = 0;
    this.srcHeight = 0;
    this.dstWidth = 0;
    this.dstHeight = 0;

    this._ready = false;
  }

  /**
   * Check whether WebGL2 is available.
   * @returns {boolean}
   */
  WebGLFallback.isSupported = function () {
    try {
      var c = document.createElement("canvas");
      var gl = c.getContext("webgl2");
      return !!gl;
    } catch (_) {
      return false;
    }
  };

  /**
   * Initialise the WebGL2 context and compile all programs.
   * @returns {Promise<boolean>}
   */
  WebGLFallback.prototype.init = async function () {
    if (this._ready) return true;

    try {
      this.canvas = document.createElement("canvas");
      this.canvas.style.display = "none";
      document.documentElement.appendChild(this.canvas);

      this.gl = this.canvas.getContext("webgl2", {
        alpha: false,
        antialias: false,
        premultipliedAlpha: false,
        preserveDrawingBuffer: true,
      });

      if (!this.gl) {
        console.warn("[ZVE WebGL] WebGL2 not available");
        return false;
      }

      var gl = this.gl;

      // Compile shader programs
      this.lanczosProg = createProgram(gl, VERTEX_SRC, LANCZOS_FRAG);
      this.deblockProg = createProgram(gl, VERTEX_SRC, DEBLOCK_FRAG);
      this.sharpenProg = createProgram(gl, VERTEX_SRC, SHARPEN_FRAG);

      if (!this.lanczosProg || !this.deblockProg || !this.sharpenProg) {
        console.error("[ZVE WebGL] Failed to compile one or more programs");
        return false;
      }

      // Fullscreen quad VAO
      this.quadVAO = gl.createVertexArray();
      gl.bindVertexArray(this.quadVAO);
      var quadBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      // Bind a_position for all programs at location 0
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);

      this._ready = true;
      console.log("[ZVE WebGL] Fallback pipeline initialised");
      return true;
    } catch (err) {
      console.error("[ZVE WebGL] Init failed:", err);
      return false;
    }
  };

  /**
   * (Re-)allocate textures and FBOs for the given dimensions.
   */
  WebGLFallback.prototype.resize = function (srcW, srcH, scale) {
    var dstW = Math.round(srcW * scale);
    var dstH = Math.round(srcH * scale);

    if (this.srcWidth === srcW && this.srcHeight === srcH &&
        this.dstWidth === dstW && this.dstHeight === dstH) {
      return;
    }

    this.srcWidth = srcW;
    this.srcHeight = srcH;
    this.dstWidth = dstW;
    this.dstHeight = dstH;

    var gl = this.gl;

    // Source texture (uploaded each frame)
    if (this.srcTexture) gl.deleteTexture(this.srcTexture);
    this.srcTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.srcTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, srcW, srcH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // Cleanup old FBOs
    if (this.upscaledFBO) {
      gl.deleteTexture(this.upscaledFBO.texture);
      gl.deleteFramebuffer(this.upscaledFBO.framebuffer);
    }
    if (this.deblockedFBO) {
      gl.deleteTexture(this.deblockedFBO.texture);
      gl.deleteFramebuffer(this.deblockedFBO.framebuffer);
    }

    this.upscaledFBO = createFBO(gl, dstW, dstH);
    this.deblockedFBO = createFBO(gl, dstW, dstH);

    // Canvas for final output
    this.canvas.width = dstW;
    this.canvas.height = dstH;
  };

  /**
   * Render a fullscreen quad with the given program, reading from srcTex
   * into the given FBO (or the default framebuffer if fbo is null).
   */
  WebGLFallback.prototype._renderPass = function (prog, srcTex, fbo, uniforms) {
    var gl = this.gl;

    if (fbo) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo.framebuffer);
      gl.viewport(0, 0, fbo.width, fbo.height);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.dstWidth, this.dstHeight);
    }

    gl.useProgram(prog);

    // Bind texture
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.uniform1i(gl.getUniformLocation(prog, "u_src"), 0);

    // Set additional uniforms
    if (uniforms) {
      for (var name in uniforms) {
        var loc = gl.getUniformLocation(prog, name);
        if (loc === null) continue;
        var val = uniforms[name];
        if (Array.isArray(val) && val.length === 2) {
          gl.uniform2f(loc, val[0], val[1]);
        } else if (typeof val === "number") {
          gl.uniform1f(loc, val);
        }
      }
    }

    gl.bindVertexArray(this.quadVAO);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
  };

  /**
   * Update filter parameters.
   */
  WebGLFallback.prototype.setParams = function (_deblockStrength, _sharpenStrength) {
    // Parameters are passed via uniforms at render time; store them.
    this._deblockStrength = _deblockStrength;
    this._sharpenStrength = _sharpenStrength;
  };

  /**
   * Process a single video frame through the three-stage pipeline.
   * @param {ImageBitmap} frameBitmap
   * @returns {Promise<{data: Uint8ClampedArray, width: number, height: number}|null>}
   */
  WebGLFallback.prototype.processFrame = async function (frameBitmap) {
    if (!this._ready || !this.gl) return null;

    var gl = this.gl;

    // Upload frame to source texture
    gl.bindTexture(gl.TEXTURE_2D, this.srcTexture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, frameBitmap);

    var deblockStr = this._deblockStrength != null ? this._deblockStrength : 0.5;
    var sharpenStr = this._sharpenStrength != null ? this._sharpenStrength : 0.6;

    // Stage 1: Lanczos upscale → upscaledFBO
    this._renderPass(this.lanczosProg, this.srcTexture, this.upscaledFBO, {
      u_srcSize: [this.srcWidth, this.srcHeight],
      u_dstSize: [this.dstWidth, this.dstHeight],
    });

    // Stage 2: Deblock → deblockedFBO
    this._renderPass(this.deblockProg, this.upscaledFBO.texture, this.deblockedFBO, {
      u_size: [this.dstWidth, this.dstHeight],
      u_strength: deblockStr,
    });

    // Stage 3: Sharpen → default framebuffer (canvas)
    this._renderPass(this.sharpenProg, this.deblockedFBO.texture, null, {
      u_size: [this.dstWidth, this.dstHeight],
      u_strength: sharpenStr,
      u_radius: 4.0,
    });

    // Readback from canvas
    var pixels = new Uint8Array(this.dstWidth * this.dstHeight * 4);
    gl.readPixels(0, 0, this.dstWidth, this.dstHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels);

    // WebGL reads bottom-up; flip vertically
    var rowLen = this.dstWidth * 4;
    var flipped = new Uint8ClampedArray(pixels.length);
    for (var y = 0; y < this.dstHeight; y++) {
      var srcOff = (this.dstHeight - 1 - y) * rowLen;
      var dstOff = y * rowLen;
      flipped.set(pixels.subarray(srcOff, srcOff + rowLen), dstOff);
    }

    return { data: flipped, width: this.dstWidth, height: this.dstHeight };
  };

  /**
   * Release all GL resources.
   */
  WebGLFallback.prototype.destroy = function () {
    this._ready = false;
    if (this.gl) {
      var gl = this.gl;
      if (this.lanczosProg) gl.deleteProgram(this.lanczosProg);
      if (this.deblockProg) gl.deleteProgram(this.deblockProg);
      if (this.sharpenProg) gl.deleteProgram(this.sharpenProg);
      if (this.srcTexture) gl.deleteTexture(this.srcTexture);
      if (this.upscaledFBO) {
        gl.deleteTexture(this.upscaledFBO.texture);
        gl.deleteFramebuffer(this.upscaledFBO.framebuffer);
      }
      if (this.deblockedFBO) {
        gl.deleteTexture(this.deblockedFBO.texture);
        gl.deleteFramebuffer(this.deblockedFBO.framebuffer);
      }
      var ext = gl.getExtension("WEBGL_lose_context");
      if (ext) ext.loseContext();
    }
    if (this.canvas && this.canvas.parentNode) {
      this.canvas.parentNode.removeChild(this.canvas);
    }
    this.canvas = null;
    this.gl = null;
  };

  window.ZVE.WebGLFallback = WebGLFallback;
})();
