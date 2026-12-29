# Pallas-Bot Desktop

## [0.2.0-beta.1](https://github.com/PallasBot/Pallas-Bot-Desktop/releases/tag/v0.2.0-beta.1)

### Added

- 启动与连接页按实际连接检查、进程启动、后端与前端就绪及页面加载阶段展示真实进度，本地托管启动期间实时展示最近日志（默认 7 行，可展开和复制，自动脱敏）。

### Changed

- 拆分主进程 `main.cjs` 为模块化目录（状态、窗口与视图、后端服务、托盘菜单、首次设置、IPC 路由），统一管理定时器与退出清理。
- 新增托盘温和档节能：最小化隐藏到托盘 45 秒后自动释放空闲的控制台视图进程，恢复窗口时自动重建并重新加载，保留初始密钥与视图状态；离线健康检查增加退避并在托盘期降频。
- 移除打包产物中冗余的前端构建依赖与静态图资源，`app.asar` 体积大幅缩减。
- 优化日志与主线程性能：后端日志复用文件描述符并支持 5 MB 轮转、错误摘要改为只读末尾 16 KB；内置日志页封顶保留最新 2,000 行并在窗口隐藏时暂停轮询；Windows 注册表安装目录探测异步化；标题栏呼吸灯改为合成层动画。

## [0.1.0](https://github.com/PallasBot/Pallas-Bot-Desktop/releases/tag/v0.1.0)

### 更新公告

- **首个 Windows x64 正式版**：
  - 提供独立安装版（NSIS）与便携版（Portable），安装版首次启动引导完成 Python、uv 与 Pallas-Bot 后端准备并自动打开控制台，便携版可直接连接运行中的控制台或复用已有后端目录
  - 默认使用本机 SQLite 零配置启动，也可连接已有 PostgreSQL 或 MongoDB，并支持在首次设置时填写管理员 QQ、配置国内镜像 / HTTP / SOCKS5 代理 / GitHub 加速前缀与 GitHub 令牌、自定义后端目录与控制台端口
  - 安装器自动拦截已有 Pallas-Bot 后端、Git 仓库或非空目录，卸载桌面应用时保留独立存放的后端、配置与数据
- **融合壳层与多视图工作台**：
  - 采用无边框融合顶栏与独立控制台保活视图，切换至启动与连接、运行日志或桌面设置后再返回控制台不重载页面、不丢失状态
  - 界面设计对齐 `Pallas-Bot-WebUI`，支持「跟随系统 / 浅色 / 深色」主题切换并持久化
- **内置运行日志与桌面设置**：
  - 内置只读运行日志面板，实时查看后端输出、桌面日志、安装日志与最新 Bot 日志，支持搜索、错误/警告筛选、暂停、清屏与一键复制
  - 内置桌面设置页，集中管理开机自启、启动自动拉起后端、关闭最小化到托盘、初始登录密钥查看、本地 Bot 与 WebUI 一键更新及返回首次设置
  - 退出时展示优雅关闭过场并彻底清理托管后端及同目录残留守护进程

## [0.1.0-beta.9](https://github.com/PallasBot/Pallas-Bot-Desktop/releases/tag/v0.1.0-beta.9)

### Added

- 桌面端渲染层全面升级为 React 19 + TypeScript + Vite + Tailwind CSS v4 架构，设计语言与明暗配色对齐 `Pallas-Bot-WebUI`，支持在桌面端一键切换「跟随系统 / 浅色 / 深色」主题并持久化。
- 新增无边框融合标题栏与 `WebContentsView` 常驻保活壳层：顶部常驻后端状态呼吸灯、视图切换（控制台 / 启动与连接 / 运行日志 / 桌面设置）及快捷启停/刷新操作，切去设置或日志再返回控制台不刷新、不丢失页面状态。
- 新增内置只读「运行日志」面板：支持按源切换（后端输出 / 桌面日志 / 安装日志 / Bot 日志）、实时增量跟随、关键词搜索、中英文错误与警告筛选、暂停、自动滚底、清屏及一键复制。
- 全面重做首次安装向导、启动与连接台、桌面设置页，并用应用内弹窗与 Toast 替代系统原生关闭确认与初始登录密钥弹窗。

## [0.1.0-beta.8](https://github.com/PallasBot/Pallas-Bot-Desktop/releases/tag/v0.1.0-beta.8)

### Added

- 新增退出时的优雅关闭过场动画，并清理同目录残留的 daemon 守护进程。

## [0.1.0-beta.7](https://github.com/PallasBot/Pallas-Bot-Desktop/releases/tag/v0.1.0-beta.7)

### Added

- 启动器界面重构为与 PBWebUI 控制台风格统一的双栏工作台：左栏展示品牌状态、导航与纵向安装进度，右栏拆分「全新安装」与「连接已有」分栏，错误提示条贴顶常驻。
- 内置「桌面设置」页面（左栏及系统托盘「桌面设置…」直达），集中管理自动启动后端、关闭最小化到托盘、开机自启、恢复关闭询问及目录日志快捷入口，进入控制台后可随时切换并一键返回。
- 首次安装页面自动异步预查并展示即将安装的最新 `Pallas-Bot` 与 `WebUI` 版本（通过 302 重定向获取，不消耗 GitHub API 限流配额）。
- 「桌面设置」页新增「版本与组件更新」卡片，支持在启动器内直接更新本地 `Pallas-Bot` 后端（保留配置与数据、拦截 Git 源码仓库）与控制台 `WebUI`（原子替换失败回滚）。
- 初始页与托盘新增「停止后端」操作。

### Fixed

- 修复退出桌面端时未清理本机已配置后端（含升级覆盖后残留的本地进程）的问题，退出时统一按本地配置目录停止后端。

## [0.1.0-beta.6](https://github.com/PallasBot/Pallas-Bot-Desktop/releases/tag/v0.1.0-beta.6)

### Added

- 启动桌面应用或切换已有后端目录后，默认停留在初始页面等待用户点击「启动后端」确认拉起，并在托盘提供「启动应用时自动启动后端」开关。
- 首次点击窗口右上角关闭时新增确认弹窗，支持选择「最小化到托盘 / 直接退出」并记住偏好。
- 检测到首次生成的 `default_login_password.txt` 时，首次进入控制台弹窗展示初始登录密钥并支持一键复制，托盘同步提供「复制初始登录密钥」入口。
- 首次设置「网络与高级选项」新增 GitHub 令牌输入框，用于避免 GitHub API 403 限流并同步写入 `config/pallas.toml` 的 `[env].PALLAS_PROTOCOL_GITHUB_TOKEN`。

### Fixed

- 统一使用 Electron `net.request` 发起安装下载与版本解析，修复代理环境下 GitHub 302 重定向解析失败的问题。
- 在「更改后端安装目录」按钮下方就近显示目录校验错误，避免展开高级选项时漏看顶部提示。

## [0.1.0-beta.5](https://github.com/PallasBot/Pallas-Bot-Desktop/releases/tag/v0.1.0-beta.5)

### Added

- 加载页与托盘菜单新增「返回首次设置」入口，可一键清除旧后端绑定并回到配置向导（保留托盘与开机自启偏好）。
- 首次设置检测到已有 `config/pallas.toml` 时，支持可选勾选「重新选择数据库」，自动备份原配置为 `.bak` 后切换为 SQLite / PostgreSQL / MongoDB。

### Fixed

- 后端进程非零退出时补充提取 `uv` 等 CLI 的 `error:` 输出摘要，避免界面仅显示退出码。

## [0.1.0-beta.4](https://github.com/PallasBot/Pallas-Bot-Desktop/releases/tag/v0.1.0-beta.4)

### Fixed

- 禁止 NSIS 安装器将桌面应用安装到已有 Pallas-Bot 后端目录、Git 仓库或非空目录，防止后续升级或卸载时误清空用户原有文件。

## [0.1.0-beta.3](https://github.com/PallasBot/Pallas-Bot-Desktop/releases/tag/v0.1.0-beta.3)

### Added

- 加载页支持直接填写自定义控制台地址或端口连接已有后端，首启检测到目标端口已有 Pallas 控制台时按钮自动切换为「直接连接控制台」。
- 托盘与加载页新增「打开后端日志（目录）」入口，便于直接查看后端启动日志。
- 自动探测桌面应用所在同目录的已有 Pallas-Bot 安装；安装向导代理支持 `socks5://` / `socks5h://`。

### Fixed

- 默认下载改用 Electron `net.fetch` 自动继承系统代理，并将 180 秒整包硬超时改为 45 秒空闲超时与自动重试；GitHub 加速前缀覆盖最新版本号重定向。
- 修复全新安装首次启动时前端尚未拉取完成即直接进入 503 页面的问题。
- 新增 Windows 自定义后端目录路径长度校验，避免深层 `.venv` 路径触发 `MAX_PATH` 加载失败。
- 修复系统 `PATH` 未安装 `uv` 时选择已有目录直接 `ENOENT` 的问题，自动回退桌面端自带 `uv` 并给出清晰中文提示。
- 优化托管后端退出与诊断：Windows 优先执行 `uv run pallas stop` 优雅停止，非零退出时自动提取后端启动器异常摘要，连接外部后端时禁用冲突的重启托管按钮。
- 修复 `pallas.toml` 引号字符串端口解析、旧 `.env` 无效端口回退以及注册表查询 stderr 乱码。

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
