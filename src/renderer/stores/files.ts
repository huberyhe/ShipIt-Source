import { defineStore } from 'pinia'
import { reduceSelection } from '../utils/selection'
import { nameKey, pathKey, relativeSegments } from '../utils/reveal-path'
import { ref } from 'vue'
import { reportError } from '../utils/report-error'
import { toastError } from '../utils/toast'

export interface FileEntry {
  name: string
  path: string
  relativePath: string
  isDirectory: boolean
  size: number
  modifiedAt: number
  children?: FileEntry[]
  gitStatus?: 'modified' | 'added' | 'deleted' | 'untracked' | null
}

export const useFilesStore = defineStore('files', () => {
  const fileTree = ref<any>(null)
  /**
   * 文件树快照时刻：只有真正落到 state 的那次加载才更新（失败/过期响应不动），
   * 表头的「刚刚刷新 / N分钟前刷新」据此计算 —— 它必须对应屏幕上这批数据，
   * 而不是「点了一下刷新按钮」这个动作。
   */
  const treeUpdatedAt = ref<Date | null>(null)
  const selectedFiles = ref<Set<string>>(new Set())
  const isLoading = ref(false)
  /** 服务器菜单（Ctrl+Shift+X）作用的选中项（点击行时设置） */
  const selectedDeployEntry = ref<FileEntry | null>(null)
  /** 选中时的鼠标坐标，用于菜单定位 */
  const selectedDeployPos = ref<{ x: number; y: number } | null>(null)

  /** 多选集合（Ctrl 切换 / Shift 区间），顺序即加入顺序 */
  const deploySelection = ref<Array<{ path: string; name: string; isDirectory: boolean }>>([])
  /** Shift 区间的锚点（最近一次单选/切换的路径） */
  const selectionAnchor = ref<string | null>(null)
  /** 已挂载节点的索引：Shift 区间只需要路径，用它还原条目信息 */
  const entryIndex = new Map<string, { path: string; name: string; isDirectory: boolean }>()

  function registerDeployEntry(entry: FileEntry): void {
    entryIndex.set(entry.path, { path: entry.path, name: entry.name, isDirectory: entry.isDirectory })
  }
  function unregisterDeployEntry(path: string): void {
    entryIndex.delete(path)
  }
  function isDeploySelected(path: string): boolean {
    return deploySelection.value.some((item) => item.path === path)
  }

  /** 选区状态 → 共享 reducer（与 Git 变更树同一套语义） */
  function applySelection(action: { path: string; mode: 'replace' | 'toggle' | 'range'; order?: string[] }): void {
    const next = reduceSelection(
      { paths: deploySelection.value.map((item) => item.path), anchor: selectionAnchor.value },
      action
    )
    selectionAnchor.value = next.anchor
    deploySelection.value = next.paths
      .map((path) => entryIndex.get(path))
      .filter((item): item is { path: string; name: string; isDirectory: boolean } => !!item)
  }

  /** 只更新「当前行」（Shift 区间时不能改锚点，否则区间退化成单点） */
  function setCurrent(entry: FileEntry | null, pos?: { x: number; y: number }): void {
    selectedDeployEntry.value = entry
    if (pos) selectedDeployPos.value = pos
  }

  function selectDeployEntry(
    entry: FileEntry | null,
    pos?: { x: number; y: number },
    mode: 'replace' | 'toggle' = 'replace'
  ): void {
    setCurrent(entry, pos)
    if (!entry) return
    applySelection({ path: entry.path, mode })
  }

  /** 按路径单选/切换（键盘导航用：焦点移动时同步选区） */
  function selectDeployPath(path: string, mode: 'replace' | 'toggle' = 'replace'): void {
    const item = entryIndex.get(path)
    if (!item) return
    selectDeployEntry(item as FileEntry, undefined, mode)
  }

  /** 按可见行顺序整体选中（Ctrl+A） */
  function selectDeployPaths(paths: string[]): void {
    const items = paths
      .map((path) => entryIndex.get(path))
      .filter((item): item is { path: string; name: string; isDirectory: boolean } => !!item)
    deploySelection.value = items
    selectionAnchor.value = items.length > 0 ? items[items.length - 1].path : null
  }

  /** Shift 区间：右端是 clickedPath；锚点保持不变（伸缩语义） */
  function selectDeployRange(visiblePaths: string[], clickedPath: string): void {
    applySelection({ path: clickedPath, mode: 'range', order: visiblePaths })
  }

  /**
   * 已展开目录（按绝对路径）。
   * 刷新（F5）会用 refreshSeq 重建行节点；展开态不再存在子组件里，而是记在这里，
   * 节点重新挂载时自己恢复 —— 否则每次 F5 都把用户辛苦展开的目录收起来。
   *
   * 键统一过 `pathKey`（Windows 下大小写不敏感、分隔符统一）：同一个目录会以
   * `D:/a/src`、`D:\a\src`、`d:\A\Src` 等不同写法进来（用户选的路径、日志里的相对路径、
   * readdir 的真实名），用原始字符串当键会「展开了却看不见」。
   */
  const expandedDirs = ref<Set<string>>(new Set())
  /** 当前树根：换项目时必须清空展开态（旧路径对新项目无意义） */
  const treeRoot = ref('')

  function isDirExpanded(path: string): boolean {
    return expandedDirs.value.has(pathKey(path))
  }

  function setDirExpanded(path: string, value: boolean): void {
    const next = new Set(expandedDirs.value)
    if (value) next.add(pathKey(path))
    else next.delete(pathKey(path))
    expandedDirs.value = next
  }

  function clearExpandedDirs(): void {
    expandedDirs.value = new Set()
  }

  /**
   * 已加载目录的子项缓存。
   *
   * 为什么需要：展开态跨视图保留后，如果只记“这个目录是展开的”，回来时还得再异步拉一次子项，
   * 画面会先生成折叠行、再“凭空展开”——用户看到的就是“切回去又在动态展开”。
   * 缓存子项后，节点首次渲染就能带出内容，视觉上与“一直没离开过”一致。
   *
   * 失效：换项目（root 变化）时清空；F5 刷新时不清（先秒出，再由节点在后台补新）。
   */
  const dirChildren = new Map<string, FileEntry[]>()

  // 与 expandedDirs 同规矩：键过 `pathKey`，否则「定位」时预先拉好的子项会因大小写/分隔符差异落空
  function getDirChildren(path: string): FileEntry[] | undefined {
    return dirChildren.get(pathKey(path))
  }

  function setDirChildren(path: string, children: FileEntry[]): void {
    dirChildren.set(pathKey(path), children)
  }

  function clearDirChildren(): void {
    dirChildren.clear()
  }

  /**
   * 「在文件树里定位这个文件」的排队请求（上传日志的文件行点击后写入）。
   *
   * 为什么只排队、不在这里展开：展开与聚焦都要等文件树挂载后才有行节点，
   * 而日志面板在三视图之外，点击发生时文件树可能还没挂载。
   * 带 seq 而不是纯字符串：同一路径连点两次也要触发（值相同不会触发 watch）。
   */
  const pendingReveal = ref<{ path: string; seq: number } | null>(null)
  let revealSeq = 0

  function requestRevealInTree(path: string): void {
    const target = String(path ?? '').trim()
    if (!target) return
    pendingReveal.value = { path: target, seq: ++revealSeq }
  }

  /** 取走一次待定位请求（取走即清空：消费方只处理一次） */
  function takeRevealRequest(): { path: string; seq: number } | null {
    const request = pendingReveal.value
    pendingReveal.value = null
    return request
  }

  /**
   * 请求序号：连续切项目（A → B）时，A 的响应若比 B 晚到，会把 A 的树写到 B 的项目上
   * （projectStore 已指向 B，界面却是 A 的文件）——而下一步就是“选中全部发出去”。
   * git store 的 statusSeq / refsSeq / logSeq 早就有这个保护，文件树是唯一的缺口。
   */
  let treeSeq = 0

  async function loadFileTree(rootPath: string) {
    const seq = ++treeSeq
    // 换项目：旧项目的时刻对新树没有意义，先置空（加载失败也不该显示上个项目的时间）
    if (rootPath !== treeRoot.value) treeUpdatedAt.value = null
    isLoading.value = true
    try {
      const tree = await window.deployApi.getFileTree(rootPath)
      if (seq !== treeSeq) return // 过期响应：丢弃，不动 state
      if (rootPath !== treeRoot.value) {
        treeRoot.value = rootPath
        clearExpandedDirs()
        clearDirChildren()
        // 上个项目的定位请求/落点标记对新项目无意义（会落到一棵不相干的树上）
        pendingReveal.value = null

      }
      fileTree.value = tree
      treeUpdatedAt.value = new Date()
    } finally {
      if (seq === treeSeq) isLoading.value = false
    }
  }

  async function expandDirectory(dirPath: string): Promise<FileEntry[]> {
    try {
      const children = await window.deployApi.expandDirectory(dirPath)
      dirChildren.set(pathKey(dirPath), children)
      return children
    } catch (error) {
      // 读不出来 ≠ 空目录：静默返回 [] 会让用户以为目录真的没有文件。
      // 保持签名不变（调用方按空目录继续渲染），但必须给出可见的错误。
      reportError('读取目录失败', error)
      return []
    }
  }

  /**
   * 在文件树里**解析**一个目标路径（逐段下钻，必要时读目录）—— 只读，不改展开态。
   *
   * 为什么要先解析再跳：定位应当“命中才跳”。把用户带过去、却落在祖先目录上，
   * 等于静默替换了他的意图（以为是目标，其实是上一级）。现在由调用方先问一句，
   * 未命中/部分命中就留在当前视图并提示。
   *
   * 返回：`null` = 一段都没命中；`exact: false` = 命中了前缀但目标本身不在树里。
   */
  async function resolveTreePath(
    rootPath: string,
    absPath: string
  ): Promise<{ path: string; exact: boolean } | null> {
    const root = String(rootPath ?? '')
    const target = String(absPath ?? '')
    if (!root || !target) return null
    const segments = relativeSegments(root, target)
    // 目标是项目根本身：没有对应行，但算“可定位”（调用方只切视图）
    if (segments.length === 0) return pathKey(target) === pathKey(root) ? { path: root, exact: true } : null
    let entries: FileEntry[] = fileTree.value?.children ?? []
    let resolved = ''
    for (const segment of segments) {
      const key = nameKey(segment, root)
      const hit = entries.find((entry) => nameKey(entry.name, root) === key)
      if (!hit) return resolved ? { path: resolved, exact: false } : null
      resolved = hit.path
      if (!hit.isDirectory) break
      entries = await expandDirectory(hit.path)
    }
    return { path: resolved, exact: true }
  }

  function toggleFileSelection(filePath: string) {
    const newSet = new Set(selectedFiles.value)
    if (newSet.has(filePath)) {
      newSet.delete(filePath)
    } else {
      newSet.add(filePath)
    }
    selectedFiles.value = newSet
  }

  function clearSelection() {
    selectedFiles.value = new Set()
    deploySelection.value = []
    selectionAnchor.value = null
    selectedDeployEntry.value = null
  }

  return {
    fileTree,
    treeUpdatedAt,
    selectedFiles,
    isLoading,
    selectedDeployEntry,
    selectedDeployPos,
    deploySelection,
    selectDeployEntry,
    selectDeployPath,
    selectDeployPaths,
    selectDeployRange,
    setCurrent,
    registerDeployEntry,
    unregisterDeployEntry,
    isDeploySelected,
    loadFileTree,
    isDirExpanded,
    setDirExpanded,
    clearExpandedDirs,
    getDirChildren,
    setDirChildren,
    clearDirChildren,
    pendingReveal,


    requestRevealInTree,
    takeRevealRequest,
    expandDirectory,
    resolveTreePath,
    toggleFileSelection,
    clearSelection
  }
})
