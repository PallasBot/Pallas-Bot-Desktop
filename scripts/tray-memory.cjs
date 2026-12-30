"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

if (!process.versions.electron) {
  const { spawnSync } = require("node:child_process");
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "pallas-tray-"));
  try {
    const result = spawnSync(require("electron"), [...process.argv.slice(2), __filename], {
      env: { ...process.env, PALLAS_TEST_PROFILE: profile, PALLAS_AUTO_LAUNCH: "false",
        PALLAS_DESKTOP_NO_TRAY: "0", PALLAS_DESKTOP_SMOKE_TEST: "0" },
      stdio: "inherit", timeout: 45000,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, "Electron benchmark failed");
    assert.ok(fs.existsSync(path.join(profile, "completed")), "Electron exited before both cycles finished");
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
  return;
}

const { app } = require("electron");

process.env.NODE_TEST_CONTEXT = "1";
const { createDesktopApp } = require("../main.cjs");
app.setPath("userData", process.env.PALLAS_TEST_PROFILE);
const api = createDesktopApp({ consoleSuspendDelayMs: 250, windowSleepDelayMs: 1000 });
api.refreshDesktopUpdateInfo = async () => {};
api.ensureConsole = async () => {
  // Isolate the shell from backend, WebUI and network activity.
  api.state.consoleReady = true;
};
api.start();

function sample(stage) {
  const processes = app.getAppMetrics().map(({ pid, type, memory }) => {
    const kib = process.platform === "linux"
      ? Number(fs.readFileSync(`/proc/${pid}/smaps_rollup`, "utf8").match(/^Pss:\s+(\d+)/m)[1])
      : memory.workingSetSize;
    return { type, pid, kib };
  });
  const mib = processes.reduce((sum, p) => sum + p.kib, 0) / 1024;
  console.log(JSON.stringify({ stage, metric: process.platform === "linux" ? "PSS" : "working set",
    mib: Math.round(mib), processes }));
  return processes.filter(p => p.type === "Tab").length;
}

async function run() {
  await delay(4000);
  assert.ok(api.state.tray && api.state.mainWindow?.isVisible());
  assert.equal(sample("visible"), 1);
  for (let cycle = 0; cycle < 2; cycle++) {
    api.hideToTray();
    await delay(4000);
    assert.equal(api.state.mainWindow, null);
    assert.equal(sample("asleep"), 0);
    api.showMainWindow();
    api.state.tray.emit("click");
    assert.equal(api.state.mainWindow.isVisible(), false);
    await delay(3000);
    assert.ok(api.state.mainWindow?.isVisible());
    assert.equal(sample("restored"), 1);
  }
  fs.writeFileSync(path.join(app.getPath("userData"), "completed"), "ok");
}

app.whenReady().then(run).then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
