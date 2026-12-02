import { resolveRecoveryProposal, assertPatchSample } from './recoveryRulePatch.js'
import { projectRuleEvidence } from '../ai/agent/tools/ruleEvidencePrivacy.js'
import { createRecoverySharing } from './recoverySharing.js'
import { recoveryPreviewHash, recoveryFilePreview } from './taskRecovery.js'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { capabilityAllows, toolDefinitions, MANAGEMENT_TOOLS } from './catalog.js'
import { digest, fail } from './store.js'
import { project, projectOpen } from './projection.js'
import { mcpMessages, mcpText } from '../../../shared/mcp/messages.js'

const TTL = 30 * 60 * 1000
const CONFIRM_TTL = 10 * 60 * 1000
const FOLLOW_INTERVAL = 2500
const FOLLOW_LIMIT = 6 * 60 * 60 * 1000
const RULE_PREVIEW_CHARS = 60000
const activeStates = new Set(['preparing', 'awaiting_confirmation', 'executing'])
// 已批准、仍由 Vertex 在后台跟进（下载 → 预检 → 安装 → 结果）的阶段。
const followStages = new Set(['downloading', 'preflight', 'installing'])
const allowedGame = (client, id) => client.allGames || client.gameIds.includes(Number(id))
const safeCode = (code) =>
  Object.hasOwn(mcpMessages['en-US'].errors, code || '') ? code : 'internal_error'
const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(fail('cancelled'))
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(fail('cancelled'))
      },
      { once: true }
    )
  })
const clipJson = (value) => {
  const text = JSON.stringify(value ?? null, null, 2)
  return text.length > RULE_PREVIEW_CHARS
    ? { text: text.slice(0, RULE_PREVIEW_CHARS), truncated: true }
    : { text, truncated: false }
}
const ruleCount = (rule) =>
  Array.isArray(rule?.install_rules)
    ? rule.install_rules.length
    : Array.isArray(rule?.installRules)
      ? rule.installRules.length
      : 0
// 下载后自动部署的范围：用户批准“下载并安装”时看到的就是这条边界。
// 超出（覆盖或删除文件、有风险项、需要组件选择、预检未通过）就停下来再次请求批准。
export const withinApprovedEnvelope = (prepared) =>
  prepared?.ready === true &&
  !Number(prepared.privatePreview?.changes?.overwriteCount || 0) &&
  !Number(prepared.privatePreview?.changes?.removeCount || 0) &&
  !(prepared.public?.risks || []).length

export function createMcpRuntime({
  store,
  backend,
  accountState = () => '',
  accountGeneration = accountState,
  changed = () => {},
  followInterval = FOLLOW_INTERVAL
}) {
  const sharing = createRecoverySharing({
    store,
    backend,
    accountState,
    accountGeneration,
    changed
  })
  const workspaces = new Map()
  const refs = new Map()
  const running = new Map()
  const waiters = new Map()
  let management
  const getManagement = () =>
    (management ||= backend.management(backend.registry, backend.getEvent).catch((error) => {
      management = null
      throw error
    }))
  const restoreSource = (client, workspace, id) => {
    const source = store.operation(id)
    if (
      !source ||
      !['profile_switch', 'profile_restore'].includes(source.kind) ||
      source.principalId !== client.id ||
      source.account !== workspace.account ||
      source.gameId !== workspace.gameId ||
      !['interrupted', 'failed_operation'].includes(source.status) ||
      !source.result?.recoveryAvailable
    )
      throw fail('recovery_unavailable')
    return source
  }
  const checkedClient = (client) => {
    const current = store.client(client.id)
    if (!current || current.revoked || current.revision !== client.revision)
      throw fail('invalid_token')
    return current
  }
  const wake = (id) => {
    for (const resolve of waiters.get(id) || []) resolve()
    waiters.delete(id)
  }
  const update = (id, patch) => {
    const result = store.updateOperation(id, patch)
    wake(id)
    changed()
    return result
  }
  const drop = (workspace) => {
    workspaces.delete(workspace.id)
    for (const [id, reference] of refs) if (reference.workspaceRef === workspace.id) refs.delete(id)
    for (const operation of store.operations()) {
      if (
        operation.workspaceRef === workspace.id &&
        (activeStates.has(operation.status) || running.has(operation.id))
      ) {
        running.get(operation.id)?.abort()
        running.delete(operation.id)
        update(operation.id, { status: 'interrupted', errorCode: 'interrupted' })
      }
    }
  }
  const checkWorkspace = (client, id, requireGame = false) => {
    checkedClient(client)
    const workspace = workspaces.get(id)
    if (!workspace || workspace.principalId !== client.id) throw fail('workspace_expired')
    if (
      workspace.expiresAt <= Date.now() ||
      workspace.account !== accountState() ||
      workspace.accountGeneration !== accountGeneration() ||
      workspace.revision !== client.revision
    ) {
      drop(workspace)
      throw fail('workspace_expired')
    }
    if (workspace.gameId && !allowedGame(client, workspace.gameId)) throw fail('permission_denied')
    if (requireGame && !workspace.gameId) throw fail('game_required')
    workspace.expiresAt = Date.now() + TTL
    return workspace
  }
  const saveRef = (workspace, kind, value) => {
    if (refs.size >= 2000) throw fail('limit_reached')
    const id = `${kind}_${randomUUID()}`
    refs.set(id, { kind, workspaceRef: workspace.id, principalId: workspace.principalId, value })
    return id
  }
  const readRef = (workspace, id, kind) => {
    const entry = refs.get(id)
    if (
      !entry ||
      entry.kind !== kind ||
      entry.workspaceRef !== workspace.id ||
      entry.principalId !== workspace.principalId
    )
      throw fail('reference_not_found')
    return entry.value
  }
  const ctx = (client, workspace, extra = {}) => ({
    origin: 'mcp',
    authorizationDomain: 'mcp',
    principalId: client.id,
    sessionId: workspace.id,
    mode: 'safe',
    locale: client.locale,
    allowedGameIds: client.allGames ? null : client.gameIds,
    ...extra
  })
  const invoke = async (client, workspace, name, args, extra) => {
    checkWorkspace(client, workspace.id)
    const result = await backend.invoke(name, args, ctx(client, workspace, extra))
    checkWorkspace(client, workspace.id)
    if (result?.success === false) throw fail(safeCode(result.errorCode))
    return result
  }
  // 给智能体的下一步提示：等待用户在 Vertex 中处理，或用 operation_wait 等待后台进度。
  const nextAction = (operation) => {
    const locale = store.client(operation.principalId)?.locale
    if (operation.status === 'awaiting_confirmation')
      return {
        nextAction: 'wait_for_user',
        hint: mcpText(
          locale,
          operation.kind === 'archive_request' ? 'hints.pickInVertex' : 'hints.approveInVertex'
        )
      }
    if (operation.status === 'preparing' || followStages.has(operation.result?.stage))
      return { nextAction: 'poll', hint: mcpText(locale, 'hints.wait') }
    return {}
  }
  const operationView = (operation) => ({
    operationId: operation.id,
    status: operation.status,
    kind: operation.kind,
    ...(operation.errorCode ? { errorCode: operation.errorCode } : {}),
    ...operation.result,
    ...nextAction(operation)
  })
  const taskFor = (workspace, id) => {
    const task = store.task(id)
    if (
      !task ||
      task.principalId !== workspace.principalId ||
      task.gameId !== workspace.gameId ||
      task.account !== workspace.account
    )
      throw fail('reference_not_found')
    return task
  }
  const addOperation = (client, workspace, kind, args, extra = {}) => {
    const hash = digest(args)
    const existing = store.findOperation(client.id, kind, args.idempotencyKey)
    if (existing) {
      if (existing.argsHash !== hash || existing.workspaceRef !== workspace.id)
        throw fail('idempotency_conflict')
      return { operation: existing, reused: true }
    }
    if (
      store.operations().filter((op) => activeStates.has(op.status) && op.principalId === client.id)
        .length >= 10
    )
      throw fail('limit_reached')
    const now = Date.now()
    const operation = store.addOperation({
      id: `op_${randomUUID()}`,
      principalId: client.id,
      revision: client.revision,
      workspaceRef: workspace.id,
      account: workspace.account,
      gameId: workspace.gameId,
      kind,
      idempotencyKey: args.idempotencyKey,
      argsHash: hash,
      createdAt: now,
      expiresAt: now + CONFIRM_TTL,
      status: 'awaiting_confirmation',
      ...extra
    })
    changed()
    return { operation, reused: false }
  }
  // 当前操作所需的样本包：用户选的本地包，或本连接的下载任务。不接受智能体传入的路径。
  const sampleOf = (workspace, args) => {
    if (args.archiveRef && args.taskRef) throw fail('invalid_arguments')
    if (args.archiveRef) return { filePath: readRef(workspace, args.archiveRef, 'archive').path }
    if (sharing.isShared(args.taskRef)) {
      const grant = sharing.requireGrant({ id: workspace.principalId }, workspace, args.taskRef)
      if (!grant.evidence.canDraft || !grant.target) throw fail('rule_repair_unavailable')
      return grant.target
    }
    if (args.taskRef) return { jobId: taskFor(workspace, args.taskRef).jobId }
    return null
  }
  const installPreview = (workspace, plan, extra = {}) => ({
    gameName: workspace.gameName,
    mode: plan.downloadOnly ? 'download_install' : 'install',
    origin: plan.origin || 'online',
    version: String(plan.candidate?.version || ''),
    ...project(plan.public),
    ...plan.privatePreview,
    ...extra
  })
  // 入队一个已批准的方案，任务与 MCP 引用在同一数据库事务内登记。
  const executePlan = async (client, workspace, op, plan, controller, patchFor) => {
    await backend.validatePlan(workspace.gameId, plan)
    checkWorkspace(client, workspace.id, true)
    if (controller.signal.aborted) throw fail('cancelled')
    const taskRef = `task_${randomUUID()}`
    const phase = plan.downloadOnly ? 'download' : 'install'
    let created = null
    const result = await backend.execute(
      plan,
      ctx(client, workspace, {
        signal: controller.signal,
        // 用户已在 Vertex 内批准本方案（或批准了覆盖本方案的“下载并安装”范围）。
        userConfirmed: true,
        executionId: op.id,
        onInstallTaskCreated: ({ jobId }) => {
          checkWorkspace(client, workspace.id, true)
          if (controller.signal.aborted) throw fail('cancelled')
          created = { id: taskRef, jobId }
          store.addTask({
            id: taskRef,
            jobId,
            principalId: client.id,
            gameId: workspace.gameId,
            account: workspace.account,
            phase,
            createdAt: Date.now()
          })
          // 与任务创建共享数据库事务，防止入队成功但 MCP 引用丢失。
          store.updateOperation(op.id, patchFor({ taskRef, jobId, phase }))
        }
      })
    )
    if (!created) throw fail(result?.errorCode || 'internal_error')
    wake(op.id)
    changed()
    return { taskRef, jobId: created.jobId, phase }
  }
  // 后台跟进：直到任务结束、需要用户再次处理或会话被关闭。
  const follow = (client, workspace, op, job) => {
    const controller = new AbortController()
    running.set(op.id, controller)
    const started = Date.now()
    const touch = () => {
      // 跟进期间保持会话有效；账号、权限变化或会话关闭仍会终止跟进。
      checkWorkspace(client, workspace.id, true)
      if (controller.signal.aborted) throw fail('cancelled')
    }
    void (async () => {
      let current = job
      try {
        while (Date.now() - started < FOLLOW_LIMIT) {
          await sleep(followInterval, controller.signal)
          touch()
          const state = await backend.jobState(current.jobId)
          if (['pending', 'paused', 'waiting_user'].includes(state)) {
            const stage = state === 'pending' ? undefined : state
            const result = store.operation(op.id).result || {}
            if ((stage || '') !== (result.waiting || ''))
              update(op.id, { result: { ...result, waiting: stage || '' } })
            continue
          }
          if (current.phase === 'install') {
            const ok = state === 'completed'
            update(op.id, {
              status: ok ? 'succeeded' : 'failed_operation',
              ...(ok ? {} : { errorCode: state === 'cancelled' ? 'cancelled' : 'install_failed' }),
              result: {
                ...store.operation(op.id).result,
                waiting: '',
                stage: ok ? 'completed' : state === 'cancelled' ? 'cancelled' : 'failed'
              }
            })
            return
          }
          // 下载阶段结束。
          if (state !== 'ready') {
            update(op.id, {
              status: 'failed_operation',
              errorCode: state === 'cancelled' ? 'cancelled' : 'download_failed',
              result: { ...store.operation(op.id).result, waiting: '', stage: 'failed' }
            })
            return
          }
          update(op.id, {
            result: { ...store.operation(op.id).result, waiting: '', stage: 'preflight' }
          })
          const downloaded = await backend.downloaded(current.jobId)
          touch()
          const prepared = await backend.prepare(
            workspace.gameId,
            downloaded.candidate,
            downloaded.artifact,
            undefined,
            ctx(client, workspace, { signal: controller.signal, executionId: op.id })
          )
          touch()
          const plan = {
            ...prepared,
            candidate: downloaded.candidate,
            artifact: downloaded.artifact
          }
          const planRef = saveRef(workspace, 'plan', plan)
          const base = store.operation(op.id).result || {}
          if (withinApprovedEnvelope(prepared)) {
            current = await executePlan(client, workspace, op, plan, controller, (job) => ({
              result: {
                ...base,
                stage: 'installing',
                phase: 'install',
                installTaskRef: job.taskRef
              }
            }))
            continue
          }
          if (prepared.ready) {
            // 实际文件超出了第一次批准的范围：生成第二张审批单，列出实际变更。
            const { operation: next } = addOperation(
              client,
              workspace,
              'install_submit',
              { idempotencyKey: `${op.idempotencyKey}:followup`, planRef },
              {
                planRef,
                executionKey: plan.executionKey,
                followUpOf: op.id,
                reason: op.reason || '',
                preview: installPreview(workspace, plan, { followUp: true, mode: 'install' })
              }
            )
            update(op.id, {
              status: 'succeeded',
              result: { ...base, stage: 'needs_approval', nextOperationId: next.id, planRef }
            })
            return
          }
          if (prepared.selectionRequest) {
            update(op.id, {
              status: 'succeeded',
              result: {
                ...base,
                stage: 'needs_input',
                planRef,
                preflightStatus: 'needs_input',
                selectionRequest: prepared.selectionRequest
              }
            })
            return
          }
          update(op.id, {
            status: 'failed_operation',
            errorCode: 'preflight_blocked',
            result: {
              ...base,
              stage: 'blocked',
              planRef,
              warnings: project(prepared.public?.warnings || []),
              risks: project(prepared.public?.risks || [])
            }
          })
          return
        }
        update(op.id, { status: 'interrupted', errorCode: 'interrupted' })
      } catch (error) {
        if (!store.operation(op.id) || store.operation(op.id).status === 'interrupted') return
        update(op.id, {
          status: error.code === 'cancelled' ? 'interrupted' : 'failed_operation',
          errorCode: error.code === 'cancelled' ? 'interrupted' : safeCode(error.code),
          result: { ...store.operation(op.id).result, waiting: '' }
        })
      } finally {
        if (running.get(op.id) === controller) running.delete(op.id)
      }
    })()
  }
  const waitFor = (id, timeoutMs) =>
    new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        waiters.get(id)?.delete(done)
        resolve()
      }, timeoutMs)
      if (!waiters.has(id)) waiters.set(id, new Set())
      waiters.get(id).add(done)
    })
  const runtime = {
    catalog(client) {
      const current = checkedClient(client)
      return toolDefinitions.filter(
        (tool) =>
          capabilityAllows(current, tool) &&
          (!tool.internal || backend.toolEnabled(tool.internal)) &&
          (!MANAGEMENT_TOOLS.includes(tool.id) || backend.toolEnabled('vertex.mod.lifecycle_plan'))
      )
    },
    sharing,
    async requestProfileRestore(id) {
      const op = store.operation(id)
      const client = op && store.client(op.principalId)
      if (
        !client ||
        client.revoked ||
        op.account !== accountState() ||
        !client.capabilities?.manage ||
        !allowedGame(client, op.gameId)
      )
        throw fail('permission_denied')
      const pending = store
        .operations()
        .find(
          (other) =>
            other.kind === 'profile_restore' &&
            other.request?.operationId === id &&
            other.status === 'awaiting_confirmation'
        )
      if (pending) return pending.id
      if (!op.result?.recoveryAvailable) throw fail('recovery_unavailable')
      let workspace = [...workspaces.values()].find(
        (w) =>
          w.gameId === op.gameId &&
          w.principalId === client.id &&
          w.expiresAt > Date.now() &&
          w.revision === client.revision &&
          w.accountGeneration === accountGeneration()
      )
      if (!workspace) {
        const opened = await runtime.call(client, 'workspace_open', { gameId: op.gameId })
        workspace = workspaces.get(opened.data.workspaceRef)
      }
      const result = await runtime.call(client, 'profile_restore', {
        workspaceRef: workspace.id,
        operationId: id,
        idempotencyKey: randomUUID()
      })
      return result.data.operationId
    },
    workspaceGame: (ref) => workspaces.get(ref)?.gameId || 0,
    invalidate(principalId) {
      sharing.invalidate(principalId)
      for (const workspace of [...workspaces.values()])
        if (!principalId || workspace.principalId === principalId) drop(workspace)
      changed()
    },
    sweep() {
      sharing.sweep()
      for (const workspace of [...workspaces.values()])
        if (
          workspace.expiresAt <= Date.now() ||
          workspace.account !== accountState() ||
          workspace.accountGeneration !== accountGeneration()
        )
          drop(workspace)
      for (const operation of store.operations())
        if (operation.status === 'awaiting_confirmation' && operation.expiresAt <= Date.now())
          update(operation.id, { status: 'expired', errorCode: 'confirmation_expired' })
    },
    manage() {
      runtime.sweep()
      const operations = store.operations()
      return {
        workspaces: [...workspaces.values()].map(({ id, principalId, gameId, gameName }) => ({
          id,
          principalId,
          gameId,
          gameName
        })),
        pending: operations
          .filter((op) => op.status === 'awaiting_confirmation')
          .sort((a, b) => a.createdAt - b.createdAt)
          .map((op) => ({
            id: op.id,
            principalId: op.principalId,
            gameId: op.gameId,
            kind: op.kind,
            createdAt: op.createdAt,
            expiresAt: op.expiresAt,
            reason: String(op.reason || '').slice(0, 300),
            preview: op.preview
          })),
        // 最近的写入操作，用于活动记录里显示“已批准 → 已安装”。
        operations: operations
          .filter((op) => op.status !== 'awaiting_confirmation')
          .sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt))
          .slice(0, 50)
          .map((op) => ({
            id: op.id,
            principalId: op.principalId,
            workspaceRef: op.workspaceRef,
            gameId: op.gameId,
            kind: op.kind,
            status: op.status,
            errorCode: op.errorCode || '',
            steps: op.result?.steps || [],
            restored: op.result?.restored || [],
            recoveryAvailable: !!op.result?.recoveryAvailable,
            fileRecoveryRequired: !!op.result?.fileRecoveryRequired,
            stage: op.result?.stage || '',
            name: op.preview?.name || '',
            createdAt: op.createdAt,
            updatedAt: op.updatedAt || op.createdAt
          })),
        logs: store.logs()
      }
    },
    // 用户在 Vertex 的审批窗里为 archive_request 选好了文件。路径只留在本机，智能体拿到的是引用。
    async provideArchive(id, filePath) {
      runtime.sweep()
      const op = store.operation(id)
      if (!op || op.kind !== 'archive_request' || op.status !== 'awaiting_confirmation')
        throw fail('confirmation_expired')
      const client = store.client(op.principalId)
      if (!client || client.revision !== op.revision) throw fail('invalid_token')
      const workspace = checkWorkspace(client, op.workspaceRef, true)
      const artifact = await backend.inspectArtifact(filePath)
      checkWorkspace(client, workspace.id, true)
      const archiveRef = saveRef(workspace, 'archive', artifact)
      return operationView(
        update(id, {
          status: 'succeeded',
          result: { archiveRef, fileName: path.basename(artifact.path), size: artifact.size }
        })
      )
    },
    async call(client, toolId, input, { requestId = randomUUID() } = {}) {
      runtime.sweep()
      const definition = runtime.catalog(client).find((tool) => tool.id === toolId)
      if (!definition) throw fail('permission_denied')
      const args = definition.schema.parse(input)
      const current = checkedClient(client)
      if (toolId === 'status')
        return {
          status: 'succeeded',
          data: {
            apiVersion: '2',
            capabilities: { query: true, ...current.capabilities },
            allGames: current.allGames,
            installationMode: 'approve_in_vertex',
            tools: runtime.catalog(client).map((tool) => `vertex_${tool.id}`)
          }
        }
      if (toolId === 'workspace_open') {
        if ([...workspaces.values()].filter((w) => w.principalId === client.id).length >= 20)
          throw fail('limit_reached')
        if (args.gameId && !allowedGame(current, args.gameId)) throw fail('permission_denied')
        const game = args.gameId ? await backend.game(args.gameId) : null
        if (args.gameId && !game) throw fail('reference_not_found')
        const workspace = {
          id: `ws_${randomUUID()}`,
          principalId: client.id,
          revision: client.revision,
          account: accountState(),
          accountGeneration: accountGeneration(),
          gameId: args.gameId || 0,
          gameName: game?.name || '',
          source: game?.source || '',
          expiresAt: Date.now() + TTL
        }
        workspaces.set(workspace.id, workspace)
        return {
          status: 'succeeded',
          data: {
            workspaceRef: workspace.id,
            gameId: workspace.gameId,
            gameName: workspace.gameName,
            source: workspace.source,
            capabilities: { query: true, ...current.capabilities }
          }
        }
      }
      const workspace = checkWorkspace(
        client,
        args.workspaceRef,
        ![
          'workspace_close',
          'game_list',
          'rule_reference',
          'operation_get',
          'operation_wait'
        ].includes(toolId)
      )
      if (toolId === 'workspace_close') {
        drop(workspace)
        return { status: 'succeeded', data: {} }
      }
      if (toolId === 'operation_get' || toolId === 'operation_wait') {
        const readOp = () => {
          const op = store.operation(args.operationId)
          if (!op || op.principalId !== client.id || op.workspaceRef !== workspace.id)
            throw fail('reference_not_found')
          return op
        }
        let op = readOp()
        if (toolId === 'operation_wait') {
          const before = op.updatedAt
          const settled = !activeStates.has(op.status) && !followStages.has(op.result?.stage)
          if (!settled) {
            await waitFor(op.id, args.timeoutSec * 1000)
            checkWorkspace(client, workspace.id)
          }
          op = readOp()
          return {
            status: op.status,
            data: { ...operationView(op), changed: op.updatedAt !== before }
          }
        }
        return { status: op.status, data: operationView(op) }
      }
      if (toolId === 'profile_list') {
        const manager = await getManagement()
        const result = await manager.list(workspace.gameId, args)
        checkWorkspace(client, workspace.id, true)
        return { status: 'succeeded', data: projectOpen(result) }
      }
      if (MANAGEMENT_TOOLS.includes(toolId)) {
        const existing = store.findOperation(client.id, toolId, args.idempotencyKey)
        if (existing) {
          if (existing.argsHash !== digest(args) || existing.workspaceRef !== workspace.id)
            throw fail('idempotency_conflict')
          return { status: existing.status, data: operationView(existing) }
        }
        const original =
          toolId === 'profile_restore' ? restoreSource(client, workspace, args.operationId) : null
        const manager = await getManagement()
        const plan = await manager.prepare(workspace.gameId, toolId, args, original)
        checkWorkspace(client, workspace.id, true)
        const { operation } = addOperation(client, workspace, toolId, args, {
          request: args,
          planHash: plan.hash,
          scopes: plan.scopes,
          preview: plan.preview
        })
        return { status: operation.status, data: operationView(operation) }
      }
      if (toolId === 'install_tasks') {
        const tasks = store
          .tasks(client.id, workspace.gameId)
          .filter((item) => item.account === workspace.account)
        const visible = [
          ...sharing.list(client, workspace),
          ...tasks.map(({ id, createdAt, phase }) => ({ taskRef: id, createdAt, phase }))
        ].sort((a, b) => b.createdAt - a.createdAt)
        return {
          status: 'succeeded',
          data: {
            total: visible.length,
            tasks: visible.slice(args.offset, args.offset + args.limit)
          }
        }
      }
      if (['install_task_detail', 'install_failure_diagnose'].includes(toolId)) {
        if (sharing.isShared(args.taskRef)) {
          const grant = sharing.requireGrant(client, workspace, args.taskRef)
          return {
            status: 'succeeded',
            data: { phase: 'diagnosis', taskRef: grant.id, evidence: grant.evidence }
          }
        }
        const task = taskFor(workspace, args.taskRef)
        return {
          status: 'succeeded',
          data: {
            ...project(await invoke(client, workspace, definition.internal, { jobId: task.jobId })),
            taskRef: task.id,
            phase: task.phase || 'install',
            ...(task.phase === 'download'
              ? { verified: false, completionState: 'download_only' }
              : {}),
            inGameVerification: 'unknown'
          }
        }
      }
      if (toolId === 'archive_request') {
        const { operation } = addOperation(client, workspace, toolId, args, {
          preview: { gameName: workspace.gameName, purpose: args.purpose }
        })
        return { status: operation.status, data: operationView(operation) }
      }
      if (toolId === 'install_prepare') {
        if ([args.candidateRef, args.planRef, args.taskRef].filter(Boolean).length !== 1)
          throw fail('invalid_arguments')
        if (args.archiveRef && !args.candidateRef) throw fail('invalid_arguments')
        const previous = args.planRef ? readRef(workspace, args.planRef, 'plan') : null
        const downloadedTask = args.taskRef ? taskFor(workspace, args.taskRef) : null
        if (downloadedTask && downloadedTask.phase !== 'download') throw fail('invalid_arguments')
        const archive = args.archiveRef ? readRef(workspace, args.archiveRef, 'archive') : null
        let candidate =
          previous?.candidate ||
          (args.candidateRef ? readRef(workspace, args.candidateRef, 'candidate') : null)
        const { operation, reused } = addOperation(client, workspace, toolId, args, {
          status: 'preparing'
        })
        if (!reused) {
          const controller = new AbortController()
          running.set(operation.id, controller)
          // 后台预检归属于业务操作，不依赖 HTTP 连接；取消工作区时终止并拒绝迟到结果。
          void (async () => {
            try {
              const downloaded = downloadedTask
                ? await backend.downloaded(downloadedTask.jobId)
                : null
              if (downloaded) candidate = downloaded.candidate
              const artifact = downloaded?.artifact || previous?.artifact || archive
              const prepared = await backend.prepare(
                workspace.gameId,
                candidate,
                artifact,
                args.installChoices,
                ctx(client, workspace, { signal: controller.signal, executionId: operation.id })
              )
              checkWorkspace(client, workspace.id, true)
              if (controller.signal.aborted) throw fail('cancelled')
              const planRef = saveRef(workspace, 'plan', {
                ...prepared,
                candidate,
                artifact,
                origin:
                  downloaded || previous?.origin === 'download'
                    ? 'download'
                    : artifact
                      ? 'local'
                      : 'online'
              })
              update(operation.id, {
                status: 'succeeded',
                result: {
                  planRef,
                  ...project(prepared.public),
                  preflightStatus: prepared.downloadOnly
                    ? 'ready_to_download'
                    : prepared.ready
                      ? 'preflight_passed'
                      : prepared.selectionRequest
                        ? 'needs_input'
                        : 'blocked',
                  selectionRequest: prepared.selectionRequest
                }
              })
            } catch (error) {
              update(operation.id, {
                status: 'failed_operation',
                errorCode: safeCode(error.code)
              })
            } finally {
              running.delete(operation.id)
            }
          })()
        }
        return { status: operation.status, data: operationView(store.operation(operation.id)) }
      }
      if (toolId === 'install_submit') {
        const plan = readRef(workspace, args.planRef, 'plan')
        if (!plan.ready && !plan.downloadOnly)
          throw fail(plan.selectionRequest ? 'needs_input' : 'preflight_required')
        const existing = store
          .operations()
          .find(
            (op) =>
              op.kind === toolId &&
              op.principalId === client.id &&
              op.account === workspace.account &&
              (op.planRef === args.planRef ||
                (plan.executionKey &&
                  op.executionKey === plan.executionKey &&
                  ['awaiting_confirmation', 'executing'].includes(op.status)) ||
                (plan.executionKey &&
                  op.executionKey === plan.executionKey &&
                  op.status === 'accepted' &&
                  followStages.has(op.result?.stage)))
          )
        const keyed = store.findOperation(client.id, toolId, args.idempotencyKey)
        if (keyed && keyed.argsHash !== digest(args)) throw fail('idempotency_conflict')
        if (existing) return { status: existing.status, data: operationView(existing) }
        const { operation } = addOperation(client, workspace, toolId, args, {
          planRef: args.planRef,
          executionKey: plan.executionKey,
          reason: String(args.reason || '').slice(0, 300),
          preview: installPreview(workspace, plan)
        })
        return { status: operation.status, data: operationView(operation) }
      }
      if (toolId === 'install_control') {
        const task = taskFor(workspace, args.taskRef)
        const { operation } = addOperation(client, workspace, toolId, args, {
          taskRef: task.id,
          action: args.action,
          preview: { gameName: workspace.gameName, action: args.action, phase: task.phase }
        })
        return { status: operation.status, data: operationView(operation) }
      }
      if (toolId === 'rule_current') {
        const rule = await backend.ruleCurrent(workspace.gameId)
        checkWorkspace(client, workspace.id)
        const { ruleJson, ...metadata } = rule
        const clean = projectRuleEvidence(ruleJson)
        return { status: 'succeeded', data: { ...projectOpen(metadata), ruleJson: clean.value,
          truncated: clean.truncated, redacted: clean.redacted } }
      }
      if (['archive_inspect', 'rule_preview'].includes(toolId)) {
        if (toolId === 'archive_inspect' && sharing.isShared(args.taskRef)) {
          const grant = sharing.requireGrant(client, workspace, args.taskRef)
          if (args.archiveRef || args.entryPath) throw fail('invalid_arguments')
          return {
            status: 'succeeded',
            data: {
              entries: grant.evidence.archiveEntries.slice(args.offset, args.offset + args.limit),
              truncated: grant.evidence.archiveTruncated === true
            }
          }
        }
        const target = sampleOf(workspace, args)
        const grant = sharing.isShared(args.taskRef) ? sharing.requireGrant(client, workspace, args.taskRef) : null
        const proposal = toolId === 'rule_preview' ? resolveRecoveryProposal(args,
          grant ? await backend.ruleCurrent(workspace.gameId) : null, grant?.evidence) : null
        if (!target && toolId === 'archive_inspect') throw fail('archive_required')
        const result =
          toolId === 'archive_inspect'
            ? await backend.inspectArchive(
                workspace.gameId,
                target,
                args,
                ctx(client, workspace, { executionId: requestId })
              )
            : await backend.previewRule(
                workspace.gameId,
                proposal.rule,
                target,
                args,
                ctx(client, workspace, { executionId: requestId })
              )
        checkWorkspace(client, workspace.id)
        if (sharing.isShared(args.taskRef)) {
          sharing.requireGrant(client, workspace, args.taskRef)
          if (proposal?.rulePatch && result.preview?.matched) assertPatchSample(proposal, result.preview)
          if (result.preview) result.preview = recoveryFilePreview(result.preview)
        }
        delete result.compiled
        return { status: 'succeeded', data: projectOpen(result) }
      }
      if (toolId === 'location_hints') {
        const result = await backend.locationHints(
          workspace.gameId,
          args,
          ctx(client, workspace, { executionId: requestId })
        )
        checkWorkspace(client, workspace.id)
        return { status: 'succeeded', data: projectOpen(result) }
      }
      if (toolId === 'rule_submit') {
        const target = sampleOf(workspace, args)
        const currentRule = await backend.ruleCurrent(workspace.gameId)
        const grant = sharing.isShared(args.taskRef) ? sharing.requireGrant(client, workspace, args.taskRef) : null
        const proposal = resolveRecoveryProposal(args, currentRule, grant?.evidence)
        const checked = await backend.previewRule(
          workspace.gameId,
          proposal.rule,
          target,
          { offset: 0, maxResults: 30 },
          ctx(client, workspace, { executionId: requestId })
        )
        checkWorkspace(client, workspace.id, true)
        if (!checked.validation?.valid)
          return {
            status: 'invalid',
            data: projectOpen({ validation: checked.validation }),
            errorCode: 'invalid_rule'
          }
        if (!currentRule.writable) throw fail('rule_source_unsupported')
        assertPatchSample(proposal, checked.preview)
        const repair = grant
          ? {
              recoveryRef: grant.id,
              recoveryJobId: grant.jobId,
              sampleHash: recoveryPreviewHash(checked.preview),
              archiveHash: await backend.sampleFingerprint(grant.target)
            }
          : {}
        if (grant) sharing.requireGrant(client, workspace, grant.id)
        checkWorkspace(client, workspace.id, true)
        const { operation } = addOperation(client, workspace, toolId, args, {
          ...repair,
          reason: String(args.reason || '').slice(0, 300),
          ...(proposal.rulePatch ? { rulePatch: proposal.rulePatch } : { ruleJson: proposal.rule }),
          baseHash: digest(currentRule.ruleJson || null),
          preview: {
            gameName: workspace.gameName,
            source: currentRule.source,
            currentOrigin: currentRule.origin,
            currentVersion: currentRule.ruleVersion || 0,
            currentCount: ruleCount(currentRule.ruleJson),
            proposedCount: ruleCount(checked.compiled || proposal.rule),
            partial: !!proposal.rulePatch,
            current: proposal.rulePatch ? (proposal.before ? clipJson(proposal.before) : null) : currentRule.ruleJson ? clipJson(currentRule.ruleJson) : null,
            proposed: clipJson(proposal.rulePatch ? proposal.after : proposal.rule),
            warnings: projectOpen(checked.validation.warnings || []),
            sample: grant
              ? recoveryFilePreview(checked.preview)
              : target
                ? projectOpen(checked.preview || null)
                : null
          }
        })
        return { status: operation.status, data: operationView(operation) }
      }
      if (toolId === 'dependency_resolve') {
        const candidate = readRef(workspace, args.candidateRef, 'candidate')
        const resolved = await backend.resolveDependencies(
          workspace.gameId,
          candidate,
          ctx(client, workspace, { executionId: requestId })
        )
        checkWorkspace(client, workspace.id)
        return { status: 'succeeded', data: project(resolved) }
      }
      const result = await backend.read(
        toolId,
        args,
        workspace,
        ctx(client, workspace, { executionId: requestId })
      )
      checkWorkspace(client, workspace.id)
      if (toolId === 'mod_detail' && result.record)
        result.candidateRef = saveRef(workspace, 'candidate', result.record)
      return { status: 'succeeded', data: project(result, 0, toolId === 'rule_reference') }
    },
    async approve(id, accepted) {
      runtime.sweep()
      const op = store.operation(id)
      if (!op || op.status !== 'awaiting_confirmation') throw fail('confirmation_expired')
      if (!accepted) return operationView(update(id, { status: 'rejected' }))
      if (op.kind === 'archive_request') throw fail('invalid_arguments')
      const client = store.client(op.principalId)
      if (!client || client.revision !== op.revision) throw fail('invalid_token')
      const workspace = checkWorkspace(client, op.workspaceRef, true)
      if (!runtime.catalog(client).some((tool) => tool.id === op.kind))
        throw fail('permission_denied')
      update(id, { status: 'executing' })
      const controller = new AbortController()
      running.set(id, controller)
      try {
        if (op.kind === 'install_submit') {
          const plan = readRef(workspace, op.planRef, 'plan')
          const job = await executePlan(client, workspace, op, plan, controller, (created) => ({
            status: 'accepted',
            result: {
              taskRef: created.taskRef,
              phase: created.phase,
              stage: created.phase === 'download' ? 'downloading' : 'installing',
              ...(created.phase === 'install' ? { installTaskRef: created.taskRef } : {})
            }
          }))
          running.delete(id)
          follow(client, workspace, store.operation(id), job)
          return operationView(store.operation(id))
        }
        if (MANAGEMENT_TOOLS.includes(op.kind)) {
          const original =
            op.kind === 'profile_restore'
              ? restoreSource(client, workspace, op.request.operationId)
              : null
          const manager = await getManagement()
          const assertActive = () => {
            checkWorkspace(client, workspace.id, true)
            if (
              controller.signal.aborted ||
              !runtime.catalog(client).some((tool) => tool.id === op.kind)
            )
              throw fail('interrupted')
          }
          const result = await manager.execute(
            op,
            original,
            ctx(client, workspace, {
              userConfirmed: true,
              executionId: id,
              signal: controller.signal,
              assertActive
            }),
            (patch) => update(id, patch)
          )
          if (original)
            update(original.id, {
              result: { ...original.result, recoveryAvailable: false, restoredBy: id }
            })
          return operationView(update(id, { status: 'succeeded', result }))
        }
        if (op.kind === 'rule_submit') {
          const currentRule = await backend.ruleCurrent(workspace.gameId)
          if (digest(currentRule.ruleJson || null) !== op.baseHash) throw fail('plan_changed')
          let ruleToSave = op.ruleJson
          if (op.recoveryRef) {
            const grant = sharing.requireGrant(client, workspace, op.recoveryRef)
            const now = await backend.taskRecovery(grant.jobId)
            if (!now.evidence.canDraft || now.stamp !== grant.stamp) throw fail('plan_changed')
            if ((await backend.sampleFingerprint(grant.target)) !== op.archiveHash)
              throw fail('plan_changed')
            const proposal = resolveRecoveryProposal({ ruleJson: op.ruleJson, rulePatch: op.rulePatch }, currentRule, now.evidence)
            ruleToSave = proposal.rule
            const next = await backend.previewRule(
              workspace.gameId,
              ruleToSave,
              grant.target,
              { offset: 0, maxResults: 30 },
              ctx(client, workspace)
            )
            assertPatchSample(proposal, next.preview)
            if (!next.validation?.valid || recoveryPreviewHash(next.preview) !== op.sampleHash)
              throw fail('plan_changed')
            sharing.requireGrant(client, workspace, op.recoveryRef)
            const latest = await backend.ruleCurrent(workspace.gameId)
            if (digest(latest.ruleJson || null) !== op.baseHash) throw fail('plan_changed')
            sharing.requireGrant(client, workspace, op.recoveryRef)
          }
          checkWorkspace(client, workspace.id, true)
          if (controller.signal.aborted) throw fail('cancelled')
          const assertActive = () => {
            checkWorkspace(client, workspace.id, true)
            if (controller.signal.aborted) throw fail('cancelled')
            if (op.recoveryRef) sharing.requireGrant(client, workspace, op.recoveryRef)
          }
          const saved = await backend.saveRule(
            workspace.gameId,
            ruleToSave,
            op.reason,
            ctx(client, workspace, { userConfirmed: true, executionId: op.id, assertActive }),
            op.baseHash,
            !!op.rulePatch
          )
          return operationView(
            update(id, {
              status: 'succeeded',
              result: { ruleVersion: Number(saved.ruleVersion) || 0, saved: true }
            })
          )
        }
        const task = taskFor(workspace, op.taskRef)
        await backend.control(
          task.jobId,
          op.action,
          ctx(client, workspace, {
            userConfirmed: true,
            signal: controller.signal,
            executionId: op.id
          })
        )
        return operationView(update(id, { status: 'succeeded', result: { taskRef: task.id } }))
      } catch (error) {
        // 入队后的后续错误不得抹去已提交任务，调用方应继续查询真实任务状态。
        if (store.operation(id).result?.taskRef && op.kind === 'install_submit')
          return operationView(store.operation(id))
        update(id, {
          status: controller.signal.aborted ? 'interrupted' : 'failed_operation',
          errorCode: safeCode(error.code)
        })
        throw error
      } finally {
        if (running.get(id) === controller) running.delete(id)
        changed()
      }
    },
    restore() {
      for (const op of store.operations())
        if (
          activeStates.has(op.status) ||
          (op.status === 'accepted' && followStages.has(op.result?.stage))
        )
          store.updateOperation(op.id, { status: 'interrupted', errorCode: 'interrupted' })
    }
  }
  runtime.restore()
  return runtime
}
