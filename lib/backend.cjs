"use strict";

const { execFile, spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { createStartupPreview } = require("./startup-preview.cjs");

function readLogTail(filePath) {
  const { size } = fs.statSync(filePath);
  const start = Math.max(0, size - 16_384);
  const buffer = Buffer.alloc(size - start);
  const fd = fs.openSync(filePath, "r");
  try {
    const bytesRead = fs.readSync(fd, buffer, 0, buffer.length, start);
    let offset = 0;
    if (start > 0) {
      const nl = buffer.indexOf(0x0a);
      if (nl >= 0 && nl + 1 < bytesRead) {
        offset = nl + 1;
      } else {
        while (offset < bytesRead && (buffer[offset] & 0xc0) === 0x80) offset += 1;
      }
    }
    return buffer.toString("utf8", offset, bytesRead);
  } finally {
    fs.closeSync(fd);
  }
}

function extractLauncherErrorSummary(logFile) {
  if (!logFile) return "";
  try {
    const tail = readLogTail(logFile);
    const lastStart = tail.lastIndexOf("[sys] starting command=");
    const currentRun = lastStart >= 0 ? tail.slice(lastStart) : tail;
    const matches = [...currentRun.matchAll(/unified 启动失败，启动器日志\s+([^\r\n]+)/g)];
    const launcherLog = matches.at(-1)?.[1]?.trim();
    if (launcherLog && fs.existsSync(launcherLog)) {
      const lines = readLogTail(launcherLog).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const excLine = [...lines].reverse().find((line) => /^[A-Za-z0-9_.]+(?:Error|Exception):\s+.+/.test(line));
      if (excLine) return excLine.slice(0, 180);
      const errLine = [...lines].reverse().find((line) => line.includes("[ERROR") && !line.includes("Application startup failed"));
      if (errLine) return errLine.slice(0, 180);
    }
    const errLines = currentRun
      .split(/\r?\n/)
      .map((line) => {
        const m = line.match(/\]\s+\[err\]\s+(.+)$/);
        return m ? m[1].trim() : "";
      })
      .filter(Boolean);
    const cliErr = [...errLines].reverse().find((line) => /^(?:error:|fatal:|[A-Za-z0-9_.]+(?:Error|Exception):)/i.test(line));
    if (cliErr) return cliErr.slice(0, 180);
  } catch {
    /* ignore log read failures */
  }
  return "";
}

function createBackendManager({
  command,
  args = [],
  cwd = "",
  env = {},
  logFile = "",
  maxLogBytes = 5 * 1024 * 1024,
  platform = process.platform,
  spawnImpl = spawn,
  execFileImpl = execFile,
  gracefulStop = null,
  managedDaemon = false,
  canStart = () => true,
  onStatus = () => {},
  onStartupOutput = () => {},
  log = () => {},
} = {}) {
  const configured = Boolean(command);
  const pipeStop = managedDaemon && platform === "win32" && /^uv(?:\.exe)?$/i.test(path.basename(command || "")) &&
    args.join(" ") === "run pallas daemon" && args.length === 3;
  let child = null;
  let preview = createStartupPreview();
  let capturePreview = false;
  let stopping = false;
  let restartPromise = null;
  let lastExit = null;
  let lastError = null;
  let logFd = null;
  let logSize = 0;
  let rotateAt = maxLogBytes;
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

  function closeLog() {
    if (logFd === null) return;
    try {
      fs.closeSync(logFd);
    } catch {
      /* logging failure must not take down the shell */
    } finally {
      logFd = null;
    }
  }

  function openLog() {
    if (logFd !== null) return;
    logFd = fs.openSync(logFile, "a");
    logSize = fs.fstatSync(logFd).size;
  }

  function rotateLog(bytes) {
    if (!logSize || logSize + bytes <= rotateAt) return;
    closeLog();
    const backup = `${logFile}.1`;
    try {
      fs.rmSync(backup, { force: true });
      fs.renameSync(logFile, backup);
      rotateAt = maxLogBytes;
    } catch {
      // A Windows reader may hold the file open. Keep appending and retry later.
      rotateAt = logSize + bytes + maxLogBytes;
    }
    openLog();
  }

  function appendLog(channel, chunk, starting = false) {
    if (!logFile) return;
    const text = String(chunk ?? "");
    if (!text) return;
    try {
      const prefix = `[${new Date().toISOString()}] [${channel}] `;
      const lines = text.replace(/\r/g, "").split("\n");
      let output = "";
      for (let i = 0; i < lines.length; i += 1) {
        if (i === lines.length - 1 && lines[i] === "") continue;
        output += `${prefix}${lines[i]}\n`;
      }
      if (!output) return;
      openLog();
      const bytes = Buffer.byteLength(output);
      rotateLog(bytes);
      fs.appendFileSync(logFd, output, "utf8");
      logSize += bytes;
    } catch {
      closeLog();
    } finally {
      if (!starting && !child) closeLog();
    }
  }

  function start() {
    if (!configured || isRunning() || !canStart()) return snapshot();
    stopping = false;
    lastError = null;
    preview = createStartupPreview();
    capturePreview = true;
    try {
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      rotateAt = maxLogBytes;
      appendLog("sys", `starting command=${command} args=${JSON.stringify(args)} cwd=${cwd || process.cwd()}\n`, true);
      const launchArgs = pipeStop
        ? ["run", "python", "-c", fs.readFileSync(path.join(__dirname, "windows-daemon.py"), "utf8")]
        : args;
      child = spawnImpl(command, launchArgs, {
        cwd: cwd || undefined,
        env: { ...process.env, ...env },
        windowsHide: true,
        stdio: [pipeStop ? "pipe" : "ignore", "pipe", "pipe"],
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
    const currentPreview = preview;
    function capture(channel, chunk) {
      appendLog(channel, chunk);
      if (capturePreview && currentPreview === preview) {
        currentPreview.add(channel, chunk);
        try { onStartupOutput(); } catch { /* ignore listeners */ }
      }
    }
    spawned.stdout?.on("data", (chunk) => capture("out", chunk));
    spawned.stderr?.on("data", (chunk) => capture("err", chunk));
    spawned.on("error", (error) => {
      const rawMessage = String(error && error.message ? error.message : error);
      const message = error?.code === "ENOENT" && /^uv(?:\.exe)?$/i.test(path.basename(command || ""))
        ? `未找到 uv（${command}）。请先安装 uv 并加入系统 PATH，或通过首次设置自动准备运行环境`
        : rawMessage;
      if (child !== spawned) return;
      if (!spawned.pid) {
        child = null;
        closeLog();
        setStatus({ running: false, pid: null });
      }
      lastError = message;
      log(`backend error: ${rawMessage}`);
      appendLog("err", `process error: ${rawMessage}\n`);
      setStatus({ lastError: message });
    });
    spawned.on("exit", (code, signal) => {
      if (child !== spawned) return;
      child = null;
      lastExit = { code, signal, at: new Date().toISOString() };
      const failed = !stopping && code && code !== 0;
      const detail = failed ? extractLauncherErrorSummary(logFile) : "";
      appendLog("sys", `backend exited code=${code} signal=${signal || ""}\n`);
      log(`backend exited code=${code} signal=${signal || ""}`);
      setStatus({ running: false, pid: null, lastExit, lastError });
      if (failed) {
        setStatus({ lastError: detail ? `后端进程已退出（code ${code}）：${detail}` : `后端进程已退出（code ${code}）` });
      }
    });
    // Child stdout/stderr can drain after the exit event. Preserve final diagnostics
    // until close, without mixing them into a subsequent invocation.
    spawned.on("close", () => {
      if (child === spawned) closeLog();
      if (currentPreview !== preview || !capturePreview) return;
      currentPreview.finish();
      capturePreview = false;
      notify();
    });
    return snapshot();
  }

  async function terminateProcess(target, { force = false } = {}) {
    if (!target) return;
    if (platform === "win32" && Number.isInteger(target.pid) && target.pid > 0) {
      const killArgs = ["/PID", String(target.pid), "/T"];
      if (force) killArgs.push("/F");
      try {
        await new Promise((resolve, reject) => {
          execFileImpl("taskkill.exe", killArgs, { windowsHide: true, timeout: 5000 },
            error => error ? reject(error) : resolve());
        });
      } catch (error) {
        appendLog("sys", `taskkill pid=${target.pid} (${force ? "force" : "tree"}) exited code=${error?.code ?? "err"}\n`);
      }
      // Give /T a grace period and try /T /F before killing the parent alone.
      if (!force || child !== target || !isRunning()) return;
    }
    try {
      target.kill(force ? "SIGKILL" : "SIGTERM");
    } catch {
      /* already gone */
    }
  }

  async function stop({ force = false } = {}) {
    stopping = true;
    if (!child) return;
    const target = child;
    appendLog("sys", `stopping pid=${target.pid ?? "?"}${force ? " (force)" : ""}\n`);
    await terminateProcess(target, { force });
  }

  async function waitForExit(timeoutMs = 5000) {
    if (!isRunning()) return true;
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
    if (!isRunning()) return true;
    const target = child;
    stopping = true;
    if (pipeStop) {
      appendLog("sys", `requesting graceful stop for pid=${target.pid} via stdin\n`);
      target.stdin.end();
      await waitForExit(35_000);
      if (child !== target || !isRunning()) return !isRunning();
    } else if (typeof gracefulStop === "function") {
      appendLog("sys", `requesting graceful stop for pid=${target.pid ?? "?"}\n`);
      try {
        await gracefulStop();
      } catch (error) {
        appendLog("sys", `graceful stop failed: ${error?.message || error}\n`);
      }
      if (child === target) await waitForExit(timeoutMs);
      if (child !== target || !isRunning()) return !isRunning();
    } else {
      await stop();
      if (child === target) await waitForExit(timeoutMs);
      if (child !== target || !isRunning()) return !isRunning();
    }
    appendLog("sys", `forcing stop pid=${target.pid ?? "?"}\n`);
    await terminateProcess(target, { force: true });
    if (child === target) await waitForExit(forceTimeoutMs);
    return !isRunning();
  }

  function restart(timeoutMs, forceTimeoutMs) {
    if (!restartPromise) {
      restartPromise = stopAndWait(timeoutMs, forceTimeoutMs).then(stopped => {
        if (!stopped) {
          setStatus({ lastError: "未能确认后端已停止，已取消重启。" });
          return snapshot();
        }
        return start();
      }).finally(() => { restartPromise = null; });
    }
    return restartPromise;
  }

  function isRunning() {
    return Boolean(child && child.exitCode === null && child.signalCode == null);
  }

  return {
    start,
    stop,
    stopAndWait,
    restart,
    waitForExit,
    isRunning,
    getStatus: snapshot,
    getStartupPreview: () => preview.snapshot({ includePending: true }),
    endStartupPreview: () => { if (capturePreview) preview.finish(); capturePreview = false; },
  };
}

module.exports = { createBackendManager };
