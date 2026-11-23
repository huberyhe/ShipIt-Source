/**
 * 渲染层 files store：「在文件树里定位」请求的排队与消费。
 *
 * 这条链路是跨组件的（上传日志点击 → store 排队 → 文件树消费），
 * 契约很简单但易错：请求只能被消费一次、同一路径连点两次也要能再次触发。
 */
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { useFilesStore } from './files'

beforeEach(() => {
  setActivePinia(createPinia())
  // 渲染层只用 window.deployApi 读树，这里给最小桩（无需 jsdom）
  ;(globalThis as unknown as { window: unknown }).window = {
    deployApi: {
      getFileTree: async (rootPath: string) => ({ rootPath, rootName: 'app', children: [], totalFiles: 0 }),
      expandDirectory: async () => [],
      dispatchEvent: () => true
    }
  }
})

const revealOf = (path: string) => ({ path, seq: expect.any(Number) })

describe('files store（定位请求）', () => {
  it('排队后能被取走一次，再取为空（不重放）', () => {
    const files = useFilesStore()
    files.requestRevealInTree('D:\\work\\app\\src\\a.ts')
    expect(files.pendingReveal).toEqual(revealOf('D:\\work\\app\\src\\a.ts'))
    expect(files.takeRevealRequest()).toEqual(revealOf('D:\\work\\app\\src\\a.ts'))
    expect(files.pendingReveal).toBeNull()
    expect(files.takeRevealRequest()).toBeNull()
  })

  it('同一路径连点两次也要重新触发（watch 依赖值变化）', () => {
    const files = useFilesStore()
    files.requestRevealInTree('D:\\work\\app\\a.ts')
    const first = files.takeRevealRequest()
    files.requestRevealInTree('D:\\work\\app\\a.ts')
    const second = files.takeRevealRequest()
    expect(second?.path).toBe(first?.path)
    expect(second?.seq).not.toBe(first?.seq)
  })

  it('空路径不排队（不会触发一次注定失败的定位）', () => {
    const files = useFilesStore()
    files.requestRevealInTree('   ')
    expect(files.pendingReveal).toBeNull()
  })

  it('换项目时清掉待定位请求（旧路径对新树没有意义）', async () => {
    const files = useFilesStore()
    await files.loadFileTree('D:\\work\\app')
    files.requestRevealInTree('D:\\work\\app\\a.ts')
    await files.loadFileTree('D:\\work\\other')
    expect(files.pendingReveal).toBeNull()
  })

  it('同一项目重复加载不清掉请求（刷新不该吞掉用户的点击）', async () => {
    const files = useFilesStore()
    await files.loadFileTree('D:\\work\\app')
    files.requestRevealInTree('D:\\work\\app\\a.ts')
    await files.loadFileTree('D:\\work\\app')
    expect(files.pendingReveal).toEqual(revealOf('D:\\work\\app\\a.ts'))
  })

  it('展开态与子项缓存按路径键归一（分隔符/大小写不同也算同一个目录）', () => {
    const files = useFilesStore()
    files.setDirExpanded('D:\\work\\app\\src', true)
    expect(files.isDirExpanded('d:/WORK/app/Src')).toBe(true)
    files.setDirChildren('D:\\work\\app\\src', [])
    expect(files.getDirChildren('d:/work/app/src')).toEqual([])
  })
})