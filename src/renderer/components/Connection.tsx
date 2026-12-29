import { ArrowRight, CircleAlert, FolderOpen, Globe, Terminal } from "lucide-react";
import { host, useDesktop } from "../desktop";
import { Button } from "./ui";

export function ErrorBanner({ message }: { message?: string | null }) {
  const { error, run } = useDesktop();
  if (!error && !message) return null;
  return (
    <div className="banner error" role="alert">
      <CircleAlert size={18} />
      <span>{error || message}</span>
      <Button variant="quiet" onClick={() => run(host.openLogs)}>
        查看桌面日志
      </Button>
    </div>
  );
}

export function ChooseBackend({ primary }: { primary: boolean }) {
  const { run, locked } = useDesktop();
  return (
    <Button
      variant={primary ? "primary" : "secondary"}
      icon={FolderOpen}
      disabled={locked}
      onClick={() => run(host.selectBackendDir, "正在选择安装目录")}
    >
      选择已有后端目录
    </Button>
  );
}

export function ReturnConsole() {
  const { status, run } = useDesktop();
  if (!status.consoleReady) return null;
  return (
    <Button variant="primary" icon={Terminal} onClick={() => run(host.openConsole)}>
      返回控制台
    </Button>
  );
}

export function ConnectCard({ setup = false }: { setup?: boolean }) {
  const { status, run, locked } = useDesktop();
  function connect(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const url = String(new FormData(event.currentTarget).get("url"));
    void run(() => host.setConsoleUrl(url), "正在切换控制台地址", "地址已保存，正在连接");
  }
  return (
    <section className="card stack">
      <h2>
        <Globe />
        {setup ? "连接运行中的控制台" : "连接其他控制台地址"}
      </h2>
      <p>输入自定义端口、Docker 或远程机器上运行的控制台地址。</p>
      <form className="connect" onSubmit={connect}>
        <input
          key={status.consoleUrl}
          type="text"
          inputMode="url"
          aria-label="控制台地址"
          name="url"
          defaultValue={status.consoleUrl}
          placeholder="http://127.0.0.1:8088/pallas/"
          required
        />
        <Button type="submit" icon={ArrowRight} disabled={locked}>
          {setup ? "直接连接" : "保存并连接"}
        </Button>
      </form>
    </section>
  );
}
