"use strict";

const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const { DEFAULT_CONSOLE_URL } = require("./config.cjs");

const PORTS = { postgresql: 5432, mongodb: 27017 };
const INSTALL_MARKER = "desktop-installed";
const PYPI_MIRRORS = {
  official: "",
  tuna: "https://pypi.tuna.tsinghua.edu.cn/simple",
  aliyun: "https://mirrors.aliyun.com/pypi/simple/",
};
const STAGES = {
  connection: "正在检查本机是否已有运行中的后端",
  backend: "正在下载并解压 Pallas-Bot",
  uv: "正在准备 uv",
  dependencies: "正在安装 Python 和运行依赖",
  browser: "正在准备高清出图浏览器",
  configure: "正在保存本地配置",
};

// Only known stage labels and actionable messages go to the renderer.
function setupStatus(phase, stage, reuseConfig, failureCode, progress = null) {
  const status = { phase, step: stage, stage: STAGES[stage], reuseConfig };
  if (progress && typeof progress === "object") {
    const clean = {};
    if (Number.isFinite(progress.percent)) {
      clean.percent = Math.max(0, Math.min(100, Math.round(progress.percent)));
    }
    if (typeof progress.detail === "string" && progress.detail.trim()) {
      clean.detail = progress.detail.trim().slice(0, 140);
    }
    if (Object.keys(clean).length > 0) status.progress = clean;
  }
  if (phase === "error") {
    status.error = {
      connection: "无法完成连接检查。可以重新检查，或打开日志查看详情。",
      backend: "未能准备 Pallas-Bot。请检查网络或代理设置与目录权限，再重试。",
      uv: "未能准备运行工具 uv。请检查网络或代理设置与目录权限，再重试。",
      dependencies: "未能安装 Python 或运行依赖。可尝试切换国内镜像或代理，再打开日志查看原因。",
      browser: "未能准备高清出图浏览器。可稍后在桌面设置中重试，或先切换为 Pillow 渲染。",
      configure: "未能保存本地配置。请检查文件权限和可用空间，再重试。",
    }[stage];
    if (failureCode === "BACKEND_DIR_OCCUPIED") {
      status.error = "后端目录已有其他文件，未覆盖。请先备份并移走这些文件，或选择已有的后端安装目录。";
    }
    if (failureCode === "SQLITE_UNSUPPORTED") {
      status.error = "此版本不支持 SQLite。可改用已有的 PostgreSQL / MongoDB，或换用支持 SQLite 的 Bot 版本。";
    }
    if (failureCode === "PORT_OCCUPIED") {
      status.error = "控制台端口已被其他程序占用。请在网络与高级选项中更换端口。";
    }
    if (failureCode === "SETUP_CANCELLED") {
      status.error = "已取消准备。可以调整选项后重新开始。";
    }
  }
  return status;
}

function installedWindows({ platform, packaged, env, resourcesPath, exists = fs.existsSync }) {
  return platform === "win32" && packaged && !env.PORTABLE_EXECUTABLE_FILE &&
    !env.PORTABLE_EXECUTABLE_DIR && Boolean(resourcesPath) &&
    exists(path.join(resourcesPath, INSTALL_MARKER));
}

function isCurrentUserInstall(resourcesPath) {
  try {
    return fs.readFileSync(path.join(resourcesPath, INSTALL_MARKER), "utf8").trim() === "CurrentUser";
  } catch {
    return false;
  }
}

function canOfferSetup({ installed, config, connected, detected }) {
  return Boolean(installed && !connected && !detected && config?.consoleUrl === DEFAULT_CONSOLE_URL &&
    !config.backendCwd && !config.backendCommand && !config.localBackendOverride);
}

function trustedSetupSender(event, webContents, loadingUrl) {
  const frame = event.senderFrame;
  return Boolean(webContents && event.sender === webContents && frame &&
    frame === webContents.mainFrame && frame.url === loadingUrl);
}

function validateSetupChoice(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("请选择数据库类型。");
  const { backend } = input;
  if (backend === "sqlite") return { backend };
  if (backend !== "postgresql" && backend !== "mongodb") throw new Error("不支持该数据库类型。");
  function field(key, label, max, trim = true) {
    const value = input[key] ?? "";
    if (typeof value !== "string" || value.length > max || /[\x00-\x1F\x7F]/.test(value) ||
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value)) {
      throw new Error(`${label}格式无效。`);
    }
    return trim ? value.trim() : value;
  }
  const host = field("host", "主机地址", 253);
  const ipHost = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (!net.isIP(ipHost) && !/^[a-z0-9](?:[a-z0-9_-]{0,62})(?:\.[a-z0-9](?:[a-z0-9_-]{0,62}))*\.?$/i.test(host)) {
    throw new Error("请填写主机名或 IP 地址，不要带协议或端口。");
  }
  const suppliedPort = input.port ?? "";
  const portText = typeof suppliedPort === "number" ? String(suppliedPort) : field("port", "端口", 5);
  const port = portText === "" ? PORTS[backend] : Number(portText);
  if ((portText && !/^[0-9]{1,5}$/.test(portText)) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("端口必须在 1–65535 之间。");
  }
  const name = field("name", "数据库名", 128);
  const user = field("user", "用户名", 256);
  const password = field("password", "密码", 1024, false);
  if (!name) throw new Error("请填写数据库名。");
  if (backend === "postgresql" && !user) throw new Error("请填写 PostgreSQL 用户名。");
  if (backend === "mongodb" && password && !user) throw new Error("填写 MongoDB 密码时也需要用户名。");
  return { backend, host: ipHost, port, name, user, password };
}

// https://fetch.spec.whatwg.org/#port-blocking
const BAD_PORTS = new Set([
  0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79,
  87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139,
  143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548,
  554, 556, 563, 587, 601, 636, 989, 990, 993, 995,
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566,
  6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);

function validateConsolePort(value = 8088) {
  const port = ["number", "string"].includes(typeof value) && /^\d{1,5}$/.test(value) ? Number(value) : NaN;
  if (BAD_PORTS.has(port)) {
    throw new Error("该端口被浏览器安全策略禁止使用，请换一个端口");
  }
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error("控制台端口必须是 1024–65535 之间的整数。");
  }
  return port;
}

function validateSetupOptions(input) {
  const { superusers = "", backendDir, consolePort, network, enableHtmlRender = true } = input;
  const users = typeof superusers === "string" ? superusers.split(/[,，\s]+/).filter(Boolean) : superusers;
  if (!Array.isArray(users) || users.some(user => typeof user !== "string" || !/^\d{5,15}$/.test(user))) {
    throw new Error("管理员 QQ 须为 5–15 位数字，多个号码用逗号或空格分隔。");
  }
  if (backendDir !== undefined && (typeof backendDir !== "string" || !backendDir.trim() || /[\x00-\x1f\x7f]/.test(backendDir))) {
    throw new Error("后端目录格式无效。");
  }
  return {
    superusers: [...new Set(users)],
    backendDir,
    consolePort: validateConsolePort(consolePort),
    network: validateNetworkOptions(network),
    enableHtmlRender: Boolean(enableHtmlRender),
  };
}

const MAX_WINDOWS_BACKEND_DIR_LENGTH = 110;

function validateBackendDir(dir, appDir, inspect, { platform = process.platform } = {}) {
  const state = inspect(dir);
  if (state === "unknown") throw new Error("目录已有其他文件，请选择空目录或已有的 Pallas-Bot 目录。");
  let parent = dir;
  while (!fs.existsSync(parent)) {
    const next = path.dirname(parent);
    if (next === parent) throw new Error("无法访问后端目录。");
    parent = next;
  }
  fs.accessSync(parent, fs.constants.W_OK);
  const target = path.resolve(fs.realpathSync(parent), path.relative(parent, dir));
  const app = fs.realpathSync(appDir);
  const contains = (base, child) => {
    const relative = path.relative(base, child);
    return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`);
  };
  if (contains(app, target) || contains(target, app)) throw new Error("后端目录不能与桌面应用安装目录重叠。");
  if (platform === "win32" && target.length > MAX_WINDOWS_BACKEND_DIR_LENGTH) {
    throw new Error(`后端目录路径过长（超过 ${MAX_WINDOWS_BACKEND_DIR_LENGTH} 个字符），Windows 下可能导致 Python 依赖加载失败，请选择更短的路径（例如 C:\\PallasBot）。`);
  }
  return target;
}

function webuiPort(dir) {
  for (const folder of ["data/pallas_config", "config", "data"]) {
    const file = path.join(dir, folder, "webui.json");
    if (!fs.existsSync(file)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(file, "utf8"));
      const port = data?.env?.PORT ?? data?.env?.port ?? data?.port;
      if (["number", "string"].includes(typeof port) && /^\d{1,5}$/.test(port) &&
          Number(port) >= 1024 && Number(port) <= 65535) return port;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return null;
}

function existingConsolePort(dir) {
  const override = webuiPort(dir);
  if (override !== null) return validateConsolePort(override);
  const env = path.join(dir, ".env");
  if (fs.existsSync(env)) {
    const { PORT } = require("node:util").parseEnv(fs.readFileSync(env, "utf8"));
    if (PORT) {
      try {
        return validateConsolePort(PORT);
      } catch {
        /* ignore invalid legacy .env PORT and fall back to pallas.toml */
      }
    }
  }
  const file = path.join(dir, "config", "pallas.toml");
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  const section = text.split(/^\s*\[bootstrap\]\s*(?:#.*)?$/m)[1]?.split(/^\s*\[/m)[0];
  const root = text.split(/^\s*\[/m)[0];
  const port = section?.match(/^\s*port\s*=\s*(?:["'](\d+)["']|(\d(?:_?\d)*))\s*(?:#.*)?$/m) ??
    root.match(/^\s*bootstrap\s*\.\s*port\s*=\s*(?:["'](\d+)["']|(\d(?:_?\d)*))\s*(?:#.*)?$/m);
  const matched = port ? (port[1] ?? port[2]) : undefined;
  return validateConsolePort(matched?.replaceAll("_", ""));
}

function isPallasHealth(payload) {
  return payload?.ok === true && typeof payload.pallas_bot === "string";
}

async function checkSetupPort(value, signal) {
  const port = validateConsolePort(value);
  return new Promise(resolve => {
    const request = http.get({ host: "127.0.0.1", port, path: "/pallas/api/health", agent: false, signal }, response => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", chunk => {
        body += chunk;
        if (body.length > 65536) request.destroy(new Error("health response too large"));
      });
      response.on("error", () => resolve("occupied"));
      response.on("end", () => {
        try {
          resolve(response.statusCode === 200 && isPallasHealth(JSON.parse(body)) ? "pallas" : "occupied");
        } catch {
          resolve("occupied");
        }
      });
    });
    const timer = setTimeout(() => request.destroy(new Error("timeout")), 2000);
    request.on("close", () => clearTimeout(timer));
    request.on("error", error => resolve(error.code === "ECONNREFUSED" ? "free" : "occupied"));
  });
}

function validateUrlField(raw, label, { allowHttp = false, allowSocks = false } = {}) {
  if (raw != null && typeof raw !== "string") throw new Error(`${label}格式无效。`);
  const text = String(raw ?? "").trim();
  if (!text) return "";
  if (text.length > 512 || /[\x00-\x1F\x7F]/.test(text)) {
    throw new Error(`${label}格式无效。`);
  }
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error(`${label}必须是完整的 URL。`);
  }
  const isLoopback = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]";
  const isSocks = allowSocks && (parsed.protocol === "socks5:" || parsed.protocol === "socks5h:");
  const protocolOk = parsed.protocol === "https:" || (parsed.protocol === "http:" && (allowHttp || isLoopback)) || isSocks;
  if (!protocolOk) {
    throw new Error(allowSocks
      ? `${label}仅支持 http://、https:// 或 socks5://。`
      : allowHttp ? `${label}仅支持 http:// 或 https://。` : `${label}必须使用 https://。`);
  }
  const prefixRe = allowSocks ? /^(?:https?|socks5h?):\/\//i : /^https?:\/\//i;
  if (!prefixRe.test(text) || parsed.search || parsed.hash ||
      ((allowHttp || allowSocks) ? (parsed.pathname !== "/" && parsed.pathname !== "") : parsed.username || parsed.password)) {
    throw new Error(`${label}格式无效。`);
  }
  try {
    decodeURIComponent(parsed.username);
    decodeURIComponent(parsed.password);
  } catch {
    throw new Error(`${label}凭据编码无效。`);
  }
  return parsed.toString();
}

function validateNetworkOptions(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { mirrorPreset: "official", pypiIndex: "", githubMirror: "", proxyUrl: "", githubToken: "" };
  }
  const presetRaw = String(input.mirrorPreset ?? "official").trim().toLowerCase();
  const mirrorPreset = ["official", "tuna", "aliyun", "custom"].includes(presetRaw) ? presetRaw : "official";
  const pypiIndex = mirrorPreset === "custom"
    ? validateUrlField(input.pypiIndex, "PyPI 镜像地址")
    : PYPI_MIRRORS[mirrorPreset];
  if (mirrorPreset === "custom" && !pypiIndex) {
    throw new Error("选择自定义镜像时请填写 PyPI 镜像地址。");
  }
  const githubMirror = validateUrlField(input.githubMirror, "GitHub 加速前缀");
  const proxyUrl = validateUrlField(input.proxyUrl, "代理地址", { allowHttp: true, allowSocks: true });
  const rawToken = input.githubToken ?? "";
  if (typeof rawToken !== "string" || rawToken.length > 256 || /[\x00-\x20\x7F]/.test(rawToken)) {
    throw new Error("GitHub 令牌格式无效，请勿包含空格或换行。");
  }
  const githubToken = rawToken.trim();
  return { mirrorPreset, pypiIndex, githubMirror, proxyUrl, githubToken };
}

function scrubSetupLog(message, choice, network) {
  const secrets = [];
  if (choice?.password) secrets.push(choice.password);
  if (choice?.githubToken) secrets.push(choice.githubToken);
  if (network?.githubToken) secrets.push(network.githubToken);
  if (network?.proxyUrl) {
    try {
      const parsed = new URL(network.proxyUrl);
      if (parsed.username) secrets.push(decodeURIComponent(parsed.username), parsed.username);
      if (parsed.password) secrets.push(decodeURIComponent(parsed.password), parsed.password);
    } catch {
      /* ignore invalid url */
    }
  }
  if (secrets.length === 0) return String(message);
  const variants = [...new Set(secrets.flatMap((secret) => [
    secret,
    encodeURIComponent(secret),
    JSON.stringify(secret).slice(1, -1),
  ]))].filter(Boolean).sort((a, b) => b.length - a.length);
  return variants.reduce((result, value) => result.split(value).join("[已隐藏]"), String(message));
}

module.exports = {
  PYPI_MIRRORS,
  STAGES,
  canOfferSetup,
  checkSetupPort,
  isPallasHealth,
  validateSetupOptions,
  validateConsolePort,
  validateBackendDir,
  existingConsolePort,
  installedWindows,
  isCurrentUserInstall,
  scrubSetupLog,
  setupStatus,
  trustedSetupSender,
  validateNetworkOptions,
  validateSetupChoice,
};
