/**
 * 路径换算：把「上传日志里的相对路径」翻译成文件树里的行路径。
 *
 * 为什么不能直接拼字符串：
 * - 文件树的行路径来自主进程 `path.join`（Windows 下统一是 `\`）；
 * - 日志里的 `relativePath` 来自 `path.relative`（同平台分隔符，但跨端/历史记录可能是 `/`）。
 * 这里统一成「与 path.join 一致」的形态，比较时再按平台决定是否忽略大小写，
 * 否则 `D:/proj\src\a.ts` 与 `D:\proj\src\a.ts` 会被当成两个文件。
 */

/** 盘符（`C:\`）或 UNC（`\\host\share`）：这类路径的分隔符是 `\` */
function isWindowsStyle(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\')
}

/** 绝对路径（盘符 / UNC / POSIX 根）：日志里不该出现，出现即不参与定位 */
function isAbsoluteLike(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\') || value.startsWith('/')
}

/**
 * 归一成与 `path.join` 一致的形态（Windows 用 `\`，其余用 `/`），并去掉多余分隔符。
 * 根（`C:\`、`/`）保留自己的分隔符，其余去掉尾部多余分隔符。
 */
export function normalizeTreePath(raw: string): string {
  const value = String(raw ?? '').trim()
  if (!value) return ''
  if (isWindowsStyle(value)) {
    const unified = value.replace(/\//g, '\\').replace(/\\{2,}/g, '\\')
    return /^[A-Za-z]:\\$/.test(unified) ? unified : unified.replace(/\\+$/, '')
  }
  const unified = value.replace(/\\/g, '/').replace(/\/{2,}/g, '/')
  return unified.length > 1 ? unified.replace(/\/+$/, '') : unified
}

/** 比较用的键：Windows 路径大小写不敏感（同一文件不能因为盘符大小写被当成两个） */
export function pathKey(raw: string): string {
  const normalized = normalizeTreePath(raw)
  return isWindowsStyle(normalized) ? normalized.toLowerCase() : normalized
}

/** 两个项目根是否指同一个目录 */
export function sameProjectPath(a: string, b: string): boolean {
  const key = pathKey(a)
  return key.length > 0 && key === pathKey(b)
}

/** 相对路径拼成绝对路径（分隔符与 root 一致；空值/全分隔符返回 root） */
export function joinProjectPath(root: string, relativePath: string): string {
  const base = normalizeTreePath(root)
  if (!base) return ''
  const sep = isWindowsStyle(base) ? '\\' : '/'
  const head = base.replace(/[\\/]+$/, '')
  const parts = String(relativePath ?? '')
    .split(/[\\/]+/)
    .filter(Boolean)
  if (parts.length === 0) return base
  return [head, ...parts].join(sep)
}

/**
 * 单个名称的比较键：Windows 项目下不区分大小写。
 *
 * 不能直接用 `pathKey(name)`：它按“路径形态”判断是否 Windows 风格，而裸名字（没有盘符）
 * 永远会被当成 POSIX → 变成大小写敏感。git 记录的 `Ext_Plugins` 与 readdir 的 `ext_plugins`
 * 在 Windows 上是同一个目录，尺寸不一致就会“明明有却找不到”。
 */
export function nameKey(name: string, root: string): string {
  const value = String(name ?? '')
  const windows = /^[A-Za-z]:[\\/]/.test(root) || String(root ?? '').startsWith('\\\\')
  return windows ? value.toLowerCase() : value
}

/**
 * 目标相对项目根的**段列表**（用于按树实际子项逐级下钻）。
 *
 * 为什么不用字符串匹配：树里的行路径来自 `path.join`（可能带 8.3 短名、大小写不同），
 * 而外部来源（Git 变更、上传日志）给的只是相对路径。按段名逐级匹配才能和“屏幕上真实存在的行”对齐。
 */
export function relativeSegments(root: string, absPath: string): string[] {
  const base = normalizeTreePath(root)
  const target = normalizeTreePath(absPath)
  if (!base || !target) return []
  const sep = isWindowsStyle(base) ? '\\' : '/'
  const head = base.replace(/[\\/]+$/, '')
  const prefix = head === '' ? sep : `${head}${sep}`
  if (!pathKey(target).startsWith(pathKey(prefix))) return []
  return target
    .slice(prefix.length)
    .split(/[\\/]+/)
    .filter(Boolean)
}

/** 日志文件行的来源信息（只读，字段来源见 DeployLogEntry/DeployDetail） */
export interface RevealSource {
  /** 这条记录属于哪个项目（缺省时按当前项目尽力定位） */
  projectRoot?: string
  /** 相对项目根的文件路径（正/反斜杠都可能） */
  relativePath?: string
}

/**
 * 日志文件行 → 文件树行路径；返回 `null` 表示不该提供「定位」。
 *
 * 拒绝的情形（都是"定位到不存在的行"的确定来源）：
 * - 没有打开项目，或没有相对路径；
 * - 伪条目（如 `(上传请求失败)`）：不是真实文件；
 * - 绝对路径或带 `..`：不保证落在项目内；
 * - 记录属于**别的项目**：在 A 项目的树里找 B 项目的文件，只会跳到空白。
 */
export function fileRevealPath(projectPath: string | null | undefined, source: RevealSource): string | null {
  const root = String(projectPath ?? '').trim()
  const relative = String(source.relativePath ?? '').trim()
  if (!root || !relative) return null
  // 伪条目：半角 `(上传请求失败)` 与全角 `（任务未完成）` 都过滤掉，否则会把提示文本当成可点的文件名
  if (/^[(（]/.test(relative)) return null
  if (isAbsoluteLike(relative)) return null
  const logRoot = String(source.projectRoot ?? '').trim()
  if (logRoot && !sameProjectPath(logRoot, root)) return null
  const parts = relative.split(/[\\/]+/).filter(Boolean)
  if (parts.length === 0 || parts.includes('..')) return null
  return joinProjectPath(root, relative)
}
