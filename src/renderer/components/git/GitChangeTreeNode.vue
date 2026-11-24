<script setup lang="ts">
import { computed, ref } from 'vue'
import { File, Folder, FolderOpen, ChevronRight, ChevronDown } from 'lucide-vue-next'
import ContextMenu from '../common/ContextMenu.vue'
import ServerTargetMenu from '../common/ServerTargetMenu.vue'
import TreeRow from '../common/TreeRow.vue'
import StatusBadge from '../common/StatusBadge.vue'
import MetaChip from '../common/MetaChip.vue'
import InlineNote from '../common/InlineNote.vue'
import type { ContextMenuItem } from '../../types/context-menu'
import type { ChangeTreeNode, RepoRowMeta } from '../../types/git'
import { useServerMenu } from '../../composables/useServerMenu'
import { shortcutLabel } from '../../utils/shortcuts'
import { buildTreeMenuItems, withDirSuffix } from '../../utils/context-actions'
import { joinProjectPath } from '../../utils/reveal-path'
import { useProjectStore } from '../../stores/project'
import { resolveSelectionMode } from '../../utils/selection'

export type { ChangeTreeNode }

const props = defineProps<{
  node: ChangeTreeNode
  depth: number
  expandedDirs: Set<string>
  busyPath?: string | null
  /** 当前选中的节点路径集合（Ctrl 切换 / Shift 区间，递归时原样透传） */
  selectedPaths?: string[]
  /**
   * 仓库分组行的附加信息（key 是仓库节点的 path）。
   * 单独用一份映射而不是往 `ChangeTreeNode` 上加字段：树结构只描述目录/文件。
   */
  repoMeta?: Record<string, RepoRowMeta>
}>()

/** 本行是否是仓库分组行（元数据全展开成字符串，模板里不需要再判空） */
const repoInfo = computed(() => {
  const meta = props.repoMeta?.[props.node.path]
  return {
    isRepo: !!meta,
    countLabel: meta ? `${meta.fileCount} 个文件` : '',
    branch: meta?.branch ?? '',
    error: meta?.error ?? ''
  }
})

const projectStore = useProjectStore()

const emit = defineEmits<{
  toggleDir: [path: string]
  deployFile: [path: string, targetId?: string]
  deployDir: [node: ChangeTreeNode, targetId?: string]
  /** 快速上传：由视图决定「作用于整个选区」 */
  quickDeploy: [node: ChangeTreeNode, targetId?: string]
  showDiff: [path: string]
  /** 在文件树里定位（项目相对路径；由视图拼成绝对路径并切视图） */
  revealInTree: [path: string]
  select: [node: ChangeTreeNode, pos?: { x: number; y: number }, mode?: 'replace' | 'toggle' | 'range']
  /** 键盘导航：按路径选中（视图用节点索引还原） */
  selectPath: [path: string]
  /** Ctrl/Cmd+A：选中当前可见行 */
  selectAllVisible: []
  /** Esc：清空选区 */
  clearSelection: []
}>()

function onRowClick(e: MouseEvent) {
  // 行是 tabindex=-1：点击后显式聚焦，否则后续 Space/Enter 收不到按键
  ;(e.currentTarget as HTMLElement | null)?.focus?.()
  emit('select', props.node, { x: e.clientX, y: e.clientY }, resolveSelectionMode(e))
}

/** 双击文件 = 查看差异（已删除文件同样可以：git diff HEAD 会显示被删的内容） */
function onRowDblClick(): void {
  if (props.node.isDirectory || !props.node.change) return
  emit('showDiff', props.node.path)
}

const menu = ref<{ x: number; y: number; items: ContextMenuItem[] } | null>(null)

// 服务器选择菜单（与 Ctrl+Shift+X 一致）
const { serverMenu, openServerMenu, closeServerMenu } = useServerMenu((targetId) => {
  // 选完服务器后上传**整个选区**（与 Ctrl+X 一致），必须带上用户选的 targetId
  emit('quickDeploy', props.node, targetId)
})

function onContextMenu(e: MouseEvent) {
  e.preventDefault()
  e.stopPropagation()

  const { clientX: x, clientY: y } = e
  // 右键项若不在选区里，先让它成为唯一选区（与文件树一致）
  if (!(props.selectedPaths ?? []).includes(props.node.path)) {
    emit('select', props.node, { x, y })
  }
  // 菜单项统一由 buildTreeMenuItems 生成（与文件树同一套顺序/分组/措辞）；
  // 不支持的动作置灰而不是隐藏 —— 两个视图的菜单结构因此完全一致。
  const isDeleted = props.node.change?.status === 'deleted'
  const isFileRow = !!props.node.change
  const isProjectRootRow = repoInfo.value.isRepo && !props.node.path.replace(/[/\\\\]+$/, '')
  const isDir = props.node.isDirectory
  const rawPath = props.node.path.replace(/[/\\\\]+$/, '')
  // 仓库分组行 '/' 代表项目根：用 repoPath 兜底，否则路径类动作只能报“路径无效”
  const repoPath = props.repoMeta?.[props.node.path]?.repoPath ?? ''
  const absBase = rawPath || repoPath
  const root = projectStore.projectPath ?? ''
  const relativePath = withDirSuffix(rawPath || './', isDir)
  const absolutePath = withDirSuffix(
    absBase && /^[A-Za-z]:[\\/]|^\//.test(absBase)
      ? absBase
      : absBase && root
        ? joinProjectPath(root, absBase)
        : '',
    isDir
  )
  const items = buildTreeMenuItems('gitchanges', {
    canUpload: !isDeleted,
    // 已删除的文件也能看差异：`git diff HEAD -- <path>` 会给出“内容被删”的 hunks
    canDiff: isFileRow,
    // 已删除的文件在树里不存在：定位必然失败，所以也置灰（不能只排项目根行）
    canReveal: !isProjectRootRow && !isDeleted,
    relativePath,
    absolutePath,
    deleted: isDeleted,
    actions: {
      uploadSelection: () => emit('quickDeploy', props.node),
      uploadTo: () => openServerMenu(x, y),
      showDiff: () => emit('showDiff', props.node.path),
      revealInTree: () => emit('revealInTree', props.node.path)
    }
  })

  if (items.length === 0) return
  menu.value = { x, y, items }
}

const STATS_LABEL: Record<string, string> = { modified: '已修改', added: '已新增', deleted: '已删除', untracked: '未跟踪' }

function countByStatus(n: ChangeTreeNode): Record<string, number> {
  const stats: Record<string, number> = { modified: 0, added: 0, deleted: 0, untracked: 0 }
  function walk(node: ChangeTreeNode) {
    if (node.change) {
      const s = node.change.status
      if (s in stats) stats[s]++
    }
    for (const child of node.children) walk(child)
  }
  walk(n)
  return stats
}

/** 目录行的状态统计（M:1 ?:1）：字母沿用 git 记法，含义放到 title 里 */
function getDirStats(n: ChangeTreeNode): string {
  const stats = countByStatus(n)
  const parts: string[] = []
  if (stats.modified > 0) parts.push(`M:${stats.modified}`)
  if (stats.added > 0) parts.push(`A:${stats.added}`)
  if (stats.deleted > 0) parts.push(`D:${stats.deleted}`)
  if (stats.untracked > 0) parts.push(`?:${stats.untracked}`)
  return parts.join(' ')
}

/** 悬停说明：「M:1 ?:1」对不熟悉 git 记法的人不可读 */
function dirStatsTitle(n: ChangeTreeNode): string {
  const stats = countByStatus(n)
  const parts = Object.keys(stats)
    .filter((k) => stats[k] > 0)
    .map((k) => `${STATS_LABEL[k]} ${stats[k]} 个`)
  return parts.length ? parts.join('，') : '无文件变更'
}
</script>

<template>
  <!-- 目录节点 -->
  <TreeRow
    v-if="node.isDirectory"
    row-class="tree-row dir-row"
    :data-path="node.path"
    :data-depth="depth"
    :selected="(selectedPaths ?? []).includes(node.path)"
    :indent="depth * 16 + 8"
    role="treeitem"
    :tabindex="-1"
    :aria-expanded="expandedDirs.has(node.path)"
    :aria-selected="(selectedPaths ?? []).includes(node.path)"
    @click="onRowClick"
    @contextmenu="onContextMenu"
  >
    <template #toggle>
      <button
        class="expand-icon"
        tabindex="-1"
        :aria-expanded="expandedDirs.has(node.path)"
        :aria-label="expandedDirs.has(node.path) ? '收起目录' : '展开目录'"
        @click.stop="emit('toggleDir', node.path)"
      >
        <component :is="expandedDirs.has(node.path) ? ChevronDown : ChevronRight" :size="14" />
      </button>
    </template>
    <template #icon>
      <component :is="expandedDirs.has(node.path) ? FolderOpen : Folder" :size="14" class="dir-icon" />
    </template>
    <template #label>
      <span class="node-name">{{ node.name }}</span>
    </template>
    <template #meta>
      <!-- 仓库分组行：文件数 + 分支 chip + 读取失败提示（三者都不影响其它行的位置） -->
      <span v-if="repoInfo.isRepo" class="repo-meta">
        <span class="repo-count">{{ repoInfo.countLabel }}</span>
        <MetaChip v-if="repoInfo.branch" tone="accent" shape="pill" :title="`当前分支：${repoInfo.branch}`" class="repo-branch-chip">{{ repoInfo.branch }}</MetaChip>
        <InlineNote
          v-if="repoInfo.error"
          tone="error"
          size="sm"
          text="读取失败"
          :title="repoInfo.error"
          class="repo-error"
        />
      </span>
      <span v-else class="dir-badge" :title="dirStatsTitle(node)">{{ getDirStats(node) }}</span>
    </template>
    <template #actions>
      <button
        class="quick-deploy-btn"
        tabindex="-1"
        :disabled="busyPath === node.path"
        :title="`只上传本目录（${shortcutLabel('uploadFocusedRow')}）`"
        @click.stop="emit('deployDir', node)"
      >
        {{ busyPath === node.path ? '收集中...' : '快速上传' }}
      </button>
    </template>
  </TreeRow>

  <!-- 展开子节点：包一层 role="group"（树的子层语义），DOM 顺序不变（区间选择依赖它） -->
  <div v-if="node.isDirectory && expandedDirs.has(node.path)" role="group" class="tree-children">
    <GitChangeTreeNode
      v-for="child in node.children"
      :key="child.path"
      :node="child"
      :depth="depth + 1"
      :expanded-dirs="expandedDirs"
      :busy-path="busyPath"
      :selected-paths="selectedPaths"
      :repo-meta="repoMeta"
      @select="(n, p, m) => emit('select', n, p, m)"
      @toggle-dir="emit('toggleDir', $event)"
      @deploy-file="(p, t) => emit('deployFile', p, t)"
      @deploy-dir="(n, t) => emit('deployDir', n, t)"
      @show-diff="emit('showDiff', $event)"
      @reveal-in-tree="emit('revealInTree', $event)"
      @quick-deploy="(n, t) => emit('quickDeploy', n, t)"
      @select-path="emit('selectPath', $event)"
      @select-all-visible="emit('selectAllVisible')"
      @clear-selection="emit('clearSelection')"
    />
  </div>

  <!-- 文件节点 -->
  <TreeRow
    v-else-if="!node.isDirectory"
    row-class="tree-row file-row"
    :data-path="node.path"
    :data-depth="depth"
    :selected="(selectedPaths ?? []).includes(node.path)"
    :indent="depth * 16 + 24"
    role="treeitem"
    :tabindex="-1"
    :aria-selected="(selectedPaths ?? []).includes(node.path)"
    @click="onRowClick"
    @dblclick="onRowDblClick"
    @contextmenu="onContextMenu"
  >
    <template #before>
      <StatusBadge v-if="node.change" class="status-badge" :status="node.change.status" />
    </template>
    <template #icon><File :size="14" class="file-icon" /></template>
    <template #label>
      <span class="node-name" :class="node.change?.cssClass">{{ node.name }}</span>
    </template>
    <template #actions>
      <button
        v-if="node.change?.status !== 'deleted'"
        class="quick-deploy-btn"
        tabindex="-1"
        :disabled="busyPath === node.path"
        :title="`只上传本行（${shortcutLabel('uploadFocusedRow')}）`"
        @click.stop="emit('deployFile', node.path)"
      >{{ busyPath === node.path ? '收集中...' : '快速上传' }}</button>
    </template>
  </TreeRow>

  <!-- 右键菜单 -->
  <ContextMenu
    v-if="menu"
    :x="menu.x"
    :y="menu.y"
    :items="menu.items"
    @close="menu = null"
  />

  <!-- 服务器选择菜单（右键「上传到」与 Ctrl+Shift+X 共用） -->
    <ServerTargetMenu :menu="serverMenu" @close="closeServerMenu" />
</template>

<style scoped>
.tree-row {
  display: flex; align-items: center; gap: 4px;
  padding: 4px 8px; font-size: 13px; color: var(--fg);
  cursor: pointer;
}
/* 同文件树：目录用中性色，颜色只给状态字母 */
.dir-icon { color: var(--fg2); flex-shrink: 0; }

.expand-icon {
  width: 20px; height: 20px; display: flex; align-items: center; justify-content: center;
  cursor: pointer; color: var(--fg2); flex-shrink: 0;
  padding: 0; background: transparent; border: none; border-radius: 4px;
}
.expand-icon:hover { color: var(--fg); }

.node-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* 已删除文件名：`--red` 在浅色底上偏深（带删除线后仍只有 4.35:1 的边缘值），
   改用 `--red-text`；删除线保留（它是“已删除”的第二重信号） */
.node-name.node-name.node-name.node-name.status-deleted { color: var(--red-text); text-decoration: line-through; }

/* 选中行里的“已删除”色：选中底是浅蓝，`--red-text` 只有 4.35:1 → 用深一档 */
.theme-light .tree-row.selected .node-name.status-deleted,
.theme-light .tree-row.selected .status-badge.status-deleted {
  color: var(--red-text-strong);
}

/* 目录统计贴行尾（长目录名下不再紧贴名称），左侧留最小间距便于扫读 */
.dir-badge { font-size: 11px; color: var(--fg2); white-space: nowrap; margin-left: auto; padding-left: 16px; }

/* 仓库分组行：文件数 + 分支 chip + 失败提示。颜色一律走 token（--accent3 / --accent-text / --red-text） */
.repo-meta {
  display: inline-flex; align-items: center; gap: 6px;
  margin-left: auto; padding-left: 16px;
  font-size: 11px; white-space: nowrap;
}
.repo-count { color: var(--fg2); }
/* 壳换成 MetaChip（accent 实底 + 反白）：单靠 --accent3 淡底 + --accent-text
   在深色主题只有 3.94:1。这里只补“不换行 + 超长省略”这条业务约束 */
.repo-branch-chip {
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 壳换成 InlineNote（tone=error 已自带红字 + 图标 + role） */
/*
 * 对比度（选中行不能靠颜色区分，否则等于把信息交给颜色）：
 * - 深色主题：--accent-text(#4daafc) 在 --accent3(#094771) 上只有 3.9:1，改用 --on-accent；
 * - 选中行：文件数与错误提示跟随行文字色（"读取失败"四个字本身已说明问题，不靠红色）；
 *   chip 自己带底色，不需要改。
 */

.tree-row.selected .repo-count,
.tree-row.selected .repo-error { color: inherit; }

.status-badge { width: 16px; text-align: center; font-size: 11px; font-weight: bold; flex-shrink: 0; }
/* 仅深色主题（实色选中底）反白；浅色主题是浅蓝底，保留语义色 */
.theme-dark .tree-row.selected .node-name,
.theme-dark .tree-row.selected .node-name.status-modified,
.theme-dark .tree-row.selected .node-name.status-added,
.theme-dark .tree-row.selected .node-name.status-untracked,
.theme-dark .tree-row.selected .node-name.status-deleted,
.theme-dark .tree-row.selected .dir-badge,
.theme-dark .tree-row.selected .status-badge,
.theme-dark .tree-row.selected .expand-icon,
.theme-dark .tree-row.selected .dir-icon,
.theme-dark .tree-row.selected .file-icon { color: var(--on-accent); }
/* 颜色由 App.vue 的全局 .status-* 提供（此处不要再定义，否则会绕过 --yellow-text/--red-text） */

.file-icon { color: var(--fg2); flex-shrink: 0; }

.quick-deploy-btn {
  padding: 4px 8px; background: var(--accent); color: var(--on-accent);
  border-radius: 4px; font-size: 11px; white-space: nowrap;
  margin: auto;
}
.quick-deploy-btn:hover:not(:disabled) { background: var(--accent2); }
.quick-deploy-btn:disabled { opacity: 0.5; cursor: wait; }
/* 深色主题选中行是实色底：按钮反色，否则蓝底上叠蓝钮 */
.theme-dark .tree-row.selected .quick-deploy-btn { background: var(--on-accent); color: var(--accent); }
/* 悬停不改颜色（改色后蓝底上文字会看不清）：用内描边做反馈 */
.theme-dark .tree-row.selected .quick-deploy-btn:hover:not(:disabled) {
  background: var(--on-accent); color: var(--accent);
  box-shadow: inset 0 0 0 1px var(--accent);
}
</style>
