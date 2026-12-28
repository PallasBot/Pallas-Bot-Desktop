"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const test = require("node:test");
const { resolveConfig } = require("../lib/config.cjs");

function desktop(t, env = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-main-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const filename = require.resolve("../main.cjs");
  const load = createRequire(filename);
  const events = {};
  const app = {
    requestSingleInstanceLock: () => true, whenReady: () => new Promise(() => {}),
    on: (name, fn) => { events[name] = fn; }, quit: t.mock.fn(), setLoginItemSettings: t.mock.fn(),
  };
  const electron = { app, net: {}, Menu: { buildFromTemplate: items => items },
    dialog: { showOpenDialog: async () => ({ filePaths: [root] }) } };
  const config = resolveConfig({ argv: [], env: {}, userDataDir: root });
  const context = vm.createContext({
    __dirname: path.dirname(filename), process: { platform: "win32", env }, URL, AbortController, Headers, Response,
    setTimeout, clearTimeout, root, settings: config,
    require(id) {
      if (id === "electron") return electron;
      if (id === "./lib/first-run.cjs") return { ...load(id), checkSetupPort: async () => "pallas" };
      return load(id);
    },
  });
  const run = code => vm.runInContext(code, context);
  run(fs.readFileSync(filename, "utf8"));
  run("config = settings; ensureConsole = async () => {}");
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
