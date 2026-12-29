"use strict";

const { StringDecoder } = require("node:string_decoder");

// Only a small, current-process preview. The full diagnostic log remains in Logs.
const MAX_LINES = 120;
const MAX_LINE = 2048;
function safeStartupLine(value) {
  const line = String(value).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "").trim();
  if (!line) return "";
  // Do not display credential-bearing lines, traceback locals or authorization headers.
  if (/(?:password|passwd|\bpwd\b|secret|token|authorization|api[_ -]?key|login[_ -]?key|access[_ -]?key|private[_ -]?key|cookie|credential|\bkey\s*[:=]|\bauth\s*[:=]|密钥|密码|令牌|凭据|github_pat_|gh[pousr]_|\bBearer\s|\bsk-[\w-]{8,}|\bAKIA[A-Z0-9]{16}|-----BEGIN |[│└├╰╭] +(?:[^\s]|$))/i.test(line)) {
    return "[敏感日志已隐藏]";
  }
  if (line.length > MAX_LINE) return "[过长日志已省略]";
  // URLs may contain query credentials, userinfo or signed paths.
  return line.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, raw => {
    try {
      const url = new URL(raw);
      if (["http:", "https:"].includes(url.protocol) && ["localhost", "127.0.0.1", "[::1]", "0.0.0.0"].includes(url.hostname) &&
          !url.username && !url.password && !url.search && !url.hash && /^\/?(?:pallas\/?|docs\/?|api\/health\/?|pallas\/api\/health\/?)?$/.test(url.pathname)) return raw;
    } catch {}
    return "[地址已隐藏]";
  });
}

function createStartupPreview() {
  let lines = [];
  const streams = new Map();
  function stream(channel) {
    if (!streams.has(channel)) streams.set(channel, { decoder: new StringDecoder("utf8"), pending: "", overflow: false });
    return streams.get(channel);
  }
  function add(channel, value) {
    const state = stream(channel);
    const text = typeof value === "string" ? value : state.decoder.write(value);
    const parts = text.split("\n");
    for (let i = 0; i < parts.length; i++) {
      const piece = parts[i];
      if (!state.overflow) {
        if (state.pending.length + piece.length > MAX_LINE) {
          state.pending = "";
          state.overflow = true;
        } else state.pending += piece;
      }
      if (i === parts.length - 1) break;
      const line = state.overflow ? "[过长日志已省略]" : safeStartupLine(state.pending);
      if (line) lines.push(line);
      state.pending = "";
      state.overflow = false;
    }
    if (lines.length > MAX_LINES) lines = lines.slice(-MAX_LINES);
  }
  function finish() {
    for (const [channel, state] of streams) {
      add(channel, state.decoder.end() + "\n");
    }
  }
  function snapshot({ includePending = false } = {}) {
    const result = lines.slice();
    if (includePending) {
      for (const state of streams.values()) {
        const line = state.overflow ? "[过长日志已省略]" : safeStartupLine(state.pending);
        if (line) result.push(line);
      }
    }
    return result.slice(-MAX_LINES);
  }
  return { add, finish, snapshot };
}

module.exports = { createStartupPreview, safeStartupLine };
