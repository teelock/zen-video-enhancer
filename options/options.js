/**
 * Zen Video Enhancer – Options Page Script
 *
 * Full settings management UI that reads/writes browser.storage.sync.
 */

/* global browser */

(function () {
  "use strict";

  // ── Default settings (duplicated here so options page is self-contained) ──
  var DEFAULTS = {
    enabled: true,
    scaleFactor: 1.5,
    qualityPreset: "balanced",
    sharpenStrength: 0.6,
    deblockStrength: 0.5,
    showStats: false,
    perSiteRules: {},
  };

  var PRESETS = {
    performance: { sharpenStrength: 0.3, deblockStrength: 0.3, scaleFactor: 1.5 },
    balanced:    { sharpenStrength: 0.6, deblockStrength: 0.5, scaleFactor: 1.5 },
    quality:     { sharpenStrength: 0.9, deblockStrength: 0.7, scaleFactor: 2.0 },
  };

  // ── DOM refs ──────────────────────────────────────────────────────────

  var optEnabled    = document.getElementById("optEnabled");
  var optShowStats  = document.getElementById("optShowStats");
  var optScale      = document.getElementById("optScale");
  var optPreset     = document.getElementById("optPreset");
  var optSharpen    = document.getElementById("optSharpen");
  var optSharpenVal = document.getElementById("optSharpenVal");
  var optDeblock    = document.getElementById("optDeblock");
  var optDeblockVal = document.getElementById("optDeblockVal");
  var siteRulesList = document.getElementById("siteRulesList");
  var noRules       = document.getElementById("noRules");
  var btnSave       = document.getElementById("btnSave");
  var btnReset      = document.getElementById("btnReset");
  var toast         = document.getElementById("toast");

  var currentSettings = {};

  // ── Load ───────────────────────────────────────────────────────────────

  async function load() {
    try {
      var stored = await browser.storage.sync.get(Object.keys(DEFAULTS));
      currentSettings = Object.assign({}, DEFAULTS, stored);
    } catch (_) {
      currentSettings = Object.assign({}, DEFAULTS);
    }
    populateUI();
  }

  function populateUI() {
    var s = currentSettings;
    optEnabled.checked = s.enabled !== false;
    optShowStats.checked = !!s.showStats;
    optScale.value = String(s.scaleFactor);
    optPreset.value = s.qualityPreset;
    optSharpen.value = Math.round(s.sharpenStrength * 100);
    optSharpenVal.textContent = s.sharpenStrength.toFixed(2);
    optDeblock.value = Math.round(s.deblockStrength * 100);
    optDeblockVal.textContent = s.deblockStrength.toFixed(2);

    renderSiteRules(s.perSiteRules || {});
  }

  // ── Per-site rules rendering ──────────────────────────────────────────

  function renderSiteRules(rules) {
    // Clear existing items (except the "no rules" placeholder)
    while (siteRulesList.firstChild) {
      siteRulesList.removeChild(siteRulesList.firstChild);
    }

    var sites = Object.keys(rules);
    if (sites.length === 0) {
      var emptyLi = document.createElement("li");
      emptyLi.className = "empty";
      emptyLi.id = "noRules";
      emptyLi.textContent = "No per-site rules configured.";
      siteRulesList.appendChild(emptyLi);
      return;
    }

    sites.sort().forEach(function (site) {
      var rule = rules[site];
      var li = document.createElement("li");

      var infoDiv = document.createElement("div");
      var nameSpan = document.createElement("span");
      nameSpan.className = "site-name";
      nameSpan.textContent = site;
      infoDiv.appendChild(nameSpan);

      var detailSpan = document.createElement("span");
      detailSpan.className = "site-info";
      var details = [];
      if (rule.enabled === false) details.push("disabled");
      if (rule.scaleFactor) details.push(rule.scaleFactor + "×");
      detailSpan.textContent = details.length > 0 ? " — " + details.join(", ") : "";
      infoDiv.appendChild(detailSpan);

      var removeBtn = document.createElement("button");
      removeBtn.className = "btn-remove";
      removeBtn.textContent = "Remove";
      removeBtn.addEventListener("click", function () {
        removeSiteRule(site);
      });

      li.appendChild(infoDiv);
      li.appendChild(removeBtn);
      siteRulesList.appendChild(li);
    });
  }

  function removeSiteRule(site) {
    var rules = Object.assign({}, currentSettings.perSiteRules || {});
    delete rules[site];
    currentSettings.perSiteRules = rules;
    renderSiteRules(rules);
  }

  // ── Preset change handler ─────────────────────────────────────────────

  optPreset.addEventListener("change", function () {
    var p = PRESETS[optPreset.value];
    if (!p) return;
    optScale.value = String(p.scaleFactor);
    optSharpen.value = Math.round(p.sharpenStrength * 100);
    optSharpenVal.textContent = p.sharpenStrength.toFixed(2);
    optDeblock.value = Math.round(p.deblockStrength * 100);
    optDeblockVal.textContent = p.deblockStrength.toFixed(2);
  });

  // ── Slider display updates ────────────────────────────────────────────

  optSharpen.addEventListener("input", function () {
    optSharpenVal.textContent = (parseInt(optSharpen.value, 10) / 100).toFixed(2);
  });
  optDeblock.addEventListener("input", function () {
    optDeblockVal.textContent = (parseInt(optDeblock.value, 10) / 100).toFixed(2);
  });

  // ── Save ───────────────────────────────────────────────────────────────

  btnSave.addEventListener("click", async function () {
    var settings = {
      enabled: optEnabled.checked,
      showStats: optShowStats.checked,
      scaleFactor: parseFloat(optScale.value),
      qualityPreset: optPreset.value,
      sharpenStrength: parseInt(optSharpen.value, 10) / 100,
      deblockStrength: parseInt(optDeblock.value, 10) / 100,
      perSiteRules: currentSettings.perSiteRules || {},
    };

    try {
      await browser.storage.sync.set(settings);
      currentSettings = settings;
      showToast("Settings saved");
    } catch (e) {
      console.error("[ZVE Options] Save error:", e);
      showToast("Failed to save");
    }
  });

  // ── Reset ──────────────────────────────────────────────────────────────

  btnReset.addEventListener("click", async function () {
    if (!confirm("Reset all settings to defaults? This will also remove per-site rules.")) {
      return;
    }
    try {
      await browser.storage.sync.clear();
      currentSettings = Object.assign({}, DEFAULTS);
      populateUI();
      showToast("Settings reset");
    } catch (e) {
      console.error("[ZVE Options] Reset error:", e);
    }
  });

  // ── Toast ──────────────────────────────────────────────────────────────

  function showToast(msg) {
    toast.textContent = msg;
    toast.classList.add("show");
    setTimeout(function () {
      toast.classList.remove("show");
    }, 2000);
  }

  // ── Init ───────────────────────────────────────────────────────────────

  load();
})();
