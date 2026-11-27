<script setup lang="ts">
import { toastError } from '../../utils/toast'
import { reportError } from '../../utils/report-error'
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { GitCommit, File, ChevronRight, ChevronDown, Wrench, RefreshCw, Server, FolderOpen } from 'lucide-vue-next'
import { useGitStore } from '../../stores/git'
import { useUiStore } from '../../stores/ui'
import { useProjectStore } from '../../stores/project'
import ContextMenu from '../common/ContextMenu.vue'
import ServerTargetMenu from '../common/ServerTargetMenu.vue'
import EmptyState from '../common/EmptyState.vue'
import InlineNote from '../common/InlineNote.vue'
import ViewHeader from '../common/ViewHeader.vue'
import IconButton from '../common/IconButton.vue'
import RefreshStamp from '../common/RefreshStamp.vue'
import StatusBadge from '../common/StatusBadge.vue'
import { useDeployHotkeys } from '../../composables/useDeployHotkeys'
import { useServerMenu } from '../../composables/useServerMenu'
import { useContentKeyFallback } from '../../composables/useContentKeyFallback'
import { reduceSelection, resolveSelectionMode, shouldCollapseOnSpace } from '../../utils/selection'
import type { SelectionMode } from '../../utils/selection'
import { pathKey } from '../../utils/reveal-path'
import { isOnRow, leaveZoneBackward, tabIntoZoneControls } from '../../utils/focus-zone'
import { shortcutLabel } from '../../utils/shortcuts'
import type { ContextMenuItem } from '../../types/context-menu'
import { useDeployStore } from '../../stores/deploy'
import type { GitBranchInfo, GitCommitFile } from '../../../shared/types'

const gitStore = useGitStore()

/** 内容区键盘入口：视图本身一个 Tab 停靠点，↑/↓ 进入首/末条提交 */
/** Tab 进入内容区：焦点交给第一条提交 */

/** 从提交行 Shift+Tab 回到容器时停在容器上 */
/** 上次聚焦的提交索引（Tab 离开后回来时恢复） */
let lastItemIndex = 0
const zoneEl = ref<HTMLElement | null>(null)
// 焦点不在内容区时也能用空格/方向键
useContentKeyFallback(zoneEl, '.commit-item')

function onContentFocus(event: FocusEvent): void {
  const zone = event.currentTarget as HTMLElement
  const items = Array.from(zone.querySelectorAll<HTMLElement>('.commit-item'))
  const targetItem = (event.target as HTMLElement).closest?.<HTMLElement>('.commit-item')
  if (event.target !== zone) {
    if (targetItem) lastItemIndex = items.indexOf(targetItem)
    return
  }
  const from = event.relatedTarget as Node | null
  if (from && zone.contains(from)) return
  ;(items[lastItemIndex] ?? items[0])?.focus()
}

function onContentKeydown(event: KeyboardEvent): void {
  // 原生控件上的按键交给控件自己（下拉改值、按钮激活）
  if (event.key === 'Tab' && event.shiftKey) {
    // 区内第一个控件 Shift+Tab：跳过「不可见的容器停靠点」直接出区（与正向对称）
    if (leaveZoneBackward(event.currentTarget as HTMLElement)) {
      event.preventDefault()
      return
    }
  }
  if ((event.target as HTMLElement).closest?.('button, select, input, textarea, a[href], [contenteditable="true"]')) return

  // 行不在 Tab 序列里：Tab 与 Shift+Tab 都从「表头/筛选控件」这一侧进出
  const zoneElNow = event.currentTarget as HTMLElement
  if (event.key === 'Tab' && !event.shiftKey && isOnRow(zoneElNow) && tabIntoZoneControls(zoneElNow)) {
    event.preventDefault()
    return
  }
  const key = event.key
  // Ctrl+A / Esc：全选可见 / 清空（与另两个视图一致）
  if ((key === 'a' || key === 'A') && (event.ctrlKey || event.metaKey)) {
    const zone = event.currentTarget as HTMLElement
    event.preventDefault()
    setSelection(new Set(visibleHashes(zone)), selectionAnchor.value)
    return
  }
  if (key === 'Escape') {
    if (selectedHashes.value.size === 0) return
    event.preventDefault()
    clearCommitSelection()
    return
  }
  if (key === 'Enter') {
    const row = (event.target as HTMLElement).closest<HTMLElement>('.commit-item')
    const hash = row?.dataset.hash
    if (!hash) return
    event.preventDefault()
    // Alt+Enter = 只上传本行（与文件树/变更树一致）；Ctrl/⌘+Enter = 切换选中；普通 Enter = 展开/收起
    if (event.altKey) void deployCommitFiles(undefined, hash)
    else if (event.ctrlKey || event.metaKey) applySelection(hash, 'toggle')
    else void toggleCommit(hash)
    return
  }
  if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== ' ' && key !== 'Spacebar') return
  const target = event.target as HTMLElement
  const zone = (target.closest('.log-view') ?? target) as HTMLElement
  const items = Array.from(zone.querySelectorAll<HTMLElement>('.commit-item'))
  if (items.length === 0) return
  event.preventDefault()

  // 焦点就在某条提交上：上下移动；焦点在容器上：落到首/末条
  const current = target.closest<HTMLElement>('.commit-item')
  if (!current) {
    items[key === 'ArrowUp' ? items.length - 1 : 0]?.focus()
    return
  }
  if (key === ' ' || key === 'Spacebar') {
    /**
     * 与文件树 / Git 变更**完全同一套**语义：
     * - 空格 = 选中当前行（替换）；若它已经是唯一选中项，再按一→取消（避免“按了没反应”）；
     * - Ctrl/⌘ + 空格 = 增加/切换选中（多选）。
     * 方向键只移动焦点，不改变选区 —— 所以“上下切到另一行再空格”就是改选到那一行。
     */
    const hash = current.dataset.hash ?? ''
    if (!hash) return
    const withModifier = event.ctrlKey || event.metaKey
    if (!withModifier && shouldCollapseOnSpace([...selectedHashes.value], hash)) {
      clearCommitSelection()
      return
    }
    applySelection(hash, withModifier ? 'toggle' : 'replace')
    return
  }
  // 方向键：通常只移焦点；按住 Shift 时同时扩展区间（锚点不变）
  const index = items.indexOf(current)
  const next = items[index + (key === 'ArrowDown' ? 1 : -1)]
  next?.focus()
  if (event.shiftKey && next) {
    const zoneNow = (event.currentTarget as HTMLElement) ?? null
    const hash = next.dataset.hash ?? ''
    if (zoneNow && hash) applySelection(hash, 'range', zoneNow)
  }
}
const uiStore = useUiStore()
const projectStore = useProjectStore()
const deployStore = useDeployStore()

const AUTO_REFRESH_MS = 60000
/** 表头时间的含义：上次真正拿到提交列表的时刻（不是点刷新的时刻） */
const refreshHint = `每 ${AUTO_REFRESH_MS / 1000} 秒静默刷新；切回本窗口也会立即刷新，也可按 F5 或点右侧刷新`

// 初始值来自按项目记忆的界面状态（App.vue 在打开项目时已写入 ui store）
// 筛选状态**单一来源** = uiStore（按项目持久化）；视图不再维护本地副本，
// 因此也不需要在多处手工同步（此前是 4 份副本 + 3 处 watch 互相写）。
const localBranchFilter = computed({
  get: () => uiStore.gitLogBranch,
  set: (v: string) => { uiStore.gitLogBranch = v }
})
const localAuthorFilter = computed({
  get: () => uiStore.gitLogAuthor,
  set: (v: string) => { uiStore.gitLogAuthor = v }
})
// 展开彼此独立：选中另一条只新增展开，不折叠已展开的那条
// （折叠会让上方高度骤减、把选中的行顶出视口，也与鼠标单击行为不一致）
/** 展开态与已加载文件都放 store：切视图不走丢，且切回来首帧就是展开后的样子 */
const expandedCommits = computed<string[]>({
  get: () => uiStore.gitLogExpandedCommits,
  set: (next) => uiStore.setGitLogExpandedCommits(next)
})
const commitFilesMap = computed<Record<string, GitCommitFile[]>>({
  get: () => gitStore.commitFiles,
  set: (next) => gitStore.setCommitFiles(next)
})
const loadingHashes = ref<string[]>([])
const isExpanded = (hash: string): boolean => expandedCommits.value.includes(hash)
const filesOf = (hash: string): GitCommitFile[] => commitFilesMap.value[hash] ?? []
const isLoadingFiles = (hash: string): boolean => loadingHashes.value.includes(hash)
const logMaxCount = ref(50)
const PAGE_SIZE = 50
/** 失效筛选项的展示前缀（放在前面，宽度截断时也能看到） */
const MISSING_PREFIX = '（已失效）'

// 筛选项：刷新后保留已选。若所选分支/提交者已不存在（分支被删等），补一条占位项，
// 避免下拉框因值不在选项里而显示空白，同时保留筛选语义（不静默切回其他分支）
const branchMissing = computed(() => {
  const cur = localBranchFilter.value
  return !!cur && cur !== '__all__' && !gitStore.branches.some(b => b.ref === cur)
})
const authorMissing = computed(() => {
  const cur = localAuthorFilter.value
  return !!cur && !gitStore.authors.includes(cur)
})

// 筛选项：刷新后保留已选。若所选分支/提交者已不存在（被删/被重命名），补一条带标记的占位项，
// 避免下拉框因值不在选项里而显示空白，同时保留筛选语义（不静默切回其他分支）
const branchOptions = computed<GitBranchInfo[]>(() => {
  if (!branchMissing.value) return gitStore.branches
  const cur = localBranchFilter.value
  return [...gitStore.branches, { name: `${MISSING_PREFIX}${cur}`, ref: cur, isRemote: false }]
})
const authorOptions = computed<Array<{ value: string; label: string }>>(() => {
  const list = gitStore.authors.map(a => ({ value: a, label: a }))
  // 占位项保 value 为真实提交者名（否则 v-model 与 option 对不上，下拉框会变空白）
  if (authorMissing.value) list.push({ value: localAuthorFilter.value, label: `${MISSING_PREFIX}${localAuthorFilter.value}` })
  return list
})

/**
 * 多仓库提示：git log 只跑在项目根那一个仓库上。
 * 项目根不是仓库（子仓库项目）时这里必然为空——必须说清原因，
 * 不能让「读不出来」显示成「暂无提交记录」。
 */
const multiRepoHint = computed(() => {
  const list = gitStore.repos
  if (!list.length) return ''
  const root = projectStore.projectPath
  if (!root) return ''
  const normalizedRoot = root.replace(/\\/g, '/').replace(/\/+$/, '')
  const rootIsRepo = list.some(
    (repo) => repo.repoPath.replace(/\\/g, '/').replace(/\/+$/, '') === normalizedRoot
  )
  if (!rootIsRepo) {
    return `项目根不是 git 仓库：已发现 ${list.length} 个项目内仓库，提交记录目前只读项目根`
  }
  if (list.length > 1) {
    return `该项目包含 ${list.length} 个仓库，提交记录目前只读项目根`
  }
  return ''
})

// 空列表文案：筛选条件失效/无结果时给出可诊断信息，避免“静默空列表”
const emptyText = computed(() => {
  const missing: string[] = []
  if (branchMissing.value) missing.push('分支')
  if (authorMissing.value) missing.push('提交者')
  if (missing.length) return `无匹配提交：已选${missing.join('、')}在当前仓库中不存在`
  if (localBranchFilter.value || localAuthorFilter.value) return '无匹配提交：请调整或清空筛选条件'
  if (multiRepoHint.value) return multiRepoHint.value
  return '暂无提交记录'
})

onMounted(async () => {
  // 先注册监听与轮询，再做首屏加载：加载期间按 F5 / 切回窗口也能立即刷新
  window.addEventListener('focus', onFocus)
  window.addEventListener('refresh-view', onRefreshView)
  timer = setInterval(autoRefresh, AUTO_REFRESH_MS)
  // 筛选值由 uiStore 单一持有（computed 直读），组件重建不会丢失选择
  await refreshLight()
})


// 外部重置筛选（切换 / 重新打开项目）：清空本地选择并按新项目重新加载。
// 用重置信号而非 watch(projectPath)：重新打开“同一个项目”时路径不变，watch 不会触发
watch(() => gitStore.logFilterResetToken, async () => {
  // 清的是 uiStore（单一来源）：不残留上个项目的分支/提交者
  uiStore.resetGitLogFilters()
  // 提交文件缓存跟着一起清：换项目后旧 hash 的文件列表既没用，也会一直占内存
  gitStore.clearCommitFiles()
  logMaxCount.value = PAGE_SIZE
  await refreshLight()
})

onUnmounted(() => {
  if (timer) clearInterval(timer)
  window.removeEventListener('focus', onFocus)
  window.removeEventListener('refresh-view', onRefreshView)
})

// F5 由 App.vue 统一处理并派发（铁律 5），只有当前挂载的视图响应
function onRefreshView() {
  refresh()
}

// 窗口聚焦（用户从 IDE 切回）时立即刷新（轻量：不重算提交者）
function onFocus() {
  if (document.hasFocus()) refreshLight()
}

async function applyFilter() {

  // 写回视图状态：由 App.vue 按项目持久化（重启后恢复筛选）
  uiStore.gitLogBranch = localBranchFilter.value
  uiStore.gitLogAuthor = localAuthorFilter.value
  logMaxCount.value = PAGE_SIZE
  if (projectStore.projectPath) {
    await gitStore.loadGitLog(projectStore.projectPath, {
      branch: localBranchFilter.value,
      author: localAuthorFilter.value,
      maxCount: logMaxCount.value
    })
  }
}

// 手动刷新（刷新按钮 / F5）：日志与筛选项（分支 + 提交者）一起刷新
async function refresh() {
  if (!projectStore.projectPath) return
  const dir = projectStore.projectPath
  await Promise.all([
    gitStore.loadGitRefs(dir, true),
    gitStore.loadGitLog(dir, {
      branch: localBranchFilter.value,
      author: localAuthorFilter.value,
      maxCount: logMaxCount.value
    })
  ])
}

// 轻量刷新（首屏 / 自动轮询 / 窗口聚焦）：只跟随分支列表（for-each-ref 轻量），
// 不重算提交者（git log --all 全量扫描，随仓库线性增长；调用方需显式刷新时用 refresh）
async function refreshLight(silentLog = false) {
  if (!projectStore.projectPath) return
  const dir = projectStore.projectPath
  await Promise.all([
    gitStore.loadGitRefs(dir, false),
    gitStore.loadGitLog(dir, {
      branch: localBranchFilter.value,
      author: localAuthorFilter.value,
      maxCount: logMaxCount.value,
      silent: silentLog
    })
  ])
}

// 自动轮询（静默，保持当前加载条数）
function autoRefresh() {
  refreshLight(true)
}

async function loadMore() {
  if (!projectStore.projectPath || gitStore.isLoading) return
  logMaxCount.value += PAGE_SIZE
  await gitStore.loadGitLog(projectStore.projectPath, {
    branch: localBranchFilter.value,
    author: localAuthorFilter.value,
    maxCount: logMaxCount.value
  })
}

let timer: ReturnType<typeof setInterval> | null = null

// 服务器选择菜单（Ctrl+Shift+X 唤起，数字键或鼠标选择）
/** 多选：提交哈希集合（必须替换引用才会触发 watch） */
const selectedHashes = ref<Set<string>>(new Set())
/** 区间选择的锚点（最近一次单选/切换的那条） */
const selectionAnchor = ref<string | null>(null)
watch(selectedHashes, (set) => uiStore.setSelectionCount(set.size), { immediate: true })

function isCommitSelected(hash: string): boolean {
  return selectedHashes.value.has(hash)
}

function setSelection(next: Set<string>, anchor?: string | null): void {
  selectedHashes.value = next
  if (anchor !== undefined) selectionAnchor.value = anchor
}

/** 可见提交的哈希（DOM 顺序 = 屏幕顺序，区间选择与 Ctrl+A 都靠它） */
function visibleHashes(zone: HTMLElement | null | undefined): string[] {
  if (!zone) return []
  return Array.from(zone.querySelectorAll<HTMLElement>('.commit-item'))
    .map((el) => el.dataset.hash ?? '')
    .filter(Boolean)
}

/**
 * 单击 / 空格 / Shift 区间：语义与锚点规则统一走 `utils/selection`（文件树、Git 变更树的同一份实现），
 * 这里只负责把结果落成 Set，并给出「可见顺序」（DOM 顺序 = 屏幕顺序）。
 */
function applySelection(hash: string, mode: SelectionMode, zone?: HTMLElement | null): void {
  const next = reduceSelection(
    { paths: [...selectedHashes.value], anchor: selectionAnchor.value },
    { path: hash, mode, order: mode === 'range' ? visibleHashes(zone) : undefined }
  )
  setSelection(new Set(next.paths), next.anchor)
}

function clearCommitSelection(): void {
  setSelection(new Set(), null)
}

/**
 * 提交列表刷新后对齐状态（放在 ref 声明之后，避免 watch 回调踩到 TDZ）：
 * - 选中的提交已不在列表里（换分支/换提交者/被重写历史）→ 清空选区
 * - 已展开/已缓存的提交一并裁剪（否则分页与切分支会让缓存无限增长）
 */
function syncSelectionWithLog(): void {
  const alive = new Set(gitStore.commits.map((c) => c.hash))
  expandedCommits.value = expandedCommits.value.filter((h) => alive.has(h))
  commitFilesMap.value = Object.fromEntries(
    Object.entries(commitFilesMap.value).filter(([h]) => alive.has(h))
  )
  const next = new Set([...selectedHashes.value].filter((h) => alive.has(h)))
  if (next.size !== selectedHashes.value.size) selectedHashes.value = next
  if (selectionAnchor.value && !alive.has(selectionAnchor.value)) selectionAnchor.value = null
}

watch(() => gitStore.commits, syncSelectionWithLog)

const selectedPos = ref<{ x: number; y: number } | null>(null)

/**
 * 行内“定位点”坐标：服务器菜单在鼠标/焦点附近弹出。
 * 选中与展开已经解耦（单击只选，Enter/箭头展开），所以这里不再自动拉文件列表。
 */
function rememberPos(row: HTMLElement): void {
  const rect = row.getBoundingClientRect()
  selectedPos.value = { x: rect.left + 24, y: rect.top + 12 }
}

/** 展开某条提交并加载它的文件列表（失败不静默：不展开 + 提示） */
async function loadCommitFiles(hash: string): Promise<void> {
  const dir = projectStore.projectPath
  if (!dir || isExpanded(hash) || isLoadingFiles(hash)) return
  loadingHashes.value = [...loadingHashes.value, hash]
  expandedCommits.value = [...expandedCommits.value, hash]
  try {
    const files = await window.deployApi.getCommitFiles(dir, hash)
    commitFilesMap.value = { ...commitFilesMap.value, [hash]: files }
  } catch (error: any) {
    expandedCommits.value = expandedCommits.value.filter((h) => h !== hash)
    reportError('读取提交文件列表失败', error)
  } finally {
    loadingHashes.value = loadingHashes.value.filter((h) => h !== hash)
  }
}

/** 收起某条提交（文件列表缓存保留，再次展开秒开） */
function collapseCommit(hash: string): void {
  expandedCommits.value = expandedCommits.value.filter((h) => h !== hash)
}

/**
 * 单击 = 选中（与文件树/Git 变更同一套多选语义）：
 * - 无修饰：单选替换
 * - Ctrl/Cmd：切换
 * - Shift：区间（锚点到当前）
 * 展开**不再**由单击触发（多选时会不断拉长列表）——走展开箭头或 Enter。
 */
/**
 * 行右键菜单：多选后**鼠路用户必须有上传入口**（之前只能 Ctrl+X，选中三条后无路可走）。
 * 与其它两个视图一致：右键项作用于整个选区，未选中时先让它成为唯一选中。
 */
const rowMenu = ref<{ x: number; y: number; hash: string; items: ContextMenuItem[] } | null>(null)

function onCommitContextMenu(hash: string, e: MouseEvent) {
  e.preventDefault()
  e.stopPropagation()
  if (!isCommitSelected(hash)) applySelection(hash, 'replace')
  selectedPos.value = { x: e.clientX, y: e.clientY }
  const items: ContextMenuItem[] = [
    {
      label: '上传所选',
      icon: Wrench,
      shortcut: shortcutLabel('uploadSelection'),
      action: () => void deployCommitFiles()
    },
    {
      label: '上传到',
      icon: Server,
      shortcut: shortcutLabel('uploadTo'),
      action: () => openServerMenu(e.clientX, e.clientY)
    },
    { label: 'separator' },
    {
      label: isExpanded(hash) ? '收起该提交' : '展开该提交',
      icon: FolderOpen,
      action: () => void toggleCommit(hash)
    }
  ]
  rowMenu.value = { x: e.clientX, y: e.clientY, hash, items }
}

/** 点展开箭头后把焦点还给行：否则焦点卡在 button 上，方向键/空格全失效 */
function onToggleClick(hash: string, e: MouseEvent): void {
  void toggleCommit(hash)
  ;(e.currentTarget as HTMLElement | null)?.closest<HTMLElement>('.commit-item')?.focus()
}

function onCommitClick(hash: string, e: MouseEvent) {
  selectedPos.value = { x: e.clientX, y: e.clientY }
  const zone = (e.currentTarget as HTMLElement | null)?.closest<HTMLElement>('.log-view') ?? zoneEl.value
  applySelection(hash, resolveSelectionMode(e), zone)
}

const { serverMenu, openServerMenu, closeServerMenu } = useServerMenu((targetId) => deployCommitFiles(targetId))

useDeployHotkeys(
  () => selectedHashes.value.size > 0,
  () => !!serverMenu.value,
  () => deployCommitFiles(),
  () => {
    const pos = selectedPos.value || { x: 240, y: 160 }
    openServerMenu(pos.x, pos.y)
  }
)

async function toggleCommit(hash: string) {
  if (isExpanded(hash)) {
    collapseCommit(hash)
    return
  }
  await loadCommitFiles(hash)
}

/**
 * 提交时间显示：**近 30 天用相对时间**（更易扫读"多久以前"），更早的用绝对日期。
 * 精确时间始终可在悬浮提示里看到（模板 `:title`），不丢信息。
 */
function formatDate(dateStr: string): string {
  try {
    const d = new Date(dateStr)
    if (Number.isNaN(d.getTime())) return dateStr
    const diffMs = Date.now() - d.getTime()
    const diffM = Math.floor(diffMs / 60000)
    if (diffM < 1) return '刚刚'
    const diffH = Math.floor(diffM / 60)
    if (diffH < 1) return `${diffM}分钟前`
    const diffD = Math.floor(diffH / 24)
    if (diffD < 1) return `${diffH}小时前`
    if (diffD <= 30) return `${diffD}天前`
    return formatExact(d)
  } catch { return dateStr }
}

/** 精确时间（悬浮提示用）：`YYYY-MM-DD HH:mm` */
function formatExact(d: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 悬浮提示：精确时间（相对时间只表达"多久以前"，具体时刻仍需可见） */
function exactTitle(dateStr: string): string {
  try {
    const d = new Date(dateStr)
    return Number.isNaN(d.getTime()) ? dateStr : formatExact(d)
  } catch {
    return dateStr
  }
}

/** 详情头部提示：上传用的是**当前工作区**内容，不是该提交的快照 */
const UPLOAD_SCOPE_HINT = '上传的是这些路径在当前工作区的内容，不是该提交的快照'

/** 该提交里已删除（D）的文件数：它们没有本地内容，会被过滤掉，必须在界面上说出来 */
function deletedCount(hash: string): number {
  return filesOf(hash).filter((f) => f.status === 'D').length
}

/** 选区文案：无选区不显示“已选 0 条”（避免噪音与抖动） */
const selectionText = computed(() => {
  const n = selectedHashes.value.size
  return n > 0 ? `已选 ${n} 条提交` : ''
})

/**
 * 上传所选提交的文件（**并集去重**）。
 *
 * 多个提交常改同一批文件：不去重就会重复上传同一路径（白花时间，且远端日志像被刷屏）。
 * `D`（已删除）没有本地内容，不参与上传。
 */
/**
 * @param onlyHash 只传这一条提交（详情里的「全部上传」按钮用）。
 *   不传时才是“上传当前选区” —— 两者不能混：点某条提交的按钮却上传所有选中提交，
 *   会超出用户在这一行的预期（红线：动作范围小于等于用户的显式指向）。
 */
async function deployCommitFiles(targetId?: string, onlyHash?: string) {
  const dir = projectStore.projectPath
  const hashes = onlyHash ? [onlyHash] : [...selectedHashes.value]
  if (!dir || hashes.length === 0) return

  // 先把每条提交的文件集拿到手：「任一选中提交删除了某个路径」时，这条路径不应被
  // 另一条提交的 M 重新加回上传清单（工作区里它可能已不存在，预览只会报 missing）。
  const filesByHash = new Map<string, Array<{ path: string; status: string }>>()
  const deletedKeys = new Set<string>()
  for (const hash of hashes) {
    let files = filesOf(hash)
    if (files.length === 0) {
      try {
        files = await window.deployApi.getCommitFiles(dir, hash)
      } catch (error: any) {
        reportError('读取提交文件列表失败', error)
        continue
      }
    }
    filesByHash.set(hash, files)
    for (const file of files) {
      if (file.status === 'D') deletedKeys.add(pathKey(`${dir}/${file.path}`))
    }
  }

  const seen = new Set<string>()
  const allPaths: string[] = []
  for (const hash of hashes) {
    const files = filesByHash.get(hash) ?? []
    for (const file of files) {
      if (file.status === 'D') continue
      // 去重键：**Windows 才忽略大小写**（POSIX 上仅大小写不同的两个文件是不同文件，
      // 无条件 toLowerCase 会把它们当成重复而漏传）
      const key = pathKey(`${dir}/${file.path}`)
      if (deletedKeys.has(key)) continue
      if (seen.has(key)) continue
      seen.add(key)
      allPaths.push(dir.replace(/\\/g, '/') + '/' + file.path.replace(/\\/g, '/'))
    }
  }

  if (allPaths.length === 0) {
    toastError(hashes.length > 1 ? '所选提交没有可上传的文件变更' : '该提交没有可上传的文件变更')
    return
  }
  // 确认弹窗要能回答“这些文件从哪来”（多选后尤其需要）
  deployStore.setConfirmCommitSource({ commits: hashes.length, files: allPaths.length })
  try { await deployStore.previewDeploy(allPaths, dir, targetId) } catch (e: any) {
    deployStore.setConfirmCommitSource(null)
    reportError('上传失败', e)
  }
}

</script>

<template>
  <div ref="zoneEl" class="log-view" data-focus-zone tabindex="0" @keydown="onContentKeydown" @focusin="onContentFocus">
    <ViewHeader title="Git 提交历史">
      <template #meta>
        <!-- 这是"已加载条数"（分页加载），不是总数：明确写出来，避免读成"共 N 条" -->
        <span class="result-count" v-if="gitStore.commits.length">已加载 {{ gitStore.commits.length }} 条</span>
        <!-- 刷新时间：回答"这批提交是什么时候的"；失败刷新不会把旧列表标成刚刚 -->
        <RefreshStamp :at="gitStore.logUpdatedAt" :hint="refreshHint" />
        <!-- 单选结果占"剩余宽度"并右对齐：出现/消失不移动左侧计数与右侧按钮 -->
        <!-- 多选提示：告诉用户“这些提交的文件会并集去重后上传”（鼠标与键盘都能多选） -->
        <span
          class="selection-meta"
          :title="selectionText ? 'Ctrl+X 上传所选提交的文件（同一路径只传一次）；Ctrl / Shift 可多选' : ''"
        >{{ selectionText }}</span>
      </template>
      <template #actions>
        <IconButton class="refresh-btn" size="sm" tabindex="-1" label="刷新提交历史" title="刷新" @click="refresh">
          <RefreshCw :size="14" />
        </IconButton>
      </template>
    </ViewHeader>
    <div class="filter-bar">
      <div class="filter-item">
        <label for="log-branch">分支</label>
        <select id="log-branch" tabindex="-1" v-model="localBranchFilter" @change="applyFilter">
          <option value="">当前</option>
          <option value="__all__">全部</option>
          <option v-for="b in branchOptions" :key="b.ref" :value="b.ref">{{ b.name }}{{ b.isRemote ? ' ☁️' : '' }}</option>
        </select>
      </div>
      <div class="filter-item">
        <label for="log-author">提交者</label>
        <select id="log-author" tabindex="-1" v-model="localAuthorFilter" @change="applyFilter">
          <option value="">全部</option>
          <option v-for="a in authorOptions" :key="a.value" :value="a.value">{{ a.label }}</option>
        </select>
      </div>
    </div>
    <div class="log-list">
      <!-- role="tree"：只包提交行（加载中/空态/加载更多留在树外，不当成 treeitem） -->
      <div class="commit-list" role="tree" aria-label="提交历史" aria-multiselectable="true">
        <!-- role="none"：这层只是 v-for 容器，包着 treeitem + group；从无障碍树里摘掉它，
             让两行级语义直属于上面的 tree -->
        <div v-for="commit in gitStore.commits" :key="commit.hash" role="none">
          <div
            class="commit-item"
            tabindex="-1"
            role="treeitem"
            :data-hash="commit.hash"
            :aria-selected="isCommitSelected(commit.hash)"
            :aria-expanded="isExpanded(commit.hash)"
            :class="{ expanded: isExpanded(commit.hash), selected: isCommitSelected(commit.hash) }"
            @click="onCommitClick(commit.hash, $event)"
            @dblclick="toggleCommit(commit.hash)"
            @contextmenu="onCommitContextMenu(commit.hash, $event)"
          >
            <!-- 展开只走这里（或 Enter）：单击行只选不展开，否则多选时列表会不断拉长。
                 用真正的 <button aria-expanded>：与文件树的展开箭头同一语义与无障碍表现。 -->
            <button
              class="expand-icon"
              type="button"
              :aria-label="isExpanded(commit.hash) ? '收起该提交的文件' : '展开该提交的文件'"
              :aria-expanded="isExpanded(commit.hash)"
              :title="isExpanded(commit.hash) ? '收起该提交的文件（Enter）' : '展开该提交的文件（Enter）'"
              tabindex="-1"
              @click.stop="onToggleClick(commit.hash, $event)"
            >
              <component :is="isExpanded(commit.hash) ? ChevronDown : ChevronRight" :size="14" />
            </button>
            <GitCommit :size="14" class="commit-icon" />
            <div class="commit-main">
              <div class="commit-top">
                <span class="commit-message">{{ commit.message }}</span>
              </div>
              <div class="commit-meta">
                <span class="commit-hash">{{ commit.hash }}</span>
                <span class="commit-author" :title="commit.email">{{ commit.author }}</span>
                <span v-if="commit.date" class="commit-date" :title="exactTitle(commit.date)">{{ formatDate(commit.date) }}</span>
              </div>
            </div>
          </div>

          <!-- 变更文件列表（role=group：展开层的语义，与 treeitem 的 aria-expanded 对应） -->
          <div v-if="isExpanded(commit.hash)" class="commit-detail" role="group">
            <div v-if="isLoadingFiles(commit.hash)" class="detail-loading">加载中...</div>
            <div v-else-if="filesOf(commit.hash).length === 0" class="detail-empty">无文件变更</div>
            <template v-else>
              <div class="detail-actions">
                <button
                  class="deploy-commit-btn"
                  tabindex="-1"
                  :title="UPLOAD_SCOPE_HINT"
                  @click.stop="deployCommitFiles(undefined, commit.hash)"
                >
                  <Wrench :size="12" /> 全部上传
                </button>
                <!-- 上传范围的说明只在按钮的 title 里：常驻文字占位且与按钮重复。
                     不改变上传行为（仍是“当前工作区内容”，非该提交快照）。 -->
                <!-- 贴在行尾：出现/消失不移动左侧按钮与旁注。
                     announce=false：这段每次展开都重新渲染，挂 role 会反复播报 -->
                <InlineNote
                  v-if="deletedCount(commit.hash) > 0"
                  tone="warning"
                  size="sm"
                  :announce="false"
                  :text="`${deletedCount(commit.hash)} 个已删除文件不会被上传`"
                  class="detail-deleted-note"
                />
              </div>
              <div
                v-for="f in filesOf(commit.hash)"
                :key="f.path"
                class="detail-file"
                :class="{ 'is-deleted': f.status === 'D' }"
              >
                <StatusBadge class="detail-status" :status="f.status" :width="18" />
                <File :size="12" class="detail-icon" />
                <!-- 重命名/复制：显示「旧路径 → 新路径」，相似度进悬浮提示 -->
                <span
                  class="detail-path"
                  :title="f.oldPath ? `${f.oldPath} → ${f.path}${f.score !== undefined ? `（相似度 ${f.score}%）` : ''}` : f.path"
                >
                  <template v-if="f.oldPath"><span class="detail-old-path">{{ f.oldPath }}</span> → </template>{{ f.path }}
                </span>
                <!-- 列表里照常列着，但上传时会被过滤掉：必须就地标出来 -->
                <span v-if="f.status === 'D'" class="detail-deleted">本地已删除，不会上传</span>
              </div>
            </template>
          </div>
        </div>
      </div>
      <div v-if="gitStore.isLoading" class="loading">加载中...</div>
      <EmptyState v-if="!gitStore.isLoading && gitStore.commits.length === 0" :text="emptyText" size="page" />
      <div v-if="!gitStore.isLoading && gitStore.commits.length > 0" class="load-more-row">
        <!-- 已取完时不再显示「加载更多」：按钮点了也不会有变化，留着会让人以为还有更多 -->
        <span class="loaded-count">
          已加载 {{ gitStore.commits.length }} 条{{ gitStore.logExhausted ? '（已全部加载）' : '' }}
        </span>
        <button v-if="!gitStore.logExhausted" class="load-more-btn" tabindex="-1" @click="loadMore">加载更多</button>
      </div>
    </div>

    <!-- 提交行右键菜单：多选后**鼠标用户的上传入口**（只写不渲染等于没有） -->
    <ContextMenu
      v-if="rowMenu"
      :x="rowMenu.x"
      :y="rowMenu.y"
      :items="rowMenu.items"
      @close="rowMenu = null"
    />
    <ServerTargetMenu :menu="serverMenu" @close="closeServerMenu" />
  </div>
</template>

<style scoped>
/* 焦点容器本身不画外框：焦点交给首条提交 */
.log-view:focus-visible { outline: none; }
.log-view { display: flex; flex-direction: column; height: 100%; }
.result-count { color: var(--fg2); }
/* 单选结果占"剩余宽度"并右对齐：出现/消失不推动左侧计数与右侧刷新按钮 */
.selection-meta {
  flex: 1;
  min-width: 0;
  margin-left: 12px;
  text-align: right;
  font-size: 11px;
  color: var(--fg2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* 视觉由 IconButton 提供；.refresh-btn 仅作钩子 */
.filter-bar { display: flex; gap: 16px; padding: 8px 12px; background: var(--bg3); border-bottom: 1px solid var(--border); }
.filter-item { display: flex; align-items: center; gap: 4px; }
.filter-item:hover { background: var(--bg3); color: var(--fg); }
.filter-item label { font-size: 11px; color: var(--fg2); }
.filter-item select { font-size: 12px; text-overflow: ellipsis; }
/* 固定宽度 + 截断：选项文案变化（☁️ 标记 / 多远程前缀 / 失效占位）不得挤动相邻筛选（铁律 8） */
#log-branch { width: 176px; }
#log-author { width: 140px; }

.log-list { flex: 1; overflow-y: auto; }
.commit-item { display: flex; align-items: flex-start; gap: 8px; padding: 8px 12px; cursor: pointer; border-bottom: 1px solid var(--bg3); }
.commit-item:hover { background: var(--bg2); }
.commit-item:active { background: var(--bg4); }
.commit-item.expanded { background: var(--bg2); }
/* 选中 = 蓝色底色；焦点 = 上下边框（可与选中叠加） */
.commit-item.selected { background: var(--row-selected-bg); color: var(--row-selected-fg); }
/* 选中提交悬停不改底色（同 TreeRow：亮色会掉对比度） */
/*
 * 焦点：左侧 2px 强调竖条 + 上下 1px 内边。
 * 原来只有上下 1px：挨着表头/分隔线时读起来像“边框”而不是“当前行”，
 * 两行连选时更分不出哪一行是焦点（评审实测就是这个现象）。
 */
.commit-item:focus {
  outline: none;
  box-shadow: inset 2px 0 0 var(--accent-text), inset 0 1px 0 var(--fg2), inset 0 -1px 0 var(--fg2);
}
/* 选中行也保留焦点提示（与列表行一致）：边用当前行文字色，在实色底上可见 */
.commit-item.selected:focus {
  box-shadow: inset 2px 0 0 var(--row-selected-fg), inset 0 1px 0 var(--row-selected-fg), inset 0 -1px 0 var(--row-selected-fg);
}
/* 展开箭头现在是可点控件（单击行的展开已剥离到这里）：命中区必须≥20×20，
   与文件树的 .ftn-expand 保持同一尺寸语言 */
.expand-icon { width: 20px; height: 20px; display: flex; align-items: center; justify-content: center; color: var(--fg2); flex-shrink: 0; margin: 0; cursor: pointer; border-radius: 4px; background: transparent; border: none; padding: 0; }
.expand-icon:hover { color: var(--fg); }
.commit-icon { margin: 4px; color: var(--fg2); flex-shrink: 0; }
.commit-main { flex: 1; min-width: 0; }
.commit-top { margin: 4px; }
.commit-message { font-size: 13px; color: var(--fg); font-weight: 500; }
.commit-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.commit-hash { font-family: 'Cascadia Code','Fira Code',Consolas,monospace; font-size: 11px; color: var(--yellow-text); }
/* 作者用 --accent-text（蓝色系但更暗/更亮）：--blue 在浅色主题的过渡底与遮罩下会掉到 4.5 以下 */
.commit-author { font-size: 11px; color: var(--accent-text); }
.commit-date { font-size: 11px; color: var(--fg2); }
/* 仅深色主题（实色选中底）反白；浅色主题浅蓝底上保留语义色 */
.theme-dark .commit-item.selected .commit-message,
.theme-dark .commit-item.selected .commit-hash,
.theme-dark .commit-item.selected .commit-author,
.theme-dark .commit-item.selected .commit-date,
.theme-dark .commit-item.selected .expand-icon,
.theme-dark .commit-item.selected .commit-icon { color: var(--on-accent); }
.commit-detail { padding: 4px 0 8px 48px; border-bottom: 1px solid var(--bg3); background: var(--bg); }
/* 一行内：按钮、上传范围旁注、已删除文件计数（计数贴行尾，出现不推左边的按钮/旁注） */
.detail-actions { display: flex; align-items: center; gap: 8px; padding: 4px 0; }

/* 壳是 InlineNote（tone=warning）：字号/图标/语义色由它提供，这里只管贴行尾 */
.detail-deleted-note { margin-left: auto; white-space: nowrap; }
.deploy-commit-btn { display: flex; align-items: center; gap: 4px; padding: 4px 12px; background: var(--accent); color: var(--on-accent); border-radius: 4px; font-size: 11px; }
.deploy-commit-btn:hover { background: var(--accent2); }
.detail-loading, .detail-empty { font-size: 11px; color: var(--fg2); padding: 4px 0; }
.detail-file { display: flex; align-items: center; gap: 4px; padding: 4px 0; font-size: 12px; color: var(--fg); }
.detail-status { width: 18px; text-align: center; font-size: 11px; font-weight: bold; flex-shrink: 0; }
.detail-icon { color: var(--fg2); flex-shrink: 0; }
.detail-path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* 已删除文件：与变更树同一种表达（删除线）+ 行尾一句人话 */
.detail-file.is-deleted .detail-path { color: var(--fg2); text-decoration: line-through; }
.detail-deleted { font-size: 11px; color: var(--red-text); white-space: nowrap; margin-left: 8px; flex-shrink: 0; }
/* 重命名/复制的旧路径淡显（新路径才是上传目标） */
.detail-old-path { color: var(--fg2); }
.loading { padding: 24px; text-align: center; color: var(--fg2); }
.load-more-row { display: flex; align-items: center; justify-content: center; gap: 12px; padding: 12px; }
.loaded-count { font-size: 11px; color: var(--fg2); }
.load-more-btn { padding: 4px 16px; background: var(--bg4); color: var(--fg); border: 1px solid var(--border2); border-radius: 4px; font-size: 12px; }
.load-more-btn:hover { background: var(--bg5); color: var(--fg3); }
</style>
