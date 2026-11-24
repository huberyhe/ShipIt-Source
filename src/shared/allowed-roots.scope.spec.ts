import { describe, expect, it } from 'vitest'
import { isPathWithinRoots } from './allowed-roots'

describe('isPathWithinRoots（桌面能力的作用域校验）', () => {
  it('根内路径放行，根外路径拒绝', () => {
    expect(isPathWithinRoots('D:/work/app/src/a.ts', ['D:/work/app'], 'win32')).toBe(true)
    expect(isPathWithinRoots('D:/work/app', ['D:/work/app'], 'win32')).toBe(true)
    expect(isPathWithinRoots('D:/work/other/a.ts', ['D:/work/app'], 'win32')).toBe(false)
  })

  it('分隔符与大小写归一（Windows）', () => {
    expect(isPathWithinRoots('d:\\Work\\App\\Src\\A.ts', ['D:/work/app'], 'win32')).toBe(true)
  })

  it('POSIX 大小写敏感', () => {
    expect(isPathWithinRoots('/home/me/app/a.ts', ['/home/me/app'], 'linux')).toBe(true)
    expect(isPathWithinRoots('/home/me/APP/a.ts', ['/home/me/app'], 'linux')).toBe(false)
  })

  it('多根：命中任一根即可；空根不误放行', () => {
    const roots = ['D:/a', 'D:/b']
    expect(isPathWithinRoots('D:/b/x', roots, 'win32')).toBe(true)
    expect(isPathWithinRoots('D:/c/x', roots, 'win32')).toBe(false)
    expect(isPathWithinRoots('D:/a/x', [''], 'win32')).toBe(false)
  })

  it('前缀相似但不是子路径 → 拒绝（D:/app2 不属于 D:/app）', () => {
    expect(isPathWithinRoots('D:/app2/x', ['D:/app'], 'win32')).toBe(false)
  })
})