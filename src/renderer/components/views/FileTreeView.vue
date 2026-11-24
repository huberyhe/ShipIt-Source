<script setup lang="ts">
import { computed, nextTick, ref, onMounted, onUnmounted, watch } from 'vue'
import { useUiStore } from '../../stores/ui'
import { useFilesStore } from '../../stores/files'
import type { FileEntry } from '../../stores/files'
import { ChevronsUpDown, ChevronsDownUp, RefreshCw } from 'lucide-vue-next'
import { reportError } from '../../utils/report-error'
import { useDeployStore } from '../../stores/deploy'
import { useSelectionDeploy } from '../../composables/useSelectionDeploy'
import { useProjectStore } from '../../stores/project'
import FileTreeNode from '../filetree/FileTreeNode.vue'
import EmptyState from '../common/EmptyState.vue'
import ViewHeader from '../common/ViewHeader.vue'
import IconButton from '../common/IconButton.vue'
import RefreshStamp from '../common/RefreshStamp.vue'
import ContextMenu from '../common/ContextMenu.vue'
import ServerTargetMenu from '../common/ServerTargetMenu.vue'
import { useDeployHotkeys } from '../../composables/useDeployHotkeys'
import { isEscapeKey, isSelectAllKey, parentRowOf, rowPaths, visibleRows } from '../../utils/tree-keyboard'
import { isOnRow, leaveZoneBackward, tabIntoZoneControls } from '../../utils/focus-zone'
import { toastError } from '../../utils/toast'
import { nameKey, pathKey, relativeSegments } from '../../utils/reveal-path'
import { shouldCollapseOnSpace } from '../../utils/selection'
import { useServerMenu } from '../../composables/useServerMenu'
import { useContentKeyFallback } from '../../composables/useContentKeyFallback'

const filesStore = useFilesStore()
const uiStore = useUiStore()

/** 选区规模发布给 uiStore（菜单栏读它判断“上传所选”是否可用，不再用 DOM 探针） */
watch(
  () => filesStore.deploySelection.length,
  (count) => uiStore.setSelectionCount(count),
  { immediate: true }
)
const deployStore = useDeployStore()
const projectStore = useProjectStore()
const expandAllFlag = ref(false)
const collapseAllCounter = ref(0)

/**
 * 内容区键盘：**全部在容器上处理**（事件冒泡上来）。
 *
 * 之前把按键绑在每一行上，行是 tabindex=-1、焦点靠代码转移，
 * 一旦焦点没落在行上（Shift+Tab 回容器、鼠标点空白等）按键就"失效"。
 * 现在统一按 event.target 找当前行，行/容器两种起点都能工作。
 */

/** 区内外切换：从行回到容器时停在容器上，否则 Shift+Tab 会被推回首行、出不去 */
/** 上次聚焦的行（Tab 离开后回来时恢复，而不是每次都回到第一行） */
let lastRowPath = ''
const zoneEl = ref<HTMLElement | null>(null)
// 焦点不在内容区时（刚打开项目/点过工具条）按空格也能选中
useContentKeyFallback(zoneEl, '.ftn-row')

function onContentFocus(event: FocusEvent): void {
  const zone = event.currentTarget as HTMLElement
  const targetRow = (event.target as HTMLElement).closest?.<HTMLElement>('.ftn-row')
  if (event.target !== zone) {
    // 焦点落在某一行：记住它
    if (targetRow?.dataset.path) lastRowPath = targetRow.dataset.path
    return
  }
  const from = event.relatedTarget as Node | null
  if (from && zone.contains(from)) return   // 从区内 Shift+Tab 回来：停在容器，允许继续退出
  const rows = Array.from(zone.querySelectorAll<HTMLElement>('.ftn-row'))
  const remembered = lastRowPath ? rows.find((row) => row.dataset.path === lastRowPath) : null
  const target = remembered ?? rows[0]
  if (!target) return
  // 只移焦点，不改选区（选中由空格/回车/点击完成，与「蓝底=选中、边框=焦点」对应）
  target.focus()
}

function onContentKeydown(event: KeyboardEvent): void {
  // 原生控件上的按键交给控件自己（下拉改值、按钮激活），内容区不接管
  if (event.key === 'Tab' && event.shiftKey) {
    // 区内第一个控件 Shift+Tab：跳过「不可见的容器停靠点」直接出区（与正向对称）
    if (leaveZoneBackward(event.currentTarget as HTMLElement)) {
      event.preventDefault()
      return
    }
  }
  if ((event.target as HTMLElement).closest?.('button, select, input, textarea, a[href], [contenteditable="true"]')) return

  // 行不在 Tab 序列里：Tab 与 Shift+Tab 都要从「表头/筛选控件」这一侧进出，
  // 否则一个方向进表头、另一个方向直接出区（路径不一致）
  const zoneElNow = event.currentTarget as HTMLElement
  if (event.key === 'Tab' && !event.shiftKey && isOnRow(zoneElNow) && tabIntoZoneControls(zoneElNow)) {
    event.preventDefault()
    return
  }

  const zone = event.currentTarget as HTMLElement
  const rows = visibleRows(zone, '.ftn-row')
  if (rows.length === 0) return
  const row = (event.target as HTMLElement).closest<HTMLElement>('.ftn-row')
  const index = row ? rows.indexOf(row) : -1
  const path = row?.dataset.path ?? ''

  /** 方向键只移动焦点；选区必须由空格/回车/鼠标点击显式改变 */
  const focusAt = (next: number): void => {
    rows[next]?.focus()
  }
  const expandButton = (el: HTMLElement | null): HTMLElement | null =>
    el?.querySelector<HTMLElement>('.ftn-expand') ?? null

  // Alt+Enter：只上传焦点所在行（与行内「快速上传」按钮**同一实现**，不复制收集逻辑；
  // 作用于本行，与 Ctrl+X 的选区语义区分开）。按钮是 tabindex=-1，鼠标/键盘都能到它。
  if (event.altKey && event.key === 'Enter') {
    if (index < 0) return
    event.preventDefault()
    row?.querySelector<HTMLButtonElement>('.ftn-deploy-btn')?.click()
    return
  }

  if (isSelectAllKey(event)) {
    event.preventDefault()
    filesStore.selectDeployPaths(rowPaths(rows))
    return
  }
  if (isEscapeKey(event)) {
    event.preventDefault()
    filesStore.clearSelection()
    return
  }

  switch (event.key) {
    case ' ':
    case 'Spacebar':
      event.preventDefault()
      if (index < 0) { focusAt(0); return }
      // 空格：选中当前行；**已经是唯一选中项时再按一次 = 取消选中**。
      // Ctrl/Cmd+空格 仍是多选切换（Windows 输入法占用时由主进程抢注转发）。
      const selectedPaths = filesStore.deploySelection.map((item) => item.path)
      if (!event.ctrlKey && !event.metaKey && shouldCollapseOnSpace(selectedPaths, path)) {
        filesStore.clearSelection()
        return
      }
      filesStore.selectDeployPath(path, event.ctrlKey || event.metaKey ? 'toggle' : 'replace')
      return
    case 'Enter':
      event.preventDefault()
      if (index < 0) { focusAt(0); return }
      if (event.ctrlKey || event.metaKey) {
        filesStore.selectDeployPath(path, 'toggle')
        return
      }
      if (expandButton(row)) {
        event.stopPropagation()
        ;(expandButton(row) as HTMLElement).click()
      } else {
        filesStore.selectDeployPath(path)
      }
      return
    case 'ArrowDown':
      event.preventDefault()
      focusAt(index < 0 ? 0 : index + 1)
      return
    case 'ArrowUp':
      event.preventDefault()
      focusAt(index < 0 ? rows.length - 1 : index - 1)
      return
    case 'ArrowRight': {
      event.preventDefault()
      const btn = expandButton(row)
      const expanded = row?.getAttribute('aria-expanded') === 'true'
      if (btn && !expanded) btn.click()
      else focusAt(index + 1)
      return
    }
    case 'ArrowLeft': {
      event.preventDefault()
      const btn = expandButton(row)
      const expanded = row?.getAttribute('aria-expanded') === 'true'
      if (btn && expanded) {
        btn.click()
        return
      }
      // 回父目录：只移焦点
      parentRowOf(rows, index)?.focus()
      return
    }
    default:
      return
  }
}

// 选中项上传（Ctrl+X / 右键「快速上传」/ 服务器菜单共用）
const { deploySelection } = useSelectionDeploy()

// 服务器选择菜单（Ctrl+Shift+X 唤起 / 右键「上传到」，数字键或鼠标选择）
const { serverMenu, openServerMenu, closeServerMenu } = useServerMenu((targetId) => {
  void deploySelection(targetId)
})

useDeployHotkeys(
  () => filesStore.deploySelection.length > 0,
  () => !!serverMenu.value,
  () => { void deploySelection() },
  () => {
    const pos = filesStore.selectedDeployPos || { x: 240, y: 160 }
    openServerMenu(pos.x, pos.y)
  }
)

function handleExpandAll() { expandAllFlag.value = true }
  function handleCollapseAll() {
    // 全部收起要连 store 里的展开态一起清，否则刷新后又会一个个展开回来
    filesStore.clearExpandedDirs()
    expandAllFlag.value = false
    collapseAllCounter.value++
  }

/** 刷新中：只管按钮禁用态，不改表头文案（避免文字长短变化引来额外视觉跳动） */
const isRefreshing = ref(false)
/**
 * 刷新序号：参与行 key，强制节点重建。
 *
 * 不加它时 Vue 会按 path 复用旧节点 —— 根级目录"看着还展开着"，但里面还是上一次
 * `expandDirectory` 拿到的旧列表（上层新/下层陈旧的假一致）。宁可收起展开态，不要错的数据。
 */
const refreshSeq = ref(0)

/** 表头提示：时间的含义是「上次真正拉取数据的时刻」（快照时刻存在 store 里） */
const refreshHint = '切回本窗口会自动刷新，也可按 F5 或点右上角刷新'

/**
 * 重新加载根目录。
 *
 * 能保住什么：选区（在 store 里，按路径保存）、**已展开的目录**（展开态也在 store 里，
 * 节点重建后自己重新拉子项）、焦点（原来在哪一行就回到哪一行）。
 * 仍然重建节点（refreshSeq）：复用旧节点会留下“上层已刷新、下层是旧列表”的假一致。
 * 重刷后“旧快照里的文件已不存在”时，选区仍按原路径保留（与切视图回来时一致），不做静默清除。
 */
async function refresh(): Promise<void> {
  const root = projectStore.projectPath
  if (!root || isRefreshing.value) return
  // 焦点原来在某一行上：重建后把焦点还回去（否则 F5 一下键盘焦点就掉到 body）
  const focusedPath = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.ftn-row')?.dataset.path
  // 点右上角刷新走的是这条路径（F5 由 App.vue 统一发反馈）：两边都要让状态栏
  // 显示“正在刷新”，否则同一动作在两种入口下表现不一致。
  uiStore.markRefreshing()
  isRefreshing.value = true
  try {
    await filesStore.loadFileTree(root)
    refreshSeq.value++
    // 时刻由 store 在数据落到 state 时记录（表头的时间必须对应屏幕上这批数据）
    if (focusedPath) {
      await nextTick()
      // 用 dataset 逐个比，不拼选择器（路径里有反斜杠/冒号，转义容易出错）
      const still = Array.from(zoneEl.value?.querySelectorAll<HTMLElement>('.ftn-row') ?? [])
        .find((row) => row.dataset.path === focusedPath)
      // 已经不在了（文件被删/改名）就把焦点交给容器，由它恢复到最近一行
      const next = still ?? zoneEl.value
      next?.focus()
    }
  } catch (error) {
    // 失败必须可见（不许空 catch）：旧树保持原样，时间戳停在上一批
    reportError('刷新文件树失败', error)
  } finally {
    isRefreshing.value = false
  }
  // 刷新完毕后才消费「定位」请求：重建过的行节点（refreshSeq）会让先前的焦点/选中落空
  await consumeRevealRequest()
}

/** 按路径找行：分隔符/大小写差异不影响命中（路径可能来自别的入口） */
function findRowByPath(targetPath: string): HTMLElement | null {
  const wanted = pathKey(targetPath)
  if (!wanted) return null
  const rows = zoneEl.value?.querySelectorAll<HTMLElement>('.ftn-row') ?? []
  for (const row of Array.from(rows)) {
    if (pathKey(row.dataset.path ?? '') === wanted) return row
  }
  return null
}

/**
 * 定位到某个文件（上传日志的文件行点击后由 store 排队，本视图消费）。
 *
 * 为什么要逐级 `expandDirectory` 再置展开态：树的子项是懒加载的，父目录没拉过子项时
 * 即使置了展开态也渲染不出这一行。顺序与行内展开一致（先拉子项、再置展开），
 * 所以不会出现「展开了但空」，而且展开态存在 store 里，切视图/F5 后依然保持。
 */
async function revealPath(targetPath: string): Promise<void> {
  const root = projectStore.projectPath
  if (!root) return
  // 项目根本身不是一行：滚到顶部并聚焦**首行**。
  // 不能只 focus 容器：onContentFocus 会把它转给“上次记住的行”，看起来像跳错了地方。
  if (pathKey(targetPath) === pathKey(root)) {
    await nextTick()
    const list = zoneEl.value?.querySelector<HTMLElement>('.file-list')
    if (list) list.scrollTop = 0
    zoneEl.value?.querySelector<HTMLElement>('.ftn-row')?.focus()
    return
  }
  /**
   * **按树实际子项逐级下钻**，不拼路径字符串。
   *
   * 外部来源（Git 变更 / 上传日志）只能给出相对路径，而树里行路径来自 `path.join`，
   * 两者在分隔符、大小写、甚至 8.3 短名上都可能不一致 —— 精确比字符串就会“明明有却找不到”。
   * 这里改用**名字（basename）**逐层匹配当前层的真实子项，并直接拿命中项自己的 path 去展开，
   * 天然与屏幕上渲染的行一致。
   *
   * 中途断了（目录被忽略 / 已删除）：停在**已命中的最深层**，定位到那里，而不是报错。
   */
  let entries: Array<{ name: string; path: string; isDirectory: boolean }> = filesStore.fileTree?.children ?? []
  let resolved = ''
  for (const segment of relativeSegments(root, targetPath)) {
    // 名字比较按项目形态归一（Windows 忽略大小写）：git 与 readdir 的大小写可能不同
    const key = nameKey(segment, root)
    const hit = entries.find((entry) => nameKey(entry.name, root) === key)
    if (!hit) break
    resolved = hit.path
    if (!hit.isDirectory) break
    await filesStore.expandDirectory(hit.path)
    filesStore.setDirExpanded(hit.path, true)
    await nextTick()
    entries = filesStore.getDirChildren(hit.path) ?? []
  }
  // 文案带上目标名：只说“没有这个位置”用户不知道是哪一个没找到
  if (!resolved) {
    toastError('无法在文件树中定位，文件不存在')
    return
  }
  await nextTick()
  const row = findRowByPath(resolved)
  if (!row) {
    toastError('无法在文件树中定位，文件不存在')
    return
  }
  row.scrollIntoView({ block: 'center' })
  /**
   * 落点与**鼠标单击该行完全一致**：聚焦 + 选中（替换选区）。
   *
   * 先自造过“虚线框”，也试过只聚焦不选中 —— 都会多出一种“当前行”语义，
   * 用户还得区分“这个蓝底能不能 Ctrl+X”。现在统一走点击那条路径，只有一种含义。
   * 选中用 `row.dataset.path`（命中项自己的路径），不做路径字符串拼接。
   */
  row.focus()
  const actual = row.dataset.path
  if (actual) filesStore.selectDeployPath(actual)
}

/** 消费一次待定位请求（取走即清空，重复调用不会重放） */
async function consumeRevealRequest(): Promise<void> {
  const request = filesStore.takeRevealRequest()
  if (!request) return
  await revealPath(request.path)
}

// 本视图已挂载时点击日志文件：不必等下一次刷新，立即定位
watch(
  () => filesStore.pendingReveal,
  (request) => { if (request) void consumeRevealRequest() }
)

// F5 由 App.vue 统一处理并派发（铁律 5），只有当前挂载的视图响应
function onRefreshView(): void {
  void refresh()
}

/**
 * 窗口重新获得焦点（用户从 IDE / 资源管理器改完文件切回来）时刷新一次。
 *
 * 为什么只做聚焦刷新、不做轮询：目录树每展开一层都是一次 readdir，轮询纯属白烧 IO；
 * 而真正需要看到新文件的时刻，几乎都是"我刚在外面改完切回来"。
 * 这样三视图的新鲜度策略一致：Git 变更 / 提交历史是 60s 轮询 + 聚焦刷新，文件树是聚焦刷新。
 * 表头的「刚刚刷新 / N分钟前刷新」因此有了确切含义：上次真正拉取数据的时刻。
 */
function onWindowFocus(): void {
  // 只有本窗口真的拿到焦点才刷（焦点可能落到别的窗口上，此时不该动树）
  if (!document.hasFocus()) return
  void refresh()
}

// Ctrl+Shift++ / Ctrl+Shift+- 与 F5 均回 App 统一派发（只有当前挂载的视图会收到）
onMounted(() => {
  window.addEventListener('tree-expand-all', handleExpandAll)
  window.addEventListener('tree-collapse-all', handleCollapseAll)
  window.addEventListener('refresh-view', onRefreshView)
  window.addEventListener('focus', onWindowFocus)
  // 视图切换（Ctrl+1/2/3）会重建组件，展开态本来就已释放；
  // 既然要重建，就顺手拉一次根目录（单层 readdir，很便宜）——否则"回到本视图"看到的
  // 仍是项目打开那一刻的旧列表，而树又没有任何自动刷新。
  void refresh()
})
onUnmounted(() => {
  // 展开态**跨视图保留**（切走再回来应该还是原样）；
  // 但不能“回来时再动态展开”：子项缓存（filesStore.dirChildren）保证首帧就是展开后的样子。
  window.removeEventListener('tree-expand-all', handleExpandAll)
  window.removeEventListener('tree-collapse-all', handleCollapseAll)
  window.removeEventListener('refresh-view', onRefreshView)
  window.removeEventListener('focus', onWindowFocus)
})

const rootChildren = computed(() => filesStore.fileTree?.children || [])

// 统计已加载的目录数与文件数（说明只统计已加载部分）
const loadedDirs = computed(() => countDirs(rootChildren.value))
const loadedFiles = computed(() => countFiles(rootChildren.value))

function countDirs(entries: any[]): number {
  let n = 0
  for (const e of entries) { if (e.isDirectory) { n++; if (e.children) n += countDirs(e.children) } }
  return n
}
function countFiles(entries: any[]): number {
  let n = 0
  for (const e of entries) { if (!e.isDirectory) n++; else if (e.children) n += countFiles(e.children) }
  return n
}

/**
 * 选区规模（P0-2）：按 Ctrl+X 之前就能看出"要发几个"。
 * 只数顶层选中项里的目录个数，**不递归统计目录下的文件数**（会把 UI 卡在几万个文件的遍历上）；
 * "含目录"本身就是提示：选目录会带出整个目录里的文件。
 */
const selectionText = computed(() => {
  const total = filesStore.deploySelection.length
  if (total === 0) return ''
  const dirs = filesStore.deploySelection.filter((item) => item.isDirectory).length
  return dirs > 0 ? `已选 ${total} 项（含 ${dirs} 个目录）` : `已选 ${total} 项`
})
</script>

<template>
  <!-- 鼠标点击也撤掉落点标记：否则点完别处后旧虚线框会一直挂着 -->
  <div ref="zoneEl" class="filetree-view" data-focus-zone tabindex="0"
    @keydown="onContentKeydown" @focusin="onContentFocus">
    <ViewHeader title="文件树">
      <template #meta>
        <span class="file-count" v-if="filesStore.fileTree" :title="`已加载 ${loadedFiles} 个文件、${loadedDirs} 个目录`">{{ loadedFiles }} 文件 · {{ loadedDirs }} 目录</span>
        <!-- 快照时间：回答"这批是什么时候的"；宽度用等宽数字稳定，右侧用 flex 位置固定（出现/消失不推邻元素） -->
        <RefreshStamp :at="filesStore.treeUpdatedAt" :hint="refreshHint" />
        <span class="selection-meta" :title="selectionText ? 'Ctrl+X / 右键「快速上传」上传的是这些选中项' : ''">{{ selectionText }}</span>
      </template>
      <template #actions>
        <IconButton
          class="icon-btn refresh-btn"
          size="sm"
          tabindex="-1"
          label="刷新文件树"
          title="刷新（F5）"
          :disabled="isRefreshing"
          @click="refresh"
        >
          <RefreshCw :size="14" />
        </IconButton>
        <IconButton class="icon-btn" size="sm" tabindex="-1" label="全部展开" @click="handleExpandAll">
          <ChevronsUpDown :size="14" />
        </IconButton>
        <IconButton class="icon-btn" size="sm" tabindex="-1" label="全部收起" @click="handleCollapseAll">
          <ChevronsDownUp :size="14" />
        </IconButton>
      </template>
    </ViewHeader>
    <div class="file-list">
      <!-- role="tree"：容器单一 Tab 停靠点模型不变（行仍 tabindex=-1，↑/↓ 进出行）。
           空态放在树外：树里只允许 treeitem/group 子节点。 -->
      <div v-if="rootChildren.length > 0" role="tree" aria-label="项目文件树" aria-multiselectable="true">
        <FileTreeNode v-for="entry in rootChildren" :key="`${entry.path}#${refreshSeq}`" :entry="entry" :depth="0"
          :expand-all="expandAllFlag" :collapse-all="collapseAllCounter" />
      </div>
      <EmptyState v-if="rootChildren.length === 0 && !filesStore.isLoading" text="目录为空" size="page" />
    </div>
    <ServerTargetMenu :menu="serverMenu" @close="closeServerMenu" />
  </div>
</template>

<style scoped>
/* 焦点容器本身不画外框：焦点会立即交给首行（否则会出现一条蓝色竖线） */
.filetree-view:focus-visible { outline: none; }
/*
 * 定位落点直接复用行的焦点样式（由 TreeRow 的 `:focus` 提供：上下 1px 描边）。
 * 以前自造过虚线框，结果三种“当前行”视觉并存（悬停/选中/定位），反而把人弄混。
 */
.filetree-view { display: flex; flex-direction: column; height: 100%; }
.file-count { color: var(--fg2); font-size: 11px; }
/* 选区规模占了"剩余宽度"并右对齐：出现/消失都不移动左侧计数与右侧按钮（防抖动） */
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
/* 尺寸/悬浮/禁用由 IconButton 提供；.icon-btn 仅保留为定位/测试钩子 */
.file-list { flex: 1; overflow-y: auto; padding: 4px 0; }
</style>
