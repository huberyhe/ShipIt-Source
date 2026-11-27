import { describe, expect, it } from 'vitest'
import { ROW_SELECTOR, rowOf } from './row-target'

/** 构造一个最小 DOM（vitest 跑在 node 环境，没有 jsdom；用假的 closest 即可覆盖选择器逻辑） */
function fakeElement(matched: string | null): Element {
  return {
    closest: (selector: string) => {
      // 只断言“用了正确的选择器”，不被实现细节绑死
      if (!selector.includes('data-path') || !selector.includes('data-hash')) return null
      return matched ? ({ dataset: { path: matched } } as unknown as Element) : null
    }
  } as unknown as Element
}

describe('rowOf（Ctrl+空格 转发时如何找“当前行”）', () => {
  it('选择器必须同时覆盖文件树/变更树的 data-path 与提交行的 data-hash', () => {
    expect(ROW_SELECTOR).toContain('data-path')
    expect(ROW_SELECTOR).toContain('data-hash')
  })

  it('命中行时返回该元素', () => {
    const row = rowOf(fakeElement('abc123'))
    expect(row).not.toBeNull()
  })

  it('没有行（点过空白/容器）返回 null，由调用方决定是否把焦点还给内容区', () => {
    expect(rowOf(fakeElement(null))).toBeNull()
    expect(rowOf(null)).toBeNull()
    expect(rowOf(undefined)).toBeNull()
  })

  it('传入没有 closest 的对象不抛错（防御非元素输入）', () => {
    expect(rowOf({} as Element)).toBeNull()
  })
})