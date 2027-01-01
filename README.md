<div align="center">

<img src="./res/logo.svg" width="96" height="96" alt="AnhePlayer Logo" />

# AnhePlayer

跨平台桌面音乐播放器：管理本地曲库、导入与更新在线歌单、切换洛雪音源、连接音乐服务器，也可以探索在线电台。

[English](./README_EN.md) | 简体中文 | [Android 版](https://github.com/raclen/AnhePlayer-Mobile) | [iOS 版](https://github.com/raclen/AnhePlayer-iOS)

[![License](https://img.shields.io/github/license/raclen/AnhePlayer-Desktop?style=flat&color=blue)](./LICENSE)
[![Version](https://img.shields.io/github/package-json/v/raclen/AnhePlayer-Desktop?style=flat&color=orange)](./package.json)
[![Release](https://img.shields.io/github/v/release/raclen/AnhePlayer-Desktop?style=flat&color=green)](https://anhe-player.loc.cc)
[![Downloads](https://img.shields.io/github/downloads/raclen/AnhePlayer-Desktop/total?style=flat&color=brightgreen)](https://anhe-player.loc.cc)
[![Stars](https://img.shields.io/github/stars/raclen/AnhePlayer-Desktop?style=flat&color=yellow)](https://github.com/raclen/AnhePlayer-Desktop/stargazers)

</div>

## 简介

AnhePlayer 支持 Windows、Linux 和 macOS，可以直接播放电脑上的音乐，读取音频文件中的封面与歌词，也可以使用自行导入的洛雪音源或连接兼容 Subsonic / OpenSubsonic 的音乐服务器。歌单和播放记录保存在本机，备份时可选择本地文件或自己的 WebDAV 服务。

桌面端使用 **Tauri v2 + Rust**，洛雪音源插件在 Web Worker 沙箱中运行。

<img width="1022" height="692" alt="AnhePlayer 桌面播放器界面" src="https://img.meituan.net/content/1a7c6bc9cfc1c3f7dfa9a95d2a194cf0337799.png" />

## 下载

从 [AnhePlayer 官网](https://anhe-player.loc.cc) 选择适合系统和处理器架构的安装包：

| 平台    | 架构 / 系统要求                                  | 安装格式                                |
| ------- | ------------------------------------------------ | --------------------------------------- |
| Windows | Windows 10 / 11，x64                             | `.exe`（NSIS）或 `.msi`，任选其一       |
| Linux   | amd64 / x86_64                                   | `.deb`（需要 WebKitGTK 4.1 等系统依赖） |
| macOS   | macOS 12+，Apple Silicon（arm64）或 Intel（x64） | `.dmg`，按芯片类型选择                  |

各平台下载以官网当次提供的资产为准；Windows 不提供便携 ZIP。

已安装的用户可在 **设置 → 关于 → 检查更新** 下载新版，签名校验通过后再选择「安装并重启」。

### 桌面端仓库迁移

桌面端后续开发与发版以本仓库 [AnhePlayer-Desktop](https://github.com/raclen/AnhePlayer-Desktop) 为准；[原仓库](https://github.com/raclen/AnhePlayer) 保留历史代码与版本。应用名称、用户数据标识和更新签名保持兼容。旧版客户端的过渡升级流程与维护说明见 [双仓库过渡版发布说明](./DESKTOP_TRANSITION_RELEASE.md)。

## 功能模块

| 模块         | 支持能力                                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 本地曲库     | 扫描文件夹，按歌曲、歌手、专辑或目录浏览和排序；读取内嵌封面与歌词，编辑音乐标签；内置本地 WMA 播放组件。                                  |
| 歌词与播放页 | 歌词搜索与关联、翻译显示、时间偏移和独立桌面歌词；可选 AMLL 逐字动效；全屏播放页支持跟随主题、深色、浅色或封面取色背景。                   |
| 在线发现     | 启用音源后搜索它支持的酷狗、网易云、QQ 音乐、酷我、咪咕或汽水平台；酷狗、网易云、QQ 音乐另有无需登录的排行榜和热门歌单。                   |
| 音乐账号     | 提供网易云、QQ 音乐、酷狗概念版和汽水音乐的独立账号专区，按平台能力查看推荐与账号歌单；详见下方说明。                                      |
| 歌单管理     | 创建、重命名、收藏和搜索歌单，批量添加歌曲；导入洛雪歌单或平台链接，并手动检查已绑定网易云公开歌单的新增曲目。                             |
| 播放队列     | 下一首播放、循环与随机、队列拖拽排序、批量收藏与下载；支持倍速、淡入淡出和内核支持时的输出设备选择；提前准备下一首在线歌曲以减少切歌等待。 |
| 下载管理     | 单曲下载可按可用档位选择音质，失败任务可重新选质或批量重试；可设置目录、默认音质、并发数和文件名，并补全内嵌标签、封面与歌词。             |
| 在线电台     | 国内精选与全球电台双目录，支持分类、搜索、地区筛选、收藏和收听历史；部分频道可显示节目单或实时标题。                                       |
| 音乐服务器   | 连接兼容 Subsonic / OpenSubsonic 的远程曲库，浏览与搜索歌曲、专辑、艺人、歌单和收藏，无需洛雪音源。                                        |
| 启动页与外观 | 在 **设置 → 定制** 选择启动页、修改侧栏名称或减少毛玻璃；支持内置主题、主题市场及自定义主题包。                                            |
| 快捷键与缓存 | 分别配置应用内和系统级快捷键；支持浏览器资源缓存容量上限与自动清理，不清除账号、歌单或播放记录。                                           |
| 备份与同步   | 文件备份、恢复及旧版数据导入；WebDAV 可手动或自动合并歌单与收藏，并按需同步音源脚本。                                                      |

## 账号与音乐服务器

在 **设置 → 扩展功能** 控制侧栏入口。**QQ 音乐、酷狗概念版、汽水音乐和音乐服务器默认隐藏**；关闭入口不会退出账号或删除数据。网易云推荐与电台入口也可在此调整。

| 入口       | 登录与能力边界                                                                                                                                                                                                                |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 网易云音乐 | 通过官方独立窗口登录，查看每日推荐、私人雷达及本账号创建或收藏的歌单。                                                                                                                                                        |
| QQ 音乐    | 提供 QQ 扫码、微信扫码及网页登录三个官方入口，查看「猜你喜欢」及创建或收藏的歌单；未自动切换登录方式时，可在官方页面手动选择。                                                                                                |
| 酷狗概念版 | 支持概念版 App 扫码或短信登录，提供每日推荐、红心电台、搜索与账号歌单；播放按官方账号权益提供的音质取流。下载使用另行导入的酷狗洛雪音源，可选择来源与品质；每日免费权益领取受平台资格限制，不保证领取成功或解锁全部会员内容。 |
| 汽水音乐   | 仅支持抖音 App 扫码的车机授权，查看账号资料与创建、收藏的歌单；登录不解锁会员音频，播放仍需兼容汽水的洛雪音源。                                                                                                               |
| 音乐服务器 | 添加自己的 Subsonic / OpenSubsonic 服务器地址及用户名、密码或服务端支持的 API Key；凭据加密保存在本机，曲库播放不依赖洛雪脚本。                                                                                               |

## 导入与更新歌单

### 洛雪歌单文件

导入洛雪歌单文件不需要音源或平台账号；播放其中的在线歌曲时，才需要支持对应平台的音源。

1. 在洛雪音乐中**导出歌单**（不是设置或完整备份）。在 AnhePlayer 左侧栏「创建的歌单」标题旁点击 **导入歌单**，选择「洛雪歌单文件（.lxmc / .json）」。
2. 打开文件；如果文件里有多个歌单，先选其中一个。播放器按原顺序读取支持的在线曲目并保留各自的平台，跳过重复、无效或不支持的条目。
3. 选择已有歌单，或沿用原名新建。导入的是曲目信息，不会下载音频或复制本地音乐文件。若拿到的是平台分享链接而非文件，在同一入口选择对应平台即可。

### 网易云公开歌单更新

在 **导入歌单** 中选择网易云公开歌单入口，粘贴歌单链接或 ID，可创建保留来源绑定的本地歌单。此方式无需登录网易云账号，但需要已加载且支持歌单读取的音源。

之后在歌单页手动 **查看更新**，预览并确认追加新曲目：不会后台自动刷新，不会向网易云账号回写，也不会删除或重排本地歌曲；手动移除过的已同步歌曲不会被再次加回。

## 备份与 WebDAV 同步

在 **设置 → 备份与恢复** 选择文件备份、恢复，或配置自己的 WebDAV 服务。WebDAV 自动同步默认关闭；也可随时点击「立即同步」。

- 可分别选择同步喜欢歌曲与自建歌单、国内与网络电台收藏、收藏的公开在线歌单入口。电台只同步 ID 与展示信息，在线歌单收藏只同步入口与展示信息，不包含直播地址、曲目明细或账号授权。
- **洛雪音源同步默认关闭。** 开启需确认：脚本会原文上传到自己的 WebDAV，其中可能含脚本自带的令牌或私有配置；请先检查脚本内容和服务访问权限。平台账号密码、登录态和账号私有歌单不在此同步范围。
- 首次备份或同步会在有权限时创建缺失的 `AnhePlayer` 目录；已有备份沿用原路径。测试连接与从云端恢复不会创建目录；测试连接成功不代表已有完整的读写权限。
- 同步不上传本地音频文件，也不能让另一台设备访问本机文件路径。恢复前请确认使用追加还是覆盖模式，覆盖模式会替换现有歌单。

## 音源与播放排查

- **安装与切换：** 在 **插件管理 → 安装插件** 选择本地洛雪 `.js` 脚本，或粘贴指向 `.js` 的 HTTP(S) 链接。可同时保留多个音源包；打开一个音源卡片的开关就会使用它，并关闭其他音源，无需卸载重装。
- **自动换源：** 播放失败时会先遍历当前脚本包内支持取流的平台，再按音源包顺序尝试其它已导入且加载成功的脚本；整轮最多等待 90 秒，单包最多 30 秒。成功播放并确认进度推进后，才会把成功脚本包设为默认；暂停、切歌、拖动进度或手动选源产生的旧结果会被丢弃。
- **搜得到但播不了：** 应用不内置在线歌曲的播放音源。搜索结果不等于有可用的播放地址或音质；点插件管理页的「检测」查看各平台结果，鼠标悬停在平台标签上可看失败原因。
- **下载音质：** 普通单曲下载会在适用时展示当前音源的可用音质；手动选择后严格按该来源和档位下载。使用默认 320K 下载且原平台只有 128K 或取流失败时，会尝试在当前音源支持的平台中匹配同曲 320K，再按缺失音质设置处理；不保证所有歌曲或档位可用，也不会自动跨脚本包换源。
- **音源更新：** 脚本更新提示显示在插件管理页的当前音源名称旁，点击提示图标查看详情；不会在启动或播放时自动弹窗。
- **播放中断：** 在 **设置 → 关于 → 日志与错误排查** 查看、复制或导出播放、缓冲、换源和网络异常记录。日志仅保存在本机，不自动上传。
- **网络代理：** 应用默认直连，不跟随系统代理。如需代理，在 **设置 → 网络** 填写 HTTP 代理（可带用户名和密码），重启后网页请求也会生效；不会修改系统代理。

## 主题包

AnhePlayer 支持通过主题包自定义界面外观。本地内置主题包括浅色主题和纯黑主题，主题市场里还提供了多套可直接安装的策展主题。

主题包可以是一个文件夹，也可以是 `.mftheme` 压缩包：

```text
my-theme/
├── config.json
├── index.css
├── preview.png
└── iframes/
    └── app.html
```

`config.json` 示例：

```jsonc
{
    "name": "主题名称",
    "preview": "#000000",
    "description": "主题描述",
    "author": "作者",
    "authorUrl": "https://example.com",
    "version": "1.0.0",
    "srcUrl": "https://example.com/theme.mftheme",
    "thumb": "@/thumb.png",
    "blurHash": "LEHV6nWB2yk8pyo...",
    "iframe": {
        "app": "@/iframes/app.html",
    },
}
```

路径中的 `@/` 表示主题包根目录。完整主题变量可参考内置浅色主题：

[`res/builtin-themes/light/index.css`](./res/builtin-themes/light/index.css)

主题市场当前提供的策展主题包括：

- `柔雾白昼`：Figma 风格浅色主题
- `极夜流光`：Figma 风格深色主题
- `Silk Motion`：更偏 Apple Music 风
- `Pulse Grid`：更偏 Linear / Raycast 风
- `Hype Wave`：更偏潮流音乐产品风
- `SaltUI-浅色` / `SaltUI-深色`：SaltUI 风格的极简卡片主题

## 开发

### 环境要求

| 依赖    | 版本   | 说明                                                 |
| ------- | ------ | ---------------------------------------------------- |
| Node.js | 22     | 前端与构建环境                                       |
| pnpm    | 9+     | 包管理器                                             |
| Rust    | stable | Tauri 开发与打包；还需对应平台的原生开发环境，见下文 |

- **Windows：** Visual Studio C++ Build Tools（MSVC x64）、WebView2 Runtime；编译 WMA 组件另需 MSYS2 **MSYS** 的 `make`、`diffutils`、`curl`、`tar` 和 `xz`。
- **Linux：** C/C++ 编译器与 `make`、`curl`、`xz`，以及 WebKitGTK 4.1、AppIndicator、librsvg 和 OpenSSL 开发库；Ubuntu 构建依赖可参考 [预览工作流](./.github/workflows/tauri-desktop-preview.yml)。
- **macOS：** Xcode 命令行工具；目标最低 macOS 12，可分别构建 Apple Silicon 与 Intel 版本。

> 详细的 Tauri v2 架构设计与迁移细节请参考 [Tauri 迁移与开发指南](./TAURI_MIGRATION_GUIDE.md)。

### 快速开始

```bash
git clone https://github.com/raclen/AnhePlayer-Desktop.git
cd AnhePlayer-Desktop
pnpm install

# 启动 Tauri v2 开发环境
# 需要完整 WMA 能力时，先完成下方对应平台的原生组件构建
pnpm tauri:dev
```

### 常用命令

| 命令                       | 说明                                                   |
| -------------------------- | ------------------------------------------------------ |
| `pnpm tauri:dev`           | **Tauri v2 开发模式** (Vite + Rust 核心)               |
| `pnpm tauri:build`         | 构建当前平台的 Tauri 安装包；正式打包前需准备 WMA 组件 |
| `pnpm build:tauri-prepare` | 仅构建 Vite 前端，不生成安装包                         |
| `pnpm exec tsc --noEmit`   | TypeScript 类型检查                                    |
| `pnpm run lint`            | 代码检查                                               |
| `pnpm run format`          | 格式化代码                                             |
| `pnpm run format:check`    | 只检查格式，不改写文件                                 |

### 本地 WMA 组件与构建

桌面安装包内置本地 WMA 组件，不要求用户安装额外编解码器。正式打包或完整原生验证前，必须先构建对应目标的静态库，并设置 `ANHE_WMA_REQUIRED=1`，使缺库时构建直接失败；不设置该变量的开发构建可能只警告并省略 WMA 能力，不能作为正式安装包发布。

| 平台                | 原生构建命令                           | 同平台冒烟验证命令                     | 构建环境                                                           |
| ------------------- | -------------------------------------- | -------------------------------------- | ------------------------------------------------------------------ |
| Windows x64         | `bash native/wma/build.sh windows-x64` | `bash native/wma/smoke.sh windows-x64` | MSVC x64 + MSYS2 **MSYS** 工具，见上方环境要求                     |
| Linux amd64         | `bash native/wma/build.sh linux-x64`   | `bash native/wma/smoke.sh linux-x64`   | x64 C 编译器、`make`、`curl` 和 `xz`                               |
| macOS Apple Silicon | `bash native/wma/build.sh macos-arm64` | `bash native/wma/smoke.sh macos-arm64` | Xcode 命令行工具；可交叉编译，运行冒烟需 ARM 宿主                  |
| macOS Intel (x64)   | `bash native/wma/build.sh macos-x64`   | `bash native/wma/smoke.sh macos-x64`   | macOS 构建机与 Xcode 命令行工具；ARM 宿主运行 x64 冒烟需 Rosetta 2 |

Windows 先初始化 Visual Studio 的 x64 开发环境，再让 MSYS2 **MSYS** shell 继承该环境执行上述原生构建与冒烟命令。不要使用 MinGW shell，也不要让 GNU `link.exe` 覆盖 MSVC 链接器。Tauri / cargo 则回到已初始化 MSVC 环境的 PowerShell 执行：

```powershell
$env:ANHE_WMA_REQUIRED = '1'
pnpm tauri:build
```

Linux / macOS 同样先执行各自的原生构建与冒烟命令，再以 `ANHE_WMA_REQUIRED=1` 运行 Tauri / cargo；CI 已自动完成这些步骤。

## 发布

项目通过 GitHub Actions 构建桌面安装包，验证与发版严格分开：

- [`Tauri Build & Release`](./.github/workflows/tauri-build.yml)：仅在 `raclen/AnhePlayer-Desktop` 推送 `v*` 标签时尝试构建 Windows x64、Linux amd64 与 macOS（Apple Silicon / Intel）安装包及签名更新资产。Windows 构建必须成功，Linux / macOS 失败或取消不阻断草稿生成，因此需按当次成功资产核对平台范围。CI 上传后保留草稿 Release，核对安装包、签名与 `latest.json` 后再手动公开。旧库标签不再自动构建或发版；`workflow_dispatch` 只验证 Windows 原生构建与编译并上传 artifact，跳过安装包打包，不创建 tag 或 Release。
- [`Linux & macOS Desktop Preview`](./.github/workflows/tauri-desktop-preview.yml)：可用 `workflow_dispatch` 构建 Linux / macOS 预览安装包，只上传 artifact；默认独立预览包含启动冒烟；正式发版调用或启用 `signed-updates` 时生成签名更新资产并跳过启动冒烟，此时 macOS 两种架构在 Intel runner 交叉构建，ARM WMA 冒烟只验证编译链接；应用采用 ad-hoc 签名，不等同于 Apple Developer ID 签名或公证。
- [`Desktop Check`](./.github/workflows/desktop-check.yml)：`main` 推送、面向 `main` 的 Pull Request 或手动执行时，执行 Windows WMA 组件、非 UI 回归、类型检查和 Rust 编译检查；另有 Linux Rust 编译与网易云原生单测，不打包、不签名、不发版。

三个平台的安装包都通过基础 Tauri 配置携带 `licenses/wma/LICENSE.LGPL-3.0`、`licenses/wma/LICENSE.GPL-3.0` 和 `licenses/wma/NOTICE.md`（相对于应用资源目录）。Windows 标签构建还执行以下命令，生成与二进制对应的源码归档，并作为同一 Release 的独立附件上传；它不进入 `latest.json`，不改变应用内更新流程：

```bash
bash native/wma/build.sh source wma-source/anhe-wma-source-ffmpeg-8.1.4.tar.xz
```

归档包含 FFmpeg 原始源码包、本地适配层、构建与冒烟脚本、测试及许可证；修改、重编译和重新链接方法见 [WMA 组件声明](./native/wma/NOTICE.md)。

## 贡献

欢迎提交 Issue 和 Pull Request。开发前请先阅读 [贡献指南](./CONTRIBUTING.md)。

## 原仓库 Star 历史

下图保留原仓库的历史统计，不代表新仓库继承了这些 Stars。

[![Star History Chart](https://api.star-history.com/svg?repos=raclen/AnhePlayer&type=Date)](https://star-history.com/#raclen/AnhePlayer&Date)

## 许可证

本项目基于 [AGPL-3.0-only](./LICENSE) 协议开源。请在使用、修改、分发或二次发布时遵守许可证要求。

播放页歌词接入 [Apple Music-like Lyrics（AMLL）](https://github.com/amll-dev/applemusic-like-lyrics) 的 React 组件与歌词解析库（AGPL-3.0-only），用于逐字高亮、弹簧换句、TTML 对唱及背景人声显示。支持同名本地 `.ttml`、插件返回的 TTML / YRC / QRC / 明文 KRC / 结构化歌词，以及普通 LRC 回退；逐字和对唱效果取决于歌词源提供的时间与人声标记。

「设置 → 歌词 → 歌词动效（AMLL）」默认关闭，开启后才加载播放页的 AMLL 渲染组件。关闭时继续显示普通逐行歌词，不运行逐字/弹簧动画循环；本地 TTML 仍可解析成逐行文本。开关即时生效并保存，低配设备建议保持关闭。
