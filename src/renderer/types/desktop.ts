export type Theme = "system" | "light" | "dark";
export type View = "home" | "console" | "logs" | "settings";
export type ComponentName = "bot" | "webui";
export type CloseAction = "tray" | "quit" | "cancel";
export type Engine = "sqlite" | "postgresql" | "mongodb";
export type PortState = "free" | "occupied" | "pallas";

export interface SetupState {
  phase: "offer" | "running" | "error";
  step?: "connection" | "backend" | "uv" | "dependencies" | "configure";
  stage?: string;
  progress?: { percent?: number; detail?: string };
  backendDir?: string;
  consolePort?: number;
  reuseConfig?: boolean;
  error?: string;
}

export interface DatabaseFields {
  host: string;
  port: string;
  name: string;
  user: string;
  password: string;
}

export interface SetupChoice extends Partial<DatabaseFields> {
  backend: Engine;
  superusers: string;
  consolePort: string;
  backendDir?: string;
  overwriteDbConfig: boolean;
  network: {
    mirrorPreset: string;
    pypiIndex: string;
    proxyUrl: string;
    githubMirror: string;
    githubToken: string;
  };
}

export interface DesktopSettings {
  closeToTray: boolean;
  closeActionConfirmed: boolean;
  autoStartBackend: boolean;
  autoLaunch: boolean;
  theme: Theme;
}

type Versions = Record<ComponentName, string>;

export type StartupPhase = "checking" | "detecting" | "restarting" | "starting" | "waiting" | "frontend" | "loading";
export interface StartupStatus {
  mode: "managed" | "connection";
  phase: StartupPhase | "ready" | "failed";
  startedAt: number;
  endedAt: number | null;
  failedAt: StartupPhase | null;
  lines: string[];
  failureDetail?: string;
}

export interface DesktopStatus extends DesktopSettings {
  appVersion: string;
  platform: string;
  windowMaximized: boolean;
  activeView: View;
  consoleUrl: string;
  consoleReady: boolean;
  healthMessage: string;
  startup?: StartupStatus | null;
  backend: {
    managed: boolean;
    running: boolean;
    pid: number | null;
    lastError: string | null;
  };
  backendDir: string | null;
  detectionSource: string | null;
  hasBackendLogs: boolean;
  canAutoLaunch: boolean;
  canResetToSetup: boolean;
  setup?: SetupState;
  componentUpdate: {
    target: ComponentName;
    running: boolean;
    percent: number | null;
    detail: string;
    error: string;
  } | null;
  availableUpdate: { hasUpdate: boolean; tag: string; url: string } | null;
  latestReleaseInfo: Versions | null;
  localVersions: (Versions & { isGitRepo: boolean }) | null;
  releaseInfoFetching: boolean;
  initialLoginKey: { key: string; filePath: string } | null;
  closePromptOpen: boolean;
  shuttingDown: boolean;
}

export interface Result {
  ok: boolean;
  error?: string;
  canceled?: boolean;
}

export type Command = () => Promise<Result>;
type Subscribe<T> = (callback: (value: T) => void) => () => void;

export interface PallasDesktopHost {
  isDesktopHost: boolean;
  platform: string;
  getStatus: () => Promise<DesktopStatus>;
  retry: Command;
  reload: Command;
  startBackend: Command;
  stopBackend: Command;
  restartBackend: Command;
  selectBackendDir: Command;
  openBackendDir: Command;
  openLogs: Command;
  openBackendLogs: Command;
  getLogSources: () => Promise<LogSource[]>;
  readLog: (params: { sourceId: string; offset?: number | null }) => Promise<LogChunk>;
  quit: () => Promise<true | Result>;
  updateDesktopSettings: (patch: Partial<DesktopSettings>) => Promise<Result>;
  setupLocal: (choice: SetupChoice) => Promise<Result>;
  cancelSetup: Command;
  chooseSetupBackendDir: Command;
  checkSetupPort: (port: string) => Promise<Result & { state?: PortState }>;
  resetToSetup: Command;
  setConsoleUrl: (url: string) => Promise<Result>;
  openConsole: Command;
  openExternal: (url: string) => Promise<Result>;
  refreshReleaseInfo: Command;
  updateComponent: (target: ComponentName) => Promise<Result>;
  windowMinimize: Command;
  windowToggleMaximize: Command;
  windowClose: Command;
  setActiveView: (view: View) => Promise<Result>;
  setOverlayVisible: (visible: boolean) => Promise<Result>;
  reloadConsole: Command;
  openConsoleExternal: Command;
  copyText: (text: string) => Promise<Result>;
  confirmClose: (choice: { action: CloseAction; remember: boolean }) => Promise<Result>;
  dismissInitialKey: Command;
  onBackendStatus: Subscribe<DesktopStatus>;
  onNavigateView: Subscribe<View>;
  onPromptClose: Subscribe<void>;
  onActionError: Subscribe<string>;
}

export interface LogSource {
  id: "backend" | "desktop" | "install" | "bot-runtime";
  label: string;
  filePath: string;
  exists: boolean;
  size: number;
  updatedAt: number | null;
}

export interface LogChunk {
  exists: boolean;
  reset: boolean;
  offset: number;
  size: number;
  lines: string[];
  truncated: boolean;
}

declare global {
  interface Window {
    pallasDesktopHost: PallasDesktopHost;
  }
}
