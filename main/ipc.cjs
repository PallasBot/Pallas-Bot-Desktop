"use strict";

const fs = require("node:fs");
const { trustedSetupSender } = require("../lib/first-run.cjs");
const { normalizeConsoleUrl, updateSettingsFile } = require("../lib/config.cjs");
const { desktopLogPaths, resolveLogSources, readLogChunk } = require("../lib/logs.cjs");

function createIpc(context) {
  const { state, api, electron, LOADING_URL, checkSetupPort } = context;
  const { app, clipboard, ipcMain, shell } = electron;

  function trustedShell(event) {
    return trustedSetupSender(event, state.mainWindow?.webContents, LOADING_URL);
  }

  function registerShellHandlers() {
    function handle(channel, action) {
      ipcMain.handle(`desktop:${channel}`, (event, value) => {
        if (!trustedShell(event)) {
          return { ok: false, error: "仅桌面窗口可执行此操作。" };
        }
        return action(value) ?? { ok: true };
      });
    }
    handle("window-minimize", () => state.mainWindow.minimize());
    handle("window-toggle-maximize", () => {
      if (state.mainWindow.isMaximized()) state.mainWindow.unmaximize();
      else state.mainWindow.maximize();
    });
    handle("window-close", () => state.mainWindow.close());
    handle("set-active-view", api.setActiveView);
    handle("set-overlay-visible", api.setOverlayVisible);
    handle("reload-console", api.reloadConsole);
    handle("open-console", () => state.consoleReady ? api.setActiveView("console") : api.reloadConsole());
    handle("open-console-external", async () => {
      await shell.openExternal(state.config.consoleUrl);
      return { ok: true };
    });
    handle("copy-text", text => {
      if (typeof text !== "string") return { ok: false, error: "复制内容无效。" };
      clipboard.writeText(text);
    });
    handle("confirm-close", api.confirmClose);
    handle("dismiss-initial-key", () => {
      state.initialLoginKey = null;
      api.setOverlayVisible(false);
      api.sendStatus();
    });
  }

  function registerIpcHandlers() {
    registerShellHandlers();
    ipcMain.handle("desktop:get-status", event => {
      const trusted = trustedShell(event);
      return api.buildStatus(trusted ? {} : { initialLoginKey: null, startup: null });
    });
    ipcMain.handle("desktop:get-log-sources", event => {
      if (!trustedShell(event)) return [];
      return resolveLogSources({
        logDir: state.logDir,
        installLogFile: state.installLayout?.logFile,
        backendLogsDir: api.backendLogsDir(),
      });
    });
    ipcMain.handle("desktop:read-log", (event, params) => {
      if (!trustedShell(event)) {
        return { exists: false, reset: true, offset: 0, size: 0, lines: [], truncated: false };
      }
      const sourceId = params?.sourceId;
      if (typeof sourceId !== "string") {
        return { exists: false, reset: true, offset: 0, size: 0, lines: [], truncated: false };
      }
      const desktopLogs = {
        logDir: state.logDir,
        installLogFile: state.installLayout?.logFile,
      };
      const paths = desktopLogPaths(desktopLogs);
      let filePath = Object.hasOwn(paths, sourceId) ? paths[sourceId] : "";
      if (sourceId === "bot-runtime") {
        filePath = resolveLogSources({ ...desktopLogs, backendLogsDir: api.backendLogsDir() })
          .find(item => item.id === sourceId)?.filePath;
      }
      return readLogChunk(filePath, { offset: params?.offset ?? null });
    });
    ipcMain.handle("desktop:setup-local", api.startFirstRun);
    ipcMain.handle("desktop:reset-to-setup", api.resetToSetup);
    ipcMain.handle("desktop:choose-setup-backend-dir", api.chooseSetupBackendDir);
    ipcMain.handle("desktop:cancel-setup", event => {
      if (!trustedShell(event) || !state.setupTask) return { ok: false };
      state.setupAbortController.abort();
      return { ok: true };
    });
    ipcMain.handle("desktop:check-setup-port", async (event, port) => {
      if (!trustedShell(event) || !api.setupAllowed() || state.setupTask) return { ok: false };
      try {
        return { ok: true, state: await checkSetupPort(port) };
      } catch (error) {
        return { ok: false, error: error.message };
      }
    });
    ipcMain.handle("desktop:retry", () => {
      if (state.startup?.endedAt !== null || state.startup?.mode !== "managed") state.startup = null;
      state.detectionAttempted = false;
      void api.ensureConsole({ force: true });
      return { ok: true };
    });
    ipcMain.handle("desktop:reload", api.reloadConsole);
    ipcMain.handle("desktop:start-backend", () => api.startBackend());
    ipcMain.handle("desktop:stop-backend", () => api.stopBackendAction());
    ipcMain.handle("desktop:restart-backend", () => api.restartBackend());
    ipcMain.handle("desktop:refresh-release-info", async (event) => {
      if (!trustedShell(event)) return { ok: false };
      state.latestReleaseInfo = null;
      api.prefetchLatestReleaseInfo();
      void api.refreshDesktopUpdateInfo();
      return { ok: true };
    });
    ipcMain.handle("desktop:update-component", async (event, target) => {
      if (!trustedShell(event)) {
        return { ok: false, error: "无法从此页面执行更新。" };
      }
      return api.updateComponent(target);
    });
    ipcMain.handle("desktop:configure-render-browser", async (event, input) => {
      if (!trustedShell(event)) {
        return { ok: false, error: "无法从此页面修改渲染浏览器设置。" };
      }
      return api.configureRenderBrowser(input);
    });
    ipcMain.handle("desktop:select-backend-dir", () => api.chooseBackendDir());
    ipcMain.handle("desktop:set-console-url", async (event, rawUrl) => {
      if (!trustedShell(event) || state.setupTask || state.installingDesktop) {
        return { ok: false, error: "当前无法修改控制台地址。" };
      }
      const text = String(rawUrl ?? "").trim();
      if (!text) return { ok: false, error: "请填写控制台地址。" };
      let candidate = text;
      if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) candidate = `http://${candidate}`;
      let parsed;
      try {
        parsed = new URL(candidate);
      } catch {
        return { ok: false, error: "控制台地址格式无效，例如 http://127.0.0.1:8088/pallas/" };
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return { ok: false, error: "控制台地址仅支持 http:// 或 https://。" };
      }
      const normalized = normalizeConsoleUrl(candidate);
      try {
        updateSettingsFile(state.config.settingsPath, { consoleUrl: normalized });
      } catch (error) {
        api.log(`save consoleUrl failed: ${error?.message || error}`);
        return { ok: false, error: error.message };
      }
      api.setConsoleUrl(normalized);
      state.startup = null;
      state.setup = null;
      api.consoleUnavailable();
      api.log(`updated consoleUrl to ${normalized}`);
      void api.ensureConsole({ force: true });
      return { ok: true, consoleUrl: normalized };
    });
    ipcMain.handle("desktop:open-backend-logs", async () => {
      const dir = api.backendLogsDir();
      if (!dir) return { ok: false, error: "尚未找到后端日志目录。" };
      try {
        const error = await shell.openPath(dir);
        if (!error) return { ok: true };
        api.log(`unable to open backend logs: ${error}`);
      } catch (error) {
        api.log(`unable to open backend logs: ${error?.message || error}`);
      }
      return { ok: false, error: "无法打开后端日志目录。" };
    });
    ipcMain.handle("desktop:update-desktop-settings", (event, patch) => {
      if (!trustedShell(event)) {
        return { ok: false, error: "无法从此页面修改桌面设置。" };
      }
      if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
        return { ok: false, error: "设置参数无效。" };
      }
      const nextPatch = {};
      if ("autoUpdateDesktop" in patch) {
        if (!api.canAutoUpdate() || typeof patch.autoUpdateDesktop !== "boolean") {
          return { ok: false, error: "仅为当前用户安装的 Windows 桌面端支持自动更新。" };
        }
        nextPatch.autoUpdateDesktop = patch.autoUpdateDesktop;
      }
      if ("autoStartBackend" in patch) nextPatch.autoStartBackend = Boolean(patch.autoStartBackend);
      if ("closeToTray" in patch) {
        nextPatch.closeToTray = Boolean(patch.closeToTray);
        nextPatch.closeActionConfirmed = true;
      }
      if ("closeActionConfirmed" in patch) nextPatch.closeActionConfirmed = Boolean(patch.closeActionConfirmed);
      if ("autoLaunch" in patch) {
        if (!api.canAutoLaunch()) return { ok: false, error: "当前环境不支持开机自启。" };
        nextPatch.autoLaunch = Boolean(patch.autoLaunch);
      }
      if ("theme" in patch) {
        if (!["system", "light", "dark"].includes(patch.theme)) return { ok: false, error: "主题设置无效。" };
        nextPatch.theme = patch.theme;
      }
      if (Object.keys(nextPatch).length === 0) return { ok: true };
      const prevAutoLaunch = Boolean(state.config.autoLaunch);
      let appliedAutoLaunch = false;
      try {
        if ("autoLaunch" in nextPatch) {
          api.setAutoLaunch(nextPatch.autoLaunch);
          appliedAutoLaunch = true;
        }
        updateSettingsFile(state.config.settingsPath, nextPatch);
        Object.assign(state.config, nextPatch);
        if (nextPatch.theme) api.applyWindowTheme();
        if ("autoUpdateDesktop" in nextPatch) api.scheduleUpdateCheck(0);
      } catch (error) {
        api.log(`update desktop settings failed: ${error?.message || error}`);
        if (appliedAutoLaunch) {
          try {
            api.setAutoLaunch(prevAutoLaunch);
          } catch {
            /* ignore rollback failure */
          }
        }
        return { ok: false, error: error.message || "保存桌面设置失败。" };
      }
      api.sendStatus();
      return { ok: true };
    });
    ipcMain.handle("desktop:open-external", (event, url) => {
      if (!trustedShell(event)) return { ok: false };
      api.openExternalUrl(String(url || ""));
      return { ok: true };
    });
    ipcMain.handle("desktop:open-backend-dir", async (event) => {
      if (!trustedShell(event)) return { ok: false };
      const targetDir = state.config?.backendCwd || state.installLayout?.backendDir || "";
      if (!targetDir || !fs.existsSync(targetDir)) return { ok: false, error: "尚未找到后端目录。" };
      const err = await shell.openPath(targetDir);
      return err ? { ok: false, error: err } : { ok: true };
    });
    ipcMain.handle("desktop:open-logs", async () => {
      try {
        fs.mkdirSync(state.logDir, { recursive: true });
        const error = await shell.openPath(state.logDir);
        if (!error) return { ok: true };
        api.log(`unable to open logs: ${error}`);
      } catch (error) {
        api.log(`unable to open logs: ${error?.message || error}`);
      }
      return { ok: false, error: "无法打开日志目录。请检查系统文件管理器或目录权限。" };
    });
    ipcMain.handle("desktop:quit", () => {
      if (state.setupTask) return { ok: false, error: "请等待首次设置完成。" };
      state.quitting = true;
      app.quit();
      return true;
    });
  }

  return {
    trustedShell,
    registerIpcHandlers,
  };
}

module.exports = { createIpc };
