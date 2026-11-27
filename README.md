# ShipIt

**改完代码，把这次动到的文件送到正确的服务器。** 界面负责看和选，`shipit` CLI 与 MCP 客户端负责被脚本和 agent 调用——两者共用同一份配置、同一个上传队列、同一份日志。

支持 SFTP / FTP / FTPS / FTPES / 本地目录，将选中的文件/目录一键上传到多台服务器，并集成 Git 变更与提交历史查看能力。

界面参考 IDEA 编辑器风格（VS Code 风格自绘菜单栏 + 左侧垂直导航 + 右侧内容区 + 底部上传日志 + 状态栏），支持深色 / 亮色 / 自动主题。

## 功能特性

- **三视图切换**：文件树 / Git 未提交变更 / Git 提交历史
  - 文件树：目录懒加载展开、点击选中、右键快速上传
  - Git 变更：以文件树展示未提交文件（M/A/D/? 状态），支持按目录批量上传**仅变更文件**；**多 git 仓库的项目按仓库分组展示各自的未提交变更**（子仓库的文件不会重复计入外层仓库）
  - Git 日志：分支 / 提交者筛选、展开查看单次提交文件、一键上传该提交文件（日志读**项目根**那一个仓库；项目根不是仓库时明确提示「已发现 N 个项目内仓库」，不显示成「暂无提交记录」）
- **多目标上传**：每个目标独立配置服务器连接（SFTP/FTP/FTPS/FTPES/本地目录）与**目录映射**（本地前缀 → 远端路径）；目标支持**复制**与**手动排序**（名称唯一性校验）
- **上传链路**：选中文件 → 确认弹窗（展示目标地址与每个文件的远端路径）→ 进度条（可取消，>1MB 的文件额外显示当前文件百分比）→ 底部日志（含结果明细）；无映射/不存在/符号链接的文件按**跳过**列出并给出原因，不计入失败
- **上传前 / 上传后钩子**：目标可配置脚本或命令，在**目标机**上各自执行一次（SFTP / 本地目录；FTP 系列无 exec 能力，标为跳过）
  - 上传前：建连后、传第一个文件之前执行；**失败即中止本次上传（一个文件都不传）**
  - 上传后：全部文件传完后执行；取消或**有文件失败**时跳过 —— 目标目录不完整时执行重启/切版本不可回滚
  - 两段结果（✓/✗/— + 退出码 + 远端路径）都写进上传日志，汇总行形如 `上传成功，命令钩子已执行（0→0）`（箭头前=上传前退出码、后=上传后，未配置一侧留空）
- **键盘操作**（IDEA 风格）：点击选中文件 / 目录 / 提交 → `Ctrl+X` 快速上传（当前目标），或 `Ctrl+Shift+X` 唤起服务器菜单（数字 `1-9/0/A-Z` 或鼠标选择）→ 确认弹窗 `Enter` 上传 / `Esc` 取消；上传中 `Esc` 可中止。`Alt+Enter` = 只上传当前聚焦的那一行（与 `Ctrl+X` 的“整个选区”区分）；`F5` 刷新当前视图（文件树也会重新读取目录）
- **上传入口**：全部在视图内（右键菜单 + 上述快捷键），文件菜单**不**重复提供上传项；无选区或无上传目标时右键项置灰，**原因写在条目文字里**，同时用 `title` 做悬停补充（禁用项只剩标签可读，title 只是锦上添花）
- **菜单栏**：VS Code 风格自绘菜单（文件 / 视图 / 帮助），条目带功能图标、快捷键提示与当前项勾选标记；全局配置在「文件 → 设置」
- **主题**：自动跟随系统 / 深色 / 亮色，选择持久化
- **无障碍**：键盘可达（内容区单一 Tab 停靠点 + 行间方向键；树行 `role="treeitem"`，展开箭头为 `button` + `aria-expanded`）、焦点环、表单 label 关联、toast/进度 aria-live

## 技术栈

| 层 | 技术 |
|----|------|
| 桌面框架 | Electron 28 |
| 前端 | Vue 3 + Pinia + Vite 5 + TypeScript |
| Git 读取 | simple-git（只读） |
| SFTP | ssh2-sftp-client |
| FTP/FTPS | basic-ftp |
| 打包 | electron-builder（NSIS） |
| 图标 | lucide-vue-next |

## 快速开始

```bash
# 安装依赖
npm install

# 开发模式（Vite + Electron 热更新；Electron 由 vite-plugin-electron 拉起，只开一个实例）
npm run electron:dev

# 需要调试面板时：按 F12 切换当前窗口的 DevTools，或用下面这条让首个窗口自动打开
npx cross-env SHIPIT_DEVTOOLS=1 NODE_ENV=development vite

# 类型检查（renderer + main + shared 全覆盖）
npm run type-check

# 构建前端产物
npm run build

# 打包 Windows 安装包（输出到 release/）
npm run electron:build
```

> 打包已配置国内镜像 + 规避 Windows 符号链接权限问题，详见「打包注意事项」。

> `electron:dev` 同时启动 Vite 开发服务器并拉起 Electron；生产构建走 `dist/index.html`。

## 使用说明

1. **打开项目**：菜单 `文件 → 打开目录`（Ctrl+O）选择任意本地目录（非 Git 目录也能用文件树/上传）。
2. **配置上传目标**：`设置 → 上传目标管理`（Ctrl+,）添加目标（协议、主机、账号、密钥），并为其配置**目录映射**，如 `dist/ → /var/www/app/`。
3. **上传文件**：文件树 / Git 变更中右键或点击"快速上传" → 选择目标 → 确认弹窗（可展开全部）→ 上传 → 底部日志查看结果。
4. **纯键盘上传**：点击选中目标 → `Ctrl+X` 快速上传当前目标，或 `Ctrl+Shift+X` 选服务器 → `Enter` 确认 / `Esc` 取消；只想发一行时用 `Alt+Enter`。

## CLI 与 MCP（agent 接入）

桌面版可作为本机（可选局域网）服务被 CLI 与 MCP 调用：执行全部在桌面版的后端进程（`shipit-server`），界面配置、上传队列与日志共用同一份。

```bash
shipit status                            # 服务端状态与版本、队列快照
shipit projects list                     # 桌面已打开的项目（--project 该填什么）
shipit targets list                      # 目标清单（不含凭据）
shipit plan   --project . --target my_dev  # 待上传计划（不建立远端连接）
shipit deploy --project . --target my_dev --wait
shipit git status --project .            # 未提交变更
shipit mcp                               # 以 stdio 启动 MCP server（9 个工具）
```

前置：桌面版「设置 → 本地服务」中开启服务（与「上传目标」分列的独立入口）（**默认关闭**）。端口与令牌由服务端写入连接信息文件，
CLI / MCP 自动发现，不需要手填；通道强制 TLS 自签并固定证书指纹。

- 完整命令、参数、退出码、MCP 宿主配置与故障排查：[docs/CLI-README.md](docs/CLI-README.md)
- npm 包：`@huberyhe/shipit-mcp`（只含构建产物，版本与桌面版一致）

## 架构

```
┌──────────────────────────────────────────────────────────────┐
│  Renderer Process (Vue 3 + Pinia)                            │
│  layout/  AppMenuBar · AppLayout · Toolbar · StatusBar        │
│  components/  common/ · views/ · filetree/ · git/ ·           │
│               settings/ · deploy/ · project/                  │
│  stores/  project · files · git · deploy · server · ui        │
└───────────────────────────┬──────────────────────────────────┘
                            │ contextBridge (preload) / IPC
┌───────────────────────────▼──────────────────────────────────┐
│  Main Process (Electron 宿主：窗口 / 托盘 / 菜单 / 对话框)      │
│  server-host.ts    spawn 后端 · ready 分发宿主 token · SSE 订阅 │
│  ipc-adapter.ts    IPC → HTTP（唯一实现）                      │
│  status-mirror.ts  跨实例单调 revision                         │
│  index.ts          窗口管理 · IPC 注册 · 菜单动作分发            │
└───────────────────────────┬──────────────────────────────────┘
                            │ HTTPS · 管理端点 · 127.0.0.1 · 宿主 token
┌───────────────────────────▼──────────────────────────────────┐
│  shipit-server（独立后端进程 · 唯一执行体）                     │
│  runtime.ts   配置 / 队列 / 上传 / Git / 文件                   │
│  routes.ts    公开端点（既有 10 条）+ 管理端点（桌面专属）        │
│  events.ts    SSE 状态与日志推送                                │
└───────────────────────────▲──────────────────────────────────┘
                            │ HTTPS · 公开端点 · 配置端口 · 用户 token
        src/cli/   index.ts（shipit 入口）· mcp.ts（MCP server）
                   client · discover · args · commands · mcp-tools
        src/shared/ types.ts · cli-contract.ts · ipc-channels.ts
                   access-control.ts（权限三级）· http-client.ts
```

### 目录结构

```
src/
├── server/             # 独立后端进程（唯一执行方，可脱离 Electron 手工启动）
│   ├── index.ts        #   入口：--config / --parent-pid、ready 行、两阶段退出
│   ├── runtime.ts      #   装配：配置 / 队列 / 上传 / Git / 文件 + 两个 listener
│   ├── routes.ts       #   公开端点（既有 10 条）+ 管理端点（桌面专属）
│   ├── route-handlers.ts   # 管理端点实现
│   ├── events.ts       #   SSE 事件总线
│   ├── target-secrets.ts   # 凭据补丁（keep / set / clear）
│   └── testing/        #   起真实 TLS 后端的测试基座
├── main/               # Electron 宿主 + 领域能力
│   ├── index.ts        #   窗口 / 托盘 / 菜单 / IPC 注册 / 启动后端
│   ├── server-host.ts  #   spawn 后端、ready token、SSE、崩溃重启、两阶段停止
│   ├── ipc-adapter.ts  #   IPC → HTTP（唯一实现）
│   ├── adapter-factory.ts / status-mirror.ts
│   ├── preload.ts      #   contextBridge 暴露 window.deployApi
│   ├── tray.ts / window-manager.ts
│   └── services/       #   领域能力（不依赖 Electron，被 server 复用）
│                       #   上传：deploy-service · deploy-queue · selection · ignore-dirs
│                       #        · post-upload-script
│                       #   服务端：local-server · server-handlers · server-config · tls-cert
│                       #   配置：config-store · config-file；文件树：file-service
│                       #   Git：git-service · branch-parse；项目：project-context
├── cli/                # 命令行与 MCP（只经公开端点访问后端）
│   ├── index.ts        #   shipit 命令入口
│   ├── args.ts         #   参数解析与帮助文本（COMMAND_HELP 唯一来源）
│   ├── mcp.ts          #   stdio MCP server（mcp-tools.ts 定义工具面）
│   ├── client.ts       #   固定指纹 + 令牌鉴权的 HTTPS 客户端
│   ├── discover.ts     #   连接发现（server.json / --connect / --profile）
│   ├── commands/       #   projects · targets · plan · deploy · git · status · task · ps
│   └── testing/        #   命令级用例的测试桩
├── renderer/           # Vue 渲染进程
│   ├── stores/         #   Pinia 状态（project / files / git / deploy / server / ui）
│   ├── layout/         #   框架组件（AppLayout / AppMenuBar / Toolbar / StatusBar / LogPanel）
│   ├── composables/    #   组合式函数（服务器菜单 · 全局热键）
│   ├── components/     #   业务组件（按域分目录）
│   └── types/          #   window.deployApi 类型声明
├── shared/             # 跨层契约
│   ├── types.ts / cli-contract.ts / ipc-channels.ts
│   ├── access-control.ts  # 权限三级：public / desktop / ui
│   └── http-client.ts     # CLI 与桌面共用的 HTTP 信封客户端
scripts/                # 构建（build-server / build-cli / build-green / build）· 图标 · ui-audit
build/                  # 应用图标（icon.png 源图 / icon.ico）
```

## 关键设计约定

- **唯一事实来源**：`src/shared/types.ts` 定义所有领域类型（DeployTarget / DeployResult / GitCommitInfo…），后端进程生产、渲染进程 store 消费，改字段只需动一处。
- **IPC 通道**：所有通道名收敛在 `src/shared/ipc-channels.ts`，主进程注册 handler 与 preload 暴露都引用常量。
- **服务层无 Electron 依赖**：`main/services/` 下的 Git/Deploy/File/Config 服务不依赖 Electron 窗口（也不得 import `electron`），因为 `server/runtime.ts` 会在后端进程里直接复用它们。
- **主题**：CSS 变量定义在 `App.vue`（`:root/.theme-dark/.theme-light`），组件一律 `var(--*)`，禁止硬编码颜色。
- **无障碍基线**：交互元素优先 `<button>`；树/列表行例外，是 `div[role="treeitem"]` + 容器单一 Tab 停靠点（展开箭头才是 `button` + `aria-expanded`）；全局 `:focus-visible`、表单 `label for`、toast `aria-live`。树已补齐语义：容器 `role="tree"` + 子层 `role="group"` + 行 `aria-selected`，读屏能播报选中项；行内操作区只在鼠标悬停时显示（键盘路径是 `Alt+Enter` 上传该行）；状态栏的服务/队列两项纳入 Tab 序列并用 `aria-live` 在状态真变时播报。
- **菜单与快捷键**：菜单栏为渲染进程自绘（`layout/AppMenuBar.vue`），Electron 原生菜单已移除；全局快捷键统一在 `App.vue` 处理（输入控件聚焦时不拦截）。
- **版本与行尾**：应用版本唯一来源为 `package.json`，界面经主进程 `app.getVersion()` 展示（禁止硬编码）；文本文件统一 LF（`.gitattributes` 声明），二进制文件不做转换。

## 扩展指南

- **新增传输协议**（如 WebDAV）：在 `DeployService.deploy()` 的上传循环里增加分支（参照现有的 sftp / ftp / local 三支），`Protocol` 类型与 `buildUploadTasks` 的路径解析复用即可。
- **新增视图**：`components/views/` 新建视图组件 → `ViewSwitcher.vue` 注册按钮与路由分支 → `stores/ui.ts` 的 `ActiveView` 加取值。
- **新增菜单项**：在 `layout/AppMenuBar.vue` 的 `menus` 中加条目；需要主进程动作时调用 `window.deployApi.appAction('action')`，主进程在 `APP_ACTION` handler 中分发（原生菜单已移除）。
- **更换应用图标**：替换 `build/icon.png`（512×512+ 正方形）后执行 `npm run gen:icon` 重新生成 `icon.ico`。

## 打包注意事项

- **发布不走 CI**：GitHub Actions 默认不触发（额度有限，`.github/workflows/build.yml` 只剩手动 `workflow_dispatch`），发布在本地完成 —— `npm run check:versions`（版本门禁）→ `npm run release:local`（出 exe 与 `dist-cli/`）→ 手工上传 Release / `npm run publish:cli`。推之前用 `npm run verify` 代替原来的 CI 快线。
- **Windows 符号链接权限**：winCodeSign 解压内含符号链接，普通权限下会失败。已通过 `win.signAndEditExecutable=false` 跳过其下载，并由 `scripts/after-pack.js`（`afterPack` 钩子）调用项目内 `scripts/vendor/rcedit.exe` 手动给 exe 设置图标与版本信息。
- **国内网络**：`electron:build` 脚本已内置 `ELECTRON_BUILDER_BINARIES_MIRROR`（npmmirror）下载 nsis 等构建工具。
- **换图标**：替换 `build/icon.png` → `npm run gen:icon` 重新生成 `icon.ico`，重新打包即可（`afterPack` 自动应用）。
- **打包形态**：`npm run electron:build`（NSIS 安装包）· `npm run build:portable`（单文件便携）· `npm run build:green`（`release/ShipIt-green/` 目录 + zip，内置 `portable.txt`，数据写在 `<程序目录>/shipit-data`）。三者都包含后端产物 `dist-server/` 与 CLI `cli/`。
- `scripts/vendor/rcedit.exe` 来自 electron-builder-binaries 的 winCodeSign 包，提交到仓库以便离线打包。

## 版本

当前 `1.3.2`（版本唯一来源是 `package.json`，界面经主进程 `app.getVersion()` 展示）。

### 1.3.2

- **Git 日志支持多选上传**：`Ctrl/⌘+单击` 切换、`Shift+单击` 区间、`Space` 切换当前行、`Ctrl+A` 全选、`Esc` 清空；`Ctrl+X` 上传**所选提交的文件并集（同一路径只传一次）**。单击行只选中、不展开（展开走箭头或 `Enter`）。
- **Git 变更视图新增右键动作**（与文件树同一套菜单，但按视图裁剪）：查看差异 / 复制相对路径 / 复制绝对路径 / 在文件树中定位 / 在资源管理器中显示。同一视图内各行菜单结构固定，本行不支持的动作**置灰**（禁用光标 + 半透明 + `title` 说明原因）而不是隐藏。
- **双击文件看差异**：Git 变更里双击文件打开差异预览；**已删除文件也能看**（`git diff HEAD` 会给出被删内容），且不会跳转视图。
- **定位到文件树改准**：先解析后跳转 —— 只有**精确命中**才切视图并滚动/高亮（虚线描边，**不改上传选区**）；未命中、只命中前缀、已删除文件一律留在原视图并提示「无法在文件树中定位，文件不存在」。
- **修复目录定位失效**（多仓库/子仓库项目）：`buildChangeTree` 的目录节点路径曾丢掉仓库前缀，导致 `ssmp` 这类项目里“文件能定位、目录不能”。
- **在资源管理器中显示**：新增桌面能力（仅 UI 可达、无 HTTP 路由）；只接受绝对路径、拒绝 UNC、且**限定在当前打开的项目内**。
- **菜单可读性**：当前项（悬停/键盘）统一底色 `--menu-current-bg`，置灰项保持可悬停以读取原因；修复菜单超出视口（挂载后夹取到窗口内）；修复菜单滚动导致子菜单被裁剪。
- **对比度修复**：菜单快捷键提示与“当前项”文字在激活底色上达标；已删除行的状态字母/文件名、差异预览删除行、加载遮罩提示均达到 AA。

### 1.3.1

- **上传前钩子**：新目标字段 `preUpload`，在**目标机**执行脚本/命令；失败则整次上传中止（零文件传输），CLI/MCP 返回 `PARTIAL`（退出码 2）。
- **上传日志持久化**：按项目落盘 `userData/deploy-history/<hash>.jsonl`，保留 30 天（`deployHistoryRetentionDays` 可手改）、每项目 100 条 / 5 MB；只由后端写入，脚本 `stdout/stderr` 不入盘，错误文本过脱敏；清空日志同时删该项目历史。
- **日志 → 文件树定位**：展开上传记录后点文件名，自动切到文件树并逐级展开、选中该文件（跨项目/已删除时明确提示）。
- **日志输出格式统一**：汇总行 `上传成功，命令钩子已执行（0→0）`；明细顺序固定为「上传前 → 文件列表 → 上传后」。
- **缺陷修复**：队列超时/建连失败的任务不再被记成“上传成功”（INV-9）；`attempt`（被拒的上传）与上传后钩子失败分别用失败/警告色呈现；设置页保存不再丢失上传前配置。

## 已知限制

- 上传为逐文件上传，无断点续传（大文件耗时较长，可通过取消按钮中止）。
- 目标密码以明文存储于用户目录配置（`app.getPath('userData')/deploy-config.json`），生产使用建议接入系统密钥链（如 keytar）。
- 目录映射为前缀匹配（Windows 下忽略大小写，兼容 `./`、反斜杠写法）：无映射规则（`no-mapping`）、文件不存在/已删除/未提交（`missing`）、项目外路径（`outside-project`）、**符号链接/junction（`symlink`）** 都会在确认弹窗中标为"跳过"并给出对应原因，不计入失败数。链接不会被跟随 —— 上传的永远是文件本身的字节，不是它指向的目标。
- 上传后钩子失败**不会**把任务标成失败（已上传的文件仍然算成功），日志会以警告色标注；上传前钩子失败则整次上传中止、CLI/MCP 返回 `PARTIAL`（退出码 2）。
- 上传日志按项目持久化 30 天（`userData/deploy-history/<hash>.jsonl`，含逐文件明细）：只由后端写入，脚本 `stdout/stderr` **不落盘**，错误文本过脱敏；保留期可在 `deploy-config.json` 的 `deployHistoryRetentionDays` 手改，清空日志会同时删掉该项目的历史。
