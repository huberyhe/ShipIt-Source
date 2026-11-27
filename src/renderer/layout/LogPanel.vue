<script setup lang="ts">
import type { DeployLogEntry } from '../types'

/** 项目徽标：队列全局共享（多项目多窗口），条目要能一眼看出属于哪个项目 */
function projectLabel(log: DeployLogEntry): string {
  if (!log.projectRoot) return ''
  const parts = log.projectRoot.replace(/\\/g, '/').split('/').filter(Boolean)
  return parts[parts.length - 1] ?? ''
}

/** 来源三值标注：桌面 / CLI / MCP（D-25 / AC-037） */
/** 来源标签的色调（与 MetaChip 的 tone 对齐） */
function originTone(origin: DeployLogEntry['origin']): 'neutral' | 'blue' | 'yellow' {
  if (origin === 'cli') return 'blue'
  if (origin === 'mcp') return 'yellow'
  return 'neutral'
}

function originLabel(origin: DeployLogEntry['origin']): string {
  if (origin === 'cli') return 'CLI'
  if (origin === 'mcp') return 'MCP'
  return '桌面'
}

function originTitle(log: DeployLogEntry): string {
  const parts = [`来源：${originLabel(log.origin)}`]
  if (log.projectRoot) parts.push(`项目：${log.projectRoot}`)
  if (log.remoteAddress) parts.push(`来源地址：${log.remoteAddress}`)
  parts.push(`任务：${log.taskId}`)
  return parts.join('\n')
}
import { computed, ref } from 'vue'
import type { Component } from 'vue'
import { ChevronDown, ChevronRight, Check, Minus, X, Trash, AlertTriangle } from 'lucide-vue-next'
import type { DeployDetail } from '../../shared/types'
import { useUiStore } from '../stores/ui'
import { useDeployStore } from '../stores/deploy'
import { useProjectStore } from '../stores/project'
import { useFilesStore } from '../stores/files'
import { fileRevealPath } from '../utils/reveal-path'
import { hookSummary } from '../utils/log-summary'
import { toastError } from '../utils/toast'
import EmptyState from '../components/common/EmptyState.vue'
import IconButton from '../components/common/IconButton.vue'
import ConfirmDialog from '../components/common/ConfirmDialog.vue'
import MetaChip from '../components/common/MetaChip.vue'
import { shortenPath } from '../utils/path-display'

/** 清空日志的确认弹窗（一键即删太容易误触） */
const confirmClear = ref(false)
function doClearLogs (): void {
  confirmClear.value = false
  // 同时清磁盘（本项目的 30 天历史）：只清内存的话重启后又回来了
  void deployStore.clearLogs()
}

const uiStore = useUiStore()
const deployStore = useDeployStore()
const projectStore = useProjectStore()
const filesStore = useFilesStore()
const hasLogs = computed(() => deployStore.deployLogs.length > 0)
const expandedLogs = ref<Set<string>>(new Set())

function toggleLog(taskId: string) {
  const s = new Set(expandedLogs.value)
  if (s.has(taskId)) s.delete(taskId); else s.add(taskId)
  expandedLogs.value = s
}

/**
 * 日志里的路径显示：本地路径与远端路径**必须用同一套省略规则**。
 *
 * 此前两处各写一份：本地 `shorten(p)` 用 48 字符、远端 `shorten(p, 40)` 用 40 字符，
 * 远端还被 CSS 的 `max-width: 200px` 二次截断 —— 同一行里两种省略方式，读起来像两个系统。
 * 现在统一调用 shared 的 `shortenPath`（按路径段保留头尾，与状态栏/最近项目一致）。
 */
const LOG_PATH_MAX_CHARS = 48
const pathText = (path: string): string => shortenPath(path, { maxChars: LOG_PATH_MAX_CHARS })

/**
 * 条目状态（三态 + 取消）：
 * - success：有文件传成功了；failed：有失败；skipped：一个没传成功、但也不是失败（全被跳过）
 * 此前只有「success / 非 success」两分，跳过被人为归入失败（红✗），读起来像出错了。
 */
type LogEntryStatus = 'success' | 'failed' | 'skipped' | 'cancelled' | 'warning'

function entryStatus(log: DeployLogEntry): LogEntryStatus {
  if (log.cancelled) return 'cancelled'
  // 上传成功但**上传后钩子失败**：文件是传上去了，但站点可能没生效 ——
  // 这种条目不能画成纯绿✓（面板默认折叠，扫一眼全绿就切走）
  if (log.postUpload?.status === 'failed' && log.failed === 0) return 'warning'
  // 被拒的尝试（PLAN_STALE / 目标不存在 / 后端不可达）：文件数为 0，不单独判会显示成绿色“上传成功”
  if (log.attempt) return 'failed'
  // 上传前命令失败：一个文件都没传，failed/succeeded 都是 0 —— 不单独判也会显示成绿色的“上传成功”
  if (log.preUpload?.status === 'failed') return 'failed'
  if (log.failed > 0) return 'failed'
  if (log.succeeded === 0 && log.skipped > 0) return 'skipped'
  return 'success'
}

/** 颜色类：跳过用中性色（--fg2），不用状态色——它不是失败 */
function entryClass(log: DeployLogEntry): string {
  const status = entryStatus(log)
  if (status === 'failed') return 'error'
  if (status === 'warning') return 'warn'
  return status
}

function entryIcon(log: DeployLogEntry): Component {
  const status = entryStatus(log)
  if (status === 'success') return Check
  if (status === 'skipped') return Minus
  if (status === 'warning') return AlertTriangle
  return X
}

/**
 * 行内结果文案：正常用自然语言（不堆数字），异常才给计数。
 * - 有脚本：`上传成功，脚本已执行（0）`
 * - 无脚本：`上传成功`
 * - 有跳过：单独列出（不并进失败数，否则「跳过」会被当成传错）
 * 脚本失败的退出码/输出放到 title 里，避免把一行撑满。
 */
function resultText(log: DeployLogEntry): string {
    if (log.cancelled) {
      // 未上传数 = 总数 − 已处理数：**不能**从 details 反推 ——
      // 明细超过单条上限时会被截断（detailsDropped），数出来的会偏小。
      const notUploaded = Math.max(0, log.totalFiles - log.succeeded - log.failed - log.skipped)
      const interrupted = log.details.filter((d) => d.status === 'interrupted').length
      const parts = [`已取消 · 完成 ${log.succeeded} 个`]
      if (interrupted > 0) parts.push(`中断 ${interrupted} 个`)
      if (notUploaded > 0) parts.push(`未上传 ${notUploaded} 个`)
      if (log.skipped > 0) parts.push(`跳过 ${log.skipped} 个`)
      return parts.join('，')
    }
  const parts: string[] = []
  // 被拒的尝试：明确说“没有执行”，而不是留一个空结果串
  if (log.attempt) {
    const reason = log.details.find((detail) => detail.error)?.error ?? ''
    return reason ? `未执行上传：${truncateText(reason, 60)}` : '未执行上传'
  }
  // 上传前钩子失败 → 本次没传任何文件：用与汇总一致的括号格式，同时把“已中止”说清
  if (log.preUpload?.status === 'failed') {
    const failed = hookSummary(log)
    return `已中止上传，${failed}`
  }
  if (log.failed > 0) parts.push(`${log.succeeded} 个成功，${log.failed} 个失败`)
  else if (log.succeeded > 0) parts.push('上传成功')
  else if (log.skipped > 0) parts.push('未上传任何文件')
  if (log.skipped > 0) parts.push(`跳过 ${log.skipped} 个`)
  // 钩子配置了才出现在汇总里；两段合成一个括号：`（上传前退出码->上传后退出码）`
  const hooks = hookSummary(log)
  if (hooks) parts.push(hooks)
  return parts.join('，')
}


/** 钩子结果行的图标：成功 ✓、跳过 −、失败 ✗（与文件行同一套语义） */
function hookIcon(post: NonNullable<DeployLogEntry['postUpload']>): Component {
  if (post.status === 'success') return Check
  if (post.status === 'skipped') return Minus
  return X
}

function scriptText(post: NonNullable<DeployLogEntry['postUpload']>): string {
  const noun = post.kind === 'command' ? '命令' : '脚本'
  if (post.status === 'skipped') return `${noun} 跳过`
  if (post.exitCode === null) return `${noun} 无退出码`
  return `${noun} 退出码 ${post.exitCode}`
}

/** 上传前 + 上传后两个阶段的结果标题（只有配置过的那段才有内容） */
function scriptTitleAll(log: DeployLogEntry): string {
  const parts: string[] = []
  if (log.preUpload) parts.push(`上传前：${scriptTitle(log.preUpload)}`)
  if (log.postUpload) parts.push(`上传后：${scriptTitle(log.postUpload)}`)
  return parts.join('\n')
}

function scriptTitle(post: NonNullable<DeployLogEntry['postUpload']>): string {
  const lines = [scriptText(post)]
  if (post.remotePath) lines.push(`远端：${post.remotePath}`)
  if (post.uploaded === false) lines.push('本次未重传（内容一致）')
  if (post.message) lines.push(post.message)
  if (post.stderr) lines.push(`stderr：${post.stderr}`)
  if (post.stdout) lines.push(`stdout：${post.stdout}`)
  return lines.join('\n')
}

/**
 * 文件行 → 文件树行路径；null 表示不能定位（属于其他项目 / 伪条目 / 没打开项目）。
 *
 * 判据全在 `fileRevealPath` 里（统一成与主进程 path.join 一致的形态），
 * 这里只负责把日志条目的两个来源字段传进去。
 */
function revealPathOf(log: DeployLogEntry, detail: DeployDetail): string | null {
  return fileRevealPath(projectStore.projectPath, {
    projectRoot: log.projectRoot,
    relativePath: detail.relativePath
  })
}

/** 行标题：完整路径 + 能否定位的原因（列表里的路径是缩短过的） */
function filePathTitle(log: DeployLogEntry, detail: DeployDetail): string {
  if (revealPathOf(log, detail)) return `${detail.relativePath}\n点击在文件树中定位`
  const reason = log.projectRoot ? '这条记录属于其他项目' : '没有打开项目'
  return `${detail.relativePath}\n${reason}，无法定位`
}

/** 点击文件行：切到文件树并交给它展开父目录、选中该行（在那边才拿得到行节点） */
async function revealFile(log: DeployLogEntry, detail: DeployDetail): Promise<void> {
  const target = revealPathOf(log, detail)
  if (!target) {
    // 不用 disabled 属性：它在 Chromium 下不派发 click、也不弹 title，
    // 用户只会看到“点不动也没解释”。用 aria-disabled + 点击提示把原因说清。
    if (!projectStore.projectPath) toastError('没有打开项目，无法定位')
    else toastError('这条记录属于其他项目，无法定位')
    return
  }
  const root = projectStore.projectPath
  const hit = root ? await filesStore.resolveTreePath(root, target) : null
  if (!hit?.exact) {
    // 未命中就不跳：留在日志所在的视图并说明原因（不把用户带到别的位置）
    toastError('无法在文件树中定位，文件不存在')
    return
  }
  filesStore.requestRevealInTree(hit.path)
  uiStore.switchView('filetree')
}

/** 错误文本不是路径：按字符保留开头（错误码/首因通常在前），不要按 / 分段 */
function truncateText(text: string, maxChars = 60): string {
  return text.length <= maxChars ? text : text.slice(0, maxChars - 1) + '…'
}

// 完整日期时间：YYYY-MM-DD HH:mm:ss
function formatTime(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/**
 * 日志列表键盘：面板只保留「表头」一个 Tab 停靠点（DESIGN §6），
 * 列表内部用 ↑/↓ 移动、Enter/空格 展开——否则条目 tabindex=-1 就真的谁都到不了。
 */
function onLogListKeydown(event: KeyboardEvent): void {
  const list = Array.from(document.querySelectorAll<HTMLElement>('.log-entry'))
  if (list.length === 0) return
  const active = document.activeElement as HTMLElement | null
  const current = active?.closest?.<HTMLElement>('.log-entry') ?? null
  if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
    if (!current) return
    event.preventDefault()
    toggleLog(current.dataset.taskId ?? '')
    return
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const index = current ? list.indexOf(current) : -1
  let next = 0
  if (event.key === 'ArrowUp') next = index < 0 ? list.length - 1 : Math.max(index - 1, 0)
  else if (event.key === 'End') next = list.length - 1
  else if (event.key === 'ArrowDown') next = index < 0 ? 0 : Math.min(index + 1, list.length - 1)
  list[next]?.focus()
}
</script>

<template>
  <div class="log-panel" data-focus-zone :class="{ expanded: uiStore.logPanelExpanded, collapsed: !uiStore.logPanelExpanded }">
    <div
      class="log-header"
      role="button"
      tabindex="0"
      :aria-expanded="uiStore.logPanelExpanded"
      @click="uiStore.toggleLogPanel()"
      @keydown.enter.prevent="uiStore.toggleLogPanel()"
      @keydown.space.prevent="uiStore.toggleLogPanel()"
    >
      <component :is="uiStore.logPanelExpanded ? ChevronDown : ChevronRight" :size="14" />
      <span>上传日志</span>
      <span v-if="hasLogs" class="log-count">({{ deployStore.deployLogs.length }})</span>
      <IconButton
        v-if="hasLogs && uiStore.logPanelExpanded"
        class="clear-btn"
        size="sm"
        tabindex="-1"
        label="清空日志"
        @click.stop="confirmClear = true"
      >
        <Trash :size="14" />
      </IconButton>
    </div>
    <div v-if="uiStore.logPanelExpanded" class="log-content" @keydown="onLogListKeydown">
      <EmptyState v-if="!hasLogs" text="暂无上传记录" size="inline" />
      <div v-for="log in deployStore.deployLogs" :key="log.taskId">
        <div
          class="log-entry"
          role="button"
          tabindex="-1"
          :data-task-id="log.taskId"
          :aria-expanded="expandedLogs.has(log.taskId)"
          @click="toggleLog(log.taskId)"
        >
          <span class="expand-arrow">
            <component :is="expandedLogs.has(log.taskId) ? ChevronDown : ChevronRight" :size="12" />
          </span>
          <component :is="entryIcon(log)" :size="12" :class="entryClass(log)" />
          <span class="log-time" :title="formatTime(log.timestamp)">{{ formatTime(log.timestamp) }}</span>
          <MetaChip appearance="outline" :tone="originTone(log.origin)" :title="originTitle(log)">{{ originLabel(log.origin) }}</MetaChip>
          <MetaChip v-if="projectLabel(log)" appearance="outline" :title="log.projectRoot ?? ''">{{ projectLabel(log) }}</MetaChip>
          <!-- 上次会话留下的记录：与实时条目区分（不外加一列，挂在既有行尾不易溢出） -->
          <MetaChip v-if="deployStore.isHistoryEntry(log.taskId)" appearance="outline" title="上次会话的记录（已保存到本地，保留 30 天）">历史</MetaChip>
          <span class="log-target">→ {{ log.targetName }}</span>
          <span
            class="log-result"
            :class="{ cancelled: log.cancelled }"
            :title="scriptTitleAll(log)"
          >{{ resultText(log) }}</span>
          <span class="log-duration">{{ (log.duration / 1000).toFixed(1) }}s</span>
        </div>

        <div v-if="expandedLogs.has(log.taskId)" class="log-files">
          <!-- 上传前/上传后钩子：两段结果都要看得见（成败、退出码、远端路径），
               而不是只藏在悬停 title 里。 -->
          <div v-if="log.preUpload" class="log-hook-row" :class="log.preUpload.status">
            <component :is="hookIcon(log.preUpload)" :size="10" />
            <MetaChip appearance="outline">上传前</MetaChip>
            <span class="log-hook-text" :title="scriptTitle(log.preUpload)">{{ scriptText(log.preUpload) }}</span>
            <MetaChip v-if="log.preUpload.remotePath" tone="blue" mono :title="log.preUpload.remotePath">{{ pathText(log.preUpload.remotePath) }}</MetaChip>
          </div>
          <div v-for="d in log.details" :key="d.relativePath" class="log-file-row" :class="d.status">
          <component
            :is="d.status === 'success' ? Check : d.status === 'skipped' || d.status === 'cancelled' || d.status === 'interrupted' ? Minus : X"
            :size="10"
          />
          <MetaChip v-if="d.status === 'skipped'" appearance="outline">跳过</MetaChip>
          <MetaChip v-else-if="d.status === 'cancelled'" appearance="outline">未上传</MetaChip>
          <MetaChip v-else-if="d.status === 'interrupted'" appearance="outline">中断</MetaChip>
            <!-- 文件名是「跳到文件树」的入口：本体是按钮（读屏有名字），视觉上仍是行内文本；
                 不可定位时禁用（跨项目/伪条目），标题里说明原因。tabindex=-1 与行内快捷动作一致。 -->
            <button
              type="button"
              class="log-file-path"
              tabindex="-1"
              :aria-disabled="!revealPathOf(log, d) ? 'true' : undefined"
              :title="filePathTitle(log, d)"
              :aria-label="revealPathOf(log, d) ? `在文件树中定位 ${d.relativePath}` : d.relativePath"
              @click.stop="revealFile(log, d)"
            >{{ pathText(d.relativePath) }}</button>
            <span class="log-file-arrow">→</span>
            <MetaChip tone="blue" mono :title="d.remotePath">{{ pathText(d.remotePath) }}</MetaChip>
            <span v-if="d.error" class="log-file-error" :title="d.error">{{ truncateText(d.error) }}</span>
          </div>
          <!-- 上传后钩子排在文件列表之后：明细顺序与实际时序一致（上传前 → 文件 → 上传后） -->
          <div v-if="log.postUpload" class="log-hook-row" :class="log.postUpload.status">
            <component :is="hookIcon(log.postUpload)" :size="10" />
            <MetaChip appearance="outline">上传后</MetaChip>
            <span class="log-hook-text" :title="scriptTitle(log.postUpload)">{{ scriptText(log.postUpload) }}</span>
            <MetaChip v-if="log.postUpload.remotePath" tone="blue" mono :title="log.postUpload.remotePath">{{ pathText(log.postUpload.remotePath) }}</MetaChip>
          </div>

          <!-- 明细超上限时如实说明：否则用户会以为“只传了这些文件” -->
          <div v-if="log.detailsDropped" class="log-file-note">
            另有 {{ log.detailsDropped }} 个文件未逐条记录（超出单条日志上限，计数以上方汇总为准）
          </div>
        </div>
      </div>
    </div>

    <!-- 清空日志：一键就抹掉全部记录太容易误触，先确认 -->
    <ConfirmDialog
      v-if="confirmClear"
      title="清空上传日志"
      confirm-text="清空"
      danger
      width="400px"
      @confirm="doClearLogs"
      @cancel="confirmClear = false"
    >
      本项目的 {{ deployStore.deployLogs.length }} 条记录会被清除（含已保存到本地的历史），且无法恢复。
    </ConfirmDialog>
  </div>
</template>

<style scoped>
.log-panel { border-top: 1px solid var(--border); flex-shrink: 0; }
.log-panel.collapsed { height: auto; }
.log-header { display: flex; align-items: center; gap: 4px; padding: 4px 12px; background: var(--bg2); cursor: pointer; font-size: 12px; color: var(--fg); }
.log-header:active { background: var(--bg4); }
.log-header:hover { background: var(--bg3); }
/*
 * 面板底部这一片（上传日志条带 + 日志条目）是**行**，焦点只画上下两条 2px 边：
 * - 满宽条带画整圈时，左右两条竖边贴着窗口边缘，看起来像多出来的边框；
 * - 行式焦点（上下边）与列表行、状态栏状态项保持同一套语言。
 * 用 inset 阴影：不占布局、不引起行高跳动。
 */
.log-header:focus-visible,
.log-entry:focus-visible {
  outline: none;
  box-shadow: inset 0 2px 0 var(--status-bar), inset 0 -2px 0 var(--status-bar);
}
.log-count { color: var(--fg2); font-size: 11px; }
/* 视觉由 IconButton 提供；.clear-btn 只负责贴右 */
.clear-btn { margin-left: auto; }
/*
 * 高 200px 只在“够高”的窗口成立。窗口只有 480 高时，日志面板 + 顶栏 + 状态栏吃掉一半，
 * 左侧三个视图标签（每个 52px）就装不下了——表现为标签溢出到不可滚动的容器外（隐形可点击带）。
 * 窗口矮时让日志让位（导航优先）：面板封顶 120px，标签也压到 44px。
 */
.log-content { max-height: 200px; overflow-y: auto; background: var(--bg); padding: 4px 12px; user-select: text; }
@media (max-height: 560px) {
  .log-content { max-height: 120px; }
}
.log-entry { display: flex; align-items: center; gap: 4px; padding: 4px 0; font-size: 12px; color: var(--fg); border-bottom: 1px solid var(--bg3); cursor: pointer; }
.log-entry:active { background: var(--bg3); }
.log-entry:hover { background: var(--bg2); }
.log-entry:last-child { border-bottom: none; }
.success { color: var(--green); }
.error { color: var(--red); }
.cancelled { color: var(--yellow); }
/* 上传成功但钩子失败：警告色（与取消同为黄，文案不同） */
.warn { color: var(--yellow-text); }
/* 跳过：中性色。用红字会把「没匹配目录映射」误报成「传失败了」 */
.skipped { color: var(--fg2); }
/* 时间是固定宽度的短串，永远不该折行（窄窗 + 日志面板出滚动条时曾被压成两行） */
.log-time { color: var(--fg2); white-space: nowrap; flex: 0 0 auto; }
.log-target { color: var(--blue); max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* 结果串是扫视的落点：失败用 --red-text（--red 在 --bg2 上只有 4.26:1，11px 不够） */
.log-result { color: var(--fg); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.log-entry.error .log-result { color: var(--red-text); }
.log-result.cancelled { color: var(--yellow); }
/* 与清空按钮同理：只吃掉左侧剩余空间，贴在行尾（此前 margin:auto 导致居中） */
.log-duration { color: var(--fg2); margin: 0 0 0 auto; font-variant-numeric: tabular-nums; }
.expand-arrow { width: 14px; color: var(--fg2); flex-shrink: 0; }

.log-files { padding: 4px 0 4px 24px; }
.log-file-row { display: flex; align-items: center; gap: 4px; padding: 4px 0; font-size: 11px; }
/* 钩子结果行：成功用绿、失败用 --red-text（11px 下 --red 对比度不够）、跳过中性 */
.log-hook-row { display: flex; align-items: center; gap: 4px; padding: 4px 0; font-size: 11px; }
.log-hook-row.success { color: var(--green); }
.log-hook-row.failed { color: var(--red-text); }
.log-hook-row.skipped { color: var(--fg2); }
.log-hook-text { color: inherit; }
.log-file-row.success { color: var(--fg2); }
/* 11px 正文不能用 --red/--yellow：hover 底色（--bg2）上只有 ~4.3:1 */
.log-file-row.failed { color: var(--red-text); }
.log-file-row.skipped { color: var(--fg2); }
.log-file-row.cancelled { color: var(--yellow-text); }
.log-file-row.interrupted { color: var(--yellow-text); }
/* 文件路径按钮：清掉 button 的默认外观，保持与相邻文字同一行同一字号 */
.log-file-path {
  /* 点击目标是整行高（垂直方向不靠文字行高）：DESIGN §8 要求点击区 ≥ 20×20，
     而日志行只有 11px 字。横向短名靠 min-width 兜底，长路径本来就超 20。 */
  display: inline-flex;
  align-items: center;
  align-self: stretch;
  min-height: 20px;
  min-width: 20px;
  padding: 0;
  background: transparent;
  border: none;
  color: var(--fg);
  font-size: 11px;
  line-height: inherit;
  text-align: left;
  cursor: pointer;
}
/* 用 aria-disabled 而不是 :disabled（元素已不用 disabled），否则悬停会把“不可定位”渲染得比可点更像可点 */
.log-file-path:hover:not([aria-disabled='true']) { color: var(--accent-text); text-decoration: underline; }
/* 不可定位（跨项目/伪条目）保持普通文字观感，不给人“可点”的错觉 */
/* 不可定位：保留可点线索（虚线），但降到次要色 —— 同时保留 title 说明原因（:disabled 在 Chromium 下不弹 tooltip） */
.log-file-path[aria-disabled='true'] { color: var(--fg2); cursor: default; text-decoration: underline dotted var(--border2); }
.log-file-path:not([aria-disabled='true']) { text-decoration: underline dotted var(--border2); text-underline-offset: 2px; }
.log-file-arrow { color: var(--fg2); margin: 0 4px; }
/* 不再用 max-width + text-overflow 二次截断：省略只在 pathText 里做一次 */
.log-file-error { color: var(--red-text); margin: 4px; }
/* 截断说明：中性色，不抢错误/成功的语义色 */
.log-file-note { padding: 4px 0; font-size: 11px; color: var(--fg2); }
</style>
