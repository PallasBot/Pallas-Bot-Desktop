"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  downloadFile,
  extractArchive,
  resolvePallasRelease,
  resolveUvRelease,
  runProcess,
  sha256File,
  uvAssetFor,
  verifyDigest,
} = require("../installer/bootstrap.cjs");

const DEFAULT_PYTHON_VERSION = "3.12";

function normalizeArch(arch) {
  if (arch === "amd64") return "x64";
  if (arch === "aarch64") return "arm64";
  return String(arch || process.arch);
}

function findFileByName(dir, basename, depth = 3) {
  if (depth < 0 || !fs.existsSync(dir)) return "";
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name === basename) return full;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const found = findFileByName(path.join(dir, entry.name), basename, depth - 1);
    if (found) return found;
  }
  return "";
}

function parseArgs(argv) {
  const options = {
    outDir: path.resolve("build-seed"),
    platform: process.platform,
    arch: process.arch,
    botVersion: process.env.PALLAS_BOT_VERSION || "",
    uvVersion: process.env.PALLAS_UV_VERSION || "",
    pythonVersion: process.env.PALLAS_PYTHON_VERSION || DEFAULT_PYTHON_VERSION,
    skipPython: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--out" && argv[i + 1]) options.outDir = path.resolve(argv[++i]);
    else if (arg === "--platform" && argv[i + 1]) options.platform = argv[++i];
    else if (arg === "--arch" && argv[i + 1]) options.arch = argv[++i];
    else if (arg === "--bot-version" && argv[i + 1]) options.botVersion = argv[++i];
    else if (arg === "--uv-version" && argv[i + 1]) options.uvVersion = argv[++i];
    else if (arg === "--python-version" && argv[i + 1]) options.pythonVersion = argv[++i];
    else if (arg === "--skip-python") options.skipPython = true;
    else throw new Error(`未知参数：${arg}`);
  }
  return options;
}

async function bundlePython({
  uvArchivePath,
  outDir,
  platform,
  arch,
  pythonVersion,
  env,
  log,
  runProcess: execute,
}) {
  const { binaryName } = uvAssetFor(platform, arch);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "pallas-seed-py-"));
  try {
    const uvExtractDir = path.join(workDir, "uv");
    await extractArchive(uvArchivePath, uvExtractDir, { platform, runProcess: execute });
    const uvBin = findFileByName(uvExtractDir, binaryName, 3);
    if (!uvBin) throw new Error(`uv 压缩包中未找到 ${binaryName}`);

    const pythonInstallDir = path.join(workDir, "python");
    fs.mkdirSync(pythonInstallDir, { recursive: true });
    log(`正在使用 uv 准备独立 Python ${pythonVersion}...`);
    await execute(uvBin, ["python", "install", pythonVersion, "--install-dir", pythonInstallDir], {
      env: { ...env, UV_PYTHON_INSTALL_DIR: pythonInstallDir, UV_PYTHON_PREFERENCE: "only-managed" },
      log,
      streamOutput: true,
    });
    const installedEntries = fs.readdirSync(pythonInstallDir).filter((name) => !name.startsWith("."));
    if (installedEntries.length === 0) {
      throw new Error(`uv python install 未在 ${pythonInstallDir} 中生成 Python 安装目录`);
    }

    const fileName = `python-${pythonVersion}.tar.gz`;
    const archivePath = path.join(outDir, fileName);
    log(`正在打包独立 Python 运行时：${fileName}`);
    await execute("tar", ["-czf", archivePath, "-C", pythonInstallDir, ...installedEntries], { log });
    const sha256 = await sha256File(archivePath);
    log(`独立 Python 打包完成：${fileName} (${sha256.slice(0, 12)})`);
    return { version: pythonVersion, file: fileName, sha256 };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

async function prepareSeed({
  outDir = path.resolve("build-seed"),
  platform = process.platform,
  arch = process.arch,
  botVersion = "",
  uvVersion = "",
  pythonVersion = DEFAULT_PYTHON_VERSION,
  skipPython = false,
  apiBase = "https://api.github.com",
  githubBase = "https://github.com",
  env = process.env,
  fetchImpl = globalThis.fetch,
  log = (msg) => console.log(`[seed] ${msg}`),
  runProcess: execute = runProcess,
  bundlePythonImpl = bundlePython,
} = {}) {
  const normalizedArch = normalizeArch(arch);
  const githubToken = String(env?.GITHUB_TOKEN || env?.GH_TOKEN || "").trim();
  const network = githubToken ? { githubToken } : undefined;
  const resolvedOut = path.resolve(outDir);
  const token = `${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  const stagingDir = path.join(path.dirname(resolvedOut), `.seed-staging-${token}`);
  fs.mkdirSync(stagingDir, { recursive: true });

  try {
    const botRelease = await resolvePallasRelease({
      version: botVersion,
      apiBase,
      githubBase,
      fetchImpl,
      log,
      network,
    });
    const botFile = path.posix.basename(new URL(botRelease.url).pathname) || `pallas-bot-${botRelease.tag}.tar.gz`;
    const botPath = path.join(stagingDir, botFile);
    log(`正在下载 Pallas-Bot [${botRelease.tag}]：${botRelease.url}`);
    await downloadFile(botRelease.url, botPath, { fetchImpl, log });
    await verifyDigest(botPath, botRelease.sha256, { log });
    const botSha256 = await sha256File(botPath);

    const uvRelease = await resolveUvRelease({
      platform,
      arch: normalizedArch,
      version: uvVersion,
      apiBase,
      githubBase,
      fetchImpl,
      log,
      network,
    });
    const uvFile = path.posix.basename(new URL(uvRelease.url).pathname) || uvAssetFor(platform, normalizedArch).assetName;
    const uvPath = path.join(stagingDir, uvFile);
    log(`正在下载 uv：${uvRelease.url}`);
    await downloadFile(uvRelease.url, uvPath, { fetchImpl, log });
    await verifyDigest(uvPath, uvRelease.sha256, { log });
    const uvSha256 = await sha256File(uvPath);

    let python = null;
    if (!skipPython) {
      python = await bundlePythonImpl({
        uvArchivePath: uvPath,
        outDir: stagingDir,
        platform,
        arch: normalizedArch,
        pythonVersion,
        env,
        log,
        runProcess: execute,
      });
    }

    const manifest = {
      schemaVersion: 1,
      platform,
      arch: normalizedArch,
      createdAt: new Date().toISOString(),
      bot: {
        tag: botRelease.tag,
        file: botFile,
        sha256: botSha256,
      },
      uv: {
        version: uvVersion || "",
        file: uvFile,
        sha256: uvSha256,
      },
      ...(python ? { python } : {}),
    };
    fs.writeFileSync(path.join(stagingDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

    fs.rmSync(resolvedOut, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
    fs.renameSync(stagingDir, resolvedOut);
    log(`离线种子准备完成：${resolvedOut}（Bot ${manifest.bot.tag}${python ? ` + Python ${python.version}` : ""} + uv）`);
    return { outDir: resolvedOut, manifest };
  } catch (error) {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    throw error;
  }
}

if (require.main === module) {
  prepareSeed(parseArgs(process.argv.slice(2)))
    .then(() => process.exit(0))
    .catch((error) => {
      console.error(`[seed] 失败：${error?.message || error}`);
      process.exit(1);
    });
}

module.exports = {
  DEFAULT_PYTHON_VERSION,
  bundlePython,
  normalizeArch,
  parseArgs,
  prepareSeed,
};
