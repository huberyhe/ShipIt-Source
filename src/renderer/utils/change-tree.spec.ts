import { describe, expect, it } from 'vitest'
import { buildChangeTree } from './change-tree'

const changes = [
  { relativePath: 'ext_plugins/sample_202509101/a.py', status: 'modified' },
  { relativePath: 'ext_plugins/sample_202509101/b.py', status: 'added' }
]

describe('buildChangeTree（目录/文件的 path 必须是同一口径）', () => {
  it('单仓库：目录 path = 项目相对路径', () => {
    const tree = buildChangeTree(changes)
    const dir = tree.find((n) => n.name === 'ext_plugins')!
    expect(dir.path).toBe('ext_plugins')
    expect(dir.children[0].name).toBe('sample_202509101')
    expect(dir.children[0].path).toBe('ext_plugins/sample_202509101')
    expect(dir.children[0].children[0].path).toBe('ext_plugins/sample_202509101/a.py')
  })

  it('子仓库（带前缀）：目录 path 必须带上前缀，与文件节点同源', () => {
    const tree = buildChangeTree(
      changes.map((c) => ({ ...c, relativePath: `packages/app/${c.relativePath}` })),
      'packages/app'
    )
    const repoLevel = tree.find((n) => n.name === 'ext_plugins')!
    // 回归点：这里曾错误地写成 'ext_plugins'（少了 packages/app），导致目录定位失败
    expect(repoLevel.path).toBe('packages/app/ext_plugins')
    expect(repoLevel.children[0].path).toBe('packages/app/ext_plugins/sample_202509101')
    expect(repoLevel.children[0].children[0].path).toBe('packages/app/ext_plugins/sample_202509101/a.py')
  })

  it('同名目录不会因前缀折叠而合并（dirMap 键用全路径）', () => {
    const tree = buildChangeTree(
      [
        { relativePath: 'pkg/a/x.ts', status: 'modified' },
        { relativePath: 'pkg/b/x.ts', status: 'modified' }
      ],
      'pkg'
    )
    expect(tree.map((n) => n.path).sort()).toEqual(['pkg/a', 'pkg/b'])
  })
})