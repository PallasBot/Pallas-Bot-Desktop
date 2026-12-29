import { useEffect, useRef, useState } from "react";
import { Copy, KeyRound, LogOut, Minimize2, Power } from "lucide-react";
import { host, useDesktop } from "../desktop";
import type { CloseAction } from "../types/desktop";
import { Button } from "./ui";

function Modal({ onCancel, children }: { onCancel: () => void; children: React.ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { notice } = useDesktop();
  useEffect(() => {
    const element = dialog.current!;
    void host.setOverlayVisible(true);
    element.showModal();
    return () => {
      element.close();
      void host.setOverlayVisible(false);
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <div className="stack">
        {children}
        {notice?.error && (
          <p className="error" role="alert">
            {notice.message}
          </p>
        )}
      </div>
    </dialog>
  );
}

function CloseDialog() {
  const { run } = useDesktop();
  const [remember, setRemember] = useState(true);
  function choose(action: CloseAction) {
    void run(() => host.confirmClose({ action, remember }));
  }
  return (
    <Modal onCancel={() => choose("cancel")}>
      <span className="status-icon">
        <Power />
      </span>
      <h2 id="dialog-title">关闭 Pallas-Bot</h2>
      <p>最小化到托盘后，Bot 将继续在后台运行。直接退出会同时停止桌面应用托管的后端。</p>
      <label className="check">
        <input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} />
        记住我的选择（可在桌面设置中恢复询问）
      </label>
      <div className="actions">
        <Button variant="primary" icon={Minimize2} onClick={() => choose("tray")}>
          最小化到托盘
        </Button>
        <Button icon={LogOut} variant="danger" onClick={() => choose("quit")}>
          直接退出
        </Button>
        <Button variant="quiet" onClick={() => choose("cancel")}>
          取消
        </Button>
      </div>
    </Modal>
  );
}

function KeyDialog({ login }: { login: { key: string; filePath: string } }) {
  const { run } = useDesktop();
  async function dismiss(copy: boolean) {
    if (copy && !(await run(() => host.copyText(login.key), "", "登录密钥已复制"))) return;
    await run(host.dismissInitialKey);
  }
  return (
    <Modal onCancel={() => dismiss(false)}>
      <span className="status-icon">
        <KeyRound />
      </span>
      <h2 id="dialog-title">初始登录密钥</h2>
      <p>首次登录控制台时请使用以下密钥。登录后可在左下角选择「更换登录密钥」。</p>
      <code className="key">{login.key}</code>
      <small>
        可从托盘菜单再次复制，也可在以下文件中查看
        <br />
        {login.filePath}
      </small>
      <div className="actions">
        <Button variant="primary" icon={Copy} onClick={() => dismiss(true)}>
          复制密钥并继续
        </Button>
        <Button onClick={() => dismiss(false)}>知道了</Button>
      </div>
    </Modal>
  );
}

export function Dialogs() {
  const { status } = useDesktop();
  if (status.closePromptOpen) return <CloseDialog />;
  if (status.initialLoginKey) return <KeyDialog login={status.initialLoginKey} />;
  return null;
}
