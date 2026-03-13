/**
 * Zen Video Enhancer – Video Detector
 *
 * Entry point for the content script.  Scans the DOM for <video> elements,
 * listens for dynamically added videos via MutationObserver, and manages a
 * FrameProcessor for each enhanceable video.
 *
 * Communicates with the background script to receive enable/disable commands
 * and report performance stats.
 */

/* global browser */

(function () {
  "use strict";

  if (typeof window.ZVE === "undefined") {
    window.ZVE = {};
  }

  // Prevent double-initialisation (e.g. if injected twice)
  if (window.ZVE._detectorActive) return;
  window.ZVE._detectorActive = true;

  /** @type {Map<HTMLVideoElement, ZVE.FrameProcessor>} */
  var processors = new Map();

  /** Whether enhancement is globally enabled for this tab */
  var enabled = true;

  /** Hostname of the current page */
  var hostname = window.ZVE.VideoUtils.currentHostname();

  /** Effective settings for this site */
  var siteSettings = {};

  // ── Lifecycle helpers ─────────────────────────────────────────────────

  /**
   * Attempt to set up enhancement on a single video element.
   * @param {HTMLVideoElement} video
   */
  async function attachVideo(video) {
    if (processors.has(video)) return;

    if (!window.ZVE.VideoUtils.isEnhanceable(video)) return;

    // Skip CORS-restricted videos to avoid errors
    if (window.ZVE.VideoUtils.isCorsRestricted(video)) {
      console.info("[ZVE] Skipping CORS-restricted video:", window.ZVE.VideoUtils.videoId(video));
      return;
    }

    var proc = new window.ZVE.FrameProcessor(video);
    processors.set(video, proc);

    var ok = await proc.init();
    if (!ok) {
      processors.delete(video);
      return;
    }

    proc.applySettings(siteSettings);

    if (enabled) {
      proc.start();
    }

    console.log("[ZVE] Attached to video:", window.ZVE.VideoUtils.videoId(video));
  }

  /**
   * Detach enhancement from a video.
   * @param {HTMLVideoElement} video
   */
  function detachVideo(video) {
    var proc = processors.get(video);
    if (!proc) return;
    proc.destroy();
    processors.delete(video);
    console.log("[ZVE] Detached from video:", window.ZVE.VideoUtils.videoId(video));
  }

  /**
   * Scan the entire document for videos and attach to any new ones.
   */
  function scanForVideos() {
    var videos = window.ZVE.VideoUtils.findAllVideos();
    videos.forEach(function (video) {
      if (!processors.has(video)) {
        // Some videos may not have metadata yet; listen for loadedmetadata
        if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
          attachVideo(video);
        } else {
          video.addEventListener("loadedmetadata", function handler() {
            video.removeEventListener("loadedmetadata", handler);
            attachVideo(video);
          }, { once: true });
        }
      }
    });
  }

  /**
   * Remove processors for videos that are no longer in the DOM.
   */
  function pruneDetached() {
    processors.forEach(function (proc, video) {
      if (!video.isConnected) {
        detachVideo(video);
      }
    });
  }

  // ── Enable / Disable ─────────────────────────────────────────────────

  function enableAll() {
    enabled = true;
    processors.forEach(function (proc) {
      if (!proc.isRunning()) proc.start();
    });
  }

  function disableAll() {
    enabled = false;
    processors.forEach(function (proc) {
      if (proc.isRunning()) proc.stop();
    });
  }

  function updateSettings(newSettings) {
    siteSettings = newSettings;
    processors.forEach(function (proc) {
      proc.applySettings(siteSettings);
    });
  }

  // ── Message handling ──────────────────────────────────────────────────

  browser.runtime.onMessage.addListener(function (msg, _sender, sendResponse) {
    switch (msg.action) {
      case "toggle":
        if (enabled) {
          disableAll();
        } else {
          enableAll();
        }
        sendResponse({ enabled: enabled });
        break;

      case "enable":
        enableAll();
        sendResponse({ enabled: true });
        break;

      case "disable":
        disableAll();
        sendResponse({ enabled: false });
        break;

      case "getStatus": {
        var videoCount = processors.size;
        var activeCount = 0;
        var statsList = [];
        processors.forEach(function (proc, video) {
          if (proc.isRunning()) activeCount++;
          statsList.push({
            id: window.ZVE.VideoUtils.videoId(video),
            running: proc.isRunning(),
            stats: proc.stats,
          });
        });
        sendResponse({
          enabled: enabled,
          hostname: hostname,
          videoCount: videoCount,
          activeCount: activeCount,
          videos: statsList,
        });
        break;
      }

      case "updateSettings":
        if (msg.settings) {
          updateSettings(msg.settings);
        }
        sendResponse({ ok: true });
        break;

      default:
        sendResponse({ error: "unknown action" });
    }
  });

  // ── MutationObserver ──────────────────────────────────────────────────

  var observer = new MutationObserver(function (mutations) {
    var shouldScan = false;
    for (var i = 0; i < mutations.length; i++) {
      var mutation = mutations[i];
      // Check added nodes for videos
      for (var j = 0; j < mutation.addedNodes.length; j++) {
        var node = mutation.addedNodes[j];
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        if (node.tagName === "VIDEO" || node.querySelector("video")) {
          shouldScan = true;
          break;
        }
      }
      // Check removed nodes – prune detached
      for (var k = 0; k < mutation.removedNodes.length; k++) {
        var rn = mutation.removedNodes[k];
        if (rn.nodeType !== Node.ELEMENT_NODE) continue;
        if (rn.tagName === "VIDEO") {
          detachVideo(rn);
        } else if (rn.querySelector) {
          rn.querySelectorAll("video").forEach(function (v) { detachVideo(v); });
        }
      }
      if (shouldScan) break;
    }
    if (shouldScan) {
      scanForVideos();
    }
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });

  // ── Settings listener ─────────────────────────────────────────────────

  window.ZVE.Settings.onChange(function () {
    var newSettings = window.ZVE.Settings.getForSite(hostname);
    updateSettings(newSettings);

    // Handle global enable/disable via settings
    if (newSettings.enabled === false && enabled) {
      disableAll();
    } else if (newSettings.enabled !== false && !enabled) {
      enableAll();
    }
  });

  // ── Periodic cleanup ──────────────────────────────────────────────────

  setInterval(function () {
    pruneDetached();
  }, 5000);

  // ── Initialisation ────────────────────────────────────────────────────

  async function init() {
    await window.ZVE.Settings.load();
    siteSettings = window.ZVE.Settings.getForSite(hostname);

    // Check if enhancement should be enabled for this site
    if (siteSettings.enabled === false) {
      enabled = false;
    }

    // Notify background that content script is ready
    try {
      browser.runtime.sendMessage({ action: "contentReady", hostname: hostname });
    } catch (_) {
      // Background may not be listening yet – that's fine
    }

    // Initial scan
    scanForVideos();

    // Also scan when DOM is fully loaded (for late-loading videos)
    if (document.readyState !== "complete") {
      window.addEventListener("load", function () {
        setTimeout(scanForVideos, 500);
      }, { once: true });
    }

    console.log("[ZVE] Video Detector initialised on", hostname);
  }

  init();
})();
