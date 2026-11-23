import { describe, expect, it } from 'vitest'
import {
  fileRevealPath,
  joinProjectPath,
  normalizeTreePath,
  parentDirsOf,
  pathKey,
  sameProjectPath
} from './reveal-path'

describe('normalizeTreePath（与 path.join 一致的形态）', () => {
  it('Windows 路径统一成反斜杠并去掉多余分隔符', () => {
    expect(normalizeTreePath('D:/work/app')).toBe('D:\\work\\app')
    expect(normalizeTreePath('D:\\work\\\\app\\')).toBe('D:\\work\\app')
  })

  it('POSIX 路径统一成正斜杠', () => {
    expect(normalizeTreePath('/home/me//app/')).toBe('/home/me/app')
  })

  it('根保留自己的分隔符（否则拼出来的路径会缺一段）', () => {
    expect(normalizeTreePath('D:\\')).toBe('D:\\')
    expect(normalizeTreePath('/')).toBe('/')
  })

  it('空值不抛错', () => {
    expect(normalizeTreePath('')).toBe('')
    expect(normalizeTreePath('   ')).toBe('')
  })
})

describe('pathKey / sameProjectPath（比较用）', () => {
  it('Windows 不区分大小写，POSIX 区分', () => {
    expect(pathKey('D:\\Work\\App')).toBe(pathKey('d:\\work\\app'))
    expect(pathKey('/Home/App')).not.toBe(pathKey('/home/app'))
  })

  it('同一目录的不同写法视为相同项目', () => {
    expect(sameProjectPath('D:/work/app', 'D:\\work\\APP')).toBe(true)
    expect(sameProjectPath('D:/work/app', 'D:/work/other')).toBe(false)
    expect(sameProjectPath('', '')).toBe(false)
  })
})

describe('joinProjectPath（相对路径 → 绝对路径）', () => {
  it('分隔符跟随项目根，相对路径的正/反斜杠都能吃', () => {
    expect(joinProjectPath('D:\\work\\app', 'src/main/index.ts')).toBe('D:\\work\\app\\src\\main\\index.ts')
    expect(joinProjectPath('/home/app', 'src\\main\\index.ts')).toBe('/home/app/src/main/index.ts')
  })

  it('根目录拼接不多不少一个分隔符', () => {
    expect(joinProjectPath('D:\\', 'a.ts')).toBe('D:\\a.ts')
    expect(joinProjectPath('/', 'a.ts')).toBe('/a.ts')
  })

  it('空相对路径返回项目根；空项目根返回空串', () => {
    expect(joinProjectPath('D:\\work\\app', '')).toBe('D:\\work\\app')
    expect(joinProjectPath('', 'a.ts')).toBe('')
  })
})

describe('parentDirsOf（逐级展开父目录）', () => {
  it('返回自上而下的各级父目录，不含文件本身', () => {
    expect(parentDirsOf('D:\\work\\app', 'D:\\work\\app\\src\\main\\index.ts')).toEqual([
      'D:\\work\\app\\src',
      'D:\\work\\app\\src\\main'
    ])
    expect(parentDirsOf('/home/app', '/home/app/src/a.ts')).toEqual(['/home/app/src'])
  })

  it('根目录下的文件没有父目录', () => {
    expect(parentDirsOf('D:\\work\\app', 'D:\\work\\app\\a.ts')).toEqual([])
  })

  it('保留原始大小写（展开态键必须与树里的行路径一致）', () => {
    expect(parentDirsOf('D:\\work\\app', 'd:\\WORK\\app\\Src\\a.ts')).toEqual([
      'D:\\work\\app\\Src'
    ])
  })

  it('项目外的路径不展开', () => {
    expect(parentDirsOf('D:\\work\\app', 'D:\\other\\app\\a.ts')).toEqual([])
  })
})

describe('fileRevealPath（日志行能否定位）', () => {
  const root = 'D:\\work\\app'

  it('本项目内的真实文件给出树行路径', () => {
    expect(fileRevealPath(root, { projectRoot: root, relativePath: 'src/main/a.ts' })).toBe(
      'D:\\work\\app\\src\\main\\a.ts'
    )
  })

  it('同一项目的不同写法（分隔符/大小写）仍可定位', () => {
    expect(fileRevealPath(root, { projectRoot: 'd:/work/app', relativePath: 'src\\a.ts' })).toBe(
      'D:\\work\\app\\src\\a.ts'
    )
  })

  it('缺少 projectRoot 时按当前项目尽力定位', () => {
    expect(fileRevealPath(root, { relativePath: 'a.ts' })).toBe('D:\\work\\app\\a.ts')
  })

  it('别的项目的记录不定位（只会跳到不存在的行）', () => {
    expect(fileRevealPath(root, { projectRoot: 'D:\\work\\other', relativePath: 'a.ts' })).toBeNull()
  })

  it('伪条目 / 绝对路径 / 越界路径 / 没项目 都不定位', () => {
    expect(fileRevealPath(root, { projectRoot: root, relativePath: '(上传请求失败)' })).toBeNull()
    // 全角括号的伪条目（后端合成“（任务未完成）”）同样不能当成文件名
    expect(fileRevealPath(root, { projectRoot: root, relativePath: '（任务未完成）' })).toBeNull()
    expect(fileRevealPath(root, { projectRoot: root, relativePath: 'D:\\abs\\a.ts' })).toBeNull()
    expect(fileRevealPath(root, { projectRoot: root, relativePath: '../outside/a.ts' })).toBeNull()
    expect(fileRevealPath(null, { relativePath: 'a.ts' })).toBeNull()
    expect(fileRevealPath(root, { projectRoot: root, relativePath: '   ' })).toBeNull()
  })
})