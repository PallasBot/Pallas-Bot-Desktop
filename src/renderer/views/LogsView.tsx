import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  Clipboard,
  FolderOpen,
  Pause,
  Play,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { host, useDesktop } from "../desktop";
import type { LogSource } from "../types/desktop";
import { Button } from "../components/ui";

type Level = "all" | "warning" | "error";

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
  const [lines, setLines] = useState<string[]>([]);
  const offsetRef = useRef<number | null>(null);
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState<Level>("all");
  const [paused, setPaused] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [atBottom, setAtBottom] = useState(true);
  const outputRef = useRef<HTMLDivElement>(null);

  const source = sources.find(item => item.id === sourceId);
  const visibleLines = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return lines.filter(line => (!needle || line.toLowerCase().includes(needle)) && matchesLevel(line, level));
  }, [level, lines, query]);

  async function refresh(reset = false) {
    const result = await host.readLog({ sourceId, offset: reset ? null : offsetRef.current });
    if (result.reset || reset) setLines(result.lines);
    else if (result.lines.length) setLines(current => [...current, ...result.lines]);
    offsetRef.current = result.offset;
    setSources(await host.getLogSources());
  }

  useEffect(() => {
    let disposed = false;
    host.getLogSources().then(items => {
      if (!disposed) {
        setSources(items);
        if (!items.some(item => item.id === sourceId) && items[0]) setSourceId(items[0].id);
      }
    });
    return () => {
      disposed = true;
    };
  }, [sourceId]);

  useEffect(() => {
    setLines([]);
    offsetRef.current = null;
  }, [sourceId]);

  useEffect(() => {
    if (paused) return undefined;
    const timer = window.setInterval(() => void refresh(), 1000);
    void refresh();
    return () => window.clearInterval(timer);
  }, [paused, sourceId]);

  useEffect(() => {
    const output = outputRef.current;
    if (!output || !autoScroll || !atBottom) return;
    output.scrollTop = output.scrollHeight;
  }, [atBottom, autoScroll, visibleLines.length]);

  function onScroll() {
    const output = outputRef.current;
    if (!output) return;
    const bottom = output.scrollHeight - output.scrollTop - output.clientHeight < 20;
    setAtBottom(bottom);
    if (!bottom && autoScroll) setAutoScroll(false);
  }

  async function copyVisible() {
    await run(() => host.copyText(visibleLines.join("\n")), "", "已复制当前显示日志");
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
          <Button icon={ArrowDown} onClick={() => { setAutoScroll(value => !value); setAtBottom(true); }} title="自动滚底" aria-pressed={autoScroll} />
          <Button icon={Trash2} onClick={() => setLines([])} title="清屏" />
          <Button icon={Clipboard} onClick={() => void copyVisible()} title="复制当前显示日志" />
          <Button icon={FolderOpen} onClick={() => void run(sourceId === "bot-runtime" ? host.openBackendLogs : host.openLogs)} title="打开日志目录" />
        </div>
      </div>
      <div className="logs-terminal-wrap">
        <div className="logs-terminal" ref={outputRef} onScroll={onScroll}>
          {visibleLines.length ? visibleLines.map((line, index) => {
            const error = /error|fatal|exception|traceback|失败|错误|异常/i.test(line);
            const warning = !error && /warn|warning|警告/i.test(line);
            return <div className={`log-line${error ? " log-error" : warning ? " log-warning" : ""}`} key={`${index}-${line}`}><span>{index + 1}</span><code>{line || " "}</code></div>;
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
