/**
 * 上传日志持久化（按项目分文件 + JSONL）。
 *
 * 为什么不是"一个 JSON 里放所有项目"：
 * - 单文件每次追加都要全量重写，200 条 × 500 明细的规模下一次上传就重写十几 MB，
 *   而后端是单线程事件循环，还会把 TLS / 进度 / SSE 一起拖住；
 * - `clear` 只清当前项目时，单文件必须"读→过滤→重写"，一旦过滤写错就会误删别的项目。
 *
 * 现在：`<hash(projectKey)>.jsonl` 一项目一文件 →
 * - 追加只碰本项目；`clear` 就是 `unlink`（结构上不可能删到别的项目）；
 * - 崩溃最多丢最后一行，读时跳过坏行即可；
 * - 裁剪按文件做，天然有上限。
 *
 * 写入仍是"读→合并→裁剪→原子重写"：文件受 100 条 / 5 MB 双重上限约束，
 * 单次规模很小；这样换来 taskId 幂等（同一任务重复落盘只留一份）。
 */
import { promises as fs } from 'fs'
import { createHash } from 'crypto'
import { join } from 'path'
import type { DeployLogEntry } from '../shared/types'
import { normalizeProjectKey } from '../shared/paths'

/** 默认保留天数（可在 deploy-config.json 里手改） */
export const DEFAULT_RETENTION_DAYS = 30
/** 每项目最多保留的条目数（与"最近 30 天"取交集） */
export const MAX_ENTRIES_PER_PROJECT = 100
/** 每项目文件字节上限（超出丢最旧的） */
export const MAX_FILE_BYTES = 5 * 1024 * 1024
/** 列表默认/上限条数（响应体积可控：明细可能很大） */
export const DEFAULT_LIST_LIMIT = 20
export const MAX_LIST_LIMIT = 50

const DAY_MS = 24 * 60 * 60 * 1000

export interface DeployHistoryOptions {
  /** 历史文件目录（userData/deploy-history） */
  dir: string
  /** 保留天数（读配置，非法值由调用方 clamp） */
  /** 保留天数（可选；运行时用 setRetentionDays 覆盖） */
  retentionDays?: () => number
  now?: () => number
}

/** 项目根 → 文件名：键的摘要（避免路径里的盘符/冒号/中文进文件名） */
export function historyFileName(projectRoot: string): string {
  const key = normalizeProjectKey(projectRoot)
  return `${createHash('sha1').update(key).digest('hex').slice(0, 16)}.jsonl`
}

/** 原子写文本（tmp + rename，0600；Windows 上杀软/索引器会短暂占用 rename） */
async function writeTextAtomic(filePath: string, text: string): Promise<void> {
  const tmpPath = `${filePath}.tmp`
  await fs.rm(tmpPath, { force: true }).catch(() => undefined)
  await fs.writeFile(tmpPath, text, { encoding: 'utf-8', mode: 0o600 })
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(tmpPath, filePath)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (attempt >= 2 || (code !== 'EPERM' && code !== 'EBUSY')) throw error
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
  }
}

/** 逐行解析：坏行（崩溃留下的半行 / 手工编辑）跳过，不影响其余记录 */
export function parseHistoryLines(text: string): DeployLogEntry[] {
  const entries: DeployLogEntry[] = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (parsed && typeof parsed === 'object' && typeof (parsed as DeployLogEntry).taskId === 'string') {
        entries.push(parsed as DeployLogEntry)
      }
    } catch {
      // 半行/坏行：丢弃（下一次写入会把它重写掉）
    }
  }
  return entries
}

function entryBytes(entry: DeployLogEntry): number {
  return Buffer.byteLength(JSON.stringify(entry), 'utf-8') + 1
}

/**
 * 裁剪：时间窗 → 条数 → 字节，三步都保留**较新**的条目。
 * 返回按时间倒序（新的在前），写入与读取共用同一顺序，读出来不用再排。
 */
export function pruneEntries(entries: DeployLogEntry[], options: {
  retentionDays: number
  now: number
  maxEntries?: number
  maxBytes?: number
}): DeployLogEntry[] {
  const cutoff = options.now - options.retentionDays * DAY_MS
  const maxEntries = options.maxEntries ?? MAX_ENTRIES_PER_PROJECT
  const maxBytes = options.maxBytes ?? MAX_FILE_BYTES
  const sorted = entries
    .filter((entry) => Number.isFinite(entry.timestamp) && entry.timestamp >= cutoff)
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, maxEntries)
  const kept: DeployLogEntry[] = []
  let bytes = 0
  for (const entry of sorted) {
    const size = entryBytes(entry)
    if (kept.length > 0 && bytes + size > maxBytes) break
    kept.push(entry)
    bytes += size
  }
  return kept
}

export class DeployHistoryStore {
  private readonly dir: string
  private readonly readRetentionDays: () => number
  private retentionDaysOverride: number | null = null
  private readonly now: () => number

  private get retentionDays (): number {
    return this.retentionDaysOverride ?? this.readRetentionDays()
  }

  /** 串行链：同一进程内的追加/清空不交错（与配置文件**各自**一把锁，互不排队） */
  private tail: Promise<void> = Promise.resolve()

  constructor(options: DeployHistoryOptions) {
    this.dir = options.dir
    this.readRetentionDays = options.retentionDays ?? (() => DEFAULT_RETENTION_DAYS)
    this.now = options.now ?? Date.now
  }

  /** 保留天数由配置驱动（运行时刷新）；非法值一律回落默认 30 天 */
  setRetentionDays(days: number): void {
    this.retentionDaysOverride = Number.isFinite(days) && days >= 1 ? Math.floor(days) : DEFAULT_RETENTION_DAYS
  }

  private fileFor(projectRoot: string): string {
    return join(this.dir, historyFileName(projectRoot))
  }

  private runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.tail
    let release!: () => void
    this.tail = new Promise<void>((resolve) => {
      release = resolve
    })
    return previous.then(fn).finally(() => release())
  }

  private async readFile(projectRoot: string): Promise<DeployLogEntry[]> {
    try {
      const text = await fs.readFile(this.fileFor(projectRoot), 'utf-8')
      return parseHistoryLines(text)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      // 读不了 ≠ 没有历史：交给调用方决定是否上报，这里不伪造空历史
      throw error
    }
  }

  private async writeFile(projectRoot: string, entries: DeployLogEntry[]): Promise<void> {
    const file = this.fileFor(projectRoot)
    if (entries.length === 0) {
      await fs.rm(file, { force: true }).catch(() => undefined)
      return
    }
    await fs.mkdir(this.dir, { recursive: true }).catch(() => undefined)
    await writeTextAtomic(file, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n')
  }

  /**
   * 追加一条（taskId 幂等：同一任务重复落盘只保留一份，新的覆盖旧的）。
   *
   * 返回落盘后的条目（已裁剪/脱敏之前由调用方处理）。
   */
  async append(entry: DeployLogEntry): Promise<void> {
    if (!entry?.taskId || !entry.projectRoot) return
    await this.runExclusive(async () => {
      const existing = await this.readFile(entry.projectRoot as string)
      const merged = [entry, ...existing.filter((item) => item.taskId !== entry.taskId)]
      const kept = pruneEntries(merged, {
        retentionDays: this.retentionDays,
        now: this.now()
      })
      await this.writeFile(entry.projectRoot as string, kept)
    })
  }

  /** 读取某项目的历史（新的在前）；`limit` 由调用方给（已 clamp） */
  async list(projectRoot: string, limit: number = DEFAULT_LIST_LIMIT): Promise<DeployLogEntry[]> {
    const entries = await this.readFile(projectRoot)
    const kept = pruneEntries(entries, {
      retentionDays: this.retentionDays,
      now: this.now()
    })
    return kept.slice(0, Math.max(1, Math.min(limit, MAX_LIST_LIMIT)))
  }

  /**
   * 等落盘全部完成。
   *
   * 为什需要：append 是 fire-and-forget（不能拖慢上传结果），但退出/测试清理时
   * 写盘还在跑 → Windows 上 rename 撞上目录被删/被另一个句柄占用就是 EBUSY，
   * 表现为“偶发失败、单跑必过”。关闭前 await 一次即可收敛。
   */
  async flush(): Promise<void> {
    await this.tail.catch(() => undefined)
  }

  /** 清空某项目的历史（只删对应文件） */
  async clear(projectRoot: string): Promise<number> {
    return this.runExclusive(async () => {
      const before = await this.readFile(projectRoot).catch(() => [] as DeployLogEntry[])
      await fs.rm(this.fileFor(projectRoot), { force: true }).catch(() => undefined)
      return before.length
    })
  }
}
