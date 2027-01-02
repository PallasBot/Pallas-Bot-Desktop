"use strict";

const { execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { existingConsolePort } = require("../lib/first-run.cjs");
const {
  buildNetworkEnv,
  createLogger,
  downloadDesktopUpdate,
  findUvBinary,
  hasInstalledPython,
  pathKey,
  runProcess,
  updateLocalBot,
  updateLocalWebui,
} = require("../installer/bootstrap.cjs");
const { updateSettingsFile } = require("../lib/config.cjs");
const { createBackendManager } = require("../lib/backend.cjs");
const {
  applyRenderConfigToBackend,
  defaultPlaywrightDir,
  installPlaywrightChromium,
} = require("../lib/render-browser.cjs");
const { checkForDesktopUpdate } = require("../lib/updater.cjs");
const { safeStartupLine } = require("../lib/startup-preview.cjs");
const { defaultBackendLaunch, isPallasBotDir } = require("../lib/detect.cjs");

function createBackendService(context) {
  const { state, api, electron, timers, process, fetch, checkSetupPort, detect, detectRenderBrowser } = context;
  const { app, dialog, shell } = electron;

  function beginStartup(mode = "connection", phase = "checking") {
    state.startup = { mode, phase, startedAt: Date.now(), endedAt: null, failedAt: null };
    state.frontendWaitStartedAt = 0;
    api.sendStatus();
  }

  function advanceStartup(phase, mode = state.startup?.mode || "connection") {
    if (!state.startup || state.startup.endedAt !== null) {
      beginStartup(mode, phase);
      return;
    }
    if (state.startup.phase === phase && state.startup.mode === mode) return;
    state.startup = { ...state.startup, phase, mode };
    api.sendStatus();
  }

  function finishStartup(phase) {
    if (!state.startup || state.startup.endedAt !== null) return;
    state.startup = { ...state.startup, failedAt: phase === "failed" ? state.startup.phase : null, phase, endedAt: Date.now() };
    if (phase === "ready" || state.backend?.isRunning()) state.backend?.endStartupPreview?.();
    api.sendStatus();
  }

  function startupSnapshot() {
    if (!state.startup) return null;
    const showOutput = state.startup.mode === "managed" && state.startup.phase !== "ready" && !["checking", "restarting"].includes(state.startup.phase);
    return {
      ...state.startup,
      lines: showOutput ? state.backend?.getStartupPreview?.() || [] : [],
      failureDetail: state.startup.phase === "failed"
        ? safeStartupLine(state.startup.failedAt === "loading" ? "控制台页面加载失败" : state.startup.mode === "managed" ? state.backend?.getStatus?.().lastError || "" : "")
        : "",
    };
  }


  function hasLocalBackendPidFiles() {
    const dir = state.config?.backendCwd || "";
    if (!dir) return false;
    const runDir = path.join(dir, "data", "pallas_unified", "run");
    try {
      return fs.existsSync(runDir) && fs.readdirSync(runDir).some((name) => name.endsWith(".pid"));
    } catch {
      return false;
    }
  }

  function isLocalConsoleUrl() {
    try {
      const u = new URL(state.config?.consoleUrl || "");
      return u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
    } catch {
      return false;
    }
  }

  function terminateOrphanDaemonOnWindows(backendDir) {
    if (process.platform !== "win32" || !backendDir) return Promise.resolve();
    const escaped = String(path.resolve(backendDir)).replace(/'/g, "''");
    const ps = `$d='${escaped}'; Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($d, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and $_.CommandLine -match 'pallas(?:\\.exe)?\"?\\s+daemon\\b' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
    return new Promise((resolve) => {
      execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { windowsHide: true, timeout: 4000 }, () => resolve());
    });
  }

  function resolveManagedPythonDir(command = state.config?.backendCommand) {
    const candidates = [];
    if (state.installLayout?.pythonDir) candidates.push(state.installLayout.pythonDir);
    if (command && path.isAbsolute(command) && /^uv(?:\.exe)?$/i.test(path.basename(command))) {
      candidates.push(path.resolve(path.dirname(command), "..", "python"));
    }
    return candidates.find((dir) => hasInstalledPython(dir)) || "";
  }

  function buildBackendProcessEnv(command = state.config?.backendCommand) {
    const env = { PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" };
    // The daemon and WebUI media/plugin tasks invoke uv by name and can reuse bundled Python.
    if (command && path.isAbsolute(command) && /^uv(?:\.exe)?$/i.test(path.basename(command))) {
      env.PATH = [path.dirname(command), process.env.PATH].filter(Boolean).join(path.delimiter);
    }
    if (!process.env.UV_PYTHON_INSTALL_DIR) {
      const pythonDir = resolveManagedPythonDir(command);
      if (pythonDir) env.UV_PYTHON_INSTALL_DIR = pythonDir;
    }
    return env;
  }

  async function stopConfiguredLocalBackend() {
    if (state.backend?.isRunning()) {
      return state.backend.stopAndWait(3000, 1500);
    }
    if (!state.config?.backendCwd || !isLocalConsoleUrl()) return true;
    if (!state.consoleReady && !hasLocalBackendPidFiles()) return true;
    await terminateOrphanDaemonOnWindows(state.config.backendCwd);
    const cmd = state.config.backendCommand || (state.installLayout?.uvDir ? findUvBinary(state.installLayout.uvDir) : "") || "uv";
    const env = { ...process.env, ...buildBackendProcessEnv(cmd) };
    api.log(`stopping local backend in ${state.config.backendCwd} via ${cmd} run pallas stop`);
    await new Promise((resolve) => {
      execFile(cmd, ["run", "pallas", "stop"], { cwd: state.config.backendCwd, env, windowsHide: true, timeout: 8000 }, () => resolve());
    });
    state.consoleReady = false;
    return true;
  }

  function setupBackendManager() {
    if (state.startup?.mode === "managed" && state.startup.phase !== "starting") state.startup = null;
    const env = buildBackendProcessEnv(state.config.backendCommand);
    const isManagedDaemon =
      process.platform === "win32" &&
      !state.config.smokeTest &&
      Boolean(state.config.backendCommand) &&
      Boolean(state.config.backendCwd) &&
      Array.isArray(state.config.backendArgs) &&
      state.config.backendArgs.includes("pallas") &&
      state.config.backendArgs.includes("daemon");
    const gracefulStop = isManagedDaemon
      ? () => new Promise((resolve) => {
          execFile(
            state.config.backendCommand,
            ["run", "pallas", "stop"],
            { cwd: state.config.backendCwd, env: { ...process.env, ...env }, windowsHide: true, timeout: 4000 },
            () => resolve(),
          );
        })
      : null;
    state.backend = createBackendManager({
      command: state.config.backendCommand,
      args: state.config.backendArgs,
      cwd: state.config.backendCwd,
      env,
      logFile: path.join(state.logDir, "backend.log"),
      platform: process.platform,
      managedDaemon: isManagedDaemon,
      gracefulStop,
      canStart: () => !state.installingDesktop && !state.quitting && !state.shutdownInProgress,
      onStartupOutput: () => {
        if (state.quitting || state.startup?.mode !== "managed" || state.startup.endedAt !== null || state.startupOutputTimer !== null) return;
        // Publish the first line immediately; subsequent chunks remain throttled.
        api.sendStatus();
        state.startupOutputTimer = timers.setTimeout(() => {
          state.startupOutputTimer = null;
          if (!state.quitting && state.startup?.mode === "managed" && state.startup.endedAt === null) api.sendStatus();
        }, 500);
      },
      onStatus: status => {
        if (state.startup?.mode === "managed" && state.startup.endedAt === null &&
            ["waiting", "frontend", "loading"].includes(state.startup.phase) && !status.running && (status.lastExit || status.lastError)) {
          finishStartup("failed");
        }
        if (state.consoleReady && !status.running && status.lastError && isLocalConsoleUrl()) {
          state.loadedConsoleUrl = "";
          api.consoleUnavailable();
          return;
        }
        api.sendStatus();
      },
      log: api.log,
    });
    state.trayMenuDirty = true;
  }

  function commandExistsOnPath(command) {
    if (!command) return false;
    if (path.isAbsolute(command)) return fs.existsSync(command);
    const dirs = String(process.env.PATH || "").split(path.delimiter).filter(Boolean);
    const names = process.platform === "win32" && !/\.(?:exe|cmd|bat)$/i.test(command)
      ? [`${command}.exe`, `${command}.cmd`, command]
      : [command];
    for (const dir of dirs) {
      for (const name of names) {
        try {
          if (fs.statSync(path.join(dir, name)).isFile()) return true;
        } catch {
          /* continue */
        }
      }
    }
    return false;
  }

  async function resolveDetectedBackend({ explicitCwd = state.config.backendCwd, force = false } = {}) {
    if (state.detectionAttempted && !force) return state.detection;
    state.detectionAttempted = true;
    const appDir = app?.isPackaged && process.execPath ? path.dirname(process.execPath) : "";
    const generation = ++state.detectionGeneration;
    const options = {
      platform: process.platform,
      env: process.env,
      homeDir: os.homedir(),
      explicitCwd: explicitCwd || "",
      appDir,
    };
    let found = typeof detect.detectBackendInstallAsync === "function"
      ? await detect.detectBackendInstallAsync(options)
      : (detect.detectBackendInstall ?? detect.detectBackendInstallation)(options);
    if (generation !== state.detectionGeneration || state.quitting || state.setupTask) return null;
    if (found && !explicitCwd && !state.config.backendCommand && !state.config.localBackendOverride && api.setupPending() &&
        pathKey(found.backendDir) === pathKey(state.installLayout.backendDir)) {
      found = null;
    }
    if (!found && !api.setupPending() && api.defaultConfigExists() && isPallasBotDir(state.installLayout.backendDir)) {
      const uvPath = findUvBinary(state.installLayout.uvDir);
      if (uvPath && fs.existsSync(path.join(state.installLayout.backendDir, ".venv"))) {
        found = { source: "managed-install", backendDir: state.installLayout.backendDir, backendCommand: uvPath,
          backendArgs: ["run", "pallas", "daemon"] };
      }
    }
    if (!found) {
      state.detection = { source: "none" };
      api.log("no local Pallas-Bot installation detected");
      api.sendStatus();
      return null;
    }
    api.invalidateStatusCache();
    state.detection = found;
    state.config.backendCwd = found.backendDir;
    if (!state.config.backendCommand) {
      if (found.backendCommand) {
        state.config.backendCommand = found.backendCommand;
        state.config.backendArgs = [...found.backendArgs];
      } else {
        const launch = defaultBackendLaunch();
        const bundledUv = state.installLayout?.uvDir ? findUvBinary(state.installLayout.uvDir) : "";
        state.config.backendCommand = !commandExistsOnPath(launch.command) && bundledUv ? bundledUv : launch.command;
        state.config.backendArgs = [...launch.args];
      }
      state.autoDetectedCommand = true;
    }
    api.log(`detected Pallas-Bot installation source=${found.source} dir=${found.backendDir}`);
    setupBackendManager();
    api.sendStatus();
    return found;
  }

  async function isConsoleFrontendPending(response, signal) {
    if (state.config?.smokeTest || typeof response?.json !== "function") return false;
    let payload;
    try {
      payload = await response.json();
    } catch {
      return false;
    }
    if (!payload || typeof payload !== "object" || !payload.console) return false;
    if (payload.console.version || payload.console.pallas_webui_dev_mode) {
      state.frontendWaitStartedAt = 0;
      return false;
    }
    try {
      const uiRes = await fetch(state.config.consoleUrl, { method: "GET", redirect: "follow", signal });
      if (uiRes.status !== 503) {
        state.frontendWaitStartedAt = 0;
        return false;
      }
      if (!state.frontendWaitStartedAt) state.frontendWaitStartedAt = Date.now();
      // Wait up to 30s for background WebUI bootstrap, then let the page show backend guidance.
      return Date.now() - state.frontendWaitStartedAt < 30000;
    } catch {
      return false;
    }
  }

  async function checkHealth() {
    if (api.setupAllowed()) {
      const portState = await checkSetupPort(8088);
      state.healthMessage = portState === "occupied" ? "端口已被其他程序占用" : "";
      return portState === "pallas";
    }
    const controller = new AbortController();
    const timer = timers.setTimeout(() => controller.abort(), 2500);
    try {
      const response = await fetch(state.config.healthUrl, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
      });
      if (response.status >= 200 && response.status < 300) {
        if (await isConsoleFrontendPending(response, controller.signal)) {
          state.healthMessage = "后端已启动，正在等待控制台前端就绪";
          return false;
        }
        state.healthMessage = "";
        return true;
      }
      state.healthMessage = `后端返回 HTTP ${response.status}`;
      return false;
    } catch (error) {
      state.healthMessage = error && error.name === "AbortError" ? "等待后端超时" : "无法连接后端";
      return false;
    } finally {
      timers.clearTimeout(timer);
    }
  }

  function resetHealthPolling() {
    state.healthAttempt = 0;
    const wait = state.healthWait;
    if (!wait) return;
    timers.clearTimeout(wait.timer);
    state.healthWait = null;
    wait.resolve();
  }

  function slowHealthPolling() {
    const wait = state.healthWait;
    if (!wait || state.startup?.endedAt === null) return;
    timers.clearTimeout(wait.timer);
    wait.timer = timers.setTimeout(wait.finish, 10000);
  }

  function waitForHealth() {
    const delays = [1000, 2000, 3000, 5000];
    const hidden = state.hiddenToTray && state.startup?.endedAt !== null;
    const ms = hidden ? 10000 : delays[Math.min(state.healthAttempt++, delays.length - 1)];
    return new Promise(resolve => {
      const finish = () => {
        state.healthWait = null;
        resolve();
      };
      state.healthWait = { resolve, finish, timer: timers.setTimeout(finish, ms) };
    });
  }

  async function ensureConsole({ force = false, allowAutoStart = true } = {}) {
    if (state.installingDesktop || state.setupTask || state.quitting) return;
    resetHealthPolling();
    if (force && state.consoleReady) api.consoleUnavailable();
    const generation = ++state.loadGeneration;
    if (state.consoleReady) {
      api.sendStatus();
      return;
    }
    if (!state.startup || state.startup.endedAt !== null) beginStartup();
    await api.showLoadingPage();
    api.sendStatus();
    if (generation !== state.loadGeneration || state.quitting) return;

    let resumeBackend;
    let startedBackend = state.startup?.mode === "managed";
    while (!state.quitting && generation === state.loadGeneration) {
      const healthy = await checkHealth();
      if (generation !== state.loadGeneration || state.quitting) return;
      if (state.startup?.phase === "failed") return;
      if (healthy) {
        state.resumeBackend = undefined;
        await api.displayConsole(generation);
        return;
      }

      if (!state.detectionAttempted && !startedBackend && !state.backend?.isRunning()) {
        advanceStartup("detecting");
        await api.resolveDetectedBackend();
        if (generation !== state.loadGeneration) return;
      }
      if (api.setupAllowed() && !state.setup) {
        const dir = state.selectedSetupDir || state.installLayout.backendDir;
        try {
          api.setSetup({ phase: "offer", ...api.setupDirectoryInfo(dir) });
        } catch (error) {
          api.setSetup({ phase: "error", backendDir: dir, error: error.message });
        }
      } else if (!api.setupAllowed() && state.setup) {
        api.setSetup(null);
      }
      if (allowAutoStart && state.resumeBackend !== undefined) {
        resumeBackend = state.resumeBackend;
        state.resumeBackend = undefined;
      }
      if (
        allowAutoStart &&
        !startedBackend &&
        state.config.backendCommand &&
        ((resumeBackend ?? state.config.autoStartBackend) || state.config.smokeTest) &&
        state.backend &&
        !state.backend.isRunning()
      ) {
        startedBackend = true;
        api.log("backend not reachable, starting managed backend");
        advanceStartup("starting", "managed");
        const status = state.backend.start();
        if (status.lastError || !status.running) {
          finishStartup("failed");
          return;
        }
        advanceStartup("waiting", "managed");
      }

      if (state.backend?.isRunning()) {
        advanceStartup(state.healthMessage.includes("前端") ? "frontend" : "waiting", startedBackend ? "managed" : "connection");
      } else if (state.healthMessage.includes("前端")) {
        advanceStartup("frontend");
      } else if (!startedBackend) {
        state.startup = null;
      }
      api.sendStatus();
      await api.waitForHealth();
    }
  }

  async function startBackend() {
    if (state.installingDesktop) return { ok: false, error: "正在安装桌面端更新。" };
    if (state.quitting || state.shutdownInProgress) return { ok: false, error: "桌面应用正在退出。" };
    if (state.setupTask) return { ok: false, error: "请等待首次设置完成。" };
    resetHealthPolling();
    if (!state.config?.backendCommand) {
      await resolveDetectedBackend({ force: true });
    }
    if (state.quitting || state.shutdownInProgress) return { ok: false, error: "桌面应用正在退出。" };
    if (!state.backend || !state.config?.backendCommand) {
      return { ok: false, error: "未找到本地 Pallas-Bot 安装目录，请先选择安装目录" };
    }
    if (state.backend.isRunning()) {
      if (state.startup?.phase === "failed") state.startup = null;
      void api.ensureConsole({ force: true });
      return { ok: true };
    }
    api.log("starting managed backend on user request");
    api.consoleUnavailable();
    beginStartup("managed", "starting");
    const status = state.backend.start();
    if (status.lastError || !status.running) {
      finishStartup("failed");
      return { ok: false, error: status.lastError || "后端未启动。" };
    }
    advanceStartup("waiting", "managed");
    void api.ensureConsole({ force: true });
    return { ok: true };
  }

  async function stopBackendAction() {
    if (state.setupTask || state.componentUpdate?.running) return { ok: false, error: "请等待当前任务完成。" };
    ++state.loadGeneration;
    resetHealthPolling();
    state.startup = null;
    state.backend?.endStartupPreview?.();
    await stopConfiguredLocalBackend();
    state.loadedConsoleUrl = "";
    api.consoleUnavailable();
    return { ok: true };
  }

  async function restartBackend() {
    if (state.installingDesktop) return { ok: false, error: "正在安装桌面端更新。" };
    if (state.quitting || state.shutdownInProgress) return { ok: false, error: "桌面应用正在退出。" };
    if (state.setupTask) return { ok: false, error: "请等待首次设置完成。" };
    resetHealthPolling();
    if (!state.config?.backendCommand) {
      await resolveDetectedBackend({ force: true });
    }
    if (state.quitting || state.shutdownInProgress) return { ok: false, error: "桌面应用正在退出。" };
    if (!state.backend || !state.config?.backendCommand) {
      return { ok: false, error: "未找到本地 Pallas-Bot 安装目录，请先选择安装目录" };
    }
    api.log("restarting managed backend");
    state.loadedConsoleUrl = "";
    api.consoleUnavailable();
    if (state.quitting || state.shutdownInProgress) return { ok: false, error: "桌面应用正在退出。" };
    beginStartup("managed", "restarting");
    const status = await state.backend.restart();
    if (status.lastError || !status.running) {
      finishStartup("failed");
      return { ok: false, error: status.lastError || "后端未启动。" };
    }
    advanceStartup("waiting", "managed");
    void api.ensureConsole({ force: true });
    return { ok: true };
  }

  async function chooseBackendDir() {
    if (state.installingDesktop || state.choosingBackend) return { ok: false, error: "请等待当前任务完成。" };
    state.choosingBackend = true;
    try {
      return await selectBackendDir();
    } finally {
      state.choosingBackend = false;
    }
  }

  async function selectBackendDir() {
    if (state.setupTask) return { ok: false, error: "请等待首次设置完成。" };
    if (!state.mainWindow || state.mainWindow.isDestroyed()) return { ok: false, error: "窗口不可用" };
    const result = await dialog.showOpenDialog(state.mainWindow, {
      title: "选择 Pallas-Bot 安装目录",
      buttonLabel: "选择目录",
      properties: ["openDirectory"],
    });
    if (result.canceled || !result.filePaths?.length) return { ok: false, canceled: true };
    if (state.setupTask) return { ok: false, error: "请等待首次设置完成。" };
    const dir = path.resolve(result.filePaths[0]);
    if (api.setupPending(dir)) {
      return { ok: false, error: "这个目录的首次设置尚未完成，请先重试准备。" };
    }
    if (!isPallasBotDir(dir)) {
      return { ok: false, error: "请选择包含 pallas 目录以及 pyproject.toml 或 bot.py 的 Pallas-Bot 安装目录。" };
    }
    const selection = ++state.detectionGeneration;
    try {
      const patch = { backendCwd: dir };
      if (/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/pallas\/$/.test(state.config.consoleUrl)) {
        const port = existingConsolePort(dir);
        const url = new URL(state.config.consoleUrl);
        if (port && Number(url.port) !== port) {
          url.port = String(port);
          patch.consoleUrl = url.href;
        }
      }
      if (state.backend?.isRunning() && !await state.backend.stopAndWait(3000, 1500)) {
        return { ok: false, error: "未能确认后端已停止，已取消切换目录。" };
      }
      if (selection !== state.detectionGeneration || state.quitting) return { ok: false, canceled: true };
      updateSettingsFile(state.config.settingsPath, patch);
      if (patch.consoleUrl) api.setConsoleUrl(patch.consoleUrl);
    } catch (error) {
      api.log(`save settings failed: ${error?.message || error}`);
      return { ok: false, error: error.message };
    }
    api.disposeConsoleView();
    api.invalidateStatusCache();
    state.config.backendCwd = dir;
    state.startup = null;
    api.consoleUnavailable();
    api.setSetup(null);
    if (state.autoDetectedCommand) {
      state.config.backendCommand = "";
      state.config.backendArgs = [];
      state.autoDetectedCommand = false;
    }
    state.detectionAttempted = false;
    state.detection = null;
    api.log(`selected backend directory ${dir}`);
    await resolveDetectedBackend({ explicitCwd: dir, force: true });
    if (state.config.backendCwd !== dir || state.quitting) return { ok: false, canceled: true };
    void api.ensureConsole({ force: true, allowAutoStart: false });
    return { ok: true, backendDir: dir, detection: state.detection?.source ?? null };
  }

  async function refreshDesktopUpdateInfo() {
    if (state.config?.smokeTest) return { hasUpdate: false };
    try {
      const fetchImpl = await api.setupFetch(null, "");
      const update = await checkForDesktopUpdate({
        currentVersion: app.getVersion(),
        platform: process.platform,
        arch: process.arch,
        installMode: api.desktopInstallMode(),
        fetchImpl,
      });
      state.availableUpdate = update.hasUpdate ? update : null;
      if (update.hasUpdate) api.log(`desktop update available: ${update.tag}`);
      api.sendStatus();
      if (update.hasUpdate) void api.tryAutoUpdate();
      return update;
    } catch {
      return { hasUpdate: false };
    }
  }

  function resolveDesktopUpdateDir(installMode) {
    const fallbackDir = path.join(app.getPath("userData"), "updates");
    if (installMode === "portable" && process.env?.PORTABLE_EXECUTABLE_FILE) {
      const portableDir = path.dirname(process.env.PORTABLE_EXECUTABLE_FILE);
      try {
        fs.accessSync(portableDir, fs.constants.W_OK);
        return portableDir;
      } catch {
        return fallbackDir;
      }
    }
    return state.installLayout?.updatesDir || fallbackDir;
  }

  async function updateDesktopApp(autoSignal) {
    if (state.quitting || state.shutdownInProgress || state.desktopUpdateLaunching || state.setupTask || state.componentUpdate?.running) {
      return { ok: false, error: "已有安装或更新任务正在运行。" };
    }
    const installMode = api.desktopInstallMode();
    if (installMode === "none") {
      return { ok: false, error: "当前运行环境不支持应用内更新，请前往 GitHub 发布页手动下载。" };
    }
    state.componentUpdate = {
      target: "desktop",
      running: true,
      detail: "正在获取桌面端更新信息…",
      percent: null,
      error: "",
    };
    api.sendStatus();
    const logger = createLogger(path.join(state.logDir, "install.log"));
    try {
      let update = state.availableUpdate;
      if (!update?.hasUpdate || !update.asset) {
        update = await refreshDesktopUpdateInfo();
      }
      if (!update?.hasUpdate) {
        state.componentUpdate = {
          target: "desktop",
          running: false,
          percent: 100,
          detail: `当前桌面端已是最新版本（v${app.getVersion()}）`,
          error: "",
        };
        api.sendStatus();
        return { ok: true, version: `v${app.getVersion()}` };
      }
      if (!update.asset) {
        throw new Error("未找到匹配当前系统的安装包资产，请前往 GitHub 发布页手动下载");
      }
      const fetchImpl = await api.setupFetch(null, "");
      const destDir = resolveDesktopUpdateDir(installMode);
      const onProgress = (progress) => {
        state.componentUpdate = {
          target: "desktop",
          running: true,
          percent: Number.isFinite(progress?.percent) ? progress.percent : null,
          detail: progress?.detail || "正在下载桌面端更新…",
          error: "",
        };
        api.sendStatus();
      };
      const result = await downloadDesktopUpdate({
        signal: autoSignal,
        update,
        destDir,
        fetchImpl,
        log: logger,
        onProgress,
      });

      if (installMode === "portable") {
        shell?.showItemInFolder?.(result.filePath);
        state.componentUpdate = {
          target: "desktop",
          running: false,
          percent: 100,
          detail: `新版便携端 ${result.fileName} 已下载并校验完成，请关闭当前窗口后运行新文件`,
          error: "",
        };
        api.sendStatus();
        return { ok: true, version: result.tag, filePath: result.filePath, mode: "portable" };
      }

      state.componentUpdate = {
        target: "desktop",
        running: true,
        percent: 100,
        detail: "校验通过，正在停止后端并启动新版安装程序…",
        error: "",
      };
      api.sendStatus();
      if (autoSignal) {
        autoSignal.throwIfAborted();
        await api.installAutomatically(result);
      } else {
        state.startup = null;
        state.backend?.endStartupPreview?.();
        await stopConfiguredLocalBackend();
        await api.launchInstaller(result, []);
      }
      state.loadedConsoleUrl = "";
      api.consoleUnavailable();
      logger(`已启动新版安装程序：${result.filePath}`);
      state.desktopUpdateLaunching = true;
      state.componentUpdate = {
        target: "desktop",
        running: false,
        percent: 100,
        detail: `已启动 ${result.tag} 安装程序，桌面端即将退出以完成更新`,
        error: "",
      };
      api.sendStatus();
      timers.setTimeout(() => {
        state.quitting = true;
        app.quit();
      }, 150);
      return { ok: true, version: result.tag, filePath: result.filePath, mode: "nsis" };
    } catch (error) {
      if (autoSignal?.aborted) {
        state.componentUpdate = null;
        api.sendStatus();
        return { ok: false, canceled: true };
      }
      const msg = error?.message || String(error);
      logger(`更新桌面端失败：${msg}`);
      state.desktopUpdateLaunching = false;
      state.componentUpdate = { target: "desktop", running: false, percent: null, detail: "", error: msg };
      api.sendStatus();
      return { ok: false, error: msg };
    }
  }

  async function configureRenderBrowser(input) {
    if (state.setupTask || state.componentUpdate?.running) {
      return { ok: false, error: "已有安装或更新任务正在运行。" };
    }
    const action = typeof input === "string" ? input : input?.action;
    if (!["reuse", "install", "pillow"].includes(action)) {
      return { ok: false, error: "不支持的渲染浏览器操作。" };
    }
    const backendDir = state.config?.backendCwd || "";
    if (!backendDir || !isPallasBotDir(backendDir)) {
      return { ok: false, error: "请先选择有效的本地后端目录。" };
    }
    const playwrightDir = state.installLayout?.playwrightDir || defaultPlaywrightDir({
      platform: process.platform,
      env: process.env,
    });
    const logger = createLogger(path.join(state.logDir, "install.log"));

    if (action === "pillow") {
      try {
        applyRenderConfigToBackend(backendDir, { mode: "pillow" });
        logger("已将帮助菜单渲染切换为轻量 Pillow 模式");
        api.invalidateStatusCache();
        api.sendStatus();
        return { ok: true, detail: "已切换为轻量 Pillow 渲染，重启后端后生效。" };
      } catch (error) {
        return { ok: false, error: error?.message || String(error) };
      }
    }

    if (action === "reuse") {
      try {
        const detected = detectRenderBrowser({
          platform: process.platform,
          env: process.env,
          playwrightDir,
        });
        if (!detected?.available) {
          return { ok: false, error: "未检测到可复用的本机浏览器（Edge / Chrome / Playwright Chromium）。" };
        }
        const config = { mode: "executable", executablePath: detected.executablePath };
        applyRenderConfigToBackend(backendDir, config);
        logger(`已配置复用 ${detected.label} 用于高清出图`);
        api.invalidateStatusCache();
        api.sendStatus();
        return { ok: true, detail: `已配置复用 ${detected.label}，重启后端后生效。` };
      } catch (error) {
        return { ok: false, error: error?.message || String(error) };
      }
    }

    state.componentUpdate = {
      target: "browser",
      running: true,
      detail: "正在准备下载独立 Chromium…",
      percent: null,
      error: "",
    };
    api.sendStatus();
    try {
      const uvPath = state.config.backendCommand || (state.installLayout?.uvDir ? findUvBinary(state.installLayout.uvDir) : "") || "uv";
      const installed = await installPlaywrightChromium({
        uvPath,
        backendDir,
        playwrightDir,
        platform: process.platform,
        env: process.env,
        log: logger,
        runProcess,
        buildNetworkEnv,
        onProgress(progress) {
          state.componentUpdate = {
            target: "browser",
            running: true,
            percent: Number.isFinite(progress?.percent) ? progress.percent : null,
            detail: progress?.detail || "正在下载独立 Chromium…",
            error: "",
          };
          api.sendStatus();
        },
      });
      applyRenderConfigToBackend(backendDir, { mode: "storage", storagePath: installed.storagePath });
      api.invalidateStatusCache();
      state.componentUpdate = {
        target: "browser",
        running: false,
        percent: 100,
        detail: "独立 Chromium 已安装并启用，重启后端后生效",
        error: "",
      };
      api.sendStatus();
      return { ok: true, storagePath: installed.storagePath };
    } catch (error) {
      const msg = error?.message || String(error);
      logger(`安装独立 Chromium 失败：${msg}`);
      state.componentUpdate = { target: "browser", running: false, percent: null, detail: "", error: msg };
      api.sendStatus();
      return { ok: false, error: msg };
    }
  }

  async function updateComponent(target) {
    if (target === "desktop") return updateDesktopApp();
    if (state.setupTask || state.componentUpdate?.running) return { ok: false, error: "已有安装或更新任务正在运行。" };
    const backendDir = state.config?.backendCwd || "";
    if (!backendDir || !isPallasBotDir(backendDir)) {
      return { ok: false, error: "请先选择有效的本地后端目录。" };
    }
    if (target !== "bot" && target !== "webui") return { ok: false, error: "不支持的更新目标。" };
    const label = target === "bot" ? "Pallas-Bot" : "控制台 WebUI";
    state.componentUpdate = { target, running: true, detail: `正在准备更新 ${label}…`, percent: null, error: "" };
    api.sendStatus();
    const logger = createLogger(path.join(state.logDir, "install.log"));
    try {
      if (target === "bot") {
        state.startup = null;
        state.backend?.endStartupPreview?.();
        await stopConfiguredLocalBackend();
        state.loadedConsoleUrl = "";
        api.consoleUnavailable();
      }
      const fetchImpl = await api.setupFetch(null, "");
      const uvPath = state.config.backendCommand || (state.installLayout?.uvDir ? findUvBinary(state.installLayout.uvDir) : "") || "uv";
      const onProgress = (progress) => {
        state.componentUpdate = {
          target,
          running: true,
          percent: Number.isFinite(progress?.percent) ? progress.percent : null,
          detail: progress?.detail || `正在更新 ${label}…`,
          error: "",
        };
        api.sendStatus();
      };
      const pythonDir = resolveManagedPythonDir(uvPath);
      const result = target === "bot"
        ? await updateLocalBot({ backendDir, uvPath, pythonDir, fetchImpl, log: logger, onProgress })
        : await updateLocalWebui({ backendDir, fetchImpl, log: logger, onProgress });
      api.invalidateStatusCache();
      state.componentUpdate = { target, running: false, percent: 100, detail: `${label} 已更新到 ${result.version}`, error: "" };
      api.sendStatus();
      return { ok: true, version: result.version };
    } catch (error) {
      const msg = error?.message || String(error);
      logger(`更新 ${label} 失败：${msg}`);
      api.invalidateStatusCache();
      state.componentUpdate = { target, running: false, percent: null, detail: "", error: msg };
      api.sendStatus();
      return { ok: false, error: msg };
    }
  }

  return {
    beginStartup,
    advanceStartup,
    finishStartup,
    startupSnapshot,
    hasLocalBackendPidFiles,
    isLocalConsoleUrl,
    stopConfiguredLocalBackend,
    buildBackendProcessEnv,
    setupBackendManager,
    resolveDetectedBackend,
    checkHealth,
    resetHealthPolling,
    slowHealthPolling,
    waitForHealth,
    ensureConsole,
    startBackend,
    stopBackendAction,
    restartBackend,
    chooseBackendDir,
    refreshDesktopUpdateInfo,
    updateDesktopApp,
    updateComponent,
    configureRenderBrowser,
  };
}

module.exports = { createBackendService };
