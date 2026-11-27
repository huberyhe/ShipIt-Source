/**
 * 「当前行」的定位规则（唯一来源）。
 *
 * 为什么单独抽出来：主进程会把 `Ctrl+空格` 抢注再转发给渲染层，
 * 渲染层需要从 `document.activeElement` 找到“当前行”并派发一次等价的按键。
 *
 * 之前这里只认 `[data-path]`（文件树 / Git 变更树的行），
 * 而 **Git 日志的提交行是 `data-hash`** —— 在日志页按 Ctrl+空格时找不到行，
 * 逻辑转而把焦点送给内容区容器，表现为“焦点不见了、也没选中”。
 */
export const ROW_SELECTOR = '[data-path], [data-hash]'

/** 从任意元素向上找“行”；找不到返回 null */
export function rowOf(el: Element | null | undefined): HTMLElement | null {
  if (!el || typeof (el as Element).closest !== 'function') return null
  return (el as Element).closest<HTMLElement>(ROW_SELECTOR)
}