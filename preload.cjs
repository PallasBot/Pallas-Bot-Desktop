"use strict";

const { contextBridge, ipcRenderer } = require("electron");

function subscribe(channel, callback) {
  if (typeof callback !== "function") return () => {};
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const host = {
  isDesktopHost: true,
  platform: process.platform,
  getStatus: () => ipcRenderer.invoke("desktop:get-status"),
  retry: () => ipcRenderer.invoke("desktop:retry"),
  reload: () => ipcRenderer.invoke("desktop:reload"),
  startBackend: () => ipcRenderer.invoke("desktop:start-backend"),
  stopBackend: () => ipcRenderer.invoke("desktop:stop-backend"),
  restartBackend: () => ipcRenderer.invoke("desktop:restart-backend"),
  selectBackendDir: () => ipcRenderer.invoke("desktop:select-backend-dir"),
  openLogs: () => ipcRenderer.invoke("desktop:open-logs"),
  openBackendLogs: () => ipcRenderer.invoke("desktop:open-backend-logs"),
  quit: () => ipcRenderer.invoke("desktop:quit"),
  onBackendStatus: callback => subscribe("desktop:backend-status", callback),
};

// Setup credentials are only accepted from the packaged local loading page.
if (process.isMainFrame && location.protocol === "file:" && location.pathname.endsWith("/dist-renderer/index.html")) {
  host.cancelSetup = () => ipcRenderer.invoke("desktop:cancel-setup");
  host.chooseSetupBackendDir = () => ipcRenderer.invoke("desktop:choose-setup-backend-dir");
  host.checkSetupPort = (port) => ipcRenderer.invoke("desktop:check-setup-port", port);
  host.setupLocal = (choice) => ipcRenderer.invoke("desktop:setup-local", choice);
  host.resetToSetup = () => ipcRenderer.invoke("desktop:reset-to-setup");
  host.setConsoleUrl = (url) => ipcRenderer.invoke("desktop:set-console-url", url);
  host.updateDesktopSettings = (patch) => ipcRenderer.invoke("desktop:update-desktop-settings", patch);
  host.openConsole = () => ipcRenderer.invoke("desktop:open-console");
  host.openBackendDir = () => ipcRenderer.invoke("desktop:open-backend-dir");
  host.openExternal = (url) => ipcRenderer.invoke("desktop:open-external", url);
  host.refreshReleaseInfo = () => ipcRenderer.invoke("desktop:refresh-release-info");
  host.updateComponent = (target) => ipcRenderer.invoke("desktop:update-component", target);
  host.configureRenderBrowser = (action) => ipcRenderer.invoke("desktop:configure-render-browser", action);
  host.windowMinimize = () => ipcRenderer.invoke("desktop:window-minimize");
  host.windowToggleMaximize = () => ipcRenderer.invoke("desktop:window-toggle-maximize");
  host.windowClose = () => ipcRenderer.invoke("desktop:window-close");
  host.setActiveView = view => ipcRenderer.invoke("desktop:set-active-view", view);
  host.getLogSources = () => ipcRenderer.invoke("desktop:get-log-sources");
  host.readLog = params => ipcRenderer.invoke("desktop:read-log", params);
  host.setOverlayVisible = visible => ipcRenderer.invoke("desktop:set-overlay-visible", visible);
  host.reloadConsole = () => ipcRenderer.invoke("desktop:reload-console");
  host.openConsoleExternal = () => ipcRenderer.invoke("desktop:open-console-external");
  host.copyText = text => ipcRenderer.invoke("desktop:copy-text", text);
  host.confirmClose = choice => ipcRenderer.invoke("desktop:confirm-close", choice);
  host.dismissInitialKey = () => ipcRenderer.invoke("desktop:dismiss-initial-key");
  host.onNavigateView = callback => subscribe("desktop:navigate-view", callback);
  host.onActionError = callback => subscribe("desktop:action-error", callback);
  host.onPromptClose = callback => subscribe("desktop:prompt-close", callback);
}

contextBridge.exposeInMainWorld("pallasDesktopHost", host);

window.addEventListener("DOMContentLoaded", () => {
  document.documentElement.dataset.pallasDesktop = "true";
});
