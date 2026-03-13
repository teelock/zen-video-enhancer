/**
 * Zen Video Enhancer – Video Utility Helpers
 *
 * Functions for detecting, inspecting, and managing HTML5 <video> elements.
 */

(function () {
  "use strict";

  if (typeof window.ZVE === "undefined") {
    window.ZVE = {};
  }

  /**
   * Minimum dimensions (in CSS pixels) for a video to be considered enhanceable.
   * Tiny decorative videos or GIF-replacements are ignored.
   */
  const MIN_VIDEO_WIDTH = 160;
  const MIN_VIDEO_HEIGHT = 90;

  /**
   * Check whether a <video> element is worth enhancing.
   * @param {HTMLVideoElement} video
   * @returns {boolean}
   */
  function isEnhanceable(video) {
    if (!video || !(video instanceof HTMLVideoElement)) return false;
    // Must have a source
    if (!video.src && !video.querySelector("source")) return false;
    // Must have decoded at least one frame
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return false;
    // Must have real dimensions
    if (video.videoWidth < MIN_VIDEO_WIDTH || video.videoHeight < MIN_VIDEO_HEIGHT) return false;
    return true;
  }

  /**
   * Check whether a video is currently visible in the viewport.
   * @param {HTMLVideoElement} video
   * @returns {boolean}
   */
  function isVisible(video) {
    if (!video || !video.isConnected) return false;
    const style = window.getComputedStyle(video);
    if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity) === 0) {
      return false;
    }
    const rect = video.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    // At least partially in viewport
    return (
      rect.bottom > 0 &&
      rect.right > 0 &&
      rect.top < window.innerHeight &&
      rect.left < window.innerWidth
    );
  }

  /**
   * Return intrinsic and display dimensions of a video.
   * @param {HTMLVideoElement} video
   * @returns {{ intrinsic: {w:number,h:number}, display: {w:number,h:number} }}
   */
  function getDimensions(video) {
    const rect = video.getBoundingClientRect();
    return {
      intrinsic: { w: video.videoWidth, h: video.videoHeight },
      display: { w: Math.round(rect.width), h: Math.round(rect.height) },
    };
  }

  /**
   * Determine the effective source domain of a video (for CORS checks).
   * @param {HTMLVideoElement} video
   * @returns {string|null}
   */
  function getSourceDomain(video) {
    try {
      const src = video.currentSrc || video.src;
      if (!src) return null;
      if (src.startsWith("blob:") || src.startsWith("data:")) return null;
      return new URL(src).hostname;
    } catch (_) {
      return null;
    }
  }

  /**
   * Check whether a video source is likely CORS-restricted relative to the
   * current page origin.
   * @param {HTMLVideoElement} video
   * @returns {boolean} true if cross-origin AND no crossorigin attribute set.
   */
  function isCorsRestricted(video) {
    const srcDomain = getSourceDomain(video);
    if (!srcDomain) return false; // blob/data are same-origin
    if (srcDomain === location.hostname) return false;
    // If the video element has the crossorigin attribute the browser enforces
    // CORS on the fetch and we can read pixels if the server cooperates.
    if (video.crossOrigin) return false;
    return true;
  }

  /**
   * Collect all <video> elements in the document, including those inside
   * shadow DOMs one level deep.
   * @returns {HTMLVideoElement[]}
   */
  function findAllVideos() {
    const videos = Array.from(document.querySelectorAll("video"));
    // Scan shadow roots (e.g. YouTube's custom player)
    document.querySelectorAll("*").forEach(function (el) {
      if (el.shadowRoot) {
        const inner = el.shadowRoot.querySelectorAll("video");
        inner.forEach(function (v) {
          videos.push(v);
        });
      }
    });
    return videos;
  }

  /**
   * Generate a short stable id for a video element (used for tracking).
   * @param {HTMLVideoElement} video
   * @returns {string}
   */
  function videoId(video) {
    if (video.id) return "vid-" + video.id;
    if (video.dataset && video.dataset.zveId) return video.dataset.zveId;
    const id = "zve-" + Math.random().toString(36).slice(2, 9);
    video.dataset.zveId = id;
    return id;
  }

  /**
   * Check whether requestVideoFrameCallback is supported on a video element.
   * @param {HTMLVideoElement} video
   * @returns {boolean}
   */
  function hasVideoFrameCallback(video) {
    return typeof video.requestVideoFrameCallback === "function";
  }

  /**
   * Get the hostname of the current page (for per-site settings).
   * @returns {string}
   */
  function currentHostname() {
    return location.hostname;
  }

  window.ZVE.VideoUtils = {
    MIN_VIDEO_WIDTH: MIN_VIDEO_WIDTH,
    MIN_VIDEO_HEIGHT: MIN_VIDEO_HEIGHT,
    isEnhanceable: isEnhanceable,
    isVisible: isVisible,
    getDimensions: getDimensions,
    getSourceDomain: getSourceDomain,
    isCorsRestricted: isCorsRestricted,
    findAllVideos: findAllVideos,
    videoId: videoId,
    hasVideoFrameCallback: hasVideoFrameCallback,
    currentHostname: currentHostname,
  };
})();
