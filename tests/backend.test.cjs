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
      if (args.includes("/F")) {
        child.exitCode = 0;
        setImmediate(() => child.emit("exit", 0, null));
      }
      cb?.(null, "", "");
    },
  });

  manager.start();
  assert.equal(manager.isRunning(), true);
  const exited = await manager.stopAndWait(30, 100);
  assert.equal(exited, true);
  assert.equal(manager.isRunning(), false);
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
