import {
  ArrowUpRight,
  Check,
  Download,
  FileText,
  FolderOpen,
  Folders,
  Palette,
  Power,
  RefreshCw,
  RotateCcw,
  PackageOpen,
} from "lucide-react";
import { ReturnConsole } from "../components/Connection";
import { themes } from "../components/TitleBar";
import { Button, ProgressBar, Switch } from "../components/ui";
import { host, useDesktop } from "../desktop";
import type { ComponentName } from "../types/desktop";

function Appearance() {
  const { status, save } = useDesktop();
  return (
    <section className="card stack">
      <h2>
        <Palette />
        外观主题
      </h2>
      <div className="choices">
        {themes.map(({ value, label, Icon }) => {
          const selected = status.theme === value;
          return (
            <button
              key={value}
              className="choice"
              aria-pressed={selected}
              onClick={() => save({ theme: value })}
            >
              <span className={`preview ${value}`}>
                <i />
                <i />
                <i />
              </span>
              <span>
                <Icon size={15} />
                {label}
              </span>
              {selected && <Check className="selected" size={16} />}
            </button>
          );
        })}
      </div>
    </section>
  );
}

function General() {
  const { status, save } = useDesktop();
  return (
    <section className="card">
      <h2>
        <Power />
        常规与启动行为
      </h2>
      <Switch
        label="打开应用时自动启动后端"
        detail="关闭后可在「启动与连接」中手动启动托管后端。"
        checked={status.autoStartBackend}
        onChange={(autoStartBackend) => save({ autoStartBackend })}
      />
      <Switch
        label="关闭窗口时最小化到托盘"
        detail="保留后台运行的 Bot。关闭此项后，关闭窗口将直接退出应用。"
        checked={status.closeToTray}
        onChange={(closeToTray) => save({ closeToTray })}
      />
      <Switch
        label="开机自启"
        disabled={!status.canAutoLaunch}
        detail={
          status.canAutoLaunch
            ? "登录系统时启动 Pallas-Bot 桌面应用。"
            : "当前便携版或运行环境不支持开机自启。"
        }
        checked={status.autoLaunch}
        onChange={(autoLaunch) => save({ autoLaunch })}
      />
      <div className="row">
        <div>
          <strong>关闭窗口前再次询问</strong>
          <small>
            {status.closeActionConfirmed
              ? "清除记住的选择，下次关闭窗口时重新询问。"
              : "下次关闭窗口时将询问你的选择。"}
          </small>
        </div>
        <Button disabled={!status.closeActionConfirmed} onClick={() => save({ closeActionConfirmed: false })}>
          恢复询问
        </Button>
      </div>
    </section>
  );
}

function VersionRow({ target }: { target: ComponentName }) {
  const { status, run, locked } = useDesktop();
  const { localVersions, latestReleaseInfo, backendDir } = status;
  const bot = target === "bot";
  const source = bot && localVersions?.isGitRepo;
  const current = localVersions?.[target] || (source ? "源码仓" : bot ? "未知" : "未部署");
  const latest = latestReleaseInfo?.[target] || (status.releaseInfoFetching ? "检查中…" : "—");
  return (
    <div className="row">
      <div>
        <strong>{bot ? "Pallas-Bot 后端" : "控制台 WebUI"}</strong>
        <small>
          {localVersions && backendDir ? `当前 ${current}` : "尚未选择本地后端目录"} · 最新 {latest}
        </small>
        {source && (
          <small>
            Git 仓库请使用 <code>git pull</code> 更新。
          </small>
        )}
      </div>
      <Button
        disabled={!localVersions || !backendDir || source || locked}
        icon={Download}
        onClick={() => run(() => host.updateComponent(target))}
      >
        更新 {bot ? "Bot" : "WebUI"}
      </Button>
    </div>
  );
}

function Updates() {
  const { status, locked, run } = useDesktop();
  const update = status.componentUpdate;
  return (
    <section className="card">
      <div className="spread">
        <h2>
          <PackageOpen />
          版本与组件更新
        </h2>
        <Button
          icon={RefreshCw}
          disabled={locked || status.releaseInfoFetching}
          onClick={() => run(host.refreshReleaseInfo)}
        >
          {status.releaseInfoFetching ? "正在检查…" : "检查版本"}
        </Button>
      </div>
      <p>更新保留已有配置与数据。更新 Bot 时会停止本地后端。</p>
      <VersionRow target="bot" />
      <VersionRow target="webui" />
      {update?.running && <ProgressBar value={update.percent} detail={update.detail} />}
      {update && !update.running && (
        <div className={update.error ? "banner error" : "banner success"} role="status">
          {update.error ? `更新失败：${update.error}` : update.detail}
        </div>
      )}
    </section>
  );
}

function Directories() {
  const { status, locked, run } = useDesktop();
  return (
    <section className="card stack">
      <h2>
        <Folders />
        目录与诊断
      </h2>
      <div className="actions">
        <Button icon={FolderOpen} disabled={!status.backendDir} onClick={() => run(host.openBackendDir)}>
          打开后端目录
        </Button>
        <Button
          icon={FileText}
          disabled={!status.hasBackendLogs && !status.backendDir}
          onClick={() => run(host.openBackendLogs)}
        >
          打开后端日志
        </Button>
        <Button icon={FileText} onClick={() => run(host.openLogs)}>
          打开桌面日志
        </Button>
        {status.canResetToSetup && (
          <Button
            icon={RotateCcw}
            disabled={locked}
            onClick={() => run(host.resetToSetup, "正在返回首次设置")}
          >
            返回首次设置
          </Button>
        )}
      </div>
    </section>
  );
}

export function SettingsView() {
  const { status, run } = useDesktop();
  const update = status.availableUpdate;
  return (
    <div className="page">
      <div className="spread">
        <h1>桌面设置</h1>
        <ReturnConsole />
      </div>
      {update?.hasUpdate && (
        <div className="banner">
          <Download size={18} />
          <span>发现桌面端新版本 {update.tag}</span>
          <Button icon={ArrowUpRight} onClick={() => run(() => host.openExternal(update.url))}>
            前往下载
          </Button>
        </div>
      )}
      <Appearance />
      <General />
      <Updates />
      <Directories />
    </div>
  );
}
