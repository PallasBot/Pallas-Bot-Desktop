"use strict";

class TimerRegistry {
  constructor(clock = globalThis) {
    this.clock = clock;
    this.pending = new Set();
  }

  setTimeout(fn, ms) {
    const handle = this.clock.setTimeout(() => {
      this.pending.delete(handle);
      fn();
    }, ms);
    this.pending.add(handle);
    return handle;
  }

  clearTimeout(handle) {
    if (this.pending.delete(handle)) this.clock.clearTimeout(handle);
  }

  clearAll() {
    for (const handle of this.pending) this.clearTimeout(handle);
  }
}

function createState() {
  return {
    config: null,
    mainWindow: null,
    tray: null,
    backend: null,
    logDir: "",
    logFile: "",
    quitting: false,
    consoleReady: false,
    consoleView: null,
    loadedConsoleUrl: "",
    suspendedConsoleUrl: "",
    activeView: "home",
    overlayVisible: false,
    initialLoginKey: null,
    healthMessage: "",
    loadGeneration: 0,
    trayMenuDirty: false,
    shutdownInProgress: false,
    shutdownComplete: false,
    detection: null,
    detectionAttempted: false,
    autoDetectedCommand: false,
    installLayout: null,
    setup: null,
    setupTask: null,
    setupAbortController: null,
    selectedSetupDir: "",
    availableUpdate: null,
    latestReleaseInfo: null,
    releaseInfoFetching: false,
    componentUpdate: null,
    desktopUpdateLaunching: false,
    installingDesktop: false,
    choosingBackend: false,
    autoDownload: null,
    resumeBackend: undefined,
    resumeToTray: false,
    announcedInitialKeyPath: "",
    closePromptOpen: false,
    startup: null,
    startupOutputTimer: null,
    frontendWaitStartedAt: 0,
    consoleViewGeneration: 0,
    suspendTimer: null,
    sleepTimer: null,
    sleepingWindow: null,
    restoringWindow: false,
    hiddenToTray: false,
    detectionGeneration: 0,
    healthAttempt: 0,
    healthWait: null,
  };
}

module.exports = { createState, TimerRegistry };
