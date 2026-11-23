/**
 * 路径口径工具（前端与主进程共用）。
 *
 * DFX-PORT-001：对外输出的相对路径统一为正斜杠，避免同一路径在 plan 与 deploy 结果里
 * 呈现为 `dist/a.js` 与 `dist\a.js` 两种写法。
 */

/** 反斜杠归一为正斜杠 */
export function toSlashes(value: string): string {
  return value.replace(/\\/g, '/')
}

/**
 * 项目键（上传日志按项目分桶的唯一依据）。
 *
 * 只做**纯词法**归一：Windows 形态（盘符 / UNC）统一成反斜杠并小写（大小写不敏感），
 * 其余统一成正斜杠并保留大小写。不做 `..` 折叠与真实路径解析 —— 那是作用域判定
 * （`project-context`）的事，两者职责不同，不要混用。
 *
 * 落盘时会把这个键一起写进日志条目：将来归一化口径变化时，历史不会被“重新分桶”。
 */
export function normalizeProjectKey(raw: string): string {
  const value = String(raw ?? '').trim()
  if (!value) return ''
  const windows = /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\')
  const unified = windows
    ? value.replace(/\//g, '\\').replace(/\\{2,}/g, '\\')
    : value.replace(/\\/g, '/').replace(/\/{2,}/g, '/')
  const trimmed = unified.length > 1 ? unified.replace(/[\\/]+$/, '') : unified
  return windows ? (trimmed || unified).toLowerCase() : trimmed || unified
}
