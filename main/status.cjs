"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { isPallasBotDir } = require("../lib/detect.cjs");
const { readBackendRenderStatus } = require("../lib/render-browser.cjs");

function createStatus(context) {
  const { state, api, timers, electron, process, LOADING_URL, detectRenderBrowser } = context;
  const { app } = electron;

  function desktopInstallMode() {
    if (process.platform !== "win32") return "none";
    if (state.installLayout) return "nsis";
    if (app?.isPackaged && process.env?.PORTABLE_EXECUTABLE_FILE) return "portable";
    return "none";
  }

  let cache;
  let broadcastTimer = null;
  let lastTrayFields = "";

  function invalidateStatusCache() {
    cache = null;
    state.trayMenuDirty = true;
  }

  function localStatus() {
    const dir = state.config?.backendCwd || state.installLayout?.backendDir || "";
    const now = Date.now();
    if (!cache || cache.dir !== dir || now >= cache.expiresAt) {
      cache = {
        dir,
        expiresAt: now + 5000,
        versions: readLocalComponentVersions(),
        logs: findBackendLogsDir(),
        renderStatus: readBackendRenderStatus(dir, {
          platform: process.platform,
          env: process.env,
          playwrightDir: state.installLayout?.playwrightDir,
          detectBrowser: typeof detectRenderBrowser === "function" ? detectRenderBrowser : undefined,
        }),
      };
    }
    return cache;
  }

  function backendLogsDir() {
    return localStatus().logs;
  }

  function liveWindow() {
    return state.mainWindow?.isDestroyed() ? null : state.mainWindow;
  }

  function sendStatus() {
    if (broadcastTimer !== null || state.quitting || (!state.mainWindow && !state.tray)) return;
    broadcastTimer = timers.setTimeout(() => {
      broadcastTimer = null;
      if (state.quitting) return;
      const status = buildStatus();
      const contents = liveWindow()?.webContents;
      if (contents && !contents.isDestroyed() && contents.getURL() === LOADING_URL) {
        contents.send("desktop:backend-status", status);
      }
      if (!state.tray || state.tray.isDestroyed?.()) return;
      const fields = JSON.stringify([
        status.backend.managed, status.backend.running, status.backendDir, status.consoleReady,
        status.autoStartBackend, status.closeToTray, status.autoLaunch, status.availableUpdate?.tag,
        status.availableUpdate?.asset?.name, status.canResetToSetup, status.componentUpdate?.running,
        backendLogsDir(), status.consoleUrl,
      ]);
      if (state.trayMenuDirty || fields !== lastTrayFields) {
        lastTrayFields = fields;
        state.trayMenuDirty = false;
        api.updateTrayMenu();
      }
    }, 50);
  }

  function readLocalComponentVersions() {
    const dir = state.config?.backendCwd || state.installLayout?.backendDir || "";
    if (!dir || !isPallasBotDir(dir)) return null;
    let bot = "";
    let webui = "";
    const isGitRepo = fs.existsSync(path.join(dir, ".git"));
    try {
      const toml = fs.readFileSync(path.join(dir, "pyproject.toml"), "utf8");
      const m = toml.match(/^\s*version\s*=\s*["']([^"']+)["']/m);
      if (m) bot = m[1].startsWith("v") ? m[1] : `v${m[1]}`;
    } catch {
      /* ignore */
    }
    try {
      const raw = fs.readFileSync(path.join(dir, "data", "pb_webui", "public-react", "console-version.json"), "utf8");
      const parsed = JSON.parse(raw);
      if (typeof parsed?.version === "string" && parsed.version.trim()) webui = parsed.version.trim();
    } catch {
      /* ignore */
    }
    return { bot, webui, isGitRepo };
  }

  function buildStatus(extra = {}) {
    const backendStatus = state.backend
      ? state.backend.getStatus()
      : {
          managed: false,
          running: false,
          pid: null,
          command: null,
          args: [],
          cwd: null,
          logFile: null,
          lastExit: null,
          lastError: null,
        };
    return {
      appVersion: app.getVersion(),
      electronVersion: process.versions.electron,
      platform: process.platform,
      arch: process.arch,
      consoleUrl: state.config?.consoleUrl ?? "",
      healthUrl: state.config?.healthUrl ?? "",
      consoleReady: state.consoleReady,
      activeView: state.activeView,
      windowMaximized: Boolean(liveWindow()?.isMaximized?.()),
      initialLoginKey: state.initialLoginKey,
      closePromptOpen: state.closePromptOpen,
      releaseInfoFetching: state.releaseInfoFetching,
      healthMessage: state.healthMessage,
      startup: api.startupSnapshot(),
      backend: backendStatus,
      backendDir: state.config?.backendCwd || null,
      detectionSource: state.detection?.source ?? null,
      logDir: state.logDir,
      logFile: state.logFile,
      closeToTray: state.config?.closeToTray ?? false,
      closeActionConfirmed: state.config?.closeActionConfirmed ?? false,
      canAutoUpdate: api.canAutoUpdate(),
      autoUpdateDesktop: api.canAutoUpdate() && Boolean(state.config?.autoUpdateDesktop),
      autoStartBackend: state.config?.autoStartBackend ?? false,
      autoLaunch: state.config?.autoLaunch ?? false,
      theme: state.config?.theme ?? "system",
      canAutoLaunch: api.canAutoLaunch(),
      availableUpdate: state.availableUpdate,
      desktopInstallMode: desktopInstallMode(),
      latestReleaseInfo: state.latestReleaseInfo,
      localVersions: localStatus().versions,
      renderStatus: localStatus().renderStatus,
      componentUpdate: state.componentUpdate,
      hasBackendLogs: Boolean(backendLogsDir()),
      canResetToSetup: Boolean(state.installLayout && !state.setupTask && !state.setup),
      shuttingDown: Boolean(state.shutdownInProgress),
      ...(state.setup ? { setup: state.setup } : {}),
      ...extra,
    };
  }

  function findBackendLogsDir() {
    const targetDir = state.config?.backendCwd || state.installLayout?.backendDir || "";
    if (!targetDir) return "";
    for (const rel of [path.join("data", "pallas_unified", "logs"), path.join("data", "bot"), "data"]) {
      const full = path.join(targetDir, rel);
      try {
        if (fs.statSync(full, { throwIfNoEntry: false })?.isDirectory()) return full;
      } catch {
        /* ignore */
      }
    }
    return "";
  }

  return {
    desktopInstallMode,
    invalidateStatusCache,
    sendStatus,
    buildStatus,
    backendLogsDir,
  };
}

module.exports = { createStatus };
