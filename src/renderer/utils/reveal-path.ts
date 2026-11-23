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
 * 目标文件的各级父目录（自上而下，不含文件本身），用于逐级展开文件树。
 *
 * 保留**原始大小写**：树里已展开目录的键来自 `path.join` 的结果，
 * 若是拿小写化的比较键去置展开态，节点会因为键不匹配而"展开了却看不见"。
 */
export function parentDirsOf(root: string, absPath: string): string[] {
  const base = normalizeTreePath(root)
  const target = normalizeTreePath(absPath)
  if (!base || !target) return []
  const sep = isWindowsStyle(base) ? '\\' : '/'
  const head = base.replace(/[\\/]+$/, '')
  const prefix = head === '' ? sep : `${head}${sep}`
  // 只在项目内逐级展开：越界路径（理论上游不会出现）不碰
  if (!pathKey(target).startsWith(pathKey(prefix))) return []
  const parts = target
    .slice(prefix.length)
    .split(/[\\/]+/)
    .filter(Boolean)
  const dirs: string[] = []
  let current = head
  for (let i = 0; i < parts.length - 1; i++) {
    current = `${current}${sep}${parts[i]}`
    dirs.push(current)
  }
  return dirs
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