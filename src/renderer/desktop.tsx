import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { DesktopSettings, DesktopStatus, Result } from "./types/desktop";

export const host = window.pallasDesktopHost;
type Action = () => Promise<Result | true>;
export type Notice = { message: string; error: boolean };

function useFeedback() {
  const [notice, setNotice] = useState<Notice | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => setNotice(null), notice.error ? 5000 : 2600);
    return () => clearTimeout(timeout);
  }, [notice]);

  useEffect(
    () =>
      host?.onActionError((message) => {
        setError(message);
        setNotice({ message, error: true });
      }),
    [],
  );

  const run = useCallback(async (action: Action, label = "", success = "") => {
    if (label) setBusy(label);
    setError("");
    try {
      const result = await action();
      if (result !== true) {
        if (result.canceled) return false;
        if (!result.ok) throw new Error(result.error || "操作未完成，请稍后重试。");
      }
      if (success) setNotice({ message: success, error: false });
      return true;
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setError(message);
      setNotice({ message, error: true });
      return false;
    } finally {
      if (label) setBusy("");
    }
  }, []);

  const save = useCallback((patch: Partial<DesktopSettings>) => (
    run(() => host.updateDesktopSettings(patch), "", "桌面设置已保存")
  ), [run]);

  return { notice, error, busy, run, save };
}

function useStatus() {
  const [status, setStatus] = useState<DesktopStatus | null>(null);
  const [failure, setFailure] = useState("");

  useEffect(() => {
    if (!host) {
      setFailure("桌面宿主接口不可用，请从 Pallas-Bot 桌面应用重新打开。");
      return;
    }
    let disposed = false;
    host
      .getStatus()
      .then((snapshot) => {
        if (!disposed) setStatus((current) => current ?? snapshot);
      })
      .catch((reason) => setFailure(String(reason)));
    const unsubscribe = host.onBackendStatus(setStatus);
    const navigate = host.onNavigateView((activeView) =>
      setStatus((current) => current && { ...current, activeView }),
    );
    const close = host.onPromptClose(() =>
      setStatus((current) => current && { ...current, closePromptOpen: true }),
    );
    return () => {
      disposed = true;
      unsubscribe();
      navigate();
      close();
    };
  }, []);

  useLayoutEffect(() => {
    if (status) document.documentElement.dataset.theme = status.theme;
  }, [status?.theme]);

  return { status, failure };
}

type Desktop = ReturnType<typeof useFeedback> & {
  status: DesktopStatus;
  locked: boolean;
};
const DesktopContext = createContext<Desktop | null>(null);

export function useDesktop() {
  const desktop = useContext(DesktopContext);
  if (!desktop) throw new Error("缺少桌面状态");
  return desktop;
}

export function DesktopProvider({ children }: { children: React.ReactNode }) {
  const { status, failure } = useStatus();
  const { notice, error, busy, run, save } = useFeedback();
  const value = useMemo<Desktop | null>(() => status && ({
    status,
    notice,
    error,
    busy,
    run,
    save,
    locked: Boolean(busy || status.componentUpdate?.running || status.setup?.phase === "running"),
  }), [status, notice, error, busy, run, save]);
  if (!value) {
    return (
      <div className="placeholder" role="status">
        {failure || "正在读取桌面状态…"}
      </div>
    );
  }
  return (
    <DesktopContext.Provider value={value}>{children}</DesktopContext.Provider>
  );
}
