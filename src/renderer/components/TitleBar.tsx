import {
  Cable,
  Copy,
  ExternalLink,
  Minus,
  Monitor,
  Moon,
  PanelsTopLeft,
  RefreshCw,
  Settings2,
  ScrollText,
  Square,
  Sun,
  X,
} from "lucide-react";
import logo from "../../../assets/icon.png";
import { host, useDesktop } from "../desktop";
import { BackendActions } from "./BackendActions";
import { Button } from "./ui";

export const themes = [
  { value: "system", label: "跟随系统", Icon: Monitor },
  { value: "light", label: "浅色", Icon: Sun },
  { value: "dark", label: "深色", Icon: Moon },
] as const;

function ConnectionStatus() {
  const { status, busy } = useDesktop();
  const { backend, consoleReady, setup } = status;
  let label = "待启动";
  if (consoleReady) label = "已连接";
  else if (setup?.phase === "running") label = "准备中";
  else if (setup?.error || backend.lastError || status.startup?.phase === "failed") label = "异常";
  else if (busy || backend.running || (status.startup && status.startup.phase !== "ready")) label = "启动中";
  else if (setup) label = "待配置";
  return (
    <span className="connection" data-state={label}>
      <i />
      {label}
    </span>
  );
}

function Navigation() {
  const { status, run } = useDesktop();
  const views = [
    { value: "console", label: "控制台", Icon: PanelsTopLeft },
    { value: "home", label: status.setup ? "首次安装" : "启动与连接", Icon: Cable },
    { value: "logs", label: "运行日志", Icon: ScrollText },
    { value: "settings", label: "桌面设置", Icon: Settings2 },
  ] as const;
  return (
    <nav className="segments" aria-label="桌面视图">
      {views.map(({ value, label, Icon }) => {
        const disabled = value === "console" && !status.consoleReady;
        return (
          <button
            key={value}
            disabled={disabled}
            title={disabled ? "后端就绪后即可打开控制台" : label}
            aria-current={status.activeView === value ? "page" : undefined}
            onClick={() => run(() => host.setActiveView(value))}
          >
            <Icon size={14} />
            {label}
          </button>
        );
      })}
    </nav>
  );
}

function Tools() {
  const { status, save, run } = useDesktop();
  const index = themes.findIndex((theme) => theme.value === status.theme);
  const { Icon, label } = themes[index];
  const next = themes[(index + 1) % themes.length];
  return (
    <div className="tools">
      <BackendActions compact />
      <Button
        variant="quiet"
        icon={RefreshCw}
        title="刷新控制台"
        disabled={!status.consoleReady}
        onClick={() => run(host.reloadConsole)}
      />
      <Button
        variant="quiet"
        icon={ExternalLink}
        title="在浏览器打开控制台"
        onClick={() => run(host.openConsoleExternal)}
      />
      <Button
        variant="quiet"
        icon={Icon}
        title={`当前${label}，切换至${next.label}`}
        onClick={() => save({ theme: next.value })}
      />
    </div>
  );
}

function WindowControls() {
  const { status, run } = useDesktop();
  return (
    <div className="window-controls">
      <button title="最小化" onClick={() => run(host.windowMinimize)}>
        <Minus />
      </button>
      <button
        title={status.windowMaximized ? "还原" : "最大化"}
        onClick={() => run(host.windowToggleMaximize)}
      >
        {status.windowMaximized ? <Copy /> : <Square />}
      </button>
      <button title="关闭" onClick={() => run(host.windowClose)}>
        <X />
      </button>
    </div>
  );
}

export function TitleBar() {
  const { status, run } = useDesktop();
  const mac = status.platform === "darwin";
  return (
    <header
      className={mac ? "titlebar mac" : "titlebar"}
      onDoubleClick={(event) => {
        if (!(event.target as HTMLElement).closest("button")) void run(host.windowToggleMaximize);
      }}
    >
      <div className="brand">
        <img src={logo} alt="" draggable={false} />
        <strong>Pallas-Bot</strong>
        <span className="version" title={`Pallas-Bot 桌面端版本 v${status.appVersion}`}>
          Desktop v{status.appVersion}
        </span>
        <ConnectionStatus />
      </div>
      <Navigation />
      <div className="toolbar">
        <Tools />
        {!mac && <WindowControls />}
      </div>
    </header>
  );
}
