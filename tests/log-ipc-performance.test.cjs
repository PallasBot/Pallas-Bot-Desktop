"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createIpc } = require("../main/ipc.cjs");

function logIpcFixture(t) {
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "pallas-log-ipc-"));
  t.after(() => fs.rmSync(logDir, { recursive: true, force: true }));
  const runtimeDir = fs.mkdtempSync(path.join(logDir, "bot-"));
  const installLogFile = path.join(logDir, "installer-custom.log");
  const loadingUrl = "file:///desktop/index.html";
  const mainFrame = { url: loadingUrl };
  const webContents = { mainFrame };
  const event = { sender: webContents, senderFrame: mainFrame };
  const state = { mainWindow: { webContents }, logDir, installLayout: { logFile: installLogFile } };
  const backendLogsDir = t.mock.fn(() => runtimeDir);
  const handlers = new Map();
  const ipcMain = { handle: (channel, handler) => handlers.set(channel, handler) };
  createIpc({ state, api: { backendLogsDir }, electron: { ipcMain }, LOADING_URL: loadingUrl })
    .registerIpcHandlers();
  return {
    logDir, runtimeDir, installLogFile, state, backendLogsDir, event,
    read: (sourceId, offset, sender = event) => handlers.get("desktop:read-log")(sender, { sourceId, offset }),
    list: () => handlers.get("desktop:get-log-sources")(event),
  };
}

test("fixed log IPC reads avoid Bot discovery and keep the log path allowlist", t => {
  const { logDir, installLogFile, state, backendLogsDir, event, read } = logIpcFixture(t);
  fs.writeFileSync(path.join(logDir, "backend.log"), "一\n二\n");
  fs.writeFileSync(path.join(logDir, "desktop.log"), "desktop\n");
  fs.writeFileSync(installLogFile, "custom install\n");
  assert.deepEqual(read("backend", Buffer.byteLength("一\n")).lines, ["二"]);
  assert.deepEqual(read("desktop").lines, ["desktop"]);
  assert.deepEqual(read("install").lines, ["custom install"]);
  state.installLayout = null;
  fs.writeFileSync(path.join(logDir, "install.log"), "default install\n");
  assert.deepEqual(read("install").lines, ["default install"]);
  assert.equal(read("../installer-custom.log").exists, false);
  assert.equal(read("constructor").exists, false);
  assert.equal(read("desktop", null, { ...event, senderFrame: { ...event.senderFrame } }).exists, false);
  assert.equal(backendLogsDir.mock.callCount(), 0);
});

test("Bot log IPC still resolves the latest file at each read", t => {
  const { runtimeDir, read, list } = logIpcFixture(t);
  const older = path.join(runtimeDir, "older.log");
  const newer = path.join(runtimeDir, "newer.log");
  fs.writeFileSync(older, "older\n");
  fs.utimesSync(older, 1, 1);
  assert.deepEqual(read("bot-runtime").lines, ["older"]);
  fs.writeFileSync(newer, "newer\n");
  fs.mkdirSync(path.join(runtimeDir, "directory.log"));
  assert.equal(list().find(source => source.id === "bot-runtime").filePath, newer);
  assert.deepEqual(read("bot-runtime").lines, ["newer"]);
  fs.unlinkSync(newer);
  assert.deepEqual(read("bot-runtime").lines, ["older"]);
});
