/**
 * 两个树视图（文件树 / Git 变更）右键菜单共用的「路径类」动作。
 *
 * 为什么要有这一份：复制相对路径、复制绝对路径、在资源管理器中打开，
 * 在两处菜单里语义完全一致（只是路径来源不同），各写一份必然漂移
 * （比如一处忘了把 `\` 归一成 `/`，复制出来的相对路径就跟 Git 输出不同）。
 */
import { toastError, toastSuccess } from './toast'
import { shortcutLabel } from './shortcuts'
import { Copy, FileCode, FolderOpen, LocateFixed, Server, Wrench } from 'lucide-vue-next'
import type { ContextMenuItem } from '../types/context-menu'

/** 复制文本到剪贴板；失败必须可见（剪贴板被占用/无权限时不能静默） */
export async function copyToClipboard(text: string, label = '路径'): Promise<void> {
  if (!text) {
    toastError('没有可复制的路径')
    return
  }
  try {
    await navigator.clipboard.writeText(text)
    toastSuccess(`已复制${label}`)
  } catch (error) {
    // 剪贴板失败常是英文 DOMException（NotAllowedError 等）：不把英文原样抛给用户
    const raw = error instanceof Error ? error.message : String(error)
    toastError(`复制失败，${/NotAllowed|denied/i.test(raw) ? '剪贴板不可用' : '请重试'}`)
  }
}

/**
 * 树视图右键菜单的**唯一定义处**（文件树 / Git 变更共用）。
 *
 * 为什么必须只有一份：两处菜单如果各自拼一遍，顺序、分组、措辞迟早漂——
 * 用户在两处右键得到的“肌肉记忆”就不成立了。
 *
 * 约定：**不支持的动作不隐藏，而是置灰**（`disabled: true`），
 * 这样同一行类型在任意视图里菜单位置稳定，用户也能看出“这里本来有这个能力”。
 */
export interface TreeMenuContext {
  /** 能否上传（已删除的文件不能） */
  canUpload: boolean
  /** 能否查看差异（仅 Git 变更里的文件；已删除文件也能看——git diff HEAD 会给出被删内容） */
  canDiff: boolean
  /** 能否定位到文件树（Git 变更行；文件树自身/项目根分组行不行） */
  canReveal: boolean
  /** 相对路径（目录已带尾分隔符） */
  relativePath: string
  /** 绝对路径（目录已带尾分隔符） */
  absolutePath: string
  actions: {
    uploadSelection: () => void
    uploadTo: () => void
    showDiff: () => void
    revealInTree: () => void
  }
  /** 是否已删除（决定“显示”是否可用：磁盘上没这个文件） */
  deleted?: boolean
}

/**
 * 菜单归属的视图。
 *
 * 统一的边界是**一个视图内**：同一视图里所有行类型菜单结构固定（不支持的项置灰）；
 * 但跨视图不要求一致 —— 文件树里根本不存在「查看差异 / 在文件树中定位」，
 * 这两项就不该出现（否则是拿别的视图的功能填空）。
 */
export type TreeMenuView = 'filetree' | 'gitchanges'

/** 统一顺序（按视图）：上传组 ｜ 只读组（复制相对/绝对 → 在资源管理器中显示） */
export function buildTreeMenuItems(view: TreeMenuView, ctx: TreeMenuContext): ContextMenuItem[] {
  const reason = (why: string) => ({ disabled: true, title: why })
  return [
    {
      label: '上传所选',
      icon: Wrench,
      shortcut: shortcutLabel('uploadSelection'),
      ...(ctx.canUpload ? { action: ctx.actions.uploadSelection } : reason('该项无法上传'))
    },
    {
      label: '上传到',
      icon: Server,
      shortcut: shortcutLabel('uploadTo'),
      ...(ctx.canUpload ? { action: ctx.actions.uploadTo } : reason('该项无法上传'))
    },
    { label: 'separator' },
    // Git 变更视图专属：文件树里没有“差异”也没有“定位到文件树”这回事
    ...(view === 'gitchanges'
      ? [
          {
            label: '查看差异',
            icon: FileCode,
            ...(ctx.canDiff ? { action: ctx.actions.showDiff } : reason('只有已修改的文件可以查看差异'))
          },
        ]
      : []),
    {
      label: '复制相对路径',
      icon: Copy,
      ...(ctx.relativePath ? { action: () => void copyToClipboard(ctx.relativePath, '相对路径') } : reason('没有相对路径'))
    },
    {
      label: '复制绝对路径',
      icon: Copy,
      ...(ctx.absolutePath ? { action: () => void copyToClipboard(ctx.absolutePath, '绝对路径') } : reason('没有绝对路径'))
    },
    // 定位紧跟在“在资源管理器中显示”之前：两个都是“去哪里看这个东西”，放在一起
    ...(view === 'gitchanges'
      ? [
          {
            label: '在文件树中定位',
            icon: LocateFixed,
            ...(ctx.canReveal ? { action: ctx.actions.revealInTree } : reason('当前位置没有可定位的目标'))
          }
        ]
      : []),
    {
      label: '在资源管理器中显示',
      icon: FolderOpen,
      ...(ctx.absolutePath && !ctx.deleted
        ? { action: () => void revealInExplorer(ctx.absolutePath) }
        : reason(ctx.deleted ? '文件已删除' : '没有可显示的路径'))
    }
  ]
}

/**
 * 目录路径补上结尾分隔符（文件不加）。
 *
 * 为什么需要：粘到终端/脚本里时 `src/components` 与 `src/components/` 语义不同
 * （后者才明确是目录）；相对路径统一用 `/`（与 Git 输出一致），
 * 绝对路径则保留它自己的分隔符风格（Windows 上补 `\\`，否则 `D:\\a\\b/` 很怪）。
 */
export function withDirSuffix(path: string, isDirectory: boolean): string {
  const value = String(path ?? '')
  if (!value || !isDirectory) return value
  if (value.endsWith('/') || value.endsWith('\\')) return value
  return value + (value.includes('\\') ? '\\' : '/')
}

/**
 * 在资源管理器中定位绝对路径。
 * 失败时把原因说清（路径已删除/被占用），不做“点了没反应”。
 */
export async function revealInExplorer(absPath: string): Promise<void> {
  // 空路径（如仓库分组行 '/'）也要给反馈：静默 return 就是“点了没反应”
  if (!absPath) {
    toastError('无法在资源管理器中打开，路径无效')
    return
  }
  try {
    await window.deployApi.revealInExplorer(absPath)
  } catch (error) {
    const message = String((error as { message?: string })?.message ?? error)
    // IPC 包装会带 "Error invoking remote method '…': " 前缀，剥掉再说人话
    const reason = message.replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, '')
    // 主进程侧的失败信息本身不带路径（“路径不存在”/“只能定位绝对路径”），直接用
    // 与“定位”失败保持同一句式：`动作，原因`（逗号分隔、无冒号、不带路径）
    toastError(reason ? `无法在资源管理器中打开，${reason}` : '无法在资源管理器中打开')
  }
}