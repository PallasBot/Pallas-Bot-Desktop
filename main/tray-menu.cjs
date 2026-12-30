"use strict";

const fs = require("node:fs");
const { updateSettingsFile } = require("../lib/config.cjs");

function createTrayMenu(context) {
  const { state, api, electron, process, APP_NAME, LOGO_PATH } = context;
  const { app, Menu, Tray, clipboard, nativeImage, shell } = electron;

  function setTraySetting(key, menuItem, apply) {
    const next = Boolean(menuItem.checked);
    let applied = false;
    try {
      if (apply) {
        apply(next);
        applied = true;
      }
      updateSettingsFile(state.config.settingsPath, { [key]: next });
      state.config[key] = next;
    } catch (error) {
      api.log(`save ${key} failed: ${error?.message || error}`);
      menuItem.checked = Boolean(state.config[key]);
      if (applied) {
        try {
          apply(menuItem.checked);
        } catch (rollbackError) {
          api.log(`restore ${key} failed: ${rollbackError?.message || rollbackError}`);
        }
      }
    }
    api.sendStatus();
  }

  function canAutoLaunch() {
    return process.platform === "darwin" || (process.platform === "win32" &&
      (!process.env.PORTABLE_EXECUTABLE_DIR || Boolean(process.env.PORTABLE_EXECUTABLE_FILE)));
  }

  function setAutoLaunch(openAtLogin) {
    const file = process.platform === "win32" && process.env.PORTABLE_EXECUTABLE_FILE;
    app.setLoginItemSettings(file ? { openAtLogin, path: file } : { openAtLogin });
  }

  function openDesktopSettingsView() {
    api.showMainWindow();
    api.setActiveView("settings");
  }

  function showConsoleOrHome() {
    api.showMainWindow();
    if (state.restoringWindow) return;
    api.setActiveView(state.consoleReady ? "console" : "home");
  }

  function updateTrayMenu() {
    if (!state.tray || state.tray.isDestroyed?.()) return;
    const backendStatus = state.backend?.getStatus();
    const managed = Boolean(backendStatus?.managed);
    const targetDir = state.config?.backendCwd || state.installLayout?.backendDir || "";
    const backendLogDir = api.backendLogsDir();
    let backendDirExists = false;
    try {
      backendDirExists = fs.statSync(targetDir, { throwIfNoEntry: false })?.isDirectory() ?? false;
    } catch {
      /* unavailable directory */
    }
    const update = state.availableUpdate;
    const initialKey = api.readInitialLoginKey();
    const contextMenu = Menu.buildFromTemplate([
      ...(update?.hasUpdate ? [
        {
          label: update.asset ? `发现新版本 ${update.tag}（前往更新）` : `发现新版本 ${update.tag}（前往下载）`,
          click: () => (update.asset ? openDesktopSettingsView() : api.openExternalUrl(update.url)),
        },
        { type: "separator" },
      ] : []),
      { label: "显示 Pallas-Bot", click: showConsoleOrHome },
      ...(initialKey ? [{
        label: "复制初始登录密钥",
        click: () => {
          if (clipboard && typeof clipboard.writeText === "function") {
            clipboard.writeText(initialKey.key);
          }
        },
      }] : []),
      {
        label: "重新加载控制台",
        click: () => {
          if (state.sleepingWindow) {
            api.showMainWindow();
            if (state.consoleReady) return api.setActiveView("console");
          }
          return api.reloadConsole();
        },
      },
      {
        label: "停止后端",
        enabled: Boolean(!state.setupTask && (backendStatus?.running || (state.consoleReady && state.config?.backendCwd && api.isLocalConsoleUrl()))),
        click: () => {
          void api.stopBackendAction();
        },
      },
      {
        label: "重启托管后端",
        enabled: managed && !state.setupTask && (Boolean(backendStatus?.running) || !state.consoleReady),
        click: () => {
          if (state.sleepingWindow) api.showMainWindow();
          void api.restartBackend();
        },
      },
      {
        label: "桌面设置…",
        click: () => {
          void openDesktopSettingsView();
        },
      },
      {
        label: "选择后端安装目录…",
        click: () => {
          api.showMainWindow();
          void api.chooseBackendDir().then(result => {
            if (!result.error || !state.mainWindow || state.mainWindow.isDestroyed()) return;
            api.setActiveView("home");
            state.mainWindow.webContents.send("desktop:action-error", result.error);
          });
        },
      },
      ...(state.installLayout ? [{
        label: "返回首次设置…",
        enabled: !state.setupTask && !state.setup && !state.componentUpdate?.running,
        click: () => {
          api.showMainWindow();
          void api.resetToSetup();
        },
      }] : []),
      { type: "separator" },
      {
        label: "打开后端目录",
        enabled: backendDirExists,
        click: () => { void shell.openPath(targetDir); },
      },
      {
        label: "打开后端日志目录",
        enabled: Boolean(backendLogDir),
        click: () => { void shell.openPath(backendLogDir); },
      },
      {
        label: "打开桌面日志目录",
        click: () => {
          fs.mkdirSync(state.logDir, { recursive: true });
          void shell.openPath(state.logDir);
        },
      },
      { type: "separator" },
      {
        label: "启动应用时自动启动后端",
        type: "checkbox",
        checked: Boolean(state.config?.autoStartBackend),
        click: (menuItem) => setTraySetting("autoStartBackend", menuItem),
      },
      {
        label: "关闭窗口时最小化到托盘",
        type: "checkbox",
        checked: Boolean(state.config?.closeToTray),
        click: (menuItem) => setTraySetting("closeToTray", menuItem),
      },
      {
        label: "开机自启",
        type: "checkbox",
        checked: Boolean(state.config?.autoLaunch),
        enabled: canAutoLaunch(),
        click: (menuItem) => setTraySetting("autoLaunch", menuItem, setAutoLaunch),
      },
      { type: "separator" },
      {
        label: "退出",
        click: () => {
          state.quitting = true;
          app.quit();
        },
      },
    ]);
    state.tray.setContextMenu(contextMenu);
  }

  function destroyTray() {
    const tray = state.tray;
    state.tray = null;
    tray?.destroy?.();
  }

  function createTray() {
    if (state.config.disableTray) return;
    try {
      const source = nativeImage.createFromPath(LOGO_PATH);
      const trayIcon = source.isEmpty() ? source : source.resize({ width: 16, height: 16 });
      state.tray = new Tray(trayIcon);
      state.tray.setToolTip(APP_NAME);
      state.tray.on("click", showConsoleOrHome);
      state.trayMenuDirty = true;
      updateTrayMenu();
    } catch (error) {
      api.log(`tray unavailable: ${error?.message || error}`);
      state.tray = null;
    }
  }

  function configureApplicationMenu() {
    const template = [];
    if (process.platform === "darwin") {
      template.push({
        label: APP_NAME,
        submenu: [
          { role: "about" },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "unhide" },
          { type: "separator" },
          { role: "quit" },
        ],
      });
      template.push({
        label: "编辑",
        submenu: [
          { role: "undo" },
          { role: "redo" },
          { type: "separator" },
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          { role: "selectAll" },
        ],
      });
    }
    template.push({
      label: "视图",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    });
    if (process.platform === "darwin") template.push({ role: "windowMenu" });
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  }

  return {
    canAutoLaunch,
    setAutoLaunch,
    updateTrayMenu,
    destroyTray,
    createTray,
    configureApplicationMenu,
  };
}

module.exports = { createTrayMenu };
