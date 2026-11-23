/**
 * 上传前命令/脚本：在**目标机**上执行（与上传后同一套），失败必须如实报告退出码 ——
 * 因为它决定"整次上传是否发生"。
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { DeployTarget } from '../../shared/types'
import { preUploadOf, runPreUploadScript } from './pre-upload-script'

const cwd = mkdtempSync(join(tmpdir(), 'shipit-preupload-'))

/** local 协议：目标就是本机，执行 cwd = target.host（部署根目录） */
function target(overrides: Partial<DeployTarget> = {}): DeployTarget {
  return {
    id: 't1',
    name: 'dev',
    protocol: 'local',
    host: cwd,
    port: 0,
    username: '',
    mappings: [],
    ...overrides
  } as DeployTarget
}

const run = (t: DeployTarget) => runPreUploadScript({ target: t, isLocal: true, projectRoot: cwd })

describe('preUploadOf（配置读取）', () => {
  it('未配置 → null；显式 null（不执行）→ null；有值 → 配置', () => {
    expect(preUploadOf(target())).toBeNull()
    expect(preUploadOf(target({ preUpload: null }))).toBeNull()
    expect(preUploadOf(target({ preUpload: { kind: 'command', value: ' echo hi ' } }))).toEqual({
      kind: 'command',
      value: 'echo hi'
    })
    // 空串等同于未配置（不会执行一个空命令）
    expect(preUploadOf(target({ preUpload: { kind: 'command', value: '   ' } }))).toBeNull()
  })

  it('stash 里的内容永远不会被执行（只有显式启用才跑）', () => {
    expect(preUploadOf(target({ preUpload: null, preUploadStash: { kind: 'command', value: 'rm -rf /' } }))).toBeNull()
  })
})

describe('runPreUploadScript（在目标上执行的语义）', () => {
  it('未配置时不执行，状态为 skipped', async () => {
    const result = await run(target())
    expect(result.status).toBe('skipped')
    expect(result.exitCode).toBeNull()
  })

  it('命令退出码为 0 → success', async () => {
    writeFileSync(join(cwd, 'marker.txt'), 'x')
    const command = process.platform === 'win32' ? 'dir marker.txt' : 'test -f marker.txt'
    const result = await run(target({ preUpload: { kind: 'command', value: command } }))
    expect(result.status).toBe('success')
    expect(result.exitCode).toBe(0)
  })

  it('命令退出码非 0 → failed，并带回退出码（调用方据此中止上传）', async () => {
    const result = await run(target({ preUpload: { kind: 'command', value: 'exit 3' } }))
    expect(result.status).toBe('failed')
    expect(result.exitCode).toBe(3)
  })

  it('脚本相对路径按项目根解析（不是进程 cwd）', async () => {
    const content = process.platform === 'win32' ? '@echo off\r\nexit /b 0\r\n' : '#!/bin/sh\nexit 0\n'
    const rel = process.platform === 'win32' ? 'build.cmd' : 'build.sh'
    writeFileSync(join(cwd, rel), content)
    const result = await run(target({ preUpload: { kind: 'script', value: rel } }))
    expect(result.status).toBe('success')
  })

  it('脚本文件不存在 → failed 且说明原因（不是静默跳过）', async () => {
    const result = await run(target({ preUpload: { kind: 'script', value: join(cwd, 'nope.sh') } }))
    expect(result.status).toBe('failed')
    expect(result.message).toContain('不存在')
  })

  it('取消信号能打断长时间钩子（不干等到 60s 超时）', async () => {
    const controller = new AbortController()
    const command = process.platform === 'win32' ? 'ping -n 10 127.0.0.1 > NUL' : 'sleep 5'
    const running = runPreUploadScript({
      target: target({ preUpload: { kind: 'command', value: command } }),
      isLocal: true,
      projectRoot: cwd,
      timeoutMs: 30_000,
      signal: controller.signal
    })
    const startedAt = Date.now()
    controller.abort()
    const result = await running
    expect(result.status).toBe('failed')
    expect(Date.now() - startedAt).toBeLessThan(5_000)
  })

  it('FTP 系列没有 exec 能力 → skipped（不误判成失败并中止上传）', async () => {
    const result = await runPreUploadScript({
      target: target({ protocol: 'ftp', preUpload: { kind: 'command', value: 'echo hi' } }),
      isLocal: false,
      projectRoot: cwd
    })
    expect(result.status).toBe('skipped')
  })
})