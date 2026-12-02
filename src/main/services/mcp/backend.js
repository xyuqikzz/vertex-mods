import { readTaskRecovery } from './taskRecovery.js'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import { invokeAgentTool } from '../ai/agent/toolRegistry.js'
import { getAiAgentToolDescriptor } from '../../../shared/ai/tools/ai-agent-tool-schemas.js'
import { getAgentTask } from '../ai/agent/taskCenter.js'
import db from '../../db/dbInstance.js'
import { getGameList } from '../../db/games/game.js'
import { fail, digest } from './store.js'
import { project } from './projection.js'
import { getAiAgentFeatureFlags } from '../../ipc/game/featureFlags.js'
import { archiveHash, configApprovalRows, gameFingerprint, previewFingerprint } from './installGuard.js'
import { validateInstallRuleConfig } from '../ai/agent/tools/installRuleConfigWriterTool.js'

const checked = (result) => {
  if (result?.success === false) {
    const code = String(result.errorCode || '')
    if (
      [
        'plan_changed',
        'interrupted',
        'permission_denied',
        'reference_not_found',
        'cancelled'
      ].includes(code)
    )
      throw fail(code)
    throw fail(
      /credential|auth|api_key/i.test(code)
        ? 'credential_required'
        : /source|unsupported/i.test(code)
          ? 'source_unavailable'
          : 'internal_error'
    )
  }
  return result
}
const game = (id) => db.get('SELECT * FROM games WHERE id=?', [id])
function context(row) {
  return {
    game: {
      id: row.id,
      localGameId: row.id,
      gameId: row.id,
      appId: row.app_id,
      steamAppId: row.app_id,
      source: row.source,
      businessSource: row.source,
      sourceGameId: row.source_id,
      sourceSlug: row.source_slug,
      domainName: row.source_slug,
      name: row.name,
      clientRootPath: row.client_root_path,
      gameRoot: row.client_root_path,
      installRoot: row.client_root_path
    },
    route: { query: {} },
    businessSource: row.source
  }
}
function sourceArgs(row) {
  return {
    source: row.source,
    gameId: String(row.source_id || ''),
    domainName: row.source_slug || '',
    community: row.source_slug || ''
  }
}
// MCP 对外的统一排序值按来源翻译成各自的参数。
const SEARCH_SORT = {
  thunderstore: {
    downloads: 'most-downloaded',
    updated: 'last-updated',
    endorsements: 'top-rated',
    newest: 'newest'
  },
  ficsit: {
    downloads: 'downloads_desc',
    updated: 'updated_desc',
    endorsements: 'popularity_desc',
    newest: 'created_desc'
  }
}
const RULE_SOURCES = new Set(['nexus', 'modio'])
const parseRule = (value) => {
  if (value && typeof value === 'object') return value
  try {
    const parsed = JSON.parse(String(value || ''))
    return parsed && typeof parsed === 'object' && Object.keys(parsed).length ? parsed : null
  } catch {
    return null
  }
}
const requireGame = (id) => {
  const row = game(id)
  if (!row) throw fail('reference_not_found')
  return row
}
// 样本包只来自 MCP 运行时解析过的引用：用户选的本地包（filePath）或本连接的下载任务（jobId）。
const sampleArgs = (target) =>
  target?.filePath
    ? { filePath: target.filePath }
    : target?.jobId
      ? { jobId: target.jobId, ...(target.itemId ? { itemId: target.itemId } : {}) }
      : {}
const JOB_DONE = new Set(['completed', 'completed_with_warning'])
const JOB_FAILED = new Set(['failed', 'partial_failed', 'precheck_blocked'])
async function inspectArtifact(filePath) {
  if (
    !path.isAbsolute(filePath) ||
    /^(\\\\|\/\/)/.test(filePath) ||
    !/\.(zip|7z|rar)$/i.test(filePath)
  )
    throw fail('invalid_arguments')
  const canonical = await realpath(filePath)
  const info = await lstat(canonical)
  if (!info.isFile() || info.size === 0) throw fail('invalid_arguments')
  return { path: canonical, hash: await archiveHash(canonical), size: info.size }
}

// 在写入前同步重读实际生效的规则，覆盖本地优先于云端的两种来源。
async function loadEffectiveRuleReader(row) {
  const source = String(row.source || '')
  if (!RULE_SOURCES.has(source))
    return () => ({
      source,
      writable: false,
      origin: 'unsupported',
      ruleVersion: 0,
      ruleJson: null
    })
  if (source === 'nexus') {
    const override = await import('../../db/sources/nexus/nexusRuleOverride.js')
    const cloud = await import('../../db/sources/nexus/nexusRule.js')
    return () => {
      const local = override.getNexusGameRuleOverride({
        domainName: row.source_slug,
        nexusGameId: Number(row.source_id) || 0
      })
      const localRule = parseRule(local?.ruleJson)
      if (localRule)
        return {
          source,
          writable: true,
          origin: 'local',
          ruleVersion: local.ruleVersion,
          ruleJson: localRule
        }
      const remote = cloud.getLatestNexusGameRuleByNexusGameId(Number(row.source_id) || 0)
      const remoteRule = parseRule(remote?.ruleJson)
      return {
        source,
        writable: true,
        origin: remoteRule ? 'cloud' : 'none',
        ruleVersion: remoteRule ? remote.ruleVersion : 0,
        ruleJson: remoteRule
      }
    }
  }
  const modio = await import('../../db/sources/modio/modioRule.js')
  return () => {
    const latest = modio.getLatestModioGameRuleByModioGameId(Number(row.source_id) || 0)
    const rule = parseRule(latest?.ruleJson)
    return {
      source,
      writable: true,
      origin: rule ? (latest.sourceType === 'local_override' ? 'local' : 'cloud') : 'none',
      ruleVersion: rule ? latest.ruleVersion : 0,
      ruleJson: rule
    }
  }
}

export const mcpBackend = {
  game,
  managementGames: () => getGameList().map((row) => ({ id: Number(row.id), name: row.name })),
  toolEnabled: (name) => {
    const descriptor = getAiAgentToolDescriptor(name)
    return (
      descriptor?.enabled === true &&
      (!['execute', 'destructive'].includes(descriptor.permissionLevel) ||
        getAiAgentFeatureFlags().enableAgentWriteTools)
    )
  },
  invoke: invokeAgentTool,
  inspectArtifact,
  async management(registry, getEvent) {
    const { createModManagement } = await import('./modManagement.js')
    const { resolveInstalledDependencyMods, inspectModConfigTransition } = await import('../gameOperations.js')
    const { createModLifecyclePlanTool } = await import('../ai/agent/tools/modLifecycleTool.js')
    const thunderPayload = (g, m, enabled) => ({
      community: g.source_slug || g.source_id,
      appId: g.app_id,
      profileName: m.profile_name || 'default',
      packageFullName: m.source_mod_key,
      enabled
    })
    return createModManagement({
      db,
      game,
      registry,
      dependencies: resolveInstalledDependencyMods,
      inspectConfig: inspectModConfigTransition,
      lifecyclePlan: (args) => createModLifecyclePlanTool(args),
      lifecycleExecute: (args, ctx) =>
        invokeAgentTool('vertex.mod.lifecycle_execute', args, { ...ctx, event: getEvent() }),
      async previewThunder(g, m, enabled) {
        const { previewThunderstoreToggle } = await import('../../ipc/game/thunderstore.js')
        return previewThunderstoreToggle(thunderPayload(g, m, enabled), m.id)
      },
      async thunderToggle(g, m, enabled, check) {
        const { thunderstoreSetModEnabled } = await import('../../ipc/game/thunderstore.js')
        if (g.source !== 'thunderstore') throw fail('source_unavailable')
        return thunderstoreSetModEnabled(thunderPayload(g, m, enabled), check)
      }
    })
  },
  async sampleFingerprint(target) {
    const tasks = await import('../../ipc/game/source-install-task/taskStore.js')
    const item = tasks.getJobItems(target.jobId).find((i) => i.item_id === target.itemId)
    const file = item && tasks.getArtifactByKey(item.artifact_key)?.file_path
    if (!file) throw fail('archive_required')
    return (await inspectArtifact(file)).hash
  },
  async taskRecovery(jobId) {
    const tasks = await import('../../ipc/game/source-install-task/taskStore.js')
    return readTaskRecovery(jobId, {
      getJob: tasks.getJob,
      getItems: tasks.getJobItems,
      artifact: tasks.getArtifactByKey,
      logs: (id) => tasks.getJobLogs(id, 20),
      games: () =>
        db.all('SELECT id,source,source_id,source_slug,app_id,client_root_path FROM games'),
      diagnose: (id) =>
        invokeAgentTool('vertex.install.failure_diagnose', { jobId: id }, { mode: 'safe' }),
      inspect: (target) =>
        invokeAgentTool(
          'vertex.install.archive.inspect',
          { ...target, limit: 80 },
          { mode: 'safe' }
        ),
      rule: (id) => mcpBackend.ruleCurrent(id)
    })
  },
  async read(id, args, workspace, ctx) {
    const row = workspace.gameId ? game(workspace.gameId) : null
    if (workspace.gameId && !row) throw fail('reference_not_found')
    const call = async (name, input, extra = {}) =>
      checked(await invokeAgentTool(name, input, { ...ctx, ...extra }))
    if (id === 'game_list')
      return call(
        'vertex.game.list',
        { keyword: args.keyword, limit: args.limit },
        { gameListOffset: args.offset }
      )
    if (id === 'game_context') return call('vertex.game.context', { gameId: row.id })
    if (id === 'mod_installed_list')
      return call('vertex.mod.installed_list', {
        gameId: row.id,
        endpointType: 0,
        keyword: args.keyword,
        limit: args.limit
      })
    if (id === 'mod_installed_detail') {
      const mod = db.get('SELECT game_id FROM mods WHERE id=?', [args.installedModId])
      if (!mod || Number(mod.game_id) !== Number(row.id)) throw fail('reference_not_found')
      return call('vertex.mod.installed_detail', { installedModId: args.installedModId })
    }
    if (id === 'mod_search')
      return call('vertex.mod.search', {
        ...sourceArgs(row),
        keyword: args.keyword,
        sort: SEARCH_SORT[row.source]?.[args.sort] || args.sort,
        page: args.page,
        limit: args.limit
      })
    if (id === 'mod_update_check') {
      const mod = db.get('SELECT game_id FROM mods WHERE id=?', [args.installedModId])
      if (!mod || Number(mod.game_id) !== Number(row.id)) throw fail('reference_not_found')
      return call('vertex.mod.update_check', {
        installedModId: args.installedModId,
        source: row.source,
        ...sourceArgs(row)
      })
    }
    if (id === 'mod_detail')
      return call('vertex.mod.detail', {
        ...sourceArgs(row),
        modId: args.modId,
        ...(args.fileId ? { fileId: args.fileId } : {}),
        fileOffset: args.fileOffset,
        fileLimit: args.fileLimit
      })
    if (id === 'source_capabilities')
      return call('vertex.source.capabilities', { source: row.source })
    if (id === 'rule_reference')
      return call('vertex.install_rule.reference_docs', {
        document: args.docId,
        keyword: args.section,
        sectionOffset: args.sectionOffset,
        maxSections: args.limit
      })
    if (id === 'conflict_detect')
      return call('vertex.conflict.detect', { gameId: row.id, endpointType: 0 })
    throw fail('permission_denied')
  },
  async resolveDependencies(gameId, candidate, ctx) {
    const row = requireGame(gameId)
    return checked(
      await invokeAgentTool(
        'vertex.install.resolve_dependencies',
        { candidate: { ...candidate, ...sourceArgs(row) }, context: context(row) },
        { ...ctx, pageContext: context(row) }
      )
    )
  },
  // 'pending' | 'paused' | 'waiting_user' | 'ready'（仅下载完成）| 'completed' | 'failed' | 'cancelled'
  async jobState(jobId) {
    const tasks = await import('../../ipc/game/source-install-task/taskStore.js')
    const job = tasks.getJob(jobId)
    if (!job) return 'failed'
    const items = tasks.getJobItems(jobId)
    const state = String(job.state || '')
    if (state === 'cancelled') return 'cancelled'
    if (items.length === 1 && items[0].state === 'file_ready') return 'ready'
    if (JOB_DONE.has(state)) return 'completed'
    if (JOB_FAILED.has(state)) return 'failed'
    if (state === 'paused') return 'paused'
    if (state === 'waiting_user_action') return 'waiting_user'
    return 'pending'
  },
  async ruleCurrent(gameId) {
    const read = await loadEffectiveRuleReader(requireGame(gameId))
    return read()
  },
  async inspectArchive(gameId, target, args, ctx) {
    const row = requireGame(gameId)
    return checked(
      await invokeAgentTool(
        'vertex.install.archive.inspect',
        {
          ...sampleArgs(target),
          offset: args.offset,
          limit: args.limit,
          ...(args.entryPath ? { entryPath: args.entryPath } : {}),
          ...(row.app_id ? { appId: row.app_id } : {})
        },
        { ...ctx, pageContext: context(row) }
      )
    )
  },
  async locationHints(gameId, args, ctx) {
    const row = requireGame(gameId)
    if (!RULE_SOURCES.has(row.source)) throw fail('source_unavailable')
    return checked(
      await invokeAgentTool(
        'vertex.install.location_hints',
        {
          sourcePlatform: row.source,
          modId: args.modId,
          ...(args.fileId ? { fileId: args.fileId } : {}),
          domainName: row.source_slug || '',
          sourceGameId: String(row.source_id || ''),
          fetchDetail: true
        },
        { ...ctx, pageContext: context(row) }
      )
    )
  },
  // 先按保存入口的同一套规则校验，再（有样本包时）用统一解包器在临时目录预演，不写入游戏目录。
  async previewRule(gameId, ruleJson, target, args, ctx) {
    const row = requireGame(gameId)
    const validation = validateInstallRuleConfig({ ruleJson })
    if (!validation.valid)
      return {
        validation: {
          valid: false,
          message: validation.message,
          diagnostics: validation.diagnostics || []
        }
      }
    const result = {
      validation: { valid: true, warnings: validation.warnings || [] },
      compiled: validation.compiled
    }
    if (!target) return result
    const preview = await invokeAgentTool(
      'vertex.install.rule.match_preview',
      {
        ruleJson: validation.compiled,
        ...sampleArgs(target),
        ...(target.filePath ? { packageFolderName: path.parse(target.filePath).name } : {}),
        gameRoot: row.client_root_path || '',
        source: row.source,
        offset: args.offset || 0,
        maxResults: args.maxResults || 20
      },
      { ...ctx, expectedGameId: row.id, pageContext: context(row) }
    )
    return { ...result, preview }
  },
  async saveRule(gameId, ruleJson, reason, ctx, expectedBaseHash, preserveRuleSource = false) {
    const row = requireGame(gameId)
    if (!RULE_SOURCES.has(row.source)) throw fail('rule_source_unsupported')
    const read = await loadEffectiveRuleReader(row)
    const beforeRuleWrite = () => {
      try {
        ctx.assertActive?.()
        return digest(read().ruleJson || null) === expectedBaseHash ? '' : 'plan_changed'
      } catch (error) {
        return error.code || 'interrupted'
      }
    }
    const result = checked(
      await invokeAgentTool(
        'vertex.install_rule.save_config',
        {
          sourcePlatform: row.source,
          ruleJson,
          ...(row.source === 'nexus'
            ? { domainName: row.source_slug || '', nexusGameId: Number(row.source_id) || undefined }
            : { modioGameId: Number(row.source_id) || undefined }),
          ...(Number(row.app_id) > 0 ? { appId: Number(row.app_id) } : {}),
          reason: String(reason || '').slice(0, 300)
        },
        { ...ctx, beforeRuleWrite, preserveRuleSource }
      )
    )
    return { ruleVersion: result.ruleVersion }
  },
  async prepare(gameId, candidate, artifact, installChoices, ctx) {
    const row = game(gameId)
    if (!row || candidate.source !== row.source || !['nexus', 'modio'].includes(row.source))
      throw fail('source_unavailable')
    const actual = artifact ? await inspectArtifact(artifact.path) : null
    if (artifact && actual.hash !== artifact.hash) throw fail('plan_changed')
    const targetFingerprint = gameFingerprint(row)
    const result = await invokeAgentTool(
      'vertex.install.inspect_plan',
      {
        candidate: {
          ...sourceArgs(row),
          modId: String(candidate.modId || candidate.id || ''),
          fileId: String(candidate.fileId || ''),
          version: String(candidate.version || ''),
          name: String(candidate.name || candidate.title || ''),
          ...(actual ? { filePath: actual.path } : {}),
          ...(installChoices ? { installChoices } : {})
        },
        context: context(row)
      },
      {
        ...ctx,
        pageContext: context(row),
        mcpArchive: actual,
        mcpDownloadOnly: !actual,
        mcpApproval: actual
          ? { gameId, targetFingerprint, archiveHash: actual.hash, locale: ctx.locale }
          : null
      }
    )
    const task = result.taskId ? await getAgentTask(result.taskId) : null
    if (!task?.plan) {
      checked(result)
      throw fail('preflight_required')
    }
    const plan = task.plan
    const selectionRequest = project(result.selectionRequest || null)
    // 所有安装项必须引用同一已预检包。在线依赖和未检查的附带文件不继承此批准。
    const items = plan.sourceInstallTaskPayload?.items || []
    const bounded =
      items.length === 1 &&
      Boolean(row.client_root_path) &&
      path.resolve(plan.sourceInstallTaskPayload.gameRoot || '').toLowerCase() ===
        path.resolve(row.client_root_path).toLowerCase()
    const downloadOnly =
      !actual &&
      bounded &&
      plan.canSubmit === true &&
      result.success !== false &&
      plan.standardPreflight?.status === 'skipped'
    const ready =
      result.success !== false &&
      plan.canSubmit === true &&
      plan.standardPreflight?.status === 'completed' &&
      !result.selectionRequest &&
      bounded &&
      !['postInstallSteps', 'onEnableSteps', 'onDisableSteps', 'onUninstallSteps'].some(
        (key) => plan.standardPreflight?.standardInstallPlan?.[key]?.length
      )
    return {
      ready,
      downloadOnly,
      executionKey: digest([
        targetFingerprint,
        candidate.source,
        items[0]?.item?.sourceModId || candidate.modId || candidate.id,
        items[0]?.item?.sourceFileId || candidate.fileId,
        actual?.hash || 'download',
        actual ? previewFingerprint(plan.standardPreflight?.standardInstallPlan) : candidate.version,
        items[0]?.meta?.mcpApproval?.targetStamp
      ]),
      agentTaskId: task.taskId,
      planHash: digest(plan),
      targetFingerprint,
      selectionRequest,
      privatePreview: {
        targetRoot: row.client_root_path,
        archiveName: actual ? path.basename(actual.path) : String(candidate.fileName || ''),
        downloadOnly,
        changes: plan.standardPreflight?.standardInstallPlan?.changeSet?.summary || {},
        configChanges: configApprovalRows(plan.standardPreflight?.standardInstallPlan?.replayContext?.declarative?.config),
        targets: (plan.standardPreflight?.standardInstallPlan?.changeSet?.entries || [])
          .slice(0, 100)
          .map((entry) => String(entry.targetPath || ''))
      },
      public: {
        ...project(result.planSummary || {}),
        source: row.source,
        name: candidate.name || candidate.title || '',
        canSubmit: ready || downloadOnly,
        warnings: project(plan.standardPreflight?.warnings || []),
        risks: project(plan.standardPreflight?.risks || [])
      }
    }
  },
  async validatePlan(gameId, plan) {
    const row = game(gameId)
    const task = await getAgentTask(plan.agentTaskId)
    if (
      !row ||
      !task ||
      gameFingerprint(row) !== plan.targetFingerprint ||
      digest(task.plan) !== plan.planHash
    )
      throw fail('plan_changed')
    if (!plan.downloadOnly) {
      const artifact = await inspectArtifact(plan.artifact.path)
      if (artifact.hash !== plan.artifact.hash) throw fail('plan_changed')
    }
  },
  async downloaded(jobId) {
    const tasks = await import('../../ipc/game/source-install-task/taskStore.js')
    const job = tasks.getJob(jobId)
    const items = tasks.getJobItems(jobId)
    if (
      !job ||
      items.length !== 1 ||
      !['file_ready', 'completed', 'installed'].includes(items[0].state)
    )
      throw fail('download_pending')
    const artifact = tasks.getArtifactByKey(items[0].artifact_key)
    const metadata = tasks.parseItemMetadata(items[0])
    const selected = metadata.entry?.item || {}
    const original = await getAgentTask(job.agent_task_id)
    if (!artifact?.file_path || !original?.plan?.candidate) throw fail('reference_not_found')
    return {
      artifact: await inspectArtifact(artifact.file_path),
      candidate: {
        ...original.plan.candidate,
        modId: String(
          selected.sourceModId ||
            metadata.installPayload?.modId ||
            original.plan.candidate.modId ||
            ''
        ),
        fileId: String(
          selected.sourceFileId ||
            metadata.installPayload?.fileId ||
            original.plan.candidate.fileId ||
            ''
        ),
        version: String(
          selected.version ||
            metadata.installPayload?.version ||
            original.plan.candidate.version ||
            ''
        )
      }
    }
  },
  execute: (plan, ctx) =>
    invokeAgentTool('vertex.install.execute_plan', { agentTaskId: plan.agentTaskId }, ctx),
  async control(jobId, action, ctx) {
    const detail = checked(await invokeAgentTool('vertex.install.task_detail', { jobId }, ctx))
    if (['resume', 'retry'].includes(action)) {
      // 重试不得跳过包与目标复核；无法恢复原预检时只允许在原生任务中心处理。
      const agentTaskId = detail.data?.job?.agentTaskId || detail.data?.job?.agent_task_id
      const task = agentTaskId ? await getAgentTask(agentTaskId) : null
      const downloadOnly = task?.plan?.sourceInstallTaskPayload?.items?.every(
        (entry) => entry.meta?.purpose === 'download_only'
      )
      if (!task?.plan?.standardPreflightAuthorization && !downloadOnly)
        throw fail('preflight_required')
    }
    return checked(await invokeAgentTool('vertex.install.control_task', { jobId, action }, ctx))
  }
}
