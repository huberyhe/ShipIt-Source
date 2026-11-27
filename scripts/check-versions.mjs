#!/usr/bin/env node
/**
 * 发布门禁 1：版本号一致性（离线、确定性）。
 *
 * 唯一权威是根 `package.json.version`；其余"声明了版本号"的地方都是它的投影，
 * 任何一处漂移都会让用户看到两个版本（最常见的后果：装到 1.3.2 的桌面版，
 * 文档却写 1.3.0，然后用户去 npm 装了个对不上的 CLI）。
 *
 * 用法：
 *   node scripts/check-versions.mjs                 # 全量（发布前必须绿）
 *   node scripts/check-versions.mjs --scope=publish # 只查构建/发布产物侧，可随时跑
 *   node scripts/check-versions.mjs --fix           # 按 package.json 就地改写（仅文本/锁定文件）
 *   node scripts/check-versions.mjs --json          # 机器可读
 *
 * 退出码：0 = 一致；1 = 有漂移；2 = 脚本/用法错误（不要和「不一致」混为一谈）。
 *
 * 为什么不在 `npm test` 里跑：文档里的版本跟随**已发布**版本，本地把
 * `package.json` 提前 bump 之后、真正发版之前，这段时间文档"落后"是正常的。
 * 因此它是**发布前**门禁（`npm run release:local` / `publish:cli` 会先跑它），
 * 而不是每次提交都要绿的常驻检查。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const DEFAULT_ROOT = fileURLToPath(new URL('..', import.meta.url))

/**
 * 每一处"声明了版本"的位置。
 *
 * - `scope: 'publish'`：只影响构建/发布产物（锁定文件、生成的包清单），随时可校验
 * - `scope: 'all'`：面向用户的文档，只在发布前要求与 `package.json` 一致
 * - `generated: true`：构建产物，缺失时跳过（不要为了让它绿而手改产物）
 */
export const SURFACES = [
  {
    id: 'lock.root',
    label: 'package-lock 根版本',
    file: 'package-lock.json',
    scope: 'publish',
    json: ['version'],
    fixable: true
  },
  {
    id: 'lock.packages',
    label: 'package-lock packages[""]',
    file: 'package-lock.json',
    scope: 'publish',
    json: ['packages', '', 'version'],
    fixable: true
  },
  {
    id: 'dist-cli',
    label: 'dist-cli 包清单',
    file: 'dist-cli/package.json',
    scope: 'publish',
    json: ['version'],
    generated: true
  },
  {
    id: 'readme.current',
    label: 'README 版本章节',
    file: 'README.md',
    scope: 'all',
    text: /当前 `(\d+\.\d+\.\d+[^`]*)`（版本唯一来源/,
    fixable: true
  },
  {
    id: 'docs.cli',
    label: 'docs/CLI-README 当前发布版本',
    file: 'docs/CLI-README.md',
    scope: 'all',
    text: /当前发布版本：\*\*(\d+\.\d+\.\d+[^*]*)\*\*/,
    fixable: true
  },
  {
    id: 'docs.release',
    label: 'docs/RELEASE-README 版本徽章',
    file: 'docs/RELEASE-README.md',
    scope: 'all',
    text: /badge\/version-(.+?)-blue/,
    // 动态徽章（跟随 GitHub Release）不存版本字面量，自然无需同步：
    // 写死版本号的徽章会漂，换成动态的反而更省心，不要把它判成“漏了”
    dynamic: /img\.shields\.io\/github\/v\/release\//,
    fixable: true
  }
]

export function readSourceVersion(root = DEFAULT_ROOT) {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8'))
  if (typeof manifest.version !== 'string' || !manifest.version) {
    throw new Error('package.json 缺少 version 字段')
  }
  return manifest.version
}

function lineOf(text, index) {
  if (index < 0) return null
  return text.slice(0, index).split('\n').length
}

function inspectJson(surface, root) {
  const data = JSON.parse(readFileSync(join(root, surface.file), 'utf-8'))
  let node = data
  for (const key of surface.json) {
    if (node === null || typeof node !== 'object') return { found: null }
    node = node[key]
  }
  return { found: typeof node === 'string' ? node : null }
}

function inspectText(surface, root) {
  const text = readFileSync(join(root, surface.file), 'utf-8')
  const match = surface.text.exec(text)
  if (!match) {
    if (surface.dynamic && surface.dynamic.test(text)) {
      return { skipped: true, note: '动态徽章，无需同步' }
    }
    return { found: null, note: '没找到版本声明' }
  }
  return { found: match[1], line: lineOf(text, match.index) }
}

/**
 * @returns {{ version: string, ok: boolean, rows: Array<{id:string,label:string,file:string,scope:string,
 *   found:string|null,line:number|null,ok:boolean,skipped:boolean,note?:string}> }}
 */
export function checkVersions({ root = DEFAULT_ROOT, scope = 'all' } = {}) {
  if (scope !== 'all' && scope !== 'publish') {
    throw new Error(`scope 只能是 all 或 publish（收到：${scope}）`)
  }
  const version = readSourceVersion(root)
  const rows = []

  for (const surface of SURFACES) {
    if (scope === 'publish' && surface.scope !== 'publish') continue
    const path = join(root, surface.file)
    const base = {
      id: surface.id,
      label: surface.label,
      file: surface.file,
      scope: surface.scope,
      found: null,
      line: null,
      ok: false,
      skipped: false
    }

    if (!existsSync(path)) {
      rows.push(
        surface.generated
          ? { ...base, ok: true, skipped: true, note: '产物不存在，跳过' }
          : { ...base, note: '文件不存在' }
      )
      continue
    }

    const result = surface.json ? inspectJson(surface, root) : inspectText(surface, root)
    if (result.skipped) {
      rows.push({ ...base, ...result, ok: true, skipped: true })
      continue
    }
    rows.push({
      ...base,
      ...result,
      ok: result.found === version,
      note: result.found === null ? result.note ?? '未读到版本号' : undefined
    })
  }

  return { version, ok: rows.every((row) => row.ok), rows }
}

/**
 * 按 `package.json` 就地改写可修复的位置。
 * 只动"版本字面量"本身，不重排文件；产物（generated）不修，交给重新构建。
 */
export function fixVersions({ root = DEFAULT_ROOT, scope = 'all' } = {}) {
  const version = readSourceVersion(root)
  const fixed = []

  for (const surface of SURFACES) {
    if (surface.scope !== 'publish' && scope === 'publish') continue
    if (!surface.fixable) continue
    const path = join(root, surface.file)
    if (!existsSync(path)) continue

    if (surface.json) {
      const data = JSON.parse(readFileSync(path, 'utf-8'))
      let node = data
      for (const key of surface.json.slice(0, -1)) {
        node = node?.[key]
      }
      const leaf = surface.json[surface.json.length - 1]
      if (node && typeof node === 'object' && node[leaf] !== version) {
        node[leaf] = version
        writeFileSync(path, JSON.stringify(data, null, 2) + '\n', 'utf-8')
        fixed.push(surface.id)
      }
      continue
    }

    const text = readFileSync(path, 'utf-8')
    if (!surface.text.test(text)) continue
    const next = text.replace(surface.text, (whole, captured) =>
      captured === version ? whole : whole.replace(captured, version)
    )
    if (next !== text) {
      writeFileSync(path, next, 'utf-8')
      fixed.push(surface.id)
    }
  }

  return { version, fixed }
}

export function formatReport(result, { scope = 'all' } = {}) {
  const lines = [
    `版本唯一权威：package.json → ${result.version}（scope=${scope}）`,
    ''
  ]
  for (const row of result.rows) {
    const where = row.line ? `${row.file}:${row.line}` : row.file
    if (row.skipped) {
      lines.push(`  · ${row.label.padEnd(28)} ${where}  跳过（${row.note}）`)
    } else if (row.ok) {
      lines.push(`  ✓ ${row.label.padEnd(28)} ${where}  ${row.found}`)
    } else {
      const shown = row.found === null ? `未读到（${row.note ?? '格式不匹配'}）` : row.found
      lines.push(`  ✗ ${row.label.padEnd(28)} ${where}  ${shown}  ← 期望 ${result.version}`)
    }
  }
  lines.push('')
  lines.push(result.ok ? '版本号一致。' : '版本号不一致：发布前必须全部对齐（可用 --fix 按 package.json 改写）。')
  return lines.join('\n')
}

function parseArgs(argv) {
  const options = { scope: 'all', fix: false, json: false, help: false }
  for (const arg of argv) {
    if (arg === '--fix') options.fix = true
    else if (arg === '--json') options.json = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg.startsWith('--scope=')) options.scope = arg.slice('--scope='.length)
    else return { error: `未知参数：${arg}` }
  }
  return { options }
}

const USAGE = `用法：node scripts/check-versions.mjs [--scope=all|publish] [--fix] [--json]

  --scope=all       （默认）文档 + 产物全部对齐 package.json —— 发布前必须绿
  --scope=publish   只查锁定文件与构建产物，可随时跑
  --fix             按 package.json 就地改写可修复项
  --json            输出机器可读结果`

export function run(argv, { root = DEFAULT_ROOT } = {}) {
  const parsed = parseArgs(argv)
  if (parsed.error) {
    console.error(`${parsed.error}\n\n${USAGE}`)
    return 2
  }
  const { options } = parsed
  if (options.help) {
    console.log(USAGE)
    return 0
  }

  try {
    if (options.fix) {
      const { version, fixed } = fixVersions({ root, scope: options.scope })
      console.log(fixed.length ? `已按 ${version} 统一：${fixed.join('、')}` : `无需改写（已是 ${version}）`)
    }
    const result = checkVersions({ root, scope: options.scope })
    if (options.json) {
      console.log(JSON.stringify({ ...result, scope: options.scope }, null, 2))
    } else {
      console.log(formatReport(result, { scope: options.scope }))
    }
    return result.ok ? 0 : 1
  } catch (error) {
    console.error(`[check-versions] ${error.message}`)
    return 2
  }
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href

if (invokedDirectly) {
  process.exit(run(process.argv.slice(2)))
}
