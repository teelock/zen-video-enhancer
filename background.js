/**
 * Zen Video Enhancer – Background Script (Event Page)
 *
 * Central coordinator:
 *   • Relays messages between the popup/options pages and content scripts
 *   • Maintains per-tab state (enabled, hostname, stats)
 *   • Manages the browser-action badge
 */

/* global browser */

(function () {
  "use strict";

  // ── Per-tab state ─────────────────────────────────────────────────────

  /** @type {Map<number, {enabled: boolean, hostname: string, stats: Object}>} */
  var tabState = new Map();

  function getTabState(tabId) {
    if (!tabState.has(tabId)) {
      tabState.set(tabId, {
        enabled: true,
        hostname: "",
        stats: null,
      });
    }
    return tabState.get(tabId);
  }

  // ── Badge management ──────────────────────────────────────────────────

  function updateBadge(tabId) {
    var state = tabState.get(tabId);
    if (!state) {
      browser.action.setBadgeText({ text: "", tabId: tabId }).catch(function () {});
      return;
    }

    if (state.enabled) {
      browser.action.setBadgeText({ text: "ON", tabId: tabId }).catch(function () {});
      browser.action.setBadgeBackgroundColor({ color: "#00B894", tabId: tabId }).catch(function () {});
    } else {
      browser.action.setBadgeText({ text: "OFF", tabId: tabId }).catch(function () {});
      browser.action.setBadgeBackgroundColor({ color: "#636e72", tabId: tabId }).catch(function () {});
    }
  }

  // ── Message handling ──────────────────────────────────────────────────

  browser.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    var tabId = sender.tab ? sender.tab.id : null;

    switch (msg.action) {
      // Content script reports it is ready
      case "contentReady":
        if (tabId !== null) {
          var state = getTabState(tabId);
          state.hostname = msg.hostname || "";
          updateBadge(tabId);
        }
        break;

      // Popup requests status for the active tab
      case "getTabStatus":
        getActiveTabId().then(function (activeId) {
          if (activeId === null) {
            sendResponse({ error: "no active tab" });
            return;
          }
          // Forward to content script
          browser.tabs.sendMessage(activeId, { action: "getStatus" })
            .then(function (resp) {
              // Cache state
              var st = getTabState(activeId);
              st.enabled = resp.enabled;
              st.hostname = resp.hostname;
              st.stats = resp;
              updateBadge(activeId);
              sendResponse(resp);
            })
            .catch(function () {
              sendResponse({ error: "content script not loaded" });
            });
        });
        return true; // async sendResponse

      // Popup toggles enhancement for active tab
      case "toggleTab":
        getActiveTabId().then(function (activeId) {
          if (activeId === null) {
            sendResponse({ error: "no active tab" });
            return;
          }
          browser.tabs.sendMessage(activeId, { action: "toggle" })
            .then(function (resp) {
              var st = getTabState(activeId);
              st.enabled = resp.enabled;
              updateBadge(activeId);
              sendResponse(resp);
            })
            .catch(function () {
              sendResponse({ error: "content script not loaded" });
            });
        });
        return true;

      // Popup explicitly enables/disables
      case "enableTab":
      case "disableTab":
        getActiveTabId().then(function (activeId) {
          if (activeId === null) {
            sendResponse({ error: "no active tab" });
            return;
          }
          var act = msg.action === "enableTab" ? "enable" : "disable";
          browser.tabs.sendMessage(activeId, { action: act })
            .then(function (resp) {
              var st = getTabState(activeId);
              st.enabled = resp.enabled;
              updateBadge(activeId);
              sendResponse(resp);
            })
            .catch(function () {
              sendResponse({ error: "content script not loaded" });
            });
        });
        return true;

      // Push updated settings to active tab
      case "pushSettings":
        getActiveTabId().then(function (activeId) {
          if (activeId === null) {
            sendResponse({ ok: false });
            return;
          }
          browser.tabs.sendMessage(activeId, {
            action: "updateSettings",
            settings: msg.settings,
          })
            .then(function () { sendResponse({ ok: true }); })
            .catch(function () { sendResponse({ ok: false }); });
        });
        return true;

      default:
        break;
    }
  });

  // ── Tab lifecycle ─────────────────────────────────────────────────────

  browser.tabs.onRemoved.addListener(function (tabId) {
    tabState.delete(tabId);
  });

  browser.tabs.onUpdated.addListener(function (tabId, changeInfo) {
    if (changeInfo.status === "loading") {
      // Reset state when navigating
      tabState.delete(tabId);
      browser.action.setBadgeText({ text: "", tabId: tabId }).catch(function () {});
    }
  });

  // ── Helpers ───────────────────────────────────────────────────────────

  function getActiveTabId() {
    return browser.tabs.query({ active: true, currentWindow: true })
      .then(function (tabs) {
        return tabs.length > 0 ? tabs[0].id : null;
      })
      .catch(function () {
        return null;
      });
  }

  console.log("[ZVE] Background script loaded");
})();
