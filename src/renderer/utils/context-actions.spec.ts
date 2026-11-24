import { describe, expect, it } from 'vitest'
import { withDirSuffix } from './context-actions'

describe('withDirSuffix（复制目录路径时补结尾分隔符）', () => {
  it('目录：相对路径补 /，已带则不重复', () => {
    expect(withDirSuffix('src/components', true)).toBe('src/components/')
    expect(withDirSuffix('src/components/', true)).toBe('src/components/')
  })

  it('目录：Windows 绝对路径补它自己的分隔符（不混用 /）', () => {
    expect(withDirSuffix('D:\\work\\app\\src', true)).toBe('D:\\work\\app\\src\\')
  })

  it('文件不加后缀', () => {
    expect(withDirSuffix('src/a.ts', false)).toBe('src/a.ts')
    expect(withDirSuffix('D:\\work\\app\\a.ts', false)).toBe('D:\\work\\app\\a.ts')
  })

  it('空路径原样返回（交给调用方报“没有可复制的路径”）', () => {
    expect(withDirSuffix('', true)).toBe('')
  })
})