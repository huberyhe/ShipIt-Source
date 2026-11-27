import { toastError, toastSuccess } from '../utils/toast'
import { defineStore } from 'pinia'
import { reportError } from '../utils/report-error'
import { ref, computed } from 'vue'
import type { DeployTarget, DeployResult, PlanSkip } from '../../shared/types'
import { useProjectStore } from './project'
import type { DeployLogEntry } from '../types'

/** 上传日志保留上限（与主进程 MAX_TASK_RECORDS 一致） */
const MAX_DEPLOY_LOGS = 50

/** 上传确认弹窗展示的条目：**只含真正会上传的文件**（跳过的走 `UploadPreviewSkip`） */
export interface UploadPreviewItem {
  localPath: string
  remotePath: string
  relativePath: string
  size: number
}

/**
 * 预览时被跳过的条目（不进入上传集合）。
 *
 * `reason` 直接来自主进程（与 `PlanSkip` 同源，与上传筛选用同一趟遍历得出），
 * 渲染层只负责展示 —— 不再按「所选文件 − 可上传文件」求差集猜原因。
 * 仅当旧版/缺字段的预览返回没有 reason 时为 null（UI 用中性文案，仍不编造）。
 */
export interface UploadPreviewSkip {
  relativePath: string
  reason: PlanSkip['reason'] | null
}

/** 跳过原因的人话文案：原因未知时给中性描述，不假报成「无映射」 */
export function skipReasonText(reason: UploadPreviewSkip['reason']): string {
  if (reason === 'missing') return '文件不存在（已删除或未提交）'
  if (reason === 'no-mapping') return '未匹配目录映射'
  if (reason === 'outside-project') return '不在项目目录内'
  if (reason === 'symlink') return '是符号链接，不上传（不跟随链接）'
  return '原因未知'
}

/**
 * 跳过原因汇总（弹窗顶栏 chip / 0 文件说明 / 0 文件 toast 共用一份口径）。
 * 只统计确实出现过的原因，避免把「文件已删除」误报成「无映射」。
 */
export function summarizeSkips(items: UploadPreviewSkip[]): string {
  const noMapping = items.filter((i) => i.reason === 'no-mapping').length
  const missing = items.filter((i) => i.reason === 'missing').length
  const outside = items.filter((i) => i.reason === 'outside-project').length
  const symlink = items.filter((i) => i.reason === 'symlink').length
  const unknown = items.length - noMapping - missing - outside - symlink
  const parts: string[] = []
  if (noMapping > 0) parts.push(`${noMapping} 个未匹配目录映射`)
  if (missing > 0) parts.push(`${missing} 个文件不存在（已删除或未提交）`)
  if (outside > 0) parts.push(`${outside} 个不在项目目录内`)
  if (symlink > 0) parts.push(`${symlink} 个是符号链接`)
  if (unknown > 0) parts.push(`${unknown} 个原因未知`)
  return parts.join('，')
}

/** 单个预览条目：缺关键字段就丢弃（老版本/截断数据不能让弹窗崩掉） */
function toPreviewItem(raw: unknown): UploadPreviewItem | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>
  if (typeof item.localPath !== 'string' || typeof item.remotePath !== 'string') return null
  if (typeof item.relativePath !== 'string') return null
  return {
    localPath: item.localPath,
    remotePath: item.remotePath,
    relativePath: item.relativePath,
    size: typeof item.size === 'number' ? item.size : 0
  }
}

function toPreviewSkip(raw: unknown): UploadPreviewSkip | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>
  if (typeof item.relativePath !== 'string') return null
  const reason =
    item.reason === 'missing' ||
    item.reason === 'no-mapping' ||
    item.reason === 'outside-project' ||
    item.reason === 'symlink'
      ? item.reason
      : null
  return { relativePath: item.relativePath, reason }
}

/**
 * 归一化 `deploy:preview` 的返回。
 *
 * 正常形态是 `UploadPreview`（tasks + skipped）；旧版主进程只回 `UploadTask[]`，
 * 此时按「只上传这些文件」处理，跳过的猜不出来就不报（不再用差集编一个原因）。
 */
function normalizePreview(raw: unknown): { tasks: UploadPreviewItem[]; skipped: UploadPreviewSkip[] } {
  const payload = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
  const rawTasks = Array.isArray(raw) ? raw : payload && Array.isArray(payload.tasks) ? payload.tasks : []
  const rawSkipped = payload && Array.isArray(payload.skipped) ? payload.skipped : []
  return {
    tasks: (rawTasks as unknown[]).map(toPreviewItem).filter((item): item is UploadPreviewItem => item !== null),
    skipped: (rawSkipped as unknown[]).map(toPreviewSkip).filter((item): item is UploadPreviewSkip => item !== null)
  }
}

/** 本次上传的目标摘要（进度卡展示「发到哪」，不持有凭据） */
export interface UploadTargetSummary {
  name: string
  protocol: string
  host: string
  port: number
  mappingCount: number
}

export type { DeployLogEntry } from '../types'

export const useDeployStore = defineStore('deploy', () => {
  const projectStore = useProjectStore()
  const targets = ref<DeployTarget[]>([])
  const currentTargetId = ref<string>('')
  const deployLogs = ref<DeployLogEntry[]>([])
  /** 来自磁盘（上次会话）的条目 taskId：只用于界面标记，不落盘 */
  const historyIds = ref<Set<string>>(new Set())
  const isUploading = ref(false)
  const uploadProgress = ref<{ current: number; total: number; file: string; bytes?: { done: number; total: number } }>({ current: 0, total: 0, file: '' })
  /**
   * 本次上传在排队时 >0：前面还有几个会话。
   * 界面据此显示“排队中（第 N 位）”，而不是先弹一个不动的进度条（用户会误以为在传）。
   */
  const queuedAhead = ref(0)
  /**
   * 已提交但还没开始的上传（上一个任务在跑时点的上传）。
   * 主卡片只显示**正在传**的那个；这里存着待办的，上一个结束后依次提升。
   */
  const pendingUploads = ref<Array<{
    target: { name: string; protocol: string; host: string; port: number; mappingCount: number }
    total: number
    /** 会话令牌：用于判断“谁是当前任务” */
    token: number
  }>>([])
  /** 响应式会话序号：作为进度卡的 key，让每个任务拿到独立实例（A 关、B 新开） */
  const sessionKey = ref(0)
  /** 会话令牌。只有 currentToken 对应的那次执行才能推进队列/开关弹窗 */
  let sessionCounter = 0
  let currentToken = 0
  /** 已结束的会话令牌：提升时跳过它们，避免为“已经传完的任务”开一个空弹窗 */
  const finishedTokens = new Set<number>()
  /** 还有多少个任务在排队（状态栏显示用；弹窗不展示排队信息） */
  const pendingCount = computed(() => pendingUploads.value.length)
  /** 已发出取消请求但后端尚未确认：弹窗保持“正在取消…”，确认后才关闭 */
  const cancelling = ref(false)
  const lastDeployTime = ref<string>('')

  // Deploy confirm flow
  const showConfirm = ref(false)
  const isPreviewing = ref(false)
  const confirmFiles = ref<UploadPreviewItem[]>([])
  /** 被跳过的条目：数量与列表必须可见，不能因为「不参与上传」就从界面消失 */
const confirmSkipped = ref<UploadPreviewSkip[]>([])
const confirmTargetId = ref<string>('')
/**
 * 本次确认的来源摘要（仅 Git 日志多选上传时设置）：
 * `来自 N 条提交 · 去重后 M 个文件`。
 * 多选上传的语义（并集去重 + 取自当前工作区）在界面上本来完全不可见。
 */
const confirmCommitSource = ref<{ commits: number; files: number } | null>(null)

function setConfirmCommitSource(source: { commits: number; files: number } | null): void {
  confirmCommitSource.value = source
}
/** 预览时的源路径：执行时交给服务端重算（界面不再回传 localPath/remotePath） */
const confirmSourceFiles = ref<string[]>([])
/**
 * 当前弹窗展示的是「哪一批」文件。
 *
 * 用来区分「弹窗还开着但已换成第二批预览」与「弹窗展示的就是刚传完那批」：
 * 上传结束时只能清空自己那批，否则会在第一批上传完成时把第二批还没确认的
 * 列表清掉（表现为弹窗里突然变成「没有可上传的文件 / 将上传 0 个文件」）。
 */
let confirmBatch = 0
let confirmBatchSeq = 0
  /** 正在上传的目标（进度卡据此显示 项目 → 目标（协议 + 主机）） */
  const uploadTarget = ref<UploadTargetSummary | null>(null)

  // 预览请求序号：丢弃过期请求的结果
  // （否则先发起的计算后返回时会覆盖新数据，造成“弹窗目标为 B、文件列表却来自 A”的错配）
  let previewSeq = 0

  const currentTarget = computed(() => {
    return targets.value.find(t => t.id === currentTargetId.value) || targets.value[0]
  })

  const currentMappings = computed(() => {
    return currentTarget.value?.mappings || []
  })

  async function loadTargets() {
    try {
      targets.value = await window.deployApi.getTargetList()
      const config = await window.deployApi.loadConfig()
      // 保留用户当前选择（若仍存在）：此前每次 loadTargets（含"别的窗口改了配置"触发的重载）
      // 都把选择重置回持久化值或第一个目标 —— 表现为"选过 A，配置一动就跳回 B"，
      // 而下一步就是向错误目标覆盖式上传。
      const stillValid = targets.value.some((t) => t.id === currentTargetId.value)
      if (!stillValid) {
        currentTargetId.value = config.currentTargetId || targets.value[0]?.id || ''
      }
    } catch (error) {
      // 目标列表加载失败不能静默：界面会显示"暂无目标"，用户会去重配（实际是加载失败）
      reportError('加载上传目标失败', error)
    }
  }

  /**
   * 切换当前上传目标并**持久化**。
   *
   * 只提交这一个字段（`patchOwned` 会在写锁内合并），避免整份配置读改写；
   * 持久化后重启仍是同一目标 —— 否则默认回落首个目标，存在"向错误目标上传"的风险。
   */
  async function selectTarget(id: string) {
    currentTargetId.value = id
    try {
      await window.deployApi.saveConfig({ currentTargetId: id })
    } catch {
      // 持久化失败不阻断本次选择（内存里已生效），但下一次重启会回落
    }
  }

  async function addTarget(target: any) {
    await window.deployApi.addTarget(JSON.parse(JSON.stringify(target)))
    await loadTargets()
  }

  async function updateTarget(id: string, updates: any) {
    await window.deployApi.updateTarget(id, JSON.parse(JSON.stringify(updates)))
    await loadTargets()
  }

  /** 目标写入（add/update/clone + secrets）：F1 */
  async function saveTarget (payload: any) {
    const saved = await window.deployApi.saveTarget(JSON.parse(JSON.stringify(payload)))
    await loadTargets()
    return saved
  }

  async function removeTarget(id: string) {
    await window.deployApi.removeTarget(id)
    await loadTargets()
  }

    /** 手动排序：菜单/下拉的顺序 = 持久化数组的顺序，所以直接落盘 */
    async function reorderTargets(ids: string[]) {
    await window.deployApi.reorderTargets(ids)
    await loadTargets()
    }

    async function addMapping(targetId: string, mapping: any) {
    await window.deployApi.addMapping(targetId, mapping)
    await loadTargets()
  }

  async function updateMapping(targetId: string, mappingId: string, updates: any) {
    await window.deployApi.updateMapping(targetId, mappingId, updates)
    await loadTargets()
  }

  async function removeMapping(targetId: string, mappingId: string) {
    await window.deployApi.removeMapping(targetId, mappingId)
    await loadTargets()
  }

  /**
   * 步骤1: 主进程计算实际上传任务列表（与上传完全一致），弹窗确认
   */
  async function previewDeploy(files: string[], projectRoot: string, targetId?: string) {
    const target = targetId
      ? targets.value.find(t => t.id === targetId)
      : currentTarget.value

    if (!target) {
      toastError('请先在顶部工具栏选择上传目标')
      return
    }
    if (!target.mappings || target.mappings.length === 0) {
      toastError('当前目标没有配置目录映射，请先在设置中添加')
      return
    }

    // 立即弹窗 + 计算中状态（文件多时避免点击后长时间无响应）
    const seq = ++previewSeq
    confirmFiles.value = []
    confirmSkipped.value = []
    // 记住「预览用的是哪些源路径」：执行时把它交给服务端重算，
    // 而不是把界面算出的 localPath/remotePath 回传（那等于让界面决定发什么）。
    confirmSourceFiles.value = [...files]
    confirmTargetId.value = target.id
    isPreviewing.value = true
    showConfirm.value = true

    try {
      // 由主进程唯一计算：过滤无映射文件 + 递归目录 + 解析远端路径，并给出跳过条目的**真实原因**
      const preview = normalizePreview(
        await window.deployApi.previewDeployFiles(files, projectRoot, JSON.parse(JSON.stringify(target)))
      )

      if (seq !== previewSeq) return // 已有更新的请求：丢弃本次结果

      // 新一批预览 → 换批次号（之后老任务结束时就不会误清这一批）
      confirmBatch = ++confirmBatchSeq
      // 弹窗的数量必须等于实际上传数量：这里只放真正会上传的文件
      confirmFiles.value = preview.tasks
      // 跳过项同样由主进程给出（含 relativePath 与真实 reason），渲染层不再做差集猜测。
      // 少了这一部分，界面就会出现「选了 5 个只传 2 个」而无法解释的局面；
      // 全部文件都被跳过时**不关弹窗**：改由弹窗说明原因（关弹窗 + toast 会留下「点了没反应」的印象）。
      confirmSkipped.value = preview.skipped
    } catch (e) {
      if (seq !== previewSeq) return // 过期请求的失败不干扰新请求
      // 计算失败：关闭弹窗并向上抛出（调用方统一 toast）
      showConfirm.value = false
      confirmFiles.value = []
      confirmSkipped.value = []
      confirmCommitSource.value = null
      throw e
    } finally {
      // 仅最新请求结束时才清除“计算中”状态
      if (seq === previewSeq) isPreviewing.value = false
    }
  }

  /**
   * 取消确认
   */
  function cancelDeploy() {
    previewSeq++ // 使进行中的预览失效，避免取消后旧结果写回
    showConfirm.value = false
    confirmFiles.value = []
    confirmSkipped.value = []
    confirmCommitSource.value = null
  }

  /**
   * 取消进行中的上传
   */
  async function cancelUpload() {
    if (cancelling.value) return
    // 只取消当前正在传的那个任务：后端 abortCurrent 不动排队中的，
    // 所以这里也不清 pendingUploads（它们会依次被提升）。
    cancelling.value = true
    // 记录取消时的令牌：用于兜底判断“当前任务是否真的结束了”
    const tokenAtCancel = currentToken
    spawnCancelDeadline(tokenAtCancel)
    try {
      await window.deployApi.cancelDeploy()
    } catch (error) {
      reportError('取消上传失败', error)
      cancelling.value = false
      isUploading.value = false
      return
    }
    // 保持“正在取消…”直到当前任务的 deployFiles 返回（executeDeploy 的 finally）：
    // 弹窗与标题一起收尾，不会出现“标题已回到正在上传、弹窗还开着”的错位。
  }

  /**
   * 取消确认的超时兜底：20 秒还没等到取消结果就强制复位，避免弹窗永远挂着。
   * （后端自身有 15s 的串行链强制释放兜底，这里只是 UI 层保险）
   */
  function spawnCancelDeadline(tokenAtCancel: number): void {
    setTimeout(() => {
      // 当前任务还是取消时那个、且仍处于“上传中” → 说明 deployFiles 没回来、
      // finally 永远不执行（弹窗会一直挂着）。这时强制复位，让用户能继续操作。
      if (!isUploading.value) return
      if (currentToken !== 0 && currentToken !== tokenAtCancel) return // 已提升到下一个任务，正常
      cancelling.value = false
      isUploading.value = false
      queuedAhead.value = 0
      pendingUploads.value = []
      currentToken = 0
    }, 20_000)
  }

  /**
   * 清空上传日志
   */
  /**
   * 清空日志：内存 + **磁盘**（本项目的历史文件）。
   * 只清内存会让重启后又回来了，用户会以为“清空没生效”。
   */
  async function clearLogs(): Promise<void> {
    deployLogs.value = []
    historyIds.value = new Set()
    const project = projectStore.projectPath
    if (!project) return
    try {
      await window.deployApi.clearDeployHistory(project)
    } catch (error) {
      // 磁盘没清掉必须可见：否则用户重启后会看到“已清空”的日志又出现
      reportError('清空上传日志失败（磁盘记录可能仍在）', error)
    }
  }

  /**
   * 载入某项目的历史（重启后仍可见）。
   *
   * **替换**而不是合并：同一个窗口里切项目（A → B）时，合并会把 A 的条目
   * 留在面板上——而日志是按项目隔离的（需求 2）。
   */
  async function loadHistory(projectPath: string): Promise<void> {
    const project = String(projectPath ?? '').trim()
    if (!project) {
      deployLogs.value = []
      historyIds.value = new Set()
      return
    }
    try {
      const entries = (await window.deployApi.getDeployHistory(project, MAX_DEPLOY_LOGS)) as DeployLogEntry[]
      const list = Array.isArray(entries) ? entries.filter((entry) => !!entry?.taskId) : []
      deployLogs.value = list.slice(0, MAX_DEPLOY_LOGS)
      historyIds.value = new Set(list.map((entry) => entry.taskId))
    } catch (error) {
      // 读不到历史不阻断项目打开：面板就是空的，但不能静默（排障靠这条线索）
      reportError('读取上传日志历史失败', error)
    }
  }

  /** 该条目是否来自上次会话（面板用“历史”标记区分实时与历史） */
  function isHistoryEntry(taskId: string): boolean {
    return historyIds.value.has(taskId)
  }

  /**
   * 追加一条上传日志并收敛条数（与主进程一致，长会话不无限增长）。
   * 同一 taskId 去重：桌面自身发起的上传已由 executeDeploy 写入。
   */
  function pushLog(entry: DeployLogEntry) {
    const idx = deployLogs.value.findIndex((log) => log.taskId === entry.taskId)
    if (idx >= 0) {
      // 同一任务会先收到主进程广播、再由本窗口写入。两份的明细可能不等（渲染层能补上
      // 主进程不知道的“被跳过文件”），保留更完整的那份。
      if (entry.details.length > deployLogs.value[idx].details.length) {
        deployLogs.value[idx] = entry
      }
      // 实时条目已经到齐：不再标为“历史”
      if (historyIds.value.has(entry.taskId)) {
        const next = new Set(historyIds.value)
        next.delete(entry.taskId)
        historyIds.value = next
      }
      return
    }
    deployLogs.value.unshift(entry)
    if (deployLogs.value.length > MAX_DEPLOY_LOGS) deployLogs.value.length = MAX_DEPLOY_LOGS
  }

  /** 服务端推送的上传日志（CLI / MCP 触发） */
  function appendLogEntry(entry: DeployLogEntry) {
    pushLog(entry)
  }

  /** 订阅主进程推送（实时条目；历史由 loadHistory 从后端按项目载入） */
  function listenServerDeployLogs() {
    window.deployApi.onDeployLogEntry((entry) => appendLogEntry(entry))
  }

  /**
   * 上传进度监听（**只注册一次**）。
   *
   * 此前每次 executeDeploy 都注册一个回调且从不注销：长会话里监听器持续累积
   * （MaxListenersExceededWarning），每次进度回调都会执行所有历史闭包。
   */
  function listenDeployProgress() {
    // 只管桌面自己的上传进度：队列任务的进度不跨进程广播（状态栏已是队列口径，
    // 任务详情走 GET /tasks/:id，避免两类进度共用一条通道相互覆盖）。
    window.deployApi.onDeployProgress((data) => {
      uploadProgress.value = data
      // 一旦开始收到真实进度，就不在排队了
      if (queuedAhead.value !== 0) queuedAhead.value = 0
      // 取消态只会卡在“已取消的旧任务”上：真正的取消一旦生效就不会再有该任务的进度，
      // 所以收到任何进度都说明**新任务已在传** → 立即退出取消态。
      if (cancelling.value) cancelling.value = false
    })
    window.deployApi.onDeployQueued((data) => {
      queuedAhead.value = data?.ahead ?? 0
    })
  }

  /**
   * 步骤2: 确认后执行上传
   */
  async function executeDeploy(projectRoot: string) {
    if (isPreviewing.value) return // 预览计算未完成：忽略，防止上传空/过期列表
    // 本次上传对应的批次：结束时只有弹窗还停在这一批才清空列表
    const myBatch = confirmBatch
    const target = targets.value.find(t => t.id === confirmTargetId.value)
    if (!target) throw new Error('未找到上传目标')

    showConfirm.value = false
    const myToken = ++sessionCounter
    // 已有上传在跑：这次进待办队列，**不碰当前卡片**，
    // 否则会把正在传的那个任务的进度/目标盖掉（用户看不到第一个任务了）。
    const isSecondary = isUploading.value
    if (isSecondary) {
      pendingUploads.value.push({
        target: {
          name: target.name,
          protocol: target.protocol,
          host: target.host,
          port: target.port,
          mappingCount: target.mappings?.length ?? 0
        },
        total: confirmFiles.value.length,
        token: myToken
      })
      // 排队不弹窗：只提示已入队，弹窗留给“真正开始传”的那个任务
      toastSuccess(`已加入上传队列，前面还有 ${pendingUploads.value.length} 个任务`)
    } else {
      currentToken = myToken
      sessionKey.value++
      isUploading.value = true
      queuedAhead.value = 0
      // 进度卡要说清「发到哪」：项目名/目标名/协议+主机/映射条数（不含任何凭据）
      uploadTarget.value = {
        name: target.name,
        protocol: target.protocol,
        host: target.host,
        port: target.port,
        mappingCount: target.mappings?.length ?? 0
      }
      // 总数直接用待传列表长度：连接/握手阶段也能看到「0 / N」，
      // 而不是 0/0 —— 后者看起来像“什么都没开始/卡住了”
      uploadProgress.value = { current: 0, total: confirmFiles.value.length, file: '' }
    }

    try {
      // 弹窗展示的清单只用于「告诉用户确认了什么」，不再当作执行输入：
      // 服务端会拿源路径重新算一遍，并用 expectFiles 校验集合没变。
      const tasks = confirmFiles.value
        .map(f => ({ localPath: f.localPath, remotePath: f.remotePath, relativePath: f.relativePath, size: f.size }))

      if (tasks.length === 0) {
        // 原因取自预览（主进程判定）：可能是无映射，也可能是文件已删除，两者处置完全不同
        const detail = summarizeSkips(confirmSkipped.value)
        toastError(detail ? `没有可上传的文件：${detail}` : '没有可上传的文件')
        return
      }

      // 带上项目根：主进程会把结果广播给其他窗口的日志面板（按 taskId 去重，本窗口不会重复）
      // 第三个参数是「确认时看到的文件集合」：服务端重算后若集合变了（文件被改/删/新增）
      // 会直接拒绝（PLAN_STALE），而不是静默多传或少传。
      // 注意：ref 里的数组是 Vue 响应式 proxy，直接过 IPC 会 "An object could not be cloned"
      // （实测：整条上传链路在结构化克隆阶段就挂了，界面只显示“上传失败”）。传前先展开成普通数组。
      const result = await window.deployApi.deployFiles(
        [...(confirmSourceFiles.value.length ? confirmSourceFiles.value : tasks.map((t) => t.localPath))],
        JSON.parse(JSON.stringify(target)),
        projectStore.projectPath ?? '',
        confirmFiles.value.map((f) => f.relativePath)
      )
      // 日志要能回答“这次到底涉及哪些文件”：把被跳过的文件也拼进明细
      // （主进程只认识实际要传的 tasks，skipped 是渲染层一侧的信息）
      pushLog({
        ...result,
        details: [
          ...result.details,
          ...confirmSkipped.value.map((skip) => ({
            relativePath: skip.relativePath,
            remotePath: skip.relativePath,
            status: 'skipped' as const,
            ...(skip.reason ? { error: skipReasonText(skip.reason) } : {})
          }))
        ],
        skipped: result.skipped + confirmSkipped.value.length,
        origin: 'desktop',
        ...(projectStore.projectPath ? { projectRoot: projectStore.projectPath } : {})
      })
      lastDeployTime.value = new Date(result.timestamp).toLocaleTimeString()
      if (result.cancelled) {
        // 设计规范（.project/design/DESIGN.md:163）：取消时**必须写明**已上传部分不回滚。
        // 有 interrupted 文件时把中断数报出来（远端可能有半截文件，但不再展开解释——产品决定不显示那句）
        const interrupted = (result.details as Array<{ status: string }>).filter(
          (d) => d.status === 'interrupted'
        ).length
        const tail = interrupted > 0 ? `，${interrupted} 个中断` : '（已上传的文件不会回滚）'
        toastError(`上传已取消 · 已完成 ${result.succeeded} 个${tail}`)
      } else if (result.postUpload?.status === 'failed') {
        // 文件已传完，但上传后钩子没跑成功：站点可能没生效 —— 不能用绿色成功提示
        const code = result.postUpload.exitCode === null ? '无退出码' : `退出码 ${result.postUpload.exitCode}`
        toastError(`已上传 ${result.succeeded} 个文件，但上传后命令执行失败（${code}）→ ${target.name}`)
      } else if (result.preUpload?.status === 'failed') {
        // 上传前钩子失败 = 一个文件都没传：绝不能用绿色成功提示（INV-9）
        const code = result.preUpload.exitCode === null ? '无退出码' : `退出码 ${result.preUpload.exitCode}`
        toastError(`上传前命令执行失败（${code}），已中止上传 → ${target.name}`)
      } else if (result.failed > 0) {
        // 含失败文件不得用绿色成功提示上报（INV-9：失败不能伪装成成功）
        toastError(`${result.succeeded} 个成功，${result.failed} 个失败 → ${target.name}`)
      } else {
        // 结果提示必须能回答「发到哪」：多目标并存时，光看数字无法确认调度的目标。
        // 跳过数不在这里报：执行器的 `result.skipped` 恒为 0（跳过发生在计划阶段），
        // 真实跳过数在日志明细里（来自 confirmSkipped）—— 留着这个分支就是死代码，
        // 反而会让人以为“跳过数报过了”。
        toastSuccess(`已上传 ${result.succeeded} 个文件 → ${target.name}`)
      }
      return result
    } catch (err: any) {
      reportError('上传失败', err)
    } finally {
      // 只清自己那批：上传期间用户可能又预览了另一批（弹窗还是同一个组件），
      // 无条件清空会把别人的确认列表抹掉（“将上传 0 个文件”）。
      if (confirmBatch === myBatch) {
        confirmFiles.value = []
        confirmSkipped.value = []
      }
      // 只有「当前显示的那个任务」结束时才推进队列/开关弹窗。
      // 并发的排队长传结束时若也跑这段，会把状态搞乱（弹窗卡住不关）。
      finishedTokens.add(myToken)
      if (currentToken === myToken) {
        cancelling.value = false
        // 提升下一个未结束的任务（已结束的直接跳过：否则会为一个已经传完的任务
        // 开一个空弹窗，看起来就是“弹窗闪一下又没了”）
        let next = pendingUploads.value.shift()
        while (next && finishedTokens.has(next.token)) next = pendingUploads.value.shift()
        if (next) {
          // 轮到它了：弹窗不关闭，内容换成它（此时后端正好开始传）
          currentToken = next.token
          sessionKey.value++
          isUploading.value = true
          uploadTarget.value = next.target
          uploadProgress.value = { current: 0, total: next.total, file: '' }
          queuedAhead.value = 0
        } else {
          currentToken = 0
          isUploading.value = false
          queuedAhead.value = 0
          finishedTokens.clear()
        }
      }
    }
  }

  return {
    listenDeployProgress,
    targets,
    currentTargetId,
    selectTarget,
    currentTarget,
    currentMappings,
    lastDeployTime,
    deployLogs,
    isUploading,
    sessionKey,
    uploadProgress,
    queuedAhead,
    pendingCount,
    cancelling,
    showConfirm,
    isPreviewing,
    confirmFiles,
    confirmCommitSource,
    setConfirmCommitSource,
    confirmSkipped,
    confirmTargetId,
    uploadTarget,
    loadTargets,
    addTarget,
    updateTarget,
    saveTarget,
    removeTarget,
    reorderTargets,
    addMapping,
    updateMapping,
    removeMapping,
    previewDeploy,
    cancelDeploy,
    cancelUpload,
    clearLogs,
    historyIds,
    loadHistory,
    isHistoryEntry,
    appendLogEntry,
    listenServerDeployLogs,
    executeDeploy
  }
})
