"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { installedWindows, isCurrentUserInstall } = require("./lib/first-run.cjs");
const { resolveLayout } = require("./installer/bootstrap.cjs");
const { resolveConfig } = require("./lib/config.cjs");
const { pathToFileURL } = require("node:url");
const { createState, TimerRegistry } = require("./main/state.cjs");
const { createAutoUpdate } = require("./main/auto-update.cjs");
const { createStatus } = require("./main/status.cjs");
const { createWindowView } = require("./main/window-view.cjs");
const { createBackendService } = require("./main/backend-service.cjs");
const { createTrayMenu } = require("./main/tray-menu.cjs");
const { createSetupService } = require("./main/setup-service.cjs");
const { createIpc } = require("./main/ipc.cjs");

const TITLEBAR_HEIGHT = 40;
const APP_NAME = "Pallas-Bot";
const LOADING_PAGE = path.join(__dirname, "dist-renderer", "index.html");
const LOADING_URL = pathToFileURL(LOADING_PAGE).href;
const LOGO_PATH = path.join(__dirname, "assets", "icon.png");

function createDesktopApp(deps = {}) {
  const electron = deps.electron ?? require("electron");
  const process = deps.process ?? globalThis.process;
  const state = createState();
  const timers = new TimerRegistry(deps.clock);
  const api = { state, timers, log, start };
  const context = {
    state, timers, api, electron, process, rootDir: __dirname,
    APP_NAME, TITLEBAR_HEIGHT, LOADING_PAGE, LOADING_URL, LOGO_PATH,
    fetch: deps.fetch ?? globalThis.fetch,
    checkSetupPort: deps.checkSetupPort ?? require("./lib/first-run.cjs").checkSetupPort,
    detect: deps.detect ?? require("./lib/detect.cjs"),
    detectRenderBrowser: deps.detectRenderBrowser ?? require("./lib/render-browser.cjs").detectRenderBrowser,
    spawnInstaller: deps.spawnInstaller ?? null,
    windowSleepDelayMs: deps.windowSleepDelayMs ?? 300000,
    consoleSuspendDelayMs: deps.consoleSuspendDelayMs ?? 45000,
  };
  Object.assign(api, createStatus(context), createAutoUpdate(context));
  Object.assign(api, createWindowView(context));
  Object.assign(api, createBackendService(context));
  Object.assign(api, createTrayMenu(context));
  Object.assign(api, createSetupService(context));
  Object.assign(api, createIpc(context));
  const { app } = electron;

  function log(message) {
    const line = `[${new Date().toISOString()}] ${message}`;
    console.log(line);
    if (!state.logFile) return;
    try {
      fs.mkdirSync(path.dirname(state.logFile), { recursive: true });
      fs.appendFileSync(state.logFile, `${line}\n`, "utf8");
    } catch {
      /* ignore log failures */
    }
  }

  async function onReady() {
    app.setName(APP_NAME);
    const userDataDir = app.getPath("userData");
    state.config = resolveConfig({
      argv: process.argv.slice(app.isPackaged ? 1 : 2),
      env: process.env,
      userDataDir,
    });
    state.logDir = path.join(userDataDir, "logs");
    state.logFile = path.join(state.logDir, "desktop.log");
    fs.mkdirSync(state.logDir, { recursive: true });
    if (installedWindows({
      platform: process.platform, packaged: app.isPackaged, env: process.env, resourcesPath: process.resourcesPath,
    })) {
      state.installLayout = {
        ...resolveLayout(), settingsPath: state.config.settingsPath, logFile: path.join(state.logDir, "install.log"),
        currentUser: isCurrentUserInstall(process.resourcesPath),
      };
    }
    log(
      `starting app=${app.getVersion()} electron=${process.versions.electron} platform=${process.platform} url=${state.config.consoleUrl}`,
    );

    if (state.config.autoLaunch && api.canAutoLaunch()) {
      try {
        api.setAutoLaunch(true);
      } catch (error) {
        log(`auto-launch unavailable: ${error?.message || error}`);
      }
    }

    state.resumeBackend = api.consumeUpdateResume(process.argv);
    api.setupBackendManager();

    api.registerIpcHandlers();
    api.configureApplicationMenu();
    api.applyWindowTheme();
    api.createWindow();
    api.createTray();
    if (state.resumeToTray && state.tray) api.hideToTray();

    if (state.config.smokeTest) {
      timers.setTimeout(() => {
        if (!state.quitting) {
          log("smoke test timeout");
          state.quitting = true;
          const finish = () => app.exit(2);
          if (state.backend?.isRunning()) {
            void state.backend.stopAndWait(2500, 1500).finally(finish);
          } else {
            finish();
          }
        }
      }, 75000);
    } else {
      api.scheduleUpdateCheck();
      void api.refreshDesktopUpdateInfo();
    }
  }

  function start() {
    const hasLock = app.requestSingleInstanceLock();
    if (!hasLock) {
      app.quit();
    } else {
      app.on("second-instance", () => api.showMainWindow());
      app.on("before-quit", (event) => {
        if (state.autoDownload && !state.installingDesktop) state.autoDownload.abort();
        if (state.setupTask || (state.componentUpdate?.running && !state.desktopUpdateLaunching &&
            (!state.autoDownload || state.installingDesktop))) {
          event.preventDefault();
          state.quitting = false;
          return;
        }
        state.quitting = true;
        ++state.loadGeneration;
        ++state.detectionGeneration;
        api.resetHealthPolling();
        timers.clearAll();
        api.destroyTray();
        api.disposeConsoleView();
        const hasLocalToStop = !state.desktopUpdateLaunching && Boolean(state.backend?.isRunning() || (state.config?.backendCwd && api.isLocalConsoleUrl() && (state.consoleReady || api.hasLocalBackendPidFiles())));
        if (state.shutdownComplete || (!state.shutdownInProgress && !hasLocalToStop)) return;
        event.preventDefault();
        if (state.shutdownInProgress) return;
        state.shutdownInProgress = true;
        if (state.mainWindow && !state.mainWindow.isDestroyed()) {
          if (!state.mainWindow.isVisible()) state.mainWindow.show();
          api.syncConsoleViewBounds();
          const contents = state.mainWindow.webContents;
          if (!contents.isDestroyed() && contents.getURL() === LOADING_URL) {
            contents.send("desktop:backend-status", api.buildStatus());
          }
        }
        void api.stopConfiguredLocalBackend().finally(() => {
          state.shutdownComplete = true;
          app.quit();
        });
      });
      app.on("window-all-closed", () => {
        if (state.sleepingWindow && state.tray) return;
        if (process.platform !== "darwin") app.quit();
      });
      app.on("activate", () => {
        api.showMainWindow();
      });
      app.whenReady().then(onReady).catch((error) => {
        log(`startup failed: ${error?.stack || error}`);
        app.exit(1);
      });
    }
  }

  return api;
}

module.exports = { createDesktopApp };

// Electron can import the CommonJS entry through its ESM loader.
if (require.main === module || (process.type === "browser" && !process.env.NODE_TEST_CONTEXT)) {
  createDesktopApp().start();
}
