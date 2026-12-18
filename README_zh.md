<p align="center">
  <a href="./src/assets/Code%20Icon.svg">
    <img src="./src/assets/Code%20Icon.svg" width="120" height="120" alt="logo">
  </a>
  <h3 align="center">Lumina Code</h3>
</p>
<p align="center">
  <a href="./README_zh.md">简体中文</a> | <a href="./README.md">English</a>
</p>

基于 Tauri 与 React 构建的 [OpenCode](https://opencode.ai/v2/docs/) 跨平台桌面图形客户端。应用内置指定版本的 OpenCode 服务器，并在界面背后管理其完整生命周期 —— 安装即用，无需配置 CLI；同时与你已有的 `opencode` 共享配置、凭证与会话。

## 安装

* Arch Linux（使用 AUR 助手，如 `paru` 或 `yay`）：
```shell
paru -S lumina-code-bin
# 或：yay -S lumina-code-bin
```
* Fedora（通过 COPR）：
```shell
dnf copr enable iewnfod/lumina-code
dnf install lumina-code
```
* 其他平台 —— 从 [releases](https://github.com/iewnfod/lumina-code/releases) 下载安装包：
  * Linux：`.deb`、`.rpm` 与 AppImage（x86_64 与 arm64）——另有可并行安装的 CEF/Chromium 变体（`.deb`/`.rpm`），面向 WebKitGTK 表现异常的环境
  * Windows：NSIS 安装器（x64）
  * macOS：`.dmg`（Apple silicon 与 Intel）
  * Android：arm64 APK —— 配合下方的[远程访问](#移动端与远程访问)使用

## 功能

### 对话
* 流式转录视图：推理过程可折叠，连续的工具调用自动收纳
* 每个工具调用都是一张卡片 —— Shell、带内联 git diff 的文件编辑（含多文件补丁）、读取、grep、网页抓取/搜索、子代理……
* 每轮脚注在耗时之外附上编辑摘要 —— 改动文件与增删行数，点击即可下钻到对应差异
* 用量环展示上下文窗口占比、token 明细、缓存命中率与费用
* 点击附件 chip 即可内联预览 —— 图片直接显示，文本与代码文件以高亮源码呈现

### 先规划后构建
* 让它先做方案：助手会自行切换到规划模式，并提交计划等待批准 —— 批准卡片固定在输入框上方
* 批准后将同一会话移交构建模式；驳回则退回修改
* 批准后的任务清单实时跟踪进度（待办 / 进行中 / 已完成 / 受阻）
* 全部任务完成后助手提交完工报告：批准即归档，驳回则退回返工 —— 是否验收始终由你决定，而非模型自评
* 计划文档存放在项目的 `.lumina/tasks/` 下（计划、报告、任务清单与带版本的历史），验收后打包归档到 `.lumina/archived/`

### 会话与项目
* 侧栏按项目目录分组，带忙碌指示、待答复角标、相对时间与会话级分支角标
* 发送第一条消息前即可选择工作目录 —— 也可以把会话钉到某个 git 分支：它将运行在隔离的 worktree 中，主检出不受任何影响；标题栏始终显示当前分支
* 输入框草稿、模型与模式在会话切换间保留
* 会话存放在共享的 OpenCode 存储中：其他 `opencode` 客户端（TUI、CLI）开始的对话一键导入即可加入侧栏，你的其他 Lumina Code 窗口或移动端创建的会话则自动出现

### 输入框
* `@` 文件提及与 `/` 命令（包括你自己定义的 OpenCode 命令），带自动补全
* 纯文本模型也能处理图片附件 —— 图片会经由你配置的视觉模型代为识别
* 让 AI 看到网页渲染后的样子：内置的 `web_screenshot` 工具通过随应用打包的 Obscura 无头浏览器，截取公网站点或你本机的开发服务器页面
* 覆盖全部已配置提供商及变体的模型选择器、思考深度调节、构建/规划模式切换
* 运行中输入的提示词会排队到服务器端 —— 可拖拽重排、编辑或移除，也可停止当前运行立即发送；队列跨重启留存，并在你的各设备间同步

### 全程可控
* 敏感操作弹出权限卡片 —— Shell 命令、文件编辑、网络访问、项目外目录 —— 可选仅此一次 / 始终允许 / 拒绝
* 服务端提问渲染为可填写的表单；随时可以中止正在运行的一轮任务
* 编辑任意一条历史提问：会话回退到该处 —— 被回退各轮的文件改动一并撤销 —— 然后重发编辑后的版本
* 桌面通知三档可调（关闭 / 仅运行结束 / 全部需关注事件），正在查看的会话自动静音

### 工作区活动面板
* 对话旁侧的单一面板：计划进度、项目工作区 git diff（可下钻到单文件差异）、带实时输出的后台终端，以及可查看流式转录的子代理
* 分支会话附带同步区：领先提交数与脏文件数一目了然，一键快进写回本地分支（检测到分叉则交由你手动处理）

### 模型与偏好
* 通过 API key 或浏览器 OAuth 接入提供商（设备码流程的校验码会直接显示在应用内）；添加自定义 OpenAI 兼容提供商；隐藏不用的模型
* 在应用内即可开关插件与 MCP 服务器 —— 服务器热重载生效 —— 并能直接查看各 MCP 服务器的近期日志
* 在通用设置中配置一次自定义系统提示词，它会附加到每次请求
* English / 简体中文 跟随系统，明暗双主题，界面字体与代码字体可分别自定义字号
* GNOME 下可一键加入 Blur my Shell 白名单，获得带合成器模糊的半透明窗口；其他桌面自动回退为不透明

### 移动端与远程访问
* 自部署配套的 [lumina-code-server](./server/README.md)：一套 Docker Compose —— 用户系统、Web 管理界面与隧道路由的一端
* 在桌面端的服务器设置中打开远程访问，桌面会持有一条出站路由 —— 你的机器不在公网监听任何端口
* Android 应用（releases 中的 arm64 APK）登录同一服务器即可直连你的桌面：完整的桌面 UI、真流式输出，手机与平板布局自适应
* Agent 永远不离开你的电脑 —— 代码、模型凭证与 git 仓库都留在桌面，服务器只负责牵线搭桥

## 内置的 OpenCode 服务器

Lumina Code 将指定版本的 OpenCode 服务器二进制（当前为 v2.0.11）作为 sidecar 打包，并负责其生命周期 —— 启动、鉴权、事件流与关闭。这与 OpenCode 官方桌面应用的形态一致：`~/.config/opencode` 与 `~/.local/share/opencode` 下的配置、凭证和会话与你自用的 opencode 完全共享，只有二进制版本受应用控制。内置服务器的自动更新已禁用 —— 升级通过重新钉扎版本并发布应用更新完成。

应用还会在全局 `opencode.json` 中安装一个轻量的 `lumina-tools` 插件 —— 它提供常驻的规划模式工具、可配置的识图工具，以及网页截图工具（随应用打包的 Obscura 无头浏览器）。

## 开发

```sh
pnpm install
pnpm fetch:opencode   # 下载钉扎版本的 OpenCode 服务器 sidecar（约 200 MB，每次版本更新下载一次）
pnpm tauri dev
```

| 用途 | 命令 |
| --- | --- |
| 运行应用 | `pnpm tauri dev` |
| 运行应用（实验性 CEF/Chromium 壳，Linux） | `pnpm dev:cef` |
| 类型检查 + 构建前端 | `pnpm build` |
| 单元测试（纯前端逻辑） | `pnpm test` |
| 发布打包 | `pnpm tauri build` |
| 发布打包（CEF 壳） | `pnpm build:cef` |
| 配套服务器 开发 / 构建 / 测试 | `pnpm server:dev` / `pnpm server:build` / `pnpm server:test` |
| 移动端 Web 包 开发 / 构建 | `pnpm dev:mobile` / `pnpm build:mobile` |
| 后端检查 | `cargo check --manifest-path src-tauri/Cargo.toml` |
| 重新生成文件类型图标 | `pnpm gen:icons` |

* `pnpm fetch:opencode` 是 `tauri dev` / `tauri build` 的**前置条件** —— 连 `cargo check` 也需要：服务器以 Tauri 资源形式打包（`src-tauri/binaries/opencode`），文件缺失时构建脚本直接失败。`pnpm fetch:frp` 以同样机制打包内置的 `frpc`（远程访问），`pnpm fetch:obscura` 打包内置的 Obscura 无头浏览器（网页截图工具），本地打包前同样都需要。
* CEF 壳是 `cef/` 下的第二个应用 crate，将同一前端跑在 Tauri v3 alpha + 内置 Chromium 上 —— 面向 WebKitGTK 表现异常的 Linux 环境。需要 `~/.local/share/cef/` 下的共享 CEF 发行版。
* 移动端复用仓库前端作为第二个 Vite 入口（`mobile/`）；Android 构建需要 SDK/NDK —— 详见 [mobile/README.md](./mobile/README.md)。
* 让开发环境指向其他服务器二进制：`OPENCODE_BIN=/path/to/opencode pnpm tauri dev`。
* 服务器版本钉扎在两处，必须一同变更：`scripts/fetch-opencode.mjs` 的 `OPENCODE_VERSION`、`src-tauri/src/opencode/mod.rs` 的 `EXPECTED_OPENCODE_VERSION`。
* 完整架构指南见 [AGENTS.md](./AGENTS.md)。

### 自行构建各个版本

两个桌面壳的前置条件相同 —— Rust 工具链、`pnpm install`，以及三个内置 sidecar（它们以 Tauri 构建资源形式打包，缺了连 `cargo check` 都过不去）：

```sh
pnpm fetch:opencode   # 钉扎版本的 OpenCode 服务器（约 200 MB）
pnpm fetch:frp        # 远程访问用的 frpc（约 13 MB）
pnpm fetch:obscura    # 网页截图用的 Obscura 无头浏览器（约 70 MB）
```

**桌面端 —— 默认 WebKit 壳**（Linux / Windows / macOS）：

```sh
pnpm tauri dev    # 开发运行
pnpm tauri build  # 发布打包（.deb/.rpm/AppImage、.exe、.dmg —— 取决于宿主平台）
```

**CEF / Chromium 壳**（仅 Linux，面向 WebKitGTK 表现异常的环境）—— 其 sidecar 单独放进第二个 crate 的 binaries 目录，另需 `~/.local/share/cef/cef_linux_x86_64` 下的共享 CEF 发行版（首次冷构建会自动下载到 `OUT_DIR`，但直连不畅时会经由代理）：

```sh
pnpm fetch:opencode:cef
pnpm fetch:frp:cef
pnpm fetch:obscura:cef
pnpm dev:cef      # 开发运行
pnpm build:cef    # 发布打包
```

**Android 应用** —— 不打包任何 sidecar（它远程连接你的桌面）。一次性工具链：Android Studio（SDK + platform/build-tools）、NDK、`rustup target add aarch64-linux-android`，并设置指向 SDK 的 `ANDROID_HOME`。然后在 `mobile/` 下：

```sh
cd mobile
pnpm exec tauri android dev                            # 在真机/模拟器上调试运行
pnpm exec tauri android build --apk --target aarch64   # 发布 APK
```

发布 APK 未签名无法安装 —— 需创建密钥库并填写 `gen/android/keystore.properties`（一次性步骤见 [mobile/README.md](./mobile/README.md)）。

**鸿蒙应用** —— 需要 `feat/open-harmony` 工具链：`rustup target add aarch64-unknown-linux-ohos`、该分支专属的 CLI（`cargo install tauri-cli --git https://github.com/tauri-apps/tauri --branch feat/open-harmony`）、`cargo install ohrs`，以及 DevEco 并导出 `OHOS_HOME`（完整的一次性配置含 SDK 符号链接布局，见 [mobile/README.md](./mobile/README.md)）。然后在 `mobile/` 下：

```sh
cargo tauri ohos dev --target aarch64
cargo tauri ohos build --target aarch64   # HAP 产物在 gen/ohos/.../outputs
```

真机安装需要签名 —— 在 DevEco 里配置一次自动签名（Project Structure → Signing Configs）。

**配套服务器**（自部署 lumina-code-server）—— 纯 Node，无需 Rust：

```sh
pnpm server:dev     # 开发运行
pnpm server:build   # 生产构建
pnpm server:test
# 或从 server/Dockerfile 构建 Docker 镜像（见 docker-compose.yml）
```

## 推荐的 IDE 配置

- [VS Code](https://code.visualstudio.com/) + [Tauri](https://marketplace.visualstudio.com/items?itemName=tauri-apps.tauri-vscode) + [rust-analyzer](https://marketplace.visualstudio.com/items?itemName=rust-lang.rust-analyzer)

## 许可证

[MPL-2.0](./LICENSE)
