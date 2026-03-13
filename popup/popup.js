/**
 * Zen Video Enhancer – Popup Script
 *
 * Drives the popup UI: loads current settings, reflects the active tab's
 * enhancement state, relays user controls to the background / content script.
 */

/* global browser */

(function () {
  "use strict";

  // ── DOM refs ──────────────────────────────────────────────────────────

  var masterToggle = document.getElementById("masterToggle");
  var statusBanner = document.getElementById("statusBanner");
  var statusText = document.getElementById("statusText");
  var scaleSelect = document.getElementById("scaleFactor");
  var qualitySelect = document.getElementById("qualityPreset");
  var sharpenSlider = document.getElementById("sharpenSlider");
  var sharpenValue = document.getElementById("sharpenValue");
  var deblockSlider = document.getElementById("deblockSlider");
  var deblockValue = document.getElementById("deblockValue");
  var statsSection = document.getElementById("statsSection");
  var statFps = document.getElementById("statFps");
  var statSrc = document.getElementById("statSrc");
  var statDst = document.getElementById("statDst");
  var statBackend = document.getElementById("statBackend");
  var siteLabel = document.getElementById("siteLabel");
  var siteToggle = document.getElementById("siteToggle");
  var optionsLink = document.getElementById("optionsLink");
  var versionLabel = document.getElementById("versionLabel");

  var _currentHostname = "";
  var _siteEnabled = true;
  var _pollTimer = null;

  // ── Initialisation ────────────────────────────────────────────────────

  async function init() {
    // Version label
    var manifest = browser.runtime.getManifest();
    versionLabel.textContent = "v" + manifest.version;

    // Options link
    optionsLink.addEventListener("click", function (e) {
      e.preventDefault();
      browser.runtime.openOptionsPage();
      window.close();
    });

    // Load settings from storage
    var defaults = {
      enabled: true,
      scaleFactor: 1.5,
      qualityPreset: "balanced",
      sharpenStrength: 0.6,
      deblockStrength: 0.5,
      perSiteRules: {},
    };
    var settings;
    try {
      settings = await browser.storage.sync.get(Object.keys(defaults));
      settings = Object.assign({}, defaults, settings);
    } catch (_) {
      settings = defaults;
    }

    // Populate controls
    scaleSelect.value = String(settings.scaleFactor);
    qualitySelect.value = settings.qualityPreset;
    sharpenSlider.value = Math.round(settings.sharpenStrength * 100);
    sharpenValue.textContent = settings.sharpenStrength.toFixed(2);
    deblockSlider.value = Math.round(settings.deblockStrength * 100);
    deblockValue.textContent = settings.deblockStrength.toFixed(2);

    // Bind events
    masterToggle.addEventListener("change", onMasterToggle);
    scaleSelect.addEventListener("change", onScaleChange);
    qualitySelect.addEventListener("change", onQualityChange);
    sharpenSlider.addEventListener("input", onSharpenChange);
    deblockSlider.addEventListener("input", onDeblockChange);
    siteToggle.addEventListener("click", onSiteToggle);

    // Query the active tab for status
    refreshStatus();

    // Poll for stats every second
    _pollTimer = setInterval(refreshStatus, 1000);
  }

  // ── Status refresh ────────────────────────────────────────────────────

  function refreshStatus() {
    browser.runtime.sendMessage({ action: "getTabStatus" })
      .then(function (resp) {
        if (resp && resp.error) {
          setStatusBanner("No video page detected", "inactive");
          statsSection.classList.add("hidden");
          return;
        }

        _currentHostname = resp.hostname || "";
        siteLabel.textContent = _currentHostname || "This site";

        masterToggle.checked = resp.enabled;

        if (resp.videoCount === 0) {
          setStatusBanner("No videos found on this page", "inactive");
          statsSection.classList.add("hidden");
        } else if (resp.activeCount > 0) {
          setStatusBanner(
            "Enhancing " + resp.activeCount + " of " + resp.videoCount + " video" + (resp.videoCount > 1 ? "s" : ""),
            "active"
          );
          // Show stats for first active video
          statsSection.classList.remove("hidden");
          if (resp.videos && resp.videos.length > 0) {
            var v = resp.videos[0];
            if (v.stats) {
              statFps.textContent = v.stats.fps || "—";
              statSrc.textContent = v.stats.srcResolution || "—";
              statDst.textContent = v.stats.dstResolution || "—";
              statBackend.textContent = v.stats.backend || "—";
            }
          }
        } else {
          setStatusBanner(
            resp.videoCount + " video" + (resp.videoCount > 1 ? "s" : "") + " found (paused)",
            "inactive"
          );
          statsSection.classList.add("hidden");
        }

        // Per-site toggle state
        updateSiteToggle(resp.enabled);
      })
      .catch(function () {
        setStatusBanner("Extension not active on this page", "error");
        statsSection.classList.add("hidden");
      });
  }

  function setStatusBanner(text, type) {
    statusText.textContent = text;
    statusBanner.className = "status-banner status-" + type;
  }

  function updateSiteToggle(isEnabled) {
    _siteEnabled = isEnabled;
    if (isEnabled) {
      siteToggle.textContent = "Enabled";
      siteToggle.classList.remove("disabled-state");
    } else {
      siteToggle.textContent = "Disabled";
      siteToggle.classList.add("disabled-state");
    }
  }

  // ── Event handlers ────────────────────────────────────────────────────

  function onMasterToggle() {
    var action = masterToggle.checked ? "enableTab" : "disableTab";
    browser.runtime.sendMessage({ action: action })
      .then(function (resp) {
        if (resp && !resp.error) {
          updateSiteToggle(resp.enabled);
        }
      })
      .catch(function () {});
  }

  function onScaleChange() {
    var val = parseFloat(scaleSelect.value);
    saveAndPush({ scaleFactor: val });
  }

  function onQualityChange() {
    var preset = qualitySelect.value;
    var presets = {
      performance: { sharpenStrength: 0.3, deblockStrength: 0.3, scaleFactor: 1.5 },
      balanced: { sharpenStrength: 0.6, deblockStrength: 0.5, scaleFactor: 1.5 },
      quality: { sharpenStrength: 0.9, deblockStrength: 0.7, scaleFactor: 2.0 },
    };
    var p = presets[preset];
    if (!p) return;

    scaleSelect.value = String(p.scaleFactor);
    sharpenSlider.value = Math.round(p.sharpenStrength * 100);
    sharpenValue.textContent = p.sharpenStrength.toFixed(2);
    deblockSlider.value = Math.round(p.deblockStrength * 100);
    deblockValue.textContent = p.deblockStrength.toFixed(2);

    saveAndPush(Object.assign({ qualityPreset: preset }, p));
  }

  function onSharpenChange() {
    var val = parseInt(sharpenSlider.value, 10) / 100;
    sharpenValue.textContent = val.toFixed(2);
    saveAndPush({ sharpenStrength: val });
  }

  function onDeblockChange() {
    var val = parseInt(deblockSlider.value, 10) / 100;
    deblockValue.textContent = val.toFixed(2);
    saveAndPush({ deblockStrength: val });
  }

  function onSiteToggle() {
    if (_siteEnabled) {
      browser.runtime.sendMessage({ action: "disableTab" })
        .then(function (resp) { if (resp) updateSiteToggle(resp.enabled); });
    } else {
      browser.runtime.sendMessage({ action: "enableTab" })
        .then(function (resp) { if (resp) updateSiteToggle(resp.enabled); });
    }
  }

  // ── Persist + push ────────────────────────────────────────────────────

  function saveAndPush(partial) {
    browser.storage.sync.set(partial).catch(function (e) {
      console.error("[ZVE Popup] Save error:", e);
    });

    // Also push immediately to content script for instant feedback
    browser.runtime.sendMessage({
      action: "pushSettings",
      settings: partial,
    }).catch(function () {});
  }

  // ── Cleanup ───────────────────────────────────────────────────────────

  window.addEventListener("unload", function () {
    if (_pollTimer) clearInterval(_pollTimer);
  });

  // ── Go ────────────────────────────────────────────────────────────────

  init();
})();
