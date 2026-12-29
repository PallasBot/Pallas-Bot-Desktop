"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const test = require("node:test");
const { resolveConfig } = require("../lib/config.cjs");

function desktop(t, env = {}, extensions = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-main-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const filename = require.resolve("../main.cjs");
  const load = createRequire(filename);
  const events = {};
  const app = {
    getVersion: () => "0.1.0",
    requestSingleInstanceLock: () => true, whenReady: () => new Promise(() => {}),
    on: (name, fn) => { events[name] = fn; }, quit: t.mock.fn(), setLoginItemSettings: t.mock.fn(),
  };
  const electron = { ...extensions, app, net: {}, Menu: { buildFromTemplate: items => items },
    dialog: { showOpenDialog: async () => ({ filePaths: [root] }) } };
  const config = resolveConfig({ argv: [], env: {}, userDataDir: root });
  const context = vm.createContext({
    __dirname: path.dirname(filename), process: { platform: "win32", env, versions: {} }, URL, AbortController, Headers, Response,
    setTimeout, clearTimeout, root, settings: config,
    require(id) {
      if (id === "electron") return electron;
      if (id === "./lib/first-run.cjs") return { ...load(id), checkSetupPort: async () => "pallas" };
      return load(id);
    },
  });
  const run = code => vm.runInContext(code, context);
  run(fs.readFileSync(filename, "utf8"));
  run("config = settings; const originalEnsure = ensureConsole; ensureConsole = async () => {}");
  return { app, events, config, root, run, context };
}

test("repeated quit waits for one shutdown and refuses restarts", async t => {
  const { app, events, run, context } = desktop(t);
  const stopped = Promise.withResolvers();
  const stopAndWait = t.mock.fn(() => stopped.promise);
  context.manager = { isRunning: () => true, stopAndWait };
  run("backend = manager");
  const event = { preventDefault: t.mock.fn() };
  events["before-quit"](event);
  events["before-quit"](event);
  assert.equal(event.preventDefault.mock.callCount(), 2);
  assert.equal(stopAndWait.mock.callCount(), 1);
  assert.equal((await run("restartBackend()")).error, "桌面应用正在退出。");
  assert.equal(app.quit.mock.callCount(), 0);
  stopped.resolve(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.quit.mock.callCount(), 1);
  events["before-quit"](event);
  assert.equal(event.preventDefault.mock.callCount(), 2);
});

test("health checks require 2xx", async t => {
  const { run, context } = desktop(t);
  for (const status of [204, 302, 404, 405]) {
    context.fetch = async () => ({ status });
    assert.equal(await run("checkHealth()"), status === 204);
  }
});

test("health checks wait when console frontend returns 503 and setupFetch prefers Electron net.request", async t => {
  const { run, context } = desktop(t);
  context.fetch = async (url) => {
    if (String(url).endsWith("/api/health")) {
      return { status: 200, json: async () => ({ ok: true, console: { version: "", pallas_webui_dev_mode: false } }) };
    }
    return { status: 503 };
  };
  assert.equal(await run("checkHealth()"), false);
  assert.match(run("healthMessage"), /前端/);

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
  run("net.request = electronNet.request");
  const fetcher = await run('setupFetch(null, "")');
  const res = await fetcher("https://github.com/PallasBot/Pallas-Bot/releases/latest", {});
  assert.equal(sawUrl, "https://github.com/PallasBot/Pallas-Bot/releases/latest");
  assert.equal(res.url, "https://github.com/PallasBot/Pallas-Bot/releases/tag/v4.8.3");
});

test("portable login uses the outer executable and disables incomplete portable setups", t => {
  const env = { PORTABLE_EXECUTABLE_DIR: "D:/Apps" };
  const { run, app } = desktop(t, env);
  run("let items; tray = { setContextMenu(menu) { items = menu } }");
  const menu = () => run('updateTrayMenu(); items.find(item => item.label === "开机自启")');
  assert.equal(menu().enabled, false);
  env.PORTABLE_EXECUTABLE_FILE = "D:/Apps/Pallas.exe";
  assert.equal(menu().enabled, true);
  menu().click({ checked: true });
  assert.equal(app.setLoginItemSettings.mock.calls[0].arguments[0].path, env.PORTABLE_EXECUTABLE_FILE);
});

test("custom first-run port and selected backend port persist with matching health URLs", async t => {
  const { config, run, root } = desktop(t);
  run("installLayout = { baseDir: root, backendDir: root, logFile: root + '/setup.log' }");
  const result = await run("performSetup({ backendDir: root }, {}, { network: {}, consolePort: 9090 }, new AbortController().signal)");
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
  run("mainWindow = { isDestroyed: () => false, webContents: { isDestroyed: () => true } }; showLoadingPage = async () => {}");
  assert.equal((await run("chooseBackendDir()")).ok, true);
  verify(9091);
  run('setConsoleUrl("https://example.org/pallas/")');
  await run("chooseBackendDir()");
  assert.equal(config.consoleUrl, "https://example.org/pallas/");
});

test("Windows setup and sync markers match a differently cased backend path", t => {
  const { run, root } = desktop(t);
  run("installLayout = { baseDir: root, backendDir: root }");
  const setup = path.join(root, ".desktop-setup-pending");
  fs.writeFileSync(setup, root.toUpperCase());
  assert.equal(run("setupPending()"), true);
  fs.unlinkSync(setup);
  fs.writeFileSync(path.join(root, ".dependency-sync-pending"), JSON.stringify([root.toUpperCase()]));
  assert.equal(run("setupPending()"), true);
  assert.equal(run("setupPending(root + '/other')"), false);
});

test("resetToSetup clears backend binding while preserving tray preferences and offers setup again", async t => {
  const { config, run, root } = desktop(t);
  fs.writeFileSync(config.settingsPath, JSON.stringify({
    backendCwd: root,
    backendCommand: "uv",
    consoleUrl: "http://127.0.0.1:9099/pallas/",
    closeToTray: false,
  }));
  run("installLayout = { baseDir: root, backendDir: root + '/backend', logFile: root + '/setup.log' }");
  run("config.backendCwd = root; config.backendCommand = 'uv'; showLoadingPage = async () => {}");
  const res = await run("resetToSetup()");
  assert.equal(res.ok, true);
  assert.equal(config.backendCwd, "");
  assert.equal(run("setup.phase"), "offer");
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
        this.webContents.mainFrame.url = require("node:url").pathToFileURL(file).href;
      });
      this.hide = t.mock.fn();
      this.minimize = t.mock.fn();
    }
    isDestroyed() { return false; }
    isMinimized() { return false; }
    isMaximized() { return Boolean(this.maximized); }
    maximize() { this.maximized = true; }
    unmaximize() { this.maximized = false; }
    show() {}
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
  const { run, context } = fixture;
  context.process.platform = platform;
  context.fetch = async () => ({ status: 204 });
  run('config.theme = "light"; registerIpcHandlers(); createWindow(); tray = { setContextMenu() {} }');
  const win = run("mainWindow");
  const invoke = (name, arg, sender = win.webContents) =>
    handlers.get("desktop:" + name)({ sender, senderFrame: sender.mainFrame }, arg);
  return { ...fixture, win, views, invoke, openExternal };
}

test("desktop shell stays loaded while the console is resized, hidden, and restored", async t => {
  const { win, views, run, invoke } = shellFixture(t);
  assert.equal(win.options.frame, false);
  assert.equal(win.options.backgroundColor, "#fcfcfc");
  await run("originalEnsure()");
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
  const { win, views, invoke, run, root } = shellFixture(t);
  run("logDir = root; fs.mkdirSync(root, { recursive: true }); fs.writeFileSync(root + '/desktop.log', 'hello\\n'); installLayout = { logFile: root + '/install.log' }");
  await run("originalEnsure()");
  const [view] = views;
  const sources = await invoke("get-log-sources");
  assert.ok(sources.some(source => source.id === "desktop" && source.exists));
  const chunk = await invoke("read-log", { sourceId: "desktop", offset: null });
  assert.deepEqual(chunk.lines, ["hello"]);
  const untrusted = await invoke("read-log", { sourceId: "desktop", offset: null }, view.webContents);
  assert.equal(untrusted.exists, false);
  await invoke("set-active-view", "logs");
  assert.equal(view.visible, false);
  assert.equal(run("buildStatus().activeView"), "logs");
  assert.ok(win.webContents.send.mock.calls.some(call => call.arguments[0] === "desktop:navigate-view" && call.arguments[1] === "logs"));
});

test("window actions and theme persistence require the shell main frame", async t => {
  const { win, views, invoke, run, config } = shellFixture(t, "darwin");
  assert.equal(win.options.titleBarStyle, "hiddenInset");
  await run("originalEnsure()");
  await invoke("window-minimize", undefined, views[0].webContents);
  assert.equal(win.minimize.mock.callCount(), 0);
  await invoke("window-minimize");
  assert.equal(win.minimize.mock.callCount(), 1);
  await invoke("window-toggle-maximize");
  assert.equal(run("buildStatus().windowMaximized"), true);
  await invoke("window-toggle-maximize");
  assert.equal(win.isMaximized(), false);
  await invoke("update-desktop-settings", { theme: "dark" });
  assert.equal(JSON.parse(fs.readFileSync(config.settingsPath)).theme, "dark");
  assert.equal((await invoke("update-desktop-settings", { theme: "bad" })).ok, false);
  assert.equal(config.theme, "dark");
});

test("close prompt and initial key share the overlay without exposing the key to WebUI", async t => {
  const { win, root, config, views, invoke, run } = shellFixture(t);
  config.backendCwd = root;
  const folder = path.join(root, "data", "pallas_console");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "default_login_password.txt"), "test-key");
  await run("originalEnsure()");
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
  const { win, views, run, invoke, config } = shellFixture(t);
  await run("originalEnsure()");
  const [view] = views;
  run("let menu; tray.setContextMenu = items => { menu = items }; updateTrayMenu()");
  run('menu.find(item => item.label === "桌面设置…").click()');
  assert.equal(view.visible, false);
  run('menu.find(item => item.label === "显示 Pallas-Bot").click()');
  assert.equal(view.visible, true);
  await run("originalEnsure({ force: true })");
  assert.equal(view.webContents.loadURL.mock.callCount(), 1);
  await invoke("set-console-url", "https://example.org/pallas/");
  assert.equal(view.webContents.close.mock.callCount(), 1);
  await run("originalEnsure()");
  assert.notEqual(views[0], view);
  assert.equal(views[0].webContents.getURL(), config.consoleUrl);
  assert.equal(win.loadFile.mock.callCount(), 1);
});

test("page failures fall back to the shell and only console paths navigate internally", async t => {
  const { run, views, win, openExternal, config, context } = shellFixture(t);
  await run("originalEnsure()");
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
  context.setTimeout = t.mock.fn();
  view.webContents.emit("did-fail-load", {}, -7, "timeout", config.consoleUrl, true);
  assert.equal(view.visible, false);
  assert.equal(run("buildStatus().activeView"), "home");
  assert.equal(run("buildStatus().healthMessage"), "timeout");
  assert.equal(context.setTimeout.mock.calls[0].arguments[1], 1000);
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
  const { win, invoke, config, root, views, run } = shellFixture(t);
  config.backendCwd = root;
  const folder = path.join(root, "data", "pallas_console");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "default_login_password.txt"), "test-key");
  run("installLayout = { baseDir: root, backendDir: root }");
  await run("originalEnsure()");
  const [view] = views;
  await invoke("reset-to-setup");
  assert.equal(view.webContents.close.mock.callCount(), 1);
  assert.equal((await invoke("get-status")).initialLoginKey, null);
  assert.equal(win.loadFile.mock.callCount(), 1);
});

test("startup keeps the shell visible until the actual WebUI document has loaded", async t => {
  const { run, views, context, invoke } = shellFixture(t);
  run("ensureConsoleView()");
  const [view] = views;
  const pending = Promise.withResolvers();
  view.webContents.loadURL = () => pending.promise;
  const loading = run("originalEnsure()");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(run("buildStatus().startup.phase"), "loading");
  assert.equal(run("buildStatus().consoleReady"), false);
  assert.equal(view.visible, false);
  assert.equal((await invoke("get-status", undefined, view.webContents)).startup, null);
  pending.resolve();
  await loading;
  assert.equal(run("buildStatus().startup.phase"), "ready");
  assert.equal(view.visible, true);
});

test("failed document load keeps the startup diagnostics and retry succeeds", async t => {
  const { run, views, invoke } = shellFixture(t);
  run("ensureConsoleView()");
  const [view] = views;
  view.webContents.loadURL = async () => { throw new Error("network failure"); };
  await run("originalEnsure()");
  assert.equal(run("buildStatus().startup.phase"), "failed");
  assert.equal(run("buildStatus().startup.failedAt"), "loading");
  assert.equal(run("buildStatus().consoleReady"), false);
  assert.equal(view.visible, false);
  view.webContents.loadURL = async () => {};
  await invoke("retry");
  await run("originalEnsure()");
  assert.equal(run("buildStatus().startup.phase"), "ready");
  assert.equal(view.visible, true);
});

test("manual startup does not rediscover or restart an already spawned process", async t => {
  const { run, context, views } = shellFixture(t);
  let checks = 0;
  context.fetch = async () => ({ status: ++checks > 1 ? 204 : 503 });
  context.manager = {
    isRunning: () => true,
    getStatus: () => ({ managed: true, running: true, pid: 123, lastError: null }),
    getStartupPreview: () => ["real startup output"],
    endStartupPreview: t.mock.fn(),
  };
  run('backend = manager; beginStartup("managed", "waiting"); detectionAttempted = false; delay = async () => {}; resolveDetectedBackend = async () => { throw new Error("must not rediscover"); }');
  await run("originalEnsure()");
  assert.equal(run("buildStatus().startup.mode"), "managed");
  assert.equal(run("buildStatus().startup.phase"), "ready");
  assert.equal(context.manager.endStartupPreview.mock.callCount(), 1);
  assert.equal(views[0].visible, true);
});

test("reconnecting to an existing process is not reported as a fresh Bot start", async t => {
  const { run, context } = shellFixture(t);
  let checks = 0;
  context.fetch = async () => ({ status: ++checks > 1 ? 204 : 503 });
  context.manager = {
    isRunning: () => true,
    getStatus: () => ({ managed: true, running: true, pid: 123, lastError: null }),
    getStartupPreview: () => ["prior launch"],
    endStartupPreview: () => {},
  };
  run('backend = manager; delay = async () => {}; detectionAttempted = false; resolveDetectedBackend = async () => { throw new Error("must not rediscover"); }');
  await run("originalEnsure()");
  assert.equal(run("buildStatus().startup.mode"), "connection");
  assert.equal(run("buildStatus().startup.lines.length"), 0);
});
