import logo from "../../../assets/icon.png";
import { ProgressBar } from "./ui";

export function ShutdownOverlay() {
  return (
    <div className="shutdown">
      <div className="stack">
        <div className="orbit">
          <img src={logo} alt="" />
        </div>
        <h2>正在退出 Pallas-Bot</h2>
        <ProgressBar detail="正在安全停止本地后端，请稍候…" />
      </div>
    </div>
  );
}
