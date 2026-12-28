"use strict";

const { contextBridge, ipcRenderer } = require("electron");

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
  onBackendStatus: (callback) => {
    if (typeof callback !== "function") return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("desktop:backend-status", listener);
    return () => ipcRenderer.removeListener("desktop:backend-status", listener);
  },
};

// Setup credentials are only accepted from the packaged local loading page.
if (process.isMainFrame && location.protocol === "file:" && location.pathname.endsWith("/loading.html")) {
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
  host.onNavigateView = (callback) => {
    if (typeof callback !== "function") return () => {};
    const listener = (_event, view) => callback(view);
    ipcRenderer.on("desktop:navigate-view", listener);
    return () => ipcRenderer.removeListener("desktop:navigate-view", listener);
  };
}

contextBridge.exposeInMainWorld("pallasDesktopHost", host);

window.addEventListener("DOMContentLoaded", () => {
  document.documentElement.dataset.pallasDesktop = "true";
});
