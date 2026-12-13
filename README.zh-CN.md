# AliasMode 本地代理库版

[English](README.md)

这个分支为 AliasMode 的本地工作区增加了可复用的代理库。代理保存一次，就可以在多个浏览器环境中选择，也可以在同一个页面检测出口归属地。

## 这个分支的改动

- **统一管理代理。** 代理库可以新增、编辑、搜索、检测和删除代理，支持 HTTP、HTTPS、SOCKS5 及账号密码认证。列表显示出口 IP、归属地、时区和最近检测结果。
- **在环境间复用代理。** 新建或编辑环境时，可以选择已有代理，也可以就地添加。首次打开代理库时会导入现有本地环境的代理并去重。编辑共享代理前可以查看引用它的环境。
- **地区参数跟随代理。** 根据检测到的出口设置时区和默认语言。编辑环境时可选择保留原指纹或生成新指纹。生成新指纹会清除该环境的浏览器数据，包括登录会话。
- **检测和浏览器共用转发。** 本地浏览器启动和代理检测使用同一套转发逻辑。HTTPS 代理在独立进程中建立 TLS 连接并校验证书，将连接故障与管理界面隔离。检测显式指定路由，避免终端的代理变量绕过代理中继。

## AliasMode 原有功能

- 独立的浏览器环境与会话，支持分组、指纹预设、扩展、导入导出和回收站。
- 支持 AliasMode Firefox、AliasMode Chromium，兼容的环境也可以选择 CloakBrowser。
- 提供兼容 AdsPower 的本地 API、Playwright 脚本和 MCP 浏览器工具。
- **Local 模式**无需账号，环境和代理库保存在当前电脑。**Cloud 模式**通过托管服务提供共享工作区和环境同步。新版代理库用于 Local 模式。

## 安装方式

### 安装 macOS 桌面版

已有本分支的安装包时，打开 `.dmg`，将 **AliasMode** 拖入「应用程序」。也可以直接复制构建出的 `AliasMode.app`。替换已有应用前先退出 AliasMode 并备份应用数据。启动后选择 **Local**，即可使用代理库。

本分支已在 Apple Silicon Mac 上完成构建和验证。本地构建采用临时签名，未经过 Apple 公证。

### 在 macOS 上自行打包

安装 Bun、Rust/Cargo，以及 Xcode 或 Xcode 命令行工具。在目标架构的 Mac 上执行以下命令。

```sh
git clone https://github.com/hackliehan/aliasmode.git
cd aliasmode
bun install --frozen-lockfile
bun run desktop:prepare:macos
bunx tauri build --bundles app
```

应用输出到 `src-tauri/target/release/bundle/macos/AliasMode.app`。如需同时生成磁盘镜像，可运行 `bun run desktop:build:macos`。Windows 和 Linux 保留原有构建入口 `desktop:build:nsis` 和 `desktop:build:linux`。

### 从源码运行本地管理界面

在克隆后的仓库中安装依赖、准备固定版本的浏览器运行时。单独指定数据目录，可将源码运行的环境与桌面版的数据隔离开。

```sh
bun install --frozen-lockfile
bun cli.ts setup --state-root "$HOME/.aliasmode-fork"
bun cli.ts start --state-root "$HOME/.aliasmode-fork"
```

打开 `http://127.0.0.1:50400`，选择 **Local**。

## 许可证与原仓库

应用采用 [Apache-2.0](LICENSE) 许可证。上游版本和文档见 [AliasMode 原仓库](https://github.com/aliasmode/aliasmode)。

## Skills 私有云同步

桌面版登录页可输入 Skills 服务域名或 HTTPS 根地址。用 Skills 后台账号和密码登录后，应用重启到本地工作区。已使用本地工作区时，可以直接从侧栏「私有云同步」登录。留空服务端地址可使用官方云。

- 在有数据的机器上选择「上传到云端」。其他机器登录同一服务后选择「下载并合并」。每次换机器前请手动上传。
- 上传会替换云端快照。云端版本更新时必须先下载。下载更新相同 ID 的配置与代理、同名预设，保留本机独有项目。请先关闭相关浏览器窗口。两台机器同时编辑相同配置时，下载会以云端为准。
- 同步浏览器配置、代理库（含代理凭据）、分组和指纹预设。网站账号密码、Cookie、扩展文件、浏览历史和浏览器内核文件留在本机。
- 登录态有效期 180 天。「退出私有云」注销当前会话。设备在应用数据目录的 lake-sync.json 保存会话令牌和快照加密密钥，请勿分享该文件。客户端不保存 Skills 密码。
- 使用 Bun 1.2.21 和项目锁文件构建。Linux、Windows 和 macOS 的安装包分别在对应系统执行 `bun run desktop:build:linux`、`bun run desktop:build:nsis` 和 `bun run desktop:build:macos`。官方更新包不包含本分支改动。
