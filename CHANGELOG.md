# Pallas-Bot Desktop

## [0.1.0-beta.2](https://github.com/PallasBot/Pallas-Bot-Desktop/releases/tag/v0.1.0-beta.2)

### Added

- 首次启动支持选择 PyPI / uv 国内镜像、配置 HTTP/HTTPS 代理和 GitHub 加速前缀。
- 首次启动显示实时下载百分比与依赖安装进度，并支持安全取消与重试。
- 首次启动支持选填管理员 QQ（自动写入 `superusers`）、自定义后端安装目录，以及控制台端口冲突检测与修改。
- 托盘菜单新增打开后端目录、切换关闭到托盘、切换开机自启，以及轻量新版本更新提醒。

### Fixed

- 修复 Windows 退出或重启托管后端时子进程残留占端口的问题。
- 完善已有配置端口识别、自定义端口持久化、浏览器受限端口拦截及代理凭据日志脱敏。

## [0.1.0-beta.1](https://github.com/PallasBot/Pallas-Bot-Desktop/releases/tag/v0.1.0-beta.1)

### Added

- Windows x64 安装版首次启动时可自动下载牛牛、准备 Python 环境并打开控制台。
- 默认使用本机 SQLite，也可连接已有 PostgreSQL 或 MongoDB。
- 支持查看安装进度、打开日志、失败重试和复用已有安装目录。
- 提供便携版，方便已有后端的用户直接打开控制台。
