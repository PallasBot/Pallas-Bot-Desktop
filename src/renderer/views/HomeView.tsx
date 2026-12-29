import {
  Check,
  CircleAlert,
  FileText,
  Link2Off,
  LoaderCircle,
  LogOut,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import { StartupPanel } from "../components/StartupPanel";
import { BackendActions } from "../components/BackendActions";
import { ChooseBackend, ConnectCard, ErrorBanner, ReturnConsole } from "../components/Connection";
import { Button } from "../components/ui";
import { host, useDesktop } from "../desktop";
import type { DesktopStatus } from "../types/desktop";

function connectionInfo(status: DesktopStatus, busy: string) {
  const { backend, healthMessage, consoleReady, detectionSource } = status;
  if (busy) return { Icon: LoaderCircle, title: busy, detail: "操作完成后会自动更新状态。" };
  if (consoleReady)
    return {
      Icon: Check,
      title: "后端已就绪",
      detail: "控制台正在运行，切换视图会保留当前页面。",
      tone: "success",
    };
  if (backend.managed && backend.lastError)
    return {
      Icon: CircleAlert,
      title: "托管后端未能启动",
      detail: "请查看后端日志，修复后再重新启动。",
      tone: "error",
    };
  if (backend.running) {
    const transient = healthMessage === "无法连接后端" || healthMessage === "等待后端超时";
    return {
      Icon: LoaderCircle,
      title: "正在等待后端就绪",
      detail: (!transient && healthMessage) || "启动成功后，将自动打开控制台。",
    };
  }
  if (backend.managed)
    return {
      Icon: Link2Off,
      title: "后端尚未启动",
      detail: "确认目录和地址后，点击「启动后端」即可打开控制台。",
    };
  if (detectionSource === "none")
    return {
      Icon: Link2Off,
      title: "未找到本地安装",
      detail: "选择已有的 Pallas-Bot 目录，或在下方连接已运行的控制台。",
    };
  if (healthMessage)
    return {
      Icon: Link2Off,
      title: "尚未连接到后端",
      detail: `${healthMessage}。请确认后端已启动，再重新检查。`,
    };
  return { Icon: LoaderCircle, title: "正在检查后端", detail: "连接成功后将自动打开控制台。" };
}

function ConnectionSummary() {
  const { status, busy } = useDesktop();
  const { Icon, tone, title, detail } = connectionInfo(status, busy);
  const { backend } = status;
  const mode =
    backend.managed && (backend.running || !status.consoleReady)
      ? `桌面应用托管 · ${backend.running ? "运行中" : "未运行"}`
      : "外部启动";
  return (
    <>
      {status.startup && status.startup.phase !== "ready" && !status.consoleReady ? <StartupPanel startup={status.startup} /> : <div className="status-summary">
        <span className={`status-icon ${tone || ""}`}>
          <Icon className={Icon === LoaderCircle ? "spin" : ""} />
        </span>
        <div>
          <h2>{title}</h2>
          <p>{detail}</p>
        </div>
      </div>}
      <dl className="summary-grid">
        <div>
          <dt>控制台地址</dt>
          <dd>{status.consoleUrl}</dd>
        </div>
        <div>
          <dt>运行方式</dt>
          <dd>{mode}</dd>
        </div>
        <div>
          <dt>本地后端目录</dt>
          <dd>{status.backendDir || "尚未选择"}</dd>
        </div>
      </dl>
    </>
  );
}

function HomeActions() {
  const { status, locked, run } = useDesktop();
  const chooseFirst = status.detectionSource === "none" && !status.backend.managed && !status.consoleReady;
  const retryFirst =
    !status.consoleReady && !chooseFirst && (!status.backend.managed || status.backend.running);
  return (
    <div className="actions">
      <ReturnConsole />
      <BackendActions />
      <Button
        icon={RefreshCw}
        variant={retryFirst ? "primary" : "secondary"}
        disabled={locked}
        onClick={() => run(host.retry, "正在重新检查后端")}
      >
        重新检查
      </Button>
      <ChooseBackend primary={chooseFirst} />
      {status.canResetToSetup && !status.consoleReady && (
        <Button icon={RotateCcw} disabled={locked} onClick={() => run(host.resetToSetup, "正在返回首次设置")}>
          返回首次设置
        </Button>
      )}
    </div>
  );
}

export function Diagnostics() {
  const { status, run } = useDesktop();
  return (
    <div className="actions diagnostics">
      {(status.hasBackendLogs || status.backendDir) && (
        <Button variant="quiet" icon={FileText} onClick={() => run(host.openBackendLogs)}>
          打开后端日志
        </Button>
      )}
      <Button variant="quiet" icon={FileText} onClick={() => run(host.openLogs)}>
        打开桌面日志
      </Button>
      <Button
        variant="quiet"
        icon={LogOut}
        disabled={status.setup?.phase === "running"}
        onClick={() => run(host.quit)}
      >
        退出应用
      </Button>
    </div>
  );
}

export function HomeView() {
  const { status } = useDesktop();
  return (
    <div className="page">
      <h1>启动与连接</h1>
      {status.startup?.phase !== "failed" && <ErrorBanner message={status.backend.managed ? status.backend.lastError : null} />}
      <section className="card stack">
        <ConnectionSummary />
        <HomeActions />
      </section>
      <ConnectCard />
      <Diagnostics />
    </div>
  );
}
