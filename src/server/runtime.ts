/**
 * 后端运行时：一个 Runtime + 两个 listener。
 *
 * - 管理端点：始终启动，只绑回环，宿主 token（经 ready 分发，不落盘）
 * - 公开端点：按配置 enabled 启停，用户 token，路由为现有 10 条
 *
 * 两个 listener 共享同一套 handler 与同一条上传串行链。
 */
import { randomBytes } from 'crypto'
import { promises as fsp } from 'fs'
import { join } from 'path'
import { ConfigStore } from '../main/services/config-store'
import { DeployService } from '../main/services/deploy-service'
import { createQueue } from '../main/services/deploy-queue'
import { GitService } from '../main/services/git-service'
import { FileService } from '../main/services/file-service'
import { ProjectContext } from '../main/services/project-context'
import { createServerHandlers } from '../main/services/server-handlers'
import { createLocalServer, type RouteHandler } from '../main/services/local-server'
import { loadServerConfig } from '../main/services/server-config'
import { PROTOCOL_VERSION } from '../shared/cli-contract'
import { ADMIN_ROUTES, PUBLIC_ROUTES } from './routes'
import { DEFAULT_RETENTION_DAYS, DeployHistoryStore } from './deploy-history'
import { entryFromRecord } from './deploy-log'

export interface OpenedProject {
  path: string
  name: string
  windowId: number
  focused: boolean
}

export interface RuntimeOptions {
  configPath: string
  appVersion: string
  dataDir: string
  /** 宿主（桌面主进程）pid：用于 `shipit ps` 定位进程 */
  parentPid?: number
}

export interface PublicState {
  listening: boolean
  port: number | null
  bound: string
  error?: string
}

export function createRuntime (options: RuntimeOptions) {
  const configStore = new ConfigStore(options.configPath)
  const deployService = new DeployService()
  const git = new GitService()
  const files = new FileService()
  const projectContext = new ProjectContext()
  /**
   * 上传日志历史（按项目分文件）。
   *
   * 唯一写者就是本进程：桌面直连（/deploy/direct）与队列结算（onTaskSettled）都往这里写，
   * 主进程只负责广播 —— 这样“界面看到的”与“磁盘上留下的”是同一份组装逻辑（deploy-log.ts）。
   */
  const history = new DeployHistoryStore({ dir: join(options.dataDir, 'deploy-history') })

  /**
   * 从配置刷新保留天数（只允许手改 deploy-config.json）。
   * 不在 ConfigStore 的 OWNED_KEYS 里 → 任何 owned 写都不会把它改成默认值。
   */
  async function refreshHistoryRetention (): Promise<void> {
    try {
      const cfg = (await configStore.load()) as { deployHistoryRetentionDays?: unknown }
      const raw = Number(cfg.deployHistoryRetentionDays)
      history.setRetentionDays(
        Number.isFinite(raw) && raw >= 1 && raw <= 3650 ? Math.floor(raw) : DEFAULT_RETENTION_DAYS
      )
    } catch (error) {
      // 读不到配置就用默认 30 天：日志正文写失败只留诊断，不影响上传
      process.stderr.write(`[shipit] 读取日志保留天数失败，用默认值：${String(error)}\n`)
    }
  }
  void refreshHistoryRetention()

  /** 历史写入失败只留痕：不允许反向影响上传结果与广播 */
  function reportHistoryError (error: unknown): void {
    process.stderr.write(`[shipit] 上传日志写入失败：${error instanceof Error ? error.message : String(error)}\n`)
  }

  const instanceId = randomBytes(8).toString('hex')
  /** 宿主 token：只经 ready 分发给父进程，不落盘 */
  const adminToken = randomBytes(16).toString('hex')

  let opened: OpenedProject[] = []
  let currentProject: string | null = null
  let published = false
  let draining = false
  let emit: (event: string, data: unknown) => void = () => {}
  let adminServer: ReturnType<typeof createLocalServer> | null = null
  let publicServer: ReturnType<typeof createLocalServer> | null = null
  let adminState = { listening: false, port: null as number | null, bound: '', error: undefined as string | undefined }
  let publicState: PublicState = { listening: false, port: null, bound: '', error: undefined }
  let serverConfigCache: { bind: 'local' | 'lan'; allowedRoots: string[] } = { bind: 'local', allowedRoots: [] }
  let extraHandlers: Record<string, RouteHandler> = {}
  let revision = 0

  /** 快照含 instanceId：main 用它丢弃旧实例的迟到事件（R2） */
  function statusSnapshot () {
    return {
      listening: publicState.listening,
      port: publicState.port,
      bound: publicState.bound,
      published,
      // 进程自检（shipit ps）：后端 pid + 宿主 pid
      pid: process.pid,
      parentPid: options.parentPid ?? null,
      version: options.appVersion,
      protocolVersion: PROTOCOL_VERSION,
      instanceId,
      queue: queue.snapshot(),
      currentProject,
      projects: opened,
      fingerprint: publicServer?.fingerprint() ?? null,
      revision: ++revision
    }
  }

  function snapshotState () {
    // 带 revision：宿主侧按 revision 丢弃乱序/旧实例的快照（与 statusSnapshot 共用计数）
    return { admin: adminState, public: publicState, published, instanceId, revision: ++revision }
  }

  const queue = createQueue({
    onCallbackError: (where, error) => emit('log', { level: 'error', scope: 'queue', message: `${where}: ${String(error)}` }),
    onTaskChanged: () => emit('queue.snapshot', statusSnapshot()),
    onTaskSettled: (record) => {
      emit('task.settled', record)
      // 落盘与广播用同一个组装函数（失败优先于 result：超时任务不得记成成功）
      const entry = entryFromRecord(record)
      if (!entry) return
      void history.append(entry).catch(reportHistoryError)
    }
  })

  const handlers = createServerHandlers({
    loadTargets: async () => (await configStore.load()).deploymentTargets,
    testConnection: (target) => deployService.testConnection(target),
    resolveProject: (input) =>
      projectContext.resolve(input, {
        enforce: serverConfigCache.bind === 'lan',
        allowedRoots: serverConfigCache.allowedRoots,
        openedProjects: opened.map((p) => p.path)
      }),
    projectContext: { currentProject: () => projectContext.getCurrent() },
    activeSessions: () => deployService.activeSessions(),
    projectScope: () => ({ enforce: serverConfigCache.bind === 'lan', allowedRoots: serverConfigCache.allowedRoots }),
    listProjects: async () => opened,
    selection: {
      isGitRepo: (dir) => git.isGitRepo(dir),
      // 变更集合不完整时必须抛错，而不是回一份“看起来正常”的清单：
      // - 某个内层仓库读失败 → 它那棵树要么完全缺席（去重后），要么以未跟踪目录的形式被整树上传
      // - 仓库数超上限 / 扫描预算耗尽 → 深处还有没被看到的仓库
      // 两种情况都会让 `--all-changed` 发的不是“这次真的变了的那些文件”。
      listChangedFiles: async (dir) => {
        const view = await git.getStatusView(dir)
        const broken = (view.repos ?? []).filter((repo) => repo.error)
        if (broken.length > 0) {
          throw new Error(
            `有仓库读取失败，变更集合不完整：${broken.map((repo) => `${repo.repoName}（${repo.error}）`).join('；')}`
          )
        }
        if (view.truncated || view.scanTruncated) {
          throw new Error('仓库数量或扫描范围超过上限，变更集合可能不完整')
        }
        return view.changes.map((c) => c.relativePath)
      },
      listCommitFiles: async (dir, ref) => (await git.getCommitFiles(dir, ref)).map((f) => f.path),
      listFilesInDir: (dir, maxFiles) => files.collectFilesForUpload(dir, maxFiles),
      exists: async (abs) => {
        try {
          await fsp.stat(abs)
          return true
        } catch {
          return false
        }
      }
    },
    buildUploadTasks: (selected, projectRoot, target) => deployService.buildUploadTasks(selected, projectRoot, target),
    git: {
      isGitRepo: (dir) => git.isGitRepo(dir),
      getStatusView: (dir) => git.getStatusView(dir),
      getLogView: (dir, opts) => git.getLogView(dir, opts),
      getBranches: (dir) => git.getBranches(dir)
    },
    queue,
    getVersion: () => options.appVersion,
    isDraining: () => draining,
    snapshot: () => statusSnapshot(),
    deploy: (tasks, target, onProgress, ctx) =>
      // markStarted 必须转交（F9）：队列在拿到执行锁（uploadTail）后才重置看门狗，
      // 否则排队等桌面上传的时间也会计入 10 分钟的传输预算。
      deployService.deploy(tasks, target, onProgress, 'queue', {
        signal: ctx?.signal,
        // 上传前命令以项目根为 cwd（队列路径没有窗口上下文，不传就会跑在后端进程目录）
        ...(ctx?.projectRoot ? { projectRoot: ctx.projectRoot } : {}),
        ...(ctx?.markStarted ? { markStarted: ctx.markStarted } : {})
      })
  }, () => publicState)

  /** 管理端点：始终启动，只绑回环，宿主 token，不写 server.json */
  async function startAdminListener () {
    const config = await loadServerConfig(options.configPath)
    serverConfigCache = { bind: config.bind, allowedRoots: config.allowedRoots }

    adminServer = createLocalServer({
      config: { ...config, enabled: false, port: 0, bind: 'local' },
      dataDir: options.dataDir,
      handlers: { ...handlers, ...extraHandlers },
      listen: true,
      publish: false,
      routes: ADMIN_ROUTES,
      tokenOverride: adminToken,
      onError: (error) => {
        adminState = { ...adminState, error: error.message }
        emit('server.state', snapshotState())
      }
    })

    const result = await adminServer.start()
    adminState = result.listening
      ? { listening: true, port: result.port, bound: result.bound, error: undefined }
      : { listening: false, port: null, bound: '', error: result.error?.message }
    emit('server.state', snapshotState())
    return result
  }

  /**
   * 公开端点的生命周期串行链（F2）。
   *
   * 保存配置、轮换令牌、退出都会触发 listener 重建，它们可以并发到达。
   * 无锁时两次调用都会先 await 旧 listener.stop() 再各自创建新实例，
   * 后完成者覆盖 publicServer，先创建的那个仍在监听但已无引用
   * —— 外部表现为“端口被自己占着，状态却报占用”，stop 与 server.json 所有权也不可靠。
   */
  let publicLifecycle: Promise<void> = Promise.resolve()

  function withPublicLifecycle<T> (fn: () => Promise<T>): Promise<T> {
    const run = publicLifecycle.then(fn, fn)
    publicLifecycle = run.then(() => undefined, () => undefined)
    return run
  }

  /** 公开端点：按 enabled 启停；失败只影响公开能力，管理连接不受影响 */
  function syncPublicListener () {
    return withPublicLifecycle(doSyncPublicListener)
  }

  async function doSyncPublicListener () {
    const config = await loadServerConfig(options.configPath)
    // 先停旧 listener，再换作用域缓存：反过来的话，lan → local 切换期间旧套接字
    // 还在 0.0.0.0 上监听，而 enforce 已经按新配置变成 false（等于暂时不查作用域）。
    if (publicServer) {
      await publicServer.stop()
      publicServer = null
    }
    serverConfigCache = { bind: config.bind, allowedRoots: config.allowedRoots }
    published = config.enabled

    if (!config.enabled) {
      publicState = { listening: false, port: null, bound: '', error: undefined }
      emit('server.state', snapshotState())
      return { listening: false as const }
    }

    publicServer = createLocalServer({
      config,
      dataDir: options.dataDir,
      handlers,
      listen: true,
      publish: true,
      routes: PUBLIC_ROUTES,
      onError: (error) => {
        publicState = { ...publicState, error: error.message }
        emit('server.state', snapshotState())
      }
    })

    const result = await publicServer.start()
    publicState = result.listening
      ? { listening: true, port: result.port, bound: result.bound, error: undefined }
      : { listening: false, port: null, bound: '', error: result.error?.message }
    emit('server.state', snapshotState())
    return result
  }

  async function stopAll () {
    // 先等生命周期链落完：不能在一个 listener 切换的中途停服（F2）
    await publicLifecycle.catch(() => undefined)
    await publicServer?.stop()
    publicServer = null
    await adminServer?.stop()
    adminServer = null
    publicState = { listening: false, port: null, bound: '', error: undefined }
    adminState = { listening: false, port: null, bound: '', error: undefined }
    emit('server.state', snapshotState())
  }

  return {
    appVersion: options.appVersion,
    instanceId,
    isDraining: () => draining,
    configStore,
    deployService,
    history,
    refreshHistoryRetention,
    queue,
    git,
    files,
    projectContext,
    handlers,
    startAdminListener,
    syncPublicListener,
    /** 注入管理端点专有的 handler（由入口用 buildAdminHandlers 组装，避免循环依赖） */
    setExtraHandlers (map: Record<string, RouteHandler>) {
      extraHandlers = map
    },
    statusSnapshot,
    serverState: () => snapshotState(),
    adminPort: () => adminState.port,
    adminToken: () => adminToken,
    adminFingerprint: () => adminServer?.fingerprint() ?? null,
    publicPort: () => publicState.port,
    publicFingerprint: () => publicServer?.fingerprint() ?? null,
    published: () => published,
    setOpenedProjects (list: OpenedProject[]) {
      opened = list
    },
    setCurrentProject (path: string | null) {
      currentProject = path
      projectContext.setCurrent(path)
    },
    onEvent (fn: (event: string, data: unknown) => void) {
      emit = fn
    },
    notify (event: string, data: unknown) {
      emit(event, data)
    },
    async targetByName (name: string) {
      const found = (await configStore.load()).deploymentTargets.find((target) => target.name === name)
      if (!found) {
        const error = new Error(`目标不存在：${name}`) as Error & { code?: string }
        error.code = 'NO_TARGET'
        throw error
      }
      return found
    },
    /**
     * 两阶段退出：
     * - prepare：drain 一轮；未完成则不停 listener、不退出，把 pending 交给宿主做用户决策
     * - final：再等一轮后停 listener 并退出
     * - force：不等待，直接停
     */
    async shutdown (phase: 'prepare' | 'final' | 'force', deadlineMs: number) {
      draining = true
      // 只等待，不在此处停 listener：调用方需要先把响应写回（P0-6）
      if (phase === 'force') return { drained: false, forced: true as const }

      const [queueDrained, sessionsIdle] = await Promise.all([
        queue.drain(deadlineMs),
        deployService.waitForIdle(deadlineMs)
      ])
      const drained = queueDrained && sessionsIdle

      if (phase === 'prepare' && !drained) {
        const snapshot = queue.snapshot()
        const alive = deployService.activeSessions()
        return {
          drained: false as const,
          pending: { state: snapshot.state, pendingCount: snapshot.pendingCount, sessions: alive.length }
        }
      }

      return { drained }
    },
    /** 真正停止两个 listener（在响应写回后调用） */
    async finalize () {
      // 先把在途的历史落盘写完（append 是 fire-and-forget）：
      // 不然进程直接退出/目录被清时，Windows 上会报 EBUSY，丢最后一条记录
      await history.flush()
      await stopAll()
    }
  }
}

export type Runtime = ReturnType<typeof createRuntime>
