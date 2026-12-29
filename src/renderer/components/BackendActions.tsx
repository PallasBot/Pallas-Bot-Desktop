import { Play, RotateCw, Square } from "lucide-react";
import { host, useDesktop } from "../desktop";
import { Button } from "./ui";

export function BackendActions({ compact = false }: { compact?: boolean }) {
  const { status, locked, run } = useDesktop();
  const { managed, running } = status.backend;
  if (status.setup || (compact && !managed)) return null;
  const canStart = managed && !running && !status.consoleReady;
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(status.consoleUrl).hostname);
  const canStop = running || (status.consoleReady && status.backendDir && local);
  const variant = compact ? "quiet" : "secondary";
  return (
    <>
      {canStart && (
        <Button
          title="启动后端"
          icon={Play}
          variant={compact ? "quiet" : "primary"}
          disabled={locked}
          onClick={() => run(host.startBackend, "正在启动后端")}
        >
          {!compact && "启动后端"}
        </Button>
      )}
      {canStop && (
        <Button
          title="停止后端"
          icon={Square}
          variant={variant}
          disabled={locked}
          onClick={() => run(host.stopBackend, "正在停止后端")}
        >
          {!compact && "停止后端"}
        </Button>
      )}
      {managed && !canStart && (
        <Button
          title="重启托管后端"
          icon={RotateCw}
          variant={variant}
          disabled={locked || !running}
          onClick={() => run(host.restartBackend, "正在重启托管后端")}
        >
          {!compact && "重启托管后端"}
        </Button>
      )}
    </>
  );
}
