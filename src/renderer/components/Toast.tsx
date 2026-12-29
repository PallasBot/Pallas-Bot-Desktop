import { CircleAlert, CircleCheck } from "lucide-react";
import { useDesktop } from "../desktop";

export function Toast() {
  const { notice, status } = useDesktop();
  if (!notice) return null;
  const Icon = notice.error ? CircleAlert : CircleCheck;
  const inline = status.activeView === "console";
  return (
    <div className={`toast ${inline ? "inline-toast" : ""}`} role={notice.error ? "alert" : "status"}>
      <Icon className={notice.error ? "error" : "success"} size={16} />
      <span>{notice.message}</span>
    </div>
  );
}
