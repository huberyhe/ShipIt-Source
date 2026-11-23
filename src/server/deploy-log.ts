/**
 * 上传日志条目组装（**唯一**产生 DeployLogEntry 的地方）。
 *
 * 为什么必须唯一：同一 taskId 曾有四份来源（主进程直连广播、伪条目、task.settled 转发、
 * 渲染层拼 skipped），各自的字段口径都不同 —— 界面上"跳过 3 个"到磁盘里变成 `skipped: 0`。
 * 现在统一在这里组装，落盘与广播用同一份对象。
 *
 * 三条硬规则：
 * 1. **失败优先于 result**：队列超时/抛错时 `record.result` 不存在，只看 result 会把
 *    假死超时的任务记成"上传成功"（INV-9）。没有 result 就用 `record.error` 合成失败明细。
 * 2. **明细有上限**：单条最多 500 行，保留顺序 failed → interrupted → skipped → cancelled → success；
 *    丢弃数量写进 `detailsDropped`（UI 的计数一律用条目上的总数，不得从 details 反推）。
 * 3. **脚本输出不入盘**：`postUpload.stdout/stderr` 直接丢弃（INV-5）；错误文本过 `redactText`。
 */
import type { DeployDetail, DeployLogEntry, DeployResult, UploadTaskRecord } from '../shared/types'
import { normalizeProjectKey } from '../shared/paths'
import { redactText } from '../shared/redact'

/** 单条日志最多保留的明细行数 */
export const MAX_DETAILS_PER_ENTRY = 500

/** 明细保留优先级：排障最关心的在前 */
const DETAIL_PRIORITY: Record<DeployDetail['status'], number> = {
  failed: 0,
  interrupted: 1,
  skipped: 2,
  cancelled: 3,
  success: 4
}

/** 明细裁剪：保序留前 N 条（同优先级按原顺序），返回丢弃条数 */
export function boundDetails(details: DeployDetail[]): { details: DeployDetail[]; dropped: number } {
  if (details.length <= MAX_DETAILS_PER_ENTRY) return { details, dropped: 0 }
  const indexed = details.map((detail, index) => ({ detail, index }))
  indexed.sort((a, b) => {
    const byStatus = DETAIL_PRIORITY[a.detail.status] - DETAIL_PRIORITY[b.detail.status]
    return byStatus !== 0 ? byStatus : a.index - b.index
  })
  const kept = indexed
    .slice(0, MAX_DETAILS_PER_ENTRY)
    .sort((a, b) => a.index - b.index)
    .map((item) => item.detail)
  return { details: kept, dropped: details.length - kept.length }
}

/** 错误文本脱敏（落盘前） */
function cleanDetail(detail: DeployDetail): DeployDetail {
  return detail.error ? { ...detail, error: redactText(detail.error) } : detail
}

/**
 * 上传后脚本结果：**不落 stdout/stderr**（脚本常是 `cat .env` / `echo $TOKEN`）。
 * 保留退出码、状态与脱敏后的说明，足够排障。
 */
function cleanPostUpload(post: DeployLogEntry['postUpload']): DeployLogEntry['postUpload'] {
  if (!post) return undefined
  return {
    ...post,
    // 只清内容、字段保留（类型里 stdout/stderr 是必填，用空串表示“本次会话可见、未入盘”）
    stdout: '',
    stderr: '',
    ...(post.message ? { message: redactText(post.message) } : {})
  }
}

export interface EntryFromResultArgs {
  result: DeployResult
  origin: DeployLogEntry['origin']
  projectRoot: string
  /** 与上传同一趟遍历得出的跳过项（只有后端组装时才拿得到，见 route-handlers 的 deployDirect） */
  skippedDetails?: DeployDetail[]
  remoteAddress?: string
}

/** 由一次**真正执行过**的上传结果组装条目 */
export function entryFromResult(args: EntryFromResultArgs): DeployLogEntry {
  const { result } = args
  const details = [...result.details, ...(args.skippedDetails ?? [])].map(cleanDetail)
  const bounded = boundDetails(details)
  const skippedFromDetails = details.filter((detail) => detail.status === 'skipped').length
  return {
    taskId: result.taskId,
    targetName: result.targetName,
    timestamp: result.timestamp,
    totalFiles: result.totalFiles,
    succeeded: result.succeeded,
    failed: result.failed,
    // result.skipped 在服务端恒为 0：真正的跳过项来自同一趟遍历的 skippedDetails
    skipped: Math.max(result.skipped, skippedFromDetails),
    duration: result.duration,
    details: bounded.details,
    ...(bounded.dropped > 0 ? { detailsDropped: bounded.dropped } : {}),
    ...(result.cancelled ? { cancelled: true } : {}),
    ...(cleanPostUpload(result.postUpload) ? { postUpload: cleanPostUpload(result.postUpload) } : {}),
    // 上传前命令同样只留退出码与脱敏说明（脚本常打印构建日志，也可能带 token）
    ...(cleanPostUpload(result.preUpload) ? { preUpload: cleanPostUpload(result.preUpload) } : {}),
    origin: args.origin,
    projectRoot: args.projectRoot,
    projectKey: normalizeProjectKey(args.projectRoot),
    ...(args.remoteAddress ? { remoteAddress: args.remoteAddress } : {})
  }
}

/**
 * 队列任务结算 → 条目。
 *
 * **P0**：`state !== 'succeeded'` 且没有 `result` 时（建连失败 / 看门狗超时 / 崩溃），
 * 原来的广播只读 result，条目会是 `succeeded:0, failed:0, details:[]`，界面判成"上传成功"。
 * 这里用 `record.error` 合成一条失败明细，failed 取文件总数。
 */
export function entryFromRecord(record: UploadTaskRecord): DeployLogEntry | null {
  if (!record?.taskId || !record.projectRoot) return null
  const failed = record.state === 'failed' || !!record.error
  if (record.result && !failed) {
    return entryFromResult({
      result: record.result,
      origin: record.origin,
      projectRoot: record.projectRoot,
      ...(record.remoteAddress ? { remoteAddress: record.remoteAddress } : {})
    })
  }
  const message = record.error?.message
    ?? (record.cancelled ? '上传已取消' : '任务未产生结果（后端可能在执行中被中断）')
  const total = record.result?.totalFiles ?? record.totalFiles ?? 0
  const details: DeployDetail[] = [{ relativePath: '（任务未完成）', remotePath: '', status: failed ? 'failed' : 'cancelled', error: message }]
  return {
    taskId: record.taskId,
    targetName: record.target ?? '',
    timestamp: record.finishedAt ?? Date.now(),
    totalFiles: total,
    succeeded: 0,
    failed: failed ? Math.max(total, 1) : 0,
    skipped: 0,
    duration: record.startedAt && record.finishedAt ? record.finishedAt - record.startedAt : 0,
    details,
    ...(record.cancelled ? { cancelled: true } : {}),
    ...(record.error?.code ? { attempt: true } : {}),
    origin: record.origin,
    projectRoot: record.projectRoot,
    projectKey: normalizeProjectKey(record.projectRoot),
    ...(record.remoteAddress ? { remoteAddress: record.remoteAddress } : {})
  }
}

/** 被拒/失败的**尝试**（PLAN_STALE / NO_TARGET / 后端不可达等）：入库但要与真实部署区分 */
export function attemptEntry(args: {
  projectRoot: string
  targetName: string
  message: string
  origin?: DeployLogEntry['origin']
  remoteAddress?: string
}): DeployLogEntry | null {
  if (!args.projectRoot) return null
  return {
    taskId: `attempt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    targetName: args.targetName || '-',
    timestamp: Date.now(),
    totalFiles: 0,
    succeeded: 0,
    failed: 0,
    skipped: 0,
    duration: 0,
    details: [{ relativePath: '（本次上传未执行）', remotePath: '', status: 'failed', error: redactText(args.message) }],
    attempt: true,
    origin: args.origin ?? 'desktop',
    projectRoot: args.projectRoot,
    projectKey: normalizeProjectKey(args.projectRoot),
    ...(args.remoteAddress ? { remoteAddress: args.remoteAddress } : {})
  }
}