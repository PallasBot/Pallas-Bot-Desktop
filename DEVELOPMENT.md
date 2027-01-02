# Pallas-Bot Desktop（Electron 桌面壳）

可选的跨平台桌面外壳，复用现有 Pallas-Bot 后端与 WebUI，不改变 `uv run pallas`、Docker、systemd 等命令行运行方式。壳本身可以连接外部已启动的后端，也可以按配置启动并托管一个后端子进程。

## 快速开始

```bash
npm ci
npm run check
npm test
npm start -- --url=http://127.0.0.1:8088/pallas/
```

默认地址跟随 WebUI 文档为 `http://127.0.0.1:8088/pallas/`。也可以用环境变量 `PALLAS_CONSOLE_URL` 指定。

## 托管后端

壳只管理自己启动的子进程；如果启动时已有后端健康响应，会直接复用，不会重复启动或停止外部实例。 启动与连接页按实际连接检查、进程启动、服务及前端就绪和页面加载状态展示进度；本地托管启动会显示本次进程的最近日志（默认 7 行，可展开和复制，敏感信息尽量隐藏），错误时保留此次诊断。已有外部后端仅展示连接状态，不读取本地历史输出。Windows 下重启或退出时会清理托管后端的进程树。建议把 `pallas daemon` 作为托管命令（它自己负责异常拉起）：

```bash
npm start -- \
  --url=http://127.0.0.1:7969/pallas/ \
  --backend-command=uv \
  --backend-args="run pallas daemon" \
  --backend-cwd=/path/to/Pallas-Bot
```

### 自动发现本地安装目录

后端不可达且未显式配置启动命令时，壳会依次检查：

1. `settings.json` 中保存的 `backendCwd`（包括加载页/托盘「选择后端安装目录…」保存的目录）
2. 环境变量 `PALLAS_BOT_HOME` / `PALLAS_BACKEND_CWD`
3. 安装器 manifest：`PALLAS_INSTALL_MANIFEST`、Windows `%LOCALAPPDATA%\PallasBot\install.json` 等、Linux/macOS `~/.config/pallas-bot/install.json`
4. Windows 注册表 `HKCU/HKLM\Software\PallasBot` 的 `InstallDir` 值
5. 常见默认目录（如 `%LOCALAPPDATA%\Programs\Pallas-Bot`、`~/Pallas-Bot`、`/opt/Pallas-Bot`）

目录需要包含 `pyproject.toml`（或 `bot.py`）和 `pallas/` 目录。未在 manifest 中指定启动命令时，默认使用 `uv run pallas daemon`。

安装器可写入如下 manifest：

```json
{
  "installDir": "C:\\Users\\me\\AppData\\Local\\Programs\\Pallas-Bot",
  "command": "uv",
  "args": ["run", "pallas", "daemon"]
}
```

也可以在 Electron `userData/settings.json` 中配置：

```json
{
  "consoleUrl": "http://127.0.0.1:7969/pallas/",
  "backendCommand": "uv",
  "backendArgs": ["run", "pallas", "daemon"],
  "backendCwd": "/path/to/Pallas-Bot",
  "autoStartBackend": true,
  "closeToTray": true,
  "autoLaunch": false
}
```

加载页与托盘菜单都提供「选择后端安装目录…」，选择后会校验目录并写入 `settings.json`。

托盘可打开已存在的后端目录，并将「关闭窗口时最小化到托盘」和「开机自启」保存到 `settings.json`。开机自启开关在 Windows 和 macOS 可用。启动时异步检查桌面版 GitHub Releases，测试版可收到测试版和正式版提醒，正式版仅收到正式版提醒。菜单里的更新入口用默认浏览器打开发布页，冒烟测试跳过检查。

支持的参数 / 环境变量：

| 参数 | 环境变量 | 说明 |
| --- | --- | --- |
| `--url` | `PALLAS_CONSOLE_URL` | 控制台地址（通常以 `/pallas/` 结尾） |
| `--backend-command` | `PALLAS_BACKEND_COMMAND` | 可选的托管后端命令 |
| `--backend-args` | `PALLAS_BACKEND_ARGS` | 命令参数，空格分隔或 JSON 数组 |
| `--backend-cwd` | `PALLAS_BACKEND_CWD` | 命令工作目录 |
| `--auto-start-backend` | `PALLAS_AUTO_START_BACKEND` | 后端不可达时自动启动托管命令 |
| `--auto-launch` | `PALLAS_AUTO_LAUNCH` | 开机自启（Windows / macOS） |
| `--close-to-tray` | `PALLAS_CLOSE_TO_TRAY` | 关闭窗口时最小化到托盘 |
| `--no-tray` | `PALLAS_DESKTOP_NO_TRAY=1` | 禁用托盘（调试 / 无托盘环境） |
| `--smoke-test` | `PALLAS_DESKTOP_SMOKE_TEST=1` | 启动后加载控制台并自动退出 |
| `--devtools` | `PALLAS_DESKTOP_DEVTOOLS=1` | 打开开发者工具 |

## 托盘休眠与内存验证

控制台就绪后，收进托盘满 45 秒会释放空闲控制台视图，满 5 分钟会销毁隐藏的主窗口。两次计时都从隐藏开始。普通最小化不触发休眠。安装、更新、弹窗或退出过程中会跳过释放。托盘和后端保持运行，重新打开时按需重建窗口，恢复窗口位置、大小、最大化状态和桌面页签。控制台会重新加载原地址范围内的页面，未提交的表单和滚动位置可能丢失。

运行 `npm run build:ui` 后，在有托盘的桌面环境执行 `node scripts/tray-memory.cjs`。Linux 无显示器时可使用 `xvfb-run -a node scripts/tray-memory.cjs`。脚本使用临时配置，模拟控制台已就绪，不连接 WebUI 或启动 Bot。它将两个延迟缩短为 250 毫秒和 1 秒，连续检查两次休眠和唤醒，确认桌面渲染进程释放并只恢复一个。输出按 Electron 上报的进程统计，Linux 使用 PSS，其他平台使用工作集总和（可能重复计算共享内存）。

## 打包

```bash
npm run dist:win
npm run dist:mac
npm run dist:linux
```

产物输出到 `release/`。目前仅分发 Windows x64 安装器和便携版。macOS 与 Linux 打包配置供开发测试。

## Windows 安装与首次启动

NSIS 安装器只安装桌面应用。首次打开时，如果默认本机控制台未连接且无可用后端，应用内会显示「在这台电脑上启动牛牛」。已有健康控制台直接打开；已配置的本地后端照常复用，不会重复设置。便携版、macOS/Linux 和自定义控制台连接不会弹出设置，也不会下载后端，可选择已有安装目录。

- **本机 SQLite（单机推荐，默认）**：数据保存在本机，不需要安装数据库服务。
- **已有 PostgreSQL**：填写已经运行的实例，默认端口 `5432`。
- **已有 MongoDB**：填写已经运行的实例，默认端口 `27017`。

点击「准备并启动」后，应用会优先使用安装版内置的离线种子（`resources/seed/` 中的 Pallas-Bot 部署包（含 WebUI）、`uv` 与独立 Python 3.12，校验失败或缺失时自动回退从 GitHub 下载），再执行 `uv sync --extra perf` 安装项目依赖，随后启动本地后端。SQLite 需要所用的 Pallas-Bot Release 已包含单机 SQLite 支持。应用不会安装 PostgreSQL 或 MongoDB 服务，也不会替用户接入协议端或预装媒体服务（`Pallas-Bot-AI`）。托管后端启动时会把内置 `uv` 加入 `PATH` 并在未显式设置 `UV_PYTHON_INSTALL_DIR` 时透传内置独立 Python 目录，供 WebUI 扩展或媒体服务按需复用；Windows 下在 WebUI 安装媒体服务仍需本机提供 Git for Windows（`git` / Git Bash）、外部 Redis 与 `ffmpeg`。

本地打包带内置种子的 Windows 离线安装版可先运行 `npm run prepare:seed`（支持 `--platform`、`--arch`、`--bot-version`、`--out`），再执行 `npm run dist:win:setup:offline`；普通联网安装版执行 `npm run dist:win:setup`，便携版使用 `npm run dist:win:portable` 保持轻量。可用环境变量 `PALLAS_SEED_DIR` 覆盖默认种子目录。

后端默认位于 `%LOCALAPPDATA%\PallasBot\backend`。首启可选填管理员 QQ，写入新配置的 `[bootstrap].superusers`。默认折叠的「网络与高级选项」可设 PyPI / uv 镜像、HTTP / HTTPS 代理、GitHub 下载加速前缀、后端目录和控制台端口。安装清单及 `settings.json` 会记录后端位置，控制台默认监听 `127.0.0.1:8088`。向导会提示端口冲突，已有健康控制台则直接连接。

准备时会显示下载进度和依赖安装摘要，可取消并重试。若失败，可从「打开日志」查看 `install.log`。向导分别保留各数据库类型未保存的连接字段。已有配置和数据会保留，卸载桌面应用也会保留后端目录。

可用环境变量 `PALLAS_BOT_VERSION`、`PALLAS_BOT_SHA256`、`PALLAS_UV_VERSION` 固定下载版本或校验值，`UV_DEFAULT_INDEX` 指定 Python 包索引。
