/**
 * Zen Video Enhancer – Canvas Overlay
 *
 * Creates and manages a <canvas> element that sits directly on top of a
 * <video> element.  Enhanced frames are drawn here so the user sees the
 * improved picture while the underlying video continues to play normally.
 */

(function () {
  "use strict";

  if (typeof window.ZVE === "undefined") {
    window.ZVE = {};
  }

  /**
   * @constructor
   * @param {HTMLVideoElement} video - The video element to overlay.
   */
  function CanvasOverlay(video) {
    this.video = video;
    this.canvas = null;
    this.ctx = null;
    this._resizeObserver = null;
    this._visible = false;
  }

  /**
   * Create the canvas element, style it to cover the video, and insert it
   * into the DOM immediately after the video.
   */
  CanvasOverlay.prototype.create = function () {
    if (this.canvas) return;

    var canvas = document.createElement("canvas");
    canvas.className = "zve-overlay";
    canvas.style.cssText =
      "position:absolute;top:0;left:0;width:100%;height:100%;" +
      "pointer-events:none;z-index:2147483646;image-rendering:auto;";

    // The video's parent needs to be a positioning context
    var parent = this.video.parentElement;
    if (parent) {
      var pos = window.getComputedStyle(parent).position;
      if (pos === "static") {
        parent.style.position = "relative";
      }
    }

    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { alpha: false });

    // Insert right after the video
    if (this.video.nextSibling) {
      this.video.parentNode.insertBefore(canvas, this.video.nextSibling);
    } else {
      this.video.parentNode.appendChild(canvas);
    }

    // Keep overlay aligned via ResizeObserver
    this._syncPosition();
    this._resizeObserver = new ResizeObserver(this._syncPosition.bind(this));
    this._resizeObserver.observe(this.video);

    this._visible = true;
  };

  /**
   * Synchronize the canvas position and CSS size to match the video.
   */
  CanvasOverlay.prototype._syncPosition = function () {
    if (!this.canvas || !this.video) return;

    var rect = this.video.getBoundingClientRect();
    var parentRect = this.video.parentElement
      ? this.video.parentElement.getBoundingClientRect()
      : rect;

    this.canvas.style.left = (rect.left - parentRect.left) + "px";
    this.canvas.style.top = (rect.top - parentRect.top) + "px";
    this.canvas.style.width = rect.width + "px";
    this.canvas.style.height = rect.height + "px";
  };

  /**
   * Set the internal (pixel) resolution of the canvas.
   * @param {number} w - Width in pixels.
   * @param {number} h - Height in pixels.
   */
  CanvasOverlay.prototype.setResolution = function (w, h) {
    if (!this.canvas) return;
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
  };

  /**
   * Draw enhanced pixel data onto the overlay.
   * @param {Uint8ClampedArray} data - RGBA pixel data.
   * @param {number} width
   * @param {number} height
   */
  CanvasOverlay.prototype.drawFrame = function (data, width, height) {
    if (!this.ctx) return;
    this.setResolution(width, height);
    var imageData = new ImageData(data, width, height);
    this.ctx.putImageData(imageData, 0, 0);
  };

  /**
   * Draw an ImageBitmap directly (faster path when available).
   * @param {ImageBitmap} bitmap
   */
  CanvasOverlay.prototype.drawBitmap = function (bitmap) {
    if (!this.ctx) return;
    this.setResolution(bitmap.width, bitmap.height);
    this.ctx.drawImage(bitmap, 0, 0);
  };

  /**
   * Show the overlay canvas.
   */
  CanvasOverlay.prototype.show = function () {
    if (this.canvas) {
      this.canvas.style.display = "";
      this._visible = true;
    }
  };

  /**
   * Hide the overlay canvas (reveals original video).
   */
  CanvasOverlay.prototype.hide = function () {
    if (this.canvas) {
      this.canvas.style.display = "none";
      this._visible = false;
    }
  };

  /**
   * @returns {boolean} Whether the overlay is currently visible.
   */
  CanvasOverlay.prototype.isVisible = function () {
    return this._visible;
  };

  /**
   * Remove the canvas from the DOM and release resources.
   */
  CanvasOverlay.prototype.destroy = function () {
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
    if (this.canvas && this.canvas.parentNode) {
      this.canvas.parentNode.removeChild(this.canvas);
    }
    this.canvas = null;
    this.ctx = null;
    this.video = null;
    this._visible = false;
  };

  window.ZVE.CanvasOverlay = CanvasOverlay;
})();
