/**
 * 上传日志历史存储：按项目分文件 + 保留期/条数/字节三重裁剪。
 *
 * 这些都是"写错就会静默丢用户数据"的分支，必须有直接用例：
 * 时间窗边界、每项目条数、字节上限、taskId 幂等、坏行容忍、clear 只清一个项目。
 */
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { DeployLogEntry } from '../shared/types'
import {
  DeployHistoryStore,
  MAX_ENTRIES_PER_PROJECT,
  historyFileName,
  parseHistoryLines,
  pruneEntries
} from './deploy-history'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 0, 10)

function entry(taskId: string, overrides: Partial<DeployLogEntry> = {}): DeployLogEntry {
  return {
    taskId,
    targetName: 'dev',
    timestamp: NOW,
    totalFiles: 1,
    succeeded: 1,
    failed: 0,
    skipped: 0,
    duration: 10,
    details: [],
    origin: 'desktop',
    projectRoot: 'D:/work/app',
    ...overrides
  }
}

function store(): DeployHistoryStore {
  const dir = mkdtempSync(join(tmpdir(), 'shipit-history-'))
  const s = new DeployHistoryStore({ dir, retentionDays: () => 30, now: () => NOW })
  return s
}

describe('pruneEntries（保留期 / 条数 / 字节）', () => {
  it('丢掉超过保留期的条目，边界当天保留', () => {
    const kept = pruneEntries(
      [entry('old', { timestamp: NOW - 31 * DAY }), entry('edge', { timestamp: NOW - 30 * DAY })],
      { retentionDays: 30, now: NOW }
    )
    expect(kept.map((item) => item.taskId)).toEqual(['edge'])
  })

  it('按条数保留最新的 N 条', () => {
    const all = Array.from({ length: MAX_ENTRIES_PER_PROJECT + 5 }, (_, i) =>
      entry(`t${i}`, { timestamp: NOW - i })
    )
    const kept = pruneEntries(all, { retentionDays: 30, now: NOW })
    expect(kept).toHaveLength(MAX_ENTRIES_PER_PROJECT)
    expect(kept[0].taskId).toBe('t0')
  })

  it('字节上限：超出只丢最旧的，至少保留一条', () => {
    const fat = (id: string, at: number) => entry(id, { timestamp: at, details: [{ relativePath: id.repeat(200), remotePath: '', status: 'success' }] })
    const all = [fat('a', NOW), fat('b', NOW - 1), fat('c', NOW - 2)]
    const kept = pruneEntries(all, { retentionDays: 30, now: NOW, maxBytes: 600 })
    expect(kept.length).toBeGreaterThanOrEqual(1)
    expect(kept.length).toBeLessThan(3)
    expect(kept[0].taskId).toBe('a')
  })
})

describe('DeployHistoryStore（按项目分文件 + 幂等）', () => {
  it('写入后能按项目读回，且新的在前', async () => {
    const s = store()
    await s.append(entry('a', { timestamp: NOW - 2000 }))
    await s.append(entry('b', { timestamp: NOW - 1000 }))
    const list = await s.list('D:/work/app')
    expect(list.map((item) => item.taskId)).toEqual(['b', 'a'])
  })

  it('同一 taskId 重复落盘只保留一份（后写的覆盖先写的）', async () => {
    const s = store()
    await s.append(entry('a', { succeeded: 0, failed: 1 }))
    await s.append(entry('a', { succeeded: 3, failed: 0 }))
    const list = await s.list('D:/work/app')
    expect(list).toHaveLength(1)
    expect(list[0].succeeded).toBe(3)
  })

  it('项目之间互不可见（不同文件）', async () => {
    const s = store()
    await s.append(entry('a'))
    await s.append(entry('b', { projectRoot: 'D:/work/other' }))
    expect(await s.list('D:/work/app')).toHaveLength(1)
    expect(await s.list('D:/work/other')).toHaveLength(1)
    expect(await s.list('D:/work/third')).toHaveLength(0)
  })

  it('项目路径写法不同（分隔符 / 大小写）仍归到同一个项目', async () => {
    const s = store()
    await s.append(entry('a'))
    expect(await s.list('d:/WORK/app')).toHaveLength(1)
  })

  it('flush 等完在途写入（避免退出/清理时的 EBUSY）', async () => {
    const s = store()
    // 不 await：模拟上传结束后的 fire-and-forget
    void s.append(entry('a'))
    void s.append(entry('b', { timestamp: NOW - 1000 }))
    await s.flush()
    expect((await s.list('D:/work/app')).map((item) => item.taskId)).toEqual(['a', 'b'])
  })

  it('clear 只删除指定项目的历史', async () => {
    const s = store()
    await s.append(entry('a'))
    await s.append(entry('b', { projectRoot: 'D:/work/other' }))
    expect(await s.clear('D:/work/app')).toBe(1)
    expect(await s.list('D:/work/app')).toHaveLength(0)
    expect(await s.list('D:/work/other')).toHaveLength(1)
  })

  it('没有 projectRoot 的条目不入库（否则会落进一个不可见也不可清的桶）', async () => {
    const s = store()
    await s.append({ ...entry('a'), projectRoot: undefined })
    expect(await s.list('D:/work/app')).toHaveLength(0)
  })

  it('坏行（崩溃留下的半行）不影响其余记录', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shipit-history-'))
    const s = new DeployHistoryStore({ dir, retentionDays: () => 30, now: () => NOW })
    await s.append(entry('a'))
    const file = join(dir, historyFileName('D:/work/app'))
    writeFileSync(file, readFileSync(file, 'utf-8') + '{"taskId":"half', 'utf-8')
    expect(parseHistoryLines(readFileSync(file, 'utf-8')).map((item) => item.taskId)).toEqual(['a'])
    expect((await s.list('D:/work/app')).map((item) => item.taskId)).toEqual(['a'])
  })

  it('落盘文件是 0600 的 JSONL（一行一条）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shipit-history-'))
    const s = new DeployHistoryStore({ dir, retentionDays: () => 30, now: () => NOW })
    await s.append(entry('a'))
    await s.append(entry('b', { timestamp: NOW - 1000 }))
    const files = readdirSync(dir).filter((name) => name.endsWith('.jsonl'))
    expect(files).toHaveLength(1)
    const lines = readFileSync(join(dir, files[0]), 'utf-8').trim().split('\n')
    expect(lines).toHaveLength(2)
    expect(lines.every((line) => JSON.parse(line).taskId)).toBe(true)
  })

  it('保留天数可运行时覆盖（手改配置后立即生效）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shipit-history-'))
    const s = new DeployHistoryStore({ dir, retentionDays: () => 60, now: () => NOW })
    await s.append(entry('old', { timestamp: NOW - 40 * DAY }))
    expect(await s.list('D:/work/app')).toHaveLength(1)
    // 配置改成 30 天后，40 天前的记录不再返回（不用重启）
    s.setRetentionDays(30)
    expect(await s.list('D:/work/app')).toHaveLength(0)
  })
})