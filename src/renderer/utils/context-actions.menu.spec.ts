import { describe, expect, it } from 'vitest'
import { buildTreeMenuItems } from './context-actions'

/** 忽略动作实现，只看结构与可用性 */
const ctx = (over: Partial<Parameters<typeof buildTreeMenuItems>[1]> = {}) => ({
  isDirectory: false,
  canUpload: true,
  canDiff: true,
  canReveal: true,
  relativePath: 'src/a.ts',
  absolutePath: 'D:\\work\\app\\src\\a.ts',
  deleted: false,
  actions: {
    uploadSelection: () => undefined,
    uploadTo: () => undefined,
    showDiff: () => undefined,
    revealInTree: () => undefined
  },
  ...over
})

const labels = (items: ReturnType<typeof buildTreeMenuItems>) => items.map((item) => item.label)

describe('buildTreeMenuItems（视图内统一，不跨视图）', () => {
  it('文件树：没有「查看差异 / 在文件树中定位」这两项', () => {
    const items = labels(buildTreeMenuItems('filetree', ctx()))
    expect(items).toEqual([
      '上传所选',
      '上传到',
      'separator',
      '复制相对路径',
      '复制绝对路径',
      '在资源管理器中显示'
    ])
    expect(items).not.toContain('查看差异')
    expect(items).not.toContain('在文件树中定位')
  })

  it('Git 变更：固定 8 项（含查看差异与定位）', () => {
    expect(labels(buildTreeMenuItems('gitchanges', ctx()))).toEqual([
      '上传所选',
      '上传到',
      'separator',
      '查看差异',
      '复制相对路径',
      '复制绝对路径',
      '在文件树中定位',
      '在资源管理器中显示'
    ])
  })

  it('同一视图内不支持的动作置灰而不是消失', () => {
    const items = buildTreeMenuItems('gitchanges', ctx({ canUpload: false, canDiff: false, canReveal: false }))
    expect(labels(items)).toHaveLength(8)
    expect(items.filter((item) => item.disabled).map((item) => item.label)).toEqual([
      '上传所选',
      '上传到',
      '查看差异',
      '在文件树中定位'
    ])
  })

  it('已删除的文件：只留复制路径（其余置灰）', () => {
    const items = buildTreeMenuItems(
      'gitchanges',
      ctx({ canUpload: false, canDiff: false, canReveal: false, deleted: true })
    )
    expect(items.filter((item) => item.disabled).map((item) => item.label)).toEqual([
      '上传所选',
      '上传到',
      '查看差异',
      '在文件树中定位',
      '在资源管理器中显示'
    ])
    expect(items.filter((item) => !item.disabled && item.label !== 'separator').map((item) => item.label)).toEqual([
      '复制相对路径',
      '复制绝对路径'
    ])
  })

  it('保留快捷键提示与图标；无路径时复制/显示置灰', () => {
    const items = buildTreeMenuItems('filetree', ctx({ relativePath: '', absolutePath: '' }))
    expect(items.find((item) => item.label === '上传所选')?.shortcut).toBeTruthy()
    expect(items.every((item) => item.label === 'separator' || !!item.icon)).toBe(true)
    expect(items.find((item) => item.label === '复制相对路径')?.disabled).toBe(true)
    expect(items.find((item) => item.label === '在资源管理器中显示')?.disabled).toBe(true)
  })
})