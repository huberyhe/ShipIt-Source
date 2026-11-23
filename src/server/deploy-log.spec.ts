/**
 * 条目组装：失败优先于 result（P0）、skipped 明细不丢、明细裁剪、脱敏与脚本输出不入盘。
 */
import { describe, expect, it } from 'vitest'
import type { DeployResult, UploadTaskRecord } from '../shared/types'
import { MAX_DETAILS_PER_ENTRY, attemptEntry, boundDetails, entryFromRecord, entryFromResult } from './deploy-log'

function result(overrides: Partial<DeployResult> = {}): DeployResult {
  return {
    taskId: 't1',
    targetName: 'dev',
    timestamp: 1000,
    totalFiles: 2,
    succeeded: 2,
    failed: 0,
    skipped: 0,
    duration: 12,
    details: [
      { relativePath: 'src/a.ts', remotePath: '/a.ts', status: 'success' },
      { relativePath: 'src/b.ts', remotePath: '/b.ts', status: 'success' }
    ],
    ...overrides
  }
}

function record(overrides: Partial<UploadTaskRecord> = {}): UploadTaskRecord {
  return {
    taskId: 't1',
    state: 'succeeded',
    progress: { current: 2, total: 2, file: '' },
    createdAt: 900,
    finishedAt: 1000,
    origin: 'cli',
    target: 'dev',
    projectRoot: 'D:/work/app',
    totalFiles: 2,
    result: result(),
    ...overrides
  }
}

describe('entryFromResult（真实执行过的上传）', () => {
  it('把 skipped 明细补进 details，并按明细修正 skipped 计数', () => {
    const entry = entryFromResult({
      result: result(),
      origin: 'desktop',
      projectRoot: 'D:/work/app',
      skippedDetails: [
        { relativePath: 'src/c.ts', remotePath: '', status: 'skipped' },
        { relativePath: 'src/d.ts', remotePath: '', status: 'skipped' }
      ]
    })
    expect(entry.details).toHaveLength(4)
    expect(entry.skipped).toBe(2)
    // Windows 形态统一成反斜杠 + 小写（与 historyFileName 的分桶口径一致）
    expect(entry.projectKey).toBe('d:\\work\\app')
  })

  it('脚本输出不入盘：stdout/stderr 清空，message 脱敏', () => {
    const entry = entryFromResult({
      result: result({
        postUpload: {
          status: 'success',
          exitCode: 0,
          stdout: 'TOKEN=abc123',
          stderr: 'password=hunter2',
          durationMs: 5,
          message: 'token=deadbeef'
        }
      }),
      origin: 'desktop',
      projectRoot: 'D:/work/app'
    })
    const text = JSON.stringify(entry)
    expect(text).not.toContain('abc123')
    expect(text).not.toContain('hunter2')
    expect(text).not.toContain('deadbeef')
    expect(entry.postUpload?.exitCode).toBe(0)
  })

  it('明细错误文本脱敏', () => {
    const entry = entryFromResult({
      result: result({
        failed: 1,
        succeeded: 1,
        details: [{ relativePath: 'a', remotePath: '', status: 'failed', error: 'login failed: password=hunter2' }]
      }),
      origin: 'desktop',
      projectRoot: 'D:/work/app'
    })
    expect(JSON.stringify(entry)).not.toContain('hunter2')
  })
})

describe('boundDetails（条目体积上限）', () => {
  it('超过上限时优先保留失败/跳过，并给出丢弃数量', () => {
    const details = Array.from({ length: MAX_DETAILS_PER_ENTRY + 10 }, (_, i) => ({
      relativePath: `f${i}`,
      remotePath: '',
      status: (i === MAX_DETAILS_PER_ENTRY + 5 ? 'failed' : i === MAX_DETAILS_PER_ENTRY + 6 ? 'skipped' : 'success') as 'failed' | 'skipped' | 'success'
    }))
    const bounded = boundDetails(details)
    expect(bounded.details).toHaveLength(MAX_DETAILS_PER_ENTRY)
    expect(bounded.dropped).toBe(10)
    expect(bounded.details.some((item) => item.status === 'failed')).toBe(true)
    expect(bounded.details.some((item) => item.status === 'skipped')).toBe(true)
  })
})

describe('entryFromRecord（队列结算）', () => {
  it('正常完成：直接采用 result', () => {
    const entry = entryFromRecord(record())
    expect(entry?.succeeded).toBe(2)
    expect(entry?.attempt).toBeUndefined()
  })

  it('P0：看门狗超时没有 result 时必须记成失败，而不是“上传成功”', () => {
    const entry = entryFromRecord(
      record({
        state: 'failed',
        result: undefined,
        error: { code: 'TASK_TIMEOUT', message: '任务超时（10 分钟）' }
      })
    )
    expect(entry?.failed).toBe(2)
    expect(entry?.succeeded).toBe(0)
    expect(entry?.attempt).toBe(true)
    expect(entry?.details[0].status).toBe('failed')
    expect(entry?.details[0].error).toContain('超时')
  })

  it('没有 projectRoot 的记录不产生条目（无法归档到任何项目）', () => {
    expect(entryFromRecord(record({ projectRoot: '' }))).toBeNull()
  })
})

describe('attemptEntry（被拒的尝试也入库）', () => {
  it('标记 attempt，与真实部署区分，且错误文本脱敏', () => {
    const entry = attemptEntry({ projectRoot: 'D:/work/app', targetName: 'dev', message: '目标不存在：token=abc' })
    expect(entry?.attempt).toBe(true)
    expect(entry?.failed).toBe(0)
    expect(JSON.stringify(entry)).not.toContain('abc')
  })

  it('没有项目根时不入库', () => {
    expect(attemptEntry({ projectRoot: '', targetName: 'dev', message: 'x' })).toBeNull()
  })
})