"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { updateSettingsFile } = require("../lib/config.cjs");

function createWindowView(context) {
  const { state, api, electron, timers, process, rootDir, APP_NAME, TITLEBAR_HEIGHT, LOADING_PAGE, LOADING_URL, LOGO_PATH, consoleSuspendDelayMs } = context;
  const { app, BrowserWindow, WebContentsView, nativeTheme, nativeImage, shell } = electron;

  const pendingPages = new WeakMap();

  async function showLoadingPage() {
    const win = state.mainWindow;
    if (!win || win.isDestroyed()) return;
    if (pendingPages.has(win)) return pendingPages.get(win);
    if (win.webContents.getURL() === LOADING_URL) return;
    const loading = win.loadFile(LOADING_PAGE).catch((error) => {
      api.log(`failed to load loading page: ${error?.message || error}`);
    }).finally(() => pendingPages.delete(win));
    pendingPages.set(win, loading);
    return loading;
  }

  function readInitialLoginKey() {
    const targetDir = state.config?.backendCwd || state.installLayout?.backendDir || "";
    if (!targetDir) return null;
    const filePath = path.join(targetDir, "data", "pallas_console", "default_login_password.txt");
    try {
      if (!fs.existsSync(filePath)) return null;
      const key = fs.readFileSync(filePath, "utf8").trim();
      return key ? { key, filePath } : null;
    } catch {
      return null;
    }
  }

  function promptInitialLoginKeyIfNeeded() {
    if (state.config?.smokeTest || !state.mainWindow || state.mainWindow.isDestroyed() || !api.isLocalConsoleUrl()) return;
    const info = readInitialLoginKey();
    if (!info || state.announcedInitialKeyPath === info.filePath) return;
    state.announcedInitialKeyPath = info.filePath;
    state.initialLoginKey = info;
    setOverlayVisible(true);
    state.trayMenuDirty = true;
    api.sendStatus();
  }

  function cancelSuspension() {
    timers.clearTimeout(state.suspendTimer);
    state.suspendTimer = null;
    timers.clearTimeout(state.sleepTimer);
    state.sleepTimer = null;
  }

  function canSuspend() {
    const win = state.mainWindow;
    return state.hiddenToTray && win && !win.isDestroyed() && !win.isVisible() &&
      !state.choosingBackend && !state.setupTask && !state.overlayVisible && !state.closePromptOpen &&
      !state.componentUpdate?.running && !state.desktopUpdateLaunching &&
      !state.config.smokeTest && !state.quitting && !state.shutdownInProgress && state.consoleReady;
  }

  function sleepWindow() {
    state.sleepTimer = null;
    if (!canSuspend() || !state.tray || state.tray.isDestroyed?.() || state.setup) return;
    const win = state.mainWindow;
    cancelSuspension();
    suspendConsoleView();
    state.sleepingWindow = { bounds: win.getNormalBounds(), maximized: win.isMaximized() };
    win.destroy();
  }

  function hideToTray() {
    cancelSuspension();
    state.mainWindow.hide();
    state.hiddenToTray = true;
    api.slowHealthPolling();
    state.suspendTimer = timers.setTimeout(() => {
      state.suspendTimer = null;
      if (canSuspend()) suspendConsoleView();
    }, consoleSuspendDelayMs);
    state.sleepTimer = timers.setTimeout(sleepWindow, context.windowSleepDelayMs);
  }

  function showMainWindow() {
    cancelSuspension();
    state.hiddenToTray = false;
    api.resetHealthPolling();
    if (state.quitting || state.shutdownInProgress) return;
    if (!state.mainWindow || state.mainWindow.isDestroyed()) {
      createWindow();
      return;
    }
    if (state.restoringWindow) return;
    if (state.mainWindow.isMinimized()) state.mainWindow.restore();
    state.mainWindow.show();
    state.mainWindow.focus();
    void resumeConsoleView();
  }

  function openExternalUrl(url) {
    if (!/^https?:\/\//i.test(url) && !/^mailto:/i.test(url)) return;
    void shell.openExternal(url);
  }

  function isConsoleUrl(url) {
    try {
      const target = new URL(url);
      if (!state.config || target.origin !== state.config.origin) return false;
      const basePath = new URL(state.config.consoleUrl).pathname;
      if (basePath === "/") return true;
      const base = basePath.replace(/\/$/, "");
      return target.pathname === base || target.pathname.startsWith(`${base}/`);
    } catch {
      return false;
    }
  }

  function windowBackground() {
    const dark = state.config.theme === "dark" || (state.config.theme === "system" && nativeTheme?.shouldUseDarkColors);
    return dark ? "#141416" : "#fcfcfc";
  }

  function webPreferences() {
    return {
      preload: path.join(rootDir, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    };
  }

  function guardNavigation(contents, allowed) {
    contents.setWindowOpenHandler(({ url }) => {
      openExternalUrl(url);
      return { action: "deny" };
    });
    const intercept = (event, url) => {
      if (allowed(url)) return;
      event.preventDefault();
      openExternalUrl(url);
    };
    contents.on("will-redirect", intercept);
    contents.on("will-navigate", intercept);
  }

  function syncConsoleViewBounds() {
    if (!state.consoleView || !state.mainWindow || state.mainWindow.isDestroyed()) return;
    const visible = state.consoleReady && state.activeView === "console" && !state.overlayVisible && !state.shutdownInProgress;
    if (visible) {
      const { width, height } = state.mainWindow.getContentBounds();
      state.consoleView.setBounds({
        x: 0,
        y: TITLEBAR_HEIGHT,
        width,
        height: Math.max(0, height - TITLEBAR_HEIGHT),
      });
    }
    state.consoleView.setVisible(visible);
  }

  function setActiveView(view) {
    if (!["home", "settings", "logs", "console"].includes(view) || (view === "console" && !state.consoleReady)) {
      return { ok: false, error: "当前视图不可用。" };
    }
    state.activeView = view;
    if (view === "console" && !state.hiddenToTray) void resumeConsoleView();
    if (view === "settings") api.prefetchLatestReleaseInfo();
    syncConsoleViewBounds();
    const contents = state.mainWindow?.webContents;
    if (contents && !contents.isDestroyed() && contents.getURL() === LOADING_URL) {
      contents.send("desktop:navigate-view", view);
    }
    api.sendStatus();
    return { ok: true };
  }

  function setOverlayVisible(visible) {
    state.overlayVisible = Boolean(visible || state.closePromptOpen || state.initialLoginKey);
    syncConsoleViewBounds();
  }

  function consoleUnavailable() {
    ++state.loadGeneration;
    state.consoleReady = false;
    state.suspendedConsoleUrl = "";
    state.trayMenuDirty = true;
    if (state.activeView === "console") state.activeView = "home";
    syncConsoleViewBounds();
    api.sendStatus();
  }

  function consoleLoadFailed(contents, message) {
    if (contents !== state.consoleView?.webContents || !state.consoleReady || state.quitting) return;
    state.healthMessage = message || "页面加载失败";
    state.loadedConsoleUrl = "";
    consoleUnavailable();
    const generation = state.loadGeneration;
    timers.setTimeout(() => {
      if (generation === state.loadGeneration) void api.ensureConsole({ force: true });
    }, 1000);
  }

  function finishSmokeTest(contents) {
    const url = contents.getURL();
    if (!state.config.smokeTest || !isConsoleUrl(url)) return;
    api.log(`smoke test loaded ${url}`);
    timers.setTimeout(() => {
      state.quitting = true;
      const finish = () => app.exit(0);
      if (state.backend?.isRunning()) {
        void state.backend.stopAndWait(2500, 1500).finally(finish);
      } else {
        finish();
      }
    }, 300);
  }

  function ensureConsoleView() {
    if (!state.mainWindow || state.mainWindow.isDestroyed() || typeof WebContentsView !== "function") return null;
    if (state.consoleView && !state.consoleView.webContents.isDestroyed()) return state.consoleView;
    state.consoleView = new WebContentsView({ webPreferences: webPreferences() });
    state.consoleView.setVisible(false);
    state.consoleView.setBackgroundColor?.(windowBackground());
    state.mainWindow.contentView.addChildView(state.consoleView);
    const contents = state.consoleView.webContents;
    const generation = ++state.consoleViewGeneration;
    guardNavigation(contents, isConsoleUrl);
    contents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
      if (generation !== state.consoleViewGeneration || !isMainFrame || code === -3) return;
      api.log(`did-fail-load url=${url} code=${code} description=${description}`);
      consoleLoadFailed(contents, description);
    });
    contents.on("did-finish-load", () => {
      if (generation === state.consoleViewGeneration) finishSmokeTest(contents);
    });
    state.loadedConsoleUrl = "";
    return state.consoleView;
  }

  function disposeConsoleView() {
    cancelSuspension();
    suspendConsoleView();
    state.suspendedConsoleUrl = "";
    state.initialLoginKey = null;
    state.announcedInitialKeyPath = "";
    setOverlayVisible(false);
  }

  function suspendConsoleView() {
    const view = state.consoleView;
    ++state.consoleViewGeneration;
    state.consoleView = null;
    state.loadedConsoleUrl = "";
    if (!view || view.webContents.isDestroyed()) return;
    const url = view.webContents.getURL();
    state.suspendedConsoleUrl = isConsoleUrl(url) ? url : "";
    if (state.mainWindow && !state.mainWindow.isDestroyed()) state.mainWindow.contentView.removeChildView(view);
    view.webContents.close();
  }

  async function resumeConsoleView() {
    if (state.activeView !== "console" || !state.consoleReady || state.consoleView ||
        state.quitting || state.shutdownInProgress) return;
    const view = ensureConsoleView();
    if (!view) return;
    const generation = state.consoleViewGeneration;
    const target = state.suspendedConsoleUrl || state.config.consoleUrl;
    state.suspendedConsoleUrl = "";
    try {
      await view.webContents.loadURL(target);
    } catch (error) {
      if (generation === state.consoleViewGeneration) consoleLoadFailed(view.webContents, error.message);
      return;
    }
    if (generation !== state.consoleViewGeneration || !state.consoleReady || state.quitting) return;
    state.loadedConsoleUrl = target;
    syncConsoleViewBounds();
  }

  async function displayConsole(generation = state.loadGeneration) {
    if (state.sleepingWindow && !state.mainWindow && generation === state.loadGeneration && !state.quitting) {
      state.consoleReady = true;
      if (state.activeView === "home") state.activeView = "console";
      state.trayMenuDirty = true;
      api.finishStartup("ready");
      return;
    }
    const view = ensureConsoleView();
    if (!view) return;
    const contents = view.webContents;
    const target = state.config.consoleUrl;
    const load = state.loadedConsoleUrl !== target;
    api.advanceStartup("loading");
    if (load) {
      api.log(`backend ready, loading ${target}`);
      try {
        await contents.loadURL(target);
      } catch (error) {
        if (generation !== state.loadGeneration || state.quitting || contents !== state.consoleView?.webContents) return;
        state.healthMessage = "控制台页面加载失败";
        state.loadedConsoleUrl = "";
        api.finishStartup("failed");
        consoleUnavailable();
        return;
      }
    }
    if (generation !== state.loadGeneration || state.quitting || contents !== state.consoleView?.webContents || state.startup?.phase === "failed") return;
    state.loadedConsoleUrl = target;
    state.consoleReady = true;
    state.setup = null;
    state.trayMenuDirty = true;
    api.finishStartup("ready");
    promptInitialLoginKeyIfNeeded();
    setActiveView("console");
  }

  function reloadConsole() {
    if (state.consoleReady && state.consoleView) {
      state.consoleView.webContents.reload();
    } else {
      state.detectionAttempted = false;
      void api.ensureConsole({ force: true });
    }
    return { ok: true };
  }

  function handleWindowClose(event) {
    if (state.quitting) return;
    event.preventDefault();
    if (state.setupTask) {
      if (state.config.closeToTray && state.tray) hideToTray();
      else state.mainWindow.minimize();
      return;
    }
    if (!state.tray || state.config.disableTray || state.config.closeActionConfirmed) {
      if (state.tray && !state.config.disableTray && state.config.closeToTray) hideToTray();
      else app.quit();
      return;
    }
    if (state.closePromptOpen) return;
    state.closePromptOpen = true;
    showMainWindow();
    setOverlayVisible(true);
    state.mainWindow.webContents.send("desktop:prompt-close");
  }

  function confirmClose(choice) {
    if (!state.closePromptOpen || !["tray", "quit", "cancel"].includes(choice?.action)) {
      return { ok: false, error: "无效的关闭操作。" };
    }
    const { action, remember } = choice;
    if (action !== "cancel" && remember === true) {
      const patch = { closeToTray: action === "tray", closeActionConfirmed: true };
      try {
        updateSettingsFile(state.config.settingsPath, patch);
        Object.assign(state.config, patch);
        state.trayMenuDirty = true;
      } catch (error) {
        return { ok: false, error: error.message };
      }
    }
    state.closePromptOpen = false;
    setOverlayVisible(false);
    api.sendStatus();
    if (action === "tray") hideToTray();
    if (action === "quit") app.quit();
    return { ok: true };
  }

  function bindWindowContents(win) {
    guardNavigation(win.webContents, url => url === LOADING_URL);
    win.webContents.on("did-finish-load", () => {
      if (win !== state.mainWindow) return;
      setOverlayVisible(false);
      api.sendStatus();
      if (state.closePromptOpen) win.webContents.send("desktop:prompt-close");
    });
    let maximized = win.isMaximized();
    for (const name of ["resize", "maximize", "unmaximize", "enter-full-screen", "leave-full-screen"]) {
      win.on(name, () => {
        if (win !== state.mainWindow) return;
        syncConsoleViewBounds();
        const next = win.isMaximized();
        if (next === maximized) return;
        maximized = next;
        api.sendStatus();
      });
    }
  }

  function createWindow() {
    const sleeping = state.sleepingWindow;
    const icon = nativeImage.createFromPath(LOGO_PATH);
    state.mainWindow = new BrowserWindow({
      width: 1360,
      height: 900,
      ...sleeping?.bounds,
      minWidth: 960,
      minHeight: 640,
      show: false,
      title: APP_NAME,
      icon: icon.isEmpty() ? undefined : icon,
      autoHideMenuBar: true,
      ...(process.platform === "darwin" ? { titleBarStyle: "hiddenInset" } : { frame: false }),
      backgroundColor: windowBackground(),
      webPreferences: webPreferences(),
    });

    state.sleepingWindow = null;
    state.restoringWindow = Boolean(sleeping);
    const win = state.mainWindow;
    win.once("ready-to-show", () => {
      if (win !== state.mainWindow) return;
      state.restoringWindow = false;
      if (state.hiddenToTray || state.quitting) return;
      if (sleeping?.maximized) win.maximize();
      win.show();
      if (state.config.openDevTools) win.webContents.openDevTools({ mode: "detach" });
    });
    bindWindowContents(win);
    win.on("close", handleWindowClose);
    win.on("closed", () => {
      if (win !== state.mainWindow) return;
      state.mainWindow = null;
      state.restoringWindow = false;
      if (state.sleepingWindow) return;
      disposeConsoleView();
      ++state.loadGeneration;
      state.consoleReady = false;
    });
    void showLoadingPage().then(() => {
      if (win !== state.mainWindow || state.quitting) return;
      return sleeping ? resumeConsoleView() : api.ensureConsole();
    });
  }

  function applyWindowTheme() {
    if (nativeTheme) nativeTheme.themeSource = state.config.theme;
    state.mainWindow?.setBackgroundColor?.(windowBackground());
    state.consoleView?.setBackgroundColor?.(windowBackground());
  }

  return {
    showLoadingPage,
    readInitialLoginKey,
    hideToTray,
    suspendConsoleView,
    resumeConsoleView,
    showMainWindow,
    openExternalUrl,
    syncConsoleViewBounds,
    setActiveView,
    setOverlayVisible,
    consoleUnavailable,
    ensureConsoleView,
    disposeConsoleView,
    displayConsole,
    reloadConsole,
    confirmClose,
    createWindow,
    applyWindowTheme,
  };
}

module.exports = { createWindowView };
