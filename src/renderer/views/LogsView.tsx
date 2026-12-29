import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  Clipboard,
  FolderOpen,
  Pause,
  Play,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { host, useDesktop } from "../desktop";
import type { LogSource } from "../types/desktop";
import { Button } from "../components/ui";

type Level = "all" | "warning" | "error";
type LogLine = { id: number; text: string };

const maxLogLines = 2000;
const sourceRefreshMs = 10_000;

const sourceLabels: Record<LogSource["id"], string> = {
  backend: "后端输出",
  desktop: "桌面日志",
  install: "安装日志",
  "bot-runtime": "Bot 日志",
};

function formatSize(size: number) {
  if (!size) return "暂无日志";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function matchesLevel(line: string, level: Level) {
  if (level === "all") return true;
  const errors = /(?:\b(?:error|fatal|exception|traceback)\b|失败|错误|异常)/i;
  const warnings = /(?:\b(?:warn|warning)\b|警告)/i;
  return level === "error" ? errors.test(line) : warnings.test(line) && !errors.test(line);
}

export function LogsView() {
  const { run } = useDesktop();
  const [sources, setSources] = useState<LogSource[]>([]);
  const [sourceId, setSourceId] = useState<LogSource["id"]>("backend");
  const [lines, setLines] = useState<LogLine[]>([]);
  const cursor = useRef({ offset: null as number | null, path: undefined as string | undefined, sourcesAt: 0 });
  const nextLineId = useRef(0);
  const inFlight = useRef<Promise<void> | null>(null);
  const refreshNow = useRef<(() => void) | null>(null);
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState<Level>("all");
  const [paused, setPaused] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [atBottom, setAtBottom] = useState(true);
  const outputRef = useRef<HTMLDivElement>(null);

  const source = sources.find(item => item.id === sourceId);
  const visibleLines = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return lines.filter(({ text }) => (!needle || text.toLowerCase().includes(needle)) && matchesLevel(text, level));
  }, [level, lines, query]);

  useEffect(() => {
    cursor.current = { offset: null, path: undefined, sourcesAt: 0 };
    setLines([]);
  }, [sourceId]);

  useEffect(() => {
    let disposed = false;
    let manual = false;
    let timer: number | undefined;

    async function update(reset: boolean) {
      const position = cursor.current;
      if (reset || Date.now() - position.sourcesAt >= sourceRefreshMs) {
        position.sourcesAt = Date.now();
        const items = await host.getLogSources().catch(() => null);
        if (disposed) return;
        if (items) {
          setSources(items);
          const selected = items.find(item => item.id === sourceId);
          if (!selected && items[0]) {
            setSourceId(items[0].id);
            return;
          }
          if (selected?.filePath !== position.path) position.offset = null;
          position.path = selected?.filePath;
        }
      }
      if (paused && !reset) return;
      const result = await host.readLog({ sourceId, offset: reset ? null : position.offset });
      if (disposed) return;
      position.offset = result.offset;
      const added = result.lines.slice(-maxLogLines).map(text => ({ id: nextLineId.current++, text }));
      if (result.reset || reset) setLines(added);
      else if (added.length) setLines(current => [...current, ...added].slice(-maxLogLines));
    }

    async function refresh(wait = false) {
      if (wait && inFlight.current) await inFlight.current;
      if (disposed || inFlight.current || document.visibilityState === "hidden") return;
      const request = update(manual).catch(() => { /* retry on the next poll */ });
      manual = false;
      inFlight.current = request;
      await request;
      inFlight.current = null;
    }

    function onVisibilityChange() {
      window.clearInterval(timer);
      if (document.visibilityState === "hidden") return;
      void refresh(true);
      timer = window.setInterval(() => void refresh(), paused ? sourceRefreshMs : 1000);
    }

    refreshNow.current = () => {
      manual = true;
      void refresh(true);
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    onVisibilityChange();
    return () => {
      disposed = true;
      refreshNow.current = null;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [paused, sourceId]);

  useLayoutEffect(() => {
    const output = outputRef.current;
    if (!output || !autoScroll || !atBottom) return;
    output.scrollTop = output.scrollHeight;
  }, [atBottom, autoScroll, visibleLines]);

  function onScroll() {
    const output = outputRef.current;
    if (!output) return;
    const bottom = output.scrollHeight - output.scrollTop - output.clientHeight < 20;
    setAtBottom(bottom);
    if (!bottom && autoScroll) setAutoScroll(false);
  }

  async function copyVisible() {
    await run(() => host.copyText(visibleLines.map(({ text }) => text).join("\n")), "", "已复制当前显示日志");
  }

  return (
    <section className="logs-page">
      <div className="logs-toolbar">
        <div className="logs-sources" role="tablist" aria-label="日志源">
          {sources.map(item => (
            <button key={item.id} type="button" role="tab" aria-selected={item.id === sourceId} onClick={() => setSourceId(item.id)}>
              <span>{sourceLabels[item.id] || item.label}</span>
              <small>{formatSize(item.size)}</small>
            </button>
          ))}
        </div>
        <div className="logs-actions">
          <div className="logs-search">
            <Search size={15} />
            <input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索日志" aria-label="搜索日志" />
            {query && <button type="button" onClick={() => setQuery("")} aria-label="清空搜索"><X size={14} /></button>}
          </div>
          <select value={level} onChange={event => setLevel(event.target.value as Level)} aria-label="级别筛选">
            <option value="all">全部级别</option>
            <option value="warning">警告</option>
            <option value="error">错误</option>
          </select>
          <Button icon={paused ? Play : Pause} onClick={() => setPaused(value => !value)} title={paused ? "继续实时更新" : "暂停实时更新"} />
          <Button icon={RefreshCw} onClick={() => refreshNow.current?.()} title="刷新日志" />
          <Button icon={ArrowDown} onClick={() => { setAutoScroll(value => !value); setAtBottom(true); }} title="自动滚底" aria-pressed={autoScroll} />
          <Button icon={Trash2} onClick={() => setLines([])} title="清屏" />
          <Button icon={Clipboard} onClick={() => void copyVisible()} title="复制当前显示日志" />
          <Button icon={FolderOpen} onClick={() => void run(sourceId === "bot-runtime" ? host.openBackendLogs : host.openLogs)} title="打开日志目录" />
        </div>
      </div>
      <div className="logs-terminal-wrap">
        <div className="logs-terminal" ref={outputRef} onScroll={onScroll}>
          {visibleLines.length ? visibleLines.map(({ id, text: line }, index) => {
            const error = /error|fatal|exception|traceback|失败|错误|异常/i.test(line);
            const warning = !error && /warn|warning|警告/i.test(line);
            return <div className={`log-line${error ? " log-error" : warning ? " log-warning" : ""}`} key={id}><span>{index + 1}</span><code>{line || " "}</code></div>;
          }) : <div className="logs-empty">{source?.exists ? "暂无匹配日志" : "暂无日志"}</div>}
        </div>
        {!atBottom && <button className="logs-to-bottom" type="button" onClick={() => { setAutoScroll(true); setAtBottom(true); }}><ArrowDown size={14} /> 回到底部</button>}
      </div>
      <footer className="logs-footer">
        <span title={source?.filePath}>{source?.filePath || "未找到日志文件"}</span>
        <span>共 {lines.length} 行，匹配 {visibleLines.length} 行</span>
        <span className={paused ? "logs-status paused" : "logs-status"}>{paused ? "已暂停" : "实时更新中"}</span>
      </footer>
    </section>
  );
}
