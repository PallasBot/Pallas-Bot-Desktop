"use strict";

const {
  app,
  BrowserWindow,
  WebContentsView,
  nativeTheme,
  Menu,
  Tray,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  net,
  session,
  shell,
} = require("electron");
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const { Readable } = require("node:stream");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const {
  canOfferSetup, checkSetupPort, existingConsolePort, installedWindows, scrubSetupLog,
  setupStatus, trustedSetupSender, validateBackendDir, validateSetupChoice, validateSetupOptions,
} = require("./lib/first-run.cjs");
const { checkCancelled, createLogger, findUvBinary, inspectExistingBackend, pathKey, pendingSyncDirs, resolveLayout, runInstall, updateLocalBot, updateLocalWebui } = require("./installer/bootstrap.cjs");
const { DEFAULT_CONSOLE_URL, buildHealthUrl, normalizeConsoleUrl, resolveConfig, updateSettingsFile } = require("./lib/config.cjs");
const { createBackendManager } = require("./lib/backend.cjs");
const { safeStartupLine } = require("./lib/startup-preview.cjs");
const { checkForDesktopUpdate } = require("./lib/updater.cjs");
const { resolveLogSources, readLogChunk } = require("./lib/logs.cjs");
const {
  defaultBackendLaunch,
  detectBackendInstallation,
  isPallasBotDir,
} = require("./lib/detect.cjs");

const TITLEBAR_HEIGHT = 40;
const APP_NAME = "Pallas-Bot";
const LOADING_PAGE = path.join(__dirname, "dist-renderer", "index.html");
const LOADING_URL = pathToFileURL(LOADING_PAGE).href;
const LOGO_PATH = path.join(__dirname, "assets", "icon.png");

let config = null;
let mainWindow = null;
let tray = null;
let backend = null;
let logDir = "";
let logFile = "";
let quitting = false;
let consoleReady = false;
let consoleView = null;
let loadedConsoleUrl = "";
let activeView = "home";
let overlayVisible = false;
let initialLoginKey = null;
let healthMessage = "";
let loadGeneration = 0;
let trayMenuDirty = false;
let shutdownInProgress = false;
let shutdownComplete = false;
let detection = null;
let detectionAttempted = false;
let autoDetectedCommand = false;
let installLayout = null;
let setup = null;
let setupTask = null;
let setupAbortController = null;
let selectedSetupDir = "";
let availableUpdate = null;
let latestReleaseInfo = null;
let releaseInfoFetching = false;
let componentUpdate = null;
let announcedInitialKeyPath = "";
let closePromptOpen = false;
let startup = null;
let startupOutputTimer = null;

function beginStartup(mode = "connection", phase = "checking") {
  startup = { mode, phase, startedAt: Date.now(), endedAt: null, failedAt: null };
  frontendWaitStartedAt = 0;
  sendStatus();
}

function advanceStartup(phase, mode = startup?.mode || "connection") {
  if (!startup || startup.endedAt !== null) {
    beginStartup(mode, phase);
    return;
  }
  if (startup.phase === phase && startup.mode === mode) return;
  startup = { ...startup, phase, mode };
  sendStatus();
}

function finishStartup(phase) {
  if (!startup || startup.endedAt !== null) return;
  startup = { ...startup, failedAt: phase === "failed" ? startup.phase : null, phase, endedAt: Date.now() };
  if (phase === "ready" || backend?.isRunning()) backend?.endStartupPreview?.();
  sendStatus();
}

function startupSnapshot() {
  if (!startup) return null;
  const showOutput = startup.mode === "managed" && startup.phase !== "ready" && !["checking", "restarting", "starting"].includes(startup.failedAt || startup.phase);
  return {
    ...startup,
    lines: showOutput ? backend?.getStartupPreview?.() || [] : [],
    failureDetail: startup.phase === "failed"
      ? safeStartupLine(startup.failedAt === "loading" ? "控制台页面加载失败" : startup.mode === "managed" ? backend?.getStatus?.().lastError || "" : "")
      : "",
  };
}


async function resolveRedirectTag(repo) {
  const url = `https://github.com/${repo}/releases/latest`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const fetcher = await setupFetch(null, "");
    const response = await fetcher(url, {
      headers: { "User-Agent": "Pallas-Bot-Desktop" },
      redirect: "follow",
      signal: controller.signal,
    });
    const target = String(response?.headers?.get?.("location") || response?.url || "");
    const match = /\/releases\/tag\/([^/?#]+)/.exec(target);
    return match ? decodeURIComponent(match[1]) : "";
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

function prefetchLatestReleaseInfo() {
  if (releaseInfoFetching || latestReleaseInfo || config?.smokeTest) return;
  releaseInfoFetching = true;
  sendStatus();
  void Promise.all([
    resolveRedirectTag("PallasBot/Pallas-Bot"),
    resolveRedirectTag("PallasBot/Pallas-Bot-WebUI"),
  ]).then(([bot, webui]) => {
    if (bot || webui) {
      latestReleaseInfo = { bot: bot || "", webui: webui || "" };
    }
  }).finally(() => {
    releaseInfoFetching = false;
    sendStatus();
  });
}

function setSetup(next) {
  setup = next;
  if (next && next.phase === "offer") prefetchLatestReleaseInfo();
  sendStatus();
}

function setupPending(dir = installLayout?.backendDir) {
  if (!installLayout) return false;
  const { baseDir, backendDir } = installLayout;
  const pending = path.join(baseDir, ".desktop-setup-pending");
  try {
    const key = pathKey(dir, process.platform);
    if (fs.existsSync(pending) && pathKey(fs.readFileSync(pending, "utf8") || backendDir, process.platform) === key) return true;
    return pendingSyncDirs(path.join(baseDir, ".dependency-sync-pending"), baseDir, process.platform).has(key);
  } catch {
    return true;
  }
}

function defaultConfigExists() {
  return installLayout && fs.existsSync(path.join(installLayout.backendDir, "config", "pallas.toml"));
}

function setupAllowed() {
  return canOfferSetup({
    installed: Boolean(installLayout),
    config,
    connected: consoleReady,
    detected: detection?.backendDir,
  });
}

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  console.log(line);
  if (!logFile) return;
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.appendFileSync(logFile, `${line}\n`, "utf8");
  } catch {
    /* ignore log failures */
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sendStatus() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const webContents = mainWindow.webContents;
  if (webContents.isDestroyed()) return;
  if (webContents.getURL() === LOADING_URL) webContents.send("desktop:backend-status", buildStatus());
  if (tray && trayMenuDirty) {
    trayMenuDirty = false;
    updateTrayMenu();
  }
}

function readLocalComponentVersions() {
  const dir = config?.backendCwd || installLayout?.backendDir || "";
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

function hasLocalBackendPidFiles() {
  const dir = config?.backendCwd || "";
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
    const u = new URL(config?.consoleUrl || "");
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

async function stopConfiguredLocalBackend() {
  if (backend?.isRunning()) {
    return backend.stopAndWait(3000, 1500);
  }
  if (!config?.backendCwd || !isLocalConsoleUrl()) return true;
  if (!consoleReady && !hasLocalBackendPidFiles()) return true;
  await terminateOrphanDaemonOnWindows(config.backendCwd);
  const cmd = config.backendCommand || (installLayout?.uvDir ? findUvBinary(installLayout.uvDir) : "") || "uv";
  const env = { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" };
  if (path.isAbsolute(cmd) && /^uv(?:\.exe)?$/i.test(path.basename(cmd))) {
    env.PATH = [path.dirname(cmd), process.env.PATH].filter(Boolean).join(path.delimiter);
  }
  log(`stopping local backend in ${config.backendCwd} via ${cmd} run pallas stop`);
  await new Promise((resolve) => {
    execFile(cmd, ["run", "pallas", "stop"], { cwd: config.backendCwd, env, windowsHide: true, timeout: 8000 }, () => resolve());
  });
  consoleReady = false;
  return true;
}

function buildStatus(extra = {}) {
  const backendStatus = backend
    ? backend.getStatus()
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
    consoleUrl: config?.consoleUrl ?? "",
    healthUrl: config?.healthUrl ?? "",
    consoleReady,
    activeView,
    windowMaximized: Boolean(mainWindow?.isMaximized?.()),
    initialLoginKey,
    closePromptOpen,
    releaseInfoFetching,
    healthMessage,
    startup: startupSnapshot(),
    backend: backendStatus,
    backendDir: config?.backendCwd || null,
    detectionSource: detection?.source ?? null,
    logDir,
    logFile,
    closeToTray: config?.closeToTray ?? false,
    closeActionConfirmed: config?.closeActionConfirmed ?? false,
    autoStartBackend: config?.autoStartBackend ?? false,
    autoLaunch: config?.autoLaunch ?? false,
    theme: config?.theme ?? "system",
    canAutoLaunch: canAutoLaunch(),
    availableUpdate,
    latestReleaseInfo,
    localVersions: readLocalComponentVersions(),
    componentUpdate,
    hasBackendLogs: Boolean(backendLogsDir()),
    canResetToSetup: Boolean(installLayout && !setupTask && !setup),
    shuttingDown: Boolean(shutdownInProgress),
    ...(setup ? { setup } : {}),
    ...extra,
  };
}

function setupBackendManager() {
  if (startup?.mode === "managed" && startup.phase !== "starting") startup = null;
  const env = { PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" };
  // The daemon starts its own workers by invoking uv by name.
  if (path.isAbsolute(config.backendCommand) && /^uv(?:\.exe)?$/i.test(path.basename(config.backendCommand))) {
    env.PATH = [path.dirname(config.backendCommand), process.env.PATH].filter(Boolean).join(path.delimiter);
  }
  const isManagedDaemon =
    process.platform === "win32" &&
    Boolean(config.backendCommand) &&
    Boolean(config.backendCwd) &&
    Array.isArray(config.backendArgs) &&
    config.backendArgs.includes("pallas") &&
    config.backendArgs.includes("daemon");
  const gracefulStop = isManagedDaemon
    ? () => new Promise((resolve) => {
        execFile(
          config.backendCommand,
          ["run", "pallas", "stop"],
          { cwd: config.backendCwd, env: { ...process.env, ...env }, windowsHide: true, timeout: 4000 },
          () => resolve(),
        );
      })
    : null;
  backend = createBackendManager({
    command: config.backendCommand,
    args: config.backendArgs,
    cwd: config.backendCwd,
    env,
    logFile: path.join(logDir, "backend.log"),
    gracefulStop,
    canStart: () => !quitting && !shutdownInProgress,
    onStartupOutput: () => {
      if (startup?.mode !== "managed" || startup.endedAt !== null || startupOutputTimer !== null) return;
      startupOutputTimer = setTimeout(() => {
        startupOutputTimer = null;
        if (!quitting && startup?.mode === "managed" && startup.endedAt === null) sendStatus();
      }, 500);
    },
    onStatus: status => {
      if (startup?.mode === "managed" && startup.endedAt === null &&
          ["waiting", "frontend", "loading"].includes(startup.phase) && !status.running && (status.lastExit || status.lastError)) {
        finishStartup("failed");
      }
      if (consoleReady && !status.running && status.lastError && isLocalConsoleUrl()) {
        loadedConsoleUrl = "";
        consoleUnavailable();
        return;
      }
      trayMenuDirty = true;
      sendStatus();
    },
    log,
  });
  trayMenuDirty = true;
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

async function resolveDetectedBackend({ explicitCwd = config.backendCwd, force = false } = {}) {
  if (detectionAttempted && !force) return detection;
  detectionAttempted = true;
  const appDir = app?.isPackaged && process.execPath ? path.dirname(process.execPath) : "";
  let found = detectBackendInstallation({
    platform: process.platform,
    env: process.env,
    homeDir: os.homedir(),
    explicitCwd: explicitCwd || "",
    appDir,
  });
  if (found && !explicitCwd && !config.backendCommand && !config.localBackendOverride && setupPending() &&
      pathKey(found.backendDir) === pathKey(installLayout.backendDir)) {
    found = null;
  }
  if (!found && !setupPending() && defaultConfigExists() && isPallasBotDir(installLayout.backendDir)) {
    const uvPath = findUvBinary(installLayout.uvDir);
    if (uvPath && fs.existsSync(path.join(installLayout.backendDir, ".venv"))) {
      found = { source: "managed-install", backendDir: installLayout.backendDir, backendCommand: uvPath,
        backendArgs: ["run", "pallas", "daemon"] };
    }
  }
  if (!found) {
    detection = { source: "none" };
    log("no local Pallas-Bot installation detected");
    sendStatus();
    return null;
  }
  detection = found;
  config.backendCwd = found.backendDir;
  if (!config.backendCommand) {
    if (found.backendCommand) {
      config.backendCommand = found.backendCommand;
      config.backendArgs = [...found.backendArgs];
    } else {
      const launch = defaultBackendLaunch();
      const bundledUv = installLayout?.uvDir ? findUvBinary(installLayout.uvDir) : "";
      config.backendCommand = !commandExistsOnPath(launch.command) && bundledUv ? bundledUv : launch.command;
      config.backendArgs = [...launch.args];
    }
    autoDetectedCommand = true;
  }
  log(`detected Pallas-Bot installation source=${found.source} dir=${found.backendDir}`);
  setupBackendManager();
  sendStatus();
  return found;
}

let frontendWaitStartedAt = 0;

async function isConsoleFrontendPending(response, signal) {
  if (config?.smokeTest || typeof response?.json !== "function") return false;
  let payload;
  try {
    payload = await response.json();
  } catch {
    return false;
  }
  if (!payload || typeof payload !== "object" || !payload.console) return false;
  if (payload.console.version || payload.console.pallas_webui_dev_mode) {
    frontendWaitStartedAt = 0;
    return false;
  }
  try {
    const uiRes = await fetch(config.consoleUrl, { method: "GET", redirect: "follow", signal });
    if (uiRes.status !== 503) {
      frontendWaitStartedAt = 0;
      return false;
    }
    if (!frontendWaitStartedAt) frontendWaitStartedAt = Date.now();
    // Wait up to 30s for background WebUI bootstrap, then let the page show backend guidance.
    return Date.now() - frontendWaitStartedAt < 30000;
  } catch {
    return false;
  }
}

async function checkHealth() {
  if (setupAllowed()) {
    const state = await checkSetupPort(8088);
    healthMessage = state === "occupied" ? "端口已被其他程序占用" : "";
    return state === "pallas";
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const response = await fetch(config.healthUrl, {
      method: "GET",
      redirect: "manual",
      signal: controller.signal,
    });
    if (response.status >= 200 && response.status < 300) {
      if (await isConsoleFrontendPending(response, controller.signal)) {
        healthMessage = "后端已启动，正在等待控制台前端就绪";
        return false;
      }
      healthMessage = "";
      return true;
    }
    healthMessage = `后端返回 HTTP ${response.status}`;
    return false;
  } catch (error) {
    healthMessage = error && error.name === "AbortError" ? "等待后端超时" : "无法连接后端";
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function showLoadingPage() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const current = mainWindow.webContents.getURL();
  if (current === LOADING_URL) return;
  await mainWindow.loadFile(LOADING_PAGE).catch((error) => {
    log(`failed to load loading page: ${error?.message || error}`);
  });
}

function readInitialLoginKey() {
  const targetDir = config?.backendCwd || installLayout?.backendDir || "";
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
  if (config?.smokeTest || !mainWindow || mainWindow.isDestroyed() || !isLocalConsoleUrl()) return;
  const info = readInitialLoginKey();
  if (!info || announcedInitialKeyPath === info.filePath) return;
  announcedInitialKeyPath = info.filePath;
  initialLoginKey = info;
  setOverlayVisible(true);
  trayMenuDirty = true;
  sendStatus();
}

async function ensureConsole({ force = false, allowAutoStart = true } = {}) {
  if (setupTask || quitting) return;
  if (force && consoleReady) consoleUnavailable();
  const generation = ++loadGeneration;
  if (consoleReady) {
    sendStatus();
    return;
  }
  if (!startup || startup.endedAt !== null) beginStartup();
  await showLoadingPage();
  sendStatus();
  if (generation !== loadGeneration || quitting) return;

  let startedBackend = startup?.mode === "managed";
  while (!quitting && generation === loadGeneration) {
    const healthy = await checkHealth();
    if (generation !== loadGeneration || quitting) return;
    if (startup?.phase === "failed") return;
    if (healthy) {
      await displayConsole(generation);
      return;
    }

    if (!detectionAttempted && !startedBackend && !backend?.isRunning()) {
      advanceStartup("detecting");
      await resolveDetectedBackend();
      if (generation !== loadGeneration) return;
    }
    if (setupAllowed() && !setup) {
      const dir = selectedSetupDir || installLayout.backendDir;
      try {
        setSetup({ phase: "offer", ...setupDirectoryInfo(dir) });
      } catch (error) {
        setSetup({ phase: "error", backendDir: dir, error: error.message });
      }
    } else if (!setupAllowed() && setup) {
      setSetup(null);
    }
    if (
      allowAutoStart &&
      !startedBackend &&
      config.backendCommand &&
      (config.autoStartBackend || config.smokeTest) &&
      backend &&
      !backend.isRunning()
    ) {
      startedBackend = true;
      log("backend not reachable, starting managed backend");
      advanceStartup("starting", "managed");
      const status = backend.start();
      if (status.lastError || !status.running) {
        finishStartup("failed");
        return;
      }
      advanceStartup("waiting", "managed");
    }

    if (backend?.isRunning()) {
      advanceStartup(healthMessage.includes("前端") ? "frontend" : "waiting", startedBackend ? "managed" : "connection");
    } else if (healthMessage.includes("前端")) {
      advanceStartup("frontend");
    } else if (!startedBackend) {
      startup = null;
    }
    sendStatus();
    await delay(1000);
  }
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function openExternalUrl(url) {
  if (!/^https?:\/\//i.test(url) && !/^mailto:/i.test(url)) return;
  void shell.openExternal(url);
}

function isConsoleUrl(url) {
  try {
    const target = new URL(url);
    if (!config || target.origin !== config.origin) return false;
    const basePath = new URL(config.consoleUrl).pathname;
    if (basePath === "/") return true;
    const base = basePath.replace(/\/$/, "");
    return target.pathname === base || target.pathname.startsWith(`${base}/`);
  } catch {
    return false;
  }
}

function windowBackground() {
  const dark = config.theme === "dark" || (config.theme === "system" && nativeTheme?.shouldUseDarkColors);
  return dark ? "#141416" : "#fcfcfc";
}

function webPreferences() {
  return {
    preload: path.join(__dirname, "preload.cjs"),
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
  if (!consoleView || !mainWindow || mainWindow.isDestroyed()) return;
  const visible = consoleReady && activeView === "console" && !overlayVisible && !shutdownInProgress;
  if (visible) {
    const { width, height } = mainWindow.getContentBounds();
    consoleView.setBounds({
      x: 0,
      y: TITLEBAR_HEIGHT,
      width,
      height: Math.max(0, height - TITLEBAR_HEIGHT),
    });
  }
  consoleView.setVisible(visible);
}

function setActiveView(view) {
  if (!["home", "settings", "logs", "console"].includes(view) || (view === "console" && !consoleReady)) {
    return { ok: false, error: "当前视图不可用。" };
  }
  activeView = view;
  if (view === "settings") prefetchLatestReleaseInfo();
  syncConsoleViewBounds();
  const contents = mainWindow?.webContents;
  if (contents && !contents.isDestroyed() && contents.getURL() === LOADING_URL) {
    contents.send("desktop:navigate-view", view);
  }
  sendStatus();
  return { ok: true };
}

function setOverlayVisible(visible) {
  overlayVisible = Boolean(visible || closePromptOpen || initialLoginKey);
  syncConsoleViewBounds();
}

function consoleUnavailable() {
  ++loadGeneration;
  consoleReady = false;
  trayMenuDirty = true;
  if (activeView === "console") activeView = "home";
  syncConsoleViewBounds();
  sendStatus();
}

function consoleLoadFailed(contents, message) {
  if (contents !== consoleView?.webContents || !consoleReady || quitting) return;
  healthMessage = message || "页面加载失败";
  loadedConsoleUrl = "";
  consoleUnavailable();
  const generation = loadGeneration;
  setTimeout(() => {
    if (generation === loadGeneration) void ensureConsole({ force: true });
  }, 1000);
}

function finishSmokeTest(contents) {
  const url = contents.getURL();
  if (!config.smokeTest || !isConsoleUrl(url)) return;
  log(`smoke test loaded ${url}`);
  setTimeout(() => {
    quitting = true;
    const finish = () => app.exit(0);
    if (backend?.isRunning()) {
      void backend.stopAndWait(2500, 1500).finally(finish);
    } else {
      finish();
    }
  }, 300);
}

function ensureConsoleView() {
  if (!mainWindow || mainWindow.isDestroyed() || typeof WebContentsView !== "function") return null;
  if (consoleView && !consoleView.webContents.isDestroyed()) return consoleView;
  consoleView = new WebContentsView({ webPreferences: webPreferences() });
  consoleView.setVisible(false);
  consoleView.setBackgroundColor?.(windowBackground());
  mainWindow.contentView.addChildView(consoleView);
  const contents = consoleView.webContents;
  guardNavigation(contents, isConsoleUrl);
  contents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return;
    log(`did-fail-load url=${url} code=${code} description=${description}`);
    consoleLoadFailed(contents, description);
  });
  contents.on("did-finish-load", () => finishSmokeTest(contents));
  loadedConsoleUrl = "";
  return consoleView;
}

function disposeConsoleView() {
  const view = consoleView;
  consoleView = null;
  initialLoginKey = null;
  announcedInitialKeyPath = "";
  setOverlayVisible(false);
  loadedConsoleUrl = "";
  if (!view || view.webContents.isDestroyed()) return;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.contentView.removeChildView(view);
  view.webContents.close();
}

async function displayConsole(generation = loadGeneration) {
  const view = ensureConsoleView();
  if (!view) return;
  const contents = view.webContents;
  const target = config.consoleUrl;
  const load = loadedConsoleUrl !== target;
  advanceStartup("loading");
  if (load) {
    log(`backend ready, loading ${target}`);
    try {
      await contents.loadURL(target);
    } catch (error) {
      if (generation !== loadGeneration || quitting || contents !== consoleView?.webContents) return;
      healthMessage = "控制台页面加载失败";
      loadedConsoleUrl = "";
      finishStartup("failed");
      consoleUnavailable();
      return;
    }
  }
  if (generation !== loadGeneration || quitting || contents !== consoleView?.webContents || startup?.phase === "failed") return;
  loadedConsoleUrl = target;
  consoleReady = true;
  setup = null;
  trayMenuDirty = true;
  finishStartup("ready");
  promptInitialLoginKeyIfNeeded();
  setActiveView("console");
}

function reloadConsole() {
  if (consoleReady && consoleView) {
    consoleView.webContents.reload();
  } else {
    detectionAttempted = false;
    void ensureConsole({ force: true });
  }
  return { ok: true };
}

function handleWindowClose(event) {
  if (quitting) return;
  event.preventDefault();
  if (setupTask) {
    if (config.closeToTray && tray) mainWindow.hide();
    else mainWindow.minimize();
    return;
  }
  if (!tray || config.disableTray || config.closeActionConfirmed) {
    if (tray && !config.disableTray && config.closeToTray) mainWindow.hide();
    else app.quit();
    return;
  }
  if (closePromptOpen) return;
  closePromptOpen = true;
  showMainWindow();
  setOverlayVisible(true);
  mainWindow.webContents.send("desktop:prompt-close");
}

function confirmClose(choice) {
  if (!closePromptOpen || !["tray", "quit", "cancel"].includes(choice?.action)) {
    return { ok: false, error: "无效的关闭操作。" };
  }
  const { action, remember } = choice;
  if (action !== "cancel" && remember === true) {
    const patch = { closeToTray: action === "tray", closeActionConfirmed: true };
    try {
      updateSettingsFile(config.settingsPath, patch);
      Object.assign(config, patch);
      updateTrayMenu();
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }
  closePromptOpen = false;
  setOverlayVisible(false);
  sendStatus();
  if (action === "tray") mainWindow.hide();
  if (action === "quit") app.quit();
  return { ok: true };
}

function createWindow() {
  const icon = nativeImage.createFromPath(LOGO_PATH);
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 900,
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

  mainWindow.once("ready-to-show", () => {
    mainWindow?.show();
    if (config.openDevTools) mainWindow?.webContents.openDevTools({ mode: "detach" });
  });
  guardNavigation(mainWindow.webContents, url => url === LOADING_URL);
  mainWindow.webContents.on("did-finish-load", () => {
    setOverlayVisible(false);
    sendStatus();
    if (closePromptOpen) mainWindow.webContents.send("desktop:prompt-close");
  });
  for (const name of ["resize", "maximize", "unmaximize", "enter-full-screen", "leave-full-screen"]) {
    mainWindow.on(name, () => {
      syncConsoleViewBounds();
      sendStatus();
    });
  }
  mainWindow.on("close", handleWindowClose);
  mainWindow.on("closed", () => {
    mainWindow = null;
    disposeConsoleView();
    ++loadGeneration;
    consoleReady = false;
  });
  void showLoadingPage().then(() => ensureConsole());
}

function setTraySetting(key, menuItem, apply) {
  const next = Boolean(menuItem.checked);
  let applied = false;
  try {
    if (apply) {
      apply(next);
      applied = true;
    }
    updateSettingsFile(config.settingsPath, { [key]: next });
    config[key] = next;
  } catch (error) {
    log(`save ${key} failed: ${error?.message || error}`);
    menuItem.checked = Boolean(config[key]);
    if (applied) {
      try {
        apply(menuItem.checked);
      } catch (rollbackError) {
        log(`restore ${key} failed: ${rollbackError?.message || rollbackError}`);
      }
    }
  }
  updateTrayMenu();
  sendStatus();
}

function canAutoLaunch() {
  return process.platform === "darwin" || (process.platform === "win32" &&
    (!process.env.PORTABLE_EXECUTABLE_DIR || Boolean(process.env.PORTABLE_EXECUTABLE_FILE)));
}

function setAutoLaunch(openAtLogin) {
  const file = process.platform === "win32" && process.env.PORTABLE_EXECUTABLE_FILE;
  app.setLoginItemSettings(file ? { openAtLogin, path: file } : { openAtLogin });
}

function backendLogsDir() {
  const targetDir = config?.backendCwd || installLayout?.backendDir || "";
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

function openDesktopSettingsView() {
  showMainWindow();
  setActiveView("settings");
}

function showConsoleOrHome() {
  showMainWindow();
  setActiveView(consoleReady ? "console" : "home");
}

function updateTrayMenu() {
  if (!tray) return;
  const backendStatus = backend?.getStatus();
  const managed = Boolean(backendStatus?.managed);
  const targetDir = config?.backendCwd || installLayout?.backendDir || "";
  const backendLogDir = backendLogsDir();
  let backendDirExists = false;
  try {
    backendDirExists = fs.statSync(targetDir, { throwIfNoEntry: false })?.isDirectory() ?? false;
  } catch {
    /* unavailable directory */
  }
  const update = availableUpdate;
  const initialKey = readInitialLoginKey();
  const contextMenu = Menu.buildFromTemplate([
    ...(update?.hasUpdate ? [
      { label: `发现新版本 ${update.tag}（前往下载）`, click: () => openExternalUrl(update.url) },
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
      click: reloadConsole,
    },
    {
      label: "停止后端",
      enabled: Boolean(!setupTask && (backendStatus?.running || (consoleReady && config?.backendCwd && isLocalConsoleUrl()))),
      click: () => {
        void stopBackendAction();
      },
    },
    {
      label: "重启托管后端",
      enabled: managed && !setupTask && (Boolean(backendStatus?.running) || !consoleReady),
      click: () => {
        void restartBackend();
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
        showMainWindow();
        void chooseBackendDir().then(result => {
          if (!result.error || !mainWindow || mainWindow.isDestroyed()) return;
          setActiveView("home");
          mainWindow.webContents.send("desktop:action-error", result.error);
        });
      },
    },
    ...(installLayout ? [{
      label: "返回首次设置…",
      enabled: !setupTask && !setup && !componentUpdate?.running,
      click: () => {
        showMainWindow();
        void resetToSetup();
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
        fs.mkdirSync(logDir, { recursive: true });
        void shell.openPath(logDir);
      },
    },
    { type: "separator" },
    {
      label: "启动应用时自动启动后端",
      type: "checkbox",
      checked: Boolean(config?.autoStartBackend),
      click: (menuItem) => setTraySetting("autoStartBackend", menuItem),
    },
    {
      label: "关闭窗口时最小化到托盘",
      type: "checkbox",
      checked: Boolean(config?.closeToTray),
      click: (menuItem) => setTraySetting("closeToTray", menuItem),
    },
    {
      label: "开机自启",
      type: "checkbox",
      checked: Boolean(config?.autoLaunch),
      enabled: canAutoLaunch(),
      click: (menuItem) => setTraySetting("autoLaunch", menuItem, setAutoLaunch),
    },
    { type: "separator" },
    {
      label: "退出",
      click: () => {
        quitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(contextMenu);
}

function createTray() {
  if (config.disableTray) return;
  try {
    const source = nativeImage.createFromPath(LOGO_PATH);
    const trayIcon = source.isEmpty() ? source : source.resize({ width: 16, height: 16 });
    tray = new Tray(trayIcon);
    tray.setToolTip(APP_NAME);
    tray.on("click", showConsoleOrHome);
    trayMenuDirty = true;
    updateTrayMenu();
  } catch (error) {
    log(`tray unavailable: ${error?.message || error}`);
    tray = null;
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

async function startBackend() {
  if (quitting || shutdownInProgress) return { ok: false, error: "桌面应用正在退出。" };
  if (setupTask) return { ok: false, error: "请等待首次设置完成。" };
  if (!config?.backendCommand) {
    await resolveDetectedBackend({ force: true });
  }
  if (!backend || !config?.backendCommand) {
    return { ok: false, error: "未找到本地 Pallas-Bot 安装目录，请先选择安装目录" };
  }
  if (backend.isRunning()) {
    if (startup?.phase === "failed") startup = null;
    void ensureConsole({ force: true });
    return { ok: true };
  }
  log("starting managed backend on user request");
  consoleUnavailable();
  beginStartup("managed", "starting");
  const status = backend.start();
  if (status.lastError || !status.running) {
    finishStartup("failed");
    return { ok: false, error: status.lastError || "后端未启动。" };
  }
  advanceStartup("waiting", "managed");
  void ensureConsole({ force: true });
  return { ok: true };
}

async function stopBackendAction() {
  if (setupTask || componentUpdate?.running) return { ok: false, error: "请等待当前任务完成。" };
  ++loadGeneration;
  startup = null;
  backend?.endStartupPreview?.();
  await stopConfiguredLocalBackend();
  loadedConsoleUrl = "";
  consoleUnavailable();
  return { ok: true };
}

async function restartBackend() {
  if (quitting || shutdownInProgress) return { ok: false, error: "桌面应用正在退出。" };
  if (setupTask) return { ok: false, error: "请等待首次设置完成。" };
  if (!config?.backendCommand) {
    await resolveDetectedBackend({ force: true });
  }
  if (!backend || !config?.backendCommand) {
    return { ok: false, error: "未找到本地 Pallas-Bot 安装目录，请先选择安装目录" };
  }
  log("restarting managed backend");
  loadedConsoleUrl = "";
  consoleUnavailable();
  if (quitting || shutdownInProgress) return { ok: false, error: "桌面应用正在退出。" };
  beginStartup("managed", "restarting");
  const status = await backend.restart();
  if (status.lastError || !status.running) {
    finishStartup("failed");
    return { ok: false, error: status.lastError || "后端未启动。" };
  }
  advanceStartup("waiting", "managed");
  void ensureConsole({ force: true });
  return { ok: true };
}

async function chooseBackendDir() {
  if (setupTask) return { ok: false, error: "请等待首次设置完成。" };
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: "窗口不可用" };
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "选择 Pallas-Bot 安装目录",
    buttonLabel: "选择目录",
    properties: ["openDirectory"],
  });
  if (result.canceled || !result.filePaths?.length) return { ok: false, canceled: true };
  if (setupTask) return { ok: false, error: "请等待首次设置完成。" };
  const dir = path.resolve(result.filePaths[0]);
  if (setupPending(dir)) {
    return { ok: false, error: "这个目录的首次设置尚未完成，请先重试准备。" };
  }
  if (!isPallasBotDir(dir)) {
    return { ok: false, error: "请选择包含 pallas 目录以及 pyproject.toml 或 bot.py 的 Pallas-Bot 安装目录。" };
  }
  try {
    const patch = { backendCwd: dir };
    if (/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/pallas\/$/.test(config.consoleUrl)) {
      const port = existingConsolePort(dir);
      const url = new URL(config.consoleUrl);
      if (port && Number(url.port) !== port) {
        url.port = String(port);
        patch.consoleUrl = url.href;
      }
    }
    if (backend?.isRunning() && !await backend.stopAndWait(3000, 1500)) {
      return { ok: false, error: "未能确认后端已停止，已取消切换目录。" };
    }
    updateSettingsFile(config.settingsPath, patch);
    if (patch.consoleUrl) setConsoleUrl(patch.consoleUrl);
  } catch (error) {
    log(`save settings failed: ${error?.message || error}`);
    return { ok: false, error: error.message };
  }
  disposeConsoleView();
  config.backendCwd = dir;
  startup = null;
  consoleUnavailable();
  setSetup(null);
  if (autoDetectedCommand) {
    config.backendCommand = "";
    config.backendArgs = [];
    autoDetectedCommand = false;
  }
  detectionAttempted = false;
  detection = null;
  log(`selected backend directory ${dir}`);
  await resolveDetectedBackend({ explicitCwd: dir, force: true });
  void ensureConsole({ force: true, allowAutoStart: false });
  return { ok: true, backendDir: dir, detection: detection?.source ?? null };
}

function setupDirectoryInfo(dir) {
  const consolePort = existingConsolePort(dir);
  return { backendDir: dir, reuseConfig: consolePort !== null, consolePort: consolePort ?? 8088 };
}

function setupDirectoryInfoSafe(info) {
  try {
    return setupDirectoryInfo(info.backendDir);
  } catch {
    return info;
  }
}

async function chooseSetupBackendDir(event) {
  if (!trustedSetupSender(event, mainWindow?.webContents, LOADING_URL) || !setupAllowed() || setupTask) {
    return { ok: false, error: "当前不能选择后端目录。" };
  }
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "选择后端安装目录", properties: ["openDirectory", "createDirectory"],
  });
  if (result.canceled || !result.filePaths.length) return { ok: false, canceled: true };
  if (setupTask || !setupAllowed() || !trustedSetupSender(event, mainWindow?.webContents, LOADING_URL)) {
    return { ok: false, error: "首次设置状态已变化，请重试。" };
  }
  try {
    const dir = validateBackendDir(result.filePaths[0], path.dirname(process.execPath), inspectExistingBackend);
    const info = setupDirectoryInfo(dir);
    selectedSetupDir = dir;
    setSetup({ phase: "offer", ...info });
    return { ok: true, ...info };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

function electronRequestFetch(reqSession, proxy, url, { headers = {}, signal } = {}) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted?.();
    const requestOptions = { url, redirect: "manual" };
    if (reqSession) requestOptions.session = reqSession;
    const request = net.request(requestOptions);
    for (const [key, value] of Object.entries(headers)) request.setHeader(key, value);
    let incoming;
    const abort = () => {
      incoming?.destroy(signal.reason);
      request.abort();
      reject(signal.reason);
    };
    signal?.addEventListener?.("abort", abort, { once: true });
    // Electron can close the request side before the response body arrives.
    const cleanup = () => signal?.removeEventListener?.("abort", abort);
    request.on("error", error => {
      cleanup();
      incoming?.destroy(error);
      reject(error);
    });
    let sent = false;
    request.on("login", (info, callback) => {
      if (!info.isProxy || !proxy?.username || sent) return callback();
      sent = true;
      callback(decodeURIComponent(proxy.username), decodeURIComponent(proxy.password));
    });
    request.on("redirect", (_status, _method, target) => {
      url = target;
      request.followRedirect();
    });
    request.once("response", response => {
      incoming = response;
      response.once("close", cleanup);
      response.once("end", cleanup);
      response.on("aborted", () => response.destroy(new Error("下载已中断")));
      const body = Readable.toWeb(response);
      const status = response.statusCode;
      resolve({
        url, status, ok: status >= 200 && status < 300, body, headers: new Headers(response.headers),
        json: () => new Response(body).json(),
      });
    });
    request.end();
  });
}

async function setupFetch(proxySession, proxyUrl) {
  if (!proxyUrl) {
    if (net && typeof net.request === "function") {
      return (url, options) => electronRequestFetch(null, null, url, options);
    }
    return globalThis.fetch;
  }
  const proxy = new URL(proxyUrl);
  const proxyRules = proxy.protocol === "socks5:" || proxy.protocol === "socks5h:"
    ? `socks5://${proxy.host}`
    : proxy.origin;
  await proxySession.setProxy({ mode: "fixed_servers", proxyRules });
  await proxySession.forceReloadProxyConfig();
  return (url, options) => electronRequestFetch(proxySession, proxy, url, options);
}

function setConsoleUrl(consoleUrl) {
  if (config.consoleUrl !== consoleUrl) disposeConsoleView();
  config.consoleUrl = consoleUrl;
  config.origin = new URL(consoleUrl).origin;
  config.healthUrl = buildHealthUrl(consoleUrl);
}

async function resetToSetup(event) {
  if (event && !trustedSetupSender(event, mainWindow?.webContents, LOADING_URL)) {
    return { ok: false, error: "无法从此页面返回首次设置。" };
  }
  if (!installLayout) return { ok: false, error: "当前版本不支持首次设置向导。" };
  if (setupTask || componentUpdate?.running) return { ok: false, error: "请等待当前任务完成。" };
  if (backend?.isRunning() && !await backend.stopAndWait(3000, 1500)) {
    return { ok: false, error: "未能确认后端已停止，请稍后重试。" };
  }
  try {
    updateSettingsFile(config.settingsPath, {
      backendCwd: undefined,
      backendCommand: undefined,
      backendArgs: undefined,
      consoleUrl: undefined,
    });
  } catch (error) {
    log(`reset settings failed: ${error?.message || error}`);
    return { ok: false, error: error.message };
  }
  disposeConsoleView();
  setConsoleUrl(DEFAULT_CONSOLE_URL);
  config.backendCwd = "";
  config.backendCommand = "";
  config.backendArgs = [];
  autoDetectedCommand = false;
  detection = { source: "none" };
  detectionAttempted = true;
  backend = null;
  consoleUnavailable();
  healthMessage = "";
  selectedSetupDir = "";
  trayMenuDirty = true;
  setActiveView("home");
  const dir = installLayout.backendDir;
  try {
    setSetup({ phase: "offer", ...setupDirectoryInfo(dir) });
  } catch (error) {
    setSetup({ phase: "error", backendDir: dir, error: error.message });
  }
  log("returned to first-run setup");
  return { ok: true };
}

function startFirstRun(event, input) {
  if (!trustedSetupSender(event, mainWindow?.webContents, LOADING_URL)) {
    return { ok: false, error: "无法从此页面执行首次设置。" };
  }
  if (setupTask || !setupAllowed() || !["offer", "error"].includes(setup?.phase)) {
    return { ok: false, error: "当前不能开始首次设置，请重新检查后端。" };
  }
  let options;
  let choice;
  let info;
  let overwriteConfig = false;
  try {
    options = validateSetupOptions(input);
    const dir = selectedSetupDir || installLayout.backendDir;
    if (options.backendDir && options.backendDir !== dir) throw new Error("请重新选择后端目录。");
    const target = validateBackendDir(dir, path.dirname(process.execPath), inspectExistingBackend);
    if (selectedSetupDir && target !== selectedSetupDir) throw new Error("后端目录已变化，请重新选择。");
    info = setupDirectoryInfo(dir);
    overwriteConfig = Boolean(info.reuseConfig && input?.overwriteDbConfig);
    if (info.reuseConfig && !overwriteConfig) options.consolePort = info.consolePort;
    choice = info.reuseConfig && !overwriteConfig
      ? { backend: "sqlite" }
      : { ...validateSetupChoice(input), superusers: options.superusers };
  } catch (error) {
    return { ok: false, error: error.message };
  }

  ++loadGeneration;
  trayMenuDirty = true;
  setupAbortController = new AbortController();
  setSetup({ ...info, ...setupStatus("running", "connection", info.reuseConfig) });
  setupTask = performSetup(info, choice, { ...options, overwriteConfig }, setupAbortController.signal);
  return setupTask;
}

async function performSetup(info, choice, options, signal) {
  const { network, consolePort } = options;
  const layout = { ...installLayout, backendDir: info.backendDir };
  const logger = createLogger(layout.logFile);
  const logLine = line => logger(scrubSetupLog(line, choice, network));
  let stage = "connection";
  let resume = false;
  let proxySession;
  try {
    const state = await checkSetupPort(consolePort, signal);
    checkCancelled(signal);
    if (state === "pallas") {
      const consoleUrl = `http://127.0.0.1:${consolePort}/pallas/`;
      if (consoleUrl !== config.consoleUrl) updateSettingsFile(config.settingsPath, { consoleUrl });
      setConsoleUrl(consoleUrl);
      resume = true;
      setSetup(null);
      return { ok: true };
    }
    if (state === "occupied") throw Object.assign(new Error("端口已占用"), { code: "PORT_OCCUPIED" });
    if (quitting) return { ok: false, error: "桌面应用正在退出。" };
    if (network.proxyUrl) proxySession = session.fromPartition("setup-proxy", { cache: false });
    const fetchImpl = await setupFetch(proxySession, network.proxyUrl);
    checkCancelled(signal);
    const pendingPath = path.join(layout.baseDir, ".desktop-setup-pending");
    fs.mkdirSync(layout.baseDir, { recursive: true });
    fs.writeFileSync(pendingPath, layout.backendDir);
    const dbChoiceWithToken = network?.githubToken ? { ...choice, githubToken: network.githubToken } : choice;
    const result = await runInstall({
      layout, dbChoice: dbChoiceWithToken, overwriteConfig: Boolean(options.overwriteConfig), network, consolePort, signal, fetchImpl, log: logLine,
      onStage(next) {
        stage = next;
        setSetup({ ...info, ...setupStatus("running", stage, info.reuseConfig) });
      },
      onProgress(progress) {
        const detail = scrubSetupLog(progress.detail || "", choice, network);
        setSetup({ ...info, ...setupStatus("running", stage, info.reuseConfig, null, { ...progress, detail }) });
      },
    });
    fs.rmSync(pendingPath, { force: true });
    setConsoleUrl(result.settings.consoleUrl);
    config.backendCwd = result.backendDir;
    config.backendCommand = result.uvPath;
    config.backendArgs = [...result.manifest.args];
    setupBackendManager();
    detection = { source: "managed-install", backendDir: result.backendDir };
    detectionAttempted = true;
    resume = true;
    setSetup(null);
    if (backend && !backend.isRunning()) {
      log("first-run setup complete, starting managed backend");
      beginStartup("managed", "starting");
      const status = backend.start();
      if (status.lastError || !status.running) finishStartup("failed");
      else advanceStartup("waiting", "managed");
    }
    return { ok: true };
  } catch (error) {
    logLine(error?.message || error);
    const code = signal.aborted ? "SETUP_CANCELLED" : error?.code;
    const failure = setupStatus("error", stage, info.reuseConfig, code);
    const current = setupDirectoryInfoSafe(info);
    if (current.reuseConfig && code === "PORT_OCCUPIED") failure.error = "已有配置的控制台端口被占用。请先释放端口或修改后端配置。";
    setSetup({ ...failure, ...current, consolePort: current.reuseConfig ? current.consolePort : consolePort });
    return { ok: false, error: failure.error };
  } finally {
    if (proxySession) {
      await proxySession.closeAllConnections().catch(() => {});
      await proxySession.clearAuthCache().catch(() => {});
      await proxySession.setProxy({ mode: "direct" }).catch(() => {});
    }
    setupAbortController = null;
    setupTask = null;
    trayMenuDirty = true;
    sendStatus();
    if (resume && startup?.phase !== "failed") void ensureConsole({ force: true });
  }
}

function registerShellHandlers() {
  function handle(channel, action) {
    ipcMain.handle(`desktop:${channel}`, (event, value) => {
      if (!trustedSetupSender(event, mainWindow?.webContents, LOADING_URL)) {
        return { ok: false, error: "仅桌面窗口可执行此操作。" };
      }
      return action(value) ?? { ok: true };
    });
  }
  handle("window-minimize", () => mainWindow.minimize());
  handle("window-toggle-maximize", () => {
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  handle("window-close", () => mainWindow.close());
  handle("set-active-view", setActiveView);
  handle("set-overlay-visible", setOverlayVisible);
  handle("reload-console", reloadConsole);
  handle("open-console", () => consoleReady ? setActiveView("console") : reloadConsole());
  handle("open-console-external", async () => {
    await shell.openExternal(config.consoleUrl);
    return { ok: true };
  });
  handle("copy-text", text => {
    if (typeof text !== "string") return { ok: false, error: "复制内容无效。" };
    clipboard.writeText(text);
  });
  handle("confirm-close", confirmClose);
  handle("dismiss-initial-key", () => {
    initialLoginKey = null;
    setOverlayVisible(false);
    sendStatus();
  });
}

function registerIpcHandlers() {
  registerShellHandlers();
  ipcMain.handle("desktop:get-status", event => {
    const trusted = trustedSetupSender(event, mainWindow?.webContents, LOADING_URL);
    return buildStatus(trusted ? {} : { initialLoginKey: null, startup: null });
  });
  ipcMain.handle("desktop:get-log-sources", event => {
    if (!trustedSetupSender(event, mainWindow?.webContents, LOADING_URL)) return [];
    return resolveLogSources({
      logDir,
      installLogFile: installLayout?.logFile,
      backendLogsDir: backendLogsDir(),
    });
  });
  ipcMain.handle("desktop:read-log", (event, params) => {
    if (!trustedSetupSender(event, mainWindow?.webContents, LOADING_URL)) {
      return { exists: false, reset: true, offset: 0, size: 0, lines: [], truncated: false };
    }
    const sourceId = params?.sourceId;
    if (typeof sourceId !== "string") {
      return { exists: false, reset: true, offset: 0, size: 0, lines: [], truncated: false };
    }
    const source = resolveLogSources({
      logDir,
      installLogFile: installLayout?.logFile,
      backendLogsDir: backendLogsDir(),
    }).find(item => item.id === sourceId);
    if (!source) return { exists: false, reset: true, offset: 0, size: 0, lines: [], truncated: false };
    return readLogChunk(source.filePath, { offset: params?.offset ?? null });
  });
  ipcMain.handle("desktop:setup-local", startFirstRun);
  ipcMain.handle("desktop:reset-to-setup", resetToSetup);
  ipcMain.handle("desktop:choose-setup-backend-dir", chooseSetupBackendDir);
  ipcMain.handle("desktop:cancel-setup", event => {
    if (!trustedSetupSender(event, mainWindow?.webContents, LOADING_URL) || !setupTask) return { ok: false };
    setupAbortController.abort();
    return { ok: true };
  });
  ipcMain.handle("desktop:check-setup-port", async (event, port) => {
    if (!trustedSetupSender(event, mainWindow?.webContents, LOADING_URL) || !setupAllowed() || setupTask) return { ok: false };
    try {
      return { ok: true, state: await checkSetupPort(port) };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
  ipcMain.handle("desktop:retry", () => {
    if (startup?.endedAt !== null || startup?.mode !== "managed") startup = null;
    detectionAttempted = false;
    void ensureConsole({ force: true });
    return { ok: true };
  });
  ipcMain.handle("desktop:reload", reloadConsole);
  ipcMain.handle("desktop:start-backend", () => startBackend());
  ipcMain.handle("desktop:stop-backend", () => stopBackendAction());
  ipcMain.handle("desktop:restart-backend", () => restartBackend());
  ipcMain.handle("desktop:refresh-release-info", async (event) => {
    if (!trustedSetupSender(event, mainWindow?.webContents, LOADING_URL)) return { ok: false };
    latestReleaseInfo = null;
    prefetchLatestReleaseInfo();
    return { ok: true };
  });
  ipcMain.handle("desktop:update-component", async (event, target) => {
    if (!trustedSetupSender(event, mainWindow?.webContents, LOADING_URL)) {
      return { ok: false, error: "无法从此页面执行更新。" };
    }
    if (setupTask || componentUpdate?.running) return { ok: false, error: "已有安装或更新任务正在运行。" };
    const backendDir = config?.backendCwd || "";
    if (!backendDir || !isPallasBotDir(backendDir)) {
      return { ok: false, error: "请先选择有效的本地后端目录。" };
    }
    if (target !== "bot" && target !== "webui") return { ok: false, error: "不支持的更新目标。" };
    const label = target === "bot" ? "Pallas-Bot" : "控制台 WebUI";
    componentUpdate = { target, running: true, detail: `正在准备更新 ${label}…`, percent: null, error: "" };
    sendStatus();
    const logger = createLogger(path.join(logDir, "install.log"));
    try {
      if (target === "bot") {
        startup = null;
        backend?.endStartupPreview?.();
        await stopConfiguredLocalBackend();
        loadedConsoleUrl = "";
        consoleUnavailable();
      }
      const fetchImpl = await setupFetch(null, "");
      const uvPath = config.backendCommand || (installLayout?.uvDir ? findUvBinary(installLayout.uvDir) : "") || "uv";
      const onProgress = (progress) => {
        componentUpdate = {
          target,
          running: true,
          percent: Number.isFinite(progress?.percent) ? progress.percent : null,
          detail: progress?.detail || `正在更新 ${label}…`,
          error: "",
        };
        sendStatus();
      };
      const result = target === "bot"
        ? await updateLocalBot({ backendDir, uvPath, fetchImpl, log: logger, onProgress })
        : await updateLocalWebui({ backendDir, fetchImpl, log: logger, onProgress });
      componentUpdate = { target, running: false, percent: 100, detail: `${label} 已更新到 ${result.version}`, error: "" };
      sendStatus();
      return { ok: true, version: result.version };
    } catch (error) {
      const msg = error?.message || String(error);
      logger(`更新 ${label} 失败：${msg}`);
      componentUpdate = { target, running: false, percent: null, detail: "", error: msg };
      sendStatus();
      return { ok: false, error: msg };
    }
  });
  ipcMain.handle("desktop:select-backend-dir", () => chooseBackendDir());
  ipcMain.handle("desktop:set-console-url", async (event, rawUrl) => {
    if (!trustedSetupSender(event, mainWindow?.webContents, LOADING_URL) || setupTask) {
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
      updateSettingsFile(config.settingsPath, { consoleUrl: normalized });
    } catch (error) {
      log(`save consoleUrl failed: ${error?.message || error}`);
      return { ok: false, error: error.message };
    }
    setConsoleUrl(normalized);
    startup = null;
    setup = null;
    consoleUnavailable();
    log(`updated consoleUrl to ${normalized}`);
    void ensureConsole({ force: true });
    return { ok: true, consoleUrl: normalized };
  });
  ipcMain.handle("desktop:open-backend-logs", async () => {
    const dir = backendLogsDir();
    if (!dir) return { ok: false, error: "尚未找到后端日志目录。" };
    try {
      const error = await shell.openPath(dir);
      if (!error) return { ok: true };
      log(`unable to open backend logs: ${error}`);
    } catch (error) {
      log(`unable to open backend logs: ${error?.message || error}`);
    }
    return { ok: false, error: "无法打开后端日志目录。" };
  });
  ipcMain.handle("desktop:update-desktop-settings", (event, patch) => {
    if (!trustedSetupSender(event, mainWindow?.webContents, LOADING_URL)) {
      return { ok: false, error: "无法从此页面修改桌面设置。" };
    }
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      return { ok: false, error: "设置参数无效。" };
    }
    const nextPatch = {};
    if ("autoStartBackend" in patch) nextPatch.autoStartBackend = Boolean(patch.autoStartBackend);
    if ("closeToTray" in patch) {
      nextPatch.closeToTray = Boolean(patch.closeToTray);
      nextPatch.closeActionConfirmed = true;
    }
    if ("closeActionConfirmed" in patch) nextPatch.closeActionConfirmed = Boolean(patch.closeActionConfirmed);
    if ("autoLaunch" in patch) {
      if (!canAutoLaunch()) return { ok: false, error: "当前环境不支持开机自启。" };
      nextPatch.autoLaunch = Boolean(patch.autoLaunch);
    }
    if ("theme" in patch) {
      if (!["system", "light", "dark"].includes(patch.theme)) return { ok: false, error: "主题设置无效。" };
      nextPatch.theme = patch.theme;
    }
    if (Object.keys(nextPatch).length === 0) return { ok: true };
    const prevAutoLaunch = Boolean(config.autoLaunch);
    let appliedAutoLaunch = false;
    try {
      if ("autoLaunch" in nextPatch) {
        setAutoLaunch(nextPatch.autoLaunch);
        appliedAutoLaunch = true;
      }
      updateSettingsFile(config.settingsPath, nextPatch);
      Object.assign(config, nextPatch);
      if (nextPatch.theme) applyWindowTheme();
    } catch (error) {
      log(`update desktop settings failed: ${error?.message || error}`);
      if (appliedAutoLaunch) {
        try {
          setAutoLaunch(prevAutoLaunch);
        } catch {
          /* ignore rollback failure */
        }
      }
      return { ok: false, error: error.message || "保存桌面设置失败。" };
    }
    updateTrayMenu();
    sendStatus();
    return { ok: true };
  });
  ipcMain.handle("desktop:open-external", (event, url) => {
    if (!trustedSetupSender(event, mainWindow?.webContents, LOADING_URL)) return { ok: false };
    openExternalUrl(String(url || ""));
    return { ok: true };
  });
  ipcMain.handle("desktop:open-backend-dir", async (event) => {
    if (!trustedSetupSender(event, mainWindow?.webContents, LOADING_URL)) return { ok: false };
    const targetDir = config?.backendCwd || installLayout?.backendDir || "";
    if (!targetDir || !fs.existsSync(targetDir)) return { ok: false, error: "尚未找到后端目录。" };
    const err = await shell.openPath(targetDir);
    return err ? { ok: false, error: err } : { ok: true };
  });
  ipcMain.handle("desktop:open-logs", async () => {
    try {
      fs.mkdirSync(logDir, { recursive: true });
      const error = await shell.openPath(logDir);
      if (!error) return { ok: true };
      log(`unable to open logs: ${error}`);
    } catch (error) {
      log(`unable to open logs: ${error?.message || error}`);
    }
    return { ok: false, error: "无法打开日志目录。请检查系统文件管理器或目录权限。" };
  });
  ipcMain.handle("desktop:quit", () => {
    if (setupTask) return { ok: false, error: "请等待首次设置完成。" };
    quitting = true;
    app.quit();
    return true;
  });
}

function applyWindowTheme() {
  if (nativeTheme) nativeTheme.themeSource = config.theme;
  mainWindow?.setBackgroundColor?.(windowBackground());
  consoleView?.setBackgroundColor?.(windowBackground());
}

async function onReady() {
  app.setName(APP_NAME);
  const userDataDir = app.getPath("userData");
  config = resolveConfig({
    argv: process.argv.slice(app.isPackaged ? 1 : 2),
    env: process.env,
    userDataDir,
  });
  logDir = path.join(userDataDir, "logs");
  logFile = path.join(logDir, "desktop.log");
  fs.mkdirSync(logDir, { recursive: true });
  if (installedWindows({
    platform: process.platform, packaged: app.isPackaged, env: process.env, resourcesPath: process.resourcesPath,
  })) {
    installLayout = { ...resolveLayout(), settingsPath: config.settingsPath, logFile: path.join(logDir, "install.log") };
  }
  log(
    `starting app=${app.getVersion()} electron=${process.versions.electron} platform=${process.platform} url=${config.consoleUrl}`,
  );

  if (config.autoLaunch && canAutoLaunch()) {
    try {
      setAutoLaunch(true);
    } catch (error) {
      log(`auto-launch unavailable: ${error?.message || error}`);
    }
  }

  setupBackendManager();

  registerIpcHandlers();
  configureApplicationMenu();
  applyWindowTheme();
  createWindow();
  createTray();

  if (config.smokeTest) {
    setTimeout(() => {
      if (!quitting) {
        log("smoke test timeout");
        quitting = true;
        const finish = () => app.exit(2);
        if (backend?.isRunning()) {
          void backend.stopAndWait(2500, 1500).finally(finish);
        } else {
          finish();
        }
      }
    }, 75000);
  } else {
    void checkForDesktopUpdate({ currentVersion: app.getVersion() }).then((update) => {
      if (!update.hasUpdate) return;
      availableUpdate = update;
      sendStatus();
      log(`desktop update available: ${update.tag}`);
      updateTrayMenu();
    });
  }
}

const hasLock = app.requestSingleInstanceLock();
if (!hasLock) {
  app.quit();
} else {
  app.on("second-instance", () => showMainWindow());
  app.on("before-quit", (event) => {
    if (setupTask) {
      event.preventDefault();
      quitting = false;
      return;
    }
    quitting = true;
    const hasLocalToStop = Boolean(backend?.isRunning() || (config?.backendCwd && isLocalConsoleUrl() && (consoleReady || hasLocalBackendPidFiles())));
    if (shutdownComplete || (!shutdownInProgress && !hasLocalToStop)) return;
    event.preventDefault();
    if (shutdownInProgress) return;
    shutdownInProgress = true;
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (!mainWindow.isVisible()) mainWindow.show();
      syncConsoleViewBounds();
      sendStatus();
    }
    void stopConfiguredLocalBackend().finally(() => {
      shutdownComplete = true;
      app.quit();
    });
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
  app.on("activate", () => {
    showMainWindow();
  });
  app.whenReady().then(onReady).catch((error) => {
    log(`startup failed: ${error?.stack || error}`);
    app.exit(1);
  });
}
