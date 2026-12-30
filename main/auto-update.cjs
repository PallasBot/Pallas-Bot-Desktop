"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const { once } = require("node:events");

function matchesInstaller(update, arch = "x64") {
  const { asset, tag, version } = update;
  const name = `Pallas-Bot-Setup-${version}-${arch}.exe`;
  const base = `https://github.com/PallasBot/Pallas-Bot-Desktop/releases/download/${tag}/`;
  return tag === `v${version}` && asset.installMode === "nsis" && asset.name === name &&
    asset.url === base + name && (!asset.checksumsUrl || asset.checksumsUrl === base + "SHA256SUMS.txt");
}

function createAutoUpdate({ api, state, timers, process, electron: { app }, spawnInstaller }) {
  const marker = () => path.join(app.getPath("userData"), "desktop-update-resume.json");
  let checkTimer;
  let blockedVersion;
  let retryTimer;

  function connectionId() {
    return createHash("sha256").update(state.config.consoleUrl).digest("hex");
  }

  function canAutoUpdate() {
    return api.desktopInstallMode() === "nsis" && state.installLayout?.currentUser === true;
  }

  function consumeUpdateResume(argv) {
    if (api.desktopInstallMode() !== "nsis" || state.config.smokeTest) return;
    try {
      if (!fs.existsSync(marker())) return;
      const contents = fs.readFileSync(marker(), "utf8");
      fs.unlinkSync(marker());
      const record = JSON.parse(contents);
      if (record.version !== app.getVersion()) {
        blockedVersion = record.version;
        api.log("desktop update did not reach the expected version");
        return;
      }
      if (argv.includes("--updated") && Date.now() - record.time < 30 * 60_000 &&
          record.connection === connectionId() && typeof record.running === "boolean") {
        state.resumeToTray = record.hidden === true;
        return record.running;
      }
    } catch (error) {
      api.log("cannot restore desktop update state: " + error.message);
    }
  }

  function enabled() {
    return state.config.autoUpdateDesktop && canAutoUpdate() &&
      !state.config.smokeTest && !state.quitting && !state.shutdownInProgress && !state.desktopUpdateLaunching;
  }

  function busy() {
    return state.choosingBackend || state.setupTask || state.setup || state.overlayVisible || state.closePromptOpen ||
      state.startup?.endedAt === null;
  }

  function scheduleUpdateCheck(delay = 6 * 60 * 60_000) {
    timers.clearTimeout(checkTimer);
    timers.clearTimeout(retryTimer);
    if (!enabled()) {
      state.autoDownload?.abort();
      return;
    }
    checkTimer = timers.setTimeout(async () => {
      if (!enabled()) return;
      scheduleUpdateCheck();
      await api.refreshDesktopUpdateInfo();
    }, delay);
  }

  function deferIfBusy() {
    if (!busy()) return false;
    timers.clearTimeout(retryTimer);
    retryTimer = timers.setTimeout(() => void tryAutoUpdate(), 60_000);
    state.autoDownload?.abort();
    return true;
  }

  async function tryAutoUpdate() {
    const update = state.availableUpdate;
    if (!enabled() || !update?.asset || update.version === blockedVersion || state.componentUpdate?.running) return;
    if (!matchesInstaller(update, process.arch)) return;
    if (deferIfBusy()) return;
    timers.clearTimeout(retryTimer);
    state.autoDownload = new AbortController();
    try {
      return await api.updateDesktopApp(state.autoDownload.signal);
    } finally {
      state.autoDownload = null;
    }
  }

  async function launchInstaller(result, args) {
    if (spawnInstaller) return spawnInstaller(result.filePath, result, args);
    const child = spawn(result.filePath, args, { detached: true, stdio: "ignore" });
    await once(child, "spawn");
    child.unref();
  }

  async function installAutomatically(result) {
    if (!enabled() || deferIfBusy() || state.availableUpdate?.version !== result.version) {
      throw new Error("自动更新已取消或暂时不可用。");
    }
    const running = Boolean(state.backend?.isRunning());
    const record = { version: result.version, running, time: Date.now(), connection: connectionId(), hidden: state.hiddenToTray };
    fs.writeFileSync(marker(), JSON.stringify(record), { mode: 0o600 });
    state.installingDesktop = true;
    ++state.loadGeneration;
    ++state.detectionGeneration;
    api.resetHealthPolling();
    try {
      if (running && !await state.backend.stopAndWait(3000, 1500)) {
        throw new Error("未能确认托管后端已停止，已取消自动更新。");
      }
      if (!enabled() || deferIfBusy() || state.autoDownload?.signal.aborted) throw new Error("自动更新已取消。");
      await api.launchInstaller(result, ["/S", "/currentuser", "--updated", "--force-run"]);
    } catch (error) {
      state.installingDesktop = false;
      try { fs.rmSync(marker(), { force: true }); } catch (e) { api.log(e.message); }
      if (running && !state.backend.isRunning()) await api.startBackend();
      else if (!state.consoleReady && state.mainWindow) void api.ensureConsole({ allowAutoStart: false });
      throw error;
    }
  }

  return { canAutoUpdate, consumeUpdateResume, scheduleUpdateCheck, tryAutoUpdate, installAutomatically, launchInstaller };
}

module.exports = { createAutoUpdate };
