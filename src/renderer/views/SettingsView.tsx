import {
  ArrowUpRight,
  Check,
  Download,
  FileText,
  FolderOpen,
  Folders,
  Image,
  MessagesSquare,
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
      {status.desktopInstallMode === "nsis" && (
        <Switch
          label="自动更新桌面端并重启"
          disabled={!status.canAutoUpdate}
          detail={status.canAutoUpdate
            ? "开启后立即检查，之后在启动时和每 6 小时检查。发现新版会自动安装并重启，正在运行的托管 Bot 会短暂停机后恢复。请提前保存编辑内容。"
            : "仅支持为当前用户安装的版本。请使用下方的手动更新。"}
          checked={status.autoUpdateDesktop}
          onChange={(autoUpdateDesktop) => save({ autoUpdateDesktop })}
        />
      )}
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

function DesktopVersionRow() {
  const { status, run, locked } = useDesktop();
  const update = status.availableUpdate;
  const current = `v${status.appVersion}`;
  const latest = update?.hasUpdate ? update.tag : current;
  const canInAppUpdate = Boolean(update?.hasUpdate && update.asset);
  return (
    <div className="row">
      <div>
        <strong>Pallas-Bot 桌面端</strong>
        <small>
          当前 {current} · 最新 {latest}
          {update?.hasUpdate
            ? canInAppUpdate
              ? status.desktopInstallMode === "portable"
                ? " · 支持应用内下载校验便携版"
                : " · 支持应用内下载校验并覆盖安装"
              : " · 请前往发布页手动下载"
            : " · 已是最新"}
        </small>
      </div>
      {canInAppUpdate ? (
        <Button
          variant="primary"
          disabled={locked}
          icon={Download}
          onClick={() => run(() => host.updateComponent("desktop"))}
        >
          更新桌面端
        </Button>
      ) : update?.hasUpdate ? (
        <Button icon={ArrowUpRight} onClick={() => run(() => host.openExternal(update.url))}>
          前往下载
        </Button>
      ) : (
        <Button disabled icon={Download}>
          已是最新
        </Button>
      )}
    </div>
  );
}

function VersionRow({ target }: { target: "bot" | "webui" }) {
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
      <p>更新保留已有配置与数据。更新桌面端或 Bot 时会先停止本地后端。</p>
      <DesktopVersionRow />
      <VersionRow target="bot" />
      <VersionRow target="webui" />
      {update?.running && update.target !== "browser" && <ProgressBar value={update.percent} detail={update.detail} />}
      {update && !update.running && update.target !== "browser" && (
        <div className={update.error ? "banner error" : "banner success"} role="status">
          {update.error ? `更新失败：${update.error}` : update.detail}
        </div>
      )}
    </section>
  );
}

function RenderBrowserSection() {
  const { status, locked, run } = useDesktop();
  const render = status.renderStatus;
  const update = status.componentUpdate;
  const browserTask = update?.target === "browser" ? update : null;
  const hasBackend = Boolean(status.backendDir && status.localVersions);
  const detected = render?.detected;

  const summary = !render
    ? "尚未检测渲染环境"
    : render.renderer === "pillow"
      ? "当前为 Pillow 轻量渲染（无需浏览器）"
      : render.configuredSource === "executable"
        ? render.configuredExecutableValid
          ? `当前为 HTML 高清出图 · 复用本机浏览器（${render.configuredExecutablePath}）`
          : `当前为 HTML 高清出图 · 已配置的浏览器路径失效，建议重新复用或安装`
        : render.configuredSource === "storage"
          ? render.configuredStorageValid
            ? `当前为 HTML 高清出图 · 使用独立 Chromium（${render.configuredStoragePath}）`
            : "当前为 HTML 高清出图 · 独立 Chromium 尚未就绪"
          : render.ready
            ? "当前为 HTML 高清出图 · 本机 Playwright 浏览器已就绪"
            : "当前为 HTML 高清出图 · 尚未配置复用浏览器（首次出图将尝试在线下载）";

  return (
    <section className="card stack">
      <h2>
        <Image />
        帮助菜单与高清出图
      </h2>
      <p>{summary}</p>
      <small>
        {detected?.available
          ? `本机检测到可用浏览器：${detected.label}（可直接复用，无需下载）。修改后需重启后端生效。`
          : "本机未检测到 Edge / Chrome / Playwright 浏览器，可点击下方按钮下载独立 Chromium，或改用轻量 Pillow。"}
      </small>
      <div className="actions">
        {detected?.available && (
          <Button
            variant={render?.renderer === "html" && !render.ready ? "primary" : undefined}
            disabled={!hasBackend || locked}
            onClick={() =>
              run(
                () => host.configureRenderBrowser("reuse"),
                "",
                `已配置复用 ${detected.label}，重启后端后生效`,
              )
            }
          >
            复用本机 {detected.label}
          </Button>
        )}
        <Button
          disabled={!hasBackend || locked}
          icon={Download}
          onClick={() => run(() => host.configureRenderBrowser("install"))}
        >
          安装独立 Chromium
        </Button>
        {render?.renderer !== "pillow" && (
          <Button
            disabled={!hasBackend || locked}
            onClick={() =>
              run(
                () => host.configureRenderBrowser("pillow"),
                "",
                "已切换为 Pillow 轻量渲染，重启后端后生效",
              )
            }
          >
            切换为 Pillow
          </Button>
        )}
      </div>
      {browserTask?.running && <ProgressBar value={browserTask.percent} detail={browserTask.detail} />}
      {browserTask && !browserTask.running && (
        <div className={browserTask.error ? "banner error" : "banner success"} role="status">
          {browserTask.error ? `准备失败：${browserTask.error}` : browserTask.detail}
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

function Community() {
  const { run } = useDesktop();
  const groups = [
    { topic: "开发与部署交流", links: [["牛牛听话!", "https://qm.qq.com/q/yIiAajYwms"]] },
    {
      topic: "领养牛牛",
      links: [
        ["西海福牛养殖基地", "https://qm.qq.com/q/5GjZ2xHeb6"],
        ["牛牛工坊", "https://qm.qq.com/cgi-bin/qm/qr?_wv=1027&k=snSe5PkcmHZrD0OA5Wzl2RAnM-qoAMUc&authKey=T%2FQlcyy31oE7YyMDMd7Yys7utl5a9jP84VYgnknra8Knsq3BhEy5TrwiWK7rG8j6&noverify=0&group_code=1043301356"],
      ],
    },
    {
      topic: "闲聊",
      links: [
        ["西海福牛养殖学院", "https://qm.qq.com/q/8P"],
        ["丽丽玛玛玛?", "https://qm.qq.com/q/Qgc6ir7Jk"],
      ],
    },
  ];
  return (
    <section className="card">
      <h2>
        <MessagesSquare />
        问题反馈与 QQ 群
      </h2>
      <div className="row">
        <div>
          <strong>在 Pallas-Bot 主仓反馈问题</strong>
          <small>请注明系统版本、桌面端版本和复现步骤。附上日志前，请先删除密钥、密码和账号信息。</small>
        </div>
        <Button
          icon={ArrowUpRight}
          onClick={() => run(() => host.openExternal("https://github.com/PallasBot/Pallas-Bot/issues/new/choose"))}
        >
          反馈问题
        </Button>
      </div>
      {groups.map(({ topic, links }) => (
        <div className="row" key={topic}>
          <strong>{topic}</strong>
          <div className="actions">
            {links.map(([name, url]) => (
              <Button key={name} icon={ArrowUpRight} onClick={() => run(() => host.openExternal(url))}>
                {name}
              </Button>
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}

export function SettingsView() {
  const { status, locked, run } = useDesktop();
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
          {update.asset && (
            <Button
              variant="primary"
              disabled={locked}
              icon={Download}
              onClick={() => run(() => host.updateComponent("desktop"))}
            >
              立即更新
            </Button>
          )}
          <Button icon={ArrowUpRight} onClick={() => run(() => host.openExternal(update.url))}>
            {update.asset ? "发布页" : "前往下载"}
          </Button>
        </div>
      )}
      <Appearance />
      <General />
      <Updates />
      <RenderBrowserSection />
      <Directories />
      <Community />
    </div>
  );
}
