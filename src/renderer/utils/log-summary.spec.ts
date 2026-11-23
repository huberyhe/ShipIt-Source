import { describe, expect, it } from 'vitest'
import { hookSummary } from './log-summary'

const hook = (over: Partial<{ kind: 'script' | 'command'; status: 'success' | 'failed' | 'skipped'; exitCode: number | null }> = {}) => ({
  kind: 'command' as const,
  status: 'success' as const,
  exitCode: 0,
  ...over
})

describe('hookSummary（日志汇总里的钩子片段）', () => {
  it('没配置钩子时不出现任何文字（日志只写上传结果）', () => {
    expect(hookSummary({})).toBe('')
  })

  it('两段都配置：箭头两侧各是上传前/上传后的退出码', () => {
    expect(hookSummary({ preUpload: hook({ exitCode: 0 }), postUpload: hook({ exitCode: 0 }) })).toBe(
      '命令钩子已执行（0→0）'
    )
    expect(hookSummary({ preUpload: hook({ exitCode: 0 }), postUpload: hook({ exitCode: 2 }) })).toBe(
      '命令钩子已执行（0→2）'
    )
  })

  it('只配一段时另一侧留空', () => {
    expect(hookSummary({ preUpload: hook({ exitCode: 0 }) })).toBe('命令钩子已执行（0→）')
    expect(hookSummary({ postUpload: hook({ exitCode: 0 }) })).toBe('命令钩子已执行（→0）')
  })

  it('退出码拿不到时用 —（不编造 0）', () => {
    expect(hookSummary({ preUpload: hook({ exitCode: null }) })).toBe('命令钩子已执行（—→）')
  })

  it('任一钩子失败 → 执行失败', () => {
    expect(hookSummary({ preUpload: hook({ status: 'failed', exitCode: 3 }) })).toBe('命令钩子执行失败（3→）')
    expect(hookSummary({ preUpload: hook(), postUpload: hook({ status: 'failed', exitCode: 2 }) })).toBe(
      '命令钩子执行失败（0→2）'
    )
  })

  it('被跳过（协议不支持）不冒充“已执行”，也不写 —', () => {
    expect(hookSummary({ preUpload: hook({ status: 'skipped', exitCode: null }) })).toBe('命令钩子已跳过')
    // 一侧跳过、另一侧真跑了：跳过那一侧留空（与“未配置”同一写法）
    expect(hookSummary({ preUpload: hook({ status: 'skipped', exitCode: null }), postUpload: hook({ exitCode: 0 }) })).toBe(
      '命令钩子已执行（→0）'
    )
  })

  it('脚本/混合类型用对应名词', () => {
    expect(hookSummary({ preUpload: hook({ kind: 'script' }) })).toBe('脚本钩子已执行（0→）')
    expect(hookSummary({ preUpload: hook({ kind: 'script' }), postUpload: hook({ kind: 'command' }) })).toBe(
      '钩子已执行（0→0）'
    )
  })
})
