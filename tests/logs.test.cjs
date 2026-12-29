"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { readLogChunk, resolveLogSources } = require("../lib/logs.cjs");

test("resolves desktop, backend, install and bot runtime log sources", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pallas-desktop-logs-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const logDir = path.join(root, "desktop");
  const backendDir = path.join(root, "backend");
  fs.mkdirSync(logDir, { recursive: true });
  fs.mkdirSync(backendDir, { recursive: true });
  fs.writeFileSync(path.join(logDir, "desktop.log"), "desktop\n");
  fs.writeFileSync(path.join(backendDir, "bot.log"), "bot\n");

  const sources = resolveLogSources({ logDir, installLogFile: path.join(root, "install.log"), backendLogsDir: backendDir });
  assert.deepEqual(sources.map((source) => source.id), ["backend", "desktop", "install", "bot-runtime"]);
  assert.equal(sources[1].exists, true);
  assert.equal(sources[1].size, 8);
  assert.equal(sources[2].exists, false);
  assert.equal(sources[3].filePath, path.join(backendDir, "bot.log"));
});

test("reads an initial tail and then incremental chunks by byte offset", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pallas-desktop-log-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "app.log");
  fs.writeFileSync(file, "one\ntwo\n", "utf8");

  const initial = readLogChunk(file, { offset: null });
  assert.deepEqual(initial.lines, ["one", "two"]);
  assert.equal(initial.exists, true);
  assert.equal(initial.offset, initial.size);

  fs.appendFileSync(file, "三\n", "utf8");
  const next = readLogChunk(file, { offset: initial.offset });
  assert.deepEqual(next.lines, ["三"]);
  assert.equal(next.offset, next.size);
});

test("resets a stale offset and reports missing files safely", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pallas-desktop-log-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "app.log");
  fs.writeFileSync(file, "current\n", "utf8");

  const reset = readLogChunk(file, { offset: 999 });
  assert.equal(reset.exists, true);
  assert.equal(reset.reset, true);
  assert.deepEqual(reset.lines, ["current"]);

  fs.rmSync(file);
  assert.deepEqual(readLogChunk(file, { offset: null }), {
    exists: false,
    reset: true,
    offset: 0,
    size: 0,
    lines: [],
    truncated: false,
  });
});
