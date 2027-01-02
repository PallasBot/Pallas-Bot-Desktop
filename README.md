<div align="center">
  <img alt="Pallas-Bot Desktop" src="docs/assets/project-icon.png" width="220" height="220" />
  <h1>Pallas-Bot Desktop</h1>

  <p><em>「我是来自米诺斯的祭司帕拉斯，会在罗德岛休息一段时间......<br>虽然这么说，我渴望以美酒和戏剧被招待，更渴望走向战场。」</em></p>

  <p><b>在自己的电脑上养一只牛牛。</b><br>帮你装好 Pallas-Bot，启动后直接打开控制台。</p>

[![最新版本](https://img.shields.io/github/v/release/PallasBot/Pallas-Bot-Desktop)](https://github.com/PallasBot/Pallas-Bot-Desktop/releases)
[![Windows](https://img.shields.io/badge/Windows-x64-0078D4)](https://github.com/PallasBot/Pallas-Bot-Desktop/releases)
[![license](https://img.shields.io/badge/license-MIT-FE7D37)](LICENSE)

[下载安装包](https://github.com/PallasBot/Pallas-Bot-Desktop/releases) · [牛牛主仓](https://github.com/PallasBot/Pallas-Bot) · [连接 QQ](https://PallasBot.github.io/Pallas-Bot-Docs/guide/connect-qq) · [反馈问题](https://github.com/PallasBot/Pallas-Bot/issues/new/choose)

</div>

## 🐮 我该下载哪个？

打开[下载页](https://github.com/PallasBot/Pallas-Bot-Desktop/releases)，展开对应版本的 **Assets**。目前提供 Windows x64 安装版与便携版。

- **第一次养牛牛**：选 `Pallas-Bot-Setup-…-x64.exe`。安装版已内置当前版本的牛牛本体（含控制台 WebUI）、`uv` 和独立 Python 3.12，首次运行无需从 GitHub 下载它们，只需联网安装 Python 依赖即可启动。
- **已经装好牛牛**：也可以选 `Pallas-Bot-Portable-…-x64.exe`。便携版保持轻量（不含内置后端），可连接正在运行的控制台或选择已有后端目录，不会自动下载后端。

> 当前尚未进行 Windows 代码签名，系统可能提示发布者未知。请只从本仓库下载。可在下载目录打开 PowerShell，运行 `Get-FileHash .\Pallas-Bot-*.exe -Algorithm SHA256`，与同一版本的 `SHA256SUMS.txt` 核对。校验不一致请勿运行。

## 🚀 第一次启动

1. 双击安装版，选好桌面应用的安装位置，安装完成后打开 Pallas-Bot。
2. 保留默认的 **SQLite**，可选填管理员 QQ，多个号码用逗号分隔。展开「网络与高级选项」可配置镜像、代理，也可更改后端安装目录或控制台端口。
3. 点击「准备并启动」。安装版会优先解压内置的牛牛本体、WebUI、`uv` 与 Python 3.12，再联网从 Python 软件源安装运行依赖（可在「网络与高级选项」切换清华 / 阿里云镜像或代理），界面会显示进度，可随时点击「取消准备」，稍后重试。
4. 等控制台自动打开。首次进入时会弹窗提示初始登录密钥并支持一键复制，也可在托盘「复制初始登录密钥」或后端目录 `data\pallas_console\default_login_password.txt` 中查看。修改密钥后该文件会自动移除。
5. 配置 OneBot V11 协议端后，给牛牛发一句 `牛牛帮助`。详见[连接 QQ](https://PallasBot.github.io/Pallas-Bot-Docs/guide/connect-qq)。

<details>
<summary>看看首次启动界面</summary>

![首次启动时可选择本机 SQLite 或已有数据库](assets/setup.png)

</details>

如果已经有可用的 PostgreSQL 或 MongoDB 服务，可以在第二步填写连接信息。安装器不会安装这两种数据库服务，也不会自动安装 QQ 协议端或媒体服务（唱歌 / TTS，`Pallas-Bot-AI`）。已有可用的本机控制台时，桌面版会直接打开它。

如需使用唱歌、TTS 等媒体能力，请在登录控制台 WebUI 后进入「媒体服务」页按需安装。桌面端启动后端时会自动透传内置的 `uv` 与独立 Python 3.12，但 Windows 下首次安装媒体服务仍需本机提前准备好 Git for Windows（提供 `git` 与 Git Bash）、外部 Redis 与 `ffmpeg`。

Bot v4.8.0 的密钥写入代码调用了 Windows 不支持的 `os.fchmod`。桌面版仅在新解压的文件内容与该版本一致时，先将后端目录的访问权限限制为当前 Windows 用户，再让密钥文件继承该权限。已有安装不会被修改。

顶部融合标题栏支持随时在「控制台 / 启动与连接 / 运行日志 / 桌面设置」间切换且不刷新控制台。可在「桌面设置」中管理开机自启、自动启动后端、最小化到托盘、明暗主题以及本地 Bot / WebUI 一键更新；发现桌面端新版本时也会在应用内与托盘提供更新入口。

### 桌面端自动更新

为当前 Windows 用户安装的桌面端可在「桌面设置 → 常规与启动行为」开启「自动更新桌面端并重启」，默认关闭。开启时会立即检查，之后每次启动和运行期间每 6 小时检查一次。Beta 用户会收到版本号更高的测试版或正式版，升级到正式版后只接收正式版。

开启前请保存正在编辑的内容。发现新版后，桌面端会下载并校验安装包，静默安装并自动重启。由桌面端托管且更新前正在运行的 Bot 会短暂停机后恢复，已停止的 Bot 不会因此启动。独立运行的 Bot 不受自动更新影响。这个开关只更新桌面端，不升级 Bot 或 WebUI。

便携版和为所有用户安装的版本请继续使用手动更新。旧版需要先手动更新到带此开关的版本。

## 🛠️ 遇到问题了？

- **下载中断**：点击「打开日志」，查看 `install.log` 中失败的步骤。修复网络或权限问题后点击「重试准备」。
- **控制台打不开**：默认地址为 `http://127.0.0.1:8088/pallas/`。首次准备时如果提示端口被占用，可在「网络与高级选项」更换端口。其他连接设置见[开发说明](DEVELOPMENT.md)。
- **想备份或卸载**：后端默认放在 `%LOCALAPPDATA%\PallasBot\backend`。卸载桌面版会保留后端、配置和数据。备份前请停止牛牛，保存完整的 `config` 和 `data` 目录。外部数据库需要单独备份。
- **反馈问题**：请附上 Windows 版本、桌面版版本、失败步骤和相关日志。先删去登录密钥、数据库密码和账号等隐私信息。

## 🧩 参与开发

桌面客户端采用 [MIT 许可](LICENSE)，下载的 [Pallas-Bot](https://github.com/PallasBot/Pallas-Bot) 及其依赖遵循各自的许可。开发、调试和打包见[开发说明](DEVELOPMENT.md)。
