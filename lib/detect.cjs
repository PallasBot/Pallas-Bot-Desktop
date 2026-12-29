"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { parseArgsString } = require("./config.cjs");

function isPallasBotDir(dir) {
  if (!dir) return false;
  try {
    const resolved = path.resolve(String(dir));
    if (!fs.statSync(resolved).isDirectory()) return false;
    const hasProject =
      fs.existsSync(path.join(resolved, "pyproject.toml")) ||
      fs.existsSync(path.join(resolved, "bot.py"));
    const hasPackage = fs.existsSync(path.join(resolved, "pallas"));
    return hasProject && hasPackage;
  } catch {
    return false;
  }
}

function normalizeManifest(raw, manifestPath) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const dirInput = String(
    raw.backendDir ?? raw.backendCwd ?? raw.installDir ?? raw.dir ?? raw.path ?? "",
  ).trim();
  if (!dirInput) return null;
  const manifestDir = path.dirname(manifestPath);
  const backendDir = path.isAbsolute(dirInput)
    ? path.resolve(dirInput)
    : path.resolve(manifestDir, dirInput);
  const backendCommand = String(
    raw.backendCommand ?? raw.command ?? raw.uvPath ?? "",
  ).trim();
  const backendArgs = parseArgsString(raw.backendArgs ?? raw.args);
  return { backendDir, backendCommand, backendArgs, manifestPath };
}

function readManifest(filePath) {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    return normalizeManifest(JSON.parse(raw), filePath);
  } catch {
    return null;
  }
}

function manifestPathsFor({ platform = process.platform, env = process.env, homeDir = os.homedir() } = {}) {
  const p = platform !== "win32" && String(homeDir).startsWith("/") ? path.posix : path;
  const paths = [];
  if (env.PALLAS_INSTALL_MANIFEST) paths.push(env.PALLAS_INSTALL_MANIFEST);
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA || p.join(homeDir, "AppData", "Local");
    const appData = env.APPDATA || p.join(homeDir, "AppData", "Roaming");
    const programData = env.ProgramData || env.PROGRAMDATA || localAppData;
    paths.push(
      p.join(localAppData, "PallasBot", "install.json"),
      p.join(localAppData, "Pallas-Bot", "install.json"),
      p.join(appData, "PallasBot", "install.json"),
      p.join(programData, "PallasBot", "install.json"),
    );
  } else if (platform === "darwin") {
    paths.push(
      p.join(homeDir, ".config", "pallas-bot", "install.json"),
      p.join(homeDir, "Library", "Application Support", "pallas-bot", "install.json"),
    );
  } else {
    paths.push(
      p.join(homeDir, ".config", "pallas-bot", "install.json"),
      "/etc/pallas-bot/install.json",
    );
  }
  return [...new Set(paths.map((item) => p.resolve(item)))];
}

function commonBackendDirs({ platform = process.platform, env = process.env, homeDir = os.homedir() } = {}) {
  const dirs = [];
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA || path.join(homeDir, "AppData", "Local");
    const programFiles = env.ProgramFiles || env.PROGRAMFILES;
    dirs.push(
      path.join(localAppData, "Programs", "Pallas-Bot"),
      path.join(localAppData, "Programs", "PallasBot"),
      path.join(localAppData, "PallasBot"),
      path.join(localAppData, "Pallas-Bot"),
      path.join(homeDir, "Pallas-Bot"),
      path.join(homeDir, "PallasBot"),
    );
    if (programFiles) {
      dirs.push(path.join(programFiles, "Pallas-Bot"), path.join(programFiles, "PallasBot"));
    }
  } else if (platform === "darwin") {
    dirs.push(
      path.join(homeDir, "Pallas-Bot"),
      path.join(homeDir, "PallasBot"),
      "/Applications/Pallas-Bot",
      path.join(homeDir, "Applications", "Pallas-Bot"),
    );
  } else {
    dirs.push(
      path.join(homeDir, "Pallas-Bot"),
      path.join(homeDir, "PallasBot"),
      path.join(homeDir, "pallas-bot"),
      "/opt/Pallas-Bot",
      "/opt/pallas-bot",
    );
  }
  return [...new Set(dirs.map((item) => path.resolve(item)))];
}

const registryKeys = ["HKCU\\Software\\PallasBot", "HKLM\\Software\\PallasBot"];
const registryValues = ["InstallDir", "BackendDir", "InstallPath"];
const registryTimeoutMs = 1500;

function registryInstallDir(output, value) {
  const match = output.match(new RegExp(`${value}\\s+REG_[A-Z_]+\\s+(.+)`, "i"));
  return match?.[1]?.trim() || "";
}

function readWindowsRegistryInstallDir() {
  if (process.platform !== "win32") return "";
  const { execFileSync } = require("node:child_process");
  for (const key of registryKeys) {
    for (const value of registryValues) {
      try {
        const output = execFileSync("reg", ["query", key, "/v", value], {
          encoding: "utf8",
          windowsHide: true,
          timeout: registryTimeoutMs,
          stdio: ["ignore", "pipe", "ignore"],
        });
        const dir = registryInstallDir(output, value);
        if (dir) return dir;
      } catch {
        /* key/value missing */
      }
    }
  }
  return "";
}

async function readWindowsRegistryInstallDirAsync({ platform = process.platform, readRegistryAsync } = {}) {
  if (platform !== "win32") return "";
  if (readRegistryAsync) return readRegistryAsync();
  const { execFile } = require("node:child_process");
  for (const key of registryKeys) {
    for (const value of registryValues) {
      try {
        const output = await new Promise((resolve, reject) => {
          // execFile terminates the child if the query times out.
          const pending = execFile("reg", ["query", key, "/v", value], {
            encoding: "utf8",
            windowsHide: true,
            timeout: registryTimeoutMs,
          }, (error, stdout) => error ? reject(error) : resolve(stdout));
          pending.stdin?.end();
        });
        const dir = registryInstallDir(output, value);
        if (dir) return dir;
      } catch {
        /* the query failed, timed out, or the key/value is missing */
      }
    }
  }
  return "";
}

function pathKey(dir, platform = process.platform) {
  const resolved = path.resolve(String(dir));
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

function defaultBackendLaunch() {
  return { command: "uv", args: ["run", "pallas", "daemon"] };
}

function* probeBackendInstallation({
  platform = process.platform,
  env = process.env,
  homeDir = os.homedir(),
  explicitCwd = "",
  appDir = "",
  manifestPaths = manifestPathsFor({ platform, env, homeDir }),
  validateDir = isPallasBotDir,
} = {}) {
  const manifests = manifestPaths
    .map((filePath) => readManifest(filePath))
    .filter(Boolean);
  const manifestByDir = new Map();
  for (const manifest of manifests) {
    const key = pathKey(manifest.backendDir, platform);
    if (!manifestByDir.has(key)) manifestByDir.set(key, manifest);
  }

  const tried = new Set();
  const tryDir = (dir, source, manifestOverride) => {
    if (!dir) return null;
    const resolved = path.resolve(String(dir));
    const key = pathKey(resolved, platform);
    if (tried.has(key)) return null;
    tried.add(key);
    if (!validateDir(resolved)) return null;
    const manifest = manifestOverride || manifestByDir.get(key);
    return {
      source,
      backendDir: resolved,
      backendCommand: manifest?.backendCommand || "",
      backendArgs: manifest?.backendArgs || [],
    };
  };

  const tryCandidate = (dir, source) => {
    if (!dir) return null;
    return tryDir(dir, source);
  };

  const fromExplicit = tryCandidate(explicitCwd, "settings");
  if (fromExplicit) return fromExplicit;

  const fromEnvHome = tryCandidate(env.PALLAS_BOT_HOME, "env");
  if (fromEnvHome) return fromEnvHome;

  const fromEnvCwd = tryCandidate(env.PALLAS_BACKEND_CWD, "env");
  if (fromEnvCwd) return fromEnvCwd;

  for (const manifest of manifests) {
    const hit = tryDir(manifest.backendDir, `manifest:${manifest.manifestPath}`, manifest);
    if (hit) return hit;
  }

  if (platform === "win32") {
    const registryDir = yield;
    const hit = tryCandidate(registryDir, "registry");
    if (hit) return hit;
  }

  const fromAppDir = tryCandidate(appDir, "app-dir");
  if (fromAppDir) return fromAppDir;

  for (const dir of commonBackendDirs({ platform, env, homeDir })) {
    const hit = tryDir(dir, "common");
    if (hit) return hit;
  }

  return null;
}

function detectBackendInstallation(options = {}) {
  const { readRegistry = readWindowsRegistryInstallDir } = options;
  const probe = probeBackendInstallation(options);
  const first = probe.next();
  return first.done ? first.value : probe.next(readRegistry?.()).value;
}

async function detectBackendInstallAsync(options = {}) {
  const probe = probeBackendInstallation(options);
  const first = probe.next();
  if (first.done) return first.value;
  return probe.next(await readWindowsRegistryInstallDirAsync(options)).value;
}

module.exports = {
  commonBackendDirs,
  defaultBackendLaunch,
  detectBackendInstallation,
  detectBackendInstall: detectBackendInstallation,
  detectBackendInstallAsync,
  isPallasBotDir,
  manifestPathsFor,
  normalizeManifest,
  readManifest,
  readWindowsRegistryInstallDir,
  readWindowsRegistryInstallDirAsync,
};
