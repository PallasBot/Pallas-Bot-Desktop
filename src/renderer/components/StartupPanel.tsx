import { Check, ChevronDown, ChevronUp, CircleAlert, Clipboard, Terminal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import logo from "../../../assets/icon.png";
import { host, useDesktop } from "../desktop";
import type { StartupPhase, StartupStatus } from "../types/desktop";
import { Button } from "./ui";

const phaseInfo: Record<StartupPhase, { title: string; detail: string }> = {
  checking: { title: "正在检查连接", detail: "检查控制台地址和已有后端。" },
  detecting: { title: "正在检测本地环境", detail: "查找可用的 Pallas-Bot 安装。" },
  restarting: { title: "正在重启牛牛", detail: "等待原后端安全退出。" },
  starting: { title: "正在启动牛牛", detail: "启动本地 Bot 进程。" },
  waiting: { title: "正在初始化 Bot", detail: "Bot 正在初始化，等待服务健康检查通过。" },
  frontend: { title: "正在准备 WebUI 前端", detail: "Bot 已启动，等待 WebUI 前端资源就绪。" },
  loading: { title: "正在加载控制台", detail: "服务已就绪，正在打开 WebUI。" },
};

function elapsed(startedAt: number, endedAt: number | null, now: number) {
  const seconds = Math.max(0, Math.floor(((endedAt ?? now) - startedAt) / 1000));
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

function StartupSteps({ startup }: { startup: StartupStatus }) {
  const phase = startup.failedAt || startup.phase;
  const managed = startup.mode === "managed";
  const steps = managed ? ["检测环境", "启动 Bot", "服务就绪", "加载控制台"] : ["检查连接", "服务就绪", "加载控制台"];
  const index = managed
    ? phase === "loading" ? 3 : phase === "waiting" || phase === "frontend" ? 2 : phase === "starting" || phase === "restarting" ? 1 : 0
    : phase === "loading" ? 2 : phase === "frontend" || phase === "waiting" ? 1 : 0;
  return (
    <ol className="startup-steps" aria-label="启动阶段">
      {steps.map((label, i) => {
        const done = i < index;
        const current = i === index;
        const failed = current && startup.phase === "failed";
        return <li key={label} className={done ? "done" : failed ? "failed" : current ? "current" : ""} aria-current={current ? "step" : undefined}>
          <span className="startup-step-dot">{done ? <Check size={13} /> : failed ? <CircleAlert size={14} /> : i + 1}</span>
          <span>{label}</span>
        </li>;
      })}
    </ol>
  );
}

function StartupOutput({ startup }: { startup: StartupStatus }) {
  const { run } = useDesktop();
  const [expanded, setExpanded] = useState(false);
  const terminal = useRef<HTMLDivElement>(null);
  const lines = startup.lines;
  const visible = expanded ? lines : lines.slice(-7);

  useEffect(() => {
    if (terminal.current) terminal.current.scrollTop = terminal.current.scrollHeight;
  }, [lines.join("\n"), expanded]);

  return (
    <section className="startup-output" aria-label="本次启动输出">
      <div className="startup-output-toolbar">
        <span><Terminal size={16} /> 启动日志 <small>{startup.phase === "failed" ? "已保留" : "实时"}</small></span>
        <div className="actions">
          <Button variant="quiet" icon={Clipboard} disabled={!lines.length} onClick={() => run(() => host.copyText(lines.join("\n")), "", "已复制本次启动日志")}>复制</Button>
          <Button variant="quiet" icon={expanded ? ChevronUp : ChevronDown} aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? "收起" : "展开"}</Button>
        </div>
      </div>
      <div className={`startup-terminal${expanded ? " expanded" : ""}`} ref={terminal} tabIndex={0}>
        {visible.length > 0 ? visible.map((line, i) => <code key={i} className={/error|fatal|exception|失败|错误|异常/i.test(line) ? "error-line" : /warn|警告/i.test(line) ? "warning-line" : ""}>{line}</code>)
          : <span className="startup-empty">{startup.phase === "failed" ? "本次未收到进程输出，可查看完整日志。" : "等待本次 Bot 进程输出…"}</span>}
      </div>
      {expanded && <p className="startup-log-foot">本次最近 120 行 · 敏感信息已尽量隐藏 · <button type="button" onClick={() => run(() => host.setActiveView("logs"))}>完整日志</button></p>}
    </section>
  );
}

export function StartupPanel({ startup }: { startup: StartupStatus }) {
  const { status } = useDesktop();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (startup.endedAt !== null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startup.startedAt, startup.endedAt]);
  const phase = (startup.failedAt || startup.phase) as StartupPhase;
  const failed = startup.phase === "failed";
  const info = phaseInfo[phase];
  const waitedTooLong = now - startup.startedAt >= 60000;
  const detail = phase === "waiting" && /^后端返回 HTTP \d+$/.test(status.healthMessage)
    ? `${status.healthMessage}，Bot 仍在初始化，继续等待健康检查。`
    : phase === "waiting" && waitedTooLong
      ? "Bot 仍在初始化，已等待超过 1 分钟；可展开启动日志检查，或手动重试。"
      : phase === "frontend" && waitedTooLong
        ? "Bot 已启动，WebUI 前端准备已超过 1 分钟；无需重复启动 Bot，可展开日志检查。"
        : info.detail;
  return (
    <div className={`startup-panel stack${failed ? " startup-failed" : ""}`}>
      <div className="startup-heading">
        <div className="orbit" aria-hidden="true"><img src={logo} alt="" /></div>
        <div className="startup-message" role="status">
          <h2>{failed ? "启动未完成" : info.title}</h2>
          <p>{failed ? startup.failureDetail || `${info.title.replace(/^正在/, "")}未完成，请检查日志后重试。` : detail}</p>
        </div>
        <span className="startup-elapsed">已耗时 <strong>{elapsed(startup.startedAt, startup.endedAt, now)}</strong></span>
      </div>
      <StartupSteps startup={startup} />
      {startup.mode === "managed" && <StartupOutput key={startup.startedAt} startup={startup} />}
    </div>
  );
}
