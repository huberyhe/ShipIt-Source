/**
 * 领域模型类型定义（主进程与渲染进程共享）
 *
 * 主进程服务负责生产这些类型，渲染进程 store 负责消费。
 * 修改字段时保持双向同步 —— 该文件是唯一事实来源。
 */

/**
 * 传输协议
 * - sftp: SSH 文件传输
 * - ftp: 传统 FTP
 * - ftps: FTP over 隐式 TLS（专用 990 端口）
 * - ftpes: FTP over 显式 TLS（21 端口，AUTH TLS）
 * - local: 本地/挂载文件夹（host 为本地根目录）
 */
export type Protocol = 'sftp' | 'ftp' | 'ftps' | 'ftpes' | 'local'

/** 目录映射规则：本地路径前缀 → 远程路径前缀 */
export interface DirectoryMapping {
  id: string
  /** 本地路径前缀（相对项目根目录），如 "dist/" */
  localPrefix: string
  /** 远程路径前缀，如 "/var/www/app/" */
  remotePath: string
  description?: string
}

/** 单个项目的界面状态（按项目记忆，重启后恢复：多项目多窗口下每窗口一份） */
export interface ProjectViewState {
  /** 主视图：文件树 / Git 变更 / Git 日志 */
  activeView?: 'filetree' | 'gitchanges' | 'gitlog'
  /** 上传日志面板是否展开 */
  logPanelExpanded?: boolean
  /** Git 日志筛选（分支 ref / 提交者） */
  gitLogBranch?: string
  gitLogAuthor?: string
}

/** 部署目标（服务器连接配置 + 目录映射） */
export interface DeployTarget {
  id: string
  name: string
  protocol: Protocol
  host: string
  port: number
  username: string
  password?: string
  /** SFTP 私钥文件路径 */
  privateKeyPath?: string
  passphrase?: string
  /**
   * 上传后执行：脚本文件（先传到远端临时目录再执行）或命令（直接在远端执行）。
   * 仅 SFTP / 本地目录生效；FTP 系列没有 exec 能力，配置了也会被跳过。
   */
  postUpload?: PostUploadConfig | null
  /**
   * 「不执行」时仍保留的上一份配置（脚本路径 / 命令文本）。
   * 它**永远不会被执行**（`postUploadOf` 只看 `postUpload`），只在再次编辑时回填输入框，
   * 避免“切到不执行 → 再切回来还要重新敲”的丢失。
   */
  postUploadStash?: PostUploadConfig | null
  /** @deprecated 旧字段（仅脚本文件）；读取时自动迁移到 postUpload */
  postUploadScript?: string
  /**
   * 上传**前**执行配置（在 ShipIt 所在机器上、以项目根为 cwd 执行）。
   * 执行失败 → 本次上传任务直接退出，一个文件都不传。
   * `null` = 用户显式选择“不执行”（区别于 undefined 未配置）。
   */
  preUpload?: PostUploadConfig | null
  /** 「不执行」时仍保留的上一份配置（同 postUploadStash，永不执行） */
  preUploadStash?: PostUploadConfig | null
  mappings: DirectoryMapping[]
}

/** 上传后执行配置：脚本文件 或 命令，二选一 */
export interface PostUploadConfig {
  kind: 'script' | 'command'
  /** 脚本：本地文件路径；命令：在远端执行的命令行 */
  value: string
}

/** 上传后脚本的执行结果（退出码是「脚本是否跑对」的判据） */
export interface PostUploadScriptResult {
  /** 本次执行的是脚本还是命令（日志文案据此区分） */
  kind?: 'script' | 'command'
  status: 'success' | 'failed' | 'skipped'
  exitCode: number | null
  stdout: string
  stderr: string
  durationMs: number
  /** 远端路径（sftp） */
  remotePath?: string
  /** 本次是否真的上传了脚本（内容寻址命中则跳过） */
  uploaded?: boolean
  message?: string
}

/** 目标摘要（前端清单展示用；不含任何凭据字段，INV-5） */
export interface TargetSummary {
  name: string
  protocol: Protocol
  host: string
  port: number
  /** 目录映射条数 */
  mappingCount: number
}

/** 目标详情（含目录映射；同样不含凭据） */
export interface TargetDetail extends TargetSummary {
  username: string
  mappings: Array<{
    localPrefix: string
    remotePath: string
    description?: string
  }>
}

/** 上传任务状态：只能单向推进（INV-12） */
export type TaskState = 'queued' | 'running' | 'succeeded' | 'failed'

/** 上传任务进度 */
export interface UploadTaskProgress {
  current: number
  total: number
  file: string
}

/**
 * 上传任务对象（仅内存，最多保留最近 50 条；重启即清空，CON-10）。
 * origin 取值 desktop / cli / mcp，由前端声明的 client 决定，不猜测（D-25）。
 */
export interface UploadTaskRecord {
  taskId: string
  state: TaskState
  progress: UploadTaskProgress
  createdAt: number
  startedAt?: number
  finishedAt?: number
  origin: 'desktop' | 'cli' | 'mcp'
  client?: 'cli' | 'mcp'
  /** 来源地址（跨机器调用时用于界面日志标注，不持久化） */
  remoteAddress?: string
  target: string
  projectRoot: string
  totalFiles: number
  result?: DeployResult
  cancelled?: boolean
  error?: {
    code: string
    message: string
  }
}

/** 提交上传任务的返回（默认异步语义，AC-032） */
export interface TaskSubmitResult {
  taskId: string
  /** 队列位置：1 表示立即执行 */
  position: number
  state: TaskState
  createdAt: number
  totalFiles: number
  target: string
  projectRoot: string
  /**
   * 本次实际进入上传集合的文件（项目相对路径，与 plan 的 items 口径一致）。
   * 提交接口按选择器重算任务，回传实际集合便于调用方与 plan 结果比对（防静默漂移）。
   */
  files: string[]
}

/** 等待结束后的结果（`--wait` / MCP wait） */
export interface TaskResultView {
  taskId: string
  state: TaskState
  target: string
  projectRoot: string
  origin: 'desktop' | 'cli' | 'mcp'
  summary: {
    totalFiles: number
    succeeded: number
    failed: number
    skipped: number
    duration: number
    cancelled: boolean
  }
  details: DeployDetail[]
  /** 上传前钩子结果（失败即未传任何文件） */
  preUpload?: PostUploadScriptResult
  /** 上传后脚本结果（未配置时缺省） */
  postUpload?: PostUploadScriptResult
}

/** 队列状态：空闲 / 有任务在执行且无排队 / 有排队（可能同时也在执行） */
export type QueueState = 'idle' | 'running' | 'waiting'

/**
 * 状态/列表用的轻量任务摘要：**不含逐文件明细**。
 *
 * 状态快照会随每次「提交/开始/结束」广播给所有窗口，并被每个 CLI 命令的预检读取；
 * 带上 `details` 时单次响应可达数 MB（50 任务 × 数千文件），明细请走 `GET /tasks/:id`。
 */
export type QueueTaskSummary = Omit<UploadTaskRecord, 'result'> & {
  result?: Pick<DeployResult, 'totalFiles' | 'succeeded' | 'failed' | 'skipped' | 'cancelled'>
}

/** 队列快照（状态接口返回） */
export interface QueueSnapshot {
  /** 队列状态摘要（idle：无任务且无排队；running：有任务执行且无排队；waiting：有排队任务） */
  state: QueueState
  /** 正在执行的任务 ID；空闲为 null */
  runningTaskId: string | null
  /** 仍在排队等待的任务数 */
  pendingCount: number
  /** 任务摘要表（按提交时间升序，最多 50 条；明细不进快照） */
  tasks: QueueTaskSummary[]
}

/** 计划项：命中目录映射的文件（relativePath 统一为正斜杠，DFX-PORT-001） */
export interface PlanItem {
  relativePath: string
  remotePath: string
  size: number
  /** 命中的目录映射（最长前缀优先） */
  mapping: {
    localPrefix: string
    remotePath: string
  }
}

/**
 * 跳过项：不进入上传集合（INV-3）。
 *
 * reason 区分真实原因，避免排障被带偏：
 * - `no-mapping`：文件存在但未命中任何目录映射
 * - `missing`：文件不存在（已删除 / 未提交 / 路径不在项目内）
 * - `outside-project`：词法在项目内但真实路径越界（父目录是链接）
 * - `symlink`：选中路径本身是符号链接/junction —— 不跟随，避免把链接目标的内容传出去
 */
export interface PlanSkip {
  relativePath: string
  reason: 'no-mapping' | 'missing' | 'outside-project' | 'symlink'
}

/** 待上传计划（服务端计算，计划阶段不建立远端连接，INV-1） */
export interface DeployPlan {
  projectRoot: string
  target: string
  items: PlanItem[]
  skipped: PlanSkip[]
}

/** 单个文件的上传任务 */
export interface UploadTask {
  localPath: string
  remotePath: string
  relativePath: string
  size: number
}

/**
 * 预览结果（`deploy:preview` 的返回）：会上传的任务 + 被跳过的条目。
 *
 * `skipped` 与真正执行的筛选条件出自**同一趟遍历**，所以每条原因都是主进程的真实判定；
 * 渲染层直接展示，不得再用「所选 − 可上传」的差集猜原因 —— 差集猜出来的原因永远只能是兜底文案，
 * 曾把「已删除的 Git 变更文件」说成「未匹配目录映射」，把排障方向带偏（PRODUCT 原则 4）。
 */
export interface UploadPreview {
  tasks: UploadTask[]
  skipped: PlanSkip[]
}

/** 单个文件部署结果明细 */
export interface DeployDetail {
  relativePath: string
  remotePath: string
  /**
   * cancelled：因取消而根本没轮到的文件
   * interrupted：取消时正在传的那个（可能已部分写入远端）
   * 两者都不计入 failed
   */
  status: 'success' | 'failed' | 'skipped' | 'cancelled' | 'interrupted'
  error?: string
}

/** 一次部署的完整结果 */
export interface DeployResult {
  taskId: string
  targetName: string
  timestamp: number
  totalFiles: number
  succeeded: number
  failed: number
  skipped: number
  /** 是否被用户取消（取消后不再上传剩余文件） */
  cancelled?: boolean
  duration: number
  details: DeployDetail[]
  /** 上传后脚本结果（未配置时缺省） */
  postUpload?: PostUploadScriptResult
  /** 上传前命令/脚本结果；失败时本次上传未传输任何文件 */
  preUpload?: PostUploadScriptResult
}

/** Git 工作区单个变更文件 */
/**
 * 上传日志条目：部署结果 + 来源标注（desktop / cli / mcp）。
 *
 * 跨进程类型（主进程按 DEPLOY_LOG_ENTRY 推给渲染层），因此定义在 shared（铁律 1）。
 * 由后端进程写入本机用户目录（CON-6 修订：仅后端可写、仅白名单字段、脚本原始输出永不入盘，
 * 保留期 30 天可配、按项目隔离、提供按项目清空）。
 */
export interface DeployLogEntry {
  taskId: string
  targetName: string
  timestamp: number
  totalFiles: number
  succeeded: number
  failed: number
  skipped: number
  duration: number
  details: DeployDetail[]
  cancelled?: boolean
  /** 上传后脚本结果（退出码用于区分脚本是否执行成功） */
  postUpload?: PostUploadScriptResult
  /** 上传前命令/脚本结果；失败时 `details` 全为未上传，界面/历史需据此判为失败 */
  preUpload?: PostUploadScriptResult
  origin: 'desktop' | 'cli' | 'mcp'
  projectRoot?: string
  /**
   * 项目键（`normalizeProjectKey(projectRoot)`）：持久化按它分文件/过滤。
   * 落盘时一并写入 —— 将来归一化口径变了，历史不会被“重新分桶”。
   */
  projectKey?: string
  /** 来源地址（跨机器调用时标注） */
  remoteAddress?: string
  /**
   * 这是一次**未真正执行**的上传尝试（PLAN_STALE / NO_TARGET / 后端不可达 / 看门狗超时）。
   * 与真实部署分开，避免污染“上传成功率”。
   */
  attempt?: boolean
  /** 明细条数超上限时被丢弃的数量（计数用条目上的总数，不要从 details 反推） */
  detailsDropped?: number
}

export interface GitChangeInfo {
  path: string
  relativePath: string
  status: 'modified' | 'added' | 'deleted' | 'untracked' | 'renamed'
  /** 重命名时的原路径 */
  oldPath?: string
}

/** 某次提交涉及的一个文件（跨进程契约：主进程 git show --name-status 的解析结果） */
export interface GitCommitFile {
  /** 新路径（重命名/复制时是目标路径，上传也用它） */
  path: string
  /** 单字母状态：M / A / D / R / C / ?（重命名的相似度不在这里，见 score） */
  status: string
  /** 重命名/复制时的原路径 */
  oldPath?: string
  /** 重命名/复制的相似度百分比（git 的 R094 → 94） */
  score?: number
}

/** 一次 Git 提交 */
export interface GitCommitInfo {
  hash: string
  date: string
  author: string
  email: string
  message: string
}

/**
 * Git 分支条目（本地 / 远程）
 * - name：展示用名称，远程分支默认不带 remote 前缀（如 "2.0.2SP5"）；
 *   仓库存在多个远程时保留前缀（如 "shipit/main"）以区分同名分支
 * - ref：git 引用，用于 `git log <ref>`（本地 "main"，远程 "origin/main"）
 * - isRemote：远程分支标记，渲染层用于附加 ☁️
 */
export interface GitBranchInfo {
  name: string
  ref: string
  isRemote: boolean
}

/**
 * 项目里**一个仓库**的未提交变更（多根项目：项目目录下可能包含多个独立的 git 仓库）。
 *
 * `changes` 里的路径仍是**项目相对**口径（与 `GitStatusView.changes` 完全一致），
 * 上传链路据此拼绝对路径，改成仓库相对会让映射整体错位。
 */
export interface GitRepoStatus {
  /** 仓库工作目录的绝对路径（根仓库时等于项目根） */
  repoPath: string
  /** 展示名：目录名（根仓库用项目目录名） */
  repoName: string
  /** 该仓库当前分支（读取失败或游离 HEAD 时为空） */
  branch?: string
  changes: GitChangeInfo[]
  /** 该仓库读取失败的原因（不影响其它仓库返回） */
  error?: string
}

/** Git 状态视图（未提交变更 + 分支信息） */
export interface GitStatusView {
  hasGit: boolean
  /** 根仓库（项目根自己就是仓库时）的分支；没有根仓库则为空 */
  branch?: string
  /** **所有仓库**变更的并集（去重后）：CLI/MCP 与上传链路依赖这个字段 */
  changes: GitChangeInfo[]
  ahead: number
  behind: number
  /** 按仓库分组的明细（新增字段，旧调用方可以完全忽略） */
  repos?: GitRepoStatus[]
    /** 发现的项目内仓库数超过上限、多余仓库未展示（不要静默截断） */
    truncated?: boolean
    /** 仓库扫描的目录访问预算耗尽（可能还有更深的仓库没被看到） */
    scanTruncated?: boolean
}

/** 应用持久化配置 */
export interface AppConfig {
  recentProjects: string[]
  deploymentTargets: DeployTarget[]
  currentTargetId?: string
  theme?: string
  /** 本地服务端配置（默认关闭，见服务端配置模块） */
  server?: ServerConfig
  /** 按项目记忆的界面状态（键为归一化后的项目路径） */
  projectViewState?: Record<string, ProjectViewState>
  /**
   * 上传日志保留天数（默认 30，`1..3650`）。
   * 只允许手改 deploy-config.json（界面不提供该项设置），因此**不归 ConfigStore 所有**：
   * 不进 OWNED_KEYS，任何 owned 写都不会碰它。
   */
  deployHistoryRetentionDays?: number
}

/** 绑定范围：仅本机回环 / 局域网 */
export type ServerBind = 'local' | 'lan'

/** 令牌来源：自动生成（默认） / 用户自定义 */
export type TokenMode = 'random' | 'custom'

/**
 * 本地服务端配置。
 * 默认 `enabled: false`（不监听）、`bind: 'local'`、令牌自动生成（INV-4 / INV-5）。
 */
export interface ServerConfig {
  enabled: boolean
  bind: ServerBind
  port: number
  tokenMode: TokenMode
  token: string
  /**
   * 允许的项目根（**仅 `bind: 'lan'` 生效**）。
   *
   * 本机回环时任何路径都允许（桌面版本就能读写本机文件）；
   * 一旦开放到局域网，"可操作哪些目录"必须收口，否则持有令牌的对端
   * 可以上传/读取该机器上任意位置的文件。
   * 已经打开的项目始终视为允许（无需在此重复登记）。
   */
  allowedRoots: string[]
}
/** 目标秘密操作（F1）：保留 / 设置 / 清除 */
export type SecretOp =
  | { op: 'keep' }
  | { op: 'set'; value: string }
  | { op: 'clear' }

export interface TargetSecrets {
  password?: SecretOp
  passphrase?: SecretOp
}

/** 目标对外视图：永不包含明文秘密 */
export interface TargetView extends Omit<DeployTarget, 'password' | 'passphrase'> {
  hasPassword: boolean
  hasPassphrase: boolean
}
