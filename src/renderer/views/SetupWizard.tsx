import { useState } from "react";
import { Check, Download, FolderOpen, Image, LoaderCircle, Play, X } from "lucide-react";
import { AdvancedOptions, usePortCheck } from "../components/AdvancedOptions";
import { DatabaseOptions } from "../components/DatabaseOptions";
import { ChooseBackend, ConnectCard, ErrorBanner } from "../components/Connection";
import { Button, ProgressBar } from "../components/ui";
import { host, useDesktop } from "../desktop";
import type { RenderBrowserDetection, SetupChoice, SetupState } from "../types/desktop";
import { Diagnostics } from "./HomeView";

const baseSteps = [
  ["connection", "检查连接"],
  ["backend", "准备 Bot"],
  ["uv", "准备工具"],
  ["dependencies", "安装依赖"],
  ["configure", "保存配置"],
] as const;

const stepsWithBrowser = [
  ["connection", "检查连接"],
  ["backend", "准备 Bot"],
  ["uv", "准备工具"],
  ["dependencies", "安装依赖"],
  ["browser", "准备浏览器"],
  ["configure", "保存配置"],
] as const;

function Steps({ setup, showBrowserStep }: { setup: SetupState; showBrowserStep: boolean }) {
  const list = showBrowserStep || setup.step === "browser" ? stepsWithBrowser : baseSteps;
  const current = list.findIndex(([value]) => value === setup.step);
  return (
    <ol className="steps" aria-label="首次设置进度">
      {list.map(([value, label], index) => (
        <li
          key={value}
          className={index < current ? "done" : ""}
          aria-current={index === current ? "step" : undefined}
        >
          <span>{index < current ? <Check size={14} /> : index + 1}</span>
          {label}
        </li>
      ))}
    </ol>
  );
}

function Installing({ setup }: { setup: SetupState }) {
  const { run } = useDesktop();
  return (
    <div className="stack">
      <h2>
        <LoaderCircle className="spin" />
        正在准备本地后端
      </h2>
      <ProgressBar
        value={setup.progress?.percent}
        detail={setup.progress?.detail || setup.stage || "请稍候…"}
      />
      <div>
        <Button icon={X} onClick={() => run(host.cancelSetup)}>
          取消准备
        </Button>
      </div>
    </div>
  );
}

function readChoice(form: HTMLFormElement, backendDir?: string): SetupChoice {
  const data = new FormData(form);
  const field = (name: string) => String(data.get(name) ?? "");
  const engine = field("backend");
  const backend = engine === "postgresql" || engine === "mongodb" ? engine : "sqlite";
  const database =
    backend === "sqlite"
      ? {}
      : {
          host: field("host"),
          port: field("port"),
          user: field("user"),
          password: field("password"),
          name: field("name"),
        };
  form.querySelectorAll<HTMLInputElement>('input[type="password"]').forEach((input) => {
    input.value = "";
  });
  return {
    backend,
    backendDir,
    ...database,
    overwriteDbConfig: data.has("overwrite"),
    enableHtmlRender: data.has("enableHtmlRender"),
    superusers: field("superusers"),
    consolePort: field("consolePort"),
    network: {
      mirrorPreset: field("mirrorPreset"),
      pypiIndex: field("pypiIndex"),
      proxyUrl: field("proxyUrl"),
      githubMirror: field("githubMirror"),
      githubToken: field("githubToken"),
    },
  };
}

function ReleasePreview() {
  const { status } = useDesktop();
  const info = status.latestReleaseInfo;
  const fallback = status.releaseInfoFetching ? "获取中…" : "最新版";
  return (
    <div className="releases">
      <Download size={16} />
      即将安装
      <strong>Bot {info?.bot || fallback}</strong>
      <strong>WebUI {info?.webui || fallback}</strong>
    </div>
  );
}

function RenderComponentOption({
  enabled,
  checked,
  disabled,
  browser,
  onChange,
}: {
  enabled: boolean;
  checked: boolean;
  disabled: boolean;
  browser?: RenderBrowserDetection;
  onChange: (checked: boolean) => void;
}) {
  const detail = !checked
    ? "将使用轻量 Pillow 渲染，不下载浏览器，后续可在桌面设置或 WebUI 随时切换。"
    : browser?.available
      ? `已检测到本机 ${browser.label}，将直接复用，无需额外下载。`
      : "未检测到可用浏览器，准备时将自动下载独立 Chromium（约 150 MB）；下载失败会自动回退 Pillow。";
  return (
    <fieldset className="stack" hidden={!enabled} disabled={!enabled}>
      <legend>可选组件</legend>
      <label className="choice">
        <input
          type="checkbox"
          name="enableHtmlRender"
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
        />
        <Image size={20} />
        <span>
          <strong>
            高清 HTML 出图（帮助菜单与插件出图）
            <em>推荐</em>
          </strong>
          <small>{detail}</small>
        </span>
      </label>
    </fieldset>
  );
}

function InstallForm({
  setup,
  enableHtmlRender,
  onToggleHtmlRender,
}: {
  setup: SetupState;
  enableHtmlRender: boolean;
  onToggleHtmlRender: (checked: boolean) => void;
}) {
  const { locked, run } = useDesktop();
  const [overwriteDir, setOverwriteDir] = useState("");
  const [draft, setDraft] = useState({ dir: setup.backendDir, port: String(setup.consolePort ?? 8088) });
  const overwrite = Boolean(setup.backendDir && overwriteDir === setup.backendDir);
  const readOnly = Boolean(setup.reuseConfig && !overwrite);
  const port = readOnly || draft.dir !== setup.backendDir ? String(setup.consolePort ?? 8088) : draft.port;
  const check = usePortCheck(port, setup.phase === "running");
  const connect = check.state === "pallas";
  const conflict = readOnly ? "请先释放端口或修改已有配置。" : "请在高级选项中更换端口。";

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked) return;
    const choice = readChoice(event.currentTarget, setup.backendDir);
    void run(() => host.setupLocal(choice), "正在确认首次设置");
  }

  return (
    <form className="stack" onSubmit={submit} hidden={setup.phase === "running"}>
      {setup.reuseConfig ? (
        <label className="check">
          <input
            name="overwrite"
            type="checkbox"
            checked={overwrite}
            disabled={locked}
            onChange={(event) => setOverwriteDir(event.target.checked ? setup.backendDir || "" : "")}
          />
          重新选择数据库（原 pallas.toml 将自动备份）
        </label>
      ) : (
        <ReleasePreview />
      )}
      <DatabaseOptions enabled={!readOnly} />
      <RenderComponentOption
        enabled={!readOnly}
        checked={enableHtmlRender}
        disabled={locked}
        browser={setup.renderBrowser}
        onChange={onToggleHtmlRender}
      />
      <AdvancedOptions
        port={port}
        readOnly={readOnly}
        onPortChange={(value) => setDraft({ dir: setup.backendDir, port: value })}
      />
      {check.error && (
        <p className="error" role="alert">
          {check.error}
        </p>
      )}
      {check.state === "occupied" && (
        <p className="error" role="status">
          端口 {port} 已被其他程序占用。{conflict}
        </p>
      )}
      {connect && (
        <p className="success" role="status">
          端口 {port} 已有 Pallas 控制台，将直接连接。
        </p>
      )}
      <div className="spread">
        <p>首次准备需联网下载程序和依赖，完成后自动打开控制台。</p>
        <Button type="submit" variant="primary" icon={Play} disabled={locked}>
          {connect ? "直接连接控制台" : setup.phase === "error" ? "重试准备" : "准备并启动"}
        </Button>
      </div>
    </form>
  );
}

function ExistingBackend() {
  return (
    <div className="split">
      <section className="card stack">
        <h2>
          <FolderOpen />
          已有本地后端目录
        </h2>
        <p>如果已通过源码或安装器部署 Pallas-Bot，选择安装目录即可由桌面应用管理启停。</p>
        <div>
          <ChooseBackend primary />
        </div>
      </section>
      <ConnectCard setup />
    </div>
  );
}

export function SetupWizard({ setup }: { setup: SetupState }) {
  const [existing, setExisting] = useState(false);
  const [enableHtmlRender, setEnableHtmlRender] = useState(true);
  const running = setup.phase === "running";
  const willDownloadBrowser = enableHtmlRender && setup.renderBrowser?.available === false;
  return (
    <div className="page">
      <div className="spread">
        <h1>首次安装</h1>
        {!running && (
          <div className="segments" role="tablist" aria-label="安装方式">
            <button role="tab" aria-selected={!existing} onClick={() => setExisting(false)}>
              全新安装
            </button>
            <button role="tab" aria-selected={existing} onClick={() => setExisting(true)}>
              连接已有后端
            </button>
          </div>
        )}
      </div>
      <ErrorBanner message={setup.error} />
      <section className="card stack" hidden={existing && !running}>
        <Steps setup={setup} showBrowserStep={willDownloadBrowser} />
        {running && <Installing setup={setup} />}
        <InstallForm
          setup={setup}
          enableHtmlRender={enableHtmlRender}
          onToggleHtmlRender={setEnableHtmlRender}
        />
      </section>
      {existing && !running && <ExistingBackend />}
      <Diagnostics />
    </div>
  );
}
