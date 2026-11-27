import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkVersions, fixVersions, formatReport, run } from './check-versions.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const created = []

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), 'shipit-version-gate-'))
  created.push(root)
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content, 'utf-8')
  }
  return root
}

function consistent(version = '1.3.2') {
  return {
    'package.json': JSON.stringify({ name: 'shipit', version }, null, 2) + '\n',
    'package-lock.json':
      JSON.stringify(
        {
          name: 'shipit',
          version,
          lockfileVersion: 3,
          packages: { '': { name: 'shipit', version } }
        },
        null,
        2
      ) + '\n',
    'README.md': `## 版本\n\n当前 \`${version}\`（版本唯一来源是 \`package.json\`，界面经主进程展示）。\n`,
    'docs/CLI-README.md': `# CLI\n\n> 当前发布版本：**${version}**（CLI/MCP 与桌面版保持同号）。\n`,
    'docs/RELEASE-README.md': `# ShipIt\n\n![版本](https://img.shields.io/badge/version-${version}-blue)\n`
  }
}

afterEach(() => {
  while (created.length) rmSync(created.pop(), { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('check-versions（发布门禁 1）', () => {
  it('全部一致时通过；未构建的 dist-cli 记为跳过而不是失败', () => {
    const root = fixture(consistent())
    const result = checkVersions({ root })

    expect(result.version).toBe('1.3.2')
    expect(result.ok).toBe(true)
    const distCli = result.rows.find((row) => row.id === 'dist-cli')
    expect(distCli?.skipped).toBe(true)
    expect(distCli?.ok).toBe(true)
  })

  it('文档版本落后时报错，且报告里同时给出实际值与期望值', () => {
    const files = consistent()
    files['docs/CLI-README.md'] = '# CLI\n\n> 当前发布版本：**1.3.0**（CLI/MCP 与桌面版保持同号）。\n'
    const result = checkVersions({ root: fixture(files) })

    expect(result.ok).toBe(false)
    const row = result.rows.find((item) => item.id === 'docs.cli')
    expect(row).toMatchObject({ found: '1.3.0', ok: false, line: 3 })

    const report = formatReport(result)
    expect(report).toContain('1.3.0')
    expect(report).toContain('期望 1.3.2')
    expect(report).toContain('发布前必须全部对齐')
  })

  it('版本徽章改成动态 shields 徽章时不算漂移（不存版本字面量，无需同步）', () => {
    const files = consistent()
    files['docs/RELEASE-README.md'] =
      '# ShipIt\n\n![版本](https://img.shields.io/github/v/release/huberyhe/ShipIt?label=version&sort=semver)\n'
    const result = checkVersions({ root: fixture(files) })

    expect(result.ok).toBe(true)
    expect(result.rows.find((row) => row.id === 'docs.release')).toMatchObject({
      skipped: true,
      ok: true
    })
  })

  it('锁定文件漂移会被抓到（npm version 未同步的典型场景）', () => {
    const files = consistent()
    files['package-lock.json'] = JSON.stringify(
      { name: 'shipit', version: '1.3.0', lockfileVersion: 3, packages: { '': { version: '1.3.0' } } },
      null,
      2
    )
    const result = checkVersions({ root: fixture(files), scope: 'publish' })

    expect(result.ok).toBe(false)
    expect(result.rows.filter((row) => !row.ok).map((row) => row.id)).toEqual([
      'lock.root',
      'lock.packages'
    ])
  })

  it('--fix 按 package.json 就地改写文本与锁定文件，再查即通过', () => {
    const files = consistent()
    files['docs/CLI-README.md'] = '# CLI\n\n> 当前发布版本：**1.3.0**（CLI/MCP 与桌面版保持同号）。\n'
    files['docs/RELEASE-README.md'] = '# ShipIt\n\n![版本](https://img.shields.io/badge/version-1.2.9-blue)\n'
    files['package-lock.json'] = JSON.stringify(
      { name: 'shipit', version: '1.3.0', lockfileVersion: 3, packages: { '': { version: '1.3.0' } } },
      null,
      2
    ) + '\n'
    const root = fixture(files)

    const { fixed } = fixVersions({ root })
    expect(fixed).toEqual(['lock.root', 'lock.packages', 'docs.cli', 'docs.release'])

    expect(readFileSync(join(root, 'docs/CLI-README.md'), 'utf-8')).toContain('当前发布版本：**1.3.2**')
    expect(readFileSync(join(root, 'docs/RELEASE-README.md'), 'utf-8')).toContain('version-1.3.2-blue')
    expect(JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf-8')).version).toBe('1.3.2')

    expect(checkVersions({ root }).ok).toBe(true)
  })

  it('只声明版本的位置会被改写，其余内容原样保留', () => {
    const files = consistent()
    files['README.md'] = `## 版本\n\n当前 \`1.3.0\`（版本唯一来源是 \`package.json\`）。\n\n### 1.3.0\n\n- 旧记录\n`
    const root = fixture(files)
    fixVersions({ root, scope: 'publish' })
    // publish 作用域不碰文档
    expect(readFileSync(join(root, 'README.md'), 'utf-8')).toContain('当前 `1.3.0`')

    fixVersions({ root })
    const text = readFileSync(join(root, 'README.md'), 'utf-8')
    expect(text).toContain('当前 `1.3.2`')
    expect(text).toContain('### 1.3.0') // 历史小节不动
  })

  it('必需文件缺失时该行失败而不是静默跳过', () => {
    const files = consistent()
    delete files['docs/RELEASE-README.md']
    const result = checkVersions({ root: fixture(files) })

    expect(result.ok).toBe(false)
    expect(result.rows.find((row) => row.id === 'docs.release')).toMatchObject({
      ok: false,
      skipped: false,
      note: '文件不存在'
    })
  })

  it('scope=publish 只看产物侧，不因文档落后而失败', () => {
    const files = consistent()
    files['docs/CLI-README.md'] = '# CLI\n\n> 当前发布版本：**1.3.0**。\n'
    const root = fixture(files)

    expect(checkVersions({ root, scope: 'publish' }).ok).toBe(true)
    expect(checkVersions({ root }).ok).toBe(false)
  })

  it('退出码区分「不一致」与「用法错误」', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    expect(run([], { root: fixture(consistent()) })).toBe(0)

    const files = consistent()
    files['README.md'] = '## 版本\n\n当前 `1.3.0`（版本唯一来源是 `package.json`）。\n'
    expect(run([], { root: fixture(files) })).toBe(1)

    expect(run(['--nope'], { root: fixture(consistent()) })).toBe(2)

    log.mockRestore()
    error.mockRestore()
  })

  it('门禁必须挂在发布命令上（防止有人绕过）', () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8'))
    expect(manifest.scripts['publish:cli']).toContain('check:versions')
    expect(manifest.scripts['release:local']).toContain('check:versions')
  })
})
