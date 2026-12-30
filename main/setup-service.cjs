"use strict";

const fs = require("node:fs");
const { Readable } = require("node:stream");
const path = require("node:path");
const { canOfferSetup, existingConsolePort, scrubSetupLog, setupStatus, validateBackendDir, validateSetupChoice, validateSetupOptions } = require("../lib/first-run.cjs");
const { checkCancelled, createLogger, inspectExistingBackend, loadSeedManifest, pathKey, pendingSyncDirs, runInstall } = require("../installer/bootstrap.cjs");
const { DEFAULT_CONSOLE_URL, buildHealthUrl, updateSettingsFile } = require("../lib/config.cjs");

function createSetupService(context) {
  const { state, api, electron, timers, process, fetch, checkSetupPort, detectRenderBrowser } = context;
  const { dialog, net, session } = electron;

  async function resolveRedirectTag(repo) {
    const url = `https://github.com/${repo}/releases/latest`;
    const controller = new AbortController();
    const timer = timers.setTimeout(() => controller.abort(), 8000);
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
      timers.clearTimeout(timer);
    }
  }

  function resolveSeedDir() {
    if (process.env?.PALLAS_SEED_DIR) return process.env.PALLAS_SEED_DIR;
    return process.resourcesPath ? path.join(process.resourcesPath, "seed") : "";
  }

  function prefetchLatestReleaseInfo() {
    if (state.releaseInfoFetching || state.latestReleaseInfo || state.config?.smokeTest) return;
    const seed = loadSeedManifest(resolveSeedDir(), { platform: process.platform, arch: process.arch });
    if (seed?.bot?.tag) {
      state.latestReleaseInfo = { bot: seed.bot.tag, webui: "随 Bot 内置" };
      api.sendStatus();
      return;
    }
    state.releaseInfoFetching = true;
    api.sendStatus();
    void Promise.all([
      resolveRedirectTag("PallasBot/Pallas-Bot"),
      resolveRedirectTag("PallasBot/Pallas-Bot-WebUI"),
    ]).then(([bot, webui]) => {
      if (bot || webui) {
        state.latestReleaseInfo = { bot: bot || "", webui: webui || "" };
      }
    }).finally(() => {
      state.releaseInfoFetching = false;
      api.sendStatus();
    });
  }

  function setSetup(next) {
    state.setup = next;
    if (next && next.phase === "offer") prefetchLatestReleaseInfo();
    api.sendStatus();
  }

  function setupPending(dir = state.installLayout?.backendDir) {
    if (!state.installLayout) return false;
    const { baseDir, backendDir } = state.installLayout;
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
    return state.installLayout && fs.existsSync(path.join(state.installLayout.backendDir, "config", "pallas.toml"));
  }

  function setupAllowed() {
    return canOfferSetup({
      installed: Boolean(state.installLayout),
      config: state.config,
      connected: state.consoleReady,
      detected: state.detection?.backendDir,
    });
  }

  function setupDirectoryInfo(dir) {
    const consolePort = existingConsolePort(dir);
    const renderBrowser = detectRenderBrowser({
      platform: process.platform,
      env: process.env,
      playwrightDir: state.installLayout?.playwrightDir,
    });
    return {
      backendDir: dir,
      reuseConfig: consolePort !== null,
      consolePort: consolePort ?? 8088,
      renderBrowser,
    };
  }

  function setupDirectoryInfoSafe(info) {
    try {
      return setupDirectoryInfo(info.backendDir);
    } catch {
      return info;
    }
  }

  async function chooseSetupBackendDir(event) {
    if (!api.trustedShell(event) || !setupAllowed() || state.setupTask) {
      return { ok: false, error: "当前不能选择后端目录。" };
    }
    const result = await dialog.showOpenDialog(state.mainWindow, {
      title: "选择后端安装目录", properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled || !result.filePaths.length) return { ok: false, canceled: true };
    if (state.setupTask || !setupAllowed() || !api.trustedShell(event)) {
      return { ok: false, error: "首次设置状态已变化，请重试。" };
    }
    try {
      const dir = validateBackendDir(result.filePaths[0], path.dirname(process.execPath), inspectExistingBackend);
      const info = setupDirectoryInfo(dir);
      state.selectedSetupDir = dir;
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
      return fetch;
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
    if (state.config.consoleUrl !== consoleUrl) api.disposeConsoleView();
    state.config.consoleUrl = consoleUrl;
    state.config.origin = new URL(consoleUrl).origin;
    state.config.healthUrl = buildHealthUrl(consoleUrl);
  }

  async function resetToSetup(event) {
    if (event && !api.trustedShell(event)) {
      return { ok: false, error: "无法从此页面返回首次设置。" };
    }
    if (!state.installLayout) return { ok: false, error: "当前版本不支持首次设置向导。" };
    if (state.setupTask || state.componentUpdate?.running) return { ok: false, error: "请等待当前任务完成。" };
    if (state.backend?.isRunning() && !await state.backend.stopAndWait(3000, 1500)) {
      return { ok: false, error: "未能确认后端已停止，请稍后重试。" };
    }
    try {
      updateSettingsFile(state.config.settingsPath, {
        backendCwd: undefined,
        backendCommand: undefined,
        backendArgs: undefined,
        consoleUrl: undefined,
      });
    } catch (error) {
      api.log(`reset settings failed: ${error?.message || error}`);
      return { ok: false, error: error.message };
    }
    ++state.detectionGeneration;
    api.invalidateStatusCache();
    api.disposeConsoleView();
    setConsoleUrl(DEFAULT_CONSOLE_URL);
    state.config.backendCwd = "";
    state.config.backendCommand = "";
    state.config.backendArgs = [];
    state.autoDetectedCommand = false;
    state.detection = { source: "none" };
    state.detectionAttempted = true;
    state.backend = null;
    api.consoleUnavailable();
    state.healthMessage = "";
    state.selectedSetupDir = "";
    state.trayMenuDirty = true;
    api.setActiveView("home");
    const dir = state.installLayout.backendDir;
    try {
      setSetup({ phase: "offer", ...setupDirectoryInfo(dir) });
    } catch (error) {
      setSetup({ phase: "error", backendDir: dir, error: error.message });
    }
    api.log("returned to first-run setup");
    return { ok: true };
  }

  function startFirstRun(event, input) {
    if (!api.trustedShell(event)) {
      return { ok: false, error: "无法从此页面执行首次设置。" };
    }
    if (state.setupTask || !setupAllowed() || !["offer", "error"].includes(state.setup?.phase)) {
      return { ok: false, error: "当前不能开始首次设置，请重新检查后端。" };
    }
    let options;
    let choice;
    let info;
    let overwriteConfig = false;
    try {
      options = validateSetupOptions(input);
      const dir = state.selectedSetupDir || state.installLayout.backendDir;
      if (options.backendDir && options.backendDir !== dir) throw new Error("请重新选择后端目录。");
      const target = validateBackendDir(dir, path.dirname(process.execPath), inspectExistingBackend);
      if (state.selectedSetupDir && target !== state.selectedSetupDir) throw new Error("后端目录已变化，请重新选择。");
      info = setupDirectoryInfo(dir);
      overwriteConfig = Boolean(info.reuseConfig && input?.overwriteDbConfig);
      if (info.reuseConfig && !overwriteConfig) options.consolePort = info.consolePort;
      choice = info.reuseConfig && !overwriteConfig
        ? { backend: "sqlite" }
        : { ...validateSetupChoice(input), superusers: options.superusers };
    } catch (error) {
      return { ok: false, error: error.message };
    }

    ++state.detectionGeneration;
    ++state.loadGeneration;
    state.trayMenuDirty = true;
    state.setupAbortController = new AbortController();
    setSetup({ ...info, ...setupStatus("running", "connection", info.reuseConfig) });
    state.setupTask = performSetup(info, choice, { ...options, overwriteConfig }, state.setupAbortController.signal);
    return state.setupTask;
  }

  async function performSetup(info, choice, options, signal) {
    const { network, consolePort } = options;
    const layout = { ...state.installLayout, backendDir: info.backendDir };
    const logger = createLogger(layout.logFile);
    const logLine = line => logger(scrubSetupLog(line, choice, network));
    let stage = "connection";
    let resume = false;
    let proxySession;
    try {
      const portState = await checkSetupPort(consolePort, signal);
      checkCancelled(signal);
      if (portState === "pallas") {
        const consoleUrl = `http://127.0.0.1:${consolePort}/pallas/`;
        if (consoleUrl !== state.config.consoleUrl) updateSettingsFile(state.config.settingsPath, { consoleUrl });
        setConsoleUrl(consoleUrl);
        resume = true;
        setSetup(null);
        return { ok: true };
      }
      if (portState === "occupied") throw Object.assign(new Error("端口已占用"), { code: "PORT_OCCUPIED" });
      if (state.quitting) return { ok: false, error: "桌面应用正在退出。" };
      if (network.proxyUrl) proxySession = session.fromPartition("setup-proxy", { cache: false });
      const fetchImpl = await setupFetch(proxySession, network.proxyUrl);
      checkCancelled(signal);
      const pendingPath = path.join(layout.baseDir, ".desktop-setup-pending");
      fs.mkdirSync(layout.baseDir, { recursive: true });
      fs.writeFileSync(pendingPath, layout.backendDir);
      const dbChoiceWithToken = network?.githubToken ? { ...choice, githubToken: network.githubToken } : choice;
      const result = await runInstall({
        layout,
        seedDir: resolveSeedDir(),
        dbChoice: dbChoiceWithToken,
        overwriteConfig: Boolean(options.overwriteConfig),
        enableHtmlRender: options.enableHtmlRender,
        network,
        consolePort,
        signal,
        fetchImpl,
        log: logLine,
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
      state.config.backendCwd = result.backendDir;
      state.config.backendCommand = result.uvPath;
      state.config.backendArgs = [...result.manifest.args];
      api.setupBackendManager();
      state.detection = { source: "managed-install", backendDir: result.backendDir };
      state.detectionAttempted = true;
      resume = true;
      setSetup(null);
      if (state.backend && !state.backend.isRunning()) {
        api.log("first-run setup complete, starting managed backend");
        api.beginStartup("managed", "starting");
        const status = state.backend.start();
        if (status.lastError || !status.running) api.finishStartup("failed");
        else api.advanceStartup("waiting", "managed");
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
      state.setupAbortController = null;
      state.setupTask = null;
      api.invalidateStatusCache();
      api.sendStatus();
      if (resume && state.startup?.phase !== "failed") void api.ensureConsole({ force: true });
    }
  }

  return {
    prefetchLatestReleaseInfo,
    setSetup,
    setupPending,
    defaultConfigExists,
    setupAllowed,
    setupDirectoryInfo,
    chooseSetupBackendDir,
    setupFetch,
    setConsoleUrl,
    resetToSetup,
    startFirstRun,
    performSetup,
  };
}

module.exports = { createSetupService };
