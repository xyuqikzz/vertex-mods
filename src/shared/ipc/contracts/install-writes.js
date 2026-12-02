import { z } from 'zod'

const record = z.record(z.string(), z.unknown())
const nonempty = z.string().trim().min(1)
const integer = z
  .union([z.number(), z.string().trim().regex(/^\d+$/).transform(Number)])
  .pipe(z.number().int().nonnegative())
const positive = integer.pipe(z.number().positive())
const optionalId = z.union([integer, z.literal(''), z.null()]).optional()
const id = z.union([z.string(), z.number().int()])

// 各来源的下载和安装元数据不同，保留扩展字段，由现有适配器解释。
const taskItem = z.looseObject({
  id: id.nullish(),
  name: z.string().nullish(),
  filePath: z.string().nullish(),
  finalFilePath: z.string().nullish(),
  file_path: z.string().nullish(),
  downloadUrl: z.string().nullish(),
  download_url: z.string().nullish(),
  task_name: z.string().nullish(),
  fun: record.nullish(),
  installPayload: record.nullish()
})
const entry = taskItem
  .extend({
    item: taskItem.nullish(),
    meta: z
      .looseObject({ displayName: z.string().nullish(), installPayload: record.nullish() })
      .nullish()
  })
  .refine(
    (value) => {
      const item = value.item ?? value
      const identifiers = [
        item.id,
        item.name,
        item.task_name,
        item.filePath,
        item.finalFilePath,
        item.file_path,
        item.downloadUrl,
        item.download_url,
        item.sourceModId,
        item.sourceFileId,
        value.meta?.displayName
      ]
      return (
        identifiers.some(
          (id) => (typeof id === 'string' || typeof id === 'number') && String(id).trim()
        ) ||
        [item.fun, item.installPayload, value.installPayload, value.meta?.installPayload].some(
          (data) => data && Object.keys(data).length > 0
        )
      )
    },
    { message: 'empty_task_item' }
  )

// 数组别名和 mainItem 是仍有调用方使用的旧契约，选择顺序同 normalizeCreatePayload。
const createRequest = z
  .looseObject({
    source: z.string().nullish(),
    sourceType: z.string().nullish(),
    sourcePlatform: z.string().nullish(),
    sourceAdapter: z.string().nullish(),
    source_adapter: z.string().nullish(),
    sourceMeta: record.nullish(),
    gameKey: z.string().nullish(),
    gameRoot: z.string().nullish(),
    title: z.string().nullish(),
    agentTaskId: z.string().nullish(),
    agent_task_id: z.string().nullish(),
    items: z.array(entry).nullish(),
    batchEntries: z.array(entry).nullish(),
    entries: z.array(entry).nullish(),
    mainItem: taskItem.nullish(),
    mainMeta: record.nullish(),
    options: z.looseObject({ autoStart: z.boolean().optional() }).nullish()
  })
  .refine(
    (value) => {
      const items = value.items ?? value.batchEntries ?? value.entries
      return items
        ? items.length > 0
        : Boolean(
            value.mainItem &&
              entry.safeParse({ item: value.mainItem, meta: value.mainMeta ?? {} }).success
          )
    },
    { path: ['items'], message: 'missing_task_items' }
  )

// 旧调用可提交序列化的规则。仅规范化传输格式，规则语言仍由安装规则编译器解释。
const rule = z.union([
  record,
  z.string().transform((value, ctx) => {
    try {
      const decoded = record.safeParse(JSON.parse(value))
      if (decoded.success) return decoded.data
    } catch {
      /* 统一返回字段错误，不回显规则正文。 */
    }
    ctx.addIssue({ code: 'custom', message: 'invalid_rule_json' })
    return z.NEVER
  })
])
const optionalSnapshot = z.union([z.literal(''), rule]).nullish()
const ruleFields = {
  gameId: optionalId,
  ruleJson: rule,
  sourceType: z.string().nullish()
}
const overrideRequest = z.looseObject({
  ...ruleFields,
  domainName: nonempty,
  nexusGameId: optionalId,
  appId: optionalId,
  ruleVersion: optionalId,
  baseRuleVersion: optionalId,
  dismissedRuleVersion: optionalId,
  baseRuleJson: optionalSnapshot,
  dismissedRuleJson: optionalSnapshot
})
const latestFields = { ...ruleFields, ruleVersion: positive }
const rejected = z.looseObject({
  success: z.literal(false),
  message: z.string().optional(),
  code: z.string().optional(),
  errorCode: z.string().optional(),
  reason: z.string().optional(),
  messageKey: z.string().optional(),
  messageParams: record.optional()
})
const cacheReply = z.discriminatedUnion('success', [
  z.looseObject({ success: z.literal(true), saved: z.boolean(), reason: nonempty, latest: record }),
  rejected
])

export const installWriteContracts = {
  'source-install-task:create': {
    request: createRequest,
    response: z.discriminatedUnion('success', [
      z.looseObject({
        success: z.literal(true),
        jobId: nonempty,
        state: nonempty,
        precheck: record,
        message: z.string()
      }),
      rejected
    ]),
    failureFields: {}
  },
  nexusUpsertGameRuleOverride: {
    request: overrideRequest,
    response: z.discriminatedUnion('success', [
      z.looseObject({ success: z.literal(true), reason: nonempty, override: record }),
      rejected
    ]),
    failureFields: { override: null }
  },
  nexusSaveGameRuleIfNewer: {
    request: z.looseObject({
      ...latestFields,
      nexusGameId: positive,
      domainName: z.string().nullish()
    }),
    response: cacheReply,
    failureFields: { saved: false, latest: null }
  },
  modioSaveGameRuleIfNewer: {
    request: z.looseObject({
      ...latestFields,
      modioGameId: positive,
      nameId: z.string().nullish()
    }),
    response: cacheReply,
    failureFields: { saved: false, latest: null }
  }
}

/** @typedef {keyof typeof installWriteContracts} InstallWriteChannel */
/** @template {InstallWriteChannel} C @typedef {z.output<(typeof installWriteContracts)[C]['request']>} InstallWritePayload */
/** @template {InstallWriteChannel} C @typedef {z.output<(typeof installWriteContracts)[C]['response']>} InstallWriteResult */

/** @template {InstallWriteChannel} C @typedef {z.input<(typeof installWriteContracts)[C]['request']>} InstallWriteInput */
/** @typedef {<C extends InstallWriteChannel>(channel: C, payload: InstallWriteInput<C>) => Promise<InstallWriteResult<C>>} InstallWriteInvoke */

/**
 * @template Payload, Event
 * @param {{request: z.ZodType<Payload>, response: z.ZodType, failureFields: Record<string, unknown>}} contract
 * @param {(event: Event, payload: Payload) => unknown} write
 * @param {(key: string, params: Record<string, string>) => string} translate
 * @param {(error: unknown) => void} [reportWriteError]
 */
export function createInstallWriteHandler(contract, write, translate, reportWriteError) {
  /** @param {string} reason @param {string} code @param {string} messageKey @param {Record<string, string>} [messageParams] */
  function failure(reason, code, messageKey, messageParams = {}) {
    return {
      ...contract.failureFields,
      success: false,
      reason,
      code,
      errorCode: code,
      messageKey,
      messageParams,
      message: translate(messageKey, messageParams)
    }
  }
  /** @param {Event} event @param {unknown[]} args */
  return async (event, ...args) => {
    const parsed = contract.request.safeParse(args[0])
    if (args.length !== 1 || !parsed.success) {
      const field = parsed.error?.issues[0]?.path.join('.') || 'payload'
      return failure('invalid_payload', 'ipc_invalid_request', 'ipcContract.invalidRequest', { field })
    }
    let result
    try {
      result = await write(event, parsed.data)
    } catch (error) {
      reportWriteError?.(error)
      return failure('write_failed', 'ipc_write_failed', 'ipcContract.writeFailed')
    }
    if (contract.response.safeParse(result).success) return result
    return failure('invalid_result', 'ipc_invalid_result', 'ipcContract.invalidResult')
  }
}
