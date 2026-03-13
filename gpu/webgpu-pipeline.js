/**
 * Zen Video Enhancer – WebGPU Compute Pipeline
 *
 * Orchestrates the three-stage enhancement pipeline on the GPU:
 *   1. Lanczos3 upscaling
 *   2. Deblocking filter
 *   3. Adaptive sharpening
 *
 * Frames flow through GPU textures; the final result is copied back to a
 * canvas-visible context (via copyBufferToTexture → canvas).
 */

/* global browser */

(function () {
  "use strict";

  if (typeof window.ZVE === "undefined") {
    window.ZVE = {};
  }

  /**
   * @constructor
   * Manages the full WebGPU enhancement pipeline for one video element.
   */
  function WebGPUPipeline() {
    this.device = null;
    this.adapter = null;

    // Shader modules
    this.lanczosModule = null;
    this.deblockModule = null;
    this.sharpenModule = null;

    // Compute pipelines
    this.lanczosPipeline = null;
    this.deblockPipeline = null;
    this.sharpenPipeline = null;

    // Textures & buffers sized for current resolution
    this.srcTexture = null;
    this.upscaledTexture = null;
    this.deblockedTexture = null;
    this.outputTexture = null;
    this.readbackBuffer = null;

    // Uniform buffers
    this.lanczosParamsBuf = null;
    this.deblockParamsBuf = null;
    this.sharpenParamsBuf = null;

    // Current working dimensions
    this.srcWidth = 0;
    this.srcHeight = 0;
    this.dstWidth = 0;
    this.dstHeight = 0;

    this._ready = false;
  }

  /**
   * Check if WebGPU is available in this browser.
   * @returns {boolean}
   */
  WebGPUPipeline.isSupported = function () {
    return typeof navigator !== "undefined" && !!navigator.gpu;
  };

  /**
   * Load a WGSL shader file from the extension bundle.
   * @param {string} name - Shader filename (e.g. "lanczos.wgsl")
   * @returns {Promise<string>} WGSL source code
   */
  async function loadShader(name) {
    const url = browser.runtime.getURL("shaders/" + name);
    const resp = await fetch(url);
    if (!resp.ok) throw new Error("Failed to load shader: " + name);
    return resp.text();
  }

  /**
   * Initialise the WebGPU device and compile shaders.
   * Call once; subsequent calls are no-ops if already initialised.
   * @returns {Promise<boolean>} true if successful
   */
  WebGPUPipeline.prototype.init = async function () {
    if (this._ready) return true;

    if (!WebGPUPipeline.isSupported()) {
      console.warn("[ZVE WebGPU] WebGPU not available");
      return false;
    }

    try {
      this.adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
      if (!this.adapter) {
        console.warn("[ZVE WebGPU] No suitable adapter found");
        return false;
      }

      this.device = await this.adapter.requestDevice({
        requiredLimits: {
          maxStorageBufferBindingSize: this.adapter.limits.maxStorageBufferBindingSize,
          maxBufferSize: this.adapter.limits.maxBufferSize,
        },
      });

      this.device.lost.then(function (info) {
        console.error("[ZVE WebGPU] Device lost:", info.message);
        this._ready = false;
      }.bind(this));

      // Load and compile all three shaders in parallel
      var shaderSources = await Promise.all([
        loadShader("lanczos.wgsl"),
        loadShader("deblock.wgsl"),
        loadShader("sharpen.wgsl"),
      ]);

      this.lanczosModule = this.device.createShaderModule({ code: shaderSources[0] });
      this.deblockModule = this.device.createShaderModule({ code: shaderSources[1] });
      this.sharpenModule = this.device.createShaderModule({ code: shaderSources[2] });

      // Create compute pipelines
      this.lanczosPipeline = this.device.createComputePipeline({
        layout: "auto",
        compute: { module: this.lanczosModule, entryPoint: "main" },
      });

      this.deblockPipeline = this.device.createComputePipeline({
        layout: "auto",
        compute: { module: this.deblockModule, entryPoint: "main" },
      });

      this.sharpenPipeline = this.device.createComputePipeline({
        layout: "auto",
        compute: { module: this.sharpenModule, entryPoint: "main" },
      });

      this._ready = true;
      console.log("[ZVE WebGPU] Pipeline initialised successfully");
      return true;
    } catch (err) {
      console.error("[ZVE WebGPU] Initialisation failed:", err);
      this._ready = false;
      return false;
    }
  };

  /**
   * (Re-)allocate GPU textures and uniform buffers for the given dimensions.
   * @param {number} srcW - Source video width
   * @param {number} srcH - Source video height
   * @param {number} scale - Scale factor (e.g. 1.5 or 2.0)
   */
  WebGPUPipeline.prototype.resize = function (srcW, srcH, scale) {
    var dstW = Math.round(srcW * scale);
    var dstH = Math.round(srcH * scale);

    if (this.srcWidth === srcW && this.srcHeight === srcH && this.dstWidth === dstW && this.dstHeight === dstH) {
      return; // already the right size
    }

    this.srcWidth = srcW;
    this.srcHeight = srcH;
    this.dstWidth = dstW;
    this.dstHeight = dstH;

    // Destroy old textures
    if (this.srcTexture) this.srcTexture.destroy();
    if (this.upscaledTexture) this.upscaledTexture.destroy();
    if (this.deblockedTexture) this.deblockedTexture.destroy();
    if (this.outputTexture) this.outputTexture.destroy();
    if (this.readbackBuffer) this.readbackBuffer.destroy();

    var dev = this.device;

    // Source texture (copy-dst so we can upload frames)
    this.srcTexture = dev.createTexture({
      size: [srcW, srcH],
      format: "rgba8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });

    // Upscaled texture (output of lanczos, input to deblock)
    this.upscaledTexture = dev.createTexture({
      size: [dstW, dstH],
      format: "rgba8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
    });

    // Deblocked texture (output of deblock, input to sharpen)
    this.deblockedTexture = dev.createTexture({
      size: [dstW, dstH],
      format: "rgba8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
    });

    // Final output texture (output of sharpen, read back to CPU)
    this.outputTexture = dev.createTexture({
      size: [dstW, dstH],
      format: "rgba8unorm",
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC,
    });

    // Readback buffer – RGBA8 = 4 bytes per pixel, aligned to 256 bytes per row
    var bytesPerRow = Math.ceil((dstW * 4) / 256) * 256;
    this.readbackBuffer = dev.createBuffer({
      size: bytesPerRow * dstH,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    this._bytesPerRow = bytesPerRow;

    // Uniform buffers (each is 16 bytes = 4 × u32)
    this.lanczosParamsBuf = dev.createBuffer({
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    dev.queue.writeBuffer(this.lanczosParamsBuf, 0, new Uint32Array([srcW, srcH, dstW, dstH]));

    this.deblockParamsBuf = dev.createBuffer({
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    // width, height, strength (as float bits), padding
    var dbArr = new ArrayBuffer(16);
    new Uint32Array(dbArr, 0, 2).set([dstW, dstH]);
    new Float32Array(dbArr, 8, 1)[0] = 0.5; // default strength
    new Uint32Array(dbArr, 12, 1)[0] = 0;
    dev.queue.writeBuffer(this.deblockParamsBuf, 0, dbArr);

    this.sharpenParamsBuf = dev.createBuffer({
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    var shArr = new ArrayBuffer(16);
    new Uint32Array(shArr, 0, 2).set([dstW, dstH]);
    new Float32Array(shArr, 8, 1)[0] = 0.6; // strength
    new Float32Array(shArr, 12, 1)[0] = 4.0; // radius
    dev.queue.writeBuffer(this.sharpenParamsBuf, 0, shArr);
  };

  /**
   * Update the deblock and sharpen parameters without reallocating textures.
   * @param {number} deblockStrength - 0.0 to 1.0
   * @param {number} sharpenStrength - 0.0 to 2.0
   */
  WebGPUPipeline.prototype.setParams = function (deblockStrength, sharpenStrength) {
    if (!this.device || !this.deblockParamsBuf) return;

    var dbArr = new ArrayBuffer(16);
    new Uint32Array(dbArr, 0, 2).set([this.dstWidth, this.dstHeight]);
    new Float32Array(dbArr, 8, 1)[0] = deblockStrength;
    new Uint32Array(dbArr, 12, 1)[0] = 0;
    this.device.queue.writeBuffer(this.deblockParamsBuf, 0, dbArr);

    var shArr = new ArrayBuffer(16);
    new Uint32Array(shArr, 0, 2).set([this.dstWidth, this.dstHeight]);
    new Float32Array(shArr, 8, 1)[0] = sharpenStrength;
    new Float32Array(shArr, 12, 1)[0] = 4.0;
    this.device.queue.writeBuffer(this.sharpenParamsBuf, 0, shArr);
  };

  /**
   * Process a single video frame through the full pipeline.
   *
   * @param {ImageBitmap} frameBitmap - Current video frame as an ImageBitmap
   * @returns {Promise<{data: Uint8ClampedArray, width: number, height: number}|null>}
   */
  WebGPUPipeline.prototype.processFrame = async function (frameBitmap) {
    if (!this._ready || !this.device) return null;

    var dev = this.device;

    // Upload frame bitmap to source texture
    dev.queue.copyExternalImageToTexture(
      { source: frameBitmap },
      { texture: this.srcTexture },
      [frameBitmap.width, frameBitmap.height]
    );

    var encoder = dev.createCommandEncoder();
    var wgX, wgY;

    // --- Stage 1: Lanczos upscale ---
    var lanczosBindGroup = dev.createBindGroup({
      layout: this.lanczosPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.srcTexture.createView() },
        { binding: 1, resource: this.upscaledTexture.createView() },
        { binding: 2, resource: { buffer: this.lanczosParamsBuf } },
      ],
    });

    var lanczosPass = encoder.beginComputePass();
    lanczosPass.setPipeline(this.lanczosPipeline);
    lanczosPass.setBindGroup(0, lanczosBindGroup);
    wgX = Math.ceil(this.dstWidth / 16);
    wgY = Math.ceil(this.dstHeight / 16);
    lanczosPass.dispatchWorkgroups(wgX, wgY);
    lanczosPass.end();

    // --- Stage 2: Deblock ---
    var deblockBindGroup = dev.createBindGroup({
      layout: this.deblockPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.upscaledTexture.createView() },
        { binding: 1, resource: this.deblockedTexture.createView() },
        { binding: 2, resource: { buffer: this.deblockParamsBuf } },
      ],
    });

    var deblockPass = encoder.beginComputePass();
    deblockPass.setPipeline(this.deblockPipeline);
    deblockPass.setBindGroup(0, deblockBindGroup);
    deblockPass.dispatchWorkgroups(wgX, wgY);
    deblockPass.end();

    // --- Stage 3: Sharpen ---
    var sharpenBindGroup = dev.createBindGroup({
      layout: this.sharpenPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.deblockedTexture.createView() },
        { binding: 1, resource: this.outputTexture.createView() },
        { binding: 2, resource: { buffer: this.sharpenParamsBuf } },
      ],
    });

    var sharpenPass = encoder.beginComputePass();
    sharpenPass.setPipeline(this.sharpenPipeline);
    sharpenPass.setBindGroup(0, sharpenBindGroup);
    sharpenPass.dispatchWorkgroups(wgX, wgY);
    sharpenPass.end();

    // --- Copy output to readback buffer ---
    encoder.copyTextureToBuffer(
      { texture: this.outputTexture },
      { buffer: this.readbackBuffer, bytesPerRow: this._bytesPerRow, rowsPerImage: this.dstHeight },
      [this.dstWidth, this.dstHeight]
    );

    dev.queue.submit([encoder.finish()]);

    // Map the readback buffer to CPU
    await this.readbackBuffer.mapAsync(GPUMapMode.READ);
    var rawData = this.readbackBuffer.getMappedRange();

    // Copy the data (strip per-row padding)
    var rowBytes = this.dstWidth * 4;
    var output = new Uint8ClampedArray(rowBytes * this.dstHeight);
    var src = new Uint8Array(rawData);
    for (var row = 0; row < this.dstHeight; row++) {
      output.set(
        src.subarray(row * this._bytesPerRow, row * this._bytesPerRow + rowBytes),
        row * rowBytes
      );
    }

    this.readbackBuffer.unmap();

    return { data: output, width: this.dstWidth, height: this.dstHeight };
  };

  /**
   * Release all GPU resources.
   */
  WebGPUPipeline.prototype.destroy = function () {
    this._ready = false;
    if (this.srcTexture) { this.srcTexture.destroy(); this.srcTexture = null; }
    if (this.upscaledTexture) { this.upscaledTexture.destroy(); this.upscaledTexture = null; }
    if (this.deblockedTexture) { this.deblockedTexture.destroy(); this.deblockedTexture = null; }
    if (this.outputTexture) { this.outputTexture.destroy(); this.outputTexture = null; }
    if (this.readbackBuffer) { this.readbackBuffer.destroy(); this.readbackBuffer = null; }
    if (this.lanczosParamsBuf) { this.lanczosParamsBuf.destroy(); this.lanczosParamsBuf = null; }
    if (this.deblockParamsBuf) { this.deblockParamsBuf.destroy(); this.deblockParamsBuf = null; }
    if (this.sharpenParamsBuf) { this.sharpenParamsBuf.destroy(); this.sharpenParamsBuf = null; }
    if (this.device) { this.device.destroy(); this.device = null; }
  };

  window.ZVE.WebGPUPipeline = WebGPUPipeline;
})();
