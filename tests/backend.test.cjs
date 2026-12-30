"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createBackendManager } = require("../lib/backend.cjs");

function createFakeChild(pid = 4321) {
  const child = new EventEmitter();
  child.pid = pid;
  child.exitCode = null;
  child.killed = false;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.signals = [];
  child.kill = (signal) => {
    child.signals.push(signal);
    if (signal === "SIGKILL") {
      child.killed = true;
      child.exitCode = 1;
      setImmediate(() => child.emit("exit", 1, signal));
    }
  };
  return child;
}

test("Windows backend stop uses taskkill tree and escalates to /F on timeout", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pallas-backend-win-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const child = createFakeChild(2468);
  const execCalls = [];
  const manager = createBackendManager({
    command: "uv.exe",
    args: ["run", "pallas", "daemon"],
    cwd: dir,
    logFile: path.join(dir, "backend.log"),
    platform: "win32",
    spawnImpl: () => child,
    execFileImpl: (file, args, _opts, cb) => {
      execCalls.push({ file, args });
      setImmediate(() => {
        assert.deepEqual(child.signals, []);
        if (args.includes("/F")) {
          child.exitCode = 0;
          child.emit("exit", 0, null);
        }
        cb(null, "", "");
      });
    },
  });

  manager.start();
  assert.equal(manager.isRunning(), true);
  const exited = await manager.stopAndWait(30, 100);
  assert.equal(exited, true);
  assert.equal(manager.isRunning(), false);
  assert.deepEqual(child.signals, []);
  assert.deepEqual(execCalls, [
    { file: "taskkill.exe", args: ["/PID", "2468", "/T"] },
    { file: "taskkill.exe", args: ["/PID", "2468", "/T", "/F"] },
  ]);
});

test("Windows backend tolerates taskkill errors when process already exited", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pallas-backend-win-err-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const child = createFakeChild(1357);
  const manager = createBackendManager({
    command: "uv.exe",
    args: ["run", "pallas", "daemon"],
    cwd: dir,
    logFile: path.join(dir, "backend.log"),
    platform: "win32",
    spawnImpl: () => child,
    execFileImpl: (_file, _args, _opts, cb) => {
      child.exitCode = 0;
      child.emit("exit", 0, null);
      cb?.(new Error("not found"), "", "");
    },
  });

  manager.start();
  assert.equal(await manager.stopAndWait(50, 50), true);
  assert.equal(manager.isRunning(), false);
});

test("POSIX backend restart sends SIGTERM then SIGKILL on timeout", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pallas-backend-posix-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const children = [createFakeChild(1001), createFakeChild(1002)];
  let index = 0;
  const manager = createBackendManager({
    command: "uv",
    args: ["run", "pallas", "daemon"],
    cwd: dir,
    logFile: path.join(dir, "backend.log"),
    platform: "linux",
    spawnImpl: () => children[index++],
  });

  manager.start();
  assert.equal(manager.getStatus().pid, 1001);
  assert.equal(await manager.stopAndWait(30, 100), true);
  assert.deepEqual(children[0].signals, ["SIGTERM", "SIGKILL"]);
  manager.start();
  assert.equal(manager.getStatus().pid, 1002);
});

test("Windows waits for forced taskkill before falling back to SIGKILL", async () => {
  const child = createFakeChild();
  const manager = createBackendManager({
    command: "uv", platform: "win32", spawnImpl: () => child,
    execFileImpl: (_, args, opts, callback) => setImmediate(() => {
      assert.deepEqual(child.signals, []);
      callback(args.includes("/F") ? new Error("failed") : null);
    }),
  });
  manager.start();
  assert.equal(await manager.stopAndWait(5, 50), true);
  assert.deepEqual(child.signals, ["SIGKILL"]);
});

test("concurrent restarts stop and replace the backend once", async () => {
  const children = [];
  const manager = createBackendManager({ command: "uv", platform: "linux", spawnImpl() {
    const child = createFakeChild(children.length + 1);
    children.push(child);
    return child;
  } });
  manager.start();
  const requests = [manager.restart(), manager.restart()];
  children[0].exitCode = 0;
  children[0].emit("exit", 0);
  assert.deepEqual((await Promise.all(requests)).map(status => status.pid), [2, 2]);
  assert.equal(children.length, 2);
  assert.deepEqual(children[0].signals, ["SIGTERM"]);
});

test("restart retains a process that has not confirmed exit after both signals", async () => {
  const child = createFakeChild();
  child.kill = signal => { child.killed = true; child.signals.push(signal); };
  let starts = 0;
  const manager = createBackendManager({ command: "uv", platform: "linux",
    spawnImpl() { starts++; return child; } });
  manager.start();
  const status = await manager.restart(5, 5);
  assert.match(status.lastError, /停止/);
  assert.equal(manager.isRunning(), true);
  manager.start();
  assert.equal(starts, 1);
  assert.deepEqual(child.signals, ["SIGTERM", "SIGKILL"]);
});

test("gracefulStop exits cleanly without forced kill, and ENOENT/launcher errors are summarized", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pallas-backend-diag-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const child = createFakeChild(7788);
  let forced = false;
  const manager = createBackendManager({
    command: "uv.exe",
    args: ["run", "pallas", "daemon"],
    cwd: dir,
    logFile: path.join(dir, "backend.log"),
    platform: "win32",
    spawnImpl: () => child,
    execFileImpl: (_f, _a, _o, cb) => { forced = true; cb(null, "", ""); },
    gracefulStop: async () => {
      child.exitCode = 0;
      setImmediate(() => child.emit("exit", 0, null));
    },
  });
  manager.start();
  assert.equal(await manager.stopAndWait(100, 100), true);
  assert.equal(forced, false);

  const launcherLog = path.join(dir, "bot.log");
  fs.writeFileSync(launcherLog, "旧日志\n".repeat(4000) + "12-28 [ERROR] Traceback\npymongo.errors.ServerSelectionTimeoutError: 127.0.0.1:27017 refused\n");
  const child2 = createFakeChild(8899);
  const logFile2 = path.join(dir, "backend2.log");
  const manager2 = createBackendManager({
    command: "uv",
    cwd: dir,
    logFile: logFile2,
    spawnImpl: () => child2,
  });
  manager2.start();
  child2.stdout.emit("data", "filler".repeat(4000) + "\n");
  child2.stderr.emit("data", `unified 启动失败，启动器日志 ${launcherLog}\n`);
  const originalReadFile = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...args) => {
    assert.ok(file !== launcherLog && file !== logFile2, "diagnostics should read only the tail");
    return originalReadFile(file, ...args);
  });
  child2.exitCode = 1;
  child2.emit("exit", 1, null);
  assert.match(manager2.getStatus().lastError, /ServerSelectionTimeoutError/);

  const child3 = createFakeChild(null);
  const manager3 = createBackendManager({ command: "uv", cwd: dir, logFile: path.join(dir, "b3.log"), spawnImpl: () => child3 });
  manager3.start();
  child3.emit("error", Object.assign(new Error("spawn uv ENOENT"), { code: "ENOENT" }));
  assert.match(manager3.getStatus().lastError, /未找到 uv/);

  const child4 = createFakeChild(9900);
  const manager4 = createBackendManager({ command: "uv", cwd: dir, logFile: path.join(dir, "b4.log"), spawnImpl: () => child4 });
  manager4.start();
  child4.stderr.emit("data", "error: Project virtual environment directory `.venv` cannot be used\n");
  child4.exitCode = 2;
  child4.emit("exit", 2, null);
  assert.match(manager4.getStatus().lastError, /Project virtual environment/);
});

test("rotates backend logs and closes the descriptor through exit and trailing stderr", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pallas-backend-rotate-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const logFile = path.join(dir, "backend.log");
  fs.writeFileSync(`${logFile}.1`, "previous backup");
  const originalOpen = fs.openSync;
  const originalClose = fs.closeSync;
  const originalRename = fs.renameSync;
  const open = new Set();
  t.mock.method(fs, "renameSync", (src, dest) => {
    assert.equal(fs.existsSync(dest), false, "existing backup should be removed before Windows-safe rename");
    return originalRename(src, dest);
  });
  const openLog = t.mock.method(fs, "openSync", (file, flags, ...args) => {
    const fd = originalOpen(file, flags, ...args);
    if (file === logFile && flags === "a") open.add(fd);
    return fd;
  });
  t.mock.method(fs, "closeSync", fd => {
    originalClose(fd);
    open.delete(fd);
  });
  const child = createFakeChild();
  const manager = createBackendManager({ command: "uv", logFile, maxLogBytes: 1024, spawnImpl: () => child });
  manager.start();
  child.stdout.emit("data", "before rotation " + "x".repeat(650));
  assert.equal(open.size, 1);
  assert.equal(openLog.mock.callCount(), 1);
  child.stdout.emit("data", "after rotation " + "x".repeat(400));
  assert.match(fs.readFileSync(`${logFile}.1`, "utf8"), /before rotation/);
  assert.match(fs.readFileSync(logFile, "utf8"), /after rotation/);
  child.exitCode = 0;
  child.emit("exit", 0);
  assert.equal(open.size, 0);
  child.stderr.emit("data", "trailing stderr");
  child.emit("close", 0);
  assert.match(fs.readFileSync(logFile, "utf8"), /trailing stderr/);
  assert.equal(open.size, 0);
});

test("continues writing if another process blocks rotation", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pallas-backend-rotate-busy-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const logFile = path.join(dir, "backend.log");
  const rename = t.mock.method(fs, "renameSync", () => {
    throw Object.assign(new Error("file is in use"), { code: "EPERM" });
  });
  const child = createFakeChild();
  const manager = createBackendManager({ command: "uv", logFile, maxLogBytes: 256, spawnImpl: () => child });
  manager.start();
  child.stdout.emit("data", "before " + "x".repeat(100));
  child.stderr.emit("data", "after " + "x".repeat(100));
  child.exitCode = 0;
  child.emit("exit", 0);
  assert.equal(rename.mock.callCount(), 1);
  assert.match(fs.readFileSync(logFile, "utf8"), /before.*\n.*after/);
});

test("startup preview is isolated to each process, and stops recording after readiness", async () => {
  let child = createFakeChild(1001);
  const manager = createBackendManager({ command: "uv", spawnImpl: () => child });
  manager.start();
  child.stdout.emit("data", Buffer.from("first run\n"));
  assert.deepEqual(manager.getStartupPreview(), ["first run"]);
  manager.endStartupPreview();
  child.stdout.emit("data", Buffer.from("runtime traffic\n"));
  assert.deepEqual(manager.getStartupPreview(), ["first run"]);
  child.exitCode = 1;
  child.emit("exit", 1);
  child = createFakeChild(1002);
  manager.start();
  assert.deepEqual(manager.getStartupPreview(), []);
  child.stderr.emit("data", Buffer.from("new error\n"));
  child.exitCode = 1;
  child.emit("exit", 1);
  assert.deepEqual(manager.getStartupPreview(), ["new error"]);
});

test("startup preview exposes a partial line before the child exits", () => {
  const child = createFakeChild(203);
  const manager = createBackendManager({ command: "uv", spawnImpl: () => child });
  manager.start();
  child.stdout.emit("data", Buffer.from("Bot 正在初始化"));
  assert.deepEqual(manager.getStartupPreview(), ["Bot 正在初始化"]);
});

test("startup preview includes trailing stderr before close without leaking stale process output", () => {
  let child = createFakeChild(201);
  const first = child;
  const manager = createBackendManager({ command: "uv", spawnImpl: () => child });
  manager.start();
  first.stderr.emit("data", Buffer.from("last "));
  first.exitCode = 1;
  first.emit("exit", 1);
  first.stderr.emit("data", Buffer.from("line"));
  first.emit("close", 1);
  assert.deepEqual(manager.getStartupPreview(), ["last line"]);
  child = createFakeChild(202);
  manager.start();
  first.stderr.emit("data", Buffer.from("old\n"));
  assert.deepEqual(manager.getStartupPreview(), []);
});

test("startup output is captured from an actual child process", async () => {
  const manager = createBackendManager({
    command: process.execPath,
    args: ["-e", "console.log('Pallas startup test'); console.error('test error')"],
  });
  const closed = new Promise(resolve => {
    // Poll only the public snapshot, not the child implementation.
    const timer = setInterval(() => {
      if (manager.getStartupPreview().includes("test error") && !manager.isRunning()) {
        clearInterval(timer);
        resolve();
      }
    }, 10);
    timer.unref();
  });
  manager.start();
  const timeout = setTimeout(() => {}, 3000);
  try {
    await Promise.race([closed, new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error("child output timed out")), 2500);
      timer.unref();
    })]);
    assert.ok(manager.getStartupPreview().includes("Pallas startup test"));
    assert.ok(manager.getStartupPreview().includes("test error"));
  } finally { clearTimeout(timeout); }
});

test("Windows managed daemon shuts down through its own pipe without taskkill", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pallas-managed-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const child = createFakeChild();
  const kill = t.mock.fn((_, args, opts, cb) => cb(null));
  child.stdin = new EventEmitter();
  child.stdin.end = t.mock.fn(() => {
    setTimeout(() => {
      child.exitCode = 0;
      child.emit("exit", 0, null);
    }, 20);
  });
  const manager = createBackendManager({
    command: "uv.exe", args: ["run", "pallas", "daemon"], platform: "win32",
    cwd: dir, logFile: path.join(dir, "backend.log"), managedDaemon: true,
    spawnImpl: (_, args, options) => {
      assert.equal(options.stdio[0], "pipe");
      assert.deepEqual(args.slice(0, 3), ["run", "python", "-c"]);
      return child;
    },
    execFileImpl: kill,
  });
  manager.start();
  assert.equal(manager.isRunning(), true);
  assert.equal(await manager.stopAndWait(1, 10), true);
  assert.equal(child.stdin.end.mock.callCount(), 1);
  assert.equal(kill.mock.callCount(), 0);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, "backend.log"), "utf8"), /forcing stop/);
});
