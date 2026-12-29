"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PLAYWRIGHT_MIRROR_HOST = "https://registry.npmmirror.com/-/binary/playwright";

function defaultPlaywrightDir({ platform = process.platform, env = process.env, homeDir = os.homedir() } = {}) {
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA || path.join(homeDir, "AppData", "Local");
    return path.join(localAppData, "PallasBot", "playwright");
  }
  if (platform === "darwin") {
    return path.join(homeDir, "Library", "Application Support", "PallasBot", "playwright");
  }
  const dataHome = env.XDG_DATA_HOME || path.join(homeDir, ".local", "share");
  return path.join(dataHome, "PallasBot", "playwright");
}

function defaultExists(filePath) {
  try {
    return Boolean(filePath) && fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function playwrightExecutableCandidates(dirPath, platform = process.platform) {
  if (platform === "win32") {
    return [
      path.join(dirPath, "chrome-win", "chrome.exe"),
      path.join(dirPath, "chrome-win64", "chrome.exe"),
      path.join(dirPath, "chrome-headless-shell-win64", "chrome-headless-shell.exe"),
      path.join(dirPath, "chrome-headless-shell-win32", "chrome-headless-shell.exe"),
      path.join(dirPath, "chrome-headless-shell", "headless_shell.exe"),
    ];
  }
  if (platform === "darwin") {
    return [
      path.join(dirPath, "chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
      path.join(dirPath, "chrome-mac-x64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
      path.join(dirPath, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
      path.join(dirPath, "chrome-headless-shell-mac-arm64", "chrome-headless-shell"),
      path.join(dirPath, "chrome-headless-shell-mac-x64", "chrome-headless-shell"),
    ];
  }
  return [
    path.join(dirPath, "chrome-linux", "chrome"),
    path.join(dirPath, "chrome-linux64", "chrome"),
    path.join(dirPath, "chrome-headless-shell-linux64", "chrome-headless-shell"),
    path.join(dirPath, "chrome-linux", "headless_shell"),
  ];
}

function parseRevisionNumber(name) {
  const match = /-(\d+)$/.exec(name);
  return match ? Number(match[1]) : 0;
}

function findPlaywrightChromiumInDir(baseDir, { platform = process.platform, exists = defaultExists } = {}) {
  if (!baseDir) return "";
  let entries;
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true });
  } catch {
    return "";
  }
  const dirs = entries
    .filter((entry) => entry.isDirectory() && /^(?:chromium|chromium_headless_shell)-/i.test(entry.name))
    .sort((a, b) => {
      const aFull = /^chromium-/i.test(a.name) ? 1 : 0;
      const bFull = /^chromium-/i.test(b.name) ? 1 : 0;
      if (aFull !== bFull) return bFull - aFull;
      return parseRevisionNumber(b.name) - parseRevisionNumber(a.name);
    });
  for (const entry of dirs) {
    const dirPath = path.join(baseDir, entry.name);
    for (const candidate of playwrightExecutableCandidates(dirPath, platform)) {
      if (exists(candidate)) return candidate;
    }
  }
  return "";
}

function existingPlaywrightCacheDirs({ platform = process.platform, env = process.env, homeDir = os.homedir(), playwrightDir } = {}) {
  const primary = playwrightDir || defaultPlaywrightDir({ platform, env, homeDir });
  const list = [{ dir: primary, source: "playwright", label: "桌面端内置 Chromium" }];
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA || path.join(homeDir, "AppData", "Local");
    list.push(
      { dir: path.join(localAppData, "nonebot2", "nonebot_plugin_htmlrender"), source: "playwright-cache", label: "本机 Playwright Chromium" },
      { dir: path.join(localAppData, "ms-playwright"), source: "playwright-cache", label: "本机 Playwright Chromium" },
    );
  } else if (platform === "darwin") {
    list.push(
      { dir: path.join(homeDir, "Library", "Application Support", "nonebot2", "nonebot_plugin_htmlrender"), source: "playwright-cache", label: "本机 Playwright Chromium" },
      { dir: path.join(homeDir, "Library", "Caches", "ms-playwright"), source: "playwright-cache", label: "本机 Playwright Chromium" },
    );
  } else {
    const dataHome = env.XDG_DATA_HOME || path.join(homeDir, ".local", "share");
    list.push(
      { dir: path.join(dataHome, "nonebot2", "nonebot_plugin_htmlrender"), source: "playwright-cache", label: "本机 Playwright Chromium" },
      { dir: path.join(homeDir, ".cache", "ms-playwright"), source: "playwright-cache", label: "本机 Playwright Chromium" },
    );
  }
  const seen = new Set();
  return list.filter((item) => {
    const key = platform === "win32" ? path.resolve(item.dir).toLowerCase() : path.resolve(item.dir);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function systemBrowserCandidates({ platform = process.platform, env = process.env } = {}) {
  if (platform === "win32") {
    const pf86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const pf = env.ProgramFiles || env.PROGRAMFILES || "C:\\Program Files";
    const localAppData = env.LOCALAPPDATA || "";
    const edgePaths = [
      path.win32.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
      path.win32.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
      ...(localAppData ? [path.win32.join(localAppData, "Microsoft", "Edge", "Application", "msedge.exe")] : []),
    ];
    const chromePaths = [
      path.win32.join(pf, "Google", "Chrome", "Application", "chrome.exe"),
      path.win32.join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
      ...(localAppData ? [path.win32.join(localAppData, "Google", "Chrome", "Application", "chrome.exe")] : []),
    ];
    return [
      ...edgePaths.map((executablePath) => ({ source: "edge", label: "Microsoft Edge", executablePath })),
      ...chromePaths.map((executablePath) => ({ source: "chrome", label: "Google Chrome", executablePath })),
    ];
  }
  if (platform === "darwin") {
    return [
      { source: "edge", label: "Microsoft Edge", executablePath: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" },
      { source: "chrome", label: "Google Chrome", executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" },
      { source: "chromium", label: "Chromium", executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium" },
    ];
  }
  return [
    { source: "edge", label: "Microsoft Edge", executablePath: "/usr/bin/microsoft-edge" },
    { source: "chrome", label: "Google Chrome", executablePath: "/usr/bin/google-chrome" },
    { source: "chromium", label: "Chromium", executablePath: "/usr/bin/chromium" },
    { source: "chromium", label: "Chromium", executablePath: "/usr/bin/chromium-browser" },
  ];
}

function detectSystemBrowser({ platform = process.platform, env = process.env, exists = defaultExists } = {}) {
  for (const candidate of systemBrowserCandidates({ platform, env })) {
    if (exists(candidate.executablePath)) return candidate;
  }
  return null;
}

function detectRenderBrowser({
  platform = process.platform,
  env = process.env,
  homeDir = os.homedir(),
  playwrightDir,
  exists = defaultExists,
  findPlaywright = findPlaywrightChromiumInDir,
} = {}) {
  const managedDir = playwrightDir || defaultPlaywrightDir({ platform, env, homeDir });
  const managedExe = findPlaywright(managedDir, { platform, exists });
  if (managedExe) {
    return {
      available: true,
      source: "playwright",
      label: "桌面端内置 Chromium",
      executablePath: managedExe,
      storagePath: managedDir,
    };
  }
  const sys = detectSystemBrowser({ platform, env, exists });
  if (sys) {
    return {
      available: true,
      source: sys.source,
      label: sys.label,
      executablePath: sys.executablePath,
      storagePath: managedDir,
    };
  }
  for (const entry of existingPlaywrightCacheDirs({ platform, env, homeDir, playwrightDir: managedDir })) {
    if (entry.source === "playwright") continue;
    const executablePath = findPlaywright(entry.dir, { platform, exists });
    if (executablePath) {
      return {
        available: true,
        source: entry.source,
        label: entry.label,
        executablePath,
        storagePath: entry.dir,
      };
    }
  }
  return {
    available: false,
    source: "none",
    label: "独立 Chromium",
    executablePath: "",
    storagePath: managedDir,
  };
}

function parseTomlStringValue(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return "";
  if (trimmed.startsWith('"')) {
    let escaped = false;
    for (let i = 1; i < trimmed.length; i += 1) {
      const ch = trimmed[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        try {
          return JSON.parse(trimmed.slice(0, i + 1));
        } catch {
          return trimmed.slice(1, i);
        }
      }
    }
  }
  if (trimmed.startsWith("'")) {
    const end = trimmed.indexOf("'", 1);
    if (end >= 0) return trimmed.slice(1, end);
  }
  return trimmed.split(/\s+#/)[0].trim();
}

function findEnvSectionBounds(lines) {
  let start = -1;
  let end = lines.length;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*\[env\]\s*(?:#.*)?$/.test(line)) {
      start = i;
      for (let j = i + 1; j < lines.length; j += 1) {
        if (/^\s*\[[^\]]+\]\s*(?:#.*)?$/.test(lines[j])) {
          end = j;
          break;
        }
      }
      break;
    }
  }
  return { start, end };
}

function readTomlEnv(tomlText) {
  const clean = String(tomlText || "").replace(/^\uFEFF/, "");
  const lines = clean.split(/\r?\n/);
  const { start, end } = findEnvSectionBounds(lines);
  if (start < 0) return {};
  const result = {};
  for (let i = start + 1; i < end; i += 1) {
    const line = lines[i];
    if (/^\s*(?:#|$)/.test(line)) continue;
    const match = /^\s*([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(line);
    if (!match) continue;
    result[match[1]] = parseTomlStringValue(match[2]);
  }
  return result;
}

function upsertTomlEnv(tomlText, updates = {}, removals = []) {
  const raw = String(tomlText ?? "");
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
  const body = bom ? raw.slice(1) : raw;
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const trailingNewline = body.length === 0 || body.endsWith("\n");
  const lines = body ? body.replace(/\r?\n$/, "").split(/\r?\n/) : [];

  const updateEntries = Object.entries(updates).filter(([, value]) => value !== undefined && value !== null);
  const updateMap = new Map(updateEntries.map(([k, v]) => [k, `${k} = ${JSON.stringify(String(v))}`]));
  const removeSet = new Set(removals);

  const { start, end } = findEnvSectionBounds(lines);
  if (start < 0) {
    if (updateMap.size === 0) return raw;
    if (lines.length > 0 && lines[lines.length - 1].trim() !== "") lines.push("");
    lines.push("[env]");
    for (const line of updateMap.values()) lines.push(line);
    return `${bom}${lines.join(eol)}${trailingNewline ? eol : ""}`;
  }

  const seen = new Set();
  const nextSection = [];
  for (let i = start + 1; i < end; i += 1) {
    const line = lines[i];
    const match = /^\s*([A-Za-z0-9_.-]+)\s*=/.exec(line);
    if (match) {
      const key = match[1];
      if (removeSet.has(key) && !updateMap.has(key)) continue;
      if (updateMap.has(key)) {
        if (!seen.has(key)) {
          nextSection.push(updateMap.get(key));
          seen.add(key);
        }
        continue;
      }
    }
    nextSection.push(line);
  }
  let insertAt = nextSection.length;
  while (insertAt > 0 && nextSection[insertAt - 1].trim() === "") insertAt -= 1;
  const appended = [];
  for (const [key, formatted] of updateMap.entries()) {
    if (!seen.has(key)) appended.push(formatted);
  }
  nextSection.splice(insertAt, 0, ...appended);

  const merged = [...lines.slice(0, start + 1), ...nextSection, ...lines.slice(end)];
  return `${bom}${merged.join(eol)}${trailingNewline ? eol : ""}`;
}

function atomicWriteUtf8(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, content, "utf8");
  try {
    fs.renameSync(tmp, filePath);
  } catch {
    fs.copyFileSync(tmp, filePath);
    fs.rmSync(tmp, { force: true });
  }
}

function readWebuiRendererOverride(backendDir) {
  if (!backendDir) return "";
  const file = path.join(backendDir, "data", "pallas_config", "webui.json");
  if (!fs.existsSync(file)) return "";
  try {
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    const value = doc?.env?.PALLAS_HELP_RENDERER ?? doc?.env?.pallas_help_renderer;
    return typeof value === "string" ? value.trim().toLowerCase() : "";
  } catch {
    return "";
  }
}

function syncWebuiRendererOverride(backendDir, renderer) {
  if (!backendDir || !renderer) return;
  const file = path.join(backendDir, "data", "pallas_config", "webui.json");
  if (!fs.existsSync(file)) return;
  try {
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) return;
    if (!doc.env || typeof doc.env !== "object" || Array.isArray(doc.env)) return;
    let changed = false;
    for (const key of Object.keys(doc.env)) {
      if (key.toUpperCase() === "PALLAS_HELP_RENDERER" && String(doc.env[key]).trim().toLowerCase() !== renderer) {
        doc.env[key] = renderer;
        changed = true;
      }
    }
    if (changed) {
      atomicWriteUtf8(file, `${JSON.stringify(doc, null, 2)}\n`);
    }
  } catch {
    /* ignore malformed webui.json */
  }
}

function buildRenderEnvChanges({ mode, executablePath = "", storagePath = "" }) {
  if (mode === "pillow") {
    return {
      updates: {
        PALLAS_HELP_RENDERER: "pillow",
        RENDER_PLAYWRIGHT__SKIP_BROWSER_INSTALL: "true",
      },
      removals: [
        "RENDER_PLAYWRIGHT__EXECUTABLE_PATH",
        "RENDER_STORAGE_PATH",
      ],
    };
  }
  if (mode === "executable") {
    if (!executablePath) throw new Error("缺少浏览器可执行文件路径");
    return {
      updates: {
        PALLAS_HELP_RENDERER: "html",
        RENDER_PLAYWRIGHT__EXECUTABLE_PATH: executablePath,
        RENDER_PLAYWRIGHT__SKIP_BROWSER_INSTALL: "true",
      },
      removals: ["RENDER_STORAGE_PATH"],
    };
  }
  if (mode === "storage") {
    if (!storagePath) throw new Error("缺少浏览器存储目录");
    return {
      updates: {
        PALLAS_HELP_RENDERER: "html",
        RENDER_STORAGE_PATH: storagePath,
        RENDER_PLAYWRIGHT__SKIP_BROWSER_INSTALL: "true",
      },
      removals: ["RENDER_PLAYWRIGHT__EXECUTABLE_PATH"],
    };
  }
  throw new Error(`未知的渲染模式：${mode}`);
}

function applyRenderConfigToBackend(backendDir, config) {
  if (!backendDir) throw new Error("缺少后端目录");
  const configPath = path.join(backendDir, "config", "pallas.toml");
  const existing = fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf8") : "";
  const { updates, removals } = buildRenderEnvChanges(config);
  const next = upsertTomlEnv(existing, updates, removals);
  atomicWriteUtf8(configPath, next);
  syncWebuiRendererOverride(backendDir, updates.PALLAS_HELP_RENDERER);
  return { configPath, updates, removals };
}

function readBackendRenderStatus(backendDir, detectOptions = {}) {
  const detectFn = detectOptions.detectBrowser || detectRenderBrowser;
  const detected = detectFn(detectOptions);
  const exists = detectOptions.exists || defaultExists;
  const platform = detectOptions.platform || process.platform;
  const findPlaywright = detectOptions.findPlaywright || findPlaywrightChromiumInDir;

  let tomlEnv = {};
  if (backendDir) {
    const configPath = path.join(backendDir, "config", "pallas.toml");
    try {
      if (fs.existsSync(configPath)) tomlEnv = readTomlEnv(fs.readFileSync(configPath, "utf8"));
    } catch {
      tomlEnv = {};
    }
  }
  const webuiRenderer = readWebuiRendererOverride(backendDir);
  const rawRenderer = (webuiRenderer || tomlEnv.PALLAS_HELP_RENDERER || "html").trim().toLowerCase();
  const renderer = rawRenderer === "pillow" ? "pillow" : "html";
  const configuredExecutablePath = String(tomlEnv.RENDER_PLAYWRIGHT__EXECUTABLE_PATH || "").trim();
  const configuredStoragePath = String(tomlEnv.RENDER_STORAGE_PATH || "").trim();
  const configuredExecutableValid = Boolean(configuredExecutablePath && exists(configuredExecutablePath));
  const configuredStorageValid = Boolean(
    configuredStoragePath && findPlaywright(configuredStoragePath, { platform, exists }),
  );

  let configuredSource = "auto";
  if (renderer === "pillow") configuredSource = "pillow";
  else if (configuredExecutablePath) configuredSource = "executable";
  else if (configuredStoragePath) configuredSource = "storage";

  const ready = renderer === "pillow"
    ? true
    : configuredSource === "executable"
      ? configuredExecutableValid
      : configuredSource === "storage"
        ? configuredStorageValid
        : detected.source === "playwright" || detected.source === "playwright-cache";

  return {
    renderer,
    configuredSource,
    configuredExecutablePath,
    configuredExecutableValid,
    configuredStoragePath,
    configuredStorageValid,
    ready,
    detected,
  };
}

async function installPlaywrightChromium({
  uvPath,
  backendDir,
  playwrightDir,
  platform = process.platform,
  env = process.env,
  network = {},
  signal,
  log = () => {},
  onProgress,
  runProcess,
  buildNetworkEnv,
  findPlaywright = findPlaywrightChromiumInDir,
  exists = defaultExists,
} = {}) {
  if (!uvPath) throw new Error("未找到 uv 可执行文件");
  if (!backendDir) throw new Error("缺少后端目录");
  if (!runProcess) throw new Error("缺少进程执行器");
  const targetDir = playwrightDir || defaultPlaywrightDir({ platform, env });
  fs.mkdirSync(targetDir, { recursive: true });

  const baseEnv = buildNetworkEnv ? buildNetworkEnv(network, env) : { ...env };
  baseEnv.PLAYWRIGHT_BROWSERS_PATH = targetDir;
  const customHost = String(baseEnv.PLAYWRIGHT_DOWNLOAD_HOST || "").trim();
  const attempts = customHost
    ? [{ label: "自定义镜像源", downloadHost: customHost }]
    : [
        { label: "国内镜像源", downloadHost: PLAYWRIGHT_MIRROR_HOST },
        { label: "官方源", downloadHost: "" },
      ];

  let lastError;
  for (let i = 0; i < attempts.length; i += 1) {
    const attempt = attempts[i];
    const runEnv = { ...baseEnv };
    if (attempt.downloadHost) runEnv.PLAYWRIGHT_DOWNLOAD_HOST = attempt.downloadHost;
    else delete runEnv.PLAYWRIGHT_DOWNLOAD_HOST;

    log(`正在安装独立 Chromium（${attempt.label}）到：${targetDir}`);
    onProgress?.({ detail: `正在下载独立 Chromium（${attempt.label}）…` });
    try {
      await runProcess(uvPath, ["run", "python", "-m", "playwright", "install", "chromium"], {
        cwd: backendDir,
        env: runEnv,
        signal,
        log,
        streamOutput: true,
        onLine(line) {
          const pct = /(\d{1,3})%/.exec(line);
          if (pct) {
            onProgress?.({
              percent: Math.min(100, Number(pct[1])),
              detail: `正在下载独立 Chromium · ${pct[1]}%`,
            });
          }
        },
      });
      const executablePath = findPlaywright(targetDir, { platform, exists });
      if (!executablePath) {
        throw new Error(`Chromium 安装后未在 ${targetDir} 找到可执行文件`);
      }
      log(`独立 Chromium 安装完成：${executablePath}`);
      onProgress?.({ percent: 100, detail: "独立 Chromium 已就绪" });
      return { storagePath: targetDir, executablePath };
    } catch (error) {
      if (error?.code === "SETUP_CANCELLED" || signal?.aborted) throw error;
      lastError = error;
      if (i + 1 < attempts.length) {
        log(`通过${attempt.label}下载独立 Chromium 失败，将切换${attempts[i + 1].label}重试：${error.message}`);
      }
    }
  }
  throw lastError || new Error("独立 Chromium 安装失败");
}

module.exports = {
  PLAYWRIGHT_MIRROR_HOST,
  applyRenderConfigToBackend,
  buildRenderEnvChanges,
  defaultPlaywrightDir,
  detectRenderBrowser,
  detectSystemBrowser,
  findPlaywrightChromiumInDir,
  installPlaywrightChromium,
  readBackendRenderStatus,
  readTomlEnv,
  upsertTomlEnv,
};
