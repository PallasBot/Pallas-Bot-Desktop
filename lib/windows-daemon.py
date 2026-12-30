"""Keep Pallas health supervision while giving both processes a private stop channel."""

import os
import subprocess
import sys
import threading
import time

from pallas.console.cli.daemon import probe_health, run_daemon
from pallas.console.cli.unified_lifecycle import is_bot_running, read_listen_port

# A detached Windows Bot cannot receive Ctrl+C from its supervisor. Run the
# foreground lifecycle in its own interpreter and relay EOF to its SIGINT handler.
BOT = """
import _thread, os, sys, threading
from pallas.console.cli.bot_process import run_bot_lifecycle

def watch_parent():
    os.read(0, 1)
    _thread.interrupt_main()

threading.Thread(target=watch_parent, daemon=True).start()
raise SystemExit(run_bot_lifecycle("start", extra_args=sys.argv[1:]))
"""

stopping = threading.Event()
port = read_listen_port()
bot = None


def watch_desktop():
    os.read(0, 1)
    stopping.set()


def sleep(seconds):
    if stopping.wait(seconds):
        raise SystemExit(0)


def lifecycle(action, *, extra_args=()):
    global bot
    if bot is not None:
        bot.stdin.close()
        bot.wait(timeout=30)
        bot = None
    if action == "stop" or stopping.is_set():
        return 0
    if is_bot_running():
        print("unified 已在运行，拒绝接管外部进程", file=sys.stderr)
        return 1
    args = [arg for arg in extra_args if arg != "--detach"]
    bot = subprocess.Popen([sys.executable, "-c", BOT, *args], stdin=subprocess.PIPE)
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        if bot.poll() is not None:
            return bot.returncode or 1
        if probe_health(port, timeout=1):
            break
        sleep(0.5)
    return 0


threading.Thread(target=watch_desktop, daemon=True).start()
raise SystemExit(run_daemon(port=port, lifecycle=lifecycle, sleep=sleep))
