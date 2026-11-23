/**
 * 管理端点的路由处理器（32 条）。
 *
 * 与公开端点共用 `Runtime` 的同一批服务对象；这里只做参数解析、脱敏与事件通知。
 * 秘密处理遵循 F1：写入走 SecretOp，读取只返回 hasPassword/hasPassphrase。
 */
import { errEnvelope, okEnvelope, PROTOCOL_VERSION } from '../shared/cli-contract'
import type { DeployTarget, TargetSecrets } from '../shared/types'
import { toTargetSummary } from '../main/services/server-handlers'
import { loadServerConfig, rotateToken, saveServerConfig } from '../main/services/server-config'
import type { RequestContext, RouteHandler } from '../main/services/local-server'
import type { Runtime } from './runtime'
import type { EventHub } from './events'
import { applySecrets, cloneSecrets, resolveDraftConnection, toTargetView } from './target-secrets'
import { toSlashes } from '../shared/paths'
import { deployTargetSignature } from '../shared/deploy-signature'
import { attemptEntry, entryFromResult } from './deploy-log'
import { DEFAULT_LIST_LIMIT } from './deploy-history'

type Body = Record<string, any>

export function buildAdminHandlers (rt: Runtime, events: EventHub): Record<string, RouteHandler> {
  const ok = (data: unknown) => okEnvelope(data)
  const body = (ctx: RequestContext): Body => (ctx.body && typeof ctx.body === 'object' ? ctx.body as Body : {})
  const str = (ctx: RequestContext, key: string): string => String(ctx.query.get(key) ?? body(ctx)[key] ?? '')
  const notifyConfig = () => rt.notify('config.changed', null)
  /** 历史写入失败只留痕（不能把一次写盘失败报成上传失败） */
  const reportHistoryError = (error: unknown): void => {
    process.stderr.write(`[shipit] 上传日志写入失败：${error instanceof Error ? error.message : String(error)}\n`)
  }

  return {
    // ---- 配置与目标 ----
    configGet: async () => {
      // F1：读配置也不回显目标秘密
      const config = await rt.configStore.load()
      return ok({ ...config, deploymentTargets: config.deploymentTargets.map(toTargetView) })
    },

    configSave: async (ctx) => {
      await rt.configStore.patchOwned(body(ctx).config ?? {})
      notifyConfig()
      // 不能把完整配置回给 HTTP：目标秘密不得出现在任何响应中（F1 / P1-4）
      const config = await rt.configStore.load()
      return ok({ ...config, deploymentTargets: config.deploymentTargets.map(toTargetView) })
    },

    targetDetail: async (ctx) => {
      const name = str(ctx, 'name')
      const target = (await rt.configStore.load()).deploymentTargets.find((t) => t.name === name)
      return target ? ok(toTargetView(target)) : errEnvelope('NO_TARGET', `目标不存在：${name}`)
    },

    targetAdd: async (ctx) => {
      const { target, secrets } = body(ctx) as { target: DeployTarget; secrets?: TargetSecrets }
      // 新增目标同样剥离明文秘密字段，只按 SecretOp 写入
      const { password: _pw, passphrase: _pp, ...safeTarget } = (target ?? {}) as any
      // 名称唯一性必须服务端把关（B-4）：部署按 name 解析目标，重名会发错服务器。
      // 渲染层虽然校验，但那是 UI 约束，不能当作数据不变量。
      const name = String(safeTarget?.name ?? '').trim()
      if (!name) return errEnvelope('USAGE', '目标名不能为空')
      const all = (await rt.configStore.load()).deploymentTargets
      if (all.some((t) => t.name === name)) return errEnvelope('USAGE', `目标名已存在：${name}`)
      await rt.configStore.addTarget(applySecrets(safeTarget, secrets))
      notifyConfig()
      return ok(null)
    },

    targetUpdate: async (ctx) => {
      const { id, updates, secrets } = body(ctx) as { id: string; updates: Partial<DeployTarget>; secrets?: TargetSecrets }
      const all = (await rt.configStore.load()).deploymentTargets
      const current = all.find((t) => t.id === id)
      if (!current) return errEnvelope('NO_TARGET', `目标不存在：${id}`)
      // 普通字段与秘密分开：updates 里的空密码不能覆盖已存值（P1-2）
      const { password: _pw, passphrase: _pp, ...safeUpdates } = (updates ?? {}) as any
      const merged = applySecrets({ ...current, ...safeUpdates }, secrets)
      // 改名同样要查重（排除自己）：否则两个目标同名后，部署按 name 解析会发错服务器
      const nextName = String(merged.name ?? '').trim()
      if (!nextName) return errEnvelope('USAGE', '目标名不能为空')
      if (all.some((t) => t.id !== id && t.name === nextName)) {
        return errEnvelope('USAGE', `目标名已存在：${nextName}`)
      }
      await rt.configStore.updateTarget(id, merged)
      notifyConfig()
      return ok(null)
    },

    targetRemove: async (ctx) => {
      await rt.configStore.removeTarget(body(ctx).id)
      notifyConfig()
      return ok(null)
    },

    targetReorder: async (ctx) => {
      await rt.configStore.reorderTargets(body(ctx).ids ?? [])
      notifyConfig()
      return ok(null)
    },

    targetClone: async (ctx) => {
      const { sourceId, target, secrets } = body(ctx) as {
        sourceId: string
        target: DeployTarget
        secrets?: TargetSecrets
      }
      const all = (await rt.configStore.load()).deploymentTargets
      const source = all.find((t) => t.id === sourceId)
      if (!source) return errEnvelope('NO_TARGET', `源目标不存在：${sourceId}`)
      const name = String(target?.name ?? '').trim()
      if (!name) return errEnvelope('USAGE', '目标名不能为空')
      if (all.some((t) => t.name === name)) return errEnvelope('USAGE', `目标名已存在：${name}`)
      // 先复制源秘密，再叠加本次 SecretOp（F5）：否则用户复制后改的密码会被源密码覆盖
      const cloned = cloneSecrets(source, target)
      await rt.configStore.addTarget(secrets ? applySecrets(cloned, secrets) : cloned)
      notifyConfig()
      return ok(null)
    },

    mappingAdd: async (ctx) => {
      await rt.configStore.addMapping(body(ctx).targetId, body(ctx).mapping)
      notifyConfig()
      return ok(null)
    },

    mappingUpdate: async (ctx) => {
      await rt.configStore.updateMapping(body(ctx).targetId, body(ctx).mappingId, body(ctx).updates)
      notifyConfig()
      return ok(null)
    },

    mappingRemove: async (ctx) => {
      await rt.configStore.removeMapping(body(ctx).targetId, body(ctx).mappingId)
      notifyConfig()
      return ok(null)
    },

    // ---- 服务端管理（token 只在这里返回）----
    serverConfigGet: async () => ok(await loadServerConfig(rt.configStore.path)),

    serverConfigSave: async (ctx) => {
      const saved = await saveServerConfig(rt.configStore.path, body(ctx).patch ?? {})
      await rt.syncPublicListener()
      notifyConfig()
      return ok(saved)
    },

    serverTokenRotate: async () => {
      const config = await rotateToken(rt.configStore.path)
      await rt.syncPublicListener()
      notifyConfig()
      return ok(config)
    },

    serverExport: async () => {
      // 用**实际监听状态**而不是配置意图（评审 C 级）：published=true 但端口被占时
      // listening 会是 false，此时导出的端口和令牌连不上，导出前必须拦住。
      const publicState = rt.serverState().public
      if (!rt.published() || !publicState.listening) {
        return errEnvelope(
          'BACKEND_UNAVAILABLE',
          publicState.error ?? '服务未发布（或未成功监听），无法导出连接串'
        )
      }
      const config = await loadServerConfig(rt.configStore.path)
      return ok({
        port: publicState.port,
        bound: publicState.bound,
        token: config.token,
        bind: config.bind,
        protocolVersion: PROTOCOL_VERSION,
        fingerprint: rt.publicFingerprint()
      })
    },

    // ---- 文件 ----
    filesTree: async (ctx) => ok(await rt.files.buildTree(str(ctx, 'root'))),
    filesExpand: async (ctx) => ok(await rt.files.expandDirectory(str(ctx, 'dir'))),
    filesCollect: async (ctx) => ok(await rt.files.collectFilesForUpload(str(ctx, 'dir'), body(ctx).maxFiles)),

    // ---- Git 明细 ----
    gitCheckRepo: async (ctx) => ok(await rt.git.hasAnyRepository(str(ctx, 'project'))),
    gitAuthors: async (ctx) => ok(await rt.git.getAuthors(str(ctx, 'project'))),
    gitDiff: async (ctx) => ok(await rt.git.getFileDiff(str(ctx, 'project'), str(ctx, 'filePath'))),
    gitCommitFiles: async (ctx) => ok(await rt.git.getCommitFiles(str(ctx, 'project'), str(ctx, 'rev'))),

    // 桌面专用完整视图：返回服务层原始对象（公开端点保持原契约）
    gitStatusFull: async (ctx) => ok(await rt.git.getStatusView(str(ctx, 'project'))),
    gitLogFull: async (ctx) =>
      ok(
        await rt.git.getLogView(str(ctx, 'project'), {
          ...(ctx.query.get('branch') ? { branch: String(ctx.query.get('branch')) } : {}),
          ...(ctx.query.get('author') ? { author: String(ctx.query.get('author')) } : {}),
          ...(ctx.query.get('maxCount') ? { maxCount: Number(ctx.query.get('maxCount')) } : {})
        })
      ),
    gitBranchesFull: async (ctx) => ok(await rt.git.getBranches(str(ctx, 'project'))),

    // ---- 草稿目标与桌面直连 ----
    planPreview: async (ctx) => {
      const { files, projectRoot, target } = body(ctx)
      return ok(await rt.deployService.buildUploadPlan(files ?? [], projectRoot, target))
    },

    testConnDraft: async (ctx) => {
      const { target, secrets, cloneFrom } = body(ctx)
      // 桌面传的是 target.id；兼容显式 targetId（P1-5）
      const targetId = body(ctx).targetId ?? target?.id
      // 草稿测试已存目标：表单留空的密码沿用已存值（F1 / A5）；新目标直接使用草稿值（A6）
      const saved = targetId
        ? (await rt.configStore.load()).deploymentTargets.find((item) => item.id === targetId)
        : undefined
      // 草稿里的 SecretOp / 复制来源必须生效（R7），且顺序与保存一致：
      // 先 cloneSecrets 再 applySecrets —— 否则“复制后改密码/清除密码”测的是源目标的旧凭据。
      const cloneSource = cloneFrom
        ? (await rt.configStore.load()).deploymentTargets.find((item) => item.id === cloneFrom)
        : undefined
      const resolved = resolveDraftConnection(saved, target, secrets, cloneSource)
      return ok(await rt.deployService.testConnection(resolved))
    },

    deployDirect: async (ctx) => {
      const b = body(ctx)
      const { windowId, files, targetName, expectFiles, targetSignature } = b
      const projectRoot = typeof b.projectRoot === 'string' ? b.projectRoot : ''
      /**
       * 被拒的**尝试**也要进历史（产品决策）：用户点完上传、弹窗消失却什么都没记下，
       * 只能靠重启前的内存 —— 这正是当初加伪条目要解决的问题。
       */
      const recordAttempt = (message: string): void => {
        const entry = attemptEntry({ projectRoot, targetName: String(targetName ?? ''), message })
        if (entry) void rt.history.append(entry).catch(reportHistoryError)
      }
      if (rt.isDraining()) {
        recordAttempt('后端正在退出，已拒绝新任务')
        return errEnvelope('BACKEND_UNAVAILABLE', '后端正在退出，拒绝新任务')
      }
      // 策略 D′：项目根必填。此前这个字段被直接丢弃，客户端给的 localPath/remotePath 原样执行。
      if (!projectRoot) {
        // 没有项目根就没法分辨该记到哪个项目：只留痕，不入库
        return errEnvelope('USAGE', '缺少项目根：上传必须显式指定项目（不接受跟随窗口焦点）')
      }
      const target = await rt.targetByName(targetName).catch(() => null)
      if (!target) {
        recordAttempt(`目标不存在：${targetName ?? '(未命名)'}`)
        return errEnvelope('NO_TARGET', `目标不存在：${targetName ?? '(未命名)'}`)
      }

      // 1) 确认之后目标配置被改过 → 拒绝。
      // 否则"弹窗里的路径"与"实际连的机器/映射"可以不是同一套（另一个窗口保存了新主机）。
      if (typeof targetSignature === 'string' && targetSignature && targetSignature !== deployTargetSignature(target)) {
        recordAttempt('目标配置在确认后已被修改（主机/端口/账号/映射/上传后脚本）')
        return errEnvelope(
          'PLAN_STALE',
          '目标配置在确认后已被修改（主机/端口/账号/映射/上传后脚本）',
          '请重新预览并确认；配置可能被另一个窗口改过'
        )
      }

      // 2) 服务端重算任务：客户端只能指定"选哪些路径"，不能指定 localPath / remotePath。
      // 这一步同时负责“链接不跟随 + 真实路径在项目内 + 映射匹配”，与 /plan 完全同一套。
      // 用 buildUploadPlan（而不是 buildUploadTasks）：同一次遍历里顺带拿到**跳过项**，
      // 与预览完全同一套判定。只取 tasks 的话，日志里永远看不到“哪些文件没匹配上映射”。
      const plan = await rt.deployService.buildUploadPlan(
        Array.isArray(files) ? files.map(String) : [],
        projectRoot,
        target
      )
      const tasks = plan.tasks
      if (tasks.length === 0) {
        recordAttempt('没有可上传的文件（请检查选择与目录映射）')
        return errEnvelope('EMPTY_SELECTION', '没有可上传的文件', '请重新选择文件，或检查目标的目录映射')
      }

      // 3) 集合漂移：与公开 /deploy 的 expectFiles 同口径（确认时 5 个、现在 6 个就不能静默多传）
      if (Array.isArray(expectFiles)) {
        const actual = tasks.map((task) => toSlashes(task.relativePath)).sort()
        const want = [...new Set(expectFiles.map((path) => toSlashes(String(path))))].sort()
        const drift = want.length !== actual.length || want.some((path, index) => path !== actual[index])
        if (drift) {
          recordAttempt(`计划已过期：确认时 ${want.length} 个，现在 ${actual.length} 个`)
          return errEnvelope(
            'PLAN_STALE',
            `计划已过期：当前将上传的文件集合与确认时不一致（确认时 ${want.length} 个，现在 ${actual.length} 个）`,
            '请重新预览确认后再上传（文件可能在确认之后被修改/删除/新增）',
            { expected: want, actual }
          )
        }
      }
      const result = await rt.deployService.deploy(
        tasks,
        target,
        (current, total, file, bytes) =>
          rt.notify('deploy.progress', { windowId, current, total, file, bytes }),
        'desktop',
        {
          windowId,
          // 上传前命令以项目根为 cwd（否则会在后端进程的启动目录里跑构建）
          projectRoot,
          // 排队时告知界面“前面还有几个”：否则会先弹一个不动的进度卡
          onQueued: (ahead) => rt.notify('deploy.queued', { windowId, ahead })
        }
      )
      // 落盘与广播用同一份组装（含 skipped 明细）—— 否则历史里会丢“哪些被跳过”
      const entry = entryFromResult({
        result,
        origin: 'desktop',
        projectRoot,
        skippedDetails: plan.skipped.map((skip) => ({
          relativePath: skip.relativePath,
          remotePath: '',
          status: 'skipped' as const
        }))
      })
      void rt.history.append(entry).catch(reportHistoryError)
      return ok(result)
    },

    // ---- 上传日志历史 ----
    historyList: async (ctx) => {
      // project **必填**：允许“不传=全部”就等于把隔离做成一条 UI 约定，
      // 一次空路径就会让面板展示别的项目的日志。
      const project = str(ctx, 'project')
      if (!project) return errEnvelope('USAGE', '缺少项目：历史日志只能按项目读取')
      await rt.refreshHistoryRetention()
      const rawLimit = Number(str(ctx, 'limit') || DEFAULT_LIST_LIMIT)
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : DEFAULT_LIST_LIMIT
      return ok(await rt.history.list(project, limit))
    },

    historyClear: async (ctx) => {
      // 同样必填：'清空全部项目'是跨项目的破坏性操作，产品明确不提供
      const project = str(ctx, 'project')
      if (!project) return errEnvelope('USAGE', '缺少项目：只能清空指定项目的历史')
      const removed = await rt.history.clear(project)
      // 多窗口一致：让所有窗口重新拉一次（已删的条目不能还挂在面板上）
      rt.notify('history.changed', { project })
      return ok({ removed })
    },

    deployCancel: async (ctx) => {
      // 只取消当前正在执行的那个任务：排队中的继续（用户点“取消”指的是眼前这个上传）
      rt.deployService.abortCurrent('desktop', body(ctx).windowId)
      return ok(null)
    },

    // ---- 项目视图与窗口 ----
    projectsRecent: async () => ok((await rt.configStore.load()).recentProjects ?? []),

    projectViewGet: async (ctx) => ok(await rt.configStore.getProjectViewState(str(ctx, 'project'))),

    projectViewSave: async (ctx) => {
      const { project, patch } = body(ctx)
      await rt.configStore.saveProjectViewState(project, patch)
      return ok(null)
    },

    projectsSync: async (ctx) => {
      const { list, current } = body(ctx)
      rt.setOpenedProjects(list ?? [])
      rt.setCurrentProject(current ?? null)
      return ok(null)
    },

    // ---- 运维 ----
    events: (ctx) => {
      events.attach(ctx.raw!.req, ctx.raw!.res)
      // raw 路由：返回值被忽略（响应已由 handler 接管）
      return okEnvelope(null)
    },

    shutdown: async (ctx) => {
      const { phase = 'prepare', deadlineMs = 5000 } = body(ctx)
      const result = await rt.shutdown(phase, deadlineMs)
      if ((result as { drained?: boolean }).drained || phase === 'force') {
        // 先返回响应，再停 listener 并退出（否则 stopAll 会杀掉当前连接）
        setTimeout(() => {
          void rt.finalize().finally(() => process.exit(0))
        }, 100)
      }
      return ok(result)
    }
  }
}
