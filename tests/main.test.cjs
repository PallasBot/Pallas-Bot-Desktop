"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createDesktopApp } = require("../main.cjs");
const test = require("node:test");
const { resolveConfig } = require("../lib/config.cjs");

function desktop(t, env = {}, extensions = {}, deps = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-main-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const events = {};
  const app = {
    getVersion: () => "0.1.0",
    requestSingleInstanceLock: () => true, whenReady: () => new Promise(() => {}),
    on: (name, fn) => { events[name] = fn; }, quit: t.mock.fn(), setLoginItemSettings: t.mock.fn(),
  };
  const electron = { ...extensions, app, net: {}, Menu: { buildFromTemplate: items => items },
    dialog: { showOpenDialog: async () => ({ filePaths: [root] }) } };
  const config = resolveConfig({ argv: [], env: {}, userDataDir: root });
  const pending = new Set();
  const clock = {
    setTimeout(fn, ms) {
      const task = { fn, ms };
      pending.add(task);
      return task;
    },
    clearTimeout(task) { pending.delete(task); },
    fire(ms) {
      const task = [...pending].find(item => item.ms === ms);
      assert.ok(task, 'expected timer ' + ms);
      pending.delete(task);
      task.fn();
    },
    pending,
  };
  const context = { process: { platform: "win32", env, versions: {} }, fetch: async () => ({ status: 503 }) };
  const api = createDesktopApp({
    electron, process: context.process, clock, consoleSuspendDelayMs: 123, ...deps,
    fetch: (...args) => context.fetch(...args), checkSetupPort: async () => "pallas",
  });
  api.start();
  const state = api.state;
  state.config = config;
  const originalEnsure = api.ensureConsole;
  api.ensureConsole = async () => {};
  return { app, events, config, root, api, state, context, originalEnsure, clock, electron };
}

test("repeated quit waits for one shutdown and refuses restarts", async t => {
  const { app, events, api, state } = desktop(t);
  const stopped = Promise.withResolvers();
  const stopAndWait = t.mock.fn(() => stopped.promise);
  state.backend = { isRunning: () => true, stopAndWait };
  const event = { preventDefault: t.mock.fn() };
  events["before-quit"](event);
  events["before-quit"](event);
  assert.equal(event.preventDefault.mock.callCount(), 2);
  assert.equal(stopAndWait.mock.callCount(), 1);
  assert.equal((await api.restartBackend()).error, "桌面应用正在退出。");
  assert.equal(app.quit.mock.callCount(), 0);
  stopped.resolve(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.quit.mock.callCount(), 1);
  events["before-quit"](event);
  assert.equal(event.preventDefault.mock.callCount(), 2);
});

test("health checks require 2xx", async t => {
  const { context, api } = desktop(t);
  for (const status of [204, 302, 404, 405]) {
    context.fetch = async () => ({ status });
    assert.equal(await api.checkHealth(), status === 204);
  }
});

test("health checks wait when console frontend returns 503 and setupFetch prefers Electron net.request", async t => {
  const { context, api, state, electron } = desktop(t);
  context.fetch = async (url) => {
    if (String(url).endsWith("/api/health")) {
      return { status: 200, json: async () => ({ ok: true, console: { version: "", pallas_webui_dev_mode: false } }) };
    }
    return { status: 503 };
  };
  assert.equal(await api.checkHealth(), false);
  assert.match(state.healthMessage, /前端/);

  const { EventEmitter } = require("node:events");
  let sawUrl = "";
  context.electronNet = {
    request(opts) {
      sawUrl = opts.url;
      const req = new EventEmitter();
      req.setHeader = () => {};
      req.followRedirect = () => {};
      req.abort = () => {};
      req.end = () => {
        setImmediate(() => {
          req.emit("redirect", 302, "GET", "https://github.com/PallasBot/Pallas-Bot/releases/tag/v4.8.3");
          const res = new (require("node:stream").PassThrough)();
          res.statusCode = 200;
          res.headers = {};
          req.emit("response", res);
          res.end("ok");
        });
      };
      return req;
    },
  };
  electron.net.request = context.electronNet.request;
  const fetcher = await api.setupFetch(null, "");
  const res = await fetcher("https://github.com/PallasBot/Pallas-Bot/releases/latest", {});
  assert.equal(sawUrl, "https://github.com/PallasBot/Pallas-Bot/releases/latest");
  assert.equal(res.url, "https://github.com/PallasBot/Pallas-Bot/releases/tag/v4.8.3");
});

test("portable login uses the outer executable and disables incomplete portable setups", t => {
  const env = { PORTABLE_EXECUTABLE_DIR: "D:/Apps" };
  const { app, api, state } = desktop(t, env);
  let items;
  state.tray = { setContextMenu(menu) { items = menu; } };
  const menu = () => {
    api.updateTrayMenu();
    return items.find(item => item.label === "开机自启");
  };
  assert.equal(menu().enabled, false);
  env.PORTABLE_EXECUTABLE_FILE = "D:/Apps/Pallas.exe";
  assert.equal(menu().enabled, true);
  menu().click({ checked: true });
  assert.equal(app.setLoginItemSettings.mock.calls[0].arguments[0].path, env.PORTABLE_EXECUTABLE_FILE);
});

test("custom first-run port and selected backend port persist with matching health URLs", async t => {
  const { config, root, api, state } = desktop(t);
  state.installLayout = { baseDir: root, backendDir: root, logFile: root + '/setup.log' };
  const result = await api.performSetup({ backendDir: root }, {}, { network: {}, consolePort: 9090 }, new AbortController().signal);
  assert.equal(result.ok, true);
  function verify(port) {
    assert.equal(config.origin, "http://127.0.0.1:" + port);
    assert.equal(config.healthUrl, config.origin + "/pallas/api/health");
    assert.equal(JSON.parse(fs.readFileSync(config.settingsPath)).consoleUrl, config.origin + "/pallas/");
  }
  verify(9090);
  fs.mkdirSync(path.join(root, "config"));
  fs.mkdirSync(path.join(root, "pallas"));
  fs.writeFileSync(path.join(root, "bot.py"), "");
  fs.writeFileSync(path.join(root, "config", "pallas.toml"), "bootstrap.port = 9091");
  state.mainWindow = { isDestroyed: () => false, webContents: { isDestroyed: () => true } };
  api.showLoadingPage = async () => {};
  assert.equal((await api.chooseBackendDir()).ok, true);
  verify(9091);
  api.setConsoleUrl("https://example.org/pallas/");
  await api.chooseBackendDir();
  assert.equal(config.consoleUrl, "https://example.org/pallas/");
});

test("Windows setup and sync markers match a differently cased backend path", t => {
  const { root, api, state } = desktop(t);
  state.installLayout = { baseDir: root, backendDir: root };
  const setup = path.join(root, ".desktop-setup-pending");
  fs.writeFileSync(setup, root.toUpperCase());
  assert.equal(api.setupPending(), true);
  fs.unlinkSync(setup);
  fs.writeFileSync(path.join(root, ".dependency-sync-pending"), JSON.stringify([root.toUpperCase()]));
  assert.equal(api.setupPending(), true);
  assert.equal(api.setupPending(root + '/other'), false);
});

test("resetToSetup clears backend binding while preserving tray preferences and offers setup again", async t => {
  const { config, root, api, state } = desktop(t);
  fs.writeFileSync(config.settingsPath, JSON.stringify({
    backendCwd: root,
    backendCommand: "uv",
    consoleUrl: "http://127.0.0.1:9099/pallas/",
    closeToTray: false,
  }));
  state.installLayout = { baseDir: root, backendDir: root + '/backend', logFile: root + '/setup.log' };
  config.backendCwd = root;
  config.backendCommand = "uv";
  api.showLoadingPage = async () => {};
  const res = await api.resetToSetup();
  assert.equal(res.ok, true);
  assert.equal(config.backendCwd, "");
  assert.equal(state.setup.phase, "offer");
  const saved = JSON.parse(fs.readFileSync(config.settingsPath, "utf8"));
  assert.equal(saved.backendCwd, undefined);
  assert.equal(saved.closeToTray, false);
});

function shellFixture(t, platform = "win32") {
  const { EventEmitter } = require("node:events");
  const handlers = new Map();
  const views = [];
  const contents = () => {
    const frame = { url: "" };
    return Object.assign(new EventEmitter(), {
      mainFrame: frame,
      getURL: () => frame.url,
      isDestroyed: () => false,
      setWindowOpenHandler: t.mock.fn(),
      send: t.mock.fn(),
      close: t.mock.fn(),
      reload: t.mock.fn(),
      loadURL: t.mock.fn(async url => { frame.url = url; }),
    });
  };
  class Window extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.webContents = contents();
      this.contentView = {
        addChildView: view => views.push(view),
        removeChildView: view => views.splice(views.indexOf(view), 1),
      };
      this.loadFile = t.mock.fn(async file => {
        if (this.deferLoad) await this.deferLoad;
        this.webContents.mainFrame.url = require("node:url").pathToFileURL(file).href;
      });
      this.visible = true;
      this.hide = t.mock.fn(() => { this.visible = false; });
      this.minimize = t.mock.fn();
    }
    isDestroyed() { return Boolean(this.destroyed); }
    destroy() { this.destroyed = true; this.emit("closed"); }
    getNormalBounds() { return { x: 80, y: 60, width: 1120, height: 800 }; }
    isMinimized() { return false; }
    isMaximized() { return Boolean(this.maximized); }
    maximize() { this.maximized = true; }
    unmaximize() { this.maximized = false; }
    show() { this.visible = true; }
    isVisible() { return this.visible; }
    focus() {}
    getContentBounds() { return { width: 1120, height: 800 }; }
  }
  class View {
    webContents = contents();
    setBounds(bounds) { this.bounds = bounds; }
    setVisible(value) { this.visible = value; }
  }
  const openExternal = t.mock.fn();
  const fixture = desktop(t, {}, {
    shell: { openExternal },
    BrowserWindow: Window,
    WebContentsView: View,
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
    ipcMain: { handle: (name, callback) => handlers.set(name, callback) },
  });
  const { context, api, state } = fixture;
  context.process.platform = platform;
  context.fetch = async () => ({ status: 204 });
  state.config.theme = "light";
  api.registerIpcHandlers();
  api.createWindow();
  state.tray = { setContextMenu() {} };
  const win = state.mainWindow;
  const invoke = (name, arg, sender = win.webContents) =>
    handlers.get("desktop:" + name)({ sender, senderFrame: sender.mainFrame }, arg);
  return { ...fixture, win, views, invoke, openExternal };
}

test("desktop shell stays loaded while the console is resized, hidden, and restored", async t => {
  const { win, views, invoke, originalEnsure } = shellFixture(t);
  assert.equal(win.options.frame, false);
  assert.equal(win.options.backgroundColor, "#fcfcfc");
  await originalEnsure();
  const [view] = views;
  assert.equal(view.visible, true);
  assert.deepEqual({ ...view.bounds }, { x: 0, y: 40, width: 1120, height: 760 });
  win.getContentBounds = () => ({ width: 970, height: 640 });
  win.emit("resize");
  assert.equal(view.bounds.height, 600);
  await invoke("set-active-view", "settings");
  assert.equal(view.visible, false);
  await invoke("set-active-view", "console");
  await invoke("set-overlay-visible", true);
  assert.equal(view.visible, false);
  await invoke("set-overlay-visible", false);
  assert.equal(view.visible, true);
  await invoke("reload-console");
  assert.equal(view.webContents.reload.mock.callCount(), 1);
  assert.equal(win.loadFile.mock.callCount(), 1);
  assert.equal(view.webContents.loadURL.mock.callCount(), 1);
  win.emit("closed");
  assert.equal(view.webContents.close.mock.callCount(), 1);
});

test("log IPC is restricted to the trusted shell and logs view hides the console", async t => {
  const { win, views, invoke, root, api, state, originalEnsure } = shellFixture(t);
  state.logDir = root;
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(root + '/desktop.log', 'hello\n');
  state.installLayout = { logFile: root + '/install.log' };
  await originalEnsure();
  const [view] = views;
  const sources = await invoke("get-log-sources");
  assert.ok(sources.some(source => source.id === "desktop" && source.exists));
  const chunk = await invoke("read-log", { sourceId: "desktop", offset: null });
  assert.deepEqual(chunk.lines, ["hello"]);
  const untrusted = await invoke("read-log", { sourceId: "desktop", offset: null }, view.webContents);
  assert.equal(untrusted.exists, false);
  await invoke("set-active-view", "logs");
  assert.equal(view.visible, false);
  assert.equal(api.buildStatus().activeView, "logs");
  assert.ok(win.webContents.send.mock.calls.some(call => call.arguments[0] === "desktop:navigate-view" && call.arguments[1] === "logs"));
});

test("window actions and theme persistence require the shell main frame", async t => {
  const { win, views, invoke, config, api, originalEnsure } = shellFixture(t, "darwin");
  assert.equal(win.options.titleBarStyle, "hiddenInset");
  await originalEnsure();
  await invoke("window-minimize", undefined, views[0].webContents);
  assert.equal(win.minimize.mock.callCount(), 0);
  await invoke("window-minimize");
  assert.equal(win.minimize.mock.callCount(), 1);
  await invoke("window-toggle-maximize");
  assert.equal(api.buildStatus().windowMaximized, true);
  await invoke("window-toggle-maximize");
  assert.equal(win.isMaximized(), false);
  await invoke("update-desktop-settings", { theme: "dark" });
  assert.equal(JSON.parse(fs.readFileSync(config.settingsPath)).theme, "dark");
  assert.equal((await invoke("update-desktop-settings", { theme: "bad" })).ok, false);
  assert.equal(config.theme, "dark");
});

test("close prompt and initial key share the overlay without exposing the key to WebUI", async t => {
  const { win, root, config, views, invoke, originalEnsure } = shellFixture(t);
  config.backendCwd = root;
  const folder = path.join(root, "data", "pallas_console");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "default_login_password.txt"), "test-key");
  await originalEnsure();
  assert.equal((await invoke("get-status")).initialLoginKey.key, "test-key");
  assert.ok(!(await invoke("get-status", undefined, views[0].webContents)).initialLoginKey);
  const event = { preventDefault: t.mock.fn() };
  win.emit("close", event);
  assert.equal(event.preventDefault.mock.callCount(), 1);
  assert.ok(win.webContents.send.mock.calls.some(call => call.arguments[0] === "desktop:prompt-close"));
  await invoke("confirm-close", { action: "cancel", remember: true });
  assert.equal(config.closeActionConfirmed, false);
  assert.equal(views[0].visible, false);
  await invoke("dismiss-initial-key");
  assert.equal(views[0].visible, true);
  win.emit("close", event);
  await invoke("confirm-close", { action: "tray", remember: true });
  assert.equal(win.hide.mock.callCount(), 1);
  assert.equal(JSON.parse(fs.readFileSync(config.settingsPath)).closeActionConfirmed, true);
});

test("tray navigation keeps the WebUI alive and a different server gets a fresh view", async t => {
  const { win, views, invoke, config, api, state, originalEnsure } = shellFixture(t);
  await originalEnsure();
  const [view] = views;
  let menu;
  state.tray.setContextMenu = items => { menu = items; };
  api.updateTrayMenu();
  menu.find(item => item.label === "桌面设置…").click();
  assert.equal(view.visible, false);
  menu.find(item => item.label === "显示 Pallas-Bot").click();
  assert.equal(view.visible, true);
  await originalEnsure({ force: true });
  assert.equal(view.webContents.loadURL.mock.callCount(), 1);
  await invoke("set-console-url", "https://example.org/pallas/");
  assert.equal(view.webContents.close.mock.callCount(), 1);
  await originalEnsure();
  assert.notEqual(views[0], view);
  assert.equal(views[0].webContents.getURL(), config.consoleUrl);
  assert.equal(win.loadFile.mock.callCount(), 1);
});

test("page failures fall back to the shell and only console paths navigate internally", async t => {
  const { views, win, openExternal, config, api, originalEnsure, clock } = shellFixture(t);
  await originalEnsure();
  const [view] = views;
  const event = { preventDefault: t.mock.fn() };
  view.webContents.emit("will-navigate", event, config.consoleUrl + "settings");
  assert.equal(event.preventDefault.mock.callCount(), 0);
  view.webContents.emit("will-redirect", event, "https://example.org/");
  assert.equal(openExternal.mock.calls[0].arguments[0], "https://example.org/");
  win.webContents.emit("will-navigate", event, config.consoleUrl);
  assert.equal(event.preventDefault.mock.callCount(), 2);
  view.webContents.emit("did-fail-load", {}, -3, "aborted", config.consoleUrl, true);
  assert.equal(view.visible, true);
  view.webContents.emit("did-fail-load", {}, -7, "timeout", config.consoleUrl, true);
  assert.equal(view.visible, false);
  assert.equal(api.buildStatus().activeView, "home");
  assert.equal(api.buildStatus().healthMessage, "timeout");
  assert.equal([...clock.pending].find(task => task.ms === 1000)?.ms, 1000);
});

test("unremembered quit does not change preferences or accept repeated answers", async t => {
  const { win, invoke, app, config } = shellFixture(t);
  win.emit("close", { preventDefault() {} });
  await invoke("confirm-close", { action: "quit", remember: false });
  assert.equal(app.quit.mock.callCount(), 1);
  assert.equal(config.closeActionConfirmed, false);
  assert.equal((await invoke("confirm-close", { action: "tray", remember: true })).ok, false);
  assert.equal(win.hide.mock.callCount(), 0);
});

test("reset to first run releases even the same-origin backend and its pending key", async t => {
  const { win, invoke, config, root, views, state, originalEnsure } = shellFixture(t);
  config.backendCwd = root;
  const folder = path.join(root, "data", "pallas_console");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "default_login_password.txt"), "test-key");
  state.installLayout = { baseDir: root, backendDir: root };
  await originalEnsure();
  const [view] = views;
  await invoke("reset-to-setup");
  assert.equal(view.webContents.close.mock.callCount(), 1);
  assert.equal((await invoke("get-status")).initialLoginKey, null);
  assert.equal(win.loadFile.mock.callCount(), 1);
});

test("managed startup exposes Bot output while the process is still starting", t => {
  const { api, state } = shellFixture(t);
  state.backend = {
    getStartupPreview: () => ["Bot 正在初始化"],
    isRunning: () => true,
    getStatus: () => ({ lastError: null }),
  };
  api.beginStartup("managed", "starting");
  assert.deepEqual(api.buildStatus().startup.lines, ["Bot 正在初始化"]);
});

test("startup keeps the shell visible until the actual WebUI document has loaded", async t => {
  const { views, invoke, api, originalEnsure } = shellFixture(t);
  api.ensureConsoleView();
  const [view] = views;
  const pending = Promise.withResolvers();
  view.webContents.loadURL = () => pending.promise;
  const loading = originalEnsure();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(api.buildStatus().startup.phase, "loading");
  assert.equal(api.buildStatus().consoleReady, false);
  assert.equal(view.visible, false);
  assert.equal((await invoke("get-status", undefined, view.webContents)).startup, null);
  pending.resolve();
  await loading;
  assert.equal(api.buildStatus().startup.phase, "ready");
  assert.equal(view.visible, true);
});

test("failed document load keeps the startup diagnostics and retry succeeds", async t => {
  const { views, invoke, api, originalEnsure } = shellFixture(t);
  api.ensureConsoleView();
  const [view] = views;
  view.webContents.loadURL = async () => { throw new Error("network failure"); };
  await originalEnsure();
  assert.equal(api.buildStatus().startup.phase, "failed");
  assert.equal(api.buildStatus().startup.failedAt, "loading");
  assert.equal(api.buildStatus().consoleReady, false);
  assert.equal(view.visible, false);
  view.webContents.loadURL = async () => {};
  await invoke("retry");
  await originalEnsure();
  assert.equal(api.buildStatus().startup.phase, "ready");
  assert.equal(view.visible, true);
});

test("manual startup does not rediscover or restart an already spawned process", async t => {
  const { context, views, api, state, originalEnsure } = shellFixture(t);
  let checks = 0;
  context.fetch = async () => ({ status: ++checks > 1 ? 204 : 503 });
  state.backend = {
    isRunning: () => true,
    getStatus: () => ({ managed: true, running: true, pid: 123, lastError: null }),
    getStartupPreview: () => ["real startup output"],
    endStartupPreview: t.mock.fn(),
  };
  api.beginStartup("managed", "waiting");
  state.detectionAttempted = false;
  api.waitForHealth = async () => {};
  api.resolveDetectedBackend = async () => { throw new Error("must not rediscover"); };
  await originalEnsure();
  assert.equal(api.buildStatus().startup.mode, "managed");
  assert.equal(api.buildStatus().startup.phase, "ready");
  assert.equal(state.backend.endStartupPreview.mock.callCount(), 1);
  assert.equal(views[0].visible, true);
});

test("reconnecting to an existing process is not reported as a fresh Bot start", async t => {
  const { context, api, state, originalEnsure } = shellFixture(t);
  let checks = 0;
  context.fetch = async () => ({ status: ++checks > 1 ? 204 : 503 });
  state.backend = {
    isRunning: () => true,
    getStatus: () => ({ managed: true, running: true, pid: 123, lastError: null }),
    getStartupPreview: () => ["prior launch"],
    endStartupPreview: () => {},
  };
  api.waitForHealth = async () => {};
  state.detectionAttempted = false;
  api.resolveDetectedBackend = async () => { throw new Error("must not rediscover"); };
  await originalEnsure();
  assert.equal(api.buildStatus().startup.mode, "connection");
  assert.equal(api.buildStatus().startup.lines.length, 0);
});

const settle = () => new Promise(resolve => setImmediate(resolve));

test("tray suspension preserves session and ignores late events after resume", async t => {
  const { api, state, views, clock, originalEnsure, config } = shellFixture(t);
  await originalEnsure();
  const [old] = views;
  const key = { key: "pending", filePath: "key.txt" };
  state.initialLoginKey = key;
  state.announcedInitialKeyPath = key.filePath;
  api.hideToTray();
  assert.equal(views.length, 1);
  clock.fire(123);
  assert.equal(old.webContents.close.mock.callCount(), 1);
  assert.equal(state.consoleView, null);
  assert.equal(state.consoleReady, true);
  assert.equal(state.activeView, "console");
  assert.equal(state.initialLoginKey, key);
  assert.equal(state.announcedInitialKeyPath, key.filePath);
  api.showMainWindow();
  api.showMainWindow();
  await settle();
  assert.equal(views.length, 1);
  assert.equal(views[0].webContents.loadURL.mock.callCount(), 1);
  assert.equal(views[0].webContents.getURL(), config.consoleUrl);
  old.webContents.emit("did-fail-load", {}, -7, "timeout", config.consoleUrl, true);
  assert.equal(state.consoleReady, true);
  assert.equal(state.healthMessage, "");
});

test("only a hidden idle console can suspend", async t => {
  const { api, state, config, clock, originalEnsure, win, views } = shellFixture(t);
  await originalEnsure();
  win.minimize();
  win.emit("blur");
  assert.ok(![...clock.pending].some(task => task.ms === 123));
  for (const [obj, key] of [[state, "overlayVisible"], [config, "smokeTest"], [win, "visible"],
    [state, "setupTask"], [state, "closePromptOpen"], [state, "shutdownInProgress"], [state, "quitting"]]) {
    api.hideToTray();
    obj[key] = true;
    clock.fire(123);
    assert.equal(views.length, 1);
    obj[key] = false;
  }
  api.hideToTray();
  api.showMainWindow();
  assert.ok(![...clock.pending].some(task => task.ms === 123));
});

test("deep tray sleep keeps backend and restores a single window and console", async t => {
  const { api, state, app, events, win, clock, views, originalEnsure } = shellFixture(t);
  await originalEnsure();
  const backend = { isRunning: () => true, stopAndWait: t.mock.fn(async () => true) };
  state.backend = backend;
  win.maximize();
  api.hideToTray();
  clock.fire(123);
  clock.fire(300000);
  assert.ok(win.isDestroyed());
  assert.equal(state.mainWindow, null);
  events["window-all-closed"]();
  assert.equal(app.quit.mock.callCount(), 0);
  assert.equal(backend.stopAndWait.mock.callCount(), 0);
  assert.equal(state.consoleReady, true);
  events["second-instance"]();
  const restored = state.mainWindow;
  events.activate();
  restored.emit("ready-to-show");
  await settle();
  assert.equal(state.mainWindow, restored);
  assert.equal(restored.options.width, 1120);
  assert.ok(restored.isMaximized());
  assert.equal(views.length, 1);
  assert.equal(views[0].webContents.loadURL.mock.callCount(), 1);
  assert.equal(state.backend, backend);
});

test("tray restores the last view and defers loading the console route until selected", async t => {
  const { api, state, views, clock, config, originalEnsure } = shellFixture(t);
  await originalEnsure();
  let menu;
  state.tray.setContextMenu = items => { menu = items; };
  api.updateTrayMenu();
  const click = label => menu.find(item => item.label === label).click();
  const route = config.consoleUrl + "#/plugins";
  views[0].webContents.mainFrame.url = route;
  api.setActiveView("logs");
  api.hideToTray();
  clock.fire(123);
  clock.fire(300000);
  click("显示 Pallas-Bot");
  const restored = state.mainWindow;
  const show = t.mock.method(restored, "show");
  click("显示 Pallas-Bot");
  assert.equal(show.mock.callCount(), 0);
  restored.emit("ready-to-show");
  assert.equal(show.mock.callCount(), 1);
  await settle();
  assert.equal(state.activeView, "logs");
  assert.equal(views.length, 0);
  api.setActiveView("console");
  await settle();
  assert.equal(views[0].webContents.getURL(), route);
  views[0].webContents.mainFrame.url = "https://example.org/";
  api.hideToTray();
  clock.fire(300000);
  click("桌面设置…");
  await settle();
  assert.equal(state.activeView, "settings");
  assert.equal(views.length, 0);
  api.hideToTray();
  clock.fire(300000);
  click("重新加载控制台");
  await settle();
  assert.equal(views.length, 1);
  assert.equal(views[0].webContents.getURL(), config.consoleUrl);
});

test("offline tray reload shares the pending shell navigation", async t => {
  const { api, state, clock, originalEnsure, electron } = shellFixture(t);
  await originalEnsure();
  api.hideToTray();
  clock.fire(300000);
  api.consoleUnavailable();
  let menu;
  state.tray.setContextMenu = items => { menu = items; };
  api.updateTrayMenu();
  const pending = Promise.withResolvers();
  electron.BrowserWindow.prototype.deferLoad = pending.promise;
  api.ensureConsole = originalEnsure;
  menu.find(item => item.label === "重新加载控制台").click();
  assert.equal(state.mainWindow.loadFile.mock.callCount(), 1);
  pending.resolve();
  await settle();
  assert.ok(state.consoleReady);
});

test("status ignores destroyed windows and trays", async t => {
  const { api, state, win, clock } = shellFixture(t);
  await settle();
  win.destroyed = true;
  win.isMaximized = () => assert.fail("destroyed window");
  Object.defineProperty(win, "webContents", { get: () => assert.fail("destroyed contents") });
  state.tray.setContextMenu = t.mock.fn();
  api.sendStatus();
  clock.fire(50);
  assert.equal(state.tray.setContextMenu.mock.callCount(), 1);
  state.tray.isDestroyed = () => true;
  state.trayMenuDirty = true;
  api.sendStatus();
  clock.fire(50);
  assert.equal(state.tray.setContextMenu.mock.callCount(), 1);
});

test("deep sleep skips busy windows and is cancelled on show", async t => {
  const { api, state, clock, win, originalEnsure } = shellFixture(t);
  await originalEnsure();
  for (const patch of [{ setupTask: {} }, { setup: { phase: "offer" } }, { closePromptOpen: true },
    { componentUpdate: { running: true } }, { tray: { isDestroyed: () => true } },
    { overlayVisible: true }, { desktopUpdateLaunching: true }, { tray: null }, { consoleReady: false }]) {
    const previous = { ...state };
    Object.assign(state, patch);
    api.hideToTray();
    clock.fire(300000);
    assert.equal(win.isDestroyed(), false);
    api.showMainWindow();
    Object.assign(state, previous);
  }
  api.hideToTray();
  api.showMainWindow();
  assert.ok(![...clock.pending].some(task => task.ms === 300000));
});

test("sleeping tray updates without a window and explicit quit stops the backend", async t => {
  const { api, state, clock, events, originalEnsure, app } = shellFixture(t);
  await originalEnsure();
  api.hideToTray();
  clock.fire(300000);
  clock.fire(50);
  state.tray.setContextMenu = t.mock.fn();
  api.consoleUnavailable();
  clock.fire(50);
  assert.equal(state.tray.setContextMenu.mock.callCount(), 1);
  state.backend = { isRunning: () => true, stopAndWait: t.mock.fn(async () => true) };
  events["before-quit"]({ preventDefault() {} });
  await settle();
  assert.equal(state.backend.stopAndWait.mock.callCount(), 1);
  assert.equal(app.quit.mock.callCount(), 1);
});

test("offline polling backs off, slows in tray and resets on restore and retry", async t => {
  const { api, state, context, clock, originalEnsure, invoke } = shellFixture(t);
  await settle();
  state.detectionAttempted = true;
  context.fetch = async () => ({ status: 503 });
  api.ensureConsole = originalEnsure;
  void originalEnsure();
  await settle();
  for (const ms of [1000, 2000, 3000, 5000, 5000]) {
    clock.fire(ms);
    await settle();
  }
  api.hideToTray();
  await settle();
  assert.ok([...clock.pending].some(task => task.ms === 10000));
  api.showMainWindow();
  await settle();
  clock.fire(1000);
  await settle();
  api.resolveDetectedBackend = async () => {};
  await invoke("retry");
  await settle();
  clock.fire(1000);
  assert.ok(![...clock.pending].some(task => task.ms === 2000));
});

test("quit clears timers and destroys tray exactly once", async t => {
  const { api, state, events, clock, originalEnsure } = shellFixture(t);
  await originalEnsure();
  const destroy = t.mock.fn();
  state.tray.destroy = destroy;
  api.hideToTray();
  assert.ok(clock.pending.size >= 2);
  events["before-quit"]({});
  events["before-quit"]({});
  assert.equal(clock.pending.size, 0);
  assert.equal(destroy.mock.callCount(), 1);
  assert.equal(state.consoleView, null);
});

test("resize updates bounds without repeated status or tray work", async t => {
  const { api, state, win, clock, originalEnsure } = shellFixture(t);
  state.tray.setContextMenu = t.mock.fn();
  await originalEnsure();
  clock.fire(50);
  const count = win.webContents.send.mock.callCount();
  for (let i = 0; i < 30; i++) win.emit("resize");
  assert.equal(clock.pending.size, 0);
  win.maximize();
  win.emit("maximize");
  api.sendStatus();
  clock.fire(50);
  assert.equal(win.webContents.send.mock.callCount(), count + 1);
  assert.equal(state.tray.setContextMenu.mock.callCount(), 1);
});

test("an older asynchronous probe cannot overwrite a manual directory selection", async t => {
  const pending = Promise.withResolvers();
  const detect = {
    detectBackendInstallAsync: ({ explicitCwd }) => explicitCwd
      ? { source: "explicit", backendDir: explicitCwd, backendCommand: "uv", backendArgs: [] }
      : pending.promise,
    detectBackendInstall() { assert.fail("sync detection should not run"); },
  };
  const { api, config, root, state } = desktop(t, {}, {}, { detect });
  fs.mkdirSync(path.join(root, "pallas"));
  fs.writeFileSync(path.join(root, "bot.py"), "");
  state.mainWindow = { isDestroyed: () => false };
  const probe = api.resolveDetectedBackend();
  assert.equal((await api.chooseBackendDir()).ok, true);
  pending.resolve({ source: "registry", backendDir: root + "/stale" });
  await probe;
  assert.equal(config.backendCwd, root);
  assert.equal(state.detection.source, "explicit");
});

test("status caches component versions and log locations until expiry or invalidation", t => {
  const { api, config, root } = desktop(t);
  config.backendCwd = root;
  fs.mkdirSync(path.join(root, "pallas"));
  const file = path.join(root, "pyproject.toml");
  fs.writeFileSync(file, 'version = "1"');
  let now = 1000;
  t.mock.method(Date, "now", () => now);
  assert.equal(api.buildStatus().localVersions.bot, "v1");
  fs.writeFileSync(file, 'version = "2"');
  fs.mkdirSync(path.join(root, "data"));
  assert.equal(api.buildStatus().localVersions.bot, "v1");
  assert.equal(api.buildStatus().hasBackendLogs, false);
  now += 5000;
  assert.equal(api.buildStatus().localVersions.bot, "v2");
  assert.equal(api.buildStatus().hasBackendLogs, true);
  fs.writeFileSync(file, 'version = "3"');
  api.invalidateStatusCache();
  assert.equal(api.buildStatus().localVersions.bot, "v3");
});

function installedUpdate(t) {
  const crypto = require("node:crypto");
  const payload = Buffer.from("nsis-setup-binary");
  const digest = crypto.createHash("sha256").update(payload).digest("hex");
  const launched = [];
  const { app, api, state, root, context, clock, events } = desktop(
    t,
    {},
    { shell: { showItemInFolder: t.mock.fn() } },
    { spawnInstaller: async (filePath, result, args) => { launched.push({ filePath, args }); } },
  );
  app.getPath = () => root;
  state.logDir = path.join(root, "logs");
  state.installLayout = {
    baseDir: root,
    backendDir: path.join(root, "backend"),
    currentUser: true,
    updatesDir: path.join(root, "updates"),
    playwrightDir: path.join(root, "playwright"),
  };
  const stopAndWait = t.mock.fn(async () => true);
  state.backend = { isRunning: () => true, stopAndWait, endStartupPreview: () => {}, getStatus: () => ({ running: true }) };
  state.availableUpdate = {
    hasUpdate: true,
    version: "0.3.0",
    tag: "v0.3.0",
    url: "https://github.com/PallasBot/Pallas-Bot-Desktop/releases/tag/v0.3.0",
    asset: {
      name: "Pallas-Bot-Setup-0.3.0-x64.exe",
      url: "https://github.com/PallasBot/Pallas-Bot-Desktop/releases/download/v0.3.0/Pallas-Bot-Setup-0.3.0-x64.exe",
      sha256: digest,
      checksumsUrl: "",
      installMode: "nsis",
    },
  };
  context.fetch = async () => ({
    ok: true,
    status: 200,
    headers: new Headers({ "content-length": String(payload.length) }),
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(payload);
        controller.close();
      },
    }),
  });

  return { app, api, state, root, context, clock, events, launched, stopAndWait };
}

test("desktop in-app update verifies installer, stops backend, spawns installer, and quits on NSIS", async t => {
  const { app, api, clock, launched, stopAndWait } = installedUpdate(t);
  const res = await api.updateComponent("desktop");
  assert.equal(res.ok, true);
  assert.equal(res.mode, "nsis");
  assert.equal(stopAndWait.mock.callCount(), 1);
  assert.equal(launched.length, 1);
  assert.ok(fs.existsSync(launched[0].filePath));
  assert.deepEqual(launched[0].args, []);
  clock.fire(150);
  assert.equal(app.quit.mock.callCount(), 1);
});

test("automatic updates require opt-in and skip busy or portable installations", async t => {
  const { api, state, launched } = installedUpdate(t);
  assert.equal(api.buildStatus().autoUpdateDesktop, false);
  await api.tryAutoUpdate();
  state.config.autoUpdateDesktop = true;
  state.setupTask = {};
  await api.tryAutoUpdate();
  state.setupTask = null;
  state.installLayout.currentUser = false;
  await api.tryAutoUpdate();
  state.installLayout = null;
  await api.tryAutoUpdate();
  assert.equal(launched.length, 0);
});

for (const running of [true, false]) {
  test("automatic NSIS restart restores managed running=" + running + " once", async t => {
    const { app, api, state, launched, stopAndWait, clock } = installedUpdate(t);
    state.config.autoUpdateDesktop = true;
    state.config.autoStartBackend = !running;
    state.backend.isRunning = () => running;
    await Promise.all([api.tryAutoUpdate(), api.tryAutoUpdate()]);
    assert.equal(launched.length, 1);
    assert.deepEqual(launched[0].args, ["/S", "/currentuser", "--updated", "--force-run"]);
    assert.equal(stopAndWait.mock.callCount(), Number(running));
    clock.fire(150);
    assert.equal(app.quit.mock.callCount(), 1);
    app.getVersion = () => "0.3.0";
    assert.equal(api.consumeUpdateResume(["--updated"]), running);
    assert.equal(api.consumeUpdateResume(["--updated"]), undefined);
    assert.equal(state.config.autoStartBackend, !running);
  });
}

test("failed validation or backend stop never starts a silent installer", async t => {
  const { api, state, launched, stopAndWait } = installedUpdate(t);
  state.config.autoUpdateDesktop = true;
  const digest = state.availableUpdate.asset.sha256;
  state.availableUpdate.asset.sha256 = "0".repeat(64);
  await api.tryAutoUpdate();
  assert.equal(stopAndWait.mock.callCount(), 0);
  state.availableUpdate.asset.sha256 = digest;
  state.backend.stopAndWait = async () => false;
  await api.tryAutoUpdate();
  assert.match(state.componentUpdate.error, /停止/);
  assert.equal(launched.length, 0);
});

test("only the trusted installed shell can opt in, with an immediate and recurring check", async t => {
  const { api, state, clock, root, invoke } = shellFixture(t);
  const save = value => invoke("update-desktop-settings", { autoUpdateDesktop: value });
  assert.equal((await save(true)).ok, false);
  state.installLayout = { backendDir: root };
  assert.equal((await save(true)).ok, false);
  state.installLayout.currentUser = true;
  assert.equal((await save("true")).ok, false);
  api.refreshDesktopUpdateInfo = t.mock.fn(async () => {});
  assert.ok((await save(true)).ok);
  assert.ok(resolveConfig({ argv: [], env: {}, userDataDir: root }).autoUpdateDesktop);
  clock.fire(0);
  clock.fire(21600000);
  assert.equal(api.refreshDesktopUpdateInfo.mock.callCount(), 2);
  assert.ok((await save(false)).ok);
  assert.ok(![...clock.pending].some(task => task.ms === 21600000));
});

test("disabling during download leaves the running backend untouched", async t => {
  const { api, state, launched, stopAndWait } = installedUpdate(t);
  state.config.autoUpdateDesktop = true;
  const pending = api.tryAutoUpdate();
  state.config.autoUpdateDesktop = false;
  await pending;
  assert.equal(stopAndWait.mock.callCount(), 0);
  assert.equal(launched.length, 0);
  assert.equal(state.componentUpdate.running, false);
});

test("a failed installer launch restores the managed process and removes its marker", async t => {
  const { api, state, root, app } = installedUpdate(t);
  state.config.autoUpdateDesktop = true;
  let running = true;
  state.backend.isRunning = () => running;
  state.backend.stopAndWait = async () => { running = false; return true; };
  api.startBackend = async () => { running = true; };
  api.launchInstaller = async () => { throw new Error("spawn failed"); };
  await api.tryAutoUpdate();
  assert.match(state.componentUpdate.error, /spawn failed/);
  assert.equal(running, true);
  assert.equal(state.installingDesktop, false);
  assert.equal(fs.existsSync(path.join(root, "desktop-update-resume.json")), false);
  assert.equal(app.quit.mock.callCount(), 0);
});

test("an update cannot interrupt startup that began during download", async t => {
  const { api, state, launched, stopAndWait } = installedUpdate(t);
  state.config.autoUpdateDesktop = true;
  const pending = api.tryAutoUpdate();
  state.startup = { endedAt: null, phase: "starting" };
  await pending;
  assert.equal(launched.length, 0);
  assert.equal(stopAndWait.mock.callCount(), 0);
  assert.equal(state.startup.phase, "starting");
  assert.equal(state.componentUpdate, null);
});

test("automatic restart respects the pre-update process state over the saved preference", async t => {
  for (const running of [true, false]) {
    const { state, originalEnsure, context, api } = desktop(t);
    state.config.autoStartBackend = !running;
    state.config.backendCommand = "uv";
    state.resumeBackend = running;
    state.detectionAttempted = true;
    state.backend = { isRunning: () => false, start: t.mock.fn(() => ({ running: true })) };
    context.fetch = async () => ({ status: 503 });
    api.waitForHealth = async () => { state.quitting = true; };
    await originalEnsure();
    assert.equal(state.backend.start.mock.callCount(), Number(running));
    assert.equal(state.resumeBackend, undefined);
  }
});

test("automatic check selects stable over the matching beta and leaves external Bot alone", async t => {
  const { app, api, state, context, launched, root } = installedUpdate(t);
  app.getVersion = () => "0.3.0-beta.4";
  state.config.autoUpdateDesktop = true;
  state.config.backendCwd = root;
  state.backend.isRunning = () => false;
  state.consoleReady = true;
  state.hiddenToTray = true;
  const asset = state.availableUpdate.asset;
  state.availableUpdate = null;
  const download = context.fetch;
  context.fetch = async url => url.startsWith("https://api.github.com/") ? {
    ok: true, json: async () => [{
      tag_name: "v0.3.0", html_url: "https://github.com/PallasBot/Pallas-Bot-Desktop/releases/tag/v0.3.0",
      assets: [{ name: asset.name, browser_download_url: asset.url, digest: "sha256:" + asset.sha256 }],
    }],
  } : download();
  const tryAutoUpdate = api.tryAutoUpdate;
  let pending;
  api.tryAutoUpdate = () => (pending = tryAutoUpdate());
  await api.refreshDesktopUpdateInfo();
  await pending;
  assert.equal(launched.length, 1);
  app.getVersion = () => "0.3.0";
  assert.equal(api.consumeUpdateResume(["--updated"]), false);
  assert.equal(state.resumeToTray, true);
});

test("mismatched restart does not retry the same installer", async t => {
  const { api, state, launched } = installedUpdate(t);
  state.config.autoUpdateDesktop = true;
  await api.tryAutoUpdate();
  assert.equal(api.consumeUpdateResume(["--updated"]), undefined);
  state.installingDesktop = false;
  state.desktopUpdateLaunching = false;
  await api.tryAutoUpdate();
  assert.equal(launched.length, 1);
});

test("quitting cancels background downloads without launching the installer", async t => {
  const { api, state, launched, events } = installedUpdate(t);
  state.config.autoUpdateDesktop = true;
  state.backend.isRunning = () => false;
  const pending = api.tryAutoUpdate();
  const preventDefault = t.mock.fn();
  events["before-quit"]({ preventDefault });
  assert.equal(preventDefault.mock.callCount(), 0);
  assert.deepEqual(await pending, { ok: false, canceled: true });
  assert.equal(state.autoDownload, null);
  assert.equal(launched.length, 0);
});

test("a visible dialog defers automatic updates until idle without a second network check", async t => {
  const { api, state, clock } = installedUpdate(t);
  state.config.autoUpdateDesktop = true;
  state.overlayVisible = true;
  api.updateDesktopApp = t.mock.fn(async () => ({ ok: true }));
  await api.tryAutoUpdate();
  assert.equal(api.updateDesktopApp.mock.callCount(), 0);
  state.overlayVisible = false;
  clock.fire(60000);
  assert.equal(api.updateDesktopApp.mock.callCount(), 1);
});

test("silent install rejects assets for another version or repository", async t => {
  const { state, launched, api, stopAndWait } = installedUpdate(t);
  state.config.autoUpdateDesktop = true;
  const asset = state.availableUpdate.asset;
  const original = asset.url;
  asset.url = original.replace("PallasBot/", "other/");
  await api.tryAutoUpdate();
  asset.url = original.replace("v0.3.0", "v0.2.0");
  await api.tryAutoUpdate();
  assert.equal(launched.length, 0);
  assert.equal(stopAndWait.mock.callCount(), 0);
});

test("a healthy backend can recover without a renderer during tray sleep", async t => {
  const { state, api, originalEnsure, clock, views } = shellFixture(t);
  await originalEnsure();
  api.hideToTray();
  clock.fire(300000);
  api.consoleUnavailable();
  api.beginStartup("managed", "waiting");
  await originalEnsure();
  assert.equal(state.mainWindow, null);
  assert.equal(state.startup.phase, "ready");
  assert.equal(state.consoleReady, true);
  api.showMainWindow();
  await settle();
  assert.equal(views.length, 1);
});

test("directory selection blocks automatic installation until closed", async t => {
  const { state, api, launched, clock } = installedUpdate(t);
  state.config.autoUpdateDesktop = true;
  state.choosingBackend = true;
  await api.tryAutoUpdate();
  assert.equal(launched.length, 0);
  assert.ok([...clock.pending].some(timer => timer.ms === 60000));
});

test("desktop portable update downloads and reveals file without quitting", async t => {
  const crypto = require("node:crypto");
  const payload = Buffer.from("portable-binary");
  const digest = crypto.createHash("sha256").update(payload).digest("hex");
  const showItemInFolder = t.mock.fn();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-portable-"));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const { app, api, state, root, context } = desktop(
    t,
    { PORTABLE_EXECUTABLE_FILE: path.join(tempRoot, "Pallas-Bot-Portable-0.2.0-x64.exe") },
    { shell: { showItemInFolder } },
  );
  app.isPackaged = true;
  app.getPath = () => root;
  state.logDir = path.join(root, "logs");
  state.availableUpdate = {
    hasUpdate: true,
    version: "0.3.0",
    tag: "v0.3.0",
    url: "https://github.com/PallasBot/Pallas-Bot-Desktop/releases/tag/v0.3.0",
    asset: {
      name: "Pallas-Bot-Portable-0.3.0-x64.exe",
      url: "http://127.0.0.1:9999/Pallas-Bot-Portable-0.3.0-x64.exe",
      sha256: digest,
      checksumsUrl: "",
      installMode: "portable",
    },
  };
  context.fetch = async () => ({
    ok: true,
    status: 200,
    headers: new Headers({ "content-length": String(payload.length) }),
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(payload);
        controller.close();
      },
    }),
  });

  const res = await api.updateComponent("desktop");
  assert.equal(res.ok, true);
  assert.equal(res.mode, "portable");
  assert.equal(showItemInFolder.mock.callCount(), 1);
  assert.equal(app.quit.mock.callCount(), 0);
});

test("configureRenderBrowser reuses detected browser and switches to pillow", async t => {
  const fakeEdge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  const { api, config, root, state } = desktop(
    t,
    {},
    {},
    {
      detectRenderBrowser: () => ({
        available: true,
        source: "edge",
        label: "Microsoft Edge",
        executablePath: fakeEdge,
        storagePath: path.join(root, "playwright"),
      }),
    },
  );
  fs.mkdirSync(path.join(root, "pallas"));
  fs.mkdirSync(path.join(root, "config"));
  fs.writeFileSync(path.join(root, "pyproject.toml"), 'version = "4.9.2"\n');
  fs.writeFileSync(path.join(root, "config", "pallas.toml"), '[bootstrap]\nport = 8088\n');
  config.backendCwd = root;
  state.logDir = path.join(root, "logs");

  const { readTomlEnv } = require("../lib/render-browser.cjs");
  const reused = await api.configureRenderBrowser("reuse");
  assert.equal(reused.ok, true);
  const envAfterReuse = readTomlEnv(fs.readFileSync(path.join(root, "config", "pallas.toml"), "utf8"));
  assert.equal(envAfterReuse.PALLAS_HELP_RENDERER, "html");
  assert.equal(envAfterReuse.RENDER_PLAYWRIGHT__EXECUTABLE_PATH, fakeEdge);

  const pillow = await api.configureRenderBrowser("pillow");
  assert.equal(pillow.ok, true);
  const envAfterPillow = readTomlEnv(fs.readFileSync(path.join(root, "config", "pallas.toml"), "utf8"));
  assert.equal(envAfterPillow.PALLAS_HELP_RENDERER, "pillow");
  assert.equal(envAfterPillow.RENDER_PLAYWRIGHT__EXECUTABLE_PATH, undefined);
});

test("buildBackendProcessEnv propagates bundled uv PATH and managed Python directory", t => {
  const { api, root, state, context } = desktop(t, { PATH: "/usr/bin" });
  const toolsDir = path.join(root, "tools");
  const uvDir = path.join(toolsDir, "uv");
  const pythonDir = path.join(toolsDir, "python");
  const uvExe = path.join(uvDir, "uv.exe");
  fs.mkdirSync(uvDir, { recursive: true });
  fs.mkdirSync(pythonDir, { recursive: true });

  state.installLayout = { baseDir: root, backendDir: path.join(root, "backend"), uvDir, pythonDir };
  const emptyPythonEnv = api.buildBackendProcessEnv(uvExe);
  assert.equal(emptyPythonEnv.PATH, `${uvDir}${path.delimiter}/usr/bin`);
  assert.equal(emptyPythonEnv.UV_PYTHON_INSTALL_DIR, undefined);

  fs.mkdirSync(path.join(pythonDir, "cpython-3.12.9-windows-x86_64"), { recursive: true });
  const managedEnv = api.buildBackendProcessEnv(uvExe);
  assert.equal(managedEnv.UV_PYTHON_INSTALL_DIR, pythonDir);

  state.installLayout = null;
  const siblingEnv = api.buildBackendProcessEnv(uvExe);
  assert.equal(siblingEnv.UV_PYTHON_INSTALL_DIR, pythonDir);

  context.process.env.UV_PYTHON_INSTALL_DIR = "/custom/python";
  const explicitEnv = api.buildBackendProcessEnv(uvExe);
  assert.equal(explicitEnv.UV_PYTHON_INSTALL_DIR, undefined);
});
