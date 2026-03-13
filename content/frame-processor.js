/**
 * Zen Video Enhancer – Frame Processor
 *
 * Captures frames from a <video> element, routes them through the GPU
 * enhancement pipeline (WebGPU or WebGL2 fallback), and draws the result
 * onto the CanvasOverlay.
 *
 * Uses requestVideoFrameCallback for frame-accurate sync where available,
 * falling back to requestAnimationFrame.
 */

(function () {
  "use strict";

  if (typeof window.ZVE === "undefined") {
    window.ZVE = {};
  }

  /**
   * @constructor
   * @param {HTMLVideoElement} video
   */
  function FrameProcessor(video) {
    this.video = video;
    this.overlay = null;
    this.pipeline = null; // WebGPUPipeline or WebGLFallback
    this.backendName = "none";

    this._running = false;
    this._processing = false; // guard against overlapping frames
    this._rvfcId = null;
    this._rafId = null;

    // Performance stats
    this._frameCount = 0;
    this._fpsAccum = 0;
    this._lastFpsTime = 0;
    this.stats = {
      fps: 0,
      srcResolution: "",
      dstResolution: "",
      backend: "none",
    };

    // Settings (injected by VideoDetector)
    this._scaleFactor = 1.5;
    this._deblockStrength = 0.5;
    this._sharpenStrength = 0.6;
  }

  /**
   * Initialise the GPU backend and canvas overlay.
   * @returns {Promise<boolean>} true if ready to process frames.
   */
  FrameProcessor.prototype.init = async function () {
    // Create overlay
    this.overlay = new window.ZVE.CanvasOverlay(this.video);
    this.overlay.create();

    // Try WebGPU first, then WebGL2
    if (window.ZVE.WebGPUPipeline.isSupported()) {
      this.pipeline = new window.ZVE.WebGPUPipeline();
      var ok = await this.pipeline.init();
      if (ok) {
        this.backendName = "WebGPU";
        this.stats.backend = "WebGPU";
        console.log("[ZVE] Using WebGPU backend for", window.ZVE.VideoUtils.videoId(this.video));
        return true;
      }
      this.pipeline = null;
    }

    if (window.ZVE.WebGLFallback.isSupported()) {
      this.pipeline = new window.ZVE.WebGLFallback();
      var ok2 = await this.pipeline.init();
      if (ok2) {
        this.backendName = "WebGL2";
        this.stats.backend = "WebGL2";
        console.log("[ZVE] Using WebGL2 backend for", window.ZVE.VideoUtils.videoId(this.video));
        return true;
      }
      this.pipeline = null;
    }

    console.warn("[ZVE] No GPU backend available – enhancement disabled");
    this.overlay.destroy();
    this.overlay = null;
    return false;
  };

  /**
   * Apply settings to the processor.
   * @param {Object} settings - from ZVE.Settings
   */
  FrameProcessor.prototype.applySettings = function (settings) {
    this._scaleFactor = settings.scaleFactor || 1.5;
    this._deblockStrength = settings.deblockStrength != null ? settings.deblockStrength : 0.5;
    this._sharpenStrength = settings.sharpenStrength != null ? settings.sharpenStrength : 0.6;

    if (this.pipeline && typeof this.pipeline.setParams === "function") {
      this.pipeline.setParams(this._deblockStrength, this._sharpenStrength);
    }
  };

  /**
   * Start the frame processing loop.
   */
  FrameProcessor.prototype.start = function () {
    if (this._running) return;
    if (!this.pipeline || !this.overlay) return;

    this._running = true;
    this._lastFpsTime = performance.now();
    this._frameCount = 0;

    if (this.overlay) this.overlay.show();
    this._scheduleNext();
  };

  /**
   * Stop the frame processing loop.
   */
  FrameProcessor.prototype.stop = function () {
    this._running = false;
    if (this._rvfcId != null && this.video && typeof this.video.cancelVideoFrameCallback === "function") {
      this.video.cancelVideoFrameCallback(this._rvfcId);
      this._rvfcId = null;
    }
    if (this._rafId != null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    if (this.overlay) this.overlay.hide();
  };

  /**
   * Schedule the next frame capture using RVFC or rAF.
   */
  FrameProcessor.prototype._scheduleNext = function () {
    if (!this._running) return;

    var self = this;

    if (window.ZVE.VideoUtils.hasVideoFrameCallback(this.video)) {
      this._rvfcId = this.video.requestVideoFrameCallback(function () {
        self._onFrame();
      });
    } else {
      this._rafId = requestAnimationFrame(function () {
        self._onFrame();
      });
    }
  };

  /**
   * Handle a single frame: capture → enhance → draw.
   */
  FrameProcessor.prototype._onFrame = function () {
    if (!this._running) return;

    // Skip if still processing previous frame (drop frame to keep up)
    if (this._processing) {
      this._scheduleNext();
      return;
    }

    // Skip if video is paused or not ready
    if (this.video.paused || this.video.ended || this.video.readyState < 2) {
      this._scheduleNext();
      return;
    }

    // Skip if video not visible
    if (!window.ZVE.VideoUtils.isVisible(this.video)) {
      this._scheduleNext();
      return;
    }

    this._processing = true;
    var self = this;

    this._processCurrentFrame()
      .then(function () {
        self._processing = false;
        self._updateStats();
        self._scheduleNext();
      })
      .catch(function (err) {
        console.error("[ZVE] Frame processing error:", err);
        self._processing = false;
        self._scheduleNext();
      });
  };

  /**
   * Capture the current video frame and run it through the GPU pipeline.
   */
  FrameProcessor.prototype._processCurrentFrame = async function () {
    var video = this.video;
    var srcW = video.videoWidth;
    var srcH = video.videoHeight;

    if (srcW === 0 || srcH === 0) return;

    // Create an ImageBitmap from the current video frame
    var bitmap;
    try {
      bitmap = await createImageBitmap(video, {
        resizeWidth: srcW,
        resizeHeight: srcH,
        resizeQuality: "low", // fastest capture
      });
    } catch (err) {
      // CORS or other restriction – skip silently
      return;
    }

    // Ensure pipeline textures are the right size
    this.pipeline.resize(srcW, srcH, this._scaleFactor);

    // Update resolution stats
    var dstW = Math.round(srcW * this._scaleFactor);
    var dstH = Math.round(srcH * this._scaleFactor);
    this.stats.srcResolution = srcW + "×" + srcH;
    this.stats.dstResolution = dstW + "×" + dstH;

    // Run the enhancement pipeline
    var result = await this.pipeline.processFrame(bitmap);
    bitmap.close();

    if (result && result.data) {
      this.overlay.drawFrame(result.data, result.width, result.height);
    }
  };

  /**
   * Update FPS counter.
   */
  FrameProcessor.prototype._updateStats = function () {
    this._frameCount++;
    var now = performance.now();
    var elapsed = now - this._lastFpsTime;
    if (elapsed >= 1000) {
      this.stats.fps = Math.round((this._frameCount * 1000) / elapsed);
      this._frameCount = 0;
      this._lastFpsTime = now;
    }
  };

  /**
   * @returns {boolean} Whether the processor is actively running.
   */
  FrameProcessor.prototype.isRunning = function () {
    return this._running;
  };

  /**
   * Destroy the processor, releasing all resources.
   */
  FrameProcessor.prototype.destroy = function () {
    this.stop();
    if (this.overlay) {
      this.overlay.destroy();
      this.overlay = null;
    }
    if (this.pipeline) {
      this.pipeline.destroy();
      this.pipeline = null;
    }
    this.video = null;
  };

  window.ZVE.FrameProcessor = FrameProcessor;
})();
