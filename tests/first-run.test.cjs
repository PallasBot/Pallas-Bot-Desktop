"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { resolveConfig } = require("../lib/config.cjs");
const {
  canOfferSetup, installedWindows, isCurrentUserInstall, scrubSetupLog, setupStatus, trustedSetupSender, validateSetupChoice,
} = require("../lib/first-run.cjs");

test("setup only shipped to packaged, installed Windows", () => {
  const opts = { platform: "win32", packaged: true, env: {}, resourcesPath: "/fake", exists: (file) => path.basename(file) === "desktop-installed" };
  assert.equal(installedWindows(opts), true);
  assert.equal(installedWindows({ ...opts, platform: "linux" }), false);
  assert.equal(installedWindows({ ...opts, packaged: false }), false);
  assert.equal(installedWindows({ ...opts, exists: () => false }), false);
  assert.equal(installedWindows({ ...opts, env: { PORTABLE_EXECUTABLE_FILE: "portable.exe" } }), false);
});

test("silent updates require a current-user installer marker", t => {
  const fs = require("node:fs");
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "pallas-scope-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(isCurrentUserInstall(dir), false);
  for (const scope of ["", "all", "CurrentUser"]) {
    fs.writeFileSync(path.join(dir, "desktop-installed"), scope);
    assert.equal(isCurrentUserInstall(dir), scope === "CurrentUser");
  }
});

test("healthy, existing, external, manually configured and portable backends skip setup", () => {
  const opts = { installed: true, config: resolveConfig({ argv: [], env: {} }), connected: false, detected: false };
  assert.equal(canOfferSetup(opts), true);
  for (const override of [{ installed: false }, { connected: true }, { detected: true }]) {
    assert.equal(canOfferSetup({ ...opts, ...override }), false);
  }
  for (const override of [{ consoleUrl: "https://bot.example/pallas/" }, { backendCwd: "/custom" },
    { backendCommand: "uv" }, { localBackendOverride: true }]) {
    assert.equal(canOfferSetup({ ...opts, config: { ...opts.config, ...override } }), false);
  }
});

test("setup IPC requires exact local file URL, owning contents, and top-level frame", () => {
  const loadingUrl = "file:///app.asar/loading.html";
  const mainFrame = { url: loadingUrl };
  const contents = { mainFrame };
  assert.equal(trustedSetupSender({ sender: contents, senderFrame: mainFrame }, contents, loadingUrl), true);
  assert.equal(trustedSetupSender({ sender: {}, senderFrame: mainFrame }, contents, loadingUrl), false);
  assert.equal(trustedSetupSender({ sender: contents, senderFrame: { url: loadingUrl } }, contents, loadingUrl), false);
  for (const url of ["https://example.test/loading.html", "file:///other/loading.html", loadingUrl + "#x"]) {
    mainFrame.url = url;
    assert.equal(trustedSetupSender({ sender: contents, senderFrame: mainFrame }, contents, loadingUrl), false);
  }
});

test("DB validation chooses engine ports, rejects malformed data, and masks secrets", () => {
  assert.deepEqual(validateSetupChoice({ backend: "sqlite", password: 7 }), { backend: "sqlite" });
  const password = ' p"äss ';
  const valid = { backend: "postgresql", host: "[::1]", user: "pallas", name: "db", password };
  assert.deepEqual(validateSetupChoice(valid), { ...valid, host: "::1", port: 5432 });
  assert.equal(validateSetupChoice({ ...valid, backend: "mongodb" }).port, 27017);
  for (const overrides of [{ backend: "other" }, { host: "https://db.test/" }, { host: "host:5432" },
    { port: 65536 }, { port: "0x15" }, { name: "" }, { user: "" }, { password: "\u0000" }, { password: "\uD800" }]) {
    assert.throws(() => validateSetupChoice({ ...valid, ...overrides }));
  }
  assert.equal(scrubSetupLog(`${password} ${encodeURIComponent(password)} ${JSON.stringify(password).slice(1,-1)}`, valid),
    "[已隐藏] [已隐藏] [已隐藏]");
});

test("setup reports the failed step and only exposes known, actionable errors", () => {
  const sync = setupStatus("error", "dependencies", true, "EACCES");
  assert.equal(sync.step, "dependencies");
  assert.equal(sync.reuseConfig, true);
  assert.match(sync.error, /Python/);
  assert.doesNotMatch(sync.error, /EACCES/);
  assert.match(setupStatus("error", "backend", false, "BACKEND_DIR_OCCUPIED").error, /未覆盖/);
  assert.match(setupStatus("error", "backend", false, "SQLITE_UNSUPPORTED").error, /PostgreSQL/);
  assert.equal(setupStatus("running", "backend", false).error, undefined);
});

const { validateNetworkOptions, validateSetupOptions, checkSetupPort } = require("../lib/first-run.cjs");

test("setup validates mirrors, proxy credentials and progress", () => {
  const network = validateNetworkOptions({ mirrorPreset: "tuna", proxyUrl: "http://u:p%40ss@localhost:7890" });
  assert.match(network.pypiIndex, /tuna/);
  assert.match(validateNetworkOptions({ mirrorPreset: "aliyun" }).pypiIndex, /aliyun/);
  assert.equal(scrubSetupLog("p@ss p%40ss", {}, network), "[已隐藏] [已隐藏]");
  for (const input of [{ mirrorPreset: "custom" }, { githubMirror: "http://example.com" },
    { proxyUrl: "socks://localhost" }, { proxyUrl: "https://example.com/path" }, { githubMirror: "https://a:b@example.com" }]) {
    assert.throws(() => validateNetworkOptions(input));
  }
  assert.deepEqual(setupStatus("running", "uv", false, null, { percent: 120, detail: " ok " }).progress,
    { percent: 100, detail: "ok" });
  assert.match(setupStatus("error", "uv", false, "SETUP_CANCELLED").error, /已取消/);
});

test("setup validates admin QQ, console port and directory independently of DB port", () => {
  assert.deepEqual(validateSetupOptions({}).superusers, []);
  assert.equal(validateSetupOptions({}).consolePort, 8088);
  for (const superusers of ["12345, 67890\n12345", ["12345", "67890", "12345"]]) {
    const options = validateSetupOptions({ superusers, consolePort: "8089", backendDir: "/custom" });
    assert.deepEqual(options.superusers, ["12345", "67890"]);
    assert.equal(options.consolePort, 8089);
    assert.equal(options.backendDir, "/custom");
  }
  for (const input of [{ superusers: "1234" }, { superusers: "12345x" }, { superusers: [12345] },
    { superusers: "1234567890123456" }, { consolePort: 65536 }, { consolePort: "1e4" },
    { consolePort: 0 }, { backendDir: " " }, { backendDir: "a\nb" }]) {
    assert.throws(() => validateSetupOptions(input));
  }
});

test("setup port distinguishes a free port, unrelated HTTP and Pallas health", async (t) => {
  let payload = { ok: true };
  const server = require("node:http").createServer((req, res) => {
    assert.equal(req.url, "/pallas/api/health");
    res.end(JSON.stringify(payload));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address();
  assert.equal(await checkSetupPort(port), "occupied");
  payload.pallas_bot = "4.8.2";
  assert.equal(await checkSetupPort(port), "pallas");
  await new Promise(resolve => server.close(resolve));
  assert.equal(await checkSetupPort(port), "free");
});

test("setup directory rejects application overlap and unrelated files, reads only bootstrap port", t => {
  const fs = require("node:fs");
  const { validateBackendDir, existingConsolePort } = require("../lib/first-run.cjs");
  const { inspectExistingBackend } = require("../installer/bootstrap.cjs");
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "setup-dir-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, "app");
  const backend = path.join(root, "backend");
  fs.mkdirSync(app);
  const validate = dir => validateBackendDir(dir, app, inspectExistingBackend);
  assert.throws(() => validate(app), /重叠/);
  assert.throws(() => validate(path.join(app, "bot")), /重叠/);
  assert.equal(validate(backend), path.join(fs.realpathSync(root), "backend"));
  fs.mkdirSync(backend);
  fs.writeFileSync(path.join(backend, "other"), "user data");
  assert.throws(() => validate(backend), /其他文件/);
  fs.mkdirSync(path.join(backend, "pallas"));
  fs.writeFileSync(path.join(backend, "pyproject.toml"), "");
  assert.equal(validate(backend), fs.realpathSync(backend));
  assert.equal(existingConsolePort(backend), null);
  fs.mkdirSync(path.join(backend, "config"));
  const config = path.join(backend, "config", "pallas.toml");
  fs.writeFileSync(config, "[bootstrap]\r\nport = 9090 # console\r\n[bootstrap.postgres]\r\nport = 5432\r\n");
  assert.equal(existingConsolePort(backend), 9090);
  fs.writeFileSync(config, "[bootstrap]\n[bootstrap.postgres]\nport = 5432\n");
  assert.equal(existingConsolePort(backend), 8088);
});

test("non-HTTP listeners are occupied", async t => {
  const server = require("node:net").createServer(socket => socket.end("not HTTP"));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  assert.equal(await checkSetupPort(server.address().port), "occupied");
});

test("existing port respects TOML syntax, dotenv and WebUI overrides", t => {
  const fs = require("node:fs");
  const { existingConsolePort } = require("../lib/first-run.cjs");
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "console-port-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "config"));
  const config = path.join(root, "config", "pallas.toml");
  fs.writeFileSync(config, "[bootstrap]\nport = 9_090");
  assert.equal(existingConsolePort(root), 9090);
  fs.writeFileSync(config, "bootstrap.port = 9091\n[postgres]\nport = 5432");
  assert.equal(existingConsolePort(root), 9091);
  fs.writeFileSync(path.join(root, ".env"), 'PORT="9092" # override');
  assert.equal(existingConsolePort(root), 9092);
  fs.mkdirSync(path.join(root, "data"));
  fs.writeFileSync(path.join(root, "data", "webui.json"), '{"port":9093}');
  assert.equal(existingConsolePort(root), 9093);
  fs.writeFileSync(path.join(root, "config", "webui.json"), '{"port":9094}');
  assert.equal(existingConsolePort(root), 9094);
  fs.mkdirSync(path.join(root, "data", "pallas_config"));
  fs.writeFileSync(path.join(root, "data", "pallas_config", "webui.json"), '{"env":{"PORT":"9095"}}');
  assert.equal(existingConsolePort(root), 9095);
});

test("browser forbidden console ports are rejected", () => {
  const { validateConsolePort } = require("../lib/first-run.cjs");
  for (const port of [22, 6000, "6667", 6679, 10080]) assert.throws(() => validateConsolePort(port), /浏览器安全策略/);
  for (const port of [8088, 9090]) assert.equal(validateConsolePort(port), port);
});

test("proxy username and password are scrubbed in raw and decoded form", () => {
  const network = { proxyUrl: "http://alice%40org:p%40ss@localhost" };
  assert.equal(scrubSetupLog("alice%40org alice@org p%40ss p@ss", null, network), Array(4).fill("[已隐藏]").join(" "));
});

test("Windows rejects overly long backend paths, accepts socks5 proxy, and tolerates quoted or bad legacy ports", t => {
  const fs = require("node:fs");
  const { validateBackendDir, existingConsolePort } = require("../lib/first-run.cjs");
  const { inspectExistingBackend } = require("../installer/bootstrap.cjs");
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "win-edge-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, "app");
  fs.mkdirSync(app);
  const longDir = path.join(root, "a".repeat(60), "b".repeat(60));
  assert.throws(() => validateBackendDir(longDir, app, inspectExistingBackend, { platform: "win32" }), /路径过长/);
  assert.equal(validateNetworkOptions({ proxyUrl: "socks5://127.0.0.1:7890" }).proxyUrl, "socks5://127.0.0.1:7890");
  assert.equal(validateNetworkOptions({ githubToken: "ghp_test123" }).githubToken, "ghp_test123");
  assert.throws(() => validateNetworkOptions({ githubToken: "bad token" }));
  assert.equal(scrubSetupLog("token ghp_test123", null, { githubToken: "ghp_test123" }), "token [已隐藏]");

  fs.mkdirSync(path.join(root, "config"));
  fs.writeFileSync(path.join(root, "config", "pallas.toml"), '[bootstrap]\nport = "9096"\n');
  fs.writeFileSync(path.join(root, ".env"), "PORT=invalid\n");
  assert.equal(existingConsolePort(root), 9096);
});
