"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  detectBackendInstallation,
  detectBackendInstallAsync,
  isPallasBotDir,
  manifestPathsFor,
  readWindowsRegistryInstallDirAsync,
} = require("../lib/detect.cjs");

function makeInstallDir(root, name) {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, "pallas"), { recursive: true });
  fs.writeFileSync(path.join(dir, "pyproject.toml"), "[project]\nname = \"pallas-bot\"\n");
  return dir;
}

test("async Windows detection queries the registry only after settings, env and manifests", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pallas-detect-async-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const explicitCwd = makeInstallDir(root, "settings");
  const envDir = makeInstallDir(root, "env");
  const manifestDir = makeInstallDir(root, "manifest");
  const registryDir = makeInstallDir(root, "registry");
  const appDir = makeInstallDir(root, "app");
  const manifestFile = path.join(root, "install.json");
  fs.writeFileSync(manifestFile, JSON.stringify({ installDir: manifestDir, command: "uv" }));
  const readRegistryAsync = t.mock.fn(async () => registryDir);
  const options = {
    platform: "win32", env: {}, homeDir: root, appDir, manifestPaths: [manifestFile], readRegistryAsync,
  };
  const customEnv = { PALLAS_BOT_HOME: envDir };
  assert.equal((await detectBackendInstallAsync({ ...options, explicitCwd, env: customEnv })).source, "settings");
  assert.equal((await detectBackendInstallAsync({ ...options, env: customEnv })).source, "env");
  assert.equal((await detectBackendInstallAsync(options)).backendCommand, "uv");
  assert.equal(readRegistryAsync.mock.callCount(), 0);
  const withoutManifest = { ...options, manifestPaths: [] };
  assert.deepEqual(await detectBackendInstallAsync(withoutManifest), {
    source: "registry", backendDir: registryDir, backendCommand: "", backendArgs: [],
  });
  assert.equal(readRegistryAsync.mock.callCount(), 1);
  assert.equal((await detectBackendInstallAsync({ ...withoutManifest, platform: "linux" })).source, "app-dir");
  assert.equal(await readWindowsRegistryInstallDirAsync({ platform: "linux", readRegistryAsync }), "");
  assert.equal(readRegistryAsync.mock.callCount(), 1);
});

test("async registry lookup uses timed execFile queries in value order", async (t) => {
  const exec = t.mock.method(childProcess, "execFile", (file, args, options, callback) => {
    assert.equal(file, "reg");
    assert.equal(options.timeout, 1500);
    assert.equal(options.windowsHide, true);
    setImmediate(() => {
      if (args[3] === "InstallDir") callback(new Error("value missing"));
      else callback(null, "    BackendDir    REG_SZ    C:\\Pallas Bot\r\n");
    });
    return {};
  });
  assert.equal(await readWindowsRegistryInstallDirAsync({ platform: "linux" }), "");
  assert.equal(exec.mock.callCount(), 0);
  assert.equal(await readWindowsRegistryInstallDirAsync({ platform: "win32" }), "C:\\Pallas Bot");
  assert.deepEqual(exec.mock.calls.map(call => call.arguments[1]), [
    ["query", "HKCU\\Software\\PallasBot", "/v", "InstallDir"],
    ["query", "HKCU\\Software\\PallasBot", "/v", "BackendDir"],
  ]);
});

test("validates Pallas-Bot installation markers", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pallas-detect-"));
  try {
    const good = makeInstallDir(root, "good");
    const empty = path.join(root, "empty");
    fs.mkdirSync(empty);
    assert.equal(isPallasBotDir(good), true);
    assert.equal(isPallasBotDir(empty), false);
    assert.equal(isPallasBotDir(path.join(root, "missing")), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("prefers settings, then env, then manifests, then common directories", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pallas-detect-"));
  try {
    const settingsDir = makeInstallDir(root, "from-settings");
    const envDir = makeInstallDir(root, "from-env");
    const manifestDir = makeInstallDir(root, "from-manifest");
    const home = path.join(root, "home");
    const manifestFile = path.join(home, ".config", "pallas-bot", "install.json");
    fs.mkdirSync(path.dirname(manifestFile), { recursive: true });
    fs.writeFileSync(
      manifestFile,
      JSON.stringify({
        installDir: path.relative(path.dirname(manifestFile), manifestDir),
        command: "uv",
        args: ["run", "pallas", "daemon"],
      }),
    );

    const fromSettings = detectBackendInstallation({
      platform: "linux",
      env: {},
      homeDir: home,
      explicitCwd: settingsDir,
    });
    assert.equal(fromSettings.source, "settings");
    assert.equal(fromSettings.backendDir, path.resolve(settingsDir));

    const fromEnv = detectBackendInstallation({
      platform: "linux",
      env: { PALLAS_BOT_HOME: envDir },
      homeDir: home,
      explicitCwd: "",
    });
    assert.equal(fromEnv.source, "env");
    assert.equal(fromEnv.backendDir, path.resolve(envDir));

    const fromManifest = detectBackendInstallation({
      platform: "linux",
      env: {},
      homeDir: home,
      explicitCwd: "",
    });
    assert.equal(fromManifest.source.startsWith("manifest:"), true);
    assert.equal(fromManifest.backendDir, path.resolve(manifestDir));
    assert.equal(fromManifest.backendCommand, "uv");
    assert.deepEqual(fromManifest.backendArgs, ["run", "pallas", "daemon"]);

    const commonDir = makeInstallDir(root, "Pallas-Bot");
    const fromCommon = detectBackendInstallation({
      platform: "linux",
      env: {},
      homeDir: path.dirname(commonDir),
      explicitCwd: "",
      manifestPaths: [],
    });
    assert.equal(fromCommon.source, "common");
    assert.equal(fromCommon.backendDir, path.resolve(commonDir));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("builds platform manifest search paths", () => {
  const linuxPaths = manifestPathsFor({
    platform: "linux",
    env: {},
    homeDir: "/home/tester",
  });
  assert.ok(linuxPaths.includes("/home/tester/.config/pallas-bot/install.json"));

  const winPaths = manifestPathsFor({
    platform: "win32",
    env: { LOCALAPPDATA: "C:\\Users\\tester\\AppData\\Local" },
    homeDir: "C:\\Users\\tester",
  });
  assert.ok(winPaths.some((item) => item.endsWith(path.join("PallasBot", "install.json"))));
});

test("uses registry candidate on Windows after manifests", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pallas-detect-"));
  try {
    const registryDir = makeInstallDir(root, "from-registry");
    const found = detectBackendInstallation({
      platform: "win32",
      env: {},
      homeDir: path.join(root, "home"),
      manifestPaths: [],
      readRegistry: () => registryDir,
    });
    assert.equal(found.source, "registry");
    assert.equal(found.backendDir, path.resolve(registryDir));

    const appDir = makeInstallDir(root, "co-located");
    const fromApp = detectBackendInstallation({
      platform: "win32",
      env: {},
      homeDir: path.join(root, "home"),
      appDir,
      manifestPaths: [],
      readRegistry: () => "",
    });
    assert.equal(fromApp.source, "app-dir");
    assert.equal(fromApp.backendDir, path.resolve(appDir));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
