/**
 * 上传**前**执行的命令/脚本。
 *
 * 执行位置：**目标机器**（不是本机）—— 与「上传后执行」同一套环境与实现：
 * - SFTP：脚本先传到目标临时目录（内容寻址）再 `sh` 执行；命令通过 ssh exec 执行；
 * - 本地目录目标：在本机目标根目录执行（目标就是本机）；
 * - FTP 系列没有 exec 能力 → skipped（界面已注明）。
 *
 * 失败语义（产品要求）：**整个上传任务退出**，一个文件都不传。
 * 这里只负责“跑 + 如实报告退出码”，是否中止由 deploy-service 决定。
 */
import type { DeployTarget, PostUploadScriptResult } from '../../shared/types'
import { runScriptOnTarget, type RunScriptOptions } from './post-upload-script'

/** 与上传后脚本一致：默认 60s 上限，避免挂死的构建命令把上传串行链堵住 */
export const DEFAULT_PRE_UPLOAD_TIMEOUT_MS = 60_000

/** 读取配置：`preUpload === null` 是用户显式选择“不执行”，不退回 stash */
export function preUploadOf(target: DeployTarget): { kind: 'script' | 'command'; value: string } | null {
  if (target.preUpload === null) return null
  const current = target.preUpload
  if (current && current.value.trim()) return { kind: current.kind, value: current.value.trim() }
  return null
}

export interface RunPreUploadOptions {
  target: DeployTarget
  /** sftp 会话（local 协议不需要）；与上传后脚本共用同一个连接 */
  sftpClient?: RunScriptOptions['sftpClient']
  isLocal: boolean
  /** 脚本相对路径的解析基准：项目根（本地脚本要先读到，才能传到目标上执行） */
  projectRoot: string
  timeoutMs?: number
  /** 取消信号：用户点取消时不干等到超时 */
  signal?: AbortSignal
}

/**
 * 执行上传前命令/脚本。
 *
 * 返回值里 `status === 'failed'` 是“中止上传”的唯一依据（非 0 退出码 / 脚本不存在 /
 * 目标不支持执行）。`skipped` 只会出现在“未配置”时，而 deploy-service 只在配置存在时调用，
 * 所以 skipped 不会误触发中止。
 */
export async function runPreUploadScript(options: RunPreUploadOptions): Promise<PostUploadScriptResult> {
  return runScriptOnTarget({
    target: options.target,
    sftpClient: options.sftpClient ?? null,
    isLocal: options.isLocal,
    timeoutMs: options.timeoutMs ?? DEFAULT_PRE_UPLOAD_TIMEOUT_MS,
    signal: options.signal,
    config: preUploadOf(options.target),
    scriptBaseDir: options.projectRoot,
    label: '上传前执行'
  })
}