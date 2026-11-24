<script setup lang="ts">
import { toastError } from '../../utils/toast'
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { reportError } from '../../utils/report-error'
import { ChevronRight, ChevronDown, File, Folder, FolderOpen } from 'lucide-vue-next'
import type { FileEntry } from '../../stores/files'
import { useFilesStore } from '../../stores/files'
import { useDeployStore } from '../../stores/deploy'
import { useProjectStore } from '../../stores/project'
import ContextMenu from '../common/ContextMenu.vue'
import ServerTargetMenu from '../common/ServerTargetMenu.vue'
import TreeRow from '../common/TreeRow.vue'
import type { ContextMenuItem } from '../../types/context-menu'
import { useServerMenu } from '../../composables/useServerMenu'
import { useSelectionDeploy } from '../../composables/useSelectionDeploy'
import { resolveSelectionMode } from '../../utils/selection'
import { shortcutLabel } from '../../utils/shortcuts'
import { buildTreeMenuItems, withDirSuffix } from '../../utils/context-actions'
import { relativeSegments } from '../../utils/reveal-path'

const props = defineProps<{
  entry: FileEntry; depth: number
  expandAll?: boolean; collapseAll?: number
}>()

const deployStore = useDeployStore()
const projectStore = useProjectStore()
const filesStore = useFilesStore()

/**
 * 展开态存在 store 里（而不是组件局部）：F5 刷新会重建行节点，
 * 节点重新挂载时先看 store，已展开就重新拉子项并继续展开。
 */
const expanded = computed({
  get: () => filesStore.isDirExpanded(props.entry.path),
  set: (value: boolean) => filesStore.setDirExpanded(props.entry.path, value)
})
const isSelected = computed(() => filesStore.isDeploySelected(props.entry.path))

// Shift 区间要知道「当前可见行」的顺序：用 DOM 顺序（展开状态在子组件内部，父级看不到）
function visibleRowPaths(e: MouseEvent): string[] {
  const container = (e.currentTarget as HTMLElement).closest('.filetree-view')
  if (!container) return []
  return Array.from(container.querySelectorAll<HTMLElement>('.ftn-row'))
    .map((row) => row.dataset.path ?? '')
    .filter(Boolean)
}

function selectSelf(e: MouseEvent) {
  // 行是 tabindex=-1：点击后显式聚焦，否则后续 Space/Enter 收不到按键（"空格选中失效"）
  ;(e.currentTarget as HTMLElement | null)?.focus?.()
  const pos = { x: e.clientX, y: e.clientY }
  const mode = resolveSelectionMode(e)
  if (mode === 'range') {
    // 只更新「当前行」，锚点保持不变；区间右端是本次点击的行
    filesStore.setCurrent(props.entry, pos)
    filesStore.selectDeployRange(visibleRowPaths(e), props.entry.path)
    return
  }
  filesStore.selectDeployEntry(props.entry, pos, mode)
}

onMounted(async () => {
  filesStore.registerDeployEntry(props.entry)
  if (!props.entry.isDirectory || !expanded.value) return
  // 子项缓存命中：首帧已经是展开后的样子，**不再“动态展开”**；只在后台静默校对一次
  if (children.value.length > 0) {
    void refreshChildrenInBackground()
    return
  }
  await loadChildren()
})
onBeforeUnmount(() => filesStore.unregisterDeployEntry(props.entry.path))
/**
 * 首帧就用缓存里的子项渲染：展开态跨视图保留、且不出现“先折叠再展开”的过程。
 * 缓存由 filesStore.expandDirectory 写入，换项目时清空。
 */
const children = ref<FileEntry[]>(props.entry.isDirectory ? filesStore.getDirChildren(props.entry.path) ?? [] : [])
const isDeploying = ref(false)
const ctxMenu = ref<{ x: number; y: number; items: ContextMenuItem[] } | null>(null)

watch(() => props.expandAll, (v) => { if (v && props.entry.isDirectory && !expanded.value) loadAndExpand() })
watch(() => props.collapseAll, () => { expanded.value = false })

/**
 * 展开态被**外部**置为 true 时（上传日志「定位」会逐级展开父目录），本节点要自己把子项接上。
 *
 * 挂载时 `children` 只是一个快照（那时缓存可能还是空的），而渲染条件是
 * `expanded && children.length > 0` —— 不补拉就会出现「展开了但里面什么都没有」，
 * 定位也就找不到目标行。缓存里有就直接用（首帧即展开，不闪）。
 */
watch(expanded, (open) => {
  if (!open || !props.entry.isDirectory || children.value.length > 0) return
  const cached = filesStore.getDirChildren(props.entry.path)
  if (cached && cached.length > 0) {
    children.value = cached
    return
  }
  void loadChildren()
})

async function loadChildren(): Promise<boolean> {
  try {
    // 走 store 的封装：顺便把结果写进子项缓存，供下次挂载首帧使用
    children.value = await filesStore.expandDirectory(props.entry.path)
    return true
  } catch (error) {
    reportError('展开目录失败', error)
    return false
  }
}

/** 后台校对子项（不改变展开态、不闪）：目录内容真变了才替换 */
async function refreshChildrenInBackground(): Promise<void> {
  const before = children.value
  const next = await filesStore.expandDirectory(props.entry.path)
  const same =
    Array.isArray(next) &&
    next.length === before.length &&
    next.every((item, i) => item.path === before[i].path && item.name === before[i].name)
  if (!same) children.value = next
}
async function loadAndExpand() {
  // 拉子项成功后才把展开态写进 store；失败则保持收起，不留下“展开但空”的假象
  if (await loadChildren()) expanded.value = true
}
async function toggleExpand() {
  if (!props.entry.isDirectory) return
  if (!expanded.value) await loadAndExpand(); else expanded.value = false
}

// 服务器选择菜单（与 Ctrl+Shift+X 一致）
const { serverMenu, openServerMenu, closeServerMenu } = useServerMenu((targetId) => doDeploy(targetId))

function onContextMenu(e: MouseEvent) {
  e.preventDefault(); e.stopPropagation()
  const { clientX: x, clientY: y } = e
  // 右键项若不在多选集合里，先让它成为唯一选区（与资源管理器一致）
  if (!filesStore.isDeploySelected(props.entry.path)) {
    filesStore.selectDeployEntry(props.entry)
  }
  const root = projectStore.projectPath ?? ''
  const isDir = props.entry.isDirectory
  const relative = withDirSuffix(relativeSegments(root, props.entry.path).join('/'), isDir)
  const absolute = withDirSuffix(props.entry.path, isDir)
  // 菜单项统一由 buildTreeMenuItems 生成：**视图内**各行结构固定；
  // 文件树里不存在「查看差异 / 在文件树中定位」，所以菜单里就没有这两项。
  const items = buildTreeMenuItems('filetree', {
    canUpload: true,
    canDiff: false,
    canReveal: false,
    relativePath: relative,
    absolutePath: absolute,
    // 文件树里本行总是存在的（已删除变更不在本视图）
    deleted: false,
    actions: {
      uploadSelection: () => void doDeploy(),
      uploadTo: () => openServerMenu(x, y),
      showDiff: () => undefined,
      revealInTree: () => undefined
    }
  })
  ctxMenu.value = { x, y, items }
}

const { deploySelection } = useSelectionDeploy()

/** 右键「快速上传」/ Ctrl+X：作用于**整个选区** */
async function doDeploy(targetId?: string) {
  if (!filesStore.isDeploySelected(props.entry.path)) {
    filesStore.selectDeployEntry(props.entry)
  }
  isDeploying.value = true
  try {
    await deploySelection(targetId)
  } finally {
    isDeploying.value = false
  }
}

/** 行内「快速上传」按钮：只上传**本行**对应的文件/目录（与选区无关） */
async function deployThis(): Promise<void> {
  const root = projectStore.projectPath
  if (!root) return
  isDeploying.value = true
  try {
    if (props.entry.isDirectory) {
      const allPaths = await window.deployApi.collectFiles(props.entry.path)
      if (allPaths.length === 0) {
        toastError('目录为空或无文件')
        return
      }
      await deployStore.previewDeploy(allPaths, root)
    } else {
      await deployStore.previewDeploy([props.entry.path], root)
    }
  } catch (error: any) {
    reportError('上传失败', error)
  } finally {
    isDeploying.value = false
  }
}

</script>

<template>
  <!-- role="none"：树的直接子元素只能是 treeitem/group。这层 wrapper 只是布局容器，
       用 presentational role 把它从无障碍树里摘掉，读屏仍能直接看到下一层的行/分组。 -->
  <div class="ftn-wrapper" role="none">
    <TreeRow
      row-class="ftn-row"
      :data-path="entry.path"
      :data-depth="depth"
      :selected="isSelected"
      :indent="depth * 16 + 8"
      role="treeitem"
      :tabindex="-1"
      :aria-expanded="entry.isDirectory ? expanded : undefined"
      :aria-selected="isSelected"
      @click="selectSelf"
      @contextmenu="onContextMenu"
    >
      <template #toggle>
        <button
          v-if="entry.isDirectory"
          class="ftn-expand"
          tabindex="-1"
          :aria-expanded="expanded"
          :aria-label="expanded ? '收起目录' : '展开目录'"
          @click.stop="toggleExpand"
        >
          <component :is="expanded ? ChevronDown : ChevronRight" :size="14" />
        </button>
        <span v-else class="ftn-expand ph" />
      </template>
      <template #icon>
        <component :is="expanded ? FolderOpen : entry.isDirectory ? Folder : File" :size="14"
          :class="entry.isDirectory ? 'ftn-dir-icon' : 'ftn-file-icon'" />
      </template>
      <template #label><span class="ftn-name">{{ entry.name }}</span></template>
      <template #meta><span class="ftn-spacer" /></template>
      <template #actions>
        <button
          class="ftn-deploy-btn"
          tabindex="-1"
          :disabled="isDeploying"
          :title="`只上传本行（${shortcutLabel('uploadFocusedRow')}）`"
          @click.stop="deployThis()"
        >
          {{ isDeploying ? '收集中...' : '快速上传' }}
        </button>
      </template>
    </TreeRow>

    <div v-if="expanded && children.length > 0" role="group" class="ftn-children">
      <FileTreeNode v-for="child in children" :key="child.path" :entry="child" :depth="depth + 1"
        :expand-all="expandAll" :collapse-all="collapseAll" />
    </div>

    <ContextMenu
      v-if="ctxMenu"
      :x="ctxMenu.x"
      :y="ctxMenu.y"
      :items="ctxMenu.items"
      @close="ctxMenu = null"
    />

    <ServerTargetMenu :menu="serverMenu" @close="closeServerMenu" />
  </div>
</template>

<style scoped>
.ftn-wrapper { }
.ftn-expand { width: 20px; height: 20px; display: flex; align-items: center; justify-content: center; cursor: pointer; color: var(--fg2); flex-shrink: 0; padding: 0; background: transparent; border: none; border-radius: 4px; }
.ftn-expand:hover { color: var(--fg); }
.ftn-expand.ph { visibility: hidden; }
/* 目录是**结构**，不是状态：颜色留给 M/A/D/?/R，不抢语义色（文件夹形已足够表意） */
.ftn-dir-icon { color: var(--fg2); flex-shrink: 0; }
.ftn-file-icon { color: var(--fg2); flex-shrink: 0; }
.ftn-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* 深色主题的选中底是实色强调色：文字与图标必须转白，
   --purple / --fg2 压在其上不足 3:1。
   浅色主题是浅蓝底，保持原有语义色即可（不要反白）。 */
.theme-dark .ftn-row.selected .ftn-name,
.theme-dark .ftn-row.selected .ftn-expand,
.theme-dark .ftn-row.selected .ftn-dir-icon,
.theme-dark .ftn-row.selected .ftn-file-icon { color: var(--on-accent); }
.ftn-spacer { flex: 1; }
/* 悬浮显隐由 TreeRow 的 .row-actions 统一负责 */
.ftn-deploy-btn { padding: 4px 8px; background: var(--accent); color: var(--on-accent); border-radius: 4px; font-size: 11px; white-space: nowrap; }
.ftn-deploy-btn:hover:not(:disabled) { background: var(--accent2); }
.ftn-deploy-btn:disabled { opacity: 0.5; cursor: wait; }
/* 深色主题选中行是实色底：按钮反色；浅色主题浅蓝底上正常显示即可 */
.theme-dark .ftn-row.selected .ftn-deploy-btn { background: var(--on-accent); color: var(--accent); }
.theme-dark .ftn-row.selected .ftn-deploy-btn:hover {
  background: var(--on-accent); color: var(--accent);
  box-shadow: inset 0 0 0 1px var(--accent);
}
</style>
