"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  PLAYWRIGHT_MIRROR_HOST,
  applyRenderConfigToBackend,
  detectRenderBrowser,
  findPlaywrightChromiumInDir,
  installPlaywrightChromium,
  readBackendRenderStatus,
  readTomlEnv,
  upsertTomlEnv,
} = require("../lib/render-browser.cjs");

function makeTemp(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("detectRenderBrowser prefers managed playwright, then Edge/Chrome, then legacy playwright cache", (t) => {
  const root = makeTemp(t, "render-detect-");
  const managed = path.join(root, "playwright");
  const legacyCacheExe = path.join(root, "local", "ms-playwright", "chromium-1140", "chrome-win", "chrome.exe");
  fs.mkdirSync(path.dirname(legacyCacheExe), { recursive: true });
  fs.writeFileSync(legacyCacheExe, "");
  const edgePath = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  const chromePath = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const winEnv = {
    LOCALAPPDATA: path.join(root, "local"),
    "ProgramFiles(x86)": "C:\\Program Files (x86)",
    ProgramFiles: "C:\\Program Files",
  };

  // System Edge wins over stale legacy ms-playwright cache to avoid Playwright revision mismatch
  const edgeHit = detectRenderBrowser({
    platform: "win32",
    env: winEnv,
    homeDir: root,
    playwrightDir: managed,
    exists: (p) => p === edgePath || p === chromePath || p === legacyCacheExe,
  });
  assert.equal(edgeHit.available, true);
  assert.equal(edgeHit.source, "edge");
  assert.equal(edgeHit.executablePath, edgePath);

  // Legacy cache is used via executablePath only when no system browser exists
  const legacyHit = detectRenderBrowser({
    platform: "win32",
    env: winEnv,
    homeDir: root,
    playwrightDir: managed,
    exists: (p) => p === legacyCacheExe,
  });
  assert.equal(legacyHit.available, true);
  assert.equal(legacyHit.source, "playwright-cache");
  assert.equal(legacyHit.executablePath, legacyCacheExe);

  // Chrome fallback when Edge missing
  const chromeHit = detectRenderBrowser({
    platform: "win32",
    env: winEnv,
    homeDir: root,
    playwrightDir: managed,
    exists: (p) => p === chromePath,
  });
  assert.equal(chromeHit.available, true);
  assert.equal(chromeHit.source, "chrome");
  assert.equal(chromeHit.executablePath, chromePath);

  // Managed playwright directory wins over system browser
  const pwExe = path.join(managed, "chromium-1200", "chrome-win", "chrome.exe");
  fs.mkdirSync(path.dirname(pwExe), { recursive: true });
  fs.writeFileSync(pwExe, "");
  const pwHit = detectRenderBrowser({
    platform: "win32",
    env: winEnv,
    homeDir: root,
    playwrightDir: managed,
    exists: (p) => p === pwExe || p === edgePath,
  });
  assert.equal(pwHit.available, true);
  assert.equal(pwHit.source, "playwright");
  assert.equal(pwHit.storagePath, managed);
  assert.equal(pwHit.executablePath, pwExe);

  // Nothing available
  const noneHit = detectRenderBrowser({
    platform: "win32",
    env: winEnv,
    homeDir: root,
    playwrightDir: path.join(root, "empty-pw"),
    exists: () => false,
  });
  assert.equal(noneHit.available, false);
  assert.equal(noneHit.source, "none");
});

test("findPlaywrightChromiumInDir picks latest full chromium revision over headless shell", (t) => {
  const base = makeTemp(t, "pw-dir-");
  const older = path.join(base, "chromium-1100", "chrome-linux", "chrome");
  const newer = path.join(base, "chromium-1250", "chrome-linux", "chrome");
  const shell = path.join(base, "chromium_headless_shell-1300", "chrome-headless-shell-linux64", "chrome-headless-shell");
  for (const file of [older, newer, shell]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "");
  }
  assert.equal(findPlaywrightChromiumInDir(base, { platform: "linux" }), newer);
});

test("upsertTomlEnv preserves comments, sections, CRLF, BOM, and escapes Windows backslashes", () => {
  const original = [
    "\uFEFF# header",
    "[bootstrap]",
    'host = "127.0.0.1"',
    "",
    "[env]",
    "# keep comment",
    'KEEP_KEY = "hello"',
    'RENDER_STORAGE_PATH = "C:\\\\old"',
    "",
    "[other]",
    'foo = "bar"',
    "",
  ].join("\r\n");

  const updated = upsertTomlEnv(
    original,
    {
      PALLAS_HELP_RENDERER: "html",
      RENDER_PLAYWRIGHT__EXECUTABLE_PATH: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      RENDER_PLAYWRIGHT__SKIP_BROWSER_INSTALL: "true",
    },
    ["RENDER_STORAGE_PATH"],
  );
  assert.ok(updated.startsWith("\uFEFF"));
  assert.ok(updated.includes("\r\n"));
  assert.ok(updated.includes("# keep comment"));
  assert.ok(updated.includes('[other]\r\nfoo = "bar"'));
  assert.ok(!updated.includes("RENDER_STORAGE_PATH"));

  const parsed = readTomlEnv(updated);
  assert.equal(parsed.KEEP_KEY, "hello");
  assert.equal(parsed.PALLAS_HELP_RENDERER, "html");
  assert.equal(parsed.RENDER_PLAYWRIGHT__EXECUTABLE_PATH, "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe");
  assert.equal(parsed.RENDER_PLAYWRIGHT__SKIP_BROWSER_INSTALL, "true");

  // Appends [env] cleanly when absent
  const withoutEnv = '[bootstrap]\nport = 8088\n';
  const appended = upsertTomlEnv(withoutEnv, { PALLAS_HELP_RENDERER: "pillow" });
  assert.match(appended, /\[env\]\nPALLAS_HELP_RENDERER = "pillow"\n$/);
});

test("applyRenderConfigToBackend syncs webui.json override and clears conflicting keys", (t) => {
  const backendDir = makeTemp(t, "render-cfg-");
  const configPath = path.join(backendDir, "config", "pallas.toml");
  const webuiPath = path.join(backendDir, "data", "pallas_config", "webui.json");
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.mkdirSync(path.dirname(webuiPath), { recursive: true });
  fs.writeFileSync(configPath, '[bootstrap]\nport = 8088\n', "utf8");
  fs.writeFileSync(webuiPath, JSON.stringify({ env: { PALLAS_HELP_RENDERER: "pillow", OTHER: "1" } }), "utf8");

  const fakeExe = path.join(backendDir, "msedge.exe");
  fs.writeFileSync(fakeExe, "");

  applyRenderConfigToBackend(backendDir, { mode: "executable", executablePath: fakeExe });
  const envAfterExe = readTomlEnv(fs.readFileSync(configPath, "utf8"));
  assert.equal(envAfterExe.PALLAS_HELP_RENDERER, "html");
  assert.equal(envAfterExe.RENDER_PLAYWRIGHT__EXECUTABLE_PATH, fakeExe);
  assert.equal(envAfterExe.RENDER_STORAGE_PATH, undefined);
  const webuiAfterExe = JSON.parse(fs.readFileSync(webuiPath, "utf8"));
  assert.equal(webuiAfterExe.env.PALLAS_HELP_RENDERER, "html");
  assert.equal(webuiAfterExe.env.OTHER, "1");

  const statusHtml = readBackendRenderStatus(backendDir, {
    platform: "win32",
    exists: (p) => p === fakeExe,
  });
  assert.equal(statusHtml.renderer, "html");
  assert.equal(statusHtml.configuredSource, "executable");
  assert.equal(statusHtml.ready, true);

  applyRenderConfigToBackend(backendDir, { mode: "pillow" });
  const envAfterPillow = readTomlEnv(fs.readFileSync(configPath, "utf8"));
  assert.equal(envAfterPillow.PALLAS_HELP_RENDERER, "pillow");
  assert.equal(envAfterPillow.RENDER_PLAYWRIGHT__EXECUTABLE_PATH, undefined);
  assert.equal(JSON.parse(fs.readFileSync(webuiPath, "utf8")).env.PALLAS_HELP_RENDERER, "pillow");
});

test("installPlaywrightChromium omits --with-deps and falls back from mirror to official host", async (t) => {
  const root = makeTemp(t, "pw-install-");
  const backendDir = path.join(root, "backend");
  const playwrightDir = path.join(root, "playwright");
  fs.mkdirSync(backendDir, { recursive: true });
  const calls = [];

  const result = await installPlaywrightChromium({
    uvPath: "uv.exe",
    backendDir,
    playwrightDir,
    platform: "win32",
    env: {},
    network: { proxyUrl: "http://127.0.0.1:7890" },
    buildNetworkEnv: (net, base) => ({ ...base, HTTPS_PROXY: net.proxyUrl }),
    runProcess: async (cmd, args, opts) => {
      calls.push({ cmd, args, env: { ...opts.env } });
      assert.equal(cmd, "uv.exe");
      assert.deepEqual(args, ["run", "python", "-m", "playwright", "install", "chromium"]);
      assert.ok(!args.includes("--with-deps"));
      assert.equal(opts.env.PLAYWRIGHT_BROWSERS_PATH, playwrightDir);
      assert.equal(opts.env.HTTPS_PROXY, "http://127.0.0.1:7890");
      if (calls.length === 1) {
        assert.equal(opts.env.PLAYWRIGHT_DOWNLOAD_HOST, PLAYWRIGHT_MIRROR_HOST);
        throw new Error("mirror timeout");
      }
      assert.equal(opts.env.PLAYWRIGHT_DOWNLOAD_HOST, undefined);
      const exe = path.join(playwrightDir, "chromium-1200", "chrome-win", "chrome.exe");
      fs.mkdirSync(path.dirname(exe), { recursive: true });
      fs.writeFileSync(exe, "");
      opts.onLine?.("Downloading Chromium 50%");
      return { code: 0, output: "" };
    },
  });

  assert.equal(calls.length, 2);
  assert.equal(result.storagePath, playwrightDir);
  assert.ok(result.executablePath.endsWith("chrome.exe"));
});
