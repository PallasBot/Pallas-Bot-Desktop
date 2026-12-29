import { LoaderCircle } from "lucide-react";
import { DesktopProvider, useDesktop } from "./desktop";
import { Dialogs } from "./components/Dialogs";
import { ShutdownOverlay } from "./components/ShutdownOverlay";
import { TitleBar } from "./components/TitleBar";
import { Toast } from "./components/Toast";
import { HomeView } from "./views/HomeView";
import { SettingsView } from "./views/SettingsView";
import { SetupWizard } from "./views/SetupWizard";
import { LogsView } from "./views/LogsView";

function Shell() {
  const { status } = useDesktop();
  const { activeView, setup, shuttingDown } = status;
  return (
    <>
      <div className="shell" inert={shuttingDown}>
        <TitleBar />
        <main hidden={activeView !== "home"}>{setup ? <SetupWizard setup={setup} /> : <HomeView />}</main>
        {activeView === "settings" && (
          <main>
            <SettingsView />
          </main>
        )}
        {activeView === "console" && (
          <main className="placeholder">
            <LoaderCircle className="spin" />
            正在打开控制台…
          </main>
        )}
        {activeView === "logs" && (
          <main>
            <LogsView />
          </main>
        )}
      </div>
      {shuttingDown ? (
        <ShutdownOverlay />
      ) : (
        <>
          <Toast />
          <Dialogs />
        </>
      )}
    </>
  );
}

export default function App() {
  return (
    <DesktopProvider>
      <Shell />
    </DesktopProvider>
  );
}
