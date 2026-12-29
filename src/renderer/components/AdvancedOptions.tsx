import { useEffect, useState } from "react";
import { ChevronDown, FolderOpen, SlidersHorizontal } from "lucide-react";
import { host, useDesktop } from "../desktop";
import type { PortState } from "../types/desktop";
import { Button } from "./ui";

export function usePortCheck(port: string, running: boolean) {
  const [result, setResult] = useState<{ state?: PortState; error?: string }>({});
  useEffect(() => {
    setResult({});
    if (running) return;
    let disposed = false;
    const timeout = setTimeout(async () => {
      try {
        const response = await host.checkSetupPort(port);
        if (!disposed) setResult(response);
      } catch (reason) {
        if (!disposed) setResult({ error: String(reason) });
      }
    }, 250);
    return () => {
      disposed = true;
      clearTimeout(timeout);
    };
  }, [port, running]);
  return result;
}

function InstallDirectory() {
  const { status, locked, run } = useDesktop();
  const [error, setError] = useState("");
  function choose() {
    setError("");
    void run(async () => {
      const result = await host.chooseSetupBackendDir();
      if (result.error) setError(result.error);
      return result;
    }, "正在选择安装目录");
  }
  return (
    <div className="wide spread">
      <div>
        <strong>后端安装目录</strong>
        <small>{status.setup?.backendDir}</small>
        {error && (
          <small className="error" role="alert">
            {error}
          </small>
        )}
      </div>
      <Button icon={FolderOpen} disabled={locked} onClick={choose}>
        更改…
      </Button>
    </div>
  );
}

function NetworkFields() {
  return (
    <>
      <label className="wide">
        代理地址（选填，支持 HTTP / SOCKS5）
        <input
          name="proxyUrl"
          autoComplete="off"
          placeholder="留空继承系统代理，或填写 http://127.0.0.1:7890"
        />
      </label>
      <label>
        GitHub 下载加速前缀（选填）
        <input name="githubMirror" placeholder="https://example.com/" />
      </label>
      <label>
        GitHub 令牌（选填，将同步给 Bot）
        <input
          type="password"
          name="githubToken"
          autoComplete="off"
          maxLength={256}
          placeholder="用于避免 API 限流"
        />
      </label>
    </>
  );
}

interface AdvancedProps {
  port: string;
  readOnly: boolean;
  onPortChange: (port: string) => void;
}

export function AdvancedOptions({ port, readOnly, onPortChange }: AdvancedProps) {
  const [mirror, setMirror] = useState("official");
  return (
    <details>
      <summary>
        <SlidersHorizontal size={16} />
        网络与高级选项
        <ChevronDown size={16} />
      </summary>
      <div className="fields">
        <label>
          PyPI / uv 镜像
          <select name="mirrorPreset" value={mirror} onChange={(event) => setMirror(event.target.value)}>
            <option value="official">官方源</option>
            <option value="tuna">清华 TUNA</option>
            <option value="aliyun">阿里云</option>
            <option value="custom">自定义</option>
          </select>
        </label>
        <label>
          控制台端口
          <input
            name="consolePort"
            type="number"
            min={1024}
            max={65535}
            required
            readOnly={readOnly}
            value={port}
            onChange={(event) => onPortChange(event.target.value)}
          />
        </label>
        <label className="wide" hidden={mirror !== "custom"}>
          自定义镜像地址
          <input
            name="pypiIndex"
            disabled={mirror !== "custom"}
            required
            placeholder="https://example.com/simple/"
          />
        </label>
        <NetworkFields />
        <InstallDirectory />
      </div>
    </details>
  );
}
