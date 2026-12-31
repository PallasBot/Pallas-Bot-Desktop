"use strict";

const fs = require("node:fs");
const path = require("node:path");

function inspect(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() ? { exists: true, size: stat.size, updatedAt: stat.mtimeMs } : { exists: false, size: 0, updatedAt: null };
  } catch {
    return { exists: false, size: 0, updatedAt: null };
  }
}

function desktopLogPaths({ logDir = "", installLogFile = "" }) {
  const root = String(logDir || "");
  return {
    backend: path.join(root, "backend.log"),
    desktop: path.join(root, "desktop.log"),
    install: installLogFile || path.join(root, "install.log"),
  };
}

function resolveLogSources({ logDir = "", installLogFile = "", backendLogsDir = "" } = {}) {
  const paths = desktopLogPaths({ logDir, installLogFile });
  const backendRoot = String(backendLogsDir || "");
  const files = new Map();
  function source(id, label, filePath) {
    if (!files.has(filePath)) files.set(filePath, inspect(filePath));
    return { id, label, filePath, ...files.get(filePath) };
  }

  const missingRuntime = { id: "bot-runtime", label: "Bot 日志", filePath: "", exists: false, size: 0, updatedAt: null };
  let runtime = missingRuntime;
  if (backendRoot) {
    try {
      const candidates = fs.readdirSync(backendRoot)
        .filter(name => name.endsWith(".log"))
        .map(name => source("bot-runtime", "Bot 日志", path.join(backendRoot, name)))
        .filter(candidate => candidate.exists)
        .sort((left, right) => right.updatedAt - left.updatedAt);
      runtime = candidates[0] || missingRuntime;
    } catch {
      /* the backend log directory may not exist yet */
    }
  }
  return [
    source("backend", "后端输出", paths.backend),
    source("desktop", "桌面日志", paths.desktop),
    source("install", "安装日志", paths.install),
    runtime,
  ];
}

function emptyChunk() {
  return { exists: false, reset: true, offset: 0, size: 0, lines: [], truncated: false };
}

function readBytes(filePath, start, length) {
  const buffer = Buffer.alloc(length);
  const fd = fs.openSync(filePath, "r");
  try {
    const bytesRead = fs.readSync(fd, buffer, 0, length, start);
    return buffer.subarray(0, bytesRead);
  } finally {
    fs.closeSync(fd);
  }
}

function splitLines(buffer) {
  const lines = [];
  let lineStart = 0;
  for (let index = 0; index < buffer.length; index += 1) {
    if (buffer[index] !== 10) continue;
    let end = index;
    if (end > lineStart && buffer[end - 1] === 13) end -= 1;
    lines.push(buffer.subarray(lineStart, end).toString("utf8"));
    lineStart = index + 1;
  }
  return { lines, remainderStart: lineStart };
}

function readLogChunk(filePath, { offset = null, maxBytes = 128 * 1024, maxLines = 1000 } = {}) {
  if (typeof filePath !== "string" || !filePath) return emptyChunk();
  let stat;
  try {
    stat = fs.statSync(filePath);
    if (!stat.isFile()) return emptyChunk();
  } catch {
    return emptyChunk();
  }
  const size = stat.size;
  const limit = Math.max(1, Math.floor(Number(maxBytes) || 128 * 1024));
  const lineLimit = Math.max(1, Math.floor(Number(maxLines) || 1000));
  const requested = offset === null || offset === undefined ? null : Number(offset);
  const valid = requested === null || (Number.isInteger(requested) && requested >= 0);
  const reset = requested === null || !valid || requested > size;
  if (!reset && requested === size) return { exists: true, reset: false, offset: size, size, lines: [], truncated: false };
  if (!reset && size - requested > limit) return readLogChunk(filePath, { offset: null, maxBytes: limit, maxLines: lineLimit });
  const start = reset ? Math.max(0, size - limit) : requested;
  let bytes;
  try {
    bytes = readBytes(filePath, start, Math.min(limit, size - start));
  } catch {
    return emptyChunk();
  }
  let { lines, remainderStart } = splitLines(bytes);
  if (reset) {
    if (start > 0) {
      const firstNewline = bytes.indexOf(10);
      lines = firstNewline >= 0 ? splitLines(bytes.subarray(firstNewline + 1)).lines : [];
    }
    return { exists: true, reset: true, offset: size, size, lines: lines.slice(-lineLimit), truncated: size > limit || lines.length > lineLimit };
  }
  const nextOffset = remainderStart < bytes.length ? start + remainderStart : start + bytes.length;
  return { exists: true, reset: false, offset: nextOffset, size, lines: lines.slice(0, lineLimit), truncated: lines.length > lineLimit };
}

module.exports = { desktopLogPaths, resolveLogSources, readLogChunk };
