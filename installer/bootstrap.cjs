"use strict";

const { scrubSetupLog, validateConsolePort } = require("../lib/first-run.cjs");
const {
  applyRenderConfigToBackend,
  detectRenderBrowser,
  installPlaywrightChromium,
} = require("../lib/render-browser.cjs");
const { isTrustedDownloadUrl, parseSha256Sums } = require("../lib/updater.cjs");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile, spawn } = require("node:child_process");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const PALLAS_REPO = "PallasBot/Pallas-Bot";
const UV_REPO = "astral-sh/uv";
const DEFAULT_CONSOLE_URL = "http://127.0.0.1:8088/pallas/";
const DEFAULT_BACKEND_ARGS = ["run", "pallas", "daemon"];
const DEFAULT_PORTS = { postgresql: "5432", mongodb: "27017" };
const USER_AGENT = "Pallas-Bot-Installer/0.1";

function resolveLayout({ platform = process.platform, env = process.env, homeDir = os.homedir() } = {}) {
  if (platform === "win32") {
    const appData = env.APPDATA || path.join(homeDir, "AppData", "Roaming");
    const localAppData = env.LOCALAPPDATA || path.join(homeDir, "AppData", "Local");
    const baseDir = path.join(localAppData, "PallasBot");
    const userDataDir = path.join(appData, "pallas-bot-desktop");
    return {
      baseDir,
      backendDir: path.join(baseDir, "backend"),
      uvDir: path.join(baseDir, "tools", "uv"),
      pythonDir: path.join(baseDir, "tools", "python"),
      playwrightDir: path.join(baseDir, "playwright"),
      updatesDir: path.join(baseDir, "updates"),
      manifestPath: path.join(baseDir, "install.json"),
      settingsPath: path.join(userDataDir, "settings.json"),
      logFile: path.join(userDataDir, "logs", "install.log"),
    };
  }
  if (platform === "darwin") {
    const supportDir = path.join(homeDir, "Library", "Application Support");
    const baseDir = path.join(supportDir, "PallasBot");
    const userDataDir = path.join(supportDir, "pallas-bot-desktop");
    return {
      baseDir,
      backendDir: path.join(baseDir, "backend"),
      uvDir: path.join(baseDir, "tools", "uv"),
      pythonDir: path.join(baseDir, "tools", "python"),
      playwrightDir: path.join(baseDir, "playwright"),
      updatesDir: path.join(baseDir, "updates"),
      manifestPath: path.join(homeDir, ".config", "pallas-bot", "install.json"),
      settingsPath: path.join(userDataDir, "settings.json"),
      logFile: path.join(userDataDir, "logs", "install.log"),
    };
  }
  const configHome = env.XDG_CONFIG_HOME || path.join(homeDir, ".config");
  const dataHome = env.XDG_DATA_HOME || path.join(homeDir, ".local", "share");
  const baseDir = path.join(dataHome, "PallasBot");
  const userDataDir = path.join(configHome, "pallas-bot-desktop");
  return {
    baseDir,
    backendDir: path.join(baseDir, "backend"),
    uvDir: path.join(baseDir, "tools", "uv"),
    pythonDir: path.join(baseDir, "tools", "python"),
    playwrightDir: path.join(baseDir, "playwright"),
    updatesDir: path.join(baseDir, "updates"),
    manifestPath: path.join(configHome, "pallas-bot", "install.json"),
    settingsPath: path.join(userDataDir, "settings.json"),
    logFile: path.join(userDataDir, "logs", "install.log"),
  };
}

function createLogger(filePath) {
  return (message) => {
    const line = `[${new Date().toISOString()}] ${message}`;
    console.log(line);
    if (!filePath) return;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.appendFileSync(filePath, `${line}\n`, "utf8");
    } catch {
      /* logging failure must not abort installation */
    }
  };
}

function isPallasBotDir(dir) {
  if (!dir) return false;
  try {
    const resolved = path.resolve(String(dir));
    if (!fs.statSync(resolved).isDirectory()) return false;
    const hasProject =
      fs.existsSync(path.join(resolved, "pyproject.toml")) ||
      fs.existsSync(path.join(resolved, "bot.py"));
    const hasPackage =
      fs.existsSync(path.join(resolved, "pallas")) &&
      fs.statSync(path.join(resolved, "pallas")).isDirectory();
    return hasProject && hasPackage;
  } catch {
    return false;
  }
}

function inspectExistingBackend(backendDir) {
  if (!fs.existsSync(backendDir)) return "missing";
  if (!fs.statSync(backendDir).isDirectory()) {
    throw new Error(`后端路径不是目录：${backendDir}`);
  }
  if (isPallasBotDir(backendDir)) return "existing";
  if (fs.readdirSync(backendDir).length === 0) return "empty";
  return "unknown";
}

function findEmptyDirSafe(dir) {
  if (!fs.existsSync(dir)) return;
  if (!fs.statSync(dir).isDirectory()) {
    throw new Error(`目标路径不是目录：${dir}`);
  }
  if (fs.readdirSync(dir).length > 0) {
    throw new Error(`目标目录已有其他内容，拒绝覆盖：${dir}`);
  }
  fs.rmdirSync(dir);
}

function assertSafeUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`无效的下载地址：${url}`);
  }
  const isLoopback = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback)) {
    throw new Error(`拒绝非 HTTPS 下载地址：${url}`);
  }
  return parsed;
}

function rewriteDownloadUrl(url, githubMirror = "") {
  const mirror = String(githubMirror || "").trim();
  if (!mirror) return url;
  assertSafeUrl(mirror);
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (parsed.hostname.toLowerCase() !== "github.com") return url;
  const prefix = mirror.endsWith("/") ? mirror : `${mirror}/`;
  return `${prefix}${url}`;
}

function buildNetworkEnv(network = {}, baseEnv = process.env, { pythonDir = "" } = {}) {
  const next = { ...baseEnv };
  if (network?.pypiIndex) {
    next.UV_INDEX = network.pypiIndex;
    next.UV_DEFAULT_INDEX = network.pypiIndex;
  }
  if (network?.githubMirror) {
    next.UV_PYTHON_INSTALL_MIRROR = rewriteDownloadUrl("https://github.com/astral-sh/python-build-standalone/releases/download", network.githubMirror);
  }
  if (network?.proxyUrl) {
    next.HTTP_PROXY = network.proxyUrl;
    next.HTTPS_PROXY = network.proxyUrl;
    next.http_proxy = network.proxyUrl;
    next.https_proxy = network.proxyUrl;
  }
  if (pythonDir) {
    next.UV_PYTHON_INSTALL_DIR = pythonDir;
  }
  return next;
}

function normalizeArchName(arch) {
  if (arch === "amd64") return "x64";
  if (arch === "aarch64") return "arm64";
  return String(arch || "");
}

function resolveSeedAsset(seedDir, entry) {
  if (!entry || typeof entry !== "object") return null;
  const file = String(entry.file || "").trim();
  const sha256 = String(entry.sha256 || "").trim().toLowerCase();
  if (!file || path.basename(file) !== file || /[\\/]/.test(file) || file === "." || file === "..") {
    return null;
  }
  if (!/^[0-9a-f]{64}$/.test(sha256)) return null;
  const fullPath = path.join(seedDir, file);
  try {
    if (!fs.statSync(fullPath).isFile()) return null;
  } catch {
    return null;
  }
  return { ...entry, file, sha256, path: fullPath };
}

function loadSeedManifest(seedDir, { platform = process.platform, arch = process.arch, log = () => {} } = {}) {
  if (!seedDir) return null;
  const resolvedDir = path.resolve(String(seedDir));
  const manifestPath = path.join(resolvedDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) return null;
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (error) {
    log(`无法解析内置离线种子清单，将回退在线下载：${error.message}`);
    return null;
  }
  if (!parsed || typeof parsed !== "object" || parsed.schemaVersion !== 1) {
    log("内置离线种子清单版本不受支持，将回退在线下载");
    return null;
  }
  const targetArch = normalizeArchName(arch);
  if (parsed.platform !== platform || normalizeArchName(parsed.arch) !== targetArch) {
    log(`内置离线种子平台不匹配（${parsed.platform}/${parsed.arch} != ${platform}/${targetArch}），将回退在线下载`);
    return null;
  }
  const bot = resolveSeedAsset(resolvedDir, parsed.bot);
  const uv = resolveSeedAsset(resolvedDir, parsed.uv);
  const python = resolveSeedAsset(resolvedDir, parsed.python);
  if (!bot && !uv && !python) return null;
  return { dir: resolvedDir, bot, uv, python };
}

function checkCancelled(signal) {
  if (signal?.aborted) {
    throw installFailure("SETUP_CANCELLED", "已取消安装准备");
  }
}

function combineSignal(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeout;
  return AbortSignal.any([signal, timeout]);
}

async function fetchJson(url, { fetchImpl = globalThis.fetch, headers = {}, signal } = {}) {
  checkCancelled(signal);
  let response;
  try {
    response = await fetchImpl(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/vnd.github+json", ...headers },
      redirect: "follow",
      signal: combineSignal(signal, 30000),
    });
  } catch (error) {
    checkCancelled(signal);
    throw error;
  }
  if (!response.ok) {
    throw new Error(`请求失败 HTTP ${response.status}：${url}`);
  }
  return response.json();
}

function assetSha256(asset) {
  const match = /^sha256:([0-9a-f]{64})$/i.exec(String(asset?.digest || ""));
  return match ? match[1].toLowerCase() : "";
}

function normalizeTag(version) {
  const text = String(version || "").trim();
  if (!text) return "";
  if (/^v/i.test(text)) return text;
  if (/^\d/.test(text)) return `v${text}`;
  return text;
}

function githubApiHeaders(network) {
  const token = String(network?.githubToken || "").trim();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function resolvePallasRelease({
  version = "",
  sha256 = "",
  apiBase = "https://api.github.com",
  githubBase = "https://github.com",
  fetchImpl = globalThis.fetch,
  log = () => {},
  signal,
  network,
} = {}) {
  checkCancelled(signal);
  const tag = normalizeTag(version);
  let release = null;
  try {
    const url = tag
      ? `${apiBase}/repos/${PALLAS_REPO}/releases/tags/${encodeURIComponent(tag)}`
      : `${apiBase}/repos/${PALLAS_REPO}/releases/latest`;
    release = await fetchJson(url, { fetchImpl, headers: githubApiHeaders(network), signal });
  } catch (error) {
    checkCancelled(signal);
    log(`读取 GitHub Release 元数据失败，将尝试直接下载：${error.message}`);
  }
  if (release) {
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const asset = assets.find((item) => /^pallas-bot-.*\.tar\.gz$/.test(String(item.name || "")));
    if (!asset || !asset.browser_download_url) {
      throw new Error("Release 中缺少 pallas-bot-*.tar.gz 部署包");
    }
    return {
      tag: String(release.tag_name || tag),
      url: rewriteDownloadUrl(String(asset.browser_download_url), network?.githubMirror),
      sha256: String(sha256 || assetSha256(asset)).toLowerCase(),
    };
  }
  let resolvedTag = tag;
  if (!resolvedTag) {
    let response;
    const latestUrl = rewriteDownloadUrl(`${githubBase}/${PALLAS_REPO}/releases/latest`, network?.githubMirror);
    try {
      response = await fetchImpl(latestUrl, {
        headers: { "User-Agent": USER_AGENT },
        redirect: "follow",
        signal: combineSignal(signal, 30000),
      });
    } catch (error) {
      checkCancelled(signal);
      throw error;
    }
    const isRedirect = response.status >= 300 && response.status < 400;
    if (!response.ok && !isRedirect) {
      throw new Error(`无法获取最新 Pallas-Bot Release：HTTP ${response.status}`);
    }
    const redirectTarget = String(response.headers?.get?.("location") || response.url || "");
    const match = /\/releases\/tag\/([^/?#]+)/.exec(redirectTarget);
    if (!match) throw new Error("无法从 GitHub 重定向解析最新 Pallas-Bot 版本");
    resolvedTag = decodeURIComponent(match[1]);
  }
  return {
    tag: resolvedTag,
    url: rewriteDownloadUrl(`${githubBase}/${PALLAS_REPO}/releases/download/${encodeURIComponent(resolvedTag)}/pallas-bot-${encodeURIComponent(resolvedTag)}.tar.gz`, network?.githubMirror),
    sha256: String(sha256 || "").toLowerCase(),
  };
}

function uvAssetFor(platform, arch) {
  const normalizedArch = arch === "amd64" ? "x64" : arch === "aarch64" ? "arm64" : arch;
  const table = {
    win32: {
      x64: "uv-x86_64-pc-windows-msvc.zip",
      arm64: "uv-aarch64-pc-windows-msvc.zip",
    },
    darwin: {
      x64: "uv-x86_64-apple-darwin.tar.gz",
      arm64: "uv-aarch64-apple-darwin.tar.gz",
    },
    linux: {
      x64: "uv-x86_64-unknown-linux-gnu.tar.gz",
      arm64: "uv-aarch64-unknown-linux-gnu.tar.gz",
    },
  };
  const assetName = table[platform]?.[normalizedArch];
  if (!assetName) {
    throw new Error(`不支持自动安装 uv 的平台：${platform}/${arch}`);
  }
  return {
    assetName,
    binaryName: platform === "win32" ? "uv.exe" : "uv",
  };
}

async function resolveUvRelease({
  platform,
  arch,
  version = "",
  apiBase = "https://api.github.com",
  githubBase = "https://github.com",
  fetchImpl = globalThis.fetch,
  log = () => {},
  signal,
  network,
} = {}) {
  checkCancelled(signal);
  const { assetName } = uvAssetFor(platform, arch);
  const tag = String(version || "").trim();
  let release = null;
  try {
    const url = tag
      ? `${apiBase}/repos/${UV_REPO}/releases/tags/${encodeURIComponent(tag)}`
      : `${apiBase}/repos/${UV_REPO}/releases/latest`;
    release = await fetchJson(url, { fetchImpl, headers: githubApiHeaders(network), signal });
  } catch (error) {
    checkCancelled(signal);
    log(`读取 uv Release 元数据失败，将尝试直接下载：${error.message}`);
  }
  if (release) {
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const asset = assets.find((item) => String(item.name || "") === assetName);
    if (asset?.browser_download_url) {
      return {
        url: rewriteDownloadUrl(String(asset.browser_download_url), network?.githubMirror),
        sha256: assetSha256(asset),
      };
    }
    if (Array.isArray(release.assets) && release.assets.length > 0) {
      throw new Error(`uv Release 中缺少下载资产：${assetName}`);
    }
  }
  const url = tag
    ? `${githubBase}/${UV_REPO}/releases/download/${encodeURIComponent(tag)}/${assetName}`
    : `${githubBase}/${UV_REPO}/releases/latest/download/${assetName}`;
  return { url: rewriteDownloadUrl(url, network?.githubMirror), sha256: "" };
}

async function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  await pipeline(fs.createReadStream(filePath), hash);
  return hash.digest("hex");
}

async function downloadFile(
  url,
  destPath,
  { fetchImpl = globalThis.fetch, log = () => {}, signal, onProgress, idleTimeoutMs = 45000, maxAttempts = 2 } = {},
) {
  checkCancelled(signal);
  assertSafeUrl(url);
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const attempts = Math.max(1, Number(maxAttempts) || 1);
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    checkCancelled(signal);
    const attemptController = new AbortController();
    let idleTimer = null;
    const onOuterAbort = () => attemptController.abort(signal.reason);
    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        attemptController.abort(new Error(`下载超过 ${Math.round(idleTimeoutMs / 1000)} 秒无响应`));
      }, idleTimeoutMs);
    };
    const clearIdleTimer = () => {
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      signal?.removeEventListener("abort", onOuterAbort);
    };
    signal?.addEventListener("abort", onOuterAbort, { once: true });
    resetIdleTimer();
    try {
      const response = await fetchImpl(url, {
        headers: { "User-Agent": USER_AGENT },
        redirect: "follow",
        signal: attemptController.signal,
      });
      resetIdleTimer();
      if (!response.ok) {
        const error = new Error(`下载失败 HTTP ${response.status}：${url}`);
        error.noRetry = response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429;
        throw error;
      }
      if (!response.body) throw new Error(`下载响应为空：${url}`);
      const total = Number(response.headers?.get?.("content-length") || 0);
      let received = 0;
      let nextReport = 25;
      let lastProgressAt = 0;
      const label = path.basename(destPath);
      const reportProgress = (force = false) => {
        if (!onProgress) return;
        const now = Date.now();
        const percent = total > 0 ? Math.min(100, Math.floor((received / total) * 100)) : undefined;
        if (!force && now - lastProgressAt < 200) return;
        lastProgressAt = now;
        const mb = (received / (1024 * 1024)).toFixed(1);
        const totalMb = total > 0 ? (total / (1024 * 1024)).toFixed(1) : "";
        const detail = total > 0 ? `${label} · ${percent}%（${mb} / ${totalMb} MB）` : `${label} · 已下载 ${mb} MB`;
        onProgress({ percent, received, total, detail });
      };
      const stream = new TransformStream({
        transform(chunk, controller) {
          if (signal?.aborted) {
            controller.error(installFailure("SETUP_CANCELLED", "已取消下载"));
            return;
          }
          resetIdleTimer();
          received += chunk.byteLength;
          if (total > 0) {
            const percent = Math.floor((received / total) * 100);
            if (percent >= nextReport) {
              log(`已下载 ${percent}%（${received}/${total} 字节）`);
              nextReport = Math.min(100, percent + 25);
            }
          }
          reportProgress(false);
          controller.enqueue(chunk);
        },
      });
      const file = fs.createWriteStream(destPath);
      await pipeline(Readable.fromWeb(response.body.pipeThrough(stream)), file, { signal: attemptController.signal });
      clearIdleTimer();
      if (total > 0 && received !== total) {
        throw new Error(`下载不完整：期望 ${total} 字节，实际 ${received} 字节`);
      }
      reportProgress(true);
      checkCancelled(signal);
      log(`下载完成：${label}（${received} 字节）`);
      return destPath;
    } catch (error) {
      clearIdleTimer();
      fs.rmSync(destPath, { force: true });
      checkCancelled(signal);
      lastError = attemptController.signal.aborted && attemptController.signal.reason instanceof Error
        ? attemptController.signal.reason
        : error;
      if (attempt >= attempts || error?.noRetry) throw lastError;
      log(`下载中断，准备第 ${attempt + 1} 次重试：${lastError.message}`);
    }
  }
  throw lastError;
}

function killChildTree(child, platform = process.platform) {
  if (!child || child.exitCode !== null) return;
  if (platform === "win32" && Number.isInteger(child.pid) && child.pid > 0) {
    try {
      execFile("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, timeout: 5000 }, error => {
        if (error && child.exitCode === null) child.kill("SIGKILL");
      });
      return;
    } catch {
      /* ignore */
    }
  }
  try {
    if (platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
    else child.kill("SIGKILL");
  } catch {
    /* ignore */
  }
}

function runProcess(command, args = [], { cwd, env, log, streamOutput = false, signal, onLine, scrub = line => line, platform = process.platform } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(installFailure("SETUP_CANCELLED", "已取消安装准备"));
      return;
    }
    let settled = false;
    let output = "";
    const emitLine = (line) => {
      if (!line) return;
      line = scrub(line);
      output += `${line}\n`;
      if (output.length > 16000) output = output.slice(-16000);
      if (streamOutput && log) log(line);
      if (onLine) onLine(line);
    };
    function collect(stream) {
      let pending = "";
      stream.setEncoding("utf8");
      stream.on("data", chunk => {
        const parts = (pending + chunk).split(/\r?\n/);
        pending = parts.pop();
        for (const line of parts) emitLine(line);
      });
      stream.on("end", () => emitLine(pending));
    }
    let child;
    try {
      child = spawn(command, args, {
        cwd: cwd || undefined,
        env: env ? { ...process.env, ...env } : process.env,
        windowsHide: true,
        detached: platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      reject(new Error(`无法启动 ${command}：${error?.message || error}`));
      return;
    }
    const onAbort = () => {
      if (!settled) killChildTree(child, platform);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
    };
    collect(child.stdout);
    collect(child.stderr);
    child.on("error", (error) => {
      cleanup();
      if (settled) return;
      settled = true;
      reject(new Error(`无法启动 ${command}：${error?.message || error}`));
    });
    child.on("close", (code, signalName) => {
      cleanup();
      if (settled) return;
      settled = true;
      if (signal?.aborted) {
        reject(installFailure("SETUP_CANCELLED", "已取消安装准备"));
      } else if (code === 0) {
        resolve({ code: 0, output });
      } else {
        const reason = signalName ? `signal ${signalName}` : `exit ${code}`;
        const tail = output.trim().slice(-1500);
        reject(new Error(`命令失败（${reason}）：${scrub([command, ...args].join(" "))}${tail ? `\n${tail}` : ""}`));
      }
    });
  });
}

function findFileByBasename(dir, basename, depth = 3) {
  if (depth < 0 || !fs.existsSync(dir)) return "";
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return "";
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name === basename) return full;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = findFileByBasename(path.join(dir, entry.name), basename, depth - 1);
    if (found) return found;
  }
  return "";
}

function findPallasRoot(dir) {
  if (isPallasBotDir(dir)) return dir;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return "";
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(dir, entry.name);
    if (isPallasBotDir(candidate)) return candidate;
  }
  return "";
}

async function extractArchive(archive, destDir, { platform = process.platform, runProcess: run = runProcess } = {}) {
  fs.mkdirSync(destDir, { recursive: true });
  const lower = archive.toLowerCase();
  if (lower.endsWith(".zip")) {
    if (platform === "win32") {
      try {
        await run("tar", ["-xf", archive, "-C", destDir]);
      } catch (error) {
        if (error.code === "SETUP_CANCELLED") throw error;
        const quote = (value) => String(value).replace(/'/g, "''");
        await run("powershell.exe", [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `Expand-Archive -LiteralPath '${quote(archive)}' -DestinationPath '${quote(destDir)}' -Force`,
        ]);
      }
      return;
    }
    await run("unzip", ["-q", archive, "-d", destDir]);
    return;
  }
  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) {
    await run("tar", ["-xzf", archive, "-C", destDir]);
    return;
  }
  throw new Error(`不支持的压缩包格式：${archive}`);
}

async function verifyDigest(filePath, expectedSha256, { log = () => {} } = {}) {
  const expected = String(expectedSha256 || "").trim().toLowerCase();
  if (!expected) {
    log("警告：发布元数据未提供 SHA-256，跳过下载完整性校验");
    return;
  }
  const actual = await sha256File(filePath);
  if (actual !== expected) {
    throw new Error(`下载文件 SHA-256 校验失败：期望 ${expected}，实际 ${actual}`);
  }
  log(`SHA-256 校验通过：${path.basename(filePath)}`);
}

function findUvBinary(uvDir, platform = process.platform) {
  const binaryName = platform === "win32" ? "uv.exe" : "uv";
  const direct = path.join(uvDir, binaryName);
  try {
    if (fs.statSync(direct).isFile()) return direct;
  } catch {
    /* not found */
  }
  return findFileByBasename(uvDir, binaryName, 2);
}

async function installUvFromArchive({ archivePath, expectedSha256, layout, platform, binaryName, signal, log, run }) {
  const token = `${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  const stagingDir = path.join(layout.baseDir, `.uv-staging-${token}`);
  fs.mkdirSync(stagingDir, { recursive: true });
  try {
    await verifyDigest(archivePath, expectedSha256, { log });
    const extractDir = path.join(stagingDir, "extract");
    await extractArchive(archivePath, extractDir, {
      platform, runProcess: (cmd, args) => run(cmd, args, { signal }),
    });
    checkCancelled(signal);
    const binaryPath = findFileByBasename(extractDir, binaryName, 3);
    if (!binaryPath) {
      throw new Error(`uv 压缩包中未找到可执行文件 ${binaryName}`);
    }
    const sourceDir = path.dirname(binaryPath);
    findEmptyDirSafe(layout.uvDir);
    fs.mkdirSync(path.dirname(layout.uvDir), { recursive: true });
    fs.renameSync(sourceDir, layout.uvDir);
    const installedPath = path.join(layout.uvDir, path.basename(binaryPath));
    if (!fs.existsSync(installedPath)) {
      throw new Error(`uv 安装后未找到可执行文件：${installedPath}`);
    }
    return installedPath;
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

async function ensureUv({
  layout,
  platform,
  arch,
  network,
  signal,
  onProgress,
  version = "",
  seedUv = null,
  apiBase,
  githubBase,
  fetchImpl,
  log,
  runProcess: run = runProcess,
}) {
  checkCancelled(signal);
  const existing = findUvBinary(layout.uvDir, platform);
  if (existing) {
    log(`复用已安装的 uv：${existing}`);
    return existing;
  }
  const { binaryName } = uvAssetFor(platform, arch);
  const canUseSeed = Boolean(seedUv && (!version || (seedUv.version && String(version).trim() === String(seedUv.version).trim())));
  if (canUseSeed) {
    try {
      log(`使用安装包内置 uv：${seedUv.file}`);
      if (onProgress) onProgress({ percent: 50, detail: `正在解压内置 ${seedUv.file}` });
      const installedPath = await installUvFromArchive({
        archivePath: seedUv.path,
        expectedSha256: seedUv.sha256,
        layout,
        platform,
        binaryName,
        signal,
        log,
        run,
      });
      if (onProgress) onProgress({ percent: 100, detail: `已就绪内置 ${seedUv.file}` });
      log(`已从内置种子安装 uv：${installedPath}`);
      return installedPath;
    } catch (error) {
      if (error?.code === "SETUP_CANCELLED" || signal?.aborted) throw error;
      log(`内置 uv 解压或校验失败，将回退在线下载：${error?.message || error}`);
    }
  }
  const info = await resolveUvRelease({
    platform,
    arch,
    version,
    apiBase,
    githubBase,
    fetchImpl,
    log,
    network,
    signal,
  });
  const token = `${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  const stagingDir = path.join(layout.baseDir, `.uv-staging-${token}`);
  fs.mkdirSync(stagingDir, { recursive: true });
  try {
    const archiveName = path.posix.basename(new URL(info.url).pathname) || "uv-archive";
    const archivePath = path.join(stagingDir, archiveName);
    log(`正在下载 uv：${info.url}`);
    await downloadFile(info.url, archivePath, { fetchImpl, log, signal, onProgress });
    const installedPath = await installUvFromArchive({
      archivePath,
      expectedSha256: info.sha256,
      layout,
      platform,
      binaryName,
      signal,
      log,
      run,
    });
    log(`已安装 uv：${installedPath}`);
    return installedPath;
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

function hasInstalledPython(pythonDir) {
  if (!pythonDir || !fs.existsSync(pythonDir)) return false;
  try {
    return fs.readdirSync(pythonDir).some((name) => !name.startsWith("."));
  } catch {
    return false;
  }
}

async function ensureBundledPython({
  layout,
  seedPython = null,
  platform = process.platform,
  signal,
  onProgress,
  log = () => {},
  runProcess: run = runProcess,
}) {
  checkCancelled(signal);
  const pythonDir = layout.pythonDir || path.join(layout.baseDir, "tools", "python");
  if (hasInstalledPython(pythonDir)) {
    log(`复用已安装的独立 Python 目录：${pythonDir}`);
    return pythonDir;
  }
  if (!seedPython) return "";
  const token = `${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  const stagingDir = path.join(layout.baseDir, `.python-staging-${token}`);
  fs.mkdirSync(stagingDir, { recursive: true });
  try {
    log(`使用安装包内置独立 Python ${seedPython.version || ""}：${seedPython.file}`);
    if (onProgress) onProgress({ detail: `正在解压内置 Python ${seedPython.version || ""}` });
    await verifyDigest(seedPython.path, seedPython.sha256, { log });
    const extractDir = path.join(stagingDir, "extract");
    await extractArchive(seedPython.path, extractDir, {
      platform, runProcess: (cmd, args) => run(cmd, args, { signal }),
    });
    checkCancelled(signal);
    if (!hasInstalledPython(extractDir)) {
      throw new Error("内置 Python 压缩包内容为空");
    }
    findEmptyDirSafe(pythonDir);
    fs.mkdirSync(path.dirname(pythonDir), { recursive: true });
    fs.renameSync(extractDir, pythonDir);
    log(`已解压内置独立 Python 到：${pythonDir}`);
    return pythonDir;
  } catch (error) {
    if (error?.code === "SETUP_CANCELLED" || signal?.aborted) throw error;
    log(`内置 Python 解压或校验失败，将由 uv 自动在线获取：${error?.message || error}`);
    return "";
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

function hasSqliteSupport(dir) {
  return fs.existsSync(path.join(dir, "pallas", "core", "foundation", "db", "sqlite_storage.py"));
}

function tomlString(value) {
  return JSON.stringify(String(value ?? ""));
}

function normalizeDbBackend(value) {
  const raw = String(value || "sqlite").trim().toLowerCase();
  if (raw === "" || raw === "sqlite") return "sqlite";
  if (["pg", "postgres", "postgresql"].includes(raw)) return "postgresql";
  if (["mongo", "mongodb"].includes(raw)) return "mongodb";
  throw new Error(`不支持的数据库后端：${value}`);
}

function readDbChoice({ env = process.env, log = () => {} } = {}) {
  const fields = {};
  const configFile = String(env.PALLAS_DB_CONFIG || "").trim();
  if (configFile && fs.existsSync(configFile)) {
    const bytes = fs.readFileSync(configFile);
    const text = bytes[0] === 0xff && bytes[1] === 0xfe
      ? bytes.subarray(2).toString("utf16le")
      : bytes.toString("utf8").replace(/^\uFEFF/, "");
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("[") || line.startsWith("#") || line.startsWith(";")) continue;
      const index = rawLine.indexOf("=");
      if (index < 0) continue;
      const key = rawLine.slice(0, index).trim().toLowerCase();
      const value = rawLine.slice(index + 1);
      fields[key] = key === "password" ? value : value.trim();
    }
    fs.rmSync(configFile, { force: true });
    log("已读取安装器数据库选择");
  }

  const pick = (key, envKey) => {
    const value = fields[key] !== undefined ? fields[key] : env[envKey];
    return String(value ?? "").trim();
  };
  const backend = normalizeDbBackend(fields.backend ?? env.PALLAS_DB_BACKEND ?? "sqlite");
  if (backend === "sqlite") {
    return { backend: "sqlite" };
  }
  const host = pick("host", "PALLAS_DB_HOST") || "127.0.0.1";
  const portText = pick("port", "PALLAS_DB_PORT") || DEFAULT_PORTS[backend];
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || String(port) !== portText) {
    throw new Error(`数据库端口无效：${portText}`);
  }
  const user = pick("user", "PALLAS_DB_USER");
  const name = pick("name", "PALLAS_DB_NAME") || "PallasBot";
  const password = fields.password !== undefined ? fields.password : String(env.PALLAS_DB_PASSWORD ?? "");
  if (!host) throw new Error("请填写数据库主机地址");
  if (!name) throw new Error("请填写数据库名");
  if (backend === "postgresql" && !user) {
    throw new Error("请填写 PostgreSQL 用户名");
  }
  return { backend, host, port, user, name, password };
}

function minimalPallasConfig(choice = { backend: "sqlite" }) {
  const backend = normalizeDbBackend(choice.backend);
  const lines = [
    "# 由 Pallas-Bot 桌面应用生成的配置；接入协议端后请按需修改 superusers 等配置。",
    "[bootstrap]",
    'host = "127.0.0.1"',
    `port = ${validateConsolePort(choice.consolePort)}`,
    `db_backend = ${tomlString(backend)}`,
    `superusers = [${(choice.superusers || []).map(tomlString).join(", ")}]`,
  ];
  if (backend === "postgresql") {
    lines.push(
      "",
      "[bootstrap.postgres]",
      `host = ${tomlString(choice.host)}`,
      `port = ${choice.port}`,
      `user = ${tomlString(choice.user)}`,
      `password = ${tomlString(choice.password)}`,
      `db = ${tomlString(choice.name)}`,
    );
  } else if (backend === "mongodb") {
    lines.push(
      "",
      "[bootstrap.mongo]",
      `host = ${tomlString(choice.host)}`,
      `port = ${choice.port}`,
      `db = ${tomlString(choice.name)}`,
    );
    if (choice.user) lines.push(`user = ${tomlString(choice.user)}`);
    if (choice.password) lines.push(`password = ${tomlString(choice.password)}`);
  }
  if (choice.githubToken) {
    lines.push("", "[env]", `PALLAS_PROTOCOL_GITHUB_TOKEN = ${tomlString(choice.githubToken)}`);
  }
  lines.push("");
  return lines.join("\n");
}

function readJsonFile(filePath) {
  if (!fs.existsSync(filePath)) return { exists: false, data: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { exists: true, data: parsed };
    }
  } catch {
    /* handled as invalid below */
  }
  return { exists: true, invalid: true, data: {} };
}

function writeJsonFile(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  try {
    fs.renameSync(tmp, filePath);
  } catch {
    fs.copyFileSync(tmp, filePath);
    fs.rmSync(tmp, { force: true });
  }
}

function writeSettingsFile(settingsPath, { uvPath, backendDir, consolePort, log }) {
  const current = readJsonFile(settingsPath);
  if (current.invalid) {
    const backup = `${settingsPath}.invalid-${Date.now()}`;
    try {
      fs.copyFileSync(settingsPath, backup);
      log(`现有 settings.json 无法解析，已备份到 ${backup}`);
    } catch {
      log("现有 settings.json 无法解析，将在保留现有文件内容备份失败的情况下重写");
    }
  }
  const next = { ...current.data };
  if (consolePort !== undefined || !next.consoleUrl) {
    next.consoleUrl = consolePort && consolePort !== 8088 ? `http://127.0.0.1:${consolePort}/pallas/` : DEFAULT_CONSOLE_URL;
  }
  if (!next.backendCommand) next.backendCommand = uvPath;
  if (!Array.isArray(next.backendArgs) || next.backendArgs.length === 0) {
    next.backendArgs = [...DEFAULT_BACKEND_ARGS];
  }
  if (!next.backendCwd) next.backendCwd = backendDir;
  if (next.autoStartBackend === undefined) next.autoStartBackend = false;
  if (next.closeToTray === undefined) next.closeToTray = true;
  writeJsonFile(settingsPath, next);
  log(`已写入桌面壳配置：${settingsPath}`);
  return next;
}

function writeManifestFile(manifestPath, { uvPath, backendDir, log }) {
  const manifest = {
    installDir: backendDir,
    command: uvPath,
    args: [...DEFAULT_BACKEND_ARGS],
  };
  writeJsonFile(manifestPath, manifest);
  log(`已写入安装清单：${manifestPath}`);
  return manifest;
}

async function syncProjectWithUv(uvPath, backendDir, options = {}) {
  const { env, log = () => {}, runProcess: run = runProcess, network, pythonDir = "", signal, onProgress } = options;
  checkCancelled(signal);
  log(pythonDir
    ? "正在使用本地独立 Python 并安装项目依赖（首次安装需要从软件源拉取依赖）..."
    : "正在安装 Python 3.12 与项目依赖（首次安装需要联网，可能需要几分钟）...");
  let lastReport = 0;
  let pending = "";
  function report() {
    if (!pending || !onProgress) return;
    onProgress({ detail: pending });
    lastReport = Date.now();
    pending = "";
  }
  await run(uvPath, ["sync", "--extra", "perf"], {
    cwd: backendDir,
    env: buildNetworkEnv(network, env, { pythonDir }),
    signal,
    log: line => log(scrubSetupLog(line, null, network)),
    streamOutput: true,
    onLine(line) {
      if (!/^\s*(Using|Creating|Download|Install|Prepar|Resolved|Built|Building|Audited|Updated)/i.test(line)) return;
      pending = scrubSetupLog(line.trim(), null, network);
      if (Date.now() - lastReport >= 250) report();
    },
  });
  checkCancelled(signal);
  report();
  log("Python 依赖安装完成");
}

function installFailure(code, message) {
  return Object.assign(new Error(message), { code });
}

async function prepareWindowsSecrets(root, run, log) {
  const source = path.join(root, "pallas", "core", "foundation", "secret_file.py");
  if (!fs.existsSync(source)) return;
  // Only adapt the exact v4.8.0 implementation, before publishing a fresh install.
  if (await sha256File(source) !== "dfc69e8a43ceb1c047e1fd4d3573cd403d229ffeabf009e802264e5385d99ee3") return;
  const { output } = await run("whoami.exe", ["/user", "/fo", "csv", "/nh"]);
  const sid = output.match(/S-1-\d+(?:-\d+)+/)?.[0];
  if (!sid) throw new Error("无法确认 Windows 用户，已停止准备后端");
  await run("icacls.exe", [root, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`]);
  const code = fs.readFileSync(source, "utf8");
  fs.writeFileSync(source, code.replace("            os.fchmod(fd, 0o600)",
    `            # Modified by Pallas-Bot Desktop: Windows inherits the private install directory ACL.
            if os.name != "nt":
                os.fchmod(fd, 0o600)`));
  log("已限制后端目录仅当前 Windows 用户访问，并适配 v4.8.0 密钥文件写入。");
}

function pathKey(dir, platform = process.platform) {
  const resolved = path.resolve(dir);
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

function pendingSyncDirs(file, baseDir, platform = process.platform) {
  if (!fs.existsSync(file)) return new Set();
  const text = fs.readFileSync(file, "utf8");
  // Older installers used an empty marker for the default backend.
  const dirs = text ? JSON.parse(text) : [path.join(baseDir, "backend")];
  return new Set(dirs.map(dir => pathKey(dir, platform)));
}

async function ensureDependencies(uvPath, layout, reusedExisting, options) {
  const { signal, syncProject, log } = options;
  checkCancelled(signal);
  const { backendDir, baseDir } = layout;
  const marker = path.join(baseDir, ".dependency-sync-pending");
  const pending = pendingSyncDirs(marker, baseDir, options.platform);
  const key = pathKey(backendDir, options.platform);
  if (reusedExisting && fs.existsSync(path.join(backendDir, ".venv")) && !pending.has(key)) {
    log("复用已有的后端依赖环境");
    return;
  }
  pending.add(key);
  writeJsonFile(marker, [...pending]);
  await syncProject(uvPath, backendDir, options);
  checkCancelled(signal);
  pending.delete(key);
  if (pending.size) writeJsonFile(marker, [...pending]);
  else fs.rmSync(marker, { force: true });
}

async function installBackendFromArchive({
  archivePath,
  expectedSha256,
  releaseTag,
  layout,
  dbChoice,
  platform,
  signal,
  run,
  log,
}) {
  const token = `${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  const stagingDir = path.join(path.dirname(layout.backendDir), `.staging-${token}`);
  fs.mkdirSync(stagingDir, { recursive: true });
  try {
    await verifyDigest(archivePath, expectedSha256, { log });
    const extractDir = path.join(stagingDir, "extract");
    await extractArchive(archivePath, extractDir, { platform, runProcess: run });
    const root = findPallasRoot(extractDir);
    if (!root) {
      throw new Error("部署包内容缺少 pyproject.toml 与 pallas/ 目录，无法安装");
    }
    if (dbChoice.backend === "sqlite" && !fs.existsSync(path.join(root, "config", "pallas.toml")) && !hasSqliteSupport(root)) {
      throw installFailure("SQLITE_UNSUPPORTED",
        `Release [${releaseTag}] 尚未包含单机 SQLite 后端（缺少 pallas/core/foundation/db/sqlite_storage.py）；` +
          "请发布包含该能力的版本，或用 PALLAS_BOT_VERSION 指定已包含的版本",
      );
    }
    if (platform === "win32") await prepareWindowsSecrets(root, run, log);
    checkCancelled(signal);
    findEmptyDirSafe(layout.backendDir);
    fs.renameSync(root, layout.backendDir);
    log(`已解压部署包到：${layout.backendDir}`);
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

async function runInstall(options = {}) {
  const {
    platform = process.platform,
    arch = process.arch,
    env = process.env,
    homeDir = os.homedir(),
    fetchImpl = globalThis.fetch,
    apiBase = "https://api.github.com",
    githubBase = "https://github.com",
    version = env.PALLAS_BOT_VERSION || "",
    releaseSha256 = env.PALLAS_BOT_SHA256 || "",
    uvVersion = env.PALLAS_UV_VERSION || "",
    seedDir = env.PALLAS_SEED_DIR || "",
    enableHtmlRender = true,
    syncProject = syncProjectWithUv,
    detectBrowser = detectRenderBrowser,
    installBrowser = installPlaywrightChromium,
    runProcess: execute = runProcess,
    signal, network, onProgress,
  } = options;
  checkCancelled(signal);
  const requestedPort = options.consolePort ?? options.dbChoice?.consolePort;
  const consolePort = requestedPort === undefined ? undefined : validateConsolePort(requestedPort);
  const layout = options.layout || resolveLayout({ platform, env, homeDir });
  const log = options.log || createLogger(layout.logFile);
  const seed = loadSeedManifest(seedDir, { platform, arch, log });

  const onStage = options.onStage || (() => {});
  onStage("backend");
  log(`开始准备 Pallas-Bot 单机环境（${platform}/${arch}）`);
  fs.mkdirSync(layout.baseDir, { recursive: true });

  const state = inspectExistingBackend(layout.backendDir);
  if (state === "unknown") {
    throw installFailure("BACKEND_DIR_OCCUPIED",
      `后端目录已有其他文件，拒绝覆盖：${layout.backendDir}。请先备份并移走该目录，或手动清理后重试。`,
    );
  }
  const reusedExisting = state === "existing";
  const configPath = path.join(layout.backendDir, "config", "pallas.toml");
  const overwriteConfig = Boolean(options.overwriteConfig);
  const writeInitialConfig = !reusedExisting || !fs.existsSync(configPath) || overwriteConfig;
  const dbChoice = writeInitialConfig ? (options.dbChoice || readDbChoice({ env, log })) : null;

  const scrub = line => scrubSetupLog(line, dbChoice, network);
  const run = (cmd, args, opts) => execute(cmd, args, {
    ...opts, signal,
    // whoami receives no setup credentials and its SID must remain intact for icacls.
    scrub: cmd === "whoami.exe" ? undefined : scrub,
  });

  let releaseTag = "";
  if (reusedExisting) {
    log(`检测到已有 Pallas-Bot 后端，保留现有文件、配置与数据：${layout.backendDir}`);
    if (writeInitialConfig) {
      if (dbChoice.backend === "sqlite" && !hasSqliteSupport(layout.backendDir)) {
        throw installFailure("SQLITE_UNSUPPORTED",
          "该 Pallas-Bot 后端尚未包含单机 SQLite 支持，无法写入 SQLite 配置；请选择 PostgreSQL/MongoDB 或更新后端目录",
        );
      }
    }
  } else {
    const canUseBotSeed = Boolean(
      seed?.bot &&
      !releaseSha256 &&
      (!version || normalizeTag(version) === normalizeTag(seed.bot.tag)),
    );
    let installedFromSeed = false;
    if (canUseBotSeed) {
      try {
        releaseTag = String(seed.bot.tag || "");
        log(`使用安装包内置 Pallas-Bot [${releaseTag}]：${seed.bot.file}（已跳过 GitHub 下载）`);
        if (onProgress) onProgress({ percent: 50, detail: `正在解压内置 ${seed.bot.file}` });
        await installBackendFromArchive({
          archivePath: seed.bot.path,
          expectedSha256: seed.bot.sha256,
          releaseTag,
          layout,
          dbChoice,
          platform,
          signal,
          run,
          log,
        });
        if (onProgress) onProgress({ percent: 100, detail: `已就绪内置 Pallas-Bot ${releaseTag}` });
        installedFromSeed = true;
      } catch (error) {
        if (error?.code === "SETUP_CANCELLED" || error?.code === "SQLITE_UNSUPPORTED" || signal?.aborted) {
          throw error;
        }
        releaseTag = "";
        log(`内置 Pallas-Bot 解压或校验失败，将回退在线下载：${error?.message || error}`);
      }
    }
    if (!installedFromSeed) {
      const release = await resolvePallasRelease({
        version,
        sha256: releaseSha256,
        network,
        signal,
        apiBase,
        githubBase,
        fetchImpl,
        log,
      });
      releaseTag = release.tag;
      log(`准备安装 Pallas-Bot Release [${release.tag}]`);
      const token = `${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
      const stagingDir = path.join(path.dirname(layout.backendDir), `.staging-${token}`);
      fs.mkdirSync(stagingDir, { recursive: true });
      try {
        const archiveName = path.posix.basename(new URL(release.url).pathname) || `pallas-bot-${release.tag}.tar.gz`;
        const archivePath = path.join(stagingDir, archiveName);
        log(`正在下载部署包：${release.url}`);
        await downloadFile(release.url, archivePath, { fetchImpl, log, signal, onProgress });
        await installBackendFromArchive({
          archivePath,
          expectedSha256: release.sha256,
          releaseTag: release.tag,
          layout,
          dbChoice,
          platform,
          signal,
          run,
          log,
        });
      } finally {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      }
    }
  }

  onStage("uv");
  const uvPath = await ensureUv({
    layout,
    platform,
    arch,
    network, signal, onProgress,
    version: uvVersion,
    seedUv: seed?.uv || null,
    apiBase,
    githubBase,
    fetchImpl,
    log,
    runProcess: run,
  });

  onStage("dependencies");
  const pythonDir = await ensureBundledPython({
    layout,
    seedPython: seed?.python || null,
    platform,
    signal,
    onProgress,
    log,
    runProcess: run,
  });
  await ensureDependencies(uvPath, layout, reusedExisting, {
    platform, env, log, runProcess: run, network, pythonDir, signal, onProgress, syncProject,
  });

  let renderBrowser = null;
  const playwrightDir = layout.playwrightDir || path.join(layout.baseDir, "playwright");
  if (writeInitialConfig) {
    if (!enableHtmlRender) {
      renderBrowser = { mode: "pillow", label: "Pillow 轻量渲染" };
      log("已跳过高清出图浏览器组件，将配置为 Pillow 渲染");
    } else {
      const detected = detectBrowser({ platform, env, homeDir, playwrightDir });
      if (detected?.available) {
        renderBrowser = {
          mode: "executable",
          source: detected.source,
          label: detected.label,
          executablePath: detected.executablePath,
        };
        log(`复用本机浏览器（${detected.label}）用于高清出图：${detected.executablePath}`);
      } else {
        onStage("browser");
        try {
          const installed = await installBrowser({
            uvPath,
            backendDir: layout.backendDir,
            playwrightDir,
            platform,
            env,
            network,
            signal,
            log,
            onProgress,
            runProcess: run,
            buildNetworkEnv,
          });
          renderBrowser = {
            mode: "storage",
            source: "playwright",
            label: "桌面端内置 Chromium",
            storagePath: installed.storagePath,
            executablePath: installed.executablePath,
          };
        } catch (error) {
          if (error?.code === "SETUP_CANCELLED" || signal?.aborted) throw error;
          log(`独立 Chromium 准备失败，将自动回退为 Pillow 渲染（可稍后在桌面设置中重试）：${error?.message || error}`);
          renderBrowser = {
            mode: "pillow",
            source: "fallback",
            label: "Pillow 轻量渲染（浏览器下载失败自动回退）",
            fallback: true,
          };
        }
      }
    }
  }

  onStage("configure");
  checkCancelled(signal);
  if (dbChoice) {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    if (overwriteConfig && fs.existsSync(configPath)) {
      const backupPath = `${configPath}.bak-${Date.now()}`;
      fs.copyFileSync(configPath, backupPath);
      log(`已备份原有配置到：${backupPath}`);
      fs.writeFileSync(configPath, minimalPallasConfig({ ...dbChoice, consolePort }), { encoding: "utf8", flag: "w", mode: 0o600 });
      log(`已更新 ${dbChoice.backend} 配置：${configPath}`);
    } else {
      try {
        fs.writeFileSync(configPath, minimalPallasConfig({ ...dbChoice, consolePort }), { encoding: "utf8", flag: "wx", mode: 0o600 });
        log(`已生成 ${dbChoice.backend} 配置：${configPath}`);
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        log(`已存在配置文件，保留不覆盖：${configPath}`);
      }
    }
  }
  if (renderBrowser && (writeInitialConfig || !reusedExisting)) {
    applyRenderConfigToBackend(layout.backendDir, renderBrowser);
    log(`已写入出图渲染配置（${renderBrowser.mode}）：${configPath}`);
  }
  const manifest = writeManifestFile(layout.manifestPath, { uvPath, backendDir: layout.backendDir, log });
  const settings = writeSettingsFile(layout.settingsPath, {
    consolePort,
    uvPath,
    backendDir: layout.backendDir,
    log,
  });

  log(`Pallas-Bot 单机后端已就绪：${layout.backendDir}`);
  return {
    backendDir: layout.backendDir,
    uvPath,
    manifestPath: layout.manifestPath,
    settingsPath: layout.settingsPath,
    manifest,
    settings,
    renderBrowser,
    version: releaseTag,
    reusedExisting,
  };
}

async function main(argv = process.argv.slice(2), overrides = {}) {
  const layout = overrides.layout || resolveLayout();
  const log = overrides.log || createLogger(layout.logFile);
  try {
    const result = await runInstall({ ...overrides, layout, log });
    log(
      `安装完成：后端 [${result.backendDir}]，模式 [${result.reusedExisting ? "reuse" : "fresh"}]，版本 [${result.version || "existing"}]`,
    );
    return 0;
  } catch (error) {
    log(`安装失败：${error?.message || error}`);
    return 1;
  }
}

if (require.main === module) {
  main()
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}

async function resolveWebuiRelease({
  version = "",
  apiBase = "https://api.github.com",
  githubBase = "https://github.com",
  fetchImpl = globalThis.fetch,
  log = () => {},
  signal,
  network,
} = {}) {
  checkCancelled(signal);
  const repo = "PallasBot/Pallas-Bot-WebUI";
  const tag = normalizeTag(version);
  let release = null;
  try {
    const url = tag
      ? `${apiBase}/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`
      : `${apiBase}/repos/${repo}/releases/latest`;
    release = await fetchJson(url, { fetchImpl, headers: githubApiHeaders(network), signal });
  } catch (error) {
    checkCancelled(signal);
    log(`读取 WebUI Release 元数据失败，将尝试直接下载：${error.message}`);
  }
  if (release) {
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const asset = assets.find((item) => String(item.name || "") === "dist.zip")
      || assets.find((item) => /\.zip$/i.test(String(item.name || "")));
    if (!asset?.browser_download_url) throw new Error("WebUI Release 中缺少 dist.zip 资产");
    return {
      tag: String(release.tag_name || tag),
      url: rewriteDownloadUrl(String(asset.browser_download_url), network?.githubMirror),
      sha256: assetSha256(asset),
    };
  }
  let resolvedTag = tag;
  if (!resolvedTag) {
    const latestUrl = rewriteDownloadUrl(`${githubBase}/${repo}/releases/latest`, network?.githubMirror);
    const response = await fetchImpl(latestUrl, {
      headers: { "User-Agent": USER_AGENT },
      redirect: "follow",
      signal: combineSignal(signal, 30000),
    });
    const isRedirect = response.status >= 300 && response.status < 400;
    if (!response.ok && !isRedirect) throw new Error(`无法获取最新 WebUI Release：HTTP ${response.status}`);
    const match = /\/releases\/tag\/([^/?#]+)/.exec(String(response.headers?.get?.("location") || response.url || ""));
    if (!match) throw new Error("无法解析最新 WebUI 版本");
    resolvedTag = decodeURIComponent(match[1]);
  }
  return {
    tag: resolvedTag,
    url: rewriteDownloadUrl(`${githubBase}/${repo}/releases/download/${encodeURIComponent(resolvedTag)}/dist.zip`, network?.githubMirror),
    sha256: "",
  };
}

const PRESERVED_BOT_ENTRIES = new Set(["data", "local", ".venv", ".git", ".uv-cache"]);

function copyTreePreservingUserFiles(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (PRESERVED_BOT_ENTRIES.has(entry.name) || entry.name === ".env" || entry.name.startsWith(".env.")) continue;
    const src = path.join(srcDir, entry.name);
    const dst = path.join(destDir, entry.name);
    if (entry.name === "config" && entry.isDirectory()) {
      fs.mkdirSync(dst, { recursive: true });
      for (const cfg of fs.readdirSync(src, { withFileTypes: true })) {
        if (cfg.name === "pallas.toml" || cfg.name === "pallas.webui.export.toml") continue;
        fs.cpSync(path.join(src, cfg.name), path.join(dst, cfg.name), { recursive: true, force: true });
      }
      continue;
    }
    fs.cpSync(src, dst, { recursive: true, force: true });
  }
}

async function updateLocalBot({
  backendDir,
  uvPath,
  pythonDir = "",
  platform = process.platform,
  network = {},
  fetchImpl = globalThis.fetch,
  log = () => {},
  signal,
  onProgress,
  syncProject = syncProjectWithUv,
  runProcess: execute = runProcess,
} = {}) {
  checkCancelled(signal);
  if (!isPallasBotDir(backendDir)) throw new Error("当前目录不是有效的 Pallas-Bot 后端目录");
  if (fs.existsSync(path.join(backendDir, ".git"))) {
    throw new Error("当前后端目录为 Git 源码仓库，请使用 git pull 更新，避免覆盖本地开发代码");
  }
  const release = await resolvePallasRelease({ fetchImpl, log, signal, network });
  const token = `${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  const stagingDir = path.join(path.dirname(backendDir), `.bot-update-${token}`);
  fs.mkdirSync(stagingDir, { recursive: true });
  try {
    const archivePath = path.join(stagingDir, `pallas-bot-${release.tag}.tar.gz`);
    log(`正在下载 Pallas-Bot ${release.tag}：${release.url}`);
    await downloadFile(release.url, archivePath, { fetchImpl, log, signal, onProgress });
    await verifyDigest(archivePath, release.sha256, { log });
    const extractDir = path.join(stagingDir, "extract");
    await extractArchive(archivePath, extractDir, { platform, runProcess: (cmd, args) => execute(cmd, args, { signal }) });
    const root = findPallasRoot(extractDir);
    if (!root) throw new Error("更新包缺少 pyproject.toml 与 pallas/ 目录");
    if (platform === "win32") await prepareWindowsSecrets(root, (cmd, args, opts) => execute(cmd, args, { ...opts, signal }), log);
    copyTreePreservingUserFiles(root, backendDir);
    log(`已更新 Pallas-Bot 代码到 ${release.tag}（保留配置与数据）`);
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
  if (uvPath) {
    await syncProject(uvPath, backendDir, { log, runProcess: execute, network, pythonDir, signal, onProgress });
  }
  return { version: release.tag };
}

async function updateLocalWebui({
  backendDir,
  platform = process.platform,
  network = {},
  fetchImpl = globalThis.fetch,
  log = () => {},
  signal,
  onProgress,
  runProcess: execute = runProcess,
} = {}) {
  checkCancelled(signal);
  if (!isPallasBotDir(backendDir)) throw new Error("当前目录不是有效的 Pallas-Bot 后端目录");
  const release = await resolveWebuiRelease({ fetchImpl, log, signal, network });
  const webuiRoot = path.join(backendDir, "data", "pb_webui");
  const targetDir = path.join(webuiRoot, "public-react");
  const token = `${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  const stagingDir = path.join(webuiRoot, `.webui-update-${token}`);
  fs.mkdirSync(stagingDir, { recursive: true });
  try {
    const archivePath = path.join(stagingDir, `webui-${release.tag}.zip`);
    log(`正在下载控制台 WebUI ${release.tag}：${release.url}`);
    await downloadFile(release.url, archivePath, { fetchImpl, log, signal, onProgress });
    await verifyDigest(archivePath, release.sha256, { log });
    const extractDir = path.join(stagingDir, "extract");
    await extractArchive(archivePath, extractDir, { platform, runProcess: (cmd, args) => execute(cmd, args, { signal }) });
    const indexPath = findFileByBasename(extractDir, "index.html", 2);
    if (!indexPath) throw new Error("WebUI 更新包中未找到 index.html");
    const sourceDir = path.dirname(indexPath);
    const backupDir = path.join(webuiRoot, `.public-react-bak-${token}`);
    const hadTarget = fs.existsSync(targetDir);
    try {
      if (hadTarget) fs.renameSync(targetDir, backupDir);
      fs.renameSync(sourceDir, targetDir);
      if (hadTarget) fs.rmSync(backupDir, { recursive: true, force: true });
    } catch (err) {
      if (hadTarget && fs.existsSync(backupDir) && !fs.existsSync(targetDir)) {
        fs.renameSync(backupDir, targetDir);
      }
      throw err;
    }
    log(`已更新控制台 WebUI 到 ${release.tag}`);
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
  return { version: release.tag };
}

async function downloadDesktopUpdate({
  update,
  destDir,
  fetchImpl = globalThis.fetch,
  signal,
  log = () => {},
  onProgress,
} = {}) {
  checkCancelled(signal);
  const asset = update?.asset;
  if (!asset || !asset.url || !asset.name) {
    throw new Error("当前版本未提供可自动下载的安装包，请前往 GitHub 发布页手动下载");
  }
  const safeName = path.basename(String(asset.name));
  if (!safeName || safeName !== asset.name || /[\\/]/.test(safeName) || safeName === "." || safeName === "..") {
    throw new Error(`无效的安装包文件名：${asset.name}`);
  }
  if (!isTrustedDownloadUrl(asset.url)) {
    throw new Error(`拒绝不受信任的更新下载地址：${asset.url}`);
  }
  let expectedSha256 = String(asset.sha256 || "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(expectedSha256)) {
    expectedSha256 = "";
    if (asset.checksumsUrl && isTrustedDownloadUrl(asset.checksumsUrl)) {
      log(`正在获取校验清单：${asset.checksumsUrl}`);
      const response = await fetchImpl(asset.checksumsUrl, {
        headers: { "User-Agent": USER_AGENT },
        redirect: "follow",
        signal: combineSignal(signal, 30000),
      });
      if (response.ok) {
        const text = typeof response.text === "function"
          ? await response.text()
          : await new Response(response.body).text();
        expectedSha256 = parseSha256Sums(text, safeName);
      }
    }
  }
  if (!/^[0-9a-f]{64}$/.test(expectedSha256)) {
    throw new Error("缺少有效的 SHA-256 校验值，已中止自动更新，请前往 GitHub 发布页手动核对下载");
  }

  fs.mkdirSync(destDir, { recursive: true });
  const token = `${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  const tmpPath = path.join(destDir, `.${safeName}.tmp-${token}`);
  const finalPath = path.join(destDir, safeName);
  try {
    log(`正在下载桌面端更新：${asset.url}`);
    await downloadFile(asset.url, tmpPath, { fetchImpl, log, signal, onProgress });
    await verifyDigest(tmpPath, expectedSha256, { log });
    try {
      fs.rmSync(finalPath, { force: true });
    } catch {
      /* ignore locked target before rename */
    }
    fs.renameSync(tmpPath, finalPath);
    log(`桌面端更新包已就绪并通过 SHA-256 校验：${finalPath}`);
    return {
      filePath: finalPath,
      fileName: safeName,
      sha256: expectedSha256,
      installMode: asset.installMode || "nsis",
      tag: update.tag || "",
      version: update.version || "",
    };
  } catch (error) {
    fs.rmSync(tmpPath, { force: true });
    throw error;
  }
}

module.exports = {
  DEFAULT_BACKEND_ARGS,
  DEFAULT_CONSOLE_URL,
  DEFAULT_PORTS,
  PALLAS_REPO,
  UV_REPO,
  assetSha256,
  buildNetworkEnv,
  checkCancelled,
  combineSignal,
  downloadDesktopUpdate,
  killChildTree,
  rewriteDownloadUrl,
  syncProjectWithUv,
  createLogger,
  downloadFile,
  ensureBundledPython,
  ensureUv,
  extractArchive,
  findPallasRoot,
  findUvBinary,
  hasInstalledPython,
  hasSqliteSupport,
  inspectExistingBackend,
  isPallasBotDir,
  loadSeedManifest,
  main,
  minimalPallasConfig,
  normalizeDbBackend,
  normalizeTag,
  pathKey,
  pendingSyncDirs,
  readDbChoice,
  resolveLayout,
  resolvePallasRelease,
  resolveUvRelease,
  resolveWebuiRelease,
  runInstall,
  runProcess,
  sha256File,
  tomlString,
  updateLocalBot,
  updateLocalWebui,
  uvAssetFor,
  verifyDigest,
};
