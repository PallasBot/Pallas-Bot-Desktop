<div align="center">
  <img alt="Pallas-Bot" src="assets/icon.png" width="220" height="220" />
  <h1>Pallas-Bot Desktop</h1>

  <p><em>「我是来自米诺斯的祭司帕拉斯，会在罗德岛休息一段时间......<br>虽然这么说，我渴望以美酒和戏剧被招待，更渴望走向战场。」</em></p>

  <p><b>在自己的电脑上养一只牛牛。</b><br>帮你装好 Pallas-Bot，启动后直接打开控制台。</p>

[![最新版本](https://img.shields.io/github/v/release/PallasBot/Pallas-Bot-Desktop?include_prereleases)](https://github.com/PallasBot/Pallas-Bot-Desktop/releases)
[![Windows](https://img.shields.io/badge/Windows-x64-0078D4)](https://github.com/PallasBot/Pallas-Bot-Desktop/releases)
[![license](https://img.shields.io/badge/license-MIT-FE7D37)](LICENSE)

[下载安装包](https://github.com/PallasBot/Pallas-Bot-Desktop/releases) · [牛牛主仓](https://github.com/PallasBot/Pallas-Bot) · [连接 QQ](https://PallasBot.github.io/Pallas-Bot-Docs/guide/connect-qq) · [反馈问题](https://github.com/PallasBot/Pallas-Bot-Desktop/issues/new)

</div>

## 🐮 我该下载哪个？

打开[下载页](https://github.com/PallasBot/Pallas-Bot-Desktop/releases)，展开对应版本的 **Assets**。目前提供 Windows x64 测试版。

- **第一次养牛牛**：选 `Pallas-Bot-Setup-…-x64.exe`。首次运行会帮你准备 Python、uv 和牛牛本体。
- **已经装好牛牛**：也可以选 `Pallas-Bot-Portable-…-x64.exe`。便携版可以连接正在运行的控制台或选择已有后端目录，不会自动下载后端。

> 测试版尚未进行 Windows 代码签名，系统可能提示发布者未知。请只从本仓库下载。可在下载目录打开 PowerShell，运行 `Get-FileHash .\Pallas-Bot-*.exe -Algorithm SHA256`，与同一版本的 `SHA256SUMS.txt` 核对。校验不一致请勿运行。

## 🚀 第一次启动

1. 双击安装版，选好桌面应用的安装位置，安装完成后打开 Pallas-Bot。
2. 保留默认的 **SQLite**，点击「准备并启动」。第一次需要联网访问 GitHub 和 Python 软件源，可能需要几分钟。
3. 等控制台自动打开。第一次登录用启动日志里的初始密钥，也可以按 `Win + R` 打开 `%LOCALAPPDATA%\PallasBot\backend\data\pallas_console\default_login_password.txt` 查看。修改密钥后这个文件会移除。
4. 在 `%LOCALAPPDATA%\PallasBot\backend\config\pallas.toml` 的 `[bootstrap]` 下，将 `superusers = []` 改为自己的管理员 QQ 号，例如 `superusers = ["123456789"]`，保存并重启后端。
5. 按[连接 QQ](https://PallasBot.github.io/Pallas-Bot-Docs/guide/connect-qq) 配置 OneBot V11 协议端。连上后给牛牛发一句 `牛牛帮助`。

<details>
<summary>看看首次启动界面</summary>

![首次启动时可选择本机 SQLite 或已有数据库](assets/setup.png)

</details>

如果已经有可用的 PostgreSQL 或 MongoDB 服务，可以在第二步填写连接信息。安装器不会安装这两种数据库服务，也不会自动安装 QQ 协议端。已有可用的本机控制台时，桌面版会直接打开它。

Bot v4.8.0 的密钥写入代码调用了 Windows 不支持的 `os.fchmod`。桌面版仅在新解压的文件内容与该版本一致时，先将后端目录的访问权限限制为当前 Windows 用户，再让密钥文件继承该权限。已有安装不会被修改。

## 🛠️ 遇到问题了？

- **下载中断**：点击「打开日志」，查看 `install.log` 中失败的步骤。修复网络或权限问题后点击「重试准备」。
- **控制台打不开**：检查本机 `8088` 端口是否被占用。默认地址为 `http://127.0.0.1:8088/pallas/`，自定义地址见[连接设置](DEVELOPMENT.md)。
- **想备份或卸载**：后端放在 `%LOCALAPPDATA%\PallasBot\backend`，与桌面应用分开存放。卸载桌面版会保留后端、配置和数据。备份前请停止牛牛，保存完整的 `config` 和 `data` 目录；外部数据库需要单独备份。
- **反馈问题**：请附上 Windows 版本、桌面版版本、失败步骤和相关日志。先删去登录密钥、数据库密码和账号等隐私信息。

## 🧩 参与开发

桌面客户端采用 [MIT 许可](LICENSE)，下载的 [Pallas-Bot](https://github.com/PallasBot/Pallas-Bot) 及其依赖遵循各自的许可。开发、调试和打包见[开发说明](DEVELOPMENT.md)。
