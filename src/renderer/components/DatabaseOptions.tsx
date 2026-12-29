import { useState } from "react";
import { Database, HardDrive, Server } from "lucide-react";
import type { Engine } from "../types/desktop";

const engines = [
  { value: "sqlite", title: "SQLite", detail: "单机使用，免安装", Icon: HardDrive },
  { value: "postgresql", title: "PostgreSQL", detail: "连接已有服务", Icon: Server },
  { value: "mongodb", title: "MongoDB", detail: "沿用已有服务", Icon: Database },
] as const;

function ServerFields({ postgres, active }: { postgres: boolean; active: boolean }) {
  return (
    <fieldset className="fields" hidden={!active} disabled={!active}>
      <label>
        主机地址
        <input name="host" defaultValue="127.0.0.1" maxLength={253} required />
      </label>
      <label>
        端口
        <input name="port" type="number" min={1} max={65535} placeholder={postgres ? "5432" : "27017"} />
      </label>
      <label>
        用户名
        <input name="user" maxLength={256} required={postgres} />
      </label>
      <label>
        密码
        {active && <input name="password" type="password" autoComplete="off" maxLength={1024} />}
      </label>
      <label className="wide">
        数据库名
        <input name="name" defaultValue="PallasBot" maxLength={128} required />
      </label>
    </fieldset>
  );
}

export function DatabaseOptions({ enabled }: { enabled: boolean }) {
  const [engine, setEngine] = useState<Engine>("sqlite");
  return (
    <fieldset className="stack" hidden={!enabled} disabled={!enabled}>
      <legend>选择数据库</legend>
      <div className="choices">
        {engines.map(({ value, title, detail, Icon }) => (
          <label key={value} className="choice">
            <input
              type="radio"
              name="backend"
              value={value}
              checked={engine === value}
              onChange={() => setEngine(value)}
            />
            <Icon size={20} />
            <span>
              <strong>
                {title}
                {value === "sqlite" && <em>推荐</em>}
              </strong>
              <small>{detail}</small>
            </span>
          </label>
        ))}
      </div>
      <ServerFields postgres active={enabled && engine === "postgresql"} />
      <ServerFields postgres={false} active={enabled && engine === "mongodb"} />
      <label>
        管理员 QQ（选填）
        <input name="superusers" placeholder="多个号码用逗号或空格分隔" />
      </label>
    </fieldset>
  );
}
