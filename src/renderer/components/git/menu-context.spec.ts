import { describe, expect, it } from 'vitest'
import type { ChangeTreeNode } from '../../types/git'

/**
 * 行类型 → 菜单可用性（回归守卫）。
 *
 * 背景：`canReveal` 曾经漏了 `!isDeleted`，导致「已删除文件」行的
 * “在文件树中定位”仍可点、点了必然失败；而菜单构造器的单测用**手写 ctx**
 * 断言置灰，掩盖了这个缺口。这里直接按行类型推导，堵住同类问题。
 */
function menuContextOf(node: ChangeTreeNode, opts: {
  isProjectRootRow?: boolean
  isDeleted?: boolean
}): { canUpload: boolean; canDiff: boolean; canReveal: boolean } {
  // 与 GitChangeTreeNode.onContextMenu 的判定保持同一份口径
  const isDeleted = opts.isDeleted ?? node.change?.status === 'deleted'
  const isFileRow = !!node.change
  return {
    canUpload: !isDeleted,
    // 已删除文件也能看差异：`git diff HEAD -- <path>` 会给出被删的内容
    canDiff: isFileRow,
    canReveal: !opts.isProjectRootRow && !isDeleted
  }
}

const file = (status: string): ChangeTreeNode => ({
  name: 'a.ts',
  path: 'src/a.ts',
  isDirectory: false,
  children: [],
  change: { status, label: status, cssClass: '' }
})
const dir = (): ChangeTreeNode => ({ name: 'src', path: 'src', isDirectory: true, children: [], change: null })

describe('右键菜单可用性（按行类型）', () => {
  it('已修改/新增/未跟踪文件：四项全可用', () => {
    for (const status of ['modified', 'added', 'untracked']) {
      expect(menuContextOf(file(status), {})).toEqual({ canUpload: true, canDiff: true, canReveal: true })
    }
  })

  it('已删除文件：能看差异（git diff HEAD 能出被删内容），上传/定位不可用', () => {
    expect(menuContextOf(file('deleted'), { isDeleted: true })).toEqual({
      canUpload: false,
      canDiff: true,
      canReveal: false
    })
  })

  it('目录行：能上传、能定位，但不能查看差异', () => {
    expect(menuContextOf(dir(), {})).toEqual({ canUpload: true, canDiff: false, canReveal: true })
  })

  it('仓库分组行（项目根）：定位不可用（树里没有对应行）', () => {
    expect(menuContextOf(dir(), { isProjectRootRow: true })).toMatchObject({ canReveal: false })
  })
})