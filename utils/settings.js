/**
 * Zen Video Enhancer – Settings Management
 *
 * Provides a centralised interface for reading, writing, and observing
 * extension settings stored in browser.storage.sync.
 */

/* global browser */

(function () {
  "use strict";

  if (typeof window.ZVE === "undefined") {
    window.ZVE = {};
  }

  const DEFAULT_SETTINGS = {
    enabled: true,
    scaleFactor: 1.5, // 1.5 or 2.0
    qualityPreset: "balanced", // "performance", "balanced", "quality"
    sharpenStrength: 0.6,
    deblockStrength: 0.5,
    showStats: false,
    perSiteRules: {}, // { "youtube.com": { enabled: true, scaleFactor: 2.0 }, ... }
  };

  // Quality preset definitions
  const QUALITY_PRESETS = {
    performance: {
      sharpenStrength: 0.3,
      deblockStrength: 0.3,
      scaleFactor: 1.5,
    },
    balanced: {
      sharpenStrength: 0.6,
      deblockStrength: 0.5,
      scaleFactor: 1.5,
    },
    quality: {
      sharpenStrength: 0.9,
      deblockStrength: 0.7,
      scaleFactor: 2.0,
    },
  };

  /** @type {Object|null} Cached settings for fast synchronous reads */
  let _cache = null;

  /** @type {Set<Function>} Registered change listeners */
  const _listeners = new Set();

  /**
   * Load settings from storage, merging with defaults.
   * @returns {Promise<Object>} Resolved settings object.
   */
  async function load() {
    try {
      const stored = await browser.storage.sync.get(Object.keys(DEFAULT_SETTINGS));
      _cache = Object.assign({}, DEFAULT_SETTINGS, stored);
    } catch (err) {
      console.warn("[ZVE Settings] Failed to load, using defaults:", err);
      _cache = Object.assign({}, DEFAULT_SETTINGS);
    }
    return _cache;
  }

  /**
   * Return the cached settings synchronously. Must call load() first.
   * @returns {Object} Current settings.
   */
  function getAll() {
    if (!_cache) {
      return Object.assign({}, DEFAULT_SETTINGS);
    }
    return Object.assign({}, _cache);
  }

  /**
   * Read a single setting value.
   * @param {string} key
   * @returns {*}
   */
  function get(key) {
    const all = getAll();
    return all[key];
  }

  /**
   * Persist one or more settings.
   * @param {Object} partial - Key/value pairs to merge.
   * @returns {Promise<void>}
   */
  async function set(partial) {
    try {
      await browser.storage.sync.set(partial);
      Object.assign(_cache || {}, partial);
    } catch (err) {
      console.error("[ZVE Settings] Failed to save:", err);
    }
  }

  /**
   * Reset all settings to factory defaults.
   * @returns {Promise<void>}
   */
  async function reset() {
    try {
      await browser.storage.sync.clear();
      _cache = Object.assign({}, DEFAULT_SETTINGS);
    } catch (err) {
      console.error("[ZVE Settings] Failed to reset:", err);
    }
  }

  /**
   * Apply a named quality preset, merging its values into current settings.
   * @param {string} presetName - "performance" | "balanced" | "quality"
   * @returns {Promise<void>}
   */
  async function applyPreset(presetName) {
    const preset = QUALITY_PRESETS[presetName];
    if (!preset) {
      console.warn("[ZVE Settings] Unknown preset:", presetName);
      return;
    }
    const updates = Object.assign({ qualityPreset: presetName }, preset);
    await set(updates);
  }

  /**
   * Get effective settings for a given hostname, merging per-site overrides.
   * @param {string} hostname - e.g. "www.youtube.com"
   * @returns {Object}
   */
  function getForSite(hostname) {
    const base = getAll();
    const rules = base.perSiteRules || {};
    // Try exact match then bare domain
    const bare = hostname.replace(/^www\./, "");
    const siteOverride = rules[hostname] || rules[bare] || {};
    return Object.assign({}, base, siteOverride);
  }

  /**
   * Save a per-site override.
   * @param {string} hostname
   * @param {Object} overrides - settings to override for this site
   * @returns {Promise<void>}
   */
  async function setSiteRule(hostname, overrides) {
    const all = getAll();
    const rules = Object.assign({}, all.perSiteRules);
    const bare = hostname.replace(/^www\./, "");
    rules[bare] = Object.assign(rules[bare] || {}, overrides);
    await set({ perSiteRules: rules });
  }

  /**
   * Remove a per-site override.
   * @param {string} hostname
   * @returns {Promise<void>}
   */
  async function removeSiteRule(hostname) {
    const all = getAll();
    const rules = Object.assign({}, all.perSiteRules);
    const bare = hostname.replace(/^www\./, "");
    delete rules[bare];
    delete rules[hostname];
    await set({ perSiteRules: rules });
  }

  /**
   * Register a callback that fires when settings change.
   * @param {Function} fn - Receives (changes, areaName).
   */
  function onChange(fn) {
    _listeners.add(fn);
  }

  /**
   * Remove a previously registered listener.
   * @param {Function} fn
   */
  function offChange(fn) {
    _listeners.delete(fn);
  }

  // Listen for storage changes and update cache
  if (typeof browser !== "undefined" && browser.storage && browser.storage.onChanged) {
    browser.storage.onChanged.addListener(function (changes, areaName) {
      if (areaName !== "sync") return;
      for (const key of Object.keys(changes)) {
        if (_cache && key in DEFAULT_SETTINGS) {
          _cache[key] = changes[key].newValue;
        }
      }
      _listeners.forEach(function (fn) {
        try {
          fn(changes, areaName);
        } catch (e) {
          console.error("[ZVE Settings] Listener error:", e);
        }
      });
    });
  }

  window.ZVE.Settings = {
    DEFAULT: DEFAULT_SETTINGS,
    PRESETS: QUALITY_PRESETS,
    load: load,
    getAll: getAll,
    get: get,
    set: set,
    reset: reset,
    applyPreset: applyPreset,
    getForSite: getForSite,
    setSiteRule: setSiteRule,
    removeSiteRule: removeSiteRule,
    onChange: onChange,
    offChange: offChange,
  };
})();
