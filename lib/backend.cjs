"use strict";

const { execFile, spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

function createBackendManager({
  command,
  args = [],
  cwd = "",
  env = {},
  logFile = "",
  platform = process.platform,
  spawnImpl = spawn,
  execFileImpl = execFile,
  onStatus = () => {},
  log = () => {},
} = {}) {
  const configured = Boolean(command);
  let child = null;
  let stopping = false;
  let lastExit = null;
  let lastError = null;
  let status = {
    managed: configured,
    running: false,
    pid: null,
    command: configured ? command : null,
    args: configured ? [...args] : [],
    cwd: cwd || null,
    logFile: logFile || null,
    lastExit: null,
    lastError: null,
  };

  function snapshot() {
    return { ...status, args: [...status.args] };
  }

  function notify() {
    try {
      onStatus(snapshot());
    } catch {
      /* ignore listeners */
    }
  }

  function setStatus(patch) {
    status = { ...status, ...patch };
    notify();
  }

  function appendLog(channel, chunk) {
    if (!logFile) return;
    const text = String(chunk ?? "");
    if (!text) return;
    try {
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      const prefix = `[${new Date().toISOString()}] [${channel}] `;
      const lines = text.replace(/\r/g, "").split("\n");
      let output = "";
      for (let i = 0; i < lines.length; i += 1) {
        if (i === lines.length - 1 && lines[i] === "") continue;
        output += `${prefix}${lines[i]}\n`;
      }
      if (output) fs.appendFileSync(logFile, output, "utf8");
    } catch {
      /* logging failure must not take down the shell */
    }
  }

  function start() {
    if (!configured || (child && !child.killed)) return snapshot();
    stopping = false;
    lastError = null;
    try {
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      appendLog("sys", `starting command=${command} args=${JSON.stringify(args)} cwd=${cwd || process.cwd()}\n`);
      child = spawnImpl(command, args, {
        cwd: cwd || undefined,
        env: { ...process.env, ...env },
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      lastError = String(error && error.message ? error.message : error);
      log(`backend spawn failed: ${lastError}`);
      appendLog("err", `spawn failed: ${lastError}\n`);
      setStatus({ running: false, pid: null, lastError });
      return snapshot();
    }

    const spawned = child;
    setStatus({ running: true, pid: spawned.pid ?? null, lastExit: null, lastError: null });
    spawned.stdout?.on("data", (chunk) => appendLog("out", chunk));
    spawned.stderr?.on("data", (chunk) => appendLog("err", chunk));
    spawned.on("error", (error) => {
      const message = String(error && error.message ? error.message : error);
      lastError = message;
      log(`backend error: ${message}`);
      appendLog("err", `process error: ${message}\n`);
      setStatus({ lastError: message });
    });
    spawned.on("exit", (code, signal) => {
      if (child === spawned) child = null;
      lastExit = { code, signal, at: new Date().toISOString() };
      appendLog("sys", `backend exited code=${code} signal=${signal || ""}\n`);
      log(`backend exited code=${code} signal=${signal || ""}`);
      setStatus({ running: false, pid: null, lastExit, lastError });
      if (!stopping && code && code !== 0) {
        setStatus({ lastError: `后端进程已退出（code ${code}）` });
      }
    });
    return snapshot();
  }

  function terminateProcess(target, { force = false } = {}) {
    if (!target) return;
    if (platform === "win32" && Number.isInteger(target.pid) && target.pid > 0) {
      const killArgs = ["/PID", String(target.pid), "/T"];
      if (force) killArgs.push("/F");
      try {
        execFileImpl("taskkill.exe", killArgs, { windowsHide: true, timeout: 5000 }, (error) => {
          if (error && target.exitCode === null) {
            appendLog("sys", `taskkill ${force ? "(force) " : ""}pid=${target.pid}: ${error.message}\n`);
          }
        });
      } catch {
        /* ignore taskkill spawn errors */
      }
      if (!force) return;
    }
    try {
      target.kill(force ? "SIGKILL" : "SIGTERM");
    } catch {
      /* already gone */
    }
  }

  function stop({ force = false } = {}) {
    stopping = true;
    if (!child) return;
    const target = child;
    appendLog("sys", `stopping pid=${target.pid ?? "?"}${force ? " (force)" : ""}\n`);
    terminateProcess(target, { force });
  }

  async function waitForExit(timeoutMs = 5000) {
    if (!child || child.exitCode !== null) return true;
    const active = child;
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        active.removeListener("exit", onExit);
        resolve(value);
      };
      const onExit = () => finish(true);
      const timer = setTimeout(() => finish(false), timeoutMs);
      active.once("exit", onExit);
    });
  }

  async function stopAndWait(timeoutMs = 5000, forceTimeoutMs = 2000) {
    if (!child) return true;
    const target = child;
    stop();
    const exited = await waitForExit(timeoutMs);
    if (exited) return true;
    if (child === target && target.exitCode === null) {
      appendLog("sys", `forcing stop pid=${target.pid ?? "?"}\n`);
      terminateProcess(target, { force: true });
      return waitForExit(forceTimeoutMs);
    }
    return true;
  }

  async function restart() {
    await stopAndWait(5000, 2000);
    child = null;
    stopping = false;
    return start();
  }

  function isRunning() {
    return Boolean(child && child.exitCode === null && !child.killed);
  }

  return {
    start,
    stop,
    stopAndWait,
    restart,
    waitForExit,
    isRunning,
    getStatus: snapshot,
  };
}

module.exports = { createBackendManager };
