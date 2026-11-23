/**
 * 上传日志汇总文案里的「钩子」片段（唯一实现）。
 *
 * 格式：`命令钩子已执行（上传前退出码->上传后退出码）`
 * - 没配置的那一侧留空：`（0->）` / `（->0）`；
 * - 两侧都没配置 → 不出现这段（日志只写上传结果）；
 * - 退出码为 null（超时/被取消）用 `—`，不编造 0；
 * - 任一钩子失败 → `执行失败`（上传前失败时调用方还会补“已中止上传”）。
 */
export interface HookResultLike {
  kind?: 'script' | 'command'
  status: 'success' | 'failed' | 'skipped'
  exitCode: number | null
}

export interface HookLogLike {
  preUpload?: HookResultLike
  postUpload?: HookResultLike
}

function code(hook: HookResultLike | undefined): string {
  // skipped（如 FTP 无 exec）不是“跑了但码未知”，与“未配置”一样留空：
  // 否则汇总写「（—→）」而明细写「命令 跳过」，同一屏两种说法
  if (!hook || hook.status === 'skipped') return ''
  return hook.exitCode === null ? '—' : String(hook.exitCode)
}

export function hookSummary(log: HookLogLike): string {
  const pre = log.preUpload
  const post = log.postUpload
  if (!pre && !post) return ''
  const kinds = [pre?.kind, post?.kind].filter((kind): kind is 'script' | 'command' => !!kind)
  // `''` = 混合类型：只说“钩子”，不对未配置的类型下结论
  const noun =
    kinds.length > 0 && kinds.every((kind) => kind === 'command')
      ? '命令'
      : kinds.length > 0 && kinds.every((kind) => kind === 'script')
        ? '脚本'
        : ''
  const failed = pre?.status === 'failed' || post?.status === 'failed'
  if (failed) return `${noun}钩子执行失败（${code(pre)}→${code(post)}）`
  // 两段都被跳过（协议不支持）：如实写“已跳过”，不冒充“已执行”
  const allSkipped = (!pre || pre.status === 'skipped') && (!post || post.status === 'skipped')
  if (allSkipped) return `${noun}钩子已跳过`
  return `${noun}钩子已执行（${code(pre)}→${code(post)}）`
}
