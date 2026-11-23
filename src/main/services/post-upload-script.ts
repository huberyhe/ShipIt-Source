/**
 * 上传后脚本：把本地脚本传到目标的临时目录并执行，用**退出码**判定是否真正成功。
 *
 * 语义（与产品约定一致）：
 * - 只对 `sftp` / `local` 生效；FTP 系列没有 exec 能力，返回 `skipped` 并说明原因；
 * - 远端路径是**内容寻址**的（`/tmp/shipit-scripts/<name>-<sha256 前12位><ext>`），
 *   名字便于排查；但**每次都覆盖上传**：只比尺寸会允许「同长度不同内容」的文件被跳过，
 *   而路径可预测 + 多用户共享的机器上，那就是一次代码执行；
 * - 执行结果（退出码 / stdout / stderr）随任务结果返回，日志据此区分"脚本跑对没跑对"；
 * - 脚本失败**不改变已上传文件的成功状态**，只体现在 `postUpload.status` 上。
 */
import { createHash } from 'crypto'
import { spawn } from 'child_process'
import { promises as fsp, existsSync } from 'fs'
import { basename, extname, isAbsolute, resolve } from 'path'
import type { DeployTarget, PostUploadScriptResult } from '../../shared/types'

/** 远端临时目录（固定，可预测，便于清理） */
export const REMOTE_SCRIPT_DIR = '/tmp/shipit-scripts'
export const DEFAULT_SCRIPT_TIMEOUT_MS = 60_000
const MAX_CAPTURE = 4096

/** 内容寻址的远端文件名：同名即同内容，尺寸一致就不必重传 */
export function scriptRemotePath(localPath: string, sha256: string): string {
  const ext = extname(localPath)
  const base = basename(localPath, ext).replace(/[^A-Za-z0-9._-]/g, '_')
  return `${REMOTE_SCRIPT_DIR}/${base}-${sha256.slice(0, 12)}${ext.replace(/[^A-Za-z0-9.]/g, '')}`
}

function truncate(text: string): string {
  return text.length > MAX_CAPTURE ? `${text.slice(0, MAX_CAPTURE)}\n…（已截断）` : text
}

/** shell 单引号转义（路径里可能有空格/中文） */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

export interface RunScriptOptions {
  target: DeployTarget
  /** 取消信号：用户点取消/看门狗超时时不再干等（钩子可能跑很久） */
  signal?: AbortSignal
  /** sftp 会话（local 协议不需要） */
  sftpClient?: { put: (l: string, r: string) => Promise<unknown>; stat: (r: string) => Promise<{ size?: number } | undefined>; mkdir: (r: string, recursive?: boolean) => Promise<unknown>; chmod?: (r: string, mode: number) => Promise<unknown>; client?: unknown } | null
  isLocal: boolean
  timeoutMs?: number
}

/**
 * 读取配置（兼容旧的 postUploadScript 字段）。
 *
 * ** `postUpload === null` 是用户的显式选择「不执行」**，此时绝不回退到旧字段：
 * 之前先看 `current`（null 时跳过）再看 legacy，于是把“不执行”又读成了旧脚本，
 * 表现为“在设置里改成不执行、保存后依旧执行”。
 */
export function postUploadOf(target: DeployTarget): { kind: 'script' | 'command'; value: string } | null {
  if (target.postUpload === null) return null
  const current = target.postUpload
  if (current && current.value.trim()) return { kind: current.kind, value: current.value.trim() }
  const legacy = target.postUploadScript?.trim()
  return legacy ? { kind: 'script', value: legacy } : null
}

/**
 * 在**目标机**上执行一段命令/脚本（上传前、上传后共用）。
 *
 * 两段钩子的执行环境必须完全一致（设置里写的就是“在目标上执行”）：
 * SFTP → 脚本先传到目标临时目录再 `sh` 执行；local → 在目标根目录执行；
 * FTP 系列没有 exec 能力 → skipped。
 *
 * `config` 由调用方显式传入（上传前/上传后各一份），不在这里猜字段。
 */
/** 上传后钩子：与上传前共用 runScriptOnTarget，只是配置来源不同 */
export async function runPostUploadScript(options: RunScriptOptions): Promise<PostUploadScriptResult> {
  return runScriptOnTarget({ ...options, config: postUploadOf(options.target), label: '上传后执行' })
}

export async function runScriptOnTarget(
  options: RunScriptOptions & {
    config?: { kind: 'script' | 'command'; value: string } | null
    /** 脚本相对路径的解析基准（上传前钩子传项目根：本地脚本文件得先读得到才能传上去） */
    scriptBaseDir?: string
    /** 钩子名字，仅用于 skipped 文案 */
    label?: string
  }
): Promise<PostUploadScriptResult> {
  const startedAt = Date.now()
  const config = options.config === undefined ? postUploadOf(options.target) : options.config
  const label = options.label ?? '上传后执行'
  const rawPath = config?.value ?? ''
  const scriptPath =
    config?.kind === 'script' && rawPath && !isAbsolute(rawPath) && options.scriptBaseDir
      ? resolve(options.scriptBaseDir, rawPath)
      : rawPath
  const base: PostUploadScriptResult = {
    kind: config?.kind,
    status: 'failed',
    exitCode: null,
    stdout: '',
    stderr: '',
    durationMs: 0
  }

  if (!scriptPath) return { ...base, status: 'skipped', message: `未配置${label}` }
  if (config!.kind === 'command') {
    if (options.target.protocol !== 'sftp' && options.target.protocol !== 'local') {
      return {
        ...base,
        status: 'skipped',
        message: `协议 ${options.target.protocol.toUpperCase()} 不支持执行命令（仅 SFTP / 本地目录）`,
        durationMs: Date.now() - startedAt
      }
    }
    const timeout = options.timeoutMs ?? DEFAULT_SCRIPT_TIMEOUT_MS
    const run =
      options.target.protocol === 'local'
        ? await execShell(scriptPath, options.target, timeout, options.signal)
        : await execRemote((options.sftpClient as { client?: unknown } | null)?.client, scriptPath, timeout, options.signal)
    // 必须带 base：run 只有 exitCode/stdout/stderr，缺 kind 时日志会把「命令」写成「脚本」
    return { ...base, ...run, status: run.exitCode === 0 ? 'success' : 'failed', durationMs: Date.now() - startedAt }
  }
  const protocol = options.target.protocol
  if (protocol !== 'sftp' && protocol !== 'local') {
    // 先判协议再查本地文件：否则 FTP 目标 + 不存在的脚本路径会报“脚本不存在”→ failed，
    // 上传前钩子把整次上传误中止（它本来只是该被跳过）
    return {
      ...base,
      status: 'skipped',
      message: `协议 ${protocol.toUpperCase()} 不支持执行脚本（仅 SFTP / 本地目录）`,
      durationMs: Date.now() - startedAt
    }
  }

  if (!existsSync(scriptPath)) {
    return { ...base, status: 'failed', message: `本地脚本不存在：${scriptPath}`, durationMs: Date.now() - startedAt }
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_SCRIPT_TIMEOUT_MS

  if (protocol === 'local') {
    const run = await execLocal(scriptPath, options.target, timeoutMs, options.signal)
    return { ...base, ...run, status: run.exitCode === 0 ? 'success' : 'failed', durationMs: Date.now() - startedAt }
  }

  // SFTP：先按内容寻址上传到临时目录，再执行
  const sftp = options.sftpClient
  if (!sftp) {
    return { ...base, status: 'failed', message: 'SFTP 会话不可用', durationMs: Date.now() - startedAt }
  }

  let remotePath = ''
  let uploaded = false
  try {
    const content = await fsp.readFile(scriptPath)
    const sha = createHash('sha256').update(content).digest('hex')
    remotePath = scriptRemotePath(scriptPath, sha)

    // 目录必须能建/能进：以前把 mkdir 的失败吞掉，目录被别人抢占时会直接往里写。
    // recursive mkdir 对“已存在”也可能报错，所以失败后再 stat 一次确认目录真的在。
    try {
      await sftp.mkdir(REMOTE_SCRIPT_DIR, true)
    } catch {
      const dir = await sftp.stat(REMOTE_SCRIPT_DIR).catch(() => null)
      if (!dir) throw new Error(`无法创建或访问远端脚本目录：${REMOTE_SCRIPT_DIR}`)
    }
    // 目录权限收紧到 0700：默认 umask 下同机器的其他用户可以读/改这份脚本。
    // 有能力 chmod 却失败 → 上抛（失败即不执行）；服务端不支持 chmod 则跳过。
    if (sftp.chmod) await sftp.chmod(REMOTE_SCRIPT_DIR, 0o700)

    // 每次都覆盖上传，不再按“尺寸相同”跳过：路径是可预测的（内容寻址），
    // 多用户共享的机器上别人放一个同长度文件就能被当成我们的脚本执行。
    await sftp.put(scriptPath, remotePath)
    uploaded = true
    if (sftp.chmod) await sftp.chmod(remotePath, 0o700)

    const command = `sh ${shellQuote(remotePath)}`
    const result = await execRemote(sftp.client, command, timeoutMs, options.signal)
    return {
      ...base,
      ...result,
      status: result.exitCode === 0 ? 'success' : 'failed',
      remotePath,
      uploaded,
      durationMs: Date.now() - startedAt
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ...base, status: 'failed', message, remotePath, uploaded, durationMs: Date.now() - startedAt }
  }
}

/** 本地目录目标：脚本就在本机，直接执行（Windows 下 .bat/.cmd 走 shell） */
function execLocal(
  scriptPath: string,
  target: DeployTarget,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(scriptPath, [], {
      cwd: target.host || undefined,
      // Windows 上只有 .bat/.cmd 必须走 cmd.exe：一律 shell:true 会让路径里的 & | ^ 被当成
    // 命令分隔符（远端执行是加引号的 sh -c，这里此前没有）。其他扩展名直接 spawn。
    shell: process.platform === 'win32' && /\.(bat|cmd)$/i.test(scriptPath),
      windowsHide: true,
      timeout: timeoutMs
    })
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (d) => (stdout += d.toString()))
    child.stderr?.on('data', (d) => (stderr += d.toString()))
    child.on('error', (error) => resolve({ exitCode: null, stdout: truncate(stdout), stderr: truncate(error.message) }))
    child.on('close', (code) => resolve({ exitCode: code, stdout: truncate(stdout), stderr: truncate(stderr) }))
    // 取消：杀掉子进程，不留一个孤立的构建进程在后台
    signal?.addEventListener('abort', () => {
      try { child.kill() } catch { /* 已退出 */ }
    }, { once: true })
  })
}

/** 本地目录目标：命令用系统 shell 执行 */
function execShell(
  command: string,
  target: DeployTarget,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, {
      cwd: target.host || undefined,
      shell: true,
      windowsHide: true,
      timeout: timeoutMs
    })
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (d) => (stdout += d.toString()))
    child.stderr?.on('data', (d) => (stderr += d.toString()))
    child.on('error', (error) => resolve({ exitCode: null, stdout: truncate(stdout), stderr: truncate(error.message) }))
    child.on('close', (code) => resolve({ exitCode: code, stdout: truncate(stdout), stderr: truncate(stderr) }))
    signal?.addEventListener('abort', () => {
      try { child.kill() } catch { /* 已退出 */ }
    }, { once: true })
  })
}

/** SFTP 目标：通过同一个 ssh2 连接开 exec 通道 */
function execRemote(
  client: unknown,
  command: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  const ssh = client as
    | { exec?: (cmd: string, cb: (err: Error | undefined, stream: any) => void) => void }
    | null
  if (!ssh?.exec) {
    return Promise.resolve({ exitCode: null, stdout: '', stderr: 'SSH 会话不可用' })
  }
  return new Promise((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve({ exitCode: null, stdout: '', stderr: `脚本执行超过 ${Math.round(timeoutMs / 1000)} 秒，已放弃等待` })
    }, timeoutMs)

    ssh.exec!(command, (err: Error | undefined, stream: any) => {
      if (err) {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          resolve({ exitCode: null, stdout: '', stderr: err.message })
        }
        return
      }
      let stdout = ''
      let stderr = ''
      let code: number | null = null
      stream.on('data', (d: Buffer) => (stdout += d.toString()))
      stream.stderr.on('data', (d: Buffer) => (stderr += d.toString()))
      stream.on('exit', (exitCode: number) => {
        code = exitCode
        // 命令拉起后台进程（`nohup x > log &`）时 stdout 不关，'close' 可能永远不来：
        // 退码已拿到就给它一个短宽限后收工，不要干等 60s 定时器
        setTimeout(() => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve({ exitCode: code, stdout: truncate(stdout), stderr: truncate(stderr) })
        }, 500)
      })
      stream.on('close', () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({ exitCode: code, stdout: truncate(stdout), stderr: truncate(stderr) })
      })
      // 取消：收到信号就结束等待（远端命令可能仍在跑，不能谎报“已回滚”）
      signal?.addEventListener(
        'abort',
        () => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve({ exitCode: null, stdout: truncate(stdout), stderr: '上传前执行被取消' })
        },
        { once: true }
      )
    })
  })
}
