"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createStartupPreview, safeStartupLine } = require("../lib/startup-preview.cjs");

test("current run preview joins split UTF-8 lines and credentials across chunks", () => {
  const preview = createStartupPreview();
  const text = Buffer.from("牛牛启动中\n");
  preview.add("out", text.subarray(0, 2));
  assert.deepEqual(preview.snapshot(), []);
  preview.add("out", text.subarray(2));
  preview.add("err", Buffer.from("GitHub to"));
  preview.add("out", Buffer.from("服务已准备\n"));
  preview.add("err", Buffer.from("ken: synthetic-secret\n"));
  assert.deepEqual(preview.snapshot(), ["牛牛启动中", "服务已准备", "[敏感日志已隐藏]"]);
});

test("preview strips terminal control codes, hides sensitive lines and unsafe URLs", () => {
  assert.equal(safeStartupLine("\x1b[32mINFO\x1b[0m: starting"), "INFO: starting");
  assert.equal(safeStartupLine("HTTP password=example"), "[敏感日志已隐藏]");
  assert.equal(safeStartupLine("│ └ {'config': 'example'}"), "[敏感日志已隐藏]");
  assert.equal(safeStartupLine("GET https://example.com/download?sig=abc"), "GET [地址已隐藏]");
  assert.equal(safeStartupLine("Uvicorn running on http://127.0.0.1:8088"), "Uvicorn running on http://127.0.0.1:8088");
});

test("preview can expose the current partial line without changing its default snapshot", () => {
  const preview = createStartupPreview();
  preview.add("out", "Bot 正在初始化");
  assert.deepEqual(preview.snapshot(), []);
  assert.deepEqual(preview.snapshot({ includePending: true }), ["Bot 正在初始化"]);
  preview.add("err", "password=not-for-display");
  assert.deepEqual(preview.snapshot({ includePending: true }), ["Bot 正在初始化", "[敏感日志已隐藏]"]);
});

test("preview is bounded, discards oversized lines and flushes terminal partial output", () => {
  const preview = createStartupPreview();
  preview.add("out", "x".repeat(2500));
  preview.add("out", " tail\n");
  assert.deepEqual(preview.snapshot(), ["[过长日志已省略]"]);
  for (let i = 0; i < 180; i++) preview.add("out", `line ${i}\n`);
  preview.add("err", "Final error");
  preview.finish();
  assert.equal(preview.snapshot().length, 120);
  assert.equal(preview.snapshot().at(-1), "Final error");
  assert.equal(preview.snapshot()[0], "line 61");
});
